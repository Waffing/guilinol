import { getPlayMode } from '../game/play-mode'
import { record } from '../telemetry'
import type { Host } from '../play/host'
import type { mapView } from '../play/map'
import { spots, waterDocks } from '../play/spots'
import { APPEAL, TERMINAL_STATUSES, appealReasons, kinds, labels, photosOptional, type FeedbackView } from '../../../lib/feedback-contract'
import { ll2xz, xz2ll } from '../../../lib/projection'
import { readJson, jsonError } from '../lib/json'
import { photoPicker } from './feedback-photo'
import { cameraSupported, shootFeedbackPhoto } from './feedback-camera'
import {
  buildFeedbackDraftPayload,
  clampFeedbackPosition,
  describeFeedbackMedia,
  safeFeedbackLocation,
  shouldUploadDefaultShotPhoto,
  shouldUploadFeedbackViewShot,
  validateFeedbackSubmit,
} from './feedback-state'
import { inline } from './loading'
import './feedback.css'

type MapApi = ReturnType<typeof mapView>
type Capture = Awaited<ReturnType<Host['captureView']>>
interface Message {
  id: number
  author_kind: string
  author_name: string
  body: string
  created_at: number
}
interface StatusEvent {
  status: string
  message: string
  created_at: number
  screenshot_url: string | null
}
interface Item {
  messages: Message[]
  view: FeedbackView | null
  has_view_shot: boolean
  id: string
  title: string
  status: string
  kind?: string
  lat: number
  lon: number
  body: string
  ban_record_id?: string | null
  submitted_at?: number | null
  updated_at?: number
  photos: { n: number }[]
  events: StatusEvent[]
}
/** 页眉标签：'' = 两个都不高亮（续传 / 补充 / 未登录） */
type Tab = 'new' | 'mine' | ''
/** 列表筛选：进行中 = 处理流程里；待补充 = 等你动手（需要补充 / 草稿）；已完结 = 终态 */
type Filter = 'all' | 'open' | 'todo' | 'done'
type ViewKey = 'form-new' | 'form-item' | 'list' | 'detail' | 'login'
type Look = 'primary' | 'quiet' | ''

async function api<T>(path: string, data?: object): Promise<T> {
  const response = await fetch(
    '/api/' + path,
    data
      ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) }
      : {},
  )
  const result = await readJson(response)
  if (!response.ok) throw Error(result.error?.message ?? `请求失败（${response.status}）`)
  return result
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, text = '', className = '') {
  const node = document.createElement(tag)
  node.textContent = text
  if (className) node.className = className
  return node
}

const ROUTE = '【沿路拍摄】'
const truncateChars = (value: string, max: number) => Array.from(value).slice(0, max).join('')
const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error))
const when = (seconds: number) =>
  new Date(seconds * 1000).toLocaleString('zh-CN', {
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  })

const TERMINAL = new Set<string>(TERMINAL_STATUSES)
const NEEDS_YOU = new Set<string>(['need_info', 'draft'])
const FILTERS: ReadonlyArray<readonly [Filter, string]> = [
  ['all', '全部'],
  ['open', '进行中'],
  ['todo', '待补充'],
  ['done', '已完结'],
]
const bucketOf = (status: string): Exclude<Filter, 'all'> =>
  TERMINAL.has(status) ? 'done' : NEEDS_YOU.has(status) ? 'todo' : 'open'
const titleOf = (item: Item) => item.title || '（未命名草稿）'

const LAST_BAN_KEY = 'glol.lastMpBan'
const LAST_BAN_KEEP_MS = 24 * 60 * 60 * 1000
function readRecentBanId(): string {
  try {
    const raw = globalThis.sessionStorage?.getItem(LAST_BAN_KEY)
    if (!raw) return ''
    const parsed = JSON.parse(raw) as { recordId?: unknown; savedAt?: unknown } | null
    if (!parsed || typeof parsed !== 'object') return ''
    const savedAt = typeof parsed.savedAt === 'number' ? parsed.savedAt : NaN
    const age = Date.now() - savedAt
    if (!(age >= 0 && age <= LAST_BAN_KEEP_MS)) return ''
    return typeof parsed.recordId === 'string' ? parsed.recordId.trim().slice(0, 64) : ''
  } catch {
    return ''
  }
}

/** 状态印签：就地改 class / 文案，节点不换（详情刷新时不闪） */
function setPill(node: HTMLElement, status: string) {
  const className = `fb-pill fb-status--${status}`
  const text = labels[status] ?? status
  if (node.className !== className) node.className = className
  if (node.textContent !== text) node.textContent = text
  node.title = text
}
function pill(status: string) {
  const node = el('span')
  setPill(node, status)
  return node
}

/** 骨架条：静态色块，无循环动画 */
function bar(width: string, className = '') {
  const node = el('span', '', 'fb-skel-bar' + (className ? ' ' + className : ''))
  node.style.width = width
  return node
}

function splitBody(body: string): [string, string] {
  if (!body.startsWith(ROUTE)) return ['', body]
  const parts = body.slice(ROUTE.length).split('\n\n')
  return [parts[0] ?? '', parts.slice(1).join('\n\n')]
}

function eventNode(event: StatusEvent) {
  const line = el('li', '', `fb-status--${event.status}`)
  line.append(el('b', labels[event.status] ?? event.status), el('time', when(event.created_at)))
  if (event.message && event.message !== labels[event.status]) line.append(el('p', event.message))
  if (event.screenshot_url) {
    const link = el('a', '查看建模截图')
    link.href = event.screenshot_url
    link.rel = 'noreferrer'
    link.target = '_blank'
    line.append(link)
  }
  return line
}

function messageNode(message: Message) {
  const node = el('li', '', `fb-msg fb-msg--${message.author_kind}`),
    meta = el('span', '', 'fb-msg-meta')
  meta.append(
    el('b', message.author_kind === 'user' ? '我' : message.author_name),
    el('time', when(message.created_at)),
  )
  node.append(meta, el('p', message.body, 'fb-msg-body'))
  return node
}

function pickDefaultPosition(host: Host, view?: FeedbackView | null) {
  const player = host.walker()?.active ? host.walker()!.position : host.camera?.position
  const target = view?.target
  const chosen = target && (view?.landmark_id || target.distance <= 250) ? target : player
  return clampFeedbackPosition(chosen)
}

function describeLocation(
  host: Host,
  x: number,
  z: number,
  view?: FeedbackView | null,
  mapApi?: MapApi,
) {
  const parts: string[] = []
  const landmarkName = view?.landmark_id
    ? host.manifest.landmarks?.find((entry) => entry.id === view.landmark_id)?.name ?? view.landmark_id
    : undefined
  if (landmarkName) parts.push(landmarkName)

  const road = mapApi?.roadAt(x, z, 60)?.name
  if (road && !parts.some((p) => p.includes(road))) parts.push(`${road}附近`)

  if (!landmarkName && host.manifest.landmarks?.length) {
    const nearLandmark = host.manifest.landmarks
      .filter((entry) => entry.name)
      .map((entry) => ({
        name: entry.name!,
        dist: Math.hypot(entry.position[0] - x, entry.position[2] - z),
      }))
      .sort((a, b) => a.dist - b.dist)[0]
    if (nearLandmark && nearLandmark.dist <= 90 && !parts.some((p) => p.includes(nearLandmark.name))) {
      parts.unshift(nearLandmark.dist <= 30 ? nearLandmark.name : `${nearLandmark.name}附近`)
    }
  }

  if (!parts.length) {
    const places = [...spots, ...waterDocks]
      .map((p) => ({ name: p.name, dist: Math.hypot(p.x - x, p.z - z) }))
      .sort((a, b) => a.dist - b.dist)
    const nearest = places[0]
    if (nearest && nearest.dist <= 220) {
      parts.push(nearest.dist <= 65 ? nearest.name : `${nearest.name}附近`)
    }
  }

  if (!parts.length && host.manifest.peaks?.entries?.length) {
    const peak = host.manifest.peaks.entries
      .map((p) => ({ name: p.name, dist: Math.hypot(p.center[0] - x, p.center[2] - z) }))
      .sort((a, b) => a.dist - b.dist)[0]
    if (peak && peak.dist <= 260) parts.push(`${peak.name}附近`)
  }

  if (!parts.length) parts.push(view?.mode === 'walk' ? '步行当前位置' : '桂林城区')
  return parts.join(' · ')
}

