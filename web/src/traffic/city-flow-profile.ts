/**
 * Guilin real-city spatial heat, 24-hour diurnal tide, weather modulation, and
 * street-length quota profile for IDOK-640.
 *
 * Pure erasable TypeScript (zero external / JSON / Three.js imports) so it runs
 * directly under `node --experimental-strip-types`, `tsx`, and Vite builds.
 */

export type CityWeather = 'clear' | 'mist' | 'rain'

export type FlowZoneKind =
  | 'commercial'
  | 'pedestrian_mall'
  | 'scenic_commercial'
  | 'arterial_bridge'
  | 'waterfront'
  | 'transit_hub'
  | 'residential_alley'

export interface FlowZoneDef {
  readonly id: string
  readonly name: string
  readonly kind: FlowZoneKind
  /** World XZ anchor start (meters, East / South). For circular zones, bx/bz === ax/az. */
  readonly ax: number
  readonly az: number
  readonly bx: number
  readonly bz: number
  /** Smooth cosine falloff radius (meters) from point or corridor segment. */
  readonly radius: number
  /** Peak pedestrian density multiplier at the zone core (>= 1 boosts, < 1 quiets). */
  readonly pedBoost: number
  /** Peak motor/two-wheel density multiplier at the zone core. */
  readonly motorBoost: number
}

export interface SpatialHeatSample {
  readonly pedBoost: number
  readonly motorBoost: number
  readonly dominantKind: FlowZoneKind
  readonly dominantZoneId: string | null
  readonly dominantStrength: number
  readonly inPedestrianCore: boolean
}

export interface CityTideSample {
  readonly motorFactor: number
  readonly pedFactor: number
  readonly scooterShare: number
  readonly pedSpeedFactor: number
}

export interface RoadClassFactor {
  readonly motor: number
  readonly ped: number
  readonly priority: number
}

export interface StreetQuotaInput {
  readonly street: string
  readonly primaryCls: string
  readonly motorLenM: number
  readonly walkLenM: number
  readonly midX: number
  readonly midZ: number
  readonly isWalkGraphOnly: boolean
  readonly mobile: boolean
  readonly rules: {
    readonly carMin: number
    readonly carMax: number
    readonly personMin: number
    readonly personMax: number
  }
  readonly hour: number
  readonly weather: CityWeather
  readonly smoothedMotorTide?: number
  readonly smoothedPedTide?: number
}

export interface StreetQuotaResult {
  readonly motorTarget: number
  readonly pedTarget: number
  readonly priority: number
  readonly zoneKind: FlowZoneKind
}

/**
 * Real Guilin urban activity anchors projected via `lib/projection.ts` (`ll2xz`).
 * Coordinates align with `pipeline/landmarks.json` and `web/src/drinks/site.ts`.
 */
export const GUILIN_FLOW_ZONES: readonly FlowZoneDef[] = Object.freeze([
  {
    id: 'shizijie_hub',
    name: '十字街核心商圈',
    kind: 'commercial',
    ax: -879.8,
    az: -169.6,
    bx: -879.8,
    bz: -169.6,
    radius: 230,
    pedBoost: 1.9,
    motorBoost: 1.55,
  },
  {
    id: 'zhengyang_pedestrian',
    name: '正阳路步行街',
    kind: 'pedestrian_mall',
    ax: -608,
    az: -135,
    bx: -655,
    bz: 196,
    radius: 135,
    pedBoost: 2.35,
    motorBoost: 0.78,
  },
  {
    id: 'dongxixiang_wangcheng',
    name: '东西巷与靖江王城广场',
    kind: 'scenic_commercial',
    ax: -600,
    az: -150,
    bx: -589,
    bz: -227,
    radius: 165,
    pedBoost: 2.05,
    motorBoost: 0.9,
  },
  {
    id: 'zhongshan_mid_core',
    name: '中山中路与中心广场',
    kind: 'commercial',
    ax: -925,
    az: -165,
    bx: -1010,
    bz: 280,
    radius: 185,
    pedBoost: 1.85,
    motorBoost: 1.7,
  },
  {
    id: 'jiefang_bridge_corridor',
    name: '解放桥与解放东路跨江干道',
    kind: 'arterial_bridge',
    ax: -560,
    az: -85,
    bx: 180,
    bz: 120,
    radius: 170,
    pedBoost: 1.35,
    motorBoost: 1.85,
  },
  {
    id: 'shanhu_waterfront',
    name: '杉湖日月双塔滨水区',
    kind: 'waterfront',
    ax: -977,
    az: 631,
    bx: -890,
    bz: 440,
    radius: 240,
    pedBoost: 1.7,
    motorBoost: 1.05,
  },
  {
    id: 'ronghu_waterfront',
    name: '榕湖景区',
    kind: 'waterfront',
    ax: -1380,
    az: 240,
    bx: -1150,
    bz: 260,
    radius: 220,
    pedBoost: 1.55,
    motorBoost: 0.95,
  },
  {
    id: 'binjiang_riverside',
    name: '滨江路漓江畔',
    kind: 'waterfront',
    ax: -545,
    az: -50,
    bx: -565,
    bz: 580,
    radius: 175,
    pedBoost: 1.6,
    motorBoost: 1.05,
  },
  {
    id: 'guilin_station_hub',
    name: '桂林站交通枢纽',
    kind: 'transit_hub',
    ax: -2190.8,
    az: 1786.2,
    bx: -2018,
    bz: 2163,
    radius: 280,
    pedBoost: 1.75,
    motorBoost: 1.65,
  },
])

