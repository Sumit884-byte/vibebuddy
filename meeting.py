"""Meeting mode: VibeBuddy sits in a Google Meet call through the browser extension in
extension/. It keeps a transcript, answers out loud when someone says its name, and writes
notes with action items when the call ends. Everything stays on this computer.

The engine (vibebuddy.py) passes in the pieces it already has (Whisper, Kokoro, Ollama, the
noise filter), so this module doesn't import it and can be tested on its own.
"""

from __future__ import annotations

import datetime as dt
import difflib
import queue
import re
import threading
import time
from dataclasses import dataclass
from typing import Callable

import numpy as np
import webrtcvad

SAMPLE_RATE = 16000
FRAME = 480                 # 30 ms at 16 kHz
FRAME_SECS = FRAME / SAMPLE_RATE
OTHERS, ME = 0, 1           # the two streams the extension sends: the call, and your mic
WHO = {OTHERS: "Someone", ME: "You"}

MEETING_PROMPT = (
    "You are {name}, an AI assistant sitting in on a video meeting for the user, who runs you on "
    "their own computer. You hear everyone through a live transcript, which can contain "
    "mistakes. People talk to you by saying your name. Answer out loud, in one to three short, "
    "plain sentences: no lists, no markdown, no emojis. Use the transcript for questions about "
    "the meeting (what was decided, who said what, what's left to do), and general knowledge "
    "for everything else. If the transcript doesn't say, say so; never make up what someone "
    "said. Don't repeat the question back. Reply in the language you were asked in. It is "
    "{now}."
)

NOTES_PROMPT = (
    "Write notes for this meeting from its transcript. The transcript comes from speech "
    "recognition, so fix obvious mishearings, but never add anything that wasn't said. "
    "'You' is the person these notes are for; 'Someone' is anyone else on the call; {name} is "
    "their AI assistant. Use exactly these markdown sections:\n"
    "## Summary\n3 to 6 bullet points.\n"
    "## Decisions\nBullet points, or 'None'.\n"
    "## Action items\n'- [ ] who: what (by when)' for every task someone said they or someone "
    "else will do, including ones that are also decisions, or 'None'. Don't invent owners or "
    "dates.\n"
    "## Open questions\nBullet points, or 'None'.\n"
    "Write in English, even if people spoke Hindi or Hinglish."
)

INTRO = ("Hi everyone, I'm {name}, an AI assistant. I'm listening and taking notes for this "
         "meeting. Say my name if you want to ask me something.")


@dataclass
class Line:
    at: float       # seconds since the meeting started
    who: str
    text: str


class Segmenter:
    """Cuts one audio stream into utterances: webrtcvad plus Silero (if available) decide
    what's speech, and a pause ends the utterance."""

    def __init__(self, silero=None, silence_ms: int = 700, max_secs: float = 20.0,
                 min_voiced_secs: float = 0.4):
        self.silero = silero
        self.webrtc = webrtcvad.Vad(2)
        self.silence_frames = int(silence_ms / 1000 / FRAME_SECS)
        self.max_frames = int(max_secs / FRAME_SECS)
        self.min_voiced = int(min_voiced_secs / FRAME_SECS)
        self.pending = b""
        self.preroll: list[bytes] = []
        self.frames: list[bytes] = []
        self.voiced = self.silent = 0

    def is_speech(self, frame: bytes) -> bool:
        if not self.webrtc.is_speech(frame, SAMPLE_RATE):
            if self.silero:
                self.silero.feed(frame)  # keep its memory of the stream up to date
            return False
        return self.silero.feed(frame) > 0.5 if self.silero else True

    def feed(self, pcm: bytes) -> list[tuple[np.ndarray, float]]:
        """Add 16 kHz int16 audio; returns the utterances it finished, as (audio, voiced secs)."""
        done = []
        self.pending += pcm
        step = FRAME * 2
        while len(self.pending) >= step:
            frame, self.pending = self.pending[:step], self.pending[step:]
            speech = self.is_speech(frame)
            if not self.frames:
                if speech:
                    self.frames = self.preroll + [frame]
                    self.voiced, self.silent = 1, 0
                else:
                    # The detectors notice speech a little late: keep ~0.5 s from before.
                    self.preroll = (self.preroll + [frame])[-16:]
                continue
            self.frames.append(frame)
            if speech:
                self.voiced += 1
                self.silent = 0
            else:
                self.silent += 1
            if self.silent >= self.silence_frames or len(self.frames) >= self.max_frames:
                done += self.cut()
        return done

    def cut(self) -> list[tuple[np.ndarray, float]]:
        frames, voiced = self.frames, self.voiced
        self.frames, self.preroll, self.voiced, self.silent = [], [], 0, 0
        if voiced < self.min_voiced:
            return []
        audio = np.frombuffer(b"".join(frames), dtype=np.int16).astype(np.float32) / 32768.0
        return [(audio, voiced * FRAME_SECS)]

    def flush(self) -> list[tuple[np.ndarray, float]]:
        return self.cut() if self.frames else []


