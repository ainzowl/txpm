// src/projectcheck.js - scan a project's own source files for runtime
// incompatibilities (Bun-only, Deno-only, hard Node-only/native, browser DOM).

import { path, exists, readText, readDirEntries, green, yellow, red, bold, dim } from "./util.js";
import { lexJs, extractImports, countIdentifier } from "./lexer.js";

const SOURCE_EXT = /\.(js|mjs|cjs|ts|mts|cts)$/i;
const DECL_RE = /\.d\.(ts|mts|cts)$/i;
const IGNORE_DIRS = new Set(["node_modules", "dist", "build", ".git", ".txpm", ".tmp", "coverage", "out"]);

// Node built-ins txiki.js cannot emulate (no tjs:* module / Web equivalent).
const HARD_NODE = new Set([
  "inspector", "worker_threads", "vm", "cluster", "v8", "perf_hooks", "module", "repl",
  "dgram", "tls", "net", "http2", "dns", "async_hooks", "diagnostics_channel", "domain",
  "trace_events", "wasi", "sea", "test", "sqlite", "tty", "punycode", "constants", "sys",
]);

// Node built-ins that the lazy shim layer can map (NEEDS_SHIM).
const SHIM_NODE = new Set([
  "fs", "path", "os", "crypto", "stream", "util", "events", "buffer", "process", "url",
  "querystring", "assert", "timers", "timers/promises", "string_decoder", "zlib",
  "child_process", "readline", "http", "https", "console",
]);

const BUN_MODULES = new Set(["bun", "bun:sqlite", "bun:ffi", "bun:test", "bun:jsc", "bun:wrap"]);

// Browser-only DOM globals that do not exist on txiki.js.
const BROWSER_GLOBALS = ["document", "window", "localStorage", "sessionStorage", "indexedDB", "HTMLElement"];

function lineAt(text, idx) {
  let line = 1;
  const end = Math.min(idx, text.length);
  for (let i = 0; i < end; i++) if (text.charCodeAt(i) === 10) line++;
  return line;
}

function findLine(text, needle) {
  return lineAt(text, Math.max(0, text.indexOf(needle)));
}

const FINDING_VERDICT = {
  bun: "INCOMPATIBLE",
  deno: "INCOMPATIBLE",
  node: "NEEDS_SHIM",
  browser: "INCOMPATIBLE",
};

// Strip comments while keeping string/template/regex literals intact, so import
// specifiers can be matched without hitting comment text (lexer.js keeps
// comments in its `keep` view by design).
function stripComments(src) {
  let out = "";
  let i = 0;
  const n = src.length;
  while (i < n) {
    const c = src[i];
    if (c === "/" && src[i + 1] === "/") {
      let j = i + 2;
      while (j < n && src[j] !== "\n") j++;
      out += " ".repeat(j - i);
      i = j;
      continue;
    }
    if (c === "/" && src[i + 1] === "*") {
      let j = src.indexOf("*/", i + 2);
      j = j === -1 ? n : j + 2;
      out += src.slice(i, j).replace(/[^\n]/g, " ");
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
      out += src.slice(i, j);
      i = j;
      continue;
    }
    out += c;
    i++;
  }
  return out;
}

