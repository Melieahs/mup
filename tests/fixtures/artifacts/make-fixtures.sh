#!/bin/sh
set -eu
here=$(cd "$(dirname "$0")" && pwd)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
app="$work/Hello.app"
rm -rf "$here/Hello.app"
mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources"
cat > "$app/Contents/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleDevelopmentRegion</key>
  <string>en</string>
  <key>CFBundleExecutable</key>
  <string>Hello</string>
  <key>CFBundleIdentifier</key>
  <string>com.example.hello</string>
  <key>CFBundleName</key>
  <string>Hello</string>
  <key>CFBundlePackageType</key>
  <string>APPL</string>
  <key>CFBundleShortVersionString</key>
  <string>1.0.0</string>
  <key>CFBundleVersion</key>
  <string>1</string>
</dict>
</plist>
PLIST
cat > "$app/Contents/MacOS/Hello" <<'LAUNCHER'
#!/bin/sh
echo hello from mup fixture
LAUNCHER
chmod +x "$app/Contents/MacOS/Hello"
cp -R "$app" "$here/Hello.app"
rm -rf "$here/hello-1.0.0.zip" "$here/hello-1.0.0.dmg" "$here/hello-1.0.0.iso" "$here/SHA256SUMS"
(cd "$here" && ditto -c -k --sequesterRsrc --keepParent "Hello.app" "hello-1.0.0.zip")
rm -rf "$work/Hello.app"
(cd "$here" && hdiutil create -volname Hello -srcfolder "Hello.app" -ov -quiet -format UDZO "hello-1.0.0.dmg")
# ISO 9660 image of the same bundle (macOS app mirrors often ship .iso).
rm -rf "$work/iso"
mkdir -p "$work/iso"
cp -R "$here/Hello.app" "$work/iso/Hello.app"
(cd "$here" && hdiutil makehybrid -iso -joliet -default-volume-name Hello -o "hello-1.0.0.iso" "$work/iso" -quiet)
(cd "$here" && shasum -a 256 "hello-1.0.0.zip" "hello-1.0.0.dmg" "hello-1.0.0.iso" > SHA256SUMS)
echo "fixtures written to $here"
cat "$here/SHA256SUMS"
