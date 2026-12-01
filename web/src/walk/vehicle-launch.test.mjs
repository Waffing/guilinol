// IDOK-675: who gets thrown by a vehicle, how far, and that walls, ledges, water and the map edge stop the flight.
import test from 'node:test'
import assert from 'node:assert/strict'
import {LAUNCH, confineLaunch, evaluateVehicleContact, startLaunch, stepLaunch} from './vehicle-launch.ts'
import {createKnockdownState, evaluateKnockdownPose} from './knockdown.ts'

const DT = 1 / 60, HALF = .85
const vehicle = (kind, speed) => ({kind, x: 0, z: 0, fx: 0, fz: 1, speed, ...(kind === 'car' ? {halfWidth: .77, halfLength: 1.8} : {halfWidth: .35, halfLength: .85})})
/** A player touched by the front bumper, `side` m off its middle. */
const ahead = (v, side = 0, over = {}) => ({x: side, z: v.halfLength + .2, vx: 0, vz: 0, radius: .29, ...over})
const flat = {groundAt: () => 0, insideHouse: () => false, pathBlocked: () => false, withinBounds: () => true}
function fly(hit, world = flat, floor = () => 0) {
  const launch = startLaunch(hit, 0), pos = {x: 0, y: HALF, z: 0}
  let vy = hit.vy, grounded = false, apex = 0, time = 0, landed = 0
  for (; time < 6; time += DT) {
    if (stepLaunch(launch, DT, grounded)) landed = time
    vy += (vy > 0 ? -LAUNCH.riseGravity : -LAUNCH.fallGravity) * DT
    const next = {x: pos.x + launch.vx * DT, y: pos.y + vy * DT, z: pos.z + launch.vz * DT}
    confineLaunch(launch, pos, next, DT, world)
    const ground = floor(next.x, next.z) + HALF
    grounded = vy <= 0 && next.y <= ground
    if (grounded) { next.y = ground; vy = 0 }
    Object.assign(pos, next); apex = Math.max(apex, pos.y - HALF)
    if (!launch.air && !Math.hypot(launch.vx, launch.vz)) break
  }
  return {pos, apex, time, landed, far: Math.hypot(pos.x, pos.z)}
}
const thrown = (kind, speed, side, over) => { const v = vehicle(kind, speed); return evaluateVehicleContact(v, ahead(v, side, over)) }

test('IDOK-620 stays: parked, slow and passing vehicles, and players who walk into a side, are only blocked', () => {
  for (const kind of ['car', 'scooter']) {
    assert.equal(thrown(kind, 0), null)
    assert.equal(thrown(kind, 5 / 3.6), null)
    assert.equal(thrown(kind, 4.1), null)
    const v = vehicle(kind, 8)
    assert.equal(evaluateVehicleContact(v, {x: v.halfWidth + .25, z: 0, vx: 0, vz: 0, radius: .29}), null, 'beside it')
    assert.equal(evaluateVehicleContact(v, {x: v.halfWidth + .25, z: v.halfLength - .8, vx: -1.65, vz: 0, radius: .29}), null, 'walks into its side')
    assert.equal(evaluateVehicleContact(v, {x: v.halfWidth + .25, z: v.halfLength - .8, vx: -9, vz: 0, radius: .29}), null, 'runs into its side')
    assert.equal(evaluateVehicleContact(v, {x: 0, z: -v.halfLength - .2, vx: 0, vz: 0, radius: .29}), null, 'behind it')
    assert.equal(thrown(kind, 8, 0, {vz: 6}), null, 'running ahead at nearly its speed')
  }
})

test('a front that went up to 0.2 s deep into the player between two frames still throws', () => {
  for (const kind of ['car', 'scooter']) {
    const v = vehicle(kind, 7)
    for (const deep of [0, .35, .7, 1.2]) for (const side of [-.3, 0, .3])
      assert.ok(evaluateVehicleContact(v, {...ahead(v, side), z: v.halfLength + .29 - deep}), `${kind} ${deep} ${side}`)
  }
})

test('distances: graze 1-2.5 m, e-bike 2.5-5.5 m, fast car 5-12 m, growing with speed; cars throw farther', t => {
  const far = (...args) => fly(thrown(...args)).far
  for (const kind of ['car', 'scooter']) {
    const graze = far(kind, 4.5, vehicle(kind, 0).halfWidth + .2)
    assert.ok(graze >= 1 && graze <= 2.5, `${kind} graze ${graze}`)
    let last = 0
    for (let speed = 4.2; speed <= 12; speed += .6) { const d = far(kind, speed); assert.ok(d >= last - 1e-6); last = d }
    assert.ok(last <= LAUNCH.maxTravelM + .2)
  }
  for (const speed of [6, 7, 10.8]) { const d = far('scooter', speed); t.diagnostic(`scooter ${speed}: ${d.toFixed(2)} m`); assert.ok(d >= 2.5 && d <= 5.5, `scooter ${speed}: ${d}`) }
  for (const speed of [8.5, 10, 12]) { const d = far('car', speed); t.diagnostic(`car ${speed}: ${d.toFixed(2)} m`); assert.ok(d >= 5 && d <= 12, `car ${speed}: ${d}`) }
  for (const speed of [5, 7, 10]) assert.ok(far('car', speed) > far('scooter', speed))
})

