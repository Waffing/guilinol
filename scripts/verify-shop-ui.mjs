/**
 * Headless Playwright UI & 3-Viewport Zero-Overlap Verification for Stage 1A (`IDOK-122`).
 *
 * Mounts the real compiled `shop-overlay.ts` + `shop-overlay.css` + `street-hud.ts` + `render-range.css` + `walk.css`
 * in headless Chromium across:
 *  - Desktop: 1280x720
 *  - Mobile Portrait: 390x844 (hasTouch: true)
 *  - Mobile Landscape: 844x390 (hasTouch: true)
 *
 * Verifies:
 *  1. 0 console errors & 0 page errors.
 *  2. Zero bounding-box overlap between 3D preview stage, shop drawer, tabs, cards, footer buttons; zero viewport overflow.
 *  3. Touch target minimum sizes (>=44px portrait, >=40px landscape).
 *  4. Street HUD `.render-entry` vs mobile `.minimap` & `.road-name` zero overlap; `.st-phone` scrollable in landscape.
 *  5. Interactive E2E in browser: insufficient funds warning -> creditReward -> preview unowned outfit -> Esc rollback ->
 *     re-open -> buy outfit atomically -> balance updates & button converts to '正在穿戴' -> reload verifies glol.save.v1!
 *  6. Saves headless screenshots under `captures/shop-ui/` for visual sign-off.
 *  7. IDOK-674 R2 自由穿搭试衣台 (desktop + touch): a top tried under 上衣 stays on while trousers are tried under 下装,
 *     the stage draft bar (随机混搭 / 还原 / 穿上这套) receives real pointer clicks and taps through the stage's
 *     pointer capture, the style filter narrows the list, unowned drafts are refused with a jump to the piece, and an
 *     all-owned draft is worn + persisted in one click. Draft bar / style filter join the overlap + touch-size gates.
 *  8. IDOK-674 R4-Final: the same gates re-run on the default 山水印 skin (`data-hud` removed) in the clothing shop at all
 *     three viewports → `shanshui-*.png`; plus drawer order (tabs → style filter → … → status → list), five equal-height
 *     slot chips on one baseline with empty-slot glyphs, untruncated 4~6 character names on desktop, unfaded disabled
 *     keys (no dark ink on the street skin's dark drawer), and the footer warn key keeping its warn ink in both skins.
 */
