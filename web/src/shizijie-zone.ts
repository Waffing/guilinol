import {SHIZIJIE_CORE, SHIZIJIE_KERB_RAILS} from './shizijie-kerb.ts'

export type XZPoint = readonly [number, number]

// World XZ origin of the `shizijie` landmark anchor in pipeline/landmarks.json.
export const SHIZIJIE_ORIGIN: XZPoint = [-879.7502021582604, -169.62604470000713]

// World-space AABB encompassing all Shizijie intersection & approach zones (with safety padding).
const ZONE_WORLD_MIN_X = SHIZIJIE_ORIGIN[0] - 135
const ZONE_WORLD_MAX_X = SHIZIJIE_ORIGIN[0] + 150
const ZONE_WORLD_MIN_Z = SHIZIJIE_ORIGIN[1] - 135
const ZONE_WORLD_MAX_Z = SHIZIJIE_ORIGIN[1] + 125

/** Returns true when a square terrain/street chunk overlaps the Shizijie zone. */
export function touchesShizijieTile(originX: number, originZ: number, tileSize = 256): boolean {
  return (
    originX <= ZONE_WORLD_MAX_X &&
    originX + tileSize >= ZONE_WORLD_MIN_X &&
    originZ <= ZONE_WORLD_MAX_Z &&
    originZ + tileSize >= ZONE_WORLD_MIN_Z
  )
}

// No surface crosswalk zone around Shizijie (IDOK-301 underground passage replaces all 4 surface crossings).
// Nearest legitimate surface crosswalks live at rel z <= -196.9 m (North) and rel x <= -217.5 m (West).
export const SHIZIJIE_NO_CROSSWALK_POLY: readonly XZPoint[] = [
  [-120, -50], [-52, -50], [-30, -110], [55, -110],
  [55, -40], [125, -30], [125, 55], [40, 55],
  [30, 105], [-65, 105], [-65, 45], [-120, 45],
]

// Precinct footprint overlapping `shizijie.glb` (IDOK-410-A), bounded cleanly short of `zhongshan_road.glb` (z >= +93.6).
// Visual legacy `decor` kinds 1, 2, 4, 5, 6, 7 are suppressed inside this polygon to avoid double-modeling.
export const SHIZIJIE_DECOR_EXCLUSION_POLY: readonly XZPoint[] = [
  [-92, -55], [-55, -55], [-45, -92], [65, -92],
  [65, -45], [138, -25], [138, 60], [65, 60],
  [45, 92], [-65, 92], [-65, 55], [-92, 45],
]

// Pedestrians/NPCs stay outside all carriageways, slip lanes, medians and refuge islands; corner edges are the kerb line.
export const SHIZIJIE_NO_PED_CORE_POLY: readonly XZPoint[] = SHIZIJIE_CORE

// Sidewalk-side kerb rail lines: the modeled rails and these gap-free colliders share one geometry.
// Split around 「漓行电驴行 · 十字街总店」 apron (rel x 88.5..108.0) and 文化宫路.
export const SHIZIJIE_CURB_BARRIER_POLYLINES: readonly (readonly XZPoint[])[] = SHIZIJIE_KERB_RAILS

export function toShizijieRel(worldX: number, worldZ: number): [number, number] {
  return [worldX - SHIZIJIE_ORIGIN[0], worldZ - SHIZIJIE_ORIGIN[1]]
}

export function pointInRelPoly(rx: number, rz: number, poly: readonly XZPoint[]): boolean {
  let inside = false
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i][0], zi = poly[i][1]
    const xj = poly[j][0], zj = poly[j][1]
    if ((zi > rz) !== (zj > rz) && rx < ((xj - xi) * (rz - zi)) / (zj - zi) + xi) {
      inside = !inside
    }
  }
  return inside
}

function orient2d(ax: number, az: number, bx: number, bz: number, cx: number, cz: number): number {
  return (bx - ax) * (cz - az) - (bz - az) * (cx - ax)
}

