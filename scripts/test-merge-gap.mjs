// IDOK-729: 南环路 dual carriageway merges into one two-way road at node 2535550240 (tile 99_42, dev world).
import assert from 'node:assert/strict'
import test from 'node:test'
import {readFileSync} from 'node:fs'
import {gunzipSync} from 'node:zlib'
import {streetGeometry} from '../web/src/street-worker.ts'
import {MERGE_GAPS} from '../web/src/merge-gaps.ts'

const ORIGIN = [-1536, 768]
const NODE = [-1475.2, 976.1]

function loadTile() {
  const raw = gunzipSync(readFileSync('public/world/99_42.glc'))
  const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength)
  const [vCnt, iCnt, cLen] = [4, 8, 12].map(o => view.getUint32(o, true))
  const start = 16924 + 9 * vCnt + 4 * iCnt
  const [, streets] = JSON.parse(raw.subarray(start, start + cLen).toString('utf8'))
  const heights = new Int16Array(raw.buffer, raw.byteOffset + 24, 4225).slice()
  const ground = (x, z) => heights[Math.min(63, Math.max(0, Math.floor(z / 4))) * 65 + Math.min(63, Math.max(0, Math.floor(x / 4)))] / 10
  const cell = JSON.parse(gunzipSync(readFileSync('public/world/roads/-3_1.json.gz')).toString())
  const nodes = new Map(cell.nodes.map(n => [n.id, n]))
  const kept = new Map(), lanes = []
  for (const l of cell.lanes) {
    const u = nodes.get(l.from), v = nodes.get(l.to)
    if (!u || !v || Math.max(u.x, v.x) < ORIGIN[0] - 80 || Math.min(u.x, v.x) > ORIGIN[0] + 336 || Math.max(u.z, v.z) < ORIGIN[1] - 80 || Math.min(u.z, v.z) > ORIGIN[1] + 336) continue
    kept.set(u.id, u); kept.set(v.id, v)
    lanes.push({from: l.from, to: l.to, kind: l.kind ?? 'motor', cls: l.cls ?? 'unclassified', offset: l.offset ?? 0, width: l.width, oneway: !!l.oneway, gradeSeparated: l.gradeSeparated, speedKmh: l.speedKmh})
  }
  const graph = {nodes: [...kept.values()], lanes, signals: (cell.signals ?? []).filter(s => kept.has(s.node)), busStops: []}
  return streetGeometry(streets, ground, [], [], ground, undefined, new Set(), ORIGIN, undefined, graph)
}

const geom = loadTile()
const tris = []
for (let i = 0; i < geom.positions.length; i += 9) {
  const p = geom.positions, k = geom.kinds[i / 3]
  const pts = [0, 3, 6].map(o => [p[i + o] + ORIGIN[0], p[i + o + 1], p[i + o + 2] + ORIGIN[1]])
  const ny = (pts[1][2] - pts[0][2]) * (pts[2][0] - pts[0][0]) - (pts[1][0] - pts[0][0]) * (pts[2][2] - pts[0][2])
  if (Math.abs(ny) < 1e-6) continue
  tris.push({k, pts, rgb: [geom.colors[i], geom.colors[i + 1], geom.colors[i + 2]]})
}
const covers = ([x, z]) => tris.some(({k, pts: [a, b, c]}) => {
  if (k === 2 || k === 3) return false
  const dx = b[0] - a[0], dz = b[2] - a[2], ex = c[0] - a[0], ez = c[2] - a[2], det = dx * ez - dz * ex
  const u = ((x - a[0]) * ez - (z - a[2]) * ex) / det, v = (dx * (z - a[2]) - dz * (x - a[0])) / det
  return u >= -1e-4 && v >= -1e-4 && u + v <= 1 + 1e-4
})
const paint = tris.filter(t => t.k === 2).map(({pts, rgb}) => {
  const edges = [[0, 1], [1, 2], [2, 0]].map(([i, j]) => [pts[j][0] - pts[i][0], pts[j][2] - pts[i][2]])
  const [lx, lz] = edges.reduce((a, b) => Math.hypot(...b) > Math.hypot(...a) ? b : a)
  return {x: (pts[0][0] + pts[1][0] + pts[2][0]) / 3, z: (pts[0][2] + pts[1][2] + pts[2][2]) / 3, yellow: rgb[2] < rgb[0] * 0.6, long: Math.hypot(lx, lz), dir: [lx, lz]}
})

test('IDOK-729: kerbs, lanes and sidewalks continue across the merge without bare ground', () => {
  for (const side of MERGE_GAPS[0].sides) {
    side.kinds.forEach((_, k) => {
      for (let t = 0.05; t < 1; t += 0.1) {
        const at = (p, q) => [(p[0] + (q[0] - p[0]) * 0.5) / 100 + ORIGIN[0], (p[1] + (q[1] - p[1]) * 0.5) / 100 + ORIGIN[1]]
        const a = at(side.before[k], side.before[k + 1]), b = at(side.after[k], side.after[k + 1])
        const point = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]
        assert(covers(point), `band ${k} uncovered at ${point.map(v => v.toFixed(1))}`)
      }
    })
  }
})

test('IDOK-729: no synthetic zebra at the merge (OSM has no crossing within 35 m)', () => {
  // Zebra bars run across the road; lane and edge lines run along it (road axis ~ (0.93, 0.37)).
  const bars = paint.filter(p => !p.yellow && p.long > 0.3 && Math.hypot(p.x - NODE[0], p.z - NODE[1]) < 14 &&
    Math.abs(p.dir[0] * 0.93 + p.dir[1] * 0.37) / p.long < 0.5)
  // A zebra adds well over a dozen; line end caps may leave a couple.
  assert(bars.length <= 3, `${bars.length} crosswise white paint triangles near the merge`)
})

test('IDOK-729: the yellow pair narrows onto the centre line instead of crossing', () => {
  // Midline of the merging pair: from the node towards the midpoint of the two one-way centrelines 25 m out.
  const mid = [(-1500.9 + -1504.6) / 2, (959.8 + 964.0) / 2]
  const len = Math.hypot(mid[0] - NODE[0], mid[1] - NODE[1]), ux = (mid[0] - NODE[0]) / len, uz = (mid[1] - NODE[1]) / len
  const yellow = paint.filter(p => p.yellow && (p.x - NODE[0]) * ux + (p.z - NODE[1]) * uz > 0.5 && (p.x - NODE[0]) * ux + (p.z - NODE[1]) * uz < 12)
  assert(yellow.length > 20, 'centre line missing')
  const worst = Math.max(...yellow.map(p => Math.abs((p.x - NODE[0]) * uz - (p.z - NODE[1]) * ux)))
  assert(worst < 1.2, `yellow paint ${worst.toFixed(2)} m off the centre line`)
})
