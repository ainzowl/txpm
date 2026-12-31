// src/shims/assert.js - minimal Node assert (ok, equal, strictEqual, deepStrictEqual, throws, rejects, fail, AssertionError).

export class AssertionError extends Error {
  constructor(options = {}) {
    const msg = options.message || defaultMessage(options);
    super(msg);
    this.name = "AssertionError";
    this.code = "ERR_ASSERTION";
    this.actual = options.actual;
    this.expected = options.expected;
    this.operator = options.operator;
    this.generatedMessage = !options.message;
  }
}

function describe(v) {
  if (typeof v === "string") return "'" + v + "'";
  if (v === null) return "null";
  if (v === undefined) return "undefined";
  if (typeof v === "object") {
    try {
      return JSON.stringify(v);
    } catch {
      return String(v);
    }
  }
  return String(v);
}

function defaultMessage(o) {
  if (o.operator === "strictEqual" || o.operator === "equal") return `${describe(o.actual)} ${o.operator === "strictEqual" ? "!==" : "!="} ${describe(o.expected)}`;
  if (o.operator === "deepStrictEqual") return `Expected values to be strictly deep-equal:\n  actual: ${describe(o.actual)}\n  expected: ${describe(o.expected)}`;
  if (o.operator === "throws") return "Missing expected exception";
  if (o.operator === "rejects") return "Missing expected rejection";
  return "The expression evaluated to a falsy value";
}

export function ok(value, message) {
  if (!value) throw new AssertionError({ message, actual: value, expected: true, operator: "ok" });
}

export function equal(actual, expected, message) {
  // loose equality
  // eslint-disable-next-line eqeqeq
  if (actual != expected) throw new AssertionError({ message, actual, expected, operator: "equal" });
}

export function notEqual(actual, expected, message) {
  // eslint-disable-next-line eqeqeq
  if (actual == expected) throw new AssertionError({ message, actual, expected, operator: "notEqual" });
}

export function strictEqual(actual, expected, message) {
  if (!Object.is(actual, expected)) throw new AssertionError({ message, actual, expected, operator: "strictEqual" });
}

export function notStrictEqual(actual, expected, message) {
  if (Object.is(actual, expected)) throw new AssertionError({ message, actual, expected, operator: "notStrictEqual" });
}

export function deepEqual(actual, expected, message) {
  if (!looseDeepEqual(actual, expected)) throw new AssertionError({ message, actual, expected, operator: "deepEqual" });
}

export function notDeepEqual(actual, expected, message) {
  if (looseDeepEqual(actual, expected)) throw new AssertionError({ message, actual, expected, operator: "notDeepEqual" });
}

export function deepStrictEqual(actual, expected, message) {
  if (!deepEqualStrict(actual, expected)) throw new AssertionError({ message, actual, expected, operator: "deepStrictEqual" });
}

export function notDeepStrictEqual(actual, expected, message) {
  if (deepEqualStrict(actual, expected)) throw new AssertionError({ message, actual, expected, operator: "notDeepStrictEqual" });
}

function isObject(v) {
  return v !== null && typeof v === "object";
}

function deepEqualStrict(a, b) {
  if (Object.is(a, b)) return true;
  if (!isObject(a) || !isObject(b)) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (a instanceof Date && b instanceof Date) return a.getTime() === b.getTime();
  if (a instanceof RegExp && b instanceof RegExp) return String(a) === String(b);
  if (a instanceof Uint8Array && b instanceof Uint8Array) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
    return true;
  }
  const ka = Object.keys(a).filter((k) => a[k] !== undefined);
  const kb = Object.keys(b).filter((k) => b[k] !== undefined);
  if (ka.length !== kb.length) return false;
  for (const k of ka) {
    if (!Object.prototype.hasOwnProperty.call(b, k)) return false;
    if (!deepEqualStrict(a[k], b[k])) return false;
  }
  return true;
}

function looseDeepEqual(a, b) {
  // eslint-disable-next-line eqeqeq
  if (a == b) return true;
  if (!isObject(a) || !isObject(b)) return false;
  const ka = Object.keys(a);
  const kb = Object.keys(b);
  if (ka.length !== kb.length) return false;
  for (const k of ka) {
    if (!Object.prototype.hasOwnProperty.call(b, k)) return false;
    if (!looseDeepEqual(a[k], b[k])) return false;
  }
  return true;
}

