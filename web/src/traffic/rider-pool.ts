import * as THREE from 'three'
import {clone} from 'three/addons/utils/SkeletonUtils.js'
import {browNames, eyeNames, faceNames, hairStyles, looks, type Avatar} from '../../../lib/avatar'
import {starterOutfit} from '../game/catalog'
import {touchUi} from '../ui/input-mode'
import {mainDetail} from '../look/mirror-layer'
import {avatar as figureConfig} from '../look/avatar'
import {ensureAvatarRig, type AvatarRig} from '../walk/avatar-rig'
import type {PoseTrack} from './render-pose'
import {RIDER_PIVOT, type Knock} from './knock'
import {characterModel, styleCharacter} from '../walk/character'
import {createEbikeGripPose} from '../walk/ebike-grip'
import {steeringZ} from '../walk/ebike-mounts'
import {
  attachReceiptToViolator,
  getViolatorHeldReceipt,
  isViolatorHoldingReceipt,
} from '../traffic-duty/handover/receipt-model.ts'
import type {ActiveTrafficViolation, TrafficViolation, TwoWheelActorLike, TwoWheelSubtype} from './models'
import {resolveTwoWheelSpec} from './models'
import type {Actor} from './sim.ts'

/**
 * Near-camera articulated two-wheel rider pool (`web/src/traffic/rider-pool.ts`).
 *
 * Reuses `figure_m.glb` / `figure_f.glb` + `outfits.ts` (helmet vs exposed hair)
 * for up to 8 riders on desktop / 4 on mobile within 60 m, leaving far or
 * capped actors to the BatchedMesh rounded low-poly stand-ins.
 */

type RiderTemplate = {
  scene: THREE.Group
  hasHelmet: boolean
  isKidSuitable: boolean
}

type RiderSlotSpec = {
  templateIdx: number
  scale: number
  x: number
  y: number
  z: number
  ry: number
  pose: 'ebike_driver' | 'ebike_child_front' | 'ebike_child_mid' | 'ebike_passenger' | 'bicycle_driver' | 'bicycle_crossbar'
}

type RiderUnit = {
  slot: THREE.Group
  root: THREE.Group
  rig: AvatarRig
  pose: RiderSlotSpec['pose']
  baseY: number
  scale: number
  seated?: Record<string, {x: number; y: number; z: number} | undefined>
  homeX?: number
  homeZ?: number
}

type RiderView = {
  root: THREE.Group
  frame: THREE.Group
  signature: string
  units: RiderUnit[]
  placed: boolean
  pedalPhase: number
  handMountR: THREE.Object3D
  handMountL: THREE.Object3D
  blinkerGroup: THREE.Group
  blinkerCoreMat: THREE.MeshBasicMaterial
  blinkerHaloMat: THREE.MeshBasicMaterial
  blinkerClock: number
  lastGx: number
  lastGz: number
  lastGy: number
  drawnY: number
  groundAcc: number
  /** Thrown by the player's car: rebuilt from the template once it rides again. */
  thrown?: boolean
  /** Feet down while it stands; left again only at a clear riding speed. */
  standing: boolean
  stillFor: number
  lookSide: number
}

const RIDER_LOOKS: readonly (typeof looks)[number][] = [
  'basic', 'hoodie', 'shell', 'denim', 'plaid', 'knit', 'track', 'outdoor', 'sport',
]
const KID_LOOKS: readonly (typeof looks)[number][] = ['campus', 'track', 'sport', 'hoodie']
const LIMBS = ['ArmL', 'ArmR', 'ForearmL', 'ForearmR', 'ThighL', 'ThighR', 'ShinL', 'ShinR', 'Torso', 'Head'] as const
const MAX_RIDER_DIST = 60
/** Rider poses (IDOK-676): below STAND_SPEED for STAND_DELAY it stands, above RIDE_SPEED it rides. */
const STAND_SPEED = 0.15
const RIDE_SPEED = 0.6
const STAND_DELAY = 0.35
/** A shown rider counts as this much nearer, so that two at the edge of the budget do not swap every tick. */
const KEEP_BONUS_M = 4

export const DESKTOP_RIDER_LIMIT = 8
export const MOBILE_RIDER_LIMIT = 4
export const DESKTOP_MAX_SKELETONS = 16
export const MOBILE_MAX_SKELETONS = 8

export function resolveRiderDriverHasHelmet(actor: TwoWheelActorLike): boolean {
  return !resolveTwoWheelSpec(actor).noHelmet
}

export function riderSkeletonCost(
  violationOrList: TrafficViolation | readonly ActiveTrafficViolation[],
  fourOnOverload = false,
): number {
  if (Array.isArray(violationOrList)) {
    if (violationOrList.includes('ebike_overload')) return fourOnOverload ? 4 : 3
    if (violationOrList.includes('bike_double')) return 2
    return 1
  }
  if (violationOrList === 'ebike_overload') return fourOnOverload ? 4 : 3
  if (violationOrList === 'bike_double') return 2
  return 1
}

export interface RiderBudgetOptions<T extends TwoWheelActorLike = TwoWheelActorLike> {
  readonly isVisible?: (actor: T) => boolean
  readonly active?: { readonly has: (actor: T) => boolean }
  readonly nearOmniRadius?: number
  readonly hysteresisM?: number
  /** Tighter max distance (m) for non-duty visible riders; duty violators always keep full 60 m range. */
  readonly visibleRange?: number
}

/**
 * Pure skeleton-budget selector enforcing vehicle limit (8 desktop / 4 mobile)
 * and total rigged skeleton cap (<= 16 desktop / <= 8 mobile).
 */
