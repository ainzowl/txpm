// src/cli.js - txpm entry point: check, add, install, run, start, dlx, exec,
// use, self-update.

import { path, VERSION, bold, dim, green, yellow, red, cyan, errorMessage } from "./util.js";
import { TxpmError, parseSpec, registryUrl } from "./registry.js";
import { analyzePackage, formatReport, VERDICTS, isTypesOnlyPackage, typesOnlyResult } from "./checker.js";
import { analyzeJsrPackage, isJsrSpec } from "./jsr.js";
import { analyzeEsmPackage, isEsmSpec } from "./esmsh.js";
import { getAlternatives, formatAlternatives } from "./alternatives.js";
import { addPackage, installAll, runScript, execFile, summarize, listInstalled, readProject, detectForeignLock } from "./installer.js";
import { ensureRuntime, selfUpdate } from "./runtime.js";
import { dlx } from "./dlx.js";
import { build, CANONICAL_TARGETS } from "./build.js";
import { analyzeProjectSources, formatSourceReport } from "./projectcheck.js";
import { setNoCache, cacheStats, cacheClean, formatBytes, txpmHome, noCache as noCacheFlag } from "./cache.js";

const HELP = `txpm ${VERSION} — lightweight, zero-Node.js package manager and compatibility checker for txiki.js

Usage:
  txpm check                     Scan this project's dependencies and print a verdict table
  txpm check <pkg>[@version]     Check one package (NATIVE / NEEDS_SHIM / INCOMPATIBLE)
  txpm add <pkg>[@version]       Check, then install into ./node_modules (alias: i)
  txpm install                   Install all dependencies from package.json
  txpm run <script> [args...]    Run a package.json script (lazy shims when needed)
  txpm start [args...]           Run the "start" script
  txpm exec <file.js> [args...]  Run any script with tjs + lazy shims
  txpm dlx <pkg>[@version] [args...]   One-off CLI execution (alias: x)
  txpm use <npm|pnpm|yarn>       Delegate installs to another package manager (check-gated)
  txpm build [entry.js]          Bundle + compile into a single standalone executable
  txpm cache ls                  Show cache entries, tracked projects, and disk usage
  txpm cache clean               Remove cached checks/tarballs and prune the registry index
  txpm self-update               Re-download the latest txiki.js runtime into ~/.txpm/bin
  txpm --version | --help

Options:
  --force            Install/run an INCOMPATIBLE package anyway (add, dlx)
  --json             Machine-readable JSON (check)
  --dev              Include devDependencies in "txpm check" project scan (alias: --all)
  --no-cache         Bypass the cache, store, and local registry (and dlx cache cleanup)
  --pm <tool>        Delegate add/install to npm, pnpm, or yarn (after the check gate)

Build options:
  --all              Build for all official targets (${CANONICAL_TARGETS.join(", ")})
  --target <list>    Comma-separated targets, repeatable; accepts official names and
                     friendly aliases (windows/win, linux, linux-arm, macos/mac, darwin)
  --entry <file>     Entry file (or positional [entry.js])
  --out-dir <dir>    Output directory (default: dist)
  --name <name>      Binary name (default: package.json#name or entry basename)
  --runtime <p|url>  Override the target runtime binary (single-target builds)
  --config <file>    Build config path (default: txpm.build.json)

Specs:
  <pkg>[@version]       npm registry (default)
  jsr:@scope/pkg[@ver]  JSR registry (jsr.io, pure ESM)
  esm:<pkg>[@ver]       esm.sh bundle (esm:<pkg> or https://esm.sh/<pkg>)

Verdicts:
  NATIVE         pure ESM, Web Standards only
  NEEDS_SHIM     CJS or simple Node APIs/globals, mapped lazily to shims
  INCOMPATIBLE   native C++ addon or hard Node-only APIs

Environment:
  TXPM_REGISTRY      Override the npm registry (default: ${registryUrl()})`;

