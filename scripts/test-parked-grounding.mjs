// IDOK-595 — unit tests for curbside parked car grounding (`parked-grounding.ts`) and
// `drawnGround(..., roadOnly=true)` carriageway filtering (`drawn-ground.ts`).
// Run: node --import tsx --test scripts/test-parked-grounding.mjs
import assert from 'node:assert/strict'
import {test} from 'node:test'
import * as THREE from 'three'
import {drawnGround} from '../web/src/traffic/drawn-ground.ts'
import {parkedGrounding} from '../web/src/traffic/parked-grounding.ts'

const ROAD = 0, SIDEWALK = 1, MARKING = 2
const near = (a, b, tol = 1e-4) => Math.abs(a - b) <= tol

const WHEELS = [
  {x: -0.74, y: 0, z: -1.1},
  {x: -0.74, y: 0, z: 1.25},
  {x: 0.74, y: 0, z: -1.1},
  {x: 0.74, y: 0, z: 1.25},
]

function makeCar(x, bakedY, z, yaw = 1.268, slot = 250, wheels = WHEELS) {
  return {
    slot,
    variant: {geometry: 0},
    wheels,
    x,
    bakedY,
    z,
    yaw,
    solid: {x, y: bakedY, z, yaw, halfWidth: 0.8, halfLength: 2.0, height: 1.35},
  }
}

test('parkedGrounding: lifts sunken parked car onto raised road surface (IDOK-595 exact scenario) and syncs solid.y', () => {
  const applied = new Map()
  const pg = parkedGrounding(
    (item, y, pitch, roll) => applied.set(item.slot, {y, pitch, roll}),
    () => 153.902,
    () => 153.902,
    () => [ROAD],
  )
  const carA = makeCar(-776.6, 153.7, 166.0, 1.268, 250)
  const carB = makeCar(-782.7, 153.7, 164.1, 1.268, 251)
  pg.setItems([carA, carB])

  // First update immediately lifts both cars off baked 153.7 to actual road 153.902
  pg.update(0.05, {x: -778.0, z: 164.5})
  assert.ok(near(applied.get(250).y, 153.902))
  assert.ok(near(applied.get(251).y, 153.902))
  assert.ok(near(applied.get(250).pitch, 0))
  assert.ok(near(applied.get(250).roll, 0))
  assert.ok(near(carA.solid.y, 153.902), 'curbside solid.y tracks grounded height')
  assert.ok(near(carB.solid.y, 153.902))

  // Settle after 3 consistent looks (1s apart)
  pg.update(1.05, {x: -778.0, z: 164.5})
  pg.update(1.05, {x: -778.0, z: 164.5})
  const snap = pg.probe()
  assert.equal(snap.grounded, 2)
  assert.equal(snap.settled, 2)
  assert.equal(snap.waiting, 0)

  // Idle check: zero extra ground samples for several seconds after settling
  const before = snap.samples
  for (let i = 0; i < 60; i++) pg.update(0.05, {x: -778.0, z: 164.5})
  assert.equal(pg.probe().samples, before, 'settled cars stop sampling per frame')
})

test('parkedGrounding: grounds cleanly in fly mode when collider is undefined using drawn carriageway', () => {
  const applied = new Map()
  let walkerReady = false
  const pg = parkedGrounding(
    (item, y, pitch, roll) => applied.set(item.slot, {y, pitch, roll}),
    () => (walkerReady ? 154.22 : undefined),
    () => 153.902,
    () => [ROAD],
  )
  const car = makeCar(-776.6, 153.7, 166.0, 1.268, 250)
  pg.setItems([car])

  // Fly mode: sampleGround is undefined, drawnGround provides 153.902
  pg.update(0.05, {x: -776.5, z: 159.4})
  assert.ok(near(applied.get(250).y, 153.902))
  assert.equal(pg.probe().cars[0].source, 'drawn')

  // Settle in fly mode
  pg.update(1.05, {x: -776.5, z: 159.4})
  pg.update(1.05, {x: -776.5, z: 159.4})
  assert.equal(pg.probe().settled, 1)

  // Later enter walk mode on a landmark deck 0.32m above drawn street: collider wins after recheck
  walkerReady = true
  pg.update(8.1, {x: -776.5, z: 159.4})
  assert.ok(near(applied.get(250).y, 154.22), 'landmark deck collider > drawn + 0.05 wins')
  assert.equal(pg.probe().cars[0].source, 'collider')
})

test('parkedGrounding: road collider arriving after terrain lifts car cleanly on recheck', () => {
  let roadLoaded = false
  const applied = new Map()
  const pg = parkedGrounding(
    (item, y, pitch, roll) => applied.set(item.slot, {y, pitch, roll}),
    () => (roadLoaded ? 153.92 : 153.70),
    undefined,
    () => [ROAD],
  )
  const car = makeCar(0, 153.7, 0, 0, 250)
  pg.setItems([car])

  pg.update(0.05, {x: 0, z: 0})
  assert.ok(near(applied.get(250).y, 153.70))

  roadLoaded = true
  pg.update(1.05, {x: 0, z: 0})
  assert.ok(near(applied.get(250).y, 153.92), 'recheck catches late-arriving road collider')
  assert.ok(near(car.solid.y, 153.92))
})

