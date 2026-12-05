// 副玩法进出资源检查（IDOK-930，docs/play-modules.md）：
// 用 vite 开发服务器单独加载模块，不需要世界包。每个模块先预热 1 次，再"进入 → 玩 HOLD 毫秒 → 退出"10 次，
// 比较前后 WebGL 上下文数和 GC 后的 JS 堆。帧由本脚本在页面里模拟主循环调用 playModules.pausedFrame。
//   node scripts/verify-play-modules.mjs            # 每次停留 2 s
//   HOLD_MS=30000 node scripts/verify-play-modules.mjs
import assert from 'node:assert/strict'
import {chromium} from 'playwright'
import {createServer} from 'vite'

const HOLD_MS = Number(process.env.HOLD_MS ?? 2000)
const CYCLES = Number(process.env.CYCLES ?? 10)
const HEAP_LIMIT_MB = 5
const server = await createServer({root: 'web', configFile: 'web/vite.config.ts', logLevel: 'error', server: {host: '127.0.0.1', port: 0}})
await server.listen()
const base = `http://127.0.0.1:${server.httpServer.address().port}`
let browser
const results = []

try {
  browser = await chromium.launch({executablePath: process.env.CHROMIUM, args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--js-flags=--expose-gc']})
  const page = await browser.newPage({viewport: {width: 1024, height: 720}})
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  // 资源 404（如 favicon、可选贴图）单独记录，不算模块错误。
  const missing = []
  page.on('response', response => { if (response.status() === 404) missing.push(new URL(response.url()).pathname) })
  page.on('console', message => { if (message.type() === 'error' && !/status of 404/.test(message.text())) errors.push(message.text()) })
  const cdp = await page.context().newCDPSession(page)
  async function heapMB() {
    for (let i = 0; i < 3; i++) await cdp.send('HeapProfiler.collectGarbage')
    return (await cdp.send('Runtime.getHeapUsage')).usedSize / 2 ** 20
  }
  // 同源的空白文档：模块按 /src/... 由 vite 转译。
  await page.goto(base + '/src/play-module.ts', {waitUntil: 'domcontentloaded'})
  async function prepare() {
    await page.evaluate(async () => {
      document.documentElement.innerHTML = '<head></head><body></body>'
      // 统计活着的 WebGL 上下文：创建 +1，丢失 -1（模块退出必须 forceContextLoss）。
      const proto = HTMLCanvasElement.prototype, raw = proto.getContext
      window.__live = 0
      proto.getContext = function (kind, ...rest) {
        const known = this.__counted
        const ctx = raw.call(this, kind, ...rest)
        if (ctx && /webgl/.test(kind) && !known) {
          this.__counted = true; window.__live++
          this.addEventListener('webglcontextlost', () => { window.__live-- }, {once: true})
        }
        return ctx
      }
      const {playModules} = await import('/src/play-module.ts')
      window.__play = playModules
      window.__frames = 0
      const tick = now => { window.__frames++; playModules.pausedFrame(now); requestAnimationFrame(tick) }
      requestAnimationFrame(tick)
    })
  }

  const scenarios = {
    'cards-table': {
      async enter() {
        const {createTable3D} = await import('/src/cards/table3d.ts')
        const {doudizhu} = await import('/src/cards/rules/doudizhu.ts')
        const {makeRng} = await import('/src/cards/deck.ts')
        const table = createTable3D()
        if (!table) throw Error('createTable3D returned null')
        document.body.append(table.canvas)
        table.resize(800, 560)
        table.update(doudizhu.newGame(50, makeRng(7), 'verify-play'), 0, false)
        window.__exit = () => table.dispose()
      },
    },
    'fishing-inspect': {
      async setup() {
        // 图鉴里要先"收集过"这条高级鱼，检视才会打开 3D 展示。
        await page.evaluate(async () => {
          const save = await import('/src/game/save.ts')
          const next = structuredClone(save.getActiveSaveSnapshot())
          next.fishing.collected = [...new Set([...next.fishing.collected, '010'])]
          localStorage.setItem(save.SAVE_STORAGE_KEY, JSON.stringify(next))
        })
        await page.reload({waitUntil: 'domcontentloaded'})
      },
      async enter() {
        const save = await import('/src/game/save.ts')
        if (!save.getActiveSaveSnapshot().fishing.collected.includes('010')) save.loadLocalSave(undefined, Date.now(), false)
        const {inspect} = await import('/src/fishing/inspect.ts')
        await inspect('010')
        const dialog = document.querySelector('dialog.fishing-inspect')
        if (!dialog) throw Error('inspect dialog missing')
        window.__exit = () => dialog.close()
      },
    },
  }

  for (const [name, scenario] of Object.entries(scenarios)) {
    if (scenario.setup) await scenario.setup()
    await prepare()
    const cycle = async () => {
      await page.evaluate(scenario.enter)
      const during = await page.evaluate(() => ({active: window.__play.active(), frames: window.__frames}))
      assert.ok(during.active.includes(name), `${name} not active: ${during.active}`)
      await page.waitForTimeout(HOLD_MS)
      const frames = await page.evaluate(() => window.__frames) - during.frames
      await page.evaluate(() => window.__exit())
      await page.waitForTimeout(100)
      const after = await page.evaluate(() => ({active: window.__play.active(), live: window.__live, dom: document.body.children.length}))
      assert.deepEqual(after.active, [], `${name} still active after exit`)
      return {frames, ...after}
    }
    await cycle() // 预热：加载模块代码与共享缓存
    const base = {heap: await heapMB(), live: await page.evaluate(() => window.__live), dom: await page.evaluate(() => document.body.children.length)}
    let frames = 0
    for (let i = 0; i < CYCLES; i++) frames += (await cycle()).frames
    const end = {heap: await heapMB(), live: await page.evaluate(() => window.__live), dom: await page.evaluate(() => document.body.children.length)}
    const row = {name, cycles: CYCLES, holdMs: HOLD_MS, framesWhileActive: frames, liveContexts: [base.live, end.live], domNodes: [base.dom, end.dom], heapMB: [+base.heap.toFixed(2), +end.heap.toFixed(2)], heapGrowthMB: +(end.heap - base.heap).toFixed(2)}
    results.push(row)
    console.log(JSON.stringify(row))
    assert.ok(frames > 0, `${name} received no frames from playModules`)
    assert.equal(end.live, base.live, `${name} leaked WebGL contexts`)
    assert.equal(end.dom, base.dom, `${name} left DOM nodes`)
    assert.ok(end.heap - base.heap < HEAP_LIMIT_MB, `${name} heap grew ${(end.heap - base.heap).toFixed(2)} MB`)
  }
  if (missing.length) console.log('404 (ignored):', [...new Set(missing)].join(', '))
  assert.deepEqual(errors, [], 'page errors')
  console.log('verify-play-modules OK')
} finally {
  await browser?.close()
  await server.close()
}
