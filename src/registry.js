// src/registry.js - npm registry metadata + tarball fetching, fully in memory.
// Uses only fetch() and the Web-standard DecompressionStream("gzip").
// Tarballs are never written to disk as .tgz: they are decompressed straight
// from the response stream into a Uint8Array and parsed by src/tar.js.

import { parseTar } from "./tar.js";
import { sriHash } from "./util.js";
import { getStoredTarball, putStoredTarball, getCachedMeta, putCachedMeta } from "./cache.js";

export const DEFAULT_REGISTRY = "https://registry.npmjs.org";
export const USER_AGENT = "txpm/0.1.0 (txiki.js)";

// Short in-process cache so add/install resolve shared deps only once per run.
const metaCache = new Map();
const packumentCache = new Map();
const tgzCache = new Map();

export class TxpmError extends Error {
  constructor(message, code = 1) {
    super(message);
    this.name = "TxpmError";
    this.code = code;
  }
}

export function registryUrl() {
  const env = tjs.env;
  const url = (env.TXPM_REGISTRY || env.npm_config_registry || DEFAULT_REGISTRY).replace(/\/+$/, "");
  return url;
}

export function tarballUrl(meta) {
  const custom = (tjs.env.TXPM_REGISTRY || "").replace(/\/+$/, "");
  if (custom && meta.dist && meta.dist.tarball) {
    // Allow mirroring the registry without rewriting every tarball URL.
    return meta.dist.tarball.replace(/^https?:\/\/registry\.npmjs\.org/, custom);
  }
  return meta.dist && meta.dist.tarball;
}

