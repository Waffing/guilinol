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
  centreKeepOut,
  defaultMobileLayoutConfig,
  EDGE_OFFSET_MAX,
  EDGE_OFFSET_MIN,
  loadMobileLayoutConfig,
  MOBILE_CONTROL_IDS,
  MOBILE_LAYOUT_STORAGE_KEY,
  placePrimaryAction,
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

// IDOK-981：主动作键（.vehicle-action）在所有键位组合下避开拇指键、留在屏内、不进屏幕中央。
// 槽位数字直接从 walk.css 读（竖屏表 + 横屏 max-height:500 表），不在测试里另抄一份。
{
  const walkCss = readFileSync('web/src/ui/walk.css', 'utf8')
  const vars = (block) => Object.fromEntries([...block.matchAll(/--([a-z])-([xyd]):(-?[\d.]+)px/g)].map(m => [`${m[1]}${m[2]}`, +m[3]]))
  const landStart = walkCss.indexOf('@media (pointer:coarse) and (not (any-pointer:fine)) and (max-height:500px){')
  const portraitCss = walkCss.slice(0, landStart), landCss = walkCss.slice(landStart, walkCss.indexOf('\n}', landStart))
  const tables = (css) => {
    const base = vars(css.match(/body\{[^}]*--j-x[^}]*\}/)[0])
    const out = {arc: base}
    for (const layout of ['column', 'corner']) out[layout] = {...base, ...vars(css.match(new RegExp(`body\\[data-thumb-layout=${layout}\\]\\{[^}]*\\}`))[0])}
    return out
  }
  const SLOTS = {portrait: tables(portraitCss), landscape: tables(landCss)}
  assert.equal(SLOTS.portrait.column.fy, 216)
  assert.equal(SLOTS.landscape.column.ay, 14)

  // 与 walk.css 第 41–43 行的 --k 上限一致
  const kOf = (scale, w, h) => Math.min(scale, w < 360 ? .92 : w < 390 ? 1.05 : Infinity, h <= 400 ? 1.05 : Infinity)
  const SLOT_OF = {jump: 'a', punch: 'p', crouch: 'c', view: 'e', fpv: 'v', emote: 'f', hail: 'h'}

  function scene({w, h, layout, scale, left, label, custom = {}}) {
    const land = h <= 500, t = SLOTS[land ? 'landscape' : 'portrait'][layout], k = kOf(scale, w, h)
    const rect = (fromLeftEdge, x, y, size) => {
      const off = Math.min(Math.max(4, x), w - size - 4), bottom = Math.min(Math.max(4, y), h - size - 4)
      const l = fromLeftEdge ? off : w - off - size
      return {left: l, right: l + size, top: h - bottom - size, bottom: h - bottom}
    }
    const obstacles = []
    const jc = custom.joystick ?? {dx: 0, dy: 0}
    obstacles.push(rect(!left, t.jx * k + jc.dx, t.jy * k + jc.dy, t.jd * k))
    for (const [id, slot] of Object.entries(SLOT_OF)) {
      const c = custom[id] ?? {dx: 0, dy: 0}
      obstacles.push(rect(left, t[`${slot}x`] * k + c.dx, t[`${slot}y`] * k + c.dy, t[`${slot}d`] * k))
    }
    // 道具栏：竖屏站在摇杆列上方（stick-top + 12），横屏贴底居中；宽按 6 格估
    const stickTop = (t.jy + t.jd) * k
    const hb = land
      ? {left: w / 2 - 125, right: w / 2 + 125, top: h - 6 - 44, bottom: h - 6}
      : (() => { const x0 = left ? w - (t.jx * k - 6) - 250 : t.jx * k - 6; return {left: x0, right: x0 + 250, top: h - stickTop - 12 - 44, bottom: h - stickTop - 12} })()
    obstacles.push(hb)
    // 气血条：竖屏紧贴道具栏上方（宽约 222、高 22），横屏在底边中段，模型里只放竖屏这条
    if (!land) obstacles.push({left: hb.left, right: hb.left + 222, top: hb.top - 27, bottom: hb.top - 5})
    // 主按钮基准（walk.css 手机规则）：竖屏 bottom = stick-top + 96、居中、max-width 100vw-168；横屏 bottom 82、中心 50%-32px
    const bh = land ? 30 : 43, bw = Math.min(label, land ? w - 388 : w - 168)
    const cx = land ? w / 2 - 32 : w / 2, bb = land ? 82 : stickTop + 96
    const box = {left: cx - bw / 2, right: cx + bw / 2, top: h - bb - bh, bottom: h - bb}
    return {box, obstacles}
  }

  const hit = (a, b, gap = 0) => Math.min(a.right, b.right) - Math.max(a.left, b.left) > -gap + 1e-6 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > -gap + 1e-6

  test('IDOK-981 primary action clears every thumb layout × hand × scale × width × orientation', () => {
    let combos = 0, moved = 0
    for (const [w, h] of [[320, 640], [390, 844], [640, 320], [844, 390]])
      for (const layout of ['arc', 'column', 'corner'])
        for (const scale of [.8, .9, 1, 1.1, 1.2])
          for (const left of [false, true])
            for (const label of [82, 150]) {
              const {box, obstacles} = scene({w, h, layout, scale, left, label})
              const res = placePrimaryAction({vw: w, vh: h, box, obstacles})
              const where = `${w}x${h} ${layout} ${scale} ${left ? 'left' : 'right'} w${label}`
              assert.ok(res.ok, `no slot found: ${where} ${JSON.stringify({box, obstacles})}`)
              const r = {left: box.left + res.dx, right: box.right + res.dx, top: box.top + res.dy, bottom: box.bottom + res.dy}
              obstacles.forEach((o, i) => assert.ok(!hit(r, o), `${where}: overlaps obstacle ${i} ${JSON.stringify({r, o})}`))
              assert.ok(r.left >= 3.5 && r.right <= w - 3.5 && r.top >= 3.5 && r.bottom <= h - 3.5, `${where}: off-screen ${JSON.stringify(r)}`)
              const keep = centreKeepOut(w, h)
              keep.bottom = Math.min(keep.bottom, box.top)
              assert.ok(!hit(r, keep), `${where}: moves into the screen centre ${JSON.stringify(r)}`)
              combos++; if (res.dx || res.dy) moved++
            }
    assert.equal(combos, 240)
    assert.ok(moved > 0, 'the reported 320×640 column 0.8 right case must actually move')
  })

  test('IDOK-981 reported case: 320×640 column 0.8 right-hand moves the action off the emote key', () => {
    const {box, obstacles} = scene({w: 320, h: 640, layout: 'column', scale: .8, left: false, label: 150})
    const emote = obstacles[6]
    assert.ok(hit(box, emote), 'baseline really overlaps the emote key (regression fixture)')
    const res = placePrimaryAction({vw: 320, vh: 640, box, obstacles})
    assert.ok(res.ok && (res.dx !== 0 || res.dy !== 0))
    const r = {left: box.left + res.dx, right: box.right + res.dx, top: box.top + res.dy, bottom: box.bottom + res.dy}
    assert.ok(!hit(r, emote, 6), 'keeps a 6px gap from the emote key')
  })

  test('IDOK-981 dragged emote key onto the action spot: action steps aside, already-clear layouts stay put', () => {
    const clear = scene({w: 390, h: 844, layout: 'arc', scale: 1, left: false, label: 82})
    assert.deepEqual(placePrimaryAction({vw: 390, vh: 844, ...clear}), {dx: 0, dy: 0, ok: true})
    // 表情键被拖到主按钮正下方附近（编辑器 dx/dy 上限内）
    const dragged = scene({w: 390, h: 844, layout: 'arc', scale: 1, left: false, label: 82, custom: {emote: {dx: 150, dy: 60}}})
    const res = placePrimaryAction({vw: 390, vh: 844, ...dragged})
    assert.ok(res.ok)
    const r = {left: dragged.box.left + res.dx, right: dragged.box.right + res.dx, top: dragged.box.top + res.dy, bottom: dragged.box.bottom + res.dy}
    dragged.obstacles.forEach((o, i) => assert.ok(!hit(r, o), `overlaps obstacle ${i}`))
  })
}

