// src/dlx.js - one-off execution of npm CLIs (npx-style).
//
// Flow: check in memory -> abort if INCOMPATIBLE (unless --force) ->
// install package + transitive deps into ~/.txpm/dlx/<pkg>@<version>/node_modules
// -> resolve the bin entry -> run it with tjs + lazy shims only when needed.

import { path, exists, mkdirp, removeAll, readJson, dim, green, yellow, red, bold } from "./util.js";
import { parseSpec, TxpmError, makeRangeMatcher } from "./registry.js";
import { analyzePackage, formatReport, VERDICTS } from "./checker.js";
import { extractToDisk, indexEntries } from "./tar.js";
import { resolveVersion, fetchMetadata, fetchTarball } from "./registry.js";
import { spawnWithShims, detectNeeds } from "./shimhost.js";

export function dlxRoot() {
  return path.join(tjs.homeDir, ".txpm", "dlx");
}

function binEntries(pkg) {
  if (!pkg.bin) return [];
  if (typeof pkg.bin === "string") return [[pkg.name.split("/").pop(), pkg.bin]];
  if (typeof pkg.bin === "object") return Object.entries(pkg.bin);
  return [];
}

function pickBin(pkg, commandHint) {
  const entries = binEntries(pkg);
  if (!entries.length) return null;
  const hint = commandHint ? commandHint.replace(/^@[^/]+\//, "") : null;
  if (hint) {
    const hit = entries.find(([n]) => n === hint || n === commandHint);
    if (hit) return hit;
  }
  // Default: the bin matching the package's unscoped name, else the first one.
  const unscoped = pkg.name.split("/").pop();
  return entries.find(([n]) => n === unscoped) || entries[0];
}

async function installDlxTree(destRoot, name, range, metaOverride, seen) {
  const dir = path.join(destRoot, "node_modules", ...name.split("/"));
  const key = name + "@" + (metaOverride ? metaOverride.version : range);
  if (seen.has(key)) return;
  seen.add(key);

  const meta = metaOverride || (await fetchMetadata(name, await resolveVersion(name, range || "latest")));
  const tarball = await fetchTarball(meta);
  await removeAll(dir);
  await mkdirp(dir);
  await extractToDisk(tarball.entries, dir, { stripPrefix: "package/" });

  for (const [dep, depRange] of Object.entries(meta.dependencies || {})) {
    await installDlxTree(destRoot, dep, depRange, null, seen);
  }
  for (const [dep, depRange] of Object.entries(meta.optionalDependencies || {})) {
    try {
      await installDlxTree(destRoot, dep, depRange, null, seen);
    } catch {
      // optional
    }
  }
}

import { isJsrSpec, parseJsrSpec, analyzeJsrPackage, fetchJsrTarball } from "./jsr.js";

function jsrNpmName(pkgName) {
  const [scope, name] = pkgName.slice(1).split("/");
  return `@jsr/${scope}__${name}`;
}

// dlx for jsr: specs (resolves via npm.jsr.io, installs into the dlx cache).
async function dlxJsr(spec, args, { force, noCache, log }) {
  const jsr = parseJsrSpec(spec);
  const analysis = await analyzeJsrPackage(spec);
  log(formatReport(analysis));
  if (analysis.verdict === VERDICTS.INCOMPATIBLE && !force) {
    throw new TxpmError(`${jsr.pkgName}@${analysis.version} is INCOMPATIBLE with txiki.js; cannot dlx. Re-run with --force to try anyway.`, 3);
  }
  const cacheDir = path.join(dlxRoot(), `${jsr.pkgName.replace("/", "__")}@${analysis.version}`);
  const pkgDir = path.join(cacheDir, "node_modules", ...jsr.pkgName.split("/"));
  const marker = path.join(pkgDir, "package.json");
  if (!(await exists(marker))) {
    await mkdirp(pkgDir);
    const tarball = await fetchJsrTarball(jsrNpmName(jsr.pkgName), analysis.version);
    await extractToDisk(tarball.entries, pkgDir, { stripPrefix: "package/" });
  }
  const pkg = JSON.parse(await new TextDecoder().decode(await tjs.readFile(marker)));
  const bin = pickBin(pkg, args[0]);
  if (!bin) throw new TxpmError(`package ${jsr.pkgName}@${analysis.version} does not define a "bin" entry`);
  let binFile = path.join(pkgDir, bin[1]);
  for (const cand of [binFile, binFile + ".js", binFile + ".mjs", path.join(binFile, "index.js")]) {
    if (await exists(cand)) {
      binFile = cand;
      break;
    }
  }
  if (!(await exists(binFile))) throw new TxpmError(`bin target not found: ${bin[1]} in ${jsr.pkgName}`);
  let forward = args;
  if (forward.length && (forward[0] === bin[0] || forward[0] === jsr.pkgName)) forward = forward.slice(1);
  log(dim(`txpm: running ${bin[0]} (jsr:${jsr.pkgName}@${analysis.version})`));
  const res = await spawnWithShims(binFile, { args: forward, cwd: tjs.cwd, stdio: "inherit" });
  if (noCache) await removeAll(cacheDir);
  return res.code;
}

// dlx(spec, args, options) -> exit code
export async function dlx(spec, args = [], { force = false, noCache = false, log = (t) => console.log(t) } = {}) {
  if (isJsrSpec(spec)) return dlxJsr(spec, args, { force, noCache, log });
  const { name, range } = parseSpec(spec);

  // 1. Check first (in memory).
  const analysis = await analyzePackage(name, range);
  log(formatReport(analysis));

  if (analysis.verdict === VERDICTS.INCOMPATIBLE && !force) {
    throw new TxpmError(
      `${name}@${analysis.version} is INCOMPATIBLE with txiki.js` +
        (analysis.nativeReasons.length ? ` (${analysis.nativeReasons.join("; ")})` : "") +
        `; cannot dlx. Re-run with --force to try anyway.`,
      3
    );
  }

  // 2. Extract into the temp cache dir.
  const cacheDir = path.join(dlxRoot(), `${name}@${analysis.version}`);
  const pkgDir = path.join(cacheDir, "node_modules", ...name.split("/"));
  const marker = path.join(pkgDir, "package.json");

  if (!(await exists(marker))) {
    log(dim(`txpm: caching ${name}@${analysis.version} in ${cacheDir}`));
    await mkdirp(cacheDir);
    await installDlxTree(cacheDir, name, range, analysis.meta, new Set());
  }

  // 3. Resolve bin entry.
  const pkg = JSON.parse(await new TextDecoder().decode(await tjs.readFile(marker)));
  const bin = pickBin(pkg, args[0]);
  if (!bin) throw new TxpmError(`package ${name}@${analysis.version} does not define a "bin" entry`);
  let binFile = path.join(pkgDir, bin[1]);
  if (!(await exists(binFile))) {
    for (const cand of [binFile + ".js", binFile + ".mjs", path.join(binFile, "index.js")]) {
      if (await exists(cand)) {
        binFile = cand;
        break;
      }
    }
  }
  if (!(await exists(binFile))) throw new TxpmError(`bin target not found: ${bin[1]} in ${name}`);

  // The first arg may be the bin command name (e.g. `dlx pkg cmd --flag`).
  let forward = args;
  if (forward.length && (forward[0] === bin[0] || forward[0] === name)) forward = forward.slice(1);

  // 4. Execute with tjs + lazy shims (only if needed).
  log(dim(`txpm: running ${bin[0]} (${name}@${analysis.version})`));
  const res = await spawnWithShims(binFile, { args: forward, cwd: tjs.cwd, stdio: "inherit" });
  const needs = await detectNeeds(binFile, tjs.cwd);
  const used = [...needs.modules, ...needs.globals];
  if (used.length) log(dim(`txpm: lazy shims: ${used.join(", ")}`));

  if (noCache) {
    log(dim(`txpm: removing ${cacheDir} (--no-cache)`));
    await removeAll(cacheDir);
  }
  return res.code;
}