import assert from 'node:assert/strict'
import {existsSync} from 'node:fs'
import {createServer} from 'node:http'
import {build} from 'esbuild'
import {mkdir, mkdtemp, rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {dirname, join, resolve} from 'node:path'
import {chromium} from 'playwright'

// Worktrees / fresh checkouts: theme.css masks are SVG files, node_modules may live in a parent checkout, and the
// private page-capture modules may be absent. Stub a private module only when its source really is missing.
const nodePaths = []
for (let dir = process.cwd(); ; dir = dirname(dir)) {
  if (existsSync(join(dir, 'node_modules'))) nodePaths.push(join(dir, 'node_modules'))
  if (dirname(dir) === dir) break
}
const PRIVATE_MODULE_RE = /(?:^|[\\/])(?:capture-page|session-mark|session-mark-pass|session-mark-dom|cheat-capture|fingerprint|combat-config\.json|travel-sites\.json)$/
const PRIVATE_STUB =
  'export default {}; export const registerPageUI = () => {}; export const updatePageUI = () => {}; export const markSession = () => {}; export const markSurface = () => {}; export const sessionMarkPass = () => null; export const mountMarkOverlay = () => () => {}; export const fingerprint = () => ""; export const deviceSummary = () => ""; export const triggerCheatCapture = () => {};'
const harnessStubs = {
  name: 'harness-stubs',
  setup(b) {
    b.onResolve({filter: PRIVATE_MODULE_RE}, args => {
      const base = resolve(args.resolveDir, args.path)
      const found = ['', '.ts', '.tsx', '.js', '.mjs', '/index.ts', '/index.js'].some(ext => existsSync(base + ext))
      return found ? undefined : {path: args.path, namespace: 'private-stub'}
    })
    b.onLoad({filter: /.*/, namespace: 'private-stub'}, () => ({contents: PRIVATE_STUB, loader: 'js'}))
    // 修改外形 lazily opens the cloud account editor; the harness never presses it, so keep that graph out of the bundle.
    b.onResolve({filter: /^\.\/account$/}, args =>
      /[\\/]shop-overlay\.ts$/.test(args.importer) ? {path: 'account', namespace: 'account-stub'} : undefined,
    )
    b.onLoad({filter: /.*/, namespace: 'account-stub'}, () => ({
      contents: 'export const editCharacter = async () => {}',
      loader: 'js',
    }))
  },
}

const tempDir = await mkdtemp(join(tmpdir(), 'glol-shop-ui-'))
const outDir = join(process.cwd(), 'captures/shop-ui')
await mkdir(outDir, {recursive: true})

const harnessEntry = join(tempDir, 'harness.ts')
const bundleJs = join(tempDir, 'bundle.js')
const bundleCss = join(tempDir, 'bundle.css')

const {writeFile, readFile} = await import('node:fs/promises')
await writeFile(
  harnessEntry,
  `
import '${join(process.cwd(), 'web/src/ui/theme.css').replace(/\\/g, '/')}'
import '${join(process.cwd(), 'web/src/ui/hud.css').replace(/\\/g, '/')}'
import '${join(process.cwd(), 'web/src/ui/walk.css').replace(/\\/g, '/')}'
import '${join(process.cwd(), 'web/src/ui/render-range.css').replace(/\\/g, '/')}'
import '${join(process.cwd(), 'web/src/ui/street-hud.css').replace(/\\/g, '/')}'
import {initGame, createGameDebugProbe} from '${join(process.cwd(), 'web/src/game/index.ts').replace(/\\/g, '/')}'
import {mountShopOverlay} from '${join(process.cwd(), 'web/src/ui/shop-overlay.ts').replace(/\\/g, '/')}'
import {mountStreetHud, demoSource} from '${join(process.cwd(), 'web/src/ui/street-hud.ts').replace(/\\/g, '/')}'
import {isGlobalHotkeyBlocked} from '${join(process.cwd(), 'web/src/walk/input-guard.ts').replace(/\\/g, '/')}'

initGame()
const probe = createGameDebugProbe()
const logs = { previews: [], rollbacks: [], orbitDrags: 0, hotkeyBlocked: false }

// Mock minimal street HUD + render-entry + minimap elements to test zero-overlap gates too
const hud = mountStreetHud(demoSource('foot'))
const mini = document.createElement('button'); mini.className = 'minimap'; mini.textContent = '图'; document.body.append(mini)
const road = document.createElement('div'); road.className = 'road-name'; road.textContent = '中山中路'; document.body.append(road)
const renderEntry = document.createElement('button'); renderEntry.className = 'render-entry'; renderEntry.textContent = '视野 · 标准'; document.body.append(renderEntry)

const overlay = mountShopOverlay({
  onPreviewOutfit(eq) { logs.previews.push(eq) },
  onPreviewRollback(eq) { logs.rollbacks.push(eq) },
  onOrbitDrag() { logs.orbitDrags++ },
})

window.addEventListener('keydown', e => {
  if (e.code === 'KeyW') logs.hotkeyBlocked = isGlobalHotkeyBlocked(e.target)
})

Object.assign(window, { __shopHarness: { overlay, probe, logs, hud } })
`,
)

await build({
  entryPoints: [harnessEntry],
  outfile: bundleJs,
  bundle: true,
  format: 'esm',
  platform: 'browser',
  target: 'es2022',
  loader: {'.svg': 'dataurl', '.png': 'dataurl', '.jpg': 'dataurl', '.webp': 'dataurl', '.woff2': 'dataurl'},
  nodePaths,
  plugins: [harnessStubs],
  logLevel: 'error',
})

const [jsText, cssText] = await Promise.all([readFile(bundleJs, 'utf8'), readFile(bundleCss, 'utf8')])

const html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><title>Shop UI Verify</title><style>
body{margin:0;background:radial-gradient(circle at 35% 45%,#2d4a58,#141b22 72%);height:100vh;width:100vw;overflow:hidden}
${cssText}
</style></head><body><script type="module" src="/bundle.js"></script></body></html>`

const server = createServer((req, res) => {
  if (req.url === '/bundle.js') {
    res.writeHead(200, {'Content-Type': 'application/javascript; charset=utf-8'})
    res.end(jsText)
  } else {
    res.writeHead(200, {'Content-Type': 'text/html; charset=utf-8'})
    res.end(html)
  }
})
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
const port = server.address().port
const url = `http://127.0.0.1:${port}/`

/**
 * Let the last state change land before a capture: any running CSS transition (draft-bar keys, tabs, chips) finishes,
 * then two animation frames so the final style is painted (no half-switched button frame).
 */
async function settle(page) {
  await page.waitForFunction(() => !document.getAnimations().some(a => a instanceof CSSTransition && a.playState === 'running'), null, {timeout: 2000})
  await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))))
}

/** Shot = settle two frames, then capture. */
async function shot(page, file) {
  await settle(page)
  await page.screenshot({path: join(outDir, file)})
}

/**
 * The card list never shows a partly scrolled-off card at its top edge (open / tab / filter start on a row boundary),
 * and every footer / draft-bar button paints its final state: no `transition` on background / color / opacity.
 */
async function assertListAndButtons(page, tag) {
  const r = await page.evaluate(() => {
    const list = document.querySelector('.shop-list')
    const lt = list.getBoundingClientRect().top + list.clientTop
    const slivers = [...list.querySelectorAll('.shop-card')]
      .map(c => c.getBoundingClientRect())
      .filter(b => b.top < lt - 0.5 && b.bottom > lt + 0.5)
      .map(b => Math.round((b.bottom - lt) * 10) / 10)
    const fading = [...document.querySelectorAll('.shop-btn')]
      .map(b => getComputedStyle(b).transitionProperty)
      .filter(p => /\b(all|background|background-color|color|opacity)\b/.test(p))
    return {scrollTop: list.scrollTop, slivers, fading}
  })
  assert.deepEqual(r.slivers, [], `[${tag}] list top edge cuts a card (px still visible): ${JSON.stringify(r)}`)
  assert.deepEqual(r.fading, [], `[${tag}] .shop-btn must not transition colour/background/opacity: ${JSON.stringify(r)}`)
}

