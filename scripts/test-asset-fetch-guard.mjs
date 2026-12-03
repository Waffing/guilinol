import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { transformSync } from 'esbuild'
import {
  fetchValidatedAsset,
  fetchValidatedWasm,
  loadRapierWasm,
  hasMagicBytes,
  hasWasmMagic,
  isHtmlContentType,
  looksLikeHtmlBytes,
  setAssetFailureReporter,
  verifyKtx2Transcoder,
} from '../web/src/lib/rapier-wasm.ts'

const VALID_WASM = new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]).buffer

test('Rapier backs off across 502 and transport failures without changing diagnostic URLs', async t => {
  const url = '/assets/r.wasm?v=build#hash'
  const delays = [], urls = []
  let recover = true
  t.mock.method(globalThis, 'setTimeout', (callback, delay) => { delays.push(delay); queueMicrotask(callback) })
  t.mock.method(globalThis, 'fetch', async request => {
    urls.push(request)
    if (urls.length === 1) return new Response(null, { status: 502 })
    if (!recover || urls.length === 2) throw new TypeError('Load failed')
    return new Response(VALID_WASM)
  })
  assert.deepEqual(await loadRapierWasm(url), VALID_WASM)
  assert.deepEqual(urls, [url, '/assets/r.wasm?v=build&r=1#hash', '/assets/r.wasm?v=build&r=2#hash'])
  assert.deepEqual(delays, [300, 800])
  recover = false
  urls.length = delays.length = 0
  await assert.rejects(loadRapierWasm(url), error => error.assetFailure.url === url && error.cause.message === 'Load failed')
  assert.deepEqual(delays, [300, 800, 2000, 4000])
  assert.equal(new Set(urls).size, 5)
})

test('fetchValidatedWasm retries once after transient network/HTML/truncation error and returns ArrayBuffer', async () => {
  let calls = 0
  const buf = await fetchValidatedWasm('/assets/rapier.wasm', {
    retries: 1,
    retryDelayMs: 1,
    async fetchFn() {
      calls++
      if (calls === 1) {
        return new Response('<!doctype html><html>502</html>', {
          status: 200,
          headers: { 'content-type': 'text/html; charset=utf-8' },
        })
      }
      return new Response(VALID_WASM, {
        status: 200,
        headers: { 'content-type': 'application/wasm', 'content-length': '8' },
      })
    },
  })
  assert.equal(calls, 2)
  assert.equal(buf instanceof ArrayBuffer, true)
  assert.equal(hasWasmMagic(buf), true)
})

test('fetchValidatedWasm rejects truncated responses and reports failure after retry exhaustion', async () => {
  let calls = 0
  let failureInfo = null
  await assert.rejects(
    () =>
      fetchValidatedWasm('/assets/rapier.wasm', {
        retries: 1,
        retryDelayMs: 1,
        onFailure(info) { failureInfo = info },
        async fetchFn() {
          calls++
          return new Response(VALID_WASM, {
            status: 200,
            headers: { 'content-type': 'application/wasm', 'content-length': '3080000' },
          })
        },
      }),
    /物理引擎资源加载失败/,
  )
  assert.equal(calls, 2)
  assert.equal(failureInfo?.reason, 'truncated')
  assert.equal(failureInfo?.bytes, 8)
  assert.equal(failureInfo?.expectedBytes, 3080000)
})

test('verifyKtx2Transcoder rejects SPA HTML fallback before KTX2Loader can create a Blob Worker', async () => {
  await assert.rejects(
    () =>
      verifyKtx2Transcoder('./basis/', {
        retries: 0,
        async fetchFn(url) {
          if (String(url).endsWith('.js')) {
            return new Response('<!doctype html><html lang="zh-CN"></html>', {
              status: 200,
              headers: { 'content-type': 'text/html' },
            })
          }
          return new Response(VALID_WASM, { status: 200, headers: { 'content-type': 'application/wasm' } })
        },
      }),
    error => error.assetFailure?.reason === 'html-content-type' && /HTML/.test(error.cause.message),
  )

  await verifyKtx2Transcoder('./basis/', {
    retries: 0,
    async fetchFn(url) {
      if (String(url).endsWith('.js')) {
        return new Response('var BASIS = function(){};', {
          status: 200,
          headers: { 'content-type': 'application/javascript' },
        })
      }
      return new Response(VALID_WASM, { status: 200, headers: { 'content-type': 'application/wasm' } })
    },
  })

  assert.equal(isHtmlContentType('text/html; charset=utf-8'), true)
  assert.equal(isHtmlContentType('application/wasm'), false)
  assert.equal(looksLikeHtmlBytes(new TextEncoder().encode('  <!doctype html>').buffer), true)
  assert.equal(looksLikeHtmlBytes(VALID_WASM), false)
})

