// src/shims/stream.js - lightweight Readable / Writable / Transform / PassThrough
// / pipeline bridging EventEmitter + Web Streams.

import { EventEmitter } from "./events.js";

export class Readable extends EventEmitter {
  constructor(options = {}) {
    super();
    this.readable = true;
    this.destroyed = false;
    this._objectMode = !!options.objectMode;
    this._encoding = null;
    this._queue = [];
    this._ended = false;
    this._flowing = false;
    this._endedEmitted = false;
    this._endCallbacks = [];
  }

  on(event, listener) {
    super.on(event, listener);
    if (event === "data") {
      this._flowing = true;
      queueMicrotask(() => {
        this._drain();
        if (this._ended && this._queue.length === 0 && !this._endedEmitted) this._emitEnd();
      });
    }
    return this;
  }

  _push(chunk) {
    if (this.destroyed) return false;
    if (chunk === null) {
      this._ended = true;
      if (this._flowing) {
        if (this._queue.length === 0) this._emitEnd();
      } else if (this._hasConsumer()) {
        queueMicrotask(() => {
          if (this._ended && this._queue.length === 0) this._emitEnd();
        });
      }
      return false;
    }
    const value = this._encoding && chunk instanceof Uint8Array ? new TextDecoder(this._encoding).decode(chunk) : chunk;
    this._queue.push(value);
    if (this._flowing) this._drain();
    return true;
  }

  _hasConsumer() {
    return this.listenerCount("data") > 0 || this.listenerCount("end") > 0 || this.listenerCount("readable") > 0;
  }

  _emitEnd() {
    if (this._endedEmitted) return;
    this._endedEmitted = true;
    this.readable = false;
    this.emit("end");
    this.emit("close");
    for (const cb of this._endCallbacks) cb();
    this._endCallbacks = [];
  }

  _drain() {
    while (this._flowing && this._queue.length) {
      const chunk = this._queue.shift();
      this.emit("data", chunk);
    }
    if (this._flowing && this._ended && this._queue.length === 0) this._emitEnd();
  }

  setEncoding(encoding) {
    this._encoding = encoding || "utf8";
    return this;
  }

  pause() {
    this._flowing = false;
    return this;
  }

  resume() {
    this._flowing = true;
    queueMicrotask(() => this._drain());
    return this;
  }

  read() {
    if (!this._queue.length) return null;
    return this._queue.shift();
  }

  isPaused() {
    return !this._flowing;
  }

  pipe(dest) {
    this.on("data", (chunk) => dest.write(chunk));
    let ended = false;
    const finish = () => {
      if (ended) return;
      ended = true;
      if (typeof dest.end === "function") dest.end();
      else if (typeof dest.emit === "function") dest.emit("finish");
    };
    this.on("end", finish);
    // If the source already ended before the listener was attached, finish now.
    if (this._ended && this._queue.length === 0 && this._endedEmitted) queueMicrotask(finish);
    this.resume();
    return dest;
  }

  destroy(err) {
    this.destroyed = true;
    this.readable = false;
    if (err) this.emit("error", err);
    this.emit("close");
  }

  async *[Symbol.asyncIterator]() {
    // Drain queued chunks first, then wait for future pushes/end.
    const queue = [];
    let ended = this._ended && this._queue.length === 0;
    const onData = (chunk) => queue.push(chunk);
    const onEnd = () => {
      ended = true;
    };
    this.on("data", onData);
    this.on("end", onEnd);
    if (this._queue.length) {
      const initial = this._queue.splice(0);
      for (const c of initial) yield c;
    }
    if (this._ended && !this._endedEmitted) this._emitEnd();
    while (true) {
      while (queue.length) yield queue.shift();
      if (ended || this.destroyed) break;
      await new Promise((r) => setTimeout(r, 0));
    }
    this.off("data", onData);
    this.off("end", onEnd);
  }
}

Readable.from = function (iterable) {
  const r = new Readable();
  (async () => {
    try {
      for await (const item of iterable) r._push(item);
      r._push(null);
    } catch (err) {
      r.emit("error", err);
    }
  })();
  return r;
};

export class Writable extends EventEmitter {
  constructor(options = {}) {
    super();
    this.writable = true;
    this.writableEnded = false;
    this.writableFinished = false;
    this.destroyed = false;
    this._write = options.write || ((chunk, enc, cb) => cb());
    this._final = options.final || ((cb) => cb());
  }

  write(chunk, encoding, cb) {
    if (typeof encoding === "function") {
      cb = encoding;
      encoding = undefined;
    }
    if (this.writableEnded || this.destroyed) {
      const err = new Error("write after end");
      if (typeof cb === "function") cb(err);
      this.emit("error", err);
      return false;
    }
    try {
      const result = this._write(chunk, encoding, (err) => {
        if (err) this.emit("error", err);
        else if (typeof cb === "function") cb();
      });
      if (result && typeof result.then === "function") {
        result.then(
          () => {
            if (typeof cb === "function") cb();
          },
          (err) => {
            this.emit("error", err);
            if (typeof cb === "function") cb(err);
          }
        );
      }
      return true;
    } catch (err) {
      this.emit("error", err);
      if (typeof cb === "function") cb(err);
      return false;
    }
  }

