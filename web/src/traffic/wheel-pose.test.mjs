// IDOK-842: beyond the walking physics, traffic wheels stand on the ground as drawn, on their own layer.
import test from 'node:test'
import assert from 'node:assert/strict'
import * as THREE from 'three'
import {BUCKET_PER_CALL, BUCKET_WRITES_PER_CALL, drawnGround} from './drawn-ground.ts'
import {alignWheels, staggeredWheels, withDrawnGround} from './wheel-pose.ts'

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
const pose = y => {const p = new THREE.Object3D(); p.position.set(0, y, 0); p.rotation.set(0, 0, 0, 'YXZ'); return p}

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

// The real reader over tiles of small road triangles at 10 m, all in one 8 m cell.
const scene = tiles => {
  const world = new THREE.Scene(), street = new THREE.MeshBasicMaterial()
  for (const {x, triangles} of tiles) {
    const plane = new THREE.PlaneGeometry(256, 256, 8, 8).rotateX(-Math.PI / 2).translate(128, 0, 128)
    const group = new THREE.Group(); group.position.set(x, 0, 0)
    group.add(new THREE.Mesh(plane, new THREE.MeshStandardMaterial({map: new THREE.Texture()}))); world.add(group)
    if (!triangles) continue
    const p = new Float32Array(triangles * 9)
    for (let t = 0; t < triangles; t++) p.set([x + 129, 10, 129, x + 129, 10, 135, x + 135, 10, 129], t * 9)
    const geometry = new THREE.BufferGeometry()
    geometry.setAttribute('position', new THREE.BufferAttribute(p, 3)); geometry.setAttribute('aSurface', new THREE.BufferAttribute(new Uint8Array(triangles * 3), 1))
    const slice = {tile: {x, z: 0}, vertexStart: 0, count: triangles * 3, indices: null}
    const layer = new THREE.Mesh(geometry, street); layer.userData.tileSlices = () => [slice]; world.add(layer)
  }
  return drawnGround(world, street)
}
const budget = () => ({triangles: BUCKET_PER_CALL, writes: BUCKET_WRITES_PER_CALL})

test('two small cold tiles share one budget: 3,000 triangles take two updates', () => {
  const read = scene([{x: 0, triangles: 1500}, {x: 256, triangles: 1500}]), first = budget()
  assert.equal(read(130, 130, 10, true, first), 10)
  assert.equal(read(386, 130, 10, true, first), undefined)
  assert.equal(first.triangles, 0)
  const second = budget()
  assert.equal(read(386, 130, 10, true, second), 10)
  assert.equal(second.triangles, 2 * BUCKET_PER_CALL - 3000)
})

test('missing tiles spend nothing, a cold tile after them is still taken in', () => {
  const read = scene([{x: 0, triangles: 0}, {x: 256, triangles: 1500}]), left = budget()
  assert.equal(read(130, 130, 10, true, left), undefined)
  assert.equal(read(900, 130, 10, true, left), undefined)
  assert.equal(left.triangles, BUCKET_PER_CALL)
  assert.equal(read(386, 130, 10, true, left), 10)
})

test('with no budget left a ready tile is read, a cold one is not touched', () => {
  const read = scene([{x: 0, triangles: 1500}, {x: 256, triangles: 1500}])
  assert.equal(read(130, 130, 10, true, budget()), 10)
  const none = {triangles: 0, writes: 0}
  assert.equal(read(130, 130, 10, true, none), 10)
  assert.equal(read(386, 130, 10, true, none), undefined)
  assert.deepEqual(none, {triangles: 0, writes: 0})
})

test('far cars: two groups aligned on alternate updates, the off update reuses the last correction', () => {
  const s = staggeredWheels(), road = (x, z) => 10.6 - .1 * z, ground = withDrawnGround(undefined, reader((x, z) => [road(x, z)]))
  const a = {}, b = {}, lane = {}, calls = []
  const run = owner => {
    let read = 0
    const p = pose(10)
    const how = s.align(p, wheels, (...args) => {read++; return ground(...args)}, true, 0, owner, lane, () => true)
    calls.push([how, read]); return p
  }
  const first = [run(a), run(b)]
  for (const p of first) assert.ok(Math.abs(p.position.y - 10.6) < 1e-6)
  s.next()
  const second = [run(a), run(b)]
  assert.deepEqual(calls.slice(2).map(c => c[0]).sort(), ['aligned', 'reused'])
  for (const p of second) {
    assert.ok(Math.abs(p.position.y - 10.6) < 1e-6, `y ${p.position.y}`)
    assert.ok(Math.abs(p.rotation.x - Math.atan(.1)) < 1e-6)
  }
  assert.equal(calls.find(c => c[0] === 'reused')[1], 0)
})

