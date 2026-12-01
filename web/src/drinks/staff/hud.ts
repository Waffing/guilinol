import type { CraftBenchSnapshot, CraftStage } from './craft.ts'
import type { ShiftSummaryData } from './economy.ts'
import { iceShortLabel, sugarShortLabel, type CraftDrinkRecipe, type CraftIconId, type PrepSlotSpec } from './recipes.ts'
import type { StepVerdict } from './scoring.ts'
import type { DrinksStaffSnapshot, LastServedBanner } from './shift.ts'
import type { StaffTicket } from './tickets.ts'

export interface DrinksStaffHudOptions {
  readonly container: HTMLElement
  readonly getSnapshot: () => DrinksStaffSnapshot
  readonly getBeatPhase: () => number
  readonly onSelectTicket: (ticketId: string) => void
  readonly onOpenCraft: () => void
  readonly onCloseCraft: () => void
  readonly onTapPrepSlot: (slotIndex: number) => void
  readonly onPrimaryDown: () => void
  readonly onPrimaryUp: () => void
  readonly onDumpHoldChange: (holding: boolean) => void
  readonly onOpenSettlement: () => void
  readonly onConfirmClockOut: () => void
  readonly onResumeShift: () => void
  readonly onToggleBgmMute: () => void
  readonly isBgmMuted: () => boolean
  /** 值班但尚在前厅时一键直达工位（未提供则不显示「进工位」键）。 */
  readonly onEnterWorkstation?: () => void
}

export interface DrinksStaffHudController {
  readonly root: HTMLElement
  sync(snap: DrinksStaffSnapshot): void
  setVisible(visible: boolean): void
  dispose(): void
}

/* ------------------------------------------------------------------------------------------------
 * DOM 小工具：全部只用 createElement / className / setAttribute / append / remove / textContent，
 * style 一律走 `style?.setProperty`，保证无头 Node 测试的轻量 Mock DOM 不抛异常。
 * 每个写操作都先比对缓存，controller 每帧 sync 也只改真正变了的那一个属性。
 * ---------------------------------------------------------------------------------------------- */

type Attrs = Readonly<Record<string, string>>

function h<K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', attrs?: Attrs, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag)
  if (cls) node.className = cls
  if (attrs) for (const key of Object.keys(attrs)) node.setAttribute(key, attrs[key] as string)
  if (text !== undefined) node.textContent = text
  return node
}

function clearChildren(node: HTMLElement): void {
  if (typeof node.replaceChildren === 'function') {
    node.replaceChildren()
    return
  }
  for (const child of Array.from(node.children ?? [])) (child as HTMLElement).remove()
}

const textCache = new WeakMap<object, string>()
function setText(node: HTMLElement, value: string): void {
  if (textCache.get(node) === value) return
  textCache.set(node, value)
  node.textContent = value
}

const styleCache = new WeakMap<object, Map<string, string>>()
function setStyle(node: HTMLElement, prop: string, value: string): void {
  let cache = styleCache.get(node)
  if (!cache) {
    cache = new Map()
    styleCache.set(node, cache)
  }
  if (cache.get(prop) === value) return
  cache.set(prop, value)
  node.style?.setProperty(prop, value)
}

function setHidden(node: HTMLElement, hidden: boolean): void {
  if (node.hidden !== hidden) node.hidden = hidden
}

function setAttr(node: HTMLElement, name: string, value: string | null): void {
  const cur = node.getAttribute(name)
  if (value === null) {
    if (cur !== null) node.removeAttribute(name)
  } else if (cur !== value) {
    node.setAttribute(name, value)
  }
}

function setClass(node: HTMLElement, cls: string, on: boolean): void {
  if (node.classList.contains(cls) !== on) node.classList.toggle(cls, on)
}

/** 重放一次性入场动效（印压、弹跳）：摘类 → 读一次布局 → 再挂类。 */
function replay(node: HTMLElement, cls: string): void {
  node.classList.remove(cls)
  void node.offsetWidth
  node.classList.add(cls)
}

function ico(id: CraftIconId, extra = ''): HTMLSpanElement {
  return h('span', `dsh-ico dsh-ico--${id}${extra ? ` ${extra}` : ''}`, { 'aria-hidden': 'true' })
}

function kbd(label: string): HTMLElement {
  return h('kbd', 'dsh-kbd', { 'aria-hidden': 'true' }, label)
}

function clamp01(v: number): number {
  if (!Number.isFinite(v)) return 0
  return v <= 0 ? 0 : v >= 1 ? 1 : v
}

function fmtYuan(v: number): string {
  const r = Math.round((Number.isFinite(v) ? v : 0) * 10) / 10
  return Number.isInteger(r) ? String(r) : r.toFixed(1)
}

function pct(v: number): string {
  return `${Math.round(clamp01(v) * 100)}%`
}

function zoneText(min: number, max: number): string {
  return `${Math.round(clamp01(min) * 100)}–${Math.round(clamp01(max) * 100)}%`
}

function starText(n: number): string {
  const k = Math.max(0, Math.min(3, Math.round(n)))
  return '★'.repeat(k) + '☆'.repeat(3 - k)
}

const VERDICT_CHAR: Readonly<Record<StepVerdict, string>> = { perfect: '准', good: '好', miss: '偏' }

const STAGE_INDEX: Readonly<Record<CraftStage, number>> = { prep: 0, pour: 1, finish: 2, seal: 3, serve: 4 }

type PaneId = 'prep' | 'pour' | 'shake' | 'track' | 'serve'

function paneFor(b: CraftBenchSnapshot): PaneId {
  if (b.stage === 'prep') return 'prep'
  if (b.stage === 'pour') return 'pour'
  if (b.stage === 'finish') return b.recipe.finish.kind === 'shake' ? 'shake' : 'track'
  if (b.stage === 'seal') return 'track'
  return 'serve'
}

