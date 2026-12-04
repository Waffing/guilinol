// IDOK-902 arrivals hall: layout sanity and the door / collision rules, no browser.
import test from 'node:test'
import assert from 'node:assert/strict'
import { HALL_ANCHOR, HALL_DOORS, doorLanding, doorUnderWalker, hallDistance } from './frame.ts'
import { HALL_SPAWN, LANES, OBSTACLES, PLAYER, SERVICE_COUNTER, WALKABLE, DOOR_EXIT_X } from './layout.ts'
import { clearAt, moveInHall } from './collision.ts'

const clear = (x, z) => clearAt(WALKABLE, OBSTACLES, PLAYER.radius, x, z)

test('spawn, counter stand and every door vestibule are free', () => {
  assert.ok(clear(HALL_SPAWN.x, HALL_SPAWN.z), 'spawn')
  assert.ok(clear(SERVICE_COUNTER.stand.x, SERVICE_COUNTER.stand.z), 'counter stand')
  for (const d of HALL_DOORS) {
    assert.ok(clear(-2.2, d.indoor.z), `inside door ${d.id}`)
    assert.ok(clear(DOOR_EXIT_X + .1, d.indoor.z), `door ${d.id} exit line`)
  }
})

test('passer-by lanes keep a body width off every obstacle', () => {
  for (const lane of LANES) {
    const n = Math.ceil(Math.hypot(lane.to.x - lane.from.x, lane.to.z - lane.from.z) / .5)
    for (let i = 0; i <= n; i++) {
      const x = lane.from.x + (lane.to.x - lane.from.x) * i / n, z = lane.from.z + (lane.to.z - lane.from.z) * i / n
      assert.ok(clear(x, z), `${lane.id} at ${x.toFixed(1)},${z.toFixed(1)}`)
    }
  }
})

test('the spawn walks to the arrivals exit and on to door 3 without a wall in the way', () => {
  let p = { x: HALL_SPAWN.x, z: HALL_SPAWN.z }
  for (const [tx, tz] of [[-30, -1], [-10, -1], [-10, -9], [.6, -9]]) {
    for (let i = 0; i < 400 && Math.hypot(tx - p.x, tz - p.z) > .05; i++) {
      const d = Math.hypot(tx - p.x, tz - p.z), s = Math.min(.15, d)
      p = moveInHall(WALKABLE, OBSTACLES, PLAYER.radius, p.x, p.z, (tx - p.x) / d * s, (tz - p.z) / d * s)
    }
    assert.ok(Math.hypot(tx - p.x, tz - p.z) < .1, `stuck before ${tx},${tz} at ${p.x.toFixed(2)},${p.z.toFixed(2)}`)
  }
  assert.ok(p.x > DOOR_EXIT_X)
})

test('a fast step never tunnels through the partition or a carousel', () => {
  const hit = moveInHall(WALKABLE, OBSTACLES, PLAYER.radius, -24, -20, -6, 0)
  assert.ok(hit.x > -25.7, `partition at ${hit.x}`)
  const belt = moveInHall(WALKABLE, OBSTACLES, PLAYER.radius, -44, -7, 0, -8)
  assert.ok(belt.z > -9.5, `carousel at ${belt.z}`)
})

test('door trigger: walking into the glass enters, walking along the facade does not', () => {
  const d = HALL_DOORS[2]
  const at = { x: d.world.x + d.out.x * .9, z: d.world.z + d.out.z * .9 }
  assert.equal(doorUnderWalker(at, { x: -d.out.x * .1, z: -d.out.z * .1 })?.id, 3)
  assert.equal(doorUnderWalker(at, { x: d.out.z * .1, z: -d.out.x * .1 }), null)
  assert.equal(doorUnderWalker(at, { x: d.out.x * .1, z: d.out.z * .1 }), null, 'walking out')
  // Pressed against the glass after a slow frame: facing in and moved a moment ago.
  const yawIn = Math.atan2(d.out.x, d.out.z)
  const pressed = { x: d.world.x + d.out.x * .3, z: d.world.z + d.out.z * .3 }
  assert.equal(doorUnderWalker(pressed, { x: 0, z: 0 }, yawIn, true)?.id, 3)
  assert.equal(doorUnderWalker(pressed, { x: 0, z: 0 }, yawIn, false), null)
  assert.equal(doorUnderWalker(pressed, { x: 0, z: 0 }, yawIn + Math.PI, true), null, 'facing away')
})

test('leaving lands on the kerb outside the same door, facing out, and the hall sits inside T2', () => {
  for (const d of HALL_DOORS) {
    const l = doorLanding(d)
    assert.ok(Math.abs(Math.hypot(l.x - d.world.x, l.z - d.world.z) - 1.5) < 1e-6)
    assert.ok(-Math.sin(l.yaw) * d.out.x - Math.cos(l.yaw) * d.out.z > .99)
    assert.equal(doorUnderWalker(l, { x: 0, z: 0 }, l.yaw, true), null, `door ${d.id} landing re-enters`)
    assert.ok(hallDistance(l) < 1.6)
  }
  // T2 footprint west edge is near x = -25639; the hall's back wall must stay inside it.
  assert.ok(HALL_ANCHOR.x - 60 > -25639)
})
