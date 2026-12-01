/**
 * 牌局联机房间层：三款游戏共用一套房间/座位/协议。
 * 设计要点：host 跑规则引擎并下发全量快照；每张快照按接收座位过滤手牌；
 * 客户端只回传动作不做权威判定；seq 丢弃旧包；房主离线则解散本局。
 */
import type {CardGameId} from './save-block'
import type {CardView, GameState} from './types'
import {packState, unpackState} from './codec'
import {parseCardsPacket, type CardsPacket, type CardsRoomSeat} from './net-types'

export interface RoomSeatView extends CardsRoomSeat {index: number; me: boolean}
export interface RoomView {
  id: string
  game: CardGameId
  stake: number
  hostUid: number
  seats: RoomSeatView[]
  mySeat: number
  seq: number
  stage: 'waiting' | 'playing'
}

export interface RoomInvite {
  req: string
  from: number
  name: string
  roomId: string
  game: CardGameId
  stake: number
}

export interface RoomHooks {
  send: (packet: object) => void
  self: () => {uid: number; id: string; name: string}
  peers: () => {uid: number; name: string}[]
  toast: (text: string) => void
  onRoom: (room: RoomView | null) => void
  onInvite: (invite: RoomInvite) => void
  getState: () => GameState | null
  setState: (state: GameState | null) => void
  newGame: (setup: {seed: number; roundId: string; seatNames: string[]; humans: boolean[]; stake: number}) => GameState
  applyAction: (action: string, actor: number) => void
  stepAI: (actor: number) => void
  render: () => void
  settle: () => void
}

const AI_NAMES = ['阿秀', '老表', '阿婆']
const HOST_TIMEOUT_MS = 15000
const HOST_GIVEUP_MS = 120000
let hooks: RoomHooks | null = null
let room: RoomView | null = null
let localSeq = 0
let lastStateAt = 0
let joinedRoomId = ''
const invites = new Map<string, {roomId: string; game: CardGameId; stake: number; at: number}>()
let watchdog: number | null = null
let watchdogAsked = false
let aiClock = 0
let claimClock = 0

/** 房号：玩家号转 36 进制 + 随机串，不能有 5 位以上连续数字（聊天会当成 QQ 号拦下）。 */
export function roomIdFor(uid: number): string {
  for (;;) {
    const id = `cr-${uid.toString(36)}-${Math.random().toString(36).slice(2, 8)}`
    if (!/\d{5}/.test(id)) return id
  }
}

function seatCount(game: CardGameId): number { return game === 'mahjong' ? 4 : 3 }

function isHost(): boolean {
  if (!room || !hooks) return false
  return room.hostUid === hooks.self().uid
}

function emitRoom(): void { hooks?.onRoom(room ? {...room, seats: room.seats.map(s => ({...s}))} : null) }

function send(p: Omit<CardsPacket, 't' | 'from' | 'name'>): void {
  if (!hooks) return
  const self = hooks.self()
  hooks.send({t: 'cards', ...p, ...(p.state ? {state: packState(p.state)} : {}), from: self.uid, name: self.name})
}

function viewSeats(seats: CardsRoomSeat[], myUid: number): RoomSeatView[] {
  return seats.map((s, index) => ({...s, index, me: s.uid === myUid}))
}

function hidden(count: number, prefix: string): CardView[] {
  return Array.from({length: count}, (_, i) => ({id: `${prefix}-${i}`, label: '', rank: 0, color: 'black'}))
}

