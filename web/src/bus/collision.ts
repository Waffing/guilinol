/**
 * 公交车碰撞体注册与只读前车探测（IDOK-639）。
 *
 * 1. 向 `walk/index.ts` 提供独立 `visitBusSolids` 碰撞源，确保 `tour` 与 `solo` 双模式下
 *    玩家都不会穿进公交车身，且正在上下车或乘坐当前车辆时自动豁免该辆车防卡门。
 * 2. 公交停靠站台或等红灯时将其登记到 `curbside` 静态障碍网格，使普通 NPC 车流自动并道绕开；
 *    起步行驶时立即注销，绝不卡死路口。
 * 3. 前车探测通过 `traffic/contact.ts` 新增的只读 `visitTrafficSolids` 完成，
 *    绝不调用 `resolveContact`、绝不修改 `solid.holdUntil`，彻底杜绝公交与前车互相等死。
 */

import {
  clearRegisteredBusSolids,
  getActiveBusSolids,
  syncRegisteredBusSolid,
  visitTrafficPedestrians,
  visitTrafficSolids,
  type Solid,
} from '../traffic/contact.ts'
import { isUnattended } from './detour.ts'
import { createPolylineSample, type BusRoutePolyline } from './polyline.ts'
import type { BusAgentState, TrafficProbePoint } from './schedule.ts'
import { BUS_HALF_LENGTH_M, BUS_HALF_WIDTH_M, BUS_HEIGHT_M } from './types.ts'

export interface BusSolidEntry {
  readonly busId: string
  readonly solid: Solid
}

const busEntries = new Map<string, BusSolidEntry>()
let exemptBusId: string | null = null

export function setExemptBusCollision(busId: string | null): void {
  exemptBusId = busId
}

/**
 * Update or register collision solid for a bus instance (zero per-frame allocations).
 * Registers EVERY bus in all motion states (`cruising`, `approaching`, `traffic_wait`,
 * `signal_wait`, `dwelling`) into the shared active-bus registry so street NPC traffic
 * always perceives moving & queued buses by exact OBB hull and overtakes dwelling buses cleanly.
 */
export function syncBusSolid(bus: BusAgentState, groundY: number): void {
  let entry = busEntries.get(bus.id)
  const isDwelling = bus.atStopIndex >= 0 || bus.motion === 'dwelling'
  if (!entry) {
    entry = {
      busId: bus.id,
      solid: {
        x: bus.pose.x,
        y: groundY,
        z: bus.pose.z,
        yaw: bus.pose.yaw,
        halfWidth: BUS_HALF_WIDTH_M,
        halfLength: BUS_HALF_LENGTH_M,
        height: BUS_HEIGHT_M,
        speed: bus.speed,
        ux: bus.pose.ux,
        uz: bus.pose.uz,
        isBus: true,
        isDwelling,
        busId: bus.id,
      },
    }
    busEntries.set(bus.id, entry)
  } else {
    const s = entry.solid
    s.x = bus.pose.x
    s.y = groundY
    s.z = bus.pose.z
    s.yaw = bus.pose.yaw
    s.speed = bus.speed
    s.ux = bus.pose.ux
    s.uz = bus.pose.uz
    s.isBus = true
    s.isDwelling = isDwelling
  }
  syncRegisteredBusSolid(entry.solid)
}

/** Unregister all bus solids on cleanup/dispose. */
export function clearBusSolids(): void {
  clearRegisteredBusSolids()
  busEntries.clear()
  exemptBusId = null
}

/**
 * Extra solid visitor passed into `walk/index.ts` so players cannot clip through buses
 * in both `tour` and `solo` modes, while staying exempt from the bus they are boarding/riding.
 */
export function visitBusSolids(x: number, z: number, callback: (solid: Solid) => void): void {
  const active = getActiveBusSolids()
  for (let i = 0; i < active.length; i++) {
    const s = active[i]
    if (s.busId === exemptBusId) continue
    const dx = s.x - x
    const dz = s.z - z
    if (dx * dx + dz * dz > 196) continue // 14m quick reject
    callback(s)
  }
}

const _probeSamples = [
  createPolylineSample(),
  createPolylineSample(),
  createPolylineSample(),
  createPolylineSample(),
  createPolylineSample(),
]
const _probeDists = [0, 6.0, 13.0, 21.0, 30.0]
const _seenList: Solid[] = []
const _exitSample = createPolylineSample()

