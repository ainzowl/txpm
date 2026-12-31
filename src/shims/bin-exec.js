// src/shims/bin-exec.js - lazy shim launcher for node_modules/.bin wrappers.
// Invoked as: tjs run <shimsDir>/bin-exec.js <target.js> [...args]
// Crawls the target's relative import graph and injects only the node:* aliases
// and Node-only globals that are actually used.

import path from "tjs:path";

const target = tjs.args[3];
const rest = tjs.args.slice(4);
if (!target) {
  console.error("txpm bin-exec: missing target script");
  tjs.exit(1);
}

const shimsDir = import.meta.dirname;
const SHIM_FILES = {
  fs: "fs.js",
  path: "path.js",
  os: "os.js",
  process: "process.js",
  buffer: "buffer.js",
  events: "events.js",
  util: "util.js",
  crypto: "crypto.js",
  url: "url.js",
  querystring: "querystring.js",
  assert: "assert.js",
  timers: "timers.js",
  "timers/promises": "timers-promises.js",
  string_decoder: "string_decoder.js",
  zlib: "zlib.js",
  stream: "stream.js",
  child_process: "child_process.js",
  tty: "tty.js",
  readline: "readline.js",
};
const GLOBAL_FILES = { process: "process.js", Buffer: "buffer.js", setImmediate: "set-immediate.js" };
const BUILTINS = new Set([
  "fs", "path", "os", "process", "buffer", "events", "util", "crypto",
  "assert", "async_hooks", "child_process", "cluster", "console", "constants", "dgram", "diagnostics_channel", "dns", "domain",
  "http", "http2", "https", "inspector", "module", "net", "perf_hooks", "punycode", "querystring", "readline", "repl",
  "stream", "stream/promises", "string_decoder", "sys", "timers", "tls", "trace_events", "tty", "url", "v8", "vm", "worker_threads", "zlib",
  "timers/promises",
]);

const dec = new TextDecoder();

async function exists(p) {
  try {
    await tjs.stat(p);
    return true;
  } catch {
    return false;
  }
}

async function resolveRel(fromFile, spec) {
  const clean = spec.split(/[?#]/)[0];
  if (!clean.startsWith(".")) return null;
  const base = path.resolve(path.dirname(fromFile), clean);
  for (const cand of [base, base + ".js", base + ".mjs", base + ".cjs", path.join(base, "index.js"), path.join(base, "index.mjs")]) {
    if (await exists(cand)) return cand;
  }
  return null;
}

const imports = {};
const globals = new Set();

// ---- tiny comment/string-aware scanner (mirrors src/lexer.js behavior) ----
function scan(src) {
  // blank out comments and string contents but keep import specifiers
  let keep = "";
  let bare = "";
  let i = 0;
  const n = src.length;
  while (i < n) {
    const c = src[i];
    if (c === "/" && src[i + 1] === "/") {
      let j = i + 2;
      while (j < n && src[j] !== "\n") j++;
      keep += " ".repeat(j - i);
      bare += " ".repeat(j - i);
      i = j;
      continue;
    }
    if (c === "/" && src[i + 1] === "*") {
      let j = src.indexOf("*/", i + 2);
      j = j === -1 ? n : j + 2;
      keep += " ".repeat(j - i);
      bare += " ".repeat(j - i);
      i = j;
      continue;
    }
    if (c === '"' || c === "'" || c === "`") {
      let j = i + 1;
      while (j < n) {
        const d = src[j];
        if (d === "\\") {
          j += 2;
          continue;
        }
        if (d === c) {
          j++;
          break;
        }
        j++;
      }
      const lit = src.slice(i, j);
      keep += lit;
      bare += " ".repeat(lit.length);
      i = j;
      continue;
    }
    keep += c;
    bare += c;
    i++;
  }
  return { keep, bare };
}

const RE_BUILTIN = /(?:from\s+|import\s*\(\s*|import\s+|require\s*\(\s*)(["'])([^"'\n]+)\1/g;

async function crawl(file) {
  if (visited.has(file)) return;
  visited.add(file);
  let src;
  try {
    src = dec.decode(await tjs.readFile(file));
  } catch {
    return;
  }
  const { keep, bare } = scan(src);
  let m;
  RE_BUILTIN.lastIndex = 0;
  while ((m = RE_BUILTIN.exec(keep))) {
    const spec = m[2];
    let mod = null;
    if (spec.startsWith("node:")) mod = spec.slice(5);
    else if (BUILTINS.has(spec)) mod = spec;
    if (mod && SHIM_FILES[mod]) {
      const url = "file:///" + path.join(shimsDir, SHIM_FILES[mod]).replace(/\\/g, "/");
      imports["node:" + mod] = url;
      imports[mod] = url;
    }
    if (spec.startsWith(".")) {
      const next = await resolveRel(file, spec);
      if (next) await crawl(next);
    }
  }
  for (const g of Object.keys(GLOBAL_FILES)) {
    const re = new RegExp("(^|[^\\w$.])" + g + "([^\\w$]|$)");
    if (re.test(bare)) globals.add(g);
  }
}

const visited = new Set();
await crawl(path.resolve(target));

if (Object.keys(imports).length) tjs.setImportMap({ imports });

if (globals.size) {
  globalThis.__txpmArgv = [tjs.exePath, target, ...rest];
  for (const g of globals) {
    const mod = await import("file:///" + path.join(shimsDir, GLOBAL_FILES[g]).replace(/\\/g, "/"));
    globalThis[g] = mod.default !== undefined ? mod.default : mod;
  }
}

await import("file:///" + target.replace(/\\/g, "/"));
