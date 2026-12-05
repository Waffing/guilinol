// IDOK-636 手机自定义键位编辑器：
// - 支持直接拖动左侧摇杆与右侧全部动作键、独立/全局调节尺寸与透明度；
// - 支持「左右水平平移（边距内缩偏移 Horizontal Edge Offset）」滑块，单滑块同步将左右两侧按键组向屏幕中央平移；
// - 持久化至 localStorage（glol.mobileLayout.v1），支持保存、取消回滚与一键恢复默认；
// - 暴露轻量回调与 glol:open-mobile-layout-editor 事件，零冲突对接设置面板与工具册页。
import './mobile-layout-editor.css'
import {DEFAULT_PREFS, prefs, setPrefs, THUMB_SCALE_MAX, THUMB_SCALE_MIN} from './prefs'

export {centreKeepOut, placePrimaryAction} from './primary-action-place'

export const MOBILE_LAYOUT_STORAGE_KEY = 'glol.mobileLayout.v1'

export const MOBILE_CONTROL_IDS = [
  'joystick',
  'jump',
  'punch',
  'crouch',
  'view',
  'fpv',
  'emote',
  'hail',
] as const

export type MobileControlId = (typeof MOBILE_CONTROL_IDS)[number]

export const MOBILE_CONTROL_LABELS: Record<MobileControlId, string> = {
  joystick: '摇杆',
  jump: '跳跃',
  punch: '出拳',
  crouch: '下蹲',
  view: '远近',
  fpv: '第一视角',
  emote: '表情',
  hail: '寻车',
}

export const MOBILE_CONTROL_SELECTORS: Record<MobileControlId, string> = {
  joystick: '.walk-ui .joystick',
  jump: '.walk-ui .btn-jump',
  punch: '.cb-controls .cb-btn-punch',
  crouch: '.walk-ui .btn-crouch',
  view: '.walk-ui .btn-view',
  fpv: '.walk-ui .btn-fpv',
  emote: '.emote-toggle',
  hail: '.walk-ui .btn-hail',
}

export const EDGE_OFFSET_MIN = 0
export const EDGE_OFFSET_MAX = 64
export const CTL_SCALE_MIN = 0.75
export const CTL_SCALE_MAX = 1.35
export const CTL_OPACITY_MIN = 0.4
export const CTL_OPACITY_MAX = 1
export const CTL_DX_MIN = -160
export const CTL_DX_MAX = 180
export const CTL_DY_MIN = -120
export const CTL_DY_MAX = 220

export interface ControlCustomOverride {
  dx: number
  dy: number
  scale?: number
  opacity?: number
}

export interface MobileLayoutConfig {
  version: 1
  edgeOffsetPx: number
  globalOpacity: number
  controls: Partial<Record<MobileControlId, ControlCustomOverride>>
}

export interface StorageLike {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem?(key: string): void
}

function clamp(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, v))
}

function round2(v: number): number {
  return Math.round(v * 100) / 100
}

export function defaultMobileLayoutConfig(): MobileLayoutConfig {
  return {
    version: 1,
    edgeOffsetPx: 0,
    globalOpacity: 1,
    controls: {},
  }
}

export function cloneMobileLayoutConfig(cfg: MobileLayoutConfig): MobileLayoutConfig {
  const controls: Partial<Record<MobileControlId, ControlCustomOverride>> = {}
  for (const id of MOBILE_CONTROL_IDS) {
    const item = cfg.controls[id]
    if (item) controls[id] = {...item}
  }
  return {
    version: 1,
    edgeOffsetPx: cfg.edgeOffsetPx,
    globalOpacity: cfg.globalOpacity,
    controls,
  }
}

