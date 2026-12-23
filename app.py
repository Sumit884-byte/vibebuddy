"""VibeBuddy as a desktop app: starts the engine and shows the UI in its own window.

- macOS: a native window (pywebview). The Swift app in mac/ is the main Mac app.
- Windows: an Edge (or Chrome) app window, installed by scripts/install_windows.ps1.
- Linux: a Chrome/Chromium/Edge/Brave app window, installed by scripts/install_linux.sh.

Run directly with `uv run app.py`. When the window closes, the engine stops.
"""

import os
import shutil
import socket
import subprocess
import sys
import threading
import time
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent
PORT = int(os.environ.get("VIBEBUDDY_PORT") or "8765")
URL = f"http://localhost:{PORT}"

if sys.platform == "darwin":
    LOG_DIR = Path.home() / "Library" / "Logs" / "VibeBuddy"
    DATA_DIR = Path.home() / "Library" / "Application Support" / "VibeBuddy"
elif sys.platform == "win32":
    base = Path(os.environ.get("LOCALAPPDATA") or Path.home() / "AppData" / "Local") / "VibeBuddy"
    LOG_DIR, DATA_DIR = base / "Logs", base
else:
    LOG_DIR = Path(os.environ.get("XDG_STATE_HOME") or Path.home() / ".local" / "state") / "vibebuddy"
    DATA_DIR = Path(os.environ.get("XDG_DATA_HOME") or Path.home() / ".local" / "share") / "vibebuddy"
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


def start_engine() -> subprocess.Popen | None:
    """Starts vibebuddy.py unless an engine is already running (e.g. a second launch)."""
    LOG_DIR.mkdir(parents=True, exist_ok=True)
    if port_busy():
        return None
    log = open(LOG_DIR / "server.log", "a")
    python = sys.executable
    if sys.platform == "win32" and python.lower().endswith("pythonw.exe"):
        python = python[:-5] + ".exe"  # the engine's output goes to the log either way
    return subprocess.Popen(
        [python, str(ROOT / "vibebuddy.py"), "--no-browser", "--port", str(PORT)],
        cwd=ROOT, stdout=log, stderr=subprocess.STDOUT,
        creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))


def stop_engine(server: subprocess.Popen | None) -> None:
    if server is None:
        return
    server.terminate()
    try:
        server.wait(timeout=5)
    except subprocess.TimeoutExpired:
        server.kill()


def failed_html() -> str:
    return LOADING_HTML.replace("Waking VibeBuddy up&hellip;", "VibeBuddy couldn't start.").replace(
        "Loading speech and language models",
        f"See {LOG_DIR / 'server.log'}. Is Ollama installed and running?")


def run_mac_window(server: subprocess.Popen | None) -> None:
    import webview

    window = webview.create_window("VibeBuddy", html=LOADING_HTML, width=1280, height=820,
                                   min_size=(900, 600), background_color="#0a0a0a")

    def wait_for_server():
        for _ in range(900):  # first launch may download models
            if server_up():
                window.load_url(URL)
                return
            if server is not None and server.poll() is not None:
                window.load_html(failed_html())
                return
            time.sleep(1)

    allow_microphone()
    brand_app()
    window.events.before_load += lambda: enable_capture(window)
    threading.Thread(target=wait_for_server, daemon=True).start()
    webview.start(private_mode=False)


# Browsers that can show a page as its own app window (--app), in order of preference.
APP_BROWSERS = {
    "win32": [
        r"%ProgramFiles(x86)%\Microsoft\Edge\Application\msedge.exe",
        r"%ProgramFiles%\Microsoft\Edge\Application\msedge.exe",
        r"%ProgramFiles%\Google\Chrome\Application\chrome.exe",
        r"%ProgramFiles(x86)%\Google\Chrome\Application\chrome.exe",
        r"%LOCALAPPDATA%\Google\Chrome\Application\chrome.exe",
        r"%ProgramFiles%\BraveSoftware\Brave-Browser\Application\brave.exe",
        "msedge", "chrome",
    ],
    "linux": ["google-chrome", "google-chrome-stable", "chromium", "chromium-browser",
              "microsoft-edge", "microsoft-edge-stable", "brave-browser", "vivaldi"],
    "darwin": ["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
               "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
               "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge"],
}


def find_app_browser() -> str | None:
    key = "linux" if sys.platform.startswith("linux") else sys.platform
    for candidate in APP_BROWSERS.get(key, []):
        path = os.path.expandvars(candidate)
        if os.path.isabs(path):
            if os.path.exists(path):
                return path
        elif found := shutil.which(path):
            return found
    return None


def loading_page() -> Path:
    """A local page shown while the engine starts; it moves to VibeBuddy once it answers."""
    page = DATA_DIR / "loading.html"
    page.parent.mkdir(parents=True, exist_ok=True)
    script = f"""<script>
    async function check() {{
      try {{ await fetch("{URL}/", {{mode: "no-cors", cache: "no-store"}}); location.replace("{URL}") }}
      catch (e) {{ setTimeout(check, 1000) }}
    }}
    check()
    </script>"""
    page.write_text(LOADING_HTML.replace("</body>", script + "</body>"), encoding="utf-8")
    return page


def run_app_window(server: subprocess.Popen | None) -> None:
    """Windows and Linux: VibeBuddy in an Edge/Chrome app window with its own profile, so it
    gets its own taskbar entry and remembers the microphone permission."""
    browser = find_app_browser()
    if browser is None:
        import webbrowser

        print("No Edge, Chrome or Chromium found: opening VibeBuddy in your default browser. "
              "Close this window (or press Ctrl+C) to stop VibeBuddy.")
        while not server_up():
            if server is not None and server.poll() is not None:
                print(failed_html())
                return
            time.sleep(1)
        webbrowser.open(URL)
        if server is not None:
            server.wait()
        return
    profile = DATA_DIR / "window"
    window = subprocess.Popen([
        browser, f"--app={loading_page().as_uri()}", f"--user-data-dir={profile}",
        "--window-size=1280,820", "--no-first-run", "--no-default-browser-check",
        "--autoplay-policy=no-user-gesture-required",
    ])
    window.wait()  # returns when the VibeBuddy window is closed


def main() -> None:
    server = start_engine()
    try:
        if sys.platform == "darwin" and os.environ.get("VIBEBUDDY_WINDOW") != "browser":
            run_mac_window(server)
        else:
            run_app_window(server)
    finally:
        stop_engine(server)


if __name__ == "__main__":
    main()