// Module-scoped probe state to guarantee zero closure allocations per frame (0 GC)
let _hasCandidateNear = false
let _curBusId = ''
let _curPoseY = 0
let _curPoseUx = 0
let _curPoseUz = 1
let _curBusSpeed = 6.0
let _curMinGap = Infinity
/** IDOK-753: the standing street vehicle that set `_curMinGap` from inside the bus corridor, if any. */
let _curBlocker: Solid | null = null
/** IDOK-780: the vehicle without a driver that set `_curMinGap`, if any, and those the current detour already passes. */
let _curUnattended: Solid | null = null
let _curCleared: readonly Solid[] | undefined
/** Seconds a bus must have stood in `traffic_wait` behind the same street vehicle before asking it to clear the way. */
export const BUS_YIELD_REQUEST_AFTER_S = 1.0
const _isStreetVehicle = (solid: Solid): boolean =>
  !solid.isBus && (solid.kind === 'car' || solid.kind === 'scooter') && 'track' in solid
const _yieldSample = createPolylineSample()
/** Bus body poses (m ahead of its centre) a yielding vehicle must stay clear of. */
const _sweepDists = [0.5, 1.5, 3, 5, 8]

/**
 * IDOK-753: a bus only brakes and cannot steer round anything, while the street vehicle in front may in turn be
 * waiting for the bus (each sees the other ahead). Once the bus has stood still behind it for a moment, ask that
 * vehicle to clear the lane the bus is about to sweep; traffic/sim.ts moves it aside, back or on (`yieldBus`).
 */
function requestBusYield(bus: BusAgentState, solid: Solid): void {
  if ((bus.trafficStuckSec ?? 0) < BUS_YIELD_REQUEST_AFTER_S || !_isStreetVehicle(solid) || (solid.speed ?? 0) > 0.6) return
  const own = busEntries.get(bus.id)?.solid
  if (!own) return
  const path = own.path ?? (own.path = new Float64Array(10))
  const front = bus.polyline.wrap(bus.s + BUS_HALF_LENGTH_M)
  for (let k = 0; k < 5; k++) {
    bus.polyline.sample(bus.polyline.wrap(front + _probeDists[k]), _yieldSample, bus.detour)
    path[k * 2] = _yieldSample.x
    path[k * 2 + 1] = _yieldSample.z
  }
  const sweep = own.sweep ?? (own.sweep = new Float64Array(_sweepDists.length * 3))
  for (let k = 0; k < _sweepDists.length; k++) {
    bus.polyline.sample(bus.polyline.wrap(bus.s + _sweepDists[k]), _yieldSample, bus.detour)
    sweep[k * 3] = _yieldSample.x
    sweep[k * 3 + 1] = _yieldSample.z
    sweep[k * 3 + 2] = _yieldSample.yaw
  }
  solid.yieldBus = own
  solid.yieldBusTtl = 0.75
}

const _markCandidateNear = (): void => {
  _hasCandidateNear = true
}

