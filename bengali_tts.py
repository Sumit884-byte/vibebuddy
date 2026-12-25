"""A natural Bengali voice: tiny-swara, a 4.5M-parameter Bengali TTS model (about 8 MB, many
times faster than real time on the CPU) with a female (BF) and a male (BM) voice.

Kokoro has no Bengali, so before this Bengali was read with a Hindi voice and sounded broken.

Model and text front end: tiny-swara by Xeven7 (https://huggingface.co/Xeven7/tiny-swara),
built on tiny-voca, Apache-2.0. The front end below is adapted from its tiny_voca/text.py:
the same tokens, but eSpeak NG runs through the library that kokoro-onnx already ships
(espeakng-loader) instead of an `espeak-ng` program, so nothing extra has to be installed.
"""

from __future__ import annotations

import json
import re
import threading
import unicodedata
import urllib.request
from dataclasses import dataclass
from pathlib import Path

import numpy as np

REPO = "https://huggingface.co/Xeven7/tiny-swara/resolve/main"
FILES = {  # file -> SHA-256 of the int8 model, so a changed download is noticed
    "onnx/tiny-swara-int8.onnx": "f3080233715cf22ebf519cfc1f81a8ebe4c937c0cdce0285b2cf51998c64eabb",
    "config.json": None, "inventory.json": None, "lexicon.json": None, "LICENSE": None,
}
BENGALI = re.compile(r"[\u0980-\u09FF]")
SAMPLE_RATE = 24000

PAD, BOS, EOS, SP, UNK = "<pad>", "<bos>", "<eos>", "<sp>", "<unk>"
SPECIALS = (PAD, BOS, EOS, SP, UNK)
PUNCTUATION = (",", ".", "?", "!", ";", ":", '"', "'", "(", ")", "—", "…")
STRESS_MARKS = {"ˈ": 1, "ˌ": 2}
_QUOTES = str.maketrans({"‘": "'", "’": "'", "‚": "'", "‛": "'", "`": "'", "´": "'",
                         "“": '"', "”": '"', "„": '"', "‟": '"', "«": '"', "»": '"',
                         "–": "—", "―": "—", "।": ".", "॥": ".", "[": "(", "{": "(", "]": ")",
                         "}": ")"})
_LATIN = re.compile(r"[A-Za-z][A-Za-z']*")


def has_bengali(text: str) -> bool:
    return bool(BENGALI.search(text))


def download(folder: Path) -> Path:
    """Fetch the model once (about 8 MB) into folder; returns folder."""
    import hashlib

    for name, digest in FILES.items():
        path = folder / name
        if path.exists():
            continue
        path.parent.mkdir(parents=True, exist_ok=True)
        tmp = path.with_suffix(path.suffix + ".part")
        with urllib.request.urlopen(f"{REPO}/{name}", timeout=60) as r, open(tmp, "wb") as f:
            f.write(r.read())
        if digest and hashlib.sha256(tmp.read_bytes()).hexdigest() != digest:
            tmp.unlink()
            raise RuntimeError(f"{name} doesn't match the expected file; not using it")
        tmp.replace(path)
    return folder


@dataclass(frozen=True)
class Phonemized:
    ids: tuple
    stress: tuple
    unknown: tuple


