import * as T from 'three'
import type {EbikeModConfig, EbikeModPreset, EbikeVehicleKind, EbikeVisualRig} from './vehicle-model'
import type {TwoWheelHeadlightMode} from './ebike-state-coupling'
import type {EbikeTurnSignal} from './config'
import {EBIKE_SHARED_MAX_KMH} from './tuning'

export type EbikeCrashPhase = 'none' | 'crashed' | 'recovering'
export type EbikeCrashReason = '' | 'impact' | 'lowside' | 'loopout' | 'slip'
export type EbikeVehicleType = EbikeVehicleKind

const isVerifySilent = () =>
  typeof location !== 'undefined' && (() => {
    const p = new URLSearchParams(location.search)
    return p.has('verify') && p.get('stunt') !== '1'
  })()

export interface EbikeVehicleProfile {
  type: EbikeVehicleType
  label: string
  badge: string
  maxKmh: number
  gearCaps: readonly [number, number, number, number]
  drainBase: number
}

export const EBIKE_VEHICLE_PROFILES: Record<EbikeVehicleType, EbikeVehicleProfile> = {
  normal: {type: 'normal', label: '普通电动车', badge: '电摩', maxKmh: 50, gearCaps: [18, 25, 38, 50], drainBase: .24},
  shared: {
    type: 'shared',
    label: '共享电动车',
    badge: '共享',
    maxKmh: EBIKE_SHARED_MAX_KMH,
    gearCaps: [EBIKE_SHARED_MAX_KMH, EBIKE_SHARED_MAX_KMH, EBIKE_SHARED_MAX_KMH, EBIKE_SHARED_MAX_KMH],
    drainBase: .42,
  },
}

export interface EbikeGearSpec {
  id: number
  label: string
  hint: string
  targetKmh: number
  wheelieEase: number
}

export const EBIKE_GEARS: readonly EbikeGearSpec[] = [
  {id: 1, label: 'D1', hint: '缓行', targetKmh: 18, wheelieEase: .45},
  {id: 2, label: 'D2', hint: '合规', targetKmh: 25, wheelieEase: .75},
  {id: 3, label: 'D3', hint: '提速', targetKmh: 38, wheelieEase: 1.05},
  {id: 4, label: 'S', hint: '运动', targetKmh: 50, wheelieEase: 1.35},
]

export interface EbikeRideControlInput {
  gearDelta: number
  gearSelect: number | null
  wheelie: boolean
  tuck: boolean
  recover: boolean
  cycleMod: boolean
  parkToggle?: boolean
  kickstandToggle?: boolean
  headlightCycle?: boolean
  turnLeftToggle?: boolean
  turnRightToggle?: boolean
  hazardToggle?: boolean
  horn?: boolean
  hornPulse?: boolean
  cruiseToggle?: boolean
}

/**
 * Shared telemetry contract between dynamics (Hy2: ride.ts) and visual/HUD layer (Hy3: ebike-fx.ts / walk.ts).
 * When Hy2 exposes these fields on `rides`, the visual controller consumes them directly; otherwise it falls
 * back to lightweight presentation-side estimation so riders still get live lean, wheelie, gear & crash FX.
 */
export interface ExternalEbikeTelemetry {
  vehicleType?: EbikeVehicleType
  isShared?: boolean
  gear?: number
  gearCount?: number
  gearLabel?: string
  gearHint?: string
  maxKmh?: number
  battery?: number
  lowBattery?: boolean
  criticalBattery?: boolean
  batteryDepleted?: boolean
  wheelie?: number
  longPitch?: number
  lean?: number
  leanLimit?: number
  leanRateDegPerSec?: number
  mandatoryFallLeanRad?: number
  effectiveFallLeanRad?: number
  leanDangerRatio?: number
  crashRisk?: number
  wheelieTip?: number
  tucking?: boolean
  braking?: boolean
  parkLocked?: boolean
  kickstandDown?: boolean
  throttleBlockedByPark?: boolean
  parkWarnSeq?: number
  headlight?: TwoWheelHeadlightMode
  taillight?: boolean
  brakeLight?: boolean
  turnSignal?: EbikeTurnSignal
  leftSignalLit?: boolean
  rightSignalLit?: boolean
  hazard?: boolean
  blinkOn?: boolean
  hornActive?: boolean
  hornSeq?: number
  cruiseControl?: boolean
  cruiseTargetKmh?: number
  crashPhase?: EbikeCrashPhase
  crashReason?: EbikeCrashReason
  crashSide?: -1 | 1
  crashProgress?: number
  recoverProgress?: number
}

