"""Original background music for the arrival film (IDOK-904): ~100 BPM light electronic / city pop.

Everything is synthesised here from oscillators and noise (no samples, no third-party material), so the result is ours
to ship. Electric piano (2-operator FM), detuned-saw pad, synth bass, drum machine, a soft lead and a send reverb.

    uv run --with numpy --with scipy python scripts/intro-bgm.py [out_dir]

writes intro.wav (≈60 s film cut with an ending), loop.wav (seamless loop for the tutorial), preview.wav (first 30 s),
then encodes .ogg (Vorbis) and .mp3 next to them when ffmpeg is on PATH. Deterministic: same input, same audio.
"""
import os
import shutil
import subprocess
import sys

import numpy as np
from scipy.signal import butter, fftconvolve, sosfilt

SR = 44100
BPM = 100
BEAT = 60 / BPM
BAR = 4 * BEAT
rng = np.random.default_rng(904)


def midi(n):
    return 440.0 * 2 ** ((n - 69) / 12)


def note(name):
    names = {'C': 0, 'C#': 1, 'Db': 1, 'D': 2, 'D#': 3, 'Eb': 3, 'E': 4, 'F': 5, 'F#': 6, 'Gb': 6, 'G': 7, 'G#': 8,
             'Ab': 8, 'A': 9, 'A#': 10, 'Bb': 10, 'B': 11}
    head = name[:-1]
    return 12 * (int(name[-1]) + 1) + names[head]


def lp(x, cut, order=2):
    return sosfilt(butter(order, cut, 'low', fs=SR, output='sos'), x)


def hp(x, cut, order=2):
    return sosfilt(butter(order, cut, 'high', fs=SR, output='sos'), x)


def bp(x, lo, hi, order=2):
    return sosfilt(butter(order, [lo, hi], 'band', fs=SR, output='sos'), x)


def env(n, a, d, s, r, hold):
    """ADSR in seconds; `hold` is the gate length. Returns n samples."""
    t = np.arange(n) / SR
    e = np.where(t < a, t / max(a, 1e-4), s + (1 - s) * np.exp(-(t - a) / max(d, 1e-4)))
    rel = np.clip((t - hold) / max(r, 1e-4), 0, None)
    return e * np.where(t > hold, np.exp(-4 * rel), 1)


class Track:
    def __init__(self, seconds):
        self.n = int(seconds * SR)
        self.l = np.zeros(self.n)
        self.r = np.zeros(self.n)

    def add(self, start, sig, pan=0.0, gain=1.0):
        i = int(start * SR)
        if i >= self.n:
            return
        sig = sig[: self.n - i] * gain
        self.l[i:i + len(sig)] += sig * np.sqrt(0.5 * (1 - pan))
        self.r[i:i + len(sig)] += sig * np.sqrt(0.5 * (1 + pan))

    @property
    def stereo(self):
        return np.stack([self.l, self.r])


# ---------------------------------------------------------------- instruments

def epiano(freq, hold, vel=1.0):
    """Two-operator FM electric piano: bright bark on the attack, mellow sustain, slight tine."""
    dur = hold + 1.2
    n = int(dur * SR)
    t = np.arange(n) / SR
    index = 2.2 * np.exp(-t * 6) + 0.5
    mod = np.sin(2 * np.pi * freq * t) * index
    body = np.sin(2 * np.pi * freq * t + mod)
    tine = np.sin(2 * np.pi * freq * 14 * t) * np.exp(-t * 40) * 0.12
    e = env(n, 0.003, 1.3, 0.25, 0.35, hold)
    trem = 1 + 0.12 * np.sin(2 * np.pi * 4.6 * t)
    return (body + tine) * e * trem * vel * 0.22


def saw(freq, t):
    phase = (freq * t) % 1.0
    return 2 * phase - 1


def pad(freqs, hold):
    dur = hold + 1.5
    n = int(dur * SR)
    t = np.arange(n) / SR
    out = np.zeros(n)
    for f in freqs:
        for cents in (-9, 0, 8):
            out += saw(f * 2 ** (cents / 1200), t + rng.random())
    out = lp(out, 2400, 2)
    e = env(n, 0.6, 1.0, 0.85, 1.2, hold)
    return out * e * 0.03


