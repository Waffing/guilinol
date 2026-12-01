/**
 * 牌局动画。牌桌每一步都整块重绘，所以重绘前记下每张牌的位置，重绘后只让变化的部分动：
 * 发牌、摸牌、出牌（从手牌或座位飞到牌桌）、手牌归位、吃碰杠炸提示、轮次、结算。
 * 只改画面，不碰牌局状态；系统开了「减少动态效果」时全部跳过。
 */
import type {GameState} from './types'

interface Shot {
  roundId: string
  turn: number
  over: boolean
  melds: string[][]
  hands: number[]
  scores: number[]
  table: Set<string>
  play: string
  cards: Map<string, DOMRect>
  seats: DOMRect[]
}

const OUT = 'cubic-bezier(.2, .8, .25, 1)'
const POP = 'cubic-bezier(.3, 1.5, .5, 1)'
/** 发牌动画总时长（秒），单机时电脑等发完再动。 */
export const DEAL_SECONDS = 1.1

let last: Shot | null = null
let countUp = 0

const reduced = (): boolean => matchMedia('(prefers-reduced-motion: reduce)').matches
const all = (host: ParentNode, sel: string): HTMLElement[] => Array.from(host.querySelectorAll<HTMLElement>(sel))
const seatNodes = (host: ParentNode): HTMLElement[] => all(host, '.cd-seat').sort((a, b) => Number(a.dataset.seat) - Number(b.dataset.seat))
const seen = (rect: DOMRect | undefined): rect is DOMRect => !!rect && rect.width > 0

function shot(host: HTMLElement, s: GameState): Shot {
  return {
    roundId: s.roundId, turn: s.turn, over: !!s.result,
    melds: s.seats.map(seat => seat.melds.map(m => m.label)),
    hands: s.seats.map(seat => seat.hand.length),
    scores: s.seats.map(seat => seat.score),
    table: new Set(all(host, '.cd-discard [data-cid]').map(n => n.dataset.cid!)),
    play: (s.data as {lastPlay?: {combo?: {cards: {id: string}[]}} | null}).lastPlay?.combo?.cards[0]?.id ?? '',
    cards: new Map(), seats: [],
  }
}

/** 重绘前调用：补上此刻各张牌和座位的屏幕位置（飞到一半的牌也按当前位置接着飞）。 */
export function beforeRender(host: HTMLElement): void {
  if (!last) return
  last.cards = new Map(all(host, '[data-cid]').map(n => [n.dataset.cid!, n.getBoundingClientRect()]))
  last.seats = seatNodes(host).map(n => n.getBoundingClientRect())
}

export function forgetTable(): void {
  last = null
  document.querySelector('.cd-shout')?.remove()
  cancelAnimationFrame(countUp)
}

/** 先一次量完再动，免得边量边改、每张牌都重新排版一遍。 */
let measured = new Map<HTMLElement, {rect: DOMRect; end: string}>()
const measure = (nodes: HTMLElement[]): void => {
  for (const node of nodes) measured.set(node, {rect: node.getBoundingClientRect(), end: getComputedStyle(node).transform})
}

/** 从 from 的位置和大小飞到元素现在的位置。 */
function fly(node: HTMLElement, from: DOMRect, ms: number, delay = 0, spin = 0, fade = false): void {
  const now = measured.get(node)
  if (!now?.rect.width) return
  const to = now.rect
  const dx = from.left + from.width / 2 - to.left - to.width / 2
  const dy = from.top + from.height / 2 - to.top - to.height / 2
  if (Math.hypot(dx, dy) < 1.5) return
  const scale = Math.min(2, Math.max(.5, from.height / to.height))
  const {end} = now
  node.classList.add('cd-fly')
  const motion = node.animate([
    {transform: `translate(${dx}px, ${dy}px) scale(${scale}) rotate(${spin}deg) ${end === 'none' ? '' : end}`, opacity: fade ? 0 : 1},
    {opacity: 1, offset: .35},
    {transform: end, opacity: 1},
  ], {duration: ms, delay, easing: OUT, fill: 'backwards'})
  motion.onfinish = motion.oncancel = () => node.classList.remove('cd-fly')
}