const ROAD_CLASS_TABLE: Readonly<Record<string, RoadClassFactor>> = Object.freeze({
  trunk: {motor: 1.48, ped: 1.18, priority: 3.0},
  primary: {motor: 1.24, ped: 1.08, priority: 2.5},
  secondary: {motor: 0.82, ped: 0.88, priority: 1.6},
  pedestrian: {motor: 0, ped: 1.65, priority: 2.8},
  tertiary: {motor: 0, ped: 0.48, priority: 0.9},
  residential: {motor: 0, ped: 0.4, priority: 0.7},
  living_street: {motor: 0, ped: 0.45, priority: 0.8},
  unclassified: {motor: 0, ped: 0.36, priority: 0.65},
  service: {motor: 0, ped: 0.32, priority: 0.55},
})

export function getRoadClassFactor(cls: string | undefined): RoadClassFactor {
  const norm = (cls ?? '').replace(/_link$/, '')
  return ROAD_CLASS_TABLE[norm] ?? {motor: 0.75, ped: 0.75, priority: 1.0}
}

function distPointToSeg(px: number, pz: number, ax: number, az: number, bx: number, bz: number): number {
  const dx = bx - ax
  const dz = bz - az
  const lenSq = dx * dx + dz * dz
  if (lenSq <= 1e-6) return Math.hypot(px - ax, pz - az)
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / lenSq))
  return Math.hypot(px - (ax + dx * t), pz - (az + dz * t))
}

function smoothCosineFalloff(dist: number, radius: number): number {
  if (dist >= radius || radius <= 0) return 0
  const u = dist / radius
  return 0.5 * (1 + Math.cos(Math.PI * u))
}

/**
 * Evaluates Guilin spatial urban heat at world `(x, z)` using smooth radial/corridor
 * falloff with capped superposition so overlapping hubs never explode counts.
 */
export function sampleSpatialHeat(x: number, z: number): SpatialHeatSample {
  let pedAdd = 0
  let motorMulLog = 0
  let bestStrength = 0
  let dominantKind: FlowZoneKind = 'residential_alley'
  let dominantZoneId: string | null = null
  let inPedestrianCore = false

  for (let i = 0; i < GUILIN_FLOW_ZONES.length; i++) {
    const zone = GUILIN_FLOW_ZONES[i]
    const dist = distPointToSeg(x, z, zone.ax, zone.az, zone.bx, zone.bz)
    const w = smoothCosineFalloff(dist, zone.radius)
    if (w <= 1e-4) continue
    pedAdd += (zone.pedBoost - 1) * w
    motorMulLog += Math.log(Math.max(0.25, zone.motorBoost)) * w
    if (w > bestStrength) {
      bestStrength = w
      dominantKind = zone.kind
      dominantZoneId = zone.id
    }
    if ((zone.kind === 'pedestrian_mall' || zone.kind === 'scenic_commercial') && w >= 0.32) {
      inPedestrianCore = true
    }
  }

  const pedBoost = Math.max(0.55, Math.min(2.6, 1 + Math.min(1.6, pedAdd)))
  const motorBoost = Math.max(0.55, Math.min(2.15, Math.exp(Math.max(-0.5, Math.min(0.76, motorMulLog)))))
  return {
    pedBoost,
    motorBoost,
    dominantKind,
    dominantZoneId,
    dominantStrength: bestStrength,
    inPedestrianCore,
  }
}

interface TideKeyframe {
  readonly hour: number
  readonly motorArterial: number
  readonly motorNormal: number
  readonly pedCore: number
  readonly pedWaterfront: number
  readonly pedNormal: number
  readonly scooterShare: number
}

