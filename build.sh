#!/bin/sh
# build.sh - compiles txpm into a single standalone executable via tjs compile.
# Output: dist/txpm (dist/txpm.exe on Windows).
#
# tjs compile embeds only the entry module, so the CLI is first bundled into
# dist/txpm.bundle.js with `tjs bundle` (esbuild), then compiled.
set -e

cd "$(dirname "$0")"
mkdir -p dist

TJS="${TJS:-tjs}"
if ! command -v "$TJS" >/dev/null 2>&1; then
  if [ -x "$HOME/.txpm/bin/tjs" ]; then
    TJS="$HOME/.txpm/bin/tjs"
  else
    echo "error: tjs not found on PATH or in ~/.txpm/bin; run install.sh first" >&2
    exit 1
  fi
fi

OUT="dist/txpm"
case "$(uname -s 2>/dev/null || echo unknown)" in
  MINGW*|MSYS*|CYGWIN*) OUT="dist/txpm.exe" ;;
esac

"$TJS" bundle src/cli.js dist/txpm.bundle.js
"$TJS" compile dist/txpm.bundle.js "$OUT"
chmod +x "$OUT" 2>/dev/null || true
echo "built $OUT"
