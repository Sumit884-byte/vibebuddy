"""HTTP Basic-Auth-protected POST /query fast path for the Alexa Hosted Skill bridge.

Stays strictly within a 5.0-second budget by default so replies return safely under
Alexa's hard 8.0-second response timeout. Credentials are read from environment
variables or git-ignored profile/settings.json.
"""
from __future__ import annotations

import asyncio
import base64
import hmac
import os
from typing import Any, Callable

from aiohttp import web


def _read_basic_credentials(settings: Any) -> tuple[str, str]:
    user = (
        os.environ.get("RETRIEVAL_AUTH_USER")
        or os.environ.get("VIBEBUDDY_ALEXA_USER")
        or str(settings["alexa_auth_user"] if "alexa_auth_user" in settings.values else "")
    )
    password = (
        os.environ.get("RETRIEVAL_AUTH_PASS")
        or os.environ.get("VIBEBUDDY_ALEXA_PASS")
        or str(settings["alexa_auth_pass"] if "alexa_auth_pass" in settings.values else "")
    )
    return user, password


def is_authorized(request: web.Request, settings: Any) -> bool:
    expected_user, expected_pass = _read_basic_credentials(settings)
    if not expected_user or not expected_pass:
        return False
    auth = request.headers.get("Authorization", "")
    if not auth.startswith("Basic "):
        return False
    try:
        decoded = base64.b64decode(auth[6:]).decode("utf-8")
        req_user, req_pass = decoded.split(":", 1)
    except Exception:
        return False
    return hmac.compare_digest(req_user, expected_user) and hmac.compare_digest(
        req_pass, expected_pass
    )


async def handle_alexa_query(
    request: web.Request,
    settings: Any,
    run_fast_answer: Callable[[str], str],
) -> web.Response:
    if not settings["alexa_enabled"]:
        return web.json_response({"error": "Alexa bridge is disabled in settings."}, status=403)
    if not is_authorized(request, settings):
        return web.json_response(
            {"error": "Unauthorized"},
            status=401,
            headers={"WWW-Authenticate": 'Basic realm="VibeBuddy Alexa Bridge"'},
        )
    try:
        body = await request.json()
    except Exception:
        return web.json_response({"error": "Invalid JSON body."}, status=400)

    query = str(body.get("query", "")).strip()
    if not query:
        return web.json_response({"error": "Missing query."}, status=400)

    timeout_s = max(1.0, min(float(settings["alexa_timeout_s"] or 5.0), 7.5))
    try:
        loop = asyncio.get_running_loop()
        answer = await asyncio.wait_for(
            loop.run_in_executor(None, run_fast_answer, query),
            timeout=timeout_s,
        )
    except asyncio.TimeoutError:
        return web.json_response(
            {"error": f"Fast path exceeded {timeout_s:.1f}s Alexa budget."},
            status=504,
        )
    except Exception as exc:
        return web.json_response({"error": str(exc)}, status=502)

    spoken = str(answer).strip()
    return web.json_response({"outputSpeech": spoken, "answer": spoken})
