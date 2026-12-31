// src/shims/os.js - os.platform(), arch(), homedir(), tmpdir(), EOL from tjs.*.

import path from "tjs:path";

const IS_WIN = path.sep === "\\";

function envArch() {
  if (IS_WIN) {
    const a = (tjs.env.PROCESSOR_ARCHITECTURE || "").toLowerCase();
    return a === "arm64" ? "arm64" : a === "x86" ? "ia32" : "x64";
  }
  return "x64";
}

export function platform() {
  return IS_WIN ? "win32" : tjs.env.TJS_PLATFORM === "darwin" ? "darwin" : "linux";
}

export function arch() {
  return envArch();
}

export function type() {
  return IS_WIN ? "Windows_NT" : "Linux";
}

export function homedir() {
  return tjs.homeDir || (IS_WIN ? tjs.env.USERPROFILE : tjs.env.HOME) || "";
}

export function tmpdir() {
  return tjs.tmpDir || (IS_WIN ? tjs.env.TEMP : tjs.env.TMPDIR) || "/tmp";
}

export function endianness() {
  return "LE";
}

export const EOL = IS_WIN ? "\r\n" : "\n";

export function cpus() {
  return (tjs.system && tjs.system.cpus) || [];
}

export function uptime() {
  return (tjs.system && tjs.system.uptime) || 0;
}

export function userInfo() {
  return (tjs.system && tjs.system.userInfo) || {};
}

export function networkInterfaces() {
  return (tjs.system && tjs.system.networkInterfaces) || {};
}

export function hostname() {
  return tjs.hostName || "";
}

export function release() {
  return tjs.engine && tjs.engine.versions ? String(tjs.engine.versions.tjs || "") : "";
}

export const constants = {
  signals: {},
  errno: {},
};

const os = {
  platform,
  arch,
  type,
  homedir,
  tmpdir,
  endianness,
  EOL,
  cpus,
  uptime,
  userInfo,
  networkInterfaces,
  hostname,
  release,
  constants,
};

export default os;
