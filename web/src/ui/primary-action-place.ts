// IDOK-981 手机主动作键（.vehicle-action：上车 / 上船 / 进店 …）避让布局。
// CSS 给出基准位置（摇杆列上方、居中）；自定义键位、窄屏、缩放后，拇指键可能落进这一带。
// 这里按真实盒子算一个最小平移量（translate，不动 CSS 里的 bottom/left/transform），让主按钮让开其他按键，
// 同时不进屏幕中央（角色和道路，Rock 12-04 规则）。不靠 z-index 盖住别人。

export interface Rect {
  left: number
  top: number
  right: number
  bottom: number
}

export interface PlacePrimaryActionInput {
  /** 视口宽高（CSS px）。 */
  vw: number
  vh: number
  /** 主按钮在不平移时的盒子。 */
  box: Rect
  /** 需要让开的其他 HUD 盒子。 */
  obstacles: readonly Rect[]
  /** 与障碍保持的最小间距。 */
  gap?: number
  /** 与屏幕边缘的最小距离。 */
  margin?: number
  /** 最大上下平移量。 */
  maxShiftY?: number
}

/** 屏幕中央保留区：角色和前方道路。主按钮让位时不往这里走（下沿取基准位置上沿，见 placePrimaryAction）。 */
export function centreKeepOut(vw: number, vh: number): Rect {
  return {left: vw * 0.3, right: vw * 0.7, top: vh * 0.22, bottom: vh * 0.6}
}

function overlaps(a: Rect, b: Rect, gap: number): boolean {
  return Math.min(a.right, b.right) - Math.max(a.left, b.left) > -gap + 1e-6
    && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > -gap + 1e-6
}

/** 把 [lo, hi] 里被 blocked 区间挡住的部分去掉后，离 want 最近的可行点；没有则 null。 */
function nearestFree(want: number, lo: number, hi: number, blocked: Array<[number, number]>): number | null {
  if (hi < lo) return null
  blocked.sort((a, b) => a[0] - b[0])
  const free: Array<[number, number]> = []
  let cur = lo
  for (const [a, b] of blocked) {
    if (b < cur) continue
    if (a > hi) break
    if (a > cur) free.push([cur, Math.min(a, hi)])
    cur = Math.max(cur, b)
    if (cur > hi) break
  }
  if (cur <= hi) free.push([cur, hi])
  let best: number | null = null
  for (const [a, b] of free) {
    const x = Math.min(b, Math.max(a, want))
    if (best === null || Math.abs(x - want) < Math.abs(best - want)) best = x
  }
  return best
}

/**
 * 求主按钮的最小平移 (dx, dy)：不与任何障碍相交（含 gap），留在视口内，不进中央保留区。
 * 代价 = |dx| + 1.5·|dy|（横向挪比上下挪更不打扰视线）。原位就可行时返回 {0,0}；
 * 实在找不到位置时也返回 {0,0}，保持原样，由回归测试报出来。
 */
export function placePrimaryAction(input: PlacePrimaryActionInput): {dx: number; dy: number; ok: boolean} {
  const {vw, vh, box} = input
  const gap = input.gap ?? 6
  const margin = input.margin ?? 4
  const maxShiftY = input.maxShiftY ?? 160
  const w = box.right - box.left
  const h = box.bottom - box.top
  if (!(w > 0 && h > 0)) return {dx: 0, dy: 0, ok: true}
  // CSS 基准位置本就贴着角色下方（竖屏摇杆列上方）；保留区下沿收到基准上沿，主按钮可以在原高度横挪、往下挪，但不能比基准更往中央走。
  const keep = centreKeepOut(vw, vh)
  keep.bottom = Math.min(keep.bottom, box.top)
  const all = [...input.obstacles, keep]
  const fits = (dx: number, dy: number) => {
    const r = {left: box.left + dx, right: box.right + dx, top: box.top + dy, bottom: box.bottom + dy}
    return r.left >= margin - 0.5 && r.right <= vw - margin + 0.5 && r.top >= margin - 0.5 && r.bottom <= vh - margin + 0.5
      && all.every((o, i) => !overlaps(r, o, i === all.length - 1 ? 0 : gap))
  }
  if (fits(0, 0)) return {dx: 0, dy: 0, ok: true}

  let best: {dx: number; dy: number; cost: number} | null = null
  const step = 2
  for (let i = 0; i <= maxShiftY / step; i++) {
    for (const sign of i === 0 ? [1] : [-1, 1]) {
      const dy = sign * i * step
      if (best && 1.5 * Math.abs(dy) >= best.cost) continue
      const top = box.top + dy, bottom = box.bottom + dy
      if (top < margin - 0.5 || bottom > vh - margin + 0.5) continue
      const blocked: Array<[number, number]> = []
      for (let k = 0; k < all.length; k++) {
        const o = all[k], g = k === all.length - 1 ? 0 : gap
        if (Math.min(bottom, o.bottom) - Math.max(top, o.top) > -g + 1e-6) blocked.push([o.left - g - w, o.right + g])
      }
      // 区间为开区间：贴边（恰好 gap）可行，向外让 0.01 px 防浮点抖动。
      const x = nearestFree(box.left, margin, vw - margin - w, blocked.map(([a, b]) => [a + 0.01, b - 0.01]))
      if (x === null) continue
      // 取整像素：贴着障碍边的解四舍五入可能多挪进 0.x px，三种取整里挑第一个真正可行的。
      const raw = x - box.left
      const dx = [Math.round(raw), Math.floor(raw), Math.ceil(raw)].find(d => fits(d, dy))
      if (dx === undefined) continue
      const cost = Math.abs(dx) + 1.5 * Math.abs(dy)
      if (!best || cost < best.cost) best = {dx, dy, cost}
    }
  }
  return best ? {dx: best.dx, dy: best.dy, ok: true} : {dx: 0, dy: 0, ok: false}
}

