/**
 * 桂林新能源纯电公交程序化 WebAudio 音效（零外部音频资产，同步全局静音与音量偏好）。
 * - 电动牵引柔和嗡鸣（车速越高、音调微升；坐车内第一视角自动低通更柔和）
 * - 气动门「嗤—」开启 / 关闭音效
 * - 刷卡「滴！」+ 投币清脆轻响
 * - 车内柔和双音报站提示叮咚
 * - 下车铃清脆「叮！」单音
 */

import { existingCityAudio, audioCtor, resumeCityAudio } from '../city-audio.ts'
import { masterVolume, RIDE_SOUND_EVENT, rideSoundMuted, VOLUME_EVENT } from '../walk/ride-sound-pref.ts'

export interface BusAudioController {
  unlock(): void
  updateMotor(speedMs: number, distanceM: number, insideCabin: boolean, active: boolean): void
  playDoorHiss(opening: boolean): void
  playFareBeep(): void
  playBell(): void
  playStopChime(): void
  dispose(): void
}

function createNoiseBuffer(ctx: AudioContext, seconds = 1.2): AudioBuffer {
  const len = Math.max(1, Math.floor(ctx.sampleRate * seconds))
  const buf = ctx.createBuffer(1, len, ctx.sampleRate)
  const ch = buf.getChannelData(0)
  let prev = 0
  for (let i = 0; i < len; i++) {
    prev = prev * 0.65 + (Math.random() * 2 - 1) * 0.35
    ch[i] = prev
  }
  return buf
}

