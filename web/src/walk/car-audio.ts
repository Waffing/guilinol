/**
 * Continuous driving sound for the player's car (IDOK-730): engine (idle + load), tyre roll,
 * wind at speed and a restrained brake hiss on hard stops. Pure WebAudio, no audio files.
 *
 * One-shot cues (starter crank, catch, shutdown, P/R/N/D shift clack, lock chirp) already live
 * in `ebike-audio.ts`; this module owns the sound that runs *while* you drive, which was silent.
 *
 * Signal chain (built lazily on the shared city AudioContext, only once it is running):
 *   engine: saw(f) + detuned saw(f) + triangle(f/2) + sine(2f) → lowpass → engineGain ┐
 *   noise loop ─┬→ bandpass (tyre) → tyreGain                                        ├→ master → destination
 *               └→ highpass→lowpass (wind) → windGain                               ┘
 * Everything fades with setTargetAtTime, so start/stop/mute never click.
 */

import {RIDE_SOUND_EVENT, VOLUME_EVENT, masterVolume, rideSoundMuted} from './ride-sound-pref'
import {existingCityAudio} from '../city-audio'

export type CarAudioSelector = 'P' | 'R' | 'N' | 'D'

export const CAR_AUDIO = {
  idleRpm: 800,
  maxRpm: 6800,
  /** 4-cylinder four-stroke: two firing pulses per crank revolution. */
  firingPerRev: 2,
  /** Free-rev headroom when the throttle is pressed in P/N. */
  freeRevRpm: 1900,
  masterLevel: 0.5,
  idleGain: 0.05,
  maxEngineGain: 0.16,
  maxTyreGain: 0.06,
  maxWindGain: 0.045,
  /** Time constants (s) for setTargetAtTime. */
  tcFollow: 0.06,
  tcEngineOff: 0.35,
  tcStop: 0.08,
  /** Voices are torn down this long after stop() so the fade finishes first. */
  releaseSec: 0.6,
  brakeMinSpeed: 6,
  brakeMinDecel: 5.5,
  brakeCooldown: 1.2,
} as const

export interface CarAudioInput {
  /** Engine running (gearbox ignition on, or automatic/non-strict mode). */
  engineOn: boolean
  selector: CarAudioSelector
  /** Engine rpm from the car controller telemetry (used in D/R). */
  rpm: number
  /** Signed longitudinal speed, m/s. */
  speedMs: number
  /** Driver pedal, -1..1 (W = +1, S = -1). */
  throttle: number
  braking: boolean
  dt: number
}

export interface CarEngineTargets {
  rpm: number
  firingHz: number
  engineGain: number
  rumbleGain: number
  filterHz: number
  tyreGain: number
  tyreHz: number
  windGain: number
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v))

/** Pure mapping from driving state to synth targets (unit-tested). */
export function carEngineTargets(input: CarAudioInput): CarEngineTargets {
  const kmh = Math.abs(Number.isFinite(input.speedMs) ? input.speedMs : 0) * 3.6
  const throttleRaw = Number.isFinite(input.throttle) ? input.throttle : 0
  // R: pressing S is the gas pedal; D: W. In P/N either pedal blips the free-revving engine.
  const load = input.selector === 'R'
    ? clamp(-throttleRaw, 0, 1)
    : input.selector === 'D'
      ? clamp(throttleRaw, 0, 1)
      : clamp(Math.abs(throttleRaw), 0, 1)

  const tyreGain = kmh < 1 ? 0 : CAR_AUDIO.maxTyreGain * clamp(kmh / 90, 0, 1) ** 0.8
  const tyreHz = 260 + clamp(kmh, 0, 140) * 6
  const windGain = kmh <= 40 ? 0 : CAR_AUDIO.maxWindGain * clamp((kmh - 40) / 70, 0, 1) ** 2

  if (!input.engineOn) {
    return {rpm: 0, firingHz: 0, engineGain: 0, rumbleGain: 0, filterHz: 300, tyreGain, tyreHz, windGain}
  }

  const freeRev = input.selector === 'P' || input.selector === 'N'
  const rpmIn = Number.isFinite(input.rpm) ? input.rpm : CAR_AUDIO.idleRpm
  const rpm = freeRev
    ? CAR_AUDIO.idleRpm + load * CAR_AUDIO.freeRevRpm
    : clamp(rpmIn, CAR_AUDIO.idleRpm, CAR_AUDIO.maxRpm)
  const ratio = clamp((rpm - CAR_AUDIO.idleRpm) / (CAR_AUDIO.maxRpm - CAR_AUDIO.idleRpm), 0, 1)
  const firingHz = (rpm / 60) * CAR_AUDIO.firingPerRev

  // Off-throttle overrun (coasting / braking) is noticeably softer than pulling.
  const coasting = !freeRev && load < 0.05 && kmh > 3
  let engineGain = CAR_AUDIO.idleGain + ratio * 0.06 + load * 0.05
  if (coasting) engineGain *= input.braking ? 0.6 : 0.72
  engineGain = clamp(engineGain, 0, CAR_AUDIO.maxEngineGain)

  return {
    rpm,
    firingHz,
    engineGain,
    // Idle is mostly low rumble; under load the saw harmonics take over.
    rumbleGain: 0.55 - ratio * 0.3,
    filterHz: 260 + ratio * 1500 + load * 500,
    tyreGain,
    tyreHz,
    windGain,
  }
}