const _inspectVehicleOrBus = (solid: Solid): void => {
  for (let i = 0; i < _seenList.length; i++) {
    if (_seenList[i] === solid) return
  }
  _seenList.push(solid)
  if (solid.busId === _curBusId || solid.knock || _curCleared?.includes(solid)) return
  if (Math.abs(solid.y - _curPoseY) > 3.2) return

  let bestAlong = 0
  let bestLat = Infinity
  let bestAbsLat = Infinity
  let bestUx = _curPoseUx
  let bestUz = _curPoseUz
  for (let k = 0; k < 4; k++) {
    const a = _probeSamples[k]
    const b = _probeSamples[k + 1]
    const segLen = _probeDists[k + 1] - _probeDists[k]
    const sx = b.x - a.x
    const sz = b.z - a.z
    const sl = Math.hypot(sx, sz) || 1
    const ux = sx / sl
    const uz = sz / sl
    const relX = solid.x - a.x
    const relZ = solid.z - a.z
    const rawT = (relX * ux + relZ * uz) / sl
    const tc = k === 0 ? Math.max(-0.2, Math.min(1, rawT)) : k === 3 ? Math.max(0, Math.min(1.2, rawT)) : Math.max(0, Math.min(1, rawT))
    const px = a.x + sx * Math.max(0, Math.min(1, tc))
    const pz = a.z + sz * Math.max(0, Math.min(1, tc))
    const dToSeg = Math.hypot(solid.x - px, solid.z - pz)
    if (dToSeg < bestAbsLat - 1e-4 || (Math.abs(dToSeg - bestAbsLat) <= 1e-4 && rawT >= 0 && rawT <= 1)) {
      bestAbsLat = dToSeg
      bestLat = (solid.z - pz) * ux - (solid.x - px) * uz
      bestAlong = _probeDists[k] + tc * segLen
      bestUx = ux
      bestUz = uz
    }
  }

  const sHw = solid.halfWidth || 0.85
  const sHl = solid.halfLength || 2.0
  const sUx = solid.ux ?? Math.sin(solid.yaw)
  const sUz = solid.uz ?? Math.cos(solid.yaw)
  const dot = sUx * bestUx + sUz * bestUz
  const absC = Math.abs(dot)
  const absS = Math.sqrt(Math.max(0, 1 - absC * absC))
  const projHalfAlong = sHl * absC + sHw * absS
  const projHalfSide = sHw * absC + sHl * absS

  if (bestAlong <= -0.5 || bestAlong > 30 + projHalfAlong) return

  // Separate-lane oncoming traffic uses tight 3cm hull margin so 2.2m undivided streets never false-deadlock
  const latPad = dot < -0.5 ? 0.03 : 0.10
  const corridorHalf = BUS_HALF_WIDTH_M + projHalfSide + latPad
  const sSpeed = solid.speed ?? 0

  if (bestAbsLat <= corridorHalf) {
    if (bestAlong < -0.15 && dot < 0.1) return
    const gap = Math.max(0, bestAlong - projHalfAlong)
    if (gap < _curMinGap) {
      _curMinGap = gap
      _curBlocker = sSpeed < 0.6 && _isStreetVehicle(solid) ? solid : null
      _curUnattended = isUnattended(solid) ? solid : null
    }
    return
  }

  if (sSpeed > 0.45 && bestAbsLat < corridorHalf + 6.0) {
    const vx = sUx * sSpeed
    const vz = sUz * sSpeed
    const vLat = vz * bestUx - vx * bestUz
    const vAlong = vx * bestUx + vz * bestUz
    const closingLat = bestLat > 0 ? -vLat : vLat
    if (closingLat > 0.38) {
      const tEnter = (bestAbsLat - corridorHalf) / closingLat
      if (tEnter >= 0 && tEnter <= 2.2) {
        const conflictAlong = bestAlong + vAlong * tEnter
        const busReach = Math.max(4.0, _curBusSpeed * (tEnter + 1.4))
        if (conflictAlong > -0.4 && conflictAlong <= busReach + projHalfAlong + 2.5) {
          const gap = Math.max(0, conflictAlong - projHalfAlong - 0.8)
          if (gap < _curMinGap) {
            _curMinGap = gap
            _curBlocker = null
            _curUnattended = null
          }
        }
      }
    }
  }
}

const _inspectPedestrian = (ped: Solid): void => {
  for (let i = 0; i < _seenList.length; i++) {
    if (_seenList[i] === ped) return
  }
  _seenList.push(ped)
  if (ped.waitingForSignal && !ped.onCrosswalk) return
  if (Math.abs(ped.y - _curPoseY) > 3.0) return

  for (let k = 0; k < 3; k++) {
    const a = _probeSamples[k]
    const b = _probeSamples[k + 1]
    const sx = b.x - a.x
    const sz = b.z - a.z
    const sl = Math.hypot(sx, sz) || 1
    const ux = sx / sl
    const uz = sz / sl
    const relX = ped.x - a.x
    const relZ = ped.z - a.z
    const along = relX * ux + relZ * uz
    if (along < -0.4 || along > sl + 0.6) continue
    const absLat = Math.abs(relZ * ux - relX * uz)
    const pedCorridor = BUS_HALF_WIDTH_M + (ped.onCrosswalk ? 1.15 : 0.65)
    if (absLat <= pedCorridor) {
      const totalAlong = _probeDists[k] + Math.max(0, along) - 0.6
      const gap = Math.max(0, totalAlong)
      if (gap < _curMinGap) {
        _curMinGap = gap
        _curBlocker = null
        _curUnattended = null
      }
      break
    }
  }
}

