import assert from 'node:assert/strict'
import test from 'node:test'
import {CAR_AUDIO, carEngineTargets, createCarAudioEngine} from './car-audio.ts'

const base = {engineOn: true, selector: 'D', rpm: 800, speedMs: 0, throttle: 0, braking: false, dt: 1 / 60}

function fakeParam(v = 0) {
  return {
    value: v, last: v, calls: 0,
    setValueAtTime(x) { this.value = this.last = x; this.calls++ },
    setTargetAtTime(x) { this.last = x; this.calls++ },
    linearRampToValueAtTime(x) { this.last = x },
    exponentialRampToValueAtTime(x) { this.last = x },
    cancelScheduledValues() {},
  }
}

function fakeContext() {
  const ctx = {state: 'running', currentTime: 0, sampleRate: 8000, destination: {}, live: new Set(), stopped: 0, disconnected: 0}
  const node = extra => {
    const n = {
      connect() {}, disconnect() { ctx.disconnected++; ctx.live.delete(n) }, ...extra,
    }
    ctx.live.add(n)
    return n
  }
  ctx.createGain = () => node({gain: fakeParam(1)})
  ctx.createBiquadFilter = () => node({type: 'lowpass', frequency: fakeParam(350), Q: fakeParam(1)})
  ctx.createOscillator = () => node({type: 'sine', frequency: fakeParam(440), start() {}, stop() { ctx.stopped++ }})
  ctx.createBufferSource = () => node({buffer: null, loop: false, start() {}, stop() { ctx.stopped++ }})
  ctx.createBuffer = (_c, len) => ({getChannelData: () => new Float32Array(len)})
  return ctx
}

function harness({muted = false} = {}) {
  const ctx = fakeContext()
  const events = new EventTarget()
  const doc = Object.assign(new EventTarget(), {hidden: false})
  const timers = []
  const engine = createCarAudioEngine({
    getContext: () => ctx,
    muted: () => muted,
    volume: () => 1,
    events,
    doc,
    setTimeout: fn => timers.push(fn),
  })
  const flush = () => { while (timers.length) timers.shift()() }
  return {ctx, events, doc, engine, flush}
}

test('idle in P/N is a low steady hum; throttle in P/N free-revs the engine', () => {
  const idle = carEngineTargets({...base, selector: 'P'})
  assert.equal(idle.rpm, CAR_AUDIO.idleRpm)
  assert.ok(Math.abs(idle.firingHz - CAR_AUDIO.idleRpm / 30) < 1e-9)
  assert.ok(idle.engineGain > 0 && idle.engineGain <= 0.06)
  assert.equal(idle.tyreGain, 0)
  assert.equal(idle.windGain, 0)
  const blip = carEngineTargets({...base, selector: 'N', throttle: 1})
  assert.ok(blip.rpm > idle.rpm + 1500)
  assert.ok(blip.engineGain > idle.engineGain)
  assert.deepEqual(carEngineTargets({...base, selector: 'N', rpm: 6000}), carEngineTargets({...base, selector: 'N'}))
})

test('engine pitch, gain and brightness rise with rpm and load in D; coasting and braking fall back', () => {
  const pull = carEngineTargets({...base, rpm: 4500, speedMs: 15, throttle: 1})
  const low = carEngineTargets({...base, rpm: 2000, speedMs: 15, throttle: 1})
  assert.ok(pull.firingHz > low.firingHz)
  assert.ok(pull.filterHz > low.filterHz)
  assert.ok(pull.engineGain > low.engineGain)
  const coast = carEngineTargets({...base, rpm: 4500, speedMs: 15, throttle: 0})
  const brake = carEngineTargets({...base, rpm: 4500, speedMs: 15, throttle: -1, braking: true})
  assert.ok(coast.engineGain < pull.engineGain)
  assert.ok(brake.engineGain < coast.engineGain)
  assert.ok(pull.engineGain <= CAR_AUDIO.maxEngineGain)
  const capped = carEngineTargets({...base, rpm: 99999, speedMs: 30, throttle: 1})
  assert.equal(capped.rpm, CAR_AUDIO.maxRpm)
})

test('R uses S as the gas pedal', () => {
  const rev = carEngineTargets({...base, selector: 'R', rpm: 2500, speedMs: -3, throttle: -1})
  const revW = carEngineTargets({...base, selector: 'R', rpm: 2500, speedMs: -3, throttle: 1})
  assert.ok(rev.engineGain > revW.engineGain)
})

test('tyre roar and wind scale with speed; wind only above 40 km/h', () => {
  const slow = carEngineTargets({...base, speedMs: 20 / 3.6, throttle: .5})
  const mid = carEngineTargets({...base, speedMs: 60 / 3.6, throttle: .5})
  const fast = carEngineTargets({...base, speedMs: 108 / 3.6, throttle: .5})
  assert.ok(slow.tyreGain > 0 && mid.tyreGain > slow.tyreGain && fast.tyreGain >= mid.tyreGain)
  assert.ok(fast.tyreHz > slow.tyreHz)
  assert.equal(slow.windGain, 0)
  assert.ok(fast.windGain > mid.windGain && mid.windGain > 0)
  assert.ok(fast.tyreGain <= CAR_AUDIO.maxTyreGain && fast.windGain <= CAR_AUDIO.maxWindGain)
})

