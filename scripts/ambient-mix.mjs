// Loudness table for the ambient mix against the game's own sounds (IDOK-447).
// Every scene is rendered through the real engine with an OfflineAudioContext at 100 % volume; the e-bike, horn,
// helicopter and bus are rendered through their own unmodified modules. Used by verify-ambient.mjs.
//   node scripts/ambient-mix.mjs
import assert from 'node:assert/strict'
import {pathToFileURL} from 'node:url'
import {build} from 'esbuild'

/** [target RMS dBFS, tolerance] or a ceiling. Agreed on IDOK-447, 2026-11-30. */
const TARGETS = {
  walkBusy: [-36, 2], walkQuiet: [-42, 2], river: [-38, 2], rain: [-36, 2], night: {max: -65}, birds: [-44, 2],
  everything: {max: -32}, rideBusy: {max: -48}, rideRain: {max: -46}, car: {max: -48}, heli: {max: -48}, indoor: {max: -48},
}
/** Game sound → the ambient scene heard with it; the sound has to stay at least 6 dB above. */
const OVER_AMBIENT = {ebikeCruise: 'rideBusy', ebikeSprint: 'rideBusy', ebikeHorn: 'rideBusy', carCruise: 'car', heliCabin: 'heli', busCabin: 'car'}

export async function measureMix(browser) {
  const bundle = await build({
    stdin: {
      contents: `export * from './web/src/ambient/index.ts'
        export {createEbikeAudioEngine} from './web/src/walk/ebike-audio.ts'
        export {createCarAudioEngine} from './web/src/walk/car-audio.ts'
        export {createBusAudio} from './web/src/bus/sound.ts'
        export {rotorSound} from './web/src/helicopter/sound.ts'
        export {prepareCityAudioDuringLoad} from './web/src/city-audio.ts'`,
      resolveDir: process.cwd(),
    },
    bundle: true, write: false, format: 'iife', globalName: 'Mix', target: 'es2022',
  })
  const code = bundle.outputFiles[0].text + ';window.Mix=Mix'
  const context = await browser.newContext()
  const run = async (kind, arg) => {
    // One page per render: the shared city AudioContext is a module singleton.
    const page = await context.newPage()
    await page.setContent('<!doctype html><title>ambient mix</title>')
    const out = await page.evaluate(async ({code, kind, arg}) => {
      const SR = 48000
      const level = (data, from) => {
        let sum = 0, peak = 0
        for (let i = from; i < data.length; i++) { sum += data[i] ** 2; peak = Math.max(peak, Math.abs(data[i])) }
        const db = v => v > 0 ? +(20 * Math.log10(v)).toFixed(1) : -Infinity
        return {rms: db(Math.sqrt(sum / (data.length - from))), peak: db(peak)}
      }
      if (kind === 'ambient') {
        new Function(code)()
        const {createFullAmbientEngine, EMPTY_AMBIENT_SAMPLE} = window.Mix
        const seconds = 20, oac = new OfflineAudioContext(1, SR * seconds, SR)
        const engine = createFullAmbientEngine({context: oac, autoUnlock: true, seed: 1,
          getMasterVolume: () => 1, isMuted: () => false, isAmbientEnabled: () => true, getAmbientVolume: () => 1})
        for (let t = 0; t < seconds; t += .05) engine.tick(.05, {...EMPTY_AMBIENT_SAMPLE, ...arg}, t)
        return level((await oac.startRendering()).getChannelData(0), SR * 5)
      }
      let oac
      window.AudioContext = class extends OfflineAudioContext {
        constructor() { super(1, SR * 4, SR); oac = this }
        get state() { return 'running' }
        suspend() { return Promise.resolve() }
        resume() { return Promise.resolve() }
        close() { return Promise.resolve() }
      }
      new Function(code)()
      const M = window.Mix
      await M.prepareCityAudioDuringLoad()
      if (kind === 'ebike') {
        const e = M.createEbikeAudioEngine()
        if (e.muted) e.setMuted(false)
        await e.prepare(); e.unlock()
        if (arg.horn) e.setHorn(true, 'bike')
        else e.updateContinuous({active: true, rideKind: 'bike', braking: false, parked: false, leanRisk: 0, dt: 1 / 60, ...arg})
      } else if (kind === 'car') {
        M.createCarAudioEngine().update({engineOn: true, selector: 'D', braking: false, dt: 1 / 60, ...arg})
      } else if (kind === 'bus') {
        const b = M.createBusAudio(); b.unlock(); b.updateMotor(arg.speed, 0, true, true)
      } else {
        const h = M.rotorSound(); h.unlock(); h.update(1, true, 0)
      }
      return level((await oac.startRendering()).getChannelData(0), arg.horn ? 0 : SR * 2)
    }, {code, kind, arg})
    await page.close()
    return out
  }
  const busy = {urbanFactor: 1, pedestrianDensity: .88, trafficIntensity: .82, trafficSpeedNorm: .65}
  const quiet = {...busy, pedestrianDensity: .3, trafficIntensity: .3}
  const scenes = {
    walkBusy: busy, walkQuiet: quiet, river: {waterProximity: 1}, rain: {rainIntensity: 1},
    night: {natureProximity: .85, nightFactor: 1}, birds: {natureProximity: 1},
    everything: {...busy, waterProximity: 1, rainIntensity: 1, natureProximity: 1, nightFactor: .4},
    rideBusy: {...busy, enclosure: 'ebike'}, rideRain: {...busy, rainIntensity: 1, enclosure: 'ebike'},
    car: {...busy, enclosure: 'vehicle'}, heli: {...busy, enclosure: 'helicopter'}, indoor: {...busy, enclosure: 'indoor'},
    footsteps: {walkingOnFoot: true, walkSpeed: 1.6, surface: 'stone'},
  }
  const table = {}
  try {
    for (const [name, sample] of Object.entries(scenes)) table[name] = await run('ambient', sample)
    table.ebikeCruise = await run('ebike', {speed: 25 / 3.6, throttle: .5})
    table.ebikeSprint = await run('ebike', {speed: 35 / 3.6, throttle: 1})
    table.ebikeHorn = await run('ebike', {horn: true})
    table.carCruise = await run('car', {rpm: 1900, speedMs: 11, throttle: .35})
    table.carIdle = await run('car', {rpm: 800, speedMs: 0, throttle: 0})
    table.heliCabin = await run('heli', {})
    table.busCabin = await run('bus', {speed: 8})
  } finally { await context.close() }
  return table
}

