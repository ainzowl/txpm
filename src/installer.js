// src/installer.js - node_modules extractor, dependency walker and project
// manifest / txpm.lock updater. Standard node_modules layout, flat txpm.lock.
//
// Nothing here shells out to npm/node: everything is done in-process with
// tjs.* globals + the Web APIs available in txiki.js.

import { path, exists, readJson, writeJson, readText, writeText, mkdirp, removeAll, green, yellow, red, dim, bold } from "./util.js";
import { extractToDisk, indexEntries } from "./tar.js";
import { parseSpec, resolveVersion, fetchMetadata, fetchTarball, makeRangeMatcher, TxpmError } from "./registry.js";
import { analyzePackage, formatReport, VERDICTS } from "./checker.js";
import { findInRegistry, findCompatibleInRegistry, registerInstall, storePath } from "./cache.js";
import { getAlternatives, formatAlternatives } from "./alternatives.js";
import { spawnWithShims, detectNeeds } from "./shimhost.js";
import { lexJs, extractImports, countIdentifier } from "./lexer.js";

// ---------------------------------------------------------------------------
// Project layout
// ---------------------------------------------------------------------------

function projectPaths(root) {
  const nm = path.join(root, "node_modules");
  return {
    root,
    nm,
    bin: path.join(nm, ".bin"),
    pkgPath: path.join(root, "package.json"),
    lockPath: path.join(root, "txpm.lock"),
  };
}

export async function readProject(root) {
  const p = projectPaths(root);
  let pkg = {};
  if (await exists(p.pkgPath)) {
    try {
      pkg = await readJson(p.pkgPath);
    } catch (e) {
      throw new TxpmError("invalid package.json: " + (e && e.message ? e.message : e));
    }
  }
  let lock = {};
  if (await exists(p.lockPath)) {
    try {
      lock = await readJson(p.lockPath);
    } catch {
      lock = {};
    }
  }
  return { pkg, lock, paths: p };
}

// ---------------------------------------------------------------------------
// Interop with npm / pnpm / yarn: detect their lockfiles and never clobber them
// ---------------------------------------------------------------------------

export async function detectForeignLock(root) {
  for (const [file, pm] of [
    ["package-lock.json", "npm"],
    ["pnpm-lock.yaml", "pnpm"],
    ["yarn.lock", "yarn"],
  ]) {
    if (await exists(path.join(root, file))) return { file, pm };
  }
  return null;
}

function shimPathsDisabled() {
  return false;
}

function sortedObject(obj) {
  const out = {};
  for (const k of Object.keys(obj || {}).sort()) out[k] = obj[k];
  return out;
}

export async function writeManifest(root, pkg) {
  const p = projectPaths(root);
  if (pkg.dependencies && typeof pkg.dependencies === "object") pkg.dependencies = sortedObject(pkg.dependencies);
  await writeJson(p.pkgPath, pkg);
}

export async function writeLock(root, lock) {
  const p = projectPaths(root);
  await writeJson(p.lockPath, sortedObject(lock));
}

function packageDir(paths, name) {
  return path.join(paths.nm, ...name.split("/"));
}

// ---------------------------------------------------------------------------
// node_modules/.bin links
// ---------------------------------------------------------------------------

function binEntries(pkg) {
  if (!pkg.bin) return [];
  if (typeof pkg.bin === "string") return [[pkg.name.split("/").pop(), pkg.bin]];
  if (typeof pkg.bin === "object") return Object.entries(pkg.bin);
  return [];
}

async function linkBins(paths, name, pkg, pkgDir) {
  const entries = binEntries(pkg);
  if (!entries.length) return;
  await mkdirp(paths.bin);
  const execScript = await ensureBinExec();
  for (const [binName, relTarget] of entries) {
    const target = path.resolve(path.join(pkgDir, relTarget));
    const targetLit = target.replace(/\\/g, "/");
    if (processIsWindows()) {
      const wrapper = `@ECHO off\r\ntjs run "${execScript.replace(/\\/g, "\\")}" "${targetLit}" %*\r\n`;
      await writeText(path.join(paths.bin, binName + ".cmd"), wrapper);
    } else {
      const wrapper = `#!/bin/sh\nexec tjs run "${execScript.replace(/\\/g, "\\")}" "${targetLit}" "$@"\n`;
      await writeText(path.join(paths.bin, binName), wrapper);
      await tjs.chmod(path.join(paths.bin, binName), 0o755).catch(() => {});
    }
  }
}

