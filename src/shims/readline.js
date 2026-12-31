// src/shims/readline.js - createInterface(), question() and async line iteration
// over tjs.stdin using getReader() + TextDecoder.

import { EventEmitter } from "./events.js";

function splitLines(text, partial) {
  const combined = partial + text;
  const lines = combined.split(/\r?\n/);
  const rest = lines.pop() || "";
  return { lines, rest };
}

export function createInterface(options = {}) {
  const input = options.input || tjs.stdin;
  const output = options.output || tjs.stdout;
  const promptText = typeof options.prompt === "string" ? options.prompt : "> ";
  const rl = new EventEmitter();
  rl.closed = false;
  rl.line = "";
  rl.cursor = 0;
  rl._buffer = "";
  rl._queue = [];
  rl._waiters = [];
  rl._pendingQuestions = [];
  rl._eof = false;
  rl._started = false;

  const pushLine = (line) => {
    rl.line = "";
    if (rl._waiters.length) {
      rl._waiters.shift()(line);
    } else {
      rl._queue.push(line);
    }
    rl.emit("line", line);
  };

  const start = () => {
    if (rl._started) return;
    rl._started = true;
    if (!input || typeof input.getReader !== "function") {
      // No readable stdin: behave like an immediately-empty interface.
      rl._eof = true;
      queueMicrotask(() => rl.close());
      return;
    }
    (async () => {
      const reader = input.getReader();
      const dec = new TextDecoder();
      try {
        while (!rl.closed) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value === undefined || value === null) continue;
          const text = typeof value === "string" ? value : dec.decode(value, { stream: true });
          const { lines, rest } = splitLines(text, rl._buffer);
          for (const line of lines) {
            if (rl.closed) break;
            if (rl._pendingQuestions.length) {
              const q = rl._pendingQuestions.shift();
              q(line);
            } else {
              pushLine(line);
            }
          }
          rl._buffer = rest;
          if (rl._pendingQuestions.length && lines.length) {
            // handled above
          }
        }
        // Flush a trailing partial line (no newline at EOF).
        if (rl._buffer) {
          const line = rl._buffer;
          rl._buffer = "";
          if (rl._pendingQuestions.length) rl._pendingQuestions.shift()(line);
          else pushLine(line);
        }
      } catch (err) {
        rl.emit("error", err);
      } finally {
        rl._eof = true;
        rl.emit("close");
        rl.closed = true;
        while (rl._waiters.length) {
          const w = rl._waiters.shift();
          w(null);
        }
      }
    })();
  };

  rl.question = (query, callback) => {
    if (typeof query === "string") rl._write(query);
    if (rl.closed) {
      if (typeof callback === "function") callback(null);
      return;
    }
    if (rl._queue.length) {
      const line = rl._queue.shift();
      if (typeof callback === "function") queueMicrotask(() => callback(line));
      return;
    }
    start();
    rl._waiters.push((line) => {
      if (typeof callback === "function") callback(line);
    });
  };

  rl.prompt = () => {
    rl._write(promptText);
  };

  rl.setPrompt = (text) => {
    rl._prompt = text;
    return rl;
  };

  rl._write = (text) => {
    try {
      if (output && typeof output.write === "function") output.write(text);
      else if (output && output.getWriter) {
        const w = output.getWriter();
        w.write(new TextEncoder().encode(text)).then(() => w.releaseLock()).catch(() => {});
      } else {
        console.log(text.replace(/\n$/, ""));
      }
    } catch {
      // ignore output failures
    }
  };

  rl.write = (text) => {
    const { lines, rest } = splitLines(String(text), rl._buffer);
    for (const line of lines) pushLine(line);
    rl._buffer = rest;
    return true;
  };

  rl.pause = () => rl;
  rl.resume = () => {
    start();
    return rl;
  };

  rl.close = () => {
    if (rl.closed) return;
    rl.closed = true;
    rl.emit("close");
    while (rl._waiters.length) rl._waiters.shift()(null);
  };

  rl[Symbol.asyncIterator] = () => {
    start();
    return {
      async next() {
        if (rl._queue.length) return { value: rl._queue.shift(), done: false };
        if (rl._eof || rl.closed) return { value: undefined, done: true };
        return await new Promise((resolve) => {
          rl._waiters.push((line) => {
            if (line === null) resolve({ value: undefined, done: true });
            else resolve({ value: line, done: false });
          });
        });
      },
      async return() {
        rl.close();
        return { value: undefined, done: true };
      },
      [Symbol.asyncIterator]() {
        return this;
      },
    };
  };

  if (!options.terminal && input && typeof input.getReader === "function") {
    // Start lazily when iterated or questioned; also allow immediate event use.
  }
  return rl;
}

export function question(query, options = {}) {
  const rl = createInterface({ input: options.input, output: options.output, terminal: false });
  return new Promise((resolve) => {
    rl.question(query, (answer) => {
      rl.close();
      resolve(answer);
    });
  });
}

export const promises = { question };

const readline = { createInterface, question, promises, Interface: Object };
export default readline;
