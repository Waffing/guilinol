import test from 'node:test'
import assert from 'node:assert/strict'
import {createGameLoop} from '../game-loop.ts'
import {trafficCadence, trafficStep} from './cadence.ts'

test('ambient traffic shares the substep budget and presents at display rate', () => {
  for (const hz of [30, 120]) {
    const clock = trafficCadence()
    let steps = 0, frames = 0
    const loop = createGameLoop({traffic: {
      fixedUpdate() { if (clock.advance()) steps++ },
      update(_dt, alpha) { frames++; assert(clock.lag(alpha) < trafficStep) },
    }})
    for (let frame = 0; frame < hz; frame++) loop.frame(1 / hz)
    assert.equal(steps, 20); assert.equal(frames, hz)
    loop.frame(1); assert.equal(steps, 22)
    clock.advance(); clock.reset(); assert.equal(clock.lag(0), 0)
  }
})
