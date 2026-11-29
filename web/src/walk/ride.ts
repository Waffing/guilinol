import R from '@dimforge/rapier3d-compat'
import * as T from 'three'
import type {Stream} from '../stream'
import type {Tile} from '../world'
import {clearAvatarPose, getAvatarJoints} from './avatar-rig'
import {headlightPolicyFor} from './vehicle-lights'
import {
  applyKnockdownPose,
  createKnockdownState,
  type KnockdownController,
  type KnockdownSnapshot,
} from './knockdown'
import {
  BICYCLE_DEFAULT_GEAR,
  EBIKE_COMPLIANT_CAP_KMH,
  EBIKE_DEFAULT_GEAR,
  EBIKE_UPGRADE_MAX_KMH,
  bicycleConfig,
  bicycleGearConfigs,
  bikeConfig as bcfg,
  ebikeBatteryConfig,
  ebikeRealFeaturesConfig,
  resolveEbikeKind,
  resolveEbikeProfile,
  resolvePersonalEbikeProfile,
  twoWheelCrashFlowConfig,
  walkConfig as wcfg,
  type EbikeBatteryStatus,
  type EbikeGearProfile,
  type EbikeHeadlightMode,
  type EbikeTier,
  type EbikeTurnSignal,
  type EbikeUpgradeMods,
  type EbikeVehicleType,
  type NormalizedEbikeUpgrades,
  type PersonalEbikeTierId,
  type ResolvedEbikeProfile,
  type TwoWheelCrashPhase,
  type TwoWheelCrashReason,
} from './config'

import {
  clampHeadlightForVehicle,
  createSharedTurnSlipDetector,
  hasEbikeParkGear,
  isSharedEbike,
  isSharedEbikeGearLocked,
  isSharedHeadlightSwitchLocked,
  type SharedTurnSlipStats,
} from './shared-ebike-logic'

export type RideKind = 'bike' | 'bicycle'
export type ExtendedTwoWheelCrashReason = TwoWheelCrashReason | 'slip'
export type TwoWheelCrashCause = '' | 'shared_turn_slip'

export interface EbikeStepControl {
  wheelie?: boolean | number
  tuck?: boolean
  gearDelta?: number
  gearSelect?: number | null
  parkToggle?: boolean
  kickstandToggle?: boolean
  headlightCycle?: boolean
  turnLeftToggle?: boolean
  turnRightToggle?: boolean
  hazardToggle?: boolean
  horn?: boolean
  cruiseToggle?: boolean
}

export interface EbikeMountOptions {
  vehicleType?: EbikeVehicleType
  tier?: EbikeTier
  modelId?: PersonalEbikeTierId | null
  durabilityPct?: number
  batteryPct?: number
  mods?: EbikeUpgradeMods | null
  keepGear?: boolean
  drainEnabled?: boolean
  autoCrash?: boolean
  parkStart?: boolean
  /** IDOK-502: optional computed night level (0 day … 1 night) so headlights track the sky, not the clock. */
  envNight?: number
  envHour?: number
  sharedSlipEnabled?: boolean
  sharedSlipRng?: (() => number) | null
  sharedSlipMountGraceSec?: number
}

export interface TwoWheelSurfaceState {
  wet?: boolean
  offRoad?: boolean
}

export interface TwoWheelCrashWorldProbe {
  canPlaceWorld?: (wx: number, wy: number, wz: number) => boolean
  supportYWorld?: (wx: number, wz: number, refY: number) => number
}

export interface TwoWheelCrashInput {
  standUp?: boolean
  pickup?: boolean
  recover?: boolean
  moveHeld?: boolean
  autoStand?: boolean
  mashRecover?: boolean
  requireKnockdownMash?: boolean
}

export interface TwoWheelPickupResult {
  ok: boolean
  reason?: 'not_down' | 'rider_must_stand_first' | 'too_far' | 'already_picking_up'
  distance?: number
  standSpot?: {x: number; y: number; z: number; yaw: number}
}

export interface TwoWheelCrashSnapshot {
  phase: TwoWheelCrashPhase
  reason: ExtendedTwoWheelCrashReason
  cause: TwoWheelCrashCause
  side: -1 | 1
  kind: RideKind
  bikePos: {x: number; y: number; z: number}
  bikeYaw: number
  bikeRoll: number
  bikePitch: number
  riderPos: {x: number; y: number; z: number}
  riderYaw: number
  pickupSpot: {x: number; y: number; z: number; yaw: number}
  bikeSlideSpeed: number
  riderSlideSpeed: number
  distToBike: number
  elapsed: number
  phaseElapsed: number
  riderStandProgress: number
  pickupProgress: number
  bikeIsDown: boolean
  riderIsDown: boolean
  riderOnFoot: boolean
  canStandUp: boolean
  canPickup: boolean
  justRecoveredToRide: boolean
  knockdown: KnockdownSnapshot
}

export interface EbikeDynamicTelemetry {
  kind: RideKind
  vehicleType: EbikeVehicleType
  isShared: boolean
  tier: EbikeVehicleType
  tierLabel: string
  badge: string
  gear: number
  gearCount: number
  gearLabel: string
  gearHint: string
  speed: number
  kmh: number
  maxKmh: number
  targetKmh: number
  tierMaxKmh: number
  compliantCapKmh: number
  battery: number
  batteryPct: number
  batteryStatus: EbikeBatteryStatus
  lowBattery: boolean
  criticalBattery: boolean
  batteryDepleted: boolean
  lowBatteryCapKmh: number | null
  drainPerSec: number
  lean: number
  leanDeg: number
  leanRateDegPerSec: number
  leanLimit: number
  gripLimitRad: number
  mandatoryFallLeanRad: number
  mandatoryFallDeg: number
  effectiveFallLeanRad: number
  effectiveFallDeg: number
  leanDangerRatio: number
  crashRisk: number
  /** 0..1 wheelie side-balance (hard/fast turn on the back wheel); 1 = tip over. */
  wheelieTip: number
  wheelie: number
  wheelieVel: number
  longPitch: number
  tucking: boolean
  braking: boolean
  parkLocked: boolean
  kickstandDown: boolean
  throttleBlockedByPark: boolean
  parkWarnSeq: number
  headlight: EbikeHeadlightMode
  taillight: boolean
  brakeLight: boolean
  turnSignal: EbikeTurnSignal
  leftSignalLit: boolean
  rightSignalLit: boolean
  hazard: boolean
  blinkOn: boolean
  blinkPhase: number
  hornActive: boolean
  hornSeq: number
  cruiseControl: boolean
  cruiseTargetKmh: number
  wetSurface: boolean
  offRoadSurface: boolean
  crashPhase: TwoWheelCrashPhase
  crashReason: ExtendedTwoWheelCrashReason
  crashCause: TwoWheelCrashCause
  crashSide: -1 | 1
  bikeIsDown: boolean
  riderOnFoot: boolean
  canStandUp: boolean
  canPickup: boolean
  upgrades: NormalizedEbikeUpgrades
  upgraded: boolean
}

type Kind = 'ground'|'overview'|'road'|'deck'|'deckThin'|'building'|'peak'|'tree'|'rail'|'sidewalk'|'landmark'
type SurfaceHit = {y:number; slope:number} | null

export interface DismountContext {
  world: R.World
  capsule: R.Collider
  shape: R.Capsule
  kinds: Map<number, Kind>
  stream: Stream
  tileAt: (x:number, z:number)=>Tile|undefined
  surface: (x:number, z:number, kind:Kind, origin?:number, reach?:number)=>SurfaceHit
  wet: (x:number, z:number)=>boolean
  insideHouse: (x:number, z:number)=>boolean
}

export interface BikeHullHit {
  blocked: boolean
  reason: '' | 'building' | 'collision'
  normalX: number
  normalZ: number
  wasOverlapping?: boolean
}

export interface BikeMoveContext {
  pos: {x:number; y:number; z:number}
  next: {x:number; z:number}
  move: {x:number; z:number}
  heading: number
  speed: number
  step: number
  pavement: (x:number, z:number)=>boolean
  insideHouse: (x:number, z:number)=>boolean
  blockedAt: (x:number, y:number, z:number)=>boolean
  collisionKind: (dirX:number, dirZ:number)=>'building'|'collision'|''
  collisionBlocked?: boolean
  wetSurface?: boolean
  probeHull?: (
    prevX: number,
    prevZ: number,
    nextX: number,
    nextZ: number,
    heading: number,
    dirSign: -1 | 0 | 1,
    kind: RideKind,
  ) => BikeHullHit
  stopBike: ()=>void
  dampBike: (step:number)=>number
  capOffRoad: (step:number, limit:number)=>number
}

export type MountCheckResult =
  | {ok: true; x: number; y: number; z: number; bikeY: number; shifted: boolean}
  | {ok: false; reason: 'height'|'blocked'|'narrow'}

const IDENTITY = {x:0, y:0, z:0, w:1}
const OFF_ROAD_CAP = 4.2
/**
 * IDOK-153 wheelie model (Rock 11-22): lift-rate multiplier, hard max angle 52°, and no "held too long" loop-out.
 * The only way to fall out of a wheelie is turning too hard / too fast on the back wheel: the front tyre is in the
 * air, so all cornering load sits on the rear contact patch and the rider's balance. Lateral acceleration
 * (speed × yaw rate) above a limit that shrinks as the front rises, plus yanking the bars, fills a tip meter;
 * calm riding drains it. Meter 1 → the bike tips over toward the turn.
 */
const WHEELIE_SENSITIVITY = .5
const WHEELIE_MAX_RAD = 52 * Math.PI / 180
/** Lateral acceleration (m/s²) a wheelie tolerates at a low front lift → at the 52° max. */
const WHEELIE_TURN_LAT_LOW = 4.2
const WHEELIE_TURN_LAT_MAX = 2.2
/** Steering-input change rate (full-lock per second) tolerated at max lift before a bar yank starts to count. */
const WHEELIE_STEER_JERK_SAFE = 2.6
/** Tip meter fill gain (per second, per unit of overload) and calm-riding drain (per second). */
const WHEELIE_TIP_GAIN = 2.4
const WHEELIE_TIP_DRAIN = 1.2
const MOUNT_OFFSETS: readonly [number, number][] = [
  [.45, 0], [-.45, 0], [0, .45], [0, -.45],
  [.35, .35], [-.35, .35], [.35, -.35], [-.35, -.35],
  [.85, 0], [-.85, 0], [0, .85], [0, -.85],
  [.6, .6], [-.6, .6], [.6, -.6], [-.6, -.6],
]
const DISMOUNT_OFFSETS: readonly [number, number][] = [
  [-1.05, -.2],
  [1.05, -.2],
  [0, -1.45],
  [-1.15, .6],
  [1.15, .6],
  [0, 1.55],
  [0, 0],
]
const JOINT_NAMES = ['ThighL', 'ThighR', 'ShinL', 'ShinR', 'ArmL', 'ArmR', 'ForearmL', 'ForearmR', 'Torso', 'Head'] as const
type JointName = (typeof JOINT_NAMES)[number]

let wallRay: R.Ray | undefined

function smoothstep(t: number) {
  const c = T.MathUtils.clamp(t, 0, 1)
  return c * c * (3 - 2 * c)
}

function deadzone(value: number, threshold: number) {
  const abs = Math.abs(value)
  if (abs <= threshold) return 0
  return Math.sign(value) * (abs - threshold) / (1 - threshold)
}

function shortestAngle(from: number, to: number) {
  return Math.atan2(Math.sin(to - from), Math.cos(to - from))
}

function turnRate(speed: number, spec = bcfg, maxSpeed = spec.maxSpeed) {
  const s = T.MathUtils.clamp(Math.abs(speed) / Math.max(.5, maxSpeed), 0, 1)
  if (s <= .4) return T.MathUtils.lerp(spec.pivotTurn, spec.peakTurn, smoothstep(s / .4))
  return T.MathUtils.lerp(spec.peakTurn, spec.topTurn, smoothstep((s - .4) / .6))
}

function batteryStatusOf(pct: number): EbikeBatteryStatus {
  if (pct <= 0) return 'empty'
  if (pct <= ebikeBatteryConfig.criticalThresholdPct) return 'critical'
  if (pct <= ebikeBatteryConfig.lowThresholdPct) return 'low'
  return 'normal'
}

function computeBatteryLimits(pct: number): {
  status: EbikeBatteryStatus
  lowBattery: boolean
  capKmh: number | null
  accelMul: number
} {
  const status = batteryStatusOf(pct)
  if (status === 'normal') return {status, lowBattery: false, capKmh: null, accelMul: 1}
  if (status === 'empty') {
    return {status, lowBattery: true, capKmh: ebikeBatteryConfig.emptyCapKmh, accelMul: ebikeBatteryConfig.emptyAccelMul}
  }
  if (status === 'critical') {
    const t = T.MathUtils.clamp(pct / Math.max(1e-3, ebikeBatteryConfig.criticalThresholdPct), 0, 1)
    return {
      status,
      lowBattery: true,
      capKmh: +T.MathUtils.lerp(ebikeBatteryConfig.emptyCapKmh, ebikeBatteryConfig.criticalCapKmh, t).toFixed(2),
      accelMul: ebikeBatteryConfig.emptyAccelMul,
    }
  }
  const span = Math.max(1e-3, ebikeBatteryConfig.lowThresholdPct - ebikeBatteryConfig.criticalThresholdPct)
  const t = T.MathUtils.clamp((pct - ebikeBatteryConfig.criticalThresholdPct) / span, 0, 1)
  return {
    status,
    lowBattery: true,
    capKmh: +T.MathUtils.lerp(ebikeBatteryConfig.criticalCapKmh, ebikeBatteryConfig.lowCapKmh, t).toFixed(2),
    accelMul: ebikeBatteryConfig.lowAccelMul,
  }
}

/** Shows non-intrusive toast when mounting/dismounting or crash pickup is blocked. */
export function notifyDismountBlocked(message = '这里太窄了，挪一挪再下车') {
  if (typeof window === 'undefined') return
  window.dispatchEvent(new CustomEvent('walk:toast', {detail: {text: message, ms: 2400}}))
}

