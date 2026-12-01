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
  if (data) {
    const {top, me} = data.boards[active]
    if (top.length) {
      const list = el('ol', 'cd-rank-list')
      for (const row of top) list.append(rowNode(row))
      wrap.append(list)
      if (me && me.rank > top.length) wrap.append(rowNode(me, ' mine'))
    } else wrap.append(el('p', 'cd-board-tip', '还没有人上榜，赢一局就是第一名。'))
    if (!data.signedIn) wrap.append(el('p', 'cd-board-tip', '登录后打牌，战绩才会上榜。'))
    else if (!me) wrap.append(el('p', 'cd-board-tip', '你还没上这个榜，赢一局就有名次。'))
  } else if (failed) {
    wrap.append(el('p', 'cd-board-tip', '排行榜加载失败。'))
    const retry = el('button', 'cd-net-btn', '重试') as HTMLButtonElement
    retry.type = 'button'
    retry.dataset.act = 'board-retry'
    wrap.append(retry)
  } else wrap.append(el('p', 'cd-board-tip', '正在取榜…'))
  wrap.append(el('p', 'cd-board-note', '按胜场排名，胜场相同局数少的在前。单机和联机都算，战绩随云存档同步，榜单约一分钟更新一次。'))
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
  host.replaceChildren(wrap)
}

export function renderBoard(host: HTMLElement): void {
  paint(host)
  enterRows(host)
  if (loading || (data && Date.now() - loadedAt < 60_000)) return
  loading = true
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
