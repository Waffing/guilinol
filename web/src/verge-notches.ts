// IDOK-698: the frozen downtown tile 101_39 bakes a 10.75 m rectangular bite out of the roadside verge and the
// cycle lane of 中山中路 beside 中心广场. OSM (way/258911170) has no junction, crossing or stop there.
// Applied to the decoded tile, so surfaces, kerbs, hedge and collision all close together.
// Moved to pipeline/fixes/verge-notches.json (IDOK-931): skipped on packs that list it in bakedFixes; delete this
// file once such a pack is live.
import {bakedFix} from './baked-fixes'

type Pt = [number, number]
type Path = [number, ...Pt[][]]

interface VergeNotch {
  tile: Pt
  /** Outer corners of the bite, still on the verge's outer edge (chunk-local cm). */
  ends: readonly [Pt, Pt]
  /** Vertices that push the bite into the verge and into the cycle lane. */
  verge: readonly Pt[]
  cycle: readonly Pt[]
  /** Hedge row across the bite, from the end of one baked row to the start of the next (chunk-local cm). */
  hedge: readonly [Pt, Pt]
}

export const VERGE_NOTCHES: readonly VergeNotch[] = [{
  tile: [-1024, 0],
  ends: [[4755, 18975], [4442, 20052]],
  verge: [[4549, 18918], [4239, 19992]],
  cycle: [[4804, 18989], [4494, 20067]],
  hedge: [[4665, 18903], [4329, 20065]],
}]

const TOLERANCE = 15, HEDGE_SPAN = 400

const near = (a: Pt, b: Pt) => Math.hypot(a[0] - b[0], a[1] - b[1]) <= TOLERANCE
const matches = (ring: readonly Pt[], points: readonly Pt[]) => points.every(p => ring.some(q => near(p, q)))
const without = (ring: readonly Pt[], points: readonly Pt[]) => ring.filter(q => !points.some(p => near(p, q)))

/** Returns replacement paths and decor for the tile, or the originals when the tile has no listed bite. */
export function closeVergeNotches(tile: {x: number; z: number}, paths: Path[], decor: number[][] | undefined): {paths: Path[]; decor: number[][] | undefined} {
  if (bakedFix('verge-notches')) return {paths, decor}
  for (const notch of VERGE_NOTCHES) {
    if (tile.x !== notch.tile[0] || tile.z !== notch.tile[1]) continue
    const hasBite = (path: Path, drop: readonly Pt[]) => !!path[1] && matches(path[1], [...notch.ends, ...drop])
    const verge = paths.findIndex(path => path[0] === 4 && hasBite(path, notch.verge))
    const cycle = paths.findIndex(path => path[0] === 5 && hasBite(path, notch.cycle))
    // Closing one side alone would overlap or leave a slit.
    if (verge < 0 || cycle < 0) continue
    paths = paths.map((path, index): Path => index === verge ? [4, without(path[1], notch.verge), ...path.slice(2) as Pt[][]]
      : index === cycle ? [5, without(path[1], notch.cycle), ...path.slice(2) as Pt[][]] : path)

    const [[ax, az], [bx, bz]] = notch.hedge, dx = bx - ax, dz = bz - az, length = Math.hypot(dx, dz)
    const planted = decor?.some(([kind, x, z]) => {
      const t = ((x * 10 - ax) * dx + (z * 10 - az) * dz) / (length * length)
      return kind === 5 && t > 0 && t < 1 && Math.abs((x * 10 - ax) * dz - (z * 10 - az) * dx) / length < 100
    })
    if (!decor || planted) continue
    const count = Math.ceil(length / HEDGE_SPAN), heading = Math.round(Math.atan2(-dz, -dx) * 100)
    decor = [...decor]
    for (let k = 0; k < count; k++) {
      const t = (k + .5) / count
      decor.push([5, Math.round((ax + dx * t) / 10), Math.round((az + dz * t) / 10), heading, Math.round(length / count / 10)])
    }
  }
  return {paths, decor}
}
