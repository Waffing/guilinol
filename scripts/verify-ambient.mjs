// OfflineAudioContext + live E2E verification for Guilin ambient audio (IDOK-447).
// Usage:
//   node scripts/verify-ambient.mjs [--live] [--json]
// Runs deterministic OfflineAudioContext waveform + gain-curve assertions in Chromium,
// and when dist/index.html is present (or --live is passed), also verifies:
//   - First-screen network requests: 0 extra bytes with ambient enabled vs disabled
//   - Pre-interaction silence & lazy chunk loading
//   - Settings UI (Qinglv styled switch + range slider), persistence across reload, mobile 60% default
import assert from 'node:assert/strict'
import {existsSync} from 'node:fs'
import {mkdir, writeFile} from 'node:fs/promises'
import {resolve} from 'node:path'
import {build} from 'esbuild'
import {chromium} from 'playwright'
import {preview} from 'vite'
import {browserOptions} from './qa-browser.mjs'
import {checkMix, measureMix} from './ambient-mix.mjs'

const JSON_OUT = process.argv.includes('--json')
const FORCE_LIVE = process.argv.includes('--live')
const CAPTURE_DIR = process.env.AMBIENT_CAPTURE_DIR ?? 'out/ambient'
const SR = 44100
/** Software rendering on a busy host needs minutes to reach the street. */
const LIVE_TIMEOUT = Number(process.env.AMBIENT_LIVE_TIMEOUT ?? 480000)

const bundle = await build({
  stdin: {
    contents: `
      export * from './web/src/ambient/index.ts'
      export {encodeWavMono16} from './web/src/mifen/audio/offline.ts'
    `,
    resolveDir: process.cwd(),
  },
  bundle: true,
  write: false,
  format: 'iife',
  globalName: 'AmbientBundle',
  target: 'es2022',
})
const code = bundle.outputFiles[0].text + ';window.AmbientBundle=AmbientBundle'

const browser = await chromium.launch(browserOptions())
const report = {offline: null, live: null}

