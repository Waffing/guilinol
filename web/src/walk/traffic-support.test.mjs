// IDOK-883: the support under a traffic wheel (`trafficSupportAt`) against the player's car support (`carSupportAt`).
import test from 'node:test'
import assert from 'node:assert/strict'
import {playerSupport} from './support.ts'

// A column of surfaces by kind; a ray from `origin` down `reach` hits the highest one in range.
let rays = 0
const column = layers => playerSupport({
  surface: (x, z, kind, origin = 4000, reach = 6000) => {
    rays++
    const ys = (layers[kind] ?? []).filter(y => y <= origin && y >= origin - reach)
    return ys.length ? {y: Math.max(...ys), slope: 0, thin: false} : null
  },
})

test('a lane on the ground over a tunnel stays on the ground, not on the tunnel floor below', () => {
  const s = column({road: [155.6], ground: [161]})
  assert.equal(s.carSupportAt(0, 0, 161).y, 155.6)
  assert.equal(s.trafficSupportAt(0, 0, 161).y, 161)
})

test('a deck just above the ray is not taken: from a resampled height the deck may not be the lane’s (IDOK-901 lane 36809)', () => {
  const s = column({deck: [162.76], ground: [160.3]})
  assert.equal(s.trafficSupportAt(0, 0, 162.2).y, 160.3)
})

test('a road within the ray wins over a road just above it and the ground', () => {
  const s = column({road: [162.8, 164.5], ground: [162.6]})
  assert.equal(s.trafficSupportAt(0, 0, 162.75).y, 162.8)
})

test('roads above and below within reach, none in the ray: the layer cannot be told, the highest is taken', () => {
  const s = column({road: [152, 147], ground: [149.5]})
  assert.equal(s.trafficSupportAt(0, 0, 150).y, 152)
})

test('under a viaduct far above, a road within reach below the ray is still found', () => {
  const s = column({road: [160, 147.8], ground: [149.9]})
  assert.equal(s.trafficSupportAt(0, 0, 150).y, 147.8)
})

test('nothing loaded (a far car on a phone): five rays, one fewer than carSupportAt', () => {
  const s = column({})
  rays = 0; assert.equal(s.carSupportAt(0, 0, 150), null); const car = rays
  rays = 0; assert.equal(s.trafficSupportAt(0, 0, 150), null)
  assert.equal(rays, 5); assert.equal(car, 6)
})

test('a road within the ray costs three rays, as for carSupportAt', () => {
  const s = column({road: [150.1]})
  rays = 0; assert.equal(s.trafficSupportAt(0, 0, 150).y, 150.1); assert.equal(rays, 3)
})

test('with nothing within the ray, the highest road is still found', () => {
  const s = column({road: [151.2], ground: [149]})
  assert.equal(s.trafficSupportAt(0, 0, 145).y, 151.2)
})

test('a lane baked under its own road (road above the ray, within reach) takes the road, not the ground under it', () => {
  const s = column({road: [151.2], ground: [149]})
  assert.equal(s.trafficSupportAt(0, 0, 149).y, 151.2)
})
