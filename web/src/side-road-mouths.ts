// IDOK-772: OSM often ends a side way a few metres short of the main road, so the bake never joined them.
// The main road's sidewalk, cycle lane and planter strip then run straight across the side road's mouth, and the
// side road reads as a dead end walled off by a hedge. scripts/scan-side-road-mouths.py lists every such mouth in
// the built world; here each one is opened: the roadside strips are cut back to the side road's kerb lines, the
// mouth is paved, and hedges, rails, lamps, tree beds and trees standing in it are removed.
import MOUTH_LIST from './side-road-mouths.json'

type Pair = [number, number]
type StreetPath = [number, ...Pair[][]]

export interface SideRoadMouth {
  node: number
  street: string
  main: string
  /** World metres: the side road's centre line where its asphalt ends. */
  p: readonly number[]
  /** Unit vector along the side road, towards the main road. */
  u: readonly number[]
  /** Unit vector along the main road. */
  t: readonly number[]
  /** Metres from `p` to the main road's asphalt, along `u`. */
  depth: number
  /** Side road asphalt half widths (m) on the -n and +n side, n = (-u.z, u.x). */
  left: number
  right: number
}

export const SIDE_ROAD_MOUTHS: readonly SideRoadMouth[] = MOUTH_LIST

const BAND_KINDS = new Set([1, 4, 5, 6])
/** Decor drawn along a line (rails, hedges, fences, kerb marks): cut to the mouth. Other decor is dropped inside it. */
const LINE_DECOR = new Set([1, 2, 5, 6, 7, 8, 9, 10, 12, 13, 14, 15])
const FAR_OVERLAP_M = .3
const DECOR_CLEAR_M = .3
const MIN_PIECE_M = .25
/** The strips are cut from this far behind the side road's asphalt end; the paving reaches further back. */
const STRIP_NEAR_M = .6

/** A mouth in a local frame: `b` across the side road, `d` along it measured between lines parallel to the main road. */
export interface MouthFrame {
  px: number
  pz: number
  ux: number
  uz: number
  nx: number
  nz: number
  /** Normal of the main road direction, scaled so that d(p + u·s) = s. */
  mx: number
  mz: number
  left: number
  right: number
  near: number
  far: number
}

export function mouthFrame(mouth: SideRoadMouth, origin: readonly [number, number] = [0, 0]): MouthFrame {
  const [ux, uz] = mouth.u, [tx, tz] = mouth.t
  let mx = -tz, mz = tx
  const scale = ux * mx + uz * mz
  mx /= scale; mz /= scale
  // Reach back over the side road's rounded end cap, so its corners are paved too.
  const near = -(Math.min(Math.max(mouth.left, mouth.right), 4) + .4)
  return {
    px: mouth.p[0] - origin[0], pz: mouth.p[1] - origin[1], ux, uz, nx: -uz, nz: ux, mx, mz,
    left: mouth.left, right: mouth.right, near, far: mouth.depth + FAR_OVERLAP_M,
  }
}

const lateral = (f: MouthFrame, x: number, z: number) => (x - f.px) * f.nx + (z - f.pz) * f.nz
const depthOf = (f: MouthFrame, x: number, z: number) => (x - f.px) * f.mx + (z - f.pz) * f.mz

export function insideMouth(f: MouthFrame, x: number, z: number, pad = 0): boolean {
  const b = lateral(f, x, z), d = depthOf(f, x, z)
  return b >= -f.left - pad && b <= f.right + pad && d >= f.near - pad && d <= f.far + pad
}

/** Corner of the mouth at lateral offset `b` on the line d = `d` (metres, frame coordinates). */
function corner(f: MouthFrame, b: number, d: number): Pair {
  // q = p + n·b + u·a with d(q) = d.
  const a = d - b * (f.nx * f.mx + f.nz * f.mz)
  return [f.px + f.nx * b + f.ux * a, f.pz + f.nz * b + f.uz * a]
}

export function mouthQuad(f: MouthFrame): Pair[] {
  return [corner(f, -f.left, f.near), corner(f, f.right, f.near), corner(f, f.right, f.far), corner(f, -f.left, f.far)]
}

