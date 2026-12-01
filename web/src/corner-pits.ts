// Junction `clear` circles in the baked GL04 streets bite a piece out of the roadside sidewalk,
// while the carriageway keeps its square corner. The pocket in between shows bare terrain (IDOK-628).
// Pave each enclosed pocket: sidewalk up to a rounded kerb return, asphalt outside it.

type Pair = [number, number]
type StreetPath = [number, ...Pair[][]]
interface Edge {ax: number; az: number; bx: number; bz: number; kind: number}
interface Hit {angle: number; distance: number; kind: number}

export interface CornerPit {
  corner: Pair; area: number; asphalt: StreetPath; sidewalk: StreetPath
  /** Edges along the closed seam, old and new, that no longer need a kerb face. */
  seams: [Pair, Pair][]
}

// All lengths in chunk-local centimetres.
const REACH = 700, MIN_REACH = 40, CELL = 800
const MIN_WEDGE = Math.PI * .2, MAX_WEDGE = Math.PI * .86

function area2(ring: readonly Pair[]) {
  let sum = 0
  for (let i = 0; i < ring.length; i++) {
    const [ax, az] = ring[i], [bx, bz] = ring[(i + 1) % ring.length]
    sum += ax * bz - bx * az
  }
  return sum
}

function inRing(x: number, z: number, ring: readonly Pair[]) {
  let inside = false
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [ax, az] = ring[i], [bx, bz] = ring[j]
    if ((az > z) !== (bz > z) && x < (bx - ax) * (z - az) / (bz - az) + ax) inside = !inside
  }
  return inside
}

/** The bite is one arc of a `clear` circle, centred on the junction side of the corner. */
function isClearArc(points: readonly Pair[], corner: Pair) {
  const [a, b, c] = [points[0], points[points.length >> 1], points[points.length - 1]]
  const d = 2 * (a[0] * (b[1] - c[1]) + b[0] * (c[1] - a[1]) + c[0] * (a[1] - b[1]))
  if (Math.abs(d) < 1) return false
  const [sa, sb, sc] = [a, b, c].map(([x, z]) => x * x + z * z)
  const x = (sa * (b[1] - c[1]) + sb * (c[1] - a[1]) + sc * (a[1] - b[1])) / d
  const z = (sa * (c[0] - b[0]) + sb * (a[0] - c[0]) + sc * (b[0] - a[0])) / d
  const radius = Math.hypot(a[0] - x, a[1] - z)
  return radius > 400 && radius < 2500 && Math.hypot(corner[0] - x, corner[1] - z) < radius
    && points.every(([px, pz]) => Math.abs(Math.hypot(px - x, pz - z) - radius) < 12)
}

