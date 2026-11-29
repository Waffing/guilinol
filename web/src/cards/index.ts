/** 桂林牌局：桂林字牌 / 桂柳麻将 / 欢乐斗地主，一个全屏牌桌共用三套规则引擎。 */
import './cards.css'
import {cardsTransaction} from '../game/commerce'
import {getActiveSaveSnapshot} from '../game/save'
import {makeRng} from './deck'
import {CARD_GAME_IDS, type CardGameId} from './save-block'
import type {CardGame, CardView, GameState} from './types'
import {doudizhu, doudizhuSuggest} from './rules/doudizhu'
import {mahjong} from './rules/mahjong'
import {zipai} from './rules/zipai'

const GAMES: Record<CardGameId, CardGame> = {zipai, mahjong, doudizhu}
const STAKES = [10, 50, 200, 1000]

let root: HTMLElement | null = null
let body: HTMLElement | null = null
let state: GameState | null = null
let gameId: CardGameId = 'zipai'
let stake = 50
let rng = makeRng()
let timer: number | null = null
let aiTimer = 0
const settled = new Set<string>()
let holdWalker: (on: boolean) => void = () => {}
let toast: (text: string) => void = () => {}

const escape = (s: string) => s.replace(/[&<>"]/g, ch => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;'}[ch] ?? ch))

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
        <nav class="cd-tabs">${CARD_GAME_IDS.map(id => `<button class="cd-tab" data-act="tab" data-id="${id}">${GAMES[id].name}</button>`).join('')}</nav>
        <button class="cd-close" data-act="close" aria-label="关闭牌局">×</button>
      </header>
      <div class="cards-body"></div>
    </section>`
  document.body.append(root)
  body = root.querySelector('.cards-body')
  root.addEventListener('click', onClick)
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
    gameId = next
    state = null
    render()
    return
  }
  if (act === 'stake') {
    const value = Number(el.dataset.value)
    if (STAKES.includes(value)) { stake = value; render() }
    return
  }
  if (act === 'start') { newRound(); return }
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
        <button class="cd-start" data-act="start">开一桌</button>
        <div class="cd-record"><span>${rec.plays} 局</span><span>${rec.wins} 胜</span><span>最好 ¥${rec.best}</span></div>
      </section>
    </div>`
}

function renderTable(): string {
  const s = state!
  const g = GAMES[s.game]
  const seatHtml = s.seats.map((seat, i) => `
    <div class="cd-seat${i === s.turn && s.phase !== 'over' ? ' turn' : ''}">
      <div class="cd-seat-top"><b>${escape(seat.name)}</b><span>${escape(seat.tag ?? '')}</span></div>
      <div class="cd-seat-melds">${seat.melds.map(m => `<em>${escape(m.label)}</em>`).join('')}</div>
      <div class="cd-seat-hand"><span class="cd-back"></span><b>${seat.hand.length}</b><small>张</small></div>
      <div class="cd-seat-score">桌分 ${seat.score > 0 ? '+' : ''}${seat.score}</div>
    </div>`).join('')

  const discard = s.discard.slice(-12).map(c => `<span class="cd-card cd-mini cd-${c.color}"><b>${escape(c.label)}</b></span>`).join('')
  const bottom = s.bottom.length ? `<div class="cd-bottom"><span>底牌</span>${s.bottom.map(c => cardFace(c)).join('')}</div>` : ''
  const hand = s.seats[0].hand.map((c, i) => cardFace(c, s.selection.includes(i), i)).join('')
  const actions = s.actions.map(a => `<button class="cd-act${a.tone ? ` cd-${a.tone}` : ''}" data-act="action" data-id="${escape(a.id)}">${escape(a.label)}</button>`).join('')
  const readout = Object.entries(s.rule).filter(([, v]) => v !== undefined).map(([k, v]) => `<span>${escape(k)} <b>${escape(String(v))}</b></span>`).join('')
  const result = s.result ? `
    <div class="cd-result">
      <h3>${escape(s.result.title)}</h3><p>${escape(s.result.detail)}</p>
      <strong class="${s.result.delta >= 0 ? 'win' : 'lose'}">${s.result.delta >= 0 ? '+' : ''}¥${s.result.delta}</strong>
      <div><button class="cd-act cd-primary" data-act="start">再来一局</button><button class="cd-act cd-ghost" data-act="tab" data-id="${s.game}">返回牌桌</button></div>
    </div>` : ''

  return `
    <div class="cd-table">
      <div class="cd-seats">${seatHtml}</div>
      <div class="cd-felt">
        <p class="cd-prompt">${escape(s.prompt)}</p>
        <div class="cd-readout">${readout}</div>
        <div class="cd-discard">${discard || '<span class="cd-empty">牌河空空</span>'}</div>
        ${bottom}
        <div class="cd-log">${s.log.slice(-5).map(line => `<span>${escape(line)}</span>`).join('')}</div>
        <small class="cd-rules-hint">${escape(g.subtitle)} · 底注 ¥${stake}</small>
      </div>
    </div>
    <div class="cd-hand-row"><span class="cd-hand-label">你的手牌 ${s.seats[0].hand.length} 张</span><div class="cd-hand">${hand}</div></div>
    <div class="cd-actions">${actions}</div>
    ${result}`
}

function render(): void {
  if (!root || !body || root.hidden) return
  root.querySelectorAll<HTMLElement>('.cd-tab').forEach(tab => tab.classList.toggle('on', tab.dataset.id === gameId))
  body.innerHTML = state ? renderTable() : renderLobby()
}

function checkSettlement(): void {
  const s = state
  if (!s || s.phase !== 'over' || settled.has(s.roundId)) return
  settled.add(s.roundId)
  let delta = s.result?.delta ?? 0
  const balance = getActiveSaveSnapshot().money
  if (delta < 0 && balance + delta < 0) delta = -balance
  if (s.result) s.result.delta = delta
  const outcome = cardsTransaction(`cards:${s.roundId}`, s.game, block => {
    const rec = block.games[s.game as CardGameId]
    rec.plays += 1
    if (s.result?.win) rec.wins += 1
    rec.best = Math.max(rec.best, Math.abs(delta))
    rec.lastAt = Date.now()
    return delta
  })
  if (!outcome.ok) toast(`牌局结算失败：${outcome.code}`)
  window.dispatchEvent(new CustomEvent('glol:cards-round', {
    detail: {game: s.game, win: !!s.result?.win, delta, code: outcome.code},
  }))
  if (s.result?.win) window.dispatchEvent(new CustomEvent('glol:cards-win', {detail: {game: s.game, delta}}))
}

function tick(dt: number): void {
  const s = state
  if (!s || s.phase === 'over' || s.turn === 0) return
  aiTimer -= dt
  if (aiTimer > 0) return
  GAMES[s.game].aiStep(s)
  aiTimer = 0.55
  checkSettlement()
  render()
}

export function openCards(next?: CardGameId): void {
  ensureRoot()
  if (next && GAMES[next]) { gameId = next; state = null }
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
  suggest: () => state ? doudizhuSuggest(state) : null,
  settle: checkSettlement,
  isOpen: isCardsOpen,
}

/** 由 play 层调用：打开牌桌时冻结角色移动，并把提示回传给游戏 HUD。 */
export function configureCards(hooks: {hold?: (on: boolean) => void; toast?: (text: string) => void}): void {
  if (hooks.hold) holdWalker = hooks.hold
  if (hooks.toast) toast = hooks.toast
  if (isCardsOpen()) holdWalker(true)
}
