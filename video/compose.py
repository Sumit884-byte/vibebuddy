"""Compose the VibeBuddy demo: Recordly-style framed screen recordings, smooth zooms,
fast-forwarded waits under narration, the app's real voice, and a Gemini intro/outro."""
import bisect, glob, math, os, subprocess, sys
from multiprocessing import Pool

import numpy as np
from PIL import Image, ImageDraw, ImageFilter, ImageFont

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from tape import SR, load_tape, render

HERE = os.path.dirname(os.path.abspath(__file__))
FPS = 30
CW, CH = 1920, 1080
FONTS = os.path.expanduser("~/.cache/narrated-video/fonts")
OUT = os.path.join(HERE, "vibebuddy_demo.mp4")
PREVIEW = "--preview" in sys.argv


def font(weight, size):
    return ImageFont.truetype(f"{FONTS}/Inter-{weight}.ttf", size)


# ---------------------------------------------------------------- stage layout
WX, WY, WW = 240, 78, 1440            # window position/size on the stage (zoom 1)
BAR = 30
WH = int(WW * 2000 / 3200)            # content keeps the recording's 16:10 shape
RADIUS = 14
PAD = 400                             # stage images are padded so zooms never show edges

def make_wallpaper():
    w, h = CW + 2 * PAD, CH + 2 * PAD
    y, x = np.mgrid[0:h, 0:w].astype(np.float32)
    img = np.zeros((h, w, 3), np.float32)
    img[:] = np.array([14, 10, 30], np.float32)
    for cx, cy, r, col in [(0.15, 0.2, 0.55, (124, 58, 237)), (0.9, 0.15, 0.5, (219, 39, 119)),
                           (0.75, 0.95, 0.6, (37, 99, 235)), (0.25, 0.95, 0.45, (168, 85, 247))]:
        d = ((x / w - cx) ** 2 + (y / h - cy) ** 2) / r ** 2
        img += np.exp(-d * 2.2)[..., None] * (np.array(col, np.float32) * 0.55)
    img += np.random.default_rng(1).normal(0, 2.0, img.shape)
    return Image.fromarray(np.clip(img, 0, 255).astype(np.uint8))

def make_shadow():
    s = Image.new("L", (CW + 2 * PAD, CH + 2 * PAD), 0)
    d = ImageDraw.Draw(s)
    d.rounded_rectangle([PAD + WX, PAD + WY + 18, PAD + WX + WW, PAD + WY + BAR + WH + 18],
                        RADIUS + 6, fill=190)
    return s.filter(ImageFilter.GaussianBlur(28))

def make_bar(scale=3):
    b = Image.new("RGB", (WW * scale, BAR * scale), (32, 32, 36))
    d = ImageDraw.Draw(b)
    for i, col in enumerate([(255, 95, 87), (254, 188, 46), (40, 200, 64)]):
        cx, cy, r = (18 + i * 20) * scale, BAR * scale // 2, 6 * scale
        d.ellipse([cx - r, cy - r, cx + r, cy + r], fill=col)
    f = font("SemiBold", 13 * scale)
    t = "VibeBuddy"
    tw = d.textlength(t, font=f)
    d.text(((WW * scale - tw) / 2, (BAR * scale - 13 * scale) / 2 - 2 * scale), t, font=f,
           fill=(200, 200, 210))
    return b

WALL, SHADOW, BARIMG = make_wallpaper(), make_shadow(), make_bar()


# ---------------------------------------------------------------- camera
PRESETS = {  # (zoom, focus x, focus y) in window-content coordinates
    "full": (1.0, 0.5, 0.5),
    "type": (1.6, 0.82, 0.8),
    "chat": (1.95, 0.845, 0.28),
    "chat_mid": (1.95, 0.845, 0.5),
    "chat_low": (1.95, 0.845, 0.72),
    "badge": (2.1, 0.66, 0.08),
    "picker": (1.75, 0.86, 0.3),
    "picker_low": (1.75, 0.86, 0.75),
    "sheet": (1.7, 0.88, 0.3),
    "sheet_low": (1.7, 0.88, 0.72),
}

