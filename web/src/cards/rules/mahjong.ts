/**
 * 桂柳麻将（柳州玩法）翻倍制规则：136 张无花牌，四人 13/14 张起手，吃碰杠胡、缺一门。
 * 倍数：平胡 1×；碰碰胡、混一色、全求人 ×2，清一色、七对 ×4，豪华七对、字一色 ×8，双豪华七对 ×16；门清、杠上开花、海底 ×2，连乘 16 倍封顶。
 * 结算：封顶后再乘一五九东中钓鱼 ×(1+鱼)，点炮放铳者一家赔一份、自摸三家各给一份；直杠/补杠/暗杠另计每杠 1 底注（荒庄作废）。一炮一响、不做抢杠与互包。
 */
import {card, draw, removeAt, shuffle} from '../deck'
import {clearSelection, log, seats, setActions, type CardGame, type CardView, type GameState, type MeldView, type SeatView} from '../types'

export const MJ_CAP = 16

const SUITS = ['m', 'p', 's'] as const
const HONORS = ['东', '南', '西', '北', '中', '发', '白']
const HONOR_COLOR = ['black', 'black', 'black', 'black', 'red', 'jade', 'blue'] as const

interface MjData {
  stake: number
  dealer: number
  pending: {card: CardView; from: number} | null
  claimSeat: number
  passMask: number[]
  mult: number
  winner: number
  selfDraw: boolean
  kongDraw: boolean
  /** 刚摸到的牌，界面把它单独摆在手牌右边 */
  drawn: string
  /** 每家各自的牌河 */
  rivers: CardView[][]
  kongs: {seat: number; kind: 'ming' | 'bu' | 'an'; payer: number}[]
  pengs: {seat: number; tile: string; from: number}[]
  fish: string[]
  fishCount: number
}

const data = (s: GameState): MjData => s.data as unknown as MjData
const key = (c: CardView) => `${c.suit}${c.rank}`
const label = (c: CardView) => c.label
/** 按万、筒、条、字归类排好。 */
const arrange = (hand: CardView[]): CardView[] => [...hand].sort((a, b) => kindOf(a) - kindOf(b) || a.id.localeCompare(b.id))

export function buildDeck(): CardView[] {
  const out: CardView[] = []
  for (const suit of SUITS) {
    for (let rank = 1; rank <= 9; rank++) {
      for (let copy = 0; copy < 4; copy++) {
        out.push(card(`mj-${suit}-${rank}-${copy}`, `${rank}${suit === 'm' ? '万' : suit === 'p' ? '筒' : '条'}`,
          rank, suit === 'm' ? 'black' : suit === 'p' ? 'blue' : 'jade', suit))
      }
    }
  }
  HONORS.forEach((name, i) => {
    for (let copy = 0; copy < 4; copy++) {
      out.push(card(`mj-z-${i + 1}-${copy}`, name, i + 1, HONOR_COLOR[i], 'z'))
    }
  })
  return out
}

/** 34 种牌的序号：万筒条各 9 种，字牌 7 种。 */
const kindOf = (c: CardView): number => (c.suit === 'z' ? 27 : SUITS.indexOf(c.suit as 'm') * 9) + c.rank - 1
function tally(cards: CardView[]): number[] {
  const n = new Array<number>(34).fill(0)
  for (const c of cards) n[kindOf(c)]++
  return n
}

/** 剩下的牌能否全部拆成刻子和顺子。 */
function splits(n: number[]): boolean {
  const i = n.findIndex(v => v > 0)
  if (i < 0) return true
  if (n[i] >= 3) {
    n[i] -= 3
    const ok = splits(n)
    n[i] += 3
    if (ok) return true
  }
  if (i < 27 && i % 9 <= 6 && n[i + 1] && n[i + 2]) {
    n[i]--; n[i + 1]--; n[i + 2]--
    const ok = splits(n)
    n[i]++; n[i + 1]++; n[i + 2]++
    return ok
  }
  return false
}

export interface FanItem {name: string; times: number}

function shapeOf(concealed: CardView[], melds: MeldView[]): {seven: boolean; quads: number; n: number[]} | null {
  // 杠也只算一句，所以看暗手张数，不看总张数。
  if (concealed.length !== 14 - 3 * melds.length) return null
  const n = tally(concealed)
  if (!melds.length && n.every(v => v % 2 === 0)) {
    return {seven: true, quads: n.filter(v => v >= 4).length, n}
  }
  for (let i = 0; i < 34; i++) {
    if (n[i] < 2) continue
    n[i] -= 2
    const ok = splits(n)
    n[i] += 2
    if (ok) return {seven: false, quads: 0, n}
  }
  return null
}

