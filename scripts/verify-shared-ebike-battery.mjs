// IDOK-717 acceptance: a shared e-bike ridden flat must not come back through the hail, and a drained one
// must never cost ¥2. Flow: pay ¥2 → ride to 0% → get off → press F at the same bike (no fee, stays on foot)
// → hail → mount the delivered bike (¥2, battery usable).
//
//   QA_DIST=<dist built with the private overlay> node scripts/verify-shared-ebike-battery.mjs
//   BASELINE=1 ...   only report what happens (for the "before" capture on an unfixed build)
//
// Screenshots go to SHARED_BATTERY_OUT (default ../captures-idok717).
import assert from 'node:assert/strict'
import {mkdir} from 'node:fs/promises'
import {resolve} from 'node:path'
import {chromium} from 'playwright'
import {preview} from 'vite'
import {browserOptions} from './qa-browser.mjs'

const ROOT = resolve(import.meta.dirname, '..')
const OUT = resolve(process.env.SHARED_BATTERY_OUT ?? resolve(ROOT, '../captures-idok717'))
const BASELINE = process.env.BASELINE === '1'
await mkdir(OUT, {recursive: true})

const server = await preview({
  ...(process.env.QA_DIST && {build: {outDir: resolve(process.env.QA_DIST)}}),
  root: resolve(ROOT, 'web'),
  configFile: resolve(ROOT, 'web/vite.config.ts'),
  preview: {host: '127.0.0.1', port: 0},
})
const baseUrl = `http://127.0.0.1:${server.httpServer.address().port}`
let browser

async function waitForWalkReady(page) {
  let lastProgress, lastChange = performance.now()
  const deadline = lastChange + 600000
  while (performance.now() < deadline) {
    const state = await page.evaluate(() => {
      const viewer = window.viewer
      return {walking: Boolean(viewer?.walk?.active), game: Boolean(viewer?.game), tour: Boolean(viewer?.tour?.goTo),
        loaded: viewer?.stats?.loaded ?? 0}
    })
    if (state.walking && state.game && state.tour && state.loaded >= 6) return
    const progress = JSON.stringify(state)
    if (progress !== lastProgress) {lastChange = performance.now(); lastProgress = progress}
    if (performance.now() - lastChange > 240000) break
    await page.waitForTimeout(500)
  }
  throw Error(`walk startup stalled: ${lastProgress}`)
}

// Software rendering can hold frames back for many seconds on a loaded host; a missing picture is not a failure.
async function shot(page, name) {
  try {await page.screenshot({path: resolve(OUT, name), timeout: 180000})} catch (e) {console.warn(`screenshot ${name}: ${e.message}`)}
}

const nextFrames = page => page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))))

async function walkToBike(page, bike, label) {
  for (let attempt = 0; attempt < 5; attempt++) {
    assert(await page.evaluate(([b, l]) => window.viewer.walkTo(b[0], b[2], 0, l), [bike, `${label}-${attempt}`]))
    await nextFrames(page)
    await page.evaluate(() => document.querySelector('.spot-card.show .card-close')?.click())
    try {
      await page.waitForFunction(() => document.querySelector('.vehicle-action')?.dataset.interactAction === 'mount_vehicle',
        null, {timeout: 15000, polling: 100})
      return
    } catch {}
  }
  throw Error(`${label}: mount prompt never appeared`)
}

async function mount(page) {
  await page.evaluate(() => window.viewer.walk.shop.triggerInteract())
  await page.waitForFunction(() => window.viewer.walk.vehicle === 'bike' && window.viewer.walk.ebike.state !== null,
    null, {timeout: 60000, polling: 100})
}

async function dismount(page) {
  for (let attempt = 0; attempt < 20; attempt++) {
    await page.evaluate(() => {if (window.viewer.walk.vehicle === 'bike') window.viewer.walk.shop.triggerInteract()})
    try {
      await page.waitForFunction(() => window.viewer.walk.vehicle === 'foot', null, {timeout: 2000, polling: 100})
      return
    } catch {}
  }
  throw Error('could not get off the shared e-bike')
}