def clean_reply(text: str) -> str:
    text = re.sub(r"<think>.*?</think>", "", text, flags=re.S)
    text = re.sub(r"[*_`#]+", "", text)
    return " ".join(text.split())


class Meeting:
    """One call at a time. feed() is called from the web server; the work happens on a
    background thread so audio keeps flowing while Whisper and the model think."""

    def __init__(self, *, name: Callable[[], str], name_words: Callable[[], set],
                 transcribe: Callable[[np.ndarray, str], tuple[str, dict, str]],
                 noise: Callable[[str, dict, str, float], str],
                 synthesize: Callable[[str], tuple[np.ndarray, int]],
                 llm: Callable[[list, int], str],
                 save: Callable[[str, str, str, list[Line]], None],
                 log: Callable[[str, str], None], silero_factory=None):
        self.name, self.name_words = name, name_words
        self.transcribe, self.noise, self.synthesize = transcribe, noise, synthesize
        self.llm, self.save, self.log = llm, save, log
        self.silero_factory = silero_factory
        self.send_audio: Callable[[np.ndarray, int], None] = lambda samples, sr: None
        self.send_event: Callable[..., None] = lambda type_, **data: None
        self.work: queue.Queue = queue.Queue()
        self.lock = threading.Lock()
        self.active = False
        self.title = ""
        self.started = time.time()
        self.lines: list[Line] = []
        self.segmenters: dict[int, Segmenter] = {}
        self.speaking_until = 0.0
        self.waiting: tuple[int, float] | None = None
        self.joined = self.mic_on = self.introduced = False
        self.answers = 0
        threading.Thread(target=self._loop, daemon=True).start()

    # ----------------------------------------------------------- called by the server

    def start(self, title: str) -> None:
        with self.lock:
            self.active = True
            self.title = " ".join(title.split())[:80] or "Google Meet"
            self.started = time.time()
            self.lines: list[Line] = []
            self.segmenters = {ch: Segmenter(self.silero_factory() if self.silero_factory else None)
                               for ch in (OTHERS, ME)}
            self.speaking_until = 0.0   # while it talks, your mic may pick it up: don't listen
            self.waiting: tuple[int, float] | None = None  # name said alone: the question is next
            self.joined = self.mic_on = self.introduced = False
            self.answers = 0
        self.log("meeting", f"joined {self.title!r}")

    def feed(self, channel: int, pcm: bytes) -> None:
        if not self.active or channel not in (OTHERS, ME):
            return
        if channel == ME and time.monotonic() < self.speaking_until:
            pcm = bytes(len(pcm))  # its own voice coming back through your speakers
        now = time.time() - self.started
        for audio, voiced in self.segmenters[channel].feed(pcm):
            self.work.put(("hear", channel, audio, voiced, now))

    def status(self, joined: bool | None = None, mic_on: bool | None = None) -> None:
        """The extension says when the call starts and when your mic is on in Meet."""
        if joined is not None:
            self.joined = joined
        if mic_on is not None:
            self.mic_on = mic_on
        if self.active and self.joined and self.mic_on and not self.introduced:
            self.introduced = True  # tell everyone it's listening, as soon as it can be heard
            self.work.put(("say", INTRO.format(name=self.name())))

    def finish(self) -> None:
        if not self.active:
            return
        self.active = False
        now = time.time() - self.started
        for ch, seg in self.segmenters.items():
            for audio, voiced in seg.flush():
                self.work.put(("hear", ch, audio, voiced, now))
        self.work.put(("notes", self.title, self.started))

    # ----------------------------------------------------------------- the worker

    def _loop(self) -> None:
        while True:
            job = self.work.get()
            try:
                if job[0] == "hear":
                    self._hear(*job[1:])
                elif job[0] == "say":
                    self._say(job[1])
                elif job[0] == "notes":
                    self._notes(job[1], job[2], list(self.lines))
            except Exception as e:
                self.log("meeting", f"{job[0]} failed: {e}")

    def _hear(self, channel: int, audio: np.ndarray, voiced: float, at: float) -> None:
        text, quality, lang = self.transcribe(audio, self.name())
        text = text.strip()
        if not text:
            return
        why = self.noise(text, quality, lang, voiced)
        if why:
            self.log("meeting", f"ignored ({WHO[channel]}) {text!r}: {why}")
            return
        who = WHO[channel]
        self.lines.append(Line(at, who, text))
        self.send_event("line", who=who, text=text)
        self.log("meeting", f"{who}: {text}")
        if not self.active:
            return  # the call ended: just finish the transcript
        question = self._question(channel, text)
        if question:
            self._answer(who, question)

    def _question(self, channel: int, text: str) -> str:
        """What someone asked it, or '' if they weren't talking to it."""
        words = re.findall(r"\w+", text.lower())
        names = self.name_words()
        # Whisper spells names a little differently sometimes ("Buddie" for "Buddy").
        words = [next((n for n in names if len(w) >= 4 and
                       difflib.SequenceMatcher(None, w, n).ratio() >= 0.8), w) for w in words]
        waiting, self.waiting = self.waiting, None
        if not any(w in names for w in words):
            # "Buddy?" ... "what did we decide?": the question came in the next sentence.
            if waiting and waiting[0] == channel and time.time() - waiting[1] < 12:
                return text
            return ""
        rest = [w for w in words if w not in names and w not in
                {"hey", "hi", "ok", "okay", "hello", "yo", "arre", "suno", "listen"}]
        if not rest:
            self.waiting = (channel, time.time())
            self._say("Yes?")
            return ""
        if len(rest) <= 2 and set(rest) <= {"stop", "quiet", "enough", "bas", "ruko", "wait"}:
            self.send_event("stop")
            return ""
        return text

    def _answer(self, who: str, question: str) -> None:
        now = dt.datetime.now().strftime("%A %d %B %Y, %I:%M %p")
        recent = self.transcript(limit=150)
        messages = [
            {"role": "system", "content": MEETING_PROMPT.format(name=self.name(), now=now)},
            {"role": "user", "content": f"Meeting transcript so far:\n{recent}\n\n"
                                        f"{who} just said to you: {question}"},
        ]
        reply = clean_reply(self.llm(messages, 200))
        if self._echoes(reply, question):
            # Small models sometimes just repeat what they heard. Ask once more, plainly.
            messages[-1]["content"] += ("\n\nDon't repeat their words back. If they asked "
                                        "something, answer it; otherwise reply briefly and "
                                        "naturally, like a person in the meeting would.")
            reply = clean_reply(self.llm(messages, 200))
            if self._echoes(reply, question):
                reply = "I'm here and listening."
        if not reply:
            return
        self.answers += 1
        self.lines.append(Line(time.time() - self.started, self.name(), reply))
        self.send_event("line", who=self.name(), text=reply)
        self.log("meeting", f"{self.name()}: {reply}")
        self._say(reply)

    @staticmethod
    def _echoes(reply: str, question: str) -> bool:
        said = lambda t: " ".join(re.findall(r"\w+", t.lower()))
        return difflib.SequenceMatcher(None, said(reply), said(question)).ratio() > 0.75

    def _say(self, text: str) -> None:
        samples, sr = self.synthesize(text)
        if len(samples):
            # Its voice goes out through your mic for a while: don't transcribe that.
            self.speaking_until = max(time.monotonic(), self.speaking_until) + len(samples) / sr + 0.8
            self.send_audio(samples, sr)

    def transcript(self, lines: list[Line] | None = None, limit: int | None = None) -> str:
        lines = self.lines if lines is None else lines
        lines = lines[-limit:] if limit else lines
        return "\n".join(f"[{int(l.at // 60):02d}:{int(l.at % 60):02d}] {l.who}: {l.text}"
                         for l in lines) or "(nothing said yet)"

    def _notes(self, title: str, started: float, lines: list[Line]) -> None:
        heard = [l for l in lines if l.who != self.name()]
        if len(heard) < 2:
            self.log("meeting", "ended: too little was said to write notes")
            self.send_event("notes", saved=False)
            return
        self.log("meeting", f"ended: writing notes from {len(lines)} lines...")
        self.send_event("writing_notes")
        notes = self.llm([
            {"role": "system", "content": NOTES_PROMPT.format(name=self.name())},
            {"role": "user", "content": f"Meeting: {title}\n\nTranscript:\n{self.transcript(lines)}"},
        ], 1200)
        notes = re.sub(r"<think>.*?</think>", "", notes, flags=re.S).strip()
        minutes = max(1, round((time.time() - started) / 60))
        when = dt.datetime.fromtimestamp(started).strftime("%d %b %Y, %I:%M %p")
        heading = f"Notes from “{title}” ({when}, {minutes} min)"
        self.save(heading, notes, title, lines)
        self.send_event("notes", saved=True)
        self.log("meeting", "notes saved")
