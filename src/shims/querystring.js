// src/shims/querystring.js - parse / stringify / escape / unescape on URLSearchParams.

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
    const key = unescape(rawKey.replace(/\+/g, " "));
    const val = unescape(rawVal.replace(/\+/g, " "));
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