/** 只看牌型（4 句 + 1 将，或七对含四张），不管缺一门。 */
export function mahjongShape(hand: CardView[], melds: MeldView[], extra?: CardView): boolean {
  return !!shapeOf(extra ? [...hand, extra] : hand, melds)
}

/** 倍数项明细；null 表示这手牌不能胡。 */
export function mahjongFans(hand: CardView[], melds: MeldView[], extra?: CardView, selfDraw = false, lastTile = false, kongDraw = false): FanItem[] | null {
  const concealed = extra ? [...hand, extra] : hand
  const shape = shapeOf(concealed, melds)
  if (!shape) return null
  const all = [...concealed, ...melds.flatMap(m => m.cards)]
  const suits = new Set(all.filter(c => c.suit !== 'z').map(c => c.suit))
  if (suits.size >= 3) return null // 缺一门：万条筒不能三门齐全

  const {seven, quads, n} = shape
  const items: FanItem[] = []
  if (seven) {
    items.push(quads >= 2 ? {name: '双豪华七对', times: 16} : quads === 1 ? {name: '豪华七对', times: 8} : {name: '七对', times: 4})
  } else if (melds.every(m => m.cards.every(c => key(c) === key(m.cards[0]))) && n.filter(v => v === 2).length === 1 && n.every(v => v === 0 || v === 2 || v === 3)) {
    items.push({name: '碰碰胡', times: 2})
  }
  const honors = all.some(c => c.suit === 'z')
  if (!suits.size) items.push({name: '字一色', times: 8})
  else if (suits.size === 1) items.push(honors ? {name: '混一色', times: 2} : {name: '清一色', times: 4})
  if (melds.length === 4 && melds.every(m => !m.label.startsWith('暗杠')) && !selfDraw && extra) {
    items.push({name: '全求人', times: 2})
  }
  if (!seven && melds.every(m => m.label.startsWith('暗杠'))) items.push({name: '门清', times: 2})
  if (kongDraw) items.push({name: '杠上开花', times: 2})
  if (lastTile) items.push({name: '海底', times: 2})
  // 什么翻倍都没有才记平胡 1 倍。
  if (!items.length) items.push({name: '平胡', times: 1})
  return items
}

/** 返回封顶后的连乘倍数（上限 16）；-1 表示这手牌不能胡。 */
export function mahjongTimes(...args: Parameters<typeof mahjongFans>): number {
  const items = mahjongFans(...args)
  return items ? Math.min(MJ_CAP, items.reduce((prod, item) => prod * item.times, 1)) : -1
}

const KINDS: CardView[] = []
/** 打出 hand[index] 后能胡哪些牌；空数组 = 没听。 */
export function mahjongWaits(hand: CardView[], melds: MeldView[], index = -1): CardView[] {
  const rest = index < 0 ? hand : hand.filter((_, i) => i !== index)
  if (rest.length !== 13 - 3 * melds.length) return []
  if (!KINDS.length) KINDS.push(...buildDeck().filter(c => c.id.endsWith('-0')))
  return KINDS.filter(c => mahjongTimes(rest, melds, c) >= 0)
}

function canPeng(hand: CardView[], c: CardView): boolean {
  return hand.filter(x => key(x) === key(c)).length >= 2
}
function canGang(hand: CardView[], c: CardView): boolean {
  return hand.filter(x => key(x) === key(c)).length >= 3
}
/** 所有吃法，每种牌面组合只列一次。 */
function eatGroups(hand: CardView[], c: CardView): CardView[][] {
  if (c.suit === 'z') return []
  const at = (rank: number) => hand.find(x => x.suit === c.suit && x.rank === rank)
  return [[-2, -1], [-1, 1], [1, 2]].map(([a, b]) => [at(c.rank + a), at(c.rank + b)])
    .filter((g): g is CardView[] => !!g[0] && !!g[1])
}

/** 自己回合能开的杠：四张在手的暗杠，或给碰过的牌补第四张。 */
function selfGangs(seat: SeatView): {tile: CardView; meld: number}[] {
  const out: {tile: CardView; meld: number}[] = []
  const n = tally(seat.hand)
  for (const c of seat.hand) {
    if (out.some(g => key(g.tile) === key(c))) continue
    const meld = seat.melds.findIndex(m => m.label.startsWith('碰') && key(m.cards[0]) === key(c))
    if (n[kindOf(c)] === 4 || meld >= 0) out.push({tile: c, meld})
  }
  return out
}