function stepLabels(r: CraftDrinkRecipe): readonly string[] {
  const finishLabel =
    r.finish.kind === 'skip' ? '留纹' : r.finish.kind === 'shake' ? '摇匀' : '加顶'
  return ['备料', r.pour.mode === 'soft_serve' ? '打旋' : '注液', finishLabel, '封口']
}

function taskLabel(b: CraftBenchSnapshot): string {
  const r = b.recipe
  if (b.stage === 'prep') return '备料'
  if (b.stage === 'pour') return r.pour.label
  if (b.stage === 'finish') return r.finish.label
  if (b.stage === 'seal') return r.seal.label
  return '出杯'
}

function primaryLabel(b: CraftBenchSnapshot): string {
  const r = b.recipe
  if (b.stage === 'prep') return r.pour.mode === 'soft_serve' ? '打冰淇淋' : r.pour.label.includes('茶') ? '注茶底' : '注液'
  if (b.stage === 'pour') return r.pour.mode === 'soft_serve' ? '按住打旋' : '按住注液'
  if (b.stage === 'finish') return r.finish.kind === 'skip' ? '留纹' : r.finish.actionLabel
  if (b.stage === 'seal') return b.sealRunning ? r.seal.actionLabel : '启动封口'
  return '叫号出杯'
}

function specText(r: CraftDrinkRecipe): string {
  return `${r.cupLabel} ${iceShortLabel(r.customization.ice)} ${sugarShortLabel(r.customization.sugar)}`
}

function particleKind(slot: PrepSlotSpec): string | null {
  if (slot.kind === 'ice') return 'ice'
  if (slot.kind === 'muddle') return 'pulp'
  if (slot.kind === 'topping') return slot.icon === 'fruit' ? 'fruit' : 'pearl'
  return null
}

let mountSeq = 0

/**
 * 蜜雪打工 HUD「山水印」：值班匾 · 宣纸挂票 · 四步实感制作台 · 出杯印签 · 收工结算卡。
 * 只在 `opts.container` 上挂唯一一个 `div.drinks-staff-hud`，其余区域全是它的子节点。
 */
