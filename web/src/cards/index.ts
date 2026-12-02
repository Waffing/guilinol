/** 桂林牌局：桂林字牌 / 桂柳麻将 / 欢乐斗地主，一个全屏牌桌共用三套规则引擎，支持单机与联机房间。 */
import './cards.css'
import {cardsTransaction} from '../game/commerce'
import {getActiveSaveSnapshot} from '../game/save'
import {makeRng} from './deck'
import {beijingDay, CARD_GAME_IDS, DAILY_WIN_BONUS, recordRound, type CardGameId} from './save-block'
import {boardGame, renderBoard, resetBoard, setBoard} from './board'
import {createTable3D, readView, type Table3D, type ViewMode} from './table3d'
import {faceHtml, fontsReady} from './faces'
import {inviteText} from './chat-invite'
import {chatStore} from '../chat-store'
import {isTextInputTarget} from '../walk/input-guard'
import {hasTutorial, mountTutorial, tutorialDone} from './tutorial'
import {afterRender, beforeRender, DEAL_SECONDS, enterView, forgetTable} from './anim'
import type {CardGame, CardView, GameState} from './types'
import {doudizhu, doudizhuCheck, doudizhuOptions, doudizhuSuggest} from './rules/doudizhu'
import {mahjong, mahjongAdvice, mahjongWaits} from './rules/mahjong'
import {zipai, zipaiAdvice, zipaiWaits} from './rules/zipai'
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
let shownView = ''
/** hall = 三款棋牌的大厅；其余是各自的独立页面 */
let page: 'hall' | CardGameId = 'hall'
let tutorialOpen = false
/** 斗地主「提示」轮到第几种出法；牌面一变就从头来 */
let hintAt = {key: '', index: -1}
/** 要不起时的自动过：同一手只过一次 */
let autoPass = {key: '', left: 0}
let table3d: Table3D | null = null
let table3dFailed = false
let stageSize: ResizeObserver | null = null
let pendingInvite: RoomInvite | null = null
let returnFocus: HTMLElement | null = null
let inviteNote: HTMLElement | null = null
/** 正在弹的邀请是哪一条：换了一条新邀请也要重新播报。 */
let inviteKey = ''
/** 面板收着时从哪儿 Tab 进的邀请卡，卡关了把焦点还回去。 */
let inviteReturn: HTMLElement | null = null
/** 常驻播报区：牌桌整块重画，提示语改变时只在这里念一次。 */
let liveBox: HTMLElement | null = null
let net: {send: (packet: object) => void; self: () => {uid: number; id: string; name: string}; peers: () => {uid: number; name: string}[]} | null = null

