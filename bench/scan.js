// bench/scan.js - large-scale batch benchmark + accuracy harness for txpm.
//
// Run with:  tjs run bench/scan.js [--npm-limit N] [--jsr-limit N] [--esm-sample N]
//                                 [--concurrency N] [--timeout MS] [--smoke N]
//                                 [--no-cache] [--no-resume]
//
// Flow:
//   1. Build/fetch a corpus of real packages (npm search + JSR list + esm.sh sample)
//      and cache it in bench/corpus-cache.json.
//   2. Scan each package with the txpm analyzer (checker.js / jsr.js / esmsh.js)
//      using a bounded concurrency pool and a per-package timeout.
//   3. Persist per-package results incrementally (bench/bench-state.json) for resume.
//   4. Compute accuracy metrics: verdict distribution, alternatives coverage,
//      latency percentiles, JSR false-positive inspection, NATIVE runtime smoke.
//   5. Write data/packages.json + data/summary.json (and docs/data/packages.json
//      when docs/ exists).

import { path, mkdirp, removeAll, writeText, readText, exists, green, yellow, red, bold, dim, cyan, errorMessage } from "../src/util.js";
import { analyzePackage, analyzeInstalledDir, formatReport, VERDICTS } from "../src/checker.js";
import { analyzeJsrPackage, fetchJsrTarball, parseJsrSpec, isJsrSpec } from "../src/jsr.js";
import { analyzeEsmPackage, isEsmSpec } from "../src/esmsh.js";
import { getAlternatives } from "../src/alternatives.js";
import { setNoCache } from "../src/cache.js";
import { fetchMetadata, fetchTarball, TxpmError } from "../src/registry.js";
import { extractToDisk, indexEntries } from "../src/tar.js";
import { tjsBinary } from "../src/shimhost.js";

const REPO_ROOT = path.resolve(import.meta.dirname, "..");
const BENCH_DIR = path.join(REPO_ROOT, "bench");
const DATA_DIR = path.join(REPO_ROOT, "data");
const CORPUS_CACHE = path.join(BENCH_DIR, "corpus-cache.json");
const STATE_FILE = path.join(BENCH_DIR, "bench-state.json");

const UA = "txpm-bench/0.1.0 (txiki.js)";

// ---------------------------------------------------------------------------
// CLI args
// ---------------------------------------------------------------------------

