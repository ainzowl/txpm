// src/build.js - txpm build: single-binary bundler & cross-platform compiler.
//
// Pipeline: resolve entry -> detect lazy shims (src/shimhost.js) -> bundle once
// with tjs bundle into <outDir>/.tmp/ -> for each target, embed the bundle as
// bytecode onto that target's tjs runtime binary -> summary table.

import { path, exists, readText, readJson, writeText, mkdirp, removeAll, green, yellow, red, bold, dim, cyan, errorMessage } from "./util.js";
import { TxpmError } from "./registry.js";
import { detectNeeds, SHIM_FILES, GLOBAL_SHIMS, tjsBinary, loadCustomShims } from "./shimhost.js";
import { unzip } from "./zip.js";

// ---------------------------------------------------------------------------
// 1. Official target matrix (canonical names)
// ---------------------------------------------------------------------------

export const TARGETS = {
  "win32-x64": { os: "win32", arch: "x64", exe: ".exe", asset: "txiki-windows-x86_64.zip" },
  "linux-x64": { os: "linux", arch: "x64", exe: "", asset: "txiki-linux-x86_64.zip" },
  "linux-arm64": { os: "linux", arch: "arm64", exe: "", asset: "txiki-linux-arm64.zip" },
  "darwin-x64": { os: "darwin", arch: "x64", exe: "", asset: "txiki-macos-x86_64.zip" },
  "darwin-arm64": { os: "darwin", arch: "arm64", exe: "", asset: "txiki-macos-arm64.zip" },
};

export const CANONICAL_TARGETS = Object.keys(TARGETS);

// Friendly aliases accepted on the CLI (never in txpm.build.json).
export const TARGET_ALIASES = {
  windows: "win32-x64",
  win: "win32-x64",
  win32: "win32-x64",
  "win32-x64": "win32-x64",
  linux: "linux-x64",
  "linux-x64": "linux-x64",
  linuxarm: "linux-arm64",
  "linux-arm": "linux-arm64",
  "linux-arm64": "linux-arm64",
  macos: "darwin-arm64",
  mac: "darwin-arm64",
  darwin: "darwin-arm64",
  "darwin-arm64": "darwin-arm64",
  "macos-arm64": "darwin-arm64",
  "macos-x64": "darwin-x64",
  darwinintel: "darwin-x64",
  "darwin-intel": "darwin-x64",
  "darwin-x64": "darwin-x64",
};

export function isCanonicalTarget(name) {
  return Object.prototype.hasOwnProperty.call(TARGETS, name);
}

export function resolveTargetName(input) {
  const raw = String(input || "").trim().toLowerCase();
  if (Object.prototype.hasOwnProperty.call(TARGET_ALIASES, raw)) return TARGET_ALIASES[raw];
  throw new TxpmError(`unknown target "${input}". Valid targets: ${CANONICAL_TARGETS.join(", ")}`);
}

export function hostTarget() {
  const os = path.sep === "\\" ? "win32" : /^darwin/i.test(tjs.env.OSTYPE || "") ? "darwin" : "linux";
  const a = (tjs.env.PROCESSOR_ARCHITECTURE || "").toLowerCase();
  const arch = a === "arm64" ? "arm64" : a === "x86" ? "x64" : "x64";
  const key = `${os}-${arch}`;
  return isCanonicalTarget(key) ? key : "win32-x64";
}

// ---------------------------------------------------------------------------
// 2. Config file txpm.build.json (strict canonical names only)
// ---------------------------------------------------------------------------

