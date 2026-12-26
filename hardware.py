"""Hardware detection and model recommendation helper for VibeBuddy (--recommend-models).

Checks Apple Silicon vs. Intel Mac vs. Windows/Linux, system RAM, and NVIDIA GPU/VRAM
without pulling in extra required dependencies.
"""
from __future__ import annotations

import os
import platform
import shutil
import subprocess
from dataclasses import asdict, dataclass


@dataclass(frozen=True)
class HardwareReport:
    os_name: str
    arch: str
    is_apple_silicon: bool
    ram_gb: int
    nvidia_vram_gb: int


@dataclass(frozen=True)
class ModelPreset:
    tier: str
    llm: str
    whisper: str
    tts: str
    alexa_fast_llm: str
    byok_recommended: bool
    rationale: str


def _detect_ram_gb() -> int:
    try:
        if hasattr(os, "sysconf") and "SC_PAGE_SIZE" in os.sysconf_names:
            pages = os.sysconf("SC_PHYS_PAGES")
            page_size = os.sysconf("SC_PAGE_SIZE")
            return max(1, round((pages * page_size) / (1024**3)))
    except Exception:
        pass
    if platform.system() == "Darwin":
        try:
            out = subprocess.check_output(["sysctl", "-n", "hw.memsize"], text=True, timeout=2)
            return max(1, round(int(out.strip()) / (1024**3)))
        except Exception:
            pass
    if platform.system() == "Windows":
        try:
            out = subprocess.check_output(
                ["wmic", "computersystem", "get", "totalphysicalmemory"],
                text=True,
                timeout=3,
            )
            digits = [line.strip() for line in out.splitlines() if line.strip().isdigit()]
            if digits:
                return max(1, round(int(digits[0]) / (1024**3)))
        except Exception:
            pass
    return 16


def _detect_nvidia_vram_gb() -> int:
    if not shutil.which("nvidia-smi"):
        return 0
    try:
        out = subprocess.check_output(
            ["nvidia-smi", "--query-gpu=memory.total", "--format=csv,noheader,nounits"],
            text=True,
            timeout=2,
        )
        first = out.strip().splitlines()[0]
        return max(0, int(first) // 1024)
    except Exception:
        return 0


def detect_hardware() -> HardwareReport:
    os_name = platform.system()
    arch = platform.machine()
    return HardwareReport(
        os_name=os_name,
        arch=arch,
        is_apple_silicon=(os_name == "Darwin" and arch == "arm64"),
        ram_gb=_detect_ram_gb(),
        nvidia_vram_gb=_detect_nvidia_vram_gb(),
    )


def recommend_models(report: HardwareReport | None = None) -> tuple[HardwareReport, ModelPreset]:
    hw = report or detect_hardware()
    if hw.nvidia_vram_gb >= 24:
        preset = ModelPreset(
            tier="High-headroom CUDA workstation",
            llm="qwen2.5:14b",
            whisper="large-v3",
            tts="chatterbox",
            alexa_fast_llm="qwen3:8b",
            byok_recommended=False,
            rationale="24 GB+ VRAM handles 14B local inference and Whisper large-v3 fully offline.",
        )
    elif hw.nvidia_vram_gb >= 12 or (hw.is_apple_silicon and hw.ram_gb >= 36):
        preset = ModelPreset(
            tier="High-memory desktop / Apple Silicon Pro",
            llm="qwen3:8b",
            whisper="large-v3",
            tts="kokoro",
            alexa_fast_llm="qwen3:4b",
            byok_recommended=False,
            rationale="Ample memory for qwen3:8b + Whisper large-v3 with low-latency Kokoro TTS.",
        )
    elif hw.nvidia_vram_gb >= 8 or (hw.is_apple_silicon and hw.ram_gb >= 16):
        preset = ModelPreset(
            tier="Balanced local baseline",
            llm="qwen3:8b",
            whisper="mlx-community/whisper-large-v3-turbo" if hw.is_apple_silicon else "large-v3-turbo",
            tts="kokoro",
            alexa_fast_llm="qwen3:4b",
            byok_recommended=False,
            rationale="Matches VibeBuddy's default local stack (qwen3:8b + Whisper turbo + Kokoro).",
        )
    elif hw.ram_gb >= 16:
        preset = ModelPreset(
            tier="Compact / CPU-bound (16+ GB RAM)",
            llm="qwen3:4b",
            whisper="large-v3-turbo",
            tts="kokoro",
            alexa_fast_llm="llama3.2:3b",
            byok_recommended=True,
            rationale="4B local model stays responsive; BYOK is recommended for Alexa's 5s fast path.",
        )
    else:
        preset = ModelPreset(
            tier="Low-memory machine (< 16 GB RAM)",
            llm="llama3.2:3b",
            whisper="small",
            tts="kokoro",
            alexa_fast_llm="llama3.2:3b",
            byok_recommended=True,
            rationale="Use lightweight 3B local models or opt into BYOK to avoid swapping during calls.",
        )
    return hw, preset


def format_recommendation(report: HardwareReport, preset: ModelPreset) -> str:
    gpu = f"{report.nvidia_vram_gb} GB NVIDIA VRAM" if report.nvidia_vram_gb else "no NVIDIA GPU"
    chip = "Apple Silicon" if report.is_apple_silicon else report.arch
    lines = [
        f"Hardware: {report.os_name} ({chip}), {report.ram_gb} GB RAM, {gpu}",
        f"Preset:   {preset.tier}",
        f"LLM:      {preset.llm}",
        f"Whisper:  {preset.whisper}",
        f"TTS:      {preset.tts}",
        f"Alexa 5s: {preset.alexa_fast_llm}",
        f"BYOK:     {'Recommended for Alexa/meetings' if preset.byok_recommended else 'Optional (local works well)'}",
        f"Run:      uv run vibebuddy.py --llm {preset.llm} --whisper {preset.whisper}",
    ]
    return "\n".join(lines)


def recommendation_dict() -> dict[str, object]:
    hw, preset = recommend_models()
    return {"hardware": asdict(hw), "preset": asdict(preset)}


if __name__ == "__main__":
    print(format_recommendation(*recommend_models()))
