#!/usr/bin/env bash
# Copies what a downloaded VibeBuddy needs to run into one folder: the engine, the built
# interface (so no Node.js is needed), the Meet extension, the installers and the icons.
# Usage: ./scripts/stage_release.sh OUT_DIR VERSION      (run `cd web && npm run build` first)
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
OUT="$1"
VERSION="$2"
cd "$ROOT"
[[ -f web/dist/index.html ]] || { echo "web/dist is missing: run 'cd web && npm ci && npm run build'" >&2; exit 1; }

rm -rf "$OUT"
mkdir -p "$OUT/scripts" "$OUT/web"
cp app.py vibebuddy.py bengali_tts.py expressive.py hardware.py mathcode.py meeting.py search.py updates.py \
   pyproject.toml uv.lock LICENSE README.md "$OUT/"
git ls-files extension | while read -r f; do mkdir -p "$OUT/$(dirname "$f")"; cp "$f" "$OUT/$f"; done
cp scripts/icon.png scripts/icon.ico scripts/install_windows.ps1 scripts/install_linux.sh "$OUT/scripts/"
cp -R web/dist "$OUT/web/dist"
echo "$VERSION ($(git rev-parse --short HEAD))" > "$OUT/RELEASE"
echo "Staged VibeBuddy $VERSION in $OUT"