def bass(freq, hold, vel=1.0):
    n = int((hold + 0.15) * SR)
    t = np.arange(n) / SR
    sub = np.sin(2 * np.pi * freq * t)
    edge = lp(saw(freq, t), 900 + 1800 * 1, 2) * 0.35
    e = env(n, 0.004, 0.25, 0.65, 0.06, hold)
    return np.tanh((sub + edge) * 1.4) * e * vel * 0.34


def lead(freq, hold, vel=1.0):
    n = int((hold + 0.6) * SR)
    t = np.arange(n) / SR
    vib = 1 + 0.004 * np.sin(2 * np.pi * 5.2 * t) * np.clip((t - 0.25) * 3, 0, 1)
    ph = 2 * np.pi * np.cumsum(freq * vib) / SR
    tone = np.sin(ph) + 0.28 * np.sin(2 * ph) + 0.12 * np.sin(3 * ph)
    e = env(n, 0.02, 0.4, 0.7, 0.25, hold)
    return tone * e * vel * 0.10


def bell(freq, vel=1.0):
    n = int(2.0 * SR)
    t = np.arange(n) / SR
    mod = np.sin(2 * np.pi * freq * 3.5 * t) * 2.2 * np.exp(-t * 3)
    return np.sin(2 * np.pi * freq * t + mod) * np.exp(-t * 2.2) * vel * 0.06


def kick():
    n = int(0.45 * SR)
    t = np.arange(n) / SR
    f = 52 + 90 * np.exp(-t * 32)
    body = np.sin(2 * np.pi * np.cumsum(f) / SR) * np.exp(-t * 7.5)
    click = hp(rng.standard_normal(n), 3000) * np.exp(-t * 300) * 0.25
    return np.tanh((body + click) * 1.6) * 0.55


def snare():
    n = int(0.35 * SR)
    t = np.arange(n) / SR
    noise = bp(rng.standard_normal(n), 1400, 7000) * np.exp(-t * 18)
    tone = np.sin(2 * np.pi * 190 * t) * np.exp(-t * 28)
    return (noise * 0.55 + tone * 0.5) * 0.42


def clap():
    n = int(0.3 * SR)
    t = np.arange(n) / SR
    burst = np.zeros(n)
    for k, off in enumerate((0, 0.009, 0.019)):
        i = int(off * SR)
        burst[i:] += np.exp(-(t[: n - i]) * (90 if k < 2 else 22))
    return bp(rng.standard_normal(n), 900, 5000) * burst * 0.22


def hat(open_=False):
    n = int((0.32 if open_ else 0.06) * SR)
    t = np.arange(n) / SR
    metal = sum(np.sign(np.sin(2 * np.pi * f * t)) for f in (3135, 4186, 5274, 6271, 7040, 8372))
    sig = hp(metal * 0.3 + rng.standard_normal(n), 7000)
    return sig * np.exp(-t * (11 if open_ else 70)) * (0.07 if open_ else 0.055)


def shaker():
    n = int(0.08 * SR)
    t = np.arange(n) / SR
    return hp(rng.standard_normal(n), 5000) * np.sin(np.pi * np.clip(t / 0.08, 0, 1)) * 0.035


def riser(seconds):
    n = int(seconds * SR)
    t = np.arange(n) / SR
    noise = rng.standard_normal(n)
    out = np.zeros(n)
    chunks = 24
    for c in range(chunks):
        a, b = c * n // chunks, (c + 1) * n // chunks
        cut = 400 * (12000 / 400) ** (c / chunks)
        out[a:b] = lp(noise[a:b], min(cut, 18000), 2)
    return out * (t / seconds) ** 2 * 0.12


def reverb(stereo, seconds=2.6, wet=0.22):
    n = int(seconds * SR)
    t = np.arange(n) / SR
    out = []
    for ch in range(2):
        ir = rng.standard_normal(n) * np.exp(-t * 6.9 / seconds)
        ir = lp(ir, 6000, 1)
        ir[: int(0.012 * SR)] = 0
        ir /= np.sqrt(np.sum(ir ** 2))
        out.append(fftconvolve(stereo[ch], ir)[: stereo.shape[1]])
    return np.stack(out) * wet


