// src/shims/buffer.js - minimal Buffer built on Uint8Array + TextEncoder/TextDecoder.
// Covers the common surface used by pure-JS packages: Buffer.from/alloc/
// allocUnsafe/isBuffer/concat/byteLength and toString("utf8"|"base64"|"hex"|"latin1").

const textEnc = new TextEncoder();
const textDec = new TextDecoder();

export class Buffer extends Uint8Array {
  static from(value, encodingOrOffset, length) {
    if (typeof value === "string") {
      const enc = typeof encodingOrOffset === "string" ? encodingOrOffset : "utf8";
      if (enc === "base64") return Buffer.fromBytes(base64ToBytes(value));
      if (enc === "hex") return Buffer.fromBytes(hexToBytes(value));
      if (enc === "latin1" || enc === "binary") {
        const bytes = new Uint8Array(value.length);
        for (let i = 0; i < value.length; i++) bytes[i] = value.charCodeAt(i) & 0xff;
        return Buffer.fromBytes(bytes);
      }
      return Buffer.fromBytes(textEnc.encode(value));
    }
    if (value instanceof ArrayBuffer) {
      const offset = encodingOrOffset || 0;
      const len = length === undefined ? value.byteLength - offset : length;
      return new Buffer(value, offset, len);
    }
    if (ArrayBuffer.isView(value)) {
      return new Buffer(value.buffer, value.byteOffset, value.byteLength);
    }
    if (Array.isArray(value)) return Buffer.fromBytes(new Uint8Array(value));
    if (value && typeof value === "object" && typeof value.length === "number") {
      return Buffer.fromBytes(new Uint8Array(value));
    }
    throw new TypeError("Buffer.from: unsupported value");
  }

  static fromBytes(bytes) {
    const out = new Buffer(bytes.byteLength);
    out.set(bytes);
    return out;
  }

  static alloc(size, fill, encoding) {
    const buf = new Buffer(size);
    if (fill !== undefined) buf.fill(fill, 0, size, encoding);
    return buf;
  }

  static allocUnsafe(size) {
    return new Buffer(size);
  }

  static allocUnsafeSlow(size) {
    return new Buffer(size);
  }

  static isBuffer(value) {
    return value instanceof Buffer;
  }

  static isEncoding(enc) {
    return typeof enc === "string" && ["utf8", "utf-8", "ascii", "latin1", "binary", "base64", "hex", "utf16le", "ucs2"].includes(enc.toLowerCase());
  }

  static byteLength(value, encoding) {
    if (typeof value === "string") return Buffer.from(value, encoding).byteLength;
    return value && value.byteLength ? value.byteLength : 0;
  }

  static concat(list, totalLength) {
    if (!Array.isArray(list) || list.length === 0) return new Buffer(0);
    let len = totalLength;
    if (len === undefined) len = list.reduce((a, b) => a + b.byteLength, 0);
    const out = new Buffer(len);
    let off = 0;
    for (const item of list) {
      const view = item instanceof Uint8Array ? item : Buffer.from(item);
      if (off + view.byteLength > len) {
        out.set(view.subarray(0, len - off), off);
        break;
      }
      out.set(view, off);
      off += view.byteLength;
    }
    return out;
  }

  static compare(a, b) {
    const len = Math.min(a.byteLength, b.byteLength);
    for (let i = 0; i < len; i++) {
      if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1;
    }
    return a.byteLength === b.byteLength ? 0 : a.byteLength < b.byteLength ? -1 : 1;
  }

  toString(encoding, start, end) {
    const enc = (typeof encoding === "string" ? encoding : "utf8").toLowerCase();
    const view = this.subarray(start || 0, end === undefined ? this.byteLength : end);
    if (enc === "utf8" || enc === "utf-8") return textDec.decode(view);
    if (enc === "ascii") return textDec.decode(view);
    if (enc === "latin1" || enc === "binary") {
      let s = "";
      for (let i = 0; i < view.length; i++) s += String.fromCharCode(view[i]);
      return s;
    }
    if (enc === "base64") return bytesToBase64(view);
    if (enc === "hex") return bytesToHex(view);
    if (enc === "utf16le" || enc === "ucs2") {
      let s = "";
      for (let i = 0; i + 1 < view.length; i += 2) s += String.fromCharCode(view[i] | (view[i + 1] << 8));
      return s;
    }
    return textDec.decode(view);
  }

  equals(other) {
    if (!(other instanceof Uint8Array)) return false;
    if (this.byteLength !== other.byteLength) return false;
    for (let i = 0; i < this.byteLength; i++) if (this[i] !== other[i]) return false;
    return true;
  }

  readUInt32BE(offset = 0) {
    return ((this[offset] << 24) | (this[offset + 1] << 16) | (this[offset + 2] << 8) | this[offset + 3]) >>> 0;
  }

  writeUInt32BE(value, offset = 0) {
    this[offset] = (value >>> 24) & 0xff;
    this[offset + 1] = (value >>> 16) & 0xff;
    this[offset + 2] = (value >>> 8) & 0xff;
    this[offset + 3] = value & 0xff;
    return offset + 4;
  }
}

export function bytesToHex(bytes) {
  let out = "";
  for (let i = 0; i < bytes.length; i++) out += bytes[i].toString(16).padStart(2, "0");
  return out;
}

export function hexToBytes(hex) {
  const clean = String(hex).replace(/[^0-9a-fA-F]/g, "");
  const n = Math.floor(clean.length / 2);
  const out = new Uint8Array(n);
  for (let i = 0; i < n; i++) out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  return out;
}

export function bytesToBase64(bytes) {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

export function base64ToBytes(text) {
  const binary = atob(String(text).replace(/[^A-Za-z0-9+/=]/g, ""));
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

export default Buffer;
