// src/shims/timers.js - timers wrapping the runtime's global setTimeout/Interval
// plus a setImmediate built on queueMicrotask/setTimeout(..., 0).

export class Timeout {
  constructor(id, clearFn, ref = true) {
    this._id = id;
    this._clear = clearFn;
    this._ref = ref;
  }
  ref() {
    this._ref = true;
    return this;
  }
  unref() {
    this._ref = false;
    return this;
  }
  hasRef() {
    return this._ref;
  }
  refresh() {
    return this;
  }
  [Symbol.toPrimitive]() {
    return this._id;
  }
}

export function setTimeoutShim(callback, delay = 0, ...args) {
  const id = globalThis.setTimeout(() => callback(...args), delay);
  return new Timeout(id, () => globalThis.clearTimeout(id));
}

export function clearTimeoutShim(handle) {
  if (handle instanceof Timeout) handle._clear();
  else if (handle !== null && handle !== undefined) globalThis.clearTimeout(handle);
}

export function setIntervalShim(callback, delay = 0, ...args) {
  const id = globalThis.setInterval(() => callback(...args), delay);
  return new Timeout(id, () => globalThis.clearInterval(id));
}

export function clearIntervalShim(handle) {
  if (handle instanceof Timeout) handle._clear();
  else if (handle !== null && handle !== undefined) globalThis.clearInterval(handle);
}

export function setImmediateShim(callback, ...args) {
  let cancelled = false;
  const id = globalThis.setTimeout(() => {
    if (!cancelled) callback(...args);
  }, 0);
  return new Timeout(id, () => {
    cancelled = true;
    globalThis.clearTimeout(id);
  });
}

export function clearImmediateShim(handle) {
  clearTimeoutShim(handle);
}

export function queueMicrotaskShim(fn) {
  globalThis.queueMicrotask(fn);
}

export const promises = {
  setTimeout(delay = 0, value, options) {
    return new Promise((resolve, reject) => {
      const id = globalThis.setTimeout(() => {
        if (options && options.signal && options.signal.aborted) reject(options.signal.reason || new Error("The operation was aborted"));
        else resolve(value);
      }, delay);
      if (options && options.signal) {
        const onAbort = () => {
          globalThis.clearTimeout(id);
          reject(options.signal.reason || new Error("The operation was aborted"));
        };
        if (options.signal.aborted) onAbort();
        else options.signal.addEventListener("abort", onAbort, { once: true });
      }
    });
  },
  setImmediate(value, options) {
    return new Promise((resolve, reject) => {
      const id = globalThis.setTimeout(() => {
        if (options && options.signal && options.signal.aborted) reject(options.signal.reason || new Error("The operation was aborted"));
        else resolve(value);
      }, 0);
      if (options && options.signal) {
        const onAbort = () => {
          globalThis.clearTimeout(id);
          reject(options.signal.reason || new Error("The operation was aborted"));
        };
        if (options.signal.aborted) onAbort();
        else options.signal.addEventListener("abort", onAbort, { once: true });
      }
    });
  },
  async *setInterval(delay = 0, value, options) {
    const signal = options && options.signal;
    let next = 0;
    while (true) {
      if (signal && signal.aborted) throw signal.reason || new Error("The operation was aborted");
      await new Promise((resolve) => globalThis.setTimeout(resolve, next));
      next = delay;
      if (signal && signal.aborted) throw signal.reason || new Error("The operation was aborted");
      yield value;
    }
  },
};

const timers = {
  setTimeout: setTimeoutShim,
  clearTimeout: clearTimeoutShim,
  setInterval: setIntervalShim,
  clearInterval: clearIntervalShim,
  setImmediate: setImmediateShim,
  clearImmediate: clearImmediateShim,
  queueMicrotask: queueMicrotaskShim,
  promises,
  Timeout,
};

export default timers;