/** 只把发给 viewer 的手牌留真，其余真人座位换成等长牌背；斗地主底牌在定地主前也隐藏。 */
function maskState(full: GameState, viewer: number): GameState {
  const copy = JSON.parse(JSON.stringify(full)) as GameState
  // 牌墙谁都不发，不然客人能看到后面摸什么。
  copy.pool = []
  copy.seats.forEach((seat, i) => {
    if (i !== viewer && seat.human) seat.hand = hidden(seat.hand.length, `back-${i}`)
  })
  if (copy.game === 'doudizhu' && (copy.data as {landlord?: number}).landlord !== viewer) {
    copy.bottom = hidden(copy.bottom.length, 'back-bottom')
  }
  copy.turn = full.turn
  // 刚摸到的牌只有摸牌的人能知道。
  if (full.turn !== viewer && 'drawn' in copy.data) copy.data.drawn = ''
  // 吃碰胡阶段的操作权在 claimSeat，不在 turn（turn 是刚出牌的人）。
  const claimSeat = (full.data as {claimSeat?: number}).claimSeat ?? -1
  const actor = full.phase === 'claim' ? claimSeat : full.turn
  copy.actions = actor === viewer ? JSON.parse(JSON.stringify(full.actions)) : []
  copy.selection = []
  return copy
}

/** 正在等真人决定吃碰杠胡；这时不能替他过牌。 */
function humanClaim(s: GameState): boolean {
  return s.phase === 'claim' && !!room?.seats[(s.data as {claimSeat?: number}).claimSeat ?? -1]?.human
}

function driveAI(): void {
  if (!room || !hooks) return
  for (let i = 0; i < 32; i++) {
    const s = hooks.getState()
    if (!s || s.phase === 'over') break
    if (humanClaim(s) || room.seats[s.turn]?.human) break
    hooks.stepAI(s.turn)
  }
}

function broadcastState(): void {
  if (!room || !hooks) return
  const full = hooks.getState()
  if (!full || full.phase === 'over' && !full.result) return
  room.seq = ++localSeq
  for (const seat of room.seats) {
    if (!seat.human) continue
    send({k: 'state', roomId: room.id, to: seat.uid, seq: localSeq, viewer: seat.index, state: maskState(full, seat.index)})
  }
}

function broadcastRoom(): void {
  if (!room || !hooks) return
  const self = hooks.self()
  send({k: 'join', roomId: room.id, game: room.game, stake: room.stake,
    seats: room.seats.map(({uid, name, human, ready}) => ({uid, name, human, ready}))})
  room.mySeat = room.seats.findIndex(s => s.uid === self.uid)
  emitRoom()
}

function resetLocal(): void {
  room = null
  localSeq = 0
  joinedRoomId = ''
  lastStateAt = 0
  hooks?.setState(null)
  hooks?.onRoom(null)
  hooks?.render()
}

function hostGone(): void {
  if (!room || isHost() || room.stage !== 'playing') return
  hooks?.toast('房主已离线，本局解散')
  resetLocal()
}

