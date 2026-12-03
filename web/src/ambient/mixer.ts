import type {AmbientSample, AmbientTargets, EnclosureKind, LayerGainMap} from './types.ts'

/** Time constant (s) for organic exponential crossfade across layers (>= 1.5 s settling). */
export const AMBIENT_FADE_TAU_SEC = 0.78
/** Minimum full 0 -> 1 transition duration (s) enforced by slew-rate limiting (strictly >= 1.5 s). */
export const AMBIENT_MIN_TRANSITION_SEC = 1.65

const ENCLOSURE_ACOUSTICS: Record<EnclosureKind, {gain: number; cutoffHz: number}> = {
  outdoor: {gain: 1.0, cutoffHz: 18000},
  ebike: {gain: 0.17, cutoffHz: 13500},
  underground: {gain: 0.4, cutoffHz: 900},
  vehicle: {gain: 0.2, cutoffHz: 560},
  indoor: {gain: 0.2, cutoffHz: 460},
  helicopter: {gain: 0.18, cutoffHz: 420},
}

export const EMPTY_AMBIENT_SAMPLE: AmbientSample = {
  x: 0,
  y: 150,
  z: 0,
  altitudeAboveGround: 0,
  pedestrianDensity: 0,
  urbanFactor: 0,
  trafficIntensity: 0,
  trafficSpeedNorm: 0,
  waterProximity: 0,
  natureProximity: 0,
  nightFactor: 0,
  rainIntensity: 0,
  enclosure: 'outdoor',
  walkingOnFoot: false,
  walkSpeed: 0,
  surface: 'asphalt',
}

export function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0
  return value <= 0 ? 0 : value >= 1 ? 1 : value
}

export function zeroLayerGains(): LayerGainMap {
  return {
    street: 0,
    traffic: 0,
    water: 0,
    birds: 0,
    crickets: 0,
    rain: 0,
    footsteps: 0,
  }
}

export function computeAltitudeAttenuation(altitudeAboveGround: number): number {
  if (!Number.isFinite(altitudeAboveGround) || altitudeAboveGround <= 18) return 1
  if (altitudeAboveGround >= 150) return 0.08
  const t = (altitudeAboveGround - 18) / (150 - 18)
  const smooth = t * t * (3 - 2 * t)
  return 1 - 0.92 * smooth
}

export function computeAmbientTargets(sample: AmbientSample): AmbientTargets {
  const alt = computeAltitudeAttenuation(sample.altitudeAboveGround)
  const night = clamp01(sample.nightFactor)
  const rain = clamp01(sample.rainIntensity)
  const ped = clamp01(sample.pedestrianDensity)
  const urban = clamp01(sample.urbanFactor)
  const trafficRaw = clamp01(sample.trafficIntensity)
  const speedNorm = clamp01(sample.trafficSpeedNorm)
  const waterRaw = clamp01(sample.waterProximity)
  const natureRaw = clamp01(sample.natureProximity)

  // 街道底噪：按附近行人密度调制，城区保留极柔和的底噪呼吸，深夜略降
  const nightStreetScale = 0.72 + 0.28 * (1 - night)
  const street = clamp01((0.2 * urban * (1 - 0.35 * night) + 0.8 * ped) * nightStreetScale * alt)

  // 车流：直接跟随交通系统车辆数与距离
  const traffic = clamp01(trafficRaw * alt)

  // 水声：靠近漓江/桃花江/榕杉湖出现
  const water = clamp01(waterRaw * alt)

  // 山林鸟鸣：山体/公园/绿地白天出现，入夜淡出，下雨压低（最多压低 88%）
  const daytime = clamp01(1 - night * 1.25)
  const rainBirdSuppress = clamp01(1 - rain * 0.88)
  const birds = clamp01(natureRaw * daytime * rainBirdSuppress * alt)

  // 夜间虫鸣：跟随游戏时钟入夜渐入、天亮渐出，公园/水边更丰润，雨天适度压低
  const nightInsect = clamp01((night - 0.1) / 0.8)
  const insectHabitat = 0.55 + 0.45 * Math.max(natureRaw, waterRaw * 0.6)
  const rainInsectSuppress = 1 - rain * 0.55
  const crickets = clamp01(nightInsect * insectHabitat * rainInsectSuppress * alt)

  // 雨声：直接联动现有天气系统，不受高空衰减
  const rainGain = rain

  // 脚步声：仅步行落地移动时激活（室内/地下步行不受外景低通压制）
  const walkSpeed = Number.isFinite(sample.walkSpeed) ? Math.max(0, sample.walkSpeed) : 0
  const footsteps = sample.walkingOnFoot && walkSpeed > 0.25
    ? clamp01(0.45 + 0.55 * clamp01(walkSpeed / 4.8))
    : 0

  const acoustic = ENCLOSURE_ACOUSTICS[sample.enclosure] ?? ENCLOSURE_ACOUSTICS.outdoor
  const trafficCutoffHz = 290 + speedNorm * 310

  return {
    layers: {
      street,
      traffic,
      water,
      birds,
      crickets,
      rain: rainGain,
      footsteps,
    },
    enclosureGain: acoustic.gain,
    enclosureCutoffHz: acoustic.cutoffHz,
    trafficCutoffHz,
  }
}

/**
 * Click-free slew-limited exponential crossfade.
 * Guarantees a full 0 -> 1 step takes >= minFullTransitionSec (>= 1.5 s) while settling smoothly.
 */
export function smoothTransition(
  current: number,
  target: number,
  dt: number,
  tau = AMBIENT_FADE_TAU_SEC,
  minFullTransitionSec = AMBIENT_MIN_TRANSITION_SEC,
): number {
  if (!Number.isFinite(dt) || dt <= 0) return current
  const diff = target - current
  if (Math.abs(diff) < 1e-5) return target
  const expStep = diff * (1 - Math.exp(-dt / Math.max(0.05, tau)))
  const maxStep = dt / Math.max(0.05, minFullTransitionSec)
  const delta = Math.abs(expStep) > maxStep ? Math.sign(diff) * maxStep : expStep
  return current + delta
}

/** Smooth filter cutoff transition in log2 frequency space (octaves per second). */
export function smoothCutoffHz(
  currentHz: number,
  targetHz: number,
  dt: number,
  tau = AMBIENT_FADE_TAU_SEC,
  minFullTransitionSec = AMBIENT_MIN_TRANSITION_SEC,
): number {
  const safeCur = Math.max(80, currentHz)
  const safeTgt = Math.max(80, targetHz)
  const logCur = Math.log2(safeCur)
  const logTgt = Math.log2(safeTgt)
  // Full outdoor (18000 Hz) <-> indoor (420 Hz) span is ~5.42 octaves.
  const maxOctavesPerSec = 5.42 / Math.max(0.05, minFullTransitionSec)
  const diff = logTgt - logCur
  if (Math.abs(diff) < 1e-4) return safeTgt
  const expStep = diff * (1 - Math.exp(-dt / Math.max(0.05, tau)))
  const maxStep = maxOctavesPerSec * Math.max(0, dt)
  const delta = Math.abs(expStep) > maxStep ? Math.sign(diff) * maxStep : expStep
  return Math.pow(2, logCur + delta)
}
