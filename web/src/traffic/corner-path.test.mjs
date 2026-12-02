// IDOK-731: NPC vehicles turn on rounded corners — continuous heading, braked entry, no cut across the kerb.
import test from 'node:test'
import assert from 'node:assert/strict'
import {cornerLean, cornerLeg, cornerPose} from './corner-path.ts'
import {Traffic} from './sim.ts'

const lane = (sx, sz, ex, ez) => {
  const length = Math.hypot(ex - sx, ez - sz)
  return {start: {x: sx, z: sz}, dx: (ex - sx) / length, dz: (ez - sz) / length, length}
}
const turn = (a, b) => Math.atan2(Math.sin(b - a), Math.cos(b - a))

for (const [name, b] of [['right', lane(100, 0, 100, 100)], ['left', lane(100, 0, 100, -100)], ['shallow', lane(100, 0, 200, 40)]]) {
  test(`${name} corner: heading and position are continuous, the bend is bounded and stays inside the corner`, () => {
    const a = lane(0, 0, 100, 0)
    const leg = cornerLeg(a, b, 7, 9)
    assert.ok(leg > 1, `leg ${leg}`)
    const out = {x: 0, z: 0, yaw: 0, kappa: 0}
    // Ends meet the straight lanes, facing along them.
    cornerPose(a, 1.5, leg, b, 1.5, leg, -leg, out)
    assert.ok(Math.hypot(out.x - (100 - leg), out.z - 1.5) < 1e-9)
    assert.ok(Math.abs(turn(out.yaw, Math.atan2(a.dx, a.dz))) < 1e-9)
    cornerPose(a, 1.5, leg, b, 1.5, leg, leg, out)
    const ex = b.start.x + b.dx * leg - b.dz * 1.5, ez = b.start.z + b.dz * leg + b.dx * 1.5
    assert.ok(Math.hypot(out.x - ex, out.z - ez) < 1e-9)
    assert.ok(Math.abs(turn(out.yaw, Math.atan2(b.dx, b.dz))) < 1e-9)
    // Small steps along the curve never turn the heading by more than the bend allows.
    let lastYaw, lastX, lastZ, maxKappa = 0, maxStep = 0
    for (let along = -leg; along <= leg + 1e-9; along += 0.05) {
      assert.ok(cornerPose(a, 0, leg, b, 0, leg, along, out))
      maxKappa = Math.max(maxKappa, Math.abs(out.kappa))
      if (lastYaw !== undefined) {
        const step = Math.hypot(out.x - lastX, out.z - lastZ)
        maxStep = Math.max(maxStep, Math.abs(turn(lastYaw, out.yaw)) / Math.max(step, 1e-6))
      }
      lastYaw = out.yaw; lastX = out.x; lastZ = out.z
      // Never outside the two lanes: always on the inner side of both lane lines.
      const sideOfA = (out.z - a.start.z) * a.dx - (out.x - a.start.x) * a.dz
      const sideOfB = (out.z - b.start.z) * b.dx - (out.x - b.start.x) * b.dz
      const cross = a.dx * b.dz - a.dz * b.dx
      assert.ok(sideOfA * Math.sign(cross) >= -1e-6, `crossed lane a at ${along}`)
      assert.ok(sideOfB * Math.sign(cross) >= -1e-6, `crossed lane b at ${along}`)
    }
    assert.ok(maxStep <= maxKappa * 1.05 + 1e-6, `heading jumps: ${maxStep} vs bend ${maxKappa}`)
    assert.ok(1 / maxKappa >= 3, `bend radius ${(1 / maxKappa).toFixed(2)} m`)
  })
}

test('a U-turn or a straight joint is not rounded', () => {
  const a = lane(0, 0, 100, 0)
  assert.equal(cornerLeg(a, lane(100, 0, 0, 0.5), 7, 9), 0)
  assert.equal(cornerLeg(a, lane(100, 0, 200, 1), 7, 9), 0)
  // Short lanes keep their two corners apart.
  assert.ok(cornerLeg(lane(0, 0, 6, 0), lane(6, 0, 6, 50), 7, 9) <= 6 * 0.45 + 1e-9)
})

test('cars roll a little out of the turn, two-wheelers lean into it, both bounded', () => {
  assert.ok(cornerLean(3, false) > 0 && cornerLean(3, false) < 0.05)
  assert.ok(cornerLean(3, true) < 0 && cornerLean(3, true) > -0.22)
  assert.ok(cornerLean(-30, true) <= 0.21 && cornerLean(30, false) <= 0.045)
})

