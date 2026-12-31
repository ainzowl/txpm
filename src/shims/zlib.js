// src/shims/zlib.js - gzip/gunzip/deflate/inflate over Web CompressionStream / DecompressionStream.

import { Buffer } from "./buffer.js";

function toBytes(data, encoding) {
  if (typeof data === "string") return new Uint8Array(Buffer.from(data, encoding || "utf8"));
  if (data instanceof Uint8Array) return data;
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  return new Uint8Array(data || []);
}

async function pipeThrough(bytes, TransformCtor, format) {
  const stream = new Blob([bytes]).stream().pipeThrough(new TransformCtor(format));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

function callbackify(promiseFn) {
  return function (data, options, cb) {
    if (typeof options === "function") {
      cb = options;
      options = undefined;
    }
    const p = promiseFn(data, options);
    if (typeof cb === "function") {
      p.then(
        (res) => cb(null, res),
        (err) => cb(err)
      );
      return undefined;
    }
    return p;
  };
}

export const gzip = callbackify(async (data) => Buffer.fromBytes(await pipeThrough(toBytes(data), CompressionStream, "gzip")));
export const gunzip = callbackify(async (data) => Buffer.fromBytes(await pipeThrough(toBytes(data), DecompressionStream, "gzip")));
export const deflate = callbackify(async (data) => Buffer.fromBytes(await pipeThrough(toBytes(data), CompressionStream, "deflate")));
export const inflate = callbackify(async (data) => Buffer.fromBytes(await pipeThrough(toBytes(data), DecompressionStream, "deflate")));
export const deflateRaw = callbackify(async (data) => Buffer.fromBytes(await pipeThrough(toBytes(data), CompressionStream, "deflate-raw")));
export const inflateRaw = callbackify(async (data) => Buffer.fromBytes(await pipeThrough(toBytes(data), DecompressionStream, "deflate-raw")));
export const unzip = gunzip;

// Sync variants are not feasible on Web streams; surface a clear error instead of failing opaquely.
function unsupportedSync(name) {
  return () => {
    throw new Error(`zlib.${name}: synchronous compression is not supported in the txpm shim; use the async/callback form`);
  };
}
export const gzipSync = unsupportedSync("gzipSync");
export const gunzipSync = unsupportedSync("gunzipSync");
export const deflateSync = unsupportedSync("deflateSync");
export const inflateSync = unsupportedSync("inflateSync");

export function createGzip() {
  return createTransform("gzip", "compress");
}
export function createGunzip() {
  return createTransform("gzip", "decompress");
}
export function createDeflate() {
  return createTransform("deflate", "compress");
}
export function createInflate() {
  return createTransform("deflate", "decompress");
}

// Minimal stream-like transform: collects chunks and returns a promise for the result.
function createTransform(format, direction) {
  const chunks = [];
  let enc = "buffer";
  const listeners = new Map();
  return {
    on(event, listener) {
      const list = listeners.get(event) || [];
      list.push(listener);
      listeners.set(event, list);
      return this;
    },
    once(event, listener) {
      return this.on(event, listener);
    },
    emit(event, ...args) {
      for (const l of listeners.get(event) || []) l(...args);
    },
    setEncoding(encoding) {
      enc = encoding;
      return this;
    },
    write(chunk) {
      chunks.push(toBytes(chunk));
      return true;
    },
    end(chunk) {
      if (chunk !== undefined) chunks.push(toBytes(chunk));
      const total = chunks.reduce((a, c) => a + c.length, 0);
      const all = new Uint8Array(total);
      let off = 0;
      for (const c of chunks) {
        all.set(c, off);
        off += c.length;
      }
      const Ctor = direction === "compress" ? CompressionStream : DecompressionStream;
      pipeThrough(all, Ctor, format)
        .then((out) => {
          const buf = Buffer.fromBytes(out);
          this.emit("data", enc && enc !== "buffer" ? buf.toString(enc) : buf);
          this.emit("end");
        })
        .catch((err) => this.emit("error", err));
      return this;
    },
  };
}

const zlib = {
  gzip,
  gunzip,
  deflate,
  inflate,
  deflateRaw,
  inflateRaw,
  unzip,
  gzipSync,
  gunzipSync,
  deflateSync,
  inflateSync,
  createGzip,
  createGunzip,
  createDeflate,
  createInflate,
  constants: {
    Z_NO_FLUSH: 0,
    Z_SYNC_FLUSH: 2,
    Z_FINISH: 4,
    Z_DEFAULT_COMPRESSION: -1,
    Z_BEST_SPEED: 1,
    Z_BEST_COMPRESSION: 9,
  },
};

export default zlib;