test('it is an arc: up, down, then a slide, in the vehicle direction and away from its middle', () => {
  const hit = thrown('car', 12), flight = fly(hit)
  assert.ok(flight.apex > .4 && flight.apex < .8, `${flight.apex}`)
  assert.ok(Math.abs(flight.landed - hit.flightSec) < .06 && flight.time > flight.landed + .5)
  assert.ok(flight.pos.z > 5 && Math.abs(flight.pos.x) < .01)
  assert.ok(fly(thrown('car', 8, .8)).pos.x > .3 && fly(thrown('car', 8, -.8)).pos.x < -.3)
  for (const kind of ['car', 'scooter']) for (const speed of [5, 12, 24]) for (const vx of [-9, 0, 9]) {
    const any = thrown(kind, speed, 0, {vx})
    if (any) assert.ok(Math.hypot(any.vx, any.vz) <= LAUNCH.maxMs + 1e-9 && any.vy <= LAUNCH.maxUpMs)
  }
})

test('walls, houses, the map edge, ledges, banks and unloaded ground stop the flight on the near side', () => {
  const hit = thrown('car', 12), z = 3
  const stops = {
    wall: {pathBlocked: (_x, z0, _x1, z1) => (z0 - z) * (z1 - z) <= 0},
    house: {insideHouse: (_x, at) => at > z},
    edge: {withinBounds: (_x, at) => at < z},
    ledge: {groundAt: (_x, at) => at < z ? 0 : -4},
    river: {groundAt: (_x, at) => at < z ? 0 : -1.2},
    missing: {groundAt: (_x, at) => at < z ? 0 : undefined},
    platform: {groundAt: (_x, at) => at < z ? 0 : 1.2},
  }
  for (const [name, world] of Object.entries(stops)) {
    const {pos} = fly(hit, {...flat, ...world})
    assert.ok(pos.z <= z && pos.z > z - .4, `${name}: ${pos.z}`)
  }
  const launch = startLaunch(hit, 0)
  confineLaunch(launch, {x: 0, y: HALF, z: 0}, {x: 0, y: HALF, z: .01}, DT, flat)
  assert.equal(Math.hypot(launch.vx, launch.vz), 0, 'held back by a railing')
})

test('gentle slopes and kerbs do not stop it', () => {
  const slope = (_x, at) => -.15 * at
  assert.ok(fly(thrown('car', 10), {...flat, groundAt: slope}, slope).far > 5)
  const bank = (_x, at) => -.5 * at
  const {pos} = fly(thrown('car', 12), {...flat, groundAt: bank}, bank)
  assert.ok(pos.z <= LAUNCH.maxDescentM / .5 + .2, 'does not roll on down a bank')
  const kerb = (_x, at) => at < 2 ? 0 : .16
  assert.ok(fly(thrown('car', 10), {...flat, groundAt: kerb}, kerb).far > 5)
})

test('the fall lasts for flight and slide, turns over once, then recovery works as before', () => {
  const hit = thrown('car', 12), state = createKnockdownState()
  state.triggerKnockdown('vehicle_hit', {x: 0, z: -1}, hit.severity, {yaw: 0, launch: {flightSec: hit.flightSec, slideSec: hit.slideSec}})
  let turned = 0, time = 0
  assert.deepEqual(state.knockbackVel, {x: 0, z: 0})
  while (state.phase === 'falling' && time < 5) {
    const snap = state.step(DT); time += DT
    if (snap.tumble > .3 && snap.tumble < .7) turned++
    const {q} = evaluateKnockdownPose(snap)
    assert.ok(Number.isFinite(q.x + q.y + q.z + q.w))
  }
  assert.ok(turned > 3)
  assert.ok(time >= hit.flightSec + hit.slideSec - DT && time < hit.flightSec + hit.slideSec + 1, `${time}`)
  while (state.phase !== 'mashing' && time < 12) { state.step(DT); time += DT }
  for (let press = 0; press < 5; press++) { state.recordRecoverMash(); state.step(DT) }
  while (state.isDown && time < 20) { state.step(DT); time += DT }
  assert.equal(state.isDown, false)
})
