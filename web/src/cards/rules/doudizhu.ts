/**
 * 欢乐斗地主（单机三人版）：一副 54 张、叫地主、三张底牌。
 * 牌型：单张 / 对子 / 三张 / 三带一 / 三带二 / 顺子 / 连对 / 飞机 / 飞机带翅膀 / 四带二 / 炸弹 / 王炸。
 * 收敛：只支持一人叫地主（抢地主简化），炸弹翻倍，不做明牌与加倍。
 */
import {draw, removeAt, shuffle, sortHand} from '../deck'
import {clearSelection, log, seats, setActions, type CardGame, type CardView, type GameState} from '../types'

type ComboType = 'single' | 'pair' | 'triple' | 'triple1' | 'triple2' | 'straight' | 'pairStraight' |
  'plane' | 'plane1' | 'plane2' | 'four2' | 'bomb' | 'rocket'

interface Combo {
  type: ComboType
  main: number
  length: number
  cards: CardView[]
}

interface DdData {
  stake: number
  bids: number[]
  bidTurn: number
  landlord: number
  bottom: CardView[]
  lastPlay: {seat: number; combo: Combo} | null
  passes: number
  bombs: number
  winner: number
}

const data = (s: GameState): DdData => s.data as unknown as DdData
const SUITS = ['S', 'H', 'C', 'D'] as const
const RANK_LABEL = ['3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K', 'A', '2']
const rankLabel = (r: number) => r === 17 ? '大王' : r === 16 ? '小王' : RANK_LABEL[r - 3] ?? String(r)

export function buildDeck(): CardView[] {
  const out: CardView[] = []
  for (const suit of SUITS) {
    for (let n = 0; n < 13; n++) {
      out.push({
        id: `dd-${suit}-${n + 3}`, label: rankLabel(n + 3), rank: n + 3, suit,
        color: suit === 'H' || suit === 'D' ? 'red' : 'black',
        sub: ({S: '♠', H: '♥', C: '♣', D: '♦'} as Record<string, string>)[suit],
      })
    }
  }
  out.push({id: 'dd-joker-small', label: '小王', rank: 16, suit: 'J', color: 'black', sub: 'joker'})
  out.push({id: 'dd-joker-big', label: '大王', rank: 17, suit: 'J', color: 'red', sub: 'joker'})
  return out
}

function counts(cards: CardView[]): Map<number, CardView[]> {
  const out = new Map<number, CardView[]>()
  for (const c of cards) out.set(c.rank, [...(out.get(c.rank) ?? []), c])
  return out
}

const sortedRanks = (cards: CardView[], minCount = 1) =>
  [...counts(cards).entries()].filter(([, v]) => v.length >= minCount).map(([r]) => r).sort((a, b) => a - b)

function consecutive(ranks: number[]): boolean {
  if (ranks.length < 2) return false
  for (let i = 1; i < ranks.length; i++) if (ranks[i] !== ranks[i - 1] + 1 || ranks[i] > 14) return false
  return true
}

