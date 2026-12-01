import { createDrinkMasterChain, createDrinkNoiseBuffer } from './synth.ts'

export const DRINK_BGM_TEMPO_BPM = 116
export const DRINK_BGM_BEAT_SEC = 60 / DRINK_BGM_TEMPO_BPM
export const DRINK_BGM_BAR_SEC = DRINK_BGM_BEAT_SEC * 4
export const DRINK_BGM_LOOP_BARS = 8
export const DRINK_BGM_THEME_ID = 'oh_susanna_mixue'

export interface DrinksBgmNote {
  readonly beat: number
  readonly freq: number
  readonly dur: number
  readonly accent?: number
}

export interface DrinksBgmStats {
  supported: boolean
  playing: boolean
  muted: boolean
  insideShop: boolean
  volume: number
  distanceM: number
  attenuation: number
  fadeLevel: number
  targetFadeLevel: number
  effectiveLevel: number
  barsScheduled: number
  beatPhase: number
}

export interface DrinksBgmController {
  start(): boolean
  stop(): void
  step(dtSec: number): void
  setMuted(muted: boolean): void
  isMuted(): boolean
  isPlaying(): boolean
  setVolume(volume: number): void
  setDistance(distanceM: number): void
  setShopPresence(insideShop: boolean, fadeDurationSec?: number): void
  setFadeTarget(targetLevel: number, fadeDurationSec?: number): void
  /** 0..1 position inside current 116 BPM beat (0 = on-beat downstroke). */
  getBeatPhase(): number
  getStats(): DrinksBgmStats
  dispose(): void
}

const RIDE_SOUND_STORAGE_KEY = 'glol.rideSoundMuted'
const RIDE_SOUND_EVENT = 'glol:ride-sound'

function readSharedMuted(): boolean {
  if (typeof window === 'undefined') return false
  try {
    return localStorage.getItem(RIDE_SOUND_STORAGE_KEY) === '1'
  } catch {
    return false
  }
}

function getAudioContextCtor(): typeof AudioContext | null {
  if (typeof window === 'undefined') return null
  const w = window as unknown as {
    AudioContext?: typeof AudioContext
    webkitAudioContext?: typeof AudioContext
  }
  return w.AudioContext ?? w.webkitAudioContext ?? null
}

// 十二平均律音高（C 大调，明亮欢快马林巴/木琴音区）
const N = Object.freeze({
  C3: 130.81,
  D3: 146.83,
  F3: 174.61,
  G3: 196.0,
  B3: 246.94,
  C4: 261.63,
  D4: 293.66,
  E4: 329.63,
  F4: 349.23,
  G4: 392.0,
  A4: 440.0,
  B4: 493.88,
  C5: 523.25,
  D5: 587.33,
  E5: 659.25,
  F5: 698.46,
  G5: 783.99,
  A5: 880.0,
})

const HOOK_BAR: readonly DrinksBgmNote[] = Object.freeze([
  // 「你 爱 我，我 爱 你，蜜 雪...」: 3 5 5·6 | 5 3 1·2
  { beat: 0.0, freq: N.E5, dur: 0.21, accent: 1.08 },
  { beat: 0.5, freq: N.G5, dur: 0.21, accent: 1.0 },
  { beat: 1.0, freq: N.G5, dur: 0.34, accent: 1.1 },
  { beat: 1.75, freq: N.A5, dur: 0.13, accent: 0.96 },
  { beat: 2.0, freq: N.G5, dur: 0.21, accent: 1.06 },
  { beat: 2.5, freq: N.E5, dur: 0.21, accent: 0.98 },
  { beat: 3.0, freq: N.C5, dur: 0.33, accent: 1.02 },
  { beat: 3.75, freq: N.D5, dur: 0.13, accent: 0.94 },
])

/**
 * 8 小节蜜雪主题曲循环（源于 1848 年公有领域民谣《Oh! Susanna》经典主副歌编曲，116 BPM C 大调）：
 * - 小节 0–1：主歌 A1「你爱我，我爱你，蜜雪冰城甜蜜蜜」（属和弦半终止 + 上行拾音）
 * - 小节 2–3：主歌 A2「你爱我，我爱你，蜜雪冰城甜蜜蜜」（主和弦完满终止）
 * - 小节 4–5：副歌 B（F 大调明亮上扬 + 回落属和弦）
 * - 小节 6–7：主歌再现 A3（欢快收束并无痕衔接下一循环）
 * 纯程序化 Web Audio 调度（马林巴/木琴主旋律 + 轻快波尔卡反拍和弦 + 弹性贝斯 + 柔和沙锤），零版权风险。
 */
