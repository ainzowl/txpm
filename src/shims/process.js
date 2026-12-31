// src/shims/process.js - Node-style process object over tjs.env / tjs.args.

import path from "tjs:path";
import { EventEmitter } from "./events.js";

const stdout = makeStream("stdout");
const stderr = makeStream("stderr");

function makeStream(name) {
  const enc = new TextEncoder();
  const tjsStream = name === "stderr" ? tjs.stderr : tjs.stdout;
  const api = {
    _tjs: tjsStream,
    isTTY: false,
    columns: 80,
    rows: 24,
    write(chunk, encoding, cb) {
      const text = typeof chunk === "string" ? chunk : new TextDecoder().decode(chunk instanceof Uint8Array ? chunk : new Uint8Array(chunk));
      if (api._writer) {
        const p = api._writer.write(enc.encode(text));
        if (p && typeof p.catch === "function") p.catch(() => {});
      } else {
        writeFallback(text, name);
      }
      if (typeof encoding === "function") encoding();
      else if (typeof cb === "function") cb();
      return true;
    },
    end() {},
    on() {},
    once() {},
    emit() {},
  };
  return api;
}

let fallbackUnavailable = false;
function writeFallback(text, name) {
  if (name === "stderr") console.error(text.replace(/\n$/, ""));
  else console.log(text.replace(/\n$/, ""));
}

try {
  stdout.isTTY = !!(tjs.stdout && tjs.stdout.isTerminal);
  stderr.isTTY = !!(tjs.stderr && tjs.stderr.isTerminal);
  if (tjs.stdout && typeof tjs.stdout.getWriter === "function") stdout._writer = tjs.stdout.getWriter();
  if (tjs.stderr && typeof tjs.stderr.getWriter === "function") stderr._writer = tjs.stderr.getWriter();
} catch {
  // fall back to console
}

const eventBus = new EventEmitter();

function readStdinAsync() {
  const chunks = [];
  const enc = new TextEncoder();
  return (async () => {
    try {
      const reader = tjs.stdin.getReader();
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(value);
      }
    } catch {
      // stdin not readable
    }
  })();
}

const processShim = {
  env: tjs.env || {},
  cwd() {
    return tjs.cwd;
  },
  chdir(dir) {
    tjs.chdir(String(dir));
  },
  get argv() {
    return globalThis.__txpmArgv || tjs.args || [];
  },
  get argv0() {
    const a = globalThis.__txpmArgv || tjs.args || [];
    return a[0] || "";
  },
  get execPath() {
    return tjs.exePath || "";
  },
  execArgv: [],
  exit(code = 0) {
    tjs.exit(typeof code === "number" ? code : 0);
  },
  stdout,
  stderr,
  stdin: { isTTY: false, on() {}, once() {}, read() { return null; }, resume() {}, pause() {}, setEncoding() {}, pipe() {} },
  versions: {
    tjs: tjs.version,
    quickjs: (tjs.engine && tjs.engine.versions && tjs.engine.versions.quickjs) || "",
    uv: (tjs.engine && tjs.engine.versions && tjs.engine.versions.uv) || "",
    node: "0.0.0-txpm-shim",
  },
  release: { name: "txpm-shim", sourceUrl: "" },
  platform: path.sep === "\\" ? "win32" : "linux",
  arch: path.sep === "\\" ? "x64" : "x64",
  pid: tjs.pid || 0,
  ppid: tjs.ppid || 0,
  title: "tjs",
  nextTick(fn, ...args) {
    queueMicrotask(() => fn(...args));
  },
  hrtime: {
    bigint() {
      const t = tjs.engine && tjs.engine.uptime ? tjs.engine.uptime : 0;
      return BigInt(Math.round(t * 1e9));
    },
    now(t0) {
      const t = performance.now() * 1e6;
      return t0 ? t - t0 : t;
    },
  },
  uptime() {
    return performance.now() / 1000;
  },
  memoryUsage() {
    return { rss: 0, heapTotal: 0, heapUsed: 0, external: 0, arrayBuffers: 0 };
  },
  on(event, listener) {
    eventBus.on(event, listener);
    return processShim;
  },
  once(event, listener) {
    eventBus.once(event, listener);
    return processShim;
  },
  off(event, listener) {
    eventBus.off(event, listener);
    return processShim;
  },
  addListener(event, listener) {
    return processShim.on(event, listener);
  },
  removeListener(event, listener) {
    return processShim.off(event, listener);
  },
  emit(event, ...args) {
    return eventBus.emit(event, ...args);
  },
  listeners(event) {
    return eventBus.listeners(event);
  },
  cwdString() {
    return tjs.cwd;
  },
  exitCode: 0,
  allowedNodeEnvironmentFlags: new Set(),
  emitWarning(msg) {
    console.error(String(msg));
  },
  resourceUsage() {
    return {};
  },
};

export default processShim;
export const { env, cwd, argv, argv0, execPath, stdout: procStdout, stderr: procStderr, platform: procPlatform, arch: procArch, versions, nextTick, exit: procExit } = processShim;
export { processShim as process };
