import type { SignalColor } from '../traffic/signals.ts'
import type { Solid } from '../traffic/contact.ts'
import { busObbDepth, canBusReverse, clampBusStepAgainstTraffic } from './collision.ts'
import { planBusDetour, type BusGroundAt, type BusSurfaceAt } from './detour.ts'
import { BusRoutePolyline, createPolylineSample, type BusDetour, type PolylineSample } from './polyline.ts'
import { BUS_HALF_LENGTH_M, type BakedBusStop, type BusDoorPhase, type BusMotionState, type BusRouteId } from './types.ts'

export interface TrafficProbePoint {
  x: number
  y: number
  z: number
  ux: number
  uz: number
}

export interface BusScheduleEnv {
  /** Drawn street surface, so that a detour keeps to the carriageway. */
  surfaceAt?: BusSurfaceAt
  groundAt?: BusGroundAt
  /** Query traffic light color at `(node, laneId)`. Returns null in tour mode or when unsignaled. */
  signalColor?(node: number, laneId: number): SignalColor | null
  /**
   * Returns longitudinal distance (m) to the nearest obstacle ahead of the bus front bumper
   * along its travel direction, or `Infinity` when clear.
   */
  aheadObstacleDistance?(busId: string, pose: TrafficProbePoint, bus?: BusAgentState): number
  /**
   * Returns true if the exit lane beyond signal `nodeS` is backed up (Don't Block the Box).
   */
  isJunctionExitBlocked?(busId: string, polyline: BusRoutePolyline, nodeS: number): boolean
  /** IDOK-811: false = nobody is anywhere near this bus, so it just follows the timetable. Absent = simulate every bus. */
  isNearPlayer?(bus: BusAgentState): boolean
}

/** IDOK-811: refresh the pose of a coasting bus this often (s); nobody sees it, only the distance check needs it. */
const BUS_COAST_REFRESH_SEC = 0.5

/** Put a bus nobody is near on its timetable position. Every client computes the same place for it. */
function coast(bus: BusAgentState, dt: number, epochSec: number): void {
  bus.coastSec = (bus.coastSec ?? BUS_COAST_REFRESH_SEC) + dt
  if (bus.coasting && bus.coastSec < BUS_COAST_REFRESH_SEC) return
  bus.coastSec = 0
  bus.coasting = true
  bus.s = scheduledBusS(bus.polyline, bus.slotIndex, epochSec)
  bus.speed = bus.polyline.route.cruiseSpeedMs * 0.7
  bus.motion = 'cruising'
  bus.atStopIndex = -1
  bus.lastDepartedStopIndex = -1
  bus.nextStopIndex = bus.polyline.nextStopIndex(bus.s, 0.5)
  bus.doorPhase = 'closed'
  bus.frontDoorOpen = 0
  bus.rearDoorOpen = 0
  bus.committedSignalNode = -1
  bus.trafficStuckSec = 0
  bus.reversedM = 0
  bus.bellRung = false
  bus.makeRoom = false
  bus.detour = undefined
  bus.unattended = undefined
  bus.polyline.sample(bus.s, bus.pose)
}

export interface BusAgentState {
  readonly id: string
  readonly routeId: BusRouteId
  readonly slotIndex: number
  readonly polyline: BusRoutePolyline
  /** Continuous wrapped arc-length coordinate along route (m). */
  s: number
  /** Current forward speed (m/s). */
  speed: number
  /** Motion state for telemetry & audio/visuals. */
  motion: BusMotionState
  /** Front wheel visual steer angle (rad, clamped ±0.42). */
  steer: number
  /** Cumulative wheel rotation angle (rad). */
  wheelSpin: number
  /** Brake light indicator. */
  brakeLight: boolean
  /** -1 left, 0 off, +1 right turn/pull-in signal. */
  turnSignal: -1 | 0 | 1
  /** Door animation state. */
  doorPhase: BusDoorPhase
  frontDoorOpen: number
  rearDoorOpen: number
  /** Index into `route.stops` of the stop currently dwelling at, or -1 if moving. */
  atStopIndex: number
  /** Index into `route.stops` of the next upcoming stop. */
  nextStopIndex: number
  /** Remaining dwell seconds at the current stop. */
  dwellRemaining: number
  /** Scheduled nominal dwell duration at current stop. */
  dwellTotal: number
  /** Minimum arc-length clearance before re-triggering the same stop. */
  lastDepartedStopIndex: number
  /** Whether a passenger aboard pressed the stop bell for the next stop. */
  bellRung: boolean
  /** Whether player is currently riding this bus (prevents aggressive teleport resync). */
  playerAboard: boolean
  /** Accumulated schedule offset relative to nominal global clock (s; >0 means late). */
  latenessSec: number
  /** Signal node ID the bus has already committed to cross (past stop line or yellow dilemma zone), or -1. */
  committedSignalNode: number
  /** IDOK-753: seconds this bus has stood still in `traffic_wait` (0 while moving or waiting for anything else). */
  trafficStuckSec?: number
  /** IDOK-802: another bus goes first but cannot get past this one: roll back a little. */
  makeRoom?: boolean
  /** IDOK-780: the vehicle without a driver the probe ahead found in the lane, the way round it, and the replan timer. */
  unattended?: Solid
  detour?: BusDetour
  detourRetrySec?: number
  /** IDOK-811: following the timetable because nobody is near. */
  coasting?: boolean
  coastSec?: number
  /** Metres currently rolled back behind the furthest point reached. */
  reversedM?: number
  /** Latest sampled pose along the polyline (reused every frame, zero GC). */
  readonly pose: PolylineSample
}

