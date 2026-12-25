"""Run VibeBuddy and record every audio chunk / stop event it sends, with timestamps."""
import os, sys, time
import numpy as np
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
import vibebuddy as v

TAPE = os.environ.get("TAPE_DIR") or str(Path(__file__).resolve().parent / "tape")
os.makedirs(TAPE, exist_ok=True)
_audio, _event = v.Hub.audio, v.Hub.event

def audio(self, gen, samples):
    np.save(f"{TAPE}/{time.time():.3f}_{gen}.npy", np.asarray(samples, dtype=np.float32))
    _audio(self, gen, samples)

def event(self, type_, **data):
    if type_ in ("stop", "pause", "resume", "role"):
        with open(f"{TAPE}/events.log", "a") as f:
            f.write(f"{time.time():.3f} {type_} {data.get('gen', '')}\n")
    _event(self, type_, **data)

v.Hub.audio, v.Hub.event = audio, event
sys.argv = ["vibebuddy.py", "--port", "8799", "--no-browser"]
v.main()