/**
 * Zero-overlap / out-of-bounds / touch-size / draft-bar geometry of the open shop, shared by the street-skin pass and
 * the R4-Final 山水印 (default skin) pass. `street` adds the street-skin disabled-contrast probe (no dark ground + ink).
 */
async function measureShop(page, vp, {street}) {
  return page.evaluate(({W, H, minTouch, street}) => {
    const stage = document.querySelector('.shop-stage').getBoundingClientRect()
    const drawer = document.querySelector('.shop-drawer').getBoundingClientRect()
    const head = document.querySelector('.shop-head').getBoundingClientRect()
    const tabs = document.querySelector('.shop-tabs').getBoundingClientRect()
    const list = document.querySelector('.shop-list').getBoundingClientRect()
    const footer = document.querySelector('.shop-footer').getBoundingClientRect()

    const intersect = (a, b) => {
      const ox = Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left))
      const oy = Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top))
      return ox * oy
    }

    const stageDrawerOverlap = intersect(stage, drawer)
    const internalOverlaps = []
    const sections = [['head', head], ['tabs', tabs], ['list', list], ['footer', footer]]
    // R2: style filter row (drawer) + draft bar (stage foot) only exist in the clothing shop / wardrobe
    const shown = el => !!el && !el.hidden && getComputedStyle(el).display !== 'none'
    const filterEl = document.querySelector('.shop-style-filter')
    const statusEl = document.querySelector('.shop-status-msg')
    const barEl = document.querySelector('.shop-outfit-bar')
    if (shown(filterEl)) sections.push(['filter', filterEl.getBoundingClientRect()])
    if (shown(statusEl)) sections.push(['status', statusEl.getBoundingClientRect()])
    const bar = shown(barEl) ? barEl.getBoundingClientRect() : null
    const inside = (r, box) => r.left >= box.left - 1 && r.right <= box.right + 1 && r.top >= box.top - 1 && r.bottom <= box.bottom + 1
    const barIssues = []
    if (bar) {
      if (!inside(bar, stage)) barIssues.push('bar outside stage')
      if (intersect(bar, drawer) > 0) barIssues.push('bar overlaps drawer')
      for (const b of barEl.querySelectorAll('button')) {
        if (!inside(b.getBoundingClientRect(), bar)) barIssues.push(`button clipped: ${b.textContent.trim()}`)
      }
      // R4-Final: five equal-height slot frames on one baseline, none clipped by the chip row, empty slots carry a
      // glyph, and on desktop a 4~6 character name is never ellipsised
      const chipsBox = barEl.querySelector('.shop-outfit-chips').getBoundingClientRect()
      const chips = [...barEl.querySelectorAll('.shop-outfit-chip')]
      if (chips.length !== 5) barIssues.push(`expected 5 slot chips, got ${chips.length}`)
      const hs = chips.map(c => c.getBoundingClientRect().height)
      if (Math.max(...hs) - Math.min(...hs) > 0.5) barIssues.push(`chip heights differ: ${hs.join(',')}`)
      const mids = chips.map(c => {
        const r = c.getBoundingClientRect()
        return (r.top + r.bottom) / 2
      })
      if (Math.max(...mids) - Math.min(...mids) > 0.5) barIssues.push(`chips off one baseline: ${mids.join(',')}`)
      for (const c of chips) {
        if (!inside(c.getBoundingClientRect(), chipsBox)) barIssues.push(`chip clipped: ${c.dataset.slot}`)
        const sw = c.querySelector('.shop-craft')
        if (sw?.dataset.fabric === 'none' && !sw.dataset.glyph) barIssues.push(`empty slot without glyph: ${c.dataset.slot}`)
        const nm = c.querySelector('.shop-outfit-chip-name')
        if (W >= 900 && nm && shown(nm) && [...nm.textContent.trim()].length <= 6 && nm.scrollWidth > nm.clientWidth + 1) {
          barIssues.push(`chip name truncated: ${nm.textContent.trim()}`)
        }
      }
    }
    for (let i = 0; i < sections.length; i++) {
      for (let j = i + 1; j < sections.length; j++) {
        const area = intersect(sections[i][1], sections[j][1])
        if (area > 1) internalOverlaps.push([sections[i][0], sections[j][0], area])
      }
    }
    const outOfBounds =
      drawer.left < -1 || drawer.top < -1 || drawer.right > W + 1 || drawer.bottom > H + 1 ||
      stage.left < -1 || stage.top < -1 || stage.right > W + 1 || stage.bottom > H + 1

    // R4-Final DOM order: style filter right under the tabs, the status line directly above the list
    const tabsEl = document.querySelector('.shop-tabs')
    const filterAfterTabs = !filterEl || tabsEl.nextElementSibling === filterEl
    const filterBeforeStatus = !filterEl || !statusEl || !!(filterEl.compareDocumentPosition(statusEl) & Node.DOCUMENT_POSITION_FOLLOWING)
    const statusAboveList = !statusEl || !!statusEl.nextElementSibling?.classList.contains('shop-list')

    const buttons = [
      ...document.querySelectorAll(
        '.shop-footer button:not([hidden]), .shop-tabs button, .shop-outfit-bar:not([hidden]) button, .shop-style-filter:not([hidden]) button',
      ),
    ]
    const tooSmall = buttons
      .map(b => ({text: b.textContent.trim(), w: Math.round(b.getBoundingClientRect().width), h: Math.round(b.getBoundingClientRect().height)}))
      .filter(b => b.h < minTouch || b.w < minTouch)

    // R4-Final disabled states keep full opacity in both skins; the street skin's dark drawer must never carry dark text
    const lum = css => {
      const m = css.match(/[\d.]+/g)?.map(Number) ?? [0, 0, 0]
      const lin = v => ((v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)
      return 0.2126 * lin(m[0]) + 0.7152 * lin(m[1]) + 0.0722 * lin(m[2])
    }
    const disabledIssues = []
    for (const b of document.querySelectorAll('.shop-footer .shop-btn:disabled:not([hidden]), .shop-outfit-btn:disabled')) {
      if (!shown(b)) continue
      const cs = getComputedStyle(b)
      if (+cs.opacity < 1) disabledIssues.push(`faded: ${b.textContent.trim()} (${cs.opacity})`)
      if (street && lum(cs.color) < 0.3) disabledIssues.push(`dark text on dark drawer: ${b.textContent.trim()} (${cs.color})`)
    }

    const hiddenWhileShop = ['.render-entry', '.st-hud', '.minimap', '.road-name'].every(sel => {
      const el = document.querySelector(sel)
      return !el || getComputedStyle(el).display === 'none'
    })

    return {
      skin: document.body.dataset.hud ?? 'shanshui',
      stageRatioW: +(stage.width / W).toFixed(3),
      stageRatioH: +(stage.height / H).toFixed(3),
      drawerW: Math.round(drawer.width),
      drawerH: Math.round(drawer.height),
      stageDrawerOverlap,
      internalOverlaps,
      outOfBounds,
      tooSmall,
      hiddenWhileShop,
      outfitUi: shown(filterEl) && !!bar,
      barIssues,
      domOrder: filterAfterTabs && filterBeforeStatus && statusAboveList,
      disabledIssues,
    }
  }, {W: vp.width, H: vp.height, minTouch: vp.minTouchPx, street})
}

