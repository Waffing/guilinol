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
  recentActions: string[]
}

const LIMIT = 64

function record(): CardGameRecord {
  return {plays: 0, wins: 0, best: 0, lastAt: 0}
}

export function emptyCards(): CardsSave {
  return {
    version: 1,
    games: {zipai: record(), mahjong: record(), doudizhu: record()},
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
  out.recentActions = [...new Set([...local.recentActions, ...cloud.recentActions])].slice(-LIMIT)
  return out
}
