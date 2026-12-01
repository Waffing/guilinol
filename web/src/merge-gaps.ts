// IDOK-729: where a dual carriageway joins a single two-way way, the frozen downtown tiles baked the shared OSM
// node as a three-arm junction. Kerbs, cycle lanes, sidewalks and planter strips stop at a junction clearance
// disc and leave bare ground on both sides, although the road simply continues (南环路, node 2535550240,
// ways 39978003 / 259020547 / 259020539 — no crossing or signal within 70 m).
// Each listed side is rebuilt between two station lines: the baked pieces are clipped back to the stations and
// every band is bridged by one quad, so neighbouring bands share edges and no ground shows through.
// Applied to the decoded street paths, so surfaces, kerb walls and collision all close together.

type Pair = [number, number]
type StreetPath = [number, ...Pair[][]]

interface MergeSide {
  /** Band boundaries on the station line before the gap, from the road edge outwards (chunk-local cm). */
  before: readonly Pair[]
  /** The same boundaries on the station line after the gap. */
  after: readonly Pair[]
  /** Surface kind of each band between consecutive boundaries. */
  kinds: readonly number[]
  /** Carriageway patch along the kerb, covering the baked junction notch. */
  road: readonly Pair[]
}

interface MergeGap {
  tile: Pair
  sides: readonly MergeSide[]
}

export const MERGE_GAPS: readonly MergeGap[] = [{
  // 南环路 at 福旺路, tile 99_42.
  tile: [-1536, 768],
  sides: [{
    before: [[5200, 19915], [5212, 19896], [5332, 19706], [5417, 19572], [5435, 19543], [5486, 19463]],
    after: [[7250, 20630], [7258, 20610], [7342, 20401], [7400, 20254], [7413, 20222], [7448, 20134]],
    kinds: [4, 5, 1, 6, 1],
    road: [[5200, 19915], [7250, 20630], [7135, 20961], [5085, 20246]],
  }, {
    before: [[5050, 20762], [5042, 20782], [4956, 20990], [4896, 21137], [4883, 21169], [4847, 21257]],
    after: [[6750, 21723], [6742, 21743], [6659, 21953], [6600, 22100], [6587, 22132], [6552, 22220]],
    kinds: [4, 5, 1, 6, 1],
    road: [[5050, 20762], [6750, 21723], [6922, 21419], [5222, 20458]],
  }],
}]

const BAND_KINDS = new Set([1, 4, 5, 6])
/** How far past a station a baked piece may reach and still belong to the gap (cm). */
const REACH = 2000, SLACK = 60, SNAP = 15

function signedArea2(ring: readonly Pair[]): number {
  let sum = 0
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i], b = ring[(i + 1) % ring.length]
    sum += a[0] * b[1] - b[0] * a[1]
  }
  return sum
}

/** Clockwise in x/z like the baked rings (negative signed area). */
const baked = (ring: Pair[]): Pair[] => signedArea2(ring) > 0 ? ring.reverse() : ring

interface Station {
  origin: Pair
  /** Unit vector along the station, from the road edge outwards. */
  along: Pair
  length: number
  /** Unit normal pointing into the gap. */
  inward: Pair
  points: readonly Pair[]
}

function station(points: readonly Pair[], towards: Pair): Station {
  const origin = points[0], end = points[points.length - 1]
  const length = Math.hypot(end[0] - origin[0], end[1] - origin[1])
  const along: Pair = [(end[0] - origin[0]) / length, (end[1] - origin[1]) / length]
  let inward: Pair = [-along[1], along[0]]
  if ((towards[0] - origin[0]) * inward[0] + (towards[1] - origin[1]) * inward[1] < 0) inward = [-inward[0], -inward[1]]
  return {origin, along, length, inward, points}
}

const depth = (s: Station, p: Pair) => (p[0] - s.origin[0]) * s.inward[0] + (p[1] - s.origin[1]) * s.inward[1]
const lateral = (s: Station, p: Pair) => (p[0] - s.origin[0]) * s.along[0] + (p[1] - s.origin[1]) * s.along[1]

/** A baked band piece that runs up to the station and on into the gap. */
function reachesGap(s: Station, ring: readonly Pair[]): boolean {
  let behind = false, inside = false
  for (const p of ring) {
    const d = depth(s, p), t = lateral(s, p)
    if (t < -SLACK || t > s.length + SLACK) continue
    if (d < -1) behind = true
    else if (d > 1 && d < REACH) inside = true
  }
  return behind && inside
}

/** Keeps the part of the ring behind the station, snapping cut points onto the band boundaries. */
function clipBehind(s: Station, ring: readonly Pair[]): Pair[] {
  const snap = (p: Pair): Pair => {
    for (const q of s.points) if (Math.hypot(p[0] - q[0], p[1] - q[1]) <= SNAP) return [q[0], q[1]]
    return [Math.round(p[0]), Math.round(p[1])]
  }
  const out: Pair[] = []
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i], b = ring[(i + 1) % ring.length], da = depth(s, a), db = depth(s, b)
    if (da <= 0) out.push(a)
    if ((da <= 0) !== (db <= 0)) {
      const t = da / (da - db)
      const cut = snap([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t])
      const last = out[out.length - 1]
      if (!last || last[0] !== cut[0] || last[1] !== cut[1]) out.push(cut)
    }
  }
  return out
}

/**
 * Rebuilds the listed merge gaps of one tile. Clipped pieces keep their indices (road beds address paths by
 * index); the bridging bands are returned separately for the caller to append.
 */
export function fillMergeGaps(
  paths: StreetPath[],
  origin: readonly [number, number] | undefined,
  edgeKey: (ax: number, az: number, bx: number, bz: number) => string,
): {paths: StreetPath[]; added: StreetPath[]; skipCurbEdges: string[]} {
  const added: StreetPath[] = [], skipCurbEdges: string[] = []
  if (!origin) return {paths, added, skipCurbEdges}
  for (const gap of MERGE_GAPS) {
    if (origin[0] !== gap.tile[0] || origin[1] !== gap.tile[1]) continue
    for (const side of gap.sides) {
      const stations = [station(side.before, side.after[0]), station(side.after, side.before[0])]
      paths = paths.map((path): StreetPath => {
        if (!BAND_KINDS.has(path[0]) || path.length !== 2 || !path[1] || path[1].length < 3) return path
        let ring = path[1]
        for (const s of stations) {
          if (!reachesGap(s, ring)) continue
          const kept = clipBehind(s, ring)
          if (kept.length >= 3) ring = kept
        }
        return ring === path[1] ? path : [path[0], ring]
      })
      side.kinds.forEach((kind, k) => {
        const a = side.before, b = side.after
        added.push([kind, baked([[...a[k]], [...a[k + 1]], [...b[k + 1]], [...b[k]]] as Pair[])])
        // The joints to the clipped kerb pieces are inside one continuous kerb.
        if (kind === 4) skipCurbEdges.push(edgeKey(a[k][0], a[k][1], a[k + 1][0], a[k + 1][1]), edgeKey(b[k][0], b[k][1], b[k + 1][0], b[k + 1][1]))
      })
      added.push([0, baked(side.road.map(([x, z]): Pair => [x, z]))])
    }
  }
  return {paths, added, skipCurbEdges}
}
