// Walks Xinyi Bridge (IDOK-683): carriageway to both footways, railing presses, and all four bank stairs.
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
  // Local metres: [along the deck northwards, across to the east].
  const result=await page.evaluate(async()=>{
    const at=([a,c])=>[-1879.63+.12627*a+.991996*c,276.89-.991996*a+.12627*c]
    const back=(x,z)=>{const dx=x+1879.63,dz=z-276.89;return [.12627*dx-.991996*dz,.991996*dx+.12627*dz]}
    const start=at([0,0]);viewer.camera.position.set(start[0],175,start[1])
    const wait=async test=>{const end=performance.now()+180000;while(!test()){if(performance.now()>end)throw Error('timeout '+test);await new Promise(requestAnimationFrame)}}
    await wait(()=>viewer.manifest.chunks.filter(t=>Math.hypot(t.x+128-start[0],t.z+128-start[1])<260).every(t=>viewer.stream.loaded.has(t)))
    if(!await viewer.walkTo(...start,0,'bridge'))throw Error('Cannot enter walk mode')
    const {walk,stream}=viewer
    await wait(()=>[...stream.collisionLandmarks.keys()].some(({id})=>id==='xinyi_bridge'))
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
      const name=side>0?'east':'west'
      go([0,0],700,'middle');go([14,0],700,'deck')
      go([14,side*4],700,`${name} lane`);go([0,side*4],700,`${name} lane`);go([0,side*7.6],700,`${name} shoulder`);go([16.9,side*7.2],700,`${name} mouth`);go([17.2,side*11.4],700,`${name} footway`);go([0,side*11.4],700,`${name} footway middle`)
      press([0,side*20],(a,c)=>Math.abs(c)<13,`${name} rail`)
      go([0,side*11.4],700,`${name} back`)
      for(const end of [1,-1]){
        const x=end*17.6
        go([x,side*11.4],700,`${name} stair top ${end}`)
        go([end>0&&side<0?25.5:end*23,side*11.4],700,`${name} stair foot ${end}`)
        go([x,side*11.4],700,`${name} stair up ${end}`)
        go([x,side*8.6],700,`${name} inner ${end}`);press([end*40,side*8.6],a=>Math.abs(a)<19.2,`${name} end rail ${end}`)
        go([x-end*2,side*10.8],700,`${name} leave ${end}`)
      }
      go([0,side*11.4],700,`${name} return`)
    }
    go([14,0],700,'deck');go([60,0],900,'north ramp');go([-60,0],1500,'south ramp')
    return {bad,resets:walk.probe().resets-resets,log}
  })
  for(const row of result.log)console.log(row.join('  '))
  console.log('bad',result.bad,'resets',result.resets)
  if(result.bad.length||result.resets)process.exitCode=1
}finally{await browser?.close();await server.close()}
