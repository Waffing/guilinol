// IDOK-780: a vehicle nobody drives (left in the lane by a player) never yields, so the bus has to steer round it.
// Real schedule, probe, planner and step guard; only the street and the parked vehicles are made up.
import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {SolidGrid,clearRegisteredBusSolids,useTrafficSolids} from '../web/src/traffic/contact.ts'
import {BusRoutePolyline} from '../web/src/bus/polyline.ts'
import {busObbDepth,clearBusSolids,probeAheadTrafficDistance,syncBusSolid} from '../web/src/bus/collision.ts'
import {BUS_REVERSE_MAX_M,createRouteFleet,stepRouteFleet} from '../web/src/bus/schedule.ts'

const DT=.05
const data=JSON.parse(readFileSync(new URL('../web/src/bus/routes-data.json',import.meta.url)))
const CAR={halfWidth:.9,halfLength:2.12,height:1.5}
// A long loop; the bus drives east along z=0, its right-hand kerb at z=2, the far kerb at z=-6 (or -2 on a narrow street).
const straight=()=>new BusRoutePolyline({id:'2',points:[0,0,0,400,0,0,400,0,400,0,0,400],totalLength:1600,cruiseSpeedMs:9,busCount:1,headwaySec:300,
  stops:[{index:0,s:900,bayOffset:0}],signals:[]})

function drive(poly,startS,cars,{surfaceAt,seconds=60,moving=[],speed=6}={}){
  clearBusSolids();clearRegisteredBusSolids()
  const grid=new SolidGrid()
  cars.forEach(car=>grid.add(car))
  useTrafficSolids((x,z,visit)=>{grid.near(x,z,visit);for(const car of moving)if(Math.hypot(car.x-x,car.z-z)<14)visit(car)})
  const [bus]=createRouteFleet(poly,0)
  Object.assign(bus,{s:startS,speed,nextStopIndex:poly.nextStopIndex(startS,.5)})
  poly.sample(startS,bus.pose);syncBusSolid(bus,bus.pose.y)
  let worst=0,travelled=0,back=0,jump=0,far=0,prev={...bus.pose}
  for(let tick=0;tick<seconds/DT;tick++){
    const s=bus.s
    for(const car of moving){car.x+=car.ux*car.speed*DT;car.z+=car.uz*car.speed*DT}
    stepRouteFleet([bus],DT,tick*DT,{aheadObstacleDistance:probeAheadTrafficDistance,surfaceAt})
    syncBusSolid(bus,bus.pose.y)
    travelled+=poly.signedDist(s,bus.s);back=Math.min(back,travelled)
    jump=Math.max(jump,Math.hypot(bus.pose.x-prev.x,bus.pose.z-prev.z));prev={...bus.pose}
    const line={};poly.sample(bus.s,line);far=Math.max(far,Math.hypot(line.x-bus.pose.x,line.z-bus.pose.z))
    for(const car of [...cars,...moving])worst=Math.max(worst,busObbDepth(bus.pose.x,bus.pose.z,bus.pose.yaw,car.x,car.z,car.yaw,car.halfWidth,car.halfLength))
  }
  return {bus,travelled,worst,back,jump,far}
}
const car=(x,z,yaw,y=0)=>({x,y,z,yaw,...CAR})
const street=far=>(_x,z)=>z<=2&&z>=far?[0]:[1]
test.after(()=>{useTrafficSolids(undefined);clearBusSolids()})

for(const [name,yaw] of [['along the lane',Math.PI/2],['slanted',Math.PI/4],['across the lane',0]])for(const gap of [3.2,6,14,40])
  test(`bus passes a car left ${name}, ${gap} m ahead`,()=>{
    const half=CAR.halfLength*Math.abs(Math.sin(yaw))+CAR.halfWidth*Math.abs(Math.cos(yaw))
    const r=drive(straight(),50,[car(50+5.25+gap+half,0,yaw)],{surfaceAt:street(-8),speed:gap<14?0:6})
    assert.ok(r.travelled>100,`moved ${r.travelled.toFixed(1)} m`)
    assert.ok(r.worst<=.03,`overlap ${r.worst.toFixed(2)} m`)
    assert.ok(r.jump<.75,`jumped ${r.jump.toFixed(2)} m in a tick`)
    assert.ok(r.back>=-BUS_REVERSE_MAX_M-.1&&r.far<=4.7)
    assert.equal(r.bus.detour,undefined,'back on the route line')
  })
test('two cars left one behind the other are passed in one go',()=>{
  const r=drive(straight(),50,[car(80,0,Math.PI/2),car(92,.3,Math.PI/2)],{surfaceAt:street(-6)})
  assert.ok(r.travelled>100&&r.worst<=.03,JSON.stringify([r.travelled,r.worst]))
})
test('a queue of street traffic beyond the car does not stop the bus from passing it',()=>{
  const queued={...car(106,0,Math.PI/2),speed:0,ux:1,uz:0,kind:'car',track:{}}
  const r=drive(straight(),50,[car(72,0,Math.PI/2)],{surfaceAt:street(-6),moving:[queued]})
  assert.ok(r.travelled>30&&r.worst<=.03,JSON.stringify([r.travelled,r.worst]))
})
test('no room beside the car: the bus waits and never takes the pavement',()=>{
  const r=drive(straight(),50,[car(80,0,Math.PI/2)],{surfaceAt:street(-2)})
  assert.ok(r.travelled<25&&r.far<.01&&r.worst===0)
})
test('the bus lets an oncoming car through before it swings out',()=>{
  const oncoming={...car(130,-3.2,-Math.PI/2),speed:8,ux:-1,uz:0,kind:'car',track:{}}
  const r=drive(straight(),50,[car(72,0,Math.PI/2)],{surfaceAt:street(-6),moving:[oncoming]})
  assert.ok(r.travelled>100&&r.worst<=.03,JSON.stringify([r.travelled,r.worst]))
})
test('the reported spot on route 2 at Jiefang Bridge and other places along both routes',()=>{
  const failed=[]
  let total=0
  for(const route of data.routes){
    const poly=new BusRoutePolyline(route)
    const spots=[...(route.id==='2'?[3480,3510,3600]:[]),...Array.from({length:+(process.env.SPOTS??24)},(_,i)=>(i+.5)*route.totalLength/+(process.env.SPOTS??24))]
    for(const s of spots){
      total++
      const at=poly.sample(s+30,{})
      const r=drive(poly,s,[car(at.x,at.z,at.yaw+.5,at.y)],{seconds:90})
      if(r.travelled<60||r.worst>.03||r.jump>1)failed.push(`${route.id}@${Math.round(s)}: ${r.travelled.toFixed(0)} m, overlap ${r.worst.toFixed(2)}, jump ${r.jump.toFixed(2)}`)
    }
  }
  // A car slanted across the apex of a tight junction bend can leave no path for a 10.5 m body; those stay a wait.
  assert.ok(failed.length<=Math.ceil(total*.03),failed.join('; '))
  assert.ok(!failed.some(line=>/^2@(3480|3510|3600):/.test(line)),failed.join('; '))
})