export async function loadBuildConfig(root, configPath) {
  const file = configPath ? path.resolve(root, configPath) : path.join(root, "txpm.build.json");
  if (!(await exists(file))) {
    if (configPath) throw new TxpmError("build config not found: " + file);
    return { file: null, config: null };
  }
  let config;
  try {
    config = await readJson(file);
  } catch (e) {
    throw new TxpmError(`invalid build config ${file}: ${errorMessage(e)}`);
  }
  if (typeof config !== "object" || config === null) throw new TxpmError(`invalid build config ${file}: expected a JSON object`);

  // Accept either `targets: ["win32-x64", ...]` or inline objects
  // `{ "target": "linux-x64", "runtime": "..." }` inside `targets`.
  if (config.targets !== undefined) {
    if (!Array.isArray(config.targets)) throw new TxpmError(`txpm.build.json: "targets" must be an array`);
    const normalized = [];
    for (const item of config.targets) {
      if (typeof item === "string") {
        if (!isCanonicalTarget(item)) {
          throw new TxpmError(
            `txpm.build.json: invalid target "${item}". ` +
              `txpm.build.json requires official canonical names only: ${CANONICAL_TARGETS.join(", ")}` +
              (typeof item === "string" && TARGET_ALIASES[item.trim().toLowerCase()]
                ? ` (did you mean "${TARGET_ALIASES[item.trim().toLowerCase()]}"?)`
                : "")
          );
        }
        normalized.push(item);
      } else if (item && typeof item === "object" && typeof item.target === "string") {
        if (!isCanonicalTarget(item.target)) {
          throw new TxpmError(
            `txpm.build.json: invalid target "${item.target}". ` +
              `txpm.build.json requires official canonical names only: ${CANONICAL_TARGETS.join(", ")}`
          );
        }
        normalized.push(item.target);
        if (item.runtime) {
          config.runtimes = config.runtimes || {};
          config.runtimes[item.target] = item.runtime;
        }
      } else {
        throw new TxpmError(`txpm.build.json: each entry in "targets" must be a canonical target string or { "target", "runtime" }`);
      }
    }
    config.targets = normalized;
  }
  if (config.runtimes !== undefined) {
    if (typeof config.runtimes !== "object" || config.runtimes === null || Array.isArray(config.runtimes)) {
      throw new TxpmError(`txpm.build.json: "runtimes" must be an object mapping canonical targets to a path or URL`);
    }
    for (const key of Object.keys(config.runtimes)) {
      if (!isCanonicalTarget(key)) {
        throw new TxpmError(
          `txpm.build.json: invalid target "${key}" in "runtimes". ` +
            `txpm.build.json requires official canonical names only: ${CANONICAL_TARGETS.join(", ")}`
        );
      }
    }
  }
  return { file, config };
}

// ---------------------------------------------------------------------------
// 3. Runtime resolution (cache / custom path / URL)
// ---------------------------------------------------------------------------

function targetsDir() {
  return path.join(tjs.homeDir, ".txpm", "targets");
}

function cachedRuntimePath(target) {
  const t = TARGETS[target];
  return path.join(targetsDir(), target, "tjs" + t.exe);
}

async function latestRelease() {
  const res = await fetch("https://api.github.com/repos/saghul/txiki.js/releases/latest", {
    headers: { accept: "application/json", "user-agent": "txpm/0.1.0 (txiki.js)" },
  });
  if (!res.ok) throw new TxpmError("GitHub API error " + res.status);
  return await res.json();
}

async function downloadToFile(url, dest) {
  const res = await fetch(url, { headers: { "user-agent": "txpm/0.1.0 (txiki.js)" } });
  if (!res.ok) throw new TxpmError(`download failed (HTTP ${res.status}): ${url}`);
  const bytes = new Uint8Array(await res.arrayBuffer());
  await mkdirp(path.dirname(dest));
  await tjs.writeFile(dest, bytes);
  return dest;
}

const IS_ZIP = (p) => /\.zip$/i.test(p);
const IS_TAR = (p) => /\.(tar|tgz|tar\.gz|tar\.xz|tar\.bz2)$/i.test(p);