function rawArgs() {
  const args = [...(tjs.args || [])];
  // tjs run <script> ...  -> [tjs(.exe), "run", "<entry>", ...cliArgs]
  // compiled txpm binary  -> [<txpm(.exe)>, ...cliArgs]
  const exe = path.basename(args[0] || "").toLowerCase();
  const viaTjs = exe === "tjs" || exe === "tjs.exe";
  if (viaTjs && args.length >= 2 && path.basename(args[1]).toLowerCase() === "run") {
    return args.slice(3);
  }
  if (viaTjs && args.length >= 2 && path.basename(args[1]).toLowerCase() === "cli.js") {
    return args.slice(2);
  }
  return args.slice(1);
}

function out(text) {
  console.log(text);
}

function err(text) {
  console.error(text);
}

function exit(code) {
  tjs.exit(code);
}

function flagValue(args, name) {
  const i = args.indexOf(name);
  if (i === -1) return null;
  return args[i + 1] || null;
}

function positional(args) {
  const out = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--pm" || a === "-p") {
      i++;
      continue;
    }
    if (a.startsWith("-")) continue;
    out.push(a);
  }
  return out;
}

function verdictColor(verdict) {
  if (verdict === VERDICTS.NATIVE) return green(verdict.padEnd(12));
  if (verdict === VERDICTS.NEEDS_SHIM) return yellow(verdict.padEnd(12));
  return red(verdict.padEnd(12));
}

// Resolve any spec (npm, jsr:, esm:) to an analysis result.
export async function analyzeAnySpec(spec) {
  if (isJsrSpec(spec)) return analyzeJsrPackage(spec);
  if (isEsmSpec(spec)) return analyzeEsmPackage(spec);
  const { name, range } = parseSpec(spec);
  return analyzePackage(name, range);
}

function alternativesFor(analysis) {
  if (!analysis || analysis.verdict !== VERDICTS.INCOMPATIBLE) return { alternatives: [], hints: [] };
  return getAlternatives(analysis.spec || analysis.name, {
    reasons: analysis.nativeReasons || [],
    hardImports: [...(analysis.hardImports ? analysis.hardImports.keys() : [])],
  });
}

async function checkOne(spec, args) {
  const analysis = await analyzeAnySpec(spec);
  const alt = alternativesFor(analysis);
  if (args.includes("--json")) {
    out(
      JSON.stringify(
        {
          name: analysis.name,
          version: analysis.version,
          verdict: analysis.verdict,
          source: analysis.source || "npm",
          nativeReasons: analysis.nativeReasons,
          hardImports: Object.fromEntries(analysis.hardImports),
          shimImports: Object.fromEntries(analysis.shimImports),
          globals: Object.fromEntries(analysis.globals),
          cjs: analysis.cjs,
          esm: analysis.esmSupported,
          scannedFiles: analysis.scannedFiles,
          alternatives: alt.alternatives,
          hints: alt.hints,
        },
        null,
        2
      )
    );
  } else {
    out(formatReport(analysis));
    const lines = formatAlternatives(alt);
    if (lines.length) out(lines.join("\n"));
  }
  return analysis;
}

async function cmdCheck(args) {
  const spec = positional(args)[0];
  if (!spec) return cmdCheckProject(args);

  const analysis = await checkOne(spec, args);
  return analysis.verdict === VERDICTS.INCOMPATIBLE ? 2 : 0;
}

