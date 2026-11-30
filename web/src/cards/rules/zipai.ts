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
}

const data = (s: GameState): ZiData => s.data as unknown as ZiData
const nameOf = (caseId: 's' | 'b', rank: number) => (caseId === 's' ? SMALL : BIG)[rank - 1]

function buildDeck(): CardView[] {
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

const isQuad = (g: CardView[]) => g.length === 4 && g.every(c => c.rank === g[0].rank && c.suit === g[0].suit)
const isRun = (g: CardView[]) => g.length === 3 && g.every(c => c.suit === g[0].suit) &&
  (g[1].rank === g[0].rank + 1 && g[2].rank === g[1].rank + 1 ||
    [g[0].rank, g[1].rank, g[2].rank].sort((a, b) => a - b).join(',') === '2,7,10' ||
    [g[0].rank, g[1].rank, g[2].rank].sort((a, b) => a - b).join(',') === '1,5,10')

function candidates(cards: CardView[]): CardView[][] {
  const out: CardView[][] = []
  const byRank = new Map<number, CardView[]>()
  for (const c of cards) {
    const list = byRank.get(c.rank) ?? []
    list.push(c)
    byRank.set(c.rank, list)
  }
  for (const list of byRank.values()) {
    if (list.length >= 3) {
      for (let i = 0; i < list.length - 2; i++) {
        for (let j = i + 1; j < list.length - 1; j++) {
          for (let k = j + 1; k < list.length; k++) out.push([list[i], list[j], list[k]])
        }
      }
    }
    if (list.length === 4 && list.every(c => c.suit === list[0].suit)) out.push([...list])
  }
  for (const caseId of ['s', 'b'] as const) {
    const own = cards.filter(c => c.suit === caseId)
    const ranks = [...new Set(own.map(c => c.rank))].sort((a, b) => a - b)
    for (let i = 0; i + 2 < ranks.length; i++) {
      if (ranks[i + 1] === ranks[i] + 1 && ranks[i + 2] === ranks[i] + 2) {
        const g = ranks.slice(i, i + 3).map(r => own.find(c => c.rank === r)!)
        out.push(g)
      }
    }
    for (const special of [[2, 7, 10], [1, 5, 10]]) {
      const g = special.map(r => own.find(c => c.rank === r))
      if (g.every(Boolean)) out.push(g as CardView[])
    }
  }
  return out.filter(g => g.length >= 3 && (g.every(c => c.rank === g[0].rank) || isRun(g) || isQuad(g)))
}

/** 返回能胡的最少油数（找不到返回 -1）。 */
export function bestOil(cards: CardView[]): number {
  if (cards.length === 0) return 0
  if (cards.length % 3 === 2) return -1
  const pool = candidates(cards)
  const first = cards[0].id
  let best = -1
  const visited = new Map<string, number>()
  const walk = (remaining: CardView[], oil: number): void => {
    if (!remaining.length) {
      best = Math.max(best, oil)
      return
    }
    const key = remaining.map(c => c.id).sort().join('|')
    if ((visited.get(key) ?? -1) >= oil) return
    visited.set(key, oil)
    const must = remaining.some(c => c.id === first)
    for (const g of pool) {
      if (must && !g.some(c => c.id === first)) continue
      const left = [...remaining]
      let ok = true
      for (const c of g) {
        const idx = left.findIndex(x => x.id === c.id)
        if (idx < 0) { ok = false; break }
        left.splice(idx, 1)
      }
      if (ok) walk(left, oil + zipaiOil(g))
    }
  }
  walk([...cards], 0)
  return best
}

const seatMeldsOil = (melds: MeldView[]): number => melds.reduce((sum, m) => sum + zipaiOil(m.cards), 0)

function canWin(hand: CardView[], melds: MeldView[], extra?: CardView): number {
  const all = [...hand, ...melds.flatMap(m => m.cards)]
  if (extra) all.push(extra)
  if (all.length !== 21) return -1
  const concealed = [...hand]
  if (extra) concealed.push(extra)
  if (!concealed.length) return seatMeldsOil(melds)
  return bestOil(concealed) + seatMeldsOil(melds)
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
    detail: `${oil} 油 / 门槛 ${d.target} 油 · ${selfDraw ? '自摸' : '点炮'} · ${state.seats[seatIdx].hand.length + state.seats[seatIdx].melds.length * 3} 张成句`,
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
  if (state.deckCount === 0) {
    finishDraw(state, '牌摸完仍无人胡牌，本局不计盈亏')
    return
  }
  const seat = state.seats[seatIdx]
  const drawn = draw(state.pool, 1)[0]
  if (drawn) seat.hand.push(drawn)
  sortHand(seat.hand)
  const oil = canWin(seat.hand, seat.melds)
  state.phase = 'discard'
  if (seat.human) {
    state.prompt = oil >= d.target ? `摸到成牌，${oil} 油，可胡` : '摸牌后请点一张打出'
    setActions(state,
      {id: 'discard', label: '打出选中牌', tone: 'primary'},
      ...(oil >= d.target ? [{id: 'hu', label: `胡牌（${oil} 油）`, tone: 'seal' as const}] : []),
    )
  } else {
    state.prompt = `${seat.name}摸牌后出牌`
    state.actions = []
  }
}

function eatGroup(hand: CardView[], thrown: CardView): CardView[] | null {
  const own = hand.filter(c => c.suit === thrown.suit)
  for (const a of own) {
    for (const b of own) {
      if (a.id === b.id) continue
      const g = [a, b, thrown]
      if (isRun(g)) return [a, b]
    }
  }
  return null
}

/** 下家优先；真人给选择按钮，电脑直接按规则吃碰胡。 */
function resolveClaims(state: GameState): void {
  const d = data(state)
  const pending = d.pending
  if (!pending) { beginTurn(state, (state.turn + 1) % 3); return }
  const {card: thrown, at: from} = pending
  for (let step = 1; step <= 2; step++) {
    const idx = (from + step) % 3
    if (d.passMask.includes(idx)) continue
    const seat = state.seats[idx]
    const winOil = canWin(seat.hand, seat.melds, thrown)
    if (winOil >= d.target) {
      if (seat.human) {
        d.claimSeat = idx
        state.phase = 'claim'
        state.prompt = `${seat.name}看到 ${thrown.label}，可胡（${winOil} 油）`
        setActions(state, {id: 'huClaim', label: `胡（${winOil} 油）`, tone: 'seal'}, {id: 'pass', label: '过', tone: 'ghost'})
        return
      }
      seat.melds.push({label: meldName([...seat.hand.slice(-2), thrown], '胡'), cards: [thrown]})
      applyWin(state, idx, false, winOil)
      return
    }
    const same = seat.hand.filter(c => c.rank === thrown.rank)
    if (same.length >= 2) {
      const pair = same.slice(0, 2)
      if (seat.human) {
        d.claimSeat = idx
        state.phase = 'claim'
        state.prompt = `${seat.name}看到 ${thrown.label}，可碰`
        setActions(state, {id: 'peng', label: '碰', tone: 'primary'}, {id: 'pass', label: '过', tone: 'ghost'})
        return
      }
      seat.hand = seat.hand.filter(c => !pair.some(p => p.id === c.id))
      seat.melds.push({label: meldName([...pair, thrown], '碰'), cards: [...pair, thrown]})
      log(state, `${seat.name}碰 ${thrown.label}`)
      d.pending = null
      aiDiscard(state, idx)
      return
    }
    if (step === 1) {
      const eaten = eatGroup(seat.hand, thrown)
      if (eaten) {
        if (seat.human) {
          d.claimSeat = idx
          state.phase = 'claim'
          state.prompt = `${seat.name}看到 ${thrown.label}，可吃`
          setActions(state, {id: 'eat', label: '吃', tone: 'ghost'}, {id: 'pass', label: '过', tone: 'ghost'})
          return
        }
        seat.hand = seat.hand.filter(c => !eaten.some(p => p.id === c.id))
        seat.melds.push({label: meldName([...eaten, thrown], '吃'), cards: [...eaten, thrown]})
        log(state, `${seat.name}吃 ${thrown.label}`)
        d.pending = null
        aiDiscard(state, idx)
        return
      }
    }
  }
  d.pending = null
  d.passMask = []
  d.claimSeat = -1
  beginTurn(state, (from + 1) % 3)
}

function afterDiscard(state: GameState, from: number, thrown: CardView): void {
  const d = data(state)
  d.pending = {card: thrown, at: from}
  d.passMask = []
  d.claimSeat = -1
  state.discard.push(thrown)
  resolveClaims(state)
}

function scoreCard(c: CardView, hand: CardView[]): number {
  let s = 0
  for (const other of hand) {
    if (other.id === c.id) continue
    if (other.rank === c.rank) s += 3
    if (other.suit === c.suit && Math.abs(other.rank - c.rank) <= 2) s += 2
  }
  if (c.color === 'red') s += 1
  return s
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
    '庄家 21 张、闲家 20 张，摸足 21 张凑七句胡牌；顺子 / 二七十 / 一五十 / 三张 / 四张均可成句。',
    '油数：顺子 2、特殊顺 4、三张 3、四张 6，每张红字再 +1；满 15 油可胡，点炮由放铳者付。',
  ],
  newGame(stake, rng, roundId, setup): GameState {
    const deck = shuffle(buildDeck(), rng)
    const names = setup?.seatNames ?? ['你（庄）', '阿秀', '老表']
    const state: GameState = {
      game: 'zipai', roundId, phase: 'discard', prompt: '庄家先出牌',
      seats: seats(names, setup?.humans), turn: 0, deckCount: deck.length - 61,
      pool: deck, discard: [], bottom: [], selection: [], actions: [], log: [], result: null,
      rule: {门槛: '15 油', 油数: 0, 底注: stake},
      data: {stake, target: 15, dealer: 0, pending: null, claimSeat: -1, passMask: [], winner: -1, selfDraw: false, oil: 0} satisfies ZiData,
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
      if (action === 'peng' && pending.at !== actor) {
        const pair = me.hand.filter(c => c.rank === pending.card.rank).slice(0, 2)
        if (pair.length < 2) return
        me.hand = me.hand.filter(c => !pair.some(p => p.id === c.id))
        me.melds.push({label: meldName([...pair, pending.card], '碰'), cards: [...pair, pending.card]})
        d.pending = null
        d.claimSeat = -1
        state.phase = 'discard'
        state.selection = []
        state.turn = actor
        state.prompt = '碰完请出牌'
        setActions(state, {id: 'discard', label: '打出选中牌', tone: 'primary'})
        log(state, `${me.name}碰 ${pending.card.label}`)
        return
      }
      if (action === 'eat' && pending.at === (actor + 2) % 3) {
        const eaten = eatGroup(me.hand, pending.card)
        if (!eaten) return
        me.hand = me.hand.filter(c => !eaten.some(p => p.id === c.id))
        me.melds.push({label: meldName([...eaten, pending.card], '吃'), cards: [...eaten, pending.card]})
        d.pending = null
        d.claimSeat = -1
        state.phase = 'discard'
        state.selection = []
        state.turn = actor
        state.prompt = '吃完请出牌'
        setActions(state, {id: 'discard', label: '打出选中牌', tone: 'primary'})
        log(state, `${me.name}吃 ${pending.card.label}`)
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