// Materialize a local path or URL into an executable runtime file path.
async function materializeRuntime(source, target, workDir) {
  const t = TARGETS[target];
  let localFile = source;

  if (/^https?:\/\//i.test(source)) {
    const dl = path.join(workDir, path.basename(new URL(source).pathname) || "runtime-download");
    await downloadToFile(source, dl);
    localFile = dl;
  } else {
    localFile = path.resolve(localFile);
    if (!(await exists(localFile))) throw new TxpmError(`runtime not found: ${localFile}`);
  }

  if (IS_ZIP(localFile)) {
    const bytes = await tjs.readFile(localFile);
    const files = await unzip(bytes);
    const binName = "tjs" + t.exe;
    const hit =
      files.find((f) => path.basename(f.name).toLowerCase() === binName.toLowerCase()) ||
      files.find((f) => path.basename(f.name).toLowerCase().startsWith("tjs"));
    if (!hit) throw new TxpmError(`no tjs binary found in archive ${localFile}`);
    const out = path.join(workDir, "tjs" + t.exe);
    await mkdirp(workDir);
    await tjs.writeFile(out, hit.data);
    if (t.os !== "win32") await tjs.chmod(out, 0o755).catch(() => {});
    return { path: out, source };
  }

  // Plain tjs binary (or non-zip archive: cannot unpack without platform tools).
  if (IS_TAR(localFile)) throw new TxpmError(`unsupported archive format for runtime: ${localFile} (use a .zip or a plain tjs binary)`);
  const out = path.join(workDir, "tjs" + t.exe);
  if (path.resolve(localFile) !== path.resolve(out)) {
    await mkdirp(workDir);
    await tjs.writeFile(out, await tjs.readFile(localFile));
    if (t.os !== "win32") await tjs.chmod(out, 0o755).catch(() => {});
  }
  return { path: out, source };
}

// Resolve the runtime binary for a target following the documented order:
//   CLI --runtime > build config runtimes[target] > cache > official release.
export async function resolveRuntime(target, { cliRuntime = null, config = null, workDir, log = () => {} } = {}) {
  const t = TARGETS[target];

  if (cliRuntime) {
    log(dim(`txpm: using --runtime for ${target}`));
    return await materializeRuntime(cliRuntime, target, path.join(workDir, "cli-runtime-" + target));
  }

  const configRuntime = config && config.runtimes && config.runtimes[target];
  if (configRuntime) {
    log(dim(`txpm: using configured runtime for ${target}: ${configRuntime}`));
    return await materializeRuntime(configRuntime, target, path.join(workDir, "cfg-runtime-" + target));
  }

  const cached = cachedRuntimePath(target);
  if (await exists(cached)) {
    log(dim(`txpm: using cached runtime for ${target}: ${cached}`));
    return { path: cached, source: cached };
  }

  // Download the official release asset (same zip reader as the runtime bootstrap).
  log(`txpm: fetching official txiki.js runtime for ${target}...`);
  const rel = await latestRelease();
  let asset = (rel.assets || []).find((a) => a.name === t.asset);
  if (!asset && t.os === "win32" && t.arch === "x64") asset = (rel.assets || []).find((a) => a.name === "txiki-windows-x86_64.zip");
  if (!asset) {
    throw new TxpmError(
      `no official txiki.js release asset "${t.asset}" for target ${target} in ${rel.tag_name}. ` +
        `Official assets: ${(rel.assets || []).map((a) => a.name).join(", ") || "none"}. ` +
        `Provide one via --runtime <path|url> or txpm.build.json#runtimes["${target}"].`
    );
  }
  const dl = path.join(workDir, `official-${target}.zip`);
  await downloadToFile(asset.browser_download_url, dl);
  const bin = await materializeRuntime(dl, target, path.join(workDir, "official-runtime-" + target));
  await mkdirp(path.dirname(cached));
  await tjs.writeFile(cached, await tjs.readFile(bin.path));
  if (t.os !== "win32") await tjs.chmod(cached, 0o755).catch(() => {});
  return { path: cached, source: asset.browser_download_url };
}

// ---------------------------------------------------------------------------
// 4. Bundling (once) with lazy shim aliases + global inject
// ---------------------------------------------------------------------------

async function writeInjectFile(shimDir, globals) {
  const lines = [];
  for (const g of globals) {
    const file = path.join(shimDir, GLOBAL_SHIMS[g]).replace(/\\/g, "/");
    lines.push(`export { default as ${g} } from ${JSON.stringify(file)};`);
  }
  const injectFile = path.join(shimDir, "__txpm_inject__.js");
  await writeText(injectFile, lines.join("\n") + "\n");
  return injectFile;
}

export async function associateShims(entryAbs, { shimDir, cwd = tjs.cwd, custom = null } = {}) {
  const customShims = custom || (await loadCustomShims(cwd));
  const needs = await detectNeeds(entryAbs, cwd, customShims);
  const aliases = [];
  for (const mod of needs.modules) {
    if (customShims.has(mod)) {
      // User-defined shim wins over the built-in.
      aliases.push({ flag: `--alias:node:${mod}=${customShims.get(mod)}`, mod, file: customShims.get(mod), custom: true });
      continue;
    }
    const file = path.join(shimDir, SHIM_FILES[mod]);
    aliases.push({ flag: `--alias:node:${mod}=${file}`, mod, file });
  }
  // Globals are handled through an esbuild --inject file (no alias needed).
  const globals = [...needs.globals];
  return { needs, aliases, globals, customShims };
}

