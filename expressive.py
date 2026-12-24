"""Expressive voice: laughs, sighs and moods, in English and Hindi.

Chatterbox Turbo (MLX) speaks English and understands tags such as [laugh], [sigh] and
[angry]. Chatterbox multilingual speaks Hindi and other languages, with an emotion-intensity
knob instead of tags. Both copy the user's chosen Kokoro voice from a short reference clip,
so the assistant sounds the same as before, only livelier. Apple Silicon only: elsewhere,
or if anything fails, VibeBuddy speaks with Kokoro as before.
"""

from __future__ import annotations

import concurrent.futures
import importlib.util
import os
import platform
import re
import sys

import numpy as np

os.environ.setdefault("TQDM_DISABLE", "1")  # Chatterbox prints a progress bar per sentence

AVAILABLE = (sys.platform == "darwin" and platform.machine() == "arm64"
             and importlib.util.find_spec("mlx_audio") is not None)

TURBO_REPO = "mlx-community/chatterbox-turbo-8bit"
MULTI_REPO = "mlx-community/chatterbox-8bit"
SAMPLE_RATE = 24000

# Sounds happen at a moment in the sentence; moods colour the whole sentence.
SOUNDS = ["laugh", "chuckle", "sigh", "gasp", "groan", "cough", "sniff", "clear throat", "shush"]
MOODS = ["angry", "happy", "sarcastic", "surprised", "whispering", "crying", "fear", "dramatic"]
TAG = re.compile(r"\[(" + "|".join(SOUNDS + MOODS) + r")\]", re.I)

# What the model sometimes writes instead of a tag, so it never gets read out as a word.
ACTIONS = {
    "laugh": r"laugh(?:s|ing)?|haha+|giggl(?:e|es|ing)|lol",
    "chuckle": r"chuckl(?:e|es|ing)",
    "silent": r"smil(?:e|es|ing)|grin(?:s|ning)?|nods?|winks?|shrugs?",  # dropped: not audible
    "sigh": r"sigh(?:s|ing)?",
    "gasp": r"gasp(?:s|ing)?",
    "groan": r"groan(?:s|ing)?",
    "angry": r"angr(?:y|ily)|annoyed|frustrated|furious(?:ly)?|irritated",
    "whispering": r"whisper(?:s|ing|ed)?|in a whisper|softly|soft|gently|quietly|tenderly|"
                  r"calmly|hushed",
    "happy": r"excited(?:ly)?|happ(?:y|ily)|cheerful(?:ly)?|joyful(?:ly)?|warmly|brightly|"
             r"enthusiastic(?:ally)?|playful(?:ly)?",
    "sarcastic": r"sarcastic(?:ally)?|rolls eyes|dryly|teasing(?:ly)?",
    "surprised": r"surprised|shocked|amazed|astonished",
    "fear": r"scared|afraid|nervous(?:ly)?|fearful(?:ly)?",
    "dramatic": r"dramatic(?:ally)?",
    "crying": r"cr(?:y|ies|ying)|sobs?|sad(?:ly)?|tearful(?:ly)?",
}
ACTION = re.compile(
    r"[*(\[]\s*(" + "|".join(f"(?P<{k.replace(' ', '_')}>{v})" for k, v in ACTIONS.items())
    + r")\s*[*)\]]", re.I)

# '[pauses]', '[in a low voice]', '*leans in*' (one word in asterisks is emphasis: kept).
STAGE = re.compile(r"\[[A-Za-z][A-Za-z ,'-]{0,30}\]|"
                   r"(?<!\*)\*[A-Za-z][A-Za-z,'-]* [A-Za-z ,'-]{1,30}\*(?!\*)")  # not **bold**

# How strongly the multilingual model acts out each mood (0.5 is its neutral).
INTENSITY = {"angry": 1.4, "dramatic": 1.2, "surprised": 1.0, "happy": 0.9, "crying": 0.9,
             "fear": 0.9, "sarcastic": 0.7, "whispering": 0.3}

# Languages the multilingual model speaks, by VibeBuddy's pronunciation code.
MULTI_LANGS = {"hi": "hi", "ja": "ja", "cmn": "zh", "es": "es", "fr-fr": "fr", "it": "it",
               "pt-br": "pt", "de": "de", "nl": "nl", "pl": "pl", "tr": "tr", "sv": "sv"}

# A short English carrier for a laugh or sigh before a sentence the multilingual model speaks:
# a bare tag comes out distorted.
SOUND_LEADS = {"laugh": "[laugh] Haha!", "chuckle": "[chuckle] Heh.", "sigh": "[sigh] Hmm.",
               "gasp": "[gasp] Oh!", "groan": "[groan] Ugh."}


def canonical(text: str) -> str:
    """'*laughs* That's great' -> '[laugh] That's great'."""
    def swap(m: re.Match) -> str:
        name = next(k for k, v in m.groupdict().items() if v)
        return "" if name == "silent" else f"[{name.replace('_', ' ')}]"
    text = ACTION.sub(swap, text)
    text = TAG.sub(lambda m: f"[{m.group(1).lower()}]", text)
    # Any other stage direction the model made up ('[pauses]', '*leans in*') is neither a
    # voice tag nor meant to be read out: drop it.
    return STAGE.sub(lambda m: m.group(0) if TAG.fullmatch(m.group(0)) else "", text)


