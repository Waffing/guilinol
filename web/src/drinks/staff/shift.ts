import type { DrinkSoundId } from '../audio/catalog.ts'
import type { DrinkId } from '../props/catalog.ts'
import type { DrinksShopWorkZones } from '../shop/anchors.ts'
import type { DrinksSim } from '../sim/types.ts'
import {
  distanceXZ,
  isInsideBackstageArea,
  isInsideStaffGateZone,
  isInsideShopInterior,
  resolveDrinksStaffAnchors,
  type DrinksStaffAnchors,
} from './anchors.ts'
import { CraftBenchSession, type CraftBenchSnapshot, type CraftCupCompletion } from './craft.ts'
import {
  computeCupWage,
  isDrinksRushHour,
  readCapCooldownUntilMs,
  reconcilePendingStaffShift,
  savePendingShiftToStorage,
  settleStaffShiftToWallet,
  STAFF_IDLE_SETTLE_SEC,
  STAFF_SHIFT_PAY_CAP_YUAN,
  type CupWageBreakdown,
  type ShiftSummaryData,
  type StaffRewardCreditor,
} from './economy.ts'
import { StaffTicketRail, type StaffTicket } from './tickets.ts'

export type StaffMode = 'off_duty' | 'on_duty' | 'crafting' | 'settling'

export interface LastServedBanner {
  readonly seq: number
  readonly ticketNo: string
  readonly drinkName: string
  readonly stars: 1 | 2 | 3
  readonly wageYuan: number
  readonly streak: number
  readonly rejectedTooFast: boolean
  readonly expiresAtShiftSec: number
}

export interface DrinksStaffSnapshot {
  readonly mode: StaffMode
  readonly onDuty: boolean
  readonly uniformEquipped: boolean
  readonly craftingOpen: boolean
  readonly settlingOpen: boolean
  readonly nearRecruit: boolean
  readonly recruitDistanceM: number
  readonly inBackstage: boolean
  readonly inStaffGateZone: boolean
  readonly staffGateOpen: boolean
  readonly inShopInterior: boolean
  readonly bgmPlaying: boolean
  readonly isRushHour: boolean
  readonly cooldownRemainingSec: number
  readonly shiftId: string | null
  readonly shiftTimeSec: number
  readonly idleSec: number
  readonly cupsServed: number
  readonly threeStarCups: number
  readonly streak: number
  readonly maxStreak: number
  readonly missedTickets: number
  readonly earningsYuan: number
  readonly earningsCapYuan: number
  readonly hitCap: boolean
  readonly tickets: readonly StaffTicket[]
  readonly activeTicketId: string | null
  readonly bench: CraftBenchSnapshot | null
  readonly lastServed: LastServedBanner | null
  readonly settlement: ShiftSummaryData | null
  readonly handoffCup: {
    readonly active: boolean
    readonly drinkId: DrinkId
    readonly progress: number
  } | null
}

export interface DrinksStaffShiftOptions {
  workZones?: DrinksShopWorkZones | null
  sim?: Pick<DrinksSim, 'getSnapshot' | 'getLayout' | 'setPlayerStaffMode' | 'claimOrderForStaff' | 'releaseStaffOrder' | 'completeStaffOrder'>
  getHour?: () => number
  getBeatPhase?: () => number
  creditor?: StaffRewardCreditor
  storage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null
  nowMs?: () => number
  recruitTriggerRadiusM?: number
}

/**
 * 蜜雪奶茶打工总状态机（零 Three.js / DOM 依赖）：
 * `off_duty` -> `[F] 应聘` -> `on_duty`（顶栏值班匾 + 宣纸挂票栏）-> `[F] 做茶`/点票 -> `crafting`（一体化 4 步实感制作台）-> 出杯连击 -> `settling`（结算卡整数元一次性入账钱包）。
 */
export class DrinksStaffShiftSession {
  readonly anchors: DrinksStaffAnchors
  private readonly sim?: DrinksStaffShiftOptions['sim']
  private readonly getHour: () => number
  private readonly getBeatPhase: () => number
  private readonly creditor?: StaffRewardCreditor
  private readonly storage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null
  private readonly nowMs: () => number
  private readonly recruitRadiusM: number
  private readonly ticketRail: StaffTicketRail