export function probeAheadTrafficDistance(
  busId: string,
  pose: TrafficProbePoint,
  bus?: BusAgentState,
): number {
  _hasCandidateNear = false
  const probeMidX = pose.x + pose.ux * (BUS_HALF_LENGTH_M + 14)
  const probeMidZ = pose.z + pose.uz * (BUS_HALF_LENGTH_M + 14)
  visitTrafficSolids(pose.x + pose.ux * BUS_HALF_LENGTH_M, pose.z + pose.uz * BUS_HALF_LENGTH_M, _markCandidateNear)
  if (!_hasCandidateNear) visitTrafficSolids(probeMidX, probeMidZ, _markCandidateNear)
  if (!_hasCandidateNear) visitTrafficPedestrians(pose.x + pose.ux * BUS_HALF_LENGTH_M, pose.z + pose.uz * BUS_HALF_LENGTH_M, _markCandidateNear)
  if (!_hasCandidateNear) {
    const active = getActiveBusSolids()
    for (let i = 0; i < active.length; i++) {
      const s = active[i]
      if (s.busId === busId) continue
      const dx = s.x - pose.x
      const dz = s.z - pose.z
      if (dx * dx + dz * dz <= 42 * 42) {
        _hasCandidateNear = true
        break
      }
    }
  }
  if (bus) bus.unattended = undefined
  if (!_hasCandidateNear) return Infinity

  const poly = bus?.polyline
  const baseFrontS = poly ? poly.wrap(bus.s + BUS_HALF_LENGTH_M) : 0
  _curBusId = busId
  _curPoseY = pose.y
  _curPoseUx = pose.ux
  _curPoseUz = pose.uz
  _curBusSpeed = bus?.speed ?? 6.0
  _curMinGap = Infinity
  _curCleared = bus?.detour?.cleared
  _curBlocker = null
  _curUnattended = null

  for (let k = 0; k < 5; k++) {
    const d = _probeDists[k]
    const sp = _probeSamples[k]
    if (poly) {
      poly.sample(baseFrontS + d, sp, bus.detour)
    } else {
      sp.x = pose.x + pose.ux * (BUS_HALF_LENGTH_M + d)
      sp.y = pose.y
      sp.z = pose.z + pose.uz * (BUS_HALF_LENGTH_M + d)
      sp.ux = pose.ux
      sp.uz = pose.uz
      sp.yaw = Math.atan2(pose.ux, pose.uz)
    }
  }

  _seenList.length = 0

  visitTrafficSolids(_probeSamples[0].x, _probeSamples[0].z, _inspectVehicleOrBus)
  visitTrafficSolids(_probeSamples[1].x, _probeSamples[1].z, _inspectVehicleOrBus)
  visitTrafficSolids(_probeSamples[2].x, _probeSamples[2].z, _inspectVehicleOrBus)
  visitTrafficSolids(_probeSamples[3].x, _probeSamples[3].z, _inspectVehicleOrBus)
  visitTrafficSolids(_probeSamples[4].x, _probeSamples[4].z, _inspectVehicleOrBus)

  visitTrafficPedestrians(_probeSamples[0].x, _probeSamples[0].z, _inspectPedestrian)
  visitTrafficPedestrians(_probeSamples[2].x, _probeSamples[2].z, _inspectPedestrian)

  const active = getActiveBusSolids()
  for (let i = 0; i < active.length; i++) {
    const s = active[i]
    if (s.busId === busId) continue
    _inspectVehicleOrBus(s)
  }

  // (TS narrows the module-level `let` to null here; the probe callbacks above assign it.)
  const blocker = _curBlocker as Solid | null
  if (blocker && bus && _curMinGap < 8) requestBusYield(bus, blocker)

  if (bus) bus.unattended = (_curUnattended as Solid | null) ?? undefined

  return _curMinGap
}

let _exitBusId = ''
let _exitBlocked = false
const _checkExitSolid = (solid: Solid): void => {
  if (_exitBlocked || solid.busId === _exitBusId || solid.knock) return
  // One nobody drives would close the junction for ever; the bus drives on and steers round it (IDOK-780).
  if ((solid.speed ?? 0) > 0.75 || isUnattended(solid)) return
  if (Math.abs(solid.y - _exitSample.y) > 3.2) return
  const dx = solid.x - _exitSample.x
  const dz = solid.z - _exitSample.z
  const along = dx * _exitSample.ux + dz * _exitSample.uz
  const lat = Math.abs(dz * _exitSample.ux - dx * _exitSample.uz)
  const sUx = solid.ux ?? Math.sin(solid.yaw)
  const sUz = solid.uz ?? Math.cos(solid.yaw)
  if (sUx * _exitSample.ux + sUz * _exitSample.uz < 0.35) return // only same-direction exit queue
  if (Math.abs(along) <= 7.5 && lat <= BUS_HALF_WIDTH_M + (solid.halfWidth || 0.85) + 0.15) {
    _exitBlocked = true
  }
}