export function sanitizeMobileLayoutConfig(raw: unknown): MobileLayoutConfig {
  const fallback = defaultMobileLayoutConfig()
  if (!raw || typeof raw !== 'object') return fallback
  const obj = raw as Partial<MobileLayoutConfig>
  const edgeOffsetPx = typeof obj.edgeOffsetPx === 'number' && Number.isFinite(obj.edgeOffsetPx)
    ? Math.round(clamp(obj.edgeOffsetPx, EDGE_OFFSET_MIN, EDGE_OFFSET_MAX))
    : 0
  const globalOpacity = typeof obj.globalOpacity === 'number' && Number.isFinite(obj.globalOpacity)
    ? round2(clamp(obj.globalOpacity, CTL_OPACITY_MIN, CTL_OPACITY_MAX))
    : 1
  const controls: Partial<Record<MobileControlId, ControlCustomOverride>> = {}
  if (obj.controls && typeof obj.controls === 'object') {
    for (const id of MOBILE_CONTROL_IDS) {
      const entry = (obj.controls as Record<string, unknown>)[id]
      if (!entry || typeof entry !== 'object') continue
      const c = entry as Partial<ControlCustomOverride>
      const dx = typeof c.dx === 'number' && Number.isFinite(c.dx)
        ? Math.round(clamp(c.dx, CTL_DX_MIN, CTL_DX_MAX))
        : 0
      const dy = typeof c.dy === 'number' && Number.isFinite(c.dy)
        ? Math.round(clamp(c.dy, CTL_DY_MIN, CTL_DY_MAX))
        : 0
      const out: ControlCustomOverride = {dx, dy}
      if (typeof c.scale === 'number' && Number.isFinite(c.scale)) {
        const s = round2(clamp(c.scale, CTL_SCALE_MIN, CTL_SCALE_MAX))
        if (Math.abs(s - 1) >= 0.005) out.scale = s
      }
      if (typeof c.opacity === 'number' && Number.isFinite(c.opacity)) {
        out.opacity = round2(clamp(c.opacity, CTL_OPACITY_MIN, CTL_OPACITY_MAX))
      }
      if (out.dx !== 0 || out.dy !== 0 || out.scale !== undefined || out.opacity !== undefined) {
        controls[id] = out
      }
    }
  }
  return {version: 1, edgeOffsetPx, globalOpacity, controls}
}

function resolveStorage(storage?: StorageLike | null): StorageLike | null {
  if (storage !== undefined) return storage
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null
  } catch {
    return null
  }
}

export function loadMobileLayoutConfig(storage?: StorageLike | null): MobileLayoutConfig {
  const store = resolveStorage(storage)
  if (!store) return defaultMobileLayoutConfig()
  try {
    const text = store.getItem(MOBILE_LAYOUT_STORAGE_KEY)
    if (!text) return defaultMobileLayoutConfig()
    return sanitizeMobileLayoutConfig(JSON.parse(text))
  } catch {
    return defaultMobileLayoutConfig()
  }
}

export function saveMobileLayoutConfig(config: MobileLayoutConfig, storage?: StorageLike | null): MobileLayoutConfig {
  const clean = sanitizeMobileLayoutConfig(config)
  const store = resolveStorage(storage)
  if (store) {
    try {
      store.setItem(MOBILE_LAYOUT_STORAGE_KEY, JSON.stringify(clean))
    } catch {
      // 隐私模式或配额满：本次会话仍立即生效
    }
  }
  return clean
}

export interface StyleTarget {
  style: {
    setProperty(name: string, value: string): void
    removeProperty(name: string): void
  }
}

export function applyMobileLayoutConfig(
  config: MobileLayoutConfig,
  target?: StyleTarget | null,
): void {
  const el = target ?? (typeof document !== 'undefined' ? document.body : null)
  if (!el) return
  const clean = sanitizeMobileLayoutConfig(config)
  el.style.setProperty('--thumb-edge-x', `${clean.edgeOffsetPx}px`)
  el.style.setProperty('--thumb-opacity', String(clean.globalOpacity))
  for (const id of MOBILE_CONTROL_IDS) {
    const item = clean.controls[id]
    if (item && item.dx !== 0) el.style.setProperty(`--ctl-${id}-dx`, `${item.dx}px`)
    else el.style.removeProperty(`--ctl-${id}-dx`)
    if (item && item.dy !== 0) el.style.setProperty(`--ctl-${id}-dy`, `${item.dy}px`)
    else el.style.removeProperty(`--ctl-${id}-dy`)
    if (item && item.scale !== undefined) el.style.setProperty(`--ctl-${id}-s`, String(item.scale))
    else el.style.removeProperty(`--ctl-${id}-s`)
    if (item && item.opacity !== undefined) el.style.setProperty(`--ctl-${id}-o`, String(item.opacity))
    else el.style.removeProperty(`--ctl-${id}-o`)
  }
}

