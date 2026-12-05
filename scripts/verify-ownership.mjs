// 状态所有权验收（IDOK-929）：`?debug` 下走一段、开一段车、摔倒并爬起、送一单米粉外卖，
// 结束时 window.__glolOwnership.violations() 必须为空。
// 先构建（需私有覆盖层），再 `CHROMIUM=/usr/bin/chromium node scripts/verify-ownership.mjs`；
// QA_DIST=<dist 目录> 可指定别的构建产物。
import assert from 'node:assert/strict'
import {resolve} from 'node:path'
import {chromium} from 'playwright'
import {preview} from 'vite'
import {browserOptions} from './qa-browser.mjs'

const ROOT = resolve(import.meta.dirname, '..')
const server = await preview({
  ...(process.env.QA_DIST && {build: {outDir: resolve(process.env.QA_DIST)}}),
  root: resolve(ROOT, 'web'),
  configFile: resolve(ROOT, 'web/vite.config.ts'),
  preview: {host: '127.0.0.1', port: 0},
})
const base = `http://127.0.0.1:${server.httpServer.address().port}`
const step = text => console.log(`${(performance.now() / 1000).toFixed(0)}s ${text}`)
let browser
try {
  browser = await chromium.launch(browserOptions(true))
  const ctx = await browser.newContext({viewport: {width: 1280, height: 720}})
  await ctx.route('**/api/t', route => route.fulfill({status: 204}))
  await ctx.route('**/api/helicopter', route => route.fulfill({status: 200, contentType: 'application/json',
    body: JSON.stringify({code: 'OK', now: Date.now(), state: 'idle', mine: null, ahead: 0, eta: 0, flight: null})}))
  const page = await ctx.newPage(), errors = []
  page.setDefaultTimeout(240000)
  page.on('pageerror', error => errors.push(String(error)))
  page.on('console', msg => { if (msg.text().startsWith('[ownership]')) console.log('  ' + msg.text().split('\n')[0]) })
  await page.goto(`${base}/?verify&debug&solo=1&mode=walk&flow=0`, {timeout: 240000})
  const wait = (fn, arg, timeout = 240000) => page.waitForFunction(fn, arg, {polling: 100, timeout})
  await wait(() => window.viewer?.walk?.active && window.viewer.game && window.__glolOwnership && !document.querySelector('.ld-veil:not([hidden])'))
  await page.evaluate(() => window.viewer.setRenderRange?.(1))
  const violations = () => page.evaluate(() => window.__glolOwnership.violations())
  const pos = () => page.evaluate(() => ({...window.viewer.walk.position}))
  // SwiftShader 只有 1–2 FPS：手动单步推进角色，画面仍由正常循环画。
  const tick = seconds => page.evaluate(seconds => { for (let n = 0; n < seconds * 20; n++) window.viewer.walk.tick(.05) }, seconds)

  // 1. 步行
  await page.evaluate(() => window.viewer.game.save.reset(200))
  const start = await pos()
  await page.keyboard.down('KeyW'); await tick(3); await page.keyboard.up('KeyW')
  const walked = await pos()
  step(`walk ${Math.hypot(walked.x - start.x, walked.z - start.z).toFixed(1)} m`)
  assert.ok(Math.hypot(walked.x - start.x, walked.z - start.z) > 1, 'walk did not move')

  // 2. 开车：找最近的停放汽车，上车、开几秒、下车
  const car = await page.evaluate(() => window.viewer.walk.parked('car').sort((a, b) => Math.hypot(a[0] + 572, a[2] + 92) - Math.hypot(b[0] + 572, b[2] + 92))[0])
  assert.ok(car, 'no parked car')
  assert.ok(await page.evaluate(c => window.viewer.walkTo(c[0], c[2], 0, 'ownership-car'), car))
  await page.evaluate(() => document.querySelector('.spot-card.show .card-close')?.click())
  await wait(() => document.querySelector('.vehicle-action')?.dataset.interactAction === 'mount_vehicle', null, 30000)
  await page.keyboard.press('KeyF')
  await wait(() => window.viewer.walk.vehicle === 'car', null, 30000)
  const parkedAt = await pos()
  await page.keyboard.down('KeyW'); await tick(4); await page.keyboard.up('KeyW'); await tick(2)
  const drove = await pos()
  step(`drive ${Math.hypot(drove.x - parkedAt.x, drove.z - parkedAt.z).toFixed(1)} m`)
  for (let n = 0; n < 20 && await page.evaluate(() => window.viewer.walk.vehicle !== 'foot'); n++) {
    await page.evaluate(() => window.viewer.walk.shop.triggerInteract()); await tick(.5)
  }
  assert.equal(await page.evaluate(() => window.viewer.walk.vehicle), 'foot')

  // 3. 撞倒再爬起：walker 的同步接口以角色身份执行；执勤排队路径的单元测试见 web/src/state-owner.test.mjs
  await page.evaluate(() => window.viewer.walk.knockdown.trigger('vehicle_hit', {x: 1, z: 0}, .6))
  await tick(.2)
  assert.equal(await page.evaluate(() => window.viewer.walk.knockdown.isDown()), true, 'knockdown did not start')
  await page.evaluate(() => window.viewer.walk.knockdown.forceRise(true)); await tick(1)
  step('knockdown + rise')

  // 4. 送一单米粉外卖：接单 → 取餐 → 送达，钱包发赏金
  const money = await page.evaluate(() => window.viewer.game.getState().money)
  assert.equal((await page.evaluate(() => window.viewer.game.missions.start('noodle-01'))).ok, true)
  await page.evaluate(async () => { const t = window.viewer.game.getState().mission.target; await window.viewer.walkTo(t[0], t[1], 0, 'ownership-pickup') })
  await wait(() => window.viewer.game.getState().mission?.stepIndex === 1, null, 30000)
  await page.evaluate(async () => { const t = window.viewer.game.getState().mission.target; await window.viewer.walkTo(t[0], t[1], 0, 'ownership-deliver') })
  await wait(() => window.viewer.game.getState().mission === null, null, 30000)
  const paid = await page.evaluate(() => window.viewer.game.getState().money)
  step(`delivery paid ¥${paid - money}`)
  assert.ok(paid > money, 'delivery paid nothing')

  const found = await violations()
  console.log(JSON.stringify(found, null, 1))
  assert.deepEqual(found, [], 'ownership violations')
  assert.deepEqual(errors, [])
  console.log('PASS ownership walk + drive + knockdown + delivery')
} finally {
  await browser?.close()
  await new Promise(done => server.httpServer.close(done))
}
