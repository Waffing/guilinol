import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import {
  StaleChunkModuleError,
  assertModuleExports,
  createGuardedChunkLoader,
  fetchLiveBuildSha,
  isChunkLoadError,
  runChunkRecovery,
  tryDebouncedReload,
} from '../web/src/lib/chunk-recovery.ts'

test('isChunkLoadError recognizes Chrome/Safari/Firefox dynamic import and Vite CSS preload failures', () => {
  assert.equal(isChunkLoadError(new TypeError('Failed to fetch dynamically imported module: https://glol.rcpd.cc/assets/session-ChJfQ_dz.js')), true)
  assert.equal(isChunkLoadError(new TypeError('error loading dynamically imported module: https://glol.rcpd.cc/assets/feedback-DXID7JWt.js')), true)
  assert.equal(isChunkLoadError(new TypeError('Importing a module script failed.')), true)
  assert.equal(isChunkLoadError(new Error('Unable to preload CSS for /assets/dialogue-DrJUto5v.css')), true)
  assert.equal(isChunkLoadError(new Error('Cannot read properties of null')), false)
  assert.equal(isChunkLoadError(null), false)
})

test('tryDebouncedReload allows at most one reload per build inside cooldown and never loops', () => {
  const store = new Map()
  const storage = {
    getItem: key => store.get(key) ?? null,
    setItem: (key, value) => store.set(key, value),
  }

  // First attempt on build A succeeds
  assert.equal(tryDebouncedReload(storage, 'aaaa1111', 1000, 60_000), true)
  // Immediate second attempt on build A is blocked (no infinite reload loop)
  assert.equal(tryDebouncedReload(storage, 'aaaa1111', 5000, 60_000), false)
  // After cooldown expires, reload is permitted again
  assert.equal(tryDebouncedReload(storage, 'aaaa1111', 65_000, 60_000), true)
  // New build SHA resets debounce immediately
  assert.equal(tryDebouncedReload(storage, 'bbbb2222', 66_000, 60_000), true)

  // Broken storage fails safely without throwing
  const broken = { getItem() { throw new Error('denied') }, setItem() { throw new Error('denied') } }
  assert.equal(tryDebouncedReload(broken, 'aaaa1111', 1000), false)
})

test('fetchLiveBuildSha validates SHA format and rejects non-OK/malformed responses', async () => {
  const valid = await fetchLiveBuildSha(async () => new Response(JSON.stringify({ sha: '518c9550bda9c3d7cc0e0333bbbae962c013e661' }), { status: 200 }))
  assert.equal(valid, '518c9550bda9c3d7cc0e0333bbbae962c013e661')

  const badSha = await fetchLiveBuildSha(async () => new Response(JSON.stringify({ sha: 'not-a-sha!' }), { status: 200 }))
  assert.equal(badSha, null)

  const html = await fetchLiveBuildSha(async () => new Response('<html>502</html>', { status: 502 }))
  assert.equal(html, null)
})

