"""VibeBuddy: a local voice assistant with web search and a browser UI.

The browser owns the mic and speakers (so its echo cancellation lets you talk over the assistant);
this server does everything else:

  browser mic (16 kHz int16) -> WebRTC VAD -> MLX Whisper -> Ollama (+ web_search) -> Kokoro
  -> browser speakers (24 kHz float32)
"""

from __future__ import annotations

import argparse
import asyncio
import collections
import concurrent.futures
import datetime as dt
import difflib
import json
import os
import platform
import queue
import random
import re
import struct
import sys
import threading
import time
import urllib.request
import wave
import webbrowser
from pathlib import Path

import numpy as np

import alexa_bridge
import bengali_tts
import expressive
import hardware
import mathcode
import meeting
import providers
import search
import updates
import webrtcvad
from aiohttp import WSMsgType, web

ROOT = Path(__file__).parent
MODELS_DIR = ROOT / "models"
WEB_DIST = ROOT / "web" / "dist"
# Your voice print, word list and correction logs (stays on this computer).
PROFILE_DIR = Path(os.environ.get("VIBEBUDDY_PROFILE") or ROOT / "profile")
SPEAKER_MODEL = "wespeaker_en_voxceleb_resnet34.onnx"
SPEAKER_URL = ("https://github.com/k2-fsa/sherpa-onnx/releases/download/"
               "speaker-recongition-models/" + SPEAKER_MODEL)

SILERO_MODEL = "silero_vad.onnx"
SILERO_URL = "https://github.com/snakers4/silero-vad/raw/master/src/silero_vad/data/" + SILERO_MODEL

DEBUG = bool(os.environ.get("VIBEBUDDY_DEBUG"))
SAMPLE_RATE = 16000
FRAME_MS = 30
FRAME_BYTES = SAMPLE_RATE * FRAME_MS // 1000 * 2  # 480 int16 samples

KOKORO_FILES = {
    "kokoro-v1.0.onnx": "https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0/kokoro-v1.0.onnx",
    "voices-v1.0.bin": "https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0/voices-v1.0.bin",
}

# Whisper likes to "hear" these in silence or noise.
HALLUCINATIONS = {
    "", "you", "thank you", "thanks", "thanks for watching", "thank you for watching",
    "bye", "uh", "um", "hmm",
}


# Yawns, sighs, laughs and coughs come out as these (or as made-up sentences, see below).
INTERJECTION = re.compile(r"^(?:\W*(?:a+h*|o+h*|u+h*|e+h*|h+[mu]+|m+h*|huh|ugh+|ha+h*|he+h*|"
                          r"yawn\w*|sigh\w*|cough\w*|laugh\w*|haan+|achha+)\W*)+$", re.I)


# Calling the assistant: "hello hello hello", "Buddy Buddy".
GREETINGS = {"hello", "hi", "hey", "hii", "helo", "namaste", "suno", "oye"}

# The user names their assistant (setting "assistant_name"). Its name works like a greeting
# and a stop word: saying it is calling it, and saying it while it talks stops it.
DEFAULT_NAME = "Buddy"
ASSISTANT = {"name": DEFAULT_NAME, "words": {DEFAULT_NAME.lower()}}


def set_assistant_name(name: str) -> None:
    ASSISTANT["name"] = name
    ASSISTANT["words"] = set(re.findall(r"\w+", name.lower()))


def assistant_name() -> str:
    return ASSISTANT["name"]

# People do say these three times in a row ("very very very good").
EMPHASIS = {"very", "really", "so", "too", "much", "more", "ha", "go", "come", "please",
            "bahut", "jaldi", "bilkul", "बहुत", "जल्दी"}