// Writes the lazy-shim launcher used by node_modules/.bin wrappers into
// ~/.txpm/shims/bin-exec.js. It only injects shims when the target uses them.
async function ensureBinExec() {
  const { ensureShims, shimsDir } = await import("./shimhost.js");
  await ensureShims(); // keeps all shims + launcher in sync with this txpm version
  return path.join(shimsDir(), "bin-exec.js");
}

function processIsWindows() {
  return path.sep === "\\";
}

// Recursively copy a package directory (used for local-registry reuse).
async function copyDir(from, to) {
  await mkdirp(to);
  const iter = await tjs.readDir(from);
  for await (const e of iter) {
    const src = path.join(from, e.name);
    const dst = path.join(to, e.name);
    if (e.isDirectory) {
      await copyDir(src, dst);
    } else if (e.isFile) {
      await tjs.writeFile(dst, await tjs.readFile(src));
    }
  }
}

// ---------------------------------------------------------------------------
// Install a single package tree
// ---------------------------------------------------------------------------

// Returns { added, skipped } where added is an array of "name@version".
async function installTree(root, name, range, options = {}) {
  const paths = projectPaths(root);
  const lock = options.lock;
  const seen = options.seen || (options.seen = new Set());
  const added = options.added || (options.added = []);
  const skipped = options.skipped || (options.skipped = []);

  const dir = packageDir(paths, name);
  const installedPkgPath = path.join(dir, "package.json");

  // Skip already-installed packages whose version satisfies the range.
  if (!options.force && (await exists(installedPkgPath))) {
    try {
      const installed = await readJson(installedPkgPath);
      const matcher = makeRangeMatcher(range || "latest");
      if (installed.version && (!matcher || matcher(installed.version))) {
        skipped.push(`${name}@${installed.version}`);
        if (!seen.has(name)) {
          seen.add(name);
          // Still need the package's own deps? They were installed alongside it
          // before; only walk when the caller explicitly wants verification.
        }
        return { added, skipped };
      }
    } catch {
      // corrupt package.json -> reinstall
    }
  }

  // Zero-network reuse: if the local registry already has a version matching
  // this range (or the check already scanned an installed copy), install it
  // without touching the npm registry.
  if (!options.meta && !options.noLocalReuse) {
    const matcher = makeRangeMatcher(range || "latest");
    const hit = await findCompatibleInRegistry(name, range === "latest" || !range ? null : matcher);
    if (hit && hit.pathOk) {
      try {
        await mkdirp(paths.nm);
        await removeAll(dir);
        await mkdirp(dir);
        await copyDir(hit.path, dir);
        let pkg = {};
        try {
          pkg = JSON.parse(await readText(path.join(dir, "package.json")));
        } catch {
          pkg = {};
        }
        await linkBins(paths, name, pkg, dir);
        const key = `${name}@${hit.version}`;
        seen.add(key);
        lock[name] = { version: hit.version, tarball: null, integrity: hit.integrity || null };
        added.push(`${key} (local)`);
        for (const [dep, depRange] of Object.entries(pkg.dependencies || {})) {
          await installTree(root, dep, depRange, { ...options, meta: undefined, tarball: undefined, pkg: undefined });
        }
        for (const [dep, depRange] of Object.entries(pkg.optionalDependencies || {})) {
          try {
            await installTree(root, dep, depRange, { ...options, meta: undefined, tarball: undefined, pkg: undefined });
          } catch {
            // optional
          }
        }
        return { added, skipped };
      } catch {
        // fall through to normal resolution
      }
    }
  }

  const meta = options.meta || (await fetchMetadata(name, (await resolveVersion(name, range || "latest"))));
  const key = meta.name + "@" + meta.version;
  if (seen.has(key)) return { added, skipped };
  seen.add(key);

  // ---- Local registry lookup (pnpm-style): reuse an installed copy from another
  //      project or the content-addressable store instead of downloading.
  let reused = false;
  if (!options.noLocalReuse) {
    const regEntry = await findInRegistry(meta.name, meta.version);
    if (regEntry && regEntry.pathOk) {
      // Copy the existing installed directory.
      try {
        await mkdirp(paths.nm);
        await removeAll(dir);
        await mkdirp(dir);
        await copyDir(regEntry.path, dir);
        reused = true;
      } catch {
        reused = false;
      }
    }
  }

  let tarball = options.tarball || null;
  let pkg = options.pkg || null;
  if (!reused) {
    tarball = tarball || (await fetchTarball(meta));
    await mkdirp(paths.nm);
    await removeAll(dir);
    await mkdirp(dir);
    await extractToDisk(tarball.entries, dir, { stripPrefix: "package/" });
    const pkgEntry = indexEntries(tarball.entries, "package/").get("package.json");
    pkg = pkg || (pkgEntry ? JSON.parse(new TextDecoder().decode(pkgEntry.data)) : {});
  } else {
    try {
      pkg = JSON.parse(await readText(path.join(dir, "package.json")));
    } catch {
      pkg = {};
    }
  }
  await linkBins(paths, name, pkg, dir);

  // Record in the global registry index + content-addressable store.
  try {
    const integrity = (meta.dist && meta.dist.integrity) || (tarball && tarball.integrity) || null;
    if (tarball && tarball.integrity && tarball.entries && !options.tarball) {
      // fetchTarball already stored the compressed bytes; ensure path is known.
    }
    await registerInstall(root, meta.name, meta.version, dir, integrity, integrity ? storePath(integrity) : null);
  } catch {
    // registry index is best-effort
  }

  lock[name] = {
    version: meta.version,
    tarball: (tarball && tarball.url) || (meta.dist && meta.dist.tarball) || null,
    integrity: (tarball && tarball.integrity) || (meta.dist && meta.dist.integrity) || null,
  };
  added.push(reused ? `${key} (local)` : key);

  // Dependencies first (recursively), then optional dependencies best-effort.
  const deps = meta.dependencies || {};
  for (const [dep, depRange] of Object.entries(deps)) {
    await installTree(root, dep, depRange, { ...options, meta: undefined, tarball: undefined, pkg: undefined });
  }
  const optDeps = meta.optionalDependencies || {};
  for (const [dep, depRange] of Object.entries(optDeps)) {
    try {
      await installTree(root, dep, depRange, { ...options, meta: undefined, tarball: undefined, pkg: undefined });
    } catch {
      // Optional deps are allowed to fail (platform-specific binaries, etc.).
    }
  }

  return { added, skipped };
}

