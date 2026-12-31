// src/shims/crypto.js - thin wrapper over globalThis.crypto (WebCrypto) and
// tjs:hashing for node:crypto style helpers used by pure-JS packages.

import { Buffer } from "./buffer.js";

export function randomBytes(size, cb) {
  const out = Buffer.allocUnsafe(size);
  globalThis.crypto.getRandomValues(out);
  if (typeof cb === "function") {
    cb(null, out);
    return;
  }
  return out;
}

export function randomFillSync(buf, offset = 0, size) {
  const view = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  const len = size === undefined ? view.byteLength - offset : size;
  globalThis.crypto.getRandomValues(view.subarray(offset, offset + len));
  return buf;
}

export function randomUUID() {
  return globalThis.crypto.randomUUID();
}

export function randomInt(min, max) {
  if (max === undefined) {
    max = min;
    min = 0;
  }
  const range = max - min;
  if (range <= 0) throw new RangeError("randomInt: max must be greater than min");
  const buf = new Uint32Array(1);
  globalThis.crypto.getRandomValues(buf);
  return min + (buf[0] % range);
}

function toBytes(data, inputEncoding) {
  if (typeof data === "string") return Buffer.from(data, inputEncoding || "utf8");
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  return new Uint8Array(data || []);
}

export function createHash(algorithm, options) {
  const name = String(algorithm).toLowerCase().replace(/-/g, "");
  let hash = null;
  let data = null;

  return {
    update(input, inputEncoding) {
      const bytes = toBytes(input, inputEncoding);
      if (!hash) {
        data = new Uint8Array(bytes);
      } else {
        data = concatBytes(data, bytes);
      }
      return this;
    },
    async digestAsync(encoding) {
      return this.digest(encoding);
    },
    digest(encoding) {
      const result = digestSync(name, data || new Uint8Array(0), encoding);
      return result;
    },
  };
}

function concatBytes(a, b) {
  const out = new Uint8Array(a.length + b.length);
  out.set(a, 0);
  out.set(b, a.length);
  return out;
}

// tjs:hashing.createHash is synchronous; try it first, fall back to subtle.
let hashingModule = null;
try {
  hashingModule = await import("tjs:hashing");
} catch {
  hashingModule = null;
}

function digestSync(algorithm, bytes, encoding) {
  if (hashingModule && typeof hashingModule.createHash === "function") {
    const h = hashingModule.createHash(algorithm);
    h.update(bytes);
    return h.digest(encoding || "hex");
  }
  throw new Error("createHash(" + algorithm + "): synchronous digest requires tjs:hashing (unavailable); use crypto.subtle.digest()");
}

export async function subtleDigest(algorithm, data) {
  return new Uint8Array(await globalThis.crypto.subtle.digest(algorithm, data));
}

export const webcrypto = globalThis.crypto;

export const subtle = globalThis.crypto.subtle;

export function getRandomValues(array) {
  return globalThis.crypto.getRandomValues(array);
}

export function timingSafeEqual(a, b) {
  const x = toBytes(a);
  const y = toBytes(b);
  if (x.length !== y.length) return false;
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i];
  return diff === 0;
}

export function pbkdf2Sync(password, salt, iterations, keylen, digest) {
  throw new Error("pbkdf2Sync: not supported by the txpm crypto shim (use crypto.subtle.deriveBits)");
}

export function createHmac(algorithm, key) {
  throw new Error("createHmac: not supported by the txpm crypto shim");
}

export default {
  randomBytes,
  randomUUID,
  randomInt,
  randomFillSync,
  getRandomValues,
  createHash,
  subtle,
  webcrypto,
  timingSafeEqual,
  pbkdf2Sync,
  createHmac,
};