function parseArgs(argv) {
  const a = {
    npmLimit: 1000,
    jsrLimit: 500,
    esmSample: 50,
    concurrency: 10,
    timeout: 15000,
    smoke: 30,
    smokeTimeout: 12000,
    noCache: false,
    noResume: false,
    smokeSeed: 42,
    refreshCorpus: false,
    quiet: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const f = argv[i];
    const take = () => argv[++i];
    switch (f) {
      case "--npm-limit": a.npmLimit = +take(); break;
      case "--jsr-limit": a.jsrLimit = +take(); break;
      case "--esm-sample": a.esmSample = +take(); break;
      case "--concurrency": a.concurrency = +take(); break;
      case "--timeout": a.timeout = +take(); break;
      case "--smoke": a.smoke = +take(); break;
      case "--smoke-timeout": a.smokeTimeout = +take(); break;
      case "--smoke-seed": a.smokeSeed = +take(); break;
      case "--no-cache": a.noCache = true; break;
      case "--no-resume": a.noResume = true; break;
      case "--refresh-corpus": a.refreshCorpus = true; break;
      case "--quiet": a.quiet = true; break;
      case "-h": case "--help":
        console.log("usage: tjs run bench/scan.js [--npm-limit N] [--jsr-limit N] [--esm-sample N] [--concurrency N] [--timeout MS] [--smoke N] [--no-cache] [--no-resume]");
        tjs.exit(0);
        break;
    }
  }
  return a;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function withTimeout(promise, ms, label) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`timeout after ${ms}ms (${label})`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

// Deterministic PRNG for the NATIVE smoke sample.
function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

async function fetchJsonRetry(url, { attempts = 4, timeout = 20000 } = {}) {
  let lastErr;
  for (let i = 0; i < attempts; i++) {
    try {
      const res = await withTimeout(fetch(url, { headers: { accept: "application/json", "user-agent": UA } }), timeout, url);
      if (res.status === 429 || res.status >= 500) {
        lastErr = new Error(`HTTP ${res.status}`);
        await sleep(500 * (i + 1));
        continue;
      }
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.json();
    } catch (e) {
      lastErr = e;
      await sleep(400 * (i + 1));
    }
  }
  throw lastErr || new Error("fetch failed: " + url);
}

// ---------------------------------------------------------------------------
// 1. Corpus fetching (cached in bench/corpus-cache.json)
// ---------------------------------------------------------------------------

const NPM_QUERIES = [
  "keywords:cli", "keywords:http", "keywords:test", "keywords:utils", "keywords:react",
  "keywords:json", "keywords:css", "keywords:log", "keywords:math", "keywords:build",
  "keywords:image", "keywords:database", "keywords:stream", "keywords:fs", "keywords:parser",
  "keywords:web", "keywords:api", "keywords:types", "keywords:browser", "keywords:node",
];

// Well-known packages seeded first so the corpus always covers the classics the
// curated alternatives map (and popular runtime libraries) references.
const NPM_SEEDS = [
  "sharp", "canvas", "jimp", "better-sqlite3", "sqlite3", "bcrypt", "argon2", "express",
  "fastify", "koa", "ws", "node-fetch", "got", "superagent", "axios", "dotenv", "chalk",
  "ora", "puppeteer", "playwright", "zod", "nanoid", "lodash", "react", "vue", "typescript",
  "eslint", "prettier", "vitest", "jest", "vite", "webpack", "esbuild", "rollup", "commander",
  "yargs", "inquirer", "chokidar", "glob", "rimraf", "semver", "debug", "uuid", "ms",
];

async function resolveSeed(name) {
  try {
    const meta = await withTimeout(fetch(`https://registry.npmjs.org/${name.replace("/", "%2f")}/latest`, { headers: { accept: "application/json", "user-agent": UA } }), 15000, name);
    if (!meta.ok) return null;
    const doc = await meta.json();
    return doc && doc.version ? { name: doc.name || name, version: doc.version, source: "npm", seed: true } : null;
  } catch {
    return null;
  }
}

async function fetchNpmSearch(limit, log) {
  const out = [];
  const seen = new Set();
  for (const q of NPM_QUERIES) {
    if (out.length >= limit) break;
    for (let from = 0; from < 1000 && out.length < limit; from += 250) {
      const url = `https://registry.npmjs.org/-/v1/search?text=${encodeURIComponent(q)}&size=250&from=${from}`;
      let doc;
      try {
        doc = await fetchJsonRetry(url);
      } catch (e) {
        log(dim(`  npm search "${q}" failed: ${errorMessage(e)}`));
        break;
      }
      const objs = doc.objects || [];
      if (!objs.length) break;
      for (const o of objs) {
        const p = o.package;
        if (!p || !p.name) continue;
        if (seen.has(p.name)) continue;
        seen.add(p.name);
        out.push({ name: p.name, version: p.version || null, source: "npm" });
        if (out.length >= limit) break;
      }
      if (objs.length < 250) break;
      // small pause between pages to be polite
      await sleep(30);
    }
  }
  return out;
}

async function fetchJsrList(limit, log) {
  const out = [];
  const seen = new Set();
  for (let page = 1; out.length < limit && page <= 300; page++) {
    const url = `https://jsr.io/api/packages?limit=100&page=${page}`;
    let doc;
    try {
      doc = await fetchJsonRetry(url);
    } catch (e) {
      log(dim(`  jsr list page ${page} failed: ${errorMessage(e)}`));
      break;
    }
    const items = doc.items || [];
    if (!items.length) break;
    for (const it of items) {
      if (!it.scope || !it.name) continue;
      if (it.isArchived) continue;
      if (!it.latestVersion || !it.versionCount) continue; // skip versionless stubs
      const pkg = `@${it.scope}/${it.name}`;
      if (seen.has(pkg)) continue;
      seen.add(pkg);
      out.push({ name: pkg, spec: "jsr:" + pkg, version: it.latestVersion || null, score: it.score || 0, source: "jsr" });
      if (out.length >= limit) break;
    }
    await sleep(25);
  }
  return out;
}

async function loadCorpus(args, log) {
  let cache = { npm: [], jsr: [] };
  if (!args.refreshCorpus && (await exists(CORPUS_CACHE))) {
    try {
      cache = JSON.parse(await readText(CORPUS_CACHE));
    } catch {
      cache = { npm: [], jsr: [] };
    }
  }
  cache.npm = cache.npm || [];
  cache.jsr = cache.jsr || [];

  let changed = false;
  // Always ensure the well-known seed packages are present (they exercise the
  // curated alternatives map and popular runtime libraries).
  if (!cache.npm.some((p) => p.seed)) {
    const seeded = [];
    for (const s of NPM_SEEDS) {
      const r = await resolveSeed(s);
      if (r) seeded.push(r);
    }
    cache.npm = [...seeded, ...cache.npm.filter((p) => !seeded.some((s) => s.name === p.name))];
    changed = changed || seeded.length > 0;
  }
  if (cache.npm.length < args.npmLimit || args.refreshCorpus) {
    log(dim(`bench: fetching npm corpus (need ${args.npmLimit}, have ${cache.npm.length})...`));
    const fresh = await fetchNpmSearch(args.npmLimit, log);
    // merge, preserving order, preferring cached first for stability
    const seen = new Set(cache.npm.map((p) => p.name));
    for (const p of fresh) if (!seen.has(p.name)) (seen.add(p.name), cache.npm.push(p));
    changed = true;
  }
  if (cache.jsr.length < args.jsrLimit) {
    log(dim(`bench: fetching JSR corpus (need ${args.jsrLimit}, have ${cache.jsr.length})...`));
    const fresh = await fetchJsrList(args.jsrLimit, log);
    const seen = new Set(cache.jsr.map((p) => p.name));
    let added = 0;
    for (const p of fresh) {
      if (seen.has(p.name)) continue;
      seen.add(p.name);
      cache.jsr.push(p);
      added++;
      if (cache.jsr.length >= args.jsrLimit) break;
    }
    changed = changed || added > 0;
    // Prefer higher-score packages (the list API is creation-ordered).
    cache.jsr.sort((a, b) => (b.score || 0) - (a.score || 0));
  }
  if (changed) {
    await mkdirp(BENCH_DIR);
    await writeText(CORPUS_CACHE, JSON.stringify({ updatedAt: new Date().toISOString(), npm: cache.npm, jsr: cache.jsr }, null, 2));
  }

  const npm = cache.npm.slice(0, args.npmLimit);
  const jsr = cache.jsr.slice(0, args.jsrLimit);
  // esm.sh sample: deterministic spread over the npm list
  const esm = [];
  if (args.esmSample > 0 && npm.length) {
    const step = Math.max(1, Math.floor(npm.length / args.esmSample));
    for (let i = 0; i < npm.length && esm.length < args.esmSample; i += step) {
      const p = npm[i];
      esm.push({ name: p.name, spec: "esm:" + p.name, version: null, source: "esm.sh" });
    }
  }
  return { npm, jsr, esm };
}

// ---------------------------------------------------------------------------
// 2. Per-package scan
// ---------------------------------------------------------------------------

function resultRows(analysis) {
  return {
    name: analysis.name,
    version: analysis.version || "?",
    filesScanned: analysis.scannedFiles || 0,
    reasons: [...(analysis.nativeReasons || [])],
    nodeBuiltins: [...(analysis.shimImports ? analysis.shimImports.keys() : [])],
    hardBuiltins: [...(analysis.hardImports ? analysis.hardImports.keys() : [])],
    nodeGlobals: [...(analysis.globals ? analysis.globals.keys() : [])],
    cjs: !!analysis.cjs,
    esm: analysis.esmSupported !== false,
  };
}

async function scanOne(item, args) {
  const t0 = performance.now();
  const base = {
    name: item.name,
    version: item.version || "?",
    source: item.source,
    verdict: "ERROR",
    filesScanned: 0,
    reasons: [],
    nodeBuiltins: [],
    hardBuiltins: [],
    nodeGlobals: [],
    alternatives: [],
    hints: [],
    durationMs: 0,
    checkedAt: new Date().toISOString(),
  };
  try {
    let analysis;
    if (item.source === "jsr") {
      analysis = await withTimeout(analyzeJsrPackage(item.spec || "jsr:" + item.name), args.timeout, item.name);
    } else if (item.source === "esm.sh") {
      analysis = await withTimeout(analyzeEsmPackage(item.spec || "esm:" + item.name), args.timeout, item.name);
    } else {
      const { name, version } = { name: item.name, version: item.version || "latest" };
      analysis = await withTimeout(analyzePackage(name, version), args.timeout, name);
    }
    const row = resultRows(analysis);
    base.version = row.version || base.version;
    base.verdict = analysis.verdict;
    base.filesScanned = row.filesScanned;
    base.reasons = row.reasons;
    base.nodeBuiltins = row.nodeBuiltins;
    base.hardBuiltins = row.hardBuiltins;
    base.nodeGlobals = row.nodeGlobals;
    base.cjs = row.cjs;
    base.esm = row.esm;
    if (analysis.verdict === "INCOMPATIBLE") {
      const alt = getAlternatives(analysis.spec || analysis.name, {
        reasons: analysis.nativeReasons || [],
        hardImports: [...(analysis.hardImports ? analysis.hardImports.keys() : [])],
      });
      base.alternatives = alt.alternatives;
      base.hints = alt.hints;
    }
    if (analysis.typesOnly) base.typesOnly = true;
  } catch (e) {
    base.verdict = "ERROR";
    base.error = errorMessage(e);
    base.reasons = [errorMessage(e)];
  }
  base.durationMs = Math.round(performance.now() - t0);
  return base;
}

// ---------------------------------------------------------------------------
// 3. State (resume) + batch runner
// ---------------------------------------------------------------------------

async function loadState() {
  if (await exists(STATE_FILE)) {
    try {
      return JSON.parse(await readText(STATE_FILE));
    } catch {
      return {};
    }
  }
  return {};
}

async function saveState(state) {
  await mkdirp(BENCH_DIR);
  await writeText(STATE_FILE, JSON.stringify(state));
}

const keyOf = (item) => `${item.source}:${item.name}`;

async function runBatch(items, args, state, log) {
  const total = items.length;
  let completed = 0;
  let next = 0;
  const results = new Array(total);
  const workers = [];
  let lastLog = 0;

  for (let w = 0; w < Math.min(args.concurrency, total); w++) {
    workers.push(
      (async () => {
        while (true) {
          const i = next++;
          if (i >= total) return;
          const item = items[i];
          const k = keyOf(item);
          if (!args.noResume && state[k]) {
            results[i] = state[k];
            completed++;
            continue;
          }
          const res = await scanOne(item, args);
          results[i] = res;
          state[k] = res;
          completed++;
          if (completed - lastLog >= Math.max(1, Math.floor(total / 20)) || completed === total) {
            lastLog = completed;
            log(`  [${completed}/${total}] ${item.source}:${item.name} -> ${res.verdict} (${res.durationMs}ms)`);
            await saveState(state);
          }
        }
      })()
    );
  }
  await Promise.all(workers);
  await saveState(state);
  return results;
}

// ---------------------------------------------------------------------------
// 4. Accuracy metrics
// ---------------------------------------------------------------------------

function percentile(sorted, p) {
  if (!sorted.length) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx];
}

