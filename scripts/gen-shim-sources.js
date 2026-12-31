const dir = "src/shims";
const out = "src/shim-sources.js";
const files = [
  "buffer.js", "path.js", "events.js", "util.js", "fs.js", "os.js", "process.js", "crypto.js",
  "url.js", "querystring.js", "assert.js", "timers.js", "timers-promises.js", "string_decoder.js",
  "zlib.js", "stream.js", "child_process.js", "tty.js", "readline.js", "set-immediate.js",
  "bin-exec.js",
];
const sources = {};
for (const f of files) {
  sources[f] = new TextDecoder().decode(await tjs.readFile(dir + "/" + f));
}
const body =
  "// src/shim-sources.js - shim sources embedded so the compiled binary carries them.\n" +
  "// (Generated from src/shims/*.js; keep in sync when editing shims.)\n" +
  "export const SHIM_SOURCES = " + JSON.stringify(sources, null, 2) + ";\n";
await tjs.writeFile(out, body);
console.log("wrote", out, "bytes:", body.length, "keys:", Object.keys(sources).join(","));
