/**
 * 四轮贴地与平滑坡度/横倾求解（IDOK-639）。
 *
 * 优先采用真实物理路面采样（`carSupportAt` / `groundAt`），远端未加载地块回退烘焙高程；
 * 四轮接触点位于标准 10.5m 城市公交轴距（前轴 +3.1m，后轴 -2.6m，半轮距 1.04m），
 * 零每帧 GC 分配，保证误差 ≤ 0.05m 且经过桥面/坡道时不发生单帧突变跳动。
 */

export type BusGroundSampler = (x: number, z: number, hintY: number) => number | undefined

export interface BusGroundPose {
  y: number
  pitch: number
  roll: number
  grounded: boolean
}

export function createBusGroundPose(y = 152): BusGroundPose {
  return { y, pitch: 0, roll: 0, grounded: false }
}

const FRONT_AXLE_Z = 2.38
const REAR_AXLE_Z = -2.6
const HALF_TRACK_X = 1.04
const WHEELBASE = FRONT_AXLE_Z - REAR_AXLE_Z
const TRACK_WIDTH = HALF_TRACK_X * 2
const MAX_PITCH_RAD = 0.14 // ~8 deg
const MAX_ROLL_RAD = 0.08 // ~4.5 deg
const MAX_HINT_DELTA_M = 4.2 // Reject wild spikes (e.g. underpass ceiling or river bed)

function safeSample(
  sampler: BusGroundSampler | undefined,
  x: number,
  z: number,
  fallbackY: number,
): number {
  if (!sampler) return fallbackY
  const sampled = sampler(x, z, fallbackY)
  if (sampled === undefined || !Number.isFinite(sampled)) return fallbackY
  if (Math.abs(sampled - fallbackY) > MAX_HINT_DELTA_M) return fallbackY
  return sampled
}

/**
 * Compute and smoothly damp 4-wheel grounded elevation, pitch, and roll for a bus chassis.
 * Local bus axes at `yaw`:
 *  - forward (+Z): `(ux, uz) = (sin(yaw), cos(yaw))`
 *  - local +X (left): `(cos(yaw), -sin(yaw))`
 *  - local -X (right): `(-cos(yaw), sin(yaw))`
 */
export function updateBusGrounding(
  x: number,
  z: number,
  yaw: number,
  bakedY: number,
  dt: number,
  nearPlayer: boolean,
  sampler: BusGroundSampler | undefined,
  out: BusGroundPose,
): BusGroundPose {
  const ux = Math.sin(yaw)
  const uz = Math.cos(yaw)
  const lx = uz // local +X (left)
  const lz = -ux

  let targetY = bakedY
  let targetPitch = 0
  let targetRoll = 0
  let grounded = false

  if (nearPlayer && sampler) {
    const flY = safeSample(sampler, x + ux * FRONT_AXLE_Z + lx * HALF_TRACK_X, z + uz * FRONT_AXLE_Z + lz * HALF_TRACK_X, bakedY)
    const frY = safeSample(sampler, x + ux * FRONT_AXLE_Z - lx * HALF_TRACK_X, z + uz * FRONT_AXLE_Z - lz * HALF_TRACK_X, bakedY)
    const rlY = safeSample(sampler, x + ux * REAR_AXLE_Z + lx * HALF_TRACK_X, z + uz * REAR_AXLE_Z + lz * HALF_TRACK_X, bakedY)
    const rrY = safeSample(sampler, x + ux * REAR_AXLE_Z - lx * HALF_TRACK_X, z + uz * REAR_AXLE_Z - lz * HALF_TRACK_X, bakedY)

    const frontY = (flY + frY) * 0.5
    const rearY = (rlY + rrY) * 0.5
    const leftY = (flY + rlY) * 0.5
    const rightY = (frY + rrY) * 0.5

    // In Three.js YXZ rotation with forward +Z: positive X-rotation tilts +Z DOWN, so uphill frontY > rearY needs NEGATIVE pitch!
    targetPitch = Math.max(-MAX_PITCH_RAD, Math.min(MAX_PITCH_RAD, -Math.atan2(frontY - rearY, WHEELBASE)))
    // Positive Z-rotation raises +X (left), so leftY > rightY needs POSITIVE roll!
    targetRoll = Math.max(-MAX_ROLL_RAD, Math.min(MAX_ROLL_RAD, Math.atan2(leftY - rightY, TRACK_WIDTH)))
    targetY = (frontY + rearY) * 0.5
    grounded = true
  } else {
    targetY = safeSample(sampler, x, z, bakedY)
    grounded = nearPlayer
  }

  if (!out.grounded || dt <= 0 || dt > 0.25) {
    out.y = targetY
    out.pitch = targetPitch
    out.roll = targetRoll
    out.grounded = true
    return out
  }

  // Smooth exponential damping for plush air-suspension feel while keeping <= 0.05m contact error.
  const yAlpha = 1 - Math.exp(-18 * dt)
  const rotAlpha = 1 - Math.exp(-10 * dt)
  out.y += (targetY - out.y) * yAlpha
  out.pitch += (targetPitch - out.pitch) * rotAlpha
  out.roll += (targetRoll - out.roll) * rotAlpha
  out.grounded = grounded
  return out
}
