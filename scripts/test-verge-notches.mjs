// IDOK-698: the bite in the 中山中路 verge closes on both sides and the hedge row is continuous.
import test from 'node:test'
import assert from 'node:assert/strict'
import {VERGE_NOTCHES, closeVergeNotches} from '../web/src/verge-notches.ts'

const [notch] = VERGE_NOTCHES
const tile = {x: notch.tile[0], z: notch.tile[1]}
const jitter = ([x, z]) => [x + 6, z - 6]
const verge = [4, [[4616, 18665], [3927, 21035], [4139, 21096], notch.ends[1], notch.verge[1], notch.verge[0], notch.ends[0], [4827, 18727]].map(jitter)]
const cycle = [5, [notch.ends[0], notch.cycle[0], notch.cycle[1], notch.ends[1], [4139, 21096], [4422, 21196], [5051, 19031], [4827, 18727]].map(jitter)]
const rows = [[5, 429, 2020, -129, 28], [5, 468, 1885, -129, 11], [1, 0, 0, 0, 30]]

test('both sides close and slots keep their order', () => {
  const road = [0, [[0, 0], [1, 0], [1, 1]]]
  const out = closeVergeNotches(tile, [road, verge, cycle], rows)
  assert.equal(out.paths[0], road)
  assert.equal(out.paths[1][1].length, verge[1].length - 2)
  assert.equal(out.paths[2][1].length, cycle[1].length - 2)
  // Both rings share the same straight edge across the former bite.
  const ends = notch.ends.map(jitter).map(String)
  for (const path of out.paths.slice(1)) for (const end of ends) assert.ok(path[1].map(String).includes(end))
})

test('hedge fills the bite end to end without overlapping the baked rows', () => {
  const out = closeVergeNotches(tile, [verge, cycle], rows)
  const added = out.decor.slice(rows.length)
  assert.equal(added.length, 4)
  for (const [kind, , , heading] of added) { assert.equal(kind, 5); assert.ok(Math.abs(heading + 129) <= 3) }
  const all = [...out.decor].filter(d => d[0] === 5).sort((a, b) => a[2] - b[2])
  for (let i = 1; i < all.length; i++) {
    const gap = Math.hypot(all[i][1] - all[i - 1][1], all[i][2] - all[i - 1][2]) - (all[i][4] + all[i - 1][4]) / 2
    assert.ok(Math.abs(gap) < 3, `gap ${gap} dm`)
  }
})

test('second pass, one-sided data and other tiles are left alone', () => {
  const once = closeVergeNotches(tile, [verge, cycle], rows)
  assert.deepEqual(closeVergeNotches(tile, once.paths, once.decor), once)
  assert.deepEqual(closeVergeNotches(tile, [verge], rows), {paths: [verge], decor: rows})
  assert.deepEqual(closeVergeNotches({x: 0, z: 0}, [verge, cycle], rows), {paths: [verge, cycle], decor: rows})
})

test('packs with the fix baked in are left alone', async () => {
  const {setBakedFixes} = await import('../web/src/baked-fixes.ts')
  setBakedFixes(['verge-notches'])
  try { assert.deepEqual(closeVergeNotches(tile, [verge, cycle], rows), {paths: [verge, cycle], decor: rows}) }
  finally { setBakedFixes([]) }
})