/** Kinematic & dwell constants tuned for comfortable real city-bus rhythm (G7 <= 3.5 m/s²). */
export const BUS_ACCEL_MS2 = 1.45
export const BUS_DECEL_COMFORT_MS2 = 1.65
export const BUS_DECEL_BRAKE_MS2 = 3.1
export const BUS_MAX_DECEL_MS2 = 3.4
export const BUS_STOP_TOLERANCE_M = 0.25
export const BUS_DWELL_BASE_SEC = 10.0
export const BUS_DWELL_MIN_SEC = 5.5
export const BUS_DWELL_HOLD_MAX_EXTRA_SEC = 25.0
export const BUS_DWELL_PLAYER_BOARD_GRACE_SEC = 6.5
export const BUS_DOOR_CYCLE_SEC = 1.25
export const BUS_MIN_HEADWAY_GAP_M = 34.0
export const BUS_FOLLOW_SAFE_GAP_M = 11.0
export const BUS_FOLLOW_STOP_GAP_M = 3.2
/** IDOK-780: distance kept to a vehicle without a driver: room for the 10.5 m body to swing out past it. */
export const BUS_UNATTENDED_GAP_M = 9
export const BUS_DETOUR_SPEED_MS = 4.2
/** Below the 8 m of backward travel the multiplayer server lets a rider make. */
export const BUS_REVERSE_MAX_M = 6
const BUS_REVERSE_SPEED_MS = 1
const BUS_REVERSE_AFTER_SEC = 2

/** Compute nominal loop duration (seconds) matching `busCount * headwaySec`. */
export function nominalLoopDurationSec(route: { headwaySec: number; busCount: number }): number {
  return Math.max(60, route.headwaySec * route.busCount)
}

/**
 * Deterministic scheduled arc-length `s` for slot `slotIndex` at global clock `epochSec`.
 * Guarantees every client starts buses in consistent positions along the 24h loop.
 */
export function scheduledBusS(
  polyline: BusRoutePolyline,
  slotIndex: number,
  epochSec: number,
): number {
  const { headwaySec, busCount, totalLength } = polyline.route
  const loopSec = nominalLoopDurationSec(polyline.route)
  const effectiveSpeed = totalLength / loopSec
  const phaseSec = (epochSec + slotIndex * headwaySec) % loopSec
  const normalized = phaseSec < 0 ? phaseSec + loopSec : phaseSec
  return polyline.wrap(normalized * effectiveSpeed)
}

/** Create deterministic fleet for one route synced to `epochSec`. */
export function createRouteFleet(
  polyline: BusRoutePolyline,
  epochSec: number,
): BusAgentState[] {
  const count = polyline.route.busCount
  const fleet: BusAgentState[] = []
  for (let i = 0; i < count; i++) {
    const startS = scheduledBusS(polyline, i, epochSec)
    const pose = createPolylineSample()
    polyline.sample(startS, pose)
    const nextIdx = polyline.nextStopIndex(startS, 0.5)
    fleet.push({
      id: `bus-${polyline.route.id}-${i}`,
      routeId: polyline.route.id,
      slotIndex: i,
      polyline,
      s: startS,
      speed: polyline.route.cruiseSpeedMs * 0.7,
      motion: 'cruising',
      steer: 0,
      wheelSpin: 0,
      brakeLight: false,
      turnSignal: 0,
      doorPhase: 'closed',
      frontDoorOpen: 0,
      rearDoorOpen: 0,
      atStopIndex: -1,
      nextStopIndex: nextIdx,
      dwellRemaining: 0,
      dwellTotal: BUS_DWELL_BASE_SEC,
      lastDepartedStopIndex: -1,
      bellRung: false,
      playerAboard: false,
      latenessSec: 0,
      committedSignalNode: -1,
      pose,
    })
  }
  return fleet
}

