// Walks Ximen Bridge (IDOK-684): carriageway to both footways, railing presses.
import {preview} from 'vite'
import {chromium} from 'playwright'
import {browserOptions} from './qa-browser.mjs'
import {telemetryPreview} from './telemetry-preview.mjs'

const server=await preview({root:'web',configFile:'web/vite.config.ts',plugins:[telemetryPreview],preview:{host:'127.0.0.1',port:0}})
let browser
try{
  browser=await chromium.launch(browserOptions());const page=await browser.newPage({viewport:{width:480,height:270}})
  await page.goto(`${server.resolvedUrls.local[0]}?verify&radius=320&flow=0`)
  await page.waitForFunction(()=>window.viewer?.stats.firstMs>0,null,{timeout:120000})
  // Local metres: [along the deck eastwards, across to the south].
  const result=await page.evaluate(async()=>{
    const at=([a,c])=>[-1938.583+.92764*a+.37347*c,694.996-.37347*a+.92764*c]
    const back=(x,z)=>{const dx=x+1938.583,dz=z-694.996;return [.92764*dx-.37347*dz,.37347*dx+.92764*dz]}
    const start=at([0,0]);viewer.camera.position.set(start[0],175,start[1])
    const wait=async test=>{const end=performance.now()+180000;while(!test()){if(performance.now()>end)throw Error('timeout '+test);await new Promise(requestAnimationFrame)}}
    await wait(()=>viewer.manifest.chunks.filter(t=>Math.hypot(t.x+128-start[0],t.z+128-start[1])<260).every(t=>viewer.stream.loaded.has(t)))
    if(!await viewer.walkTo(...start,0,'bridge'))throw Error('Cannot enter walk mode')
    const {walk,stream}=viewer
    await wait(()=>[...stream.collisionLandmarks.keys()].some(({id})=>id==='ximen_bridge'))
    await viewer.freeze()
    const log=[],bad=[],resets=walk.probe().resets
    let probe=walk.probe()
    const go=(target,limit=700,label='')=>{
      const [x,z]=at(target)
      for(let tick=0;tick<limit;tick++){
        const dx=x-probe.x,dz=z-probe.z,d=Math.hypot(dx,dz)
        if(d<.4)break
        walk.drive(dx/d,dz/d,false);walk.tick(.1);probe=walk.probe()
      }
      const [a,c]=back(probe.x,probe.z),ok=Math.hypot(x-probe.x,z-probe.z)<.4
      log.push([label,+a.toFixed(1),+c.toFixed(1),+probe.foot.toFixed(2)]);if(!ok)bad.push(label);return ok
    }
    const press=(target,limit,label)=>{
      const [x,z]=at(target)
      for(let tick=0;tick<40;tick++){const dx=x-probe.x,dz=z-probe.z,d=Math.hypot(dx,dz)||1;walk.drive(dx/d,dz/d,false);walk.tick(.1);probe=walk.probe()}
      const [a,c]=back(probe.x,probe.z);log.push([label,+a.toFixed(1),+c.toFixed(1),+probe.foot.toFixed(2)])
      if(!limit(a,c))bad.push(label)
    }
    for(const side of [1,-1]){
      const name=side>0?'south':'north'
      go([0,0],900,'middle');go([0,side*7.5],700,`${name} footway`)
      press([0,side*20],(a,c)=>Math.abs(c)<9,`${name} rail`)
      for(const end of [1,-1]){
        go([end*38,side*7.5],900,`${name} footway ${end}`)
        press([end*38,side*20],(a,c)=>Math.abs(c)<9,`${name} rail ${end}`)
        go([end*38,side*7.5],700,`${name} back ${end}`)
        go([end*49,side*7.2],700,`${name} bridgehead ${end}`)
        go([end*38,side*7.5],700,`${name} return ${end}`)
      }
      go([0,side*7.5],900,`${name} back`)
    }
    go([0,0],700,'middle');go([60,0],1200,'east road');go([-60,0],1800,'west road')
    return {bad,resets:walk.probe().resets-resets,log}
  })
  for(const row of result.log)console.log(row.join('  '))
  console.log('bad',result.bad,'resets',result.resets)
  if(result.bad.length||result.resets)process.exitCode=1
}finally{await browser?.close();await server.close()}
