import assert from 'node:assert/strict'
import {writeFile} from 'node:fs/promises'
import {resolve} from 'node:path'
import {chromium} from 'playwright'
import {preview} from 'vite'
import {glHookScript} from '../gl-perf.mjs'
import {telemetryPreview} from '../telemetry-preview.mjs'

import {routes, seedRandom, placeWalker, measure, settle, snapshot} from './routes.mjs'

const software = process.env.PERF_RENDERER === 'swiftshader'
const [dist, output] = process.argv.slice(2)
assert(dist && output, 'Usage: node scripts/perf-gate/sample.mjs DIST OUTPUT.json')
const server = await preview({configFile: false, plugins: [telemetryPreview], build: {outDir: resolve(dist)},
  preview: {host: '127.0.0.1', port: 0}})
const url = 'http://127.0.0.1:' + server.httpServer.address().port
let browser
try {
  const build = await (await fetch(url + '/version.json')).json()
  browser = await chromium.launch(software
    ? {headless: true, args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--enable-precise-memory-info']}
    : {channel: 'chrome', headless: false, chromiumSandbox: true, args: ['--use-angle=metal', '--enable-precise-memory-info']})
  const report = {sha: build.sha, browser: browser.version(), viewport: software ? {width: 320, height: 180} : {width: 1280, height: 720}, seed: 926, durationMs: 30000, routes: {}}
  for (const route of routes) {
    const context = await browser.newContext({viewport: report.viewport, deviceScaleFactor: 1, serviceWorkers: 'block'})
    await context.addInitScript(seedRandom, report.seed)
    await context.addInitScript(glHookScript)
    await context.routeWebSocket('**/*', socket => socket.close())
    await context.route('**/*', route => {
      const resource = new URL(route.request().url())
      return resource.origin === url || ['blob:', 'data:'].includes(resource.protocol)
        ? route.continue() : route.abort()
    })
    const page = await context.newPage()
    await context.addInitScript({content: "window.routeSnapshot = " + snapshot.toString()})
    const errors = []
    page.on('pageerror', error => { errors.push(error.message); console.error(error.message) })
    console.log('Loading', route.id)
    const graphics = software ? 'gfx=low&radius=256&nomirror=1' : 'gfx=mid&radius=480'
    await page.goto(url + '/?verify&' + graphics + '&dpr=1&perfSeed=926&flow=0&time=17&' + route.query + (software && route.id !== 'fly' ? '&perfHoldDraw' : ''), {waitUntil: 'domcontentloaded'})
    await page.waitForFunction(id => window.viewer?.stats.firstMs && (id === 'fly' || window.viewer.walk?.active), route.id, {timeout: 90000}).catch(async error => {
      console.error(await page.locator('body').innerText({timeout: 3000}).then(text => text.slice(-1200)))
      throw error
    })
    console.log('Scene ready', route.id)
    report.renderer = await page.evaluate(() => {
      const gl = document.createElement('canvas').getContext('webgl2')
      return gl.getParameter(gl.getExtension('WEBGL_debug_renderer_info').UNMASKED_RENDERER_WEBGL)
    })
    assert.match(report.renderer, software ? /swiftshader/i : /Metal/i)
    if (route.id !== 'fly') {
      if (!software) await page.evaluate(settle, {ground: true, spawn: true})
      await page.evaluate(placeWalker, route)
    }
    await page.waitForFunction(() => !document.querySelector('.ld-veil.in') && window.viewer.stats.loaded > 0, null, {timeout: 90000})
    if (route.id === 'drive') {
      // Before boarding, allow the walker's time-sliced landmark floor index
      // to finish at the door. Boarding can otherwise retain a partial index.
      await page.evaluate(settle, {ground:true, spawn:true})
      if (software) {
        await page.evaluate(({x,z,heading}) => {
          const walk = window.viewer.walk
          // Start one car length ahead of the parked sedan, clear of its collider.
          walk.carpool.adopt({p:0, x:x-5*Math.sin(heading), y:walk.position.y,
            z:z-5*Math.cos(heading), yaw:heading}, true)
        }, route)
      } else await page.keyboard.press('f')
      await page.waitForFunction(() => window.viewer.walk.vehicle === 'car', null, {timeout: 15000})
      await page.waitForFunction(() => window.viewer.trafficProbe?.loads?.length, null, {timeout: 30000})
    }
    await page.evaluate(settle, {ground: route.id !== 'fly'})
    if (software && route.id !== 'fly') {
      await page.evaluate(() => window.dispatchEvent(new Event('glol:perf-route-ready')))
      // Let streaming and LOD respond to normal draws before reading resident resources.
      await page.evaluate(settle, {ground:true, spawn:true})
    }
    const cdp = await context.newCDPSession(page)
    await cdp.send('HeapProfiler.collectGarbage')
    const warmHeap = []
    if (route.id === 'drive') {
      // Traffic is fully warmed and held at the route start until measure releases it.
      for (let i = 0; i < 3; i++) {
        await page.evaluate(() => new Promise(requestAnimationFrame))
        await cdp.send('HeapProfiler.collectGarbage')
        warmHeap.push((await cdp.send('Runtime.getHeapUsage')).usedSize / 1048576)
      }
    }
    report.routes[route.id] = await page.evaluate(measure, {id: route.id, durationMs: report.durationMs})
    await cdp.send('HeapProfiler.collectGarbage')
    const result = report.routes[route.id]
    const endHeap = (await cdp.send('Runtime.getHeapUsage')).usedSize / 1048576
    result.heap = endHeap
    if (warmHeap.length) {
      result.warmHeapSamples = warmHeap
      result.endHeap = endHeap
      result.heap = Math.min(...warmHeap)
    }
    console.log(route.id, JSON.stringify(result))
    assert(result.distance > 1 && result.calls > 0, 'Empty or stationary route: ' + route.id)
    assert.deepEqual(errors, [])
    await context.close()
  }
  await writeFile(output, JSON.stringify(report, null, 2) + '\n')
} finally {
  await browser?.close()
  await server.close()
}
