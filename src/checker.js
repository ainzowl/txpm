// src/checker.js - static compatibility analyzer for npm packages on txiki.js.
//
// Verdicts:
//   NATIVE        pure ESM, Web Standards only (no Node APIs, no native code)
//   NEEDS_SHIM    CJS, Node-only globals, or Node built-ins map-able to tjs:*/Web APIs
//   INCOMPATIBLE  native C++ addon (gyp/prebuilt .node) or hard Node-only APIs
//
// Everything happens in memory: metadata is fetched from the registry, the .tgz
// is decompressed with DecompressionStream, parsed by tar.js and scanned with lexer.js.

import { path, green, yellow, red, bold, dim, cyan } from "./util.js";
import { indexEntries } from "./tar.js";
import { lexJs, extractImports, countIdentifier } from "./lexer.js";
import { resolveVersion, fetchMetadata, fetchTarball, TxpmError, makeRangeMatcher } from "./registry.js";
import { getCachedCheck, putCachedCheck, getCachedMeta, putCachedMeta, isPinnedVersion, findCompatibleInRegistry } from "./cache.js";

export const VERDICTS = {
  NATIVE: "NATIVE",
  NEEDS_SHIM: "NEEDS_SHIM",
  INCOMPATIBLE: "INCOMPATIBLE",
};

// Node built-in module names (bare and "node:"-prefixed imports).
// Built-ins with a tjs:* module or a Web-standards equivalent (txiki.js exposes
// tjs:fs/path/os/crypto/stream/http/child_process/..., plus fetch, WebCrypto,
// CompressionStream/DecompressionStream, Web Streams and EventTarget).
const SHIMMABLE_BUILTINS = new Set([
  "assert", "buffer", "child_process", "console", "constants", "crypto", "dgram", "dns",
  "events", "fs", "http", "http2", "https", "net", "os", "path", "process", "querystring",
  "readline", "stream", "string_decoder", "sys", "timers", "tls", "url", "util", "zlib",
]);

// Built-ins txiki.js cannot reasonably emulate (no tjs:* module, no Web equivalent).
const HARD_BUILTINS = new Set([
  "async_hooks", "cluster", "diagnostics_channel", "domain", "inspector", "module",
  "perf_hooks", "punycode", "repl", "sea", "sqlite", "test", "trace_events", "tty",
  "v8", "vm", "wasi", "worker_threads",
]);

// Node-only globals that a shim can provide (or that disappear in ESM).
const NODE_GLOBALS = [
  "process", "Buffer", "__dirname", "__filename", "require", "module", "exports",
  "global", "setImmediate",
];

// Dependencies that only exist to compile native addons.
const NATIVE_TOOLS = new Set(["node-gyp", "node-pre-gyp", "@mapbox/node-pre-gyp", "cmake-js", "prebuild-install"]);

// Platform-specific binary packages such as @img/sharp-win32-x64 or @esbuild/linux-x64.
const PLATFORM_DEP_RE = /(?:^|[-_/])(win32|linux|linuxmusl|darwin|freebsd|android)[-_](x64|arm64|ia32|arm|ppc64|s390x|riscv64|wasm32)(?:$|[-_/])/i;

const NATIVE_SCRIPT_RE = /node-gyp|node-pre-gyp|cmake-js|prebuild-install|prebuildify|\brebuild\b/i;

