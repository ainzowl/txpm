// src/shimhost.js - lazy shim host: writes shim modules + runner to
// ~/.txpm/shims/ and computes the minimal import map needed for a target file.
//
// Rule: no shims are injected unless the target (or a package in node_modules)
// actually imports node:* built-ins or uses Node-only globals.

import { path, exists, mkdirp, writeText, readText, errorMessage, dim, VERSION } from "./util.js";
import { lexJs, extractImports, countIdentifier } from "./lexer.js";
import { SHIM_SOURCES } from "./shim-sources.js";
import { TxpmError } from "./registry.js";

// Built-ins covered by our pure-JS shims (file in src/shims/). Keys are the
// Node module names; subpath modules keep their slash ("timers/promises").
export const SHIM_FILES = {
  fs: "fs.js",
  path: "path.js",
  os: "os.js",
  process: "process.js",
  buffer: "buffer.js",
  events: "events.js",
  util: "util.js",
  crypto: "crypto.js",
  url: "url.js",
  querystring: "querystring.js",
  assert: "assert.js",
  timers: "timers.js",
  "timers/promises": "timers-promises.js",
  string_decoder: "string_decoder.js",
  zlib: "zlib.js",
  stream: "stream.js",
  child_process: "child_process.js",
  tty: "tty.js",
  readline: "readline.js",
};

// The embedded launcher used by node_modules/.bin wrappers (kept in SHIM_SOURCES).
const BIN_EXEC = "bin-exec.js";

// Node-only globals we can install and the shim module that provides them.
export const GLOBAL_SHIMS = {
  process: "process.js",
  Buffer: "buffer.js",
  setImmediate: "set-immediate.js",
};

export function shimsDir() {
  return path.join(tjs.homeDir, ".txpm", "shims");
}

// ---------------------------------------------------------------------------
// User-defined custom shims (txpm.build.json#shims / package.json#txpm.shims)
// ---------------------------------------------------------------------------

function normalizeShimKey(key) {
  return String(key).trim().replace(/^node:/, "");
}

// loadCustomShims(cwd) -> Map<bareModuleName, absolutePath>
// Accepts bare (fs) and node:-prefixed (node:fs) keys. Relative paths resolve
// against the project root; missing files throw a clear error.
export async function loadCustomShims(cwd = tjs.cwd) {
  const out = new Map();
  const pkgPath = path.join(cwd, "package.json");
  const cfgPath = path.join(cwd, "txpm.build.json");

  const addFrom = async (file, shims, label) => {
    if (!shims || typeof shims !== "object") return;
    for (const [rawKey, rawVal] of Object.entries(shims)) {
      if (typeof rawVal !== "string" || !rawVal.trim()) continue;
      const mod = normalizeShimKey(rawKey);
      const abs = /^https?:\/\//i.test(rawVal) ? rawVal : path.resolve(cwd, rawVal);
      if (!/^https?:\/\//i.test(rawVal) && !(await exists(abs))) {
        throw new TxpmError(`${label}: custom shim for "${rawKey}" not found: ${abs}`);
      }
      out.set(mod, abs);
    }
  };

  if (await exists(pkgPath)) {
    try {
      const pkg = JSON.parse(await readText(pkgPath));
      if (pkg.txpm && pkg.txpm.shims) await addFrom(pkgPath, pkg.txpm.shims, "package.json#txpm.shims");
    } catch (e) {
      if (e && e.name === "TxpmError") throw e;
      // ignore malformed package.json here; callers report it elsewhere
    }
  }
  if (await exists(cfgPath)) {
    try {
      const cfg = JSON.parse(await readText(cfgPath));
      if (cfg.shims) await addFrom(cfgPath, cfg.shims, "txpm.build.json#shims");
    } catch (e) {
      if (e && e.name === "TxpmError") throw e;
      throw new TxpmError(`invalid txpm.build.json: ${errorMessage(e)}`);
    }
  }
  return out;
}

// hasShim(name, custom) -> true when a built-in or custom shim exists for a module.
export function hasShim(name, custom = null) {
  if (custom && custom.has(name)) return true;
  return Object.prototype.hasOwnProperty.call(SHIM_FILES, name);
}

// resolveShimPath(name, custom) -> absolute path of the shim module for a name.
export function resolveShimPath(name, custom = null) {
  if (custom && custom.has(name)) return custom.get(name);
  const file = SHIM_FILES[name];
  if (!file) return null;
  return path.join(shimsDir(), file);
}

function toFileUrl(p) {
  let s = String(p).replace(/\\/g, "/");
  if (!s.startsWith("/")) s = "/" + s;
  return "file://" + s;
}

// Path to a real tjs executable: the runtime itself when running on tjs, or
// the installed runtime when running as the compiled txpm binary.
export async function tjsBinary() {
  const exe = tjs.exePath || "";
  if (path.basename(exe).toLowerCase().startsWith("tjs")) return exe;
  const exeExt = path.sep === "\\" ? ".exe" : "";
  const relBin = path.join(".txpm", "bin");
  const candidates = [path.join(tjs.homeDir, relBin, "tjs" + exeExt), path.join(tjs.homeDir, relBin, "tjs")];
  const onPath = (tjs.env.PATH || tjs.env.Path || "").split(path.delimiter).filter(Boolean);
  for (const dir of onPath) candidates.push(path.join(dir, "tjs" + exeExt), path.join(dir, "tjs"));
  for (const c of candidates) {
    try {
      if (await exists(c)) return c;
    } catch {
      // keep looking
    }
  }
  return candidates[0];
}