/** 识别一组牌的牌型；牌面非法返回 null。 */
export function identify(cards: CardView[]): Combo | null {
  if (!cards.length) return null
  const n = cards.length
  const cnt = counts(cards)
  const ranks = [...cnt.entries()].sort((a, b) => a[0] - b[0])
  const groups = ranks.map(([r, list]) => ({r, size: list.length}))
  const combo = (type: ComboType, main: number, length: number): Combo => ({type, main, length, cards: [...cards]})

  if (n === 2 && cnt.has(16) && cnt.has(17)) return combo('rocket', 17, 1)
  if (n === 4 && groups.length === 1 && groups[0].size === 4) return combo('bomb', groups[0].r, 1)
  if (n === 1) return combo('single', groups[0].r, 1)
  if (n === 2 && groups.length === 1) return combo('pair', groups[0].r, 1)
  if (n === 3 && groups.length === 1) return combo('triple', groups[0].r, 1)
  if (n === 4 && groups.some(g => g.size === 3)) return combo('triple1', groups.find(g => g.size === 3)!.r, 1)
  if (n === 5 && groups.some(g => g.size === 3) && groups.some(g => g.size === 2)) {
    return combo('triple2', groups.find(g => g.size === 3)!.r, 1)
  }

  const singleRanks = sortedRanks(cards)
  if (n >= 5 && groups.length === n && consecutive(singleRanks)) return combo('straight', singleRanks[singleRanks.length - 1], n)
  const pairRanks = sortedRanks(cards, 2)
  if (n >= 6 && n % 2 === 0 && groups.length === pairRanks.length && pairRanks.length >= 3 && consecutive(pairRanks)) {
    return combo('pairStraight', pairRanks[pairRanks.length - 1], pairRanks.length)
  }

  const tripleRanks = sortedRanks(cards, 3)
  if (tripleRanks.length >= 2 && consecutive(tripleRanks)) {
    const len = tripleRanks.length
    const wings = n - len * 3
    if (wings === 0) return combo('plane', tripleRanks[len - 1], len)
    if (wings === len && groups.filter(g => g.size === 1).length === len) return combo('plane1', tripleRanks[len - 1], len)
    if (wings === len * 2 && groups.filter(g => g.size === 2).length === len) return combo('plane2', tripleRanks[len - 1], len)
  }

  const bombRank = groups.find(g => g.size === 4)?.r
  if (bombRank !== undefined) {
    const rest = n - 4
    if (rest === 2 && groups.filter(g => g.size === 1).length === 2) return combo('four2', bombRank, 1)
    if (rest === 4 && groups.filter(g => g.size === 2).length === 2) return combo('four2', bombRank, 2)
  }
  return null
}

export function beats(a: Combo, b: Combo | null): boolean {
  if (!b) return true
  if (a.type === 'rocket') return true
  if (b.type === 'rocket') return false
  if (a.type === 'bomb' && b.type !== 'bomb') return true
  if (b.type === 'bomb' && a.type !== 'bomb') return false
  return a.type === b.type && a.length === b.length && a.main > b.main
}

const rankWeight = (c: CardView) => c.rank

function candidates(hand: CardView[]): Combo[] {
  const cnt = counts(hand)
  const pick = (r: number, n: number) => (cnt.get(r) ?? []).slice(0, n)
  const out: Combo[] = []
  const add = (cards: CardView[]) => {
    if (!cards.length) return
    const c = identify(cards)
    if (c) out.push(c)
  }
  for (const [r, list] of cnt) {
    add(pick(r, 1))
    if (list.length >= 2) add(pick(r, 2))
    if (list.length >= 3) {
      add(pick(r, 3))
      const single = [...cnt.entries()].find(([k, v]) => k !== r && v.length >= 1)?.[0]
      if (single !== undefined) add([...pick(r, 3), ...pick(single, 1)])
      const pair = [...cnt.entries()].find(([k, v]) => k !== r && v.length >= 2)?.[0]
      if (pair !== undefined) add([...pick(r, 3), ...pick(pair, 2)])
    }
    if (list.length === 4) {
      add(pick(r, 4))
      const singles = [...cnt.entries()].filter(([k]) => k !== r).flatMap(([, v]) => v.slice(0, 1)).slice(0, 2)
      if (singles.length === 2) add([...pick(r, 4), ...singles])
      const pairs = [...cnt.entries()].filter(([k, v]) => k !== r && v.length >= 2).flatMap(([, v]) => v.slice(0, 2)).slice(0, 4)
      if (pairs.length === 4) add([...pick(r, 4), ...pairs])
    }
  }
  if (cnt.has(16) && cnt.has(17)) add([...pick(16, 1), ...pick(17, 1)])

  const singles = sortedRanks(hand)
  for (let i = 0; i < singles.length; i++) {
    for (let j = i + 5; j <= singles.length; j++) {
      const run = singles.slice(i, j)
      if (!consecutive(run)) continue
      add(run.flatMap(r => pick(r, 1)))
    }
  }
  const pairs = sortedRanks(hand, 2)
  for (let i = 0; i < pairs.length; i++) {
    for (let j = i + 3; j <= pairs.length; j++) {
      const run = pairs.slice(i, j)
      if (!consecutive(run)) continue
      add(run.flatMap(r => pick(r, 2)))
    }
  }
  const triples = sortedRanks(hand, 3)
  for (let i = 0; i < triples.length; i++) {
    for (let j = i + 2; j <= triples.length; j++) {
      const run = triples.slice(i, j)
      if (!consecutive(run)) continue
      const body = run.flatMap(r => pick(r, 3))
      add(body)
      const wings = [...cnt.entries()].filter(([k]) => !run.includes(k)).sort((a, b) => a[0] - b[0]).flatMap(([, v]) => v.slice(0, 1)).slice(0, run.length)
      if (wings.length === run.length) add([...body, ...wings])
      const pairWings = [...cnt.entries()].filter(([k, v]) => !run.includes(k) && v.length >= 2).sort((a, b) => a[0] - b[0]).flatMap(([, v]) => v.slice(0, 2)).slice(0, run.length * 2)
      if (pairWings.length === run.length * 2) add([...body, ...pairWings])
    }
  }
  return out
}

