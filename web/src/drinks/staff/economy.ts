export const STAFF_SHIFT_REF_ID = 'mixue_staff_shift'
export const STAFF_MIN_CRAFT_SEC = 3.5
export const STAFF_SHIFT_PAY_CAP_YUAN = 180
export const STAFF_CAP_COOLDOWN_MS = 10 * 60 * 1000
export const STAFF_IDLE_SETTLE_SEC = 60
export const STAFF_PENDING_STORAGE_KEY = 'glol.drinksStaff.pendingShift.v1'
export const STAFF_COOLDOWN_STORAGE_KEY = 'glol.drinksStaff.capCooldownUntil.v1'

export interface CupWageInput {
  readonly drinkPriceYuan: number
  readonly stars: 1 | 2 | 3
  readonly streakBeforeCup: number
  readonly customerPatienceRatio: number
  readonly hour: number
  readonly craftDurationSec: number
}

export interface CupWageBreakdown {
  readonly baseTierYuan: number
  readonly starDeltaYuan: number
  readonly comboBonusYuan: number
  readonly speedBonusYuan: number
  readonly rushBonusYuan: number
  readonly totalYuan: number
  readonly nextStreak: number
  readonly isRushHour: boolean
  readonly rejectedTooFast: boolean
}

export interface ShiftSummaryData {
  readonly shiftId: string
  readonly cupsServed: number
  readonly threeStarCups: number
  readonly maxStreak: number
  readonly missedTickets: number
  readonly rushBonusTotalYuan: number
  readonly rawEarningsYuan: number
  readonly payoutYuan: number
  readonly hitCap: boolean
  readonly settled: boolean
  readonly creditedYuan: number
  readonly balanceAfter?: number
}

export interface PendingShiftRecord {
  readonly shiftId: string
  readonly payoutYuan: number
  readonly cupsServed: number
  readonly updatedAtMs: number
}

export interface StaffRewardRequest {
  readonly source: 'mission_errand'
  readonly refId: string
  readonly amount: number
  readonly idempotencyKey: string
}

export interface StaffRewardResult {
  readonly ok: boolean
  readonly code: string
  readonly credited: number
  readonly balanceAfter?: number
}

export interface StaffRewardCreditor {
  creditReward(req: StaffRewardRequest): StaffRewardResult
}

const FALLBACK_NOOP_CREDITOR: StaffRewardCreditor = {
  creditReward(req) {
    return { ok: true, code: 'OK', credited: req.amount }
  },
}

/** 高峰时段：午高峰 11:30–13:30、晚高峰 17:00–19:30。 */
export function isDrinksRushHour(hour: number): boolean {
  if (!Number.isFinite(hour)) return false
  const h = ((hour % 24) + 24) % 24
  return (h >= 11.5 && h < 13.5) || (h >= 17.0 && h < 19.5)
}

/**
 * 单杯整数元工钱（Opus 5.5 拍板公式）：
 * - 有效制作 `< 3.5s` 记 0 元（防脚本秒点刷钱）；
 * - `clamp(档位 + 星级加减 + 连击 + 快速加成 + 高峰, 1, 9)`：
 *   - 档位：售价 <=5 为 3，6–7 为 4，>=8 为 5
 *   - 星级加减：1★ = -1，2★ = 0，3★ = +1
 *   - 连击（>=2★ 延续，1★ 断连）：min(3, floor(nextStreak / 2))
 *   - 快速加成：>=2★ 且顾客耐心 >= 0.5 时 +1
 *   - 高峰：11:30–13:30 或 17:00–19:30 时 +1
 */
export function computeCupWage(input: CupWageInput): CupWageBreakdown {
  const isRushHour = isDrinksRushHour(input.hour)
  const baseTierYuan = input.drinkPriceYuan <= 5 ? 3 : input.drinkPriceYuan <= 7 ? 4 : 5
  const starDeltaYuan = input.stars === 3 ? 1 : input.stars === 2 ? 0 : -1
  const nextStreak = input.stars >= 2 ? Math.max(0, Math.floor(input.streakBeforeCup)) + 1 : 0
  const comboBonusYuan = input.stars >= 2 ? Math.min(3, Math.floor(nextStreak / 2)) : 0
  const speedBonusYuan = input.stars >= 2 && input.customerPatienceRatio >= 0.5 ? 1 : 0
  const rushBonusYuan = isRushHour ? 1 : 0

  if (!Number.isFinite(input.craftDurationSec) || input.craftDurationSec < STAFF_MIN_CRAFT_SEC) {
    return {
      baseTierYuan,
      starDeltaYuan,
      comboBonusYuan: 0,
      speedBonusYuan: 0,
      rushBonusYuan: 0,
      totalYuan: 0,
      nextStreak,
      isRushHour,
      rejectedTooFast: true,
    }
  }

  const raw = baseTierYuan + starDeltaYuan + comboBonusYuan + speedBonusYuan + rushBonusYuan
  const totalYuan = Math.max(1, Math.min(9, Math.trunc(raw)))

  return {
    baseTierYuan,
    starDeltaYuan,
    comboBonusYuan,
    speedBonusYuan,
    rushBonusYuan,
    totalYuan,
    nextStreak,
    isRushHour,
    rejectedTooFast: false,
  }
}

