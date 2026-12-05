/**
 * IDOK-934 客户端结算：把本地账本（存档 `economy.txHistoryRing`）里还没交给服务端的交易提交到
 * `POST /api/economy/settle`。本地照常先记账保证手感；服务端裁定后，下一次拉云存档时余额以服务端钱包为准，
 * 被拒绝的交易随之从余额里消失。规则见 lib/economy.ts、docs/economy.md。
 *
 * 只在登录后由 cloud-session 调用。游客的钱只在本地，登录时按 `guest-merge` 一次性折算。
 */
import {SETTLE_BATCH_MAX, parseSettleBatch, type SettleEvidence, type SettleTx} from '../../../lib/economy'
import {SAVE_STORAGE_KEY} from './save'

const ACK_PREFIX = 'glol.economy.acked.'
const EVIDENCE_KEY = 'glol.economy.evidence'
/** 游客进度并入账号时由 cloud-session 写下：{owner, money}。 */
export const GUEST_MERGE_KEY = 'glol.economy.guest'
const ACK_LIMIT = 512
const EVIDENCE_LIMIT = 64

type RingTx = {idempotencyKey: string; kind: SettleTx['kind']; delta: number; refId: string; at: number}

const readJson = <T>(key: string, fallback: T): T => {
  try {
    const raw = localStorage.getItem(key)
    return raw === null ? fallback : (JSON.parse(raw) as T)
  } catch {
    return fallback
  }
}

/** 任务奖励的证据（开始、结束时间），在记账时登记，提交时一起带上。 */
export function noteSettleEvidence(key: string, evidence: SettleEvidence): void {
  if (typeof localStorage === 'undefined') return
  const map = readJson<Record<string, SettleEvidence>>(EVIDENCE_KEY, {})
  map[key] = evidence
  const keys = Object.keys(map)
  for (const old of keys.slice(0, Math.max(0, keys.length - EVIDENCE_LIMIT))) delete map[old]
  try { localStorage.setItem(EVIDENCE_KEY, JSON.stringify(map)) } catch {}
}

function ringOf(): RingTx[] {
  const save = readJson<{economy?: {txHistoryRing?: RingTx[]}} | null>(SAVE_STORAGE_KEY, null)
  const ring = save?.economy?.txHistoryRing
  return Array.isArray(ring) ? ring : []
}

/** 单笔能否被服务端解析（格式不对的整批会被拒，所以本地先筛掉并直接标记为已处理）。 */
function toSettle(tx: RingTx, evidence: Record<string, SettleEvidence>): SettleTx | null {
  const candidate = {key: tx.idempotencyKey, kind: tx.kind, delta: tx.delta, refId: tx.refId, at: tx.at, ...(evidence[tx.idempotencyKey] ? {evidence: evidence[tx.idempotencyKey]} : {})}
  const parsed = parseSettleBatch({txs: [candidate]})
  return parsed.ok ? parsed.txs[0] : null
}

export type SettleOutcome = 'disabled' | 'baseline' | 'settled' | 'idle' | 'failed'

/**
 * 提交未结算的交易。第一次在这台设备上为某账号运行时，只把现有账本记为基线（老交易已体现在云存档余额里），
 * 若刚把游客进度并入该账号，就按游客合并规则折算一次。
 */
export async function settleEconomy(owner: string, headers: Record<string, string>, signal: AbortSignal): Promise<SettleOutcome> {
  const ackKey = ACK_PREFIX + owner
  const stored = readJson<string[] | null>(ackKey, null)
  const ring = ringOf()
  const post = (path: string, body: unknown) => fetch(path, {method: 'POST', headers: {...headers, 'Content-Type': 'application/json'}, body: JSON.stringify(body), signal})
  if (!stored) {
    const guest = readJson<{owner?: string; money?: number} | null>(GUEST_MERGE_KEY, null)
    if (guest?.owner === owner) {
      const res = await post('/api/economy/guest-merge', {money: guest.money})
      if (res.status === 503) return 'disabled'
      if (!res.ok) return 'failed'
      localStorage.removeItem(GUEST_MERGE_KEY)
    }
    localStorage.setItem(ackKey, JSON.stringify(ring.map(tx => tx.idempotencyKey).slice(-ACK_LIMIT)))
    return 'baseline'
  }
  const acked = new Set(stored)
  const evidence = readJson<Record<string, SettleEvidence>>(EVIDENCE_KEY, {})
  const pending: SettleTx[] = []
  for (const tx of [...ring].sort((a, b) => a.at - b.at)) {
    if (acked.has(tx.idempotencyKey)) continue
    const settle = toSettle(tx, evidence)
    if (settle) pending.push(settle)
    else acked.add(tx.idempotencyKey)
  }
  let outcome: SettleOutcome = pending.length ? 'settled' : 'idle'
  for (let i = 0; i < pending.length; i += SETTLE_BATCH_MAX) {
    const batch = pending.slice(i, i + SETTLE_BATCH_MAX)
    const res = await post('/api/economy/settle', {txs: batch})
    if (res.status === 503) { outcome = 'disabled'; break }
    if (!res.ok) { outcome = 'failed'; break }
    for (const tx of batch) acked.add(tx.key)
  }
  localStorage.setItem(ackKey, JSON.stringify([...acked].slice(-ACK_LIMIT)))
  return outcome
}
