var __defProp = Object.defineProperty;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __esm = (fn, res, err2) => function __init() {
  if (err2) throw err2[0];
  try {
    return fn && (res = (0, fn[__getOwnPropNames(fn)[0]])(fn = 0)), res;
  } catch (e) {
    throw err2 = [e], e;
  }
};
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};

// src/util.js
import path from "tjs:path";
async function statOrNull(p) {
  try {
    return await tjs.stat(p);
  } catch {
    return null;
  }
}
async function exists(p) {
  return await statOrNull(p) !== null;
}
async function mkdirp(p) {
  await tjs.makeDir(p, { recursive: true });
}
async function readText(p) {
  return new TextDecoder().decode(await tjs.readFile(p));
}
async function writeText(p, text) {
  await tjs.writeFile(p, text);
}
async function writeJson(p, value) {
  await writeText(p, JSON.stringify(value, null, 2) + "\n");
}
async function readJson(p) {
  return JSON.parse(await readText(p));
}
async function removeAll(p) {
  try {
    await tjs.remove(p, { recursive: true });
  } catch (e) {
    if (!/ENOENT/.test(String(e && e.message))) throw e;
  }
}
async function readDirEntries(dir) {
  const out2 = [];
  const iter = await tjs.readDir(dir);
  for await (const e of iter) {
    out2.push({ name: e.name, isFile: !!e.isFile, isDirectory: !!e.isDirectory });
  }
  return out2;
}
function errorMessage(e) {
  return e && e.message ? e.message : String(e);
}
function bytesToBase64(bytes) {
  let binary = "";
  const chunk = 32768;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}
async function sriHash(algorithm, bytes) {
  const subtleName = SUBTLE_ALGOS[algorithm];
  if (!subtleName) throw new Error("unsupported hash algorithm: " + algorithm);
  const digest = new Uint8Array(await crypto.subtle.digest(subtleName, bytes));
  return algorithm + "-" + bytesToBase64(digest);
}
function colorEnabled() {
  if (colorCache !== null) return colorCache;
  const env = tjs.env;
  if (env.NO_COLOR !== void 0 && env.NO_COLOR !== "") colorCache = false;
  else if (env.FORCE_COLOR !== void 0 && env.FORCE_COLOR !== "" && env.FORCE_COLOR !== "0") colorCache = true;
  else {
    try {
      colorCache = !!tjs.stdout.isTerminal;
    } catch {
      colorCache = false;
    }
  }
  return colorCache;
}
function paint(code, text) {
  return colorEnabled() ? "\x1B[" + code + "m" + text + "\x1B[0m" : String(text);
}
var VERSION, IS_WINDOWS, EXE_EXT, SUBTLE_ALGOS, colorCache, green, yellow, red, bold, dim;
var init_util = __esm({
  "src/util.js"() {
    VERSION = "0.1.0";
    IS_WINDOWS = path.sep === "\\";
    EXE_EXT = IS_WINDOWS ? ".exe" : "";
    SUBTLE_ALGOS = { sha512: "SHA-512", sha384: "SHA-384", sha256: "SHA-256", sha1: "SHA-1" };
    colorCache = null;
    green = (t) => paint("32", t);
    yellow = (t) => paint("33", t);
    red = (t) => paint("31", t);
    bold = (t) => paint("1", t);
    dim = (t) => paint("2", t);
  }
});

