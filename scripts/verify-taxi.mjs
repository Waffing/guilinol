// 龟龟打车全程（IDOK-840）：叫车 → 上车 → 地图选路 → 过场传送 → 下车。
// 先 `npx vite preview web --config web/vite.config.ts --port 4840`，再 `BASE=http://127.0.0.1:4840 node scripts/verify-taxi.mjs <截图目录>`。
// `OWNERSHIP=1` 时带 `?debug` 打开状态所有权断言，结束时要求没有越权写入（IDOK-929）。
import assert from 'node:assert/strict'
import {mkdirSync} from 'node:fs'
import {chromium} from 'playwright-core'

const out = process.argv[2]??'captures/taxi', base = process.env.BASE??'http://127.0.0.1:4840'
const ownership = process.env.OWNERSHIP==='1'
const [width,height] = (process.env.VIEWPORT??'1280x720').split('x').map(Number), touch = width<900
mkdirSync(out,{recursive:true})
const browser = await chromium.launch({executablePath:process.env.CHROMIUM??'/usr/bin/chromium',args:['--use-angle=swiftshader','--enable-unsafe-swiftshader','--ignore-gpu-blocklist']})
try {
  const page = await browser.newPage({viewport:{width,height},hasTouch:touch,isMobile:touch}), errors = []
  page.setDefaultTimeout(240000)
  page.on('pageerror',error=>errors.push(String(error)))
  page.on('console',m=>{if(/taxi/.test(m.text())) console.log('  console',m.text().slice(0,200))})
  await page.addInitScript(()=>sessionStorage.setItem('glol.portraitOk','1'))
  await page.goto(`${base}/?verify&mode=walk&play=solo${ownership?'&debug':''}`,{timeout:240000})
  const wait = (fn,arg,timeout = 240000)=>page.waitForFunction(fn,arg,{polling:200,timeout})
  await wait(()=>window.viewer?.walk?.active&&window.viewer.tour?.taxiMap&&!document.querySelector('.ld-veil:not([hidden])')&&(document.querySelector('#boot')?.hidden??true))
  await page.evaluate(()=>window.viewer.setRenderRange?.(1))
  const shot = name=>page.screenshot({path:`${out}/${name}.png`,timeout:240000})
  const probe = ()=>page.evaluate(()=>window.viewer.taxi.probe)
  // 软件渲染只有 1–2 FPS：自己按 0.05 s 推进，画面仍由正常循环画
  const run = (phase,seconds = 30)=>page.evaluate(([phase,seconds])=>{const t = window.viewer.taxi; let n = 0; while(t.phase!==phase&&n<seconds*20){t.tick(.05); n++} return [t.phase,n/20]},[phase,seconds])
  const advance = seconds=>page.evaluate(seconds=>{for(let n = 0;n<seconds*20;n++) window.viewer.taxi.tick(.05)},seconds)
  const step = text=>console.log(`${(performance.now()/1000).toFixed(0)}s ${text}`)

  // 王城是步行区：车停到外面的路边并带路；再换到十字街北的中山中路叫一次
  const far = await page.evaluate(async()=>{const v = window.viewer, ok = await v.taxi.hail(), p = v.taxi.probe; const nav = v.tour.nav.target?.name; v.taxi.cancel(); return {ok,gap:Math.hypot(p.car.x-v.walk.position.x,p.car.z-v.walk.position.z),nav}})
  step('从步行区叫车 '+JSON.stringify(far)); assert.equal(far.ok,true); assert.equal(far.nav,'龟龟打车上车点')
  await run('idle',30); assert.equal(await page.evaluate(()=>window.viewer.tour.nav.target),null)
  const money = await page.evaluate(()=>Object.values(localStorage).map(v=>Number(/"money":(\d+)/.exec(v)?.[1])).find(Number.isFinite)??200)
  if(touch) assert.equal(await page.evaluate(()=>window.viewer.taxi.hail()),true)
  else {await page.keyboard.press('KeyH'); await wait(()=>window.viewer.taxi.phase==='coming')}
  step('coming '+JSON.stringify(await probe()))
  await advance(5); await page.waitForTimeout(1500); await shot('1-coming')
  assert.equal((await run('waiting',40))[0],'waiting'); step('waiting '+JSON.stringify(await probe()))
  // 走到右后门旁
  const near = await page.evaluate(async()=>{const p = window.viewer.taxi.probe, c = Math.cos(p.yaw), n = Math.sin(p.yaw); const x = p.car.x+c*2.6, z = p.car.z-n*2.6
    if(Math.hypot(window.viewer.walk.footPosition.x-x,window.viewer.walk.footPosition.z-z)>3) window.viewer.walk.clampPosition({x,y:p.car.y+.1,z}); return true})
  assert.ok(near)
  await wait(()=>!document.querySelector('.tx-board').hidden)
  await shot('2-waiting')
  await page.locator('[data-taxi=board]').click({force:true})
  await wait(()=>window.viewer.taxi.phase!=='waiting')
  await page.evaluate(()=>{const t = window.viewer.taxi; for(let n = 0;n<400&&!(t.phase==='boarding'&&t.probe.door>.9);n++) t.tick(.05); window.viewer.draw?.()}); await shot('3-boarding')
  assert.equal((await run('picking'))[0],'picking')
  await wait(()=>document.querySelector('.atlas.show[data-taxi]'))
  assert.ok(await page.locator('[data-taxi=go]').isDisabled())
  const box = await page.locator('.atlas canvas').boundingBox()
  await page.mouse.click(box.x+box.width*.68,box.y+box.height*.4)
  await wait(()=>!document.querySelector('[data-taxi=go]').disabled); await page.waitForTimeout(600); await shot('4-map')
  step('order '+await page.locator('.tx-order').innerText())
  await page.locator('[data-taxi=go]').click()
  const before = await page.evaluate(()=>({...window.viewer.walk.position}))
  await advance(1.4); await page.waitForTimeout(1200); await shot('5-depart')
  await run('transit'); await page.waitForTimeout(900); await shot('6-transit')
  await wait(()=>['arriving','alighting','leaving','idle'].includes(window.viewer.taxi.phase)&&!document.querySelector('.tx-transit'))
  const arrived = await probe(); step('arrived '+JSON.stringify(arrived))
  if(arrived.phase==='arriving') {await advance(1.2); await shot('7-arriving')}
  await run('alighting'); await advance(1.3); await page.waitForTimeout(1200); await shot('8-alighting')
  assert.equal((await run('leaving'))[0],'leaving'); await page.waitForTimeout(2500); await shot('9-leaving')
  const after = await page.evaluate(()=>({...window.viewer.walk.position,flag:document.body.dataset.taxiRide??'',money:Object.values(localStorage).map(v=>Number(/"money":(\d+)/.exec(v)?.[1])).find(Number.isFinite)??null}))
  const t = arrived.target
  step(JSON.stringify({before,after,money,target:t}))
  assert.equal(after.money,money-t.fare,'到站扣费不对')
  assert.equal(after.flag,''); assert.ok(Math.hypot(after.x-t.x,after.z-t.z)<30,'下车点离目的地太远'); assert.ok(Math.hypot(after.x-before.x,after.z-before.z)>150)
  await run('idle',20); assert.equal((await probe()).phase,'idle')
  assert.deepEqual(errors,[])
  if(ownership) assert.deepEqual(await page.evaluate(()=>window.__glolOwnership.violations()),[],'越权写入')
  console.log('PASS taxi ride')
} finally {await browser.close()}
