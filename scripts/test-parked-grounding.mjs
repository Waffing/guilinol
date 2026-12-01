// IDOK-595 — unit tests for curbside parked car grounding (`parked-grounding.ts`) and
// `drawnGround(..., roadOnly=true)` carriageway filtering (`drawn-ground.ts`).
// Run: node --import tsx --test scripts/test-parked-grounding.mjs
import assert from 'node:assert/strict'
import {test} from 'node:test'
import * as THREE from 'three'
import {SolidGrid} from '../web/src/traffic/contact.ts'
import {drawnGround} from '../web/src/traffic/drawn-ground.ts'
import {parkedGrounding} from '../web/src/traffic/parked-grounding.ts'
import {probeParkedPickupCarGround, resetReparkedCarGroundState} from '../web/src/walk/parked-car-ground.ts'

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

  // P2-4: Missing aSurface attribute in roadOnly mode must return null (never leak sidewalk/marking triangles)
  streetGeo.deleteAttribute('aSurface')
  assert.equal(read(12, 12, 153.8, true), null, 'roadOnly without aSurface returns null')
  assert.ok(near(read(12, 12, 153.8), 154.10), 'default mode without aSurface still reads highest surface')
})

test('P1-1: fly mode with kerb-side wheel stepping off carriageway grounds immediately and settles without pending loop', () => {
  const applied = new Map()
  // Fly mode: groundAt always returns undefined.
  // Car center at x=0 is on carriageway (153.902), but right-front wheel (x=+0.74, z=+1.25) overhangs off carriageway (drawnAt returns null).
  const pg = parkedGrounding(
    (item, y, pitch, roll) => applied.set(item.slot, {y, pitch, roll}),
    () => undefined,
    (x, z) => (x > 0.5 && z > 0 ? null : 153.902),
    () => [ROAD],
  )
  const car = makeCar(0, 153.7, 0, 0, 250)
  pg.setItems([car])

  // First update immediately lifts the car out of baked 153.70 onto 153.902
  pg.update(0.05, {x: 0, z: 0})
  assert.ok(near(applied.get(250).y, 153.902, 1e-3), `expected 153.902, got ${applied.get(250).y}`)
  assert.ok(near(applied.get(250).roll, 0, 1e-3))
  assert.equal(pg.probe().grounded, 1)
  assert.equal(pg.probe().cars[0].source, 'drawn')

  // Settles after 3 consistent looks and stops polling
  pg.update(1.05, {x: 0, z: 0})
  pg.update(1.05, {x: 0, z: 0})
  const settledSnap = pg.probe()
  assert.equal(settledSnap.settled, 1)
  const samplesAtSettle = settledSnap.samples
  for (let i = 0; i < 40; i++) pg.update(0.05, {x: 0, z: 0})
  assert.equal(pg.probe().samples, samplesAtSettle, 'settled fly-mode car stops polling per frame')
})

test('P1-2: 3-wheel L-shaped fit on 8% longitudinal grade with zero camber yields exact zero roll and center y', () => {
  // Pure 8% longitudinal grade, 0% lateral camber: y = 150 + 0.08 * z (yaw = 0 -> +z forward).
  // Right-front wheel (+0.74, +1.25) is off-carriageway (null), leaving an asymmetric L-shaped 3-wheel set.
  const grade = (_, z) => 150 + 0.08 * z
  const applied = new Map()
  const pg = parkedGrounding(
    (item, y, pitch, roll) => applied.set(item.slot, {y, pitch, roll}),
    () => undefined,
    (x, z) => (x > 0.5 && z > 0 ? null : grade(x, z)),
    () => [ROAD],
  )
  const car = makeCar(0, 150.0, 0, 0, 250)
  pg.setItems([car])
  pg.update(0.05, {x: 0, z: 0})

  const pose = applied.get(250)
  assert.ok(near(pose.y, 150.0, 1e-4), `center y must stay 150.0, got ${pose.y}`)
  assert.ok(near(pose.roll, 0, 1e-4), `zero-camber 3-wheel L-fit must produce 0 roll, got ${pose.roll}`)
  assert.ok(near(pose.pitch, -Math.atan(0.08), 1e-4), `pitch must match 8% grade, got ${pose.pitch}`)
})

test('P2-5b: steep 8% longitudinal grade with kerb-side wheels clipping raised sidewalk keeps 8% pitch and zero roll', () => {
  // 8% longitudinal slope on road (x <= 0.5), +0.20m sidewalk step on kerb side (x > 0.5).
  // Front/rear road wheels are ±0.10m from centerY (> WHEEL_CENTER_KEEP=0.08m), yet must NOT be discarded.
  const applied = new Map()
  const pg = parkedGrounding(
    (item, y, pitch, roll) => applied.set(item.slot, {y, pitch, roll}),
    (x, z) => 150 + 0.08 * z + (x > 0.5 ? 0.20 : 0),
    undefined,
    () => [ROAD],
  )
  const car = makeCar(0, 150.0, 0, 0, 250)
  pg.setItems([car])
  pg.update(0.05, {x: 0, z: 0})

  const pose = applied.get(250)
  assert.ok(near(pose.y, 150.0, 1e-3), `expected center y 150.0, got ${pose.y}`)
  assert.ok(near(pose.roll, 0, 1e-3), `kerb-clipping roll must be suppressed, got ${pose.roll}`)
  assert.ok(near(pose.pitch, -Math.atan(0.08), 1e-3), `8% longitudinal pitch must be preserved, got ${pose.pitch}`)
})