/**
 * Don't Block the Box check for buses: returns true if the receiving lane immediately beyond
 * the signalized intersection (`nodeS + 6m .. nodeS + 22m`) has a stationary vehicle/bus leaving
 * insufficient room (`< 12.5m`) for the 10.5m bus chassis to clear the junction box.
 */
export function isBusJunctionExitBlocked(
  busId: string,
  polyline: BusRoutePolyline,
  nodeS: number,
): boolean {
  const checkS = polyline.wrap(nodeS + 11.5)
  polyline.sample(checkS, _exitSample)
  _exitBusId = busId
  _exitBlocked = false
  visitTrafficSolids(_exitSample.x, _exitSample.z, _checkExitSolid)
  if (!_exitBlocked) {
    const active = getActiveBusSolids()
    for (let i = 0; i < active.length; i++) {
      const s = active[i]
      if (s.busId === busId) continue
      _checkExitSolid(s)
      if (_exitBlocked) break
    }
  }
  return _exitBlocked
}

export function busObbDepth(
  ax: number,
  az: number,
  ayaw: number,
  bx: number,
  bz: number,
  byaw: number,
  bhw: number,
  bhl: number,
): number {
  const dx = ax - bx
  const dz = az - bz
  const reach = BUS_HALF_WIDTH_M + BUS_HALF_LENGTH_M + bhw + bhl
  if (dx * dx + dz * dz >= reach * reach) return 0
  const ca = Math.cos(ayaw)
  const sa = Math.sin(ayaw)
  const cb = Math.cos(byaw)
  const sb = Math.sin(byaw)
  let minD = Infinity
  let ux = ca
  let uz = -sa
  let d =
    BUS_HALF_WIDTH_M * Math.abs(ca * ux - sa * uz) +
    BUS_HALF_LENGTH_M * Math.abs(sa * ux + ca * uz) +
    bhw * Math.abs(cb * ux - sb * uz) +
    bhl * Math.abs(sb * ux + cb * uz) -
    Math.abs(dx * ux + dz * uz)
  if (d <= 0) return 0
  if (d < minD) minD = d
  ux = sa
  uz = ca
  d =
    BUS_HALF_WIDTH_M * Math.abs(ca * ux - sa * uz) +
    BUS_HALF_LENGTH_M * Math.abs(sa * ux + ca * uz) +
    bhw * Math.abs(cb * ux - sb * uz) +
    bhl * Math.abs(sb * ux + cb * uz) -
    Math.abs(dx * ux + dz * uz)
  if (d <= 0) return 0
  if (d < minD) minD = d
  ux = cb
  uz = -sb
  d =
    BUS_HALF_WIDTH_M * Math.abs(ca * ux - sa * uz) +
    BUS_HALF_LENGTH_M * Math.abs(sa * ux + ca * uz) +
    bhw * Math.abs(cb * ux - sb * uz) +
    bhl * Math.abs(sb * ux + cb * uz) -
    Math.abs(dx * ux + dz * uz)
  if (d <= 0) return 0
  if (d < minD) minD = d
  ux = sb
  uz = cb
  d =
    BUS_HALF_WIDTH_M * Math.abs(ca * ux - sa * uz) +
    BUS_HALF_LENGTH_M * Math.abs(sa * ux + ca * uz) +
    bhw * Math.abs(cb * ux - sb * uz) +
    bhl * Math.abs(sb * ux + cb * uz) -
    Math.abs(dx * ux + dz * uz)
  if (d <= 0) return 0
  if (d < minD) minD = d
  return minD
}

const _guardSample = createPolylineSample()
let _guardBusId = ''
let _guardCurX = 0
let _guardCurZ = 0
let _guardCurYaw = 0
let _guardNextX = 0
let _guardNextY = 0
let _guardNextZ = 0
let _guardNextYaw = 0
let _guardBlocked = false
let _guardHit: Solid | null = null

const _checkBusStepSolid = (solid: Solid): void => {
  if (_guardBlocked || solid.busId === _guardBusId || solid.knock) return
  if (Math.abs(solid.y - _guardNextY) > 3.0) return
  const shw = solid.halfWidth || 0.85
  const shl = solid.halfLength || 2.0
  const nextD = busObbDepth(_guardNextX, _guardNextZ, _guardNextYaw, solid.x, solid.z, solid.yaw, shw, shl)
  if (nextD > 0.02) {
    const curD = busObbDepth(_guardCurX, _guardCurZ, _guardCurYaw, solid.x, solid.z, solid.yaw, shw, shl)
    if (nextD > curD + 1e-4) {
      _guardBlocked = true
      _guardHit = solid
    }
  }
}

