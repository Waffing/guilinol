// IDOK-777: where a building footprint reaches into a main road's cycle lane, the bake keeps the planter strip at
// full width and lets the lane taper to nothing, so anything driving along the lane ends up wedged between the wall
// and the hedge (翠竹路 south side: 3.0 m down to 0.36 m). Over each listed stretch the strip gives way to the lane,
// and the hedges, tree beds and their collision go with it.
type Pair = [number, number]
type StreetPath = [number, ...Pair[][]]

export interface VergePinch {
  tile: Pair
  /** Cut across the strip at both ends: [point on the carriageway edge, point on the lane edge] (chunk-local cm). */
  cuts: readonly [readonly [Pair, Pair], readonly [Pair, Pair]]
}

export const VERGE_PINCHES: readonly VergePinch[] = [{
  // 翠竹路 (way/265411001), 阿明手工小笼 frontage, tile 93_45. The hedge rows end at 68.4 m and restart at
  // 111.5 m, which leaves a car room to swing back into the lane behind the building's corner at 98 m.
  tile: [-3072, 1536],
  cuts: [[[7000, 19717], [6850, 19922]], [[11000, 20219], [11150, 20469]]],
}]

const EDGE_TOLERANCE = 3

/** Index of the ring edge that carries the point, or -1. */
function edgeAt(ring: readonly Pair[], [x, z]: Pair): number {
  return ring.findIndex(([ax, az], i) => {
    const [bx, bz] = ring[(i + 1) % ring.length], dx = bx - ax, dz = bz - az, length2 = dx * dx + dz * dz
    if (!length2) return false
    const t = ((x - ax) * dx + (z - az) * dz) / length2
    return t > 0 && t < 1 && Math.abs((x - ax) * dz - (z - az) * dx) <= EDGE_TOLERANCE * Math.sqrt(length2)
  })
}

/** The ring from point `p` on edge `from` forwards to point `q` on edge `to`, both included. */
function walk(ring: readonly Pair[], p: Pair, from: number, q: Pair, to: number): Pair[] {
  const out: Pair[] = [p]
  const along = (point: Pair) => Math.hypot(point[0] - ring[from][0], point[1] - ring[from][1])
  if (from !== to || along(q) < along(p)) {
    for (let i = (from + 1) % ring.length; ; i = (i + 1) % ring.length) {
      out.push(ring[i])
      if (i === to) break
    }
  }
  out.push(q)
  return out
}

const length = (line: readonly Pair[]) => line.reduce((sum, p, i) => i ? sum + Math.hypot(p[0] - line[i - 1][0], p[1] - line[i - 1][1]) : 0, 0)

const pinchesOf = (origin: readonly [number, number] | undefined) =>
  origin ? VERGE_PINCHES.filter(({tile}) => tile[0] === origin[0] && tile[1] === origin[1]) : []

/**
 * Splits the strip at the cuts and gives the stretch between them to the lane. The first piece keeps the strip's
 * index (road beds address paths by index); the other one is returned in `added`.
 */
export function openVergePinches(paths: readonly StreetPath[], origin: readonly [number, number] | undefined): {paths: StreetPath[]; added: StreetPath[]} {
  const out = paths.slice(), added: StreetPath[] = []
  for (const {cuts: [[roadA, laneA], [roadB, laneB]]} of pinchesOf(origin)) {
    const corners = [roadA, laneA, roadB, laneB]
    const verge = out.findIndex(([kind, ring, ...holes]) => kind === 4 && !holes.length && !!ring && corners.every(p => edgeAt(ring, p) >= 0))
    const lane = out.findIndex(([kind, ring, ...holes]) => kind === 5 && !holes.length && !!ring && edgeAt(ring, laneA) >= 0 && edgeAt(ring, laneB) >= 0)
    // Changing one side alone would overlap or leave a hole.
    if (verge < 0 || lane < 0) continue
    const strip = out[verge][1], ring = out[lane][1]
    const part = (from: readonly Pair[], p: Pair, q: Pair) => walk(from, p, edgeAt(from, p), q, edgeAt(from, q))
    const shorter = (p: Pair[], q: Pair[]) => length(p) <= length(q)
    // Which way round the strip leads from A to B along the carriageway?
    const forward = shorter(part(strip, roadA, roadB), part(strip, roadB, roadA))
    const roadSide = forward ? part(strip, roadA, roadB) : part(strip, roadB, roadA).reverse()
    out[verge] = [4, forward ? part(strip, laneA, roadA) : part(strip, roadA, laneA)]
    added.push([4, forward ? part(strip, roadB, laneB) : part(strip, laneB, roadB)])
    // The lane's boundary moves out to the carriageway between the cuts.
    out[lane] = [5, shorter(part(ring, laneA, laneB), part(ring, laneB, laneA))
      ? [...part(ring, laneB, laneA), ...roadSide]
      : [...part(ring, laneA, laneB), ...roadSide.slice().reverse()]]
  }
  return {paths: out, added}
}

/** True for roadside planting (tile-local metres) that stands in an opened stretch. */
export function inVergePinch(origin: readonly [number, number] | undefined, x: number, z: number): boolean {
  return pinchesOf(origin).some(({cuts: [[roadA, laneA], [roadB, laneB]]}) => {
    const ring = [roadA, roadB, laneB, laneA]
    let inside = false
    for (let i = 0, j = 3; i < 4; j = i++) {
      const [ax, az] = ring[i], [bx, bz] = ring[j]
      if ((az > z * 100) !== (bz > z * 100) && x * 100 < (bx - ax) * (z * 100 - az) / (bz - az) + ax) inside = !inside
    }
    return inside
  })
}
