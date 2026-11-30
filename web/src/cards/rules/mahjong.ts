/**
 * 桂柳麻将（柳州玩法）简化规则：136 张无花牌，四人 13/14 张起手，吃碰杠胡、缺一门。
 * 番型：平胡 1、碰碰胡 +2、七对 +4、清一色 +4、混一色 +2、门清 +1、自摸 +1、海底 +1。
 * 收敛：一炮一响、不做抢杠与互包；杠后补牌走普通摸牌，计杠上开花 +1。actor 显式化后真人可坐任意座位。
 */
import {card, draw, removeAt, shuffle, sortHand} from '../deck'
import {clearSelection, log, seats, setActions, type CardGame, type CardView, type GameState, type MeldView} from '../types'

const SUITS = ['m', 'p', 's'] as const
const HONORS = ['东', '南', '西', '北', '中', '发', '白']
const HONOR_COLOR = ['black', 'black', 'black', 'black', 'red', 'jade', 'blue'] as const

interface MjData {
  stake: number
  dealer: number
  pending: {card: CardView; from: number} | null
  claimSeat: number
  passMask: number[]
  fan: number
  winner: number
  selfDraw: boolean
  kongDraw: boolean
}

const data = (s: GameState): MjData => s.data as unknown as MjData
const key = (c: CardView) => `${c.suit}${c.rank}`
const label = (c: CardView) => c.label

