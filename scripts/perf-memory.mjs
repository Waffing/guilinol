// Memory budget along a walk (IDOK-481): JS heap, ArrayBuffer backing stores and WebGL allocations
// on an iPhone-13-sized viewport. Chromium numbers are a proxy: JSC and Metal differ, trends do not.
//   MEM_PORT=4791 [MEM_OUT=captures/memory.json] [MEM_HOPS=12] [MEM_SNAP=out.heapsnapshot] node scripts/perf-memory.mjs
import {createWriteStream, readFileSync} from 'node:fs'
import {mkdir, writeFile} from 'node:fs/promises'
import {dirname} from 'node:path'
import {chromium} from 'playwright'
import {preview} from 'vite'
import {glHookScript} from './gl-perf.mjs'
import {telemetryPreview} from './telemetry-preview.mjs'

const MB = 1048576, port = Number(process.env.MEM_PORT ?? 4791), hops = Number(process.env.MEM_HOPS ?? 12)
const START = [-844, 212], WAYPOINTS = [[-844, 212], [-850, -130], [-1060, -500], [-1414, -299], [-1420, 500], [-1100, 900], [-844, 212]]
const server = await preview({root: 'web', configFile: 'web/vite.config.ts', plugins: [telemetryPreview], build: {outDir: process.env.MEM_DIST ?? '../dist'}, preview: {host: '127.0.0.1', port, strictPort: true}, logLevel: 'error'})
const browser = await chromium.launch({executablePath: process.env.CHROMIUM || undefined, args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--js-flags=--expose-gc']})
const rows = []
try {
  const context = await browser.newContext({viewport: {width: 844, height: 390}, deviceScaleFactor: 3, isMobile: true, hasTouch: true,
    userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 27_3 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.3 Mobile/15E148 Safari/604.1'})
  await context.addInitScript(glHookScript)
  const page = await context.newPage()
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  const cdp = await context.newCDPSession(page)
  const root = await browser.newBrowserCDPSession()
  const rss = async () => {
    const {processInfo} = await root.send('SystemInfo.getProcessInfo')
    return Math.round(processInfo.filter(p => p.type === 'renderer').reduce((sum, p) => {
      try { return sum + Number(/VmRSS:\s+(\d+)/.exec(readFileSync(`/proc/${p.id}/status`, 'utf8'))[1]) / 1024 } catch { return sum }
    }, 0))
  }
  const measure = async label => {
    const before = await rss()
    await cdp.send('HeapProfiler.collectGarbage')
    const heap = await cdp.send('Runtime.getHeapUsage')
    const page_ = await page.evaluate(() => {
      const v = window.viewer, gl = window.__glPerf.readMemory?.() ?? window.__glPerf.memory?.() ?? {}
      return {gl, loaded: v?.stream.loaded.size, landmarks: v?.stream.landmarks.size, trees: v?.stream.forest.loaded?.size, geometries: v?.stats.geometries, textures: v?.stats.textures}
    })
    const row = {label, heapMB: Math.round(heap.usedSize / MB), buffersMB: Math.round((heap.backingStorageSize ?? 0) / MB), embedderMB: Math.round((heap.embedderHeapUsedSize ?? 0) / MB), rssMB: before, ...page_}
    rows.push(row); console.log(JSON.stringify(row))
  }
  await page.goto(`http://127.0.0.1:${port}/?verify&solo=1&flow=0&time=12&traffic=1`, {timeout: 120_000})
  await page.waitForFunction(() => window.viewer?.walk?.active, null, {timeout: 300_000})
  const settle = async () => {
    await page.waitForFunction(() => {const s = window.viewer.stream; return !s.pending.size && !s.queuedTiles && !(s.forest.pending?.size) && !(s.updateLandmarks?.pendingCount?.())}, null, {timeout: 240_000, polling: 1000}).catch(() => console.log('settle timeout'))
    await page.waitForTimeout(4000)
  }
  await settle(); await measure('spawn')
  await page.evaluate(([x, z]) => window.viewer.walkTo(x, z, 0, 'perf-memory'), START)
  await settle(); await measure('square')
  if (process.env.MEM_SNAP) {
    const out = createWriteStream(process.env.MEM_SNAP)
    cdp.on('HeapProfiler.addHeapSnapshotChunk', ({chunk}) => out.write(chunk))
    await cdp.send('HeapProfiler.takeHeapSnapshot', {reportProgress: false})
    await new Promise(done => out.end(done))
  }
  const path = WAYPOINTS.slice(1).flatMap(([x, z], i) => {
    const [ax, az] = WAYPOINTS[i], steps = Math.max(1, Math.round(Math.hypot(x - ax, z - az) / 150))
    return Array.from({length: steps}, (_, s) => [ax + (x - ax) * (s + 1) / steps, az + (z - az) * (s + 1) / steps])
  })
  const stride = Math.max(1, Math.floor(path.length / hops))
  for (let i = stride - 1; i < path.length; i += stride) {
    await page.evaluate(([x, z]) => window.viewer.walkTo(x, z, 0, 'perf-memory'), path[i])
    await settle(); await measure(`hop ${i + 1}/${path.length} ${path[i].map(Math.round)}`)
  }
  await page.evaluate(([x, z]) => window.viewer.walkTo(x, z, 0, 'perf-memory'), START)
  await settle(); await measure('square again')
  if (errors.length) console.log('errors', errors.slice(0, 5))
} finally {
  if (process.env.MEM_OUT) { await mkdir(dirname(process.env.MEM_OUT), {recursive: true}); await writeFile(process.env.MEM_OUT, JSON.stringify(rows, null, 1)) }
  await browser.close()
  await new Promise(done => server.httpServer.close(done)); server.httpServer.closeAllConnections?.()
}
