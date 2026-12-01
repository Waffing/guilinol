/**
 * 聊天里的牌局邀请卡片。邀请就是一条普通聊天消息，格式固定，客户端认出来就画成卡片：
 * 【牌局】桂柳麻将 底注¥50 1/4人 房号cr-255s-k3x9qa
 * 卡片显示的人数会向房主实时询问（peek → info）；这个文件很轻，不加载牌局本体。
 */
import type {CardGameId} from './save-block'

const NAMES: Record<CardGameId, string> = {mahjong: '桂柳麻将', zipai: '桂林字牌', doudizhu: '欢乐斗地主'}
const SEAL: Record<CardGameId, string> = {mahjong: '麻', zipai: '字', doudizhu: '斗'}
const RE = /^【牌局】(桂柳麻将|桂林字牌|欢乐斗地主) 底注¥(\d{1,6}) (\d)\/(\d)人 房号(cr-[a-z0-9]{1,10}-[a-z0-9]{1,12})$/

export interface ChatInvite {game: CardGameId; stake: number; humans: number; size: number; roomId: string}

export function inviteText(v: ChatInvite): string {
  return `【牌局】${NAMES[v.game]} 底注¥${v.stake} ${v.humans}/${v.size}人 房号${v.roomId}`
}

export function parseInvite(text: string): ChatInvite | null {
  const m = RE.exec(text.trim())
  if (!m) return null
  const game = (Object.keys(NAMES) as CardGameId[]).find(id => NAMES[id] === m[1])!
  return {game, stake: Number(m[2]), humans: Number(m[3]), size: Number(m[4]), roomId: m[5]}
}

type Live = {humans: number; size: number; stage: string; at: number} | {gone: true; at: number}
const live = new Map<string, Live>()
const asked = new Map<string, number>()
let listening = false
let myUid = 0

function listen(): void {
  if (listening) return
  listening = true
  addEventListener('glol:cards-net', event => {
    const p = (event as CustomEvent<{k?: string; roomId?: string; to?: number; seats?: {human?: boolean}[]; reason?: string}>).detail
    if (p?.k !== 'info' && p?.k !== 'dismiss' || typeof p.roomId !== 'string') return
    if (p.to && myUid && p.to !== myUid) return
    if (p.k === 'dismiss') live.set(p.roomId, {gone: true, at: Date.now()})
    else {
      const seats = Array.isArray(p.seats) ? p.seats.slice(0, 4) : []
      live.set(p.roomId, {humans: seats.filter(s => s?.human).length, size: seats.length, stage: String(p.reason ?? ''), at: Date.now()})
    }
    paintAll(p.roomId)
  })
}

/** 向房主问一次人数；同一房间 8 秒内只问一次，6 秒没回就当房间已散。 */
function peek(roomId: string): void {
  const now = Date.now()
  if (now - (asked.get(roomId) ?? 0) < 8000) return
  asked.set(roomId, now)
  dispatchEvent(new CustomEvent('glol:cards-send', {detail: {t: 'cards', k: 'peek', roomId, from: myUid, name: ''}}))
  setTimeout(() => {
    const got = live.get(roomId)
    if (!got || got.at < now) { live.set(roomId, {gone: true, at: Date.now()}); paintAll(roomId) }
  }, 6000)
}

function paint(card: HTMLElement, v: ChatInvite): void {
  const got = live.get(v.roomId)
  const count = card.querySelector('.chat-cards-count')!
  const join = card.querySelector<HTMLButtonElement>('.chat-cards-join')!
  const mine = card.dataset.mine === '1'
  let label = '加入', state = 'open'
  if (got && 'gone' in got) { label = '已结束'; state = 'gone' }
  else if (got) {
    count.textContent = `${got.humans}/${got.size} 人`
    if (got.stage === 'playing') { label = '已开局'; state = 'busy' }
    else if (got.humans >= got.size) { label = '已满'; state = 'busy' }
  }
  if (mine && state === 'open') { label = '我的房间'; state = 'mine' }
  card.dataset.state = state
  join.textContent = label
  join.disabled = state !== 'open'
}

function paintAll(roomId: string): void {
  for (const card of Array.from(document.querySelectorAll<HTMLElement>(`.chat-cards[data-room="${CSS.escape(roomId)}"]`))) {
    const v = parseInvite(card.dataset.text ?? '')
    if (v) paint(card, v)
  }
}

/** 把邀请消息画成卡片；不是邀请返回 null。 */
export function inviteCard(text: string, uid: number, self: number): HTMLElement | null {
  const v = parseInvite(text)
  if (!v) return null
  myUid = self
  listen()
  const card = document.createElement('div')
  card.className = 'chat-cards'
  card.dataset.room = v.roomId
  card.dataset.text = text
  if (uid && uid === self) card.dataset.mine = '1'
  card.innerHTML = `
    <span class="chat-cards-seal" data-game="${v.game}">${SEAL[v.game]}</span>
    <span class="chat-cards-info">
      <b>${NAMES[v.game]}</b>
      <span><em>底注 ¥${v.stake}</em><em class="chat-cards-count">${v.humans}/${v.size} 人</em></span>
    </span>
    <button type="button" class="chat-cards-join">加入</button>`
  card.querySelector<HTMLButtonElement>('.chat-cards-join')!.onclick = () => {
    if (card.dataset.state !== 'open') return
    dispatchEvent(new CustomEvent('glol:cards-join', {detail: {roomId: v.roomId, game: v.game, stake: v.stake}}))
  }
  paint(card, v)
  if (!card.dataset.mine) peek(v.roomId)
  return card
}