function checkThrows(fn, error, message) {
  let threw = false;
  let thrown = null;
  try {
    fn();
  } catch (e) {
    threw = true;
    thrown = e;
  }
  if (!threw) throw new AssertionError({ message, operator: "throws", expected: error });
  if (typeof error === "function") {
    if (!(thrown instanceof error)) throw new AssertionError({ message: message || `Expected error ${error.name}`, actual: thrown, expected: error, operator: "throws" });
  } else if (error instanceof RegExp) {
    if (!error.test(String(thrown && thrown.message))) throw new AssertionError({ message: message || `Error message did not match ${error}`, actual: thrown, expected: error, operator: "throws" });
  } else if (error && typeof error === "object") {
    for (const k of Object.keys(error)) {
      if (!deepEqualStrict(thrown && thrown[k], error[k])) throw new AssertionError({ message: message || `Error property ${k} did not match`, actual: thrown, expected: error, operator: "throws" });
    }
  }
}

export function throws(fn, error, message) {
  if (typeof error === "string") {
    message = error;
    error = undefined;
  }
  checkThrows(fn, error, message);
}

export function doesNotThrow(fn, error, message) {
  if (typeof error === "string") {
    message = error;
    error = undefined;
  }
  try {
    fn();
  } catch (e) {
    throw new AssertionError({ message: message || "Unexpected exception", actual: e, operator: "doesNotThrow" });
  }
}

export async function rejects(fn, error, message) {
  if (typeof error === "string") {
    message = error;
    error = undefined;
  }
  let promise;
  try {
    promise = typeof fn === "function" ? fn() : fn;
  } catch (e) {
    throw new AssertionError({ message: message || "Expected promise rejection", actual: e, operator: "rejects" });
  }
  let rejected = false;
  let reason = null;
  try {
    await promise;
  } catch (e) {
    rejected = true;
    reason = e;
  }
  if (!rejected) throw new AssertionError({ message: message || "Missing expected rejection", operator: "rejects", expected: error });
  if (error !== undefined) {
    if (typeof error === "function") {
      if (!(reason instanceof error)) throw new AssertionError({ message, actual: reason, expected: error, operator: "rejects" });
    } else if (error instanceof RegExp) {
      if (!error.test(String(reason && reason.message))) throw new AssertionError({ message, actual: reason, expected: error, operator: "rejects" });
    } else if (error && typeof error === "object") {
      for (const k of Object.keys(error)) {
        if (!deepEqualStrict(reason && reason[k], error[k])) throw new AssertionError({ message, actual: reason, expected: error, operator: "rejects" });
      }
    }
  }
}

export async function doesNotReject(fn, error, message) {
  const promise = typeof fn === "function" ? fn() : fn;
  try {
    await promise;
  } catch (e) {
    throw new AssertionError({ message: message || "Unexpected rejection", actual: e, operator: "doesNotReject" });
  }
}

export function fail(message, actual, expected, operator) {
  if (message instanceof Error) throw message;
  throw new AssertionError({ message: message || "Failed", actual, expected, operator: operator || "fail" });
}

export function ifError(err) {
  if (err !== null && err !== undefined) throw err;
}

const assert = ok;
assert.ok = ok;
assert.equal = equal;
assert.notEqual = notEqual;
assert.strictEqual = strictEqual;
assert.notStrictEqual = notStrictEqual;
assert.deepEqual = deepEqual;
assert.notDeepEqual = notDeepEqual;
assert.deepStrictEqual = deepStrictEqual;
assert.notDeepStrictEqual = notDeepStrictEqual;
assert.throws = throws;
assert.doesNotThrow = doesNotThrow;
assert.rejects = rejects;
assert.doesNotReject = doesNotReject;
assert.fail = fail;
assert.ifError = ifError;
assert.AssertionError = AssertionError;
assert.strict = Object.assign((v, m) => strictEqual(v, true, m), assert);
assert.default = assert;

export default assert;
