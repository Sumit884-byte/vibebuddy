"""Quick check that VibeBuddy installs and its core pieces work on this platform.
Used by CI on macOS, Windows and Linux: `uv run python scripts/smoke_test.py`.
Doesn't need Ollama or a microphone."""

import os
import sys
import tempfile
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
os.environ["VIBEBUDDY_PROFILE"] = tempfile.mkdtemp()
sys.argv = [sys.argv[0]]

import app  # noqa: E402
import vibebuddy as v  # noqa: E402

apple_silicon = sys.platform == "darwin" and v.platform.machine() == "arm64"
assert v.USE_MLX == apple_silicon, "wrong hearing backend for this platform"
print(f"platform: {sys.platform} {v.platform.machine()}, hearing: {'MLX' if v.USE_MLX else 'faster-whisper'}")

# The rest of the speech stack has wheels here.
import kokoro_onnx  # noqa: E402,F401
import onnxruntime  # noqa: E402,F401
import sherpa_onnx  # noqa: E402,F401
import webrtcvad  # noqa: E402

assert webrtcvad.Vad(2).is_speech(b"\0" * 960, 16000) is False

# Hearing runs end to end with a small model.
tiny = "mlx-community/whisper-tiny" if v.USE_MLX else "tiny"
result = v.whisper_transcribe(np.zeros(16000, dtype=np.float32), tiny, "en", "Glossary: Buddy.")
assert {"text", "language", "segments"} <= result.keys(), result
print("transcribe ok:", repr(result["text"].strip()))

# Settings and the assistant's name.
s = v.Settings({})
assert s["assistant_name"] == "Buddy"
s.update({"assistant_name": "Nova"})
assert v.assistant_name() == "Nova" and v.is_real_interruption("Nova", 0.3)
assert v.tidy_sentence("Hi 😏 *there*.") == "Hi there."
print("settings ok")

# The launcher knows where to put things.
print("logs:", app.LOG_DIR, "| app window browser:", app.find_app_browser())
assert (ROOT / "web" / "dist" / "index.html").exists(), "build the web UI first (cd web && npm run build)"
print("smoke test passed")
