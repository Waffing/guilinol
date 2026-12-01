import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import * as THREE from 'three'
import {
  createWebGLRestoreWatchdog,
  readWebGLDprPenalty,
  tryRecoveryAutoReload,
} from '../web/src/lib/webgl-recovery.ts'
import { DisplayScenePass } from '../web/src/look/post.ts'
import { invalidateSunShadows, sunShadows } from '../web/src/look/sun-shadows.ts'
import { renderMirror, resetWaterMirror, waterMaterial } from '../web/src/look/water.ts'

function memoryStorage() {
  const map = new Map()
  return {
    getItem(k) { return map.has(k) ? map.get(k) : null },
    setItem(k, v) { map.set(k, String(v)) },
  }
}

test('createWebGLRestoreWatchdog pauses 8s countdown in background, saves & reloads once per 10 min, and downgrades on >=2 losses', () => {
  const storage = memoryStorage()
  let now = 100_000
  let visible = true
  let quality = 'mid'
  let dpr = 1.5
  let saves = 0
  let reloads = 0
  let manualFallbacks = 0
  let nextTimerId = 1
  const timers = new Map()
  const reports = []

  const setTimer = (fn, ms) => {
    const id = nextTimerId++
    timers.set(id, { fn, due: now + ms })
    return id
  }
  const clearTimer = (id) => { timers.delete(id) }
  const advance = (ms) => {
    now += ms
    for (const [id, entry] of [...timers]) {
      if (entry.due <= now) {
        timers.delete(id)
        entry.fn()
      }
    }
  }

  const wd = createWebGLRestoreWatchdog({
    timeoutMs: 8_000,
    windowMs: 10 * 60_000,
    storage,
    isVisible: () => visible,
    now: () => now,
    setTimer,
    clearTimer,
    getQuality: () => quality,
    getDpr: () => dpr,
    onDowngrade() {
      if (quality === 'mid') quality = 'low'
      dpr = Math.max(0.75, dpr - 0.25)
      return true
    },
    onBeforeReload() { saves++ },
    reload() { reloads++ },
    onManualFallback() { manualFallbacks++ },
    onReport(r) { reports.push(r) },
  })

  // Loss #1: visible 4s -> hidden 30s (must NOT trigger timeout in background) -> visible 3s -> restored.
  wd.onLost()
  assert.equal(wd.waiting, true)
  advance(4_000)
  assert.equal(reloads, 0)
  visible = false
  wd.setVisible(false)
  advance(30_000)
  assert.equal(reloads, 0)
  assert.equal(wd.waiting, true)
  visible = true
  wd.setVisible(true)
  advance(3_000)
  assert.equal(reloads, 0)
  wd.onRestored()
  assert.equal(wd.waiting, false)
  assert.equal(reports.length, 1)
  assert.equal(reports[0].recovered, true)
  assert.equal(reports[0].action, 'restored')
  assert.equal(reports[0].downgraded, false)

  // Loss #2 within 10 min -> triggers quality/DPR step-down + persists DPR penalty,
  // and after 8s visible without restore -> saves & triggers 1st auto-reload.
  advance(5_000)
  wd.onLost()
  assert.equal(quality, 'low')
  assert.equal(dpr, 1.25)
  assert.equal(readWebGLDprPenalty(storage, now), 0.25)
  advance(7_999)
  assert.equal(reloads, 0)
  advance(1)
  assert.equal(saves, 1)
  assert.equal(reloads, 1)
  assert.equal(manualFallbacks, 0)
  assert.equal(reports.at(-1).action, 'auto-reload')
  assert.equal(reports.at(-1).downgraded, true)

  // Loss #3 within 10 min -> shared reload debounce blocks 2nd reload and stays on manual banner.
  assert.equal(tryRecoveryAutoReload(storage, now + 1_000), false)
  wd.onLost()
  advance(8_000)
  assert.equal(reloads, 1)
  assert.equal(manualFallbacks, 1)
  assert.equal(reports.at(-1).action, 'manual-banner')

  // After 10 min window passes, auto-reload is permitted once again.
  advance(10 * 60_000 + 1)
  assert.equal(tryRecoveryAutoReload(storage, now), true)
  wd.dispose()
})

