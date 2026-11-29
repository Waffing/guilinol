import type { SignalColor } from '../traffic/signals.ts'
import { BusRoutePolyline, createPolylineSample, type PolylineSample } from './polyline.ts'
import type { BakedBusStop, BusDoorPhase, BusMotionState, BusRouteId } from './types.ts'

export interface TrafficProbePoint {
  x: number
  y: number
  z: number
  ux: number
  uz: number
}

export interface BusScheduleEnv {
  /** Query traffic light color at `(node, laneId)`. Returns null in tour mode or when unsignaled. */
  signalColor?(node: number, laneId: number): SignalColor | null
  /**
   * Returns longitudinal distance (m) to the nearest obstacle ahead of the bus front bumper
   * along its travel direction, or `Infinity` when clear.
   */
  aheadObstacleDistance?(busId: string, pose: TrafficProbePoint): number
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
  /** Latest sampled pose along the polyline (reused every frame, zero GC). */
  readonly pose: PolylineSample
}

/** Kinematic & dwell constants tuned for comfortable real city-bus rhythm. */
export const BUS_ACCEL_MS2 = 1.45
export const BUS_DECEL_COMFORT_MS2 = 1.65
export const BUS_DECEL_BRAKE_MS2 = 3.2
export const BUS_STOP_TOLERANCE_M = 0.25
export const BUS_DWELL_BASE_SEC = 10.0
export const BUS_DWELL_MIN_SEC = 5.5
export const BUS_DWELL_PLAYER_BOARD_GRACE_SEC = 6.5
export const BUS_DOOR_CYCLE_SEC = 1.25
export const BUS_MIN_HEADWAY_GAP_M = 34.0
export const BUS_FOLLOW_SAFE_GAP_M = 11.0
export const BUS_FOLLOW_STOP_GAP_M = 4.2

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
      pose,
    })
  }
  return fleet
}

