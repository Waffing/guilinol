/** 牌局排行榜面板（IDOK-710）：总榜 / 字牌 / 麻将 / 斗地主。榜单来自云存档，登录后打的牌才会上榜。 */
import {enterRows} from './anim'

const BOARDS = [
  {id: 'all', name: '总榜'},
  {id: 'zipai', name: '字牌榜'},
  {id: 'mahjong', name: '麻将榜'},
  {id: 'doudizhu', name: '斗地主榜'},
] as const
type BoardId = (typeof BOARDS)[number]['id']

interface Row {rank: number; name: string; plays: number; wins: number; me: boolean}
interface Payload {signedIn: boolean; boards: Record<BoardId, {top: Row[]; me: Row | null}>}

let active: BoardId = 'all'
let data: Payload | null = null
let loadedAt = 0
let failed = false
let loading = false

const el = (tag: string, cls = '', text = ''): HTMLElement => {
  const node = document.createElement(tag)
  if (cls) node.className = cls
  if (text) node.textContent = text
  return node
}

export function setBoard(id: BoardId): void { active = id }
/** 正在看哪张榜：空榜「去赢第一局」直接进这款牌的准备台。 */
export function boardGame(): BoardId { return active }

/** 打完一局后下次打开重新取榜。 */
export function resetBoard(): void { loadedAt = 0 }

function rowNode(row: Row, extra = ''): HTMLElement {
  const li = el('li', `cd-rank-row${row.me ? ' me' : ''}${row.rank <= 3 ? ` top${row.rank}` : ''}${extra}`)
  li.append(
    el('i', '', String(row.rank)),
    el('b', '', row.name + (row.me ? '（我）' : '')),
    el('span', '', `${row.wins} 胜`),
    el('small', '', `${row.plays} 局 · 胜率 ${Math.round(row.wins / row.plays * 100)}%`),
  )
  return li
}

/** 空榜 / 取榜失败：一张插画 + 一句话 + 一个能接着做的按钮，不留半屏空白。 */
function blank(art: 'podium' | 'kite', title: string, sub: string, tone: string, act: string, label: string): HTMLElement {
  const box = el('div', 'cd-board-blank')
  box.setAttribute('role', 'status')
  const pic = el('div', `cd-board-art cd-art-${art}`)
  pic.setAttribute('aria-hidden', 'true')
  if (art === 'podium') for (const n of ['亚', '冠', '季']) pic.append(el('i', '', n))
  const btn = el('button', tone, label) as HTMLButtonElement
  btn.type = 'button'
  btn.dataset.act = act
  box.append(pic, el('b', '', title), el('span', '', sub), btn)
  return box
}

const isBoardId = (id: string | undefined): id is BoardId => BOARDS.some(b => b.id === id)

function paint(host: HTMLElement): void {
  const wrap = el('section', 'cd-board')
  const tabs = el('nav', 'cd-board-tabs')
  for (const board of BOARDS) {
    const tab = el('button', `cd-tab${board.id === active ? ' on' : ''}`, board.name) as HTMLButtonElement
    tab.type = 'button'
    tab.setAttribute('aria-pressed', String(board.id === active))
    tab.dataset.act = 'board-tab'
    tab.dataset.board = board.id
    tabs.append(tab)
  }
  wrap.append(tabs)
  wrap.dataset.state = data ? data.boards[active].top.length ? 'list' : 'empty' : failed ? 'failed' : 'loading'
  if (data) {
    const {top, me} = data.boards[active]
    if (top.length) {
      const list = el('ol', 'cd-rank-list')
      for (const row of top) list.append(rowNode(row))
      wrap.append(list)
      if (me && me.rank > top.length) wrap.append(rowNode(me, ' mine'))
    } else wrap.append(blank('podium', '还没有人上榜', '赢一局就是第一名', 'cd-start', 'board-play', '去赢第一局'))
    if (!data.signedIn) wrap.append(el('p', 'cd-board-tip', '登录后打牌，战绩才会上榜'))
    else if (top.length && !me) wrap.append(el('p', 'cd-board-tip', '你还没上这张榜，赢一局就有名次'))
  } else if (failed) {
    wrap.append(blank('kite', '榜单没取到', '网络不稳，过一会儿再取', 'cd-open', 'board-retry', '再取一次'))
  } else {
    // 取榜时先摆出空行占位，到了直接替换，不跳版。
    const list = el('ol', 'cd-rank-list cd-rank-wait')
    list.setAttribute('aria-busy', 'true')
    list.setAttribute('aria-label', '正在取榜')
    for (let i = 0; i < 6; i++) {
      const li = el('li', 'cd-rank-row cd-rank-ghost')
      li.append(el('i'), el('b'), el('span'), el('small'))
      list.append(li)
    }
    wrap.append(list)
  }
  wrap.append(el('p', 'cd-board-note', '按胜场排名，同胜场局少者在前 · 单机联机都算 · 约一分钟更新'))
  wrap.addEventListener('click', event => {
    const btn = (event.target as Element | null)?.closest<HTMLElement>('[data-act]')
    if (!btn) return
    if (btn.dataset.act === 'board-tab' && isBoardId(btn.dataset.board)) {
      active = btn.dataset.board
      paint(host)
      host.querySelector<HTMLElement>(`[data-board="${active}"]`)?.focus({preventScroll: true})
      enterRows(host)
    } else if (btn.dataset.act === 'board-retry') {
      loadedAt = 0
      failed = false
      renderBoard(host)
    }
  })
  // 整块替换会把焦点丢回 body、跳出面板：重试后落回同名按钮，否则落回当前榜签。
  const was = document.activeElement instanceof HTMLElement && host.contains(document.activeElement) ? document.activeElement : null
  host.replaceChildren(wrap)
  if (was) (wrap.querySelector<HTMLElement>(`[data-act="${was.dataset.act}"]:not([data-act="board-tab"])`) ?? wrap.querySelector<HTMLElement>(`[data-board="${active}"]`))?.focus({preventScroll: true})
}

export function renderBoard(host: HTMLElement): void {
  const fetchNow = !loading && !(data && Date.now() - loadedAt < 60_000)
  // 上次没取到、这次重开又在取：先摆占位，别一打开就是失败页。
  if (fetchNow) { loading = true; failed = false }
  paint(host)
  enterRows(host)
  if (!fetchNow) return
  const empty = !data
  void fetch('/api/cards/boards', {credentials: 'same-origin'})
    .then(async res => {
      if (!res.ok) throw Error(`boards ${res.status}`)
      data = await res.json() as Payload
      loadedAt = Date.now()
      failed = false
    })
    .catch(() => { failed = true })
    .finally(() => {
      loading = false
      // 这期间可能已切走，只在榜单还显示时重画。
      if (!host.querySelector('.cd-board')) return
      paint(host)
      if (empty) enterRows(host)
    })
}