async function readEntriesMap(entries) {
  const map = indexEntries(entries, "package/");
  if (map.size) return map;
  // Some tarballs are not prefixed with "package/" - index as-is.
  const out = new Map();
  for (const e of entries) {
    const name = e.name.replace(/^\.\//, "").replace(/\/+$/, "");
    if (name) out.set(name, e);
  }
  return out;
}

// ---- entry point resolution -------------------------------------------------

function rootExport(exportsField) {
  if (!exportsField) return null;
  if (typeof exportsField === "string" || Array.isArray(exportsField)) return exportsField;
  if (typeof exportsField === "object") {
    const keys = Object.keys(exportsField);
    if (keys.some((k) => k.startsWith("."))) return exportsField["."] ?? null;
    return exportsField;
  }
  return null;
}

// Walk a condition object collecting targets for ESM ("import", "module",
// "browser", "default") and CJS ("require") consumers.
function collectTargets(node, esm, cjs) {
  if (!node) return;
  if (typeof node === "string") {
    esm.push(node);
    return;
  }
  if (Array.isArray(node)) {
    for (const x of node) collectTargets(x, esm, cjs);
    return;
  }
  if (typeof node === "object") {
    for (const [key, value] of Object.entries(node)) {
      if (key === "types") continue;
      if (key === "require") collectTargets(value, cjs, cjs);
      else collectTargets(value, esm, cjs);
    }
  }
}

function entryCandidates(pkg) {
  const esm = [];
  const cjs = [];
  const exp = rootExport(pkg.exports);
  if (exp) collectTargets(exp, esm, cjs);
  if (typeof pkg.module === "string") esm.push(pkg.module);
  if (typeof pkg.main === "string") cjs.push(pkg.main);
  const norm = (p) => (typeof p === "string" ? p.replace(/^\.\//, "").replace(/^\/+/, "") : null);
  return { esm: esm.map(norm).filter(Boolean), cjs: cjs.map(norm).filter(Boolean) };
}

function resolveRel(fromRel, spec) {
  const parts = fromRel.split("/");
  parts.pop();
  for (const seg of spec.split("/")) {
    if (!seg || seg === ".") continue;
    if (seg === "..") parts.pop();
    else parts.push(seg);
  }
  return parts.join("/");
}

function pickFile(map, rel, exts) {
  for (const cand of [rel, ...exts.map((e) => rel + e), ...exts.map((e) => rel + "/index" + e)]) {
    if (map.has(cand)) return cand;
  }
  return null;
}

// ---- native addon signals ---------------------------------------------------

function nativeSignals(pkg, map) {
  const signals = [];
  if (pkg.gypfile === true) signals.push("gypfile: true in package.json");
  for (const name of map.keys()) {
    if (/(^|\/)binding\.gyp$/.test(name)) signals.push("ships " + name);
    if (/\.(cc|cpp|cxx)$/i.test(name) && !signals.some((s) => /C\/C\+\+/i.test(s))) {
      signals.push("ships native C/C++ sources");
    }
  }
  const allDeps = { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}), ...(pkg.optionalDependencies || {}) };
  for (const dep of Object.keys(allDeps)) {
    if (NATIVE_TOOLS.has(dep)) signals.push("depends on " + dep);
  }
  for (const hook of ["preinstall", "install", "postinstall"]) {
    const cmd = pkg.scripts && pkg.scripts[hook];
    if (typeof cmd === "string" && NATIVE_SCRIPT_RE.test(cmd)) signals.push(`${hook} script: ${cmd}`);
  }
  if (pkg.binary && typeof pkg.binary === "object") signals.push("binary field (node-pre-gyp artifact)");
  for (const dep of Object.keys(pkg.optionalDependencies || {})) {
    if (PLATFORM_DEP_RE.test(dep)) {
      signals.push("platform-specific native binary package " + dep);
      break;
    }
  }
  return signals;
}

function hasNativeCode(pkg) {
  return pkg.gypfile === true || (pkg.scripts && Object.values(pkg.scripts).some((s) => NATIVE_SCRIPT_RE.test(String(s))));
}

// ---- main analyzer ----------------------------------------------------------

// Type-only packages: @types/* carry no runtime code and often have no
// package.json in the tarball. Classify immediately as NATIVE (types only).
export function isTypesOnlyPackage(name) {
  return typeof name === "string" && (name.startsWith("@types/") || name === "types" || name.endsWith("-types"));
}

export function typesOnlyResult(name, version) {
  return {
    name,
    version: version || "types-only",
    url: null,
    size: 0,
    integrity: null,
    meta: { name, version: version || "types-only", dist: {} },
    tarball: null,
    pkg: { name, version: version || "types-only" },
    pkgType: "types-only",
    esmSupported: true,
    scannedFiles: 0,
    shimImports: new Map(),
    hardImports: new Map(),
    globals: new Map(),
    cjs: false,
    nativeReasons: [],
    verdict: VERDICTS.NATIVE,
    typesOnly: true,
  };
}

// Shared verdict computation from collected findings.
function computeVerdict({ nativeReasons, hardImports, shimImports, globals, cjs, esmSupported }) {
  if (nativeReasons.length || hardImports.size) return VERDICTS.INCOMPATIBLE;
  if (shimImports.size || globals.size || cjs || !esmSupported) return VERDICTS.NEEDS_SHIM;
  return VERDICTS.NATIVE;
}

// Scan an installed package directory on disk (no network, no tarball).
export async function analyzeInstalledDir(dir, name, version) {
  const pkgPath = path.join(dir, "package.json");
  let pkg;
  try {
    pkg = JSON.parse(await utilReadText(pkgPath));
  } catch {
    return null;
  }
  const { esm: esmTargets, cjs: cjsTargets } = entryCandidates(pkg);
  const candidates = esmTargets.length ? esmTargets : cjsTargets;
  const has = async (rel) => {
    for (const candRel of [rel, rel + ".js", rel + ".mjs", rel + ".cjs", rel + "/index.js", rel + "/index.mjs"]) {
      try {
        const st = await tjs.stat(path.join(dir, ...candRel.split("/")));
        if (st && st.isFile) return candRel;
      } catch {
        // keep looking
      }
    }
    return null;
  };
  const esmSupported = pkg.type === "module" || esmTargets.some((t) => t.endsWith(".mjs")) || typeof pkg.module === "string";
  const files = [];
  for (const t of candidates) {
    const found = await has(t);
    if (found && !files.includes(found)) files.push(found);
  }
  if (!files.length) {
    for (const fallback of ["index.js", "index.mjs", "index.cjs"]) if (await has(fallback)) files.push(fallback);
  }

  const shimImports = new Map();
  const hardImports = new Map();
  const globals = new Map();
  const scanned = new Set();
  let cjs = false;
  const nativeCode = [];
  const queue = [...files];
  const MAX_FILES = 400;
  const decoder = new TextDecoder();

  while (queue.length && scanned.size < MAX_FILES) {
    const rel = queue.shift();
    if (scanned.has(rel)) continue;
    scanned.add(rel);
    if (!/\.(js|mjs|cjs)$/i.test(rel)) continue;
    let src;
    try {
      src = decoder.decode(await tjs.readFile(path.join(dir, ...rel.split("/"))));
    } catch {
      continue;
    }
    const { keep, bare } = lexJs(src);
    for (const imp of extractImports(keep)) {
      const spec = imp.spec;
      let builtin = null;
      if (spec.startsWith("node:")) builtin = spec.slice(5);
      else if (SHIMMABLE_BUILTINS.has(spec) || HARD_BUILTINS.has(spec)) builtin = spec;
      if (builtin) {
        if (HARD_BUILTINS.has(builtin)) hardImports.set(builtin, (hardImports.get(builtin) || 0) + 1);
        else shimImports.set(builtin, (shimImports.get(builtin) || 0) + 1);
      } else if (spec.startsWith(".")) {
        const clean = spec.split(/[?#]/)[0];
        const target = await has(resolveRel(rel, clean));
        if (target && !scanned.has(target)) queue.push(target);
      }
      if (imp.kind === "require") cjs = true;
    }
    if (/\bmodule\.exports\b|\bexports\.[\w$]+\s*=/.test(bare)) cjs = true;
    if (/\brequire\s*\(\s*[`"'][^`"']*\.node/.test(keep) || /\.node["'`]/.test(keep)) nativeCode.push(rel + " loads a .node binary");
    if (/\bprocess\.dlopen\b/.test(bare)) nativeCode.push(rel + " uses process.dlopen");
    for (const g of NODE_GLOBALS) {
      const n = countIdentifier(bare, g);
      if (n) globals.set(g, (globals.get(g) || 0) + n);
    }
  }

  // Manifest native signals (from the installed package.json + dir listing).
  const signals = [];
  if (pkg.gypfile === true) signals.push("gypfile: true in package.json");
  try {
    const st = await tjs.stat(path.join(dir, "binding.gyp"));
    if (st && st.isFile) signals.push("ships binding.gyp");
  } catch {
    // none
  }
  const allDeps = { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}), ...(pkg.optionalDependencies || {}) };
  for (const dep of Object.keys(allDeps)) if (NATIVE_TOOLS.has(dep)) signals.push("depends on " + dep);
  for (const hook of ["preinstall", "install", "postinstall"]) {
    const cmd = pkg.scripts && pkg.scripts[hook];
    if (typeof cmd === "string" && NATIVE_SCRIPT_RE.test(cmd)) signals.push(`${hook} script: ${cmd}`);
  }
  for (const dep of Object.keys(pkg.optionalDependencies || {})) {
    if (PLATFORM_DEP_RE.test(dep)) {
      signals.push("platform-specific native binary package " + dep);
      break;
    }
  }
  const nativeReasons = [...signals, ...nativeCode];
  const verdict = computeVerdict({ nativeReasons, hardImports, shimImports, globals, cjs, esmSupported });

  return {
    name: pkg.name || name,
    version: version || pkg.version || "?",
    url: null,
    size: 0,
    integrity: null,
    meta: null,
    tarball: null,
    pkg,
    pkgType: pkg.type || "commonjs",
    esmSupported,
    scannedFiles: scanned.size,
    shimImports,
    hardImports,
    globals,
    cjs,
    nativeReasons,
    verdict,
    installed: true,
  };
}

async function utilReadText(p) {
  return new TextDecoder().decode(await tjs.readFile(p));
}

function resultToCache(r) {
  return {
    name: r.name,
    version: r.version,
    verdict: r.verdict,
    nativeReasons: r.nativeReasons,
    nodeBuiltins: Object.fromEntries(r.shimImports),
    hardBuiltins: Object.fromEntries(r.hardImports),
    nodeGlobals: Object.fromEntries(r.globals),
    cjs: r.cjs,
    esm: r.esmSupported,
    pkgType: r.pkgType,
    filesScanned: r.scannedFiles,
    checkedAt: Date.now(),
  };
}

function cacheToResult(c, name, range) {
  return {
    name: c.name || name,
    version: c.version || (isPinnedVersion(range) ? range : "?"),
    url: null,
    size: 0,
    integrity: null,
    meta: null,
    tarball: null,
    pkg: { name: c.name || name, version: c.version },
    pkgType: c.pkgType || "commonjs",
    esmSupported: c.esm !== false,
    scannedFiles: c.filesScanned || 0,
    shimImports: new Map(Object.entries(c.nodeBuiltins || {})),
    hardImports: new Map(Object.entries(c.hardBuiltins || {})),
    globals: new Map(Object.entries(c.nodeGlobals || {})),
    cjs: !!c.cjs,
    nativeReasons: c.nativeReasons || [],
    verdict: c.verdict,
    fromCache: true,
  };
}

// scanEntriesMap: shared static analyzer over a package's in-memory file map.
// `entries` is the tarball entry list (or a synthetic single-entry list for
// esm.sh); `pkg` is the package.json object; `meta`/`tarball` are optional.
export async function scanEntriesMap({ map, pkg, name, version, meta = null, tarball = null, source = "npm", range = null }) {
  const { esm: esmTargets, cjs: cjsTargets } = entryCandidates(pkg);
  const candidates = esmTargets.length ? esmTargets : cjsTargets;
  const esmSupported = pkg.type === "module" || esmTargets.some((t) => t.endsWith(".mjs") || map.has(t)) || typeof pkg.module === "string";

  let files = [];
  for (const t of candidates) {
    const found = pickFile(map, t, [".js", ".mjs", ".cjs"]);
    if (found && !files.includes(found)) files.push(found);
  }
  if (!files.length) {
    for (const fallback of ["index.js", "index.mjs", "index.cjs"]) {
      if (map.has(fallback)) files.push(fallback);
    }
  }

  const shimImports = new Map();
  const hardImports = new Map();
  const globals = new Map();
  const scanned = new Set();
  let cjs = false;
  let nativeCode = [];

  const queue = [...files];
  const MAX_FILES = 400;
  const decoder = new TextDecoder();

  while (queue.length && scanned.size < MAX_FILES) {
    const rel = queue.shift();
    if (scanned.has(rel) || !map.has(rel)) continue;
    scanned.add(rel);
    const entry = map.get(rel);
    if (!/\.(js|mjs|cjs)$/i.test(rel)) continue;
    const src = decoder.decode(entry.data);
    const { keep, bare } = lexJs(src);

    for (const imp of extractImports(keep)) {
      const spec = imp.spec;
      let builtin = null;
      if (spec.startsWith("node:")) builtin = spec.slice(5);
      else if (SHIMMABLE_BUILTINS.has(spec) || HARD_BUILTINS.has(spec)) builtin = spec;

      if (builtin) {
        if (HARD_BUILTINS.has(builtin)) hardImports.set(builtin, (hardImports.get(builtin) || 0) + 1);
        else shimImports.set(builtin, (shimImports.get(builtin) || 0) + 1);
      } else if (spec.startsWith(".")) {
        const clean = spec.split(/[?#]/)[0];
        const target = pickFile(map, resolveRel(rel, clean), [".js", ".mjs", ".cjs"]);
        if (target && !scanned.has(target)) queue.push(target);
      }
      if (imp.kind === "require") cjs = true;
    }

    if (/\bmodule\.exports\b|\bexports\.[\w$]+\s*=/.test(bare)) cjs = true;

    // Native binary loading: require("...something.node") / process.dlopen.
    if (/\.node[\s"'`]/.test(keep) && /\brequire\s*\(|\.node["'`]/.test(keep)) {
      if (/\brequire\s*\(\s*[`"'][^`"']*\.node/.test(keep) || /\.node["'`]/.test(keep)) nativeCode.push(rel + " loads a .node binary");
    }
    if (/\bprocess\.dlopen\b/.test(bare)) nativeCode.push(rel + " uses process.dlopen");

    for (const g of NODE_GLOBALS) {
      const n = countIdentifier(bare, g);
      if (n) globals.set(g, (globals.get(g) || 0) + n);
    }
  }

  const signals = nativeSignals(pkg, map);
  const nativeReasons = [...signals, ...nativeCode];
  const pkgType = pkg.type || "commonjs";
  const verdict = computeVerdict({ nativeReasons, hardImports, shimImports, globals, cjs, esmSupported });

  const result = {
    name: pkg.name || name,
    version,
    url: tarball ? tarball.url : null,
    size: tarball ? tarball.size : 0,
    integrity: tarball ? tarball.integrity : null,
    meta,
    tarball,
    pkg,
    pkgType,
    esmSupported,
    scannedFiles: scanned.size,
    shimImports,
    hardImports,
    globals,
    cjs,
    nativeReasons,
    verdict,
    source,
  };

  if (range !== null) await putCachedCheck(name, range, resultToCache(result));
  return result;
}

// analyzePackage(name, range) -> detailed result object
// Lookup order: @types/* short-circuit -> check cache -> local node_modules ->
// registry (metadata cache -> tarball store -> network).
export async function analyzePackage(name, range) {
  if (isTypesOnlyPackage(name)) return typesOnlyResult(name);

  // 1. Check result cache (pinned versions immutable; ranges TTL 24h).
  const cached = await getCachedCheck(name, range);
  if (cached && !cached.stale) {
    const res = cacheToResult(cached, name, range);
    res.cached = true;
    return res;
  }

  // 2. Local ./node_modules/<pkg> — zero network when installed & matching.
  const localDir = path.join(tjs.cwd, "node_modules", ...String(name).split("/"));
  try {
    const lpkg = JSON.parse(await utilReadText(path.join(localDir, "package.json")));
    if (lpkg && lpkg.version) {
      const matcher = makeRangeMatcher(range || "latest");
      const matches = !range || range === "latest" || isTypesOnlyPackage(name) || !matcher || matcher(lpkg.version) || (isPinnedVersion(range) && lpkg.version === range);
      if (matches) {
        const installed = await analyzeInstalledDir(localDir, name, lpkg.version);
        if (installed) {
          installed.local = true;
          return installed;
        }
      }
    }
  } catch {
    // not installed locally; fall through to registry
  }

  // 2b. Local registry index: a copy installed in another project can be
  //     scanned on disk with zero network.
  try {
    const matcher = makeRangeMatcher(range || "latest");
    const hit = await findCompatibleInRegistry(name, range === "latest" || !range ? null : matcher);
    if (hit && hit.pathOk) {
      const installed = await analyzeInstalledDir(hit.path, name, hit.version);
      if (installed) {
        installed.local = true;
        installed.fromRegistry = true;
        return installed;
      }
    }
  } catch {
    // ignore registry issues; fall through
  }

  // 3. Registry: resolve version (metadata cache), then metadata, then tarball
  //    (content-addressable store short-circuits the download).
  const version = await resolveVersion(name, range || "latest");
  let meta = await getCachedMeta(name, version);
  if (!meta) {
    meta = await fetchMetadata(name, version);
    await putCachedMeta(name, version, meta);
  }
  const tarball = await fetchTarball(meta);
  const map = await readEntriesMap(tarball.entries);

  const pkgEntry = map.get("package.json");
  if (!pkgEntry) throw new TxpmError("package.json missing in tarball for " + name + "@" + version);
  const pkg = JSON.parse(new TextDecoder().decode(pkgEntry.data));

  return await scanEntriesMap({ map, pkg, name, version, meta, tarball, source: "npm", range });
}

// ---- reporting --------------------------------------------------------------

function verdictLine(verdict) {
  if (verdict === VERDICTS.NATIVE) return green(bold("NATIVE")) + dim(" — pure ESM, Web Standards only");
  if (verdict === VERDICTS.NEEDS_SHIM) return yellow(bold("NEEDS_SHIM")) + dim(" — CJS / Node APIs map-able to tjs:* and Web APIs");
  return red(bold("INCOMPATIBLE")) + dim(" — native C++ addon or hard Node-only APIs");
}

export function formatReport(r) {
  if (r.typesOnly) {
    return bold(`${r.name}`) + dim("  types-only") + "\n" + `  ${dim("verdict")}  : ` + verdictLine(r.verdict) + dim(" (types only — skipped)");
  }
  const lines = [];
  let srcTag;
  if (r.source === "jsr") srcTag = dim("  (jsr)");
  else if (r.source === "esm.sh") srcTag = dim("  (esm.sh)");
  else if (r.installed) srcTag = dim("  (local node_modules)");
  else if (r.fromCache) srcTag = dim("  (cached)");
  else if (r.url) srcTag = dim(`  ${r.url}`);
  else srcTag = "";
  lines.push(bold(`${r.name}@${r.version}`) + srcTag);
  lines.push(`  ${dim("manifest")} : type=${r.pkgType}, ESM=${r.esmSupported ? "yes" : "no"}, native=${r.nativeReasons.length ? "yes" : "no"}`);
  if (r.nativeReasons.length) {
    for (const reason of r.nativeReasons) lines.push(`             ${red("✗")} ${reason}`);
  }
  if (r.shimImports.size) {
    const list = [...r.shimImports.entries()].map(([k, v]) => `${k}(${v})`).join(", ");
    lines.push(`  ${dim("imports")}  : ${yellow("node:* / built-ins")} ${list}`);
  }
  if (r.hardImports.size) {
    const list = [...r.hardImports.entries()].map(([k, v]) => `${k}(${v})`).join(", ");
    lines.push(`  ${dim("imports")}  : ${red("hard Node-only")} ${list}`);
  }
  if (!r.shimImports.size && !r.hardImports.size) lines.push(`  ${dim("imports")}  : no Node built-in imports`);
  if (r.globals.size) {
    const list = [...r.globals.entries()].map(([k, v]) => `${k}(${v})`).join(", ");
    lines.push(`  ${dim("globals")}  : ${yellow("Node-only")} ${list}`);
  } else {
    lines.push(`  ${dim("globals")}  : no Node-only globals`);
  }
  lines.push(`  ${dim("scanned")}  : ${r.scannedFiles} file(s)` + (r.cjs ? ", CJS detected" : ""));
  lines.push(`  ${dim("verdict")}  : ${verdictLine(r.verdict)}`);
  return lines.join("\n");
}
