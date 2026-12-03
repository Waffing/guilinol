// IDOK-835: the 中心广场 LED wall plays the shared loop near the square, in sync with wall time, and stops far away.
// npm run build first (or use a QA tree); needs a Chromium with H.264 (CHROMIUM=/usr/bin/chromium on sg).
import assert from 'node:assert/strict'
import {mkdir} from 'node:fs/promises'
import {chromium} from 'playwright'
import {preview} from 'vite'
import {browserOptions} from './qa-browser.mjs'

const out=process.env.CAPTURE_DIR??'captures/square-screen'
await mkdir(out,{recursive:true})
const server=await preview({root:'web',configFile:'web/vite.config.ts',preview:{host:'127.0.0.1',port:0}})
const fly=(page,eye,look)=>page.evaluate(([eye,look])=>{
  const viewer=window.viewer;viewer.flight()
  viewer.camera.position.set(...eye);viewer.camera.lookAt(...look);viewer.camera.updateMatrixWorld()
},[eye,look])
try {
  const options=browserOptions()
  options.args=[...(options.args??[]),'--autoplay-policy=no-user-gesture-required']
  const browser=await chromium.launch(options)
  try {
    const page=await browser.newPage({viewport:{width:1280,height:720}})
    page.setDefaultTimeout(300000)
    // The preview server has no API: stand in for /api/square-screen and the admin PUT (the real routes are
    // covered by scripts/square-screen-api-test.mjs).
    let screen={power:true,video:'guilin-loop',updatedAt:0}
    await page.route('**/api/square-screen',route=>route.fulfill({json:screen}))
    await page.route('**/api/admin/square-screen',async route=>{
      screen={...JSON.parse(route.request().postData()),updatedAt:Date.now()}
      await route.fulfill({json:screen})
    })
    await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/?verify&flow=0&time=${process.env.HOUR??12}&play=tour`)
    await page.waitForFunction(()=>window.viewer?.stats.readyMs>0,null,{polling:100})
    await page.evaluate(()=>window.viewer.setRenderRange?.(1))
    // across the square from the flag pole, looking at the gymnasium
    await fly(page,[-880,162,218],[-784.85,162,271.77])
    await page.waitForFunction(()=>window.viewer.screen?.probe?.().playing&&window.viewer.screen.probe().ready>=2,null,{polling:100})
    await page.waitForFunction(()=>[...window.viewer.stream.landmarks.keys()].some(e=>e.id==='central_square')&&!window.viewer.stream.pending.size,null,{polling:100})
    const near=await page.evaluate(()=>window.viewer.screen.probe())
    const drift=Math.min(Math.abs(near.time-near.expected),72-Math.abs(near.time-near.expected))
    await page.screenshot({path:`${out}/square.png`,timeout:300000})
    await fly(page,[-812,166,262],[-784.85,163,271.77])
    await page.waitForFunction(()=>!window.viewer.stream.pending.size,null,{polling:100})
    await page.screenshot({path:`${out}/close.png`,timeout:300000})
    // an admin on foot in front of the screen: 设置大屏 → 关机
    assert(await page.evaluate(()=>window.viewer.walkTo(-815.1,267,Math.atan2(-0.938,-0.346),'qa-screen')),'walkTo failed')
    await page.waitForFunction(()=>window.viewer.screen.probe().listenerDistance<45,null,{polling:100})
    assert.equal(await page.evaluate(()=>window.viewer.screen.probe().adminButton),false,'button shown to a non-admin')
    await page.evaluate(()=>{document.body.dataset.userRole='admin'})
    await page.waitForFunction(()=>window.viewer.screen.probe().adminButton,null,{polling:100})
    await page.locator('.ceremony-action',{hasText:'设置大屏'}).click()
    await page.locator('dialog.screen-panel[open]').waitFor()
    await page.locator('dialog.screen-panel label',{hasText:'关机'}).click()
    await page.screenshot({path:`${out}/panel.png`,timeout:300000})
    await page.locator('dialog.screen-panel .screen-save').click()
    await page.waitForFunction(()=>!document.querySelector('dialog.screen-panel[open]'),null,{polling:100})
    await page.waitForFunction(()=>{const p=window.viewer.screen.probe();return !p.state.power&&!p.playing&&p.released&&!p.lit},null,{polling:100})
    assert.equal(screen.power,false)
    // back on with another of our videos
    await page.waitForFunction(()=>window.viewer.screen.probe().adminButton,null,{polling:100})
    await page.locator('.ceremony-action',{hasText:'设置大屏'}).click()
    await page.locator('dialog.screen-panel label',{hasText:'开机'}).click()
    await page.locator('dialog.screen-panel label',{hasText:'象山水月'}).click()
    await page.locator('dialog.screen-panel .screen-save').click()
    await page.waitForFunction(()=>{const p=window.viewer.screen.probe();return p.playing&&p.lit&&/elephant/.test(p.src)},null,{polling:100})
    assert.deepEqual([screen.power,screen.video],[true,'elephant-moon'])
    await page.evaluate(()=>{document.body.dataset.userRole='user'})
    await page.waitForFunction(()=>!window.viewer.screen.probe().adminButton,null,{polling:100})
    // someone else switches back to the loop: picked up on the next poll
    screen={power:true,video:'guilin-loop',updatedAt:Date.now()}
    await page.evaluate(()=>window.viewer.screen.probe&&window.viewer.screen.poll())
    await page.evaluate(()=>window.viewer.flight())
    await fly(page,[-880,162,218],[-784.85,162,271.77])
    await page.waitForFunction(()=>{const p=window.viewer.screen.probe();return p.playing&&/loop/.test(p.src)},null,{polling:100})
    // behind the gymnasium: not facing the screen → paused, silent
    await fly(page,[-700,200,300],[-784.85,163,271.77])
    await page.waitForFunction(()=>!window.viewer.screen.probe().playing,null,{polling:100})
    const behind=await page.evaluate(()=>window.viewer.screen.probe())
    // far away: hidden, decoder released
    await fly(page,[-1900,400,-600],[-1800,150,-500])
    await page.waitForFunction(()=>window.viewer.screen.probe().released,null,{polling:100})
    const far=await page.evaluate(()=>window.viewer.screen.probe())
    console.log(JSON.stringify({near,drift,behind,far}))
    assert(near.visible&&near.playing&&!near.muted&&near.volume>0)
    assert(drift<2,`loop drift ${drift}s`)
    assert(!behind.playing)
    assert(!far.visible&&!far.playing&&far.released)
  } finally {await browser.close()}
} finally {await server.close()}
