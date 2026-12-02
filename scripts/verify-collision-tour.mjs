import assert from 'node:assert/strict'
import {preview} from 'vite'
import {chromium} from 'playwright'
import {readFile} from 'node:fs/promises'
import {gunzipSync} from 'node:zlib'

const server=await preview({root:'web',configFile:'web/vite.config.ts',preview:{host:'127.0.0.1',port:0}})
let browser
try{
  const compact=process.argv.includes('--compact')
  browser=await chromium.launch({executablePath:process.env.CHROMIUM,args:['--use-angle=swiftshader','--enable-unsafe-swiftshader',...(compact?['--js-flags=--wasm-max-mem-pages=800']:[])]})
  const page=await browser.newPage({viewport:{width:720,height:405},...(compact?{userAgent:'Mozilla/5.0 (Windows NT 10.0; WOW64) Chrome/132.0.0.0 Safari/537.36'}:{})})
  await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/?mode=walk&verify&radius=384`,{waitUntil:'domcontentloaded'})
  await page.waitForFunction(()=>window.viewer?.walk?.active,null,{timeout:180000})
  for(const kind of ['foot','car','bike']){
    if(kind!=='foot'){
      const vehicles=JSON.parse(gunzipSync(await readFile('dist/world/vehicles.bin')))
      const bay=kind==='car'?vehicles.cars.find(row=>Math.hypot(row[0]+432.7,row[2]+59)<1):await page.evaluate(()=>window.viewer.walk.parked('bike').sort((first,second)=>Math.hypot(first[0]+539,first[2]+95)-Math.hypot(second[0]+539,second[2]+95))[0])
      assert.ok(bay,`No ${kind} bay`)
      await page.evaluate(async({bay,kind})=>{const {walk}=window.viewer;walk.leave();const yaw=bay[3]??0,offset=kind==='car'?1.38:0;await walk.enter(bay[0]-Math.cos(yaw)*offset,bay[2]+Math.sin(yaw)*offset,yaw,'collision-tour')},{bay,kind})
      await page.waitForFunction(()=>document.querySelector('.vehicle-action')?.offsetWidth>0,null,{timeout:30000})
      await page.keyboard.press('f');await page.waitForFunction(kind=>window.viewer.walk.vehicle===kind,kind,{timeout:30000})
    }
    const result=await page.evaluate(async kind=>{
      const {walk,stream}=window.viewer,advance=walk.tick,stats={kind,metres:0,peakFaces:0,peakBytes:0,minRadius:Infinity,maxRadius:0,traps:0}
      if(kind==='bike'){walk.ebike.setPark(false,true);walk.ebike.setKickstand(false,true)}
      const key=(code,on)=>window.dispatchEvent(new KeyboardEvent(on?'keydown':'keyup',{code}))
      walk.tick=()=>{};key('KeyW',true)
      try{for(let frame=0;frame<6000;frame++){
        if(frame%600===200)key('KeyD',true);if(frame%600===245)key('KeyD',false)
        const {x,z}=walk.position;advance(1/60);stats.metres+=Math.hypot(x-walk.position.x,z-walk.position.z)
        if(frame%15===0){stream.tick(walk.position);await new Promise(resolve=>setTimeout(resolve,0));const diag=walk.collisionStats();stats.peakFaces=Math.max(stats.peakFaces,diag.totalTriangles);stats.peakBytes=Math.max(stats.peakBytes,diag.wasmBytes);stats.minRadius=Math.min(stats.minRadius,diag.collisionRadiusLimit);stats.maxRadius=Math.max(stats.maxRadius,diag.collisionRadiusLimit);stats.traps=Math.max(stats.traps,diag.trimeshTrapCount)}
      }}finally{key('KeyW',false);key('KeyD',false);walk.tick=advance}
      return {...stats,endMode:walk.vehicle}
    },kind)
    console.log(JSON.stringify(result));assert.equal(result.endMode,kind);assert.ok(result.metres>2);assert.equal(result.traps,0)
    if(compact)assert.ok(result.minRadius>=48&&result.maxRadius<=96);else assert.equal(result.minRadius,384)
  }
}finally{await browser?.close();await server.close()}