// ---------------------------------------------------------------------------
// txpm add <pkg>[@version]
// ---------------------------------------------------------------------------

export async function addPackage(root, spec, { force = false, pm = null, log = () => {} } = {}) {
  const { name, range } = parseSpec(spec);
  const { pkg, lock, paths } = await readProject(root);
  const foreign = await detectForeignLock(root);

  // 1. Always check first (safety gate for txpm and --pm installs alike).
  const analysis = await analyzePackage(name, range);
  log(formatReport(analysis));

  if (analysis.verdict === VERDICTS.INCOMPATIBLE) {
    const alt = getAlternatives(analysis.spec || analysis.name, {
      reasons: analysis.nativeReasons || [],
      hardImports: [...(analysis.hardImports ? analysis.hardImports.keys() : [])],
    });
    const altLines = formatAlternatives(alt);
    if (altLines.length) log(altLines.join("\n"));
    if (!force) {
      throw new TxpmError(
        `${name}@${analysis.version} is INCOMPATIBLE with txiki.js` +
          (analysis.nativeReasons.length ? ` (${analysis.nativeReasons.join("; ")})` : "") +
          `. Re-run with --force to install anyway.`,
        3
      );
    }
  }

  // 2. Delegate to a user-chosen package manager when --pm is given.
  if (pm) {
    return delegateInstall(root, pm, [spec], { log, analysis });
  }

  // 3. Install the tree ourselves.
  const added = [];
  const skipped = [];
  const ctx = { lock, seen: new Set(), added, skipped, force: true, meta: analysis.meta, tarball: analysis.tarball, pkg: analysis.pkg };
  await installTree(root, name, range, ctx);

  // 4. Update manifest + lock (txpm.lock only; never touch npm/pnpm/yarn lockfiles).
  if (!pkg.dependencies) pkg.dependencies = {};
  pkg.dependencies[name] = range || "^" + analysis.version;
  await writeManifest(root, pkg);
  if (foreign) {
    log(dim(`note: ${foreign.file} detected (${foreign.pm}); txpm.lock written alongside it without touching it`));
  }
  await writeLock(root, lock);

  return { analysis, added, skipped, pkg, paths };
}

