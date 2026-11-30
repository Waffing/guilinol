/** 牌局联机协议：所有消息共用一个 t='cards' 信封，服务端只需按房间/全体转发，不解析业务。 */
import type {CardGameId} from './save-block'
import type {GameState} from './types'

export type CardsPacketKind =
  | 'create' | 'join' | 'leave' | 'ready' | 'invite' | 'invite_res'
  | 'start' | 'action' | 'state' | 'resync' | 'dismiss' | 'peek' | 'info'

export interface CardsRoomSeat {
  uid: number
  name: string
  human: boolean
  ready: boolean
}

export interface CardsPacket {
  t: 'cards'
  k: CardsPacketKind
  roomId: string
  from: number
  name: string
  /** 定向邀请的 uid；没有就是房间广播。 */
  to?: number
  req?: string
  ok?: boolean
  game?: CardGameId
  stake?: number
  seat?: number
  seed?: number
  roundId?: string
  seats?: CardsRoomSeat[]
  action?: string
  selection?: number[]
  seq?: number
  /** 每条快照只对一个座位可见（手牌按座位过滤）。 */
  viewer?: number
  state?: GameState
  reason?: string
}

const KINDS = new Set<CardsPacketKind>([
  'create', 'join', 'leave', 'ready', 'invite', 'invite_res', 'start', 'action', 'state', 'resync', 'dismiss', 'peek', 'info',
])

/** 服务端转发的包不可信：只认这里白名单里的字段与类型。 */
export function parseCardsPacket(value: unknown): CardsPacket | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const raw = value as Record<string, unknown>
  if (raw.t !== 'cards' || typeof raw.k !== 'string' || !KINDS.has(raw.k as CardsPacketKind)) return null
  if (typeof raw.roomId !== 'string' || raw.roomId.length > 64) return null
  const from = Number(raw.from)
  if (!Number.isSafeInteger(from) || from < 0) return null
  const packet: CardsPacket = {
    t: 'cards', k: raw.k as CardsPacketKind, roomId: raw.roomId, from,
    name: typeof raw.name === 'string' ? raw.name.slice(0, 32) : `玩家${from}`,
  }
  const optional = ['to', 'seat', 'seed', 'seq', 'viewer'] as const
  for (const key of optional) {
    const n = Number(raw[key])
    if (Number.isSafeInteger(n) && n >= 0) packet[key] = n
  }
  if (typeof raw.req === 'string' && raw.req.length <= 64) packet.req = raw.req
  if (typeof raw.ok === 'boolean') packet.ok = raw.ok
  if (raw.game === 'zipai' || raw.game === 'mahjong' || raw.game === 'doudizhu') packet.game = raw.game
  const stake = Number(raw.stake)
  if (Number.isSafeInteger(stake) && stake >= 0 && stake <= 100000) packet.stake = stake
  if (typeof raw.roundId === 'string' && raw.roundId.length <= 64) packet.roundId = raw.roundId
  if (typeof raw.action === 'string' && raw.action.length <= 32) packet.action = raw.action
  if (typeof raw.reason === 'string' && raw.reason.length <= 64) packet.reason = raw.reason
  if (Array.isArray(raw.selection) && raw.selection.length <= 64 && raw.selection.every(n => Number.isSafeInteger(n) && n >= 0 && n < 64)) {
    packet.selection = raw.selection as number[]
  }
  if (Array.isArray(raw.seats) && raw.seats.length <= 4) {
    packet.seats = raw.seats.filter((entry): entry is CardsRoomSeat => {
      if (!entry || typeof entry !== 'object') return false
      const s = entry as Record<string, unknown>
      return Number.isSafeInteger(Number(s.uid)) && Number(s.uid) >= 0 && typeof s.name === 'string' && s.name.length <= 32
    }).map(s => ({uid: Number(s.uid), name: String(s.name).slice(0, 32), human: !!s.human, ready: !!s.ready}))
  }
  if (raw.state && typeof raw.state === 'object' && !Array.isArray(raw.state)) {
    const s = raw.state as Record<string, unknown>
    if (s.game === 'zipai' || s.game === 'mahjong' || s.game === 'doudizhu') {
      const serialized = JSON.stringify(s)
      if (serialized.length <= 120000) packet.state = JSON.parse(serialized) as GameState
    }
  }
  return packet
}