function summarize(results) {
  const total = results.length;
  const byVerdict = { NATIVE: 0, NEEDS_SHIM: 0, INCOMPATIBLE: 0, ERROR: 0 };
  const durations = [];
  let incompatWithAlt = 0;
  let incompatTotal = 0;
  let incompatWithAnyHelp = 0;

  for (const r of results) {
    const v = r.verdict in byVerdict ? r.verdict : "ERROR";
    byVerdict[v]++;
    durations.push(r.durationMs || 0);
    if (r.verdict === "INCOMPATIBLE") {
      incompatTotal++;
      if (r.alternatives && r.alternatives.length) incompatWithAlt++;
      if ((r.alternatives && r.alternatives.length) || (r.hints && r.hints.length)) incompatWithAnyHelp++;
    }
  }
  durations.sort((a, b) => a - b);
  const succeeded = total - byVerdict.ERROR;
  const pct = (n, d = total) => (d ? +((n / d) * 100).toFixed(2) : 0);

  // JSR ground-truth accuracy
  const jsr = results.filter((r) => r.source === "jsr");
  const jsrFlagged = jsr.filter((r) => r.verdict === "INCOMPATIBLE");
  const jsrOk = jsr.filter((r) => r.verdict === "NATIVE" || r.verdict === "NEEDS_SHIM");
  const jsrErrors = jsr.filter((r) => r.verdict === "ERROR");

  return {
    total,
    succeeded,
    errors: byVerdict.ERROR,
    errorRatePct: pct(byVerdict.ERROR),
    verdicts: byVerdict,
    verdictPct: {
      NATIVE: pct(byVerdict.NATIVE),
      NEEDS_SHIM: pct(byVerdict.NEEDS_SHIM),
      INCOMPATIBLE: pct(byVerdict.INCOMPATIBLE),
      ERROR: pct(byVerdict.ERROR),
    },
    bySource: {
      npm: results.filter((r) => r.source === "npm").length,
      jsr: jsr.length,
      "esm.sh": results.filter((r) => r.source === "esm.sh").length,
    },
    alternatives: {
      incompatTotal,
      withAlternatives: incompatWithAlt,
      withAlternativesOrHints: incompatWithAnyHelp,
      coveragePct: pct(incompatWithAnyHelp, incompatTotal),
    },
    latencyMs: {
      avg: total ? Math.round(durations.reduce((a, b) => a + b, 0) / total) : 0,
      p50: Math.round(percentile(durations, 50)),
      p95: Math.round(percentile(durations, 95)),
      max: durations.length ? durations[durations.length - 1] : 0,
    },
    jsr: {
      total: jsr.length,
      ok: jsrOk.length,
      flaggedIncompatible: jsrFlagged.length,
      errors: jsrErrors.length,
      passRatePct: pct(jsrOk.length, jsr.length),
      flagged: jsrFlagged.map((r) => ({
        name: r.name,
        version: r.version,
        reasons: r.reasons,
        hardBuiltins: r.hardBuiltins,
        nodeGlobals: r.nodeGlobals,
      })),
    },
  };
}

