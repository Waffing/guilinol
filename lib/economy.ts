/**
 * 服务端权威经济的共用规则（IDOK-934），前后端共用，纯函数、不碰数据库。
 *
 * 模型：客户端照常本地记账（保证手感），每笔金额变动生成一条交易（与存档 `economy.txHistoryRing` 同形），
 * 登录后提交给 `POST /api/economy/settle`。服务端逐笔用 `judgeTx` 裁定，入账到流水表，返回权威余额；
 * 云存档里的 `money` 一律以服务端钱包为准，客户端写进 localStorage 或请求体的钱不会进服务端。
 *
 * 这里只放公开的结算规则（价格、上限、时长下限、幂等）。更细的作弊检测规则放私有仓库，
 * 通过 `JudgeContext.rules` 覆盖默认上限或在服务端额外拦截，不写进公开仓库。
 * 文档：docs/economy.md。
 */

export const ECONOMY_START_MONEY = 200
export const ECONOMY_MAX_MONEY = 99_999_999
/** 游客登录合并时，本地多出来的钱最多折算入账这么多（一次性，每个账号一次）。 */
export const GUEST_MERGE_CAP = 2_000
/** 一次 settle 最多提交几笔。 */
export const SETTLE_BATCH_MAX = 32
/** 交易时间允许比服务端时钟早多久（离线补交）、晚多久（时钟偏差）。 */
export const SETTLE_PAST_MS = 7 * 86_400_000
export const SETTLE_FUTURE_MS = 5 * 60_000
/** 任务时长下限按直线距离 ÷ 这个速度估算（m/s，约 160 km/h，比游戏里任何载具都快）。 */
export const MAX_GROUND_SPEED_MPS = 45

/** 客户端可提交的交易种类（与 web/src/game/save.ts `LedgerTxRecord.kind` 一致）。 */
export const CLIENT_KINDS = ['purchase', 'reward', 'service', 'refund', 'fine'] as const
export type ClientKind = (typeof CLIENT_KINDS)[number]
/** 只有服务端会写的种类：期初余额、游客合并、管理员调整、冲正。 */
export type ServerKind = 'opening' | 'guest_merge' | 'adjust' | 'reversal'
export type LedgerKind = ClientKind | ServerKind

export interface SettleEvidence {
  /** 任务开始、结束的客户端时间（毫秒）。任务奖励必填。 */
  startedAt?: number
  finishedAt?: number
}

export interface SettleTx {
  /** 幂等键，同一账号内唯一（存档里的 idempotencyKey）。 */
  key: string
  kind: ClientKind
  /** 客户端算出的金额变化，正数入账、负数扣款。 */
  delta: number
  /** `来源:引用`，如 `mission_delivery:noodle-01`、`fishing:sale`、`outfit_item:hat-01`。 */
  refId: string
  /** 客户端记账时间（毫秒）。 */
  at: number
  evidence?: SettleEvidence
}

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v)
const isInt = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v)
const KEY_RE = /^[\w.:\-]{1,160}$/
const REF_RE = /^[\w.:\-]{1,120}$/

