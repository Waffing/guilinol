// IDOK-649: a car throws the two-wheelers it runs into; traffic goes around a vehicle standing in the lane.
import test from 'node:test'
import assert from 'node:assert/strict'
import {existsSync,readFileSync} from 'node:fs'
import {gunzipSync} from 'node:zlib'
import {Traffic} from '../web/src/traffic/sim.ts'
import {knockRiders,resolveContact,useKnockableRiders} from '../web/src/traffic/contact.ts'
import {stepKnock,BIKE_LYING,RIDER_LYING} from '../web/src/traffic/knock.ts'

const nodes=[[0,0],[200,0]].map(([x,z],id)=>({id,x,y:0,z}))
const lane={id:0,from:0,to:1,kind:'motor',cls:'primary',offset:0,width:3,speedKmh:36,street:'s'}
const npc=(track,dist,kind='car',speed=8)=>{
  const car=kind==='car'
  return {track,dist,x:track.start.x+track.dx*dist-track.dz*track.offset,y:0,z:track.start.z+track.dz*dist+track.dx*track.offset,speed,kind,down:0,dodge:0,yaw:track.yaw,scale:1,leaving:false,halfWidth:car?.77:.35,halfLength:car?1.8:.85,height:1.5}
}
const parked=(x,z=0,yaw=Math.PI/2)=>({x,y:0,z,yaw,halfWidth:.731,halfLength:1.802})
const overlap=(actor,block)=>resolveContact({x:actor.x,y:0,z:actor.z},0,actor.yaw,actor.halfWidth,actor.halfLength,(_x,_z,visit)=>visit({...block,height:1.5}))
function run(sim,actor,block,seconds,each){
  const camera={x:100,y:1,z:0}
  let touched=false,widest=0
  for(let tick=0;tick<seconds*20;tick++){
    sim.step(.05,camera,block,()=>true);each?.(tick)
    touched||=overlap(actor,block);widest=Math.max(widest,Math.abs(actor.z))
  }
  return {touched,widest}
}

for(const kind of ['car','scooter'])test(`a ${kind} goes around the player's standing car on a wide carriageway and returns to its lane`,()=>{
  const sim=new Traffic({nodes,lanes:[lane],signals:[],walks:[]},()=>.5,0,undefined,(_x,z)=>Math.abs(z)<=3.6?[0]:[1])
  const actor=npc([...sim.allTracks()][0],20,kind),block=parked(90)
  sim.actors.push(actor)
  const {touched,widest}=run(sim,actor,block,22)
  assert.ok(actor.x>block.x+20,`still behind at ${actor.x.toFixed(1)}`)
  assert.ok(!touched,'drove through the car')
  assert.ok(widest+actor.halfWidth<=3.7,'left the carriageway')
  assert.ok(Math.abs(actor.z)<.3,'did not return to its lane')
})

test('also when it was already waiting right behind, and around a car standing across',()=>{
  for(const yaw of [Math.PI/2,Math.PI/2+.5]){
    const sim=new Traffic({nodes,lanes:[lane],signals:[],walks:[]},()=>.5,0,undefined,(_x,z)=>Math.abs(z)<=4?[0]:[1])
    const actor=npc([...sim.allTracks()][0],84,'car',0),block=parked(90,0,yaw)
    sim.actors.push(actor)
    const {touched}=run(sim,actor,block,30)
    assert.ok(actor.x>block.x+8,`yaw ${yaw}: still behind at ${actor.x.toFixed(1)}`);assert.ok(!touched)
  }
})

test('no way past: waits, never touches, never leaves the road',()=>{
  const sim=new Traffic({nodes,lanes:[lane],signals:[],walks:[]},()=>.5,0,undefined,(_x,z)=>Math.abs(z)<=1.9?[0]:[4])
  const actor=npc([...sim.allTracks()][0],20),block=parked(90)
  sim.actors.push(actor)
  const {touched,widest}=run(sim,actor,block,30)
  assert.ok(actor.x<block.x-3&&!touched&&widest<.05&&!actor.leaving)
  for(let tick=0;tick<400;tick++)sim.step(.05,{x:100,y:1,z:0},undefined,()=>true)
  assert.ok(actor.x>110,'drives on once the car is gone')
})

test('waits for an oncoming car before using its side',()=>{
  const back={...lane,id:1,from:1,to:0,offset:1.5},there={...lane,offset:1.5}
  const sim=new Traffic({nodes,lanes:[there,back],signals:[],walks:[]},()=>.5,0,undefined,(_x,z)=>Math.abs(z)<=3.1?[0]:[1])
  const tracks=[...sim.allTracks()],ahead=tracks.find(track=>track.dx>0),against=tracks.find(track=>track.dx<0)
  const actor=npc(ahead,60,'car',6),oncoming=npc(against,75,'car',6),block=parked(90,1.5)
  sim.actors.push(actor,oncoming)
  let hit=false
  const {touched}=run(sim,actor,block,30,()=>{hit||=sim.actors.includes(oncoming)&&overlap(actor,oncoming)})
  assert.ok(!touched&&!hit,'ran into something');assert.ok(actor.x>block.x+8,`still behind at ${actor.x.toFixed(1)}`)
})

