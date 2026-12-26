#!/usr/bin/env bash
# Installs VibeBuddy on Linux: Python environment, web UI, and an app-menu entry.
# From the downloaded tarball: ./install.sh  (copies VibeBuddy to ~/.local/share/vibebuddy/app)
# From a clone: ./scripts/install_linux.sh  (installs in place)
# Needs Ollama (https://ollama.com), and Google Chrome, Chromium, Edge or Brave for the app
# window (otherwise it opens in your browser). uv is installed if missing; Node.js 20+ only
# from a clone.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
if [[ -f "$ROOT/RELEASE" ]]; then
  # A downloaded release: install to a fixed place, keeping models and your profile on updates.
  DEST="${XDG_DATA_HOME:-$HOME/.local/share}/vibebuddy/app"
  if [[ "$ROOT" != "$DEST" ]]; then
    echo "Copying VibeBuddy to $DEST..."
    mkdir -p "$DEST"
    (cd "$ROOT" && tar --exclude=./.venv --exclude=./models --exclude=./profile -cf - .) \
      | (cd "$DEST" && tar -xf -)
    ROOT="$DEST"
  fi
fi
cd "$ROOT"

need() { command -v "$1" >/dev/null || { echo "Missing '$1'. $2" >&2; exit 1; }; }
if ! command -v uv >/dev/null; then
  echo "Installing uv (the Python package manager)..."
  curl -LsSf https://astral.sh/uv/install.sh | sh
  export PATH="$HOME/.local/bin:$PATH"
fi
need uv "Install it with: curl -LsSf https://astral.sh/uv/install.sh | sh"

echo "Setting up Python packages..."
uv sync

if [[ -f RELEASE && -f web/dist/index.html ]]; then
  echo "The interface is already built."
else
  need npm "Install Node.js 20 or newer (https://nodejs.org or your package manager)."
  echo "Building the interface..."
  (cd web && npm ci && npm run build)
fi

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