export function buildShiftIdempotencyKey(shiftId: string, payoutYuan: number): string {
  return `mixue_staff_settle:${shiftId}:${payoutYuan}`
}

export function savePendingShiftToStorage(
  record: PendingShiftRecord | null,
  storage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null,
): void {
  const store = storage ?? (typeof sessionStorage !== 'undefined' ? sessionStorage : null)
  if (!store) return
  try {
    if (!record || record.payoutYuan <= 0) {
      store.removeItem(STAFF_PENDING_STORAGE_KEY)
    } else {
      store.setItem(STAFF_PENDING_STORAGE_KEY, JSON.stringify(record))
    }
  } catch {
    // ignore private-mode storage failures
  }
}

export function readPendingShiftFromStorage(
  storage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null,
): PendingShiftRecord | null {
  const store = storage ?? (typeof sessionStorage !== 'undefined' ? sessionStorage : null)
  if (!store) return null
  try {
    const raw = store.getItem(STAFF_PENDING_STORAGE_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as Partial<PendingShiftRecord>
    if (
      typeof parsed.shiftId !== 'string' ||
      !parsed.shiftId ||
      typeof parsed.payoutYuan !== 'number' ||
      !Number.isSafeInteger(parsed.payoutYuan) ||
      parsed.payoutYuan <= 0
    ) {
      return null
    }
    return {
      shiftId: parsed.shiftId,
      payoutYuan: Math.min(STAFF_SHIFT_PAY_CAP_YUAN, parsed.payoutYuan),
      cupsServed: typeof parsed.cupsServed === 'number' ? Math.max(0, Math.floor(parsed.cupsServed)) : 0,
      updatedAtMs: typeof parsed.updatedAtMs === 'number' ? parsed.updatedAtMs : Date.now(),
    }
  } catch {
    return null
  }
}

export function readCapCooldownUntilMs(
  storage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null,
): number {
  const store = storage ?? (typeof sessionStorage !== 'undefined' ? sessionStorage : null)
  if (!store) return 0
  try {
    const raw = store.getItem(STAFF_COOLDOWN_STORAGE_KEY)
    const val = raw ? Number(raw) : 0
    return Number.isFinite(val) ? val : 0
  } catch {
    return 0
  }
}

export function writeCapCooldownUntilMs(
  untilMs: number,
  storage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null,
): void {
  const store = storage ?? (typeof sessionStorage !== 'undefined' ? sessionStorage : null)
  if (!store) return
  try {
    if (untilMs <= 0) store.removeItem(STAFF_COOLDOWN_STORAGE_KEY)
    else store.setItem(STAFF_COOLDOWN_STORAGE_KEY, String(Math.floor(untilMs)))
  } catch {
    // ignore storage errors
  }
}

export interface SettleShiftWalletResult {
  readonly ok: boolean
  readonly creditedYuan: number
  readonly idempotentReplay: boolean
  readonly balanceAfter?: number
}

/**
 * 每班一次性入账主线整数元钱包（照交通执勤 `mission_errand` + 固定 `refId` 先例，`commerce.ts` 零修改）。
 */
export function settleStaffShiftToWallet(
  shiftId: string,
  rawPayoutYuan: number,
  opts?: {
    creditor?: StaffRewardCreditor
    storage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null
    hitCap?: boolean
    nowMs?: number
  },
): SettleShiftWalletResult {
  const payout = Math.max(0, Math.min(STAFF_SHIFT_PAY_CAP_YUAN, Math.trunc(rawPayoutYuan)))
  if (payout <= 0) {
    savePendingShiftToStorage(null, opts?.storage)
    return { ok: true, creditedYuan: 0, idempotentReplay: false }
  }
  const creditor = opts?.creditor ?? FALLBACK_NOOP_CREDITOR
  const res = creditor.creditReward({
    source: 'mission_errand',
    refId: STAFF_SHIFT_REF_ID,
    amount: payout,
    idempotencyKey: buildShiftIdempotencyKey(shiftId, payout),
  })
  if (res.ok) {
    savePendingShiftToStorage(null, opts?.storage)
    if (opts?.hitCap) {
      writeCapCooldownUntilMs((opts.nowMs ?? Date.now()) + STAFF_CAP_COOLDOWN_MS, opts.storage)
    }
  }
  return {
    ok: res.ok,
    creditedYuan: res.credited,
    idempotentReplay: res.code === 'IDEMPOTENT_REPLAY',
    balanceAfter: res.balanceAfter,
  }
}

/** 页面重新加载时用原班次幂等键自动补结未收工的待发工钱。 */
export function reconcilePendingStaffShift(opts?: {
  creditor?: StaffRewardCreditor
  storage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null
}): SettleShiftWalletResult | null {
  const pending = readPendingShiftFromStorage(opts?.storage)
  if (!pending) return null
  return settleStaffShiftToWallet(pending.shiftId, pending.payoutYuan, {
    creditor: opts?.creditor,
    storage: opts?.storage,
    hitCap: pending.payoutYuan >= STAFF_SHIFT_PAY_CAP_YUAN,
  })
}
