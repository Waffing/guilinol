// Walks all four bank stairs of Jiefang Bridge up to the deck and back down (IDOK-625),
// pressing against the handrails on the way up (IDOK-651).
import {readFile} from 'node:fs/promises'
import {preview} from 'vite'
import {chromium} from 'playwright'
import {browserOptions} from './qa-browser.mjs'
import {telemetryPreview} from './telemetry-preview.mjs'

const osm=JSON.parse(await readFile('pipeline/landmarks/jiefang_osm.json','utf8'))
const manifest=JSON.parse(await readFile('public/world/manifest.json','utf8'))
const {position,rotation}=manifest.landmarks.find(entry=>entry.id==='jiefang_bridge')
const angle=rotation*Math.PI/180
const world=([x,z])=>[position[0]+x*Math.cos(angle)+z*Math.sin(angle),position[2]-x*Math.sin(angle)+z*Math.cos(angle)]
const server=await preview({root:'web',configFile:'web/vite.config.ts',plugins:[telemetryPreview],preview:{host:'127.0.0.1',port:0}})
let browser
try{
  browser=await chromium.launch(browserOptions());const page=await browser.newPage({viewport:{width:480,height:270}})
  const ways=process.argv.length>2?process.argv.slice(2):[1382486206,1382486208,1382522758,1382522760]
  for(const way of ways){
    // The south flight stops short of the cycle lane; the last OSM nodes lie beyond its foot.
    const up=osm[way].map(world).reverse(),route=[...up,...up.slice(0,-1).reverse()],entry=route[0]
    // Middle of every leg, outside the parapet, with the unit vector across the flight.
    const presses=osm[way].slice().reverse().slice(0,-1).map((a,i)=>{
      const b=osm[way].slice().reverse()[i+1],mid=[(a[0]+b[0])/2,(a[1]+b[1])/2],length=Math.hypot(b[0]-a[0],b[1]-a[1])
      const [x,z]=world(mid),[x1,z1]=world([mid[0]-(b[1]-a[1])/length,mid[1]+(b[0]-a[0])/length])
      return {leg:i,x,z,dx:x1-x,dz:z1-z,use:i>=2&&Math.abs(mid[1])>22.5}
    })
    await page.goto(`${server.resolvedUrls.local[0]}?verify&radius=320&flow=0`)
    await page.waitForFunction(()=>window.viewer?.stats.firstMs>0,null,{timeout:120000})
    await page.evaluate(([x,z])=>viewer.camera.position.set(x,175,z),entry)
    await page.waitForFunction(([x,z])=>viewer.manifest.chunks.filter(tile=>Math.hypot(tile.x+128-x,tile.z+128-z)<260).every(tile=>viewer.stream.loaded.has(tile)),entry,{timeout:180000})
    if(!await page.evaluate(([x,z])=>viewer.walkTo(x,z,0,'stairs'),entry))throw Error('Cannot enter walk mode')
    const result=await page.evaluate(async({route,presses,top})=>{
      const {walk,stream}=viewer
      walk.leave()
      if(!await walk.enter(...route[0],0,'stairs',false,AbortSignal.timeout(85000)))return {ok:false,reason:'cannot enter'}
      const deadline=performance.now()+60000
      while(![...stream.collisionLandmarks.keys()].some(entry=>entry.id==='jiefang_bridge')){
        if(performance.now()>deadline)throw Error('Bridge collision not loaded');await new Promise(requestAnimationFrame)
      }
      await viewer.freeze()
      try{
        const resets=walk.probe().resets,feet=[];let probe=walk.probe()
        const go=(x,z,limit=600)=>{
          for(let tick=0;tick<limit;tick++){
            const dx=x-probe.x,dz=z-probe.z,distance=Math.hypot(dx,dz)
            if(distance<.3)return true
            walk.drive(dx/distance,dz/distance,false);walk.tick(.1);probe=walk.probe()
          }
          return false
        }
        const falls=[]
        for(const [leg,[x,z]] of route.slice(1).entries()){
          const press=presses[leg]
          if(press?.use&&go(press.x,press.z))for(const sign of [-1,1]){
            const foot=probe.foot
            for(let tick=0;tick<25;tick++){walk.drive(press.dx*sign,press.dz*sign,false);walk.tick(.1);probe=walk.probe()}
            const out=((probe.x-press.x)*press.dx+(probe.z-press.z)*press.dz)*sign
            // The bank can rise above the lowest treads, so a walker may also step off level.
            if(out>1.5)falls.push({leg,sign,out:+out.toFixed(2),drop:+(foot-probe.foot).toFixed(2)})
            if(out>1.5){if(!await walk.enter(press.x,press.z,0,'stairs',false,AbortSignal.timeout(85000)))return {ok:false,reason:'cannot re-enter',falls};await viewer.freeze();probe=walk.probe()}
            go(press.x,press.z,60)
          }
          for(let tick=0;tick<600;tick++){
            const dx=x-probe.x,dz=z-probe.z,distance=Math.hypot(dx,dz)
            if(distance<.45)break
            walk.drive(dx/distance,dz/distance,false);walk.tick(.1);probe=walk.probe()
          }
          feet.push(+probe.foot.toFixed(2))
          if(Math.hypot(x-probe.x,z-probe.z)>=.45)return {ok:false,falls,leg,x:probe.x,z:probe.z,feet,contacts:probe.contactSources}
        }
        const peak=Math.max(...feet),start=feet[feet.length-1]
        return {ok:probe.resets===resets&&peak>top&&peak-start>4&&!falls.length,resets:probe.resets-resets,feet,falls}
      }finally{walk.drive(0,0,false);viewer.resume()}
    },{route,presses,top:[1382486206,1382486208].includes(+way)?151.5:152.4})
    console.log(way,JSON.stringify(result));if(!result.ok)process.exitCode=1
  }
}finally{await browser?.close();await server.close()}
