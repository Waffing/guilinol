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