export interface CarAudioSnapshot {
  supported: boolean
  unlocked: boolean
  muted: boolean
  voicesLive: boolean
  engineOn: boolean
  selector: CarAudioSelector
  rpm: number
  engineHz: number
  engineGain: number
  tyreGain: number
  windGain: number
  counts: {updates: number; voiceBuilds: number; releases: number; brakeHiss: number}
}

export interface CarAudioEngine {
  update: (input: CarAudioInput) => void
  /** Fade everything out and release the nodes (dismount, tab hidden, reset). */
  stop: () => void
  setMuted: (muted: boolean) => void
  probe: () => CarAudioSnapshot
  dispose: () => void
}

export interface CarAudioDeps {
  getContext?: () => AudioContext | null
  muted?: () => boolean
  volume?: () => number
  /** Where mute / volume events arrive (default `window`). */
  events?: Pick<EventTarget, 'addEventListener' | 'removeEventListener'> | null
  /** Visibility source (default `document`). */
  doc?: (Pick<EventTarget, 'addEventListener' | 'removeEventListener'> & {hidden: boolean}) | null
  setTimeout?: (fn: () => void, ms: number) => unknown
}

interface Voices {
  ctx: AudioContext
  master: GainNode
  oscs: OscillatorNode[]
  saw: OscillatorNode
  sawDetune: OscillatorNode
  rumble: OscillatorNode
  over: OscillatorNode
  rumbleGain: GainNode
  engineFilter: BiquadFilterNode
  engineGain: GainNode
  noise: AudioBufferSourceNode
  tyreFilter: BiquadFilterNode
  tyreGain: GainNode
  windGain: GainNode
  all: AudioNode[]
}

function noiseBuffer(ctx: AudioContext, seconds = 2): AudioBuffer {
  const len = Math.max(1, Math.floor(ctx.sampleRate * seconds))
  const buf = ctx.createBuffer(1, len, ctx.sampleRate)
  const data = buf.getChannelData(0)
  // Brown-ish noise: road roar is low and soft, not hiss.
  let last = 0
  for (let i = 0; i < len; i++) {
    last = (last + 0.035 * (Math.random() * 2 - 1)) / 1.035
    data[i] = clamp(last * 3.2, -1, 1)
  }
  return buf
}

