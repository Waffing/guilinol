import * as THREE from 'three'
import type { Walker } from '../../play/host.ts'
import { getDrinkById, type DrinkCatalogItem, type DrinkCustomization } from '../menu/menu.ts'
import { DEFAULT_MASTER_DRINKS_SKIN, type DrinksMasterSkin } from '../menu/skin.ts'
import { createDrinkCupModel, type DrinkCupDimensions, type DrinkCupVisual } from './cup-model.ts'
import { createDrinkStrawAudio, DRINK_LOW_ENERGY_THRESHOLD, type DrinkStrawAudioController } from './straw-audio.ts'

export type DrinkHoldState = 'idle' | 'holding' | 'drinking' | 'finishing'

export const DRINK_HOLD_STORAGE_KEY = 'glol.drinks.hold.v1'

/**
 * 核对最新 `origin/main` 键位占用后的默认饮品键：
 * - `KeyY` 已被 `web/src/input/keymap.ts:21` `useItem` 占用
 * - `KeyH` 已被 `web/src/ui/walk.ts:355` `horn` 占用
 * - `KeyI` 在全仓无占用，作为桌面端「长按喝」快捷键；移动端直接长按悬浮按钮
 */
export const DRINK_SIP_HOTKEY = 'KeyI'
export const DRINK_SIP_KEY_LABEL = 'I'
export const ORIGIN_MAIN_KEY_AUDIT = Object.freeze({
  KeyY: 'occupied:useItem(web/src/input/keymap.ts)',
  KeyH: 'occupied:horn(web/src/ui/walk.ts)',
  chosen: DRINK_SIP_HOTKEY,
})

export const DRINK_SIP_DURATION_SEC = 1.2
export const DRINK_SIP_LATENCY_SEC = 0.14
export const DRINK_SIP_RAMP_SEC = 0.16
export const DRINK_FINISH_FADE_SEC = 0.25
/** 按住喝的手指/鼠标松开后，吞掉紧随的一次 click 的最长等待（防点穿到 HUD 下层按钮） */
export const DRINK_HOLD_CLICK_SWALLOW_MS = 400

export const HOLD_AIM_REST = { forward: 0.25, up: 0.02, side: 0.13 } as const
export const HOLD_AIM_SIP = { forward: 0.2, up: 0.26, side: 0.02 } as const

export interface DrinkHoldStorageLike {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem(key: string): void
}

export interface PersistedHoldDrinkRecord {
  version: 1 | 2
  drinkId: string
  customization: DrinkCustomization
  orderId: string | null
  energy?: number
  sipsTotal: number
  sipsLeft?: number
  updatedAt: number
}

export interface DrinkHoldSessionOptions {
  storage?: DrinkHoldStorageLike | null
  persistKey?: string
  resolveDrink?: (drinkId: string) => DrinkCatalogItem | undefined
  now?: () => number
}

export interface HeldDrinkSyncPayload {
  holding: boolean
  drinkId: string | null
  sipping: boolean
  sipsLeft: number
  fillRatio: number
}

export interface DrinkHoldSnapshot {
  readonly state: DrinkHoldState
  readonly active: boolean
  readonly paused: boolean
  readonly drinking: boolean
  readonly drink: DrinkCatalogItem | null
  readonly customization: DrinkCustomization | null
  readonly orderId: string | null
  readonly energy: number
  readonly energyPct: number
  readonly remainingMl: number
  readonly sipsTotal: number
  readonly sipsLeft: number
  readonly fillRatio: number
  readonly sipProgress: number
  readonly canSip: boolean
  readonly syncState: HeldDrinkSyncPayload
}

export interface DrinkHoldStartResult {
  ok: boolean
  code: 'OK' | 'NO_DRINK' | 'PAUSED' | 'ALREADY_DRINKING'
  energy: number
}

export interface DrinkSipResult {
  ok: boolean
  code: 'OK' | 'NO_DRINK' | 'SIP_IN_PROGRESS' | 'PAUSED'
  sipsLeft: number
  fillRatio: number
  finishedWhenDone: boolean
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t
}

function resolveDefaultStorage(opt: DrinkHoldStorageLike | null | undefined): DrinkHoldStorageLike | null {
  if (opt === null) return null
  if (opt !== undefined) return opt
  try {
    if (typeof globalThis !== 'undefined' && 'localStorage' in globalThis && globalThis.localStorage) {
      return globalThis.localStorage
    }
  } catch {
    // ignore storage restriction
  }
  return null
}

/** 按饮品杯容量返回从满杯长按喝空所需的连续时长（秒） */
export function resolveCupEmptyDurationSec(drink: Pick<DrinkCatalogItem, 'volumeMl'>): number {
  const ml = Number.isFinite(drink.volumeMl) ? drink.volumeMl : 500
  if (ml <= 320) return 3.6
  if (ml >= 650) return 5.4
  return 4.5
}

/** 分段蓄压曲线积分：按下前 DRINK_SIP_LATENCY_SEC 抬杯起吸不扣液量，随后平滑渐入满速吸入 */
function suctionIntegralSec(elapsedSec: number): number {
  if (elapsedSec <= DRINK_SIP_LATENCY_SEC) return 0
  const rampEnd = DRINK_SIP_LATENCY_SEC + DRINK_SIP_RAMP_SEC
  if (elapsedSec < rampEnd) {
    const u = elapsedSec - DRINK_SIP_LATENCY_SEC
    return (u * u) / (2 * DRINK_SIP_RAMP_SEC)
  }
  return DRINK_SIP_RAMP_SEC * 0.5 + (elapsedSec - rampEnd)
}

function computeSuctionDrawDt(prevElapsedSec: number, nextElapsedSec: number): number {
  return Math.max(0, suctionIntegralSec(nextElapsedSec) - suctionIntegralSec(prevElapsedSec))
}

/**
 * 连续能量条手持饮品状态机：
 * - 支持 `startDrinking()` / `stopDrinking()`：按住连续扣能量并降液面，松手即刻冻结余量
 * - 兼容短按 `sip()` 脉冲与既有 `sipsLeft`/`fillRatio`/`syncState` 接口
 * - 支持 `glol.drinks.hold.v1` 本地连续余量刷新恢复
 */
