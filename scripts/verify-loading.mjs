import assert from 'node:assert/strict'
import {mkdir} from 'node:fs/promises'
import {setTimeout as wait} from 'node:timers/promises'
import {preview} from 'vite'
import {chromium} from 'playwright'
import {browserOptions} from './qa-browser.mjs'

const server=await preview({root:'web',configFile:'web/vite.config.ts',preview:{host:'127.0.0.1',port:0}})
const origin=`http://127.0.0.1:${server.httpServer.address().port}`
let browser
try {
  browser=await chromium.launch(browserOptions())
  for(const viewport of [{width:1440,height:900},{width:390,height:844}]){
    const mobile=viewport.width<500,dir=`${process.env.LOADING_CAPTURE_DIR??'out/loading'}/${mobile?'mobile':'desktop'}`
    await mkdir(dir,{recursive:true})
    const context=await browser.newContext({viewport,hasTouch:mobile}),page=await context.newPage()
    page.setDefaultTimeout(90000)
    const shot=async name=>{await page.screenshot({path:`${dir}/${name}.png`});console.log(`${dir}/${name}`)}
    const atlas=Promise.withResolvers(),landing=Promise.withResolvers();let holdLanding=false
    let tileDelay=300,failLimit=0,failedPath='',attempts=[],noOpening=false
    await page.route('**/*',async route=>{
      const url=new URL(route.request().url()),path=url.pathname
      if(url.origin!==origin)return route.abort()
      if(path==='/api/me')return route.fulfill({json:{nickname:'测试游客',email:'loading@example.invalid'}})
      if(path==='/api/me/avatar')return route.fulfill({json:{avatar:{v:1,createdAt:1,body:'f'}}})
      if(path.startsWith('/api/'))return route.fulfill({json:{}})
      if(/\/main-[^/]+\.js$/.test(path))await wait(700)
      if(path.endsWith('atlas.bin'))await atlas.promise
      if(noOpening&&path.endsWith('opening.bin'))return route.fulfill({status:500})
      if(path.endsWith('.glc')){
        if(failLimit){failedPath||=path;if(path===failedPath){attempts.push(Date.now());if(attempts.length<=failLimit)return route.fulfill({status:500})}}
        await Promise.all([wait(tileDelay),holdLanding?landing.promise:Promise.resolve()])
      }
      if(path.endsWith('manifest.json')||path.endsWith('overview.png')||path.endsWith('atlas.bin'))await wait(1600)
      await route.continue().catch(()=>{})
    })
    await page.addInitScript(()=>{Object.defineProperty(window,'devicePixelRatio',{value:.6});window.samples=[];setInterval(()=>{if(window.__loading)window.samples.push({...window.__loading})},100)})
    await page.goto(origin,{waitUntil:'domcontentloaded'})
    await page.evaluate(()=>history.replaceState(null,'','?verify&cam=foot'))
    await page.locator('[data-umami-event=home-tour]').click()
    await page.waitForFunction(()=>window.__loading?.fraction>=.24);await shot('full-25')
    await page.waitForFunction(()=>window.__loading?.fraction>=.69);await shot('full-70')
    await page.waitForFunction(()=>window.viewer?.stats.readyMs&&window.viewer.tour)
    const {stats,samples}=await page.evaluate(()=>({stats:window.viewer.stats,samples:window.samples.filter(sample=>sample.level===1)}))
    assert(stats.readyMs>=stats.openingRingMs&&stats.readyMs>=stats.firstMs)
    assert(new Set(samples.map(sample=>sample.stage)).size>=4);assert.equal(samples.at(-1).fraction,1)
    assert(samples.every((sample,index)=>!index||sample.fraction>=samples[index-1].fraction))
    await page.locator('.ld-inline[aria-busy=true]').waitFor({state:'attached'});await shot('panel-skeleton');atlas.resolve()
    const pose=()=>page.evaluate(()=>[...window.viewer.camera.position.toArray(),...window.viewer.camera.quaternion.toArray()])
    tileDelay=20000;holdLanding=true
    const before=await page.evaluate(()=>{window.viewer.camera.position.set(-924,200,2990);const camera=window.viewer.camera;const start=[...camera.position.toArray(),...camera.quaternion.toArray()];window.dispatchEvent(new KeyboardEvent('keydown',{code:'KeyV'}));return start})
    const cancelButton=page.locator('.ld-veil:not(.mp-gate) button');await cancelButton.waitFor();await shot('veil')
    const pendingSamples=await page.evaluate(()=>window.samples.filter(sample=>sample.level===2&&sample.stage==='正在落地'))
    assert(pendingSamples.length>0&&pendingSamples.every((sample,index)=>!index||sample.fraction>=pendingSamples[index-1].fraction))
    await cancelButton.click();landing.resolve();holdLanding=false;console.log('flight cancelled');await page.locator('.ld-veil:not(.mp-gate)').waitFor({state:'detached'})
    await wait(6000);assert.deepEqual(await pose(),before);assert.equal(await page.locator('body').getAttribute('data-mode'),'fly')
    tileDelay=1000;await page.evaluate(()=>window.viewer.camera.position.set(-924.31,200,-104.93));await page.keyboard.press('KeyV')
    await page.waitForFunction(()=>window.viewer.walk?.active&&!document.querySelector('.ld-veil:not(.mp-gate)'))
    const progress=await page.evaluate(()=>window.samples.filter(sample=>sample.level===2&&sample.stage==='正在落地').map(sample=>sample.fraction));assert(progress.length>0)
    await page.evaluate(()=>{
      const stream=window.viewer.stream,notify=stream.onPendingChange
      stream.onPendingChange=()=>{notify();const files=[...Array.from(stream.pending.keys(),tile=>tile.file),...(stream.updateLandmarks?.pendingFiles()??[])]
        if(files.length===1)window.lastPending=files[0];if(!files.length)window.drained=performance.now()}
      return window.viewer.walkTo(-450.81,-729.05,0,'verify-loading')
    })
    await page.locator('.ld-corner').waitFor();await shot('corner')
    await page.waitForFunction(()=>!window.viewer.stream.pending.size&&!window.viewer.stream.updateLandmarks?.pendingCount())
    await page.waitForFunction(()=>document.querySelector('.ld-corner')?.hidden,null,{timeout:1200,polling:30})
    console.log('corner drained',await page.evaluate(()=>window.lastPending));await shot('corner-hidden')
    // fetchAsset fast-retries transient 5xx twice (350 ms apart -> 3 HTTP requests per enqueue round),
    // and loadOpeningRing runs 3 outer rounds spaced by 10 s backoff -> 9 HTTP requests before #boot.failed.
    failLimit=9;await page.goto(`${origin}/?verify`,{waitUntil:'domcontentloaded'});await page.locator('#boot.failed').waitFor();await shot('full-fail')
    assert.equal(attempts.length,9)
    assert(attempts[1]-attempts[0]>=300&&attempts[1]-attempts[0]<3000)
    assert(attempts[3]-attempts[2]>=9900&&attempts[6]-attempts[5]>=9900)
    await page.getByRole('button',{name:'重试'}).click();await page.waitForFunction(()=>window.viewer?.stats.readyMs>0);assert(attempts.length>=10)
    failLimit=3;failedPath='';attempts=[];noOpening=true
    await page.goto(`${origin}/?verify`,{waitUntil:'domcontentloaded'});await page.waitForFunction(()=>window.viewer?.stats.readyMs>0)
    assert(attempts.length>=4&&attempts[3]-attempts[2]>=9900)
    const fallback=await page.evaluate(()=>({stats:window.viewer.stats,firstTile:Math.min(...performance.getEntriesByType('resource').filter(entry=>entry.name.endsWith('.glc')).map(entry=>entry.startTime)),progress:window.samples.filter(item=>item.level===1).map(item=>item.fraction)}))
    assert(Number.isFinite(fallback.firstTile)&&fallback.stats.firstMs>0&&fallback.stats.firstMs<=fallback.firstTile)
    assert(fallback.stats.openingRingMs>=fallback.firstTile+9900&&fallback.stats.readyMs>=fallback.stats.openingRingMs)
    assert(fallback.progress.length&&fallback.progress.every((value,index)=>!index||value>=fallback.progress[index-1]))
    noOpening=false;failLimit=0
    await page.goto(origin,{waitUntil:'domcontentloaded'});const saved=await page.evaluate(()=>localStorage.getItem('glol.playMode'));tileDelay=20000
    await page.locator('[data-umami-event=home-solo]').click();await page.getByRole('button',{name:'取消',exact:true}).click()
    await page.waitForFunction(()=>document.body?.hasAttribute('data-home'));await wait(6000)
    assert.equal(await page.evaluate(()=>localStorage.getItem('glol.playMode')),saved);assert.equal(await page.locator('body[data-mode=fly]').count(),0)
    console.log(JSON.stringify({viewport,stats,stages:[...new Set(samples.map(sample=>sample.stage))]}));await context.close()
  }
} finally {await browser?.close();await server.close()}
