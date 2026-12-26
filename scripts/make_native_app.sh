#!/bin/bash
# Builds the native VibeBuddy.app from mac/. It starts and talks to the Python engine
# (vibebuddy.py) in this folder, so every feature, setting and chat is shared with the web UI.
# Usage: ./scripts/make_native_app.sh            -> dist/native/VibeBuddy.app
#        ./scripts/make_native_app.sh --install  -> also installs it to /Applications
#        ./scripts/make_native_app.sh --release 1.0.0 -> dist/VibeBuddy-macOS.dmg to share:
#          the engine and uv ride inside the app; on first launch it sets itself up in
#          ~/Library/Application Support/VibeBuddy, so it doesn't need this folder.
# Needs only the Xcode Command Line Tools (no Xcode).
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
APP="$ROOT/dist/native/VibeBuddy.app"
UV_VERSION=0.12.20   # the uv bundled into release builds
MODE="${1:-}"
VERSION=1.0.0
if [[ "$MODE" == "--release" ]]; then
  VERSION="${2:?usage: make_native_app.sh --release VERSION}"
  APP="$ROOT/dist/release/VibeBuddy.app"
fi

echo "Compiling the native app..."
(cd "$ROOT/mac" && swift build -c release)
BIN="$(cd "$ROOT/mac" && swift build -c release --show-bin-path)/VibeBuddy"

echo "Assembling $APP"
rm -rf "$APP"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"
cp "$BIN" "$APP/Contents/MacOS/VibeBuddy"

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
  <key>CFBundleIdentifier</key><string>local.vibebuddy.native</string>
  <key>CFBundleVersion</key><string>$VERSION</string>
  <key>CFBundleShortVersionString</key><string>$VERSION</string>
  <key>CFBundleExecutable</key><string>VibeBuddy</string>
  <key>CFBundleIconFile</key><string>VibeBuddy</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>LSMinimumSystemVersion</key><string>14.0</string>
  <key>LSApplicationCategoryType</key><string>public.app-category.productivity</string>
  <key>NSHighResolutionCapable</key><true/>
  <key>NSAppSleepDisabled</key><true/>
  <key>NSMicrophoneUsageDescription</key>
  <string>VibeBuddy listens to your voice so you can talk to your assistant. Audio stays on this Mac.</string>
  <key>NSAppTransportSecurity</key>
  <dict><key>NSAllowsLocalNetworking</key><true/></dict>
$( [[ "$MODE" == "--release" ]] || echo "  <key>VibeBuddyRoot</key><string>$ROOT</string>" )
</dict>
</plist>
PLIST
printf 'APPL????' > "$APP/Contents/PkgInfo"

if [[ "$MODE" == "--release" ]]; then
  "$ROOT/scripts/stage_release.sh" "$APP/Contents/Resources/engine" "$VERSION"
  echo "Adding uv $UV_VERSION..."
  TMP="$(mktemp -d)"
  curl -fsSL "https://github.com/astral-sh/uv/releases/download/$UV_VERSION/uv-aarch64-apple-darwin.tar.gz" \
    | tar -xz -C "$TMP"
  cp "$TMP/uv-aarch64-apple-darwin/uv" "$APP/Contents/Resources/uv"
  rm -rf "$TMP"
fi
codesign --force --deep -s - "$APP" >/dev/null

if [[ "$MODE" == "--release" ]]; then
  DMG="$ROOT/dist/VibeBuddy-macOS.dmg"
  STAGE="$ROOT/dist/release/dmg"
  rm -rf "$STAGE" "$DMG" && mkdir -p "$STAGE"
  ditto "$APP" "$STAGE/VibeBuddy.app"
  ln -s /Applications "$STAGE/Applications"
  hdiutil create -volname "VibeBuddy" -srcfolder "$STAGE" -ov -format UDZO "$DMG" >/dev/null
  rm -rf "$STAGE"
  echo "Done: $DMG"
  exit 0
fi

if [[ "${1:-}" == "--install" ]]; then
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
