// src/shims/child_process.js - minimal spawn / execFile wrapper over tjs.spawn.

import { EventEmitter } from "./events.js";
import { Buffer } from "./buffer.js";

function normalizeArgs(command, args, options) {
  if (Array.isArray(command)) {
    options = args || {};
    args = command.slice(1);
    command = command[0];
  } else if (args && !Array.isArray(args)) {
    options = args;
    args = [];
  }
  return { command, args: args || [], options: options || {} };
}

export function spawn(command, args, options) {
  const norm = normalizeArgs(command, args, options);
  const opts = norm.options;
  const shell = !!opts.shell;
  const stdio = opts.stdio || "pipe";
  const stdinOpt = Array.isArray(stdio) ? stdio[0] : stdio;
  const stdoutOpt = Array.isArray(stdio) ? stdio[1] : stdio;
  const stderrOpt = Array.isArray(stdio) ? stdio[2] : stdio;

  let argv;
  if (shell && tjs.env.OS === "Windows_NT") argv = ["cmd.exe", "/d", "/s", "/c", [norm.command, ...norm.args].join(" ")];
  else if (shell) argv = ["/bin/sh", "-c", [norm.command, ...norm.args].join(" ")];
  else argv = [norm.command, ...norm.args];

  const spawnOpts = { cwd: opts.cwd || undefined, env: opts.env || undefined };
  if (stdoutOpt === "pipe" || stdoutOpt === undefined) spawnOpts.stdout = "pipe";
  else if (stdoutOpt === "inherit") spawnOpts.stdout = "inherit";
  else if (stdoutOpt === "ignore") spawnOpts.stdout = "ignore";
  if (stderrOpt === "pipe" || stderrOpt === undefined) spawnOpts.stderr = "pipe";
  else if (stderrOpt === "inherit") spawnOpts.stderr = "inherit";
  else if (stderrOpt === "ignore") spawnOpts.stderr = "ignore";

  const child = new EventEmitter();
  child.pid = undefined;
  child.killed = false;
  child.exitCode = null;
  child.signalCode = null;
  child.stdin = makeStdin();
  child.stdout = makeReadable();
  child.stderr = makeReadable();
  child.spawnargs = argv;

  let native;
  try {
    native = tjs.spawn(argv, spawnOpts);
  } catch (err) {
    queueMicrotask(() => child.emit("error", err));
    return child;
  }
  child._native = native;
  child.pid = native.pid;

  if (native.stdout) forward(native.stdout, child.stdout, opts.encoding);
  if (native.stderr) forward(native.stderr, child.stderr, opts.encoding);

  native
    .wait()
    .then((status) => {
      child.exitCode = status && typeof status.exit_status === "number" ? status.exit_status : 0;
      child.signalCode = status ? status.term_signal : null;
      if (child.stdout) child.stdout._push(null);
      if (child.stderr) child.stderr._push(null);
      child.emit("exit", child.exitCode, child.signalCode);
      child.emit("close", child.exitCode, child.signalCode);
    })
    .catch((err) => child.emit("error", err));

  child.kill = (signal) => {
    child.killed = true;
    try {
      native.kill(signal);
    } catch {
      // ignore
    }
    return true;
  };

  return child;
}

function forward(stream, target, encoding) {
  (async () => {
    try {
      const reader = stream.getReader();
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        const chunk = value instanceof Uint8Array ? value : new Uint8Array(value);
        target._push(Buffer.fromBytes(chunk));
      }
    } catch (err) {
      target.emit("error", err);
    }
  })();
}

function makeReadable() {
  const r = new EventEmitter();
  r._queue = [];
  r._ended = false;
  r._flowing = false;
  r.setEncoding = (enc) => {
    r._encoding = enc;
    return r;
  };
  r._push = (chunk) => {
    if (chunk === null) {
      r._ended = true;
      if (r._flowing || r._queue.length === 0) {
        r.emit("end");
        r.emit("close");
      }
      return false;
    }
    const value = r._encoding && chunk instanceof Uint8Array ? new TextDecoder(r._encoding).decode(chunk) : chunk;
    r._queue.push(value);
    if (r._flowing) drain(r);
    return true;
  };
  r.on = (event, fn) => {
    EventEmitter.prototype.on.call(r, event, fn);
    if (event === "data") {
      r._flowing = true;
      queueMicrotask(() => drain(r));
    }
    return r;
  };
  r.pipe = (dest) => {
    r.on("data", (c) => dest.write(c));
    r.on("end", () => dest.end && dest.end());
    return dest;
  };
  r[Symbol.asyncIterator] = async function* () {
    const queue = [];
    const onData = (c) => queue.push(c);
    r.on("data", onData);
    while (true) {
      while (queue.length) yield queue.shift();
      if (r._ended) break;
      await new Promise((res) => setTimeout(res, 0));
    }
    r.off("data", onData);
  };
  return r;
}

function drain(r) {
  while (r._flowing && r._queue.length) r.emit("data", r._queue.shift());
  if (r._ended) {
    r.emit("end");
    r.emit("close");
  }
}

function makeStdin() {
  const writerHolder = { writer: null, closed: false };
  return {
    write(chunk, encoding) {
      try {
        const bytes = typeof chunk === "string" ? new TextEncoder().encode(chunk) : chunk instanceof Uint8Array ? chunk : new Uint8Array(chunk);
        // tjs.spawn child stdin is not exposed as a writable stream on this build;
        // write() is kept as a no-op-compatible stub so callers do not crash.
        void bytes;
      } catch {
        // ignore
      }
      return true;
    },
    end() {
      writerHolder.closed = true;
    },
    on() {
      return this;
    },
    once() {
      return this;
    },
  };
}

export function execFile(file, args, options, callback) {
  if (typeof args === "function") {
    callback = args;
    args = [];
    options = {};
  } else if (typeof options === "function") {
    callback = options;
    options = {};
  }
  args = args || [];
  options = options || {};
  const child = spawn(file, args, { ...options, stdio: ["ignore", "pipe", "pipe"] });
  const outChunks = [];
  const errChunks = [];
  let done = false;
  const finish = (err, stdout, stderr) => {
    if (done) return;
    done = true;
    if (typeof callback === "function") callback(err, stdout, stderr);
  };
  child.stdout.on("data", (c) => outChunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)));
  child.stderr.on("data", (c) => errChunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)));
  child.on("error", (err) => finish(err, Buffer.concat(outChunks), Buffer.concat(errChunks)));
  child.on("close", (code) => {
    const stdout = Buffer.concat(outChunks);
    const stderr = Buffer.concat(errChunks);
    if (code === 0) return finish(null, stdout, stderr);
    const err = new Error(execErrorMessage(file, code, stderr));
    err.code = code;
    err.stdout = stdout;
    err.stderr = stderr;
    finish(err, stdout, stderr);
  });
  return child;
}

function execErrorMessage(file, code, stderr) {
  const detail = stderr && stderr.toString ? stderr.toString("utf8").trim() : "";
  return detail ? `${file} exited with code ${code}: ${detail}` : `${file} exited with code ${code}`;
}

export function exec(command, options, callback) {
  if (typeof options === "function") {
    callback = options;
    options = {};
  }
  return execFile(command, [], { ...(options || {}), shell: true }, callback);
}

export function execFileSync(file, args, options) {
  throw new Error("child_process.execFileSync: synchronous spawn is not supported in the txpm shim; use execFile()");
}

const childProcess = { spawn, execFile, exec, execFileSync };
export default childProcess;
