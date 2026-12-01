/** 牌局存档块：只存战绩与幂等键，金币仍走主存档的 money + economy.txHistoryRing。 */
export const CARD_GAME_IDS = ['zipai', 'mahjong', 'doudizhu'] as const
export type CardGameId = (typeof CARD_GAME_IDS)[number]

export interface CardGameRecord {
  plays: number
  wins: number
  best: number
  lastAt: number
}

export interface CardsSave {
  version: 1
  games: Record<CardGameId, CardGameRecord>
  /** 最近一次领到每日首胜奖励的北京日期（YYYY-MM-DD），空串 = 还没领过 */
  bonusDay: string
  recentActions: string[]
}

const LIMIT = 64

/** 每天（北京时间）第一次赢牌额外给的奖励，三款游戏合计一天一次。 */
export const DAILY_WIN_BONUS = 50
export const beijingDay = (at: number): string => new Date(at + 8 * 3600_000).toISOString().slice(0, 10)

/** 把一局战绩记进存档块，返回应入账金额（赢牌时可能含每日首胜奖励）。 */
export function recordRound(block: CardsSave, game: CardGameId, delta: number, win: boolean, at: number): {delta: number; bonus: number} {
  const rec = block.games[game]
  rec.plays += 1
  if (win) rec.wins += 1
  rec.best = Math.max(rec.best, delta)
  rec.lastAt = at
  const day = beijingDay(at)
  // 日期只往后走：把系统时间往回调领不到第二次。
  const bonus = win && day > block.bonusDay ? DAILY_WIN_BONUS : 0
  if (bonus) block.bonusDay = day
  return {delta: delta + bonus, bonus}
}

function record(): CardGameRecord {
  return {plays: 0, wins: 0, best: 0, lastAt: 0}
}

export function emptyCards(): CardsSave {
  return {
    version: 1,
    games: {zipai: record(), mahjong: record(), doudizhu: record()},
    bonusDay: '',
    recentActions: [],
  }
}

const count = (value: unknown): number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : 0

/** 旧存档 / 云档没有 cards 字段时给全零战绩；坏字段逐项清洗。 */
export function readCards(raw: unknown): CardsSave {
  const base = emptyCards()
  if (!raw || typeof raw !== 'object') return base
  const data = raw as Partial<CardsSave>
  for (const id of CARD_GAME_IDS) {
    const src = data.games?.[id]
    if (!src || typeof src !== 'object') continue
    base.games[id] = {
      plays: count(src.plays),
      wins: count(src.wins),
      best: count(src.best),
      lastAt: count(src.lastAt),
    }
  }
  base.bonusDay = typeof data.bonusDay === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(data.bonusDay) ? data.bonusDay : ''
  base.recentActions = Array.isArray(data.recentActions)
    ? [...new Set(data.recentActions.filter((v): v is string => typeof v === 'string' && !!v))].slice(-LIMIT)
    : []
  return base
}

/** 云合并：战绩取两边最大值（只增不减），幂等键取并集。 */
export function mergeCards(local: CardsSave, cloud: CardsSave): CardsSave {
  const out = emptyCards()
  for (const id of CARD_GAME_IDS) {
    const a = local.games[id]
    const b = cloud.games[id]
    out.games[id] = {
      plays: Math.max(a.plays, b.plays),
      wins: Math.max(a.wins, b.wins),
      best: Math.max(a.best, b.best),
      lastAt: Math.max(a.lastAt, b.lastAt),
    }
  }
  out.bonusDay = local.bonusDay > cloud.bonusDay ? local.bonusDay : cloud.bonusDay
  out.recentActions = [...new Set([...local.recentActions, ...cloud.recentActions])].slice(-LIMIT)
  return out
}