// txpm check (no args): scan the project's own source files + dependencies.
async function cmdCheckProject(args) {
  const root = tjs.cwd;
  const { pkg, paths } = await readProject(root);
  const includeDev = args.includes("--dev") || args.includes("--all");
  const deps = pkg.dependencies || {};
  const optDeps = pkg.optionalDependencies || {};
  const devDeps = pkg.devDependencies || {};
  const runtimeNames = [...new Set([...Object.keys(deps), ...Object.keys(optDeps), ...(includeDev ? Object.keys(devDeps) : [])])];
  const skippedDev = includeDev ? 0 : Object.keys(devDeps).length;

  const foreign = await detectForeignLock(root);
  if (foreign) out(dim(`detected ${foreign.file} (${foreign.pm}) — scanning installed dependencies`));

  // ---- 1. Project's own source files ----
  let sourceAnalysis = null;
  if (await existsPath(paths.pkgPath) || (await existsPath(path.join(root, "src"))) || (await existsPath(path.join(root, "lib")))) {
    try {
      sourceAnalysis = await analyzeProjectSources(root, pkg);
    } catch (e) {
      out(dim("txpm: could not scan project sources: " + errorMessage(e)));
    }
  }
  let worst = 0;
  if (sourceAnalysis) {
    const report = formatSourceReport(sourceAnalysis);
    if (report) {
      out("");
      out(report);
      out("");
    }
    if (sourceAnalysis.verdict === "INCOMPATIBLE") worst = 2;
    else if (sourceAnalysis.verdict === "NEEDS_SHIM") worst = 1;
  }

  // ---- 2. Dependencies (bounded concurrency) ----
  const rows = new Array(runtimeNames.length);
  const CONCURRENCY = 8;

  const checkOneDep = async (name) => {
    const range = deps[name] || optDeps[name] || devDeps[name];
    const row = { name, spec: range, version: "?", verdict: "?", note: "" };
    // Type-only packages: classify NATIVE immediately, never download.
    if (isTypesOnlyPackage(name)) {
      row.version = "types-only";
      row.verdict = VERDICTS.NATIVE;
      row.note = "types only — skipped";
      return row;
    }
    try {
      // Prefer scanning what is actually installed; fall back to the registry.
      const installedPkg = path.join(paths.nm, ...name.split("/"), "package.json");
      let installedVersion = null;
      try {
        installedVersion = (await readJsonSimple(installedPkg)).version || null;
      } catch {
        installedVersion = null;
      }
      const analysis = await analyzePackage(name, installedVersion || range);
      row.version = analysis.version;
      row.verdict = analysis.verdict;
      const parts = [];
      if (analysis.nativeReasons.length) parts.push(analysis.nativeReasons[0]);
      if (analysis.hardImports.size) parts.push("hard: " + [...analysis.hardImports.keys()].join(", "));
      else if (analysis.shimImports.size) parts.push("shim: " + [...analysis.shimImports.keys()].slice(0, 4).join(", "));
      if (analysis.globals.size) parts.push("globals: " + [...analysis.globals.keys()].join(", "));
      row.note = parts.join("; ");
      if (analysis.verdict === VERDICTS.INCOMPATIBLE) {
        const alt = getAlternatives(analysis.spec || analysis.name, {
          reasons: analysis.nativeReasons || [],
          hardImports: [...analysis.hardImports.keys()],
        });
        row.alternatives = alt.alternatives;
        row.hints = alt.hints;
      }
    } catch (e) {
      row.verdict = "ERROR";
      row.note = errorMessage(e);
    }
    return row;
  };

  let next = 0;
  const worker = async () => {
    while (true) {
      const i = next++;
      if (i >= runtimeNames.length) return;
      rows[i] = await checkOneDep(runtimeNames[i]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, runtimeNames.length) }, () => worker()));

  for (const r of rows) {
    if (r.verdict === VERDICTS.INCOMPATIBLE || r.verdict === "ERROR") worst = 2;
    else if (r.verdict === VERDICTS.NEEDS_SHIM && worst < 1) worst = 1;
  }

  if (rows.length) {
    const nameW = Math.max(12, ...rows.map((r) => r.name.length + 2));
    out("");
    out(bold("Dependency compatibility report") + dim("  (" + rows.length + " packages, any package manager)"));
    out("");
    out("  " + bold("package".padEnd(nameW)) + bold("version".padEnd(12)) + bold("verdict".padEnd(14)) + bold("notes"));
    out("  " + dim("-".repeat(nameW + 12 + 14 + 20)));
    for (const r of rows) {
      out("  " + r.name.padEnd(nameW) + String(r.version).padEnd(12) + verdictColor(r.verdict) + "  " + dim(r.note));
      if (r.verdict === VERDICTS.INCOMPATIBLE && ((r.alternatives && r.alternatives.length) || (r.hints && r.hints.length))) {
        const lines = formatAlternatives({ alternatives: r.alternatives || [], hints: r.hints || [] });
        for (const line of lines) out("  " + dim(line.replace(/^  /, "")));
      }
    }
    out("");
  } else if (!sourceAnalysis) {
    out("txpm: no dependencies found in " + paths.pkgPath);
  }
  if (skippedDev > 0) {
    out(dim(`skipped ${skippedDev} devDependencies — pass --dev to include`));
  }
  if (args.includes("--json")) {
    out(
      JSON.stringify(
        {
          project: sourceAnalysis ? { verdict: sourceAnalysis.verdict, scanned: sourceAnalysis.scanned, files: sourceAnalysis.files } : null,
          dependencies: rows,
          skippedDev,
        },
        null,
        2
      )
    );
  }
  return worst;
}

