#!/bin/sh
# install.sh - installs the txiki.js runtime (tjs) and txpm into ~/.txpm/bin.
#
# Detects OS/arch, downloads the official txiki.js release zip from GitHub,
# extracts tjs into ~/.txpm/bin, adds it to PATH, then installs txpm: the
# compiled dist/txpm binary when present, otherwise a thin wrapper around
# this checkout's src/cli.js.
#
# Usage:
#   sh install.sh [--version v26.11.0] [--no-path] [--no-txpm]

set -e

REPO="saghul/txiki.js"
INSTALL_DIR="${TXPM_INSTALL_DIR:-$HOME/.txpm/bin}"
VERSION="latest"
NO_PATH=0
NO_TXPM=0
REPO_ROOT="$(cd "$(dirname "$0")" && pwd)"

while [ $# -gt 0 ]; do
  case "$1" in
    --version|-v) VERSION="$2"; shift 2 ;;
    --no-path) NO_PATH=1; shift ;;
    --no-txpm) NO_TXPM=1; shift ;;
    -h|--help) sed -n '2,12p' "$0"; exit 0 ;;
    *) echo "unknown option: $1" >&2; exit 1 ;;
  esac
done

os_name() {
  case "$(uname -s)" in
    Darwin) echo "macos" ;;
    Linux) echo "linux" ;;
    *) uname -s | tr '[:upper:]' '[:lower:]' ;;
  esac
}

arch_name() {
  case "$(uname -m)" in
    x86_64|amd64) echo "x86_64" ;;
    arm64|aarch64) echo "arm64" ;;
    *) uname -m ;;
  esac
}

OS="$(os_name)"
ARCH="$(arch_name)"
ASSET="txiki-${OS}-${ARCH}.zip"

echo "txpm installer: ${OS}/${ARCH}"

if [ "$VERSION" = "latest" ]; then
  API="https://api.github.com/repos/${REPO}/releases/latest"
else
  case "$VERSION" in v*) ;; *) VERSION="v$VERSION" ;; esac
  API="https://api.github.com/repos/${REPO}/releases/tags/${VERSION}"
fi

if command -v curl >/dev/null 2>&1; then
  FETCH="curl -fsSL"
elif command -v wget >/dev/null 2>&1; then
  FETCH="wget -qO-"
else
  echo "error: curl or wget is required" >&2
  exit 1
fi

TAG="$(curl -fsSL -H "User-Agent: txpm-installer" "$API" 2>/dev/null | sed -n 's/.*"tag_name"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' | head -n1 || true)"
[ -n "$TAG" ] || TAG="$VERSION"
URL="https://github.com/${REPO}/releases/download/${TAG}/${ASSET}"

TMP="$(mktemp -d "${TMPDIR:-/tmp}/txpm-install.XXXXXX")"
trap 'rm -rf "$TMP"' EXIT INT TERM

echo "Downloading txiki.js ${TAG} (${ASSET})..."
if ! curl -fsSL -H "User-Agent: txpm-installer" "$URL" -o "$TMP/$ASSET" 2>/dev/null; then
  echo "error: no official txiki.js build for ${OS}/${ARCH} (${ASSET} not found for ${TAG})." >&2
  echo "Official releases currently ship macos/windows archives only; build from source for ${OS}/${ARCH}." >&2
  exit 1
fi

mkdir -p "$TMP/x"
if command -v unzip >/dev/null 2>&1; then
  unzip -q "$TMP/$ASSET" -d "$TMP/x"
else
  tar -xf "$TMP/$ASSET" -C "$TMP/x" 2>/dev/null || {
    echo "error: need unzip (or bsdtar) to extract $ASSET" >&2
    exit 1
  }
fi

BIN="$(find "$TMP/x" -type f -name tjs | head -n1)"
[ -n "$BIN" ] || { echo "error: tjs not found in ${ASSET}" >&2; exit 1; }

mkdir -p "$INSTALL_DIR"
cp -f "$BIN" "$INSTALL_DIR/tjs"
chmod +x "$INSTALL_DIR/tjs"
echo "Installed $INSTALL_DIR/tjs"
"$INSTALL_DIR/tjs" --version || true

if [ "$NO_TXPM" -eq 0 ]; then
  if [ -f "$REPO_ROOT/dist/txpm" ]; then
    cp -f "$REPO_ROOT/dist/txpm" "$INSTALL_DIR/txpm"
    chmod +x "$INSTALL_DIR/txpm"
    echo "Installed $INSTALL_DIR/txpm (standalone)"
  elif [ -f "$REPO_ROOT/src/cli.js" ]; then
    cat > "$INSTALL_DIR/txpm" <<EOF
#!/bin/sh
exec "$INSTALL_DIR/tjs" run "$REPO_ROOT/src/cli.js" "\$@"
EOF
    chmod +x "$INSTALL_DIR/txpm"
    echo "Installed $INSTALL_DIR/txpm -> $REPO_ROOT/src/cli.js"
  else
    echo "warning: neither dist/txpm nor src/cli.js found next to install.sh; skipped txpm" >&2
  fi
fi

if [ "$NO_PATH" -eq 0 ]; then
  case ":$PATH:" in
    *":$INSTALL_DIR:"*)
      echo "$INSTALL_DIR is already on PATH"
      ;;
    *)
      LINE="export PATH=\"$INSTALL_DIR:\$PATH\""
      for rc in "$HOME/.profile" "$HOME/.bashrc" "$HOME/.zshrc"; do
        [ -f "$rc" ] || continue
        grep -Fq "$LINE" "$rc" 2>/dev/null || printf '\n%s\n' "$LINE" >> "$rc"
      done
      echo "Added $INSTALL_DIR to PATH in your shell rc files (open a new terminal to pick it up)."
      ;;
  esac
fi

echo
echo "Done. Try: tjs --version ; txpm --help"