def ease(u):
    u = min(1.0, max(0.0, u))
    return u * u * (3 - 2 * u)

def camera_at(keys, t):
    """keys: [(video_t, preset)] sorted. Holds each, easing 0.6 s into the next."""
    if not keys:
        return PRESETS["full"]
    prev = PRESETS[keys[0][1]]
    for i, (kt, name) in enumerate(keys):
        target = PRESETS[name]
        if t < kt:
            return prev
        u = ease((t - kt) / 0.6)
        cur = tuple(p + (q - p) * u for p, q in zip(prev, target))
        if i + 1 < len(keys) and t >= keys[i + 1][0]:
            prev = target
            continue
        return cur
    return PRESETS[keys[-1][1]]

def transform(cam):
    z, fx, fy = cam
    F = (WX + fx * WW, WY + BAR + fy * WH)
    k = min(1.0, (z - 1) / 0.5) if z > 1 else 0.0
    Fp = [F[0] + (CW / 2 - F[0]) * k, F[1] + (CH / 2 - F[1]) * k]
    # Like Recordly: once zoomed, keep the window filling the frame instead of showing a gap.
    M = 0
    x0 = (WX - F[0]) * z + Fp[0]; x1 = (WX + WW - F[0]) * z + Fp[0]
    y0 = (WY - F[1]) * z + Fp[1]; y1 = (WY + BAR + WH - F[1]) * z + Fp[1]
    if z > 1.05:
        if x1 - x0 > CW:
            if x1 < CW - M: Fp[0] += CW - M - x1
            elif x0 > M: Fp[0] -= x0 - M
        if y1 - y0 > CH:
            if y1 < CH - M: Fp[1] += CH - M - y1
            elif y0 > M: Fp[1] -= y0 - M
    to_canvas = lambda x, y: ((x - F[0]) * z + Fp[0], (y - F[1]) * z + Fp[1])
    to_stage = lambda x, y: ((x - Fp[0]) / z + F[0], (y - Fp[1]) / z + F[1])
    return z, to_canvas, to_stage


# ---------------------------------------------------------------- drawing
def draw_stage(src_path, cam, chip, caption, chip_alpha=1.0):
    z, to_canvas, to_stage = transform(cam)
    # wallpaper + shadow: crop the visible stage area
    sx0, sy0 = to_stage(0, 0)
    sx1, sy1 = to_stage(CW, CH)
    box = (sx0 + PAD, sy0 + PAD, sx1 + PAD, sy1 + PAD)
    canvas = WALL.resize((CW, CH), Image.BILINEAR, box=box)
    shadow = SHADOW.resize((CW, CH), Image.BILINEAR, box=box)
    canvas.paste((0, 0, 0), (0, 0), shadow)
    # window rect on canvas
    x0, y0 = to_canvas(WX, WY)
    x1, y1 = to_canvas(WX + WW, WY + BAR + WH)
    by1 = to_canvas(WX, WY + BAR)[1]
    win = Image.new("RGB", (CW, CH))
    # title bar
    vis = (max(0, x0), max(0, y0), min(CW, x1), min(CH, by1))
    if vis[2] > vis[0] and vis[3] > vis[1]:
        sc = BARIMG.width / (x1 - x0)
        bb = ((vis[0] - x0) * sc, (vis[1] - y0) * sc, (vis[2] - x0) * sc, (vis[3] - y0) * sc)
        win.paste(BARIMG.resize((int(vis[2] - vis[0]) or 1, int(vis[3] - vis[1]) or 1),
                                Image.BILINEAR, box=bb), (int(vis[0]), int(vis[1])))
    # content from the recording
    vis = (max(0, x0), max(0, by1), min(CW, x1), min(CH, y1))
    if vis[2] > vis[0] and vis[3] > vis[1] and src_path:
        src = Image.open(src_path)
        need = (int((x1 - x0)), int((y1 - by1)))
        src.draft("RGB", (max(need[0], 1), max(need[1], 1)))
        sw, sh = src.size
        kx, ky = sw / (x1 - x0), sh / (y1 - by1)
        bb = ((vis[0] - x0) * kx, (vis[1] - by1) * ky, (vis[2] - x0) * kx, (vis[3] - by1) * ky)
        part = src.convert("RGB").resize((int(vis[2] - vis[0]) or 1, int(vis[3] - vis[1]) or 1),
                                         Image.BILINEAR, box=bb)
        win.paste(part, (int(vis[0]), int(vis[1])))
    mask = Image.new("L", (CW, CH), 0)
    ImageDraw.Draw(mask).rounded_rectangle([x0, y0, x1, y1], RADIUS * z, fill=255)
    canvas.paste(win, (0, 0), mask)
    overlay(canvas, chip, caption, chip_alpha)
    return canvas