const RUNNER_SOURCE = `// Generated by txpm - lazy shim runner (do not edit).
const cfg = JSON.parse(tjs.env.TXPM_RUN_CONFIG);
const imports = cfg.imports || {};
if (Object.keys(imports).length) tjs.setImportMap({ imports });
if (cfg.argv) globalThis.__txpmArgv = cfg.argv;
if (cfg.cwd) {
  try { tjs.chdir(cfg.cwd); } catch {}
}
for (const name of cfg.globals || []) {
  const url = imports["node:" + name] || imports[name] || cfg.globalFiles[name];
  const mod = await import(url);
  globalThis[name] = mod.default !== undefined ? mod.default : mod;
}
await import(cfg.target);
`;

let ready = false;

export async function ensureShims() {
  if (ready) return;
  const dir = shimsDir();
  await mkdirp(dir);
  for (const [fileName, source] of Object.entries(SHIM_SOURCES)) {
    await writeText(path.join(dir, fileName), source);
  }
  await writeText(path.join(dir, "runner.js"), RUNNER_SOURCE);
  await writeText(path.join(dir, "shims.version"), VERSION);
  ready = true;
}

// ---------------------------------------------------------------------------
// Detection: what does this file graph actually need?
// ---------------------------------------------------------------------------

const NODE_BUILTINS = new Set([
  "assert", "async_hooks", "buffer", "child_process", "cluster", "console", "constants", "crypto", "dgram", "diagnostics_channel",
  "dns", "domain", "events", "fs", "http", "http2", "https", "inspector", "module", "net", "os", "path", "perf_hooks", "process",
  "punycode", "querystring", "readline", "repl", "stream", "string_decoder", "sys", "timers", "tls", "trace_events", "tty", "url",
  "util", "v8", "vm", "worker_threads", "zlib", "sqlite", "sea", "test", "wasi",
]);

function stripExt(p) {
  return p.replace(/\.(mjs|cjs|js|json)$/i, "");
}