export const DRINK_BGM_MELODY_BARS: readonly (readonly DrinksBgmNote[])[] = Object.freeze([
  // Bar 0: 你爱我，我爱你，蜜雪
  HOOK_BAR,
  // Bar 1: 冰城甜蜜蜜（半终止停 D5）+ 欢快拾音 C5-D5
  Object.freeze([
    { beat: 0.0, freq: N.E5, dur: 0.21, accent: 1.05 },
    { beat: 0.5, freq: N.E5, dur: 0.21, accent: 1.0 },
    { beat: 1.0, freq: N.D5, dur: 0.21, accent: 1.02 },
    { beat: 1.5, freq: N.C5, dur: 0.21, accent: 0.98 },
    { beat: 2.0, freq: N.D5, dur: 0.62, accent: 1.08 },
    { beat: 3.5, freq: N.C5, dur: 0.12, accent: 0.88 },
    { beat: 3.75, freq: N.D5, dur: 0.12, accent: 0.92 },
  ]),
  // Bar 2: 你爱我，我爱你，蜜雪
  HOOK_BAR,
  // Bar 3: 冰城甜蜜蜜（主音 C5 落地）
  Object.freeze([
    { beat: 0.0, freq: N.E5, dur: 0.21, accent: 1.05 },
    { beat: 0.5, freq: N.E5, dur: 0.21, accent: 1.0 },
    { beat: 1.0, freq: N.D5, dur: 0.21, accent: 1.02 },
    { beat: 1.5, freq: N.D5, dur: 0.21, accent: 1.0 },
    { beat: 2.0, freq: N.C5, dur: 0.78, accent: 1.12 },
  ]),
  // Bar 4: 副歌 F 大调明亮起句（Oh! Susanna 4-4-6-6-6）
  Object.freeze([
    { beat: 0.0, freq: N.F5, dur: 0.44, accent: 1.12 },
    { beat: 1.0, freq: N.F5, dur: 0.44, accent: 1.08 },
    { beat: 2.0, freq: N.A5, dur: 0.44, accent: 1.14 },
    { beat: 3.0, freq: N.A5, dur: 0.21, accent: 1.04 },
    { beat: 3.5, freq: N.A5, dur: 0.21, accent: 1.02 },
  ]),
  // Bar 5: 副歌接句（5-5-3-1-2）+ 拾音 C5-D5
  Object.freeze([
    { beat: 0.0, freq: N.G5, dur: 0.21, accent: 1.08 },
    { beat: 0.5, freq: N.G5, dur: 0.21, accent: 1.0 },
    { beat: 1.0, freq: N.E5, dur: 0.21, accent: 1.02 },
    { beat: 1.5, freq: N.C5, dur: 0.21, accent: 0.98 },
    { beat: 2.0, freq: N.D5, dur: 0.62, accent: 1.06 },
    { beat: 3.5, freq: N.C5, dur: 0.12, accent: 0.88 },
    { beat: 3.75, freq: N.D5, dur: 0.12, accent: 0.92 },
  ]),
  // Bar 6: 你爱我，我爱你，蜜雪（再现）
  HOOK_BAR,
  // Bar 7: 冰城甜蜜蜜（完满收束 + 轻跳回环）
  Object.freeze([
    { beat: 0.0, freq: N.E5, dur: 0.21, accent: 1.05 },
    { beat: 0.5, freq: N.E5, dur: 0.21, accent: 1.0 },
    { beat: 1.0, freq: N.D5, dur: 0.21, accent: 1.02 },
    { beat: 1.5, freq: N.D5, dur: 0.21, accent: 1.0 },
    { beat: 2.0, freq: N.C5, dur: 0.68, accent: 1.12 },
    { beat: 3.5, freq: N.C5, dur: 0.12, accent: 0.86 },
    { beat: 3.75, freq: N.D5, dur: 0.12, accent: 0.9 },
  ]),
])

interface BarHarmony {
  readonly beats: readonly { readonly bass: number; readonly chord: readonly [number, number, number] }[]
}

const CHORD_C: readonly [number, number, number] = [N.C4, N.E4, N.G4]
const CHORD_F: readonly [number, number, number] = [N.F4, N.A4, N.C5]
const CHORD_G: readonly [number, number, number] = [N.B3, N.D4, N.G4]
const CHORD_G7: readonly [number, number, number] = [N.B3, N.F4, N.G4]

