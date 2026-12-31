// src/alternatives.js - curated txiki.js-compatible alternatives for common
// INCOMPATIBLE npm packages, plus keyword/category fallback hints.

// Each entry: packages -> { alternatives: [names], why: string }
const MAP = [
  {
    packages: ["sharp", "canvas", "jimp", "gm", "node-canvas", "skia-canvas"],
    alternatives: ["@jsquash/webp", "@jsquash/png", "imagescript"],
    why: "no libvips/native C++ bindings — WASM image codecs or pure JS",
  },
  {
    packages: ["better-sqlite3", "sqlite3", "sql.js", "node-sqlite3"],
    alternatives: ["tjs:sqlite"],
    why: "built into txiki.js natively (tjs:sqlite)",
  },
  {
    packages: ["bcrypt", "bcryptjs", "argon2", "scrypt"],
    alternatives: ["crypto.subtle", "jose", "pure-JS hash libs"],
    why: "no native addons — WebCrypto subtle / pure JS",
  },
  {
    packages: ["express", "fastify", "koa", "restify", "hapi", "@hapi/hapi"],
    alternatives: ["hono", "itty-router"],
    why: "built on Web Request/Response (fetch-style handlers)",
  },
  {
    packages: ["ws"],
    alternatives: ["WebSocket"],
    why: "global WebSocket is built into txiki.js",
  },
  {
    packages: ["node-fetch", "got", "superagent", "request", "axios", "undici", "cross-fetch"],
    alternatives: ["fetch"],
    why: "global fetch is built into txiki.js",
  },
  {
    packages: ["dotenv", "dotenv-expand"],
    alternatives: ["tjs.env", "txpm env loading"],
    why: "tjs.env is built in; a tiny parser is enough",
  },
  {
    packages: ["chalk", "ora", "kleur", "ansi-colors"],
    alternatives: ["picocolors", "raw ANSI escape strings"],
    why: "zero deps, pure JS",
  },
  {
    packages: ["puppeteer", "puppeteer-core", "playwright", "playwright-core"],
    alternatives: ["native CDP over WebSocket"],
    why: "drive the browser via DevTools Protocol on WebSocket",
  },
  {
    packages: ["bcrypt-nodejs", "node-gyp-build"],
    alternatives: ["pure-JS or WASM alternatives"],
    why: "avoid native build tooling",
  },
];

const BY_NAME = new Map();
for (const item of MAP) {
  for (const p of item.packages) BY_NAME.set(p, item);
}

export function normalizePkgName(name) {
  return String(name || "").toLowerCase().replace(/^npm:/, "");
}

// getAlternatives(name, extras) -> { alternatives: [ { name, why } ], hints: [ string ] }
// `extras` may carry { reasons: [ "ships binding.gyp", ... ], hardImports: [...], spec }.
export function getAlternatives(name, extras = {}) {
  const key = normalizePkgName(name);
  const out = [];
  const seen = new Set();
  const add = (alt, why) => {
    if (seen.has(alt)) return;
    seen.add(alt);
    out.push({ name: alt, why });
  };

  const exact = BY_NAME.get(key);
  if (exact) {
    for (const a of exact.alternatives) add(a, exact.why);
  }

  // Keyword / category fallback hints.
  const reasons = (extras.reasons || []).join(" ").toLowerCase();
  const hints = [];
  if (/binding\.gyp|\.node\b|node-gyp|native|cmake|prebuild|dlopen|c\/c\+\+/i.test(reasons) || /native addon/i.test(reasons)) {
    hints.push("native build detected — look for a pure-JS or WASM alternative");
  }
  if (/\bnet\b|\btls\b|\bdgram\b/.test((extras.hardImports || []).join(" ").toLowerCase())) {
    hints.push("txiki.js has limited Node socket parity (net/tls/dgram) — prefer WebSocket/fetch or a tjs:* API");
  }
  // If the package name itself hints at a category but wasn't in the map, no fake match.
  return { alternatives: out, hints };
}

// formatAlternatives(result) -> string[] lines (empty when nothing to show)
export function formatAlternatives(result) {
  if (!result) return [];
  const lines = [];
  const alts = result.alternatives || [];
  const hints = result.hints || [];
  if (!alts.length && !hints.length) return lines;
  lines.push("  Alternatives:");
  for (const a of alts) lines.push(`    · ${a.name}${a.why ? " — " + a.why : ""}`);
  for (const h of hints) lines.push(`    · hint: ${h}`);
  return lines;
}