export interface EbikeTelemetrySnapshot {
  vehicleType: EbikeVehicleType
  vehicleLabel: string
  vehicleBadge: string
  gear: number
  gearCount?: number
  gearLabel: string
  gearHint?: string
  maxKmh: number
  speed: number
  kmh: number
  battery: number
  lowBattery: boolean
  criticalBattery: boolean
  batteryDepleted: boolean
  lean: number
  leanLimit: number
  leanRateDegPerSec?: number
  mandatoryFallLeanRad?: number
  effectiveFallLeanRad?: number
  leanDangerRatio?: number
  crashRisk?: number
  wheelieTip?: number
  wheelie: number
  longPitch?: number
  steerInput: number
  tucking: boolean
  braking: boolean
  parkLocked?: boolean
  kickstandDown?: boolean
  throttleBlockedByPark?: boolean
  parkWarnSeq?: number
  headlight?: TwoWheelHeadlightMode
  taillight?: boolean
  brakeLight?: boolean
  turnSignal?: EbikeTurnSignal
  leftSignalLit?: boolean
  rightSignalLit?: boolean
  hazard?: boolean
  blinkOn?: boolean
  hornActive?: boolean
  hornSeq?: number
  cruiseControl?: boolean
  cruiseTargetKmh?: number
  crashPhase: EbikeCrashPhase
  crashReason: EbikeCrashReason
  crashSide: -1 | 1
  crashElapsed: number
  recoverProgress: number
  modPreset: EbikeModPreset
}

export const RIDER_JOINT_NAMES = [
  'Hips', 'Torso', 'Head',
  'ArmL', 'ArmR', 'ForearmL', 'ForearmR',
  'ThighL', 'ThighR', 'ShinL', 'ShinR',
] as const

export type RiderJointName = (typeof RIDER_JOINT_NAMES)[number]
export interface RiderJointRotation {
  x: number
  y: number
  z: number
  set(x: number, y: number, z: number): unknown
}
export type RiderJoints = Record<RiderJointName, {rotation: RiderJointRotation} | undefined>

const MOD_ORDER: readonly EbikeModPreset[] = ['stock', 'ghostfire', 'neon']

function smoothstep(t: number): number {
  const c = T.MathUtils.clamp(t, 0, 1)
  return c * c * (3 - 2 * c)
}

function shortestAngle(from: number, to: number): number {
  return Math.atan2(Math.sin(to - from), Math.cos(to - from))
}

export interface CrashSlideResult {
  bikeOffset: T.Vector3
  riderOffset: T.Vector3
  bikeRoll: number
  bikeLift: number
  riderGroundBlend: number
}

export interface SafeMoveProbe {
  canPlace: (x: number, z: number) => boolean
  supportY: (x: number, z: number, refY: number) => number
}