/** 计算拖拽后单键相对默认槽位的位移增量（自动处理左右边锚点与左手镜像）。 */
export function computeDraggedDelta(params: {
  controlId: MobileControlId
  startDx: number
  startDy: number
  pointerDeltaX: number
  pointerDeltaY: number
  leftHand: boolean
  snapPx?: number
}): {dx: number; dy: number} {
  const isLeftAnchored = params.controlId === 'joystick' ? !params.leftHand : params.leftHand
  const signedDx = isLeftAnchored ? params.pointerDeltaX : -params.pointerDeltaX
  const signedDy = -params.pointerDeltaY
  const snap = params.snapPx ?? 2
  const roundSnap = (n: number) => (snap > 1 ? Math.round(n / snap) * snap : Math.round(n))
  return {
    dx: clamp(roundSnap(params.startDx + signedDx), CTL_DX_MIN, CTL_DX_MAX),
    dy: clamp(roundSnap(params.startDy + signedDy), CTL_DY_MIN, CTL_DY_MAX),
  }
}

let savedConfig: MobileLayoutConfig = loadMobileLayoutConfig()
let editorOpen = false
let draftConfig: MobileLayoutConfig = cloneMobileLayoutConfig(savedConfig)
let draftGlobalScale = 1
let savedGlobalScale = 1
let selectedId: MobileControlId | null = null

let overlay: HTMLDivElement | null = null
let leftGuide: HTMLDivElement | null = null
let rightGuide: HTMLDivElement | null = null
let targetChip: HTMLButtonElement | null = null
let edgeInput: HTMLInputElement | null = null
let edgeOut: HTMLOutputElement | null = null
let sizeLabel: HTMLElement | null = null
let sizeInput: HTMLInputElement | null = null
let sizeOut: HTMLOutputElement | null = null
let alphaLabel: HTMLElement | null = null
let alphaInput: HTMLInputElement | null = null
let alphaOut: HTMLOutputElement | null = null

const badges = new Map<MobileControlId, HTMLSpanElement>()
let dragCleanup: (() => void)[] = []
let walkPanelWasHidden = false

export function getMobileLayoutConfig(): MobileLayoutConfig {
  return cloneMobileLayoutConfig(savedConfig)
}

export function setMobileLayoutConfig(next: MobileLayoutConfig): MobileLayoutConfig {
  savedConfig = saveMobileLayoutConfig(next)
  applyMobileLayoutConfig(savedConfig)
  return cloneMobileLayoutConfig(savedConfig)
}

export function resetMobileLayoutConfig(): MobileLayoutConfig {
  savedConfig = saveMobileLayoutConfig(defaultMobileLayoutConfig())
  applyMobileLayoutConfig(savedConfig)
  if (Math.abs(prefs().thumb.scale - DEFAULT_PREFS.thumb.scale) >= 0.005) {
    setPrefs(value => ({...value, thumb: {...value.thumb, scale: DEFAULT_PREFS.thumb.scale}}))
  }
  return cloneMobileLayoutConfig(savedConfig)
}

export function isMobileLayoutEditorOpen(): boolean {
  return editorOpen
}

function getControlElement(id: MobileControlId): HTMLElement | null {
  if (typeof document === 'undefined') return null
  return document.querySelector<HTMLElement>(MOBILE_CONTROL_SELECTORS[id])
}

function ensureOverride(id: MobileControlId): ControlCustomOverride {
  const existing = draftConfig.controls[id]
  if (existing) return existing
  const created: ControlCustomOverride = {dx: 0, dy: 0}
  draftConfig.controls[id] = created
  return created
}