export function selectWithinSkeletonBudget<T extends TwoWheelActorLike>(
  actors: readonly T[],
  cameraPos: {x: number; z: number},
  mobile: boolean,
  isFourOnOverload: (actor: T) => boolean = () => false,
  optionsOrIsShown?: RiderBudgetOptions<T> | ((actor: T) => boolean),
): {selected: T[]; usedSkeletons: number; limit: number; maxSkeletons: number} {
  const limit = mobile ? MOBILE_RIDER_LIMIT : DESKTOP_RIDER_LIMIT
  const maxSkeletons = mobile ? MOBILE_MAX_SKELETONS : DESKTOP_MAX_SKELETONS
  const cx = cameraPos.x, cz = cameraPos.z
  const options = typeof optionsOrIsShown === 'function' ? undefined : optionsOrIsShown
  const isShown: (actor: T) => boolean =
    typeof optionsOrIsShown === 'function'
      ? optionsOrIsShown
      : options?.active
        ? a => options.active!.has(a)
        : () => false
  const isVisible = options?.isVisible
  const omniR = options?.nearOmniRadius ?? 16
  const hyst = options?.hysteresisM ?? 6
  const visRange = options?.visibleRange ?? MAX_RIDER_DIST
  const isPriority = (a: T): boolean =>
    a.dutyState === 'pulled_over' ||
    a.dutyState === 'pulling_over' ||
    a.dutyState === 'halted' ||
    Boolean(a.haltedByDuty) ||
    Boolean(a.ticketReceived) ||
    Boolean(a.holdingReceipt) ||
    Boolean(a.knock)

  const candidates: {actor: T; tier: number; score: number}[] = []
  for (const a of actors) {
    if (a.kind !== 'scooter' || a.down) continue
    const distSq = (a.x - cx) ** 2 + (a.z - cz) ** 2
    const shown = isShown(a)
    const maxRange = shown ? MAX_RIDER_DIST + KEEP_BONUS_M : MAX_RIDER_DIST
    if (distSq >= maxRange * maxRange) continue
    const priority = isPriority(a)
    if (!isVisible) {
      candidates.push({actor: a, tier: priority ? 0 : 1, score: Math.sqrt(distSq) - (shown ? KEEP_BONUS_M : 0)})
      continue
    }
    if (priority) {
      candidates.push({actor: a, tier: 0, score: Math.sqrt(distSq) - (shown ? KEEP_BONUS_M : 0)})
      continue
    }
    const vis = isVisible(a)
    if (vis) {
      const maxVis = Math.min(maxRange, visRange + (shown ? hyst : 0))
      if (distSq < maxVis * maxVis) {
        candidates.push({actor: a, tier: 1, score: Math.sqrt(distSq) - (shown ? hyst : 0)})
      }
    } else {
      const maxOmni = omniR + (shown ? hyst * 0.5 : 0)
      if (distSq < maxOmni * maxOmni) {
        candidates.push({actor: a, tier: 2, score: Math.sqrt(distSq) - (shown ? hyst * 0.5 : 0)})
      }
    }
  }
  candidates.sort((a, b) => a.tier - b.tier || a.score - b.score)
  const selected: T[] = []
  let usedSkeletons = 0
  for (const {actor: a} of candidates) {
    if (selected.length >= limit) break
    const spec = resolveTwoWheelSpec(a)
    const cost = riderSkeletonCost(spec.violations.length ? spec.violations : spec.violation, isFourOnOverload(a))
    if (usedSkeletons + cost > maxSkeletons) continue
    selected.push(a)
    usedSkeletons += cost
  }
  return {selected, usedSkeletons, limit, maxSkeletons}
}

const _qTmp = new THREE.Quaternion()
const _qOrient = new THREE.Quaternion()
const _qFingerStep = new THREE.Quaternion()
const _qParentFinger = new THREE.Quaternion()
const _qTargetRot = new THREE.Quaternion()
const _vDir = new THREE.Vector3()
const _vGoal = new THREE.Vector3()
const _vUp = new THREE.Vector3(0, 1, 0)
const _vShoulder = new THREE.Vector3()
const _vElbow = new THREE.Vector3()
const _vPalm = new THREE.Vector3()
const _vTarget = new THREE.Vector3()
const _vAxis = new THREE.Vector3()
const _vBend = new THREE.Vector3()
const _vElbowTgt = new THREE.Vector3()
const _vFrom = new THREE.Vector3()
const _vTo = new THREE.Vector3()
const _vCollar = new THREE.Vector3()
const _vReach = new THREE.Vector3()
const _qParentInv = new THREE.Quaternion()
const _qWrist = new THREE.Quaternion()
const _qDelta = new THREE.Quaternion()
const _overhandL = new THREE.Quaternion().setFromRotationMatrix(
  new THREE.Matrix4().makeBasis(new THREE.Vector3(0, -1, 0), new THREE.Vector3(0, 0, -1), new THREE.Vector3(1, 0, 0)),
)
const _overhandR = new THREE.Quaternion().setFromRotationMatrix(
  new THREE.Matrix4().makeBasis(new THREE.Vector3(0, 1, 0), new THREE.Vector3(0, 0, -1), new THREE.Vector3(-1, 0, 0)),
)

function aimBoneWorld(bone: THREE.Object3D, origin: THREE.Vector3, end: THREE.Vector3, goal: THREE.Vector3): void {
  if (!bone.parent) return
  _qParentInv.copy(bone.parent.getWorldQuaternion(_qDelta)).invert()
  _vFrom.subVectors(end, origin).applyQuaternion(_qParentInv).normalize()
  _vTo.subVectors(goal, origin).applyQuaternion(_qParentInv).normalize()
  bone.quaternion.premultiply(_qDelta.setFromUnitVectors(_vFrom, _vTo))
}

const FINGER_DIGITS = ['index', 'middle', 'ring', 'pinky', 'thumb'] as const
const FINGER_DIRS_STD: readonly (readonly [number, number, number])[] = [
  [0.88, 0.48, 0],
  [0.57, -0.82, 0],
  [-0.30, -0.95, 0],
]
const FINGER_DIRS_THUMB: readonly (readonly [number, number, number])[] = [
  [0.84, 0.31, 0.44],
  [0.16, 0.68, -0.72],
  [-0.40, 0.32, -0.86],
]

function curlHandFingers(figure: THREE.Object3D, side: 'l' | 'r', strength = 1.0): void {
  const sign = side === 'r' ? 1 : -1
  for (const digit of FINGER_DIGITS) {
    const directions = digit === 'thumb' ? FINGER_DIRS_THUMB : FINGER_DIRS_STD
    _qParentFinger.identity()
    for (let index = 0; index < directions.length; index++) {
      const joint = figure.getObjectByName(`${digit}_0${index + 1}_${side}`)
      if (!joint) break
      const [down, forward, inward] = directions[index]
      _qOrient.copy(_qParentFinger).multiply(joint.quaternion)
      _vDir.copy(_vUp).applyQuaternion(_qOrient)
      _vGoal.set(-sign * down, forward, inward).normalize()
      _qOrient.premultiply(_qFingerStep.setFromUnitVectors(_vDir, _vGoal))
      _qTargetRot.copy(_qParentFinger).invert().multiply(_qOrient)
      joint.quaternion.slerp(_qTargetRot, strength)
      _qParentFinger.copy(_qOrient)
    }
  }
}