// ---------------------------------------------------------------------------
// 5. Runtime smoke test for sampled NATIVE packages
// ---------------------------------------------------------------------------

function isTypesName(name) {
  return name.startsWith("@types/") || name === "types" || name.endsWith("-types");
}

function pickEntryFile(map) {
  const pkgEntry = map.get("package.json");
  let pkg = {};
  try {
    if (pkgEntry) pkg = JSON.parse(new TextDecoder().decode(pkgEntry.data));
  } catch {
    pkg = {};
  }
  const pick = (node) => {
    if (!node) return null;
    if (typeof node === "string") return node;
    if (typeof node === "object") {
      for (const k of ["import", "default", "module", "browser", "require"]) {
        if (node[k]) {
          const r = pick(node[k]);
          if (r) return r;
        }
      }
    }
    return null;
  };
  let exp = pkg.exports;
  if (exp && typeof exp === "object" && !Array.isArray(exp)) exp = exp["."] ?? exp;
  let entry = pick(exp) || pkg.module || pkg.main || "index.js";
  entry = String(entry).replace(/^\.\//, "").replace(/^\/+/, "");
  for (const cand of [entry, entry + ".js", entry + ".mjs", entry + "/index.js", "index.js", "index.mjs"]) {
    if (map.has(cand)) return cand;
  }
  return null;
}

function fileUrl(p) {
  let s = String(p).replace(/\\/g, "/");
  if (!s.startsWith("/")) s = "/" + s;
  return "file://" + s;
}

async function smokeOne(r, args, tjsExe) {
  const tempRoot = path.join(tjs.tmpDir, "txpm-smoke-" + Math.random().toString(36).slice(2, 10));
  const nmRoot = path.join(tempRoot, "node_modules");
  try {
    let entries;
    let pkgName = r.name;
    let dest;
    if (r.source === "esm.sh") {
      return { name: r.name, source: r.source, ok: true, skipped: true };
    } else if (r.source === "jsr") {
      const jsr = parseJsrSpec("jsr:" + r.name);
      const npmName = "@jsr/" + jsr.pkgName.slice(1).split("/")[0] + "__" + jsr.pkgName.slice(1).split("/")[1];
      const tb = await withTimeout(fetchJsrTarball(npmName, r.version), args.smokeTimeout, r.name);
      entries = tb.entries;
      dest = path.join(nmRoot, ...pkgName.split("/"));
      await mkdirp(dest);
      await extractToDisk(entries, dest, { stripPrefix: "package/" });
    } else {
      // Extract the single package into an isolated node_modules dir. Note: tjs
      // does not resolve bare node_modules specifiers, so transitive deps stay
      // unresolved — those errors are classified as "unresolved-import" below.
      const meta = await withTimeout(fetchMetadata(r.name, r.version), args.smokeTimeout, r.name);
      const tb = await withTimeout(fetchTarball(meta), args.smokeTimeout, r.name);
      entries = tb.entries;
      dest = path.join(nmRoot, ...pkgName.split("/"));
      await mkdirp(dest);
      await extractToDisk(entries, dest, { stripPrefix: "package/" });
    }
    const map = indexEntries(entries, "package/");
    const entryRel = pickEntryFile(map);
    if (!entryRel) return { name: r.name, source: r.source, ok: false, error: "no entry file found" };
    return await finishSmoke(r, args, tjsExe, tempRoot, dest, entryRel);
  } catch (e) {
    return { name: r.name, source: r.source, ok: false, error: errorMessage(e).slice(0, 500) };
  } finally {
    await removeAll(tempRoot).catch(() => {});
  }
}

async function finishSmoke(r, args, tjsExe, tempRoot, dest, entryRel) {
  try {
    const entryUrl = fileUrl(path.join(dest, ...entryRel.split("/")));
    const script = path.join(tempRoot, "smoke.mjs");
    await writeText(script, `const m = await import(${JSON.stringify(entryUrl)});\nconsole.log("__TXPM_SMOKE_OK__", typeof m);\n`);

    const child = tjs.spawn([tjsExe, "run", script], { cwd: tempRoot, stdout: "pipe", stderr: "pipe", env: tjs.env });
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        child.kill();
      } catch {}
    }, args.smokeTimeout);
    const [out, err] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text()]);
    const status = await child.wait();
    clearTimeout(timer);
    const ok = !timedOut && (status.exit_status ?? 1) === 0 && out.includes("__TXPM_SMOKE_OK__");
    const errText = ok ? "" : timedOut ? "timeout" : (err || out || `exit ${status.exit_status}`).toString().trim();
    // Classify failures:
    //   - "missing-dependency": an import the isolated smoke dir can't resolve
    //     (transitive package, #imports alias, or absolute path) — harness limit.
    //   - "node-builtin-missing": a node:* import (genuine NEEDS_SHIM/incompat).
    //   - "runtime-error": JavaScript evaluation error (ReferenceError on a
    //     browser global, TypeError, etc.) — a genuine NATIVE false positive.
    let errorKind = null;
    if (!ok) {
      if (timedOut) errorKind = "timeout";
      else if (/could not load 'node:[^']+'/.test(errText)) errorKind = "node-builtin-missing";
      else if (/could not load '[^']+'/.test(errText)) errorKind = "unresolved-import";
      else errorKind = "runtime-error";
    }
    return {
      name: r.name,
      source: r.source,
      ok,
      errorKind,
      error: ok ? null : errText.slice(0, 500),
    };
  } catch (e) {
    return { name: r.name, source: r.source, ok: false, error: errorMessage(e).slice(0, 500) };
  } finally {
    await removeAll(tempRoot).catch(() => {});
  }
}