export function mountDrinksStaffHud(opts: DrinksStaffHudOptions): DrinksStaffHudController {
  const uid = ++mountSeq
  const root = h('div', 'drinks-staff-hud')
  root.hidden = true

  /* ---------- A. 值班匾 ---------- */
  const bar = h('div', 'drinks-staff-bar', { role: 'group', 'aria-label': '值班' })
  const duty = h('span', 'dsb-duty')
  duty.append(h('i', 'dsb-dot', { 'aria-hidden': 'true' }), h('span', 'dsb-duty-label', undefined, '值班'))
  const money = h('span', 'dsb-money dsh-num', { 'aria-label': '本班收入' }, '¥0')
  const cups = h('span', 'dsb-cups dsh-num', undefined, '0杯')
  const streak = h('span', 'dsb-streak dsh-num', { 'aria-label': '连击' })
  streak.hidden = true
  const rush = h('span', 'dsb-rush', undefined, '高峰')
  rush.hidden = true
  const keys = h('span', 'dsb-keys')
  const muteBtn = h('button', 'dsb-key', { type: 'button', 'data-staff-action': 'bgm-mute', 'aria-pressed': 'false' }, '静音')
  const enterBtn = h('button', 'dsb-key dsb-key--line', { type: 'button', 'data-staff-action': 'enter-station' }, '进工位')
  enterBtn.hidden = true
  const openBtn = h('button', 'dsb-key dsb-key--paper', { type: 'button', 'data-staff-action': 'open-craft' }, '做茶')
  const outBtn = h('button', 'dsb-key', { type: 'button', 'data-staff-action': 'clock-out' }, '收工')
  keys.append(muteBtn, enterBtn, openBtn, outBtn)
  bar.append(duty, money, cups, streak, rush, keys)

  /* ---------- B. 宣纸挂票条 ---------- */
  const rail = h('ol', 'drinks-ticket-rail', { 'aria-label': '挂票' })
  rail.hidden = true
  interface TicketRefs {
    readonly item: HTMLLIElement
    readonly btn: HTMLButtonElement
    readonly fill: HTMLElement
  }
  const ticketRefs = new Map<string, TicketRefs>()
  let railKey = ''

  function buildTicket(t: StaffTicket): TicketRefs {
    const r = t.recipe
    const item = h('li', 'dtk-item')
    const btn = h('button', 'dtk', { type: 'button', 'data-ticket-id': t.id })
    const patience = h('span', 'dtk-patience', { 'aria-hidden': 'true' })
    const fill = h('i', 'dtk-patience-fill')
    patience.append(fill)
    const row1 = h('span', 'dtk-row1')
    row1.append(h('b', 'dtk-no dsh-num', undefined, `#${t.ticketNo}`), h('span', 'dtk-spec dsh-num', undefined, specText(r)))
    const name = h('span', 'dtk-name', undefined, r.item.name)
    const icons = h('span', 'dtk-icons', { 'aria-hidden': 'true' })
    for (const slot of r.prepSlots) {
      if (slot.targetCount <= 0) continue
      const ing = h('span', 'dtk-ing')
      ing.append(ico(slot.icon, 'dsh-ico--sm'))
      ing.append(h('i', 'dtk-x dsh-num', undefined, `×${slot.targetCount}`))
      icons.append(ing)
    }
    if (r.finish.kind === 'hold') {
      const ing = h('span', 'dtk-ing dtk-ing--finish')
      ing.append(ico(r.finish.icon, 'dsh-ico--sm'))
      icons.append(ing)
    }
    btn.append(patience, row1, name, icons)
    btn.setAttribute('aria-label', `#${t.ticketNo} ${r.item.name} ${specText(r)}`)
    item.append(btn)
    return { item, btn, fill }
  }

  /* ---------- D. 出杯印签 ---------- */
  const toast = h('div', 'drinks-staff-toast', { 'aria-hidden': 'true' })
  toast.hidden = true
  let toastSeq = -1

  /* ---------- C. 制作台 ---------- */
  const bench = h('section', 'drinks-craft-bench', { 'aria-label': '制作台' })
  bench.hidden = true
  const steps = h('ol', 'dcb-steps')
  const stepEls: { li: HTMLLIElement; label: HTMLElement }[] = []
  for (let i = 0; i < 4; i++) {
    const li = h('li', 'dcb-step', { 'data-step': String(i), 'data-state': 'todo' })
    const mark = h('i', 'dcb-step-mark dsh-num', { 'aria-hidden': 'true' }, String(i + 1))
    const label = h('span', 'dcb-step-label')
    li.append(mark, label)
    steps.append(li)
    stepEls.push({ li, label })
  }

  const body = h('div', 'dcb-body')

  // 杯体剖面
  const cupWrap = h('div', 'dcb-cupwrap', { 'aria-hidden': 'true' })
  const cup = h('div', 'dcb-cup')
  const glass = h('div', 'dcb-glass')
  const glassIn = h('div', 'dcb-glass-in')
  const liq = h('div', 'dcb-liq')
  const liqTop = h('div', 'dcb-liq-top')
  liq.append(liqTop)
  const syrup = h('div', 'dcb-syrup')
  const wall = h('div', 'dcb-wall')
  const bed = h('div', 'dcb-bed')
  const zoneLines = h('div', 'dcb-zone-lines')
  glassIn.append(liq, syrup, wall, bed, zoneLines)
  glass.append(glassIn)
  const rim = h('div', 'dcb-rim')
  const lid = h('div', 'dcb-lid')
  const straw = h('div', 'dcb-straw')
  const stamp = h('span', 'dcb-stamp dsh-num')
  stamp.hidden = true
  cup.append(straw, glass, rim, lid, stamp)
  const gauge = h('div', 'dcb-gauge')
  const gaugeZone = h('div', 'dcb-gauge-zone')
  gaugeZone.append(h('span', 'dcb-gauge-label', undefined, '准区'))
  const gaugeNeedle = h('div', 'dcb-gauge-needle')
  const gaugeHint = h('span', 'dcb-gauge-hint', undefined, '续按')
  gaugeHint.hidden = true
  gaugeNeedle.append(h('i', 'dcb-gauge-line'), gaugeHint)
  gauge.append(gaugeZone, gaugeNeedle)
  cupWrap.append(cup, gauge)

  // 操作区
  const ops = h('div', 'dcb-ops')
  const head = h('div', 'dcb-head')
  const headNo = h('span', 'dcb-no dsh-num')
  const headName = h('span', 'dcb-name')
  const headTask = h('span', 'dcb-task')
  const headSpec = h('span', 'dcb-spec dsh-num')
  head.append(headNo, headName, headTask, headSpec)

  const panePrep = h('div', 'dcb-pane dcb-pane--prep')
  const slotsEl = h('div', 'dcb-slots')
  panePrep.append(slotsEl)

  const panePour = h('div', 'dcb-pane dcb-pane--pour')
  const pourVal = h('span', 'dcb-meter-val dsh-num', undefined, '0%')
  const pourZone = h('span', 'dcb-meter-zone')
  const pourZoneNum = h('b', 'dsh-num')
  pourZone.append(h('span', '', undefined, '准区'), pourZoneNum)
  const pourIco = h('span', 'dcb-meter-ico', { 'aria-hidden': 'true' })
  panePour.append(pourIco, pourVal, pourZone)

  const paneShake = h('div', 'dcb-pane dcb-pane--shake')
  const beat = h('div', 'dcb-beat', { 'aria-hidden': 'true' })
  const beatRing = h('i', 'dcb-beat-ring')
  const beatPulse = h('i', 'dcb-beat-pulse')
  const beatVerdict = h('span', 'dcb-beat-verdict')
  beatVerdict.hidden = true
  beat.append(beatRing, beatPulse, beatVerdict)
  const beatDots = h('div', 'dcb-beat-dots dsh-num')
  const beatCount = h('span', 'dcb-beat-count dsh-num')
  const beatSide = h('div', 'dcb-beat-side')
  beatSide.append(beatDots, beatCount)
  paneShake.append(beat, beatSide)

  const paneTrack = h('div', 'dcb-pane dcb-pane--track')
  const track = h('div', 'dcb-track', { 'aria-hidden': 'true' })
  const trackZone = h('div', 'dcb-track-zone')
  trackZone.append(h('span', 'dcb-track-label', undefined, '准区'))
  const trackCursor = h('div', 'dcb-track-cursor')
  trackCursor.append(h('i', 'dcb-track-line'))
  track.append(trackZone, trackCursor)
  const trackVal = h('span', 'dcb-meter-val dsh-num')
  paneTrack.append(track, trackVal)

  const paneServe = h('div', 'dcb-pane dcb-pane--serve')
  const serveStars = h('span', 'dcb-stars dsh-num')
  const verdictList = h('ol', 'dcb-verdicts')
  const verdictEls: HTMLElement[] = []
  for (const k of ['备', '注', '调', '封']) {
    const li = h('li', 'dcb-verdict')
    const v = h('b', 'dcb-verdict-v')
    li.append(h('span', 'dcb-verdict-k', undefined, k), v)
    verdictList.append(li)
    verdictEls.push(v)
  }
  paneServe.append(serveStars, verdictList)

  const panes: Record<PaneId, HTMLElement> = { prep: panePrep, pour: panePour, shake: paneShake, track: paneTrack, serve: paneServe }
  for (const p of Object.values(panes)) p.hidden = true

  const actions = h('div', 'dcb-actions')
  const primary = h('button', 'dcb-primary', { type: 'button', 'data-staff-action': 'primary', 'aria-keyshortcuts': 'Space' })
  const primaryLabelEl = h('span', 'dcb-primary-label')
  primary.append(primaryLabelEl, kbd('Space'))
  const aux = h('div', 'dcb-aux')
  const dumpBtn = h('button', 'dcb-aux-key dcb-dump', { type: 'button', 'data-staff-action': 'dump', 'aria-keyshortcuts': '5' })
  const dumpFill = h('i', 'dcb-dump-fill', { 'aria-hidden': 'true' })
  dumpBtn.append(h('span', '', undefined, '倒掉'), kbd('5'), dumpFill)
  const closeBtn = h('button', 'dcb-aux-key dcb-close', { type: 'button', 'data-staff-action': 'close-craft', 'aria-keyshortcuts': 'Escape' })
  closeBtn.append(h('span', '', undefined, '收台'), kbd('Esc'))
  aux.append(dumpBtn, closeBtn)
  actions.append(aux, primary)

  ops.append(head, panePrep, panePour, paneShake, paneTrack, paneServe, actions)
  body.append(cupWrap, ops)
  bench.append(steps, body)

  /* ---------- E. 收工结算卡 ---------- */
  const settleMask = h('div', 'drinks-shift-mask')
  settleMask.hidden = true
  const titleId = `dsc-title-${uid}`
  // 开卡聚焦卡片本身（tabindex=-1），不让焦点环直接落在残边朱印主键上；Tab 仍可逐键到达
  const card = h('div', 'drinks-shift-card', { role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': titleId, tabindex: '-1' })
  const cardHead = h('div', 'dsc-head')
  const cardTitle = h('h2', 'dsc-title', { id: titleId }, '本班结算')
  const capSeal = h('span', 'dsc-cap', undefined, '满额休班')
  capSeal.hidden = true
  cardHead.append(cardTitle, capSeal)
  const payout = h('p', 'dsc-pay dsh-num', undefined, '¥0')
  const stats = h('dl', 'dsc-stats')
  const statVals: HTMLElement[] = []
  for (const label of ['出杯', '三星', '最高连击', '高峰加成']) {
    const cell = h('div', 'dsc-stat')
    const dd = h('dd', 'dsh-num')
    cell.append(h('dt', '', undefined, label), dd)
    stats.append(cell)
    statVals.push(dd)
  }
  const cardActions = h('div', 'dsc-actions')
  const resumeBtn = h('button', 'dsc-btn dsc-btn--line', { type: 'button', 'data-staff-action': 'resume' }, '接着干')
  const confirmBtn = h('button', 'dsc-btn dsc-btn--seal', { type: 'button', 'data-staff-action': 'confirm-out' }, '收工入账')
  cardActions.append(resumeBtn, confirmBtn)
  card.append(cardHead, payout, stats, cardActions)
  settleMask.append(card)
  let settleKey = ''

  /* ---------- 读屏播报 ---------- */
  const live = h('div', 'dsh-live', { role: 'status', 'aria-live': 'polite', 'aria-atomic': 'true' })

  root.append(bar, rail, toast, bench, settleMask, live)
  opts.container.append(root)

  /* ---------- 状态 ---------- */
  let visible = true
  let disposed = false
  let syncing = false
  let queued: DrinksStaffSnapshot | null = null
  let lastStreak = 0
  let benchShown = false
  let recipeKey = ''
  let stageKey = ''
  let liveText = ''
  let primaryPointer: number | null = null
  let dumpPointer: number | null = null
  let lastBeatsDone = 0
  let beatActive = false
  let rafId = 0

  interface SlotRefs {
    readonly btn: HTMLButtonElement
    readonly count: HTMLElement
    readonly spec: PrepSlotSpec
    readonly particle: string | null
    readonly parts: HTMLElement[]
    shown: number
  }
  let slotRefs: SlotRefs[] = []
  let syrupSlot = -1
  let particlesPrimed = false
  let beatDotEls: HTMLElement[] = []

  function announce(text: string): void {
    if (!text || text === liveText) return
    liveText = text
    live.textContent = text
  }

  /* ---------- 事件 ---------- */
  function resync(): void {
    if (disposed) return
    try {
      sync(opts.getSnapshot())
    } catch {
      /* 快照读取失败时保持上一帧画面 */
    }
  }

  function onRootClick(e: Event): void {
    if (disposed) return
    const target = e.target as HTMLElement | null
    if (!target || typeof target.closest !== 'function') return
    const slotEl = target.closest('[data-prep-slot]') as HTMLElement | null
    if (slotEl) {
      const idx = Number(slotEl.getAttribute('data-prep-slot'))
      if (Number.isInteger(idx)) opts.onTapPrepSlot(idx)
      resync()
      return
    }
    const ticketEl = target.closest('[data-ticket-id]') as HTMLElement | null
    if (ticketEl) {
      const id = ticketEl.getAttribute('data-ticket-id')
      if (id) opts.onSelectTicket(id)
      resync()
      return
    }
    const actEl = target.closest('[data-staff-action]') as HTMLElement | null
    if (!actEl || actEl.getAttribute('aria-disabled') === 'true') return
    switch (actEl.getAttribute('data-staff-action')) {
      case 'bgm-mute':
        opts.onToggleBgmMute()
        break
      case 'enter-station':
        opts.onEnterWorkstation?.()
        break
      case 'open-craft':
        opts.onOpenCraft()
        break
      case 'clock-out':
        opts.onOpenSettlement()
        break
      case 'close-craft':
        opts.onCloseCraft()
        break
      case 'confirm-out':
        opts.onConfirmClockOut()
        break
      case 'resume':
        opts.onResumeShift()
        break
      default:
        return
    }
    resync()
  }

  function capture(node: HTMLElement, pointerId: number): void {
    if (typeof node.setPointerCapture !== 'function') return
    try {
      node.setPointerCapture(pointerId)
    } catch {
      /* 指针已失效 */
    }
  }

  function onPrimaryPointerDown(e: PointerEvent): void {
    if (disposed || primaryPointer !== null) return
    if (e.pointerType === 'mouse' && e.button !== 0) return
    e.preventDefault?.()
    primaryPointer = e.pointerId
    capture(primary, e.pointerId)
    setClass(primary, 'is-pressed', true)
    opts.onPrimaryDown()
    resync()
  }

  function onPrimaryPointerEnd(e: PointerEvent): void {
    if (primaryPointer === null || e.pointerId !== primaryPointer) return
    releasePrimary()
  }

  function releasePrimary(): void {
    if (primaryPointer === null) return
    primaryPointer = null
    setClass(primary, 'is-pressed', false)
    opts.onPrimaryUp()
    resync()
  }

  function onDumpPointerDown(e: PointerEvent): void {
    if (disposed || dumpPointer !== null) return
    if (e.pointerType === 'mouse' && e.button !== 0) return
    e.preventDefault?.()
    dumpPointer = e.pointerId
    opts.onDumpHoldChange(true)
    resync()
  }

  function onDumpPointerEnd(e: PointerEvent): void {
    if (dumpPointer === null || e.pointerId !== dumpPointer) return
    releaseDump()
  }

  function releaseDump(): void {
    if (dumpPointer === null) return
    dumpPointer = null
    opts.onDumpHoldChange(false)
    resync()
  }

  const preventDefault = (e: Event): void => {
    e.preventDefault?.()
  }

  // 卡片自身持焦时 Enter 仍直达「收工入账」，保住开卡即可一键确认的旧路径
  const onCardKeyDown = (e: KeyboardEvent): void => {
    if (e.target !== card || e.key !== 'Enter' || e.repeat) return
    e.preventDefault?.()
    confirmBtn.click()
  }

  root.addEventListener('click', onRootClick)
  card.addEventListener('keydown', onCardKeyDown as EventListener)
  // HUD 键不抢焦点：Space / 1–5 / Esc 走全局键位（input.ts），避免与聚焦按钮的键盘点击双触发
  root.addEventListener('mousedown', preventDefault)
  primary.addEventListener('pointerdown', onPrimaryPointerDown as EventListener)
  primary.addEventListener('pointerup', onPrimaryPointerEnd as EventListener)
  primary.addEventListener('pointercancel', onPrimaryPointerEnd as EventListener)
  primary.addEventListener('lostpointercapture', onPrimaryPointerEnd as EventListener)
  primary.addEventListener('contextmenu', preventDefault)
  dumpBtn.addEventListener('pointerdown', onDumpPointerDown as EventListener)
  dumpBtn.addEventListener('pointerup', onDumpPointerEnd as EventListener)
  dumpBtn.addEventListener('pointercancel', onDumpPointerEnd as EventListener)
  dumpBtn.addEventListener('pointerleave', onDumpPointerEnd as EventListener)
  dumpBtn.addEventListener('contextmenu', preventDefault)

  /* ---------- 116 BPM 节拍环（rAF 读 getBeatPhase） ---------- */
  const hasRaf = (): boolean => typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function'

  function paintBeat(): void {
    let phase = 0
    try {
      phase = clamp01(opts.getBeatPhase())
    } catch {
      phase = 0
    }
    // 内圈从 0.32 长到 1：phase→1（下一正拍）时与外墨圈重合
    setStyle(beatPulse, 'transform', `scale(${(0.32 + 0.68 * phase).toFixed(3)})`)
    setClass(beat, 'is-beat', Math.min(phase, 1 - phase) < 0.085)
  }

  function beatFrame(): void {
    rafId = 0
    if (disposed || !beatActive) return
    paintBeat()
    rafId = window.requestAnimationFrame(beatFrame)
  }

  function setBeatActive(on: boolean): void {
    if (on === beatActive) {
      if (on && !hasRaf()) paintBeat()
      return
    }
    beatActive = on
    if (on) {
      if (hasRaf()) {
        if (!rafId) rafId = window.requestAnimationFrame(beatFrame)
      } else {
        paintBeat()
      }
    } else if (rafId) {
      if (typeof window !== 'undefined' && typeof window.cancelAnimationFrame === 'function') window.cancelAnimationFrame(rafId)
      rafId = 0
    }
  }

  /* ---------- A. 值班匾 ---------- */
  function syncBar(snap: DrinksStaffSnapshot): void {
    setText(money, `¥${fmtYuan(snap.earningsYuan)}`)
    setText(cups, `${snap.cupsServed}杯`)
    const showStreak = snap.streak >= 2
    setHidden(streak, !showStreak)
    if (showStreak) {
      setText(streak, `×${snap.streak}`)
      if (snap.streak > lastStreak) replay(streak, 'is-in')
    }
    lastStreak = snap.streak
    setHidden(rush, !snap.isRushHour)
    let muted = false
    try {
      muted = Boolean(opts.isBgmMuted())
    } catch {
      muted = false
    }
    setAttr(muteBtn, 'aria-pressed', muted ? 'true' : 'false')
    setHidden(
      enterBtn,
      !opts.onEnterWorkstation || !snap.onDuty || snap.inBackstage || snap.craftingOpen || snap.settlingOpen,
    )
    setHidden(openBtn, snap.craftingOpen || snap.settlingOpen)
    setText(openBtn, snap.bench ? '续做' : '做茶')
    setAttr(openBtn, 'aria-disabled', !snap.bench && snap.tickets.length === 0 ? 'true' : null)
    setHidden(outBtn, snap.settlingOpen)
  }

  /* ---------- B. 挂票 ---------- */
  function syncRail(snap: DrinksStaffSnapshot): void {
    const show = !snap.settlingOpen && snap.tickets.length > 0
    setHidden(rail, !show)
    if (!show) return
    const key = snap.tickets.map(t => t.id).join('|')
    if (key !== railKey) {
      railKey = key
      clearChildren(rail)
      const next = new Map<string, TicketRefs>()
      for (const t of snap.tickets) {
        const refs = ticketRefs.get(t.id) ?? buildTicket(t)
        next.set(t.id, refs)
        rail.append(refs.item)
      }
      ticketRefs.clear()
      for (const [id, refs] of next) ticketRefs.set(id, refs)
    }
    for (const t of snap.tickets) {
      const refs = ticketRefs.get(t.id)
      if (!refs) continue
      setStyle(refs.fill, 'transform', `scaleX(${clamp01(t.patienceRatio).toFixed(3)})`)
      setAttr(refs.btn, 'data-urgent', t.urgent ? '1' : null)
      const active = snap.activeTicketId === t.id
      setAttr(refs.btn, 'aria-current', active ? 'true' : null)
      setClass(refs.item, 'is-active', active)
    }
  }

  /* ---------- D. 出杯印签 ---------- */
  function syncToast(banner: LastServedBanner | null): void {
    if (!banner) {
      setHidden(toast, true)
      return
    }
    setHidden(toast, false)
    if (banner.seq === toastSeq) return
    toastSeq = banner.seq
    clearChildren(toast)
    const parts: string[] = [`#${banner.ticketNo}`, banner.drinkName]
    toast.append(h('b', 'dst-no dsh-num', undefined, `#${banner.ticketNo}`), h('span', 'dst-name', undefined, banner.drinkName))
    if (banner.rejectedTooFast) {
      toast.append(h('span', 'dst-warn', undefined, '火候未到'), h('span', 'dst-wage dsh-num', undefined, '¥0'))
      parts.push('火候未到', '¥0')
      toast.setAttribute('data-kind', 'reject')
    } else {
      const stars = starText(banner.stars)
      const wage = `+¥${fmtYuan(banner.wageYuan)}`
      toast.append(h('span', 'dst-stars dsh-num', { 'data-stars': String(banner.stars) }, stars), h('span', 'dst-wage dsh-num', undefined, wage))
      parts.push(`${banner.stars}星`, wage)
      if (banner.streak >= 2) {
        toast.append(h('span', 'dst-streak dsh-num', undefined, `连×${banner.streak}`))
        parts.push(`连×${banner.streak}`)
      }
      toast.setAttribute('data-kind', 'ok')
    }
    replay(toast, 'is-in')
    announce(parts.join(' · '))
  }

  /* ---------- C. 制作台 ---------- */
  function configureRecipe(b: CraftBenchSnapshot, ticketNo: string): void {
    const r = b.recipe
    particlesPrimed = false
    setAttr(cupWrap, 'data-ml', String(r.cupMl))
    setAttr(cup, 'data-lid', r.seal.mode)
    setAttr(cup, 'data-pour-mode', r.pour.mode)
    setAttr(bench, 'data-finish', r.finish.kind)
    setStyle(cupWrap, '--liq', r.pour.liquidHex)
    setStyle(cupWrap, '--liq2', r.pour.secondaryHex)
    setStyle(cupWrap, '--zmin', clamp01(r.pour.zoneMin).toFixed(3))
    setStyle(cupWrap, '--zmax', clamp01(r.pour.zoneMax).toFixed(3))
    setText(headNo, ticketNo ? `#${ticketNo}` : '')
    setHidden(headNo, !ticketNo)
    setText(headName, r.item.name)
    setText(headSpec, specText(r))
    setText(pourZoneNum, zoneText(r.pour.zoneMin, r.pour.zoneMax))
    clearChildren(pourIco)
    pourIco.append(ico(r.pour.icon, 'dsh-ico--lg'))
    const labels = stepLabels(r)
    stepEls.forEach((s, i) => setText(s.label, labels[i] ?? ''))

    clearChildren(slotsEl)
    clearChildren(bed)
    clearChildren(wall)
    syrupSlot = -1
    slotRefs = r.prepSlots.map((spec, i) => {
      const btn = h('button', 'dcb-slot', {
        type: 'button',
        'data-prep-slot': String(i),
        'data-kind': spec.kind,
        'data-state': 'under',
        'aria-keyshortcuts': String(i + 1),
      })
      const count = h('span', 'dcb-slot-count dsh-num')
      btn.append(ico(spec.icon, 'dsh-ico--slot'), h('span', 'dcb-slot-name', undefined, spec.shortLabel), count, kbd(String(i + 1)))
      slotsEl.append(btn)
      if (spec.kind === 'sugar') {
        syrupSlot = i
        setStyle(syrup, '--c', spec.swatchHex)
      }
      return { btn, count, spec, particle: particleKind(spec), parts: [], shown: 0 }
    })
    setAttr(slotsEl, 'data-n', String(slotRefs.length))
    setStyle(syrup, 'transform', 'scaleY(0)')

    clearChildren(beatDots)
    beatDotEls = []
    const beats = Math.max(0, r.finish.kind === 'shake' ? r.finish.targetBeats : 0)
    for (let i = 0; i < beats; i++) {
      const dot = h('i', 'dcb-beat-dot')
      beatDots.append(dot)
      beatDotEls.push(dot)
    }
    lastBeatsDone = 0
    setHidden(beatVerdict, true)
    stageKey = ''
  }

  function syncParticles(b: CraftBenchSnapshot): void {
    // 换杯 / 重开台后的第一帧只把已有料铺好，不重播落料弹跳
    const animate = particlesPrimed
    particlesPrimed = true
    slotRefs.forEach((s, i) => {
      const actual = Math.max(0, Math.round(b.prepCounts[i] ?? 0))
      const target = s.spec.targetCount
      setText(s.count, `${actual}/${target}`)
      setAttr(s.btn, 'data-state', actual > target ? 'over' : actual === target ? 'ok' : 'under')
      const want = Math.min(actual, Math.max(s.spec.maxCount, target))
      if (animate && want > s.shown) replay(s.btn, 'is-bump')
      if (i === syrupSlot) {
        setStyle(syrup, 'transform', `scaleY(${clamp01(want / Math.max(1, s.spec.maxCount)).toFixed(3)})`)
      } else if (s.spec.kind === 'swirl_wall') {
        while (s.parts.length < want) {
          const stripe = h('i', animate ? 'dcb-stripe is-new' : 'dcb-stripe')
          stripe.style?.setProperty('--c', s.spec.swatchHex)
          wall.append(stripe)
          s.parts.push(stripe)
        }
      } else if (s.particle) {
        while (s.parts.length < want) {
          const n = s.parts.length
          const p = h('i', `dcb-p dcb-p--${s.particle}${animate ? ' is-new' : ''}`)
          p.style?.setProperty('--c', s.spec.swatchHex)
          p.style?.setProperty('--r', `${((n * 47 + i * 29) % 50) - 25}deg`)
          bed.append(p)
          s.parts.push(p)
        }
      }
      while (s.parts.length > want) s.parts.pop()?.remove()
      s.shown = want
    })
  }

  function enterStage(b: CraftBenchSnapshot, pane: PaneId): void {
    const r = b.recipe
    setAttr(bench, 'data-stage', b.stage)
    for (const [id, el] of Object.entries(panes) as [PaneId, HTMLElement][]) setHidden(el, id !== pane)
    const cur = STAGE_INDEX[b.stage]
    stepEls.forEach((s, i) => {
      const state = i === 2 && r.finish.kind === 'skip' ? 'skip' : i < cur ? 'done' : i === cur ? 'current' : 'todo'
      setAttr(s.li, 'data-state', state)
      setAttr(s.li, 'aria-current', i === cur ? 'step' : null)
    })
    setText(headTask, taskLabel(b))
    if (pane === 'track') {
      const zmin = b.stage === 'seal' ? r.seal.zoneMin : r.finish.zoneMin
      const zmax = b.stage === 'seal' ? r.seal.zoneMax : r.finish.zoneMax
      setStyle(track, '--zmin', clamp01(zmin).toFixed(3))
      setStyle(track, '--zmax', clamp01(zmax).toFixed(3))
      setAttr(paneTrack, 'data-kind', b.stage === 'seal' ? 'seal' : 'hold')
      setHidden(trackVal, b.stage === 'seal')
    }
    if (b.stage === 'serve') replay(stamp, 'is-in')
    let say = taskLabel(b)
    if (b.stage === 'pour') say += ` · 准区 ${zoneText(r.pour.zoneMin, r.pour.zoneMax)}`
    if (pane === 'track') say += ` · 准区 ${zoneText(b.stage === 'seal' ? r.seal.zoneMin : r.finish.zoneMin, b.stage === 'seal' ? r.seal.zoneMax : r.finish.zoneMax)}`
    if (b.stage === 'serve' && b.previewReport) say += ` · ${b.previewReport.stars}星`
    announce(`${r.item.name} · ${say}`)
  }

  function syncBench(snap: DrinksStaffSnapshot): void {
    const b = snap.craftingOpen ? snap.bench : null
    if (!b) {
      if (benchShown) {
        benchShown = false
        setHidden(bench, true)
        releasePrimary()
        releaseDump()
      }
      setBeatActive(false)
      return
    }
    if (!benchShown) {
      benchShown = true
      setHidden(bench, false)
      replay(bench, 'is-in')
    }
    const r = b.recipe
    const rk = `${b.ticketId}|${r.drinkId}|${r.cupMl}|${r.prepSlots.length}`
    if (rk !== recipeKey) {
      recipeKey = rk
      configureRecipe(b, snap.tickets.find(t => t.id === b.ticketId)?.ticketNo ?? '')
    }
    const pane = paneFor(b)
    const sk = `${rk}|${b.stage}`
    if (sk !== stageKey) {
      stageKey = sk
      enterStage(b, pane)
    }

    // 杯体
    syncParticles(b)
    const level = clamp01(b.pourLevel)
    setStyle(liq, 'transform', `translateY(${((1 - level) * 100).toFixed(2)}%)`)
    const topRatio = r.finish.kind === 'hold' ? clamp01(b.finishProgress) : r.finish.kind === 'shake' ? clamp01(b.finishProgress) * 0.35 : 0
    setStyle(liqTop, 'transform', `scaleY(${topRatio.toFixed(3)})`)
    setAttr(cup, 'data-ice', b.cupVisual.showIce ? '1' : null)
    setHidden(straw, !b.cupVisual.showStraw)
    const lidOn = b.cupVisual.showLid || b.sealLocked || b.stage === 'serve'
    const lidState = lidOn ? 'on' : b.stage === 'seal' ? 'hover' : 'off'
    setAttr(lid, 'data-state', lidState)
    setStyle(lid, 'transform', lidState === 'hover' ? `translateY(${(-(1 - clamp01(b.sealCursor)) * 14).toFixed(1)}px)` : 'none')
    const showGauge = b.stage === 'pour'
    setHidden(gauge, !showGauge)
    setHidden(zoneLines, !showGauge)
    if (showGauge) {
      setStyle(gaugeNeedle, 'transform', `translateY(${((1 - level) * 100).toFixed(2)}%)`)
      const inZone = level >= r.pour.zoneMin && level <= r.pour.zoneMax
      setAttr(gauge, 'data-in', inZone ? '1' : level > r.pour.zoneMax ? 'over' : null)
      setHidden(gaugeHint, !b.pourTestHint)
    }
    const report = b.stage === 'serve' ? b.previewReport : null
    setHidden(stamp, !report)
    if (report) {
      setText(stamp, starText(report.stars))
      setAttr(stamp, 'data-stars', String(report.stars))
    }

    // 操作区
    if (pane === 'pour') {
      setText(pourVal, pct(level))
    } else if (pane === 'shake') {
      const done = Math.max(0, b.finishBeatsDone)
      const target = Math.max(0, b.finishBeatsTarget)
      setText(beatCount, `${done}/${target}`)
      beatDotEls.forEach((d, i) => setAttr(d, 'data-on', i < done ? '1' : null))
      if (done > lastBeatsDone && b.lastBeatVerdict) {
        setHidden(beatVerdict, false)
        setText(beatVerdict, VERDICT_CHAR[b.lastBeatVerdict])
        setAttr(beatVerdict, 'data-v', b.lastBeatVerdict)
        replay(beatVerdict, 'is-in')
      } else if (done === 0) {
        setHidden(beatVerdict, true)
      }
      lastBeatsDone = done
    } else if (pane === 'track') {
      const v = b.stage === 'seal' ? clamp01(b.sealCursor) : clamp01(b.finishProgress)
      setStyle(trackCursor, 'transform', `translateX(${(v * 100).toFixed(2)}%)`)
      const zmin = b.stage === 'seal' ? r.seal.zoneMin : r.finish.zoneMin
      const zmax = b.stage === 'seal' ? r.seal.zoneMax : r.finish.zoneMax
      setAttr(track, 'data-in', v >= zmin && v <= zmax ? '1' : null)
      if (b.stage !== 'seal') setText(trackVal, pct(v))
    } else if (pane === 'serve' && report) {
      setText(serveStars, starText(report.stars))
      setAttr(serveStars, 'aria-label', `${report.stars}星`)
      const vs: (StepVerdict | 'skip')[] = [report.prepVerdict, report.pourVerdict, r.finish.kind === 'skip' ? 'skip' : report.finishVerdict, report.sealVerdict]
      vs.forEach((v, i) => {
        const el = verdictEls[i]
        if (!el) return
        setText(el, v === 'skip' ? '留' : VERDICT_CHAR[v])
        setAttr(el, 'data-v', v)
      })
    }
    setBeatActive(pane === 'shake' && !b.finishLocked)

    // 主键
    setText(primaryLabelEl, primaryLabel(b))
    const holdKind = b.stage === 'pour' || (b.stage === 'finish' && r.finish.kind === 'hold')
    setAttr(primary, 'data-hold', holdKind ? '1' : null)
    setClass(primary, 'is-pressed', primaryPointer !== null || b.pourHolding || b.finishHolding)
    setAttr(primary, 'data-quiet', b.stage === 'prep' && !b.prepAllSatisfied ? '1' : null)
    setAttr(primary, 'aria-disabled', b.locked || b.paused ? 'true' : null)

    // 倒掉
    setStyle(dumpFill, 'transform', `scaleX(${clamp01(b.dumpHoldProgress).toFixed(3)})`)
    setClass(dumpBtn, 'is-holding', dumpPointer !== null || b.dumpHoldProgress > 0)
  }

  /* ---------- E. 结算 ---------- */
  function syncSettle(snap: DrinksStaffSnapshot): void {
    const s: ShiftSummaryData | null = snap.settlingOpen ? snap.settlement : null
    if (!s) {
      if (!settleMask.hidden) setHidden(settleMask, true)
      settleKey = ''
      return
    }
    const key = `${s.shiftId}|${s.payoutYuan}|${s.cupsServed}|${s.hitCap}|${s.settled}`
    if (key === settleKey) return
    const opening = settleMask.hidden
    settleKey = key
    setText(payout, `¥${fmtYuan(s.payoutYuan)}`)
    setHidden(capSeal, !s.hitCap)
    setText(statVals[0]!, String(s.cupsServed))
    setText(statVals[1]!, String(s.threeStarCups))
    setText(statVals[2]!, `×${s.maxStreak}`)
    setText(statVals[3]!, `¥${fmtYuan(s.rushBonusTotalYuan)}`)
    setHidden(resumeBtn, s.hitCap)
    setHidden(settleMask, false)
    if (opening) {
      replay(card, 'is-in')
      if (typeof card.focus === 'function') {
        try {
          card.focus({ preventScroll: true })
        } catch {
          /* 不可聚焦时忽略 */
        }
      }
      announce(`本班结算 ¥${fmtYuan(s.payoutYuan)}${s.hitCap ? ' · 满额休班' : ''}`)
    }
  }

  /* ---------- 主同步 ---------- */
  function syncNow(snap: DrinksStaffSnapshot): void {
    const show = visible && snap.onDuty
    setHidden(root, !show)
    if (!show) {
      if (benchShown) {
        benchShown = false
        setHidden(bench, true)
      }
      releasePrimary()
      releaseDump()
      setBeatActive(false)
      return
    }
    setAttr(root, 'data-mode', snap.mode)
    syncBar(snap)
    syncRail(snap)
    syncToast(snap.settlingOpen ? null : snap.lastServed)
    syncBench(snap)
    syncSettle(snap)
  }

  function sync(snap: DrinksStaffSnapshot): void {
    if (disposed || !snap) return
    if (syncing) {
      queued = snap
      return
    }
    syncing = true
    try {
      syncNow(snap)
    } finally {
      syncing = false
    }
    if (queued) {
      const next = queued
      queued = null
      sync(next)
    }
  }

  return {
    root,
    sync,
    setVisible(next: boolean) {
      const v = Boolean(next)
      if (v === visible) return
      visible = v
      if (!visible) {
        setHidden(root, true)
        releasePrimary()
        releaseDump()
        setBeatActive(false)
      }
    },
    dispose() {
      if (disposed) return
      setBeatActive(false)
      disposed = true
      root.removeEventListener('click', onRootClick)
      card.removeEventListener('keydown', onCardKeyDown as EventListener)
      root.removeEventListener('mousedown', preventDefault)
      primary.removeEventListener('pointerdown', onPrimaryPointerDown as EventListener)
      primary.removeEventListener('pointerup', onPrimaryPointerEnd as EventListener)
      primary.removeEventListener('pointercancel', onPrimaryPointerEnd as EventListener)
      primary.removeEventListener('lostpointercapture', onPrimaryPointerEnd as EventListener)
      primary.removeEventListener('contextmenu', preventDefault)
      dumpBtn.removeEventListener('pointerdown', onDumpPointerDown as EventListener)
      dumpBtn.removeEventListener('pointerup', onDumpPointerEnd as EventListener)
      dumpBtn.removeEventListener('pointercancel', onDumpPointerEnd as EventListener)
      dumpBtn.removeEventListener('pointerleave', onDumpPointerEnd as EventListener)
      dumpBtn.removeEventListener('contextmenu', preventDefault)
      ticketRefs.clear()
      slotRefs = []
      root.remove()
    },
  }
}
