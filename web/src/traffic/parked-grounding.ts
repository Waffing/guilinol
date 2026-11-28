// IDOK-595 — ground curbside parked cars on the actual road surface (drawn carriageway & collider)
// and align their wheels to road slopes, using the same budgeted settle/recheck pattern as
// `parking-bays.ts`. Pure TypeScript: no Three.js, no DOM — unit-tested directly in Node.
import type {Solid} from './contact'
import type {DrawnGroundAt} from './drawn-ground'
import type {GroundAt} from './parking-bays'
import type {SurfaceAt} from './signal-approach'

export type ParkedWheel = {readonly x: number; readonly y: number; readonly z: number}
export type ParkedGroundSource = 'baked' | 'collider' | 'drawn'

export type ParkedCarItem<V = unknown> = {
  slot: number
  variant: V
  wheels: readonly ParkedWheel[]
  x: number
  bakedY: number
  z: number
  yaw: number
  solid: Solid
}

export type ParkedGroundProbe = {
  total: number
  grounded: number
  settled: number
  waiting: number
  samples: number
  cars: {
    key: string
    x: number
    z: number
    bakedY: number
    y: number
    pitch: number
    roll: number
    source: ParkedGroundSource
    settled: boolean
  }[]
}

const SURFACE_ROAD = 0
/** Parked cars further from the focus than this stay at their baked height until approached. */
const GROUND_RADIUS = 120
/** Parked cars checked per frame (up to 5 surface samples each: centre + 4 wheels). */
const LOOKS_PER_FRAME = 4
const SCAN_PER_FRAME = 256
const RETRY = 1.5
const BUCKET_RETRY = .1
const RECHECK = 1
/** See `parking-bays.ts`: a tile's road collider arrives after its terrain, so one reading is not trusted. */
const SETTLE_LOOKS = 3
const SETTLED_RECHECK = 8
/** Rejects decks/overpasses far above or tunnel pits below the baked road height. */
const HEIGHT_BAND = .75
const WRONG_SURFACE_LOOKS = 6
const WRONG_SURFACE_RETRY = 30
/** A collider reading this far above the drawn carriageway layer means a landmark or bridge deck sits over it. */
const DECK_OVER_DRAWN = .05
const SAME_HEIGHT = .004
const SAME_ANGLE = .004
/** Maximum deviation of an individual wheel sample from the car centre before it is treated as an outlier. */
const MAX_WHEEL_DELTA = .35
/** Off-road wheels (kerb-side overhang onto sidewalk/verge) are ignored if they step away from the centre height. */
const OFF_ROAD_WHEEL_TOL = .04
/** Rejects unrealistic lateral roll (kerb-clipping) and extreme longitudinal pitch. */
const MAX_ROLL_SLOPE = .12
const MAX_PITCH_SLOPE = .22
const WHEEL_CENTER_KEEP = .08

type PointReading =
  | {status: 'pending'; bucketed: boolean}
  | {status: 'none'}
  | {status: 'ok'; y: number; source: 'collider' | 'drawn'; offRoad: boolean; hasCollider: boolean}

type Slot<V> = {
  key: string
  item: ParkedCarItem<V>
  y: number
  pitch: number
  roll: number
  source: ParkedGroundSource
  hadCollider: boolean
  looks: number
  wrong: number
  dueAt: number
}

type CachedPose = {
  y: number
  pitch: number
  roll: number
  source: ParkedGroundSource
  hadCollider: boolean
  looks: number
  dueAt: number
}

export function parkedCarKey(x: number, z: number, yaw: number) {
  return `${x},${z},${yaw}`
}

