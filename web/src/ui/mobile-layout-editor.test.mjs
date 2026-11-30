// IDOK-636 单测：覆盖手机自定义键位配置清洗/持久化/水平平移变量落盘/镜像拖拽、
// 键位重构槽位解耦（叫车移出 C 位）、常驻 HUD 零 backdrop-filter 红线及摔倒爬起 DOM 状态。
import assert from 'node:assert/strict'
import {mkdtempSync, readFileSync, rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {test} from 'node:test'
import {pathToFileURL} from 'node:url'
import {build} from 'esbuild'

const tmpDir = mkdtempSync(join(tmpdir(), 'idok-636-test-'))
const bundleFile = join(tmpDir, 'mobile-layout-editor.mjs')
await build({
  entryPoints: ['web/src/ui/mobile-layout-editor.ts'],
  outfile: bundleFile,
  bundle: true,
  format: 'esm',
  platform: 'neutral',
  mainFields: ['module', 'main'],
  plugins: [
    {
      name: 'stub-css',
      setup(b) {
        b.onLoad({filter: /\.css$/}, () => ({contents: '', loader: 'js'}))
      },
    },
  ],
})

const {
  applyMobileLayoutConfig,
  computeDraggedDelta,
  CTL_OPACITY_MAX,
  CTL_OPACITY_MIN,
  CTL_SCALE_MAX,
  CTL_SCALE_MIN,
  defaultMobileLayoutConfig,
  EDGE_OFFSET_MAX,
  EDGE_OFFSET_MIN,
  loadMobileLayoutConfig,
  MOBILE_CONTROL_IDS,
  MOBILE_LAYOUT_STORAGE_KEY,
  sanitizeMobileLayoutConfig,
  saveMobileLayoutConfig,
} = await import(pathToFileURL(bundleFile).href)

process.on('exit', () => {
  try { rmSync(tmpDir, {recursive: true, force: true}) } catch {}
})

function createMemStorage() {
  const map = new Map()
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(k, String(v)) },
    removeItem: (k) => { map.delete(k) },
  }
}

function createFakeStyleTarget() {
  const props = new Map()
  return {
    props,
    style: {
      setProperty: (name, value) => { props.set(name, String(value)) },
      removeProperty: (name) => { props.delete(name) },
    },
  }
}

test('IDOK-636: mobile layout config sanitization clamps edge offset, opacity, and per-control overrides', () => {
  const dirty = {
    version: 1,
    edgeOffsetPx: 999,
    globalOpacity: 0.05,
    controls: {
      jump: {dx: 420, dy: -500, scale: 2.5, opacity: 1.8},
      hail: {dx: -999, dy: 999, scale: 0.2, opacity: 0.1},
      joystick: {dx: 0, dy: 0, scale: 1.0},
      unknown: {dx: 20, dy: 20},
    },
  }
  const clean = sanitizeMobileLayoutConfig(dirty)
  assert.equal(clean.edgeOffsetPx, EDGE_OFFSET_MAX)
  assert.equal(clean.globalOpacity, CTL_OPACITY_MIN)
  assert.deepEqual(clean.controls.jump, {dx: 180, dy: -120, scale: CTL_SCALE_MAX, opacity: CTL_OPACITY_MAX})
  assert.deepEqual(clean.controls.hail, {dx: -160, dy: 220, scale: CTL_SCALE_MIN, opacity: CTL_OPACITY_MIN})
  assert.equal(clean.controls.joystick, undefined, 'no-op default override is pruned')
  assert.equal(clean.controls.unknown, undefined, 'unknown control id is ignored')

  const neg = sanitizeMobileLayoutConfig({edgeOffsetPx: -20, globalOpacity: 2})
  assert.equal(neg.edgeOffsetPx, EDGE_OFFSET_MIN)
  assert.equal(neg.globalOpacity, CTL_OPACITY_MAX)
})

test('IDOK-636: localStorage persistence round-trip & corruption recovery', () => {
  const store = createMemStorage()
  assert.deepEqual(loadMobileLayoutConfig(store), defaultMobileLayoutConfig())

  const cfg = {
    version: 1,
    edgeOffsetPx: 36,
    globalOpacity: 0.85,
    controls: {
      jump: {dx: 12, dy: 18, scale: 1.15, opacity: 0.95},
      fpv: {dx: -8, dy: 10},
    },
  }
  saveMobileLayoutConfig(cfg, store)
  const raw = store.getItem(MOBILE_LAYOUT_STORAGE_KEY)
  assert.ok(raw && raw.includes('"edgeOffsetPx":36'))
  assert.deepEqual(loadMobileLayoutConfig(store), cfg)

  store.setItem(MOBILE_LAYOUT_STORAGE_KEY, '{broken json')
  assert.deepEqual(loadMobileLayoutConfig(store), defaultMobileLayoutConfig())
})

