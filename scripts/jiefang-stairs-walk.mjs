// Walks both east bank stairs of Jiefang Bridge up to the deck and back down (IDOK-625).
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
  for(const way of [1382522758,1382522760]){
    // The south flight stops short of the cycle lane; the last OSM nodes lie beyond its foot.
    const up=osm[way].map(world).reverse(),route=[...up,...up.slice(0,-1).reverse()],entry=route[0]
    await page.goto(`${server.resolvedUrls.local[0]}?verify&radius=320&flow=0`)
    await page.waitForFunction(()=>window.viewer?.stats.firstMs>0,null,{timeout:120000})
    await page.evaluate(([x,z])=>viewer.camera.position.set(x,175,z),entry)
    await page.waitForFunction(([x,z])=>viewer.manifest.chunks.filter(tile=>Math.hypot(tile.x+128-x,tile.z+128-z)<260).every(tile=>viewer.stream.loaded.has(tile)),entry,{timeout:180000})
    if(!await page.evaluate(([x,z])=>viewer.walkTo(x,z,0,'stairs'),entry))throw Error('Cannot enter walk mode')
    const result=await page.evaluate(async({route,top})=>{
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
        for(const [leg,[x,z]] of route.slice(1).entries()){
          for(let tick=0;tick<600;tick++){
            const dx=x-probe.x,dz=z-probe.z,distance=Math.hypot(dx,dz)
            if(distance<.45)break
            walk.drive(dx/distance,dz/distance,false);walk.tick(.1);probe=walk.probe()
          }
          feet.push(+probe.foot.toFixed(2))
          if(Math.hypot(x-probe.x,z-probe.z)>=.45)return {ok:false,leg,x:probe.x,z:probe.z,feet,contacts:probe.contactSources}
        }
        const peak=Math.max(...feet),start=feet[feet.length-1]
        return {ok:probe.resets===resets&&peak>top&&peak-start>4,resets:probe.resets-resets,feet}
      }finally{walk.drive(0,0,false);viewer.resume()}
    },{route,top:152.4})
    console.log(way,JSON.stringify(result));if(!result.ok)process.exitCode=1
  }
}finally{await browser?.close();await server.close()}