type Box = {left: number; top: number; right: number; bottom: number}

function placeBadge(r: DOMRect, w: number, h: number, taken: Box[], preferBelow: boolean): Box {
  const cx = r.left + (r.width - w) / 2
  const cy = r.top + (r.height - h) / 2
  const above = [cx, r.top - h - 2]
  const below = [cx, r.bottom + 2]
  const spots = preferBelow ? [below, above] : [above, below]
  spots.push([r.left - w - 4, cy], [r.right + 4, cy])
  const boxes = spots.map(([x, y]): Box => {
    const left = clamp(x, 2, Math.max(2, innerWidth - w - 2))
    const top = clamp(y, 2, Math.max(2, innerHeight - h - 2))
    return {left, top, right: left + w, bottom: top + h}
  })
  const covered = (b: Box) => taken.reduce((sum, t) => sum +
    Math.max(0, Math.min(b.right, t.right) - Math.max(b.left, t.left)) *
    Math.max(0, Math.min(b.bottom, t.bottom) - Math.max(b.top, t.top)), 0)
  return boxes.reduce((best, b) => covered(b) < covered(best) ? b : best)
}

function paintGuidesAndBadges(): void {
  const edgePx = draftConfig.edgeOffsetPx
  if (leftGuide) {
    leftGuide.style.setProperty('--ml-edge-px', `${edgePx}px`)
    leftGuide.dataset.zero = edgePx <= 0 ? '1' : '0'
  }
  if (rightGuide) {
    rightGuide.style.setProperty('--ml-edge-px', `${edgePx}px`)
    rightGuide.dataset.zero = edgePx <= 0 ? '1' : '0'
  }
  // Name tags take the first free side (below for jump/crouch, otherwise above) so none covers a control or another tag.
  const controls = MOBILE_CONTROL_IDS.map(id => ({id, el: getControlElement(id)}))
    .filter((c): c is {id: typeof c.id; el: HTMLElement} => Boolean(c.el))
    .map(c => ({...c, r: c.el.getBoundingClientRect()}))
  const taken: Box[] = controls.filter(c => c.r.width > 1 && c.r.height > 1).map(c => c.r)
  for (const {id, el, r} of controls) {
    const badge = badges.get(id)
    if (!badge) continue
    el.dataset.mlSelected = selectedId === id ? '1' : '0'
    badge.hidden = !(r.width > 1 && r.height > 1)
    if (badge.hidden) continue
    const box = placeBadge(r, badge.offsetWidth, badge.offsetHeight, taken, id === 'jump' || id === 'crouch')
    taken.push(box)
    badge.style.left = `${Math.round(box.left)}px`
    badge.style.top = `${Math.round(box.top)}px`
    badge.dataset.selected = selectedId === id ? '1' : '0'
  }
}

function syncToolbar(): void {
  if (!overlay) return
  if (targetChip) {
    targetChip.textContent = selectedId ? `当前：${MOBILE_CONTROL_LABELS[selectedId]} ×` : '对象：全部按键'
    targetChip.dataset.selected = selectedId ? '1' : '0'
  }
  if (edgeInput && edgeOut) {
    edgeInput.value = String(draftConfig.edgeOffsetPx)
    edgeOut.textContent = `${draftConfig.edgeOffsetPx}px`
  }
  if (sizeInput && sizeOut && sizeLabel) {
    if (selectedId) {
      const cur = draftConfig.controls[selectedId]?.scale ?? 1
      sizeLabel.textContent = `${MOBILE_CONTROL_LABELS[selectedId]}尺寸`
      sizeInput.min = String(CTL_SCALE_MIN)
      sizeInput.max = String(CTL_SCALE_MAX)
      sizeInput.value = String(cur)
      sizeOut.textContent = `${Math.round(cur * 100)}%`
    } else {
      sizeLabel.textContent = '全局尺寸'
      sizeInput.min = String(THUMB_SCALE_MIN)
      sizeInput.max = String(THUMB_SCALE_MAX)
      sizeInput.value = String(draftGlobalScale)
      sizeOut.textContent = `${Math.round(draftGlobalScale * 100)}%`
    }
  }
  if (alphaInput && alphaOut && alphaLabel) {
    if (selectedId) {
      const cur = draftConfig.controls[selectedId]?.opacity ?? draftConfig.globalOpacity
      alphaLabel.textContent = `${MOBILE_CONTROL_LABELS[selectedId]}透明`
      alphaInput.value = String(cur)
      alphaOut.textContent = `${Math.round(cur * 100)}%`
    } else {
      alphaLabel.textContent = '全局透明'
      alphaInput.value = String(draftConfig.globalOpacity)
      alphaOut.textContent = `${Math.round(draftConfig.globalOpacity * 100)}%`
    }
  }
  requestAnimationFrame(paintGuidesAndBadges)
}