const report = {}
try {
  browser = await chromium.launch(browserOptions(true))
  const ctx = await browser.newContext({viewport: {width: 1280, height: 720}})
  await ctx.route('**/api/t', r => r.fulfill({status: 204}))
  await ctx.route('**/api/helicopter', r => r.fulfill({status: 200, contentType: 'application/json',
    body: JSON.stringify({code: 'OK', now: Date.now(), state: 'idle', mine: null, ahead: 0, eta: 0, flight: null})}))
  const page = await ctx.newPage()
  const errors = []
  page.on('pageerror', e => errors.push(`pageerror: ${e.message}`))
  await page.route('**/favicon.ico', r => r.fulfill({status: 204}))
  await page.goto(`${baseUrl}/?verify&solo=1&mode=walk&flow=0&time=10.5`)
  await waitForWalkReady(page)
  await page.evaluate(() => {window.viewer.game.save.reset(200); window.viewer.setRenderRange?.(1)})
  const money = () => page.evaluate(() => window.viewer.game.getState().money)

  // 1. Pay ¥2, ride the bike flat, get off.
  const first = await page.evaluate(() => window.viewer.walk.parked('bike')
    .sort((a, b) => Math.hypot(a[0] + 539, a[2] + 95) - Math.hypot(b[0] + 539, b[2] + 95))[0])
  assert.ok(first, 'no parked shared e-bike')
  await walkToBike(page, first, 'e2e-717-first')
  await mount(page)
  assert.equal(await money(), 198, 'the first unlock costs ¥2')
  await page.evaluate(() => {
    const {walk} = window.viewer
    walk.ebike.setBattery(0)
    for (let i = 0; i < 6; i++) walk.tick(1 / 60)
  })
  await nextFrames(page)
  report.drained = await page.evaluate(() => window.viewer.walk.ebike.state?.battery ?? null)
  await shot(page, '01-ridden-flat.png')
  await dismount(page)
  const flat = await page.evaluate(() => {
    const p = window.viewer.walk.position
    return window.viewer.walk.parked('bike').sort((a, b) => Math.hypot(a[0] - p.x, a[2] - p.z) - Math.hypot(b[0] - p.x, b[2] - p.z))[0]
  })

  // 2. Press F again at the drained bike.
  await walkToBike(page, flat, 'e2e-717-again')
  const again = await page.evaluate(() => {
    const {walk, game} = window.viewer
    const before = game.getState().money
    walk.shop.triggerInteract()
    return {paid: before - game.getState().money, vehicle: walk.vehicle, battery: walk.ebike.state?.battery ?? null}
  })
  await nextFrames(page)
  again.toast = await page.evaluate(() => document.querySelector('.toast')?.textContent ?? '')
  report.again = again
  await shot(page, '02-unlock-drained.png')
  if (again.vehicle === 'bike') await dismount(page)

  // 3. Hail, then mount the delivered bike.
  const beforeHail = await page.evaluate(() => window.viewer.walk.parked('bike').map(b => b.map(v => Math.round(v * 10))))
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('walk:hail')))
  await nextFrames(page)
  const delivered = await page.evaluate(seen => {
    const known = new Set(seen.map(b => `${b[0]},${b[2]}`))
    const p = window.viewer.walk.position
    return window.viewer.walk.parked('bike')
      .filter(b => !known.has(`${Math.round(b[0] * 10)},${Math.round(b[2] * 10)}`))
      .sort((a, b) => Math.hypot(a[0] - p.x, a[2] - p.z) - Math.hypot(b[0] - p.x, b[2] - p.z))[0] ?? null
  }, beforeHail)
  assert.ok(delivered, 'the hail delivered no bike')
  // The flat bike is no longer where it was left: the hail took it.
  report.deliveredFromFlatBike = await page.evaluate(f => !window.viewer.walk.parked('bike')
    .some(b => Math.hypot(b[0] - f[0], b[2] - f[2]) < .3), flat)
  await walkToBike(page, delivered, 'e2e-717-hailed')
  const beforeMount = await money()
  await mount(page)
  await page.evaluate(() => {for (let i = 0; i < 6; i++) window.viewer.walk.tick(1 / 60)})
  await nextFrames(page)
  report.hailed = await page.evaluate(() => ({battery: window.viewer.walk.ebike.state?.battery ?? null}))
  report.hailed.paid = beforeMount - await money()
  await shot(page, '03-hailed-bike.png')
  report.errors = errors
  console.log('IDOK-717 report', JSON.stringify(report))

  if (!BASELINE) {
    assert.equal(report.drained, 0)
    assert.equal(again.paid, 0, 'a drained shared e-bike must not cost ¥2')
    assert.equal(again.vehicle, 'foot', 'a drained shared e-bike must not be unlocked')
    assert.match(again.toast, /没电了/)
    assert.equal(report.deliveredFromFlatBike, false, 'the hail must not bring back the bike just ridden flat')
    assert.ok(report.hailed.battery >= 30, `the hailed bike must have a usable battery, got ${report.hailed.battery}`)
    assert.equal(report.hailed.paid, 2)
    assert.deepEqual(errors, [])
    console.log('IDOK-717 SHARED E-BIKE BATTERY PASSED')
  }
} finally {
  await browser?.close()
  server.httpServer.close()
}
