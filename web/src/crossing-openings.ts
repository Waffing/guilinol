// IDOK-699: zebras drawn across both carriageways of a divided road need an opening in the central divider.
// The baked dividers only know the baked crosswalks, while road-markings.ts places its own zebras.
// Cutting the decor list keeps the drawn divider and its collider in step.

/** A zebra that spans a central median, in tile-local metres. `u` runs along the road, `r` across it. */
export interface DividedCrossing {
  x: number
  z: number
  ux: number
  uz: number
  rx: number
  rz: number
  tMin: number
  tMax: number
  /** Length of the bars along the road. */
  depth: number
}

const CLEARANCE_M = 0.3
/** A remnant on the junction side shorter than this is a stray block, not a refuge nose. */
const MIN_NOSE_M = 1.6
const MIN_PIECE_M = 0.25
const MEDIAN_KINDS = new Set([1, 2, 7, 12])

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

function crossedBy(c: DividedCrossing, [ax, az, bx, bz]: Span): boolean {
  const dx = bx - ax, dz = bz - az, len = Math.hypot(dx, dz)
  if (len < 1e-3 || Math.abs(dx * c.ux + dz * c.uz) < len * .94) return false
  const t = ((ax + bx) / 2 - c.x) * c.rx + ((az + bz) / 2 - c.z) * c.rz
  return t > c.tMin && t < c.tMax
}

export function openDividersAtCrossings(decor: readonly (readonly number[])[], crossings: readonly DividedCrossing[]): readonly (readonly number[])[] {
  let items = decor
  for (const c of crossings) {
    const along = (x: number, z: number) => (x - c.x) * c.ux + (z - c.z) * c.uz
    const half = c.depth / 2 + CLEARANCE_M
    let lo = -half, hi = half, hit = false
    const spans = items.map(item => {
      if (!MEDIAN_KINDS.has(item[0])) return null
      const span = spanOf(item)
      if (!crossedBy(c, span)) return null
      const a = along(span[0], span[1]), b = along(span[2], span[3])
      if (Math.max(a, b) < -half - 14 || Math.min(a, b) > half + 14) return null
      if (Math.max(a, b) > -half && Math.min(a, b) < half) hit = true
      return {span, a, b}
    })
    if (!hit) continue
    // Swallow a remnant too short to stand on its own, on either side.
    for (const side of [1, -1]) {
      let end = half
      const ranges = spans.flatMap(s => s ? [[Math.min(s.a * side, s.b * side), Math.max(s.a * side, s.b * side)]] : []).sort((p, q) => p[0] - q[0])
      for (const [from, to] of ranges) if (from <= end + .5 && to > end) end = to
      if (end > half && end - half < MIN_NOSE_M) {
        if (side > 0) hi = end + .05
        else lo = -end - .05
      }
    }
    items = items.flatMap((item, i) => {
      const s = spans[i]
      if (!s || Math.max(s.a, s.b) <= lo || Math.min(s.a, s.b) >= hi) return [item]
      const at = (v: number): [number, number] => {
        const f = (v - s.a) / (s.b - s.a)
        return [s.span[0] + (s.span[2] - s.span[0]) * f, s.span[1] + (s.span[3] - s.span[1]) * f]
      }
      const out: (readonly number[])[] = []
      const keep = (v0: number, v1: number) => { if (Math.abs(v1 - v0) >= MIN_PIECE_M) out.push(pieceOf(item, [...at(v0), ...at(v1)] as Span)) }
      const rising = s.b > s.a
      const first = rising ? lo : hi, last = rising ? hi : lo
      if (rising ? s.a < first : s.a > first) keep(s.a, first)
      if (rising ? s.b > last : s.b < last) keep(last, s.b)
      return out
    })
  }
  return items
}