// 24h Guilin urban rhythm:
// - 07:30-09:00 morning rush: arterial cars + heavy Guilin e-bike commute wave
// - 12:00-14:00 midday dining/commercial uptick
// - 14:30-17:30 afternoon shopping & tourism ramp
// - 17:30-19:30 evening twin peak: commute traffic + vibrant pedestrian malls & riverbanks
// - 19:30-22:00 Guilin nightlife: arterial traffic cools while Zhengyang / Dongxixiang / Two Rivers & Four Lakes stay lively
// - 23:00-05:30 late night calm & sparse
const TIDE_KEYS: readonly TideKeyframe[] = Object.freeze([
  {hour: 0.0, motorArterial: 0.34, motorNormal: 0.3, pedCore: 0.24, pedWaterfront: 0.28, pedNormal: 0.18, scooterShare: 0.27},
  {hour: 4.5, motorArterial: 0.3, motorNormal: 0.28, pedCore: 0.16, pedWaterfront: 0.2, pedNormal: 0.15, scooterShare: 0.26},
  {hour: 6.5, motorArterial: 0.72, motorNormal: 0.65, pedCore: 0.68, pedWaterfront: 0.96, pedNormal: 0.74, scooterShare: 0.39},
  {hour: 8.1, motorArterial: 1.62, motorNormal: 1.38, pedCore: 1.15, pedWaterfront: 1.05, pedNormal: 1.18, scooterShare: 0.49},
  {hour: 10.2, motorArterial: 1.05, motorNormal: 1.0, pedCore: 1.2, pedWaterfront: 1.08, pedNormal: 1.0, scooterShare: 0.38},
  {hour: 12.5, motorArterial: 1.12, motorNormal: 1.06, pedCore: 1.38, pedWaterfront: 1.12, pedNormal: 1.14, scooterShare: 0.41},
  {hour: 15.5, motorArterial: 1.15, motorNormal: 1.08, pedCore: 1.46, pedWaterfront: 1.38, pedNormal: 1.12, scooterShare: 0.4},
  {hour: 18.0, motorArterial: 1.7, motorNormal: 1.46, pedCore: 1.72, pedWaterfront: 1.68, pedNormal: 1.36, scooterShare: 0.5},
  {hour: 20.5, motorArterial: 0.92, motorNormal: 0.84, pedCore: 1.62, pedWaterfront: 1.6, pedNormal: 0.88, scooterShare: 0.37},
  {hour: 22.5, motorArterial: 0.48, motorNormal: 0.42, pedCore: 0.58, pedWaterfront: 0.54, pedNormal: 0.34, scooterShare: 0.3},
  {hour: 24.0, motorArterial: 0.34, motorNormal: 0.3, pedCore: 0.24, pedWaterfront: 0.28, pedNormal: 0.18, scooterShare: 0.27},
])

function smoothstep01(t: number): number {
  const c = Math.max(0, Math.min(1, t))
  return c * c * (3 - 2 * c)
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t
}

/**
 * Samples continuous 24h diurnal tide + weather modulation for a given urban zone kind.
 */
export function sampleCityTide(
  rawHour: number,
  weather: CityWeather = 'clear',
  zoneKind: FlowZoneKind = 'commercial',
): CityTideSample {
  const hour = Number.isFinite(rawHour) ? ((rawHour % 24) + 24) % 24 : 10
  let idx = 0
  while (idx < TIDE_KEYS.length - 2 && TIDE_KEYS[idx + 1].hour <= hour) idx++
  const k0 = TIDE_KEYS[idx]
  const k1 = TIDE_KEYS[idx + 1]
  const span = Math.max(1e-4, k1.hour - k0.hour)
  const t = smoothstep01((hour - k0.hour) / span)

  const motorArterial = lerp(k0.motorArterial, k1.motorArterial, t)
  const motorNormal = lerp(k0.motorNormal, k1.motorNormal, t)
  const pedCore = lerp(k0.pedCore, k1.pedCore, t)
  const pedWaterfront = lerp(k0.pedWaterfront, k1.pedWaterfront, t)
  const pedNormal = lerp(k0.pedNormal, k1.pedNormal, t)
  let scooterShare = lerp(k0.scooterShare, k1.scooterShare, t)

  let motorFactor =
    zoneKind === 'arterial_bridge' || zoneKind === 'transit_hub'
      ? motorArterial
      : zoneKind === 'commercial'
        ? lerp(motorNormal, motorArterial, 0.55)
        : motorNormal

  let pedFactor =
    zoneKind === 'pedestrian_mall' || zoneKind === 'scenic_commercial' || zoneKind === 'commercial'
      ? pedCore
      : zoneKind === 'waterfront'
        ? pedWaterfront
        : pedNormal

  let pedSpeedFactor = 1.0
  if (weather === 'rain') {
    pedFactor *= 0.58
    motorFactor *= 1.08
    scooterShare = Math.max(0.2, scooterShare - 0.08)
    pedSpeedFactor = 1.1
  } else if (weather === 'mist') {
    pedFactor *= 0.88
    motorFactor *= 0.94
    scooterShare = Math.max(0.22, scooterShare - 0.03)
  }

  return {
    motorFactor,
    pedFactor,
    scooterShare: Math.max(0.2, Math.min(0.56, scooterShare)),
    pedSpeedFactor,
  }
}