function applyDraftLive(): void {
  applyMobileLayoutConfig(draftConfig)
  document.body.style.setProperty('--thumb-scale', String(draftGlobalScale))
  syncToolbar()
}

function clampControlIntoViewport(id: MobileControlId): void {
  const el = getControlElement(id)
  if (!el || typeof innerWidth !== 'number' || typeof innerHeight !== 'number') return
  const barRect = overlay?.querySelector('.ml-editor-bar')?.getBoundingClientRect()
  const minTop = Math.max(12, Math.ceil((barRect?.bottom ?? 96) + 12))
  const r = el.getBoundingClientRect()
  if (r.width <= 1 || r.height <= 1) return
  const leftHand = document.body.dataset.thumbHand === 'left'
  const isLeftAnchored = id === 'joystick' ? !leftHand : leftHand
  const ov = ensureOverride(id)
  let adjustScreenX = 0
  let adjustScreenY = 0
  if (r.left < 6) adjustScreenX = 6 - r.left
  else if (r.right > innerWidth - 6) adjustScreenX = (innerWidth - 6) - r.right
  if (r.top < minTop) adjustScreenY = minTop - r.top
  else if (r.bottom > innerHeight - 6) adjustScreenY = (innerHeight - 6) - r.bottom
  if (adjustScreenX !== 0 || adjustScreenY !== 0) {
    ov.dx = Math.round(clamp(ov.dx + (isLeftAnchored ? adjustScreenX : -adjustScreenX), CTL_DX_MIN, CTL_DX_MAX))
    ov.dy = Math.round(clamp(ov.dy - adjustScreenY, CTL_DY_MIN, CTL_DY_MAX))
    applyMobileLayoutConfig(draftConfig)
  }
}

function detachControlDrags(): void {
  for (const off of dragCleanup) off()
  dragCleanup = []
  for (const id of MOBILE_CONTROL_IDS) {
    const el = getControlElement(id)
    if (!el) continue
    delete el.dataset.mlCtl
    delete el.dataset.mlSelected
  }
}