test('a new lane drops the correction; a car the physics reached is aligned every update', () => {
  const s = staggeredWheels(), ground = withDrawnGround(undefined, reader(() => [10.6]))
  const car = {}, near = {}
  const once = (owner, track, far) => s.align(pose(10), wheels, ground, true, 0, owner, track, () => far)
  once(car, 'lane1', true); s.next(); once(car, 'lane1', true); s.next()
  assert.equal(once(car, 'lane2', true), 'aligned')
  for (let i = 0; i < 4; i++) {s.next(); assert.equal(once(near, 'lane1', false), 'aligned')}
})

test('a 1 m step under a far car is eased: bounded acceleration, no overshoot, settled within a second', async () => {
  const {CORRECTION_ACCEL} = await import('./wheel-pose.ts')
  const s = staggeredWheels(), car = {}, lane = {}, dt = .05
  let level = 10, prev = [], settled = -1
  for (let i = 0; i < 40; i++) {
    if (i === 5) level = 11
    s.next(dt)
    const p = pose(10)
    s.align(p, wheels, withDrawnGround(undefined, reader(() => [level])), true, 0, car, lane, () => true)
    const y = p.position.y
    assert.ok(y <= 11 + 1e-9, `overshoot ${y}`)
    if (prev.length === 2) assert.ok(Math.abs(y - 2 * prev[1] + prev[0]) <= CORRECTION_ACCEL * dt * dt + 1e-9, `jerk at ${i}`)
    prev = [prev.at(-1) ?? y, y]
    if (settled < 0 && i > 5 && Math.abs(y - 11) < 1e-6) settled = i
  }
  assert.ok(settled > 6 && (settled - 5) * dt <= 1, `settled at update ${settled}`)
})

test('a new car, or one more than 3 m off, takes its correction at once', () => {
  const s = staggeredWheels(), car = {}, lane = {}
  s.next(.05)
  const p = pose(10)
  s.align(p, wheels, withDrawnGround(undefined, reader(() => [10.5])), true, 0, car, lane, () => false)
  assert.equal(p.position.y, 10.5)
})

test('on a steady slope the eased height keeps pace with the aligned one', () => {
  const s = staggeredWheels(), car = {}, lane = {}, dt = .05
  let worst = 0
  for (let i = 0; i < 60; i++) {
    s.next(dt)
    const z = -i * .5, road = 10 + .1 * i * .5, p = pose(road - .5)
    p.position.z = z
    s.align(p, wheels, withDrawnGround(undefined, reader((x, wz) => [10 - .1 * wz])), true, 0, car, lane, () => true)
    if (i > 10) worst = Math.max(worst, Math.abs(p.position.y - road))
  }
  assert.ok(worst < .01, `lag ${worst}`)
})

test('a car that stops mid-step keeps easing until it stands on the step, then reports settled', () => {
  const s = staggeredWheels(), car = {}, lane = {}, dt = .05
  const at = level => {s.next(dt); const p = pose(10); s.align(p, wheels, withDrawnGround(undefined, reader(() => [level])), true, 0, car, lane, () => true); return p.position.y}
  at(10); at(10)
  assert.equal(s.easing(car), false)
  // A far car reads the ground every other update: the step is seen on the first or the second one.
  let first = at(11)
  if (first === 10) first = at(11)
  assert.ok(first < 10.5 && s.easing(car), `first ${first}`)
  let y = first, updates = 0
  while (s.easing(car) && updates < 100) {y = at(11); updates++}
  assert.equal(y, 11)
  assert.ok(updates * dt <= 1, `settled after ${updates} updates`)
})

test('a car the physics reached shows within 0.1 m of its aligned height', async () => {
  const {NEAR_LAG} = await import('./wheel-pose.ts')
  const s = staggeredWheels(), car = {}, lane = {}, dt = .05
  let level = 10
  for (let i = 0; i < 20; i++) {
    if (i === 5) level = 10.3
    s.next(dt)
    const p = pose(10)
    s.align(p, wheels, withDrawnGround(undefined, reader(() => [level])), true, 0, car, lane, () => false)
    assert.ok(Math.abs(p.position.y - level) <= NEAR_LAG + 1e-9, `update ${i}: ${p.position.y} vs ${level}`)
  }
})

test('the easing depends on simulated time, not on how often it is called', () => {
  // The same 1 m step, updated at 20 Hz or at 60 Hz with the time between updates given, settles alike.
  const settle = hz => {
    const s = staggeredWheels(), car = {}, lane = {}
    let t = 0, level = 10
    for (let i = 0; i < hz * 3; i++) {
      if (i === hz) level = 11
      s.next(1 / hz)
      const p = pose(10)
      s.align(p, wheels, withDrawnGround(undefined, reader(() => [level])), true, 0, car, lane, () => true)
      if (i >= hz && Math.abs(p.position.y - 11) < 1e-3 && !t) t = (i - hz + 1) / hz
    }
    return t
  }
  const a = settle(20), b = settle(60)
  assert.ok(a > 0 && b > 0 && Math.abs(a - b) < .15, `20 Hz ${a}s, 60 Hz ${b}s`)
})