function isWallBlocker(kind: Kind | undefined) {
  return kind === 'building' || kind === 'rail' || kind === 'peak' || kind === 'landmark' || kind === 'tree' || kind === 'deck' || kind === 'deckThin'
}

function localSupport(ctx: DismountContext, x: number, z: number, refY: number) {
  const deck = ctx.surface(x, z, 'deck', refY + .35, 1.4)
  const validDeck = deck && deck.y <= refY + .35 ? deck : null
  const lm = ctx.surface(x, z, 'landmark', refY + .35, 1.4)
  const validLm = lm && lm.slope <= wcfg.slope && lm.y <= refY + .35 ? lm : null
  const bridgeDeck = validDeck && validLm ? (validLm.y > validDeck.y ? validLm : validDeck) : (validDeck ?? validLm)
  const support = bridgeDeck ?? ctx.surface(x, z, 'sidewalk') ?? ctx.surface(x, z, 'road') ?? ctx.surface(x, z, 'ground')
  if (!support || support.slope > wcfg.slope || (!bridgeDeck && ctx.wet(x, z))) return null
  const peak = ctx.surface(x, z, 'peak')
  if (peak && peak.y > support.y + .05) return null
  return support
}

function segmentBlocked(ctx: DismountContext, x0: number, z0: number, x1: number, z1: number, baseY: number, trimEnd = 0) {
  const dx = x1 - x0, dz = z1 - z0, dist = Math.hypot(dx, dz)
  const len = dist - trimEnd
  if (len <= .05) return false
  wallRay ??= new R.Ray({x: 0, y: 0, z: 0}, {x: 0, y: 0, z: -1})
  wallRay.dir.x = dx / dist; wallRay.dir.y = 0; wallRay.dir.z = dz / dist
  for (const offset of [.5, 1.25]) {
    wallRay.origin.x = x0; wallRay.origin.y = baseY + offset; wallRay.origin.z = z0
    if (ctx.world.castRay(wallRay, len, true, undefined, undefined, ctx.capsule, undefined, coll => isWallBlocker(ctx.kinds.get(coll.handle)))) {
      return true
    }
  }
  return false
}

function standClear(ctx: DismountContext, x: number, y: number, z: number) {
  return !ctx.world.intersectionWithShape({x, y, z}, IDENTITY, ctx.shape, undefined, undefined, ctx.capsule)
}

/** Probes 7 local spots beside the parked bike with height-diff, horizontal dual-ray LOS, and capsule checks. */
export function probeLocalDismount(ctx: DismountContext, cx: number, cz: number, heading: number, bikeY: number) {
  const fx = -Math.sin(heading), fz = -Math.cos(heading)
  const rx = Math.cos(heading), rz = -Math.sin(heading)
  for (let i = 0; i < DISMOUNT_OFFSETS.length; i++) {
    const [side, fwd] = DISMOUNT_OFFSETS[i]
    const dx = side * rx + fwd * fx, dz = side * rz + fwd * fz
    const x = cx + dx, z = cz + dz
    const tile = ctx.tileAt(x, z)
    if (!tile || !ctx.stream.loaded.has(tile) || ctx.insideHouse(x, z)) continue
    const support = localSupport(ctx, x, z, bikeY)
    if (!support || Math.abs(support.y - bikeY) > .85) continue
    if (segmentBlocked(ctx, cx, cz, x, z, Math.max(bikeY, support.y))) continue
    const y = support.y + wcfg.height / 2 + .055
    if (!standClear(ctx, x, y, z)) continue
    return {x, y, z, rule: i === DISMOUNT_OFFSETS.length - 1 ? 'local-origin' : `local-${i}`}
  }
  return null
}

/** Validates Y elevation gap, wall/rail LOS between player and bike, and capsule clearance before mounting. */
export function probeLocalMount(ctx: DismountContext, px: number, py: number, pz: number, bx: number, by: number, bz: number): MountCheckResult {
  if (Math.abs(by - py) > 1.5) return {ok: false, reason: 'height'}
  if (segmentBlocked(ctx, px, pz, bx, bz, Math.max(py, by))) return {ok: false, reason: 'blocked'}

  const tryPlace = (x: number, z: number, shifted: boolean): MountCheckResult | null => {
    const tile = ctx.tileAt(x, z)
    if (!tile || !ctx.stream.loaded.has(tile) || ctx.insideHouse(x, z)) return null
    const support = localSupport(ctx, x, z, by)
    if (!support || Math.abs(support.y - by) > .85) return null
    if (shifted && (
      segmentBlocked(ctx, px, pz, x, z, Math.max(py, support.y))
      || segmentBlocked(ctx, bx, bz, x, z, Math.max(by, support.y))
    )) return null
    const y = support.y + wcfg.height / 2 + .055
    if (!standClear(ctx, x, y, z)) return null
    return {ok: true, x, y, z, bikeY: support.y, shifted}
  }

  const direct = tryPlace(bx, bz, false)
  if (direct) return direct
  for (const [ox, oz] of MOUNT_OFFSETS) {
    const res = tryPlace(bx + ox, bz + oz, true)
    if (res) return res
  }
  return {ok: false, reason: 'narrow'}
}

function isVerifyMode(): boolean {
  if (typeof location === 'undefined') return false
  return new URLSearchParams(location.search).has('verify')
}

function isVerifySilentMode(): boolean {
  if (typeof location === 'undefined') return false
  const p = new URLSearchParams(location.search)
  return p.has('verify') && p.get('stunt') !== '1'
}

function emitToast(text: string, ms = 2400) {
  if (typeof window === 'undefined') return
  window.dispatchEvent(new CustomEvent('walk:toast', {detail: {text, ms}}))
}

/**
 * Unified two-wheel dynamics & crash recovery controller for normal/shared e-bikes AND pedal bicycles:
 * - Distinct tactile manual gears on both e-bike (D1/D2/D3/S) and bicycle (1挡/2挡/3挡)
 * - Longitudinal coasting inertia, slope gravity pull, and torque-coupled wheelie pitch dynamics
 * - Hair-trigger crash detection: lowside corner slip (amplified by wet/off-road/braking), wheelie loopout, and wall/curb impact
 * - Realistic multi-phase crash recovery state machine: sliding -> downed -> rider_rising -> bike_down -> picking_up -> upright
 *   (vehicle remains lying sideways on ground while rider gets up on foot first, then walks close to lift & right it).
 */
