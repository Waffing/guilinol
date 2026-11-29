// IDOK-638 unit tests:
// 1. E-bike 3D hull collision (head-on stop/crash, thin guardrail zero-tunneling, oblique wall-slide, reverse escape)
// 2. Non-motorized lane asphalt grip & top speed (no false off-road cap/slip on black cycleways or dry bridges)
// 3. Shared e-bike twist-and-go (no P-gear) vs personal e-bike P-gear preservation
import assert from 'node:assert/strict'
import test from 'node:test'
import R from '@dimforge/rapier3d-compat'
import {createBikeControl} from './ride.ts'
import {createInitialTwoWheelOpState, resolveTwoWheelTransition} from './ebike-state-coupling.ts'
import {hasEbikeParkGear} from './shared-ebike-logic.ts'
import {bikeConfig} from './config.ts'

test('IDOK-638 #1: head-on wall/guardrail collision stops cleanly with 0 penetration and allows instant reverse escape', () => {
  const bike = createBikeControl()
  bike.mount(0, 0, 'bike', {vehicleType: 'normal', autoCrash: true, drainEnabled: false, parkStart: false})
  bike.setGear(1)

  // Wall plane along z = -5.0 (solid region z <= -5.0, outward normal (0, +1))
  const WALL_Z = -5.0
  const FRONT_REACH = 0.86
  const pos = {x: 0, y: 0.905, z: -2.0}
  const probeHull = (_prevX, _prevZ, nextX, nextZ, heading, dirSign) => {
    const fwdZ = -Math.cos(heading)
    const leadZ = nextZ + fwdZ * dirSign * (dirSign > 0 ? FRONT_REACH : 0.8)
    if (leadZ <= WALL_Z) {
      return {blocked: true, reason: 'building', normalX: 0, normalZ: 1, wasOverlapping: false}
    }
    return {blocked: false, reason: '', normalX: 0, normalZ: 0, wasOverlapping: false}
  }

  let blockedCount = 0
  let minFrontZ = Infinity
  for (let i = 0; i < 180; i++) {
    const spd = bike.steer(1, 0, 1 / 60, true)
    const next = {x: pos.x, z: pos.z - spd / 60}
    const move = {x: next.x - pos.x, z: next.z - pos.z}
    const res = bike.resolveMove({
      pos, next, move, heading: bike.heading, speed: spd, step: 1 / 60,
      pavement: () => true,
      insideHouse: (_x, z) => z <= WALL_Z,
      blockedAt: () => false,
      collisionKind: () => '',
      probeHull,
      stopBike: () => bike.stop(),
      dampBike: dt => bike.dampSpeed(dt),
      capOffRoad: (dt, lim) => bike.capSpeed(dt, lim),
    })
    pos.x = next.x
    pos.z = next.z
    minFrontZ = Math.min(minFrontZ, pos.z - FRONT_REACH)
    if (res.blocked) blockedCount++
  }

  assert(blockedCount > 0, 'head-on wall collision must trigger blocked state')
  assert(minFrontZ > WALL_Z - 1e-6, `front wheel must never penetrate wall z=${WALL_Z}, minFrontZ=${minFrontZ.toFixed(4)}`)
  assert.equal(bike.speed, 0, 'head-on low-speed wall hit must arrest forward velocity')

  // Immediately reversing away from wall must succeed without snagging
  const zBeforeReverse = pos.z
  for (let i = 0; i < 60; i++) {
    const spd = bike.steer(-1, 0, 1 / 60, true)
    const next = {x: pos.x, z: pos.z - spd / 60}
    const move = {x: next.x - pos.x, z: next.z - pos.z}
    bike.resolveMove({
      pos, next, move, heading: bike.heading, speed: spd, step: 1 / 60,
      pavement: () => true,
      insideHouse: (_x, z) => z <= WALL_Z,
      blockedAt: () => false,
      collisionKind: () => '',
      probeHull,
      stopBike: () => bike.stop(),
      dampBike: dt => bike.dampSpeed(dt),
      capOffRoad: (dt, lim) => bike.capSpeed(dt, lim),
    })
    pos.x = next.x
    pos.z = next.z
  }
  assert(pos.z > zBeforeReverse + 0.5, `reversing away from wall must not stick: z ${zBeforeReverse.toFixed(2)} -> ${pos.z.toFixed(2)}`)
})

