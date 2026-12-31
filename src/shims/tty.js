// src/shims/tty.js - tty detection + minimal ReadStream/WriteStream wrappers.

export function isatty(fd) {
  if (fd === 0) return !!(tjs.stdin && tjs.stdin.isTerminal);
  if (fd === 1) return !!(tjs.stdout && tjs.stdout.isTerminal);
  if (fd === 2) return !!(tjs.stderr && tjs.stderr.isTerminal);
  return false;
}

function dims() {
  let cols = 0;
  let rows = 0;
  try {
    cols = (tjs.stdout && tjs.stdout.width) || 0;
    rows = (tjs.stdout && tjs.stdout.height) || 0;
  } catch {
    // width/height throw when stdout is not a terminal
  }
  if (!cols) cols = (tjs.env.COLUMNS && parseInt(tjs.env.COLUMNS, 10)) || 80;
  if (!rows) rows = (tjs.env.LINES && parseInt(tjs.env.LINES, 10)) || 24;
  return { columns: cols, rows };
}

export class WriteStream {
  constructor(fd = 1) {
    this.fd = fd;
    this.isTTY = isatty(fd);
    this.columns = dims().columns;
    this.rows = dims().rows;
  }
  write(chunk) {
    const text = typeof chunk === "string" ? chunk : new TextDecoder().decode(chunk instanceof Uint8Array ? chunk : new Uint8Array(chunk));
    if (this.fd === 2) console.error(text.replace(/\n$/, ""));
    else console.log(text.replace(/\n$/, ""));
    return true;
  }
  end(chunk) {
    if (chunk !== undefined) this.write(chunk);
  }
  on() {}
  once() {}
  emit() {}
  cork() {}
  uncork() {}
  setDefaultEncoding() {}
}

export class ReadStream {
  constructor(fd = 0) {
    this.fd = fd;
    this.isTTY = isatty(fd);
    this.columns = dims().columns;
    this.rows = dims().rows;
    this._reader = null;
  }
  setRawMode(mode) {
    try {
      if (tjs.stdin && typeof tjs.stdin.setRawMode === "function") tjs.stdin.setRawMode(!!mode);
    } catch {
      // ignore
    }
    return this;
  }
  resume() {}
  pause() {}
  setEncoding() {}
  on() {}
  once() {}
  emit() {}
  async *[Symbol.asyncIterator]() {
    if (!tjs.stdin || typeof tjs.stdin.getReader !== "function") return;
    const reader = tjs.stdin.getReader();
    const dec = new TextDecoder();
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) yield dec.decode(value, { stream: true });
      }
    } finally {
      try {
        reader.releaseLock();
      } catch {
        // ignore
      }
    }
  }
}

export default { isatty, ReadStream, WriteStream };
