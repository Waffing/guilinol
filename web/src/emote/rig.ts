import * as T from 'three'
import {smooth} from './curves.ts'

// Bind-space (+Z forward, +Y up, +X character left) posing helpers. A "delta" is the
// bone's absolute bind-space rotation: world = delta · bindWorld. Bake-time only.

export type Target = (name: string, delta: T.Quaternion, parent?: T.Quaternion) => void
export type Bind = (name: string) => T.Vector3

export const V = (x: number, y: number, z: number) => new T.Vector3(x, y, z)
export const identity = new T.Quaternion()
export const axis = (x: number, y: number, z: number, a: number) =>
  new T.Quaternion().setFromAxisAngle(V(x, y, z), a)
/** Yaw (+left) · pitch (+forward) · roll (+right), relative to the parent frame. */
export const ypr = (yaw: number, pitch: number, roll: number) =>
  axis(0, 1, 0, yaw).multiply(axis(1, 0, 0, pitch)).multiply(axis(0, 0, 1, roll))
export const sideSign = (side: string) => (side === 'l' ? 1 : -1)

export function aim(side: number, x: number, y: number, z: number) {
  return new T.Quaternion().setFromUnitVectors(V(side, 0, 0), V(x, y, z).normalize())
}
/** Hand delta whose fingers run along `fingers` with the palm facing `normal`. */
export function palm(side: number, fingers: T.Vector3, normal: T.Vector3) {
  const x = fingers.clone().normalize().multiplyScalar(side)
  const y = normal.clone().negate()
  y.addScaledVector(x, -y.dot(x))
  if (y.lengthSq() < 1e-6) y.set(0, 1, 0).addScaledVector(x, -x.y)
  y.normalize()
  return new T.Quaternion().setFromRotationMatrix(new T.Matrix4().makeBasis(x, y, x.clone().cross(y)))
}

/** Two-bone arm solve from an explicit shoulder; elbow bends toward `poleDir`. */
export function armIK(side: string, shoulder: T.Vector3, goal: T.Vector3, poleDir: T.Vector3, bind: Bind) {
  const elbow = bind('lowerarm_' + side),
    wrist = bind('hand_' + side)
  const humerus = elbow.clone().sub(bind('upperarm_' + side)),
    forearm = wrist.clone().sub(elbow)
  const reach = goal.clone().sub(shoulder),
    raw = reach.length()
  const hLen = humerus.length(),
    fLen = forearm.length()
  const distance = T.MathUtils.clamp(raw, Math.abs(hLen - fLen) + 0.015, hLen + fLen - 0.004)
  reach.normalize()
  const along = (humerus.lengthSq() - forearm.lengthSq() + distance * distance) / (2 * distance)
  const pole = poleDir.clone()
  pole.addScaledVector(reach, -pole.dot(reach))
  if (pole.lengthSq() < 1e-8) pole.set(sideSign(side), -0.5, 0).addScaledVector(reach, -reach.x * sideSign(side))
  pole.normalize()
  const end = distance === raw ? goal.clone().sub(shoulder) : reach.clone().multiplyScalar(distance)
  const offset = reach
    .multiplyScalar(along)
    .addScaledVector(pole, Math.sqrt(Math.max(0, humerus.lengthSq() - along * along)))
  const upper = new T.Quaternion().setFromUnitVectors(humerus.normalize(), offset.clone().normalize())
  const lower = new T.Quaternion().setFromUnitVectors(forearm.normalize(), end.sub(offset).normalize())
  return {upper, lower}
}

/** Hand the forearm a share of the wrist roll so the skin twists along the bone, not at the wrist. */
export function shareTwist(lower: T.Quaternion, hand: T.Quaternion, side: string, bind: Bind, amount: number) {
  if (amount === 0) return lower.clone()
  const f = bind('hand_' + side).sub(bind('lowerarm_' + side)).normalize()
  const r = lower.clone().invert().multiply(hand)
  const along = r.x * f.x + r.y * f.y + r.z * f.z
  const twist = new T.Quaternion(f.x * along, f.y * along, f.z * along, r.w)
  if (twist.lengthSq() < 1e-10) return lower.clone()
  twist.normalize()
  if (twist.w < 0) twist.set(-twist.x, -twist.y, -twist.z, -twist.w)
  return lower.clone().multiply(new T.Quaternion().slerp(twist, amount))
}

export interface Body {
  P: T.Quaternion
  D1: T.Quaternion
  D3: T.Quaternion
  pelvis: T.Vector3
  p1: T.Vector3
  p3: T.Vector3
}