test('WebKit createShader()->null mid-frame context loss restores RT in finally and bubbles to draw() boundary', () => {
  let lost = false
  const prevTarget = { id: 'caller-rt' }
  let activeTarget = prevTarget

  // Stub WebKit behavior: createShader() returns null once context drops, then shaderSource throws WebKit TypeError.
  const fakeGl = {
    isContextLost: () => lost,
    createShader: () => (lost ? null : { id: 'shader' }),
    shaderSource(shader) {
      if (!shader) {
        throw new TypeError("Argument 1 ('shader') to WebGL2RenderingContext.shaderSource must be an instance of WebGLShader")
      }
    },
  }

  const mockRenderer = /** @type {any} */ ({
    outputColorSpace: THREE.SRGBColorSpace,
    toneMapping: THREE.NoToneMapping,
    autoClear: true,
    shadowMap: { enabled: false, autoUpdate: false, needsUpdate: false },
    getContext: () => fakeGl,
    getDrawingBufferSize: (out) => { out.set(1280, 720); return out },
    getRenderTarget: () => activeTarget,
    setRenderTarget(rt) { activeTarget = rt },
    getClearAlpha: () => 1,
    getClearColor: (out) => out.set(0x000000),
    setClearColor() {},
    setClearAlpha() {},
    clear() {},
    render() {
      lost = true
      const sh = fakeGl.createShader()
      fakeGl.shaderSource(sh, 'void main(){}')
    },
  })
  const scene = new THREE.Scene()
  const cam = new THREE.PerspectiveCamera()

  // 1) renderMirror restores caller RT & invalidates mirror cache in finally while letting mid-frame throw bubble to draw().
  let mirrorCaught = null
  try {
    renderMirror(mockRenderer, scene, cam, 150, false, true)
  } catch (err) {
    assert.equal(activeTarget, prevTarget)
    if (fakeGl.isContextLost()) {
      mirrorCaught = err
      mockRenderer.setRenderTarget(null)
    } else {
      throw err
    }
  }
  assert.ok(mirrorCaught instanceof TypeError)
  assert.equal(activeTarget, null)
  assert.equal(waterMaterial.uniforms.uMirrorReady.value, 0)

  // Already-lost pre-entry short-circuits cleanly without throwing.
  assert.doesNotThrow(() => {
    renderMirror(mockRenderer, scene, cam, 150, false, true)
  })

  // resetWaterMirror clears reuse cache without replacing mirrorTarget.
  waterMaterial.uniforms.uMirrorReady.value = 1
  const existingTex = waterMaterial.uniforms.tMirror.value
  resetWaterMirror()
  assert.equal(waterMaterial.uniforms.uMirrorReady.value, 0)
  assert.equal(waterMaterial.uniforms.tMirror.value, existingTex)

  // 2) DisplayScenePass restores toneMapping, colorSpace, isXRRenderTarget and caller RT in finally when mid-frame WebKit throw bubbles to draw() boundary.
  lost = false
  activeTarget = prevTarget
  const pass = new DisplayScenePass(scene, cam)
  const offscreen = /** @type {any} */ ({
    texture: { colorSpace: THREE.LinearSRGBColorSpace },
    isXRRenderTarget: false,
  })
  let caughtByOuterDraw = null
  try {
    pass.render(mockRenderer, offscreen, null, 0, false)
  } catch (err) {
    // Simulates draw() outermost try/catch: discard iff context is lost, reset RT to null.
    if (fakeGl.isContextLost()) {
      caughtByOuterDraw = err
      mockRenderer.setRenderTarget(null)
    } else {
      throw err
    }
  }
  assert.ok(caughtByOuterDraw instanceof TypeError)
  assert.equal(offscreen.texture.colorSpace, THREE.LinearSRGBColorSpace)
  assert.equal(offscreen.isXRRenderTarget, false)
  assert.equal(mockRenderer.toneMapping, THREE.NoToneMapping)
  assert.equal(activeTarget, null)

  // When context is already lost before entering DisplayScenePass, render short-circuits cleanly without throwing.
  assert.doesNotThrow(() => {
    pass.render(mockRenderer, offscreen, null, 0, false)
  })
})

test('invalidateSunShadows forces shadowMap.needsUpdate=true on the very first frame after context restore', async () => {
  const { env } = await import('../web/src/look/time.ts')
  const prevSun = env.sunDir.clone()
  const prevNight = env.night
  env.sunDir.set(0.3, 0.9, 0.3).normalize()
  env.night = 0
  try {
    const scene = new THREE.Scene()
    const cam = new THREE.PerspectiveCamera()
    const light = new THREE.DirectionalLight()
    light.shadow.map = /** @type {any} */ ({ dispose() {} })
    light.shadow.mapSize.set(1024, 1024)
    const renderer = /** @type {any} */ ({
      getContext: () => ({ isContextLost: () => false }),
      shadowMap: { enabled: false, autoUpdate: false, needsUpdate: false, type: 0 },
    })

    const stepShadows = sunShadows(renderer, scene, cam, light)
    const settings = { enabled: true, strength: 0.5, softness: 2, mapSize: 1024, updateEvery: 10, moveThreshold: 20, distance: 120 }
    const focus = new THREE.Vector3(0, 150, 0)

    stepShadows('mid', settings, focus, false)
    assert.equal(renderer.shadowMap.needsUpdate, true)

    renderer.shadowMap.needsUpdate = false
    stepShadows('mid', settings, focus, false)
    assert.equal(renderer.shadowMap.needsUpdate, false)

    invalidateSunShadows()
    stepShadows('mid', settings, focus, false)
    assert.equal(renderer.shadowMap.needsUpdate, true)
  } finally {
    env.sunDir.copy(prevSun)
    env.night = prevNight
  }
})