async function runSmokeTest(results, args, log) {
  const natives = results.filter((r) => r.verdict === "NATIVE" && !r.typesOnly && r.source !== "esm.sh" && !isTypesName(r.name));
  if (!natives.length || args.smoke <= 0) return { sampled: 0, passed: 0, failed: 0, accuracyPct: 0, failures: [], details: [] };
  const rng = mulberry32(args.smokeSeed);
  // deterministic shuffle
  const pool = [...natives];
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  const sample = pool.slice(0, Math.min(args.smoke, pool.length));
  log(dim(`bench: runtime smoke test on ${sample.length} sampled NATIVE package(s)...`));
  const tjsExe = await tjsBinary();
  const details = [];
  let next = 0;
  const workers = [];
  for (let w = 0; w < Math.min(args.concurrency, sample.length); w++) {
    workers.push(
      (async () => {
        while (true) {
          const i = next++;
          if (i >= sample.length) return;
          const res = await smokeOne(sample[i], args, tjsExe);
          details.push(res);
          log(`  smoke [${details.length}/${sample.length}] ${res.name} -> ${res.ok ? green("ok") : red("FAIL")}${res.error ? dim(" · " + res.error.split("\n")[0].slice(0, 80)) : ""}`);
        }
      })()
    );
  }
  await Promise.all(workers);
  const passedStrict = details.filter((d) => d.ok).length;
  const unresolvedImports = details.filter((d) => !d.ok && d.errorKind === "unresolved-import");
  const runtimeFailures = details.filter((d) => !d.ok && d.errorKind !== "unresolved-import" && d.errorKind !== "timeout");
  const timeouts = details.filter((d) => d.errorKind === "timeout");
  const passed = passedStrict; // strict: import succeeded
  const failed = details.length - passed;
  // Adjusted figure: an unresolved import is a harness limitation (tjs does not
  // resolve node_modules bare specifiers), not a runtime incompatibility.
  const adjustedPassed = details.length - runtimeFailures.length - timeouts.length;
  return {
    sampled: details.length,
    passed,
    failed,
    adjustedPassed,
    unresolvedImports: unresolvedImports.length,
    runtimeFailures: runtimeFailures.length,
    timeouts: timeouts.length,
    accuracyPct: details.length ? +((passed / details.length) * 100).toFixed(2) : 0,
    adjustedAccuracyPct: details.length ? +((adjustedPassed / details.length) * 100).toFixed(2) : 0,
    failures: runtimeFailures.map((d) => ({ name: d.name, source: d.source, kind: d.errorKind, error: d.error })),
    unresolvedImportList: unresolvedImports.map((d) => ({ name: d.name, source: d.source, error: d.error })),
    timeouts: timeouts.map((d) => ({ name: d.name, source: d.source })),
    details,
  };
}