function onPacket(raw: unknown): void {
  if (!hooks) return
  const p = parseCardsPacket(raw)
  if (!p) return
  if (p.state) p.state = unpackState(p.state)
  const self = hooks.self()
  // 聊天里的邀请卡片来问人数：只有房主回答。
  if (p.k === 'peek') {
    if (room && p.roomId === room.id && isHost() && p.from !== self.uid) {
      send({k: 'info', roomId: room.id, to: p.from, game: room.game, stake: room.stake,
        seats: room.seats.map(({uid, name, human, ready}) => ({uid, name, human, ready})), reason: room.stage})
    }
    return
  }
  if (p.k === 'info') return
  if (p.k === 'invite') {
    if (p.to !== self.uid) return
    invites.set(p.req ?? '', {roomId: p.roomId, game: p.game ?? 'zipai', stake: p.stake ?? 50, at: Date.now()})
    hooks.onInvite({req: p.req ?? '', from: p.from, name: p.name, roomId: p.roomId, game: p.game ?? 'zipai', stake: p.stake ?? 50})
    return
  }
  if (p.k === 'invite_res') {
    if (p.to === self.uid && p.ok) hooks.toast(`${p.name}接受了邀请`)
    return
  }
  if (!room || p.roomId !== room.id) return
  lastStateAt = Date.now()
  watchdogAsked = false

  switch (p.k) {
    case 'join': {
      if (p.from === self.uid) return
      if (!isHost()) {
        // 房主下发最新座位表；加入者在这里确认自己的座位与房主身份
        room.hostUid = p.from
        room.game = p.game ?? room.game
        room.stake = p.stake ?? room.stake
        room.seats = viewSeats(p.seats ?? room.seats, self.uid)
        room.mySeat = room.seats.findIndex(s => s.me)
        emitRoom(); hooks.render(); return
      }
      // host 收到新玩家：分配空位并把最新座位表广播出去
      const occupied = room.seats.findIndex(s => s.uid === p.from)
      if (occupied >= 0) { broadcastRoom(); return }
      const free = room.seats.findIndex(s => !s.human)
      if (free < 0) { send({k: 'dismiss', roomId: room.id, to: p.from, reason: 'full'}); return }
      if (room.stage === 'playing') {
        send({k: 'state', roomId: room.id, to: p.from, viewer: free, seq: localSeq, state: maskState(hooks.getState()!, free)})
        return
      }
      room.seats[free] = {uid: p.from, name: p.name, human: true, ready: false, index: free, me: false}
      broadcastRoom()
      hooks.toast(`${p.name}加入了牌桌`)
      break
    }
    case 'ready': {
      if (!isHost() || p.from === self.uid) return
      const idx = room.seats.findIndex(s => s.uid === p.from)
      if (idx < 0) return
      room.seats[idx].ready = !!p.ok
      broadcastRoom()
      break
    }
    case 'start': {
      if (p.from === self.uid) { room.stage = 'playing'; emitRoom(); return }
      room.stage = 'playing'
      room.seq = p.seq ?? 0
      localSeq = Math.max(0, p.seq ?? 0)
      lastStateAt = Date.now()
      hooks.setState(null)
      emitRoom(); hooks.render()
      break
    }
    case 'state': {
      if (p.from === self.uid) { room.seq = Math.max(room.seq, p.seq ?? 0); return }
      if (p.viewer !== room.mySeat) return
      if ((p.seq ?? 0) <= localSeq || !p.state) return
      localSeq = p.seq!
      room.seq = localSeq
      room.stage = 'playing'
      lastStateAt = Date.now()
      hooks.setState(p.state)
      hooks.render()
      hooks.settle()
      break
    }
    case 'action': {
      if (!isHost() || p.from === self.uid) return
      const s = hooks.getState()
      if (!s || s.phase === 'over') return
      const actor = room.seats.findIndex(v => v.uid === p.from)
      if (actor < 0 || !room.seats[actor].human) return
      if (p.seat !== undefined && p.seat !== actor) return
      const claimSeat = (s.data as {claimSeat?: number}).claimSeat ?? -1
      if (s.phase === 'claim' ? claimSeat !== actor : s.turn !== actor) return
      // 客人点选的手牌序号按自己过滤后的手牌计算，房主完整手牌顺序与之一致，直接采用。
      if (p.selection) s.selection = [...p.selection]
      hooks.applyAction(p.action ?? 'pass', actor)
      driveAI()
      broadcastState()
      hooks.settle()
      hooks.render()
      break
    }
    case 'resync': {
      if (!isHost()) return
      if (hooks.getState()) broadcastState()
      break
    }
    case 'leave': {
      const idx = room.seats.findIndex(s => s.uid === p.from)
      if (idx < 0) return
      if (room.stage === 'playing') {
        room.seats[idx] = {uid: 0, name: AI_NAMES[idx % AI_NAMES.length], human: false, ready: true, index: idx, me: false}
      } else {
        room.seats[idx] = {uid: 0, name: AI_NAMES[idx % AI_NAMES.length], human: false, ready: true, index: idx, me: false}
      }
      broadcastRoom()
      if (p.from === room.hostUid && !isHost()) hostGone()
      break
    }
    case 'dismiss': {
      if (p.to && p.to !== self.uid) return
      hooks.toast(`牌桌已关闭${p.reason === 'full' ? '（座位已满）' : ''}`)
      resetLocal()
      break
    }
    case 'create':
      break
  }
}

