// IDOK-772: side roads that stop at the main road's roadside strips get their mouth opened.
import assert from 'node:assert/strict'
import test from 'node:test'
import {SIDE_ROAD_MOUTHS, cutStrip, inSideRoadMouth, mouthFrame, openMouthDecor, openSideRoadMouths, tileMouths} from '../web/src/side-road-mouths.ts'

// Side road along +z ending at z = 100 (tile-local metres), main road strips parallel to x from z = 100 to 106.
const mouth = {node: 1, street: 'side', main: 'main', p: [128, 100], u: [0, 1], t: [1, 0], depth: 6, left: 3, right: 3}
const frame = mouthFrame(mouth, [0, 0])
const strip = (z0, z1, x0 = 0, x1 = 256) => [[x0 * 100, z0 * 100], [x0 * 100, z1 * 100], [x1 * 100, z1 * 100], [x1 * 100, z0 * 100]]
const area = ring => Math.abs(ring.reduce((sum, [x, z], i) => {
  const [nx, nz] = ring[(i + 1) % ring.length]
  return sum + x * nz - nx * z
}, 0)) / 2 / 1e4

test('a sidewalk across the mouth is cut back to the side road kerb lines', () => {
  const cut = cutStrip(frame, strip(101, 104))
  assert.notEqual(typeof cut, 'string')
  assert.equal(cut.pieces.length, 2)
  const total = cut.pieces.reduce((sum, piece) => sum + area(piece), 0)
  assert.ok(Math.abs(total - (256 - 6) * 3) < .05, `kept ${total} m²`)
  for (const piece of cut.pieces) {
    const xs = piece.map(([x]) => x / 100)
    assert.ok(Math.max(...xs) <= 125.01 || Math.min(...xs) >= 130.99)
  }
})

test('strips away from the mouth stay as baked, and one inside it disappears', () => {
  assert.equal(cutStrip(frame, strip(120, 124)), 'untouched')
  assert.equal(cutStrip(frame, strip(101, 104, 0, 100)), 'untouched')
  assert.deepEqual(cutStrip(frame, strip(101, 102, 127, 129)), {pieces: []})
})

test('opening keeps path indices and appends the far-side pieces and the paving', () => {
  const paths = [[0, strip(60, 100, 125, 131)], [1, strip(100, 103)], [4, strip(103, 104)], [0, strip(106, 120)]]
  const opened = openSideRoadMouths(paths, [frame])
  assert.equal(opened.paths.length, paths.length)
  assert.equal(opened.complex, 0)
  assert.deepEqual(opened.paths[0], paths[0])
  assert.deepEqual(opened.paths[3], paths[3])
  assert.equal(opened.added.filter(([kind]) => kind === 1).length, 1)
  assert.equal(opened.added.filter(([kind]) => kind === 4).length, 1)
  const paving = opened.added.filter(([kind]) => kind === 0)
  assert.equal(paving.length, 1)
  const xs = paving[0][1].map(([x]) => x / 100), zs = paving[0][1].map(([, z]) => z / 100)
  // The paving fills only the gap: the side road's own asphalt and the main road are not paved over twice.
  assert.deepEqual([Math.min(...xs), Math.max(...xs)], [125, 131])
  assert.deepEqual([Math.min(...zs), Math.max(...zs)], [100, 106])
  assert.ok(Math.abs(area(paving[0][1]) - 36) < .05)
})

test('hedges are cut at the mouth and lamps standing in it are dropped', () => {
  // kind 5 verge hedge along x at z = 103.5 (decimetres), 40 m long centred on the mouth; kind 11 bollard inside.
  const hedge = [5, 1280, 1035, 0, 400]
  const decor = openMouthDecor([hedge, [11, 1280, 1020, 0, 0], [11, 1000, 1020, 0, 0]], [frame])
  const hedges = decor.filter(([kind]) => kind === 5)
  assert.equal(hedges.length, 2)
  for (const [, x, , , span] of hedges) assert.ok(Math.abs(x / 10 - 128) - span / 20 >= 3.2)
  assert.deepEqual(decor.filter(([kind]) => kind === 11), [[11, 1000, 1020, 0, 0]])
})

test('the scanned table is loaded and tiles find their mouths', () => {
  assert.ok(SIDE_ROAD_MOUTHS.length > 20)
  const [first] = SIDE_ROAD_MOUTHS
  const origin = [Math.floor(first.p[0] / 256) * 256, Math.floor(first.p[1] / 256) * 256]
  assert.ok(tileMouths(origin).length >= 1)
  const inside = [first.p[0] + first.u[0] * first.depth / 2, first.p[1] + first.u[1] * first.depth / 2]
  assert.ok(inSideRoadMouth(inside[0], inside[1]))
})