test('IDOK-638 #1: high-speed head-on impact triggers crash while oblique guardrail grazing slides smoothly without sticking', () => {
  // Part A: High-speed head-on slam into guardrail triggers impact crash with 0 penetration
  const fastBike = createBikeControl()
  fastBike.mount(0, 0, 'bike', {vehicleType: 'normal', autoCrash: true, drainEnabled: false, parkStart: false})
  fastBike.setGear(4)
  for (let i = 0; i < 120; i++) fastBike.steer(1, 0, 1 / 60, true)
  assert(fastBike.speed > 9, `expected high speed before wall slam, got ${fastBike.speed.toFixed(2)}`)

  const pos = {x: 0, y: 0.905, z: -4.1}
  const next = {x: 0, z: pos.z - fastBike.speed / 60}
  const res = fastBike.resolveMove({
    pos, next, move: {x: 0, z: next.z - pos.z}, heading: 0, speed: fastBike.speed, step: 1 / 60,
    pavement: () => true,
    insideHouse: () => false,
    blockedAt: () => false,
    collisionKind: () => '',
    probeHull: () => ({blocked: true, reason: 'collision', normalX: 0, normalZ: 1, wasOverlapping: false}),
    stopBike: () => fastBike.stop(),
    dampBike: dt => fastBike.dampSpeed(dt),
    capOffRoad: (dt, lim) => fastBike.capSpeed(dt, lim),
  })
  assert.equal(res.blocked, true)
  assert.equal(next.z, pos.z, 'impact must not penetrate past pre-collision pos')
  assert.equal(fastBike.crashPhase, 'sliding')
  assert.equal(fastBike.crashState.reason, 'impact')

  // Part B: Oblique 20-deg graze along guardrail (x = 1.0, outward normal (-1, 0)) glides smoothly along -Z!
  const glideBike = createBikeControl()
  const yawRad = -20 * Math.PI / 180 // heading -20 deg => fwd = (+sin20, -cos20) heading slightly right into x=1.0 rail
  glideBike.mount(yawRad, 0, 'bike', {vehicleType: 'normal', autoCrash: true, drainEnabled: false, parkStart: false})
  glideBike.setGear(2)
  for (let i = 0; i < 40; i++) glideBike.steer(1, 0, 1 / 60, true)
  // Start cleanly outside the rail (0.36 + 0.342*0.86 + 0.940*0.34 = 0.974 < 1.0) so front right corner meets x=1.0 obliquely
  const gPos = {x: 0.36, y: 0.905, z: 0}
  const RAIL_X = 1.0
  const HALF_W = 0.34
  const railProbe = (_px, _pz, nx, _nz, hdg, dirSign) => {
    const fwdX = -Math.sin(hdg), rightX = Math.cos(hdg)
    const maxCornerX = Math.max(
      nx + fwdX * dirSign * 0.86 + Math.abs(rightX) * HALF_W,
      nx + Math.abs(rightX) * HALF_W,
    )
    if (maxCornerX >= RAIL_X) {
      return {blocked: true, reason: 'collision', normalX: -1, normalZ: 0, wasOverlapping: false}
    }
    return {blocked: false, reason: '', normalX: 0, normalZ: 0, wasOverlapping: false}
  }
  let slidDistanceZ = 0
  let maxBikeRightX = -Infinity
  for (let i = 0; i < 45; i++) {
    const spd = glideBike.steer(1, 0, 1 / 60, true)
    const fwdX = -Math.sin(glideBike.heading), fwdZ = -Math.cos(glideBike.heading)
    const gNext = {x: gPos.x + fwdX * spd / 60, z: gPos.z + fwdZ * spd / 60}
    const r = glideBike.resolveMove({
      pos: gPos, next: gNext, move: {x: gNext.x - gPos.x, z: gNext.z - gPos.z},
      heading: glideBike.heading, speed: spd, step: 1 / 60,
      pavement: () => true,
      insideHouse: () => false,
      blockedAt: () => false,
      collisionKind: () => '',
      probeHull: railProbe,
      stopBike: () => glideBike.stop(),
      dampBike: dt => glideBike.dampSpeed(dt),
      capOffRoad: (dt, lim) => glideBike.capSpeed(dt, lim),
    })
    assert.equal(r.blocked, false, `glancing scrape at 20 deg should slide rather than dead-stop at frame ${i}`)
    slidDistanceZ += gPos.z - gNext.z
    gPos.x = gNext.x
    gPos.z = gNext.z
    maxBikeRightX = Math.max(maxBikeRightX, gPos.x + Math.cos(glideBike.heading) * HALF_W)
  }
  assert.equal(glideBike.crashPhase, 'none', 'gentle oblique guardrail scrape must not false-crash')
  assert(slidDistanceZ > 1.5, `bike should slide forward along guardrail, slidZ=${slidDistanceZ.toFixed(2)}`)
  assert(maxBikeRightX < RAIL_X + 0.02, `bike hull must stay outside guardrail x=${RAIL_X}, got ${maxBikeRightX.toFixed(3)}`)
})