// analyzeProjectFile(absPath, relPath) -> { file, verdict, findings }
export async function analyzeProjectFile(absPath, relPath) {
  const src = await readText(absPath);
  const { keep, bare } = lexJs(src);
  const code = stripComments(src);
  const findings = [];
  const seen = new Set();
  const add = (line, category, symbol, verdict, reason) => {
    const key = category + "|" + symbol;
    if (seen.has(key)) return;
    seen.add(key);
    findings.push({ file: relPath, line, category, symbol, verdict, reason });
  };

  // ---- imports ----
  // Only treat a specifier as a real import when it appears in an actual
  // import/export/require position (string literal), not inside a regex or set
  // of strings that happens to mention a built-in name.
  const hasRealImport = (spec) => {
    const esc = spec.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const re = new RegExp(
      '(?:\\bfrom\\s+|\\bimport\\s*|\\brequire\\s*\\(\\s*|\\bimport\\s*\\(\\s*)(["\'])' + esc + '\\1'
    );
    return re.test(code);
  };
  for (const imp of extractImports(keep)) {
    const spec = imp.spec;
    if (!hasRealImport(spec)) continue;
    const line = findLine(code, spec);
    if (BUN_MODULES.has(spec) || spec.startsWith("bun:")) {
      add(line, "bun", 'import "' + spec + '"', "INCOMPATIBLE", "Bun-only module");
      continue;
    }
    if (spec.startsWith("jsr:") || spec.startsWith("npm:") || spec.startsWith("deno:")) {
      add(line, "deno", 'import "' + spec + '"', "INCOMPATIBLE", "Deno-only specifier");
      continue;
    }
    if (spec.startsWith("node:")) {
      const mod = spec.slice(5);
      if (HARD_NODE.has(mod)) add(line, "node", 'import "' + spec + '"', "INCOMPATIBLE", "hard Node-only built-in");
      else if (SHIM_NODE.has(mod)) add(line, "node", 'import "' + spec + '"', "NEEDS_SHIM", "Node built-in (shim-able)");
      else add(line, "node", 'import "' + spec + '"', "INCOMPATIBLE", "Node-only built-in");
      continue;
    }
    if (HARD_NODE.has(spec)) add(line, "node", 'import "' + spec + '"', "INCOMPATIBLE", "hard Node-only built-in");
    else if (SHIM_NODE.has(spec)) add(line, "node", 'import "' + spec + '"', "NEEDS_SHIM", "Node built-in (shim-able)");
  }

  // ---- globals ----
  // A global is a standalone identifier used as a value: skip object keys
  // (`process:`), property accesses (`.process`), and declarations.
  // Locally imported names are not globals (e.g. `import { Buffer } from "./buffer.js"`).
  const importedNames = new Set();
  {
    const reImp = /\bimport\s+(?:type\s+)?(?:\*\s+as\s+([\w$]+)|\{([^}]*)\}|([\w$]+))\s*(?:from\s*)?["']/g;
    let m;
    while ((m = reImp.exec(code))) {
      if (m[1]) importedNames.add(m[1]);
      if (m[3]) importedNames.add(m[3]);
      if (m[2]) {
        for (const part of m[2].split(",")) {
          const p = part.trim().replace(/^type\s+/, "");
          const as = p.match(/\bas\s+([\w$]+)$/);
          importedNames.add(as ? as[1] : p.split(/\s+/)[0]);
        }
      }
    }
  }

  // Is this position inside an `import { ... }` / `export { ... }` brace list?
  const inImportExportBraces = (idx) => {
    const before = bare.slice(Math.max(0, idx - 400), idx);
    const open = before.lastIndexOf("{");
    const close = before.lastIndexOf("}");
    if (open === -1 || open < close) return false;
    const head = before.slice(Math.max(0, open - 40), open);
    return /\b(?:import|export)\b[^{;]*$/.test(head);
  };

  const globalOccurrence = (ident) => {
    if (importedNames.has(ident)) return null;
    const esc = ident.replace(/\$/g, "\\$");
    const re = new RegExp("(^|[^\\w$.])" + esc + "(?![\\w$])", "g");
    const decl = new RegExp("(?:\\b(?:const|let|var|function|class)\\s+" + esc + "(?![\\w$])|\\b" + esc + "\\s*=>)");
    let m;
    while ((m = re.exec(bare))) {
      const pos = m.index + (m[0].length - ident.length);
      const after = bare.slice(pos + ident.length, pos + ident.length + 6);
      // object literal key: `ident:` (but not ternary `? ident :`)
      if (/^\s*:/.test(after) && !/\?\s*$/.test(bare.slice(Math.max(0, pos - 8), pos))) {
        continue;
      }
      // import/export alias or binding position (e.g. `export { x as process }`)
      if (/\bas\s+$/.test(bare.slice(Math.max(0, pos - 20), pos))) continue;
      // inside an import/export brace list
      if (inImportExportBraces(pos)) continue;
      // method definition: `ident(...) {` at the start of a line
      if (/^\s*\([^)]*\)\s*\{/.test(bare.slice(pos + ident.length, pos + ident.length + 120)) && /\n[ \t]*$/.test(bare.slice(Math.max(0, pos - 40), pos))) continue;
      // declared locally?
      if (decl.test(bare)) return null;
      return pos;
    }
    return null;
  };

  // Bun-only global
  const bunIdx = globalOccurrence("Bun");
  if (bunIdx !== null) {
    add(lineAt(bare, bunIdx), "bun", "Bun", "INCOMPATIBLE", "Bun-only global API (Bun.serve/Bun.file/...)");
  }
  // Deno-only global
  const denoIdx = globalOccurrence("Deno");
  if (denoIdx !== null) {
    add(lineAt(bare, denoIdx), "deno", "Deno", "INCOMPATIBLE", "Deno-only global API (Deno.readFile/Deno.serve/...)");
  }
  // Browser-only DOM globals
  for (const g of BROWSER_GLOBALS) {
    const idx = globalOccurrence(g);
    if (idx !== null) add(lineAt(bare, idx), "browser", g, "INCOMPATIBLE", "browser-only DOM global");
  }
  // navigator.serviceWorker specifically (navigator exists in txiki.js for other uses)
  const sw = /\bnavigator\s*\.\s*serviceWorker\b/.exec(bare);
  if (sw) add(lineAt(bare, sw.index), "browser", "navigator.serviceWorker", "INCOMPATIBLE", "browser-only Service Worker API");

  // Node native addon loading
  if (/\bprocess\.dlopen\b/.test(bare)) {
    const m = /\bprocess\.dlopen\b/.exec(bare);
    add(lineAt(bare, m.index), "node", "process.dlopen", "INCOMPATIBLE", "loads native .node addon");
  }
  for (const g of ["process", "Buffer", "__dirname", "__filename", "require", "setImmediate"]) {
    const idx = globalOccurrence(g);
    if (idx !== null) add(lineAt(bare, idx), "node", g, "NEEDS_SHIM", "Node-only global (shim-able)");
  }

  let verdict = "NATIVE";
  for (const f of findings) {
    if (f.verdict === "INCOMPATIBLE") {
      verdict = "INCOMPATIBLE";
      break;
    }
    verdict = "NEEDS_SHIM";
  }
  return { file: relPath, verdict, findings };
}

// ---- source discovery -------------------------------------------------------

async function collectFiles(root, relDir, out) {
  const abs = relDir ? path.join(root, relDir) : root;
  if (!(await exists(abs))) return;
  let entries;
  try {
    entries = await readDirEntries(abs);
  } catch {
    return;
  }
  for (const e of entries) {
    const rel = relDir ? relDir + "/" + e.name : e.name;
    if (e.isDirectory) {
      if (IGNORE_DIRS.has(e.name)) continue;
      if (!relDir && e.name !== "src" && e.name !== "lib") continue; // only descend into src/ and lib/ at root
      await collectFiles(root, rel, out);
    } else if (e.isFile) {
      if (!SOURCE_EXT.test(e.name) || DECL_RE.test(e.name)) continue;
      out.add(rel);
    }
  }
}

function collectExportTargets(node, out) {
  if (!node) return;
  if (typeof node === "string") {
    if (!node.includes("*")) out.add(node);
    return;
  }
  if (Array.isArray(node)) {
    for (const x of node) collectExportTargets(x, out);
    return;
  }
  if (typeof node === "object") {
    for (const v of Object.values(node)) collectExportTargets(v, out);
  }
}

function normalizeRel(root, p) {
  let rel = String(p).replace(/\\/g, "/");
  if (rel.startsWith("./")) rel = rel.slice(2);
  return rel;
}

export async function discoverSources(root, pkg = {}) {
  const files = new Set();
  // root-level JS/TS files
  await collectFiles(root, "", files);
  // src/ and lib/ trees
  await collectFiles(root, "src", files);
  await collectFiles(root, "lib", files);

  // package.json entry points: main, module, bin, exports
  const entries = new Set();
  if (typeof pkg.main === "string") entries.add(pkg.main);
  if (typeof pkg.module === "string") entries.add(pkg.module);
  if (pkg.bin) {
    if (typeof pkg.bin === "string") entries.add(pkg.bin);
    else if (typeof pkg.bin === "object") for (const v of Object.values(pkg.bin)) if (typeof v === "string") entries.add(v);
  }
  collectExportTargets(pkg.exports, entries);
  for (const e of entries) {
    const rel = normalizeRel(root, e);
    if (!SOURCE_EXT.test(rel) || DECL_RE.test(rel)) continue;
    if (await exists(path.join(root, rel))) files.add(rel);
  }

  return [...files].sort();
}

// analyzeProjectSources(root, pkg) -> { files: [...], scanned, verdict }
export async function analyzeProjectSources(root, pkg = {}) {
  const rels = await discoverSources(root, pkg);
  const results = [];
  for (const rel of rels) {
    try {
      results.push(await analyzeProjectFile(path.join(root, rel), rel));
    } catch {
      // unreadable/unparseable file: skip
    }
  }
  let verdict = "NATIVE";
  for (const r of results) {
    if (r.verdict === "INCOMPATIBLE") {
      verdict = "INCOMPATIBLE";
      break;
    }
    if (r.verdict === "NEEDS_SHIM") verdict = "NEEDS_SHIM";
  }
  return { files: results, scanned: results.length, verdict };
}

export function verdictColorV(verdict) {
  if (verdict === "NATIVE") return green(verdict.padEnd(12));
  if (verdict === "NEEDS_SHIM") return yellow(verdict.padEnd(12));
  return red(verdict.padEnd(12));
}

// formatSourceReport(analysis) -> string (empty string when nothing to show)
export function formatSourceReport(analysis) {
  if (!analysis) return "";
  const lines = [];
  const flagged = analysis.files.filter((f) => f.findings.length > 0);
  lines.push(bold("Project Source Compatibility") + dim(`  (${analysis.scanned} file(s) scanned, overall: ${analysis.verdict})`));
  if (!flagged.length) {
    lines.push("  " + green("✔") + " all project source files are NATIVE (Web Standards / txiki.js only)");
    return lines.join("\n");
  }
  for (const f of flagged) {
    lines.push("  " + f.file + "  " + verdictColorV(f.verdict));
    for (const finding of f.findings) {
      lines.push(
        "    " +
          verdictColorV(finding.verdict) +
          "  " +
          dim("line " + finding.line) +
          "  " +
          (finding.category === "bun" ? red("bun") : finding.category === "deno" ? red("deno") : finding.category === "browser" ? red("browser") : yellow("node")) +
          "  " +
          dim("·") +
          " " +
          finding.symbol +
          "  " +
          dim("— " + finding.reason)
      );
    }
  }
  return lines.join("\n");
}
