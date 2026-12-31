// src/tar.js - minimal POSIX (ustar) tar reader that works entirely in memory.
// Supports regular files, directories, symlinks, GNU long names (L) and PAX
// extended headers (x). No Node.js "zlib"/buffer APIs: decompression happens in
// registry.js via the Web-standard DecompressionStream("gzip").

import { path, mkdirp } from "./util.js";

const BLOCK = 512;
const dec = new TextDecoder();

function readString(buf, offset, length) {
  let end = offset;
  const max = offset + length;
  while (end < max && buf[end] !== 0) end++;
  return dec.decode(buf.subarray(offset, end));
}

function readOctal(buf, offset, length) {
  // Files larger than 8 GiB use base-256 (first byte has the high bit set).
  if (buf[offset] & 0x80) {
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

// classify(typeflag) -> "file" | "dir" | "symlink" | "other"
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
  // Records look like "<length> <key>=<value>\n" (length counts the whole record).
  const out = {};
  const text = dec.decode(data);
  let pos = 0;
  while (pos < text.length) {
    const space = text.indexOf(" ", pos);
    if (space === -1) break;
    const length = parseInt(text.slice(pos, space), 10);
    if (!length) break;
    const record = text.slice(space + 1, pos + length - 1);
    const eq = record.indexOf("=");
    if (eq !== -1) out[record.slice(0, eq)] = record.slice(eq + 1);
    pos += length;
  }
  return out;
}

// parseTar(bytes) -> Array<{ name, type, mode, size, data, linkname }>
// Names keep the archive layout (npm tarballs use the "package/" prefix).
export function parseTar(bytes) {
  const entries = [];
  let offset = 0;
  let pendingName = null;
  let pendingPax = null;

  const nextBlock = () => (offset + BLOCK <= bytes.length ? bytes.subarray(offset, offset + BLOCK) : null);
  const isZeroBlock = (block) => {
    for (let i = 0; i < BLOCK; i++) if (block[i] !== 0) return false;
    return true;
  };

  while (true) {
    const header = nextBlock();
    if (!header) break;
    offset += BLOCK;
    if (isZeroBlock(header)) break; // end-of-archive marker
    if (!checksumOk(header)) break;

    const typeflag = String.fromCharCode(header[156] || 0x30);
    const size = readOctal(header, 124, 12);
    const dataBlocks = Math.ceil(size / BLOCK) * BLOCK;
    const data = bytes.subarray(offset, Math.min(offset + size, bytes.length));
    offset += dataBlocks;

    if (typeflag === "L") {
      // GNU long name: payload is the name for the NEXT entry.
      pendingName = dec.decode(data).replace(/\0+$/, "");
      continue;
    }
    if (typeflag === "x") {
      pendingPax = parsePax(data);
      continue;
    }
    if (typeflag === "g") continue; // global PAX header (ignored)

    let name = readString(header, 0, 100);
    const prefix = readString(header, 345, 155);
    if (prefix && header[257] === 0x75 /* "u" of ustar */) name = prefix + "/" + name;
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
      mode: readOctal(header, 100, 8) & 0o7777,
      size: entrySize,
      data,
      linkname: readString(header, 157, 100),
    });
  }
  return entries;
}

// Prefix tar entry names/paths safely. Returns null when a path would escape destDir.
export function safeJoin(destDir, relPath) {
  const normalized = relPath.replace(/\\/g, "/").replace(/^\.\//, "").replace(/\/+$/, "");
  if (!normalized || normalized.startsWith("/") || /^[A-Za-z]:/.test(normalized)) return null;
  const parts = normalized.split("/");
  if (parts.some((p) => p === ".." || p === "" || p === ".")) return null;
  const dest = path.join(destDir, ...parts);
  return { rel: normalized, dest };
}

// extractToDisk(entries, destDir, { stripPrefix }) -> { files, dirs }
// Regular files and directories are written. Symlinks are skipped (npm forbids
// them in published tarballs and they are a path-traversal hazard).
// If a file already exists as a directory (or vice versa) it is replaced.
export async function extractToDisk(entries, destDir, options = {}) {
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
      // Replace a stale directory/symlink sitting where a file must go.
      const existing = await tjs.lstat(joined.dest).catch(() => null);
      if (existing && existing.isDirectory) await tjs.remove(joined.dest, { recursive: true }).catch(() => {});
      else if (existing && existing.isSymbolicLink) await tjs.remove(joined.dest).catch(() => {});
      await tjs.writeFile(joined.dest, entry.data);
      if (entry.mode & 0o111) await tjs.chmod(joined.dest, entry.mode).catch(() => {});
      files.push(joined.rel);
    }
  }
  return { files, dirs };
}

// Strips npm's "package/" folder from entry names, returning "path -> entry".
export function indexEntries(entries, prefix = "package/") {
  const map = new Map();
  for (const e of entries) {
    if (!e.name.startsWith(prefix)) continue;
    const rel = e.name.slice(prefix.length).replace(/\/+$/, "");
    if (!rel) continue;
    map.set(rel, e);
  }
  return map;
}