const BAR_HARMONY: readonly BarHarmony[] = [
  // Bar 0: C
  { beats: [{ bass: N.C3, chord: CHORD_C }, { bass: N.G3, chord: CHORD_C }, { bass: N.C3, chord: CHORD_C }, { bass: N.G3, chord: CHORD_C }] },
  // Bar 1: C -> G
  { beats: [{ bass: N.C3, chord: CHORD_C }, { bass: N.G3, chord: CHORD_C }, { bass: N.G3, chord: CHORD_G }, { bass: N.D3, chord: CHORD_G }] },
  // Bar 2: C
  { beats: [{ bass: N.C3, chord: CHORD_C }, { bass: N.G3, chord: CHORD_C }, { bass: N.C3, chord: CHORD_C }, { bass: N.G3, chord: CHORD_C }] },
  // Bar 3: C -> G7 -> C
  { beats: [{ bass: N.C3, chord: CHORD_C }, { bass: N.G3, chord: CHORD_G7 }, { bass: N.C3, chord: CHORD_C }, { bass: N.G3, chord: CHORD_C }] },
  // Bar 4: F
  { beats: [{ bass: N.F3, chord: CHORD_F }, { bass: N.C4, chord: CHORD_F }, { bass: N.F3, chord: CHORD_F }, { bass: N.C4, chord: CHORD_F }] },
  // Bar 5: C -> G
  { beats: [{ bass: N.C3, chord: CHORD_C }, { bass: N.G3, chord: CHORD_C }, { bass: N.G3, chord: CHORD_G }, { bass: N.D3, chord: CHORD_G }] },
  // Bar 6: C
  { beats: [{ bass: N.C3, chord: CHORD_C }, { bass: N.G3, chord: CHORD_C }, { bass: N.C3, chord: CHORD_C }, { bass: N.G3, chord: CHORD_C }] },
  // Bar 7: C -> G7 -> C
  { beats: [{ bass: N.C3, chord: CHORD_C }, { bass: N.G3, chord: CHORD_G7 }, { bass: N.C3, chord: CHORD_C }, { bass: N.G3, chord: CHORD_C }] },
]

function scheduleBgmTone(
  ctx: BaseAudioContext,
  dest: AudioNode,
  type: OscillatorType,
  freq: number,
  start: number,
  dur: number,
  gain: number,
  attackSec = 0.01,
): void {
  const osc = ctx.createOscillator()
  osc.type = type
  osc.frequency.setValueAtTime(freq, start)
  const g = ctx.createGain()
  g.gain.setValueAtTime(0.0001, start)
  g.gain.linearRampToValueAtTime(gain, start + Math.min(attackSec, dur * 0.25))
  g.gain.exponentialRampToValueAtTime(0.0001, start + dur)
  osc.connect(g)
  g.connect(dest)
  osc.start(start)
  osc.stop(start + dur + 0.02)
}

function scheduleSoftKick(ctx: BaseAudioContext, dest: AudioNode, start: number, gain: number): void {
  const osc = ctx.createOscillator()
  osc.type = 'sine'
  osc.frequency.setValueAtTime(118, start)
  osc.frequency.exponentialRampToValueAtTime(52, start + 0.085)
  const g = ctx.createGain()
  g.gain.setValueAtTime(0.0001, start)
  g.gain.linearRampToValueAtTime(gain, start + 0.005)
  g.gain.exponentialRampToValueAtTime(0.0001, start + 0.11)
  osc.connect(g)
  g.connect(dest)
  osc.start(start)
  osc.stop(start + 0.13)
}

