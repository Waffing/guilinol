import {resolve} from 'node:path'
import {mkdir} from 'node:fs/promises'
import {chromium} from 'playwright'
import {preview} from 'vite'
import {browserOptions} from './qa-browser.mjs'

const [dist,manifest,out,mode]=process.argv.slice(2)
const models=['chuanshan_gate','xiaodongjiang_bank','shoufo_pagoda']
const server=await preview({configFile:false,build:{outDir:resolve(dist)},preview:{host:'127.0.0.1',port:0}})
const browser=await chromium.launch(browserOptions())
try {
  await mkdir(out,{recursive:true})
  const page=await browser.newPage({viewport:{width:800,height:480},serviceWorkers:'block'})
  await page.route('**/world/manifest.json*',route=>route.fulfill({path:resolve(manifest),contentType:'application/json'}))
  for(const name of models) await page.route(`**/landmarks/${name}.glb*`,route=>route.fulfill({path:resolve(`public/landmarks/${name}.glb`)}))
  await page.goto(`${server.resolvedUrls.local[0]}?verify&radius=384&flow=0&gfx=low`,{waitUntil:'domcontentloaded'})
  await page.waitForFunction(()=>window.viewer?.stats.readyMs>0,null,{polling:100,timeout:180000})
  await page.addStyleTag({content:'body *{visibility:hidden!important} canvas{visibility:visible!important}.minimap{display:none!important}'})
  for(const [name,eye,look,hour,target] of [
      ['gate',[-77.5,154.2,2536.5],[-61,153.4,2528],15,models[0]],
      ['gate-close',[-67,154,2537],[-62,153.4,2528],15,models[0]],
      ['bank',[-149,155.5,2666.5],[-192,146,2725],15,models[1]],
      ['bank-close',[-206,147.5,2716],[-192,146.5,2728],15,models[1]],
      ['tower',[-370,163,2780],[-474,198,2779],15,models[2]],
      ['tower-close',[-451,198,2786],[-474,199,2779],15,models[2]],
      ['night',[-451,199,2786],[-474,200,2779],19,models[2]],
      ['gate-ref2',[-80.33,152.61,2563.55],[-62,153.4,2528],15,models[0]],
      ['bank-ref2',[-201.92,145.6,2638.30],[-191,146.5,2727],15,models[1]],
      ['tower-ref2',[-137.30,151.18,2676.66],[-474,199,2779],15,models[2]]]){
    if(name.endsWith('-ref2')!==(mode==='refs'))continue
    if(mode==='walk' && name!=='gate')continue
    await page.evaluate(([eye,look,hour])=>{viewer.camera.position.set(...eye);viewer.camera.lookAt(...look);viewer.clock.set(hour)},[eye,look,hour])
    await page.waitForFunction(id=>{const {stream,stats,camera,manifest}=viewer;return stats.loaded&&!stats.pending&&
      (!id||[...stream.landmarks.keys()].some(entry=>entry.id===id))&&manifest.chunks.every(tile=>Math.hypot(tile.x+128-camera.position.x,tile.z+128-camera.position.z)>stream.radius||stream.loaded.has(tile))},mode==='main'?null:target,{polling:200,timeout:180000})
    const calls=await page.evaluate(async()=>{const values=[];for(let index=0;index<12;index++){await new Promise(requestAnimationFrame);if(index>=6)values.push(viewer.stats.calls)}return values.sort((left,right)=>left-right)[3]})
    console.log(JSON.stringify({mode,name,calls}))
    if(mode==='paired'||mode==='pr'){
      const pair=await page.evaluate(async ids=>{
        await viewer.freeze()
        const prototype=WebGL2RenderingContext.prototype, methods=['drawElements','drawArrays','drawElementsInstanced','drawArraysInstanced']
        const originals=methods.map(method=>prototype[method]);let count=0
        const objects=[...viewer.stream.landmarks].filter(([entry])=>ids.includes(entry.id)).map(([,group])=>[group,group.parent])
        const oldClock=Object.getOwnPropertyDescriptor(performance,'now');let timestamp=performance.now()
        try{
          if(!objects.length)throw Error('No local park models loaded')
          for(const [group] of objects)group.traverse(node=>{if(/^collision/i.test(node.name)&&node.visible)throw Error('Visible collision node: '+node.name)})
          Object.defineProperty(performance,'now',{configurable:true,value:()=>timestamp})
          methods.forEach((method,index)=>{prototype[method]=function(...args){count++;return originals[index].apply(this,args)}})
          const sample=()=>[3000,1].map(delta=>{timestamp+=delta;count=0;viewer.redrawGfx();return count})
          const withModels=sample();for(const [group,parent] of objects)parent.remove(group)
          return {withModels,withoutModels:sample(),models:objects.length}
        }finally{
          if(oldClock)Object.defineProperty(performance,'now',oldClock);else delete performance.now
          for(const [group,parent] of objects)if(!group.parent)parent.add(group)
          methods.forEach((method,index)=>{prototype[method]=originals[index]});viewer.resume()
        }
      },models);console.log(JSON.stringify({name,pair}))
    }
    if(mode==='pr'||mode==='refs')await page.screenshot({path:`${out}/${name}.jpg`,quality:85,timeout:180000})
    if(mode==='walk'){
      const start=await page.evaluate(()=>viewer.walkTo(-52.6,2524.5,0,'chuanshan'))
      if(!start)throw Error('Gate approach unavailable')
      await page.waitForFunction(()=>[...viewer.stream.collisionLandmarks.keys()].some(entry=>entry.id==='chuanshan_gate'),null,{polling:100,timeout:120000})
      const walk=await page.evaluate(async()=>{await viewer.freeze();const walker=viewer.walk, first=walker.probe();try{
        for(let tick=0;tick<140;tick++){const probe=walker.probe(),dx=-62-probe.x,dz=2538.5-probe.z,d=Math.hypot(dx,dz);
          if(d<.5)return {ok:first.resets===probe.resets,foot:probe.foot,tick};walker.drive(dx/d,dz/d,false);walker.tick(.1)}
        return {ok:false,final:walker.probe()}
      }finally{walker.drive(0,0,false);viewer.resume()}})
      console.log(JSON.stringify({walk}));if(!walk.ok)throw Error('Cannot walk through gate')
    }
  }
}finally{await browser.close();await server.close()}