function strength(hand: CardView[]): number {
  let s = 0
  for (const c of hand) {
    if (c.rank === 17) s += 7
    else if (c.rank === 16) s += 5
    else if (c.rank === 15) s += 3
    else if (c.rank === 14) s += 2
    else if (c.rank === 2 || c.rank === 3) s += 1
  }
  const cnt = counts(hand)
  if ([...cnt.values()].some(v => v.length === 4)) s += 5
  return s
}

function settle(state: GameState, winner: number): void {
  const d = data(state)
  const mult = Math.min(8, 2 ** d.bombs)
  const landlordWin = winner === d.landlord
  const deltas = state.seats.map((_, i) => {
    const landlord = i === d.landlord
    return (landlordWin === landlord ? 1 : -1) * (landlord ? 2 : 1) * d.stake * mult
  })
  state.phase = 'over'
  state.turn = winner
  state.actions = []
  state.selection = []
  state.result = {
    title: winner === 0 ? '你先出完了！' : `${state.seats[winner].name}先出完`,
    detail: `${state.seats[d.landlord].name}是地主 · ${landlordWin ? '地主胜' : '农民胜'} · ${mult} 倍`,
    delta: deltas[0],
    win: winner === 0,
    deltas,
  }
  log(state, `${state.seats[winner].name}出完牌，${landlordWin ? '地主' : '农民'}胜（${mult} 倍）`)
}

function promptPlay(state: GameState, seatIdx: number): void {
  const d = data(state)
  state.turn = seatIdx
  state.phase = 'play'
  state.selection = []
  const canPass = !!d.lastPlay && d.lastPlay.seat !== seatIdx
  if (state.seats[seatIdx].human) {
    state.prompt = canPass
      ? `${state.seats[d.lastPlay!.seat].name}出了${d.lastPlay!.combo.cards.map(c => c.label).join(' ')}，请跟牌`
      : '轮到你出牌，点选手牌后出牌'
    setActions(state,
      {id: 'play', label: '出牌', tone: 'primary'},
      ...(canPass ? [{id: 'pass', label: '不要', tone: 'ghost' as const}] : []),
    )
  } else {
    state.prompt = `${state.seats[seatIdx].name}出牌中`
    state.actions = []
  }
}

function afterPlay(state: GameState, seatIdx: number, combo: Combo): void {
  const d = data(state)
  const hand = state.seats[seatIdx].hand
  const ids = new Set(combo.cards.map(c => c.id))
  state.seats[seatIdx].hand = hand.filter(c => !ids.has(c.id))
  d.lastPlay = {seat: seatIdx, combo}
  if (!state.seats[seatIdx].hand.length) { settle(state, seatIdx); return }
  d.passes = 0
  if (combo.type === 'bomb' || combo.type === 'rocket') d.bombs++
  log(state, `${state.seats[seatIdx].name}出 ${combo.cards.map(c => c.label).join(' ')}（${COMBO_NAME[combo.type]}）`)
  promptPlay(state, (seatIdx + 1) % 3)
}

function afterPass(state: GameState, seatIdx: number): void {
  const d = data(state)
  if (!d.lastPlay) return
  d.passes++
  log(state, `${state.seats[seatIdx].name}不要`)
  if (d.passes >= 2) {
    const leader = d.lastPlay.seat
    d.lastPlay = null
    d.passes = 0
    promptPlay(state, leader)
  } else {
    promptPlay(state, (seatIdx + 1) % 3)
  }
}

