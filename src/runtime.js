// src/runtime.js - txiki.js runtime bootstrap / self-update.
// Downloads the official txiki.js release zip from GitHub, unpacks tjs(.exe)
// into ~/.txpm/bin with the Web-stream zip reader in src/zip.js.

import { path, IS_WINDOWS, EXE_EXT, mkdirp, exists, writeText, removeAll, errorMessage } from "./util.js";
import { unzip } from "./zip.js";

const REPO = "saghul/txiki.js";
const USER_AGENT = "txpm/0.1.0 (txiki.js)";

export function binDir() {
  return path.join(tjs.homeDir, ".txpm", "bin");
}

export function tjsPath() {
  return path.join(binDir(), "tjs" + EXE_EXT);
}

function isOnPath(bin) {
  const raw = tjs.env.PATH || tjs.env.Path || "";
  const parts = raw.split(path.delimiter).filter(Boolean);
  return parts.some((p) => path.join(p, bin).toLowerCase() === path.join(binDir(), bin).toLowerCase());
}

export async function runtimeAvailable() {
  if (await exists(tjsPath())) return true;
  return isOnPath("tjs" + EXE_EXT);
}

async function detectPlatform() {
  if (IS_WINDOWS) {
    const a = (tjs.env.PROCESSOR_ARCHITECTURE || "").toLowerCase();
    return { os: "windows", arch: a === "arm64" ? "arm64" : "x86_64" };
  }
  const which = async (cmd, args) => {
    try {
      const child = tjs.spawn([cmd, ...args], { stdout: "pipe", stderr: "pipe" });
      const out = await new Response(child.stdout).text();
      await child.wait();
      return out.trim();
    } catch {
      return "";
    }
  };
  const osRaw = await which("uname", ["-s"]);
  const archRaw = await which("uname", ["-m"]);
  const os = /darwin/i.test(osRaw) ? "macos" : /linux/i.test(osRaw) ? "linux" : osRaw.toLowerCase();
  const arch = /aarch64|arm64/i.test(archRaw) ? "arm64" : "x86_64";
  return { os, arch };
}

async function latestRelease() {
  const res = await fetch(`https://api.github.com/repos/${REPO}/releases/latest`, {
    headers: { accept: "application/json", "user-agent": USER_AGENT },
  });
  if (!res.ok) throw new Error("GitHub API error " + res.status);
  const doc = await res.json();
  return { tag: doc.tag_name, assets: doc.assets || [] };
}

// Downloads and installs the txiki.js binary for this platform.
export async function selfUpdate({ log = () => {} } = {}) {
  const platform = await detectPlatform();
  const assetName = `txiki-${platform.os}-${platform.arch}.zip`;
  log(`txpm: looking up txiki.js release for ${platform.os}/${platform.arch}...`);

  const rel = await latestRelease();
  const asset = rel.assets.find((a) => a.name === assetName);
  if (!asset) {
    throw new Error(
      `no official txiki.js build for ${platform.os}/${platform.arch} (${assetName} not in ${rel.tag}). ` +
        `Available: ${rel.assets.map((a) => a.name).join(", ") || "none"}`
    );
  }

  log(`txpm: downloading ${assetName} (${rel.tag})...`);
  const res = await fetch(asset.browser_download_url, { headers: { "user-agent": USER_AGENT } });
  if (!res.ok) throw new Error("download failed: HTTP " + res.status);
  const bytes = new Uint8Array(await res.arrayBuffer());

  const files = await unzip(bytes);
  const binName = "tjs" + EXE_EXT;
  const hit = files.find((f) => path.basename(f.name).toLowerCase() === binName.toLowerCase());
  if (!hit) throw new Error(`${binName} not found in ${assetName}`);

  await mkdirp(binDir());
  const dest = tjsPath();
  await removeAll(dest);
  await tjs.writeFile(dest, hit.data);
  if (!IS_WINDOWS) await tjs.chmod(dest, 0o755).catch(() => {});
  log(`txpm: installed ${dest} (${rel.tag})`);
  return { path: dest, tag: rel.tag };
}

// Best-effort: make sure a runtime is available when running from source.
export async function ensureRuntime({ log = () => {} } = {}) {
  try {
    if (await runtimeAvailable()) return true;
    log("txpm: txiki.js runtime not found, bootstrapping...");
    await selfUpdate({ log });
    return true;
  } catch (e) {
    log("txpm: runtime bootstrap skipped: " + errorMessage(e));
    return false;
  }
}
