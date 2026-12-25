"""Soft background music for the demo, synthesized here so it's free to use: a slow,
warm chord pad (Cmaj7, Am7, Fmaj7, G6) with a quiet bell arpeggio and a little echo."""
import numpy as np

CHORDS = [  # MIDI notes, two bars each
    [48, 55, 59, 64, 67],   # Cmaj7
    [45, 52, 55, 60, 64],   # Am7
    [41, 48, 52, 57, 64],   # Fmaj7
    [43, 50, 55, 59, 64],   # G6
]
BPM = 72


def hz(m):
    return 440.0 * 2 ** ((m - 69) / 12)


def lowpass(x, alpha):
    """One-pole low-pass, vectorised enough for a few minutes of audio."""
    from scipy.signal import lfilter
    return lfilter([alpha], [1, alpha - 1], x).astype(np.float32)


def make(seconds, sr=24000, seed=7):
    rng = np.random.default_rng(seed)
    n = int(seconds * sr) + sr
    out = np.zeros(n, np.float32)
    beat = 60 / BPM
    chord_len = 8 * beat  # two bars of 4/4
    t_chord = np.arange(int(chord_len * sr) + int(2 * sr)) / sr
    # pad: detuned soft saw-ish (few harmonics), slow swell, overlapping into the next chord
    env = np.minimum(1, t_chord / 1.8) * np.clip((chord_len + 1.8 - t_chord) / 1.8, 0, 1)
    i = 0
    while i * chord_len < seconds + chord_len:
        notes = CHORDS[i % len(CHORDS)]
        tone = np.zeros_like(t_chord)
        for m in notes:
            for det in (-0.08, 0.08):
                f = hz(m + det)
                for h, amp in ((1, 1.0), (2, 0.28), (3, 0.1)):
                    tone += amp * np.sin(2 * np.pi * f * h * t_chord + rng.uniform(0, 6.28))
        tone *= env / (len(notes) * 2.8)
        a = int(i * chord_len * sr)
        if a >= n:
            break
        b = min(n, a + len(tone))
        out[a:b] += tone[: b - a].astype(np.float32)
        i += 1
    out = lowpass(out, 0.08) * 0.9
    # bells: a sparse arpeggio of the chord, an octave up, soft attack and long decay
    bells = np.zeros(n, np.float32)
    t_b = np.arange(int(2.5 * sr)) / sr
    bell_env = (1 - np.exp(-t_b * 60)) * np.exp(-t_b * 2.2)
    step = beat  # one note per beat, some skipped
    k = 0
    while k * step < seconds:
        if rng.random() < 0.55:
            chord = CHORDS[int(k * step // chord_len) % len(CHORDS)]
            m = chord[1:][rng.integers(0, len(chord) - 1)] + 12
            f = hz(m)
            note = (np.sin(2 * np.pi * f * t_b) + 0.25 * np.sin(2 * np.pi * f * 2.01 * t_b)) * bell_env
            a = int(k * step * sr)
            b = min(n, a + len(note))
            bells[a:b] += 0.16 * note[: b - a].astype(np.float32)
        k += 1
    bells = lowpass(bells, 0.35)
    mix = out + bells
    # a soft echo for space
    d = int(0.37 * sr)
    echo = np.zeros_like(mix)
    echo[d:] = 0.3 * mix[:-d]
    echo[2 * d:] += 0.12 * mix[:-2 * d]
    mix = mix + echo
    # fade in and out
    fi, fo = int(1.5 * sr), int(3 * sr)
    mix[:fi] *= np.linspace(0, 1, fi)
    end = int(seconds * sr)
    mix[end - fo:end] *= np.linspace(1, 0, fo)
    mix[end:] = 0
    mix /= np.max(np.abs(mix)) + 1e-9
    return mix[:end].astype(np.float32)


if __name__ == "__main__":
    import soundfile as sf
    sf.write("music_test.wav", make(40), 24000)
