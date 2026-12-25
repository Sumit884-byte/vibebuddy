"""Tells you when a newer VibeBuddy is out. It only notifies: it never downloads or installs.

Downloaded copies carry a RELEASE file with their version. Once at start and then once a day,
it asks GitHub for the latest release (one request, nothing about you in it) and, if that is
newer, the app shows a banner linking to the right download for this computer. A source
checkout has no RELEASE file, so it never checks (update it with git instead).
"""

from __future__ import annotations

import json
import re
import sys
import urllib.request
from pathlib import Path

REPO = "Sumit884-byte/vibebuddy"
API = f"https://api.github.com/repos/{REPO}/releases/latest"
ASSET = {"darwin": "VibeBuddy-macOS.dmg", "win32": "VibeBuddy-Windows.zip"}.get(
    sys.platform, "VibeBuddy-Linux.tar.gz")


def installed_version(root: Path) -> str | None:
    """'1.0.2' from RELEASE ('1.0.2 (abc1234)'), or None in a source checkout."""
    try:
        return (root / "RELEASE").read_text().split()[0]
    except (OSError, IndexError):
        return None


def parse(version: str) -> tuple[int, ...]:
    """'v1.2.10' -> (1, 2, 10). Anything else -> (), which is never newer."""
    m = re.fullmatch(r"v?(\d+(?:\.\d+)*)", version.strip())
    return tuple(int(p) for p in m.group(1).split(".")) if m else ()


def newer(latest: str, current: str) -> bool:
    a, b = parse(latest), parse(current)
    return bool(a) and bool(b) and a > b


def latest_release(timeout: float = 6) -> dict | None:
    """The latest published release: {"version", "page", "download"}, or None."""
    req = urllib.request.Request(API, headers={"Accept": "application/vnd.github+json",
                                               "User-Agent": "VibeBuddy-update-check"})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        data = json.load(r)
    if data.get("draft") or data.get("prerelease"):
        return None
    download = next((a["browser_download_url"] for a in data.get("assets", [])
                     if a.get("name") == ASSET), data.get("html_url"))
    return {"version": str(data.get("tag_name", "")).lstrip("v"),
            "page": data.get("html_url"), "download": download}


def check(root: Path) -> dict | None:
    """A newer release than this copy, or None (also None for a source checkout)."""
    current = installed_version(root)
    if current is None:
        return None
    info = latest_release()
    if info and newer(info["version"], current):
        return {**info, "current": current}
    return None