async function existsPath(p) {
  try {
    await tjs.stat(p);
    return true;
  } catch {
    return false;
  }
}

async function readJsonSimple(p) {
  return JSON.parse(new TextDecoder().decode(await tjs.readFile(p)));
}

async function cmdAdd(args) {
  const pos = positional(args);
  const spec = pos[0];
  if (!spec) throw new TxpmError("usage: txpm add <pkg>[@version]");
  const force = args.includes("--force");
  const pm = flagValue(args, "--pm");
  const root = tjs.cwd;

  // JSR / esm.sh sources have their own resolvers + installers.
  if (!pm && isJsrSpec(spec)) {
    const { installJsrPackage } = await import("./jsr.js");
    const r = await installJsrPackage(root, spec, { force, log: (t) => out(t) });
    out("");
    out(`${bold("added")} ${r.analysis.name}@${r.analysis.version} (${r.analysis.verdict}, jsr) -> ${r.paths.nm}`);
    if (r.added.length) out(listInstalled(r.added, []));
    out(dim(`updated ${r.paths.pkgPath} and ${r.paths.lockPath}`));
    return 0;
  }
  if (!pm && isEsmSpec(spec)) {
    const { installEsmPackage } = await import("./esmsh.js");
    const r = await installEsmPackage(root, spec, { force, log: (t) => out(t) });
    out("");
    out(`${bold("added")} ${r.analysis.name}@${r.analysis.version} (${r.analysis.verdict}, esm.sh) -> ${r.paths.nm}`);
    if (r.added.length) out(listInstalled(r.added, []));
    out(dim(`updated ${r.paths.pkgPath} and ${r.paths.lockPath}`));
    return 0;
  }

  const result = await addPackage(root, spec, { force, pm, log: (text) => out(text) });
  if (result.delegated) {
    out(green(`txpm: delegated install to ${result.delegated}`));
    return 0;
  }
  const { analysis, added, skipped, paths } = result;
  out("");
  out(`${bold("added")} ${analysis.name}@${analysis.version} (${analysis.verdict}) -> ${paths.nm}`);
  if (added.length) out(listInstalled(added, []));
  if (skipped.length) out(listInstalled([], skipped));
  out(dim(`updated ${paths.pkgPath} and ${paths.lockPath}`));
  return 0;
}

async function cmdInstall(args) {
  const root = tjs.cwd;
  const pm = flagValue(args, "--pm");
  const res = await installAll(root, { log: (text) => out(text), pm });
  if (res.delegated) {
    out(green(`txpm: delegated install to ${res.delegated}`));
    return 0;
  }
  const { added, skipped } = res;
  out(summarize({ added, skipped }));
  if (added.length) out(listInstalled(added, []));
  if (skipped.length) out(listInstalled([], skipped));
  return 0;
}