function discardActions(state: GameState, idx: number, times = -1): void {
  const gangs = state.pool.length ? selfGangs(state.seats[idx]) : []
  setActions(state,
    {id: 'discard', label: '打出选中牌', tone: 'primary'},
    ...(times >= 0 ? [{id: 'hu', label: `自摸（×${times}）`, tone: 'seal' as const}] : []),
    ...gangs.map(g => ({id: `selfgang:${key(g.tile)}`, label: `杠 ${label(g.tile)}`, tone: 'primary' as const})),
  )
}

/** 自摸三家各付一份，点炮由放铳者一家付一份；封顶外乘钓鱼，再叠加本局杠分。 */
function settle(state: GameState, winner: number, selfDraw: boolean, items: FanItem[], from = -1): void {
  const d = data(state)
  const raw = items.reduce((prod, item) => prod * item.times, 1)
  const capped = Math.min(MJ_CAP, raw)
  const fishCards = state.pool.slice(0, 2)
  const fish = fishCards.map(label)
  const fishCount = fishCards.filter(c => c.rank === 1 || c.rank === 5 || c.rank === 9).length
  const unit = capped * (1 + fishCount) * d.stake
  const deltas = state.seats.map((_, i) => selfDraw
    ? i === winner ? unit * 3 : -unit
    : i === winner ? unit : i === from ? -unit : 0)
  for (const k of d.kongs) {
    if (k.kind === 'an') {
      state.seats.forEach((_, i) => { deltas[i] += i === k.seat ? d.stake * 3 : -d.stake })
    } else if (k.payer >= 0 && k.payer < state.seats.length) {
      deltas[k.payer] -= d.stake
      deltas[k.seat] += d.stake
    }
  }
  deltas.forEach((v, i) => { state.seats[i].score += v })
  d.winner = winner
  d.selfDraw = selfDraw
  d.mult = capped
  d.fish = fish
  d.fishCount = fishCount
  state.phase = 'over'
  state.turn = winner
  state.actions = []
  state.selection = []
  const fishNote = fish.length ? ` · 钓鱼 ×${1 + fishCount}（${fish.join(' ')}）` : ''
  const kongNote = d.kongs.length ? ` · 杠分 ${d.kongs.length} 杠（每杠 ¥${d.stake}）` : ''
  const paoNote = selfDraw ? '' : ` · ${state.seats[from].name}点炮`
  state.result = {
    title: `${state.seats[winner].name}${selfDraw ? '自摸' : '胡牌'}`,
    detail: `${items.map(i => `${i.name} ×${i.times}`).join(' · ')}，共 ${capped} 倍${raw > MJ_CAP ? '（封顶）' : ''}${fishNote}${kongNote}${paoNote}`,
    delta: deltas[0],
    win: winner === 0,
    deltas,
  }
  log(state, `${state.seats[winner].name}${selfDraw ? '自摸' : `胡${state.seats[from].name}的牌`}，${capped} 倍${fish.length ? `，钓鱼 ${fishCount} 条` : ''}`)
}

function turnStart(state: GameState, idx: number, kongDraw = false): void {
  const d = data(state)
  state.turn = idx
  d.pending = null
  d.claimSeat = -1
  d.passMask = []
  d.kongDraw = kongDraw
  d.drawn = ''
  if (!state.pool.length) {
    state.phase = 'over'
    state.result = {title: '荒庄', detail: '牌墙摸完无人胡牌，本局不计盈亏', delta: 0, win: false, deltas: state.seats.map(() => 0)}
    state.actions = []
    return
  }
  const drawn = draw(state.pool, 1)[0]
  if (drawn) { state.seats[idx].hand.push(drawn); d.drawn = drawn.id }
  state.deckCount = state.pool.length
  state.seats[idx].hand = arrange(state.seats[idx].hand)
  const last = state.pool.length === 0
  const seat = state.seats[idx]
  const times = mahjongTimes(seat.hand, seat.melds, undefined, true, last, kongDraw)
  state.phase = 'discard'
  if (seat.human) {
    state.prompt = times >= 0
      ? `可以自摸，${times} 倍`
      : mahjongShape(seat.hand, seat.melds)
        ? '牌型齐了，但万筒条三门都有——缺一门才能胡'
        : '轮到你，打出一张牌'
    discardActions(state, idx, times)
  } else {
    state.prompt = `${seat.name}摸牌中`
    state.actions = []
  }
}