  private mode: StaffMode = 'off_duty'
  private shiftId: string | null = null
  private shiftSeq = 0
  private shiftTimeSec = 0
  private idleSec = 0
  private paused = false

  private playerX = 0
  private playerZ = 5.2
  private nearRecruit = false
  private recruitDistanceM = Infinity
  private inBackstage = false
  private inStaffGateZone = false
  private gateExitLatched = false
  private inShopInterior = false

  private cupsServed = 0
  private threeStarCups = 0
  private streak = 0
  private maxStreak = 0
  private missedTickets = 0
  private rushBonusTotalYuan = 0
  private rawEarningsYuan = 0
  private hitCap = false

  private activeBench: CraftBenchSession | null = null
  private lastServed: LastServedBanner | null = null
  private servedSeq = 0
  private settlement: ShiftSummaryData | null = null

  private handoffDrinkId: DrinkId | null = null
  private handoffTimerSec = 0
  private readonly handoffDurationSec = 0.72

  private readonly pendingSounds: DrinkSoundId[] = []
  private readonly listeners = new Set<(snap: DrinksStaffSnapshot) => void>()

  constructor(opts: DrinksStaffShiftOptions = {}) {
    this.anchors = resolveDrinksStaffAnchors({
      workZones: opts.workZones,
      layout: opts.sim?.getLayout?.(),
    })
    this.sim = opts.sim
    this.getHour = opts.getHour ?? (() => this.sim?.getSnapshot?.().hour ?? 14.5)
    this.getBeatPhase = opts.getBeatPhase ?? (() => 0)
    this.creditor = opts.creditor
    this.storage = opts.storage
    this.nowMs = opts.nowMs ?? (() => Date.now())
    this.recruitRadiusM = opts.recruitTriggerRadiusM ?? 1.85
    this.ticketRail = new StaffTicketRail({ sim: opts.sim })
    // 页面重载时若存在上个未收工班次的待发工钱，使用原幂等键自动补结一次
    reconcilePendingStaffShift({ creditor: this.creditor, storage: this.storage })
    this.recomputeSpatial()
  }

  private queueSound(id: DrinkSoundId): void {
    this.pendingSounds.push(id)
  }

  private markActivity(): void {
    this.idleSec = 0
  }

  private notify(): void {
    const snap = this.getSnapshot()
    for (const cb of this.listeners) cb(snap)
  }

  private computeStaffGateOpen(): boolean {
    return this.mode !== 'off_duty' || this.inBackstage || (this.gateExitLatched && this.inStaffGateZone)
  }

  private recomputeSpatial(): void {
    this.recruitDistanceM = distanceXZ(
      this.playerX,
      this.playerZ,
      this.anchors.recruitStandee.x,
      this.anchors.recruitStandee.z,
    )
    this.inBackstage = isInsideBackstageArea(this.playerX, this.playerZ, this.anchors)
    this.inStaffGateZone = isInsideStaffGateZone(this.playerX, this.playerZ, this.anchors)
    this.inShopInterior = isInsideShopInterior(this.playerX, this.playerZ, this.anchors)
    this.nearRecruit = !this.inShopInterior && this.recruitDistanceM <= this.recruitRadiusM
    if (this.mode !== 'off_duty' || this.inBackstage) {
      this.gateExitLatched = true
    } else if (!this.inStaffGateZone) {
      this.gateExitLatched = false
    }
  }

  private persistPendingProgress(): void {
    if (!this.shiftId || this.mode === 'off_duty') return
    const payoutYuan = Math.min(STAFF_SHIFT_PAY_CAP_YUAN, this.rawEarningsYuan)
    savePendingShiftToStorage(
      payoutYuan > 0
        ? {
            shiftId: this.shiftId,
            payoutYuan,
            cupsServed: this.cupsServed,
            updatedAtMs: this.nowMs(),
          }
        : null,
      this.storage,
    )
  }

  getCooldownRemainingSec(): number {
    const until = readCapCooldownUntilMs(this.storage)
    const remMs = until - this.nowMs()
    return remMs > 0 ? Math.ceil(remMs / 1000) : 0
  }

