"""VibeBuddy as a Mac app: starts the server and shows the UI in a native window.

Run directly with `uv run app.py`, or build VibeBuddy.app with `./scripts/make_mac_app.sh`.
"""

import os
import socket
import subprocess
import sys
import threading
import time
import urllib.request
from pathlib import Path

import webview

ROOT = Path(__file__).resolve().parent
PORT = int(os.environ.get("VIBEBUDDY_PORT") or "8765")
URL = f"http://localhost:{PORT}"
LOG_DIR = Path.home() / "Library" / "Logs" / "VibeBuddy"
ICON = ROOT / "scripts" / "icon.png"

LOADING_HTML = """<!doctype html><html><body style="margin:0;height:100vh;display:grid;
place-items:center;background:#0a0a0a;color:#a1a1aa;font:15px -apple-system,sans-serif">
<div style="text-align:center"><div style="width:96px;height:96px;margin:0 auto 24px;
border-radius:50%;background:linear-gradient(135deg,#a78bfa,#f472b6,#7dd3fc);
box-shadow:0 0 60px #d946ef88;animation:p 1.6s ease-in-out infinite"></div>
Waking VibeBuddy up&hellip;<br><small style="opacity:.6">Loading speech and language models</small></div>
<style>@keyframes p{50%{transform:scale(.85);opacity:.7}}</style></body></html>"""


def server_up() -> bool:
    try:
        with urllib.request.urlopen(URL, timeout=1) as r:
            return r.status == 200
    except Exception:
        return False


def port_busy() -> bool:
    with socket.socket() as s:
        return s.connect_ex(("127.0.0.1", PORT)) == 0


def allow_microphone() -> None:
    """pywebview doesn't answer WebKit's microphone request; grant it for VibeBuddy's own page.
    (macOS still asks you once, using the app's NSMicrophoneUsageDescription.)"""
    import objc
    from webview.platforms.cocoa import BrowserView

    class BrowserDelegate(objc.Category(BrowserView.BrowserDelegate)):
        def webView_requestMediaCapturePermissionForOrigin_initiatedByFrame_type_decisionHandler_(
                self, webview_, origin, frame, media_type, handler):
            local = str(origin.host()) in ("localhost", "127.0.0.1")
            handler(1 if local else 0)  # WKPermissionDecisionGrant / Deny


MIC_REASON = "VibeBuddy listens to your voice so you can talk to your assistant. Audio stays on this Mac."


def enable_capture(window) -> None:
    """Let VibeBuddy's own page (http://localhost) use the mic; WebKit normally wants HTTPS."""
    from webview.platforms.cocoa import BrowserView

    try:
        prefs = BrowserView.instances[window.uid].webview.configuration().preferences()
    except Exception:
        return
    prefs.setValue_forKey_(False, "mediaCaptureRequiresSecureConnection")
    prefs.setValue_forKey_(False, "getUserMediaRequiresFocus")


def brand_app() -> None:
    """The app runs Python, so the 'main bundle' is Python's, not VibeBuddy.app's. Give it
    VibeBuddy's name, icon and microphone description: WebKit only offers the microphone
    to pages when the main bundle declares NSMicrophoneUsageDescription."""
    try:
        from AppKit import NSApplication, NSImage
        from Foundation import NSBundle

        info = NSBundle.mainBundle().infoDictionary()
        info["CFBundleName"] = "VibeBuddy"
        info["NSMicrophoneUsageDescription"] = MIC_REASON
        if ICON.exists():
            NSApplication.sharedApplication().setApplicationIconImage_(
                NSImage.alloc().initWithContentsOfFile_(str(ICON)))
    except Exception:
        pass


def main() -> None:
    LOG_DIR.mkdir(parents=True, exist_ok=True)
    server = None
    if not port_busy():
        log = open(LOG_DIR / "server.log", "a")
        server = subprocess.Popen(
            [sys.executable, str(ROOT / "vibebuddy.py"), "--no-browser", "--port", str(PORT)],
            cwd=ROOT, stdout=log, stderr=subprocess.STDOUT)

    window = webview.create_window("VibeBuddy", html=LOADING_HTML, width=1280, height=820,
                                   min_size=(900, 600), background_color="#0a0a0a")

    def wait_for_server():
        for _ in range(900):  # first launch may download models
            if server_up():
                window.load_url(URL)
                return
            if server is not None and server.poll() is not None:
                window.load_html(LOADING_HTML.replace(
                    "Waking VibeBuddy up&hellip;", "VibeBuddy couldn't start.").replace(
                    "Loading speech and language models",
                    f"See {LOG_DIR / 'server.log'}. Is Ollama running?"))
                return
            time.sleep(1)

    allow_microphone()
    brand_app()
    window.events.before_load += lambda: enable_capture(window)
    threading.Thread(target=wait_for_server, daemon=True).start()
    try:
        webview.start(private_mode=False)
    finally:
        if server is not None:
            server.terminate()
            try:
                server.wait(timeout=5)
            except subprocess.TimeoutExpired:
                server.kill()


if __name__ == "__main__":
    main()