function attachControlDrags(): void {
  detachControlDrags()
  for (const id of MOBILE_CONTROL_IDS) {
    const el = getControlElement(id)
    if (!el) continue
    el.dataset.mlCtl = id
    el.dataset.mlSelected = selectedId === id ? '1' : '0'
    let dragPointer = -1
    let startX = 0
    let startY = 0
    let startDx = 0
    let startDy = 0

    const onDown = (event: PointerEvent) => {
      if (!editorOpen) return
      event.preventDefault()
      event.stopPropagation()
      event.stopImmediatePropagation()
      selectedId = id
      dragPointer = event.pointerId
      startX = event.clientX
      startY = event.clientY
      const cur = draftConfig.controls[id]
      startDx = cur?.dx ?? 0
      startDy = cur?.dy ?? 0
      try { el.setPointerCapture(event.pointerId) } catch {}
      syncToolbar()
    }
    const onMove = (event: PointerEvent) => {
      if (!editorOpen || event.pointerId !== dragPointer) return
      event.preventDefault()
      event.stopPropagation()
      event.stopImmediatePropagation()
      const leftHand = document.body.dataset.thumbHand === 'left'
      const next = computeDraggedDelta({
        controlId: id,
        startDx,
        startDy,
        pointerDeltaX: event.clientX - startX,
        pointerDeltaY: event.clientY - startY,
        leftHand,
        snapPx: 2,
      })
      const ov = ensureOverride(id)
      ov.dx = next.dx
      ov.dy = next.dy
      applyMobileLayoutConfig(draftConfig)
      clampControlIntoViewport(id)
      paintGuidesAndBadges()
    }
    const onEnd = (event: PointerEvent) => {
      if (event.pointerId !== dragPointer) return
      event.preventDefault()
      event.stopPropagation()
      event.stopImmediatePropagation()
      dragPointer = -1
      paintGuidesAndBadges()
    }
    const blockClick = (event: MouseEvent) => {
      if (!editorOpen) return
      event.preventDefault()
      event.stopPropagation()
      event.stopImmediatePropagation()
    }
    el.addEventListener('pointerdown', onDown, true)
    el.addEventListener('pointermove', onMove, true)
    el.addEventListener('pointerup', onEnd, true)
    el.addEventListener('pointercancel', onEnd, true)
    el.addEventListener('lostpointercapture', onEnd, true)
    el.addEventListener('click', blockClick, true)
    dragCleanup.push(() => {
      el.removeEventListener('pointerdown', onDown, true)
      el.removeEventListener('pointermove', onMove, true)
      el.removeEventListener('pointerup', onEnd, true)
      el.removeEventListener('pointercancel', onEnd, true)
      el.removeEventListener('lostpointercapture', onEnd, true)
      el.removeEventListener('click', blockClick, true)
    })
  }
}