test('rapierExternalWasm transform produces valid JS calling __loadRapierWasm inside FC generator', () => {
  const src = readFileSync('node_modules/@dimforge/rapier3d-compat/dist/rapier.mjs', 'utf8')
  const inlineBase64 = /oC\.toByteArray\("AGFzbQE[A-Za-z0-9+/=]+"\)(?:\.buffer)?/
  assert.equal(inlineBase64.test(src), true)
  const transformed =
    `import __rapierWasmUrl from './rapier_wasm3d_bg.wasm?url';\n` +
    `import { loadRapierWasm as __loadRapierWasm } from './web/src/ui/rapier-recovery.ts';\n` +
    src.replace(inlineBase64, '(yield __loadRapierWasm(__rapierWasmUrl))')
  assert.equal(transformed.includes('module_or_path:(yield __loadRapierWasm(__rapierWasmUrl))'), true)
  // Ensure esbuild parses the transformed bundle cleanly with zero syntax errors.
  transformSync(transformed, { loader: 'js' })
})

test('fetchValidatedAsset does not retry 4xx, cancels retry wait on abort, and reports failure samples', async () => {
  let calls404 = 0
  let reported404 = null
  const start404 = Date.now()
  await assert.rejects(
    () =>
      fetchValidatedAsset('./world/missing.bin', {
        retries: 1,
        retryDelayMs: 500,
        onFailure(info) { reported404 = info },
        async fetchFn() {
          calls404++
          return new Response('not found', { status: 404, headers: { 'content-type': 'text/plain' } })
        },
      }),
    /HTTP 404/,
  )
  assert.equal(calls404, 1)
  assert.ok(Date.now() - start404 < 250)
  assert.deepEqual(reported404, {
    url: './world/missing.bin',
    status: 404,
    contentType: 'text/plain',
    reason: 'http-404',
  })

  // Abort during retry backoff must reject immediately instead of sleeping the full retryDelayMs.
  const ac = new AbortController()
  let callsAbort = 0
  const startAbort = Date.now()
  await assert.rejects(
    () =>
      fetchValidatedAsset('./world/503.bin', {
        retries: 1,
        retryDelayMs: 5000,
        signal: ac.signal,
        async fetchFn() {
          callsAbort++
          setTimeout(() => ac.abort(new DOMException('cancelled', 'AbortError')), 15)
          return new Response('unavailable', { status: 503 })
        },
      }),
    err => err instanceof DOMException && err.name === 'AbortError',
  )
  assert.equal(callsAbort, 1)
  assert.ok(Date.now() - startAbort < 500)
})

test('fetchValidatedWasm updates failure reason on network throw without leaking prior attempt status', async () => {
  let attempt = 0
  const reports = []
  setAssetFailureReporter(info => reports.push(info))
  try {
    let localInfo = null
    await assert.rejects(
      () =>
        fetchValidatedWasm('/assets/rapier.wasm', {
          retries: 1,
          retryDelayMs: 1,
          onFailure(info) { localInfo = info },
          async fetchFn() {
            attempt++
            if (attempt === 1) {
              return new Response('<html>502</html>', {
                status: 502,
                headers: { 'content-type': 'text/html' },
              })
            }
            throw new TypeError('Failed to fetch')
          },
        }),
      err => err instanceof Error && /物理引擎资源加载失败/.test(err.message) && err.assetFailure?.status === undefined,
    )
    assert.equal(attempt, 2)
    assert.equal(localInfo?.url, '/assets/rapier.wasm')
    assert.equal(localInfo?.status, undefined)
    assert.equal(localInfo?.reason, 'network-transport')
  } finally {
    setAssetFailureReporter(null)
  }
  assert.equal(reports.length, 0)
})

test('fetchValidatedAsset validates empty payload, minBytes, magic bytes and retries transient 5xx/429', async () => {
  let calls = 0
  const okBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).buffer
  const res = await fetchValidatedAsset('./world/test.png', {
    retries: 2,
    retryDelayMs: 1,
    expectedMagic: [0x89, 0x50, 0x4e, 0x47],
    minBytes: 8,
    async fetchFn() {
      calls++
      if (calls === 1) return new Response('', { status: 429 })
      if (calls === 2) return new Response(new Uint8Array(0), { status: 200 })
      return new Response(okBytes, { status: 200, headers: { 'content-type': 'image/png' } })
    },
  })
  assert.equal(calls, 3)
  assert.equal(hasMagicBytes(res, [0x89, 0x50, 0x4e, 0x47]), true)
  assert.equal(hasMagicBytes(res, [0x00, 0x61, 0x73, 0x6d]), false)

  await assert.rejects(
    () => fetchValidatedAsset('./world/bad.png', {
      retries: 0,
      expectedMagic: [0x89, 0x50, 0x4e, 0x47],
      async fetchFn() {
        return new Response(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]), { status: 200 })
      },
    }),
    /unexpected binary header/,
  )

  // PR3 structural regression guards: world.ts must NOT downgrade terrain step; main.ts must NOT add solo-emergency.
  const worldSrc = readFileSync(new URL('../web/src/world.ts', import.meta.url), 'utf8')
  assert.equal(worldSrc.includes('preferredStep'), false)
  const mainSrc = readFileSync(new URL('../web/src/main.ts', import.meta.url), 'utf8')
  assert.equal(mainSrc.includes('solo-emergency'), false)
})