  end(chunk, encoding, cb) {
    if (typeof chunk === "function") {
      cb = chunk;
      chunk = undefined;
    }
    if (typeof encoding === "function") {
      cb = encoding;
      encoding = undefined;
    }
    if (chunk !== undefined) this.write(chunk, encoding);
    this.writableEnded = true;
    this.writable = false;
    try {
      const res = this._final((err) => {
        if (err) this.emit("error", err);
        this.writableFinished = true;
        this.emit("finish");
        this.emit("close");
        if (typeof cb === "function") cb(err || null);
      });
      if (res && typeof res.then === "function") {
        res.then(() => {
          if (!this.writableFinished) {
            this.writableFinished = true;
            this.emit("finish");
            this.emit("close");
            if (typeof cb === "function") cb();
          }
        });
      }
    } catch (err) {
      this.emit("error", err);
      if (typeof cb === "function") cb(err);
    }
    return this;
  }

  destroy(err) {
    this.destroyed = true;
    this.writable = false;
    if (err) this.emit("error", err);
    this.emit("close");
  }

  cork() {}
  uncork() {}
  setDefaultEncoding() {
    return this;
  }
}

export class Transform extends EventEmitter {
  constructor(options = {}) {
    super();
    this.readable = true;
    this.writable = true;
    this._transform = options.transform || ((chunk, enc, cb) => cb(null, chunk));
    this._flush = options.flush || ((cb) => cb());
    this._ended = false;
  }

  write(chunk, encoding, cb) {
    if (typeof encoding === "function") {
      cb = encoding;
      encoding = undefined;
    }
    try {
      const res = this._transform(chunk, encoding, (err, data) => {
        if (err) {
          this.emit("error", err);
          if (typeof cb === "function") cb(err);
          return;
        }
        if (data !== undefined && data !== null) this.emit("data", data);
        if (typeof cb === "function") cb();
      });
      if (res && typeof res.then === "function") {
        res.then((data) => {
          if (data !== undefined && data !== null) this.emit("data", data);
          if (typeof cb === "function") cb();
        }, (err) => {
          this.emit("error", err);
          if (typeof cb === "function") cb(err);
        });
      }
    } catch (err) {
      this.emit("error", err);
      if (typeof cb === "function") cb(err);
    }
    return true;
  }

  end(chunk, encoding, cb) {
    if (typeof chunk === "function") {
      cb = chunk;
      chunk = undefined;
    }
    if (chunk !== undefined) this.write(chunk, encoding);
    this._flush((err, data) => {
      if (data !== undefined && data !== null) this.emit("data", data);
      this.readable = false;
      this.writable = false;
      this.emit("end");
      this.emit("finish");
      this.emit("close");
      if (typeof cb === "function") cb(err || null);
    });
    return this;
  }

  pipe(dest) {
    this.on("data", (chunk) => dest.write(chunk));
    this.on("end", () => {
      if (typeof dest.end === "function") dest.end();
    });
    return dest;
  }

  destroy(err) {
    this.destroyed = true;
    this.readable = false;
    this.writable = false;
    if (err) this.emit("error", err);
    this.emit("close");
  }

  on(event, listener) {
    super.on(event, listener);
    if (event === "data") this._hasDataListener = true;
    return this;
  }
}

export class PassThrough extends Transform {
  constructor() {
    super({ transform(chunk, enc, cb) { cb(null, chunk); } });
  }
}

export function pipeline(...streams) {
  const cb = typeof streams[streams.length - 1] === "function" ? streams.pop() : null;
  const done = (err) => {
    if (typeof cb === "function") cb(err || null);
    return err || null;
  };
  let current = streams[0];
  for (let i = 1; i < streams.length; i++) {
    const next = streams[i];
    current.on("error", (err) => done(err));
    current.pipe(next);
    current = next;
  }
  // If all streams emit end/finish, call done.
  const last = streams[streams.length - 1];
  let finished = false;
  const finish = () => {
    if (finished) return;
    finished = true;
    done(null);
  };
  if (last && typeof last.on === "function") {
    last.on("finish", finish);
    last.on("end", finish);
    last.on("close", finish);
  }
  return last;
}

export function finished(stream, cb) {
  let called = false;
  const done = (err) => {
    if (called) return;
    called = true;
    if (typeof cb === "function") cb(err || null);
  };
  stream.on("end", () => done(null));
  stream.on("finish", () => done(null));
  stream.on("close", () => done(null));
  stream.on("error", (err) => done(err));
}

export const Stream = Readable;
export const Duplex = Transform;

const stream = { Readable, Writable, Transform, PassThrough, pipeline, finished, Stream, Duplex };
export default stream;
