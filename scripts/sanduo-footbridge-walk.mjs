// Walks the Sanduo Road footbridge flight by flight, pressing against every handrail (IDOK-700).
import {readFile} from 'node:fs/promises'
import {preview} from 'vite'
import {chromium} from 'playwright'
import {browserOptions} from './qa-browser.mjs'
import {telemetryPreview} from './telemetry-preview.mjs'

const landings={west:[-960.4989,26.7921],east:[-926.154,37.4956]}
const flights={wn:['west',[-954.4392,6.944]],ws:['west',[-970.6151,59.8648]],en:['east',[-919.6716,16.4645]],es:['east',[-931.8513,56.0168]]}
const lerp=(a,b,t)=>[a[0]+(b[0]-a[0])*t,a[1]+(b[1]-a[1])*t]
// The walker starts on the deck, so the fall test needs no climb first.
const deck=[landings.west,landings.east].reduce((a,b)=>lerp(a,b,.5))
const spots=[]
for(const t of [.25,.5,.75])spots.push({name:`deck ${t}`,at:lerp(landings.west,landings.east,t)})
for(const [name,[from,end]] of Object.entries(flights))for(const t of [.3,.6])spots.push({name:`${name} ${t}`,at:lerp(landings[from],end,t),end,from})
for(const [name,at] of Object.entries(landings))spots.push({name:`landing ${name}`,at,landing:true})

const server=await preview({root:'web',configFile:'web/vite.config.ts',plugins:[telemetryPreview],preview:{host:'127.0.0.1',port:0}})
let browser
try{
  browser=await chromium.launch(browserOptions());const page=await browser.newPage({viewport:{width:480,height:270}})
  await page.goto(`${server.resolvedUrls.local[0]}?verify&radius=320&flow=0`)
  await page.waitForFunction(()=>window.viewer?.stats.firstMs>0,null,{timeout:120000})
  await page.evaluate(([x,z])=>viewer.camera.position.set(x,175,z),deck)
  await page.waitForFunction(([x,z])=>viewer.manifest.chunks.filter(tile=>Math.hypot(tile.x+128-x,tile.z+128-z)<260).every(tile=>viewer.stream.loaded.has(tile)),deck,{timeout:180000})
  if(!await page.evaluate(([x,z])=>viewer.walkTo(x,z,0,'stairs'),deck))throw Error('Cannot enter walk mode')
  const result=await page.evaluate(async({spots,landings,flights})=>{
    const {walk,stream}=viewer
    const deadline=performance.now()+60000
    while(![...stream.collisionLandmarks.keys()].some(entry=>entry.id==='zhongshan_road')){
      if(performance.now()>deadline)throw Error('Footbridge collision not loaded');await new Promise(requestAnimationFrame)
    }
    const all=[]
    for(const spot of spots){
      const reset=async()=>{
        walk.leave()
        if(!await walk.enter(...(spot.from?landings[spot.from]:spot.at),0,'stairs',false,AbortSignal.timeout(85000)))return null
        await viewer.freeze()
        let probe=walk.probe()
        // Landing first (entering may place the walker a step aside), then down the flight;
        // entering on the flight itself lands under it.
        for(const [x,z] of spot.from?[landings[spot.from],spot.at]:[spot.at])for(let tick=0;tick<300;tick++){
          const dx=x-probe.x,dz=z-probe.z,g=Math.hypot(dx,dz)
          if(g<.3)break
          walk.drive(dx/g,dz/g,false);walk.tick(.1);probe=walk.probe()
        }
        return Math.hypot(spot.at[0]-probe.x,spot.at[1]-probe.z)<.4?probe:null
      }
      // Press across the flight (or the deck, or the landing's outer side), for 2.5 s each way.
      const axis=[landings.east[0]-landings.west[0],landings.east[1]-landings.west[1]]
      const n=Math.hypot(...axis);axis[0]/=n;axis[1]/=n
      const along=spot.end?[spot.end[0]-spot.at[0],spot.end[1]-spot.at[1]]:axis
      const m=Math.hypot(...along)
      const across=spot.end?[-along[1]/m,along[0]/m]:[-axis[1],axis[0]]
      const dirs=spot.landing?[[spot.name.endsWith('west')?-axis[0]:axis[0],spot.name.endsWith('west')?-axis[1]:axis[1]]]:[across,[-across[0],-across[1]]]
      for(const dir of dirs){
        const before=await reset();if(!before){all.push({name:spot.name,entered:false});continue}
        const start=[before.x,before.z,before.foot]
        let probe=before
        for(let tick=0;tick<25;tick++){walk.drive(dir[0],dir[1],false);walk.tick(.1);probe=walk.probe()}
        all.push({name:spot.name,out:+((probe.x-start[0])*dir[0]+(probe.z-start[1])*dir[1]).toFixed(2),x:+probe.x.toFixed(2),z:+probe.z.toFixed(2),foot:+start[2].toFixed(2),drop:+(start[2]-probe.foot).toFixed(2)})
      }
    }
    // Climb each flight from the street to its landing, hugging one rail, then walk the deck.
    const climbs=[]
    for(const [name,[from,end]] of Object.entries(flights)){
      const at=[end[0]+(end[0]-landings[from][0])*.06,end[1]+(end[1]-landings[from][1])*.06]
      for(const hug of [-.9,0,.9]){
        const d=[landings[from][0]-end[0],landings[from][1]-end[1]],l=Math.hypot(...d),s=[-d[1]/l*hug,d[0]/l*hug]
        walk.leave()
        if(!await walk.enter(at[0]+s[0],at[1]+s[1],0,'stairs',false,AbortSignal.timeout(85000))){climbs.push({name,hug,ok:false,why:'enter'});continue}
        await viewer.freeze()
        let probe=walk.probe(),best=probe.foot,ok=false
        const [x,z]=[landings[from][0]+s[0],landings[from][1]+s[1]]
        for(let tick=0;tick<500;tick++){
          const dx=x-probe.x,dz=z-probe.z,g=Math.hypot(dx,dz)
          if(g<.5){ok=probe.foot>157.8;break}
          walk.drive(dx/g,dz/g,false);walk.tick(.1);probe=walk.probe();best=Math.max(best,probe.foot)
        }
        climbs.push({name,hug,ok,foot:+probe.foot.toFixed(2),x:+probe.x.toFixed(2),z:+probe.z.toFixed(2),contacts:ok?undefined:probe.contactSources})
      }
    }
    walk.drive(0,0,false);viewer.resume()
    return {all,climbs}
  },{spots,landings,flights})
  for(const row of result.all)console.log(JSON.stringify(row))
  for(const row of result.climbs)console.log(JSON.stringify(row))
  // Nobody may end up more than half a riser-flight below where they stood, or past a rail.
  const bad=[...result.all.filter(row=>row.entered===false||row.drop>.6||row.out>1.9),...result.climbs.filter(row=>!row.ok)]
  if(bad.length){console.log('FAIL',bad.length);process.exitCode=1}else console.log('PASS')
}finally{await browser?.close();await server.close()}
