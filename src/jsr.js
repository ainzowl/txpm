// src/jsr.js - JSR registry support (jsr:@scope/name[@version]).
//
// JSR publishes an npm-compatible registry at https://npm.jsr.io where a JSR
// package @scope/name is served as @jsr/<scope>__<name>. We resolve versions
// from jsr.io metadata (or the npm-compat packument), download the tarball, and
// run the same static analyzer as npm packages, caching the result.

import { path, bold, dim, yellow, red, green, mkdirp, removeAll, writeJson, sriHash } from "./util.js";
import { TxpmError, compareSemver, makeRangeMatcher } from "./registry.js";
import { getCachedCheck, putCachedCheck, getCachedMeta, putCachedMeta, isPinnedVersion, getStoredTarball, putStoredTarball } from "./cache.js";
import { scanEntriesMap, formatReport, VERDICTS } from "./checker.js";
import { parseTar, indexEntries, extractToDisk } from "./tar.js";
import { readProject, writeLock } from "./installer.js";

const JSR_META = "https://jsr.io";
const JSR_NPM = "https://npm.jsr.io";
const UA = "txpm/0.1.0 (txiki.js)";

// parseJsrSpec("jsr:@scope/name@^1.0") -> { scope, name, pkgName: "@scope/name", range }
export function parseJsrSpec(spec) {
  const raw = String(spec || "").trim();
  if (!raw.startsWith("jsr:")) throw new TxpmError("not a jsr: spec: " + spec);
  const rest = raw.slice(4);
  const m = /^(@[a-z0-9._-]+\/[a-z0-9._-]+)(?:@(.+))?$/i.exec(rest);
  if (!m) throw new TxpmError(`invalid jsr spec "${spec}" (expected jsr:@scope/name[@version])`);
  return { scope: m[1].split("/")[0].slice(1), name: m[1].split("/")[1], pkgName: m[1], range: m[2] || "latest" };
}

export function isJsrSpec(spec) {
  return typeof spec === "string" && spec.startsWith("jsr:");
}

function npmCompatName(pkgName) {
  // @scope/name -> @jsr/scope__name
  const [scope, name] = pkgName.slice(1).split("/");
  return `@jsr/${scope}__${name}`;
}

async function fetchJson(url) {
  let res;
  try {
    res = await fetch(url, { headers: { accept: "application/json", "user-agent": UA } });
  } catch (e) {
    throw new TxpmError(`network error fetching ${url}: ${(e && e.message) || e}`);
  }
  if (res.status === 404) throw new TxpmError("jsr package not found: " + url, 404);
  if (!res.ok) throw new TxpmError(`jsr registry error ${res.status} for ${url}`);
  return await res.json();
}

async function resolveJsrVersion(jsr) {
  const { scope, name, range } = jsr;
  if (range && range !== "latest" && isPinnedVersion(range)) return range;
  const meta = await fetchJson(`${JSR_META}/@${scope}/${name}/meta.json`);
  const latest = meta && meta.latest;
  if (!range || range === "latest") {
    if (!latest) throw new TxpmError(`no latest version for jsr:@${scope}/${name}`);
    return latest;
  }
  const versions = Object.keys((meta && meta.versions) || {});
  if (!versions.length) {
    if (latest) return latest;
    throw new TxpmError(`no versions for jsr:@${scope}/${name}`);
  }
  const matcher = makeRangeMatcher(range);
  const matches = matcher ? versions.filter((v) => matcher(v)) : versions.filter((v) => v === range);
  if (!matches.length) throw new TxpmError(`no version of jsr:@${scope}/${name} satisfies ${range}`);
  matches.sort((a, b) => compareSemver(b, a));
  return matches[0];
}