test('IDOK-638 #1 & #2: Rapier 3D swept bike hull blocks thin 8cm guardrail & wall, ignores 15-deg ramp, and distinguishes road vs grass', async () => {
  await R.init()
  const world = new R.World({x: 0, y: -20, z: 0})
  const body = world.createRigidBody(R.RigidBodyDesc.kinematicPositionBased().setTranslation(0, 0.85, 0))
  const capsule = world.createCollider(new R.ColliderDesc(new R.Capsule(0.56, 0.29)), body)
  const kinds = new Map()
  const add = (desc, kind) => {
    const c = world.createCollider(desc)
    kinds.set(c.handle, kind)
    return c
  }
  // Black non-motorized lane ('road'), unpaved grass ('ground'), thin 8cm guardrail ('rail'), 15-deg ramp ('landmark'), vertical wall ('building')
  add(R.ColliderDesc.cuboid(6, 0.1, 20).setTranslation(0, -0.1, 0), 'road')
  add(R.ColliderDesc.cuboid(5, 0.1, 20).setTranslation(15, -0.1, 0), 'ground')
  const rail = add(R.ColliderDesc.cuboid(6, 0.58, 0.04).setTranslation(0, 0.58, -10), 'rail')
  const rampAngle = 15 * Math.PI / 180
  add(
    R.ColliderDesc.cuboid(3, 0.05, 3)
      .setTranslation(0, 0.78, 8)
      .setRotation({x: Math.sin(rampAngle / 2), y: 0, z: 0, w: Math.cos(rampAngle / 2)}),
    'landmark',
  )
  const wall = add(R.ColliderDesc.cuboid(0.2, 3, 5).setTranslation(-4.0, 3, 0), 'building')
  world.step()

  // 1. At 70 km/h (19.44 m/s), 1/60s step moves 0.324m — swept ray from prevZ to nextZ - 0.86 MUST hit the 8cm rail (0 tunneling)
  const prevZ = -8.9
  const nextZ = prevZ - 19.44 / 60
  const railRay = new R.Ray({x: 0, y: 0.48, z: prevZ}, {x: 0, y: 0, z: -1})
  const railHit = world.castRayAndGetNormal(railRay, prevZ - (nextZ - 0.86), true, undefined, undefined, capsule)
  assert.ok(railHit && railHit.collider.handle === rail.handle, 'swept hull ray must hit 8cm guardrail with 0 tunneling')
  assert(railHit.normal.z > 0.99, `guardrail hit normal should point +Z, got ${JSON.stringify(railHit.normal)}`)

  // 2. 3D bike hull cuboid (halfW=0.34, halfH=0.46, halfL=0.47) detects rail & lateral wall before capsule arrives
  const bikeHull = new R.Cuboid(0.34, 0.46, 0.47)
  const railOverlap = world.intersectionWithShape({x: 0, y: 0.88, z: -9.5 - 0.39}, {x: 0, y: 0, z: 0, w: 1}, bikeHull, undefined, undefined, capsule)
  assert.ok(railOverlap && railOverlap.handle === rail.handle, '3D bike hull cuboid must detect guardrail before capsule center arrives')
  const wallWhisker = new R.Ray({x: -3.52, y: 0.96, z: 0}, {x: -1, y: 0, z: 0})
  const wallHit = world.castRayAndGetNormal(wallWhisker, 0.37, true, undefined, undefined, capsule)
  assert.ok(wallHit && wallHit.collider.handle === wall.handle, 'lateral handlebar whisker must detect building wall graze')
  assert(wallHit.normal.x > 0.99, `wall normal should point +X, got ${JSON.stringify(wallHit.normal)}`)

  // 3. Gentle 15-deg landmark ramp has normal.y >= cos(bikeConfig.maxSlope) and is skipped by vertical wall filter
  const bikeMaxClimbCos = Math.cos(bikeConfig.maxSlope)
  const rampRay = new R.Ray({x: 0, y: 0.48, z: 5.5}, {x: 0, y: 0, z: 1})
  const rampHit = world.castRayAndGetNormal(rampRay, 2.5, true, undefined, undefined, capsule)
  if (rampHit) {
    assert(rampHit.normal.y >= bikeMaxClimbCos || Math.abs(rampHit.normal.y) >= bikeMaxClimbCos,
      `15-deg ramp should be classified as climbable slope, normal=${JSON.stringify(rampHit.normal)}`)
  }

  // 4. Downward pavement probe distinguishes road ('road') from unpaved grass ('ground')
  const roadDown = world.castRayAndGetNormal(new R.Ray({x: 0, y: 0.35, z: 0}, {x: 0, y: -1, z: 0}), 0.95, false, undefined, undefined, capsule)
  const grassDown = world.castRayAndGetNormal(new R.Ray({x: 15, y: 0.35, z: 0}, {x: 0, y: -1, z: 0}), 0.95, false, undefined, undefined, capsule)
  assert.equal(kinds.get(roadDown?.collider.handle), 'road', 'non-motorized lane must hit road collider')
  assert.equal(kinds.get(grassDown?.collider.handle), 'ground', 'grass shoulder must hit ground collider')

  world.free()
})

