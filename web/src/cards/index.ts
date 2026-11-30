/** 桂林牌局：桂林字牌 / 桂柳麻将 / 欢乐斗地主，一个全屏牌桌共用三套规则引擎，支持单机与联机房间。 */
import './cards.css'
import {cardsTransaction} from '../game/commerce'
import {getActiveSaveSnapshot} from '../game/save'
import {makeRng} from './deck'
import {beijingDay, CARD_GAME_IDS, DAILY_WIN_BONUS, recordRound, type CardGameId} from './save-block'
import {renderBoard, resetBoard} from './board'
import type {CardGame, CardView, GameState} from './types'
import {doudizhu, doudizhuSuggest} from './rules/doudizhu'
import {mahjong} from './rules/mahjong'
import {zipai} from './rules/zipai'
import {
  answerInvite, configureRoom, createRoom, currentRoom, inviteUid, isRoomActive, isRoomHost,
  joinRoom, leaveRoom, resyncRoom, roomAction, roomDebug, roomMySeat, roomTick, startRoom,
  startWatchdog, toggleReady, type RoomInvite, type RoomView,
} from './room'

const GAMES: Record<CardGameId, CardGame> = {zipai, mahjong, doudizhu}
const STAKES = [10, 50, 200, 1000]

let root: HTMLElement | null = null
let body: HTMLElement | null = null
let inviteBox: HTMLElement | null = null
let state: GameState | null = null
let gameId: CardGameId = 'zipai'
let stake = 50
let rng = makeRng()
let timer: number | null = null
let aiTimer = 0
const settled = new Set<string>()
let holdWalker: (on: boolean) => void = () => {}
let toast: (text: string) => void = () => {}
let boardOpen = false
let pendingInvite: RoomInvite | null = null
let net: {send: (packet: object) => void; self: () => {uid: number; id: string; name: string}; peers: () => {uid: number; name: string}[]} | null = null