function snapBicycleGrip(figure: THREE.Object3D, frame: THREE.Object3D): void {
  frame.updateMatrixWorld(true)
  for (let i = 0; i < 2; i++) {
    const side = i === 0 ? 'l' : 'r'
    const sign = i === 0 ? -1 : 1
    const overhand = i === 0 ? _overhandL : _overhandR
    const upper = figure.getObjectByName(`upperarm_${side}`)
    const lower = figure.getObjectByName(`lowerarm_${side}`)
    const hand = figure.getObjectByName(`hand_${side}`)
    if (!upper || !lower || !hand) continue
    upper.getWorldPosition(_vShoulder)
    lower.getWorldPosition(_vElbow)
    hand.getWorldPosition(_vPalm)
    // Exact bicycle grip position in frame (-Z forward) coordinates (matches vehicle-model.ts L104-105)
    frame.localToWorld(_vTarget.set(sign * 0.245, 0.992, -0.37))
    const upperLength = _vShoulder.distanceTo(_vElbow)
    const lowerLength = _vElbow.distanceTo(_vPalm)
    const shortfall = _vShoulder.distanceTo(_vTarget) - upperLength - lowerLength
    const clavicle = upper.parent
    if (shortfall > 0 && clavicle) {
      clavicle.getWorldPosition(_vCollar)
      _vReach.subVectors(_vTarget, _vShoulder).setLength(Math.min(0.14, shortfall * 1.35)).add(_vShoulder)
      aimBoneWorld(clavicle, _vCollar, _vShoulder, _vReach)
      upper.getWorldPosition(_vShoulder)
      lower.getWorldPosition(_vElbow)
    }
    _vAxis.subVectors(_vTarget, _vShoulder)
    const distance = Math.max(
      Math.abs(upperLength - lowerLength) + 1e-6,
      Math.min(_vAxis.length(), upperLength + lowerLength - 1e-6),
    )
    _vAxis.normalize()
    const along = (distance * distance + upperLength * upperLength - lowerLength * lowerLength) / (2 * distance)
    _vBend.subVectors(_vElbow, _vShoulder).addScaledVector(_vAxis, -_vBend.dot(_vAxis)).normalize()
    _vElbowTgt
      .copy(_vShoulder)
      .addScaledVector(_vAxis, along)
      .addScaledVector(_vBend, Math.sqrt(Math.max(0, upperLength * upperLength - along * along)))
    aimBoneWorld(upper, _vShoulder, _vElbow, _vElbowTgt)
    lower.getWorldPosition(_vElbow)
    hand.getWorldPosition(_vPalm)
    aimBoneWorld(lower, _vElbow, _vPalm, _vTarget)
    lower.getWorldQuaternion(_qWrist).invert().multiply(frame.getWorldQuaternion(_qTmp)).multiply(overhand)
    hand.quaternion.copy(_qWrist)
    curlHandFingers(figure, side, 1.0)
  }
}

function solvePedalIK(phase: number, riderScale = 0.9168): [number, number] {
  // Exact ankle IK matching static BatchedMesh bicycle crank pads (Left TOP y=0.452, Right BOT y=0.152, z=0.05)
  const ratio = riderScale / 0.9168
  const hipY = 0.823 * ratio + 0.046
  const L1 = 0.359 * ratio
  const L2 = 0.382 * ratio
  const dy = (0.440 + 0.138 * Math.cos(phase)) * ratio - hipY
  const dz = (0.095 - 0.010 * Math.cos(phase) - 0.045 * Math.sin(phase)) - 0.23
  const d = THREE.MathUtils.clamp(Math.hypot(dy, dz), 0.22, (L1 + L2) * 0.96)
  const alpha = Math.atan2(-dz, -dy)
  const cosKnee = THREE.MathUtils.clamp((L1 * L1 + L2 * L2 - d * d) / (2 * L1 * L2), -1, 1)
  const beta = Math.acos(THREE.MathUtils.clamp((L1 * L1 + d * d - L2 * L2) / (2 * L1 * d), -1, 1))
  return [alpha + beta, -(Math.PI - Math.acos(cosKnee))]
}