/** R4-Final: the footer warn key (余额不足 / can't-buy reason) keeps full opacity and the skin's own warn ink. */
async function assertWarnInk(page, tag) {
  const ink = await page.evaluate(() => {
    const btn = [...document.querySelectorAll('.shop-footer .shop-btn--warn')].find(b => !b.hidden)
    if (!btn) return null
    const probe = document.createElement('span')
    probe.style.color = 'var(--shop-warn-fg)'
    btn.parentElement.append(probe)
    const expect = getComputedStyle(probe).color
    probe.remove()
    const cs = getComputedStyle(btn)
    return {text: btn.textContent.trim(), disabled: btn.disabled, opacity: +cs.opacity, color: cs.color, expect}
  })
  assert(ink, `[${tag}] expected a warn key in the footer`)
  assert.equal(ink.opacity, 1, `[${tag}] warn key must not be faded: ${JSON.stringify(ink)}`)
  assert.equal(ink.color, ink.expect, `[${tag}] warn key must use the warn ink: ${JSON.stringify(ink)}`)
}

function assertShopGeom(geom, vp, tag = vp.name) {
  assert.equal(geom.stageDrawerOverlap, 0, `[${tag}] stage/drawer overlap: ${JSON.stringify(geom)}`)
  assert.deepEqual(geom.internalOverlaps, [], `[${tag}] drawer internal overlaps: ${JSON.stringify(geom)}`)
  assert.equal(geom.outOfBounds, false, `[${tag}] viewport overflow: ${JSON.stringify(geom)}`)
  assert.deepEqual(geom.tooSmall, [], `[${tag}] touch targets below ${vp.minTouchPx}px: ${JSON.stringify(geom)}`)
  assert.equal(geom.hiddenWhileShop, true, `[${tag}] competing HUD must hide when shop is open`)
  if (vp.name.startsWith('desktop')) {
    assert(geom.stageRatioW >= 0.65, `[${tag}] desktop 3D stage must be >= 65% width, got ${geom.stageRatioW}`)
  }
  const isClothing = vp.shopId === 'shop_nikoniko_apparel'
  assert.equal(geom.outfitUi, isClothing, `[${tag}] draft bar + style filter only in the clothing shop: ${JSON.stringify(geom)}`)
  assert.deepEqual(geom.barIssues, [], `[${tag}] draft bar layout: ${JSON.stringify(geom)}`)
  assert.equal(geom.domOrder, true, `[${tag}] drawer order must be tabs → style filter → … → status → list: ${JSON.stringify(geom)}`)
  assert.deepEqual(geom.disabledIssues, [], `[${tag}] disabled button contrast: ${JSON.stringify(geom)}`)
}