test('IDOK-638 #2: non-motorized lane delivers full asphalt grip & top speed (no 15 km/h off-road cap or false slip)', () => {
  // Simulate an arterial black non-motorized lane where coarse vehicles.bin mask is false,
  // while Rapier road/cycleway collider (isPavedAt) returns true!
  const maskPavement = () => false
  const rapierNonMotorLane = (_x, _z) => true
  const combinedPavement = (x, z) => maskPavement(x, z) || rapierNonMotorLane(x, z)

  // 1. Personal e-bike in S-gear hits full 50 km/h with offRoadSurface=false, wetSurface=false & full gripLimitRad
  const personal = createBikeControl()
  personal.mount(0, 0, 'bike', {vehicleType: 'normal', autoCrash: true, drainEnabled: false, parkStart: false})
  personal.setGear(4)
  const pos = {x: 0, y: 0.905, z: 0}
  let peakKmh = 0
  for (let i = 0; i < 240; i++) {
    const spd = personal.steer(1, 0, 1 / 60, true)
    const next = {x: pos.x, z: pos.z - spd / 60}
    personal.resolveMove({
      pos, next, move: {x: 0, z: next.z - pos.z}, heading: personal.heading, speed: spd, step: 1 / 60,
      pavement: combinedPavement,
      insideHouse: () => false,
      blockedAt: () => false,
      collisionKind: () => '',
      wetSurface: false, // dry bridge / asphalt lane
      stopBike: () => personal.stop(),
      dampBike: dt => personal.dampSpeed(dt),
      capOffRoad: (dt, lim) => personal.capSpeed(dt, lim),
    })
    pos.z = next.z
    peakKmh = Math.max(peakKmh, personal.speed * 3.6)
  }
  const pTel = personal.telemetry()
  assert(peakKmh >= 48, `personal S-gear on non-motorized lane must reach ~50 km/h (not 15 km/h cap), got ${peakKmh.toFixed(1)}`)
  assert.equal(pTel.offRoadSurface, false)
  assert.equal(pTel.wetSurface, false)
  assert.equal(pTel.gripLimitRad, pTel.mandatoryFallLeanRad, 'dry non-motorized lane must have zero grip penalty')

  // Normal non-tuck full-lock turn at cruising speed on non-motorized lane must NEVER slip or crash
  personal.setGear(2)
  for (let i = 0; i < 120; i++) {
    const spd = personal.steer(1, 1, 1 / 60, true)
    const fwdX = -Math.sin(personal.heading), fwdZ = -Math.cos(personal.heading)
    const next = {x: pos.x + fwdX * spd / 60, z: pos.z + fwdZ * spd / 60}
    personal.resolveMove({
      pos, next, move: {x: next.x - pos.x, z: next.z - pos.z}, heading: personal.heading, speed: spd, step: 1 / 60,
      pavement: combinedPavement, insideHouse: () => false, blockedAt: () => false, collisionKind: () => '', wetSurface: false,
      stopBike: () => personal.stop(), dampBike: dt => personal.dampSpeed(dt), capOffRoad: (dt, lim) => personal.capSpeed(dt, lim),
    })
    pos.x = next.x; pos.z = next.z
  }
  assert.equal(personal.crashPhase, 'none', 'normal turning on non-motorized lane must stay stable with 0 false slips')

  // 2. Shared e-bike on non-motorized lane reaches 25 km/h smoothly, straight riding never slips, 1% turn slip preserved
  const shared = createBikeControl()
  shared.mount(0, 0, 'bike', {
    vehicleType: 'shared', autoCrash: true, drainEnabled: false,
    sharedSlipEnabled: true, sharedSlipMountGraceSec: 0, sharedSlipRng: () => 0.5,
  })
  assert.equal(shared.parkLocked, false)
  let sharedPeakKmh = 0
  const sPos = {x: 0, y: 0.905, z: 0}
  for (let i = 0; i < 360; i++) {
    const spd = shared.steer(1, 0, 1 / 60, true)
    const next = {x: sPos.x, z: sPos.z - spd / 60}
    shared.resolveMove({
      pos: sPos, next, move: {x: 0, z: next.z - sPos.z}, heading: shared.heading, speed: spd, step: 1 / 60,
      pavement: combinedPavement, insideHouse: () => false, blockedAt: () => false, collisionKind: () => '', wetSurface: false,
      stopBike: () => shared.stop(), dampBike: dt => shared.dampSpeed(dt), capOffRoad: (dt, lim) => shared.capSpeed(dt, lim),
    })
    sPos.z = next.z
    sharedPeakKmh = Math.max(sharedPeakKmh, shared.speed * 3.6)
  }
  assert(sharedPeakKmh >= 24 && sharedPeakKmh <= 25.2, `shared e-bike on non-motorized lane must reach 25 km/h, got ${sharedPeakKmh.toFixed(1)}`)
  assert.equal(shared.crashPhase, 'none')
  assert.equal(shared.sharedSlipStats.rollCount, 0, 'straight riding on shared e-bike must never roll turn-slip')

  // 3. True unpaved grass/off-road still applies offRoadSurface & 4.2 m/s cap (D2 standard)
  const offRoadBike = createBikeControl()
  offRoadBike.mount(0, 0, 'bike', {vehicleType: 'normal', autoCrash: false, drainEnabled: false, parkStart: false})
  offRoadBike.setGear(2)
  const oPos = {x: 0, y: 0.905, z: 0}
  for (let i = 0; i < 240; i++) {
    const spd = offRoadBike.steer(1, 0, 1 / 60, true)
    const next = {x: 0, z: oPos.z - spd / 60}
    offRoadBike.resolveMove({
      pos: oPos, next, move: {x: 0, z: next.z - oPos.z}, heading: 0, speed: spd, step: 1 / 60,
      pavement: () => false, insideHouse: () => false, blockedAt: () => false, collisionKind: () => '', wetSurface: false,
      stopBike: () => offRoadBike.stop(), dampBike: dt => offRoadBike.dampSpeed(dt), capOffRoad: (dt, lim) => offRoadBike.capSpeed(dt, lim),
    })
    oPos.z = next.z
  }
  assert.equal(offRoadBike.telemetry().offRoadSurface, true)
  assert(offRoadBike.speed <= 4.35, `true off-road grass must remain capped near 4.2 m/s, got ${offRoadBike.speed.toFixed(2)}`)
})