function setPose(
  rig: AvatarRig,
  pose: RiderSlotSpec['pose'],
  pedalPhase = 0,
  moving = true,
  riderScale = 1,
  frame?: THREE.Group,
  figure?: THREE.Group,
  wideLegs = false,
): void {
  const j = rig.joints
  const flare = wideLegs ? 0.24 : 0.02
  rig.batch?.(true)
  if (pose === 'ebike_driver') {
    j.Hips?.rotation.set(0, 0, 0)
    j.Torso?.rotation.set(-0.09, 0, 0)
    j.Head?.rotation.set(-0.02, 0, 0)
    j.ArmL?.rotation.set(0.92, 0, -0.05)
    j.ArmR?.rotation.set(0.92, 0, 0.05)
    j.ForearmL?.rotation.set(0.36, 0, 0)
    j.ForearmR?.rotation.set(0.36, 0, 0)
    j.ThighL?.rotation.set(1.22, 0, -flare)
    j.ThighR?.rotation.set(1.22, 0, flare)
    j.ShinL?.rotation.set(-1.42, 0, 0)
    j.ShinR?.rotation.set(-1.42, 0, 0)
  } else if (pose === 'ebike_child_front') {
    // Tall standing floorboard posture so chin/face sit completely clear above 1.13m handlebar stem
    j.Hips?.rotation.set(0, 0, 0)
    j.Torso?.rotation.set(-0.04, 0, 0)
    j.Head?.rotation.set(-0.06, 0.16, 0)
    j.ArmL?.rotation.set(0.46, -0.22, 0.08)
    j.ArmR?.rotation.set(0.46, 0.22, -0.08)
    j.ForearmL?.rotation.set(0.56, 0, 0)
    j.ForearmR?.rotation.set(0.56, 0, 0)
    j.ThighL?.rotation.set(0.08, 0, -0.05)
    j.ThighR?.rotation.set(0.08, 0, 0.05)
    j.ShinL?.rotation.set(-0.08, 0, 0)
    j.ShinR?.rotation.set(-0.08, 0, 0)
  } else if (pose === 'ebike_child_mid') {
    // Seated in middle saddle slot leaning torso cleanly past driver's +X shoulder (zero waist clip, all 4 heads visible)
    j.Hips?.rotation.set(0, 0, 0)
    j.Torso?.rotation.set(0.02, -0.08, -0.34)
    j.Head?.rotation.set(0.02, 0.14, 0.10)
    j.ArmL?.rotation.set(0.36, -0.06, -0.14)
    j.ArmR?.rotation.set(0.36, 0.06, 0.14)
    j.ForearmL?.rotation.set(0.48, 0, 0)
    j.ForearmR?.rotation.set(0.48, 0, 0)
    j.ThighL?.rotation.set(1.12, 0, -0.03)
    j.ThighR?.rotation.set(1.12, 0, 0.03)
    j.ShinL?.rotation.set(-1.34, 0, 0)
    j.ShinR?.rotation.set(-1.34, 0, 0)
  } else if (pose === 'ebike_passenger') {
    // Sits cleanly upright on rear rack hugging waist, legs tucked against body
    j.Hips?.rotation.set(0, 0, 0)
    j.Torso?.rotation.set(0.04, 0, -0.10)
    j.Head?.rotation.set(0.02, -0.12, 0.04)
    j.ArmL?.rotation.set(0.38, -0.12, -0.10)
    j.ArmR?.rotation.set(0.38, 0.12, 0.10)
    j.ForearmL?.rotation.set(0.55, 0, 0)
    j.ForearmR?.rotation.set(0.55, 0, 0)
    j.ThighL?.rotation.set(1.12, 0, -0.18)
    j.ThighR?.rotation.set(1.12, 0, 0.18)
    j.ShinL?.rotation.set(-1.26, 0, 0)
    j.ShinR?.rotation.set(-1.26, 0, 0)
  } else if (pose === 'bicycle_driver') {
    // Lock feet strictly onto static BatchedMesh crank phase 0 (Left TOP 12:00, Right BOT 6:00) so shoes never float off pedals
    const [tl, sl] = solvePedalIK(0, riderScale)
    const [tr, sr] = solvePedalIK(Math.PI, riderScale)
    j.Hips?.rotation.set(0, 0, 0)
    j.Torso?.rotation.set(-0.24, 0, 0)
    j.Head?.rotation.set(0.10, 0, 0)
    j.ArmL?.rotation.set(0.84, 0, -0.04)
    j.ArmR?.rotation.set(0.84, 0, 0.04)
    j.ForearmL?.rotation.set(0.42, 0, 0)
    j.ForearmR?.rotation.set(0.42, 0, 0)
    j.ThighL?.rotation.set(tl, 0, -0.05)
    j.ThighR?.rotation.set(tr, 0, 0.05)
    j.ShinL?.rotation.set(sl, 0, 0)
    j.ShinR?.rotation.set(sr, 0, 0)
  } else if (pose === 'bicycle_crossbar') {
    // Rear rack passenger holding driver's waist, legs straddling rear wheel cleanly
    j.Hips?.rotation.set(0, 0, 0)
    j.Torso?.rotation.set(-0.08, 0, 0)
    j.Head?.rotation.set(0.02, 0.16, 0)
    j.ArmL?.rotation.set(0.48, -0.20, 0.06)
    j.ArmR?.rotation.set(0.48, 0.20, -0.06)
    j.ForearmL?.rotation.set(0.68, 0, 0)
    j.ForearmR?.rotation.set(0.68, 0, 0)
    j.ThighL?.rotation.set(1.06, 0, -0.22)
    j.ThighR?.rotation.set(1.06, 0, 0.22)
    j.ShinL?.rotation.set(-1.18, 0, 0)
    j.ShinR?.rotation.set(-1.18, 0, 0)
  }
  if (rig.batch) rig.batch(false)
  else rig.syncPose()

  if (figure) {
    if (pose === 'ebike_driver' && frame) {
      let steering = frame.getObjectByName('__rider-ebike-steering')
      if (!steering) {
        steering = new THREE.Object3D()
        steering.name = '__rider-ebike-steering'
        steering.position.set(0, 0, steeringZ)
        frame.add(steering)
      }
      frame.updateMatrixWorld(true)
      createEbikeGripPose(figure)(steering, 1.0)
    } else if (pose === 'bicycle_driver' && frame) {
      snapBicycleGrip(figure, frame)
    } else {
      curlHandFingers(figure, 'l', 0.85)
      curlHandFingers(figure, 'r', 0.85)
    }
  }
}

/** Limbs of a thrown rider: from the seat towards a loose sprawl, `limp` 0..1 of the way from `seated`. */
function sprawl(view: RiderView, knock: Knock): void {
  for (const [index, unit] of view.units.entries()) {
    const seated = (unit.seated ??= Object.fromEntries(
      LIMBS.map(name => {
        const turn = unit.rig.joints[name]?.rotation
        return [name, turn && {x: turn.x, y: turn.y, z: turn.z}]
      }),
    ))
    const sway = Math.sin(knock.time * 9 + index) * 0.35 * (knock.phase === 'air' ? 1 : 0)
    const left = {ArmL: [2.5 + sway, 0, 0.5], ArmR: [-0.1 - sway, 0, -0.7], ForearmL: [0.5, 0, 0], ForearmR: [0.25, 0, 0],
      ThighL: [0.02 + sway, 0, -0.2], ThighR: [0.12 - sway, 0, 0.28], ShinL: [-0.2, 0, 0], ShinR: [-0.75, 0, 0], Torso: [-0.05, 0, 0], Head: [0.1, 0.35, 0]} as Record<string, number[]>
    unit.rig.batch?.(true)
    for (const name of LIMBS) {
      const joint = unit.rig.joints[name], from = seated[name], to = left[name]
      if (joint && from) joint.rotation.set(
        THREE.MathUtils.lerp(from.x, to[0], knock.limp),
        THREE.MathUtils.lerp(from.y, to[1], knock.limp),
        THREE.MathUtils.lerp(from.z, to[2], knock.limp),
      )
    }
    if (unit.rig.batch) unit.rig.batch(false)
    else unit.rig.syncPose()
    // Passengers do not land inside one another.
    const spread = index * knock.limp
    unit.slot.position.x = (unit.homeX ??= unit.slot.position.x) + (index % 2 ? 0.55 : -0.55) * spread
    unit.slot.position.z = (unit.homeZ ??= unit.slot.position.z) + 0.3 * spread
  }
}

