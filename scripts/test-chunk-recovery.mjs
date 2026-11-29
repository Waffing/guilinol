import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  StaleChunkModuleError,
  assertModuleExports,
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

test('FRONTEND-3 root cause: update-check.ts must NOT preventDefault() on vite:preloadError (which resolves import() to undefined)', async () => {
  const { readFileSync } = await import('node:fs')
  const src = readFileSync('web/src/ui/update-check.ts', 'utf8')
  const idx = src.indexOf("addEventListener('vite:preloadError'")
  assert.ok(idx >= 0, 'Expected vite:preloadError listener in update-check.ts')
  const block = src.slice(idx, idx + 320)
  assert.equal(/\bevent\.preventDefault\s*\(/.test(block), false, 'vite:preloadError listener must not call event.preventDefault()')
})
