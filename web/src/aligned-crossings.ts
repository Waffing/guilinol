// IDOK-681: 丽君路 × 信义路 has two OSM crossings (ways 702246389 / 702246387) that span both carriageways.
// Only the north carriageway's shared node is tagged highway=crossing, so the frozen downtown tiles baked the
// south zebra 11 m away from it and left the south verge and its fence closed on the OSM line.
// Applied to the decoded tile, so paint, fences and collision all read the same opening.
// The tile edit moved to pipeline/fixes/aligned-crossings.json (IDOK-931) and is skipped on packs that list it in
// bakedFixes. `median` and CROSSING_DIR stay: road-markings.ts paints its median openings at runtime.
import {bakedFix} from './baked-fixes'

type Pt = [number, number]
type Path = [number, ...Pt[][]]

interface Crossing {
  tile: Pt
  /** Centre of the opening already left in the central fence. */
  median: Pt
  /** Centre of the crossing on the southern verge, world metres. */
  verge: Pt
  /** Centroid of the misplaced bars, and the OSM crossing node they belong on. */
  baked: Pt
  node: Pt
  /** Baked stop line that moves along with the bars (approach side), or is dropped (exit side has none). */
  stop: Pt
  keepStop: boolean
}

/** Unit tangent of the road through both crossings. */
export const CROSSING_DIR: Pt = [.9838, .1792]
const HALF_OPENING = 2.05

export const ALIGNED_CROSSINGS: readonly Crossing[] = [
  {tile: [-1792, -256], median: [-1766.4, -225.7], verge: [-1767.7, -217.4], baked: [-1778.2, -223.2], node: [-1766.9, -221.7], stop: [-1776.1, -221.6], keepStop: false},
  {tile: [-2048, -256], median: [-1813.6, -234.6], verge: [-1814.8, -226], baked: [-1803, -228.4], node: [-1814, -230.5], stop: [-1805.1, -230.6], keepStop: true},
]

const along = (p: Pt, at: Pt) => (p[0] - at[0]) * CROSSING_DIR[0] + (p[1] - at[1]) * CROSSING_DIR[1]
const across = (p: Pt, at: Pt) => (p[1] - at[1]) * CROSSING_DIR[0] - (p[0] - at[0]) * CROSSING_DIR[1]

/** Part of a simple ring (cm) where sign * along >= HALF_OPENING. */
function half(ring: readonly Pt[], at: Pt, sign: 1 | -1): Pt[] {
  const depth = (p: Pt) => sign * along([p[0] / 100, p[1] / 100], at) - HALF_OPENING
  const out: Pt[] = []
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i], b = ring[(i + 1) % ring.length], da = depth(a), db = depth(b)
    if (da >= 0) out.push(a)
    if ((da >= 0) !== (db >= 0)) {
      const t = da / (da - db)
      out.push([Math.round(a[0] + (b[0] - a[0]) * t), Math.round(a[1] + (b[1] - a[1]) * t)])
    }
  }
  return out
}

function centroid(ring: readonly Pt[]): Pt {
  let x = 0, z = 0
  for (const p of ring) { x += p[0]; z += p[1] }
  return [x / ring.length / 100, z / ring.length / 100]
}

function inBand(ring: readonly Pt[], at: Pt): boolean {
  let lo = Infinity, hi = -Infinity, near = Infinity
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i], b = ring[(i + 1) % ring.length]
    for (let k = 0; k <= 16; k++) {
      const p: Pt = [(a[0] + (b[0] - a[0]) * k / 16) / 100, (a[1] + (b[1] - a[1]) * k / 16) / 100]
      const s = along(p, at)
      lo = Math.min(lo, s); hi = Math.max(hi, s)
      if (Math.abs(s) < 8) near = Math.min(near, Math.abs(across(p, at)))
    }
  }
  return lo < -HALF_OPENING && hi > HALF_OPENING && near < 2
}

/** Returns replacement paths and decor for the tile, or the originals when the tile has no listed crossing. */
export function alignCrossings(tile: {x: number; z: number}, paths: Path[], decor: number[][] | undefined): {paths: Path[]; decor: number[][] | undefined} {
  if (bakedFix('aligned-crossings')) return {paths, decor}
  for (const c of ALIGNED_CROSSINGS) {
    if (tile.x !== c.tile[0] || tile.z !== c.tile[1]) continue
    const local = (p: Pt): Pt => [p[0] - tile.x, p[1] - tile.z]
    const baked = local(c.baked), stop = local(c.stop), verge = local(c.verge)
    const shift = along(c.node, c.baked)
    const move: Pt = [Math.round(CROSSING_DIR[0] * shift * 100), Math.round(CROSSING_DIR[1] * shift * 100)]
    const moved = (path: Path): Path => [path[0], ...path.slice(1).map(ring => (ring as Pt[]).map(([x, z]): Pt => [x + move[0], z + move[1]]))] as Path
    const extra: Path[] = []
    paths = paths.flatMap((path): Path[] => {
      const ring = path[1]
      if (path[0] === 2 && ring) {
        const at = centroid(ring)
        if (Math.abs(along(at, baked)) < .6 && Math.abs(across(at, baked)) < 4.5) return [moved(path)]
        if (Math.hypot(at[0] - stop[0], at[1] - stop[1]) < .6) return c.keepStop ? [moved(path)] : []
      }
      if (path[0] === 4 && ring && path.length === 2 && inBand(ring, verge)) {
        // Keep the original slot for one side; path indices address road beds.
        const west = half(ring, verge, -1), east = half(ring, verge, 1)
        if (west.length > 2 && east.length > 2) { extra.push([4, west]); return [[4, east]] }
      }
      return [path]
    })
    paths.push(...extra)
    decor = decor?.flatMap(item => {
      if (item[0] !== 5 && item[0] !== 6) return [item]
      const at: Pt = [item[1] / 10, item[2] / 10], s = along(at, verge), h = item[4] / 20
      if (Math.abs(across(at, verge)) > 2 || s - h >= HALF_OPENING || s + h <= -HALF_OPENING) return [item]
      const pieces: number[][] = []
      for (const [a, b] of [[s - h, Math.min(s + h, -HALF_OPENING)], [Math.max(s - h, HALF_OPENING), s + h]]) {
        if (b - a < .25) continue
        const mid = (a + b) / 2 - s
        pieces.push([item[0], Math.round((at[0] + CROSSING_DIR[0] * mid) * 10), Math.round((at[1] + CROSSING_DIR[1] * mid) * 10), item[3], Math.round((b - a) * 10), ...item.slice(5)])
      }
      return pieces
    })
  }
  return {paths, decor}
}