function buildOverlay(): HTMLDivElement {
  if (overlay) return overlay
  const root = document.createElement('div')
  root.className = 'ml-editor'
  root.hidden = true
  root.setAttribute('role', 'dialog')
  root.setAttribute('aria-modal', 'true')
  root.setAttribute('aria-label', '自定义手机键位布局')
  root.innerHTML = `
    <div class="ml-editor-grid" aria-hidden="true"></div>
    <div class="ml-edge-guide ml-edge-guide--left" data-zero="1" aria-hidden="true"></div>
    <div class="ml-edge-guide ml-edge-guide--right" data-zero="1" aria-hidden="true"></div>
    <div class="ml-editor-bar">
      <div class="ml-bar-top">
        <span class="ml-bar-title">键位自定义</span>
        <button type="button" class="ml-target-chip" data-selected="0">对象：全部按键</button>
        <span class="ml-bar-hint">直接拖动下方摇杆或按钮调整位置</span>
        <div class="ml-bar-actions">
          <button type="button" class="ml-btn" data-ml-reset>恢复默认</button>
          <button type="button" class="ml-btn" data-ml-cancel>取消</button>
          <button type="button" class="ml-btn ml-btn--save" data-ml-save>保存</button>
        </div>
      </div>
      <div class="ml-sliders">
        <label class="ml-slider">
          <span class="ml-slider-head"><b>⇄ 左右水平平移</b><output data-ml-edge-out>0px</output></span>
          <input type="range" data-ml-edge min="${EDGE_OFFSET_MIN}" max="${EDGE_OFFSET_MAX}" step="2" value="0" aria-label="左右水平平移边距内缩">
        </label>
        <label class="ml-slider">
          <span class="ml-slider-head"><b data-ml-size-label>全局尺寸</b><output data-ml-size-out>100%</output></span>
          <input type="range" data-ml-size min="${THUMB_SCALE_MIN}" max="${THUMB_SCALE_MAX}" step="0.05" value="1" aria-label="按键尺寸">
        </label>
        <label class="ml-slider">
          <span class="ml-slider-head"><b data-ml-alpha-label>全局透明</b><output data-ml-alpha-out>100%</output></span>
          <input type="range" data-ml-alpha min="${CTL_OPACITY_MIN}" max="${CTL_OPACITY_MAX}" step="0.05" value="1" aria-label="按键透明度">
        </label>
      </div>
    </div>`

  for (const id of MOBILE_CONTROL_IDS) {
    const badge = document.createElement('span')
    badge.className = 'ml-ctl-badge'
    badge.textContent = MOBILE_CONTROL_LABELS[id]
    badge.hidden = true
    root.append(badge)
    badges.set(id, badge)
  }

  document.body.append(root)
  overlay = root
  leftGuide = root.querySelector('.ml-edge-guide--left')
  rightGuide = root.querySelector('.ml-edge-guide--right')
  targetChip = root.querySelector('.ml-target-chip')
  edgeInput = root.querySelector('[data-ml-edge]')
  edgeOut = root.querySelector('[data-ml-edge-out]')
  sizeLabel = root.querySelector('[data-ml-size-label]')
  sizeInput = root.querySelector('[data-ml-size]')
  sizeOut = root.querySelector('[data-ml-size-out]')
  alphaLabel = root.querySelector('[data-ml-alpha-label]')
  alphaInput = root.querySelector('[data-ml-alpha]')
  alphaOut = root.querySelector('[data-ml-alpha-out]')

  // 点网格空白处取消单键选中，回到全局调节
  root.querySelector('.ml-editor-grid')!.addEventListener('pointerdown', event => {
    event.preventDefault()
    event.stopPropagation()
    if (selectedId !== null) {
      selectedId = null
      syncToolbar()
    }
  })

  targetChip!.addEventListener('click', () => {
    selectedId = null
    syncToolbar()
  })

  edgeInput!.addEventListener('input', () => {
    draftConfig.edgeOffsetPx = Math.round(clamp(Number(edgeInput!.value), EDGE_OFFSET_MIN, EDGE_OFFSET_MAX))
    applyDraftLive()
  })

  sizeInput!.addEventListener('input', () => {
    const val = round2(Number(sizeInput!.value))
    if (selectedId) {
      const ov = ensureOverride(selectedId)
      ov.scale = clamp(val, CTL_SCALE_MIN, CTL_SCALE_MAX)
    } else {
      draftGlobalScale = clamp(val, THUMB_SCALE_MIN, THUMB_SCALE_MAX)
    }
    applyDraftLive()
  })

  alphaInput!.addEventListener('input', () => {
    const val = round2(clamp(Number(alphaInput!.value), CTL_OPACITY_MIN, CTL_OPACITY_MAX))
    if (selectedId) {
      const ov = ensureOverride(selectedId)
      ov.opacity = val
    } else {
      draftConfig.globalOpacity = val
    }
    applyDraftLive()
  })

  root.querySelector('[data-ml-reset]')!.addEventListener('click', () => {
    if (selectedId && draftConfig.controls[selectedId]) {
      delete draftConfig.controls[selectedId]
      applyDraftLive()
      return
    }
    draftConfig = defaultMobileLayoutConfig()
    draftGlobalScale = DEFAULT_PREFS.thumb.scale
    selectedId = null
    applyDraftLive()
  })

  root.querySelector('[data-ml-cancel]')!.addEventListener('click', () => closeMobileLayoutEditor(false))
  root.querySelector('[data-ml-save]')!.addEventListener('click', () => closeMobileLayoutEditor(true))

  window.addEventListener('keydown', event => {
    if (editorOpen && event.code === 'Escape') {
      event.preventDefault()
      closeMobileLayoutEditor(false)
    }
  })
  window.addEventListener('resize', () => {
    if (editorOpen) paintGuidesAndBadges()
  })

  return root
}

export function openMobileLayoutEditor(): void {
  if (typeof document === 'undefined') return
  buildOverlay()
  if (editorOpen) return
  editorOpen = true
  savedConfig = loadMobileLayoutConfig()
  draftConfig = cloneMobileLayoutConfig(savedConfig)
  savedGlobalScale = prefs().thumb.scale
  draftGlobalScale = savedGlobalScale
  selectedId = null

  const walkPanel = document.querySelector<HTMLElement>('.walk-ui')
  walkPanelWasHidden = !!walkPanel?.hidden
  if (walkPanel) walkPanel.hidden = false

  document.body.dataset.layoutEditor = '1'
  overlay!.hidden = false
  attachControlDrags()
  applyDraftLive()
}

