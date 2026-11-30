/**
 * 联机快照压缩：每张牌只发牌 ID，收到再按 ID 还原；牌墙不发，日志只留最后几条。
 * 实时服务每条消息上限 4 KB，一手麻将原样发要 15 KB。
 */
import {buildDeck as mahjongDeck} from './rules/mahjong'
import {buildDeck as zipaiDeck} from './rules/zipai'
import {buildDeck as doudizhuDeck} from './rules/doudizhu'
import type {CardView, GameState} from './types'

let table: Map<string, CardView> | null = null
const lookup = (): Map<string, CardView> =>
  table ??= new Map([...mahjongDeck(), ...zipaiDeck(), ...doudizhuDeck()].map(c => [c.id, c]))

const isCard = (v: unknown): v is CardView => !!v && typeof v === 'object' &&
  typeof (v as CardView).id === 'string' && typeof (v as CardView).rank === 'number' && 'label' in v
const isBack = (id: string): boolean => /^back-[\w-]{1,24}$/.test(id)

function pack(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(pack)
  if (isCard(v)) return lookup().has(v.id) || isBack(v.id) ? v.id : v
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, pack(x)]))
  return v
}

function unpack(v: unknown): unknown {
  if (typeof v === 'string') {
    const card = lookup().get(v)
    if (card) return {...card}
    return isBack(v) ? {id: v, label: '', rank: 0, color: 'black'} : v
  }
  if (Array.isArray(v)) return v.map(unpack)
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, unpack(x)]))
  return v
}

/** 发给某个座位之前调用（手牌已按座位遮好）。 */
export function packState(s: GameState): GameState {
  // 麻将的打出牌和各家牌河是同一批牌，只发牌河。
  const rivers = Array.isArray((s.data as {rivers?: unknown}).rivers)
  return pack({...s, pool: [], log: s.log.slice(-2), discard: rivers ? [] : s.discard}) as GameState
}
export function unpackState(raw: GameState): GameState {
  const s = unpack(raw) as GameState
  const rivers = (s.data as {rivers?: CardView[][]}).rivers
  if (Array.isArray(rivers) && !s.discard.length) s.discard = rivers.flat()
  return s
}