function _evalBusStepBlocked(bus: BusAgentState, polyline: BusRoutePolyline, d: number, active: readonly Solid[]): boolean {
  polyline.sample(polyline.wrap(bus.s + d), _guardSample, bus.detour)
  _guardBusId = bus.id
  _guardCurX = bus.pose.x
  _guardCurZ = bus.pose.z
  _guardCurYaw = bus.pose.yaw
  _guardNextX = _guardSample.x
  _guardNextY = _guardSample.y
  _guardNextZ = _guardSample.z
  _guardNextYaw = _guardSample.yaw
  _guardBlocked = false
  _guardHit = null
  visitTrafficSolids(_guardNextX, _guardNextZ, _checkBusStepSolid)
  if (!_guardBlocked) {
    visitTrafficSolids(
      _guardNextX + _guardSample.ux * BUS_HALF_LENGTH_M,
      _guardNextZ + _guardSample.uz * BUS_HALF_LENGTH_M,
      _checkBusStepSolid,
    )
  }
  if (!_guardBlocked && d < 0) {
    visitTrafficSolids(
      _guardNextX - _guardSample.ux * BUS_HALF_LENGTH_M,
      _guardNextZ - _guardSample.uz * BUS_HALF_LENGTH_M,
      _checkBusStepSolid,
    )
  }
  if (!_guardBlocked) {
    for (let i = 0; i < active.length; i++) {
      const s = active[i]
      if (s.busId === bus.id) continue
      _checkBusStepSolid(s)
      if (_guardBlocked) break
    }
  }
  return _guardBlocked
}

/**
 * Post-step 2D OBB anti-overlap clamp for buses (zero heap/closure allocations):
 * keeps `bus.speed` smooth (G7 <= 3.5 m/s²) while ensuring `bus.s` never sweeps into an NPC vehicle or bus (G3 = 0).
 */
export function clampBusStepAgainstTraffic(
  bus: BusAgentState,
  polyline: BusRoutePolyline,
  stepDist: number,
): number {
  if (stepDist <= 1e-4) return stepDist
  _hasCandidateNear = false
  visitTrafficSolids(bus.pose.x, bus.pose.z, _markCandidateNear)
  if (!_hasCandidateNear) {
    visitTrafficSolids(
      bus.pose.x + bus.pose.ux * BUS_HALF_LENGTH_M,
      bus.pose.z + bus.pose.uz * BUS_HALF_LENGTH_M,
      _markCandidateNear,
    )
  }
  const active = getActiveBusSolids()
  if (!_hasCandidateNear && active.length <= 1) return stepDist
  if (!_evalBusStepBlocked(bus, polyline, stepDist, active)) return stepDist
  if (stepDist <= 0.02 || _evalBusStepBlocked(bus, polyline, 0.005, active)) {
    // The probe ahead can miss a vehicle the bus body would swing into on a bend; ask that one to make room too.
    const hit = _guardHit as Solid | null
    if (hit) requestBusYield(bus, hit)
    return 0
  }
  let lo = 0.005
  let hi = stepDist
  for (let it = 0; it < 3; it++) {
    const mid = (lo + hi) * 0.5
    if (_evalBusStepBlocked(bus, polyline, mid, active)) hi = mid
    else lo = mid
  }
  return lo
}

let _rearPedestrian = false
const _checkRearPedestrian = (ped: Solid): void => {
  const dx = ped.x - _guardCurX
  const dz = ped.z - _guardCurZ
  const ux = Math.sin(_guardCurYaw)
  const uz = Math.cos(_guardCurYaw)
  const behind = -(dx * ux + dz * uz) - BUS_HALF_LENGTH_M
  if (behind > -0.5 && behind < 2.5 && Math.abs(dz * ux - dx * uz) < BUS_HALF_WIDTH_M + 0.6) _rearPedestrian = true
}

/** IDOK-780: may the bus roll back by `dist` m (with a metre to spare) without touching anyone? */
export function canBusReverse(bus: BusAgentState, dist: number): boolean {
  if (_evalBusStepBlocked(bus, bus.polyline, -dist - 1, getActiveBusSolids())) return false
  _rearPedestrian = false
  visitTrafficPedestrians(
    bus.pose.x - bus.pose.ux * BUS_HALF_LENGTH_M,
    bus.pose.z - bus.pose.uz * BUS_HALF_LENGTH_M,
    _checkRearPedestrian,
  )
  return !_rearPedestrian
}