test('runChunkRecovery with force:true recovers generic Safari/Chrome preload errors instead of silently swallowing them', async () => {
  const store = new Map()
  const storage = {
    getItem: key => store.get(key) ?? null,
    setItem: (key, value) => store.set(key, value),
  }

  // Without force, generic TypeError is not treated as a chunk error.
  let called = false
  const ignored = await runChunkRecovery(new TypeError('Load failed'), {
    buildSha: 'aaaa1111',
    fetchLiveSha: async () => { called = true; return 'bbbb2222' },
    storage,
    reload() {},
    showRefresh() {},
    notifyToast() {},
  })
  assert.equal(ignored, false)
  assert.equal(called, false)

  // With force:true (e.g. vite:preloadError), Safari "Load failed" checks /version.json and auto-reloads once on new SHA.
  let reloads = 0
  const pills = []
  const toasts = []
  const handledSafari = await runChunkRecovery(
    new TypeError('Load failed'),
    {
      buildSha: 'aaaa1111',
      fetchLiveSha: async () => 'bbbb2222',
      storage,
      reload() { reloads++ },
      showRefresh(label) { pills.push(label) },
      notifyToast(text) { toasts.push(text) },
    },
    { force: true },
  )
  assert.equal(handledSafari, true)
  assert.equal(reloads, 1)
  assert.deepEqual(pills, [])

  // With force:true and same SHA / offline, Chrome "Failed to fetch" surfaces refresh pill + toast (never silent).
  const handledChrome = await runChunkRecovery(
    new TypeError('Failed to fetch'),
    {
      buildSha: 'aaaa1111',
      fetchLiveSha: async () => null,
      storage,
      reload() { reloads++ },
      showRefresh(label) { pills.push(label) },
      notifyToast(text) { toasts.push(text) },
    },
    { force: true },
  )
  assert.equal(handledChrome, true)
  assert.equal(reloads, 1)
  assert.deepEqual(pills, ['模块加载失败，请刷新重试'])
  assert.equal(toasts.length, 1)
})

test('FRONTEND-3: missing preloadWalk export throws StaleChunkModuleError and triggers chunk recovery instead of white screen', async () => {
  assert.throws(
    () => assertModuleExports(undefined, './walk', ['preloadWalk', 'walk']),
    err => err instanceof StaleChunkModuleError && err.moduleLabel === './walk' && isChunkLoadError(err),
  )
  assert.throws(
    () => assertModuleExports({ walk() {} }, './walk', ['preloadWalk', 'walk']),
    err => err instanceof StaleChunkModuleError && err.missingExports.includes('preloadWalk') && isChunkLoadError(err),
  )
  assert.equal(
    isChunkLoadError(new TypeError("Cannot read properties of undefined (reading 'preloadWalk')")),
    true,
  )

  const ok = assertModuleExports({ preloadWalk() {}, walk() {} }, './walk', ['preloadWalk', 'walk'])
  assert.equal(typeof ok.preloadWalk, 'function')

  // Stale chunk error without force still triggers recovery (reload on new SHA, or refresh pill when offline).
  const store = new Map()
  const storage = { getItem: k => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) }
  let reloads = 0
  const pills = []
  const toasts = []
  const err = new StaleChunkModuleError('./walk', ['preloadWalk'])

  const recoveredNewSha = await runChunkRecovery(err, {
    buildSha: 'old1111',
    fetchLiveSha: async () => 'new2222',
    storage,
    reload() { reloads++ },
    showRefresh(label) { pills.push(label) },
    notifyToast(text) { toasts.push(text) },
  })
  assert.equal(recoveredNewSha, true)
  assert.equal(reloads, 1)

  const recoveredOffline = await runChunkRecovery(err, {
    buildSha: 'old1111',
    fetchLiveSha: async () => null,
    storage,
    reload() { reloads++ },
    showRefresh(label) { pills.push(label) },
    notifyToast(text) { toasts.push(text) },
  })
  assert.equal(recoveredOffline, true)
  assert.equal(pills.length, 1)
  assert.equal(toasts.length, 1)
})

