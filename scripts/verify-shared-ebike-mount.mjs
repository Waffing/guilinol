// IDOK-449 acceptance: the shared e-bike mount must become observable in `walk.ebike.state` promptly,
// on 3 consecutive mounts: in the very key event that charges the fee. Wall-clock time is only printed, because
// it also contains key delivery and software-rendered frames, which vary with machine load.
//
//   node scripts/verify-shared-ebike-mount.mjs
//   GLOL_CPU_THROTTLE=4 node scripts/verify-shared-ebike-mount.mjs
//
// QA_DIST points at an existing build (e.g. a dist produced with the private module overlay); when it
// is unset the script previews `web/` directly, which is only useful for local debugging.
import assert from 'node:assert/strict'
import {resolve} from 'node:path'
import {chromium} from 'playwright'
import {preview} from 'vite'
import {applyCpuThrottle, browserOptions} from './qa-browser.mjs'

const ROOT = resolve(import.meta.dirname, '..')
const ROUNDS = Number(process.env.MOUNT_ROUNDS ?? 3)

const throttle = Math.max(1, Number(process.env.GLOL_CPU_THROTTLE ?? 1) || 1)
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
  const deadline = lastChange + 240000 * throttle
  while (performance.now() < deadline) {
    const state = await page.evaluate(() => {
      const viewer = window.viewer
      return {walking: Boolean(viewer?.walk?.active), game: Boolean(viewer?.game), tour: Boolean(viewer?.tour?.goTo),
        loaded: viewer?.stats?.loaded ?? 0}
    })
    if (state.walking && state.game && state.tour && state.loaded >= 6) return
    const progress = JSON.stringify(state)
    if (progress !== lastProgress) {lastChange = performance.now(); lastProgress = progress}
    if (performance.now() - lastChange > 90000 * throttle) break
    await page.waitForTimeout(500)
  }
  throw Error(`walk startup stalled: ${lastProgress}`)
}