export function createBusAudio(): BusAudioController {
  let ctx: AudioContext | null = null
  let master: GainNode | null = null
  let motorOsc: OscillatorNode | null = null
  let whineOsc: OscillatorNode | null = null
  let motorFilter: BiquadFilterNode | null = null
  let motorGain: GainNode | null = null
  let noiseBuf: AudioBuffer | null = null
  let muted = typeof window !== 'undefined' ? rideSoundMuted() : false
  let volume = typeof window !== 'undefined' ? masterVolume() : 1
  let disposed = false

  function syncMasterGain() {
    if (!ctx || !master) return
    const target = muted ? 0 : Math.max(0, Math.min(1, volume)) * 0.42
    master.gain.setTargetAtTime(target, ctx.currentTime, 0.04)
  }

  function ensureContext(): AudioContext | null {
    if (disposed || typeof window === 'undefined') return null
    if (!ctx) {
      const existing = existingCityAudio()
      if (existing) {
        ctx = existing
      } else {
        const Ctor = audioCtor()
        if (!Ctor) return null
        try {
          ctx = new Ctor()
        } catch {
          return null
        }
      }
      master = ctx.createGain()
      master.gain.value = muted ? 0 : volume * 0.42
      master.connect(ctx.destination)
      noiseBuf = createNoiseBuffer(ctx, 1.0)
    }
    if (ctx.state === 'suspended') {
      void resumeCityAudio(ctx)
    }
    return ctx
  }

  function ensureMotorNodes(audio: AudioContext) {
    if (motorGain || !master) return
    motorFilter = audio.createBiquadFilter()
    motorFilter.type = 'lowpass'
    motorFilter.frequency.value = 340

    motorGain = audio.createGain()
    motorGain.gain.value = 0

    // Soft electric traction hum (low triangle + subtle high harmonic inverter whisper)
    motorOsc = audio.createOscillator()
    motorOsc.type = 'triangle'
    motorOsc.frequency.value = 64

    whineOsc = audio.createOscillator()
    whineOsc.type = 'sine'
    whineOsc.frequency.value = 280
    const whineGain = audio.createGain()
    whineGain.gain.value = 0.14

    motorOsc.connect(motorFilter)
    whineOsc.connect(whineGain)
    whineGain.connect(motorFilter)
    motorFilter.connect(motorGain)
    motorGain.connect(master)

    motorOsc.start()
    whineOsc.start()
  }

  const onMutePref = () => {
    muted = rideSoundMuted()
    syncMasterGain()
  }
  const onVolumePref = () => {
    volume = masterVolume()
    syncMasterGain()
  }
  if (typeof window !== 'undefined') {
    window.addEventListener(RIDE_SOUND_EVENT, onMutePref)
    window.addEventListener(VOLUME_EVENT, onVolumePref)
  }

  function unlock() {
    ensureContext()
  }

  function updateMotor(speedMs: number, distanceM: number, insideCabin: boolean, active: boolean) {
    if (!active || muted || (!insideCabin && distanceM > 38)) {
      if (motorGain && ctx) motorGain.gain.setTargetAtTime(0, ctx.currentTime, 0.08)
      return
    }
    const audio = ctx
    if (!audio || audio.state !== 'running') return
    ensureMotorNodes(audio)
    if (!motorGain || !motorOsc || !whineOsc || !motorFilter) return

    const now = audio.currentTime
    const sp = Math.max(0, Math.min(14, speedMs))
    const norm = sp / 12
    const atten = insideCabin ? 0.55 : Math.max(0, 1 - distanceM / 38) ** 2 * 0.45
    const level = (0.04 + norm * 0.12) * atten

    motorOsc.frequency.setTargetAtTime(58 + norm * 52, now, 0.08)
    whineOsc.frequency.setTargetAtTime(240 + norm * 320, now, 0.08)
    motorFilter.frequency.setTargetAtTime(insideCabin ? 260 + norm * 160 : 420 + norm * 240, now, 0.08)
    motorGain.gain.setTargetAtTime(level, now, 0.08)
  }

  function playDoorHiss(opening: boolean) {
    if (muted) return
    const audio = ensureContext()
    if (!audio || !master || !noiseBuf) return
    const now = audio.currentTime
    const src = audio.createBufferSource()
    src.buffer = noiseBuf

    const bp = audio.createBiquadFilter()
    bp.type = 'bandpass'
    bp.Q.value = 1.6
    bp.frequency.setValueAtTime(opening ? 1900 : 1450, now)
    bp.frequency.exponentialRampToValueAtTime(opening ? 820 : 620, now + 0.34)

    const gain = audio.createGain()
    gain.gain.setValueAtTime(0.001, now)
    gain.gain.linearRampToValueAtTime(0.22, now + 0.04)
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.38)

    src.connect(bp)
    bp.connect(gain)
    gain.connect(master)
    src.start(now)
    src.stop(now + 0.42)
  }

  function playFareBeep() {
    if (muted) return
    const audio = ensureContext()
    if (!audio || !master) return
    const now = audio.currentTime
    // Crisp transit card "Di!" (1760 Hz) followed by warm coin-drop metallic clink shimmer
    const beep = audio.createOscillator()
    const beepGain = audio.createGain()
    beep.type = 'sine'
    beep.frequency.setValueAtTime(1760, now)
    beepGain.gain.setValueAtTime(0.001, now)
    beepGain.gain.linearRampToValueAtTime(0.28, now + 0.01)
    beepGain.gain.exponentialRampToValueAtTime(0.001, now + 0.14)
    beep.connect(beepGain)
    beepGain.connect(master)
    beep.start(now)
    beep.stop(now + 0.16)

    const coin = audio.createOscillator()
    const coinGain = audio.createGain()
    coin.type = 'triangle'
    coin.frequency.setValueAtTime(2637, now + 0.11)
    coin.frequency.exponentialRampToValueAtTime(2093, now + 0.24)
    coinGain.gain.setValueAtTime(0.001, now + 0.11)
    coinGain.gain.linearRampToValueAtTime(0.14, now + 0.125)
    coinGain.gain.exponentialRampToValueAtTime(0.001, now + 0.26)
    coin.connect(coinGain)
    coinGain.connect(master)
    coin.start(now + 0.11)
    coin.stop(now + 0.28)
  }

  function playBell() {
    if (muted) return
    const audio = ensureContext()
    if (!audio || !master) return
    const now = audio.currentTime
    // Clear bus stop-request ding (C6 + harmonic overtone)
    for (const [freq, amp, dur] of [
      [1046.5, 0.26, 0.42],
      [2093.0, 0.1, 0.28],
    ] as const) {
      const osc = audio.createOscillator()
      const gain = audio.createGain()
      osc.type = 'sine'
      osc.frequency.setValueAtTime(freq, now)
      gain.gain.setValueAtTime(0.001, now)
      gain.gain.linearRampToValueAtTime(amp, now + 0.008)
      gain.gain.exponentialRampToValueAtTime(0.0008, now + dur)
      osc.connect(gain)
      gain.connect(master)
      osc.start(now)
      osc.stop(now + dur + 0.02)
    }
  }

  function playStopChime() {
    if (muted) return
    const audio = ensureContext()
    if (!audio || !master) return
    const now = audio.currentTime
    // Gentle two-tone transit announcement chime (E5 -> C5)
    const notes: readonly [number, number][] = [
      [659.25, 0],
      [523.25, 0.16],
    ]
    for (const [freq, offset] of notes) {
      const osc = audio.createOscillator()
      const gain = audio.createGain()
      osc.type = 'sine'
      osc.frequency.setValueAtTime(freq, now + offset)
      gain.gain.setValueAtTime(0.001, now + offset)
      gain.gain.linearRampToValueAtTime(0.16, now + offset + 0.015)
      gain.gain.exponentialRampToValueAtTime(0.0008, now + offset + 0.34)
      osc.connect(gain)
      gain.connect(master)
      osc.start(now + offset)
      osc.stop(now + offset + 0.36)
    }
  }

  function dispose() {
    if (disposed) return
    disposed = true
    if (typeof window !== 'undefined') {
      window.removeEventListener(RIDE_SOUND_EVENT, onMutePref)
      window.removeEventListener(VOLUME_EVENT, onVolumePref)
    }
    try {
      motorOsc?.stop()
      whineOsc?.stop()
    } catch {}
    motorOsc = null
    whineOsc = null
    motorFilter = null
    motorGain = null
    master?.disconnect()
    master = null
    // Do not close shared city audio context
    ctx = null
  }

  return { unlock, updateMotor, playDoorHiss, playFareBeep, playBell, playStopChime, dispose }
}
