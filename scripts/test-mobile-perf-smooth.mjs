// IDOK-672 — unit tests for adaptive DPR hysteresis, fixed-timestep visual pose interpolation,
// and strict mobile default render-range resolution (preserving touchscreen laptops & desktop).
// Run: node --import tsx --test scripts/test-mobile-perf-smooth.mjs
import assert from 'node:assert/strict'
import {test} from 'node:test'
import {AdaptiveDprController, initialAdaptiveDpr} from '../web/src/lib/adaptive-dpr.ts'
import {PoseInterpolator} from '../web/src/walk/pose-interp.ts'
import {
  RENDER_RADIUS_DEFAULT,
  RENDER_RADIUS_MOBILE_DEFAULT,
  isStrictMobileDevice,
  loadRenderConfig,
  resetRenderConfig,
} from '../web/src/render-config.ts'

function feedWindow(ctrl, count, {elapsedMs, mainMs, startNow, currentDpr, bounds}) {
  let out = null
  let now = startNow
  for (let i = 0; i < count; i++) {
    now += elapsedMs
    const next = ctrl.sample({elapsedMs, mainMs, nowMs: now, currentDpr, bounds})
    if (next !== null) out = next
  }
  return {next: out, now}
}

test('AdaptiveDprController ignores pure CPU stalls and drops only on GPU/fillrate pressure or hard stall', () => {
  const bounds = {min: 0.75, max: 1.1}
  assert.equal(initialAdaptiveDpr(bounds, true), 1.0)
  assert.equal(initialAdaptiveDpr({min: 0.75, max: 1.5}, false), 1.5)

  const ctrl = new AdaptiveDprController({mobile: true})
  let dpr = initialAdaptiveDpr(bounds, true)

  // 35ms frame with 30ms CPU main thread (85.7% CPU-bound, < 48ms hardDown) -> do NOT blur screen!
  const cpuRes = feedWindow(ctrl, 30, {elapsedMs: 35, mainMs: 30, startNow: 10000, currentDpr: dpr, bounds})
  assert.equal(cpuRes.next, null, 'must not drop DPR when bottleneck is main-thread CPU')

  // 35ms frame with 10ms CPU main thread (GPU-bound) -> step down 1.0 -> 0.9
  const gpuRes = feedWindow(ctrl, 30, {elapsedMs: 35, mainMs: 10, startNow: cpuRes.now, currentDpr: dpr, bounds})
  assert.equal(gpuRes.next, 0.9)
  dpr = gpuRes.next

  // Cooldown (5000ms) prevents immediate second drop within 1s
  const coolRes = feedWindow(ctrl, 30, {elapsedMs: 35, mainMs: 10, startNow: gpuRes.now, currentDpr: dpr, bounds})
  assert.equal(coolRes.next, null, 'cooldown must suppress rapid consecutive downsteps')

  // After cooldown expires, GPU pressure steps down 0.9 -> 0.8
  const gpuRes2 = feedWindow(ctrl, 30, {elapsedMs: 35, mainMs: 10, startNow: gpuRes.now + 6000, currentDpr: dpr, bounds})
  assert.equal(gpuRes2.next, 0.8)
})

test('AdaptiveDprController recovers on steady 60Hz (16.7ms) after 2 calm windows and locks ceiling on ping-pong', () => {
  const bounds = {min: 0.75, max: 1.1}
  const ctrl = new AdaptiveDprController({mobile: true})
  let dpr = 0.9

  // First 60Hz window (16.7ms < 18.5ms) -> streak=1, must not step up yet
  const w1 = feedWindow(ctrl, 30, {elapsedMs: 16.7, mainMs: 6, startNow: 20000, currentDpr: dpr, bounds})
  assert.equal(w1.next, null)

  // Second consecutive 60Hz window -> recovers 0.9 -> 1.0
  const w2 = feedWindow(ctrl, 30, {elapsedMs: 16.7, mainMs: 6, startNow: w1.now, currentDpr: dpr, bounds})
  assert.equal(w2.next, 1.0)
  dpr = w2.next

  // Immediate GPU pressure after stepping up -> drops back to 0.9 AND locks ceiling at 0.9 for 30s
  const drop = feedWindow(ctrl, 30, {elapsedMs: 36, mainMs: 8, startNow: w2.now + 6000, currentDpr: dpr, bounds})
  assert.equal(drop.next, 0.9)
  dpr = drop.next

  // Even after 2 fast windows & upCooldown within lock window, must NOT oscillate back up to 1.0!
  const calm1 = feedWindow(ctrl, 30, {elapsedMs: 16.6, mainMs: 5, startNow: drop.now + 9000, currentDpr: dpr, bounds})
  const calm2 = feedWindow(ctrl, 30, {elapsedMs: 16.6, mainMs: 5, startNow: calm1.now, currentDpr: dpr, bounds})
  assert.equal(calm2.next, null, 'oscillation ceiling lock must prevent ping-pong back up')
})

