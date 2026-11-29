import {
  DEFAULT_DRINKS_SKIN,
  getDrinkById,
  type DrinkCatalogItem,
  type DrinkCustomization,
  type DrinksShopSkinConfig,
} from '../menu/menu.ts'
import type { DrinkHoldSession, DrinkHoldStorageLike } from '../hold/hold-controller.ts'
import type { CollectPlayerOrderResult, DrinksSim, OrderSnapshot } from '../sim/types.ts'

export const DRINK_PENDING_ORDERS_STORAGE_KEY = 'glol.drinks.pending.v1'

export interface PersistedPendingDrinkOrder {
  orderId: string
  orderKey: string
  ticketNo: string
  itemId: string
  itemName: string
  quantity: number
  customization: DrinkCustomization
  placedAtMs: number
}

export function resolveDrinksUiStorage(opt: DrinkHoldStorageLike | null | undefined): DrinkHoldStorageLike | null {
  if (opt === null) return null
  if (opt !== undefined) return opt
  try {
    if (typeof globalThis !== 'undefined' && 'localStorage' in globalThis && globalThis.localStorage) {
      return globalThis.localStorage
    }
  } catch {
    // 隐私模式禁用 storage 时静默退回纯内存
  }
  return null
}

export function loadPendingDrinkOrders(storage: DrinkHoldStorageLike | null): PersistedPendingDrinkOrder[] {
  if (!storage) return []
  try {
    const raw = storage.getItem(DRINK_PENDING_ORDERS_STORAGE_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed.filter(
      (x): x is PersistedPendingDrinkOrder =>
        Boolean(x) &&
        typeof x.orderKey === 'string' &&
        typeof x.itemId === 'string' &&
        Number.isSafeInteger(x.quantity) &&
        x.quantity >= 1,
    )
  } catch {
    return []
  }
}

export function savePendingDrinkOrder(
  storage: DrinkHoldStorageLike | null,
  record: PersistedPendingDrinkOrder,
): void {
  if (!storage) return
  try {
    const list = loadPendingDrinkOrders(storage).filter(x => x.orderKey !== record.orderKey)
    list.push(record)
    storage.setItem(DRINK_PENDING_ORDERS_STORAGE_KEY, JSON.stringify(list.slice(-8)))
  } catch {
    // ignore storage quota errors
  }
}

export function removePendingDrinkOrder(storage: DrinkHoldStorageLike | null, orderIdOrKey: string): void {
  if (!storage || !orderIdOrKey) return
  try {
    const next = loadPendingDrinkOrders(storage).filter(
      x => x.orderId !== orderIdOrKey && x.orderKey !== orderIdOrKey,
    )
    if (next.length === 0) storage.removeItem(DRINK_PENDING_ORDERS_STORAGE_KEY)
    else storage.setItem(DRINK_PENDING_ORDERS_STORAGE_KEY, JSON.stringify(next))
  } catch {
    // ignore
  }
}

export type DrinksPickupSimLike = Pick<DrinksSim, 'getSnapshot' | 'collectPlayerOrder' | 'getOrder'> &
  Partial<Pick<DrinksSim, 'placePlayerOrder'>>

export interface DrinksPickupHudOptions {
  sim: DrinksPickupSimLike
  holdSession?: DrinkHoldSession
  storage?: DrinkHoldStorageLike | null
  skin?: DrinksShopSkinConfig
  container?: HTMLElement
  onOpenOrder?: () => void
  onCollected?: (order: OrderSnapshot, item: DrinkCatalogItem) => void
}

export interface DrinksPickupHudController {
  readonly root: HTMLElement
  /** `role="status"` + `aria-live="polite"` 播报节点（视觉隐藏，与匾同级挂载） */
  readonly live: HTMLElement
  setVisible(visible: boolean): void
  rememberCustomization(orderIdOrKey: string, custom: DrinkCustomization): void
  restorePendingOrders(): number
  collectOrder(orderIdOrKey: string): CollectPlayerOrderResult
  sync(): void
  dispose(): void
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

/** 属性选择器里的值：只保留订单 id / 动作名会用到的安全字符，杜绝选择器注入 */
function attrSelectorValue(value: string): string {
  return value.replace(/[^a-zA-Z0-9_:.-]/g, '')
}

const ACTIVE_STATUSES = new Set<OrderSnapshot['status']>(['queued', 'preparing', 'ready_for_pickup'])
/** 叫号区每列最多几个号（只显示号码，不显示他人品名） */
const CALL_LIST_LIMIT = 3

interface FocusLike {
  focus?: (opts?: { preventScroll?: boolean }) => void
  getAttribute?: (name: string) => string | null
  contains?: (other: unknown) => boolean
  parentNode?: unknown
  parent?: unknown
}

function isInside(root: FocusLike, el: FocusLike | null): boolean {
  if (!el || (el as unknown) === root) return false
  if (typeof root.contains === 'function') return root.contains(el)
  let cur = (el.parentNode ?? el.parent) as FocusLike | null | undefined
  while (cur) {
    if (cur === root) return true
    cur = (cur.parentNode ?? cur.parent) as FocusLike | null | undefined
  }
  return false
}

/** 我的单排序：可取的在前（按出杯先后），其余按下单先后——进度跳动不换行序 */
function compareMyOrders(a: OrderSnapshot, b: OrderSnapshot): number {
  const ar = a.status === 'ready_for_pickup' ? 0 : 1
  const br = b.status === 'ready_for_pickup' ? 0 : 1
  if (ar !== br) return ar - br
  if (ar === 0) return (a.readyAtSec ?? 0) - (b.readyAtSec ?? 0)
  return a.createdAtSec - b.createdAtSec
}

/**
 * 王城饮品店叫号与取餐（山水印 · 匾 / 印 / 签，docs/ui.md S2）：
 * - 一块墨青匾（`::after` 单道内衬印框），匾内零分隔线；营业中不报计数，打烊只写「打烊」
 * - 叫号区只列号码（不露他人品名），没内容的列 / 整区直接不渲染，不留「—」占位
 * - 取杯键是宣纸签，首张可取单底边一道朱砂线（整块朱印留给 [F]）
 * - 玩家单首次可取时经 `aria-live="polite"` 只播报一次；重绘前后保存 / 恢复键盘焦点
 * - 支持页面刷新恢复未取走的已付款取餐单（`glol.drinks.pending.v1`）
 */
export function mountDrinksPickupHud(opts: DrinksPickupHudOptions): DrinksPickupHudController {
  const skin = opts.skin ?? DEFAULT_DRINKS_SKIN
  const host = opts.container ?? document.body
  const storage = resolveDrinksUiStorage(opts.storage)

  const root = document.createElement('aside')
  root.className = 'drinks-panel drinks-pickup-hud'
  root.setAttribute('aria-label', `${skin.shortName}叫号台`)
  root.hidden = false
  host.append(root)

  // 播报节点与匾分开挂：匾每次 innerHTML 重绘都不会把播报区一起重建（否则读屏会漏报或重报）
  const live = document.createElement('p')
  live.className = 'drinks-pickup-live'
  live.setAttribute('role', 'status')
  live.setAttribute('aria-live', 'polite')
  live.setAttribute('aria-atomic', 'true')
  host.append(live)

  const playerCustomMap = new Map<string, DrinkCustomization>()
  const announcedReady = new Set<string>()
  let visibleFlag = true
  let lastRenderKey = ''

  /** 首次变为可取的玩家单：只播一次（隐藏期间变好的，等匾重新出现时补播一次） */
  function announceNewlyReady(myOrders: readonly OrderSnapshot[]): void {
    const liveIds = new Set(myOrders.map(o => o.id))
    for (const id of announcedReady) {
      if (!liveIds.has(id)) announcedReady.delete(id)
    }
    const fresh = myOrders.filter(o => o.status === 'ready_for_pickup' && !announcedReady.has(o.id))
    if (fresh.length === 0) return
    for (const o of fresh) announcedReady.add(o.id)
    live.textContent = fresh
      .map(o => `${o.ticketNo} ${o.itemName}${o.quantity > 1 ? ` ×${o.quantity}` : ''} 好了，请取杯`)
      .join('；')
  }

  function captureFocus(): { selector: string; collect: boolean } | null {
    if (typeof document === 'undefined') return null
    const active = (document as { activeElement?: unknown }).activeElement as FocusLike | null | undefined
    if (!active || !isInside(root as unknown as FocusLike, active)) return null
    const collectId = active.getAttribute?.('data-drinks-collect')
    if (collectId) return { selector: `[data-drinks-collect="${attrSelectorValue(collectId)}"]`, collect: true }
    const action = active.getAttribute?.('data-drinks-action')
    if (action) return { selector: `[data-drinks-action="${attrSelectorValue(action)}"]`, collect: false }
    return null
  }

  function restoreFocus(saved: { selector: string; collect: boolean } | null): void {
    if (!saved) return
    let target = root.querySelector(saved.selector) as FocusLike | null
    // 刚取走的那张键已消失：焦点落到下一张可取单，没有就回到「点单」，不掉回 body
    if (!target && saved.collect) {
      target = (root.querySelector('[data-drinks-collect]') ??
        root.querySelector('[data-drinks-action="open-order"]')) as FocusLike | null
    }
    target?.focus?.({ preventScroll: true })
  }

  function restorePendingOrders(): number {
    const records = loadPendingDrinkOrders(storage)
    let restoredCount = 0
    for (const rec of records) {
      playerCustomMap.set(rec.orderKey, rec.customization)
      playerCustomMap.set(rec.orderId, rec.customization)
      const existing = opts.sim.getOrder(rec.orderKey) ?? opts.sim.getOrder(rec.orderId)
      if (existing) {
        if (
          existing.status === 'queued' ||
          existing.status === 'preparing' ||
          existing.status === 'ready_for_pickup'
        ) {
          restoredCount += 1
        } else {
          removePendingDrinkOrder(storage, rec.orderKey)
        }
        continue
      }
      if (opts.sim.placePlayerOrder) {
        const res = opts.sim.placePlayerOrder({
          menuItemId: rec.itemId,
          quantity: rec.quantity,
          orderKey: rec.orderKey,
          customerName: '我',
        })
        if (res.ok && res.order) {
          playerCustomMap.set(res.order.id, rec.customization)
          savePendingDrinkOrder(storage, { ...rec, orderId: res.order.id, ticketNo: res.order.ticketNo })
          restoredCount += 1
        }
      }
    }
    return restoredCount
  }

  function collectOrder(orderIdOrKey: string): CollectPlayerOrderResult {
    const res = opts.sim.collectPlayerOrder(orderIdOrKey)
    if (res.ok && res.order) {
      const catItem = getDrinkById(res.order.itemId)
      if (catItem) {
        const custom = playerCustomMap.get(res.order.id) ?? playerCustomMap.get(res.order.orderKey)
        opts.holdSession?.pickup(catItem, custom, res.order.id)
        opts.onCollected?.(res.order, catItem)
      }
      playerCustomMap.delete(res.order.id)
      playerCustomMap.delete(res.order.orderKey)
      removePendingDrinkOrder(storage, res.order.id)
      removePendingDrinkOrder(storage, res.order.orderKey)
    }
    lastRenderKey = ''
    render()
    return res
  }

  function render(): void {
    if (!visibleFlag) {
      root.hidden = true
      return
    }
    const snap = opts.sim.getSnapshot()
    const activeOrders = snap.orders.filter(o => ACTIVE_STATUSES.has(o.status))
    const myOrders = activeOrders.filter(o => o.source === 'player').sort(compareMyOrders)
    const myIds = new Set(myOrders.map(o => o.id))
    const makingList = activeOrders
      .filter(o => !myIds.has(o.id) && (o.status === 'queued' || o.status === 'preparing'))
      .slice(0, CALL_LIST_LIMIT)
    const readyList = activeOrders
      .filter(o => !myIds.has(o.id) && o.status === 'ready_for_pickup')
      .slice(0, CALL_LIST_LIMIT)
    const holdSnap = opts.holdSession?.getSnapshot()
    const holdingDrinkNow = Boolean(holdSnap?.active && !holdSnap.paused)

    announceNewlyReady(myOrders)

    const renderKey = JSON.stringify({
      open: snap.isOpen,
      holding: holdingDrinkNow,
      my: myOrders.map(o => [o.id, o.status, Math.round(o.progress * 20)]),
      making: makingList.map(o => o.ticketNo),
      ready: readyList.map(o => o.ticketNo),
    })
    if (renderKey === lastRenderKey) return
    lastRenderKey = renderKey
    root.hidden = false

    // 手里正捧着饮品时，取杯键不加朱砂线（手捧条的主键在说话）
    let accentUsed = holdingDrinkNow
    const myHtml = myOrders.length
      ? `<ol class="drinks-my-orders" aria-label="我的取餐单">${myOrders
          .map(ord => {
            const ready = ord.status === 'ready_for_pickup'
            const pct = Math.round(Math.max(0, Math.min(1, ord.progress)) * 100)
            const accent = ready && !accentUsed
            if (accent) accentUsed = true
            const name = `${escapeHtml(ord.itemName)}${ord.quantity > 1 ? ` ×${ord.quantity}` : ''}`
            const tail = ready
              ? `<button type="button" class="drinks-btn drinks-collect-btn${accent ? ' drinks-collect-btn--first' : ''}" data-drinks-collect="${escapeHtml(ord.id)}" aria-label="取杯：${name}">取杯</button>`
              : `<span class="drinks-ticket-state">${ord.status === 'preparing' ? `制作 ${pct}%` : '排队'}</span>`
            return `<li class="drinks-ticket-row${ready ? ' is-ready' : ''}" data-order-id="${escapeHtml(ord.id)}"><span class="drinks-ticket-info"><span class="drinks-ticket-no">${escapeHtml(ord.ticketNo)}</span><span class="drinks-ticket-name">${name}</span></span>${tail}</li>`
          })
          .join('')}</ol>`
      : ''

    const callCol = (label: string, list: readonly OrderSnapshot[], ready: boolean): string =>
      list.length
        ? `<div class="drinks-call-col${ready ? ' is-ready' : ''}"><span class="drinks-call-label">${label}</span><ul class="drinks-call-list">${list
            .map(o => `<li>${escapeHtml(o.ticketNo)}</li>`)
            .join('')}</ul></div>`
        : ''
    const callCols = callCol('制作中', makingList, false) + callCol('请取餐', readyList, true)
    const callHtml = callCols ? `<div class="drinks-call-grid">${callCols}</div>` : ''

    const focus = captureFocus()
    root.innerHTML = `<header class="drinks-pickup-head"><div class="drinks-pickup-title"><strong>叫号</strong>${
      snap.isOpen ? '' : '<span class="drinks-pickup-state">打烊</span>'
    }</div><button type="button" class="drinks-btn drinks-open-btn" data-drinks-action="open-order" aria-label="打开点单">点单</button></header>${myHtml}${callHtml}`
    restoreFocus(focus)
  }

  root.addEventListener('click', e => {
    const target = e.target as Element | null
    if (!target) return
    const openBtn = target.closest<HTMLButtonElement>('[data-drinks-action="open-order"]')
    if (openBtn) {
      opts.onOpenOrder?.()
      return
    }
    const collectBtn = target.closest<HTMLButtonElement>('[data-drinks-collect]')
    if (collectBtn) {
      collectOrder(collectBtn.dataset.drinksCollect!)
    }
  })

  restorePendingOrders()
  render()

  return {
    root,
    live,
    setVisible(visible) {
      visibleFlag = Boolean(visible)
      lastRenderKey = ''
      render()
    },
    rememberCustomization(orderIdOrKey, custom) {
      playerCustomMap.set(orderIdOrKey, custom)
    },
    restorePendingOrders,
    collectOrder,
    sync: render,
    dispose() {
      root.remove()
      live.remove()
      announcedReady.clear()
    },
  }
}