function signedArea2(ring: readonly Pair[]): number {
  let sum = 0
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i], b = ring[(i + 1) % ring.length]
    sum += a[0] * b[1] - b[0] * a[1]
  }
  return sum
}

function inRing(x: number, z: number, ring: readonly Pair[]): boolean {
  let inside = false
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [ax, az] = ring[i], [bx, bz] = ring[j]
    if ((az > z) !== (bz > z) && x < (bx - ax) * (z - az) / (bz - az) + ax) inside = !inside
  }
  return inside
}

interface Vertex {
  x: number
  z: number
  next: Vertex
  prev: Vertex
  /** Intersection vertices only. */
  cross?: {alpha: number; mate: Vertex; entry: boolean; seen: boolean}
}

function list(ring: readonly Pair[]): Vertex[] {
  const vertices = ring.map(([x, z]) => ({x, z}) as Vertex)
  vertices.forEach((v, i) => { v.next = vertices[(i + 1) % vertices.length]; v.prev = vertices[(i + vertices.length - 1) % vertices.length] })
  return vertices
}

function insertAfter(start: Vertex, v: Vertex) {
  // Keep intersections on one edge ordered by alpha.
  let at = start
  while (at.next.cross && at.next.cross.alpha < v.cross!.alpha) at = at.next
  v.prev = at; v.next = at.next; at.next.prev = v; at.next = v
}

/**
 * Greiner–Hormann difference `ring − hole` for a simple ring and a convex hole that do not share vertices or
 * collinear edges (the hole's corners are fractional, the baked rings are whole centimetres).
 * Returns the remaining pieces, or undefined when the shapes do not cross (caller decides).
 */
function subtract(ring: readonly Pair[], hole: readonly Pair[]): Pair[][] | undefined {
  const a = list(ring), b = list(hole)
  let crossings = 0
  for (const p of a) {
    const p2 = a[(a.indexOf(p) + 1) % a.length]
    for (const q of b) {
      const q2 = b[(b.indexOf(q) + 1) % b.length]
      const rx = p2.x - p.x, rz = p2.z - p.z, sx = q2.x - q.x, sz = q2.z - q.z
      const den = rx * sz - rz * sx
      if (Math.abs(den) < 1e-12) continue
      const t = ((q.x - p.x) * sz - (q.z - p.z) * sx) / den
      const u = ((q.x - p.x) * rz - (q.z - p.z) * rx) / den
      if (t <= 0 || t >= 1 || u <= 0 || u >= 1) continue
      const x = p.x + rx * t, z = p.z + rz * t
      const va = {x, z, cross: {alpha: t, entry: false, seen: false}} as Vertex
      const vb = {x, z, cross: {alpha: u, entry: false, seen: false}} as Vertex
      va.cross!.mate = vb; vb.cross!.mate = va
      insertAfter(p, va); insertAfter(q, vb)
      crossings++
    }
  }
  if (!crossings) return undefined
  // Entry flags: does walking forward at this crossing go into the other shape?
  const mark = (first: Vertex, inside: boolean) => {
    let status = !inside, v = first
    do {
      if (v.cross) { v.cross.entry = status; status = !status }
      v = v.next
    } while (v !== first)
  }
  mark(a[0], inRing(a[0].x, a[0].z, hole))
  mark(b[0], inRing(b[0].x, b[0].z, ring))
  // Difference: the ring is walked where it leaves the hole, so its flags flip.
  let v = a[0]
  do { if (v.cross) v.cross.entry = !v.cross.entry; v = v.next } while (v !== a[0])
  const pieces: Pair[][] = []
  for (;;) {
    let start: Vertex | undefined, w = a[0]
    do { if (w.cross && !w.cross.seen) { start = w; break } w = w.next } while (w !== a[0])
    if (!start) break
    const out: Pair[] = []
    let current = start
    let guard = 0
    do {
      current.cross!.seen = true; current.cross!.mate.cross!.seen = true
      const forward = current.cross!.entry
      do {
        current = forward ? current.next : current.prev
        out.push([current.x, current.z])
        if (++guard > 100000) return undefined
      } while (!current.cross)
      current = current.cross.mate
    } while (current !== start && current.cross!.mate !== start)
    pieces.push(out)
  }
  return pieces
}

