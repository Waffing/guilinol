// IDOK-681: moved zebra, verge and fence opening share one line on both arms of 丽君路 × 信义路.
import test from 'node:test'
import assert from 'node:assert/strict'
import {ALIGNED_CROSSINGS, CROSSING_DIR, alignCrossings} from '../web/src/aligned-crossings.ts'

const along = (p, at) => (p[0] - at[0]) * CROSSING_DIR[0] + (p[1] - at[1]) * CROSSING_DIR[1]

for (const c of ALIGNED_CROSSINGS) {
  const tile = {x: c.tile[0], z: c.tile[1]}
  const at = (p, s, n) => [Math.round((p[0] + CROSSING_DIR[0] * s - CROSSING_DIR[1] * n - tile.x) * 100), Math.round((p[1] + CROSSING_DIR[1] * s + CROSSING_DIR[0] * n - tile.z) * 100)]
  const rect = (p, s, n, ds, dn) => [at(p, s - ds, n - dn), at(p, s + ds, n - dn), at(p, s + ds, n + dn), at(p, s - ds, n + dn)]
  const world = ([x, z]) => [x / 100 + tile.x, z / 100 + tile.z]

  test(`crossing at ${c.verge} lines up with the fence opening`, () => {
    assert.ok(Math.abs(along(c.node, c.median)) < .8, 'node vs central opening')
    assert.ok(Math.abs(along(c.verge, c.median)) < .8, 'verge vs central opening')
    const bar = [2, rect(c.baked, 0, 1, 1.9, .24)], verge = [4, rect(c.verge, 0, 0, 10, 1.1)], other = [0, rect(c.verge, 0, 0, 9, 1)]
    const fence = [5, ...at(c.verge, 0, -1).map(v => Math.round(v / 10)), 18, 80]
    const out = alignCrossings(tile, [bar, verge, other], [fence, [1, 0, 0, 0, 30]])
    const moved = out.paths[0][1].map(world)
    assert.ok(Math.abs(along(moved.reduce((a, p) => [a[0] + p[0] / 4, a[1] + p[1] / 4], [0, 0]), c.node)) < .05)
    const strips = out.paths.filter(p => p[0] === 4)
    assert.equal(strips.length, 2)
    for (const p of strips) for (const q of p[1]) assert.ok(Math.abs(along(world(q), c.verge)) > 2.03)
    assert.equal(out.paths[1][0], 4, 'slot order kept for road beds')
    assert.equal(out.paths[2], other)
    const fences = out.decor.filter(d => d[0] === 5)
    assert.equal(fences.length, 2)
    for (const d of fences) assert.ok(Math.abs(along([d[1] / 10 + tile.x, d[2] / 10 + tile.z], c.verge)) - d[4] / 20 > 1.9)
  })
}

test('other tiles are untouched', () => {
  const paths = [[2, [[0, 0], [1, 0], [1, 1]]]], decor = [[5, 1, 2, 3, 4]]
  const out = alignCrossings({x: 0, z: 0}, paths, decor)
  assert.equal(out.paths, paths)
  assert.equal(out.decor, decor)
})

test('packs with the fix baked in are left alone', async () => {
  const {setBakedFixes} = await import('../web/src/baked-fixes.ts')
  const [c] = ALIGNED_CROSSINGS
  const paths = [[2, [[0, 0], [100, 0], [100, 100]]]], decor = [[5, 0, 0, 0, 40]]
  setBakedFixes(['aligned-crossings'])
  try {
    const out = alignCrossings({x: c.tile[0], z: c.tile[1]}, paths, decor)
    assert.equal(out.paths, paths); assert.equal(out.decor, decor)
  } finally { setBakedFixes([]) }
})
