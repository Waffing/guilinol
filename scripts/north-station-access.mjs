import {readFile,writeFile} from 'node:fs/promises'
import {resolve} from 'node:path'
import {gunzipSync,gzipSync} from 'node:zlib'
import {chromium} from 'playwright'
import {preview} from 'vite'
import {browserOptions} from './qa-browser.mjs'

const [build,report]=process.argv.slice(2)
const manifest=JSON.parse(await readFile(resolve(build,'world/manifest.json')))
const server=await preview({configFile:false,build:{outDir:resolve(build)},preview:{host:'127.0.0.1',port:0}})
const browser=await chromium.launch(browserOptions()), results=[]
try{
  const drives=manifest.tunnels.filter(section=>section.stationBore&&!section.openCut)
    .flatMap(bore=>[false,true].map(reverse=>({bore,reverse})))
  if(drives.length!==4)throw Error('Expected two complete bores')
  const repeat=drives.find(({bore,reverse})=>bore.way===1013517919&&!reverse)
  for(const mobile of [false,true])for(const [trial,drive] of [null,...drives,...(mobile?Array(3).fill(repeat):[])].entries()){
    const mode=drive?'car':'walk',{bore,reverse}=drive??drives[0]
    const ramps=manifest.tunnels.filter(section=>section.stationBore===bore.way&&section.openCut).sort((a,b)=>a.portals[1][2]-b.portals[1][2])
    if(reverse)ramps.reverse()
    const [[mouth,north],[exit,south]]=ramps.map(section=>section.portals)
    const heading=Math.atan2(north[0]-mouth[0],north[2]-mouth[2])
    const pickup=[north[0],north[1],north[2],heading,0]
    const page=await browser.newPage({viewport:mobile?{width:844,height:390}:{width:800,height:480},hasTouch:mobile,isMobile:mobile,serviceWorkers:'block'})
    const diagnostics=[]
    page.on('console',message=>{if(/walk:(enter-failed|unsupported)/.test(message.text()))diagnostics.push(message.text())})
    try{
      if(mode==='car')await page.route(/\/world\/vehicles\.bin(?:\?|$)/,async route=>{
        const response=await route.fetch(),vehicles=JSON.parse(gunzipSync(await response.body()))
        diagnostics.push('Seeded parked car at north approach')
        vehicles.cars.unshift(pickup)
        const body=gzipSync(JSON.stringify(vehicles))
        await route.fulfill({status:200,contentType:'application/octet-stream',headers:{'content-length':String(body.length)},body})
      })
      await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/?verify&mode=walk&traffic=1&radius=384&flow=0&time=12`,{waitUntil:'domcontentloaded'})
      await page.waitForFunction(()=>window.viewer?.walk?.active,null,{timeout:120000})
      const spawn=mode==='car'?[pickup[0]+1.8,pickup[1],pickup[2],heading]:[-190,0,-5718,0]
      const entered=await page.evaluate(async ([east,,south,yaw])=>{const walk=window.viewer.walk;walk.leave();return walk.enter(east,south,yaw,'north-station',false,AbortSignal.timeout(65000))},spawn)
      if(!entered)throw Error('spawn rejected')
      await page.waitForFunction(points=>{
        const {stream,manifest}=window.viewer
        const required=manifest.chunks.filter(tile=>points.some(([east,south])=>east>=tile.x&&east<tile.x+256&&south>=tile.z&&south<tile.z+256))
        return required.length&&required.every(tile=>stream.loaded.has(tile))
      },mode==='car'?[[north[0],north[2]]]:[[-190,-5718],[-205,-5691]],{timeout:90000})
      if(mode==='car'){
        await page.waitForFunction(()=>document.querySelector('.vehicle-action')?.textContent?.includes('开车'),null,{timeout:30000})
        if(mobile)await page.locator('.vehicle-action').tap();else await page.keyboard.press('f')
        await page.waitForFunction(()=>window.viewer.walk.vehicle==='car')
        if(await page.evaluate(()=>window.viewer.walk.car.state?.strict)){
          await page.evaluate(()=>window.viewer.walk.car.ignition(true))
          await page.waitForFunction(()=>window.viewer.walk.car.state.engineRunning)
          await page.keyboard.down('Space')
          await page.waitForFunction(()=>window.viewer.walk.car.shift('D').ok)
          await page.keyboard.up('Space')
        }
      }
      const route=mode==='walk'?[[-196,-5704],[-201,-5694],[-205.3,-5690.9]]:
        [[north,mouth],[mouth,exit],[exit,south]].flatMap(([a,b])=>Array.from({length:5},(_,i)=>[a[0]+(b[0]-a[0])*(i+1)/5,a[2]+(b[2]-a[2])*(i+1)/5]))
          .concat(reverse?[[south[0]+1,south[2]-9],[-117,-5921],[-119,-5912],[-134,-5807],[-145,-5726],[-140,-5731]]:[[south[0]-1,south[2]+9],[-184,-5431],[-90,-5417],[-88,-5426],[-69,-5552],[-57,-5624],[-46,-5690],[-44.5,-5700],[-48,-5708],[-56,-5710],[-66,-5711],[-141,-5721],[-140,-5731]])
      if(drive&&!mobile&&!reverse&&bore===drives[0].bore)await page.exposeFunction('captureEntry',()=>page.screenshot({path:report+'.jpg',timeout:180000}))
      const evidence=await page.evaluate(async ({mode,route})=>{
        const viewer=window.viewer,walk=viewer.walk;await viewer.freeze()
        const initial=walk.probe(),pressed=new Set(),reached=[]
        const key=(code,on)=>{if(pressed.has(code)===on)return;window.dispatchEvent(new KeyboardEvent(on?'keydown':'keyup',{code}));if(on)pressed.add(code);else pressed.delete(code)}
        try{
          for(const [east,south] of route){
            const tile=viewer.manifest.chunks.find(tile=>east>=tile.x&&east<tile.x+256&&south>=tile.z&&south<tile.z+256)
            const deadline=performance.now()+30000
            while(tile&&!viewer.stream.loaded.has(tile)){
              viewer.stream.tick(walk.position)
              if(performance.now()>deadline)throw Error(`missing route tile ${tile.file}`)
              await new Promise(resolve=>setTimeout(resolve,30))
            }
            let gap=Infinity
            const maxTicks=700+Math.ceil(10*Math.hypot(east-walk.position.x,south-walk.position.z))
            for(let tick=0;tick<maxTicks;tick++){
              const dx=east-walk.position.x,dz=south-walk.position.z;gap=Math.hypot(dx,dz)
              if(gap<(mode==='car'?3:.6))break
              if(mode==='walk')walk.drive(dx/gap,dz/gap,false)
              else{
                const turn=Math.atan2(-dx,-dz)-walk.heading,angle=Math.atan2(Math.sin(turn),Math.cos(turn))
                key('KeyA',angle>.045);key('KeyD',angle<-.045);key('KeyW',Math.abs(walk.speed)<(Math.abs(angle)>.3?2.5:5))
              }
              walk.tick(1/30);viewer.stream.tick(walk.position)
              if(tick%45===0)await new Promise(resolve=>setTimeout(resolve,0))
            }
            const probe=walk.probe()
            if(gap>=(mode==='car'?3:.6)||probe.resets!==initial.resets||probe.inHouse)throw Error(JSON.stringify({mode,reached,target:[east,south],gap,x:probe.x,z:probe.z,foot:probe.foot,gear:walk.car.state?.selector,speed:walk.speed,obstacle:walk.obstacle,resets:probe.resets-initial.resets,inHouse:probe.inHouse,contactSources:probe.contactSources}))
            reached.push([probe.x,probe.foot,probe.z])
            if(mode==='car'&&reached.length===6&&window.captureEntry){viewer.resume();await new Promise(requestAnimationFrame);await window.captureEntry();await viewer.freeze()}
          }
          if(mode==='car'){for(const code of [...pressed])key(code,false);key('Space',true);for(let tick=0;tick<120;tick++)walk.tick(1/30);if(Math.abs(walk.speed)>.2)throw Error('car did not stop')}
          return reached
        }finally{walk.drive(0,0);for(const code of [...pressed])key(code,false);viewer.resume()}
      },{mode,route})
      results.push({mobile,trial,mode,way:bore.way,reverse,passed:true,evidence})
    }catch(error){results.push({mobile,trial,mode,way:bore.way,reverse,passed:false,error:String(error),diagnostics})}
    finally{await page.close();await writeFile(report,JSON.stringify(results,null,2))}
    if(process.env.FAIL_FAST&&!results.at(-1).passed)throw Error(results.at(-1).error)
  }
}finally{await browser.close();await server.close()}
if(results.some(row=>!row.passed))process.exitCode=1
