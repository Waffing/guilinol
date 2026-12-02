/**
 * IDOK-780: steering a bus around a vehicle nobody is driving (a car a player left in the lane, a parked one sticking
 * out). Such a vehicle never moves off and never answers `requestBusYield`, so a bus that can only brake stands for ever.
 *
 * A detour is a lateral offset added to the route line: `from` -> `shift` over s0..s1, held to s2, back to 0 at s3.
 * `BusRoutePolyline.sample` applies it, so braking probe, step guard, collision hull and drawing follow the same path.
 */
import { visitTrafficSolids, getActiveBusSolids, type Solid } from '../traffic/contact.ts'
import { createPolylineSample, detourOffsetAt, type BusDetour } from './polyline.ts'
import type { BusAgentState } from './schedule.ts'
import { BUS_HALF_LENGTH_M, BUS_HALF_WIDTH_M } from './types.ts'

/** Street surface kinds at a point: `undefined` = tile not loaded, empty = no street surface there. */
export type BusSurfaceAt = (x: number, z: number) => readonly number[] | undefined
/** Height of the ground that carries a vehicle near `hintY`. */
export type BusGroundAt = (x: number, z: number, hintY?: number) => number | null | undefined
export type ObbDepth = (ax: number, az: number, ayaw: number, bx: number, bz: number, byaw: number, bhw: number, bhl: number) => number

/** The multiplayer server accepts riders up to 8 m off the route line; seats and the rear door need the rest. */
const MAX_SHIFT_M = 4.6
const SIDE_ROOM_M = 0.4
const SWEEP_MARGIN_M = 0.12
const SWEEP_STEP_M = 0.75
/** Half the axle span of `BusRoutePolyline.sample`: a detour may only start ahead of the front axle. */
const HALF_BASE_M = 2.8
const RAMPS_M = [18, 14, 11, 8.5]
const HOLDS_M = [0, 8, 16]
const RAMP_OUT_M = 14
/** After this long, oncoming traffic further away than this is expected to stop for the bus. */
const ASSERT_AFTER_SEC = 12
const ASSERT_GAP_M = 22

/** A standing vehicle without a driver: not street traffic (which has a track) and not a bus. */
export const isUnattended = (solid: Solid): boolean =>
  !solid.isBus && !('track' in solid) && !solid.knock && (solid.speed ?? 0) < 0.3

const _base = createPolylineSample()
const _pose = createPolylineSample()
const _near: Solid[] = []
const _collect = (solid: Solid): void => {
  if (!_near.includes(solid)) _near.push(solid)
}

/** Ground heights already asked for in this plan, by square metre: each one is a ray cast. */
const _heights = new Map<string, number | null | undefined>()
function heightAt(groundAt: BusGroundAt, x: number, z: number, hintY: number): number | null | undefined {
  const key = `${Math.round(x)},${Math.round(z)}`
  if (!_heights.has(key)) _heights.set(key, groundAt(x, z, hintY))
  return _heights.get(key)
}

function surfaceOpen(surfaceAt: BusSurfaceAt | undefined, groundAt: BusGroundAt | undefined, x: number, z: number, right: boolean): boolean {
  const kinds = surfaceAt?.(x, z)
  if (!kinds) return true
  if (!kinds.length) {
    // The road here belongs to a landmark model (bridges and their heads). Only towards the middle of the road, and
    // only on level ground: a railing, a raised median or the edge of the deck shows as a step.
    if (right || surfaceAt!(_base.x, _base.z)?.length !== 0) return false
    const here = groundAt && heightAt(groundAt, _base.x, _base.z, _base.y)
    const there = groundAt && heightAt(groundAt, x, z, _base.y)
    return here == null || there == null || Math.abs(here - there) <= 0.3
  }
  return kinds.includes(0) && !kinds.includes(1) && !kinds.includes(4) && !kinds.includes(6)
}

/** Would the whole body, driven along `detour`, stay on the carriageway and clear of everything standing? */
function sweepFree(bus: BusAgentState, detour: BusDetour, length: number, depth: ObbDepth, surfaceAt?: BusSurfaceAt, groundAt?: BusGroundAt): boolean {
  for (let d = 0; d <= length; d += SWEEP_STEP_M) {
    const s = bus.s + d
    const lastX = _pose.x
    const lastZ = _pose.z
    bus.polyline.sample(s, _pose, detour)
    // On the outside of a sharp bend the body would have to race along the line; leave those alone.
    if (d > 0 && Math.hypot(_pose.x - lastX, _pose.z - lastZ) > SWEEP_STEP_M * 2.2) return false
    // A queue further on moves off again; the braking probe stops the bus behind it.
    const pastBlocker = d > detour.ramp + detour.hold + HALF_BASE_M
    for (const solid of _near) {
      if (pastBlocker && !isUnattended(solid)) continue
      if (Math.abs(solid.y - _pose.y) > 3 || (solid.speed ?? 0) > 0.6) continue
      const hw = (solid.halfWidth || 0.85) + SWEEP_MARGIN_M
      const hl = (solid.halfLength || 2) + SWEEP_MARGIN_M
      if (depth(_pose.x, _pose.z, _pose.yaw, solid.x, solid.z, solid.yaw, hw, hl) > 0) return false
    }
    const offset = detourOffsetAt(bus.polyline, detour, s)
    if (Math.abs(offset) < 0.3) continue
    const side = Math.sign(offset) * BUS_HALF_WIDTH_M
    bus.polyline.sample(s, _base)
    for (const along of [-BUS_HALF_LENGTH_M, 0, BUS_HALF_LENGTH_M]) {
      const x = _pose.x + _pose.ux * along - _pose.uz * side
      const z = _pose.z + _pose.uz * along + _pose.ux * side
      if (!surfaceOpen(surfaceAt, groundAt, x, z, offset > 0)) return false
    }
  }
  return true
}