# ---------------------------------------------------------------- harmony

# One chord per bar; chords are (bass root, voicing). Key of C, city-pop major sevenths and ninths.
CHORDS = {
    'Fmaj9': ('F2', ['A3', 'C4', 'E4', 'G4']),
    'Em7': ('E2', ['G3', 'B3', 'D4', 'E4']),
    'Am9': ('A2', ['G3', 'B3', 'C4', 'E4']),
    'Dm9': ('D2', ['F3', 'A3', 'C4', 'E4']),
    'G13': ('G2', ['F3', 'A3', 'B3', 'E4']),
    'Cmaj9': ('C3', ['E3', 'G3', 'B3', 'D4']),
    'Bbmaj7': ('Bb1', ['A3', 'D4', 'F4']),
    'Gsus': ('G2', ['F3', 'A3', 'C4', 'D4']),
}
VERSE = ['Fmaj9', 'Em7', 'Dm9', 'Cmaj9', 'Fmaj9', 'Em7', 'Am9', 'Gsus']
CHORUS = ['Fmaj9', 'G13', 'Em7', 'Am9', 'Dm9', 'G13', 'Cmaj9', 'Bbmaj7']

# Lead melody for the chorus: (bar, beat, length in beats, note).
HOOK = [
    (0, 0, 1.5, 'E5'), (0, 1.5, 0.5, 'D5'), (0, 2, 1, 'C5'), (0, 3, 1, 'A4'),
    (1, 0, 1.5, 'B4'), (1, 1.5, 0.5, 'C5'), (1, 2, 2, 'D5'),
    (2, 0, 1.5, 'G5'), (2, 1.5, 0.5, 'E5'), (2, 2, 1, 'D5'), (2, 3, 1, 'B4'),
    (3, 0, 3, 'C5'), (3, 3, 0.5, 'A4'), (3, 3.5, 0.5, 'C5'),
    (4, 0, 1.5, 'F5'), (4, 1.5, 0.5, 'E5'), (4, 2, 1, 'D5'), (4, 3, 1, 'C5'),
    (5, 0, 1.5, 'D5'), (5, 1.5, 0.5, 'E5'), (5, 2, 2, 'F5'),
    (6, 0, 1, 'E5'), (6, 1, 1, 'G5'), (6, 2, 2, 'B5'),
    (7, 0, 3, 'A5'),
]

# Electric piano comping inside one bar: (beat, length, velocity).
COMP = [(0, 1.2, 1.0), (1.5, 0.4, 0.7), (2.5, 0.9, 0.85), (3.5, 0.45, 0.65)]
# Bass pattern: (beat, length, interval in semitones above root, velocity).
BASS = [(0, 0.7, 0, 1.0), (0.75, 0.2, 12, 0.6), (1.5, 0.45, 0, 0.8), (2, 0.4, 7, 0.75), (2.5, 0.7, 0, 0.9),
        (3.25, 0.2, 12, 0.55), (3.5, 0.45, 10, 0.7)]


def swing(beat_pos):
    """Light 16th swing so the groove breathes."""
    sixteenth = round(beat_pos * 4)
    return beat_pos * BEAT + (0.018 if sixteenth % 2 == 1 else 0.0)


def bar_chord(t, name, keys, pad_on=True, comp=True, sustain=False):
    root, voicing = CHORDS[name]
    if pad_on:
        keys['pad'].add(t, pad([midi(note(v)) for v in voicing], BAR * 0.98), pan=0)
    if sustain:
        for i, v in enumerate(voicing):
            keys['ep'].add(t + i * 0.012, epiano(midi(note(v)), BAR * 0.95, 0.8), pan=-0.25 + 0.15 * i)
    elif comp:
        for beat, length, vel in COMP:
            for i, v in enumerate(voicing):
                keys['ep'].add(t + swing(beat) + i * 0.006, epiano(midi(note(v)), length * BEAT, vel),
                               pan=-0.25 + 0.15 * i)


def bar_bass(t, name, tr, vel=1.0, simple=False):
    root = note(CHORDS[name][0])
    pattern = [(0, 1.8, 0, 1.0), (2, 1.8, 0, 0.8)] if simple else BASS
    for beat, length, interval, v in pattern:
        tr.add(t + swing(beat), bass(midi(root + interval), length * BEAT, v * vel))