export function createBikeControl() {
  let speed = 0, heading = 0, lean = 0, pitch = 0, steerInput = 0, revHold = 0
  let onPavement = false, wetSurface = false, offRoadSurface = false
  let kind: RideKind = 'bike'
  let vehicleType: EbikeVehicleType = 'normal'
  let modelId: PersonalEbikeTierId | null = null
  let durabilityPct = 100
  let mods: EbikeUpgradeMods | null = null
  const computeActiveProfile = () =>
    vehicleType === 'normal' && modelId
      ? resolvePersonalEbikeProfile(modelId, mods, durabilityPct)
      : resolveEbikeProfile(vehicleType, mods)
  let profile: ResolvedEbikeProfile = computeActiveProfile()
  let gear = EBIKE_DEFAULT_GEAR
  let batteryPct = 100
  let lastBatteryStatus: EbikeBatteryStatus = 'normal'
  let drainEnabledOverride: boolean | undefined
  let autoCrashOverride: boolean | undefined
  let drainPerSec = 0
  let wheelie = 0
  let wheelieVel = 0
  let wheelieLoad = 0
  let longPitch = 0
  /** 0..1 wheelie side-balance meter: fills when turning too hard / too fast on the back wheel; 1 = tip over (IDOK-153). */
  let wheelieTip = 0
  let wheelieSteerPrev = 0
  let tucking = false
  let braking = false
  let brakeInLeanHold = 0
  let hardBrakeSlipHold = 0
  let gripLimitRad = bcfg.crash.mandatoryFallLeanRad
  let crashRisk = 0
  let leanRateNow = 0

  // Real e-bike operational features: P-gear park lock, kickstand, lights, turn signals, hazard, horn, cruise control
  let parkLocked = false
  let kickstandDown = false
  let brakeUnlockHold = 0
  let throttleBlockedByPark = false
  let parkWarnSeq = 0
  let prevThrottlePressed = false
  let headlight: EbikeHeadlightMode = 'off'
  let headlightManual = false
  let turnSignal: EbikeTurnSignal = 'off'
  let turnCancelYawAccum = 0
  let turnStraightHold = 0
  let hazard = false
  let blinkPhase = 0
  let blinkOn = false
  let hornActive = false
  let hornTimer = 0
  let hornSeq = 0
  let prevHornReq = false
  let cruiseControl = false
  let cruiseTargetSpeed = 0

  // Crash & rider-first-rise state machine
  let bikePos = {x: 0, y: 0, z: 0}
  let riderPos = {x: 0, y: 0, z: 0}
  let crashPhase: TwoWheelCrashPhase = 'none'
  let crashReason: ExtendedTwoWheelCrashReason = ''
  let crashCause: TwoWheelCrashCause = ''
  let crashSide: -1 | 1 = 1
  let sharedSlipEnabled = false
  let sharedSlipRng: (() => number) | null = null
  let sharedSlipDetector = createSharedTurnSlipDetector()
  let lastGearLockToastAt = 0
  let lastLightLockToastAt = 0
  let crashElapsed = 0
  let phaseElapsed = 0
  let bikeRoll = 0
  let bikeYaw = 0
  let riderYaw = 0
  let bikeSlideSpeed = 0
  let riderSlideSpeed = 0
  let riderStandProgress = 0
  let pickupProgress = 0
  let pickupStartRoll = 0
  let justRecoveredToRide = false

  function spec() {
    return kind === 'bicycle' ? bicycleConfig : bcfg
  }

  function activeGears(): readonly EbikeGearProfile[] {
    return kind === 'bicycle' ? bicycleGearConfigs : profile.gears
  }

  function defaultGearFor(targetKind: RideKind) {
    return targetKind === 'bicycle' ? BICYCLE_DEFAULT_GEAR : profile.defaultGear
  }

  function currentGearSpec(): EbikeGearProfile {
    const list = activeGears()
    return list[T.MathUtils.clamp(gear - 1, 0, list.length - 1)]
  }

  /** 0..1 — the wheelie tip meter; holding a wheelie straight is never risky by itself. */
  function wheelieRisk(): number {
    return T.MathUtils.clamp(wheelieTip, 0, 1)
  }

  function canAutoCrash(): boolean {
    if (autoCrashOverride !== undefined) return autoCrashOverride
    return !isVerifySilentMode()
  }

  function computePickupSpot(): {x: number; y: number; z: number; yaw: number} {
    // Stand on the upright side opposite the ground-lay side so rider faces the downed bike frame cleanly.
    const rx = Math.cos(bikeYaw) * crashSide
    const rz = -Math.sin(bikeYaw) * crashSide
    const sx = bikePos.x - rx * .74
    const sz = bikePos.z - rz * .74
    const yaw = Math.atan2(-(bikePos.x - sx), -(bikePos.z - sz))
    return {x: sx, y: bikePos.y, z: sz, yaw}
  }

  function distRiderToBike(): number {
    return Math.hypot(riderPos.x - bikePos.x, riderPos.z - bikePos.z)
  }

  function effectiveMaxKmh(): {
    targetKmh: number
    lowBatteryCapKmh: number | null
    accelBatteryMul: number
    status: EbikeBatteryStatus
    lowBattery: boolean
    criticalBattery: boolean
  } {
    const g = currentGearSpec()
    if (kind === 'bicycle') {
      const tuckBonus = tucking && Math.abs(speed) > 4.2 ? 1.5 : 0
      return {
        targetKmh: g.maxKmh + tuckBonus,
        lowBatteryCapKmh: null,
        accelBatteryMul: 1,
        status: 'normal',
        lowBattery: false,
        criticalBattery: false,
      }
    }
    const bat = computeBatteryLimits(batteryPct)
    return {
      targetKmh: bat.capKmh !== null ? Math.min(g.maxKmh, bat.capKmh) : g.maxKmh,
      lowBatteryCapKmh: bat.capKmh,
      accelBatteryMul: bat.accelMul,
      status: bat.status,
      lowBattery: bat.lowBattery,
      criticalBattery: batteryPct <= ebikeBatteryConfig.criticalThresholdPct,
    }
  }

  function maybeNotifyBattery(nextStatus: EbikeBatteryStatus) {
    const rank: Record<EbikeBatteryStatus, number> = {normal: 0, low: 1, critical: 2, empty: 3}
    if (rank[nextStatus] <= rank[lastBatteryStatus]) {
      lastBatteryStatus = nextStatus
      return
    }
    lastBatteryStatus = nextStatus
    if (isVerifySilentMode()) return
    const text = nextStatus === 'empty'
      ? `${profile.tierLabel}电量耗尽，已切至 ${ebikeBatteryConfig.emptyCapKmh} km/h 应急助力`
      : nextStatus === 'critical'
        ? `${profile.tierLabel}严重亏电，已限速 ${ebikeBatteryConfig.criticalCapKmh} km/h`
        : `${profile.tierLabel}电量偏低，开启低电降速保护`
    emitToast(text, 2600)
  }

  const knockdown: KnockdownController = createKnockdownState({
    mashRequired: 5,
    mashWindowSec: 2.4,
    fallDurationSec: twoWheelCrashFlowConfig.minSlideSec,
    stunDurationSec: 0.65,
    riseDurationSec: twoWheelCrashFlowConfig.riderRiseSec,
  })

  function clearCrashState() {
    crashPhase = 'none'
    crashReason = ''
    crashCause = ''
    crashElapsed = 0
    phaseElapsed = 0
    bikeRoll = 0
    bikeSlideSpeed = 0
    riderSlideSpeed = 0
    riderStandProgress = 0
    pickupProgress = 0
    pickupStartRoll = 0
    crashRisk = 0
    leanRateNow = 0
    brakeInLeanHold = 0
    hardBrakeSlipHold = 0
    knockdown.reset()
  }

  function reset() {
    speed = lean = pitch = steerInput = revHold = 0
    drainPerSec = wheelie = wheelieVel = wheelieLoad = wheelieTip = wheelieSteerPrev = longPitch = 0
    tucking = braking = false
    brakeInLeanHold = 0
    hardBrakeSlipHold = 0
    onPavement = wetSurface = offRoadSurface = false
    gripLimitRad = spec().crash.mandatoryFallLeanRad
    kind = 'bike'
    vehicleType = 'normal'
    modelId = null
    durabilityPct = 100
    mods = null
    profile = computeActiveProfile()
    gear = EBIKE_DEFAULT_GEAR
    batteryPct = 100
    lastBatteryStatus = 'normal'
    drainEnabledOverride = undefined
    autoCrashOverride = undefined
    sharedSlipEnabled = false
    sharedSlipDetector.reset(false)
    justRecoveredToRide = false
    parkLocked = false
    kickstandDown = false
    brakeUnlockHold = 0
    throttleBlockedByPark = false
    parkWarnSeq = 0
    prevThrottlePressed = false
    headlight = 'off'
    headlightManual = false
    turnSignal = 'off'
    turnCancelYawAccum = 0
    turnStraightHold = 0
    hazard = false
    blinkPhase = 0
    blinkOn = false
    hornActive = false
    hornTimer = 0
    prevHornReq = false
    cruiseControl = false
    cruiseTargetSpeed = 0
    clearCrashState()
  }

  function unlockParkIfNeeded(silent = false, preserveExplicitGear = false) {
    const supportsPark = hasEbikeParkGear(kind, vehicleType)
    if (!parkLocked && !kickstandDown) return
    parkLocked = false
    kickstandDown = false
    throttleBlockedByPark = false
    brakeUnlockHold = 0
    // IDOK-124 deterministic gear recovery: unlocking P-gear from standstill clamps high gear (D3/S) -> D2
    // so pressing E / P / brake never lurches forward in S-gear, while explicit Digit1-4 respects chosen gear.
    if (supportsPark && !preserveExplicitGear && Math.abs(speed) <= 0.25 && gear > EBIKE_DEFAULT_GEAR) {
      gear = EBIKE_DEFAULT_GEAR
    }
    if (!silent && !isVerifySilentMode()) {
      emitToast(supportsPark ? `已解除 P 档 · 进入 ${currentGearSpec().label} 档` : '边撑已收起', 1800)
    }
  }

  function setPark(next: boolean, silent = false) {
    const supportsPark = hasEbikeParkGear(kind, vehicleType)
    if (!supportsPark || crashPhase !== 'none') {
      if (!supportsPark) {
        parkLocked = false
        throttleBlockedByPark = false
      }
      return false
    }
    if (!next) {
      unlockParkIfNeeded(silent)
      return false
    }
    if (Math.abs(speed) > ebikeRealFeaturesConfig.parkEngageMaxSpeedMs) {
      if (!silent && !isVerifySilentMode()) emitToast('车速过快，请先刹停再挂入 P 档', 2000)
      return parkLocked
    }
    parkLocked = true
    kickstandDown = true
    speed = 0
    wheelie = 0
    wheelieVel = 0
    cruiseControl = false
    cruiseTargetSpeed = 0
    brakeUnlockHold = 0
    if (!silent && !isVerifySilentMode()) emitToast('已挂入 P 档驻车 · 边撑已放下', 1800)
    return true
  }

  function togglePark(silent = false) {
    if (!hasEbikeParkGear(kind, vehicleType)) {
      parkLocked = false
      throttleBlockedByPark = false
      return false
    }
    return setPark(!parkLocked, silent)
  }

  function setKickstand(next: boolean, silent = false) {
    if (crashPhase !== 'none') return false
    if (hasEbikeParkGear(kind, vehicleType)) {
      return setPark(next, silent)
    }
    parkLocked = false
    if (!next) {
      if (kickstandDown) {
        kickstandDown = false
        throttleBlockedByPark = false
        if (!silent && !isVerifySilentMode()) emitToast('边撑已收起', 1600)
      }
      return false
    }
    if (Math.abs(speed) > ebikeRealFeaturesConfig.parkEngageMaxSpeedMs) {
      if (!silent && !isVerifySilentMode()) emitToast('行驶中无法放下边撑，请先刹停', 1800)
      return kickstandDown
    }
    kickstandDown = true
    speed = 0
    wheelie = 0
    wheelieVel = 0
    cruiseControl = false
    cruiseTargetSpeed = 0
    if (!silent && !isVerifySilentMode()) emitToast('边撑已放下', 1600)
    return true
  }

  function toggleKickstand(silent = false) {
    return setKickstand(!kickstandDown, silent)
  }

  function notifySharedGearLocked() {
    if (isVerifySilentMode()) return
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now()
    if (now - lastGearLockToastAt < 1800) return
    lastGearLockToastAt = now
    emitToast('共享电动车单档运行，无法调档', 1800)
  }

  function notifyHeadlightPolicyRejected(msg: string) {
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('walk:headlight-policy', {
        detail: {kind, vehicleType, rejected: true, reason: msg},
      }))
    }
    if (isVerifySilentMode()) return
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now()
    if (now - lastLightLockToastAt < 1800) return
    lastLightLockToastAt = now
    emitToast(msg, 2000)
  }

  function setHeadlight(mode: EbikeHeadlightMode, manual = true) {
    const policy = headlightPolicyFor(kind, vehicleType)
    const switchLocked = !policy.switchable || isSharedHeadlightSwitchLocked(kind, vehicleType)
    if (switchLocked) {
      if (manual) {
        notifyHeadlightPolicyRejected(policy.rejectMessage ?? '共享车辆锁定基础车灯，无法切换远近光')
        return headlight
      }
      const clamped = clampHeadlightForVehicle(kind, vehicleType, mode)
      if (kind === 'bike' && batteryPct <= 0 && clamped !== 'off') {
        headlight = 'off'
        return headlight
      }
      headlight = policy.maxMode === 'off' ? 'off' : policy.maxMode === 'low' && clamped === 'high' ? 'low' : clamped
      return headlight
    }
    if (kind === 'bike' && batteryPct <= 0 && mode !== 'off') {
      headlight = 'off'
      if (manual && !isVerifySilentMode()) emitToast('电量耗尽，无法开启头灯', 1800)
      return headlight
    }
    const clampedMode: EbikeHeadlightMode =
      policy.maxMode === 'off' ? 'off' : policy.maxMode === 'low' && mode === 'high' ? 'low' : mode
    headlight = clampedMode
    if (manual) headlightManual = true
    return headlight
  }

  function cycleHeadlight() {
    const policy = headlightPolicyFor(kind, vehicleType)
    if (!policy.switchable || isSharedHeadlightSwitchLocked(kind, vehicleType)) {
      notifyHeadlightPolicyRejected(policy.rejectMessage ?? '共享车辆锁定基础车灯，无法切换远近光')
      return headlight
    }
    const order: readonly EbikeHeadlightMode[] = ['off', 'low', 'high']
    const next = order[(order.indexOf(headlight) + 1) % order.length]
    return setHeadlight(next, true)
  }

  function setEnvironmentHour(hour: number, night?: number) {
    const policy = headlightPolicyFor(kind, vehicleType)
    if (policy.maxMode === 'off' || kind === 'bicycle') {
      headlight = 'off'
      return
    }
    if ((policy.switchable && headlightManual) || batteryPct <= 0 || crashPhase !== 'none') return
    // IDOK-502: prefer the evaluated night level when the caller has it. `env.night` already folds in the
    // hour, the weather dimming and the dusk ramp, so an overcast afternoon lights the lamps and the
    // headlight together — a fixed clock cut left them disagreeing. Falls back to main's fixed-hour rule
    // (18.2/6.2) for callers that mount with only `envHour`.
    const isNight = typeof night === 'number' && Number.isFinite(night) ? night >= .45 : hour >= 18.2 || hour < 6.2
    headlight = clampHeadlightForVehicle(kind, vehicleType, isNight ? 'low' : 'off')
  }

  function setTurnSignal(next: EbikeTurnSignal) {
    turnSignal = next
    turnCancelYawAccum = 0
    turnStraightHold = 0
    if (next !== 'off') blinkOn = true
    return turnSignal
  }

  function toggleTurnSignal(dir: Exclude<EbikeTurnSignal, 'off'>) {
    return setTurnSignal(turnSignal === dir ? 'off' : dir)
  }

  function setHazard(on: boolean) {
    hazard = on
    if (on) blinkOn = true
    return hazard
  }

  function toggleHazard() {
    return setHazard(!hazard)
  }

  function setHorn(pressed: boolean) {
    if (pressed && !prevHornReq) hornSeq++
    prevHornReq = pressed
    hornActive = pressed || hornTimer > 0
    return hornActive
  }

  function pulseHorn() {
    hornSeq++
    hornTimer = ebikeRealFeaturesConfig.hornPulseSec
    hornActive = true
    return hornSeq
  }

  function setCruise(on: boolean, silent = false) {
    if (!on) {
      cruiseControl = false
      cruiseTargetSpeed = 0
      return false
    }
    if (kind !== 'bike') {
      if (!silent && !isVerifySilentMode()) emitToast('人力单车不支持定速巡航', 1600)
      return false
    }
    if (parkLocked || crashPhase !== 'none' || braking || batteryPct <= 0) {
      if (!silent && !isVerifySilentMode()) emitToast('驻车/刹车或异常状态无法开启定速', 1800)
      return false
    }
    const minMs = ebikeRealFeaturesConfig.cruiseMinSpeedKmh / 3.6
    if (speed < minMs) {
      if (!silent && !isVerifySilentMode()) emitToast(`车速需达 ${ebikeRealFeaturesConfig.cruiseMinSpeedKmh} km/h 以上才可定速`, 1800)
      return false
    }
    const maxMs = effectiveMaxKmh().targetKmh / 3.6
    cruiseTargetSpeed = T.MathUtils.clamp(speed, minMs, Math.max(minMs, maxMs))
    cruiseControl = true
    if (!silent && !isVerifySilentMode()) emitToast(`定速巡航已锁定 ${Math.round(cruiseTargetSpeed * 3.6)} km/h`, 1800)
    return true
  }

  function toggleCruise(silent = false) {
    return setCruise(!cruiseControl, silent)
  }

  function setGear(nextGear: number) {
    if (isSharedEbikeGearLocked(kind, vehicleType)) {
      gear = 1
      if (Math.round(nextGear) !== 1) notifySharedGearLocked()
      return gear
    }
    const list = activeGears()
    gear = T.MathUtils.clamp(Math.round(nextGear), 1, list.length)
    if (parkLocked || kickstandDown) unlockParkIfNeeded(true, true)
    if (cruiseControl) {
      const maxMs = effectiveMaxKmh().targetKmh / 3.6
      if (maxMs < ebikeRealFeaturesConfig.cruiseMinSpeedKmh / 3.6) cruiseControl = false
      else cruiseTargetSpeed = Math.min(cruiseTargetSpeed, maxMs)
    }
    return gear
  }

  function shiftGear(delta: number) {
    if (isSharedEbikeGearLocked(kind, vehicleType)) {
      gear = 1
      if (delta !== 0) notifySharedGearLocked()
      return gear
    }
    if (hasEbikeParkGear(kind, vehicleType) && parkLocked) {
      // Pressing gear-up (E) from P unlocks safely (clamping D3/S -> D2, keeping D1 -> D1);
      // pressing gear-down (Q) in P keeps P locked (returns 0).
      if (delta > 0) {
        unlockParkIfNeeded(false, false)
        return gear
      }
      return 0
    }
    return setGear(gear + delta)
  }

  function setVehicleType(nextType: EbikeVehicleType | string) {
    vehicleType = resolveEbikeKind(0, nextType)
    if (vehicleType === 'shared') {
      mods = null
      modelId = null
      headlightManual = false
      headlight = clampHeadlightForVehicle(kind, vehicleType, headlight)
      parkLocked = false
      kickstandDown = false
      throttleBlockedByPark = false
    }
    profile = computeActiveProfile()
    gear = T.MathUtils.clamp(vehicleType === 'shared' ? 1 : gear, 1, activeGears().length)
    sharedSlipDetector.reset(false)
    return profile
  }

  function setPersonalModel(nextModelId: PersonalEbikeTierId | null, nextDurabilityPct?: number) {
    modelId = nextModelId
    if (nextModelId) vehicleType = 'normal'
    if (nextDurabilityPct !== undefined && Number.isFinite(nextDurabilityPct)) {
      durabilityPct = T.MathUtils.clamp(nextDurabilityPct, 15, 100)
    }
    profile = computeActiveProfile()
    gear = T.MathUtils.clamp(gear, 1, activeGears().length)
    return profile
  }

  function setUpgrades(nextMods: EbikeUpgradeMods | null) {
    mods = vehicleType === 'shared' ? null : (nextMods ? {...nextMods} : null)
    profile = computeActiveProfile()
    gear = T.MathUtils.clamp(gear, 1, activeGears().length)
    return profile
  }

  function setBattery(pct: number) {
    batteryPct = T.MathUtils.clamp(Number.isFinite(pct) ? pct : 100, 0, 100)
    lastBatteryStatus = batteryStatusOf(batteryPct)
    if (kind === 'bike' && batteryPct <= 0) {
      if (headlight !== 'off') headlight = 'off'
      cruiseControl = false
      cruiseTargetSpeed = 0
    }
    return batteryPct
  }

  function setVehicleWorldPos(x: number, y: number, z: number) {
    bikePos.x = x; bikePos.y = y; bikePos.z = z
    if (crashPhase === 'none') {
      riderPos.x = x; riderPos.y = y; riderPos.z = z
    }
  }

  function setRiderWorldPos(x: number, y: number, z: number) {
    riderPos.x = x; riderPos.y = y; riderPos.z = z
  }

  function setSurfaceCondition(state: TwoWheelSurfaceState) {
    if (state.wet !== undefined) wetSurface = state.wet
    if (state.offRoad !== undefined) offRoadSurface = state.offRoad
  }

  function shouldImpactCrash(preSpeedMs: number, preLeanRad: number, preWheelieRad: number): boolean {
    if (!canAutoCrash()) return false
    const s = spec()
    const spd = Math.abs(preSpeedMs)
    return spd >= s.crash.impactCrashMs
      || (spd >= s.crash.angledImpactCrashMs && (Math.abs(preLeanRad) >= s.crash.angledImpactLeanRad || preWheelieRad >= .12))
  }

  function triggerCrash(
    reason: Exclude<ExtendedTwoWheelCrashReason, ''>,
    side?: -1 | 1,
    probe?: TwoWheelCrashWorldProbe,
    cause: TwoWheelCrashCause = '',
  ): TwoWheelCrashSnapshot {
    if (crashPhase !== 'none') return crashSnapshot()
    const resolvedSide: -1 | 1 = side ?? (Math.abs(lean) > .05 ? (lean > 0 ? -1 : 1) : (steerInput >= 0 ? 1 : -1))
    const isSharedTurnSlip = cause === 'shared_turn_slip'
    const entrySpd = isSharedTurnSlip
      ? Math.max(Math.abs(speed), 3.6)
      : Math.max(Math.abs(speed), reason === 'loopout' ? 4.4 : (reason === 'lowside' || reason === 'slip') ? 5.0 : 3.4)
    crashPhase = 'sliding'
    crashReason = reason
    crashCause = cause
    crashSide = resolvedSide
    crashElapsed = 0
    phaseElapsed = 0
    bikeYaw = heading
    riderYaw = heading
    bikeRoll = lean
    bikeSlideSpeed = T.MathUtils.clamp(entrySpd * (reason === 'impact' ? .55 : .88), 2.2, 13.5)
    riderSlideSpeed = T.MathUtils.clamp(entrySpd * twoWheelCrashFlowConfig.riderSlideMul, 2.8, 16.0)
    riderStandProgress = 0
    pickupProgress = 0
    justRecoveredToRide = false
    brakeInLeanHold = 0
    hardBrakeSlipHold = 0

    // Immediately kick rider off to opposite-or-forward separation vector so rider never overlaps fallen bike.
    const fwdX = -Math.sin(bikeYaw), fwdZ = -Math.cos(bikeYaw)
    const sideX = Math.cos(bikeYaw) * crashSide, sideZ = -Math.sin(bikeYaw) * crashSide
    const ejectDx = fwdX * (reason === 'loopout' ? -.45 : .42) - sideX * .72
    const ejectDz = fwdZ * (reason === 'loopout' ? -.45 : .42) - sideZ * .72
    const nx = bikePos.x + ejectDx, nz = bikePos.z + ejectDz
    const ny = probe?.supportYWorld ? probe.supportYWorld(nx, nz, bikePos.y) : bikePos.y
    if (!probe?.canPlaceWorld || probe.canPlaceWorld(nx, ny, nz)) {
      riderPos.x = nx; riderPos.y = ny; riderPos.z = nz
    } else {
      riderPos.x = bikePos.x; riderPos.y = bikePos.y; riderPos.z = bikePos.z
    }

    speed = 0
    wheelie = 0
    wheelieVel = 0
    wheelieTip = 0
    braking = false
    cruiseControl = false
    cruiseTargetSpeed = 0
    parkLocked = false
    kickstandDown = false
    throttleBlockedByPark = false
    hazard = kind === 'bike'
    blinkOn = hazard

    const severity = T.MathUtils.clamp((entrySpd - 2.4) / 8.5, 0.32, 1.0)
    const impactDir = reason === 'loopout'
      ? {x: Math.sin(bikeYaw), z: Math.cos(bikeYaw)}
      : reason === 'lowside' || reason === 'slip'
        ? {x: Math.cos(bikeYaw) * resolvedSide, z: -Math.sin(bikeYaw) * resolvedSide}
        : {x: Math.sin(bikeYaw), z: Math.cos(bikeYaw)}
    knockdown.triggerKnockdown(reason === 'slip' ? 'ebike_slip' : 'bike_crash', impactDir, severity, {
      yaw: bikeYaw,
      side: resolvedSide,
      reason,
      impactSpeed: entrySpd,
      fromRide: true,
    })

    const vehicleName = kind === 'bicycle' ? '单车' : '电车'
    const msg = reason === 'lowside'
      ? `压弯过低打滑摔车！连按空格（或点击起身）5次站起，再扶起${vehicleName}`
      : reason === 'slip'
        ? `急刹侧滑摔车！连按空格（或点击起身）5次站起，再扶起${vehicleName}`
        : reason === 'loopout'
          ? `翘头过度后翻！连按空格（或点击起身）5次站起，再扶起${vehicleName}`
          : `撞击倒地！连按空格（或点击起身）5次站起，再扶起${vehicleName}`
    if (!isVerifySilentMode() && !isSharedTurnSlip) emitToast(msg, 2800)
    return crashSnapshot()
  }

  /** Step 1 of recovery: only the thrown rider gets back up onto their feet; vehicle remains lying on its side. */
  function standUp(): boolean {
    if (crashPhase !== 'downed') return false
    knockdown.forceRise(false)
    crashPhase = 'rider_rising'
    phaseElapsed = 0
    riderStandProgress = 0
    return true
  }

  function mashCrashRecover(): boolean {
    if (crashPhase !== 'downed' && crashPhase !== 'sliding') return false
    const triggered = knockdown.recordRecoverMash()
    if (triggered && crashPhase === 'downed') {
      return standUp()
    }
    return triggered
  }

  function handleCrashKeyDown(code: string, repeat = false): boolean {
    if (crashPhase !== 'downed' && crashPhase !== 'sliding') return false
    const triggered = knockdown.handleKeyDown(code, repeat)
    if (triggered && crashPhase === 'downed') {
      return standUp()
    }
    return triggered
  }

  /** Step 2 of recovery: standing rider approaches within pickupRadius and lifts the downed two-wheeler upright. */
  function startPickup(): TwoWheelPickupResult {
    const spot = computePickupSpot()
    if (crashPhase === 'none') return {ok: false, reason: 'not_down'}
    if (crashPhase === 'picking_up') return {ok: false, reason: 'already_picking_up', standSpot: spot}
    if (crashPhase === 'sliding' || crashPhase === 'downed' || crashPhase === 'rider_rising') {
      return {ok: false, reason: 'rider_must_stand_first', standSpot: spot}
    }
    const dist = distRiderToBike()
    if (dist > twoWheelCrashFlowConfig.pickupRadius) {
      return {ok: false, reason: 'too_far', distance: dist, standSpot: spot}
    }
    crashPhase = 'picking_up'
    phaseElapsed = 0
    pickupProgress = 0
    pickupStartRoll = bikeRoll
    return {ok: true, distance: dist, standSpot: spot}
  }

  /** Context-sensitive helper: stands up first if downed; picks up bike if standing nearby. */
  function recover(): boolean {
    if (crashPhase === 'downed') return standUp()
    if (crashPhase === 'bike_down') return startPickup().ok
    return false
  }

  function stepCrash(dt: number, input?: TwoWheelCrashInput, probe?: TwoWheelCrashWorldProbe): TwoWheelCrashSnapshot {
    justRecoveredToRide = false
    if (crashPhase === 'none') return crashSnapshot()
    const cdt = Math.min(.1, Math.max(0, dt))
    crashElapsed += cdt
    phaseElapsed += cdt
    knockdown.step(cdt)

    if (hazard || turnSignal !== 'off') {
      blinkPhase = (blinkPhase + cdt * ebikeRealFeaturesConfig.blinkFreqHz) % 1
      blinkOn = blinkPhase < .5
    } else {
      blinkPhase = 0
      blinkOn = false
    }

    const layRoll = -crashSide * twoWheelCrashFlowConfig.bikeLayRollRad

    if (crashPhase === 'sliding') {
      const fwdX = -Math.sin(bikeYaw), fwdZ = -Math.cos(bikeYaw)
      const sideX = Math.cos(bikeYaw) * crashSide, sideZ = -Math.sin(bikeYaw) * crashSide

      if (bikeSlideSpeed > .02 && cdt > 0) {
        const bStep = bikeSlideSpeed * cdt
        const nbx = bikePos.x + (fwdX * .88 + sideX * .38) * bStep
        const nbz = bikePos.z + (fwdZ * .88 + sideZ * .38) * bStep
        const nby = probe?.supportYWorld ? probe.supportYWorld(nbx, nbz, bikePos.y) : bikePos.y
        if (!probe?.canPlaceWorld || probe.canPlaceWorld(nbx, nby, nbz)) {
          bikePos.x = nbx; bikePos.y = nby; bikePos.z = nbz
        } else {
          bikeSlideSpeed *= .25
        }
        bikeSlideSpeed = Math.max(0, bikeSlideSpeed - twoWheelCrashFlowConfig.slideFriction * cdt)
      }

      if (riderSlideSpeed > .02 && cdt > 0) {
        const rStep = riderSlideSpeed * cdt
        const rDirX = crashReason === 'loopout' ? -fwdX * .35 - sideX * .72 : fwdX * .78 - sideX * .62
        const rDirZ = crashReason === 'loopout' ? -fwdZ * .35 - sideZ * .72 : fwdZ * .78 - sideZ * .62
        const nrx = riderPos.x + rDirX * rStep
        const nrz = riderPos.z + rDirZ * rStep
        const nry = probe?.supportYWorld ? probe.supportYWorld(nrx, nrz, riderPos.y) : riderPos.y
        if (!probe?.canPlaceWorld || probe.canPlaceWorld(nrx, nry, nrz)) {
          riderPos.x = nrx; riderPos.y = nry; riderPos.z = nrz
        } else {
          riderSlideSpeed *= .2
        }
        riderSlideSpeed = Math.max(0, riderSlideSpeed - twoWheelCrashFlowConfig.riderFriction * cdt)
      }

      bikeRoll = T.MathUtils.damp(bikeRoll, layRoll, 11, cdt)

      if (phaseElapsed >= twoWheelCrashFlowConfig.minSlideSec && bikeSlideSpeed < .25 && riderSlideSpeed < .25) {
        bikeSlideSpeed = 0
        riderSlideSpeed = 0
        bikeRoll = layRoll
        crashPhase = 'downed'
        phaseElapsed = 0
      }
    } else if (crashPhase === 'downed') {
      bikeRoll = layRoll
      if (input?.mashRecover) {
        knockdown.recordRecoverMash()
      }
      const mashGate = input?.requireKnockdownMash ?? (crashReason === 'impact')
      if (knockdown.phase === 'rising' || input?.standUp || input?.recover) {
        standUp()
      } else if (!mashGate && (input?.moveHeld || (input?.autoStand !== false && phaseElapsed >= twoWheelCrashFlowConfig.autoRiseDelaySec))) {
        standUp()
      }
    } else if (crashPhase === 'rider_rising') {
      bikeRoll = layRoll
      riderStandProgress = T.MathUtils.clamp(phaseElapsed / twoWheelCrashFlowConfig.riderRiseSec, 0, 1)
      if (riderStandProgress >= 1) {
        crashPhase = 'bike_down'
        phaseElapsed = 0
        if (!isVerifySilentMode()) {
          emitToast(`已站起，靠近倒地的${kind === 'bicycle' ? '单车' : '电动车'}按 F 扶正`, 2500)
        }
      }
    } else if (crashPhase === 'bike_down') {
      bikeRoll = layRoll
      riderStandProgress = 1
      if (input?.pickup || input?.recover) {
        startPickup()
      }
    } else if (crashPhase === 'picking_up') {
      pickupProgress = T.MathUtils.clamp(phaseElapsed / twoWheelCrashFlowConfig.pickupSec, 0, 1)
      const ease = smoothstep(pickupProgress)
      bikeRoll = T.MathUtils.lerp(pickupStartRoll, 0, ease)
      if (pickupProgress >= 1) {
        heading = bikeYaw
        lean = 0
        speed = 0
        wheelie = 0
        wheelieVel = 0
        longPitch = 0
        hazard = false
        turnSignal = 'off'
        turnCancelYawAccum = 0
        turnStraightHold = 0
        parkLocked = false
        kickstandDown = false
        clearCrashState()
        setGear(defaultGearFor(kind))
        justRecoveredToRide = true
      }
    }

    return crashSnapshot()
  }

  function crashSnapshot(): TwoWheelCrashSnapshot {
    const dist = distRiderToBike()
    return {
      phase: crashPhase,
      reason: crashReason,
      cause: crashCause,
      side: crashSide,
      kind,
      bikePos: {...bikePos},
      bikeYaw,
      bikeRoll,
      bikePitch: pitch,
      riderPos: {...riderPos},
      riderYaw,
      pickupSpot: computePickupSpot(),
      bikeSlideSpeed,
      riderSlideSpeed,
      distToBike: dist,
      elapsed: crashElapsed,
      phaseElapsed,
      riderStandProgress,
      pickupProgress,
      bikeIsDown: crashPhase !== 'none',
      riderIsDown: crashPhase === 'sliding' || crashPhase === 'downed' || crashPhase === 'rider_rising',
      riderOnFoot: crashPhase === 'bike_down' || crashPhase === 'picking_up',
      canStandUp: crashPhase === 'downed',
      canPickup: crashPhase === 'bike_down' && dist <= twoWheelCrashFlowConfig.pickupRadius,
      justRecoveredToRide,
      knockdown: knockdown.getSnapshot(),
    }
  }

  function telemetry(): EbikeDynamicTelemetry {
    const s = spec()
    const list = activeGears()
    const g = currentGearSpec()
    const lim = effectiveMaxKmh()
    const batRounded = +batteryPct.toFixed(1)
    const snap = crashSnapshot()
    const mandatoryRad = s.crash.mandatoryFallLeanRad
    const effectiveRad = gripLimitRad
    const leanDanger = T.MathUtils.clamp(Math.abs(lean) / Math.max(1e-3, effectiveRad), 0, 1)
    const wheelieDanger = wheelieRisk()
    const leftLit = blinkOn && (hazard || turnSignal === 'left')
    const rightLit = blinkOn && (hazard || turnSignal === 'right')
    const parkActive = hasEbikeParkGear(kind, vehicleType) && parkLocked
    return {
      kind,
      vehicleType,
      isShared: vehicleType === 'shared',
      tier: vehicleType,
      tierLabel: kind === 'bicycle' ? '人力单车' : profile.tierLabel,
      badge: kind === 'bicycle' ? '单车' : profile.badge,
      gear: parkActive ? 0 : gear,
      gearCount: list.length,
      gearLabel: parkActive ? 'P' : g.label,
      gearHint: parkActive ? '驻车锁' : g.hint,
      speed,
      kmh: Math.round(Math.abs(speed) * 3.6),
      maxKmh: parkActive ? 0 : lim.targetKmh,
      targetKmh: parkActive ? 0 : lim.targetKmh,
      tierMaxKmh: kind === 'bicycle' ? bicycleGearConfigs[bicycleGearConfigs.length - 1].maxKmh : profile.tierMaxKmh,
      compliantCapKmh: profile.compliantCapKmh,
      battery: batRounded,
      batteryPct: batRounded,
      batteryStatus: lim.status,
      lowBattery: lim.lowBattery,
      criticalBattery: lim.criticalBattery,
      batteryDepleted: kind === 'bike' && batteryPct <= 0,
      lowBatteryCapKmh: lim.lowBatteryCapKmh,
      drainPerSec: +drainPerSec.toFixed(3),
      lean,
      leanDeg: +(Math.abs(lean) * 180 / Math.PI).toFixed(1),
      leanRateDegPerSec: +(leanRateNow * 180 / Math.PI).toFixed(1),
      leanLimit: effectiveRad,
      gripLimitRad: effectiveRad,
      mandatoryFallLeanRad: mandatoryRad,
      mandatoryFallDeg: +(mandatoryRad * 180 / Math.PI).toFixed(1),
      effectiveFallLeanRad: effectiveRad,
      effectiveFallDeg: +(effectiveRad * 180 / Math.PI).toFixed(1),
      leanDangerRatio: +leanDanger.toFixed(3),
      crashRisk: +Math.max(leanDanger, wheelieDanger, hardBrakeSlipHold).toFixed(3),
      wheelieTip: +wheelieDanger.toFixed(3),
      wheelie,
      wheelieVel,
      longPitch: +longPitch.toFixed(4),
      tucking,
      braking,
      parkLocked: parkActive,
      kickstandDown,
      throttleBlockedByPark: parkActive ? throttleBlockedByPark : false,
      parkWarnSeq,
      headlight,
      taillight: headlight !== 'off',
      brakeLight: braking || parkActive,
      turnSignal,
      leftSignalLit: leftLit,
      rightSignalLit: rightLit,
      hazard,
      blinkOn,
      blinkPhase,
      hornActive,
      hornSeq,
      cruiseControl,
      cruiseTargetKmh: cruiseControl ? Math.round(cruiseTargetSpeed * 3.6) : 0,
      wetSurface,
      offRoadSurface,
      crashPhase,
      crashReason,
      crashCause,
      crashSide,
      bikeIsDown: snap.bikeIsDown,
      riderOnFoot: snap.riderOnFoot,
      canStandUp: snap.canStandUp,
      canPickup: snap.canPickup,
      upgrades: profile.upgrades,
      upgraded: profile.upgraded,
    }
  }

  return {
    get kind() { return kind },
    get vehicleType() { return vehicleType },
    get tier() { return vehicleType },
    get isShared() { return vehicleType === 'shared' },
    get gear() { return gear },
    get gearCount() { return activeGears().length },
    get profile() { return profile },
    get mods() { return mods },
    get batteryPct() { return batteryPct },
    get batteryStatus() { return batteryStatusOf(batteryPct) },
    get lowBattery() { return batteryStatusOf(batteryPct) !== 'normal' },
    get criticalBattery() { return batteryPct <= ebikeBatteryConfig.criticalThresholdPct },
    get drainPerSec() { return drainPerSec },
    get speed() { return speed },
    get heading() { return heading },
    get lean() { return lean },
    get leanDeg() { return Math.abs(lean) * 180 / Math.PI },
    get pitch() { return pitch },
    get steerInput() { return steerInput },
    get wheelie() { return wheelie },
    get crashRisk() { return crashRisk },
    get gripLimitRad() { return gripLimitRad },
    get parkLocked() { return parkLocked },
    get kickstandDown() { return kickstandDown },
    get headlight() { return headlight },
    get turnSignal() { return turnSignal },
    get hazard() { return hazard },
    get blinkOn() { return blinkOn },
    get hornActive() { return hornActive },
    get hornSeq() { return hornSeq },
    get cruiseControl() { return cruiseControl },
    get cruiseTargetKmh() { return cruiseControl ? Math.round(cruiseTargetSpeed * 3.6) : 0 },
    get crashPhase() { return crashPhase },
    get isCrashedOrDown() { return crashPhase !== 'none' },
    get bikeDownState() { return crashSnapshot() },
    get crashState() { return crashSnapshot() },
    get telemetry() { return telemetry },
    mount(yaw: number, initialPitch = 0, rideKind: RideKind = 'bike', options?: EbikeMountOptions) {
      heading = yaw
      reset()
      kind = rideKind
      pitch = initialPitch
      vehicleType = resolveEbikeKind(0, options?.vehicleType ?? options?.tier ?? 'normal')
      modelId = vehicleType === 'shared' ? null : (options?.modelId ?? null)
      durabilityPct = T.MathUtils.clamp(options?.durabilityPct ?? 100, 15, 100)
      mods = vehicleType === 'shared' ? null : (options?.mods ? {...options.mods} : null)
      profile = computeActiveProfile()
      gear = options?.keepGear ? T.MathUtils.clamp(gear, 1, activeGears().length) : defaultGearFor(kind)
      batteryPct = T.MathUtils.clamp(options?.batteryPct ?? 100, 0, 100)
      lastBatteryStatus = batteryStatusOf(batteryPct)
      drainEnabledOverride = options?.drainEnabled
      autoCrashOverride = options?.autoCrash
      sharedSlipEnabled = options?.sharedSlipEnabled ?? false
      if (options?.sharedSlipRng !== undefined) sharedSlipRng = options.sharedSlipRng
      if (options?.sharedSlipMountGraceSec !== undefined) {
        sharedSlipDetector = createSharedTurnSlipDetector({
          mountGraceSec: options.sharedSlipMountGraceSec,
          rng: sharedSlipRng ?? undefined,
        })
      } else {
        sharedSlipDetector.reset(false)
      }
      // Shared e-bikes have no P-gear lock (unlock & mount -> twist throttle and ride immediately); personal e-bikes keep P-gear.
      parkLocked = hasEbikeParkGear(kind, vehicleType) ? (options?.parkStart ?? !isVerifyMode()) : false
      kickstandDown = parkLocked
      if (options?.envHour !== undefined || options?.envNight !== undefined) setEnvironmentHour(options.envHour ?? 12, options.envNight)
      headlight = clampHeadlightForVehicle(kind, vehicleType, headlight)
      gripLimitRad = spec().crash.mandatoryFallLeanRad
    },
    setGear,
    shiftGear,
    resetGearToCompliant() { return setGear(defaultGearFor(kind)) },
    setVehicleType,
    setPersonalModel,
    setUpgrades,
    setBattery,
    setAutoCrash(on: boolean | undefined) { autoCrashOverride = on },
    setSharedSlipEnabled(on: boolean) { sharedSlipEnabled = on },
    setSharedSlipRng(rng: (() => number) | null) {
      sharedSlipRng = rng
      sharedSlipDetector.setRng(rng)
    },
    get sharedSlipStats(): SharedTurnSlipStats { return sharedSlipDetector.getStats() },
    forceSharedTurnSlip(side?: -1 | 1, probe?: TwoWheelCrashWorldProbe): TwoWheelCrashSnapshot {
      if (crashPhase !== 'none') return crashSnapshot()
      const resolvedSide: -1 | 1 = side ?? (Math.abs(lean) > .05 ? (lean > 0 ? -1 : 1) : (steerInput >= 0 ? 1 : -1))
      return triggerCrash('slip', resolvedSide, probe, 'shared_turn_slip')
    },
    setPark,
    togglePark,
    setKickstand,
    toggleKickstand,
    setHeadlight,
    cycleHeadlight,
    setEnvironmentHour,
    setTurnSignal,
    toggleTurnSignal,
    setHazard,
    toggleHazard,
    setHorn,
    pulseHorn,
    setCruise,
    toggleCruise,
    setVehicleWorldPos,
    setRiderWorldPos,
    setSurfaceCondition,
    triggerCrash,
    triggerSlip(opts?: {side?: -1 | 1; reason?: Exclude<ExtendedTwoWheelCrashReason, ''>; probe?: TwoWheelCrashWorldProbe}): TwoWheelCrashSnapshot {
      if (crashPhase !== 'none') return crashSnapshot()
      const resolvedSide: -1 | 1 = opts?.side ?? (Math.abs(lean) > .05 ? (lean > 0 ? -1 : 1) : (steerInput >= 0 ? 1 : -1))
      return triggerCrash(opts?.reason ?? 'slip', resolvedSide, opts?.probe)
    },
    tryImpactCrash(preSpeedMs: number): boolean {
      if (crashPhase !== 'none' || !shouldImpactCrash(preSpeedMs, lean, wheelie)) return false
      triggerCrash('impact', steerInput >= 0 ? 1 : -1)
      return true
    },
    standUp,
    startPickup,
    recover,
    stepCrash,
    knockdown,
    mashCrashRecover,
    handleCrashKeyDown,
    stop() { speed = 0; drainPerSec = 0; wheelieVel = 0; cruiseControl = false },
    reset,
    dampSpeed(step: number) {
      speed *= Math.max(0, 1 - spec().slideDamp * step)
      return speed
    },
    capSpeed(step: number, limit: number) {
      const abs = Math.abs(speed)
      if (abs > limit) speed = Math.sign(speed) * Math.max(limit, abs - 6.5 * step)
      return speed
    },
    steer(forward: number, right: number, dt: number, mounted = true, control?: EbikeStepControl) {
      const s = spec()
      const cdt = Math.min(.12, Math.max(0, dt))

      if (hornTimer > 0) hornTimer = Math.max(0, hornTimer - cdt)
      if (control?.horn !== undefined) setHorn(control.horn)
      else hornActive = hornTimer > 0

      if (hazard || turnSignal !== 'off') {
        blinkPhase = (blinkPhase + cdt * ebikeRealFeaturesConfig.blinkFreqHz) % 1
        blinkOn = blinkPhase < .5
      } else {
        blinkPhase = 0
        blinkOn = false
      }

      if (crashPhase !== 'none') {
        speed = 0
        drainPerSec = 0
        wheelieVel = 0
        leanRateNow = 0
        cruiseControl = false
        return 0
      }

      if (control?.parkToggle) togglePark()
      if (control?.kickstandToggle) toggleKickstand()
      if (control?.headlightCycle) cycleHeadlight()
      if (control?.turnLeftToggle) toggleTurnSignal('left')
      if (control?.turnRightToggle) toggleTurnSignal('right')
      if (control?.hazardToggle) toggleHazard()
      if (control?.cruiseToggle) toggleCruise()

      if (control?.gearSelect !== undefined && control.gearSelect !== null) setGear(control.gearSelect)
      else if (control?.gearDelta) shiftGear(control.gearDelta)

      if (kind === 'bike' && batteryPct <= 0 && headlight !== 'off') headlight = 'off'

      if (!mounted) {
        revHold = 0
        drainPerSec = 0
        braking = false
        tucking = false
        throttleBlockedByPark = false
        prevThrottlePressed = false
        cruiseControl = false
        wheelieLoad = 0
        wheelieVel = 0
        wheelie = T.MathUtils.damp(wheelie, 0, 10, cdt)
        longPitch = T.MathUtils.damp(longPitch, 0, 12, cdt)
        steerInput = T.MathUtils.damp(steerInput, 0, s.steerDamp, cdt)
        lean = T.MathUtils.damp(lean, 0, s.leanRecoverRate, cdt)
        leanRateNow = 0
        crashRisk = 0
        return speed
      }

      const prevSpeed = speed
      const uFwd = deadzone(T.MathUtils.clamp(forward, -1, 1), s.stickDeadFwd)
      const uTurn = deadzone(T.MathUtils.clamp(right, -1, 1), s.stickDeadTurn)

      // P-gear / kickstand safety interlock: personal e-bikes lock throttle in P-gear; shared e-bikes have no P-gear.
      const parkActive = hasEbikeParkGear(kind, vehicleType) && parkLocked
      if (!hasEbikeParkGear(kind, vehicleType) && parkLocked) parkLocked = false
      if (parkActive || kickstandDown) {
        braking = uFwd < -.08
        if (braking) {
          brakeUnlockHold += cdt
          if (brakeUnlockHold >= ebikeRealFeaturesConfig.brakeUnlockHoldSec) unlockParkIfNeeded()
        } else {
          brakeUnlockHold = 0
        }
        const stillParked = (hasEbikeParkGear(kind, vehicleType) && parkLocked) || kickstandDown
        if (stillParked) {
          speed = 0
          drainPerSec = 0
          wheelie = 0
          wheelieVel = 0
          wheelieLoad = 0
          longPitch = T.MathUtils.damp(longPitch, 0, 12, cdt)
          tucking = false
          cruiseControl = false
          steerInput = T.MathUtils.damp(steerInput, 0, s.steerDamp, cdt)
          lean = T.MathUtils.damp(lean, 0, s.leanRecoverRate, cdt)
          leanRateNow = 0
          crashRisk = 0
          const tryingThrottle = uFwd > .05
          throttleBlockedByPark = parkActive && tryingThrottle
          if (tryingThrottle && !prevThrottlePressed) {
            if (parkActive) parkWarnSeq++
            if (!isVerifySilentMode()) {
              emitToast(
                parkActive
                  ? 'P 档防误拧保护中 · 轻捏刹车(S) / 按 P / 按 1-4 解锁出发'
                  : '边撑已放下 · 按 K 或轻捏刹车(S) 收起边撑',
                2200,
              )
            }
          }
          prevThrottlePressed = tryingThrottle
          return 0
        }
      }
      throttleBlockedByPark = false
      prevThrottlePressed = false

      steerInput = T.MathUtils.damp(steerInput, uTurn, s.steerDamp, cdt)
      tucking = !!control?.tuck && Math.abs(speed) > 1.8

      const canWheelie = kind === 'bicycle' || (profile.vehicleType !== 'shared' && profile.allowWheelie !== false)
      const reqWheelie = canWheelie
        ? typeof control?.wheelie === 'number'
          ? T.MathUtils.clamp(control.wheelie, 0, 1)
          : control?.wheelie
            ? 1
            : 0
        : 0
      wheelieLoad = reqWheelie

      const uphillSin = Math.sin(pitch)
      const gSpec = currentGearSpec()
      const batLim = effectiveMaxKmh()
      const capMs = batLim.targetKmh / 3.6
      const uphillFactor = uphillSin > .012 ? Math.max(0, uphillSin - .012) : 0
      const downhillFactor = uphillSin < -.012 ? Math.max(0, -uphillSin - .012) : 0
      const slopeMul = gSpec.uphillMul
      const rawEffMax = uphillFactor > 0
        ? Math.max(2.0, capMs * (1 - s.uphillCapScale * .28 * slopeMul * uphillFactor))
        : capMs
      const effMax = kind === 'bike' ? Math.min(rawEffMax, EBIKE_UPGRADE_MAX_KMH / 3.6) : rawEffMax

      const torqueMul = kind === 'bike' ? profile.accelMul * batLim.accelBatteryMul : 1
      braking = (uFwd < -.05 && speed > .05) || (uFwd > .05 && speed < -.05)

      if (uFwd < -.05 || (kind === 'bike' && batteryPct <= 0) || capMs < ebikeRealFeaturesConfig.cruiseMinSpeedKmh / 3.6) {
        if (cruiseControl) cruiseControl = false
      }

      let driveEffort = 0
      if (uFwd > .05) {
        revHold = 0
        if (speed < 0) {
          speed = Math.min(0, speed + s.brake * uFwd * cdt)
        } else {
          driveEffort = Math.pow(uFwd, gSpec.throttleExp)
          const ratio = T.MathUtils.clamp(speed / Math.max(.8, effMax), 0, 1.1)
          const blendedGearAccel = T.MathUtils.lerp(gSpec.launchTorque, gSpec.accelScale, smoothstep(Math.min(1, ratio))) * torqueMul
          const rawDrive = s.accel * blendedGearAccel * (1 - s.torqueDecay * Math.pow(Math.min(1, ratio), s.torquePow)) * driveEffort
          const slopeDrag = uphillFactor > 0
            ? Math.min(rawDrive * .72, s.uphillDrag * slopeMul * uphillFactor)
            : -9.8 * downhillFactor * .32
          const nextSpd = speed + (rawDrive - slopeDrag) * cdt
          const verifyCap = kind === 'bike' && isVerifySilentMode() && gSpec.maxKmh <= EBIKE_COMPLIANT_CAP_KMH
          const capDrop = batLim.lowBatteryCapKmh !== null || capMs < speed ? 3.4 : 0
          speed = nextSpd <= effMax
            ? nextSpd
            : verifyCap ? effMax : Math.max(effMax, speed - (s.rollDrag + s.uphillDrag * uphillFactor + capDrop) * cdt)
        }
      } else if (uFwd < -.05) {
        if (speed > .05) {
          revHold = 0
          speed = Math.max(0, speed + s.brake * uFwd * cdt)
        } else if (speed < -.01) {
          revHold = s.revHold
          speed = T.MathUtils.clamp(speed + s.revAccel * uFwd * cdt, s.reverseMax, 0)
        } else {
          revHold += cdt
          if (revHold >= s.revHold) speed = T.MathUtils.clamp(speed + s.revAccel * uFwd * cdt, s.reverseMax, 0)
          else speed = 0
        }
      } else if (cruiseControl && speed >= 0) {
        // Active cruise control: holds target speed smoothly until brake/park/battery cutout.
        revHold = 0
        const cruiseMax = Math.min(cruiseTargetSpeed, effMax)
        const spdErr = cruiseMax - speed
        driveEffort = T.MathUtils.clamp(spdErr * .85 + .18, 0, 1)
        const ratio = T.MathUtils.clamp(speed / Math.max(.8, effMax), 0, 1.1)
        const blendedGearAccel = T.MathUtils.lerp(gSpec.launchTorque, gSpec.accelScale, smoothstep(Math.min(1, ratio))) * torqueMul
        const rawDrive = s.accel * blendedGearAccel * (1 - s.torqueDecay * Math.pow(Math.min(1, ratio), s.torquePow)) * driveEffort
        const slopeDrag = uphillFactor > 0
          ? Math.min(rawDrive * .72, s.uphillDrag * slopeMul * uphillFactor)
          : -9.8 * downhillFactor * .32
        const nextSpd = speed + (rawDrive - slopeDrag) * cdt
        speed = nextSpd <= cruiseMax ? nextSpd : Math.max(cruiseMax, speed - s.rollDrag * cdt)
      } else {
        // Freewheel / coasting inertia: gentle rolling drag + aerodynamic quadratic drag + slope gravity.
        revHold = 0
        if (speed > 0) {
          const gravityDelta = uphillFactor > 0
            ? (9.8 * uphillFactor * (kind === 'bicycle' ? gSpec.uphillMul : .75))
            : -(9.8 * downhillFactor * .35)
          const drag = s.rollDrag + s.aeroDrag * speed * speed + gravityDelta
          speed = Math.max(0, speed - drag * cdt)
          const coastCap =
            kind === 'bike' && ((isVerifySilentMode() && gSpec.maxKmh <= EBIKE_COMPLIANT_CAP_KMH) || profile.vehicleType === 'shared')
              ? effMax
              : effMax * 1.12
          if (downhillFactor > 0 && speed > coastCap) speed = coastCap
        } else if (speed < 0) {
          speed = Math.min(0, speed + (s.rollDrag * 2.2 + s.aeroDrag * speed * speed) * cdt)
        }
      }

      const rawLongAccel = cdt > 1e-4 ? T.MathUtils.clamp((speed - prevSpeed) / cdt, -14, 14) : 0
      const targetLongPitch = wheelie > .12 ? 0 : T.MathUtils.clamp(rawLongAccel * .0055, -.065, .035)
      longPitch = T.MathUtils.damp(longPitch, targetLongPitch, 11, cdt)

      // Active wheelie pitch physics driven by throttle torque + gear wheelie gain.
      // Shared commuter e-bikes prohibit wheelies regardless of speed or throttle input.
      const torqueBias = canWheelie ? gSpec.wheelieGain * (kind === 'bike' ? profile.wheelieTorqueMul : 1) : 0
      if (canWheelie && wheelieLoad > .05 && speed >= s.crash.wheelieMinSpeedMs && !braking) {
        const speedEase = T.MathUtils.clamp(speed / 3.8, .48, 1.25)
        // IDOK-153: half the old lift rate and a softer ramp, so the front comes up gradually.
        const liftAccel = s.crash.wheelieRaiseRate * wheelieLoad * torqueBias * speedEase * WHEELIE_SENSITIVITY
        wheelieVel = T.MathUtils.damp(wheelieVel, Math.max(0, liftAccel * .32), 3.5, cdt)
        wheelie = T.MathUtils.clamp(wheelie + wheelieVel * cdt, 0, WHEELIE_MAX_RAD)
        if (wheelie >= WHEELIE_MAX_RAD - 1e-3) wheelieVel = 0
      } else {
        wheelieVel = T.MathUtils.damp(wheelieVel, -s.crash.wheelieFallRate * (wheelie > 0 ? .38 : 0), 10, cdt)
        wheelie = Math.max(0, T.MathUtils.damp(wheelie, 0, s.crash.wheelieFallRate, cdt))
      }

      const prevHeading = heading
      const omega = turnRate(speed, s, Math.max(s.maxSpeed, capMs * .85))
      const dirSign = speed < -.05 ? -1 : 1
      const frontGripFactor = wheelie > .18 ? T.MathUtils.lerp(1, .52, T.MathUtils.clamp((wheelie - .18) / .35, 0, 1)) : 1
      heading -= steerInput * omega * dirSign * frontGripFactor * cdt

      // Shared e-bike turn-event slip check (1% per deliberate turn, never 60fps re-rolled).
      if (isSharedEbike(kind, vehicleType)) {
        const slipCheck = sharedSlipDetector.step({
          dt: cdt,
          speed,
          steerInput,
          dYaw: shortestAngle(prevHeading, heading),
          isSharedEbike: true,
          enabled: sharedSlipEnabled && (canAutoCrash() || sharedSlipRng !== null),
          rng: sharedSlipRng ?? (isVerifyMode() ? () => 1 : undefined),
        })
        if (slipCheck.slipped) {
          triggerCrash('slip', slipCheck.side, undefined, 'shared_turn_slip')
          return speed
        }
      }

      // Wheelie side balance: too much cornering load or a yanked bar while on the back wheel fills the tip meter.
      const lift = T.MathUtils.clamp((wheelie - .1) / (WHEELIE_MAX_RAD - .1), 0, 1)
      if (lift > 0 && Math.abs(speed) > .8 && cdt > 1e-5) {
        const lateral = Math.abs(speed * shortestAngle(prevHeading, heading)) / cdt
        const latLimit = T.MathUtils.lerp(WHEELIE_TURN_LAT_LOW, WHEELIE_TURN_LAT_MAX, lift)
        const steerJerk = Math.abs(steerInput - wheelieSteerPrev) / cdt
        const overload = Math.max(0, lateral / latLimit - 1) + Math.max(0, steerJerk * lift - WHEELIE_STEER_JERK_SAFE) * .3
        wheelieTip = overload > 0
          ? wheelieTip + overload * WHEELIE_TIP_GAIN * (.5 + lift * .5) * cdt
          : Math.max(0, wheelieTip - WHEELIE_TIP_DRAIN * cdt)
      } else {
        wheelieTip = Math.max(0, wheelieTip - WHEELIE_TIP_DRAIN * 1.5 * cdt)
      }
      wheelieSteerPrev = steerInput

      // Turn signal auto-cancels after completing a matching turn and straightening handlebars.
      if (turnSignal !== 'off' && !hazard) {
        const dYaw = shortestAngle(prevHeading, heading)
        const matchingYaw = turnSignal === 'left' ? dYaw : -dYaw
        if (matchingYaw > 0) turnCancelYawAccum += matchingYaw
        if (turnCancelYawAccum >= ebikeRealFeaturesConfig.turnAutoCancelYawRad) {
          if (Math.abs(steerInput) <= ebikeRealFeaturesConfig.turnAutoCancelSteerBand) {
            turnStraightHold += cdt
            if (turnStraightHold >= ebikeRealFeaturesConfig.turnAutoCancelStraightHoldSec) {
              turnSignal = 'off'
              turnCancelYawAccum = 0
              turnStraightHold = 0
            }
          } else {
            turnStraightHold = 0
          }
        }
      }

      // Speed-responsive lean physics: slow speed -> gentle slow lean change, high speed -> rapid steep lean toward mandatory fall angle.
      const absSpd = Math.abs(speed)
      const leanRefSpd = kind === 'bicycle' ? 7.4 : 12.5
      const speedRatio = T.MathUtils.clamp((absSpd - .5) / leanRefSpd, 0, 1.15)
      const leanRate = absSpd > .45
        ? T.MathUtils.lerp(s.leanRateMin, s.leanRateMax, Math.pow(Math.min(1, speedRatio), 1.15))
        : s.leanRecoverRate
      const maxLean = tucking ? s.tuckLeanMax : s.leanMax
      const curveScalar = Math.pow(T.MathUtils.clamp(speedRatio * gSpec.leanScale, 0, 1.12), 1.25)
      const baseLeanMag = T.MathUtils.lerp(s.leanTargetMinRad, s.leanMax, curveScalar)
      const leanEnvelope = tucking ? Math.max(baseLeanMag * 1.28, Math.min(s.tuckLeanMax, baseLeanMag + .18)) : baseLeanMag
      const targetLean = absSpd > .45
        ? T.MathUtils.clamp(-steerInput * leanEnvelope, -maxLean, maxLean)
        : 0
      const activeRate = Math.abs(targetLean) > Math.abs(lean) ? leanRate : Math.max(leanRate, s.leanRecoverRate)
      const prevLeanVal = lean
      lean = T.MathUtils.damp(lean, targetLean, activeRate, cdt)
      leanRateNow = cdt > 1e-5 ? Math.abs(lean - prevLeanVal) / cdt : 0

      // Explicit physical mandatory fall angle (~31 deg dry e-bike / ~27.5 deg bicycle) with fair wet/off-road/progressive-brake grip trim.
      if (braking && Math.abs(lean) > .24 && absSpd > 2.0) {
        brakeInLeanHold = Math.min(1, brakeInLeanHold + cdt / .45)
      } else {
        brakeInLeanHold = Math.max(0, brakeInLeanHold - cdt * 3.5)
      }
      // Sustained high-speed emergency brake while sharply steering triggers rear-wheel slip lowside (0.15s brake taps stay safe).
      const slipMinSpd = (wetSurface || offRoadSurface) ? 5.4 : 6.8
      const slipHoldDur = (wetSurface || offRoadSurface) ? .38 : .55
      if (braking && Math.abs(steerInput) >= .6 && Math.abs(lean) >= .28 && (absSpd >= slipMinSpd || (hardBrakeSlipHold > .08 && absSpd >= 4.2))) {
        hardBrakeSlipHold = Math.min(1, hardBrakeSlipHold + cdt / slipHoldDur)
      } else {
        hardBrakeSlipHold = Math.max(0, hardBrakeSlipHold - cdt * 4.5)
      }
      let fallAngle = s.crash.mandatoryFallLeanRad
      if (wetSurface) fallAngle -= s.crash.wetGripPenaltyRad
      if (offRoadSurface) fallAngle -= s.crash.offRoadGripPenaltyRad
      if (brakeInLeanHold > .01) fallAngle -= s.crash.brakeInLeanPenaltyRad * brakeInLeanHold
      gripLimitRad = Math.max(s.crash.minEffectiveFallRad, fallAngle)

      const leanRatio = Math.abs(lean) / gripLimitRad
      const wheelieRatio = wheelieRisk()
      crashRisk = T.MathUtils.clamp(Math.max(leanRatio, wheelieRatio, hardBrakeSlipHold), 0, 1)

      if (canAutoCrash()) {
        if (wheelieTip >= 1) {
          triggerCrash('lowside', steerInput >= 0 ? 1 : -1)
          return speed
        }
        if (hardBrakeSlipHold >= 1) {
          triggerCrash('slip', lean >= 0 ? -1 : 1)
          return speed
        }
        if (Math.abs(lean) >= gripLimitRad && absSpd >= 2.2) {
          triggerCrash('lowside', lean > 0 ? -1 : 1)
          return speed
        }
      }

      const shouldDrain = drainEnabledOverride ?? !isVerifySilentMode()
      if (kind === 'bike' && cdt > 0 && shouldDrain) {
        const effectiveFwd = Math.max(uFwd > .05 ? uFwd : 0, driveEffort)
        const driveFactor = effectiveFwd > .02 ? effectiveFwd : (uFwd < -.05 && prevSpeed <= .05) ? Math.abs(uFwd) * .55 : 0
        const posAccel = Math.max(0, (speed - prevSpeed) / cdt - ebikeBatteryConfig.accelNoiseThreshold)
        const speedRatioBat = (absSpd * 3.6) / EBIKE_COMPLIANT_CAP_KMH
        const leanNorm = Math.min(1.5, Math.abs(lean) / Math.max(.1, s.leanMax))
        const activeLoad = driveFactor > 0
          ? (ebikeBatteryConfig.cruiseDrainPerSec * gSpec.drainScale
            + ebikeBatteryConfig.speedAeroDrainPerSec * speedRatioBat * speedRatioBat
            + ebikeBatteryConfig.accelDrainPerAccel * posAccel
            + ebikeBatteryConfig.wheelieDrainPerSec * wheelieLoad
            + ebikeBatteryConfig.cornerLeanDrainPerSec * leanNorm
            + (tucking ? ebikeBatteryConfig.tuckDrainPerSec : 0)
            + ebikeBatteryConfig.climbDrainPerSlope * Math.max(0, uphillSin)) * driveFactor * profile.drainMul
          : 0
        const beamLoad = headlight === 'high' ? ebikeRealFeaturesConfig.highBeamDrainPerSec : headlight === 'low' ? ebikeRealFeaturesConfig.lowBeamDrainPerSec : 0
        const regen = braking && prevSpeed > 3 ? ebikeBatteryConfig.regenOnBrakePerSec : 0
        drainPerSec = Math.max(0, (ebikeBatteryConfig.idleDrainPerSec + beamLoad + activeLoad - regen) / Math.max(.25, profile.capacityScale))
        batteryPct = Math.max(0, batteryPct - drainPerSec * cdt)
        if (batteryPct <= 0 && headlight !== 'off') headlight = 'off'
        maybeNotifyBattery(batteryStatusOf(batteryPct))
      } else {
        drainPerSec = 0
      }

      return speed
    },
    setPitch(frontY: number | undefined, backY: number | undefined, dt: number) {
      const s = spec()
      const target = frontY !== undefined && backY !== undefined && Math.abs(frontY - backY) < .45
        ? T.MathUtils.clamp(Math.atan2(frontY - backY, 1.1), -s.pitchMax, s.pitchMax)
        : 0
      pitch = T.MathUtils.damp(pitch, target, s.pitchDamp, Math.min(.12, Math.max(0, dt)))
    },
    resolveMove(ctx: BikeMoveContext) {
      setVehicleWorldPos(ctx.pos.x, ctx.pos.y, ctx.pos.z)
      if (ctx.wetSurface !== undefined) wetSurface = ctx.wetSurface

      if (crashPhase !== 'none') {
        ctx.next.x = ctx.pos.x; ctx.next.z = ctx.pos.z; ctx.stopBike()
        return {blocked: true, reason: 'crashed', speed: 0}
      }

      const s = spec()
      const preSpeed = Math.abs(ctx.speed)
      const preLean = Math.abs(lean)
      const preWheelie = wheelie
      const fwdX = -Math.sin(ctx.heading), fwdZ = -Math.cos(ctx.heading), sign: -1 | 1 = ctx.speed >= 0 ? 1 : -1
      const rightX = Math.cos(ctx.heading), rightZ = -Math.sin(ctx.heading)
      const leadReach = kind === 'bicycle' ? (sign > 0 ? .78 : .74) : (sign > 0 ? .86 : .80)
      const halfW = kind === 'bicycle' ? .30 : .34

      const houseBlockedAt = (cx: number, cz: number) =>
        ctx.insideHouse(cx + fwdX * sign * leadReach, cz + fwdZ * sign * leadReach)
        || ctx.insideHouse(cx + fwdX * sign * (leadReach - .04) - rightX * halfW, cz + fwdZ * sign * (leadReach - .04) - rightZ * halfW)
        || ctx.insideHouse(cx + fwdX * sign * (leadReach - .04) + rightX * halfW, cz + fwdZ * sign * (leadReach - .04) + rightZ * halfW)

      const maybeCrashOnImpact = (reason: '' | 'building' | 'collision', impactSpeed = preSpeed) => {
        if (!reason || crashPhase !== 'none' || !shouldImpactCrash(impactSpeed, preLean, preWheelie)) return false
        triggerCrash('impact', steerInput >= 0 ? 1 : -1)
        return true
      }

      const resolveHullImpact = (reason: 'building' | 'collision', normalX: number, normalZ: number) => {
        const mx = ctx.next.x - ctx.pos.x, mz = ctx.next.z - ctx.pos.z, mLen = Math.hypot(mx, mz)
        const nLen = Math.hypot(normalX, normalZ)
        if (nLen > .1 && mLen > 1e-5) {
          const nx = normalX / nLen, nz = normalZ / nLen
          const approachDot = -(mx * nx + mz * nz) / mLen
          if (approachDot >= .72) {
            maybeCrashOnImpact(reason, preSpeed * Math.max(.75, approachDot))
            ctx.next.x = ctx.pos.x; ctx.next.z = ctx.pos.z; ctx.stopBike()
            return {blocked: true, reason, speed: 0}
          }
          // High-speed steep-lean oblique wall slam still crashes realistically.
          if (approachDot >= .42 && preSpeed >= s.crash.angledImpactCrashMs && preLean >= s.crash.angledImpactLeanRad && canAutoCrash()) {
            triggerCrash('impact', steerInput >= 0 ? 1 : -1)
            ctx.next.x = ctx.pos.x; ctx.next.z = ctx.pos.z; ctx.stopBike()
            return {blocked: true, reason, speed: 0}
          }
          // Glancing scrape along wall / guardrail: project tangentially with progressive outward clearance so bike never snags into wall.
          const dotN = mx * nx + mz * nz
          const tangX = dotN < 0 ? mx - dotN * nx : mx
          const tangZ = dotN < 0 ? mz - dotN * nz : mz
          for (const push of [.015, .05, .10, .16]) {
            const sx = ctx.pos.x + tangX + nx * push
            const sz = ctx.pos.z + tangZ + nz * push
            const slideFree =
              !houseBlockedAt(sx, sz)
              && !ctx.blockedAt(sx, ctx.pos.y, sz)
              && (!ctx.probeHull || !ctx.probeHull(ctx.pos.x, ctx.pos.z, sx, sz, ctx.heading, sign, kind).blocked)
            if (slideFree) {
              ctx.next.x = sx; ctx.next.z = sz
              const nextSpd = ctx.dampBike(ctx.step * (1.1 + Math.max(0, approachDot) * 2.4))
              if (ctx.pavement(sx, sz)) {
                onPavement = true
                offRoadSurface = false
              }
              return {blocked: false, reason: '', speed: nextSpd}
            }
          }
        }
        maybeCrashOnImpact(reason, preSpeed)
        ctx.next.x = ctx.pos.x; ctx.next.z = ctx.pos.z; ctx.stopBike()
        return {blocked: true, reason, speed: 0}
      }

      if (preSpeed > 1e-4 && ctx.probeHull) {
        const hullHit = ctx.probeHull(ctx.pos.x, ctx.pos.z, ctx.next.x, ctx.next.z, ctx.heading, sign, kind)
        if (hullHit.blocked) {
          return resolveHullImpact(hullHit.reason || 'collision', hullHit.normalX, hullHit.normalZ)
        }
      }

      if (preSpeed > 1e-4 && houseBlockedAt(ctx.next.x, ctx.next.z)) {
        maybeCrashOnImpact('building')
        ctx.next.x = ctx.pos.x; ctx.next.z = ctx.pos.z; ctx.stopBike()
        return {blocked: true, reason: 'building', speed: 0}
      }
      if (ctx.collisionBlocked || Math.hypot(ctx.move.x, ctx.move.z) < preSpeed * ctx.step * .35) {
        const hit = ctx.collisionKind(fwdX * sign, fwdZ * sign)
        if (hit) {
          maybeCrashOnImpact(hit)
          ctx.next.x = ctx.pos.x; ctx.next.z = ctx.pos.z; ctx.stopBike()
          return {blocked: true, reason: hit, speed: 0}
        }
      }
      if (ctx.pavement(ctx.next.x, ctx.next.z)) {
        onPavement = true
        offRoadSurface = false
        return {blocked: false, reason: '', speed: ctx.speed}
      }

      // Leaving pavement: glide along shallow road-edge angles; high-speed curb jumps destabilize.
      const wasOnPavement = onPavement
      if (onPavement) {
        const mx = ctx.next.x - ctx.pos.x, mz = ctx.next.z - ctx.pos.z, mLen = Math.hypot(mx, mz)
        const safeAt = (sx: number, sz: number) =>
          ctx.pavement(sx, sz)
          && !houseBlockedAt(sx, sz)
          && !ctx.blockedAt(sx, ctx.pos.y, sz)
          && (!ctx.probeHull || !ctx.probeHull(ctx.pos.x, ctx.pos.z, sx, sz, ctx.heading, sign, kind).blocked)

        const canX = mLen > 1e-6 && Math.abs(mx) >= mLen * .45 && safeAt(ctx.next.x, ctx.pos.z)
        const canZ = mLen > 1e-6 && Math.abs(mz) >= mLen * .45 && safeAt(ctx.pos.x, ctx.next.z)
        if (canX && (!canZ || Math.abs(mx) >= Math.abs(mz))) {
          ctx.next.z = ctx.pos.z
          return {blocked: false, reason: '', speed: ctx.dampBike(ctx.step * .5)}
        }
        if (canZ) {
          ctx.next.x = ctx.pos.x
          return {blocked: false, reason: '', speed: ctx.dampBike(ctx.step * .5)}
        }

        let inX = 0, inZ = 0
        for (const ox of [-4, 0, 4]) for (const oz of [-4, 0, 4]) {
          if ((ox || oz) && ctx.pavement(ctx.next.x + ox, ctx.next.z + oz)) {
            inX += ox; inZ += oz
          }
        }
        const inLen = Math.hypot(inX, inZ)
        if (inLen > 1e-4 && mLen > 1e-6) {
          const nx = inX / inLen, nz = inZ / inLen
          const outDot = mx * nx + mz * nz
          if (-outDot <= mLen * .82) {
            let tx = outDot < 0 ? mx - outDot * nx : mx
            let tz = outDot < 0 ? mz - outDot * nz : mz
            tx += nx * mLen * .35; tz += nz * mLen * .35
            const sx = ctx.pos.x + tx, sz = ctx.pos.z + tz
            if (safeAt(sx, sz)) {
              ctx.next.x = sx; ctx.next.z = sz
              return {blocked: false, reason: '', speed: ctx.dampBike(ctx.step * .5)}
            }
          }
        }
      }

      onPavement = false
      offRoadSurface = true
      if (wasOnPavement && preSpeed >= s.crash.offRoadShockMs && (preLean >= .18 || Math.abs(steerInput) > .35) && canAutoCrash()) {
        triggerCrash('lowside', lean > 0 ? -1 : 1)
        return {blocked: true, reason: 'crashed', speed: 0}
      }
      return {blocked: false, reason: '', speed: ctx.capOffRoad(ctx.step, s.offRoadCap || OFF_ROAD_CAP)}
    },
  }
}

