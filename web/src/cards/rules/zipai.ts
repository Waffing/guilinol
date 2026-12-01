/**
 * 桂林字牌（扯大二）简化规则：80 张大小写数字牌，庄家 21 张 / 闲家 20 张，摸到 21 张成 7 句胡牌。
 * 保留地域特色：二七十 / 一五十特殊顺、大小混搭三张、同字同大小写四张、红字加油、吃碰罩胡。
 * 收敛：油数门槛固定 15 油；一炮一响（不实现三家公司）。actor 显式化后真人可坐任意座位。
 */
import {draw, removeAt, shuffle, sortHand} from '../deck'
import {clearSelection, log, seats, setActions, type CardGame, type CardView, type GameState, type MeldView} from '../types'

const SMALL = ['一', '二', '三', '四', '五', '六', '七', '八', '九', '十']
const BIG = ['壹', '贰', '叁', '肆', '伍', '陆', '柒', '捌', '玖', '拾']
const RED = new Set([2, 7, 10])

interface ZiData {
  stake: number
  target: number
  dealer: number
  pending: {at: number; card: CardView} | null
  /** 当前可以吃碰胡的座位（-1 表示无人）。 */
  claimSeat: number
  /** 已经选择「过」的座位，避免同一张牌反复询问。 */
  passMask: number[]
  winner: number
  selfDraw: boolean
  oil: number
  /** 刚摸到的牌，界面单独摆在右边 */
  drawn: string
}

const data = (s: GameState): ZiData => s.data as unknown as ZiData
const nameOf = (caseId: 's' | 'b', rank: number) => (caseId === 's' ? SMALL : BIG)[rank - 1]

export function buildDeck(): CardView[] {
  const out: CardView[] = []
  for (const caseId of ['s', 'b'] as const) {
    for (let rank = 1; rank <= 10; rank++) {
      for (let copy = 0; copy < 4; copy++) {
        out.push({
          id: `zp-${caseId}-${rank}-${copy}`,
          label: nameOf(caseId, rank),
          sub: caseId === 'b' ? '大写' : undefined,
          rank,
          suit: caseId,
          color: RED.has(rank) ? 'red' : 'black',
        })
      }
    }
  }
  return out
}

export function zipaiOil(group: CardView[]): number {
  const red = group.filter(c => c.color === 'red').length
  if (group.length === 4) return 6 + red
  const ranks = group.map(c => c.rank).sort((a, b) => a - b)
  const special = group.every(c => c.suit === group[0].suit) &&
    (ranks.join(',') === '2,7,10' || ranks.join(',') === '1,5,10')
  if (special) return 4 + red
  if (ranks[0] === ranks[1] && ranks[1] === ranks[2]) return 3 + red
  return 2 + red
}

const SPECIALS = [[2, 7, 10], [1, 5, 10]]
/** 同一种大小写里，含 rank 的所有三张句子（顺子、二七十、一五十），返回点数。 */
const runsWith = (rank: number): number[][] =>
  [[rank - 2, rank - 1, rank], [rank - 1, rank, rank + 1], [rank, rank + 1, rank + 2], ...SPECIALS]
    .filter(g => g.includes(rank) && g[0] >= 1 && g[2] <= 10)
const isRun = (g: CardView[]): boolean => {
  if (g.length !== 3 || g.some(c => c.suit !== g[0].suit)) return false
  const ranks = g.map(c => c.rank).sort((a, b) => a - b).join(',')
  return runsWith(g[0].rank).some(run => run.join(',') === ranks)
}
/** 三张能不能成一句：顺子 / 二七十 / 一五十，或同一个字三张（大小写可混）。 */
export const zipaiIsGroup = (g: CardView[]): boolean => isRun(g) ||
  (g.length === 3 && g.every(c => c.rank === g[0].rank)) ||
  (g.length === 4 && g.every(c => c.rank === g[0].rank && c.suit === g[0].suit))

const kindOf = (c: CardView): number => (c.suit === 'b' ? 10 : 0) + c.rank - 1