test('IDOK-636: applyMobileLayoutConfig writes --thumb-edge-x, --thumb-opacity & per-control CSS vars', () => {
  const target = createFakeStyleTarget()
  applyMobileLayoutConfig({
    version: 1,
    edgeOffsetPx: 44,
    globalOpacity: 0.8,
    controls: {
      joystick: {dx: 14, dy: 8, scale: 1.1, opacity: 0.9},
      jump: {dx: 6, dy: 12},
    },
  }, target)

  assert.equal(target.props.get('--thumb-edge-x'), '44px')
  assert.equal(target.props.get('--thumb-opacity'), '0.8')
  assert.equal(target.props.get('--ctl-joystick-dx'), '14px')
  assert.equal(target.props.get('--ctl-joystick-dy'), '8px')
  assert.equal(target.props.get('--ctl-joystick-s'), '1.1')
  assert.equal(target.props.get('--ctl-joystick-o'), '0.9')
  assert.equal(target.props.get('--ctl-jump-dx'), '6px')
  assert.equal(target.props.get('--ctl-jump-dy'), '12px')
  assert.equal(target.props.has('--ctl-hail-dx'), false)

  // Resetting clears per-control properties cleanly
  applyMobileLayoutConfig(defaultMobileLayoutConfig(), target)
  assert.equal(target.props.get('--thumb-edge-x'), '0px')
  assert.equal(target.props.get('--thumb-opacity'), '1')
  for (const id of MOBILE_CONTROL_IDS) {
    assert.equal(target.props.has(`--ctl-${id}-dx`), false)
    assert.equal(target.props.has(`--ctl-${id}-dy`), false)
    assert.equal(target.props.has(`--ctl-${id}-s`), false)
    assert.equal(target.props.has(`--ctl-${id}-o`), false)
  }
})

test('IDOK-636: computeDraggedDelta handles right-hand & left-hand mirror anchors accurately', () => {
  // Right-hand mode: joystick is left-anchored (moving right increases dx), jump is right-anchored (moving left increases dx)
  const joyR = computeDraggedDelta({controlId: 'joystick', startDx: 0, startDy: 0, pointerDeltaX: 30, pointerDeltaY: -20, leftHand: false})
  assert.deepEqual(joyR, {dx: 30, dy: 20})
  const jumpR = computeDraggedDelta({controlId: 'jump', startDx: 0, startDy: 0, pointerDeltaX: -30, pointerDeltaY: -20, leftHand: false})
  assert.deepEqual(jumpR, {dx: 30, dy: 20})

  // Left-hand mirror: joystick is right-anchored, jump is left-anchored
  const joyL = computeDraggedDelta({controlId: 'joystick', startDx: 0, startDy: 0, pointerDeltaX: -30, pointerDeltaY: -20, leftHand: true})
  assert.deepEqual(joyL, {dx: 30, dy: 20})
  const jumpL = computeDraggedDelta({controlId: 'jump', startDx: 0, startDy: 0, pointerDeltaX: 30, pointerDeltaY: -20, leftHand: true})
  assert.deepEqual(jumpL, {dx: 30, dy: 20})
})