async function runBundle(bundleArgs, cwd) {
  const tjsExe = await tjsBinary();
  const child = tjs.spawn([tjsExe, "bundle", ...bundleArgs], { cwd, env: tjs.env, stdout: "pipe", stderr: "pipe" });
  const [stdout, stderr] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text()]);
  const status = await child.wait();
  if ((status.exit_status ?? 1) !== 0) {
    throw new TxpmError(`tjs bundle failed (${status.exit_status}):\n${stderr || stdout}`);
  }
  return { stdout, stderr };
}

// ---------------------------------------------------------------------------
// 5. Compile: runtime bytes + bytecode + trailer ("tx1k1.js" + u32 LE offset)
// ---------------------------------------------------------------------------

export async function embedBytecode(runtimeBytes, bundleBytes, bundleName, outPath, target) {
  const compiled = tjs.engine.compile(bundleBytes, bundleName);
  const bytecode = tjs.engine.serialize(compiled);
  const magic = new TextEncoder().encode("tx1k1.js");
  const trailerSize = 12;
  const offset = runtimeBytes.length;
  const out = new Uint8Array(offset + bytecode.length + trailerSize);
  out.set(runtimeBytes, 0);
  out.set(bytecode, offset);
  out.set(magic, offset + bytecode.length);
  new DataView(out.buffer).setUint32(offset + bytecode.length + 8, offset, true);
  await mkdirp(path.dirname(outPath));
  await tjs.writeFile(outPath, out);
  if (TARGETS[target].os !== "win32") await tjs.chmod(outPath, 0o755).catch(() => {});
  return { size: out.length, bytecodeSize: bytecode.length };
}

// ---------------------------------------------------------------------------
// 6. Entry resolution
// ---------------------------------------------------------------------------

async function resolveEntry(root, { entryFlag, config, pkg }) {
  const candidates = [];
  if (entryFlag) candidates.push(entryFlag);
  if (config && config.entry) candidates.push(config.entry);
  if (pkg && typeof pkg.main === "string") candidates.push(pkg.main);
  if (pkg && pkg.bin) {
    if (typeof pkg.bin === "string") candidates.push(pkg.bin);
    else if (typeof pkg.bin === "object") {
      const first = Object.values(pkg.bin)[0];
      if (first) candidates.push(first);
    }
  }
  for (const c of candidates) {
    const abs = path.resolve(root, c);
    if (await exists(abs)) return abs;
    for (const ext of [".js", ".mjs", ".cjs", "/index.js"]) {
      if (await exists(abs + ext)) return abs + ext;
    }
  }
  return null;
}