export function scheduleDrinksBgmLoopBar(
  ctx: BaseAudioContext,
  dest: AudioNode,
  noiseBuf: AudioBuffer,
  barIndex: number,
  startTime: number,
  level = 1,
): number {
  const idx = ((barIndex % DRINK_BGM_LOOP_BARS) + DRINK_BGM_LOOP_BARS) % DRINK_BGM_LOOP_BARS
  const lv = Math.max(0, Math.min(1, level))
  if (lv <= 0.005) return DRINK_BGM_BAR_SEC

  // 1) 主旋律：明亮清脆的马林巴 + 钢片琴泛音，突出跳动感与辨识度
  const melody = DRINK_BGM_MELODY_BARS[idx]!
  for (const n of melody) {
    const t = startTime + n.beat * DRINK_BGM_BEAT_SEC
    const acc = n.accent ?? 1
    scheduleBgmTone(ctx, dest, 'triangle', n.freq, t, n.dur, 0.19 * acc * lv, 0.007)
    scheduleBgmTone(ctx, dest, 'sine', n.freq * 2, t, Math.min(0.14, n.dur * 0.55), 0.055 * acc * lv, 0.004)
    scheduleBgmTone(ctx, dest, 'sine', n.freq * 3, t, Math.min(0.06, n.dur * 0.25), 0.016 * acc * lv, 0.003)
  }

  // 2) 欢快波尔卡伴奏：正拍弹性贝斯 + 轻底鼓，反拍清脆三和弦拨奏 + 柔和沙锤
  const harmony = BAR_HARMONY[idx]!
  for (let b = 0; b < 4; b++) {
    const step = harmony.beats[b]!
    const t = startTime + b * DRINK_BGM_BEAT_SEC
    const offT = t + 0.5 * DRINK_BGM_BEAT_SEC

    // 弹性贝斯（正拍）
    scheduleBgmTone(ctx, dest, 'sine', step.bass, t, DRINK_BGM_BEAT_SEC * 0.48, 0.15 * lv, 0.008)
    scheduleBgmTone(ctx, dest, 'triangle', step.bass * 2, t, DRINK_BGM_BEAT_SEC * 0.28, 0.032 * lv, 0.006)
    if (b === 0 || b === 2) {
      scheduleSoftKick(ctx, dest, t, 0.085 * lv)
    }

    // 反拍伴奏三和弦（oom-pah 欢快跳动）
    for (const cf of step.chord) {
      scheduleBgmTone(ctx, dest, 'triangle', cf, offT, 0.13, 0.036 * lv, 0.006)
    }

    // 反拍柔和沙锤
    const sh = ctx.createBufferSource()
    sh.buffer = noiseBuf
    sh.loop = true
    const hp = ctx.createBiquadFilter()
    hp.type = 'highpass'
    hp.frequency.value = 5000
    const sg = ctx.createGain()
    sg.gain.setValueAtTime(0.0001, offT)
    sg.gain.linearRampToValueAtTime(0.028 * lv, offT + 0.006)
    sg.gain.exponentialRampToValueAtTime(0.0001, offT + 0.05)
    sh.connect(hp)
    hp.connect(sg)
    sg.connect(dest)
    sh.start(offT, (b * 0.25) % 1)
    sh.stop(offT + 0.065)
  }

  return DRINK_BGM_BAR_SEC
}

export function computeBgmDistanceAttenuation(distanceM: number): number {
  if (!Number.isFinite(distanceM) || distanceM < 0) return 0
  if (distanceM <= 8) return 1
  if (distanceM >= 26) return 0
  return Math.max(0, Math.min(1, 1 - (distanceM - 8) / 18))
}

