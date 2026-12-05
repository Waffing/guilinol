import test from 'node:test'
import assert from 'node:assert/strict'
import {createGameLoop, createStepClock, fixedStep, maxSteps} from './game-loop.ts'
import {PoseInterpolator} from './walk/pose-interp.ts'
import {createPhysicsFrame} from './walk/physics-frame.ts'

test('fixed physics commits spatial steps before subsequent queries; zero-step frames only present', () => {
  const events = []
  const walker = createPhysicsFrame(request => events.push(request), () => 0, () => true)
  function* frame(steps) {
    events.push('input')
    for (let sub = 0; sub < steps; sub++) {
      yield 'control'; events.push('target'); yield 'vehicle:tick'
      events.push('query'); yield 'walk:tick'; events.push('snapshot')
    }
    yield 'present'; events.push('pose')
  }
  const loop = createGameLoop({
    player: {beginFrame: (_dt, _alpha, steps) => walker.begin(frame(steps)), fixedUpdate: walker.control, update: walker.present},
    physics: {fixedUpdate: walker.physics}, traffic: {fixedUpdate: () => events.push('traffic')},
  })
  loop.frame(0); loop.frame(fixedStep * 2)
  const sub = ['target', 'vehicle:tick', 'query', 'walk:tick', 'snapshot', 'traffic']
  assert.deepEqual(events, ['input','pose','input',...sub,...sub,'pose'])
})

test('a reset or loss of readiness after control cancels a queued physics request', () => {
  for (const invalidation of ['epoch', 'readiness']) {
    let epoch = 0, ready = true, steps = 0, presented = false
    const frame = createPhysicsFrame(() => steps++, () => epoch, () => ready)
    function* batch() {
      yield 'control'
      if ((yield 'vehicle:tick') !== false) yield 'walk:tick'
      yield 'present'; presented = true
    }
    frame.begin(batch()); frame.control()
    if (invalidation === 'epoch') epoch++; else ready = false
    frame.physics(); frame.control(); frame.physics(); frame.present()
    assert.equal(steps, 0); assert.equal(presented, true)
  }
})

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
  const expected = ['input', 'player', 'physics', 'traffic', 'gameplay', 'npc', 'camera', 'stream', 'env', 'render', 'ui']
  const called = []
  const systems = Object.fromEntries([...expected].reverse().map(name => [name, {update: () => called.push(name)}]))
  const loop = createGameLoop(systems)
  loop.frame(0)
  assert.deepEqual(called, expected)
  assert.deepEqual(Object.keys(loop.systems()), expected)
})

test('a same-frame camera reader sees the new pose without double dispatch or nested CPU charges', () => {
  for (const phase of ['beginFrame', 'update']) {
    let time = 0, pose = 0
    const seen = []
    const loop = createGameLoop({
      player: {[phase]() { time += 2; loop.presentCameraBeforeReaders(); seen.push(pose); time++ }},
      camera: {update() { time += 5; pose++ }},
      stream: {update() { seen.push(pose) }},
    }, () => time)
    for (const dt of [0, 1 / 120, 1 / 30]) {
      loop.beginFrame(dt); loop.updateThrough('player'); loop.presentCameraBeforeReaders(); loop.updateThrough('ui')
      assert.deepEqual(loop.systems(), {player:3, camera:5, stream:0})
    }
    assert.deepEqual(seen, [1,1,2,2,3,3])
  }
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

test('weather advances once before fixed steps; environment presents once after stream', () => {
  let weather = 0, time = 0
  const events = []
  const loop = createGameLoop({
    physics: {fixedUpdate() { events.push('physics:' + weather) }},
    stream: {update() { events.push('stream') }},
    env: {beginFrame() { weather++; time += 2 }, update() { events.push('env'); time += 3 }},
    render: {update() { events.push('render'); time++ }},
  }, () => time)
  for (const dt of [0, fixedStep * 2]) {
    loop.beginFrame(dt); loop.updateThrough('env'); loop.updateThrough('ui')
    assert.equal(loop.systemMs('env'), 5)
    assert.equal(loop.systemMs('render'), 1)
  }
  assert.deepEqual(events, ['stream','env','render','physics:2','physics:2','stream','env','render'])
})

test('caps catchup without replaying dropped time; reset discards remainder', () => {
  let count = 0
  const loop = createGameLoop({physics:{fixedUpdate: () => count++}})
  loop.frame(80); loop.frame(0); loop.frame(fixedStep / 2)
  loop.reset(); loop.frame(fixedStep / 2)
  assert.equal(count, maxSteps)
})