const escape = (s: string) => s.replace(/[&<>"]/g, ch => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;'}[ch] ?? ch))

function mySeat(): number { return isRoomActive() ? roomMySeat() : 0 }

function cardFace(c: CardView, selected = false, index = -1): string {
  return `<span class="cd-card cd-${c.color}${selected ? ' on' : ''}" data-act="select" data-index="${index}" title="${escape(c.label)}">` +
    `<b>${escape(c.label)}</b>${c.sub ? `<i>${escape(c.sub)}</i>` : ''}</span>`
}

function ensureRoot(): void {
  if (root) return
  root = document.createElement('div')
  root.className = 'cards-root'
  root.hidden = true
  root.innerHTML = `
    <div class="cards-scrim" data-act="close"></div>
    <section class="cards-panel" role="dialog" aria-label="桂林牌局">
      <header class="cd-head">
        <div class="cd-brand"><span class="cd-seal">牌</span><div><h2>桂林牌局</h2><p>字牌 · 麻将 · 斗地主</p></div></div>
        <button class="cd-rank" data-act="board">排行榜</button>
        <nav class="cd-tabs">${CARD_GAME_IDS.map(id => `<button class="cd-tab" data-act="tab" data-id="${id}">${GAMES[id].name}</button>`).join('')}</nav>
        <button class="cd-close" data-act="close" aria-label="关闭牌局">×</button>
      </header>
      <div class="cards-body"></div>
    </section>
    <div class="cd-invite" hidden></div>`
  document.body.append(root)
  body = root.querySelector('.cards-body')
  inviteBox = root.querySelector('.cd-invite')
  root.addEventListener('click', onClick)
  startWatchdog()
  window.addEventListener('keydown', event => {
    if (event.code === 'Escape' && root && !root.hidden) { event.preventDefault(); closeCards() }
  }, true)
}

function onClick(event: Event): void {
  const el = (event.target as Element | null)?.closest<HTMLElement>('[data-act]')
  if (!el || !root || root.hidden) return
  const act = el.dataset.act
  if (act === 'close') { closeCards(); return }
  if (act === 'tab') {
    const next = el.dataset.id as CardGameId
    if (!GAMES[next]) return
    if (isRoomActive()) { toast('牌桌中不能切换游戏，先离开房间'); return }
    gameId = next
    state = null
    boardOpen = false
    render()
    return
  }
  if (act === 'board') {
    if (state && state.phase !== 'over') { toast('先打完这一局再看排行榜'); return }
    if (isRoomActive()) { toast('先离开房间再看排行榜'); return }
    state = null
    boardOpen = !boardOpen
    render()
    return
  }
  if (act === 'stake') {
    const value = Number(el.dataset.value)
    if (STAKES.includes(value)) { stake = value; render() }
    return
  }
  if (act === 'start') { newRound(); return }
  if (act === 'create-room') { createRoom(gameId, stake); return }
  if (act === 'join-room') {
    const value = (root.querySelector('.cd-room-input') as HTMLInputElement | null)?.value ?? ''
    joinRoom(value, gameId, stake)
    return
  }
  if (act === 'invite') {
    const uid = Number(el.dataset.uid)
    const name = el.dataset.name ?? '玩家'
    if (uid) inviteUid(uid, name)
    return
  }
  if (act === 'ready') { toggleReady(); return }
  if (act === 'start-room') { startRoom(); return }
  if (act === 'leave-room') { leaveRoom(); return }
  if (act === 'invite-yes') { if (pendingInvite) answerInvite(pendingInvite.req, true); pendingInvite = null; renderInvite(); return }
  if (act === 'invite-no') { if (pendingInvite) answerInvite(pendingInvite.req, false); pendingInvite = null; renderInvite(); return }
  if (act === 'resync') { resyncRoom(); return }
  if (act === 'select') {
    const index = Number(el.dataset.index)
    if (!state || Number.isNaN(index)) return
    state.selection = state.selection.includes(index)
      ? state.selection.filter(i => i !== index)
      : [...state.selection, index]
    render()
    return
  }
  if (act === 'action' && el.dataset.id) dispatch(el.dataset.id)
}

function renderLobby(): string {
  const rec = getActiveSaveSnapshot().cards.games[gameId]
  const g = GAMES[gameId]
  const bonusDone = getActiveSaveSnapshot().cards.bonusDay >= beijingDay(Date.now())
  const peers = net?.peers().filter(p => p.uid && p.name).slice(0, 8) ?? []
  return `
    <div class="cd-lobby">
      <section class="cd-intro">
        <span class="cd-intro-kicker">${escape(g.subtitle)}</span>
        <h3>${escape(g.name)}</h3>
        <ul>${g.rules.map(r => `<li>${escape(r)}</li>`).join('')}</ul>
      </section>
      <section class="cd-setup">
        <h4>开局设置</h4>
        <div class="cd-stakes">${STAKES.map(v => `<button class="cd-stake${v === stake ? ' on' : ''}" data-act="stake" data-value="${v}">¥${v}</button>`).join('')}</div>
        <p class="cd-balance">钱包 ¥${getActiveSaveSnapshot().money.toLocaleString('zh-CN')} · 本局底注 ¥${stake} · 赢了按倍数入账，输了按倍数扣</p>
        <button class="cd-start" data-act="start">单机开一桌</button>
        <p class="cd-bonus${bonusDone ? ' done' : ''}">${bonusDone ? '今日首胜奖励已领取' : `今日首胜额外奖励 ¥${DAILY_WIN_BONUS}`}</p>
        <div class="cd-record"><span>${rec.plays} 局</span><span>${rec.wins} 胜</span><span>最好 ¥${rec.best}</span></div>
      </section>
      <section class="cd-net">
        <h4>联机开桌</h4>
        <p class="cd-net-hint">开房后把房间号发给好友；也可以直接邀请附近玩家。房主出牌、电脑代打空位。</p>
        <div class="cd-net-row">
          <button class="cd-net-btn" data-act="create-room">创建房间</button>
          <input class="cd-room-input" type="text" maxlength="64" placeholder="输入房间号" aria-label="房间号">
          <button class="cd-net-btn cd-ghost" data-act="join-room">加入</button>
        </div>
        <div class="cd-peers">
          <span>附近玩家</span>
          ${peers.length ? peers.map(p => `<button class="cd-peer" data-act="invite" data-uid="${p.uid}" data-name="${escape(p.name)}">${escape(p.name)} · 邀请</button>`).join('') : '<em>附近还没有其他玩家</em>'}
        </div>
      </section>
    </div>`
}

function renderRoom(room: RoomView): string {
  const host = isRoomHost()
  const seats = room.seats.map((s, i) => `
    <div class="cd-room-seat${s.me ? ' me' : ''}${uidIsHost(room, s.uid) ? ' host' : ''}">
      <b>${escape(s.name || `空位 ${i + 1}`)}</b>
      <span>${s.human ? s.ready ? '已准备' : '未准备' : '电脑代打'}</span>
      ${uidIsHost(room, s.uid) ? '<em>房主</em>' : ''}
    </div>`).join('')
  return `
    <div class="cd-room">
      <div class="cd-room-head">
        <span class="cd-intro-kicker">联机房间</span>
        <h3>${escape(GAMES[room.game].name)} · 底注 ¥${room.stake}</h3>
        <p>房间号 <code>${escape(room.id)}</code> · 房主 ${escape(room.seats.find(s => s.uid === room.hostUid)?.name ?? '')}</p>
      </div>
      <div class="cd-room-seats">${seats}</div>
      <div class="cd-room-actions">
        ${room.mySeat >= 0 ? `<button class="cd-net-btn" data-act="ready">${room.seats[room.mySeat]?.ready ? '取消准备' : '准备'}</button>` : '<em>正在等待房主安排座位…</em>'}
        ${host ? '<button class="cd-net-btn cd-primary" data-act="start-room">开始牌局</button>' : ''}
        <button class="cd-net-btn cd-ghost" data-act="leave-room">离开房间</button>
      </div>
      <p class="cd-net-hint">${host ? '所有真人都准备好后即可开局；空位由电脑代打。' : '准备后等待房主开局。'}</p>
    </div>`
}

function uidIsHost(room: RoomView, uid: number): boolean { return !!uid && uid === room.hostUid }

function renderTable(): string {
  const s = state!
  const g = GAMES[s.game]
  const me = mySeat()
  const seatHtml = s.seats.map((seat, i) => `
    <div class="cd-seat${i === s.turn && s.phase !== 'over' ? ' turn' : ''}${i === me ? ' me' : ''}">
      <div class="cd-seat-top"><b>${escape(seat.name)}</b><span>${escape(seat.tag ?? '')}${seat.human ? '' : ' · 电脑'}</span></div>
      <div class="cd-seat-melds">${seat.melds.map(m => `<em>${escape(m.label)}</em>`).join('')}</div>
      <div class="cd-seat-hand"><span class="cd-back"></span><b>${seat.hand.length}</b><small>张</small></div>
      <div class="cd-seat-score">桌分 ${seat.score > 0 ? '+' : ''}${seat.score}</div>
    </div>`).join('')

  const discard = s.discard.slice(-12).map(c => `<span class="cd-card cd-mini cd-${c.color}"><b>${escape(c.label)}</b></span>`).join('')
  const landlord = (s.data as {landlord?: number}).landlord
  const bottomVisible = !isRoomActive() || landlord === me || landlord === undefined
  const bottom = s.bottom.length
    ? `<div class="cd-bottom"><span>底牌</span>${bottomVisible ? s.bottom.map(c => cardFace(c)).join('') : '<em>待地主揭晓</em>'}</div>`
    : ''
  const hand = (s.seats[me]?.hand ?? []).map((c, i) => cardFace(c, s.selection.includes(i), i)).join('')
  const claimSeat = (s.data as {claimSeat?: number}).claimSeat ?? -1
  const canAct = s.phase === 'claim' ? claimSeat === me : s.turn === me
  const actions = canAct ? s.actions.map(a => `<button class="cd-act${a.tone ? ` cd-${a.tone}` : ''}" data-act="action" data-id="${escape(a.id)}">${escape(a.label)}</button>`).join('') : ''
  const readout = Object.entries(s.rule).filter(([, v]) => v !== undefined).map(([k, v]) => `<span>${escape(k)} <b>${escape(String(v))}</b></span>`).join('')
  const result = s.result ? `
    <div class="cd-result">
      <h3>${escape(s.result.title)}</h3><p>${escape(s.result.detail)}</p>
      <strong class="${(s.result.deltas?.[me] ?? s.result.delta) >= 0 ? 'win' : 'lose'}">${(s.result.deltas?.[me] ?? s.result.delta) >= 0 ? '+' : ''}¥${s.result.deltas?.[me] ?? s.result.delta}</strong>
      <div>${!isRoomActive() || isRoomHost() ? '<button class="cd-act cd-primary" data-act="start">再来一局</button>' : ''}<button class="cd-act cd-ghost" data-act="leave-room">${isRoomActive() ? '离开房间' : '返回牌桌'}</button></div>
    </div>` : ''
  const netTag = isRoomActive() ? `<span class="cd-net-tag">${isRoomHost() ? '房主' : '联机'} · 第 ${currentRoom()?.seq ?? 0} 手</span>` : ''

  return `
    <div class="cd-table">
      <div class="cd-seats">${seatHtml}</div>
      <div class="cd-felt">
        <p class="cd-prompt">${escape(s.prompt)} ${netTag}</p>
        <div class="cd-readout">${readout}</div>
        <div class="cd-discard">${discard || '<span class="cd-empty">牌河空空</span>'}</div>
        ${bottom}
        <div class="cd-log">${s.log.slice(-5).map(line => `<span>${escape(line)}</span>`).join('')}</div>
        <small class="cd-rules-hint">${escape(g.subtitle)} · 底注 ¥${currentRoom()?.stake ?? stake}</small>
        ${isRoomActive() && !isRoomHost() ? '<button class="cd-resync" data-act="resync">重新同步牌面</button>' : ''}
      </div>
    </div>
    <div class="cd-hand-row"><span class="cd-hand-label">你的手牌 ${(s.seats[me]?.hand ?? []).length} 张</span><div class="cd-hand">${hand}</div></div>
    <div class="cd-actions">${actions}</div>
    ${result}`
}

function renderInvite(): void {
  if (!inviteBox) return
  if (!pendingInvite) { inviteBox.hidden = true; inviteBox.innerHTML = ''; return }
  const invite = pendingInvite
  inviteBox.hidden = false
  inviteBox.innerHTML = `
    <div class="cd-invite-card" role="alertdialog" aria-label="牌局邀请">
      <span class="cd-intro-kicker">牌局邀请</span>
      <h3>${escape(invite.name)} 邀请你打牌</h3>
      <p>${escape(GAMES[invite.game].name)} · 底注 ¥${invite.stake} · 房间 ${escape(invite.roomId)}</p>
      <div><button class="cd-net-btn cd-primary" data-act="invite-yes">接受</button><button class="cd-net-btn cd-ghost" data-act="invite-no">拒绝</button></div>
    </div>`
}

function render(): void {
  if (!root || !body || root.hidden) return
  root.querySelectorAll<HTMLElement>('.cd-tab').forEach(tab => tab.classList.toggle('on', !boardOpen && tab.dataset.id === gameId))
  root.querySelector('.cd-rank')?.classList.toggle('on', boardOpen)
  const room = currentRoom()
  if (boardOpen && !state && !room) renderBoard(body)
  else if (room && !state) body.innerHTML = renderRoom(room)
  else body.innerHTML = state ? renderTable() : renderLobby()
}

function settleWith(delta: number, win: boolean, roundId: string, game: CardGameId): void {
  if (settled.has(roundId)) return
  settled.add(roundId)
  const balance = getActiveSaveSnapshot().money
  if (delta < 0 && balance + delta < 0) delta = -balance
  let bonus = 0
  const outcome = cardsTransaction(`cards:${roundId}`, game, block => {
    const round = recordRound(block, game, delta, win, Date.now())
    bonus = round.bonus
    return round.delta
  })
  if (!outcome.ok) toast(`牌局结算失败：${outcome.code}`)
  else if (bonus) toast(`今日首胜，额外奖励 ¥${bonus}`)
  resetBoard()
  window.dispatchEvent(new CustomEvent('glol:cards-round', {detail: {game, win, delta, bonus: outcome.ok ? bonus : 0, room: isRoomActive(), code: outcome.code}}))
  if (win) window.dispatchEvent(new CustomEvent('glol:cards-win', {detail: {game, delta}}))
}

function checkSettlement(): void {
  const s = state
  if (!s || s.phase !== 'over') return
  const seat = mySeat()
  const delta = s.result?.deltas?.[seat] ?? s.result?.delta ?? 0
  settleWith(delta, delta > 0, s.roundId, s.game)
}

function tick(dt: number): void {
  const s = state
  if (!s || s.phase === 'over') return
  if (isRoomActive()) { roomTick(dt); return }
  if (s.turn === 0) return
  aiTimer -= dt
  if (aiTimer > 0) return
  GAMES[s.game].aiStep(s, s.turn)
  aiTimer = 0.55
  checkSettlement()
  render()
}

export function openCards(next?: CardGameId): void {
  ensureRoot()
  if (next && GAMES[next]) { gameId = next; state = null; boardOpen = false }
  if (!root || !body) return
  document.body.dataset.cardsOpen = '1'
  root.hidden = false
  holdWalker(true)
  requestAnimationFrame(() => root?.classList.add('show'))
  if (timer === null) timer = window.setInterval(() => tick(0.12), 120)
  render()
}

export function closeCards(): void {
  if (!root || root.hidden) return
  root.classList.remove('show')
  root.hidden = true
  delete document.body.dataset.cardsOpen
  holdWalker(false)
  if (timer !== null) { clearInterval(timer); timer = null }
}

export function isCardsOpen(): boolean { return !!root && !root.hidden }
export function cardsState(): GameState | null { return state ? JSON.parse(JSON.stringify(state)) as GameState : null }

/** 让 play 层在打开牌桌时冻结角色移动。 */
export function bindCardsGuard(fn: (on: boolean) => void): void {
  holdWalker = fn
  if (isCardsOpen()) fn(true)
}

export interface CardsNetHooks {
  send: (packet: object) => void
  self: () => {uid: number; id: string; name: string}
  peers: () => {uid: number; name: string}[]
}

function newRound(next?: CardGameId, nextStake?: number): void {
  if (next && GAMES[next]) gameId = next
  if (nextStake !== undefined) stake = nextStake
  if (getActiveSaveSnapshot().money < stake) { toast(`钱包不足 ¥${stake}，换个底注吧`); return }
  const id = `cards-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
  state = GAMES[gameId].newGame(stake, rng, id)
  aiTimer = 0.55
  render()
}

function dispatch(action: string): void {
  if (!state) return
  if (isRoomActive()) { roomAction(action); return }
  GAMES[state.game].action(state, action)
  aiTimer = 0.45
  checkSettlement()
  render()
}

export interface CardsDebug {
  open: (game?: CardGameId) => void
  close: () => void
  start: (game?: CardGameId, nextStake?: number) => void
  state: () => GameState | null
  select: (index: number) => void
  action: (id: string) => void
  step: (seconds?: number) => void
  seed: (value: number) => void
  fund: (amount: number) => unknown
  suggest: () => CardView[] | null
  settle: () => void
  isOpen: () => boolean
  room: () => ReturnType<typeof roomDebug>
  create: (game?: CardGameId, nextStake?: number) => RoomView | null
  join: (id: string, game?: CardGameId, nextStake?: number) => void
  ready: () => void
  invite: (uid: number) => void
  answer: (req: string, ok: boolean) => void
  begin: () => void
  leave: () => void
  resync: () => void
  roomStep: (seconds?: number) => void
  peers: () => {uid: number; name: string}[]
  self: () => {uid: number; id: string; name: string}
  /** 双端回归用：替换网络传输（BroadcastChannel），不依赖真实 RT 服务。 */
  inject: (hooks: CardsNetHooks) => void
}

declare global {
  interface Window {cardsDebug?: CardsDebug}
}

window.cardsDebug = {
  open: openCards,
  close: closeCards,
  start: newRound,
  state: cardsState,
  select(index) {
    if (!state) return
    state.selection = state.selection.includes(index) ? state.selection.filter(i => i !== index) : [...state.selection, index]
    render()
  },
  action: dispatch,
  step(seconds = 5) {
    for (let i = 0; i < Math.ceil(seconds / 0.12); i++) tick(0.12)
    render()
  },
  seed(value) { rng = makeRng(value) },
  fund(amount) {
    const key = `debug:card-fund:${Date.now()}:${Math.random().toString(36).slice(2, 8)}`
    return cardsTransaction(key, 'debug', () => Math.max(0, Math.floor(amount)))
  },
  suggest: () => state ? doudizhuSuggest(state, mySeat()) : null,
  settle: checkSettlement,
  isOpen: isCardsOpen,
  room: roomDebug,
  create: (next, nextStake) => createRoom(next ?? gameId, nextStake ?? stake),
  join: (id, next, nextStake) => joinRoom(id, next ?? gameId, nextStake ?? stake),
  ready: toggleReady,
  invite: uid => { const p = net?.peers().find(v => v.uid === uid); inviteUid(uid, p?.name ?? '玩家') },
  answer: answerInvite,
  begin: startRoom,
  leave: leaveRoom,
  resync: resyncRoom,
  roomStep(seconds = 5) { for (let i = 0; i < Math.ceil(seconds / 0.12); i++) roomTick(0.12) },
  peers: () => net?.peers() ?? [],
  self: () => net?.self() ?? {uid: 0, id: '', name: '你'},
  inject(next) { net = next; wireRoom(); render() },
}

function wireRoom(): void {
  configureRoom({
    send: p => { net?.send(p) },
    self: () => net?.self() ?? {uid: 0, id: '', name: '你'},
    peers: () => net?.peers() ?? [],
    toast,
    onRoom: () => render(),
    onInvite: invite => { pendingInvite = invite; renderInvite(); toast(`${invite.name} 邀请你打牌`) },
    getState: () => state,
    setState: next => { state = next; aiTimer = 0.55 },
    newGame: setup => {
      rng = makeRng(setup.seed)
      return GAMES[currentRoom()?.game ?? gameId].newGame(setup.stake, rng, setup.roundId, {
        seatNames: setup.seatNames, humans: setup.humans,
      })
    },
    applyAction: (action, actor) => { if (state) GAMES[state.game].action(state, action, actor) },
    stepAI: actor => { if (state) GAMES[state.game].aiStep(state, actor) },
    render: () => render(),
    settle: () => checkSettlement(),
  })
}

/** 由 play 层调用：冻结角色移动、传网络钩子。 */
export function configureCards(hooks: {hold?: (on: boolean) => void; toast?: (text: string) => void; net?: CardsNetHooks}): void {
  if (hooks.hold) holdWalker = hooks.hold
  if (hooks.toast) toast = hooks.toast
  if (hooks.net) net = hooks.net
  wireRoom()
  if (isCardsOpen()) holdWalker(true)
}