// Run the real npm/pnpm/yarn binary for an install, after txpm's check gate.
function pmBinary(pm) {
  if (pm === "npm") return processIsWindows() ? "npm.cmd" : "npm";
  if (pm === "pnpm") return processIsWindows() ? "pnpm.cmd" : "pnpm";
  if (pm === "yarn") return processIsWindows() ? "yarn.cmd" : "yarn";
  throw new TxpmError(`unknown package manager: ${pm} (expected npm, pnpm, or yarn)`);
}

async function hasCommand(cmd) {
  try {
    const probe = processIsWindows() ? "cmd.exe" : "/bin/sh";
    const probeArgs = processIsWindows() ? ["/d", "/s", "/c", "where " + cmd] : ["-c", "command -v " + cmd];
    const child = tjs.spawn([probe, ...probeArgs], { stdout: "pipe", stderr: "pipe" });
    await new Response(child.stdout).arrayBuffer();
    const status = await child.wait();
    return (status.exit_status ?? 1) === 0;
  } catch {
    return false;
  }
}

export async function delegateInstall(root, pm, args, { log = () => {} } = {}) {
  const bin = pmBinary(pm);
  if (!(await hasCommand(bin))) {
    throw new TxpmError(`${pm} is not installed or not on PATH; cannot delegate with --pm ${pm}`);
  }
  log(dim(`delegating to ${pm}: ${args.join(" ")}`));
  const child = tjs.spawn([bin, "install", ...args], { cwd: root, env: tjs.env, stdout: "inherit", stderr: "inherit", stdin: "inherit" });
  const status = await child.wait();
  const code = status && typeof status.exit_status === "number" ? status.exit_status : 1;
  if (code !== 0) throw new TxpmError(`${pm} exited with code ${code}`, code);
  return { delegated: pm, added: [], skipped: [] };
}

// ---------------------------------------------------------------------------
// txpm install (no args)
// ---------------------------------------------------------------------------

export async function installAll(root, { log = () => {}, pm = null } = {}) {
  const { pkg, lock, paths } = await readProject(root);
  if (!(await exists(paths.pkgPath))) throw new TxpmError("no package.json found in " + root);
  const foreign = await detectForeignLock(root);

  if (pm) {
    return delegateInstall(root, pm, [], { log });
  }

  const deps = pkg.dependencies || {};
  const names = Object.keys(deps);
  if (!names.length) return { added: [], skipped: [], paths };

  const added = [];
  const skipped = [];
  const ctx = { lock, seen: new Set(), added, skipped, force: false };
  let wroteTxpmLock = false;

  for (const name of names) {
    const range = deps[name];
    const installedPath = path.join(packageDir(paths, name), "package.json");
    if (await exists(installedPath)) {
      try {
        const installed = await readJson(installedPath);
        const matcher = makeRangeMatcher(range);
        if (installed.version && matcher && matcher(installed.version)) {
          skipped.push(`${name}@${installed.version}`);
          // Do not invent txpm.lock entries when the project is managed by
          // another package manager and no txpm.lock exists yet.
          if (!lock[name] && !foreign) {
            lock[name] = { version: installed.version, tarball: null, integrity: null };
            wroteTxpmLock = true;
          }
          continue;
        }
      } catch {
        // reinstall below
      }
    }
    await installTree(root, name, range, { ...ctx, meta: undefined, tarball: undefined, pkg: undefined });
    wroteTxpmLock = true;
  }

  if (foreign && !(await exists(paths.lockPath))) {
    log(dim(`note: ${foreign.file} detected (${foreign.pm}); respecting existing lockfile, not writing txpm.lock`));
  } else if (wroteTxpmLock || !foreign) {
    await writeLock(root, lock);
  }
  return { added, skipped, paths };
}

export function summarize({ added, skipped }) {
  const parts = [];
  if (added.length) parts.push(green(`+ ${added.length} added`));
  if (skipped.length) parts.push(dim(`${skipped.length} already up to date`));
  return parts.join(dim(" · ")) || dim("nothing to do");
}

export function listInstalled(added, skipped) {
  const lines = [];
  for (const a of added) lines.push("  " + green("+") + " " + a);
  for (const s of skipped) lines.push("  " + dim("=") + " " + dim(s));
  return lines.join("\n");
}

