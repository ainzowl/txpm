// src/esmsh.js - esm.sh support (esm:<pkg>[@version] or https://esm.sh/...).
//
// Fetches the ESM bundle (following redirects to the pinned version), runs the
// same static compatibility scan (esm.sh output is NOT guaranteed compatible),
// and caches the result.

import { path, mkdirp, removeAll, writeJson } from "./util.js";
import { TxpmError } from "./registry.js";
import { getCachedCheck, putCachedCheck, isPinnedVersion } from "./cache.js";
import { scanEntriesMap, formatReport, VERDICTS } from "./checker.js";
import { readProject, writeLock } from "./installer.js";

const ESM_BASE = "https://esm.sh";
const UA = "txpm/0.1.0 (txiki.js)";

// parseEsmSpec("esm:nanoid@5" | "https://esm.sh/nanoid@5") -> { pkgName, range, url }
export function parseEsmSpec(spec) {
  const raw = String(spec || "").trim();
  let rest;
  if (raw.startsWith("esm:")) rest = raw.slice(4);
  else if (/^https?:\/\/esm\.sh\//i.test(raw)) rest = raw.replace(/^https?:\/\/esm\.sh\//i, "");
  else throw new TxpmError("not an esm: spec: " + spec);
  // strip query string / leading slash
  rest = rest.replace(/^\/+/, "").split(/[?#]/)[0];
  if (!rest) throw new TxpmError("empty esm.sh spec");
  // @scope/name@version or name@version
  let pkgName;
  let range = "latest";
  if (rest.startsWith("@")) {
    const m = /^(@[^/]+\/[^@]+?)(?:@(.+))?$/.exec(rest);
    if (!m) throw new TxpmError(`invalid esm spec "${spec}"`);
    pkgName = m[1];
    range = m[2] || "latest";
  } else {
    const at = rest.indexOf("@");
    if (at > 0) {
      pkgName = rest.slice(0, at);
      range = rest.slice(at + 1) || "latest";
    } else {
      pkgName = rest;
    }
  }
  const target = range && range !== "latest" ? `${pkgName}@${range}` : pkgName;
  return { pkgName, range, url: `${ESM_BASE}/${target}` };
}

export function isEsmSpec(spec) {
  return typeof spec === "string" && (spec.startsWith("esm:") || /^https?:\/\/esm\.sh\//i.test(spec));
}

// analyzeEsmPackage(spec) -> analysis result (source: "esm.sh")
export async function analyzeEsmPackage(spec) {
  const esm = parseEsmSpec(spec);
  const cacheKey = "esm:" + esm.pkgName;
  const cached = await getCachedCheck(cacheKey, esm.range);
  if (cached && !cached.stale) {
    return esmResultFromCache(cached, esm);
  }

  let res;
  try {
    res = await fetch(esm.url, { headers: { accept: "application/javascript", "user-agent": UA } });
  } catch (e) {
    throw new TxpmError(`network error fetching ${esm.url}: ${(e && e.message) || e}`);
  }
  if (!res.ok) throw new TxpmError(`esm.sh error ${res.status} for ${esm.url}`);
  const finalUrl = res.url || esm.url;
  const text = await res.text();

  // Determine the resolved version from the final URL (esm.sh pins it like
  // /nanoid@5.0.7), the bundle header comment, or an X-ESM metadata header.
  let version = isPinnedVersion(esm.range) ? esm.range : null;
  const verRe = /(\d+\.\d+\.\d+(?:[-+][\w.-]+)?)/;
  if (!version) {
    const mVer = verRe.exec(finalUrl.replace(/^https?:\/\/[^/]+/, ""));
    if (mVer) version = mVer[1];
  }
  if (!version) {
    const head = text.slice(0, 400);
    const m2 = /(?:esm\.sh[^\n]*?|@)(\d+\.\d+\.\d+(?:[-+][\w.-]+)?)/.exec(head);
    if (m2) version = m2[1];
  }
  if (!version) {
    const headerVer = res.headers.get("x-esm-version") || res.headers.get("etag");
    if (headerVer && verRe.test(headerVer)) version = verRe.exec(headerVer)[0];
  }
  if (!version) version = "latest";

  // Build a synthetic single-file map: node_modules/<pkg>/index.js + package.json
  const pkg = {
    name: esm.pkgName,
    version,
    type: "module",
    main: "index.js",
    module: "index.js",
  };
  const map = new Map();
  const pkgJsonBytes = new TextEncoder().encode(JSON.stringify(pkg, null, 2) + "\n");
  map.set("package.json", { name: "package.json", type: "file", data: pkgJsonBytes, size: pkgJsonBytes.length, mode: 0o644 });
  const jsBytes = new TextEncoder().encode(text);
  map.set("index.js", { name: "index.js", type: "file", data: jsBytes, size: jsBytes.length, mode: 0o644 });

  const tarball = { url: finalUrl, size: jsBytes.length, integrity: null };
  const result = await scanEntriesMap({ map, pkg, name: esm.pkgName, version, meta: null, tarball, source: "esm.sh", range: null });
  result.source = "esm.sh";
  result.spec = "esm:" + esm.pkgName;
  result.bundleUrl = finalUrl;
  result.bundleBytes = jsBytes;
  await putCachedCheck(cacheKey, esm.range, resultToCacheEsm(result));
  return result;
}

function resultToCacheEsm(r) {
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
    source: "esm.sh",
  };
}

function esmResultFromCache(c, esm) {
  return {
    name: c.name || esm.pkgName,
    version: c.version || "?",
    url: null,
    size: 0,
    integrity: null,
    meta: null,
    tarball: null,
    pkg: { name: c.name || esm.pkgName, version: c.version },
    pkgType: c.pkgType || "module",
    esmSupported: c.esm !== false,
    scannedFiles: c.filesScanned || 0,
    shimImports: new Map(Object.entries(c.nodeBuiltins || {})),
    hardImports: new Map(Object.entries(c.hardBuiltins || {})),
    globals: new Map(Object.entries(c.nodeGlobals || {})),
    cjs: !!c.cjs,
    nativeReasons: c.nativeReasons || [],
    verdict: c.verdict,
    source: "esm.sh",
    spec: "esm:" + esm.pkgName,
    fromCache: true,
    cached: true,
  };
}

// installEsmPackage(root, spec, { force, log }) -> { analysis, added, ... }
// Saves the fetched ESM bundle into node_modules/<pkg>/index.js with a minimal
// generated package.json ("type":"module", "main":"index.js").
export async function installEsmPackage(root, spec, { force = false, log = () => {} } = {}) {
  const esm = parseEsmSpec(spec);
  const { pkg, lock, paths } = await readProject(root);

  const analysis = await analyzeEsmPackage(spec);
  log(formatReport(analysis));

  if (analysis.verdict === VERDICTS.INCOMPATIBLE && !force) {
    throw new TxpmError(`${esm.pkgName}@${analysis.version} is INCOMPATIBLE with txiki.js. Re-run with --force to install anyway.`, 3);
  }

  // Re-fetch the bundle body for installation when it came from cache.
  let jsBytes = analysis.bundleBytes;
  if (!jsBytes) {
    const res = await fetch(analysis.bundleUrl || esm.url, { headers: { accept: "application/javascript", "user-agent": UA } });
    if (!res.ok) throw new TxpmError(`esm.sh error ${res.status} for ${esm.url}`);
    jsBytes = new TextEncoder().encode(await res.text());
  }

  const dir = path.join(paths.nm, ...esm.pkgName.split("/"));
  await mkdirp(paths.nm);
  await removeAll(dir);
  await mkdirp(dir);
  await writeJson(path.join(dir, "package.json"), {
    name: esm.pkgName,
    version: analysis.version === "latest" ? "0.0.0" : analysis.version,
    type: "module",
    main: "index.js",
  });
  await tjs.writeFile(path.join(dir, "index.js"), jsBytes);

  if (!pkg.dependencies) pkg.dependencies = {};
  pkg.dependencies[esm.pkgName] = `esm:${esm.pkgName}${esm.range && esm.range !== "latest" ? "@" + esm.range : ""}`;
  await writeJson(paths.pkgPath, pkg);
  lock[esm.pkgName] = { version: analysis.version, tarball: analysis.bundleUrl || esm.url, integrity: null };
  await writeLock(root, lock);
  return { analysis, added: [`${esm.pkgName}@${analysis.version} (esm.sh)`], skipped: [], paths };
}