def strip_tags(text: str) -> str:
    """What the chat shows and the history keeps: the words without tags."""
    text = re.sub(r"\s{2,}", " ", TAG.sub("", canonical(text)))
    return re.sub(r"\s+([,.!?;:])", r"\1", text).strip()


def tags_in(text: str) -> list[str]:
    return [m.group(1).lower() for m in TAG.finditer(canonical(text))]


def even_out(samples: np.ndarray, rms: float = 0.07) -> np.ndarray:
    """Bring every clip to the same loudness: the two models output at very different levels."""
    if not len(samples):
        return samples
    level = float(np.sqrt(np.mean(samples ** 2)))
    if level < 1e-4:
        return samples
    out = samples * (rms / level)
    peak = float(np.abs(out).max())
    return out * (0.95 / peak) if peak > 0.95 else out


class Expressive:
    """Loads both Chatterbox models on one thread and speaks sentences with tags.

    MLX ties GPU streams to the thread that created them, so every call runs on that thread.
    """

    def __init__(self, log):
        self.log = log
        self.thread = concurrent.futures.ThreadPoolExecutor(max_workers=1,
                                                            thread_name_prefix="voice")
        self.ready = False
        self.voice = ""        # the Kokoro voice the reference clip was made from
        self.turbo = self.multi = self.conds = None

    def load(self, reference: np.ndarray, voice: str) -> None:
        """Download (first run, about 2 GB), load and warm up both models. Blocks."""
        self.thread.submit(self._load, reference, voice).result()

    def _load(self, reference: np.ndarray, voice: str) -> None:
        from mlx_audio.tts.utils import load_model

        self.turbo = load_model(TURBO_REPO)
        self.multi = load_model(MULTI_REPO)
        self._set_voice(reference, voice)
        # The first generation of each model compiles its kernels: do it now, not mid-reply.
        self._turbo("Hello there.")
        self._multi("नमस्ते।", "hi", 0.5)
        self.ready = True

    def set_voice(self, reference: np.ndarray, voice: str) -> None:
        self.thread.submit(self._set_voice, reference, voice).result()

    def _set_voice(self, reference: np.ndarray, voice: str) -> None:
        import mlx.core as mx

        ref = mx.array(reference.astype(np.float32))
        self.turbo.prepare_conditionals(ref, SAMPLE_RATE)
        self.conds = self.multi.prepare_conditionals(ref, SAMPLE_RATE, exaggeration=0.5)
        self.voice = voice

    def speak(self, text: str, latin_lang: str) -> np.ndarray | None:
        """24 kHz audio for one sentence, or None if this sentence needs Kokoro."""
        return self.thread.submit(self._speak, text, latin_lang).result()

    def _speak(self, text: str, latin_lang: str) -> np.ndarray | None:
        text = canonical(text)
        lang = self._language(text, latin_lang)
        if lang is None:
            return None
        if lang == "en":
            return even_out(self._turbo(text))
        tags = tags_in(text)
        mood = next((t for t in tags if t in MOODS), "")
        words = strip_tags(text)
        parts = []
        lead = next((SOUND_LEADS[t] for t in tags if t in SOUND_LEADS), "")
        if lead:
            parts.append(even_out(self._turbo(lead)))
        if words:
            parts.append(even_out(self._multi(words, lang, INTENSITY.get(mood, 0.5))))
        return np.concatenate(parts) if parts else None

    @staticmethod
    def _language(text: str, latin_lang: str) -> str | None:
        """Which model and language: 'en' for Turbo, a code for multilingual, None for Kokoro."""
        words = strip_tags(text)
        if re.search(r"[\u0900-\u097F]", words):
            return "hi"  # Hindi, or English with Hindi words and names in Devanagari
        if re.search(r"[\u3040-\u30FF]", words):
            return "ja"
        if re.search(r"[\u4E00-\u9FFF]", words):
            return "zh"
        if re.search(r"[^\x00-\u024F\s\d\W]", words):
            return None  # another script (Tamil, Bengali, Urdu…): Kokoro handles it
        if latin_lang.startswith("en"):
            return "en"
        return MULTI_LANGS.get(latin_lang)

    def _turbo(self, text: str) -> np.ndarray:
        return np.concatenate([np.array(r.audio) for r in self.turbo.generate(text=text)])

    def _multi(self, text: str, lang: str, intensity: float) -> np.ndarray:
        # Stronger emotion needs a lower guidance weight, or the pacing gets rushed.
        cfg = 0.3 if intensity >= 1.0 else 0.5
        return np.concatenate([np.array(r.audio) for r in self.multi.generate(
            text=text, lang_code=lang, conds=self.conds, exaggeration=intensity, cfg_weight=cfg)])