/** Pelvis → spine ×3 → neck → head, each relative rotation applied in its parent's posed frame. */
export function torso(
  set: Target,
  bind: Bind,
  pelvis: T.Vector3,
  P: T.Quaternion,
  spine: readonly [T.Quaternion, T.Quaternion, T.Quaternion],
  neck: T.Quaternion,
  head: T.Quaternion,
  withPelvis = true,
): Body {
  const D1 = P.clone().multiply(spine[0]),
    D2 = D1.clone().multiply(spine[1]),
    D3 = D2.clone().multiply(spine[2])
  const Dn = D3.clone().multiply(neck),
    Dh = Dn.clone().multiply(head)
  if (withPelvis) set('pelvis', P)
  set('spine_01', D1, P)
  set('spine_02', D2, D1)
  set('spine_03', D3, D2)
  set('neck_01', Dn, D3)
  set('head', Dh, Dn)
  const b0 = bind('pelvis'),
    b1 = bind('spine_01'),
    b2 = bind('spine_02'),
    b3 = bind('spine_03')
  const p1 = pelvis.clone().add(b1.clone().sub(b0).applyQuaternion(P))
  const p2 = p1.clone().add(b2.clone().sub(b1).applyQuaternion(D1))
  const p3 = p2.clone().add(b3.sub(b2).applyQuaternion(D2))
  return {P, D1, D3, pelvis, p1, p3}
}

/** Converts a point authored in a posed bone's bind frame into chest-local (spine_03 at bind) space. */
export function toChest(body: Body, bind: Bind, frame: 'pelvis' | 'spine_01', point: T.Vector3) {
  const [delta, origin] = frame === 'pelvis' ? [body.P, body.pelvis] : [body.D1, body.p1]
  const world = point.clone().sub(bind(frame)).applyQuaternion(delta).add(origin)
  return world.sub(body.p3).applyQuaternion(body.D3.clone().invert()).add(bind('spine_03'))
}

/** Planted two-bone leg: hip follows the posed pelvis, ankle lands on `ankle`, foot stays flat. */
export function leg(set: Target, bind: Bind, side: string, body: Body, ankle: T.Vector3, footYaw: number) {
  const s = sideSign(side)
  const bh = bind('thigh_' + side),
    bk = bind('calf_' + side),
    ba = bind('foot_' + side)
  const hip = bh.clone().sub(bind('pelvis')).applyQuaternion(body.P).add(body.pelvis)
  const k0 = bk.clone().sub(bh),
    s0 = ba.sub(bk)
  const L1 = k0.length(),
    L2 = s0.length()
  const reach = ankle.clone().sub(hip)
  const D = T.MathUtils.clamp(reach.length(), Math.abs(L1 - L2) + 0.001, L1 + L2 - 0.0005)
  reach.normalize()
  const Y = axis(0, 1, 0, footYaw)
  const pole = V(s * 0.12, 0, 1).applyQuaternion(Y)
  pole.addScaledVector(reach, -pole.dot(reach)).normalize()
  const along = (L1 * L1 - L2 * L2 + D * D) / (2 * D)
  const knee = reach.clone().multiplyScalar(along).addScaledVector(pole, Math.sqrt(Math.max(0, L1 * L1 - along * along)))
  const shin = reach.multiplyScalar(D).sub(knee)
  const thigh = new T.Quaternion().setFromUnitVectors(k0.applyQuaternion(Y).normalize(), knee.normalize()).multiply(Y)
  const calf = new T.Quaternion().setFromUnitVectors(s0.applyQuaternion(Y).normalize(), shin.normalize()).multiply(Y)
  set('thigh_' + side, thigh, body.P)
  set('calf_' + side, calf, thigh)
  set('foot_' + side, Y, calf)
}

export const FINGERS = ['index', 'middle', 'ring', 'pinky'] as const
/** 12 curls: [index×3, middle×3, ring×3, pinky×3]. */
export type Curls = readonly number[]
export interface Digits {
  curls: Curls
  /** + fans the fingers apart, − presses them together. */
  spread: number
  thumbBend: number
  /** Thumb pointing along `upDir` (thumbs-up). */
  up?: {weight: number; dir: T.Vector3; bend: number}
  /** Thumb folded over curled fingers (fist). */
  tuck?: number
  /** Thumb laid straight along the index (blade hand). */
  blade?: number
}
export const curlMix = (a: Curls, b: Curls, w: number) => a.map((v, i) => v + (b[i] - v) * w)
export const curlAdd = (a: Curls, k: number, per?: Curls) => a.map((v, i) => v + k * (per ? per[i] : 1))