def overlay(canvas, chip, caption, chip_alpha=1.0):
    if not chip and not caption:
        return
    ov = Image.new("RGBA", (CW, CH), (0, 0, 0, 0))
    d = ImageDraw.Draw(ov)
    if chip:
        num, title = chip
        f1, f2 = font("Bold", 26), font("SemiBold", 26)
        tw = d.textlength(title, font=f2)
        a = int(235 * chip_alpha)
        d.rounded_rectangle([40, 30, 40 + 70 + tw + 34, 84], 27, fill=(15, 12, 30, a))
        d.ellipse([48, 36, 90, 78], fill=(167, 139, 250, int(255 * chip_alpha)))
        nw = d.textlength(num, font=f1)
        d.text((69 - nw / 2, 42), num, font=f1, fill=(20, 12, 40, int(255 * chip_alpha)))
        d.text((104, 42), title, font=f2, fill=(245, 243, 255, int(255 * chip_alpha)))
    if caption:
        f = font("Medium", 34)
        lines, cur = [], ""
        for w in caption.split():
            if d.textlength(cur + " " + w, font=f) > 1300 and cur:
                lines.append(cur); cur = w
            else:
                cur = (cur + " " + w).strip()
        lines.append(cur)
        lh = 46
        h = lh * len(lines) + 28
        wmax = max(d.textlength(l, font=f) for l in lines)
        top = CH - 70 - h
        d.rounded_rectangle([CW / 2 - wmax / 2 - 30, top, CW / 2 + wmax / 2 + 30, top + h], 22,
                            fill=(10, 8, 22, 215))
        for i, l in enumerate(lines):
            lw = d.textlength(l, font=f)
            d.text((CW / 2 - lw / 2, top + 14 + i * lh), l, font=f, fill=(255, 255, 255, 255))
    canvas.paste(ov, (0, 0), ov)


def title_card(frame_path, t, lines, fade_in=0.0):
    img = Image.open(frame_path).convert("RGB")
    ov = Image.new("RGBA", (CW, CH), (0, 0, 0, 0))
    d = ImageDraw.Draw(ov)
    for (text, size, weight, y, at) in lines:
        a = ease((t - at) / 0.4)
        if a <= 0:
            continue
        f = font(weight, size)
        w = d.textlength(text, font=f)
        d.text((CW / 2 - w / 2 + 2, y + 2 + (1 - a) * 18), text, font=f, fill=(0, 0, 0, int(140 * a)))
        d.text((CW / 2 - w / 2, y + (1 - a) * 18), text, font=f, fill=(255, 255, 255, int(255 * a)))
    img.paste(ov, (0, 0), ov)
    return img


# ---------------------------------------------------------------- footage
def scene_frames(name):
    fs = sorted(glob.glob(f"{HERE}/frames/{name}/*.jpg"))
    ts = [int(os.path.basename(f)[:-4]) / 1000 for f in fs]
    return ts, fs

SCENES = {}
def frame_at(name, t_abs):
    ts, fs = SCENES[name]
    i = bisect.bisect_right(ts, t_abs) - 1
    return fs[max(0, min(i, len(fs) - 1))]


# ---------------------------------------------------------------- narration
def synth_lines(lines, voice="am_michael", speed=1.0, lang="en-us"):
    from kokoro_onnx import Kokoro
    models = os.path.join(os.path.dirname(HERE), "models")
    k = Kokoro(f"{models}/kokoro-v1.0.onnx", f"{models}/voices-v1.0.bin")
    out = {}
    for text in lines:
        if text and text not in out:
            s, sr = k.create(text, voice=voice, speed=speed, lang=lang)
            out[text] = s.astype(np.float32)
    return out


