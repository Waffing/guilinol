"""IDOK-835: the loop on 中心广场's gymnasium LED screen.

Everything here is drawn and synthesized from scratch (no footage, no samples), so the output in
public/square-screen/ is ours to ship. Five short programmes, 72 s, 100 BPM — one bar is 2.4 s and
the loop closes on a bar line, so the music wraps without a seam.

    python3 scripts/square-screen/make_video.py            # writes public/square-screen/{loop,elephant,dance}{,-lo}.mp4
    python3 scripts/square-screen/make_video.py --still 20 # one frame to /tmp-free ./square-screen-20.png

Needs Pillow, numpy, ffmpeg (libx264 + aac) and the Noto CJK fonts.
"""
import argparse
import math
import os
import subprocess
import sys
import wave
from multiprocessing import Pool
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFilter, ImageFont

ROOT = Path(__file__).resolve().parents[2]
OUT = ROOT / 'public' / 'square-screen'
# The screen is 18.4 x 8.4 m; 1056 x 480 is that 2.19:1 at an even, LED-ish pixel count.
W, H, SS, FPS = 1056, 480, 2, 25
BEAT = 0.6
LENGTH = 120 * BEAT  # 72 s, 30 bars
SR = 44100

SERIF = '/usr/share/fonts/opentype/noto/NotoSerifCJK-Bold.ttc'
SANS = '/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc'
if not os.path.exists(SANS):
    SANS = '/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc'
SC = 2  # Simplified Chinese face inside the .ttc collections
_fonts = {}


def font(kind, size):
    key = (kind, size)
    if key not in _fonts:
        _fonts[key] = ImageFont.truetype(SERIF if kind == 'serif' else SANS, size * SS, index=SC)
    return _fonts[key]


def hexc(value):
    value = value.lstrip('#')
    return tuple(int(value[i:i + 2], 16) for i in (0, 2, 4))


def mix(a, b, t):
    t = max(0.0, min(1.0, t))
    return tuple(round(x + (y - x) * t) for x, y in zip(a, b))


def smooth(t):
    t = max(0.0, min(1.0, t))
    return t * t * (3 - 2 * t)


def window(t, start, end, fade=0.5):
    return smooth((t - start) / fade) * smooth((end - t) / fade)


# docs/style.md palette
ZENITH, HORIZON, GLOW = hexc('#7aa3bb'), hexc('#dbe4e0'), hexc('#f4ead2')
FAR, MID, NEAR, DEEP = hexc('#9db5bf'), hexc('#6f8f7a'), hexc('#3a6334'), hexc('#203d26')
LIT, ROCK, WATER = hexc('#62873f'), hexc('#bab8ae'), hexc('#6c9c97')
ORANGE, WHITE, INK = hexc('#f09a4a'), hexc('#f2efe8'), hexc('#1c2a2a')
NIGHT, NIGHT_LOW = hexc('#0e1a2e'), hexc('#24365a')
GOLD, SILVER, RED = hexc('#e8b64a'), hexc('#d9dee6'), hexc('#d8402f')


