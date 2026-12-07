#!/bin/sh
# mup installer — https://github.com/Melieahs/mup
#
# Installs the mup CLI into INSTALL_DIR (default: $HOME/.local/bin).
#
#   sh install.sh                  # auto: release binary if available, else build from source
#   sh install.sh --binary         # force a prebuilt release binary (no Node needed at runtime)
#   sh install.sh --source         # force a build from the GitHub tarball (needs Node >= 20 + npm)
#   sh install.sh --version 0.4.0  # install a specific release version (binary mode)
#   sh install.sh --dir ~/bin      # install somewhere else
#   sh install.sh --force          # overwrite a foreign file named "mup"
#
# Environment overrides: MUP_REPO, MUP_INSTALL_DIR, MUP_SRC, MUP_REF, MUP_VERSION
#
# The binary is ad-hoc signed and not notarized. If Gatekeeper blocks it on the
# first run: right-click > Open, or xattr -d com.apple.quarantine <path>.

set -eu

REPO="${MUP_REPO:-Melieahs/mup}"
INSTALL_DIR="${MUP_INSTALL_DIR:-$HOME/.local/bin}"
MODE="auto"
VERSION="${MUP_VERSION:-latest}"
REF="${MUP_REF:-main}"
FORCE=0

usage() {
  sed -n '2,20p' "$0" 2>/dev/null | sed 's/^# \{0,1\}//'
}

die() { printf 'mup-install: %s\n' "$*" >&2; exit 1; }
note() { printf 'mup-install: %s\n' "$*" >&2; }

while [ $# -gt 0 ]; do
  case "$1" in
    --binary) MODE="binary" ;;
    --source) MODE="source" ;;
    --auto) MODE="auto" ;;
    --version) shift; [ $# -gt 0 ] || die "--version needs a value"; VERSION="$1" ;;
    --dir) shift; [ $# -gt 0 ] || die "--dir needs a value"; INSTALL_DIR="$1" ;;
    --force) FORCE=1 ;;
    -h|--help) usage; exit 0 ;;
    *) die "unknown option: $1 (try --help)" ;;
  esac
  shift
done

[ "$(uname -s)" = "Darwin" ] || die "mup only runs on macOS"

case "$(uname -m)" in
  x86_64|amd64) ARCH="x86_64"; BIN_ARCH="x64" ;;
  arm64|aarch64) ARCH="arm64"; BIN_ARCH="arm64" ;;
  *) die "unsupported CPU architecture: $(uname -m)" ;;
esac

TMP="$(mktemp -d "${TMPDIR:-/tmp}/mup-install.XXXXXX")"
trap 'rm -rf "$TMP"' EXIT INT TERM

need() { command -v "$1" >/dev/null 2>&1 || die "missing required command: $1"; }

# A real mup answers "mup <version>" on --version.
is_mup_binary() {
  [ -x "$1" ] || return 1
  out="$("$1" --version 2>/dev/null | head -n 1 || true)"
  case "$out" in
    mup\ *) return 0 ;;
  esac
  return 1
}

# Fail fast before a long build if the target name is taken by something else.
precheck_dest() {
  if [ -e "$INSTALL_DIR/mup" ] && [ "$FORCE" -ne 1 ] && ! is_mup_binary "$INSTALL_DIR/mup"; then
    die "$INSTALL_DIR/mup already exists and is not mup (use --force to overwrite)"
  fi
}

# --- source location ---------------------------------------------------------
# When run from a checkout ("sh install.sh"), build the checkout itself.
# Otherwise fetch the release tarball (or MUP_REF) from GitHub.
script_src() {
  if [ -n "${MUP_SRC:-}" ] && [ -f "${MUP_SRC}/package.json" ]; then
    printf '%s' "${MUP_SRC}"
    return 0
  fi
  dir="$(CDPATH= cd -- "$(dirname -- "$0")" 2>/dev/null && pwd || true)"
  if [ -n "$dir" ] && [ -f "$dir/package.json" ] && grep -q '"name": *"mup"' "$dir/package.json" 2>/dev/null; then
    printf '%s' "$dir"
    return 0
  fi
  return 1
}

fetch_source() {
  need curl
  need tar
  note "downloading source: https://codeload.github.com/$REPO/tar.gz/$REF"
  curl -fsSL "https://codeload.github.com/$REPO/tar.gz/$REF" | tar xz -C "$TMP" \
    || die "failed to download source tarball (ref: $REF)"
  srcdir="$(find "$TMP" -maxdepth 1 -type d -name 'mup-*' ! -name 'mup-install.*' | head -n 1)"
  [ -n "$srcdir" ] && [ -f "$srcdir/package.json" ] || die "unexpected tarball layout"
  printf '%s' "$srcdir"
}

