// IDOK-610: on a phone, the thumb stick must walk into, around and back out of both underground malls.
// Usage: CHROMIUM=/usr/bin/chromium node scripts/verify-indoor-touch.mjs [--out dir] [--only szj|xxg]
import {browserOptions} from './qa-browser.mjs'
import assert from 'node:assert/strict'
import {mkdir} from 'node:fs/promises'
import {chromium} from 'playwright'
import {preview} from 'vite'
import {telemetryPreview} from './telemetry-preview.mjs'

const arg = name => { const i = process.argv.indexOf(name); return i < 0 ? undefined : process.argv[i + 1] }
const out = arg('--out') ?? 'captures/indoor-touch'
const only = arg('--only')
await mkdir(out, {recursive: true})

// A street spot a few metres outside one mouth of each mall, facing down the stairs.
const SITES = [
  {id: 'szj', x: -879.7502 + 43 + 5 * Math.sin(Math.PI / 4), z: -169.626 - 23 - 5 * Math.cos(Math.PI / 4), yaw: Math.PI - Math.PI / 4},
  {id: 'xxg'},
].filter(s => !only || s.id === only)

const site = await preview({root: 'web', configFile: 'web/vite.config.ts', plugins: [telemetryPreview], preview: {host: '127.0.0.1', port: 0}})
const base = 'http://127.0.0.1:' + site.httpServer.address().port
let browser
try {
  browser = await chromium.launch(browserOptions())
  for (const s of SITES) {
    const page = await browser.newPage({viewport: {width: 844, height: 390}, hasTouch: true, isMobile: true})
    page.setDefaultTimeout(60000)
    page.on('pageerror', error => console.error('page error:', error.message))
    const cdp = await page.context().newCDPSession(page)
    const touch = (type, points) => cdp.send('Input.dispatchTouchEvent', {type, touchPoints: points})
    await page.goto(`${base}/?verify&mode=walk&flow=0&${s.id}`, {waitUntil: 'domcontentloaded'})
    await page.waitForFunction(() => window.viewer?.walk?.active, null, {timeout: 180000})
    await page.waitForFunction(id => window.viewer[id]?.getState().state === 'idle', s.id, {timeout: 120000})
    await page.waitForFunction(() => !document.body.hasAttribute('data-home'), null, {timeout: 120000})
    await page.evaluate(() => window.viewer.setRenderRange(1))
    const spot = s.x !== undefined ? s : await page.evaluate(() => {
      const c = Math.cos, a = Math.atan2(-.938, -.346), yaw = a
      const p = {x: -845 + -22 * .938 + 26.5 * -.346, z: 232 + -22 * .346 + 26.5 * .938}
      return {x: p.x + Math.sin(yaw) * 5, z: p.z + c(yaw) * 5, yaw}
    })
    await page.evaluate(p => window.viewer.walkTo(p.x, p.z, p.yaw, 'verify'), spot)
    const state = () => page.evaluate(id => {
      const st = window.viewer[id].getState(), p = window.viewer.walk.position
      return {indoor: st.isIndoor, player: st.player, foot: {x: p.x, y: p.y - .85, z: p.z}, yaw: window.viewer.walk.yaw}
    }, s.id)
    const stick = await page.evaluate(() => {
      const r = document.querySelector('.joystick').getBoundingClientRect()
      return {x: r.x + r.width / 2, y: r.y + r.height / 2, r: r.width / 2}
    })
    const shot = name => page.screenshot({path: `${out}/${s.id}-${name}.png`, timeout: 60000})
    const push = (dx, dy, id = 1) => ({id, x: stick.x + dx * stick.r, y: stick.y + dy * stick.r})
    const hold = async (dx, dy, until, ms) => {
      await touch('touchStart', [push(0, 0)]); await touch('touchMove', [push(dx, dy)])
      const end = Date.now() + ms
      let st = await state()
      while (Date.now() < end && !until(st)) { await page.waitForTimeout(150); st = await state() }
      await touch('touchEnd', [])
      return state()
    }
    console.log(s.id, 'street', JSON.stringify(await state()))
    await shot('1-street')
    let st = await hold(0, -.8, v => v.indoor, 300000)
    console.log(s.id, 'down', JSON.stringify(st)); await shot('2-swapped-in')
    assert(st.indoor, `${s.id}: never got in`)
    console.log(s.id, 'HUD', await page.evaluate(() => [...document.querySelectorAll('button,.joystick')].filter(b => b.checkVisibility() && b.getBoundingClientRect().width).map(b => b.className || b.textContent).join(' | ')))
    const p0 = st.player
    st = await hold(0, -.8, v => Math.hypot(v.player.x - p0.x, v.player.z - p0.z) > 4, 120000)
    const walked = Math.hypot(st.player.x - p0.x, st.player.z - p0.z)
    console.log(s.id, 'walked', walked.toFixed(2), JSON.stringify(st.player)); await shot('3-inside')
    assert(walked > 2, `${s.id}: the stick does not move the player indoors (${walked.toFixed(2)} m)`)
    // Stick and look fingers work together, and the stick finger never turns the view.
    const y0 = st.player.yaw
    await touch('touchStart', [push(0, 0)]); await touch('touchMove', [push(0, -.5)]); await page.waitForTimeout(600)
    assert(Math.abs((await state()).player.yaw - y0) < 1e-3, `${s.id}: the stick finger turned the view`)
    const look = x => [push(0, 0), {id: 2, x, y: 150}]
    await touch('touchStart', look(700)); await touch('touchMove', look(640)); await page.waitForTimeout(400)
    const y1 = (await state()).player.yaw
    assert(Math.abs(y1 - y0) > .1, `${s.id}: a second finger does not turn the view`)
    await touch('touchMove', look(700)); await touch('touchEnd', [])
    await page.waitForTimeout(300)
    // Back out the way we came: pull the stick until the street walker takes over, then up the stairs.
    st = await hold(0, .8, v => !v.indoor, 240000)
    console.log(s.id, 'out', JSON.stringify(st)); await shot('4-back-on-stairs')
    assert(!st.indoor, `${s.id}: cannot walk back out`)
    const y = st.foot.y
    st = await hold(0, .8, v => v.foot.y > y + 3.4, 300000)
    console.log(s.id, 'street again', JSON.stringify(st)); await shot('5-street-again')
    assert(st.foot.y > y + 3, `${s.id}: cannot climb back to the street`)
    // Taken away while underground (map teleport, shop, vehicle): the indoor view lets go and the stick walks the street.
    const walkIn = async () => {
      await page.evaluate(p => window.viewer.walkTo(p.x, p.z, p.yaw, 'verify'), spot)
      assert((await hold(0, -.8, v => v.indoor, 300000)).indoor, `${s.id}: never got in again`)
    }
    await walkIn()
    await page.evaluate(p => window.viewer.walkTo(p.x, p.z, p.yaw, 'verify'), spot)
    await page.waitForTimeout(1500)
    st = await state()
    assert(!st.indoor, `${s.id}: still indoors after a teleport`)
    const from = st.foot
    st = await hold(0, .8, v => Math.hypot(v.foot.x - from.x, v.foot.z - from.z) > 1.5, 90000)
    console.log(s.id, 'teleported out', JSON.stringify(st)); await shot('6-teleported')
    assert(Math.hypot(st.foot.x - from.x, st.foot.z - from.z) > 1, `${s.id}: cannot walk after a teleport`)
    // 复位 leaves too.
    await walkIn()
    await shot('7-before-unstuck')
    await page.locator('.btn-unstuck').tap()
    await page.waitForFunction(id => !window.viewer[id].getState().isIndoor, s.id, {timeout: 60000})
    await page.waitForTimeout(1500)
    console.log(s.id, 'unstuck', JSON.stringify(await state())); await shot('8-unstuck')
    assert(await page.evaluate(() => !document.body.dataset.szjActive && !document.body.dataset.xxgActive))
    await page.close()
  }
  console.log('verify-indoor-touch: OK')
} finally {
  await browser?.close()
  await new Promise(done => site.httpServer.close(done))
}