function advanceBid(state: GameState): void {
  const d = data(state)
  if (d.bids.filter(v => v > 0).length) {
    d.landlord = d.bids.findIndex(v => v > 0)
    const bottom = draw(state.pool, 3)
    d.bottom = bottom
    state.bottom = bottom
    state.seats[d.landlord].hand.push(...bottom)
    sortHand(state.seats[d.landlord].hand)
    state.phase = 'play'
    log(state, `${state.seats[d.landlord].name}叫地主，拿走底牌 ${bottom.map(c => c.label).join(' ')}`)
    promptPlay(state, d.landlord)
    return
  }
  if (d.bidTurn < 2) {
    d.bidTurn++
    askBid(state, d.bidTurn)
  } else {
    d.landlord = Math.max(0, state.seats.findIndex(seat => seat.human))
    const bottom = draw(state.pool, 3)
    d.bottom = bottom
    state.bottom = bottom
    state.seats[d.landlord].hand.push(...bottom)
    sortHand(state.seats[d.landlord].hand)
    state.phase = 'play'
    log(state, `无人叫地主，${state.seats[d.landlord].name}被迫坐庄`)
    promptPlay(state, d.landlord)
  }
}

function askBid(state: GameState, idx: number): void {
  const d = data(state)
  d.bidTurn = idx
  state.phase = 'bid'
  state.turn = idx
  if (state.seats[idx].human) {
    state.prompt = `叫地主吗？手牌评分 ${strength(state.seats[idx].hand)}`
    setActions(state, {id: 'bid', label: '叫地主', tone: 'seal'}, {id: 'nobid', label: '不叫', tone: 'ghost'})
  } else {
    state.prompt = `${state.seats[idx].name}考虑叫地主`
    state.actions = []
  }
}

export const doudizhu: CardGame = {
  id: 'doudizhu',
  name: '欢乐斗地主',
  subtitle: '三人一副牌 · 叫地主',
  rules: [
    '54 张牌各发 17 张，三张底牌归地主；先叫地主者坐庄并先出牌。',
    '单张 / 对子 / 三张 / 三带一 / 三带二 / 顺子≥5 / 连对≥3 / 飞机 / 四带二 / 炸弹 / 王炸。',
    '跟牌需同类型同张数且更大，炸弹压普通牌，王炸最大；两家不要后重新自由出牌。',
    '地主先出完赢 2 倍底注，农民赢各得 1 倍；每个炸弹或王炸翻倍，最多 8 倍。',
  ],
  newGame(stake, rng, roundId, setup): GameState {
    const deck = shuffle(buildDeck(), rng)
    const names = setup?.seatNames ?? ['你', '阿秀', '老表']
    const state: GameState = {
      game: 'doudizhu', roundId, phase: 'bid', prompt: '叫地主',
      seats: seats(names, setup?.humans), turn: 0, deckCount: 3,
      pool: deck, discard: [], bottom: [], selection: [], actions: [], log: [], result: null,
      rule: {身份: '待定', 倍数: 1, 底注: stake},
      data: {stake, bids: [0, 0, 0], bidTurn: 0, landlord: -1, bottom: [], lastPlay: null, passes: 0, bombs: 0, winner: -1} satisfies DdData,
    }
    for (let i = 0; i < state.seats.length; i++) state.seats[i].hand = sortHand(draw(state.pool, 17))
    log(state, '发牌完成：每人 17 张，底牌 3 张')
    askBid(state, 0)
    return state
  },
  action(state, action, actor = 0) {
    if (state.phase === 'over') return
    const d = data(state)
    if (state.phase === 'bid') {
      if (state.turn !== actor) return
      d.bids[actor] = action === 'bid' ? 1 : 0
      log(state, action === 'bid' ? `${state.seats[actor].name}叫了地主` : `${state.seats[actor].name}选择不叫`)
      advanceBid(state)
      return
    }
    if (state.phase !== 'play' || state.turn !== actor) return
    if (action === 'select') return
    if (action === 'pass') {
      if (d.lastPlay && d.lastPlay.seat !== actor) afterPass(state, actor)
      return
    }
    if (action === 'play') {
      const selected = state.selection.map(i => state.seats[actor].hand[i]).filter(Boolean)
      const combo = identify(selected)
      if (!combo) { state.prompt = '这组牌不成牌型，重新选'; return }
      if (!beats(combo, d.lastPlay?.combo ?? null)) { state.prompt = '牌不够大，要不出或换一组'; return }
      clearSelection(state)
      afterPlay(state, actor, combo)
    }
  },
  aiStep(state, actor = state.turn) {
    const d = data(state)
    if (state.phase === 'over' || actor !== state.turn || state.seats[actor]?.human) return
    if (state.phase === 'bid') {
      const idx = state.turn
      const s = strength(state.seats[idx].hand)
      const want = s >= 12 || (s >= 9 && idx === 1)
      d.bids[idx] = want ? 1 : 0
      log(state, `${state.seats[idx].name}${want ? '叫地主' : '不叫'}`)
      advanceBid(state)
      return
    }
    if (state.phase !== 'play') return
    const idx = state.turn
    const hand = state.seats[idx].hand
    const beat = d.lastPlay?.combo ?? null
    const valid = candidates(hand).filter(c => !beat || beats(c, beat))
    const plain = valid.filter(c => c.type !== 'bomb' && c.type !== 'rocket')
    const options = (plain.length ? plain : valid).sort((a, b) => {
      const penalty = (c: Combo) =>
        (c.type === 'bomb' ? 1000 : c.type === 'rocket' ? 2000 : 0) +
        (beat ? c.main : -c.cards.length * 20 - c.main)
      return penalty(a) - penalty(b)
    })
    if (!options.length) { afterPass(state, idx); return }
    const chosen = options[0]
    const ids = new Set(chosen.cards.map(c => c.id))
    state.seats[idx].hand = hand.filter(c => !ids.has(c.id))
    afterPlay(state, idx, chosen)
  },
}

