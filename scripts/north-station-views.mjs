import {mkdir,readFile,writeFile} from 'node:fs/promises'
import {resolve} from 'node:path'
import {chromium} from 'playwright'
import {preview} from 'vite'
import {browserOptions} from './qa-browser.mjs'
import {glHookScript} from './gl-perf.mjs'

const [build,output,phase='after',baseline]=process.argv.slice(2)
const poses=[
  ['front',[-185,160.36,-5736],[-232,177,-5736]],
  ['night',[-169,165,-5704],[-246,174,-5735],20],
  ['entrance',[-198,164,-5710],[-225,164,-5738]],
  ['square',[-87,206,-5660],[-226,160,-5748]],
  ['rear',[-406,212,-5802],[-255,166,-5733]],
  ['north-mouth',[-160.30,152.80,-5747.61],[-164,150.7,-5723]],
  ['driving-in',[-162.50,150.68,-5732.77],[-166.75,149.9,-5704.09]],
  ['dropoff',[-145,157.99,-5749],[-139,157,-5725]],
  ['station-plan',[-120,290,-5591],[-230,158,-5732]],
]
await mkdir(output,{recursive:true})
const server=await preview({configFile:false,build:{outDir:resolve(build)},preview:{host:'127.0.0.1',port:0}})
let browser
try {
  browser=await chromium.launch(browserOptions())
  const page=await browser.newPage({viewport:{width:800,height:480},serviceWorkers:'block'})
  await page.addInitScript(glHookScript)
  const token=Buffer.from(JSON.stringify({mode:'fly',x:-140,y:167,z:-5726,lon:110.2986,lat:25.3318,yaw:90,pitch:0,fov:65,alt:167,heading:0,target:null,landmark_id:null,build:'0'.repeat(40)})).toString('base64url')
  await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/?verify${process.env.QA_GFX?`&gfx=${process.env.QA_GFX}&dpr=0.5`:''}&radius=384&flow=0&view=${token}`,{waitUntil:'domcontentloaded'})
  await page.waitForFunction(()=>window.viewer?.stats.readyMs>0,null,{timeout:300000,polling:100})
  await page.addStyleTag({content:'body * {visibility:hidden!important} canvas {visibility:visible!important} .minimap{display:none!important}'})
  const metrics=[]
  for(const [name,eye,target,hour=12] of poses){
    await page.evaluate(([eye,target,hour])=>{const {camera,clock,walk}=window.viewer;walk?.leave();camera.position.set(...eye);camera.lookAt(...target);clock.set(hour)},[eye,target,hour])
    await page.waitForFunction(after=>window.viewer.stats.loaded&&!window.viewer.stats.pending&&(!after||[...window.viewer.stream.landmarks.keys()].some(entry=>entry.id==='guilin_north_station')),phase==='after',{timeout:300000,polling:100}).catch(async error=>{
      console.error(name,await page.evaluate(()=>({stats:window.viewer.stats,eye:window.viewer.camera.position.toArray(),landmarks:[...window.viewer.stream.landmarks.keys()].map(entry=>entry.id)})));throw error
    })
    metrics.push(await page.evaluate(async name=>{
      const view=window.viewer,counts={},restore=[]
      for(let frame=0;frame<30;frame++)await new Promise(requestAnimationFrame)
      function observe(mesh,kind){
        if(!mesh?.isMesh)return
        const original=mesh.onBeforeRender
        mesh.onBeforeRender=function(...args){counts[kind]=(counts[kind]??0)+1;original.apply(this,args)}
        restore.push(()=>{mesh.onBeforeRender=original})
      }
      for(const [entry,root] of view.stream.landmarks)if(entry.id==='guilin_north_station')root.traverse(mesh=>observe(mesh,'landmark'))
      for(const tile of view.stream.loaded.values()){
        for(const mesh of Object.values(tile.tunnel??{}))observe(mesh,'tunnel')
      }
      const batcher=view.stream.batches
      observe(batcher.tunnelLining.mesh,'tunnel');observe(batcher.tunnelLights.mesh,'tunnel')
      for(const bucket of batcher.buckets.values()){
        observe(bucket.buildings.mesh,'buildings');observe(bucket.streets.mesh,'streets')
      }
      // Water reflections and sun shadows refresh on their own cadence; mixing them hides real call changes.
      let shadow=false,mirror=false
      const scene=batcher.tunnelLining.mesh.parent,drawn=scene.onBeforeRender
      scene.onBeforeRender=function(...args){if(args[2]!==view.camera&&args[2].isPerspectiveCamera)mirror=true;drawn.apply(this,args)}
      restore.push(()=>{scene.onBeforeRender=drawn})
      scene.traverse(mesh=>{
        if(!mesh.isMesh)return
        const original=mesh.onBeforeShadow
        mesh.onBeforeShadow=function(...args){shadow=true;original.apply(this,args)}
        restore.push(()=>{mesh.onBeforeShadow=original})
      })
      try{
        const frames={}
        let last=view.stats.frame
        for(let sample=0;sample<48;){
          await new Promise(requestAnimationFrame)
          if(last===view.stats.frame)continue
          last=view.stats.frame
          const band=[mirror&&'mirror',shadow&&'shadow'].filter(Boolean).join('+')||'plain'
          ;(frames[band]??=[]).push(view.stats.calls);shadow=mirror=false;sample++
        }
        const bands=Object.fromEntries(Object.entries(frames).map(([key,values])=>{
          values.sort((left,right)=>left-right)
          return [key,{frames:values.length,median:(values[(values.length-1)>>1]+values[values.length>>1])/2}]
        }))
        return {name,bands,bytes:window.__glPerf.memory().totalBytes,
          batches:Object.fromEntries(Object.entries(counts).map(([kind,count])=>[kind,count/48])),eye:view.camera.position.toArray()}
      }finally{restore.forEach(undo=>undo())}
    },name))
    await writeFile(resolve(output,'metrics.json'),JSON.stringify(metrics))
    if(!process.env.METRICS_ONLY)await page.screenshot({path:resolve(output,name+'.jpg'),quality:85})
  }
  await writeFile(resolve(output,'metrics.json'),JSON.stringify(metrics))
  if(baseline){
    const reference=JSON.parse(await readFile(baseline,'utf8'))
    for(const {name,bands} of metrics){
      const before=reference.find(row=>row.name===name).bands
      for(const key of new Set([...Object.keys(before),...Object.keys(bands)])){
        if(!(bands[key]?.median<=1.05*before[key]?.median))throw Error(`${name}/${key}: ${before[key]?.median} → ${bands[key]?.median}`)
      }
    }
  }
  if(phase==='after'){
    const levels=[]
    for(const [offset,expected] of [[80,'lod0'],[465,'lod1'],[80,'lod0']]){
      await page.evaluate(offset=>{const {camera}=window.viewer;camera.position.set(-257+offset,175,-5733);camera.lookAt(-257,175,-5733)},offset)
      await page.waitForFunction(expected=>{
        const station=[...window.viewer.stream.landmarks].find(([entry])=>entry.id==='guilin_north_station')?.[1]
        return station?.visible&&station.getObjectByName(expected)?.visible&&!station.getObjectByName(expected==='lod0'?'lod1':'lod0')?.visible
      },expected,{timeout:30000})
      levels.push({offset,expected})
    }
    await writeFile(resolve(output,'lod.json'),JSON.stringify(levels))
  }
}finally{await browser?.close();await server.close()}