function buildDeck(): CardView[] {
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

function groups(cards: CardView[]): CardView[][] {
  const out: CardView[][] = []
  const byKey = new Map<string, CardView[]>()
  for (const c of cards) {
    const k = key(c)
    byKey.set(k, [...(byKey.get(k) ?? []), c])
  }
  for (const list of byKey.values()) {
    if (list.length >= 3) {
      for (let i = 0; i < list.length - 2; i++) {
        for (let j = i + 1; j < list.length - 1; j++) {
          for (let k = j + 1; k < list.length; k++) out.push([list[i], list[j], list[k]])
        }
      }
    }
  }
  for (const suit of SUITS) {
    const ranks = [...new Set(cards.filter(c => c.suit === suit).map(c => c.rank))].sort((a, b) => a - b)
    for (let i = 0; i + 2 < ranks.length; i++) {
      if (ranks[i + 1] === ranks[i] + 1 && ranks[i + 2] === ranks[i] + 2) {
        const g = ranks.slice(i, i + 3).map(r => cards.find(c => c.suit === suit && c.rank === r)!)
        out.push(g)
      }
    }
  }
  return out
}

const isPung = (g: CardView[]) => g.length === 3 && g.every(c => key(c) === key(g[0]))
const isRun = (g: CardView[]) => {
  if (g.length !== 3 || !g.every(c => c.suit === g[0].suit) || g.some(c => c.suit === 'z')) return false
  const r = g.map(c => c.rank).sort((a, b) => a - b)
  return r[1] === r[0] + 1 && r[2] === r[1] + 1
}

function sevenPairs(hand: CardView[]): boolean {
  if (hand.length !== 14) return false
  const counts = new Map<string, number>()
  for (const c of hand) counts.set(key(c), (counts.get(key(c)) ?? 0) + 1)
  return counts.size === 7 && [...counts.values()].every(n => n === 2)
}

/** 返回最大番数；-1 表示这手牌不能胡。 */
export function mahjongFan(hand: CardView[], melds: MeldView[], extra?: CardView, selfDraw = false, lastTile = false, kongDraw = false): number {
  const all = [...hand, ...melds.flatMap(m => m.cards)]
  if (extra) all.push(extra)
  if (all.length !== 14) return -1
  const suits = new Set(all.filter(c => c.suit !== 'z').map(c => c.suit))
  if (suits.size >= 3) return -1 // 缺一门：万条筒不能三门齐全

  const concealed = [...hand]
  if (extra) concealed.push(extra)
  const suitSet = new Set(all.filter(c => c.suit !== 'z').map(c => c.suit))
  const honors = all.some(c => c.suit === 'z')
  const sect = suitSet.size === 0 && honors ? 'z' : suitSet.size === 1 ? [...suitSet][0] : ''
  let suitFan = 0
  if (sect === 'z') suitFan = 4
  else if (sect && honors) suitFan = 2
  else if (sect) suitFan = 4

  const baseExtra = (selfDraw ? 1 : 0) + (lastTile ? 1 : 0) + (kongDraw ? 1 : 0) + (melds.length === 0 ? 1 : 0)

  if (melds.length === 0 && sevenPairs(concealed)) return 1 + 4 + suitFan + baseExtra

  const need = 4 - melds.length
  const pool = groups(concealed)
  let found = false
  let allPungs = melds.every(m => m.cards.length === 3)
  const visited = new Map<string, boolean>()
  const walk = (remaining: CardView[], needGroups: number): boolean => {
    if (!needGroups) return remaining.length === 0
    const k = remaining.map(key).sort().join('|') + '#' + needGroups
    if (visited.has(k)) return false
    visited.set(k, true)
    const first = remaining[0]
    for (const g of pool) {
      if (!g.some(c => key(c) === key(first))) continue
      const left = [...remaining]
      let ok = true
      for (const c of g) {
        const idx = left.findIndex(x => x.id === c.id)
        if (idx < 0) { ok = false; break }
        left.splice(idx, 1)
      }
      if (ok && walk(left, needGroups - 1)) {
        if (!isPung(g)) allPungs = false
        return true
      }
    }
    return false
  }

  const counts = new Map<string, number>()
  for (const c of concealed) counts.set(key(c), (counts.get(key(c)) ?? 0) + 1)
  for (const [k, n] of counts) {
    if (n < 2) continue
    visited.clear()
    const pair = concealed.filter(c => key(c) === k).slice(0, 2)
    const rest = [...concealed]
    for (const c of pair) {
      const idx = rest.findIndex(x => x.id === c.id)
      if (idx >= 0) rest.splice(idx, 1)
    }
    allPungs = melds.every(m => m.cards.length === 3)
    if (walk(rest, need)) { found = true; break }
  }
  if (!found) return -1
  return 1 + (allPungs ? 2 : 0) + suitFan + baseExtra
}

function canPeng(hand: CardView[], c: CardView): boolean {
  return hand.filter(x => key(x) === key(c)).length >= 2
}
function canGang(hand: CardView[], c: CardView): boolean {
  return hand.filter(x => key(x) === key(c)).length >= 3
}
function eatGroup(hand: CardView[], c: CardView): CardView[] | null {
  if (c.suit === 'z') return null
  for (const a of hand) {
    for (const b of hand) {
      if (a.id === b.id || a.suit !== c.suit || b.suit !== c.suit) continue
      const ranks = [a.rank, b.rank, c.rank].sort((x, y) => x - y)
      if (ranks[1] === ranks[0] + 1 && ranks[2] === ranks[1] + 1) return [a, b]
    }
  }
  return null
}

function settle(state: GameState, winner: number, selfDraw: boolean, fan: number): void {
  const d = data(state)
  const stake = d.stake
  const total = Math.max(1, fan) * stake
  const deltas = state.seats.map((_, i) => i === winner ? total * 2 : -total)
  state.seats[winner].score += total * 2
  for (let i = 0; i < state.seats.length; i++) if (i !== winner) state.seats[i].score -= total
  d.winner = winner
  d.selfDraw = selfDraw
  d.fan = fan
  state.phase = 'over'
  state.turn = winner
  state.actions = []
  state.selection = []
  state.result = {
    title: winner === 0 ? '胡牌！' : `${state.seats[winner].name}胡牌`,
    detail: `${fan} 番 · ${selfDraw ? '自摸' : '点炮'} · 底注 ¥${stake}`,
    delta: deltas[0],
    win: winner === 0,
    deltas,
  }
  log(state, `${state.seats[winner].name}${selfDraw ? '自摸' : '点炮'}，${fan} 番`)
}

function turnStart(state: GameState, idx: number, kongDraw = false): void {
  const d = data(state)
  state.turn = idx
  d.pending = null
  d.claimSeat = -1
  d.passMask = []
  d.kongDraw = kongDraw
  if (!state.pool.length) {
    state.phase = 'over'
    state.result = {title: '荒庄', detail: '牌墙摸完无人胡牌，本局不计盈亏', delta: 0, win: false, deltas: state.seats.map(() => 0)}
    state.actions = []
    return
  }
  const drawn = draw(state.pool, 1)[0]
  if (drawn) state.seats[idx].hand.push(drawn)
  sortHand(state.seats[idx].hand)
  const last = state.pool.length === 0
  const fan = mahjongFan(state.seats[idx].hand, state.seats[idx].melds, undefined, true, last, kongDraw)
  state.phase = 'discard'
  if (state.seats[idx].human) {
    state.prompt = fan >= 0 ? `摸到胡牌！${fan} 番` : '摸牌后请点一张打出'
    setActions(state,
      {id: 'discard', label: '打出选中牌', tone: 'primary'},
      ...(fan >= 0 ? [{id: 'hu', label: `自摸（${fan} 番）`, tone: 'seal' as const}] : []),
    )
  } else {
    state.prompt = `${state.seats[idx].name}摸牌中`
    state.actions = []
  }
}

function claimMeld(state: GameState, idx: number, kind: '碰' | '杠' | '吃', tiles: CardView[]): void {
  const seat = state.seats[idx]
  const thrown = data(state).pending?.card
  seat.hand = seat.hand.filter(c => !tiles.some(t => t.id === c.id))
  const all = thrown ? [...tiles, thrown] : tiles
  seat.melds.push({label: `${kind} ${all.map(label).join(' ')}`, cards: all})
  state.discard = state.discard.filter((c, i) => i !== state.discard.length - 1 || c.id !== thrown?.id)
  state.turn = idx
  const d = data(state)
  d.pending = null
  d.claimSeat = -1
  d.passMask = []
  state.phase = 'discard'
  state.selection = []
  log(state, `${seat.name}${kind} ${thrown ? label(thrown) : ''}`)
  if (kind === '杠') { turnStart(state, idx, true); return }
  if (seat.human) {
    state.prompt = `${kind}完请出牌`
    setActions(state, {id: 'discard', label: '打出选中牌', tone: 'primary'})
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

/** 下家优先；真人给选择按钮，电脑直接按规则吃碰杠胡。 */
function resolveClaims(state: GameState): void {
  const d = data(state)
  const pending = d.pending
  if (!pending) { turnStart(state, (state.turn + 1) % 4); return }
  const {card: thrown, from} = pending
  const last = state.pool.length === 0
  for (let step = 1; step <= 3; step++) {
    const idx = (from + step) % 4
    if (d.passMask.includes(idx)) continue
    const seat = state.seats[idx]
    const fan = mahjongFan(seat.hand, seat.melds, thrown, false, last)
    const gang = canGang(seat.hand, thrown)
    const peng = canPeng(seat.hand, thrown)
    const eat = step === 1 ? eatGroup(seat.hand, thrown) : null
    if (fan < 0 && !gang && !peng && !eat) continue
    if (seat.human) {
      d.claimSeat = idx
      state.phase = 'claim'
      state.prompt = `${seat.name}看到 ${label(thrown)}，可${fan >= 0 ? '胡' : ''}${gang ? '杠' : ''}${peng ? '碰' : ''}${eat ? '吃' : ''}`
      setActions(state,
        ...(fan >= 0 ? [{id: 'huClaim', label: `胡（${fan} 番）`, tone: 'seal' as const}] : []),
        ...(gang ? [{id: 'gang', label: '杠', tone: 'primary' as const}] : []),
        ...(peng ? [{id: 'peng', label: '碰', tone: 'primary' as const}] : []),
        ...(eat ? [{id: 'eat', label: '吃', tone: 'ghost' as const}] : []),
        {id: 'pass', label: '过', tone: 'ghost'},
      )
      return
    }
    if (fan >= 0) { settle(state, idx, false, fan); return }
    if (gang) { claimMeld(state, idx, '杠', seat.hand.filter(c => key(c) === key(thrown)).slice(0, 3)); return }
    if (peng) { claimMeld(state, idx, '碰', seat.hand.filter(c => key(c) === key(thrown)).slice(0, 2)); return }
    if (eat) { claimMeld(state, idx, '吃', eat); return }
  }
  d.pending = null
  d.passMask = []
  d.claimSeat = -1
  turnStart(state, (from + 1) % 4)
}

function afterDiscard(state: GameState, from: number, thrown: CardView): void {
  const d = data(state)
  d.pending = {card: thrown, from}
  d.passMask = []
  d.claimSeat = -1
  state.discard.push(thrown)
  resolveClaims(state)
}

export const mahjong: CardGame = {
  id: 'mahjong',
  name: '桂柳麻将',
  subtitle: '柳州玩法 · 缺一门',
  rules: [
    '136 张：万筒条各 1～9、东南西北中发白，四人各 13 张，庄家 14 张。',
    '胡牌需缺一门（万条筒不能三门齐全），4 句 + 1 对将，或七小对。',
    '番数：平胡 1、碰碰胡 +2、七对 +4、清一色 +4、混一色 +2、门清 +1、自摸 +1、海底 +1。',
    '点炮由放铳家付分，自摸三家付；一炮一响。',
  ],
  newGame(stake, rng, roundId, setup): GameState {
    const deck = shuffle(buildDeck(), rng)
    const names = setup?.seatNames ?? ['你（庄）', '阿秀', '老表', '阿婆']
    const state: GameState = {
      game: 'mahjong', roundId, phase: 'discard', prompt: '庄家先出牌',
      seats: seats(names, setup?.humans), turn: 0, deckCount: deck.length - 54,
      pool: deck, discard: [], bottom: [], selection: [], actions: [], log: [], result: null,
      rule: {门槛: '缺一门', 番数: 0, 底注: stake},
      data: {stake, dealer: 0, pending: null, claimSeat: -1, passMask: [], fan: 0, winner: -1, selfDraw: false, kongDraw: false} satisfies MjData,
    }
    for (let i = 0; i < state.seats.length; i++) state.seats[i].hand = sortHand(draw(state.pool, 13))
    draw(state.pool, 1).forEach(c => state.seats[0].hand.push(c))
    sortHand(state.seats[0].hand)
    state.deckCount = state.pool.length
    state.rule.番数 = mahjongFan(state.seats[0].hand, [])
    log(state, `开牌 13 张，庄家补 1 张；记得到手就打缺一门`)
    if (state.seats[0].human) setActions(state, {id: 'discard', label: '打出选中牌', tone: 'primary'})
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
        const fan = mahjongFan(me.hand, me.melds, thrown, false, state.pool.length === 0)
        if (fan >= 0) settle(state, actor, false, fan)
        return
      }
      if (action === 'peng' && canPeng(me.hand, thrown)) { claimMeld(state, actor, '碰', me.hand.filter(c => key(c) === key(thrown)).slice(0, 2)); return }
      if (action === 'gang' && canGang(me.hand, thrown)) { claimMeld(state, actor, '杠', me.hand.filter(c => key(c) === key(thrown)).slice(0, 3)); return }
      if (action === 'eat') {
        const eaten = eatGroup(me.hand, thrown)
        if (eaten) claimMeld(state, actor, '吃', eaten)
      }
      return
    }
    if (state.phase !== 'discard' || state.turn !== actor) return
    if (action === 'select') return
    if (action === 'hu') {
      const fan = mahjongFan(me(actor, state).hand, me(actor, state).melds, undefined, true, state.pool.length === 0, d.kongDraw)
      if (fan >= 0) settle(state, actor, true, fan)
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
    const fan = mahjongFan(seat.hand, seat.melds, undefined, true, state.pool.length === 0, d.kongDraw)
    if (fan >= 0) { settle(state, actor, true, fan); return }
    aiDiscard(state, actor)
  },
}

const me = (actor: number, state: GameState) => state.seats[actor]
