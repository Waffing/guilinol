import { DRINKS_MENU, getDrinkById, type DrinkCatalogItem, type DrinkCustomization } from '../menu/menu.ts'
import type { DrinkId } from '../props/catalog.ts'
import type { DrinksSim } from '../sim/types.ts'
import { buildCraftRecipe, type CraftDrinkRecipe } from './recipes.ts'

export const MAX_STAFF_TICKETS = 4
export const BACKFILL_MIN_INTERVAL_SEC = 12
export const MAX_CONCURRENT_BACKFILL_TICKETS = 1
export const DEFAULT_TICKET_PATIENCE_SEC = 72
export const RELEASED_ORDER_RECLAIM_COOLDOWN_SEC = 15
export const URGENT_PATIENCE_RATIO = 0.28

export type StaffTicketSource = 'sim_customer' | 'backfill'

export interface StaffTicket {
  readonly id: string
  readonly ticketNo: string
  readonly source: StaffTicketSource
  readonly simOrderId: string | null
  readonly customerName: string
  readonly drinkId: DrinkId
  readonly recipe: CraftDrinkRecipe
  readonly patienceSec: number
  readonly maxPatienceSec: number
  readonly patienceRatio: number
  readonly urgent: boolean
  readonly createdAtSec: number
}

interface InternalTicket {
  id: string
  ticketNo: string
  source: StaffTicketSource
  simOrderId: string | null
  customerName: string
  drinkId: DrinkId
  recipe: CraftDrinkRecipe
  patienceSec: number
  maxPatienceSec: number
  createdAtSec: number
}

const BACKFILL_NAMES = ['外卖骑手', '扫码散客', '周边上班族', '王城游客', '回头熟客'] as const

/**
 * 老爹奶茶店式挂票队列管理器（最多 4 张）：
 * - 优先通过 `sim.claimOrderForStaff()` 认领真实排队 NPC 顾客单（杜绝玩家与 NPC 重复做同一单）；
 * - 若无真实排队单或 `sim` 未暴露 claim 接口，按 `>= 12s` 节流最多补 `1` 张散单/外卖单，且连单尽量不重样。
 */
export class StaffTicketRail {
  private readonly sim?: Pick<
    DrinksSim,
    'getSnapshot' | 'claimOrderForStaff' | 'releaseStaffOrder' | 'completeStaffOrder'
  >
  private readonly tickets: InternalTicket[] = []
  private readonly releasedCooldownUntilSec = new Map<string, number>()
  private ticketSeq = 1
  private clockSec = 0
  private lastBackfillSec = -Infinity
  private lastDrinkId: DrinkId | null = null

  constructor(opts?: {
    sim?: Pick<DrinksSim, 'getSnapshot' | 'claimOrderForStaff' | 'releaseStaffOrder' | 'completeStaffOrder'>
  }) {
    this.sim = opts?.sim
  }

  private pickDeterministicCustomization(item: DrinkCatalogItem, seq: number): DrinkCustomization {
    const ice = item.iceOptions[seq % item.iceOptions.length] ?? '正常冰'
    const sugar = item.sugarOptions[(seq * 3) % item.sugarOptions.length] ?? '全糖'
    return { ice, sugar }
  }

  private pickNextBackfillDrink(preferredId?: DrinkId): DrinkCatalogItem {
    if (preferredId) {
      const explicit = getDrinkById(preferredId)
      if (explicit) return explicit
    }
    const len = DRINKS_MENU.length
    let idx = (this.ticketSeq - 1) % len
    let item = DRINKS_MENU[idx] ?? DRINKS_MENU[0]!
    if (item.id === this.lastDrinkId && len > 1) {
      idx = (idx + 1) % len
      item = DRINKS_MENU[idx] ?? item
    }
    return item
  }

  private toPublic(t: InternalTicket): StaffTicket {
    const ratio = Math.max(0, Math.min(1, t.patienceSec / Math.max(1, t.maxPatienceSec)))
    return {
      id: t.id,
      ticketNo: t.ticketNo,
      source: t.source,
      simOrderId: t.simOrderId,
      customerName: t.customerName,
      drinkId: t.drinkId,
      recipe: t.recipe,
      patienceSec: Math.round(t.patienceSec * 10) / 10,
      maxPatienceSec: t.maxPatienceSec,
      patienceRatio: Math.round(ratio * 1000) / 1000,
      urgent: ratio <= URGENT_PATIENCE_RATIO,
      createdAtSec: t.createdAtSec,
    }
  }