export class DrinkHoldSession {
  private state: DrinkHoldState = 'idle'
  private drink: DrinkCatalogItem | null = null
  private customization: DrinkCustomization | null = null
  private orderId: string | null = null
  private sipsTotal = 0
  private energy = 0
  private armBlend = 0
  private drinkHoldElapsed = 0
  private pulseStopEnergy: number | null = null
  private finishElapsed = 0
  private lastPersistedEnergy = 1
  private paused = false
  private pauseReasons = new Set<string>()
  private listeners = new Set<(snap: DrinkHoldSnapshot) => void>()
  private readonly storage: DrinkHoldStorageLike | null
  private readonly persistKey: string
  private readonly resolveDrink: (drinkId: string) => DrinkCatalogItem | undefined
  private readonly now: () => number

  constructor(opts: DrinkHoldSessionOptions = {}) {
    this.storage = resolveDefaultStorage(opts.storage)
    this.persistKey = opts.persistKey ?? DRINK_HOLD_STORAGE_KEY
    this.resolveDrink = opts.resolveDrink ?? getDrinkById
    this.now = opts.now ?? (() => Date.now())
    this.restore()
  }

  private persistNow(): void {
    if (!this.storage) return
    try {
      if (this.state === 'idle' || this.state === 'finishing' || !this.drink || this.energy <= 0.002) {
        this.storage.removeItem(this.persistKey)
        this.lastPersistedEnergy = 0
        return
      }
      const roundedEnergy = Math.round(this.energy * 1000) / 1000
      const sipsLeft = Math.max(1, Math.ceil(this.energy * Math.max(1, this.sipsTotal)))
      const record: PersistedHoldDrinkRecord = {
        version: 2,
        drinkId: this.drink.id,
        customization: this.customization ?? {
          ice: this.drink.iceOptions[0] ?? '正常冰',
          sugar: this.drink.sugarOptions[0] ?? '全糖',
        },
        orderId: this.orderId,
        energy: roundedEnergy,
        sipsTotal: this.sipsTotal,
        sipsLeft,
        updatedAt: this.now(),
      }
      this.storage.setItem(this.persistKey, JSON.stringify(record))
      this.lastPersistedEnergy = this.energy
    } catch {
      // ignore storage quota errors
    }
  }

  /** 从本地存档恢复未喝完的手捧饮品余量（兼容 v1 按口数与 v2 连续能量百分比）。 */
  restore(): boolean {
    if (!this.storage) return false
    try {
      const raw = this.storage.getItem(this.persistKey)
      if (!raw) return false
      const parsed = JSON.parse(raw) as Partial<PersistedHoldDrinkRecord>
      if (!parsed || (parsed.version !== 1 && parsed.version !== 2) || typeof parsed.drinkId !== 'string') {
        this.storage.removeItem(this.persistKey)
        return false
      }
      const drink = this.resolveDrink(parsed.drinkId)
      const sipsTotal =
        Number.isSafeInteger(parsed.sipsTotal) && (parsed.sipsTotal ?? 0) > 0
          ? parsed.sipsTotal!
          : drink?.sipsCount ?? 5
      let restoredEnergy = 0
      if (typeof parsed.energy === 'number' && Number.isFinite(parsed.energy)) {
        restoredEnergy = clamp01(parsed.energy)
      } else if (Number.isSafeInteger(parsed.sipsLeft) && sipsTotal > 0) {
        restoredEnergy = clamp01(parsed.sipsLeft! / sipsTotal)
      }
      if (!drink || restoredEnergy <= 0.002) {
        this.storage.removeItem(this.persistKey)
        return false
      }
      this.state = 'holding'
      this.drink = drink
      this.customization = {
        ice:
          parsed.customization?.ice && drink.iceOptions.includes(parsed.customization.ice)
            ? parsed.customization.ice
            : drink.iceOptions[0] ?? '正常冰',
        sugar:
          parsed.customization?.sugar && drink.sugarOptions.includes(parsed.customization.sugar)
            ? parsed.customization.sugar
            : drink.sugarOptions[0] ?? '全糖',
      }
      this.orderId = typeof parsed.orderId === 'string' ? parsed.orderId : null
      this.sipsTotal = sipsTotal
      this.energy = restoredEnergy
      this.armBlend = 0
      this.drinkHoldElapsed = 0
      this.pulseStopEnergy = null
      this.finishElapsed = 0
      this.lastPersistedEnergy = restoredEnergy
      this.emit()
      return true
    } catch {
      try {
        this.storage.removeItem(this.persistKey)
      } catch {
        // ignore
      }
      return false
    }
  }

  getSnapshot(): DrinkHoldSnapshot {
    const active = this.state !== 'idle'
    const sipping = this.state === 'drinking' && !this.paused
    const energy = active ? clamp01(this.energy) : 0
    const sipsLeft = active ? Math.max(0, Math.ceil(energy * Math.max(1, this.sipsTotal))) : 0
    const volumeMl = this.drink?.volumeMl ?? 0
    return {
      state: this.state,
      active,
      paused: this.paused,
      drinking: sipping,
      drink: this.drink,
      customization: this.customization,
      orderId: this.orderId,
      energy,
      energyPct: active ? Math.round(energy * 100) : 0,
      remainingMl: active ? Math.max(0, Math.round(volumeMl * energy)) : 0,
      sipsTotal: this.sipsTotal,
      sipsLeft,
      fillRatio: energy,
      sipProgress: clamp01(this.armBlend),
      canSip: this.state === 'holding' && !this.paused && energy > 0.002,
      syncState: {
        holding: active,
        drinkId: this.drink?.id ?? null,
        sipping,
        sipsLeft,
        fillRatio: +energy.toFixed(3),
      },
    }
  }

  onChange(fn: (snap: DrinkHoldSnapshot) => void): () => void {
    this.listeners.add(fn)
    fn(this.getSnapshot())
    return () => {
      this.listeners.delete(fn)
    }
  }

  private emit(): void {
    const snap = this.getSnapshot()
    for (const fn of [...this.listeners]) fn(snap)
  }

  pickup(drink: DrinkCatalogItem, customization?: DrinkCustomization, orderId?: string): DrinkHoldSnapshot {
    this.state = 'holding'
    this.drink = drink
    this.customization = customization ?? {
      ice: drink.iceOptions[0] ?? '正常冰',
      sugar: drink.sugarOptions[0] ?? '全糖',
    }
    this.orderId = orderId ?? null
    this.sipsTotal = Math.max(1, drink.sipsCount)
    this.energy = 1
    this.armBlend = 0
    this.drinkHoldElapsed = 0
    this.pulseStopEnergy = null
    this.finishElapsed = 0
    this.persistNow()
    this.emit()
    return this.getSnapshot()
  }

