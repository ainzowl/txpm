// src/shims/events.js - tiny EventEmitter (on, off, once, emit, add/removeListener).

export class EventEmitter {
  constructor() {
    this._events = new Map();
    if (this._init) this._init();
  }

  on(event, listener) {
    if (typeof listener !== "function") throw new TypeError("listener must be a function");
    const list = this._events.get(event) || [];
    list.push(listener);
    this._events.set(event, list);
    return this;
  }

  addListener(event, listener) {
    return this.on(event, listener);
  }

  prependListener(event, listener) {
    const list = this._events.get(event) || [];
    list.unshift(listener);
    this._events.set(event, list);
    return this;
  }

  once(event, listener) {
    if (typeof listener !== "function") throw new TypeError("listener must be a function");
    const wrapped = (...args) => {
      this.off(event, wrapped);
      listener.apply(this, args);
    };
    wrapped.listener = listener;
    return this.on(event, wrapped);
  }

  off(event, listener) {
    const list = this._events.get(event);
    if (!list) return this;
    if (!listener) {
      this._events.delete(event);
      return this;
    }
    const idx = list.findIndex((l) => l === listener || l.listener === listener);
    if (idx !== -1) list.splice(idx, 1);
    if (!list.length) this._events.delete(event);
    return this;
  }

  removeListener(event, listener) {
    return this.off(event, listener);
  }

  removeAllListeners(event) {
    if (event === undefined) this._events.clear();
    else this._events.delete(event);
    return this;
  }

  listeners(event) {
    return [...(this._events.get(event) || [])];
  }

  listenerCount(event) {
    const list = this._events.get(event);
    return list ? list.length : 0;
  }

  eventNames() {
    return [...this._events.keys()];
  }

  emit(event, ...args) {
    const list = this._events.get(event);
    if (!list || !list.length) {
      if (event === "error") {
        const err = args[0] instanceof Error ? args[0] : new Error("Unhandled error event: " + String(args[0]));
        throw err;
      }
      return false;
    }
    for (const listener of [...list]) listener.apply(this, args);
    return true;
  }

  setMaxListeners() {
    return this;
  }

  getMaxListeners() {
    return 0;
  }
}

EventEmitter.defaultMaxListeners = 10;

export default EventEmitter;