def bar_drums(t, tr, kind='full', fill=False):
    k, s, c, h, ho, sh = kick(), snare(), clap(), hat(), hat(True), shaker()
    if kind in ('full', 'half'):
        kicks = [0, 1.75, 2.5] if kind == 'full' else [0, 2.5]
        for b in kicks:
            tr.add(t + swing(b), k)
        snares = [1, 3] if kind == 'full' else [3]
        for b in snares:
            tr.add(t + swing(b), s, pan=0.05)
            tr.add(t + swing(b), c, pan=-0.1)
        for i in range(16):
            b = i / 4
            if i % 4 == 2:
                tr.add(t + swing(b), ho, pan=0.3)
            else:
                tr.add(t + swing(b), h, pan=0.3, gain=1.0 if i % 2 == 0 else 0.6)
        if fill:
            for i, b in enumerate((3, 3.25, 3.5, 3.75)):
                tr.add(t + swing(b), s, pan=-0.2 + 0.13 * i, gain=0.45 + 0.15 * i)
    elif kind == 'shaker':
        for i in range(16):
            tr.add(t + swing(i / 4), sh, pan=-0.35, gain=1.0 if i % 2 else 0.6)


def bar_hook(t, bar, tr, gain=1.0):
    for b, beat, length, n in HOOK:
        if b == bar:
            tr.add(t + swing(beat), lead(midi(note(n)), length * BEAT * 0.92), pan=0.12, gain=gain)


# ---------------------------------------------------------------- arrangement

def render(plan, seconds, wrap=False):
    """plan: list of bar dicts. With wrap=True the plan is played twice and the second pass is returned, so reverb
    and release tails from the end of the loop sit under its start and the file loops without a seam."""
    passes = 2 if wrap else 1
    span = len(plan) * BAR
    total = span * passes + (0 if wrap else 0) + (seconds - span if not wrap else 0)
    tracks = {name: Track(total + 3) for name in ('ep', 'pad', 'bass', 'drums', 'lead', 'fx')}
    for p in range(passes):
        for i, bar in enumerate(plan):
            t = p * span + i * BAR
            chord = bar['chord']
            bar_chord(t, chord, tracks, pad_on=bar.get('pad', True), comp=bar.get('comp', True),
                      sustain=bar.get('sustain', False))
            if bar.get('bass'):
                bar_bass(t, chord, tracks['bass'], simple=bar.get('bass') == 'simple')
            if bar.get('drums'):
                bar_drums(t, tracks['drums'], bar['drums'], fill=bar.get('fill', False))
            if 'hook' in bar:
                bar_hook(t, bar['hook'], tracks['lead'], bar.get('hook_gain', 1.0))
            if bar.get('bell'):
                root = note(CHORDS[chord][1][-1]) + 12
                for b, off in enumerate((0, 1.5, 3)):
                    tracks['fx'].add(t + off * BEAT, bell(midi(root + (0, 3, 7)[b] - 3)), pan=0.4 - 0.4 * b)
            if bar.get('riser'):
                tracks['fx'].add(t, riser(BAR), pan=0)
    # Sidechain: duck pad and keys a little on every kick of bars with drums.
    duck = np.ones(tracks['pad'].n)
    for p in range(passes):
        for i, bar in enumerate(plan):
            if bar.get('drums') not in ('full', 'half'):
                continue
            t0 = p * span + i * BAR
            for b in ([0, 1.75, 2.5] if bar['drums'] == 'full' else [0, 2.5]):
                a = int((t0 + swing(b)) * SR)
                m = int(0.22 * SR)
                curve = 1 - 0.35 * np.exp(-np.arange(m) / SR * 14)
                duck[a:a + m] = np.minimum(duck[a:a + m], curve[: max(0, min(m, len(duck) - a))])
    mix = np.zeros((2, tracks['pad'].n))
    gains = {'ep': 1.0, 'pad': 0.9, 'bass': 0.75, 'drums': 1.1, 'lead': 1.4, 'fx': 1.0}
    for name, tr in tracks.items():
        sig = tr.stereo
        if name in ('pad', 'ep'):
            sig = sig * duck
        mix += sig * gains[name]
    send = tracks['ep'].stereo * 0.8 + tracks['pad'].stereo + tracks['lead'].stereo * 1.2 + tracks['fx'].stereo + \
        tracks['drums'].stereo * 0.15
    mix += reverb(send)
    mix = hp(mix, 38, 2)
    mix = mix - 0.25 * lp(mix, 260, 1) + 0.35 * hp(mix, 3500, 1)  # tilt: less mud, more air
    if wrap:
        a = int(span * SR)
        mix = mix[:, a:a + int(span * SR)]
    else:
        mix = mix[:, : int(seconds * SR)]
    # Master: gentle glue compression via tanh, then normalise to -1 dBFS.
    mix = np.tanh(mix * 1.3) / np.tanh(1.3)
    mix *= 10 ** (-1 / 20) / np.max(np.abs(mix))
    return mix


