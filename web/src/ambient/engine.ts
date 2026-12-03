import {existingCityAudio, resumeCityAudio} from '../city-audio.ts'
import {createPinkNoiseBuffer, createSafeMasterChain} from '../mifen/audio/synth.ts'
import {masterVolume, RIDE_SOUND_EVENT, rideSoundMuted, VOLUME_EVENT} from '../walk/ride-sound-pref.ts'
import {
  AMBIENT_FADE_TAU_SEC,
  AMBIENT_MIN_TRANSITION_SEC,
  clamp01,
  computeAmbientTargets,
  smoothCutoffHz,
  smoothTransition,
  zeroLayerGains,
} from './mixer.ts'
import {AMBIENT_PREF_EVENT, ambientEnabled, ambientVolume, effectiveAmbientBusGain, onAmbientPref} from './pref.ts'
import {
  AMBIENT_LAYER_IDS,
  type AmbientEngine,
  type AmbientEngineOptions,
  type AmbientLayerId,
  type AmbientProbe,
  type AmbientSample,
  type EnclosureKind,
  type FootstepSurface,
  type LayerGainMap,
} from './types.ts'

export const DEFAULT_MAX_VOICES = 24
const DEZIPPER_TAU_SEC = 0.045
const MUTE_RAMP_SEC = 0.035

export interface ContinuousLayerGraph {
  persistentVoices: number
  layerGains: Record<AmbientLayerId, GainNode>
  envFilter: BiquadFilterNode
  envDuckGain: GainNode
  trafficBandFilter: BiquadFilterNode
  noiseBuffer: AudioBuffer
  stopAll: () => void
}

export interface SpawnedVoice {
  voices: number
  durationSec: number
  stop?: () => void
}