/** 当前能出的所有牌组，从最该出的排起；普通牌在前，炸弹王炸垫后。 */
export function doudizhuOptions(state: GameState, actor = 0): CardView[][] {
  const d = data(state)
  if (state.phase !== 'play' || state.turn !== actor) return []
  const beat = d.lastPlay && d.lastPlay.seat !== actor ? d.lastPlay.combo : null
  const cost = (c: Combo): number =>
    (c.type === 'bomb' ? 1000 : c.type === 'rocket' ? 2000 : 0) +
    (beat ? c.main : -c.cards.length * 20 - c.main)
  const seen = new Set<string>()
  return candidates(state.seats[actor].hand).filter(c => beats(c, beat)).sort((a, b) => cost(a) - cost(b))
    .map(c => c.cards).filter(cards => {
      const key = cards.map(c => c.id).sort().join()
      return !seen.has(key) && !!seen.add(key)
    })
}

/** 按 AI 策略该出的牌；要不起返回 null。 */
export const doudizhuSuggest = (state: GameState, actor = 0): CardView[] | null => doudizhuOptions(state, actor)[0] ?? null

const COMBO_NAME: Record<ComboType, string> = {
  single: '单张', pair: '对子', triple: '三张', triple1: '三带一', triple2: '三带二', straight: '顺子',
  pairStraight: '连对', plane: '飞机', plane1: '飞机', plane2: '飞机', four2: '四带二', bomb: '炸弹', rocket: '王炸',
}
/** 选中的牌是什么牌型、现在能不能出。 */
export function doudizhuCheck(state: GameState, actor = 0): {name: string; ok: boolean} | null {
  const cards = state.selection.map(i => state.seats[actor].hand[i]).filter(Boolean)
  const combo = identify(cards)
  if (!combo) return null
  const d = data(state)
  return {name: COMBO_NAME[combo.type], ok: beats(combo, d.lastPlay && d.lastPlay.seat !== actor ? d.lastPlay.combo : null)}
}

export const doudizhuComboLabel = (c: Combo) => c.type
export const doudizhuRankLabel = rankLabel
export const doudizhuWeight = rankWeight
