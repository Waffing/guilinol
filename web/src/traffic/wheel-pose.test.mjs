// IDOK-842: beyond the walking physics, traffic wheels stand on the ground as drawn, on their own layer.
import test from 'node:test'
import assert from 'node:assert/strict'
import {Object3D} from 'three'
import {alignWheels, oneBatch, withDrawnGround} from './wheel-pose.ts'

const wheels = [{x: -.8, y: 0, z: 1.34}, {x: .8, y: 0, z: 1.34}, {x: -.8, y: 0, z: -1.31}, {x: .8, y: 0, z: -1.31}]
const REACH = .6
// The drawn reader: highest street surface within reach of `near`, else the tile ground within reach, else null.
const reader = (streets, ground = () => null, sidewalks = () => []) => (x, z, near, roadOnly) => {
  const list = roadOnly ? streets(x, z) : [...streets(x, z), ...sidewalks(x, z)]
  const street = list.filter(y => Math.abs(y - near) <= REACH).reduce((a, b) => Math.max(a, b), -Infinity)
  if (Number.isFinite(street)) return street
  const g = ground(x, z)
  return !roadOnly && g !== null && Math.abs(g - near) <= REACH ? g : null
}
const pose = y => {const p = new Object3D(); p.position.set(0, y, 0); p.rotation.set(0, 0, 0, 'YXZ'); return p}

test('the physics wins where it reads something', () => {
  assert.equal(withDrawnGround(() => 3, reader(() => [10]))(0, 0, 10, true), 3)
})

test('a sunk car is lifted onto the drawn road and takes its slope', () => {
  // The carriageway lies 0.9 m above the baked height and rises 10% to the north (-z).
  const road = (x, z) => 10.9 - .1 * z
  const p = pose(10)
  alignWheels(p, wheels, withDrawnGround(undefined, reader((x, z) => [road(x, z)])), true)
  assert.ok(Math.abs(p.position.y - road(0, 0)) < 1e-6, `y ${p.position.y}`)
  assert.ok(Math.abs(p.rotation.x - Math.atan(.1)) < 1e-6, `pitch ${p.rotation.x}`)
})

test('review case: lane and lower road at 10.0 m, an upper one at 10.9 m — the wheel stays on 10.0 m', () => {
  const ground = withDrawnGround(undefined, reader(() => [10, 10.9]))
  assert.equal(ground(0, 0, 10, true), 10)
  const p = pose(10)
  alignWheels(p, wheels, ground, true)
  assert.ok(Math.abs(p.position.y - 10) < 1e-9)
})

test('a deck above and an underpass below with nothing at the baked height: layer unknown, baked pose kept', () => {
  const ground = withDrawnGround(undefined, reader(() => [11.1, 8.9]))
  assert.equal(ground(0, 0, 10, true), undefined)
  const p = pose(10)
  alignWheels(p, wheels, ground, true)
  assert.equal(p.position.y, 10)
})

test('a ramp mouth: only the lower road is near, the deck 4.5 m up is never read', () => {
  const ground = withDrawnGround(undefined, reader(() => [9.1, 14.5]))
  assert.equal(ground(0, 0, 10, true), 9.1)
})

test('the carriageway is read before a kerb-high pavement, the tile ground only where no street is drawn', () => {
  const ground = withDrawnGround(undefined, reader(() => [10.1], () => 9.9, () => [10.4]))
  assert.equal(ground(0, 0, 10, true), 10.1)
  const verge = withDrawnGround(undefined, reader(() => [], () => 10.2))
  assert.equal(verge(0, 0, 10, true), 10.2)
})

test('a tile not read yet leaves the pose alone, nothing drawn near keeps the baked height', () => {
  const p = pose(10)
  alignWheels(p, wheels, withDrawnGround(undefined, () => undefined), true)
  assert.equal(p.position.y, 10)
  alignWheels(p, wheels, withDrawnGround(undefined, () => null), true)
  assert.equal(p.position.y, 10)
})

test('one waiting tile stops further bucketing in the update, not the reading of ready tiles', () => {
  const shares = []
  const batch = oneBatch((x, z, near, roadOnly, share) => {shares.push(share); return x < 0 ? undefined : 10})
  assert.equal(batch.read(-1, 0, 10), undefined)
  assert.equal(batch.read(1, 0, 10), 10)
  assert.equal(batch.read(-1, 0, 10), undefined)
  batch.next()
  batch.read(-1, 0, 10)
  assert.deepEqual(shares, [1, 0, 0, 1])
})