/** Sutherland–Hodgman: the ring clipped to a convex polygon (any winding). Exact in area. */
function clipConvex(ring: readonly Pair[], convex: readonly Pair[]): Pair[] {
  const orientation = Math.sign(signedArea2(convex as Pair[]))
  let out: Pair[] = ring.slice()
  for (let i = 0; i < convex.length && out.length; i++) {
    const [ax, az] = convex[i], [bx, bz] = convex[(i + 1) % convex.length]
    const side = ([x, z]: Pair) => orientation * ((bx - ax) * (z - az) - (bz - az) * (x - ax))
    const input = out
    out = []
    for (let j = 0; j < input.length; j++) {
      const p = input[j], q = input[(j + 1) % input.length], sp = side(p), sq = side(q)
      if (sp >= 0) out.push(p)
      if ((sp >= 0) !== (sq >= 0)) {
        const k = sp / (sp - sq)
        out.push([p[0] + (q[0] - p[0]) * k, p[1] + (q[1] - p[1]) * k])
      }
    }
  }
  return out
}

const roundRing = (ring: readonly Pair[]): Pair[] => {
  const out: Pair[] = []
  for (const [x, z] of ring) {
    const p: Pair = [Math.round(x), Math.round(z)], last = out[out.length - 1]
    if (!last || last[0] !== p[0] || last[1] !== p[1]) out.push(p)
  }
  while (out.length > 1 && out[0][0] === out[out.length - 1][0] && out[0][1] === out[out.length - 1][1]) out.pop()
  // Rounding can fold a hair-thin sliver into a spike that doubles back on itself; drop such vertices.
  for (let changed = true; changed && out.length > 3;) {
    changed = false
    for (let i = 0; i < out.length && out.length > 3; i++) {
      const a = out[(i + out.length - 1) % out.length], b = out[i], c = out[(i + 1) % out.length]
      const cross = (b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0])
      const dot = (b[0] - a[0]) * (c[0] - b[0]) + (b[1] - a[1]) * (c[1] - b[1])
      if (cross === 0 && dot <= 0 || a[0] === c[0] && a[1] === c[1]) { out.splice(i, 1); changed = true; i-- }
    }
  }
  return out
}

/** The part of the mouth the roadside strips are cut from (cm), slightly offset off the whole-centimetre grid. */
export function stripHole(f: MouthFrame): Pair[] {
  const near = -STRIP_NEAR_M, far = f.far
  return [corner(f, -f.left, near), corner(f, f.right, near), corner(f, f.right, far), corner(f, -f.left, far)]
    .map(([x, z]): Pair => [x * 100 + .0137, z * 100 + .0071])
}

type Cut = {pieces: Pair[][]} | 'untouched' | 'complex'

/** Cuts a roadside strip (chunk-local cm ring) out of the mouth. */
export function cutStrip(f: MouthFrame, ring: readonly Pair[]): Cut {
  const hole = stripHole(f)
  const xs = hole.map(([x]) => x), zs = hole.map(([, z]) => z)
  const minX = Math.min(...xs), maxX = Math.max(...xs), minZ = Math.min(...zs), maxZ = Math.max(...zs)
  if (ring.every(([x]) => x < minX) || ring.every(([x]) => x > maxX) || ring.every(([, z]) => z < minZ) || ring.every(([, z]) => z > maxZ)) return 'untouched'
  const pieces = subtract(ring, hole)
  if (!pieces) {
    if (inRing(ring[0][0], ring[0][1], hole)) return {pieces: []}
    // A mouth entirely inside one strip would need a hole in it; not a shape the bake makes.
    return inRing(hole[0][0], hole[0][1], ring) ? 'complex' : 'untouched'
  }
  const kept = pieces.map(roundRing).filter(piece => piece.length >= 3 && Math.abs(signedArea2(piece)) >= 100)
  // The pieces must account for the strip minus its overlap with the mouth, or the shapes were degenerate.
  const area = Math.abs(signedArea2(ring as Pair[])) / 2, overlap = Math.abs(signedArea2(clipConvex(ring, hole))) / 2
  const rawArea = pieces.reduce((sum, piece) => sum + Math.abs(signedArea2(piece)) / 2, 0)
  if (Math.abs(rawArea - (area - overlap)) > Math.max(400, area * .01)) return 'complex'
  // Pieces keep the strip's winding.
  const sign = Math.sign(signedArea2(ring as Pair[]))
  return {pieces: kept.map(piece => Math.sign(signedArea2(piece)) === sign ? piece : piece.reverse())}
}