function segmentsIntersect(
  ax: number, az: number, bx: number, bz: number,
  cx: number, cz: number, dx: number, dz: number,
): boolean {
  if (
    Math.max(ax, bx) < Math.min(cx, dx) || Math.min(ax, bx) > Math.max(cx, dx) ||
    Math.max(az, bz) < Math.min(cz, dz) || Math.min(az, bz) > Math.max(cz, dz)
  ) return false
  const d1 = orient2d(cx, cz, dx, dz, ax, az)
  const d2 = orient2d(cx, cz, dx, dz, bx, bz)
  const d3 = orient2d(ax, az, bx, bz, cx, cz)
  const d4 = orient2d(ax, az, bx, bz, dx, dz)
  if (((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))) {
    return true
  }
  const onSeg = (px: number, pz: number, qx: number, qz: number, rx: number, rz: number) =>
    Math.abs(orient2d(px, pz, qx, qz, rx, rz)) < 1e-7 &&
    rx >= Math.min(px, qx) - 1e-7 && rx <= Math.max(px, qx) + 1e-7 &&
    rz >= Math.min(pz, qz) - 1e-7 && rz <= Math.max(pz, qz) + 1e-7
  return onSeg(cx, cz, dx, dz, ax, az) || onSeg(cx, cz, dx, dz, bx, bz) || onSeg(ax, az, bx, bz, cx, cz) || onSeg(ax, az, bx, bz, dx, dz)
}

export function segmentIntersectsRelPoly(
  rx0: number, rz0: number,
  rx1: number, rz1: number,
  poly: readonly XZPoint[],
): boolean {
  if (pointInRelPoly(rx0, rz0, poly) || pointInRelPoly(rx1, rz1, poly)) return true
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    if (segmentsIntersect(rx0, rz0, rx1, rz1, poly[j][0], poly[j][1], poly[i][0], poly[i][1])) {
      return true
    }
  }
  return false
}

export function isInShizijieNoPedZone(worldX: number, worldZ: number): boolean {
  const rx = worldX - SHIZIJIE_ORIGIN[0]
  const rz = worldZ - SHIZIJIE_ORIGIN[1]
  if (rx < -105 || rx > 88 || rz < -88 || rz > 84) return false
  return pointInRelPoly(rx, rz, SHIZIJIE_NO_PED_CORE_POLY)
}

export function segmentHitsShizijieNoPedZone(
  x0: number, z0: number,
  x1: number, z1: number,
): boolean {
  const rx0 = x0 - SHIZIJIE_ORIGIN[0], rz0 = z0 - SHIZIJIE_ORIGIN[1]
  const rx1 = x1 - SHIZIJIE_ORIGIN[0], rz1 = z1 - SHIZIJIE_ORIGIN[1]
  if (
    Math.max(rx0, rx1) < -105 || Math.min(rx0, rx1) > 88 ||
    Math.max(rz0, rz1) < -88 || Math.min(rz0, rz1) > 84
  ) return false
  return segmentIntersectsRelPoly(rx0, rz0, rx1, rz1, SHIZIJIE_NO_PED_CORE_POLY)
}

export function isNearShizijiePrecinct(worldX: number, worldZ: number, pad = 20): boolean {
  const rx = worldX - SHIZIJIE_ORIGIN[0]
  const rz = worldZ - SHIZIJIE_ORIGIN[1]
  return rx >= -110 - pad && rx <= 138 + pad && rz >= -95 - pad && rz <= 95 + pad
}

/** Projects a point strictly outside `SHIZIJIE_NO_PED_CORE_POLY` along its nearest outer curb edge. */
export function clampOutsideShizijieNoPedZone(
  worldX: number, worldZ: number, margin = 0.75,
): [number, number] {
  const rx = worldX - SHIZIJIE_ORIGIN[0]
  const rz = worldZ - SHIZIJIE_ORIGIN[1]
  if (rx < -105 || rx > 88 || rz < -88 || rz > 84) return [worldX, worldZ]
  if (!pointInRelPoly(rx, rz, SHIZIJIE_NO_PED_CORE_POLY)) return [worldX, worldZ]

  let bestDistSq = Infinity
  let bestX = rx
  let bestZ = rz
  let bestNx = 0
  let bestNz = 0
  const poly = SHIZIJIE_NO_PED_CORE_POLY
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const ax = poly[j][0], az = poly[j][1]
    const bx = poly[i][0], bz = poly[i][1]
    const dx = bx - ax, dz = bz - az
    const lenSq = dx * dx + dz * dz
    if (lenSq < 1e-8) continue
    const t = Math.max(0, Math.min(1, ((rx - ax) * dx + (rz - az) * dz) / lenSq))
    const px = ax + dx * t
    const pz = az + dz * t
    const dSq = (rx - px) * (rx - px) + (rz - pz) * (rz - pz)
    if (dSq < bestDistSq) {
      bestDistSq = dSq
      bestX = px
      bestZ = pz
      const len = Math.sqrt(lenSq)
      // Pick the unit normal direction that actually exits `poly`.
      const nx = -dz / len, nz = dx / len
      if (!pointInRelPoly(px + nx * 0.15, pz + nz * 0.15, poly)) {
        bestNx = nx; bestNz = nz
      } else {
        bestNx = -nx; bestNz = -nz
      }
    }
  }
  return [
    SHIZIJIE_ORIGIN[0] + bestX + bestNx * margin,
    SHIZIJIE_ORIGIN[1] + bestZ + bestNz * margin,
  ]
}