const escape = (s: string) => s.replace(/[&<>"]/g, ch => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;'}[ch] ?? ch))

function mySeat(): number { return isRoomActive() ? roomMySeat() : 0 }

/** 手牌：带牌 ID，动画靠它认牌。 */
const handFace = (game: CardGameId, c: CardView, extra: string, index: number): string =>
  faceHtml(game, c, extra, `data-act="select" data-index="${index}" data-cid="${escape(c.id)}"`)

const SUMMARY: Record<CardGameId, {tagline: string; seats: string; sample: () => CardView[]}> = {
  mahjong: {tagline: '四人桌 · 缺一门 · 吃碰杠胡', seats: '4 人', sample: () => [
    {id: 's1', label: '1筒', rank: 1, suit: 'p', color: 'blue'}, {id: 's2', label: '中', rank: 5, suit: 'z', color: 'red'}, {id: 's3', label: '9万', rank: 9, suit: 'm', color: 'black'}]},
  zipai: {tagline: '三人桌 · 二七十 · 十五油起胡', seats: '3 人', sample: () => [
    {id: 's1', label: '二', rank: 2, suit: 's', color: 'red'}, {id: 's2', label: '柒', rank: 7, suit: 'b', color: 'red'}, {id: 's3', label: '十', rank: 10, suit: 's', color: 'red'}]},
  doudizhu: {tagline: '三人桌 · 叫地主 · 炸弹翻倍', seats: '3 人', sample: () => [
    {id: 's1', label: 'A', rank: 14, suit: 'S', color: 'black', sub: '♠'}, {id: 's2', label: 'K', rank: 13, suit: 'H', color: 'red', sub: '♥'}, {id: 's3', label: '2', rank: 15, suit: 'D', color: 'red', sub: '♦'}]},
}
const HALL_ORDER: CardGameId[] = ['mahjong', 'zipai', 'doudizhu']

function renderHall(): string {
  const games = getActiveSaveSnapshot().cards.games
  return `<div class="cd-hall">${HALL_ORDER.map(id => `
    <button class="cd-door cd-door-${id}" data-act="page" data-id="${id}">
      <span class="cd-door-cards">${SUMMARY[id].sample().map(c => faceHtml(id, c)).join('')}</span>
      <b>${escape(GAMES[id].name)}</b>
      <span>${escape(SUMMARY[id].tagline)}</span>
      <small>${games[id].plays ? `${games[id].plays} 局 · ${games[id].wins} 胜` : '还没玩过'}</small>
    </button>`).join('')}</div>`
}

function respondInvite(accept: boolean): void {
  const had = !!pendingInvite
  if (pendingInvite) answerInvite(pendingInvite.req, accept)
  pendingInvite = null
  renderInvite()
  // 面板收着时接受邀请，入房后要能看到房间。
  if (accept && had && (!root || root.hidden)) openCards()
}

function onInviteClick(event: Event): void {
  const act = (event.target as Element | null)?.closest<HTMLElement>('[data-act]')?.dataset.act
  if (act === 'invite-yes') respondInvite(true)
  else if (act === 'invite-no') respondInvite(false)
}

function ensureRoot(): void {
  if (root) return
  root = document.createElement('div')
  root.className = 'cards-root'
  root.hidden = true
  root.innerHTML = `
    <div class="cards-scrim" data-act="close"></div>
    <section class="cards-panel" role="dialog" aria-modal="true" aria-label="桂林牌局">
      <header class="cd-head">
        <button class="cd-backward" data-act="back" aria-label="返回" hidden>‹</button>
        <div class="cd-brand"><span class="cd-seal">牌</span><div><h2></h2><p></p></div></div>
        <div class="cd-meta" aria-label="局况"></div>
        <button class="cd-rank" data-act="board">排行榜</button>
        <button class="cd-close" data-act="close" aria-label="关闭牌局">×</button>
      </header>
      <div class="cards-body"></div>
      <p class="cd-live" aria-live="polite"></p>
    </section>`
  document.body.append(root)
  body = root.querySelector('.cards-body')
  liveBox = root.querySelector('.cd-live')
  inviteBox = document.createElement('div')
  inviteBox.className = 'cd-invite'
  inviteBox.setAttribute('role', 'region')
  inviteBox.setAttribute('aria-label', '牌局邀请')
  inviteBox.hidden = true
  // 邀请卡显隐时同帧塞内容，读屏常漏念；播报交给一直在场的节点。
  inviteNote = document.createElement('p')
  inviteNote.className = 'cd-live'
  inviteNote.setAttribute('aria-live', 'assertive')
  document.body.append(inviteBox, inviteNote)
  inviteBox.addEventListener('click', onInviteClick)
  inviteBox.addEventListener('focusin', event => {
    const from = event.relatedTarget
    if (from instanceof HTMLElement && !inviteBox?.contains(from) && !root?.contains(from)) inviteReturn = from
  })
  root.addEventListener('click', onClick)
  // 房间号填到一半被别的刷新打断时照旧；回车直接加入。
  root.addEventListener('input', event => {
    const input = event.target
    if (input instanceof HTMLInputElement && input.matches('.cd-room-input')) roomCode = input.value
  })
  root.addEventListener('keydown', event => {
    const input = event.target
    if (event.key === 'Enter' && !event.isComposing && input instanceof HTMLInputElement && input.matches('.cd-room-input')) { event.preventDefault(); joinTyped() }
  })
  startWatchdog()
  window.addEventListener('keydown', event => {
    if (event.defaultPrevented || event.isComposing) return
    const open = !!root && !root.hidden
    if (event.key === 'Tab' && open) { trapFocus(event); return }
    // V：第一视角 / 俯视来回切（打字、按住连发或叠着其他弹窗时不抢）。
    const typing = isTextInputTarget(event.target) || isTextInputTarget(document.activeElement)
    if (open && table3d && root?.querySelector('.cd-table:not(.flat) .cd-views') && !typing && !event.repeat && !event.shiftKey && !event.metaKey && !event.ctrlKey && !event.altKey && !document.querySelector('dialog[open]') && event.code === 'KeyV') {
      event.preventDefault()
      event.stopPropagation()
      switchView(table3d.view() === 'seat' ? 'top' : 'seat')
      return
    }
    if (event.code !== 'Escape') return
    // 面板收着时，邀请卡只在自己有焦点时接 Escape，不抢走路界面和聊天框的 Escape。
    const invite = !!inviteBox && !inviteBox.hidden && (open || inviteBox.contains(document.activeElement))
    if (!invite && !open) return
    event.preventDefault()
    event.stopPropagation()
    if (invite) respondInvite(false)
    // Escape 先收起邀请签、规则抽屉，再关面板。
    else if (seatPop >= 0) { seatPop = -1; render() }
    else if (rulesOpen) { rulesOpen = false; render() }
    else closeCards()
  }, true)
}

/** 面板是模态的：Tab 只在面板和正在弹的邀请卡里转。 */
function trapFocus(event: KeyboardEvent): void {
  const panel = root?.querySelector<HTMLElement>('.cards-panel')
  if (!panel) return
  const scopes = inviteBox && !inviteBox.hidden ? [panel, inviteBox] : [panel]
  const items = scopes.flatMap(scope => Array.from(scope.querySelectorAll<HTMLElement>('button:not(:disabled), [href], input, select, [tabindex]:not([tabindex="-1"])')))
    .filter(el => el.getClientRects().length > 0)
  if (!items.length) return
  const first = items[0], last = items[items.length - 1]
  const inside = scopes.some(scope => scope.contains(document.activeElement))
  if (event.shiftKey ? !inside || document.activeElement === first : !inside || document.activeElement === last) {
    event.preventDefault()
    ;(event.shiftKey ? last : first).focus()
  }
}

function onClick(event: Event): void {
  const el = (event.target as Element | null)?.closest<HTMLElement>('[data-act]')
  if (!root || root.hidden) return
  // 邀请签展开时，点签外任何地方都先收起它。
  const inPop = !!(event.target as Element | null)?.closest('.cd-slot-pop')
  if (seatPop >= 0 && !inPop && el?.dataset.act !== 'seat-invite') { seatPop = -1; render() }
  if (!el) return
  const act = el.dataset.act
  if (act === 'close') { closeCards(); return }
  if (act === 'page') {
    const next = el.dataset.id as CardGameId
    if (GAMES[next]) { gameId = page = next; rulesOpen = false; seatPop = -1; render() }
    return
  }
  if (act === 'rules') {
    rulesOpen = !rulesOpen
    fresh = rulesOpen ? 'rules' : ''
    render()
    return
  }
  if (act === 'seat-invite') {
    const index = Number(el.dataset.index)
    seatPop = seatPop === index ? -1 : index
    fresh = seatPop >= 0 ? 'pop' : ''
    render()
    return
  }
  if (act === 'copy-room') {
    const id = currentRoom()?.id
    if (!id) return
    const failed = (): void => toast('复制没成功，长按房间号手动复制')
    if (navigator.clipboard?.writeText) void navigator.clipboard.writeText(id).then(() => toast('房间号已复制，发给好友就能加入'), failed)
    else failed()
    return
  }
  if (act === 'board-play') {
    const id = boardGame()
    boardOpen = false
    if (id !== 'all') gameId = page = id
    else page = 'hall'
    render()
    return
  }
  if (act === 'back') {
    if (rulesOpen) { rulesOpen = false; render(); return }
    if (boardOpen) { boardOpen = false; render(); return }
    if (tutorialOpen) { tutorialOpen = false; render(); return }
    if (isRoomActive()) { toast('先离开房间再返回'); return }
    if (state && state.phase !== 'over') { toast('这局还没打完，点 × 可以先收起牌桌'); return }
    if (state) state = null
    else { page = 'hall'; rulesOpen = false }
    render()
    return
  }
  if (act === 'board') {
    if (state && state.phase !== 'over') { toast('先打完这一局再看排行榜'); return }
    if (isRoomActive()) { toast('先离开房间再看排行榜'); return }
    state = null
    boardOpen = !boardOpen
    tutorialOpen = false
    if (boardOpen) setBoard(page === 'hall' ? 'all' : page)
    render()
    return
  }
  if (act === 'stake') {
    const value = Number(el.dataset.value)
    if (STAKES.includes(value)) { stake = value; render() }
    return
  }
  if (act === 'start') { newRound(); return }
  if (act === 'tutorial') { tutorialOpen = true; render(); return }
  if (act === 'hint') { hint(); return }
  if (act === 'create-room') { createRoom(gameId, stake); return }
  if (act === 'join-room') { joinTyped(); return }
  if (act === 'invite') {
    const uid = Number(el.dataset.uid)
    const name = el.dataset.name ?? '玩家'
    // 还没开房就点了空位邀请：先替他开好房，再发邀请。
    if (!uid || !currentRoom() && !createRoom(gameId, stake)) return
    inviteUid(uid, name)
    invited.set(uid, Date.now() + 30000)
    setTimeout(render, 30100)
    render()
    return
  }
  if (act === 'ready') { toggleReady(); return }
  if (act === 'post-invite') {
    if (!currentRoom() && !createRoom(gameId, stake)) return
    void postInvite()
    return
  }
  if (act === 'start-room') { startRoom(); return }
  if (act === 'leave-room') {
    seatPop = -1
    if (isRoomActive()) leaveRoom()
    else { state = null; render() }
    return
  }
  if (act === 'invite-yes' || act === 'invite-no') { respondInvite(act === 'invite-yes'); return }
  if (act === 'resync') { resyncRoom(); return }
  if (act === 'view') { switchView(el.dataset.view === 'top' ? 'top' : 'seat'); return }
  if (act === 'select') {
    const index = Number(el.dataset.index)
    if (!state || Number.isNaN(index)) return
    // 麻将、字牌一次打一张：点一下选中，再点同一张直接打出。
    if (state.game !== 'doudizhu') {
      const again = state.selection.length === 1 && state.selection[0] === index
      if (again && state.phase === 'discard' && state.turn === mySeat()) { dispatch('discard'); return }
      state.selection = again ? [] : [index]
    } else {
      state.selection = state.selection.includes(index) ? state.selection.filter(i => i !== index) : [...state.selection, index]
    }
    if (!refreshPick()) render()
    return
  }
  if (act === 'action' && el.dataset.id) dispatch(el.dataset.id)
}

function joinTyped(): void {
  const input = root?.querySelector<HTMLInputElement>('.cd-room-input')
  roomCode = input?.value.trim() ?? roomCode
  joinRoom(roomCode, gameId, stake)
}

/** 准备台：规则抽屉开没开、哪个空位的邀请签展开着、房间号填到一半——整块重画后照旧。 */
let rulesOpen = false
let seatPop = -1
let roomCode = ''
/** 刚展开的抽屉或邀请签：只在展开那一下播进场，别的重画不重播。 */
let fresh: '' | 'rules' | 'pop' = ''
/** 刚邀请过的人：30 秒内不重复邀请。 */
const invited = new Map<number, number>()
let invitedRoom = ''
const LOBBY_AI = ['阿秀', '老表', '阿婆']

interface Slot {name: string; human: boolean; me: boolean; host: boolean; ready: boolean}

/** 座位按自己坐南、逆时针排：下家在右、对家在上、上家在左，和 3D 牌桌一致。 */
const placesOf = (count: number): string[] => count === 4 ? ['bottom', 'right', 'top', 'left'] : ['bottom', 'right', 'left']

function invitePop(room: RoomView | null): string {
  const online = !!net?.self().uid
  const seated = new Set(room?.seats.map(s => s.uid) ?? [])
  const now = Date.now()
  const peers = net?.peers().filter(p => p.uid && p.name && !seated.has(p.uid)).slice(0, 6) ?? []
  const cooling = now < postedUntil
  const list = !online
    ? '<span class="cd-pop-none">登录并联机后才能邀请</span>'
    : peers.length
      ? peers.map(p => {
        const sent = (invited.get(p.uid) ?? 0) > now
        return `<button class="cd-pop-peer" data-act="invite" data-uid="${p.uid}" data-name="${escape(p.name)}"${sent ? ' disabled' : ''}><b>${escape(p.name)}</b><span>${sent ? '已邀请' : '邀请'}</span></button>`
      }).join('')
      : '<span class="cd-pop-none">附近还没有其他玩家</span>'
  return `
    <div class="cd-slot-pop${fresh === 'pop' ? ' enter' : ''}" role="group" aria-label="邀请入座">
      ${list}
      ${online ? `<button class="cd-pop-chat" data-act="post-invite"${cooling ? ' disabled' : ''}>${cooling ? '已发到世界聊天' : '发到世界聊天'}</button>` : ''}
    </div>`
}

function slotHtml(game: CardGameId, slot: Slot, index: number, place: string, invitable: boolean, room: RoomView | null): string {
  const tag = game === 'mahjong' ? '东南西北'[index] : index === 0 && game !== 'doudizhu' ? '庄' : slot.me ? '我' : slot.human ? [...slot.name][0] ?? '' : ''
  const kind = slot.me ? 'me' : slot.human ? 'human' : 'ai'
  const state = slot.me && !room
    ? `钱包 ¥${getActiveSaveSnapshot().money.toLocaleString('zh-CN')}`
    : slot.human
      ? room?.stage === 'waiting' ? slot.ready ? '已准备' : '未准备' : ''
      : '电脑代打'
  const open = invitable && seatPop === index
  return `
    <div class="cd-slot cd-slot-${place}" data-seat="${index}" data-kind="${kind}"${slot.human && room ? ` data-ready="${slot.ready}"` : ''}>
      <span class="cd-slot-tag">${escape(tag)}</span>
      <b class="cd-slot-name">${slot.me ? '你' : escape(slot.name)}${slot.host ? '<em>房主</em>' : ''}</b>
      <small class="cd-slot-state">${state}</small>
      ${invitable ? `<button class="cd-slot-invite" data-act="seat-invite" data-index="${index}" aria-expanded="${open}" aria-label="邀请玩家顶替${escape(slot.name)}">邀请</button>` : ''}
      ${open ? invitePop(room) : ''}
    </div>`
}

/** 开桌台：桌子居中，座位围桌常驻——空位就是电脑代打，点「邀请」就地拉附近玩家或发世界聊天。 */
function renderDesk(room: RoomView | null): string {
  const game = room?.game ?? gameId
  const g = GAMES[game]
  const rec = getActiveSaveSnapshot().cards.games[game]
  const count = room ? room.seats.length : game === 'mahjong' ? 4 : 3
  const me = room ? Math.max(0, room.mySeat) : 0
  const places = placesOf(count)
  // 刚点加入、房主还没回座位时不能邀请：房号可能根本不存在。
  const waiting = !room || room.stage === 'waiting' && room.mySeat >= 0
  const slots: Slot[] = room
    ? room.seats.map(s => ({name: s.name, human: s.human, me: s.me, host: uidIsHost(room, s.uid), ready: s.ready}))
    : Array.from({length: count}, (_, i) => ({name: i ? LOBBY_AI[i % LOBBY_AI.length] : '', human: !i, me: !i, host: false, ready: true}))
  const seats = slots.map((slot, i) => slotHtml(game, slot, i, places[(i - me + count) % count], waiting && !slot.human, room)).join('')
  const tutorial = !room && hasTutorial(game)
  return `
    <div class="cd-prep">
      <nav class="cd-prep-bar" aria-label="${escape(g.name)}">
        ${tutorial ? `<button class="cd-learn${tutorialDone(game) ? '' : ' fresh'}" data-act="tutorial">${tutorialDone(game) ? '教学' : '先看教学'}</button>` : ''}
        <button class="cd-rules-btn" data-act="rules" aria-expanded="${rulesOpen}" aria-controls="cd-rules">规则</button>
        ${rec.plays ? `<span class="cd-record">${rec.plays} 局 · ${rec.wins} 胜 · 最好 ¥${rec.best.toLocaleString('zh-CN')}</span>` : ''}
      </nav>
      <div class="cd-desk cd-desk-${game}" data-mode="${room ? 'room' : 'lobby'}" data-seats="${count}">
        ${seats}
        <div class="cd-core">${room ? roomCore(room) : lobbyCore()}</div>
      </div>
      <aside class="cd-rules${fresh === 'rules' ? ' enter' : ''}" id="cd-rules" aria-label="${escape(g.name)}规则"${rulesOpen ? '' : ' hidden'}>
        <header><b>${escape(g.subtitle)}</b><button class="cd-rules-x" data-act="rules" aria-label="收起规则">×</button></header>
        <ol>${g.rules.map(r => `<li>${escape(r)}</li>`).join('')}</ol>
        ${tutorial ? '<button class="cd-learn" data-act="tutorial">一步步看教学</button>' : ''}
      </aside>
    </div>`
}

function lobbyCore(): string {
  const money = getActiveSaveSnapshot().money
  const bonusDone = getActiveSaveSnapshot().cards.bonusDay >= beijingDay(Date.now())
  return `
    <div class="cd-stakes" role="group" aria-label="底注">
      <span class="cd-core-label" aria-hidden="true">底注</span>
      ${STAKES.map(v => `<button class="cd-stake${v === stake ? ' on' : ''}${money < v ? ' poor' : ''}" data-act="stake" data-id="${v}" data-value="${v}" aria-pressed="${v === stake}">¥${v}</button>`).join('')}
    </div>
    <div class="cd-go">
      <button class="cd-start" data-act="start">单机开桌</button>
      <button class="cd-open" data-act="create-room">开房间</button>
    </div>
    <p class="cd-bonus${bonusDone ? ' done' : ''}">${bonusDone ? '今日首胜奖励已领' : `今日首胜再得 ¥${DAILY_WIN_BONUS}`}</p>
    <div class="cd-join">
      <input class="cd-room-input" type="text" maxlength="64" placeholder="有房间号？" aria-label="房间号" value="${escape(roomCode)}">
      <button class="cd-join-btn" data-act="join-room">加入</button>
    </div>`
}

function roomCore(room: RoomView): string {
  const host = isRoomHost()
  const mine = room.mySeat >= 0 ? room.seats[room.mySeat] : null
  const waitingFor = room.seats.filter(s => s.human && !s.ready).length
  const status = !mine
    ? '正在入座…'
    : host
      ? waitingFor ? `等 ${waitingFor} 人准备` : '都准备好了'
      : mine.ready ? '等房主开局' : '准备好就点「准备」'
  const ready = mine && !host ? `<button class="${!host && !mine.ready ? 'cd-start' : 'cd-open'}" data-act="ready">${mine.ready ? '取消准备' : '准备'}</button>` : ''
  return `
    <button class="cd-code" data-act="copy-room" aria-label="复制房间号 ${escape(room.id)}"><small>房号</small><code>${escape(room.id)}</code></button>
    <span class="cd-room-stake">底注 ¥${room.stake}</span>
    <p class="cd-core-state" data-waiting="${waitingFor}">${status}</p>
    <div class="cd-go">
      ${host ? `<button class="cd-start" data-act="start-room"${waitingFor ? ' aria-disabled="true"' : ''}>开始牌局</button>` : ''}
      ${ready}
    </div>
    <button class="cd-leave" data-act="leave-room">离开房间</button>`
}

/** 把房间发到世界聊天，别人在聊天里点卡片就能直接加入；30 秒内不重复发。 */
let postedUntil = 0
async function postInvite(): Promise<void> {
  const room = currentRoom()
  if (!room || Date.now() < postedUntil) return
  postedUntil = Date.now() + 30000
  render()
  const ack = await chatStore.send('world', inviteText({game: room.game, stake: room.stake,
    humans: room.seats.filter(s => s.human).length, size: room.seats.length, roomId: room.id}))
  if (ack.ok) toast('已发到世界聊天，等人加入吧')
  else { postedUntil = 0; toast(ack.msg || '发送失败，联机后再试') }
  setTimeout(render, 30100)
  render()
}

/** 从聊天卡片进来：直接打开对应棋牌并加入房间。 */
export function joinCardsRoom(roomId: string, game: CardGameId, stake: number): void {
  openCards(game)
  if (currentRoom()?.id === roomId) return
  if (isRoomActive()) { toast('你已经在别的牌桌里，先离开再加入'); return }
  if (state && state.phase !== 'over') { toast('这局还没打完，先打完再加入'); return }
  state = null
  joinRoom(roomId, game, stake)
  render()
}

function uidIsHost(room: RoomView, uid: number): boolean { return !!uid && uid === room.hostUid }

/** 麻将手牌提示：打哪张能听，选中后能胡什么、还剩几张。 */
function waitHints(s: GameState, me: number): {ready: Set<number>; waits: {card: CardView; left: number}[]} {
  const none = {ready: new Set<number>(), waits: []}
  if (s.game === 'doudizhu' || s.phase === 'over') return none
  const {hand, melds} = s.seats[me]
  const waitsOf = s.game === 'mahjong' ? mahjongWaits : zipaiWaits
  const ready = new Set<number>()
  let waits: CardView[] = []
  // 麻将 14 张、字牌 21 张时该打一张。
  if (hand.length % 3 === (s.game === 'mahjong' ? 2 : 0)) {
    if (s.turn !== me || s.phase !== 'discard') return none
    const memo = new Map<string, CardView[]>()
    hand.forEach((c, i) => {
      const key = `${c.suit}${c.rank}`
      const list = memo.get(key) ?? waitsOf(hand, melds, i)
      memo.set(key, list)
      if (list.length) ready.add(i)
      if (s.selection[0] === i) waits = list
    })
  } else waits = waitsOf(hand, melds)
  const rivers = (s.data as {rivers?: CardView[][]}).rivers ?? [s.discard]
  const open = [...hand, ...rivers.flat(), ...s.seats.flatMap(seat => seat.melds.flatMap(m => m.cards))]
  return {ready, waits: waits.map(card => ({card, left: Math.max(0, 4 - open.filter(c => c.suit === card.suit && c.rank === card.rank).length)}))}
}

/** 缺一门进度：手里万筒条各几张。 */
function suitNote(s: GameState, me: number): string {
  const all = [...s.seats[me].hand, ...s.seats[me].melds.flatMap(m => m.cards)]
  const parts = ([['m', '万'], ['p', '筒'], ['s', '条']] as const).map(([suit, name]) => ({name, n: all.filter(c => c.suit === suit).length}))
  const missing = parts.find(v => !v.n)
  return missing ? `已缺${missing.name}` : `三门齐·胡不了：${parts.map(v => v.name + v.n).join(' ')}`
}

/** 斗地主每家刚说的话：不叫 / 叫地主 / 不要。 */
function speech(s: GameState): Record<number, string> {
  if (s.game !== 'doudizhu' || s.result) return {}
  const d = s.data as {bidTurn: number; landlord: number; passes: number; lastPlay: unknown}
  const out: Record<number, string> = {}
  if (s.phase === 'bid') for (let i = 0; i < d.bidTurn; i++) out[i] = '不叫'
  else if (d.lastPlay && d.passes === 1) out[(s.turn + 2) % 3] = '不要'
  return out
}

/** 斗地主轮到自己，但一手能压的都没有。 */
function mustPass(s: GameState, me: number): boolean {
  if (s.game !== 'doudizhu' || s.phase !== 'play' || s.turn !== me) return false
  const last = (s.data as {lastPlay: {seat: number} | null}).lastPlay
  return !!last && last.seat !== me && !doudizhuOptions(s, me).length
}

/** 要不起就替自己点「不要」，留一秒多让人看清上家出了什么。 */
function tickAutoPass(dt: number): void {
  const s = state
  if (!s || !mustPass(s, mySeat())) { autoPass.key = ''; return }
  const last = (s.data as {lastPlay: {combo: {cards: CardView[]}}}).lastPlay
  const key = `${s.roundId}:${last.combo.cards.map(c => c.id).join()}:${s.seats[mySeat()].hand.length}`
  if (autoPass.key !== key) { autoPass = {key, left: 1.3}; return }
  if (autoPass.left <= 0) return
  autoPass.left -= dt
  if (autoPass.left <= 0) dispatch('pass')
}

/** 帮忙选牌：斗地主连点换下一种出法，麻将、字牌选建议打的那张。 */
function hint(): void {
  const s = state
  if (!s || s.turn !== mySeat()) return
  const seat = s.seats[mySeat()]
  if (s.game === 'doudizhu') {
    const options = doudizhuOptions(s, mySeat())
    if (!options.length) return
    const key = `${s.roundId}:${s.log.length}:${seat.hand.length}`
    hintAt = {key, index: hintAt.key === key ? (hintAt.index + 1) % options.length : 0}
    const ids = new Set(options[hintAt.index].map(c => c.id))
    s.selection = seat.hand.flatMap((c, i) => ids.has(c.id) ? [i] : [])
  } else {
    s.selection = [s.game === 'mahjong' ? mahjongAdvice(seat.hand, seat.melds) : zipaiAdvice(seat.hand, seat.melds)]
  }
  if (!refreshPick()) render()
}

const meldName = (label: string): string => ['暗杠', '杠', '碰', '吃', '胡'].find(w => label.includes(w)) ?? ''
/** 副露按种类合并成「碰×3」：组数再多也不挤掉分数，data-kind 给动效和校验定位。 */
const meldTally = (melds: readonly {label: string}[]): string => {
  const counts = new Map<string, number>()
  for (const m of melds) { const kind = meldName(m.label); if (kind) counts.set(kind, (counts.get(kind) ?? 0) + 1) }
  return [...counts].map(([kind, n]) => `<em data-kind="${kind}">${kind}${n > 1 ? `<i>×${n}</i>` : ''}</em>`).join('')
}

/** 谁在出牌、我能不能动、是不是要不起。 */
function turnOf(s: GameState, me: number): {acting: number; canAct: boolean; stuck: boolean} {
  const claimSeat = (s.data as {claimSeat?: number}).claimSeat ?? -1
  const acting = s.phase === 'claim' ? claimSeat : s.turn
  return {acting, canAct: acting === me && s.phase !== 'over', stuck: mustPass(s, me)}
}

/** 局况：缺门、油数或倍数、底注、剩牌。挂在顶栏，不占桌面。 */
function tableNotes(s: GameState, me: number): string {
  return [
    s.game === 'mahjong' ? suitNote(s, me) : '',
    s.game === 'zipai' ? '15 油起胡' : '',
    s.game === 'doudizhu' ? `${Math.min(8, 2 ** ((s.data as {bombs?: number}).bombs ?? 0))} 倍` : '',
    `底注 ¥${currentRoom()?.stake ?? stake}`,
    s.game === 'doudizhu' ? '' : `剩 ${s.deckCount} 张`,
  ].filter(Boolean).map(v => `<span>${escape(v)}</span>`).join('')
    + (isRoomActive() ? `<span class="cd-net-tag">${isRoomHost() ? '房主' : '联机'}</span>` : '')
}

/** 决策托盘：提示语、被抢的那张牌、能点的动作。选牌时只重画这一块。 */
function trayHtml(s: GameState, me: number): string {
  const {canAct, stuck} = turnOf(s, me)
  const chosen = s.game === 'doudizhu' && s.selection.length ? doudizhuCheck(s, me) : null
  // 点了没反应的按钮不给点：没选牌不能打，斗地主选的牌出不了就置灰。
  const buttons = canAct && !stuck ? s.actions.map(a => ({...a, off:
    a.id === 'discard' ? s.selection.length !== 1 : a.id === 'play' ? !chosen?.ok : false})) : []
  const canHint = canAct && !stuck && (s.phase === 'discard' || s.phase === 'play')
  const claimed = s.phase === 'claim' && canAct ? (s.data as {pending?: {card: CardView} | null}).pending?.card : undefined
  const actions = (canHint ? '<button class="cd-act cd-tip" data-act="hint">提示</button>' : '') + buttons.map(a =>
    `<button class="cd-act${a.tone ? ` cd-tone-${a.tone}` : ''}" data-act="action" data-id="${escape(a.id)}"${a.off ? ' disabled' : ''}>${escape(a.id === 'discard' ? '打出' : a.label)}</button>`).join('')
  const prompt = s.result ? '本局结束' : stuck ? '要不起，自动过' : s.selection.length && s.game === 'doudizhu' && canAct && s.phase === 'play'
    ? chosen ? chosen.ok ? chosen.name : `${chosen.name}，压不过上家` : '这几张凑不成牌型'
    : s.prompt
  // 自动过的读秒线按剩余时间起跑，重画也接得上。
  const countdown = stuck ? `<i class="cd-countdown" style="--left:${(autoPass.left > 0 ? autoPass.left : 1.3).toFixed(2)}s"></i>` : ''
  return `<p class="cd-prompt">${claimed ? faceHtml(s.game, claimed, ' cd-mini') : ''}<span>${escape(prompt)}${countdown}</span></p><div class="cd-actions">${actions}</div>`
}

/** 听牌条：麻将、字牌选中一张时显示打掉它之后听哪些。 */
function waitsHtml(s: GameState, me: number): string {
  const hints = waitHints(s, me)
  return hints.waits.length ? `
    <div class="cd-waits"><b>${hints.ready.size ? '打这张，胡' : '听牌，胡'}</b>${hints.waits.slice(0, 9).map(w => `<span>${faceHtml(s.game, w.card, ' cd-mini')}<i>${w.left} 张</i></span>`).join('')}</div>` : ''
}

/** 选牌只动手牌高亮、听牌条和决策托盘，不重画整桌、不碰 3D。 */
function refreshPick(): boolean {
  const s = state
  const bar = body?.querySelector<HTMLElement>('.cd-table .cd-bar')
  if (!s || !body || !bar) return false
  const me = mySeat()
  for (const card of Array.from(body.querySelectorAll<HTMLElement>('.cd-hand .cd-card'))) {
    const on = s.selection.includes(Number(card.dataset.index))
    card.classList.toggle('on', on)
    card.setAttribute('aria-pressed', String(on))
  }
  // 托盘里刚点过的按钮重画后把焦点还回去，键盘连按提示不断。
  const held = document.activeElement instanceof HTMLElement && bar.contains(document.activeElement)
    ? `[data-act="${document.activeElement.dataset.act}"]${document.activeElement.dataset.id ? `[data-id="${document.activeElement.dataset.id}"]` : ''}` : ''
  bar.innerHTML = trayHtml(s, me)
  if (held) bar.querySelector<HTMLElement>(held)?.focus({preventScroll: true})
  const waits = waitsHtml(s, me)
  const old = body.querySelector('.cd-waits')
  if (old) old.outerHTML = waits
  else if (waits) bar.insertAdjacentHTML('beforebegin', waits)
  const said = bar.querySelector('.cd-prompt span')?.textContent ?? ''
  if (liveBox && liveBox.textContent !== said) liveBox.textContent = said
  return true
}


/** 结算明细拆成一枚枚印：牌型倍数、钓鱼、油数逐个盖下；合计那枚标 total，动画里滚数字。 */
function resultChips(game: CardGameId, detail: string): string {
  return detail.split(/ · |，/).filter(Boolean).map(part => {
    const total = /^共 \d+ (番|倍)|^\d+ (倍|油)/.test(part)
    // 「清一色 ×4」「钓鱼 ×2（五条 西）」拆成名 + 倍数小注；「共 16 倍（封顶）」「27 油（15 油起胡）」把括号收成小注。
    const fan = game === 'mahjong' && !total ? /^(\S+) ×(\d+)(?:（(.+)）)?$/.exec(part) : null
    const note = fan ? null : /^(.+?)（(.+)）$/.exec(part)
    const [main, sub] = fan
      ? [fan[1], `×${fan[2]}${fan[3] ? ` ${fan[3]}` : ''}`]
      : note ? [note[1], note[2]] : [part, '']
    return `<span class="cd-chip${total ? ' total' : ''}">${escape(main)}${sub ? `<i>${escape(sub)}</i>` : ''}</span>`
  }).join('')
}
function renderTable(): string {
  const s = state!
  const me = mySeat()
  const places = s.seats.length === 4 ? ['bottom', 'right', 'top', 'left'] : ['bottom', 'right', 'left']
  const landlord = (s.data as {landlord?: number}).landlord
  const {acting, canAct, stuck} = turnOf(s, me)
  const tagOf = (i: number): string => s.game === 'doudizhu' && landlord !== undefined && landlord >= 0
    ? landlord === i ? '地主' : '农民'
    : s.game === 'mahjong' ? '东南西北'[i] : s.seats[i].tag ?? ''
  const said = speech(s)
  // 对手贴着 3D 桌边（--at-* 锚点）；自己的身份和分数并进手牌坞左缘。
  const seatCard = (i: number): string => {
    const seat = s.seats[i]
    const mine = i === me
    const low = s.game === 'doudizhu' && seat.hand.length <= 2
    return `
    <div class="cd-seat ${mine ? 'cd-me' : `cd-at-${places[(i - me + s.seats.length) % s.seats.length]}`}${i === acting && s.phase !== 'over' ? ' turn' : ''}" data-seat="${i}">
      <span class="cd-seat-tag">${escape(tagOf(i))}</span>
      <b class="cd-seat-name">${mine ? '你' : escape(seat.name.replace('（庄）', ''))}${s.game !== 'doudizhu' && i === 0 ? '<em>庄</em>' : ''}</b>
      ${mine ? '' : `<span class="cd-seat-hand${low ? ' low' : ''}">${low ? '只剩 ' : ''}<b>${seat.hand.length}</b> 张</span>`}
      <span class="cd-seat-score">${seat.score > 0 ? '+' : ''}${seat.score}</span>
      ${said[i] ? `<span class="cd-say">${said[i]}</span>` : ''}
      <span class="cd-seat-melds">${meldTally(seat.melds)}</span>
    </div>`
  }
  const seatHtml = s.seats.map((_, i) => i === me ? '' : seatCard(i)).join('')

  // 建不起 3D 时的平面牌河。
  const lastPlay = (s.data as {lastPlay?: {combo: {cards: CardView[]}} | null}).lastPlay
  const onTable = s.game === 'doudizhu' ? lastPlay?.combo.cards ?? [] : s.discard.slice(-24)
  const flat = table3dFailed
    ? `<div class="cd-discard">${onTable.map(c => faceHtml(s.game, c, ' cd-mini', `data-cid="${escape(c.id)}"`, false)).join('')}</div>` : ''

  const mine = s.seats[me]
  const hints = waitHints(s, me)
  const drawn = s.turn === me ? (s.data as {drawn?: string}).drawn : ''
  const order = mine.hand.map((c, i) => ({c, i}))
  if (s.game !== 'mahjong') order.sort((a, b) => (s.game === 'doudizhu' ? b.c.rank - a.c.rank : a.c.rank - b.c.rank) || (a.c.suit ?? '').localeCompare(b.c.suit ?? ''))
  if (drawn) order.sort((a, b) => Number(a.c.id === drawn) - Number(b.c.id === drawn))
  const hand = order.map(({c, i}) => handFace(s.game, c,
    `${s.selection.includes(i) ? ' on' : ''}${hints.ready.has(i) ? ' ready' : ''}${c.id === drawn ? ' drawn' : ''}`, i)).join('')

  const delta = s.result?.deltas?.[me] ?? s.result?.delta ?? 0
  const heading = s.result ? delta > 0 ? '你赢了' : delta < 0 ? '这局输了' : s.result.title : ''
  const result = s.result ? `
    <div class="cd-result">
      <h3>${escape(heading)}</h3>
      ${heading === s.result.title ? '' : `<p>${escape(s.result.title)}</p>`}
      <p class="cd-chips">${resultChips(s.game, s.result.detail)}</p>
      <strong class="${delta >= 0 ? 'win' : 'lose'}">${delta >= 0 ? '+' : '-'}¥${Math.abs(delta)}</strong>
      ${s.result.deltas ? `<ul class="cd-bill">${s.seats.map((seat, i) => {
        const score = s.result!.deltas![i] ?? 0
        return `<li><span>${escape(seat.name.replace('（庄）', ''))}</span><b>${score > 0 ? '+' : ''}${score}</b></li>`
      }).join('')}</ul>` : ''}
      <div>${!isRoomActive() || isRoomHost() ? `<button class="cd-act cd-tone-primary" data-act="${isRoomActive() ? 'start-room' : 'start'}">再来一局</button>` : ''}<button class="cd-act cd-tone-ghost" data-act="leave-room">${isRoomActive() ? '离开房间' : '返回'}</button></div>
    </div>` : ''

  return `
    <div class="cd-table cd-t-${s.game}${table3dFailed ? ' flat' : ''}" data-phase="${escape(s.phase)}" data-turn="${s.turn}" data-my-seat="${me}" data-can-act="${canAct && !stuck ? '1' : '0'}">
      <div class="cd-felt">
        ${flat}
        ${seatHtml}
        ${table3dFailed ? '' : viewsHtml()}
        ${isRoomActive() && !isRoomHost() ? '<button class="cd-resync" data-act="resync">重新同步牌面</button>' : ''}
      </div>
      <div class="cd-dock">
        ${waitsHtml(s, me)}
        <div class="cd-bar" role="group" aria-label="出牌">${trayHtml(s, me)}</div>
        <div class="cd-deck">
          ${seatCard(me)}
          <div class="cd-hand cd-h-${s.game}" style="--n:${Math.max(1, mine.hand.length)}">${hand}</div>
        </div>
      </div>
      ${result}
    </div>`
}

const VIEWS: [ViewMode, string][] = [['seat', '第一视角'], ['top', '俯视']]
/** 视角签筒：两支签，当前视角那支抽高。V 键在两档间切换。 */
function viewsHtml(): string {
  const now = table3d?.view() ?? readView()
  return `<div class="cd-views" role="group" aria-label="视角" aria-keyshortcuts="V">${VIEWS.map(([id, name]) =>
    `<button type="button" class="cd-view-stick" aria-pressed="${id === now}" data-act="view" data-id="${id}" data-view="${id}" title="${name}（V 切换）"><span>${name}</span></button>`).join('')}</div>`
}

/** 切视角只动画布和两支签，不重绘牌桌。 */
function switchView(next: ViewMode): void {
  if (!table3d) return
  table3d.setView(next)
  root?.querySelectorAll<HTMLElement>('.cd-view-stick').forEach(stick => stick.setAttribute('aria-pressed', String(stick.dataset.view === next)))
}

/** 把 3D 画布挂回重绘后的牌桌；画布本身一直复用。 */
function mountTable(): void {
  if (!body || !state) return
  if (!table3d && !table3dFailed) {
    table3d = createTable3D()
    if (!table3d) { table3dFailed = true; body.innerHTML = renderTable() }
    else {
      const made = table3d
      made.canvas.addEventListener('webglcontextlost', event => {
        event.preventDefault()
        if (table3d !== made) return
        dropTable3D(); table3dFailed = true; render()
      })
      stageSize = new ResizeObserver(entries => {
        const box = entries.at(-1)?.contentRect
        if (box) table3d?.resize(Math.round(box.width), Math.round(box.height))
      })
    }
  }
  const felt = body.querySelector<HTMLElement>('.cd-felt')
  if (!table3d || !felt) return
  felt.prepend(table3d.canvas)
  stageSize?.disconnect()
  stageSize?.observe(felt)
  const landlord = (state.data as {landlord?: number}).landlord
  table3d.update(state, mySeat(), isRoomActive() && landlord !== undefined && landlord !== mySeat())
}

function dropTable3D(): void {
  stageSize?.disconnect()
  stageSize = null
  const gone = table3d
  table3d = null
  gone?.dispose()
}

function renderInvite(): void {
  if (pendingInvite && !inviteBox) ensureRoot()
  if (!inviteBox) return
  // 邀请卡挂在面板外：弹着时面板不能再宣称模态，否则读屏把邀请卡整个藏掉。
  root?.querySelector('.cards-panel')?.setAttribute('aria-modal', pendingInvite ? 'false' : 'true')
  if (!pendingInvite) {
    const hadFocus = inviteBox.contains(document.activeElement)
    inviteBox.hidden = true
    inviteBox.innerHTML = ''
    inviteKey = ''
    if (inviteNote) inviteNote.textContent = ''
    // 焦点在邀请卡上时卡没了：面板开着落回面板，收着还给进来前的地方，别掉到 body。
    if (hadFocus) {
      const back = root && !root.hidden ? root.querySelector<HTMLElement>('.cd-close') : inviteReturn?.isConnected ? inviteReturn : null
      back?.focus({preventScroll: true})
    }
    inviteReturn = null
    return
  }
  const invite = pendingInvite
  const key = `${invite.roomId}|${invite.name}`
  inviteBox.hidden = false
  if (key !== inviteKey && inviteNote) {
    // 先清空、隔一帧再写：新建的节点和同文案的第二条邀请都能被念出来。
    const note = inviteNote
    const said = `${invite.name} 邀请你打${GAMES[invite.game].name}，按 Tab 到邀请卡接受或拒绝`
    note.textContent = ''
    requestAnimationFrame(() => { if (inviteKey === key) note.textContent = said })
  }
  inviteKey = key
  inviteBox.innerHTML = `
    <div class="cd-invite-card">
      <span class="cd-intro-kicker">牌局邀请</span>
      <h3>${escape(invite.name)} 邀请你打牌</h3>
      <p>${escape(GAMES[invite.game].name)} · 底注 ¥${invite.stake} · 房间 ${escape(invite.roomId)}</p>
      <div><button class="cd-net-btn cd-primary" data-act="invite-yes">接受</button><button class="cd-net-btn cd-ghost" data-act="invite-no">拒绝</button></div>
    </div>`
}

/** 牌桌一帧最多重绘一次：电脑连走几步、联机连收几包时只画最后的样子。 */
let paintFrame = 0
function render(): void {
  if (!state) { cancelAnimationFrame(paintFrame); paintFrame = 0; paint(); return }
  paintFrame ||= requestAnimationFrame(() => { paintFrame = 0; paint() })
}

/** 整块重画会把焦点丢回 body、跳出模态面板：按原按钮找回，找不到就落到面板里第一个能点的地方。 */
function keepFocus(was: HTMLElement | null): void {
  if (!root || !body || !was) return
  const now = document.activeElement
  if (now instanceof HTMLElement && root.contains(now) && now.getClientRects().length) return
  if (was instanceof HTMLInputElement && was.classList.contains('cd-room-input')) {
    const input = body.querySelector<HTMLInputElement>('.cd-room-input')
    if (input && input.getClientRects().length) {
      input.focus({preventScroll: true})
      const at = was.selectionStart ?? input.value.length
      input.setSelectionRange(at, was.selectionEnd ?? at)
      return
    }
  }
  const {act, id, index, uid} = was.dataset
  // 原按钮重画后可能置灰或藏起来：只认还能点、看得见的。
  const usable = (sel: string): HTMLElement | undefined => Array.from(body!.querySelectorAll<HTMLElement>(sel))
    .find(el => !(el as HTMLButtonElement).disabled && el.getClientRects().length > 0)
  const same = act ? usable(`[data-act="${CSS.escape(act)}"]${id ? `[data-id="${CSS.escape(id)}"]` : ''}${index ? `[data-index="${CSS.escape(index)}"]` : ''}${uid ? `[data-uid="${CSS.escape(uid)}"]` : ''}`) : undefined
  // 邀请签收起后，焦点回到那个座位的「邀请」。
  const seat = was.closest<HTMLElement>('[data-seat]')?.dataset.seat
  const home = seat ? usable(`[data-seat="${CSS.escape(seat)}"] button`) : undefined
  const next = same ?? home ?? usable('button, [href], [tabindex="0"]') ?? root.querySelector<HTMLElement>('.cd-close')
  next?.focus({preventScroll: true})
}

function paint(): void {
  if (!root || !body || root.hidden) return
  const active = document.activeElement
  const was = active instanceof HTMLElement && root.contains(active) ? active : null
  const room = currentRoom()
  // 接别的牌种的邀请、输入别桌房号时，顶栏跟着房间走。
  if (room) gameId = room.game
  else if (state) gameId = state.game
  if (isRoomActive() || state) { page = gameId; tutorialOpen = false; boardOpen = false }
  if (state || boardOpen || tutorialOpen || page === 'hall' && !room) { rulesOpen = false; seatPop = -1 }
  root.querySelector('.cd-rank')?.classList.toggle('on', boardOpen)
  root.dataset.game = page
  root.classList.toggle('playing', !!state)
  const inHall = page === 'hall'
  root.querySelector('h2')!.textContent = boardOpen && inHall ? '牌局排行榜' : inHall ? '桂林牌局' : GAMES[page as CardGameId].name
  root.querySelector('.cd-brand p')!.textContent = inHall ? '选一款开打' : SUMMARY[page as CardGameId].tagline
  root.querySelector<HTMLElement>('.cd-backward')!.hidden = inHall && !boardOpen
  const meta = root.querySelector<HTMLElement>('.cd-meta')!
  const notes = state ? tableNotes(state, mySeat()) : ''
  if (meta.innerHTML !== notes) meta.innerHTML = notes
  root.dataset.view = state
    ? 'table'
    : room
      ? 'room'
      : boardOpen
        ? 'board'
        : tutorialOpen && page !== 'hall' && hasTutorial(page)
          ? 'tutorial'
          : inHall
            ? 'hall'
            : 'lobby'
  if (boardOpen && !state && !room) renderBoard(body)
  else if (tutorialOpen && page !== 'hall' && hasTutorial(page) && !state && !room) {
    const game = page
    if (!body.querySelector('.cd-tut')) mountTutorial(body, game, play => { tutorialOpen = false; if (play) newRound(game, STAKES[0]); else render() })
  }
  else if (state) {
    beforeRender(body)
    body.innerHTML = renderTable()
    mountTable()
    afterRender(body, state)
  } else body.innerHTML = page === 'hall' && !room ? renderHall() : renderDesk(room)
  const said = state ? body.querySelector('.cd-prompt span')?.textContent ?? '' : ''
  if (liveBox && liveBox.textContent !== said) liveBox.textContent = said
  if (!state) { forgetTable(); dropTable3D() }
  // 只在切换页面时淡入；选底注、别人准备这类局部刷新不重播。
  const view = state ? 'table' : room ? `room:${room.id}` : boardOpen ? 'board' : tutorialOpen ? 'tutorial' : `lobby:${page}`
  if (view !== shownView && !state && !boardOpen && !tutorialOpen) enterView(body)
  shownView = view
  fresh = ''
  keepFocus(was)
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
  if (!outcome.ok) toast('牌局结算没成功，金额未变动，稍后再试')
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
  tickAutoPass(dt)
  if (isRoomActive()) { roomTick(dt); return }
  // 轮到自己出牌、或等自己决定吃碰杠胡时，电脑不动。
  if (s.turn === 0 || s.phase === 'claim' && s.seats[(s.data as {claimSeat: number}).claimSeat]?.human) return
  aiTimer -= dt
  if (aiTimer > 0) return
  GAMES[s.game].aiStep(s, s.turn)
  aiTimer = 0.55
  checkSettlement()
  render()
}

export function openCards(next?: CardGameId): void {
  ensureRoot()
  if (next && GAMES[next]) { gameId = page = next; state = null; boardOpen = tutorialOpen = rulesOpen = false; seatPop = -1 }
  if (!root || !body) return
  if (root.hidden) returnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null
  document.body.dataset.cardsOpen = '1'
  root.hidden = false
  holdWalker(true)
  requestAnimationFrame(() => root?.classList.add('show'))
  if (timer === null) timer = window.setInterval(() => tick(0.12), 120)
  render()
  root.querySelector<HTMLElement>('.cd-close')?.focus({preventScroll: true})
  void fontsReady().then(changed => { if (changed) { table3d?.redrawFaces(); render() } })
}

export function closeCards(): void {
  if (!root || root.hidden) return
  root.classList.remove('show')
  root.hidden = true
  rulesOpen = false
  seatPop = -1
  roomCode = ''
  dropTable3D()
  forgetTable()
  shownView = ''
  delete document.body.dataset.cardsOpen
  holdWalker(false)
  if (timer !== null) { clearInterval(timer); timer = null }
  const prev = returnFocus
  returnFocus = null
  if (prev && prev.isConnected) prev.focus({preventScroll: true})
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
  aiTimer = DEAL_SECONDS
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
    onRoom: () => {
      const r = currentRoom()
      if ((r?.id ?? '') !== invitedRoom) { invitedRoom = r?.id ?? ''; invited.clear() }
      if (r && r.mySeat >= 0) roomCode = ''
      render()
    },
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