const _probePoint: TrafficProbePoint = { x: 0, y: 0, z: 0, ux: 0, uz: 1 }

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

      polyline.sample(bus.s, bus.pose)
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

    // Target cruise speed adjusts gently (+/-15%) to converge toward global timetable.
    const scheduleBias = Math.max(-0.14, Math.min(0.16, bus.latenessSec * 0.006))
    let targetSpeed = route.cruiseSpeedMs * (1 + scheduleBias)
    let nextMotion: BusMotionState = 'cruising'
    let turnSig: -1 | 0 | 1 = 0

    // 1. Curve speed moderation based on lookahead curvature.
    const absCurv = Math.abs(bus.pose.curvature)
    if (absCurv > 0.012) {
      const curveCap = Math.max(4.4, Math.sqrt(2.35 / absCurv))
      if (curveCap < targetSpeed) targetSpeed = curveCap
    }

    // 2. Stop approach braking profile: v = sqrt(2 * a * d).
    const isFreshStop = bus.lastDepartedStopIndex !== bus.nextStopIndex
    if (isFreshStop && distToStop < 75) {
      if (distToStop < 36) turnSig = 1 // right indicator pulling into bus bay
      if (distToStop <= BUS_STOP_TOLERANCE_M && bus.speed < 2.4) {
        // Snap smoothly within ±0.25m of exact stop arc length and open doors.
        bus.s = nextStop.s
        bus.speed = 0
        bus.atStopIndex = bus.nextStopIndex
        bus.doorPhase = 'opening'
        // Trim dwell smoothly when behind schedule (down to BUS_DWELL_MIN_SEC), never cutting short player rides abruptly.
        const trimmed = Math.max(
          BUS_DWELL_MIN_SEC,
          BUS_DWELL_BASE_SEC - Math.max(0, bus.latenessSec * 0.14),
        )
        bus.dwellTotal = bus.playerAboard ? Math.max(trimmed, 8.0) : trimmed
        bus.dwellRemaining = bus.dwellTotal
        bus.motion = 'dwelling'
        bus.brakeLight = true
        bus.turnSignal = 1
        polyline.sample(bus.s, bus.pose)
        continue
      }
      const stopBrakeSpeed = Math.sqrt(Math.max(0, 2 * BUS_DECEL_COMFORT_MS2 * Math.max(0, distToStop - 0.08)))
      const approachCap = Math.max(0.75, stopBrakeSpeed)
      if (approachCap < targetSpeed) {
        targetSpeed = approachCap
        nextMotion = 'approaching'
      }
    }

    // 3. Intersection traffic lights (via shared citySignalColor; null in tour mode -> green).
    if (env.signalColor && signals.length > 0) {
      for (let i = 0; i < signals.length; i++) {
        const sig = signals[i]
        const distToLine = polyline.forwardDist(bus.s, sig.stopLineS)
        if (distToLine > 48 || distToLine < 0.2) continue
        const color = env.signalColor(sig.node, sig.laneId)
        if (color === 'red' || (color === 'yellow' && distToLine > 9.0)) {
          const sigCap = distToLine <= 1.2 ? 0 : Math.sqrt(Math.max(0, 2 * 2.1 * (distToLine - 0.5)))
          if (sigCap < targetSpeed) {
            targetSpeed = sigCap
            nextMotion = 'signal_wait'
          }
          break
        }
      }
    }

    // 4. Same-route anti-bunching: yield to bus immediately ahead on this route.
    for (let j = 0; j < fleet.length; j++) {
      if (j === idx) continue
      const gap = polyline.forwardDist(bus.s, fleet[j].s)
      if (gap > 0.1 && gap < BUS_MIN_HEADWAY_GAP_M) {
        const clearGap = gap - 13.5 // 10.5m body + 3m clearance
        const followCap = clearGap <= 0 ? 0 : Math.sqrt(Math.max(0, 2 * 1.9 * clearGap))
        if (followCap < targetSpeed) {
          targetSpeed = followCap
          nextMotion = 'traffic_wait'
        }
      }
    }

    // 5. General street traffic car ahead (read-only probe via visitTrafficSolids).
    if (env.aheadObstacleDistance) {
      _probePoint.x = bus.pose.x
      _probePoint.y = bus.pose.y
      _probePoint.z = bus.pose.z
      _probePoint.ux = bus.pose.ux
      _probePoint.uz = bus.pose.uz
      const obsDist = env.aheadObstacleDistance(bus.id, _probePoint)
      if (obsDist < BUS_FOLLOW_SAFE_GAP_M + 10) {
        const net = obsDist - BUS_FOLLOW_STOP_GAP_M
        const trafficCap = net <= 0 ? 0 : Math.sqrt(Math.max(0, 2 * 2.2 * net))
        if (trafficCap < targetSpeed) {
          targetSpeed = trafficCap
          nextMotion = 'traffic_wait'
        }
      }
    }

    // Integrate speed smoothly.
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

    // Advance arc-length, clamping against overshooting an active target stop.
    let stepDist = bus.speed * clampedDt
    if (isFreshStop && distToStop <= stepDist + BUS_STOP_TOLERANCE_M && distToStop < 12) {
      bus.s = nextStop.s
      bus.speed = 0
      bus.atStopIndex = bus.nextStopIndex
      bus.doorPhase = 'opening'
      const trimmed = Math.max(
        BUS_DWELL_MIN_SEC,
        BUS_DWELL_BASE_SEC - Math.max(0, bus.latenessSec * 0.14),
      )
      bus.dwellTotal = bus.playerAboard ? Math.max(trimmed, 8.0) : trimmed
      bus.dwellRemaining = bus.dwellTotal
      bus.motion = 'dwelling'
      bus.brakeLight = true
      bus.turnSignal = 1
      polyline.sample(bus.s, bus.pose)
      continue
    }

    bus.s = polyline.wrap(bus.s + stepDist)
    bus.motion = nextMotion
    bus.turnSignal = turnSig
    const moved = polyline.forwardDist(prevS, bus.s)
    // Wheel radius ~0.48m
    bus.wheelSpin = (bus.wheelSpin + moved / 0.48) % (Math.PI * 2)

    polyline.sample(bus.s, bus.pose)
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
