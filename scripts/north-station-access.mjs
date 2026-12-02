import {readFile,writeFile} from 'node:fs/promises'
import {resolve} from 'node:path'
import {gunzipSync,gzipSync} from 'node:zlib'
import {chromium} from 'playwright'
import {preview} from 'vite'
import {browserOptions} from './qa-browser.mjs'

const [build,report]=process.argv.slice(2)
const manifest=JSON.parse(await readFile(resolve(build,'world/manifest.json')))
const bore=manifest.tunnels.find(entry=>entry.way===1013517919)
const [north,south]=bore.portals
const heading=Math.atan2(north[0]-south[0],north[2]-south[2])
const pickup=[north[0],north[1],north[2],heading,0]
const server=await preview({configFile:false,build:{outDir:resolve(build)},preview:{host:'127.0.0.1',port:0}})
const browser=await chromium.launch(browserOptions()), results=[]
try{
  for(const mobile of [false,true])for(const mode of ['walk','car']){
    const page=await browser.newPage({viewport:mobile?{width:390,height:844}:{width:800,height:480},hasTouch:mobile,isMobile:mobile,serviceWorkers:'block'})
    const diagnostics=[]
    page.on('console',message=>{if(message.text().includes('walk:enter-failed'))diagnostics.push(message.text())})
    try{
      if(mode==='car')await page.route(/\/world\/vehicles\.bin(?:\?|$)/,async route=>{
        const response=await route.fetch(),vehicles=JSON.parse(gunzipSync(await response.body()))
        diagnostics.push('Seeded parked car at north approach')
        vehicles.cars.unshift(pickup);await route.fulfill({response,body:gzipSync(JSON.stringify(vehicles))})
      })
      await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/?verify&mode=walk&traffic=1&radius=384&flow=0&time=12`,{waitUntil:'domcontentloaded'})
      await page.waitForFunction(()=>window.viewer?.walk?.active,null,{timeout:60000})
      const spawn=mode==='car'?[pickup[0]+1.8,pickup[1],pickup[2],heading]:[-190,0,-5718,0]
      const entered=await page.evaluate(async ([east,,south,yaw])=>{const walk=window.viewer.walk;walk.leave();return walk.enter(east,south,yaw,'north-station',false,AbortSignal.timeout(65000))},spawn)
      if(!entered)throw Error('spawn rejected')
      await page.waitForFunction(()=>[...window.viewer.stream.landmarks.keys()].some(entry=>entry.id==='guilin_north_station')&&!window.viewer.stats.pending,null,{timeout:60000})
      if(mode==='car'){
        await page.waitForFunction(()=>document.querySelector('.vehicle-action')?.textContent?.includes('开车'),null,{timeout:30000})
        if(mobile)await page.locator('.vehicle-action').tap();else await page.keyboard.press('f')
        await page.waitForFunction(()=>window.viewer.walk.vehicle==='car')
      }
      const route=mode==='walk'?[[-200,-5723],[-213,-5731],[-225,-5738]]:
        [[.25,.55,.85,1].map(fraction=>[north[0]+(south[0]-north[0])*fraction,north[2]+(south[2]-north[2])*fraction]),
         [[south[0]+1,south[2]+9],[south[0]+12,south[2]+10],[-154,-5595],[-142,-5670],[-140,-5731]]].flat()
      const evidence=await page.evaluate(async ({mode,route})=>{
        const viewer=window.viewer,walk=viewer.walk;await viewer.freeze()
        const initial=walk.probe(),pressed=new Set(),reached=[]
        const key=(code,on)=>{if(pressed.has(code)===on)return;window.dispatchEvent(new KeyboardEvent(on?'keydown':'keyup',{code}));if(on)pressed.add(code);else pressed.delete(code)}
        try{
          for(const [east,south] of route){
            let gap=Infinity
            for(let tick=0;tick<700;tick++){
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
            if(gap>=(mode==='car'?3:.6)||probe.resets!==initial.resets||probe.inHouse)throw Error(JSON.stringify({mode,reached,target:[east,south],gap,x:probe.x,z:probe.z,foot:probe.foot}))
            reached.push([probe.x,probe.foot,probe.z])
          }
          if(mode==='car'){for(const code of [...pressed])key(code,false);key('Space',true);for(let tick=0;tick<120;tick++)walk.tick(1/30);if(Math.abs(walk.speed)>.2)throw Error('car did not stop')}
          return reached
        }finally{walk.drive(0,0);for(const code of [...pressed])key(code,false);viewer.resume()}
      },{mode,route})
      results.push({mobile,mode,passed:true,evidence})
    }catch(error){results.push({mobile,mode,passed:false,error:String(error),diagnostics})}
    finally{await page.close();await writeFile(report,JSON.stringify(results,null,2))}
  }
}finally{await browser.close();await server.close()}
if(results.some(row=>!row.passed))process.exitCode=1