const pop = (node: Element | null | undefined, peak = 1.25): void => {
  node?.animate([{transform: 'scale(1)'}, {transform: `scale(${peak})`, offset: .4}, {transform: 'scale(1)'}], {duration: 320, easing: OUT})
}

/** 牌桌中央的「碰」「杠」「炸弹」字样；挂在面板上，电脑下一步重绘不会打断它。 */
function shout(host: HTMLElement, text: string): void {
  const panel = host.parentElement ?? host
  const word = document.createElement('div')
  word.className = 'cd-shout'
  word.textContent = text
  panel.querySelector('.cd-shout')?.remove()
  panel.append(word)
  word.animate([
    {transform: 'translate(-50%, -50%) scale(2.2)', opacity: 0},
    {transform: 'translate(-50%, -50%) scale(1)', opacity: 1, offset: .25},
    {transform: 'translate(-50%, -50%) scale(1)', opacity: 1, offset: .7},
    {transform: 'translate(-50%, -70%) scale(1)', opacity: 0},
  ], {duration: 900, easing: OUT, fill: 'both'}).onfinish = () => word.remove()
}

function result(host: HTMLElement): void {
  const box = host.querySelector<HTMLElement>('.cd-result')
  if (!box) return
  box.animate([{opacity: 0}, {opacity: 1}], {duration: 240})
  box.querySelector('h3')?.animate([{transform: 'scale(2)', opacity: 0}, {transform: 'scale(1)', opacity: 1}], {duration: 380, easing: POP, fill: 'backwards'})
  for (const node of all(box, 'p, div')) {
    node.animate([{transform: 'translateY(10px)', opacity: 0}, {transform: 'none', opacity: 1}], {duration: 300, delay: 260, easing: OUT, fill: 'backwards'})
  }
  const money = box.querySelector<HTMLElement>('strong')
  const final = money?.textContent ?? ''
  const amount = Number(final.replace(/[^\d-]/g, ''))
  if (!money || !Number.isFinite(amount) || !amount) return
  const start = performance.now()
  const step = (now: number): void => {
    if (!money.isConnected) return
    const k = Math.min(1, Math.max(0, (now - start) / 700))
    money.textContent = k >= 1 ? final : `${amount > 0 ? '+' : '-'}¥${Math.round(Math.abs(amount) * (1 - (1 - k) ** 3))}`
    if (k < 1) countUp = requestAnimationFrame(step)
  }
  cancelAnimationFrame(countUp)
  countUp = requestAnimationFrame(step)
  if (amount <= 0) return
  // 赢牌撒一把铜钱。
  for (let i = 0; i < 16; i++) {
    const coin = document.createElement('i')
    coin.className = 'cd-coin'
    box.append(coin)
    const angle = -Math.PI / 2 + (i / 15 - .5) * 2.6
    const reach = 120 + (i * 37) % 90
    const x = Math.cos(angle) * reach, y = Math.sin(angle) * reach
    coin.animate([
      {transform: 'translate(-50%, -50%) scale(.4)', opacity: 1},
      {transform: `translate(${x}px, ${y}px) rotate(${i * 40}deg)`, opacity: 1, offset: .45},
      {transform: `translate(${x * 1.25}px, ${y + 260}px) rotate(${i * 90}deg)`, opacity: 0},
    ], {duration: 1200, delay: 160 + i * 12, easing: 'cubic-bezier(.2, .6, .6, 1)', fill: 'both'}).onfinish = () => coin.remove()
  }
}