test('createGuardedChunkLoader stops hot-path retries after failure and routes chunk errors to recovery once', async () => {
  // 1) Stale/404 chunk failure: triggers onChunkError once, then 60 subsequent render frames do NOT re-invoke load().
  let loadCalls = 0
  const chunkErrors = []
  const errors = []
  const staleErr = new TypeError('Failed to fetch dynamically imported module: https://glol.rcpd.cc/assets/gfx-high-abc.js')
  const loader = createGuardedChunkLoader({
    async load() {
      loadCalls++
      throw staleErr
    },
    onLoaded() { assert.fail('should not resolve') },
    onChunkError(err) { chunkErrors.push(err) },
    onError(err) { errors.push(err) },
  })

  assert.equal(loader.maybeLoad(), true)
  assert.equal(loader.state, 'loading')
  // Concurrent frame while in flight must not start a second load.
  assert.equal(loader.maybeLoad(), false)
  await new Promise(resolve => setTimeout(resolve, 0))
  assert.equal(loader.state, 'failed')
  assert.equal(loadCalls, 1)
  assert.equal(chunkErrors.length, 1)
  assert.equal(chunkErrors[0], staleErr)
  assert.equal(errors.length, 1)

  // Simulate 60 subsequent render frames on high quality: zero retries, zero extra warnings.
  for (let frame = 0; frame < 60; frame++) {
    assert.equal(loader.maybeLoad(), false)
  }
  assert.equal(loadCalls, 1)
  assert.equal(chunkErrors.length, 1)
  assert.equal(errors.length, 1)

  // 2) Non-chunk error: also stops retries, does NOT trigger onChunkError.
  let otherLoads = 0
  let otherChunkRecoveries = 0
  const otherLoader = createGuardedChunkLoader({
    async load() {
      otherLoads++
      throw new Error('WebGL shader unsupported')
    },
    onLoaded() {},
    onChunkError() { otherChunkRecoveries++ },
  })
  assert.equal(otherLoader.maybeLoad(), true)
  await new Promise(resolve => setTimeout(resolve, 0))
  assert.equal(otherLoader.state, 'failed')
  for (let frame = 0; frame < 10; frame++) assert.equal(otherLoader.maybeLoad(), false)
  assert.equal(otherLoads, 1)
  assert.equal(otherChunkRecoveries, 0)

  // 3) Structural check on web/src/look/post.ts: uses createGuardedChunkLoader, triggers recoverFromChunkError(error, {force:true}), no loading=false reset.
  const postSrc = readFileSync(new URL('../web/src/look/post.ts', import.meta.url), 'utf8')
  assert.ok(postSrc.includes('createGuardedChunkLoader('))
  assert.ok(postSrc.includes('recoverFromChunkError(error,{force:true})'))
  assert.equal(postSrc.includes('loading=false'), false)
})