export function createEbikeFxController() {
  let vehicleType: EbikeVehicleType = 'normal'
  let gear = 2
  let battery = 100
  let modPreset: EbikeModPreset = 'stock'
  let customMods: Partial<EbikeModConfig> | null = null
  let wheelie = 0
  let leanExtra = 0
  let prevSpeed = 0
  let longAccel = 0
  let crashPhase: EbikeCrashPhase = 'none'
  let crashReason: EbikeCrashReason = ''
  let crashSide: -1 | 1 = 1
  let crashElapsed = 0
  let recoverElapsed = 0
  let crashHeading = 0
  let crashSlideSpeed = 0
  let riderEjectX = 0
  let riderEjectZ = 0
  let bikeSlideX = 0
  let bikeSlideZ = 0
  let lastNotifiedCrash: EbikeCrashPhase = 'none'
  let lowBatteryWarned = false

  const RECOVER_DURATION = .72
  const LEAN_LIMIT = .56

  function currentGearSpec(): EbikeGearSpec {
    return EBIKE_GEARS[T.MathUtils.clamp(gear - 1, 0, EBIKE_GEARS.length - 1)]
  }

  function resetPoseOnly() {
    wheelie = 0
    leanExtra = 0
    prevSpeed = 0
    longAccel = 0
    crashPhase = 'none'
    crashReason = ''
    crashElapsed = 0
    recoverElapsed = 0
    crashSlideSpeed = 0
    riderEjectX = riderEjectZ = 0
    bikeSlideX = bikeSlideZ = 0
    lastNotifiedCrash = 'none'
  }

  /** Resets to <=25 km/h compliant gear (D2) on every mount while keeping vehicle type and remaining battery. */
  function resetForMount(type: EbikeVehicleType = 'normal', initialBattery = 100) {
    vehicleType = type
    gear = type === 'shared' ? 1 : 2
    battery = T.MathUtils.clamp(initialBattery, 0, 100)
    lowBatteryWarned = battery <= 20
    if (type === 'shared') {
      modPreset = 'stock'
      customMods = null
    }
    resetPoseOnly()
  }

  function setVehicleType(type: EbikeVehicleType) {
    vehicleType = type
    if (type === 'shared') {
      gear = 1
      modPreset = 'stock'
      customMods = null
    }
  }

  function setBattery(pct: number) {
    battery = T.MathUtils.clamp(pct, 0, 100)
    lowBatteryWarned = battery <= 20
  }

  function triggerCrash(reason: Exclude<EbikeCrashReason, ''>, side: -1 | 1, heading: number, entrySpeed: number, silentToast = false) {
    if (crashPhase !== 'none') return
    crashPhase = 'crashed'
    crashReason = reason
    crashSide = side
    crashElapsed = 0
    recoverElapsed = 0
    crashHeading = heading
    crashSlideSpeed = T.MathUtils.clamp(Math.abs(entrySpeed), 3.6, 13)
    bikeSlideX = bikeSlideZ = 0
    // Separate rider cleanly sideways away from bike center on impact so limbs never clip bike chassis.
    const sideX = Math.cos(heading) * side, sideZ = -Math.sin(heading) * side
    riderEjectX = -sideX * .55
    riderEjectZ = -sideZ * .55
    if (!silentToast && !isVerifySilent()) {
      window.dispatchEvent(new CustomEvent('walk:toast', {
        detail: {
          text: reason === 'lowside'
            ? '压弯过低打滑摔车！连按空格或点击起身 5 次先站起，再去扶车'
            : reason === 'slip'
              ? '急刹侧滑摔车！连按空格或点击起身 5 次先站起，再去扶车'
              : reason === 'loopout'
                ? '翘头翻车！连按空格或点击起身 5 次先站起，再去扶车'
                : '猛烈撞击倒车！连按空格或点击起身 5 次先站起，再去扶车',
          ms: 2600,
        },
      }))
    }
  }

  function startRecover() {
    if (crashPhase !== 'crashed') return false
    crashPhase = 'recovering'
    recoverElapsed = 0
    return true
  }

  /** 切到下一个预设；`allowed` 限定可选范围（IDOK-1115：素车 + 这辆车已拥有的套装）。 */
  function cycleModPreset(allowed: readonly EbikeModPreset[] = MOD_ORDER): EbikeModPreset {
    if (vehicleType === 'shared') return 'stock'
    const order = MOD_ORDER.filter(p => allowed.includes(p))
    if (!order.length) return modPreset
    const idx = MOD_ORDER.indexOf(modPreset)
    const next = order.find(p => MOD_ORDER.indexOf(p) > idx) ?? order[0]
    if (next === modPreset) return modPreset
    modPreset = next
    customMods = null
    return modPreset
  }

  function setModPreset(preset: EbikeModPreset, overrides?: Partial<EbikeModConfig>) {
    if (vehicleType === 'shared') {
      modPreset = 'stock'
      customMods = null
      return
    }
    modPreset = preset
    customMods = overrides ?? null
  }

  function step(
    dt: number,
    base: {
      speed: number
      heading: number
      lean: number
      steerInput: number
      braking: boolean
      obstacle: string
      allowAutoCrash: boolean
    },
    input: EbikeRideControlInput,
    external?: ExternalEbikeTelemetry,
    probe?: SafeMoveProbe,
  ): EbikeTelemetrySnapshot {
    const cdt = Math.min(.1, Math.max(0, dt))

    if (external?.vehicleType !== undefined) setVehicleType(external.vehicleType)
    else if (external?.isShared !== undefined) setVehicleType(external.isShared ? 'shared' : 'normal')

    if (input.cycleMod) cycleModPreset()

    if (vehicleType === 'shared') {
      gear = 1
    } else if (external?.gear !== undefined) {
      if (external.gear >= 1) gear = T.MathUtils.clamp(Math.round(external.gear), 1, EBIKE_GEARS.length)
    } else {
      if (input.gearSelect !== null) gear = T.MathUtils.clamp(input.gearSelect, 1, EBIKE_GEARS.length)
      else if (input.gearDelta !== 0) gear = T.MathUtils.clamp(gear + input.gearDelta, 1, EBIKE_GEARS.length)
    }

    const gearSpec = currentGearSpec()
    const profile = EBIKE_VEHICLE_PROFILES[vehicleType]

    if (external?.battery !== undefined) {
      battery = T.MathUtils.clamp(external.battery, 0, 100)
    } else if (base.allowAutoCrash && cdt > 0 && crashPhase === 'none') {
      const spdNorm = T.MathUtils.clamp(Math.abs(base.speed) / (profile.maxKmh / 3.6), 0, 1.4)
      const gearMult = [.55, .9, 1.35, 1.85][gear - 1] ?? 1
      const wheelieExtra = wheelie > .1 ? .35 : 0
      if (spdNorm > .04) {
        battery = Math.max(0, battery - profile.drainBase * gearMult * (spdNorm + wheelieExtra) * cdt)
      }
    }
    if (external?.battery === undefined) {
      if (battery <= 20 && !lowBatteryWarned) {
        lowBatteryWarned = true
        if (!isVerifySilent()) {
          window.dispatchEvent(new CustomEvent('walk:toast', {detail: {text: '电量低于 20%，请注意及时减挡省电', ms: 2400}}))
        }
      } else if (battery > 24) {
        lowBatteryWarned = false
      }
    }

    if (external?.crashPhase !== undefined) {
      crashPhase = external.crashPhase
      crashReason = external.crashReason ?? ''
      crashSide = external.crashSide ?? (base.lean >= 0 ? 1 : -1)
      if (crashPhase === 'crashed') crashElapsed += cdt
      if (crashPhase === 'recovering') recoverElapsed = (external.recoverProgress ?? 0) * RECOVER_DURATION
      if (crashPhase !== lastNotifiedCrash && crashPhase === 'crashed') {
        lastNotifiedCrash = crashPhase
      }
      if (crashPhase === 'none') {
        lastNotifiedCrash = 'none'
        bikeSlideX = bikeSlideZ = riderEjectX = riderEjectZ = 0
      }
    } else {
      // Local presentation state machine when Hy2 physics telemetry isn't attached yet.
      if (crashPhase === 'none') {
        if (input.wheelie && vehicleType !== 'shared' && base.speed > 1.2) {
          // IDOK-153: presentation-only fallback — slow rise to the 52° max, never crashes by itself
          // (the physics path in ride.ts owns the hard-turn-in-wheelie tip-over).
          const cap = 52 * Math.PI / 180
          const targetWheelie = T.MathUtils.clamp(.8 * gearSpec.wheelieEase * T.MathUtils.clamp(base.speed / 4.5, .4, 1.15), .22, cap)
          wheelie = T.MathUtils.damp(wheelie, targetWheelie, 2.5, cdt)
        } else {
          wheelie = T.MathUtils.damp(wheelie, 0, 11, cdt)
        }

        const tuckBoost = input.tuck && Math.abs(base.steerInput) > .15 && base.speed > 2.2
          ? -Math.sign(base.steerInput) * .30 * Math.min(1, base.speed / 5.5)
          : 0
        leanExtra = T.MathUtils.damp(leanExtra, tuckBoost, 8, cdt)

        const totalLean = T.MathUtils.clamp((external?.lean ?? base.lean) + leanExtra, -.68, .68)
        if (base.allowAutoCrash) {
          const speedDrop = cdt > 1e-4 ? (prevSpeed - base.speed) / cdt : 0
          // Keep 25 km/h (6.94 m/s) compliant bumps safe; high-speed wall hits above ~27 km/h trigger impact crash.
          if (base.obstacle && prevSpeed > 7.4 && base.speed < .6 && speedDrop > 20) {
            triggerCrash('impact', base.steerInput >= 0 ? 1 : -1, base.heading, prevSpeed)
          } else if (input.tuck && Math.abs(totalLean) > LEAN_LIMIT && base.speed > 4.6) {
            triggerCrash('lowside', totalLean > 0 ? -1 : 1, base.heading, base.speed)
          }
        }
      } else if (crashPhase === 'crashed') {
        crashElapsed += cdt
        wheelie = T.MathUtils.damp(wheelie, 0, 12, cdt)
        leanExtra = T.MathUtils.damp(leanExtra, 0, 10, cdt)

        if (crashSlideSpeed > .05 && cdt > 0) {
          const fwdX = -Math.sin(crashHeading), fwdZ = -Math.cos(crashHeading)
          const sideX = Math.cos(crashHeading) * crashSide, sideZ = -Math.sin(crashHeading) * crashSide
          const bikeStep = crashSlideSpeed * .35 * cdt
          const riderStep = crashSlideSpeed * .72 * cdt
          const nextBx = bikeSlideX + fwdX * bikeStep + sideX * bikeStep * .42
          const nextBz = bikeSlideZ + fwdZ * bikeStep + sideZ * bikeStep * .42
          if (!probe || probe.canPlace(nextBx, nextBz)) {
            bikeSlideX = nextBx; bikeSlideZ = nextBz
          }
          const nextRx = riderEjectX + fwdX * riderStep - sideX * riderStep * .62
          const nextRz = riderEjectZ + fwdZ * riderStep - sideZ * riderStep * .62
          if (!probe || probe.canPlace(nextRx, nextRz)) {
            riderEjectX = nextRx; riderEjectZ = nextRz
          }
          crashSlideSpeed = Math.max(0, crashSlideSpeed - 6.2 * cdt)
        }

        if (input.recover && crashElapsed > .25) startRecover()
      } else if (crashPhase === 'recovering') {
        recoverElapsed += cdt
        if (recoverElapsed >= RECOVER_DURATION) {
          crashPhase = 'none'
          crashReason = ''
          crashElapsed = 0
          recoverElapsed = 0
          bikeSlideX = bikeSlideZ = riderEjectX = riderEjectZ = 0
        }
      }
    }

    if (cdt > 1e-4) {
      const rawAccel = (base.speed - prevSpeed) / cdt
      longAccel = T.MathUtils.damp(longAccel, T.MathUtils.clamp(rawAccel, -12, 12), 10, cdt)
      prevSpeed = base.speed
    }

    const finalWheelie = external?.wheelie ?? wheelie
    // Never superimpose presentation-only leanExtra on top of authoritative ride.ts lean telemetry.
    const finalLean = external?.lean !== undefined
      ? T.MathUtils.clamp(external.lean, -.72, .72)
      : T.MathUtils.clamp(base.lean + leanExtra, -.68, .68)
    const lowBattery = external?.lowBattery ?? battery <= 20
    const criticalBattery = external?.criticalBattery ?? battery <= 10
    const batteryDepleted = external?.batteryDepleted ?? battery <= .05
    const gearCap = profile.gearCaps[gear - 1] ?? profile.maxKmh
    const effMaxKmh = external?.maxKmh ?? (batteryDepleted ? 10 : criticalBattery ? Math.min(gearCap, 16) : gearCap)
    const parkLocked = external?.parkLocked ?? false
    const headlight = external?.headlight ?? 'off'
    const brakingNow = external?.braking ?? base.braking
    const finalLongPitch = external?.longPitch ?? (crashPhase !== 'none' || parkLocked || finalWheelie > .12 ? 0 : T.MathUtils.clamp(longAccel * .0052, -.065, .035))

    return {
      vehicleType,
      vehicleLabel: profile.label,
      vehicleBadge: profile.badge,
      gear: external?.gear ?? gear,
      gearCount: external?.gearCount ?? EBIKE_GEARS.length,
      gearLabel: external?.gearLabel ?? gearSpec.label,
      gearHint: external?.gearHint ?? gearSpec.hint,
      maxKmh: effMaxKmh,
      speed: base.speed,
      kmh: Math.round(Math.abs(base.speed) * 3.6),
      battery: Math.round(battery * 10) / 10,
      lowBattery,
      criticalBattery,
      batteryDepleted,
      lean: finalLean,
      leanLimit: external?.leanLimit ?? LEAN_LIMIT,
      leanRateDegPerSec: external?.leanRateDegPerSec,
      mandatoryFallLeanRad: external?.mandatoryFallLeanRad,
      effectiveFallLeanRad: external?.effectiveFallLeanRad,
      leanDangerRatio: external?.leanDangerRatio,
      crashRisk: external?.crashRisk,
      wheelieTip: external?.wheelieTip,
      wheelie: finalWheelie,
      longPitch: finalLongPitch,
      steerInput: base.steerInput,
      tucking: external?.tucking ?? (input.tuck && Math.abs(finalLean) > .08),
      braking: brakingNow,
      parkLocked,
      kickstandDown: external?.kickstandDown ?? false,
      throttleBlockedByPark: external?.throttleBlockedByPark ?? false,
      parkWarnSeq: external?.parkWarnSeq ?? 0,
      headlight,
      taillight: external?.taillight ?? headlight !== 'off',
      brakeLight: external?.brakeLight ?? (brakingNow || parkLocked),
      turnSignal: external?.turnSignal ?? 'off',
      leftSignalLit: external?.leftSignalLit ?? false,
      rightSignalLit: external?.rightSignalLit ?? false,
      hazard: external?.hazard ?? false,
      blinkOn: external?.blinkOn ?? false,
      hornActive: external?.hornActive ?? false,
      hornSeq: external?.hornSeq ?? 0,
      cruiseControl: external?.cruiseControl ?? false,
      cruiseTargetKmh: external?.cruiseTargetKmh ?? 0,
      crashPhase,
      crashReason,
      crashSide,
      crashElapsed,
      recoverProgress: crashPhase === 'recovering' ? T.MathUtils.clamp(recoverElapsed / RECOVER_DURATION, 0, 1) : 0,
      modPreset,
    }
  }

  function getCrashVisualOffsets(): CrashSlideResult {
    if (crashPhase === 'none') {
      return {
        bikeOffset: new T.Vector3(),
        riderOffset: new T.Vector3(),
        bikeRoll: 0,
        bikeLift: 0,
        riderGroundBlend: 0,
      }
    }
    if (crashPhase === 'crashed') {
      const fallT = smoothstep(crashElapsed / .28)
      const bounce = crashElapsed > .22 && crashElapsed < .45
        ? Math.sin(((crashElapsed - .22) / .23) * Math.PI) * .08
        : 0
      const targetRoll = -crashSide * 1.38
      return {
        bikeOffset: new T.Vector3(bikeSlideX, 0, bikeSlideZ),
        riderOffset: new T.Vector3(riderEjectX, 0, riderEjectZ),
        bikeRoll: targetRoll * fallT + crashSide * bounce,
        bikeLift: .22 * fallT,
        riderGroundBlend: fallT,
      }
    }
    const r = smoothstep(recoverElapsed / RECOVER_DURATION)
    // First 40% rider gets up and steps to bike; 40%..100% pulls bike upright and mounts.
    const liftT = smoothstep((r - .35) / .55)
    const riderMoveT = smoothstep(r / .55)
    return {
      bikeOffset: new T.Vector3(bikeSlideX * (1 - liftT), 0, bikeSlideZ * (1 - liftT)),
      riderOffset: new T.Vector3(
        T.MathUtils.lerp(riderEjectX, bikeSlideX * (1 - liftT), riderMoveT),
        0,
        T.MathUtils.lerp(riderEjectZ, bikeSlideZ * (1 - liftT), riderMoveT),
      ),
      bikeRoll: -crashSide * 1.38 * (1 - liftT),
      bikeLift: .22 * (1 - liftT),
      riderGroundBlend: 1 - smoothstep(r / .65),
    }
  }

  return {
    get vehicleType() { return vehicleType },
    get gear() { return gear },
    get battery() { return battery },
    get modPreset() { return modPreset },
    get customMods() { return customMods },
    get crashPhase() { return crashPhase },
    get crashElapsed() { return crashElapsed },
    get longAccel() { return longAccel },
    reset: resetPoseOnly,
    resetForMount,
    setVehicleType,
    setBattery,
    triggerCrash,
    startRecover,
    cycleModPreset,
    setModPreset,
    step,
    getCrashVisualOffsets,
  }
}

