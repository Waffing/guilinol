// IDOK-812: the bake plants a tree every 7–8.5 m along every road and bank whatever its size, so camphors and
// banyans with 11–15 m crowns merge into a solid green wall. Here a tree is dropped when its crown would push deeper
// than CROWN_GAP into one already standing. Small species (osmanthus, palm, elaeocarpus) keep their spacing.
// Kept as baked: mountain vegetation, streets whose closed canopy is documented, and trees mapped in OSM (tree-keep.json).
// Works on the raw payload only, so trees, trunk colliders and the street tree pits always agree.
import KEEP from './tree-keep.json'
import {isOuterOsmanthus} from './outer-osmanthus'
import {bakedFix} from './baked-fixes'

/** Crown radius (m) at scale 1 by species id, docs/trees.md §二. */
const CROWN = [5.55, 7.4, 2.5, 3.3, 2.2, 1.75, 6.65, 6.2, 2.85, 3.5, 3.7]
/** Least trunk distance as a share of the two crown radii added up. */
export const CROWN_GAP = .95
const TILE = 256, RECORD = 12

function keptNear(left: number, top: number) {
  return (KEEP as number[][]).filter(row => {
    const r = row[0]
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity
    for (let i = 1; i < row.length; i += 2) {
      minX = Math.min(minX, row[i]); maxX = Math.max(maxX, row[i])
      minZ = Math.min(minZ, row[i + 1]); maxZ = Math.max(maxZ, row[i + 1])
    }
    return maxX + r >= left && minX - r <= left + TILE && maxZ + r >= top && minZ - r <= top + TILE
  })
}

function within(row: number[], x: number, z: number) {
  const limit = row[0] ** 2
  if (row.length === 3) return (x - row[1]) ** 2 + (z - row[2]) ** 2 <= limit
  for (let i = 1; i + 3 < row.length; i += 2) {
    const dx = row[i + 2] - row[i], dz = row[i + 3] - row[i + 1]
    const t = Math.min(1, Math.max(0, ((x - row[i]) * dx + (z - row[i + 1]) * dz) / (dx * dx + dz * dz || 1)))
    if ((x - row[i] - t * dx) ** 2 + (z - row[i + 1] - t * dz) ** 2 <= limit) return true
  }
  return false
}

/** One byte per tree of an inflated `.trees` payload: 1 = leave it out. */
export function thinTrees(data: DataView, left: number, top: number): Uint8Array {
  const count = data.byteLength / RECORD, dropped = new Uint8Array(count)
  // Baked by pipeline/fixes/tree-thinning.json (IDOK-931): the pack already lacks the thinned trees and pits.
  if (bakedFix('tree-thinning')) return dropped
  const keep = keptNear(left, top), standing: number[] = [], rest: number[] = []
  const place = (i: number) => {
    const at = i * RECORD, x = left + data.getUint16(at, true) / 100, z = top + data.getUint16(at + 2, true) / 100
    return [x, z, (CROWN[data.getUint8(at + 6)] ?? CROWN[0]) * data.getUint8(at + 7) / 100] as const
  }
  // Protected trees stand first; the others then fit around them in bake order (streets before banks before patches).
  for (let i = 0; i < count; i++) {
    const at = i * RECORD
    if (data.getInt8(at + 10) || data.getInt8(at + 11)) continue
    const [x, z, r] = place(i)
    if (isOuterOsmanthus(x, z, data.getUint8(at + 6), data.getUint8(at + 7))) continue
    if (keep.some(row => within(row, x, z))) standing.push(x, z, r)
    else rest.push(i)
  }
  for (const i of rest) {
    const [x, z, r] = place(i)
    for (let k = 0; k < standing.length; k += 3) {
      if ((standing[k] - x) ** 2 + (standing[k + 1] - z) ** 2 < (CROWN_GAP * (standing[k + 2] + r)) ** 2) {dropped[i] = 1; break}
    }
    if (!dropped[i]) standing.push(x, z, r)
  }
  return dropped
}

/** Removes the street tree pits (`[eastDm, southDm, heading, arterial]`) whose tree was thinned out. */
export function thinBeds<T extends readonly number[]>(beds: T[], data: DataView, dropped: Uint8Array): T[] {
  return beds.filter(([east, south]) => {
    for (let i = 0; i < dropped.length; i++) {
      if (dropped[i] && Math.abs(data.getUint16(i * RECORD, true) / 10 - east) <= 1.1 && Math.abs(data.getUint16(i * RECORD + 2, true) / 10 - south) <= 1.1) return false
    }
    return true
  })
}
