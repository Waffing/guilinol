// IDOK-677: desktop duty keys Q / E / F in a real browser, in solo mode (where the shop overlay is mounted).
// Needs a running build: `npx vite preview web --config web/vite.config.ts --port 5677`.
// Run: DUTY_ORIGIN=http://127.0.0.1:5677 node scripts/verify-duty-keys.mjs
import assert from 'node:assert/strict'
import {mkdir} from 'node:fs/promises'
import {chromium} from 'playwright'
import {browserOptions} from './qa-browser.mjs'

const origin = process.env.DUTY_ORIGIN || 'http://127.0.0.1:5677'
const shots = 'captures/duty-keys'
await mkdir(shots, {recursive: true})
const browser = await chromium.launch(browserOptions())
try {
  const page = await browser.newPage({viewport: {width: 1100, height: 640}})
  page.setDefaultTimeout(200000)
  await page.goto(`${origin}/?verify&mode=walk&play=solo`, {waitUntil: 'domcontentloaded'})
  await page.waitForFunction(() => window.viewer?.walk?.active && window.viewer.trafficDuty && window.viewer.dutyTraffic)
  await page.evaluate(() => {
    window.viewer.setRenderRange?.(1)
    void window.viewer.walkTo(-268.5, 24.8, 0, 'traffic-duty', '解放桥')
  })
  await page.waitForFunction(() =>
    !document.querySelector('.ld-veil:not([hidden])') && window.viewer.walk.shop?.getInteractDecision?.()?.action === 'talk_officer',
    null, {polling: 1000}).catch(async error => {
    console.log(await page.evaluate(() => [document.querySelector('.ld-veil')?.outerHTML.slice(0, 200), window.viewer.walk.position, window.viewer.walk.shop?.getInteractDecision?.()]))
    throw error
  })
  await page.evaluate(() => {
    document.querySelector('.coach.in .coach-skip')?.click()
    document.querySelector('.spot-card.show .card-close')?.click()
  })
  assert.ok(await page.evaluate(() => !!document.querySelector('.shop-overlay:not(.show)')), 'solo mode mounts a closed shop overlay')

  const state = () => page.evaluate(() => {
    const snap = window.viewer.trafficDuty.getSnapshot()
    return {
      phase: snap.phase, whistles: snap.whistleCount, signals: snap.signalCount, last: snap.lastSignal, cited: snap.citedCount,
      terminal: window.viewer.trafficDuty.isTerminalOpen(), phaseOfTerminal: document.body.dataset.tdTerminalPhase ?? null,
      emote: window.viewer.walk.emote?.id ?? 0, toast: document.querySelector('.toast')?.textContent ?? '',
    }
  })
  const until = async (label, ok, ms = 60000) => {
    const end = Date.now() + ms
    let now
    do {
      now = await state()
      if (ok(now)) { console.log('PASS', label, JSON.stringify(now)); return now }
      await page.waitForTimeout(200)
    } while (Date.now() < end)
    assert.fail(`${label}: ${JSON.stringify(now)}`)
  }
  const hold = async (code, ms) => { await page.keyboard.down(code); await page.waitForTimeout(ms); await page.keyboard.up(code) }

  await page.keyboard.press('KeyF')
  await page.waitForFunction(() => window.viewer.trafficDuty.isStoryOpen())
  for (let i = 0; i < 60; i++) {
    const closed = await page.evaluate(() => {
      const dialog = document.querySelector('.td-story-dialog:not([hidden])')
      if (!dialog) return true
      ;(dialog.querySelector('[data-td-story-choice]') || dialog.querySelector('[data-td-story-action="next"]'))?.click()
      return false
    })
    if (closed) break
    await page.waitForTimeout(500)
  }
  const start = await until('on duty', s => s.phase === 'active')

  await page.keyboard.press('KeyQ')
  await until('Q whistles', s => s.whistles === start.whistles + 1 && s.last === 'whistle' && s.emote > 0)
  await page.screenshot({path: `${shots}/q.png`})
  await hold('KeyE', 40)
  await until('E waves to stop', s => s.last === 'flag_stop')
  await page.screenshot({path: `${shots}/e.png`})
  // Hold time is sim time, capped at 0.1 s a frame, and SwiftShader draws under 1 FPS: hold until it fires.
  await page.keyboard.down('KeyE')
  await until('holding E waves on', s => s.last === 'flag_go', 90000)
  await page.keyboard.up('KeyE')

  // Away from the officer with nobody near: F must say why nothing happened.
  const missed = await page.evaluate(() => {
    const v = window.viewer
    const real = v.dutyTraffic.getActors
    v.dutyTraffic.getActors = () => []
    const p = v.walk.position
    const at = {x: p.x, y: p.y, z: p.z}
    const c = Math.cos(0)
    v.walk.clampPosition({x: p.x + 20 * c, y: p.y, z: p.z})
    for (let i = 0; i < 4; i++) v.walk.tick(1 / 60)
    window.__restore = () => { v.dutyTraffic.getActors = real; v.walk.clampPosition(at) }
    return v.walk.shop.getInteractDecision?.()?.action
  })
  console.log('decision with nobody near:', missed)
  await page.waitForTimeout(1500)
  await page.keyboard.press('KeyF')
  await until('F with no target explains itself', s => s.toast.includes('违规车'))
  await page.evaluate(() => window.__restore())

  const approach = distance => page.evaluate(gap => {
    const v = window.viewer, pos = v.walk.position
    for (let i = 0; i < 300; i++) {
      const target = (window.__target && !window.__target.cited && window.__target) || v.dutyTraffic.getActors()
        .filter(a => a.kind === 'scooter' && !a.leaving && !a.cited && a.scale >= 0.5 && a.violation && a.violation !== 'none' && Math.abs(a.y - pos.y) < 2.5)
        .sort((m, n) => Math.hypot(m.x - pos.x, m.z - pos.z) - Math.hypot(n.x - pos.x, n.z - pos.z))[0]
      if (target) {
        window.__target = target
        v.walk.clampPosition({x: target.x - Math.sin(target.yaw) * -gap, y: pos.y, z: target.z + Math.cos(target.yaw) * gap})
        for (let k = 0; k < 4; k++) v.walk.tick(1 / 60)
        const at = v.walk.position
        v.walk.face(Math.atan2(-(target.x - at.x), -(target.z - at.z)), 0.05)
        return +Math.hypot(target.x - at.x, target.z - at.z).toFixed(2)
      }
      v.dutyTraffic.step?.(0.1, pos)
    }
    return null
  }, distance)
  // E on a real violator: a tap in front of it pulls it over, holding lets it go again.
  const car = () => page.evaluate(() => ({
    state: window.__target?.dutyState ?? null,
    halted: !!window.__target && window.viewer.trafficDuty.getDutyKeys().getLastHaltedActor() === window.__target,
  }))
  let stopped = null
  for (let i = 0; i < 12 && !stopped?.halted; i++) {
    console.log('E: violator at', await approach(3))
    await hold('KeyE', 40)
    await page.waitForTimeout(2500)
    stopped = await car()
    if (!stopped.halted) await page.evaluate(() => { window.__target = null })
  }
  assert.ok(stopped?.halted && ['pulling_over', 'pulled_over', 'halted'].includes(stopped.state), `E stops a violator: ${JSON.stringify(stopped)}`)
  console.log('PASS E stops a violator', JSON.stringify(stopped))
  await page.screenshot({path: `${shots}/e-stop.png`})
  await page.keyboard.down('KeyE')
  let released = stopped
  for (let i = 0; i < 180 && released.halted; i++) { await page.waitForTimeout(500); released = await car() }
  await page.keyboard.up('KeyE')
  assert.ok(!released.halted && released.state === 'normal', `holding E releases it: ${JSON.stringify(released)}`)
  console.log('PASS holding E releases it', JSON.stringify(released))
  await page.evaluate(() => { window.__target = null })

  let opened = false
  for (let i = 0; i < 12 && !opened; i++) {
    console.log('violator at', await approach(2))
    await page.keyboard.press('KeyF')
    await page.waitForTimeout(2500)
    opened = (await state()).terminal
    if (!opened) await page.evaluate(() => { window.__target = null })
  }
  const terminal = await until('F opens the ticket terminal', s => s.terminal)
  await page.screenshot({path: `${shots}/f.png`})
  await page.keyboard.press('KeyQ')
  await until('Q whistles while ticketing', s => s.whistles === terminal.whistles + 1)
  await page.keyboard.press('Enter')
  for (let i = 0; i < 90 && (await state()).phaseOfTerminal !== 'deliver'; i++) {
    await page.keyboard.press('KeyF')
    await page.waitForTimeout(1000)
  }
  await until('printed and torn off', s => s.phaseOfTerminal === 'deliver')
  await approach(1.1)
  await page.waitForTimeout(1500)
  await page.keyboard.press('KeyF')
  await until('F hands the ticket over', s => s.cited === start.cited + 1)
  console.log('ALL PASS')
} finally {
  await browser.close()
}