export function parkedGrounding<V>(
  apply: (item: ParkedCarItem<V>, y: number, pitch: number, roll: number) => void,
  groundAt?: GroundAt,
  drawnAt?: DrawnGroundAt,
  surfaceAt?: SurfaceAt,
  onSolidMoved?: () => void,
) {
  let slots: Slot<V>[] = []
  let cache = new Map<string, CachedPose>()
  let cursor = 0
  let elapsed = 0
  let samples = 0
  let colliderSeen = false

  function readPoint(px: number, pz: number, refY: number, isWheel: boolean, budget: {drawnPending: boolean}): PointReading {
    samples++
    let col: number | null | undefined = undefined
    if (groundAt) {
      const first = groundAt(px, pz, refY, true)
      if (first !== undefined) {
        if (!colliderSeen) {
          colliderSeen = true
          // Walk mode just became active: recheck cars that previously only had drawn ground or baked height.
          for (const slot of slots) if (!slot.hadCollider) slot.dueAt = Math.min(slot.dueAt, elapsed)
        }
        if (Math.abs(first - refY) <= HEIGHT_BAND) {
          const second = groundAt(px, pz, first, true)
          col = second !== undefined && Math.abs(second - refY) <= HEIGHT_BAND ? second : first
        } else {
          col = null
        }
      }
    }

    let dr: number | null | undefined = null
    if (drawnAt) {
      if (budget.drawnPending) {
        dr = undefined
      } else {
        const near = typeof col === 'number' ? col : refY
        dr = drawnAt(px, pz, near, true)
        if (dr === undefined) budget.drawnPending = true
      }
    }

    const drawnY = typeof dr === 'number' && Math.abs(dr - refY) <= HEIGHT_BAND ? dr : null
    const colY = typeof col === 'number' ? col : null

    if (drawnY !== null && colY !== null) {
      if (colY > drawnY + DECK_OVER_DRAWN) {
        return {status: 'ok', y: colY, source: 'collider', offRoad: false, hasCollider: true}
      }
      return {status: 'ok', y: drawnY, source: 'drawn', offRoad: false, hasCollider: true}
    }
    if (drawnY !== null) {
      return {status: 'ok', y: drawnY, source: 'drawn', offRoad: false, hasCollider: col !== undefined}
    }
    if (colY !== null) {
      let offRoad = false
      if (isWheel && surfaceAt) {
        const kinds = surfaceAt(px, pz)
        if (kinds && !kinds.includes(SURFACE_ROAD)) offRoad = true
      }
      return {status: 'ok', y: colY, source: 'collider', offRoad, hasCollider: true}
    }
    if (drawnAt ? dr === undefined : col === undefined) {
      return {status: 'pending', bucketed: budget.drawnPending}
    }
    return {status: 'none'}
  }

  function fitPose(
    centerY: number,
    yaw: number,
    x: number,
    z: number,
    wheels: readonly ParkedWheel[],
    budget: {drawnPending: boolean},
  ): {status: 'pending'; bucketed: boolean} | {status: 'ok'; y: number; pitch: number; roll: number; hasCollider: boolean} {
    if (!wheels.length) return {status: 'ok', y: centerY, pitch: 0, roll: 0, hasCollider: false}
    const cosine = Math.cos(yaw), sine = Math.sin(yaw)
    const accepted: {lx: number; lz: number; h: number; support: number}[] = []
    let minWheelY = Infinity
    let anyCollider = false

    for (const wheel of wheels) {
      if (wheel.y < minWheelY) minWheelY = wheel.y
      const wx = x + cosine * wheel.x + sine * wheel.z
      const wz = z - sine * wheel.x + cosine * wheel.z
      const reading = readPoint(wx, wz, centerY, true, budget)
      if (reading.status === 'pending') return reading
      if (reading.status !== 'ok') continue
      if (reading.hasCollider) anyCollider = true
      const delta = Math.abs(reading.y - centerY)
      if (delta > MAX_WHEEL_DELTA) continue
      if (reading.offRoad && delta > OFF_ROAD_WHEEL_TOL) continue
      accepted.push({lx: wheel.x, lz: wheel.z, h: reading.y - wheel.y, support: reading.y})
    }

    const baseOffset = Number.isFinite(minWheelY) ? minWheelY : 0
    if (accepted.length < 2) {
      return {status: 'ok', y: centerY - baseOffset, pitch: 0, roll: 0, hasCollider: anyCollider}
    }

    const solve = (pts: readonly {lx: number; lz: number; h: number}[], allowRoll: boolean) => {
      const count = pts.length
      let sumX = 0, sumZ = 0, sumH = 0, sumXX = 0, sumZZ = 0, sumXZ = 0, sumXH = 0, sumZH = 0
      for (const p of pts) {
        sumX += p.lx; sumZ += p.lz; sumH += p.h
        sumXX += p.lx * p.lx; sumZZ += p.lz * p.lz; sumXZ += p.lx * p.lz
        sumXH += p.lx * p.h; sumZH += p.lz * p.h
      }
      const meanX = sumX / count, meanZ = sumZ / count, meanH = sumH / count
      const widthVar = sumXX - sumX * meanX
      const lengthVar = sumZZ - sumZ * meanZ
      const covXZ = sumXZ - sumX * meanZ
      const covXH = sumXH - sumX * meanH
      const covZH = sumZH - sumZ * meanH
      const det = widthVar * lengthVar - covXZ * covXZ
      let lateral = 0, longitudinal = 0
      if (allowRoll && det > 1e-4) {
        lateral = (lengthVar * covXH - covXZ * covZH) / det
        longitudinal = (widthVar * covZH - covXZ * covXH) / det
      } else if (lengthVar > 1e-4) {
        longitudinal = covZH / lengthVar
      } else if (allowRoll && widthVar > 1e-4) {
        lateral = covXH / widthVar
      }
      const y = meanH - meanX * lateral - meanZ * longitudinal
      return {lateral, longitudinal, y}
    }

    let fit = solve(accepted, accepted.length >= 3)
    // If one side clipped a kerb or verge, drop cross-slope and fit longitudinal grade on the carriageway side.
    // Checking each side's predicted height at z = 0 keeps this invariant to steep longitudinal grades.
    if (Math.abs(fit.lateral) > MAX_ROLL_SLOPE) {
      const targetCenter = centerY - baseOffset
      let bestSide: {lateral: number; longitudinal: number; y: number} | undefined
      let bestErr = WHEEL_CENTER_KEEP
      for (const side of [accepted.filter(p => p.lx < 0), accepted.filter(p => p.lx > 0)]) {
        if (side.length < 2) continue
        const candidate = solve(side, false)
        const err = Math.abs(candidate.y - targetCenter)
        if (err <= bestErr) {
          bestErr = err
          bestSide = candidate
        }
      }
      if (bestSide) fit = bestSide
      else return {status: 'ok', y: targetCenter, pitch: 0, roll: 0, hasCollider: anyCollider}
    }
    if (Math.abs(fit.longitudinal) > MAX_PITCH_SLOPE) {
      return {status: 'ok', y: centerY - baseOffset, pitch: 0, roll: 0, hasCollider: anyCollider}
    }

    const pitch = -Math.atan(fit.longitudinal)
    const roll = Math.atan(fit.lateral / Math.hypot(1, fit.longitudinal))
    return {status: 'ok', y: fit.y, pitch, roll, hasCollider: anyCollider}
  }

  function lookAt(slot: Slot<V>, budget: {drawnPending: boolean}) {
    const {item} = slot
    const center = readPoint(item.x, item.z, item.bakedY, false, budget)
    if (center.status === 'pending') {
      slot.dueAt = elapsed + (center.bucketed ? BUCKET_RETRY : RETRY)
      return
    }
    if (center.status === 'none') {
      const given = slot.source === 'baked' && ++slot.wrong >= WRONG_SURFACE_LOOKS
      slot.dueAt = elapsed + (given ? WRONG_SURFACE_RETRY : RETRY)
      return
    }

    const fitted = fitPose(center.y, item.yaw, item.x, item.z, item.wheels, budget)
    if (fitted.status === 'pending') {
      slot.dueAt = elapsed + (fitted.bucketed ? BUCKET_RETRY : RETRY)
      return
    }

    const moved =
      slot.source === 'baked'
      || Math.abs(fitted.y - slot.y) > SAME_HEIGHT
      || Math.abs(fitted.pitch - slot.pitch) > SAME_ANGLE
      || Math.abs(fitted.roll - slot.roll) > SAME_ANGLE

    slot.source = center.source
    slot.hadCollider = center.hasCollider || fitted.hasCollider
    slot.wrong = 0

    if (moved) {
      slot.y = fitted.y
      slot.pitch = fitted.pitch
      slot.roll = fitted.roll
      slot.looks = 1
      item.solid.y = fitted.y
      onSolidMoved?.()
      apply(item, fitted.y, fitted.pitch, fitted.roll)
    } else {
      slot.looks++
    }
    slot.dueAt = elapsed + (slot.looks < SETTLE_LOOKS ? RECHECK : SETTLED_RECHECK)
    cache.set(slot.key, {
      y: slot.y, pitch: slot.pitch, roll: slot.roll,
      source: slot.source, hadCollider: slot.hadCollider, looks: slot.looks,
      dueAt: slot.dueAt,
    })
  }

  return {
    setItems(items: readonly ParkedCarItem<V>[]) {
      const nextCache = new Map<string, CachedPose>()
      slots = []
      cursor = 0
      for (const item of items) {
        const key = parkedCarKey(item.x, item.z, item.yaw)
        const known = cache.get(key)
        const slot: Slot<V> = known && known.source !== 'baked'
          ? {
            key, item,
            y: known.y, pitch: known.pitch, roll: known.roll,
            source: known.source, hadCollider: known.hadCollider,
            looks: known.looks, wrong: 0,
            dueAt: colliderSeen && !known.hadCollider ? 0 : known.dueAt,
          }
          : {
            key, item,
            y: item.bakedY, pitch: 0, roll: 0,
            source: 'baked', hadCollider: false,
            looks: 0, wrong: 0, dueAt: 0,
          }
        item.solid.y = slot.y
        slots.push(slot)
        if (known) nextCache.set(key, known)
        apply(item, slot.y, slot.pitch, slot.roll)
      }
      cache = nextCache
    },

    update(dt: number, focus: {x: number; z: number}) {
      elapsed += dt
      if (!slots.length || (!groundAt && !drawnAt)) return
      let budget = LOOKS_PER_FRAME
      const drawnBudget = {drawnPending: false}
      for (let remaining = Math.min(slots.length, SCAN_PER_FRAME); remaining > 0 && budget > 0; remaining--) {
        if (cursor >= slots.length) cursor = 0
        const slot = slots[cursor++]
        const dx = slot.item.x - focus.x, dz = slot.item.z - focus.z
        if (slot.dueAt > elapsed || dx * dx + dz * dz > GROUND_RADIUS * GROUND_RADIUS) continue
        budget--
        lookAt(slot, drawnBudget)
        if (drawnBudget.drawnPending) break
      }
    },

    refreshLod() {
      for (const slot of slots) apply(slot.item, slot.y, slot.pitch, slot.roll)
    },

    clear() {
      slots = []
      cache.clear()
      cursor = 0
    },

    probe(): ParkedGroundProbe {
      let grounded = 0, settled = 0, waiting = 0
      for (const slot of slots) {
        if (slot.source === 'baked') waiting++
        else {
          grounded++
          if (slot.looks >= SETTLE_LOOKS) settled++
        }
      }
      return {
        total: slots.length, grounded, settled, waiting, samples,
        cars: slots.map(slot => ({
          key: slot.key,
          x: slot.item.x,
          z: slot.item.z,
          bakedY: slot.item.bakedY,
          y: slot.y,
          pitch: slot.pitch,
          roll: slot.roll,
          source: slot.source,
          settled: slot.source !== 'baked' && slot.looks >= SETTLE_LOOKS,
        })),
      }
    },
  }
}
