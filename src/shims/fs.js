// src/shims/fs.js - thin wrapper over tjs.* (async) plus sync variants backed
// by libc through tjs:ffi, so CommonJS/CLI-style packages work under txiki.js.

import path from "tjs:path";
import { Buffer, base64ToBytes, bytesToBase64 } from "./buffer.js";

const textDec = new TextDecoder();
const textEnc = new TextEncoder();
const IS_WIN = path.sep === "\\";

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