export function closeMobileLayoutEditor(save = false): void {
  if (!editorOpen) return
  editorOpen = false
  if (save) {
    savedConfig = saveMobileLayoutConfig(draftConfig)
    applyMobileLayoutConfig(savedConfig)
    if (Math.abs(draftGlobalScale - prefs().thumb.scale) >= 0.005) {
      setPrefs(value => ({...value, thumb: {...value.thumb, scale: draftGlobalScale}}))
    }
    window.dispatchEvent(new CustomEvent('walk:toast', {detail: {text: '自定义键位已保存', ms: 2000}}))
  } else {
    applyMobileLayoutConfig(savedConfig)
    document.body.style.setProperty('--thumb-scale', String(savedGlobalScale))
  }
  detachControlDrags()
  delete document.body.dataset.layoutEditor
  if (overlay) overlay.hidden = true
  const walkPanel = document.querySelector<HTMLElement>('.walk-ui')
  if (walkPanel && walkPanelWasHidden) walkPanel.hidden = true
  selectedId = null
}

function attachDockEntry(): void {
  const menu = document.querySelector<HTMLElement>('#dock-menu')
  if (!menu || menu.querySelector('.dock-layout')) return
  const btn = document.createElement('button')
  btn.type = 'button'
  btn.className = 'dock-layout'
  btn.textContent = '调键位'
  btn.setAttribute('aria-label', '自定义手机键位布局')
  btn.title = '自定义手机键位布局'
  btn.addEventListener('click', () => openMobileLayoutEditor())
  menu.append(btn)
}

function attachSettingsEntry(): void {
  const block = document.querySelector<HTMLElement>('.set-block--thumb')
  if (!block) return
  const resetBtn = block.querySelector<HTMLButtonElement>('[data-thumb-reset]')
  if (resetBtn && resetBtn.dataset.mlResetBound !== '1') {
    resetBtn.dataset.mlResetBound = '1'
    resetBtn.addEventListener('click', () => {
      resetMobileLayoutConfig()
    })
  }
  if (block.querySelector('[data-thumb-editor]')) return
  const row = document.createElement('div')
  row.className = 'set-row'
  row.innerHTML = '<span class="set-what"><b>自定义键位与水平平移</b><small>拖动调整按键位置、大小、透明度与左右安全区边距</small></span><button type="button" class="set-open" data-thumb-editor>自定义</button>'
  const btn = row.querySelector<HTMLButtonElement>('[data-thumb-editor]')!
  btn.addEventListener('click', () => {
    const closeBtn = document.querySelector<HTMLButtonElement>('.settings .about-close')
    closeBtn?.click()
    openMobileLayoutEditor()
  })
  const note = block.querySelector('.set-note')
  if (note) block.insertBefore(row, note)
  else block.append(row)
}

let mounted = false
export function mountMobileLayoutEditor(): void {
  if (typeof document === 'undefined') return
  savedConfig = loadMobileLayoutConfig()
  applyMobileLayoutConfig(savedConfig)
  if (mounted) return
  mounted = true

  window.addEventListener('glol:open-mobile-layout-editor', () => openMobileLayoutEditor())
  ;(window as unknown as {__mobileLayoutEditor?: unknown}).__mobileLayoutEditor = {
    open: openMobileLayoutEditor,
    close: closeMobileLayoutEditor,
    isOpen: isMobileLayoutEditorOpen,
    getConfig: getMobileLayoutConfig,
    setConfig: setMobileLayoutConfig,
    reset: resetMobileLayoutConfig,
  }

  attachDockEntry()
  attachSettingsEntry()
  if (typeof MutationObserver !== 'undefined') {
    const observer = new MutationObserver(() => {
      attachDockEntry()
      attachSettingsEntry()
    })
    observer.observe(document.body, {childList: true, subtree: false})
  }
}
