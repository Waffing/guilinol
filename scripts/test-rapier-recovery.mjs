import assert from 'node:assert/strict'
import { test } from 'node:test'
import { build } from 'esbuild'
import { chromium } from 'playwright'

test('exhausted download opens a blocking card; retry resumes the original load', async () => {
  const bundle = await build({ entryPoints: ['web/src/ui/rapier-recovery.ts'], bundle: true, write: false,
    format: 'iife', globalName: 'loader', loader: { '.css': 'empty' } })
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM })
  try {
    const page = await browser.newPage()
    await page.addScriptTag({ content: bundle.outputFiles[0].text })
    await page.evaluate(() => {
      window.requests = []
      window.fetch = async url => {
        window.requests.push(url)
        if (window.requests.length <= 5) throw new TypeError('Load failed')
        return new Response(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0]))
      }
      window.result = loader.loadRapierWasm('/physics.wasm')
    })
    const dialog = page.getByRole('alertdialog', { name: '物理引擎加载失败' })
    await dialog.waitFor()
    assert.ok(await dialog.evaluate(element => element.matches(':modal')))
    await dialog.getByRole('button', { name: '重试' }).click()
    assert.equal(await page.evaluate(async () => (await window.result).byteLength), 8)
    assert.equal(await dialog.count(), 0)
    assert.equal(await page.evaluate(() => window.requests.at(-1)), '/physics.wasm?r=5')
  } finally { await browser.close() }
})
