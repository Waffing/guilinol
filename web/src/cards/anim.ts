/**
 * 牌局动画。牌桌每一步都整块重绘，所以重绘前记下每张牌的位置，重绘后只让变化的部分动：
 * 发牌、摸牌、出牌（从手牌或座位飞到牌桌）、手牌归位、吃碰杠炸提示、轮次、结算。
 * 只改画面，不碰牌局状态；系统开了「减少动态效果」时全部跳过。
 */
import type {GameState} from './types'
import {playModules, type PlayModule} from '../play-module'

interface Shot {
  roundId: string
  /** 此刻该谁拿主意：抢牌阶段是被问的那家，不是 s.turn。结束后为 -1。 */
  acting: number
  over: boolean
  melds: string[][]
  hands: number[]
  scores: number[]
  table: Set<string>
  play: string
  /** 决策托盘里的按钮组合：换了一组才算新决策，才播入场。 */
  acts: string
  prompt: string
  cards: Map<string, DOMRect>
  seats: DOMRect[]
}

const OUT = 'cubic-bezier(.2, .8, .25, 1)'
const POP = 'cubic-bezier(.3, 1.5, .5, 1)'
/** 发牌动画总时长（秒），单机时电脑等发完再动。 */
export const DEAL_SECONDS = 1.1

let last: Shot | null = null
/** 正在滚的数字（合计和金额会同时滚），离桌时一起停。帧由主循环经 playModules 驱动（IDOK-930）。 */
const countUps = new Set<(now: number) => boolean>()
const countModule: PlayModule = {
  name: 'cards-countup',
  runsWhileCityPaused: true,
  resources: {owner: 'module', renderer: 'none'},
  update() {
    const now = performance.now()
    for (const step of countUps) if (!step(now)) countUps.delete(step)
    if (!countUps.size) playModules.exit(countModule)
  },
  dispose() { countUps.clear() },
}
const stopCounts = (): void => { playModules.exit(countModule); countUps.clear() }
/** 胡牌后延时放的鞭炮；离桌或开新局时撤掉。 */
let confettiTimer = 0

const reduced = (): boolean => matchMedia('(prefers-reduced-motion: reduce)').matches
const all = (host: ParentNode, sel: string): HTMLElement[] => Array.from(host.querySelectorAll<HTMLElement>(sel))
const seatNodes = (host: ParentNode): HTMLElement[] => all(host, '.cd-seat').sort((a, b) => Number(a.dataset.seat) - Number(b.dataset.seat))
const seen = (rect: DOMRect | undefined): rect is DOMRect => !!rect && rect.width > 0

