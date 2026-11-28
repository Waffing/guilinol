import assert from 'node:assert/strict'
import test from 'node:test'
import {readFileSync} from 'node:fs'
import {gunzipSync} from 'node:zlib'
import {gradeWangchengShoulder, wangchengGradedHeightDm} from '../web/src/ground-repair.ts'
import {streetGeometry} from '../web/src/street-worker.ts'

function loadTile(path) {
  const raw = gunzipSync(readFileSync(path))
  const start = 16924 + 9 * raw.readUInt32LE(4) + 4 * raw.readUInt32LE(8)
  const [, streets] = JSON.parse(raw.subarray(start, start + raw.readUInt32LE(12)))
  const heights = new Int16Array(raw.buffer, raw.byteOffset + 24, 4225).slice()
  const water = new Int16Array(raw.buffer, raw.byteOffset + 8474, 4225)
  return {heights, water, streets}
}

function sampleField(field, east, south) {
  const col = Math.min(63, Math.max(0, Math.floor(east / 4)))
  const row = Math.min(63, Math.max(0, Math.floor(south / 4)))
  const idx = row * 65 + col
  const u = east / 4 - col
  const v = south / 4 - row
  const a = field[idx], b = field[idx + 1], c = field[idx + 65], d = field[idx + 66]
  return (u + v <= 1 ? a + (b - a) * u + (c - a) * v : d + (c - d) * (1 - u) + (b - d) * (1 - v)) / 10
}

const t102 = loadTile('public/world/102_38.glc')
const t103 = loadTile('public/world/103_38.glc')
const orig102 = t102.heights.slice(), vis102 = t102.heights.slice()
const orig103 = t103.heights.slice(), vis103 = t103.heights.slice()

gradeWangchengShoulder(-768, -256, t102.heights, vis102, t102.water)
gradeWangchengShoulder(-512, -256, t103.heights, vis103, t103.water)

test('boundary invariants: zero change on Z=0 seam, X<=-602.5 (zhengyang), and exact seam match at X=-512', () => {
  // South border row 64 (world Z = 0) untouched on both tiles -> zero step with 102_39 / 103_39 / overview
  for (let col = 0; col <= 64; col++) {
    const idx = 64 * 65 + col
    assert.equal(t102.heights[idx], orig102[idx], `102_38 Z=0 col=${col}`)
    assert.equal(t103.heights[idx], orig103[idx], `103_38 Z=0 col=${col}`)
  }
  // West of X = -602.5 (zhengyang pedestrian street) untouched
  for (let row = 0; row <= 64; row++) {
    for (let col = 0; col <= 64; col++) {
      const wx = -768 + col * 4
      if (wx <= -602.5) {
        const idx = row * 65 + col
        assert.equal(t102.heights[idx], orig102[idx], `102_38 zhengyang wx=${wx} wz=${-256 + row * 4}`)
      }
    }
  }
  // Exact 0.000 m seam between 102_38 col=64 and 103_38 col=0 at X = -512
  for (let row = 0; row <= 64; row++) {
    assert.equal(t102.heights[row * 65 + 64], t103.heights[row * 65 + 0], `X=-512 seam row=${row}`)
    assert.equal(vis102[row * 65 + 64], vis103[row * 65 + 0], `X=-512 vis seam row=${row}`)
  }
  assert.deepEqual(t102.heights, vis102)
  assert.deepEqual(t103.heights, vis103)
})