/** 解析 settle 请求体。返回交易列表，或第一处错误的原因。 */
export function parseSettleBatch(body: unknown): {ok: true; txs: SettleTx[]} | {ok: false; reason: string} {
  if (!isObj(body) || !Array.isArray(body.txs)) return {ok: false, reason: 'not_batch'}
  if (body.txs.length === 0 || body.txs.length > SETTLE_BATCH_MAX) return {ok: false, reason: 'batch_size'}
  const txs: SettleTx[] = []
  const seen = new Set<string>()
  for (const raw of body.txs) {
    if (!isObj(raw)) return {ok: false, reason: 'tx'}
    const {key, kind, delta, refId, at, evidence} = raw
    if (typeof key !== 'string' || !KEY_RE.test(key) || seen.has(key)) return {ok: false, reason: 'key'}
    if (!CLIENT_KINDS.includes(kind as ClientKind)) return {ok: false, reason: 'kind'}
    if (!isInt(delta) || delta === 0 || Math.abs(delta) > ECONOMY_MAX_MONEY) return {ok: false, reason: 'delta'}
    if (typeof refId !== 'string' || !REF_RE.test(refId)) return {ok: false, reason: 'ref'}
    if (!isInt(at) || at <= 0) return {ok: false, reason: 'at'}
    let ev: SettleEvidence | undefined
    if (evidence !== undefined) {
      if (!isObj(evidence)) return {ok: false, reason: 'evidence'}
      const {startedAt, finishedAt} = evidence
      if ((startedAt !== undefined && !isInt(startedAt)) || (finishedAt !== undefined && !isInt(finishedAt))) return {ok: false, reason: 'evidence'}
      ev = {startedAt: startedAt as number | undefined, finishedAt: finishedAt as number | undefined}
    }
    seen.add(key)
    txs.push({key, kind: kind as ClientKind, delta, refId, at, ...(ev ? {evidence: ev} : {})})
  }
  return {ok: true, txs}
}

/** `refId` 的来源前缀（第一个冒号之前）和其余部分。 */
export function splitRef(refId: string): {source: string; rest: string} {
  const i = refId.indexOf(':')
  return i < 0 ? {source: refId, rest: ''} : {source: refId.slice(0, i), rest: refId.slice(i + 1)}
}

/** 一类入账来源的上限：单笔、每个自然日（北京时间）、同一 refId 两笔之间的最短间隔。 */
export interface RewardRule {
  maxPerTx: number
  maxPerDay: number
  minGapMs?: number
  /** 同一 refId 一个账号只能入账一次（观景点赏金）。 */
  once?: true
}

/**
 * 非任务表来源的入账规则，键为 `来源` 或 `来源:引用`（更具体的优先）。
 * 数值按现有玩法的单笔最大值留余量定，不改变正常玩家的收入；不在表里的正数来源一律拒绝。
 */
export const REWARD_RULES: Readonly<Record<string, RewardRule>> = {
  spot_bounty: {maxPerTx: 120, maxPerDay: 120 * 60, once: true},
  achievement: {maxPerTx: 20_000, maxPerDay: 50_000},
  fishing: {maxPerTx: 3_000, maxPerDay: 20_000},
  cards: {maxPerTx: 5_000, maxPerDay: 30_000},
  shared_ebike_compensation: {maxPerTx: 200, maxPerDay: 1_000, minGapMs: 10 * 60_000},
  'mission_errand:mixue_staff_shift': {maxPerTx: 180, maxPerDay: 180 * 30, minGapMs: 60_000},
  'mission_errand:traffic_duty_jiefang': {maxPerTx: 3_000, maxPerDay: 15_000, minGapMs: 60_000},
}

export function rewardRuleFor(refId: string, rules: Readonly<Record<string, RewardRule>> = REWARD_RULES): RewardRule | null {
  const {source, rest} = splitRef(refId)
  return rules[`${source}:${rest}`] ?? rules[source] ?? null
}

/** 任务定义里结算要用到的字段（web/src/missions/*.json）。 */
export interface MissionLike {
  id: string
  line: 'noodle' | 'errand' | 'taxi' | 'race'
  steps: readonly {at: readonly [number, number]; timer?: number; meterM?: number}[]
  reward: number
  fullSoupBonus?: number
  repeatReward?: number
  repeatFullSoupBonus?: number
}

export const MISSION_SOURCES = ['mission_delivery', 'mission_errand', 'mission_taxi', 'mission_race', 'mission_first_clear'] as const
/** 骑手补贴倍数，与 web/src/game/commerce.ts `RIDER_BONUS_MULTIPLIER` 一致。 */
export const RIDER_BONUS = 1.3
/** 出租计价上限，与 web/src/game/missions.ts 每段 `maxMeters`、`maxSeconds` 一致。 */
export const TAXI_METER_SLACK = 1.3
export const TAXI_MIN_SPEED_MPS = 40 / 3.6

