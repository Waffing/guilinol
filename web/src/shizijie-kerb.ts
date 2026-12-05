// IDOK-701: the four Shizijie corners are paved from the facades to the carriageway, with one continuous
// kerb rail. The frozen downtown tile still bakes cycle-lane and verge stubs there, so they become
// pavement when the tile is decoded. Geometry comes from pipeline/shizijie_kerb.py (Shizijie-local metres).
import data from './shizijie-kerb.json' with {type: 'json'}
import {bakedFix} from './baked-fixes'

type Pt = [number, number]
type Path = [number, ...Pt[][]]
export type XZ = readonly [number, number]

const KERB = data as unknown as {cuts: Pt[][]; pave: Pt[][][]; road: Pt[][][]; verge: Pt[][][]; rails: Pt[][]; core: Pt[]}
const ORIGIN = [-879.7502021582604, -169.62604470000713], TILE = [-1024, -256]

export const SHIZIJIE_KERB_RAILS: readonly (readonly XZ[])[] = KERB.rails
export const SHIZIJIE_CORE: readonly XZ[] = KERB.core

function inside(x: number, z: number, ring: readonly Pt[]) {
  let hit = false
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [ax, az] = ring[i], [bx, bz] = ring[j]
    if ((az > z) !== (bz > z) && x < (bx - ax) * (z - az) / (bz - az) + ax) hit = !hit
  }
  return hit
}

/** Turns the baked cycle and verge stubs at the four corners into pavement and fills the rest up to the kerb. */
export function widenShizijieCorners(tile: {x: number; z: number}, paths: Path[]): {paths: Path[]; stubs: ReadonlySet<number>} {
  const stubs = new Set<number>()
  // Baked by pipeline/fixes/shizijie-corners.json (IDOK-931) on newer packs; rails and core stay here.
  if (tile.x !== TILE[0] || tile.z !== TILE[1] || bakedFix('shizijie-corners')) return {paths, stubs}
  const dx = ORIGIN[0] - TILE[0], dz = ORIGIN[1] - TILE[1]
  const stub = ([kind, ring]: Path) => {
    if ((kind !== 4 && kind !== 5) || !ring) return false
    let x = 0, z = 0
    for (const p of ring) { x += p[0]; z += p[1] }
    x = x / ring.length / 100 - dx; z = z / ring.length / 100 - dz
    return KERB.cuts.some(corner => inside(x, z, corner))
  }
  const local = (kind: number, shape: Pt[][]): Path =>
    [kind, ...shape.map(ring => ring.map(([x, z]): Pt => [Math.round((x + dx) * 100), Math.round((z + dz) * 100)]))]
  // Re-kind in place: manifest roadbeds refer to path indices, and pavement must drop out of them.
  const patched = paths.map((path, index): Path => stub(path) ? (stubs.add(index), [1, ...path.slice(1) as Pt[][]]) : path)
  return {stubs, paths: [
    ...patched,
    ...KERB.pave.map(s => local(1, s)),
    ...KERB.road.map(s => local(0, s)),
    ...KERB.verge.map(s => local(4, s)),
  ]}
}
