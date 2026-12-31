# txpm + txiki.js, skill guide for AI coding agents

Attach this file to an agent working on a `txiki.js` project. Covers the runtime's limits, the `txpm` CLI, multi-registry specs, built-in shims, custom shim config, and compatible libraries.

Canonical URL: https://txpm.ainz.uk/skill.md

---

## 1. What txiki.js is

`txiki.js` is a small JavaScript runtime built on **QuickJS-ng** (engine) + **libuv** (event loop).

Built-in globals and APIs (no shims needed):

- `fetch`, `Request`, `Response`, `Headers`, `FormData`, `AbortController`
- Web Streams (`ReadableStream`, `WritableStream`, `TransformStream`)
- `CompressionStream` / `DecompressionStream` (`gzip`, `deflate`, `deflate-raw`)
- WebCrypto: `crypto.subtle`, `crypto.getRandomValues`, `crypto.randomUUID`
- `TextEncoder` / `TextDecoder`, `Blob`, `File`, `URL`, `URLSearchParams`, `EventTarget`, `Event`
- `WebSocket`, `setTimeout` / `setInterval` / `queueMicrotask`
- ESM modules with top-level `await`

`tjs:*` runtime modules:

- `tjs:sqlite`, SQLite built in
- `tjs:ffi`, libffi bindings (used by txpm's sync fs shim)
- `tjs:path`, `tjs:fs`, `tjs:os`, `tjs:crypto`, `tjs:stream`, `tjs:hashing`, `tjs:http`, `tjs:child_process`
- `tjs.*` globals: `tjs.readFile`, `tjs.writeFile`, `tjs.stat`, `tjs.readDir`, `tjs.spawn`, `tjs.exit`, `tjs.env`, `tjs.args`, `tjs.cwd`, `tjs.homeDir`, `tjs.stdout`, `tjs.stderr`, `tjs.stdin`, `tjs.engine.compile`

CLI: `tjs run <file>`, `tjs eval "<expr>"`, `tjs serve`, `tjs test`, `tjs bundle <in> <out>` (esbuild), `tjs compile <in> <out>`.

### What does NOT work

- **Native C++ addons**: anything with `binding.gyp`, `gypfile: true`, `.node` binaries, `node-gyp`, `node-pre-gyp`, `@mapbox/node-pre-gyp`, `cmake-js`, `prebuild-install`, `prebuildify`, `process.dlopen`, or platform packages like `@img/sharp-win32-x64` / `@esbuild/linux-x64`.
- **`Intl`**, not available.
- **`worker_threads`, `vm`, `cluster`, `v8`, `inspector`, `async_hooks`, `perf_hooks`, `diagnostics_channel`, `trace_events`, `repl`, `sea`, `wasi`, `punycode`, `tty`**, hard Node built-ins, flagged `INCOMPATIBLE`.
- **Full Node `http`/`https` server parity**, `http.createServer` frameworks (Express, Fastify, Koa) do not work. Use Web `Request`/`Response` handlers (`hono`, `itty-router`).
- **`net`, `tls`, `dgram` socket parity**, use global `WebSocket` and `fetch` instead of `ws` or raw sockets.
- **Browser DOM**, no `document`, `window`, `localStorage`, `sessionStorage`, `indexedDB`, `HTMLElement`, `navigator.serviceWorker`.
- **Bun / Deno APIs**, no `Bun`, `Deno`, `bun:*`, `npm:`, `deno:`, `jsr:` import specifiers in source.

---

## 2. txpm CLI cheat sheet

```
txpm check                      Scan this project's sources + dependencies
txpm check <pkg>[@version]      Check one package (npm, jsr:, or esm: spec)
txpm check --dev                Include devDependencies (alias: --all)
txpm check --json               Machine-readable output
txpm add <pkg>[@version]        Check, then install into ./node_modules (alias: i)
txpm install                    Install all dependencies from package.json
txpm run <script> [args...]     Run a package.json script
txpm start [args...]            Run the "start" script
txpm exec <file.js> [args...]   Run any file with tjs + lazy shims
txpm dlx <pkg>[@version] [...]  One-off CLI execution (alias: x)
txpm use <npm|pnpm|yarn>        Store preferred PM in package.json#txpm.packageManager
txpm build [entry.js]           Bundle + compile a standalone executable
txpm cache ls                   Show cache sizes, tracked projects, registry stats
txpm cache clean                Delete checks, meta, store; prune registry index
txpm self-update                Re-download the latest txiki.js runtime
txpm --version | --help
```

Global flags:

| Flag | Applies to | Effect |
| --- | --- | --- |
| `--force` | `add`, `dlx` | Install/run an `INCOMPATIBLE` package anyway |
| `--json` | `check` | Machine-readable JSON |
| `--dev` / `--all` | `check` (project) | Include devDependencies |
| `--no-cache` | global | Bypass cache, store, and registry index; on `dlx` deletes the cached package after running |
| `--pm <npm\|pnpm\|yarn>` | `add`, `install` | Delegate to that package manager after the check gate |

Build flags:

```
--all                    Build all official targets
-t, --target <list>      Comma-separated / repeatable; official names or friendly aliases
-e, --entry <file>       Entry file (or positional argument)
-o, --out-dir <dir>      Output directory (default: dist)
-n, --name <name>        Binary base name
-r, --runtime <path|url> Override target runtime (single-target builds only)
-c, --config <file>      Build config (default: txpm.build.json)
```

Verdicts (exit code `2` when `check <pkg>` returns `INCOMPATIBLE`):

| Verdict | Meaning |
| --- | --- |
| `NATIVE` | Pure ESM, Web Standards only. No shims needed. |
| `NEEDS_SHIM` | CJS, Node built-ins, or Node globals, covered by lazy shims. |
| `INCOMPATIBLE` | Native addon or hard Node-only APIs. Blocked unless `--force`. |

JSON output from `txpm check <pkg> --json`:

```json
{
  "name": "nanoid",
  "version": "6.0.2",
  "verdict": "NEEDS_SHIM",
  "source": "npm",
  "nativeReasons": [],
  "hardImports": {},
  "shimImports": {},
  "globals": { "Buffer": 3 },
  "cjs": false,
  "esm": true,
  "scannedFiles": 3,
  "alternatives": [],
  "hints": []
}
```

`txpm check --json` (project scan) returns `{ project: { verdict, scanned, files }, dependencies: [...], skippedDev }`.

Environment: `TXPM_REGISTRY` overrides the npm registry base URL. `NO_COLOR` / `FORCE_COLOR` control ANSI colors.

---

## 3. Multi-registry spec syntax

| Spec | Source | Supported by |
| --- | --- | --- |
| `pkg[@version]` | npm (`registry.npmjs.org` or `TXPM_REGISTRY`) | `check`, `add`, `install`, `dlx` |
| `jsr:@scope/pkg[@version]` | JSR (`jsr.io` metadata, `npm.jsr.io` tarballs) | `check`, `add`, `dlx` |
| `esm:pkg[@version]` or `https://esm.sh/pkg` | esm.sh ESM bundle (still statically scanned) | `check`, `add` |

- `txpm add jsr:@std/path` → installs to `node_modules/@std/path`, writes `"@std/path": "jsr:^1.0.5"`.
- `txpm add esm:nanoid` → writes `node_modules/nanoid/index.js` + generated `package.json`, writes `"nanoid": "esm:nanoid"`.
- `txpm install` currently resolves `package.json` dependencies against npm; for `jsr:`/`esm:` entries re-run `txpm add <spec>`.

---

## 4. Built-in shims (21)

Mapped lazily, only injected when the import graph uses them. Bare and `node:`-prefixed specifiers both work. Subpaths `timers/promises` and `stream/promises` are mapped.

`fs`, `path`, `os`, `process`, `buffer`, `events`, `util`, `crypto`, `url`, `querystring`, `assert`, `timers`, `timers/promises`, `string_decoder`, `zlib`, `stream`, `child_process`, `tty`, `readline`, plus the `setImmediate` and `Buffer` globals.

| Module | Notes |
| --- | --- |
| `fs` | Promise API over `tjs.*` (`readFile`, `writeFile`, `stat`, `mkdir`, `readdir`, `rm`, `copyFile`, `mkdtemp`, …), plus sync variants via libc FFI. Exposes `fs.promises`, `fs.constants`. |
| `path` | Re-exports `tjs:path` (`join`, `resolve`, `dirname`, `basename`, `extname`, `relative`, `parse`, `format`, `sep`, `posix`, `win32`). |
| `os` | `platform`, `arch`, `homedir`, `tmpdir`, `EOL`, `cpus`, `uptime`, `hostname`, `userInfo`, `networkInterfaces`. |
| `process` | `env`, `argv`, `cwd`, `platform`, `arch`, `stdout`, `stderr`, `nextTick`, `exit`. |
| `buffer` | `Buffer` extends `Uint8Array`: `from`, `alloc`, `allocUnsafe`, `isBuffer`, `concat`, `byteLength`, utf8/base64/hex/latin1. |
| `events` | `EventEmitter`: `on`, `off`, `once`, `emit`, `addListener`, `removeListener`, `removeAllListeners`, `listeners`, `listenerCount`. |
| `util` | `promisify`, `callbackify`, `inherits`, `format`, `inspect`, `isDeepStrictEqual`, `deprecate`. |
| `crypto` | `randomBytes`, `randomUUID`, `randomInt`, `randomFillSync`, `createHash`, `createHmac`, `pbkdf2Sync`, `timingSafeEqual`, plus WebCrypto `subtle`/`webcrypto`. |
| `url` | `URL`, `URLSearchParams`, `fileURLToPath`, `pathToFileURL`, legacy `parse`/`format`/`resolve`. |
| `querystring` | `parse`, `stringify`, `encode`, `decode`, `escape`, `unescape`. |
| `assert` | `ok`, `equal`, `strictEqual`, `deepStrictEqual`, `throws`, `rejects`, `doesNotThrow`, `fail`, `AssertionError`. |
| `timers` / `timers/promises` | `Timeout` handles + promise variants of `setTimeout`/`setInterval`/`setImmediate`. |
| `string_decoder` | `StringDecoder` for utf8, utf16le, latin1, ascii, hex, base64. |
| `zlib` | `gzip`, `gunzip`, `deflate`, `inflate`, raw variants, sync forms over `CompressionStream`/`DecompressionStream`. |
| `stream` | `Readable`, `Writable`, `Transform`, `PassThrough`, `pipeline`, `finished` bridging `EventEmitter` and Web Streams. |
| `child_process` | `spawn`, `execFile`, `exec`, `execFileSync` over `tjs.spawn`. |
| `tty` | `isatty(fd)`, `ReadStream`, `WriteStream`. |
| `readline` | `createInterface`, `question`, async line iteration. |

Shim sources live in `~/.txpm/shims/` (rewritten from the embedded copies on each run).

---

## 5. Custom shims, exact config

Override a built-in or add a new one. Keys may be bare (`fs`) or prefixed (`node:fs`). Values are a path relative to the project root, or an `http(s)://` URL. A custom shim wins over the built-in.

`txpm.build.json`:

```json
{
  "shims": {
    "fs": "./shims/my-fs.js",
    "pg-native": "./shims/pg-native.js",
    "node:timers": "https://example.com/timers-shim.js"
  }
}
```

`package.json`:

```json
{
  "name": "my-app",
  "txpm": {
    "shims": {
      "net": "./shims/net-lite.js"
    }
  }
}
```

Both files are read when present; `package.json#txpm.shims` is applied first, then `txpm.build.json#shims` wins on conflicts. A missing relative file fails with a clear error. Custom shims participate in lazy detection for `run`, `exec`, `dlx`, and `build`.

`txpm.build.json` full schema:

```json
{
  "entry": "src/index.js",
  "name": "my-app",
  "outDir": "dist",
  "targets": [
    "win32-x64",
    "darwin-arm64",
    { "target": "linux-x64", "runtime": "./runtime/tjs-linux-x64" }
  ],
  "runtimes": {
    "darwin-x64": "https://example.com/txiki-macos-x86_64.zip"
  },
  "shims": {
    "fs": "./shims/my-fs.js"
  }
}
```

Official target names only in config (aliases are CLI-only): `win32-x64`, `linux-x64`, `linux-arm64`, `darwin-x64`, `darwin-arm64`. CLI aliases: `windows`/`win`/`win32`, `linux`, `linux-arm`/`linuxarm`, `macos`/`mac`/`darwin`/`macos-arm64` (arm64), `macos-x64`/`darwin-intel`/`darwinintel`, `darwin-x64`.

Runtime resolution order: `--runtime` → `txpm.build.json#runtimes[target]` → cached `~/.txpm/targets/<target>/tjs(.exe)` → latest official `saghul/txiki.js` release asset. Official archives exist for `win32-x64`, `darwin-x64`, `darwin-arm64`; for Linux targets supply a runtime via `--runtime` or `runtimes`.

---

## 6. Recommended compatible libraries

Use these instead of Node-only packages:

| Need | Use | Instead of |
| --- | --- | --- |
| HTTP server / routing | `hono`, `itty-router` (Web `Request`/`Response`) | `express`, `koa`, `fastify` |
| SQLite | `tjs:sqlite` (built in) | `better-sqlite3`, `sqlite3`, `sql.js` |
| Hashing / JWT | `crypto.subtle` (WebCrypto), `jose`, pure-JS hash libs | `bcrypt`, `argon2` |
| Random IDs | `nanoid`, `crypto.randomUUID()` |, |
| Schema validation | `zod` |, |
| Terminal colors | `picocolors`, raw ANSI | `chalk` (v5+ is ESM-only; v6 checks `NATIVE`, older versions may need shims) |
| HTTP client | global `fetch` | `node-fetch`, `axios`, `got`, `undici` |
| WebSocket | global `WebSocket` | `ws` |
| Images | WASM codecs (`@jsquash/webp`, `@jsquash/png`), `imagescript` | `sharp`, `canvas`, `jimp` |
| Env files | `tjs.env` + a small parser | `dotenv` |

Static checks to run before adding any dependency:

```sh
txpm check <pkg>
txpm check <pkg> --json
```

When an `INCOMPATIBLE` verdict appears, read `alternatives` and `hints` from the JSON rather than forcing `--force`. Use `--force` only when you know the native path is never executed at runtime.