async function cmdRun(args) {
  const pos = positional(args);
  const [script, ...rest] = pos;
  if (!script) throw new TxpmError("usage: txpm run <script> [args...]");
  return runScript(tjs.cwd, script, rest, { log: (t) => out(t) });
}

async function cmdStart(args) {
  return runScript(tjs.cwd, "start", positional(args), { log: (t) => out(t) });
}

async function cmdExec(args) {
  const pos = positional(args);
  const [file, ...rest] = pos;
  if (!file) throw new TxpmError("usage: txpm exec <file.js> [args...]");
  return execFile(tjs.cwd, file, rest, { log: (t) => out(t) });
}

async function cmdDlx(args) {
  // Forward everything after the package spec verbatim to the CLI.
  const idx = args.findIndex((a) => !a.startsWith("-"));
  const spec = idx === -1 ? null : args[idx];
  if (!spec) throw new TxpmError("usage: txpm dlx <pkg>[@version] [...args]");
  const force = args.includes("--force");
  const noCache = args.includes("--no-cache") || noCacheFlag();
  // Args after the spec, minus txpm's own dlx flags (everything else is
  // forwarded verbatim to the target CLI, including unknown flags).
  const forwarded = args.slice(idx + 1).filter((a) => a !== "--no-cache" && a !== "--force");
  return dlx(spec, forwarded, { force, noCache, log: (t) => out(t) });
}

// txpm use <npm|pnpm|yarn>: store the preferred package manager in package.json.
async function cmdUse(args) {
  const pm = positional(args)[0];
  if (!["npm", "pnpm", "yarn"].includes(pm)) throw new TxpmError("usage: txpm use <npm|pnpm|yarn>");
  const root = tjs.cwd;
  const { pkg, paths } = await readProject(root);
  pkg.txpm = { ...(pkg.txpm || {}), packageManager: pm };
  await writeManifestSimple(root, pkg);
  out(green(`txpm: package manager set to ${pm} (stored in package.json#txpm.packageManager)`));
  const foreign = await detectForeignLock(root);
  if (foreign) out(dim(`note: ${foreign.file} detected (${foreign.pm}) — txpm will not modify that lockfile`));
  return 0;
}

async function writeManifestSimple(root, pkg) {
  await tjs.writeFile(path.join(root, "package.json"), JSON.stringify(pkg, null, 2) + "\n");
}

// Parse build flags: --all, --target <a,b> (repeatable), --entry, --out-dir,
// --name, --runtime, --config. A bare positional arg is the entry file.
function parseBuildArgs(args) {
  const opts = { all: false, targets: [], entryFlag: null, outDir: null, name: null, runtime: null, config: null };
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    const take = () => args[++i];
    if (a === "--all") opts.all = true;
    else if (a === "--target" || a === "-t") {
      const v = take();
      if (!v) throw new TxpmError("--target requires a value");
      for (const part of v.split(",").map((s) => s.trim()).filter(Boolean)) opts.targets.push(part);
    } else if (a.startsWith("--target=")) {
      for (const part of a.slice(9).split(",").map((s) => s.trim()).filter(Boolean)) opts.targets.push(part);
    } else if (a === "--entry" || a === "-e") opts.entryFlag = take();
    else if (a.startsWith("--entry=")) opts.entryFlag = a.slice(8);
    else if (a === "--out-dir" || a === "-o") opts.outDir = take();
    else if (a.startsWith("--out-dir=")) opts.outDir = a.slice(10);
    else if (a === "--name" || a === "-n") opts.name = take();
    else if (a.startsWith("--name=")) opts.name = a.slice(7);
    else if (a === "--runtime" || a === "-r") opts.runtime = take();
    else if (a.startsWith("--runtime=")) opts.runtime = a.slice(10);
    else if (a === "--config" || a === "-c") opts.config = take();
    else if (a.startsWith("--config=")) opts.config = a.slice(9);
    else if (a.startsWith("-")) throw new TxpmError("unknown build flag: " + a);
    else if (!opts.entryFlag) opts.entryFlag = a;
    else throw new TxpmError("unexpected extra argument: " + a);
  }
  return opts;
}