# ---------------------------------------------------------------- storyboard
# Each clip: scene name, chapter chip, segments, camera keys (scene-relative seconds).
# Segment: (start, end, mode, narration) with mode 'play' (1x, app voice), 'fast'
# (fast-forwarded to fit the narration, app voice muted) or 'show' (silent fast-forward;
# the text, if any, is a caption that isn't spoken).
CLIPS = [
    ("s1_talk", ("1", "Just talk"), [
        (1.6, 5.6, "fast", "Talk to it, or type."),
        (5.6, 9.7, "play", None),
        (19.6, 33.0, "fast", "Short questions get short answers; bigger ones, a full formatted explanation."),
        (33.0, 36.7, "play", None),
        (36.7, 44.8, "show", None),
        (44.7, 44.8, "show", None)],
     [(0, "type"), (5.0, "chat"), (19.6, "type"), (24.0, "chat"), (40.0, "chat_mid")]),
    ("s2_think", ("2", "Thinks deeply"), [
        (1.6, 12.0, "fast", "Tricky questions? It thinks first."),
        (12.0, 30.8, "fast", "Watch the reasoning live; it folds away when done."),
        (30.8, 33.6, "play", None),
        (35.3, 37.6, "play", None)],
     [(0, "type"), (8.0, "chat"), (31.0, "chat")]),
    ("s9e_bill", ("3", "Math with code"), [
        (1.6, 41.7, "fast", "For sums, tips and bill splits, it writes Python, runs it in a locked-down sandbox, and shows the code and exact result."),
        (41.7, 50.0, "show", None),
        (49.9, 50.0, "show", None)],
     [(0, "type"), (8.0, "chat"), (30.0, "chat_mid")]),
    ("s9f_fd", ("3", "Math with code"), [
        (0.9, 46.6, "fast", "Interest, loans, dates and statistics too: calculated, never guessed."),
        (46.6, 60.0, "show", None),
        (59.9, 60.0, "show", None)],
     [(0, "chat_mid"), (6.0, "chat_mid"), (44.0, "chat_low")]),
    ("s3_search", ("4", "Live answers"), [
        (1.6, 22.6, "fast", "Weather comes from a live forecast."),
        (22.6, 30.0, "show", None),
        (29.9, 30.0, "show", None)],
     [(0, "type"), (6.5, "chat"), (22.0, "chat_mid")]),
    ("s3b_web", ("4", "Live answers"), [
        (1.6, 20.1, "fast", "For anything current, it asks several search engines, reads the top pages, and shows its sources."),
        (20.1, 32.0, "show", None),
        (31.9, 32.0, "show", None)],
     [(0, "type"), (6.0, "chat"), (19.0, "chat_mid")]),
    ("s4b_feel", ("5", "Real feelings"), [
        (1.6, 10.6, "fast", "Its voice laughs, sighs and reacts."),
        (10.6, 15.9, "play", None),
        (19.2, 31.2, "fast", "Be rude, and it lets you know."),
        (31.2, 35.7, "play", None)],
     [(0, "type"), (6.0, "chat"), (24.5, "type"), (29.0, "chat_mid")]),
    ("s5_role", ("6", "Role-play"), [
        (1.6, 18.2, "fast", "Ask it to role-play: it takes a name, a life story and a matching voice."),
        (18.2, 23.0, "play", None),
        (23.0, 37.8, "fast", "It stays in character; its mood shifts each turn."),
        (37.8, 44.9, "play", None)],
     [(0, "type"), (16.5, "badge"), (21.5, "chat"), (36.0, "chat")]),
    ("s6_accent", ("7", "Nine accents"), [
        (0.4, 10.0, "fast", "Nine accents: Indian, American, British, Japanese, Chinese, Spanish, French, Italian and Brazilian.")],
     [(0, "full"), (2.0, "picker"), (5.5, "picker_low")]),
    ("s7e_interrupt", ("8", "Interrupt any time"), [
        (1.6, 24.4, "fast", "Interrupt any time; it remembers only what you heard."),
        (24.4, 31.0, "play", None),
        (31.0, 39.2, "fast", "It answers the new question, then returns to what you missed."),
        (39.2, 54.6, "play", None)],
     [(0, "type"), (20.0, "chat"), (27.5, "type"), (31.5, "chat"), (45.0, "chat_mid")]),
    ("s8_hindi", ("9", "Hindi & Hinglish"), [
        (1.6, 21.1, "fast", "It speaks Hindi and Hinglish too."),
        (21.1, 30.0, "play", None)],
     [(0, "type"), (6.0, "chat")]),
    ("s10b_tour", ("10", "Make it yours"), [
        (0.5, 10.8, "show", "Every feature has a switch. Settings stay on your computer."),
        (10.8, 19.9, "show", "Voice, accent, speed, your own voice, and words it should know."),
        (19.9, 25.0, "show", "Every chat is saved.")],
     [(0, "full"), (1.5, "sheet"), (6.0, "sheet_low"), (10.8, "sheet"), (19.9, "sheet")]),
]
# The hook: why it exists, in one breath. Each pain point appears on screen as it's said.
HOOK = [("Your voice goes to the cloud", "Most voice assistants send what you say to the cloud,"),
        ("Flat, robotic replies", "answer in a flat voice,"),
        ("You wait until it's done", "and make you wait until they finish."),]
