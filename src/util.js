// src/util.js - small shared helpers built on txiki.js globals (tjs.*, Web APIs).
// No Node.js APIs are used anywhere in txpm.

import path from "tjs:path";

export { path };

export const VERSION = "0.1.0";
export const IS_WINDOWS = path.sep === "\\";
export const EXE_EXT = IS_WINDOWS ? ".exe" : "";

// ---------------------------------------------------------------------------
// File system helpers (all promise based, backed by tjs.*)
// ---------------------------------------------------------------------------

export async function statOrNull(p) {
  try {
    return await tjs.stat(p);
  } catch {
    return null;
  }
}

export async function exists(p) {
  return (await statOrNull(p)) !== null;
}

export async function isFile(p) {
  const s = await statOrNull(p);
  return !!s && !!s.isFile;
}

export async function isDirectory(p) {
  const s = await statOrNull(p);
  return !!s && !!s.isDirectory;
}

export async function mkdirp(p) {
  await tjs.makeDir(p, { recursive: true });
}

export async function readText(p) {
  return new TextDecoder().decode(await tjs.readFile(p));
}

export async function writeText(p, text) {
  await tjs.writeFile(p, text);
}

export async function writeJson(p, value) {
  await writeText(p, JSON.stringify(value, null, 2) + "\n");
}

export async function readJson(p) {
  return JSON.parse(await readText(p));
}

export async function removeAll(p) {
  try {
    await tjs.remove(p, { recursive: true });
  } catch (e) {
    if (!/ENOENT/.test(String(e && e.message))) throw e;
  }
}

// tjs.readDir returns an async iterable of entries with boolean isFile / isDirectory flags.
export async function readDirEntries(dir) {
  const out = [];
  const iter = await tjs.readDir(dir);
  for await (const e of iter) {
    out.push({ name: e.name, isFile: !!e.isFile, isDirectory: !!e.isDirectory });
  }
  return out;
}

export function sortKeys(obj) {
  const out = {};
  for (const k of Object.keys(obj).sort()) out[k] = obj[k];
  return out;
}

export function errorMessage(e) {
  return e && e.message ? e.message : String(e);
}

// ---------------------------------------------------------------------------
// Encoding / hashing helpers (WebCrypto + btoa, both built into txiki.js)
// ---------------------------------------------------------------------------

export function bytesToBase64(bytes) {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

const SUBTLE_ALGOS = { sha512: "SHA-512", sha384: "SHA-384", sha256: "SHA-256", sha1: "SHA-1" };

// Returns "sha512-<base64>" (Subresource Integrity format).
export async function sriHash(algorithm, bytes) {
  const subtleName = SUBTLE_ALGOS[algorithm];
  if (!subtleName) throw new Error("unsupported hash algorithm: " + algorithm);
  const digest = new Uint8Array(await crypto.subtle.digest(subtleName, bytes));
  return algorithm + "-" + bytesToBase64(digest);
}

// ---------------------------------------------------------------------------
// Terminal colours (ANSI). NO_COLOR wins over FORCE_COLOR; TTY auto-detected.
// ---------------------------------------------------------------------------

let colorCache = null;

export function colorEnabled() {
  if (colorCache !== null) return colorCache;
  const env = tjs.env;
  if (env.NO_COLOR !== undefined && env.NO_COLOR !== "") colorCache = false;
  else if (env.FORCE_COLOR !== undefined && env.FORCE_COLOR !== "" && env.FORCE_COLOR !== "0") colorCache = true;
  else {
    try {
      colorCache = !!tjs.stdout.isTerminal;
    } catch {
      colorCache = false;
    }
  }
  return colorCache;
}

export function paint(code, text) {
  return colorEnabled() ? "\x1b[" + code + "m" + text + "\x1b[0m" : String(text);
}

export const green = (t) => paint("32", t);
export const yellow = (t) => paint("33", t);
export const red = (t) => paint("31", t);
export const cyan = (t) => paint("36", t);
export const bold = (t) => paint("1", t);
export const dim = (t) => paint("2", t);

export function formatDuration(ms) {
  return ms < 1000 ? Math.round(ms) + "ms" : (ms / 1000).toFixed(2) + "s";
}
