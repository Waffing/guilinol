export type AmbientLayerId =
  | 'street'
  | 'traffic'
  | 'water'
  | 'birds'
  | 'crickets'
  | 'rain'
  | 'footsteps'

export type FootstepSurface = 'asphalt' | 'stone' | 'grass' | 'wood'

export type EnclosureKind =
  | 'outdoor'
  | 'ebike'
  | 'underground'
  | 'vehicle'
  | 'indoor'
  | 'helicopter'

export const AMBIENT_LAYER_IDS: readonly AmbientLayerId[] = [
  'street',
  'traffic',
  'water',
  'birds',
  'crickets',
  'rain',
  'footsteps',
] as const

export interface AmbientSample {
  /** Listener world position (m) */
  x: number
  y: number
  z: number
  /** Height above terrain/ground (m); fades ground beds at high flight altitudes */
  altitudeAboveGround: number
  /** 0..1 nearby walking NPC density */
  pedestrianDensity: number
  /** 0..1 urban street baseline factor */
  urbanFactor: number
  /** 0..1 nearby traffic intensity directly computed from traffic sim actors */
  trafficIntensity: number
  /** 0..1 normalized average speed of nearby traffic actors */
  trafficSpeedNorm: number
  /** 0..1 proximity to Lijiang / Taohua / Ronghu / Shanhu water */
  waterProximity: number
  /** 0..1 proximity to karst peaks, parks, trees and green spaces */
  natureProximity: number
  /** 0..1 night progression from look/time.ts env.night */
  nightFactor: number
  /** 0..1 rain intensity from look/time.ts env.rain */
  rainIntensity: number
  /** Spatial acoustic enclosure / vehicle state */
  enclosure: EnclosureKind
  /** True when player is grounded and moving on foot */
  walkingOnFoot: boolean
  /** Horizontal walking/running speed (m/s) */
  walkSpeed: number
  /** Footstep ground material */
  surface: FootstepSurface
}

export type LayerGainMap = Record<AmbientLayerId, number>

export interface AmbientTargets {
  layers: LayerGainMap
  enclosureGain: number
  enclosureCutoffHz: number
  trafficCutoffHz: number
}

export interface AmbientEngineOptions {
  /** Optional externally owned BaseAudioContext (e.g. OfflineAudioContext for deterministic rendering tests). */
  context?: BaseAudioContext
  /** When true with an explicit context, treat the engine as already unlocked (used by offline tests). */
  autoUnlock?: boolean
  /** Deterministic PRNG seed for birds/crickets/footstep pitch variation. */
  seed?: number
  /** Hard voice cap (defaults to 24). */
  maxVoices?: number
  /** Injectable preference readers (defaults to ride-sound-pref + ui/prefs). */
  getMasterVolume?: () => number
  isMuted?: () => boolean
  isAmbientEnabled?: () => boolean
  getAmbientVolume?: () => number
}

export interface AmbientProbe {
  supported: boolean
  interacted: boolean
  unlocked: boolean
  graphReady: boolean
  suspendedByVisibility: boolean
  muted: boolean
  ambientEnabled: boolean
  masterVolume: number
  ambientVolume: number
  busGain: number
  activeVoices: number
  persistentVoices: number
  transientVoices: number
  maxVoices: number
  voiceDrops: number
  enclosure: EnclosureKind
  enclosureGain: number
  enclosureCutoffHz: number
  surface: FootstepSurface
  lastStepSurface: FootstepSurface | null
  stepCount: number
  birdCount: number
  cricketChirpCount: number
  avgTickMs: number
  targetGains: LayerGainMap
  currentGains: LayerGainMap
  /** Last world sample the mix was driven with; ambient-live.mjs replays it offline. */
  sample: AmbientSample | null
}

export interface AmbientEngine {
  /** Must be called from a real user gesture (pointerdown / keydown / touchstart) before any audio outputs. */
  unlock: () => boolean
  /** Advance smoothing, update AudioParam gains, and trigger footsteps/birds/crickets. */
  tick: (dt: number, sample: AmbientSample, nowSec?: number) => void
  /** Synchronize preference changes immediately (also auto-bound to window events). */
  syncPrefs: (nowSec?: number) => void
  audible: () => boolean
  /** Read current diagnostics for verification and HUD/QA probes. */
  getProbe: () => AmbientProbe
  /** Release listeners and stop all audio nodes (never closes shared city AudioContext). */
  dispose: () => void
}