test('Jiefang East south shoulder trench along Wangcheng Mall & R56 is eliminated', () => {
  const checks = [
    {label: 'NW forecourt (-592,-72)', x: -592, z: -72, minH: 156.4},
    {label: 'Mid north apron (-572,-66)', x: -572, z: -66, minH: 156.4},
    {label: 'NE corner (-544,-59)', x: -544, z: -59, minH: 155.8},
    {label: 'East shoulder R56 (-520,-54)', x: -520, z: -54, minH: 154.6},
    {label: 'Across 103_38 seam (-504,-48)', x: -504, z: -48, minH: 153.6},
  ]
  for (const c of checks) {
    const in103 = c.x >= -512
    const field = in103 ? vis103 : vis102
    const ox = in103 ? -512 : -768
    const h = sampleField(field, c.x - ox, c.z + 256)
    const raw = sampleField(in103 ? orig103 : orig102, c.x - ox, c.z + 256)
    assert(h >= c.minH, `${c.label}: graded=${h.toFixed(2)} < ${c.minH} (raw=${raw.toFixed(2)})`)
    assert(h >= raw, `${c.label}: graded=${h.toFixed(2)} dropped below raw=${raw.toFixed(2)}`)
  }
})

test('sidewalk-to-forecourt profile across Jiefang East south curb has no drop-off pit', () => {
  const ground = (east, south) => sampleField(vis102, east, south)
  const {sidewalk} = streetGeometry(t102.streets, ground)
  assert(sidewalk.length > 0)
  // Sample 1 m cross-sections from road south curb into Wangcheng Mall frontage
  for (let wx = -592; wx <= -546; wx += 4) {
    const roadZ = -75.0 + (wx + 594) * 14.0 / 50.0
    const curbH = sampleField(vis102, wx + 768, roadZ + 256)
    const apronH = sampleField(vis102, wx + 768, roadZ + 4 + 256)
    const drop = curbH - apronH
    assert(drop <= 0.75, `wx=${wx}: curbH=${curbH.toFixed(2)} apronH=${apronH.toFixed(2)} drop=${drop.toFixed(2)}`)
  }
})

test('baked street trees along Jiefang East south shoulder remain firmly seated (no hanging roots)', () => {
  for (const [ox, field, treePath] of [
    [-768, vis102, 'public/world/102_38.trees'],
    [-512, vis103, 'public/world/103_38.trees'],
  ]) {
    const trees = gunzipSync(readFileSync(treePath))
    assert.equal(trees.length % 12, 0)
    let inspected = 0
    for (let off = 0; off < trees.length; off += 12) {
      const east = trees.readUInt16LE(off) / 100
      const south = trees.readUInt16LE(off + 2) / 100
      const baked = trees.readInt16LE(off + 4) / 10
      const wx = ox + east, wz = -256 + south
      if (wx < -594 || wx > -460 || wz < -84 || wz > -40) continue
      const g = sampleField(field, east, south)
      // Previously baked tree height sat 4-6 m above raw DEM; after grading, ground meets root within 0.65 m
      assert(baked - g <= 0.75, `tree at (${wx.toFixed(1)},${wz.toFixed(1)}) floating: baked=${baked.toFixed(2)} ground=${g.toFixed(2)}`)
      inspected++
    }
    assert(inspected >= 5, `expected >= 5 shoulder trees in ${treePath}, saw ${inspected}`)
  }
})

test('wangchengGradedHeightDm is monotonic non-lowering and water cells stay untouched', () => {
  assert.equal(wangchengGradedHeightDm(-604, -70, 1557), 1557)
  assert.equal(wangchengGradedHeightDm(-560, 0, 1520), 1520)
  assert(wangchengGradedHeightDm(-575, -66, 1523) >= 1564)
  assert.equal(wangchengGradedHeightDm(-575, -66, 1600), 1600)
  // Verify gradeWangchengShoulder leaves water cells untouched
  const fakeH = new Int16Array(4225).fill(1520)
  const fakeU = fakeH.slice()
  const fakeW = new Int16Array(4225).fill(-32768)
  const testRow = Math.round((-64 + 256) / 4), testCol = Math.round((-560 + 768) / 4)
  fakeW[testRow * 65 + testCol] = 1480
  gradeWangchengShoulder(-768, -256, fakeH, fakeU, fakeW)
  assert.equal(fakeH[testRow * 65 + testCol], 1520)
  assert(fakeH[testRow * 65 + testCol - 1] > 1520)
})