const results = []
try {
  browser = await chromium.launch(browserOptions(true))
  const ctx = await browser.newContext({viewport: {width: 1280, height: 720}})
  await ctx.route('**/api/t', r => r.fulfill({status: 204}))
  // vite preview serves no Functions; the helicopter runtime polls its queue every 2.5s in solo mode.
  await ctx.route('**/api/helicopter', r => r.fulfill({status: 200, contentType: 'application/json',
    body: JSON.stringify({code: 'OK', now: Date.now(), state: 'idle', mine: null, ahead: 0, eta: 0, flight: null})}))
  const page = await ctx.newPage()
  const errors = []
  page.on('pageerror', e => errors.push(`pageerror: ${e.message}`))
  await page.route('**/favicon.ico', r => r.fulfill({status: 204}))
  await page.goto(`${baseUrl}/?verify&solo=1&mode=walk&flow=0`)
  await waitForWalkReady(page)
  await page.evaluate(() => window.viewer.game.save.reset(200))
  // Throttle only after the world is up: this test is about the mount, not about boot time.
  await applyCpuThrottle(page)

  let expectedMoney = 200
  for (let round = 1; round <= ROUNDS; round++) {
    const target = await page.evaluate(() => {
      const list = window.viewer.walk.parked('bike')
      if (!list.length) return null
      list.sort((a, b) => Math.hypot(a[0] + 539, a[2] + 95) - Math.hypot(b[0] + 539, b[2] + 95))
      return list[0]
    })
    assert.ok(target, 'no parked shared e-bike to mount')

    let promptReady = false
    let lastDump = null
    for (let attempt = 0; attempt < 5 && !promptReady; attempt++) {
      assert(await page.evaluate(([b, r]) => window.viewer.walkTo(b[0], b[2], 0, `e2e-mount-bike-${r}`), [target, round]))
      // The prompt on screen can still be the one from before the last dismount: let a scan run first.
      await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))))
      // Landing on a landmark opens a spot card, and an open overlay blocks the [F] arbiter.
      await page.evaluate(() => document.querySelector('.spot-card.show .card-close')?.click())
      try {
        await page.waitForFunction(() => document.querySelector('.vehicle-action')?.dataset.interactAction === 'mount_vehicle', null, {timeout: 4000})
        promptReady = true
      } catch {
        lastDump = await page.evaluate(() => {
          const el = document.querySelector('.vehicle-action')
          const d = window.viewer.walk.getInteractDecision?.()
          const p = window.viewer.walk.position
          return {
            pos: [Math.round(p.x), Math.round(p.z)], vehicle: window.viewer.walk.vehicle,
            action: el?.dataset.interactAction ?? null, hidden: el?.hidden ?? null, text: el?.textContent ?? null,
            decision: d ? {priority: d.priority, action: d.action, label: d.label} : null,
            parkedNear: window.viewer.walk.parked('bike')
              .map(b => Math.round(Math.hypot(b[0] - p.x, b[2] - p.z))).sort((a, b) => a - b).slice(0, 3),
          }
        })
      }
    }
    assert.ok(promptReady, `round ${round}: shared e-bike mount prompt never appeared ${JSON.stringify(lastDump)}`)

    const before = await page.evaluate(() => window.viewer.game.getState().money)
    await page.evaluate(() => {
      window.__mountKey = null
      // Registered after the game's own listener on the same target, so this runs in the same dispatch, right after it.
      window.addEventListener('keydown', e => {
        if (e.code !== 'KeyF') return
        window.__mountKey = {riding: window.viewer.walk.vehicle === 'bike' && window.viewer.walk.ebike.state !== null, money: window.viewer.game.getState().money}
      }, {once: true})
    })
    // Software rendering links world shaders for many seconds around a first landing, so the page may answer late;
    // the same-event record above is the assertion.
    // waitForFunction polls on rAF by default, so it sees nothing while the browser holds frames back.
    const pressedAt = Date.now()
    await page.keyboard.press('KeyF')
    let mounted = false
    let mountDump = null
    try {
      await page.waitForFunction(() => window.viewer.walk.vehicle === 'bike' && window.viewer.walk.ebike.state !== null, null, {timeout: 60000, polling: 100})
      mounted = true
    } catch {
      mountDump = await page.evaluate(() => ({
        vehicle: window.viewer.walk.vehicle,
        ebikeState: window.viewer.walk.ebike.state === null ? null : 'present',
        flow: window.viewer.walk.probe?.().twoWheelFlow ?? null,
        money: window.viewer.game.getState().money,
        action: document.querySelector('.vehicle-action')?.dataset.interactAction ?? null,
        text: document.querySelector('.vehicle-action')?.textContent ?? null,
      }))
    }
    assert.deepEqual(errors, [], `round ${round}: page errors ${errors.join('; ')}`)
    assert.ok(mounted, `round ${round}: riding state not observable after F ${JSON.stringify(mountDump)}`)
    const mountMs = Date.now() - pressedAt
    assert.deepEqual(await page.evaluate(() => window.__mountKey), {riding: true, money: before - 2},
      `round ${round}: the key press that charges must publish the ride`)

    const fee = await page.evaluate(() => window.viewer.game.getState().money) - before
    assert.equal(fee, -2, `round ${round}: mounting a shared e-bike must charge exactly ¥2`)
    expectedMoney = before + fee
    results.push({round, mountMs, fee})
    console.log(`PASS shared-ebike mount ${round}/${ROUNDS}`, JSON.stringify({mountMs, fee}))

    // Dismount so the next round starts from foot. The arbiter may still be busy right after mounting,
    // so retry until the walker is back on foot.
    let dismounted = false
    for (let attempt = 0; attempt < 20 && !dismounted; attempt++) {
      // Only while still riding: a second press would board again.
      await page.evaluate(() => {if (window.viewer.walk.vehicle === 'bike') window.viewer.walk.shop.triggerInteract()})
      try {
        await page.waitForFunction(() => window.viewer.walk.vehicle === 'foot', null, {timeout: 2000, polling: 100})
        dismounted = true
      } catch {}
    }
    assert.ok(dismounted, `round ${round}: could not dismount the shared e-bike`)
  }

  // Deterministic, frame-rate independent: everything below happens in one page turn, so no tick runs in
  // between. Paying and riding must go together on every press, including right after getting off.
  let turn = null
  for (let attempt = 0; attempt < 5 && !turn?.presses[0].riding; attempt++) {
    const spot = await page.evaluate(() => window.viewer.walk.parked('bike')
      .sort((a, b) => Math.hypot(a[0] + 539, a[2] + 95) - Math.hypot(b[0] + 539, b[2] + 95))[0])
    assert(await page.evaluate(([b, n]) => window.viewer.walkTo(b[0], b[2], 0, `e2e-turn-${n}`), [spot, attempt]))
    // The prompt on screen can still be the one from before the last dismount: let a scan run first.
    await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))))
    await page.evaluate(() => document.querySelector('.spot-card.show .card-close')?.click())
    try {
      await page.waitForFunction(() => document.querySelector('.vehicle-action')?.dataset.interactAction === 'mount_vehicle', null, {timeout: 15000, polling: 100})
    } catch {continue}
    turn = await page.evaluate(() => {
      const {walk, game} = window.viewer, presses = []
      for (let n = 0; n < 4; n++) {
        const money = game.getState().money
        let error = null
        try {walk.shop.triggerInteract()} catch (e) {error = e.message}
        presses.push({vehicle: walk.vehicle, riding: walk.vehicle === 'bike' && walk.ebike.state !== null,
          state: walk.ebike.state !== null, paid: money - game.getState().money, error})
      }
      return {presses}
    })
    // Check every attempt: a retry must not hide a press that charged without a ride.
    for (const [n, press] of turn.presses.entries()) {
      assert.equal(press.error, null, `press ${n + 1} threw`)
      assert.equal(press.state, press.vehicle === 'bike', `press ${n + 1}: riding state must follow the vehicle`)
      if (press.paid) assert.ok(press.riding, `press ${n + 1} charged ¥${press.paid} without a ride`)
    }
  }
  console.log('same-turn presses', JSON.stringify(turn))
  assert.ok(turn?.presses[0].riding, 'the press that charges must publish the ride in the same turn')
  assert.equal(turn.presses[0].paid, 2)

  assert.equal(expectedMoney, 200 - ROUNDS * 2, `each shared e-bike mount must charge ¥2 (${ROUNDS} mounts)`)
  assert.deepEqual(errors, [], `page errors: ${errors.join('; ')}`)
  console.log(`ALL ${ROUNDS} SHARED-E-BIKE MOUNT ROUNDS PASSED`, JSON.stringify({
    throttle, mounts: results,
  }))
} finally {
  await browser?.close()
  server.httpServer.close()
}