export function createDrinksBgmController(opts?: {
  muted?: boolean
  volume?: number
  syncRidePref?: boolean
}): DrinksBgmController {
  const syncRidePref = opts?.syncRidePref ?? true
  let ctx: AudioContext | null = null
  let masterInput: GainNode | null = null
  let masterGain: GainNode | null = null
  let noiseBuf: AudioBuffer | null = null

  let muted = typeof opts?.muted === 'boolean' ? opts.muted : syncRidePref ? readSharedMuted() : false
  let volume =
    typeof opts?.volume === 'number' && Number.isFinite(opts.volume)
      ? Math.max(0, Math.min(0.65, opts.volume))
      : 0.26
  let distanceM = 0
  let attenuation = 1
  let insideShop = false
  let fadeLevel = 0
  let targetFadeLevel = 0
  let fadeDurationSec = 0.75
  let playing = false
  let disposed = false
  let nextBarIndex = 0
  let nextBarCtxTime = 0
  let barOriginCtxTime = 0
  let clockSec = 0
  let barProgressSec = 0
  let barsScheduled = 0

  function isHidden(): boolean {
    return typeof document !== 'undefined' && Boolean(document.hidden)
  }

  function computeEffectiveLevel(): number {
    if (!playing || muted || isHidden()) return 0
    return Math.max(0, Math.min(1, fadeLevel * attenuation))
  }

  function applyGain(customTauSec?: number): void {
    if (!masterGain || !ctx) return
    const effective = volume * computeEffectiveLevel()
    const tau = Math.max(0.04, Math.min(0.8, (customTauSec ?? fadeDurationSec) * 0.35))
    masterGain.gain.setTargetAtTime(effective, ctx.currentTime, tau)
  }

  function ensureAudio(): AudioContext | null {
    if (disposed || muted || isHidden()) return null
    if (!ctx) {
      const Ctor = getAudioContextCtor()
      if (!Ctor) return null
      try {
        ctx = new Ctor()
        const chain = createDrinkMasterChain(ctx, 0.0001)
        masterInput = chain.input
        masterGain = chain.master
        noiseBuf = createDrinkNoiseBuffer(ctx, 1.8)
      } catch {
        ctx = null
        return null
      }
    }
    if (ctx.state === 'suspended') {
      try {
        void ctx.resume()
      } catch {
        // wait for user gesture
      }
    }
    if (ctx.state !== 'running') return null
    applyGain()
    return ctx
  }

  function scheduleIfDue(): void {
    if (!playing || muted || isHidden()) return
    const ac = ensureAudio()
    if (!ac || !masterInput || !noiseBuf) return
    if (nextBarCtxTime < ac.currentTime + 0.05) {
      nextBarCtxTime = ac.currentTime + 0.05
      barOriginCtxTime = nextBarCtxTime
    }
    while (nextBarCtxTime < ac.currentTime + DRINK_BGM_BAR_SEC * 1.25) {
      scheduleDrinksBgmLoopBar(ac, masterInput, noiseBuf, nextBarIndex, nextBarCtxTime, 1)
      nextBarIndex = (nextBarIndex + 1) % DRINK_BGM_LOOP_BARS
      nextBarCtxTime += DRINK_BGM_BAR_SEC
      barsScheduled++
    }
  }

  function getBeatPhase(): number {
    if (ctx && ctx.state === 'running' && playing && barsScheduled > 0) {
      const rel = ctx.currentTime - barOriginCtxTime
      const mod = ((rel % DRINK_BGM_BEAT_SEC) + DRINK_BGM_BEAT_SEC) % DRINK_BGM_BEAT_SEC
      return mod / DRINK_BGM_BEAT_SEC
    }
    const mod = ((clockSec % DRINK_BGM_BEAT_SEC) + DRINK_BGM_BEAT_SEC) % DRINK_BGM_BEAT_SEC
    return mod / DRINK_BGM_BEAT_SEC
  }

  function onGestureUnlock(): void {
    if (!disposed && playing) {
      scheduleIfDue()
    }
  }

  function onRideSoundEvent(ev: Event): void {
    if (!syncRidePref || disposed) return
    const detail = (ev as CustomEvent<{ muted?: boolean }>).detail
    muted = typeof detail?.muted === 'boolean' ? detail.muted : readSharedMuted()
    applyGain()
  }

  let gestureBound = false

  function bindGestureUnlock(): void {
    if (gestureBound || typeof window === 'undefined' || typeof window.addEventListener !== 'function') return
    gestureBound = true
    window.addEventListener('pointerdown', onGestureUnlock, { passive: true })
  }

  function unbindGestureUnlock(): void {
    if (!gestureBound || typeof window === 'undefined' || typeof window.removeEventListener !== 'function') return
    gestureBound = false
    window.removeEventListener('pointerdown', onGestureUnlock)
  }

  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function' && syncRidePref) {
    window.addEventListener(RIDE_SOUND_EVENT, onRideSoundEvent)
  }

  return {
    start(): boolean {
      if (disposed) return false
      playing = true
      bindGestureUnlock()
      barProgressSec = 0
      targetFadeLevel = insideShop ? 1 : 0.28
      if (!muted && !isHidden()) {
        if (!ensureAudio()) {
          if (barsScheduled === 0) barsScheduled = 1
          return false
        }
        scheduleIfDue()
        return true
      }
      return false
    },
    stop(): void {
      playing = false
      unbindGestureUnlock()
      targetFadeLevel = 0
      fadeDurationSec = 0.45
      applyGain(0.45)
    },
    step(dtSec: number): void {
      if (disposed) return
      const safeDt = Math.max(0, Math.min(0.5, Number.isFinite(dtSec) ? dtSec : 0))
      if (safeDt > 0) {
        clockSec += safeDt
        const goal = playing ? targetFadeLevel : 0
        const maxDelta = safeDt / Math.max(0.08, fadeDurationSec)
        if (fadeLevel < goal) {
          fadeLevel = Math.min(goal, fadeLevel + maxDelta)
        } else if (fadeLevel > goal) {
          fadeLevel = Math.max(goal, fadeLevel - maxDelta)
        }
      }
      if (!playing || muted || isHidden()) {
        applyGain()
        return
      }
      const ac = ensureAudio()
      if (ac) {
        scheduleIfDue()
        return
      }
      barProgressSec += safeDt
      while (barProgressSec >= DRINK_BGM_BAR_SEC) {
        barProgressSec -= DRINK_BGM_BAR_SEC
        nextBarIndex = (nextBarIndex + 1) % DRINK_BGM_LOOP_BARS
        barsScheduled++
      }
    },
    setMuted(nextMuted: boolean): void {
      muted = Boolean(nextMuted)
      applyGain(0.12)
    },
    isMuted: () => muted,
    isPlaying: () => playing,
    setVolume(nextVol: number): void {
      if (!Number.isFinite(nextVol)) return
      volume = Math.max(0, Math.min(0.65, nextVol))
      applyGain()
    },
    setDistance(nextDistM: number): void {
      distanceM = Number.isFinite(nextDistM) ? Math.max(0, nextDistM) : Infinity
      attenuation = computeBgmDistanceAttenuation(distanceM)
      applyGain()
    },
    setShopPresence(nextInside: boolean, nextFadeSec = 0.75): void {
      const next = Boolean(nextInside)
      fadeDurationSec = Math.max(0.12, Math.min(2.5, Number.isFinite(nextFadeSec) ? nextFadeSec : 0.75))
      const expectedTarget = next ? 1 : 0
      if (insideShop === next && (!playing || targetFadeLevel === expectedTarget)) return
      insideShop = next
      if (playing) {
        targetFadeLevel = expectedTarget
      }
      applyGain(fadeDurationSec)
    },
    setFadeTarget(nextTarget: number, nextFadeSec = 0.65): void {
      const clamped = Math.max(0, Math.min(1, Number.isFinite(nextTarget) ? nextTarget : 0))
      fadeDurationSec = Math.max(0.08, Math.min(2.5, Number.isFinite(nextFadeSec) ? nextFadeSec : 0.65))
      targetFadeLevel = clamped
      applyGain(fadeDurationSec)
    },
    getBeatPhase,
    getStats: (): DrinksBgmStats => ({
      supported: getAudioContextCtor() !== null,
      playing,
      muted,
      insideShop,
      volume,
      distanceM: Number.isFinite(distanceM) ? Math.round(distanceM * 100) / 100 : Infinity,
      attenuation: Math.round(attenuation * 1000) / 1000,
      fadeLevel: Math.round(fadeLevel * 1000) / 1000,
      targetFadeLevel: Math.round(targetFadeLevel * 1000) / 1000,
      effectiveLevel: Math.round(computeEffectiveLevel() * 1000) / 1000,
      barsScheduled,
      beatPhase: Math.round(getBeatPhase() * 1000) / 1000,
    }),
    dispose(): void {
      if (disposed) return
      disposed = true
      playing = false
      unbindGestureUnlock()
      if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function' && syncRidePref) {
        window.removeEventListener(RIDE_SOUND_EVENT, onRideSoundEvent)
      }
      if (ctx) {
        const closing = ctx
        ctx = null
        masterInput = null
        masterGain = null
        noiseBuf = null
        void closing.close().catch(() => {})
      }
    },
  }
}

export async function renderDrinksBgmBarOffline(barIndex = 0, sampleRate = 44100): Promise<Float32Array> {
  const OfflineCtx =
    typeof OfflineAudioContext !== 'undefined'
      ? OfflineAudioContext
      : (globalThis as unknown as { webkitOfflineAudioContext?: typeof OfflineAudioContext }).webkitOfflineAudioContext
  if (!OfflineCtx) throw new Error('当前环境缺少 OfflineAudioContext')
  const length = Math.ceil((DRINK_BGM_BAR_SEC + 0.15) * sampleRate)
  const ctx = new OfflineCtx(1, length, sampleRate)
  const noiseBuf = createDrinkNoiseBuffer(ctx, 1.8)
  const chain = createDrinkMasterChain(ctx, 0.35)
  scheduleDrinksBgmLoopBar(ctx, chain.input, noiseBuf, barIndex, 0.02, 1)
  const buf = await ctx.startRendering()
  return buf.getChannelData(0).slice()
}