test('FRONTEND-3 root cause: update-check.ts must NOT preventDefault() on vite:preloadError (which resolves import() to undefined)', async () => {
  const { readFileSync } = await import('node:fs')
  const src = readFileSync('web/src/ui/update-check.ts', 'utf8')
  const idx = src.indexOf("addEventListener('vite:preloadError'")
  assert.ok(idx >= 0, 'Expected vite:preloadError listener in update-check.ts')
  const block = src.slice(idx, idx + 320)
  assert.equal(/\bevent\.preventDefault\s*\(/.test(block), false, 'vite:preloadError listener must not call event.preventDefault()')
})

test('IDOK-784: createGuardedChunkLoader catches throwing onLoaded and supports generation-safe reset()', async () => {
  const errors = []
  const boom = new TypeError("null is not an object (evaluating 'a.getContext().getContextAttributes().alpha')")
  const loader = createGuardedChunkLoader({
    async load() { return 1 },
    onLoaded() { throw boom },
    onError(err) { errors.push(err) },
  })
  assert.equal(loader.maybeLoad(), true)
  await new Promise(resolve => setTimeout(resolve, 0))
  assert.equal(loader.state, 'failed')
  assert.deepEqual(errors, [boom])

  // reset() drops a stale in-flight load() and permits a fresh attempt.
  const resolvers = []
  const delivered = []
  const resettable = createGuardedChunkLoader({
    load() { return new Promise(resolve => resolvers.push(resolve)) },
    onLoaded(val) { delivered.push(val) },
  })
  assert.equal(resettable.maybeLoad(), true)
  assert.equal(resettable.state, 'loading')
  resettable.reset()
  assert.equal(resettable.state, 'idle')
  assert.equal(resettable.maybeLoad(), true)
  resolvers[0]('stale')
  resolvers[1]('fresh')
  await new Promise(resolve => setTimeout(resolve, 0))
  assert.deepEqual(delivered, ['fresh'])
  assert.equal(resettable.state, 'loaded')
})

test('IDOK-784: high effects are discarded on context loss and reloaded via maybeLoad() on webglcontextrestored', async () => {
  const { createHighEffectsGuard } = await import('../web/src/look/high-effects-guard.ts')
  let lost = true
  let quality = 'high'
  let loadCount = 0
  const passes = ['scene', 'glow', 'aa']
  const events = []
  const composer = {
    addPass(pass, index) {
      if (lost) throw new TypeError("null is not an object (evaluating 'a.getContext().getContextAttributes().alpha')")
      passes.splice(index, 0, pass)
    },
    removePass(pass) {
      const idx = passes.indexOf(pass)
      if (idx >= 0) passes.splice(idx, 1)
    },
  }
  const guard = createHighEffectsGuard({
    composer,
    contextLost: () => lost,
    passes: loaded => [[loaded.rays, () => passes.indexOf('glow')], [loaded.focus, () => passes.indexOf('aa')]],
    resetLoader: () => loader.reset(),
    reloadHigh: () => { loader.maybeLoad() },
    isHighRequested: () => quality === 'high',
    onDiscarded: stage => events.push(`discarded:${stage}`),
    onAttached: () => events.push('attached'),
    onFallbackLow: () => { quality = 'low'; events.push('fallback') },
  })
  const loader = createGuardedChunkLoader({
    async load() {
      loadCount++
      return { rays: `rays-${loadCount}`, focus: `focus-${loadCount}` }
    },
    onLoaded(loaded) { guard.onLoaded(loaded) },
    onError(err) { guard.onLoadError(err, false) },
  })

  // 1) Load resolves while WebGL context is lost -> result discarded, no TypeError, no addPass.
  assert.equal(loader.maybeLoad(), true)
  await new Promise(resolve => setTimeout(resolve, 0))
  assert.equal(loadCount, 1)
  assert.equal(guard.high, undefined)
  assert.equal(guard.awaitingRestore, true)
  assert.deepEqual(passes, ['scene', 'glow', 'aa'])
  assert.deepEqual(events, ['discarded:entry'])

  // 2) Calling onContextRestored while still lost is a no-op.
  assert.equal(guard.onContextRestored(), false)
  assert.equal(loadCount, 1)

  // 3) Context restores -> resets loader and re-invokes maybeLoad() -> fresh passes attach cleanly.
  lost = false
  assert.equal(guard.onContextRestored(), true)
  await new Promise(resolve => setTimeout(resolve, 0))
  assert.equal(loadCount, 2)
  assert.deepEqual(guard.high, { rays: 'rays-2', focus: 'focus-2' })
  assert.equal(guard.awaitingRestore, false)
  assert.deepEqual(passes, ['scene', 'rays-2', 'glow', 'focus-2', 'aa'])
  assert.deepEqual(events, ['discarded:entry', 'attached'])

  // 4) Subsequent restore does not duplicate passes.
  assert.equal(guard.onContextRestored(), false)
  assert.equal(loadCount, 2)
  assert.deepEqual(passes, ['scene', 'rays-2', 'glow', 'focus-2', 'aa'])
})

test('IDOK-784: mid-addPass context loss rolls back partial pass and retries cleanly after restore', async () => {
  const { createHighEffectsGuard } = await import('../web/src/look/high-effects-guard.ts')
  let lost = false
  let loadCount = 0
  const passes = ['glow', 'aa']
  const events = []
  const composer = {
    addPass(pass, index) {
      if (pass === 'focus-1') {
        lost = true
        throw new TypeError("null is not an object (evaluating 'a.getContext().getContextAttributes().alpha')")
      }
      passes.splice(index, 0, pass)
    },
    removePass(pass) {
      const idx = passes.indexOf(pass)
      if (idx >= 0) passes.splice(idx, 1)
    },
  }
  const guard = createHighEffectsGuard({
    composer,
    contextLost: () => lost,
    passes: loaded => [[loaded.rays, () => passes.indexOf('glow')], [loaded.focus, () => passes.indexOf('aa')]],
    resetLoader: () => loader.reset(),
    reloadHigh: () => { loader.maybeLoad() },
    isHighRequested: () => true,
    onDiscarded: stage => events.push(`discarded:${stage}`),
    onAttached: () => events.push('attached'),
    onFallbackLow: () => events.push('fallback'),
  })
  const loader = createGuardedChunkLoader({
    async load() {
      loadCount++
      return { rays: `rays-${loadCount}`, focus: `focus-${loadCount}` }
    },
    onLoaded(loaded) { guard.onLoaded(loaded) },
  })

  loader.maybeLoad()
  await new Promise(resolve => setTimeout(resolve, 0))
  assert.equal(guard.high, undefined)
  assert.equal(guard.failed, false)
  assert.equal(guard.awaitingRestore, true)
  assert.deepEqual(passes, ['glow', 'aa'])
  assert.deepEqual(events, ['discarded:add_pass'])

  lost = false
  assert.equal(guard.onContextRestored(), true)
  await new Promise(resolve => setTimeout(resolve, 0))
  assert.deepEqual(guard.high, { rays: 'rays-2', focus: 'focus-2' })
  assert.deepEqual(passes, ['rays-2', 'glow', 'focus-2', 'aa'])
  assert.deepEqual(events, ['discarded:add_pass', 'attached'])
})

test('IDOK-784: live-context attach failure rolls back partial passes and explicitly degrades to low quality', async () => {
  const { createHighEffectsGuard } = await import('../web/src/look/high-effects-guard.ts')
  let quality = 'high'
  const passes = ['glow', 'aa']
  const failures = []
  const composer = {
    addPass(pass, index) {
      if (pass === 'focus') throw new Error('WebGL RT allocation failed')
      passes.splice(index, 0, pass)
    },
    removePass(pass) {
      const idx = passes.indexOf(pass)
      if (idx >= 0) passes.splice(idx, 1)
    },
  }
  const guard = createHighEffectsGuard({
    composer,
    contextLost: () => false,
    passes: loaded => [[loaded.rays, () => passes.indexOf('glow')], [loaded.focus, () => passes.indexOf('aa')]],
    resetLoader: () => assert.fail('must not reset after permanent failure'),
    reloadHigh: () => assert.fail('must not reload after permanent failure'),
    isHighRequested: () => quality === 'high',
    onFallbackLow: err => {
      quality = 'low'
      failures.push(err.message)
    },
  })

  assert.equal(guard.onLoaded({ rays: 'rays', focus: 'focus' }), false)
  assert.equal(guard.high, undefined)
  assert.equal(guard.failed, true)
  assert.equal(quality, 'low')
  assert.deepEqual(passes, ['glow', 'aa'])
  assert.deepEqual(failures, ['WebGL RT allocation failed'])
  assert.equal(guard.onContextRestored(), false)
})

test('IDOK-784: post.ts guards gfx-high attach on context loss, reloads on webglcontextrestored, and falls back to low', () => {
  const src = readFileSync(new URL('../web/src/look/post.ts', import.meta.url), 'utf8')
  assert.ok(src.includes('createHighEffectsGuard<'))
  assert.ok(src.includes('contextLost:()=>isRendererContextLost(renderer)'))
  assert.ok(src.includes("addEventListener?.('webglcontextrestored'"))
  assert.ok(src.includes('highLoader.reset()'))
  assert.ok(src.includes("state.select('low')"))
  assert.equal(/onLoaded\([^)]*\)\{[^}]*composer\.addPass/.test(src), false)
})