INTRO_NARR = "VibeBuddy is different: the AI runs on your own computer, it talks with real feeling, and you can cut in any time."
OUTRO_NARR = "VibeBuddy: private, expressive, open source. Get it on GitHub."
GAP = 0.15  # breathing room after a narration line


def build():
    for name, *_ in CLIPS:
        SCENES[name] = scene_frames(name)
    narr = synth_lines([INTRO_NARR, OUTRO_NARR] + [h[1] for h in HOOK] +
                       [s[3] for c in CLIPS for s in c[2] if s[3] and s[2] == "fast"])
    plays, _ = load_tape()

    timeline = []      # per video frame: ("intro"/"outro", t) or (scene, src_abs, cam, chip, caption)
    audio = []         # (video_start_sec, samples, kind)
    t_video = 0.0

    # hook: the problem, one pain point per spoken phrase
    t, shown = 0.3, []
    for title, line in HOOK:
        audio.append((t, narr[line], "narr"))
        shown.append((title, t))
        t += len(narr[line]) / SR + 0.05
    hook_len = t + 0.5
    for i in range(int(hook_len * FPS)):
        timeline.append(("hook", i / FPS, [x for x in shown if x[1] <= i / FPS]))
    t_video = hook_len

    # intro: Gemini clip, with the answer
    intro = sorted(glob.glob(f"{HERE}/intro_frames/*.jpg"))
    lead = 0.2
    intro_len = lead + len(narr[INTRO_NARR]) / SR + 0.2
    audio.append((t_video + lead, narr[INTRO_NARR], "narr"))
    for i in range(int(intro_len * FPS)):
        timeline.append(("intro", intro[min(i, len(intro) - 1)], i / FPS,
                         INTRO_NARR if lead <= i / FPS <= lead + len(narr[INTRO_NARR]) / SR else None))
    t_video += intro_len

    for name, chip, segs, cams in CLIPS:
        ts, _ = SCENES[name]
        s0 = ts[0]
        clip_start = t_video
        # source(scene-relative) -> video time map, for camera keys
        mapping = []
        for (a, b, mode, line) in segs:
            if mode == "play":
                dur, speed = b - a, 1.0
            elif mode == "show":  # silent: quick, but long enough to read the caption
                dur = max((b - a) / 5, 1.2, len(line.split()) / 3.2 + 0.6 if line else 0)
                speed = (b - a) / dur
            elif not line:  # a silent wait: just skip through it
                speed = 8.0
                dur = (b - a) / speed
            else:
                nd = len(narr[line]) / SR + GAP
                speed = max(0.75, (b - a) / nd)
                dur = (b - a) / speed
                audio.append((t_video + 0.15, narr[line], "narr"))
            mapping.append((a, b, t_video, dur, speed, mode, line))
            if mode == "play":
                audio.append((t_video, render(plays, s0 + a, s0 + b), "app"))
            t_video += dur
        def src_to_video(x):
            for a, b, tv, dur, sp, *_ in mapping:
                if a <= x <= b:
                    return tv + (x - a) / sp
            befores = [m for m in mapping if m[0] > x]
            return befores[0][2] if befores else mapping[-1][2] + mapping[-1][3]
        keys = sorted((src_to_video(kt), p) for kt, p in cams)
        keys[0] = (clip_start, keys[0][1])
        for a, b, tv, dur, sp, mode, line in mapping:
            n = int(round(dur * FPS))
            for j in range(n):
                tvid = tv + j / FPS
                src = s0 + a + (j / FPS) * sp
                nd = len(narr[line]) / SR if line and mode == "fast" else dur
                cap = line if (line and tvid - tv - 0.15 <= nd) else None
                alpha = min(1.0, (tvid - clip_start) / 0.4)
                timeline.append((name, frame_at(name, src), camera_at(keys, tvid), chip, cap, alpha))
        t_video = clip_start + sum(m[3] for m in mapping)
        t_video = len(timeline) / FPS

    # outro
    outro_len = 0.3 + len(narr[OUTRO_NARR]) / SR + 0.8
    audio.append((t_video + 0.3, narr[OUTRO_NARR], "narr"))
    n_intro = len(intro)
    for i in range(int(outro_len * FPS)):
        idx = max(0, n_intro - 1 - i)  # play the clip backwards, so it ends where it began
        timeline.append(("outro", intro[idx], i / FPS, None))
    return timeline, audio