function sanitizeName(name) {
  return String(name).replace(/[<>:"/\\|?*\x00-\x1f]/g, "-").replace(/^\.+/, "").trim() || "app";
}

// ---------------------------------------------------------------------------
// 7. Main build driver
// ---------------------------------------------------------------------------

export async function build(root, opts = {}) {
  const log = opts.log || ((t) => console.log(t));
  const cwd = root || tjs.cwd;

  // Config + package.json
  const { config, file: configFile } = await loadBuildConfig(cwd, opts.config);
  const outDir = path.resolve(cwd, opts.outDir || (config && config.outDir) || "dist");
  let pkg = {};
  const pkgPath = path.join(cwd, "package.json");
  if (await exists(pkgPath)) {
    try {
      pkg = await readJson(pkgPath);
    } catch {
      pkg = {};
    }
  }

  // Targets
  let targetInputs = [];
  if (opts.all) targetInputs = [...CANONICAL_TARGETS];
  else if (opts.targets && opts.targets.length) targetInputs = opts.targets;
  else if (config && config.targets && config.targets.length) targetInputs = config.targets;
  else targetInputs = [hostTarget()];

  // CLI aliases are friendly; config values are already canonical (validated).
  const fromCli = !opts.all && opts.targets && opts.targets.length;
  const targets = [];
  for (const t of targetInputs) {
    const resolved = fromCli ? resolveTargetName(t) : t;
    if (!isCanonicalTarget(resolved)) throw new TxpmError(`unknown target: ${t}`);
    if (!targets.includes(resolved)) targets.push(resolved);
  }

  if (opts.runtime && targets.length > 1) {
    throw new TxpmError("--runtime can only be used with a single target");
  }

  const name = sanitizeName(opts.name || (config && config.name) || pkg.name || (opts.entryFlag ? path.basename(opts.entryFlag).replace(/\.[^.]+$/, "") : null) || path.basename(cwd));
  const entry = await resolveEntry(cwd, { entryFlag: opts.entryFlag, config, pkg });
  if (!entry) {
    throw new TxpmError("could not resolve an entry file (use --entry <file>, txpm.build.json#entry, or package.json#main/bin)");
  }

  const tmpDir = path.join(outDir, ".tmp");
  await mkdirp(tmpDir);
  await mkdirp(outDir);

  // Lazy shim association over the entry graph.
  const { ensureShims, shimsDir } = await import("./shimhost.js");
  await ensureShims();
  const shimDir = shimsDir();
  const { needs, aliases, globals } = await associateShims(entry, { shimDir, cwd });

  const bundlePath = path.join(tmpDir, `${name}.bundle.js`);
  const bundleArgs = [entry, bundlePath];
  for (const a of aliases) bundleArgs.push(a.flag);
  if (globals.length) {
    const injectFile = await writeInjectFile(shimDir, globals);
    bundleArgs.push(`--inject:${injectFile}`);
  }

  const needsDesc = [...needs.modules].sort().join(", ");
  const globalsDesc = [...needs.globals].sort().join(", ");
  if (aliases.length || globals.length) {
    log(dim(`txpm: lazy shims -> ${[needsDesc && "node:" + needsDesc, globalsDesc].filter(Boolean).join(" + ")}`));
  } else {
    log(dim("txpm: no NEEDS_SHIM APIs detected â€” bundling with zero shim aliases"));
  }

  // Bundle exactly once.
  log(`txpm: bundling ${path.relative(cwd, entry) || entry}...`);
  await runBundle(bundleArgs, cwd);
  const bundleBytes = new Uint8Array(await tjs.readFile(bundlePath));

  // Compile per target. A single target for the local host uses the bare name;
  // any multi-target or non-host build gets the "-<target>" suffix. A failure
  // on one target does not stop the others; failures are reported at the end.
  const results = [];
  const failures = [];
  const singleHost = targets.length === 1 && targets[0] === hostTarget();
  for (const target of targets) {
    try {
      const { path: rt, source } = await resolveRuntime(target, { cliRuntime: opts.runtime, config, workDir: tmpDir, log });
      const runtimeBytes = new Uint8Array(await tjs.readFile(rt));
      const withSuffix = targets.length > 1 || !singleHost;
      const outName = (withSuffix ? `${name}-${target}` : name) + TARGETS[target].exe;
      const outPath = path.join(outDir, outName);
      const { size, bytecodeSize } = await embedBytecode(runtimeBytes, bundleBytes, `${name}.bundle.js`, outPath, target);
      results.push({ target, outPath, size, runtime: rt, runtimeSource: source, bytecodeSize });
    } catch (e) {
      failures.push({ target, error: errorMessage(e) });
    }
  }

  // Cleanup temp dir.
  await removeAll(tmpDir);

  // Summary.
  log("");
  log(bold("Built binaries"));
  for (const r of results) {
    log(`  ${green("✔")} ${r.outPath}  ${dim(`[${r.target}]`)}  ${Math.round(r.size / 1024)} KB  ${dim("runtime: " + (r.runtimeSource || r.runtime))}`);
  }
  log("");
  for (const f of failures) log(`  ${red("✘")} ${f.target}: ${f.error}`);
  log(dim(`${results.length} target(s) built, ${failures.length} failed, ${Math.round(results.reduce((a, r) => a + r.size, 0) / 1024)} KB total`));
  if (configFile) log(dim(`config: ${configFile}`));

  return { name, entry, bundlePath, results, failures, needs };
}
