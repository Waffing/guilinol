import test from 'node:test'
import assert from 'node:assert/strict'
import {onPath,taxiCanStop,taxiDistance,taxiFare,taxiRoads} from './roads.ts'

const road = (p,extra = {})=>({n:'',c:1,w:12,p,...extra})

test('fare: ¥6 covers 2 km, then ¥1/km, capped at ¥20',()=>{
  assert.deepEqual([0,1999,2000,2001,5400,90000].map(taxiFare),[6,6,6,7,10,20])
  assert.equal(taxiDistance(0,0,300,400),650)
})
test('only drivable, at-grade roads are offered',()=>{
  assert.deepEqual([road([]),road([],{c:3}),road([],{b:1}),road([],{tunnel:true})].map(taxiCanStop),[true,false,false,false])
  const r = taxiRoads([road([0,0,100,0],{c:3}),road([0,30,100,30],{b:1}),road([0,60,100,60],{n:'中山路'})])
  assert.deepEqual((({x,z,name})=>({x,z,name}))(r.nearest(50,5,100)),{x:50,z:60,name:'中山路'})
  assert.equal(r.nearest(50,5,20),null)
})
test('forbidden zones are skipped',()=>{
  const r = taxiRoads([road([0,0,100,0]),road([0,50,100,50])],(x,z)=>z>10)
  assert.equal(r.nearest(50,2,100).z,50)
})
test('car drives with the passenger on its right, and continues across a joint',()=>{
  const r = taxiRoads([road([0,0,100,0]),road([100,0,200,10]),road([100,0,100,90])])
  const hit = r.nearest(60,8,50), south = r.path(hit,60,8,40,100), north = r.path(hit,60,-8,40,30)
  assert.equal(south.stop,40); assert.ok(south.length>139.9)
  assert.ok(south.p.at(-2)>150&&Math.abs(south.p.at(-1))<11)
  const at = onPath(south,south.stop,3,{x:0,z:0}); assert.ok(Math.abs(at.x-60)<.01&&Math.abs(at.z-3)<.01)
  assert.ok(north.p[0]>north.p.at(-2)); assert.ok(onPath(north,north.stop,3,{x:0,z:0}).z<0)
})
test('dual carriageway keeps right whichever side the passenger is on',()=>{
  const r = taxiRoads([road([0,0,200,0],{n:'大道'}),road([0,15,200,15],{n:'大道'})])
  for(const z of [-9,9]) {
    const upper = r.path(r.nearest(100,0,5),100,z,30,30), lower = r.path(r.nearest(100,15,5),100,z,30,30)
    assert.ok(upper.p[0]>upper.p.at(-2)); assert.ok(lower.p[0]<lower.p.at(-2))
  }
})
test('a stub shorter than the approach still gives a usable path',()=>{
  const r = taxiRoads([road([0,0,12,0])]), p = r.path(r.nearest(6,1,9),6,1,95,70)
  assert.equal(p.stop,6); assert.equal(p.length,12)
})
