// src/shims/path.js - re-exports tjs:path (default + named surface).
import path from "tjs:path";

export default path;
export const {
  basename,
  delimiter,
  dirname,
  extname,
  format,
  isAbsolute,
  join,
  normalize,
  parse,
  relative,
  resolve,
  sep,
  toNamespacedPath,
  posix,
  win32,
} = path;
