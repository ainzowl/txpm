// src/lexer.js - tiny JavaScript tokenizer used by the static checker.
// It removes comments and produces two views of a source file:
//   keep - comments stripped; string / template / regex literals intact
//          (used to read import specifiers)
//   bare - comments stripped AND literal contents blanked
//          (used to scan for identifiers such as `process` or `require`
//           without matching text inside comments or strings)

const REGEX_PRECEDERS = new Set([
  "", "(", ",", "=", ":", "[", "!", "&", "|", "?", "{", "}", ";", "+", "-", "*", "%", "^", "~", "<", ">",
  "return", "typeof", "instanceof", "in", "of", "new", "delete", "void", "throw", "case", "do", "else",
  "yield", "await",
]);

const isIdentStart = (c) => (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95 || c === 36;
const isIdentPart = (c) => isIdentStart(c) || (c >= 48 && c <= 57) || c === 95 || c === 36;
const isDigit = (c) => c >= 48 && c <= 57;

export function lexJs(src) {
  const n = src.length;
  const keep = [];
  const bare = [];
  let i = 0;
  let lastTok = "";
  // Frames: { kind: "template" } for template text, { kind: "expr", depth } for ${...} code.
  const stack = [];

  const emitBoth = (s) => {
    keep.push(s);
    bare.push(s);
  };
  const emitKeepOnly = (s) => {
    keep.push(s);
    bare.push(s.replace(/[^\n]/g, " "));
  };
  const inTemplateText = () => stack.length > 0 && stack[stack.length - 1].kind === "template";

  while (i < n) {
    const c = src[i];

    if (inTemplateText()) {
      if (c === "\\") {
        emitKeepOnly(src.substr(i, 2));
        i += 2;
        continue;
      }
      if (c === "`") {
        keep.push("`");
        bare.push(" ");
        stack.pop();
        lastTok = ")";
        i++;
        continue;
      }
      if (c === "$" && src[i + 1] === "{") {
        keep.push("${");
        bare.push("  ");
        stack.push({ kind: "expr", depth: 0 });
        lastTok = "(";
        i += 2;
        continue;
      }
      emitKeepOnly(c);
      i++;
      continue;
    }

    // ---- code mode ----
    if (c === "/" && src[i + 1] === "/") {
      let j = i + 2;
      while (j < n && src[j] !== "\n") j++;
      emitKeepOnly(src.slice(i, j));
      i = j;
      continue;
    }
    if (c === "/" && src[i + 1] === "*") {
      let j = src.indexOf("*/", i + 2);
      j = j === -1 ? n : j + 2;
      emitKeepOnly(src.slice(i, j));
      i = j;
      continue;
    }
    if (c === '"' || c === "'") {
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
        if (d === "\n") break;
        j++;
      }
      emitKeepOnly(src.slice(i, j));
      lastTok = ")";
      i = j;
      continue;
    }
    if (c === "`") {
      keep.push("`");
      bare.push(" ");
      stack.push({ kind: "template" });
      lastTok = ")";
      i++;
      continue;
    }
    if (c === "/" && REGEX_PRECEDERS.has(lastTok)) {
      let j = i + 1;
      let inClass = false;
      while (j < n) {
        const d = src[j];
        if (d === "\\") {
          j += 2;
          continue;
        }
        if (d === "\n") break;
        if (inClass) {
          if (d === "]") inClass = false;
        } else if (d === "[") {
          inClass = true;
        } else if (d === "/") {
          j++;
          break;
        }
        j++;
      }
      while (j < n && isIdentPart(src.charCodeAt(j))) j++;
      emitKeepOnly(src.slice(i, j));
      lastTok = ")";
      i = j;
      continue;
    }
    const cc = src.charCodeAt(i);
    if (isIdentStart(cc)) {
      let j = i + 1;
      while (j < n && isIdentPart(src.charCodeAt(j))) j++;
      const word = src.slice(i, j);
      emitBoth(word);
      lastTok = word;
      i = j;
      continue;
    }
    if (isDigit(cc)) {
      let j = i + 1;
      while (j < n && (isIdentPart(src.charCodeAt(j)) || src[j] === ".")) j++;
      emitBoth(src.slice(i, j));
      lastTok = ")";
      i = j;
      continue;
    }
    if (c === "{") {
      const top = stack[stack.length - 1];
      if (top && top.kind === "expr") top.depth++;
      emitBoth(c);
      lastTok = "{";
      i++;
      continue;
    }
    if (c === "}") {
      const top = stack[stack.length - 1];
      if (top && top.kind === "expr" && top.depth === 0) {
        // End of a ${...} expression: back to template text.
        keep.push("}");
        bare.push(" ");
        stack.pop();
        stack.push({ kind: "template" });
        lastTok = ")";
        i++;
        continue;
      }
      if (top && top.kind === "expr") top.depth--;
      emitBoth(c);
      lastTok = "}";
      i++;
      continue;
    }
    if (c === " " || c === "\t" || c === "\r" || c === "\n") {
      emitBoth(c);
      i++;
      continue;
    }
    // Operators / punctuation
    const two = src.substr(i, 2);
    if (two === "=>" || two === "++" || two === "--") {
      emitBoth(two);
      lastTok = two === "=>" ? "=>" : ")";
      i += 2;
      continue;
    }
    emitBoth(c);
    lastTok = c === ")" || c === "]" ? ")" : c;
    i++;
  }

  return { keep: keep.join(""), bare: bare.join("") };
}

