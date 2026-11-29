// IDOK-619 联机模式任务导航验收：接单自动导航 + 迷雾裁剪（3D 路线 / 小地图）+ step 切换自动改目标（复用路网）
// + 任务结束自动结束导航 + 游览模式不裁剪 + 每帧 tick 开销。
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
  results.taxi = {target:s.target.name,length:Math.round(s.route.length),buildMs:Math.round(s.stats.buildMs),reveal:s.reveal}
  // fog clipping: only explored ground (+10 m) shows
  await page.waitForTimeout(1200)
  s = await state(page)
  assert(s.clip,'fog clipping off in solo mode')
  assert(s.reveal.visible/s.reveal.total<.5,`reveal ${JSON.stringify(s.reveal)} not clipped`)
  assert(s.fogExit&&s.straightTo,'fogExit / straightTo missing')
  const runs = await page.evaluate(()=>window.viewer.tour.nav.path())
  const runLen = runs.reduce((a,r)=>{for(let i=2;i<r.length;i+=2) a += Math.hypot(r[i]-r[i-2],r[i+1]-r[i-1]); return a},0)
  assert(runLen<80,`minimap draws ${runLen.toFixed(0)} m of route in fog`)
  const attr = s.scene.aReveal
  assert(attr&&attr.count===s.scene.vertices&&attr.on<attr.count,`aReveal ${JSON.stringify(attr)}`)
  results.fogged = {reveal:s.reveal,fogExit:s.fogExit,minimapRuns:runs.length,minimapMeters:Math.round(runLen),aReveal:attr}
  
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
  // fog refresh: lift the fog along the whole route → attribute follows within 1 s, no geometry rebuild
  const vertices = s.scene.vertices
  const revealed0 = (await state(page)).reveal.visible
  // same camera before / after lifting the fog: the band stops ~10 m past explored ground
  await page.waitForTimeout(1500)
  await page.screenshot({path:`${outDir}/fog-cleared.png`,animations:'disabled'})
  // lift the fog on the straight line player → target (the route runs close to it on this leg)
  await page.evaluate(()=>{const t = window.viewer.tour.nav.state().target, p = window.viewer.walk.position, d = Math.hypot(t.x-p.x,t.z-p.z)
    for(let k=0;k<=d;k+=4) window.mapFog.reveal(p.x+(t.x-p.x)*k/d,p.z+(t.z-p.z)*k/d)})
  // ≤ 1 s at a normal frame rate; SwiftShader here runs ~1 fps, so allow one extra frame and report the latency
  const lift = Date.now()
  await until(page,v=>{const r = window.viewer.tour.nav.state().reveal; return r.visible>v||r.visible===r.total},revealed0,5000)
  const refreshMs = Date.now()-lift
  s = await state(page)
  assert.equal(s.scene.vertices,vertices,'ribbon geometry rebuilt on fog change')
  results.fogRefresh = {before:revealed0,after:s.reveal.visible,total:s.reveal.total,refreshMs,fps:await page.evaluate(()=>window.viewer.stats?.fps??null)}
  await page.screenshot({path:`${outDir}/fog-lifted.png`,animations:'disabled'})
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
  // map nav in solo is clipped too
  await enter(page,...FROM,[TARGET.x,TARGET.z])
  await page.evaluate(t=>window.viewer.tour.map.setNavTarget(t),TARGET)
  await until(page,()=>window.viewer.tour.nav.state().route)
  await page.waitForTimeout(1500)
  s = await state(page)
  results.soloMap = {reveal:s.reveal,clip:s.clip}
  assert(s.clip&&s.reveal.visible<s.reveal.total)
  results.tick_solo = await bench(page)
  await context.close()

  // ---------------- 游览模式 (tour) and 个人模式 (solo without multiplayer, no fog): same target, nothing clipped
  for(const [label,query] of [['tour',''],['offline','&solo=1&mp=0']]) {
    const {page,context} = await open(query)
    await enter(page,...FROM,[TARGET.x,TARGET.z])
    await page.evaluate(t=>window.viewer.tour.map.setNavTarget(t),TARGET)
    await until(page,()=>window.viewer.tour.nav.state().route)
    await page.waitForTimeout(1200)
    const t = await state(page)
    assert(!t.clip&&t.reveal.visible===t.reveal.total,`${label} reveal ${JSON.stringify(t.reveal)}`)
    assert.equal(t.fogExit,null)
    assert.equal((await page.evaluate(()=>window.viewer.tour.nav.path())).length,1)
    results[label] = {reveal:t.reveal,fogExit:t.fogExit}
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
