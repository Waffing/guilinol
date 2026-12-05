import test from 'node:test'
import assert from 'node:assert/strict'
import {createGameLoop, createStepClock, fixedStep, maxSteps} from './game-loop.ts'
import {PoseInterpolator} from './walk/pose-interp.ts'

test('reset discards the old visual pair even for a sub-millimetre landing correction', () => {
  const poses = new PoseInterpolator()
  poses.snap(0, 10, 0)
  poses.beginSubstep(0, 10, 0); poses.endSubstep(0, 10.1, 0)
  assert.equal(poses.sample(0, 0, 10.1, 0).y, 10)
  poses.invalidate()
  assert.equal(poses.sample(0.5, 0, 10.1001, 0).y, 10.1001)
})

test('simulates in registry order before one presentation pass and sums CPU time', () => {
  let clock = 0
  const events = []
  const loop = createGameLoop({
    render: {update: (dt, alpha) => events.push(['render', dt, alpha])},
    physics: {fixedUpdate: dt => events.push(['physics', dt])},
    player: {fixedUpdate: dt => events.push(['player', dt])},
  }, () => clock++)
  loop.frame(fixedStep * 2.5)
  assert.deepEqual(events.map(([name]) => name), ['player','physics','player','physics','render'])
  assert.equal(events[0][1], fixedStep)
  assert.ok(Math.abs(events.at(-1)[2] - 0.5) < 1e-9)
  assert.deepEqual(loop.systems(), {player:2, physics:2, render:1})
  assert.equal(loop.systemMs('render'), 1)
  assert.equal(loop.systemMs('env'), 0)
})

test('dispatches all registered systems in budget order regardless of insertion order', () => {
  const expected = ['input', 'gameplay', 'player', 'physics', 'traffic', 'npc', 'camera', 'stream', 'env', 'render', 'ui']
  const called = []
  const systems = Object.fromEntries([...expected].reverse().map(name => [name, {update: () => called.push(name)}]))
  const loop = createGameLoop(systems)
  loop.frame(0)
  assert.deepEqual(called, expected)
  assert.deepEqual(Object.keys(loop.systems()), expected)
})

test('30 and 120 Hz both advance 600 ticks in ten seconds', () => {
  for (const hz of [30,120]) {
    let count = 0
    const loop = createGameLoop({physics:{fixedUpdate: () => count++}})
    for (let frame = 0; frame < hz * 10; frame++) loop.frame(1 / hz)
    assert.equal(count, 600)
  }
})

test('staged player receives one shared step budget before legacy work and render', () => {
  const events = []
  const loop = createGameLoop({
    player: {update: (_dt, alpha, steps) => events.push([steps, alpha])},
    render: {update: () => events.push('render')},
  })
  for (const elapsed of [fixedStep / 2, fixedStep / 2, 1]) {
    loop.beginFrame(elapsed)
    loop.updateThrough('player'); loop.updateThrough('player')
    events.push('legacy'); loop.updateThrough('ui')
  }
  assert.deepEqual(events, [[0, 0.5], 'legacy', 'render', [1, 0], 'legacy', 'render', [6, 0], 'legacy', 'render'])
})

test('manual tick can continue from the displayed interpolation phase', () => {
  const clock = createStepClock()
  clock.reset(0.5); clock.advance(fixedStep / 2)
  assert.equal(clock.steps, 1); assert.equal(clock.alpha, 0)
})

test('caps catchup without replaying dropped time; reset discards remainder', () => {
  let count = 0
  const loop = createGameLoop({physics:{fixedUpdate: () => count++}})
  loop.frame(80); loop.frame(0); loop.frame(fixedStep / 2)
  loop.reset(); loop.frame(fixedStep / 2)
  assert.equal(count, maxSteps)
})
