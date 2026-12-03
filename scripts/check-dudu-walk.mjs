import assert from 'node:assert/strict'
import {readFile,mkdir} from 'node:fs/promises'
import {resolve} from 'node:path'
import {chromium} from 'playwright'
import {preview} from 'vite'
import {browserOptions} from './qa-browser.mjs'

const [dist,folder,mode='test']=process.argv.slice(2)
const raw=JSON.parse(await readFile('raw/osm-2026-11.json','utf8'))
const route=raw.elements.find(item=>item.type==='way'&&item.id===362188646).geometry.map(({lon,lat})=>[
  (lon-110.3)*111320*Math.cos(25.28*Math.PI/180),(25.28-lat)*110574]).reverse()
const server=await preview({configFile:false,build:{outDir:resolve(dist)},preview:{host:'127.0.0.1',port:0}})
const browser=await chromium.launch(browserOptions())
try{
  const page=await browser.newPage({viewport:{width:800,height:480},serviceWorkers:'block'})
  page.on('pageerror',error=>console.error(error.message))
  page.on('console',message=>{if(/unavailable|guilin_pagoda/i.test(message.text()))console.error(message.text())})
  const world=resolve(dist,'world')
  await page.route('**/world/manifest.json*',route=>route.fulfill({path:resolve(world,'manifest.json'),contentType:'application/json'}))
  for(const asset of ['84_46.glc','84_46.trees'])await page.route(`**/world/${asset}*`,route=>route.fulfill({path:resolve(world,asset),contentType:'application/octet-stream'}))
  await mkdir(folder,{recursive:true})
  await page.goto(`${server.resolvedUrls.local[0]}?verify&cam=guilinta&radius=384&flow=0&gfx=low`,{waitUntil:'domcontentloaded'})
  await page.waitForFunction(()=>window.viewer?.stats.readyMs>0,null,{polling:100,timeout:180000})
  const site=await page.evaluate(()=>window.viewer.manifest.landmarks.find(entry=>entry.id==='guilin_pagoda'))
  console.log(JSON.stringify({mode,site}));assert.equal(Boolean(site),mode==='test','wrong local manifest')
  await page.addStyleTag({content:'body * {visibility:hidden!important} canvas {visibility:visible!important} .minimap{display:none!important}'})
  const photoOnly=process.argv.includes('--photo-only')
  const photos=[['ridge',[-5210,197,1828],19,[-5283,178,1827]],['island',[-5316,181,1832],19,[-5283,172,1830]]]
  for(const [name,eye,hour,look=[-5283.44,169,1826.97]] of process.argv.includes('--walk-only')?[]:photoOnly?photos:[['southwest',[-5330,160,1866],13],['north',[-5250,172,1760],13],['night',[-5330,160,1866],21]]){
    if(process.argv.includes('--north-only')&&name!=='north')continue
    if(process.argv.includes('--near-only')&&name!=='southwest')continue
    await page.evaluate(([eye,hour,look])=>{const view=window.viewer;view.camera.position.set(...eye);view.camera.lookAt(...look);view.clock.set(hour)},[eye,hour,look])
    await page.waitForFunction(test=>{const view=window.viewer;return view.stats.loaded&&(!test||[...view.stream.landmarks.keys()].some(item=>item.id==='guilin_pagoda'))},mode==='test',{polling:200,timeout:360000}).catch(async error=>{
      console.error(await page.evaluate(()=>({camera:viewer.camera.position.toArray(),loaded:viewer.stats.loaded,failures:viewer.stats.failures,site:viewer.manifest.landmarks.find(entry=>entry.id==='guilin_pagoda'),models:[...viewer.stream.landmarks.keys()].map(entry=>entry.id)})));throw error})
    await page.waitForFunction(()=>{const view=window.viewer;return !view.stats.pending&&view.manifest.chunks.every(tile=>Math.hypot(tile.x+128-view.camera.position.x,tile.z+128-view.camera.position.z)>view.stream.radius||view.stream.loaded.has(tile))},null,{polling:200,timeout:150000})
    const calls=await page.evaluate(async()=>{const counts=[];for(let frame=0;frame<12;frame++){await new Promise(requestAnimationFrame);if(frame>=6)counts.push(window.viewer.stats.calls)}return counts.sort((left,right)=>left-right)[3]})
    console.log(JSON.stringify({mode,name,calls}))
    if(mode==='test'&&!process.argv.includes('--perf-only'))await page.screenshot({path:`${folder}/${name}.jpg`,quality:86,timeout:180000})
  }
  if(mode==='test'&&!photoOnly&&!process.argv.includes('--perf-only')){
    await page.evaluate(()=>{viewer.camera.position.set(-5330,160,1866);viewer.camera.lookAt(-5283,170,1827)})
    await page.waitForFunction(()=>[...viewer.stream.loaded.keys()].some(tile=>tile.x===-5376&&tile.z===1792),null,{polling:100,timeout:120000})
    assert(await page.evaluate(([east,south])=>window.viewer.walkTo(east,south,0,'dudu'),route[0]),'cannot spawn at stairs')
    await page.waitForFunction(()=>[...window.viewer.stream.collisionLandmarks.keys()].some(item=>item.id==='guilin_pagoda'),null,{timeout:120000,polling:100})
    for(const [index,point] of route.slice(1).entries()){
      const result=await page.evaluate(async target=>{const view=window.viewer,walk=view.walk;await view.freeze();const initial=walk.probe();let probe=initial
        try{for(let tick=0;tick<320;tick++){const dx=target[0]-probe.x,dz=target[1]-probe.z,length=Math.hypot(dx,dz);if(length<.45)return {ok:probe.resets===initial.resets,foot:probe.foot};walk.drive(dx/length,dz/length,false);walk.tick(.1);probe=walk.probe()}return {ok:false,foot:probe.foot,x:probe.x,z:probe.z}}
        finally{walk.drive(0,0,false);view.resume()}
      },point)
      console.log(JSON.stringify({leg:index+1,...result}));assert(result.ok,`stuck at leg ${index+1}`)
      if(index===7)await page.screenshot({path:`${folder}/walk.jpg`,quality:86,timeout:180000})
    }
  }
}finally{await browser.close();await server.close()}