const _probePoint: TrafficProbePoint = { x: 0, y: 0, z: 0, ux: 0, uz: 1 }

function computeStopDwell(
  bus: BusAgentState,
  fleetLen: number,
  minGapAhead: number,
  idealSpacing: number,
  avgSpeed: number,
): number {
  if (fleetLen >= 2) {
    if (minGapAhead < 0.82 * idealSpacing) {
      const deficitSec = (0.85 * idealSpacing - minGapAhead) / Math.max(3.5, avgSpeed)
      const holdCap = bus.playerAboard ? 6.0 : BUS_DWELL_HOLD_MAX_EXTRA_SEC
      const extra = Math.min(holdCap, deficitSec * 0.55)
      return BUS_DWELL_BASE_SEC + extra
    }
    if (minGapAhead > 1.15 * idealSpacing) {
      const surplusSec = (minGapAhead - idealSpacing) / Math.max(3.5, avgSpeed)
      const trimmed = Math.max(BUS_DWELL_MIN_SEC, BUS_DWELL_BASE_SEC - surplusSec * 0.35)
      return bus.playerAboard ? Math.max(trimmed, 8.0) : trimmed
    }
  }
  const trimmed = Math.max(
    BUS_DWELL_MIN_SEC,
    BUS_DWELL_BASE_SEC - Math.max(0, bus.latenessSec * 0.14),
  )
  return bus.playerAboard ? Math.max(trimmed, 8.0) : trimmed
}

/**
 * Step a single route's bus fleet forward by `dt` seconds (zero per-frame heap allocations).
 * Enforces:
 *  - Accurate platform stops (longitudinal error <= 0.25m, well within ±0.3m redline)
 *  - Smooth deceleration into corners, stops, red lights, and traffic ahead
 *  - Automatic schedule catch-up by trimming dwell down to 5.5s when delayed by signals
 *  - Anti-bunching spacing between consecutive buses on the same route
 */