node_major() {
  node -p 'process.versions.node.split(".")[0]' 2>/dev/null || printf '0'
}

build_from_source() {
  need node
  need npm
  major="$(node_major)"
  [ "$major" -ge 20 ] 2>/dev/null || die "Node >= 20 is required to build from source (found $(node -v 2>/dev/null || echo none))"
  src="$(script_src || fetch_source)"
  note "building from $src"
  (
    cd "$src"
    npm ci --no-audit --no-fund >/dev/null 2>&1 || npm install --no-audit --no-fund >/dev/null 2>&1 \
      || die "npm install failed in $src"
    if npm run build >/dev/null 2>&1 && npm run build:sea >/dev/null 2>&1; then
      bin="$(ls dist/mup-*-darwin-"$BIN_ARCH" 2>/dev/null | head -n 1)"
      [ -n "$bin" ] || die "build:sea produced no binary for darwin-$ARCH"
      cp "$bin" "$TMP/mup"
    else
      note "SEA build unavailable; falling back to the Node-based CLI"
      npm run build >/dev/null 2>&1 || die "npm run build failed in $src"
      rm -rf "$TMP/dist"
      cp -R dist "$TMP/dist"
      # The shim points at the persistent copy installed under INSTALL_DIR.
      printf '#!/bin/sh\nexec node "%s/.mup-dist/index.js" "$@"\n' "$INSTALL_DIR" > "$TMP/mup"
    fi
  )
}

# --- binary mode -------------------------------------------------------------
release_url() {
  if [ "$VERSION" = "latest" ]; then
    api="https://api.github.com/repos/$REPO/releases/latest"
    json="$(curl -fsSL "$api" 2>/dev/null || true)"
    [ -n "$json" ] || return 1
    url="$(printf '%s' "$json" | tr ',' '\n' \
      | sed -n 's/.*"browser_download_url": *"\([^"]*darwin-'"$BIN_ARCH"'[^"]*\)".*/\1/p' \
      | head -n 1)"
    [ -n "$url" ] && printf '%s' "$url"
  else
    printf '%s/releases/download/v%s/mup-%s-darwin-%s' "https://github.com/$REPO" "$VERSION" "$VERSION" "$BIN_ARCH"
  fi
}

fetch_binary() {
  need curl
  url="$(release_url || true)"
  [ -n "$url" ] || return 1
  note "downloading $url"
  curl -fsSL -o "$TMP/mup" "$url" || return 1
  # optional checksum asset from the same release (first field + asset name "mup")
  curl -fsSL -o "$TMP/mup.sha256" "${url}.sha256" 2>/dev/null || true
  if [ -s "$TMP/mup.sha256" ]; then
    hash="$(awk 'NR == 1 { print $1 }' "$TMP/mup.sha256")"
    [ -n "$hash" ] || die "empty checksum asset"
    printf '%s  mup\n' "$hash" > "$TMP/mup.check"
    ( cd "$TMP" && shasum -a 256 -c mup.check >/dev/null 2>&1 ) || die "SHA-256 verification failed"
    note "SHA-256 verified"
  fi
  return 0
}

# --- install -----------------------------------------------------------------
install_file() {
  mkdir -p "$INSTALL_DIR" || die "cannot create $INSTALL_DIR"
  dest="$INSTALL_DIR/mup"
  if [ -e "$dest" ] && [ "$FORCE" -ne 1 ] && ! is_mup_binary "$dest"; then
    die "$dest already exists and is not mup (use --force to overwrite)"
  fi
  if [ -d "$TMP/dist" ]; then
    rm -rf "$INSTALL_DIR/.mup-dist"
    cp -R "$TMP/dist" "$INSTALL_DIR/.mup-dist" || die "cannot write to $INSTALL_DIR"
  else
    rm -rf "$INSTALL_DIR/.mup-dist"
  fi
  cp "$TMP/mup" "$dest.new.$$" || die "cannot write to $INSTALL_DIR"
  chmod 755 "$dest.new.$$"
  mv -f "$dest.new.$$" "$dest"
  note "installed $("$dest" --version 2>/dev/null | head -n 1 || echo mup) to $dest"
}

precheck_dest

case "$MODE" in
  binary)
    fetch_binary || die "no compatible release binary found (try: sh install.sh --source)"
    install_file
    ;;
  source)
    build_from_source
    install_file
    ;;
  auto)
    if fetch_binary; then
      install_file
    else
      note "no prebuilt release binary available for darwin-$ARCH; building from source"
      build_from_source
      install_file
    fi
    ;;
esac

case ":$PATH:" in
  *":$INSTALL_DIR:"*) ;;
  *) note "add this to your shell profile: export PATH=\"$INSTALL_DIR:\$PATH\"" ;;
esac
note "done. Run: mup --version"