export function createCarAudioEngine(deps: CarAudioDeps = {}): CarAudioEngine {
  const hasWindow = typeof window !== 'undefined'
  const getContext = deps.getContext ?? existingCityAudio
  const readMuted = deps.muted ?? rideSoundMuted
  const readVolume = deps.volume ?? masterVolume
  const events = deps.events === undefined ? (hasWindow ? window : null) : deps.events
  const doc = deps.doc === undefined ? (typeof document !== 'undefined' ? document : null) : deps.doc
  const later = deps.setTimeout ?? ((fn: () => void, ms: number) => setTimeout(fn, ms))

  let muted = readMuted()
  let disposed = false
  let voices: Voices | null = null
  let lastInput: CarAudioInput | null = null
  let last: CarEngineTargets = carEngineTargets({engineOn: false, selector: 'P', rpm: 0, speedMs: 0, throttle: 0, braking: false, dt: 0})
  let prevSpeed = 0
  let brakeCooldown = 0
  const counts = {updates: 0, voiceBuilds: 0, releases: 0, brakeHiss: 0}

  function masterTarget() { return muted ? 0 : CAR_AUDIO.masterLevel * readVolume() }

  function runningContext(): AudioContext | null {
    if (disposed || muted) return null
    const ctx = getContext()
    return ctx && ctx.state === 'running' ? ctx : null
  }

  function build(ctx: AudioContext): Voices | null {
    try {
      const all: AudioNode[] = []
      const t = ctx.currentTime
      const master = ctx.createGain()
      master.gain.setValueAtTime(masterTarget(), t)
      master.connect(ctx.destination)

      const engineGain = ctx.createGain()
      engineGain.gain.setValueAtTime(0, t)
      const engineFilter = ctx.createBiquadFilter()
      engineFilter.type = 'lowpass'
      engineFilter.frequency.setValueAtTime(400, t)
      engineFilter.Q.setValueAtTime(0.9, t)
      engineFilter.connect(engineGain)
      engineGain.connect(master)

      const osc = (type: OscillatorType, level: number) => {
        const o = ctx.createOscillator()
        o.type = type
        o.frequency.setValueAtTime(30, t)
        const g = ctx.createGain()
        g.gain.setValueAtTime(level, t)
        o.connect(g)
        g.connect(engineFilter)
        all.push(o, g)
        return {o, g}
      }
      const saw = osc('sawtooth', 0.5)
      const sawDetune = osc('sawtooth', 0.32)
      const rumble = osc('triangle', 0.55)
      const over = osc('sine', 0.18)

      const noise = ctx.createBufferSource()
      noise.buffer = noiseBuffer(ctx)
      noise.loop = true
      const tyreFilter = ctx.createBiquadFilter()
      tyreFilter.type = 'bandpass'
      tyreFilter.frequency.setValueAtTime(300, t)
      tyreFilter.Q.setValueAtTime(0.7, t)
      const tyreGain = ctx.createGain()
      tyreGain.gain.setValueAtTime(0, t)
      noise.connect(tyreFilter)
      tyreFilter.connect(tyreGain)
      tyreGain.connect(master)

      const windHp = ctx.createBiquadFilter()
      windHp.type = 'highpass'
      windHp.frequency.setValueAtTime(700, t)
      const windLp = ctx.createBiquadFilter()
      windLp.type = 'lowpass'
      windLp.frequency.setValueAtTime(3200, t)
      const windGain = ctx.createGain()
      windGain.gain.setValueAtTime(0, t)
      noise.connect(windHp)
      windHp.connect(windLp)
      windLp.connect(windGain)
      windGain.connect(master)

      const oscs = [saw.o, sawDetune.o, rumble.o, over.o]
      for (const o of oscs) o.start(t)
      noise.start(t, Math.random())
      all.push(master, engineGain, engineFilter, noise, tyreFilter, tyreGain, windHp, windLp, windGain)
      counts.voiceBuilds++
      return {
        ctx, master, oscs, saw: saw.o, sawDetune: sawDetune.o, rumble: rumble.o, over: over.o,
        rumbleGain: rumble.g, engineFilter, engineGain, noise, tyreFilter, tyreGain, windGain, all,
      }
    } catch {
      return null
    }
  }

  function release(fadeTc: number = CAR_AUDIO.tcStop) {
    const v = voices
    voices = null
    if (!v) return
    counts.releases++
    const t = v.ctx.currentTime
    try {
      v.master.gain.cancelScheduledValues(t)
      v.master.gain.setTargetAtTime(0, t, fadeTc)
      const end = t + CAR_AUDIO.releaseSec
      for (const o of v.oscs) o.stop(end)
      v.noise.stop(end)
    } catch { /* context closed */ }
    later(() => { for (const n of v.all) { try { n.disconnect() } catch { /* already */ } } }, CAR_AUDIO.releaseSec * 1000 + 50)
  }

  function brakeHiss(ctx: AudioContext, strength: number) {
    if (!voices) return
    try {
      const t = ctx.currentTime
      const src = ctx.createBufferSource()
      src.buffer = voices.noise.buffer
      const bp = ctx.createBiquadFilter()
      bp.type = 'bandpass'
      bp.frequency.setValueAtTime(1500, t)
      bp.frequency.exponentialRampToValueAtTime(900, t + 0.7)
      bp.Q.setValueAtTime(1.4, t)
      const g = ctx.createGain()
      const peak = 0.035 * clamp(strength, 0.4, 1)
      g.gain.setValueAtTime(0.0001, t)
      g.gain.linearRampToValueAtTime(peak, t + 0.06)
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.75)
      src.connect(bp)
      bp.connect(g)
      g.connect(voices.master)
      src.start(t, Math.random(), 0.8)
      src.onended = () => { try { src.disconnect(); bp.disconnect(); g.disconnect() } catch { /* already */ } }
      counts.brakeHiss++
    } catch { /* ignore */ }
  }

  function update(input: CarAudioInput) {
    counts.updates++
    lastInput = input
    const dt = clamp(Number.isFinite(input.dt) ? input.dt : 0, 0, 0.12)
    const target = carEngineTargets(input)
    last = target
    const speed = Number.isFinite(input.speedMs) ? input.speedMs : 0
    const decel = dt > 0 ? (Math.abs(prevSpeed) - Math.abs(speed)) / dt : 0
    const hardBrake = input.braking && Math.abs(prevSpeed) >= CAR_AUDIO.brakeMinSpeed && decel >= CAR_AUDIO.brakeMinDecel
    prevSpeed = speed
    brakeCooldown = Math.max(0, brakeCooldown - dt)

    const audible = input.engineOn || target.tyreGain > 0 || target.windGain > 0
    const ctx = runningContext()
    if (!ctx) { if (voices && (muted || disposed)) release(); return }
    if (!audible) {
      // Parked with engine off: let the voices fade, then free them.
      if (voices) release(CAR_AUDIO.tcEngineOff)
      return
    }
    if (voices && voices.ctx !== ctx) release()
    if (!voices) voices = build(ctx)
    if (!voices) return

    const t = ctx.currentTime
    const tc = CAR_AUDIO.tcFollow
    const engineTc = input.engineOn ? tc : CAR_AUDIO.tcEngineOff
    if (target.firingHz > 0) {
      const f = target.firingHz
      voices.saw.frequency.setTargetAtTime(f, t, tc)
      voices.sawDetune.frequency.setTargetAtTime(f * 1.008, t, tc)
      voices.rumble.frequency.setTargetAtTime(f * 0.5, t, tc)
      voices.over.frequency.setTargetAtTime(f * 2, t, tc)
      voices.rumbleGain.gain.setTargetAtTime(target.rumbleGain, t, tc)
      voices.engineFilter.frequency.setTargetAtTime(target.filterHz, t, tc)
    }
    voices.engineGain.gain.setTargetAtTime(target.engineGain, t, engineTc)
    voices.tyreFilter.frequency.setTargetAtTime(target.tyreHz, t, tc)
    voices.tyreGain.gain.setTargetAtTime(target.tyreGain, t, tc)
    voices.windGain.gain.setTargetAtTime(target.windGain, t, 0.15)
    voices.master.gain.setTargetAtTime(masterTarget(), t, 0.05)

    if (hardBrake && brakeCooldown <= 0) {
      brakeCooldown = CAR_AUDIO.brakeCooldown
      brakeHiss(ctx, Math.abs(speed) / 20)
    }
  }

  function stop() {
    prevSpeed = 0
    brakeCooldown = 0
    lastInput = null
    last = carEngineTargets({engineOn: false, selector: 'P', rpm: 0, speedMs: 0, throttle: 0, braking: false, dt: 0})
    release()
  }

  function setMuted(next: boolean) {
    muted = next
    if (muted) release(0.02)
  }

  const onMute = (event: Event) => {
    const detail = (event as CustomEvent<boolean>).detail
    setMuted(typeof detail === 'boolean' ? detail : readMuted())
  }
  const onVolume = () => {
    if (voices) voices.master.gain.setTargetAtTime(masterTarget(), voices.ctx.currentTime, 0.02)
  }
  const onVisibility = () => { if (doc?.hidden) stop() }
  events?.addEventListener(RIDE_SOUND_EVENT, onMute)
  events?.addEventListener(VOLUME_EVENT, onVolume)
  doc?.addEventListener('visibilitychange', onVisibility)

  function dispose() {
    if (disposed) return
    events?.removeEventListener(RIDE_SOUND_EVENT, onMute)
    events?.removeEventListener(VOLUME_EVENT, onVolume)
    doc?.removeEventListener('visibilitychange', onVisibility)
    stop()
    disposed = true
  }

  function probe(): CarAudioSnapshot {
    const ctx = getContext()
    return {
      supported: !!ctx,
      unlocked: ctx?.state === 'running',
      muted,
      voicesLive: !!voices,
      engineOn: !!lastInput?.engineOn,
      selector: lastInput?.selector ?? 'P',
      rpm: Math.round(last.rpm),
      engineHz: +last.firingHz.toFixed(1),
      engineGain: +last.engineGain.toFixed(4),
      tyreGain: +last.tyreGain.toFixed(4),
      windGain: +last.windGain.toFixed(4),
      counts: {...counts},
    }
  }

  return {update, stop, setMuted, probe, dispose}
}