export function riderPool(
  scene: THREE.Scene,
  camera: THREE.Camera,
  groundAt?: (x: number, z: number, y: number, car: boolean) => number | undefined,
  appearanceRandom = Math.random,
) {
  const mobile = touchUi()
  const LIMIT = mobile ? MOBILE_RIDER_LIMIT : DESKTOP_RIDER_LIMIT
  const MAX_SKELETONS = mobile ? MOBILE_MAX_SKELETONS : DESKTOP_MAX_SKELETONS
  const POOL = 12
  const templates: (Promise<RiderTemplate> | undefined)[] = new Array(POOL)
  const ready: (RiderTemplate | undefined)[] = new Array(POOL)
  const assigned = new WeakMap<object, {driverIdx: number; fourOnOverload: boolean; crossbarSide: -1 | 1}>()
  const active = new Map<TwoWheelActorLike, RiderView>()
  const frustum = new THREE.Frustum()
  const proj = new THREE.Matrix4()
  const bound = new THREE.Sphere()
  const hasValidProjection = () => camera.projectionMatrix.elements[0] !== 0
  const MAX_CLONES_PER_SELECT = 3

  const getActorMeta = (actor: TwoWheelActorLike) => {
    let meta = assigned.get(actor)
    if (!meta) {
      meta = {
        driverIdx: Math.floor(appearanceRandom() * POOL),
        fourOnOverload: appearanceRandom() < 0.5,
        crossbarSide: appearanceRandom() < 0.5 ? -1 : 1,
      }
      assigned.set(actor, meta)
    }
    return meta
  }

  let seed = 0x51a7
  const random = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0
    return seed / 2 ** 32
  }
  const pick = <T>(arr: readonly T[]) => arr[Math.floor(random() * arr.length)]

  // Slots 0..7 prewarmed immediately: even indices wear helmets, odd indices expose full hairstyles; 2/5/7 are kid-suitable.
  function makeLook(index: number): {avatar: Avatar; helmet: boolean; kid: boolean} {
    const helmet = index % 2 === 0
    const kid = index % 3 === 2 || index === 7
    const body: 'm' | 'f' = random() < 0.5 ? 'm' : 'f'
    const look = kid ? pick(KID_LOOKS) : pick(RIDER_LOOKS)
    const styles = hairStyles[body]
    const hair = styles[Math.floor(random() * styles.length)] as Avatar['hair']
    return {
      helmet,
      kid,
      avatar: {
        v: 1,
        body,
        skin: [0, 1, 1, 2, 2, 3, 4][Math.floor(random() * 7)],
        face: Math.floor(random() * faceNames.length),
        brows: Math.floor(random() * browNames.length),
        eyes: Math.floor(random() * eyeNames.length),
        hair,
        hairColor: [0, 0, 0, 1, 1, 2, 3][Math.floor(random() * 7)],
        look,
        createdAt: 1,
      },
    }
  }

  function template(index: number): RiderTemplate | undefined {
    if (!templates[index]) {
      const spec = makeLook(index)
      templates[index] = characterModel(spec.avatar)
        .then(model => {
          const rig = ensureAvatarRig(model.scene)
          const controller = styleCharacter(model.scene, rig, spec.avatar)
          const equipped = starterOutfit(spec.avatar.look)
          controller.applyEquipped(
            {...equipped, hat: spec.helmet ? 'hat_rider_helmet' : 'hat_none'},
            {ridingEbike: spec.helmet, autoHelmetOnRide: spec.helmet},
          )
          model.scene.userData = {}
          const entry: RiderTemplate = {
            scene: model.scene,
            hasHelmet: spec.helmet,
            isKidSuitable: spec.kid,
          }
          ready[index] = entry
          return entry
        })
      templates[index]!.catch(err => {
        templates[index] = undefined
        console.warn('Traffic rider template unavailable', err)
      })
    }
    return ready[index]
  }

  // Prewarm first 8 templates at boot (even=helmet, odd=no-helmet, 2/5/7=kid-friendly)
  for (let i = 0; i < Math.min(8, POOL); i++) void template(i)

  function pickTemplateIndex(wantHelmet: boolean, wantKid = false, exclude?: Set<number>): number | undefined {
    const matches: number[] = []
    for (let i = 0; i < POOL; i++) {
      if (exclude?.has(i)) continue
      const t = ready[i]
      if (!t) continue
      if (t.hasHelmet === wantHelmet && (!wantKid || t.isKidSuitable)) matches.push(i)
    }
    if (matches.length) return matches[Math.floor(appearanceRandom() * matches.length)]
    for (let i = 0; i < POOL; i++) {
      if (exclude?.has(i)) continue
      const t = ready[i]
      if (t && t.hasHelmet === wantHelmet) return i
    }
    for (let i = 0; i < POOL; i++) {
      const t = ready[i]
      if (t && t.hasHelmet === wantHelmet) return i
    }
    return undefined
  }

  function planSpecs(
    actor: TwoWheelActorLike,
    subtype: TwoWheelSubtype,
    violation: TrafficViolation,
  ): RiderSlotSpec[] | undefined {
    const meta = getActorMeta(actor)
    const spec = resolveTwoWheelSpec(actor)
    const wantHelmet = !spec.noHelmet

    if (subtype === 'bicycle') {
      const used = new Set<number>()
      const driverTpl = pickTemplateIndex(wantHelmet, false, used)
      if (driverTpl === undefined) return undefined
      used.add(driverTpl)
      if (spec.hasBikeDouble || violation === 'bike_double') {
        const passTpl = pickTemplateIndex(false, false, used)
        if (passTpl === undefined) return undefined
        return [
          {templateIdx: driverTpl, scale: figureConfig.scale * 0.96, x: 0, y: 0.046, z: 0.23, ry: 0, pose: 'bicycle_driver'},
          {
            templateIdx: passTpl,
            scale: figureConfig.scale * 0.88,
            x: 0,
            y: -0.04,
            z: 0.50,
            ry: 0,
            pose: 'bicycle_crossbar',
          },
        ]
      }
      return [{templateIdx: driverTpl, scale: figureConfig.scale * 0.96, x: 0, y: 0.046, z: 0.23, ry: 0, pose: 'bicycle_driver'}]
    }

    // E-bike variants (distinct template index per rider so outfits/hairstyles never clone-twin)
    if (spec.hasOverload || violation === 'ebike_overload') {
      const used = new Set<number>()
      const frontChildTpl = pickTemplateIndex(false, true, used)
      if (frontChildTpl === undefined) return undefined
      used.add(frontChildTpl)
      const driverTpl = pickTemplateIndex(wantHelmet, false, used)
      if (driverTpl === undefined) return undefined
      used.add(driverTpl)
      const rearTpl = pickTemplateIndex(false, false, used)
      if (rearTpl === undefined) return undefined
      used.add(rearTpl)
      if (meta.fourOnOverload) {
        const midChildTpl = pickTemplateIndex(false, true, used)
        if (midChildTpl === undefined) return undefined
        return [
          {templateIdx: frontChildTpl, scale: 0.68, x: 0, y: 0.265, z: -0.20, ry: 0, pose: 'ebike_child_front'},
          {templateIdx: driverTpl, scale: figureConfig.scale * 0.96, x: 0, y: 0.02, z: 0.10, ry: 0, pose: 'ebike_driver'},
          {templateIdx: midChildTpl, scale: 0.72, x: 0.05, y: 0.34, z: 0.37, ry: 0, pose: 'ebike_child_mid'},
          {templateIdx: rearTpl, scale: figureConfig.scale * 0.90, x: 0.05, y: 0.08, z: 0.63, ry: 0, pose: 'ebike_passenger'},
        ]
      }
      return [
        {templateIdx: frontChildTpl, scale: 0.68, x: 0, y: 0.265, z: -0.18, ry: 0, pose: 'ebike_child_front'},
        {templateIdx: driverTpl, scale: figureConfig.scale * 0.97, x: 0, y: 0.02, z: 0.16, ry: 0, pose: 'ebike_driver'},
        {templateIdx: rearTpl, scale: figureConfig.scale * 0.90, x: 0, y: 0.02, z: 0.54, ry: 0, pose: 'ebike_passenger'},
      ]
    }

    const preferred = ready[meta.driverIdx]
    const driverTpl = preferred && preferred.hasHelmet === wantHelmet ? meta.driverIdx : pickTemplateIndex(wantHelmet)
    if (driverTpl === undefined) return undefined
    return [{templateIdx: driverTpl, scale: figureConfig.scale * 0.96, x: 0, y: 0.0, z: 0.23, ry: 0, pose: 'ebike_driver'}]
  }

  function release(actor: TwoWheelActorLike, view: RiderView): void {
    active.delete(actor)
    view.root.removeFromParent()
    view.blinkerGroup.traverse(node => {
      if (node instanceof THREE.Mesh) node.geometry.dispose()
    })
    view.blinkerCoreMat.dispose()
    view.blinkerHaloMat.dispose()
    view.root.traverse(node => {
      if (node instanceof THREE.SkinnedMesh) node.skeleton.dispose()
    })
  }

  function ensureHandMount(driverUnit: RiderUnit | undefined, fallbackFrame: THREE.Group, side: 'right' | 'left'): THREE.Object3D {
    const suffix = side === 'right' ? 'r' : 'l'
    const mountName = `attach_hand_${suffix}`
    const boneParent: THREE.Object3D =
      driverUnit?.root.getObjectByName(`hand_${suffix}`) ??
      driverUnit?.root.getObjectByName(`lowerarm_${suffix}`) ??
      driverUnit?.slot ??
      fallbackFrame
    const existing = boneParent.getObjectByName(mountName)
    if (existing) return existing
    const mount = new THREE.Group()
    mount.name = mountName
    mount.userData.boneName = `hand_${suffix}`
    mount.userData.side = side
    if (boneParent === fallbackFrame) {
      mount.position.set(side === 'right' ? 0.28 : -0.28, 1.05, -0.25)
    }
    boneParent.add(mount)
    return mount
  }

  function build(actor: TwoWheelActorLike, subtype: TwoWheelSubtype, violation: TrafficViolation): RiderView | undefined {
    // Ensure remaining templates lazily warm up when needed
    for (let i = 0; i < POOL; i++) if (!templates[i]) { void template(i); break }
    const specs = planSpecs(actor, subtype, violation)
    if (!specs) return undefined

    const root = new THREE.Group()
    root.name = 'G2 traffic rider'
    // Vehicle models in walk/ (-Z forward) face opposite of traffic/sim (+Z forward)
    const frame = new THREE.Group()
    frame.rotation.y = Math.PI
    root.add(frame)

    const initialPedal = 0
    const units: RiderUnit[] = []
    for (const s of specs) {
      const tpl = ready[s.templateIdx]
      if (!tpl) continue
      const slot = new THREE.Group()
      slot.position.set(s.x, s.y, s.z)
      slot.rotation.set(0, s.ry, 0)
      slot.scale.setScalar(s.scale)
      frame.add(slot)

      const inst = clone(tpl.scene) as THREE.Group
      // IMPORTANT: Call ensureAvatarRig BEFORE adding/moving slot transforms (ensureAvatarRig resets root transforms!)
      const rig = ensureAvatarRig(inst)
      slot.add(inst)
      const spec = resolveTwoWheelSpec(actor)
      setPose(rig, s.pose, initialPedal, actor.speed > 0.15, s.scale, frame, inst, spec.hasOverload)
      units.push({slot, root: inst, rig, pose: s.pose, baseY: s.y, scale: s.scale})
    }
    const driverUnit = units.find(u => u.pose === 'ebike_driver' || u.pose === 'bicycle_driver') ?? units[0]
    const handMountR = ensureHandMount(driverUnit, frame, 'right')
    const handMountL = ensureHandMount(driverUnit, frame, 'left')
    if (isViolatorHoldingReceipt(actor as Actor)) {
      const held = getViolatorHeldReceipt(actor as Actor)
      const useLeft = held?.anchorBoneName === 'hand_l' || actor.heldTicketHandSide === 'left'
      const targetMount = useLeft ? handMountL : handMountR
      if (held && held.mountedNode !== targetMount) {
        attachReceiptToViolator(actor as Actor, held.record, {handBone: targetMount})
      }
    }

    // Zero-dynamic-light front-right + rear-right emissive amber turn-signal lamps + glow halos (visible from officer & chase angles)
    const blinkerGroup = new THREE.Group()
    blinkerGroup.name = 'violator_turn_blinker'
    const blinkerCoreMat = new THREE.MeshBasicMaterial({color: 0xffd020})
    const blinkerHaloMat = new THREE.MeshBasicMaterial({
      color: 0xff9e00,
      transparent: true,
      opacity: 0.56,
      depthWrite: false,
    })
    for (const [bx, by, bz] of [
      [0.26, 0.92, -0.52], // front-right handlebar / fairing turn lamp
      [0.24, 0.74, 0.78], // rear-right tail turn lamp
    ] as const) {
      const lamp = new THREE.Mesh(new THREE.BoxGeometry(0.11, 0.08, 0.11), blinkerCoreMat)
      lamp.position.set(bx, by, bz)
      const halo = new THREE.Mesh(new THREE.SphereGeometry(0.115, 10, 8), blinkerHaloMat)
      halo.position.set(bx, by, bz)
      blinkerGroup.add(lamp, halo)
    }
    blinkerGroup.visible = false
    frame.add(blinkerGroup)

    scene.add(root)
    mainDetail(root)
    const spec = resolveTwoWheelSpec(actor)
    const view: RiderView = {
      root,
      frame,
      signature: `${subtype}:${violation}:${spec.violationMask}:${spec.noHelmet ? 'nh' : 'h'}`,
      units,
      placed: false,
      pedalPhase: initialPedal,
      handMountR,
      handMountL,
      blinkerGroup,
      blinkerCoreMat,
      blinkerHaloMat,
      blinkerClock: 0,
      lastGx: NaN,
      lastGz: NaN,
      lastGy: actor.y,
      drawnY: actor.y,
      groundAcc: 0,
      standing: actor.speed < STAND_SPEED,
      stillFor: 0,
      lookSide: 0,
    }
    active.set(actor, view)
    return view
  }

  return {
    /**
     * Selects near two-wheel actors (<60 m) enforcing both vehicle limit (8 desktop / 4 mobile)
     * and total rigged skeleton budget (<= 16 desktop / <= 8 mobile); overflow cleanly stays on BatchedMesh stand-ins.
     */
    select(actors: readonly TwoWheelActorLike[]) {
      let isVisible: ((actor: TwoWheelActorLike) => boolean) | undefined
      if (hasValidProjection()) {
        camera.updateMatrixWorld()
        proj.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse)
        frustum.setFromProjectionMatrix(proj)
        isVisible = (actor: TwoWheelActorLike) => {
          bound.center.set(actor.x, actor.y + 1.0, actor.z)
          bound.radius = 2.8
          return frustum.intersectsSphere(bound)
        }
      }
      const {selected: near} = selectWithinSkeletonBudget(
        actors,
        camera.position,
        mobile,
        a => getActorMeta(a).fourOnOverload,
        isVisible
          ? {isVisible, active, nearOmniRadius: 16, hysteresisM: 6, visibleRange: mobile ? 34 : 44}
          : a => active.has(a),
      )
      const keep = new Set<TwoWheelActorLike>(near)
      for (const [actor, view] of active) {
        if (!keep.has(actor)) release(actor, view)
      }
      const shown = new Set<object>()
      let clonesThisStep = 0
      for (const actor of near) {
        const spec = resolveTwoWheelSpec(actor)
        const sig = `${spec.subtype}:${spec.violation}:${spec.violationMask}:${spec.noHelmet ? 'nh' : 'h'}`
        const existing = active.get(actor)
        if (existing && (existing.signature !== sig || (existing.thrown && !actor.knock))) release(actor, existing)
        if (active.has(actor)) {
          shown.add(actor)
          continue
        }
        const isUrgent =
          actor.dutyState === 'pulled_over' ||
          actor.dutyState === 'pulling_over' ||
          actor.dutyState === 'halted' ||
          Boolean(actor.haltedByDuty) ||
          Boolean(actor.ticketReceived) ||
          Boolean(actor.holdingReceipt) ||
          Boolean(actor.knock)
        if (!isUrgent && clonesThisStep >= MAX_CLONES_PER_SELECT) continue
        if (build(actor, spec.subtype, spec.violation)) {
          clonesThisStep++
          shown.add(actor)
        }
      }
      return shown
    },
    animate(
      dt: number,
      lag: number,
      onSync?: (actor: TwoWheelActorLike, x: number, y: number, z: number, yaw: number, scale: number) => void,
      officerPos?: {x: number; y: number; z: number} | null,
      poses?: PoseTrack,
    ) {
      const useFrustum = hasValidProjection()
      if (useFrustum && active.size) {
        camera.updateMatrixWorld()
        proj.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse)
        frustum.setFromProjectionMatrix(proj)
      }
      for (const [actor, view] of active) {
        if (actor.knock) {
          const body = actor.knock.rider
          view.thrown = true
          view.root.visible = true
          view.root.position.set(body.x, body.y, body.z)
          view.root.rotation.set(body.pitch, body.yaw, body.roll, 'YXZ')
          view.root.scale.setScalar(Math.max(0.001, actor.scale))
          view.frame.position.y = -RIDER_PIVOT
          view.placed = true
          view.blinkerGroup.visible = false
          sprawl(view, actor.knock)
          continue
        }
        const at = poses?.sample(actor as Actor, lag)
        const px = at ? at.x : actor.x + Math.sin(actor.yaw) * actor.speed * lag
        const pz = at ? at.z : actor.z + Math.cos(actor.yaw) * actor.speed * lag
        const yaw = at ? at.yaw : actor.yaw
        // IDOK-672: throttle Rapier grounding raycast to 5 Hz / >0.35m travel (matches crowd.ts)
        const dgx = px - view.lastGx, dgz = pz - view.lastGz
        view.groundAcc += dt
        if (Number.isNaN(view.lastGx) || dgx * dgx + dgz * dgz > 0.1225 || (actor.speed > 0.15 && view.groundAcc >= 0.2)) {
          view.lastGx = px
          view.lastGz = pz
          view.groundAcc = 0
          view.lastGy = groundAt?.(px, pz, actor.y, false) ?? actor.y
        }
        const py = Math.abs(view.lastGy - view.drawnY) > 0.5 || !view.placed
          ? view.lastGy
          : view.drawnY + (view.lastGy - view.drawnY) * Math.min(1, dt * 15)
        view.drawnY = py
        const scale = Math.max(0.001, actor.scale)
        view.root.position.set(px, py, pz)
        view.root.rotation.set(0, yaw, 0)
        view.frame.position.y = 0
        view.root.scale.setScalar(scale)
        view.placed = true

        const dutyVisible =
          actor.dutyState === 'pulled_over' ||
          actor.dutyState === 'pulling_over' ||
          actor.dutyState === 'halted' ||
          Boolean(actor.haltedByDuty) ||
          Boolean(actor.ticketReceiveAnimActive) ||
          Boolean(actor.holdingReceipt)
        bound.center.set(px, py + 1.0, pz)
        bound.radius = 2.8
        const inFrustum = dutyVisible || !useFrustum || frustum.intersectsSphere(bound)
        view.root.visible = inFrustum
        if (!inFrustum) {
          onSync?.(actor, px, py, pz, yaw, scale)
          continue
        }

        // High-duty pulsing amber turn signal (front-right + rear-right) while pulling over / pulled over
        const blinking = actor.blinker === 'right' || actor.blinker === 'hazard'
        if (blinking) {
          view.blinkerClock += dt
          const phase = (view.blinkerClock * 2.5) % 1
          const bright = phase < 0.72
          view.blinkerGroup.visible = true
          view.blinkerCoreMat.color.setHex(bright ? 0xffd020 : 0xc46200)
          view.blinkerHaloMat.opacity = bright ? 0.62 : 0.18
          const pulseScale = bright ? 1.16 : 0.9
          for (const child of view.blinkerGroup.children) {
            if (child instanceof THREE.Mesh && child.material === view.blinkerHaloMat) {
              child.scale.setScalar(pulseScale)
            }
          }
        } else {
          view.blinkerClock = 0
          view.blinkerGroup.visible = false
        }

        // Expressive rider posture feedback for fleeing, pulled-over look-at-officer, and reach-to-receive ticket
        const fleeing = actor.dutyState === 'fleeing' || actor.dutyState === 'evading'
        const pulledOver = actor.dutyState === 'pulled_over' || actor.dutyState === 'halted' || Boolean(actor.lookAtOfficer)
        view.stillFor = actor.speed < STAND_SPEED ? view.stillFor + dt : 0
        if (actor.speed > RIDE_SPEED) view.standing = false
        else if (pulledOver || actor.haltedByDuty || view.stillFor >= STAND_DELAY) view.standing = true
        const halted = view.standing
        const receiveAnim = Boolean(actor.ticketReceiveAnimActive)
        const receiveT = receiveAnim
          ? Math.min(1, Math.max(0, (actor.ticketReceiveAnimElapsed ?? 0) / Math.max(0.1, actor.ticketReceiveAnimDuration ?? 1.15)))
          : 0
        const reachWeight = receiveAnim
          ? receiveT < 0.45
            ? receiveT / 0.45
            : Math.max(0, 1 - (receiveT - 0.45) / 0.55)
          : 0

        let lookYaw = fleeing ? 0.42 : 0
        if (pulledOver && officerPos) {
          const worldAngle = Math.atan2(officerPos.x - px, officerPos.z - pz)
          let rel = worldAngle - yaw
          while (rel > Math.PI) rel -= Math.PI * 2
          while (rel < -Math.PI) rel += Math.PI * 2
          // Straight behind, left and right are equally far: keep to the shoulder already looked over.
          if (view.lookSide && Math.abs(rel) > 2.5) rel = Math.abs(rel) * view.lookSide
          else view.lookSide = Math.sign(rel)
          lookYaw = THREE.MathUtils.clamp(rel, -1.05, 1.05)
        }

        const blend = Math.min(1, dt * 8)
        for (const unit of view.units) {
          if (unit.pose !== 'ebike_driver' && unit.pose !== 'bicycle_driver') continue
          const baseLean = unit.pose === 'bicycle_driver' ? -0.24 : -0.09
          // One skeleton solve per rider per frame: hold the rig while the joints below are written.
          unit.rig.batch?.(true)
          const targetLean = fleeing ? baseLean - 0.22 : halted ? baseLean + 0.12 : baseLean
          if (unit.rig.joints.Torso) {
            unit.rig.joints.Torso.rotation.x += (targetLean - unit.rig.joints.Torso.rotation.x) * blend
          }
          if (unit.rig.joints.Head) {
            unit.rig.joints.Head.rotation.y += (lookYaw - unit.rig.joints.Head.rotation.y) * blend
          }
          // Straddle stance while standing (left foot lowered toward pavement)
          if (unit.pose === 'ebike_driver' && unit.rig.joints.ThighL && unit.rig.joints.ShinL) {
            const targetThighL = halted ? 0.68 : 1.22
            const targetShinL = halted ? -0.72 : -1.42
            unit.rig.joints.ThighL.rotation.x += (targetThighL - unit.rig.joints.ThighL.rotation.x) * blend
            unit.rig.joints.ShinL.rotation.x += (targetShinL - unit.rig.joints.ShinL.rotation.x) * blend
          }
          // Arm reach-out & grasp animation on receiving ticket (supports nearest left or right hand)
          const holdSide: 'left' | 'right' = actor.heldTicketHandSide === 'left' ? 'left' : 'right'
          const armJoint = holdSide === 'left' ? unit.rig.joints.ArmL : unit.rig.joints.ArmR
          const foreJoint = holdSide === 'left' ? unit.rig.joints.ForearmL : unit.rig.joints.ForearmR
          if (armJoint && foreJoint) {
            const baseArmX = unit.pose === 'bicycle_driver' ? 0.84 : 0.92
            const baseForeX = unit.pose === 'bicycle_driver' ? 0.42 : 0.36
            const targetArmX = baseArmX + reachWeight * 0.48
            const targetArmY = reachWeight * (holdSide === 'left' ? 0.42 : -0.42)
            const targetForeX = baseForeX - reachWeight * 0.14
            armJoint.rotation.x += (targetArmX - armJoint.rotation.x) * Math.min(1, dt * 12)
            armJoint.rotation.y += (targetArmY - armJoint.rotation.y) * Math.min(1, dt * 12)
            foreJoint.rotation.x += (targetForeX - foreJoint.rotation.x) * Math.min(1, dt * 12)
          }
          if (unit.rig.batch) unit.rig.batch(false)
          else unit.rig.syncPose()
          if (receiveAnim || actor.ticketReceived || actor.holdingReceipt) {
            curlHandFingers(unit.root, holdSide === 'left' ? 'l' : 'r', 1.0)
          }
        }
        onSync?.(actor, px, py, pz, yaw, scale)
      }
    },
    getActorHandBone(actorOrId: TwoWheelActorLike | string | number, side: 'right' | 'left' = 'right'): THREE.Object3D | null {
      let view: RiderView | undefined
      if (typeof actorOrId === 'object' && actorOrId !== null) {
        view = active.get(actorOrId)
      } else {
        const key = String(actorOrId)
        for (const [a, v] of active) {
          if (a.id !== undefined && String(a.id) === key) {
            view = v
            break
          }
        }
      }
      if (!view) return null
      return side === 'right' ? view.handMountR : view.handMountL
    },
    async prepareTemplates() {
      for (let i=0; i<POOL; i++) template(i)
      await Promise.all(templates)
    },
    clear() {
      for (const [actor, view] of active) release(actor, view)
    },
    get count() {
      return active.size
    },
    get skeletonCount() {
      let n = 0
      for (const v of active.values()) n += v.units.length
      return n
    },
    get maxSkeletons() {
      return MAX_SKELETONS
    },
    get limit() {
      return LIMIT
    },
    probe: () =>
      [...active.entries()].map(([actor, v]) => {
        const spec = resolveTwoWheelSpec(actor)
        return {
          signature: v.signature,
          riderCount: v.units.length,
          x: +v.root.position.x.toFixed(2),
          y: +v.root.position.y.toFixed(2),
          z: +v.root.position.z.toFixed(2),
          yaw: +v.root.rotation.y.toFixed(3),
          violation: spec.violation,
          violations: spec.violations,
          violationMask: spec.violationMask,
          noHelmet: spec.noHelmet,
          hasHelmet: !spec.noHelmet,
          subtype: spec.subtype,
        }
      }),
  }
}
