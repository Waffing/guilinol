// IDOK-628: junction `clear` circles must not leave bare pockets at sidewalk corners.
import assert from 'node:assert/strict'
import test from 'node:test'
import {findCornerPits} from '../web/src/corner-pits.ts'

// An L-shaped carriageway around a sidewalk corner; the 7 m circle is centred on the junction.
const arc = Array.from({length: 17}, (_, k) => {
  const low = Math.asin(350 / 700), angle = low + (Math.PI / 2 - 2 * low) * k / 16
  return [10000 + Math.round(700 * Math.cos(angle)), 10000 + Math.round(700 * Math.sin(angle))]
})
const road = [0, [[9650, 9650], [14000, 9650], [14000, 10350], [10350, 10350], [10350, 14000], [9650, 14000]]]
const walk = [1, [...arc, [10350, 14000], [14000, 14000], [14000, 10350]]]

test('fills the enclosed corner with a rounded kerb and is idempotent', () => {
  const pits = findCornerPits([road, walk])
  assert.equal(pits.length, 1)
  const [pit] = pits
  assert.deepEqual(pit.corner, [10350, 10350])
  assert.ok(pit.area > 1 && pit.area < 6.6)
  assert.equal(pit.asphalt[0], 0)
  assert.equal(pit.sidewalk[0], 1)
  // The sidewalk stays off the carriageway and leaves the tip of the corner to asphalt.
  for (const [x, z] of pit.sidewalk[1]) assert.ok(x >= 10349 && z >= 10349)
  assert.ok(!pit.sidewalk[1].some(([x, z]) => Math.hypot(x - 10350, z - 10350) < 20))
  // The old arc no longer needs a kerb face; the new return does.
  assert.ok(pit.seams.length >= 16 * 2 - 2)
  assert.equal(findCornerPits([road, walk, pit.asphalt, pit.sidewalk]).length, 0)
})

test('works for either ring orientation', () => {
  const reversed = [0, [...road[1]].reverse()]
  assert.equal(findCornerPits([reversed, [1, [...walk[1]].reverse()]]).length, 1)
})

test('leaves open ground, cycle tracks, lowered roads and partial pockets alone', () => {
  assert.equal(findCornerPits([road]).length, 0)
  assert.equal(findCornerPits([road, [5, walk[1]]]).length, 0)
  assert.equal(findCornerPits([road, walk], 0).length, 0)
  const square = [1, [[10350, 10350], [14000, 10350], [14000, 14000], [10350, 14000]]]
  assert.equal(findCornerPits([road, square]).length, 0)
  const bent = [0, [[9650, 9650], [14000, 9650], [14000, 10350], [10480, 10350], [10480, 10330], [10350, 10350], [10350, 14000], [9650, 14000]]]
  assert.equal(findCornerPits([bent, [1, [[10900, 10900], [14000, 10900], [14000, 14000], [10900, 14000]]]]).length, 0)
})
