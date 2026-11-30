// IDOK-699: central dividers open where a painted zebra crosses both carriageways.
import test from 'node:test'
import assert from 'node:assert/strict'
import {openDividersAtCrossings} from '../web/src/crossing-openings.ts'

// Zebra at the origin, road along +x, divider 5 m to its left. 2.2 m half opening (3.8 m bars + clearance).
const zebra = {x: 100, z: 100, ux: 1, uz: 0, rx: 0, rz: 1, tMin: -12, tMax: 0, depth: 3.8}
const median = (x, kind = 1, span = 30, z = 95) => [kind, x * 10, z * 10, 0, span]
const run = (from, to, kind) => Array.from({length: Math.round((to - from) / 3)}, (_, i) => median(from + 1.5 + i * 3, kind))
const spans = items => items.map(d => [d[1] / 10 - d[4] / 20 - 100, d[1] / 10 + d[4] / 20 - 100])

test('a continuous divider gets one gap as wide as the zebra', () => {
  for (const kind of [1, 2, 7, 12]) {
    const out = spans(openDividersAtCrossings(run(82, 118, kind), [zebra]))
    assert.ok(out.every(([a, b]) => b <= -2.1 || a >= 2.1))
    assert.ok(Math.max(...out.filter(([, b]) => b < 0).map(([, b]) => b)) > -2.4, 'gap is not wider than needed')
    assert.ok(Math.min(...out.filter(([a]) => a > 0).map(([a]) => a)) < 2.4)
  }
})

test('headings against the road direction and exact endpoints are cut the same', () => {
  const reversed = run(82, 118).map(d => [d[0], d[1], d[2], 314, d[4]])
  assert.ok(spans(openDividersAtCrossings(reversed, [zebra])).every(([a, b]) => b <= -2 || a >= 2))
  const [l, r] = openDividersAtCrossings([[1, 1000, 950, 0, 300, 8500, 9500, 11500, 9500]], [zebra])
  assert.deepEqual([l[5], l[7]], [8500, 9780])
  assert.deepEqual([r[5], r[7]], [10220, 11500])
})

test('a short remnant goes, a refuge nose stays', () => {
  assert.equal(spans(openDividersAtCrossings(run(82, 103.4), [zebra])).filter(([a]) => a > 0).length, 0)
  assert.ok(spans(openDividersAtCrossings(run(82, 106), [zebra])).some(([a]) => a > 2))
})

test('verges, cross streets and dividers outside the zebra are kept', () => {
  const keep = [median(100, 5), median(100, 1, 30, 70), [1, 1000, 950, 157, 30], median(130)]
  assert.deepEqual(openDividersAtCrossings(keep, [zebra]), keep)
  const untouched = run(82, 118)
  assert.equal(openDividersAtCrossings(untouched, []), untouched)
})