  setPaused(paused: boolean): void {
    const next = Boolean(paused)
    if (this.paused === next) return
    this.paused = next
    this.activeBench?.setPaused(next)
    this.notify()
  }

  updatePlayerLocalPos(x: number, z: number): void {
    const prevNear = this.nearRecruit
    const prevBack = this.inBackstage
    const prevGateZone = this.inStaffGateZone
    const prevGateOpen = this.computeStaffGateOpen()
    const prevShop = this.inShopInterior
    this.playerX = x
    this.playerZ = z
    this.recomputeSpatial()
    if (
      prevNear !== this.nearRecruit ||
      prevBack !== this.inBackstage ||
      prevGateZone !== this.inStaffGateZone ||
      prevGateOpen !== this.computeStaffGateOpen() ||
      prevShop !== this.inShopInterior
    ) {
      this.notify()
    }
  }

  /** 门口立牌应聘入职：穿员工服 + 同步 `sim.setPlayerStaffMode(true)` + 备首张小票。 */
  clockIn(opts?: { force?: boolean }): boolean {
    if (this.mode !== 'off_duty') return false
    if (!opts?.force && !this.nearRecruit) {
      this.queueSound('action_reject')
      return false
    }
    if (!opts?.force && this.getCooldownRemainingSec() > 0) {
      this.queueSound('action_reject')
      this.notify()
      return false
    }

    this.shiftSeq += 1
    this.shiftId = `ms_${this.nowMs()}_${this.shiftSeq}`
    this.mode = 'on_duty'
    this.recomputeSpatial()
    this.shiftTimeSec = 0
    this.idleSec = 0
    this.cupsServed = 0
    this.threeStarCups = 0
    this.streak = 0
    this.maxStreak = 0
    this.missedTickets = 0
    this.rushBonusTotalYuan = 0
    this.rawEarningsYuan = 0
    this.hitCap = false
    this.activeBench = null
    this.lastServed = null
    this.settlement = null
    this.handoffDrinkId = null
    this.handoffTimerSec = 0

    this.sim?.setPlayerStaffMode?.(true)
    this.ticketRail.releaseAll()
    this.ticketRail.pullAvailableTickets({ allowImmediateFirstBackfill: true })
    this.queueSound('staff_clock_in')
    this.notify()
    return true
  }

  /** 打开实感制作台（若已有保留的半成品杯直接续做，否则按 `ticketId` 或最急一张开做）。 */
  openCraftBench(ticketId?: string, opts?: { preferredDrinkId?: DrinkId }): boolean {
    if (this.mode !== 'on_duty' && this.mode !== 'crafting') return false
    this.markActivity()

    if (ticketId && this.activeBench && this.activeBench.ticketId === ticketId) {
      this.mode = 'crafting'
      this.notify()
      return true
    }

    if (!ticketId && this.activeBench && this.ticketRail.getTicket(this.activeBench.ticketId)) {
      this.mode = 'crafting'
      this.notify()
      return true
    }

    let tickets = this.ticketRail.listTickets()
    if (!tickets.length || opts?.preferredDrinkId) {
      this.ticketRail.pullAvailableTickets({
        allowImmediateFirstBackfill: this.cupsServed === 0,
        preferredDrinkId: opts?.preferredDrinkId,
      })
      tickets = this.ticketRail.listTickets()
    }
    const target = ticketId
      ? tickets.find(t => t.id === ticketId)
      : opts?.preferredDrinkId
        ? tickets.find(t => t.drinkId === opts.preferredDrinkId) ?? tickets[0]
        : tickets.slice().sort((a, b) => a.patienceRatio - b.patienceRatio)[0]

    if (!target) {
      this.queueSound('action_reject')
      return false
    }

    this.activeBench = new CraftBenchSession(target.id, target.recipe)
    this.activeBench.setPaused(this.paused)
    this.mode = 'crafting'
    this.queueSound('order_chime')
    this.queueSound('cup_drop')
    this.notify()
    return true
  }