function onStatus(event: Event): void {
  const detail = (event as CustomEvent<{state?: string}>).detail
  if (!hooks || !room || detail?.state !== 'online') return
  if (!isHost()) send({k: 'resync', roomId: room.id, seq: localSeq, seat: room.mySeat})
}

function onNetMessage(event: Event): void { onPacket((event as CustomEvent).detail) }

export function configureRoom(next: RoomHooks): void {
  if (!hooks) {
    window.addEventListener('glol:cards-net', onNetMessage)
    window.addEventListener('glol:mp-status', onStatus)
  }
  hooks = next
}

export function createRoom(game: CardGameId, stake: number): RoomView | null {
  if (!hooks) return null
  const self = hooks.self()
  if (!self.uid) { hooks.toast('联网后才能开房，先登录并开启联机'); return null }
  const count = seatCount(game)
  const seats = Array.from({length: count}, (_, i): CardsRoomSeat => i === 0
    ? {uid: self.uid, name: self.name, human: true, ready: true}
    : {uid: 0, name: AI_NAMES[i % AI_NAMES.length], human: false, ready: true})
  room = {id: roomIdFor(self.uid), game, stake, hostUid: self.uid,
    seats: viewSeats(seats, self.uid), mySeat: 0, seq: 0, stage: 'waiting'}
  localSeq = 0
  joinedRoomId = ''
  hooks.setState(null)
  send({k: 'create', roomId: room.id, game, stake})
  emitRoom()
  hooks.toast('房间已开好，邀请好友加入')
  return room
}

export function joinRoom(roomId: string, game: CardGameId, stake: number): void {
  if (!hooks) return
  const self = hooks.self()
  if (!self.uid) { hooks.toast('联网后才能加入牌桌'); return }
  const id = roomId.trim().slice(0, 64)
  if (!id) { hooks.toast('请填写房间号'); return }
  joinedRoomId = id
  room = {id, game, stake, hostUid: 0, seats: viewSeats(Array.from({length: seatCount(game)}, (_, i) => ({
    uid: 0, name: AI_NAMES[i % AI_NAMES.length], human: false, ready: true,
  })), self.uid), mySeat: -1, seq: 0, stage: 'waiting'}
  localSeq = 0
  emitRoom()
  send({k: 'join', roomId: id, game, stake})
  hooks.toast('正在加入牌桌…')
}

export function leaveRoom(): void {
  if (!hooks || !room) return
  send({k: 'leave', roomId: room.id, seat: room.mySeat})
  resetLocal()
}

export function toggleReady(): void {
  if (!hooks || !room || room.mySeat < 0) return
  const next = !room.seats[room.mySeat].ready
  send({k: 'ready', roomId: room.id, seat: room.mySeat, ok: next})
}

