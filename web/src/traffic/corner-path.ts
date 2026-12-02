/**
 * Rounded corners between two consecutive straight lanes (IDOK-731).
 *
 * Lanes are straight segments that meet at a node; a vehicle following them used to turn on the spot there.
 * The corner is replaced by a cubic Bézier that leaves lane A `legA` metres before its end and joins lane B
 * `legB` metres after its start. Its handles lie along both lanes, so heading is continuous at both ends, and
 * the curve stays inside the corner (between the two lanes), never wider than the lanes themselves.
 */

export type CornerLane = {
  start: {x: number; z: number}
  dx: number
  dz: number
  length: number
}

export type CornerPose = {
  x: number
  z: number
  yaw: number
  /** Signed curvature, 1/m: positive turns left (towards +yaw). */
  kappa: number
}

/** Corners sharper than this are U-turns: they keep the old pivot instead of a loop. */
export const CORNER_MAX_TURN = (150 * Math.PI) / 180
/** Below this the lanes are as good as straight and nothing is rounded. */
export const CORNER_MIN_TURN = (4 * Math.PI) / 180
/** A leg never takes more than this share of a lane, so the two corners of one short lane never overlap. */
export const CORNER_LEG_SHARE = 0.45
/** Handle length as a share of the leg: 2/3 makes the cubic the quadratic with its control point at the corner. */
const HANDLE = 2 / 3

/** Unsigned turn angle between two lane directions, radians in [0, π]. */
export function cornerTurn(a: CornerLane, b: CornerLane): number {
  return Math.acos(Math.max(-1, Math.min(1, a.dx * b.dx + a.dz * b.dz)))
}

/** Leg length that makes a corner of this turn about `radius` metres wide, limited by both lanes and `maxLeg`. */
export function cornerLeg(a: CornerLane, b: CornerLane, radius: number, maxLeg: number): number {
  const turn = cornerTurn(a, b)
  if (turn < CORNER_MIN_TURN || turn > CORNER_MAX_TURN) return 0
  return Math.max(0, Math.min(radius * Math.tan(turn / 2), maxLeg, a.length * CORNER_LEG_SHARE, b.length * CORNER_LEG_SHARE))
}


/**
 * Pose on the rounded corner from lane `a` (side offset `offA`) into lane `b` (side offset `offB`), `along`
 * metres past the node: negative while still on `a`, positive once on `b`. Returns false outside the corner.
 * Side offsets follow the lanes: (−dz, dx) times the offset, which is to the right of travel.
 */
export function cornerPose(
  a: CornerLane, offA: number, legA: number,
  b: CornerLane, offB: number, legB: number,
  along: number, out: CornerPose,
): boolean {
  if (!(legA > 0 && legB > 0) || along < -legA || along > legB) return false
  const ax = a.start.x + a.dx * (a.length - legA) - a.dz * offA
  const az = a.start.z + a.dz * (a.length - legA) + a.dx * offA
  const bx = b.start.x + b.dx * legB - b.dz * offB
  const bz = b.start.z + b.dz * legB + b.dx * offB
  const h0 = legA * HANDLE, h1 = legB * HANDLE
  const p1x = ax + a.dx * h0, p1z = az + a.dz * h0
  const p2x = bx - b.dx * h1, p2z = bz - b.dz * h1
  const t = (along + legA) / (legA + legB), s = 1 - t
  out.x = s * s * s * ax + 3 * s * s * t * p1x + 3 * s * t * t * p2x + t * t * t * bx
  out.z = s * s * s * az + 3 * s * s * t * p1z + 3 * s * t * t * p2z + t * t * t * bz
  // First and second derivatives in t.
  const d1x = 3 * (s * s * (p1x - ax) + 2 * s * t * (p2x - p1x) + t * t * (bx - p2x))
  const d1z = 3 * (s * s * (p1z - az) + 2 * s * t * (p2z - p1z) + t * t * (bz - p2z))
  const d2x = 6 * (s * (p2x - 2 * p1x + ax) + t * (bx - 2 * p2x + p1x))
  const d2z = 6 * (s * (p2z - 2 * p1z + az) + t * (bz - 2 * p2z + p1z))
  const speedSq = d1x * d1x + d1z * d1z
  if (speedSq < 1e-12) {
    out.yaw = Math.atan2(a.dx, a.dz)
    out.kappa = 0
    return true
  }
  out.yaw = Math.atan2(d1x, d1z)
  // yaw = atan2(x', z') → dyaw/dt = (z'·x'' − x'·z'') / |B'|², κ = dyaw/ds.
  out.kappa = (d1z * d2x - d1x * d2z) / (speedSq * Math.sqrt(speedSq))
  return true
}

/** Highest speed (m/s) that keeps sideways acceleration at `lateral` m/s² on a corner of this radius. */
export function cornerSpeed(radius: number, lateral: number): number {
  return Number.isFinite(radius) ? Math.sqrt(Math.max(0, lateral * radius)) : Infinity
}

/** Speed allowed `distance` metres before a corner limited to `cornerMs`, braking at `brake` m/s². */
export function approachSpeed(cornerMs: number, distance: number, brake: number): number {
  return Math.sqrt(cornerMs * cornerMs + 2 * brake * Math.max(0, distance))
}

/**
 * Body roll for a sideways acceleration (m/s², positive = the vehicle turns left). Cars roll a little to the
 * outside of the turn; two-wheelers lean into it. Positive roll is the three.js YXZ z angle (tips to the right).
 */
export function cornerLean(lateral: number, twoWheel: boolean): number {
  if (twoWheel) {
    const lean = -Math.atan(lateral / 9.81)
    return Math.max(-0.21, Math.min(0.21, lean))
  }
  return Math.max(-0.045, Math.min(0.045, lateral * 0.011))
}