def hook_frame(t, shown):
    """Dark wallpaper; each pain point fades and rises in, crossed out in red."""
    img = WALL.resize((CW, CH), Image.BILINEAR, box=(PAD, PAD, PAD + CW, PAD + CH))
    img = Image.blend(img, Image.new("RGB", (CW, CH), (6, 5, 14)), 0.55)
    ov = Image.new("RGBA", (CW, CH), (0, 0, 0, 0))
    d = ImageDraw.Draw(ov)
    f0 = font("SemiBold", 34)
    k = "Voice assistants today"
    d.text((CW / 2 - d.textlength(k, font=f0) / 2, 330), k, font=f0, fill=(167, 139, 250, 255))
    f = font("Bold", 64)
    for j, (title, at) in enumerate(shown):
        a = ease((t - at) / 0.35)
        w = d.textlength(title, font=f)
        x, y = CW / 2 - w / 2, 420 + j * 115 + (1 - a) * 16
        d.text((x, y), title, font=f, fill=(245, 243, 255, int(255 * a)))
        # the cross-out: a red line drawn across once the phrase has settled
        s = ease((t - at - 0.5) / 0.4)
        if s > 0:
            d.line([(x - 10, y + 40), (x - 10 + (w + 20) * s, y + 40)], fill=(244, 63, 94, 230), width=7)
    img.paste(ov, (0, 0), ov)
    return img


def render_frame(item):
    if item[0] == "hook":
        _, t, shown = item
        return hook_frame(t, shown).tobytes()
    if item[0] == "intro":
        _, path, t, cap = item
        img = title_card(path, t, [("VibeBuddy", 120, "ExtraBold", 380, 0.1),
                                   ("Your voice buddy for Mac, Windows and Linux", 40, "Medium", 530, 0.5)])
        overlay(img, None, cap)
        return img.tobytes()
    if item[0] == "outro":
        _, path, t, _ = item
        img = title_card(path, t, [("VibeBuddy", 110, "ExtraBold", 330, 0.0),
                                   ("Local · Expressive · Open source", 40, "Medium", 470, 0.3),
                                   ("github.com/Sumit884-byte/vibebuddy", 36, "SemiBold", 560, 0.6)])
        return img.tobytes()
    name, path, cam, chip, cap, alpha = item
    return draw_stage(path, cam, chip, cap, alpha).tobytes()


