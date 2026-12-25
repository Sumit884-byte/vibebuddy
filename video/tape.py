"""Rebuild what the window would have played from the recorded audio chunks."""
import glob, os
import numpy as np
SR = 24000

def load_tape(tape=os.path.join(os.path.dirname(os.path.abspath(__file__)), "tape")):
    chunks = []
    for f in sorted(glob.glob(f"{tape}/*.npy")):
        t, gen = os.path.basename(f)[:-4].split("_")
        chunks.append((float(t), int(gen), np.load(f)))
    stops = []
    if os.path.exists(f"{tape}/events.log"):
        for line in open(f"{tape}/events.log"):
            p = line.split()
            if p[1] == "stop":
                stops.append((float(p[0]), int(p[2])))
    chunks.sort(key=lambda c: c[0])
    # Browser-like playback: chunks queue back to back; a stop cuts the queue.
    plays = []  # (start, gen, samples)
    end = 0.0
    for t, gen, s in chunks:
        start = max(t, end)
        plays.append([start, gen, s, t])
        end = start + len(s) / SR
    for ts, newgen in stops:
        for p in plays:
            if p[1] < newgen and p[3] < ts:  # only audio that arrived before the stop
                st, dur = p[0], len(p[2]) / SR
                if st >= ts:
                    p[2] = p[2][:0]
                elif st + dur > ts:
                    p[2] = p[2][: int((ts - st) * SR)]
    # re-pack: later gens start right after a stop, not after the dropped queue
    out, end = [], 0.0
    for t, gen, s in sorted(chunks, key=lambda c: c[0]):
        pass
    return [(p[0], p[1], p[2]) for p in plays if len(p[2])], stops

def render(plays, t0, t1):
    """Audio (float32) for absolute seconds t0..t1."""
    buf = np.zeros(int((t1 - t0) * SR) + 1, dtype=np.float32)
    for st, gen, s in plays:
        a = int((st - t0) * SR)
        if a >= len(buf) or a + len(s) <= 0:
            continue
        lo = max(0, -a); hi = min(len(s), len(buf) - a)
        buf[a + lo:a + hi] += s[lo:hi]
    return buf
