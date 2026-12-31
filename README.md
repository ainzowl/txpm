# txpm

**Package manager, compatibility checker, lazy shims, and single-binary compiler for [txiki.js](https://github.com/saghul/txiki.js) (QuickJS-ng).**

[![License: MIT](https://img.shields.io/badge/license-MIT-7c9cff.svg)](#license)
[![txiki.js](https://img.shields.io/badge/txiki.js-%E2%89%A526-5eead4.svg)](https://github.com/saghul/txiki.js/releases)
[![version](https://img.shields.io/badge/version-0.1.0-3ddc97.svg)](#)

Checks npm, JSR, and esm.sh packages for QuickJS-ng compatibility before installing. Includes lazy Node shims and single-binary compilation.

**Site:** https://txpm.ainz.uk · [Docs](https://txpm.ainz.uk/#/docs) · [Registry](https://txpm.ainz.uk/#/registry) · [Benchmarks](https://txpm.ainz.uk/#/benchmarks) · [AI agent skill](https://txpm.ainz.uk/skill.md)

Every package has its own page at `https://txpm.ainz.uk/#/pkg/<name>` (scoped names and `jsr:` / `esm:` specs work too): compatibility, alternatives when blocked, version history, and npm download stats.

---

## Install

Fetches the `tjs` runtime and `txpm` into `~/.txpm/bin` (`%USERPROFILE%\.txpm\bin` on Windows) and adds it to `PATH`.

**Windows (PowerShell 5.1+)**

```powershell
irm https://raw.githubusercontent.com/ainzowl/txpm/main/install.ps1 | iex
```

**macOS / Linux (POSIX `sh`)**

```sh
curl -fsSL https://raw.githubusercontent.com/ainzowl/txpm/main/install.sh | sh
```

Open a new terminal after installing, then verify with `txpm --version`. To refresh the runtime later, run `txpm self-update`. Prebuilt binaries are on the [releases page](https://github.com/ainzowl/txpm/releases); local flags: `-Version <tag>` (PowerShell), `--version <tag>`, `--no-path`, `--no-txpm`.

> Linux note: official txiki.js releases ship Windows x64 and macOS x64/arm64 archives. If no Linux archive is available, build `tjs` from source and keep it on `PATH` or in `~/.txpm/bin`.

---

## Quick start

```sh
# Check a package before depending on it
txpm check nanoid
txpm check sharp            # → INCOMPATIBLE + suggested alternatives
txpm check                      # scan this project's sources + dependencies
txpm check --dev --json > report.json

# Install (checked first; refuses INCOMPATIBLE unless --force)
txpm add zod
txpm add jsr:@std/path
txpm check esm:nanoid           # statically scanned esm.sh bundle
txpm add esm:nanoid
txpm install

# Run
txpm run start
txpm exec src/script.js --flag value

# One-off CLI (npx-style)
txpm dlx cowsay --version     # alias: txpm x

# Bundle + compile a standalone executable
txpm build                    # this host
txpm build --all              # win32-x64, linux-x64, linux-arm64, darwin-x64, darwin-arm64
txpm build --target linux-x64 --runtime ./runtime/tjs-linux-x64
```

Verdicts are static and printed before anything is installed:

| Verdict | Meaning |
| --- | --- |
| `NATIVE` | Pure ESM, Web Standards only, runs on txiki.js with no shims |
| `NEEDS_SHIM` | CJS, Node built-ins, or Node globals, mapped lazily to shims |
| `INCOMPATIBLE` | Native C++ addon or hard Node-only APIs, blocked unless `--force` |

When a package is `INCOMPATIBLE`, txpm suggests alternatives:

- `sharp` → `@jsquash/webp`, `@jsquash/png`, `imagescript` (WASM codecs)
- `better-sqlite3` → `tjs:sqlite` (built into txiki.js)
- `express` → `hono`, `itty-router` (Web `Request`/`Response` handlers)
- `ws` → global `WebSocket` · `node-fetch` / `axios` → global `fetch`

---

## Multi-registry

One spec syntax picks the source; all sources use the same analyzer, cache, and lazy shims.

| Spec | Source | Works with |
| --- | --- | --- |
| `pkg[@version]` | npm (`registry.npmjs.org` or `TXPM_REGISTRY`) | `check`, `add`, `install`, `dlx` |
| `jsr:@scope/pkg[@version]` | JSR, pure ESM packages via `jsr.io` / `npm.jsr.io` | `check`, `add`, `dlx` |
| `esm:pkg[@version]` | esm.sh ESM bundle (still statically checked) | `check`, `add` |

`txpm add jsr:@std/path` installs into `node_modules/@std/path` and records `"@std/path": "jsr:^1.0.5"` in `package.json`. `txpm add esm:nanoid` writes the bundle to `node_modules/nanoid/index.js` with a generated `package.json` and records `"nanoid": "esm:nanoid"`.

---

## Powers & limitations

| Powers | Limitations |
| --- | --- |
| Small single-file binaries (~2–6 MB) | No native C++ addons: `binding.gyp`, `sharp`, `better-sqlite3`, `bcrypt`, `esbuild` |
| Instant cold start (QuickJS-ng) | No full Node `http`/`https` server parity yet, use Web `Request`/`Response` (`hono`) |
| Web Standards built in: `fetch`, Web Streams, `DecompressionStream`, WebCrypto | No `net` / `tls` / `dgram` socket parity, use global `WebSocket` and `fetch` |
| Zero Node.js dependency, txpm runs on `tjs` | No `worker_threads`, `vm`, `cluster`, or `v8` module |
| Cross-platform builds: `win32-x64`, `linux-x64`, `linux-arm64`, `darwin-x64`, `darwin-arm64` | Static analysis, not execution, runtime behavior can still surprise |
| Multi-registry: npm, `jsr:`, `esm:` | Linux build targets need a runtime supplied via `--runtime` or `txpm.build.json#runtimes` |
| Suggested alternatives on `INCOMPATIBLE` | Official txiki.js archives are Windows x64 + macOS only |
| Lazy shims: 21 built-in modules + globals, injected only when used | |
| pnpm-style cache: content-addressable store, 24h check cache, local registry index | |

Built-in shims: `fs`, `path`, `os`, `process`, `buffer`, `events`, `util`, `crypto`, `url`, `querystring`, `assert`, `timers`, `timers/promises`, `string_decoder`, `zlib`, `stream`, `child_process`, `tty`, `readline`, plus `setImmediate` and `Buffer` globals. Override or add your own via `txpm.build.json#shims` or `package.json#txpm.shims`.

---

## Works alongside npm, pnpm, and yarn

txpm reads the same `package.json` and `node_modules/`, detects `package-lock.json`, `pnpm-lock.yaml`, and `yarn.lock`, and never modifies another manager's lockfile.

```sh
# Audit an existing project — no config, no install step
cd my-existing-project
txpm check
txpm check --dev

# Gate a delegated install behind the compatibility check
txpm add zod --pm pnpm
txpm install --pm npm

# Record a preferred manager in package.json#txpm.packageManager
txpm use pnpm

# Run a script or a single file with lazy shims
txpm run start
txpm exec src/script.js
```

---

## JSON output

```sh
txpm check --json nanoid | jq '.verdict, .alternatives'
```

`--json` on a single package emits `name`, `version`, `verdict`, `source`, `nativeReasons`, `hardImports`, `shimImports`, `globals`, `cjs`, `esm`, `scannedFiles`, `alternatives`, and `hints`. On a project scan it emits `project`, `dependencies`, and `skippedDev`.

---

## Building txpm from source

```powershell
# Windows
powershell -ExecutionPolicy Bypass -File .\build.ps1
```

```sh
# macOS / Linux
sh build.sh
```

Both run `tjs bundle src/cli.js dist/txpm.bundle.js` then `tjs compile`. Run the CLI from source with `tjs run src/cli.js check nanoid`.

### Release workflow

Pushing a tag (`v*`) or running **Actions → Release → Run workflow** builds `txpm` for all five targets (`win32-x64`, `linux-x64`, `linux-arm64`, `darwin-x64`, `darwin-arm64`) via `.github/workflows/release.yml`: each job compiles a native `tjs` runtime, compiles `txpm`, and the release is published with the binaries, `checksums.txt` (SHA-256), `install.sh`, and `install.ps1`.

---

## AI agents

[`docs/skill.md`](docs/skill.md) (served at https://txpm.ainz.uk/skill.md) is a single-file guide for AI coding agents: txiki.js limits, the txpm CLI cheat sheet, shim list, custom shim schema, and recommended libraries. Paste or attach it to Cursor, Claude, ChatGPT, Codex, etc.

---

## Custom domain (`txpm.ainz.uk`)

The site lives in `docs/` and is served by GitHub Pages with `docs/CNAME` set to `txpm.ainz.uk`. DNS is managed by [js.org](https://js.org): open a PR against [`js-org/js.org`](https://github.com/js-org/js.org) adding an entry to `cnames_active.js`:

```js
"txpm": "ainzowl.github.io/txpm",
```

In the repo settings, set Pages → Source to `main` / `/docs` and Custom domain to `txpm.ainz.uk`.

---

## Links

- **Website & docs:** https://txpm.ainz.uk
- **Registry:** https://txpm.ainz.uk/#/registry (compatible packages only; blocked packages open from search)
- **Benchmarks & accuracy:** https://txpm.ainz.uk/#/benchmarks (`bench/scan.js` output, test data, not the registry)
- **AI agent skill:** https://txpm.ainz.uk/skill.md
- **txiki.js:** https://github.com/saghul/txiki.js
- **Issue tracker:** https://github.com/ainzowl/txpm/issues

## License

MIT