export function tileMouths(origin: readonly [number, number] | undefined, list: readonly SideRoadMouth[] = SIDE_ROAD_MOUTHS): MouthFrame[] {
  if (!origin) return []
  const frames: MouthFrame[] = []
  for (const mouth of list) {
    const frame = mouthFrame(mouth, origin)
    const quad = mouthQuad(frame)
    if (quad.every(([x]) => x < -2) || quad.every(([x]) => x > 258) || quad.every(([, z]) => z < -2) || quad.every(([, z]) => z > 258)) continue
    frames.push(frame)
  }
  return frames
}

export interface MouthOpening {
  paths: StreetPath[]
  /** Paving for the mouths and the strip pieces split off on the far kerb line, to append after `paths`. */
  added: StreetPath[]
  /** Strips that crossed a mouth in a way the cut does not handle; left as baked. */
  complex: number
}

/**
 * Opens the mouths that touch this tile. Strip pieces on the -n side keep their path index (road beds and the
 * lower/platform ranges address paths by index); the pieces on the +n side and the paving are returned in `added`.
 * Only paths before `editableEnd` are cut (lower-deck paths after it stay as baked).
 */
/**
 * Paving for the mouth: the quad minus the asphalt already there (the side road's rounded end, the main road's
 * edge), because overlapping carriageway triangles render as a lighter patch.
 */
function paveMouth(f: MouthFrame, paths: readonly StreetPath[]): StreetPath[] {
  let pieces: Pair[][] = [mouthQuad(f).map(([x, z]): Pair => [x * 100 + .0137, z * 100 + .0071])]
  const xs = pieces[0].map(([x]) => x), zs = pieces[0].map(([, z]) => z)
  const minX = Math.min(...xs), maxX = Math.max(...xs), minZ = Math.min(...zs), maxZ = Math.max(...zs)
  for (const path of paths) {
    const ring = path[1]
    if (path[0] !== 0 || !ring || ring.length < 3) continue
    if (ring.every(([x]) => x < minX) || ring.every(([x]) => x > maxX) || ring.every(([, z]) => z < minZ) || ring.every(([, z]) => z > maxZ)) continue
    pieces = pieces.flatMap(piece => {
      const rest = subtract(piece, ring)
      if (rest) return rest
      // No crossing: the asphalt covers the piece, lies inside it (left alone), or misses it.
      return piece.every(([x, z]) => inRing(x, z, ring)) ? [] : [piece]
    })
  }
  return pieces.map(roundRing).filter(piece => piece.length >= 3 && Math.abs(signedArea2(piece)) >= 100)
    .map((piece): StreetPath => [0, signedArea2(piece) > 0 ? piece.reverse() : piece])
}

export function openSideRoadMouths(paths: readonly StreetPath[], frames: readonly MouthFrame[], editableEnd = paths.length): MouthOpening {
  const out = paths.slice()
  const pieces: StreetPath[] = [], paving: StreetPath[] = []
  let complex = 0
  for (const f of frames) {
    const cutPath = (path: StreetPath): StreetPath[] | undefined => {
      if (!BAND_KINDS.has(path[0]) || !path[1] || path[1].length < 3) return
      if (path.length !== 2) {
        if (path[1].some(([x, z]) => insideMouth(f, x / 100, z / 100))) complex++
        return
      }
      const cut = cutStrip(f, path[1])
      if (cut === 'untouched') return
      if (cut === 'complex') { complex++; return }
      return cut.pieces.map((piece): StreetPath => [path[0], piece])
    }
    for (let index = 0; index < Math.min(out.length, editableEnd); index++) {
      const result = cutPath(out[index])
      if (!result) continue
      const [first, ...rest] = result
      // A strip fully inside the mouth keeps its index as an empty path.
      out[index] = first ?? [out[index][0], []]
      pieces.push(...rest)
    }
    // Pieces split off at an earlier mouth may reach into this one.
    for (let i = pieces.length - 1; i >= 0; i--) {
      const result = cutPath(pieces[i])
      if (result) pieces.splice(i, 1, ...result)
    }
    paving.push(...paveMouth(f, out.slice(0, Math.min(out.length, editableEnd))))
  }
  return {paths: out, added: [...pieces, ...paving], complex}
}