const _seatPos = new T.Vector3()
const _gripL = new T.Vector3()

/**
 * Drives full articulated rider + e-bike rig synchronization:
 * - Seat world position locked to wheelie/lean pivot (never floats or clips saddle)
 * - Wheelie pull-back balance + elbow bend + head forward compensation
 * - Aggressive cornering inside lean + inside knee out + horizon-level head gaze
 * - Crash separation (flung supine/side impact brace) and recovery lift animation
 */
export function applyEbikeVisualAndRider(params: {
  figure: T.Group
  joints: RiderJoints
  rig: EbikeVisualRig
  basePos: T.Vector3
  heading: number
  groundPitch: number
  snapMountBlend: number
  mountStartPos: T.Vector3
  mountStartYaw: number
  mountStartRot: Map<RiderJointName, [number, number, number]>
  fx: ReturnType<typeof createEbikeFxController>
  state: EbikeTelemetrySnapshot
  dt: number
  night?: number
  supportY?: (x: number, z: number, refY: number) => number
}) {
  const {
    figure, joints, rig, basePos, heading, groundPitch,
    snapMountBlend, mountStartPos, mountStartYaw, mountStartRot,
    fx, state, dt, night = 0, supportY,
  } = params
  const cdt = Math.min(.12, Math.max(0, dt))
  const crash = fx.getCrashVisualOffsets()

  const bikeX = basePos.x + crash.bikeOffset.x
  const bikeZ = basePos.z + crash.bikeOffset.z
  // Upright, the caller has already rested both tyres on their own ground (two-wheel-ground.ts).
  const bikeY = supportY && state.crashPhase !== 'none' ? supportY(bikeX, bikeZ, basePos.y) : basePos.y

  rig.update({
    pos: _gripL.set(bikeX, bikeY, bikeZ),
    heading,
    groundPitch,
    longPitch: state.crashPhase === 'none' ? (state.longPitch ?? 0) : 0,
    lean: state.crashPhase === 'none' ? state.lean : 0,
    wheelie: state.crashPhase === 'none' ? state.wheelie : 0,
    steerInput: state.steerInput,
    speed: state.crashPhase === 'none' ? state.speed : 0,
    braking: state.braking,
    brakeLight: state.brakeLight,
    crashRoll: crash.bikeRoll,
    crashLift: crash.bikeLift,
    kickstandDown: state.crashPhase === 'none' ? !!state.kickstandDown : false,
    headlight: state.headlight ?? 'off',
    night,
    crashed: state.crashPhase !== 'none',
    batteryDepleted: state.batteryDepleted,
    hazard: !!state.hazard,
    leftSignalLit: !!state.leftSignalLit,
    rightSignalLit: !!state.rightSignalLit,
    dt: cdt,
  })

  rig.seatAnchor.getWorldPosition(_seatPos)
  const swing = snapMountBlend < 1 ? Math.sin(snapMountBlend * Math.PI) : 0
  const idleFoot = state.parkLocked && state.kickstandDown ? 1 : smoothstep((.38 - Math.abs(state.speed)) / .38)

  if (state.crashPhase === 'crashed') {
    const rx = basePos.x + crash.riderOffset.x
    const rz = basePos.z + crash.riderOffset.z
    const ry = supportY ? supportY(rx, rz, basePos.y) : basePos.y
    const b = crash.riderGroundBlend
    figure.position.set(
      T.MathUtils.lerp(_seatPos.x, rx, b),
      T.MathUtils.lerp(_seatPos.y, ry + .25 * b, b),
      T.MathUtils.lerp(_seatPos.z, rz, b),
    )
    const fallPitch = 1.36 * b
    const fallRoll = state.crashSide * .28 * b
    figure.rotation.set(fallPitch, heading + state.crashSide * .42 * b, fallRoll, 'YXZ')
    applyJointBlend(joints, {
      Hips: [0, 0, 0],
      Torso: [.18 * b, state.crashSide * .18 * b, 0],
      Head: [-.42 * b, -state.crashSide * .28 * b, 0],
      ArmL: [1.35 * b, .28 * b, -.42 * b],
      ArmR: [1.35 * b, -.28 * b, .42 * b],
      ForearmL: [1.15 * b, 0, 0],
      ForearmR: [1.15 * b, 0, 0],
      ThighL: [.65 * b, 0, -.18 * b],
      ThighR: [.85 * b, 0, .18 * b],
      ShinL: [-.95 * b, 0, 0],
      ShinR: [-1.15 * b, 0, 0],
    })
    return
  }

  if (state.crashPhase === 'recovering') {
    const r = state.recoverProgress
    const rx = basePos.x + crash.riderOffset.x
    const rz = basePos.z + crash.riderOffset.z
    const ry = supportY ? supportY(rx, rz, basePos.y) : basePos.y
    const mountT = smoothstep((r - .45) / .55)
    const standT = smoothstep(r / .45)
    const standPosY = ry + .04
    const curY = T.MathUtils.lerp(T.MathUtils.lerp(ry + .25, standPosY, standT), _seatPos.y, mountT) + Math.sin(mountT * Math.PI) * .12
    figure.position.set(
      T.MathUtils.lerp(rx, _seatPos.x, mountT),
      curY,
      T.MathUtils.lerp(rz, _seatPos.z, mountT),
    )
    const bodyPitch = T.MathUtils.lerp(1.38, -.32, standT) * (1 - mountT) + (groundPitch * .45) * mountT
    figure.rotation.set(bodyPitch, heading + state.crashSide * .35 * (1 - mountT), -state.crashSide * .2 * (1 - mountT), 'YXZ')
    const pullFactor = Math.sin(Math.min(1, r / .8) * Math.PI)
    applyJointBlend(joints, {
      Hips: [0, 0, 0],
      Torso: [T.MathUtils.lerp(-.28, -.1, mountT) - pullFactor * .22, 0, 0],
      Head: [.18 * (1 - mountT), 0, 0],
      ArmL: [T.MathUtils.lerp(1.05, .9, mountT), 0, 0],
      ArmR: [T.MathUtils.lerp(1.05, .9, mountT), 0, 0],
      ForearmL: [T.MathUtils.lerp(.75, .35, mountT), 0, 0],
      ForearmR: [T.MathUtils.lerp(.75, .35, mountT), 0, 0],
      ThighL: [T.MathUtils.lerp(.35, 1.25, mountT), 0, 0],
      ThighR: [T.MathUtils.lerp(.35, 1.25, mountT), 0, 0],
      ShinL: [T.MathUtils.lerp(-.45, -1.4, mountT), 0, 0],
      ShinR: [T.MathUtils.lerp(-.45, -1.4, mountT), 0, 0],
    })
    return
  }

  // Normal riding / wheelie / aggressive lean
  const wheelieFactor = T.MathUtils.clamp(state.wheelie / .62, 0, 1.25)
  const spdRatio = T.MathUtils.clamp(Math.abs(state.speed) / 14, 0, 1)
  const leanRatio = T.MathUtils.clamp(state.lean / .56, -1.2, 1.2)
  const accelShift = T.MathUtils.clamp(fx.longAccel * .018, -.12, .14)

  if (snapMountBlend < 1) {
    figure.position.set(
      T.MathUtils.lerp(mountStartPos.x, _seatPos.x, snapMountBlend),
      T.MathUtils.lerp(mountStartPos.y, _seatPos.y, snapMountBlend) + swing * .18,
      T.MathUtils.lerp(mountStartPos.z, _seatPos.z, snapMountBlend),
    )
    figure.rotation.set(0, mountStartYaw + shortestAngle(mountStartYaw, heading) * snapMountBlend, -swing * .10, 'YXZ')
  } else {
    figure.position.copy(_seatPos)
    // Bike rises by `state.wheelie`; rider rides on seat and stays upright relative to world via Torso counter-balance.
    figure.rotation.set(groundPitch * .45 + state.wheelie * .78, heading, state.lean * .92, 'YXZ')
  }

  // Inside knee flare on deep cornering lean (right lean < 0 flares right knee +Z; left lean > 0 flares left knee -Z).
  const kneeFlareL = leanRatio > .25 ? -(leanRatio - .25) * .38 * (1 - idleFoot) : 0
  const kneeFlareR = leanRatio < -.25 ? (-leanRatio - .25) * .38 * (1 - idleFoot) : 0

  const targets: Record<RiderJointName, [number, number, number]> = {
    Hips: [0, 0, 0],
    // Lean forward slightly against wheelie rise to hold balance, lean inward into turns, react to accel/braking.
    Torso: [
      -.09 - spdRatio * .08 - accelShift + wheelieFactor * .22 - (state.tucking ? .16 : 0),
      -state.steerInput * .08,
      leanRatio * .24,
    ],
    // Keep head level with horizon when cornering and looking into the turn / over handlebars when wheelieing.
    Head: [
      -.04 - wheelieFactor * .28 + (state.tucking ? .12 : 0),
      -state.steerInput * .24,
      -leanRatio * .52,
    ],
    ArmL: [.92 + state.steerInput * .15 + wheelieFactor * .18, -state.steerInput * .12, -.04],
    ArmR: [.92 - state.steerInput * .15 + wheelieFactor * .18, -state.steerInput * .12, .04],
    ForearmL: [.36 + wheelieFactor * .34, 0, 0],
    ForearmR: [.36 + wheelieFactor * .34, 0, 0],
    ThighL: [T.MathUtils.lerp(1.25 - wheelieFactor * .18, .56, idleFoot), 0, T.MathUtils.lerp(kneeFlareL, -.22, idleFoot)],
    ThighR: [T.MathUtils.lerp(1.25 - wheelieFactor * .18, .56, idleFoot), 0, kneeFlareR],
    ShinL: [T.MathUtils.lerp(-1.4 + wheelieFactor * .14, -.55, idleFoot), 0, 0],
    ShinR: [T.MathUtils.lerp(-1.4 + wheelieFactor * .14, -.55, idleFoot), 0, 0],
  }

  for (const name of RIDER_JOINT_NAMES) {
    const joint = joints[name]
    if (!joint) continue
    const [tx, ty, tz] = targets[name]
    if (snapMountBlend < 1) {
      const from = mountStartRot.get(name) ?? [0, 0, 0]
      joint.rotation.set(
        T.MathUtils.lerp(from[0], tx, snapMountBlend),
        T.MathUtils.lerp(from[1], ty, snapMountBlend),
        T.MathUtils.lerp(from[2], tz, snapMountBlend),
      )
    } else {
      joint.rotation.set(tx, ty, tz)
    }
  }
  if (swing > 1e-4) {
    if (joints.ThighR) {
      joints.ThighR.rotation.x += swing * .35
      joints.ThighR.rotation.z -= swing * .55
    }
    if (joints.ShinR) joints.ShinR.rotation.x -= swing * .30
    if (joints.Torso) joints.Torso.rotation.x -= swing * .14
  }
}

function applyJointBlend(joints: RiderJoints, targets: Record<RiderJointName, [number, number, number]>) {
  for (const name of RIDER_JOINT_NAMES) {
    const joint = joints[name]
    if (!joint) continue
    const [tx, ty, tz] = targets[name]
    joint.rotation.set(tx, ty, tz)
  }
}
