import assert from 'node:assert/strict'
import {test} from 'node:test'
import {createSystemFrame, createSystemWindow, smoothSystems, systemFields} from './system-times.ts'

test('window p95 per system, rounded to 0.1 ms, then cleared', () => {
  const window = createSystemWindow(200), frame = createSystemFrame()
  for (let i = 1; i <= 100; i++) { frame.fill(0); frame[systemFields.indexOf('render')] = i / 7; frame[11] = i; window.push(frame) }
  const p95 = window.summary()
  assert.deepEqual(Object.keys(p95), [...systemFields])
  assert.equal(p95.render, 13.6)
  assert.equal(p95.main, 95)
  assert.equal(p95.input, 0)
  assert.equal(window.size, 0)
  assert.equal(window.summary(), null)
})

test('a full window drops extra frames instead of growing', () => {
  const window = createSystemWindow(3), frame = createSystemFrame()
  for (let i = 0; i < 10; i++) window.push(frame)
  assert.equal(window.size, 3)
})

test('smoothing moves a tenth of the way per frame', () => {
  const into = createSystemFrame(), frame = createSystemFrame().fill(10)
  smoothSystems(into, frame)
  assert.equal(into[0], 1)
})