  /** 收台（PC 轻推 WASD / Esc，手机点「收台」）：隐藏制作台但保留本杯半成品进度。 */
  closeCraftBench(): boolean {
    if (this.mode !== 'crafting') return false
    this.activeBench?.setDumpHolding(false)
    this.activeBench?.primaryPressUp()
    this.mode = 'on_duty'
    this.notify()
    return true
  }

  /** 切换下一张挂票（PC Tab）。 */
  cycleTicket(): boolean {
    if (this.mode !== 'crafting' && this.mode !== 'on_duty') return false
    const tickets = this.ticketRail.listTickets()
    if (tickets.length <= 1) return false
    const curIdx = this.activeBench ? tickets.findIndex(t => t.id === this.activeBench!.ticketId) : -1
    const next = tickets[(curIdx + 1) % tickets.length]!
    return this.openCraftBench(next.id)
  }

  tapPrepSlot(slotIndex: number): boolean {
    if (this.mode !== 'crafting' || !this.activeBench) return false
    this.markActivity()
    const ok = this.activeBench.tapPrepSlot(slotIndex)
    this.drainBenchSounds()
    this.notify()
    return ok
  }

  primaryPressDown(): boolean {
    if (this.mode !== 'crafting' || !this.activeBench) return false
    this.markActivity()
    const res = this.activeBench.primaryPressDown(this.getBeatPhase())
    this.drainBenchSounds()
    if (res.served) {
      this.finalizeServedCup(res.served)
      return true
    }
    this.notify()
    return true
  }

  primaryPressUp(): void {
    if (this.mode !== 'crafting' || !this.activeBench) return
    this.markActivity()
    this.activeBench.primaryPressUp()
    this.drainBenchSounds()
    this.notify()
  }

  setDumpHolding(holding: boolean): void {
    if (this.mode !== 'crafting' || !this.activeBench) return
    if (holding) this.markActivity()
    this.activeBench.setDumpHolding(holding)
    this.notify()
  }

  /** 供探针与自动化测试使用：按与玩家完全一致的计分逻辑确定性完成当前杯。 */
  completeActiveCupDeterministic(minDurationSec = 4.0): { completion: CraftCupCompletion; wage: CupWageBreakdown } | null {
    if (!this.activeBench) {
      if (!this.openCraftBench()) return null
    }
    const bench = this.activeBench!
    const completion = bench.autoPerfectStepThrough(minDurationSec)
    this.drainBenchSounds()
    const wage = this.finalizeServedCup(completion)
    return { completion, wage }
  }

  private drainBenchSounds(): void {
    if (!this.activeBench) return
    for (const s of this.activeBench.drainSounds()) this.queueSound(s)
  }

  private finalizeServedCup(completion: CraftCupCompletion): CupWageBreakdown {
    const ticket = this.ticketRail.getTicket(completion.ticketId)
    const wage = computeCupWage({
      drinkPriceYuan: completion.recipe.item.price,
      stars: completion.report.stars,
      streakBeforeCup: this.streak,
      customerPatienceRatio: ticket?.patienceRatio ?? 1,
      hour: this.getHour(),
      craftDurationSec: completion.craftDurationSec,
    })

    this.ticketRail.completeTicket(completion.ticketId, completion.report.stars)
    this.cupsServed += 1
    // 成就（IDOK-643）：只算玩家上班亲手做的，店员给 NPC 做的不算。
    if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent('glol:drink-served'))
    if (completion.report.stars === 3) this.threeStarCups += 1
    this.streak = wage.nextStreak
    if (this.streak > this.maxStreak) this.maxStreak = this.streak
    this.rushBonusTotalYuan += wage.rushBonusYuan
    this.rawEarningsYuan += wage.totalYuan
    if (this.rawEarningsYuan >= STAFF_SHIFT_PAY_CAP_YUAN) {
      this.hitCap = true
    }

    this.servedSeq += 1
    this.lastServed = {
      seq: this.servedSeq,
      ticketNo: ticket?.ticketNo ?? `M${String(this.cupsServed).padStart(3, '0')}`,
      drinkName: completion.recipe.item.name,
      stars: completion.report.stars,
      wageYuan: wage.totalYuan,
      streak: this.streak,
      rejectedTooFast: wage.rejectedTooFast,
      expiresAtShiftSec: this.shiftTimeSec + 2.4,
    }