async function resolveImportFile(fromFile, spec) {
  const clean = spec.split(/[?#]/)[0];
  if (!clean.startsWith(".")) return null;
  const base = path.resolve(path.dirname(fromFile), clean);
  for (const cand of [base, base + ".js", base + ".mjs", base + ".cjs", path.join(base, "index.js"), path.join(base, "index.mjs")]) {
    if (await exists(cand)) return cand;
  }
  return null;
}

async function resolveBarePackage(cwd, spec) {
  // bare package import -> node_modules/<name>/package.json entry
  const parts = spec.split("/");
  const name = spec.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0];
  const sub = spec.startsWith("@") ? parts.slice(2).join("/") : parts.slice(1).join("/");
  const pkgDir = path.join(cwd, "node_modules", ...name.split("/"));
  const pkgJsonPath = path.join(pkgDir, "package.json");
  if (!(await exists(pkgJsonPath))) return null;
  if (sub) {
    const direct = path.join(pkgDir, sub);
    for (const cand of [direct, direct + ".js", direct + ".mjs", direct + ".cjs"]) if (await exists(cand)) return cand;
    return null;
  }
  try {
    const pkg = JSON.parse(await readText(pkgJsonPath));
    let entry = null;
    if (pkg.exports) {
      const root = typeof pkg.exports === "string" ? pkg.exports : pkg.exports["."] || pkg.exports;
      const pick = (n) => {
        if (!n) return null;
        if (typeof n === "string") return n;
        if (typeof n === "object") {
          for (const k of ["import", "default", "module", "require"]) if (n[k]) return pick(n[k]);
          for (const v of Object.values(n)) {
            const r = pick(v);
            if (r) return r;
          }
        }
        return null;
      };
      entry = pick(root);
    }
    if (!entry) entry = pkg.module || pkg.main || "index.js";
    const full = path.join(pkgDir, entry);
    if (await exists(full)) return full;
    for (const cand of [full + ".js", full + ".mjs", path.join(full, "index.js")]) if (await exists(cand)) return cand;
  } catch {
    return null;
  }
  return null;
}

async function resolveCjsBuiltin(spec, fromDir) {
  // require("fs") style bare specifiers are intentionally not resolved as packages when they are builtins
  return NODE_BUILTINS.has(spec) ? spec : null;
}

// detectNeeds(filePath, cwd) -> { modules: Set<string>, globals: Set<string>, cjs: boolean }
export async function detectNeeds(filePath, cwd = tjs.cwd, custom = null) {
  const modules = new Set();
  const globals = new Set();
  const seen = new Set();
  const queue = [path.resolve(filePath)];
  let cjs = false;
  const MAX = 250;

  while (queue.length && seen.size < MAX) {
    const file = queue.shift();
    if (!file || seen.has(file)) continue;
    seen.add(file);
    if (!/\.(js|mjs|cjs)$/i.test(file)) continue;
    let src;
    try {
      src = await readText(file);
    } catch {
      continue;
    }
    const { keep, bare } = lexJs(src);
    if (/\bmodule\.exports\b|\bexports\.[\w$]+\s*=/.test(bare)) cjs = true;

    for (const imp of extractImports(keep)) {
      const spec = imp.spec;
      let builtin = null;
      if (spec.startsWith("node:")) builtin = spec.slice(5);
      else if (NODE_BUILTINS.has(spec) || SHIM_FILES[spec] || (custom && custom.has(spec))) builtin = spec;
      // Subpath built-ins we shim (e.g. timers/promises) or that are Node built-ins.
      else {
        const slash = spec.indexOf("/");
        if (slash !== -1) {
          const parent = spec.slice(0, slash);
          if (SHIM_FILES[spec] || NODE_BUILTINS.has(parent) || (custom && custom.has(spec))) builtin = spec;
        }
      }

      if (builtin) {
        if (SHIM_FILES[builtin] || (custom && custom.has(builtin))) modules.add(builtin);
        continue;
      }
      if (spec.startsWith(".")) {
        const target = await resolveImportFile(file, spec);
        if (target && !seen.has(target)) queue.push(target);
        continue;
      }
      // bare package (or subpath): crawl into node_modules entry
      const pkgFile = await resolveBarePackage(cwd, spec);
      if (pkgFile && !seen.has(pkgFile)) queue.push(pkgFile);
    }

    for (const g of Object.keys(GLOBAL_SHIMS)) {
      const n = countIdentifier(bare, g);
      if (n) globals.add(g);
    }
  }

  return { modules, globals, cjs, scanned: seen.size };
}

// ---------------------------------------------------------------------------
// Runner config
// ---------------------------------------------------------------------------

export async function buildRunConfig(targetFile, { args = [], cwd = tjs.cwd, extraModules = [], extraGlobals = [], custom = null } = {}) {
  await ensureShims();
  const customShims = custom || (await loadCustomShims(cwd));
  const needs = await detectNeeds(targetFile, cwd, customShims);
  const modules = new Set([...needs.modules, ...extraModules]);
  const globals = new Set([...needs.globals, ...extraGlobals]);
  const dir = shimsDir();
  const imports = {};
  const customModules = [];

  for (const mod of modules) {
    if (customShims.has(mod)) {
      // User-defined shim wins over the built-in.
      const url = /^https?:\/\//i.test(customShims.get(mod)) ? customShims.get(mod) : toFileUrl(customShims.get(mod));
      imports["node:" + mod] = url;
      imports[mod] = url;
      customModules.push(mod);
      continue;
    }
    const file = SHIM_FILES[mod];
    if (!file) continue;
    const url = toFileUrl(path.join(dir, file));
    imports["node:" + mod] = url;
    imports[mod] = url;
  }

  const config = {
    target: toFileUrl(path.resolve(targetFile)),
    argv: [tjs.exePath, path.resolve(targetFile), ...args],
    cwd: path.resolve(cwd),
    imports,
    globals: [...globals],
    globalFiles: {},
  };
  for (const g of globals) config.globalFiles[g] = toFileUrl(path.join(dir, GLOBAL_SHIMS[g]));
  return { config, needs: { modules, globals, cjs: needs.cjs, scanned: needs.scanned, customModules } };
}

export async function spawnWithShims(targetFile, { args = [], cwd = tjs.cwd, extraModules = [], extraGlobals = [], stdio = "inherit" } = {}) {
  const { config, needs } = await buildRunConfig(targetFile, { args, cwd, extraModules, extraGlobals });
  const hasShims = Object.keys(config.imports).length > 0 || config.globals.length > 0;
  const runner = path.join(shimsDir(), "runner.js");
  const tjsExe = await tjsBinary();
  if (!hasShims && !needs.cjs) {
    // Pure txiki.js: no aliases, no runner.
    const child = tjs.spawn([tjsExe, "run", path.resolve(targetFile), ...args], { env: tjs.env, cwd: config.cwd, stdout: stdio, stderr: stdio, stdin: stdio });
    const status = await child.wait();
    return { code: status.exit_status ?? 0, needs, hasShims: false };
  }
  const env = { ...tjs.env, TXPM_RUN_CONFIG: JSON.stringify(config) };
  const child = tjs.spawn([tjsExe, "run", runner], { env, cwd: config.cwd, stdout: stdio, stderr: stdio, stdin: stdio });
  const status = await child.wait();
  return { code: status.exit_status ?? 0, needs, hasShims: true };
}

export function describeNeeds(needs) {
  const mods = [...needs.modules];
  const globs = [...needs.globals];
  if (!mods.length && !globs.length) return null;
  const parts = [];
  if (mods.length) parts.push("node:" + mods.join(", node:"));
  if (globs.length) parts.push(globs.join(", "));
  return parts.join(" + ");
}