/** 全部拆成句子时最多能有多少油；拆不完返回 -1。 */
export function bestOil(cards: CardView[]): number {
  const n = new Array<number>(20).fill(0)
  for (const c of cards) n[kindOf(c)]++
  const red = (kind: number): number => RED.has(kind % 10 + 1) ? 1 : 0
  const memo = new Map<string, number>()
  const walk = (): number => {
    const first = n.findIndex(v => v > 0)
    if (first < 0) return 0
    const key = n.join('')
    const known = memo.get(key)
    if (known !== undefined) return known
    let best = -1
    const tryGroup = (kinds: number[], base: number): void => {
      const need = new Map<number, number>()
      for (const k of kinds) need.set(k, (need.get(k) ?? 0) + 1)
      for (const [k, v] of need) if (n[k] < v) return
      for (const k of kinds) n[k]--
      const rest = walk()
      for (const k of kinds) n[k]++
      if (rest >= 0) best = Math.max(best, rest + base + kinds.reduce((sum, k) => sum + red(k), 0))
    }
    const suit = first < 10 ? 0 : 10
    const other = first < 10 ? first + 10 : -1
    tryGroup([first, first, first], 3)
    if (other >= 0) { tryGroup([first, first, other], 3); tryGroup([first, other, other], 3) }
    tryGroup([first, first, first, first], 6)
    for (const run of runsWith(first - suit + 1)) {
      if (run[0] === first - suit + 1) tryGroup(run.map(r => suit + r - 1), run[1] === run[0] + 1 ? 2 : 4)
    }
    memo.set(key, best)
    return best
  }
  return walk()
}

const KINDS: CardView[] = []
/** 打出 hand[index] 后能胡哪些牌（够 15 油）；空数组 = 没听。 */
export function zipaiWaits(hand: CardView[], melds: MeldView[], index = -1, target = 15): CardView[] {
  const rest = index < 0 ? hand : hand.filter((_, i) => i !== index)
  if (rest.length + melds.reduce((sum, m) => sum + m.cards.length, 0) !== 20) return []
  if (!KINDS.length) KINDS.push(...buildDeck().filter(c => c.id.endsWith('-0')))
  return KINDS.filter(c => canWin(rest, melds, c) >= target)
}

const seatMeldsOil = (melds: MeldView[]): number => melds.reduce((sum, m) => sum + zipaiOil(m.cards), 0)

function canWin(hand: CardView[], melds: MeldView[], extra?: CardView): number {
  const all = [...hand, ...melds.flatMap(m => m.cards)]
  if (extra) all.push(extra)
  if (all.length !== 21) return -1
  const concealed = [...hand]
  if (extra) concealed.push(extra)
  if (!concealed.length) return seatMeldsOil(melds)
  const oil = bestOil(concealed)
  return oil < 0 ? -1 : oil + seatMeldsOil(melds)
}

const meldName = (g: CardView[], kind: string) => `${g.map(c => c.label).join(' ')}（${kind}）`

function applyWin(state: GameState, seatIdx: number, selfDraw: boolean, oil: number): void {
  const d = data(state)
  const stake = d.stake
  const bonus = oil >= d.target + 10 ? Math.max(1, Math.floor(stake / 2)) : 0
  const extra = selfDraw ? Math.floor(stake / 2) : 0
  // 每个座位各算一份盈亏：联机时每个真人按自己的座位结算，单机仍取 deltas[0]。
  const deltas = state.seats.map((_, i) => i === seatIdx ? stake * 2 + bonus + extra : -stake - extra)
  state.seats[seatIdx].score += stake * 2
  for (let i = 0; i < state.seats.length; i++) if (i !== seatIdx) state.seats[i].score -= stake
  state.phase = 'over'
  d.oil = oil
  d.winner = seatIdx
  d.selfDraw = selfDraw
  state.result = {
    title: seatIdx === 0 ? '胡牌！' : `${state.seats[seatIdx].name}胡牌`,
    detail: `${oil} 油（${d.target} 油起胡） · ${selfDraw ? '自摸' : '胡别人打的牌'}`,
    delta: deltas[0],
    win: seatIdx === 0,
    deltas,
  }
  state.turn = seatIdx
  state.actions = []
  state.selection = []
  log(state, `${state.seats[seatIdx].name}${selfDraw ? '自摸' : '点炮'}胡，${oil} 油`)
}

function finishDraw(state: GameState, detail: string): void {
  const deltas = state.seats.map(() => 0)
  state.phase = 'over'
  state.result = {title: '荒庄', detail, delta: 0, win: false, deltas}
  state.actions = []
  state.selection = []
}

function beginTurn(state: GameState, seatIdx: number): void {
  const d = data(state)
  state.turn = seatIdx
  d.pending = null
  d.claimSeat = -1
  d.passMask = []
  d.drawn = ''
  if (!state.pool.length) {
    finishDraw(state, '牌摸完仍无人胡牌，本局不计盈亏')
    return
  }
  const seat = state.seats[seatIdx]
  const drawn = draw(state.pool, 1)[0]
  if (drawn) { seat.hand.push(drawn); d.drawn = drawn.id }
  seat.hand = sortHand(seat.hand)
  state.deckCount = state.pool.length
  const oil = canWin(seat.hand, seat.melds)
  state.phase = 'discard'
  if (seat.human) {
    state.prompt = oil >= d.target ? `可以自摸，${oil} 油` : '轮到你，打出一张牌'
    setActions(state,
      {id: 'discard', label: '打出选中牌', tone: 'primary'},
      ...(oil >= d.target ? [{id: 'hu', label: `胡牌（${oil} 油）`, tone: 'seal' as const}] : []),
    )
  } else {
    state.prompt = `${seat.name}摸牌后出牌`
    state.actions = []
  }
}

