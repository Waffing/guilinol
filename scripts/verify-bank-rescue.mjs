// IDOK-778 陡岸脚下被困验收：CHROMIUM=/usr/bin/chromium node scripts/verify-bank-rescue.mjs（需先 vite build，public/world 就位）
import assert from 'node:assert/strict'
import {chromium} from 'playwright'
import {preview} from 'vite'
import {browserOptions} from './qa-browser.mjs'
const server=await preview({root:'web',configFile:'web/vite.config.ts',preview:{host:'127.0.0.1',port:0}})
const browser=await chromium.launch({...browserOptions(),args:[...browserOptions().args,'--disable-dev-shm-usage']})
try{
  const page=await browser.newPage({viewport:{width:640,height:360}})
  await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/?verify&mode=walk&flow=0`)
  await page.waitForFunction(()=>window.viewer?.walk?.active,null,{timeout:240000,polling:200})
  // Runs from (x,z) along (dx,dz) for `sec`, then reports rescues and where the player ended up.
  const run=(x,z,dx,dz,sec)=>page.evaluate(async([x,z,dx,dz,sec])=>{
    const v=window.viewer;v.resume();if(!await v.walkTo(x,z,0,'qa'))throw Error('walkTo failed')
    await v.freeze()
    const w=v.walk,from=w.spawns.length;let low=Infinity,rescue
    for(let i=0;i<sec*60&&!rescue;i++){w.drive(dx,dz,true);w.tick(1/60);low=Math.min(low,w.position.y);rescue=w.spawns.slice(from).find(s=>s.reason==='shore-rescue')}
    const end=w.position.toArray();w.drive(0,0,false);w.tick(1/60)
    // Walking back west, away from the river, must work after a rescue.
    let west=0
    if(rescue){for(let i=0;i<90;i++){w.drive(-1,0,true);w.tick(1/60)}west=end[0]-w.position.x;w.drive(0,0,false);w.tick(1/60)}
    return {low,rescue,end,west,unstuck:w.findUnstuck({x:-398.04,z:266.4})}
  },[x,z,dx,dz,sec])
  const fails=[]
  for(const [x,z,dx,dz] of [[-404,262,1,0],[-402,264,.7,.7],[-412,276,1,0],[-402,256,1,.3],[-408,268,1,.2]]){
    const r=await run(x,z,dx,dz,12)
    console.log('bank',x,z,JSON.stringify(r))
    if(!r.rescue||r.end[1]<148.5||r.west<3)fails.push([x,z])
  }
  // Pushing on walls in a dry street must never trigger the rescue.
  for(const [dx,dz] of [[1,0],[-1,0],[0,1],[0,-1]]){
    const r=await run(-588,-212,dx,dz,12)
    console.log('street',dx,dz,JSON.stringify({end:r.end,rescue:r.rescue}))
    if(r.rescue)fails.push(['street',dx,dz])
  }
  assert.deepEqual(fails,[])
}finally{await browser.close();await server.close()}
