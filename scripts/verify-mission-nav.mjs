// IDOK-619 联机模式任务导航验收：接单自动导航 + 整条路线都显示（IDOK-652，不受迷雾影响）+ step 切换自动改目标（复用路网）
// + 任务结束自动结束导航 + 每帧 tick 开销。
// Usage: CHROMIUM=/usr/bin/chromium node scripts/verify-mission-nav.mjs   (needs a built dist/ with world data)
//   SHOTS=captures/mission-nav — screenshot folder; PERF_ONLY=1 — only the tick benchmark (works on older builds)
import assert from 'node:assert/strict'
import {mkdir} from 'node:fs/promises'
import {resolve} from 'node:path'
import {chromium} from 'playwright'
import {preview} from 'vite'

const outDir = process.env.SHOTS ?? 'captures/mission-nav'
await mkdir(outDir,{recursive:true})
const FROM = [-478,-182]                        // 东西巷
const NOODLE = 'noodle-02'          // 正阳路口 → 中心广场东侧路口 → 杉湖北路
const TAXI = 'taxi-01'                            // 十字街接客 → 象鼻山北门
const TARGET = {x:-685,z:1182,name:'象鼻山'}

const server = await preview({...(process.env.QA_DIST&&{build:{outDir:resolve(process.env.QA_DIST)}}),
  root:'web',configFile:'web/vite.config.ts',preview:{host:'127.0.0.1',port:0}})
const base = `http://127.0.0.1:${server.httpServer.address().port}`
const browser = await chromium.launch({executablePath:process.env.CHROMIUM,args:['--use-angle=swiftshader','--enable-unsafe-swiftshader']})
const results = {}, errors = []

async function open(query) {
  const context = await browser.newContext({viewport:{width:1440,height:900},deviceScaleFactor:1})
  // fresh map fog: nothing explored except what the spawn reveals
  await context.addInitScript(()=>{try{localStorage.removeItem('glol.fog.v2'); localStorage.removeItem('glol.missionNav')}catch{}})
  const page = await context.newPage()
  page.on('pageerror',error=>errors.push(error.message))
  await page.route('**/api/**',route=>route.fulfill({status:404,body:''}))
  await page.route('**/stats.rcpd.cc/**',route=>route.fulfill({status:204,body:''}))
  await page.goto(`${base}/?verify&mode=walk&flow=0&time=10${query}`,{waitUntil:'domcontentloaded',timeout:120000})
  await page.waitForFunction(()=>window.viewer?.walk?.active&&![1,2].includes(window.__loading?.level),null,{timeout:480000})
  await page.waitForFunction(()=>window.viewer?.tour?.map,null,{timeout:120000})
  await page.addStyleTag({content:'#boot{display:none!important}'})
  return {page,context}
}
async function enter(page,x,z,toward) {
  await page.evaluate(async ([x,z,tx,tz])=>{
    const {walk,stream} = window.viewer
    walk.leave()
    if(!await walk.enter(x,z,Math.atan2(-(tx-x),-(tz-z)),'mission-nav-verify')) throw Error(`spawn failed at ${x},${z}`)
    for(let i=0;i<20;i++){stream.tick(walk.position); await new Promise(requestAnimationFrame)}
  },[x,z,toward[0],toward[1]])
}
const state = page=>page.evaluate(()=>window.viewer.tour.nav.state())
const until = (page,fn,arg,timeout=60000)=>page.waitForFunction(fn,arg,{timeout,polling:100}).catch(async error=>{
  console.error('nav state at timeout:',JSON.stringify(await page.evaluate(()=>{const s = window.viewer.tour.nav.state(); return {...s,route:s.route&&{length:s.route.length}}}).catch(()=>null)))
  throw error})
/** per-tick cost of the navigation (ms), 600 ticks with a route on screen */
const bench = page=>page.evaluate(()=>{const nav = window.viewer.tour.nav, out = []
  for(let r=0;r<5;r++){const t = performance.now(); for(let i=0;i<600;i++) nav.tick(1/60); out.push((performance.now()-t)/600)}
  out.sort((a,b)=>a-b); return +out[2].toFixed(4)})