class Canvas:
    """Draws in 1056 x 480 units on a 2x supersampled RGBA image."""

    def __init__(self, base=(0, 0, 0)):
        self.img = Image.new('RGB', (W * SS, H * SS), base)
        self.d = ImageDraw.Draw(self.img, 'RGBA')

    def poly(self, pts, color, alpha=255):
        self.d.polygon([(x * SS, y * SS) for x, y in pts], fill=(*color, alpha))

    def rect(self, x0, y0, x1, y1, color, alpha=255, radius=0):
        box = [x0 * SS, y0 * SS, x1 * SS, y1 * SS]
        if radius:
            self.d.rounded_rectangle(box, radius * SS, fill=(*color, alpha))
        else:
            self.d.rectangle(box, fill=(*color, alpha))

    def circle(self, x, y, r, color, alpha=255, outline=None, width=0):
        box = [(x - r) * SS, (y - r) * SS, (x + r) * SS, (y + r) * SS]
        if outline:
            self.d.ellipse(box, outline=(*outline, alpha), width=max(1, round(width * SS)))
        else:
            self.d.ellipse(box, fill=(*color, alpha))

    def line(self, pts, color, width, alpha=255):
        self.d.line([(x * SS, y * SS) for x, y in pts], fill=(*color, alpha), width=max(1, round(width * SS)), joint='curve')

    def text(self, x, y, s, size, color, alpha=255, kind='sans', anchor='mm', spacing=0):
        # ImageDraw ignores fill alpha for text on an RGB image, so draw a glyph mask and paste through it.
        if alpha <= 0:
            return
        f = font(kind, size)
        mask = Image.new('L', self.img.size, 0)
        md = ImageDraw.Draw(mask)
        if spacing:
            # letter-spaced titles: lay out glyph by glyph around the anchor
            widths = [f.getlength(ch) / SS for ch in s]
            total = sum(widths) + spacing * (len(s) - 1)
            cx = x - total / 2 if anchor[0] == 'm' else x
            for ch, w in zip(s, widths):
                md.text(((cx + w / 2) * SS, y * SS), ch, font=f, fill=255, anchor='m' + anchor[1])
                cx += w + spacing
        else:
            md.text((x * SS, y * SS), s, font=f, fill=255, anchor=anchor)
        if alpha < 255:
            mask = mask.point(lambda v: v * alpha // 255)
        self.img.paste(color, mask=mask)

    def vgrad(self, y0, y1, top, bottom):
        for y in range(int(y0 * SS), int(y1 * SS)):
            self.d.line([(0, y), (W * SS, y)], fill=mix(top, bottom, (y / SS - y0) / max(1, y1 - y0)))

    def finish(self):
        return self.img.resize((W, H), Image.LANCZOS)


def karst_range(seed, count, spread, base_y, height, width):
    """Rounded steep peaks: [(cx, w, h, jitter[])]. Deterministic so every frame agrees."""
    rng = np.random.default_rng(seed)
    peaks = []
    for i in range(count):
        cx = i * spread + rng.uniform(-0.3, 0.3) * spread
        peaks.append((cx, width * rng.uniform(0.7, 1.3), height * rng.uniform(0.6, 1.15), rng.uniform(-0.06, 0.06, 11)))
    return peaks


def draw_peak(c, cx, base_y, w, h, jitter, lit, shade, alpha=255):
    pts = []
    for i in range(11):
        u = -1 + 2 * i / 10
        top = (1 - abs(u) ** 2.6) ** 0.55  # steep sides, rounded crown — 桂林 karst, not alps
        pts.append((cx + u * w / 2 * (1 + jitter[i]), base_y - h * top * (1 + jitter[i] * 0.6)))
    c.poly([(cx - w / 2, base_y)] + pts + [(cx + w / 2, base_y)], lit, alpha)
    # shaded right flank, low-poly style: the facet from the crown down the right side
    right = pts[5:]
    c.poly([pts[5]] + right + [(cx + w / 2, base_y), (cx + w * 0.08, base_y)], shade, alpha)


def scroll_layer(c, peaks, offset, period, base_y, lit, shade, alpha=255, reflect=None):
    for cx, w, h, j in peaks:
        x = (cx - offset) % period - w
        for shift in (0, period):
            px = x + shift - period if shift else x
            if -w < px < W + w:
                draw_peak(c, px, base_y, w, h, j, lit, shade, alpha)
                if reflect is not None:
                    pts = []
                    for i in range(11):
                        u = -1 + 2 * i / 10
                        top = (1 - abs(u) ** 2.6) ** 0.55
                        pts.append((px + u * w / 2, base_y + h * top * 0.55))
                    c.poly([(px - w / 2, base_y)] + pts + [(px + w / 2, base_y)], reflect, 70)


LAYERS = [
    (karst_range(11, 9, 170, 0, 210, 150), 1530, 0.35),
    (karst_range(12, 8, 200, 0, 190, 170), 1600, 0.6),
    (karst_range(13, 7, 230, 0, 170, 190), 1610, 1.0),
    (karst_range(14, 6, 280, 0, 150, 230), 1680, 1.6),
]


def landscape(c, t, horizon=330, dusk=0.0, speed=18.0, sun=True):
    sky_top = mix(ZENITH, NIGHT, dusk)
    sky_low = mix(HORIZON, mix(hexc('#f0b47a'), NIGHT_LOW, max(0, dusk - 0.5) * 2), min(1, dusk * 2))
    c.vgrad(0, horizon, sky_top, sky_low)
    if sun and dusk < 0.9:
        sx, sy = 820, 110 + dusk * 200
        for r, a in ((90, 30), (60, 60), (34, 255)):
            c.circle(sx, sy, r, mix(GLOW, hexc('#f6c28a'), dusk), round(a * (1 - dusk * 0.6)))
    colors = [(FAR, mix(FAR, ZENITH, 0.35)), (mix(FAR, MID, 0.5), MID), (MID, mix(MID, DEEP, 0.4)), (LIT, NEAR)]
    for i, ((peaks, period, k), (lit, shade)) in enumerate(zip(LAYERS, colors)):
        dim = 0.75 * dusk
        lit2, shade2 = mix(lit, NIGHT_LOW, dim), mix(shade, NIGHT, dim)
        base = horizon + 4 + i * 2
        scroll_layer(c, peaks, t * speed * k, period, base, lit2, shade2,
                     reflect=mix(shade2, WATER, 0.3) if i >= 2 else None)
        # mist between ranges: the 层峦叠嶂 look
        c.rect(0, base - 30 - i * 6, W, base + 2, mix(HORIZON, NIGHT_LOW, dusk), 46 - i * 8)
    water = mix(WATER, NIGHT, dusk * 0.8)
    c.rect(0, horizon + 10, W, H, water, 200)
    for k in range(18):
        y = horizon + 18 + k * 8 + (k * k % 5)
        x0 = ((k * 137 + t * (20 + k * 3)) % (W + 200)) - 100
        c.line([(x0, y), (x0 + 60 + k * 4, y)], mix(HORIZON, water, 0.4), 1.5, 90)


def raft(c, x, y, t):
    """A bamboo raft with a fisherman and his cormorant — the 漓江 postcard."""
    bob = math.sin(t * 2.2) * 1.5
    y += bob
    c.poly([(x - 70, y), (x + 70, y), (x + 62, y + 8), (x - 64, y + 8)], hexc('#8a7a4a'))
    for k in range(-6, 7):
        c.line([(x + k * 10, y), (x + k * 10 - 2, y + 8)], hexc('#6a5c36'), 1)
    c.poly([(x - 18, y), (x - 10, y - 36), (x - 2, y)], INK)  # body
    c.circle(x - 10, y - 42, 6, INK)
    c.poly([(x - 26, y - 44), (x - 10, y - 54), (x + 6, y - 44)], hexc('#c9a45a'))  # straw hat
    c.line([(x - 4, y - 30), (x + 60, y - 70)], INK, 2)  # pole
    # cormorant on the bow, shaking its head now and then
    head = math.sin(t * 5) * 3 if (t % 4) < 1 else 0
    c.poly([(x + 40, y), (x + 50, y - 16), (x + 58, y)], INK)
    c.line([(x + 50, y - 14), (x + 54, y - 26), (x + 62 + head, y - 26)], INK, 3)
    c.line([(x - 60, y + 9), (x + 60, y + 9)], mix(WATER, WHITE, 0.4), 1, 120)


def scene_landscape(t):
    """0–15 s 山水片头: 桂林山水甲天下."""
    c = Canvas()
    landscape(c, t)
    raft(c, 120 + t * 38, 392, t)
    a = window(t, 2.0, 14.0, 1.2)
    c.text(W / 2, 150, '桂林山水甲天下', 74, INK, round(220 * a), 'serif', spacing=10)
    b = window(t, 6.0, 14.0, 1.0)
    c.rect(W / 2 - 190, 212, W / 2 + 190, 254, WHITE, round(150 * b), radius=21)
    c.text(W / 2, 233, '网上桂林 · 中心广场大屏', 26, hexc('#2f5a49'), round(255 * b))
    return c


def icon_bus(c, x, y, t):
    dx = math.sin(t * 2) * 6
    c.rect(x - 90 + dx, y - 50, x + 90 + dx, y + 30, hexc('#2f8f6a'), radius=14)
    c.rect(x - 90 + dx, y - 6, x + 90 + dx, y + 2, WHITE)
    for k in range(4):
        c.rect(x - 78 + k * 40 + dx, y - 40, x - 50 + k * 40 + dx, y - 14, hexc('#cfe6ea'), radius=4)
    for wx in (-50, 50):
        c.circle(x + wx + dx, y + 32, 16, INK)
        c.circle(x + wx + dx, y + 32, 6, ROCK)
    c.text(x + dx + 70, y + 16, '11', 16, WHITE)


def icon_bike(c, x, y, t):
    spin = t * 6
    for wx in (-48, 48):
        c.circle(x + wx, y + 20, 32, INK, outline=INK, width=5)
        for k in range(3):
            a = spin + k * math.pi / 3
            c.line([(x + wx - 30 * math.cos(a), y + 20 - 30 * math.sin(a)), (x + wx + 30 * math.cos(a), y + 20 + 30 * math.sin(a))], INK, 1.5)
    c.line([(x - 48, y + 20), (x - 6, y - 24), (x + 30, y - 24), (x + 48, y + 20)], ORANGE, 7)
    c.line([(x - 6, y - 24), (x - 2, y + 20), (x - 48, y + 20)], ORANGE, 7)
    c.line([(x + 30, y - 24), (x + 26, y - 44), (x + 44, y - 46)], INK, 5)
    c.rect(x - 22, y - 38, x + 6, y - 30, INK, radius=3)


def icon_noodles(c, x, y, t):
    for k in range(3):  # steam
        ph = t * 1.6 + k * 2.1
        a = 0.5 + 0.5 * math.sin(ph)
        sx = x - 30 + k * 30
        c.line([(sx + 8 * math.sin(ph + q * 0.8), y - 50 - q * 12) for q in range(5)], WHITE, 4, round(180 * a))
    c.poly([(x - 90, y - 20), (x + 90, y - 20), (x + 60, y + 44), (x - 60, y + 44)], WHITE)
    c.rect(x - 90, y - 26, x + 90, y - 14, hexc('#c94a3a'), radius=4)
    c.poly([(x - 80, y - 20), (x + 80, y - 20), (x + 70, y - 2), (x - 70, y - 2)], hexc('#e8d9b0'))
    for k in range(6):  # 酸豆角 and peanuts on top
        c.circle(x - 55 + k * 22, y - 12 + (k % 2) * 4, 5, hexc('#7a9a3a') if k % 2 else hexc('#b5763a'))
    c.line([(x + 30, y - 70), (x + 96, y - 4)], hexc('#a57a46'), 5)
    c.line([(x + 44, y - 72), (x + 104, y - 10)], hexc('#a57a46'), 5)


def icon_chat(c, x, y, t):
    c.rect(x - 90, y - 60, x + 90, y + 30, WHITE, radius=22)
    c.poly([(x - 40, y + 28), (x - 66, y + 58), (x - 12, y + 28)], WHITE)
    for k in range(3):
        a = 0.35 + 0.65 * (math.sin(t * 5 - k * 0.9) * 0.5 + 0.5)
        c.circle(x - 40 + k * 40, y - 14, 11, hexc('#2f8f6a'), round(255 * a))


TIPS = [
    (icon_bus, '公交开通啦', '14 条桂林真实线路，到站台就能上车'),
    (icon_bike, '共享电单车', '路边扫一辆，骑遍桂林城'),
    (icon_noodles, '饿了吗？', '来碗桂林米粉，记得加酸豆角'),
    (icon_chat, '发现问题？', '在游戏里点「反馈」，我们来修'),
]


def scene_tips(t):
    """15–30 s 城市小贴士, 3.75 s each."""
    c = Canvas()
    c.vgrad(0, H, hexc('#d9ece4'), hexc('#a9d0c2'))
    for k in range(9):  # drifting low-poly mountains as wallpaper
        bx = (k * 150 - t * 12) % (W + 300) - 150
        draw_peak(c, bx, H, 200, 120 + (k % 3) * 30, np.zeros(11), hexc('#bcdccd'), hexc('#aed2c2'))
    i = min(3, int(t / 3.75))
    lt = t - i * 3.75
    icon, head, line = TIPS[i]
    slide = 1 - smooth(lt / 0.45)
    out = smooth((lt - 3.3) / 0.45)
    ox = slide * 260 - out * 260
    a = round(255 * (1 - max(slide, out)))
    c.rect(50, 34, 200, 74, hexc('#2f5a49'), radius=20)
    c.text(125, 54, '城市小贴士', 20, WHITE)
    for k in range(4):
        c.circle(W - 140 + k * 26, 54, 7, hexc('#2f5a49') if k == i else WHITE)
    c.circle(300 + ox, 260, 150, WHITE, round(a * 0.55))
    icon(c, 300 + ox, 268, t)
    c.text(520 - ox * 0.5, 210, head, 64, INK, a, 'serif', anchor='lm')
    c.text(522 - ox * 0.5, 300, line, 30, hexc('#2f5a49'), a, anchor='lm')
    return c


def elephant_hill(c, x, base, color, shade):
    """象鼻山: the elephant's back, the trunk dipping into the river and the moon-water arch between."""
    pts = [(x - 260, base), (x - 230, base - 70), (x - 170, base - 120), (x - 90, base - 140), (x - 10, base - 128),
           (x + 60, base - 104), (x + 110, base - 70), (x + 140, base - 30), (x + 150, base)]
    c.poly(pts, color)
    c.poly([(x - 90, base - 140), (x - 10, base - 128), (x + 60, base - 104), (x + 110, base - 70), (x + 150, base), (x - 20, base)], shade)
    # the arch (水月洞): cut back to water colour
    return [(x + 20, base), (x + 30, base - 48), (x + 58, base - 66), (x + 90, base - 52), (x + 104, base)]


def scene_elephant(t):
    """30–48 s 象山水月: day to night, the moon rises and sits in the arch."""
    c = Canvas()
    dusk = smooth((t - 2) / 10)
    sky_top, sky_low = mix(ZENITH, NIGHT, dusk), mix(HORIZON, mix(hexc('#f2a46e'), NIGHT_LOW, smooth((t - 7) / 5)), min(1, dusk * 1.6))
    c.vgrad(0, 340, sky_top, sky_low)
    for k in range(40):  # stars
        sa = smooth((t - 9 - (k % 5) * 0.4) / 1.5)
        if sa > 0:
            sx, sy = (k * 263) % W, (k * 97) % 250
            tw = 0.6 + 0.4 * math.sin(t * 3 + k)
            c.circle(sx, sy, 1.6, WHITE, round(255 * sa * tw))
    moon_y = 330 - smooth((t - 6) / 9) * 230
    c.circle(760, moon_y, 30, hexc('#fff4cf'), round(255 * smooth((t - 5) / 2)))
    scroll_layer(c, LAYERS[0][0], 300, LAYERS[0][1], 344, mix(FAR, NIGHT_LOW, dusk), mix(FAR, NIGHT, dusk))
    water = mix(WATER, hexc('#13243a'), dusk)
    c.rect(0, 340, W, H, water)
    arch = elephant_hill(c, 600, 342, mix(NEAR, hexc('#1c2c2a'), dusk), mix(DEEP, hexc('#111c1c'), dusk))
    c.poly(arch, water)
    # the moon's reflection in the arch — the whole point of the view
    ma = smooth((t - 10) / 3)
    for k in range(5):
        c.line([(670 - 12 + k * 2, 330 + k * 3), (670 + 12 - k * 2, 330 + k * 3)], hexc('#fff4cf'), 2, round(200 * ma))
    for k in range(6):
        y = 380 + k * 16
        c.line([(760 - 40 + k * 5 + math.sin(t * 2 + k) * 6, y), (760 + 40 - k * 5 + math.sin(t * 2 + k) * 6, y)], hexc('#fff4cf'), 2, round(120 * smooth((t - 6) / 3)))
    a = window(t, 1.5, 17.0, 1.0)
    c.text(230, 120, '象山水月', 70, mix(INK, WHITE, dusk), round(240 * a), 'serif', spacing=12)
    c.text(230, 190, '夜里也来逛逛', 28, mix(hexc('#2f5a49'), hexc('#cfe0e8'), dusk), round(240 * window(t, 4, 17, 1)))
    return c


def dancer(c, x, y, t, phase, jacket):
    beat = (t / BEAT + phase) % 1
    hop = abs(math.sin(beat * math.pi)) * 10
    sway = math.sin((t / BEAT + phase) * math.pi) * 0.5
    y -= hop
    c.line([(x, y - 40), (x - 10 - sway * 6, y), (x - 12, y + 6)], hexc('#55708f'), 6)
    c.line([(x, y - 40), (x + 10 + sway * 6, y), (x + 12, y + 6)], hexc('#55708f'), 6)
    c.poly([(x - 12, y - 78), (x + 12, y - 78), (x + 14, y - 40), (x - 14, y - 40)], jacket)
    arm = math.sin((t / BEAT + phase) * math.pi) * 28
    c.line([(x - 12, y - 74), (x - 28, y - 60 - arm), (x - 30, y - 80 - arm)], jacket, 5)
    c.line([(x + 12, y - 74), (x + 28, y - 60 + arm), (x + 30, y - 80 + arm)], jacket, 5)
    c.circle(x, y - 90, 10, hexc('#e9c9a6'))
    c.poly([(x - 11, y - 94), (x + 11, y - 94), (x + 8, y - 102), (x - 8, y - 102)], INK)


def scene_dance(t):
    """48–60 s 音乐喷泉 · 广场舞: jets and dancers on the beat."""
    c = Canvas()
    c.vgrad(0, H, hexc('#1a2a48'), hexc('#3a4f78'))
    for k in range(6):  # floodlight beams from the two masts
        a = 0.5 + 0.5 * math.sin(t * 0.8 + k)
        x0 = 120 if k < 3 else W - 120
        c.poly([(x0, 40), (x0 + (k % 3 - 1) * 260 + math.sin(t + k) * 40, 400), (x0 + (k % 3 - 1) * 260 + 80 + math.sin(t + k) * 40, 400)], hexc('#fff0c8'), round(24 * a))
    c.rect(0, 370, W, H, hexc('#5d5f66'))
    for k in range(12):  # granite inlay rings
        c.line([(0, 380 + k * 9), (W, 380 + k * 9)], hexc('#6d7078'), 1)
    beat_pos = t / BEAT
    for k in range(9):  # fountain jets: height pulses on the beat, colours cycle per bar
        x = 120 + k * 102
        pulse = abs(math.sin((beat_pos + k * 0.25) * math.pi))
        h = 60 + 150 * pulse
        col = [hexc('#7fd3ff'), hexc('#ffd36b'), hexc('#ff8fb0'), hexc('#9dffb8')][int(beat_pos / 4 + k) % 4]
        c.poly([(x - 6, 372), (x - 2, 372 - h), (x + 2, 372 - h), (x + 6, 372)], col, 160)
        for q in range(5):
            c.circle(x + (q - 2) * 8, 372 - h + q * 4 + 6, 4, col, 120)
    jackets = [ORANGE, RED, hexc('#e0c050'), hexc('#4aa38a'), hexc('#d86fa0'), hexc('#5b8fd8'), ORANGE]
    for k, j in enumerate(jackets):
        dancer(c, 220 + k * 105, 440 - (k % 2) * 8, t, k * 0.12, j)
    a = window(t, 0.8, 11.5, 0.8)
    c.text(W / 2, 70, '音乐喷泉 · 广场舞时间', 50, WHITE, round(240 * a), 'serif', spacing=4)
    return c


def firework(c, x, y, age, color, seed):
    rng = np.random.default_rng(seed)
    if age < 0:
        return
    if age < 0.6:  # rising trail
        c.line([(x, H - 80 - (H - 80 - y) * age / 0.6), (x, H - 60 - (H - 80 - y) * age / 0.6)], hexc('#fff0c8'), 2, 200)
        return
    k = age - 0.6
    if k > 1.8:
        return
    a = 1 - k / 1.8
    for n in range(28):
        ang = n / 28 * math.tau + rng.uniform(-0.05, 0.05)
        r = 110 * (1 - math.exp(-k * 3)) * rng.uniform(0.85, 1.1)
        px, py = x + math.cos(ang) * r, y + math.sin(ang) * r + k * k * 22
        c.circle(px, py, 3.2 * a + 1, color, round(255 * a))


def tower(c, x, base, floors, color, roof):
    for f in range(floors):
        w = 44 - f * 3.2
        y = base - f * 30
        c.rect(x - w / 2, y - 22, x + w / 2, y, color)
        c.poly([(x - w / 2 - 12, y - 22), (x + w / 2 + 12, y - 22), (x + w / 2 - 2, y - 32), (x - w / 2 + 2, y - 32)], roof)
        c.rect(x - 4, y - 18, x + 4, y - 6, hexc('#fff2b0'))
    top = base - floors * 30
    c.line([(x, top - 2), (x, top - 30)], roof, 3)


def scene_towers(t):
    """60–72 s 日月双塔 on 杉湖 with fireworks, then the brand card fades to the loop start."""
    c = Canvas()
    c.vgrad(0, 360, NIGHT, NIGHT_LOW)
    shows = [(0.3, 300, 140, GOLD), (1.5, 760, 110, hexc('#ff7a6b')), (2.7, 520, 90, hexc('#8fe3ff')),
             (4.2, 220, 120, hexc('#d8a0ff')), (5.1, 860, 150, GOLD), (6.3, 600, 100, hexc('#ff7a6b')),
             (7.4, 380, 130, hexc('#8fe3ff'))]
    for k, (start, x, y, col) in enumerate(shows):
        firework(c, x, y, t - start, col, k)
    c.rect(0, 360, W, H, hexc('#0f2034'))
    tower(c, 470, 360, 9, mix(GOLD, hexc('#b88a2a'), 0.2), hexc('#8a5a1a'))
    tower(c, 590, 360, 7, SILVER, hexc('#7a8798'))
    c.line([(470, 360), (590, 360)], hexc('#3a2a1a'), 3)
    for k in range(8):  # reflections
        y = 368 + k * 12
        wob = math.sin(t * 2.4 + k) * 5
        c.line([(456 + wob, y), (484 + wob, y)], GOLD, 3, 140 - k * 14)
        c.line([(578 - wob, y), (602 - wob, y)], SILVER, 3, 140 - k * 14)
    a = window(t, 1.0, 9.5, 0.8)
    c.text(W / 2, 80, '日月双塔 · 杉湖夜色', 46, WHITE, round(230 * a), 'serif', spacing=4)
    # brand card for the last 2.4 s, then a soft fade into the landscape opening
    b = window(t, 9.2, 12.6, 0.6)
    c.rect(0, 0, W, H, hexc('#16302a'), round(235 * b))
    c.text(W / 2, 210, '网上桂林', 84, WHITE, round(255 * b), 'serif', spacing=14)
    c.text(W / 2, 290, 'glol.rcpd.cc', 30, hexc('#9fd3c0'), round(255 * b))
    return c


SCENES = [(0.0, 15.0, scene_landscape), (15.0, 30.0, scene_tips), (30.0, 48.0, scene_elephant),
          (48.0, 60.0, scene_dance), (60.0, 72.0, scene_towers)]
XFADE = 0.6


def frame(t):
    for i, (start, end, draw) in enumerate(SCENES):
        if start <= t < end:
            img = draw(t - start).finish()
            if i > 0 and t - start < XFADE:
                prev_start, prev_end, prev = SCENES[i - 1]
                img = Image.blend(prev(t - prev_start).finish(), img, smooth((t - start) / XFADE))
            if i == 0 and t < XFADE:  # loop seam: come in from the brand card's colour
                img = Image.blend(Image.new('RGB', (W, H), hexc('#16302a')), img, smooth(t / XFADE))
            return led(img)
    raise ValueError(t)


def led(img):
    """A faint pixel grid and a little lift in the darks so it reads as an LED wall, not a poster."""
    arr = np.asarray(img).astype(np.float32)
    arr = arr * 0.94 + 10
    arr[::3, :, :] *= 0.9
    arr[:, ::3, :] *= 0.93
    return np.clip(arr, 0, 255).astype(np.uint8)


def render_frame(n):
    return frame(n / FPS).tobytes()


# ---------------------------------------------------------------- audio
NOTE = {n: i for i, n in enumerate(['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'])}


def hz(name):
    note, octave = name[:-1], int(name[-1])
    return 440.0 * 2 ** ((NOTE[note] + 12 * (octave + 1) - 69) / 12)


def pluck(f, dur, amp=0.3):
    """Guzheng-ish pluck: bright attack, fast-decaying upper partials, a touch of pitch bend."""
    n = int(dur * SR)
    t = np.arange(n) / SR
    bend = 1 + 0.004 * np.exp(-t * 18)
    out = np.zeros(n)
    for k, (gain, decay) in enumerate(((1, 2.6), (0.5, 4.5), (0.28, 7), (0.16, 10), (0.08, 14))):
        out += gain * np.sin(2 * np.pi * f * (k + 1) * bend * t) * np.exp(-t * decay)
    out *= np.minimum(1, t * 400)
    return amp * out


def tone(f, dur, amp, attack=0.02, release=0.2, shape='sine'):
    n = int(dur * SR)
    t = np.arange(n) / SR
    w = np.sin(2 * np.pi * f * t)
    if shape == 'soft':
        w = w + 0.25 * np.sin(4 * np.pi * f * t) + 0.1 * np.sin(6 * np.pi * f * t)
    env = np.minimum(1, t / attack) * np.minimum(1, (dur - t) / release)
    return amp * w * np.clip(env, 0, 1)


def noise_burst(dur, amp, decay, seed, lowpass=0.0):
    n = int(dur * SR)
    rng = np.random.default_rng(seed)
    w = rng.uniform(-1, 1, n)
    if lowpass:
        for i in range(1, n):
            w[i] = w[i - 1] + lowpass * (w[i] - w[i - 1])
    return amp * w * np.exp(-np.arange(n) / SR * decay)


def add(buf, at, sig):
    i = int(at * SR) % len(buf)
    end = min(len(buf), i + len(sig))
    buf[i:end] += sig[:end - i]
    if i + len(sig) > len(buf):  # wrap the tail into the loop's head
        buf[:i + len(sig) - len(buf)] += sig[end - i:]


# D major pentatonic: D E F# A B. Bars of four beats; '.' rests, '-' holds.
SCALE = ['D4', 'E4', 'F#4', 'A4', 'B4', 'D5', 'E5', 'F#5', 'A5']
PHRASES = [
    [5, 4, 3, '-', 2, 3, 4, '-'], [3, 2, 0, '-', 1, 2, 3, '-'],
    [5, 6, 7, 6, 5, '-', 3, 4], [3, '-', 2, 1, 0, '-', '.', '.'],
    [2, 3, 5, '-', 4, 3, 2, '-'], [1, 2, 3, 2, 1, '-', 0, '-'],
    [7, '-', 6, 5, 6, '-', 4, '-'], [5, 4, 3, 2, 0, '-', '.', '.'],
]
BASS = ['D2', 'B1', 'E2', 'A1']


def music():
    buf = np.zeros(int(LENGTH * SR))
    eighth = BEAT / 2
    for bar in range(30):
        start = bar * 4 * BEAT
        scene = next(i for i, (s, e, _) in enumerate(SCENES) if s <= start + 0.01 < e)
        root = BASS[bar % 4]
        # bass on 1 and 3; the dance and fireworks scenes get it on every beat
        for beat in range(4):
            if beat % 2 == 0 or scene in (3, 4):
                add(buf, start + beat * BEAT, tone(hz(root), BEAT * 0.9, 0.22, 0.01, 0.15, 'soft'))
        # pad: root fifth and tenth, slow swell
        for interval in (0, 7, 16):
            f = hz(root) * 2 * 2 ** (interval / 12)
            add(buf, start, tone(f, 4 * BEAT, 0.035, 0.6, 0.8, 'soft'))
        phrase = PHRASES[bar % len(PHRASES)]
        for k, step in enumerate(phrase):
            if isinstance(step, int):
                hold = 1
                while k + hold < len(phrase) and phrase[k + hold] == '-':
                    hold += 1
                amp = 0.16 if scene != 2 else 0.12
                add(buf, start + k * eighth, pluck(hz(SCALE[step]), min(2.4, hold * eighth + 0.9), amp))
        # woodblock on the off-beats, a soft kick in the dance scene
        for beat in range(4):
            add(buf, start + beat * BEAT + eighth, noise_burst(0.05, 0.05, 90, bar * 4 + beat, 0.35) + tone(1250, 0.05, 0.05, 0.001, 0.04))
            if scene == 3:
                n = int(0.18 * SR)
                tt = np.arange(n) / SR
                add(buf, start + beat * BEAT, 0.35 * np.sin(2 * np.pi * (50 + 90 * np.exp(-tt * 30)) * tt) * np.exp(-tt * 18))
    fireworks = [(0.3, 0), (1.5, 1), (2.7, 2), (4.2, 3), (5.1, 4), (6.3, 5), (7.4, 6)]
    for start, seed in fireworks:
        add(buf, 60.0 + start + 0.6, noise_burst(1.2, 0.16, 5, 100 + seed, 0.12))
    # gentle limiter + normalise
    buf = np.tanh(buf * 1.4) / np.tanh(1.4)
    buf *= 0.82 / max(1e-6, np.max(np.abs(buf)))
    return buf


def write_wav(path, mono):
    pcm = (np.clip(mono, -1, 1) * 32767).astype('<i2')
    with wave.open(str(path), 'wb') as f:
        f.setnchannels(1)
        f.setsampwidth(2)
        f.setframerate(SR)
        f.writeframes(pcm.tobytes())


def encode(frames_cmd_input, wav, out, scale, crf, maxrate):
    vf = f'scale={scale}:flags=lanczos' if scale else 'null'
    cmd = ['ffmpeg', '-y', '-loglevel', 'error', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', f'{W}x{H}', '-r', str(FPS), '-i', '-',
           '-i', str(wav), '-vf', vf, '-c:v', 'libx264', '-profile:v', 'main', '-preset', 'slow', '-crf', str(crf),
           '-maxrate', maxrate, '-bufsize', maxrate, '-g', str(FPS * 2), '-pix_fmt', 'yuv420p',
           '-c:a', 'aac', '-b:a', '64k', '-ac', '1', '-shortest', '-movflags', '+faststart', str(out)]
    return subprocess.Popen(cmd, stdin=subprocess.PIPE)


# Single programmes an admin can pick on their own: name -> SCENES index.
CLIPS = {'elephant': 2, 'dance': 3}


def render_clip_frame(job):
    """One programme on its own: no crossfade from its neighbour, fading through the brand colour at the loop seam."""
    index, n = job
    start, end, draw = SCENES[index]
    t = n / FPS
    k = smooth(min(t, end - start - t) / 0.4)
    return led(Image.blend(Image.new('RGB', (W, H), hexc('#16302a')), draw(t).finish(), k)).tobytes()


def produce(pool, name, audio, render, jobs):
    wav = OUT / f'{name}.tmp.wav'
    write_wav(wav, audio)
    outs = [encode(None, wav, OUT / f'{name}.mp4', None, 26, '900k'),
            encode(None, wav, OUT / f'{name}-lo.mp4', '528:240', 27, '320k')]
    for data in pool.imap(render, jobs, chunksize=8):
        for p in outs:
            p.stdin.write(data)
    for p in outs:
        p.stdin.close()
        if p.wait():
            sys.exit('ffmpeg failed')
    wav.unlink()


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--still', type=float)
    ap.add_argument('--jobs', type=int, default=4)
    ap.add_argument('--only', choices=['loop', *CLIPS], help='regenerate one file')
    args = ap.parse_args()
    if args.still is not None:
        Image.fromarray(frame(args.still)).save(f'square-screen-{args.still:g}.png')
        return
    OUT.mkdir(parents=True, exist_ok=True)
    score = music()
    with Pool(args.jobs) as pool:
        if args.only in (None, 'loop'):
            produce(pool, 'loop', score, render_frame, range(int(LENGTH * FPS)))
        for name, index in CLIPS.items():
            if args.only not in (None, name):
                continue
            start, end, _ = SCENES[index]
            audio = score[int(start * SR):int(end * SR)].copy()
            ramp = np.linspace(0, 1, int(0.25 * SR))
            audio[:len(ramp)] *= ramp
            audio[-len(ramp):] *= ramp[::-1]
            produce(pool, name, audio, render_clip_frame, [(index, n) for n in range(round((end - start) * FPS))])


if __name__ == '__main__':
    main()