export async function fetchJsrTarball(npmName, version, packument = null) {
  // npm-compat packument gives the exact tarball URL + integrity. Note that
  // npm.jsr.io does NOT serve per-version metadata URLs (…/<name>/<version>
  // 404s), so the version manifest always comes from the packument.
  const url = `${JSR_NPM}/${npmName.replace("/", "%2f")}`;
  const doc = packument || (await fetchJson(url));
  const ver = doc.versions && doc.versions[version];
  if (!ver) throw new TxpmError(`jsr package ${npmName}@${version} not found on npm.jsr.io`);
  const integrity = ver.dist && ver.dist.integrity;
  if (integrity) {
    const stored = await getStoredTarball(integrity);
    if (stored) {
      const entries = parseTar(new Uint8Array(await new Response(new Blob([stored]).stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer()));
      if (entries.length) return { url: ver.dist.tarball, entries, integrity, size: stored.length, version, name: npmName };
    }
  }
  const tbUrl = ver.dist && ver.dist.tarball;
  if (!tbUrl) throw new TxpmError(`no tarball URL for ${npmName}@${version}`);
  const res = await fetch(tbUrl, { headers: { "user-agent": UA } });
  if (!res.ok) throw new TxpmError(`failed to download jsr tarball ${tbUrl} (HTTP ${res.status})`);
  const compressed = new Uint8Array(await res.arrayBuffer());
  if (integrity) {
    const actual = await sriHash("sha512", compressed);
    if (actual !== integrity) throw new TxpmError(`integrity mismatch for ${npmName}@${version}`);
    await putStoredTarball(actual, compressed);
  }
  const decompressed = new Uint8Array(await new Response(new Blob([compressed]).stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer());
  const entries = parseTar(decompressed);
  return { url: tbUrl, entries, integrity: integrity || null, size: compressed.length, version, name: npmName };
}

// analyzeJsrPackage(spec) -> analysis result (source: "jsr")
export async function analyzeJsrPackage(spec) {
  const jsr = parseJsrSpec(spec);
  const cached = await getCachedCheck("jsr:" + jsr.pkgName, jsr.range);
  if (cached && !cached.stale) {
    return jsrResultFromCache(cached, jsr);
  }
  const version = await resolveJsrVersion(jsr);
  let meta = await getCachedMeta("jsr:" + jsr.pkgName, version);
  const npmName = npmCompatName(jsr.pkgName);
  if (!meta) {
    // Fetch the npm-compat packument once (there is no per-version endpoint).
    const packument = await fetchJson(`${JSR_NPM}/${npmName.replace("/", "%2f")}`);
    meta = packument.versions && packument.versions[version];
    if (!meta) throw new TxpmError(`jsr package ${npmName}@${version} not found on npm.jsr.io`);
    meta = { ...meta, _packument: packument };
    await putCachedMeta("jsr:" + jsr.pkgName, version, meta);
  }
  const tarball = await fetchJsrTarball(npmName, version, meta._packument || null);
  const map = indexEntries(tarball.entries, "package/");
  if (!map.size) {
    for (const e of tarball.entries) {
      const rel = e.name.replace(/^\.\//, "").replace(/\/+$/, "");
      if (rel) map.set(rel, e);
    }
  }
  const pkgEntry = map.get("package.json");
  const pkg = pkgEntry ? JSON.parse(new TextDecoder().decode(pkgEntry.data)) : { name: jsr.pkgName, version, type: "module" };
  const result = await scanEntriesMap({ map, pkg, name: jsr.pkgName, version, meta, tarball, source: "jsr", range: null });
  // Report the JSR package name (@scope/name), not the npm-compat alias.
  result.name = jsr.pkgName;
  result.version = version;
  result.source = "jsr";
  result.spec = "jsr:" + jsr.pkgName;
  await putCachedCheck("jsr:" + jsr.pkgName, jsr.range, resultToCacheJsr(result));
  return result;
}

function resultToCacheJsr(r) {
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
    source: "jsr",
  };
}

function jsrResultFromCache(c, jsr) {
  return {
    name: c.name || jsr.pkgName,
    version: c.version || "?",
    url: null,
    size: 0,
    integrity: null,
    meta: null,
    tarball: null,
    pkg: { name: c.name || jsr.pkgName, version: c.version },
    pkgType: c.pkgType || "module",
    esmSupported: c.esm !== false,
    scannedFiles: c.filesScanned || 0,
    shimImports: new Map(Object.entries(c.nodeBuiltins || {})),
    hardImports: new Map(Object.entries(c.hardBuiltins || {})),
    globals: new Map(Object.entries(c.nodeGlobals || {})),
    cjs: !!c.cjs,
    nativeReasons: c.nativeReasons || [],
    verdict: c.verdict,
    source: "jsr",
    spec: "jsr:" + jsr.pkgName,
    fromCache: true,
    cached: true,
  };
}

// installJsrPackage(root, spec, { force, log }) -> { analysis, added, ... }
// Installs the JSR tarball into node_modules/@scope/name and records
// `"@scope/name": "jsr:^<version>"` in package.json#dependencies.
export async function installJsrPackage(root, spec, { force = false, log = () => {} } = {}) {
  const jsr = parseJsrSpec(spec);
  const { pkg, lock, paths } = await readProject(root);

  const analysis = await analyzeJsrPackage(spec);
  log(formatReport(analysis));

  if (analysis.verdict === VERDICTS.INCOMPATIBLE && !force) {
    throw new TxpmError(`${jsr.pkgName}@${analysis.version} is INCOMPATIBLE with txiki.js. Re-run with --force to install anyway.`, 3);
  }
  const npmName = npmCompatName(jsr.pkgName);
  const tarball = await fetchJsrTarball(npmName, analysis.version);
  const dir = path.join(paths.nm, ...jsr.pkgName.split("/"));
  await mkdirp(paths.nm);
  await removeAll(dir);
  await mkdirp(dir);
  await extractToDisk(tarball.entries, dir, { stripPrefix: "package/" });
  if (!pkg.dependencies) pkg.dependencies = {};
  pkg.dependencies[jsr.pkgName] = `jsr:^${analysis.version}`;
  await writeJson(paths.pkgPath, pkg);
  lock[jsr.pkgName] = { version: analysis.version, tarball: tarball.url, integrity: tarball.integrity };
  await writeLock(root, lock);
  return { analysis, added: [`${jsr.pkgName}@${analysis.version} (jsr)`], skipped: [], paths };
}
