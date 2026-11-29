// Central divider of Lize Bridge (IDOK-680). OSM maps the two carriageways as separate bridge ways with a
// wedge between them, and the baked median rail stops at the west bridgehead. Rail heights are read
// from the packed deck, so a regraded deck stays correct. The landmark paves the wedge (IDOK-678).

/** Tile-local divider support line: [east, south, deck level]. */
export type DeckLine = [number, number, number][]

// Tile-local metres. The west end is the exact end of the baked rail; the east end stops short of Yiwu Road.
const START = [134.37, 53.71] as const
const END = [249.5, 84.6] as const
const STEP = 1
const REACH = 1.6

export function isLizeMedianTile(x: number, z: number) { return x === -1792 && z === -256 }

function deckLevel(deck: Float32Array, x: number, z: number) {
  let level = -Infinity
  for (let i = 0; i < deck.length; i += 9) {
    const ax = deck[i], az = deck[i + 2]
    const ux = deck[i + 3] - ax, uz = deck[i + 5] - az, vx = deck[i + 6] - ax, vz = deck[i + 8] - az
    const det = ux * vz - vx * uz
    if (Math.abs(det) < 1e-6) continue
    const s = ((x - ax) * vz - vx * (z - az)) / det, t = (ux * (z - az) - (x - ax) * uz) / det
    if (s < -1e-4 || t < -1e-4 || s + t > 1.0001) continue
    level = Math.max(level, deck[i + 1] + s * (deck[i + 4] - deck[i + 1]) + t * (deck[i + 7] - deck[i + 1]))
  }
  return level
}

/** Rail segments and their support line. Over the open wedge the level is that of the two slot edges. */
export function lizeMedian(deck: Float32Array) {
  const dx = END[0] - START[0], dz = END[1] - START[1], length = Math.hypot(dx, dz)
  const nx = -dz / length, nz = dx / length
  const count = Math.round(length / STEP), line: DeckLine = []
  for (let i = 0; i <= count; i++) {
    const x = START[0] + dx * i / count, z = START[1] + dz * i / count
    const edge = (sign: number) => {
      for (let off = 0; off <= REACH; off += .05) {
        const y = deckLevel(deck, x + nx * sign * off, z + nz * sign * off)
        if (y > -Infinity) return y
      }
    }
    const left = edge(-1), right = edge(1)
    if (left !== undefined && right !== undefined) line.push([x, z, (left + right) / 2])
  }
  if (line.length < 2) return null
  // The packed deck starts just past the abutment; carry its grade back to the end of the baked rail.
  if (Math.hypot(line[0][0] - START[0], line[0][1] - START[1]) > .05) {
    const [p, q] = line, run = Math.hypot(p[0] - START[0], p[1] - START[1]) / Math.hypot(q[0] - p[0], q[1] - p[1])
    line.unshift([START[0], START[1], p[2] - (q[2] - p[2]) * run])
  }
  const decor: number[][] = []
  for (let i = 0; i + 1 < line.length; i++) {
    const [ax, az] = line[i], [bx, bz] = line[i + 1]
    const cm = [ax, az, bx, bz].map(value => Math.round(value * 100))
    decor.push([1, Math.round((ax + bx) * 5), Math.round((az + bz) * 5), Math.round(Math.atan2(bz - az, bx - ax) * 100),
      Math.round(Math.hypot(bx - ax, bz - az) * 10), ...cm])
  }
  return {decor, line}
}

/** Level under a divider on the bridge; elsewhere the street's own base level. */
export function dividerBaseLevel(line: DeckLine, baseLevel: (x: number, z: number) => number) {
  const [first] = line, last = line[line.length - 1]
  const dx = last[0] - first[0], dz = last[1] - first[1], length = Math.hypot(dx, dz)
  return (x: number, z: number) => {
    const rx = x - first[0], rz = z - first[1]
    const along = (rx * dx + rz * dz) / length, off = Math.abs(rx * dz - rz * dx) / length
    if (off > .6 || along < -.01 || along > length + .6) return baseLevel(x, z)
    let i = 0
    while (i + 2 < line.length && Math.hypot(line[i + 1][0] - first[0], line[i + 1][1] - first[1]) < along) i++
    const [ax, az, ay] = line[i], [bx, bz, by] = line[i + 1]
    const t = Math.min(1, Math.max(0, ((x - ax) * (bx - ax) + (z - az) * (bz - az)) / ((bx - ax) ** 2 + (bz - az) ** 2)))
    // Rails add the carriageway lift of .045 m; the packed deck already is the finished surface.
    return ay + t * (by - ay) - .045
  }
}