let browser
try {
  const execPath = process.env.CHROMIUM || undefined
  browser = await chromium.launch({headless: true, executablePath: execPath})

  const viewports = [
    {name: 'desktop-1280x720', width: 1280, height: 720, hasTouch: false, minTouchPx: 34, shopId: 'shop_nikoniko_apparel'},
    {name: 'mobile-portrait-390x844', width: 390, height: 844, hasTouch: true, minTouchPx: 44, shopId: 'shop_nikoniko_apparel'},
    {name: 'mobile-landscape-844x390', width: 844, height: 390, hasTouch: true, minTouchPx: 40, shopId: 'shop_shizijie_ebike'},
  ]

  for (const vp of viewports) {
    const context = await browser.newContext({
      viewport: {width: vp.width, height: vp.height},
      hasTouch: vp.hasTouch,
      isMobile: vp.hasTouch,
    })
    const page = await context.newPage()
    const errors = []
    page.on('pageerror', e => errors.push(String(e)))
    page.on('console', m => { if (m.type() === 'error') errors.push(m.text()) })

    await page.goto(url, {waitUntil: 'load'})
    await page.waitForFunction(() => Boolean(window.__shopHarness))

    // 1. Check street HUD `.render-entry` vs `.minimap` & `.road-name` zero overlap BEFORE opening shop
    const streetOverlap = await page.evaluate(() => {
      const ids = ['.minimap', '.road-name', '.render-entry']
      const rects = ids
        .map(sel => {
          const el = document.querySelector(sel)
          if (!el) return null
          const cs = getComputedStyle(el)
          if (cs.display === 'none' || cs.visibility === 'hidden') return null
          const r = el.getBoundingClientRect()
          return {sel, l: r.left, t: r.top, r: r.right, b: r.bottom}
        })
        .filter(Boolean)
      const overlaps = []
      for (let i = 0; i < rects.length; i++) {
        for (let j = i + 1; j < rects.length; j++) {
          const a = rects[i], b = rects[j]
          const ox = Math.max(0, Math.min(a.r, b.r) - Math.max(a.l, b.l))
          const oy = Math.max(0, Math.min(a.b, b.b) - Math.max(a.t, b.t))
          if (ox * oy > 1) overlaps.push([a.sel, b.sel, Math.round(ox * oy)])
        }
      }
      return {rects, overlaps}
    })
    assert.deepEqual(streetOverlap.overlaps, [], `[${vp.name}] street HUD overlap: ${JSON.stringify(streetOverlap)}`)

    // 2. Open phone first (on desktop) then open shop to assert .st-phone auto-collapses cleanly on shop:open
    await page.evaluate(({shopId, testPhone}) => {
      if (testPhone) window.__shopHarness.hud.togglePhone(true)
      window.__shopHarness.overlay.openShop(shopId)
    }, {shopId: vp.shopId, testPhone: vp.name.startsWith('desktop')})

    const geom = await measureShop(page, vp, {street: true})
    assertShopGeom(geom, vp)
    const isClothing = vp.shopId === 'shop_nikoniko_apparel'

    await assertListAndButtons(page, vp.name)
    await shot(page, `${vp.name}.png`)

    // R2 touch: a tap on the stage-foot draft bar must reach the button (the stage captures every other pointer)
    if (vp.hasTouch && isClothing) {
      const hookCalls = () =>
        page.evaluate(() => window.__shopHarness.logs.previews.length + window.__shopHarness.logs.rollbacks.length)
      const before = await hookCalls()
      await page.tap('.shop-outfit-random')
      const mixed = await page.evaluate(() => ({
        drafted: [...document.querySelectorAll('.shop-outfit-chip')].some(c => c.dataset.state !== 'worn'),
        revertEnabled: !document.querySelector('.shop-outfit-revert').disabled,
      }))
      assert((await hookCalls()) > before, `[${vp.name}] tap on 随机混搭 swallowed by the stage pointer capture`)
      assert.equal(mixed.drafted, true, `[${vp.name}] 随机混搭 must change the draft`)
      assert.equal(mixed.revertEnabled, true)
      await shot(page, `${vp.name}-mix.png`)
      await page.tap('.shop-outfit-revert')
      const reverted = await page.evaluate(() =>
        [...document.querySelectorAll('.shop-outfit-chip')].every(c => c.dataset.state === 'worn'),
      )
      assert.equal(reverted, true, `[${vp.name}] tap on 还原 must restore the worn outfit`)
    }

    // 3. On desktop, also run live interactive E2E flow (hotkey block + preview rollback + atomic purchase + reload persist)
    if (vp.name.startsWith('desktop')) {
      // Press W inside shop -> must be blocked by input-guard; also verify .st-phone auto-collapses when shop opens
      await page.keyboard.press('KeyW')
      const blocked = await page.evaluate(() => ({
        wBlocked: window.__shopHarness.logs.hotkeyBlocked,
        phoneClosed: !document.body.hasAttribute('data-phone'),
      }))
      assert.equal(blocked.wBlocked, true, 'KeyW must be blocked while shop is open')
      assert.equal(blocked.phoneClosed, true, 'st-phone must auto-collapse on shop:open')

      // Select unowned T1 hoodie -> preview fires; press Esc -> rollback fires and real state unchanged
      await page.click('.shop-card[data-item-key="outfit_preset:outfit_guilin_hoodie"]')
      await assertWarnInk(page, vp.name)
      await page.keyboard.press('Escape')
      const afterEsc = await page.evaluate(() => ({
        isOpen: window.__shopHarness.overlay.isOpen(),
        previews: window.__shopHarness.logs.previews.length,
        rollbacks: window.__shopHarness.logs.rollbacks.length,
        equippedTop: window.__shopHarness.probe.getState().wardrobe.equipped.top,
        money: window.__shopHarness.probe.getState().money,
      }))
      assert.equal(afterEsc.isOpen, false)
      assert(afterEsc.previews >= 1 && afterEsc.rollbacks >= 1)
      assert.equal(afterEsc.equippedTop, 'top_default_tee')
      assert.equal(afterEsc.money, 200)

      // Credit reward (+¥480 -> ¥680), reopen shop, buy T1 hoodie atomically -> ¥200 left & equipped
      await page.evaluate(() => {
        window.__shopHarness.probe.commerce.creditReward({
          source: 'mission_delivery',
          refId: 'noodle_ui_test',
          amount: 480,
          idempotencyKey: 'ui_fund_1',
        })
        window.__shopHarness.overlay.openShop('shop_nikoniko_apparel')
      })
      await page.click('.shop-card[data-item-key="outfit_preset:outfit_guilin_hoodie"]')
      await page.click('.shop-act-primary')
      const afterBuy = await page.evaluate(() => ({
        money: window.__shopHarness.probe.getState().money,
        equippedTop: window.__shopHarness.probe.getState().wardrobe.equipped.top,
        btnText: document.querySelector('.shop-act-primary').textContent.trim(),
      }))
      assert.equal(afterBuy.money, 200)
      assert.equal(afterBuy.equippedTop, 'top_guilin_hoodie')
      assert.equal(afterBuy.btnText, '正在穿戴')

      // Reload page & verify glol.save.v1 persisted money + outfit!
      await page.reload({waitUntil: 'load'})
      await page.waitForFunction(() => Boolean(window.__shopHarness))
      const afterReload = await page.evaluate(() => ({
        money: window.__shopHarness.probe.getState().money,
        equippedTop: window.__shopHarness.probe.getState().wardrobe.equipped.top,
        ownedPresets: window.__shopHarness.probe.getState().wardrobe.ownedPresetIds,
      }))
      assert.equal(afterReload.money, 200)
      assert.equal(afterReload.equippedTop, 'top_guilin_hoodie')
      assert(afterReload.ownedPresets.includes('outfit_guilin_hoodie'))

      // ---------- IDOK-674 R2 自由穿搭试衣台（真实鼠标点击，穿过舞台的 setPointerCapture） ----------
      const readDraft = () =>
        page.evaluate(() => {
          const h = window.__shopHarness
          const wear = document.querySelector('.shop-outfit-wear')
          const msg = document.querySelector('.shop-status-msg')
          const banner = document.querySelector('.shop-preview-banner')
          return {
            chips: Object.fromEntries(
              [...document.querySelectorAll('.shop-outfit-chip')].map(c => [c.dataset.slot, {id: c.dataset.itemId, state: c.dataset.state}]),
            ),
            wear: {text: wear.textContent.trim(), disabled: wear.disabled, tone: wear.dataset.tone},
            revertDisabled: document.querySelector('.shop-outfit-revert').disabled,
            previews: h.logs.previews.length,
            rollbacks: h.logs.rollbacks.length,
            lastPreview: h.logs.previews.at(-1) ?? null,
            lastRollback: h.logs.rollbacks.at(-1) ?? null,
            equipped: {...h.probe.getState().wardrobe.equipped},
            money: h.probe.getState().money,
            activeTab: document.querySelector('.shop-tab.on')?.dataset.tab,
            selected: document.querySelector('.shop-card.selected')?.dataset.itemKey,
            status: msg.hidden ? '' : msg.textContent.trim(),
            statusTone: msg.dataset.tone,
            banner: banner.hidden ? '' : banner.textContent.trim(),
            primary: document.querySelector('.shop-act-primary').textContent.trim(),
          }
        })
      const listed = () =>
        page.evaluate(() =>
          [...document.querySelectorAll('.shop-list .shop-card')].map(c => ({key: c.dataset.itemKey, style: c.dataset.style})),
        )
      const allWorn = d => Object.values(d.chips).every(c => c.state === 'worn')

      await page.evaluate(() => window.__shopHarness.overlay.openShop('shop_nikoniko_apparel'))
      let d = await readDraft()
      assert.equal(d.chips.top.id, 'top_guilin_hoodie')
      assert.equal(allWorn(d), true, `fresh draft must equal the worn outfit: ${JSON.stringify(d.chips)}`)
      assert.equal(d.wear.disabled, true)
      assert.equal(d.revertDisabled, true)

      // a) Cross-slot: try an unowned top under 上衣, then trousers under 下装 -> both stay on the figure
      await page.click('.shop-tab[data-tab="top"]')
      await page.click('.shop-card[data-item-key="outfit_item:top_lijiang_shell"]')
      await page.click('.shop-tab[data-tab="bottom"]')
      d = await readDraft()
      assert.equal(d.chips.top.id, 'top_lijiang_shell', 'switching to 下装 must keep the top being tried on')
      assert.equal(d.chips.top.state, 'unowned')
      assert.equal(d.selected, 'outfit_item:bottom_guilin_cargo', '下装 tab lands on the draft trousers')
      await page.click('.shop-card[data-item-key="outfit_item:bottom_guochao_drape"]')
      d = await readDraft()
      assert.equal(d.lastPreview.top, 'top_lijiang_shell', `mixed preview lost the top: ${JSON.stringify(d.lastPreview)}`)
      assert.equal(d.lastPreview.bottom, 'bottom_guochao_drape')
      assert.equal(d.lastPreview.shoes, 'shoes_guilin_canvas')
      assert.equal(d.chips.bottom.state, 'unowned')
      assert.match(d.wear.text, /需购 2 件/)
      assert.match(d.banner, /2 件未购/)
      assert.equal(d.equipped.top, 'top_guilin_hoodie')
      await page.click('.shop-tab[data-tab="top"]')
      d = await readDraft()
      assert.equal(d.selected, 'outfit_item:top_lijiang_shell', 'back on 上衣 the draft top is selected')
      assert.equal(d.lastPreview.bottom, 'bottom_guochao_drape', 'tab switches must not reset the draft')
      await shot(page, 'desktop-1280x720-free-mix.png')

      // b) 穿上这套 with unowned pieces: refused, nothing charged, jumps to the first unowned piece
      await page.click('.shop-tab[data-tab="shoes"]')
      await page.click('.shop-outfit-wear')
      d = await readDraft()
      assert.equal(d.equipped.top, 'top_guilin_hoodie')
      assert.equal(d.money, 200)
      assert.equal(d.statusTone, 'warn')
      assert.match(d.status, /未购/)
      assert.equal(d.activeTab, 'top')
      assert.equal(d.selected, 'outfit_item:top_lijiang_shell')
      assert.match(d.primary, /余额不足|购买/, `primary must now offer the unowned top: ${d.primary}`)

      // c) 还原 -> figure back to what is worn
      const rollbacksBefore = d.rollbacks
      await page.click('.shop-outfit-revert')
      d = await readDraft()
      assert.equal(d.rollbacks, rollbacksBefore + 1)
      assert.equal(d.lastRollback.top, 'top_guilin_hoodie')
      assert.equal(allWorn(d), true)
      assert.equal(d.wear.disabled, true)
      assert.equal(d.banner, '')

      // d) Style filter: 国潮 narrows 上衣 (and stays on when switching to 下装); 全部 restores
      const allTops = (await listed()).length
      await page.click('.shop-style-chip[data-style="guochao"]')
      const guochaoTops = await listed()
      const chip = await page.evaluate(() => {
        const el = document.querySelector('.shop-style-chip[data-style="guochao"]')
        return {n: Number(el.querySelector('b').textContent), pressed: el.getAttribute('aria-pressed')}
      })
      assert.equal(chip.pressed, 'true')
      assert(guochaoTops.some(c => c.key === 'outfit_item:top_guochao_pankou'))
      assert(!guochaoTops.some(c => c.key === 'outfit_item:top_guilin_hoodie'))
      assert(guochaoTops.every(c => c.style === 'guochao' || c.style === 'any'), JSON.stringify(guochaoTops))
      assert.equal(guochaoTops.filter(c => c.style === 'guochao').length, chip.n)
      assert(guochaoTops.length < allTops)
      await page.click('.shop-tab[data-tab="bottom"]')
      const guochaoBottoms = await listed()
      assert(guochaoBottoms.some(c => c.key === 'outfit_item:bottom_guochao_drape'))
      assert(guochaoBottoms.every(c => c.style === 'guochao' || c.style === 'any'), JSON.stringify(guochaoBottoms))
      await assertListAndButtons(page, 'desktop-1280x720-style-filter')
      await shot(page, 'desktop-1280x720-style-filter.png')

      // e) 随机混搭 follows the filter (国潮 tops/bottom/shoe), previews, never charges or equips
      const previewsBefore = d.previews
      await page.click('.shop-outfit-random')
      d = await readDraft()
      assert(d.previews > previewsBefore, '随机混搭 click swallowed')
      assert(['top_guochao_pankou', 'top_daily_neochinese'].includes(d.lastPreview.top), `expected guochao top, got ${d.lastPreview.top}`)
      assert.equal(d.lastPreview.bottom, 'bottom_guochao_drape')
      assert.equal(d.lastPreview.shoes, 'shoes_guochao_sneaker')
      assert.equal(d.lastPreview.hat, 'hat_guilin_cap', '随机混搭 keeps 头饰')
      assert.equal(d.money, 200)
      assert.equal(d.equipped.top, 'top_guilin_hoodie')
      await page.click('.shop-style-chip[data-style="all"]')
      assert((await listed()).length > guochaoBottoms.length)
      const prevMix = d.chips
      await page.click('.shop-outfit-random')
      d = await readDraft()
      assert(['top', 'bottom', 'shoes'].some(sl => d.chips[sl].id !== prevMix[sl].id), '随机混搭 must change the mix')

      // f) 穿上这套 with an all-owned mix: one click wears + persists, other slots keep the worn pieces
      await page.click('.shop-outfit-revert')
      await page.click('.shop-tab[data-tab="top"]')
      await page.click('.shop-card[data-item-key="outfit_item:top_default_tee"]')
      await page.click('.shop-tab[data-tab="bottom"]')
      await page.click('.shop-card[data-item-key="outfit_item:bottom_starter_denim"]')
      d = await readDraft()
      assert.equal(d.chips.top.state, 'draft')
      assert.equal(d.chips.bottom.state, 'draft')
      assert.equal(d.wear.text, '穿上这套')
      assert.equal(d.wear.tone, 'go')
      assert.equal(d.wear.disabled, false)
      await page.click('.shop-outfit-wear')
      d = await readDraft()
      assert.equal(d.equipped.top, 'top_default_tee')
      assert.equal(d.equipped.bottom, 'bottom_starter_denim')
      assert.equal(d.equipped.shoes, 'shoes_guilin_canvas')
      assert.equal(d.equipped.hat, 'hat_guilin_cap')
      assert.equal(d.money, 200)
      assert.equal(d.lastRollback.bottom, 'bottom_starter_denim', 'figure must settle on the newly worn outfit')
      assert.equal(allWorn(d), true)
      assert.equal(d.wear.text, '已穿上')
      assert.equal(d.primary, '正在穿戴')

      // g) Esc after another unowned try-on still rolls back strictly; reload keeps the one-click outfit
      await page.click('.shop-card[data-item-key="outfit_item:bottom_night_moto"]')
      await page.keyboard.press('Escape')
      d = await readDraft()
      assert.equal(await page.evaluate(() => window.__shopHarness.overlay.isOpen()), false)
      assert.equal(d.lastRollback.bottom, 'bottom_starter_denim')
      assert.equal(d.equipped.bottom, 'bottom_starter_denim')
      await page.reload({waitUntil: 'load'})
      await page.waitForFunction(() => Boolean(window.__shopHarness))
      const mixPersisted = await page.evaluate(() => window.__shopHarness.probe.getState().wardrobe.equipped)
      assert.equal(mixPersisted.top, 'top_default_tee')
      assert.equal(mixPersisted.bottom, 'bottom_starter_denim')
    }

    assert.deepEqual(errors, [], `[${vp.name}] console/page errors: ${JSON.stringify(errors)}`)
    console.log(`  ok   ${vp.name} (${JSON.stringify(geom)})`)
    await context.close()
  }

  // R4-Final 山水印 (default skin): the street HUD mounts, then `data-hud` is removed so every token falls back to the
  // shanshui skin; the clothing shop runs the same zero-overlap / touch-size / draft-bar gates on all three viewports
  for (const base of viewports) {
    const vp = {...base, shopId: 'shop_nikoniko_apparel'}
    const tag = `shanshui-${vp.name}`
    const context = await browser.newContext({
      viewport: {width: vp.width, height: vp.height},
      hasTouch: vp.hasTouch,
      isMobile: vp.hasTouch,
    })
    const page = await context.newPage()
    const errors = []
    page.on('pageerror', e => errors.push(String(e)))
    page.on('console', m => { if (m.type() === 'error') errors.push(m.text()) })

    await page.goto(url, {waitUntil: 'load'})
    await page.waitForFunction(() => Boolean(window.__shopHarness))
    const skin = await page.evaluate(shopId => {
      delete document.body.dataset.hud
      window.__shopHarness.overlay.openShop(shopId)
      return document.body.dataset.hud ?? null
    }, vp.shopId)
    assert.equal(skin, null, `[${tag}] data-hud must stay removed for the shanshui skin`)

    const geom = await measureShop(page, vp, {street: false})
    assertShopGeom(geom, vp, tag)
    assert.equal(geom.skin, 'shanshui')
    await assertListAndButtons(page, tag)
    await shot(page, `${tag}.png`)

    if (vp.name.startsWith('desktop')) {
      // ¥200 can't buy the hoodie set: the footer warn key keeps the seal ink, unfaded, then Esc rolls the try-on back
      await page.click('.shop-card[data-item-key="outfit_preset:outfit_guilin_hoodie"]')
      await assertWarnInk(page, tag)
      await page.keyboard.press('Escape')
    }

    assert.deepEqual(errors, [], `[${tag}] console/page errors: ${JSON.stringify(errors)}`)
    console.log(`  ok   ${tag} (${JSON.stringify(geom)})`)
    await context.close()
  }

  console.log('\nALL 3-VIEWPORT HEADLESS SHOP UI CHECKS PASSED (street + shanshui)')
} finally {
  await browser?.close()
  await new Promise(resolve => server.close(resolve))
  await rm(tempDir, {recursive: true, force: true})
}