function claimMeld(state: GameState, idx: number, kind: '碰' | '杠' | '吃', tiles: CardView[]): void {
  const seat = state.seats[idx]
  const d = data(state)
  const pending = d.pending
  const thrown = pending?.card
  seat.hand = seat.hand.filter(c => !tiles.some(t => t.id === c.id))
  const all = thrown ? [...tiles, thrown] : tiles
  seat.melds.push({label: `${kind} ${all.map(label).join(' ')}`, cards: all})
  if (pending && thrown) {
    state.discard = state.discard.filter(c => c.id !== thrown.id)
    d.rivers[pending.from] = d.rivers[pending.from].filter(c => c.id !== thrown.id)
    if (kind === '碰') d.pengs.push({seat: idx, tile: key(thrown), from: pending.from})
    if (kind === '杠') d.kongs.push({seat: idx, kind: 'ming', payer: pending.from})
  }
  state.turn = idx
  d.drawn = ''
  d.pending = null
  d.claimSeat = -1
  d.passMask = []
  state.phase = 'discard'
  state.selection = []
  log(state, `${seat.name}${kind} ${thrown ? label(thrown) : ''}`)
  if (kind === '杠') { turnStart(state, idx, true); return }
  if (seat.human) {
    state.prompt = `${kind}完请出牌`
    discardActions(state, idx)
  } else {
    aiDiscard(state, idx)
  }
}

function scoreTile(c: CardView, hand: CardView[]): number {
  let s = c.suit === 'z' ? 1 : 0
  for (const o of hand) {
    if (o.id === c.id) continue
    if (key(o) === key(c)) s += 3
    else if (o.suit === c.suit && Math.abs(o.rank - c.rank) <= 2) s += 2
  }
  return s
}

/** 建议打哪张：能听就选听得最多的，否则先打最少的那门（缺一门），再打最孤的牌。 */
export function mahjongAdvice(hand: CardView[], melds: MeldView[]): number {
  let best = -1, most = 0
  hand.forEach((_, i) => {
    const waits = mahjongWaits(hand, melds, i).length
    if (waits > most) { most = waits; best = i }
  })
  if (best >= 0) return best
  const count = (suit: string): number => [...hand, ...melds.flatMap(m => m.cards)].filter(c => c.suit === suit).length
  const locked = new Set(melds.flatMap(m => m.cards.map(c => c.suit)))
  const drop = SUITS.every(count) ? SUITS.filter(s => !locked.has(s)).sort((a, b) => count(a) - count(b))[0] : undefined
  const scores = hand.map(c => scoreTile(c, hand) - (c.suit === drop ? 100 : 0))
  return scores.indexOf(Math.min(...scores))
}

function aiDiscard(state: GameState, idx: number): void {
  const seat = state.seats[idx]
  if (!seat.hand.length) {
    state.phase = 'over'
    state.result = {title: '荒庄', detail: `${seat.name}无牌可出，本局不计盈亏`, delta: 0, win: false, deltas: state.seats.map(() => 0)}
    state.actions = []
    return
  }
  let worst = 0
  let score = Infinity
  seat.hand.forEach((c, i) => {
    const s = scoreTile(c, seat.hand)
    if (s < score) { score = s; worst = i }
  })
  const thrown = removeAt(seat.hand, worst)!
  data(state).kongDraw = false
  afterDiscard(state, idx, thrown)
}

