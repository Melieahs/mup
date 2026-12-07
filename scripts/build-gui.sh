#!/usr/bin/env bash
# Build mup-gen.app (SwiftUI manifest generator) from mup/gui.
# Default: release build for the host architecture (x86_64 on Intel), ad-hoc signed.
# Usage: bash scripts/build-gui.sh [--universal] [--arch x86_64|arm64|universal]
#        [--configuration release|debug] [--out DIR] [--sign adhoc|none] [--version X.Y.Z]
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
GUI="$ROOT/gui"
ARCH="x86_64"
CONFIG="release"
OUT="$ROOT/dist"
SIGN="adhoc"
VERSION=""

while [[ $# -gt 0 ]]; do
  case "$1" in
    --universal) ARCH=universal; shift ;;
    --arch) ARCH="${2:?--arch needs a value}"; shift 2 ;;
    --arch=*) ARCH="${1#*=}"; shift ;;
    --configuration) CONFIG="${2:?--configuration needs a value}"; shift 2 ;;
    --configuration=*) CONFIG="${1#*=}"; shift ;;
    --out) OUT="${2:?--out needs a value}"; shift 2 ;;
    --out=*) OUT="${1#*=}"; shift ;;
    --sign) SIGN="${2:?--sign needs a value}"; shift 2 ;;
    --sign=*) SIGN="${1#*=}"; shift ;;
    --version) VERSION="${2:?--version needs a value}"; shift 2 ;;
    --version=*) VERSION="${1#*=}"; shift ;;
    -h|--help) sed -n '2,9p' "$0"; exit 0 ;;
    *) echo "unknown option: $1" >&2; exit 2 ;;
  esac
done

case "$ARCH" in universal|x86_64|arm64) ;; *) echo "unsupported arch: $ARCH" >&2; exit 2 ;; esac
case "$CONFIG" in release|debug) ;; *) echo "unsupported configuration: $CONFIG" >&2; exit 2 ;; esac
case "$SIGN" in adhoc|none) ;; *) echo "unsupported signing mode: $SIGN" >&2; exit 2 ;; esac

VERSION_FILE="$GUI/Sources/MupGenCore/VERSION"
if [[ ! -f "$VERSION_FILE" ]]; then
  echo "missing version file: $VERSION_FILE" >&2
  exit 1
fi
FILE_VERSION="$(tr -d '[:space:]' < "$VERSION_FILE")"
if [[ -z "$FILE_VERSION" ]]; then
  echo "empty version file: $VERSION_FILE" >&2
  exit 1
fi
VERSION="${VERSION:-$FILE_VERSION}"

command -v swift >/dev/null 2>&1 || { echo "swift not found; install Xcode command line tools" >&2; exit 1; }
command -v lipo >/dev/null 2>&1 || { echo "lipo not found" >&2; exit 1; }
command -v plutil >/dev/null 2>&1 || { echo "plutil not found" >&2; exit 1; }

build_arch() {
  local arch="$1"
  local scratch="$GUI/.build/$arch"
  swift build --package-path "$GUI" -c "$CONFIG" --arch "$arch" --scratch-path "$scratch" >/dev/null
  swift build --package-path "$GUI" -c "$CONFIG" --arch "$arch" --scratch-path "$scratch" --show-bin-path 2>/dev/null
}

echo "Building mup-gen ($CONFIG, $ARCH)…"
STAGE="$(mktemp -d "${TMPDIR:-/tmp}/mup-gen-build.XXXXXX")"
trap 'rm -rf "$STAGE"' EXIT

if [[ "$ARCH" == "universal" ]]; then
  BIN_X86="$(build_arch x86_64)"
  BIN_ARM="$(build_arch arm64)"
  lipo -create "$BIN_X86/mup-gen" "$BIN_ARM/mup-gen" -output "$STAGE/mup-gen"
else
  BIN="$(build_arch "$ARCH")"
  cp "$BIN/mup-gen" "$STAGE/mup-gen"
fi
chmod +x "$STAGE/mup-gen"

APP="$OUT/mup-gen.app"
rm -rf "$APP"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"
cp "$STAGE/mup-gen" "$APP/Contents/MacOS/mup-gen"

cat > "$APP/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleDevelopmentRegion</key>
  <string>zh_CN</string>
  <key>CFBundleExecutable</key>
  <string>mup-gen</string>
  <key>CFBundleIdentifier</key>
  <string>dev.melieahs.mup-gen</string>
  <key>CFBundleInfoDictionaryVersion</key>
  <string>6.0</string>
  <key>CFBundleName</key>
  <string>mup-gen</string>
  <key>CFBundleDisplayName</key>
  <string>mup-gen</string>
  <key>CFBundlePackageType</key>
  <string>APPL</string>
  <key>CFBundleShortVersionString</key>
  <string>${VERSION}</string>
  <key>CFBundleVersion</key>
  <string>1</string>
  <key>LSMinimumSystemVersion</key>
  <string>14.0</string>
  <key>LSApplicationCategoryType</key>
  <string>public.app-category.developer-tools</string>
  <key>NSHighResolutionCapable</key>
  <true/>
  <key>NSPrincipalClass</key>
  <string>NSApplication</string>
  <key>NSSupportsAutomaticGraphicsSwitching</key>
  <true/>
</dict>
</plist>
PLIST
printf 'APPL????' > "$APP/Contents/PkgInfo"

if [[ "$SIGN" == "adhoc" ]]; then
  codesign --force --deep --sign - "$APP" >/dev/null
fi

plutil -lint "$APP/Contents/Info.plist" >/dev/null
echo "Built $APP"
echo "  architectures: $(lipo -archs "$APP/Contents/MacOS/mup-gen")"
if [[ "$SIGN" == "adhoc" ]]; then
  codesign -dv "$APP" 2>&1 | sed -n "1,3p"
fi
echo "Run: open \"$APP\""
