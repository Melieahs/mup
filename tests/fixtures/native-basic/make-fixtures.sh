#!/bin/sh
# Regenerate tests/fixtures/native-basic/HelloZip.zip (the https/http payload)
# and write its sha256 back into the manifests that point at it.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
mkdir -p "$work/HelloZip.app/Contents/MacOS"
cat > "$work/HelloZip.app/Contents/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleIdentifier</key><string>com.example.hellozip</string>
  <key>CFBundleName</key><string>HelloZip</string>
  <key>CFBundleDisplayName</key><string>HelloZip</string>
  <key>CFBundleShortVersionString</key><string>1.0.0</string>
  <key>CFBundleVersion</key><string>1</string>
  <key>CFBundleExecutable</key><string>HelloZip</string>
  <key>CFBundlePackageType</key><string>APPL</string>
</dict>
</plist>
PLIST
printf '#!/bin/sh\nexit 0\n' > "$work/HelloZip.app/Contents/MacOS/HelloZip"
chmod +x "$work/HelloZip.app/Contents/MacOS/HelloZip"
rm -f "$here/HelloZip.zip"
(cd "$work" && zip -qry "$here/HelloZip.zip" HelloZip.app)
sha=$(shasum -a 256 "$here/HelloZip.zip" | cut -d' ' -f1)
python3 - "$here" "$sha" <<'PY'
import json, os, sys
here, sha = sys.argv[1], sys.argv[2]
for name in ('https-zip.json', 'http-zip.json'):
    path = os.path.join(here, 'manifests', name)
    with open(path, encoding='utf-8') as f:
        doc = json.load(f)
    for artifact in doc['artifacts']:
        artifact['sha256'] = sha
    with open(path, 'w', encoding='utf-8') as f:
        json.dump(doc, f, indent=2)
        f.write('\n')
print('HelloZip.zip sha256 =', sha)
PY