function pathMeters(m: MissionLike): number {
  let total = 0
  for (let i = 1; i < m.steps.length; i++) {
    const [x0, z0] = m.steps[i - 1].at, [x1, z1] = m.steps[i].at
    total += Math.hypot(x1 - x0, z1 - z0)
  }
  return total
}

/** 一次任务最多能拿多少（首通或重复）：基础 + 满汤奖励，米粉含骑手补贴，出租含计价器上限。 */
export function missionPayoutCap(m: MissionLike, firstClear: boolean): number {
  const base = firstClear ? m.reward : (m.repeatReward ?? Math.round(m.reward * (m.line === 'noodle' ? 0.55 : 0.45)))
  if (m.line === 'noodle') {
    const bonus = firstClear ? (m.fullSoupBonus ?? 0) : (m.repeatFullSoupBonus ?? Math.round((m.fullSoupBonus ?? 0) * 0.65))
    return Math.round((base + bonus) * RIDER_BONUS)
  }
  if (m.line === 'taxi') {
    // 计价：每米 0.08 元 + 每秒 0.1 元（web/src/game/missions.ts taxiFare）。客户端每段里程最多计登记里程的 1.3 倍，
    // 时间最多计这段里程按 40 km/h 走完的秒数；这里按同样的上限算，没登记里程的任务用直线 ×2。
    const registered = m.steps.reduce((s, st) => s + (st.meterM ?? 0), 0) || pathMeters(m) * 2
    const meters = registered * TAXI_METER_SLACK
    return base + Math.ceil(meters * 0.08 + (meters / TAXI_MIN_SPEED_MPS) * 0.1)
  }
  return base
}

/** 任务从开始到结束至少要多久（毫秒）：沿各步直线距离 ÷ 最高地面速度。 */
export function missionMinDurationMs(m: MissionLike): number {
  return Math.floor((pathMeters(m) / MAX_GROUND_SPEED_MPS) * 1000)
}

/** 北京时间自然日编号，用来按天累计上限。 */
export function shanghaiDay(ms: number): number {
  return Math.floor((ms + 8 * 3_600_000) / 86_400_000)
}

export type JudgeCode =
  | 'OK'
  | 'UNKNOWN_SOURCE'
  | 'KIND_MISMATCH'
  | 'OVER_TX_CAP'
  | 'OVER_DAY_CAP'
  | 'TOO_SOON'
  | 'ALREADY_CLAIMED'
  | 'TOO_FAST'
  | 'BAD_TIME'
  | 'NO_PURCHASE'
  | 'INSUFFICIENT_FUNDS'

/** 服务端裁定一笔交易时需要的上下文，由服务端从数据库读出后传入。 */
export interface JudgeContext {
  now: number
  /** 当前权威余额。 */
  balance: number
  /** refId 指向任务表时传入任务定义。 */
  mission?: MissionLike | null
  /** 该账号是否已领过此任务的首通奖励。 */
  firstClearClaimed?: boolean
  /** 同一规则键今天已入账的总额。 */
  dayTotal?: number
  /** 同一 refId 上一次入账的服务端时间（毫秒）。 */
  lastAt?: number | null
  /** 同一 refId 是否已有入账（`once` 规则）。 */
  claimedBefore?: boolean
  /** 退款：同一 refId 已扣款总额减去已退款总额。 */
  refundable?: number
  /** 覆盖默认规则表（私有仓库可以收紧）。 */
  rules?: Readonly<Record<string, RewardRule>>
}

export type Judgement = {ok: true; delta: number} | {ok: false; code: Exclude<JudgeCode, 'OK'>}

/**
 * 裁定一笔交易，返回实际入账金额。规则：
 *  - 扣款（purchase/service/fine）：余额不够时罚款扣到 0，购买和服务拒绝；扣款不会让余额变多，只记账。
 *  - 退款：不能超过同一 refId 已扣、未退的金额。
 *  - 入账（reward）：任务按任务表算上限并检查用时；其它来源查 `REWARD_RULES`，不在表里一律拒绝。
 */
