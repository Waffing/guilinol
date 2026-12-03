import assert from 'node:assert/strict'
import { test } from 'node:test'
import { build } from 'esbuild'
import { chromium } from 'playwright'

test('only one transport warning reaches Sentry per session and asset', async () => {
  const bundle = await build({stdin: {resolveDir: process.cwd(), contents: `
    export {initSentry, captureError} from './web/src/sentry'
    import {installAssetReporter} from './web/src/asset-reporter'
    installAssetReporter(() => {})
    export {fetchValidatedWasm} from './web/src/lib/rapier-wasm'
    export {flush} from '@sentry/browser'`},
    bundle: true, write: false, format: 'iife', globalName: 'app', loader: {'.css':'empty'},
    define: {'import.meta.env': JSON.stringify({VITE_SENTRY_DSN:'https://public@collector.invalid/1'})}})
  const browser = await chromium.launch({executablePath: process.env.CHROMIUM})
  try {
    const page = await browser.newPage()
    const events = []
    await page.route('**/*', async route => {
      if (route.request().isNavigationRequest()) return route.fulfill({contentType:'text/html', body:'<body></body>'})
      const lines = route.request().postData()?.split('\n') ?? []
      for (let index = 1; index + 1 < lines.length; index += 2) {
        if (JSON.parse(lines[index]).type === 'event') events.push(JSON.parse(lines[index + 1]))
      }
      await route.fulfill({body:'{}', contentType:'application/json'})
    })
    const start = async () => {
      await page.goto('https://glol.rcpd.cc/')
      await page.addScriptTag({content:bundle.outputFiles[0].text})
      await page.evaluate(() => app.initSentry())
    }
    const fail = (url, html = false) => page.evaluate(async ({url,html}) => {
      try {
        await app.fetchValidatedWasm(url, { retries: 2, retryDelayMs: 0, fetchFn: async () => {
          if (html) return new Response('<html>', {headers:{'Content-Type':'text/html'}})
          throw new TypeError('Load failed')
        } })
      } catch (wrapped) { app.captureError(wrapped) }
      await app.flush(5000)
    }, {url,html})
    await start()
    await fail('/rapier.wasm')
    await fail('/rapier.wasm')
    await start()
    await fail('/rapier.wasm')
    assert.deepEqual(events.map(event => [event.level,event.fingerprint]), [['warning',['asset_fetch_transport_failed']]])
    await fail('/basis.wasm')
    assert.deepEqual(events.map(event => event.extra.url), ['/rapier.wasm','/basis.wasm'])
    await fail('/basis.wasm', true)
    assert.ok(events.some(event => event.level === 'error'))
  } finally { await browser.close() }
})