  setPaused(paused: boolean, reason = 'manual'): void {
    const next = Boolean(paused)
    if (next) this.pauseReasons.add(reason)
    else this.pauseReasons.delete(reason)
    const computedPaused = this.pauseReasons.size > 0
    if (computedPaused === this.paused) return
    this.paused = computedPaused
    if (this.paused && this.state === 'drinking') {
      this.state = 'holding'
      this.drinkHoldElapsed = 0
      this.pulseStopEnergy = null
      this.persistNow()
    }
    this.emit()
  }

  /** 长按开始持续喝：进入连续吸饮态，经历短暂抬杯起吸延迟后平滑扣减能量与液位 */
  startDrinking(): DrinkHoldStartResult {
    if (this.state === 'idle' || this.state === 'finishing' || !this.drink || this.energy <= 0.002) {
      return { ok: false, code: 'NO_DRINK', energy: 0 }
    }
    if (this.paused) {
      return { ok: false, code: 'PAUSED', energy: this.energy }
    }
    if (this.state === 'drinking') {
      return { ok: false, code: 'ALREADY_DRINKING', energy: this.energy }
    }
    this.drinkHoldElapsed = 0
    this.pulseStopEnergy = null
    this.state = 'drinking'
    this.emit()
    return { ok: true, code: 'OK', energy: this.energy }
  }

  /** 松手立即停止：冻结当前能量与液位，落盘保存，手臂平滑收回休息位 */
  stopDrinking(): boolean {
    if (this.state !== 'drinking') return false
    this.drinkHoldElapsed = 0
    this.pulseStopEnergy = null
    if (this.energy <= 0.002) {
      this.energy = 0
      this.state = 'finishing'
      this.finishElapsed = 0
    } else {
      this.state = 'holding'
    }
    this.persistNow()
    this.emit()
    return true
  }

  /** 兼容旧单次点按语义（内部转为定量脉冲；按住请用 startDrinking / stopDrinking） */
  sip(): DrinkSipResult {
    if (this.state === 'idle' || this.state === 'finishing' || !this.drink || this.energy <= 0.002) {
      return { ok: false, code: 'NO_DRINK', sipsLeft: 0, fillRatio: 0, finishedWhenDone: false }
    }
    if (this.paused) {
      return {
        ok: false,
        code: 'PAUSED',
        sipsLeft: Math.ceil(this.energy * Math.max(1, this.sipsTotal)),
        fillRatio: this.energy,
        finishedWhenDone: false,
      }
    }
    if (this.state === 'drinking') {
      return {
        ok: false,
        code: 'SIP_IN_PROGRESS',
        sipsLeft: Math.ceil(this.energy * Math.max(1, this.sipsTotal)),
        fillRatio: this.energy,
        finishedWhenDone: false,
      }
    }

    const stepFrac = 1 / Math.max(1, this.sipsTotal)
    const targetEnergy = Math.max(0, this.energy - stepFrac)
    this.drinkHoldElapsed = 0
    this.pulseStopEnergy = targetEnergy <= 0.002 ? 0 : targetEnergy
    this.state = 'drinking'
    this.emit()

    const projectedSipsLeft = Math.max(0, Math.ceil(targetEnergy * Math.max(1, this.sipsTotal) - 1e-4))
    return {
      ok: true,
      code: 'OK',
      sipsLeft: projectedSipsLeft,
      fillRatio: targetEnergy,
      finishedWhenDone: targetEnergy <= 0.002,
    }
  }

  discard(): boolean {
    if (this.state === 'idle') return false
    this.clearState()
    this.persistNow()
    this.emit()
    return true
  }

  private clearState(): void {
    this.state = 'idle'
    this.drink = null
    this.customization = null
    this.orderId = null
    this.sipsTotal = 0
    this.energy = 0
    this.armBlend = 0
    this.drinkHoldElapsed = 0
    this.pulseStopEnergy = null
    this.finishElapsed = 0
    this.persistNow()
  }

  /**
   * 推进连续喝水与手臂姿势动画；返回本帧是否刚刚喝空并自动收起空杯。
   */
  step(dtSec: number): boolean {
    if (this.state === 'idle') return false
    const dt = Math.min(0.25, Math.max(0, Number.isFinite(dtSec) ? dtSec : 0))

    if (this.state === 'drinking' && !this.paused && this.drink) {
      const prevElapsed = this.drinkHoldElapsed
      this.drinkHoldElapsed += dt
      this.armBlend = clamp01(this.armBlend + dt * 6.5)
      const drainRate = 1 / resolveCupEmptyDurationSec(this.drink)
      const effectiveDt = computeSuctionDrawDt(prevElapsed, this.drinkHoldElapsed)
      const nextEnergy = Math.max(0, this.energy - drainRate * effectiveDt)

      if (this.pulseStopEnergy !== null && nextEnergy <= this.pulseStopEnergy) {
        this.energy = this.pulseStopEnergy
        this.drinkHoldElapsed = 0
        this.pulseStopEnergy = null
        if (this.energy <= 0.002) {
          this.energy = 0
          this.state = 'finishing'
          this.finishElapsed = 0
        } else {
          this.state = 'holding'
        }
        this.persistNow()
        this.emit()
        return false
      }

      this.energy = nextEnergy
      if (this.energy <= 0.002) {
        this.energy = 0
        this.drinkHoldElapsed = 0
        this.state = 'finishing'
        this.finishElapsed = 0
        this.persistNow()
        this.emit()
        return false
      }

      if (Math.abs(this.energy - this.lastPersistedEnergy) >= 0.06) {
        this.persistNow()
      }
      this.emit()
      return false
    }

    if (this.armBlend > 0) {
      const nextBlend = Math.max(0, this.armBlend - dt * 6.5)
      if (nextBlend !== this.armBlend) {
        this.armBlend = nextBlend
        this.emit()
      }
    }

    if (this.state === 'finishing') {
      this.finishElapsed += dt
      if (this.finishElapsed >= DRINK_FINISH_FADE_SEC) {
        this.clearState()
        this.emit()
        return true
      }
    }
    return false
  }
}

export interface HoldHostState {
  aboard: boolean
  photo: boolean
  home: boolean
  shopOpen: boolean
  drinksUiOpen: boolean
  droneRc?: boolean
  szjActive?: boolean
  knockdown?: boolean
}

