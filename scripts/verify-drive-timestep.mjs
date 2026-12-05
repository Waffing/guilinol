import assert from 'node:assert/strict'
import R from '@dimforge/rapier3d-compat'
import {createCarControl} from '../web/src/walk/car.ts'
import {createCarGearbox} from '../web/src/walk/car-gearbox.ts'
import {walkConfig} from '../web/src/walk/config.ts'
import {createGameLoop} from '../web/src/game-loop.ts'

const tape = [
  {seconds: 3, forward: 1, right: 0},
  {seconds: 1, forward: 1, right: 1},
  {seconds: 2, forward: 1, right: 0},
  {seconds: 1, forward: 1, right: -1},
  {seconds: 1, forward: -1, right: 0},
]

await R.init()
function replay(hz, clock) {
  const car = createCarControl()
  car.mount(0, 0, {mode: 'street', gtaPhysics: true})
  const gearbox = createCarGearbox({strict: false})
  const world = new R.World({x: 0, y: -9.81, z: 0})
  try {
    world.createCollider(R.ColliderDesc.cuboid(300, 1, 300).setTranslation(0, -1, 0))
    const body = world.createRigidBody(R.RigidBodyDesc.kinematicPositionBased().setTranslation(0, walkConfig.height / 2 + 0.01, 0))
    const shape = world.createCollider(R.ColliderDesc.capsule(walkConfig.height / 2 - walkConfig.radius, walkConfig.radius), body)
    const mover = world.createCharacterController(0.01)
    world.step()
    let input = tape[0], count = 0, remainder = 0
    function advance(dt) {
      count++
      const pedal = gearbox.pedals(input.forward, car.speed, dt)
      car.steer(pedal.forward, input.right, dt, true, {handbrake: pedal.holdBrake})
      const pos = body.translation()
      mover.computeColliderMovement(shape, {x: car.velX * dt, y: walkConfig.fallGravity * dt * dt, z: car.velZ * dt})
      const move = mover.computedMovement()
      body.setNextKinematicTranslation({x: pos.x + move.x, y: pos.y + move.y, z: pos.z + move.z})
      world.timestep = dt
      world.step()
    }
    const loop = createGameLoop({player: {update(_dt, _alpha, steps) {
      for (let substep = 0; substep < steps; substep++) advance(1 / 60)
    }}})
    for (input of tape) {
      for (let frame = 0; frame < input.seconds * hz; frame++) {
        const dt = 1 / hz
        if (clock === 'registry') loop.frame(dt)
        else if (clock === 'variable') advance(dt)
        else {
          remainder += Math.min(0.12, dt)
          while (remainder >= 1 / 60 - 1e-7) {
            remainder = Math.max(0, remainder - 1 / 60)
            advance(1 / 60)
          }
        }
      }
    }
    const {x, z} = body.translation()
    assert(Math.hypot(x, z) > 20, 'tape did not drive the vehicle')
    if (clock !== 'variable') assert.equal(count, 480)
    return {x, z}
  } finally { world.free() }
}

const distance = (left, right) => Math.hypot(left.x - right.x, left.z - right.z)
const baseline = new Map()
for (const clock of ['legacy', 'variable', 'registry']) {
  const ends = [30, 120].map(hz => {
    const end = replay(hz, clock)
    if (clock === 'legacy') baseline.set(hz, end)
    if (clock === 'registry') assert(distance(end, baseline.get(hz)) < 0.001)
    return end
  })
  const deltaMeters = distance(...ends)
  console.log(JSON.stringify({clock, hz30: ends[0], hz120: ends[1], deltaMeters}))
  if (clock === 'registry') assert(deltaMeters < 0.5)
}
