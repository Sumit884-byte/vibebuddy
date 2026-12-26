"""Optional BYOK (Bring Your Own API Key) provider registry for VibeBuddy.

Local inference (Ollama + Whisper + Kokoro/Chatterbox) remains the default.
No keys are hardcoded, logged, or committed; optional cloud keys are read strictly
from environment variables or git-ignored profile/settings.json.
"""
from __future__ import annotations

import os
from dataclasses import dataclass
from typing import Any

ENV_KEYS = {
    "openai": "OPENAI_API_KEY",
    "anthropic": "ANTHROPIC_API_KEY",
    "gemini": "GEMINI_API_KEY",
    "groq": "GROQ_API_KEY",
}


@dataclass(frozen=True)
class ProviderStatus:
    provider: str
    mode: str
    env_var: str | None
    configured: bool


def read_api_key(provider: str, settings: dict[str, Any] | None = None) -> str | None:
    """Resolve an optional BYOK API key without ever printing or logging its value."""
    name = provider.lower().strip()
    if name in ("", "local", "ollama"):
        return None
    env_var = ENV_KEYS.get(name)
    if env_var:
        from_env = os.environ.get(env_var, "").strip()
        if from_env:
            return from_env
    if settings:
        byok_map = settings.get("byok_keys")
        if isinstance(byok_map, dict):
            from_profile = str(byok_map.get(name, "")).strip()
            if from_profile:
                return from_profile
    return None


def describe_provider(provider: str, settings: dict[str, Any] | None = None) -> ProviderStatus:
    name = (provider or "local").lower().strip()
    if name in ("local", "ollama"):
        return ProviderStatus(provider="local", mode="local", env_var=None, configured=True)
    env_var = ENV_KEYS.get(name)
    return ProviderStatus(
        provider=name,
        mode="byok",
        env_var=env_var,
        configured=read_api_key(name, settings) is not None,
    )