// ---------------------------------------------------------------------------
// 6. Output + terminal table
// ---------------------------------------------------------------------------

function publicRow(r) {
  // Deterministic field order. Emits both the benchmark schema
  // (filesScanned/reasons/nodeBuiltins/nodeGlobals) and the docs-site schema
  // (scannedFiles/nativeReasons/shimImports/hardImports/globals/cjs/esm/spec).
  const toCounts = (list) => {
    const out = {};
    for (const k of list || []) out[k] = 1;
    return out;
  };
  const out = {
    name: r.name,
    version: r.version,
    source: r.source,
    verdict: r.verdict,
    spec: r.source === "jsr" ? "jsr:" + r.name : r.source === "esm.sh" ? "esm:" + r.name : r.name,
    filesScanned: r.filesScanned,
    scannedFiles: r.filesScanned,
    reasons: r.reasons,
    nativeReasons: r.reasons,
    nodeBuiltins: r.nodeBuiltins,
    hardBuiltins: r.hardBuiltins,
    nodeGlobals: r.nodeGlobals,
    shimImports: toCounts(r.nodeBuiltins),
    hardImports: toCounts(r.hardBuiltins),
    globals: toCounts(r.nodeGlobals),
    cjs: !!r.cjs,
    esm: r.esm !== false,
    alternatives: r.alternatives,
    hints: r.hints,
    durationMs: r.durationMs,
    checkedAt: r.checkedAt,
  };
  if (r.error) out.error = r.error;
  if (r.typesOnly) out.typesOnly = true;
  return out;
}