export function stepRouteFleet(
  fleet: readonly BusAgentState[],
  dt: number,
  epochSec: number,
  env: BusScheduleEnv = {},
): void {
  const clampedDt = dt > 0 ? (dt > 0.1 ? 0.1 : dt) : 0
  if (clampedDt <= 0 || fleet.length === 0) return

  const polyline = fleet[0].polyline
  const route = polyline.route
  const stops = route.stops
  const signals = route.signals
  const loopSec = nominalLoopDurationSec(route)
  const avgSpeed = route.totalLength / loopSec

  for (let idx = 0; idx < fleet.length; idx++) {
    const bus = fleet[idx]
    if (env.isNearPlayer && !env.isNearPlayer(bus)) {
      coast(bus, clampedDt, epochSec)
      continue
    }
    bus.coasting = false
    const prevS = bus.s

    // Measure lateness relative to global timetable (positive = behind schedule).
    const idealS = scheduledBusS(polyline, bus.slotIndex, epochSec)
    const diffAhead = polyline.signedDist(bus.s, idealS)
    bus.latenessSec = diffAhead / Math.max(2, avgSpeed)

    // --- State 1: Dwelling at a bus stop ---
    if (bus.atStopIndex >= 0) {
      bus.speed = 0
      bus.motion = 'dwelling'
      bus.brakeLight = true
      bus.turnSignal = bus.dwellRemaining < 2.2 ? -1 : 1

      if (bus.doorPhase === 'opening') {
        bus.frontDoorOpen = Math.min(1, bus.frontDoorOpen + clampedDt / BUS_DOOR_CYCLE_SEC)
        bus.rearDoorOpen = Math.min(1, bus.rearDoorOpen + clampedDt / BUS_DOOR_CYCLE_SEC)
        if (bus.frontDoorOpen >= 1) bus.doorPhase = 'open'
      } else if (bus.doorPhase === 'open') {
        bus.dwellRemaining -= clampedDt
        if (bus.dwellRemaining <= 0) {
          bus.doorPhase = 'closing'
        }
      } else if (bus.doorPhase === 'closing') {
        bus.frontDoorOpen = Math.max(0, bus.frontDoorOpen - clampedDt / BUS_DOOR_CYCLE_SEC)
        bus.rearDoorOpen = Math.max(0, bus.rearDoorOpen - clampedDt / BUS_DOOR_CYCLE_SEC)
        if (bus.frontDoorOpen <= 0) {
          bus.doorPhase = 'closed'
          bus.lastDepartedStopIndex = bus.atStopIndex
          bus.nextStopIndex = (bus.atStopIndex + 1) % stops.length
          bus.atStopIndex = -1
          bus.bellRung = false
          bus.motion = 'cruising'
        }
      } else {
        bus.doorPhase = 'opening'
      }

      polyline.sample(bus.s, bus.pose, bus.detour)
      bus.steer = 0
      continue
    }

    // Ensure doors stay fully closed while moving.
    bus.doorPhase = 'closed'
    bus.frontDoorOpen = 0
    bus.rearDoorOpen = 0

    // --- State 2: Moving along route ---
    // Compute distance to upcoming stop.
    const nextStop = stops[bus.nextStopIndex]
    let distToStop = polyline.forwardDist(bus.s, nextStop.s)
    // Clear departure latch once bus has moved 25m past the previous stop.
    if (bus.lastDepartedStopIndex >= 0) {
      const sinceDepart = polyline.forwardDist(stops[bus.lastDepartedStopIndex].s, bus.s)
      if (sinceDepart > 25 && sinceDepart < route.totalLength * 0.5) {
        bus.lastDepartedStopIndex = -1
      }
    }

    // Compute forward & backward spacing to adjacent buses on this route for anti-bunching headway control.
    const idealSpacing = fleet.length >= 2 ? route.totalLength / fleet.length : route.totalLength
    let minGapAhead = route.totalLength
    let minGapBehind = route.totalLength
    if (fleet.length >= 2) {
      for (let j = 0; j < fleet.length; j++) {
        if (j === idx) continue
        const dFwd = polyline.forwardDist(bus.s, fleet[j].s)
        const dBwd = polyline.forwardDist(fleet[j].s, bus.s)
        if (dFwd > 0.05 && dFwd < minGapAhead) minGapAhead = dFwd
        if (dBwd > 0.05 && dBwd < minGapBehind) minGapBehind = dBwd
      }
    }

    // Target cruise speed: cooperative two-way headway equalization when >=2 buses, timetable bias when solo.
    let speedBias: number
    if (fleet.length >= 2) {
      const spacingRatio = (minGapAhead - minGapBehind) / idealSpacing
      const spacingBias = Math.max(-0.22, Math.min(0.22, spacingRatio * 0.32))
      const timetableBias =
        fleet.length === route.busCount
          ? Math.max(-0.08, Math.min(0.08, bus.latenessSec * 0.003))
          : 0
      speedBias = Math.max(-0.22, Math.min(0.22, spacingBias + timetableBias))
    } else {
      speedBias = Math.max(-0.14, Math.min(0.16, bus.latenessSec * 0.006))
    }
    let targetSpeed = route.cruiseSpeedMs * (1 + speedBias)
    let nextMotion: BusMotionState = 'cruising'
    let turnSig: -1 | 0 | 1 = 0

    // 1. Curve speed moderation based on lookahead curvature.
    const absCurv = Math.abs(bus.pose.curvature)
    if (absCurv > 0.012) {
      const curveCap = Math.max(4.4, Math.sqrt(2.35 / absCurv))
      if (curveCap < targetSpeed) targetSpeed = curveCap
    }

    // 2. Stop approach braking profile: v = sqrt(2 * a * d), ensuring G7 decel <= 3.5 m/s².
    const isFreshStop = bus.lastDepartedStopIndex !== bus.nextStopIndex
    if (isFreshStop && distToStop < 75) {
      if (distToStop < 36) turnSig = 1 // right indicator pulling into bus bay
      if (distToStop <= BUS_STOP_TOLERANCE_M && bus.speed <= BUS_MAX_DECEL_MS2 * clampedDt) {
        bus.s = nextStop.s
        bus.speed = 0
        bus.atStopIndex = bus.nextStopIndex
        bus.doorPhase = 'opening'
        bus.dwellTotal = computeStopDwell(bus, fleet.length, minGapAhead, idealSpacing, avgSpeed)
        bus.dwellRemaining = bus.dwellTotal
        bus.motion = 'dwelling'
        bus.brakeLight = true
        bus.turnSignal = 1
        polyline.sample(bus.s, bus.pose, bus.detour)
        continue
      }
      const stopBrakeSpeed = Math.sqrt(Math.max(0, 2 * BUS_DECEL_COMFORT_MS2 * Math.max(0, distToStop - 0.20)))
      const creepFloor = distToStop <= BUS_STOP_TOLERANCE_M ? 0 : distToStop < 1.5 ? 0.12 : 0.45
      const approachCap = Math.max(creepFloor, stopBrakeSpeed)
      if (approachCap < targetSpeed) {
        targetSpeed = approachCap
        nextMotion = 'approaching'
      }
    }

    // 3. Intersection traffic lights: front-bumper stop line, committed clearance, yellow dilemma zone, Don't Block the Box.
    const frontS = polyline.wrap(bus.s + BUS_HALF_LENGTH_M)
    if (bus.committedSignalNode >= 0) {
      let stillNearCommitted = false
      for (let i = 0; i < signals.length; i++) {
        // An out-and-back line passes the same junction twice, so the node can be listed more than once.
        if (signals[i].node === bus.committedSignalNode) {
          const dLine = polyline.signedDist(frontS, signals[i].stopLineS)
          if (dLine > -38 && dLine < 40) stillNearCommitted = true
        }
      }
      if (!stillNearCommitted) bus.committedSignalNode = -1
    }

    if (env.signalColor && signals.length > 0) {
      for (let i = 0; i < signals.length; i++) {
        const sig = signals[i]
        // Signed distance from bus FRONT BUMPER to painted stop line (>0 = behind line, <=0 = crossed line)
        const distToLine = polyline.signedDist(frontS, sig.stopLineS)
        if (distToLine > 65 || distToLine < -35) continue

        // Once front bumper has crossed stop line, latch committed and clear the junction without re-judging lights!
        if (distToLine <= -0.05) {
          bus.committedSignalNode = sig.node
          continue
        }
        if (bus.committedSignalNode === sig.node) continue

        const color = env.signalColor(sig.node, sig.laneId)
        if (color === null) continue

        let mustStopAtLine = false
        if (color === 'red') {
          mustStopAtLine = true
        } else if (color === 'yellow') {
          // Physical dilemma zone: stop if achievable at comfortable <= 2.5 m/s² decel, else commit and clear!
          const minStopDist = (bus.speed * bus.speed) / (2 * 2.5) + 0.45
          if (distToLine < minStopDist && bus.speed > 2.0) {
            bus.committedSignalNode = sig.node
          } else {
            mustStopAtLine = true
          }
        } else if (
          color === 'green' &&
          distToLine <= 28 &&
          env.isJunctionExitBlocked?.(bus.id, polyline, sig.s)
        ) {
          // Don't Block the Box: hold behind stop line even on green if exit lane has no room for bus chassis.
          mustStopAtLine = true
        }

        if (mustStopAtLine) {
          const stopBuffer = 0.45
          const rem = Math.max(0, distToLine - stopBuffer)
          const sigCap = rem <= 0.08 ? 0 : Math.sqrt(2 * 2.15 * rem)
          if (sigCap < targetSpeed) {
            targetSpeed = sigCap
            nextMotion = 'signal_wait'
          }
          break
        }
      }
    }

    // 4. Same-route physical spacing: yield smoothly to bus immediately ahead on this route.
    if (minGapAhead < BUS_MIN_HEADWAY_GAP_M) {
      const clearGap = minGapAhead - (BUS_HALF_LENGTH_M * 2 + 3.0)
      const followCap = clearGap <= 0.05 ? 0 : Math.sqrt(2 * 2.0 * clearGap)
      if (followCap < targetSpeed) {
        targetSpeed = followCap
        nextMotion = 'traffic_wait'
      }
    }

    if (bus.detour) {
      const { s0, ramp, hold, out } = bus.detour
      if (polyline.signedDist(s0, bus.s) > ramp + hold + out + 3) bus.detour = undefined
      else {
        if (targetSpeed > BUS_DETOUR_SPEED_MS) targetSpeed = BUS_DETOUR_SPEED_MS
        const rel = polyline.signedDist(s0, bus.s)
        const side = bus.detour.shift < bus.detour.from ? -1 : 1
        if (rel < ramp) turnSig = side
        else if (rel > ramp + hold - 4) turnSig = bus.detour.shift < 0 ? 1 : -1
      }
    }

    // 5. General street traffic & crosswalk pedestrians ahead (OBB + TTC probe).
    if (env.aheadObstacleDistance) {
      _probePoint.x = bus.pose.x
      _probePoint.y = bus.pose.y
      _probePoint.z = bus.pose.z
      _probePoint.ux = bus.pose.ux
      _probePoint.uz = bus.pose.uz
      let obsDist = env.aheadObstacleDistance(bus.id, _probePoint, bus)
      bus.detourRetrySec = Math.max(0, (bus.detourRetrySec ?? 0) - clampedDt)
      if (bus.unattended && bus.detourRetrySec <= 0) {
        bus.detourRetrySec = 0.4
        const detour = planBusDetour(bus, bus.unattended, busObbDepth, env.surfaceAt, env.groundAt)
        if (detour) {
          bus.detour = detour
          obsDist = env.aheadObstacleDistance(bus.id, _probePoint, bus)
        }
      }
      const beforeStop = isFreshStop && distToStop < obsDist
      const stopGap = bus.unattended && !beforeStop ? BUS_UNATTENDED_GAP_M : BUS_FOLLOW_STOP_GAP_M
      // Too close to swing out: roll back a little, like a driver would.
      if (
        (bus.makeRoom || (bus.unattended && !beforeStop && obsDist < BUS_UNATTENDED_GAP_M)) && bus.speed < 0.05 &&
        (bus.trafficStuckSec ?? 0) > BUS_REVERSE_AFTER_SEC && (bus.reversedM ?? 0) < BUS_REVERSE_MAX_M
      ) {
        const back = BUS_REVERSE_SPEED_MS * clampedDt
        if (canBusReverse(bus, back)) {
          bus.s = polyline.wrap(bus.s - back)
          bus.reversedM = (bus.reversedM ?? 0) + back
          bus.trafficStuckSec = (bus.trafficStuckSec ?? 0) + clampedDt
          bus.speed = 0
          bus.motion = 'traffic_wait'
          bus.brakeLight = false
          bus.wheelSpin = (bus.wheelSpin - back / 0.48) % (Math.PI * 2)
          polyline.sample(bus.s, bus.pose, bus.detour)
          continue
        }
      }
      if (obsDist < BUS_FOLLOW_SAFE_GAP_M + 18) {
        const net = obsDist - stopGap
        const trafficCap = net <= 0.05 ? 0 : Math.sqrt(2 * 2.2 * net)
        if (trafficCap < targetSpeed) {
          targetSpeed = trafficCap
          nextMotion = 'traffic_wait'
        }
      }
    }

    // Integrate speed smoothly with strict G7 deceleration cap (<= 3.4 m/s²).
    const prevSpeed = bus.speed
    if (bus.speed < targetSpeed) {
      bus.speed = Math.min(targetSpeed, bus.speed + BUS_ACCEL_MS2 * clampedDt)
      bus.brakeLight = false
    } else if (bus.speed > targetSpeed) {
      const decel = nextMotion === 'traffic_wait' || nextMotion === 'signal_wait'
        ? BUS_DECEL_BRAKE_MS2
        : BUS_DECEL_COMFORT_MS2
      bus.speed = Math.max(targetSpeed, bus.speed - decel * clampedDt)
      bus.brakeLight = prevSpeed - bus.speed > 0.02 || bus.speed < 0.25
    } else {
      bus.brakeLight = bus.speed < 0.2
    }

    // Advance arc-length, clamping against overshooting an active target stop without exceeding G7 decel.
    let stepDist = bus.speed * clampedDt
    if (isFreshStop && distToStop < 6 && stepDist + 0.02 >= distToStop) {
      const snapSafe = clampBusStepAgainstTraffic(bus, polyline, distToStop)
      if (prevSpeed <= BUS_MAX_DECEL_MS2 * clampedDt && snapSafe + 0.02 >= distToStop) {
        bus.s = nextStop.s
        bus.speed = 0
        bus.atStopIndex = bus.nextStopIndex
        bus.doorPhase = 'opening'
        bus.dwellTotal = computeStopDwell(bus, fleet.length, minGapAhead, idealSpacing, avgSpeed)
        bus.dwellRemaining = bus.dwellTotal
        bus.motion = 'dwelling'
        bus.brakeLight = true
        bus.turnSignal = 1
        polyline.sample(bus.s, bus.pose, bus.detour)
        continue
      }
      // Decelerate smoothly right up to the stop marker without overshooting or slamming speed in 1 tick
      bus.speed = Math.max(0.05, prevSpeed - BUS_DECEL_BRAKE_MS2 * clampedDt)
      stepDist = Math.min(bus.speed * clampedDt, Math.max(0, distToStop - 0.03))
    }

    stepDist = clampBusStepAgainstTraffic(bus, polyline, stepDist)
    bus.s = polyline.wrap(bus.s + stepDist)
    bus.motion = nextMotion
    bus.turnSignal = turnSig
    const moved = polyline.forwardDist(prevS, bus.s)
    // Held up by street traffic: braking for it, or wanting to move while the step guard keeps the body off it.
    const heldByTraffic = nextMotion === 'traffic_wait' || (targetSpeed > 0.3 && stepDist < 0.005)
    bus.trafficStuckSec = heldByTraffic && moved < 0.02 ? (bus.trafficStuckSec ?? 0) + clampedDt : 0
    if (bus.reversedM) bus.reversedM = Math.max(0, bus.reversedM - moved)
    // Wheel radius ~0.48m
    bus.wheelSpin = (bus.wheelSpin + moved / 0.48) % (Math.PI * 2)

    polyline.sample(bus.s, bus.pose, bus.detour)
    const rawSteer = Math.max(-0.42, Math.min(0.42, -bus.pose.curvature * 5.8))
    bus.steer += (rawSteer - bus.steer) * Math.min(1, clampedDt * 8)

    // Keep nextStopIndex synced if bus somehow skipped or initialized near boundary.
    if (polyline.forwardDist(bus.s, stops[bus.nextStopIndex].s) > route.totalLength - 4 && bus.lastDepartedStopIndex === bus.nextStopIndex) {
      bus.nextStopIndex = (bus.nextStopIndex + 1) % stops.length
    }
  }
}

