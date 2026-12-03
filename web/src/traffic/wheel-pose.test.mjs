// IDOK-842: beyond the walking physics, traffic wheels stand on the ground as drawn.
import test from 'node:test'
import assert from 'node:assert/strict'
import {Object3D} from 'three'
import {alignWheels, withDrawnGround} from './wheel-pose.ts'

const wheels = [{x: -.8, y: 0, z: 1.34}, {x: .8, y: 0, z: 1.34}, {x: -.8, y: 0, z: -1.31}, {x: .8, y: 0, z: -1.31}]
// A drawn carriageway 0.6 m above the baked height, rising 10% to the north (-z), over tile ground 0.3 m lower.
const road = (x, z) => 10.6 - .1 * z
const drawn = (x, z, near, roadOnly) => {
  const street = road(x, z), ground = street - .3
  if (Math.abs(street - near) <= .6) return street
  return !roadOnly && Math.abs(ground - near) <= .6 ? ground : null
}

test('the physics wins where it reads something', () => {
  const ground = withDrawnGround(() => 3, drawn)
  assert.equal(ground(0, 0, 10, true), 3)
})

test('beyond the physics a sunk car is lifted onto the drawn road and takes its slope', () => {
  const ground = withDrawnGround(() => undefined, drawn)
  const pose = new Object3D()
  pose.position.set(0, 10, 0); pose.rotation.set(0, 0, 0, 'YXZ')
  alignWheels(pose, wheels, ground, true)
  assert.ok(Math.abs(pose.position.y - road(0, 0)) < 1e-6, `y ${pose.position.y}`)
  assert.ok(Math.abs(pose.rotation.x - Math.atan(.1)) < 1e-6, `pitch ${pose.rotation.x}`)
})

test('a tile not read yet leaves the pose alone, nothing drawn near keeps the baked height', () => {
  const pending = withDrawnGround(undefined, () => undefined)
  const pose = new Object3D()
  pose.position.set(0, 10, 0)
  alignWheels(pose, wheels, pending, true)
  assert.equal(pose.position.y, 10)
  const far = withDrawnGround(undefined, () => null)
  alignWheels(pose, wheels, far, true)
  assert.equal(pose.position.y, 10)
})

test('the carriageway is read before the tile ground under it', () => {
  const ground = withDrawnGround(undefined, drawn)
  assert.ok(Math.abs(ground(0, 0, 10, true) - road(0, 0)) < 1e-9)
})