// extractImports(keep) -> Array<{ spec, kind }>
// kind: "static" | "export" | "dynamic" | "require"
export function extractImports(keep) {
  const out = [];
  const seen = new Set();
  const add = (spec, kind) => {
    const key = kind + ":" + spec;
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ spec, kind });
  };

  // Static forms (strings are still intact in "keep"):
  //   import x from "s" | import {a, b} from "s" | import * as x from "s"
  //   export {a} from "s" | export * from "s" | import "s"
  const reFrom = /\b(?:import|export)\s+(?:type\s+)?(?:[\w$*{}\s,]+?\s+from\s+)(["'])([^"'\n]+)\1/g;
  let m;
  while ((m = reFrom.exec(keep))) add(m[2], "static");
  const reSideEffect = /\bimport\s+(["'])([^"'\n]+)\1/g;
  while ((m = reSideEffect.exec(keep))) {
    // Skip if this is actually "import x from '...'" - the static pass saw it.
    const before = keep.slice(Math.max(0, m.index - 6), m.index);
    if (/\b(?:from|as)\s*$/.test(before)) continue;
    add(m[2], "static");
  }
  // Dynamic import("x")
  const reDynamic = /\bimport\s*\(\s*(["'])([^"'\n]+)\1\s*\)/g;
  while ((m = reDynamic.exec(keep))) add(m[2], "dynamic");
  // require("x") - not preceded by an identifier character or "."
  const reRequire = /\brequire\s*\(\s*(["'])([^"'\n]+)\1\s*\)/g;
  while ((m = reRequire.exec(keep))) {
    const before = keep[m.index - 1] || "";
    if (before === "." || before === "$" || /[\w$]/.test(before)) continue;
    const word = keep.slice(Math.max(0, m.index - 8), m.index);
    if (/function\s*$/.test(word)) continue;
    add(m[2], "require");
  }
  return out;
}

// countIdentifier(bare, name) -> number of standalone identifier uses.
// Ignores property accesses (obj.name), local declarations/imports of the
// name, and method definitions such as `process(schema) { ... }`.
export function countIdentifier(bare, name) {
  const esc = name.replace(/\$/g, "\\$");
  // 1. Locally declared or imported binding? Then occurrences are not globals.
  const decl = new RegExp(
    "(?:\\b(?:const|let|var|function|class)\\s+" + esc + "(?![\\w$])" +
      "|\\b" + esc + "\\s*=>" +
      "|\\bfunction\\s+[\\w$]*\\s*\\([^)]*\\b" + esc + "\\b" +
      "|\\bimport\\s+" + esc + "\\b" +
      "|\\bimport\\s*\\{[^}]*\\b" + esc + "\\b[^}]*\\})",
    "m"
  );
  if (decl.test(bare)) return 0;

  // 2. Blank import/export aliases ("x as process", "process as x").
  let text = bare.replace(new RegExp("(\\bas\\s+)" + esc + "\\b", "g"), "$1_").replace(new RegExp("\\b" + esc + "\\s+as\\b", "g"), "_ as");

  // 3. Blank method definitions: "  process(a, b) {" and "{ process(a) {".
  text = text
    .replace(new RegExp("(^|\\n)[ \\t]*(?:(?:async|static|get|set)\\s+)*" + esc + "\\s*\\([^()]*\\)\\s*\\{", "g"), "$1_")
    .replace(new RegExp("([{,]\\s*(?:async\\s+)?)" + esc + "\\s*\\([^()]*\\)\\s*\\{", "g"), "$1_");

  let count = 0;
  const re = new RegExp("(^|[^\\w$.])" + esc + "(?![\\w$])", "g");
  let m;
  while ((m = re.exec(text))) {
    count++;
    if (m[0].length === 1) re.lastIndex = m.index + 1; // allow overlapping matches
  }
  return count;
}