export function judgeTx(tx: SettleTx, ctx: JudgeContext): Judgement {
  if (tx.at > ctx.now + SETTLE_FUTURE_MS || tx.at < ctx.now - SETTLE_PAST_MS) return {ok: false, code: 'BAD_TIME'}
  if (tx.kind === 'purchase' || tx.kind === 'service' || tx.kind === 'fine') {
    if (tx.delta >= 0) return {ok: false, code: 'KIND_MISMATCH'}
    const cost = -tx.delta
    if (cost <= ctx.balance) return {ok: true, delta: -cost}
    if (tx.kind === 'fine') return {ok: true, delta: -ctx.balance}
    return {ok: false, code: 'INSUFFICIENT_FUNDS'}
  }
  if (tx.delta <= 0) return {ok: false, code: 'KIND_MISMATCH'}
  const room = ECONOMY_MAX_MONEY - ctx.balance
  if (tx.kind === 'refund') {
    const refundable = ctx.refundable ?? 0
    if (refundable <= 0) return {ok: false, code: 'NO_PURCHASE'}
    if (tx.delta > refundable) return {ok: false, code: 'OVER_TX_CAP'}
    return {ok: true, delta: Math.min(tx.delta, room)}
  }
  const {source} = splitRef(tx.refId)
  if (ctx.mission && (MISSION_SOURCES as readonly string[]).includes(source)) {
    const firstClear = source === 'mission_first_clear'
    if (firstClear && ctx.firstClearClaimed) return {ok: false, code: 'ALREADY_CLAIMED'}
    if (tx.delta > missionPayoutCap(ctx.mission, firstClear)) return {ok: false, code: 'OVER_TX_CAP'}
    const {startedAt, finishedAt} = tx.evidence ?? {}
    if (startedAt === undefined || finishedAt === undefined || finishedAt < startedAt || finishedAt > tx.at + 60_000) return {ok: false, code: 'BAD_TIME'}
    if (finishedAt - startedAt < missionMinDurationMs(ctx.mission)) return {ok: false, code: 'TOO_FAST'}
    if (ctx.lastAt != null && ctx.now - ctx.lastAt < missionMinDurationMs(ctx.mission)) return {ok: false, code: 'TOO_SOON'}
    return {ok: true, delta: Math.min(tx.delta, room)}
  }
  const rule = rewardRuleFor(tx.refId, ctx.rules)
  if (!rule) return {ok: false, code: 'UNKNOWN_SOURCE'}
  if (rule.once && ctx.claimedBefore) return {ok: false, code: 'ALREADY_CLAIMED'}
  if (tx.delta > rule.maxPerTx) return {ok: false, code: 'OVER_TX_CAP'}
  if ((ctx.dayTotal ?? 0) + tx.delta > rule.maxPerDay) return {ok: false, code: 'OVER_DAY_CAP'}
  if (rule.minGapMs && ctx.lastAt != null && ctx.now - ctx.lastAt < rule.minGapMs) return {ok: false, code: 'TOO_SOON'}
  return {ok: true, delta: Math.min(tx.delta, room)}
}

/**
 * 游客登录合并：本地钱比起始资金多出来的部分折算入账，最多 `GUEST_MERGE_CAP`，每个账号一次。
 * 本地值无效或不多于起始资金时返回 0。
 */
export function guestMergeCredit(localMoney: unknown, alreadyMerged: boolean): number {
  if (alreadyMerged || !isInt(localMoney) || localMoney <= ECONOMY_START_MONEY) return 0
  return Math.min(GUEST_MERGE_CAP, localMoney - ECONOMY_START_MONEY)
}

/** 期初余额：现有云存档的 `money` 截到合法范围；没有游戏存档的账号按起始资金。 */
export function openingBalance(save: unknown): number {
  const money = isObj(save) ? save.money : undefined
  if (!isInt(money)) return ECONOMY_START_MONEY
  return Math.max(0, Math.min(ECONOMY_MAX_MONEY, money))
}