// "pkg@1.2.3" | "@scope/pkg@^1.2" | "pkg" -> { name, range }
export function parseSpec(spec) {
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

// Version metadata: https://registry.npmjs.org/<pkg>/<version> (default "latest").
// Pinned version metadata is immutable and also persisted in ~/.txpm/cache/meta.
export async function fetchMetadata(name, version = "latest") {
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

// Abbreviated packument (Accept: application/vnd.npm.install-v1+json) used to
// resolve semver ranges (^1.2.0, ~1.2.0, >=1, 1.x, ...) without extra deps.
export async function fetchPackument(name) {
  if (packumentCache.has(name)) return packumentCache.get(name);
  const url = registryUrl() + "/" + name.replace("/", "%2f");
  let res;
  try {
    res = await fetch(url, {
      headers: { accept: "application/vnd.npm.install-v1+json; q=1.0, application/json; q=0.8", "user-agent": USER_AGENT },
    });
  } catch (e) {
    throw new TxpmError("network error fetching " + url + ": " + (e && e.message ? e.message : e));
  }
  if (!res.ok) throw new TxpmError("registry error " + res.status + " for " + url);
  const doc = JSON.parse(await res.text());
  packumentCache.set(name, doc);
  return doc;
}

// ---- Minimal semver (enough for npm dependency ranges) --------------------

export function parseSemver(version) {
  const m = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(String(version).trim());
  if (!m) return null;
  return { major: +m[1], minor: +m[2], patch: +m[3], pre: m[4] ? m[4].split(".") : [] };
}

export function compareSemver(a, b) {
  const x = typeof a === "string" ? parseSemver(a) : a;
  const y = typeof b === "string" ? parseSemver(b) : b;
  if (!x || !y) return 0;
  for (const k of ["major", "minor", "patch"]) {
    if (x[k] !== y[k]) return x[k] < y[k] ? -1 : 1;
  }
  const xp = x.pre;
  const yp = y.pre;
  if (!xp.length && !yp.length) return 0;
  if (!xp.length) return 1; // release > prerelease
  if (!yp.length) return -1;
  for (let i = 0; i < Math.max(xp.length, yp.length); i++) {
    const p = xp[i];
    const q = yp[i];
    if (p === undefined) return -1;
    if (q === undefined) return 1;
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
  // ">=1.2.3", "^1.2.3", "~1.2.3", "1.2.x", "*", "1.2.3", "=1.2.3"
  part = part.trim();
  if (part === "" || part === "*" || part === "x" || part === "X" || part === "latest") return () => true;
  const m = /^(\^|~>?|>=|<=|>|<|=)?\s*v?(\d+|x|X|\*)(?:\.(\d+|x|X|\*))?(?:\.(\d+|x|X|\*))?(?:-([0-9A-Za-z.-]+))?$/.exec(part);
  if (!m) return null;
  const op = m[1] || "=";
  const num = (s) => (s === undefined || s === "x" || s === "X" || s === "*" ? null : +s);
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

// A range is one or more comparator sets separated by "||" (OR); within a set
// whitespace separates comparators (AND). Hyphen ranges ("1.2.3 - 2.0.0") too.
export function makeRangeMatcher(range) {
  const text = String(range === null || range === undefined ? "" : range).trim();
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
    // Normalise "> 1.2.3" -> ">1.2.3"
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
    // Ranges without an explicit prerelease tag never match prerelease versions.
    if (v.pre.length && !/-[0-9A-Za-z]/.test(text)) return false;
    return sets.some((f) => f(v));
  };
}

// Resolve a dist-tag or semver range to a concrete version string.
export async function resolveVersion(name, range) {
  const r = (range || "latest").trim();
  if (/^(\d+|x|X|\*)$/.test(r) || /^v?\d+\.\d+\.\d+/.test(r)) {
    // Plain exact version (or partial 1.x) - try metadata directly first.
    if (/^v?\d+\.\d+\.\d+(?:[-+].*)?$/.test(r)) {
      try {
        const meta = await fetchMetadata(name, r.replace(/^v/, ""));
        return meta.version;
      } catch {
        /* fall through to packument */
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
  // Prefer the highest non-prerelease version when the range allows both.
  const stable = candidates.find((v) => parseSemver(v).pre.length === 0);
  return stable || candidates[0];
}

// ---- Tarball download + in-memory gunzip + tar parse ----------------------

// Returns { url, entries, integrity, size, version, name } for meta.
// integrity is the SRI of the *compressed* .tgz bytes (same as npm's dist.integrity).
// The .tgz is decompressed with DecompressionStream("gzip") in memory only.
// Content-addressable cache (via src/cache.js) short-circuits the download when
// the same integrity is already in ~/.txpm/store/.
export async function fetchTarball(meta) {
  const url = tarballUrl(meta);
  if (!url) throw new TxpmError("no tarball URL for " + meta.name + "@" + meta.version);
  if (tgzCache.has(url)) return tgzCache.get(url);

  const expected = meta.dist && meta.dist.integrity ? String(meta.dist.integrity) : null;

  // Try the content-addressable store before any network request.
  if (expected) {
    const storedBytes = await getStoredTarball(expected);
    if (storedBytes) {
      const result = await tarballFromCompressed(storedBytes, meta, url, expected);
      if (result) {
        tgzCache.set(url, result);
        return result;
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

  // Tee the compressed stream: one branch is hashed (SRI), the other is gunzipped.
  const [hashBranch, gunzipBranch] = res.body.tee();
  const compressed = new Uint8Array(await new Response(hashBranch).arrayBuffer());
  const algo = expected && /^([a-z0-9]+)-/.test(expected) ? /^([a-z0-9]+)-/.exec(expected)[1] : "sha512";
  const integrity = await sriHash(algo, compressed);
  if (expected && expected !== integrity) {
    throw new TxpmError("integrity mismatch for " + meta.name + "@" + meta.version + ": expected " + expected + ", got " + integrity);
  }
  // Store compressed bytes once for reuse across projects (no-op with --no-cache).
  await putStoredTarball(integrity, compressed);

  // Stream gunzip straight into memory. Nothing is written to disk.
  const decompressed = gunzipBranch.pipeThrough(new DecompressionStream("gzip"));
  const bytes = new Uint8Array(await new Response(decompressed).arrayBuffer());
  const entries = parseTar(bytes);
  if (!entries.length) throw new TxpmError("empty or invalid tarball: " + url);

  const result = { url, entries, integrity, size: compressed.length, version: meta.version, name: meta.name };
  tgzCache.set(url, result);
  return result;
}

// Decompress + parse a .tgz that is already in memory (store hit).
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