try {
  // ── Part A: Deterministic OfflineAudioContext verification ──
  const page = await browser.newPage()
  await page.setContent('<!doctype html><title>ambient offline verify</title>')
  const offline = await page.evaluate(async ({code, SR}) => {
    new Function(code)()
    const {createFullAmbientEngine, EMPTY_AMBIENT_SAMPLE} = window.AmbientBundle

    function analyzeSegment(pcm, startSec, endSec) {
      const i0 = Math.max(0, Math.floor(startSec * SR))
      const i1 = Math.min(pcm.length, Math.floor(endSec * SR))
      let peak = 0
      let sumSq = 0
      let maxDiff = 0
      let prev = pcm[i0] ?? 0
      for (let i = i0; i < i1; i++) {
        const x = pcm[i]
        const a = Math.abs(x)
        if (a > peak) peak = a
        sumSq += x * x
        const d = Math.abs(x - prev)
        if (d > maxDiff) maxDiff = d
        prev = x
      }
      const n = Math.max(1, i1 - i0)
      const rms = Math.sqrt(sumSq / n)
      const rmsDb = rms > 0 ? +(20 * Math.log10(rms)).toFixed(2) : -Infinity
      return {
        peak: +peak.toFixed(6),
        rms: +rms.toFixed(6),
        rmsDb,
        maxSampleStep: +maxDiff.toFixed(5),
      }
    }

    async function riverNightContrast() {
      const seconds = 180
      const scene = {...EMPTY_AMBIENT_SAMPLE, nightFactor: 1, waterProximity: 1, natureProximity: 0.5}
      const context = new OfflineAudioContext(1, SR * seconds, SR)
      const engine = createFullAmbientEngine({context, seed: 42, autoUnlock: true,
        getMasterVolume: () => 1, isMuted: () => false, isAmbientEnabled: () => true, getAmbientVolume: () => 1})
      const starts = []
      let count = 0
      for (let step = 0; step < seconds * 20; step++) {
        const time = step / 20
        engine.tick(0.05, scene, time)
        const next = engine.getProbe().cricketChirpCount
        if (next > count && time > 5 && time < seconds - 1) starts.push(time)
        count = next
      }
      const band = new OfflineAudioContext(1, SR * seconds, SR)
      const source = band.createBufferSource()
      source.buffer = await context.startRendering()
      engine.dispose()
      const filter = band.createBiquadFilter()
      filter.type = 'bandpass'
      filter.frequency.value = Math.sqrt(580 * 1100)
      filter.Q.value = filter.frequency.value / (1100 - 580)
      source.connect(filter).connect(band.destination)
      source.start()
      const pcm = (await band.startRendering()).getChannelData(0)
      const rms = time => analyzeSegment(pcm, time, time + 0.05).rms
      const contrast = starts.map(time => {
        const background = Array.from({length: 20}, (_, index) => rms(time - 1 + index / 20)).sort((a, b) => a - b)[10]
        const call = Math.max(rms(time), rms(time + 0.072))
        return 20 * Math.log10(call / background)
      })
      return {phrases: starts.length, above6dB: contrast.filter(value => value >= 6).length, bestDb: Math.max(...contrast)}
    }

    async function renderSilenceCase(label, opts) {
      const dur = 2.0
      const oac = new OfflineAudioContext(1, Math.round(SR * dur), SR)
      const engine = createFullAmbientEngine({
        context: oac,
        seed: 20261130,
        ...opts,
      })
      const activeSample = {
        ...EMPTY_AMBIENT_SAMPLE,
        urbanFactor: 1,
        pedestrianDensity: 0.9,
        trafficIntensity: 0.9,
        waterProximity: 1,
        natureProximity: 1,
        rainIntensity: 1,
        walkingOnFoot: true,
        walkSpeed: 1.8,
        surface: 'stone',
      }
      const dt = 0.05
      for (let t = 0; t < dur; t += dt) {
        engine.tick(dt, activeSample, t)
      }
      const probe = engine.getProbe()
      const buf = await oac.startRendering()
      const stats = analyzeSegment(buf.getChannelData(0), 0, dur)
      engine.dispose()
      return {label, probe, stats}
    }

    // 1) Multi-scene sequence: 街道 → 江边 → 山脚(昼) → 夜里 → 下雨 → 进室内 (6 × 4.5s = 27s)
    const segDur = 4.5
    const scenes = [
      {
        id: 'street',
        sample: {
          ...EMPTY_AMBIENT_SAMPLE,
          urbanFactor: 1,
          pedestrianDensity: 0.88,
          trafficIntensity: 0.82,
          trafficSpeedNorm: 0.65,
          walkingOnFoot: true,
          walkSpeed: 1.75,
          surface: 'asphalt',
        },
      },
      {
        id: 'river',
        sample: {
          ...EMPTY_AMBIENT_SAMPLE,
          waterProximity: 1,
          urbanFactor: 0.15,
          walkingOnFoot: true,
          walkSpeed: 1.55,
          surface: 'wood',
        },
      },
      {
        id: 'mountain_day',
        sample: {
          ...EMPTY_AMBIENT_SAMPLE,
          natureProximity: 1,
          nightFactor: 0,
          rainIntensity: 0,
          walkingOnFoot: true,
          walkSpeed: 1.5,
          surface: 'grass',
        },
      },
      {
        id: 'night',
        sample: {
          ...EMPTY_AMBIENT_SAMPLE,
          natureProximity: 0.85,
          nightFactor: 1,
          rainIntensity: 0,
        },
      },
      {
        id: 'rain',
        sample: {
          ...EMPTY_AMBIENT_SAMPLE,
          natureProximity: 1,
          nightFactor: 0,
          rainIntensity: 1,
        },
      },
      {
        id: 'indoor',
        sample: {
          ...EMPTY_AMBIENT_SAMPLE,
          urbanFactor: 1,
          pedestrianDensity: 0.88,
          trafficIntensity: 0.82,
          enclosure: 'indoor',
          walkingOnFoot: true,
          walkSpeed: 1.6,
          surface: 'stone',
        },
      },
    ]

    const totalDur = scenes.length * segDur
    const oac = new OfflineAudioContext(1, Math.round(SR * totalDur), SR)
    const engine = createFullAmbientEngine({
      context: oac,
      autoUnlock: true,
      seed: 20261130,
      getMasterVolume: () => 1,
      isMuted: () => false,
      isAmbientEnabled: () => true,
      getAmbientVolume: () => 1,
    })

    const dt = 0.05
    let maxObservedVoices = 0
    const segmentProbes = []
    let waterGainAt1s = 0

    for (let s = 0; s < scenes.length; s++) {
      const scene = scenes[s]
      const tStart = s * segDur
      const steps = Math.round(segDur / dt)
      for (let i = 0; i < steps; i++) {
        const t = tStart + i * dt
        engine.tick(dt, scene.sample, t)
        const p = engine.getProbe()
        if (p.activeVoices > maxObservedVoices) maxObservedVoices = p.activeVoices
        if (scene.id === 'river' && i === Math.round(1.0 / dt) - 1) {
          waterGainAt1s = p.currentGains.water
        }
      }
      segmentProbes.push({
        id: scene.id,
        tStart,
        tEnd: tStart + segDur,
        probe: engine.getProbe(),
      })
    }

    const rendered = await oac.startRendering()
    const pcm = rendered.getChannelData(0)
    const segments = segmentProbes.map(entry => ({
      id: entry.id,
      audio: analyzeSegment(pcm, entry.tStart + 1.5, entry.tEnd - 0.1),
      probe: entry.probe,
    }))
    const fullStats = analyzeSegment(pcm, 0, totalDur)
    engine.dispose()

    // 2) Hard silence gates
    const preInteraction = await renderSilenceCase('pre_interaction', {
      autoUnlock: false,
      getMasterVolume: () => 1,
      isMuted: () => false,
      isAmbientEnabled: () => true,
      getAmbientVolume: () => 1,
    })
    const muted = await renderSilenceCase('muted', {
      autoUnlock: true,
      getMasterVolume: () => 1,
      isMuted: () => true,
      isAmbientEnabled: () => true,
      getAmbientVolume: () => 1,
    })
    const masterZero = await renderSilenceCase('master_zero', {
      autoUnlock: true,
      getMasterVolume: () => 0,
      isMuted: () => false,
      isAmbientEnabled: () => true,
      getAmbientVolume: () => 1,
    })
    const ambientZero = await renderSilenceCase('ambient_zero', {
      autoUnlock: true,
      getMasterVolume: () => 1,
      isMuted: () => false,
      isAmbientEnabled: () => true,
      getAmbientVolume: () => 0,
    })
    const ambientDisabled = await renderSilenceCase('ambient_disabled', {
      autoUnlock: true,
      getMasterVolume: () => 1,
      isMuted: () => false,
      isAmbientEnabled: () => false,
      getAmbientVolume: () => 1,
    })

    return {
      maxObservedVoices,
      waterGainAt1s,
      fullStats,
      riverNight: await riverNightContrast(),
      segments,
      silenceGates: [preInteraction, muted, masterZero, ambientZero, ambientDisabled],
    }
  }, {code, SR})

  // Assert OfflineAudioContext curves and hard gates
  if (!JSON_OUT) console.log('River night contrast:', offline.riverNight)
  assert.ok(offline.riverNight.above6dB >= 3, `江边至少三句应高出同频段背景 6 dB: ${JSON.stringify(offline.riverNight)}`)
  assert.ok(offline.maxObservedVoices <= 24, `活跃 voice 超出 24 上限: ${offline.maxObservedVoices}`)
  assert.ok(offline.waterGainAt1s > 0.25 && offline.waterGainAt1s < 0.72, `水声 1.0s 过渡应满足 >=1.5s 淡入，实际 ${offline.waterGainAt1s}`)
  assert.ok(offline.fullStats.peak <= 0.96, `渲染峰值越界削波: ${offline.fullStats.peak}`)
  assert.ok(offline.fullStats.maxSampleStep < 0.35, `存在咔哒瞬态跃变: maxSampleStep=${offline.fullStats.maxSampleStep}`)

  const byId = Object.fromEntries(offline.segments.map(s => [s.id, s]))
  assert.ok(byId.street.probe.currentGains.street > 0.75, '街道段 street 增益应拉起')
  assert.ok(byId.street.probe.currentGains.traffic > 0.7, '街道段 traffic 增益应拉起')
  assert.ok(byId.street.probe.stepCount >= 6, '街道步行应触发脚步声')
  assert.equal(byId.street.probe.lastStepSurface, 'asphalt')
  assert.ok(byId.street.audio.rms > 0.002, `街道段离线音频不应静音: rms=${byId.street.audio.rms}`)

  assert.ok(byId.river.probe.currentGains.water > 0.88, '江边段 water 增益应拉起')
  assert.ok(byId.river.probe.currentGains.traffic < 0.15, '江边段 traffic 应平滑淡出')
  assert.equal(byId.river.probe.lastStepSurface, 'wood')
  assert.ok(byId.river.audio.rms > 0.002, `江边段离线音频不应静音: rms=${byId.river.audio.rms}`)

  assert.ok(byId.mountain_day.probe.currentGains.birds > 0.88, '白天山脚 birds 增益应拉起')
  assert.ok(byId.mountain_day.probe.birdCount >= 1, '白天山脚应触发随机短鸟鸣')
  assert.equal(byId.mountain_day.probe.lastStepSurface, 'grass')
  assert.ok(byId.mountain_day.audio.rms > 0.0005, `山脚段离线音频不应静音: rms=${byId.mountain_day.audio.rms}`)

  assert.ok(byId.night.probe.currentGains.crickets > 0.75, '夜间 crickets 增益应拉起')
  assert.ok(byId.night.probe.currentGains.birds < 0.1, '夜间 birds 应淡出')
  assert.ok(byId.night.probe.cricketChirpCount >= 1, '夜间应触发虫鸣短句')
  assert.ok(byId.night.audio.rms > 0.0001, `夜间段离线音频不应静音: rms=${byId.night.audio.rms}`)

  assert.ok(byId.rain.probe.currentGains.rain > 0.88, '雨天 rain 增益应拉起')
  assert.ok(byId.rain.probe.currentGains.birds < 0.18, '下雨时必须压低鸟鸣')
  assert.ok(byId.rain.audio.rms > 0.002, `雨天段离线音频不应静音: rms=${byId.rain.audio.rms}`)

  assert.equal(byId.indoor.probe.enclosure, 'indoor')
  assert.ok(byId.indoor.probe.enclosureGain < 0.35, '室内外景增益应压低')
  assert.ok(byId.indoor.probe.enclosureCutoffHz < 700, '室内低通截止应下压至闷声')
  assert.equal(byId.indoor.probe.lastStepSurface, 'stone')
  assert.ok(byId.indoor.audio.rms < byId.street.audio.rms * 0.75, `室内段整体响度应低于室外街道: indoor=${byId.indoor.audio.rms} street=${byId.street.audio.rms}`)

  for (const gate of offline.silenceGates) {
    assert.equal(gate.stats.peak, 0, `${gate.label} 必须绝对静音 (peak=0), got ${gate.stats.peak}`)
    assert.equal(gate.stats.rms, 0, `${gate.label} 必须绝对静音 (rms=0), got ${gate.stats.rms}`)
    assert.equal(gate.probe.busGain, 0, `${gate.label} busGain 必须为 0`)
    for (const [layer, val] of Object.entries(gate.probe.currentGains)) {
      assert.equal(val, 0, `${gate.label} 层 ${layer} 输出必须为 0, got ${val}`)
    }
  }
  report.offline = offline

  // Ambient levels against the game's own sounds (targets in ambient-mix.mjs)
  report.mix = await measureMix(browser)
  if (!JSON_OUT) console.table(report.mix)
  checkMix(report.mix)
  await page.close()

  // ── Part B: Live built app E2E checks (first-screen 0 bytes, settings UI, persistence, mobile 60%) ──
  const distIndex = resolve('dist/index.html')
  if (FORCE_LIVE || existsSync(distIndex)) {
    assert.ok(existsSync(distIndex), 'dist/index.html missing; run npm run build first')
    await mkdir(CAPTURE_DIR, {recursive: true})
    const server = await preview({root: 'web', configFile: 'web/vite.config.ts', preview: {host: '127.0.0.1', port: 0}})
    const origin = `http://127.0.0.1:${server.httpServer.address().port}`
    try {
      async function measureFirstScreen(ambientOn) {
        const ctx = await browser.newContext({viewport: {width: 1280, height: 720}})
        const p = await ctx.newPage()
        p.setDefaultTimeout(LIVE_TIMEOUT)
        const requests = []
        await p.route('**/api/t', r => r.fulfill({status: 204}))
        await p.route('**/stats.rcpd.cc/**', r => r.fulfill({status: 204, body: ''}))
        await p.route('**/favicon.ico', r => r.fulfill({status: 204}))
        await p.addInitScript(enabled => {
          localStorage.setItem('glol.prefs', JSON.stringify({ambient: {enabled, volume: 1}}))
        }, ambientOn)
        p.on('response', async res => {
          const url = res.url()
          if (!url.startsWith(origin)) return
          const path = new URL(url).pathname
          let bytes = Number(res.headers()['content-length'] ?? 0)
          if (!bytes) {
            try { bytes = (await res.body()).byteLength } catch { bytes = 0 }
          }
          requests.push({path, bytes, status: res.status()})
        })
        await p.goto(`${origin}/?verify&mode=walk&flow=0`, {waitUntil: 'domcontentloaded'})
        await p.waitForFunction(() => window.viewer?.stats.readyMs > 0 && window.viewer?.walk?.active, null, {timeout: LIVE_TIMEOUT, polling: 200})
        // Lazy parts keep arriving after ready; compare settled lists, not whatever beat a timestamp.
        let last = -1, quietSince = Date.now()
        const settleBy = Date.now() + 120000
        while (Date.now() - quietSince < 8000 && Date.now() < settleBy) {
          if (requests.length !== last) { last = requests.length; quietSince = Date.now() }
          await p.waitForTimeout(500)
        }
        const ambientLoaded = await p.evaluate(() => window.viewer?.ambient !== null)
        await ctx.close()
        const audioFiles = requests.filter(r => /\.(ogg|opus|mp3|wav|m4a|flac)(\?|$)/i.test(r.path))
        const ambientChunks = requests.filter(r => /ambient/i.test(r.path))
        const nonTile = requests.filter(e => !/^\/(api|world|landmarks)\//.test(e.path))
        return {ambientLoaded, audioFiles, ambientChunks, bytes: new Map(nonTile.map(e => [e.path, e.bytes]))}
      }

      const offFirst = await measureFirstScreen(false)
      const onFirst = await measureFirstScreen(true)
      const added = [...onFirst.bytes].filter(([path]) => !offFirst.bytes.has(path))
      const addedBytes = added.reduce((sum, [, bytes]) => sum + bytes, 0)
      assert.equal(onFirst.ambientLoaded, false, '首次交互前不应挂载环境声引擎')
      assert.equal(onFirst.audioFiles.length, 0, '首屏不允许下载任何音频素材文件')
      assert.equal(onFirst.ambientChunks.length, 0, '首屏不允许提前下载环境声懒加载 chunk')
      assert.deepEqual(added, [], '开环境声后首屏不得多下载任何资源')

      // Desktop interaction + Settings UI + persistence
      const desktopCtx = await browser.newContext({viewport: {width: 1280, height: 720}})
      const dp = await desktopCtx.newPage()
      dp.setDefaultTimeout(LIVE_TIMEOUT)
      await dp.route('**/api/t', r => r.fulfill({status: 204}))
      await dp.route('**/stats.rcpd.cc/**', r => r.fulfill({status: 204, body: ''}))
      await dp.goto(`${origin}/?verify&mode=walk&flow=0`, {waitUntil: 'domcontentloaded'})
      await dp.waitForFunction(() => window.viewer?.stats.readyMs > 0 && window.viewer?.walk?.active && window.viewer?.tour, null, {timeout: LIVE_TIMEOUT, polling: 200})
      assert.equal(await dp.evaluate(() => window.viewer.ambient), null, '首次交互前 viewer.ambient 应为空')

      // Trigger first interaction
      await dp.mouse.click(640, 360)
      await dp.waitForFunction(() => window.viewer?.ambient?.interacted === true && window.viewer?.ambient?.graphReady === true, null, {timeout: LIVE_TIMEOUT, polling: 200})
      const postClick = await dp.evaluate(() => window.viewer.ambient)
      assert.equal(postClick.ambientEnabled, true)
      assert.equal(postClick.ambientVolume, 1)
      assert.ok(postClick.activeVoices <= 24)

      // Open Settings via N key and verify styled Qinglv controls
      await dp.keyboard.press('KeyN')
      await dp.locator('.about-panel.settings').waitFor({state: 'visible'})
      const uiCheck = await dp.evaluate(() => {
        const sw = document.querySelector('[data-ambient]')
        const slider = document.querySelector('[data-ambient-volume]')
        const out = document.querySelector('[data-ambient-volume-out]')
        const swStyle = sw ? getComputedStyle(sw) : null
        const slStyle = slider ? getComputedStyle(slider) : null
        return {
          hasSwitch: Boolean(sw && sw.closest('.set-switch')),
          hasSlider: Boolean(slider && slider.classList.contains('set-range')),
          switchAppearance: swStyle?.appearance ?? swStyle?.webkitAppearance ?? '',
          sliderAppearance: slStyle?.appearance ?? slStyle?.webkitAppearance ?? '',
          rangeP: slider?.style.getPropertyValue('--range-p') ?? '',
          outText: out?.textContent?.trim() ?? '',
        }
      })
      assert.equal(uiCheck.hasSwitch, true)
      assert.equal(uiCheck.hasSlider, true)
      assert.equal(uiCheck.switchAppearance, 'none', '开关必须走自定义青绿方拨钮，不能是原生控件')
      assert.equal(uiCheck.sliderAppearance, 'none', '滑条必须走自定义青绿滑条，不能是原生控件')
      assert.equal(uiCheck.outText, '100%')
      await dp.screenshot({path: `${CAPTURE_DIR}/settings-desktop.png`})

      // Adjust volume to 0.45 and toggle mute, then verify persistence across reload
      await dp.evaluate(() => {
        const slider = document.querySelector('[data-ambient-volume]')
        slider.value = '0.45'
        slider.dispatchEvent(new Event('input', {bubbles: true}))
      })
      assert.equal(await dp.evaluate(() => window.viewer.ambient.ambientVolume), 0.45)

      await dp.locator('[data-mute]').click()
      assert.equal(await dp.evaluate(() => window.viewer.ambient.busGain), 0, '主静音时环境声必须一起静音')
      await dp.locator('[data-mute]').click()

      await dp.reload({waitUntil: 'domcontentloaded'})
      await dp.waitForFunction(() => window.viewer?.stats.readyMs > 0 && window.viewer?.walk?.active, null, {timeout: LIVE_TIMEOUT, polling: 200})
      const persisted = await dp.evaluate(() => JSON.parse(localStorage.getItem('glol.prefs') ?? '{}').ambient)
      assert.deepEqual(persisted, {enabled: true, volume: 0.45}, '刷新后环境声偏好必须保留')
      await desktopCtx.close()

      // Mobile default 60% ambient volume check
      const mobileCtx = await browser.newContext({
        viewport: {width: 390, height: 844},
        isMobile: true,
        hasTouch: true,
        deviceScaleFactor: 2,
      })
      const mp = await mobileCtx.newPage()
      mp.setDefaultTimeout(LIVE_TIMEOUT)
      await mp.route('**/api/t', r => r.fulfill({status: 204}))
      await mp.route('**/stats.rcpd.cc/**', r => r.fulfill({status: 204, body: ''}))
      await mp.goto(`${origin}/?verify&mode=walk&flow=0`, {waitUntil: 'domcontentloaded'})
      await mp.waitForFunction(() => window.viewer?.stats.readyMs > 0 && window.viewer?.walk?.active && window.viewer?.tour, null, {timeout: LIVE_TIMEOUT, polling: 200})
      await mp.touchscreen.tap(195, 220)
      await mp.waitForFunction(() => window.viewer?.ambient?.interacted === true, null, {timeout: LIVE_TIMEOUT, polling: 200})
      const mobileAmb = await mp.evaluate(() => window.viewer.ambient)
      assert.equal(mobileAmb.ambientVolume, 0.6, `手机默认环境音量应为桌面 60% (0.6), got ${mobileAmb.ambientVolume}`)
      // Open settings on mobile & capture screenshot
      await mp.evaluate(() => document.querySelector('.dock-settings')?.click())
      await mp.locator('.about-panel.settings').waitFor({state: 'visible', timeout: LIVE_TIMEOUT})
      await mp.locator('[data-ambient]').scrollIntoViewIfNeeded()
      const mobileOut = await mp.locator('[data-ambient-volume-out]').textContent()
      assert.equal(mobileOut?.trim(), '60%')
      await mp.screenshot({path: `${CAPTURE_DIR}/settings-mobile.png`})
      await mobileCtx.close()

      report.live = {
        firstScreenAddedBytes: addedBytes,
        firstScreenResources: {off: offFirst.bytes.size, on: onFirst.bytes.size},
        desktopSettings: uiCheck,
        persisted,
        mobileDefaultVolume: mobileAmb.ambientVolume,
      }
    } finally {
      await server.close()
    }
  }
} finally {
  await browser.close()
}

if (JSON_OUT) {
  console.log(JSON.stringify(report, null, 2))
} else {
  console.log('verify-ambient PASS')
  console.table(
    report.offline.segments.map(s => ({
      scene: s.id,
      rmsDb: s.audio.rmsDb,
      peak: s.audio.peak,
      street: +s.probe.currentGains.street.toFixed(2),
      traffic: +s.probe.currentGains.traffic.toFixed(2),
      water: +s.probe.currentGains.water.toFixed(2),
      birds: +s.probe.currentGains.birds.toFixed(2),
      crickets: +s.probe.currentGains.crickets.toFixed(2),
      rain: +s.probe.currentGains.rain.toFixed(2),
      encHz: s.probe.enclosureCutoffHz,
      steps: s.probe.stepCount,
    })),
  )
  console.log('Silence gates:', report.offline.silenceGates.map(g => `${g.label}=peak:${g.stats.peak}`).join(', '))
  console.log(`Max voices: ${report.offline.maxObservedVoices}/24, water@1s=${report.offline.waterGainAt1s.toFixed(3)}`)
  if (report.live) console.log('Live E2E:', JSON.stringify(report.live))
}
