(function () {
  "use strict";

  const DATA_URL = "data/packages.json";
  const SUMMARY_URL = "data/summary.json";
  const NPM_REGISTRY = "https://registry.npmjs.org";
  const NPM_SEARCH = "https://registry.npmjs.org/-/v1/search";
  const NPM_DOWNLOADS = "https://api.npmjs.org/downloads";
  const VERDICT_ORDER = { NATIVE: 0, NEEDS_SHIM: 1, INCOMPATIBLE: 2, ERROR: 3 };
  const DOC_ORDER = [
    "getting-started",
    "cli",
    "checker",
    "registries",
    "shims",
    "build",
    "interop",
    "caching",
  ];

  const state = {
    registry: [],
    summary: null,
    generated: null,
    filter: "ALL",
    query: "",
    liveCache: new Map(),
    pendingLive: new Set(),
    osDetected: null,
    doc: "getting-started",
    packageSeq: 0,
    versionsSeq: 0,
    downloadsSeq: 0,
    registryLive: { q: "", rows: [], loading: false, error: null, timer: null, seq: 0, ranFor: null },
  };

  const $ = (sel, root) => (root || document).querySelector(sel);
  const $$ = (sel, root) => Array.from((root || document).querySelectorAll(sel));

  /* ------------------------------------------- live check settings + cache */

  // The live check downloads and decompresses a tarball in the browser, so it
  // only ever runs when the user explicitly asks for it. Results are cached in
  // localStorage so a package is never scanned twice in the same browser.
  const LIVE_TIMEOUT_MS = 25000;
  const LIVE_RETRY_DELAY_MS = 700;
  const LS_PREFIX = "txpm:check:";

  function lsGet(key) {
    try {
      return window.localStorage.getItem(LS_PREFIX + key);
    } catch (e) {
      return null;
    }
  }
  function lsSet(key, value) {
    try {
      window.localStorage.setItem(LS_PREFIX + key, value);
    } catch (e) {
      // storage unavailable or full — the in-memory cache still applies
    }
  }
  function lsDel(key) {
    try {
      window.localStorage.removeItem(LS_PREFIX + key);
    } catch (e) {
      // ignore
    }
  }

  // Version-aware cache key: name@resolvedVersion when known, otherwise the
  // raw spec so a retried request can still hit the cache.
  function checkCacheKey(parsed, version) {
    const src = parsed.source === "esm" ? "esm" : parsed.source || "npm";
    const prefix = src === "jsr" ? "jsr:" : src === "esm" ? "esm:" : "";
    const name = parsed.source === "npm" ? parsed.name : parsed.name;
    const ver = version || (parsed.source === "npm" ? parsed.range : "latest") || "latest";
    return prefix + name + "@" + ver;
  }

  function readStoredCheck(key) {
    const raw = lsGet(key);
    if (!raw) return null;
    try {
      const obj = JSON.parse(raw);
      return obj && obj.pkg ? obj : null;
    } catch (e) {
      return null;
    }
  }

  function writeStoredCheck(key, pkg) {
    // Store only what the UI needs; keep the payload small.
    const slim = {
      name: pkg.name,
      version: pkg.version,
      source: pkg.source,
      verdict: pkg.verdict,
      nativeReasons: pkg.nativeReasons || [],
      hardImports: pkg.hardImports || {},
      shimImports: pkg.shimImports || {},
      globals: pkg.globals || {},
      cjs: !!pkg.cjs,
      esm: pkg.esm,
      scannedFiles: pkg.scannedFiles,
      alternatives: pkg.alternatives || [],
      hints: pkg.hints || [],
      description: pkg.description || "",
      spec: pkg.spec,
      checkedAt: Date.now(),
    };
    lsSet(key, JSON.stringify({ pkg: slim }));
  }

  function withTimeout(promise, ms, label) {
    let timer;
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error((label || "request") + " timed out after " + Math.round(ms / 1000) + "s")), ms);
    });
    return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
  }

  // One quick retry for transient failures (network blips, 5xx, timeouts).
  async function withRetryOnce(fn, ms, label) {
    try {
      return await withTimeout(fn(), ms, label);
    } catch (e) {
      const msg = e && e.message ? e.message : String(e);
      const permanent = /not found|404|invalid|unsupported|no version|does not look like/i.test(msg);
      if (permanent) throw e;
      await new Promise((r) => setTimeout(r, LIVE_RETRY_DELAY_MS));
      return await withTimeout(fn(), ms, label);
    }
  }

  function sleep(ms) {
    return new Promise((r) => setTimeout(r, ms));
  }

  function esc(value) {
    return String(value === undefined || value === null ? "" : value)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function verdictClass(v) {
    if (v === "NATIVE") return "verdict-native";
    if (v === "UNCHECKED") return "verdict-unchecked";
    if (v === "NEEDS_SHIM") return "verdict-shim";
    if (v === "INCOMPATIBLE") return "verdict-bad";
    if (v === "ERROR") return "verdict-error";
    return "verdict-unknown";
  }

  function verdictPill(v, large) {
    return (
      '<span class="verdict ' +
      verdictClass(v) +
      (large ? " verdict-lg" : "") +
      '">' +
      esc(v || "UNKNOWN") +
      "</span>"
    );
  }

  function toCountMap(value) {
    if (!value) return {};
    if (Array.isArray(value)) {
      const out = {};
      value.forEach((k) => {
        out[k] = (out[k] || 0) + 1;
      });
      return out;
    }
    if (typeof value === "object") {
      const out = {};
      Object.entries(value).forEach(([k, v]) => {
        const n = typeof v === "number" ? v : parseInt(v, 10);
        if (Number.isFinite(n) && n > 0) out[k] = n;
      });
      return out;
    }
    return {};
  }

  // The benchmark script embeds text with a non-UTF-8 locale on some hosts,
  // producing double-encoded sequences such as "â€”" for an em dash.
  const MOJIBAKE = [
    ["â€”", "—"],
    ["â€“", "–"],
    ["â€™", "’"],
    ["â€˜", "‘"],
    ["â€œ", "“"],
    ["â€\u009d", "”"],
    ["â€¦", "…"],
    ["â†’", "→"],
    ["âˆ’", "−"],
  ];
  function cleanText(value) {
    if (typeof value !== "string") return value;
    let out = value;
    for (const [bad, good] of MOJIBAKE) out = out.split(bad).join(good);
    return out;
  }

  // Normalize a raw registry/benchmark record into the shape the UI renders.
  function normalizePkg(raw) {
    if (!raw || !raw.name) return null;
    const p = Object.assign({}, raw);
    if (!p.verdict) p.verdict = "UNKNOWN";
    if (!p.source) p.source = "npm";
    if (!p.spec) {
      if (p.source === "jsr") p.spec = "jsr:" + p.name;
      else if (p.source === "esm.sh" || p.source === "esm") p.spec = "esm:" + p.name;
      else p.spec = p.name;
    }
    p.nativeReasons = (Array.isArray(raw.nativeReasons)
      ? raw.nativeReasons
      : Array.isArray(raw.reasons)
        ? raw.reasons
        : []
    ).map(cleanText);
    p.shimImports = toCountMap(raw.shimImports || raw.nodeBuiltins);
    p.hardImports = toCountMap(raw.hardImports || raw.hardBuiltins);
    p.globals = toCountMap(raw.globals || raw.nodeGlobals);
    p.scannedFiles =
      raw.scannedFiles !== undefined ? raw.scannedFiles : raw.filesScanned;
    p.alternatives = (Array.isArray(raw.alternatives) ? raw.alternatives : []).map((a) =>
      a ? Object.assign({}, a, { why: cleanText(a.why), name: cleanText(a.name) }) : a
    );
    p.hints = (Array.isArray(raw.hints) ? raw.hints : []).map(cleanText);
    if (p.verdict === "INCOMPATIBLE" && !p.alternatives.length) {
      const alt = knownAlternatives(p.name, p);
      if (alt.alternatives.length || alt.hints.length) {
        p.alternatives = alt.alternatives;
        p.hints = p.hints.concat(alt.hints);
      }
    }
    return p;
  }

  function sourceLabel(src) {
    if (src === "jsr") return "JSR";
    if (src === "esm.sh" || src === "esm") return "esm.sh";
    return "npm";
  }

  function sourceTag(src) {
    return '<span class="src-tag">' + esc(sourceLabel(src)) + "</span>";
  }

  function pkgLinks(p) {
    const name = p.name;
    const src = p.source || "npm";
    if (src === "jsr") {
      const path = String(name).replace(/^@/, "@");
      return (
        '<a href="https://jsr.io/' +
        esc(path) +
        '" target="_blank" rel="noopener noreferrer">jsr.io/' +
        esc(path) +
        " ↗</a>"
      );
    }
    if (src === "esm.sh" || src === "esm") {
      return (
        '<a href="https://esm.sh/' +
        esc(name) +
        '" target="_blank" rel="noopener noreferrer">esm.sh/' +
        esc(name) +
        " ↗</a>"
      );
    }
    return (
      '<a href="https://npmx.dev/package/' +
      esc(name) +
      '" target="_blank" rel="noopener noreferrer">npmx.dev ↗</a>' +
      '<a href="https://www.npmjs.com/package/' +
      esc(name) +
      '" target="_blank" rel="noopener noreferrer">npmjs.com ↗</a>'
    );
  }

  function specFor(p) {
    if (p.spec) return p.spec;
    if (p.source === "jsr") return "jsr:" + p.name;
    if (p.source === "esm.sh") return "esm:" + p.name;
    return p.name;
  }

  function toast(message) {
    const el = $("#toast");
    if (!el) return;
    el.textContent = message;
    el.classList.add("show");
    clearTimeout(toast._t);
    toast._t = setTimeout(() => el.classList.remove("show"), 1900);
  }

  /* ------------------------------------------------------------ copy */

  function legacyCopy(text) {
    try {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.setAttribute("readonly", "");
      ta.style.position = "fixed";
      ta.style.top = "0";
      ta.style.left = "0";
      ta.style.width = "1px";
      ta.style.height = "1px";
      ta.style.opacity = "0";
      ta.style.pointerEvents = "none";
      document.body.appendChild(ta);
      ta.focus({ preventScroll: true });
      ta.select();
      ta.setSelectionRange(0, text.length);
      const ok = document.execCommand("copy");
      document.body.removeChild(ta);
      return ok;
    } catch (e) {
      return false;
    }
  }

  // Must attempt the synchronous path first: execCommand("copy") only works while
  // the click's user activation is still live, so it has to run before any await.
  async function copyText(text) {
    if (legacyCopy(text)) return true;
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(text);
        return true;
      }
    } catch (e) {
      // no clipboard permission
    }
    return false;
  }

  document.addEventListener("click", async (ev) => {
    const btn = ev.target.closest("[data-copy]");
    if (!btn) return;
    const block = btn.closest(".code-block");
    const code = block ? $("pre", block) : null;
    if (!code) return;
    const text = code.textContent;
    const ok = await copyText(text);
    if (ok) {
      const original = btn.dataset.label || btn.textContent.trim();
      btn.dataset.label = original;
      btn.textContent = "Copied!";
      btn.classList.add("copied");
      toast("Copied to clipboard");
      clearTimeout(btn._t);
      btn._t = setTimeout(() => {
        btn.textContent = original;
        btn.classList.remove("copied");
      }, 1600);
    } else {
      toast("Copy failed — select the command manually");
    }
  });

  /* ---------------------------------------------------------- theme */

  function applyTheme(theme) {
    document.documentElement.setAttribute("data-theme", theme);
    const btn = $("#themeToggle");
    if (btn) {
      btn.setAttribute(
        "aria-label",
        theme === "dark" ? "Switch to light theme" : "Switch to dark theme"
      );
      btn.title = theme === "dark" ? "Switch to light theme" : "Switch to dark theme";
    }
    const meta = $('meta[name="theme-color"]');
    if (meta) meta.setAttribute("content", theme === "dark" ? "#0d0f12" : "#ffffff");
  }

  function initTheme() {
    const cur = document.documentElement.getAttribute("data-theme") || "dark";
    applyTheme(cur);
    const btn = $("#themeToggle");
    if (!btn) return;
    btn.addEventListener("click", () => {
      const next =
        document.documentElement.getAttribute("data-theme") === "dark" ? "light" : "dark";
      try {
        localStorage.setItem("txpm-theme", next);
      } catch (e) {}
      applyTheme(next);
    });
  }

  /* --------------------------------------------------------- OS tabs */

  function detectOS() {
    const uaData = navigator.userAgentData;
    const platform = (uaData && uaData.platform) || navigator.platform || "";
    const ua = navigator.userAgent || "";
    const probe = (platform + " " + ua).toLowerCase();
    if (probe.includes("win")) return { os: "windows", label: "Windows" };
    if (probe.includes("mac") || probe.includes("iphone") || probe.includes("ipad") || probe.includes("ipod"))
      return { os: "macos", label: "macOS" };
    if (probe.includes("linux") || probe.includes("android") || probe.includes("x11"))
      return { os: "linux", label: "Linux" };
    return null;
  }

  function selectOsTab(os, focus) {
    const tabs = $$("[data-os-tab]");
    tabs.forEach((tab) => {
      const active = tab.dataset.osTab === os;
      tab.setAttribute("aria-selected", active ? "true" : "false");
      tab.tabIndex = active ? 0 : -1;
      const panel = $("#panel-" + tab.dataset.osTab);
      if (panel) panel.classList.toggle("active", active);
      if (active && focus) tab.focus();
    });
  }

  function initOsTabs() {
    const tabs = $$("[data-os-tab]");
    tabs.forEach((tab, i) => {
      tab.addEventListener("click", () => selectOsTab(tab.dataset.osTab));
      tab.addEventListener("keydown", (ev) => {
        if (ev.key !== "ArrowRight" && ev.key !== "ArrowLeft") return;
        ev.preventDefault();
        const dir = ev.key === "ArrowRight" ? 1 : -1;
        const next = tabs[(i + dir + tabs.length) % tabs.length];
        selectOsTab(next.dataset.osTab, true);
      });
    });
    const detected = detectOS();
    if (detected) {
      state.osDetected = detected.os;
      selectOsTab(detected.os);
      const tag = $("#detectedTag");
      if (tag) {
        tag.textContent = "Detected: " + detected.label;
        tag.hidden = false;
      }
    }
  }

  /* --------------------------------------------------- alternatives */

  const ALT_MAP = [
    { pkgs: ["sharp", "canvas", "jimp", "gm", "node-canvas", "skia-canvas"], alts: ["@jsquash/webp", "@jsquash/png", "imagescript"], why: "no libvips/native C++ bindings — WASM image codecs or pure JS" },
    { pkgs: ["better-sqlite3", "sqlite3", "sql.js", "node-sqlite3"], alts: ["tjs:sqlite"], why: "built into txiki.js natively (tjs:sqlite)" },
    { pkgs: ["bcrypt", "bcryptjs", "argon2", "scrypt"], alts: ["crypto.subtle", "jose", "pure-JS hash libs"], why: "no native addons — WebCrypto subtle / pure JS" },
    { pkgs: ["express", "fastify", "koa", "restify", "hapi", "@hapi/hapi"], alts: ["hono", "itty-router"], why: "built on Web Request/Response (fetch-style handlers)" },
    { pkgs: ["ws"], alts: ["WebSocket"], why: "global WebSocket is built into txiki.js" },
    { pkgs: ["node-fetch", "got", "superagent", "request", "axios", "undici", "cross-fetch"], alts: ["fetch"], why: "global fetch is built into txiki.js" },
    { pkgs: ["dotenv", "dotenv-expand"], alts: ["tjs.env", "txpm env loading"], why: "tjs.env is built in; a tiny parser is enough" },
    { pkgs: ["chalk", "ora", "kleur", "ansi-colors"], alts: ["picocolors", "raw ANSI escape strings"], why: "zero deps, pure JS" },
    { pkgs: ["puppeteer", "puppeteer-core", "playwright", "playwright-core"], alts: ["native CDP over WebSocket"], why: "drive the browser via DevTools Protocol on WebSocket" },
    { pkgs: ["bcrypt-nodejs", "node-gyp-build"], alts: ["pure-JS or WASM alternatives"], why: "avoid native build tooling" },
  ];
  const ALT_BY_NAME = new Map();
  ALT_MAP.forEach((item) => item.pkgs.forEach((k) => ALT_BY_NAME.set(k, item)));

  function knownAlternatives(name, pkg) {
    const key = String(name || "").toLowerCase().replace(/^npm:/, "");
    const out = [];
    const hints = [];
    const hit = ALT_BY_NAME.get(key);
    if (hit) hit.alts.forEach((a) => out.push({ name: a, why: hit.why }));
    const reasons = (pkg && pkg.nativeReasons ? pkg.nativeReasons : []).join(" ").toLowerCase();
    if (/binding\.gyp|\.node\b|node-gyp|native|cmake|prebuild|dlopen|c\/c\+\+/i.test(reasons)) {
      hints.push("native build detected — look for a pure-JS or WASM alternative");
    }
    const hard = Object.keys((pkg && pkg.hardImports) || {});
    if (hard.some((k) => ["net", "tls", "dgram"].includes(k))) {
      hints.push("txiki.js has limited Node socket parity (net/tls/dgram) — prefer WebSocket/fetch or a tjs:* API");
    }
    return { alternatives: out, hints };
  }

  /* ---------------------------------------------------- live checking */

  const SHIMMABLE = new Set(
    "assert buffer child_process console constants crypto dgram dns events fs http http2 https net os path process querystring readline stream string_decoder sys timers tls url util zlib".split(
      " "
    )
  );
  const HARD = new Set(
    "async_hooks cluster diagnostics_channel domain inspector module perf_hooks punycode repl sea sqlite test trace_events tty v8 vm wasi worker_threads".split(
      " "
    )
  );
  const GLOBALS = ["process", "Buffer", "__dirname", "__filename", "require", "module", "exports", "global", "setImmediate"];
  const NATIVE_TOOLS = new Set(["node-gyp", "node-pre-gyp", "@mapbox/node-pre-gyp", "cmake-js", "prebuild-install"]);
  const PLATFORM_RE = /(?:^|[-_/])(win32|linux|linuxmusl|darwin|freebsd|android)[-_](x64|arm64|ia32|arm|ppc64|s390x|riscv64|wasm32)(?:$|[-_/])/i;
  const NATIVE_SCRIPT = /node-gyp|node-pre-gyp|cmake-js|prebuild-install|prebuildify|\brebuild\b/i;

  const REGEX_PRECEDERS = new Set(
    " ( , = : [ ! & | ? { } ; + - * % ^ ~ < > return typeof instanceof in of new delete void throw case do else yield await".split(" ")
  );

  function lexJs(src) {
    const n = src.length;
    const keep = [];
    const bare = [];
    let i = 0;
    let lastTok = "";
    const stack = [];
    const both = (s) => {
      keep.push(s);
      bare.push(s);
    };
    const keepOnly = (s) => {
      keep.push(s);
      bare.push(s.replace(/[^\n]/g, " "));
    };
    const inTemplate = () => stack.length > 0 && stack[stack.length - 1].kind === "template";
    while (i < n) {
      const c = src[i];
      if (inTemplate()) {
        if (c === "\\") {
          keepOnly(src.substr(i, 2));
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
        keepOnly(c);
        i++;
        continue;
      }
      if (c === "/" && src[i + 1] === "/") {
        let j = i + 2;
        while (j < n && src[j] !== "\n") j++;
        keepOnly(src.slice(i, j));
        i = j;
        continue;
      }
      if (c === "/" && src[i + 1] === "*") {
        let j = src.indexOf("*/", i + 2);
        j = j === -1 ? n : j + 2;
        keepOnly(src.slice(i, j));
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
        keepOnly(src.slice(i, j));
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
          } else if (d === "[") inClass = true;
          else if (d === "/") {
            j++;
            break;
          }
          j++;
        }
        while (j < n && /[A-Za-z0-9_$]/.test(src[j])) j++;
        keepOnly(src.slice(i, j));
        lastTok = ")";
        i = j;
        continue;
      }
      const cc = src.charCodeAt(i);
      if ((cc >= 65 && cc <= 90) || (cc >= 97 && cc <= 122) || cc === 95 || cc === 36) {
        let j = i + 1;
        while (j < n) {
          const cj = src.charCodeAt(j);
          if ((cj >= 65 && cj <= 90) || (cj >= 97 && cj <= 122) || (cj >= 48 && cj <= 57) || cj === 95 || cj === 36) j++;
          else break;
        }
        const word = src.slice(i, j);
        both(word);
        lastTok = word;
        i = j;
        continue;
      }
      if (cc >= 48 && cc <= 57) {
        let j = i + 1;
        while (j < n && /[A-Za-z0-9_$.]/.test(src[j])) j++;
        both(src.slice(i, j));
        lastTok = ")";
        i = j;
        continue;
      }
      if (c === "{") {
        const top = stack[stack.length - 1];
        if (top && top.kind === "expr") top.depth++;
        both(c);
        lastTok = "{";
        i++;
        continue;
      }
      if (c === "}") {
        const top = stack[stack.length - 1];
        if (top && top.kind === "expr" && top.depth === 0) {
          keep.push("}");
          bare.push(" ");
          stack.pop();
          stack.push({ kind: "template" });
          lastTok = ")";
          i++;
          continue;
        }
        if (top && top.kind === "expr") top.depth--;
        both(c);
        lastTok = "}";
        i++;
        continue;
      }
      if (c === " " || c === "\t" || c === "\r" || c === "\n") {
        both(c);
        i++;
        continue;
      }
      const two = src.substr(i, 2);
      if (two === "=>" || two === "++" || two === "--") {
        both(two);
        lastTok = two === "=>" ? "=>" : ")";
        i += 2;
        continue;
      }
      both(c);
      lastTok = c === ")" || c === "]" ? ")" : c;
      i++;
    }
    return { keep: keep.join(""), bare: bare.join("") };
  }

  function extractImports(keep) {
    const out = [];
    const seen = new Set();
    const add = (spec, kind) => {
      const key = kind + ":" + spec;
      if (seen.has(key)) return;
      seen.add(key);
      out.push({ spec, kind });
    };
    let m;
    const reFrom = /\b(?:import|export)\s+(?:type\s+)?(?:[\w$*{}\s,]+?\s+from\s+)(["'])([^"'\n]+)\1/g;
    while ((m = reFrom.exec(keep))) add(m[2], "static");
    const reSide = /\bimport\s+(["'])([^"'\n]+)\1/g;
    while ((m = reSide.exec(keep))) {
      const before = keep.slice(Math.max(0, m.index - 6), m.index);
      if (/\b(?:from|as)\s*$/.test(before)) continue;
      add(m[2], "static");
    }
    const reDyn = /\bimport\s*\(\s*(["'])([^"'\n]+)\1\s*\)/g;
    while ((m = reDyn.exec(keep))) add(m[2], "dynamic");
    const reReq = /\brequire\s*\(\s*(["'])([^"'\n]+)\1\s*\)/g;
    while ((m = reReq.exec(keep))) {
      const before = keep[m.index - 1] || "";
      if (before === "." || before === "$" || /[\w$]/.test(before)) continue;
      const word = keep.slice(Math.max(0, m.index - 8), m.index);
      if (/function\s*$/.test(word)) continue;
      add(m[2], "require");
    }
    return out;
  }

  function countIdentifier(bare, name) {
    const escName = name.replace(/\$/g, "\\$");
    const decl = new RegExp(
      "(?:\\b(?:const|let|var|function|class)\\s+" +
        escName +
        "(?![\\w$])|\\b" +
        escName +
        "\\s*=>|\\bimport\\s+" +
        escName +
        "\\b|\\bimport\\s*\\{[^}]*\\b" +
        escName +
        "\\b[^}]*\\})",
      "m"
    );
    if (decl.test(bare)) return 0;
    let text = bare
      .replace(new RegExp("(\\bas\\s+)" + escName + "\\b", "g"), "$1_")
      .replace(new RegExp("\\b" + escName + "\\s+as\\b", "g"), "_ as")
      .replace(new RegExp("(?::\\s*)" + escName + "\\b", "g"), ": _");
    let count = 0;
    const re = new RegExp("(^|[^\\w$.])" + escName + "(?![\\w$])", "g");
    let match;
    while ((match = re.exec(text))) {
      count++;
      if (match[0].length === 1) re.lastIndex = match.index + 1;
    }
    return count;
  }

  function stripText(src) {
    // fallback string/comment stripper for source scans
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

  function parseTar(bytes) {
    const dec = new TextDecoder();
    const entries = [];
    const block = 512;
    let offset = 0;
    let pendingName = null;
    let pendingPax = null;
    const readStr = (buf, off, len) => {
      let end = off;
      const max = Math.min(off + len, buf.length);
      while (end < max && buf[end] !== 0) end++;
      return dec.decode(buf.subarray(off, end));
    };
    while (offset + block <= bytes.length) {
      const header = bytes.subarray(offset, offset + block);
      offset += block;
      let zero = true;
      for (let i = 0; i < block; i++)
        if (header[i] !== 0) {
          zero = false;
          break;
        }
      if (zero) break;
      let sum = 0;
      for (let i = 0; i < block; i++) sum += i >= 148 && i < 156 ? 32 : header[i];
      const expected = parseInt(readStr(header, 148, 8).trim() || "0", 8);
      if (sum !== expected) break;
      const type = String.fromCharCode(header[156] || 0x30);
      const size = parseInt(readStr(header, 124, 12).trim() || "0", 8);
      const data = bytes.subarray(offset, Math.min(offset + size, bytes.length));
      offset += Math.ceil(size / block) * block;
      if (type === "L") {
        pendingName = dec.decode(data).replace(/\0+$/, "");
        continue;
      }
      if (type === "x") {
        const text = dec.decode(data);
        let pos = 0;
        const map = {};
        while (pos < text.length) {
          const sp = text.indexOf(" ", pos);
          if (sp === -1) break;
          const len = parseInt(text.slice(pos, sp), 10);
          if (!len) break;
          const rec = text.slice(sp + 1, pos + len - 1);
          const eq = rec.indexOf("=");
          if (eq !== -1) map[rec.slice(0, eq)] = rec.slice(eq + 1);
          pos += len;
        }
        pendingPax = map;
        continue;
      }
      if (type === "g") continue;
      let name = readStr(header, 0, 100);
      const prefix = readStr(header, 345, 155);
      if (prefix && header[257] === 0x75) name = prefix + "/" + name;
      if (pendingPax && pendingPax.path) name = pendingPax.path;
      if (pendingName) name = pendingName;
      pendingName = null;
      pendingPax = null;
      if (type !== "0" && type !== "\0" && type !== "7") continue;
      entries.push({ name: name.replace(/^\.\//, ""), data });
    }
    return entries;
  }

  // Debug helper used by the docs test harness: summarizes the first tar headers.
  function debugTar(bytes) {
    const dec = new TextDecoder();
    const out = [];
    let offset = 0;
    while (offset + 512 <= bytes.length && out.length < 12) {
      const h = bytes.subarray(offset, offset + 512);
      let zero = true;
      for (let i = 0; i < 512; i++) {
        if (h[i] !== 0) {
          zero = false;
          break;
        }
      }
      if (zero) break;
      const size = parseInt(dec.decode(h.subarray(124, 136)).replace(/\0/g, "").trim() || "0", 8);
      let end = 0;
      while (end < 100 && h[end] !== 0) end++;
      out.push({
        name: dec.decode(h.subarray(0, end)),
        type: String.fromCharCode(h[156]),
        size,
      });
      offset += 512 + Math.ceil(size / 512) * 512;
    }
    return out;
  }

  async function gunzip(bytes) {
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  }

  function entryCandidates(pkg) {
    const esm = [];
    const cjs = [];
    const norm = (p) => (typeof p === "string" ? p.replace(/^\.\//, "").replace(/^\/+/, "") : null);
    const walk = (node, target) => {
      if (!node) return;
      if (typeof node === "string") {
        target.push(node);
        return;
      }
      if (Array.isArray(node)) {
        node.forEach((x) => walk(x, target));
        return;
      }
      if (typeof node === "object") {
        for (const [k, v] of Object.entries(node)) {
          if (k === "types") continue;
          if (k === "require") walk(v, cjs);
          else walk(v, esm);
        }
      }
    };
    if (pkg.exports) {
      let exp = pkg.exports;
      if (typeof exp === "object" && !Array.isArray(exp) && Object.keys(exp).some((k) => k.startsWith("."))) exp = exp["."] || null;
      walk(exp, esm);
    }
    if (typeof pkg.module === "string") esm.push(pkg.module);
    if (typeof pkg.main === "string") cjs.push(pkg.main);
    return { esm: esm.map(norm).filter(Boolean), cjs: cjs.map(norm).filter(Boolean) };
  }

  function resolveRel(fromRel, spec) {
    const parts = fromRel.split("/");
    parts.pop();
    for (const seg of spec.split("/")) {
      if (!seg || seg === ".") continue;
      if (seg === "..") parts.pop();
      else parts.push(seg);
    }
    return parts.join("/");
  }

  function analyzePackage(map, pkg, name, version, source, meta) {
    // map: Map<relPath, string> (text files only, plus presence via has())
    const has = (rel) => map.has(rel);
    const pick = (rel, exts) => {
      for (const cand of [rel, ...exts.map((e) => rel + e), ...exts.map((e) => rel + "/index" + e)]) {
        if (has(cand)) return cand;
      }
      return null;
    };
    const { esm: esmTargets, cjs: cjsTargets } = entryCandidates(pkg);
    const candidates = esmTargets.length ? esmTargets : cjsTargets;
    let files = [];
    for (const t of candidates) {
      const found = pick(t, [".js", ".mjs", ".cjs"]);
      if (found && !files.includes(found)) files.push(found);
    }
    if (!files.length) {
      for (const f of ["index.js", "index.mjs", "index.cjs"]) if (has(f)) files.push(f);
    }
    const shimImports = {};
    const hardImports = {};
    const globals = {};
    const scanned = new Set();
    const queue = [...files];
    let cjs = false;
    const nativeReasons = [];
    const nativeFile = meta && meta.nativeFileName;
    if (nativeFile && has(nativeFile)) nativeReasons.push("ships " + nativeFile);

    while (queue.length && scanned.size < 400) {
      const rel = queue.shift();
      if (scanned.has(rel) || !has(rel)) continue;
      scanned.add(rel);
      if (!/\.(js|mjs|cjs)$/i.test(rel)) continue;
      const src = map.get(rel) || "";
      if (src.length > 1500000) continue;
      const { keep, bare } = lexJs(src);
      for (const imp of extractImports(keep)) {
        const spec = imp.spec;
        let builtin = null;
        if (spec.startsWith("node:")) builtin = spec.slice(5);
        else if (SHIMMABLE.has(spec) || HARD.has(spec)) builtin = spec;
        if (builtin) {
          if (HARD.has(builtin)) hardImports[builtin] = (hardImports[builtin] || 0) + 1;
          else shimImports[builtin] = (shimImports[builtin] || 0) + 1;
        } else if (spec.startsWith(".")) {
          const clean = spec.split(/[?#]/)[0];
          const target = pick(resolveRel(rel, clean), [".js", ".mjs", ".cjs"]);
          if (target && !scanned.has(target)) queue.push(target);
        }
        if (imp.kind === "require") cjs = true;
      }
      if (/\bmodule\.exports\b|\bexports\.[\w$]+\s*=/.test(bare)) cjs = true;
      if (/\bprocess\.dlopen\b/.test(bare)) nativeReasons.push(rel + " uses process.dlopen");
      if (/\brequire\s*\(\s*["'`][^"'`]*\.node/.test(keep)) nativeReasons.push(rel + " loads a .node binary");
      for (const g of GLOBALS) {
        const n = countIdentifier(bare, g);
        if (n) globals[g] = (globals[g] || 0) + n;
      }
    }

    if (pkg.gypfile === true) nativeReasons.push("gypfile: true in package.json");
    const allDeps = Object.assign({}, pkg.dependencies || {}, pkg.devDependencies || {}, pkg.optionalDependencies || {});
    for (const dep of Object.keys(allDeps)) {
      if (NATIVE_TOOLS.has(dep)) nativeReasons.push("depends on " + dep);
    }
    for (const hook of ["preinstall", "install", "postinstall"]) {
      const cmd = pkg.scripts && pkg.scripts[hook];
      if (typeof cmd === "string" && NATIVE_SCRIPT.test(cmd)) nativeReasons.push(hook + " script: " + cmd);
    }
    if (pkg.binary && typeof pkg.binary === "object") nativeReasons.push("binary field (node-pre-gyp artifact)");
    for (const dep of Object.keys(pkg.optionalDependencies || {})) {
      if (PLATFORM_RE.test(dep)) {
        nativeReasons.push("platform-specific native binary package " + dep);
        break;
      }
    }

    const esmSupported = pkg.type === "module" || esmTargets.some((t) => t.endsWith(".mjs")) || typeof pkg.module === "string";
    let verdict = "NATIVE";
    if (nativeReasons.length || Object.keys(hardImports).length) verdict = "INCOMPATIBLE";
    else if (Object.keys(shimImports).length || Object.keys(globals).length || cjs || !esmSupported) verdict = "NEEDS_SHIM";

    return {
      name: pkg.name || name,
      spec: name,
      version,
      source: source || "npm",
      verdict,
      nativeReasons: Array.from(new Set(nativeReasons)),
      hardImports,
      shimImports,
      globals,
      cjs,
      esm: esmSupported,
      scannedFiles: scanned.size,
      alternatives: [],
      hints: verdict === "INCOMPATIBLE" ? ["native build detected — look for a pure-JS or WASM alternative"] : [],
    };
  }

  function applyAlternatives(p) {
    if (p.verdict !== "INCOMPATIBLE") return p;
    const alt = knownAlternatives(p.name, p);
    if (alt.alternatives.length) p.alternatives = alt.alternatives;
    alt.hints.forEach((h) => {
      if (!p.hints.includes(h)) p.hints = (p.hints || []).concat(h);
    });
    return p;
  }

  // ---- minimal semver range matching ----
  function parseSemver(v) {
    const m = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(String(v).trim());
    if (!m) return null;
    return { major: +m[1], minor: +m[2], patch: +m[3], pre: m[4] ? m[4].split(".") : [] };
  }
  function cmpSemver(a, b) {
    const x = typeof a === "string" ? parseSemver(a) : a;
    const y = typeof b === "string" ? parseSemver(b) : b;
    if (!x || !y) return 0;
    for (const k of ["major", "minor", "patch"]) if (x[k] !== y[k]) return x[k] < y[k] ? -1 : 1;
    if (!x.pre.length && !y.pre.length) return 0;
    if (!x.pre.length) return 1;
    if (!y.pre.length) return -1;
    for (let i = 0; i < Math.max(x.pre.length, y.pre.length); i++) {
      const p = x.pre[i];
      const q = y.pre[i];
      if (p === undefined) return -1;
      if (q === undefined) return 1;
      const pn = /^\d+$/.test(p);
      const qn = /^\d+$/.test(q);
      if (pn && qn) {
        if (+p !== +q) return +p < +q ? -1 : 1;
      } else if (pn !== qn) return pn ? -1 : 1;
      else if (p !== q) return p < q ? -1 : 1;
    }
    return 0;
  }
  function comparator(part) {
    part = String(part).trim();
    if (part === "" || part === "*" || part === "x" || part === "X" || part === "latest") return () => true;
    const m = /^(\^|~>?|>=|<=|>|<|=)?\s*v?(\d+|x|X|\*)(?:\.(\d+|x|X|\*))?(?:\.(\d+|x|X|\*))?(?:-([0-9A-Za-z.-]+))?$/.exec(part);
    if (!m) return null;
    const op = m[1] || "=";
    const num = (s) => (s === undefined || s === "x" || s === "X" || s === "*" ? null : +s);
    const M = num(m[2]);
    const mi = num(m[3]);
    const pa = num(m[4]);
    if (M === null) return () => true;
    const base = { major: M, minor: mi === null ? 0 : mi, patch: pa === null ? 0 : pa, pre: m[5] ? m[5].split(".") : [] };
    const cmp = (v) => cmpSemver(v, base);
    if (op === "^") {
      let upper;
      if (M > 0 || mi === null) upper = { major: M + 1, minor: 0, patch: 0, pre: [] };
      else if (mi > 0 || pa === null) upper = { major: 0, minor: mi + 1, patch: 0, pre: [] };
      else upper = { major: 0, minor: 0, patch: pa + 1, pre: [] };
      return (v) => cmp(v) >= 0 && cmpSemver(v, upper) < 0;
    }
    if (op === "~" || op === "~>") {
      const upper = mi === null ? { major: M + 1, minor: 0, patch: 0, pre: [] } : { major: M, minor: mi + 1, patch: 0, pre: [] };
      return (v) => cmp(v) >= 0 && cmpSemver(v, upper) < 0;
    }
    if (op === "=") {
      if (mi === null) return (v) => v.major === M;
      if (pa === null) return (v) => v.major === M && v.minor === mi;
      return (v) => cmpSemver(v, base) === 0;
    }
    if (op === ">") return (v) => cmpSemver(v, base) > 0;
    if (op === ">=") return (v) => cmpSemver(v, base) >= 0;
    if (op === "<") return (v) => cmpSemver(v, base) < 0;
    if (op === "<=") return (v) => cmpSemver(v, base) <= 0;
    return null;
  }
  function makeRangeMatcher(range) {
    const text = String(range === null || range === undefined ? "" : range).trim();
    if (!text || text === "*" || text === "latest") return () => true;
    const sets = [];
    for (const part of text.split("||")) {
      const hyphen = /^\s*(\S+)\s+-\s+(\S+)\s*$/.exec(part);
      if (hyphen) {
        const lo = comparator(">=" + hyphen[1]);
        const hi = comparator("<=" + hyphen[2]);
        if (lo && hi) sets.push((v) => lo(v) && hi(v));
        continue;
      }
      const tokens = part.trim().replace(/(>=|<=|>|<|=|\^|~>?)\s+/g, "$1").split(/\s+/).filter(Boolean);
      const fns = tokens.map(comparator);
      if (fns.some((f) => !f)) continue;
      if (fns.length) sets.push((v) => fns.every((f) => f(v)));
    }
    if (!sets.length) return null;
    return (version) => {
      const v = parseSemver(version);
      if (!v) return false;
      if (v.pre.length && !/-[0-9A-Za-z]/.test(text)) return false;
      return sets.some((f) => f(v));
    };
  }

  function parseSpecString(raw) {
    let s = String(raw || "").trim();
    let source = "npm";
    if (s.startsWith("jsr:")) {
      source = "jsr";
      s = s.slice(4);
    } else if (s.startsWith("esm:")) {
      source = "esm";
      s = s.slice(4);
    } else if (/^https?:\/\/esm\.sh\//i.test(s)) {
      source = "esm";
      s = s.replace(/^https?:\/\/esm\.sh\//i, "");
    } else if (s.startsWith("npm:")) {
      s = s.slice(4);
    }
    s = s.replace(/^\/+/, "");
    let name = s;
    let range = null;
    if (source === "jsr") {
      const m = /^(@[a-z0-9._-]+\/[a-z0-9._-]+)(?:@(.+))?$/i.exec(s);
      if (!m) return null;
      return { source, name: m[1], range: m[2] || "latest", spec: "jsr:" + m[1] };
    }
    const at = s.startsWith("@") ? s.indexOf("@", 1) : s.indexOf("@");
    if (at > 0) {
      name = s.slice(0, at);
      range = s.slice(at + 1) || null;
    }
    const valid = /^(@[a-z0-9._~-]+\/)?[a-z0-9._~-]+$/i.test(name);
    if (!valid) return null;
    const prefix = source === "esm" ? "esm:" : "";
    return { source, name, range, spec: prefix + name + (range ? "@" + range : "") };
  }

  function liveKey(spec) {
    const p = parseSpecString(spec);
    if (!p) return spec;
    return p.source + ":" + p.name + "@" + (p.range || "latest");
  }

  async function fetchJson(url, headers, timeoutMs) {
    const res = await withTimeout(
      fetch(url, { headers: Object.assign({ accept: "application/json" }, headers || {}) }),
      timeoutMs || LIVE_TIMEOUT_MS,
      "registry request"
    );
    if (res.status === 404) throw new Error("Package not found on the registry");
    if (!res.ok) throw new Error("Registry responded with HTTP " + res.status);
    return await res.json();
  }

  async function resolveNpmVersion(name, range) {
    const r = (range || "latest").trim();
    if (/^v?\d+\.\d+\.\d+(?:[-+].*)?$/.test(r)) return r.replace(/^v/, "");
    // "latest" resolves from the tiny single-version manifest, not the packument.
    if (!r || r === "latest") {
      try {
        const latest = await fetchJson(NPM_REGISTRY + "/" + name + "/latest");
        if (latest && latest.version) return latest.version;
      } catch (e) {
        // fall through to the packument
      }
    }
    const pack = await fetchJson(
      "https://registry.npmjs.org/" + name.replace("/", "%2f"),
      { accept: "application/vnd.npm.install-v1+json; q=1.0, application/json; q=0.8" }
    );
    const tags = pack["dist-tags"] || {};
    if (!r || r === "latest") {
      if (tags.latest) return tags.latest;
    } else if (tags[r]) return tags[r];
    const versions = Object.keys(pack.versions || {});
    const matcher = makeRangeMatcher(r || "latest");
    if (!matcher) throw new Error("Unsupported version range: " + r);
    const candidates = versions.filter((v) => matcher(v)).sort((a, b) => cmpSemver(b, a));
    if (!candidates.length) throw new Error("No version of " + name + " satisfies " + r);
    return candidates.find((v) => parseSemver(v) && !parseSemver(v).pre.length) || candidates[0];
  }

  async function scanNpmTarball(tarballUrl, name, version, source) {
    const res = await withTimeout(fetch(tarballUrl), LIVE_TIMEOUT_MS, "tarball download");
    if (!res.ok) throw new Error("Failed to download tarball (HTTP " + res.status + ")");
    const bytes = new Uint8Array(await withTimeout(res.arrayBuffer(), LIVE_TIMEOUT_MS, "tarball read"));
    const decompressed = await gunzip(bytes);
    const entries = parseTar(decompressed);
    const files = new Map();
    let pkgText = null;
    let nativeFileName = null;
    const dec = new TextDecoder();
    for (const e of entries) {
      let rel = e.name.replace(/^\.?\//, "");
      if (rel.startsWith("package/")) rel = rel.slice(7);
      rel = rel.replace(/^\/+/, "");
      if (!rel || rel.endsWith("/")) continue;
      if (/(^|\/)binding\.gyp$/.test(rel) && !nativeFileName) nativeFileName = "binding.gyp";
      if (/(^|\/)package\.json$/.test(rel) && rel === "package.json") {
        pkgText = dec.decode(e.data);
      }
      if (/\.(js|mjs|cjs|json)$/i.test(rel) && e.data.length < 1500000) {
        files.set(rel, dec.decode(e.data));
      }
      if (/\.(cc|cpp|cxx)$/i.test(rel)) {
        files.set(rel, "");
        if (!nativeFileName) nativeFileName = "(native-sources)";
      }
    }
    if (!pkgText) throw new Error("package.json missing from tarball");
    const pkg = JSON.parse(pkgText);
    // Build presence-aware map; scanner checks has() for .js/.mjs/.cjs and reads text.
    const textMap = files;
    const analysis = analyzePackage(
      {
        has: (rel) => textMap.has(rel) || rel === "binding.gyp" || /\.(cc|cpp|cxx)$/i.test(rel),
        get: (rel) => textMap.get(rel) || "",
      },
      pkg,
      name,
      version,
      source,
      { nativeFileName: nativeFileName === "(native-sources)" ? null : nativeFileName }
    );
    const hasNativeSource = entries.some((e) => /\.(cc|cpp|cxx)$/i.test(e.name));
    if (hasNativeSource && !analysis.nativeReasons.some((r) => /C\/C\+\+/.test(r))) {
      analysis.nativeReasons.unshift("ships native C/C++ sources");
      analysis.verdict = "INCOMPATIBLE";
      analysis.hints = ["native build detected — look for a pure-JS or WASM alternative"];
    }
    return applyAlternatives(analysis);
  }

  async function liveCheckNpm(parsed) {
    const version = await resolveNpmVersion(parsed.name, parsed.range);
    const meta = await fetchJson("https://registry.npmjs.org/" + parsed.name + "/" + encodeURIComponent(version));
    const tb = meta.dist && meta.dist.tarball;
    if (!tb) throw new Error("No tarball URL for " + parsed.name + "@" + version);
    const analysis = await scanNpmTarball(tb, parsed.name, version, "npm");
    if (meta.description) analysis.description = meta.description;
    if (meta.license) analysis.license = typeof meta.license === "string" ? meta.license : meta.license.type || "";
    if (meta.repository && meta.repository.url) analysis.repository = meta.repository.url;
    if (meta.homepage) analysis.homepage = meta.homepage;
    if (meta.dist) {
      analysis.tarballSize = meta.dist.unpackedSize || null;
      analysis.fileCount = meta.dist.fileCount || null;
    }
    if (parsed.range && parsed.range !== "latest" && parsed.range !== version) analysis.spec = parsed.name + "@" + parsed.range;
    else analysis.spec = parsed.name;
    return analysis;
  }

  async function liveCheckJsr(parsed) {
    const pkg = parsed.name;
    const meta = await fetchJson("https://jsr.io/" + pkg + "/meta.json");
    const range = parsed.range || "latest";
    let version;
    if (range === "latest") version = meta.latest;
    else if (/^\d+\.\d+\.\d+/.test(range)) version = range;
    else {
      const matcher = makeRangeMatcher(range);
      const versions = Object.keys(meta.versions || {});
      const matches = matcher ? versions.filter((v) => matcher(v)) : versions.filter((v) => v === range);
      if (!matches.length) throw new Error("No version of jsr:" + pkg + " satisfies " + range);
      matches.sort((a, b) => cmpSemver(b, a));
      version = matches[0];
    }
    if (!version) throw new Error("No versions found for jsr:" + pkg);
    const [scope, short] = pkg.slice(1).split("/");
    const npmName = "@jsr/" + scope + "__" + short;
    const doc = await fetchJson("https://npm.jsr.io/" + npmName.replace("/", "%2f"));
    const ver = doc.versions && doc.versions[version];
    if (!ver || !ver.dist || !ver.dist.tarball) throw new Error("JSR tarball unavailable for " + pkg + "@" + version);
    const analysis = await scanNpmTarball(ver.dist.tarball, pkg, version, "jsr");
    analysis.name = pkg;
    analysis.description = "JSR package " + pkg + ", published as an ESM tarball on npm.jsr.io.";
    if (range !== "latest" && range !== version) analysis.spec = "jsr:" + pkg + "@" + range;
    else analysis.spec = "jsr:" + pkg;
    analysis.source = "jsr";
    return analysis;
  }

  async function liveCheckEsm(parsed) {
    const target = parsed.name + (parsed.range && parsed.range !== "latest" ? "@" + parsed.range : "");
    const url = "https://esm.sh/" + target;
    const res = await fetch(url, { headers: { accept: "application/javascript" } });
    if (!res.ok) throw new Error("esm.sh responded with HTTP " + res.status);
    const finalUrl = res.url || url;
    const text = await res.text();
    let version = parsed.range && /^\d+\.\d+\.\d+/.test(parsed.range) ? parsed.range : null;
    const mv = /@(\d+\.\d+\.\d+(?:[-+][\w.-]+)?)/.exec(finalUrl.replace(/^https?:\/\/[^/]+/, ""));
    if (mv) version = mv[1];
    if (!version) {
      // esm.sh pins the resolved version in a leading banner comment:
      //   /* esm.sh - chalk@6.0.1 */
      const banner = /^\/\*\s*esm\.sh\s*-\s*[^*\s]+@([0-9A-Za-z.+-]+)/.exec(text);
      if (banner) version = banner[1];
    }
    if (!version) version = "latest";
    const pkg = { name: parsed.name, version, type: "module", main: "index.js", module: "index.js" };
    const map = { has: (rel) => rel === "index.js" || rel === "package.json", get: (rel) => (rel === "index.js" ? text : "") };
    const analysis = analyzePackage(map, pkg, parsed.name, version, "esm.sh", {});
    analysis.source = "esm.sh";
    analysis.description = "Single-file ESM bundle served by esm.sh. Still statically scanned — esm.sh does not guarantee txiki.js compatibility.";
    analysis.spec = "esm:" + parsed.name + (parsed.range && parsed.range !== "latest" && parsed.range !== version ? "@" + parsed.range : "");
    return analysis;
  }

  async function runLiveCheck(rawSpec) {
    const parsed = parseSpecString(rawSpec);
    if (!parsed) throw new Error("Enter a package name, npm spec, jsr:@scope/pkg, or esm:pkg");
    const key = liveKey(rawSpec);
    if (state.liveCache.has(key)) {
      const cached = state.liveCache.get(key);
      if (cached.ok) return cached.pkg;
      throw new Error(cached.error || "Check failed");
    }
    try {
      let pkg;
      if (parsed.source === "jsr") pkg = await liveCheckJsr(parsed);
      else if (parsed.source === "esm") pkg = await liveCheckEsm(parsed);
      else pkg = await liveCheckNpm(parsed);
      pkg = normalizePkg(pkg);
      pkg._live = true;
      state.liveCache.set(key, { ok: true, pkg });
      // Persist under the version-aware key so the next visit is instant.
      writeStoredCheck(checkCacheKey(parsed, pkg.version), pkg);
      return pkg;
    } catch (e) {
      const message = e && e.message ? e.message : String(e);
      state.liveCache.set(key, { ok: false, error: message });
      throw new Error(message);
    }
  }

  /* ---------------------------------------------------- data loading */

  async function loadRegistry() {
    try {
      const [res, sumRes] = await Promise.all([
        fetch(DATA_URL, { cache: "no-store" }),
        fetch(SUMMARY_URL, { cache: "no-store" }).catch(() => null),
      ]);
      if (!res.ok) throw new Error("HTTP " + res.status);
      const doc = await res.json();
      const list = Array.isArray(doc) ? doc : Array.isArray(doc.packages) ? doc.packages : [];
      state.registry = list.map(normalizePkg).filter(Boolean);
      state.generated = doc && doc.generated ? doc.generated : null;
      if (sumRes && sumRes.ok) {
        try {
          state.summary = await sumRes.json();
        } catch (e) {
          state.summary = null;
        }
      }
    } catch (e) {
      state.registry = [];
      state.summary = null;
    }
  }

  function allPackages() {
    const live = Array.from(state.liveCache.values()).filter((r) => r && r.ok && r.pkg);
    if (!live.length) return state.registry;
    const seen = new Set(live.map((r) => specFor(r.pkg)));
    const base = state.registry.filter((p) => !seen.has(specFor(p)));
    return live.map((r) => r.pkg).concat(base);
  }

  function findPkg(spec) {
    const all = allPackages();
    const norm = String(spec || "").trim();
    let decoded = norm;
    try {
      decoded = decodeURIComponent(norm);
    } catch (e) {
      decoded = norm;
    }
    const parsed = parseSpecString(decoded);
    const key = parsed ? parsed.spec : decoded;
    // 1) exact spec match (source-aware: esm:chalk must not resolve to npm chalk)
    const bySpec = all.find((p) => specFor(p) === key);
    if (bySpec) return bySpec;
    // 2) name match only within the same source
    if (parsed) {
      const src = parsed.source === "esm" ? "esm.sh" : parsed.source;
      const byName = all.find((p) => p.name === parsed.name && (p.source || "npm") === src);
      if (byName) return byName;
      if (parsed.source !== "npm") return null;
      return all.find((p) => p.name === parsed.name) || null;
    }
    return all.find((p) => p.name === decoded || specFor(p) === decoded) || null;
  }

  /* ------------------------------------------------------ registry */

  const FEATURED = [
    "chalk",
    "commander",
    "tsx",
    "picocolors",
    "is-number",
    "esm:chalk",
  ];

  function isFeatured(spec) {
    return FEATURED.indexOf(spec) !== -1;
  }

  // Registry browse list only includes compatible packages (NATIVE + NEEDS_SHIM).
  function browseList() {
    return allPackages().filter((p) => p.verdict === "NATIVE" || p.verdict === "NEEDS_SHIM");
  }

  function matchesQuery(p, q) {
    if (!q) return true;
    const needle = q.toLowerCase();
    const hay = [p.name, p.spec || "", p.description || "", p.verdict || "", p.source || ""]
      .join(" ")
      .toLowerCase();
    return needle.split(/\s+/).every((part) => hay.includes(part));
  }

  function sortedRegistry() {
    return browseList().slice().sort((a, b) => {
      const fa = isFeatured(specFor(a)) ? 1 : 0;
      const fb = isFeatured(specFor(b)) ? 1 : 0;
      if (fa !== fb) return fb - fa;
      const va = VERDICT_ORDER[a.verdict] === undefined ? 9 : VERDICT_ORDER[a.verdict];
      const vb = VERDICT_ORDER[b.verdict] === undefined ? 9 : VERDICT_ORDER[b.verdict];
      if (va !== vb) return va - vb;
      return String(a.name).localeCompare(String(b.name));
    });
  }

  // Local index rows for the current query/filter (browse list = compatible only;
  // a query may also match INCOMPATIBLE index entries, like the old behaviour).
  function localRegistryRows() {
    const q = state.query;
    const source = q ? allPackages() : browseList();
    return sortedRegistryOf(source).filter(
      (p) => (state.filter === "ALL" || p.verdict === state.filter) && matchesQuery(p, q)
    );
  }

  function sortedRegistryOf(list) {
    return list.slice().sort((a, b) => {
      const fa = isFeatured(specFor(a)) ? 1 : 0;
      const fb = isFeatured(specFor(b)) ? 1 : 0;
      if (fa !== fb) return fb - fa;
      const va = VERDICT_ORDER[a.verdict] === undefined ? 9 : VERDICT_ORDER[a.verdict];
      const vb = VERDICT_ORDER[b.verdict] === undefined ? 9 : VERDICT_ORDER[b.verdict];
      if (va !== vb) return va - vb;
      return String(a.name).localeCompare(String(b.name));
    });
  }

  // Live npm results for the registry page, merged with the local index.
  function liveRegistryRows() {
    const q = state.query.trim();
    const rl = state.registryLive;
    if (!q || rl.ranFor !== q) return [];
    const localNames = new Set(localRegistryRows().map((p) => p.name));
    return rl.rows
      .filter((hit) => hit && hit.name && !localNames.has(hit.name))
      .map((hit) => {
        // Only "unchecked" live rows are shown; never auto-scan them.
        const p = searchHitToPkg(hit);
        if (!p) return null;
        p.verdict = "UNCHECKED";
        p._live = true;
        return p;
      })
      .filter(Boolean);
  }

  function allRegistryRows() {
    return localRegistryRows().concat(liveRegistryRows());
  }

  function updateRegistryCount() {
    const el = $("#registryCount");
    if (!el) return;
    const local = localRegistryRows().length;
    const live = liveRegistryRows().length;
    const rl = state.registryLive;
    const q = state.query.trim();
    if (!q) {
      const compatible = browseList().length;
      el.textContent = local + " of " + compatible + " compatible package" + (compatible === 1 ? "" : "s");
      return;
    }
    let text = local + " indexed" + (live ? " + " + live + " live" : "") + ' for "' + q + '"';
    if (rl.loading && rl.ranFor === q) text += " · searching npm…";
    el.textContent = text;
  }

  function scheduleRegistryLiveSearch() {
    const q = state.query.trim();
    const rl = state.registryLive;
    clearTimeout(rl.timer);
    // JSR / esm specs are not in the npm search index; skip the network call.
    if (!q || /^(jsr:|esm:)/i.test(q)) {
      rl.loading = false;
      rl.error = null;
      rl.rows = [];
      rl.ranFor = q || null;
      renderRegistry();
      return;
    }
    rl.q = q;
    rl.loading = true;
    rl.error = null;
    rl.rows = [];
    rl.ranFor = null;
    renderRegistry();
    rl.timer = setTimeout(async () => {
      const seq = ++rl.seq;
      try {
        const rows = await npmSearch(q);
        if (seq !== rl.seq) return;
        rl.rows = rows;
        rl.loading = false;
        rl.error = null;
        rl.ranFor = q;
        renderRegistry();
      } catch (e) {
        if (seq !== rl.seq) return;
        rl.loading = false;
        rl.error = (e && e.message) || "network error";
        rl.rows = [];
        rl.ranFor = q;
        renderRegistry();
      }
    }, 300);
  }

  function renderRegistry() {
    const body = $("#registryBody");
    const empty = $("#registryEmpty");
    if (!body) return;
    const local = localRegistryRows();
    const live = liveRegistryRows();
    const rows = local.concat(live);
    const q = state.query.trim();
    const rl = state.registryLive;
    updateRegistryCount();
    renderRegistryFoot();

    // Inline live status line above the table (only while searching).
    let notice = "";
    if (q && /^(jsr:|esm:)/i.test(q)) {
      const parsedQ = parseSpecString(q);
      notice =
        '<div class="reg-notice">Direct spec — ' +
        (parsedQ
          ? '<a href="#/pkg/' + encodeURIComponent(parsedQ.spec) + '">open ' + esc(parsedQ.spec) + "</a>"
          : "enter a valid <code>jsr:@scope/pkg</code> or <code>esm:pkg</code>") +
        ". JSR and esm.sh packages are not part of the npm search index.</div>";
    } else if (q) {
      if (rl.loading && rl.ranFor !== q) {
        notice = '<div class="reg-notice loading-dots">Searching npm for live results</div>';
      } else if (rl.error && rl.ranFor === q) {
        notice = '<div class="reg-notice warn">Live npm search unavailable — showing local index</div>';
      } else if (live.length) {
        notice =
          '<div class="reg-notice">' + live.length + " live npm result" + (live.length === 1 ? "" : "s") +
          ' not in the index are marked <span class="badge-unchecked">unchecked</span>. Open one for details; the tarball is scanned only via Run live check.</div>';
      }
    }
    const noticeEl = $("#registryNotice");
    if (noticeEl) noticeEl.innerHTML = notice;

    if (!rows.length) {
      body.innerHTML =
        '<tr><td colspan="4"><div class="pkg-notes">' +
        (q
          ? (rl.loading ? "Searching npm…" : "No packages match <code>" + esc(q) + "</code> in the local index" + (rl.error ? " and live npm search is unavailable." : " or the npm search index."))
          : "No compatible packages indexed yet. Use the search box above to search npm, or run <code>txpm check &lt;pkg&gt;</code> locally.") +
        "</div></td></tr>";
      if (empty) empty.classList.remove("show");
      return;
    }
    if (empty) empty.classList.remove("show");

    body.innerHTML = rows
      .map((p) => {
        const isLive = p.verdict === "UNCHECKED";
        const note = isLive ? "" : noteLine(p);
        const noteHtml = note ? '<div class="pkg-notes">' + esc(note) + "</div>" : "";
        const desc = p.description ? '<div class="pkg-desc">' + esc(p.description) + "</div>" : "";
        return (
          "<tr>" +
          '<td class="cell-pkg"><a class="pkg-name" href="#/pkg/' +
          encodeURIComponent(specFor(p)) +
          '">' +
          esc(p.name) +
          "</a>" +
          sourceTag(p.source || "npm") +
          (isLive ? ' <span class="badge-unchecked" title="Not in the local index — no tarball scanned">unchecked</span>' : "") +
          desc +
          noteHtml +
          "</td>" +
          '<td class="cell-version"><span class="pkg-version">' +
          esc(p.version ? "v" + p.version : "?") +
          "</span></td>" +
          '<td class="cell-verdict">' +
          (isLive ? '<span class="verdict verdict-unchecked">UNCHECKED</span>' : verdictPill(p.verdict)) +
          "</td>" +
          '<td class="cell-links"><div class="pkg-links">' +
          pkgLinks(p) +
          "</div></td>" +
          "</tr>"
        );
      })
      .join("");
  }

  // Alternatives are sometimes built-ins or APIs (tjs:sqlite, fetch, WebSocket),
  // not installable packages — only link entries that parse as a real spec.
  function isInstallableAlt(name) {
    const s = String(name || "").trim();
    if (!s || /\s/.test(s)) return false;
    if (/^(tjs:|node:|bun:|deno:|https?:)/i.test(s)) return false;
    if (/^(WebSocket|fetch|crypto\.subtle|native CDP)/i.test(s)) return false;
    return !!parseSpecString(s);
  }

  function altChipHtml(a, extraClass) {
    const cls = "alt-chip" + (extraClass ? " " + extraClass : "");
    if (!isInstallableAlt(a.name)) {
      return (
        '<span class="' + cls + ' alt-chip-plain" title="' + esc(a.why || "") + '">→ ' + esc(a.name) + "</span>"
      );
    }
    return (
      '<a class="' +
      cls +
      '" href="#/pkg/' +
      encodeURIComponent(a.name) +
      '" title="' +
      esc(a.why || "") +
      '">→ ' +
      esc(a.name) +
      "</a>"
    );
  }

  function altChipsHtml(alts) {
    if (!Array.isArray(alts) || !alts.length) return "";
    return '<div class="alt-list">' + alts.map((a) => altChipHtml(a)).join("") + "</div>";
  }

  function noteLine(p) {
    const parts = [];
    if (p.nativeReasons.length) parts.push(p.nativeReasons[0]);
    const hard = Object.keys(p.hardImports);
    if (hard.length) parts.push("hard: " + hard.slice(0, 4).join(", "));
    const shim = Object.keys(p.shimImports);
    if (shim.length) parts.push("shim: " + shim.slice(0, 4).join(", "));
    const globals = Object.keys(p.globals);
    if (globals.length) parts.push("globals: " + globals.slice(0, 4).join(", "));
    return parts.join(" · ");
  }

  function renderRegistryFoot() {
    const el = $("#registryFoot");
    if (!el) return;
    const all = allPackages();
    const compatible = browseList().length;
    el.innerHTML =
      esc(
        compatible +
          " compatible packages indexed (" +
          Math.max(0, all.length - compatible) +
          " blocked packages are hidden from browsing — search for one to inspect it)"
      ) +
      ". Verdicts are static analysis of the published tarball. Always re-run <code>txpm check &lt;pkg&gt;</code> for the latest release.";
  }

  /* ------------------------------------------------------- helpers */

  function kvRow(label, valueHtml) {
    return (
      '<div class="kv"><div class="kv-label">' +
      esc(label) +
      '</div><div class="kv-value">' +
      valueHtml +
      "</div></div>"
    );
  }

  function mapBadges(obj, cls) {
    const entries = Object.entries(obj || {});
    if (!entries.length) return '<span class="kv-none">none</span>';
    return entries
      .map(
        ([k, v]) =>
          '<span class="kv-badge ' + cls + '">' + esc(k) + (v ? "(" + esc(v) + ")" : "") + "</span>"
      )
      .join("");
  }

  /* ------------------------------- npm registry metadata (package page) */

  // Full packument (includes per-version publish dates in `time`). Fetched lazily
  // only when the Versions tab is opened, since it can be large for popular packages.
  async function fetchPackument(name) {
    const res = await fetch(NPM_REGISTRY + "/" + name.replace("/", "%2f"), {
      headers: { accept: "application/json" },
    });
    if (!res.ok) throw new Error("npm registry responded with HTTP " + res.status);
    return await res.json();
  }

  async function fetchDownloadsRange(name, period) {
    const url = NPM_DOWNLOADS + "/range/" + period + "/" + name;
    const res = await fetch(url, { headers: { accept: "application/json" } });
    if (!res.ok) throw new Error("Downloads API responded with HTTP " + res.status);
    return await res.json();
  }

  /* ------------------------------------------- npm live search (debounce) */

  async function npmSearch(query) {
    const url = NPM_SEARCH + "?text=" + encodeURIComponent(query) + "&size=20";
    const res = await withTimeout(
      fetch(url, { headers: { accept: "application/json" } }),
      10000,
      "npm search"
    );
    if (!res.ok) throw new Error("npm search responded with HTTP " + res.status);
    const doc = await res.json();
    return (doc.objects || []).map((o) => o.package).filter(Boolean);
  }

  /* ---------------------------------------------------------- search UI */

  let activeInput = null;
  let activeIndex = -1;
  let activeRows = [];
  const searchState = new Map(); // inputId -> { q, rows, loading, error, timer, seq }

  function popFor(input) {
    return document.getElementById(input.getAttribute("aria-controls"));
  }

  function shellFor(input) {
    return input.closest("[data-search-shell]");
  }

  function syncShell(input) {
    const shell = shellFor(input);
    if (!shell) return;
    shell.classList.toggle("has-value", input.value.trim().length > 0);
    input.setAttribute("aria-expanded", input.value.trim().length > 0 ? "true" : "false");
  }

  function sstate(input) {
    const id = input.id || "search";
    if (!searchState.has(id)) {
      searchState.set(id, { q: "", rows: [], loading: false, error: null, timer: null, seq: 0 });
    }
    return searchState.get(id);
  }

  function scoreMatch(p, needle) {
    const name = String(p.name || "").toLowerCase();
    const spec = specFor(p).toLowerCase();
    if (name === needle || spec === needle) return 100;
    if (name.startsWith(needle) || spec.startsWith(needle)) return 70;
    if (name.includes(needle) || spec.includes(needle)) return 45;
    if ((p.description || "").toLowerCase().includes(needle)) return 20;
    return 0;
  }

  // Registry index matches (includes INCOMPATIBLE entries so they can be looked up).
  function registryMatches(q) {
    const needle = q.toLowerCase();
    return allPackages()
      .map((p) => ({ p, score: scoreMatch(p, needle) }))
      .filter((x) => x.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, 8)
      .map((x) => x.p);
  }

  function exactFromRegistry(q) {
    const parsed = parseSpecString(q);
    if (!parsed) return null;
    const hit = findPkg(parsed.spec) || findPkg(parsed.name);
    return hit ? specFor(hit) : null;
  }

  function toRow(pkg) {
    const spec = specFor(pkg);
    return {
      kind: "pkg",
      name: pkg.name,
      version: pkg.version,
      verdict: pkg.verdict,
      indexed: true,
      sourceLabel: sourceLabel(pkg.source),
      spec,
      href: "#/pkg/" + encodeURIComponent(spec),
    };
  }

  function popHtml(input) {
    const st = sstate(input);
    const q = input.value.trim();
    activeRows = st.rows;
    if (activeIndex >= activeRows.length) activeIndex = activeRows.length ? activeRows.length - 1 : -1;

    let html =
      '<div class="pop-head"><span>' +
      (q ? "Search" : "Quick links") +
      (st.loading ? " · searching…" : "") +
      "</span><span>" +
      esc(q) +
      "</span></div>";

    if (!q) {
      html +=
        '<div class="pop-empty">Type a package name to search npm, or paste a spec like <code>jsr:@std/path</code> or <code>esm:nanoid</code>.</div>';
      return html;
    }

    if (st.error && !st.rows.length) {
      html +=
        '<div class="pop-empty">Search unavailable (' +
        esc(st.error) +
        "). Press Enter to open the registry page anyway.</div>";
      return html;
    }

    if (!st.rows.length && !st.loading) {
      html += '<div class="pop-empty">No packages found for “' + esc(q) + "”.</div>";
      return html;
    }

    html += '<div class="pop-list" role="presentation">';
    st.rows.forEach((r, i) => {
      let badge = "";
      if (r.verdict) {
        badge = verdictPill(r.verdict);
      } else if (r.unchecked) {
        badge = '<span class="badge-unchecked">unchecked</span>';
      } else {
        badge = '<span class="pop-meta">' + esc(r.sourceLabel || "npm") + "</span>";
      }
      const kindNote = r.specLabel ? '<span class="pop-meta">' + esc(r.specLabel) + "</span>" : "";
      html +=
        '<button type="button" class="pop-item' +
        (i === activeIndex ? " active" : "") +
        '" role="option" data-row="' +
        i +
        '">' +
        '<span class="pop-name">' +
        esc(r.name) +
        "</span>" +
        kindNote +
        badge +
        ((r.version || r.directJump || r.unchecked)
          ? '<span class="pop-meta">' +
            (r.version ? "v" + esc(r.version) + " · " : "") +
            (r.directJump ? "direct" : r.unchecked ? "npm" : "indexed") +
            "</span>"
          : "") +
        "</button>";
    });
    if (st.loading && st.rows.length) {
      html += '<div class="pop-empty loading-dots">Searching npm for more results…</div>';
    }
    if (st.error && st.rows.length) {
      html += '<div class="pop-empty">Live npm search unavailable — showing local index</div>';
    }
    html += "</div>";

    const parsed = parseSpecString(q);
    if (parsed && parsed.source === "npm") {
      html +=
        '<div class="pop-foot"><span>Open</span>' +
        '<a href="https://npmx.dev/package/' +
        esc(parsed.name) +
        '" target="_blank" rel="noopener noreferrer"><code>npmx.dev</code></a>' +
        "<span>·</span>" +
        '<a href="https://www.npmjs.com/package/' +
        esc(parsed.name) +
        '" target="_blank" rel="noopener noreferrer"><code>npmjs.com</code></a></div>';
    }
    return html;
  }

  function renderPop(input) {
    const pop = popFor(input);
    if (!pop) return;
    syncShell(input);
    const q = input.value.trim();
    const st = sstate(input);
    if (!q) {
      const quick = [];
      ["chalk", "commander", "tsx", "jsr:@std/path"].forEach((spec) => {
        const p = findPkg(spec);
        if (p) quick.push(toRow(p));
      });
      st.rows = quick;
      st.loading = false;
      st.error = null;
      activeRows = quick;
      pop.innerHTML = popHtml(input);
      pop.classList.add("open");
      input.setAttribute("aria-expanded", "true");
      return;
    }
    activeRows = st.rows;
    pop.innerHTML = popHtml(input);
    pop.classList.add("open");
    input.setAttribute("aria-expanded", "true");
  }

  function scheduleSearch(input, q) {
    const st = sstate(input);
    st.q = q;
    clearTimeout(st.timer);
    if (!q) {
      st.rows = [];
      st.loading = false;
      st.error = null;
      renderPop(input);
      return;
    }
    const local = registryMatches(q).map(toRow);
    const parsed = parseSpecString(q);
    const rows = local.slice();
    const isJsr = /^jsr:/i.test(q);
    const isEsm = /^esm:/i.test(q);

    // jsr: / esm: specs are not in the npm search index — offer a direct jump.
    if ((isJsr || isEsm) && parsed) {
      rows.unshift({
        kind: "pkg",
        name: parsed.name,
        version: "",
        verdict: null,
        directJump: true,
        sourceLabel: sourceLabel(parsed.source),
        specLabel: parsed.spec,
        spec: parsed.spec,
        href: "#/pkg/" + encodeURIComponent(parsed.spec),
      });
      st.rows = rows;
      st.loading = false;
      st.error = null;
      activeRows = rows;
      renderPop(input);
      return;
    }

    // Only explicit npm specs (scoped, name@version) get a synthetic row —
    // plain partial words rely on the live npm search below.
    const explicitSpec =
      parsed && (parsed.range || q.startsWith("@") || q.indexOf("/") !== -1);
    if (explicitSpec) {
      const exact = rows.find((r) => r.spec === parsed.spec || r.name === parsed.name);
      if (!exact) {
        rows.unshift({
          kind: "pkg",
          name: parsed.spec,
          version: "",
          verdict: null,
          unchecked: true,
          sourceLabel: sourceLabel(parsed.source),
          specLabel: parsed.spec,
          spec: parsed.spec,
          href: "#/pkg/" + encodeURIComponent(parsed.spec),
        });
      }
    }
    st.rows = rows;
    st.loading = true;
    st.error = null;
    activeRows = rows;
    renderPop(input);

    st.timer = setTimeout(async () => {
      const seq = ++st.seq;
      try {
        const results = await npmSearch(q);
        if (seq !== st.seq) return;
        const merged = rows.slice();
        for (const pkg of results) {
          const name = pkg && pkg.name;
          if (!name) continue;
          if (merged.some((r) => r.kind === "pkg" && r.name === name)) continue;
          merged.push({
            kind: "pkg",
            name,
            version: pkg.version,
            verdict: null,
            unchecked: true,
            sourceLabel: "npm",
            spec: name,
            href: "#/pkg/" + encodeURIComponent(name),
          });
        }
        st.rows = merged;
        st.loading = false;
        if (input === activeInput || input.value.trim()) {
          activeRows = merged;
          renderPop(input);
        }
      } catch (e) {
        if (seq !== st.seq) return;
        st.loading = false;
        st.error = e && e.message ? e.message : String(e);
        if (input === activeInput || input.value.trim()) renderPop(input);
      }
    }, 300);
  }

  function closePops() {
    $$("[data-search-pop]").forEach((p) => p.classList.remove("open"));
    $$("[data-search-input]").forEach((i) => i.setAttribute("aria-expanded", "false"));
    activeInput = null;
    activeIndex = -1;
  }

  function navigateToRow(row) {
    if (!row) return;
    closePops();
    if (row.href) location.hash = row.href;
    else location.hash = "#/pkg/" + encodeURIComponent(row.spec);
  }

  function submitSearch(input) {
    const q = input.value.trim();
    if (!q) return;
    closePops();
    // Multi-word queries are always keyword searches → registry page.
    if (/\s/.test(q)) {
      location.hash = "#/registry?q=" + encodeURIComponent(q);
      return;
    }
    // 1) Exact match in the local index (including INCOMPATIBLE entries).
    const exact = exactFromRegistry(q);
    if (exact) {
      location.hash = "#/pkg/" + encodeURIComponent(exact);
      return;
    }
    // 2) Exact match among the live npm search rows already loaded for this input.
    const st = sstate(input);
    const liveExact = (st.rows || []).find((r) => r.name && r.name.toLowerCase() === q.toLowerCase());
    if (liveExact) {
      location.hash = liveExact.href || "#/pkg/" + encodeURIComponent(liveExact.spec);
      return;
    }
    // 3) An explicit spec (jsr:, esm:, @scope/name, name@version) → dedicated package page.
    const parsed = parseSpecString(q);
    if (parsed && (parsed.source !== "npm" || parsed.range || q.startsWith("@"))) {
      location.hash = "#/pkg/" + encodeURIComponent(parsed.spec);
      return;
    }
    // 4) Everything else is a keyword search → registry page.
    location.hash = "#/registry?q=" + encodeURIComponent(q);
  }

  function bindSearch() {
    $$("[data-search-input]").forEach((input) => {
      input.addEventListener("focus", () => {
        activeInput = input;
        activeIndex = -1;
        syncShell(input);
        renderPop(input);
      });
      input.addEventListener("input", () => {
        activeInput = input;
        activeIndex = -1;
        syncShell(input);
        scheduleSearch(input, input.value.trim());
      });
      input.addEventListener("keydown", (ev) => {
        if (ev.key === "ArrowDown" || ev.key === "ArrowUp") {
          if (!activeRows.length) return;
          ev.preventDefault();
          activeIndex =
            ev.key === "ArrowDown"
              ? (activeIndex + 1) % activeRows.length
              : (activeIndex - 1 + activeRows.length) % activeRows.length;
          renderPop(input);
        } else if (ev.key === "Enter") {
          ev.preventDefault();
          if (activeIndex >= 0 && activeRows[activeIndex]) {
            navigateToRow(activeRows[activeIndex]);
            return;
          }
          submitSearch(input);
        } else if (ev.key === "Escape") {
          closePops();
          input.blur();
        }
      });
    });

    $$("[data-search-clear]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const input = btn.closest("[data-search-shell]").querySelector("[data-search-input]");
        input.value = "";
        const st = sstate(input);
        st.rows = [];
        st.loading = false;
        st.error = null;
        clearTimeout(st.timer);
        syncShell(input);
        activeRows = [];
        const pop = popFor(input);
        if (pop) pop.classList.remove("open");
        input.setAttribute("aria-expanded", "false");
        input.focus();
      });
    });

    document.addEventListener("click", (ev) => {
      const item = ev.target.closest(".pop-item");
      if (item) {
        ev.preventDefault();
        const pop = item.closest("[data-search-pop]");
        const input = pop ? document.getElementById(pop.id.replace(/Pop$/, "")) : null;
        const idx = parseInt(item.getAttribute("data-row"), 10);
        if (input) activeInput = input;
        navigateToRow(activeRows[idx]);
        return;
      }
      if (ev.target.closest(".nav-search, .mobile-search, .hero-search")) return;
      closePops();
    });

    document.addEventListener("keydown", (ev) => {
      if (ev.key === "/" && !ev.ctrlKey && !ev.metaKey && !ev.altKey) {
        const tag = (ev.target.tagName || "").toLowerCase();
        if (tag === "input" || tag === "textarea" || ev.target.isContentEditable) return;
        const visible = $$("[data-search-input]").find((i) => i.offsetParent !== null);
        if (visible) {
          ev.preventDefault();
          visible.focus();
          visible.select();
        }
      }
    });

    $$("[data-search-example]").forEach((el) => {
      el.addEventListener("click", (ev) => {
        ev.preventDefault();
        location.hash = "#/pkg/" + encodeURIComponent(el.dataset.searchExample);
      });
    });
  }


  // Cheap metadata lookup for a package that is not in data/packages.json.
  // Uses tiny JSON endpoints only — never downloads the tarball.
  function searchHitToPkg(hit) {
    if (!hit || !hit.name) return null;
    const srcRaw = (hit.source || "").toLowerCase();
    const isJsr = srcRaw === "jsr" || /^jsr:/.test(hit.spec || "");
    const isEsm = srcRaw === "esm.sh" || srcRaw === "esm" || /^esm:/.test(hit.spec || "");
    const name = isJsr ? String(hit.spec || hit.name).replace(/^jsr:/, "") : hit.name;
    const source = isJsr ? "jsr" : isEsm ? "esm.sh" : "npm";
    const spec = isJsr ? "jsr:" + name : isEsm ? "esm:" + name : name;
    return normalizePkg({
      name,
      spec,
      source,
      version: hit.version || "",
      description: hit.description || "",
      license: hit.license || "",
      homepage: hit.homepage || (isJsr ? "https://jsr.io/" + name : ""),
      repository: hit.repository ? (typeof hit.repository === "string" ? hit.repository : hit.repository.url || "") : "",
      verdict: "UNCHECKED",
      liveHit: true,
    });
  }

  // When an unindexed package is opened, the page is filled with metadata from
  // the packument (or the npm search hit) and the verdict stays pending until
  // the user presses "Run live check".
  async function fetchMetaOnly(p) {
    if (p.source === "jsr") {
      try {
        const meta = await fetchJson("https://jsr.io/" + p.name + "/meta.json", null, LIVE_TIMEOUT_MS);
        if (meta && meta.latest) {
          if (!p.version) p.version = meta.latest;
          p.description = p.description || "JSR package " + p.name + ".";
          p.homepage = p.homepage || "https://jsr.io/" + p.name;
        }
      } catch (e) {
        if (!p.version) p.version = "latest";
      }
      return p;
    }
    if (p.source === "esm.sh") {
      return p;
    }
    try {
      const pack = await withTimeout(
        fetch(NPM_REGISTRY + "/" + p.name.replace("/", "%2f"), { headers: { accept: "application/json" } }),
        LIVE_TIMEOUT_MS,
        "registry metadata"
      );
      if (!pack.ok) throw new Error("HTTP " + pack.status);
      const doc = await pack.json();
      applyMetaToPkg(p, doc);
    } catch (e) {
      // Metadata is best-effort; the page still renders the name/links.
    }
    return p;
  }

  function applyMetaToPkg(p, doc) {
    const versions = (doc && doc.versions) || {};
    const tags = (doc && doc["dist-tags"]) || {};
    const latest = versions[tags.latest] || null;
    if (!p.version && tags.latest) p.version = tags.latest;
    if (!p.description && ((latest && latest.description) || (doc && doc.description))) {
      p.description = (latest && latest.description) || doc.description;
    }
    if (!p.license) {
      const lic = (latest && latest.license) || (doc && doc.license);
      if (lic) p.license = typeof lic === "string" ? lic : lic.type || "";
    }
    if (!p.repository) {
      const repo = (latest && latest.repository) || (doc && doc.repository);
      if (repo) p.repository = typeof repo === "string" ? repo : repo.url || "";
    }
    if (!p.homepage) {
      const hp = (latest && latest.homepage) || (doc && doc.homepage);
      if (hp) p.homepage = hp;
    }
    const target = versions[p.version] || latest;
    if (target && target.dist) {
      p.tarballSize = target.dist.unpackedSize || null;
      p.fileCount = target.dist.fileCount || null;
    }
  }

  /* ------------------------------------------------------ package page */

  const PKG_TABS = ["readme", "code", "compat", "deps", "versions", "downloads"];
  const VERSION_PAGE = 50;

  function parsePkgHash(hash) {
    let rest = String(hash || "").replace(/^#\/pkg\//, "");
    let tab = "readme";
    const qi = rest.indexOf("?");
    if (qi !== -1) {
      const params = new URLSearchParams(rest.slice(qi + 1));
      const t = params.get("tab");
      if (t && PKG_TABS.includes(t)) tab = t;
      rest = rest.slice(0, qi);
    }
    let spec;
    try {
      spec = decodeURIComponent(rest);
    } catch (e) {
      spec = rest;
    }
    return { spec, tab };
  }

  function pkgHash(spec, tab) {
    const base = "#/pkg/" + encodeURIComponent(spec);
    return tab && tab !== "readme" ? base + "?tab=" + tab : base;
  }

  function repoLink(p) {
    if (!p.repository) return "";
    const url = String(p.repository)
      .replace(/^git\+/, "")
      .replace(/\.git$/, "")
      .replace(/^git:\/\//, "https://");
    return '<a href="' + esc(url) + '" target="_blank" rel="noopener noreferrer">Repository ↗</a>';
  }

  function fmtBytes(n) {
    const v = Number(n) || 0;
    if (v < 1024) return v + " B";
    if (v < 1024 * 1024) return (v / 1024).toFixed(1) + " KB";
    return (v / (1024 * 1024)).toFixed(2) + " MB";
  }

  // Compact right-hand metadata sidebar (npmjs/npmx style). No anchor list —
  // sections are tabs now.
  function packageSideHtml(p) {
    const spec = specFor(p);
    const installCmd = "txpm add " + spec;
    const rows = [];
    rows.push("<li><dt>Version</dt><dd>" + esc(p.version || "?") + "</dd></li>");
    rows.push("<li><dt>License</dt><dd>" + esc(p.license || "—") + "</dd></li>");
    rows.push("<li><dt>Source</dt><dd>" + esc(sourceLabel(p.source || "npm")) + "</dd></li>");
    if (p.scannedFiles !== undefined) rows.push("<li><dt>Files scanned</dt><dd>" + esc(p.scannedFiles) + "</dd></li>");
    else if (p.verdict === "UNCHECKED") rows.push("<li><dt>Verdict</dt><dd>" + verdictPill("UNCHECKED") + "</dd></li>");

    const links = [];
    if (p.source === "jsr") {
      links.push('<a href="https://jsr.io/' + esc(p.name) + '" target="_blank" rel="noopener noreferrer">jsr.io ↗</a>');
      links.push('<a href="https://www.npmjs.com/package/' + esc(p.name) + '" target="_blank" rel="noopener noreferrer">npmjs.com ↗</a>');
    } else if (p.source === "esm.sh") {
      links.push('<a href="https://esm.sh/' + esc(p.name) + '" target="_blank" rel="noopener noreferrer">esm.sh ↗</a>');
      links.push('<a href="https://npmx.dev/package/' + esc(p.name) + '" target="_blank" rel="noopener noreferrer">npmx.dev ↗</a>');
      links.push('<a href="https://www.npmjs.com/package/' + esc(p.name) + '" target="_blank" rel="noopener noreferrer">npmjs.com ↗</a>');
    } else {
      links.push('<a href="https://npmx.dev/package/' + esc(p.name) + '" target="_blank" rel="noopener noreferrer">npmx.dev ↗</a>');
      links.push('<a href="https://www.npmjs.com/package/' + esc(p.name) + '" target="_blank" rel="noopener noreferrer">npmjs.com ↗</a>');
    }
    const rl = repoLink(p);
    if (rl) links.push(rl);
    if (p.homepage && !/^https:\/\/jsr\.io\//.test(p.homepage)) {
      links.push('<a href="' + esc(p.homepage) + '" target="_blank" rel="noopener noreferrer">Homepage ↗</a>');
    }

    return (
      '<aside class="pkg-side">' +
      '<div class="pkg-side-box">' +
      '<h3 class="pkg-side-title">Install</h3>' +
      '<div class="pkg-side-body">' +
      '<div class="code-block pkg-install-block"><pre><code>' + esc(installCmd) + "</code></pre>" +
      '<button class="copy-btn" type="button" data-copy aria-label="Copy install command">Copy</button></div>' +
      '<div class="pkg-links">' + links.join("") + "</div>" +
      "</div></div>" +
      '<div class="pkg-side-box">' +
      '<h3 class="pkg-side-title">Details</h3>' +
      '<div class="pkg-side-body"><dl class="side-kv">' + rows.join("") + "</dl></div>" +
      "</div>" +
      "</aside>"
    );
  }

  function packageHeadHtml(p) {
    return (
      '<a class="back-link" href="#/registry">← Registry</a>' +
      '<div class="pkg-title-row">' +
      '<h1 class="pkg-title">' + esc(p.name) + "</h1>" +
      '<span class="pkg-header-ver">v' + esc(p.version || "?") + "</span>" +
      sourceTag(p.source || "npm") +
      verdictPill(p.verdict, true) +
      "</div>" +
      (p.description ? '<p class="pkg-lead">' + esc(p.description) + "</p>" : "")
    );
  }

  /* ---------------------------------------------------------- markdown */

  function safeUrl(url) {
    const u = String(url || "").trim();
    if (!u) return null;
    if (/^(https?:|mailto:)/i.test(u)) return u;
    if (u.startsWith("#")) return u;
    return null;
  }

  function mdLink(url, labelHtml) {
    const safe = safeUrl(url);
    if (!safe) return labelHtml;
    const external = /^https?:/i.test(safe);
    return (
      '<a href="' + esc(safe) + '"' +
      (external ? ' target="_blank" rel="noopener noreferrer nofollow"' : "") +
      ">" + labelHtml + "</a>"
    );
  }

  function mdImage(url, alt) {
    const safe = safeUrl(url);
    if (!safe || !/^https?:/i.test(safe)) return esc(alt || "");
    return '<img src="' + esc(safe) + '" alt="' + esc(alt || "") + '" loading="lazy" referrerpolicy="no-referrer">';
  }

  function mdInline(raw) {
    const tokens = [];
    const stash = (html) => {
      tokens.push(html);
      return "\u0000" + (tokens.length - 1) + "\u0000";
    };
    let s = String(raw);
    // inline code first, so nothing inside it is formatted
    s = s.replace(/(`+)([^`]|[^`][\s\S]*?[^`])\1(?!`)/g, (m, ticks, code) => {
      let c = code;
      if (/^ .* $/.test(c)) c = c.slice(1, -1);
      return stash("<code>" + esc(c) + "</code>");
    });
    // images
    s = s.replace(/!\[([^\]]*)\]\(\s*<?([^\s)>]+)>?(?:\s+"[^"]*")?\s*\)/g, (m, alt, url) =>
      stash(mdImage(url, alt))
    );
    // links
    s = s.replace(/\[([^\]]+)\]\(\s*<?([^\s)>]+)>?(?:\s+"[^"]*")?\s*\)/g, (m, text, url) =>
      stash(mdLink(url, mdInline(text)))
    );
    // <https://…> autolinks (still raw at this point)
    s = s.replace(/<((?:https?:\/\/|mailto:)[^>\s]+)>/g, (m, url) => stash(mdLink(url, esc(url))));
    s = esc(s);
    // &lt;https://…&gt; after escaping
    s = s.replace(/&lt;((?:https?:\/\/|mailto:)[^&\s]+)&gt;/g, (m, url) => stash(mdLink(url, esc(url))));
    // emphasis
    s = s.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
    s = s.replace(/__([^_]+)__/g, "<strong>$1</strong>");
    s = s.replace(/(^|[^*])\*([^*\n]+)\*/g, "$1<em>$2</em>");
    s = s.replace(/(^|[^\w_])_([^_\n]+)_(?=[^\w_]|$)/g, "$1<em>$2</em>");
    s = s.replace(/~~([^~]+)~~/g, "<del>$1</del>");
    // bare URLs
    s = s.replace(/(https?:\/\/[^\s<]+[^\s<.,:;"')\]])/g, (m) => stash(mdLink(m, esc(m))));
    return s.replace(/\u0000(\d+)\u0000/g, (m, i) => (tokens[+i] !== undefined ? tokens[+i] : ""));
  }

  function splitTableRow(line) {
    let s = line.trim();
    if (s.startsWith("|")) s = s.slice(1);
    if (s.endsWith("|")) s = s.slice(0, -1);
    return s.split("|").map((c) => c.trim());
  }

  function isTableSep(line) {
    const t = line.trim();
    if (t.indexOf("-") === -1) return false;
    if (!/^\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?$/.test(t)) return false;
    return true;
  }

  function renderMarkdown(src) {
    let text = String(src || "").replace(/\r\n?/g, "\n");
    // drop active/dangerous raw HTML blocks
    text = text
      .replace(/<!--[\s\S]*?-->/g, "")
      .replace(/<(script|style|iframe|object|embed|form|template|noscript)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, "");
    // convert a few harmless inline HTML forms to markdown, then strip all other tags
    text = text.replace(/<br\s*\/?>/gi, "\n");
    text = text.replace(/<img\b[^>]*>/gi, (m) => {
      const src = /\bsrc\s*=\s*["']([^"']+)["']/i.exec(m);
      const alt = /\balt\s*=\s*["']([^"']*)["']/i.exec(m);
      return src ? "![" + (alt ? alt[1] : "") + "](" + src[1] + ")" : "";
    });
    text = text.replace(/<a\b[^>]*\bhref\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a\s*>/gi, (m, href, inner) => {
      const label = inner.replace(/<[^>]+>/g, "").trim() || href;
      return "[" + label + "](" + href + ")";
    });
    text = text.replace(/<[^>]+>/g, "");

    const lines = text.split("\n");
    const out = [];
    let i = 0;
    const isBlank = (l) => /^\s*$/.test(l);
    const indentOf = (l) => (l.match(/^\s*/) || [""])[0].length;

    while (i < lines.length) {
      const line = lines[i];

      if (isBlank(line)) {
        i++;
        continue;
      }

      // fenced code
      const fence = /^\s*(```+|~~~+)\s*([\w+#.-]*)\s*$/.exec(line);
      if (fence) {
        const marker = fence[1].slice(0, 3);
        const lang = fence[2] || "";
        const buf = [];
        i++;
        while (i < lines.length && !new RegExp("^\\s*" + marker.replace(/`/g, "`") + "\\s*$").test(lines[i])) {
          buf.push(lines[i]);
          i++;
        }
        i++; // closing fence
        out.push(
          '<pre class="md-code"><code' + (lang ? ' class="lang-' + esc(lang) + '"' : "") + ">" +
            esc(buf.join("\n")) + "</code></pre>"
        );
        continue;
      }

      // heading
      const h = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line);
      if (h) {
        const level = Math.min(6, h[1].length);
        out.push("<h" + level + ">" + mdInline(h[2]) + "</h" + level + ">");
        i++;
        continue;
      }

      // horizontal rule
      if (/^\s{0,3}([-*_])(\s*\1){2,}\s*$/.test(line)) {
        out.push("<hr>");
        i++;
        continue;
      }

      // table
      if (line.indexOf("|") !== -1 && i + 1 < lines.length && isTableSep(lines[i + 1])) {
        const header = splitTableRow(line);
        const seps = splitTableRow(lines[i + 1]);
        const aligns = seps.map((c) => {
          const l = c.startsWith(":");
          const r = c.endsWith(":");
          return l && r ? "center" : r ? "right" : l ? "left" : "";
        });
        const rows = [];
        i += 2;
        while (i < lines.length && lines[i].indexOf("|") !== -1 && !isBlank(lines[i])) {
          rows.push(splitTableRow(lines[i]));
          i++;
        }
        let t = '<div class="md-table-wrap"><table class="md-table"><thead><tr>';
        header.forEach((c, idx) => {
          t += "<th" + (aligns[idx] ? ' style="text-align:' + aligns[idx] + '"' : "") + ">" + mdInline(c) + "</th>";
        });
        t += "</tr></thead><tbody>";
        rows.forEach((r) => {
          t += "<tr>";
          for (let c = 0; c < header.length; c++) {
            t += "<td" + (aligns[c] ? ' style="text-align:' + aligns[c] + '"' : "") + ">" + mdInline(r[c] || "") + "</td>";
          }
          t += "</tr>";
        });
        t += "</tbody></table></div>";
        out.push(t);
        continue;
      }

      // blockquote
      if (/^\s{0,3}>\s?/.test(line)) {
        const buf = [];
        while (i < lines.length && /^\s{0,3}>\s?/.test(lines[i])) {
          buf.push(lines[i].replace(/^\s{0,3}>\s?/, ""));
          i++;
        }
        out.push("<blockquote>" + renderMarkdown(buf.join("\n")) + "</blockquote>");
        continue;
      }

      // list (unordered / ordered)
      const listRe = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/;
      const lm = listRe.exec(line);
      if (lm) {
        const ordered = /\d/.test(lm[2]);
        const baseIndent = lm[1].length;
        let t = ordered ? "<ol>" : "<ul>";
        while (i < lines.length) {
          const m = listRe.exec(lines[i]);
          if (!m) break;
          if (m[1].length < baseIndent - 1) break;
          if (m[1].length > baseIndent + 3) {
            // nested item: keep as a sub-list on the current item
            t = t.replace(/<\/li>$/, "");
            t += (ordered ? "<ol>" : "<ul>") + "";
            while (i < lines.length) {
              const n = listRe.exec(lines[i]);
              if (!n || n[1].length <= baseIndent + 1) break;
              t += "<li>" + mdInline(n[3]) + "</li>";
              i++;
            }
            t += (ordered ? "</ol>" : "</ul>") + "</li>";
            continue;
          }
          let item = m[3];
          i++;
          // continuation lines (indented, non-list)
          while (i < lines.length && !isBlank(lines[i]) && indentOf(lines[i]) > baseIndent + 1 && !listRe.test(lines[i])) {
            item += " " + lines[i].trim();
            i++;
          }
          const task = /^\[([ xX])\]\s+(.*)$/.exec(item);
          if (task) {
            item = (task[1].toLowerCase() === "x" ? "☑ " : "☐ ") + task[2];
          }
          t += "<li>" + mdInline(item) + "</li>";
        }
        t += ordered ? "</ol>" : "</ul>";
        out.push(t);
        continue;
      }

      // paragraph: collect until blank line or block start
      const para = [];
      while (i < lines.length && !isBlank(lines[i])) {
        const l = lines[i];
        if (para.length && (/^\s{0,3}(#{1,6})\s+/.test(l) || /^\s*(```+|~~~+)/.test(l) || /^\s{0,3}>\s?/.test(l) || listRe.test(l))) break;
        if (para.length && l.indexOf("|") !== -1 && i + 1 < lines.length && isTableSep(lines[i + 1])) break;
        para.push(l.trim());
        i++;
      }
      out.push("<p>" + mdInline(para.join("\n")) + "</p>");
    }
    return out.join("\n");
  }

  /* ------------------------------------------------------- tab content */

  function pkgTabBarHtml(p, extra) {
    const depCount = extra.depCount;
    const verCount = extra.versionCount;
    const tab = extra.tab || "readme";
    const tabs = [
      ["readme", "Readme", null],
      ["code", "Code", null],
      ["compat", "Compatibility", null],
      ["deps", "Dependencies", depCount],
      ["versions", "Versions", verCount],
      ["downloads", "Downloads", null],
    ];
    let html = '<div class="pkg-tabs" role="tablist" aria-label="Package sections" id="pkgTabs">';
    tabs.forEach(([id, label, count]) => {
      const active = id === tab;
      html +=
        '<button class="pkg-tab' + (active ? " active" : "") + '" type="button" role="tab" aria-selected="' +
        (active ? "true" : "false") + '" data-pkg-tab="' + id + '">' +
        esc(label) +
        (count !== null && count !== undefined ? ' <span class="tab-count">(' + esc(count) + ")</span>" : "") +
        "</button>";
    });
    html += "</div>";
    return html;
  }

  function readmeTabHtml(p, extra) {
    if (p.source === "jsr") {
      return (
        '<div class="tab-empty"><p>README is not published on the npm-compatible registry for JSR packages.</p>' +
        '<p><a href="https://jsr.io/' + esc(p.name) + '" target="_blank" rel="noopener noreferrer">View docs on jsr.io ↗</a></p></div>'
      );
    }
    if (extra.readme) {
      return '<article class="readme markdown">' + renderMarkdown(extra.readme) + "</article>";
    }
    if (extra.packumentLoading && !extra.packument) {
      return '<p class="muted loading-dots">Loading README</p>';
    }
    if (extra.packument && !extra.packumentError && !extra.readmeLoading && !extra.readmeTried) {
      // The packument loaded without inline readme — the file fetch below will fill it in.
      return '<p class="muted loading-dots">Loading README</p>';
    }
    if (extra.packumentError) {
      return (
        '<div class="tab-empty"><p>Could not load the package manifest (' + esc(extra.packumentError) + ").</p>" +
        '<p><a href="https://www.npmjs.com/package/' + esc(p.name) + '" target="_blank" rel="noopener noreferrer">Open on npmjs.com ↗</a></p></div>'
      );
    }
    return (
      '<div class="tab-empty"><p>No README in this package.</p>' +
      '<p><a href="https://www.npmjs.com/package/' + esc(p.name) + '" target="_blank" rel="noopener noreferrer">Open on npmjs.com ↗</a></p></div>'
    );
  }

  function codeTabHtml(p, extra) {
    if (p.source === "jsr") {
      return (
        '<div class="tab-empty"><p>No file browser for <code>jsr:</code> packages.</p>' +
        '<p><a href="https://jsr.io/' + esc(p.name) + '" target="_blank" rel="noopener noreferrer">Browse on jsr.io ↗</a></p></div>'
      );
    }
    if (extra.codeError) {
      return (
        '<div class="tab-empty"><p>Could not load files (' + esc(extra.codeError) + ").</p>" +
        '<p><button class="btn btn-sm" type="button" data-code-retry>Retry</button></p></div>'
      );
    }
    if (!extra.codeFiles) {
      return '<p class="muted loading-dots">Loading file list</p>';
    }
    if (!extra.codeFiles.length) {
      return '<div class="tab-empty"><p>This package has no files to show.</p></div>';
    }

    if (extra.codeFile) {
      const f = extra.codeFiles.find((x) => x.path === extra.codeFile);
      let body;
      if (extra.codeTextError) {
        body = '<div class="tab-empty"><p>Could not load <code>' + esc(extra.codeFile) + "</code> (" + esc(extra.codeTextError) + ").</p></div>";
      } else if (extra.codeTextLoading || extra.codeText === null || extra.codeText === undefined) {
        body = '<p class="muted loading-dots">Loading ' + esc(extra.codeFile) + "</p>";
      } else {
        const lines = String(extra.codeText).split("\n");
        // strip a single trailing empty element from a trailing newline
        if (lines.length > 1 && lines[lines.length - 1] === "") lines.pop();
        const spans = lines
          .map((l) => '<span class="cl">' + esc(l) + "</span>")
          .join("");
        body =
          '<div class="code-block code-viewer"><pre class="code-src"><code>' + spans + "</code></pre>" +
          '<button class="copy-btn" type="button" data-copy aria-label="Copy file">Copy</button></div>' +
          (extra.codeTruncated ? '<p class="muted small">Showing the first 400 KB of this file.</p>' : "");
      }
      return (
        '<div class="code-toolbar">' +
        '<button class="btn btn-sm" type="button" data-code-back>← Files</button>' +
        '<span class="code-path mono">' + esc(extra.codeFile) + "</span>" +
        (f ? '<span class="code-size muted small">' + esc(fmtBytes(f.size)) + "</span>" : "") +
        '</div>' + body
      );
    }

    const sorted = extra.codeFiles.slice().sort((a, b) => String(a.path).localeCompare(String(b.path)));
    const limit = 400;
    let html = '<div class="code-files-head muted small">' + sorted.length + " file" + (sorted.length === 1 ? "" : "s") + "</div>";
    html += '<ul class="code-files">';
    sorted.slice(0, limit).forEach((f) => {
      html +=
        '<li><button class="code-file" type="button" data-code-file="' + esc(f.path) + '">' +
        '<span class="code-file-name mono">' + esc(f.path.replace(/^\//, "")) + "</span>" +
        '<span class="code-file-size muted">' + esc(fmtBytes(f.size)) + "</span></button></li>";
    });
    html += "</ul>";
    if (sorted.length > limit) {
      html += '<p class="muted small">Showing ' + limit + " of " + sorted.length + " files.</p>";
    }
    return html;
  }

  function compatTabHtml(p, extra) {
    const reasons = Array.isArray(p.nativeReasons) ? p.nativeReasons : [];
    const alts = Array.isArray(p.alternatives) ? p.alternatives : [];
    const hints = Array.isArray(p.hints) ? p.hints : [];
    const hard = Object.keys(p.hardImports || {});
    const shim = Object.keys(p.shimImports || {});
    const globals = Object.keys(p.globals || {});

    if (p.verdict === "UNCHECKED") {
      const st = extra.liveState || "idle"; // idle | running | error
      const sizeBits = [];
      if (p.tarballSize) sizeBits.push(fmtBytes(p.tarballSize) + " unpacked");
      if (p.fileCount) sizeBits.push(p.fileCount + " files");
      const sizeNote = sizeBits.length
        ? "Approx. " + esc(sizeBits.join(" · ")) + ". "
        : "";
      let html =         '<div class="compat-banner unchecked"><span class="verdict verdict-unchecked verdict-lg">UNCHECKED</span>' +
        "<p>Not in the local index. Nothing downloaded yet.</p></div>";
      if (st === "running") {
        html +=
          '<div class="livecheck-box"><p class="loading-dots">Downloading the tarball and scanning it</p>' +
          '<p class="muted small">' + sizeNote + "This runs in your browser and can take a few seconds.</p></div>";
      } else if (st === "error") {
        html +=
          '<div class="livecheck-box bad"><p><strong>Live check failed.</strong> ' + esc(extra.liveError || "Network error") + "</p>" +
          '<p class="muted small">' + sizeNote + "Nothing is downloaded until you retry.</p>" +
          '<button class="btn btn-sm" type="button" data-live-check>Retry live check</button></div>';
      } else {
        html +=
          '<div class="livecheck-box"><p>Checks the published tarball in your browser. ' + sizeNote + "Nothing is downloaded until you press the button.</p>" +
          '<button class="btn btn-sm btn-primary" type="button" data-live-check>Run live check</button>' +
          '<p class="muted small">The result is saved in localStorage.</p></div>';
      }
      return html;
    }

    if (p.verdict === "NATIVE") {
      return (
        '<div class="compat-banner good"><span class="verdict verdict-native verdict-lg">NATIVE</span>' +
        "<p>Works out of the box. No shims required.</p></div>" +
        (p.note ? '<div class="doc-callout warn"><p>' + esc(p.note) + "</p></div>" : "")
      );
    }

    if (p.verdict === "NEEDS_SHIM") {
      const required = shim.concat(globals);
      let details = '<div class="kv-grid">';
      details += kvRow("Shim imports", shim.length ? mapBadges(p.shimImports, "warn") : '<span class="kv-none">none</span>');
      details += kvRow("Node globals", globals.length ? mapBadges(p.globals, "warn") : '<span class="kv-none">none</span>');
      details += kvRow(
        "Module format",
        '<span class="kv-badge">' + (p.cjs ? "CommonJS" : "ESM") + "</span>" +
          (p.esm === false ? '<span class="kv-badge bad">no ESM entry</span>' : "") +
          (p.scannedFiles !== undefined ? '<span class="kv-badge">' + esc(p.scannedFiles) + " files scanned</span>" : "")
      );
      details += "</div>";
      if (required.length) {
        details +=
          '<p class="muted small" style="margin-top:8px">Required shims: <span class="mono">' + esc(required.join(", ")) + "</span></p>";
      }
      return (
        '<div class="compat-banner warn"><span class="verdict verdict-shim verdict-lg">NEEDS_SHIM</span>' +
        "<p>Works with built-in shims.</p></div>" +
        (p.note ? '<div class="doc-callout warn"><p>' + esc(p.note) + "</p></div>" : "") +
        '<details class="compat-more"><summary>More details</summary>' +
        '<p class="muted small">' + (required.length ? "Shims are injected lazily only when imported." : "CommonJS/ESM interop only; no Node built-ins or globals detected.") + "</p>" +
        details +
        "</details>"
      );
    }

    if (p.verdict === "INCOMPATIBLE") {
      const blocked = reasons.slice();
      hard.forEach((h) => {
        if (!blocked.some((r) => r.includes(h))) blocked.push("hard Node-only built-in: " + h);
      });
      if (p.error) blocked.push(p.error);
      let html = '<div class="compat-banner bad"><span class="verdict verdict-bad verdict-lg">INCOMPATIBLE</span>' +
        "<p>Needs a native addon or Node-only APIs that txiki.js does not provide.</p></div>";
      if (blocked.length) {
        html +=
          '<div class="alt-block bad"><h3>Why it is blocked</h3><ul class="reason-list">' +
          blocked.map((r) => "<li>" + esc(r) + "</li>").join("") +
          "</ul></div>";
      }
      if (alts.length || hints.length) {
        html += '<div class="alt-block good"><h3>Alternatives</h3>';
        alts.forEach((a) => {
          html +=
            '<div class="alt-row">' + altChipHtml(a) +
            (a.why ? '<span class="alt-why">' + esc(a.why) + "</span>" : "") + "</div>";
        });
        hints.forEach((h) => {
          html += '<div class="alt-why">' + esc(h) + "</div>";
        });
        html += "</div>";
      }
      return html;
    }

    if (p.verdict === "ERROR") {
      const st = extra.liveState || "idle";
      let html = '<div class="compat-banner"><span class="verdict verdict-error verdict-lg">ERROR</span>' +
        "<p>The recorded check did not finish: " + esc(p.error || reasons[0] || "unknown error") + "</p></div>";
      if (st === "running") {
        html += '<div class="livecheck-box"><p class="loading-dots">Downloading the tarball and scanning it</p></div>';
      } else if (st === "error") {
        html += '<div class="livecheck-box bad"><p><strong>Live check failed.</strong> ' + esc(extra.liveError || "Network error") + "</p>" +
          '<button class="btn btn-sm" type="button" data-live-check>Retry live check</button></div>';
      } else {
        html += '<div class="livecheck-box"><p>Check the latest tarball in your browser. The result is saved locally.</p>' +
          '<button class="btn btn-sm" type="button" data-live-check>Run live check</button></div>';
      }
      return html;
    }

    return '<div class="compat-banner"><span class="verdict">' + esc(p.verdict || "UNKNOWN") + "</span><p>No verdict recorded.</p></div>";
  }

  function depNameLink(name) {
    const raw = String(name || "");
    // JSR packages appear as @jsr/<scope>__<name> on the npm-compatible registry
    const jm = /^@jsr\/([a-z0-9._-]+)__([a-z0-9._-]+)$/i.exec(raw);
    if (jm) {
      const spec = "jsr:@" + jm[1] + "/" + jm[2];
      return { spec, label: spec };
    }
    return { spec: raw, label: raw };
  }

  function depsTabHtml(p, extra) {
    if (extra.packumentLoading && !extra.packument) {
      return '<p class="muted loading-dots">Loading dependencies</p>';
    }
    if (extra.packumentError && !extra.deps) {
      return '<div class="tab-empty"><p>Could not load the manifest (' + esc(extra.packumentError) + ").</p></div>";
    }
    const deps = (extra.deps && extra.deps.dependencies) || {};
    const opt = (extra.deps && extra.deps.optionalDependencies) || {};
    const peer = (extra.deps && extra.deps.peerDependencies) || {};

    const section = (title, obj, cls) => {
      const entries = Object.entries(obj).sort((a, b) => a[0].localeCompare(b[0]));
      if (!entries.length) return "";
      return (
        '<div class="deps-group"><h3 class="deps-title">' + esc(title) + ' <span class="tab-count">(' + entries.length + ")</span></h3>" +
        '<div class="dep-list">' +
        entries
          .map(([name, range]) => {
            const link = depNameLink(name);
            return (
              '<div class="dep-row' + (cls ? " " + cls : "") + '">' +
              '<a class="dep-name mono" href="#/pkg/' + encodeURIComponent(link.spec) + '">' + esc(link.label) + "</a>" +
              '<span class="dep-range mono">' + esc(range) + "</span></div>"
            );
          })
          .join("") +
        "</div></div>"
      );
    };

    let html = section("dependencies", deps) + section("optionalDependencies", opt) + section("peerDependencies", peer);
    if (!html) {
      html = '<div class="tab-empty"><p>No dependencies listed in the manifest.</p></div>';
    }
    return html;
  }

  function versionRowsHtml(p, names, time, tagByVersion, limit) {
    return names
      .slice(0, limit)
      .map((v) => {
        const date = time[v] ? new Date(time[v]).toISOString().slice(0, 10) : "";
        const tagsFor = tagByVersion[v] || [];
        return (
          "<tr" + (v === p.version ? ' class="current"' : "") + ">" +
          '<td class="mono">v' + esc(v) + (v === p.version ? ' <span class="cur-tag">current</span>' : "") + "</td>" +
          '<td class="mono">' + esc(date) + "</td>" +
          "<td>" +
          (tagsFor.length
            ? tagsFor.map((t) => '<span class="tag-chip small">' + esc(t) + "</span>").join(" ")
            : '<span class="kv-none">—</span>') +
          "</td></tr>"
        );
      })
      .join("");
  }

  function versionsTabHtml(p, extra) {
    if (extra.packumentError) {
      return '<div class="doc-callout warn"><p>Could not load version history: ' + esc(extra.packumentError) + ".</p></div>";
    }
    if (!extra.packument) {
      return '<p class="muted loading-dots">Loading versions</p>';
    }
    const versions = extra.packument.versions || {};
    const tags = extra.packument["dist-tags"] || {};
    const tagByVersion = {};
    Object.entries(tags).forEach(([tag, ver]) => {
      if (!tagByVersion[ver]) tagByVersion[ver] = [];
      tagByVersion[ver].push(tag);
    });
    const time = extra.packument.time || {};
    const names = Object.keys(versions).sort((a, b) => cmpSemver(b, a));
    if (!names.length) return '<div class="tab-empty"><p>No version history published.</p></div>';
    const limit = Math.min(names.length, extra.versionsLimit || VERSION_PAGE);
    let html = "";
    html +=
      '<div class="tag-row">' +
      Object.entries(tags)
        .map(([tag, ver]) => '<span class="tag-chip"><span class="tag-name">' + esc(tag) + "</span> v" + esc(ver) + "</span>")
        .join("") +
      "</div>";
    html +=
      '<div class="ver-table-wrap"><table class="doc-table ver-table"><thead><tr><th>Version</th><th>Published</th><th>Tags</th></tr></thead><tbody>' +
      versionRowsHtml(p, names, time, tagByVersion, limit) +
      "</tbody></table></div>";
    if (limit < names.length) {
      html +=
        '<button class="btn btn-sm more-btn" type="button" data-versions-more>Show ' +
        Math.min(VERSION_PAGE, names.length - limit) + " more of " + names.length + "</button>";
    }
    return html;
  }

  function fmtNum(n) {
    if (n === null || n === undefined || !Number.isFinite(n)) return "—";
    if (n >= 1e9) return (n / 1e9).toFixed(2).replace(/\.00$/, "") + "B";
    if (n >= 1e6) return (n / 1e6).toFixed(2).replace(/\.00$/, "") + "M";
    if (n >= 1e3) return (n / 1e3).toFixed(1).replace(/\.0$/, "") + "k";
    return String(Math.round(n));
  }

  function downloadChartSvg(points, uid) {
    if (!points.length) return "";
    const W = 860;
    const H = 280;
    const padL = 58;
    const padR = 18;
    const padT = 18;
    const padB = 34;
    const iw = W - padL - padR;
    const ih = H - padT - padB;
    const counts = points.map((pt) => pt.downloads);
    const rawMax = Math.max.apply(null, counts) || 1;
    const exp = Math.floor(Math.log10(rawMax));
    const base = Math.pow(10, exp);
    const frac = rawMax / base;
    const niceMax = (frac <= 1 ? 1 : frac <= 2 ? 2 : frac <= 5 ? 5 : 10) * base;
    const n = points.length;
    const x = (i) => padL + (n === 1 ? iw / 2 : (i / (n - 1)) * iw);
    const y = (v) => padT + ih - (v / niceMax) * ih;

    const gridLines = 4;
    let grid = "";
    for (let i = 0; i <= gridLines; i++) {
      const val = (niceMax / gridLines) * i;
      const yy = y(val);
      grid +=
        '<line x1="' + padL + '" y1="' + yy.toFixed(1) + '" x2="' + (W - padR) + '" y2="' + yy.toFixed(1) + '" class="chart-grid"/>' +
        '<text x="' + (padL - 8) + '" y="' + (yy + 3.5).toFixed(1) + '" text-anchor="end" class="chart-axis">' + fmtNum(val) + "</text>";
    }

    const path = points.map((pt, i) => (i === 0 ? "M" : "L") + x(i).toFixed(1) + " " + y(pt.downloads).toFixed(1)).join(" ");
    const area =
      path + " L" + x(n - 1).toFixed(1) + " " + (padT + ih).toFixed(1) + " L" + x(0).toFixed(1) + " " + (padT + ih).toFixed(1) + " Z";

    const labelIdx = [0, Math.floor((n - 1) / 2), n - 1].filter((v, i, a) => a.indexOf(v) === i);
    const xLabels = labelIdx
      .map((i) => {
        const d = new Date(points[i].day + "T00:00:00Z");
        const label = d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
        return (
          '<text x="' + x(i).toFixed(1) + '" y="' + (H - 10) + '" text-anchor="' +
          (i === 0 ? "start" : i === n - 1 ? "end" : "middle") + '" class="chart-axis">' + esc(label) + "</text>"
        );
      })
      .join("");

    let dots = "";
    points.forEach((pt, i) => {
      const isLast = i === n - 1;
      if (n > 45 && i % 7 !== 0 && !isLast) return;
      dots +=
        '<circle cx="' + x(i).toFixed(1) + '" cy="' + y(pt.downloads).toFixed(1) + '" r="' +
        (isLast ? 3.5 : 2) + '" class="chart-dot"><title>' +
        esc(pt.day + ": " + pt.downloads.toLocaleString() + " downloads") + "</title></circle>";
    });

    return (
      '<svg class="dl-chart" viewBox="0 0 ' + W + " " + H + '" role="img" aria-label="Daily npm downloads over time" preserveAspectRatio="xMidYMid meet">' +
      '<defs><linearGradient id="' + uid + '" x1="0" y1="0" x2="0" y2="1">' +
      '<stop offset="0%" stop-color="var(--accent)" stop-opacity="0.35"/>' +
      '<stop offset="100%" stop-color="var(--accent)" stop-opacity="0"/>' +
      "</linearGradient></defs>" + grid +
      '<path d="' + area + '" fill="url(#' + uid + ')" class="chart-area"/>' +
      '<path d="' + path + '" class="chart-line"/>' + dots + xLabels + "</svg>"
    );
  }

  function downloadsTabHtml(p, extra) {
    const dl = extra.downloads;
    const error = extra.downloadsError;
    const loading = extra.downloadsLoading;
    if (p.source === "jsr" || p.source === "esm.sh") {
      return (
        '<div class="tab-empty"><p>Stats unavailable. The npm downloads API does not cover <code>' +
        esc(p.source === "jsr" ? "jsr:" : "esm:") + "</code> packages.</p></div>"
      );
    }
    if (error) {
      return (
        '<div class="doc-callout warn"><p>Stats unavailable' + (error ? " (" + esc(error) + ")" : "") +
        '. See <a href="https://www.npmjs.com/package/' +
        esc(p.name) + '" target="_blank" rel="noopener noreferrer">npmjs.com</a>.</p></div>'
      );
    }
    if (loading || !dl) {
      if (!extra.downloadsRequested) return '<p class="muted loading-dots">Loading download stats</p>';
      if (loading) return '<p class="muted loading-dots">Loading download stats</p>';
    }
    if (!dl || !Array.isArray(dl.downloads)) {
      return '<div class="tab-empty"><p>Stats unavailable.</p></div>';
    }
    const points = dl.downloads
      .filter((d) => d && typeof d.downloads === "number" && /^\d{4}-\d{2}-\d{2}$/.test(d.day || ""))
      .map((d) => ({ day: d.day, downloads: d.downloads }));
    if (!points.length) {
      return '<div class="tab-empty"><p>Stats unavailable: the npm downloads API returned no data for this package.</p></div>';
    }
    const total = points.reduce((a, x) => a + x.downloads, 0);
    const avg = total / points.length;
    let peak = points[0];
    let low = points[0];
    points.forEach((pt) => {
      if (pt.downloads > peak.downloads) peak = pt;
      if (pt.downloads < low.downloads) low = pt;
    });
    const last = points[points.length - 1];
    const uid = "dlgrad-" + String(p.name).replace(/[^a-z0-9]/gi, "_") + "-" + points.length;
    return (
      '<p class="section-sub">Daily npm downloads for <code>' + esc(p.name) +
      "</code> over the last year, from <code>api.npmjs.org</code>.</p>" +
      '<div class="dl-stats">' +
      '<div class="dl-stat"><span class="num">' + fmtNum(total) + '</span><span class="lbl">Last 12 months</span></div>' +
      '<div class="dl-stat"><span class="num">' + fmtNum(avg) + '</span><span class="lbl">Daily average</span></div>' +
      '<div class="dl-stat"><span class="num">' + fmtNum(peak.downloads) + '</span><span class="lbl">Peak · ' + esc(peak.day) + "</span></div>" +
      '<div class="dl-stat"><span class="num">' + fmtNum(last.downloads) + '</span><span class="lbl">Latest · ' + esc(last.day) + "</span></div>" +
      "</div>" +
      '<div class="chart-wrap">' + downloadChartSvg(points, uid) + "</div>" +
      '<p class="muted chart-note">Range ' + esc(dl.start || points[0].day) + " → " + esc(dl.end || last.day) +
      " · low " + fmtNum(low.downloads) + " on " + esc(low.day) + "</p>"
    );
  }

  function pkgTabBodyHtml(p, extra) {
    const tab = extra.tab || "readme";
    if (tab === "code") return codeTabHtml(p, extra);
    if (tab === "compat") return compatTabHtml(p, extra);
    if (tab === "deps") return depsTabHtml(p, extra);
    if (tab === "versions") return versionsTabHtml(p, extra);
    if (tab === "downloads") return downloadsTabHtml(p, extra);
    return readmeTabHtml(p, extra);
  }

  function packagePageHtml(p, key, extra) {
    let html = '<div class="pkg-head">' + packageHeadHtml(p) + "</div>";
    html += pkgTabBarHtml(p, extra);
    html += '<div class="pkg-layout">';
    html += '<div class="pkg-main"><div class="pkg-tab-body" id="pkgTabBody">' + pkgTabBodyHtml(p, extra) + "</div></div>";
    html += packageSideHtml(p);
    html += "</div>";
    return html;
  }

  /* ------------------------------------------------------ package route */

  function pkgMetaName(p) {
    if (p.source === "jsr") {
      const m = /^@([^/]+)\/(.+)$/.exec(p.name);
      return m ? "@jsr/" + m[1] + "__" + m[2] : p.name;
    }
    return p.name;
  }

  function pkgMetaUrl(p) {
    if (p.source === "jsr") return "https://npm.jsr.io/" + pkgMetaName(p).replace("/", "%2f");
    return NPM_REGISTRY + "/" + p.name.replace("/", "%2f");
  }

  const pkgMetaCache = new Map();

  async function fetchPkgMeta(p) {
    const key = (p.source === "jsr" ? "jsr:" : "npm:") + p.name + "@" + (p.version || "latest");
    if (pkgMetaCache.has(key)) return pkgMetaCache.get(key);

    if (p.source === "jsr") {
      const res = await fetch(pkgMetaUrl(p), { headers: { accept: "application/json" } });
      if (!res.ok) throw new Error("registry responded with HTTP " + res.status);
      const doc = await res.json();
      pkgMetaCache.set(key, doc);
      return doc;
    }

    if (p.source === "esm.sh") {
      // esm.sh bundles map back to the npm package; use the npm metadata below.
    }

    // Unindexed npm packages: avoid the multi-megabyte full packument. The
    // /<pkg>/latest manifest is a few KB, jsDelivr's versions endpoint gives the
    // version list + dist-tags, and the README is a single file fetch.
    if (!p._fromIndex) {
      const [latestRes, jdRes] = await Promise.all([
        withTimeout(fetch(NPM_REGISTRY + "/" + p.name.replace("/", "%2f") + "/latest", { headers: { accept: "application/json" } }), LIVE_TIMEOUT_MS, "registry metadata"),
        withTimeout(fetch("https://data.jsdelivr.com/v1/packages/npm/" + p.name.replace("/", "%2f"), { headers: { accept: "application/json" } }), LIVE_TIMEOUT_MS, "version list").catch(() => null),
      ]);
      if (!latestRes.ok) throw new Error("registry responded with HTTP " + latestRes.status);
      const latest = await latestRes.json();
      const versions = {};
      versions[latest.version] = latest;
      const tags = { latest: latest.version };
      if (jdRes && jdRes.ok) {
        try {
          const jd = await jdRes.json();
          Object.assign(tags, jd.tags || {});
          for (const v of jd.versions || []) {
            if (!versions[v]) versions[v] = { version: v };
          }
        } catch (e) {
          // jsDelivr version list is best-effort
        }
      }
      const doc = {
        name: p.name,
        "dist-tags": tags,
        versions,
        readme: "",
        time: {},
        _lite: true,
      };
      pkgMetaCache.set(key, doc);
      return doc;
    }

    const res = await fetch(pkgMetaUrl(p), { headers: { accept: "application/json" } });
    if (!res.ok) throw new Error("registry responded with HTTP " + res.status);
    const doc = await res.json();
    pkgMetaCache.set(key, doc);
    return doc;
  }

  // Find the README file name from the jsDelivr file list (case varies by package:
  // README.md, Readme.md, readme.md, ...) and fetch it — avoids 404 probes.
  async function fetchReadmeFor(p, version) {
    if (p.source === "jsr") return "";
    const base = p.name + "@" + (version || p.version || "latest");
    try {
      const metaRes = await withTimeout(
        fetch("https://data.jsdelivr.com/v1/packages/npm/" + base + "?structure=flat", { headers: { accept: "application/json" } }),
        10000,
        "readme lookup"
      );
      if (metaRes.ok) {
        const doc = await metaRes.json();
        const hit = (doc.files || []).find((f) => /^\/(README|Readme|readme)(\.(md|markdown|txt))?$/i.test(f.name || ""));
        if (hit) {
          const res = await fetch("https://cdn.jsdelivr.net/npm/" + base + hit.name);
          if (res.ok) return await res.text();
        }
        return "";
      }
    } catch (e) {
      // fall through to direct guesses
    }
    for (const f of ["README.md", "readme.md", "Readme.md"]) {
      try {
        const res = await fetch("https://cdn.jsdelivr.net/npm/" + base + "/" + f);
        if (res.ok) {
          const t = await res.text();
          if (t && !/^Cannot find/i.test(t)) return t;
        }
      } catch (e) {
        break;
      }
    }
    return "";
  }

  function applyPkgMeta(p, extra, pack) {
    extra.packument = pack;
    extra.packumentLoading = false;
    extra.packumentError = null;
    const versions = (pack && pack.versions) || {};
    const tags = (pack && pack["dist-tags"]) || {};
    const manifest = versions[p.version] || versions[tags.latest] || null;
    extra.deps = manifest
      ? {
          dependencies: manifest.dependencies || {},
          optionalDependencies: manifest.optionalDependencies || {},
          peerDependencies: manifest.peerDependencies || {},
        }
      : { dependencies: {}, optionalDependencies: {}, peerDependencies: {} };
    extra.depCount =
      Object.keys(extra.deps.dependencies).length +
      Object.keys(extra.deps.optionalDependencies).length +
      Object.keys(extra.deps.peerDependencies).length;
    extra.versionCount = Object.keys(versions).length;
    extra.readme =
      (pack && typeof pack.readme === "string" && pack.readme) ||
      (manifest && typeof manifest.readme === "string" && manifest.readme) ||
      "";
    const latestManifest = versions[tags.latest] || manifest;
    const desc = (latestManifest && latestManifest.description) || (pack && pack.description);
    if (!p.description && desc) p.description = desc;
    if (!p.license) {
      const lic = (latestManifest && latestManifest.license) || (pack && pack.license);
      if (lic) p.license = typeof lic === "string" ? lic : lic.type || "";
    }
    if (!p.repository) {
      const repo = (latestManifest && latestManifest.repository) || (pack && pack.repository);
      if (repo) p.repository = typeof repo === "string" ? repo : repo.url || "";
    }
    if (!p.homepage) {
      const hp = (latestManifest && latestManifest.homepage) || (pack && pack.homepage);
      if (hp) p.homepage = hp;
    }
    // Version + tarball size info (used by the "Run live check" size hint).
    if (!p.version && tags.latest) p.version = tags.latest;
    if (latestManifest && latestManifest.dist) {
      p.tarballSize = p.tarballSize || latestManifest.dist.unpackedSize || null;
      p.fileCount = p.fileCount || latestManifest.dist.fileCount || null;
    }
  }

  function loadPkgMeta(p, key, extra) {
    if (extra.packument || extra.packumentLoading) return;
    extra.packumentLoading = true;
    fetchPkgMeta(p)
      .then(async (pack) => {
        applyPkgMeta(p, extra, pack);
        const view = $("#view-package");
        if (view && view._pkgExtra) view._pkgExtra.sideRendered = false;
        refreshPkgTab(key);
        if (!extra.readme) {
          extra.readmeLoading = true;
          const fallback = await fetchReadmeFor(p, p.version);
          extra.readmeLoading = false;
          extra.readmeTried = true;
          if (fallback) extra.readme = fallback;
          refreshPkgTab(key);
        }
      })
      .catch((e) => {
        extra.packumentLoading = false;
        extra.packumentError = e && e.message ? e.message : String(e);
        refreshPkgTab(key);
      });
  }

  async function loadCodeFiles(p, key, extra) {
    if (extra.codeFiles || extra.codeLoading) return;
    if (p.source === "jsr" || p.source === "esm.sh") {
      extra.codeFiles = [];
      return;
    }
    extra.codeLoading = true;
    extra.codeError = null;
    const base = p.name + "@" + (p.version || "latest");
    const fromUnpkg = async () => {
      const res = await fetch("https://unpkg.com/" + base + "/?meta", { headers: { accept: "application/json" } });
      if (!res.ok) throw new Error("unpkg HTTP " + res.status);
      const doc = await res.json();
      const files = (doc.files || [])
        .filter((f) => f && f.path)
        .map((f) => ({ path: f.path, size: f.size || 0, url: "https://unpkg.com/" + base + f.path }));
      if (!files.length) throw new Error("no files");
      return files;
    };
    const fromJsdelivr = async () => {
      const res = await fetch("https://data.jsdelivr.com/v1/packages/npm/" + base + "?structure=flat");
      if (!res.ok) throw new Error("jsDelivr HTTP " + res.status);
      const doc = await res.json();
      const files = (doc.files || [])
        .filter((f) => f && f.name)
        .map((f) => ({ path: f.name, size: f.size || 0, url: "https://cdn.jsdelivr.net/npm/" + base + f.name }));
      if (!files.length) throw new Error("no files");
      return files;
    };
    try {
      extra.codeFiles = await fromUnpkg();
    } catch (e1) {
      try {
        extra.codeFiles = await fromJsdelivr();
      } catch (e2) {
        extra.codeError = (e2 && e2.message) || "network error";
      }
    }
    extra.codeLoading = false;
    refreshPkgTab(key);
  }

  async function loadCodeText(p, key, extra, path) {
    const file = (extra.codeFiles || []).find((f) => f.path === path);
    if (!file) {
      extra.codeTextError = "file not found";
      return;
    }
    extra.codeFile = path;
    extra.codeText = null;
    extra.codeTextLoading = true;
    extra.codeTextError = null;
    extra.codeTruncated = false;
    refreshPkgTab(key);
    const base = p.name + "@" + (p.version || "latest");
    const tryFetch = async (url) => {
      const res = await fetch(url);
      if (!res.ok) throw new Error("HTTP " + res.status);
      return await res.text();
    };
    try {
      let text;
      try {
        text = await tryFetch(file.url);
      } catch (e1) {
        // fallback CDN
        const alt = /unpkg\.com/.test(file.url)
          ? "https://cdn.jsdelivr.net/npm/" + base + file.path
          : "https://unpkg.com/" + base + file.path;
        text = await tryFetch(alt);
      }
      const MAX = 400 * 1024;
      if (text.length > MAX) {
        text = text.slice(0, MAX);
        extra.codeTruncated = true;
      }
      extra.codeText = text;
    } catch (e) {
      extra.codeTextError = (e && e.message) || "network error";
    }
    extra.codeTextLoading = false;
    refreshPkgTab(key);
  }

  function loadDownloads(p, key, extra) {
    if (extra.downloads || extra.downloadsRequested) return;
    if (p.source !== "npm") return;
    if (!p.name) return;
    extra.downloadsRequested = true;
    extra.downloadsLoading = true;
    extra.downloadsError = null;
    const dseq = ++state.downloadsSeq;
    fetchDownloadsRange(p.name, "last-year")
      .then((dl) => {
        if (dseq !== state.downloadsSeq) return;
        extra.downloads = dl;
        extra.downloadsLoading = false;
        refreshPkgTab(key);
      })
      .catch((e) => {
        if (dseq !== state.downloadsSeq) return;
        extra.downloadsError = (e && e.message) || String(e);
        extra.downloadsLoading = false;
        refreshPkgTab(key);
      });
  }

  function ensurePkgTabData(p, key, extra, tab) {
    if (tab === "code") loadCodeFiles(p, key, extra);
    if (tab === "downloads") loadDownloads(p, key, extra);
    if ((tab === "readme" || tab === "deps" || tab === "versions" || tab === "compat") && !extra.packument && !extra.packumentLoading && !extra.packumentError) {
      loadPkgMeta(p, key, extra);
    }
  }

  function refreshPkgTab(key) {
    const view = $("#view-package");
    const info = view && view._pkgExtra;
    if (!info || info.key !== key) return;
    if (!view.classList.contains("active")) return;
    const body = $("#pkgTabBody");
    if (body) body.innerHTML = pkgTabBodyHtml(info.pkg, info.extra);
    const tabs = $("#pkgTabs");
    if (tabs) tabs.outerHTML = pkgTabBarHtml(info.pkg, info.extra);
    // Packument enrichment can add a description or license after first paint.
    if (!info.sideRendered) {
      const side = $(".pkg-side", view);
      if (side) side.outerHTML = packageSideHtml(info.pkg);
      const head = $(".pkg-head", view);
      if (head) head.innerHTML = packageHeadHtml(info.pkg);
      info.sideRendered = true;
    }
  }

  // Look up a previously saved live-check result for this spec. Never downloads.
  function findStoredCheck(spec) {
    const parsed = parseSpecString(spec);
    if (!parsed) return null;
    const src = parsed.source === "esm" ? "esm" : parsed.source || "npm";
    const prefix = src === "jsr" ? "jsr:" : src === "esm" ? "esm:" : "";
    const base = prefix + parsed.name + "@";
    const wanted = [];
    if (parsed.range && /^\d+\.\d+\.\d+/.test(parsed.range)) wanted.push(base + parsed.range);
    wanted.push(base + "latest");
    if (parsed.range && parsed.range !== "latest") wanted.push(base + parsed.range);

    // Exact candidates first.
    for (const key of wanted) {
      const hit = readStoredCheck(key);
      if (hit) return hit.pkg;
    }
    // Otherwise scan localStorage for any version of this package; newest wins.
    let best = null;
    let keys = [];
    try {
      keys = Object.keys(window.localStorage);
    } catch (e) {
      keys = [];
    }
    for (const raw of keys) {
      if (!raw.startsWith(LS_PREFIX)) continue;
      const key = raw.slice(LS_PREFIX.length);
      if (!key.startsWith(base)) continue;
      const hit = readStoredCheck(key);
      if (!hit || !hit.pkg) continue;
      if (!best || (hit.pkg.checkedAt || 0) > (best.checkedAt || 0)) best = hit.pkg;
    }
    return best;
  }

  // User pressed "Run live check": download + scan, then store in localStorage.
  async function startLiveCheckForInfo(info) {
    if (!info || info.extra.liveState === "running") return;
    info.extra.liveState = "running";
    info.extra.liveError = null;
    refreshPkgTab(info.key);
    try {
      const parsed = parseSpecString(info.spec) || { name: info.pkg.name, source: "npm" };
      // Bypass the in-memory result cache so a retry actually re-fetches.
      state.liveCache.delete(liveKey(info.spec));
      const pkg = await runLiveCheck(info.spec);
      // Replace the placeholder package with the scanned result.
      info.pkg = Object.assign({}, info.pkg, pkg, {
        description: info.pkg.description || pkg.description || "",
        license: info.pkg.license || pkg.license || "",
        repository: info.pkg.repository || pkg.repository || "",
        homepage: info.pkg.homepage || pkg.homepage || "",
        tarballSize: info.pkg.tarballSize || pkg.tarballSize || null,
        fileCount: info.pkg.fileCount || pkg.fileCount || null,
      });
      info.extra.liveState = "idle";
      info.extra.tab = "compat";
      info.extra.packument = info.extra.packument || null;
      // Persist under the version-aware key
      const key = checkCacheKey(parsed, pkg.version);
      writeStoredCheck(key, info.pkg);
      info.key = specFor(info.pkg);
      info.sideRendered = false;
      state.packageSeq++;
      refreshPkgTab(info.key);
      // Refresh tab labels / counts after a fresh scan, and load metadata
      // (readme/versions/deps) if it had not been fetched yet.
      const tabs = $("#pkgTabs");
      if (tabs) tabs.outerHTML = pkgTabBarHtml(info.pkg, info.extra);
      if (!info.extra.packument) loadPkgMeta(info.pkg, info.key, info.extra);
    } catch (e) {
      info.extra.liveState = "error";
      info.extra.liveError = (e && e.message) || String(e);
      refreshPkgTab(info.key);
    }
  }

  function setPkgTab(tab) {
    const view = $("#view-package");
    const info = view && view._pkgExtra;
    if (!info) return;
    const t = PKG_TABS.includes(tab) ? tab : "readme";
    info.extra.tab = t;
    if (t === "versions" && !info.extra.versionsLimit) info.extra.versionsLimit = VERSION_PAGE;
    ensurePkgTabData(info.pkg, info.key, info.extra, t);
    refreshPkgTab(info.key);
    try {
      history.replaceState(null, "", pkgHash(info.spec, t));
    } catch (e) {
      // ignore
    }
  }

  async function loadPackagePage(spec, tab) {
    const view = $("#view-package");
    const body = $("#packageBody");
    if (!view || !body) return;
    const activeTab = PKG_TABS.includes(tab) ? tab : "readme";

    // Reuse an already loaded package (tab change / back-forward) without refetching.
    const existing = view._pkgExtra;
    if (existing && existing.spec === spec && existing.pkg && existing.extra) {
      existing.extra.tab = activeTab;
      body.innerHTML = packagePageHtml(existing.pkg, existing.key, existing.extra);
      ensurePkgTabData(existing.pkg, existing.key, existing.extra, activeTab);
      return;
    }

    const seq = ++state.packageSeq;
    const parsed = parseSpecString(spec);

    if (!parsed) {
      body.innerHTML =
        '<div class="pkg-page"><a class="back-link" href="#/registry">← Registry</a>' +
        '<div class="empty-state show" style="margin-top:20px"><h3>Not a valid package name</h3>' +
        "<p>" + esc(spec) + ' does not look like an npm package, <code>jsr:@scope/pkg</code>, or <code>esm:pkg</code>.</p>' +
        '<div class="btn-row" style="justify-content:center"><a class="btn btn-sm btn-primary" href="#/registry">Browse the registry</a></div></div></div>';
      return;
    }

    // 1) Local index (docs/data/packages.json) — already loaded, zero extra request.
    let p = findPkg(spec);
    if (p) p._fromIndex = true;

    // 2) localStorage cache (txpm:check:<spec>@<version>) — never scanned twice.
    if (!p) {
      const stored = findStoredCheck(spec);
      if (stored) {
        p = normalizePkg(stored);
        p._fromCache = true;
      }
    }

    // 3) Not indexed and not cached: show metadata right away, verdict UNCHECKED.
    //    The tarball is NOT downloaded until the user presses "Run live check".
    let isUnchecked = false;
    if (!p) {
      isUnchecked = true;
      const srcLabel = parsed.source === "jsr" ? "jsr" : parsed.source === "esm" ? "esm.sh" : "npm";
      p = normalizePkg({
        name: parsed.name,
        spec: parsed.spec,
        source: srcLabel,
        version: parsed.range && /^\d+\.\d+\.\d+/.test(parsed.range) ? parsed.range : "",
        verdict: "UNCHECKED",
        liveHit: true,
      });
      p._live = true;
    }

    const pkey = specFor(p);
    const extra = {
      tab: activeTab,
      packument: null,
      packumentLoading: false,
      packumentError: null,
      deps: null,
      depCount: null,
      versionCount: null,
      readme: "",
      versionsLimit: VERSION_PAGE,
      downloads: null,
      downloadsError: null,
      downloadsLoading: false,
      downloadsRequested: false,
      codeFiles: null,
      codeLoading: false,
      codeError: null,
      codeFile: null,
      codeText: null,
      codeTextLoading: false,
      codeTextError: null,
      codeTruncated: false,
      liveState: "idle",
      liveError: null,
    };

    // Indexed snapshot entries that only carry name/version/verdict get their
    // description/license from the packument (loadPkgMeta below) — no blocking
    // request before first paint.
    view._pkgExtra = { spec, key: pkey, pkg: p, extra, sideRendered: false };
    body.innerHTML = packagePageHtml(p, pkey, extra);

    // Metadata only (packument JSON): readme, versions, deps, downloads, code list
    // are all small JSON/API calls. Tarballs are never fetched here.
    loadPkgMeta(p, pkey, extra);
    ensurePkgTabData(p, pkey, extra, activeTab);
  }

  /* --------------------------------------------------------- benchmarks */

  function renderBenchmarks() {
    const root = $("#benchmarksBody");
    if (!root) return;
    const s = state.summary;
    if (!s) {
      root.innerHTML =
        '<div class="empty-state show"><h3>No benchmark data yet</h3>' +
        "<p>Run <code>tjs run bench/scan.js</code> to generate <code>data/summary.json</code> and <code>data/packages.json</code>, then reload.</p></div>";
      return;
    }
    const v = s.verdicts || {};
    const pct = s.verdictPct || {};
    const bySource = s.bySource || {};
    const lat = s.latencyMs || {};
    const alt = s.alternatives || {};
    const jsr = s.jsr || {};
    const total = s.total || (v.NATIVE || 0) + (v.NEEDS_SHIM || 0) + (v.INCOMPATIBLE || 0) + (v.ERROR || 0);
    const generated = s.generatedAt ? new Date(s.generatedAt) : null;

    const pctOf = (k, count) => {
      if (pct[k] !== undefined) return pct[k];
      return total ? +((count / total) * 100).toFixed(1) : 0;
    };

    let html = "";
    html +=
      '<div class="bench-disclaimer doc-callout"><p>Accuracy test data from <code>bench/scan.js</code>, not the registry. ' +
      'Browse compatible packages in the <a href="#/registry">Registry</a>.' +
      (generated ? " Run " + esc(generated.toISOString().replace("T", " ").slice(0, 16)) + " UTC." : "") +
      "</p></div>";

    html +=
      '<div class="stat-row bench-stats">' +
      '<div class="stat-card"><span class="stat-num">' + esc(total) + '</span><span class="stat-label">Packages tested</span><span class="stat-sub">' +
      esc(Object.entries(bySource).map(([k, n]) => k + " " + n).join(" · ") || "—") + "</span></div>" +
      '<div class="stat-card"><span class="stat-num stat-green">' + esc(v.NATIVE || 0) + '</span><span class="stat-label">NATIVE</span><span class="stat-sub">' + esc(pctOf("NATIVE", v.NATIVE || 0)) + "%</span></div>" +
      '<div class="stat-card"><span class="stat-num stat-yellow">' + esc(v.NEEDS_SHIM || 0) + '</span><span class="stat-label">NEEDS_SHIM</span><span class="stat-sub">' + esc(pctOf("NEEDS_SHIM", v.NEEDS_SHIM || 0)) + "%</span></div>" +
      '<div class="stat-card"><span class="stat-num stat-red">' + esc(v.INCOMPATIBLE || 0) + '</span><span class="stat-label">INCOMPATIBLE</span><span class="stat-sub">' + esc(pctOf("INCOMPATIBLE", v.INCOMPATIBLE || 0)) + "%</span></div>" +
      '<div class="stat-card"><span class="stat-num stat-muted">' + esc(v.ERROR || 0) + '</span><span class="stat-label">ERROR</span><span class="stat-sub">' + esc(pctOf("ERROR", v.ERROR || 0)) + "%</span></div>" +
      "</div>";

    html +=
      '<div class="bench-grid">' +
      '<div class="bench-card"><h3>JSR pass rate</h3>' +
      '<div class="bench-big">' + (jsr.passRatePct !== undefined ? esc(jsr.passRatePct) + "%" : "—") + "</div>" +
      '<p class="muted small">' +
      (jsr.total !== undefined
        ? esc(jsr.ok || 0) + " of " + esc(jsr.total) + " JSR packages checked cleanly" +
          (jsr.errors ? " · " + esc(jsr.errors) + " errors" : "")
        : "No JSR sample in this run.") +
      "</p></div>" +
      '<div class="bench-card"><h3>Alternatives coverage</h3>' +
      '<div class="bench-big">' + (alt.coveragePct !== undefined ? esc(alt.coveragePct) + "%" : "—") + "</div>" +
      '<p class="muted small">' +
      (alt.incompatTotal !== undefined
        ? "Hints or alternatives for " + esc(alt.withAlternativesOrHints || 0) + " of " + esc(alt.incompatTotal) + " incompatible packages"
        : "—") +
      "</p></div>" +
      '<div class="bench-card"><h3>Latency</h3>' +
      '<div class="rate-row"><span class="rate-label">p50</span><span class="rate-value">' + esc(lat.p50 !== undefined ? lat.p50 + " ms" : "—") + "</span></div>" +
      '<div class="rate-row"><span class="rate-label">p95</span><span class="rate-value">' + esc(lat.p95 !== undefined ? lat.p95 + " ms" : "—") + "</span></div>" +
      '<div class="rate-row"><span class="rate-label">Average</span><span class="rate-value">' + esc(lat.avg !== undefined ? lat.avg + " ms" : "—") + "</span></div>" +
      "</div>" +
      "</div>";

    if (Array.isArray(jsr.flagged) && jsr.flagged.length) {
      html += '<div class="bench-card bench-flagged"><h3>JSR packages flagged incompatible <span class="tab-count">(' + jsr.flagged.length + ")</span></h3><ul class=\"failure-list\">";
      jsr.flagged.forEach((f) => {
        html +=
          '<li><a class="mono" href="#/pkg/' + encodeURIComponent("jsr:" + f.name) + '">jsr:' + esc(f.name) + "@" + esc(f.version) + "</a> — " +
          esc((f.reasons || []).concat((f.hardBuiltins || []).map((h) => "hard: " + h)).join("; ") || "flagged") +
          "</li>";
      });
      html += "</ul></div>";
    }

    root.innerHTML = html;
  }

  /* ---------------------------------------------------------- registry UI */

  let registryInputBound = false;

  function bindRegistryInput() {
    const field = $("#registrySearch");
    if (!field || registryInputBound) return;
    registryInputBound = true;
    field.addEventListener("input", () => {
      state.query = field.value.trim();
      scheduleRegistryLiveSearch();
    });
    field.addEventListener("keydown", (ev) => {
      if (ev.key !== "Enter") return;
      ev.preventDefault();
      const q = field.value.trim();
      if (!q) return;
      const parsed = parseSpecString(q);
      if (parsed && /^(jsr|esm):/i.test(q)) {
        location.hash = "#/pkg/" + encodeURIComponent(parsed.spec);
        return;
      }
      const exact = exactFromRegistry(q);
      if (exact) location.hash = "#/pkg/" + encodeURIComponent(exact);
      else if (parsed && !/\s/.test(q) && (q.startsWith("@") || q.indexOf("/") !== -1)) {
        location.hash = "#/pkg/" + encodeURIComponent(parsed.spec);
      }
    });
  }

  function bindGlobalClicks() {
    document.addEventListener("click", (ev) => {
      const fb = ev.target.closest("[data-verdict-filter]");
      if (fb) {
        state.filter = fb.dataset.verdictFilter;
        $$("[data-verdict-filter]").forEach((b) =>
          b.classList.toggle("active", b.dataset.verdictFilter === state.filter)
        );
        renderRegistry();
        return;
      }
      const liveBtn = ev.target.closest("[data-live-check]");
      if (liveBtn) {
        const view = $("#view-package");
        const info = view && view._pkgExtra;
        if (info) startLiveCheckForInfo(info);
        return;
      }
      const pkgTab = ev.target.closest("[data-pkg-tab]");
      if (pkgTab) {
        setPkgTab(pkgTab.dataset.pkgTab);
        return;
      }
      const back = ev.target.closest("[data-code-back]");
      if (back) {
        const view = $("#view-package");
        const info = view && view._pkgExtra;
        if (info) {
          info.extra.codeFile = null;
          info.extra.codeText = null;
          info.extra.codeTextError = null;
          refreshPkgTab(info.key);
        }
        return;
      }
      const fileBtn = ev.target.closest("[data-code-file]");
      if (fileBtn) {
        const view = $("#view-package");
        const info = view && view._pkgExtra;
        if (info) loadCodeText(info.pkg, info.key, info.extra, fileBtn.dataset.codeFile);
        return;
      }
      const retry = ev.target.closest("[data-code-retry]");
      if (retry) {
        const view = $("#view-package");
        const info = view && view._pkgExtra;
        if (info) {
          info.extra.codeError = null;
          info.extra.codeFiles = null;
          info.extra.codeLoading = false;
          loadCodeFiles(info.pkg, info.key, info.extra);
          refreshPkgTab(info.key);
        }
        return;
      }
      const more = ev.target.closest("[data-versions-more]");
      if (more) {
        const view = $("#view-package");
        const info = view && view._pkgExtra;
        if (info) {
          info.extra.versionsLimit = (info.extra.versionsLimit || VERSION_PAGE) + VERSION_PAGE;
          refreshPkgTab(info.key);
        }
        return;
      }
    });
  }

  /* ---------------------------------------------------------------- router */

  function showView(name) {
    $$(".view").forEach((v) => v.classList.toggle("active", v.id === "view-" + name));
    $$("[data-nav]").forEach((a) => {
      const nav = a.dataset.nav;
      const current =
        (name === "home" && nav === "home") ||
        (name === "docs" && nav === "docs") ||
        (name === "registry" && nav === "registry") ||
        (name === "package" && nav === "registry") ||
        (name === "benchmarks" && nav === "benchmarks");
      if (current) a.setAttribute("aria-current", "page");
      else a.removeAttribute("aria-current");
    });
    closeMobileMenu();
  }

  function showDoc(sectionId) {
    const id = DOC_ORDER.includes(sectionId) ? sectionId : DOC_ORDER[0];
    state.doc = id;
    $$("[data-doc]").forEach((el) => {
      el.hidden = el.dataset.doc !== id;
    });
    $$("[data-doc-link]").forEach((a) => {
      const active = a.dataset.docLink === id;
      a.classList.toggle("active", active);
      if (active) a.setAttribute("aria-current", "location");
      else a.removeAttribute("aria-current");
    });
    const idx = DOC_ORDER.indexOf(id);
    const prev = $("#docsPrev");
    const next = $("#docsNext");
    if (prev) {
      prev.disabled = idx <= 0;
      prev.style.visibility = idx <= 0 ? "hidden" : "visible";
      const label = $("span", prev);
      if (label && idx > 0) label.textContent = titleFor(DOC_ORDER[idx - 1]);
    }
    if (next) {
      next.disabled = idx >= DOC_ORDER.length - 1;
      next.style.visibility = idx >= DOC_ORDER.length - 1 ? "hidden" : "visible";
      const label = $("span", next);
      if (label) label.textContent = idx < DOC_ORDER.length - 1 ? "Next: " + titleFor(DOC_ORDER[idx + 1]) : "Next";
    }
  }

  function titleFor(id) {
    const link = $('[data-doc-link="' + id + '"]');
    if (!link) return id;
    return link.textContent.replace(/^\d+\s*/, "").trim();
  }

  function closeMobileMenu() {
    const menu = $("#mobileMenu");
    const btn = $("#navToggle");
    if (menu) menu.classList.remove("open");
    if (btn) btn.setAttribute("aria-expanded", "false");
  }

  function parseRegistryQuery(hash) {
    const qi = hash.indexOf("?");
    if (qi === -1) return null;
    const params = new URLSearchParams(hash.slice(qi + 1));
    return params.get("q");
  }

  function route() {
    const hash = location.hash || "#/";
    closePops();
    closeMobileMenu();
    window.scrollTo(0, 0);

    if (hash === "#/" || hash === "#" || hash === "") {
      showView("home");
      return;
    }
    if (hash === "#/registry" || hash.startsWith("#/registry?")) {
      const q = parseRegistryQuery(hash);
      state.query = q || "";
      state.filter = "ALL";
      $$("[data-verdict-filter]").forEach((b) => b.classList.toggle("active", b.dataset.verdictFilter === "ALL"));
      bindRegistryInput();
      const searchField = $("#registrySearch");
      if (searchField) searchField.value = state.query;
      if (state.query) scheduleRegistryLiveSearch();
      else {
        clearTimeout(state.registryLive.timer);
        state.registryLive = { q: "", rows: [], loading: false, error: null, timer: null, seq: state.registryLive.seq || 0, ranFor: null };
        renderRegistry();
      }
      showView("registry");
      return;
    }
    if (hash === "#/benchmarks") {
      renderBenchmarks();
      showView("benchmarks");
      return;
    }
    if (hash.startsWith("#/docs")) {
      showView("docs");
      let section = hash.replace(/^#\/docs\/?/, "").replace(/\/+$/, "");
      if (!section) section = "getting-started";
      showDoc(section);
      return;
    }
    if (hash.startsWith("#/pkg/")) {
      const parsedPkg = parsePkgHash(hash);
      showView("package");
      loadPackagePage(parsedPkg.spec, parsedPkg.tab);
      return;
    }
    if (hash.startsWith("#/search?q=") || hash.startsWith("#/search?")) {
      const q = parseRegistryQuery(hash);
      location.hash = "#/registry?q=" + encodeURIComponent(q || "");
      return;
    }
    showView("home");
  }

  function bindDocsNav() {
    const prev = $("#docsPrev");
    const next = $("#docsNext");
    if (prev) {
      prev.addEventListener("click", () => {
        const idx = DOC_ORDER.indexOf(state.doc);
        if (idx > 0) location.hash = "#/docs/" + DOC_ORDER[idx - 1];
      });
    }
    if (next) {
      next.addEventListener("click", () => {
        const idx = DOC_ORDER.indexOf(state.doc);
        if (idx < DOC_ORDER.length - 1) location.hash = "#/docs/" + DOC_ORDER[idx + 1];
      });
    }
  }

  function bindNav() {
    const toggle = $("#navToggle");
    const menu = $("#mobileMenu");
    if (toggle && menu) {
      toggle.addEventListener("click", () => {
        const open = !menu.classList.contains("open");
        menu.classList.toggle("open", open);
        toggle.setAttribute("aria-expanded", open ? "true" : "false");
      });
    }
    $$("[data-goto]").forEach((a) => {
      a.addEventListener("click", () => {
        closeMobileMenu();
      });
    });
    document.addEventListener("click", (ev) => {
      const a = ev.target.closest("#mobileMenu a[href^='#/']");
      if (a) closeMobileMenu();
    });
  }

  /* --------------------------------------------------------------- boot */

  async function boot() {
    initTheme();
    initOsTabs();
    bindNav();
    bindSearch();
    bindRegistryInput();
    bindGlobalClicks();
    bindDocsNav();
    window.addEventListener("hashchange", route);

    await loadRegistry();
    renderRegistry();
    route();
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot);
  else boot();
})();