export function inviteUid(uid: number, name: string): void {
  if (!hooks || !room) return
  const self = hooks.self()
  if (!uid || uid === self.uid) return
  const req = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`
  send({k: 'invite', roomId: room.id, to: uid, req, game: room.game, stake: room.stake})
  hooks.toast(`已邀请 ${name}`)
}

export function answerInvite(req: string, ok: boolean): void {
  if (!hooks) return
  const invite = invites.get(req)
  invites.delete(req)
  if (!invite) return
  const self = hooks.self()
  send({k: 'invite_res', roomId: invite.roomId, to: self.uid, req, ok})
  if (ok) joinRoom(invite.roomId, invite.game, invite.stake)
}

export function startRoom(): void {
  if (!hooks || !room || !isHost()) return
  if (room.seats.some(s => s.human && !s.ready)) { hooks.toast('还有玩家没准备好'); return }
  const seed = Math.floor(Math.random() * 0x7fffffff) || 1
  const roundId = `cards-net-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`
  const state = hooks.newGame({
    seed, roundId, stake: room.stake,
    seatNames: room.seats.map(s => s.name),
    humans: room.seats.map(s => s.human),
  })
  hooks.setState(state)
  room.stage = 'playing'
  localSeq = 0
  send({k: 'start', roomId: room.id, seed, roundId, seats: room.seats.map(({uid, name, human, ready}) => ({uid, name, human, ready})), seq: 0})
  broadcastState()
  hooks.settle()
  hooks.render()
  emitRoom()
}

export function roomAction(action: string): void {
  if (!hooks || !room || room.stage !== 'playing' || room.mySeat < 0) return
  if (isHost()) {
    const s = hooks.getState()
    if (!s || s.phase === 'over') return
    const claimSeat = (s.data as {claimSeat?: number}).claimSeat ?? -1
    if (s.phase === 'claim' ? claimSeat !== room.mySeat : s.turn !== room.mySeat) return
    hooks.applyAction(action, room.mySeat)
    driveAI()
    broadcastState()
    hooks.settle()
    hooks.render()
  } else {
    send({k: 'action', roomId: room.id, seat: room.mySeat, action, selection: hooks.getState()?.selection ?? []})
  }
}

/** 只有房主推进电脑座位，并把结果广播给每个真人。 */
export function roomTick(dt: number): void {
  if (!room || !hooks || room.stage !== 'playing' || !isHost()) return
  const s = hooks.getState()
  if (!s || s.phase === 'over') return
  // 有人掉线或走神时别卡住全桌：15 秒没决定就按「过」。
  if (humanClaim(s)) {
    claimClock += dt
    if (claimClock < 15) return
    claimClock = 0
    hooks.stepAI((s.data as {claimSeat: number}).claimSeat)
    aiClock = 0
  } else {
    claimClock = 0
    if (room.seats[s.turn]?.human) return
  }
  aiClock -= dt
  if (aiClock > 0) return
  aiClock = 0.55
  driveAI()
  broadcastState()
  hooks.settle()
  hooks.render()
}

export function resyncRoom(): void {
  if (!hooks || !room || isHost()) return
  send({k: 'resync', roomId: room.id, seq: localSeq, seat: room.mySeat})
}

export function currentRoom(): RoomView | null {
  return room ? {...room, seats: room.seats.map(s => ({...s}))} : null
}

export function isRoomActive(): boolean { return !!room }
export function isRoomHost(): boolean { return isHost() }
export function roomMySeat(): number { return room?.mySeat ?? 0 }
export function roomInvites(): RoomInvite[] {
  const now = Date.now()
  for (const [key, value] of invites) if (now - value.at > 18000) invites.delete(key)
  return [...invites.entries()].map(([req, value]) => ({req, from: 0, name: '', roomId: value.roomId, game: value.game, stake: value.stake}))
}

/** 供双端回归：直接观察房间与快照序号。 */
export function roomDebug() {
  return {room: currentRoom(), seq: localSeq, lastStateAt, joinedRoomId,
    invites: [...invites.entries()].map(([req, value]) => ({req, roomId: value.roomId, game: value.game, stake: value.stake}))}
}

export function startWatchdog(): void {
  if (watchdog !== null) return
  watchdog = window.setInterval(() => {
    if (!room || room.stage !== 'playing' || isHost()) { watchdogAsked = false; return }
    const idle = Date.now() - lastStateAt
    // 真人思考时房主不会发牌：先礼貌要一次全量快照，长时间完全无响应才判定房主掉线。
    if (idle > HOST_TIMEOUT_MS && !watchdogAsked) {
      watchdogAsked = true
      send({k: 'resync', roomId: room.id, seq: localSeq, seat: room.mySeat})
    }
    if (idle > HOST_GIVEUP_MS) { watchdogAsked = false; hostGone() }
  }, 2000)
}