function shot(host: HTMLElement, s: GameState): Shot {
  return {
    roundId: s.roundId, over: !!s.result,
    acting: s.result ? -1 : s.phase === 'claim' ? (s.data as {claimSeat?: number}).claimSeat ?? -1 : s.turn,
    melds: s.seats.map(seat => seat.melds.map(m => m.label)),
    hands: s.seats.map(seat => seat.hand.length),
    scores: s.seats.map(seat => seat.score),
    table: new Set(all(host, '.cd-discard [data-cid]').map(n => n.dataset.cid!)),
    play: (s.data as {lastPlay?: {combo?: {cards: {id: string}[]}} | null}).lastPlay?.combo?.cards[0]?.id ?? '',
    acts: `${s.turn}|${s.phase}|${all(host, '.cd-bar [data-act]').map(n => n.dataset.id ?? n.dataset.act).join()}`,
    prompt: host.querySelector('.cd-prompt span')?.textContent ?? '',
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
  clearFx(document)
  stopCounts()
}

/** 挂在面板上的大特效（朱砂印、金光、鞭炮）不跟着整桌重绘走，离桌和开新局要手动清。 */
function clearFx(scope: ParentNode): void {
  clearTimeout(confettiTimer)
  scope.querySelectorAll('.cd-shout, .cd-burst, .cd-confetti').forEach(node => node.remove())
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

type Shout = 'meld' | 'gang' | 'hu' | 'boom'

/**
 * 牌桌中央砸下一方朱砂印：「吃」「碰」「杠」「胡」「炸弹」。印落下那一刻冲出一圈波纹、溅开墨点；
 * 杠、胡、炸再加一轮金色放射光。挂在面板上，电脑下一步重绘不会打断它。
 */
function shout(host: HTMLElement, text: string, kind: Shout = 'meld'): void {
  const panel = host.parentElement ?? host
  panel.querySelector('.cd-shout')?.remove()
  const big = kind !== 'meld'
  const gold = kind === 'hu' || kind === 'gang'
  const word = document.createElement('div')
  word.className = `cd-shout cd-shout-${kind}`
  word.setAttribute('aria-hidden', 'true')
  word.innerHTML = `${big ? '<i class="cd-shout-rays"></i>' : ''}<i class="cd-shout-ring"></i><b class="${text.length > 1 ? 'wide' : ''}">${text}</b>`
  const splats = Array.from({length: big ? 12 : 8}, () => {
    const dot = document.createElement('i')
    dot.className = 'cd-splat'
    word.append(dot)
    return dot
  })
  panel.append(word)
  const life = big ? 1300 : 950
  const tilt = kind === 'hu' ? -6 : -3
  const seal = word.querySelector('b')!
  seal.animate([
    {transform: `scale(${big ? 3.2 : 2.5}) rotate(${tilt * 3}deg)`, opacity: 0},
    {transform: `scale(.9) rotate(${tilt}deg)`, opacity: 1, offset: .2},
    {transform: `scale(1.05) rotate(${tilt}deg)`, offset: .3},
    {transform: `scale(1) rotate(${tilt}deg)`, opacity: 1, offset: .78},
    {transform: `translateY(-26px) scale(1) rotate(${tilt}deg)`, opacity: 0},
  ], {duration: life, easing: OUT, fill: 'both'}).onfinish = () => word.remove()
  const hit = life * .2
  word.querySelector('.cd-shout-ring')!.animate([{transform: 'scale(.5)', opacity: .95}, {transform: `scale(${big ? 3.6 : 2.6})`, opacity: 0}],
    {duration: 620, delay: hit, easing: OUT, fill: 'both'})
  word.querySelector('.cd-shout-rays')?.animate([
    {transform: 'scale(.4) rotate(0deg)', opacity: 0},
    {transform: 'scale(1) rotate(14deg)', opacity: 1, offset: .3},
    {transform: 'scale(1.15) rotate(40deg)', opacity: 0},
  ], {duration: life, delay: hit * .6, easing: OUT, fill: 'both'})
  splats.forEach((dot, i) => {
    const angle = (i / splats.length) * Math.PI * 2 + (i % 3) * .35
    const reach = (big ? 92 : 70) + (i * 29) % 46
    const size = 5 + (i * 7) % 9
    dot.style.setProperty('--s', `${size}px`)
    if (gold) dot.classList.add('gold')
    dot.animate([
      {transform: 'translate(0, 0) scale(.3)', opacity: 1},
      {transform: `translate(${Math.cos(angle) * reach}px, ${Math.sin(angle) * reach}px) scale(1)`, opacity: 1, offset: .55},
      {transform: `translate(${Math.cos(angle) * reach * 1.12}px, ${Math.sin(angle) * reach * 1.12 + 14}px) scale(.8)`, opacity: 0},
    ], {duration: 700, delay: hit, easing: 'cubic-bezier(.1, .8, .3, 1)', fill: 'both'})
  })
}

/** 整张牌桌亮一下：胡牌、杠、炸弹落定的那一拍。 */
function burst(host: HTMLElement, power = 1): void {
  const panel = host.parentElement ?? host
  const glow = document.createElement('i')
  glow.className = 'cd-burst'
  panel.append(glow)
  glow.animate([{opacity: 0}, {opacity: power, offset: .18}, {opacity: 0}], {duration: 700, easing: 'ease-out'}).onfinish = () => glow.remove()
}

/** 胡牌放一挂鞭：红纸屑从桌顶炸开、打着旋飘下来；自己赢的更密，还夹金屑。 */
function confetti(host: HTMLElement, mine: boolean): void {
  const panel = host.parentElement ?? host
  const fall = panel.clientHeight * .62
  const rain = document.createElement('div')
  rain.className = 'cd-confetti'
  rain.setAttribute('aria-hidden', 'true')
  const n = mine ? 44 : 20
  for (let i = 0; i < n; i++) {
    const bit = document.createElement('i')
    if (mine && i % 4 === 0) bit.className = 'gold'
    rain.append(bit)
    // 炸开方向扇形铺开，再各自左右荡着落。
    const angle = -Math.PI / 2 + (Math.random() - .5) * Math.PI * 1.25
    const kick = 90 + Math.random() * 170
    const bx = Math.cos(angle) * kick * 1.6, by = Math.sin(angle) * kick * .7
    const sway = (Math.random() < .5 ? -1 : 1) * (24 + Math.random() * 40)
    const drop = fall * (.55 + Math.random() * .45)
    const spin = (Math.random() < .5 ? -1 : 1) * (300 + Math.random() * 500)
    bit.style.setProperty('--w', `${5 + Math.random() * 5}px`)
    bit.animate([
      {transform: 'translate(0, 0) rotate(0deg) rotateX(0deg) scale(.3)', opacity: 0, easing: 'cubic-bezier(.1, .85, .3, 1)'},
      {transform: `translate(${bx}px, ${by}px) rotate(${spin * .2}deg) rotateX(180deg) scale(1)`, opacity: 1, offset: .14, easing: 'ease-in-out'},
      {transform: `translate(${bx + sway}px, ${by + drop * .45}px) rotate(${spin * .55}deg) rotateX(540deg) scale(1)`, offset: .5, easing: 'ease-in-out'},
      {transform: `translate(${bx - sway * .6}px, ${by + drop}px) rotate(${spin}deg) rotateX(900deg) scale(.9)`, opacity: 0},
    ], {duration: 1900 + Math.random() * 1100, delay: Math.random() * 260, fill: 'backwards'})
  }
  panel.append(rain)
  setTimeout(() => rain.remove(), 3400)
}

/** 新摸的牌上掠过一道光。 */
function glint(node: HTMLElement, delay = 0): void {
  const line = document.createElement('i')
  line.className = 'cd-glint'
  node.append(line)
  line.animate([{transform: 'translateX(-120%) skewX(-18deg)', opacity: 0}, {opacity: 1, offset: .2}, {transform: 'translateX(260%) skewX(-18deg)', opacity: 0}],
    {duration: 700, delay, easing: 'cubic-bezier(.4, 0, .2, 1)', fill: 'both'}).onfinish = () => line.remove()
}

/**
 * 手牌跟着鼠标在 3D 里微微倾斜，牌面上一点高光随指针走，像实体卡牌。
 * 只给鼠标（触屏没有悬停）；事件挂在常驻的牌局容器上，整桌重绘不用重绑。
 */
const tilted = new WeakSet<HTMLElement>()
let tiltCard: HTMLElement | null = null
let pointer: {x: number; y: number} | null = null
function untilt(): void {
  if (!tiltCard) return
  tiltCard.classList.remove('tilt')
  for (const key of ['--rx', '--ry', '--mx', '--my']) tiltCard.style.removeProperty(key)
  tiltCard = null
}
function tiltAt(x: number, y: number, target: Element | null): void {
  const next = target?.closest?.<HTMLElement>('.cd-hand .cd-face') ?? null
  if (next !== tiltCard) { untilt(); tiltCard = next; tiltCard?.classList.add('tilt') }
  if (!tiltCard) return
  const r = tiltCard.getBoundingClientRect()
  if (!r.width) return
  const u = Math.min(1, Math.max(0, (x - r.left) / r.width))
  const v = Math.min(1, Math.max(0, (y - r.top) / r.height))
  tiltCard.style.setProperty('--rx', `${((.5 - v) * 22).toFixed(1)}deg`)
  tiltCard.style.setProperty('--ry', `${((u - .5) * 26).toFixed(1)}deg`)
  tiltCard.style.setProperty('--mx', `${(u * 100).toFixed(0)}%`)
  tiltCard.style.setProperty('--my', `${(v * 100).toFixed(0)}%`)
}
let tiltFrame = 0
function bindTilt(host: HTMLElement): void {
  if (tilted.has(host)) return
  tilted.add(host)
  // 高回报率鼠标一帧能来好几次 move：合到一帧量一次，免得反复强制排版。
  host.addEventListener('pointermove', e => {
    if (e.pointerType !== 'mouse' || reduced()) return
    pointer = {x: e.clientX, y: e.clientY}
    const target = e.target as Element | null
    if (!tiltFrame) tiltFrame = requestAnimationFrame(() => { tiltFrame = 0; if (pointer) tiltAt(pointer.x, pointer.y, target) })
  })
  host.addEventListener('pointerleave', () => { pointer = null; cancelAnimationFrame(tiltFrame); tiltFrame = 0; untilt() })
}
/** 整桌重绘后，鼠标还停在某张牌上就接着倾斜，不等下一次移动。 */
function retilt(): void {
  tiltCard = null
  if (pointer && !reduced()) tiltAt(pointer.x, pointer.y, document.elementFromPoint(pointer.x, pointer.y))
}

/** 数字从 0 滚到终值；文字里第一个整数参与滚动，其余原样保留。 */
function count(node: HTMLElement, delay: number, ms: number): void {
  // 只滚第一个带数字的文字节点，印里的小注（<i>）原样留着。
  const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT, {acceptNode: n => /\d/.test(n.nodeValue ?? '') ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP})
  const text = walker.nextNode() as Text | null
  if (!text) return
  const final = text.data
  const match = /\d+/.exec(final)
  if (!match || match[0] === '0') return
  const target = Number(match[0])
  const at = (k: number): string => final.slice(0, match.index) + Math.round(target * (1 - (1 - k) ** 3)) + final.slice(match.index + match[0].length)
  text.data = at(0)
  const start = performance.now() + delay
  // 返回 false 表示滚完或节点已离开页面。
  countUps.add((now: number): boolean => {
    if (!node.isConnected) return false
    const k = Math.min(1, Math.max(0, (now - start) / ms))
    text.data = k >= 1 ? final : at(k)
    return k < 1
  })
  playModules.enter(countModule, undefined)
}

/** 结算：遮罩淡入、标题砸下、番种一枚枚盖章、合计和金额滚动、赢了撒铜钱。wait 留给先播的「胡」字。 */
function result(host: HTMLElement, wait = 0): void {
  const box = host.querySelector<HTMLElement>('.cd-result')
  if (!box) return
  box.animate([{opacity: 0}, {opacity: 1}], {duration: 240, delay: wait, fill: 'backwards'})
  box.querySelector('h3')?.animate([{transform: 'scale(2)', opacity: 0}, {transform: 'scale(1)', opacity: 1}], {duration: 380, delay: wait, easing: POP, fill: 'backwards'})
  all(box, ':scope > p, :scope > strong, :scope > ul, :scope > div').forEach((node, i) => {
    node.animate([{transform: 'translateY(10px)', opacity: 0}, {transform: 'none', opacity: 1}], {duration: 320, delay: wait + 240 + i * 70, easing: OUT, fill: 'backwards'})
  })
  const chips = all(box, '.cd-chip')
  chips.forEach((chip, i) => {
    chip.animate([
      {transform: 'scale(1.9) rotate(-8deg)', opacity: 0},
      {transform: 'scale(.94) rotate(0deg)', opacity: 1, offset: .6},
      {transform: 'none', opacity: 1},
    ], {duration: 360, delay: wait + 380 + i * 150, easing: OUT, fill: 'backwards'})
  })
  const settled = wait + 380 + chips.length * 150
  stopCounts()
  const total = box.querySelector<HTMLElement>('.cd-chip.total')
  if (total) count(total, settled - 150, 520)
  const money = box.querySelector<HTMLElement>('strong')
  const amount = Number((money?.textContent ?? '').replace(/[^\d-]/g, ''))
  if (!money || !Number.isFinite(amount) || !amount) return
  count(money, settled, 700)
  if (amount <= 0) return
  // 赢牌撒一把铜钱。
  const coins = Math.min(28, 14 + Math.round(Math.log2(amount) * 1.5))
  for (let i = 0; i < coins; i++) {
    const coin = document.createElement('i')
    coin.className = 'cd-coin'
    box.append(coin)
    const angle = -Math.PI / 2 + (i / (coins - 1) - .5) * 2.6
    const reach = 120 + (i * 37) % 110
    const x = Math.cos(angle) * reach, y = Math.sin(angle) * reach
    coin.animate([
      {transform: 'translate(-50%, -50%) scale(.4)', opacity: 0},
      {transform: 'translate(-50%, -50%) scale(.5)', opacity: 1, offset: .04},
      {transform: `translate(${x}px, ${y}px) rotate(${i * 40}deg)`, opacity: 1, offset: .45},
      {transform: `translate(${x * 1.25}px, ${y + 260}px) rotate(${i * 90}deg)`, opacity: 0},
    ], {duration: 1200, delay: settled + 160 + i * 12, easing: 'cubic-bezier(.2, .6, .6, 1)', fill: 'both'}).onfinish = () => coin.remove()
  }
}

/** 新一轮决策：按钮从托盘里错峰浮起，「胡」像印章一样盖下，主按钮扫过一道光。 */
function tray(host: HTMLElement): void {
  const buttons = all(host, '.cd-bar .cd-act')
  buttons.forEach((node, i) => {
    if (node.classList.contains('cd-tone-seal')) {
      node.animate([
        {transform: 'scale(1.7) rotate(-9deg)', opacity: 0},
        {transform: 'scale(.94) rotate(-2deg)', opacity: 1, offset: .55},
        {transform: 'none', opacity: 1},
      ], {duration: 460, delay: i * 60, easing: OUT, fill: 'backwards'})
    } else {
      node.animate([{transform: 'translateY(12px)', opacity: 0}, {transform: 'none', opacity: 1}], {duration: 280, delay: i * 60, easing: OUT, fill: 'backwards'})
    }
    if (!(node as HTMLButtonElement).disabled && /cd-tone-(primary|seal)/.test(node.className)) node.classList.add('cd-sheen')
  })
}

/** 轮到自己：托盘描金口沿上走过一道光。 */
function sweep(host: HTMLElement): void {
  const dock = host.querySelector<HTMLElement>('.cd-dock')
  if (!dock) return
  const line = document.createElement('i')
  line.className = 'cd-sweep'
  dock.append(line)
  line.animate([{transform: 'translateX(-30%)', opacity: 0}, {opacity: 1, offset: .25}, {transform: 'translateX(230%)', opacity: 0}],
    {duration: 1100, easing: 'cubic-bezier(.4, 0, .2, 1)'}).onfinish = () => line.remove()
}

/** 重绘后调用：对比上一帧，给变化的部分加动画。 */
export function afterRender(host: HTMLElement, s: GameState): void {
  const prev = last
  last = shot(host, s)
  bindTilt(host)
  retilt()
  if (reduced()) return
  const felt = host.querySelector<HTMLElement>('.cd-felt')
  if (!felt) return
  const hand = all(host, '.cd-hand [data-cid]')
  const seats = seatNodes(host)
  // 3D 牌桌在时，吃碰杠胡、炸弹由桌上的漫画爆字（table3d → comic）负责；这里的朱砂印只给平面兜底桌。
  const comic = !!host.querySelector('.cd-table:not(.flat)')
  measured = new Map()
  measure([...hand, ...all(host, '.cd-discard [data-cid]')])
  const feltRect = felt.getBoundingClientRect()
  const centre = (): DOMRect => {
    const r = feltRect
    return new DOMRect(r.left + r.width / 2 - 21, r.top + r.height / 2 - 29, 42, 58)
  }

  if (!prev || prev.roundId !== s.roundId) {
    if (prev) clearFx(host.parentElement ?? host)
    if (s.result) return
    if (last.acts.split('|')[2]) tray(host)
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
    else {
      fly(node, centre(), 320, 0, 10, true)
      if (node.classList.contains('drawn')) glint(node, 260)
    }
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
      // 补杠是原地把旧的碰改成杠，要取变了的那组，不是最后一组。
      const label = (seat.melds.find((m, k) => m.label !== before[k]) ?? seat.melds.at(-1))?.label ?? ''
      const word = [...'杠碰吃'].find(ch => label.includes(ch))
      pop(node.querySelector(`.cd-seat-melds em[data-kind$="${word ?? ''}"]`) ?? node.querySelector('.cd-seat-melds em:last-of-type'), 1.4)
      if (word && !comic) shout(host, word, word === '杠' ? 'gang' : 'meld')
      if (word === '杠' && !comic) burst(host, .55)
    }
  })
  if (last.acting !== prev.acting && last.acting >= 0) {
    pop(seats[last.acting]?.querySelector('.cd-seat-name'), 1.18)
    if (String(last.acting) === host.querySelector<HTMLElement>('.cd-table')?.dataset.mySeat) sweep(host)
  }
  if (!s.result && last.acts !== prev.acts && last.acts.split('|')[2]) tray(host)
  const prompt = host.querySelector<HTMLElement>('.cd-prompt span')
  if (prompt && last.prompt !== prev.prompt) prompt.animate([{transform: 'translateY(6px)', opacity: 0}, {transform: 'none', opacity: 1}], {duration: 240, easing: OUT})

  const play = (s.data as {lastPlay?: {combo?: {type?: string; cards: {id: string}[]}} | null}).lastPlay?.combo
  if (play && play.cards[0]?.id !== prev.play && (play.type === 'bomb' || play.type === 'rocket') && !comic) {
    shout(host, play.type === 'rocket' ? '王炸' : '炸弹', 'boom')
    burst(host, .8)
    felt.animate([0, -7, 6, -5, 4, -2, 0].map(x => ({transform: `translateX(${x}px)`})), {duration: 420, delay: 180})
  }
  if (s.result && !prev.over) {
    const title = s.result.title
    const word = s.game === 'doudizhu' ? '' : title.includes('自摸') ? '自摸' : title.includes('胡') ? '胡' : ''
    const me = Number(host.querySelector<HTMLElement>('.cd-table')?.dataset.mySeat ?? 0)
    const won = (s.result.deltas?.[me] ?? s.result.delta) > 0
    // 斗地主没有「胡」：赢了直接放鞭再亮结算。
    if (!word) { if (won) confetti(host, true); result(host, comic ? 1100 : 0); return }
    // 先砸「胡」，桌上翻牌、金光冲起，再亮结算。
    if (!comic) { shout(host, word, 'hu'); burst(host, 1) }
    const round = s.roundId
    clearTimeout(confettiTimer)
    confettiTimer = window.setTimeout(() => { if (last?.roundId === round && host.querySelector('.cd-result')) confetti(host, won) }, 260)
    if (won) {
      hand.forEach((node, i) => {
        node.animate([{translate: '0 0'}, {translate: '0 -22px', offset: .4}, {translate: '0 0'}], {duration: 520, delay: 200 + i * 45, easing: OUT})
        glint(node, 260 + i * 45)
      })
    }
    result(host, 1100)
  }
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