/** Is anyone driving in, or about to reach, the strip this detour borrows? */
function stripQuiet(bus: BusAgentState, shift: number, length: number): boolean {
  const { x, z, ux, uz, y } = bus.pose
  const patient = (bus.trafficStuckSec ?? 0) < ASSERT_AFTER_SEC
  for (const solid of _near) {
    const speed = solid.speed ?? 0
    if (speed <= 0.6 || Math.abs(solid.y - y) > 3) continue
    const along = (solid.x - x) * ux + (solid.z - z) * uz
    const side = (solid.z - z) * ux - (solid.x - x) * uz
    const room = BUS_HALF_WIDTH_M + (solid.halfWidth || 0.85) + 0.4
    if (side < Math.min(0, shift) - room || side > Math.max(0, shift) + room) continue
    const way = (solid.ux ?? Math.sin(solid.yaw)) * ux + (solid.uz ?? Math.cos(solid.yaw)) * uz
    if (way < -0.3) {
      // At walking-pace-plus the bus needs length / 4 s; whoever can get here by then goes first.
      const reach = length + (Math.max(speed, 8) * length) / 4
      if (along > -BUS_HALF_LENGTH_M && along < (patient ? reach : ASSERT_GAP_M)) return false
    } else if (Math.abs(side) > BUS_HALF_WIDTH_M && along < BUS_HALF_LENGTH_M + 4 && along > (patient ? -22 : -BUS_HALF_LENGTH_M - 4)) {
      return false // someone is passing us on that side
    }
  }
  return true
}

/**
 * Looks for a way round `blocker` and returns it, or null. Runs a few times a second, only while something unattended
 * stands in the lane ahead.
 */
export function planBusDetour(bus: BusAgentState, blocker: Solid, depth: ObbDepth, surfaceAt?: BusSurfaceAt, groundAt?: BusGroundAt): BusDetour | null {
  const poly = bus.polyline
  const from = detourOffsetAt(poly, bus.detour, bus.s)
  // Mid-swerve the body cannot be put on another line without a jump.
  if (
    Math.abs(detourOffsetAt(poly, bus.detour, bus.s - HALF_BASE_M) - from) > 0.02 ||
    Math.abs(detourOffsetAt(poly, bus.detour, bus.s + HALF_BASE_M) - from) > 0.02
  ) return null

  // Where the blocker stands along and beside the route line.
  let bestD = Infinity
  let bestAlong = 0
  for (let d = 0; d <= 50; d += 0.5) {
    poly.sample(bus.s + d, _base)
    const dist = Math.hypot(blocker.x - _base.x, blocker.z - _base.z)
    if (dist < bestD) {
      bestD = dist
      bestAlong = d
    }
  }
  poly.sample(bus.s + bestAlong, _base)
  const lat = (blocker.z - _base.z) * _base.ux - (blocker.x - _base.x) * _base.uz
  const cos = Math.abs(Math.sin(blocker.yaw) * _base.ux + Math.cos(blocker.yaw) * _base.uz)
  const sin = Math.sqrt(Math.max(0, 1 - cos * cos))
  const halfAlong = blocker.halfLength * cos + blocker.halfWidth * sin
  const halfSide = blocker.halfLength * sin + blocker.halfWidth * cos
  const room = halfSide + BUS_HALF_WIDTH_M + SIDE_ROOM_M
  const shifts = [lat - room, lat + room].sort((a, b) => Math.abs(a - from) - Math.abs(b - from))

  _heights.clear()
  _near.length = 0
  for (let d = -24; d <= 110; d += 6) {
    poly.sample(bus.s + d, _base)
    visitTrafficSolids(_base.x, _base.z, _collect)
  }
  for (const other of getActiveBusSolids()) if (other.busId !== bus.id) _collect(other)

  const past = bestAlong + halfAlong + BUS_HALF_LENGTH_M + 0.5
  const start = HALF_BASE_M + 0.1
  for (const shift of shifts) {
    if (Math.abs(shift) > MAX_SHIFT_M) continue
    for (const ramp of RAMPS_M) {
      for (const hold of HOLDS_M) {
        const s1 = start + ramp
        const s2 = Math.max(s1, past) + hold
        const length = s2 + RAMP_OUT_M
        const detour: BusDetour = { s0: bus.s + start, ramp, hold: s2 - s1, out: RAMP_OUT_M, from, shift, cleared: [] }
        if (!stripQuiet(bus, shift, length) || !sweepFree(bus, detour, length + HALF_BASE_M, depth, surfaceAt, groundAt)) continue
        detour.cleared = _near.filter(isUnattended)
        _near.length = 0
        return detour
      }
    }
  }
  _near.length = 0
  return null
}