test('PoseInterpolator eliminates 1-vs-2 substep velocity judder and wraps angles across pi', () => {
  const interp = new PoseInterpolator()
  const step = 1 / 60
  const speed = 9.0 // m/s running
  let physX = 0
  let acc = 0
  interp.snap(physX, 150, 0, 0)

  // Simulate 40 FPS (25ms frames): substeps alternate 1, 2, 1, 2...
  const visSpeeds = []
  let prevVisX = 0
  const out = {x: 0, y: 0, z: 0, yaw: 0}
  for (let frame = 0; frame < 20; frame++) {
    const dt = 0.025
    acc += dt
    interp.syncBeforeSubsteps(physX, 150, 0)
    while (acc >= step - 1e-7) {
      acc = Math.max(0, acc - step)
      interp.beginSubstep(physX, 150, 0)
      physX += speed * step
      interp.endSubstep(physX, 150, 0)
    }
    interp.sample(acc / step, physX, 150, 0, undefined, false, out)
    if (frame > 0) visSpeeds.push((out.x - prevVisX) / dt)
    prevVisX = out.x
  }
  for (const v of visSpeeds) {
    assert.ok(Math.abs(v - speed) < 1e-4, `expected smooth ${speed} m/s, got ${v}`)
  }

  // Heading interpolation across +pi -> -pi wraparound
  const yawInterp = new PoseInterpolator()
  yawInterp.snap(0, 0, 0, Math.PI - 0.1)
  yawInterp.beginSubstep(0, 0, 0, Math.PI - 0.1)
  yawInterp.endSubstep(1, 0, 0, -Math.PI + 0.1)
  const mid = yawInterp.sample(0.5, 1, 0, 0, -Math.PI + 0.1)
  assert.ok(Math.abs(Math.abs(mid.yaw) - Math.PI) < 1e-5, `expected angle wrap near pi, got ${mid.yaw}`)

  // External teleport auto-snaps without dragging from old position
  interp.syncBeforeSubsteps(500, 160, -200)
  const snapped = interp.sample(0.2, 500, 160, -200)
  assert.equal(snapped.x, 500)
  assert.equal(snapped.y, 160)
  assert.equal(snapped.z, -200)
})

test('render-config defaults strict mobile to 256m fast while preserving desktop and touchscreen laptops at 480m', t => {
  const prevMatchMedia = globalThis.matchMedia
  t.after(() => {
    if (prevMatchMedia === undefined) delete globalThis.matchMedia
    else globalThis.matchMedia = prevMatchMedia
  })

  // Node / no matchMedia -> desktop balanced 480m
  delete globalThis.matchMedia
  assert.equal(isStrictMobileDevice(), false)
  assert.deepEqual(loadRenderConfig(new URLSearchParams('')), {preset: 'balanced', radius: RENDER_RADIUS_DEFAULT, source: 'default'})

  // Strict phone/tablet: pointer:coarse = true, any-pointer:fine = false -> fast 256m
  globalThis.matchMedia = q => ({matches: q.includes('coarse') && !q.includes('fine')})
  assert.equal(isStrictMobileDevice(), true)
  assert.deepEqual(loadRenderConfig(new URLSearchParams('')), {preset: 'fast', radius: RENDER_RADIUS_MOBILE_DEFAULT, source: 'default'})
  assert.deepEqual(resetRenderConfig(), {preset: 'fast', radius: RENDER_RADIUS_MOBILE_DEFAULT, source: 'default'})
  // Explicit URL override still wins on mobile
  assert.deepEqual(loadRenderConfig(new URLSearchParams('range=balanced')), {preset: 'balanced', radius: 480, source: 'url'})

  // Touchscreen Windows laptop: pointer:coarse = true AND any-pointer:fine = true -> desktop 480m!
  globalThis.matchMedia = () => ({matches: true})
  assert.equal(isStrictMobileDevice(), false)
  assert.deepEqual(loadRenderConfig(new URLSearchParams('')), {preset: 'balanced', radius: RENDER_RADIUS_DEFAULT, source: 'default'})
})
