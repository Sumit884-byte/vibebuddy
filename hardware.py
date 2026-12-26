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


def _whisper(hw: HardwareReport, size: str) -> str:
    """A --whisper value that works on this machine: an MLX repo on Apple Silicon, a
    faster-whisper name elsewhere."""
    if hw.is_apple_silicon:
        return {"turbo": "mlx-community/whisper-large-v3-turbo",
                "small": "mlx-community/whisper-small-mlx"}[size]
    return {"turbo": "large-v3-turbo", "small": "small"}[size]


def recommend_models(report: HardwareReport | None = None) -> tuple[HardwareReport, ModelPreset]:
    hw = report or detect_hardware()
    if hw.nvidia_vram_gb >= 16 or (hw.is_apple_silicon and hw.ram_gb >= 36):
        preset = ModelPreset(
            tier="High-memory machine",
            llm="qwen3:14b",
            whisper=_whisper(hw, "turbo"),
            tts="kokoro + chatterbox",
            rationale="Room for a 14B model with Whisper turbo and the expressive voice.",
        )
    elif hw.nvidia_vram_gb >= 8 or (hw.is_apple_silicon and hw.ram_gb >= 16):
        preset = ModelPreset(
            tier="Balanced (VibeBuddy's default)",
            llm="qwen3:8b",
            whisper=_whisper(hw, "turbo"),
            tts="kokoro + chatterbox",
            rationale="The default stack: qwen3:8b, Whisper turbo, Kokoro and Chatterbox.",
        )
    elif hw.ram_gb >= 16:
        preset = ModelPreset(
            tier="CPU only, 16 GB+ RAM",
            llm="qwen3:4b",
            whisper=_whisper(hw, "turbo"),
            tts="kokoro",
            rationale="A 4B model stays responsive without a GPU.",
        )
    else:
        preset = ModelPreset(
            tier="Low memory (under 16 GB RAM)",
            llm="qwen3:1.7b",
            whisper=_whisper(hw, "small"),
            tts="kokoro",
            rationale="Small models avoid swapping; expect simpler answers.",
        )
    return hw, preset


def format_recommendation(report: HardwareReport, preset: ModelPreset) -> str:
    gpu = f"{report.nvidia_vram_gb} GB NVIDIA VRAM" if report.nvidia_vram_gb else "no NVIDIA GPU"
    chip = "Apple Silicon" if report.is_apple_silicon else report.arch
    return "\n".join([
        f"Hardware: {report.os_name} ({chip}), {report.ram_gb} GB RAM, {gpu}",
        f"Preset:   {preset.tier}",
        f"LLM:      {preset.llm}",
        f"Whisper:  {preset.whisper}",
        f"Voice:    {preset.tts}",
        f"Why:      {preset.rationale}",
        f"Run:      ollama pull {preset.llm} && uv run vibebuddy.py --llm {preset.llm} "
        f"--whisper {preset.whisper}",
    ])


def recommendation_dict() -> dict[str, object]:
    hw, preset = recommend_models()
    return {"hardware": asdict(hw), "preset": asdict(preset)}


if __name__ == "__main__":
    print(format_recommendation(*recommend_models()))