  /** 拉取新单：优先认领真实 `sim` 顾客单；无真实单时按 `>= 12s` 节流补最多 1 张散单。 */
  pullAvailableTickets(opts?: { allowImmediateFirstBackfill?: boolean; preferredDrinkId?: DrinkId }): StaffTicket[] {
    const added: StaffTicket[] = []

    // 1. 优先认领 sim 队列中的真实 NPC 顾客单（仅在 sim 暴露 claimOrderForStaff 时才触碰 sim 订单）
    //    同时跳过刚因超时放回的订单（冷却 15s），确保 sim 店员可接手或顾客可正常离店，避免原地死循环重领。
    if (this.sim?.claimOrderForStaff && !opts?.preferredDrinkId) {
      for (const [ordId, untilSec] of this.releasedCooldownUntilSec) {
        if (this.clockSec >= untilSec) this.releasedCooldownUntilSec.delete(ordId)
      }
      const queuedIds = this.sim.getSnapshot
        ? this.sim
            .getSnapshot()
            .orders.filter(
              o =>
                o.source === 'npc' &&
                o.status === 'queued' &&
                !o.clerkId &&
                !this.releasedCooldownUntilSec.has(o.id),
            )
            .map(o => o.id)
        : null

      let qIdx = 0
      while (this.tickets.length < MAX_STAFF_TICKETS) {
        const nextId = queuedIds ? queuedIds[qIdx++] : undefined
        if (queuedIds && !nextId) break
        const claimed = this.sim.claimOrderForStaff(nextId)
        if (!claimed) {
          if (queuedIds) continue
          break
        }
        const item = getDrinkById(claimed.itemId) ?? DRINKS_MENU[0]!
        const seq = this.ticketSeq++
        const custom = this.pickDeterministicCustomization(item, seq)
        const recipe = buildCraftRecipe(item.id, custom)
        const entry: InternalTicket = {
          id: `st_${claimed.id}`,
          ticketNo: claimed.ticketNo,
          source: 'sim_customer',
          simOrderId: claimed.id,
          customerName: claimed.customerName || '顾客',
          drinkId: recipe.drinkId,
          recipe,
          patienceSec: DEFAULT_TICKET_PATIENCE_SEC,
          maxPatienceSec: DEFAULT_TICKET_PATIENCE_SEC,
          createdAtSec: this.clockSec,
        }
        this.tickets.push(entry)
        this.lastDrinkId = recipe.drinkId
        added.push(this.toPublic(entry))
      }
    }

    // 2. 无真实顾客单时按防刷节流（间隔 >= 12s，同时最多 1 张补单）补充散单/外卖单；
    // 若探针/测试显式指定 `preferredDrinkId` 且当前票栏尚无该款，则允许直接生成一张用于确定性演示与验收。
    const activeBackfills = this.tickets.filter(t => t.source === 'backfill').length
    const hasPreferredAlready = opts?.preferredDrinkId
      ? this.tickets.some(t => t.drinkId === opts.preferredDrinkId)
      : false
    const allowPreferred = Boolean(opts?.preferredDrinkId) && !hasPreferredAlready
    const intervalOk =
      allowPreferred ||
      opts?.allowImmediateFirstBackfill ||
      this.clockSec - this.lastBackfillSec >= BACKFILL_MIN_INTERVAL_SEC

    if (
      this.tickets.length < MAX_STAFF_TICKETS &&
      (allowPreferred || (activeBackfills < MAX_CONCURRENT_BACKFILL_TICKETS && this.tickets.length === 0)) &&
      intervalOk
    ) {
      const item = this.pickNextBackfillDrink(opts?.preferredDrinkId)
      const seq = this.ticketSeq++
      const custom = this.pickDeterministicCustomization(item, seq)
      const recipe = buildCraftRecipe(item.id, custom)
      const entry: InternalTicket = {
        id: `st_bf_${seq}`,
        ticketNo: `M${String(seq).padStart(3, '0')}`,
        source: 'backfill',
        simOrderId: null,
        customerName: BACKFILL_NAMES[(seq - 1) % BACKFILL_NAMES.length]!,
        drinkId: recipe.drinkId,
        recipe,
        patienceSec: DEFAULT_TICKET_PATIENCE_SEC,
        maxPatienceSec: DEFAULT_TICKET_PATIENCE_SEC,
        createdAtSec: this.clockSec,
      }
      this.tickets.push(entry)
      this.lastDrinkId = recipe.drinkId
      this.lastBackfillSec = this.clockSec
      added.push(this.toPublic(entry))
    }

    return added
  }

  /** 推进耐心条并清理超时走单（返回走单数组）。 */
  step(dtSec: number, paused = false): StaffTicket[] {
    const dt = Math.max(0, Math.min(0.25, Number.isFinite(dtSec) ? dtSec : 0))
    if (dt <= 0 || paused) return []
    this.clockSec += dt

    const expired: StaffTicket[] = []
    for (let i = this.tickets.length - 1; i >= 0; i--) {
      const t = this.tickets[i]!
      t.patienceSec = Math.max(0, t.patienceSec - dt)
      if (t.patienceSec <= 0) {
        if (t.simOrderId) {
          this.releasedCooldownUntilSec.set(t.simOrderId, this.clockSec + RELEASED_ORDER_RECLAIM_COOLDOWN_SEC)
          this.sim?.releaseStaffOrder?.(t.simOrderId)
        }
        expired.push(this.toPublic(t))
        this.tickets.splice(i, 1)
      }
    }
    // 当帧有过期走单时暂缓同帧拉单，让 sim 先推进一帧处理放回订单
    if (expired.length === 0) {
      this.pullAvailableTickets()
    }
    return expired
  }

  getTicket(ticketId: string): StaffTicket | null {
    const found = this.tickets.find(t => t.id === ticketId)
    return found ? this.toPublic(found) : null
  }

  listTickets(): StaffTicket[] {
    return this.tickets.map(t => this.toPublic(t))
  }

  completeTicket(ticketId: string, stars: 1 | 2 | 3): StaffTicket | null {
    const idx = this.tickets.findIndex(t => t.id === ticketId)
    if (idx < 0) return null
    const [removed] = this.tickets.splice(idx, 1)
    if (removed?.simOrderId) {
      this.sim?.completeStaffOrder?.(removed.simOrderId, stars)
    }
    return removed ? this.toPublic(removed) : null
  }

  /** 班次结束或重置时释放所有仍挂在手上的 sim 认领单，保证零卡死。 */
  releaseAll(): void {
    for (const t of this.tickets) {
      if (t.simOrderId) {
        this.sim?.releaseStaffOrder?.(t.simOrderId)
      }
    }
    this.tickets.length = 0
    this.releasedCooldownUntilSec.clear()
  }
}
