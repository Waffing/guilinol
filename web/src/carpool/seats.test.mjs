// node --import tsx --test web/src/carpool/seats.test.mjs
import assert from 'node:assert/strict'
import test from 'node:test'
import {createTrack,seatPoint} from './seats.ts'

/** 车以 12 m/s 沿 -z 开 4 s 再停；到达时间按 arrive 变换，60 fps 采样。 */
function run(arrive){
  const track=createTrack(),packets=[]
  for(let i=0;i<160;i++){const t=i*50;packets.push({at:arrive(t,i),z:-12*Math.min(t,4000)/1000})}
  packets.sort((a,b)=>a.at-b.at)
  const out={x:0,y:0,z:0,yaw:0};let next=0,prev=0,back=0,jump=0,lag=0
  for(let now=0;now<8000;now+=16.67){
    while(next<packets.length&&packets[next].at<=now)track.push(packets[next].at,{x:0,y:0,z:packets[next++].z,yaw:0})
    if(!track.sample(now,out))continue
    if(now>700){back=Math.max(back,out.z-prev);jump=Math.max(jump,prev-out.z)}
    if(now>1500&&now<4000)lag=Math.max(lag,Math.abs(out.z+12*now/1000))
    prev=out.z
  }
  return {back,jump,lag,end:out.z}
}
let seed=7;const random=()=>(seed=seed*16807%2147483647)/2147483647
test('匀速到达：平滑、不倒退',()=>{const r=run(t=>t);assert.ok(r.back<.05,JSON.stringify(r));assert.ok(r.jump<.35);assert.ok(r.lag<3);assert.ok(Math.abs(r.end+48)<.01)})
test('60 ms 抖动：不倒退半米、最后停准',()=>{let last=0;const r=run(t=>last=Math.max(last,t+80+random()*60));assert.ok(r.back<.3,JSON.stringify(r));assert.ok(r.jump<.8,JSON.stringify(r));assert.ok(Math.abs(r.end+48)<.01)})
test('600 ms 卡顿后成串到达：不会飞出去',()=>{const r=run(t=>t>2000&&t<2600?2600:t);assert.ok(r.back<1.5,JSON.stringify(r));assert.ok(r.jump<4,JSON.stringify(r));assert.ok(Math.abs(r.end+48)<.01)})
test('座位：后座在车尾一侧，副驾在右',()=>{
  const v={x:0,y:0,z:0,yaw:0,pitch:0,lean:0,speed:0}
  assert.ok(seatPoint('bike',1,v,{}).z>seatPoint('bike',0,v,{}).z);assert.ok(seatPoint('car',1,v,{}).x>0);assert.ok(seatPoint('car',0,v,{}).x<0)
})