test('a player who is only waiting at a red light is not overtaken',()=>{
  const sim=new Traffic({nodes,lanes:[lane],signals:[{node:1,group:0,offset:0,phases:[{lanes:[99],green:500,yellow:3}]}],walks:[]},()=>.5,0,undefined,(_x,z)=>Math.abs(z)<=3.6?[0]:[1])
  const actor=npc([...sim.allTracks()][0],150),block=parked(195)
  sim.actors.push(actor)
  const {widest}=run(sim,actor,block,15)
  assert.ok(actor.x<block.x-3&&widest<.05)
})

test('a moving car throws a rider, who lands, gets up and rides on',()=>{
  const sim=new Traffic({nodes,lanes:[lane],signals:[],walks:[]},()=>.5,0,undefined,(_x,z)=>Math.abs(z)<=3.6?[0]:[1])
  const rider=npc([...sim.allTracks()][0],60,'scooter',4);sim.actors.push(rider)
  const camera={x:100,y:1,z:0}
  sim.step(.05,camera,undefined,()=>true)
  useKnockableRiders(sim.nearSolids)
  const reach=()=>14,hit=(vx,at=rider.x-2)=>knockRiders({x:at,y:0,z:0},0,Math.PI/2,.73,1.8,vx,0,reach)
  assert.equal(hit(2),0,'a crawling car only blocks')
  assert.equal(hit(20,rider.x-6),0,'not touching')
  assert.equal(hit(-20,rider.x-2),0,'moving away')
  assert.ok(hit(16)>10&&rider.knock)
  assert.equal(hit(16),0,'not thrown twice')
  let seen=0;sim.nearSolids(rider.x,0,()=>seen++);assert.equal(seen,0,'no longer blocks the car')
  let peak=0,over=false,t=0,rested=false
  const start=rider.knock.rider.x
  for(;t<15&&!over;t+=1/60){
    over=stepKnock(rider.knock,1/60,()=>0,()=>sim.rejoin(rider))
    peak=Math.max(peak,rider.knock.rider.y)
    if(rider.knock.phase==='down'){rested=true;assert.ok(rider.knock.rider.y<RIDER_LYING+.02&&rider.knock.bike.y<BIKE_LYING+.02)}
    if(rider.knock.phase!=='up'){rider.x=rider.knock.bike.x;rider.z=rider.knock.bike.z}
    assert.ok(Number.isFinite(rider.knock.bike.x+rider.knock.rider.y+rider.knock.bike.roll))
  }
  assert.ok(over&&rested&&t<8,`took ${t}`);assert.ok(peak>1.6,`peak ${peak}`);assert.ok(rider.knock.rider.x-start>4)
  rider.knock=undefined;rider.holdUntil=0
  const from=rider.x
  for(let tick=0;tick<100;tick++)sim.step(.05,camera,undefined,()=>true)
  assert.ok(rider.x>from+8&&Math.abs(rider.z)<.3,`rides on in its lane: ${from} -> ${rider.x}, ${rider.z}, ${rider.speed}`)
  useKnockableRiders(undefined)
})

test('a wall stops the flight',()=>{
  const sim=new Traffic({nodes,lanes:[lane],signals:[],walks:[]},()=>.5,0)
  const rider=npc([...sim.allTracks()][0],60,'scooter',0)
  useKnockableRiders((_x,_z,visit)=>visit(rider))
  assert.ok(knockRiders({x:rider.x-2,y:0,z:0},0,Math.PI/2,.73,1.8,20,0,()=>3)>0)
  for(let t=0;t<3;t+=1/60){stepKnock(rider.knock,1/60,()=>0,()=>sim.rejoin(rider));assert.ok(rider.knock.rider.x<=62.01&&rider.knock.bike.x<=62.01)}
  useKnockableRiders(undefined)
})

const cell='public/world/roads/-2_-2.json.gz'
test('the reported spot on 中山北路: traffic passes the standing car',{skip:!existsSync(cell)},()=>{
  const graph=JSON.parse(gunzipSync(readFileSync(cell)))
  // The drawn carriageway there is about 7 m wide around the single lane of the graph.
  const near=(x,z)=>{for(const track of sim?.allTracks()??[])if(!track.walk&&track.kind==='motor'){
    const ax=x-track.start.x,az=z-track.start.z,along=ax*track.dx+az*track.dz
    if(along>-2&&along<track.length+2&&Math.abs(az*track.dx-ax*track.dz-track.offset)<3.5)return [0]}
    return [1]}
  let sim
  sim=new Traffic(graph,()=>.5,0,undefined,near)
  const track=[...sim.allTracks()].find(item=>item.id===11637&&!item.walk),behind=[...sim.allTracks()].find(item=>item.to===track.from&&!item.walk&&item.street===track.street)
  const block={x:track.start.x+track.dx*9,y:track.start.y,z:track.start.z+track.dz*9,yaw:track.yaw,halfWidth:.731,halfLength:1.802}
  for(const kind of ['car','scooter']){
    const actor=npc(behind,1,kind,6);actor.y=behind.start.y;sim.actors.length=0;sim.actors.push(actor)
    let touched=false
    for(let tick=0;tick<500&&!actor.leaving;tick++){sim.step(.05,{x:block.x,y:block.y,z:block.z},block,()=>true);touched||=overlap(actor,{...block,y:actor.y})&&Math.hypot(actor.x-block.x,actor.z-block.z)<6}
    const past=(actor.x-block.x)*track.dx+(actor.z-block.z)*track.dz
    assert.ok(past>5,`${kind} still behind (${past.toFixed(1)} m)`);assert.ok(!touched,`${kind} touched`)
  }
})