class BengaliVoice:
    """Text -> 24 kHz float32 audio. Thread-safe enough for the speaker's one thread."""

    def __init__(self, folder: Path):
        import onnxruntime as ort
        from phonemizer.backend import EspeakBackend
        from phonemizer.backend.espeak.wrapper import EspeakWrapper
        import espeakng_loader

        inv = json.loads((folder / "inventory.json").read_text(encoding="utf-8"))
        self.consonants, self.vowels = tuple(inv["consonants"]), tuple(inv["vowels"])
        self.fallback = {k: tuple(v) for k, v in inv["fallback"].items()}
        phones = self.consonants + self.vowels
        symbols = SPECIALS + PUNCTUATION + phones
        self.ids = {s: i for i, s in enumerate(symbols)}
        self.phone_set, self.vowel_set = frozenset(phones), frozenset(self.vowels)
        config = json.loads((folder / "config.json").read_text(encoding="utf-8"))
        vocab = config.get("vocab")
        if isinstance(vocab, dict) and vocab != self.ids:
            raise RuntimeError("tiny-swara's vocabulary doesn't match its inventory")
        self.voices = config.get("speakers") or config.get("voices") or ["BF", "BM"]
        self.lexicon = {str(k).lower(): str(v) for k, v in json.loads(
            (folder / "lexicon.json").read_text(encoding="utf-8")).items()}

        EspeakWrapper.set_library(espeakng_loader.get_library_path())
        EspeakWrapper.set_data_path(espeakng_loader.get_data_path())
        self.espeak = {lang: EspeakBackend(lang, with_stress=True, preserve_punctuation=False)
                       for lang in (inv["voice"], "en-us")}
        self.lang = inv["voice"]
        self.session = ort.InferenceSession(str(folder / "onnx" / "tiny-swara-int8.onnx"),
                                            providers=["CPUExecutionProvider"])
        self.lock = threading.Lock()

    # --- text front end (adapted from tiny-voca) ---------------------------------------

    def _words(self, piece: str, lang: str) -> list[list[tuple[str, int]]]:
        from phonemizer.separator import Separator

        out = self.espeak[lang].phonemize([piece], separator=Separator(phone="_", word=" "),
                                           strip=True)[0]
        words = []
        for word in out.split():
            units = []
            for unit in word.split("_"):
                stress = 0
                for mark, level in STRESS_MARKS.items():
                    if mark in unit:
                        stress = stress or level
                        unit = unit.replace(mark, "")
                unit = "".join(c for c in unit if unicodedata.category(c) != "Cf" and c not in "()")
                if unit:
                    units.append((unit, stress))
            if units:
                words.append(units)
        return words

    def _mixed(self, piece: str):
        """Bengali through eSpeak's Bengali; English words via the lexicon or English."""
        words, pos = [], 0
        for m in _LATIN.finditer(piece):
            if piece[pos:m.start()].strip():
                words += self._words(piece[pos:m.start()], self.lang)
            spelled = self.lexicon.get(m.group().casefold())
            words += self._words(spelled, self.lang) if spelled else self._words(m.group(), "en-us")
            pos = m.end()
        if piece[pos:].strip():
            words += self._words(piece[pos:], self.lang)
        return words

    @staticmethod
    def _chunks(text: str):
        start = 0
        for i, ch in enumerate(text):
            if ch not in PUNCTUATION:
                continue
            prev = text[i - 1] if i else ""
            nxt = text[i + 1] if i + 1 < len(text) else ""
            if ch == "'" and prev.isalnum() and nxt.isalnum():
                continue
            if ch in ".,:" and prev.isdigit() and nxt.isdigit():
                continue
            if text[start:i].strip():
                yield False, text[start:i].strip()
            yield True, ch
            start = i + 1
        if text[start:].strip():
            yield False, text[start:].strip()

    def _canonical(self, phone: str):
        if phone in self.phone_set:
            return (phone,)
        if phone in self.fallback:
            return self.fallback[phone]
        bare = "".join(c for c in unicodedata.normalize("NFD", phone) if not unicodedata.combining(c))
        for cand in (bare, bare.replace("ː", ""), bare + "ː"):
            if cand != phone and cand in self.phone_set:
                return (cand,)
            if cand != phone and cand in self.fallback:
                return self.fallback[cand]
        return None

    def phonemize(self, text: str) -> Phonemized:
        text = unicodedata.normalize("NFKC", text).translate(_QUOTES)
        text = re.sub(r"\.{3,}", "…", text)
        text = re.sub(r"\s+", " ", re.sub(r"-{2,}|\s-\s", "—", text)).strip()
        symbols, stress, unknown = [BOS], [0], []
        for is_punct, piece in self._chunks(text):
            if is_punct:
                if symbols[-1] != piece:
                    symbols.append(piece)
                    stress.append(0)
                continue
            for word in self._mixed(piece):
                if symbols[-1] in self.phone_set or symbols[-1] == UNK:
                    symbols.append(SP)
                    stress.append(0)
                for phone, level in word:
                    mapped = self._canonical(phone)
                    if mapped is None:
                        unknown.append(phone)
                        mapped = (UNK,)
                    carrier = next((i for i, p in enumerate(mapped) if p in self.vowel_set), 0)
                    for i, p in enumerate(mapped):
                        symbols.append(p)
                        stress.append(level if i == carrier else 0)
        symbols.append(EOS)
        stress.append(0)
        return Phonemized(tuple(self.ids[s] for s in symbols), tuple(stress), tuple(unknown))

    # --- synthesis -----------------------------------------------------------------------

    def speak(self, text: str, voice: str = "BF", speed: float = 1.0) -> np.ndarray:
        """One sentence (Bengali, English words allowed) -> float32 audio at 24 kHz."""
        p = self.phonemize(text)
        if not any(i >= len(SPECIALS) + len(PUNCTUATION) for i in p.ids):
            return np.zeros(0, dtype=np.float32)  # nothing to pronounce
        inputs = {
            "tokens": np.asarray([p.ids], dtype=np.int64),
            "stress": np.asarray([p.stress], dtype=np.int64),
            "voice": np.asarray([self.voices.index(voice) if voice in self.voices else 0],
                                dtype=np.int64),
            "speed": np.asarray([speed], dtype=np.float32),
            "pitch_shift": np.asarray([0.0], dtype=np.float32),
            "pitch_range": np.asarray([1.0], dtype=np.float32),
        }
        with self.lock:
            audio, _ = self.session.run(["audio", "durations"], inputs)
        wave = np.asarray(audio[0], dtype=np.float32).reshape(-1)
        if wave.size == 0 or not np.isfinite(wave).all():
            return np.zeros(0, dtype=np.float32)
        peak = float(np.max(np.abs(wave)))
        return wave * (0.9 / peak) if peak > 0 else wave