const FAN = {index: 1, middle: 0.3, ring: -0.4, pinky: -1} as const
// Knife-hand: the knuckles already touch (1.7–1.8 cm apart), so only the bind splay
// (index ≈ +10°, middle +3°, ring −2°, pinky −4.5°) is closed until the fingers run parallel.
const BLADE_CLOSE = {index: 0.155, middle: 0.044, ring: -0.03, pinky: -0.061} as const
const BLADE_MID = {index: 0.017, pinky: -0.032} as const

/** Hand-relative joint rotations: delta(joint) = hand · shape[joint]. */
export type Shape = Map<string, T.Quaternion>

/** Bind-space hand frame: along (wrist → knuckles), palmar (out of the palm), radial (thumb side). */
export function handAxes(bind: Bind, side: string) {
  const knuckles = V(0, 0, 0)
  for (const finger of FINGERS) knuckles.addScaledVector(bind(finger + '_01_' + side), 0.25)
  const along = knuckles.sub(bind('hand_' + side)).normalize()
  const radial = bind('index_01_' + side).sub(bind('pinky_01_' + side))
  radial.addScaledVector(along, -radial.dot(along)).normalize()
  const palmar = along.clone().cross(radial).multiplyScalar(sideSign(side))
  return {along, palmar, radial}
}

export function shapeHand(side: string, hand: T.Quaternion, d: Digits, bind: Bind): Shape {
  const s = sideSign(side),
    shape: Shape = new Map()
  const bladeAmt = d.blade ?? 0
  FINGERS.forEach((finger, f) => {
    const yaw0 = -s * d.spread * FAN[finger] + s * bladeAmt * BLADE_CLOSE[finger]
    let rel = axis(0, 1, 0, yaw0)
    for (let i = 1; i <= 3; i++) {
      if (i === 2 && bladeAmt > 0 && (finger === 'index' || finger === 'pinky')) {
        rel = rel.clone().multiply(axis(0, 1, 0, s * bladeAmt * BLADE_MID[finger]))
      }
      rel = rel.clone().multiply(axis(0, 0, 1, -s * d.curls[f * 3 + i - 1]))
      shape.set(finger + '_0' + i, rel)
    }
  })

  // Thumb targets are directions in the hand frame (along, palmar, radial). Each segment
  // starts from its real bind direction and hinges off its parent with no added twist,
  // so the metacarpal (thumb_01) stays a thenar base and only the free part moves.
  const {along, palmar, radial} = handAxes(bind, side)
  const dir = (a: number, p: number, r: number) =>
    along.clone().multiplyScalar(a).addScaledVector(palmar, p).addScaledVector(radial, r).normalize()
  const hinge = along.clone().cross(palmar) // +angle folds along → palmar
  const flex = (v: T.Vector3, angle: number) => v.clone().applyAxisAngle(hinge, angle)
  const joints = ['thumb_01', 'thumb_02', 'thumb_03', 'thumb_04_leaf'].map((n) => bind(n + '_' + side))
  const segments = [0, 1, 2].map((i) => joints[i + 1].clone().sub(joints[i]).normalize())
  const chain = (dirs: readonly T.Vector3[]) => {
    const out: T.Quaternion[] = []
    let q = new T.Quaternion()
    for (let i = 0; i < 3; i++) {
      q = new T.Quaternion().setFromUnitVectors(segments[i].clone().applyQuaternion(q), dirs[i]).multiply(q)
      out.push(q.clone())
    }
    return out
  }
  // Rest (authored at thumbBend 0.14): the metacarpal tucks onto the radial palm edge so the
  // thenar flows straight into it, then MCP (≈10°) and IP (≈19°) curve the free thumb back
  // toward the index — tip ~6 mm off its middle phalanx, no V gap, barely palmar so it never
  // pokes at thighs or shirt. A higher thumbBend flexes the free part progressively.
  const b = d.thumbBend - 0.14
  const thumb = chain([
    flex(dir(0.916, 0.173, 0.367), 0.35 * b),
    flex(dir(0.972, 0.12, 0.2), 1.07 * b),
    flex(dir(0.99, 0.08, -0.12), 1.79 * b),
  ])
  // The signed-off laugh point/belly/knife/fist hands keep the original open base under their
  // tuck/blade blends (bit-identical once either reaches 0.5); everything else uses the rest above.
  const held = smooth(Math.max(d.tuck ?? 0, bladeAmt), 0.05, 0.5)
  if (held > 0) {
    const open = dir(0.87, 0.14, 0.47),
      bend = d.thumbBend
    const legacy = chain([flex(open, 0.35 * bend), flex(open, 1.07 * bend), flex(open, 1.79 * bend)])
    for (let i = 0; i < 3; i++) thumb[i].slerp(legacy[i], held)
  }
  const poses: [T.Quaternion[], number][] = []
  if (d.up && d.up.weight > 0) {
    // Thumbs-up: the metacarpal stays on the radial edge of the fist; MCP + IP stand the
    // free thumb up, the tip arcing back slightly as a real thumb does.
    const up = d.up.dir.clone().applyQuaternion(hand.clone().invert()).normalize()
    poses.push([
      chain([
        dir(0.89, -0.14, 0.43),
        up.clone().addScaledVector(along, -0.1).normalize(),
        up.clone().addScaledVector(along, -(0.24 + d.up.bend)).normalize(),
      ]),
      d.up.weight,
    ])
  }
  // Fist: the thumb folds across the middle phalanges of index & middle.
  if (d.tuck) poses.push([chain([dir(0.826, 0.413, 0.385), dir(0.712, 0.557, -0.425), dir(0.18, 0.125, -0.976)]), d.tuck])
  // Knife-hand: the thumb lies along the radial side of the index, tip on its pad side.
  if (bladeAmt > 0) poses.push([chain([dir(0.931, -0.15, 0.33), dir(0.992, 0.115, 0.057), dir(0.803, 0.221, -0.562)]), bladeAmt])
  for (let i = 0; i < 3; i++) {
    const q = thumb[i].clone()
    for (const [pose, w] of poses) q.slerp(pose[i], w)
    shape.set('thumb_0' + (i + 1), q)
  }
  return shape
}