/**
 * Exponential smoothing step for rate-limiting rapid game-clock tides (1 game hour = 1 real minute).
 */
export function stepSmoothedValue(current: number, target: number, dtSec: number, tauSec = 10): number {
  if (!Number.isFinite(current)) return target
  if (dtSec <= 0 || tauSec <= 0) return target
  const alpha = 1 - Math.exp(-dtSec / tauSec)
  return current + (target - current) * alpha
}

/**
 * Computes per-street motor & pedestrian target quotas combining road grade, visible
 * segment length, spatial urban heat, and diurnal/weather tide.
 */
export function computeStreetQuota(input: StreetQuotaInput): StreetQuotaResult {
  const isAnon = input.street.startsWith('@')
  const heat = sampleSpatialHeat(input.midX, input.midZ)
  const effectiveCls =
    input.isWalkGraphOnly && heat.inPedestrianCore ? 'pedestrian' : input.primaryCls
  const clsFactor = getRoadClassFactor(effectiveCls)
  const tide = sampleCityTide(input.hour, input.weather, heat.dominantKind)

  const motorTide = input.smoothedMotorTide !== undefined
    ? lerp(tide.motorFactor, input.smoothedMotorTide, 0.5)
    : tide.motorFactor
  const pedTide = input.smoothedPedTide !== undefined
    ? lerp(tide.pedFactor, input.smoothedPedTide, 0.5)
    : tide.pedFactor

  const deviceScale = input.mobile ? 0.62 : 1.0
  const anonPenalty = isAnon ? 0.52 : 1.0

  // Length normalization: short connector stubs get modest caps; long major avenues earn higher quotas.
  const motorLenScale = input.motorLenM > 0 ? Math.max(0.45, Math.min(2.35, Math.sqrt(input.motorLenM / 130))) : 0
  const walkLenScale = input.walkLenM > 0 ? Math.max(0.45, Math.min(2.5, Math.sqrt(input.walkLenM / 110))) : 0

  const baseCar = input.mobile ? input.rules.carMin : (input.rules.carMin + input.rules.carMax) * 0.5
  const basePed = input.mobile ? input.rules.personMin : (input.rules.personMin + input.rules.personMax) * 0.5

  let motorTarget = 0
  if (!input.isWalkGraphOnly && input.motorLenM > 0 && clsFactor.motor > 0) {
    const rawMotor = baseCar * 1.24 * motorLenScale * clsFactor.motor * heat.motorBoost * motorTide * anonPenalty * deviceScale
    const motorCap = isAnon ? (input.mobile ? 2 : 3) : (input.mobile ? 7 : 12)
    motorTarget = Math.max(1, Math.min(motorCap, Math.round(rawMotor)))
  }

  let pedTarget = 0
  if (input.walkLenM > 0 && clsFactor.ped > 0) {
    const isAlleyWalk = input.street.startsWith('@walk:alley:')
    const rawPed = basePed * (isAlleyWalk ? 0.52 : 0.88) * walkLenScale * clsFactor.ped * heat.pedBoost * pedTide * anonPenalty * deviceScale
    const rainCapScale = input.weather === 'rain' ? 0.65 : input.weather === 'mist' ? 0.9 : 1.0
    const basePedCap = isAlleyWalk
      ? (input.mobile ? 2 : 3)
      : input.isWalkGraphOnly
        ? heat.inPedestrianCore
          ? (input.mobile ? 10 : 20)
          : (input.mobile ? 2 : 4)
        : isAnon
          ? (input.mobile ? 2 : 4)
          : (input.mobile ? 8 : 14)
    const pedCap = Math.max(1, Math.round(basePedCap * rainCapScale))
    const minPed = (input.isWalkGraphOnly && !heat.inPedestrianCore) || isAlleyWalk
      ? (rawPed >= 0.55 ? 1 : 0)
      : (rawPed >= 0.45 ? 1 : 0)
    pedTarget = Math.max(minPed, Math.min(pedCap, Math.round(rawPed)))
  }

  const priority =
    clsFactor.priority *
    (heat.pedBoost * 0.6 + heat.motorBoost * 0.4) *
    (isAnon ? 0.45 : 1.0) *
    (input.isWalkGraphOnly && heat.inPedestrianCore ? 1.35 : 1.0)

  return {
    motorTarget,
    pedTarget,
    priority,
    zoneKind: heat.dominantKind,
  }
}