export function isShizijieDecorSuppressed(worldX: number, worldZ: number, kind: number): boolean {
  if (kind !== 1 && kind !== 2 && kind !== 4 && kind !== 5 && kind !== 6 && kind !== 7) return false
  const rx = worldX - SHIZIJIE_ORIGIN[0]
  const rz = worldZ - SHIZIJIE_ORIGIN[1]
  if (rx < -95 || rx > 140 || rz < -95 || rz > 95) return false
  return pointInRelPoly(rx, rz, SHIZIJIE_DECOR_EXCLUSION_POLY)
}

/** Suppresses legacy placeholder `street-worker` signal poles inside the `shizijie.glb` footprint (IDOK-410-A). */
export function isShizijieSignalSuppressed(worldX: number, worldZ: number): boolean {
  const rx = worldX - SHIZIJIE_ORIGIN[0]
  const rz = worldZ - SHIZIJIE_ORIGIN[1]
  if (rx < -95 || rx > 140 || rz < -95 || rz > 95) return false
  return pointInRelPoly(rx, rz, SHIZIJIE_DECOR_EXCLUSION_POLY)
}

/**
 * Matches only surface crosswalk zebra bars (`w ≈ 0.48 m, l ≈ 3.80 m, area ≈ 1.82 m²`) inside
 * `SHIZIJIE_NO_CROSSWALK_POLY` while preserving longitudinal lane lines (`w <= 0.40 m`),
 * stop lines (`l >= 4.65 m`), speed-limit digits (`area <= 0.30 m²`), and distant crosswalks.
 */
export function isShizijieCrosswalkRing(ringLocalPts: readonly XZPoint[], originX: number, originZ: number): boolean {
  const n = ringLocalPts.length
  if (n < 4 || n > 12) return false

  let cx = 0, cz = 0, area2 = 0
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = ringLocalPts[i][0], zi = ringLocalPts[i][1]
    const xj = ringLocalPts[j][0], zj = ringLocalPts[j][1]
    cx += xi
    cz += zi
    area2 += xj * zi - xi * zj
  }
  cx = cx / n + originX - SHIZIJIE_ORIGIN[0]
  cz = cz / n + originZ - SHIZIJIE_ORIGIN[1]
  if (cx < -125 || cx > 130 || cz < -115 || cz > 110) return false
  if (!pointInRelPoly(cx, cz, SHIZIJIE_NO_CROSSWALK_POLY)) return false

  const area = Math.abs(area2) * 0.5
  if (area < 1.2 || area > 2.5) return false

  // Find longest edge to establish oriented bounding box axes.
  let ux = 1, uz = 0, maxEdgeSq = 0
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const dx = ringLocalPts[i][0] - ringLocalPts[j][0]
    const dz = ringLocalPts[i][1] - ringLocalPts[j][1]
    const dSq = dx * dx + dz * dz
    if (dSq > maxEdgeSq) {
      maxEdgeSq = dSq
      const len = Math.sqrt(dSq)
      ux = dx / len
      uz = dz / len
    }
  }
  if (maxEdgeSq < 1e-6) return false

  let minU = Infinity, maxU = -Infinity, minV = Infinity, maxV = -Infinity
  for (const [x, z] of ringLocalPts) {
    const u = x * ux + z * uz
    const v = -x * uz + z * ux
    if (u < minU) minU = u
    if (u > maxU) maxU = u
    if (v < minV) minV = v
    if (v > maxV) maxV = v
  }
  const eu = maxU - minU
  const ev = maxV - minV
  const w = Math.min(eu, ev)
  const l = Math.max(eu, ev)
  return w >= 0.38 && w <= 0.62 && l >= 3.1 && l <= 4.35
}