export function blendShape(a: Shape, b: Shape, w: number): Shape {
  if (w <= 0) return a
  if (w >= 1) return b
  const out: Shape = new Map()
  for (const [k, q] of a) out.set(k, q.clone().slerp(b.get(k)!, w))
  return out
}

/** Writes all 15 digit joints. `frame` is the chest delta every arm rotation is carried by. */
export function setHand(set: Target, side: string, frame: T.Quaternion, hand: T.Quaternion, shape: Shape, absolute?: Shape) {
  const H = frame.clone().multiply(hand)
  for (const finger of [...FINGERS, 'thumb']) {
    let parent = H
    for (let i = 1; i <= 3; i++) {
      const key = finger + '_0' + i
      const local = absolute?.get(key) ?? hand.clone().multiply(shape.get(key)!)
      const delta = frame.clone().multiply(local)
      set(key + '_' + side, delta, parent)
      parent = delta
    }
  }
}

export interface ArmPose {
  /** Wrist goal, chest-local bind space. */
  wrist: T.Vector3
  pole: T.Vector3
  hand: T.Quaternion
  shape: Shape
  absolute?: Shape
  /** Clavicle lift and protraction in radians. */
  shrug: number
  reach: number
  /** Share of the wrist roll carried by the forearm (default 0.4). */
  twist?: number
}

/** Clavicle → arm → hand → fingers, all rigidly carried by the chest delta `D3`. */
export function setArm(set: Target, bind: Bind, side: string, D3: T.Quaternion, pose: ArmPose) {
  const s = sideSign(side)
  const clav = axis(0, 0, 1, s * pose.shrug).multiply(axis(0, 1, 0, -s * pose.reach))
  const cb = bind('clavicle_' + side)
  const shoulder =
    pose.shrug === 0 && pose.reach === 0
      ? bind('upperarm_' + side)
      : bind('upperarm_' + side).sub(cb).applyQuaternion(clav).add(cb)
  const {upper, lower} = armIK(side, shoulder, pose.wrist, pose.pole, bind)
  const forearm = shareTwist(lower, pose.hand, side, bind, pose.twist ?? 0.4)
  const C = D3.clone().multiply(clav),
    U = D3.clone().multiply(upper),
    L = D3.clone().multiply(forearm)
  set('clavicle_' + side, C, D3)
  set('upperarm_' + side, U, C)
  set('lowerarm_' + side, L, U)
  set('hand_' + side, D3.clone().multiply(pose.hand), L)
  setHand(set, side, D3, pose.hand, pose.shape, pose.absolute)
}
