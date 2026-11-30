/**
 * Shared stairwell & doorway safety rules for spot persistence, resume recovery, spawn search, and unstuck.
 * Pure numbers only (imports frame.ts, never the heavy indoor runtimes) so the main chunk stays small.
 */
import {
  XXG_PORTAL_SPECS,
  XXG_STAIRWELL,
  indoorToWorld as xxgIndoorToWorld,
  rotateLocal,
  yawFacing,
} from './xiaoxianggang/frame.ts'
import { SZJ_LANDING, SZJ_ORIGIN, SZJ_WELLS } from './shizijie/frame.ts'

export interface SurfaceSpot {
  readonly x: number
  readonly z: number
  readonly yaw: number
}

export interface StairwellHazardHit {
  readonly id: string
  readonly kind: 'xxg' | 'szj'
  readonly portalId: string
  readonly label: string
  readonly lx: number
  readonly lz: number
  readonly safeLanding: SurfaceSpot
}

/** Wall thickness of the Xiaoxianggang granite parapet (pipeline/landmarks/central_square.py wall_t = 0.36). */
const XXG_WALL_T = 0.36
/** Safe street landing offset past the Xiaoxianggang top nosing (matches XXG_PORTAL_TRIGGER.landingZ = 5.8). */
const XXG_SAFE_LANDING_Z = 5.8
/** Safe street landing offset past the Shizijie mouth (matches SZJ_TRIGGER.landingOut = 1.5, plus margin). */
const SZJ_SAFE_LANDING_OUT = 2.0

const XXG_WELL_BOXES = XXG_PORTAL_SPECS.map(spec => {
  const world = xxgIndoorToWorld({ x: spec.along, z: spec.across })
  const inward = rotateLocal({ x: 0, z: -1 }, spec.yaw)
  const off = rotateLocal({ x: 0, z: XXG_SAFE_LANDING_Z }, spec.yaw)
  return {
    id: `xxg-${spec.id}`,
    portalId: spec.id,
    label: spec.label,
    x: world.x,
    z: world.z,
    yaw: spec.yaw,
    halfWidth: XXG_STAIRWELL.halfWidth,
    zBack: XXG_STAIRWELL.zBack,
    zTop: XXG_STAIRWELL.zTop,
    safeLanding: {
      x: world.x + off.x,
      z: world.z + off.z,
      yaw: yawFacing({ x: -inward.x, z: -inward.z }),
    },
  }
})

const SZJ_WELL_BOXES = SZJ_WELLS.map(w => {
  const yaw = (w.yawDeg * Math.PI) / 180
  const worldX = SZJ_ORIGIN.x + w.x
  const worldZ = SZJ_ORIGIN.z + w.z
  const hl = w.length / 2
  const inward = rotateLocal({ x: 0, z: 1 }, yaw)
  const off = rotateLocal({ x: 0, z: -hl - SZJ_SAFE_LANDING_OUT }, yaw)
  return {
    id: `szj-${w.id}`,
    portalId: w.id,
    label: `十字街${w.id.toUpperCase()}口`,
    x: worldX,
    z: worldZ,
    yaw,
    halfWidth: w.width / 2,
    hl,
    safeLanding: {
      x: worldX + off.x,
      z: worldZ + off.z,
      yaw: yawFacing({ x: -inward.x, z: -inward.z }),
    },
  }
})

/**
 * Checks whether world point (x, z) falls inside or directly against any Xiaoxianggang or Shizijie
 * stairwell opening, parapet wall, doorway recess, or sub-plaza behind-door pocket.
 */
export function findStairwellHazard(x: number, z: number, padM = 0.55): StairwellHazardHit | null {
  if (!Number.isFinite(x) || !Number.isFinite(z)) return null
  const pad = Math.max(0, padM)

  for (const w of XXG_WELL_BOXES) {
    const l = rotateLocal({ x: x - w.x, z: z - w.z }, -w.yaw)
    const maxLx = w.halfWidth + XXG_WALL_T + pad
    const minLz = w.zBack - XXG_WALL_T - Math.max(0.8, pad)
    const maxLz = w.zTop + Math.max(0.6, pad)
    if (Math.abs(l.x) <= maxLx && l.z >= minLz && l.z <= maxLz) {
      return {
        id: w.id,
        kind: 'xxg',
        portalId: w.portalId,
        label: w.label,
        lx: l.x,
        lz: l.z,
        safeLanding: w.safeLanding,
      }
    }
  }

  for (const w of SZJ_WELL_BOXES) {
    const l = rotateLocal({ x: x - w.x, z: z - w.z }, -w.yaw)
    const maxLx = w.halfWidth + 0.36 + pad
    const minLz = -w.hl - Math.max(0.6, pad)
    const maxLz = w.hl + SZJ_LANDING.door + Math.max(0.8, pad)
    if (Math.abs(l.x) <= maxLx && l.z >= minLz && l.z <= maxLz) {
      return {
        id: w.id,
        kind: 'szj',
        portalId: w.portalId,
        label: w.label,
        lx: l.x,
        lz: l.z,
        safeLanding: w.safeLanding,
      }
    }
  }

  return null
}

/** True when (x, z) is inside any underground stairwell hazard footprint. */
export function isUnsafeStairwellSpot(x: number, z: number, padM = 0.55): boolean {
  return findStairwellHazard(x, z, padM) !== null
}

/**
 * Sanitizes a persisted resume spot (soloSpot or multiplayer restore) before landing:
 * if it sits inside a Xiaoxianggang/Shizijie stairwell or doorway, automatically relocates it
 * to the open street landing outside that entrance so trapped players escape on next login.
 */
export function sanitizeResumeSpot<T extends SurfaceSpot>(
  spot: T,
  padM = 0.55,
): { spot: SurfaceSpot; relocated: boolean; hazard: StairwellHazardHit | null } {
  const hazard = findStairwellHazard(spot.x, spot.z, padM)
  if (!hazard) {
    return { spot: { x: spot.x, z: spot.z, yaw: spot.yaw }, relocated: false, hazard: null }
  }
  return {
    spot: { ...hazard.safeLanding },
    relocated: true,
    hazard,
  }
}

export interface PersistSpotGuardInput {
  readonly x: number
  readonly z: number
  readonly isIndoor?: boolean
  readonly grounded?: boolean
  readonly blockedWater?: boolean
  readonly wet?: boolean
  readonly insideHouse?: boolean
  readonly blocked?: boolean
  readonly inUnderground?: boolean
}

/**
 * Save-side filter: refuse to overwrite persisted solo/mp spots when the walker is indoors,
 * inside a stairwell/underpass opening, airborne, wet, inside a building, or colliding inside a wall.
 */
export function shouldPersistSpot(input: PersistSpotGuardInput): boolean {
  if (!Number.isFinite(input.x) || !Number.isFinite(input.z)) return false
  if (input.isIndoor) return false
  if (input.grounded === false) return false
  if (input.blockedWater || input.wet || input.insideHouse || input.blocked || input.inUnderground) return false
  if (isUnsafeStairwellSpot(input.x, input.z)) return false
  return true
}