/** 胡 > 碰杠 > 吃，同级下家优先；真人给选择按钮，电脑直接按规则来。 */
function resolveClaims(state: GameState): void {
  const d = data(state)
  const pending = d.pending
  if (!pending) { turnStart(state, (state.turn + 1) % 4); return }
  const {card: thrown, from} = pending
  const last = state.pool.length === 0
  const options = [1, 2, 3].map(step => (from + step) % 4).filter(idx => !d.passMask.includes(idx)).map(idx => {
    const seat = state.seats[idx]
    return {
      idx, seat,
      fans: mahjongFans(seat.hand, seat.melds, thrown, false, last),
      gang: canGang(seat.hand, thrown) && !last,
      peng: canPeng(seat.hand, thrown),
      eats: idx === (from + 1) % 4 ? eatGroups(seat.hand, thrown) : [],
    }
  })
  if (!d.passMask.length) {
    for (const o of options) {
      if (o.seat.human && !o.fans && mahjongShape(o.seat.hand, o.seat.melds, thrown)) {
        log(state, `${o.seat.name}差缺一门：${label(thrown)} 本可以胡`)
      }
    }
  }
  const pick = options.find(o => o.fans) ?? options.find(o => o.gang || o.peng) ?? options.find(o => o.eats.length)
  if (!pick) {
    d.pending = null
    d.passMask = []
    d.claimSeat = -1
    turnStart(state, (from + 1) % 4)
    return
  }
  const {idx, seat, fans, gang, peng, eats} = pick
  if (seat.human) {
    d.claimSeat = idx
    state.phase = 'claim'
    state.prompt = `${state.seats[from].name}打出 ${label(thrown)}`
    const times = fans ? Math.min(MJ_CAP, fans.reduce((prod, item) => prod * item.times, 1)) : -1
    setActions(state,
      ...(fans ? [{id: 'huClaim', label: `胡（×${times}）`, tone: 'seal' as const}] : []),
      ...(gang ? [{id: 'gang', label: '杠', tone: 'primary' as const}] : []),
      ...(peng ? [{id: 'peng', label: '碰', tone: 'primary' as const}] : []),
      ...eats.map((g, i) => ({id: i ? `eat:${i}` : 'eat', label: `吃 ${[...g, thrown].sort((a, b) => a.rank - b.rank).map(label).join('')}`, tone: 'ghost' as const})),
      {id: 'pass', label: '过', tone: 'ghost'},
    )
    return
  }
  if (fans) { settle(state, idx, false, fans, from); return }
  if (gang) { claimMeld(state, idx, '杠', seat.hand.filter(c => key(c) === key(thrown)).slice(0, 3)); return }
  if (peng) { claimMeld(state, idx, '碰', seat.hand.filter(c => key(c) === key(thrown)).slice(0, 2)); return }
  claimMeld(state, idx, '吃', eats[0])
}

function afterDiscard(state: GameState, from: number, thrown: CardView): void {
  const d = data(state)
  d.pending = {card: thrown, from}
  d.passMask = []
  d.claimSeat = -1
  d.drawn = ''
  state.discard.push(thrown)
  d.rivers[from].push(thrown)
  resolveClaims(state)
}

