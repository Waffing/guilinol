// IDOK-593: 试驾途中复位，试驾车留在原地还能再骑；走远或普通传送仍会收车。需先 vite build，public/world 就位。
import assert from 'node:assert/strict'
import {mkdir} from 'node:fs/promises'
import {chromium} from 'playwright'
import {preview} from 'vite'
import {browserOptions} from './qa-browser.mjs'

const out = process.env.CAPTURE_DIR ?? 'captures/unstuck-test-ride'
await mkdir(out, {recursive: true})
const server = await preview({root: 'web', configFile: 'web/vite.config.ts', preview: {host: '127.0.0.1', port: 0}})
let browser
try {
  browser = await chromium.launch({...browserOptions(), args: [...browserOptions().args, '--disable-dev-shm-usage']})
  const page = await browser.newPage({viewport: {width: 800, height: 450}})
  // The 90 s trial runs on wall-clock time; slow it so a loaded host cannot expire the trial mid-check.
  await page.addInitScript(() => { const real = Date.now.bind(Date), zero = real(); Date.now = () => zero + (real() - zero) / 10 })
  await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/?verify&solo=1&mode=walk&time=10.5&flow=0&radius=480`)
  await page.waitForFunction(() => window.viewer?.walk?.active && window.viewer.walk.parked('bike').length, null, {timeout: 180000})
  const key = (code, down) => page.evaluate(([code, down]) => window.dispatchEvent(new KeyboardEvent(down ? 'keydown' : 'keyup', {code, key: code.slice(3).toLowerCase(), bubbles: true})), [code, down])
  const tick = frames => page.evaluate(n => { for (let i = 0; i < n; i++) window.viewer.walk.tick(1 / 60) }, frames)
  const here = () => page.evaluate(() => window.viewer.walk.position.toArray())
  const trialBikes = () => page.evaluate(p => window.viewer.walk.parked('bike').filter(b => Math.hypot(b[0] - p[0], b[2] - p[2]) < 4).length, origin)
  const gap = (a, b) => Math.hypot(a[0] - b[0], a[2] - b[2])
  let origin = [0, 0, 0], trialStart = 0
  async function start() {
    assert(await page.evaluate(() => window.viewer.walkTo(-782.25, -150.73, 1.3391, 'qa-test-ride')))
    trialStart = Date.now()
    const started = await page.evaluate(() => window.viewer.walk.garage.startTestRide('shop_shizijie_ebike', 'xiangshan_gt'))
    assert(started.ok, JSON.stringify(started))
    await tick(60)
    assert.equal(await page.evaluate(() => window.viewer.walk.vehicle), 'bike')
    // Riding is blocked until nearby collision has streamed in, which is slow on a software renderer.
    await page.waitForFunction(() => { window.viewer.walk.tick(1 / 60); return window.viewer.walk.obstacle !== 'streaming' }, null, {timeout: 80000, polling: 500})
  }
  async function reset() {
    const seen = await page.evaluate(() => window.viewer.walk.spawns.length)
    await key('KeyR', true); await key('KeyR', false); await page.waitForTimeout(300)
    await key('KeyR', true); await key('KeyR', false)
    await page.waitForFunction(n => window.viewer.walk.active && window.viewer.walk.spawns.slice(n).some(s => s.reason === 'unstuck'), seen, {timeout: 90000})
    await page.waitForFunction(() => window.viewer.walk.vehicle === 'foot')
    await page.waitForFunction(() => !document.querySelector('.ld-veil'), null, {timeout: 60000})
    await tick(30)
  }

  // 1. 骑出 15 m 以上再复位：车还在原地，试驾没结束
  await start()
  const shop = await here()
  await key('KeyW', true)
  for (let i = 0; i < 40 && gap(await here(), shop) < 22; i++) await tick(15)
  await key('KeyW', false); await key('KeyS', true); await tick(60); await key('KeyS', false); await tick(30)
  origin = await here()
  const rode = gap(origin, shop)
  assert(rode > 15, `only rode ${rode.toFixed(1)} m`)
  const before = await trialBikes()
  await page.screenshot({path: `${out}/before.png`})
  await reset()
  const kept = await trialBikes()
  await page.screenshot({path: `${out}/after.png`})
  console.log('reset', rode.toFixed(1), 'm from shop: bikes', before, '->', kept, 'player moved', gap(await here(), origin).toFixed(1), 'trial age', ((Date.now() - trialStart) / 1000).toFixed(0) + 's', 'nearest bike', (await page.evaluate(p => Math.min(...window.viewer.walk.parked('bike').map(b => Math.hypot(b[0] - p[0], b[2] - p[2]))), origin)).toFixed(1) + 'm')
  assert.equal(kept, before + 1, 'test-ride bike disappeared after reset')

  // 2. 走回车旁按 F 还能接着骑
  // The prompt can lag the cover on a slow renderer, and mounting is refused until then.
  const prompt = page.waitForFunction(() => { window.viewer.walk.tick(1 / 60); const b = document.querySelector('.vehicle-action'); return b && !b.hidden && b.textContent.includes('骑') }, null, {timeout: 60000, polling: 500})
  await prompt.catch(async error => { console.log(await page.evaluate(() => document.querySelector('.vehicle-action')?.outerHTML)); throw error })
  await key('KeyF', true); await tick(3); await key('KeyF', false); await tick(90)
  console.log('remount', JSON.stringify(await page.evaluate(() => ({vehicle: window.viewer.walk.vehicle, toast: document.querySelector('.toast')?.textContent, decision: window.viewer.walk.shop?.getInteractDecision?.()}))).slice(0, 500))
  assert.equal(await page.evaluate(() => window.viewer.walk.vehicle), 'bike', 'cannot remount after reset')
  assert.equal(await trialBikes(), before)

  // 3. 普通传送仍会结束试驾、收车
  origin = await here()
  assert(await page.evaluate(() => window.viewer.walkTo(-782.25, -150.73, 0, 'qa-teleport')))
  await tick(30)
  assert.equal(await trialBikes(), before, 'teleport left the test-ride bike behind')

  // 4. 复位后走到 15 m 外，试驾结束、车被收走
  await start()
  origin = await here()
  const base = await trialBikes()
  await reset()
  assert.equal(await trialBikes(), base + 1)
  await page.evaluate(() => window.viewer.walk.drive(1, 0, true))
  for (let i = 0; i < 60 && gap(await here(), origin) < 17; i++) await tick(15)
  await page.evaluate(() => window.viewer.walk.drive(0, 0, false))
  const walked = gap(await here(), origin)
  console.log('walked away', walked.toFixed(1), 'm: bikes', await trialBikes(), 'base', base)
  assert(walked > 15, `could only walk ${walked.toFixed(1)} m`)
  await tick(5)
  assert.equal(await trialBikes(), base, 'abandoned test-ride bike was not returned')
  console.log('PASS')
} finally {
  await browser?.close()
  await new Promise(resolve => server.httpServer.close(resolve))
}
