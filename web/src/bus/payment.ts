import {
  cloneSave,
  getActiveSaveSnapshot,
  persistSaveSync,
  type LocalSaveV1,
} from '../game/save.ts'
import { commitWalletBalance } from '../game/commerce.ts'
import { emit, getState } from '../game/state.ts'
import { BUS_FARE_YUAN, type BusRouteId } from './types.ts'

export const BUS_TX_RING_LIMIT = 64

export interface BusLedgerTxRecord {
  txId: string
  idempotencyKey: string
  kind: 'purchase' | 'reward' | 'service' | 'refund' | 'fine'
  delta: number
  balanceAfter: number
  refId: string
  at: number
}

export interface BusSaveLike {
  money: number
  updatedAt: number
  economy: {
    txHistoryRing: BusLedgerTxRecord[]
  }
}

export interface BusWalletBackend<TSave extends BusSaveLike = BusSaveLike> {
  getBalance(): number
  getSnapshot(): TSave
  cloneSnapshot(save: TSave): TSave
  persist(nextSave: TSave): boolean
  commitMoney(money: number): void
  emitMoneyChange(delta: number, balance: number, reason: string, txId: string): void
}

export interface BusFareRequest {
  routeId: BusRouteId
  stopId: number
  fareYuan?: number
  idempotencyKey: string
}

export type BusFareCode =
  | 'OK'
  | 'FREE_TOUR'
  | 'IN_FLIGHT'
  | 'IDEMPOTENT_REPLAY'
  | 'INVALID_REQUEST'
  | 'INSUFFICIENT_FUNDS'
  | 'PERSIST_FAILED'

export interface BusFareResult {
  ok: boolean
  code: BusFareCode
  charged: number
  balanceAfter: number
  txId?: string
  deficit?: number
}

const inFlightLocks = new Set<string>()
let txSeq = 0

function nextBusTxId(nowMs: number): string {
  txSeq = (txSeq + 1) % 100_000
  return `bus_tx_${nowMs}_${String(txSeq).padStart(5, '0')}`
}

function appendTx(save: BusSaveLike, tx: BusLedgerTxRecord): void {
  save.economy.txHistoryRing.push(tx)
  if (save.economy.txHistoryRing.length > BUS_TX_RING_LIMIT) {
    save.economy.txHistoryRing = save.economy.txHistoryRing.slice(-BUS_TX_RING_LIMIT)
  }
}

function findIdempotentTx(
  save: Readonly<BusSaveLike>,
  idempotencyKey: string,
): BusLedgerTxRecord | undefined {
  if (!idempotencyKey) return undefined
  return save.economy.txHistoryRing.find(tx => tx.idempotencyKey === idempotencyKey)
}

export const mainGameBusWallet: BusWalletBackend<LocalSaveV1> = {
  getBalance: () => getState().money,
  getSnapshot: () => getActiveSaveSnapshot(),
  cloneSnapshot: save => cloneSave(save),
  persist: nextSave => persistSaveSync(nextSave),
  commitMoney: money => commitWalletBalance(money),
  emitMoneyChange: (delta, balance, reason, txId) =>
    emit({ type: 'money:change', delta, balance, reason, txId }),
}

/**
 * 桂林公交原子扣费核心（严格遵循 6 步钱包契约，记录为 `kind: 'service'`，零改存档结构）：
 * 1. 同步重入锁 -> `IN_FLIGHT`
 * 2. 幂等重放拦截（同一趟上车最多扣一次） -> `IDEMPOTENT_REPLAY`
 * 3. 校验合法票价（默认 ¥2） -> `INVALID_REQUEST`
 * 4. 余额不足硬拦截（绝不产生负余额） -> `INSUFFICIENT_FUNDS`
 * 5. 先写盘后提交内存态 -> `PERSIST_FAILED` 零脏状态
 * 6. 派发 `money:change` 驱动 HUD 余额刷新
 */
export function chargeBusFareWithWallet<TSave extends BusSaveLike>(
  req: BusFareRequest,
  wallet: BusWalletBackend<TSave>,
  nowMs = Date.now(),
): BusFareResult {
  const fallbackBalance = wallet.getBalance()
  const fare = req?.fareYuan ?? BUS_FARE_YUAN
  if (
    !req ||
    typeof req.idempotencyKey !== 'string' ||
    !req.idempotencyKey.trim() ||
    !Number.isSafeInteger(fare) ||
    fare <= 0
  ) {
    return { ok: false, code: 'INVALID_REQUEST', charged: 0, balanceAfter: fallbackBalance }
  }

  const lockKey = `bus:${req.routeId}:${req.idempotencyKey}`
  if (inFlightLocks.has(lockKey)) {
    return { ok: false, code: 'IN_FLIGHT', charged: 0, balanceAfter: fallbackBalance }
  }
  inFlightLocks.add(lockKey)

  try {
    const baseSave = wallet.getSnapshot()
    const replayed = findIdempotentTx(baseSave, req.idempotencyKey)
    if (replayed) {
      return {
        ok: true,
        code: 'IDEMPOTENT_REPLAY',
        charged: 0,
        balanceAfter: baseSave.money,
        txId: replayed.txId,
      }
    }

    if (baseSave.money < fare) {
      return {
        ok: false,
        code: 'INSUFFICIENT_FUNDS',
        charged: 0,
        balanceAfter: baseSave.money,
        deficit: fare - baseSave.money,
      }
    }

    const balanceAfter = baseSave.money - fare
    const txId = nextBusTxId(nowMs)
    const nextSave = wallet.cloneSnapshot(baseSave)
    nextSave.money = balanceAfter
    nextSave.updatedAt = nowMs
    appendTx(nextSave, {
      txId,
      idempotencyKey: req.idempotencyKey,
      kind: 'service',
      delta: -fare,
      balanceAfter,
      refId: `bus:route:${req.routeId}:stop:${req.stopId}`,
      at: nowMs,
    })

    if (!wallet.persist(nextSave)) {
      return { ok: false, code: 'PERSIST_FAILED', charged: 0, balanceAfter: baseSave.money }
    }

    wallet.commitMoney(balanceAfter)
    wallet.emitMoneyChange(-fare, balanceAfter, `bus_fare:${req.routeId}路`, txId)

    return {
      ok: true,
      code: 'OK',
      charged: fare,
      balanceAfter,
      txId,
    }
  } finally {
    inFlightLocks.delete(lockKey)
  }
}

export function chargeBusFare(
  req: BusFareRequest,
  opts?: { freeTourMode?: boolean; wallet?: BusWalletBackend<LocalSaveV1>; nowMs?: number },
): BusFareResult {
  if (opts?.freeTourMode) {
    return {
      ok: true,
      code: 'FREE_TOUR',
      charged: 0,
      balanceAfter: (opts.wallet ?? mainGameBusWallet).getBalance(),
    }
  }
  return chargeBusFareWithWallet(req, opts?.wallet ?? mainGameBusWallet, opts?.nowMs ?? Date.now())
}

export function canAffordBusFare(
  fareYuan = BUS_FARE_YUAN,
  freeTourMode = false,
  wallet: Pick<BusWalletBackend, 'getBalance'> = mainGameBusWallet,
): boolean {
  if (freeTourMode) return true
  return wallet.getBalance() >= fareYuan
}