export const mahjong: CardGame = {
  id: 'mahjong',
  name: '桂柳麻将',
  subtitle: '柳州玩法 · 缺一门',
  rules: [
    '136 张：万筒条各 1～9、东南西北中发白，四人各 13 张，庄家 14 张。',
    '胡牌需缺一门（万条筒不能三门齐全），4 句 + 1 对将，或七小对。',
    '翻倍：平胡 1 倍；碰碰胡、混一色、全求人 ×2，清一色、七对 ×4，豪华七对、字一色 ×8，双豪华七对 ×16；门清、杠上开花、海底各 ×2，连乘 16 倍封顶。',
    '胡后翻 2 张「一五九东中」钓鱼再乘（1+鱼）；点炮放铳者一家付一份，自摸三家各付一份；直杠、补杠、暗杠另收每杠 1 底注（荒庄作废），一炮一响。',
  ],
  newGame(stake, rng, roundId, setup): GameState {
    const deck = shuffle(buildDeck(), rng)
    const names = setup?.seatNames ?? ['你（庄）', '阿秀', '老表', '阿婆']
    const state: GameState = {
      game: 'mahjong', roundId, phase: 'discard', prompt: '庄家先出牌',
      seats: seats(names, setup?.humans), turn: 0, deckCount: deck.length - 54,
      pool: deck, discard: [], bottom: [], selection: [], actions: [], log: [], result: null,
      rule: {门槛: '缺一门', 倍数: 0, 底注: stake},
      data: {stake, dealer: 0, pending: null, claimSeat: -1, passMask: [], mult: 0, winner: -1, selfDraw: false, kongDraw: false, drawn: '', rivers: [[], [], [], []], kongs: [], pengs: [], fish: [], fishCount: 0} satisfies MjData,
    }
    for (let i = 0; i < state.seats.length; i++) state.seats[i].hand = arrange(draw(state.pool, 13))
    draw(state.pool, 1).forEach(c => state.seats[0].hand.push(c))
    state.seats[0].hand = arrange(state.seats[0].hand)
    state.deckCount = state.pool.length
    const times = mahjongTimes(state.seats[0].hand, [], undefined, true)
    state.rule.倍数 = times
    log(state, `开牌 13 张，庄家补 1 张；记得到手就打缺一门`)
    if (state.seats[0].human) {
      if (times >= 0) state.prompt = `可以自摸，${times} 倍`
      else if (mahjongShape(state.seats[0].hand, [])) state.prompt = '牌型齐了，但万筒条三门都有——缺一门才能胡'
      discardActions(state, 0, times)
    }
    return state
  },
  action(state, action, actor = 0) {
    if (state.phase === 'over') return
    const d = data(state)
    if (state.phase === 'claim') {
      if (d.claimSeat !== actor) return
      if (action === 'pass') {
        d.passMask.push(actor)
        d.claimSeat = -1
        clearSelection(state)
        resolveClaims(state)
        return
      }
      const thrown = d.pending?.card
      if (!thrown) return
      const me = state.seats[actor]
      if (action === 'huClaim') {
        const fans = mahjongFans(me.hand, me.melds, thrown, false, state.pool.length === 0)
        if (fans) settle(state, actor, false, fans, d.pending!.from)
        return
      }
      if (action === 'peng' && canPeng(me.hand, thrown)) { claimMeld(state, actor, '碰', me.hand.filter(c => key(c) === key(thrown)).slice(0, 2)); return }
      if (action === 'gang' && canGang(me.hand, thrown)) { claimMeld(state, actor, '杠', me.hand.filter(c => key(c) === key(thrown)).slice(0, 3)); return }
      if (action === 'eat' || action.startsWith('eat:')) {
        const eaten = d.pending!.from === (actor + 3) % 4 ? eatGroups(me.hand, thrown)[Number(action.slice(4)) || 0] : undefined
        if (eaten) claimMeld(state, actor, '吃', eaten)
      }
      return
    }
    if (state.phase !== 'discard' || state.turn !== actor) return
    if (action === 'select') return
    if (action === 'hu') {
      const fans = mahjongFans(me(actor, state).hand, me(actor, state).melds, undefined, true, state.pool.length === 0, d.kongDraw)
      if (fans) settle(state, actor, true, fans)
      return
    }
    if (action.startsWith('selfgang:')) {
      const seat = me(actor, state)
      const gang = state.pool.length ? selfGangs(seat).find(g => key(g.tile) === action.slice(9)) : undefined
      if (!gang) return
      const tiles = seat.hand.filter(c => key(c) === key(gang.tile))
      seat.hand = seat.hand.filter(c => key(c) !== key(gang.tile))
      if (gang.meld >= 0) {
        const cards = [...seat.melds[gang.meld].cards, ...tiles]
        seat.melds[gang.meld] = {label: `杠 ${cards.map(label).join(' ')}`, cards}
        const peng = d.pengs.find(p => p.seat === actor && p.tile === key(gang.tile))
        if (peng) d.kongs.push({seat: actor, kind: 'bu', payer: peng.from})
      } else {
        seat.melds.push({label: `暗杠 ${tiles.map(label).join(' ')}`, cards: tiles})
        d.kongs.push({seat: actor, kind: 'an', payer: -1})
      }
      log(state, `${seat.name}杠 ${label(gang.tile)}`)
      clearSelection(state)
      turnStart(state, actor, true)
      return
    }
    if (action === 'discard' && state.selection.length === 1) {
      const thrown = removeAt(me(actor, state).hand, state.selection[0])
      if (!thrown) return
      clearSelection(state)
      d.kongDraw = false
      afterDiscard(state, actor, thrown)
    }
  },
  aiStep(state, actor = state.turn) {
    const d = data(state)
    if (state.phase === 'over') return
    if (state.phase === 'claim') {
      // 联机时只有 AI 座位会走到这里；单机脚本也可能用 aiStep 代打真人，统一按「过」处理。
      const idx = d.claimSeat
      if (idx >= 0) {
        d.passMask.push(idx)
        d.claimSeat = -1
        resolveClaims(state)
      }
      return
    }
    if (actor !== state.turn || state.seats[actor]?.human) return
    if (state.phase !== 'discard') return
    const seat = state.seats[actor]
    const fans = mahjongFans(seat.hand, seat.melds, undefined, true, state.pool.length === 0, d.kongDraw)
    if (fans) { settle(state, actor, true, fans); return }
    aiDiscard(state, actor)
  },
}

const me = (actor: number, state: GameState) => state.seats[actor]