test('parkedGrounding: aligns pitch and roll on sloped road so all 4 wheels touch the plane', () => {
  // Plane: y = 150 + 0.04 * x + 0.06 * z (yaw = 0 -> +z forward, +x right)
  const plane = (x, z) => 150 + 0.04 * x + 0.06 * z
  const applied = new Map()
  const pg = parkedGrounding(
    (item, y, pitch, roll) => applied.set(item.slot, {y, pitch, roll}),
    (x, z) => plane(x, z),
    (x, z) => plane(x, z),
    () => [ROAD],
  )
  const car = makeCar(10, 150.5, 5, 0, 250)
  pg.setItems([car])
  pg.update(0.05, {x: 10, z: 5})

  const pose = applied.get(250)
  const expectedY = plane(10, 5)
  assert.ok(near(pose.y, expectedY, 1e-3), `y ${pose.y} vs ${expectedY}`)
  assert.ok(near(pose.pitch, -Math.atan(0.06), 1e-3), `pitch ${pose.pitch}`)
  assert.ok(near(pose.roll, Math.atan(0.04 / Math.hypot(1, 0.06)), 1e-3), `roll ${pose.roll}`)
})

test('parkedGrounding: rejects kerb-side wheel stepping onto sidewalk or verge without tilting the car', () => {
  // Yaw = 0 (+z forward). Road is x <= 0.5 at y = 153.90; sidewalk is x > 0.5 at y = 154.10.
  // Car center at x = 0.0 -> kerb-side wheels at x = +0.74 overhang onto sidewalk!
  const applied = new Map()
  const pg = parkedGrounding(
    (item, y, pitch, roll) => applied.set(item.slot, {y, pitch, roll}),
    (x) => (x > 0.5 ? 154.10 : 153.90),
    (x) => (x > 0.5 ? null : 153.90),
    (x) => (x > 0.5 ? [SIDEWALK] : [ROAD]),
  )
  const car = makeCar(0, 153.7, 0, 0, 250)
  pg.setItems([car])
  pg.update(0.05, {x: 0, z: 0})

  const pose = applied.get(250)
  assert.ok(near(pose.y, 153.90, 1e-3), `car stays at road height, got ${pose.y}`)
  assert.ok(near(pose.roll, 0, 1e-3), `car must not tilt onto sidewalk, got roll=${pose.roll}`)
})

test('parkedGrounding: rejects overpass far above baked height and preserves pose across cell reloads', () => {
  const applied = new Map()
  let height = 159.5 // 5.8 m above baked 153.7 -> overpass deck!
  const pg = parkedGrounding(
    (item, y, pitch, roll) => applied.set(item.slot, {y, pitch, roll}),
    () => height,
    () => height,
    () => [ROAD],
  )
  const car = makeCar(10, 153.7, 20, 1.0, 250)
  pg.setItems([car])
  pg.update(0.05, {x: 10, z: 20})
  assert.ok(near(applied.get(250).y, 153.7), 'overpass deck outside HEIGHT_BAND is rejected')

  // Now real road surface appears at 153.95
  height = 153.95
  pg.update(2.0, {x: 10, z: 20})
  assert.ok(near(applied.get(250).y, 153.95))

  // Simulate crossing a 256m cell boundary (setItems called with fresh object at same x,z,yaw)
  applied.clear()
  const reloaded = makeCar(10, 153.7, 20, 1.0, 255)
  pg.setItems([reloaded])
  assert.ok(near(applied.get(255).y, 153.95), 'reloaded cell keeps cached grounded height without 1-frame sink flicker')
  assert.ok(near(reloaded.solid.y, 153.95))
})

test('drawnGround(roadOnly=true): returns carriageway aSurface=0 height and ignores sidewalk/marking triangles', () => {
  const scene = new THREE.Scene()
  const tileGroup = new THREE.Group()
  tileGroup.position.set(0, 0, 0)
  const plane = new THREE.PlaneGeometry(256, 256, 4, 4)
  plane.rotateX(-Math.PI / 2)
  plane.translate(128, 153.7, 128)
  const groundMat = new THREE.MeshStandardMaterial({map: new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1)})
  tileGroup.add(new THREE.Mesh(plane, groundMat))
  scene.add(tileGroup)

  const streetMat = new THREE.MeshStandardMaterial({vertexColors: true})
  // Build 3 stacked triangles covering (10..20, 10..20):
  // 1) road (aSurface=0) at y=153.90
  // 2) marking (aSurface=2) at y=153.92
  // 3) sidewalk (aSurface=1) at y=154.10
  const pos = new Float32Array([
    10, 153.90, 10,  20, 153.90, 10,  10, 153.90, 20,
    10, 153.92, 10,  20, 153.92, 10,  10, 153.92, 20,
    10, 154.10, 10,  20, 154.10, 10,  10, 154.10, 20,
  ])
  const surf = new Uint8Array([ROAD, ROAD, ROAD, MARKING, MARKING, MARKING, SIDEWALK, SIDEWALK, SIDEWALK])
  const streetGeo = new THREE.BufferGeometry()
  streetGeo.setAttribute('position', new THREE.BufferAttribute(pos, 3))
  streetGeo.setAttribute('aSurface', new THREE.BufferAttribute(surf, 1))
  const streetMesh = new THREE.Mesh(streetGeo, streetMat)
  const tileRef = {x: 0, z: 0}
  streetMesh.userData.tileSlices = () => [{tile: tileRef, vertexStart: 0, count: 9, indices: null}]
  scene.add(streetMesh)

  const read = drawnGround(scene, streetMat, () => 5000)
  // Default mode (bollards / bus stops): highest surface = sidewalk 154.10
  assert.ok(near(read(12, 12, 153.8), 154.10))
  // roadOnly mode (parked cars): only aSurface=0 carriageway = 153.90
  assert.ok(near(read(12, 12, 153.8, true), 153.90))
  // Outside road polygon: roadOnly returns null (does not drop down to 153.70 terrain!)
  assert.equal(read(50, 50, 153.8, true), null)
  // Default mode outside road polygon still returns terrain 153.70
  assert.ok(near(read(50, 50, 153.8), 153.70))
})