function printSummary(s, smoke, log) {
  const pad = (s2, n) => String(s2).padEnd(n);
  log("");
  log(bold("txpm benchmark summary"));
  log(`  ${pad("packages scanned", 28)} ${s.total}`);
  log(`  ${pad("succeeded", 28)} ${s.succeeded}`);
  log(`  ${pad("errors / timeouts", 28)} ${s.errors} (${s.errorRatePct}%)`);
  log(`  ${pad("NATIVE", 28)} ${s.verdicts.NATIVE} (${s.verdictPct.NATIVE}%)`);
  log(`  ${pad("NEEDS_SHIM", 28)} ${s.verdicts.NEEDS_SHIM} (${s.verdictPct.NEEDS_SHIM}%)`);
  log(`  ${pad("INCOMPATIBLE", 28)} ${s.verdicts.INCOMPATIBLE} (${s.verdictPct.INCOMPATIBLE}%)`);
  log(`  ${pad("alternatives coverage", 28)} ${s.alternatives.coveragePct}% (${s.alternatives.withAlternativesOrHints}/${s.alternatives.incompatTotal})`);
  log(`  ${pad("latency avg / p50 / p95", 28)} ${s.latencyMs.avg}ms / ${s.latencyMs.p50}ms / ${s.latencyMs.p95}ms`);
  log(`  ${pad("JSR pass rate", 28)} ${s.jsr.passRatePct}% (${s.jsr.ok}/${s.jsr.total})`);
  log(`  ${pad("JSR flagged INCOMPATIBLE", 28)} ${s.jsr.flaggedIncompatible}`);
  log(`  ${pad("NATIVE smoke accuracy", 28)} ${smoke.adjustedAccuracyPct}% adjusted (${smoke.adjustedPassed}/${smoke.sampled}), ${smoke.accuracyPct}% strict import (${smoke.passed}/${smoke.sampled}); unresolved imports ${smoke.unresolvedImports}, runtime failures ${smoke.runtimeFailures}, timeouts ${smoke.timeouts}`);
  log("");
  log(dim(`  results: data/packages.json · summary: data/summary.json`));
}