test('IDOK-636: HUD CSS obeys zero backdrop-filter redline (IDOK-297), decouples hail from C-spot, and includes fpv + knockdown getup', () => {
  const hudCssFiles = [
    'web/src/ui/walk.css',
    'web/src/ui/thumb-glyphs.css',
    'web/src/ui/hotbar.css',
    'web/src/ui/stats.css',
    'web/src/ui/chat.css',
    'web/src/ui/mp-roster-panel.css',
    'web/src/ui/mobile-layout-editor.css',
    'web/src/combat/combat.css',
  ]
  for (const file of hudCssFiles) {
    const css = readFileSync(file, 'utf8')
    assert.equal(/backdrop-filter\s*:/i.test(css), false, `${file} must not use backdrop-filter on HUD`)
  }
  const kdSrc = readFileSync('web/src/walk/knockdown.ts', 'utf8')
  assert.equal(/backdrop-filter\s*:/i.test(kdSrc), false, 'knockdown HUD must not use backdrop-filter')
  assert.match(kdSrc, /walk:knockdown-state/, 'knockdown must emit walk:knockdown-state for mobile getup button')
  assert.match(kdSrc, /dataset\.kdPhase/, 'knockdown must expose data-kd-phase on body')

  const walkCss = readFileSync('web/src/ui/walk.css', 'utf8')
  assert.match(walkCss, /\.walk-ui \.btn-hail\{--x:var\(--h-x\)/, 'btn-hail must be decoupled to secondary slot H')
  assert.match(walkCss, /\.walk-ui \.btn-fpv\{--x:var\(--v-x\)/, 'btn-fpv must occupy dedicated slot V')
  assert.match(walkCss, /\.walk-ui \.btn-getup\{/, 'btn-getup must exist for mobile knockdown C-spot replacement')
  assert.match(walkCss, /--thumb-edge-x/, 'walk.css must consume --thumb-edge-x horizontal edge offset')

  const fpvSvg = readFileSync('web/src/ui/thumb-fpv.svg', 'utf8')
  assert.equal(fpvSvg.includes('--'), false, 'thumb-fpv.svg must not contain -- (CSS mask hazard)')
})

test('IDOK-636 rework: input-guard coexistence, debug stack clearance, Mixue staff yield, riding editor override, settings reset sync, and viewport clamping', () => {
  // 1. input-guard retains both IDOK-316 Mixue staff selectors/flags and IDOK-636 .ml-editor / layoutEditor
  const guardSrc = readFileSync('web/src/walk/input-guard.ts', 'utf8')
  assert.match(guardSrc, /\.drinks-staff-hud,\.drinks-staff-bar,\.drinks-ticket-rail,\.drinks-craft-bench,\.drinks-shift-card/)
  assert.match(guardSrc, /\.ml-editor/)
  assert.match(guardSrc, /dataset\.drinksCraft === '1'/)
  assert.match(guardSrc, /dataset\.drinksSettling === '1'/)
  assert.match(guardSrc, /dataset\.layoutEditor === '1'/)

  // 2. hud.css clears .render-entry & body>output below .hud-stats / .chat-bubble in coarse portrait & landscape
  const hudCss = readFileSync('web/src/ui/hud.css', 'utf8')
  assert.match(hudCss, /:root body:not\(\[data-hud="street"\]\) \.render-entry/)
  assert.match(hudCss, /:root body:has\(\.sky-ui:not\(\[hidden\]\)\):has\(\.chat-dock:not\(\[hidden\]\)\)>output/)

  // 3. Mixue staff duty mode yields mobile top-left HUD and hides .emote-toggle during craft/settling
  const statsCss = readFileSync('web/src/ui/stats.css', 'utf8')
  const chatCss = readFileSync('web/src/ui/chat.css', 'utf8')
  const rosterCss = readFileSync('web/src/ui/mp-roster-panel.css', 'utf8')
  const walkCss = readFileSync('web/src/ui/walk.css', 'utf8')
  assert.match(statsCss, /body\[data-drinks-staff="1"\] \.hud-stats\s*\{\s*display:\s*none\s*!important/)
  assert.match(chatCss, /body\[data-drinks-staff="1"\] \.chat-dock\s*\{\s*display:\s*none\s*!important/)
  assert.match(rosterCss, /body\[data-drinks-staff="1"\] \.mp-roster\s*\{\s*display:\s*none\s*!important/)
  assert.match(walkCss, /body:is\(\[data-drinks-craft="1"\],\[data-drinks-settling="1"\]\) \.emote-toggle\{display:none!important\}/)

  // 4. Riding mode + layout editor forces core editable buttons visible & hides riding-only buttons
  const editorCss = readFileSync('web/src/ui/mobile-layout-editor.css', 'utf8')
  assert.match(editorCss, /body\[data-layout-editor="1"\] \.walk-ui :is\(\.btn-jump, \.btn-crouch, \.btn-view, \.btn-fpv, \.btn-hail\)\s*\{\s*display:\s*grid\s*!important/)
  assert.match(editorCss, /body\[data-layout-editor="1"\] \.walk-ui :is\(\.btn-wheelie, \.btn-gear-up, \.btn-gear-down, \.btn-tuck, \.btn-smoke, \.vc-thumb\)\s*\{\s*display:\s*none\s*!important/)

  // 5. Settings [data-thumb-reset] syncs resetMobileLayoutConfig() without touching settings.ts
  const editorTs = readFileSync('web/src/ui/mobile-layout-editor.ts', 'utf8')
  assert.match(editorTs, /\[data-thumb-reset\]/)
  assert.match(editorTs, /resetMobileLayoutConfig\(\)/)

  // 6. Viewport safety clamp(4px, ..., calc(100vw - ... - 4px)) on joystick, action buttons, and punch button
  const combatCss = readFileSync('web/src/combat/combat.css', 'utf8')
  assert.match(walkCss, /clamp\(4px,calc\(var\(--sl\) \+ var\(--edge\) \+ var\(--j-x\)\*var\(--k\) \+ var\(--ctl-joystick-dx,0px\)\),calc\(100vw - var\(--j-sz\) - 4px\)\)/)
  assert.match(walkCss, /clamp\(4px,calc\(var\(--sr\) \+ var\(--edge\) \+ var\(--x\)\*var\(--k\) \+ var\(--dx,0px\)\),calc\(100vw - var\(--sz\) - 4px\)\)/)
  assert.match(combatCss, /clamp\(4px, calc\(env\(safe-area-inset-right\) \+ var\(--edge, 0px\) \+ var\(--p-x, 96px\) \* var\(--k, 1\) \+ var\(--ctl-punch-dx, 0px\)\), calc\(100vw - var\(--p-sz\) - 4px\)\)/)
})