export function checkMix(table) {
  for (const [name, want] of Object.entries(TARGETS)) {
    const {rms} = table[name]
    if (Array.isArray(want)) assert.ok(Math.abs(rms - want[0]) <= want[1], `${name} ${rms} dBFS, want ${want[0]}±${want[1]}`)
    else assert.ok(rms <= want.max, `${name} ${rms} dBFS, want ≤ ${want.max}`)
  }
  assert.ok(table.birds.peak <= -26, `bird peak ${table.birds.peak} dBFS`)
  assert.ok(table.night.peak >= -54 && table.night.peak <= -38, `night chirp peak ${table.night.peak} dBFS`)
  assert.ok(Math.abs(table.footsteps.peak + 26) <= 2, `footstep peak ${table.footsteps.peak} dBFS`)
  for (const [sound, scene] of Object.entries(OVER_AMBIENT)) {
    const margin = table[sound].rms - table[scene].rms
    assert.ok(margin >= 6, `${sound} only ${margin.toFixed(1)} dB above ${scene}`)
  }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const {chromium} = await import('playwright')
  const {browserOptions} = await import('./qa-browser.mjs')
  const browser = await chromium.launch(browserOptions())
  try {
    const table = await measureMix(browser)
    console.table(table)
    checkMix(table)
    console.log('mix PASS')
  } finally { await browser.close() }
}
