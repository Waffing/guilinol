// IDOK-753: a bus and a street vehicle that each wait for the other must not stand nose to nose for ever.
// The bus is stepped the way bus/schedule.ts steps it: the real probe ahead (brake) plus the real step guard.
import test from 'node:test'
import assert from 'node:assert/strict'
import {Traffic} from '../web/src/traffic/sim.ts'
import {clearRegisteredBusSolids,useTrafficSolids} from '../web/src/traffic/contact.ts'
import {BusRoutePolyline,createPolylineSample} from '../web/src/bus/polyline.ts'
import {clampBusStepAgainstTraffic,clearBusSolids,probeAheadTrafficDistance,syncBusSolid} from '../web/src/bus/collision.ts'
import {BUS_FOLLOW_SAFE_GAP_M,BUS_FOLLOW_STOP_GAP_M} from '../web/src/bus/schedule.ts'
import {BUS_HALF_LENGTH_M,BUS_HALF_WIDTH_M} from '../web/src/bus/types.ts'

const DT=.05
// Bus route: east along z=0, then a right-angle turn (radius 8 m) north along x=30 — the bend in the report.
const POINTS=[-80,0,0]
for(let a=0;a<=90;a+=10){const t=a*Math.PI/180;POINTS.push(22+8*Math.sin(t),0,8-8*Math.cos(t))}
POINTS.push(30,0,200,30,0,400)

function overlap(a,b){
  let min=Infinity
  for(const yaw of [a.yaw,b.yaw])for(const [px,pz] of [[Math.cos(yaw),-Math.sin(yaw)],[Math.sin(yaw),Math.cos(yaw)]]){
    const r=o=>o.halfWidth*Math.abs(Math.cos(o.yaw)*px-Math.sin(o.yaw)*pz)+o.halfLength*Math.abs(Math.sin(o.yaw)*px+Math.cos(o.yaw)*pz)
    min=Math.min(min,r(a)+r(b)-Math.abs((a.x-b.x)*px+(a.z-b.z)*pz))
  }
  return min
}
function stepBus(bus){
  let target=8,waiting=false
  const obs=probeAheadTrafficDistance(bus.id,bus.pose,bus)
  if(obs<BUS_FOLLOW_SAFE_GAP_M+18){
    const net=obs-BUS_FOLLOW_STOP_GAP_M,cap=net<=.05?0:Math.sqrt(2*2.2*net)
    if(cap<target){target=cap;waiting=true}
  }
  bus.speed=bus.speed<target?Math.min(target,bus.speed+1.2*DT):Math.max(target,bus.speed-3.4*DT)
  const moved=clampBusStepAgainstTraffic(bus,bus.polyline,bus.speed*DT)
  bus.s+=moved
  bus.trafficStuckSec=(waiting||(target>.3&&moved<.005))&&moved<.02?bus.trafficStuckSec+DT:0
  bus.polyline.sample(bus.s,bus.pose);syncBusSolid(bus,0)
}
const vehicle=(track,dist,kind)=>({track,dist,x:track.start.x,y:0,z:track.start.z+track.dz*dist,speed:3,kind,down:0,dodge:0,yaw:track.yaw,scale:1,leaving:false,
  halfWidth:kind==='car'?.77:.35,halfLength:kind==='car'?1.8:.85,height:1.5})

/** A vehicle heads south down the street the bus turns into; `queue` puts a car behind it, `narrow` a tight street. */
function scene({variant,lx,kind,sz,bs},seconds=30){
  clearBusSolids();clearRegisteredBusSolids()
  const halfStreet=variant==='narrow'?3.2:4.5
  const sim=new Traffic({nodes:[{id:0,x:lx,y:0,z:200},{id:1,x:lx,y:0,z:-100}],
    lanes:[{id:0,from:0,to:1,kind:'motor',cls:'secondary',offset:0,width:3,speedKmh:30,street:'ns'}],signals:[],walks:[]},
  ()=>.5,0,undefined,(x,z)=>(Math.abs(z)<=4||Math.abs(x-29)<=halfStreet)?[0]:[1])
  useTrafficSolids(sim.nearSolids)
  const track=[...sim.allTracks()][0]
  const actor=vehicle(track,200-sz,kind)
  sim.actors.push(actor)
  if(variant==='queue')sim.actors.push(vehicle(track,200-sz-7,'car'))
  const bus={id:'bus-test',routeId:'2',polyline:new BusRoutePolyline({id:'2',points:POINTS,stops:[],signals:[]}),s:bs,speed:6,motion:'cruising',atStopIndex:-1,pose:createPolylineSample(),trafficStuckSec:0}
  bus.polyline.sample(bus.s,bus.pose);syncBusSolid(bus,0)
  let worst=0,longestStand=0
  for(let tick=0;tick<seconds/DT;tick++){
    stepBus(bus)
    sim.step(DT,{x:bus.pose.x,y:1,z:bus.pose.z},undefined,()=>true)
    longestStand=Math.max(longestStand,bus.trafficStuckSec)
    if(actor.scale>.5&&sim.actors.includes(actor))worst=Math.max(worst,overlap(actor,{x:bus.pose.x,z:bus.pose.z,yaw:bus.pose.yaw,halfWidth:BUS_HALF_WIDTH_M,halfLength:BUS_HALF_LENGTH_M}))
  }
  return {travelled:bus.s-bs,worst,faded:actor.leaving,longestStand}
}
test.after(()=>{useTrafficSolids(undefined);clearBusSolids()})

test('a bus turning into a street never stands for ever behind a vehicle that waits for it',()=>{
  const stuck=[],faded=[]
  let worst=0,longest=0
  for(const variant of ['queue','narrow'])for(const lx of [27,31.5])for(const kind of ['scooter','car'])for(const sz of [18,24])for(const bs of [68,76]){
    const r=scene({variant,lx,kind,sz,bs})
    const name=`${variant} ${kind} x=${lx} z=${sz} bus s=${bs}`
    if(r.travelled<60)stuck.push(`${name}: bus moved ${r.travelled.toFixed(1)} m`)
    if(r.faded)faded.push(name)
    worst=Math.max(worst,r.worst);longest=Math.max(longest,r.longestStand)
  }
  assert.deepEqual(stuck,[])
  assert.ok(longest<=12,`bus stood ${longest.toFixed(1)} s`)
  assert.ok(worst<=.05,`vehicle overlapped the bus by ${worst.toFixed(2)} m`)
  // Fading out is the last resort for a vehicle with no room at all, never the usual way out.
  assert.ok(faded.length<=4,`faded instead of moving: ${faded.join('; ')}`)
})

test('the reported case: a scooter in front of the turning bus moves out of its way instead of fading',()=>{
  const r=scene({variant:'queue',lx:27,kind:'scooter',sz:24,bs:76})
  assert.ok(r.travelled>=60,`bus moved ${r.travelled.toFixed(1)} m`)
  assert.ok(!r.faded,'scooter faded out')
  assert.ok(r.longestStand<=10,`bus stood ${r.longestStand.toFixed(1)} s`)
})
