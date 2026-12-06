import template from './liuzhou.html?raw'
import './liuzhou.css'

const archive = 'https://nn.bhsq.top/api/liuzhou/'
const mib = 1024 ** 2
const missing = '—'
const metrics = {
  online_count: { unit: '人', stats: 'online_count' },
  aoi_cells: { unit: '格', stats: 'aoi_cells' },
  db_active_sessions: { unit: '个', stats: 'active_sessions' },
} as const

type Metric = keyof typeof metrics
type Range = { key: string; ms: number; label: string }
type DrawChart = (points: { t: Date; v: number }[], format: (value: number | null) => string, gap: number) => HTMLElement
type Counts = Partial<Record<Metric | 'db_users' | 'db_saves' | 'db_size_bytes' | 'wal_size_bytes' | 'ts_ms' | 'latency_ms' | 'uptime_sec', number | null>>
interface Sample extends Counts {
  stale?: boolean
  api_ok?: boolean
  build_version?: string
  journal_mode?: string
  mod_region?: string
  tms_enabled?: boolean
  world_chat_locked?: boolean
}
interface Overview {
  current: Sample | null
  collector_enabled?: boolean
  poll_interval_sec?: number
  health?: { status?: string }
  velocity?: { '5m'?: { available?: boolean; delta_online?: number | null } }
}
interface History {
  points: Counts[]
  raw_count?: number
  stats?: Partial<Record<string, { max?: number | null }>>
}

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
const digits = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 1 })
const number = (v: unknown) => finite(v) ? digits.format(v) : missing
const size = (v: unknown) => finite(v) ? number(v / mib) + ' MiB' : missing
const flag = (v: unknown, on: string, off: string) => typeof v === 'boolean' ? (v ? on : off) : missing
const stamp = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
})

async function read<T>(path: string, signal: AbortSignal): Promise<T> {
  const response = await fetch(archive + path, { signal, credentials: 'omit', referrerPolicy: 'no-referrer', cache: 'no-store' })
  if (!response.ok) throw new Error(String(response.status))
  return response.json()
}

