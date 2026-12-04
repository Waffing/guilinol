// IDOK-908: the lane's own drawn layer (scripts/lane-layer.ts).
import test from 'node:test'
import assert from 'node:assert/strict'
import {ownLayer} from './lane-layer.ts'

const station=(d,street,{deck=[],other=[],terrain=0}={})=>({d,x:d,z:0,street,deck,other,terrain})

test('a single street layer is the lane\'s, even far above its terrain-based profile', () => {
  const own=ownLayer([station(0,[148.1],{terrain:146.3}),station(2,[148.2],{terrain:146.3})],[146.3,146.3])
  assert.deepEqual(own.y,[148.1,148.2])
  assert.deepEqual(own.unsure,[])
})

test('stacked street layers are tracked from the unambiguous ends', () => {
  const own=ownLayer([station(0,[150]),station(2,[151.5,150.1]),station(4,[151.6,150.2]),station(6,[150.3])])
  assert.deepEqual(own.y,[150,150.1,150.2,150.3])
  assert.deepEqual(own.unsure,[])
})

test('ends reaching different layers leave the station unsure', () => {
  const own=ownLayer([station(0,[150]),station(2,[151.5,150.1]),station(4,[151.6])])
  assert.deepEqual(own.unsure,[1])
  assert.equal(own.y[1],undefined)
})

test('another paved surface within 1.8 m marks the station stacked', () => {
  const own=ownLayer([station(0,[153.3],{deck:[153.95]})])
  assert.deepEqual(own.stacked,[0])
})

test('a bridge lane follows its deck where one is drawn, the street at its approaches', () => {
  const own=ownLayer([station(0,[153.3]),station(2,[153.3],{deck:[154.1]}),station(4,[153.3],{deck:[154.4]})],undefined,true)
  assert.deepEqual(own.y,[153.3,154.1,154.4])
  assert.deepEqual(own.stacked,[1,2])
})

test('a baked grade on a deck keeps the street lane off the street drawn above it', () => {
  const own=ownLayer([station(0,[157.6],{deck:[156.3]})],[155.8])
  assert.equal(own.y[0],undefined)
  assert.deepEqual(own.unsure,[0])
})

test('ground drawn just above the street is the surface seen', () => {
  assert.deepEqual(ownLayer([station(0,[150],{terrain:150.4})]).y,[150.4])
  assert.deepEqual(ownLayer([station(0,[150],{terrain:152})]).y,[150])
})