export interface TransientVoiceSpawner {
  spawnBird: (
    ctx: BaseAudioContext,
    dest: AudioNode,
    now: number,
    rng: () => number,
    gainScale: number,
    onEnded: () => void,
  ) => SpawnedVoice
  spawnCricketChirp: (
    ctx: BaseAudioContext,
    dest: AudioNode,
    now: number,
    rng: () => number,
    gainScale: number,
    onEnded: () => void,
  ) => SpawnedVoice
  spawnFootstep: (
    ctx: BaseAudioContext,
    dest: AudioNode,
    noiseBuf: AudioBuffer,
    now: number,
    surface: FootstepSurface,
    running: boolean,
    leftFoot: boolean,
    rng: () => number,
    onEnded: () => void,
  ) => SpawnedVoice
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a |= 0
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function setParamSmooth(param: AudioParam, value: number, now: number, tau: number, offline: boolean): void {
  const safe = Number.isFinite(value) ? value : 0
  if (offline) {
    if (now > 0 && typeof param.linearRampToValueAtTime === 'function') {
      param.linearRampToValueAtTime(safe, now)
    } else {
      param.setValueAtTime(safe, now)
    }
    return
  }
  if (typeof param.setTargetAtTime === 'function') {
    param.setTargetAtTime(safe, now, tau)
  } else {
    param.setValueAtTime(safe, now)
  }
}

function setParamRamp(param: AudioParam, value: number, now: number, rampSec: number): void {
  const safe = Number.isFinite(value) ? value : 0
  if (typeof param.cancelScheduledValues === 'function') {
    param.cancelScheduledValues(now)
  }
  if (rampSec <= 0 || typeof param.linearRampToValueAtTime !== 'function') {
    param.setValueAtTime(safe, now)
    return
  }
  param.setValueAtTime(param.value, now)
  param.linearRampToValueAtTime(safe, now + rampSec)
}

function isOfflineAudioContext(ctx: BaseAudioContext): boolean {
  return typeof (ctx as OfflineAudioContext).startRendering === 'function'
}

function isRealtimeAudioContext(ctx: BaseAudioContext): ctx is AudioContext {
  return (
    !isOfflineAudioContext(ctx) &&
    typeof (ctx as AudioContext).suspend === 'function' &&
    typeof (ctx as AudioContext).resume === 'function'
  )
}

/**
 * Minimal Stage-1 default continuous graph (replaced by full 7-layer synth in synth.ts in Stage 2).
 */
function buildDefaultGraph(ctx: BaseAudioContext, masterInput: GainNode): ContinuousLayerGraph {
  const noiseBuffer = createPinkNoiseBuffer(ctx, 4.0, 20261130)

  const envFilter = ctx.createBiquadFilter()
  envFilter.type = 'lowpass'
  envFilter.frequency.value = 18000
  envFilter.Q.value = 0.7

  const envDuckGain = ctx.createGain()
  envDuckGain.gain.value = 1
  envFilter.connect(envDuckGain)
  envDuckGain.connect(masterInput)

  const layerGains = {} as Record<AmbientLayerId, GainNode>
  for (const id of AMBIENT_LAYER_IDS) {
    const g = ctx.createGain()
    g.gain.value = 0
    if (id === 'footsteps') {
      g.connect(masterInput)
    } else {
      g.connect(envFilter)
    }
    layerGains[id] = g
  }

  const trafficBandFilter = ctx.createBiquadFilter()
  trafficBandFilter.type = 'bandpass'
  trafficBandFilter.frequency.value = 380
  trafficBandFilter.Q.value = 0.85

  const sources: AudioScheduledSourceNode[] = []
  const startNoise = (filter: BiquadFilterNode, dest: AudioNode, offset: number) => {
    const src = ctx.createBufferSource()
    src.buffer = noiseBuffer
    src.loop = true
    src.connect(filter)
    filter.connect(dest)
    src.start(0, offset % Math.max(0.2, noiseBuffer.duration - 0.1))
    sources.push(src)
  }

  const streetLp = ctx.createBiquadFilter()
  streetLp.type = 'lowpass'
  streetLp.frequency.value = 420
  startNoise(streetLp, layerGains.street, 0.1)

  startNoise(trafficBandFilter, layerGains.traffic, 0.7)

  const waterBp = ctx.createBiquadFilter()
  waterBp.type = 'bandpass'
  waterBp.frequency.value = 620
  waterBp.Q.value = 0.7
  startNoise(waterBp, layerGains.water, 1.3)

  const rainBp = ctx.createBiquadFilter()
  rainBp.type = 'bandpass'
  rainBp.frequency.value = 1850
  rainBp.Q.value = 0.55
  startNoise(rainBp, layerGains.rain, 2.1)

  return {
    persistentVoices: sources.length,
    layerGains,
    envFilter,
    envDuckGain,
    trafficBandFilter,
    noiseBuffer,
    stopAll() {
      for (const s of sources) {
        try {
          s.stop()
        } catch {
          // already stopped
        }
        try {
          s.disconnect()
        } catch {
          // ignore
        }
      }
      for (const id of AMBIENT_LAYER_IDS) {
        try {
          layerGains[id].disconnect()
        } catch {
          // ignore
        }
      }
      try {
        envFilter.disconnect()
        envDuckGain.disconnect()
        trafficBandFilter.disconnect()
      } catch {
        // ignore
      }
    },
  }
}

/**
 * A suspend of the shared city AudioContext that ambient still owes a resume for.
 * It lives outside any engine: the debt survives dispose() and quick hide/show/hide sequences, and is only
 * cleared once the context is actually running again. Ambient never resumes a context it did not suspend.
 */
interface ResumeDebt {
  ctx: AudioContext
  pending: Promise<void>
  doc: Document
  canResume: () => boolean
  listener: () => void
  onState: () => void
}
let resumeDebt: ResumeDebt | null = null

function oweResume(ctx: AudioContext, doc: Document, canResume: () => boolean): void {
  const pending = ctx.suspend().catch(() => {})
  if (resumeDebt?.ctx === ctx) {
    resumeDebt.pending = pending
    resumeDebt.canResume = canResume
    return
  }
  dropResumeDebt()
  const debt: ResumeDebt = {
    ctx,
    pending,
    doc,
    canResume,
    listener: () => void repayResume(),
    // Any caller (unmute, unlock, another module) that brings the context back while visible repays the debt.
    onState: () => settleResumeDebt(ctx),
  }
  doc.addEventListener('visibilitychange', debt.listener)
  ctx.addEventListener?.('statechange', debt.onState)
  resumeDebt = debt
}

function dropResumeDebt(): void {
  const debt = resumeDebt
  if (!debt) return
  debt.doc.removeEventListener('visibilitychange', debt.listener)
  debt.ctx.removeEventListener?.('statechange', debt.onState)
  resumeDebt = null
}

/** Clears the debt once its context is running again on a visible page, whoever resumed it. */
function settleResumeDebt(ctx: BaseAudioContext): void {
  if (resumeDebt?.ctx === ctx && ctx.state === 'running' && !resumeDebt.doc.hidden) dropResumeDebt()
}

/** Resumes the context ambient suspended, if the page is visible and sound is wanted; true once it runs. */
async function repayResume(): Promise<boolean> {
  const debt = resumeDebt
  if (!debt) return false
  if (debt.doc.hidden || !debt.canResume()) return false
  await debt.pending
  if (resumeDebt !== debt || debt.doc.hidden) return false
  const running = await resumeCityAudio(debt.ctx)
  if (running && resumeDebt === debt && !debt.doc.hidden) dropResumeDebt()
  return running
}

export interface EngineBuilderHooks {
  buildGraph?: (ctx: BaseAudioContext, masterInput: GainNode, maxVoices: number) => ContinuousLayerGraph
  spawner?: TransientVoiceSpawner
}

/**
 * Core ambient audio engine (IDOK-447).
 * - Strictly reuses shared `existingCityAudio()` (never calls `new AudioContext()`).
 * - Zero output before first user interaction (`unlock()` / pointerdown / keydown / touchstart).
 * - Follows `glol:master-volume`, `glol:ride-sound`, and `glol:ambient-pref`.
 * - Suspends when tab becomes hidden and resumes on return.
 * - Enforces hard voice cap <= maxVoices (default 24).
 */
export function createAmbientEngine(
  opts: AmbientEngineOptions = {},
  hooks: EngineBuilderHooks = {},
): AmbientEngine {
  const externalCtx = opts.context ?? null
  const isOffline = Boolean(externalCtx && !isRealtimeAudioContext(externalCtx))
  const maxVoices = Math.max(4, Math.floor(opts.maxVoices ?? DEFAULT_MAX_VOICES))
  const rng = mulberry32(opts.seed ?? 20261130)

  const customMaster = opts.getMasterVolume
  const customMuted = opts.isMuted
  const customAmbEnabled = opts.isAmbientEnabled
  const customAmbVolume = opts.getAmbientVolume

  // Cache localStorage-backed prefs in memory (refreshed on pref events) so 60 Hz tick() makes zero Storage IPC calls.
  let cachedMasterVol = customMaster ? clamp01(customMaster()) : clamp01(masterVolume())
  let cachedMuted = customMuted ? Boolean(customMuted()) : Boolean(rideSoundMuted())
  let cachedAmbEnabled = customAmbEnabled ? Boolean(customAmbEnabled()) : Boolean(ambientEnabled())
  let cachedAmbVol = customAmbVolume ? clamp01(customAmbVolume()) : clamp01(ambientVolume())
  let cachedHidden = !isOffline && typeof document !== 'undefined' && Boolean(document.hidden)

  function refreshCachedPrefs(): void {
    cachedMasterVol = customMaster ? clamp01(customMaster()) : clamp01(masterVolume())
    cachedMuted = customMuted ? Boolean(customMuted()) : Boolean(rideSoundMuted())
    cachedAmbEnabled = customAmbEnabled ? Boolean(customAmbEnabled()) : Boolean(ambientEnabled())
    cachedAmbVol = customAmbVolume ? clamp01(customAmbVolume()) : clamp01(ambientVolume())
  }

  const readMasterVolume = (): number => (customMaster ? clamp01(customMaster()) : cachedMasterVol)
  const readMuted = (): boolean => (customMuted ? Boolean(customMuted()) : cachedMuted)
  const readAmbientEnabled = (): boolean => (customAmbEnabled ? Boolean(customAmbEnabled()) : cachedAmbEnabled)
  const readAmbientVolume = (): number => (customAmbVolume ? clamp01(customAmbVolume()) : cachedAmbVol)

  let ctx: BaseAudioContext | null = externalCtx
  let masterInput: GainNode | null = null
  let masterGain: GainNode | null = null
  let graph: ContinuousLayerGraph | null = null

  let interacted = Boolean(externalCtx && opts.autoUnlock)
  let unlocked = Boolean(externalCtx && opts.autoUnlock)
  let disposed = false

  let currentBusGain = 0
  let currentEnclosure: EnclosureKind = 'outdoor'
  let currentEnclosureGain = 1
  let currentEnclosureCutoffHz = 18000
  let currentTrafficCutoffHz = 380
  let currentSurface: FootstepSurface = 'asphalt'
  let lastStepSurface: FootstepSurface | null = null

  const targetGains: LayerGainMap = zeroLayerGains()
  const currentGains: LayerGainMap = zeroLayerGains()

  let transientVoices = 0
  let voiceDrops = 0
  let stepCount = 0
  let birdCount = 0
  let cricketChirpCount = 0
  let simClock = 0
  let lastSample: AmbientSample | null = null

  interface ActiveTransient {
    endAt: number
    voices: number
    released: boolean
    stop?: () => void
  }
  const activeTransients: ActiveTransient[] = []

  let strideAccum = 0
  let leftFootNext = true
  let birdCooldown = 0.6
  let cricketCooldown = 0.45
  let paramWriteAccum = Infinity
  let avgTickMs = 0
  let lastMasterApplied = NaN
  let lastDuckApplied = NaN
  let lastCutoffApplied = NaN
  let lastTrafficCutoffApplied = NaN
  const lastLayerApplied: Record<AmbientLayerId, number> = {
    street: NaN,
    traffic: NaN,
    water: NaN,
    birds: NaN,
    crickets: NaN,
    rain: NaN,
    footsteps: NaN,
  }

  function isTabHidden(): boolean {
    if (isOffline) return false
    return cachedHidden
  }

  function computeEffectiveBusGain(): number {
    if (disposed || !interacted || isTabHidden()) return 0
    return effectiveAmbientBusGain({
      muted: readMuted(),
      masterVol: readMasterVolume(),
      enabled: readAmbientEnabled(),
      ambientVol: readAmbientVolume(),
    })
  }

  function ensureGraph(): BaseAudioContext | null {
    if (disposed || !interacted) return null
    if (!ctx) {
      ctx = existingCityAudio()
      if (!ctx) return null
    }
    if (!graph) {
      try {
        const chain = createSafeMasterChain(ctx, 0)
        masterInput = chain.input
        masterGain = chain.master
        const builder = hooks.buildGraph ?? buildDefaultGraph
        graph = builder(ctx, masterInput, maxVoices)
      } catch {
        for (const node of [masterInput, masterGain]) {
          try {
            node?.disconnect()
          } catch {
            // ignore
          }
        }
        graph = null
        masterInput = null
        masterGain = null
        return null
      }
    }
    if (isRealtimeAudioContext(ctx)) {
      unlocked = ctx.state === 'running'
    } else {
      unlocked = true
    }
    return ctx
  }

  function applyBusGain(nowSec?: number, instant = false): void {
    const nextBus = computeEffectiveBusGain()
    currentBusGain = nextBus
    if (!masterGain || !ctx) return
    const now = nowSec ?? ctx.currentTime
    if (instant || isOffline) {
      setParamRamp(masterGain.gain, nextBus, now, 0)
    } else {
      setParamRamp(masterGain.gain, nextBus, now, MUTE_RAMP_SEC)
    }
    // Hard silence guarantee: when bus is 0, also clamp active layer gains cleanly to 0 in offline/muted state.
    lastMasterApplied = nextBus
    if (nextBus <= 0 && graph) {
      for (const id of AMBIENT_LAYER_IDS) {
        setParamRamp(graph.layerGains[id].gain, 0, now, instant || isOffline ? 0 : MUTE_RAMP_SEC)
        lastLayerApplied[id] = 0
        // Sampling stops while silent, so the next start fades in from zero instead of jumping to a stale mix.
        currentGains[id] = 0
      }
    }
  }

  function syncPrefs(nowSec?: number): void {
    if (disposed) return
    refreshCachedPrefs()
    const nextBus = computeEffectiveBusGain()
    if (nextBus > 0 && interacted && !isTabHidden()) {
      const ac = ensureGraph()
      if (ac && isRealtimeAudioContext(ac) && ac.state === 'suspended') {
        void resumeCityAudio(ac).then(running => {
          if (running) settleResumeDebt(ac)
          if (disposed) return
          unlocked = running
          applyBusGain(undefined, false)
        })
      }
    }
    applyBusGain(nowSec, false)
  }

  function unlock(): boolean {
    if (disposed) return false
    // Already running: every later key press would otherwise re-read prefs and restart the master ramp.
    if (interacted && unlocked && graph && ctx && (!isRealtimeAudioContext(ctx) || ctx.state === 'running')) return true
    refreshCachedPrefs()
    interacted = true
    const ac = ensureGraph()
    if (!ac) return false
    if (isRealtimeAudioContext(ac)) {
      if (ac.state === 'suspended' && !isTabHidden() && computeEffectiveBusGain() > 0) {
        void resumeCityAudio(ac).then(running => {
          if (running) settleResumeDebt(ac)
          if (disposed) return
          unlocked = running
          applyBusGain(undefined, false)
        })
      }
      unlocked = ac.state === 'running'
    } else {
      unlocked = true
    }
    applyBusGain(undefined, isOffline)
    return unlocked || Boolean(graph)
  }

  function onGesture(event?: Event): void {
    if (disposed || isTabHidden() || (event as KeyboardEvent | undefined)?.repeat) return
    unlock()
  }

  function onVisibilityChange(): void {
    if (disposed || isOffline) return
    cachedHidden = typeof document !== 'undefined' && Boolean(document.hidden)
    if (cachedHidden) {
      // The context is shared: only suspend it when this engine was the one sounding.
      const wasAudible = currentBusGain > 0
      applyBusGain(undefined, false)
      if (wasAudible && ctx && isRealtimeAudioContext(ctx) && ctx.state === 'running') {
        // Other sounds share this context, so the debt is repaid even if ambient is off or gone by then.
        oweResume(ctx, document, () => !readMuted() && readMasterVolume() > 0)
      }
      return
    }
    if (resumeDebt && resumeDebt.ctx === ctx) {
      void repayResume().then(() => {
        if (disposed || cachedHidden || !ctx || !isRealtimeAudioContext(ctx)) return
        unlocked = ctx.state === 'running'
        applyBusGain(undefined, false)
      })
      return
    }
    applyBusGain(undefined, false)
  }

  function onPrefEvent(): void {
    syncPrefs()
  }

  let offAmbientPref: (() => void) | null = null
  if (!isOffline && typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('pointerdown', onGesture, {capture: true, passive: true})
    window.addEventListener('keydown', onGesture, {capture: true, passive: true})
    window.addEventListener('touchstart', onGesture, {capture: true, passive: true})
    window.addEventListener(VOLUME_EVENT, onPrefEvent)
    window.addEventListener(RIDE_SOUND_EVENT, onPrefEvent)
    window.addEventListener(AMBIENT_PREF_EVENT, onPrefEvent)
    offAmbientPref = onAmbientPref(() => syncPrefs())
  }
  if (!isOffline && typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
    document.addEventListener('visibilitychange', onVisibilityChange)
  }

  function totalVoices(): number {
    return (graph?.persistentVoices ?? 0) + transientVoices
  }

  function pruneExpiredTransients(clockSec: number): void {
    for (let i = activeTransients.length - 1; i >= 0; i--) {
      const entry = activeTransients[i]
      if (entry.released || entry.endAt <= clockSec) {
        if (!entry.released) {
          entry.released = true
          transientVoices = Math.max(0, transientVoices - entry.voices)
        }
        activeTransients.splice(i, 1)
      }
    }
  }

  function tryReserveTransient(needed: number): boolean {
    if (totalVoices() + needed > maxVoices) {
      voiceDrops++
      return false
    }
    return true
  }

  function registerTransient(
    clockSec: number,
    spawn: (onEnded: () => void) => SpawnedVoice,
  ): boolean {
    const entry: ActiveTransient = {endAt: clockSec + 0.1, voices: 0, released: false}
    const release = () => {
      if (entry.released) return
      entry.released = true
      transientVoices = Math.max(0, transientVoices - entry.voices)
    }
    const res = spawn(release)
    if (res.voices <= 0) return false
    entry.voices = res.voices
    entry.stop = res.stop
    entry.endAt = clockSec + Math.max(0.03, res.durationSec) + 0.02
    if (!entry.released) {
      transientVoices += res.voices
      activeTransients.push(entry)
    }
    return true
  }

  function tick(dt: number, sample: AmbientSample, nowSec?: number): void {
    if (disposed) return
    const tickStart = typeof performance !== 'undefined' ? performance.now() : 0
    const safeDt = Number.isFinite(dt) && dt > 0 ? Math.min(dt, 0.25) : 0
    const targets = computeAmbientTargets(sample)
    lastSample = sample

    currentEnclosure = sample.enclosure
    currentSurface = sample.surface

    for (const id of AMBIENT_LAYER_IDS) {
      targetGains[id] = targets.layers[id]
      if (id === 'footsteps') {
        currentGains[id] = targets.layers[id]
      } else {
        currentGains[id] = smoothTransition(
          currentGains[id],
          targets.layers[id],
          safeDt,
          AMBIENT_FADE_TAU_SEC,
          AMBIENT_MIN_TRANSITION_SEC,
        )
      }
    }

    currentEnclosureGain = smoothTransition(
      currentEnclosureGain,
      targets.enclosureGain,
      safeDt,
      AMBIENT_FADE_TAU_SEC,
      AMBIENT_MIN_TRANSITION_SEC,
    )
    currentEnclosureCutoffHz = smoothCutoffHz(
      currentEnclosureCutoffHz,
      targets.enclosureCutoffHz,
      safeDt,
      AMBIENT_FADE_TAU_SEC,
      AMBIENT_MIN_TRANSITION_SEC,
    )
    currentTrafficCutoffHz = smoothCutoffHz(
      currentTrafficCutoffHz,
      targets.trafficCutoffHz,
      safeDt,
      0.4,
      0.8,
    )

    const busGain = computeEffectiveBusGain()
    currentBusGain = busGain

    // Hard gate: never produce sound or resume AudioContext prior to user interaction.
    if (!interacted) return

    const ac = ensureGraph()
    if (!ac || !graph || !masterGain) return
    if (isRealtimeAudioContext(ac)) {
      unlocked = ac.state === 'running'
      if (!unlocked) return
    }

    const now = nowSec ?? ac.currentTime
    simClock = Math.max(simClock + safeDt, now)
    pruneExpiredTransients(simClock)
    if (busGain <= 0) {
      if (lastMasterApplied !== 0) {
        setParamRamp(masterGain.gain, 0, now, isOffline ? 0 : MUTE_RAMP_SEC)
        lastMasterApplied = 0
      }
      for (const id of AMBIENT_LAYER_IDS) {
        if (lastLayerApplied[id] !== 0) {
          setParamSmooth(graph.layerGains[id].gain, 0, now, DEZIPPER_TAU_SEC, isOffline)
          lastLayerApplied[id] = 0
        }
      }
      strideAccum = 0
      if (tickStart > 0) {
        const ms = performance.now() - tickStart
        avgTickMs = avgTickMs === 0 ? ms : avgTickMs * 0.9 + ms * 0.1
      }
      return
    }

    // In realtime playback, AudioParam de-zippering runs at 20 Hz with change epsilon to keep mobile frame delta < 0.05 ms.
    paramWriteAccum += safeDt
    if (isOffline || paramWriteAccum >= 0.05) {
      paramWriteAccum = 0
      if (isOffline || !(Math.abs(busGain - lastMasterApplied) < 0.0015)) {
        setParamSmooth(masterGain.gain, busGain, now, DEZIPPER_TAU_SEC, isOffline)
        lastMasterApplied = busGain
      }
      if (isOffline || !(Math.abs(currentEnclosureGain - lastDuckApplied) < 0.0015)) {
        setParamSmooth(graph.envDuckGain.gain, currentEnclosureGain, now, DEZIPPER_TAU_SEC, isOffline)
        lastDuckApplied = currentEnclosureGain
      }
      if (isOffline || !(Math.abs(currentEnclosureCutoffHz - lastCutoffApplied) < 8)) {
        setParamSmooth(graph.envFilter.frequency, currentEnclosureCutoffHz, now, DEZIPPER_TAU_SEC, isOffline)
        lastCutoffApplied = currentEnclosureCutoffHz
      }
      if (isOffline || !(Math.abs(currentTrafficCutoffHz - lastTrafficCutoffApplied) < 4)) {
        setParamSmooth(graph.trafficBandFilter.frequency, currentTrafficCutoffHz, now, DEZIPPER_TAU_SEC, isOffline)
        lastTrafficCutoffApplied = currentTrafficCutoffHz
      }
      for (const id of AMBIENT_LAYER_IDS) {
        const val = currentGains[id]
        if (isOffline || !(Math.abs(val - lastLayerApplied[id]) < 0.0015)) {
          setParamSmooth(graph.layerGains[id].gain, val, now, DEZIPPER_TAU_SEC, isOffline)
          lastLayerApplied[id] = val
        }
      }
    }

    const spawner = hooks.spawner
    if (!spawner) return

    // 1) Footsteps: stride-distance driven when walking/running on foot
    if (sample.walkingOnFoot && sample.walkSpeed > 0.25) {
      const running = sample.walkSpeed > 2.8
      const strideLen = running ? 1.28 + Math.min(0.28, (sample.walkSpeed - 2.8) * 0.08) : 0.84
      strideAccum += sample.walkSpeed * safeDt
      if (strideAccum >= strideLen) {
        strideAccum %= strideLen
        if (tryReserveTransient(2)) {
          const left = leftFootNext
          leftFootNext = !leftFootNext
          const ok = registerTransient(simClock, release =>
            spawner.spawnFootstep(
              ac,
              graph!.layerGains.footsteps,
              graph!.noiseBuffer,
              now,
              sample.surface,
              running,
              left,
              rng,
              release,
            ),
          )
          if (ok) {
            stepCount++
            lastStepSurface = sample.surface
          }
        }
      }
    } else {
      strideAccum = 0
    }

    // 2) Birds: randomized short calls in daytime mountains/parks (never looped!)
    if (currentGains.birds >= 0.04 && currentEnclosureGain > 0.15) {
      birdCooldown -= safeDt
      if (birdCooldown <= 0) {
        const densityScale = 1 - 0.45 * clamp01(currentGains.birds)
        birdCooldown = (1.1 + rng() * 2.3) * densityScale
        if (tryReserveTransient(1)) {
          const ok = registerTransient(simClock, release =>
            spawner.spawnBird(ac, graph!.layerGains.birds, now, rng, 1, release),
          )
          if (ok) birdCount++
        }
      }
    } else {
      birdCooldown = Math.min(birdCooldown, 0.5)
    }

    // 3) Night crickets: accent chirp phrases layered over subtle chorus
    if (currentGains.crickets >= 0.06 && currentEnclosureGain > 0.15) {
      cricketCooldown -= safeDt
      if (cricketCooldown <= 0) {
        cricketCooldown = 0.85 + rng() * 1.45
        if (tryReserveTransient(1)) {
          const ok = registerTransient(simClock, release =>
            spawner.spawnCricketChirp(ac, graph!.layerGains.crickets, now, rng, 1, release),
          )
          if (ok) cricketChirpCount++
        }
      }
    } else {
      cricketCooldown = Math.min(cricketCooldown, 0.4)
    }
    if (tickStart > 0) {
      const ms = performance.now() - tickStart
      avgTickMs = avgTickMs === 0 ? ms : avgTickMs * 0.9 + ms * 0.1
    }
  }

  /** False while nothing can be heard, so the caller can skip world sampling altogether. */
  function audible(): boolean {
    if (computeEffectiveBusGain() <= 0) return false
    return !ctx || !isRealtimeAudioContext(ctx) || ctx.state === 'running'
  }

  function getProbe(): AmbientProbe {
    const busActive = interacted && currentBusGain > 0 && !isTabHidden()
    const effectiveCurrent = {} as LayerGainMap
    for (const id of AMBIENT_LAYER_IDS) {
      effectiveCurrent[id] = busActive ? currentGains[id] : 0
    }
    return {
      supported: Boolean(ctx || existingCityAudio()),
      interacted,
      unlocked,
      graphReady: Boolean(graph),
      suspendedByVisibility: Boolean(ctx && resumeDebt?.ctx === ctx),
      muted: readMuted(),
      ambientEnabled: readAmbientEnabled(),
      masterVolume: clamp01(readMasterVolume()),
      ambientVolume: clamp01(readAmbientVolume()),
      busGain: busActive ? currentBusGain : 0,
      activeVoices: totalVoices(),
      persistentVoices: graph?.persistentVoices ?? 0,
      transientVoices,
      maxVoices,
      voiceDrops,
      enclosure: currentEnclosure,
      enclosureGain: currentEnclosureGain,
      enclosureCutoffHz: Math.round(currentEnclosureCutoffHz),
      surface: currentSurface,
      lastStepSurface,
      stepCount,
      birdCount,
      cricketChirpCount,
      avgTickMs: +avgTickMs.toFixed(4),
      targetGains: {...targetGains},
      currentGains: effectiveCurrent,
      sample: lastSample && {...lastSample},
    }
  }

  function dispose(): void {
    if (disposed) return
    disposed = true
    if (!isOffline && typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
      window.removeEventListener('pointerdown', onGesture, true)
      window.removeEventListener('keydown', onGesture, true)
      window.removeEventListener('touchstart', onGesture, true)
      window.removeEventListener(VOLUME_EVENT, onPrefEvent)
      window.removeEventListener(RIDE_SOUND_EVENT, onPrefEvent)
      window.removeEventListener(AMBIENT_PREF_EVENT, onPrefEvent)
    }
    offAmbientPref?.()
    offAmbientPref = null
    if (!isOffline && typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
      document.removeEventListener('visibilitychange', onVisibilityChange)
    }
    for (const entry of activeTransients) if (!entry.released) entry.stop?.()
    graph?.stopAll()
    graph = null
    try {
      masterInput?.disconnect()
      masterGain?.disconnect()
    } catch {
      // ignore
    }
    masterInput = null
    masterGain = null
    activeTransients.length = 0
    transientVoices = 0
  }

  return {unlock, tick, syncPrefs, audible, getProbe, dispose}
}