    this.handoffDrinkId = completion.recipe.drinkId
    this.handoffTimerSec = this.handoffDurationSec
    this.activeBench = null
    this.persistPendingProgress()

    if (this.hitCap) {
      // 单班达 ¥180 封顶自动进入结算卡
      this.openSettlement()
      return wage
    }

    // 尝试立即拉取下一票并无缝停留在 on_duty（或由玩家一键续做）
    this.ticketRail.pullAvailableTickets()
    this.mode = 'on_duty'
    this.notify()
    return wage
  }

  /** 打开收工结算卡（待玩家点「收工」或「接着干」）。 */
  openSettlement(): ShiftSummaryData | null {
    if (this.mode === 'off_duty') return null
    this.activeBench?.setDumpHolding(false)
    this.activeBench?.primaryPressUp()
    this.mode = 'settling'
    const payoutYuan = Math.min(STAFF_SHIFT_PAY_CAP_YUAN, this.rawEarningsYuan)
    this.settlement = {
      shiftId: this.shiftId ?? `ms_${this.nowMs()}`,
      cupsServed: this.cupsServed,
      threeStarCups: this.threeStarCups,
      maxStreak: this.maxStreak,
      missedTickets: this.missedTickets,
      rushBonusTotalYuan: this.rushBonusTotalYuan,
      rawEarningsYuan: this.rawEarningsYuan,
      payoutYuan,
      hitCap: this.hitCap,
      settled: false,
      creditedYuan: 0,
    }
    this.notify()
    return this.settlement
  }

  /** 结算卡「接着干」（未达封顶时恢复值班）。 */
  resumeShiftFromSettlement(): boolean {
    if (this.mode !== 'settling' || this.hitCap) return false
    this.settlement = null
    this.mode = 'on_duty'
    this.markActivity()
    this.notify()
    return true
  }

  /** 确认收工：一次性将本班整数元工钱入账主线钱包，释放未做认领单，脱下员工服。 */
  confirmClockOut(): ShiftSummaryData | null {
    if (this.mode === 'off_duty') return null
    const summary = this.settlement ?? this.openSettlement()!
    const walletRes = settleStaffShiftToWallet(summary.shiftId, summary.payoutYuan, {
      creditor: this.creditor,
      storage: this.storage,
      hitCap: summary.hitCap,
      nowMs: this.nowMs(),
    })

    const finalized: ShiftSummaryData = {
      ...summary,
      settled: walletRes.ok,
      creditedYuan: walletRes.creditedYuan,
      ...(walletRes.balanceAfter !== undefined ? { balanceAfter: walletRes.balanceAfter } : {}),
    }

    this.ticketRail.releaseAll()
    this.sim?.setPlayerStaffMode?.(false)
    this.activeBench = null
    this.mode = 'off_duty'
    this.shiftId = null
    this.settlement = finalized
    this.recomputeSpatial()
    if (finalized.creditedYuan > 0) {
      this.queueSound('shift_settle')
    }
    this.notify()
    return finalized
  }

  step(dtSec: number): void {
    const dt = Math.max(0, Math.min(0.25, Number.isFinite(dtSec) ? dtSec : 0))
    if (dt <= 0) return

    let changed = false
    if (this.handoffTimerSec > 0) {
      this.handoffTimerSec = Math.max(0, this.handoffTimerSec - dt)
      if (this.handoffTimerSec === 0) this.handoffDrinkId = null
      changed = true
    }

    if (this.mode === 'off_duty' || this.paused) {
      if (changed) this.notify()
      return
    }

    this.shiftTimeSec += dt
    if (this.mode === 'on_duty' || this.mode === 'crafting') {
      this.idleSec += dt
    }

    if (this.lastServed && this.shiftTimeSec >= this.lastServed.expiresAtShiftSec) {
      this.lastServed = null
      changed = true
    }

    if (this.mode === 'crafting' && this.activeBench) {
      const benchRes = this.activeBench.step(dt)
      this.drainBenchSounds()
      if (benchRes.dumped) changed = true
      changed = true
    }

    if (this.mode === 'on_duty' || this.mode === 'crafting') {
      const expired = this.ticketRail.step(dt, this.paused)
      if (expired.length > 0) {
        this.missedTickets += expired.length
        this.streak = 0
        this.queueSound('action_reject')
        if (this.activeBench && expired.some(e => e.id === this.activeBench!.ticketId)) {
          this.activeBench = null
          this.mode = 'on_duty'
        }
        changed = true
      }

      // 闲置 60s 自动弹出结算并结清防挂机
      if (this.idleSec >= STAFF_IDLE_SETTLE_SEC) {
        this.confirmClockOut()
        return
      }
    }

    if (changed) this.notify()
  }

  /** 为统一 `[F]` 仲裁提供当前最合适的交互提示词（未覆盖时返回 null，回落原进店/点单/取杯逻辑）。 */
  getStaffInteractIntent(): { kind: 'recruit' | 'craft' | 'enter_station'; label: string } | null {
    if (this.mode === 'crafting' || this.mode === 'settling') return null
    if (this.mode === 'off_duty') {
      if (!this.nearRecruit) return null
      const cd = this.getCooldownRemainingSec()
      return {
        kind: 'recruit',
        label: cd > 0 ? `休班中 · ${Math.ceil(cd / 60)}分` : '应聘 · 蜜雪冰城',
      }
    }
    if (this.mode === 'on_duty' && this.inBackstage) {
      return {
        kind: 'craft',
        label: this.activeBench ? '继续做茶' : '做茶',
      }
    }
    if (this.mode === 'on_duty' && !this.inBackstage) {
      // 应聘成功但尚未步入吧台后方：既可经东侧已打开的员工门无缝走入，也可按 [F] 一键直达工位
      // 前缀以「做茶」开头以通过宿主 interact-arbiter.ts 白名单，直出清晰提示而非回落「进店」
      if (this.inShopInterior || this.recruitDistanceM <= 7.5) {
        return {
          kind: 'enter_station',
          label: '做茶 · 进工位',
        }
      }
    }
    return null
  }

  drainSounds(): DrinkSoundId[] {
    return this.pendingSounds.splice(0, this.pendingSounds.length)
  }

  subscribe(listener: (snap: DrinksStaffSnapshot) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  getSnapshot(): DrinksStaffSnapshot {
    const onDuty = this.mode !== 'off_duty'
    const payout = Math.min(STAFF_SHIFT_PAY_CAP_YUAN, this.rawEarningsYuan)
    return {
      mode: this.mode,
      onDuty,
      uniformEquipped: onDuty,
      craftingOpen: this.mode === 'crafting',
      settlingOpen: this.mode === 'settling',
      nearRecruit: this.nearRecruit,
      recruitDistanceM: Math.round(this.recruitDistanceM * 100) / 100,
      inBackstage: this.inBackstage,
      inStaffGateZone: this.inStaffGateZone,
      staffGateOpen: this.computeStaffGateOpen(),
      inShopInterior: this.inShopInterior,
      bgmPlaying: onDuty,
      isRushHour: isDrinksRushHour(this.getHour()),
      cooldownRemainingSec: this.getCooldownRemainingSec(),
      shiftId: this.shiftId,
      shiftTimeSec: Math.round(this.shiftTimeSec * 100) / 100,
      idleSec: Math.round(this.idleSec * 10) / 10,
      cupsServed: this.cupsServed,
      threeStarCups: this.threeStarCups,
      streak: this.streak,
      maxStreak: this.maxStreak,
      missedTickets: this.missedTickets,
      earningsYuan: payout,
      earningsCapYuan: STAFF_SHIFT_PAY_CAP_YUAN,
      hitCap: this.hitCap,
      tickets: this.ticketRail.listTickets(),
      activeTicketId: this.activeBench?.ticketId ?? null,
      bench: this.activeBench?.getSnapshot() ?? null,
      lastServed: this.lastServed,
      settlement: this.settlement,
      handoffCup:
        this.handoffDrinkId && this.handoffTimerSec > 0
          ? {
              active: true,
              drinkId: this.handoffDrinkId,
              progress: Math.round((1 - this.handoffTimerSec / this.handoffDurationSec) * 1000) / 1000,
            }
          : null,
    }
  }
}