/** 所有吃法。 */
function eatGroups(hand: CardView[], thrown: CardView): CardView[][] {
  const at = (rank: number): CardView | undefined => hand.find(c => c.suit === thrown.suit && c.rank === rank)
  return runsWith(thrown.rank).map(run => run.filter(r => r !== thrown.rank).map(at))
    .filter((g): g is CardView[] => !!g[0] && !!g[1])
}

function claimMeld(state: GameState, idx: number, kind: '碰' | '吃', tiles: CardView[]): void {
  const d = data(state)
  const seat = state.seats[idx]
  const thrown = d.pending!.card
  const cards = [...tiles, thrown].sort((a, b) => a.rank - b.rank)
  seat.hand = seat.hand.filter(c => !tiles.some(t => t.id === c.id))
  seat.melds.push({label: meldName(cards, kind), cards})
  state.discard = state.discard.filter(c => c.id !== thrown.id)
  log(state, `${seat.name}${kind} ${thrown.label}`)
  d.pending = null
  d.claimSeat = -1
  d.passMask = []
  d.drawn = ''
  state.turn = idx
  state.phase = 'discard'
  state.selection = []
  if (!seat.human) { aiDiscard(state, idx); return }
  state.prompt = `${kind}完请出牌`
  setActions(state, {id: 'discard', label: '打出选中牌', tone: 'primary'})
}

/** 胡 > 碰 > 吃，同级下家优先；真人给选择按钮，电脑直接按规则来。 */
function resolveClaims(state: GameState): void {
  const d = data(state)
  const pending = d.pending
  if (!pending) { beginTurn(state, (state.turn + 1) % 3); return }
  const {card: thrown, at: from} = pending
  const options = [1, 2].map(step => (from + step) % 3).filter(idx => !d.passMask.includes(idx)).map(idx => {
    const seat = state.seats[idx]
    const same = seat.hand.filter(c => c.rank === thrown.rank)
    return {
      idx, seat,
      oil: canWin(seat.hand, seat.melds, thrown),
      pair: same.length >= 2 ? same.slice(0, 2) : null,
      eats: idx === (from + 1) % 3 ? eatGroups(seat.hand, thrown) : [],
    }
  })
  const pick = options.find(o => o.oil >= d.target) ?? options.find(o => o.pair) ?? options.find(o => o.eats.length)
  if (!pick) {
    d.pending = null
    d.passMask = []
    d.claimSeat = -1
    beginTurn(state, (from + 1) % 3)
    return
  }
  const {idx, seat, oil, pair, eats} = pick
  const wins = oil >= d.target
  if (seat.human) {
    d.claimSeat = idx
    state.phase = 'claim'
    state.prompt = `${state.seats[from].name}打出 ${thrown.label}`
    setActions(state,
      ...(wins ? [{id: 'huClaim', label: `胡（${oil} 油）`, tone: 'seal' as const}] : []),
      ...(pair ? [{id: 'peng', label: '碰', tone: 'primary' as const}] : []),
      ...eats.map((g, i) => ({id: i ? `eat:${i}` : 'eat', label: `吃 ${[...g, thrown].sort((a, b) => a.rank - b.rank).map(c => c.label).join('')}`, tone: 'ghost' as const})),
      {id: 'pass', label: '过', tone: 'ghost'},
    )
    return
  }
  if (wins) { applyWin(state, idx, false, oil); return }
  if (pair) { claimMeld(state, idx, '碰', pair); return }
  claimMeld(state, idx, '吃', eats[0])
}

function afterDiscard(state: GameState, from: number, thrown: CardView): void {
  const d = data(state)
  d.pending = {card: thrown, at: from}
  d.passMask = []
  d.claimSeat = -1
  d.drawn = ''
  state.discard.push(thrown)
  resolveClaims(state)
}

function scoreCard(c: CardView, hand: CardView[]): number {
  let s = c.color === 'red' ? 1 : 0
  for (const other of hand) {
    if (other.id === c.id) continue
    if (other.rank === c.rank) s += 3
    else if (other.suit === c.suit && runsWith(c.rank).some(run => run.includes(other.rank))) s += 2
  }
  return s
}

