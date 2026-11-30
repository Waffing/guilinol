import type {CardGameId} from './save-block'

export type CardColor = 'red' | 'black' | 'jade' | 'gold' | 'blue'

/** 纯展示牌面：所有规则引擎都产出同一种结构，UI 不需要知道具体玩法。 */
export interface CardView {
  id: string
  label: string
  sub?: string
  rank: number
  suit?: string
  color: CardColor
}

export interface MeldView {
  label: string
  cards: CardView[]
}

export interface SeatView {
  name: string
  hand: CardView[]
  melds: MeldView[]
  score: number
  human: boolean
  tag?: string
}

export interface ActionView {
  id: string
  label: string
  tone?: 'primary' | 'seal' | 'ghost'
}

export interface GameResult {
  title: string
  detail: string
  delta: number
  win: boolean
  /** 每个座位的盈亏；单机时等于 delta。联机时各玩家按自己的座位取数。 */
  deltas?: number[]
}

export interface GameState {
  game: CardGameId
  roundId: string
  phase: string
  prompt: string
  seats: SeatView[]
  turn: number
  deckCount: number
  pool: CardView[]
  discard: CardView[]
  bottom: CardView[]
  /** 手牌中被点选的序号（seat 0），UI 只负责回传 action=select。 */
  selection: number[]
  actions: ActionView[]
  log: string[]
  result: GameResult | null
  /** 面板上的实时读数，如油数 / 番数 / 地主。 */
  rule: Record<string, string | number | boolean>
  /** 各玩法的私有可序列化状态。 */
  data: Record<string, unknown>
}

/** 联机开房时由房间层提供的座位配置；不传就是原来的单机座位。 */
export interface GameSetup {
  seatNames?: string[]
  humans?: boolean[]
}

export interface CardGame {
  id: CardGameId
  name: string
  subtitle: string
  rules: string[]
  newGame(stake: number, rng: () => number, roundId: string, setup?: GameSetup): GameState
  /** 处理按钮动作；直接原地修改 state。actor 是操作座位，默认 0（单机）。 */
  action(state: GameState, action: string, actor?: number): void
  /** 只走一步电脑动作；actor 默认用 state.turn。 */
  aiStep(state: GameState, actor?: number): void
}

export function log(state: GameState, text: string): void {
  state.log.push(text)
  if (state.log.length > 80) state.log.shift()
}

export function clearSelection(state: GameState): void {
  state.selection = []
}

export function setActions(state: GameState, ...actions: ActionView[]): void {
  state.actions = actions
}

export function seats(names: string[], humans?: boolean[]): SeatView[] {
  return names.map((name, i) => ({name, hand: [], melds: [], score: 0, human: humans ? !!humans[i] : i === 0, tag: ''}))
}