test('PR1 structural regression guards: creator-stage shootStaged try/finally, no deeplink fault pollution, no manual post rebuild', () => {
  const creatorSrc = readFileSync(new URL('../web/src/ui/creator-stage.ts', import.meta.url), 'utf8')
  const shootIdx = creatorSrc.indexOf('function shootStaged()')
  assert.ok(shootIdx > 0)
  const shootBody = creatorSrc.slice(shootIdx, creatorSrc.indexOf('\n  function resize()', shootIdx))
  // Context-lost guard must appear BEFORE hiding env/model or calling scene.add(s.m.scene).
  const lostCheckIdx = shootBody.indexOf('if (contextLost || isRendererContextLost(renderer))')
  const hideEnvIdx = shootBody.indexOf('env.group.visible = false')
  const addSceneIdx = shootBody.indexOf('scene.add(s.m.scene)')
  assert.ok(lostCheckIdx > 0 && lostCheckIdx < hideEnvIdx && lostCheckIdx < addSceneIdx)
  // Cleanup must live inside finally: scissorTest/viewport/scene.remove/visible/jobRunning = false.
  const finallyIdx = shootBody.indexOf('} finally {')
  assert.ok(finallyIdx > addSceneIdx)
  const finallyBlock = shootBody.slice(finallyIdx)
  assert.ok(finallyBlock.includes('renderer.setScissorTest(false)'))
  assert.ok(finallyBlock.includes('renderer.setViewport(0, 0, full.x, full.y)'))
  assert.ok(finallyBlock.includes('scene.remove(s.m.scene)'))
  assert.ok(finallyBlock.includes('env.group.visible = prevEnvVisible'))
  assert.ok(finallyBlock.includes('model.scene.visible = prevModelVisible'))
  assert.ok(finallyBlock.includes('jobRunning = false'))

  // deeplink.ts must not include fault unconditionally.
  const deeplinkSrc = readFileSync(new URL('../web/src/deeplink.ts', import.meta.url), 'utf8')
  assert.equal(deeplinkSrc.includes("'fault'"), false)

  // post.ts must not carry manual dispose() or disposed flag.
  const postSrc = readFileSync(new URL('../web/src/look/post.ts', import.meta.url), 'utf8')
  assert.equal(postSrc.includes('let disposed'), false)

  // sun-shadows.ts must not hoist material tracking to module-level shared state.
  const sunSrc = readFileSync(new URL('../web/src/look/sun-shadows.ts', import.meta.url), 'utf8')
  assert.equal(sunSrc.includes('shadowPatched'), false)

  // main.ts must not pass unregistered 'webglRecovery' to /api/telemetry record() (would 400-drop the whole batch)
  // and must refresh webglDprPenalty inside downgradeForContextLoss so adaptiveDpr does not pull DPR back up.
  const mainSrc = readFileSync(new URL('../web/src/main.ts', import.meta.url), 'utf8')
  assert.equal(mainSrc.includes("record('webglRecovery'"), false)
  assert.ok(mainSrc.includes("breadcrumb('webglRecovery'"))
  // IDOK-715 H/9：上下文丢失只留 breadcrumb
  const telemetrySrc = readFileSync(new URL('../web/src/telemetry.ts', import.meta.url), 'utf8')
  assert.ok(telemetrySrc.includes("breadcrumb('webglContextLost'"))
  assert.equal(telemetrySrc.includes("captureSignal('WebGL context lost'"), false)
  // IDOK-715 W：恢复成功不再上报，只有未恢复才发一条 error
  assert.ok(mainSrc.includes("if (!report.recovered) captureSignal('webgl_recovery_failed'"))
  assert.equal(mainSrc.includes("captureSignal('webgl_recovery'"), false)
  assert.ok(mainSrc.includes('let webglDprPenalty = readWebGLDprPenalty('))
  const dgIdx = mainSrc.indexOf('downgradeForContextLoss = () => {')
  assert.ok(dgIdx > 0)
  const dgBody = mainSrc.slice(dgIdx, mainSrc.indexOf('\n  const viewportSize=', dgIdx))
  assert.ok(dgBody.includes('webglDprPenalty = nextPenalty'))
})
