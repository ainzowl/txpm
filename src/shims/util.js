// src/shims/util.js - lightweight promisify, inherits, format, isDeepStrictEqual.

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
  stripVTControlCharacters: (s) => String(s).replace(/\x1b\[[0-9;]*m/g, ""),
};
util.types = { isDate: (v) => v instanceof Date, isRegExp: (v) => v instanceof RegExp, isUint8Array: (v) => v instanceof Uint8Array };

export default util;