// ---------------------------------------------------------------------------
// txpm run <script> / txpm start
// ---------------------------------------------------------------------------

function rewriteScript(cmd) {
  // Replace a Node invocation (leading or after shell separators) with `tjs run`
  // so typical package.json scripts ("node index.js") execute under txiki.js.
  return String(cmd).replace(/(^|[\s;&|])node(?:\.exe)?(\s)/g, "$1tjs run$2");
}

// Parse the common "node/tsx/ts-node <script.js> [args]" direct form so we can
// run the script file itself through tjs with lazy shims.
function directNodeScript(cmd) {
  const m = /^\s*(?:node|node\.exe|tsx|ts-node)\s+(?:--?[\w-]+(?:=\S+)?\s+)*([^\s"']+)(?:\s+([\s\S]*))?$/.exec(cmd);
  if (!m) return null;
  return { file: m[1], args: m[2] ? m[2].trim() : "" };
}

function scriptEnv(paths) {
  const env = { ...tjs.env };
  const binDir = paths.bin;
  if (processIsWindows()) {
    env.PATH = binDir + ";" + (env.PATH || env.Path || "");
    env.Path = env.PATH;
  } else {
    env.PATH = binDir + ":" + (env.PATH || "");
  }
  return env;
}

function shellRun(cmd, root, env) {
  const shell = processIsWindows() ? "cmd.exe" : "/bin/sh";
  const args = processIsWindows() ? ["/d", "/s", "/c", cmd] : ["-c", cmd];
  const child = tjs.spawn([shell, ...args], { env, cwd: root, stdout: "inherit", stderr: "inherit", stdin: "inherit" });
  return child.wait().then((status) => (status && typeof status.exit_status === "number" ? status.exit_status : 1));
}

export async function runScript(root, scriptName, extraArgs = [], { log = () => {} } = {}) {
  const { pkg, paths } = await readProject(root);
  if (!(await exists(paths.pkgPath))) throw new TxpmError("no package.json found in " + root);
  const scripts = pkg.scripts || {};
  if (!(scriptName in scripts)) {
    throw new TxpmError(`missing script: ${scriptName}` + (Object.keys(scripts).length ? ` (available: ${Object.keys(scripts).join(", ")})` : ""));
  }

  const raw = scripts[scriptName];
  const extra = extraArgs.length ? " " + extraArgs.join(" ") : "";
  await mkdirp(paths.bin);
  const env = scriptEnv(paths);

  // Direct "node script.js" scripts: run the file with lazy shims (no shell).
  const direct = directNodeScript(raw);
  if (direct) {
    const fileAbs = path.resolve(root, direct.file);
    if (await exists(fileAbs)) {
      const args = (direct.args ? direct.args.split(/\s+/).filter(Boolean) : []).concat(extraArgs);
      const res = await spawnWithShims(fileAbs, { args, cwd: root, stdio: "inherit" });
      const desc = (await detectNeeds(fileAbs, root));
      const needed = [...desc.modules, ...desc.globals];
      if (needed.length) log(dim(`txpm: lazy shims: ${needed.join(", ")}`));
      if (res.code !== 0) throw new TxpmError(`script "${scriptName}" exited with code ${res.code}`, res.code);
      return res.code;
    }
  }

  // Anything else: run through the shell with tjs on PATH / .bin prepended.
  const cmd = rewriteScript(raw) + extra;
  const code = await shellRun(cmd, root, env);
  if (code !== 0) throw new TxpmError(`script "${scriptName}" exited with code ${code}`, code);
  return code;
}

// txpm exec <file.js> [...args]: run any file with tjs + lazy shims.
export async function execFile(root, file, args = [], { log = () => {} } = {}) {
  const abs = path.resolve(root, file);
  if (!(await exists(abs))) throw new TxpmError("file not found: " + file);
  const res = await spawnWithShims(abs, { args, cwd: root, stdio: "inherit" });
  const desc = await detectNeeds(abs, root);
  const needed = [...desc.modules, ...desc.globals];
  if (needed.length) log(dim(`txpm: lazy shims: ${needed.join(", ")}`));
  if (res.code !== 0) throw new TxpmError(`exec exited with code ${res.code}`, res.code);
  return res.code;
}