/** Estimate arrival time (seconds) for the nearest approaching/dwelling bus of `fleet` to `stopIndex`. */
export function estimateStopEtaSec(
  fleet: readonly BusAgentState[],
  stopIndex: number,
): { etaSec: number; bus: BusAgentState | null; dwellingHere: boolean } {
  if (fleet.length === 0) return { etaSec: Infinity, bus: null, dwellingHere: false }
  const polyline = fleet[0].polyline
  const stop = polyline.route.stops[stopIndex]
  if (!stop) return { etaSec: Infinity, bus: null, dwellingHere: false }

  const effectiveSpeed = Math.max(4.0, polyline.route.cruiseSpeedMs * 0.72)
  let bestEta = Infinity
  let bestBus: BusAgentState | null = null
  let dwellingHere = false

  for (let i = 0; i < fleet.length; i++) {
    const b = fleet[i]
    if (b.atStopIndex === stopIndex && b.doorPhase !== 'closing') {
      return { etaSec: 0, bus: b, dwellingHere: true }
    }
    const d = polyline.forwardDist(b.s, stop.s)
    // Add intermediate dwell estimate (~8s per intervening stop)
    let interStops = 0
    for (let k = 0; k < polyline.route.stops.length; k++) {
      if (k === stopIndex) continue
      const dk = polyline.forwardDist(b.s, polyline.route.stops[k].s)
      if (dk > 2 && dk < d - 2) interStops++
    }
    const eta = d / effectiveSpeed + interStops * 8 + (b.atStopIndex >= 0 ? b.dwellRemaining : 0)
    if (eta < bestEta) {
      bestEta = eta
      bestBus = b
    }
  }
  return { etaSec: Math.max(0, Math.round(bestEta)), bus: bestBus, dwellingHere }
}

/** Convenience: get current stop spec if dwelling, else the upcoming stop spec. */
export function currentOrNextStop(bus: BusAgentState): BakedBusStop {
  const stops = bus.polyline.route.stops
  return bus.atStopIndex >= 0 ? stops[bus.atStopIndex] : stops[bus.nextStopIndex]
}