// ---------------------------------------------------------------------------
// 7. Main
// ---------------------------------------------------------------------------

async function main() {
  const args = parseArgs([...(tjs.args || [])].slice(2));
  const log = args.quiet ? () => {} : (t) => console.log(t);

  if (args.noCache) setNoCache(true);

  log(bold("txpm benchmark") + dim(`  concurrency=${args.concurrency}, timeout=${args.timeout}ms`));
  const corpus = await loadCorpus(args, log);
  const items = [...corpus.npm, ...corpus.jsr, ...corpus.esm];
  log(dim(`bench: corpus: ${corpus.npm.length} npm + ${corpus.jsr.length} jsr + ${corpus.esm.length} esm.sh = ${items.length} packages`));

  const state = args.noResume ? {} : await loadState();
  const results = await runBatch(items, args, state, log);

  const summary = summarize(results);
  const smoke = await runSmokeTest(results, args, log);
  summary.observedNativeAccuracyPct = smoke.accuracyPct;
  summary.observedNativeAccuracyAdjustedPct = smoke.adjustedAccuracyPct;
  summary.smoke = {
    sampled: smoke.sampled,
    passed: smoke.passed,
    failed: smoke.failed,
    adjustedPassed: smoke.adjustedPassed,
    unresolvedImports: smoke.unresolvedImports,
    runtimeFailures: smoke.runtimeFailures,
    timeouts: smoke.timeouts,
    accuracyPct: smoke.accuracyPct,
    adjustedAccuracyPct: smoke.adjustedAccuracyPct,
    failures: smoke.failures,
    unresolvedImportList: smoke.unresolvedImportList,
  };

  // Write outputs.
  await mkdirp(DATA_DIR);
  const rows = results.map(publicRow);
  await writeText(path.join(DATA_DIR, "packages.json"), JSON.stringify(rows, null, 2) + "\n");
  const summaryOut = {
    generatedAt: new Date().toISOString(),
    config: { npmLimit: args.npmLimit, jsrLimit: args.jsrLimit, esmSample: args.esmSample, concurrency: args.concurrency, timeout: args.timeout, smoke: args.smoke },
    ...summary,
  };
  await writeText(path.join(DATA_DIR, "summary.json"), JSON.stringify(summaryOut, null, 2) + "\n");

  // Optionally publish to the GitHub Pages site folder.
  const docsDir = path.join(REPO_ROOT, "docs");
  if (await exists(docsDir)) {
    await mkdirp(path.join(docsDir, "data"));
    await writeText(path.join(docsDir, "data", "packages.json"), JSON.stringify(rows, null, 2) + "\n");
    await writeText(path.join(docsDir, "data", "summary.json"), JSON.stringify(summaryOut, null, 2) + "\n");
    log(dim("bench: copied data/packages.json + summary.json to docs/data/"));
  }

  printSummary(summary, smoke, log);
}

try {
  await main();
} catch (e) {
  console.error(red("bench: ") + errorMessage(e));
  if (e && e.stack) console.error(e.stack);
  tjs.exit(1);
}