/**
 * 反馈弹窗（IDOK-600）。几何约定：
 * - dialog.fb-panel 宽高全由 CSS 定死（不随内容），首帧就是终态尺寸，无位移动画 → 打开 / 切换 / 刷新时外框 0px 变化；
 * - 页眉、.fb-note 提示槽都是定高；.fb-body 只换内容，先挂与目标同几何的骨架，数据到了再整块替换；
 * - viewSeq 单调递增：每次切视图 +1，异步结果回来时序号不对就丢弃，快速连点不会被旧结果覆盖；
 * - 详情刷新（刷新进度 / 15 秒轮询 / 发送回复）只就地改标题、印签、时间线和按钮，截图 <img> 与滚动位置保留。
 */
export async function openFeedback(
  host: Host,
  ensureMap: () => Promise<MapApi | undefined>,
  initialId?: string,
  banId?: string,
) {
  record('funnel', { step: 'feedbackOpen' })
  if (document.querySelector('.fb-panel,.fb-aim-bar')) return
  const dialog = el('dialog', '', 'about-panel fb-panel')
  dialog.setAttribute('aria-label', '反馈')
  const header = el('header'),
    title = el('h2', '反馈'),
    tabs = el('nav', '', 'fb-tabs'),
    close = el('button', '关闭', 'about-close'),
    body = el('div', '', 'fb-body'),
    note = el('p', '', 'fb-note')
  close.type = 'button'
  note.setAttribute('role', 'status')
  tabs.setAttribute('aria-label', '反馈视图')
  header.append(title, tabs, close)
  dialog.append(header, body, note)
  document.body.append(dialog)

  let dispose = () => {},
    busy = false,
    booting = true,
    closed = false,
    viewSeq = 0,
    mode: ViewKey | '' = '',
    onPaste: ((files: File[]) => void) | undefined
  const listState: { filter: Filter; page: number; lastId: string } = { filter: 'all', page: 0, lastId: '' }
  const live = (seq: number) => !closed && seq === viewSeq

  // 页眉标签只建一次：切换时只改 aria-pressed，按钮节点、位置都不动
  const tabButtons = new Map<'new' | 'mine', HTMLButtonElement>()
  for (const [key, label] of [
    ['new', '新反馈'],
    ['mine', '我的反馈'],
  ] as const) {
    const node = el('button', label, 'fb-tab')
    node.type = 'button'
    node.setAttribute('aria-pressed', 'false')
    node.onclick = () => {
      if (busy || booting) return
      if (key === 'mine') void showList()
      else if (mode !== 'form-new') void showForm()
    }
    tabs.append(node)
    tabButtons.set(key, node)
  }

  const canCapture = typeof host.captureView === 'function'
  let captured: Capture | undefined
  let initialCaptureAttempted = false
  let initialCaptureFailed = false
  if (canCapture && !initialId && !banId) {
    initialCaptureAttempted = true
    try {
      captured = await host.captureView()
    } catch {
      initialCaptureFailed = true
      // 默认取景失败不阻断反馈弹窗打开，用户可稍后重截或按类型无图提交
    }
  }

  close.onclick = () => dialog.close()
  dialog.onclose = () => {
    closed = true
    viewSeq += 1
    dispose()
    dispose = () => {}
    dialog.remove()
  }
  dialog.oncancel = (event) => {
    if (busy) event.preventDefault()
  }
  dialog.onclick = (event) => {
    if (event.target === dialog && !busy) dialog.close()
  }
  for (const event of ['keydown', 'keyup']) dialog.addEventListener(event, (e) => e.stopPropagation())
  dialog.addEventListener('paste', (event) => {
    const files = Array.from(event.clipboardData?.files ?? []).filter((file) =>
      file.type.startsWith('image/'),
    )
    if (!files.length || !onPaste) return
    event.preventDefault()
    onPaste(files)
  })

  /** 定高提示槽：只换文字，不改高度；长句单行省略，完整内容在 title 里 */
  function say(message: string, error = false) {
    if (note.textContent !== message) note.textContent = message
    if (message) note.title = message
    else note.removeAttribute('title')
    note.classList.toggle('fb-note--error', error && !!message)
  }

  async function run(work: () => Promise<void>) {
    if (busy) return
    busy = true
    dialog.classList.add('fb-busy')
    say('')
    try {
      await work()
    } catch (error) {
      say(errorText(error), true)
    } finally {
      busy = false
      dialog.classList.remove('fb-busy')
    }
  }

  function chrome(heading: string, tab: Tab) {
    if (title.textContent !== heading) title.textContent = heading
    tabs.classList.remove('fb-tabs--off')
    for (const [key, node] of tabButtons) node.setAttribute('aria-pressed', String(key === tab))
  }

  function mount(node: HTMLElement) {
    body.replaceChildren(node)
    body.scrollTop = 0
  }

  /** 进入一个视图：序号 +1、立刻切标签与标题、立刻挂骨架（同一种骨架已在就不重挂） */
  function begin(heading: string, tab: Tab, key: ViewKey, skeleton?: () => HTMLElement) {
    const seq = ++viewSeq
    if (closed) return seq
    dispose()
    dispose = () => {}
    onPaste = undefined
    mode = key
    chrome(heading, tab)
    say('')
    if (skeleton && body.firstElementChild?.getAttribute('data-skel') !== key) mount(skeleton())
    body.setAttribute('aria-busy', 'true')
    return seq
  }
  function settle(seq: number) {
    if (live(seq)) body.removeAttribute('aria-busy')
  }

  /** 点击的节点被换掉后焦点会掉回 body：只在焦点丢失时补回到合理位置 */
  function refocus(target: HTMLElement | null | undefined) {
    const active = document.activeElement
    if (!target || !dialog.open) return
    if (active && active !== document.body && active !== dialog && dialog.contains(active)) return
    target.focus({ preventScroll: true })
  }

  function button(parent: HTMLElement, text: string, work: () => Promise<void>, look: Look = '') {
    const node = el('button', text, 'fb-btn' + (look ? ' fb-btn--' + look : ''))
    node.type = 'button'
    node.onclick = () => void run(work)
    parent.append(node)
    return node
  }
  function navButton(text: string, go: () => void, className: string) {
    const node = el('button', text, className)
    node.type = 'button'
    node.onclick = () => {
      if (!busy && !booting) go()
    }
    return node
  }

  function emptyBlock(text: string, label: string, work: () => Promise<void>) {
    const box = el('div', '', 'fb-empty')
    box.append(el('p', text))
    button(box, label, work, 'primary')
    return box
  }
  function failure(text: string, label: string, go: () => void) {
    const box = el('div', '', 'fb-empty')
    box.append(el('p', text), navButton(label, go, 'fb-btn'))
    return box
  }

  // ───────────────────────── 我的反馈：列表 ─────────────────────────

  /** 每页条数 = 列表舞台能整行放下的条数（行高由 CSS 的 --fb-row 定死），2–8 条 */
  function pageSize(stage: HTMLElement) {
    const row = parseFloat(getComputedStyle(stage).getPropertyValue('--fb-row')) || 61
    return Math.max(2, Math.min(8, Math.floor((stage.clientHeight + 1) / row)))
  }

  /** 骨架与真列表共用同一个外壳：工具条 / 舞台 / 分页槽三段定高，替换时几何完全一致 */
  function listShell(skeleton: boolean) {
    const root = el('section', '', skeleton ? 'fb-listview fb-list-skeleton' : 'fb-listview')
    const toolbar = el('div', '', 'fb-list-bar'),
      filters = el('div', '', 'fb-filters')
    filters.setAttribute('role', 'group')
    filters.setAttribute('aria-label', '按状态筛选')
    const chips = FILTERS.map(([key, label]) => {
      const chip = el('button', '', 'fb-filter')
      chip.type = 'button'
      chip.dataset.filter = key
      chip.disabled = skeleton
      chip.setAttribute('aria-pressed', String(key === listState.filter))
      chip.append(el('span', label), el('span', skeleton ? '·' : '0', 'fb-filter-n ui-num'))
      filters.append(chip)
      return chip
    })
    const hint = el('span', '点一条看进度与对话', 'fb-list-hint'),
      refresh = el('button', '刷新', 'fb-mini-btn fb-mini-btn--quiet fb-list-refresh')
    refresh.type = 'button'
    refresh.disabled = skeleton
    toolbar.append(filters, hint, refresh)
    const stage = el('div', '', 'fb-list-stage'),
      pager = el('nav', '', 'fb-pager'),
      prev = el('button', '上一页', 'fb-page-btn'),
      info = el('span', '', 'fb-page-info ui-num'),
      next = el('button', '下一页', 'fb-page-btn')
    pager.setAttribute('aria-label', '翻页')
    prev.type = next.type = 'button'
    prev.disabled = next.disabled = true
    if (skeleton) info.append(el('span', '', 'ui-spin'), el('span', '正在载入'))
    pager.append(prev, info, next)
    root.append(toolbar, stage, pager)
    return { root, chips, refresh, stage, prev, info, next }
  }

  function fillSkeletonRows(stage: HTMLElement) {
    const rows = el('ul', '', 'fb-skel-list')
    rows.setAttribute('aria-hidden', 'true')
    for (let index = 0; index < pageSize(stage); index++) {
      const row = el('li', '', 'fb-skel-row'),
        head = el('span', '', 'fb-skel-head')
      head.append(bar(`${44 + ((index * 17) % 30)}%`), bar('84px', 'fb-skel-pill'))
      row.append(head, bar(`${26 + ((index * 11) % 18)}%`, 'fb-skel-sub'))
      rows.append(row)
    }
    stage.replaceChildren(rows)
  }

  function card(item: Item) {
    const li = el('li'),
      node = el('button', '', 'fb-card')
    node.type = 'button'
    node.dataset.id = item.id
    const head = el('span', '', 'fb-card-head'),
      name = el('b', titleOf(item), 'fb-card-title')
    name.title = titleOf(item)
    head.append(name, pill(item.status))
    const stamp = item.updated_at ?? item.submitted_at
    const sub = [item.kind ?? '', stamp ? '更新于 ' + when(stamp) : ''].filter(Boolean).join(' · ')
    node.append(head, el('small', sub, 'fb-card-sub'))
    node.onclick = () => {
      if (busy || booting) return
      listState.lastId = item.id
      void showDetail(item.id)
    }
    li.append(node)
    return li
  }

  /** 列表：soft = 已在列表里点「刷新」，不挂骨架，旧列表留到新数据到再整块换（几何相同） */
  async function showList(soft = false) {
    const keep = soft && mode === 'list'
    const seq = begin('我的反馈', 'mine', 'list', keep ? undefined : () => {
      const shell = listShell(true)
      shell.root.dataset.skel = 'list'
      return shell.root
    })
    if (!live(seq)) return
    const skeletonStage = body.querySelector<HTMLElement>('.fb-list-skeleton .fb-list-stage')
    if (skeletonStage && !skeletonStage.firstChild) fillSkeletonRows(skeletonStage)
    const refresh = keep ? body.querySelector<HTMLButtonElement>('.fb-list-refresh') : null
    if (refresh) refresh.disabled = true
    try {
      const items = await api<Item[]>('feedback?mine=1')
      if (!live(seq)) return
      renderList(items)
    } catch (error) {
      if (!live(seq)) return
      say(errorText(error), true)
      if (refresh) refresh.disabled = false
      else mount(failure('没能载入我的反馈，请稍后再试。', '重新载入', () => void showList()))
    } finally {
      settle(seq)
    }
  }

  function renderList(items: Item[]) {
    const view = listShell(false)
    mount(view.root)
    const counts: Record<Filter, number> = { all: items.length, open: 0, todo: 0, done: 0 }
    for (const item of items) counts[bucketOf(item.status)] += 1
    const list = el('ul', '', 'fb-list')
    let size = pageSize(view.stage)

    const paint = () => {
      size = pageSize(view.stage)
      const shown = items.filter((item) => listState.filter === 'all' || bucketOf(item.status) === listState.filter)
      const pages = Math.max(1, Math.ceil(shown.length / size))
      listState.page = Math.max(0, Math.min(listState.page, pages - 1))
      for (const chip of view.chips) chip.setAttribute('aria-pressed', String(chip.dataset.filter === listState.filter))
      if (!items.length) {
        view.stage.replaceChildren(
          emptyBlock(
            '还没有提交过反馈。点开新反馈会自动带上当前画面和位置，写一句说明就能提交。',
            '提交第一条反馈',
            () => showForm(),
          ),
        )
      } else if (!shown.length) {
        view.stage.replaceChildren(el('p', '这一类暂时没有反馈。', 'fb-list-none'))
      } else {
        const start = listState.page * size
        list.replaceChildren(...shown.slice(start, start + size).map(card))
        if (list.parentNode !== view.stage) view.stage.replaceChildren(list)
      }
      view.stage.scrollTop = 0
      view.info.textContent = `第 ${listState.page + 1} / ${pages} 页 · 共 ${shown.length} 条`
      view.prev.disabled = listState.page === 0
      view.next.disabled = listState.page >= pages - 1
    }
    const turn = (delta: number, from: HTMLButtonElement, other: HTMLButtonElement) => {
      listState.page += delta
      paint()
      if (from.disabled && !other.disabled) other.focus({ preventScroll: true })
    }

    for (const chip of view.chips) {
      const key = (chip.dataset.filter ?? 'all') as Filter
      chip.lastElementChild!.textContent = String(counts[key])
      chip.onclick = () => {
        if (listState.filter === key) return
        listState.filter = key
        listState.page = 0
        paint()
      }
    }
    view.prev.onclick = () => turn(-1, view.prev, view.next)
    view.next.onclick = () => turn(1, view.next, view.prev)
    view.refresh.onclick = () => {
      if (!busy) void showList(true)
    }
    // 视口变了（转屏 / 拉窗）就按新舞台高度重排，保持当前第一条仍在页内
    const onResize = () => {
      const next = pageSize(view.stage)
      if (next === size) return
      listState.page = Math.floor((listState.page * size) / next)
      paint()
    }
    window.addEventListener('resize', onResize)
    dispose = () => window.removeEventListener('resize', onResize)

    paint()
    const back = listState.lastId
      ? Array.from(view.stage.querySelectorAll<HTMLElement>('.fb-card')).find((node) => node.dataset.id === listState.lastId)
      : undefined
    refocus(back ?? view.chips.find((chip) => chip.getAttribute('aria-pressed') === 'true'))
  }

  // ───────────────────────── 反馈详情 ─────────────────────────

  /** 详情外壳：定高头部（返回 + 标题 + 印签）/ 16:10 概览卡 / 内部滚动的进度对话 / 底部回复与操作 */
  function detailShell(skeleton: boolean) {
    const root = el('section', '', skeleton ? 'fb-detail fb-detail-skeleton' : 'fb-detail'),
      head = el('div', '', 'fb-detail-head'),
      back = navButton('返回列表', () => void showList(), 'fb-back'),
      heading = el('h3', '', 'fb-detail-title'),
      overview = el('div', '', 'fb-overview'),
      frame = el('figure', '', 'fb-shot'),
      feed = el('div', '', 'fb-detail-feed'),
      dock = el('div', '', 'fb-detail-dock')
    head.append(back, heading)
    overview.append(frame)
    feed.append(overview)
    root.append(head, feed, dock)
    return { root, head, back, heading, overview, frame, feed, dock }
  }

  function detailSkeleton() {
    const shell = detailShell(true)
    shell.root.dataset.skel = 'detail'
    shell.heading.append(bar('46%'))
    shell.head.append(bar('104px', 'fb-skel-pill'))
    shell.frame.append(el('span', '', 'ui-spin'))
    const facts = el('div', '', 'fb-skel-facts')
    for (const width of ['36%', '58%', '82%', '64%']) {
      const row = el('span', '', 'fb-skel-fact')
      row.append(bar('2.6em'), bar(width))
      facts.append(row)
    }
    shell.overview.append(facts)
    const feed = el('div', '', 'fb-skel-feed')
    for (const width of ['52%', '68%', '44%']) feed.append(bar(width, 'fb-skel-bubble'))
    shell.feed.append(feed)
    const compose = el('div', '', 'fb-skel-compose'),
      actions = el('div', '', 'fb-skel-actions')
    actions.append(bar('88px', 'fb-skel-btn'), bar('104px', 'fb-skel-btn'))
    shell.dock.append(compose, actions)
    return shell.root
  }

  async function showDetail(id: string) {
    const seq = begin('反馈详情', 'mine', 'detail', detailSkeleton)
    if (!live(seq)) return false
    try {
      const item = await api<Item>('feedback/' + id)
      if (!live(seq)) return false
      renderDetail(seq, item)
      return true
    } catch (error) {
      if (!live(seq)) return false
      say(errorText(error), true)
      mount(failure('没能打开这条反馈，请稍后再试。', '返回列表', () => void showList()))
      return false
    } finally {
      settle(seq)
    }
  }

  function renderDetail(seq: number, first: Item) {
    const id = first.id
    let current = first
    const shell = detailShell(false)
    const status = pill(first.status)
    shell.head.append(status)

    // 概览卡：16:10 视角截图（固定比例盒 + 深墨青底，解码前后 0px 跳变）+ 要点
    if (first.has_view_shot) {
      const link = el('a', '', 'fb-shot-link'),
        image = el('img', '', 'fb-view-shot')
      link.href = `/api/feedback/${id}/view-shot`
      link.target = '_blank'
      link.rel = 'noreferrer'
      image.alt = '反馈时看到的画面'
      image.decoding = 'async'
      image.src = link.href
      link.append(image)
      shell.frame.append(link)
      if (first.view?.target) shell.frame.append(el('span', '＋', 'fb-view-cross'))
    } else {
      shell.frame.classList.add('fb-shot--none')
      shell.frame.append(el('figcaption', '未附画面', 'fb-shot-none'))
    }
    const facts = el('dl', '', 'fb-facts')
    shell.overview.append(facts)

    // 进度与对话：在受控滚动区里全量渲染（时间线在前、照片墙在后，优先露出进度与对话）
    const photoBox = el('section', '', 'fb-feed-photos'),
      photoTitle = el('h4', '', 'fb-section-title'),
      gallery = el('div', '', 'fb-grid fb-grid--view'),
      timeline = el('ol', '', 'fb-timeline fb-chat')
    photoBox.append(photoTitle, gallery)
    shell.feed.append(el('h4', '进度与对话', 'fb-section-title'), timeline, photoBox)

    const actions = el('div', '', 'fb-actions')
    shell.dock.append(actions)

    let factsSig = ''
    const paintFacts = (item: Item) => {
      const [route, text] = splitBody(item.body)
      const pairs: [string, string][] = []
      const fact = (key: string, value: string) => {
        if (value) pairs.push([key, value])
      }
      fact('类型', item.kind ?? '')
      fact('记录编号', item.ban_record_id ?? '')
      if (item.kind !== APPEAL || Math.abs(item.lat) > 1e-4 || Math.abs(item.lon) > 1e-4) {
        fact('位置', `${item.lat.toFixed(5)}, ${item.lon.toFixed(5)}`)
      }
      fact('行走路径', route)
      fact('描述', text)
      const sig = JSON.stringify(pairs)
      if (sig === factsSig) return
      factsSig = sig
      facts.replaceChildren(...pairs.flatMap(([key, value]) => [el('dt', key), el('dd', value)]))
    }

    const photoNodes = new Map<number, HTMLElement>()
    const paintPhotos = (item: Item) => {
      const wanted = new Set(item.photos.map((photo) => photo.n))
      for (const [n, node] of photoNodes) {
        if (wanted.has(n)) continue
        node.remove()
        photoNodes.delete(n)
      }
      for (const photo of item.photos) {
        if (photoNodes.has(photo.n)) continue
        const link = el('a', '', 'fb-photo fb-photo--done'),
          image = el('img')
        link.href = `/api/feedback/${id}/photos/${photo.n}`
        link.target = '_blank'
        link.rel = 'noreferrer'
        link.dataset.n = String(photo.n)
        image.alt = `照片 ${photo.n}`
        image.loading = 'lazy'
        image.decoding = 'async'
        image.src = link.href
        link.append(image)
        const after = Array.from(photoNodes.entries())
          .filter(([n]) => n > photo.n)
          .sort((a, b) => a[0] - b[0])[0]?.[1]
        gallery.insertBefore(link, after ?? null)
        photoNodes.set(photo.n, link)
      }
      photoBox.hidden = !item.photos.length
      photoTitle.textContent = `照片 · ${item.photos.length} 张`
    }

    // 时间线按 key 就地对齐：已有的 <li> 原样保留，只插入新增、替换改动、移除消失的
    const rows = new Map<string, { node: HTMLLIElement; sig: string }>()
    const paintTimeline = (item: Item) => {
      const entries: { key: string; sig: string; make: () => HTMLLIElement }[] = []
      const seen = new Map<string, number>()
      const ordered: (StatusEvent | Message)[] = [...item.events, ...item.messages].sort(
        (left, right) => left.created_at - right.created_at,
      )
      for (const entry of ordered) {
        if ('author_kind' in entry) {
          entries.push({
            key: `m${entry.id}`,
            sig: JSON.stringify([entry.author_kind, entry.author_name, entry.body, entry.created_at]),
            make: () => messageNode(entry),
          })
          continue
        }
        const base = `e${entry.status}@${entry.created_at}`
        const n = seen.get(base) ?? 0
        seen.set(base, n + 1)
        entries.push({
          key: `${base}#${n}`,
          sig: JSON.stringify([entry.message, entry.screenshot_url]),
          make: () => eventNode(entry),
        })
      }
      if (!item.events.length) {
        entries.push({ key: 'none', sig: '', make: () => el('li', '还没有进度记录', 'fb-status--draft fb-timeline-empty') })
      }
      const keep = new Set<string>()
      let cursor: ChildNode | null = timeline.firstChild
      for (const entry of entries) {
        keep.add(entry.key)
        let row = rows.get(entry.key)
        if (row && row.sig !== entry.sig) {
          const fresh = entry.make()
          row.node.replaceWith(fresh)
          if (cursor === row.node) cursor = fresh
          row = { node: fresh, sig: entry.sig }
          rows.set(entry.key, row)
        }
        if (!row) {
          row = { node: entry.make(), sig: entry.sig }
          rows.set(entry.key, row)
        }
        if (row.node === cursor) cursor = cursor.nextSibling
        else timeline.insertBefore(row.node, cursor)
      }
      for (const [key, row] of rows) {
        if (keep.has(key)) continue
        row.node.remove()
        rows.delete(key)
      }
      const steps = Array.from(timeline.children).filter(
        (node) => !node.classList.contains('fb-msg') && !node.classList.contains('fb-timeline-empty'),
      )
      steps.forEach((node, index) => node.classList.toggle('fb-now', index === steps.length - 1))
    }

    let asked = 0,
      shown = 0
    /** 就地刷新：只取最新一次请求的结果，旧请求晚到直接丢 */
    const pull = async (toEnd = false) => {
      const ticket = ++asked
      const latest = await api<Item>('feedback/' + id)
      if (!live(seq) || ticket < shown) return
      shown = ticket
      current = latest
      paint(latest, toEnd)
    }

    const buildCompose = () => {
      const root = el('div', '', 'fb-compose'),
        input = el('textarea'),
        photo = el('input'),
        attach = el('label', '', 'fb-compose-attach'),
        attachText = el('span', '附照片'),
        tools = el('div', '', 'fb-compose-tools')
      input.maxLength = 1000
      input.rows = 2
      input.placeholder = '回复协调人，或补充说明…'
      input.setAttribute('aria-label', '回复内容')
      photo.type = 'file'
      photo.accept = 'image/jpeg,image/png,image/webp'
      photo.setAttribute('aria-label', '回复照片')
      attach.append(photo, attachText)
      photo.onchange = () => {
        attachText.textContent = photo.files?.[0] ? '已选 1 张' : '附照片'
      }
      tools.append(attach)
      const send = button(tools, '发送回复', async () => {
        let message = input.value.trim()
        if (!message) throw Error('请输入回复')
        const attachment = photo.files?.[0]
        if (attachment) {
          const fresh = await api<Item>('feedback/' + id),
            slot = Math.max(0, ...fresh.photos.map((p) => p.n)) + 1
          if (slot > 20) throw Error('照片数量已达上限')
          message += `（照片 #${slot}）`
          if ([...message].length > 1000) throw Error('回复过长')
          const upload = await fetch(`/api/feedback/${id}/photos/${slot}`, { method: 'PUT', body: attachment })
          if (!upload.ok) throw Error('照片上传失败')
        }
        await api(`feedback/${id}/messages`, { body: message })
        input.value = ''
        photo.value = ''
        attachText.textContent = '附照片'
        await pull(true)
      })
      root.append(input, tools)
      return {
        root,
        setPrimary: (primary: boolean) => send.classList.toggle('fb-btn--primary', primary),
      }
    }

    const flyTo = async () => {
      if (getPlayMode() === 'solo') return
      if (current.view) {
        await host.setView(current.view)
        dialog.close()
        return
      }
      const { x, z } = ll2xz(current.lat, current.lon)
      host.fly()
      host.camera.position.set(x, Math.max(host.camera.position.y, 350), z)
      dialog.close()
    }

    // 底部操作：「刷新进度」常驻（节点不换，焦点不丢）；其余按状态变化才重排。全屏只留一枚朱砂主动作
    const refreshBtn = button(actions, '刷新进度', () => pull())
    refreshBtn.classList.add('fb-act-refresh')
    let compose: ReturnType<typeof buildCompose> | undefined
    let dockSig = ''
    const paintDock = (item: Item) => {
      const open = item.status !== 'draft' && !TERMINAL.has(item.status)
      const extra = item.status === 'need_info' ? '补充信息' : item.status === 'draft' ? '继续上传' : ''
      const fly = getPlayMode() === 'tour' && (!!item.view || item.status === 'live')
      const sig = `${open}|${extra}|${fly}|${item.status === 'draft'}`
      if (sig === dockSig) return
      dockSig = sig
      if (open && !compose) {
        compose = buildCompose()
        shell.dock.prepend(compose.root)
      } else if (!open && compose) {
        compose.root.remove()
        compose = undefined
      }
      compose?.setPrimary(!extra)
      while (refreshBtn.nextSibling) refreshBtn.nextSibling.remove()
      if (item.status === 'draft')
        button(
          actions,
          '删除草稿',
          async () => {
            if (!confirm('确定删除草稿和照片？')) return
            const response = await fetch(`/api/feedback/${id}`, { method: 'DELETE' })
            if (!response.ok) throw Error(await jsonError(response))
            await showList()
          },
          'quiet',
        )
      if (fly) button(actions, '飞过去看看', flyTo, !extra && !open ? 'primary' : '')
      if (extra) actions.append(navButton(extra, () => void showForm(current), 'fb-btn fb-btn--primary'))
    }

    const paint = (item: Item, toEnd = false) => {
      const feed = shell.feed
      const follow = toEnd || feed.scrollHeight - feed.scrollTop - feed.clientHeight < 24
      const name = titleOf(item)
      if (shell.heading.textContent !== name) shell.heading.textContent = name
      shell.heading.title = name
      setPill(status, item.status)
      paintFacts(item)
      paintPhotos(item)
      paintTimeline(item)
      paintDock(item)
      // 发送回复后对齐时间线末尾（避免照片墙在下方时滚过头）；本来就在底部才跟到最新
      const last = timeline.lastElementChild
      if (toEnd && last) {
        feed.scrollTop += last.getBoundingClientRect().bottom - feed.getBoundingClientRect().bottom + 8
      } else if (follow) {
        feed.scrollTop = feed.scrollHeight
      }
    }

    paint(first)
    mount(shell.root)
    shell.feed.scrollTop = 0
    refocus(shell.back)

    const refresh = () => {
      if (document.hidden || busy || !live(seq)) return
      void pull().catch(() => {
        /* ignore background refresh errors */
      })
    }
    const timer = setInterval(refresh, 15000)
    document.addEventListener('visibilitychange', refresh)
    dispose = () => {
      clearInterval(timer)
      document.removeEventListener('visibilitychange', refresh)
    }
  }

  // ───────────────────────── 新反馈 / 续传 / 补充 ─────────────────────────

  /** 表单骨架：与一页表单同结构、同几何（截图卡 / 位置条 / 类型签 / 两栏输入 / 提交条） */
  function formSkeleton(legacy: boolean) {
    const root = el('div', '', 'fb-form fb-form--onepage fb-form--skel')
    root.dataset.skel = legacy ? 'form-item' : 'form-new'
    root.setAttribute('aria-hidden', 'true')
    const media = el('div', '', 'fb-media'),
      frame = el('div', '', 'fb-view-frame'),
      main = el('div', '', 'fb-media-main'),
      tools = el('div', '', 'fb-skel-tools')
    tools.append(bar('46px', 'fb-skel-btn'), bar('46px', 'fb-skel-btn'), bar('46px', 'fb-skel-btn'))
    main.append(bar('58%'), tools)
    frame.append(el('span', '', 'ui-spin'))
    media.append(frame, main)
    root.append(media)
    if (!legacy) {
      root.append(el('div', '', 'fb-skel-loc'))
      const chips = el('div', '', 'fb-chips')
      for (const width of ['72px', '112px', '72px', '72px', '72px', '48px']) chips.append(bar(width, 'fb-skel-chip'))
      root.append(chips)
    }
    const fields = el('div', '', 'fb-fields')
    if (!legacy) {
      const name = el('div', '', 'fb-field')
      name.append(bar('2.6em'), el('span', '', 'fb-skel-input'))
      fields.append(name)
    }
    const describe = el('div', '', 'fb-field fb-field--grow')
    describe.append(bar('5em'), el('span', '', 'fb-skel-input fb-skel-area'))
    fields.append(describe)
    const submit = el('div', '', 'fb-submit'),
      count = el('span', '', 'fb-skel-count')
    count.append(el('span', '', 'ui-spin'), el('span', '正在准备画面与位置'))
    submit.append(count, bar('112px', 'fb-skel-btn fb-skel-send'))
    root.append(fields, submit)
    return root
  }

  async function showForm(item?: Item) {
    const supplement = item?.status === 'need_info'
    const key: ViewKey = item ? 'form-item' : 'form-new'
    const seq = begin(supplement ? '补充信息' : item ? '继续上传' : '反馈', item ? '' : 'new', key, () =>
      formSkeleton(!!item),
    )
    if (!live(seq)) return
    try {
      await buildForm(seq, item, supplement)
    } catch (error) {
      if (!live(seq)) return
      say(errorText(error), true)
      mount(failure('表单没能打开，请稍后再试。', '重试', () => void showForm(item)))
    } finally {
      settle(seq)
    }
  }

  async function buildForm(seq: number, item: Item | undefined, supplement: boolean) {
    const formEl = el('form', '', item ? 'fb-form fb-form--legacy' : 'fb-form fb-form--onepage')

    let id = item?.id
    let draftSignature = ''
    let mediaResetSeq = 0
    let captureFailed = false
    let selection: Capture | undefined
    if (!item && !banId) {
      if (captured) {
        selection = captured
        captured = undefined
        initialCaptureAttempted = false
        initialCaptureFailed = false
      } else if (initialCaptureAttempted) {
        captureFailed = initialCaptureFailed
        initialCaptureAttempted = false
        initialCaptureFailed = false
      } else if (canCapture) {
        try {
          selection = await host.captureView()
        } catch {
          captureFailed = true
          // 切回新反馈时自动取景失败不阻断表单，按类型在界面提示
        }
        if (!live(seq)) return
      }
    }
    let useDefaultShot = !!selection
    let viewShotUploaded = false
    let defaultPhotoUploaded = false
    let formDisposed = false
    let activePos = pickDefaultPosition(host, selection?.view)
    let location = item ? { lat: item.lat, lon: item.lon } : xz2ll(activePos.x, activePos.z)
    let mapApi: MapApi | undefined
    let locSummary = item ? '' : describeLocation(host, activePos.x, activePos.z, selection?.view, mapApi)

    const recentBanId = !item ? (banId?.trim() || readRecentBanId()) : ''
    const kind = el('div', '', 'fb-chips'),
      name = el('input'),
      banRecordInput = el('input'),
      appealReasonWrap = el('div', '', 'fb-appeal-reasons'),
      description = el('textarea')
    let describeField: HTMLElement | undefined
    let banRecordField: HTMLElement | undefined

    const chosenKind = () =>
      item?.kind ?? (kind.querySelector('input:checked') as HTMLInputElement | null)?.value ?? kinds[0]
    let syncSummary = () => {}

    // —— 1. 截图区域（一页模式为紧凑横卡，续传/补充沿用视角预览） ——
    const mediaCard = el('section', '', 'fb-media')
    mediaCard.hidden = !!banId && !item && !selection
    const previewWrap = el('figure', '', 'fb-view-frame'),
      previewImg = el('img', '', 'fb-view-shot'),
      previewCross = el('span', '＋', 'fb-view-cross')
    previewImg.alt = '反馈问题截图'
    previewWrap.append(previewImg, previewCross)

    const mediaMain = el('div', '', 'fb-media-main'),
      mediaHead = el('div', '', 'fb-media-head'),
      mediaTitle = el('strong', '当前游戏画面', 'fb-media-title'),
      mediaMeta = el('span', '默认附图，可直接提交', 'fb-media-meta'),
      mediaActions = el('div', '', 'fb-media-actions'),
      retakeBtn = el('button', '重拍', 'fb-mini-btn'),
      replaceBtn = el('button', '更换', 'fb-mini-btn'),
      removeBtn = el('button', '移除', 'fb-mini-btn fb-mini-btn--quiet'),
      captureNowBtn = el('button', '截取当前画面', 'fb-mini-btn'),
      pickBtn = el('button', '选择图片', 'fb-mini-btn')
    retakeBtn.type = replaceBtn.type = removeBtn.type = captureNowBtn.type = pickBtn.type = 'button'
    mediaHead.append(mediaTitle, mediaMeta)
    mediaActions.append(retakeBtn, replaceBtn, removeBtn)

    const pickerHost = el('div', '', 'fb-media-picker')
    mediaMain.append(mediaHead, mediaActions, pickerHost)
    mediaCard.append(previewWrap, mediaMain)
    formEl.append(mediaCard)

    // —— 2. 自动位置摘要条（仅新反馈且非封禁申诉） ——
    const locBar = el('div', '', 'fb-loc'),
      locLeft = el('div', '', 'fb-loc-main'),
      locTag = el('span', '当前位置', 'fb-loc-tag'),
      locName = el('strong', '', 'fb-loc-name'),
      locCoords = el('span', '', 'fb-loc-coords ui-num')
    locLeft.append(locTag, locName)
    locBar.append(locLeft, locCoords)
    locBar.hidden = !!banId
    if (!item) formEl.append(locBar)

    const updateLocationDisplay = () => {
      if (item) return
      const view = selection?.view
      locSummary = describeLocation(host, activePos.x, activePos.z, view, mapApi)
      locName.textContent = locSummary
      locName.title = locSummary
      const headingText = view ? ` · 朝向 ${Math.round(view.heading)}°` : ''
      locCoords.textContent = `${location.lat.toFixed(5)}, ${location.lon.toFixed(5)}${headingText}`
    }
    updateLocationDisplay()

    if (!item) {
      void ensureMap().then((apiResult) => {
        if (!apiResult || formDisposed) return
        mapApi = apiResult
        updateLocationDisplay()
      })
    }

    // —— 3. 类型、标题与文字描述（描述框吃掉剩余高度：一页刚好填满，不溢出也不留空洞） ——
    if (!item) {
      const what = el('div', '', 'fb-what')
      kind.setAttribute('role', 'radiogroup')
      kind.setAttribute('aria-label', '问题类型')
      const visibleKinds = banId || recentBanId ? kinds : kinds.filter((value) => value !== APPEAL)
      visibleKinds.forEach((value, i) => {
        const chip = el('label', '', 'fb-chip'),
          radio = el('input')
        radio.type = 'radio'
        radio.name = 'fb-kind'
        radio.value = value
        radio.checked = banId ? value === APPEAL : i === 0
        radio.onchange = () => syncSummary()
        chip.append(radio, el('span', value))
        kind.append(chip)
      })
      what.append(kind)

      const fields = el('div', '', 'fb-fields')
      const field = (label: string, control: HTMLElement, grow = false) => {
        const wrapper = el('label', '', grow ? 'fb-field fb-field--grow' : 'fb-field')
        wrapper.append(el('span', label), control)
        fields.append(wrapper)
        return wrapper
      }
      name.maxLength = 40
      name.placeholder = '一句话说明，例如：逍遥楼屋顶颜色不对'
      field('标题', name)

      banRecordInput.type = 'text'
      banRecordInput.maxLength = 64
      banRecordInput.placeholder = '自动带入或粘贴记录编号（可选）'
      banRecordInput.setAttribute('data-field', 'ban-record-id')
      if (recentBanId) banRecordInput.value = recentBanId
      banRecordField = field('记录编号（可选）', banRecordInput)
      banRecordField.hidden = !banId

      appealReasonWrap.setAttribute('role', 'group')
      appealReasonWrap.setAttribute('aria-label', '常见情况快捷填写')
      for (const reasonText of appealReasons) {
        const chipBtn = el('button', reasonText, 'fb-reason-chip')
        chipBtn.type = 'button'
        chipBtn.onclick = () => {
          const cur = description.value.trim()
          if (!cur) description.value = reasonText + '：'
          else if (!cur.includes(reasonText)) description.value = `${reasonText}；${cur}`
          description.focus()
        }
        appealReasonWrap.append(chipBtn)
      }
      appealReasonWrap.hidden = !banId
      fields.append(appealReasonWrap)

      description.maxLength = 1400
      description.rows = 2
      if (banId) name.value = APPEAL
      description.placeholder = '补充细节（可选，不填标题也会自动按位置命名）'
      describeField = field('描述（可选）', description, true)
      what.append(fields)
      formEl.append(what)
    } else if (supplement) {
      const what = el('div', '', 'fb-fields fb-fields--grow')
      const wrapper = el('label', '', 'fb-field fb-field--grow')
      description.required = true
      description.maxLength = 1000
      description.rows = 2
      description.placeholder = '按处理意见补充信息（最多 1000 字）'
      wrapper.append(el('span', '补充内容'), description)
      what.append(wrapper)
      formEl.append(what)
    }

    // —— 4. 底部提交栏（贴底，位置不随上面内容变化） ——
    const footer = el('div', '', 'fb-submit'),
      count = el('span', '', 'fb-count'),
      send = el('button', supplement ? '提交补充' : '提交反馈', 'fb-btn fb-btn--primary')
    send.type = 'submit'
    footer.append(count, send)
    formEl.append(footer)

    let shotUrl = ''
    const clearShotUrl = () => {
      if (shotUrl) {
        URL.revokeObjectURL(shotUrl)
        shotUrl = ''
      }
    }

    let photoCount = item?.photos.length ?? 0
    const picker = photoPicker(
      pickerHost,
      item?.photos.map((photo) => photo.n) ?? [],
      (message) => say(message, true),
      () => id,
      run,
      (n) => {
        photoCount = n
        syncSummary()
      },
      item && cameraSupported()
        ? async () => {
            const scroll = body.scrollTop
            dialog.remove()
            dialog.removeAttribute('open')
            document.exitPointerLock?.()
            try {
              return await shootFeedbackPhoto()
            } catch (error) {
              say(errorText(error), true)
              return null
            } finally {
              document.body.append(dialog)
              dialog.showModal()
              body.scrollTop = scroll
            }
          }
        : undefined,
      { compact: !item },
    )

    const paintMedia = () => {
      clearShotUrl()
      if (item) {
        mediaCard.classList.toggle('fb-media--empty', !item.has_view_shot && !selection)
        if (selection) {
          shotUrl = URL.createObjectURL(selection.shot)
          previewImg.src = shotUrl
          previewWrap.hidden = false
          previewCross.hidden = !selection.view.target
          mediaTitle.textContent = '已重新取景'
          mediaMeta.textContent = `${selection.view.lat.toFixed(5)}, ${selection.view.lon.toFixed(5)}`
        } else if (item.has_view_shot) {
          previewImg.src = `/api/feedback/${item.id}/view-shot`
          previewWrap.hidden = false
          previewCross.hidden = !item.view?.target
          mediaTitle.textContent = '当前反馈画面'
          mediaMeta.textContent = item.view
            ? `${item.view.lat.toFixed(5)}, ${item.view.lon.toFixed(5)}`
            : '保留原画面'
        } else {
          previewImg.removeAttribute('src')
          previewWrap.hidden = true
          mediaTitle.textContent = '附加照片'
          mediaMeta.textContent = photoCount ? `已附 ${photoCount} 张` : '可直接添加照片'
        }
        mediaActions.replaceChildren(...(canCapture ? [retakeBtn] : []))
        return
      }

      const presentation = describeFeedbackMedia({
        kind: chosenKind(),
        hasItem: false,
        hasSelection: !!selection,
        useDefaultShot,
        photoCount,
        canCapture,
        captureFailed,
      })
      mediaCard.hidden = false
      mediaCard.classList.toggle('fb-media--empty', presentation.mode === 'empty' || presentation.mode === 'appeal-empty')
      mediaCard.classList.toggle('fb-media--custom', presentation.mode === 'photos')
      mediaTitle.textContent = presentation.title
      mediaMeta.textContent = presentation.meta
      replaceBtn.textContent = presentation.replaceLabel

      if (presentation.mode === 'default-shot' && selection) {
        shotUrl = URL.createObjectURL(selection.shot)
        previewImg.src = shotUrl
        previewWrap.hidden = false
        previewCross.hidden = !selection.view.target
        mediaActions.replaceChildren(
          ...(presentation.showRetake ? [retakeBtn] : []),
          replaceBtn,
          removeBtn,
        )
        return
      }

      previewWrap.hidden = true
      previewImg.removeAttribute('src')
      if (presentation.mode === 'photos') {
        mediaActions.replaceChildren(
          ...(presentation.showCaptureNow ? [captureNowBtn] : []),
          ...(presentation.showRetake ? [retakeBtn] : []),
          replaceBtn,
          removeBtn,
        )
        return
      }

      mediaActions.replaceChildren(
        ...(presentation.showCaptureNow ? [captureNowBtn] : []),
        pickBtn,
      )
    }

    syncSummary = () => {
      const current = chosenKind()
      const bug = photosOptional(current)
      paintMedia()
      if (!item) {
        const isAppeal = current === APPEAL
        if (banRecordField) banRecordField.hidden = !isAppeal
        appealReasonWrap.hidden = !isAppeal
        locBar.hidden = isAppeal
        if (isAppeal) {
          if (!name.value.trim()) name.value = APPEAL
          if (!banRecordInput.value.trim() && recentBanId) banRecordInput.value = recentBanId
          name.placeholder = '封禁申诉'
          description.placeholder = '请说明当时正在做什么、网络或画面情况'
          description.required = true
          describeField!.querySelector('span')!.textContent = '申诉说明（必填）'
        } else {
          if (name.value.trim() === APPEAL) name.value = ''
          name.placeholder = bug
            ? '一句话说明，例如：骑车过桥时卡住了'
            : '一句话说明，例如：逍遥楼屋顶颜色不对'
          description.placeholder = bug
            ? '发生了什么、如何触发、使用的是电脑还是手机？'
            : '补充细节（可选，不填标题也会自动按位置命名）'
          description.required = bug
          describeField!.querySelector('span')!.textContent = bug ? '描述（必填）' : '描述（可选）'
        }
      }

      const presentation = describeFeedbackMedia({
        kind: current,
        hasItem: !!item,
        supplement,
        itemHasViewShot: !!item?.has_view_shot,
        hasSelection: !!selection,
        useDefaultShot,
        photoCount,
        canCapture,
        captureFailed,
      })
      count.textContent = presentation.countText
      count.classList.toggle('fb-count--empty', presentation.countEmpty)
    }

    const startAim = () => {
      dialog.remove()
      dialog.removeAttribute('open')
      const aimBar = el('aside', '', 'fb-aim-bar'),
        take = el('button', '截取'),
        cancel = el('button', '取消')
      aimBar.append('移动到要反馈的位置，对准物体后点“截取”', take, cancel)
      document.body.append(aimBar)
      const restore = () => {
        aimBar.remove()
        document.exitPointerLock?.()
        document.body.append(dialog)
        dialog.showModal()
        retakeBtn.focus()
      }
      cancel.onclick = restore
      take.onclick = async () => {
        take.disabled = cancel.disabled = true
        try {
          selection = await host.captureView()
          captureFailed = false
          useDefaultShot = true
          viewShotUploaded = false
          defaultPhotoUploaded = false
          activePos = pickDefaultPosition(host, selection.view)
          location = xz2ll(activePos.x, activePos.z)
          updateLocationDisplay()
          say('')
          syncSummary()
        } catch (error) {
          captureFailed = true
          say(errorText(error), true)
          syncSummary()
        } finally {
          restore()
        }
      }
    }

    retakeBtn.onclick = () => {
      if (!busy && canCapture) startAim()
    }
    replaceBtn.onclick = () => {
      if (!busy) picker.open()
    }
    pickBtn.onclick = () => {
      if (!busy) picker.open()
    }
    removeBtn.onclick = () => {
      if (busy) return
      useDefaultShot = false
      mediaResetSeq += 1
      picker.clear()
      syncSummary()
    }
    captureNowBtn.onclick = () =>
      void run(async () => {
        if (!canCapture) throw Error('当前无法截取游戏画面')
        try {
          selection = await host.captureView()
          captureFailed = false
        } catch (error) {
          captureFailed = true
          syncSummary()
          throw error
        }
        useDefaultShot = true
        viewShotUploaded = false
        defaultPhotoUploaded = false
        activePos = pickDefaultPosition(host, selection.view)
        location = xz2ll(activePos.x, activePos.z)
        updateLocationDisplay()
        syncSummary()
      })

    if (!item) {
      mediaCard.ondragover = (event) => {
        event.preventDefault()
        if (!busy) mediaCard.classList.add('fb-media--over')
      }
      mediaCard.ondragleave = () => mediaCard.classList.remove('fb-media--over')
      mediaCard.ondrop = (event) => {
        event.preventDefault()
        mediaCard.classList.remove('fb-media--over')
        if (busy) return
        const files = event.dataTransfer?.files
        if (files?.length) picker.add(Array.from(files))
      }
    }

    syncSummary()
    mount(formEl)
    onPaste = (files) => {
      if (!busy) picker.add(files)
    }
    dispose = () => {
      formDisposed = true
      clearShotUrl()
      picker.dispose()
    }

    formEl.onsubmit = (event) => {
      event.preventDefault()
      void run(async () => {
        const current = chosenKind()
        const appeal = current === APPEAL
        const optional = photosOptional(current)
        const text = (item && !supplement ? item.body ?? '' : description.value).trim()
        const recordIdVal = appeal ? banRecordInput.value.trim() : ''
        const check = validateFeedbackSubmit({
          kind: current,
          hasItem: !!item,
          supplement,
          itemHasViewShot: !!item?.has_view_shot,
          hasSelection: !!selection,
          useDefaultShot,
          photoCount: picker.count(),
          canCapture,
          captureFailed,
          bodyText: text,
          banRecordId: recordIdVal,
        })
        if (!check.ok) throw Error(check.error)

        const fallbackName = truncateChars(`${current} · ${locSummary || '当前位置'}`, 40)
        const resolvedTitle =
          name.value.trim() || (text ? truncateChars(text.replace(/\s+/g, ' '), 40) : fallbackName)

        let skippedDefaultShot = false
        send.textContent = '正在提交…'
        try {
          if (check.needsAutoCapture && !selection) {
            if (!canCapture) throw Error('请先截取游戏画面')
            try {
              selection = await host.captureView()
              captureFailed = false
              viewShotUploaded = false
              defaultPhotoUploaded = false
              activePos = pickDefaultPosition(host, selection.view)
              location = xz2ll(activePos.x, activePos.z)
              updateLocationDisplay()
            } catch {
              captureFailed = true
              syncSummary()
              throw Error('请先截取游戏画面')
            }
          }
          const safeLoc = appeal ? xz2ll(0, 0) : safeFeedbackLocation(location)
          const nextSignature = !item
            ? JSON.stringify({
                current,
                resolvedTitle,
                text,
                recordIdVal,
                useDefaultShot,
                mediaResetSeq,
                lat: safeLoc.lat,
                lon: safeLoc.lon,
                view: appeal ? null : selection?.view ?? null,
              })
            : ''
          if (!item && id && draftSignature && draftSignature !== nextSignature) {
            const deleted = await fetch(`/api/feedback/${id}`, { method: 'DELETE' })
            if (!deleted.ok && deleted.status !== 404) throw Error(await jsonError(deleted))
            id = undefined
            draftSignature = ''
            viewShotUploaded = false
            defaultPhotoUploaded = false
            picker.resetDone()
          }
          if (!id) {
            if (!optional && !selection) throw Error('请先截取游戏画面')
            id = (
              await api<{ id: string }>(
                'feedback',
                buildFeedbackDraftPayload({
                  kind: current,
                  title: resolvedTitle,
                  body: text,
                  location: safeLoc,
                  view: selection?.view ?? null,
                  banRecordId: recordIdVal,
                }),
              )
            ).id
            draftSignature = nextSignature
          }

          const defaultShotOptionalFallback = !item && optional && !appeal && picker.count() === 0
          const shouldUploadViewShot = shouldUploadFeedbackViewShot({
            kind: current,
            hasSelection: !!selection,
            useDefaultShot,
            photoCount: picker.count(),
            viewShotUploaded,
          })
          if (shouldUploadViewShot && selection) {
            try {
              const response = await fetch(`/api/feedback/${id}/view-shot`, {
                method: 'PUT',
                headers: {
                  'Content-Type': 'image/jpeg',
                  'X-Feedback-View': JSON.stringify(selection.view).replace(
                    /[^\x20-\x7e]/g,
                    (char) => '\\u' + char.charCodeAt(0).toString(16).padStart(4, '0'),
                  ),
                },
                body: selection.shot,
              })
              if (!response.ok) throw Error(await jsonError(response))
              viewShotUploaded = true
            } catch (error) {
              if (!defaultShotOptionalFallback) throw error
              skippedDefaultShot = true
            }
          }

          if (picker.count() > 0) {
            await picker.upload(id)
          } else if (
            !skippedDefaultShot &&
            shouldUploadDefaultShotPhoto({
              hasItem: !!item,
              kind: current,
              hasSelection: !!selection,
              useDefaultShot,
              photoCount: picker.count(),
              defaultPhotoUploaded,
            }) &&
            selection
          ) {
            try {
              const uploadDefault = await fetch(`/api/feedback/${id}/photos/1`, {
                method: 'PUT',
                headers: {
                  'Content-Type': 'image/jpeg',
                  'X-Photo-Meta': encodeURIComponent(JSON.stringify({})),
                },
                body: selection.shot,
              })
              if (!uploadDefault.ok) throw Error(await jsonError(uploadDefault))
              defaultPhotoUploaded = true
            } catch (error) {
              if (!defaultShotOptionalFallback) throw error
              skippedDefaultShot = true
            }
          }

          await api(`feedback/${id}/${supplement ? 'supplement' : 'submit'}`, { body: text })
          if (!supplement) record('funnel', { step: 'feedbackSuccess' })
        } finally {
          send.textContent = supplement ? '提交补充' : '提交反馈'
        }
        // 新提交的一条排在列表最前：回列表时从第一页、全部看起
        listState.filter = 'all'
        listState.page = 0
        listState.lastId = id
        if (!(await showDetail(id)) || closed) return
        say(
          appeal
            ? '申诉已提交，我们会尽快核实并在进度中回复。'
            : skippedDefaultShot
              ? '已提交（默认截图上传失败，已自动改为无图提交）。'
              : '已提交，我们会尽快处理。进度会显示在这里。',
        )
      })
    }
  }

  // ───────────────────────── 未登录 / 启动 ─────────────────────────

  function showLogin() {
    begin('反馈', '', 'login')
    tabs.classList.add('fb-tabs--off')
    mount(
      emptyBlock(
        '发现哪里建得不像、位置不对或遇到问题？登录后点开反馈即可自动带上当前画面和位置，一键提交。',
        '登录 / 注册',
        async () => {
          dialog.close()
          document.querySelector<HTMLButtonElement>('.account-entry')?.click()
        },
      ),
    )
    body.removeAttribute('aria-busy')
  }

  async function boot() {
    booting = true
    const seq = begin(
      initialId ? '反馈详情' : '反馈',
      initialId ? 'mine' : 'new',
      initialId ? 'detail' : 'form-new',
      initialId ? detailSkeleton : () => formSkeleton(false),
    )
    try {
      const me = await fetch('/api/me')
      if (!live(seq)) return
      booting = false
      if (me.status === 401) {
        showLogin()
        return
      }
      if (!me.ok) throw Error('账号暂时不可用')
      if (initialId) await showDetail(initialId)
      else await showForm()
    } catch (error) {
      booting = false
      if (!live(seq)) return
      say(errorText(error), true)
      mount(failure('暂时连不上反馈服务，请稍后再试。', '重试', () => void boot()))
      settle(seq)
    }
  }

  // 骨架先挂好再 showModal：第一帧就是终态尺寸 + 同几何占位；只做纯透明度淡入，不做位移
  const started = boot()
  dialog.showModal()
  requestAnimationFrame(() => dialog.classList.add('fb-open'))
  await started
}
