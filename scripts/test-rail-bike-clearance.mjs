// IDOK-843: sidewalk e-bike slots use the rendered street level against the baked rail heights.
import assert from 'node:assert/strict'
import test from 'node:test'
import {bikeSlotOpen} from '../web/src/rail-bike-clearance.ts'

const bridge=[[1,1800]]  // middle slot within reach of bridge track, rail head 18.00 m

test('a bike on the bridge deck is dropped',()=>{
  assert.equal(bikeSlotOpen(1,7,bridge,18.195),false)
})
test('a bike on the road under the bridge stays',()=>{
  assert.equal(bikeSlotOpen(1,7,bridge,10.195),true)
})
test('a bike beside off-bridge track on another level stays',()=>{
  assert.equal(bikeSlotOpen(0,7,[[0,1000]],18.195),true)
  assert.equal(bikeSlotOpen(0,7,[[0,1000]],10.195),false)
})
test('other slots and old packs are untouched',()=>{
  assert.equal(bikeSlotOpen(0,7,bridge,18.195),true)
  assert.equal(bikeSlotOpen(2,7,undefined,0),true)
  assert.equal(bikeSlotOpen(2,3,undefined,0),false)
})
