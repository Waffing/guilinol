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

import { curbside, visitTrafficSolids, type Solid } from '../traffic/contact.ts'
import type { BusAgentState, TrafficProbePoint } from './schedule.ts'
import { BUS_HALF_LENGTH_M, BUS_HALF_WIDTH_M, BUS_HEIGHT_M } from './types.ts'

export interface BusSolidEntry {
  readonly busId: string
  readonly solid: Solid
  curbRemove: (() => void) | null
  lastCurbX: number
  lastCurbZ: number
}

const busEntries = new Map<string, BusSolidEntry>()
let exemptBusId: string | null = null

export function setExemptBusCollision(busId: string | null): void {
  exemptBusId = busId
}

/** Update or register collision solid for a bus instance (zero per-frame allocations in cruise). */
export function syncBusSolid(bus: BusAgentState, groundY: number): void {
  let entry = busEntries.get(bus.id)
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
      },
      curbRemove: null,
      lastCurbX: NaN,
      lastCurbZ: NaN,
    }
    busEntries.set(bus.id, entry)
  } else {
    entry.solid.x = bus.pose.x
    entry.solid.y = groundY
    entry.solid.z = bus.pose.z
    entry.solid.yaw = bus.pose.yaw
  }

  // Register in `curbside` only while stationary (dwelling at stop or holding at red light)
  // so NPC cars yield/merge cleanly around stopped buses without causing moving gridlocks.
  const stopped = bus.speed < 0.25 && (bus.motion === 'dwelling' || bus.motion === 'signal_wait')
  if (stopped) {
    const movedSinceReg =
      !entry.curbRemove ||
      Math.hypot(entry.solid.x - entry.lastCurbX, entry.solid.z - entry.lastCurbZ) > 0.6
    if (movedSinceReg) {
      entry.curbRemove?.()
      entry.curbRemove = curbside.add(entry.solid)
      entry.lastCurbX = entry.solid.x
      entry.lastCurbZ = entry.solid.z
    }
  } else if (entry.curbRemove) {
    entry.curbRemove()
    entry.curbRemove = null
    entry.lastCurbX = NaN
    entry.lastCurbZ = NaN
  }
}

/** Unregister all bus solids on cleanup/dispose. */
export function clearBusSolids(): void {
  for (const entry of busEntries.values()) {
    entry.curbRemove?.()
  }
  busEntries.clear()
  exemptBusId = null
}

/**
 * Extra solid visitor passed into `walk/index.ts` so players cannot clip through buses
 * in both `tour` and `solo` modes, while staying exempt from the bus they are boarding/riding.
 */
export function visitBusSolids(x: number, z: number, callback: (solid: Solid) => void): void {
  for (const entry of busEntries.values()) {
    if (entry.busId === exemptBusId) continue
    const s = entry.solid
    const dx = s.x - x
    const dz = s.z - z
    if (dx * dx + dz * dz > 196) continue // 14m quick reject
    callback(s)
  }
}

/**
 * Read-only forward obstacle distance from a bus front bumper along `(ux, uz)`.
 * Checks both general street traffic (`visitTrafficSolids`) and other active buses.
 * Never mutates `solid.holdUntil` so ahead vehicles never freeze in a mutual standoff.
 */
export function probeAheadTrafficDistance(busId: string, pose: TrafficProbePoint): number {
  let minGap = Infinity
  const lookAhead = 22
  const frontX = pose.x + pose.ux * BUS_HALF_LENGTH_M
  const frontZ = pose.z + pose.uz * BUS_HALF_LENGTH_M
  const rx = -pose.uz
  const rz = pose.ux

  const inspect = (solid: Solid) => {
    if (Math.abs(solid.y - pose.y) > 3.2) return
    const dx = solid.x - frontX
    const dz = solid.z - frontZ
    const along = dx * pose.ux + dz * pose.uz
    if (along <= -1.0 || along > lookAhead + solid.halfLength) return
    const lateral = Math.abs(dx * rx + dz * rz)
    // Only yield to vehicles overlapping our lane corridor (~1.45m half-width tolerance).
    if (lateral > 1.25 + solid.halfWidth * 0.65) return
    // Ignore opposite-direction cars passing closely on narrow roads.
    const solidUx = Math.sin(solid.yaw)
    const solidUz = Math.cos(solid.yaw)
    const headingDot = solidUx * pose.ux + solidUz * pose.uz
    if (headingDot < -0.35) return
    const gap = Math.max(0, along - solid.halfLength)
    if (gap < minGap) minGap = gap
  }

  // Probe 2 points ahead along our corridor via read-only street traffic grid.
  const midX = frontX + pose.ux * 7.5
  const midZ = frontZ + pose.uz * 7.5
  const farX = frontX + pose.ux * 16.0
  const farZ = frontZ + pose.uz * 16.0
  visitTrafficSolids(midX, midZ, inspect)
  visitTrafficSolids(farX, farZ, inspect)

  // Also check other active buses (e.g. Route 2 and Route 11 sharing Zhongshan Middle Rd).
  for (const entry of busEntries.values()) {
    if (entry.busId === busId) continue
    inspect(entry.solid)
  }

  return minGap
}