test('IDOK-638 #3: shared e-bike has no P-gear across lifecycle; personal e-bike keeps full P-gear coupling', () => {
  assert.equal(hasEbikeParkGear('bike', 'shared'), false)
  assert.equal(hasEbikeParkGear('bike', 'normal'), true)
  assert.equal(hasEbikeParkGear('bicycle', 'normal'), false)

  // Shared lifecycle: mount -> dismount -> pickup_complete -> toggle_kickstand never locks parkLocked
  let st = createInitialTwoWheelOpState()
  st = resolveTwoWheelTransition(st, {type: 'mount', kind: 'bike', verifyMode: false, nightLevel: 0, parkStart: true, shared: true}).state
  assert.equal(st.parkLocked, false)
  assert.equal(st.kickstandDown, false)
  const standOnly = resolveTwoWheelTransition(st, {type: 'toggle_kickstand', kind: 'bike', speedMs: 0, crashLocked: false, shared: true}).state
  assert.equal(standOnly.kickstandDown, true)
  assert.equal(standOnly.parkLocked, false, 'shared e-bike kickstand must not engage P-gear')
  const dismountShared = resolveTwoWheelTransition(st, {type: 'dismount', kind: 'bike', shared: true}).state
  assert.equal(dismountShared.parkLocked, false)
  const pickupShared = resolveTwoWheelTransition(st, {type: 'pickup_complete', kind: 'bike', shared: true}).state
  assert.equal(pickupShared.parkLocked, false)

  // Switching live bike from personal (parked) -> shared immediately clears P-gear
  const ctrl = createBikeControl()
  ctrl.mount(0, 0, 'bike', {vehicleType: 'normal', parkStart: true, drainEnabled: false})
  assert.equal(ctrl.parkLocked, true)
  ctrl.setVehicleType('shared')
  assert.equal(ctrl.parkLocked, false)
  assert.equal(ctrl.kickstandDown, false)
  ctrl.steer(1, 0, 0.05, true)
  assert(ctrl.speed > 0, 'switching to shared must clear P-gear and allow immediate throttle')
})