export function readHoldHostState(
  body: { dataset?: Record<string, string | undefined>; hasAttribute?: (name: string) => boolean } | null | undefined,
): HoldHostState {
  if (!body) {
    return {
      aboard: false,
      photo: false,
      home: false,
      shopOpen: false,
      drinksUiOpen: false,
      droneRc: false,
      szjActive: false,
      knockdown: false,
    }
  }
  const has = (attr: string, dsKey: string) =>
    Boolean(body.hasAttribute?.(attr) || (body.dataset && body.dataset[dsKey] !== undefined))
  return {
    aboard: has('data-aboard', 'aboard'),
    photo: body.dataset?.photo === 'on',
    home: has('data-home', 'home'),
    shopOpen: body.dataset?.shopOpen === '1',
    drinksUiOpen: body.dataset?.drinksUiOpen === '1',
    droneRc: body.dataset?.drone === 'rc',
    szjActive: body.dataset?.szjActive === '1' || body.dataset?.szjIndoor === '1',
    knockdown: body.dataset?.tdKnockdown === '1',
  }
}

export function evaluateHoldHostAction(
  session: DrinkHoldSession,
  hostState: HoldHostState,
  opts?: { pauseOnAboard?: boolean; pauseInPhoto?: boolean },
): 'stowed' | 'paused' | 'active' {
  const pauseOnAboard = opts?.pauseOnAboard ?? true
  const pauseInPhoto = opts?.pauseInPhoto ?? true
  const stowedForRide = pauseOnAboard && hostState.aboard
  const shouldPause =
    stowedForRide ||
    hostState.home ||
    hostState.shopOpen ||
    hostState.drinksUiOpen ||
    Boolean(hostState.droneRc) ||
    Boolean(hostState.szjActive) ||
    Boolean(hostState.knockdown) ||
    (pauseInPhoto && hostState.photo)
  session.setPaused(shouldPause, 'host')
  if (stowedForRide) return 'stowed'
  return shouldPause ? 'paused' : 'active'
}

export function attachHoldHostGuards(
  session: DrinkHoldSession,
  opts?: { pauseOnAboard?: boolean; pauseInPhoto?: boolean },
): { sync: () => 'stowed' | 'paused' | 'active'; dispose: () => void } {
  const body = typeof document !== 'undefined' ? document.body : null
  const sync = () => evaluateHoldHostAction(session, readHoldHostState(body), opts)
  sync()

  let observer: MutationObserver | null = null
  if (body && typeof MutationObserver !== 'undefined') {
    observer = new MutationObserver(() => {
      sync()
    })
    observer.observe(body, {
      attributes: true,
      attributeFilter: [
        'data-aboard',
        'data-photo',
        'data-home',
        'data-shop-open',
        'data-drinks-ui-open',
        'data-drone',
        'data-szj-active',
        'data-szj-indoor',
        'data-td-knockdown',
      ],
    })
  }
  return {
    sync,
    dispose() {
      observer?.disconnect()
      observer = null
      session.setPaused(false, 'host')
    },
  }
}

export interface DrinkHoldHudOptions {
  container?: HTMLElement
  session: DrinkHoldSession
  hotkey?: string
  keyLabel?: string
  pauseOnAboard?: boolean
  pauseInPhoto?: boolean
  strawAudio?: DrinkStrawAudioController | null
  /** @deprecated 长按连续喝不再逐口回调（吸管音效由 straw-audio 接管）；保留仅为兼容宿主旧接线 */
  onSip?: () => void
  onSipStart?: () => void
  onSipStop?: () => void
  onDiscard?: () => void
}

export interface DrinkHoldHudController {
  readonly root: HTMLElement
  readonly hotkey: string
  readonly audio: DrinkStrawAudioController | null
  syncHostState(): void
  dispose(): void
}

/**
 * 连续能量条手捧饮品 HUD：
 * - 长按「按住喝 / KeyI」连续消耗能量与杯内液面并播放吸管吸吮声；松手即刻暂停
 * - 山水印墨青匾（drink-action.css）：名 + 余量 + 刻度尺 + 主键「按住喝」+「收起」，无标语、无渐变、无 emoji；
 *   主键四态由 data-phase（idle / priming / drawing / low / empty）+ data-low + is-drinking 驱动，DOM 结构即钩子，勿增删节点
 */