test('P2-5a: CachedPose preserves dueAt across 256m cell reloads and rechecks immediately on fly-to-walk transition', () => {
  let colliderReady = false
  let roadY = 153.90
  const applied = new Map()
  const pg = parkedGrounding(
    (item, y, pitch, roll) => applied.set(item.slot, {y, pitch, roll}),
    () => (colliderReady ? 154.20 : undefined),
    () => roadY,
    () => [ROAD],
  )
  pg.setItems([makeCar(10, 153.7, 20, 1.0, 250)])
  // Settle in fly mode at t = 0.05 -> 1.10 -> 2.15 (dueAt becomes 2.15 + 8 = 10.15)
  pg.update(0.05, {x: 10, z: 20})
  pg.update(1.05, {x: 10, z: 20})
  pg.update(1.05, {x: 10, z: 20})
  assert.equal(pg.probe().settled, 1)

  // Advance to t = 7.15 (3s before dueAt=10.15), reload cell, and change roadY to verify recheck fires at t=10.15 (not 7.15+8=15.15)
  pg.update(5.0, {x: 10, z: 20})
  pg.setItems([makeCar(10, 153.7, 20, 1.0, 251)])
  roadY = 153.96
  pg.update(3.1, {x: 10, z: 20}) // t = 10.25 > 10.15
  assert.ok(near(applied.get(251).y, 153.96, 1e-3), 'preserved dueAt triggers recheck on original schedule, not delayed +8s')

  // Now simulate fly -> walk transition: another car sees collider -> colliderSeen becomes true;
  // reloading a cached fly-mode car must schedule dueAt = 0 immediately.
  pg.setItems([makeCar(10, 153.7, 20, 1.0, 251), makeCar(18, 153.7, 20, 1.0, 252)])
  colliderReady = true
  pg.update(0.05, {x: 18, z: 20}) // car 252 triggers colliderSeen = true
  // Reload cell with car 251 (hadCollider still false in cache if not yet rechecked, or check fresh reload)
  pg.setItems([makeCar(10, 153.7, 20, 1.0, 253)])
  pg.update(0.05, {x: 10, z: 20})
  assert.ok(near(applied.get(253).y, 154.20, 1e-3), 'fly-to-walk cell reload immediately rechecks landmark deck collider')
})

test('P1-3: drivable pickup car re-parking resets stale bakedY and increments pickups.revision on height change', () => {
  const grid = new SolidGrid()
  const solid = {x: -776.6, y: 153.7, z: 166.0, yaw: 1.2, halfWidth: 0.765, halfLength: 1.802, height: 1.5}
  grid.add(solid)
  const revAfterAdd = grid.revision

  let matrixUpdates = 0
  const mesh = {
    name: 'car',
    position: {x: -776.6, y: 153.7, z: 166.0},
    userData: {bakedY: 153.7},
    updateMatrix() { matrixUpdates++ },
  }

  // Initial spawn: lifts from 153.70 to 153.90, updates solid.y, and bumps grid.revision
  const moved1 = probeParkedPickupCarGround(mesh, () => 153.90, 1000, solid, grid)
  assert.equal(moved1, true)
  assert.ok(near(mesh.position.y, 153.90))
  assert.ok(near(solid.y, 153.90))
  assert.equal(matrixUpdates, 1)
  assert.equal(grid.revision, revAfterAdd + 1, 'pickups.revision must increment when solid.y changes')

  // Settle initial car (groundStable -> 3, nextGroundProbe -> +8000ms)
  assert.equal(probeParkedPickupCarGround(mesh, () => 153.90, 2000, solid, grid), false)
  assert.equal(probeParkedPickupCarGround(mesh, () => 153.90, 3000, solid, grid), false)
  assert.equal(mesh.userData.groundStable, 3)
  assert.equal(mesh.userData.nextGroundProbe, 11000)

  // Player drives car up a hill (+4.3m above original spawn bakedY=153.7) and re-parks at y=158.0.
  // attachMeshToCell copies userData (carrying stale bakedY=153.7, groundStable=3, nextGroundProbe=11000)
  // and calls resetReparkedCarGroundState(record).
  const reparkedSolid = {x: -500.0, y: 158.0, z: 400.0, yaw: 0.5, halfWidth: 0.765, halfLength: 1.802, height: 1.5}
  grid.add(reparkedSolid)
  const revBeforeReparkProbe = grid.revision
  const reparked = {
    name: 'car',
    position: {x: -500.0, y: 158.0, z: 400.0},
    userData: {...mesh.userData},
    updateMatrix() { matrixUpdates++ },
  }
  resetReparkedCarGroundState(reparked)
  assert.equal(reparked.userData.bakedY, 158.0, 'bakedY must reset to re-parked y')
  assert.equal(reparked.userData.groundStable, 0)
  assert.equal(reparked.userData.nextGroundProbe, 0)

  // Ground probe at hill road height 158.22 succeeds immediately instead of being rejected by stale bakedY=153.7
  const moved2 = probeParkedPickupCarGround(reparked, () => 158.22, 4000, reparkedSolid, grid)
  assert.equal(moved2, true)
  assert.ok(near(reparked.position.y, 158.22))
  assert.ok(near(reparkedSolid.y, 158.22))
  assert.equal(grid.revision, revBeforeReparkProbe + 1, 'pickups.revision must increment on re-parked car lift')
})