// ---- 运行时：量真实盒子，写 --va-dx / --va-dy ----

/** 主按钮需要让开的 HUD（手机）。容器类（.walk-ui、.dock 整列）不算，只算按键和读数本身。 */
export const PRIMARY_ACTION_OBSTACLES = [
  '.walk-ui .joystick', '.walk-ui .btn-jump', '.walk-ui .btn-crouch', '.walk-ui .btn-view', '.walk-ui .btn-fpv', '.walk-ui .btn-hail',
  '.walk-ui .btn-wheelie', '.walk-ui .btn-gear-up', '.walk-ui .btn-gear-down', '.walk-ui .btn-tuck', '.walk-ui .vc-thumb', '.walk-ui .btn-getup',
  '.cb-controls .cb-btn-punch', '.cb-controls .cb-btn-revive', '.emote-toggle', '.hotbar', '.minimap', '.road-name', '.dock-buttons>*',
  '.sky-ui', '.hud-me', '.hud-stats', '.render-entry', '.cb-vitals', '.ride-hud', '.drinks-hold-hud',
].join(',')

const COARSE = '(pointer:coarse) and (not (any-pointer:fine))'

function visibleRect(el: Element): Rect | null {
  if ((el as HTMLElement).hidden || el.closest('[hidden]')) return null
  const st = getComputedStyle(el)
  if (st.display === 'none' || st.visibility === 'hidden' || Number(st.opacity) === 0) return null
  const r = el.getBoundingClientRect()
  return r.width > 0 && r.height > 0 ? {left: r.left, top: r.top, right: r.right, bottom: r.bottom} : null
}

let current = {dx: 0, dy: 0}

/** 立即重算一次（同步量盒子）。按钮隐藏或非触屏时清零。 */
export function placePrimaryActionNow(): void {
  const btn = document.querySelector<HTMLElement>('.vehicle-action')
  if (!btn) return
  const clear = () => {
    if (current.dx || current.dy) {
      btn.style.removeProperty('--va-dx')
      btn.style.removeProperty('--va-dy')
      current = {dx: 0, dy: 0}
    }
  }
  if (!matchMedia(COARSE).matches || document.body.dataset.layoutEditor === '1') return clear()
  const r = visibleRect(btn)
  if (!r) return clear()
  const box = {left: r.left - current.dx, right: r.right - current.dx, top: r.top - current.dy, bottom: r.bottom - current.dy}
  const obstacles: Rect[] = []
  const vw = innerWidth, vh = innerHeight
  for (const el of Array.from(document.querySelectorAll(PRIMARY_ACTION_OBSTACLES))) {
    if (el === btn || el.contains(btn)) continue
    const o = visibleRect(el)
    // 整屏级的大容器不当障碍
    if (o && (o.right - o.left) * (o.bottom - o.top) < vw * vh * 0.4) obstacles.push(o)
  }
  const next = placePrimaryAction({vw, vh, box, obstacles})
  if (next.dx === current.dx && next.dy === current.dy) return
  current = {dx: next.dx, dy: next.dy}
  if (next.dx) btn.style.setProperty('--va-dx', `${next.dx}px`)
  else btn.style.removeProperty('--va-dx')
  if (next.dy) btn.style.setProperty('--va-dy', `${next.dy}px`)
  else btn.style.removeProperty('--va-dy')
}

let mounted = false
/** 监听布局变化（键位偏好、自定义键位、旋转、按钮文案/显隐），同步重算。 */
export function mountPrimaryActionPlacement(): void {
  if (mounted || typeof document === 'undefined' || typeof MutationObserver === 'undefined') return
  mounted = true
  let observedBtn: Element | null = null
  const btnObserver = new MutationObserver(() => placePrimaryActionNow())
  const resize = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => placePrimaryActionNow()) : null
  const watchButton = () => {
    const btn = document.querySelector('.vehicle-action')
    if (!btn || btn === observedBtn) return
    observedBtn = btn
    btnObserver.disconnect()
    btnObserver.observe(btn, {attributes: true, attributeFilter: ['hidden', 'class'], childList: true, characterData: true, subtree: true})
    resize?.disconnect()
    resize?.observe(btn)
  }
  // body 上的键位钩子（data-thumb-*、--thumb-scale、--ctl-*）和各种状态都会挪动拇指键；直接子节点增减时补挂按钮。
  new MutationObserver(records => {
    if (records.some(r => r.type === 'childList')) watchButton()
    placePrimaryActionNow()
  }).observe(document.body, {attributes: true, childList: true})
  addEventListener('resize', placePrimaryActionNow)
  matchMedia(COARSE).addEventListener?.('change', placePrimaryActionNow)
  watchButton()
  placePrimaryActionNow()
}