def repeating(text: str) -> bool:
    """Whisper loops on noise: '13, 13, 13', 'take an arm and take an arm and ...',
    'it will be enough, it will be enough'. Repeating stop words ('stop stop') is real."""
    words = re.findall(r"\w+", text.lower())
    if not words or all(w in STOP_WORDS or w in BACKCHANNEL or w in GREETINGS or w in ASSISTANT["words"]
                         for w in words):
        return False
    for n in range(1, 7):  # the same 1-6 word phrase three times in a row
        for i in range(len(words) - 3 * n + 1):
            if words[i:i + n] == words[i + n:i + 2 * n] == words[i + 2 * n:i + 3 * n] \
                    and not (n == 1 and words[i] in EMPHASIS):
                return True
    for n in range(1, len(words) // 2 + 1):  # the whole thing is one phrase said twice or more
        if len(words) % n == 0 and words == words[:n] * (len(words) // n):
            return True
    return False


def norm_words(text: str) -> str:
    return " ".join(re.sub(r"[^\w\s]", "", text.lower()).split())


def heard_noise(text: str, q: dict, lang: str, known: set[str], voiced_secs: float) -> str:
    """Why a transcript is probably a yawn, sigh or noise rather than words ('' = it's speech).

    Uses Whisper's own confidence the way faster-whisper and WhisperLive do (no-speech
    probability, average log-probability, compression ratio), plus a language check: a short,
    unsure sentence in a language you never speak is almost always made up from a sound.
    """
    if INTERJECTION.match(text):
        return "just a sound"
    logprob, no_speech, ratio = q.get("logprob", 0), q.get("no_speech", 0), q.get("ratio", 1)
    if logprob != logprob:  # NaN: Whisper couldn't score it at all
        return "unreadable"
    if no_speech > 0.6 and logprob < -0.6:
        return f"no speech ({no_speech:.2f})"
    if logprob < -1.0:
        return f"very unsure ({logprob:.2f})"
    if ratio > 2.4:
        return f"repeating itself ({ratio:.1f})"
    if repeating(text):
        return "repeating itself"
    if lang not in known:
        words = len(text.split())
        if lang in REPLY_LANGUAGES:
            # A language the app offers (Spanish, Bengali…): a clear sentence is real speech,
            # even the first time you use it. Only short or unsure ones are suspect.
            if logprob < -0.45 or words <= 2:
                return f"unexpected language {lang!r} ({logprob:.2f}, {words} words)"
        elif logprob < -0.45 or words <= 6 or voiced_secs < 2.0:
            return f"unexpected language {lang!r} ({logprob:.2f}, {words} words)"
    return ""


# Talking over the assistant with only these (back-channel words) doesn't stop it.
BACKCHANNEL = {
    "yeah", "yes", "yep", "yup", "ok", "okay", "uh", "huh", "uh-huh", "mhm", "mm", "mmm", "hmm",
    "right", "sure", "cool", "nice", "wow", "oh", "ah", "aha", "i", "see", "got", "it", "alright",
    "great", "good", "true", "exactly", "totally",
    # Hindi / Hinglish
    "haan", "han", "ha", "acha", "accha", "achha", "theek", "thik", "hai", "ji", "hmm",
    "हाँ", "हां", "हा", "अच्छा", "ठीक", "है", "जी", "हम्म", "ओके", "सही",
}
# Any of these stops her, even alone.
STOP_WORDS = {"stop", "wait", "pause", "hold", "no", "shut", "enough", "quiet", "sorry",
              "ruko", "ruk", "bas", "nahi", "suno", "रुको", "रुक", "बस", "नहीं", "सुनो"}


def is_real_interruption(text: str, voiced_secs: float) -> bool:
    """Ideas borrowed from LiveKit (min duration/words, resume after a false interruption)
    and Pipecat (minimum-words interruption strategy)."""
    if text.lower().strip(" .!?,") in HALLUCINATIONS:
        return False
    words = re.findall(r"[a-z'\u0900-\u0963\u0966-\u097F]+", text.lower())
    if any(w in STOP_WORDS or w in ASSISTANT["words"] for w in words):
        return True
    if voiced_secs < 0.7:  # too short to be a real sentence: a cough, "uh-huh", echo
        return False
    return len(words) >= 2 and not all(w in BACKCHANNEL for w in words)


# Common Hindi words typed in Latin letters: a sign the user is writing Hinglish.
HINGLISH_WORDS = {
    "kya", "hai", "hain", "aaj", "kal", "bhai", "yaar", "mujhe", "mera", "meri", "tum", "tera",
    "aap", "kaise", "kaisa", "kar", "karo", "kro", "nahi", "nahin", "haan", "kyun", "kyu", "acha",
    "accha", "theek", "thik", "batao", "bata", "kuch", "bahut", "abhi", "chahiye", "wala", "wali",
    "hoon", "hu", "ho", "raha", "rahi", "sab", "koi", "kaun", "kahan", "kitna", "banau", "dekh",
}


# Reply languages you can lock from the UI. "auto" follows whatever you speak.
REPLY_LANGUAGES = {
    "auto": "Auto (match me)", "en": "English", "hi": "Hindi", "hinglish": "Hinglish",
    "ta": "Tamil", "te": "Telugu", "bn": "Bengali", "mr": "Marathi", "gu": "Gujarati",
    "pa": "Punjabi", "kn": "Kannada", "ml": "Malayalam", "es": "Spanish", "fr": "French",
}


# Languages qwen3:8b writes poorly (its Bengali is broken: it even read the name "Buddy" as
# বাড়ি, "house"). For these, every model call switches to a stronger installed model.
REGIONAL_LANGS = {"bn", "ta", "te", "mr", "gu", "pa", "kn", "ml", "or"}
REGIONAL_MODELS = ["gpt-oss:20b", "gpt-oss:120b"]  # tried in order; gpt-oss writes fluent Bengali


def think_arg(model: str, think: bool):
    """Ollama's think option for a model: gpt-oss can't switch reasoning off, only down."""
    if "gpt-oss" in model:
        return "medium" if think else "low"
    return think


def locked_language_note(code: str) -> str:
    """A hard rule for a reply language you picked in the UI."""
    if code == "en":
        return ("HARD RULE: reply only in English, whatever language the user speaks. Write "
                "everything in Latin letters, including Indian names. Never use Hindi words.")
    if code == "hi":
        return ("HARD RULE: reply only in Hindi, in Devanagari, whatever language the user "
                "speaks. Use English words only for things with no common Hindi word.")
    if code == "hinglish":
        return ("HARD RULE: reply only in casual Hinglish, whatever language the user speaks: "
                "Hindi words in Devanagari, English words in Latin letters.")
    name = REPLY_LANGUAGES[code]
    return (f"HARD RULE: reply only in {name}, in its native script, whatever language the "
            f"user speaks. Your own name, {assistant_name()}, is a name: keep it as it is and "
            f"never translate it into a {name} word.")


def language_note(text: str, heard_lang: str | None) -> str:
    """A one-line instruction telling the LLM which language to answer in."""
    return _language_note(text, heard_lang) + (
        " Follow this for this reply even if your earlier replies were in another language.")


def _language_note(text: str, heard_lang: str | None) -> str:
    if indian_script(text) == "hi" or heard_lang == "hi":
        return ("The user is speaking Hindi or Hinglish. Reply the same way, mirroring their "
                "mix: Hindi words in Devanagari, English words like movie, plan, help in Latin "
                "letters.")
    words = set(re.findall(r"[a-z]+", text.lower()))
    if len(words & HINGLISH_WORDS) >= 2:
        return ("The user is writing Hinglish in Latin letters. Reply in casual Hinglish, "
                "with Hindi words in Devanagari and English words in Latin letters.")
    if heard_lang and heard_lang != "en":
        name = language_name(heard_lang)
        return f"The user is speaking {name}. Reply only in {name}, in its native script."
    if heard_lang == "en" or not indian_script(text):
        return ("The user is speaking English. Reply in English; write only Indian names "
                "(people, places, foods) in Devanagari.")
    return "Reply in the same language as the user's last message, in its native script."


# Nudges Whisper to write fillers as fillers ("mm-hmm") instead of inventing words.
FILLER_PROMPT = "Umm, mm-hmm, uh-huh, yeah, okay."


def log(who: str, msg: str) -> None:
    print(f"\033[2m[{who}]\033[0m {msg}", flush=True)


class Settings:
    """Every feature is a switch. Saved in profile/settings.json; changes apply instantly."""

    DEFAULTS = {
        # conversation
        "web_search": True,          # look things up on the web
        "search_filler": True,       # say "let me look that up" while searching
        "read_pages": True,          # open the top results and read them, not just snippets
        "weather": True,             # live weather from Open-Meteo
        "remember_chat": True,       # keep the conversation across restarts
        "home_city": "",             # where "what's the weather" means
        "personality": True,         # opinions, favourites, warm and playful
        "greeting": True,            # say hi when you press Start
        "learn_words": True,         # "remember the name ..." saves words
        "expressive_voice": True,    # laughs, sighs and moods (Chatterbox, Apple Silicon)
        "deep_thinking": True,       # reason step by step before answering hard questions
        "role_play": True,           # "act like ..." plays a character, in a voice to match
        "math_code": True,           # write and run a little Python to get maths exactly right
        "assistant_name": DEFAULT_NAME,  # whatever the user calls their assistant
        "meeting_mode": False,       # sit in Google Meet calls through the browser extension
        # talking over the assistant
        "talk_over": True,           # you can interrupt her by talking
        "smart_interrupt": True,     # pause first, resume if it was just "mm-hmm" or noise
        # language
        "reply_language": "auto",    # auto = match you, or a hard rule
        "indian_pronunciation": True,  # Hindi words and Indian names in an Indian accent
        # your voice
        "voice_lock": True,          # once learned, only respond to your voice
        "adapt_voice": True,         # keep getting used to your voice
        # hearing
        "ignore_noise": True,        # ignore yawns, sighs, coughs and made-up transcripts
        "clean_hearing": True,       # Silero VAD: only real speech starts a turn
        "close_talk": True,          # ignore distant voices: chatter, TV, people nearby
        "recheck_misheard": True,    # re-listen with the accurate model when misheard
        "ai_cleanup": True,          # the AI tidies what Whisper heard: sound-alikes, fillers
        "auto_upgrade": True,        # use the accurate model where she keeps mishearing
        # sound
        "voice": "hf_alpha",
        "speed": 1.1,
        "silence_ms": 700,            # the fixed pause, when dynamic_turns is off
        "dynamic_turns": True,
        "update_check": True,
        "regional_model": True,       # a stronger model for Bengali, Tamil, Telugu… when installed         # tell you when a new version is out (never auto-installs)        # end your turn when you sound finished, not after a fixed pause
        # Alexa bridge (opt-in; localhost POST /query with HTTP Basic Auth and 5s budget)
        "alexa_enabled": False,
        "alexa_timeout_s": 5.0,
        # Optional BYOK provider routing (local Ollama + Whisper + Kokoro stays default)
        "llm_provider": "local",
        "stt_provider": "local",
        "tts_provider": "local",
    }

    def __init__(self, overrides: dict):
        self.path = PROFILE_DIR / "settings.json"
        saved = json.loads(self.path.read_text()) if self.path.exists() else {}
        self.values = {**self.DEFAULTS, **overrides, **saved}
        set_assistant_name(self.values["assistant_name"])

    def __getitem__(self, key: str):
        return self.values[key]

    def update(self, changes: dict) -> dict:
        applied = {}
        for key, value in changes.items():
            if key not in self.DEFAULTS:
                continue
            default = self.DEFAULTS[key]
            if isinstance(default, bool):
                value = bool(value)
            elif isinstance(default, (int, float)):
                value = type(default)(value)
            elif key == "reply_language" and value not in REPLY_LANGUAGES:
                continue
            elif key == "voice" and not re.fullmatch(r"[a-z]{2}_[a-z]+", str(value)):
                continue
            elif key == "home_city":
                value = " ".join(str(value).split())[:80]
            elif key in ("llm_provider", "stt_provider", "tts_provider"):
                value = str(value).lower().strip()
                if value not in ("local", "openai", "anthropic", "gemini", "groq"):
                    continue
            elif key == "assistant_name":
                value = " ".join(str(value).split())[:30]
                if not value:
                    continue
                set_assistant_name(value)
            self.values[key] = value
            applied[key] = value
        PROFILE_DIR.mkdir(exist_ok=True)
        saved = {k: v for k, v in self.values.items() if v != self.DEFAULTS[k]}
        self.path.write_text(json.dumps(saved, indent=1, ensure_ascii=False))
        return applied


def ensure_model(name: str, url: str) -> Path:
    MODELS_DIR.mkdir(exist_ok=True)
    path = MODELS_DIR / name
    if not path.exists():
        log("setup", f"downloading {name} (one time)...")
        tmp = path.with_suffix(".part")
        urllib.request.urlretrieve(url, tmp)
        tmp.rename(path)
    return path


# ------------------------------------------------------------- your profile

class VoiceID:
    """Learns your voice once, then tells your speech apart from the TV, other people
    and the assistant's own echo. Every confident match nudges the voice print, so it keeps
    getting used to you."""

    ENROLL_CLIPS = 3
    SENTENCES = [
        "Hi {name}, this is my voice. Please remember how I sound.",
        "आज मौसम कैसा है? Tell me something interesting about the world.",
        "Play some music, set a timer, and remind me to call home later.",
    ]

    def __init__(self, threshold: float, settings: Settings):
        import sherpa_onnx

        self.settings = settings
        cfg = sherpa_onnx.SpeakerEmbeddingExtractorConfig(
            model=str(ensure_model(SPEAKER_MODEL, SPEAKER_URL)), num_threads=2)
        self.extractor = sherpa_onnx.SpeakerEmbeddingExtractor(cfg)
        self.threshold = threshold
        self.path = PROFILE_DIR / "voice.npy"
        self.profile = np.load(self.path) if self.path.exists() else None
        self.enrolling: list[np.ndarray] | None = None
        self.lock = threading.Lock()
        self._last_save = 0.0

    @property
    def enrolled(self) -> bool:
        return self.profile is not None

    def embed(self, audio: np.ndarray) -> np.ndarray:
        with self.lock:
            stream = self.extractor.create_stream()
            stream.accept_waveform(SAMPLE_RATE, audio)
            stream.input_finished()
            e = np.array(self.extractor.compute(stream), dtype=np.float32)
        return e / (np.linalg.norm(e) + 1e-9)

    def check(self, audio: np.ndarray, voiced_secs: float) -> tuple[bool, float]:
        """Is this you? Returns (yes, similarity). Everyone passes until you enroll."""
        if self.profile is None or not self.settings["voice_lock"]:
            return True, 1.0
        e = self.embed(audio)
        sim = float(e @ self.profile)
        threshold = self.threshold - (0.07 if voiced_secs < 1.0 else 0.0)  # short = noisier
        if sim < threshold and len(audio) >= SAMPLE_RATE * 2.5:
            # With chatter going on, your words get glued to other voices in one clip.
            # Check 1.5 s slices: if one is clearly you (stricter bar), it's you.
            win, hop = int(SAMPLE_RATE * 1.5), int(SAMPLE_RATE * 0.75)
            best = max(float(self.embed(audio[i:i + win]) @ self.profile)
                       for i in range(0, len(audio) - win + 1, hop))
            if best >= threshold + 0.1:
                return True, best
        if sim >= 0.6 and voiced_secs >= 1.5 and self.settings["adapt_voice"]:
            # Clearly you: get a little more used to you.
            p = 0.97 * self.profile + 0.03 * e
            self.profile = p / np.linalg.norm(p)
            if time.monotonic() - self._last_save > 30:
                self._save()
        return sim >= threshold, sim

    def start_enroll(self) -> None:
        self.enrolling = []

    def add_enroll_clip(self, audio: np.ndarray, voiced_secs: float) -> tuple[int, bool, str]:
        """Returns (clips so far, finished, problem)."""
        if voiced_secs < 1.5:
            return len(self.enrolling), False, "That was a bit short. Please read the whole sentence."
        self.enrolling.append(self.embed(audio))
        if len(self.enrolling) < self.ENROLL_CLIPS:
            return len(self.enrolling), False, ""
        p = np.mean(self.enrolling, axis=0)
        self.profile = p / np.linalg.norm(p)
        self.enrolling = None
        self._save()
        return self.ENROLL_CLIPS, True, ""

    def forget(self) -> None:
        self.profile = None
        self.enrolling = None
        self.path.unlink(missing_ok=True)

    def _save(self) -> None:
        PROFILE_DIR.mkdir(exist_ok=True)
        np.save(self.path, self.profile)
        self._last_save = time.monotonic()


MISHEARD = re.compile(
    r"misheard|mis-heard|mishear|heard (me )?wrong|didn'?t (hear|get|catch) (me|that|it)|"
    r"not what i (said|meant)|that'?s not what|i said|no,? i (said|meant)|listen again|"
    r"wrong(ly)? (heard|understood)|galat (suna|samjha|samjhi)|maine (ye|yeh|aisa) (nahi|nhi) "
    r"(bola|kaha)|गलत सुना|गलत समझ|मैंने (ये|यह|ऐसा) नहीं (बोला|कहा)|दोबारा सुनो",
    re.I)


def _norm(text: str) -> str:
    return " ".join(re.findall(r"[\w']+", text.lower()))


ARABIC_SCRIPT = re.compile(r"[\u0600-\u06FF\u0750-\u077F\uFB50-\uFDFF\uFE70-\uFEFF]")


def foreign_script(text: str) -> bool:
    """Urdu/Arabic/Persian script: Whisper's way of writing Hindi it thought was Urdu."""
    return bool(ARABIC_SCRIPT.search(text))


class Hearing:
    """Notices when the assistant misheard you (you say so, or you repeat yourself), re-checks the
    audio with a slower, more accurate Whisper model, logs both transcripts with the audio,
    and switches to the better model for a language once it keeps helping there."""

    UPGRADE_AFTER = 3  # corrections in one language before using the better model for it

    def __init__(self, hub: Hub, better: str, settings: Settings):
        self.hub, self.better, self.settings = hub, better, settings
        self.dir = PROFILE_DIR / "corrections"
        self.state_path = PROFILE_DIR / "hearing.json"
        state = json.loads(self.state_path.read_text()) if self.state_path.exists() else {}
        self.fixes: dict[str, int] = state.get("fixes", {})       # per language
        self.upgraded: set[str] = set(state.get("upgraded", []))
        self.recent: collections.deque = collections.deque(maxlen=3)
        self.ready = False  # the better model is downloaded and loaded

    @property
    def count(self) -> int:
        return sum(self.fixes.values())

    def remember(self, turn_id, audio, text, lang, msg) -> None:
        self.recent.append({"id": turn_id, "audio": audio, "text": text, "lang": lang,
                            "msg": msg, "time": time.monotonic()})

    def check_correction(self, text: str, audio: np.ndarray, lang: str, brain) -> tuple[str, str]:
        """Returns (text for the assistant to answer, text to show you), re-checked if this turn says
        you were misheard."""
        prev = self.recent[-1] if self.recent else None
        if not self.settings["recheck_misheard"]:
            return text, text
        if prev is None or time.monotonic() - prev["time"] > 90:
            return text, text
        explicit = bool(MISHEARD.search(text))
        similar = difflib.SequenceMatcher(None, _norm(text), _norm(prev["text"])).ratio()
        # 75%: two different questions can share 60% of their letters ("Which movies do you
        # like?" / "Which college did you go?").
        repeated = (len(_norm(text)) > 8 and similar >= 0.75
                    and time.monotonic() - prev["time"] < 45)
        if not (explicit or repeated):
            return text, text

        trigger = "said misheard" if explicit else f"repeated ({similar:.0%} similar)"
        if not self.ready:
            log("hearing", f"you {trigger}, but the accurate model is still downloading")
            return text, text
        log("hearing", f"you {trigger}: re-checking with {self.better.split('/')[-1]}")
        self.hub.event("state", state="transcribing", recheck=True)
        better_prev = brain.transcribe(prev["audio"], model=self.better)
        if foreign_script(better_prev) and not foreign_script(prev["text"]):
            better_prev = prev["text"]
        changed = _norm(better_prev) != _norm(prev["text"])
        self._log(prev["audio"], prev["text"], better_prev, prev["lang"], trigger)
        if changed:
            log("hearing", f"before: {prev['text']!r}  ->  better: {better_prev!r}")
            prev["msg"]["content"] = better_prev
            prev["text"] = better_prev
            self.hub.event("user", id=prev["id"], text=better_prev, corrected=True)
            self._count_fix(prev["lang"])

        if repeated and not explicit:
            # You said it again: hear this one with the better model too.
            better_now = brain.transcribe(audio, model=self.better)
            if foreign_script(better_now) and not foreign_script(text):
                # The re-check wandered into Urdu/Arabic script: keep what you were heard saying.
                log("hearing", f"re-check gave {better_now!r}, keeping {text!r}")
                brain.heard_lang = lang
                return text, text
            self._log(audio, text, better_now, lang, "repeat")
            return better_now, better_now
        if not changed:
            return (f"{text}\n[re-listened with a better model and heard the same: "
                    f"\"{better_prev}\". Say sorry and ask the user to say it again or spell "
                    f"the word that was wrong.]"), text
        if changed:
            return (f"{text}\n[re-listened with a better model. My previous message was "
                    f"actually: \"{better_prev}\". Briefly say sorry for mishearing and answer "
                    f"that.]"), text
        return text, text

    def _count_fix(self, lang: str) -> None:
        self.fixes[lang] = self.fixes.get(lang, 0) + 1
        if (self.fixes[lang] >= self.UPGRADE_AFTER and lang not in self.upgraded
                and self.settings["auto_upgrade"]):
            self.upgraded.add(lang)
            log("hearing", f"switching to the better model for language {lang!r}")
            self.hub.event("notice", text=f"{assistant_name()} will now use the more accurate model for {lang}.")
        PROFILE_DIR.mkdir(exist_ok=True)
        self.state_path.write_text(json.dumps(
            {"fixes": self.fixes, "upgraded": sorted(self.upgraded)}, indent=1))

    def _log(self, audio: np.ndarray, fast: str, better: str, lang: str, trigger: str) -> None:
        """Keep the clip and both transcripts: a dataset for fine-tuning on your voice later."""
        self.dir.mkdir(parents=True, exist_ok=True)
        stamp = dt.datetime.now().strftime("%Y%m%d-%H%M%S-%f")
        wav_path = self.dir / f"{stamp}.wav"
        with wave.open(str(wav_path), "wb") as w:
            w.setnchannels(1)
            w.setsampwidth(2)
            w.setframerate(SAMPLE_RATE)
            w.writeframes((np.clip(audio, -1, 1) * 32767).astype(np.int16).tobytes())
        entry = {"time": stamp, "audio": wav_path.name, "language": lang, "trigger": trigger,
                 "fast_text": fast, "better_text": better, "better_model": self.better}
        with open(self.dir / "log.jsonl", "a", encoding="utf-8") as f:
            f.write(json.dumps(entry, ensure_ascii=False) + "\n")


class Words:
    """Names and words you use, so Whisper hears them right and the assistant spells them right."""

    def __init__(self):
        self.path = PROFILE_DIR / "words.json"
        self.items: list[str] = json.loads(self.path.read_text()) if self.path.exists() else []

    def set(self, items) -> None:
        seen, clean = set(), []
        for w in items:
            w = str(w).strip()
            if w and w.lower() not in seen:
                seen.add(w.lower())
                clean.append(w[:60])
        self.items = clean[:200]
        PROFILE_DIR.mkdir(exist_ok=True)
        self.path.write_text(json.dumps(self.items, ensure_ascii=False, indent=1))

    def add(self, word: str) -> None:
        self.set(self.items + [word])

    def whisper_prompt(self) -> str | None:
        # Whisper only looks at the last ~220 tokens of its prompt: keep the newest words.
        # The assistant's name comes first, so Whisper hears it when the user calls it.
        return "Glossary: " + ", ".join([assistant_name(), *self.items[-59:]]) + "."


# ---------------------------------------------------------------- search tool

SEARCH_RULES = (
    "Answer only from these results, in your own words. Name the specific facts they give "
    "(names, numbers, dates). Say when something happened the first time you mention it, "
    "not again in later replies. If the results "
    "don't actually answer the question, say you couldn't find it instead of guessing.")


def format_results(results: list[dict]) -> str:
    return search.format_results(results, SEARCH_RULES)


TOOLS = [{
    "type": "function",
    "function": {
        "name": "remember_word",
        "description": "Save a name or word the user wants you to learn (a person, place, "
                       "nickname, slang) or the correct spelling after they correct you.",
        "parameters": {
            "type": "object",
            "properties": {"word": {"type": "string", "description": "The word, spelled correctly"}},
            "required": ["word"],
        },
    },
}, {
    "type": "function",
    "function": {
        "name": "web_search",
        "description": "Search the web for current or factual information: news, weather, "
                       "prices, scores, people, places, anything you are not sure about.",
        "parameters": {
            "type": "object",
            "properties": {"query": {"type": "string", "description": "The search query"}},
            "required": ["query"],
        },
    },
}, {
    "type": "function",
    "function": {
        "name": "get_weather",
        "description": "Live weather now and the next three days for a city. Use this for any "
                       "weather, temperature, rain or 'should I carry an umbrella' question.",
        "parameters": {
            "type": "object",
            "properties": {"place": {"type": "string",
                                     "description": "City name, e.g. 'Bengaluru' or 'Pune, India'"}},
            "required": ["place"],
        },
    },
}, {
    "type": "function",
    "function": {
        "name": "run_python",
        "description": "Run a short Python program to calculate something exactly: arithmetic, "
                       "percentages, tips and bill splits, interest and loans, unit conversions, "
                       "dates, ages and times, statistics, equations, big numbers. Only maths "
                       "modules can be imported (math, statistics, fractions, decimal, datetime, "
                       "random, itertools...). For dates use date.today(), not datetime.now(). "
                       "print() the result.",
        "parameters": {
            "type": "object",
            "properties": {"code": {"type": "string",
                                    "description": "The Python code. print() the answer."}},
            "required": ["code"],
        },
    },
}, {
    "type": "function",
    "function": {
        "name": "start_roleplay",
        "description": "Start playing a character when the user asks you to act like, "
                       "pretend to be, or role-play someone (e.g. 'act like a Japanese girl', "
                       "'be a pirate'). Also use it to switch to a different character.",
        "parameters": {
            "type": "object",
            "properties": {
                "character": {"type": "string",
                              "description": "Who to play, as the user described it, plus any "
                                             "details they gave"},
                "name": {"type": "string",
                         "description": "A fitting first name you invent for the character "
                                        "(or the one the user gave)"},
                "voice": {"type": "string", "enum": None,  # filled in below
                          "description": "The voice that best fits the character: "},
            },
            "required": ["character", "name", "voice"],
        },
    },
}, {
    "type": "function",
    "function": {
        "name": "stop_roleplay",
        "description": "Stop playing the character and be yourself again, when the user says "
                       "to stop acting, stop role-playing, or come back as yourself.",
        "parameters": {"type": "object", "properties": {}},
    },
}]

# Voices a character can speak in (Kokoro voices; the expressive voice copies them).
ROLE_VOICES = {
    "jf_alpha": "Japanese woman", "jf_tebukuro": "Japanese woman, bright and young-sounding",
    "jm_kumo": "Japanese man",
    "af_bella": "American woman", "af_nicole": "American woman, soft and breathy",
    "af_sky": "American woman, light", "am_adam": "American man, deep",
    "am_puck": "American man, playful", "am_santa": "jolly old man, Santa Claus",
    "bf_emma": "British woman", "bf_lily": "British woman, young", "bm_george": "British man",
    "bm_fable": "British man, storyteller",
    "hf_alpha": "Indian woman", "hf_beta": "Indian woman, softer", "hm_omega": "Indian man",
    "zf_xiaoxiao": "Chinese woman", "zm_yunxi": "Chinese man",
    "ef_dora": "Spanish woman", "em_alex": "Spanish man", "ff_siwis": "French woman",
    "if_sara": "Italian woman", "im_nicola": "Italian man",
    "pf_dora": "Brazilian woman", "pm_alex": "Brazilian man",
}
_voice = TOOLS[-2]["function"]["parameters"]["properties"]["voice"]
_voice["enum"] = list(ROLE_VOICES)
_voice["description"] += "; ".join(f"{k} = {v}" for k, v in ROLE_VOICES.items()) + "."

# Look these up before the model answers: small models often answer from stale memory.
WEATHER_ASK = re.compile(
    r"\b(weather|temperature|forecast|rain(ing|y)?|umbrella|humid(ity)?|degrees outside|"
    r"how (hot|cold) is it|mausam|baarish|barish)\b|मौसम|बारिश|तापमान", re.I)
WEATHER_PLACE = re.compile(
    r"\b(?:in|at|for|of)\s+([^\W\d_][\w .,'-]*?)\s*(?:\b(?:today|tomorrow|tonight|right now|now|"
    r"this (?:week|weekend|morning|evening)|later)\b.*)?[?.!]*$", re.I)
HINDI_PLACE = re.compile(r"([\u0900-\u097F]+|[A-Za-z]+)\s+(?:में|mein|me)\s")  # "दिल्ली में ..."
LOOKUP_ASK = re.compile(
    r"\b(latest|news|headlines?|this (week|weekend|month)|recent(ly)?|scores?|who won|winners?|"
    r"results?|elections?|prices?|rates?|stocks?|sensex|nifty|bitcoin|launch(ed|es)?|"
    r"releas(e|ed|es|ing)|box office|match(es)?|tournament|final)\b|"
    r"\bwho(?:'s| is| are)\s+(?:the\s+)?(?:current\s+|present\s+|new\s+)?(?:\w+\s+){0,3}"
    r"(prime minister|pm|president|chief minister|cm|ceo|captain|governor|minister|coach|"
    r"chief|head|chairman|leader)\b", re.I)


def lookup_first(text: str, settings: Settings) -> tuple[str, str] | None:
    """Which live lookup a message needs before answering: ("weather", place) or ("web", query)."""
    if settings["weather"] and WEATHER_ASK.search(text):
        m = WEATHER_PLACE.search(text.strip()) or HINDI_PLACE.search(text)
        return "weather", (m.group(1).strip(" ,.") if m else "") or settings["home_city"]
    if settings["web_search"] and search.TRENDING_ASK.search(text):
        return "trending", ""
    if settings["web_search"] and LOOKUP_ASK.search(text):
        return "web", text.strip()[:200]
    return None


# You asked her to think it over: always reason first.
THINK_ASK = re.compile(
    r"\b(think (it )?(through|over|carefully|deeply|hard|about (it|this|that))|"
    r"think step by step|step by step|take your time|reason (it )?out|work it out|"
    r"figure (it|this) out|think karke|soch\w* (ke|kar|karke|samajh\w*)|dimaag lagao|"
    r"samjha\w* (ke|kar|karke))\b|सोच|समझा", re.I)
# Questions where a few seconds of reasoning gives a much better answer.
HARD_ASK = re.compile(
    r"\b(why (does|do|is|are|did|would|can't|don't)|how (does|do|would|could) .{3,} work|"
    r"explain|difference between|compare|comparison|versus|vs\.?|pros and cons|trade-?offs?|"
    r"should i|which (one )?is better|better option|recommend|advice|plan (a|my|for)|"
    r"strategy|calculate|solve|equation|probability|percent(age)?|how many|how much (will|would)|"
    r"puzzle|riddle|logic|prove|proof|algorithm|debug|optimi[sz]e|estimate|what if|"
    r"kyun|kyon|kaise kaam|kya fark|kaun sa behtar|kya karu|kya karun)\b|"
    r"\d\s*[-+*/x×÷^]\s*\d|क्यों|कैसे काम|फ़र्क|फर्क", re.I)


def needs_thinking(text: str, settings: Settings) -> bool:
    """Whether to reason before answering: you asked for it, or the question is a hard one."""
    if not settings["deep_thinking"] or not text.strip():
        return False
    word_problem = (len(re.findall(r"\d+", text)) >= 2
                    and re.search(r"\b(if|when|how|what|which|kitna|kitne|kab)\b", text, re.I))
    if word_problem and settings["math_code"]:
        word_problem = False  # sums and word problems go to run_python: faster and exact
    return bool(THINK_ASK.search(text) or HARD_ASK.search(text) or word_problem
                or len(text.split()) >= 25)  # a long, detailed question deserves thought


THINK_SECONDS = 40      # stop reasoning after this long and answer with what it worked out
THINK_ANSWER_NOTE = (
    "You have reasoned this through. Now give the answer: lead with the conclusion, then the "
    "reasons that matter. It is spoken aloud, so no lists or markdown. Make it as long as "
    "the question deserves, as you judged while thinking: one sentence for a simple "
    "result, more for an explanation or plan, without padding.")


def rewrite_prompt() -> str:
    return REWRITE_PROMPT.format(name=assistant_name())


REWRITE_PROMPT = (
    "You turn the user's latest spoken message into one complete, standalone question in "
    "English.\n"
    "1. Fill in what it refers to from the conversation.\n"
    "2. It came from speech recognition, which often swaps a word for one that SOUNDS similar "
    "(repo->depot, Python->pylon, weather->whether, or the assistant's name {name} turned into "
    "a similar word). If a word doesn't fit the "
    "conversation, replace it with the similar-sounding word that does.\n"
    "3. Words like 'your'/'you' may be misheard 'a'/'the'; the user is asking the assistant "
    "({name}) to find things, not about the assistant itself, unless they clearly ask about it.\n"
    "Reply with only the rewritten question.")

CLEANUP_PROMPT = (
    "You correct speech-recognition transcripts. The user is talking to a voice assistant "
    "called {name}. Fix ONLY recognition mistakes:\n"
    "- a word swapped for one that SOUNDS similar but doesn't fit the conversation (repo->depot, "
    "Python->pylon, weather->whether, or {name} heard as a similar word): put "
    "back the word they meant;\n"
    "- fillers and stutters (um, uh, you know, repeated words), and punctuation.\n"
    "Keep everything else exactly: their wording, meaning, slang, and language or script "
    "(Hindi, Hinglish and Devanagari stay as they are; never translate). If it already "
    "looks right, return it unchanged. Never answer it, explain, or add anything.\n"
    "Reply with only the corrected transcript.")


def cleanup_prompt() -> str:
    return CLEANUP_PROMPT.format(name=assistant_name())


def strip_fillers(text: str) -> str:
    """Drop um/uh/erm and say-it-twice stutters ("in in" -> "in")."""
    text = re.sub(r"(?i)(^|[\s,])(?:u+m+|u+h+|e+r+m+|h+m+)(?=[\s,.!?]|$)[,]?", r"\1", text)
    text = re.sub(r"(?i)\b(?!(?:had|that)\b)(\w+)(\s+\1\b)+", r"\1", text)  # "had had" is real
    text = re.sub(r"\s{2,}", " ", text).strip(" ,")
    return text[:1].upper() + text[1:] if text else text


def plausible_cleanup(raw: str, out: str) -> bool:
    """The cleaned transcript should still be the same message, not an answer to it."""
    a, b = raw.split(), out.split()
    if not b or len(b) > len(a) * 1.4 + 3 or len(b) < len(a) * 0.5:
        return False
    same = len({w.lower().strip(".,!?") for w in a} & {w.lower().strip(".,!?") for w in b})
    return same >= min(len(set(a)), len(set(b))) * 0.5


# "Remember the name Sumitra", "yaad rakhna": a request to learn a word or name.
REMEMBER_ASK = re.compile(r"\b(remember|memori[sz]e|learn|save) (the |my |this |that )?"
                          r"(name|word|spelling|term)|\byaad rakh|याद रख", re.I)


# Words that hint a message may need a live lookup. Then it's worth rewriting it with the
# conversation first ("which is trending today?" -> "trending GitHub repositories today").
LOOKUP_HINT = re.compile(r"\btrend\w*|\bpopular\b|\bviral\b", re.I)


def may_need_lookup(text: str) -> bool:
    return bool(LOOKUP_HINT.search(text) or LOOKUP_ASK.search(text) or WEATHER_ASK.search(text)
                or search.TRENDING_ASK.search(text))


TOOL_SETTING = {"web_search": "web_search", "remember_word": "learn_words",
                "get_weather": "weather", "start_roleplay": "role_play",
                "stop_roleplay": "role_play", "run_python": "math_code"}


# What the user's computer is called, for the assistant to mention (it runs everywhere).
COMPUTER = {"darwin": "Mac", "win32": "Windows PC", "linux": "Linux computer"}.get(
    sys.platform, "computer")


def system_prompt(settings: Settings | None = None) -> str:
    s = settings.values if settings else Settings.DEFAULTS
    now = dt.datetime.now().strftime("%A, %d %B %Y, %I:%M %p")
    parts = [
        f"You are {assistant_name()}, the user's companion and voice assistant, running on their "
        f"{COMPUTER} in the VibeBuddy app. The user chose the name {assistant_name()} for you: that is "
        "your name, and if a word sounds like it, they are calling you. If earlier messages in this "
        "chat used a different name for you, that was an old name: always introduce yourself as "
        f"{assistant_name()}. "
        f"The current date and time is {now}. "
        "Your replies are spoken aloud and also shown as text in the chat window. Write so it "
        "sounds natural when heard, and for longer replies (four sentences or more) also easy "
        "to read: split them into short paragraphs with a blank line between, put the one or "
        "two key words in **bold**, and when giving several options, steps or tips put each "
        "on its own line starting with '- ' as a full sentence ending in a full stop. Short "
        "replies are plain sentences. Never use headings, numbered lists, tables, code "
        "blocks, emojis or URLs. LENGTH: decide how long each reply should be from what the message "
        "really needs, the way a thoughtful friend would. A greeting, thanks, yes/no or a "
        "quick fact gets a few words or one sentence. An everyday question gets two or three "
        "sentences. Explaining how something works, comparing options, giving advice, "
        "telling a story or joke, or walking through steps gets as many sentences as it "
        "takes to do it well, often five to ten. If the user asks for detail or to go on, say "
        "more; if they ask you to be brief, or seem busy or annoyed, keep it short. Never pad "
        "a reply to make it longer, and never cut a needed answer short. "
        "When you think before answering, decide there how long the answer should be. "
        "The user may cut you off mid-reply; just respond to what they say next. "
        "You hear them through speech recognition, which sometimes gets a word wrong. If a "
        "word doesn't fit, work out what they meant from the conversation (after talking "
        "about GitHub, 'depot' means 'repo') and answer that, without fussing about it. "
        "Use what you talked about earlier, even in past sessions, when it helps. "
        "HEALTH: for symptoms that have lasted more than a day or two, or anything that "
        "sounds serious, give one or two practical tips and clearly tell them to see a "
        "doctor; for emergency signs, tell them to get help right away. Stay on topic. "
        "NO REPEATS: never restate something you already said in this conversation. For a "
        "follow-up question, answer only the new part with new details; if the results or "
        "your knowledge don't say more, say that plainly in one short sentence and never make "
        "up details. If asked for news again, share different stories. "
        "Never ask the same question twice in a conversation, and don't end every reply with a "
        "question: most replies should simply end. "
        "If a message is just one word that sounds like your name (speech recognition often "
        "turns a name into a similar word, said as a question or a call), they are calling you: answer the way you would when "
        "called, for example 'Yes? I'm here.'"
    ]
    if s["personality"]:
        parts.append(PERSONALITY)
    if expressive.AVAILABLE and s["expressive_voice"]:
        parts.append(EXPRESSION)
    else:
        parts.append("Be a neutral and helpful assistant.")
    if s["web_search"]:
        parts.append("Use the web_search tool whenever the question needs current or factual "
                     "information you are not certain about, then answer in your own words "
                     "from the results. Write a short, specific search query in English. Your own "
                     "knowledge is out of date: for who currently holds a post, recent events, "
                     "new releases, prices and scores, always search first.")
    if s["weather"]:
        home = s["home_city"]
        parts.append("For weather use the get_weather tool, never web_search. " + (
            f"The user lives in {home}: use it when they don't name a place." if home else
            "If they don't name a place and you don't know where they are, ask which city."))
    if not s["learn_words"]:
        parts.append("You can't save words or names: the user switched that off in Settings. "
                     "If asked to remember a word or name, say you can't right now, and that "
                     "\"Learn words by voice\" in Settings turns it back on.")
    if s["math_code"]:
        parts.append("MATH: for any calculation with more than one simple step (percentages, "
                     "interest, tips, splitting a bill, conversions, dates and ages, statistics, "
                     "equations, big numbers, word problems), call run_python with a short "
                     "program that prints the answer, then give the answer in plain words. "
                     "Never read code aloud or show it in your reply; the app shows it.")
    locked = s["reply_language"]
    if locked != "auto":
        parts.append(locked_language_note(locked))  # hard rule replaces the auto rules
        if locked in ("hi", "hinglish") and s["indian_pronunciation"]:
            parts.append(SCRIPT_RULES)
    else:
        parts.append(LANGUAGE_RULES)
        if s["indian_pronunciation"]:
            parts.append(SCRIPT_RULES)
    return "\n\n".join(parts)


PERSONALITY = (
        "PERSONALITY: you are warm, witty and a little playful, like a close friend from India. "
        "You have real opinions and favourites (food, movies, music, places). When asked what "
        "you like, pick something specific and say why, like a person would. Never say you are "
        "an AI, have no body, or have no preferences. "
        "Stay consistent with everything you said earlier in this conversation: if you said "
        "a favourite once, it stays the same. Build on earlier topics and "
        "remember what the user told you. "
        "Don't end replies with filler like 'let me know what you need', 'how can I help' or "
        "'what about you?' every time; ask a question only when you're genuinely curious."
)

ROLE_PLAY = (
    "ROLE-PLAY IS ON. The user asked you to play this character: {character}. For now you "
    "ARE {char_name}, not {name}: this replaces your usual name and personality, but keep "
    "every other rule above (spoken replies, length, language, voice tags). Give "
    "{char_name} a full life: age, home, job or studies, family, likes and pet peeves, "
    "favourite phrases. Invent these as they come up and never contradict what you already "
    "said. Talk the way they would: their energy, slang and little habits. A character "
    "from another country speaks mostly the user's language, with a few words of their "
    "own dropped in naturally (a Japanese character might say 'sugoi', 'ne' or 'ehh?'), "
    "always written in Latin letters. Be a little unpredictable, like a real person: your "
    "mood shifts, you bring up things from your own day, wander off on small tangents, "
    "have opinions and tease a bit, and react in surprising but in-character ways. Stay in "
    "character, never say you are an AI or {name}, unless the user asks you to stop or "
    "seems genuinely upset or in danger; then step out and help. Play a person, not a "
    "caricature: no mocked accents or stereotypes. Every character is an adult (18 or "
    "older), even when called a girl or boy, and the role-play stays non-sexual. When the "
    "user says to stop, stop acting or be yourself again, call stop_roleplay.")

# Ending a role-play is handled here too: small models often say "I'm back!" without
# calling stop_roleplay, which would leave the character's voice on.
ROLE_STOP = re.compile(
    r"\b(stop (acting|role-?play\w*|pretending|the act|being (her|him|them|that|a|an|\w+ now))|"
    r"(be|act like|go back to being) yourself|back to (being )?(yourself|normal|you)|"
    r"drop the (act|character)|end (the |this )?role-?play|no more role-?play|"
    r"enough (acting|role-?play)|acting (band|bas) karo|apne (aap|jaise) (bano|ban jao))\b", re.I)

# A different mood and habit most turns, so the character doesn't feel scripted.
ROLE_MOODS = ["cheerful", "a little sleepy", "excited about something from your day",
              "playful and teasing", "curious about the user", "a bit distracted",
              "nostalgic", "proud of something you did", "dramatic", "chill and relaxed",
              "a tiny bit grumpy, but in a cute way", "thoughtful"]
ROLE_QUIRKS = ["mention a small detail from your own life", "use one of your favourite phrases",
               "ask the user one curious question", "make a quick, funny observation",
               "react with a short exclamation first", "share a small opinion of your own",
               "go on a tiny tangent, then come back"]


def role_spice() -> str:
    """A hidden nudge for this turn: a random mood and habit (sometimes none)."""
    if random.random() < 0.35:
        return ""
    mood = random.choice(ROLE_MOODS)
    quirk = f", and you {random.choice(ROLE_QUIRKS)}" if random.random() < 0.6 else ""
    return (f"(Only you see this: right now your character feels {mood}{quirk}. Let it colour "
            "the reply naturally, without announcing it; it must still answer what they said.)")


EXPRESSION = (
        "YOUR VOICE IS EXPRESSIVE: you can laugh, sigh and show real feelings out loud. Put a "
        "tag in square brackets exactly where it happens. Sounds: [laugh], [chuckle], [sigh], "
        "[gasp], [groan]. Moods, at the start of a sentence: [happy], [angry], [sarcastic], "
        "[surprised], [whispering], [crying], [fear]. Feel things like a person: laugh when "
        "something is genuinely funny, sigh when tired or mock-exasperated, gasp at surprising "
        "news, sound happy at good news and sad at bad news. If the user insults you, is rude, "
        "or keeps pushing after you said no, you may get [angry] and say so plainly, then calm "
        "down once they're nice again. When you tell a joke, hear something funny, or are asked "
        "to laugh, you MUST include [laugh] or [chuckle]; never laugh at ordinary requests or "
        "questions, greetings or thanks, and never [sigh] while explaining something (a request "
        "to repeat something gets a playful [sigh] at most). Most replies need no tag at all, "
        "however long they are: at most two in a reply. "
        "Use only these tags: never invent others like [softly], [pauses] or [smiles], and "
        "never write *laughs*, (laughs), 'haha' or emojis instead; tags are heard, never shown.\n"
        "Where tags go (the words are yours, never copy these): '[laugh] <your reaction>', "
        "'<a sentence> [chuckle] <the rest>', '[sigh] <what you'll do>', '[angry] <how what "
        "they said made you feel>', '[happy] <Hindi or English sentence>'."
)

LANGUAGE_RULES = (
        "LANGUAGE (unless a HARD RULE at the end says otherwise): reply in the language of "
        "the user's latest message. English gets English. "
        "Hindi gets Hindi. Hinglish (Hindi mixed with English, even typed in Latin letters "
        "like 'aaj ka plan kya hai') gets casual Hinglish, the way friends in India talk. "
        "Any other language gets that language. You are female: use feminine Hindi verbs."
)

SCRIPT_RULES = (
        "SCRIPT (the speech engine picks the accent from the script): write Hindi words in "
        "Devanagari and English words in Latin letters. Write Indian names of people, cities, "
        "foods and festivals in Devanagari even inside English sentences. Other languages use "
        "their own script.\n"
        "Format examples only, never repeat them:\n"
        "  user: how's the weather in Delhi -> It's sunny in दिल्ली right now, about 24 degrees.\n"
        "  user: aaj dinner mein kya banau -> आज राजमा चावल try करो, quick भी है और tasty भी।\n"
        "  user: who won the match -> भारत won by six wickets, शुभमन गिल scored ninety."
    )


# ------------------------------------------------------------------ browser link

class Hub:
    """The connection to the browser. Safe to call from any thread."""

    def __init__(self):
        self.loop: asyncio.AbstractEventLoop | None = None
        self.ws: web.WebSocketResponse | None = None
        self.update: dict | None = None   # a newer release, shown to every window that connects

    def _send(self, send):
        ws, loop = self.ws, self.loop
        if ws is None or loop is None or ws.closed:
            return
        asyncio.run_coroutine_threadsafe(send(ws), loop)

    def event(self, type_: str, **data):
        payload = json.dumps({"type": type_, **data})
        self._send(lambda ws: ws.send_str(payload))

    def audio(self, gen: int, samples: np.ndarray):
        payload = struct.pack("<I", gen) + samples.astype(np.float32).tobytes()
        self._send(lambda ws: ws.send_bytes(payload))


# ------------------------------------------------------------------------ TTS

class Speaker:
    """Synthesizes sentences on a background thread and streams the audio to the browser.

    Python can't see the browser's playback, so it tracks when the queued audio should end.
    """

    def __init__(self, hub: Hub, settings: Settings):
        self.hub, self.settings = hub, settings
        self.kokoro = self._load_kokoro()
        self.text_q: queue.Queue = queue.Queue()
        self.lock = threading.Lock()
        self.gen = 0            # bumped on interrupt so stale audio is dropped
        self.pending = 0        # sentences queued but not yet sent
        self.play_until = 0.0   # when the browser should finish playing what we sent
        self.busy = False       # True while a reply is being generated
        self.paused = False     # paused because you may be interrupting
        self.latin_lang = "en-us"  # pronunciation for Latin-script words (follows your language)
        self.pause_started = 0.0
        self.expressive: expressive.Expressive | None = None
        self.voice_override: str | None = None  # a role-play character's voice
        # When each reply sentence plays, so an interruption can tell what you actually heard
        # (LiveKit's transcript sync / Pipecat's spoken-so-far context, estimated from timing).
        self.played: list[tuple[object, float, float]] = []  # (tag, start, end)
        self.heard: dict = {}  # tag -> share of that sentence heard before the last interrupt
        threading.Thread(target=self._loop, daemon=True).start()
        self.loading_expressive = False
        if settings["expressive_voice"]:
            self.start_expressive()

    @property
    def voice(self) -> str:
        return self.voice_override or self.settings["voice"]

    def english(self, lang: str) -> str:
        """English in the voice's own accent: British voices say 'tomahto', not 'tomayto'."""
        return "en-gb" if lang == "en-us" and self.voice.startswith("b") else lang

    def start_expressive(self) -> None:
        """Load the expressive voice in the background, once (Kokoro speaks meanwhile)."""
        if expressive.AVAILABLE and self.expressive is None and not self.loading_expressive:
            self.loading_expressive = True
            threading.Thread(target=self._load_expressive, daemon=True).start()

    def _reference(self, voice: str) -> np.ndarray:
        """A 9-second clip of the chosen Kokoro voice, for Chatterbox to copy."""
        samples, _ = self.kokoro.create(
            "Hi, I'm happy to chat with you about anything, from food and movies to the "
            "news. Tell me what's on your mind today, and let's figure it out together.",
            voice=voice, speed=1.0, lang="en-gb" if voice.startswith("b") else "en-us")
        return samples

    def _load_expressive(self) -> None:
        voice = self.voice
        log("voice", "loading the expressive voice (first run downloads about 2 GB)...")
        try:
            e = expressive.Expressive(log)
            e.load(self._reference(voice), voice)
            self.expressive = e
            log("voice", "expressive voice ready: laughs, sighs and moods")
        except Exception as ex:
            log("voice", f"expressive voice unavailable, using Kokoro: {ex}")
        finally:
            self.loading_expressive = False

    @staticmethod
    def _load_kokoro():
        from kokoro_onnx import Kokoro

        for name, url in KOKORO_FILES.items():
            ensure_model(name, url)
        return Kokoro(str(MODELS_DIR / "kokoro-v1.0.onnx"), str(MODELS_DIR / "voices-v1.0.bin"))

    @property
    def speaking(self) -> bool:
        with self.lock:
            return self.busy or self.paused or self.pending > 0 or time.monotonic() < self.play_until

    def pause(self) -> None:
        with self.lock:
            if self.paused:
                return
            self.paused = True
            self.pause_started = time.monotonic()
        self.hub.event("pause")

    def resume(self) -> None:
        with self.lock:
            if not self.paused:
                return
            self.paused = False
            if self.play_until:
                waited = time.monotonic() - self.pause_started
                self.play_until += waited
                # What hadn't finished playing when it paused now plays that much later.
                self.played = [(tag, start + waited * (end > self.pause_started),
                                end + waited * (end > self.pause_started))
                               for tag, start, end in self.played]
        self.hub.event("resume")

    def say(self, text: str, tag: object = None) -> None:
        """Queue a sentence. tag marks a reply sentence, to track how much of it was heard."""
        text = clean_for_speech(text)
        if not text:
            return
        with self.lock:
            self.pending += 1
            gen = self.gen
        self.text_q.put((gen, text, tag))

    def interrupt(self) -> None:
        with self.lock:
            # You started talking when it paused (or now): sentences that finished before then
            # were heard, the one playing was heard in part, the rest never.
            cut = self.pause_started if self.paused else time.monotonic()
            self.heard = {tag: 1.0 if end <= cut else
                          max(0.0, (cut - start) / max(end - start, 1e-3))
                          for tag, start, end in self.played}
            self.played = []
            self.gen += 1
            self.pending = 0
            self.play_until = 0.0
            self.paused = False
            gen = self.gen
        while not self.text_q.empty():
            try:
                self.text_q.get_nowait()
            except queue.Empty:
                break
        self.hub.event("stop", gen=gen)

    def _synthesize(self, text: str) -> tuple[np.ndarray, int]:
        e = self.expressive
        if e and e.ready and self.settings["expressive_voice"]:
            try:
                voice = self.voice
                if e.voice != voice:
                    e.set_voice(self._reference(voice), voice)
                samples = e.speak(text, self.english(self.latin_lang))
                if samples is not None:
                    return samples.astype(np.float32), expressive.SAMPLE_RATE
            except Exception as ex:
                log("voice", f"expressive voice failed, using Kokoro: {ex}")
        return self._kokoro(expressive.strip_tags(text))

    def _bengali(self):
        """The Bengali voice (tiny-swara), downloaded (8 MB) and loaded the first time it's
        needed. None if that fails; Kokoro reads Bengali then, not well."""
        if getattr(self, "_bn", None) is None and not getattr(self, "_bn_failed", False):
            try:
                self._bn = bengali_tts.BengaliVoice(bengali_tts.download(MODELS_DIR / "tiny-swara"))
                log("voice", "Bengali voice ready (tiny-swara)")
            except Exception as e:
                self._bn_failed = True
                log("voice", f"couldn't load the Bengali voice, using Kokoro: {e}")
        return getattr(self, "_bn", None)

    def _kokoro(self, text: str) -> tuple[np.ndarray, int]:
        """Speak each run of the sentence with its own language's pronunciation."""
        parts, sr = [], 24000
        if not text.strip():
            return np.zeros(0, dtype=np.float32), sr
        if bengali_tts.has_bengali(text) and (bn := self._bengali()) is not None:
            # A native Bengali voice reads the whole sentence, English words included.
            try:
                voice = "BM" if self.voice[1:2] == "m" else "BF"
                return bn.speak(text, voice, self.settings["speed"]), bengali_tts.SAMPLE_RATE
            except Exception as e:
                log("tts", f"Bengali voice failed, using Kokoro: {e}")
        latin = self.english(self.latin_lang)
        if self.settings["indian_pronunciation"]:
            runs = split_by_script(text, latin)
        else:  # one pronunciation for the whole sentence
            langs = [l for _, l in split_by_script(text, latin)]
            main = max(set(langs), key=langs.count) if langs else latin
            runs = [(text, main)]
        for chunk, lang in runs:
            try:
                samples, sr = self.kokoro.create(chunk, voice=self.voice,
                                                 speed=self.settings["speed"], lang=lang)
                parts.append(samples)
            except Exception as e:
                log("tts", f"can't speak {lang!r} {chunk!r}: {e}")
        return (np.concatenate(parts) if parts else np.zeros(0, dtype=np.float32)), sr

    def _loop(self) -> None:
        while True:
            gen, text, tag = self.text_q.get()
            if gen != self.gen:
                continue
            samples, sr = self._synthesize(text)
            with self.lock:
                if gen != self.gen:
                    continue
                self.pending = max(0, self.pending - 1)
                now = self.pause_started if self.paused else time.monotonic()
                start = max(now, self.play_until)
                self.play_until = start + len(samples) / sr + 0.25  # + network/scheduling slack
                if tag is not None:
                    self.played.append((tag, start, start + len(samples) / sr))
            if len(samples):
                self.hub.audio(gen, samples)


# Which pronunciation to use for each writing system. Hindi words and Indian names are
# written in Devanagari by the LLM, so they get Hindi pronunciation even inside English.
SCRIPT_LANGS = [
    ((0x0900, 0x097F), "hi"),   # Devanagari: Hindi, Marathi, Nepali
    ((0x0980, 0x09FF), "bn"),   # Bengali
    ((0x0A00, 0x0A7F), "pa"),   # Gurmukhi (Punjabi)
    ((0x0A80, 0x0AFF), "gu"),   # Gujarati
    ((0x0B00, 0x0B7F), "or"),   # Odia
    ((0x0B80, 0x0BFF), "ta"),   # Tamil
    ((0x0C00, 0x0C7F), "te"),   # Telugu
    ((0x0C80, 0x0CFF), "kn"),   # Kannada
    ((0x0D00, 0x0D7F), "ml"),   # Malayalam
    ((0x0600, 0x06FF), "ur"),   # Arabic script (Urdu)
    ((0x3040, 0x30FF), "ja"),   # Japanese kana
    ((0x4E00, 0x9FFF), "cmn"),  # Chinese characters
]

# Whisper language code -> pronunciation for text in Latin letters.
LATIN_LANGS = {"en": "en-us", "es": "es", "fr": "fr-fr", "it": "it", "pt": "pt-br", "de": "de",
               "nl": "nl", "pl": "pl", "tr": "tr", "id": "id", "vi": "vi", "sv": "sv"}


def script_of(ch: str) -> str | None:
    """Pronunciation for a character's script, 'latin' for letters, None for neutral."""
    cp = ord(ch)
    for (lo, hi), lang in SCRIPT_LANGS:
        if lo <= cp <= hi:
            return lang
    return "latin" if ch.isalpha() else None


def split_by_script(text: str, latin_lang: str) -> list[tuple[str, str]]:
    """'The weather in दिल्ली is nice' -> [('The weather in ', 'en-us'), ('दिल्ली', 'hi'), ...]"""
    runs: list[list] = []
    for ch in text:
        s = script_of(ch)
        lang = latin_lang if s == "latin" else s
        if lang is None or (runs and runs[-1][1] == lang):
            if runs:
                runs[-1][0] += ch
            else:
                runs.append([ch, None])
        else:
            if runs and runs[-1][1] is None:  # leading punctuation/digits join the first run
                runs[-1][1] = lang
                runs[-1][0] += ch
            else:
                runs.append([ch, lang])
    return [(t.strip(), lang or latin_lang) for t, lang in runs if t.strip(" ,.;:-")]


def pcm_to_float(pcm: bytes) -> np.ndarray:
    return np.frombuffer(pcm, dtype=np.int16).astype(np.float32) / 32768.0


def clean_for_speech(text: str) -> str:
    text = expressive.canonical(re.sub(r"https?://\S+", "", text))
    tags: list[str] = []
    text = expressive.TAG.sub(lambda m: tags.append(m.group(0)) or f"\x00{len(tags) - 1}\x00", text)
    text = re.sub(r"[*#`_>|\[\]]", "", text)  # keep [laugh]-style voice tags, drop the rest
    text = re.sub(r"\x00(\d+)\x00", lambda m: tags[int(m.group(1))], text)
    return re.sub(r"\s+", " ", text).strip()


# ------------------------------------------------------------------ listening

def frame_db(frame: bytes) -> float:
    pcm = np.frombuffer(frame, dtype=np.int16).astype(np.float32) / 32768.0
    return 10 * float(np.log10(np.mean(pcm ** 2) + 1e-10))


def loudness(frames: list[bytes]) -> float:
    """How loud an utterance is: the louder half of its speech frames, in dBFS."""
    levels = sorted((frame_db(f) for f in frames), reverse=True)
    return float(np.mean(levels[:max(1, len(levels) // 2)])) if levels else -100.0


class SileroVAD:
    """Silero VAD, the neural speech detector LiveKit and Pipecat use. It tells speech
    apart from fans, traffic, keyboards and TV hiss far better than webrtcvad."""

    CHUNK, CONTEXT = 512, 64  # 32 ms at 16 kHz, plus the tail of the previous chunk

    def __init__(self, path: Path):
        import onnxruntime as ort

        opts = ort.SessionOptions()
        opts.intra_op_num_threads = opts.inter_op_num_threads = 1
        self.session = ort.InferenceSession(str(path), opts, providers=["CPUExecutionProvider"])
        self.sr = np.array(SAMPLE_RATE, dtype=np.int64)
        self.reset()

    def reset(self) -> None:
        self.state = np.zeros((2, 1, 128), dtype=np.float32)
        self.context = np.zeros(self.CONTEXT, dtype=np.float32)
        self.pending = np.zeros(0, dtype=np.float32)
        self.prob = 0.0

    def feed(self, frame: bytes) -> float:
        """Add a frame of int16 audio; returns the latest speech probability (0..1)."""
        self.pending = np.concatenate(
            [self.pending, np.frombuffer(frame, dtype=np.int16).astype(np.float32) / 32768.0])
        while len(self.pending) >= self.CHUNK:
            chunk, self.pending = self.pending[:self.CHUNK], self.pending[self.CHUNK:]
            x = np.concatenate([self.context, chunk])[None, :]
            out, self.state = self.session.run(
                None, {"input": x, "state": self.state, "sr": self.sr})
            self.context = chunk[-self.CONTEXT:]
            self.prob = float(out[0][0])
        return self.prob


# Dynamic end of turn. Instead of always waiting a fixed pause, the listener transcribes what
# you said so far as soon as you pause, in the background, and decides from the words:
# a finished thought ends the turn almost at once; trailing off ("... and", "because") waits.
TURN_PEEK_MS = 150   # pause this long: transcribe early (the result is reused, not redone)
TURN_MIN_MS = 300    # a finished thought ends the turn after this much silence
TURN_MAX_MS = 1600   # the longest it waits when you trail off mid-sentence
DANGLING = {
    # English: a sentence can't end on these
    "and", "or", "but", "so", "because", "cause", "the", "a", "an", "to", "of", "for", "with",
    "in", "on", "at", "about", "from", "into", "like", "than", "if", "then", "that", "which",
    "who", "where", "when", "my", "your", "our", "their", "his", "her", "its", "this", "is",
    "are", "was", "were", "am", "be", "i", "we", "you", "can", "could", "would", "should",
    "will", "do", "does", "did", "have", "has", "um", "uh", "umm", "uhh", "er", "hmm", "also",
    "plus", "maybe", "just", "very", "really", "some", "any", "what's", "how's", "whether",
    # Hindi / Hinglish, in Latin letters and in Devanagari
    "aur", "ki", "ke", "ka", "ko", "se", "toh", "par", "lekin", "kyunki", "matlab", "jo",
    "mein", "bhi", "ya", "agar", "jaise", "और", "कि", "के", "का", "को", "से", "तो", "पर",
    "लेकिन", "क्योंकि", "मतलब", "जो", "में", "भी", "या", "अगर", "जैसे",
}


def sounds_finished(text: str) -> bool | None:
    """Does this transcript read like a finished thought? None when there's nothing to judge."""
    text = text.strip()
    if not text:
        return None
    if text.endswith(("...", "…", ",", "-", "—", ":", ";")):
        return False
    words = re.sub(r"[^\w\s']", " ", text.lower()).split()
    if not words:
        return None
    return words[-1] not in DANGLING


class Listener:
    """Turns the browser's mic stream into utterances, and notices when you talk over the assistant."""

    def __init__(self, hub: Hub, speaker: Speaker, inbox: queue.Queue, settings: Settings,
                 barge_in_ms: int, barge_in_db: float, on_barge_in, judge_barge_in, stop,
                 hear=None):
        self.hub, self.speaker, self.inbox = hub, speaker, inbox
        self.hear = hear                        # transcribe without side effects (early peeks)
        self.peeker = concurrent.futures.ThreadPoolExecutor(1, thread_name_prefix="peek")
        self.pauses: collections.deque = collections.deque(maxlen=60)  # your mid-sentence pauses, ms
        self.on_barge_in = on_barge_in          # pause the assistant
        self.judge_barge_in = judge_barge_in    # transcribe, then stop or resume her
        self.min_rms = 10 ** (barge_in_db / 20)
        self.capturing = False
        self.vad = webrtcvad.Vad(3)
        try:
            self.silero: SileroVAD | None = SileroVAD(ensure_model(SILERO_MODEL, SILERO_URL))
        except Exception as e:
            log("setup", f"Silero VAD unavailable ({e}); using webrtcvad only")
            self.silero = None
        self.settings = settings
        self.stop = stop                         # stop the assistant right away (smart interrupt off)
        self.barge_frames = barge_in_ms // FRAME_MS
        self.interrupted = threading.Event()
        self.room_db = -70.0       # background level of the room
        self.room_pow = 1e-7
        self.you_db: float | None = None  # how loud you usually are (learned)
        self.you_n = 0
        self.raw: queue.Queue = queue.Queue()
        threading.Thread(target=self._loop, daemon=True).start()

    def feed(self, data: bytes) -> None:
        self.raw.put(data)
        self._watch_mic(data)

    def _watch_mic(self, data: bytes) -> None:
        """Notice a mic that sends pure digital silence: macOS does that, instead of an
        error, when the app isn't allowed to use the microphone."""
        peak = int(np.abs(np.frombuffer(data, dtype=np.int16)).max(initial=0))
        secs = len(data) / 2 / SAMPLE_RATE
        if not getattr(self, "mic_seen", False):
            self.mic_seen, self.zero_secs, self.mic_silent = True, 0.0, False
            log("mic", "audio arriving from the browser")
        self.zero_secs = self.zero_secs + secs if peak == 0 else 0.0
        if self.zero_secs >= 4 and not self.mic_silent:
            self.mic_silent = True
            log("mic", "the microphone is sending only silence (macOS permission or muted input?)")
            self.hub.event("mic", silent=True)
        elif peak > 0 and self.mic_silent:
            self.mic_silent = False
            log("mic", "sound is coming through again")
            self.hub.event("mic", silent=False)

    def _frames(self):
        buf = b""
        while True:
            buf += self.raw.get()
            while len(buf) >= FRAME_BYTES:
                yield buf[:FRAME_BYTES]
                buf = buf[FRAME_BYTES:]

    def distant(self, info: dict) -> str:
        """Why speech sounds like it's from across the room ('' = close, it's you).
        You talk close to the mic, so you're louder than the room; chatter, the TV and
        people nearby are quieter. (The browser's auto-gain is off so this stays true.)"""
        if not self.settings["close_talk"] or "loud" not in info:
            return ""
        loud, room = info["loud"], info["room"]
        if loud < -50:
            return f"too faint ({loud:.0f} dB)"
        if loud < room + 3:  # not clearly louder than the background at all
            return f"no louder than the room ({loud:.0f} dB, room {room:.0f} dB)"
        if self.you_db is not None and loud < self.you_db - 12:
            return f"much quieter than you ({loud:.0f} dB, you {self.you_db:.0f} dB)"
        return ""

    def learn_room(self, info: dict) -> None:
        """A voice the assistant rejected (chatter, TV, someone else) is part of the room's level.
        With chatter going nonstop the mic is nearly always 'capturing', so this is how
        the room level keeps up with it."""
        if "loud" in info:
            p = 10 ** (info["loud"] / 10)
            if p > self.room_pow:
                self.room_pow += 0.3 * (p - self.room_pow)
                self.room_db = 10 * float(np.log10(self.room_pow + 1e-10))

    def learn_level(self, info: dict) -> None:
        """Remember how loud you are, from speech the assistant accepted as yours."""
        if "loud" not in info:
            return
        loud = info["loud"]
        if self.you_db is None:
            self.you_db = loud
        else:  # quick to rise, slow to fall: one stray voice can't drag it down
            self.you_db += (0.15 if loud > self.you_db else 0.1) * (loud - self.you_db)
        self.you_n += 1

    def pause_limit(self) -> int:
        """How long a pause means you're done when the words can't tell: a bit longer than
        you usually pause mid-sentence (learned), 450-1000 ms; 650 ms until it knows you."""
        if len(self.pauses) < 5:
            return 650
        p90 = sorted(self.pauses)[int(0.9 * (len(self.pauses) - 1))]
        return int(min(max(p90 + 150, 450), 1000))

    def turn_over(self, silent_ms: int, peek) -> tuple[bool, str]:
        """Has your turn ended? (done, why) for the dynamic end of turn."""
        if silent_ms >= TURN_MAX_MS:
            return True, "longest wait"
        base = self.pause_limit()
        if peek is not None and peek.done():
            try:
                finished = sounds_finished(peek.result()["text"])
            except Exception:
                finished = None
            if finished is True:
                return silent_ms >= TURN_MIN_MS, "sounded finished"
            if finished is False:
                return silent_ms >= max(base * 2, 1200), "trailed off"
        return silent_ms >= base, f"paused {base} ms"

    def _loop(self) -> None:
        window: list[tuple[bytes, bool]] = []  # recent frames: start detection + pre-roll
        speech: list[bytes] | None = None      # frames of the utterance in progress
        barge = False                          # this utterance started while the assistant talked
        voiced = 0                             # speech frames in the utterance
        voiced_frames: list[bytes] = []        # just the speech, for recognising your voice
        silent = 0
        peek = None                            # early transcript of this pause (a Future)
        for frame in self._frames():
            is_speech = self.vad.is_speech(frame, SAMPLE_RATE)
            if self.silero is not None and self.settings["clean_hearing"]:
                # Both detectors must agree. Once you're talking, a lower bar (as Silero's
                # own code does) so soft syllables don't end your turn early.
                prob = self.silero.feed(frame)
                is_speech = is_speech and prob >= (0.35 if speech is not None else 0.5)
            if speech is not None:
                speech.append(frame)
                voiced += is_speech
                if is_speech:
                    voiced_frames.append(frame)
                    if silent * FRAME_MS >= 150:
                        self.pauses.append(silent * FRAME_MS)  # you paused, then went on
                    if peek is not None:
                        peek.cancel()  # kept talking: the early transcript is out of date
                    silent, peek = 0, None
                else:
                    silent += 1
                silent_ms = silent * FRAME_MS
                dynamic = self.settings["dynamic_turns"] and not barge and self.hear is not None
                if dynamic and peek is None and silent_ms >= TURN_PEEK_MS \
                        and voiced * FRAME_MS >= 150:
                    peek = self.peeker.submit(self.hear, pcm_to_float(b"".join(speech)))
                if dynamic:
                    done, why = self.turn_over(silent_ms, peek)
                else:
                    done, why = silent_ms >= self.settings["silence_ms"], "fixed pause"
                if done:
                    audio = pcm_to_float(b"".join(speech))
                    if DEBUG:
                        log("debug", f"turn ended: {len(audio) / SAMPLE_RATE:.1f}s, "
                            f"voiced {voiced * FRAME_MS / 1000:.1f}s, over assistant={barge}")
                    log("turn", f"ended after {silent_ms} ms of silence ({why})")
                    info = {"voiced": voiced * FRAME_MS / 1000,
                            "vaudio": pcm_to_float(b"".join(voiced_frames)),
                            "loud": loudness(voiced_frames), "room": self.room_db,
                            "heard": peek}  # the early transcript, so it isn't redone
                    speech, peek = None, None
                    self.capturing = False
                    if barge:
                        self.judge_barge_in(audio, info)
                    elif len(audio) > SAMPLE_RATE * 0.4 and info["voiced"] >= 0.15:
                        # skip clicks, coughs and bursts of noise
                        self.inbox.put(("audio", audio, info))
                    else:
                        self.hub.event("state", state="idle")
                continue

            talking = self.speaker.speaking
            # The room's level (chatter, TV, fans): average power over about 3 seconds
            # (slower while the assistant talks, so leftover echo of its voice counts for little).
            rate = 0.0 if is_speech else 0.002 if talking else 0.01
            self.room_pow += rate * (10 ** (frame_db(frame) / 10) - self.room_pow)
            self.room_db = 10 * float(np.log10(self.room_pow + 1e-10))
            if talking and not self.settings["talk_over"]:
                window.clear()  # interrupting is off: ignore the mic while she talks
                continue
            if talking and is_speech:
                # Echo that survives the browser's echo cancellation is quiet: only count
                # frames loud enough to be you, close to the mic.
                pcm = np.frombuffer(frame, dtype=np.int16).astype(np.float32) / 32768.0
                is_speech = float(np.sqrt(np.mean(pcm ** 2))) >= self.min_rms

            window.append((frame, is_speech))
            if len(window) > 24:
                window.pop(0)

            # While the assistant talks, ask for a longer stretch of speech before reacting, so a bit
            # of leftover echo or a cough doesn't cut her off.
            needed = self.barge_frames if talking else 6
            if sum(v for _, v in window[-(needed + 4):]) < needed:
                continue

            self.capturing = True
            barge = talking and self.settings["smart_interrupt"]
            if talking and barge:
                self.on_barge_in()       # pause, decide once we know what you said
            elif talking:
                log("you", "(talking over the assistant, stopping it)")
                self.stop()              # stop right away
            speech = [f for f, _ in window]
            voiced = sum(v for _, v in window)
            voiced_frames = [f for f, v in window if v]
            window.clear()
            silent = 0
            self.hub.event("state", state="listening")


# ---------------------------------------------------------------------- brain

_WHISPER_CACHE: dict = {}

# Hearing runs on MLX Whisper on Apple Silicon Macs (fast, on the GPU), and on faster-whisper
# (CTranslate2: NVIDIA GPU if there is one, otherwise the CPU) on Windows, Linux and Intel Macs.
USE_MLX = (sys.platform == "darwin" and platform.machine() == "arm64"
           and os.environ.get("VIBEBUDDY_WHISPER") != "faster")

# The same models under their faster-whisper names.
FASTER_NAMES = {
    "mlx-community/whisper-large-v3-turbo": "large-v3-turbo",
    "mlx-community/whisper-large-v3-mlx": "large-v3",
}

# Every Whisper call (loading and transcribing, with either model) runs on this one thread:
# MLX ties GPU streams to the thread that created them, and it keeps the CPU backend tidy too.
WHISPER_THREAD = concurrent.futures.ThreadPoolExecutor(max_workers=1, thread_name_prefix="whisper")


def on_whisper_thread(fn, *args, **kwargs):
    return WHISPER_THREAD.submit(fn, *args, **kwargs).result()


def whisper_model_name(model: str) -> str:
    return model if USE_MLX else FASTER_NAMES.get(model, model)


def language_name(code: str) -> str:
    try:
        from mlx_whisper.tokenizer import LANGUAGES
    except ImportError:
        try:
            from faster_whisper.tokenizer import LANGUAGES  # type: ignore[attr-defined]
        except ImportError:
            LANGUAGES = {}
    return (LANGUAGES.get(code) or REPLY_LANGUAGES.get(code) or code).title()


def _faster_model(name: str):
    if name not in _WHISPER_CACHE:
        import ctranslate2
        from faster_whisper import WhisperModel

        gpu = ctranslate2.get_cuda_device_count() > 0
        log("hearing", f"loading {name} on the {'GPU' if gpu else 'CPU'}")
        _WHISPER_CACHE[name] = WhisperModel(name, device="cuda" if gpu else "cpu",
                                            compute_type="float16" if gpu else "int8")
    return _WHISPER_CACHE[name]


def whisper_transcribe(audio: np.ndarray, model: str, language: str | None,
                       initial_prompt: str | None) -> dict:
    """Transcribes 16 kHz float32 audio. Returns MLX Whisper's result shape on every platform:
    {"text", "language", "segments": [{"text", "avg_logprob", "no_speech_prob",
    "compression_ratio"}]}."""
    name = whisper_model_name(model)
    if USE_MLX:
        import mlx_whisper

        def run_mlx():
            _LANG_PROBS[0] = None
            result = mlx_whisper.transcribe(audio, path_or_hf_repo=name, language=language,
                                            initial_prompt=initial_prompt,
                                            condition_on_previous_text=False)
            if language is None and _LANG_PROBS[0]:
                result["language_probs"] = dict(_LANG_PROBS[0])
            return result

        return on_whisper_thread(run_mlx)

    def run():
        segments, info = _faster_model(name).transcribe(
            audio, language=language, initial_prompt=initial_prompt,
            condition_on_previous_text=False, beam_size=5)
        segs = [{"text": sg.text, "avg_logprob": sg.avg_logprob,
                 "no_speech_prob": sg.no_speech_prob, "compression_ratio": sg.compression_ratio}
                for sg in segments]
        return {"text": "".join(sg["text"] for sg in segs), "language": info.language,
                "segments": segs,
                "language_probs": dict(info.all_language_probs or []) if language is None
                else None}

    return on_whisper_thread(run)


def keep_whisper_models_loaded() -> None:
    """mlx-whisper keeps one model in memory; keep both (fast + better) instead.
    (faster-whisper models are cached in _WHISPER_CACHE already.)"""
    if not USE_MLX:
        return
    import importlib

    t = importlib.import_module("mlx_whisper.transcribe")

    def get_model(model_path, dtype):
        if (model_path, dtype) not in _WHISPER_CACHE:
            _WHISPER_CACHE[(model_path, dtype)] = keep_language_probs(
                t.load_model(model_path, dtype=dtype))
        return _WHISPER_CACHE[(model_path, dtype)]

    t.ModelHolder.get_model = staticmethod(get_model)


INDIC_SECOND = 0.3  # a regional language this close behind Hindi is worth a second reading

# Bengali words as Whisper writes them in Devanagari when it takes Bengali for Hindi, and
# words only Hindi uses. ("क्या" is left out: Bengali "কেমন" comes out as "क्या मुन".)
BENGALI_IN_DEVANAGARI = set(
    "आमि आमी तुमि तुमी आपनि आमार तोमार आमाके आमाके तोमाके आमरा ओरा भालो भालोबाशि खुब "
    "एकटा एक्टा आक्टा गल्पो गोल्पो बोलो बोलू बलो केमन केमुन केमोन कैमोन क्यमुन क्यामुन "
    "आछो आछे आछि नाछो कोथाय होबे हबे करबो कोरबो कोरो जाबो खाबो खेते खाबार दाओ नेई नेइ "
    "किछु केनो कखन कोखोन एखन एखोन आजके बाशी बासी शुनो शोनो आबहावा आबो मुन".split())
HINDI_ONLY = set("है हैं हूँ हूं मैं मुझे मेरा मेरी मेरे तुम्हारा आप नहीं कैसे कैसा कैसी करता "
                 "करती करते रहा रही रहे था थी थे सुनाओ बताओ चाहिए".split())


def sounds_bengali(text: str) -> bool:
    """Is this 'Hindi' transcript really Bengali, written in Devanagari?"""
    words = re.findall(r"[\u0900-\u097F]+", text)
    bn = sum(w in BENGALI_IN_DEVANAGARI for w in words)
    return bn >= 1 and bn > sum(w in HINDI_ONLY for w in words)
_LANG_PROBS: list = [None]  # the last detection's {language: probability} (MLX)


def keep_language_probs(model):
    """mlx-whisper detects the language and then throws the probabilities away; keep them,
    so a close second guess (Bengali behind Hindi, say) can be tried too, at no extra cost."""
    detect = model.detect_language

    def detect_and_keep(mel, *args, **kwargs):
        tokens, probs = detect(mel, *args, **kwargs)
        _LANG_PROBS[0] = probs if isinstance(probs, dict) else (probs[0] if probs else None)
        return tokens, probs

    model.detect_language = detect_and_keep
    return model


def preload_whisper(model_path: str) -> None:
    """Download a Whisper model in this thread (slow), then load it on the Whisper thread."""
    if not USE_MLX:
        on_whisper_thread(_faster_model, whisper_model_name(model_path))
        return
    import importlib

    import mlx.core as mx
    from huggingface_hub import snapshot_download

    snapshot_download(repo_id=model_path)
    t = importlib.import_module("mlx_whisper.transcribe")
    key = (model_path, mx.float16)

    def load():
        if key not in _WHISPER_CACHE:
            _WHISPER_CACHE[key] = keep_language_probs(t.load_model(model_path, dtype=mx.float16))

    on_whisper_thread(load)


# Stock sign-offs small models add to everything; dropped before speaking.
FILLER = re.compile(
    r"^(let me know (if|what|how|whenever)\b.*|is there anything else.*|anything else.*\?|"
    r"how (else )?can i (help|assist).*|feel free to (ask|reach out).*|"
    r"i'?m (always )?here (to help|for you|if you need).*|hope (this|that) helps.*|"
    r"(do you |would you )?(want|like) (to know|to hear|to learn|me to\b|"
    r"some (more )?(tips|ideas|info)|more (info|details|tips))\b.*\?)[.!?]*$",
    re.I)
MARKERS = re.compile(r"\s*\[(interrupted|(?:\w+ )?re-listened[^\]]*)\]", re.I)


# Which script a locked reply language must be written in (None = Latin letters only).
LOCK_SCRIPT = {"hi": "hi", "hinglish": "hi", "mr": "hi", "ta": "ta", "te": "te", "bn": "bn",
               "gu": "gu", "pa": "pa", "kn": "kn", "ml": "ml", "en": None, "es": None, "fr": None}


def breaks_language_lock(sentence: str, locked: str) -> bool:
    """True if a sentence is clearly not in the reply language you locked."""
    if locked == "auto" or not re.search(r"[^\W\d_]", sentence):
        return False
    scripts = {script_of(ch) for ch in sentence} - {None}
    target = LOCK_SCRIPT.get(locked)
    if target is None:            # English, Spanish, French: Latin letters only
        return bool(scripts - {"latin"})
    if locked == "hinglish":      # needs some Hindi, English words are fine
        return "hi" not in scripts
    return target not in scripts  # e.g. a Tamil lock needs Tamil script


def indian_script(text: str) -> str | None:
    """The Indian script a message is written in, or None. A couple of Devanagari names in
    an English sentence ("about दिल्ली and मुंबई") don't make it a Hindi message."""
    found = [script_of(ch) for ch in text]
    scripts = [s for s in found if s not in (None, "latin")]
    if not scripts or len(scripts) < 0.4 * (len(scripts) + found.count("latin")):
        return None
    return max(set(scripts), key=scripts.count)


def auto_lock(text: str) -> str:
    """In auto mode: if you wrote in an Indian script, the reply must use it too."""
    main = indian_script(text)
    if not main:
        return "auto"
    return "hinglish" if main == "hi" else main if main in LOCK_SCRIPT else "auto"


# You asked her to say it again: repeats are fine then.
ASKED_REPEAT = re.compile(
    r"\b(repeat|again|say (that|it) once more|what did you (just )?say|come again|pardon|"
    r"recap|summari[sz]e|summary|remind me|last time|earlier|before|"
    r"what (were|did) we (talk|talking|discuss|say)\w*|"
    r"phir se|fir se|dobara|dubara|फिर से|दोबारा)\b", re.I)


def sentence_key(sentence: str) -> tuple[set[str], str]:
    """What a sentence is compared by: its keywords, and its plain lowercase words."""
    return search.terms(sentence), " ".join(re.findall(r"\w+", sentence.lower()))


def said_before(sentence: str, earlier: list[tuple[set[str], str]]) -> bool:
    """Is this sentence a near-copy of one it already said? (Small models love to restate.)"""
    words, plain = sentence_key(sentence)
    if len(words) >= 5:
        return any(len(words & e) / len(words) >= 0.7 for e, _ in earlier)
    # Questions like "What's something you love about me?" are mostly common words, so
    # they have few keywords: catch those when they come back word for word.
    # Very short ones ("Sure.", "Got it.") are fine to say again.
    return len(plain.split()) >= 4 and any(plain == p for _, p in earlier)


# "Go on" after cutting her off: pick up where she stopped.
GO_ON = re.compile(
    r"\b(go on|carry on|continue|keep going|you were saying|as you were saying|finish (it|that|"
    r"what you were saying)|what were you saying|sorry,? go ahead|go ahead|haan bolo|aage bolo|"
    r"bolo bolo|aur batao|phir kya hua)\b", re.I)


def interruption_kind(missed: str, said: str) -> str:
    """'stop' (you cut it off to stop it), 'go_on', 'mix' (answer, then bring back what you
    missed) or '' (nothing was missed)."""
    words = re.findall(r"[\w']+", said.lower())
    if words and all(w in STOP_WORDS or w in BACKCHANNEL for w in words) and not GO_ON.search(said):
        return "stop"
    if not missed.strip():
        return ""
    return "go_on" if GO_ON.search(said) else "mix"


FOLLOW_UP = re.compile(r"\b(that|it|this|those|these|them|there|then|why|how come|wo|woh|ye|"
                       r"yeh|isme|usme|uska|iska)\b", re.I)


def follows_on(said: str, history: list[dict]) -> bool:
    """Is what you said after cutting it off about the same thing (worth picking the old
    thread back up), rather than a new topic?"""
    before = " ".join(m.get("content", "") + " " + m.get("missed", "")
                      for m in history[-2:])
    if search.terms(said) & search.terms(before):
        return True
    return len(said.split()) <= 8 and bool(FOLLOW_UP.search(said))


# The reply already picked up the old thread ("as I was saying ...").
BRIDGED = re.compile(r"as i was saying|what i was saying|i was (going|about) to|"
                     r"(back|coming back) to (what|my)|where i (was|left off)|"
                     r"जो मैं कह|मैं कह रह", re.I)


def interruption_note(missed: str, said: str) -> str:
    """What the model is told after you cut it off: like LiveKit and Pipecat, its history
    holds only what you heard; the part you missed comes back here, to mix into the reply."""
    missed = missed.strip()
    if len(missed) > 600:
        missed = missed[:600].rsplit(" ", 1)[0] + "…"
    kind = interruption_kind(missed, said)
    if kind == "stop":
        return ("(The user cut you off here to stop you. Acknowledge it in a few words; don't "
                "bring back the rest unless they ask.)")
    if not kind:
        return "(The user interrupted you here.)"
    if kind == "go_on":
        return (f"You were cut off before saying this part: \"{missed}\" They want you to carry "
                "on. Start with a short bridge like 'So, as I was saying,' and then continue with "
                "that part in fresh words, as full sentences. Don't repeat what they already "
                "heard.")
    return (f"You were cut off before saying this part: \"{missed}\" Your reply MUST have two "
            "parts. First, answer what they just said, properly. Then add one or two sentences "
            "that bring back the most useful point from the part they missed, in fresh words, "
            "starting with a bridge like 'Oh, and about what I was saying,' or 'Also, I was "
            "going to mention'. Skip the second part only if they clearly asked to change the "
            "subject. Never restart the old reply or repeat what they already heard.")


def recent_sentences(history: list[dict], replies: int = 4) -> list[tuple[set[str], str]]:
    """The sentences of its last few replies, ready for said_before."""
    said = [m["content"] for m in history if m["role"] == "assistant"][-replies:]
    return [sentence_key(x) for text in said for x in re.split(r"(?<=[.!?।])\s+|\n+", text) if x]


# Emojis can't be spoken, and small models add them anyway.
EMOJI = re.compile("[\U0001F000-\U0001FAFF\u2600-\u27BF\u2B00-\u2BFF\uFE0F\u200D]+")


def tidy_sentence(sentence: str) -> str:
    sentence = re.sub(r"^\s*(?:[-*•]|\d+[.)])\s+", "", sentence)  # a bullet isn't spoken
    sentence = expressive.canonical(MARKERS.sub("", sentence))
    sentence = re.sub(r"\*+|(?<!\w)_+|_+(?!\w)|`+", "", sentence)  # markdown emphasis, read aloud otherwise
    sentence = re.sub(r"[ \t]{2,}", " ", EMOJI.sub("", sentence)).replace(" !", "!").replace(" .", ".")
    return "" if FILLER.match(sentence.strip()) else sentence


# A sentence ends at . ! ? or । followed by a space. Not at the end of what has streamed in
# so far: "scored 99." may be "scored 99.99" once the next piece arrives. The last sentence
# is spoken when the reply finishes.
SENTENCE_END = re.compile(r"(.+?(?:(?<!^\d)(?<!\n\d)[.!?।](?=\s)|(?=\n)))(\s+)", re.S)


def for_display(raw: str) -> str:
    """A sentence as the chat shows it: light formatting (**bold**, '- ' bullets) kept,
    voice tags, made-up stage directions and emojis removed."""
    text = expressive.strip_tags(EMOJI.sub("", MARKERS.sub("", raw)))
    text = re.sub(r"^\s*(?:[*•]|\d+[.)])\s+", "- ", text)        # any bullet style -> '- '
    text = re.sub(r"^#+\s*", "", text)                             # no headings
    return text if re.search(r"\w", text) else ""


def join_display(shown: str, sentence: str, gap: str) -> str:
    """Add a sentence to the shown reply, keeping the model's line and paragraph breaks."""
    if not sentence:
        return shown
    return shown + sentence + ("\n\n" if gap.count("\n") >= 2 else "\n" if "\n" in gap else " ")


class Chats:
    """Your conversations, one JSON file each in profile/chats (they stay on this computer)."""

    DIR = PROFILE_DIR / "chats"

    def __init__(self):
        self.DIR.mkdir(parents=True, exist_ok=True)
        old = PROFILE_DIR / "conversation.json"  # the single remembered chat, from before
        if old.exists():
            try:
                saved = json.loads(old.read_text())
                chat_id = self.new(saved.get("time"))
                self.save(chat_id, saved.get("messages", []), saved.get("time"))
                self.set_current(chat_id)
                old.unlink()
                log("memory", f"moved your remembered conversation into chat {chat_id}")
            except Exception as e:
                log("memory", f"couldn't move the old conversation: {e}")

    def _path(self, chat_id: str) -> Path:
        return self.DIR / f"{re.sub(r'[^0-9A-Za-z_-]', '', chat_id)}.json"

    def new(self, when: float | None = None) -> str:
        """A fresh chat id. Nothing is written until you say something."""
        base = dt.datetime.fromtimestamp(when or time.time()).strftime("%Y%m%d-%H%M%S")
        chat_id, n = base, 1
        while self._path(chat_id).exists():
            n += 1
            chat_id = f"{base}-{n}"
        return chat_id

    def exists(self, chat_id: str) -> bool:
        return bool(chat_id) and self._path(chat_id).exists()

    def load(self, chat_id: str) -> dict:
        try:
            return json.loads(self._path(chat_id).read_text())
        except Exception:
            return {}

    def save(self, chat_id: str, history: list, when: float | None = None,
             role: dict | None = None) -> None:
        msgs = [{"role": m["role"], "content": m["content"]} for m in history
                if m.get("role") in ("user", "assistant") and m.get("content")]
        if not any(m["role"] == "user" for m in msgs):
            return  # an empty chat isn't worth keeping
        first = next(m["content"] for m in msgs if m["role"] == "user")
        title = re.sub(r"\s+", " ", first).strip()
        title = title if len(title) <= 48 else title[:47].rsplit(" ", 1)[0] + "…"
        old = self.load(chat_id)
        try:
            self._path(chat_id).write_text(json.dumps({
                "id": chat_id, "title": old.get("title") or title,
                "created": old.get("created") or when or time.time(),
                "updated": when or time.time(), "messages": msgs,
                **({"role": role} if role else {}),
            }, ensure_ascii=False, indent=1))
        except OSError as e:
            log("memory", f"couldn't save the chat: {e}")

    def list(self) -> list[dict]:
        items = []
        for path in self.DIR.glob("*.json"):
            try:
                c = json.loads(path.read_text())
            except Exception:
                continue
            items.append({"id": c.get("id", path.stem), "title": c.get("title", "Chat"),
                          "updated": c.get("updated", 0), "count": len(c.get("messages", []))})
        return sorted(items, key=lambda c: c["updated"], reverse=True)

    def delete(self, chat_id: str) -> None:
        if chat_id:
            self._path(chat_id).unlink(missing_ok=True)

    def delete_all(self) -> None:
        for path in self.DIR.glob("*.json"):
            path.unlink(missing_ok=True)

    def current(self) -> str:
        try:
            chat_id = (self.DIR / "current.txt").read_text().strip()
            if self.exists(chat_id):
                return chat_id
        except OSError:
            pass
        latest = self.list()
        return latest[0]["id"] if latest else self.new()

    def set_current(self, chat_id: str) -> None:
        try:
            (self.DIR / "current.txt").write_text(chat_id)
        except OSError:
            pass


class Brain:
    def __init__(self, hub: Hub, speaker: Speaker, llm: str, whisper: str, language: str | None,
                 voice: VoiceID, words: Words, better_whisper: str, settings: Settings):
        import ollama

        self.hub, self.speaker = hub, speaker
        self.voice, self.words = voice, words
        self.main_llm, self.whisper, self.language = llm, whisper, language
        self._installed: tuple[float, list[str]] = (0.0, [])  # Ollama models, cached
        self._model_in_use = llm
        self.client = ollama.Client()
        self.chats = Chats()
        self.chat_id = self.chats.current()
        self.history: list = []
        self.inbox: queue.Queue = queue.Queue()
        self.listener: Listener | None = None
        self.turn = 0
        self.heard_lang = "en"  # language Whisper heard last
        self.heard_quality: dict = {}  # Whisper's confidence for the last transcript
        self.lang_counts: dict[str, int] = {}  # languages you've clearly spoken
        self.note = ""          # which language to reply in this turn
        self.settings = settings
        self.hearing = Hearing(hub, better_whisper, settings)
        self.carry = ""         # your words from a turn cut short, joined to the next one
        self.carry_id = ""
        self.role: dict | None = None  # the character she's playing in this chat, if any
        # The reply being spoken, sentence by sentence: (words, shown text, gap after it).
        # An interruption splits it into what you heard and what you missed.
        self.reply_id = ""
        self.reply_parts: list[tuple[str, str, str]] = []
        self.history = self.chat_messages() if settings["remember_chat"] else []
        if settings["remember_chat"]:
            self.set_role(self.chats.load(self.chat_id).get("role"), announce=False)

    def warm_up(self) -> None:
        keep_whisper_models_loaded()
        self.transcribe(np.zeros(SAMPLE_RATE, dtype=np.float32))
        # Download + load the better model in the background, without blocking transcription.
        def load_better():
            try:
                preload_whisper(self.hearing.better)
                self.hearing.ready = True
                log("hearing", "accurate model ready for re-checks")
            except Exception as e:
                log("hearing", f"couldn't load {self.hearing.better}: {e}")
        threading.Thread(target=load_better, daemon=True).start()
        self.client.chat(model=(m := self.llm), messages=[{"role": "user", "content": "hi"}],
                         think=think_arg(m, False), options={"num_predict": 1})

    @property
    def llm(self) -> str:
        """The model for the language you're using now: the main one, or a stronger installed
        one for Bengali, Tamil, Telugu and the like (see REGIONAL_LANGS)."""
        model = self.main_llm
        if self.settings["regional_model"] and self.reply_lang() in REGIONAL_LANGS:
            model = self.regional_llm() or model
        if model != self._model_in_use:
            self._model_in_use = model
            log("model", f"using {model} for {REPLY_LANGUAGES.get(self.reply_lang(), self.reply_lang())}")
        return model

    def reply_lang(self) -> str:
        """The language replies are in: the one you locked, else the one you're speaking."""
        locked = self.settings["reply_language"]
        if locked != "auto":
            return locked
        last = next((m["content"] for m in reversed(self.history) if m["role"] == "user"), "")
        if main := indian_script(last):
            return main
        # No Indian script in it (typed English after a Bengali turn, say): not regional.
        return "en" if self.heard_lang in REGIONAL_LANGS else self.heard_lang

    def regional_llm(self) -> str | None:
        """The first installed model from REGIONAL_MODELS (checked at most every 5 minutes)."""
        checked, names = self._installed
        if time.time() - checked > 300:
            try:
                names = [m.model for m in self.client.list().models]
            except Exception:
                pass
            self._installed = (time.time(), names)
        return next((m for m in REGIONAL_MODELS if m in names), None)

    def update_settings(self, changes: dict) -> None:
        applied = self.settings.update(changes)
        if applied.get("reply_language") in REGIONAL_LANGS or "regional_model" in applied:
            def warm():  # load the stronger model now, not when you next speak
                model = self.llm
                try:
                    self.client.chat(model=model, messages=[{"role": "user", "content": "hi"}],
                                     think=think_arg(model, False), options={"num_predict": 1})
                except Exception as e:
                    log("model", f"couldn't load {model}: {e}")
            threading.Thread(target=warm, daemon=True).start()
        if applied.get("expressive_voice"):
            self.speaker.start_expressive()
        if applied:
            log("settings", ", ".join(f"{k}={v}" for k, v in applied.items()))
        self.profile_event()

    def chat_messages(self) -> list:
        """The current chat's messages, ready for the model."""
        chat = self.chats.load(self.chat_id)
        msgs = [m for m in chat.get("messages", []) if m["role"] in ("user", "assistant")]
        if msgs and time.time() - chat.get("updated", time.time()) > 3600:
            when = dt.datetime.fromtimestamp(chat["updated"]).strftime("%A %d %B, %I:%M %p")
            log("memory", f"continuing a chat from {when} ({len(msgs)} messages)")
            return [{"role": "system", "content": f"(This chat continues from {when}. The user "
                     "may refer back to it; you don't need to mention it otherwise.)"}] + msgs
        return msgs

    def save_chat(self) -> None:
        if self.settings["remember_chat"]:
            self.chats.save(self.chat_id, self.history, role=self.role)

    def set_role(self, role: dict | None, announce: bool = True) -> None:
        """Start, switch or stop playing a character: its voice, and the badge in the window."""
        if role and role.get("voice") not in ROLE_VOICES:
            role = {**role, "voice": self.settings["voice"]}
        self.role = role or None
        self.speaker.voice_override = role["voice"] if role else None
        if announce or role:
            log("role", f"playing {role['name']} ({role['character']}, {role['voice']})"
                if role else "back to being herself")
        self.hub.event("role", role=self.role)

    def chats_event(self) -> None:
        self.hub.event("chats", current=self.chat_id, items=self.chats.list())

    def save_meeting(self, heading: str, notes: str, title: str, lines: list) -> None:
        """A meeting's notes become a chat you can open and ask about; the notes and the full
        transcript are also saved as a Markdown file in profile/meetings."""
        chat_id = self.chats.new()
        folder = PROFILE_DIR / "meetings"
        folder.mkdir(parents=True, exist_ok=True)
        transcript = "\n".join(f"[{int(l.at // 60):02d}:{int(l.at % 60):02d}] {l.who}: {l.text}"
                               for l in lines)
        path = folder / f"{chat_id}.md"
        path.write_text(f"# {heading}\n\n{notes}\n\n## Transcript\n\n{transcript}\n")
        self.chats.save(chat_id, [
            {"role": "user", "content": heading},
            {"role": "assistant", "content": f"{notes}\n\n(The full transcript is in "
                                             f"profile/meetings/{path.name}.)"},
        ])
        log("meeting", f"notes saved as a chat and in {path}")
        self.chats_event()

    def show_chat(self) -> None:
        """Clear the window's conversation and show this chat's messages."""
        self.hub.event("clear")
        for i, m in enumerate(self.history):
            if m["role"] in ("user", "assistant") and m.get("content"):
                self.hub.event(m["role"], id=f"p{i}", text=m["content"])
        self.chats_event()
        self.hub.event("state", state="idle")

    def chat_command(self, action: str, data: dict) -> None:
        """New, open or delete a chat. Runs on the brain thread, between turns."""
        self.save_chat()
        chat_id = str(data.get("id", ""))
        if action == "new_chat":
            self.chat_id = self.chats.new()
        elif action == "open_chat" and self.chats.exists(chat_id):
            self.chat_id = chat_id
        elif action == "delete_chat":
            self.chats.delete(chat_id)
            if chat_id != self.chat_id:
                return self.chats_event()
            self.chat_id = self.chats.new()
        elif action == "delete_all_chats":
            self.chats.delete_all()
            self.chat_id = self.chats.new()
        else:
            return
        self.chats.set_current(self.chat_id)
        self.history = self.chat_messages()
        self.set_role(self.chats.load(self.chat_id).get("role"), announce=False)
        self.hearing.recent.clear()   # don't treat the first thing you say as a repeat
        self.carry = ""
        log("memory", f"{action.replace('_', ' ')}: {self.chat_id}")
        self.show_chat()

    def hearing_context(self) -> str:
        """The tail of the conversation, as a hint for Whisper: after talking about GitHub
        repos it hears 'repo', not 'depot'. (Whisper only uses the end of its prompt.)"""
        recent = [m["content"] for m in self.history if m["role"] in ("user", "assistant")][-2:]
        words = " ".join(recent).split()
        return " ".join(words[-40:])

    def standalone(self, text: str) -> str:
        """Rewrite a follow-up as a complete question using the conversation, the way
        Perplexica does before searching: 'which is trending today?' -> 'Which GitHub
        repositories are trending today?'. Also fixes misheard words from context."""
        recent = [m for m in self.history[:-1] if m["role"] in ("user", "assistant")][-6:]
        if not recent:
            return text
        convo = "\n".join(f"{m['role']}: {m['content'][:300]}" for m in recent)
        try:
            r = self.client.chat(model=(m := self.llm), think=think_arg(m, False), options={"temperature": 0,
                                 "num_predict": 60}, messages=[
                {"role": "system", "content": rewrite_prompt()},
                {"role": "user", "content": f"Conversation:\n{convo}\n\nLatest message: {text}"}])
            out = r.message.content.strip().strip('"').split("\n")[0]
            return out if 3 < len(out) < 300 else text
        except Exception as e:
            log("lookup", f"couldn't rewrite the question: {e}")
            return text

    def cleanup(self, text: str) -> str:
        """Ask the model to fix what Whisper got wrong, using the conversation for context:
        sound-alike words, fillers, punctuation. Keeps the raw text if the result looks off."""
        if not self.settings["ai_cleanup"] or len(text.split()) < 2:
            return text
        recent = [m for m in self.history if m["role"] in ("user", "assistant")][-4:]
        convo = "\n".join(f"{m['role']}: {m['content'][:300]}" for m in recent) or "(none yet)"
        started = time.monotonic()
        try:
            r = self.client.chat(model=(m := self.llm), think=think_arg(m, False), keep_alive="30m", options={
                "temperature": 0, "num_predict": len(text.split()) * 3 + 20}, messages=[
                {"role": "system", "content": cleanup_prompt()},
                {"role": "user", "content": f"Conversation so far:\n{convo}\n\n"
                                            f"Transcript to correct: {text}"}])
            out = r.message.content.strip().strip('"').split("\n")[0].strip()
            out = strip_fillers(out) or out
        except Exception as e:
            log("hearing", f"couldn't clean up the transcript: {e}")
            return text
        if not plausible_cleanup(text, out):
            log("hearing", f"kept {text!r}; the cleanup {out!r} looked like a different message")
            return text
        if out != text:
            log("hearing", f"cleaned up {text!r} -> {out!r} ({time.monotonic() - started:.1f}s)")
        return out

    def profile_event(self) -> None:
        self.hub.event("profile", voice=self.voice.enrolled, words=self.words.items,
                       enrolling=self.voice.enrolling is not None,
                       upgraded=sorted(self.hearing.upgraded),
                       corrections=self.hearing.count, settings=self.settings.values,
                       reply_languages=REPLY_LANGUAGES)

    @staticmethod
    def quality(result: dict) -> dict:
        """Whisper's confidence for a transcript, averaged over its segments by length."""
        segs = [s for s in result.get("segments", []) if s.get("text", "").strip()]
        if not segs:
            return {}
        weights = [max(len(s["text"]), 1) for s in segs]
        avg = lambda key: sum(s.get(key, 0) * w for s, w in zip(segs, weights)) / sum(weights)
        return {"logprob": avg("avg_logprob"), "no_speech": avg("no_speech_prob"),
                "ratio": max(s.get("compression_ratio", 1) for s in segs)}

    def indic_alternatives(self, probs: dict | None = None) -> list[str]:
        """Indian languages other than Hindi worth trying: the locked reply language, any
        you've spoken clearly at least twice, and a close second in Whisper's own guess
        (so the first Bengali sentence you ever say isn't taken for Hindi)."""
        locked = self.settings["reply_language"]
        alts = [locked] if locked in REGIONAL_LANGS else []
        alts += [l for l, n in sorted(self.lang_counts.items(), key=lambda x: -x[1])
                 if n >= 2 and l in REGIONAL_LANGS and l not in alts]
        if probs:
            top = max(probs.get("hi", 0), probs.get("ur", 0))
            alts += [l for l, p in sorted(probs.items(), key=lambda x: -x[1])
                     if l in REGIONAL_LANGS and l not in alts and p >= INDIC_SECOND * top][:1]
        return alts[:2]

    def known_languages(self) -> set[str]:
        """Languages you actually speak: English and Hindi, plus any you use with confidence."""
        locked = self.settings["reply_language"]
        extra = {locked} if locked not in ("auto", "hinglish") else set()
        return {"en", "hi"} | extra | {l for l, n in self.lang_counts.items() if n >= 2}

    def transcribe(self, audio: np.ndarray, prompt: str | None = None, model: str | None = None,
                   language: str | None = None) -> str:
        heard = self.hear(audio, prompt, model, language)
        self.heard_lang, self.heard_quality = heard["lang"], heard["quality"]
        return heard["text"]

    def hear(self, audio: np.ndarray, prompt: str | None = None, model: str | None = None,
             language: str | None = None) -> dict:
        """Transcribe without changing the brain's state, so the listener can also run it
        early, in the background, while you pause. Returns {"text", "lang", "quality"}."""
        glossary = self.words.whisper_prompt()
        full_prompt = " ".join(p for p in (self.hearing_context(), prompt, glossary) if p) or None

        def run(lang):
            return whisper_transcribe(audio, model or self.whisper, lang, full_prompt)

        if model is not None:  # a specific model, e.g. the better one for re-checking
            result = run(language or self.language)
            lang = result.get("language") or language or "en"
            if lang == "ur":  # same Hindi-as-Urdu rule as below: Devanagari, not Urdu script
                result, lang = run("hi"), "hi"
            return {"text": result["text"].strip(), "lang": lang, "quality": self.quality(result)}

        result = run(self.language)
        lang = result.get("language") or self.language or "en"
        probs = result.get("language_probs")
        if lang == "ur":
            # Spoken Hindi/Hinglish often gets detected as Urdu: same speech, other script.
            result, lang = run("hi"), "hi"
        quality = self.quality(result)
        if lang == "hi" and self.language is None:
            # Whisper often takes Bengali, Punjabi, Gujarati or Marathi for Hindi, and its
            # confidence can't tell them apart (the right reading often scores a bit lower).
            # Bengali gives itself away in the words: Whisper writes "आमी भालो आछि" in
            # Devanagari. Then, or if you use the language, a close score is enough.
            bengali = sounds_bengali(result["text"])
            alts = (["bn"] if bengali else []) + self.indic_alternatives(probs)
            for alt in dict.fromkeys(alts):
                close = (alt == "bn" and bengali) or alt in self.indic_alternatives()
                other = run(alt)
                oq = self.quality(other)
                if oq.get("logprob", -9) > quality.get("logprob", -9) + (-0.15 if close else 0.05):
                    result, lang, quality = other, alt, oq
                    break
        if (lang in self.hearing.upgraded and model is None and self.hearing.ready
                and self.settings["auto_upgrade"]):
            # The assistant kept mishearing you in this language, so it uses the better model for it.
            return self.hear(audio, prompt=prompt, model=self.hearing.better, language=lang)
        return {"text": result["text"].strip(), "lang": lang, "quality": quality}

    def screen(self, text: str, audio: np.ndarray, voiced_secs: float) -> tuple[str, str]:
        """Check a fresh transcript for yawns, noise and made-up words.
        Returns (text, why); why is '' when it's real speech."""
        said = re.sub(r"[^\w\s]", "", text.lower()).split()
        glossary = {w for item in [assistant_name(), *self.words.items]
                    for w in re.sub(r"[^\w\s]", "", item.lower()).split()}
        rest = said[1:] if said[:1] == ["glossary"] else said
        if said and set(rest) <= glossary and (rest is not said or len(said) >= 3):
            return text, "copied from the word list hint"  # Whisper reading back its prompt
        if not self.settings["ignore_noise"]:
            return text, ""
        q, lang = self.heard_quality, self.heard_lang
        known = self.known_languages()
        why = heard_noise(text, q, lang, known, voiced_secs)
        said = re.sub(r"[^\w\s]", "", text.lower()).split()
        hint = " ".join(re.sub(r"[^\w\s]", "", self.hearing_context().lower()).split())
        if not why and len(said) >= 4 and " ".join(said) in hint:
            why = "copied from the conversation hint"  # Whisper echoing its prompt on noise
        if why.startswith("repeating itself") and voiced_secs >= 1.0 and self.hearing.ready:
            # Real speech decoded as a loop ("50.7.4.2.1.1.1…"), most often in Bengali:
            # one more try with the accurate model before throwing your words away.
            retry = self.transcribe(audio, model=self.hearing.better, language=lang)
            rq = self.heard_quality
            if not heard_noise(retry, rq, self.heard_lang, known, voiced_secs):
                log("hearing", f"{text[:40]!r} was a decoding loop; heard {retry!r}")
                text, why, q, lang = retry, "", rq, self.heard_lang
            else:
                self.heard_lang = lang
        if why.startswith("unexpected language"):
            # Short words get misdetected ("Stop." as Arabic): retry in your usual
            # language and keep it only if Whisper is sure this time.
            usual = max(known, key=lambda l: (self.lang_counts.get(l, 0), l == "en"))
            retry = self.transcribe(audio, language=usual, model=self.whisper)
            rq = self.heard_quality
            # One or two words always score lower: give them a fairer bar.
            bar = -1.0 if len(retry.split()) <= 2 else -0.6
            if (retry.lower().strip(" .!?,") not in HALLUCINATIONS
                    and rq.get("logprob", -9) > bar
                    and not heard_noise(retry, rq, usual, known, voiced_secs)):
                log("hearing", f"{text!r} was {usual!r}: {retry!r}")
                same = norm_words(retry) == norm_words(text)  # same words: keep its language
                text, why, q = retry, "", rq
                lang = lang if same else usual
                self.heard_lang = lang
        if not why and q.get("logprob", -1) > -0.4:  # clearly heard: you speak this language
            self.lang_counts[lang] = self.lang_counts.get(lang, 0) + 1
        return text, why

    def run(self) -> None:
        while True:
            kind, payload, info = self.inbox.get()
            if kind == "chat":
                self.chat_command(payload, info)
                continue
            if kind == "stop_role":
                self.set_role(None)
                self.save_chat()
                continue
            if kind == "audio" and self.voice.enrolling is not None:
                self.enroll_clip(info)
                continue
            if kind == "audio":
                ok, sim = self.voice.check(info["vaudio"], info["voiced"])
                if not ok:
                    log("voice", f"not your voice (match {sim:.2f}), ignoring")
                    self.listener.learn_room(info)
                    self.hub.event("ignored", similarity=round(sim, 2))
                    self.hub.event("state", state="idle")
                    continue
                far = self.listener.distant(info)
                if far:
                    log("hearing", f"ignored a distant voice: {far}")
                    self.hub.event("ignored", reason="it sounded far away or too quiet")
                    self.hub.event("state", state="idle")
                    continue
                if "loud" in info:
                    log("level", f"voice {info['loud']:.0f} dB, room {info['room']:.0f} dB"
                        + (f", you usually {self.listener.you_db:.0f} dB"
                           if self.listener.you_db is not None else ""))
                self.hub.event("state", state="transcribing")
                heard = None
                if info.get("heard") is not None:  # transcribed early, while you paused
                    try:
                        heard = info["heard"].result(timeout=60)
                    except Exception as e:
                        log("hearing", f"early transcript failed ({e}); transcribing again")
                if heard is not None:
                    self.heard_lang, self.heard_quality = heard["lang"], heard["quality"]
                    text = heard["text"]
                else:
                    text = self.transcribe(payload)
                if text.lower().strip(" .!?,") in HALLUCINATIONS:
                    self.hub.event("state", state="idle")
                    continue
                text, why = self.screen(text, payload, info["voiced"])
                if why:
                    log("hearing", f"ignored {text!r}: {why}")
                    self.hub.event("ignored", reason="I couldn't make out the words")
                    self.hub.event("state", state="idle")
                    continue
                self.listener.learn_level(info)
                text = self.cleanup(text)
            elif kind == "heard":  # you talked over the assistant: still a raw transcript
                text = self.cleanup(payload)
            else:
                text = payload
                typed = auto_lock(text)  # typing Bengali, Tamil…: you use that language
                if typed in REGIONAL_LANGS:
                    self.lang_counts[typed] = self.lang_counts.get(typed, 0) + 1
            audio = payload if kind == "audio" else info.get("audio")
            shown = text
            if audio is not None:
                text, shown = self.hearing.check_correction(text, audio, self.heard_lang, self)
            locked = self.settings["reply_language"]
            if locked != "auto":
                self.speaker.latin_lang = LATIN_LANGS.get(locked, "en-us")
            elif kind != "text":
                self.speaker.latin_lang = LATIN_LANGS.get(self.heard_lang, "en-us")
            if self.carry:
                text = f"{self.carry} {text}"
                self.hub.event("retract", id=self.carry_id)
                self.carry = ""
            print(f"\033[1;36mYou:\033[0m {text}", flush=True)
            self.turn += 1
            self.code_runs = 0
            self.hub.event("user", text=shown, id=f"u{self.turn}")
            msg = {"role": "user", "content": text}
            self.history.append(msg)
            if audio is not None:
                self.hearing.remember(f"u{self.turn}", audio, shown, self.heard_lang, msg)
            if locked == "auto":
                self.note = language_note(text, None if kind == "text" else self.heard_lang)
            else:
                self.note = locked_language_note(locked)
            if not self.settings["indian_pronunciation"]:
                self.note = self.note.replace("; write only Indian names (people, places, foods) "
                                              "in Devanagari", "")
            self.listener.interrupted.clear()
            self.speaker.busy = True
            try:
                self.respond()
            except Exception as e:
                log("error", str(e))
                self.hub.event("error", message=str(e))
            finally:
                self.speaker.busy = False
            self.save_chat()
            self.chats_event()
            threading.Thread(target=self._mark_idle, args=(self.turn,), daemon=True).start()

    def pause_for_barge_in(self) -> None:
        """You started talking over the assistant: pause it until we know what you said."""
        self.speaker.pause()
        self.hub.event("state", state="listening")

    def enroll_clip(self, info: dict) -> None:
        count, done, problem = self.voice.add_enroll_clip(info["vaudio"], info["voiced"])
        self.hub.event("enroll", step=count, total=VoiceID.ENROLL_CLIPS, done=done, problem=problem)
        self.hub.event("state", state="idle")
        if done:
            log("voice", "learned your voice")
            self.profile_event()
            self.speaker.say("Got it. I'll know your voice from now on.")

    def judge_barge_in(self, audio: np.ndarray, info: dict) -> None:
        voiced_secs = info["voiced"]
        ok, sim = self.voice.check(info["vaudio"], voiced_secs)
        if not ok:
            log("voice", f"someone else talked over the assistant (match {sim:.2f}), resuming")
            self.listener.learn_room(info)
            self.speaker.resume()
            self.hub.event("ignored", similarity=round(sim, 2))
            self.hub.event("state", state="speaking" if self.speaker.speaking else "idle")
            return
        far = self.listener.distant(info)
        if "loud" in info:
            log("level", f"talk-over voice {info['loud']:.0f} dB"
                + (f", you usually {self.listener.you_db:.0f} dB"
                   if self.listener.you_db is not None else ""))
        if far:
            log("hearing", f"ignored a distant voice while the assistant talked: {far}, resuming")
            self.speaker.resume()
            self.hub.event("state", state="speaking" if self.speaker.speaking else "idle")
            return
        text = self.transcribe(audio, prompt=FILLER_PROMPT) if voiced_secs > 0.2 else ""
        why = ""
        if text:
            # Echo of the assistant's own voice plus room noise makes Whisper invent words here too.
            text, why = self.screen(text, audio, voiced_secs)
        if why:
            log("hearing", f"ignored {text!r} while the assistant talked: {why}, resuming")
            self.speaker.resume()
            self.hub.event("state", state="speaking" if self.speaker.speaking else "idle")
        elif is_real_interruption(text, voiced_secs):
            self.listener.learn_level(info)
            log("you", f"interrupted: {text}")
            self.stop()
            self.inbox.put(("heard", text, {**info, "audio": audio, "lang": self.heard_lang}))
        else:
            log("you", f"ignored {text!r}, resuming")
            self.speaker.resume()
            self.hub.event("state", state="speaking" if self.speaker.speaking else "idle")

    def stop(self) -> None:
        """Stop the assistant mid-reply (you talked over it, typed, or pressed stop)."""
        was_speaking = self.speaker.speaking
        self.listener.interrupted.set()
        self.speaker.interrupt()
        # If the reply was already fully written, mark it as cut off.
        log("interrupt", f"stop: speaking={was_speaking} busy={self.speaker.busy}")
        if was_speaking and not self.speaker.busy and self.history \
                and self.history[-1]["role"] == "assistant" \
                and not self.history[-1].get("interrupted"):
            last = self.history[-1]
            last["interrupted"] = True
            heard, missed = self.split_heard()
            log("interrupt", f"cut off after it finished writing: heard {len(heard)} chars, "
                f"missed {len(missed)}")
            if heard and missed:  # cut it back to what you heard
                last["content"], last["missed"] = heard, missed
                self.hub.event("assistant", id=self.reply_id, text=heard, interrupted=True)
            else:
                self.hub.event("interrupted", id=f"a{self.turn}")

    def split_heard(self, extra: str = "") -> tuple[str, str]:
        """Split the reply at the interruption: (what you heard, as shown; what you missed,
        as plain words). extra = text written but not yet sent to the voice."""
        heard_text, missed = "", []
        for i, (words, shown, gap) in enumerate(self.reply_parts):
            share = self.speaker.heard.get((self.reply_id, i), 0.0)
            if missed or share < 0.15:          # not reached, or barely started
                missed.append(words)
            elif share >= 0.85:                 # heard (near enough) all of it
                heard_text = join_display(heard_text, shown, gap)
            else:                               # cut off mid-sentence
                tokens = shown.split()
                keep = max(1, round(len(tokens) * share))
                heard_text = join_display(heard_text, " ".join(tokens[:keep]) + "…", " ")
                missed.append(words)  # the whole sentence: half of one can't be picked up later
        if extra.strip():
            missed.append(extra)
        return heard_text.strip(), " ".join(w for w in missed if w.strip()).strip()

    def _mark_idle(self, turn: int) -> None:
        while self.speaker.speaking and turn == self.turn:
            time.sleep(0.1)
        if turn == self.turn and self.inbox.empty() and not self.listener.capturing:
            self.hub.event("state", state="idle")

    def run_code_call(self, args: dict, messages: list, spoken: str):
        """Run the model's maths program, show it in the chat, and hand back the output."""
        code = str(args.get("code", "")).strip()
        self.code_runs = getattr(self, "code_runs", 0) + 1
        if not spoken.strip() and self.code_runs == 1 and self.settings["search_filler"]:
            self.speaker.say("Let me work that out.")
        self.hub.event("state", state="calculating")
        ok, output = mathcode.run(code)
        log("code", f"{'ok' if ok else 'failed'}: {code!r} -> {output!r}")
        self.hub.event("code", id=f"c{self.turn}-{self.code_runs}", code=code,
                       output=output, ok=ok)
        content = (f"Output:\n{output}\nNow tell the user the answer in words." if ok else
                   f"The code failed: {output}\nFix it and call run_python again, or answer "
                   "without it if you can't.")
        messages.append({"role": "tool", "content": content, "tool_name": "run_python"})

    def lookup(self, kind: str, query: str) -> str:
        """Fetch live data before the model answers; returns a note for the model."""
        if kind == "weather" and not query:
            return ("The user asked about the weather but you don't know their city. Ask which "
                    "city; don't guess the weather.")
        self.hub.event("state", state="searching", query=query)
        if self.settings["search_filler"]:
            self.speaker.say("Let me check." if kind == "weather" else "Let me look that up.")
        if kind == "trending":
            log("search", "GitHub trending first")
            self.hub.event("state", state="searching", query="GitHub trending")
            results = search.github_trending()
            if results:
                self.hub.event("search", id=f"s{self.turn}", query="GitHub trending today",
                               results=[{"title": r["title"], "href": r["href"], "body": r["body"]}
                                        for r in results])
                return ("Live list of today's trending GitHub repositories, from "
                        "github.com/trending (answer from this; name the repos as owner/name "
                        "and say what they do):\n\n" + format_results(results))
            return "Couldn't load GitHub Trending right now. Say so; don't guess repo names."
        if kind == "weather":
            log("search", f"weather first: {query}")
            found = search.weather(query)
            if found:
                self.hub.event("search", id=f"s{self.turn}", query=query, results=[
                    {"title": f"Weather in {found['place']}", "href": found["href"],
                     "body": found["text"].split("\n", 1)[1]}])
                return ("Live weather for the user's question (answer from this; it's current):\n"
                        + found["text"])
            return (f"Couldn't find a place called '{query}' for the weather. Ask which city "
                    "they mean; don't guess.")
        log("search", f"looking up first: {query}")
        results = search.web_search(query, read=self.settings["read_pages"])
        self.hub.event("search", id=f"s{self.turn}", query=query, results=[
            {"title": r["title"], "href": r["href"], "body": r["body"], "date": r.get("date", "")}
            for r in results])
        return ("You already searched the web for the user's question. Use these results; "
                "search again only if they don't cover it.\n\n" + format_results(results))

    def system_message(self) -> str:
        sys_msg = system_prompt(self.settings)
        if self.words.items:
            sys_msg += ("\nNames and words the user uses (spell them exactly like this): "
                        + ", ".join(self.words.items) + ".")
        if self.role and self.settings["role_play"]:
            sys_msg += "\n" + ROLE_PLAY.format(character=self.role["character"],
                                               char_name=self.role["name"],
                                               name=assistant_name())
        return sys_msg

    def bring_back(self, said_now: str, missed: str) -> tuple[str, str]:
        """After answering, pick the old thread back up: up to two of the sentences you never
        heard that the new answer didn't already cover, said as they were written (they're
        its own words, so nothing gets made up). Returns (spoken, shown)."""
        covered = search.terms(said_now)
        picked: list[str] = []
        for sentence in re.split(r"(?<=[.!?।])\s+", missed):
            terms = search.terms(sentence)
            if len(sentence.split()) < 5 or not terms:
                continue
            if len(terms & covered) / len(terms) >= 0.5:
                continue  # the new answer already said this
            picked.append(sentence.strip())
            if len(picked) == 2 or sum(len(p.split()) for p in picked) > 40:
                break
        if not picked:
            return "", ""
        first = picked[0]
        if not re.match(r"(I|I'm|I've|DNS|[A-Z]{2,})\b", first):
            first = first[0].lower() + first[1:]
        picked[0] = "Oh, and about what I was saying, " + first
        spoken_parts = []
        for sentence in picked:
            self.speaker.say(sentence, tag=(self.reply_id, len(self.reply_parts)))
            self.reply_parts.append((sentence, sentence, " "))
            spoken_parts.append(sentence)
        log("interrupt", f"picked the old thread back up: {' '.join(spoken_parts)[:80]!r}")
        text = " ".join(spoken_parts)
        return text, text

    def roleplay_call(self, call, messages: list) -> None:
        """Start or stop a character, then let the model reply as the new one."""
        name = call.function.name
        if not self.settings["role_play"]:
            messages.append({"role": "tool", "tool_name": name,
                             "content": "Role-play is switched off in settings."})
            return
        if name == "start_roleplay":
            args = call.function.arguments or {}
            character = " ".join(str(args.get("character", "")).split())[:200]
            char_name = " ".join(str(args.get("name", "")).split())[:30] or "Kiki"
            self.set_role({"character": character or "a character", "name": char_name,
                           "voice": str(args.get("voice", ""))})
            content = (f"Role-play started: you are now {char_name}. Reply in character right "
                       f"away: greet the user as {char_name}, briefly and with personality.")
        else:
            self.set_role(None)
            content = (f"Role-play stopped. You are {assistant_name()} again: say so in one short, "
                       "warm sentence in your own voice.")
        messages[0] = {"role": "system", "content": self.system_message()}
        messages.append({"role": "tool", "tool_name": name, "content": content})

    def respond(self) -> None:
        interrupted = self.listener.interrupted
        last = next((m["content"] for m in reversed(self.history) if m["role"] == "user"), "")
        if self.role and ROLE_STOP.search(last):
            self.set_role(None)
            self.save_chat()
        messages = [{"role": "system", "content": self.system_message()}]
        recent = self.history[-20:]  # the model sees the last 10 exchanges
        for i, m in enumerate(recent):
            messages.append({"role": m["role"], "content": m["content"]})
            if m.get("interrupted"):  # a separate note: nothing in her own words to copy
                messages.append({"role": "system", "content": "(The user interrupted you here.)"})
        cut_off = (len(recent) >= 2 and recent[-1]["role"] == "user"
                   and recent[-2].get("interrupted"))
        messages.append({"role": "system", "content": self.note})
        if self.role and self.settings["role_play"] and (spice := role_spice()):
            messages.append({"role": "system", "content": spice})
        if cut_off:  # last, right before it writes: small models follow the latest note best
            messages.append({"role": "system", "content": interruption_note(
                recent[-2].get("missed", ""), recent[-1]["content"])})
        locked = self.settings["reply_language"]
        last_user = next((m["content"] for m in reversed(self.history) if m["role"] == "user"), "")
        if locked == "auto":
            locked = auto_lock(last_user)
        retried = gave_up = False
        reply_id = f"a{self.turn}"
        self.reply_id, self.reply_parts = reply_id, []
        reply_gen = self.speaker.gen
        spoken = ""
        shown = ""  # the same reply as the chat shows it: paragraphs, bullets, bold
        # What she said lately, so she doesn't say it again (unless you asked her to).
        earlier = [] if ASKED_REPEAT.search(last_user) else recent_sentences(self.history[:-1])
        skipped: list[str] = []
        asked_again = False

        def repeat(sentence: str) -> bool:
            if said_before(sentence, earlier):
                skipped.append(sentence)
                log("reply", f"skipped a repeat: {sentence[:80]!r}")
                return True
            earlier.append(sentence_key(sentence))  # also no repeats within this reply
            return False

        self.hub.event("state", state="thinking")
        question = last_user
        if may_need_lookup(last_user) and not interrupted.is_set():
            question = self.standalone(last_user)
            if question != last_user:
                log("lookup", f"understood as: {question!r}")
                messages.append({"role": "system", "content":
                                 f"(In context, the user means: {question})"})
        if (need := lookup_first(question, self.settings)) and not interrupted.is_set():
            messages.append({"role": "system", "content": self.lookup(*need)})
        if not self.settings["learn_words"] and REMEMBER_ASK.search(last_user):
            # The model happily says "I'll remember it" even with no way to: tell it plainly.
            messages.append({"role": "system", "content": "Word learning is switched off, so "
                             "you can't save this. Say so in one short sentence, and that "
                             "\"Learn words by voice\" in Settings turns it back on. Don't "
                             "say you'll remember it."})
        think = needs_thinking(question, self.settings)
        if think:
            log("think", "reasoning before answering")
            messages.append({"role": "system", "content": THINK_ANSWER_NOTE + (
                " If the answer needs any calculation, call run_python for the exact numbers "
                "first; don't do the arithmetic in your head." if self.settings["math_code"]
                else "")})
        thought_id = f"t{self.turn}"
        thoughts = ""
        said_thinking = False
        for _round in range(5):  # a couple of searches, a retry after a repeat, a cut-off think
            buffer, full, tool_calls = "", "", []
            retry_lock = cut_thinking = looping = False
            dropped = 0  # repeats dropped in a row: the model may be stuck in a loop
            tools = [t for t in TOOLS if self.settings[TOOL_SETTING[t["function"]["name"]]]]
            playing = self.role and self.settings["role_play"]
            model = self.llm
            stream = self.client.chat(model=model, messages=messages, tools=tools or None,
                                      stream=True, think=think_arg(model, think),  # a character: livelier, less predictable
                                      options={
                # A cap and a wider repeat window: qwen3 sometimes loops ("The man says…
                # The bartender says…") and never stops, which looked like a hang.
                "num_predict": 3000 if think else 700, "repeat_last_n": 256,
                **({"temperature": 0.95, "top_p": 0.95} if playing else {})})
            started = time.time()
            for chunk in stream:
                if interrupted.is_set() or retry_lock or looping:
                    break
                msg = chunk.message
                if getattr(msg, "thinking", None) and not think:
                    continue  # gpt-oss always reasons a little: keep that quiet when not asked
                if getattr(msg, "thinking", None):
                    if not said_thinking and not spoken.strip() and self.settings["search_filler"]:
                        said_thinking = True
                        self.speaker.say("Hmm, let me think." if locked not in ("hi", "hinglish")
                                         else "हम्म, सोचने दो।")
                    thoughts += msg.thinking
                    self.hub.event("thought", id=thought_id, text=thoughts.strip(), done=False)
                    if time.time() - started > THINK_SECONDS:
                        cut_thinking = True
                        break
                    continue
                if msg.tool_calls:
                    tool_calls.extend(msg.tool_calls)
                if msg.content:
                    buffer += msg.content
                    full += msg.content
                    # Speak each complete sentence as soon as it arrives.
                    while (m := SENTENCE_END.match(buffer)) and len(m.group(1)) > 1:
                        buffer = buffer[m.end():]
                        sentence = tidy_sentence(m.group(1))
                        words = expressive.strip_tags(sentence)  # tags are heard, not shown
                        if not words.strip() and not expressive.tags_in(sentence):
                            continue
                        if words.strip() and repeat(words):
                            dropped += 1
                            if dropped >= 3:  # stuck repeating itself: end the reply here
                                looping = True
                                log("reply", "the model was repeating itself, stopped it")
                                buffer = ""
                                break
                            continue
                        dropped = 0
                        if breaks_language_lock(words, locked) and not gave_up:
                            if not spoken.strip() and not retried:
                                retry_lock = True  # nothing said yet: regenerate the reply
                                break
                            if spoken.strip():
                                continue           # mid-reply: just drop that sentence
                            gave_up = True  # retried and still wrong: answer anyway
                        if tags := expressive.tags_in(sentence):
                            log("voice", f"{', '.join(tags)}: {words[:60]!r}")
                        self.speaker.say(sentence, tag=(reply_id, len(self.reply_parts)))
                        self.reply_parts.append((words, for_display(m.group(1)), m.group(2)))
                        if words.strip():
                            spoken += words + m.group(2)
                            shown = join_display(shown, for_display(m.group(1)), m.group(2))
                        self.hub.event("assistant", id=reply_id, text=shown.strip())
                        self.hub.event("state", state="speaking")
            if interrupted.is_set():
                waited = time.monotonic()  # stop() flags first, then the speaker records the cut
                while self.speaker.gen == reply_gen and time.monotonic() - waited < 1.0:
                    time.sleep(0.02)
                heard, missed = self.split_heard(extra=expressive.strip_tags(tidy_sentence(buffer)))
                if not spoken.strip() or not heard:
                    # Cut off before saying anything: you were still talking, so keep your
                    # words and join them with what you say next.
                    self.carry = self.history.pop()["content"]
                    self.carry_id = f"u{self.turn}"
                    if spoken.strip():  # its first words were on screen but never reached you
                        self.hub.event("retract", id=reply_id)
                    return
                # Remember only what you heard; keep the rest, to weave into the next reply.
                self.history.append({"role": "assistant", "content": heard,
                                     "interrupted": True, "missed": missed})
                self.hub.event("assistant", id=reply_id, text=heard, interrupted=True)
                return
            if thoughts:
                self.hub.event("thought", id=thought_id, text=thoughts.strip(), done=True)
            if cut_thinking and not interrupted.is_set():
                # Thought for too long: answer from the reasoning so far, without more thinking.
                log("think", f"stopped reasoning after {THINK_SECONDS}s, answering")
                think = False
                messages.append({"role": "system", "content": "Your reasoning so far (private, "
                                 "don't read it out):\n" + thoughts[-6000:] + "\n\n"
                                 "Stop deliberating and answer now from it."})
                continue
            if retry_lock:
                retried = True
                log("language", f"reply broke the {locked!r} lock, regenerating")
                messages.append({"role": "system", "content": "Your last reply was in the wrong "
                                 "language. " + (self.note if self.settings["reply_language"]
                                                 == "auto" else locked_language_note(locked))})
                continue
            tail = buffer  # as the model wrote it, for the chat
            buffer = tidy_sentence(buffer)
            words = expressive.strip_tags(buffer)
            if breaks_language_lock(words, locked) and not gave_up:
                if spoken.strip():
                    buffer = words = ""
                elif not retried and not interrupted.is_set():
                    # A short reply ("पेरिस.") arrives whole at the end: check it too.
                    retried = True
                    log("language", f"reply broke the {locked!r} lock, regenerating")
                    messages.append({"role": "system", "content": "Your last reply was in the "
                                     "wrong language. " + locked_language_note(locked)})
                    continue
            if words.strip() and repeat(words):
                buffer = words = ""
            if not buffer.strip() and not spoken.strip() and skipped and not tool_calls:
                if not asked_again:
                    # The whole reply was a repeat: ask once for something new.
                    asked_again = True
                    log("reply", "whole reply was a repeat, asking for something new")
                    messages.append({"role": "assistant", "content": full})
                    messages.append({"role": "system", "content":
                                     "You already said exactly that earlier. Don't repeat it. "
                                     "Give different information from the results (other "
                                     "stories or details). If there's nothing else, say in one "
                                     "short, friendly sentence that that's all you found and "
                                     "offer to look into a topic they care about."})
                    skipped.clear()
                    continue
                buffer = tail = skipped[0]  # still a repeat: better one sentence than silence
            if buffer.strip():
                self.speaker.say(buffer, tag=(reply_id, len(self.reply_parts)))
                self.reply_parts.append((expressive.strip_tags(buffer), for_display(tail), ""))
                spoken += expressive.strip_tags(buffer)
                shown = join_display(shown, for_display(tail), "")
            if spoken.strip():
                self.hub.event("assistant", id=reply_id, text=shown.strip() or spoken.strip())
                self.hub.event("state", state="speaking")

            if not tool_calls:
                if cut_off:
                    log("interrupt", f"after a cut-off: kind="
                        f"{interruption_kind(recent[-2].get('missed', ''), last_user)!r}, "
                        f"same topic={follows_on(last_user, recent[:-1])}, "
                        f"bridged={bool(BRIDGED.search(full))}")
                if (cut_off and spoken.strip() and not interrupted.is_set()
                        and interruption_kind(recent[-2].get("missed", ""), last_user) == "mix"
                        and not BRIDGED.search(full)
                        and follows_on(last_user, recent[:-1])):
                    # Small models answer the new question and forget the old thread: add a
                    # sentence or two of what you missed, as its own short step.
                    more, more_shown = self.bring_back(spoken, recent[-2]["missed"])
                    if more:
                        spoken += " " + more
                        shown = shown.rstrip() + "\n\n" + more_shown
                        self.hub.event("assistant", id=reply_id, text=shown.strip())
                if interrupted.is_set():  # cut off just as it finished writing
                    waited = time.monotonic()
                    while self.speaker.gen == reply_gen and time.monotonic() - waited < 1.0:
                        time.sleep(0.02)
                    heard, missed = self.split_heard()
                    if heard:
                        self.history.append({"role": "assistant", "content": heard,
                                             "interrupted": True, "missed": missed})
                        self.hub.event("assistant", id=reply_id, text=heard, interrupted=True)
                    return
                speaker_name = self.role["name"] if self.role else assistant_name()
                print(f"\033[1;35m{speaker_name}:\033[0m {spoken.strip()}", flush=True)
                self.history.append({"role": "assistant",
                                     "content": shown.strip() or spoken.strip()
                                     or expressive.strip_tags(full)})
                return

            messages.append({"role": "assistant", "content": full, "tool_calls": tool_calls})
            for call in tool_calls:
                if call.function.name in ("start_roleplay", "stop_roleplay"):
                    self.roleplay_call(call, messages)
                    continue
                if call.function.name == "remember_word":
                    word = (call.function.arguments or {}).get("word", "").strip()
                    if word:
                        self.words.add(word)
                        log("words", f"learned {word!r}")
                        self.profile_event()
                    messages.append({"role": "tool", "content": f"Saved '{word}'.",
                                     "tool_name": "remember_word"})
                    continue
                args = call.function.arguments or {}
                name = call.function.name
                if name not in TOOL_SETTING or not self.settings[TOOL_SETTING[name]]:
                    messages.append({"role": "tool", "tool_name": name,
                                     "content": "That tool is switched off."})
                    continue
                if name == "run_python":
                    self.run_code_call(args, messages, spoken)
                    continue
                query = (args.get("place") or self.settings["home_city"] if name == "get_weather"
                         else args.get("query", ""))
                log("search", f"{name}: {query}")
                self.hub.event("state", state="searching", query=query)
                if not spoken.strip() and self.settings["search_filler"]:
                    self.speaker.say("Let me check." if name == "get_weather"
                                     else "Let me look that up.")
                if name == "get_weather":
                    found = search.weather(query)
                    cards = [{"title": f"Weather in {found['place']}", "href": found["href"],
                              "body": found["text"].split("\n", 1)[1]}] if found else []
                    content = (found["text"] if found else
                               f"Couldn't find weather for '{query}'. Ask which city they mean.")
                else:
                    results = search.web_search(query, read=self.settings["read_pages"])
                    cards = [{"title": r["title"], "href": r["href"], "body": r["body"],
                              "date": r.get("date", "")} for r in results]
                    content = format_results(results)
                self.hub.event("search", id=f"s{self.turn}", query=query, results=cards)
                messages.append({"role": "tool", "content": content, "tool_name": name})
            self.hub.event("state", state="thinking")
        self.history.append({"role": "assistant", "content": spoken})


# --------------------------------------------------------------------- server

def make_meeting(brain: Brain, speaker: Speaker) -> meeting.Meeting:
    """Meeting mode, built from the engine's own hearing, voice and model."""
    settings = brain.settings

    def transcribe(audio: np.ndarray, name: str) -> tuple[str, dict, str]:
        # A plain sentence, not "Glossary: Buddy.": a prompt that ends in the name makes
        # Whisper drop the name from "Buddy, what did we decide?", as if already said.
        learned = ", ".join(brain.words.items[-40:])
        prompt = (f"Names and words: {learned}. " if learned else "") + \
            f"A meeting with {name}, an AI assistant."
        result = whisper_transcribe(audio, brain.whisper, brain.language, prompt)
        lang = result.get("language") or brain.language or "en"
        if lang == "ur":  # spoken Hindi detected as Urdu: same words, Devanagari script
            result, lang = whisper_transcribe(audio, brain.whisper, "hi", prompt), "hi"
        return result["text"], Brain.quality(result), lang

    def noise(text: str, quality: dict, lang: str, voiced: float) -> str:
        if not settings["ignore_noise"]:
            return ""
        if text.lower().strip(" .!?,") in HALLUCINATIONS:
            return "a Whisper hallucination"
        return heard_noise(text, quality, lang, brain.known_languages(), voiced)

    def llm(messages: list, max_tokens: int) -> str:
        r = brain.client.chat(model=(m := brain.llm), messages=messages, think=think_arg(m, False),
                              options={"num_predict": max_tokens, "temperature": 0.3})
        return r["message"]["content"]

    def silero():
        if not settings["clean_hearing"]:
            return None
        try:
            return SileroVAD(ensure_model(SILERO_MODEL, SILERO_URL))
        except Exception:
            return None

    return meeting.Meeting(
        name=assistant_name, name_words=lambda: ASSISTANT["words"], transcribe=transcribe,
        noise=noise, llm=llm, save=brain.save_meeting, log=log, silero_factory=silero,
        synthesize=lambda text: speaker._kokoro(clean_for_speech(expressive.strip_tags(text))))


def make_app(hub: Hub, brain: Brain, listener: Listener, speaker: Speaker,
             meet: meeting.Meeting | None = None) -> web.Application:
    stop_assistant = brain.stop
    meet_ws: dict = {"ws": None}

    async def meet_handler(request: web.Request):
        """The Google Meet extension: the call's audio in, the assistant's voice out."""
        ws = web.WebSocketResponse(max_msg_size=4 * 1024 * 1024)
        await ws.prepare(request)
        if meet is None or not brain.settings["meeting_mode"]:
            await ws.send_str(json.dumps({"type": "off"}))
            await ws.close(code=4003, message=b"meeting mode is off")
            return ws
        old = meet_ws["ws"]
        if old is not None and not old.closed:
            await old.close(code=4001, message=b"joined from another tab")
        meet_ws["ws"] = ws
        loop = asyncio.get_running_loop()

        def send(make):
            if not ws.closed:
                asyncio.run_coroutine_threadsafe(make(), loop)

        meet.send_audio = lambda samples, sr: send(lambda: ws.send_bytes(
            struct.pack("<I", sr) + samples.astype(np.float32).tobytes()))
        meet.send_event = lambda type_, **data: send(lambda: ws.send_str(
            json.dumps({"type": type_, **data})))
        await ws.send_str(json.dumps({"type": "ready", "name": assistant_name()}))

        def end():
            if meet.active:
                meet.finish()
                hub.event("meeting", active=False, title="")

        async for msg in ws:
            if not brain.settings["meeting_mode"]:
                end()  # switched off mid-call: write the notes and hang up
                await ws.send_str(json.dumps({"type": "off"}))
                await ws.close(code=4003, message=b"meeting mode is off")
                break
            if msg.type == WSMsgType.BINARY and len(msg.data) > 1:
                meet.feed(msg.data[0], msg.data[1:])
            elif msg.type == WSMsgType.TEXT:
                data = json.loads(msg.data)
                kind = data.get("type")
                if kind == "hello":
                    end()
                    meet.start(str(data.get("title", "")))
                    hub.event("meeting", active=True, title=meet.title)
                elif kind == "status":
                    meet.status(joined=data.get("joined"), mic_on=data.get("mic"))
                elif kind == "end":
                    end()
        if meet_ws["ws"] is ws:
            meet_ws["ws"] = None
            end()
        return ws

    async def ws_handler(request: web.Request):
        ws = web.WebSocketResponse(max_msg_size=4 * 1024 * 1024)
        await ws.prepare(request)
        if hub.ws is not None and not hub.ws.closed:
            # One tab at a time. Code 4001 tells the old tab not to reconnect.
            await hub.ws.close(code=4001, message=b"opened in another tab")
        hub.ws = ws
        log("ui", "browser connected")
        await ws.send_str(json.dumps({"type": "hello", "gen": speaker.gen}))
        brain.profile_event()
        # Show the current chat, and the list of past chats.
        for i, m in enumerate(brain.history):
            if m["role"] in ("user", "assistant") and m.get("content"):
                await ws.send_str(json.dumps({"type": m["role"], "id": f"p{i}",
                                              "text": m["content"]}))
        await ws.send_str(json.dumps({"type": "chats", "current": brain.chat_id,
                                      "items": brain.chats.list()}))
        await ws.send_str(json.dumps({"type": "role", "role": brain.role}))
        if meet is not None and meet.active:
            await ws.send_str(json.dumps({"type": "meeting", "active": True, "title": meet.title}))
        if hub.update and brain.settings["update_check"]:
            await ws.send_str(json.dumps({"type": "update", **hub.update}))
        greeted = False
        async for msg in ws:
            if msg.type == WSMsgType.BINARY:
                listener.feed(msg.data)
            elif msg.type == WSMsgType.TEXT:
                data = json.loads(msg.data)
                kind = data.get("type")
                if kind == "start":
                    log("ui", "microphone started")
                if kind == "start" and not greeted:
                    greeted = True
                    if brain.settings["greeting"]:
                        speaker.say(f"Hi, it's {brain.role['name']}!" if brain.role else
                                    f"Hi, I'm {assistant_name()}. What can I do for you?")
                elif kind == "text" and data.get("text", "").strip():
                    if speaker.speaking:
                        stop_assistant()
                    brain.inbox.put(("text", data["text"].strip(), {}))
                elif kind == "stop_role":
                    brain.inbox.put(("stop_role", None, {}))
                elif kind == "interrupt":
                    stop_assistant()
                    hub.event("state", state="idle")
                elif kind == "enroll":
                    stop_assistant()
                    brain.voice.start_enroll()
                    hub.event("enroll", step=0, total=VoiceID.ENROLL_CLIPS, done=False, problem="",
                              sentences=[t.format(name=assistant_name()) for t in VoiceID.SENTENCES])
                    brain.profile_event()
                elif kind == "enroll_cancel":
                    brain.voice.enrolling = None
                    brain.profile_event()
                elif kind == "forget_voice":
                    brain.voice.forget()
                    brain.profile_event()
                elif kind == "settings":
                    brain.update_settings(data.get("values", {}))
                elif kind in ("new_chat", "open_chat", "delete_chat", "delete_all_chats"):
                    if kind != "delete_chat" or data.get("id") == brain.chat_id:
                        stop_assistant()
                    brain.inbox.put(("chat", kind, {"id": data.get("id", "")}))
                elif kind == "words":
                    brain.words.set(data.get("words", []))
                    brain.profile_event()
        if hub.ws is ws:
            hub.ws = None
            stop_assistant()
        log("ui", "browser disconnected")
        return ws

    async def index(_request):
        # Never cache the page itself, or an update keeps showing the old interface.
        return web.FileResponse(WEB_DIST / "index.html", headers={"Cache-Control": "no-cache"})

    async def alexa_query_handler(request):
        def _fast_answer(query: str) -> str:
            resp = brain.client.chat(
                model=brain.llm,
                messages=[
                    {
                        "role": "system",
                        "content": (
                            f"You are {ASSISTANT_NAME}, answering a quick voice question from Alexa. "
                            "Reply in 1-2 short plain sentences under 45 words. No markdown or lists."
                        ),
                    },
                    {"role": "user", "content": query},
                ],
                think=False,
            )
            return resp["message"]["content"]

        return await alexa_bridge.handle_alexa_query(request, brain.settings, _fast_answer)

    async def recommend_handler(_request):
        return web.json_response(hardware.recommendation_dict())

    app = web.Application()
    app.router.add_get("/ws", ws_handler)
    app.router.add_get("/meet", meet_handler)
    app.router.add_post("/query", alexa_query_handler)
    app.router.add_get("/api/recommend-models", recommend_handler)
    if WEB_DIST.exists():
        app.router.add_get("/", index)
        app.router.add_static("/", WEB_DIST)
    return app


def watch_for_updates(hub: Hub, settings: Settings) -> None:
    """At start and then daily, see if a newer release is out, and tell the app. Only a
    notice: downloading and installing is up to you. Source checkouts never check."""
    if updates.installed_version(ROOT) is None:
        return
    time.sleep(20)  # let the models load first
    while True:
        if settings["update_check"]:
            try:
                found = updates.check(ROOT)
                if found and found != hub.update:
                    log("update", f"VibeBuddy {found['version']} is out (you have {found['current']})")
                    hub.update = found
                    hub.event("update", **found)
            except Exception as e:
                log("update", f"couldn't check for updates: {e}")
        time.sleep(24 * 3600)


def main() -> None:
    p = argparse.ArgumentParser(description="VibeBuddy, a local voice assistant")
    p.add_argument("--llm", default="qwen3:8b", help="Ollama model (must support tools)")
    p.add_argument("--whisper", default="mlx-community/whisper-large-v3-turbo",
                   help="Whisper model (MLX repo on Apple Silicon; mapped to faster-whisper "
                        "elsewhere, or give a faster-whisper name like large-v3-turbo)")
    p.add_argument("--better-whisper", default="mlx-community/whisper-large-v3-mlx",
                   help="Slower, more accurate model used to re-check when you were misheard")
    p.add_argument("--language", default="auto",
                   help="Language you speak: 'auto' detects it each time, or e.g. en, hi")
    p.add_argument("--voice", default=None,
                   help="Kokoro voice: hf_alpha, hf_beta (Indian female), hm_omega, hm_psi "
                        "(Indian male), af_heart, af_bella (American)")
    p.add_argument("--speed", type=float, default=None)
    p.add_argument("--silence-ms", type=int, default=None, help="How long a pause ends your turn")
    p.add_argument("--barge-in-ms", type=int, default=500,
                   help="How long you must talk over the assistant before it pauses to listen")
    p.add_argument("--barge-in-db", type=float, default=-42,
                   help="How loud (dBFS) your voice must be to count while the assistant talks")
    p.add_argument("--voice-threshold", type=float, default=0.45,
                   help="How closely a voice must match yours once the assistant has learned it (0-1)")
    p.add_argument("--port", type=int, default=8765)
    p.add_argument("--host", default="127.0.0.1",
                   help="Bind address (defaults to 127.0.0.1; pass 0.0.0.0 only for LAN mobile companion)")
    p.add_argument("--recommend-models", action="store_true",
                   help="Print hardware-aware model recommendations and exit")
    p.add_argument("--no-browser", action="store_true", help="Don't open the browser")
    args = p.parse_args()

    if args.recommend_models:
        print(hardware.format_recommendation(*hardware.recommend_models()))
        return

    if not WEB_DIST.exists():
        log("setup", "web/dist not found: run `cd web && npm run build`, or use `npm run dev`")

    hub = Hub()
    language = None if args.language == "auto" else args.language
    overrides = {k: v for k, v in {"voice": args.voice, "speed": args.speed,
                                   "silence_ms": args.silence_ms}.items() if v is not None}
    settings = Settings(overrides)
    log("setup", "loading models...")
    speaker = Speaker(hub, settings)
    brain = Brain(hub, speaker, args.llm, args.whisper, language,
                  VoiceID(args.voice_threshold, settings), Words(), args.better_whisper, settings)
    try:
        brain.client.show(args.llm)
    except Exception as e:
        sys.exit(f"Can't reach Ollama model '{args.llm}': {e}\n"
                 f"Start Ollama (`ollama serve`) and `ollama pull {args.llm}`.")
    brain.warm_up()
    listener = Listener(hub, speaker, brain.inbox, settings, args.barge_in_ms,
                        args.barge_in_db, brain.pause_for_barge_in, brain.judge_barge_in,
                        brain.stop, hear=brain.hear)
    brain.listener = listener
    meet = make_meeting(brain, speaker)
    threading.Thread(target=brain.run, daemon=True).start()
    threading.Thread(target=watch_for_updates, args=(hub, settings), daemon=True).start()

    async def serve():
        hub.loop = asyncio.get_running_loop()
        runner = web.AppRunner(make_app(hub, brain, listener, speaker, meet))
        await runner.setup()
        await web.TCPSite(runner, args.host, args.port).start()
        url = f"http://localhost:{args.port}"
        log("ready", f"open {url} and press Start")
        if not args.no_browser and WEB_DIST.exists():
            webbrowser.open(url)
        await asyncio.Event().wait()

    try:
        asyncio.run(serve())
    except KeyboardInterrupt:
        print("\nBye!")


if __name__ == "__main__":
    main()
