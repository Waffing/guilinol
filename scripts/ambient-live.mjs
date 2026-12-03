// Live measurements for the ambient engine on the built site (IDOK-447). Needs npm run build.
//   node scripts/ambient-live.mjs frame        whole-frame main-thread time, phone/low tier, ambient off vs on
//   node scripts/ambient-live.mjs demo <dir>   60 s route: real game state at 10 Hz, audio rendered offline from it
// Frames are pumped by hand with a synthetic 1/30 s step, so a software renderer does not slow the game clock.
import {mkdir, writeFile} from 'node:fs/promises'
import {execFileSync} from 'node:child_process'
import {build} from 'esbuild'
import {chromium} from 'playwright'
import {preview} from 'vite'
import {browserOptions} from './qa-browser.mjs'

const [mode = 'frame', dir = 'out/ambient'] = process.argv.slice(2)
const STEP = 1000 / 30
const server = await preview({root: 'web', configFile: 'web/vite.config.ts', preview: {host: '127.0.0.1', port: 0}})
const origin = `http://127.0.0.1:${server.httpServer.address().port}`
const options = browserOptions()
const browser = await chromium.launch({...options, args: [...(options.args ?? []), '--autoplay-policy=no-user-gesture-required']})

async function open(contextOptions, query) {
  const page = await (await browser.newContext(contextOptions)).newPage()
  page.setDefaultTimeout(400000)
  await page.route('**/api/t', r => r.fulfill({status: 204}))
  await page.route('**/stats.rcpd.cc/**', r => r.fulfill({status: 204, body: ''}))
  await page.addInitScript(() => {
    const realRaf = window.requestAnimationFrame.bind(window), realNow = performance.now.bind(performance)
    const STEP_CAP = 0.5
    let queue = [], manual = false, time = 0, base = 0
    window.requestAnimationFrame = fn => {
      if (!manual) return realRaf(fn)
      queue.push(fn)
      return 0
    }
    performance.now = () => manual ? time + Math.min(STEP_CAP, realNow() - base) : realNow()
    let noDraw = false
    for (const name of ['drawElements', 'drawArrays', 'drawElementsInstanced', 'drawArraysInstanced', 'multiDrawElementsWEBGL', 'clear']) {
      const original = WebGL2RenderingContext.prototype[name]
      if (original) WebGL2RenderingContext.prototype[name] = function (...args) { if (!noDraw) return original.apply(this, args) }
    }
    window.pump = {
      async take() {
        time = realNow(); manual = true
        // Browser frames already requested still run once and then queue up here.
        for (let i = 0; i < 600 && !queue.length; i++) await new Promise(r => setTimeout(r, 100))
        await new Promise(r => setTimeout(r, 1500))
      },
      get pending() { return queue.length },
      /** Back to the browser's own frames, e.g. while the next stop streams in. */
      release() { manual = false; noDraw = false; const run = queue; queue = []; for (const fn of run) realRaf(fn) },
      /** Runs one frame and returns its real main-thread milliseconds. */
      frame(step, draw) {
        noDraw = !draw
        time += step; base = realNow()
        const run = queue; queue = []
        for (const fn of run) fn(time)
        return realNow() - base
      },
    }
  })
  page.on('console', m => { if (m.type() === 'warning' && m.text().startsWith('landing')) console.log(m.text()) })
  await page.goto(`${origin}/?verify&mode=walk&flow=0${query}`, {waitUntil: 'domcontentloaded'})
  await page.waitForFunction(() => window.viewer?.stats.readyMs > 0 && window.viewer?.walk?.active && window.viewer?.tour, null, {polling: 200}).catch(async error => {
    console.error(await page.evaluate(() => ({ready: window.viewer?.stats.readyMs, active: window.viewer?.walk?.active, veil: document.querySelector('.ld-veil')?.textContent?.slice(0, 200)})))
    throw error
  })
  if (contextOptions.hasTouch) await page.touchscreen.tap(195, 220)
  else await page.mouse.click(640, 360)
  await page.waitForFunction(() => window.viewer.ambient?.graphReady && window.viewer.ambient.unlocked, null, {polling: 200})
  return page
}

async function frameCost() {
  const page = await open({viewport: {width: 390, height: 844}, isMobile: true, hasTouch: true, deviceScaleFactor: 2}, '&gfx=low')
  await page.evaluate(() => document.querySelector('.dock-settings')?.click())
  await page.locator('.about-panel.settings').waitFor({state: 'visible'})
  const toggle = await page.locator('[data-ambient]').elementHandle()
  await page.locator('.about-panel.settings .about-close').click()
  await page.locator('.about-panel.settings').waitFor({state: 'hidden'})
  await page.keyboard.down('KeyW') // footsteps are part of the cost
  const cdp = await page.context().newCDPSession(page)
  // Main-thread CPU time, not wall time: a shared host preempts the page for far longer than the effect measured here.
  await cdp.send('Performance.enable', {timeDomain: 'threadTicks'})
  const cpuMs = async () => (await cdp.send('Performance.getMetrics')).metrics.find(m => m.name === 'ThreadTime').value * 1000
  await page.evaluate(() => window.pump.take())
  const pump = frames => page.evaluate(({frames, STEP}) => {
    const first = window.viewer.stats.frame
    for (let i = 0; i < frames; i++) window.pump.frame(STEP, false)
    return window.viewer.stats.frame - first
  }, {frames, STEP})
  if (await pump(120) < 110) throw Error('the game is paused, frames did not run')
  const steps = await page.evaluate(() => window.viewer.ambient.stepCount)
  const perFrame = {off: [], on: []}, FRAMES = 40
  const block = async key => {
    await toggle.evaluate((el, on) => { if (el.checked !== on) { el.checked = on; el.dispatchEvent(new Event('change')) } }, key === 'on')
    await pump(5) // the toggle itself
    const before = await cpuMs()
    await pump(FRAMES)
    perFrame[key].push((await cpuMs() - before) / FRAMES)
  }
  for (let round = 0; round < 60; round++) for (const key of round % 2 ? ['on', 'off'] : ['off', 'on']) await block(key)
  const stats = list => {
    const s = [...list].sort((a, b) => a - b), at = q => +s[Math.floor(q * (s.length - 1))].toFixed(3)
    return {blocks: s.length, p25: at(.25), median: at(.5), p75: at(.75), p95: at(.95)}
  }
  console.table({off: stats(perFrame.off), on: stats(perFrame.on), 'on − off (paired)': stats(perFrame.on.map((v, i) => v - perFrame.off[i]))})
  console.log('voices / footsteps:', await page.evaluate(before => `${window.viewer.ambient.activeVoices} / ${window.viewer.ambient.stepCount - before}`, steps))
}

