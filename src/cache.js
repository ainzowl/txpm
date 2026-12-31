// src/cache.js - pnpm-style caching, content-addressable tarball store, check
// result cache, and the global local registry index (~/.txpm/registry.json).
//
// --no-cache (setNoCache) bypasses all reads/writes here.

import { path, exists, mkdirp, readJson, writeJson, readText, writeText, removeAll, errorMessage } from "./util.js";

let NO_CACHE = false;
export function setNoCache(v) {
  NO_CACHE = !!v;
}
export function noCache() {
  return NO_CACHE;
}

export function txpmHome() {
  return path.join(tjs.homeDir, ".txpm");
}
export function checksDir() {
  return path.join(txpmHome(), "cache", "checks");
}
export function metaDir() {
  return path.join(txpmHome(), "cache", "meta");
}
export function storeDir() {
  return path.join(txpmHome(), "store");
}
export function registryFile() {
  return path.join(txpmHome(), "registry.json");
}

const checkTtlMs = 24 * 60 * 60 * 1000; // 24h for non-pinned ranges

function safeName(s) {
  return String(s).replace(/[\/\\:*?"<>|]/g, "_");
}

export function isPinnedVersion(range) {
  return typeof range === "string" && /^\d+\.\d+\.\d+(?:[-+].*)?$/.test(range.trim());
}

// ---------------------------------------------------------------------------
// Content-addressable tarball store: ~/.txpm/store/<integrity>.tgz
// ---------------------------------------------------------------------------

export function integrityKey(integrity) {
  return String(integrity).replace(/\//g, "_").replace(/\+/g, "-").replace(/=+$/, "");
}

export function storePath(integrity) {
  return path.join(storeDir(), integrityKey(integrity) + ".tgz");
}

export async function getStoredTarball(integrity) {
  if (NO_CACHE || !integrity) return null;
  const p = storePath(integrity);
  try {
    if (!(await exists(p))) return null;
    return new Uint8Array(await tjs.readFile(p));
  } catch {
    return null;
  }
}

export async function putStoredTarball(integrity, bytes) {
  if (NO_CACHE || !integrity) return null;
  try {
    const p = storePath(integrity);
    await mkdirp(storeDir());
    if (!(await exists(p))) await tjs.writeFile(p, bytes);
    return p;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Check/metadata result cache: ~/.txpm/cache/checks/<pkg>@<ver>.json
// ---------------------------------------------------------------------------

export function checkCachePath(name, range) {
  return path.join(checksDir(), safeName(name + "@" + (range || "latest")) + ".json");
}

export async function getCachedCheck(name, range) {
  if (NO_CACHE) return null;
  try {
    const p = checkCachePath(name, range);
    if (!(await exists(p))) return null;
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

export async function putCachedCheck(name, range, data) {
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

// Metadata cache keyed by concrete name@version (immutable).
function metaCachePath(name, version) {
  return path.join(metaDir(), safeName(name + "@" + version) + ".json");
}

export async function getCachedMeta(name, version) {
  if (NO_CACHE) return null;
  try {
    const p = metaCachePath(name, version);
    if (!(await exists(p))) return null;
    return await readJson(p);
  } catch {
    return null;
  }
}

export async function putCachedMeta(name, version, meta) {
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

// ---------------------------------------------------------------------------
// Global local registry index: ~/.txpm/registry.json
// { "projects": [...], "packages": { "pkg@ver": { path, integrity, store } } }
// ---------------------------------------------------------------------------

function emptyRegistry() {
  return { projects: [], packages: {} };
}

async function readRegistryRaw() {
  try {
    const p = registryFile();
    if (!(await exists(p))) return emptyRegistry();
    const r = await readJson(p);
    return {
      projects: Array.isArray(r.projects) ? r.projects : [],
      packages: r.packages && typeof r.packages === "object" ? r.packages : {},
    };
  } catch {
    return emptyRegistry();
  }
}

// Prune stale entries: project folders deleted/moved, package paths gone and
// store tarball missing.
export async function pruneRegistry() {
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
      pathOk =!!(entry && entry.path && (await exists(path.join(entry.path, "package.json"))));
    } catch {
      pathOk = false;
    }
    let storeOk = false;
    try {
      storeOk = !!(entry && entry.store && (await exists(entry.store)));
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
    // ignore write failures
  }
  return { removedProjects, removedPackages };
}

export async function loadRegistry() {
  if (NO_CACHE) return emptyRegistry();
  await pruneRegistry();
  const reg = await readRegistryRaw();
  return reg;
}

export async function saveRegistry(reg) {
  if (NO_CACHE) return;
  try {
    await mkdirp(txpmHome());
    await writeJson(registryFile(), { projects: [...new Set(reg.projects)], packages: reg.packages || {} });
  } catch {
    // ignore
  }
}

// Record an installed package for a project.
export async function registerInstall(projectRoot, name, version, dir, integrity, storeFile) {
  if (NO_CACHE) return;
  const reg = await readRegistryRaw();
  if (projectRoot && !reg.projects.includes(projectRoot)) reg.projects.push(projectRoot);
  const key = `${name}@${version}`;
  reg.packages[key] = {
    path: dir,
    integrity: integrity || null,
    store: storeFile || (integrity ? storePath(integrity) : null),
  };
  await saveRegistry(reg);
}

// Look up an installed package by exact name@version. Returns null when the
// entry is invalid/stale. The entry may still be usable through its store.
export async function findInRegistry(name, version) {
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
    storeOk = !!(entry.store && (await exists(entry.store)));
  } catch {
    storeOk = false;
  }
  if (!pathOk && !storeOk) return null;
  return { ...entry, pathOk, storeOk, version };
}

// Find any valid registry entry for `name` whose stored version satisfies the
// given matcher (e.g. exact pin or ^range). Used for zero-network reuse.
export async function findCompatibleInRegistry(name, matcher) {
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

// ---------------------------------------------------------------------------
// Cache management (txpm cache ls / clean)
// ---------------------------------------------------------------------------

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
          // ignore
        }
      }
    }
  };
  await walk(dir);
  return { files, bytes };
}

async function readDirEntriesSafe(dir) {
  const iter = await tjs.readDir(dir);
  const out = [];
  for await (const e of iter) out.push({ name: e.name, isDirectory: !!e.isDirectory, isFile: !!e.isFile });
  return out;
}

export async function cacheStats() {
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
      projectPaths: reg.projects,
    },
    totalBytes: checks.bytes + meta.bytes + store.bytes + registryBytes,
  };
}

export async function cacheClean() {
  await removeAll(checksDir());
  await removeAll(metaDir());
  await removeAll(storeDir());
  const pruned = await pruneRegistry();
  return pruned;
}

export function formatBytes(n) {
  if (n < 1024) return n + " B";
  if (n < 1024 * 1024) return (n / 1024).toFixed(1) + " KB";
  return (n / (1024 * 1024)).toFixed(2) + " MB";
}