def mix_audio(audio, total):
    n = int(total * SR) + SR
    app = np.zeros(n, np.float32)
    nar = np.zeros(n, np.float32)
    for start, s, kind in audio:
        a = int(start * SR)
        s = s[: max(0, n - a)]
        if kind == "app":
            # short fades so cut sentences don't click
            f = min(len(s) // 2, int(0.25 * SR))
            if f > 0:
                s = s.copy(); s[:f] *= np.linspace(0, 1, f); s[-f:] *= np.linspace(1, 0, f)
            app[a:a + len(s)] += s
        else:
            nar[a:a + len(s)] += s
    # duck the app voice under narration (none should overlap, but just in case)
    env = np.convolve((np.abs(nar) > 0.01).astype(np.float32), np.ones(SR // 5) / (SR // 5), "same")
    app *= 1 - 0.7 * np.clip(env * 3, 0, 1)
    def norm(x, rms):
        r = np.sqrt(np.mean(x[np.abs(x) > 0.005] ** 2)) if np.any(np.abs(x) > 0.005) else 1
        return x * (rms / r)
    voice = norm(app, 0.08) + norm(nar, 0.085)
    # soft background music: quiet under speech, a little louder in the silent stretches
    from music import make as make_music
    bed = np.zeros(n, np.float32)
    m = make_music(total, SR)
    bed[:len(m)] = m
    talking = np.convolve((np.abs(voice) > 0.01).astype(np.float32), np.ones(SR // 2) / (SR // 2), "same")
    talking = np.convolve(np.clip(talking * 4, 0, 1), np.ones(SR // 2) / (SR // 2), "same")  # smooth
    bed = norm(bed, 1.0) * (0.022 - 0.014 * talking)  # ~11 dB under speech alone, ~20 under it
    return np.clip(voice + bed, -0.98, 0.98)


def main():
    timeline, audio = build()
    total = len(timeline) / FPS
    print(f"video length {total:.1f}s, {len(timeline)} frames", flush=True)
    import soundfile as sf
    wav = os.path.join(HERE, "mix.wav")
    sf.write(wav, mix_audio(audio, total)[: int(total * SR)], SR)
    if PREVIEW:
        os.makedirs(f"{HERE}/preview", exist_ok=True)
        for i in range(0, len(timeline), FPS * 6):
            Image.frombytes("RGB", (CW, CH), render_frame(timeline[i])).save(
                f"{HERE}/preview/{i // FPS:04d}.jpg", quality=80)
        print("preview written")
        return
    # Two-pass loudness normalisation: one gain for the whole mix, so the music
    # stays as soft as it was mixed (one-pass loudnorm would lift the quiet stretches).
    import json, re
    probe = subprocess.run(["ffmpeg", "-hide_banner", "-i", wav, "-af",
                            "loudnorm=I=-16:TP=-1.5:LRA=11:print_format=json", "-f", "null", "-"],
                           capture_output=True, text=True).stderr
    m = json.loads(re.search(r"\{[^{}]*\}", probe[probe.rfind("Parsed_loudnorm"):]).group(0))
    # loudnorm falls back to dynamic mode when peaks would clip, so use a fixed gain to
    # -16 LUFS and a limiter for the peaks instead.
    gain = -16.0 - float(m["input_i"])
    norm_af = f"volume={gain:.2f}dB,alimiter=limit=0.68:attack=5:release=50:level=false"
    cmd = ["ffmpeg", "-y", "-loglevel", "error", "-f", "rawvideo", "-pix_fmt", "rgb24",
           "-s", f"{CW}x{CH}", "-r", str(FPS), "-i", "-", "-i", wav,
           "-af", norm_af, "-c:v", "libx264", "-preset", "medium",
           "-crf", "18", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "192k", "-ar", "48000",
           "-shortest", "-movflags", "+faststart", OUT]
    ff = subprocess.Popen(cmd, stdin=subprocess.PIPE)
    with Pool(7) as pool:
        for i, buf in enumerate(pool.imap(render_frame, timeline, chunksize=8)):
            ff.stdin.write(buf)
            if i % (FPS * 10) == 0:
                print(f"  {i / FPS:.0f}s", flush=True)
    ff.stdin.close()
    ff.wait()
    print("wrote", OUT)


if __name__ == "__main__":
    main()
