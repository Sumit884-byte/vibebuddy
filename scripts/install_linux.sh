#!/usr/bin/env bash
# Installs VibeBuddy on Linux: Python environment, web UI, and an app-menu entry.
# Usage: ./scripts/install_linux.sh
# Needs: uv (https://docs.astral.sh/uv/), Node.js 20+, Ollama (https://ollama.com), and
# Google Chrome, Chromium, Edge or Brave for the app window (otherwise it opens in your browser).
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

need() { command -v "$1" >/dev/null || { echo "Missing '$1'. $2" >&2; exit 1; }; }
need uv "Install it with: curl -LsSf https://astral.sh/uv/install.sh | sh"
need npm "Install Node.js 20 or newer (https://nodejs.org or your package manager)."

echo "Setting up Python packages..."
uv sync

echo "Building the interface..."
(cd web && npm ci && npm run build)

if command -v ollama >/dev/null; then
  echo "Downloading the language model (one time, about 5 GB)..."
  ollama pull qwen3:8b
else
  echo "Ollama isn't installed. Get it from https://ollama.com, then run: ollama pull qwen3:8b" >&2
fi

APPS="${XDG_DATA_HOME:-$HOME/.local/share}/applications"
mkdir -p "$APPS"
cat > "$APPS/vibebuddy.desktop" <<DESKTOP
[Desktop Entry]
Type=Application
Name=VibeBuddy
Comment=Local voice assistant
Exec="$ROOT/.venv/bin/python" "$ROOT/app.py"
Path=$ROOT
Icon=$ROOT/scripts/icon.png
Terminal=false
Categories=Utility;AudioVideo;
Keywords=voice;assistant;
DESKTOP
command -v update-desktop-database >/dev/null && update-desktop-database "$APPS" || true

echo
echo "Installed. Open VibeBuddy from your app menu, or run: uv run app.py"
echo "The first start downloads the speech models, so give it a few minutes."
