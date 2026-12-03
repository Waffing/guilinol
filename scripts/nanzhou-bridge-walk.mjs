// Walks Nanzhou Bridge (IDOK-795): both side decks from landing to bank, railing, barrier and pylon presses.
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
    const WIDTH=22.5
    const at=([a,c])=>[1891.4+.94202*a-.33555*c,-4376.5+.33555*a+.94202*c]
    const back=(x,z)=>{const dx=x-1891.4,dz=z+4376.5;return [.94202*dx+.33555*dz,-.33555*dx+.94202*dz]}
    const start=at([0,5]);viewer.camera.position.set(start[0],185,start[1])
    const wait=async test=>{const end=performance.now()+180000;while(!test()){if(performance.now()>end)throw Error('timeout '+test);await new Promise(requestAnimationFrame)}}
    await wait(()=>viewer.manifest.chunks.filter(t=>Math.hypot(t.x+128-start[0],t.z+128-start[1])<300).every(t=>viewer.stream.loaded.has(t)))
    if(!await viewer.walkTo(...start,0,'bridge'))throw Error('Cannot enter walk mode')
    const {walk,stream}=viewer
    await wait(()=>[...stream.collisionLandmarks.keys()].some(({id})=>id==='nanzhou_bridge'))
    await viewer.freeze()
    const log=[],bad=[],resets=walk.probe().resets
    let probe=walk.probe()
    const go=(target,limit=700,label='')=>{
      const [x,z]=at(target)
      let tick=0
      for(;tick<limit;tick++){
        const dx=x-probe.x,dz=z-probe.z,d=Math.hypot(dx,dz)
        if(d<.4)break
        walk.drive(dx/d,dz/d,false);walk.tick(.1);probe=walk.probe()
      }
      const [a,c]=back(probe.x,probe.z),ok=Math.hypot(x-probe.x,z-probe.z)<.4
      log.push([label,+a.toFixed(1),+c.toFixed(1),+probe.foot.toFixed(2),`${tick} ticks`]);if(!ok)bad.push(label);return ok
    }
    const press=(target,limit,label)=>{
      const [x,z]=at(target)
      for(let tick=0;tick<40;tick++){const dx=x-probe.x,dz=z-probe.z,d=Math.hypot(dx,dz)||1;walk.drive(dx/d,dz/d,false);walk.tick(.1);probe=walk.probe()}
      const [a,c]=back(probe.x,probe.z);log.push([label,+a.toFixed(1),+c.toFixed(1),+probe.foot.toFixed(2)])
      if(!limit(a,c))bad.push(label)
    }
    for(const side of [1,-1]){
      const name=side>0?'south':'north'
      go([-137,5],2500,'west road');go([-137,side*5],400,'round the median');go([-137,side*20.5],700,`${name} landing`);go([-120,side*20.5],700,`${name} footway west`)
      press([-120,side*30],(a,c)=>Math.abs(c)<WIDTH,`${name} rail west`);go([-120,side*20.5],700,`${name} back`)
      go([0,side*20.5],2500,`${name} footway middle`)
      press([0,side*30],(a,c)=>Math.abs(c)<WIDTH,`${name} rail middle`);go([0,side*17],700,`${name} cycle lane`)
      press([0,0],(a,c)=>Math.abs(c)>13,`${name} pylon`);go([14,side*17],700,`${name} past pylon`)
      press([14,0],(a,c)=>Math.abs(c)>11,`${name} barrier`);go([14,side*17],700,`${name} back`)
      go([50,side*20.5],1500,`${name} before the ramp`);go([86,side*20.5],1500,`${name} ramp top`);go([100,side*20.5],900,`${name} east bank`)
      go([100,side*5],900,`${name} east road`);go([0,side*5],2500,`${name} carriageway`)
      press([0,-side*5],(a,c)=>c*side>.25,`${name} median fence`);go([0,side*5],400,`${name} carriageway`)
    }
    return {bad,resets:walk.probe().resets-resets,log}
  })
  for(const row of result.log)console.log(row.join('  '))
  console.log('bad',result.bad,'resets',result.resets)
  if(result.bad.length||result.resets)process.exitCode=1
}finally{await browser?.close();await server.close()}