// An L junction: 100 m east, then 100 m south (a right turn when driving on the right).
const nodes = [[0, 0], [100, 0], [100, 100]].map(([x, z], id) => ({id, x, y: 0, z}))
const lanes = [
  {id: 0, from: 0, to: 1, kind: 'motor', cls: 'primary', offset: 0, width: 3, speedKmh: 40, street: 's'},
  {id: 1, from: 1, to: 2, kind: 'motor', cls: 'primary', offset: 0, width: 3, speedKmh: 40, street: 's'},
]
function drive(kind, roadHalf) {
  // Carriageway `roadHalf` metres either side of the centre lines, pavement beyond.
  const surface = (x, z) => (x <= 100 + roadHalf && Math.abs(z) <= roadHalf) || (z >= -roadHalf && Math.abs(x - 100) <= roadHalf) ? [0] : [1]
  const sim = new Traffic({nodes, lanes, signals: [], walks: []}, () => .5, 0, undefined, surface)
  const track = [...sim.allTracks()].find(t => t.from === 0 && !t.walk)
  const car = kind === 'car'
  const actor = {track, dist: 40, x: 40, y: 0, z: 0, speed: 10, kind, down: 0, dodge: 0, yaw: track.yaw, scale: 1, leaving: false,
    halfWidth: car ? .77 : .35, halfLength: car ? 1.8 : .85, height: 1.5}
  sim.actors.push(actor)
  const ticks = []
  for (let i = 0; i < 20 * 25 && actor.z < 40; i++) {
    sim.step(.05, {x: 100, y: 1, z: 0}, undefined, () => true)
    ticks.push({x: actor.x, z: actor.z, yaw: actor.yaw, speed: actor.speed, lean: actor.lean ?? 0, kappa: actor.cornerKappa, surface: surface(actor.x, actor.z)})
  }
  return {ticks, actor}
}

for (const kind of ['car', 'scooter']) test(`a ${kind} takes the junction on a curve, slower, without pivoting or leaving the road`, () => {
  const {ticks} = drive(kind, 4)
  assert.ok(ticks.at(-1).z >= 40, `never got round: ${JSON.stringify(ticks.at(-1))}`)
  let maxYawStep = 0, maxYawJerk = 0, cornerSpeedMax = 0, approach = 0, curved = 0, maxLean = 0
  for (let i = 1; i < ticks.length; i++) {
    const step = Math.abs(turn(ticks[i - 1].yaw, ticks[i].yaw))
    maxYawStep = Math.max(maxYawStep, step)
    if (i > 1) maxYawJerk = Math.max(maxYawJerk, Math.abs(turn(ticks[i - 1].yaw, ticks[i].yaw) - turn(ticks[i - 2].yaw, ticks[i - 1].yaw)))
    if (ticks[i].kappa !== undefined) { curved++; cornerSpeedMax = Math.max(cornerSpeedMax, ticks[i].speed) }
    else if (ticks[i].x < 80) approach = Math.max(approach, ticks[i].speed)
    assert.deepEqual(ticks[i].surface, [0], `off the road at ${ticks[i].x.toFixed(2)},${ticks[i].z.toFixed(2)}`)
    maxLean = Math.max(maxLean, Math.abs(ticks[i].lean))
    // Right turn: cars roll to the left (negative), riders lean right (positive).
    if (Math.abs(ticks[i].lean) > .005) assert.equal(Math.sign(ticks[i].lean), kind === 'car' ? -1 : 1)
  }
  assert.ok(curved >= 8, `only ${curved} ticks on the curve`)
  // A 90° turn used to happen in one tick; now no tick turns more than ~11°, and the turn rate changes gently.
  assert.ok(maxYawStep < .2, `heading jumped ${maxYawStep.toFixed(3)} rad in one tick`)
  assert.ok(maxYawJerk < .08, `turn rate jumped ${maxYawJerk.toFixed(3)} rad/tick`)
  assert.ok(cornerSpeedMax < approach - 1, `no slowing for the corner: ${cornerSpeedMax.toFixed(2)} vs ${approach.toFixed(2)}`)
  assert.ok(maxLean > (kind === 'car' ? .005 : .05), `no lean: ${maxLean}`)
})

test('where the kerb is close the corner shrinks instead of cutting across the pavement', () => {
  // Carriageway just wider than the car: the rounded corner must not cut over the pavement corner.
  const {ticks} = drive('car', 1.2)
  assert.ok(ticks.at(-1).z >= 40)
  for (const tick of ticks) assert.deepEqual(tick.surface, [0], `off the road at ${tick.x.toFixed(2)},${tick.z.toFixed(2)}`)
})
