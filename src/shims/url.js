// src/shims/url.js - Web URL/URLSearchParams plus Node-style helper exports.

import path from "tjs:path";

const URLCtor = globalThis.URL;
const URLSearchParamsCtor = globalThis.URLSearchParams;
export { URLCtor as URL, URLSearchParamsCtor as URLSearchParams };

const IS_WIN = path.sep === "\\";

export function fileURLToPath(url) {
  const u = url instanceof URL ? url : new URL(String(url));
  if (u.protocol !== "file:") throw new TypeError("fileURLToPath: URL must use the file: protocol");
  let p = decodeURIComponent(u.pathname);
  if (IS_WIN) {
    if (/^\/[A-Za-z]:/.test(p)) p = p.slice(1);
    p = p.replace(/\//g, "\\");
  }
  return p;
}

export function pathToFileURL(p) {
  let resolved = path.resolve(String(p));
  if (IS_WIN) resolved = resolved.replace(/\\/g, "/");
  if (!resolved.startsWith("/")) resolved = "/" + resolved;
  const encoded = resolved.split("/").map((seg) => encodeURIComponent(seg)).join("/");
  return new URL("file://" + encoded);
}

// Legacy url.parse() -> WHATWG URL parts object.
export function parse(urlStr, parseQueryString = false) {
  let u;
  try {
    u = new URL(String(urlStr));
  } catch {
    return { href: String(urlStr), protocol: null, host: null, hostname: null, port: null, pathname: null, search: null, query: null, hash: null, path: null };
  }
  const query = parseQueryString ? Object.fromEntries(u.searchParams.entries()) : u.search.replace(/^\?/, "");
  return {
    href: u.href,
    protocol: u.protocol,
    host: u.host,
    hostname: u.hostname.replace(/^\[|\]$/g, ""),
    port: u.port || null,
    pathname: u.pathname,
    search: u.search || null,
    query,
    hash: u.hash || null,
    path: u.pathname + u.search,
    auth: u.username ? u.username + (u.password ? ":" + u.password : "") : null,
    slashes: u.href.startsWith(u.protocol + "//"),
  };
}

// Legacy url.format() accepts a WHATWG URL or a parse()-shaped object.
export function format(urlOrObj) {
  if (urlOrObj instanceof URL || (urlOrObj && typeof urlOrObj.href === "string" && typeof urlOrObj.protocol === "string" && urlOrObj.searchParams)) {
    return urlOrObj.href;
  }
  const o = urlOrObj || {};
  let out = "";
  if (o.protocol) out += o.protocol.endsWith(":") ? o.protocol : o.protocol + ":";
  if (o.host || o.hostname) out += "//" + (o.auth ? o.auth + "@" : "") + (o.host || (o.hostname || "") + (o.port ? ":" + o.port : ""));
  out += o.pathname || o.path || "";
  if (o.search) out += o.search.startsWith("?") ? o.search : "?" + o.search;
  else if (o.query) out += "?" + (typeof o.query === "string" ? o.query : new URLSearchParams(o.query).toString());
  if (o.hash) out += o.hash.startsWith("#") ? o.hash : "#" + o.hash;
  return out;
}

export function resolve(from, to) {
  try {
    return new URL(String(to), new URL(String(from))).href;
  } catch {
    return format(to || {});
  }
}

export function domainToASCII(domain) {
  try {
    return new URL("http://" + domain).hostname;
  } catch {
    return "";
  }
}

export function domainToUnicode(domain) {
  return domain;
}

const url = { URL, URLSearchParams, fileURLToPath, pathToFileURL, parse, format, resolve, domainToASCII, domainToUnicode };
export default url;
