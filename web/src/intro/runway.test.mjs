import test from 'node:test'
import assert from 'node:assert/strict'
import {runwayFromProps, landing, TOUCHDOWN, APPROACH_SPEED} from './runway.ts'
import {FALLBACK_RUNWAY} from './shots.ts'

// Edge lights of a 3180 m × 46 m runway at the recorded Liangjiang heading, two rows, one light every 60 m.
const rw0 = FALLBACK_RUNWAY
const lights = []
for (let along = -1590; along <= 1590; along += 60) for (const side of [-23, 23])
  lights.push([rw0.cx + rw0.ux * along - rw0.uz * side, 164.7, rw0.cz + rw0.uz * along + rw0.ux * side, 0, 1, 1, 1])
const terminal = {x: -25492.6, z: 7435}

test('fits the runway axis, size and landing direction from the edge lights', () => {
  const rw = runwayFromProps({edgeLight: lights}, terminal)
  assert.ok(rw)
  assert.ok(Math.abs(rw.ux - rw0.ux) < 1e-3 && Math.abs(rw.uz - rw0.uz) < 1e-3, 'lands toward the terminal')
  assert.ok(Math.abs(rw.halfLength - 1590) < 1 && Math.abs(rw.halfWidth - 23) < 0.5)
  assert.ok(Math.abs(rw.elevation - 164.7) < 1e-6)
  // The roll-out heads toward T2: the terminal lies ahead of the threshold.
  assert.ok((terminal.x - rw.thresholdX) * rw.ux + (terminal.z - rw.thresholdZ) * rw.uz > TOUCHDOWN)
  assert.equal(runwayFromProps({}, terminal), undefined)
})

test('landing: 3° approach, flare, touchdown on the aiming point, de-rotation, reversers, taxi speed', () => {
  const rw = runwayFromProps({edgeLight: lights}, terminal)
  const at = s => landing(rw, s)
  const approach = at(-30)
  assert.ok(Math.abs((approach.y - rw.elevation) / (TOUCHDOWN - approach.along) - Math.tan(3 * Math.PI / 180)) < 1e-3)
  assert.ok(at(-0.1).y > rw.elevation && at(0).y === rw.elevation && at(0).mains && !at(0).noseDown)
  assert.ok(Math.abs(at(0).along - TOUCHDOWN) < 1e-6)
  const sink = (at(-0.05).y - at(0).y) / 0.05
  assert.ok(sink > 0.3 && sink < 1.5, `gentle contact, sink ${sink.toFixed(2)} m/s`)
  const threshold = at(-TOUCHDOWN / APPROACH_SPEED)
  assert.ok(threshold.y - rw.elevation > 12 && threshold.y - rw.elevation < 20, 'crosses the threshold at about 15 m')
  assert.ok(at(3).noseDown && at(3).pitch === 0)
  assert.equal(at(-2).reverse, 0); assert.equal(at(8).reverse, 1); assert.equal(at(25).reverse, 0)
  assert.equal(at(-100).gear, 0); assert.equal(at(-40).gear, 1)
  assert.ok(at(25).speed < 12 && at(25).along < 2 * rw.halfLength, 'slows to taxi speed on the runway')
  for (let s = -5; s < 30; s += 0.5) assert.ok(at(s + 0.5).along > at(s).along, 'always moving forward')
})