test('engine off: no engine voice, rolling car still has tyre noise', () => {
  const off = carEngineTargets({...base, engineOn: false, speedMs: 10})
  assert.equal(off.engineGain, 0)
  assert.equal(off.firingHz, 0)
  assert.ok(off.tyreGain > 0)
  const nan = carEngineTargets({...base, rpm: NaN, speedMs: NaN, throttle: NaN})
  assert.ok(Number.isFinite(nan.engineGain) && Number.isFinite(nan.firingHz))
})

test('engine builds voices lazily and follows the mapping', () => {
  const {ctx, engine} = harness()
  assert.equal(engine.probe().voicesLive, false)
  engine.update({...base, rpm: 3000, speedMs: 12, throttle: 1})
  const p = engine.probe()
  assert.equal(p.voicesLive, true)
  assert.equal(p.counts.voiceBuilds, 1)
  assert.equal(p.rpm, 3000)
  assert.ok(p.engineHz > 90 && p.tyreGain > 0)
  engine.update({...base, rpm: 3200, speedMs: 13, throttle: 1})
  assert.equal(engine.probe().counts.voiceBuilds, 1, 'voices are reused frame to frame')
  assert.ok(ctx.live.size > 0)
})

test('suspended context (autoplay gate) builds nothing', () => {
  const {ctx, engine} = harness()
  ctx.state = 'suspended'
  engine.update({...base, speedMs: 10})
  assert.equal(engine.probe().voicesLive, false)
  assert.equal(engine.probe().counts.voiceBuilds, 0)
})

test('mute event silences and releases nodes; unmute resumes on next frame', () => {
  const {ctx, events, engine, flush} = harness()
  engine.update({...base, speedMs: 10, throttle: .5})
  events.dispatchEvent(new CustomEvent('glol:ride-sound', {detail: true}))
  assert.equal(engine.probe().muted, true)
  assert.equal(engine.probe().voicesLive, false)
  flush()
  assert.equal(ctx.live.size, 0, 'all nodes disconnected after release')
  engine.update({...base, speedMs: 10, throttle: .5})
  assert.equal(engine.probe().voicesLive, false, 'stays silent while muted')
  events.dispatchEvent(new CustomEvent('glol:ride-sound', {detail: false}))
  engine.update({...base, speedMs: 10, throttle: .5})
  assert.equal(engine.probe().voicesLive, true)
})

test('starts muted when the saved preference is muted', () => {
  const {engine} = harness({muted: true})
  engine.update({...base, speedMs: 10})
  assert.equal(engine.probe().voicesLive, false)
})

test('engine off and parked releases voices; tab hidden and stop() release too', () => {
  const {ctx, doc, engine, flush} = harness()
  engine.update({...base, speedMs: 5, throttle: .3})
  engine.update({...base, engineOn: false, selector: 'P', speedMs: 0})
  assert.equal(engine.probe().voicesLive, false)
  flush()
  assert.equal(ctx.live.size, 0)
  assert.ok(ctx.stopped >= 5, 'oscillators and noise loop are stopped')

  engine.update({...base, speedMs: 5})
  assert.equal(engine.probe().voicesLive, true)
  doc.hidden = true
  doc.dispatchEvent(new Event('visibilitychange'))
  assert.equal(engine.probe().voicesLive, false)
  flush()
  assert.equal(ctx.live.size, 0)

  engine.update({...base, speedMs: 5})
  engine.stop()
  flush()
  assert.equal(engine.probe().voicesLive, false)
  assert.equal(ctx.live.size, 0)
})

test('hard braking plays one brake hiss, with cooldown; gentle braking does not', () => {
  const {engine} = harness()
  engine.update({...base, speedMs: 20, throttle: 0})
  engine.update({...base, speedMs: 19.98, throttle: -1, braking: true})
  assert.equal(engine.probe().counts.brakeHiss, 0)
  engine.update({...base, speedMs: 19.7, throttle: -1, braking: true})
  assert.equal(engine.probe().counts.brakeHiss, 1)
  engine.update({...base, speedMs: 19.4, throttle: -1, braking: true})
  assert.equal(engine.probe().counts.brakeHiss, 1, 'cooldown prevents repeats')
})

test('dispose removes listeners and stays silent', () => {
  const {ctx, events, engine, flush} = harness()
  engine.update({...base, speedMs: 10})
  engine.dispose()
  flush()
  assert.equal(ctx.live.size, 0)
  events.dispatchEvent(new CustomEvent('glol:ride-sound', {detail: false}))
  engine.update({...base, speedMs: 10})
  assert.equal(engine.probe().voicesLive, false)
})