export function mountDrinkHoldHud(opts: DrinkHoldHudOptions): DrinkHoldHudController {
  const host = opts.container ?? document.body
  const hotkey = opts.hotkey ?? DRINK_SIP_HOTKEY
  const keyLabel = opts.keyLabel ?? (hotkey === DRINK_SIP_HOTKEY ? DRINK_SIP_KEY_LABEL : hotkey.replace(/^Key/, ''))
  const ownsAudio = opts.strawAudio === undefined
  const strawAudio = opts.strawAudio === null ? null : opts.strawAudio ?? createDrinkStrawAudio()

  const root = document.createElement('div')
  root.className = 'drinks-hold-hud'
  root.hidden = true
  root.setAttribute('role', 'region')
  root.setAttribute('aria-label', '手持饮品')
  root.dataset.hotkey = hotkey
  root.innerHTML = `
    <div class="drinks-hold-meta">
      <div class="drinks-hold-row">
        <span class="drinks-hold-name" data-drinks-hold-name></span>
        <span class="drinks-hold-sips" data-drinks-hold-sips>100%</span>
      </div>
      <div class="drinks-hold-meter" role="progressbar" aria-label="饮品余量" aria-valuemin="0" aria-valuemax="100" aria-valuenow="100" data-drinks-hold-meter>
        <i class="drinks-hold-meter-fill" data-drinks-hold-fill></i>
      </div>
    </div>
    <button type="button" class="drinks-hold-btn drinks-hold-btn--primary" data-drinks-action="sip" aria-keyshortcuts="${hotkey}">按住喝<kbd class="drinks-hold-key" aria-hidden="true">${keyLabel}</kbd></button>
    <button type="button" class="drinks-hold-btn" data-drinks-action="discard" aria-label="收起饮品">收起</button>
  `
  host.append(root)

  const nameEl = root.querySelector<HTMLElement>('[data-drinks-hold-name]')!
  const pctEl = root.querySelector<HTMLElement>('[data-drinks-hold-sips]')!
  const meterEl = root.querySelector<HTMLElement>('[data-drinks-hold-meter]')!
  const fillEl = root.querySelector<HTMLElement>('[data-drinks-hold-fill]')!
  const sipBtn = root.querySelector<HTMLButtonElement>('[data-drinks-action="sip"]')!
  const discardBtn = root.querySelector<HTMLButtonElement>('[data-drinks-action="discard"]')!

  let holdPointerActive = false
  let holdKeyActive = false
  let lastOrderTag = ''
  let pokedForCup = false
  let prevState: DrinkHoldState = 'idle'
  let wasDrinkingAudio = false
  let lastBtnHtml = ''
  let lastBtnLabel = ''
  // 喝空 / 上车暂停时 HUD 会在手指仍按着时隐藏，松手产生的 click 会落到下层的「进店」等按钮（点穿）。
  // 记住按住喝的指针，它在任何位置松开都吞掉紧随的一次 click。
  let holdPointerId: number | null = null
  let cancelClickSwallow: (() => void) | null = null

  const startHoldDrink = () => {
    const snapBefore = opts.session.getSnapshot()
    if (!snapBefore.active || snapBefore.paused) return
    strawAudio?.unlock()
    if (!pokedForCup && snapBefore.energy >= 0.99) {
      pokedForCup = true
      strawAudio?.triggerStrawPoke()
    }
    const res = opts.session.startDrinking()
    if (res.ok) {
      opts.onSipStart?.()
    }
  }

  const stopHoldDrink = () => {
    holdPointerActive = false
    holdKeyActive = false
    if (opts.session.stopDrinking()) {
      opts.onSipStop?.()
    }
  }

  const triggerDiscard = () => {
    stopHoldDrink()
    if (opts.onDiscard) opts.onDiscard()
    else opts.session.discard()
  }

  for (const btn of [sipBtn, discardBtn]) {
    btn.addEventListener('pointerdown', e => e.preventDefault())
  }

  const swallowFollowingClick = () => {
    cancelClickSwallow?.()
    let timer: ReturnType<typeof setTimeout> | undefined
    const swallow = (event: Event) => {
      event.preventDefault()
      event.stopPropagation()
      event.stopImmediatePropagation?.()
      cleanup()
    }
    const cleanup = () => {
      window.removeEventListener('click', swallow, true)
      clearTimeout(timer)
      if (cancelClickSwallow === cleanup) cancelClickSwallow = null
    }
    window.addEventListener('click', swallow, true)
    timer = setTimeout(cleanup, DRINK_HOLD_CLICK_SWALLOW_MS)
    cancelClickSwallow = cleanup
  }

  const onWindowPointerEnd = (event: PointerEvent) => {
    if (holdPointerId === null || event.pointerId !== holdPointerId) return
    holdPointerId = null
    if (event.type === 'pointerup') swallowFollowingClick()
  }

  sipBtn.addEventListener('pointerdown', e => {
    if (e.button !== 0 && e.pointerType === 'mouse') return
    holdPointerActive = true
    holdPointerId = e.pointerId
    try {
      sipBtn.setPointerCapture?.(e.pointerId)
    } catch {
      // ignore synthetic pointer events
    }
    startHoldDrink()
  })

  const onPointerRelease = () => {
    if (!holdPointerActive) return
    stopHoldDrink()
  }
  sipBtn.addEventListener('pointerup', onPointerRelease)
  sipBtn.addEventListener('pointercancel', onPointerRelease)
  sipBtn.addEventListener('lostpointercapture', onPointerRelease)
  discardBtn.addEventListener('click', triggerDiscard)

  const guards = attachHoldHostGuards(opts.session, {
    pauseOnAboard: opts.pauseOnAboard,
    pauseInPhoto: opts.pauseInPhoto,
  })

  const onKeyDown = (event: KeyboardEvent) => {
    // macOS 按住 Cmd 期间不派发其他键的 keyup：按住 I 时一碰修饰键就先停，避免卡在持续喝
    if ((event.altKey || event.ctrlKey || event.metaKey) && holdKeyActive) stopHoldDrink()
    if (event.repeat || event.altKey || event.ctrlKey || event.metaKey) return
    const target = event.target as HTMLElement | null
    if (target && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))) return
    if (event.code !== hotkey) return
    const snap = opts.session.getSnapshot()
    if (!snap.active || snap.paused) return
    const hostState = readHoldHostState(document.body)
    if (
      hostState.aboard ||
      hostState.photo ||
      hostState.home ||
      hostState.shopOpen ||
      hostState.drinksUiOpen ||
      hostState.droneRc ||
      hostState.szjActive ||
      hostState.knockdown
    ) {
      return
    }
    holdKeyActive = true
    startHoldDrink()
  }

  const onKeyUp = (event: KeyboardEvent) => {
    if (event.code !== hotkey || !holdKeyActive) return
    stopHoldDrink()
  }

  const onWindowBlur = () => {
    if (holdPointerActive || holdKeyActive || opts.session.getSnapshot().drinking) {
      stopHoldDrink()
    }
  }

  const onVisibilityChange = () => {
    if (document.hidden) onWindowBlur()
  }

  window.addEventListener('keydown', onKeyDown)
  window.addEventListener('keyup', onKeyUp)
  window.addEventListener('blur', onWindowBlur)
  window.addEventListener('pointerup', onWindowPointerEnd, true)
  window.addEventListener('pointercancel', onWindowPointerEnd, true)
  document.addEventListener?.('visibilitychange', onVisibilityChange)

  const off = opts.session.onChange(snap => {
    const orderTag = `${snap.drink?.id ?? ''}:${snap.orderId ?? ''}`
    if (orderTag !== lastOrderTag) {
      lastOrderTag = orderTag
      pokedForCup = snap.energy < 0.99
      if (snap.energy > 0.9) {
        strawAudio?.setDrinking(false, 1)
        wasDrinkingAudio = false
      }
    }

    if (snap.drinking) {
      strawAudio?.setDrinking(true, snap.energy)
      wasDrinkingAudio = true
    } else {
      if (wasDrinkingAudio) {
        strawAudio?.setDrinking(false, snap.energy)
        wasDrinkingAudio = false
      }
      if (prevState !== 'finishing' && snap.state === 'finishing') {
        strawAudio?.triggerComplete()
      }
    }
    prevState = snap.state

    const show = snap.active && !snap.paused
    root.hidden = !show
    if (show) document.body.dataset.drinksHold = '1'
    else {
      delete document.body.dataset.drinksHold
      delete root.dataset.phase
      delete root.dataset.low
    }

    if (!show || !snap.drink) return
    const isPriming = snap.drinking && snap.energy > 0.002 && snap.sipProgress < 0.76
    const isLow = snap.energy > 0 && snap.energy <= DRINK_LOW_ENERGY_THRESHOLD
    root.dataset.phase =
      snap.state === 'finishing'
        ? 'empty'
        : snap.drinking
          ? isPriming
            ? 'priming'
            : isLow
              ? 'low'
              : 'drawing'
          : 'idle'
    if (isLow) root.dataset.low = '1'
    else delete root.dataset.low

    nameEl.textContent = snap.drink.name
    pctEl.textContent = `${snap.energyPct}%`
    meterEl.setAttribute('aria-valuenow', String(snap.energyPct))
    if (fillEl.style) {
      fillEl.style.transform = `scaleX(${snap.energy.toFixed(4)})`
    }
    root.classList.toggle('is-drinking', snap.drinking)
    sipBtn.disabled = snap.state === 'finishing'
    sipBtn.setAttribute('aria-pressed', String(snap.drinking))
    const btnText =
      snap.state === 'finishing'
        ? '喝完'
        : snap.drinking
          ? isPriming
            ? '起吸'
            : '饮用中'
          : '按住喝'
    // 每帧都会 onChange：文案没变就不重写 DOM，避免按住期间按钮子节点被反复替换
    const btnHtml = `${btnText}<kbd class="drinks-hold-key" aria-hidden="true">${keyLabel}</kbd>`
    if (btnHtml !== lastBtnHtml) {
      lastBtnHtml = btnHtml
      sipBtn.innerHTML = btnHtml
    }
    const btnLabel = `${snap.drink.name}，余 ${snap.energyPct}%，按住${keyLabel}或按钮持续喝`
    if (btnLabel !== lastBtnLabel) {
      lastBtnLabel = btnLabel
      sipBtn.setAttribute('aria-label', btnLabel)
    }
  })

  return {
    root,
    hotkey,
    audio: strawAudio,
    syncHostState: () => {
      guards.sync()
    },
    dispose() {
      stopHoldDrink()
      off()
      guards.dispose()
      if (ownsAudio) strawAudio?.dispose()
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('keyup', onKeyUp)
      window.removeEventListener('blur', onWindowBlur)
      window.removeEventListener('pointerup', onWindowPointerEnd, true)
      window.removeEventListener('pointercancel', onWindowPointerEnd, true)
      cancelClickSwallow?.()
      document.removeEventListener?.('visibilitychange', onVisibilityChange)
      delete document.body.dataset.drinksHold
      root.remove()
    },
  }
}

