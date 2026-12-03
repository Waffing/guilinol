import assert from 'node:assert/strict'
import { test } from 'node:test'
import { build } from 'esbuild'
import { chromium } from 'playwright'

for (const [extension, failures] of [['js', 2], ['wasm', 5]]) {
  test(`decode road.ktx2 after ${failures} HTTP 502s for Basis ${extension}`, async () => {
    const bundle = await build({ entryPoints: ['web/src/look/tiles.ts'], bundle: true, write: false,
      format: 'iife', globalName: 'tiles', loader: { '.css': 'empty' } })
    const browser = await chromium.launch({ executablePath: process.env.CHROMIUM })
    try {
      const page = await browser.newPage()
      const requests = { js: [], wasm: [] }
      await page.route('http://test.local/**', route => {
        const url = new URL(route.request().url())
        if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: '<body></body>' })
        const ext = url.pathname.split('.').pop()
        if (ext in requests) {
          requests[ext].push(url.search)
          if (extension === ext && requests[ext].length <= failures) return route.fulfill({ status: 502 })
        }
        return route.fulfill({ path: `public${url.pathname}` })
      })
      await page.goto('http://test.local/')
      await page.addScriptTag({ content: bundle.outputFiles[0].text })
      await page.evaluate(() => {
        window.decoding = tiles.sharedKtx2Loader({ extensions: { has: () => false } })
          .then(loader => loader.loadAsync('./textures/road.ktx2')).then(texture => texture.mipmaps[0].data.byteLength)
      })
      if (failures === 5) await page.getByRole('alertdialog', {name: '纹理转码器资源加载失败'}).getByRole('button', {name: '重试'}).click()
      assert.ok(await page.evaluate(() => window.decoding) > 0)
      assert.deepEqual(requests[extension], Array.from({length: failures + 1}, (_, index) => index ? `?r=${index}` : ''))
      assert.deepEqual(requests[extension === 'js' ? 'wasm' : 'js'], [''])
    } finally { await browser.close() }
  })
}