// src/tar.js
function readString(buf, offset, length) {
  let end = offset;
  const max = offset + length;
  while (end < max && buf[end] !== 0) end++;
  return dec.decode(buf.subarray(offset, end));
}
function readOctal(buf, offset, length) {
  if (buf[offset] & 128) {
    let value = 0;
    for (let i = offset + 1; i < offset + length; i++) value = value * 256 + buf[i];
    return value;
  }
  const text = readString(buf, offset, length).trim();
  return text ? parseInt(text, 8) : 0;
}
function checksumOk(header) {
  let sum = 0;
  for (let i = 0; i < BLOCK; i++) sum += i >= 148 && i < 156 ? 32 : header[i];
  const expected = parseInt(readString(header, 148, 8).trim(), 8);
  return sum === expected;
}
function classify(flag) {
  switch (flag) {
    case "0":
    case "\0":
    case "7":
      return "file";
    case "5":
      return "dir";
    case "2":
      return "symlink";
    default:
      return "other";
  }
}
function parsePax(data) {
  const out2 = {};
  const text = dec.decode(data);
  let pos = 0;
  while (pos < text.length) {
    const space = text.indexOf(" ", pos);
    if (space === -1) break;
    const length = parseInt(text.slice(pos, space), 10);
    if (!length) break;
    const record = text.slice(space + 1, pos + length - 1);
    const eq = record.indexOf("=");
    if (eq !== -1) out2[record.slice(0, eq)] = record.slice(eq + 1);
    pos += length;
  }
  return out2;
}
function parseTar(bytes) {
  const entries = [];
  let offset = 0;
  let pendingName = null;
  let pendingPax = null;
  const nextBlock = () => offset + BLOCK <= bytes.length ? bytes.subarray(offset, offset + BLOCK) : null;
  const isZeroBlock = (block) => {
    for (let i = 0; i < BLOCK; i++) if (block[i] !== 0) return false;
    return true;
  };
  while (true) {
    const header = nextBlock();
    if (!header) break;
    offset += BLOCK;
    if (isZeroBlock(header)) break;
    if (!checksumOk(header)) break;
    const typeflag = String.fromCharCode(header[156] || 48);
    const size = readOctal(header, 124, 12);
    const dataBlocks = Math.ceil(size / BLOCK) * BLOCK;
    const data = bytes.subarray(offset, Math.min(offset + size, bytes.length));
    offset += dataBlocks;
    if (typeflag === "L") {
      pendingName = dec.decode(data).replace(/\0+$/, "");
      continue;
    }
    if (typeflag === "x") {
      pendingPax = parsePax(data);
      continue;
    }
    if (typeflag === "g") continue;
    let name = readString(header, 0, 100);
    const prefix = readString(header, 345, 155);
    if (prefix && header[257] === 117) name = prefix + "/" + name;
    if (pendingPax && pendingPax.path) name = pendingPax.path;
    if (pendingName) name = pendingName;
    const entrySize = pendingPax && pendingPax.size ? parseInt(pendingPax.size, 10) : size;
    pendingName = null;
    pendingPax = null;
    const type = classify(typeflag);
    if (type === "other") continue;
    entries.push({
      name: name.replace(/^\.\//, ""),
      type,
      mode: readOctal(header, 100, 8) & 4095,
      size: entrySize,
      data,
      linkname: readString(header, 157, 100)
    });
  }
  return entries;
}
function safeJoin(destDir, relPath) {
  const normalized = relPath.replace(/\\/g, "/").replace(/^\.\//, "").replace(/\/+$/, "");
  if (!normalized || normalized.startsWith("/") || /^[A-Za-z]:/.test(normalized)) return null;
  const parts = normalized.split("/");
  if (parts.some((p) => p === ".." || p === "" || p === ".")) return null;
  const dest = path.join(destDir, ...parts);
  return { rel: normalized, dest };
}
async function extractToDisk(entries, destDir, options = {}) {
  const stripPrefix = options.stripPrefix || "";
  await mkdirp(destDir);
  const files = [];
  const dirs = [];
  for (const entry of entries) {
    let name = entry.name;
    if (stripPrefix && name.startsWith(stripPrefix)) name = name.slice(stripPrefix.length);
    const joined = safeJoin(destDir, name);
    if (!joined) continue;
    if (entry.type === "dir") {
      await mkdirp(joined.dest);
      dirs.push(joined.rel);
    } else if (entry.type === "file") {
      await mkdirp(path.dirname(joined.dest));
      const existing = await tjs.lstat(joined.dest).catch(() => null);
      if (existing && existing.isDirectory) await tjs.remove(joined.dest, { recursive: true }).catch(() => {
      });
      else if (existing && existing.isSymbolicLink) await tjs.remove(joined.dest).catch(() => {
      });
      await tjs.writeFile(joined.dest, entry.data);
      if (entry.mode & 73) await tjs.chmod(joined.dest, entry.mode).catch(() => {
      });
      files.push(joined.rel);
    }
  }
  return { files, dirs };
}
function indexEntries(entries, prefix = "package/") {
  const map = /* @__PURE__ */ new Map();
  for (const e of entries) {
    if (!e.name.startsWith(prefix)) continue;
    const rel = e.name.slice(prefix.length).replace(/\/+$/, "");
    if (!rel) continue;
    map.set(rel, e);
  }
  return map;
}
var BLOCK, dec;
var init_tar = __esm({
  "src/tar.js"() {
    init_util();
    BLOCK = 512;
    dec = new TextDecoder();
  }
});

// src/cache.js
function setNoCache(v) {
  NO_CACHE = !!v;
}
function noCache() {
  return NO_CACHE;
}
function txpmHome() {
  return path.join(tjs.homeDir, ".txpm");
}
function checksDir() {
  return path.join(txpmHome(), "cache", "checks");
}
function metaDir() {
  return path.join(txpmHome(), "cache", "meta");
}
function storeDir() {
  return path.join(txpmHome(), "store");
}
function registryFile() {
  return path.join(txpmHome(), "registry.json");
}
function safeName(s) {
  return String(s).replace(/[\/\\:*?"<>|]/g, "_");
}
function isPinnedVersion(range) {
  return typeof range === "string" && /^\d+\.\d+\.\d+(?:[-+].*)?$/.test(range.trim());
}
function integrityKey(integrity) {
  return String(integrity).replace(/\//g, "_").replace(/\+/g, "-").replace(/=+$/, "");
}
function storePath(integrity) {
  return path.join(storeDir(), integrityKey(integrity) + ".tgz");
}
async function getStoredTarball(integrity) {
  if (NO_CACHE || !integrity) return null;
  const p = storePath(integrity);
  try {
    if (!await exists(p)) return null;
    return new Uint8Array(await tjs.readFile(p));
  } catch {
    return null;
  }
}
async function putStoredTarball(integrity, bytes) {
  if (NO_CACHE || !integrity) return null;
  try {
    const p = storePath(integrity);
    await mkdirp(storeDir());
    if (!await exists(p)) await tjs.writeFile(p, bytes);
    return p;
  } catch {
    return null;
  }
}
function checkCachePath(name, range) {
  return path.join(checksDir(), safeName(name + "@" + (range || "latest")) + ".json");
}
async function getCachedCheck(name, range) {
  if (NO_CACHE) return null;
  try {
    const p = checkCachePath(name, range);
    if (!await exists(p)) return null;
    const data = await readJson(p);
    if (!data || !data.verdict) return null;
    const pinned = isPinnedVersion(range) || isPinnedVersion(data.version);
    if (!pinned) {
      const age = Date.now() - (data.checkedAt || 0);
      if (age > checkTtlMs) return { ...data, stale: true };
    }
    return data;
  } catch {
    return null;
  }
}
async function putCachedCheck(name, range, data) {
  if (NO_CACHE) return null;
  try {
    const p = checkCachePath(name, range);
    await mkdirp(checksDir());
    await writeJson(p, data);
    return p;
  } catch {
    return null;
  }
}
function metaCachePath(name, version) {
  return path.join(metaDir(), safeName(name + "@" + version) + ".json");
}
async function getCachedMeta(name, version) {
  if (NO_CACHE) return null;
  try {
    const p = metaCachePath(name, version);
    if (!await exists(p)) return null;
    return await readJson(p);
  } catch {
    return null;
  }
}
async function putCachedMeta(name, version, meta) {
  if (NO_CACHE || !meta) return null;
  try {
    const p = metaCachePath(name, version);
    await mkdirp(metaDir());
    await writeJson(p, meta);
    return p;
  } catch {
    return null;
  }
}
function emptyRegistry() {
  return { projects: [], packages: {} };
}
async function readRegistryRaw() {
  try {
    const p = registryFile();
    if (!await exists(p)) return emptyRegistry();
    const r = await readJson(p);
    return {
      projects: Array.isArray(r.projects) ? r.projects : [],
      packages: r.packages && typeof r.packages === "object" ? r.packages : {}
    };
  } catch {
    return emptyRegistry();
  }
}
async function pruneRegistry() {
  if (NO_CACHE) return { removedProjects: 0, removedPackages: 0 };
  const reg = await readRegistryRaw();
  const projects = [];
  let removedProjects = 0;
  for (const p of reg.projects) {
    if (await exists(p)) projects.push(p);
    else removedProjects++;
  }
  const packages = {};
  let removedPackages = 0;
  for (const [key, entry] of Object.entries(reg.packages)) {
    let pathOk = false;
    try {
      pathOk = !!(entry && entry.path && await exists(path.join(entry.path, "package.json")));
    } catch {
      pathOk = false;
    }
    let storeOk = false;
    try {
      storeOk = !!(entry && entry.store && await exists(entry.store));
    } catch {
      storeOk = false;
    }
    if (pathOk || storeOk) packages[key] = entry;
    else removedPackages++;
  }
  const cleaned = { projects, packages };
  try {
    await mkdirp(txpmHome());
    await writeJson(registryFile(), cleaned);
  } catch {
  }
  return { removedProjects, removedPackages };
}
async function saveRegistry(reg) {
  if (NO_CACHE) return;
  try {
    await mkdirp(txpmHome());
    await writeJson(registryFile(), { projects: [...new Set(reg.projects)], packages: reg.packages || {} });
  } catch {
  }
}
async function registerInstall(projectRoot, name, version, dir, integrity, storeFile) {
  if (NO_CACHE) return;
  const reg = await readRegistryRaw();
  if (projectRoot && !reg.projects.includes(projectRoot)) reg.projects.push(projectRoot);
  const key = `${name}@${version}`;
  reg.packages[key] = {
    path: dir,
    integrity: integrity || null,
    store: storeFile || (integrity ? storePath(integrity) : null)
  };
  await saveRegistry(reg);
}
async function findInRegistry(name, version) {
  if (NO_CACHE || !name || !version) return null;
  const reg = await readRegistryRaw();
  const entry = reg.packages[`${name}@${version}`];
  if (!entry) return null;
  let pathOk = false;
  if (entry.path) {
    try {
      const pj = await readJson(path.join(entry.path, "package.json"));
      pathOk = pj && pj.version === version;
    } catch {
      pathOk = false;
    }
  }
  let storeOk = false;
  try {
    storeOk = !!(entry.store && await exists(entry.store));
  } catch {
    storeOk = false;
  }
  if (!pathOk && !storeOk) return null;
  return { ...entry, pathOk, storeOk, version };
}
async function findCompatibleInRegistry(name, matcher) {
  if (NO_CACHE || !name) return null;
  const reg = await readRegistryRaw();
  for (const key of Object.keys(reg.packages)) {
    const at = key.lastIndexOf("@");
    if (at <= 0) continue;
    if (key.slice(0, at) !== name) continue;
    const version = key.slice(at + 1);
    if (matcher && !matcher(version)) continue;
    const entry = await findInRegistry(name, version);
    if (entry) return entry;
  }
  return null;
}
async function dirStats(dir) {
  let files = 0;
  let bytes = 0;
  const walk = async (d) => {
    let entries;
    try {
      entries = await readDirEntriesSafe(d);
    } catch {
      return;
    }
    for (const e of entries) {
      if (e.isDirectory) await walk(path.join(d, e.name));
      else if (e.isFile) {
        files++;
        try {
          const st = await tjs.stat(path.join(d, e.name));
          bytes += st.size || 0;
        } catch {
        }
      }
    }
  };
  await walk(dir);
  return { files, bytes };
}
async function readDirEntriesSafe(dir) {
  const iter = await tjs.readDir(dir);
  const out2 = [];
  for await (const e of iter) out2.push({ name: e.name, isDirectory: !!e.isDirectory, isFile: !!e.isFile });
  return out2;
}
async function cacheStats() {
  const checks = await dirStats(checksDir());
  const meta = await dirStats(metaDir());
  const store = await dirStats(storeDir());
  await pruneRegistry();
  const reg = await readRegistryRaw();
  let registryBytes = 0;
  try {
    const st = await tjs.stat(registryFile());
    registryBytes = st.size || 0;
  } catch {
    registryBytes = 0;
  }
  return {
    checks,
    meta,
    store,
    registry: {
      projects: reg.projects.length,
      packages: Object.keys(reg.packages).length,
      bytes: registryBytes,
      projectPaths: reg.projects
    },
    totalBytes: checks.bytes + meta.bytes + store.bytes + registryBytes
  };
}
async function cacheClean() {
  await removeAll(checksDir());
  await removeAll(metaDir());
  await removeAll(storeDir());
  const pruned = await pruneRegistry();
  return pruned;
}
function formatBytes(n) {
  if (n < 1024) return n + " B";
  if (n < 1024 * 1024) return (n / 1024).toFixed(1) + " KB";
  return (n / (1024 * 1024)).toFixed(2) + " MB";
}
var NO_CACHE, checkTtlMs;
var init_cache = __esm({
  "src/cache.js"() {
    init_util();
    NO_CACHE = false;
    checkTtlMs = 24 * 60 * 60 * 1e3;
  }
});

// src/registry.js
function registryUrl() {
  const env = tjs.env;
  const url = (env.TXPM_REGISTRY || env.npm_config_registry || DEFAULT_REGISTRY).replace(/\/+$/, "");
  return url;
}
function tarballUrl(meta) {
  const custom = (tjs.env.TXPM_REGISTRY || "").replace(/\/+$/, "");
  if (custom && meta.dist && meta.dist.tarball) {
    return meta.dist.tarball.replace(/^https?:\/\/registry\.npmjs\.org/, custom);
  }
  return meta.dist && meta.dist.tarball;
}
function parseSpec(spec) {
  const raw = String(spec || "").trim();
  if (!raw) throw new TxpmError("empty package spec");
  let name = raw;
  let range = null;
  const at = raw.startsWith("@") ? raw.indexOf("@", 1) : raw.indexOf("@");
  if (at > 0) {
    name = raw.slice(0, at);
    range = raw.slice(at + 1) || null;
  }
  if (!/^(@[a-z0-9._~-]+\/)?[a-z0-9._~-]+$/i.test(name)) throw new TxpmError("invalid package name: " + raw);
  return { name, range };
}
async function fetchJson(url) {
  let res;
  try {
    res = await fetch(url, { headers: { accept: "application/json", "user-agent": USER_AGENT } });
  } catch (e) {
    throw new TxpmError("network error fetching " + url + ": " + (e && e.message ? e.message : e));
  }
  if (res.status === 404) throw new TxpmError("package not found: " + url, 404);
  if (!res.ok) throw new TxpmError("registry error " + res.status + " for " + url);
  const text = await res.text();
  try {
    return JSON.parse(text);
  } catch {
    throw new TxpmError("invalid JSON from " + url);
  }
}
async function fetchMetadata(name, version = "latest") {
  const key = name + "@" + version;
  if (metaCache.has(key)) return metaCache.get(key);
  if (version && version !== "latest") {
    const cached = await getCachedMeta(name, version);
    if (cached) {
      metaCache.set(key, cached);
      return cached;
    }
  }
  const url = registryUrl() + "/" + name + "/" + encodeURIComponent(version);
  const meta = await fetchJson(url);
  if (!meta || typeof meta !== "object" || !meta.version) throw new TxpmError("no version metadata for " + key);
  metaCache.set(key, meta);
  if (meta.version !== "latest") await putCachedMeta(name, meta.version, meta);
  return meta;
}
async function fetchPackument(name) {
  if (packumentCache.has(name)) return packumentCache.get(name);
  const url = registryUrl() + "/" + name.replace("/", "%2f");
  let res;
  try {
    res = await fetch(url, {
      headers: { accept: "application/vnd.npm.install-v1+json; q=1.0, application/json; q=0.8", "user-agent": USER_AGENT }
    });
  } catch (e) {
    throw new TxpmError("network error fetching " + url + ": " + (e && e.message ? e.message : e));
  }
  if (!res.ok) throw new TxpmError("registry error " + res.status + " for " + url);
  const doc = JSON.parse(await res.text());
  packumentCache.set(name, doc);
  return doc;
}
function parseSemver(version) {
  const m = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(String(version).trim());
  if (!m) return null;
  return { major: +m[1], minor: +m[2], patch: +m[3], pre: m[4] ? m[4].split(".") : [] };
}
function compareSemver(a, b) {
  const x = typeof a === "string" ? parseSemver(a) : a;
  const y = typeof b === "string" ? parseSemver(b) : b;
  if (!x || !y) return 0;
  for (const k of ["major", "minor", "patch"]) {
    if (x[k] !== y[k]) return x[k] < y[k] ? -1 : 1;
  }
  const xp = x.pre;
  const yp = y.pre;
  if (!xp.length && !yp.length) return 0;
  if (!xp.length) return 1;
  if (!yp.length) return -1;
  for (let i = 0; i < Math.max(xp.length, yp.length); i++) {
    const p = xp[i];
    const q = yp[i];
    if (p === void 0) return -1;
    if (q === void 0) return 1;
    const pn = /^\d+$/.test(p);
    const qn = /^\d+$/.test(q);
    if (pn && qn) {
      if (+p !== +q) return +p < +q ? -1 : 1;
    } else if (pn !== qn) {
      return pn ? -1 : 1;
    } else if (p !== q) {
      return p < q ? -1 : 1;
    }
  }
  return 0;
}
function comparator(part) {
  part = part.trim();
  if (part === "" || part === "*" || part === "x" || part === "X" || part === "latest") return () => true;
  const m = /^(\^|~>?|>=|<=|>|<|=)?\s*v?(\d+|x|X|\*)(?:\.(\d+|x|X|\*))?(?:\.(\d+|x|X|\*))?(?:-([0-9A-Za-z.-]+))?$/.exec(part);
  if (!m) return null;
  const op = m[1] || "=";
  const num = (s) => s === void 0 || s === "x" || s === "X" || s === "*" ? null : +s;
  const M = num(m[2]);
  const mi = num(m[3]);
  const pa = num(m[4]);
  if (M === null) return () => true;
  const base = { major: M, minor: mi ?? 0, patch: pa ?? 0, pre: m[5] ? m[5].split(".") : [] };
  const cmp = (v) => compareSemver(v, base);
  if (op === "^") {
    let upper;
    if (M > 0 || mi === null) upper = { major: M + 1, minor: 0, patch: 0, pre: [] };
    else if (mi > 0 || pa === null) upper = { major: 0, minor: mi + 1, patch: 0, pre: [] };
    else upper = { major: 0, minor: 0, patch: pa + 1, pre: [] };
    return (v) => cmp(v) >= 0 && compareSemver(v, upper) < 0;
  }
  if (op === "~" || op === "~>") {
    const upper = mi === null ? { major: M + 1, minor: 0, patch: 0, pre: [] } : { major: M, minor: mi + 1, patch: 0, pre: [] };
    return (v) => cmp(v) >= 0 && compareSemver(v, upper) < 0;
  }
  if (op === "=") {
    if (mi === null) return (v) => v.major === M;
    if (pa === null) return (v) => v.major === M && v.minor === mi;
    return (v) => compareSemver(v, base) === 0;
  }
  if (op === ">") return (v) => compareSemver(v, base) > 0;
  if (op === ">=") return (v) => compareSemver(v, base) >= 0;
  if (op === "<") return (v) => compareSemver(v, base) < 0;
  if (op === "<=") return (v) => compareSemver(v, base) <= 0;
  return null;
}
function makeRangeMatcher(range) {
  const text = String(range === null || range === void 0 ? "" : range).trim();
  if (!text || text === "*" || text === "latest") return () => true;
  const orParts = text.split("||");
  const sets = [];
  for (const part of orParts) {
    const hyphen = /^\s*(\S+)\s+-\s+(\S+)\s*$/.exec(part);
    if (hyphen) {
      const lo = comparator(">=" + hyphen[1]);
      const hi = comparator("<=" + hyphen[2]);
      if (lo && hi) sets.push((v) => lo(v) && hi(v));
      continue;
    }
    const tokens = part.trim().replace(/(>=|<=|>|<|=|\^|~>?)\s+/g, "$1").split(/\s+/).filter(Boolean);
    const fns = [];
    let ok = true;
    for (const t of tokens) {
      const fn = comparator(t);
      if (!fn) {
        ok = false;
        break;
      }
      fns.push(fn);
    }
    if (ok && fns.length) sets.push((v) => fns.every((f) => f(v)));
  }
  if (!sets.length) return null;
  return (version) => {
    const v = parseSemver(version);
    if (!v) return false;
    if (v.pre.length && !/-[0-9A-Za-z]/.test(text)) return false;
    return sets.some((f) => f(v));
  };
}
async function resolveVersion(name, range) {
  const r = (range || "latest").trim();
  if (/^(\d+|x|X|\*)$/.test(r) || /^v?\d+\.\d+\.\d+/.test(r)) {
    if (/^v?\d+\.\d+\.\d+(?:[-+].*)?$/.test(r)) {
      try {
        const meta = await fetchMetadata(name, r.replace(/^v/, ""));
        return meta.version;
      } catch {
      }
    }
  }
  const doc = await fetchPackument(name);
  const tags = doc["dist-tags"] || {};
  if (tags[r]) return tags[r];
  const versions = Object.keys(doc.versions || {});
  const match = makeRangeMatcher(r);
  if (!match) throw new TxpmError("unsupported version range for " + name + ": " + r);
  const candidates = versions.filter((v) => match(v));
  if (!candidates.length) throw new TxpmError("no version of " + name + " satisfies " + r);
  candidates.sort((a, b) => compareSemver(b, a));
  const stable = candidates.find((v) => parseSemver(v).pre.length === 0);
  return stable || candidates[0];
}
async function fetchTarball(meta) {
  const url = tarballUrl(meta);
  if (!url) throw new TxpmError("no tarball URL for " + meta.name + "@" + meta.version);
  if (tgzCache.has(url)) return tgzCache.get(url);
  const expected = meta.dist && meta.dist.integrity ? String(meta.dist.integrity) : null;
  if (expected) {
    const storedBytes = await getStoredTarball(expected);
    if (storedBytes) {
      const result2 = await tarballFromCompressed(storedBytes, meta, url, expected);
      if (result2) {
        tgzCache.set(url, result2);
        return result2;
      }
    }
  }
  let res;
  try {
    res = await fetch(url, { headers: { "user-agent": USER_AGENT } });
  } catch (e) {
    throw new TxpmError("network error fetching tarball " + url + ": " + (e && e.message ? e.message : e));
  }
  if (!res.ok) throw new TxpmError("failed to download tarball " + url + " (HTTP " + res.status + ")");
  if (!res.body) throw new TxpmError("empty response body for " + url);
  const [hashBranch, gunzipBranch] = res.body.tee();
  const compressed = new Uint8Array(await new Response(hashBranch).arrayBuffer());
  const algo = expected && /^([a-z0-9]+)-/.test(expected) ? /^([a-z0-9]+)-/.exec(expected)[1] : "sha512";
  const integrity = await sriHash(algo, compressed);
  if (expected && expected !== integrity) {
    throw new TxpmError("integrity mismatch for " + meta.name + "@" + meta.version + ": expected " + expected + ", got " + integrity);
  }
  await putStoredTarball(integrity, compressed);
  const decompressed = gunzipBranch.pipeThrough(new DecompressionStream("gzip"));
  const bytes = new Uint8Array(await new Response(decompressed).arrayBuffer());
  const entries = parseTar(bytes);
  if (!entries.length) throw new TxpmError("empty or invalid tarball: " + url);
  const result = { url, entries, integrity, size: compressed.length, version: meta.version, name: meta.name };
  tgzCache.set(url, result);
  return result;
}
async function tarballFromCompressed(compressed, meta, url, expected) {
  try {
    const decompressed = new Blob([compressed]).stream().pipeThrough(new DecompressionStream("gzip"));
    const bytes = new Uint8Array(await new Response(decompressed).arrayBuffer());
    const entries = parseTar(bytes);
    if (!entries.length) return null;
    return { url, entries, integrity: expected, size: compressed.length, version: meta.version, name: meta.name, fromStore: true };
  } catch {
    return null;
  }
}
var DEFAULT_REGISTRY, USER_AGENT, metaCache, packumentCache, tgzCache, TxpmError;
var init_registry = __esm({
  "src/registry.js"() {
    init_tar();
    init_util();
    init_cache();
    DEFAULT_REGISTRY = "https://registry.npmjs.org";
    USER_AGENT = "txpm/0.1.0 (txiki.js)";
    metaCache = /* @__PURE__ */ new Map();
    packumentCache = /* @__PURE__ */ new Map();
    tgzCache = /* @__PURE__ */ new Map();
    TxpmError = class extends Error {
      constructor(message, code = 1) {
        super(message);
        this.name = "TxpmError";
        this.code = code;
      }
    };
  }
});

// src/lexer.js
function lexJs(src) {
  const n = src.length;
  const keep = [];
  const bare = [];
  let i = 0;
  let lastTok = "";
  const stack = [];
  const emitBoth = (s) => {
    keep.push(s);
    bare.push(s);
  };
  const emitKeepOnly = (s) => {
    keep.push(s);
    bare.push(s.replace(/[^\n]/g, " "));
  };
  const inTemplateText = () => stack.length > 0 && stack[stack.length - 1].kind === "template";
  while (i < n) {
    const c = src[i];
    if (inTemplateText()) {
      if (c === "\\") {
        emitKeepOnly(src.substr(i, 2));
        i += 2;
        continue;
      }
      if (c === "`") {
        keep.push("`");
        bare.push(" ");
        stack.pop();
        lastTok = ")";
        i++;
        continue;
      }
      if (c === "$" && src[i + 1] === "{") {
        keep.push("${");
        bare.push("  ");
        stack.push({ kind: "expr", depth: 0 });
        lastTok = "(";
        i += 2;
        continue;
      }
      emitKeepOnly(c);
      i++;
      continue;
    }
    if (c === "/" && src[i + 1] === "/") {
      let j = i + 2;
      while (j < n && src[j] !== "\n") j++;
      emitKeepOnly(src.slice(i, j));
      i = j;
      continue;
    }
    if (c === "/" && src[i + 1] === "*") {
      let j = src.indexOf("*/", i + 2);
      j = j === -1 ? n : j + 2;
      emitKeepOnly(src.slice(i, j));
      i = j;
      continue;
    }
    if (c === '"' || c === "'") {
      let j = i + 1;
      while (j < n) {
        const d = src[j];
        if (d === "\\") {
          j += 2;
          continue;
        }
        if (d === c) {
          j++;
          break;
        }
        if (d === "\n") break;
        j++;
      }
      emitKeepOnly(src.slice(i, j));
      lastTok = ")";
      i = j;
      continue;
    }
    if (c === "`") {
      keep.push("`");
      bare.push(" ");
      stack.push({ kind: "template" });
      lastTok = ")";
      i++;
      continue;
    }
    if (c === "/" && REGEX_PRECEDERS.has(lastTok)) {
      let j = i + 1;
      let inClass = false;
      while (j < n) {
        const d = src[j];
        if (d === "\\") {
          j += 2;
          continue;
        }
        if (d === "\n") break;
        if (inClass) {
          if (d === "]") inClass = false;
        } else if (d === "[") {
          inClass = true;
        } else if (d === "/") {
          j++;
          break;
        }
        j++;
      }
      while (j < n && isIdentPart(src.charCodeAt(j))) j++;
      emitKeepOnly(src.slice(i, j));
      lastTok = ")";
      i = j;
      continue;
    }
    const cc = src.charCodeAt(i);
    if (isIdentStart(cc)) {
      let j = i + 1;
      while (j < n && isIdentPart(src.charCodeAt(j))) j++;
      const word = src.slice(i, j);
      emitBoth(word);
      lastTok = word;
      i = j;
      continue;
    }
    if (isDigit(cc)) {
      let j = i + 1;
      while (j < n && (isIdentPart(src.charCodeAt(j)) || src[j] === ".")) j++;
      emitBoth(src.slice(i, j));
      lastTok = ")";
      i = j;
      continue;
    }
    if (c === "{") {
      const top = stack[stack.length - 1];
      if (top && top.kind === "expr") top.depth++;
      emitBoth(c);
      lastTok = "{";
      i++;
      continue;
    }
    if (c === "}") {
      const top = stack[stack.length - 1];
      if (top && top.kind === "expr" && top.depth === 0) {
        keep.push("}");
        bare.push(" ");
        stack.pop();
        stack.push({ kind: "template" });
        lastTok = ")";
        i++;
        continue;
      }
      if (top && top.kind === "expr") top.depth--;
      emitBoth(c);
      lastTok = "}";
      i++;
      continue;
    }
    if (c === " " || c === "	" || c === "\r" || c === "\n") {
      emitBoth(c);
      i++;
      continue;
    }
    const two = src.substr(i, 2);
    if (two === "=>" || two === "++" || two === "--") {
      emitBoth(two);
      lastTok = two === "=>" ? "=>" : ")";
      i += 2;
      continue;
    }
    emitBoth(c);
    lastTok = c === ")" || c === "]" ? ")" : c;
    i++;
  }
  return { keep: keep.join(""), bare: bare.join("") };
}
function extractImports(keep) {
  const out2 = [];
  const seen = /* @__PURE__ */ new Set();
  const add = (spec, kind) => {
    const key = kind + ":" + spec;
    if (seen.has(key)) return;
    seen.add(key);
    out2.push({ spec, kind });
  };
  const reFrom = /\b(?:import|export)\s+(?:type\s+)?(?:[\w$*{}\s,]+?\s+from\s+)(["'])([^"'\n]+)\1/g;
  let m;
  while (m = reFrom.exec(keep)) add(m[2], "static");
  const reSideEffect = /\bimport\s+(["'])([^"'\n]+)\1/g;
  while (m = reSideEffect.exec(keep)) {
    const before = keep.slice(Math.max(0, m.index - 6), m.index);
    if (/\b(?:from|as)\s*$/.test(before)) continue;
    add(m[2], "static");
  }
  const reDynamic = /\bimport\s*\(\s*(["'])([^"'\n]+)\1\s*\)/g;
  while (m = reDynamic.exec(keep)) add(m[2], "dynamic");
  const reRequire = /\brequire\s*\(\s*(["'])([^"'\n]+)\1\s*\)/g;
  while (m = reRequire.exec(keep)) {
    const before = keep[m.index - 1] || "";
    if (before === "." || before === "$" || /[\w$]/.test(before)) continue;
    const word = keep.slice(Math.max(0, m.index - 8), m.index);
    if (/function\s*$/.test(word)) continue;
    add(m[2], "require");
  }
  return out2;
}
function countIdentifier(bare, name) {
  const esc = name.replace(/\$/g, "\\$");
  const decl = new RegExp(
    "(?:\\b(?:const|let|var|function|class)\\s+" + esc + "(?![\\w$])|\\b" + esc + "\\s*=>|\\bfunction\\s+[\\w$]*\\s*\\([^)]*\\b" + esc + "\\b|\\bimport\\s+" + esc + "\\b|\\bimport\\s*\\{[^}]*\\b" + esc + "\\b[^}]*\\})",
    "m"
  );
  if (decl.test(bare)) return 0;
  let text = bare.replace(new RegExp("(\\bas\\s+)" + esc + "\\b", "g"), "$1_").replace(new RegExp("\\b" + esc + "\\s+as\\b", "g"), "_ as");
  text = text.replace(new RegExp("(^|\\n)[ \\t]*(?:(?:async|static|get|set)\\s+)*" + esc + "\\s*\\([^()]*\\)\\s*\\{", "g"), "$1_").replace(new RegExp("([{,]\\s*(?:async\\s+)?)" + esc + "\\s*\\([^()]*\\)\\s*\\{", "g"), "$1_");
  let count = 0;
  const re = new RegExp("(^|[^\\w$.])" + esc + "(?![\\w$])", "g");
  let m;
  while (m = re.exec(text)) {
    count++;
    if (m[0].length === 1) re.lastIndex = m.index + 1;
  }
  return count;
}
var REGEX_PRECEDERS, isIdentStart, isIdentPart, isDigit;
var init_lexer = __esm({
  "src/lexer.js"() {
    REGEX_PRECEDERS = /* @__PURE__ */ new Set([
      "",
      "(",
      ",",
      "=",
      ":",
      "[",
      "!",
      "&",
      "|",
      "?",
      "{",
      "}",
      ";",
      "+",
      "-",
      "*",
      "%",
      "^",
      "~",
      "<",
      ">",
      "return",
      "typeof",
      "instanceof",
      "in",
      "of",
      "new",
      "delete",
      "void",
      "throw",
      "case",
      "do",
      "else",
      "yield",
      "await"
    ]);
    isIdentStart = (c) => c >= 65 && c <= 90 || c >= 97 && c <= 122 || c === 95 || c === 36;
    isIdentPart = (c) => isIdentStart(c) || c >= 48 && c <= 57 || c === 95 || c === 36;
    isDigit = (c) => c >= 48 && c <= 57;
  }
});

// src/checker.js
async function readEntriesMap(entries) {
  const map = indexEntries(entries, "package/");
  if (map.size) return map;
  const out2 = /* @__PURE__ */ new Map();
  for (const e of entries) {
    const name = e.name.replace(/^\.\//, "").replace(/\/+$/, "");
    if (name) out2.set(name, e);
  }
  return out2;
}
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
  const norm = (p) => typeof p === "string" ? p.replace(/^\.\//, "").replace(/^\/+/, "") : null;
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
function nativeSignals(pkg, map) {
  const signals = [];
  if (pkg.gypfile === true) signals.push("gypfile: true in package.json");
  for (const name of map.keys()) {
    if (/(^|\/)binding\.gyp$/.test(name)) signals.push("ships " + name);
    if (/\.(cc|cpp|cxx)$/i.test(name) && !signals.some((s) => /C\/C\+\+/i.test(s))) {
      signals.push("ships native C/C++ sources");
    }
  }
  const allDeps = { ...pkg.dependencies || {}, ...pkg.devDependencies || {}, ...pkg.optionalDependencies || {} };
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
function isTypesOnlyPackage(name) {
  return typeof name === "string" && (name.startsWith("@types/") || name === "types" || name.endsWith("-types"));
}
function typesOnlyResult(name, version) {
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
    shimImports: /* @__PURE__ */ new Map(),
    hardImports: /* @__PURE__ */ new Map(),
    globals: /* @__PURE__ */ new Map(),
    cjs: false,
    nativeReasons: [],
    verdict: VERDICTS.NATIVE,
    typesOnly: true
  };
}
function computeVerdict({ nativeReasons, hardImports, shimImports, globals, cjs, esmSupported }) {
  if (nativeReasons.length || hardImports.size) return VERDICTS.INCOMPATIBLE;
  if (shimImports.size || globals.size || cjs || !esmSupported) return VERDICTS.NEEDS_SHIM;
  return VERDICTS.NATIVE;
}
async function analyzeInstalledDir(dir, name, version) {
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
  const shimImports = /* @__PURE__ */ new Map();
  const hardImports = /* @__PURE__ */ new Map();
  const globals = /* @__PURE__ */ new Map();
  const scanned = /* @__PURE__ */ new Set();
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
  const signals = [];
  if (pkg.gypfile === true) signals.push("gypfile: true in package.json");
  try {
    const st = await tjs.stat(path.join(dir, "binding.gyp"));
    if (st && st.isFile) signals.push("ships binding.gyp");
  } catch {
  }
  const allDeps = { ...pkg.dependencies || {}, ...pkg.devDependencies || {}, ...pkg.optionalDependencies || {} };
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
    installed: true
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
    checkedAt: Date.now()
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
    fromCache: true
  };
}
async function scanEntriesMap({ map, pkg, name, version, meta = null, tarball = null, source = "npm", range = null }) {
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
  const shimImports = /* @__PURE__ */ new Map();
  const hardImports = /* @__PURE__ */ new Map();
  const globals = /* @__PURE__ */ new Map();
  const scanned = /* @__PURE__ */ new Set();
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
    source
  };
  if (range !== null) await putCachedCheck(name, range, resultToCache(result));
  return result;
}
async function analyzePackage(name, range) {
  if (isTypesOnlyPackage(name)) return typesOnlyResult(name);
  const cached = await getCachedCheck(name, range);
  if (cached && !cached.stale) {
    const res = cacheToResult(cached, name, range);
    res.cached = true;
    return res;
  }
  const localDir = path.join(tjs.cwd, "node_modules", ...String(name).split("/"));
  try {
    const lpkg = JSON.parse(await utilReadText(path.join(localDir, "package.json")));
    if (lpkg && lpkg.version) {
      const matcher = makeRangeMatcher(range || "latest");
      const matches = !range || range === "latest" || isTypesOnlyPackage(name) || !matcher || matcher(lpkg.version) || isPinnedVersion(range) && lpkg.version === range;
      if (matches) {
        const installed = await analyzeInstalledDir(localDir, name, lpkg.version);
        if (installed) {
          installed.local = true;
          return installed;
        }
      }
    }
  } catch {
  }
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
  }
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
function verdictLine(verdict) {
  if (verdict === VERDICTS.NATIVE) return green(bold("NATIVE")) + dim(" \u2014 pure ESM, Web Standards only");
  if (verdict === VERDICTS.NEEDS_SHIM) return yellow(bold("NEEDS_SHIM")) + dim(" \u2014 CJS / Node APIs map-able to tjs:* and Web APIs");
  return red(bold("INCOMPATIBLE")) + dim(" \u2014 native C++ addon or hard Node-only APIs");
}
function formatReport(r) {
  if (r.typesOnly) {
    return bold(`${r.name}`) + dim("  types-only") + `
  ${dim("verdict")}  : ` + verdictLine(r.verdict) + dim(" (types only \u2014 skipped)");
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
    for (const reason of r.nativeReasons) lines.push(`             ${red("\u2717")} ${reason}`);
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
var VERDICTS, SHIMMABLE_BUILTINS, HARD_BUILTINS, NODE_GLOBALS, NATIVE_TOOLS, PLATFORM_DEP_RE, NATIVE_SCRIPT_RE;
var init_checker = __esm({
  "src/checker.js"() {
    init_util();
    init_tar();
    init_lexer();
    init_registry();
    init_cache();
    VERDICTS = {
      NATIVE: "NATIVE",
      NEEDS_SHIM: "NEEDS_SHIM",
      INCOMPATIBLE: "INCOMPATIBLE"
    };
    SHIMMABLE_BUILTINS = /* @__PURE__ */ new Set([
      "assert",
      "buffer",
      "child_process",
      "console",
      "constants",
      "crypto",
      "dgram",
      "dns",
      "events",
      "fs",
      "http",
      "http2",
      "https",
      "net",
      "os",
      "path",
      "process",
      "querystring",
      "readline",
      "stream",
      "string_decoder",
      "sys",
      "timers",
      "tls",
      "url",
      "util",
      "zlib"
    ]);
    HARD_BUILTINS = /* @__PURE__ */ new Set([
      "async_hooks",
      "cluster",
      "diagnostics_channel",
      "domain",
      "inspector",
      "module",
      "perf_hooks",
      "punycode",
      "repl",
      "sea",
      "sqlite",
      "test",
      "trace_events",
      "tty",
      "v8",
      "vm",
      "wasi",
      "worker_threads"
    ]);
    NODE_GLOBALS = [
      "process",
      "Buffer",
      "__dirname",
      "__filename",
      "require",
      "module",
      "exports",
      "global",
      "setImmediate"
    ];
    NATIVE_TOOLS = /* @__PURE__ */ new Set(["node-gyp", "node-pre-gyp", "@mapbox/node-pre-gyp", "cmake-js", "prebuild-install"]);
    PLATFORM_DEP_RE = /(?:^|[-_/])(win32|linux|linuxmusl|darwin|freebsd|android)[-_](x64|arm64|ia32|arm|ppc64|s390x|riscv64|wasm32)(?:$|[-_/])/i;
    NATIVE_SCRIPT_RE = /node-gyp|node-pre-gyp|cmake-js|prebuild-install|prebuildify|\brebuild\b/i;
  }
});

// src/alternatives.js
function normalizePkgName(name) {
  return String(name || "").toLowerCase().replace(/^npm:/, "");
}
function getAlternatives(name, extras = {}) {
  const key = normalizePkgName(name);
  const out2 = [];
  const seen = /* @__PURE__ */ new Set();
  const add = (alt, why) => {
    if (seen.has(alt)) return;
    seen.add(alt);
    out2.push({ name: alt, why });
  };
  const exact = BY_NAME.get(key);
  if (exact) {
    for (const a of exact.alternatives) add(a, exact.why);
  }
  const reasons = (extras.reasons || []).join(" ").toLowerCase();
  const hints = [];
  if (/binding\.gyp|\.node\b|node-gyp|native|cmake|prebuild|dlopen|c\/c\+\+/i.test(reasons) || /native addon/i.test(reasons)) {
    hints.push("native build detected \u2014 look for a pure-JS or WASM alternative");
  }
  if (/\bnet\b|\btls\b|\bdgram\b/.test((extras.hardImports || []).join(" ").toLowerCase())) {
    hints.push("txiki.js has limited Node socket parity (net/tls/dgram) \u2014 prefer WebSocket/fetch or a tjs:* API");
  }
  return { alternatives: out2, hints };
}
function formatAlternatives(result) {
  if (!result) return [];
  const lines = [];
  const alts = result.alternatives || [];
  const hints = result.hints || [];
  if (!alts.length && !hints.length) return lines;
  lines.push("  Alternatives:");
  for (const a of alts) lines.push(`    \xB7 ${a.name}${a.why ? " \u2014 " + a.why : ""}`);
  for (const h of hints) lines.push(`    \xB7 hint: ${h}`);
  return lines;
}
var MAP, BY_NAME;
var init_alternatives = __esm({
  "src/alternatives.js"() {
    MAP = [
      {
        packages: ["sharp", "canvas", "jimp", "gm", "node-canvas", "skia-canvas"],
        alternatives: ["@jsquash/webp", "@jsquash/png", "imagescript"],
        why: "no libvips/native C++ bindings \u2014 WASM image codecs or pure JS"
      },
      {
        packages: ["better-sqlite3", "sqlite3", "sql.js", "node-sqlite3"],
        alternatives: ["tjs:sqlite"],
        why: "built into txiki.js natively (tjs:sqlite)"
      },
      {
        packages: ["bcrypt", "bcryptjs", "argon2", "scrypt"],
        alternatives: ["crypto.subtle", "jose", "pure-JS hash libs"],
        why: "no native addons \u2014 WebCrypto subtle / pure JS"
      },
      {
        packages: ["express", "fastify", "koa", "restify", "hapi", "@hapi/hapi"],
        alternatives: ["hono", "itty-router"],
        why: "built on Web Request/Response (fetch-style handlers)"
      },
      {
        packages: ["ws"],
        alternatives: ["WebSocket"],
        why: "global WebSocket is built into txiki.js"
      },
      {
        packages: ["node-fetch", "got", "superagent", "request", "axios", "undici", "cross-fetch"],
        alternatives: ["fetch"],
        why: "global fetch is built into txiki.js"
      },
      {
        packages: ["dotenv", "dotenv-expand"],
        alternatives: ["tjs.env", "txpm env loading"],
        why: "tjs.env is built in; a tiny parser is enough"
      },
      {
        packages: ["chalk", "ora", "kleur", "ansi-colors"],
        alternatives: ["picocolors", "raw ANSI escape strings"],
        why: "zero deps, pure JS"
      },
      {
        packages: ["puppeteer", "puppeteer-core", "playwright", "playwright-core"],
        alternatives: ["native CDP over WebSocket"],
        why: "drive the browser via DevTools Protocol on WebSocket"
      },
      {
        packages: ["bcrypt-nodejs", "node-gyp-build"],
        alternatives: ["pure-JS or WASM alternatives"],
        why: "avoid native build tooling"
      }
    ];
    BY_NAME = /* @__PURE__ */ new Map();
    for (const item of MAP) {
      for (const p of item.packages) BY_NAME.set(p, item);
    }
  }
});

// src/shim-sources.js
var SHIM_SOURCES;
var init_shim_sources = __esm({
  "src/shim-sources.js"() {
    SHIM_SOURCES = {
      "buffer.js": '// src/shims/buffer.js - minimal Buffer built on Uint8Array + TextEncoder/TextDecoder.\n// Covers the common surface used by pure-JS packages: Buffer.from/alloc/\n// allocUnsafe/isBuffer/concat/byteLength and toString("utf8"|"base64"|"hex"|"latin1").\n\nconst textEnc = new TextEncoder();\nconst textDec = new TextDecoder();\n\nexport class Buffer extends Uint8Array {\n  static from(value, encodingOrOffset, length) {\n    if (typeof value === "string") {\n      const enc = typeof encodingOrOffset === "string" ? encodingOrOffset : "utf8";\n      if (enc === "base64") return Buffer.fromBytes(base64ToBytes(value));\n      if (enc === "hex") return Buffer.fromBytes(hexToBytes(value));\n      if (enc === "latin1" || enc === "binary") {\n        const bytes = new Uint8Array(value.length);\n        for (let i = 0; i < value.length; i++) bytes[i] = value.charCodeAt(i) & 0xff;\n        return Buffer.fromBytes(bytes);\n      }\n      return Buffer.fromBytes(textEnc.encode(value));\n    }\n    if (value instanceof ArrayBuffer) {\n      const offset = encodingOrOffset || 0;\n      const len = length === undefined ? value.byteLength - offset : length;\n      return new Buffer(value, offset, len);\n    }\n    if (ArrayBuffer.isView(value)) {\n      return new Buffer(value.buffer, value.byteOffset, value.byteLength);\n    }\n    if (Array.isArray(value)) return Buffer.fromBytes(new Uint8Array(value));\n    if (value && typeof value === "object" && typeof value.length === "number") {\n      return Buffer.fromBytes(new Uint8Array(value));\n    }\n    throw new TypeError("Buffer.from: unsupported value");\n  }\n\n  static fromBytes(bytes) {\n    const out = new Buffer(bytes.byteLength);\n    out.set(bytes);\n    return out;\n  }\n\n  static alloc(size, fill, encoding) {\n    const buf = new Buffer(size);\n    if (fill !== undefined) buf.fill(fill, 0, size, encoding);\n    return buf;\n  }\n\n  static allocUnsafe(size) {\n    return new Buffer(size);\n  }\n\n  static allocUnsafeSlow(size) {\n    return new Buffer(size);\n  }\n\n  static isBuffer(value) {\n    return value instanceof Buffer;\n  }\n\n  static isEncoding(enc) {\n    return typeof enc === "string" && ["utf8", "utf-8", "ascii", "latin1", "binary", "base64", "hex", "utf16le", "ucs2"].includes(enc.toLowerCase());\n  }\n\n  static byteLength(value, encoding) {\n    if (typeof value === "string") return Buffer.from(value, encoding).byteLength;\n    return value && value.byteLength ? value.byteLength : 0;\n  }\n\n  static concat(list, totalLength) {\n    if (!Array.isArray(list) || list.length === 0) return new Buffer(0);\n    let len = totalLength;\n    if (len === undefined) len = list.reduce((a, b) => a + b.byteLength, 0);\n    const out = new Buffer(len);\n    let off = 0;\n    for (const item of list) {\n      const view = item instanceof Uint8Array ? item : Buffer.from(item);\n      if (off + view.byteLength > len) {\n        out.set(view.subarray(0, len - off), off);\n        break;\n      }\n      out.set(view, off);\n      off += view.byteLength;\n    }\n    return out;\n  }\n\n  static compare(a, b) {\n    const len = Math.min(a.byteLength, b.byteLength);\n    for (let i = 0; i < len; i++) {\n      if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1;\n    }\n    return a.byteLength === b.byteLength ? 0 : a.byteLength < b.byteLength ? -1 : 1;\n  }\n\n  toString(encoding, start, end) {\n    const enc = (typeof encoding === "string" ? encoding : "utf8").toLowerCase();\n    const view = this.subarray(start || 0, end === undefined ? this.byteLength : end);\n    if (enc === "utf8" || enc === "utf-8") return textDec.decode(view);\n    if (enc === "ascii") return textDec.decode(view);\n    if (enc === "latin1" || enc === "binary") {\n      let s = "";\n      for (let i = 0; i < view.length; i++) s += String.fromCharCode(view[i]);\n      return s;\n    }\n    if (enc === "base64") return bytesToBase64(view);\n    if (enc === "hex") return bytesToHex(view);\n    if (enc === "utf16le" || enc === "ucs2") {\n      let s = "";\n      for (let i = 0; i + 1 < view.length; i += 2) s += String.fromCharCode(view[i] | (view[i + 1] << 8));\n      return s;\n    }\n    return textDec.decode(view);\n  }\n\n  equals(other) {\n    if (!(other instanceof Uint8Array)) return false;\n    if (this.byteLength !== other.byteLength) return false;\n    for (let i = 0; i < this.byteLength; i++) if (this[i] !== other[i]) return false;\n    return true;\n  }\n\n  readUInt32BE(offset = 0) {\n    return ((this[offset] << 24) | (this[offset + 1] << 16) | (this[offset + 2] << 8) | this[offset + 3]) >>> 0;\n  }\n\n  writeUInt32BE(value, offset = 0) {\n    this[offset] = (value >>> 24) & 0xff;\n    this[offset + 1] = (value >>> 16) & 0xff;\n    this[offset + 2] = (value >>> 8) & 0xff;\n    this[offset + 3] = value & 0xff;\n    return offset + 4;\n  }\n}\n\nexport function bytesToHex(bytes) {\n  let out = "";\n  for (let i = 0; i < bytes.length; i++) out += bytes[i].toString(16).padStart(2, "0");\n  return out;\n}\n\nexport function hexToBytes(hex) {\n  const clean = String(hex).replace(/[^0-9a-fA-F]/g, "");\n  const n = Math.floor(clean.length / 2);\n  const out = new Uint8Array(n);\n  for (let i = 0; i < n; i++) out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);\n  return out;\n}\n\nexport function bytesToBase64(bytes) {\n  let binary = "";\n  const chunk = 0x8000;\n  for (let i = 0; i < bytes.length; i += chunk) {\n    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));\n  }\n  return btoa(binary);\n}\n\nexport function base64ToBytes(text) {\n  const binary = atob(String(text).replace(/[^A-Za-z0-9+/=]/g, ""));\n  const out = new Uint8Array(binary.length);\n  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);\n  return out;\n}\n\nexport default Buffer;\n',
      "path.js": '// src/shims/path.js - re-exports tjs:path (default + named surface).\nimport path from "tjs:path";\n\nexport default path;\nexport const {\n  basename,\n  delimiter,\n  dirname,\n  extname,\n  format,\n  isAbsolute,\n  join,\n  normalize,\n  parse,\n  relative,\n  resolve,\n  sep,\n  toNamespacedPath,\n  posix,\n  win32,\n} = path;\n',
      "events.js": '// src/shims/events.js - tiny EventEmitter (on, off, once, emit, add/removeListener).\n\nexport class EventEmitter {\n  constructor() {\n    this._events = new Map();\n    if (this._init) this._init();\n  }\n\n  on(event, listener) {\n    if (typeof listener !== "function") throw new TypeError("listener must be a function");\n    const list = this._events.get(event) || [];\n    list.push(listener);\n    this._events.set(event, list);\n    return this;\n  }\n\n  addListener(event, listener) {\n    return this.on(event, listener);\n  }\n\n  prependListener(event, listener) {\n    const list = this._events.get(event) || [];\n    list.unshift(listener);\n    this._events.set(event, list);\n    return this;\n  }\n\n  once(event, listener) {\n    if (typeof listener !== "function") throw new TypeError("listener must be a function");\n    const wrapped = (...args) => {\n      this.off(event, wrapped);\n      listener.apply(this, args);\n    };\n    wrapped.listener = listener;\n    return this.on(event, wrapped);\n  }\n\n  off(event, listener) {\n    const list = this._events.get(event);\n    if (!list) return this;\n    if (!listener) {\n      this._events.delete(event);\n      return this;\n    }\n    const idx = list.findIndex((l) => l === listener || l.listener === listener);\n    if (idx !== -1) list.splice(idx, 1);\n    if (!list.length) this._events.delete(event);\n    return this;\n  }\n\n  removeListener(event, listener) {\n    return this.off(event, listener);\n  }\n\n  removeAllListeners(event) {\n    if (event === undefined) this._events.clear();\n    else this._events.delete(event);\n    return this;\n  }\n\n  listeners(event) {\n    return [...(this._events.get(event) || [])];\n  }\n\n  listenerCount(event) {\n    const list = this._events.get(event);\n    return list ? list.length : 0;\n  }\n\n  eventNames() {\n    return [...this._events.keys()];\n  }\n\n  emit(event, ...args) {\n    const list = this._events.get(event);\n    if (!list || !list.length) {\n      if (event === "error") {\n        const err = args[0] instanceof Error ? args[0] : new Error("Unhandled error event: " + String(args[0]));\n        throw err;\n      }\n      return false;\n    }\n    for (const listener of [...list]) listener.apply(this, args);\n    return true;\n  }\n\n  setMaxListeners() {\n    return this;\n  }\n\n  getMaxListeners() {\n    return 0;\n  }\n}\n\nEventEmitter.defaultMaxListeners = 10;\n\nexport default EventEmitter;\n',
      "util.js": `// src/shims/util.js - lightweight promisify, inherits, format, isDeepStrictEqual.

import { Buffer } from "./buffer.js";

export function promisify(original) {
  if (typeof original !== "function") throw new TypeError("promisify expects a function");
  return function (...args) {
    return new Promise((resolve, reject) => {
      try {
        original.call(this, ...args, (err, ...values) => {
          if (err) reject(err);
          else resolve(values.length <= 1 ? values[0] : values);
        });
      } catch (e) {
        reject(e);
      }
    });
  };
}

promisify.custom = Symbol.for("nodejs.util.promisify.custom");

export function inherits(ctor, superCtor) {
  if (typeof ctor !== "function" || typeof superCtor !== "function") {
    throw new TypeError("inherits expects two constructors");
  }
  ctor.super_ = superCtor;
  Object.setPrototypeOf(ctor.prototype, superCtor.prototype);
}

function inspectValue(value) {
  if (value === null) return "null";
  if (value === undefined) return "undefined";
  if (typeof value === "string") return "'" + value + "'";
  if (typeof value === "number" || typeof value === "boolean" || typeof value === "bigint") return String(value);
  if (typeof value === "symbol") return value.toString();
  if (typeof value === "function") return "[Function: " + (value.name || "anonymous") + "]";
  if (value instanceof Error) return value.stack || value.message;
  if (value instanceof Uint8Array) return "<Buffer " + Buffer.from(value).toString("hex") + ">";
  if (Array.isArray(value)) return "[" + value.map(inspectValue).join(", ") + "]";
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "object") {
    const keys = Object.keys(value);
    return "{" + keys.map((k) => k + ": " + inspectValue(value[k])).join(", ") + "}";
  }
  return String(value);
}

// printf-style formatter (%s %d %i %f %j %o %O %%)
export function format(fmt, ...args) {
  if (typeof fmt !== "string") {
    const all = [fmt, ...args];
    return all.map(inspectValue).join(" ");
  }
  let i = 0;
  let out = fmt.replace(/%[sdifjoO%]/g, (m) => {
    if (m === "%%") return "%";
    if (i >= args.length) return m;
    const value = args[i++];
    if (m === "%d" || m === "%i") return typeof value === "bigint" ? String(value) : String(parseInt(value, 10));
    if (m === "%f") return String(parseFloat(value));
    if (m === "%j") {
      try {
        return JSON.stringify(value);
      } catch {
        return "[Circular]";
      }
    }
    if (m === "%o" || m === "%O") return inspectValue(value);
    return String(value);
  });
  while (i < args.length) out += " " + (typeof args[i] === "string" ? args[i] : inspectValue(args[i])), i++;
  return out;
}

export function inspect(value) {
  return inspectValue(value);
}

export function isDeepStrictEqual(a, b) {
  if (a === b) return true;
  if (typeof a !== typeof b) return false;
  if (a && b && typeof a === "object") {
    const ka = Object.keys(a);
    const kb = Object.keys(b);
    if (ka.length !== kb.length) return false;
    return ka.every((k) => isDeepStrictEqual(a[k], b[k]));
  }
  return typeof a === "number" && typeof b === "number" && Number.isNaN(a) && Number.isNaN(b);
}

export function deprecate(fn) {
  return fn;
}

export function callbackify(fn) {
  return function (...args) {
    const cb = args.pop();
    fn.apply(this, args).then((v) => cb(null, v), (e) => cb(e));
  };
}

export function types() {}

export const _extend = Object.assign;

const util = {
  promisify,
  inherits,
  format,
  inspect,
  isDeepStrictEqual,
  deprecate,
  callbackify,
  _extend,
  debuglog: () => () => {},
  stripVTControlCharacters: (s) => String(s).replace(/\\x1b\\[[0-9;]*m/g, ""),
};
util.types = { isDate: (v) => v instanceof Date, isRegExp: (v) => v instanceof RegExp, isUint8Array: (v) => v instanceof Uint8Array };

export default util;
`,
      "fs.js": `// src/shims/fs.js - thin wrapper over tjs.* (async) plus sync variants backed
// by libc through tjs:ffi, so CommonJS/CLI-style packages work under txiki.js.

import path from "tjs:path";
import { Buffer, base64ToBytes, bytesToBase64 } from "./buffer.js";

const textDec = new TextDecoder();
const textEnc = new TextEncoder();
const IS_WIN = path.sep === "\\\\";

// ---------------------------------------------------------------------------
// libc FFI (loaded at module init; top-level await is supported in tjs ESM).
// ---------------------------------------------------------------------------

let libc = null;
let ffiErr = null;

try {
  const ffi = await import("tjs:ffi");
  const dlopen = ffi.dlopen || (ffi.default && ffi.default.dlopen);
  if (!dlopen) throw new Error("tjs:ffi.dlopen unavailable");
  libc = dlopen("c", {
    _open: { args: ["string", "int", "int"], returns: "int", optional: true },
    open: { args: ["string", "int", "int"], returns: "int", optional: true },
    _read: { args: ["int", "buffer", "uint"], returns: "int", optional: true },
    read: { args: ["int", "buffer", "uint"], returns: "int", optional: true },
    _write: { args: ["int", "buffer", "uint"], returns: "int", optional: true },
    write: { args: ["int", "buffer", "uint"], returns: "int", optional: true },
    _close: { args: ["int"], returns: "int", optional: true },
    close: { args: ["int"], returns: "int", optional: true },
    _lseek: { args: ["int", "i64", "int"], returns: "i64", optional: true },
    lseek: { args: ["int", "i64", "int"], returns: "i64", optional: true },
    _access: { args: ["string", "int"], returns: "int", optional: true },
    access: { args: ["string", "int"], returns: "int", optional: true },
    _mkdir: { args: ["string"], returns: "int", optional: true },
    mkdir: { args: ["string", "int"], returns: "int", optional: true },
    _rmdir: { args: ["string"], returns: "int", optional: true },
    rmdir: { args: ["string"], returns: "int", optional: true },
    _unlink: { args: ["string"], returns: "int", optional: true },
    unlink: { args: ["string"], returns: "int", optional: true },
    _rename: { args: ["string", "string"], returns: "int", optional: true },
    rename: { args: ["string", "string"], returns: "int", optional: true },
    _stat64: { args: ["string", "buffer"], returns: "int", optional: true },
    stat: { args: ["string", "buffer"], returns: "int", optional: true },
  }).symbols;
} catch (e) {
  ffiErr = e;
}

const O_RDONLY = 0;
const O_WRONLY = 1;
const O_CREAT = IS_WIN ? 0x100 : 0o100;
const O_TRUNC = IS_WIN ? 0x200 : 0o1000;
const O_APPEND = IS_WIN ? 0x8 : 0o2000;
const O_BINARY = IS_WIN ? 0x8000 : 0;
const O_EXCL = IS_WIN ? 0x400 : 0o200;

function pick(...names) {
  for (const n of names) if (libc && typeof libc[n] === "function") return libc[n];
  throw new Error("fs shim: libc symbol not available: " + names.join("/") + (ffiErr ? " (" + ffiErr.message + ")" : ""));
}

function errnoError(code, msg) {
  const e = new Error(msg || "errno " + code);
  e.errno = code;
  e.code = code === 2 ? "ENOENT" : code === 13 ? "EACCES" : code === 17 ? "EEXIST" : "ERRNO";
  return e;
}

function readAllFd(fd) {
  const readFn = pick("_read", "read");
  const chunks = [];
  const buf = new Uint8Array(65536);
  while (true) {
    const n = readFn(fd, buf, buf.length);
    if (n <= 0) break;
    chunks.push(buf.slice(0, n));
  }
  const total = chunks.reduce((a, c) => a + c.length, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.length;
  }
  return out;
}

function statFromBuffer(buf) {
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  // Windows (UCRT _stat64): st_mode at 6, st_size at 24, st_mtime at 40.
  // POSIX (struct stat x86_64): st_mode at 24, st_size at 48, st_mtim at 88.
  const modeOffset = IS_WIN ? 6 : 24;
  const mode = dv.getUint16(modeOffset, true);
  const size = IS_WIN ? Number(dv.getBigInt64(24, true)) : Number(dv.getBigInt64(48, true));
  const mtimeSec = IS_WIN ? Number(dv.getBigInt64(40, true)) : Number(dv.getBigInt64(88, true));
  const type = mode & 0o170000;
  const isDir = type === 0o040000;
  const isFile = type === 0o100000;
  const isLink = type === 0o120000;
  return {
    isFile: () => isFile,
    isDirectory: () => isDir,
    isBlockDevice: () => false,
    isCharacterDevice: () => false,
    isFIFO: () => false,
    isSocket: () => false,
    isSymbolicLink: () => isLink,
    size,
    mode,
    mtimeMs: mtimeSec * 1000,
    mtime: new Date(mtimeSec * 1000),
  };
}

// ---------------------------------------------------------------------------
// Sync API
// ---------------------------------------------------------------------------

export function readFileSync(file, options) {
  const enc = typeof options === "string" ? options : options && options.encoding;
  const openFn = pick("_open", "open");
  const closeFn = pick("_close", "close");
  const resolved = path.resolve(String(file));
  const fd = openFn(resolved, O_RDONLY | O_BINARY, 0o666);
  if (fd < 0) throw errnoError(fd, "ENOENT: no such file or directory, open '" + file + "'");
  try {
    const bytes = readAllFd(fd);
    if (!enc || enc === "buffer") return Buffer.fromBytes(bytes);
    return Buffer.fromBytes(bytes).toString(enc);
  } finally {
    closeFn(fd);
  }
}

function writeFd(resolved, flags, data, encoding, label) {
  const openFn = pick("_open", "open");
  const writeFn = pick("_write", "write");
  const closeFn = pick("_close", "close");
  const fd = openFn(resolved, flags | O_BINARY, 0o666);
  if (fd < 0) throw errnoError(fd, "EACCES: cannot open '" + label + "'");
  try {
    const bytes = typeof data === "string" ? Buffer.from(data, encoding || "utf8") : data instanceof Uint8Array ? data : Buffer.from(data);
    if (bytes.byteLength) writeFn(fd, bytes, bytes.byteLength);
  } finally {
    closeFn(fd);
  }
}

export function writeFileSync(file, data, options) {
  const enc = typeof options === "string" ? options : options && options.encoding;
  writeFd(path.resolve(String(file)), O_WRONLY | O_CREAT | O_TRUNC, data, enc, file);
}

export function appendFileSync(file, data, options) {
  const enc = typeof options === "string" ? options : options && options.encoding;
  writeFd(path.resolve(String(file)), O_WRONLY | O_CREAT | O_APPEND, data, enc, file);
}

export function existsSync(p) {
  try {
    return pick("_access", "access")(path.resolve(String(p)), 0) === 0;
  } catch {
    return false;
  }
}

export function mkdirSync(dir, options) {
  const recursive = !!(options && (options === true || options.recursive));
  const target = path.resolve(String(dir));
  const mkdirFn = pick("_mkdir", "mkdir");
  const makeOne = (p) => {
    const rc = IS_WIN ? mkdirFn(p) : mkdirFn(p, 0o777);
    return rc;
  };
  if (!recursive) {
    makeOne(target);
    return;
  }
  const parts = target.split(path.sep);
  let cur = "";
  for (let i = 0; i < parts.length; i++) {
    cur = i === 0 ? parts[i] : cur + path.sep + parts[i];
    if (!cur || cur === path.sep) continue;
    if (!existsSync(cur)) makeOne(cur);
  }
}

export function rmdirSync(dir) {
  const rc = pick("_rmdir", "rmdir")(path.resolve(String(dir)));
  if (rc !== 0) throw errnoError(rc, "ENOTEMPTY: directory not empty, rmdir '" + dir + "'");
}

export function unlinkSync(file) {
  const rc = pick("_unlink", "unlink")(path.resolve(String(file)));
  if (rc !== 0) throw errnoError(rc, "ENOENT: no such file or directory, unlink '" + file + "'");
}

export function renameSync(from, to) {
  const rc = pick("_rename", "rename")(path.resolve(String(from)), path.resolve(String(to)));
  if (rc !== 0) throw errnoError(rc, "rename failed: " + from + " -> " + to);
}

export function rmSync(target, options) {
  const p = path.resolve(String(target));
  if (!existsSync(p)) return;
  const st = statSync(p);
  if (st.isDirectory() && options && options.recursive) {
    for (const name of readdirSync(p)) rmSync(path.join(p, name), options);
    rmdirSync(p);
  } else if (!st.isDirectory()) {
    unlinkSync(p);
  }
}

const STAT_BUF_SIZE = 256;

export function statSync(p) {
  const statFn = pick("_stat64", "stat");
  const buf = new Uint8Array(STAT_BUF_SIZE);
  const rc = statFn(path.resolve(String(p)), buf);
  if (rc !== 0) throw errnoError(rc, "ENOENT: no such file or directory, stat '" + p + "'");
  return statFromBuffer(buf);
}

export function lstatSync(p) {
  return statSync(p);
}

export function readdirSync(dir, options) {
  throw new Error("fs.readdirSync is not available in the txpm fs shim; use await fs.promises.readdir()");
}

export function realpathSync(p) {
  return path.resolve(String(p));
}

export function openSync(file, flags, mode) {
  let fl = O_RDONLY;
  const str = typeof flags === "string" ? flags : "";
  if (str === "w") fl = O_WRONLY | O_CREAT | O_TRUNC;
  else if (str === "wx") fl = O_WRONLY | O_CREAT | O_TRUNC | O_EXCL;
  else if (str === "a") fl = O_WRONLY | O_CREAT | O_APPEND;
  else if (str === "r+") fl = O_RDONLY | O_WRONLY;
  else if (str === "w+") fl = O_RDONLY | O_WRONLY | O_CREAT | O_TRUNC;
  const fd = pick("_open", "open")(path.resolve(String(file)), fl | O_BINARY, mode || 0o666);
  if (fd < 0) throw errnoError(fd, "cannot open '" + file + "'");
  return fd;
}

export function closeSync(fd) {
  pick("_close", "close")(fd);
}

export function readSync(fd, buf, offset, length) {
  const tmp = new Uint8Array(length);
  const n = pick("_read", "read")(fd, tmp, length);
  if (n > 0) {
    const target = new Uint8Array(buf.buffer, buf.byteOffset || 0, buf.byteLength);
    target.set(tmp.subarray(0, n), offset);
  }
  return Math.max(0, n);
}

export function writeSync(fd, data, offset, length) {
  const bytes = typeof data === "string" ? textEnc.encode(data) : data instanceof Uint8Array ? data : Buffer.from(data);
  const view = offset === undefined ? bytes : bytes.subarray(offset, offset + (length || bytes.byteLength));
  return pick("_write", "write")(fd, view, view.byteLength);
}

// ---------------------------------------------------------------------------
// Promise API backed by tjs.* where it helps; sync-backed otherwise.
// ---------------------------------------------------------------------------

export async function readFile(file, options) {
  return readFileSync(file, options);
}

export async function writeFile(file, data, options) {
  return writeFileSync(file, data, options);
}

export async function appendFile(file, data, options) {
  return appendFileSync(file, data, options);
}

export async function stat(p) {
  try {
    return await tjs.stat(path.resolve(String(p)));
  } catch {
    throw errnoError(-1, "ENOENT: no such file or directory, stat '" + p + "'");
  }
}

export async function lstat(p) {
  return stat(p);
}

export async function access(p) {
  if (!existsSync(p)) throw errnoError(-1, "ENOENT: no such file or directory, access '" + p + "'");
}

export async function mkdir(dir, options) {
  return mkdirSync(dir, options);
}

export async function readdir(dir, options) {
  const iter = await tjs.readDir(path.resolve(String(dir)));
  const out = [];
  for await (const e of iter) {
    if (options && options.withFileTypes) {
      out.push({ name: e.name, isFile: () => !!e.isFile, isDirectory: () => !!e.isDirectory, isSymbolicLink: () => !!e.isSymlink });
    } else {
      out.push(e.name);
    }
  }
  return out;
}

export async function rm(target, options) {
  return rmSync(target, options);
}

export async function rmdir(dir) {
  return rmdirSync(dir);
}

export async function unlink(file) {
  return unlinkSync(file);
}

export async function rename(from, to) {
  return renameSync(from, to);
}

export async function realpath(p) {
  return realpathSync(p);
}

export async function mkdtemp(prefix) {
  return await tjs.makeTempDir(prefix ? path.resolve(String(prefix)) + "-" : "txpm-");
}

export async function copyFile(from, to) {
  return writeFileSync(to, readFileSync(from));
}

export const promises = {
  readFile,
  writeFile,
  appendFile,
  stat,
  lstat,
  access,
  mkdir,
  readdir,
  rm,
  rmdir,
  unlink,
  rename,
  realpath,
  mkdtemp,
  copyFile,
};

export const constants = { F_OK: 0, R_OK: 4, W_OK: 2, X_OK: 1 };

export default {
  readFileSync,
  writeFileSync,
  appendFileSync,
  existsSync,
  mkdirSync,
  rmdirSync,
  unlinkSync,
  renameSync,
  rmSync,
  statSync,
  lstatSync,
  readdirSync,
  realpathSync,
  openSync,
  closeSync,
  readSync,
  writeSync,
  readFile,
  writeFile,
  appendFile,
  stat,
  lstat,
  access,
  mkdir,
  readdir,
  rm,
  rmdir,
  unlink,
  rename,
  realpath,
  mkdtemp,
  copyFile,
  promises,
  constants,
};
`,
      "os.js": '// src/shims/os.js - os.platform(), arch(), homedir(), tmpdir(), EOL from tjs.*.\n\nimport path from "tjs:path";\n\nconst IS_WIN = path.sep === "\\\\";\n\nfunction envArch() {\n  if (IS_WIN) {\n    const a = (tjs.env.PROCESSOR_ARCHITECTURE || "").toLowerCase();\n    return a === "arm64" ? "arm64" : a === "x86" ? "ia32" : "x64";\n  }\n  return "x64";\n}\n\nexport function platform() {\n  return IS_WIN ? "win32" : tjs.env.TJS_PLATFORM === "darwin" ? "darwin" : "linux";\n}\n\nexport function arch() {\n  return envArch();\n}\n\nexport function type() {\n  return IS_WIN ? "Windows_NT" : "Linux";\n}\n\nexport function homedir() {\n  return tjs.homeDir || (IS_WIN ? tjs.env.USERPROFILE : tjs.env.HOME) || "";\n}\n\nexport function tmpdir() {\n  return tjs.tmpDir || (IS_WIN ? tjs.env.TEMP : tjs.env.TMPDIR) || "/tmp";\n}\n\nexport function endianness() {\n  return "LE";\n}\n\nexport const EOL = IS_WIN ? "\\r\\n" : "\\n";\n\nexport function cpus() {\n  return (tjs.system && tjs.system.cpus) || [];\n}\n\nexport function uptime() {\n  return (tjs.system && tjs.system.uptime) || 0;\n}\n\nexport function userInfo() {\n  return (tjs.system && tjs.system.userInfo) || {};\n}\n\nexport function networkInterfaces() {\n  return (tjs.system && tjs.system.networkInterfaces) || {};\n}\n\nexport function hostname() {\n  return tjs.hostName || "";\n}\n\nexport function release() {\n  return tjs.engine && tjs.engine.versions ? String(tjs.engine.versions.tjs || "") : "";\n}\n\nexport const constants = {\n  signals: {},\n  errno: {},\n};\n\nconst os = {\n  platform,\n  arch,\n  type,\n  homedir,\n  tmpdir,\n  endianness,\n  EOL,\n  cpus,\n  uptime,\n  userInfo,\n  networkInterfaces,\n  hostname,\n  release,\n  constants,\n};\n\nexport default os;\n',
      "process.js": '// src/shims/process.js - Node-style process object over tjs.env / tjs.args.\n\nimport path from "tjs:path";\nimport { EventEmitter } from "./events.js";\n\nconst stdout = makeStream("stdout");\nconst stderr = makeStream("stderr");\n\nfunction makeStream(name) {\n  const enc = new TextEncoder();\n  const tjsStream = name === "stderr" ? tjs.stderr : tjs.stdout;\n  const api = {\n    _tjs: tjsStream,\n    isTTY: false,\n    columns: 80,\n    rows: 24,\n    write(chunk, encoding, cb) {\n      const text = typeof chunk === "string" ? chunk : new TextDecoder().decode(chunk instanceof Uint8Array ? chunk : new Uint8Array(chunk));\n      if (api._writer) {\n        const p = api._writer.write(enc.encode(text));\n        if (p && typeof p.catch === "function") p.catch(() => {});\n      } else {\n        writeFallback(text, name);\n      }\n      if (typeof encoding === "function") encoding();\n      else if (typeof cb === "function") cb();\n      return true;\n    },\n    end() {},\n    on() {},\n    once() {},\n    emit() {},\n  };\n  return api;\n}\n\nlet fallbackUnavailable = false;\nfunction writeFallback(text, name) {\n  if (name === "stderr") console.error(text.replace(/\\n$/, ""));\n  else console.log(text.replace(/\\n$/, ""));\n}\n\ntry {\n  stdout.isTTY = !!(tjs.stdout && tjs.stdout.isTerminal);\n  stderr.isTTY = !!(tjs.stderr && tjs.stderr.isTerminal);\n  if (tjs.stdout && typeof tjs.stdout.getWriter === "function") stdout._writer = tjs.stdout.getWriter();\n  if (tjs.stderr && typeof tjs.stderr.getWriter === "function") stderr._writer = tjs.stderr.getWriter();\n} catch {\n  // fall back to console\n}\n\nconst eventBus = new EventEmitter();\n\nfunction readStdinAsync() {\n  const chunks = [];\n  const enc = new TextEncoder();\n  return (async () => {\n    try {\n      const reader = tjs.stdin.getReader();\n      while (true) {\n        const { done, value } = await reader.read();\n        if (done) break;\n        chunks.push(value);\n      }\n    } catch {\n      // stdin not readable\n    }\n  })();\n}\n\nconst processShim = {\n  env: tjs.env || {},\n  cwd() {\n    return tjs.cwd;\n  },\n  chdir(dir) {\n    tjs.chdir(String(dir));\n  },\n  get argv() {\n    return globalThis.__txpmArgv || tjs.args || [];\n  },\n  get argv0() {\n    const a = globalThis.__txpmArgv || tjs.args || [];\n    return a[0] || "";\n  },\n  get execPath() {\n    return tjs.exePath || "";\n  },\n  execArgv: [],\n  exit(code = 0) {\n    tjs.exit(typeof code === "number" ? code : 0);\n  },\n  stdout,\n  stderr,\n  stdin: { isTTY: false, on() {}, once() {}, read() { return null; }, resume() {}, pause() {}, setEncoding() {}, pipe() {} },\n  versions: {\n    tjs: tjs.version,\n    quickjs: (tjs.engine && tjs.engine.versions && tjs.engine.versions.quickjs) || "",\n    uv: (tjs.engine && tjs.engine.versions && tjs.engine.versions.uv) || "",\n    node: "0.0.0-txpm-shim",\n  },\n  release: { name: "txpm-shim", sourceUrl: "" },\n  platform: path.sep === "\\\\" ? "win32" : "linux",\n  arch: path.sep === "\\\\" ? "x64" : "x64",\n  pid: tjs.pid || 0,\n  ppid: tjs.ppid || 0,\n  title: "tjs",\n  nextTick(fn, ...args) {\n    queueMicrotask(() => fn(...args));\n  },\n  hrtime: {\n    bigint() {\n      const t = tjs.engine && tjs.engine.uptime ? tjs.engine.uptime : 0;\n      return BigInt(Math.round(t * 1e9));\n    },\n    now(t0) {\n      const t = performance.now() * 1e6;\n      return t0 ? t - t0 : t;\n    },\n  },\n  uptime() {\n    return performance.now() / 1000;\n  },\n  memoryUsage() {\n    return { rss: 0, heapTotal: 0, heapUsed: 0, external: 0, arrayBuffers: 0 };\n  },\n  on(event, listener) {\n    eventBus.on(event, listener);\n    return processShim;\n  },\n  once(event, listener) {\n    eventBus.once(event, listener);\n    return processShim;\n  },\n  off(event, listener) {\n    eventBus.off(event, listener);\n    return processShim;\n  },\n  addListener(event, listener) {\n    return processShim.on(event, listener);\n  },\n  removeListener(event, listener) {\n    return processShim.off(event, listener);\n  },\n  emit(event, ...args) {\n    return eventBus.emit(event, ...args);\n  },\n  listeners(event) {\n    return eventBus.listeners(event);\n  },\n  cwdString() {\n    return tjs.cwd;\n  },\n  exitCode: 0,\n  allowedNodeEnvironmentFlags: new Set(),\n  emitWarning(msg) {\n    console.error(String(msg));\n  },\n  resourceUsage() {\n    return {};\n  },\n};\n\nexport default processShim;\nexport const { env, cwd, argv, argv0, execPath, stdout: procStdout, stderr: procStderr, platform: procPlatform, arch: procArch, versions, nextTick, exit: procExit } = processShim;\nexport { processShim as process };\n',
      "crypto.js": '// src/shims/crypto.js - thin wrapper over globalThis.crypto (WebCrypto) and\n// tjs:hashing for node:crypto style helpers used by pure-JS packages.\n\nimport { Buffer } from "./buffer.js";\n\nexport function randomBytes(size, cb) {\n  const out = Buffer.allocUnsafe(size);\n  globalThis.crypto.getRandomValues(out);\n  if (typeof cb === "function") {\n    cb(null, out);\n    return;\n  }\n  return out;\n}\n\nexport function randomFillSync(buf, offset = 0, size) {\n  const view = buf instanceof Uint8Array ? buf : new Uint8Array(buf);\n  const len = size === undefined ? view.byteLength - offset : size;\n  globalThis.crypto.getRandomValues(view.subarray(offset, offset + len));\n  return buf;\n}\n\nexport function randomUUID() {\n  return globalThis.crypto.randomUUID();\n}\n\nexport function randomInt(min, max) {\n  if (max === undefined) {\n    max = min;\n    min = 0;\n  }\n  const range = max - min;\n  if (range <= 0) throw new RangeError("randomInt: max must be greater than min");\n  const buf = new Uint32Array(1);\n  globalThis.crypto.getRandomValues(buf);\n  return min + (buf[0] % range);\n}\n\nfunction toBytes(data, inputEncoding) {\n  if (typeof data === "string") return Buffer.from(data, inputEncoding || "utf8");\n  if (data instanceof ArrayBuffer) return new Uint8Array(data);\n  if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);\n  return new Uint8Array(data || []);\n}\n\nexport function createHash(algorithm, options) {\n  const name = String(algorithm).toLowerCase().replace(/-/g, "");\n  let hash = null;\n  let data = null;\n\n  return {\n    update(input, inputEncoding) {\n      const bytes = toBytes(input, inputEncoding);\n      if (!hash) {\n        data = new Uint8Array(bytes);\n      } else {\n        data = concatBytes(data, bytes);\n      }\n      return this;\n    },\n    async digestAsync(encoding) {\n      return this.digest(encoding);\n    },\n    digest(encoding) {\n      const result = digestSync(name, data || new Uint8Array(0), encoding);\n      return result;\n    },\n  };\n}\n\nfunction concatBytes(a, b) {\n  const out = new Uint8Array(a.length + b.length);\n  out.set(a, 0);\n  out.set(b, a.length);\n  return out;\n}\n\n// tjs:hashing.createHash is synchronous; try it first, fall back to subtle.\nlet hashingModule = null;\ntry {\n  hashingModule = await import("tjs:hashing");\n} catch {\n  hashingModule = null;\n}\n\nfunction digestSync(algorithm, bytes, encoding) {\n  if (hashingModule && typeof hashingModule.createHash === "function") {\n    const h = hashingModule.createHash(algorithm);\n    h.update(bytes);\n    return h.digest(encoding || "hex");\n  }\n  throw new Error("createHash(" + algorithm + "): synchronous digest requires tjs:hashing (unavailable); use crypto.subtle.digest()");\n}\n\nexport async function subtleDigest(algorithm, data) {\n  return new Uint8Array(await globalThis.crypto.subtle.digest(algorithm, data));\n}\n\nexport const webcrypto = globalThis.crypto;\n\nexport const subtle = globalThis.crypto.subtle;\n\nexport function getRandomValues(array) {\n  return globalThis.crypto.getRandomValues(array);\n}\n\nexport function timingSafeEqual(a, b) {\n  const x = toBytes(a);\n  const y = toBytes(b);\n  if (x.length !== y.length) return false;\n  let diff = 0;\n  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i];\n  return diff === 0;\n}\n\nexport function pbkdf2Sync(password, salt, iterations, keylen, digest) {\n  throw new Error("pbkdf2Sync: not supported by the txpm crypto shim (use crypto.subtle.deriveBits)");\n}\n\nexport function createHmac(algorithm, key) {\n  throw new Error("createHmac: not supported by the txpm crypto shim");\n}\n\nexport default {\n  randomBytes,\n  randomUUID,\n  randomInt,\n  randomFillSync,\n  getRandomValues,\n  createHash,\n  subtle,\n  webcrypto,\n  timingSafeEqual,\n  pbkdf2Sync,\n  createHmac,\n};\n',
      "url.js": '// src/shims/url.js - Web URL/URLSearchParams plus Node-style helper exports.\n\nimport path from "tjs:path";\n\nconst URLCtor = globalThis.URL;\nconst URLSearchParamsCtor = globalThis.URLSearchParams;\nexport { URLCtor as URL, URLSearchParamsCtor as URLSearchParams };\n\nconst IS_WIN = path.sep === "\\\\";\n\nexport function fileURLToPath(url) {\n  const u = url instanceof URL ? url : new URL(String(url));\n  if (u.protocol !== "file:") throw new TypeError("fileURLToPath: URL must use the file: protocol");\n  let p = decodeURIComponent(u.pathname);\n  if (IS_WIN) {\n    if (/^\\/[A-Za-z]:/.test(p)) p = p.slice(1);\n    p = p.replace(/\\//g, "\\\\");\n  }\n  return p;\n}\n\nexport function pathToFileURL(p) {\n  let resolved = path.resolve(String(p));\n  if (IS_WIN) resolved = resolved.replace(/\\\\/g, "/");\n  if (!resolved.startsWith("/")) resolved = "/" + resolved;\n  const encoded = resolved.split("/").map((seg) => encodeURIComponent(seg)).join("/");\n  return new URL("file://" + encoded);\n}\n\n// Legacy url.parse() -> WHATWG URL parts object.\nexport function parse(urlStr, parseQueryString = false) {\n  let u;\n  try {\n    u = new URL(String(urlStr));\n  } catch {\n    return { href: String(urlStr), protocol: null, host: null, hostname: null, port: null, pathname: null, search: null, query: null, hash: null, path: null };\n  }\n  const query = parseQueryString ? Object.fromEntries(u.searchParams.entries()) : u.search.replace(/^\\?/, "");\n  return {\n    href: u.href,\n    protocol: u.protocol,\n    host: u.host,\n    hostname: u.hostname.replace(/^\\[|\\]$/g, ""),\n    port: u.port || null,\n    pathname: u.pathname,\n    search: u.search || null,\n    query,\n    hash: u.hash || null,\n    path: u.pathname + u.search,\n    auth: u.username ? u.username + (u.password ? ":" + u.password : "") : null,\n    slashes: u.href.startsWith(u.protocol + "//"),\n  };\n}\n\n// Legacy url.format() accepts a WHATWG URL or a parse()-shaped object.\nexport function format(urlOrObj) {\n  if (urlOrObj instanceof URL || (urlOrObj && typeof urlOrObj.href === "string" && typeof urlOrObj.protocol === "string" && urlOrObj.searchParams)) {\n    return urlOrObj.href;\n  }\n  const o = urlOrObj || {};\n  let out = "";\n  if (o.protocol) out += o.protocol.endsWith(":") ? o.protocol : o.protocol + ":";\n  if (o.host || o.hostname) out += "//" + (o.auth ? o.auth + "@" : "") + (o.host || (o.hostname || "") + (o.port ? ":" + o.port : ""));\n  out += o.pathname || o.path || "";\n  if (o.search) out += o.search.startsWith("?") ? o.search : "?" + o.search;\n  else if (o.query) out += "?" + (typeof o.query === "string" ? o.query : new URLSearchParams(o.query).toString());\n  if (o.hash) out += o.hash.startsWith("#") ? o.hash : "#" + o.hash;\n  return out;\n}\n\nexport function resolve(from, to) {\n  try {\n    return new URL(String(to), new URL(String(from))).href;\n  } catch {\n    return format(to || {});\n  }\n}\n\nexport function domainToASCII(domain) {\n  try {\n    return new URL("http://" + domain).hostname;\n  } catch {\n    return "";\n  }\n}\n\nexport function domainToUnicode(domain) {\n  return domain;\n}\n\nconst url = { URL, URLSearchParams, fileURLToPath, pathToFileURL, parse, format, resolve, domainToASCII, domainToUnicode };\nexport default url;\n',
      "querystring.js": `// src/shims/querystring.js - parse / stringify / escape / unescape on URLSearchParams.

export function escape(str) {
  return encodeURIComponent(String(str)).replace(/[!'()*]/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase());
}

export function unescape(str) {
  try {
    return decodeURIComponent(String(str));
  } catch {
    return String(str);
  }
}

export function parse(str, sep = "&", eq = "=", options) {
  const out = Object.create(null);
  if (typeof str !== "string" || str.length === 0) return out;
  const maxKeys = options && typeof options.maxKeys === "number" ? options.maxKeys : 1000;
  let count = 0;
  for (const part of str.split(sep)) {
    if (part === "") continue;
    if (maxKeys > 0 && count >= maxKeys) break;
    const idx = part.indexOf(eq);
    const rawKey = idx === -1 ? part : part.slice(0, idx);
    const rawVal = idx === -1 ? "" : part.slice(idx + eq.length);
    const key = unescape(rawKey.replace(/\\+/g, " "));
    const val = unescape(rawVal.replace(/\\+/g, " "));
    count++;
    if (key in out) {
      if (Array.isArray(out[key])) out[key].push(val);
      else out[key] = [out[key], val];
    } else {
      out[key] = val;
    }
  }
  return out;
}

export function stringify(obj, sep = "&", eq = "=") {
  if (obj === null || typeof obj !== "object") return "";
  const parts = [];
  for (const key of Object.keys(obj)) {
    let value = obj[key];
    if (value === undefined) continue;
    let values = Array.isArray(value) ? value : [value];
    for (let v of values) {
      if (v === null || v === undefined) v = "";
      else if (typeof v === "object") v = JSON.stringify(v);
      else v = String(v);
      parts.push(escape(key) + eq + escape(v));
    }
  }
  return parts.join(sep);
}

export function encode(obj, sep, eq) {
  return stringify(obj, sep, eq);
}

export function decode(str, sep, eq) {
  return parse(str, sep, eq);
}

const querystring = { parse, stringify, escape, unescape, encode, decode };
export default querystring;
`,
      "assert.js": '// src/shims/assert.js - minimal Node assert (ok, equal, strictEqual, deepStrictEqual, throws, rejects, fail, AssertionError).\n\nexport class AssertionError extends Error {\n  constructor(options = {}) {\n    const msg = options.message || defaultMessage(options);\n    super(msg);\n    this.name = "AssertionError";\n    this.code = "ERR_ASSERTION";\n    this.actual = options.actual;\n    this.expected = options.expected;\n    this.operator = options.operator;\n    this.generatedMessage = !options.message;\n  }\n}\n\nfunction describe(v) {\n  if (typeof v === "string") return "\'" + v + "\'";\n  if (v === null) return "null";\n  if (v === undefined) return "undefined";\n  if (typeof v === "object") {\n    try {\n      return JSON.stringify(v);\n    } catch {\n      return String(v);\n    }\n  }\n  return String(v);\n}\n\nfunction defaultMessage(o) {\n  if (o.operator === "strictEqual" || o.operator === "equal") return `${describe(o.actual)} ${o.operator === "strictEqual" ? "!==" : "!="} ${describe(o.expected)}`;\n  if (o.operator === "deepStrictEqual") return `Expected values to be strictly deep-equal:\\n  actual: ${describe(o.actual)}\\n  expected: ${describe(o.expected)}`;\n  if (o.operator === "throws") return "Missing expected exception";\n  if (o.operator === "rejects") return "Missing expected rejection";\n  return "The expression evaluated to a falsy value";\n}\n\nexport function ok(value, message) {\n  if (!value) throw new AssertionError({ message, actual: value, expected: true, operator: "ok" });\n}\n\nexport function equal(actual, expected, message) {\n  // loose equality\n  // eslint-disable-next-line eqeqeq\n  if (actual != expected) throw new AssertionError({ message, actual, expected, operator: "equal" });\n}\n\nexport function notEqual(actual, expected, message) {\n  // eslint-disable-next-line eqeqeq\n  if (actual == expected) throw new AssertionError({ message, actual, expected, operator: "notEqual" });\n}\n\nexport function strictEqual(actual, expected, message) {\n  if (!Object.is(actual, expected)) throw new AssertionError({ message, actual, expected, operator: "strictEqual" });\n}\n\nexport function notStrictEqual(actual, expected, message) {\n  if (Object.is(actual, expected)) throw new AssertionError({ message, actual, expected, operator: "notStrictEqual" });\n}\n\nexport function deepEqual(actual, expected, message) {\n  if (!looseDeepEqual(actual, expected)) throw new AssertionError({ message, actual, expected, operator: "deepEqual" });\n}\n\nexport function notDeepEqual(actual, expected, message) {\n  if (looseDeepEqual(actual, expected)) throw new AssertionError({ message, actual, expected, operator: "notDeepEqual" });\n}\n\nexport function deepStrictEqual(actual, expected, message) {\n  if (!deepEqualStrict(actual, expected)) throw new AssertionError({ message, actual, expected, operator: "deepStrictEqual" });\n}\n\nexport function notDeepStrictEqual(actual, expected, message) {\n  if (deepEqualStrict(actual, expected)) throw new AssertionError({ message, actual, expected, operator: "notDeepStrictEqual" });\n}\n\nfunction isObject(v) {\n  return v !== null && typeof v === "object";\n}\n\nfunction deepEqualStrict(a, b) {\n  if (Object.is(a, b)) return true;\n  if (!isObject(a) || !isObject(b)) return false;\n  if (Array.isArray(a) !== Array.isArray(b)) return false;\n  if (a instanceof Date && b instanceof Date) return a.getTime() === b.getTime();\n  if (a instanceof RegExp && b instanceof RegExp) return String(a) === String(b);\n  if (a instanceof Uint8Array && b instanceof Uint8Array) {\n    if (a.length !== b.length) return false;\n    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;\n    return true;\n  }\n  const ka = Object.keys(a).filter((k) => a[k] !== undefined);\n  const kb = Object.keys(b).filter((k) => b[k] !== undefined);\n  if (ka.length !== kb.length) return false;\n  for (const k of ka) {\n    if (!Object.prototype.hasOwnProperty.call(b, k)) return false;\n    if (!deepEqualStrict(a[k], b[k])) return false;\n  }\n  return true;\n}\n\nfunction looseDeepEqual(a, b) {\n  // eslint-disable-next-line eqeqeq\n  if (a == b) return true;\n  if (!isObject(a) || !isObject(b)) return false;\n  const ka = Object.keys(a);\n  const kb = Object.keys(b);\n  if (ka.length !== kb.length) return false;\n  for (const k of ka) {\n    if (!Object.prototype.hasOwnProperty.call(b, k)) return false;\n    if (!looseDeepEqual(a[k], b[k])) return false;\n  }\n  return true;\n}\n\nfunction checkThrows(fn, error, message) {\n  let threw = false;\n  let thrown = null;\n  try {\n    fn();\n  } catch (e) {\n    threw = true;\n    thrown = e;\n  }\n  if (!threw) throw new AssertionError({ message, operator: "throws", expected: error });\n  if (typeof error === "function") {\n    if (!(thrown instanceof error)) throw new AssertionError({ message: message || `Expected error ${error.name}`, actual: thrown, expected: error, operator: "throws" });\n  } else if (error instanceof RegExp) {\n    if (!error.test(String(thrown && thrown.message))) throw new AssertionError({ message: message || `Error message did not match ${error}`, actual: thrown, expected: error, operator: "throws" });\n  } else if (error && typeof error === "object") {\n    for (const k of Object.keys(error)) {\n      if (!deepEqualStrict(thrown && thrown[k], error[k])) throw new AssertionError({ message: message || `Error property ${k} did not match`, actual: thrown, expected: error, operator: "throws" });\n    }\n  }\n}\n\nexport function throws(fn, error, message) {\n  if (typeof error === "string") {\n    message = error;\n    error = undefined;\n  }\n  checkThrows(fn, error, message);\n}\n\nexport function doesNotThrow(fn, error, message) {\n  if (typeof error === "string") {\n    message = error;\n    error = undefined;\n  }\n  try {\n    fn();\n  } catch (e) {\n    throw new AssertionError({ message: message || "Unexpected exception", actual: e, operator: "doesNotThrow" });\n  }\n}\n\nexport async function rejects(fn, error, message) {\n  if (typeof error === "string") {\n    message = error;\n    error = undefined;\n  }\n  let promise;\n  try {\n    promise = typeof fn === "function" ? fn() : fn;\n  } catch (e) {\n    throw new AssertionError({ message: message || "Expected promise rejection", actual: e, operator: "rejects" });\n  }\n  let rejected = false;\n  let reason = null;\n  try {\n    await promise;\n  } catch (e) {\n    rejected = true;\n    reason = e;\n  }\n  if (!rejected) throw new AssertionError({ message: message || "Missing expected rejection", operator: "rejects", expected: error });\n  if (error !== undefined) {\n    if (typeof error === "function") {\n      if (!(reason instanceof error)) throw new AssertionError({ message, actual: reason, expected: error, operator: "rejects" });\n    } else if (error instanceof RegExp) {\n      if (!error.test(String(reason && reason.message))) throw new AssertionError({ message, actual: reason, expected: error, operator: "rejects" });\n    } else if (error && typeof error === "object") {\n      for (const k of Object.keys(error)) {\n        if (!deepEqualStrict(reason && reason[k], error[k])) throw new AssertionError({ message, actual: reason, expected: error, operator: "rejects" });\n      }\n    }\n  }\n}\n\nexport async function doesNotReject(fn, error, message) {\n  const promise = typeof fn === "function" ? fn() : fn;\n  try {\n    await promise;\n  } catch (e) {\n    throw new AssertionError({ message: message || "Unexpected rejection", actual: e, operator: "doesNotReject" });\n  }\n}\n\nexport function fail(message, actual, expected, operator) {\n  if (message instanceof Error) throw message;\n  throw new AssertionError({ message: message || "Failed", actual, expected, operator: operator || "fail" });\n}\n\nexport function ifError(err) {\n  if (err !== null && err !== undefined) throw err;\n}\n\nconst assert = ok;\nassert.ok = ok;\nassert.equal = equal;\nassert.notEqual = notEqual;\nassert.strictEqual = strictEqual;\nassert.notStrictEqual = notStrictEqual;\nassert.deepEqual = deepEqual;\nassert.notDeepEqual = notDeepEqual;\nassert.deepStrictEqual = deepStrictEqual;\nassert.notDeepStrictEqual = notDeepStrictEqual;\nassert.throws = throws;\nassert.doesNotThrow = doesNotThrow;\nassert.rejects = rejects;\nassert.doesNotReject = doesNotReject;\nassert.fail = fail;\nassert.ifError = ifError;\nassert.AssertionError = AssertionError;\nassert.strict = Object.assign((v, m) => strictEqual(v, true, m), assert);\nassert.default = assert;\n\nexport default assert;\n',
      "timers.js": `// src/shims/timers.js - timers wrapping the runtime's global setTimeout/Interval
// plus a setImmediate built on queueMicrotask/setTimeout(..., 0).

export class Timeout {
  constructor(id, clearFn, ref = true) {
    this._id = id;
    this._clear = clearFn;
    this._ref = ref;
  }
  ref() {
    this._ref = true;
    return this;
  }
  unref() {
    this._ref = false;
    return this;
  }
  hasRef() {
    return this._ref;
  }
  refresh() {
    return this;
  }
  [Symbol.toPrimitive]() {
    return this._id;
  }
}

export function setTimeoutShim(callback, delay = 0, ...args) {
  const id = globalThis.setTimeout(() => callback(...args), delay);
  return new Timeout(id, () => globalThis.clearTimeout(id));
}

export function clearTimeoutShim(handle) {
  if (handle instanceof Timeout) handle._clear();
  else if (handle !== null && handle !== undefined) globalThis.clearTimeout(handle);
}

export function setIntervalShim(callback, delay = 0, ...args) {
  const id = globalThis.setInterval(() => callback(...args), delay);
  return new Timeout(id, () => globalThis.clearInterval(id));
}

export function clearIntervalShim(handle) {
  if (handle instanceof Timeout) handle._clear();
  else if (handle !== null && handle !== undefined) globalThis.clearInterval(handle);
}

export function setImmediateShim(callback, ...args) {
  let cancelled = false;
  const id = globalThis.setTimeout(() => {
    if (!cancelled) callback(...args);
  }, 0);
  return new Timeout(id, () => {
    cancelled = true;
    globalThis.clearTimeout(id);
  });
}

export function clearImmediateShim(handle) {
  clearTimeoutShim(handle);
}

export function queueMicrotaskShim(fn) {
  globalThis.queueMicrotask(fn);
}

export const promises = {
  setTimeout(delay = 0, value, options) {
    return new Promise((resolve, reject) => {
      const id = globalThis.setTimeout(() => {
        if (options && options.signal && options.signal.aborted) reject(options.signal.reason || new Error("The operation was aborted"));
        else resolve(value);
      }, delay);
      if (options && options.signal) {
        const onAbort = () => {
          globalThis.clearTimeout(id);
          reject(options.signal.reason || new Error("The operation was aborted"));
        };
        if (options.signal.aborted) onAbort();
        else options.signal.addEventListener("abort", onAbort, { once: true });
      }
    });
  },
  setImmediate(value, options) {
    return new Promise((resolve, reject) => {
      const id = globalThis.setTimeout(() => {
        if (options && options.signal && options.signal.aborted) reject(options.signal.reason || new Error("The operation was aborted"));
        else resolve(value);
      }, 0);
      if (options && options.signal) {
        const onAbort = () => {
          globalThis.clearTimeout(id);
          reject(options.signal.reason || new Error("The operation was aborted"));
        };
        if (options.signal.aborted) onAbort();
        else options.signal.addEventListener("abort", onAbort, { once: true });
      }
    });
  },
  async *setInterval(delay = 0, value, options) {
    const signal = options && options.signal;
    let next = 0;
    while (true) {
      if (signal && signal.aborted) throw signal.reason || new Error("The operation was aborted");
      await new Promise((resolve) => globalThis.setTimeout(resolve, next));
      next = delay;
      if (signal && signal.aborted) throw signal.reason || new Error("The operation was aborted");
      yield value;
    }
  },
};

const timers = {
  setTimeout: setTimeoutShim,
  clearTimeout: clearTimeoutShim,
  setInterval: setIntervalShim,
  clearInterval: clearIntervalShim,
  setImmediate: setImmediateShim,
  clearImmediate: clearImmediateShim,
  queueMicrotask: queueMicrotaskShim,
  promises,
  Timeout,
};

export default timers;
`,
      "timers-promises.js": '// src/shims/timers-promises.js - alias for node:timers/promises.\n\nimport timers from "./timers.js";\n\nexport const { setTimeout, setImmediate, setInterval } = timers.promises;\n\nexport default timers.promises;\n',
      "string_decoder.js": '// src/shims/string_decoder.js - minimal StringDecoder over TextDecoder.\n\nconst NORMALIZE = { utf8: "utf-8", "utf-8": "utf-8", ucs2: "utf-16le", "ucs-2": "utf-16le", utf16le: "utf-16le", "utf-16le": "utf-16le", latin1: "latin1", binary: "latin1", ascii: "ascii", hex: "hex", base64: "base64" };\n\nexport class StringDecoder {\n  constructor(encoding = "utf8") {\n    this.encoding = String(encoding).toLowerCase();\n    const norm = NORMALIZE[this.encoding] || "utf-8";\n    this._decoder = null;\n    if (norm === "utf-8" || norm === "utf-16le" || norm === "latin1" || norm === "ascii") {\n      try {\n        this._decoder = new TextDecoder(norm === "ascii" ? "utf-8" : norm, { fatal: false, ignoreBOM: false });\n      } catch {\n        this._decoder = new TextDecoder("utf-8");\n      }\n    }\n  }\n\n  write(buffer) {\n    const bytes = typeof buffer === "string" ? new TextEncoder().encode(buffer) : buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);\n    if (this._decoder) return this._decoder.decode(bytes, { stream: true });\n    // hex / base64 encodings: no streaming state, decode synchronously.\n    let out = "";\n    for (let i = 0; i < bytes.length; i++) {\n      const b = bytes[i];\n      out += this.encoding === "hex" ? b.toString(16).padStart(2, "0") : b.toString(2).padStart(8, "0");\n    }\n    return out;\n  }\n\n  end(buffer) {\n    if (buffer !== undefined && buffer !== null) {\n      this.write(buffer);\n    }\n    if (this._decoder) return this._decoder.decode();\n    return "";\n  }\n}\n\nexport default StringDecoder;\n',
      "zlib.js": '// src/shims/zlib.js - gzip/gunzip/deflate/inflate over Web CompressionStream / DecompressionStream.\n\nimport { Buffer } from "./buffer.js";\n\nfunction toBytes(data, encoding) {\n  if (typeof data === "string") return new Uint8Array(Buffer.from(data, encoding || "utf8"));\n  if (data instanceof Uint8Array) return data;\n  if (data instanceof ArrayBuffer) return new Uint8Array(data);\n  if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);\n  return new Uint8Array(data || []);\n}\n\nasync function pipeThrough(bytes, TransformCtor, format) {\n  const stream = new Blob([bytes]).stream().pipeThrough(new TransformCtor(format));\n  return new Uint8Array(await new Response(stream).arrayBuffer());\n}\n\nfunction callbackify(promiseFn) {\n  return function (data, options, cb) {\n    if (typeof options === "function") {\n      cb = options;\n      options = undefined;\n    }\n    const p = promiseFn(data, options);\n    if (typeof cb === "function") {\n      p.then(\n        (res) => cb(null, res),\n        (err) => cb(err)\n      );\n      return undefined;\n    }\n    return p;\n  };\n}\n\nexport const gzip = callbackify(async (data) => Buffer.fromBytes(await pipeThrough(toBytes(data), CompressionStream, "gzip")));\nexport const gunzip = callbackify(async (data) => Buffer.fromBytes(await pipeThrough(toBytes(data), DecompressionStream, "gzip")));\nexport const deflate = callbackify(async (data) => Buffer.fromBytes(await pipeThrough(toBytes(data), CompressionStream, "deflate")));\nexport const inflate = callbackify(async (data) => Buffer.fromBytes(await pipeThrough(toBytes(data), DecompressionStream, "deflate")));\nexport const deflateRaw = callbackify(async (data) => Buffer.fromBytes(await pipeThrough(toBytes(data), CompressionStream, "deflate-raw")));\nexport const inflateRaw = callbackify(async (data) => Buffer.fromBytes(await pipeThrough(toBytes(data), DecompressionStream, "deflate-raw")));\nexport const unzip = gunzip;\n\n// Sync variants are not feasible on Web streams; surface a clear error instead of failing opaquely.\nfunction unsupportedSync(name) {\n  return () => {\n    throw new Error(`zlib.${name}: synchronous compression is not supported in the txpm shim; use the async/callback form`);\n  };\n}\nexport const gzipSync = unsupportedSync("gzipSync");\nexport const gunzipSync = unsupportedSync("gunzipSync");\nexport const deflateSync = unsupportedSync("deflateSync");\nexport const inflateSync = unsupportedSync("inflateSync");\n\nexport function createGzip() {\n  return createTransform("gzip", "compress");\n}\nexport function createGunzip() {\n  return createTransform("gzip", "decompress");\n}\nexport function createDeflate() {\n  return createTransform("deflate", "compress");\n}\nexport function createInflate() {\n  return createTransform("deflate", "decompress");\n}\n\n// Minimal stream-like transform: collects chunks and returns a promise for the result.\nfunction createTransform(format, direction) {\n  const chunks = [];\n  let enc = "buffer";\n  const listeners = new Map();\n  return {\n    on(event, listener) {\n      const list = listeners.get(event) || [];\n      list.push(listener);\n      listeners.set(event, list);\n      return this;\n    },\n    once(event, listener) {\n      return this.on(event, listener);\n    },\n    emit(event, ...args) {\n      for (const l of listeners.get(event) || []) l(...args);\n    },\n    setEncoding(encoding) {\n      enc = encoding;\n      return this;\n    },\n    write(chunk) {\n      chunks.push(toBytes(chunk));\n      return true;\n    },\n    end(chunk) {\n      if (chunk !== undefined) chunks.push(toBytes(chunk));\n      const total = chunks.reduce((a, c) => a + c.length, 0);\n      const all = new Uint8Array(total);\n      let off = 0;\n      for (const c of chunks) {\n        all.set(c, off);\n        off += c.length;\n      }\n      const Ctor = direction === "compress" ? CompressionStream : DecompressionStream;\n      pipeThrough(all, Ctor, format)\n        .then((out) => {\n          const buf = Buffer.fromBytes(out);\n          this.emit("data", enc && enc !== "buffer" ? buf.toString(enc) : buf);\n          this.emit("end");\n        })\n        .catch((err) => this.emit("error", err));\n      return this;\n    },\n  };\n}\n\nconst zlib = {\n  gzip,\n  gunzip,\n  deflate,\n  inflate,\n  deflateRaw,\n  inflateRaw,\n  unzip,\n  gzipSync,\n  gunzipSync,\n  deflateSync,\n  inflateSync,\n  createGzip,\n  createGunzip,\n  createDeflate,\n  createInflate,\n  constants: {\n    Z_NO_FLUSH: 0,\n    Z_SYNC_FLUSH: 2,\n    Z_FINISH: 4,\n    Z_DEFAULT_COMPRESSION: -1,\n    Z_BEST_SPEED: 1,\n    Z_BEST_COMPRESSION: 9,\n  },\n};\n\nexport default zlib;\n',
      "stream.js": '// src/shims/stream.js - lightweight Readable / Writable / Transform / PassThrough\n// / pipeline bridging EventEmitter + Web Streams.\n\nimport { EventEmitter } from "./events.js";\n\nexport class Readable extends EventEmitter {\n  constructor(options = {}) {\n    super();\n    this.readable = true;\n    this.destroyed = false;\n    this._objectMode = !!options.objectMode;\n    this._encoding = null;\n    this._queue = [];\n    this._ended = false;\n    this._flowing = false;\n    this._endedEmitted = false;\n    this._endCallbacks = [];\n  }\n\n  on(event, listener) {\n    super.on(event, listener);\n    if (event === "data") {\n      this._flowing = true;\n      queueMicrotask(() => {\n        this._drain();\n        if (this._ended && this._queue.length === 0 && !this._endedEmitted) this._emitEnd();\n      });\n    }\n    return this;\n  }\n\n  _push(chunk) {\n    if (this.destroyed) return false;\n    if (chunk === null) {\n      this._ended = true;\n      if (this._flowing) {\n        if (this._queue.length === 0) this._emitEnd();\n      } else if (this._hasConsumer()) {\n        queueMicrotask(() => {\n          if (this._ended && this._queue.length === 0) this._emitEnd();\n        });\n      }\n      return false;\n    }\n    const value = this._encoding && chunk instanceof Uint8Array ? new TextDecoder(this._encoding).decode(chunk) : chunk;\n    this._queue.push(value);\n    if (this._flowing) this._drain();\n    return true;\n  }\n\n  _hasConsumer() {\n    return this.listenerCount("data") > 0 || this.listenerCount("end") > 0 || this.listenerCount("readable") > 0;\n  }\n\n  _emitEnd() {\n    if (this._endedEmitted) return;\n    this._endedEmitted = true;\n    this.readable = false;\n    this.emit("end");\n    this.emit("close");\n    for (const cb of this._endCallbacks) cb();\n    this._endCallbacks = [];\n  }\n\n  _drain() {\n    while (this._flowing && this._queue.length) {\n      const chunk = this._queue.shift();\n      this.emit("data", chunk);\n    }\n    if (this._flowing && this._ended && this._queue.length === 0) this._emitEnd();\n  }\n\n  setEncoding(encoding) {\n    this._encoding = encoding || "utf8";\n    return this;\n  }\n\n  pause() {\n    this._flowing = false;\n    return this;\n  }\n\n  resume() {\n    this._flowing = true;\n    queueMicrotask(() => this._drain());\n    return this;\n  }\n\n  read() {\n    if (!this._queue.length) return null;\n    return this._queue.shift();\n  }\n\n  isPaused() {\n    return !this._flowing;\n  }\n\n  pipe(dest) {\n    this.on("data", (chunk) => dest.write(chunk));\n    let ended = false;\n    const finish = () => {\n      if (ended) return;\n      ended = true;\n      if (typeof dest.end === "function") dest.end();\n      else if (typeof dest.emit === "function") dest.emit("finish");\n    };\n    this.on("end", finish);\n    // If the source already ended before the listener was attached, finish now.\n    if (this._ended && this._queue.length === 0 && this._endedEmitted) queueMicrotask(finish);\n    this.resume();\n    return dest;\n  }\n\n  destroy(err) {\n    this.destroyed = true;\n    this.readable = false;\n    if (err) this.emit("error", err);\n    this.emit("close");\n  }\n\n  async *[Symbol.asyncIterator]() {\n    // Drain queued chunks first, then wait for future pushes/end.\n    const queue = [];\n    let ended = this._ended && this._queue.length === 0;\n    const onData = (chunk) => queue.push(chunk);\n    const onEnd = () => {\n      ended = true;\n    };\n    this.on("data", onData);\n    this.on("end", onEnd);\n    if (this._queue.length) {\n      const initial = this._queue.splice(0);\n      for (const c of initial) yield c;\n    }\n    if (this._ended && !this._endedEmitted) this._emitEnd();\n    while (true) {\n      while (queue.length) yield queue.shift();\n      if (ended || this.destroyed) break;\n      await new Promise((r) => setTimeout(r, 0));\n    }\n    this.off("data", onData);\n    this.off("end", onEnd);\n  }\n}\n\nReadable.from = function (iterable) {\n  const r = new Readable();\n  (async () => {\n    try {\n      for await (const item of iterable) r._push(item);\n      r._push(null);\n    } catch (err) {\n      r.emit("error", err);\n    }\n  })();\n  return r;\n};\n\nexport class Writable extends EventEmitter {\n  constructor(options = {}) {\n    super();\n    this.writable = true;\n    this.writableEnded = false;\n    this.writableFinished = false;\n    this.destroyed = false;\n    this._write = options.write || ((chunk, enc, cb) => cb());\n    this._final = options.final || ((cb) => cb());\n  }\n\n  write(chunk, encoding, cb) {\n    if (typeof encoding === "function") {\n      cb = encoding;\n      encoding = undefined;\n    }\n    if (this.writableEnded || this.destroyed) {\n      const err = new Error("write after end");\n      if (typeof cb === "function") cb(err);\n      this.emit("error", err);\n      return false;\n    }\n    try {\n      const result = this._write(chunk, encoding, (err) => {\n        if (err) this.emit("error", err);\n        else if (typeof cb === "function") cb();\n      });\n      if (result && typeof result.then === "function") {\n        result.then(\n          () => {\n            if (typeof cb === "function") cb();\n          },\n          (err) => {\n            this.emit("error", err);\n            if (typeof cb === "function") cb(err);\n          }\n        );\n      }\n      return true;\n    } catch (err) {\n      this.emit("error", err);\n      if (typeof cb === "function") cb(err);\n      return false;\n    }\n  }\n\n  end(chunk, encoding, cb) {\n    if (typeof chunk === "function") {\n      cb = chunk;\n      chunk = undefined;\n    }\n    if (typeof encoding === "function") {\n      cb = encoding;\n      encoding = undefined;\n    }\n    if (chunk !== undefined) this.write(chunk, encoding);\n    this.writableEnded = true;\n    this.writable = false;\n    try {\n      const res = this._final((err) => {\n        if (err) this.emit("error", err);\n        this.writableFinished = true;\n        this.emit("finish");\n        this.emit("close");\n        if (typeof cb === "function") cb(err || null);\n      });\n      if (res && typeof res.then === "function") {\n        res.then(() => {\n          if (!this.writableFinished) {\n            this.writableFinished = true;\n            this.emit("finish");\n            this.emit("close");\n            if (typeof cb === "function") cb();\n          }\n        });\n      }\n    } catch (err) {\n      this.emit("error", err);\n      if (typeof cb === "function") cb(err);\n    }\n    return this;\n  }\n\n  destroy(err) {\n    this.destroyed = true;\n    this.writable = false;\n    if (err) this.emit("error", err);\n    this.emit("close");\n  }\n\n  cork() {}\n  uncork() {}\n  setDefaultEncoding() {\n    return this;\n  }\n}\n\nexport class Transform extends EventEmitter {\n  constructor(options = {}) {\n    super();\n    this.readable = true;\n    this.writable = true;\n    this._transform = options.transform || ((chunk, enc, cb) => cb(null, chunk));\n    this._flush = options.flush || ((cb) => cb());\n    this._ended = false;\n  }\n\n  write(chunk, encoding, cb) {\n    if (typeof encoding === "function") {\n      cb = encoding;\n      encoding = undefined;\n    }\n    try {\n      const res = this._transform(chunk, encoding, (err, data) => {\n        if (err) {\n          this.emit("error", err);\n          if (typeof cb === "function") cb(err);\n          return;\n        }\n        if (data !== undefined && data !== null) this.emit("data", data);\n        if (typeof cb === "function") cb();\n      });\n      if (res && typeof res.then === "function") {\n        res.then((data) => {\n          if (data !== undefined && data !== null) this.emit("data", data);\n          if (typeof cb === "function") cb();\n        }, (err) => {\n          this.emit("error", err);\n          if (typeof cb === "function") cb(err);\n        });\n      }\n    } catch (err) {\n      this.emit("error", err);\n      if (typeof cb === "function") cb(err);\n    }\n    return true;\n  }\n\n  end(chunk, encoding, cb) {\n    if (typeof chunk === "function") {\n      cb = chunk;\n      chunk = undefined;\n    }\n    if (chunk !== undefined) this.write(chunk, encoding);\n    this._flush((err, data) => {\n      if (data !== undefined && data !== null) this.emit("data", data);\n      this.readable = false;\n      this.writable = false;\n      this.emit("end");\n      this.emit("finish");\n      this.emit("close");\n      if (typeof cb === "function") cb(err || null);\n    });\n    return this;\n  }\n\n  pipe(dest) {\n    this.on("data", (chunk) => dest.write(chunk));\n    this.on("end", () => {\n      if (typeof dest.end === "function") dest.end();\n    });\n    return dest;\n  }\n\n  destroy(err) {\n    this.destroyed = true;\n    this.readable = false;\n    this.writable = false;\n    if (err) this.emit("error", err);\n    this.emit("close");\n  }\n\n  on(event, listener) {\n    super.on(event, listener);\n    if (event === "data") this._hasDataListener = true;\n    return this;\n  }\n}\n\nexport class PassThrough extends Transform {\n  constructor() {\n    super({ transform(chunk, enc, cb) { cb(null, chunk); } });\n  }\n}\n\nexport function pipeline(...streams) {\n  const cb = typeof streams[streams.length - 1] === "function" ? streams.pop() : null;\n  const done = (err) => {\n    if (typeof cb === "function") cb(err || null);\n    return err || null;\n  };\n  let current = streams[0];\n  for (let i = 1; i < streams.length; i++) {\n    const next = streams[i];\n    current.on("error", (err) => done(err));\n    current.pipe(next);\n    current = next;\n  }\n  // If all streams emit end/finish, call done.\n  const last = streams[streams.length - 1];\n  let finished = false;\n  const finish = () => {\n    if (finished) return;\n    finished = true;\n    done(null);\n  };\n  if (last && typeof last.on === "function") {\n    last.on("finish", finish);\n    last.on("end", finish);\n    last.on("close", finish);\n  }\n  return last;\n}\n\nexport function finished(stream, cb) {\n  let called = false;\n  const done = (err) => {\n    if (called) return;\n    called = true;\n    if (typeof cb === "function") cb(err || null);\n  };\n  stream.on("end", () => done(null));\n  stream.on("finish", () => done(null));\n  stream.on("close", () => done(null));\n  stream.on("error", (err) => done(err));\n}\n\nexport const Stream = Readable;\nexport const Duplex = Transform;\n\nconst stream = { Readable, Writable, Transform, PassThrough, pipeline, finished, Stream, Duplex };\nexport default stream;\n',
      "child_process.js": '// src/shims/child_process.js - minimal spawn / execFile wrapper over tjs.spawn.\n\nimport { EventEmitter } from "./events.js";\nimport { Buffer } from "./buffer.js";\n\nfunction normalizeArgs(command, args, options) {\n  if (Array.isArray(command)) {\n    options = args || {};\n    args = command.slice(1);\n    command = command[0];\n  } else if (args && !Array.isArray(args)) {\n    options = args;\n    args = [];\n  }\n  return { command, args: args || [], options: options || {} };\n}\n\nexport function spawn(command, args, options) {\n  const norm = normalizeArgs(command, args, options);\n  const opts = norm.options;\n  const shell = !!opts.shell;\n  const stdio = opts.stdio || "pipe";\n  const stdinOpt = Array.isArray(stdio) ? stdio[0] : stdio;\n  const stdoutOpt = Array.isArray(stdio) ? stdio[1] : stdio;\n  const stderrOpt = Array.isArray(stdio) ? stdio[2] : stdio;\n\n  let argv;\n  if (shell && tjs.env.OS === "Windows_NT") argv = ["cmd.exe", "/d", "/s", "/c", [norm.command, ...norm.args].join(" ")];\n  else if (shell) argv = ["/bin/sh", "-c", [norm.command, ...norm.args].join(" ")];\n  else argv = [norm.command, ...norm.args];\n\n  const spawnOpts = { cwd: opts.cwd || undefined, env: opts.env || undefined };\n  if (stdoutOpt === "pipe" || stdoutOpt === undefined) spawnOpts.stdout = "pipe";\n  else if (stdoutOpt === "inherit") spawnOpts.stdout = "inherit";\n  else if (stdoutOpt === "ignore") spawnOpts.stdout = "ignore";\n  if (stderrOpt === "pipe" || stderrOpt === undefined) spawnOpts.stderr = "pipe";\n  else if (stderrOpt === "inherit") spawnOpts.stderr = "inherit";\n  else if (stderrOpt === "ignore") spawnOpts.stderr = "ignore";\n\n  const child = new EventEmitter();\n  child.pid = undefined;\n  child.killed = false;\n  child.exitCode = null;\n  child.signalCode = null;\n  child.stdin = makeStdin();\n  child.stdout = makeReadable();\n  child.stderr = makeReadable();\n  child.spawnargs = argv;\n\n  let native;\n  try {\n    native = tjs.spawn(argv, spawnOpts);\n  } catch (err) {\n    queueMicrotask(() => child.emit("error", err));\n    return child;\n  }\n  child._native = native;\n  child.pid = native.pid;\n\n  if (native.stdout) forward(native.stdout, child.stdout, opts.encoding);\n  if (native.stderr) forward(native.stderr, child.stderr, opts.encoding);\n\n  native\n    .wait()\n    .then((status) => {\n      child.exitCode = status && typeof status.exit_status === "number" ? status.exit_status : 0;\n      child.signalCode = status ? status.term_signal : null;\n      if (child.stdout) child.stdout._push(null);\n      if (child.stderr) child.stderr._push(null);\n      child.emit("exit", child.exitCode, child.signalCode);\n      child.emit("close", child.exitCode, child.signalCode);\n    })\n    .catch((err) => child.emit("error", err));\n\n  child.kill = (signal) => {\n    child.killed = true;\n    try {\n      native.kill(signal);\n    } catch {\n      // ignore\n    }\n    return true;\n  };\n\n  return child;\n}\n\nfunction forward(stream, target, encoding) {\n  (async () => {\n    try {\n      const reader = stream.getReader();\n      while (true) {\n        const { done, value } = await reader.read();\n        if (done) break;\n        const chunk = value instanceof Uint8Array ? value : new Uint8Array(value);\n        target._push(Buffer.fromBytes(chunk));\n      }\n    } catch (err) {\n      target.emit("error", err);\n    }\n  })();\n}\n\nfunction makeReadable() {\n  const r = new EventEmitter();\n  r._queue = [];\n  r._ended = false;\n  r._flowing = false;\n  r.setEncoding = (enc) => {\n    r._encoding = enc;\n    return r;\n  };\n  r._push = (chunk) => {\n    if (chunk === null) {\n      r._ended = true;\n      if (r._flowing || r._queue.length === 0) {\n        r.emit("end");\n        r.emit("close");\n      }\n      return false;\n    }\n    const value = r._encoding && chunk instanceof Uint8Array ? new TextDecoder(r._encoding).decode(chunk) : chunk;\n    r._queue.push(value);\n    if (r._flowing) drain(r);\n    return true;\n  };\n  r.on = (event, fn) => {\n    EventEmitter.prototype.on.call(r, event, fn);\n    if (event === "data") {\n      r._flowing = true;\n      queueMicrotask(() => drain(r));\n    }\n    return r;\n  };\n  r.pipe = (dest) => {\n    r.on("data", (c) => dest.write(c));\n    r.on("end", () => dest.end && dest.end());\n    return dest;\n  };\n  r[Symbol.asyncIterator] = async function* () {\n    const queue = [];\n    const onData = (c) => queue.push(c);\n    r.on("data", onData);\n    while (true) {\n      while (queue.length) yield queue.shift();\n      if (r._ended) break;\n      await new Promise((res) => setTimeout(res, 0));\n    }\n    r.off("data", onData);\n  };\n  return r;\n}\n\nfunction drain(r) {\n  while (r._flowing && r._queue.length) r.emit("data", r._queue.shift());\n  if (r._ended) {\n    r.emit("end");\n    r.emit("close");\n  }\n}\n\nfunction makeStdin() {\n  const writerHolder = { writer: null, closed: false };\n  return {\n    write(chunk, encoding) {\n      try {\n        const bytes = typeof chunk === "string" ? new TextEncoder().encode(chunk) : chunk instanceof Uint8Array ? chunk : new Uint8Array(chunk);\n        // tjs.spawn child stdin is not exposed as a writable stream on this build;\n        // write() is kept as a no-op-compatible stub so callers do not crash.\n        void bytes;\n      } catch {\n        // ignore\n      }\n      return true;\n    },\n    end() {\n      writerHolder.closed = true;\n    },\n    on() {\n      return this;\n    },\n    once() {\n      return this;\n    },\n  };\n}\n\nexport function execFile(file, args, options, callback) {\n  if (typeof args === "function") {\n    callback = args;\n    args = [];\n    options = {};\n  } else if (typeof options === "function") {\n    callback = options;\n    options = {};\n  }\n  args = args || [];\n  options = options || {};\n  const child = spawn(file, args, { ...options, stdio: ["ignore", "pipe", "pipe"] });\n  const outChunks = [];\n  const errChunks = [];\n  let done = false;\n  const finish = (err, stdout, stderr) => {\n    if (done) return;\n    done = true;\n    if (typeof callback === "function") callback(err, stdout, stderr);\n  };\n  child.stdout.on("data", (c) => outChunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)));\n  child.stderr.on("data", (c) => errChunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)));\n  child.on("error", (err) => finish(err, Buffer.concat(outChunks), Buffer.concat(errChunks)));\n  child.on("close", (code) => {\n    const stdout = Buffer.concat(outChunks);\n    const stderr = Buffer.concat(errChunks);\n    if (code === 0) return finish(null, stdout, stderr);\n    const err = new Error(execErrorMessage(file, code, stderr));\n    err.code = code;\n    err.stdout = stdout;\n    err.stderr = stderr;\n    finish(err, stdout, stderr);\n  });\n  return child;\n}\n\nfunction execErrorMessage(file, code, stderr) {\n  const detail = stderr && stderr.toString ? stderr.toString("utf8").trim() : "";\n  return detail ? `${file} exited with code ${code}: ${detail}` : `${file} exited with code ${code}`;\n}\n\nexport function exec(command, options, callback) {\n  if (typeof options === "function") {\n    callback = options;\n    options = {};\n  }\n  return execFile(command, [], { ...(options || {}), shell: true }, callback);\n}\n\nexport function execFileSync(file, args, options) {\n  throw new Error("child_process.execFileSync: synchronous spawn is not supported in the txpm shim; use execFile()");\n}\n\nconst childProcess = { spawn, execFile, exec, execFileSync };\nexport default childProcess;\n',
      "tty.js": '// src/shims/tty.js - tty detection + minimal ReadStream/WriteStream wrappers.\n\nexport function isatty(fd) {\n  if (fd === 0) return !!(tjs.stdin && tjs.stdin.isTerminal);\n  if (fd === 1) return !!(tjs.stdout && tjs.stdout.isTerminal);\n  if (fd === 2) return !!(tjs.stderr && tjs.stderr.isTerminal);\n  return false;\n}\n\nfunction dims() {\n  let cols = 0;\n  let rows = 0;\n  try {\n    cols = (tjs.stdout && tjs.stdout.width) || 0;\n    rows = (tjs.stdout && tjs.stdout.height) || 0;\n  } catch {\n    // width/height throw when stdout is not a terminal\n  }\n  if (!cols) cols = (tjs.env.COLUMNS && parseInt(tjs.env.COLUMNS, 10)) || 80;\n  if (!rows) rows = (tjs.env.LINES && parseInt(tjs.env.LINES, 10)) || 24;\n  return { columns: cols, rows };\n}\n\nexport class WriteStream {\n  constructor(fd = 1) {\n    this.fd = fd;\n    this.isTTY = isatty(fd);\n    this.columns = dims().columns;\n    this.rows = dims().rows;\n  }\n  write(chunk) {\n    const text = typeof chunk === "string" ? chunk : new TextDecoder().decode(chunk instanceof Uint8Array ? chunk : new Uint8Array(chunk));\n    if (this.fd === 2) console.error(text.replace(/\\n$/, ""));\n    else console.log(text.replace(/\\n$/, ""));\n    return true;\n  }\n  end(chunk) {\n    if (chunk !== undefined) this.write(chunk);\n  }\n  on() {}\n  once() {}\n  emit() {}\n  cork() {}\n  uncork() {}\n  setDefaultEncoding() {}\n}\n\nexport class ReadStream {\n  constructor(fd = 0) {\n    this.fd = fd;\n    this.isTTY = isatty(fd);\n    this.columns = dims().columns;\n    this.rows = dims().rows;\n    this._reader = null;\n  }\n  setRawMode(mode) {\n    try {\n      if (tjs.stdin && typeof tjs.stdin.setRawMode === "function") tjs.stdin.setRawMode(!!mode);\n    } catch {\n      // ignore\n    }\n    return this;\n  }\n  resume() {}\n  pause() {}\n  setEncoding() {}\n  on() {}\n  once() {}\n  emit() {}\n  async *[Symbol.asyncIterator]() {\n    if (!tjs.stdin || typeof tjs.stdin.getReader !== "function") return;\n    const reader = tjs.stdin.getReader();\n    const dec = new TextDecoder();\n    try {\n      while (true) {\n        const { done, value } = await reader.read();\n        if (done) break;\n        if (value) yield dec.decode(value, { stream: true });\n      }\n    } finally {\n      try {\n        reader.releaseLock();\n      } catch {\n        // ignore\n      }\n    }\n  }\n}\n\nexport default { isatty, ReadStream, WriteStream };\n',
      "readline.js": '// src/shims/readline.js - createInterface(), question() and async line iteration\n// over tjs.stdin using getReader() + TextDecoder.\n\nimport { EventEmitter } from "./events.js";\n\nfunction splitLines(text, partial) {\n  const combined = partial + text;\n  const lines = combined.split(/\\r?\\n/);\n  const rest = lines.pop() || "";\n  return { lines, rest };\n}\n\nexport function createInterface(options = {}) {\n  const input = options.input || tjs.stdin;\n  const output = options.output || tjs.stdout;\n  const promptText = typeof options.prompt === "string" ? options.prompt : "> ";\n  const rl = new EventEmitter();\n  rl.closed = false;\n  rl.line = "";\n  rl.cursor = 0;\n  rl._buffer = "";\n  rl._queue = [];\n  rl._waiters = [];\n  rl._pendingQuestions = [];\n  rl._eof = false;\n  rl._started = false;\n\n  const pushLine = (line) => {\n    rl.line = "";\n    if (rl._waiters.length) {\n      rl._waiters.shift()(line);\n    } else {\n      rl._queue.push(line);\n    }\n    rl.emit("line", line);\n  };\n\n  const start = () => {\n    if (rl._started) return;\n    rl._started = true;\n    if (!input || typeof input.getReader !== "function") {\n      // No readable stdin: behave like an immediately-empty interface.\n      rl._eof = true;\n      queueMicrotask(() => rl.close());\n      return;\n    }\n    (async () => {\n      const reader = input.getReader();\n      const dec = new TextDecoder();\n      try {\n        while (!rl.closed) {\n          const { done, value } = await reader.read();\n          if (done) break;\n          if (value === undefined || value === null) continue;\n          const text = typeof value === "string" ? value : dec.decode(value, { stream: true });\n          const { lines, rest } = splitLines(text, rl._buffer);\n          for (const line of lines) {\n            if (rl.closed) break;\n            if (rl._pendingQuestions.length) {\n              const q = rl._pendingQuestions.shift();\n              q(line);\n            } else {\n              pushLine(line);\n            }\n          }\n          rl._buffer = rest;\n          if (rl._pendingQuestions.length && lines.length) {\n            // handled above\n          }\n        }\n        // Flush a trailing partial line (no newline at EOF).\n        if (rl._buffer) {\n          const line = rl._buffer;\n          rl._buffer = "";\n          if (rl._pendingQuestions.length) rl._pendingQuestions.shift()(line);\n          else pushLine(line);\n        }\n      } catch (err) {\n        rl.emit("error", err);\n      } finally {\n        rl._eof = true;\n        rl.emit("close");\n        rl.closed = true;\n        while (rl._waiters.length) {\n          const w = rl._waiters.shift();\n          w(null);\n        }\n      }\n    })();\n  };\n\n  rl.question = (query, callback) => {\n    if (typeof query === "string") rl._write(query);\n    if (rl.closed) {\n      if (typeof callback === "function") callback(null);\n      return;\n    }\n    if (rl._queue.length) {\n      const line = rl._queue.shift();\n      if (typeof callback === "function") queueMicrotask(() => callback(line));\n      return;\n    }\n    start();\n    rl._waiters.push((line) => {\n      if (typeof callback === "function") callback(line);\n    });\n  };\n\n  rl.prompt = () => {\n    rl._write(promptText);\n  };\n\n  rl.setPrompt = (text) => {\n    rl._prompt = text;\n    return rl;\n  };\n\n  rl._write = (text) => {\n    try {\n      if (output && typeof output.write === "function") output.write(text);\n      else if (output && output.getWriter) {\n        const w = output.getWriter();\n        w.write(new TextEncoder().encode(text)).then(() => w.releaseLock()).catch(() => {});\n      } else {\n        console.log(text.replace(/\\n$/, ""));\n      }\n    } catch {\n      // ignore output failures\n    }\n  };\n\n  rl.write = (text) => {\n    const { lines, rest } = splitLines(String(text), rl._buffer);\n    for (const line of lines) pushLine(line);\n    rl._buffer = rest;\n    return true;\n  };\n\n  rl.pause = () => rl;\n  rl.resume = () => {\n    start();\n    return rl;\n  };\n\n  rl.close = () => {\n    if (rl.closed) return;\n    rl.closed = true;\n    rl.emit("close");\n    while (rl._waiters.length) rl._waiters.shift()(null);\n  };\n\n  rl[Symbol.asyncIterator] = () => {\n    start();\n    return {\n      async next() {\n        if (rl._queue.length) return { value: rl._queue.shift(), done: false };\n        if (rl._eof || rl.closed) return { value: undefined, done: true };\n        return await new Promise((resolve) => {\n          rl._waiters.push((line) => {\n            if (line === null) resolve({ value: undefined, done: true });\n            else resolve({ value: line, done: false });\n          });\n        });\n      },\n      async return() {\n        rl.close();\n        return { value: undefined, done: true };\n      },\n      [Symbol.asyncIterator]() {\n        return this;\n      },\n    };\n  };\n\n  if (!options.terminal && input && typeof input.getReader === "function") {\n    // Start lazily when iterated or questioned; also allow immediate event use.\n  }\n  return rl;\n}\n\nexport function question(query, options = {}) {\n  const rl = createInterface({ input: options.input, output: options.output, terminal: false });\n  return new Promise((resolve) => {\n    rl.question(query, (answer) => {\n      rl.close();\n      resolve(answer);\n    });\n  });\n}\n\nexport const promises = { question };\n\nconst readline = { createInterface, question, promises, Interface: Object };\nexport default readline;\n',
      "set-immediate.js": '// src/shims/set-immediate.js - global setImmediate/clearImmediate provider.\n\nimport { setImmediateShim, clearImmediateShim } from "./timers.js";\n\nexport const setImmediate = setImmediateShim;\nexport const clearImmediate = clearImmediateShim;\n\nexport default setImmediateShim;\n',
      "bin-exec.js": `// src/shims/bin-exec.js - lazy shim launcher for node_modules/.bin wrappers.
// Invoked as: tjs run <shimsDir>/bin-exec.js <target.js> [...args]
// Crawls the target's relative import graph and injects only the node:* aliases
// and Node-only globals that are actually used.

import path from "tjs:path";

const target = tjs.args[3];
const rest = tjs.args.slice(4);
if (!target) {
  console.error("txpm bin-exec: missing target script");
  tjs.exit(1);
}

const shimsDir = import.meta.dirname;
const SHIM_FILES = {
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
const GLOBAL_FILES = { process: "process.js", Buffer: "buffer.js", setImmediate: "set-immediate.js" };
const BUILTINS = new Set([
  "fs", "path", "os", "process", "buffer", "events", "util", "crypto",
  "assert", "async_hooks", "child_process", "cluster", "console", "constants", "dgram", "diagnostics_channel", "dns", "domain",
  "http", "http2", "https", "inspector", "module", "net", "perf_hooks", "punycode", "querystring", "readline", "repl",
  "stream", "stream/promises", "string_decoder", "sys", "timers", "tls", "trace_events", "tty", "url", "v8", "vm", "worker_threads", "zlib",
  "timers/promises",
]);

const dec = new TextDecoder();

async function exists(p) {
  try {
    await tjs.stat(p);
    return true;
  } catch {
    return false;
  }
}

async function resolveRel(fromFile, spec) {
  const clean = spec.split(/[?#]/)[0];
  if (!clean.startsWith(".")) return null;
  const base = path.resolve(path.dirname(fromFile), clean);
  for (const cand of [base, base + ".js", base + ".mjs", base + ".cjs", path.join(base, "index.js"), path.join(base, "index.mjs")]) {
    if (await exists(cand)) return cand;
  }
  return null;
}

const imports = {};
const globals = new Set();

// ---- tiny comment/string-aware scanner (mirrors src/lexer.js behavior) ----
function scan(src) {
  // blank out comments and string contents but keep import specifiers
  let keep = "";
  let bare = "";
  let i = 0;
  const n = src.length;
  while (i < n) {
    const c = src[i];
    if (c === "/" && src[i + 1] === "/") {
      let j = i + 2;
      while (j < n && src[j] !== "\\n") j++;
      keep += " ".repeat(j - i);
      bare += " ".repeat(j - i);
      i = j;
      continue;
    }
    if (c === "/" && src[i + 1] === "*") {
      let j = src.indexOf("*/", i + 2);
      j = j === -1 ? n : j + 2;
      keep += " ".repeat(j - i);
      bare += " ".repeat(j - i);
      i = j;
      continue;
    }
    if (c === '"' || c === "'" || c === "\`") {
      let j = i + 1;
      while (j < n) {
        const d = src[j];
        if (d === "\\\\") {
          j += 2;
          continue;
        }
        if (d === c) {
          j++;
          break;
        }
        j++;
      }
      const lit = src.slice(i, j);
      keep += lit;
      bare += " ".repeat(lit.length);
      i = j;
      continue;
    }
    keep += c;
    bare += c;
    i++;
  }
  return { keep, bare };
}

const RE_BUILTIN = /(?:from\\s+|import\\s*\\(\\s*|import\\s+|require\\s*\\(\\s*)(["'])([^"'\\n]+)\\1/g;

async function crawl(file) {
  if (visited.has(file)) return;
  visited.add(file);
  let src;
  try {
    src = dec.decode(await tjs.readFile(file));
  } catch {
    return;
  }
  const { keep, bare } = scan(src);
  let m;
  RE_BUILTIN.lastIndex = 0;
  while ((m = RE_BUILTIN.exec(keep))) {
    const spec = m[2];
    let mod = null;
    if (spec.startsWith("node:")) mod = spec.slice(5);
    else if (BUILTINS.has(spec)) mod = spec;
    if (mod && SHIM_FILES[mod]) {
      const url = "file:///" + path.join(shimsDir, SHIM_FILES[mod]).replace(/\\\\/g, "/");
      imports["node:" + mod] = url;
      imports[mod] = url;
    }
    if (spec.startsWith(".")) {
      const next = await resolveRel(file, spec);
      if (next) await crawl(next);
    }
  }
  for (const g of Object.keys(GLOBAL_FILES)) {
    const re = new RegExp("(^|[^\\\\w$.])" + g + "([^\\\\w$]|$)");
    if (re.test(bare)) globals.add(g);
  }
}

const visited = new Set();
await crawl(path.resolve(target));

if (Object.keys(imports).length) tjs.setImportMap({ imports });

if (globals.size) {
  globalThis.__txpmArgv = [tjs.exePath, target, ...rest];
  for (const g of globals) {
    const mod = await import("file:///" + path.join(shimsDir, GLOBAL_FILES[g]).replace(/\\\\/g, "/"));
    globalThis[g] = mod.default !== undefined ? mod.default : mod;
  }
}

await import("file:///" + target.replace(/\\\\/g, "/"));
`
    };
  }
});

// src/shimhost.js
var shimhost_exports = {};
__export(shimhost_exports, {
  GLOBAL_SHIMS: () => GLOBAL_SHIMS,
  SHIM_FILES: () => SHIM_FILES,
  buildRunConfig: () => buildRunConfig,
  describeNeeds: () => describeNeeds,
  detectNeeds: () => detectNeeds,
  ensureShims: () => ensureShims,
  hasShim: () => hasShim,
  loadCustomShims: () => loadCustomShims,
  resolveShimPath: () => resolveShimPath,
  shimsDir: () => shimsDir,
  spawnWithShims: () => spawnWithShims,
  tjsBinary: () => tjsBinary
});
function shimsDir() {
  return path.join(tjs.homeDir, ".txpm", "shims");
}
function normalizeShimKey(key) {
  return String(key).trim().replace(/^node:/, "");
}
async function loadCustomShims(cwd = tjs.cwd) {
  const out2 = /* @__PURE__ */ new Map();
  const pkgPath = path.join(cwd, "package.json");
  const cfgPath = path.join(cwd, "txpm.build.json");
  const addFrom = async (file, shims, label) => {
    if (!shims || typeof shims !== "object") return;
    for (const [rawKey, rawVal] of Object.entries(shims)) {
      if (typeof rawVal !== "string" || !rawVal.trim()) continue;
      const mod = normalizeShimKey(rawKey);
      const abs = /^https?:\/\//i.test(rawVal) ? rawVal : path.resolve(cwd, rawVal);
      if (!/^https?:\/\//i.test(rawVal) && !await exists(abs)) {
        throw new TxpmError(`${label}: custom shim for "${rawKey}" not found: ${abs}`);
      }
      out2.set(mod, abs);
    }
  };
  if (await exists(pkgPath)) {
    try {
      const pkg = JSON.parse(await readText(pkgPath));
      if (pkg.txpm && pkg.txpm.shims) await addFrom(pkgPath, pkg.txpm.shims, "package.json#txpm.shims");
    } catch (e) {
      if (e && e.name === "TxpmError") throw e;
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
  return out2;
}
function hasShim(name, custom = null) {
  if (custom && custom.has(name)) return true;
  return Object.prototype.hasOwnProperty.call(SHIM_FILES, name);
}
function resolveShimPath(name, custom = null) {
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
async function tjsBinary() {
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
    }
  }
  return candidates[0];
}
async function ensureShims() {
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
  const parts = spec.split("/");
  const name = spec.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0];
  const sub = spec.startsWith("@") ? parts.slice(2).join("/") : parts.slice(1).join("/");
  const pkgDir = path.join(cwd, "node_modules", ...name.split("/"));
  const pkgJsonPath = path.join(pkgDir, "package.json");
  if (!await exists(pkgJsonPath)) return null;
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
async function detectNeeds(filePath, cwd = tjs.cwd, custom = null) {
  const modules = /* @__PURE__ */ new Set();
  const globals = /* @__PURE__ */ new Set();
  const seen = /* @__PURE__ */ new Set();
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
      else if (NODE_BUILTINS.has(spec) || SHIM_FILES[spec] || custom && custom.has(spec)) builtin = spec;
      else {
        const slash = spec.indexOf("/");
        if (slash !== -1) {
          const parent = spec.slice(0, slash);
          if (SHIM_FILES[spec] || NODE_BUILTINS.has(parent) || custom && custom.has(spec)) builtin = spec;
        }
      }
      if (builtin) {
        if (SHIM_FILES[builtin] || custom && custom.has(builtin)) modules.add(builtin);
        continue;
      }
      if (spec.startsWith(".")) {
        const target = await resolveImportFile(file, spec);
        if (target && !seen.has(target)) queue.push(target);
        continue;
      }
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
async function buildRunConfig(targetFile, { args = [], cwd = tjs.cwd, extraModules = [], extraGlobals = [], custom = null } = {}) {
  await ensureShims();
  const customShims = custom || await loadCustomShims(cwd);
  const needs = await detectNeeds(targetFile, cwd, customShims);
  const modules = /* @__PURE__ */ new Set([...needs.modules, ...extraModules]);
  const globals = /* @__PURE__ */ new Set([...needs.globals, ...extraGlobals]);
  const dir = shimsDir();
  const imports = {};
  const customModules = [];
  for (const mod of modules) {
    if (customShims.has(mod)) {
      const url2 = /^https?:\/\//i.test(customShims.get(mod)) ? customShims.get(mod) : toFileUrl(customShims.get(mod));
      imports["node:" + mod] = url2;
      imports[mod] = url2;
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
    globalFiles: {}
  };
  for (const g of globals) config.globalFiles[g] = toFileUrl(path.join(dir, GLOBAL_SHIMS[g]));
  return { config, needs: { modules, globals, cjs: needs.cjs, scanned: needs.scanned, customModules } };
}
async function spawnWithShims(targetFile, { args = [], cwd = tjs.cwd, extraModules = [], extraGlobals = [], stdio = "inherit" } = {}) {
  const { config, needs } = await buildRunConfig(targetFile, { args, cwd, extraModules, extraGlobals });
  const hasShims = Object.keys(config.imports).length > 0 || config.globals.length > 0;
  const runner = path.join(shimsDir(), "runner.js");
  const tjsExe = await tjsBinary();
  if (!hasShims && !needs.cjs) {
    const child2 = tjs.spawn([tjsExe, "run", path.resolve(targetFile), ...args], { env: tjs.env, cwd: config.cwd, stdout: stdio, stderr: stdio, stdin: stdio });
    const status2 = await child2.wait();
    return { code: status2.exit_status ?? 0, needs, hasShims: false };
  }
  const env = { ...tjs.env, TXPM_RUN_CONFIG: JSON.stringify(config) };
  const child = tjs.spawn([tjsExe, "run", runner], { env, cwd: config.cwd, stdout: stdio, stderr: stdio, stdin: stdio });
  const status = await child.wait();
  return { code: status.exit_status ?? 0, needs, hasShims: true };
}
function describeNeeds(needs) {
  const mods = [...needs.modules];
  const globs = [...needs.globals];
  if (!mods.length && !globs.length) return null;
  const parts = [];
  if (mods.length) parts.push("node:" + mods.join(", node:"));
  if (globs.length) parts.push(globs.join(", "));
  return parts.join(" + ");
}
var SHIM_FILES, GLOBAL_SHIMS, RUNNER_SOURCE, ready, NODE_BUILTINS;
var init_shimhost = __esm({
  "src/shimhost.js"() {
    init_util();
    init_lexer();
    init_shim_sources();
    init_registry();
    SHIM_FILES = {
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
      readline: "readline.js"
    };
    GLOBAL_SHIMS = {
      process: "process.js",
      Buffer: "buffer.js",
      setImmediate: "set-immediate.js"
    };
    RUNNER_SOURCE = `// Generated by txpm - lazy shim runner (do not edit).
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
    ready = false;
    NODE_BUILTINS = /* @__PURE__ */ new Set([
      "assert",
      "async_hooks",
      "buffer",
      "child_process",
      "cluster",
      "console",
      "constants",
      "crypto",
      "dgram",
      "diagnostics_channel",
      "dns",
      "domain",
      "events",
      "fs",
      "http",
      "http2",
      "https",
      "inspector",
      "module",
      "net",
      "os",
      "path",
      "perf_hooks",
      "process",
      "punycode",
      "querystring",
      "readline",
      "repl",
      "stream",
      "string_decoder",
      "sys",
      "timers",
      "tls",
      "trace_events",
      "tty",
      "url",
      "util",
      "v8",
      "vm",
      "worker_threads",
      "zlib",
      "sqlite",
      "sea",
      "test",
      "wasi"
    ]);
  }
});

// src/installer.js
function projectPaths(root) {
  const nm = path.join(root, "node_modules");
  return {
    root,
    nm,
    bin: path.join(nm, ".bin"),
    pkgPath: path.join(root, "package.json"),
    lockPath: path.join(root, "txpm.lock")
  };
}
async function readProject(root) {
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
async function detectForeignLock(root) {
  for (const [file, pm] of [
    ["package-lock.json", "npm"],
    ["pnpm-lock.yaml", "pnpm"],
    ["yarn.lock", "yarn"]
  ]) {
    if (await exists(path.join(root, file))) return { file, pm };
  }
  return null;
}
function sortedObject(obj) {
  const out2 = {};
  for (const k of Object.keys(obj || {}).sort()) out2[k] = obj[k];
  return out2;
}
async function writeManifest(root, pkg) {
  const p = projectPaths(root);
  if (pkg.dependencies && typeof pkg.dependencies === "object") pkg.dependencies = sortedObject(pkg.dependencies);
  await writeJson(p.pkgPath, pkg);
}
async function writeLock(root, lock) {
  const p = projectPaths(root);
  await writeJson(p.lockPath, sortedObject(lock));
}
function packageDir(paths, name) {
  return path.join(paths.nm, ...name.split("/"));
}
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
      const wrapper = `@ECHO off\r
tjs run "${execScript.replace(/\\/g, "\\")}" "${targetLit}" %*\r
`;
      await writeText(path.join(paths.bin, binName + ".cmd"), wrapper);
    } else {
      const wrapper = `#!/bin/sh
exec tjs run "${execScript.replace(/\\/g, "\\")}" "${targetLit}" "$@"
`;
      await writeText(path.join(paths.bin, binName), wrapper);
      await tjs.chmod(path.join(paths.bin, binName), 493).catch(() => {
      });
    }
  }
}
async function ensureBinExec() {
  const { ensureShims: ensureShims2, shimsDir: shimsDir2 } = await Promise.resolve().then(() => (init_shimhost(), shimhost_exports));
  await ensureShims2();
  return path.join(shimsDir2(), "bin-exec.js");
}
function processIsWindows() {
  return path.sep === "\\";
}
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
async function installTree(root, name, range, options = {}) {
  const paths = projectPaths(root);
  const lock = options.lock;
  const seen = options.seen || (options.seen = /* @__PURE__ */ new Set());
  const added = options.added || (options.added = []);
  const skipped = options.skipped || (options.skipped = []);
  const dir = packageDir(paths, name);
  const installedPkgPath = path.join(dir, "package.json");
  if (!options.force && await exists(installedPkgPath)) {
    try {
      const installed = await readJson(installedPkgPath);
      const matcher = makeRangeMatcher(range || "latest");
      if (installed.version && (!matcher || matcher(installed.version))) {
        skipped.push(`${name}@${installed.version}`);
        if (!seen.has(name)) {
          seen.add(name);
        }
        return { added, skipped };
      }
    } catch {
    }
  }
  if (!options.meta && !options.noLocalReuse) {
    const matcher = makeRangeMatcher(range || "latest");
    const hit = await findCompatibleInRegistry(name, range === "latest" || !range ? null : matcher);
    if (hit && hit.pathOk) {
      try {
        await mkdirp(paths.nm);
        await removeAll(dir);
        await mkdirp(dir);
        await copyDir(hit.path, dir);
        let pkg2 = {};
        try {
          pkg2 = JSON.parse(await readText(path.join(dir, "package.json")));
        } catch {
          pkg2 = {};
        }
        await linkBins(paths, name, pkg2, dir);
        const key2 = `${name}@${hit.version}`;
        seen.add(key2);
        lock[name] = { version: hit.version, tarball: null, integrity: hit.integrity || null };
        added.push(`${key2} (local)`);
        for (const [dep, depRange] of Object.entries(pkg2.dependencies || {})) {
          await installTree(root, dep, depRange, { ...options, meta: void 0, tarball: void 0, pkg: void 0 });
        }
        for (const [dep, depRange] of Object.entries(pkg2.optionalDependencies || {})) {
          try {
            await installTree(root, dep, depRange, { ...options, meta: void 0, tarball: void 0, pkg: void 0 });
          } catch {
          }
        }
        return { added, skipped };
      } catch {
      }
    }
  }
  const meta = options.meta || await fetchMetadata(name, await resolveVersion(name, range || "latest"));
  const key = meta.name + "@" + meta.version;
  if (seen.has(key)) return { added, skipped };
  seen.add(key);
  let reused = false;
  if (!options.noLocalReuse) {
    const regEntry = await findInRegistry(meta.name, meta.version);
    if (regEntry && regEntry.pathOk) {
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
    tarball = tarball || await fetchTarball(meta);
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
  try {
    const integrity = meta.dist && meta.dist.integrity || tarball && tarball.integrity || null;
    if (tarball && tarball.integrity && tarball.entries && !options.tarball) {
    }
    await registerInstall(root, meta.name, meta.version, dir, integrity, integrity ? storePath(integrity) : null);
  } catch {
  }
  lock[name] = {
    version: meta.version,
    tarball: tarball && tarball.url || meta.dist && meta.dist.tarball || null,
    integrity: tarball && tarball.integrity || meta.dist && meta.dist.integrity || null
  };
  added.push(reused ? `${key} (local)` : key);
  const deps = meta.dependencies || {};
  for (const [dep, depRange] of Object.entries(deps)) {
    await installTree(root, dep, depRange, { ...options, meta: void 0, tarball: void 0, pkg: void 0 });
  }
  const optDeps = meta.optionalDependencies || {};
  for (const [dep, depRange] of Object.entries(optDeps)) {
    try {
      await installTree(root, dep, depRange, { ...options, meta: void 0, tarball: void 0, pkg: void 0 });
    } catch {
    }
  }
  return { added, skipped };
}
async function addPackage(root, spec, { force = false, pm = null, log = () => {
} } = {}) {
  const { name, range } = parseSpec(spec);
  const { pkg, lock, paths } = await readProject(root);
  const foreign = await detectForeignLock(root);
  const analysis = await analyzePackage(name, range);
  log(formatReport(analysis));
  if (analysis.verdict === VERDICTS.INCOMPATIBLE) {
    const alt = getAlternatives(analysis.spec || analysis.name, {
      reasons: analysis.nativeReasons || [],
      hardImports: [...analysis.hardImports ? analysis.hardImports.keys() : []]
    });
    const altLines = formatAlternatives(alt);
    if (altLines.length) log(altLines.join("\n"));
    if (!force) {
      throw new TxpmError(
        `${name}@${analysis.version} is INCOMPATIBLE with txiki.js` + (analysis.nativeReasons.length ? ` (${analysis.nativeReasons.join("; ")})` : "") + `. Re-run with --force to install anyway.`,
        3
      );
    }
  }
  if (pm) {
    return delegateInstall(root, pm, [spec], { log, analysis });
  }
  const added = [];
  const skipped = [];
  const ctx = { lock, seen: /* @__PURE__ */ new Set(), added, skipped, force: true, meta: analysis.meta, tarball: analysis.tarball, pkg: analysis.pkg };
  await installTree(root, name, range, ctx);
  if (!pkg.dependencies) pkg.dependencies = {};
  pkg.dependencies[name] = range || "^" + analysis.version;
  await writeManifest(root, pkg);
  if (foreign) {
    log(dim(`note: ${foreign.file} detected (${foreign.pm}); txpm.lock written alongside it without touching it`));
  }
  await writeLock(root, lock);
  return { analysis, added, skipped, pkg, paths };
}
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
async function delegateInstall(root, pm, args, { log = () => {
} } = {}) {
  const bin = pmBinary(pm);
  if (!await hasCommand(bin)) {
    throw new TxpmError(`${pm} is not installed or not on PATH; cannot delegate with --pm ${pm}`);
  }
  log(dim(`delegating to ${pm}: ${args.join(" ")}`));
  const child = tjs.spawn([bin, "install", ...args], { cwd: root, env: tjs.env, stdout: "inherit", stderr: "inherit", stdin: "inherit" });
  const status = await child.wait();
  const code = status && typeof status.exit_status === "number" ? status.exit_status : 1;
  if (code !== 0) throw new TxpmError(`${pm} exited with code ${code}`, code);
  return { delegated: pm, added: [], skipped: [] };
}
async function installAll(root, { log = () => {
}, pm = null } = {}) {
  const { pkg, lock, paths } = await readProject(root);
  if (!await exists(paths.pkgPath)) throw new TxpmError("no package.json found in " + root);
  const foreign = await detectForeignLock(root);
  if (pm) {
    return delegateInstall(root, pm, [], { log });
  }
  const deps = pkg.dependencies || {};
  const names = Object.keys(deps);
  if (!names.length) return { added: [], skipped: [], paths };
  const added = [];
  const skipped = [];
  const ctx = { lock, seen: /* @__PURE__ */ new Set(), added, skipped, force: false };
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
          if (!lock[name] && !foreign) {
            lock[name] = { version: installed.version, tarball: null, integrity: null };
            wroteTxpmLock = true;
          }
          continue;
        }
      } catch {
      }
    }
    await installTree(root, name, range, { ...ctx, meta: void 0, tarball: void 0, pkg: void 0 });
    wroteTxpmLock = true;
  }
  if (foreign && !await exists(paths.lockPath)) {
    log(dim(`note: ${foreign.file} detected (${foreign.pm}); respecting existing lockfile, not writing txpm.lock`));
  } else if (wroteTxpmLock || !foreign) {
    await writeLock(root, lock);
  }
  return { added, skipped, paths };
}
function summarize({ added, skipped }) {
  const parts = [];
  if (added.length) parts.push(green(`+ ${added.length} added`));
  if (skipped.length) parts.push(dim(`${skipped.length} already up to date`));
  return parts.join(dim(" \xB7 ")) || dim("nothing to do");
}
function listInstalled(added, skipped) {
  const lines = [];
  for (const a of added) lines.push("  " + green("+") + " " + a);
  for (const s of skipped) lines.push("  " + dim("=") + " " + dim(s));
  return lines.join("\n");
}
function rewriteScript(cmd) {
  return String(cmd).replace(/(^|[\s;&|])node(?:\.exe)?(\s)/g, "$1tjs run$2");
}
function directNodeScript(cmd) {
  const m = /^\s*(?:node|node\.exe|tsx|ts-node)\s+(?:--?[\w-]+(?:=\S+)?\s+)*([^\s"']+)(?:\s+([\s\S]*))?$/.exec(cmd);
  if (!m) return null;
  return { file: m[1], args: m[2] ? m[2].trim() : "" };
}
function scriptEnv(paths) {
  const env = { ...tjs.env };
  const binDir2 = paths.bin;
  if (processIsWindows()) {
    env.PATH = binDir2 + ";" + (env.PATH || env.Path || "");
    env.Path = env.PATH;
  } else {
    env.PATH = binDir2 + ":" + (env.PATH || "");
  }
  return env;
}
function shellRun(cmd, root, env) {
  const shell = processIsWindows() ? "cmd.exe" : "/bin/sh";
  const args = processIsWindows() ? ["/d", "/s", "/c", cmd] : ["-c", cmd];
  const child = tjs.spawn([shell, ...args], { env, cwd: root, stdout: "inherit", stderr: "inherit", stdin: "inherit" });
  return child.wait().then((status) => status && typeof status.exit_status === "number" ? status.exit_status : 1);
}
async function runScript(root, scriptName, extraArgs = [], { log = () => {
} } = {}) {
  const { pkg, paths } = await readProject(root);
  if (!await exists(paths.pkgPath)) throw new TxpmError("no package.json found in " + root);
  const scripts = pkg.scripts || {};
  if (!(scriptName in scripts)) {
    throw new TxpmError(`missing script: ${scriptName}` + (Object.keys(scripts).length ? ` (available: ${Object.keys(scripts).join(", ")})` : ""));
  }
  const raw = scripts[scriptName];
  const extra = extraArgs.length ? " " + extraArgs.join(" ") : "";
  await mkdirp(paths.bin);
  const env = scriptEnv(paths);
  const direct = directNodeScript(raw);
  if (direct) {
    const fileAbs = path.resolve(root, direct.file);
    if (await exists(fileAbs)) {
      const args = (direct.args ? direct.args.split(/\s+/).filter(Boolean) : []).concat(extraArgs);
      const res = await spawnWithShims(fileAbs, { args, cwd: root, stdio: "inherit" });
      const desc = await detectNeeds(fileAbs, root);
      const needed = [...desc.modules, ...desc.globals];
      if (needed.length) log(dim(`txpm: lazy shims: ${needed.join(", ")}`));
      if (res.code !== 0) throw new TxpmError(`script "${scriptName}" exited with code ${res.code}`, res.code);
      return res.code;
    }
  }
  const cmd = rewriteScript(raw) + extra;
  const code = await shellRun(cmd, root, env);
  if (code !== 0) throw new TxpmError(`script "${scriptName}" exited with code ${code}`, code);
  return code;
}
async function execFile(root, file, args = [], { log = () => {
} } = {}) {
  const abs = path.resolve(root, file);
  if (!await exists(abs)) throw new TxpmError("file not found: " + file);
  const res = await spawnWithShims(abs, { args, cwd: root, stdio: "inherit" });
  const desc = await detectNeeds(abs, root);
  const needed = [...desc.modules, ...desc.globals];
  if (needed.length) log(dim(`txpm: lazy shims: ${needed.join(", ")}`));
  if (res.code !== 0) throw new TxpmError(`exec exited with code ${res.code}`, res.code);
  return res.code;
}
var init_installer = __esm({
  "src/installer.js"() {
    init_util();
    init_tar();
    init_registry();
    init_checker();
    init_cache();
    init_alternatives();
    init_shimhost();
    init_lexer();
  }
});

// src/jsr.js
var jsr_exports = {};
__export(jsr_exports, {
  analyzeJsrPackage: () => analyzeJsrPackage,
  fetchJsrTarball: () => fetchJsrTarball,
  installJsrPackage: () => installJsrPackage,
  isJsrSpec: () => isJsrSpec,
  parseJsrSpec: () => parseJsrSpec
});
function parseJsrSpec(spec) {
  const raw = String(spec || "").trim();
  if (!raw.startsWith("jsr:")) throw new TxpmError("not a jsr: spec: " + spec);
  const rest = raw.slice(4);
  const m = /^(@[a-z0-9._-]+\/[a-z0-9._-]+)(?:@(.+))?$/i.exec(rest);
  if (!m) throw new TxpmError(`invalid jsr spec "${spec}" (expected jsr:@scope/name[@version])`);
  return { scope: m[1].split("/")[0].slice(1), name: m[1].split("/")[1], pkgName: m[1], range: m[2] || "latest" };
}
function isJsrSpec(spec) {
  return typeof spec === "string" && spec.startsWith("jsr:");
}
function npmCompatName(pkgName) {
  const [scope, name] = pkgName.slice(1).split("/");
  return `@jsr/${scope}__${name}`;
}
async function fetchJson2(url) {
  let res;
  try {
    res = await fetch(url, { headers: { accept: "application/json", "user-agent": UA } });
  } catch (e) {
    throw new TxpmError(`network error fetching ${url}: ${e && e.message || e}`);
  }
  if (res.status === 404) throw new TxpmError("jsr package not found: " + url, 404);
  if (!res.ok) throw new TxpmError(`jsr registry error ${res.status} for ${url}`);
  return await res.json();
}
async function resolveJsrVersion(jsr) {
  const { scope, name, range } = jsr;
  if (range && range !== "latest" && isPinnedVersion(range)) return range;
  const meta = await fetchJson2(`${JSR_META}/@${scope}/${name}/meta.json`);
  const latest = meta && meta.latest;
  if (!range || range === "latest") {
    if (!latest) throw new TxpmError(`no latest version for jsr:@${scope}/${name}`);
    return latest;
  }
  const versions = Object.keys(meta && meta.versions || {});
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
async function fetchJsrTarball(npmName, version, packument = null) {
  const url = `${JSR_NPM}/${npmName.replace("/", "%2f")}`;
  const doc = packument || await fetchJson2(url);
  const ver = doc.versions && doc.versions[version];
  if (!ver) throw new TxpmError(`jsr package ${npmName}@${version} not found on npm.jsr.io`);
  const integrity = ver.dist && ver.dist.integrity;
  if (integrity) {
    const stored = await getStoredTarball(integrity);
    if (stored) {
      const entries2 = parseTar(new Uint8Array(await new Response(new Blob([stored]).stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer()));
      if (entries2.length) return { url: ver.dist.tarball, entries: entries2, integrity, size: stored.length, version, name: npmName };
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
async function analyzeJsrPackage(spec) {
  const jsr = parseJsrSpec(spec);
  const cached = await getCachedCheck("jsr:" + jsr.pkgName, jsr.range);
  if (cached && !cached.stale) {
    return jsrResultFromCache(cached, jsr);
  }
  const version = await resolveJsrVersion(jsr);
  let meta = await getCachedMeta("jsr:" + jsr.pkgName, version);
  const npmName = npmCompatName(jsr.pkgName);
  if (!meta) {
    const packument = await fetchJson2(`${JSR_NPM}/${npmName.replace("/", "%2f")}`);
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
    source: "jsr"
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
    cached: true
  };
}
async function installJsrPackage(root, spec, { force = false, log = () => {
} } = {}) {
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
var JSR_META, JSR_NPM, UA;
var init_jsr = __esm({
  "src/jsr.js"() {
    init_util();
    init_registry();
    init_cache();
    init_checker();
    init_tar();
    init_installer();
    JSR_META = "https://jsr.io";
    JSR_NPM = "https://npm.jsr.io";
    UA = "txpm/0.1.0 (txiki.js)";
  }
});

// src/esmsh.js
var esmsh_exports = {};
__export(esmsh_exports, {
  analyzeEsmPackage: () => analyzeEsmPackage,
  installEsmPackage: () => installEsmPackage,
  isEsmSpec: () => isEsmSpec,
  parseEsmSpec: () => parseEsmSpec
});
function parseEsmSpec(spec) {
  const raw = String(spec || "").trim();
  let rest;
  if (raw.startsWith("esm:")) rest = raw.slice(4);
  else if (/^https?:\/\/esm\.sh\//i.test(raw)) rest = raw.replace(/^https?:\/\/esm\.sh\//i, "");
  else throw new TxpmError("not an esm: spec: " + spec);
  rest = rest.replace(/^\/+/, "").split(/[?#]/)[0];
  if (!rest) throw new TxpmError("empty esm.sh spec");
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
function isEsmSpec(spec) {
  return typeof spec === "string" && (spec.startsWith("esm:") || /^https?:\/\/esm\.sh\//i.test(spec));
}
async function analyzeEsmPackage(spec) {
  const esm = parseEsmSpec(spec);
  const cacheKey = "esm:" + esm.pkgName;
  const cached = await getCachedCheck(cacheKey, esm.range);
  if (cached && !cached.stale) {
    return esmResultFromCache(cached, esm);
  }
  let res;
  try {
    res = await fetch(esm.url, { headers: { accept: "application/javascript", "user-agent": UA2 } });
  } catch (e) {
    throw new TxpmError(`network error fetching ${esm.url}: ${e && e.message || e}`);
  }
  if (!res.ok) throw new TxpmError(`esm.sh error ${res.status} for ${esm.url}`);
  const finalUrl = res.url || esm.url;
  const text = await res.text();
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
  const pkg = {
    name: esm.pkgName,
    version,
    type: "module",
    main: "index.js",
    module: "index.js"
  };
  const map = /* @__PURE__ */ new Map();
  const pkgJsonBytes = new TextEncoder().encode(JSON.stringify(pkg, null, 2) + "\n");
  map.set("package.json", { name: "package.json", type: "file", data: pkgJsonBytes, size: pkgJsonBytes.length, mode: 420 });
  const jsBytes = new TextEncoder().encode(text);
  map.set("index.js", { name: "index.js", type: "file", data: jsBytes, size: jsBytes.length, mode: 420 });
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
    source: "esm.sh"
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
    cached: true
  };
}
async function installEsmPackage(root, spec, { force = false, log = () => {
} } = {}) {
  const esm = parseEsmSpec(spec);
  const { pkg, lock, paths } = await readProject(root);
  const analysis = await analyzeEsmPackage(spec);
  log(formatReport(analysis));
  if (analysis.verdict === VERDICTS.INCOMPATIBLE && !force) {
    throw new TxpmError(`${esm.pkgName}@${analysis.version} is INCOMPATIBLE with txiki.js. Re-run with --force to install anyway.`, 3);
  }
  let jsBytes = analysis.bundleBytes;
  if (!jsBytes) {
    const res = await fetch(analysis.bundleUrl || esm.url, { headers: { accept: "application/javascript", "user-agent": UA2 } });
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
    main: "index.js"
  });
  await tjs.writeFile(path.join(dir, "index.js"), jsBytes);
  if (!pkg.dependencies) pkg.dependencies = {};
  pkg.dependencies[esm.pkgName] = `esm:${esm.pkgName}${esm.range && esm.range !== "latest" ? "@" + esm.range : ""}`;
  await writeJson(paths.pkgPath, pkg);
  lock[esm.pkgName] = { version: analysis.version, tarball: analysis.bundleUrl || esm.url, integrity: null };
  await writeLock(root, lock);
  return { analysis, added: [`${esm.pkgName}@${analysis.version} (esm.sh)`], skipped: [], paths };
}
var ESM_BASE, UA2;
var init_esmsh = __esm({
  "src/esmsh.js"() {
    init_util();
    init_registry();
    init_cache();
    init_checker();
    init_installer();
    ESM_BASE = "https://esm.sh";
    UA2 = "txpm/0.1.0 (txiki.js)";
  }
});

// src/cli.js
init_util();
init_registry();
init_checker();
init_jsr();
init_esmsh();
init_alternatives();
init_installer();

// src/runtime.js
init_util();

// src/zip.js
var EOCD_SIG = 101010256;
var CD_SIG = 33639248;
var LFH_SIG = 67324752;
async function unzip(bytes) {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const dec2 = new TextDecoder();
  let eocd = -1;
  const minPos = Math.max(0, bytes.length - 65557);
  for (let i = bytes.length - 22; i >= minPos; i--) {
    if (dv.getUint32(i, true) === EOCD_SIG) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error("not a zip archive");
  const count = dv.getUint16(eocd + 10, true);
  let ptr = dv.getUint32(eocd + 16, true);
  const out2 = [];
  for (let n = 0; n < count; n++) {
    if (dv.getUint32(ptr, true) !== CD_SIG) break;
    const method = dv.getUint16(ptr + 10, true);
    const compSize = dv.getUint32(ptr + 20, true);
    const nameLen = dv.getUint16(ptr + 28, true);
    const extraLen = dv.getUint16(ptr + 30, true);
    const commentLen = dv.getUint16(ptr + 32, true);
    const localOffset = dv.getUint32(ptr + 42, true);
    const name = dec2.decode(bytes.subarray(ptr + 46, ptr + 46 + nameLen));
    ptr += 46 + nameLen + extraLen + commentLen;
    if (name.endsWith("/")) continue;
    if (dv.getUint32(localOffset, true) !== LFH_SIG) continue;
    const lname = dv.getUint16(localOffset + 26, true);
    const lextra = dv.getUint16(localOffset + 28, true);
    const dataStart = localOffset + 30 + lname + lextra;
    const raw = bytes.subarray(dataStart, dataStart + compSize);
    let data;
    if (method === 0) {
      data = raw;
    } else if (method === 8) {
      const stream = new Blob([raw]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
      data = new Uint8Array(await new Response(stream).arrayBuffer());
    } else {
      continue;
    }
    out2.push({ name, data });
  }
  return out2;
}

// src/runtime.js
var REPO = "saghul/txiki.js";
var USER_AGENT2 = "txpm/0.1.0 (txiki.js)";
function binDir() {
  return path.join(tjs.homeDir, ".txpm", "bin");
}
function tjsPath() {
  return path.join(binDir(), "tjs" + EXE_EXT);
}
function isOnPath(bin) {
  const raw = tjs.env.PATH || tjs.env.Path || "";
  const parts = raw.split(path.delimiter).filter(Boolean);
  return parts.some((p) => path.join(p, bin).toLowerCase() === path.join(binDir(), bin).toLowerCase());
}
async function runtimeAvailable() {
  if (await exists(tjsPath())) return true;
  return isOnPath("tjs" + EXE_EXT);
}
async function detectPlatform() {
  if (IS_WINDOWS) {
    const a = (tjs.env.PROCESSOR_ARCHITECTURE || "").toLowerCase();
    return { os: "windows", arch: a === "arm64" ? "arm64" : "x86_64" };
  }
  const which = async (cmd, args) => {
    try {
      const child = tjs.spawn([cmd, ...args], { stdout: "pipe", stderr: "pipe" });
      const out2 = await new Response(child.stdout).text();
      await child.wait();
      return out2.trim();
    } catch {
      return "";
    }
  };
  const osRaw = await which("uname", ["-s"]);
  const archRaw = await which("uname", ["-m"]);
  const os = /darwin/i.test(osRaw) ? "macos" : /linux/i.test(osRaw) ? "linux" : osRaw.toLowerCase();
  const arch = /aarch64|arm64/i.test(archRaw) ? "arm64" : "x86_64";
  return { os, arch };
}
async function latestRelease() {
  const res = await fetch(`https://api.github.com/repos/${REPO}/releases/latest`, {
    headers: { accept: "application/json", "user-agent": USER_AGENT2 }
  });
  if (!res.ok) throw new Error("GitHub API error " + res.status);
  const doc = await res.json();
  return { tag: doc.tag_name, assets: doc.assets || [] };
}
async function selfUpdate({ log = () => {
} } = {}) {
  const platform = await detectPlatform();
  const assetName = `txiki-${platform.os}-${platform.arch}.zip`;
  log(`txpm: looking up txiki.js release for ${platform.os}/${platform.arch}...`);
  const rel = await latestRelease();
  const asset = rel.assets.find((a) => a.name === assetName);
  if (!asset) {
    throw new Error(
      `no official txiki.js build for ${platform.os}/${platform.arch} (${assetName} not in ${rel.tag}). Available: ${rel.assets.map((a) => a.name).join(", ") || "none"}`
    );
  }
  log(`txpm: downloading ${assetName} (${rel.tag})...`);
  const res = await fetch(asset.browser_download_url, { headers: { "user-agent": USER_AGENT2 } });
  if (!res.ok) throw new Error("download failed: HTTP " + res.status);
  const bytes = new Uint8Array(await res.arrayBuffer());
  const files = await unzip(bytes);
  const binName = "tjs" + EXE_EXT;
  const hit = files.find((f) => path.basename(f.name).toLowerCase() === binName.toLowerCase());
  if (!hit) throw new Error(`${binName} not found in ${assetName}`);
  await mkdirp(binDir());
  const dest = tjsPath();
  await removeAll(dest);
  await tjs.writeFile(dest, hit.data);
  if (!IS_WINDOWS) await tjs.chmod(dest, 493).catch(() => {
  });
  log(`txpm: installed ${dest} (${rel.tag})`);
  return { path: dest, tag: rel.tag };
}
async function ensureRuntime({ log = () => {
} } = {}) {
  try {
    if (await runtimeAvailable()) return true;
    log("txpm: txiki.js runtime not found, bootstrapping...");
    await selfUpdate({ log });
    return true;
  } catch (e) {
    log("txpm: runtime bootstrap skipped: " + errorMessage(e));
    return false;
  }
}

// src/dlx.js
init_util();
init_registry();
init_checker();
init_tar();
init_registry();
init_shimhost();
init_jsr();
function dlxRoot() {
  return path.join(tjs.homeDir, ".txpm", "dlx");
}
function binEntries2(pkg) {
  if (!pkg.bin) return [];
  if (typeof pkg.bin === "string") return [[pkg.name.split("/").pop(), pkg.bin]];
  if (typeof pkg.bin === "object") return Object.entries(pkg.bin);
  return [];
}
function pickBin(pkg, commandHint) {
  const entries = binEntries2(pkg);
  if (!entries.length) return null;
  const hint = commandHint ? commandHint.replace(/^@[^/]+\//, "") : null;
  if (hint) {
    const hit = entries.find(([n]) => n === hint || n === commandHint);
    if (hit) return hit;
  }
  const unscoped = pkg.name.split("/").pop();
  return entries.find(([n]) => n === unscoped) || entries[0];
}
async function installDlxTree(destRoot, name, range, metaOverride, seen) {
  const dir = path.join(destRoot, "node_modules", ...name.split("/"));
  const key = name + "@" + (metaOverride ? metaOverride.version : range);
  if (seen.has(key)) return;
  seen.add(key);
  const meta = metaOverride || await fetchMetadata(name, await resolveVersion(name, range || "latest"));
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
    }
  }
}
function jsrNpmName(pkgName) {
  const [scope, name] = pkgName.slice(1).split("/");
  return `@jsr/${scope}__${name}`;
}
async function dlxJsr(spec, args, { force, noCache: noCache2, log }) {
  const jsr = parseJsrSpec(spec);
  const analysis = await analyzeJsrPackage(spec);
  log(formatReport(analysis));
  if (analysis.verdict === VERDICTS.INCOMPATIBLE && !force) {
    throw new TxpmError(`${jsr.pkgName}@${analysis.version} is INCOMPATIBLE with txiki.js; cannot dlx. Re-run with --force to try anyway.`, 3);
  }
  const cacheDir = path.join(dlxRoot(), `${jsr.pkgName.replace("/", "__")}@${analysis.version}`);
  const pkgDir = path.join(cacheDir, "node_modules", ...jsr.pkgName.split("/"));
  const marker = path.join(pkgDir, "package.json");
  if (!await exists(marker)) {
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
  if (!await exists(binFile)) throw new TxpmError(`bin target not found: ${bin[1]} in ${jsr.pkgName}`);
  let forward = args;
  if (forward.length && (forward[0] === bin[0] || forward[0] === jsr.pkgName)) forward = forward.slice(1);
  log(dim(`txpm: running ${bin[0]} (jsr:${jsr.pkgName}@${analysis.version})`));
  const res = await spawnWithShims(binFile, { args: forward, cwd: tjs.cwd, stdio: "inherit" });
  if (noCache2) await removeAll(cacheDir);
  return res.code;
}
async function dlx(spec, args = [], { force = false, noCache: noCache2 = false, log = (t) => console.log(t) } = {}) {
  if (isJsrSpec(spec)) return dlxJsr(spec, args, { force, noCache: noCache2, log });
  const { name, range } = parseSpec(spec);
  const analysis = await analyzePackage(name, range);
  log(formatReport(analysis));
  if (analysis.verdict === VERDICTS.INCOMPATIBLE && !force) {
    throw new TxpmError(
      `${name}@${analysis.version} is INCOMPATIBLE with txiki.js` + (analysis.nativeReasons.length ? ` (${analysis.nativeReasons.join("; ")})` : "") + `; cannot dlx. Re-run with --force to try anyway.`,
      3
    );
  }
  const cacheDir = path.join(dlxRoot(), `${name}@${analysis.version}`);
  const pkgDir = path.join(cacheDir, "node_modules", ...name.split("/"));
  const marker = path.join(pkgDir, "package.json");
  if (!await exists(marker)) {
    log(dim(`txpm: caching ${name}@${analysis.version} in ${cacheDir}`));
    await mkdirp(cacheDir);
    await installDlxTree(cacheDir, name, range, analysis.meta, /* @__PURE__ */ new Set());
  }
  const pkg = JSON.parse(await new TextDecoder().decode(await tjs.readFile(marker)));
  const bin = pickBin(pkg, args[0]);
  if (!bin) throw new TxpmError(`package ${name}@${analysis.version} does not define a "bin" entry`);
  let binFile = path.join(pkgDir, bin[1]);
  if (!await exists(binFile)) {
    for (const cand of [binFile + ".js", binFile + ".mjs", path.join(binFile, "index.js")]) {
      if (await exists(cand)) {
        binFile = cand;
        break;
      }
    }
  }
  if (!await exists(binFile)) throw new TxpmError(`bin target not found: ${bin[1]} in ${name}`);
  let forward = args;
  if (forward.length && (forward[0] === bin[0] || forward[0] === name)) forward = forward.slice(1);
  log(dim(`txpm: running ${bin[0]} (${name}@${analysis.version})`));
  const res = await spawnWithShims(binFile, { args: forward, cwd: tjs.cwd, stdio: "inherit" });
  const needs = await detectNeeds(binFile, tjs.cwd);
  const used = [...needs.modules, ...needs.globals];
  if (used.length) log(dim(`txpm: lazy shims: ${used.join(", ")}`));
  if (noCache2) {
    log(dim(`txpm: removing ${cacheDir} (--no-cache)`));
    await removeAll(cacheDir);
  }
  return res.code;
}

// src/build.js
init_util();
init_registry();
init_shimhost();
var TARGETS = {
  "win32-x64": { os: "win32", arch: "x64", exe: ".exe", asset: "txiki-windows-x86_64.zip" },
  "linux-x64": { os: "linux", arch: "x64", exe: "", asset: "txiki-linux-x86_64.zip" },
  "linux-arm64": { os: "linux", arch: "arm64", exe: "", asset: "txiki-linux-arm64.zip" },
  "darwin-x64": { os: "darwin", arch: "x64", exe: "", asset: "txiki-macos-x86_64.zip" },
  "darwin-arm64": { os: "darwin", arch: "arm64", exe: "", asset: "txiki-macos-arm64.zip" }
};
var CANONICAL_TARGETS = Object.keys(TARGETS);
var TARGET_ALIASES = {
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
  "darwin-x64": "darwin-x64"
};
function isCanonicalTarget(name) {
  return Object.prototype.hasOwnProperty.call(TARGETS, name);
}
function resolveTargetName(input) {
  const raw = String(input || "").trim().toLowerCase();
  if (Object.prototype.hasOwnProperty.call(TARGET_ALIASES, raw)) return TARGET_ALIASES[raw];
  throw new TxpmError(`unknown target "${input}". Valid targets: ${CANONICAL_TARGETS.join(", ")}`);
}
function hostTarget() {
  const os = path.sep === "\\" ? "win32" : /^darwin/i.test(tjs.env.OSTYPE || "") ? "darwin" : "linux";
  const a = (tjs.env.PROCESSOR_ARCHITECTURE || "").toLowerCase();
  const arch = a === "arm64" ? "arm64" : a === "x86" ? "x64" : "x64";
  const key = `${os}-${arch}`;
  return isCanonicalTarget(key) ? key : "win32-x64";
}
async function loadBuildConfig(root, configPath) {
  const file = configPath ? path.resolve(root, configPath) : path.join(root, "txpm.build.json");
  if (!await exists(file)) {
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
  if (config.targets !== void 0) {
    if (!Array.isArray(config.targets)) throw new TxpmError(`txpm.build.json: "targets" must be an array`);
    const normalized = [];
    for (const item of config.targets) {
      if (typeof item === "string") {
        if (!isCanonicalTarget(item)) {
          throw new TxpmError(
            `txpm.build.json: invalid target "${item}". txpm.build.json requires official canonical names only: ${CANONICAL_TARGETS.join(", ")}` + (typeof item === "string" && TARGET_ALIASES[item.trim().toLowerCase()] ? ` (did you mean "${TARGET_ALIASES[item.trim().toLowerCase()]}"?)` : "")
          );
        }
        normalized.push(item);
      } else if (item && typeof item === "object" && typeof item.target === "string") {
        if (!isCanonicalTarget(item.target)) {
          throw new TxpmError(
            `txpm.build.json: invalid target "${item.target}". txpm.build.json requires official canonical names only: ${CANONICAL_TARGETS.join(", ")}`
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
  if (config.runtimes !== void 0) {
    if (typeof config.runtimes !== "object" || config.runtimes === null || Array.isArray(config.runtimes)) {
      throw new TxpmError(`txpm.build.json: "runtimes" must be an object mapping canonical targets to a path or URL`);
    }
    for (const key of Object.keys(config.runtimes)) {
      if (!isCanonicalTarget(key)) {
        throw new TxpmError(
          `txpm.build.json: invalid target "${key}" in "runtimes". txpm.build.json requires official canonical names only: ${CANONICAL_TARGETS.join(", ")}`
        );
      }
    }
  }
  return { file, config };
}
function targetsDir() {
  return path.join(tjs.homeDir, ".txpm", "targets");
}
function cachedRuntimePath(target) {
  const t = TARGETS[target];
  return path.join(targetsDir(), target, "tjs" + t.exe);
}
async function latestRelease2() {
  const res = await fetch("https://api.github.com/repos/saghul/txiki.js/releases/latest", {
    headers: { accept: "application/json", "user-agent": "txpm/0.1.0 (txiki.js)" }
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
var IS_ZIP = (p) => /\.zip$/i.test(p);
var IS_TAR = (p) => /\.(tar|tgz|tar\.gz|tar\.xz|tar\.bz2)$/i.test(p);
async function materializeRuntime(source, target, workDir) {
  const t = TARGETS[target];
  let localFile = source;
  if (/^https?:\/\//i.test(source)) {
    const dl = path.join(workDir, path.basename(new URL(source).pathname) || "runtime-download");
    await downloadToFile(source, dl);
    localFile = dl;
  } else {
    localFile = path.resolve(localFile);
    if (!await exists(localFile)) throw new TxpmError(`runtime not found: ${localFile}`);
  }
  if (IS_ZIP(localFile)) {
    const bytes = await tjs.readFile(localFile);
    const files = await unzip(bytes);
    const binName = "tjs" + t.exe;
    const hit = files.find((f) => path.basename(f.name).toLowerCase() === binName.toLowerCase()) || files.find((f) => path.basename(f.name).toLowerCase().startsWith("tjs"));
    if (!hit) throw new TxpmError(`no tjs binary found in archive ${localFile}`);
    const out3 = path.join(workDir, "tjs" + t.exe);
    await mkdirp(workDir);
    await tjs.writeFile(out3, hit.data);
    if (t.os !== "win32") await tjs.chmod(out3, 493).catch(() => {
    });
    return { path: out3, source };
  }
  if (IS_TAR(localFile)) throw new TxpmError(`unsupported archive format for runtime: ${localFile} (use a .zip or a plain tjs binary)`);
  const out2 = path.join(workDir, "tjs" + t.exe);
  if (path.resolve(localFile) !== path.resolve(out2)) {
    await mkdirp(workDir);
    await tjs.writeFile(out2, await tjs.readFile(localFile));
    if (t.os !== "win32") await tjs.chmod(out2, 493).catch(() => {
    });
  }
  return { path: out2, source };
}
async function resolveRuntime(target, { cliRuntime = null, config = null, workDir, log = () => {
} } = {}) {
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
  log(`txpm: fetching official txiki.js runtime for ${target}...`);
  const rel = await latestRelease2();
  let asset = (rel.assets || []).find((a) => a.name === t.asset);
  if (!asset && t.os === "win32" && t.arch === "x64") asset = (rel.assets || []).find((a) => a.name === "txiki-windows-x86_64.zip");
  if (!asset) {
    throw new TxpmError(
      `no official txiki.js release asset "${t.asset}" for target ${target} in ${rel.tag_name}. Official assets: ${(rel.assets || []).map((a) => a.name).join(", ") || "none"}. Provide one via --runtime <path|url> or txpm.build.json#runtimes["${target}"].`
    );
  }
  const dl = path.join(workDir, `official-${target}.zip`);
  await downloadToFile(asset.browser_download_url, dl);
  const bin = await materializeRuntime(dl, target, path.join(workDir, "official-runtime-" + target));
  await mkdirp(path.dirname(cached));
  await tjs.writeFile(cached, await tjs.readFile(bin.path));
  if (t.os !== "win32") await tjs.chmod(cached, 493).catch(() => {
  });
  return { path: cached, source: asset.browser_download_url };
}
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
async function associateShims(entryAbs, { shimDir, cwd = tjs.cwd, custom = null } = {}) {
  const customShims = custom || await loadCustomShims(cwd);
  const needs = await detectNeeds(entryAbs, cwd, customShims);
  const aliases = [];
  for (const mod of needs.modules) {
    if (customShims.has(mod)) {
      aliases.push({ flag: `--alias:node:${mod}=${customShims.get(mod)}`, mod, file: customShims.get(mod), custom: true });
      continue;
    }
    const file = path.join(shimDir, SHIM_FILES[mod]);
    aliases.push({ flag: `--alias:node:${mod}=${file}`, mod, file });
  }
  const globals = [...needs.globals];
  return { needs, aliases, globals, customShims };
}
async function runBundle(bundleArgs, cwd) {
  const tjsExe = await tjsBinary();
  const child = tjs.spawn([tjsExe, "bundle", ...bundleArgs], { cwd, env: tjs.env, stdout: "pipe", stderr: "pipe" });
  const [stdout, stderr] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text()]);
  const status = await child.wait();
  if ((status.exit_status ?? 1) !== 0) {
    throw new TxpmError(`tjs bundle failed (${status.exit_status}):
${stderr || stdout}`);
  }
  return { stdout, stderr };
}
async function embedBytecode(runtimeBytes, bundleBytes, bundleName, outPath, target) {
  const compiled = tjs.engine.compile(bundleBytes, bundleName);
  const bytecode = tjs.engine.serialize(compiled);
  const magic = new TextEncoder().encode("tx1k1.js");
  const trailerSize = 12;
  const offset = runtimeBytes.length;
  const out2 = new Uint8Array(offset + bytecode.length + trailerSize);
  out2.set(runtimeBytes, 0);
  out2.set(bytecode, offset);
  out2.set(magic, offset + bytecode.length);
  new DataView(out2.buffer).setUint32(offset + bytecode.length + 8, offset, true);
  await mkdirp(path.dirname(outPath));
  await tjs.writeFile(outPath, out2);
  if (TARGETS[target].os !== "win32") await tjs.chmod(outPath, 493).catch(() => {
  });
  return { size: out2.length, bytecodeSize: bytecode.length };
}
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
async function build(root, opts = {}) {
  const log = opts.log || ((t) => console.log(t));
  const cwd = root || tjs.cwd;
  const { config, file: configFile } = await loadBuildConfig(cwd, opts.config);
  const outDir = path.resolve(cwd, opts.outDir || config && config.outDir || "dist");
  let pkg = {};
  const pkgPath = path.join(cwd, "package.json");
  if (await exists(pkgPath)) {
    try {
      pkg = await readJson(pkgPath);
    } catch {
      pkg = {};
    }
  }
  let targetInputs = [];
  if (opts.all) targetInputs = [...CANONICAL_TARGETS];
  else if (opts.targets && opts.targets.length) targetInputs = opts.targets;
  else if (config && config.targets && config.targets.length) targetInputs = config.targets;
  else targetInputs = [hostTarget()];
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
  const name = sanitizeName(opts.name || config && config.name || pkg.name || (opts.entryFlag ? path.basename(opts.entryFlag).replace(/\.[^.]+$/, "") : null) || path.basename(cwd));
  const entry = await resolveEntry(cwd, { entryFlag: opts.entryFlag, config, pkg });
  if (!entry) {
    throw new TxpmError("could not resolve an entry file (use --entry <file>, txpm.build.json#entry, or package.json#main/bin)");
  }
  const tmpDir = path.join(outDir, ".tmp");
  await mkdirp(tmpDir);
  await mkdirp(outDir);
  const { ensureShims: ensureShims2, shimsDir: shimsDir2 } = await Promise.resolve().then(() => (init_shimhost(), shimhost_exports));
  await ensureShims2();
  const shimDir = shimsDir2();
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
    log(dim("txpm: no NEEDS_SHIM APIs detected \xE2\u20AC\u201D bundling with zero shim aliases"));
  }
  log(`txpm: bundling ${path.relative(cwd, entry) || entry}...`);
  await runBundle(bundleArgs, cwd);
  const bundleBytes = new Uint8Array(await tjs.readFile(bundlePath));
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
  await removeAll(tmpDir);
  log("");
  log(bold("Built binaries"));
  for (const r of results) {
    log(`  ${green("\u2714")} ${r.outPath}  ${dim(`[${r.target}]`)}  ${Math.round(r.size / 1024)} KB  ${dim("runtime: " + (r.runtimeSource || r.runtime))}`);
  }
  log("");
  for (const f of failures) log(`  ${red("\u2718")} ${f.target}: ${f.error}`);
  log(dim(`${results.length} target(s) built, ${failures.length} failed, ${Math.round(results.reduce((a, r) => a + r.size, 0) / 1024)} KB total`));
  if (configFile) log(dim(`config: ${configFile}`));
  return { name, entry, bundlePath, results, failures, needs };
}

// src/projectcheck.js
init_util();
init_lexer();
var SOURCE_EXT = /\.(js|mjs|cjs|ts|mts|cts)$/i;
var DECL_RE = /\.d\.(ts|mts|cts)$/i;
var IGNORE_DIRS = /* @__PURE__ */ new Set(["node_modules", "dist", "build", ".git", ".txpm", ".tmp", "coverage", "out"]);
var HARD_NODE = /* @__PURE__ */ new Set([
  "inspector",
  "worker_threads",
  "vm",
  "cluster",
  "v8",
  "perf_hooks",
  "module",
  "repl",
  "dgram",
  "tls",
  "net",
  "http2",
  "dns",
  "async_hooks",
  "diagnostics_channel",
  "domain",
  "trace_events",
  "wasi",
  "sea",
  "test",
  "sqlite",
  "tty",
  "punycode",
  "constants",
  "sys"
]);
var SHIM_NODE = /* @__PURE__ */ new Set([
  "fs",
  "path",
  "os",
  "crypto",
  "stream",
  "util",
  "events",
  "buffer",
  "process",
  "url",
  "querystring",
  "assert",
  "timers",
  "timers/promises",
  "string_decoder",
  "zlib",
  "child_process",
  "readline",
  "http",
  "https",
  "console"
]);
var BUN_MODULES = /* @__PURE__ */ new Set(["bun", "bun:sqlite", "bun:ffi", "bun:test", "bun:jsc", "bun:wrap"]);
var BROWSER_GLOBALS = ["document", "window", "localStorage", "sessionStorage", "indexedDB", "HTMLElement"];
function lineAt(text, idx) {
  let line = 1;
  const end = Math.min(idx, text.length);
  for (let i = 0; i < end; i++) if (text.charCodeAt(i) === 10) line++;
  return line;
}
function findLine(text, needle) {
  return lineAt(text, Math.max(0, text.indexOf(needle)));
}
function stripComments(src) {
  let out2 = "";
  let i = 0;
  const n = src.length;
  while (i < n) {
    const c = src[i];
    if (c === "/" && src[i + 1] === "/") {
      let j = i + 2;
      while (j < n && src[j] !== "\n") j++;
      out2 += " ".repeat(j - i);
      i = j;
      continue;
    }
    if (c === "/" && src[i + 1] === "*") {
      let j = src.indexOf("*/", i + 2);
      j = j === -1 ? n : j + 2;
      out2 += src.slice(i, j).replace(/[^\n]/g, " ");
      i = j;
      continue;
    }
    if (c === '"' || c === "'" || c === "`") {
      let j = i + 1;
      while (j < n) {
        const d = src[j];
        if (d === "\\") {
          j += 2;
          continue;
        }
        if (d === c) {
          j++;
          break;
        }
        j++;
      }
      out2 += src.slice(i, j);
      i = j;
      continue;
    }
    out2 += c;
    i++;
  }
  return out2;
}
async function analyzeProjectFile(absPath, relPath) {
  const src = await readText(absPath);
  const { keep, bare } = lexJs(src);
  const code = stripComments(src);
  const findings = [];
  const seen = /* @__PURE__ */ new Set();
  const add = (line, category, symbol, verdict2, reason) => {
    const key = category + "|" + symbol;
    if (seen.has(key)) return;
    seen.add(key);
    findings.push({ file: relPath, line, category, symbol, verdict: verdict2, reason });
  };
  const hasRealImport = (spec) => {
    const esc = spec.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const re = new RegExp(
      `(?:\\bfrom\\s+|\\bimport\\s*|\\brequire\\s*\\(\\s*|\\bimport\\s*\\(\\s*)(["'])` + esc + "\\1"
    );
    return re.test(code);
  };
  for (const imp of extractImports(keep)) {
    const spec = imp.spec;
    if (!hasRealImport(spec)) continue;
    const line = findLine(code, spec);
    if (BUN_MODULES.has(spec) || spec.startsWith("bun:")) {
      add(line, "bun", 'import "' + spec + '"', "INCOMPATIBLE", "Bun-only module");
      continue;
    }
    if (spec.startsWith("jsr:") || spec.startsWith("npm:") || spec.startsWith("deno:")) {
      add(line, "deno", 'import "' + spec + '"', "INCOMPATIBLE", "Deno-only specifier");
      continue;
    }
    if (spec.startsWith("node:")) {
      const mod = spec.slice(5);
      if (HARD_NODE.has(mod)) add(line, "node", 'import "' + spec + '"', "INCOMPATIBLE", "hard Node-only built-in");
      else if (SHIM_NODE.has(mod)) add(line, "node", 'import "' + spec + '"', "NEEDS_SHIM", "Node built-in (shim-able)");
      else add(line, "node", 'import "' + spec + '"', "INCOMPATIBLE", "Node-only built-in");
      continue;
    }
    if (HARD_NODE.has(spec)) add(line, "node", 'import "' + spec + '"', "INCOMPATIBLE", "hard Node-only built-in");
    else if (SHIM_NODE.has(spec)) add(line, "node", 'import "' + spec + '"', "NEEDS_SHIM", "Node built-in (shim-able)");
  }
  const importedNames = /* @__PURE__ */ new Set();
  {
    const reImp = /\bimport\s+(?:type\s+)?(?:\*\s+as\s+([\w$]+)|\{([^}]*)\}|([\w$]+))\s*(?:from\s*)?["']/g;
    let m;
    while (m = reImp.exec(code)) {
      if (m[1]) importedNames.add(m[1]);
      if (m[3]) importedNames.add(m[3]);
      if (m[2]) {
        for (const part of m[2].split(",")) {
          const p = part.trim().replace(/^type\s+/, "");
          const as = p.match(/\bas\s+([\w$]+)$/);
          importedNames.add(as ? as[1] : p.split(/\s+/)[0]);
        }
      }
    }
  }
  const inImportExportBraces = (idx) => {
    const before = bare.slice(Math.max(0, idx - 400), idx);
    const open = before.lastIndexOf("{");
    const close = before.lastIndexOf("}");
    if (open === -1 || open < close) return false;
    const head = before.slice(Math.max(0, open - 40), open);
    return /\b(?:import|export)\b[^{;]*$/.test(head);
  };
  const globalOccurrence = (ident) => {
    if (importedNames.has(ident)) return null;
    const esc = ident.replace(/\$/g, "\\$");
    const re = new RegExp("(^|[^\\w$.])" + esc + "(?![\\w$])", "g");
    const decl = new RegExp("(?:\\b(?:const|let|var|function|class)\\s+" + esc + "(?![\\w$])|\\b" + esc + "\\s*=>)");
    let m;
    while (m = re.exec(bare)) {
      const pos = m.index + (m[0].length - ident.length);
      const after = bare.slice(pos + ident.length, pos + ident.length + 6);
      if (/^\s*:/.test(after) && !/\?\s*$/.test(bare.slice(Math.max(0, pos - 8), pos))) {
        continue;
      }
      if (/\bas\s+$/.test(bare.slice(Math.max(0, pos - 20), pos))) continue;
      if (inImportExportBraces(pos)) continue;
      if (/^\s*\([^)]*\)\s*\{/.test(bare.slice(pos + ident.length, pos + ident.length + 120)) && /\n[ \t]*$/.test(bare.slice(Math.max(0, pos - 40), pos))) continue;
      if (decl.test(bare)) return null;
      return pos;
    }
    return null;
  };
  const bunIdx = globalOccurrence("Bun");
  if (bunIdx !== null) {
    add(lineAt(bare, bunIdx), "bun", "Bun", "INCOMPATIBLE", "Bun-only global API (Bun.serve/Bun.file/...)");
  }
  const denoIdx = globalOccurrence("Deno");
  if (denoIdx !== null) {
    add(lineAt(bare, denoIdx), "deno", "Deno", "INCOMPATIBLE", "Deno-only global API (Deno.readFile/Deno.serve/...)");
  }
  for (const g of BROWSER_GLOBALS) {
    const idx = globalOccurrence(g);
    if (idx !== null) add(lineAt(bare, idx), "browser", g, "INCOMPATIBLE", "browser-only DOM global");
  }
  const sw = /\bnavigator\s*\.\s*serviceWorker\b/.exec(bare);
  if (sw) add(lineAt(bare, sw.index), "browser", "navigator.serviceWorker", "INCOMPATIBLE", "browser-only Service Worker API");
  if (/\bprocess\.dlopen\b/.test(bare)) {
    const m = /\bprocess\.dlopen\b/.exec(bare);
    add(lineAt(bare, m.index), "node", "process.dlopen", "INCOMPATIBLE", "loads native .node addon");
  }
  for (const g of ["process", "Buffer", "__dirname", "__filename", "require", "setImmediate"]) {
    const idx = globalOccurrence(g);
    if (idx !== null) add(lineAt(bare, idx), "node", g, "NEEDS_SHIM", "Node-only global (shim-able)");
  }
  let verdict = "NATIVE";
  for (const f of findings) {
    if (f.verdict === "INCOMPATIBLE") {
      verdict = "INCOMPATIBLE";
      break;
    }
    verdict = "NEEDS_SHIM";
  }
  return { file: relPath, verdict, findings };
}
async function collectFiles(root, relDir, out2) {
  const abs = relDir ? path.join(root, relDir) : root;
  if (!await exists(abs)) return;
  let entries;
  try {
    entries = await readDirEntries(abs);
  } catch {
    return;
  }
  for (const e of entries) {
    const rel = relDir ? relDir + "/" + e.name : e.name;
    if (e.isDirectory) {
      if (IGNORE_DIRS.has(e.name)) continue;
      if (!relDir && e.name !== "src" && e.name !== "lib") continue;
      await collectFiles(root, rel, out2);
    } else if (e.isFile) {
      if (!SOURCE_EXT.test(e.name) || DECL_RE.test(e.name)) continue;
      out2.add(rel);
    }
  }
}
function collectExportTargets(node, out2) {
  if (!node) return;
  if (typeof node === "string") {
    if (!node.includes("*")) out2.add(node);
    return;
  }
  if (Array.isArray(node)) {
    for (const x of node) collectExportTargets(x, out2);
    return;
  }
  if (typeof node === "object") {
    for (const v of Object.values(node)) collectExportTargets(v, out2);
  }
}
function normalizeRel(root, p) {
  let rel = String(p).replace(/\\/g, "/");
  if (rel.startsWith("./")) rel = rel.slice(2);
  return rel;
}
async function discoverSources(root, pkg = {}) {
  const files = /* @__PURE__ */ new Set();
  await collectFiles(root, "", files);
  await collectFiles(root, "src", files);
  await collectFiles(root, "lib", files);
  const entries = /* @__PURE__ */ new Set();
  if (typeof pkg.main === "string") entries.add(pkg.main);
  if (typeof pkg.module === "string") entries.add(pkg.module);
  if (pkg.bin) {
    if (typeof pkg.bin === "string") entries.add(pkg.bin);
    else if (typeof pkg.bin === "object") {
      for (const v of Object.values(pkg.bin)) if (typeof v === "string") entries.add(v);
    }
  }
  collectExportTargets(pkg.exports, entries);
  for (const e of entries) {
    const rel = normalizeRel(root, e);
    if (!SOURCE_EXT.test(rel) || DECL_RE.test(rel)) continue;
    if (await exists(path.join(root, rel))) files.add(rel);
  }
  return [...files].sort();
}
async function analyzeProjectSources(root, pkg = {}) {
  const rels = await discoverSources(root, pkg);
  const results = [];
  for (const rel of rels) {
    try {
      results.push(await analyzeProjectFile(path.join(root, rel), rel));
    } catch {
    }
  }
  let verdict = "NATIVE";
  for (const r of results) {
    if (r.verdict === "INCOMPATIBLE") {
      verdict = "INCOMPATIBLE";
      break;
    }
    if (r.verdict === "NEEDS_SHIM") verdict = "NEEDS_SHIM";
  }
  return { files: results, scanned: results.length, verdict };
}
function verdictColorV(verdict) {
  if (verdict === "NATIVE") return green(verdict.padEnd(12));
  if (verdict === "NEEDS_SHIM") return yellow(verdict.padEnd(12));
  return red(verdict.padEnd(12));
}
function formatSourceReport(analysis) {
  if (!analysis) return "";
  const lines = [];
  const flagged = analysis.files.filter((f) => f.findings.length > 0);
  lines.push(bold("Project Source Compatibility") + dim(`  (${analysis.scanned} file(s) scanned, overall: ${analysis.verdict})`));
  if (!flagged.length) {
    lines.push("  " + green("\u2714") + " all project source files are NATIVE (Web Standards / txiki.js only)");
    return lines.join("\n");
  }
  for (const f of flagged) {
    lines.push("  " + f.file + "  " + verdictColorV(f.verdict));
    for (const finding of f.findings) {
      lines.push(
        "    " + verdictColorV(finding.verdict) + "  " + dim("line " + finding.line) + "  " + (finding.category === "bun" ? red("bun") : finding.category === "deno" ? red("deno") : finding.category === "browser" ? red("browser") : yellow("node")) + "  " + dim("\xB7") + " " + finding.symbol + "  " + dim("\u2014 " + finding.reason)
      );
    }
  }
  return lines.join("\n");
}

// src/cli.js
init_cache();
var HELP = `txpm ${VERSION} \u2014 lightweight, zero-Node.js package manager and compatibility checker for txiki.js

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
  const args = [...tjs.args || []];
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
  const out2 = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--pm" || a === "-p") {
      i++;
      continue;
    }
    if (a.startsWith("-")) continue;
    out2.push(a);
  }
  return out2;
}
function verdictColor(verdict) {
  if (verdict === VERDICTS.NATIVE) return green(verdict.padEnd(12));
  if (verdict === VERDICTS.NEEDS_SHIM) return yellow(verdict.padEnd(12));
  return red(verdict.padEnd(12));
}
async function analyzeAnySpec(spec) {
  if (isJsrSpec(spec)) return analyzeJsrPackage(spec);
  if (isEsmSpec(spec)) return analyzeEsmPackage(spec);
  const { name, range } = parseSpec(spec);
  return analyzePackage(name, range);
}
function alternativesFor(analysis) {
  if (!analysis || analysis.verdict !== VERDICTS.INCOMPATIBLE) return { alternatives: [], hints: [] };
  return getAlternatives(analysis.spec || analysis.name, {
    reasons: analysis.nativeReasons || [],
    hardImports: [...analysis.hardImports ? analysis.hardImports.keys() : []]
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
          hints: alt.hints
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
async function cmdCheckProject(args) {
  const root = tjs.cwd;
  const { pkg, paths } = await readProject(root);
  const includeDev = args.includes("--dev") || args.includes("--all");
  const deps = pkg.dependencies || {};
  const optDeps = pkg.optionalDependencies || {};
  const devDeps = pkg.devDependencies || {};
  const runtimeNames = [.../* @__PURE__ */ new Set([...Object.keys(deps), ...Object.keys(optDeps), ...includeDev ? Object.keys(devDeps) : []])];
  const skippedDev = includeDev ? 0 : Object.keys(devDeps).length;
  const foreign = await detectForeignLock(root);
  if (foreign) out(dim(`detected ${foreign.file} (${foreign.pm}) \u2014 scanning installed dependencies`));
  let sourceAnalysis = null;
  if (await existsPath(paths.pkgPath) || await existsPath(path.join(root, "src")) || await existsPath(path.join(root, "lib"))) {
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
  const rows = new Array(runtimeNames.length);
  const CONCURRENCY = 8;
  const checkOneDep = async (name) => {
    const range = deps[name] || optDeps[name] || devDeps[name];
    const row = { name, spec: range, version: "?", verdict: "?", note: "" };
    if (isTypesOnlyPackage(name)) {
      row.version = "types-only";
      row.verdict = VERDICTS.NATIVE;
      row.note = "types only \u2014 skipped";
      return row;
    }
    try {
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
          hardImports: [...analysis.hardImports.keys()]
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
      if (r.verdict === VERDICTS.INCOMPATIBLE && (r.alternatives && r.alternatives.length || r.hints && r.hints.length)) {
        const lines = formatAlternatives({ alternatives: r.alternatives || [], hints: r.hints || [] });
        for (const line of lines) out("  " + dim(line.replace(/^  /, "")));
      }
    }
    out("");
  } else if (!sourceAnalysis) {
    out("txpm: no dependencies found in " + paths.pkgPath);
  }
  if (skippedDev > 0) {
    out(dim(`skipped ${skippedDev} devDependencies \u2014 pass --dev to include`));
  }
  if (args.includes("--json")) {
    out(
      JSON.stringify(
        {
          project: sourceAnalysis ? { verdict: sourceAnalysis.verdict, scanned: sourceAnalysis.scanned, files: sourceAnalysis.files } : null,
          dependencies: rows,
          skippedDev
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
  if (!pm && isJsrSpec(spec)) {
    const { installJsrPackage: installJsrPackage2 } = await Promise.resolve().then(() => (init_jsr(), jsr_exports));
    const r = await installJsrPackage2(root, spec, { force, log: (t) => out(t) });
    out("");
    out(`${bold("added")} ${r.analysis.name}@${r.analysis.version} (${r.analysis.verdict}, jsr) -> ${r.paths.nm}`);
    if (r.added.length) out(listInstalled(r.added, []));
    out(dim(`updated ${r.paths.pkgPath} and ${r.paths.lockPath}`));
    return 0;
  }
  if (!pm && isEsmSpec(spec)) {
    const { installEsmPackage: installEsmPackage2 } = await Promise.resolve().then(() => (init_esmsh(), esmsh_exports));
    const r = await installEsmPackage2(root, spec, { force, log: (t) => out(t) });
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
  const idx = args.findIndex((a) => !a.startsWith("-"));
  const spec = idx === -1 ? null : args[idx];
  if (!spec) throw new TxpmError("usage: txpm dlx <pkg>[@version] [...args]");
  const force = args.includes("--force");
  const noCache2 = args.includes("--no-cache") || noCache();
  const forwarded = args.slice(idx + 1).filter((a) => a !== "--no-cache" && a !== "--force");
  return dlx(spec, forwarded, { force, noCache: noCache2, log: (t) => out(t) });
}
async function cmdUse(args) {
  const pm = positional(args)[0];
  if (!["npm", "pnpm", "yarn"].includes(pm)) throw new TxpmError("usage: txpm use <npm|pnpm|yarn>");
  const root = tjs.cwd;
  const { pkg, paths } = await readProject(root);
  pkg.txpm = { ...pkg.txpm || {}, packageManager: pm };
  await writeManifestSimple(root, pkg);
  out(green(`txpm: package manager set to ${pm} (stored in package.json#txpm.packageManager)`));
  const foreign = await detectForeignLock(root);
  if (foreign) out(dim(`note: ${foreign.file} detected (${foreign.pm}) \u2014 txpm will not modify that lockfile`));
  return 0;
}
async function writeManifestSimple(root, pkg) {
  await tjs.writeFile(path.join(root, "package.json"), JSON.stringify(pkg, null, 2) + "\n");
}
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
      throw new TxpmError(`unknown command: ${cmd}

${HELP}`);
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
export {
  analyzeAnySpec
};