export function findCornerPits(paths: readonly StreetPath[], lowerFrom = Infinity): CornerPit[] {
  const grid = new Map<number, Edge[]>()
  const cellKey = (column: number, row: number) => (column + 4) * 64 + row + 4
  const edges: Edge[] = []
  const polygons: {rings: Pair[][]; x0: number; x1: number; z0: number; z1: number}[] = []
  for (const [kind, ...rings] of paths) {
    if (![0, 1, 4, 5, 6].includes(kind) || !rings[0] || rings[0].length < 3) continue
    const xs = rings[0].map(p => p[0]), zs = rings[0].map(p => p[1])
    polygons.push({rings, x0: Math.min(...xs), x1: Math.max(...xs), z0: Math.min(...zs), z1: Math.max(...zs)})
    for (const ring of rings) ring.forEach(([ax, az], i) => {
      const [bx, bz] = ring[(i + 1) % ring.length]
      edges.push({ax, az, bx, bz, kind})
    })
  }
  for (const edge of edges) {
    for (let col = Math.floor(Math.min(edge.ax, edge.bx) / CELL); col <= Math.floor(Math.max(edge.ax, edge.bx) / CELL); col++)
      for (let row = Math.floor(Math.min(edge.az, edge.bz) / CELL); row <= Math.floor(Math.max(edge.az, edge.bz) / CELL); row++) {
        const key = cellKey(col, row), list = grid.get(key)
        if (list) list.push(edge); else grid.set(key, [edge])
      }
  }
  const covered = (x: number, z: number) => polygons.some(p => x >= p.x0 && x <= p.x1 && z >= p.z0 && z <= p.z1
    && inRing(x, z, p.rings[0]) && !p.rings.slice(1).some(hole => inRing(x, z, hole)))
  const pits: CornerPit[] = []

  paths.forEach(([kind, ...rings], index) => {
    if (kind !== 0 || index >= lowerFrom) return
    rings.forEach((ring, ringIndex) => {
      if (ring.length < 3) return
      // Walk with the carriageway on the left-hand side of every edge.
      const orient = (area2(ring) > 0 ? 1 : -1) * (ringIndex ? -1 : 1)
      for (let i = 0; i < ring.length; i++) {
        const V = ring[i]
        const prev = ring[(i + ring.length - orient) % ring.length], next = ring[(i + ring.length + orient) % ring.length]
        const start = Math.atan2(prev[1] - V[1], prev[0] - V[0])
        let wedge = Math.atan2(next[1] - V[1], next[0] - V[0]) - start
        if (wedge <= 0) wedge += Math.PI * 2
        if (wedge < MIN_WEDGE || wedge > MAX_WEDGE) continue
        const mid = start + wedge / 2
        if (covered(V[0] + Math.cos(mid) * 12, V[1] + Math.sin(mid) * 12)) continue

        const near = new Set<Edge>()
        for (let col = Math.floor((V[0] - REACH) / CELL); col <= Math.floor((V[0] + REACH) / CELL); col++)
          for (let row = Math.floor((V[1] - REACH) / CELL); row <= Math.floor((V[1] + REACH) / CELL); row++)
            for (const edge of grid.get(cellKey(col, row)) ?? []) near.add(edge)

        const cast = (offset: number): Hit | null => {
          const angle = start + offset, dx = Math.cos(angle), dz = Math.sin(angle)
          let best: Hit | null = null
          for (const e of near) {
            const ex = e.bx - e.ax, ez = e.bz - e.az, det = dx * ez - dz * ex
            if (Math.abs(det) < 1e-9) continue
            const px = e.ax - V[0], pz = e.az - V[1]
            const distance = (px * ez - pz * ex) / det, along = (px * dz - pz * dx) / det
            if (distance < 3 || distance > REACH || along < -1e-7 || along > 1 + 1e-7) continue
            // Paving beats a coincident road edge, so shared boundaries count as paved.
            if (!best || distance < best.distance - .5 || (distance < best.distance + .5 && e.kind && !best.kind))
              best = {angle: offset, distance, kind: e.kind}
          }
          return best
        }
        const margin = .012, offsets = [margin, wedge - margin]
        for (let k = 1; k < 12; k++) offsets.push(wedge * k / 12)
        for (const e of near) if (e.kind) {
          const x = e.ax - V[0], z = e.az - V[1]
          if (Math.hypot(x, z) > REACH) continue
          let offset = (Math.atan2(z, x) - start) % (Math.PI * 2)
          if (offset < 0) offset += Math.PI * 2
          if (offset > margin && offset < wedge - margin) offsets.push(offset)
        }
        offsets.sort((a, b) => a - b)
        const hits: Hit[] = []
        for (const offset of offsets) {
          if (hits.length && offset - hits[hits.length - 1].angle < 1e-4) continue
          const hit = cast(offset)
          // Every direction must end on sidewalk or tactile paving, otherwise this is open ground.
          if (!hit || (hit.kind !== 1 && hit.kind !== 6)) { hits.length = 0; break }
          hits.push(hit)
        }
        if (hits.length < 6) continue
        const at = (offset: number, distance: number): Pair =>
          [V[0] + Math.cos(start + offset) * distance, V[1] + Math.sin(start + offset) * distance]
        const arc = hits.map(hit => at(hit.angle, hit.distance))
        if (!isClearArc(arc, V)) continue
        const first = hits[0].distance, last = hits[hits.length - 1].distance
        if (Math.min(first, last) < MIN_REACH) continue
        if (arc.some(([x, z]) => x < 5 || x > 25595 || z < 5 || z > 25595)) continue

        // Both kerb lines must run straight all the way to the bite, or only part of the pocket would close.
        const onRoad = ([x, z]: Pair) => {
          for (const e of near) {
            if (e.kind) continue
            const ex = e.bx - e.ax, ez = e.bz - e.az
            const t = Math.max(0, Math.min(1, ((x - e.ax) * ex + (z - e.az) * ez) / (ex * ex + ez * ez || 1)))
            if (Math.hypot(x - e.ax - ex * t, z - e.az - ez * t) < 6) return true
          }
          return false
        }
        if (!onRoad(at(0, first)) || !onRoad(at(wedge, last))) continue

        const round = ([x, z]: Pair): Pair => [Math.round(x), Math.round(z)]
        const outline = (tuck: number) => {
          // The two outer rays sit a hair off the kerb lines; put their ends back on them.
          const pts = hits.map((hit, k) => at(k === 0 ? 0 : k === hits.length - 1 ? wedge : hit.angle, hit.distance + tuck))
          return pts.map(round).filter((p, k, all) => !k || Math.hypot(p[0] - all[k - 1][0], p[1] - all[k - 1][1]) > 2)
        }
        const radius = Math.min(250, .8 * Math.min(first, last))
        const kerb: Pair[] = []
        for (let k = 0; k <= 8; k++) {
          const t = k / 8, a = at(wedge, radius * (1 - t) ** 2), b = at(0, radius * t * t)
          kerb.push(round([a[0] + b[0] - V[0], a[1] + b[1] - V[1]]))
        }
        const asphalt = [[V[0], V[1]] as Pair, ...outline(12)]
        const seam = outline(0), paved = outline(1)
        const onSeam = (x: number, z: number) => seam.some(p => Math.hypot(p[0] - x, p[1] - z) < 4)
        const seams: [Pair, Pair][] = paved.slice(1).map((p, k) => [paved[k], p])
        for (const e of near) if (e.kind === 1 && onSeam(e.ax, e.az) && onSeam(e.bx, e.bz))
          seams.push([[e.ax, e.az], [e.bx, e.bz]])
        pits.push({
          corner: V, seams, area: Math.abs(area2([V, ...arc])) / 2e4,
          asphalt: [0, asphalt], sidewalk: [1, [...paved, ...kerb]],
        })
      }
    })
  })
  return pits
}