def film_plan():
    """≈60 s for the arrival film: 24 bars at 100 BPM = 57.6 s, then the last chord rings out."""
    plan = []
    # 1–4: sky. Pad and sustained piano only, bells answering.
    for i, c in enumerate(['Fmaj9', 'Em7', 'Dm9', 'Cmaj9']):
        plan.append(dict(chord=c, comp=False, sustain=True, bell=i % 2 == 0, riser=i == 3))
    # 5–12: the city and the cabin. Groove comes in, half-time first.
    for i, c in enumerate(VERSE):
        plan.append(dict(chord=c, bass='simple' if i < 2 else True, drums='shaker' if i < 2 else 'full',
                         fill=i == 7, riser=i == 7))
    # 13–20: approach and touchdown. Full chorus with the hook.
    for i, c in enumerate(CHORUS):
        plan.append(dict(chord=c, bass=True, drums='full', hook=i, fill=i == 7))
    # 21–24: terminal and hand-over. Thin back out, end on Cmaj9.
    for i, c in enumerate(['Fmaj9', 'G13', 'Am9', 'Cmaj9']):
        last = i == 3
        plan.append(dict(chord=c, bass=None if last else 'simple', drums=None if last else 'half', sustain=last,
                         comp=not last, bell=last))
    return plan


def loop_plan():
    """Quieter 16-bar loop (38.4 s) for the tutorial: no lead, half-time drums, verse harmony."""
    plan = []
    for i, c in enumerate(VERSE + VERSE):
        plan.append(dict(chord=c, bass='simple' if i % 8 < 4 else True, drums='shaker' if i < 4 else 'half',
                         bell=i in (0, 8)))
    return plan


def write_wav(path, stereo):
    import wave
    data = (np.clip(stereo.T, -1, 1) * 32767).astype('<i2')
    with wave.open(path, 'wb') as w:
        w.setnchannels(2)
        w.setsampwidth(2)
        w.setframerate(SR)
        w.writeframes(data.tobytes())


def encode(path):
    if not shutil.which('ffmpeg'):
        return
    base = path[:-4]
    subprocess.run(['ffmpeg', '-y', '-loglevel', 'error', '-i', path, '-c:a', 'libvorbis', '-q:a', '3', base + '.ogg'],
                   check=True)
    subprocess.run(['ffmpeg', '-y', '-loglevel', 'error', '-i', path, '-c:a', 'libmp3lame', '-b:a', '112k',
                    base + '.mp3'], check=True)


if __name__ == '__main__':
    out = sys.argv[1] if len(sys.argv) > 1 else 'public/audio/intro'
    os.makedirs(out, exist_ok=True)
    film = render(film_plan(), 24 * BAR + 3.0)
    film[:, -int(2.0 * SR):] *= np.linspace(1, 0, int(2.0 * SR)) ** 2
    write_wav(f'{out}/intro.wav', film)
    write_wav(f'{out}/preview.wav', film[:, : 30 * SR] * np.r_[np.ones(28 * SR), np.linspace(1, 0, 2 * SR)])
    loop = render(loop_plan(), 0, wrap=True) * 0.85
    write_wav(f'{out}/loop.wav', loop)
    for name in ('intro', 'loop', 'preview'):
        encode(f'{out}/{name}.wav')
    print('film', film.shape[1] / SR, 's · loop', loop.shape[1] / SR, 's')