function solvePedalIK(phase: number): [number, number] {
  const dy = (.33 + .15 * Math.cos(phase)) - .88
  const dz = (.05 - .15 * Math.sin(phase)) - .23
  const d = T.MathUtils.clamp(Math.hypot(dy, dz), .24, .88)
  const alpha = Math.atan2(-dz, -dy)
  const L1 = .45, L2 = .45
  const cosKnee = T.MathUtils.clamp((L1 * L1 + L2 * L2 - d * d) / (2 * L1 * L2), -1, 1)
  const beta = Math.acos(T.MathUtils.clamp((L1 * L1 + d * d - L2 * L2) / (2 * L1 * d), -1, 1))
  return [alpha + beta, -(Math.PI - Math.acos(cosKnee))]
}

/** Handles smooth mount, dynamic rider joint pose (ebike wheelie/tuck/lean + bicycle crank IK), and step-off / crash pose helpers. */
export function createRiderPose(figure: T.Group) {
  const joints = getAvatarJoints(figure) as Record<JointName, {rotation: {x: number; y: number; z: number; set(x: number, y: number, z: number): unknown}} | undefined>
  const startPos = new T.Vector3(), startRot = new Map<JointName, [number, number, number]>()
  const dismountFrom = new T.Vector3(), dismountStartRot = new Map<JointName, [number, number, number]>()
  let startYaw = 0, dismountFromYaw = 0, mountElapsed = bcfg.mountDuration, dismountElapsed = bcfg.dismountDuration, camArmOffset = 0
  let footWeight = 1, pedalPhase = 0

  function clearJoints() {
    clearAvatarPose(figure)
  }

  function applySeatedPose(speed: number, steerInput: number, blend: number, dt: number, kind: RideKind, wheelieRad = 0, tucking = false) {
    const cdt = Math.min(.12, Math.max(0, dt))
    const idleFoot = smoothstep((.35 - Math.abs(speed)) / .35)
    footWeight = T.MathUtils.damp(footWeight, idleFoot, 10, cdt)
    const leanMag = Math.abs(steerInput)
    const tuckAmt = tucking ? 1 : 0
    let targets: Record<JointName, [number, number, number]>
    if (kind === 'bicycle') {
      const spdRatio = Math.max(0, speed) / bicycleConfig.maxSpeed
      const [thighLPedal, shinLPedal] = solvePedalIK(pedalPhase)
      const [thighRPedal, shinRPedal] = solvePedalIK(pedalPhase + Math.PI)
      const cadenceSway = (1 - footWeight) * Math.sin(pedalPhase) * .035 * T.MathUtils.clamp(Math.abs(speed) / 2.5, 0, 1)
      const insideKneeL = steerInput < -.15 && tucking ? -.35 * Math.min(1, leanMag) : 0
      const insideKneeR = steerInput > .15 && tucking ? .35 * Math.min(1, leanMag) : 0
      targets = {
        ThighL: [T.MathUtils.lerp(thighLPedal, .52, footWeight), 0, T.MathUtils.lerp(insideKneeL, -.20, footWeight)],
        ShinL: [T.MathUtils.lerp(shinLPedal, -.50, footWeight), 0, 0],
        ThighR: [thighRPedal, 0, T.MathUtils.lerp(insideKneeR, 0, footWeight)],
        ShinR: [shinRPedal, 0, 0],
        ArmL: [.86 + steerInput * .16 - wheelieRad * .25, -steerInput * .12, 0],
        ArmR: [.86 - steerInput * .16 - wheelieRad * .25, -steerInput * .12, 0],
        ForearmL: [.32 + wheelieRad * .42 + tuckAmt * .20, 0, 0],
        ForearmR: [.32 + wheelieRad * .42 + tuckAmt * .20, 0, 0],
        Torso: [-.14 - spdRatio * .08 - tuckAmt * .22 + wheelieRad * .35, cadenceSway * .5, cadenceSway],
        Head: [.05 + tuckAmt * .14 - wheelieRad * .32, -steerInput * .20, 0],
      }
    } else {
      const spdRatio = Math.max(0, speed) / bcfg.maxSpeed
      const insideKneeL = steerInput < -.15 && tucking ? -.38 * Math.min(1, leanMag) : 0
      const insideKneeR = steerInput > .15 && tucking ? .38 * Math.min(1, leanMag) : 0
      targets = {
        ThighL: [T.MathUtils.lerp(1.25, .56, footWeight), 0, T.MathUtils.lerp(insideKneeL, -.22, footWeight)],
        ShinL: [T.MathUtils.lerp(-1.4, -.55, footWeight), 0, 0],
        ThighR: [1.25, 0, T.MathUtils.lerp(insideKneeR, 0, footWeight)],
        ShinR: [-1.4, 0, 0],
        ArmL: [.9 + steerInput * .16 - wheelieRad * .28, -steerInput * .12, 0],
        ArmR: [.9 - steerInput * .16 - wheelieRad * .28, -steerInput * .12, 0],
        ForearmL: [.35 + wheelieRad * .45 + tuckAmt * .20, 0, 0],
        ForearmR: [.35 + wheelieRad * .45 + tuckAmt * .20, 0, 0],
        Torso: [-.09 - spdRatio * .06 - tuckAmt * .22 + wheelieRad * .38, 0, 0],
        Head: [tuckAmt * .14 - wheelieRad * .35, -steerInput * .20, 0],
      }
    }
    for (const name of JOINT_NAMES) {
      const joint = joints[name]
      if (!joint) continue
      const [tx, ty, tz] = targets[name]
      if (blend < 1) {
        const from = startRot.get(name) ?? [0, 0, 0]
        joint.rotation.set(
          T.MathUtils.lerp(from[0], tx, blend),
          T.MathUtils.lerp(from[1], ty, blend),
          T.MathUtils.lerp(from[2], tz, blend),
        )
      } else {
        joint.rotation.set(tx, ty, tz)
      }
    }
  }

  return {
    get mounted() { return mountElapsed >= bcfg.mountDuration },
    get pedalPhase() { return pedalPhase },
    startMount(footPos: {x:number; y:number; z:number}, yawYaw: number) {
      startPos.set(footPos.x, footPos.y, footPos.z)
      startYaw = yawYaw
      mountElapsed = 0
      dismountElapsed = bcfg.dismountDuration
      footWeight = 1
      pedalPhase = 0
      for (const name of JOINT_NAMES) {
        const r = joints[name]?.rotation
        startRot.set(name, r ? [r.x, r.y, r.z] : [0, 0, 0])
      }
    },
    startDismount(prevVisualPos: T.Vector3, prevVisualYaw: number) {
      dismountFrom.copy(prevVisualPos)
      dismountFromYaw = prevVisualYaw
      dismountElapsed = 0
      mountElapsed = bcfg.mountDuration
      figure.rotation.x = figure.rotation.z = 0
      for (const name of JOINT_NAMES) {
        const r = joints[name]?.rotation
        dismountStartRot.set(name, r ? [r.x, r.y, r.z] : [0, 0, 0])
      }
    },
    reset() {
      mountElapsed = bcfg.mountDuration
      dismountElapsed = bcfg.dismountDuration
      camArmOffset = 0
      pedalPhase = 0
      figure.rotation.x = figure.rotation.z = 0
      clearJoints()
    },
    advanceMount(dt: number) {
      if (mountElapsed < bcfg.mountDuration) mountElapsed = Math.min(bcfg.mountDuration, mountElapsed + Math.max(0, dt))
    },
    cameraArm(riding: boolean, dt: number, snap: boolean) {
      const target = riding ? 2.6 : 0
      if (snap && dt <= 0) camArmOffset = target
      else camArmOffset = T.MathUtils.damp(camArmOffset, target, riding ? 12 : 10, Math.min(.12, Math.max(0, dt)))
      return camArmOffset
    },
    updateRiding(
      bikePos: T.Vector3,
      heading: number,
      lean: number,
      pitch: number,
      speed: number,
      steerInput: number,
      dt: number,
      kind: RideKind = 'bike',
      bikeMesh?: T.Object3D | null,
      wheelieRad = 0,
      tucking = false,
    ) {
      const cdt = Math.min(.12, Math.max(0, dt))
      if (kind === 'bicycle') {
        pedalPhase = (pedalPhase + (speed / .33) * cdt * .48) % (Math.PI * 2)
        if (pedalPhase < 0) pedalPhase += Math.PI * 2
        const crank = bikeMesh?.getObjectByName('Crank')
        if (crank) crank.rotation.x = -pedalPhase
      }
      const t = smoothstep(mountElapsed / bcfg.mountDuration)
      const seatOffset = kind === 'bicycle' ? .22 : .23
      const seatLift = kind === 'bicycle' ? .035 : 0
      const seatX = bikePos.x + Math.sin(heading) * seatOffset
      const seatZ = bikePos.z + Math.cos(heading) * seatOffset
      const seatY = bikePos.y + seatLift - Math.sin(wheelieRad) * .22
      const swing = t < 1 ? Math.sin(t * Math.PI) : 0
      if (t < 1) {
        figure.position.set(
          T.MathUtils.lerp(startPos.x, seatX, t),
          T.MathUtils.lerp(startPos.y, seatY, t) + swing * .18,
          T.MathUtils.lerp(startPos.z, seatZ, t),
        )
        figure.rotation.set(0, startYaw + shortestAngle(startYaw, heading) * t, -swing * .10, 'YXZ')
      } else {
        figure.position.set(seatX, seatY, seatZ)
        figure.rotation.set(pitch * .45 + wheelieRad * .55, heading, lean * .9, 'YXZ')
      }
      applySeatedPose(speed, steerInput, t, dt, kind, wheelieRad, tucking)
      if (swing > 1e-4) {
        if (joints.ThighR) {
          joints.ThighR.rotation.x += swing * .35
          joints.ThighR.rotation.z -= swing * .55
        }
        if (joints.ShinR) joints.ShinR.rotation.x -= swing * .30
        if (joints.Torso) joints.Torso.rotation.x -= swing * .14
      }
    },
    /** Applies visual pose during downed / rider-gets-up-first / bike-pickup phases for external render loops. */
    applyCrashPhasePose(snap: TwoWheelCrashSnapshot) {
      if (snap.phase === 'none' || snap.phase === 'bike_down') {
        figure.rotation.x = figure.rotation.z = 0
        clearJoints()
        return
      }
      if (
        snap.knockdown?.isDown &&
        snap.knockdown.variant &&
        (snap.phase === 'sliding' || snap.phase === 'downed' || snap.phase === 'rider_rising')
      ) {
        figure.rotation.y = snap.riderYaw
        const effectiveSnap: KnockdownSnapshot =
          snap.phase === 'rider_rising'
            ? {...snap.knockdown, phase: 'rising', riseProgress: snap.riderStandProgress, isRecovering: true}
            : snap.knockdown
        applyKnockdownPose(figure, joints, effectiveSnap, snap.riderPos)
        return
      }
      if (snap.phase === 'sliding' || snap.phase === 'downed') {
        figure.position.set(snap.riderPos.x, snap.riderPos.y + .18, snap.riderPos.z)
        figure.rotation.set(-.95, snap.riderYaw - snap.side * .35, snap.side * 1.15, 'YXZ')
        if (joints.ThighL) joints.ThighL.rotation.set(.45, 0, -.18)
        if (joints.ThighR) joints.ThighR.rotation.set(.68, 0, .24)
        if (joints.ShinL) joints.ShinL.rotation.set(-.55, 0, 0)
        if (joints.ShinR) joints.ShinR.rotation.set(-.82, 0, 0)
        if (joints.ArmL) joints.ArmL.rotation.set(1.25, 0, -.32)
        if (joints.ArmR) joints.ArmR.rotation.set(.95, 0, .42)
        if (joints.Torso) joints.Torso.rotation.set(.18, 0, 0)
        return
      }
      if (snap.phase === 'rider_rising') {
        const up = smoothstep(snap.riderStandProgress)
        const fallRoll = snap.side * 1.15 * (1 - up)
        const fallPitch = -.95 * (1 - up)
        const kneelDip = Math.sin(up * Math.PI) * .28
        figure.position.set(snap.riderPos.x, snap.riderPos.y + .18 * (1 - up), snap.riderPos.z)
        figure.rotation.set(fallPitch, snap.riderYaw - snap.side * .35 * (1 - up), fallRoll, 'YXZ')
        if (joints.ThighL) joints.ThighL.rotation.set((.45 + kneelDip) * (1 - up), 0, -.18 * (1 - up))
        if (joints.ThighR) joints.ThighR.rotation.set((.68 + kneelDip * 1.3) * (1 - up), 0, .24 * (1 - up))
        if (joints.ShinL) joints.ShinL.rotation.set((-.55 - kneelDip * 1.4) * (1 - up), 0, 0)
        if (joints.ShinR) joints.ShinR.rotation.set((-.82 - kneelDip * 1.5) * (1 - up), 0, 0)
        if (joints.ArmL) joints.ArmL.rotation.set(1.25 * (1 - up), 0, -.32 * (1 - up))
        if (joints.ArmR) joints.ArmR.rotation.set(.95 * (1 - up), 0, .42 * (1 - up))
        if (joints.Torso) joints.Torso.rotation.set(.18 * (1 - up) - kneelDip * .5, 0, 0)
        return
      }
      if (snap.phase === 'picking_up') {
        const lift = smoothstep(snap.pickupProgress)
        const bend = Math.sin(lift * Math.PI)
        figure.position.set(snap.pickupSpot.x, snap.pickupSpot.y, snap.pickupSpot.z)
        figure.rotation.set(0, snap.pickupSpot.yaw, 0, 'YXZ')
        if (joints.Torso) joints.Torso.rotation.set(-.55 * bend, 0, 0)
        if (joints.ThighL) joints.ThighL.rotation.set(.42 * bend, 0, 0)
        if (joints.ThighR) joints.ThighR.rotation.set(.32 * bend, 0, 0)
        if (joints.ShinL) joints.ShinL.rotation.set(-.58 * bend, 0, 0)
        if (joints.ShinR) joints.ShinR.rotation.set(-.45 * bend, 0, 0)
        if (joints.ArmL) joints.ArmL.rotation.set(1.05 * bend, 0, 0)
        if (joints.ArmR) joints.ArmR.rotation.set(1.05 * bend, 0, 0)
      }
    },
    applyDismount(currentFootPos: T.Vector3, targetYaw: number, dt: number): boolean {
      if (dismountElapsed >= bcfg.dismountDuration) return false
      if (dt > 0) dismountElapsed = Math.min(bcfg.dismountDuration, dismountElapsed + Math.min(.12, dt))
      const t = smoothstep(dismountElapsed / bcfg.dismountDuration)
      figure.position.lerpVectors(dismountFrom, currentFootPos, t)
      figure.position.y += Math.sin(t * Math.PI) * .12
      figure.rotation.y = dismountFromYaw + shortestAngle(dismountFromYaw, targetYaw) * t
      if (t >= 1) {
        clearJoints()
        return true
      } else {
        for (const name of JOINT_NAMES) {
          const joint = joints[name]
          if (!joint) continue
          const from = dismountStartRot.get(name) ?? [0, 0, 0]
          joint.rotation.set(from[0] * (1 - t), from[1] * (1 - t), from[2] * (1 - t))
        }
      }
      return false
    },
    clearJoints,
  }
}
