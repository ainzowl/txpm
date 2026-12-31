// src/shims/string_decoder.js - minimal StringDecoder over TextDecoder.

const NORMALIZE = { utf8: "utf-8", "utf-8": "utf-8", ucs2: "utf-16le", "ucs-2": "utf-16le", utf16le: "utf-16le", "utf-16le": "utf-16le", latin1: "latin1", binary: "latin1", ascii: "ascii", hex: "hex", base64: "base64" };

export class StringDecoder {
  constructor(encoding = "utf8") {
    this.encoding = String(encoding).toLowerCase();
    const norm = NORMALIZE[this.encoding] || "utf-8";
    this._decoder = null;
    if (norm === "utf-8" || norm === "utf-16le" || norm === "latin1" || norm === "ascii") {
      try {
        this._decoder = new TextDecoder(norm === "ascii" ? "utf-8" : norm, { fatal: false, ignoreBOM: false });
      } catch {
        this._decoder = new TextDecoder("utf-8");
      }
    }
  }

  write(buffer) {
    const bytes = typeof buffer === "string" ? new TextEncoder().encode(buffer) : buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
    if (this._decoder) return this._decoder.decode(bytes, { stream: true });
    // hex / base64 encodings: no streaming state, decode synchronously.
    let out = "";
    for (let i = 0; i < bytes.length; i++) {
      const b = bytes[i];
      out += this.encoding === "hex" ? b.toString(16).padStart(2, "0") : b.toString(2).padStart(8, "0");
    }
    return out;
  }

  end(buffer) {
    if (buffer !== undefined && buffer !== null) {
      this.write(buffer);
    }
    if (this._decoder) return this._decoder.decode();
    return "";
  }
}

export default StringDecoder;