/** 建议打哪张：能听就选剩牌最多的听法，否则打最孤的牌。 */
export function zipaiAdvice(hand: CardView[], melds: MeldView[]): number {
  let best = -1, most = 0
  hand.forEach((_, i) => {
    const waits = zipaiWaits(hand, melds, i).length
    if (waits > most) { most = waits; best = i }
  })
  if (best >= 0) return best
  const scores = hand.map(c => scoreCard(c, hand))
  return scores.indexOf(Math.min(...scores))
}

function aiDiscard(state: GameState, idx: number): void {
  const seat = state.seats[idx]
  if (!seat.hand.length) { finishDraw(state, `${seat.name}无牌可出，本局不计盈亏`); return }
  let worst = 0
  let score = Infinity
  seat.hand.forEach((c, i) => {
    const s = scoreCard(c, seat.hand)
    if (s < score) { score = s; worst = i }
  })
  const thrown = removeAt(seat.hand, worst)!
  afterDiscard(state, idx, thrown)
}

export const zipai: CardGame = {
  id: 'zipai',
  name: '桂林字牌',
  subtitle: '扯大二 · 十五油起胡',
  rules: [
    '80 张：小写一～十、大写壹～拾各四张；二七十、贰柒拾为红字，红字加油。',
    '庄家 21 张、闲家 20 张，凑满 21 张、分成七句就能胡；顺子 / 二七十 / 一五十 / 三张 / 四张均可成句。',
    '油数：顺子 2、特殊顺 4、三张 3、四张 6，每张红字再 +1；满 15 油可胡，胡牌后另外两家都要付。',
  ],
  newGame(stake, rng, roundId, setup): GameState {
    const deck = shuffle(buildDeck(), rng)
    const names = setup?.seatNames ?? ['你（庄）', '阿秀', '老表']
    const state: GameState = {
      game: 'zipai', roundId, phase: 'discard', prompt: '庄家先出牌',
      seats: seats(names, setup?.humans), turn: 0, deckCount: deck.length - 61,
      pool: deck, discard: [], bottom: [], selection: [], actions: [], log: [], result: null,
      rule: {门槛: '15 油', 油数: 0, 底注: stake},
      data: {stake, target: 15, dealer: 0, pending: null, claimSeat: -1, passMask: [], winner: -1, selfDraw: false, oil: 0, drawn: ''} satisfies ZiData,
    }
    state.seats[0].hand = sortHand(draw(state.pool, 21))
    state.seats[1].hand = sortHand(draw(state.pool, 20))
    state.seats[2].hand = sortHand(draw(state.pool, 20))
    state.deckCount = state.pool.length
    state.rule.油数 = Math.max(0, bestOil(state.seats[0].hand))
    log(state, `开牌：${names[0]}摸 21 张，当前约 ${state.rule.油数} 油`)
    if (state.seats[0].human) setActions(state, {id: 'discard', label: '打出选中牌', tone: 'primary'})
    return state
  },
  action(state, action, actor = 0) {
    if (state.phase === 'over') return
    const d = data(state)
    if (state.phase === 'draw' && action === 'draw') { beginTurn(state, state.turn); return }
    if (state.phase === 'claim') {
      if (d.claimSeat !== actor) return
      if (action === 'pass') {
        d.passMask.push(actor)
        d.claimSeat = -1
        clearSelection(state)
        resolveClaims(state)
        return
      }
      const pending = d.pending
      if (!pending) return
      const me = state.seats[actor]
      if (action === 'huClaim') {
        const oil = canWin(me.hand, me.melds, pending.card)
        if (oil >= d.target) applyWin(state, actor, false, oil)
        return
      }
      if (action === 'peng') {
        const pair = me.hand.filter(c => c.rank === pending.card.rank).slice(0, 2)
        if (pair.length === 2) claimMeld(state, actor, '碰', pair)
        return
      }
      if ((action === 'eat' || action.startsWith('eat:')) && pending.at === (actor + 2) % 3) {
        const eaten = eatGroups(me.hand, pending.card)[Number(action.slice(4)) || 0]
        if (eaten) claimMeld(state, actor, '吃', eaten)
      }
      return
    }
    if (state.phase !== 'discard' || state.turn !== actor) return
    if (action === 'select') return
    if (action === 'hu') {
      const seat = state.seats[actor]
      const oil = canWin(seat.hand, seat.melds)
      if (oil >= d.target) applyWin(state, actor, true, oil)
      return
    }
    if (action === 'discard' && state.selection.length === 1) {
      const seat = state.seats[actor]
      if (!seat.hand.length) { finishDraw(state, `${seat.name}无牌可出，本局不计盈亏`); return }
      const thrown = removeAt(seat.hand, state.selection[0])
      if (!thrown) return
      clearSelection(state)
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
    const oil = canWin(seat.hand, seat.melds)
    if (oil >= d.target) { applyWin(state, actor, true, oil); return }
    aiDiscard(state, actor)
  },
}