export interface DrinkHoldVisualAdapter {
  bindWalker(walker: Walker | null | undefined, figure?: THREE.Object3D | null): void
  step(dtSec: number): boolean
  dispose(): void
}

export type DrinkCupGripDimensions = Pick<
  DrinkCupDimensions,
  'heightM' | 'topRadiusM' | 'bottomRadiusM' | 'sleeveCenterY' | 'sleeveHeightM' | 'gripYOffsetM'
>

const PALM_SURFACE_REF_X = 0.0215
const GRIP_PALM_CLEARANCE_M = 0.005
const GRIP_Z_BASE_M = -0.006
const GRIP_REF_RADIUS_M = 0.0365
const GRIP_FINGER_SPECS: readonly {
  readonly finger: 'index' | 'middle' | 'ring' | 'pinky'
  readonly yOffsetFromPalm: number
  readonly baseBends: readonly [number, number, number]
  readonly radiusGain: number
  readonly splay: number
}[] = [
  // 自然 C 形环握杯壁：近节(_01)顺杯侧切线展开，中/远节(_02/_03)沿杯套前弧弯曲 73°–99°，全 10 款零穿模
  { finger: 'index', yOffsetFromPalm: 0.03, baseBends: [0.136, 0.527, 0.612], radiusGain: 14, splay: -0.02 },
  { finger: 'middle', yOffsetFromPalm: 0.013, baseBends: [0.184, 0.713, 0.828], radiusGain: 14, splay: 0 },
  { finger: 'ring', yOffsetFromPalm: -0.005, baseBends: [0.184, 0.713, 0.828], radiusGain: 22, splay: 0.015 },
  { finger: 'pinky', yOffsetFromPalm: -0.023, baseBends: [0.152, 0.589, 0.684], radiusGain: 22, splay: 0.03 },
]

/** 含杯套外径的杯体任意高度截面半径（m） */
export function sampleCupOuterRadiusAtY(dim: DrinkCupGripDimensions, y: number): number {
  const frac = clamp01(dim.heightM > 1e-4 ? y / dim.heightM : 0.5)
  let r = lerp(dim.bottomRadiusM, dim.topRadiusM, frac)
  if (Math.abs(y - dim.sleeveCenterY) <= dim.sleeveHeightM * 0.5) {
    r *= 1.016
  }
  return r
}

/**
 * 面向 IDOK-601 16.53 cm 统一平滑手模的圆锥杯自适应挂点（位于 `attach_hand_r` 局部坐标系）：
 * 将杯身稳落入掌心与虎口窝，使四指中/远节沿杯套前弧自然 C 形包覆，兼顾 280ml 圣代碗至 700ml 高杯零穿模。
 */
export function computeDrinkCupGripOffset(dim: DrinkCupGripDimensions): { x: number; y: number; z: number } {
  const pivotY = -Math.min(0.06, dim.heightM * 0.43) + dim.gripYOffsetM * 0.35
  const palmY = -pivotY
  const rPalm = sampleCupOuterRadiusAtY(dim, palmY)
  const x = -(rPalm - PALM_SURFACE_REF_X + GRIP_PALM_CLEARANCE_M)
  const z = GRIP_Z_BASE_M - (rPalm - GRIP_REF_RADIUS_M) * 0.25
  return { x, y: pivotY, z }
}

interface BakedFingerPose {
  readonly bone: THREE.Object3D
  readonly target: THREE.Quaternion
  readonly saved: THREE.Quaternion
  hasSaved: boolean
}

interface HandBindCache {
  readonly figure: THREE.Object3D
  readonly handBone: THREE.Object3D | null
  readonly bindPos: Map<string, THREE.Vector3>
  readonly bindRot: Map<string, THREE.Quaternion>
}

function extractHandBindCache(figure: THREE.Object3D): HandBindCache {
  const bindPos = new Map<string, THREE.Vector3>()
  const bindRot = new Map<string, THREE.Quaternion>()
  const invMat = new THREE.Matrix4()
  const rotMat = new THREE.Matrix4()
  let found = false
  figure.traverse(node => {
    if (found || !(node instanceof THREE.SkinnedMesh) || !node.skeleton) return
    found = true
    node.skeleton.bones.forEach((b, i) => {
      const inv = node.skeleton.boneInverses[i]
      if (!inv) return
      invMat.copy(inv).invert()
      bindPos.set(b.name, new THREE.Vector3().setFromMatrixPosition(invMat))
      rotMat.extractRotation(invMat)
      bindRot.set(b.name, new THREE.Quaternion().setFromRotationMatrix(rotMat))
    })
  })
  return {
    figure,
    handBone: figure.getObjectByName('hand_r') ?? null,
    bindPos,
    bindRot,
  }
}