export function inAnyMouth(frames: readonly MouthFrame[], x: number, z: number, pad = 0): boolean {
  return frames.some(f => insideMouth(f, x, z, pad))
}

type Span = [ax: number, az: number, bx: number, bz: number]

function spanOf(item: readonly number[]): Span {
  if (item[8] !== undefined) return [item[5] / 100, item[6] / 100, item[7] / 100, item[8] / 100]
  const x = item[1] / 10, z = item[2] / 10, half = (item[4] ?? 0) / 20
  const dx = Math.cos(item[3] / 100) * half, dz = Math.sin(item[3] / 100) * half
  return [x - dx, z - dz, x + dx, z + dz]
}

function pieceOf(item: readonly number[], [ax, az, bx, bz]: Span): number[] {
  const out = [item[0], Math.round((ax + bx) * 5), Math.round((az + bz) * 5), item[3], Math.round(Math.hypot(bx - ax, bz - az) * 10)]
  if (item[8] !== undefined) out.push(Math.round(ax * 100), Math.round(az * 100), Math.round(bx * 100), Math.round(bz * 100))
  return out
}

/** Cuts line decor (hedges, rails, fences) at the mouths and drops point decor standing in them. Tile-local decor. */
export function openMouthDecor(decor: readonly (readonly number[])[], frames: readonly MouthFrame[]): readonly (readonly number[])[] {
  if (!frames.length) return decor
  let items = decor
  for (const f of frames) {
    const lo = -f.left - DECOR_CLEAR_M, hi = f.right + DECOR_CLEAR_M
    items = items.flatMap(item => {
      if (!LINE_DECOR.has(item[0])) return insideMouth(f, item[1] / 10, item[2] / 10, DECOR_CLEAR_M) ? [] : [item]
      const span = spanOf(item)
      const ba = lateral(f, span[0], span[1]), bb = lateral(f, span[2], span[3])
      if (Math.max(ba, bb) <= lo || Math.min(ba, bb) >= hi) return [item]
      // Only the stretch between the kerb lines is removed, and only where it lies across the mouth.
      const at = (b: number): Pair => {
        if (Math.abs(bb - ba) < 1e-6) return [span[0], span[1]]
        const k = (b - ba) / (bb - ba)
        return [span[0] + (span[2] - span[0]) * k, span[1] + (span[3] - span[1]) * k]
      }
      const from = Math.max(Math.min(ba, bb), lo), to = Math.min(Math.max(ba, bb), hi)
      const mid = at((from + to) / 2), d = depthOf(f, mid[0], mid[1])
      if (d < f.near - DECOR_CLEAR_M || d > f.far + DECOR_CLEAR_M) return [item]
      const out: number[][] = []
      const keep = (b0: number, b1: number) => {
        const a = at(b0), b = at(b1)
        if (Math.hypot(b[0] - a[0], b[1] - a[1]) >= MIN_PIECE_M) out.push(pieceOf(item, [...a, ...b] as Span))
      }
      // Keep the original direction of the piece.
      const rising = bb > ba
      if (rising) { if (ba < lo) keep(ba, lo); if (bb > hi) keep(hi, bb) }
      else { if (ba > hi) keep(ba, hi); if (bb < lo) keep(lo, bb) }
      return out
    })
  }
  return items
}

let worldFrames: MouthFrame[] | undefined
/** World-coordinate test for things placed outside the street worker (trees). */
export function inSideRoadMouth(x: number, z: number, pad = 0): boolean {
  worldFrames ??= SIDE_ROAD_MOUTHS.map(mouth => mouthFrame(mouth))
  return inAnyMouth(worldFrames, x, z, pad)
}
