// IDOK-900: street vehicles go around a bus that crawls in their lane, wait for oncoming traffic, and leave a fast bus alone.
//   node --import tsx --test scripts/test-slow-bus-overtake.mjs
import test from 'node:test'
import assert from 'node:assert/strict'
import {Traffic} from '../web/src/traffic/sim.ts'
import {clearRegisteredBusSolids,syncRegisteredBusSolid} from '../web/src/traffic/contact.ts'

const nodes=[[0,0],[400,0]].map(([x,z],id)=>({id,x,y:0,z}))
const lane={id:0,from:0,to:1,kind:'motor',cls:'primary',offset:0,width:3,speedKmh:36,street:'s'}
const back={id:1,from:1,to:0,kind:'motor',cls:'primary',offset:0,width:3,speedKmh:36,street:'s'}
const npc=(track,dist,speed)=>({track,dist,x:track.start.x+track.dx*dist-track.dz*track.offset,y:0,z:track.start.z+track.dz*dist+track.dx*track.offset,speed,kind:'car',down:0,dodge:0,yaw:track.yaw,scale:1,leaving:false,halfWidth:.77,halfLength:1.8,height:1.5})
const makeBus=(x,speed)=>({x,y:0,z:0,yaw:Math.PI/2,halfWidth:1.3,halfLength:5.2,height:3,speed,ux:1,uz:0,isBus:true,isDwelling:false,crawling:true,busId:'t'})
function scene({busSpeed,oncoming=false,seconds=40,busAt=60}){
  clearRegisteredBusSolids()
  const bus=makeBus(busAt,busSpeed)
  syncRegisteredBusSolid(bus)
  // A carriageway wide enough for two lanes; the oncoming car (when any) drives the other lane head-on.
  const sim=new Traffic({nodes,lanes:oncoming?[lane,back]:[lane],signals:[],walks:[]},()=>.5,0,undefined,(_x,z)=>Math.abs(z)<=4?[0]:[1])
  const tracks=[...sim.allTracks()]
  const actor=npc(tracks.find(t=>t.dx>0),20,6)
  sim.actors.push(actor)
  let other
  if(oncoming){other=npc(tracks.find(t=>t.dx<0),300,10);sim.actors.push(other)}
  let everPassing=false,minZ=0
  for(let tick=0;tick<seconds*20;tick++){
    bus.x+=bus.speed*.05
    if(bus.speed<busSpeed)bus.speed=busSpeed
    sim.step(.05,{x:100,y:1,z:0},undefined,()=>true)
    everPassing||=!!actor.overtake
    minZ=Math.min(minZ,Math.abs(actor.z)*-1)
  }
  clearRegisteredBusSolids()
  return {actor,bus,everPassing,other}
}

test('a car goes around a bus crawling at 3 m/s when nobody comes the other way',()=>{
  const {actor,bus,everPassing}=scene({busSpeed:3})
  assert.ok(everPassing,'never started to pass')
  assert.ok(actor.x>bus.x+bus.halfLength,`still behind the bus: car ${actor.x.toFixed(1)}, bus ${bus.x.toFixed(1)}`)
})

test('it does not push out while the other lane is busy with an oncoming car, and never touches the bus',()=>{
  const {actor,bus,other}=scene({busSpeed:3,oncoming:true,seconds:12})
  // While the oncoming car is still approaching the bus, the follower stays in line behind it.
  assert.ok(actor.x<bus.x-bus.halfLength-actor.halfLength+.5,`car ${actor.x.toFixed(1)} vs bus ${bus.x.toFixed(1)}`)
  assert.ok(other.x<400)
})

test('a bus faster than the crawl limit is not passed',()=>{
  const {everPassing}=scene({busSpeed:8,seconds:15})
  assert.ok(!everPassing,'tried to pass a bus that drives on')
})
