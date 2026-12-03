// IDOK-786: road markings must not change at tile borders, and wide two-way roads must be painted.
import assert from 'node:assert/strict'
import test from 'node:test'
import {readFileSync} from 'node:fs'
import {gunzipSync} from 'node:zlib'
import {streetGeometry} from '../web/src/street-worker.ts'
import {fillCutSides, joinSeamCrossings, laneCount, tileWindow} from '../web/src/road-markings.ts'

test('lane count follows the mapped lanes only where they fit the surface', () => {
  assert.equal(laneCount(10.5, 3), 3)
  assert.equal(laneCount(10.5, 2), 3, '5.2 m lanes are not real')
  assert.equal(laneCount(8, 0), 2, 'no lane under 2.8 m')
  assert.equal(laneCount(4, 0), 1)
  assert.equal(laneCount(13, 0, 4), 4)
})

test('cross-section window ends at the tile border', () => {
  assert.deepEqual(tileWindow(10, 100, 1, 0), [-10, 246])
  assert.equal(tileWindow(10, 300, 1, 0), null)
})

test('a kerb behind the border is taken from the same road or mirrored', () => {
  const at = (s, tL, tR, cutL, cutR) => ({s, tL, tR, w: tR - tL, cutL, cutR, hasMedianLeft: false})
  assert.equal(fillCutSides([at(0, -1, 6, true, false)], () => -Infinity)[0].tL, -6)
  assert.equal(fillCutSides([at(0, -1, 6, true, false)], () => -4)[0].tL, -4, 'stops at the gap to the opposing carriageway')
  assert.equal(fillCutSides([at(0, -1, 6, true, false), at(3, -5, 6, false, false)], () => -Infinity)[0].tL, -5)
  assert.equal(fillCutSides([at(0, -1, 1, true, true)], () => -Infinity).length, 0)
})

test('a zebra across the border is one crossing for both tiles', () => {
  const list = [[256, 100, 10, 0.5]]
  const [here] = joinSeamCrossings([{cx: 254, cz: 100, bars: [1, 2, 3, 4]}], [0, 0], list)
  assert.deepEqual([here.cx, here.count, here.bars.length], [256, 10, 4])
  const [next] = joinSeamCrossings([], [256, 0], list)
  assert.deepEqual([next.cx, next.bars.length], [0, 0])
  assert.equal(joinSeamCrossings([], [1024, 0], list).length, 0)
})

const WORLD = 'public/world'
const cache = new Map()
function cell(key) {
  if (!cache.has(key)) cache.set(key, JSON.parse(gunzipSync(readFileSync(`${WORLD}/roads/${key}.json.gz`)).toString()))
  return cache.get(key)
}
function paint(tx, tz) {
  const O = [(tx - 105) * 256, (tz - 39) * 256]
  const raw = gunzipSync(readFileSync(`${WORLD}/${tx}_${tz}.glc`))
  const start = 16924 + 9 * raw.readUInt32LE(4) + 4 * raw.readUInt32LE(8)
  const [, streets] = JSON.parse(raw.subarray(start, start + raw.readUInt32LE(12)).toString())
  const h = new Int16Array(raw.buffer.slice(raw.byteOffset + 24, raw.byteOffset + 24 + 8450))
  const ground = (x, z) => h[Math.min(63, Math.max(0, Math.floor(z / 4))) * 65 + Math.min(63, Math.max(0, Math.floor(x / 4)))] / 10
  const c = cell(`${Math.floor(O[0] / 512)}_${Math.floor(O[1] / 512)}`)
  const nodes = new Map(c.nodes.map(n => [n.id, n])), kept = new Map()
  const lanes = c.lanes.filter(l => {
    const a = nodes.get(l.from), b = nodes.get(l.to)
    if (!a || !b || Math.max(a.x, b.x) < O[0] - 80 || Math.min(a.x, b.x) > O[0] + 336 || Math.max(a.z, b.z) < O[1] - 80 || Math.min(a.z, b.z) > O[1] + 336) return false
    kept.set(a.id, a); kept.set(b.id, b)
    return true
  }).map(l => ({...l, kind: l.kind ?? 'motor', cls: l.cls ?? 'unclassified', offset: l.offset ?? 0, oneway: !!l.oneway}))
  const graph = {nodes: [...kept.values()], lanes, signals: (c.signals ?? []).filter(s => kept.has(s.node)), busStops: []}
  const g = streetGeometry(streets, ground, [], [], ground, undefined, new Set(), O, undefined, graph)
  const out = []
  for (let i = 0; i < g.positions.length; i += 9) {
    if (g.kinds[i / 3] !== 2) continue
    const p = g.positions
    out.push({x: O[0] + (p[i] + p[i + 3] + p[i + 6]) / 3, z: O[1] + (p[i + 2] + p[i + 5] + p[i + 8]) / 3, yellow: g.colors[i + 2] < g.colors[i] * .6})
  }
  return out
}

test('中山北路 on the x = -768 border: no yellow line inside the northbound lanes', () => {
  // Northbound centreline and the median in front of the reported view (metres, world frame): the OSM way runs (-767.58, -688.89) to (-751.8, -794.31).
  const marks = [...paint(101, 36), ...paint(102, 36)].filter(p => p.yellow && p.z > -755 && p.z < -725)
  assert.ok(marks.length > 20)
  const centre = z => -759.9 - (z + 740) * .15
  const inLanes = marks.filter(p => Math.abs(p.x - centre(p.z)) < 3.5)
  assert.equal(inLanes.length, 0, `${inLanes.length} yellow triangles in the driving lanes`)
})

test('wide undivided secondary road at (591, 921)-(592, 1393) is painted', () => {
  assert.ok(paint(107, 43).filter(p => Math.abs(p.x - 591.5) < 10).length > 200)
})
