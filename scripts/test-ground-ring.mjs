// IDOK-679: the F ring under a vehicle must stay above a sloped, crowned or kerbed street all the way round.
import assert from 'node:assert/strict'
import test from 'node:test'
import {drapeGroundRing, groundRingTopology, GROUND_RING_LOOPS, GROUND_RING_SEGMENTS} from '../web/src/walk/ground-ring.ts'

const INNER = 2.35 * 0.86, OUTER = 2.35 * 1.08
const {position, index} = groundRingTopology(INNER, OUTER)
/** Smallest clearance over the ground across every triangle, at the display scale `s`. */
function clearance(heights, ground, s = 1) {
  let min = Infinity
  for (let t = 0; t < index.length; t += 3) {
    const v = [0, 1, 2].map(k => index[t + k])
    for (let a = 0; a <= 4; a++) for (let b = 0; a + b <= 4; b++) {
      const w = [a / 4, b / 4, (4 - a - b) / 4]
      const at = axis => v.reduce((sum, i, k) => sum + w[k] * position[i * 3 + axis] * s, 0)
      const y = v.reduce((sum, i, k) => sum + w[k] * heights[i], 0)
      min = Math.min(min, y - ground(at(0), at(2)))
    }
  }
  return min
}
const draped = ground => drapeGroundRing(0, 0, 0, INNER, OUTER, (x, z) => ground(x, z))

for (const [name, ground] of [
  ['flat', () => 0],
  ['6 % slope', (x, z) => 0.06 * x],
  ['12 % diagonal slope', (x, z) => 0.085 * (x + z)],
  ['crown', (x) => -0.03 * Math.abs(x)],
  ['0.15 m kerb', (x) => (x > 1.1 ? 0.15 : 0)],
]) test(`stays above a ${name} street through the whole pulse`, () => {
  const heights = draped(ground)
  for (const s of [1, 1.05, 1.14]) assert.ok(clearance(heights, ground, s) > 0.02, `${name} x${s}: ${clearance(heights, ground, s)}`)
})

test('the former flat ring failed the slope this feedback came from', () => {
  const flat = new Float32Array((GROUND_RING_SEGMENTS + 1) * GROUND_RING_LOOPS).fill(0.08)
  assert.ok(clearance(flat, x => 0.06 * x) < 0)
})

test('ignores wall tops, drops and missing ground', () => {
  const heights = draped((x, z) => (x > 2 ? 3 : z > 2 ? -4 : x < -2 ? undefined : 0))
  for (const h of heights) assert.ok(Math.abs(h - 0.07) < 1e-6)
  for (const h of drapeGroundRing(0, 0, 0, INNER, OUTER, () => undefined)) assert.ok(Math.abs(h - 0.07) < 1e-6)
})
