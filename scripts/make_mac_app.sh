#!/bin/bash
# Builds VibeBuddy.app: a native Mac window around the local VibeBuddy server.
# Usage: ./scripts/make_mac_app.sh            -> dist/VibeBuddy.app
#        ./scripts/make_mac_app.sh --install  -> also installs it to /Applications
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
APP="$ROOT/dist/VibeBuddy.app"

echo "Building web UI..."
(cd "$ROOT/web" && npm run build >/dev/null)

echo "Syncing Python environment..."
(cd "$ROOT" && uv sync >/dev/null)

echo "Assembling $APP"
rm -rf "$APP"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"

# Icon: icon.png -> VibeBuddy.icns
ICONSET="$ROOT/dist/build/VibeBuddy.iconset"
rm -rf "$ICONSET" && mkdir -p "$ICONSET"
for size in 16 32 128 256 512; do
  sips -z $size $size "$ROOT/scripts/icon.png" --out "$ICONSET/icon_${size}x${size}.png" >/dev/null
  sips -z $((size * 2)) $((size * 2)) "$ROOT/scripts/icon.png" --out "$ICONSET/icon_${size}x${size}@2x.png" >/dev/null
done
iconutil -c icns "$ICONSET" -o "$APP/Contents/Resources/VibeBuddy.icns"

cat > "$APP/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleName</key><string>VibeBuddy</string>
  <key>CFBundleDisplayName</key><string>VibeBuddy</string>
  <key>CFBundleIdentifier</key><string>local.vibebuddy.web</string>
  <key>CFBundleVersion</key><string>0.1.0</string>
  <key>CFBundleShortVersionString</key><string>0.1.0</string>
  <key>CFBundleExecutable</key><string>VibeBuddy</string>
  <key>CFBundleIconFile</key><string>VibeBuddy</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>LSMinimumSystemVersion</key><string>12.0</string>
  <key>NSHighResolutionCapable</key><true/>
  <key>NSMicrophoneUsageDescription</key>
  <string>VibeBuddy listens to your voice so you can talk to your assistant. Audio stays on this Mac.</string>
</dict>
</plist>
PLIST

# The app runs the project in place, so code changes apply without rebuilding.
cat > "$APP/Contents/MacOS/VibeBuddy" <<LAUNCHER
#!/bin/bash
export PATH="/opt/homebrew/bin:/usr/local/bin:\$PATH"
cd "$ROOT"
exec "$ROOT/.venv/bin/python" "$ROOT/app.py"
LAUNCHER
chmod +x "$APP/Contents/MacOS/VibeBuddy"
printf 'APPL????' > "$APP/Contents/PkgInfo"
# A local (ad-hoc) signature: unsigned bundles are often skipped by Spotlight.
codesign --force --deep -s - "$APP" >/dev/null 2>&1 || true

if [[ "${1:-}" == "--install" ]]; then
  # /Applications is what Spotlight and Launchpad index; fall back to ~/Applications.
  DEST=/Applications
  [[ -w "$DEST" ]] || { DEST="$HOME/Applications"; mkdir -p "$DEST"; }
  rm -rf "$DEST/VibeBuddy.app"
  ditto "$APP" "$DEST/VibeBuddy.app"
  LSREG=/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister
  "$LSREG" -f "$DEST/VibeBuddy.app" || true
  mdimport "$DEST/VibeBuddy.app" 2>/dev/null || true
  echo "Installed to $DEST/VibeBuddy.app"
fi
echo "Done: $APP"