/**
 * 烘焙期工具：基于 IDOK-601 绑定空间生成右手 15 根指骨的绝对本地握杯目标四元数。
 * - 遵守 IDOK-601 红线 #1：`thumb_01_r` 相对绑定段偏角约 12.9°（严格 <= 35°），绝不拧塌大鱼际
 * - 遵守 IDOK-601 红线 #2：四指总卷曲约 73°–116.9°（严格 <= 240°），按锥形杯壁各高度半径自适应 C 形环抱
 * - 彻底替换旧的局部叠乘逻辑，避免与 `cameraHoldLayer` 叠加造成手指穿杯
 */
export function bakeDrinkHandFingerPose(
  figure: THREE.Object3D,
  dim: DrinkCupGripDimensions,
  cache?: HandBindCache,
): { entries: BakedFingerPose[]; maxThumb01Deg: number; maxFingerCurlDeg: number } {
  const bind = cache ?? extractHandBindCache(figure)
  const entries: BakedFingerPose[] = []
  let maxThumb01Deg = 0
  let maxFingerCurlDeg = 0
  if (!bind.bindRot.get('hand_r')) {
    return { entries, maxThumb01Deg, maxFingerCurlDeg }
  }

  const grip = computeDrinkCupGripOffset(dim)
  const palmY = -grip.y
  const identity = new THREE.Quaternion()
  const axisZ = new THREE.Vector3(0, 0, 1)
  const axisY = new THREE.Vector3(0, 1, 0)

  const pushJoint = (name: string, parentName: string, delta: THREE.Quaternion, parentDelta: THREE.Quaternion) => {
    const bone = figure.getObjectByName(name)
    const childB = bind.bindRot.get(name)
    const parentB = bind.bindRot.get(parentName)
    if (!bone || !childB || !parentB) return
    const target = parentB
      .clone()
      .invert()
      .multiply(parentDelta.clone().invert())
      .multiply(delta)
      .multiply(childB)
    entries.push({ bone, target, saved: bone.quaternion.clone(), hasSaved: false })
  }

  for (const fSpec of GRIP_FINGER_SPECS) {
    const yEst = Math.min(dim.heightM, Math.max(0.01, palmY + fSpec.yOffsetFromPalm))
    const rDelta = GRIP_REF_RADIUS_M - sampleCupOuterRadiusAtY(dim, yEst)
    let parentDelta = identity.clone()
    let parentName = 'hand_r'
    let totalRad = 0
    for (let i = 1; i <= 3; i++) {
      const name = `${fSpec.finger}_0${i}_r`
      const g = i === 1 ? fSpec.radiusGain * 0.35 : fSpec.radiusGain
      const bend = THREE.MathUtils.clamp(fSpec.baseBends[i - 1]! + rDelta * g, 0.02, 1.25)
      totalRad += bend
      const turn = new THREE.Quaternion().setFromAxisAngle(axisZ, bend)
      if (i === 1 && fSpec.splay !== 0) {
        turn.premultiply(new THREE.Quaternion().setFromAxisAngle(axisY, fSpec.splay))
      }
      const delta = parentDelta.clone().multiply(turn)
      pushJoint(name, parentName, delta, parentDelta)
      parentDelta = delta
      parentName = name
    }
    maxFingerCurlDeg = Math.max(maxFingerCurlDeg, THREE.MathUtils.radToDeg(totalRad))
  }

  const t1 = bind.bindPos.get('thumb_01_r')
  const t2 = bind.bindPos.get('thumb_02_r')
  const t3 = bind.bindPos.get('thumb_03_r')
  const t4 = bind.bindPos.get('thumb_04_leaf_r')
  if (t1 && t2 && t3 && t4) {
    const rThumb = sampleCupOuterRadiusAtY(dim, Math.min(dim.heightM * 0.88, palmY + 0.032))
    const wide = rThumb - 0.0375
    const seg1 = t2.clone().sub(t1).normalize()
    const goal1 = new THREE.Vector3(-0.62, -0.32, 0.78 + wide * 5).normalize()
    const d1 = new THREE.Quaternion().setFromUnitVectors(seg1, goal1)
    maxThumb01Deg = THREE.MathUtils.radToDeg(seg1.angleTo(goal1))
    pushJoint('thumb_01_r', 'hand_r', d1, identity)

    const seg2 = t3.clone().sub(t2).applyQuaternion(d1).normalize()
    const goal2 = new THREE.Vector3(-0.74, -0.52, 1.38 + wide * 10).normalize()
    const d2 = new THREE.Quaternion().setFromUnitVectors(seg2, goal2).multiply(d1)
    pushJoint('thumb_02_r', 'thumb_01_r', d2, d1)

    const seg3 = t4.clone().sub(t3).applyQuaternion(d2).normalize()
    const goal3 = new THREE.Vector3(-0.68, -0.46, 1.2 + wide * 11).normalize()
    const d3 = new THREE.Quaternion().setFromUnitVectors(seg3, goal3).multiply(d2)
    pushJoint('thumb_03_r', 'thumb_02_r', d3, d2)
  }

  return { entries, maxThumb01Deg, maxFingerCurlDeg }
}

/**
 * 3D 右手捧杯与连续啜饮同步动画：
 * - 液面与浮冰随 `DrinkHoldSession` 连续能量条同步下降
 * - 复用 `walker.handAnchor()` + `walker.setCameraHold(true, { aim })` 平滑抬手与松手复位
 * - 对齐 IDOK-601 16.53 cm 新手模：按饮品锥度自适应挂点与烘焙指骨目标四元数，60fps 零每帧分配且全周期零穿模
 */