/** 重绘后调用：对比上一帧，给变化的部分加动画。 */
export function afterRender(host: HTMLElement, s: GameState): void {
  const prev = last
  last = shot(host, s)
  if (reduced()) return
  const felt = host.querySelector<HTMLElement>('.cd-felt')
  if (!felt) return
  const hand = all(host, '.cd-hand [data-cid]')
  const seats = seatNodes(host)
  measured = new Map()
  measure([...hand, ...all(host, '.cd-discard [data-cid]')])
  const feltRect = felt.getBoundingClientRect()
  const centre = (): DOMRect => {
    const r = feltRect
    return new DOMRect(r.left + r.width / 2 - 21, r.top + r.height / 2 - 29, 42, 58)
  }

  if (!prev || prev.roundId !== s.roundId) {
    if (s.result) return
    const from = centre()
    hand.forEach((node, i) => fly(node, from, 320, i * 32, -14, true))
    seats.forEach((node, i) => node.animate([{opacity: 0}, {opacity: 1}],
      {duration: 280, delay: i * 70, easing: OUT, fill: 'backwards'}))
    return
  }
  // 面板收起再打开、或窗口没铺开时没有旧位置，不补播。
  if (![...prev.cards.values()].some(seen)) return

  for (const node of hand) {
    const from = prev.cards.get(node.dataset.cid!)
    if (seen(from)) fly(node, from, 200)
    else fly(node, centre(), 320, 0, 10, true)
  }

  const fresh = all(host, '.cd-discard [data-cid]').filter(n => !prev.table.has(n.dataset.cid!))
  // 电脑出的牌没有旧位置，从少了牌的那个座位飞出来。
  const actor = s.seats.findIndex((seat, i) => seat.hand.length < (prev.hands[i] ?? 0))
  fresh.forEach((node, i) => {
    const from = prev.cards.get(node.dataset.cid!)
    const seat = prev.seats[actor]
    if (seen(from)) fly(node, from, 300, i * 24, 0)
    else if (seen(seat)) fly(node, new DOMRect(seat.left + seat.width / 2 - 15, seat.top + seat.height / 2 - 20, 30, 41), 320, i * 24, -20, true)
  })
  for (const node of all(host, '.cd-discard [data-cid]')) {
    const from = prev.cards.get(node.dataset.cid!)
    if (prev.table.has(node.dataset.cid!) && seen(from)) fly(node, from, 200)
  }

  s.seats.forEach((seat, i) => {
    const node = seats[i]
    if (!node) return
    if (seat.hand.length !== prev.hands[i]) pop(node.querySelector('.cd-seat-hand b'))
    if (seat.score !== prev.scores[i]) pop(node.querySelector('.cd-seat-score'), 1.15)
    const before = prev.melds[i] ?? []
    if (seat.melds.length > before.length || seat.melds.some((m, k) => m.label !== before[k])) {
      pop(node.querySelector('.cd-seat-melds em:last-of-type'), 1.4)
      const label = seat.melds.at(-1)?.label ?? ''
      const word = [...'杠碰吃'].find(ch => label.includes(ch))
      if (word) shout(host, word)
    }
  })
  if (s.turn !== prev.turn && !s.result) {
    pop(seats[s.turn]?.querySelector('.cd-seat-name'), 1.18)
  }

  const play = (s.data as {lastPlay?: {combo?: {type?: string; cards: {id: string}[]}} | null}).lastPlay?.combo
  if (play && play.cards[0]?.id !== prev.play && (play.type === 'bomb' || play.type === 'rocket')) {
    shout(host, play.type === 'rocket' ? '王炸' : '炸弹')
    felt.animate([0, -7, 6, -5, 4, -2, 0].map(x => ({transform: `translateX(${x}px)`})), {duration: 420, delay: 180})
  }
  if (s.result && !prev.over) result(host)
}

/** 大厅、房间、排行榜整块切换时的淡入。 */
export function enterView(host: HTMLElement): void {
  if (reduced()) return
  all(host, ':scope > * > *').forEach((node, i) => node.animate(
    [{opacity: 0, transform: 'translateY(8px)'}, {opacity: 1, transform: 'none'}],
    {duration: 220, delay: i * 45, easing: OUT, fill: 'backwards'}))
}

/** 排行榜逐行滑入。 */
export function enterRows(host: HTMLElement): void {
  if (reduced()) return
  all(host, '.cd-rank-row').forEach((node, i) => node.animate(
    [{opacity: 0, transform: 'translateX(-16px)'}, {opacity: 1, transform: 'none'}],
    {duration: 260, delay: Math.min(i, 12) * 35, easing: OUT, fill: 'backwards'}))
}