async function cmdBuild(args) {
  const opts = parseBuildArgs(args);
  const res = await build(tjs.cwd, { ...opts, log: (t) => out(t) });
  if (res.failures.length && !res.results.length) return 1;
  return res.failures.length ? 2 : 0;
}

async function cmdSelfUpdate() {
  const { path: dest, tag } = await selfUpdate({ log: (text) => out(text) });
  out(green(`txpm: runtime ready: ${dest} (${tag})`));
  return 0;
}

async function cmdCache(args) {
  const sub = args[0];
  if (sub === "clean" || sub === "clear" || sub === "prune") {
    const pruned = await cacheClean();
    out(green("txpm: cache cleaned") + dim(` (~/.txpm/cache, ~/.txpm/store; pruned ${pruned.removedProjects} project(s), ${pruned.removedPackages} package(s))`));
    return 0;
  }
  if (sub === "ls" || sub === "list" || !sub) {
    const s = await cacheStats();
    out(bold("txpm cache") + dim("  (" + txpmHome() + ")"));
    out("");
    out(`  ${dim("checks")}   : ${s.checks.files} file(s), ${formatBytes(s.checks.bytes)}`);
    out(`  ${dim("meta")}     : ${s.meta.files} file(s), ${formatBytes(s.meta.bytes)}`);
    out(`  ${dim("store")}    : ${s.store.files} file(s), ${formatBytes(s.store.bytes)}`);
    out(`  ${dim("registry")} : ${s.registry.projects} project(s), ${s.registry.packages} package(s), ${formatBytes(s.registry.bytes)}`);
    if (s.registry.projectPaths.length) {
      out("");
      out(dim("  tracked projects:"));
      for (const p of s.registry.projectPaths) out("    " + p);
    }
    out("");
    out(`  ${dim("total")}    : ${formatBytes(s.totalBytes)}`);
    return 0;
  }
  throw new TxpmError("usage: txpm cache ls | txpm cache clean");
}

async function main() {
  const args = rawArgs();
  const cmd = args[0];

  if (!cmd || cmd === "--help" || cmd === "-h" || cmd === "help") {
    out(HELP);
    return 0;
  }
  if (cmd === "--version" || cmd === "-v") {
    out(`txpm ${VERSION} (txiki.js ${tjs.version})`);
    return 0;
  }

  // Global flag: --no-cache bypasses reading/writing the cache, store, and local registry.
  const rest = args.slice(1).filter((a) => a !== "--no-cache");
  if (args.includes("--no-cache")) setNoCache(true);

  if (cmd !== "self-update") {
    await ensureRuntime({ log: (text) => err(dim(text)) });
  }

  switch (cmd) {
    case "check":
    case "c":
      return cmdCheck(rest);
    case "add":
    case "i":
      return cmdAdd(rest);
    case "install":
      return cmdInstall(rest);
    case "run":
      return cmdRun(rest);
    case "start":
      return cmdStart(rest);
    case "exec":
    case "run-file":
      return cmdExec(rest);
    case "dlx":
    case "x":
      return cmdDlx(rest);
    case "use":
      return cmdUse(rest);
    case "build":
      return cmdBuild(rest);
    case "cache":
      return cmdCache(rest);
    case "self-update":
    case "selfupdate":
      return cmdSelfUpdate(rest);
    default:
      throw new TxpmError(`unknown command: ${cmd}\n\n${HELP}`);
  }
}

try {
  const code = await main();
  exit(typeof code === "number" ? code : 0);
} catch (e) {
  if (e instanceof TxpmError) {
    err(red("txpm: ") + e.message);
    exit(typeof e.code === "number" ? e.code : 1);
  } else {
    err(red("txpm: ") + errorMessage(e));
    exit(1);
  }
}