export function createDrinkHoldVisual(
  session: DrinkHoldSession,
  masterSkin: DrinksMasterSkin = DEFAULT_MASTER_DRINKS_SKIN,
): DrinkHoldVisualAdapter {
  let cup: DrinkCupVisual | null = null
  let currentWalker: Walker | null = null
  let currentFigure: THREE.Object3D | null = null
  let bindCache: HandBindCache | null = null
  let bakedFingers: BakedFingerPose[] = []
  let bakedDrinkKey = ''
  let lastDrinkId: string | null = null
  let holdingPoseEngaged = false

  // 零每帧分配暂存四元数，用于喝水时手腕连同五指与杯体刚性微倾（避免杯体相对手指偏转穿模）
  const wristSipAxis = new THREE.Vector3(0, 0, 1)
  const wristSipQuat = new THREE.Quaternion()
  const wristSavedQuat = new THREE.Quaternion()
  const wristLastAppliedQuat = new THREE.Quaternion()
  let hasWristSaved = false
  let wristTiltApplied = false

  function quatNearlyEqual(a: THREE.Quaternion, b: THREE.Quaternion): boolean {
    return Math.abs(a.dot(b)) > 0.999999
  }

  function restoreFingers(): void {
    for (const entry of bakedFingers) {
      if (entry.hasSaved) {
        entry.bone.quaternion.copy(entry.saved)
        entry.hasSaved = false
      }
    }
    if (wristTiltApplied && hasWristSaved && bindCache?.handBone) {
      bindCache.handBone.quaternion.copy(wristSavedQuat)
    }
    hasWristSaved = false
    wristTiltApplied = false
  }

  function ensureBakedFingers(drinkId: string, dim: DrinkCupDimensions): void {
    if (!currentFigure) {
      bakedFingers = []
      bakedDrinkKey = ''
      return
    }
    if (!bindCache || bindCache.figure !== currentFigure) {
      bindCache = extractHandBindCache(currentFigure)
      bakedDrinkKey = ''
    }
    if (bakedDrinkKey === drinkId) return
    restoreFingers()
    bakedFingers = bakeDrinkHandFingerPose(currentFigure, dim, bindCache).entries
    bakedDrinkKey = drinkId
  }

  function applyBakedGripAndSipTilt(sipProgress: number): void {
    if (bakedFingers.length > 0) {
      for (const entry of bakedFingers) {
        // 每帧若外部（动画/cameraHoldLayer）已写入最新指骨姿态，即刷新 saved，消除松手时跳回首帧旧姿态的 1 帧抖动
        if (!entry.hasSaved || !quatNearlyEqual(entry.bone.quaternion, entry.target)) {
          entry.saved.copy(entry.bone.quaternion)
          entry.hasSaved = true
        }
        entry.bone.quaternion.copy(entry.target)
      }
    }
    const handBone = bindCache?.handBone ?? null
    if (handBone) {
      // 若上一帧施加的倾斜未被外部骨骼更新覆盖（例如动画暂停或缺少 spine_02），先还原再重算，杜绝倾斜逐帧叠加
      if (wristTiltApplied && hasWristSaved && quatNearlyEqual(handBone.quaternion, wristLastAppliedQuat)) {
        handBone.quaternion.copy(wristSavedQuat)
      }
      if (sipProgress > 1e-3) {
        wristSavedQuat.copy(handBone.quaternion)
        hasWristSaved = true
        // 手腕携五指与杯子刚性一体轻倾 <= 12.6°（远低于 45° 腕弯红线），保证吸饮过程 0 穿模
        wristSipQuat.setFromAxisAngle(wristSipAxis, sipProgress * 0.22)
        handBone.quaternion.multiply(wristSipQuat)
        wristLastAppliedQuat.copy(handBone.quaternion)
        wristTiltApplied = true
      } else {
        hasWristSaved = false
        wristTiltApplied = false
      }
    } else {
      hasWristSaved = false
      wristTiltApplied = false
    }
  }

  function releaseHoldPose(): void {
    restoreFingers()
    if (holdingPoseEngaged) {
      currentWalker?.setCameraHold?.(false)
      holdingPoseEngaged = false
    }
    if (cup) {
      cup.group.removeFromParent()
    }
  }

  return {
    bindWalker(walker, figure) {
      if (currentWalker !== (walker ?? null)) {
        releaseHoldPose()
        currentWalker = walker ?? null
      }
      const nextFigure = figure ?? null
      if (currentFigure !== nextFigure) {
        restoreFingers()
        currentFigure = nextFigure
        bindCache = null
        bakedFingers = []
        bakedDrinkKey = ''
      }
    },

    step(dtSec) {
      if (typeof document !== 'undefined' && document.body) {
        evaluateHoldHostAction(session, readHoldHostState(document.body))
      }
      const anchor = currentWalker?.handAnchor?.() ?? null
      // 手里换成相机时杯子收起，同时暂停喝（否则 HUD 仍可长按喝一杯看不见的饮品）
      const hasCameraMounted = Boolean(anchor?.children.some(child => /^camera-/.test(child.name)))
      session.setPaused(hasCameraMounted, 'camera')
      const finishedNow = session.step(dtSec)
      const snap = session.getSnapshot()

      if (!snap.active || snap.paused || !snap.drink) {
        releaseHoldPose()
        return finishedNow
      }

      if (!anchor) return finishedNow

      if (!cup) {
        cup = createDrinkCupModel(masterSkin, { mountMode: 'held' })
      }
      if (lastDrinkId !== snap.drink.id) {
        cup.setDrink(snap.drink)
        const dim = cup.getDimensions()
        const off = computeDrinkCupGripOffset(dim)
        cup.setGripOffset(off.x, off.y, off.z)
        lastDrinkId = snap.drink.id
      }
      if (cup.group.parent !== anchor) {
        anchor.add(cup.group)
      }

      const dim = cup.getDimensions()
      ensureBakedFingers(snap.drink.id, dim)

      cup.setFillRatio(snap.fillRatio)
      // 有真实角色手腕骨骼时，吸饮倾斜由手腕连同五指与杯体刚性一体完成（0穿模）；无骨骼 mock 时保留杯体倾斜兼容
      if (bindCache?.handBone) {
        cup.setSipTilt(0)
      } else {
        cup.setSipTilt(snap.sipProgress)
      }

      const s = snap.sipProgress
      currentWalker?.setCameraHold?.(true, {
        aim: {
          forward: lerp(HOLD_AIM_REST.forward, HOLD_AIM_SIP.forward, s),
          up: lerp(HOLD_AIM_REST.up, HOLD_AIM_SIP.up, s),
          side: lerp(HOLD_AIM_REST.side, HOLD_AIM_SIP.side, s),
        },
      })
      holdingPoseEngaged = true
      applyBakedGripAndSipTilt(s)
      return finishedNow
    },

    dispose() {
      releaseHoldPose()
      cup?.dispose()
      cup = null
      currentWalker = null
      currentFigure = null
      bindCache = null
      bakedFingers = []
      bakedDrinkKey = ''
      lastDrinkId = null
    },
  }
}