export function mountLiuzhou(host: HTMLElement, range: Range, drawChart: DrawChart) {
  host.innerHTML = template
  const fields = new Map(Array.from(host.querySelectorAll<HTMLElement>('[data-value]'), node => [node.dataset.value!, node]))
  const write = (key: string, text: string) => { fields.get(key)!.textContent = text }
  const live = host.querySelector<HTMLElement>('.lz-live')!
  const bar = host.querySelector<HTMLElement>('.lz-storage-bar i')!
  const trend = host.querySelector<HTMLElement>('.lz-trend')!
  const select = host.querySelector<HTMLSelectElement>('select')!
  let history: History | null = null
  let historyFailed = false
  let pollMs = 30_000
  let timer = 0
  let active: AbortController | null = null
  let disposed = false

  function status(text: string, tone: string) {
    write('status', text)
    live.dataset.tone = tone
  }

  function showOverview(data: Overview) {
    if (!data || !('current' in data)) throw new Error('Invalid overview')
    if (finite(data.poll_interval_sec)) pollMs = Math.max(10, data.poll_interval_sec) * 1000
    const sample = data.current ?? {}
    if (data.collector_enabled === false) status('采集已暂停', 'warning')
    else if (!data.current) status('尚无采样', 'pending')
    else if (sample.stale || sample.api_ok === false || data.health?.status === 'offline') status('采样已过期或异常', 'warning')
    else if (sample.api_ok === true) status('采样正常', 'live')
    else status('状态未知', 'pending')

    write('online', number(sample.online_count))
    write('users', number(sample.db_users))
    write('saves', number(sample.db_saves))
    write('cells', number(sample.aoi_cells))
    write('sessions', number(sample.db_active_sessions))
    const change = data.velocity?.['5m']
    write('change', change?.available && finite(change.delta_online)
      ? '较 5 分钟前 ' + (change.delta_online > 0 ? '+' : '') + number(change.delta_online) + ' 人' : '')
    const time = fields.get('sample') as HTMLTimeElement
    const date = finite(sample.ts_ms) ? new Date(sample.ts_ms) : null
    if (date && finite(+date)) {
      time.dateTime = date.toISOString()
      time.textContent = '采样于 ' + stamp.format(date) + '（北京时间）'
    } else {
      time.removeAttribute('datetime')
      time.textContent = '暂无采样时间'
    }

    const db = sample.db_size_bytes, wal = sample.wal_size_bytes
    const total = finite(db) && finite(wal) ? db + wal : null
    write('totalSize', total === null ? missing : number(total / mib))
    write('dbSize', size(db))
    write('walSize', size(wal))
    bar.hidden = !total
    if (total && finite(db)) bar.style.width = Math.min(100, 100 * db / total) + '%'
    write('journal', sample.journal_mode?.toUpperCase() || missing)
    write('uptime', finite(sample.uptime_sec) ? Math.floor(sample.uptime_sec / 3600) + ' 小时 ' + Math.floor(sample.uptime_sec % 3600 / 60) + ' 分' : missing)
    write('build', sample.build_version || missing)
    write('latency', finite(sample.latency_ms) ? number(sample.latency_ms) + ' ms' : missing)
    write('region', sample.mod_region || missing)
    write('moderation', flag(sample.tms_enabled, '已开启', '已关闭'))
    write('chat', flag(sample.world_chat_locked, '已锁定', '开放中'))
  }

  function showChart() {
    if (!history) return
    const key = select.value as Metric
    const { unit, stats } = metrics[key]
    const points = history.points.flatMap(p => {
      const value = p?.[key]
      return finite(p?.ts_ms) && finite(value) ? [{ t: new Date(p.ts_ms), v: value }] : []
    }).sort((a, b) => +a.t - +b.t)
    if (!points.length) {
      trend.textContent = '当前范围没有有效样本'
      write('history', range.label)
      write('peak', '')
      return
    }
    // 每个下采样点可能汇总多个采样周期，按原始样本数判断断档。
    const perPoint = finite(history.raw_count) ? Math.ceil(history.raw_count / history.points.length) : 1
    const gap = pollMs * Math.max(1, perPoint)
    trend.replaceChildren(drawChart(points, n => number(n) + ' ' + unit, gap))
    write('history', historyFailed ? '历史更新失败 · 显示上次采样' : range.label + ' · ' + number(history.raw_count) + ' 次采样')
    const peak = history.stats?.[stats]?.max
    write('peak', finite(peak) ? '区间峰值 ' + number(peak) + ' ' + unit : '')
  }

  async function refresh() {
    if (disposed || active || document.hidden) return
    window.clearTimeout(timer)
    const request = new AbortController()
    active = request
    const timeout = window.setTimeout(() => request.abort(), 15_000)
    const params = new URLSearchParams({ range: range.key, max_points: '180' })
    // 采集站没有 90d 预设，用它支持的自定义时间窗对齐后台的 90 天选项。
    if (range.key === '90d') {
      const end = Date.now()
      params.set('range', 'custom')
      params.set('start_ms', String(end - range.ms))
      params.set('end_ms', String(end))
    }
    try {
      await Promise.all([
        read<Overview>('overview', request.signal).then(data => {
          if (!disposed) showOverview(data)
        }).catch(() => {
          if (!disposed) status('概况更新失败', 'warning')
        }),
        read<History>('history?' + params, request.signal).then(data => {
          if (disposed) return
          if (!Array.isArray(data?.points)) throw new Error('Invalid history')
          history = data
          historyFailed = false
          showChart()
        }).catch(() => {
          if (disposed) return
          historyFailed = true
          if (!history) trend.textContent = '暂时无法读取历史采样'
          write('history', history ? '历史更新失败 · 显示上次采样' : '可使用页首刷新重试')
        }),
      ])
    } finally {
      window.clearTimeout(timeout)
      active = null
      if (!disposed) timer = window.setTimeout(refresh, pollMs)
    }
  }

  select.addEventListener('change', showChart)
  document.addEventListener('visibilitychange', refresh)
  void refresh()
  return () => {
    disposed = true
    active?.abort()
    window.clearTimeout(timer)
    document.removeEventListener('visibilitychange', refresh)
  }
}