/** 中山中路 → 解放桥 → 江边步道 → 杉湖夜晚, 15 s each. */
const ROUTE = [
  {name: 'zhongshan', x: -1080, z: 200, yaw: -0.31, hour: 10},
  {name: 'jiefang', x: -250, z: -30, yaw: -1.72, hour: 11},
  {name: 'riverside', x: -96, z: -550, yaw: .29, hour: 16},
  {name: 'shanhu-night', x: -1172, z: 500, yaw: 1.57, hour: 21.3},
]

async function demo() {
  await mkdir(dir, {recursive: true})
  const page = await open({viewport: {width: 960, height: 540}}, process.env.AMBIENT_DEMO_QUERY ?? '&traffic=1')
  const route = process.env.AMBIENT_DEMO_ROUTE ? JSON.parse(process.env.AMBIENT_DEMO_ROUTE) : ROUTE
  const timeline = []
  let shot = 0
  for (const stop of route) {
    const landed = await page.evaluate(async s => {
      window.viewer.clock.hour = s.hour
      // Street spots are tight; try a few metres around the named point before giving up.
      for (const [dx, dz] of [[0, 0], [6, 0], [-6, 0], [0, 6], [0, -6], [12, 12], [-12, -12]]) {
        if (await window.viewer.walkTo(s.x + dx, s.z + dz, s.yaw, 'ambient-demo')) return true
        console.warn('landing failed', s.name, dx, dz, window.viewer.walk?.lastEnterFailure?.())
      }
      return false
    }, stop)
    if (!landed) throw Error(`could not land at ${stop.name}`)
    // Streaming and traffic settle on the real clock before this stop is recorded.
    await page.waitForTimeout(20000)
    console.log(stop.name, await page.evaluate(() => ({traffic: window.viewer.trafficCount, sample: window.viewer.ambient?.sample})))
    await page.evaluate(() => window.pump.take())
    await page.keyboard.down('KeyW')
    for (let second = 0; second < 15; second++) {
      const part = await page.evaluate(({STEP, hour}) => {
        const out = []
        for (let i = 0; i < 30; i++) {
          window.viewer.clock.hour = hour
          window.pump.frame(STEP, i === 29)
          if (i % 3 === 2) out.push(window.viewer.ambient.sample)
        }
        return out
      }, {STEP, hour: stop.hour})
      timeline.push(...part)
      await page.screenshot({path: `${dir}/f${String(shot++).padStart(3, '0')}.jpg`, quality: 85, type: 'jpeg', timeout: 300000})
    }
    await page.keyboard.up('KeyW')
    await page.evaluate(() => window.pump.release())
  }
  await writeFile(`${dir}/timeline.json`, JSON.stringify(timeline))
  const bundle = await build({stdin: {contents: `export * from './web/src/ambient/index.ts'
    export {encodeWavMono16} from './web/src/mifen/audio/offline.ts'`, resolveDir: process.cwd()}, bundle: true, write: false, format: 'iife', globalName: 'A', target: 'es2022'})
  const render = await browser.newPage()
  await render.setContent('<!doctype html>')
  const wav = await render.evaluate(async ({code, timeline}) => {
    new Function(code)()
    const SR = 44100, oac = new OfflineAudioContext(1, SR * timeline.length / 10, SR)
    const engine = window.A.createFullAmbientEngine({context: oac, autoUnlock: true, seed: 1,
      getMasterVolume: () => 1, isMuted: () => false, isAmbientEnabled: () => true, getAmbientVolume: () => 1})
    timeline.forEach((sample, i) => { for (const half of [0, .05]) engine.tick(.05, sample, i / 10 + half) })
    const bytes = new Uint8Array(await new Response(window.A.encodeWavMono16((await oac.startRendering()).getChannelData(0), SR)).arrayBuffer())
    let text = ''
    for (let i = 0; i < bytes.length; i += 8192) text += String.fromCharCode(...bytes.subarray(i, i + 8192))
    return btoa(text)
  }, {code: bundle.outputFiles[0].text + ';window.A=A', timeline})
  await writeFile(`${dir}/ambient.wav`, Buffer.from(wav, 'base64'))
  execFileSync('ffmpeg', ['-nostdin', '-loglevel', 'error', '-y', '-framerate', '1', '-i', `${dir}/f%03d.jpg`, '-i', `${dir}/ambient.wav`,
    '-r', '10', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '160k', '-movflags', '+faststart', `${dir}/ambient-demo-60s.mp4`])
  console.log(`${timeline.length / 10} s written to ${dir}/ambient-demo-60s.mp4`)
}

try {
  if (mode === 'demo') await demo()
  else await frameCost()
} finally {
  await browser.close()
  await server.close()
}