try {
  if(process.env.PERF_ONLY) {
    for(const [label,query] of [['tour',''],['solo','&solo=1&mp=1']]) {
      const {page,context} = await open(query)
      await enter(page,...FROM,[TARGET.x,TARGET.z])
      await page.evaluate(t=>window.viewer.tour.map.setNavTarget(t),TARGET)
      await until(page,()=>window.viewer.tour.nav.state().route)
      await page.waitForTimeout(1500)
      results[`tick_${label}`] = await bench(page)
      await context.close()
    }
    console.log(JSON.stringify(results,null,2))
  } else {
  // ---------------- 联机模式 (solo)
  const {page,context} = await open('&solo=1&mp=1')
  await enter(page,...FROM,[-608,-108])
  assert.equal(await page.evaluate(()=>localStorage.getItem('glol.missionNav')),null,'toggle should default to on (unset)')

  // taxi: accepting the order starts navigation to the pickup by itself
  await page.evaluate(id=>window.viewer.game.missions.start(id),TAXI)
  await until(page,()=>{const s = window.viewer.tour.nav.state(); return s.source==='mission'&&s.route})
  let s = await state(page)
  assert.equal(s.target.name,'十字街')
  assert.match(await page.locator('.mission-nav-btn').getAttribute('aria-pressed'),/true/)
  assert(await page.locator('.mission-nav-btn').isVisible(),'mission HUD 导航 button hidden')
  results.taxi = {target:s.target.name,length:Math.round(s.route.length),buildMs:Math.round(s.stats.buildMs)}
  // IDOK-652: the whole route shows, however little of the map has been explored
  await page.waitForTimeout(1200)
  s = await state(page)
  const runs = await page.evaluate(()=>window.viewer.tour.nav.path())
  const runLen = runs.reduce((a,r)=>{for(let i=2;i<r.length;i+=2) a += Math.hypot(r[i]-r[i-2],r[i+1]-r[i-1]); return a},0)
  assert.equal(runs.length,1)
  assert(Math.abs(runLen-(s.route.length-s.progress))<30,`map draws ${runLen.toFixed(0)} m of a ${s.route.length.toFixed(0)} m route`)
  results.fullRoute = {length:Math.round(s.route.length),drawn:Math.round(runLen)}

  // abandon → navigation ends
  await page.evaluate(()=>window.viewer.game.missions.abandon())
  await until(page,()=>!window.viewer.tour.nav.state().target)
  results.abandonEndsNav = true

  // noodle: walk-arrival steps, so the step switch can be driven by teleporting onto each target
  await page.evaluate(id=>window.viewer.game.missions.start(id),NOODLE)
  await until(page,()=>{const s = window.viewer.tour.nav.state(); return s.source==='mission'&&s.route&&s.target.name==='正阳路口老粉摊'})
  const toasts0 = (await state(page)).lastToast
  await enter(page,-608,-108,[-749,232])
  await until(page,()=>window.viewer.game.getState().mission?.stepIndex===1)
  await until(page,()=>{const s = window.viewer.tour.nav.state(); return s.route&&s.target.name==='中心广场东侧路口'&&!s.pending})
  s = await state(page)
  assert.equal(s.stats.buildMs,0,`second plan rebuilt the road graph (${s.stats.buildMs} ms)`)
  assert(!/路线已规划|已到达/.test(s.lastToast)||s.lastToast===toasts0,`nav toasted on a mission step switch: ${s.lastToast}`)
  results.stepSwitch = {target:s.target.name,buildMs:s.stats.buildMs,searchMs:+s.stats.searchMs.toFixed(1),lastToast:s.lastToast}
  // manual map navigation overrides, cancelling returns to the mission target
  await page.evaluate(t=>window.viewer.tour.map.setNavTarget(t),TARGET)
  await until(page,()=>window.viewer.tour.nav.state().source==='map')
  await page.evaluate(()=>window.viewer.tour.map.setNavTarget(null))
  await until(page,()=>{const s = window.viewer.tour.nav.state(); return s.source==='mission'&&s.target?.name==='中心广场东侧路口'})
  results.manualOverride = 'ok'
  // toggle off/on from the HUD
  await page.locator('.mission-nav-btn').click()
  await until(page,()=>!window.viewer.tour.nav.state().target)
  assert.equal(await page.evaluate(()=>localStorage.getItem('glol.missionNav')),'0')
  await page.locator('.mission-nav-btn').click()
  await until(page,()=>window.viewer.tour.nav.state().source==='mission'&&window.viewer.tour.nav.state().target)
  // finishing the mission ends navigation (no "已到达，导航结束" from nav itself)
  await enter(page,-749,232,[-885,497])
  await until(page,()=>window.viewer.game.getState().mission?.stepIndex===2)
  await enter(page,-885,497,[-885,520])
  await until(page,()=>!window.viewer.game.getState().mission)
  await until(page,()=>!window.viewer.tour.nav.state().target)
  s = await state(page)
  assert(!/已到达/.test(s.lastToast),`nav announced arrival on a mission route: ${s.lastToast}`)
  results.completeEndsNav = true
  // a long map route in solo is drawn to its end as well
  await enter(page,...FROM,[TARGET.x,TARGET.z])
  await page.evaluate(t=>window.viewer.tour.map.setNavTarget(t),TARGET)
  await until(page,()=>window.viewer.tour.nav.state().route)
  const end = await page.evaluate(()=>window.viewer.tour.nav.path().at(-1).slice(-2))
  assert(Math.hypot(end[0]-TARGET.x,end[1]-TARGET.z)<250,`route ends at ${end}`)
  await page.evaluate(()=>window.mapFog.open())
  await page.waitForTimeout(2500)
  await page.screenshot({path:`${outDir}/map-full-route.png`,animations:'disabled'})
  await page.evaluate(()=>document.querySelector('.atlas-close')?.click())
  results.tick_solo = await bench(page)
  await context.close()

  // ---------------- 游览模式 (tour) and 个人模式 (solo without multiplayer, no fog): same target, nothing clipped
  for(const [label,query] of [['tour',''],['offline','&solo=1&mp=0']]) {
    const {page,context} = await open(query)
    await enter(page,...FROM,[TARGET.x,TARGET.z])
    await page.evaluate(t=>window.viewer.tour.map.setNavTarget(t),TARGET)
    await until(page,()=>window.viewer.tour.nav.state().route)
    await page.waitForTimeout(1200)
    assert.equal((await page.evaluate(()=>window.viewer.tour.nav.path())).length,1)
    results[`tick_${label}`] = await bench(page)
    await context.close()
  }
  assert.deepEqual(errors.filter(e=>!/WebGL|GPU|favicon/.test(e)),[],`page errors: ${errors.join('\n')}`)
  console.log(JSON.stringify(results,null,2))
  console.log('verify-mission-nav: PASS')
  }
} finally {
  await browser.close()
  if(server.close) await server.close(); else await new Promise(resolve=>server.httpServer.close(resolve))
}
