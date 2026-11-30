/**
 * IDOK-685: rests both tyres of a two-wheeler on whatever is under each of them (kerb, stair, slab, bridge ramp).
 * Pure math: the ride loop, parked bikes and Node tests share it.
 */

export type HeightAt = (x: number, z: number, refY: number) => number | undefined
export type AxleSpec = {
  /** Axle distance ahead of / behind the root origin, and tyre radius (m). */
  readonly front: number
  readonly rear: number
  readonly radius: number
}
export type TwoWheelPose = {y: number; pitch: number; front: number; rear: number}

export const EBIKE_AXLES: AxleSpec = {front: .660, rear: .620, radius: .228}
export const BICYCLE_AXLES: AxleSpec = {front: .540, rear: .540, radius: .330}

/** A tyre further than this above or below the bike's support hangs level instead of chasing a wall or a drop. */
export const MAX_WHEEL_STEP = .45
const RIDE_TREAD = [0, -.93, .93, -.28, .28, -.5, .5, -.68, .68, -.76, .76, -.84, .84] as const
/** The first three points decide: ground even within this under the whole tyre has no edge to roll over. */
const EVEN = .05
const PARKED_TREAD = [0, -.55, .55] as const

/**
 * Bottom of a wheel of `radius` rolling over the profile: the highest of the points under the tyre, each
 * less the tyre's rise above its lowest point. Rolls around a kerb edge instead of popping onto it.
 */
export function tyreHeight(heightAt: HeightAt, x: number, z: number, dirX: number, dirZ: number, refY: number, radius: number, tread: readonly number[]) {
  let best = -Infinity, low = Infinity, high = -Infinity
  for (let i = 0; i < tread.length; i++) {
    // Height lookups are raycasts; plain road and gentle slopes stop after three.
    if (i === 3 && high - low < EVEN) break
    const t = tread[i]
    const h = heightAt(x + dirX * t * radius, z + dirZ * t * radius, refY)
    if (h === undefined || !Number.isFinite(h) || Math.abs(h - refY) > MAX_WHEEL_STEP) {
      // Past the edge of what it can stand on: look closer.
      low = -Infinity
      continue
    }
    if (h < low) low = h
    if (h > high) high = h
    best = Math.max(best, h - radius * (1 - Math.sqrt(1 - t * t)))
  }
  return best === -Infinity ? refY : best
}

/** Root height and pitch (+ = nose up) that put each tyre's lowest point at the given heights. */
export function poseFromTyres(front: number, rear: number, axles: AxleSpec, out: TwoWheelPose): TwoWheelPose {
  const sin = Math.max(-.5, Math.min(.5, (front - rear) / (axles.front + axles.rear)))
  out.front = front
  out.rear = rear
  out.pitch = Math.asin(sin)
  out.y = rear + axles.radius * (1 - Math.cos(out.pitch)) + axles.rear * sin
  return out
}

export function fitTwoWheelPose(
  heightAt: HeightAt, x: number, z: number, heading: number, refY: number, axles: AxleSpec,
  out: TwoWheelPose = {y: refY, pitch: 0, front: refY, rear: refY}, parked = true,
): TwoWheelPose {
  const fx = -Math.sin(heading), fz = -Math.cos(heading), tread = parked ? PARKED_TREAD : RIDE_TREAD
  let pitch = out.pitch
  // Pitching swings the axles along the ground, so the sampled spots depend on the result.
  for (let pass = 0; pass < 3; pass++) {
    const swing = axles.radius * Math.sin(pitch), cos = Math.cos(pitch)
    const f = axles.front * cos - swing, r = -axles.rear * cos - swing
    poseFromTyres(
      tyreHeight(heightAt, x + fx * f, z + fz * f, fx, fz, refY, axles.radius, tread),
      tyreHeight(heightAt, x + fx * r, z + fz * r, fx, fz, refY, axles.radius, tread),
      axles, out,
    )
    if (Math.abs(out.pitch - pitch) < .02) break
    pitch = out.pitch
  }
  return out
}

/**
 * Riding pose. A tyre that meets a kerb at speed covers it inside one frame; that jump is spread over a few frames.
 * Continuous ground (slopes, a slow roll over an edge) is followed exactly.
 */
export function createTwoWheelGround() {
  const pose: TwoWheelPose = {y: 0, pitch: 0, front: 0, rear: 0}
  let liftF = 0, liftR = 0, prevF = 0, prevR = 0, prevX = 0, prevZ = 0, live = false
  const settle = (lift: number, jump: number, moved: number, dt: number) => {
    const next = Math.abs(jump) > .045 + .6 * moved && Math.abs(jump) < MAX_WHEEL_STEP ? lift + jump : lift
    // Rising must outrun the eye (a sunk tyre is the bug); dropping off an edge may fall for a moment.
    return Math.max(-.12, Math.min(.2, next)) * Math.exp(-(next < 0 ? 45 : 22) * dt)
  }
  return {
    pose,
    reset() { live = false; liftF = liftR = 0; pose.pitch = 0 },
    update(heightAt: HeightAt, x: number, z: number, heading: number, refY: number, dt: number, axles: AxleSpec) {
      fitTwoWheelPose(heightAt, x, z, heading, refY, axles, pose, false)
      const moved = Math.hypot(x - prevX, z - prevZ), {front, rear} = pose
      if (!live || moved > 3) liftF = liftR = 0
      else if (dt > 0) {
        liftF = settle(liftF, prevF - front, moved, dt)
        liftR = settle(liftR, prevR - rear, moved, dt)
      }
      live = true
      prevF = front; prevR = rear; prevX = x; prevZ = z
      return poseFromTyres(front + liftF, rear + liftR, axles, pose)
    },
  }
}