test('IDOK-981 browser-measured 320×640 column 1.0: baseline touching the centre band still slides off the emote key', () => {
  // getBoundingClientRect() values from QA build (骑电动车 prompt next to a parked e-bike), scale 1 → --k 0.92
  const box = {left: 101, top: 381, right: 219, bottom: 424}
  const obstacles = [
    [15, 520, 112, 618], [248, 559, 303, 614], [259, 506, 302, 548], [261, 403, 300, 441], [200, 513, 239, 552], [263, 355, 300, 392],
    [195, 566, 239, 611], [200, 403, 239, 441], [9, 464, 171, 508], [246, 12, 314, 80], [250, 86, 310, 108], [12, 56, 158, 91],
    [12, 10, 230, 52], [12, 98, 142, 128], [12, 133, 125, 163], [9, 437, 231, 459],
  ].map(([left, top, right, bottom]) => ({left, top, right, bottom}))
  const res = placePrimaryAction({vw: 320, vh: 640, box, obstacles})
  assert.ok(res.ok)
  const r = {left: box.left + res.dx, right: box.right + res.dx, top: box.top + res.dy, bottom: box.bottom + res.dy}
  obstacles.forEach((o, i) => assert.ok(!(Math.min(r.right, o.right) > Math.max(r.left, o.left) && Math.min(r.bottom, o.bottom) > Math.max(r.top, o.top)), `overlaps ${i}`))
  assert.ok(res.dy >= 0, 'never rises toward the character')
})
