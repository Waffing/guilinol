// 真实世界（桂林）：本机真实时间 + 实时天气（Open-Meteo，免 key / CORS）。
//
// 设计：
//  - 桂林真实时间只依赖 Asia/Shanghai 时区（UTC+8）与本机时钟，离线可用；「1 游戏小时 : 1 现实分钟」是
//    全服的确定性映射，真实时间模式则把时辰拨到桂林墙上钟点的小时（0..24），让晴雨与光照跟随现实。
//  - 实时天气走 Open-Meteo：免 key、CORS `*`，WMO weather_code → 游戏三态 clear/mist/rain；失败回退
//    wttr.in，再失败就保留上一次结果。数据本身 15 分钟更新，缓存 10 分钟、失败退避，不频繁轮询。
//  - 纯函数（guilinHourOf / wmoToWeather / wttrToWeather / parseOpenMeteo）可直接单测，无副作用。

import type {Weather} from './time'

/** 桂林坐标（Open-Meteo 用的是最近格点，返回里的 lat/lon 会略有偏差）。 */
export const GUILIN = {latitude: 25.27, longitude: 110.29, timezone: 'Asia/Shanghai'} as const

/** Open-Meteo 当前天气请求（CORS 开放，免 key）。加 &language=zh 也不会返回中文，故用代码映射。 */
export const OPEN_METEO_URL = `https://api.open-meteo.com/v1/forecast?latitude=${GUILIN.latitude}&longitude=${GUILIN.longitude}`
  + '&current=temperature_2m,relative_humidity_2m,apparent_temperature,is_day,precipitation,weather_code,wind_speed_10m,wind_direction_10m'
  + '&timezone=Asia%2FShanghai'

/** wttr.in 兜底（第三方封装，无 SLA，仅做备胎）。 */
export const WTTR_URL = `https://wttr.in/${GUILIN.latitude},${GUILIN.longitude}?format=j1`

/** 缓存 10 分钟（Open-Meteo 数据 15 分钟一更）。 */
const CACHE_MS = 10 * 60_000
/** 请求超时，卡住就放弃，不阻塞渲染。 */
const FETCH_MS = 6_000
/** 失败后退避：30 秒内不再重试。 */
const FAIL_BACKOFF_MS = 30_000

export interface RealWeather {
  /** clear / mist / rain。 */
  category: Weather
  /** WMO 代码（wttr.in 兜底时为 null）。 */
  code: number | null
  temp: number | null
  humidity: number | null
  /** 10m 风速，km/h。 */
  wind: number | null
  /** 风向：气象学「来向」角度（0=北，90=东，顺时针）。 */
  windDir: number | null
  /** 当前降水量，mm/h（无降水为 0）。 */
  precip: number | null
  /** 数据时间（Open-Meteo 给的是桂林当地时间 ISO 字符串）。 */
  observed: string | null
  /** 数据来源，用于界面署名。 */
  source: 'open-meteo' | 'wttr.in' | 'stale'
}

/**
 * 桂林墙上钟点 → 0..24 的小时（含分钟小数）。
 * 用 Intl 的 Asia/Shanghai 时区，避免浏览器系统时区不是+8时把本机 hour 当成桂林时间。
 * 无 Intl / 老浏览器的兜底：把 UTC 毫秒加 8 小时再取小时。
 */
export function guilinHour(date = new Date()): number {
  let h = 13.5, m = 0
  try {
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: GUILIN.timezone, hour: '2-digit', minute: '2-digit', hour12: false,
    }).formatToParts(date)
    for (const part of parts) {
      if (part.type === 'hour') h = Number(part.value)
      else if (part.type === 'minute') m = Number(part.value)
    }
  } catch {
    // 兜底：UTC+8，显式处理跨日。
    const shifted = new Date(date.getTime() + 8 * 3600_000)
    h = shifted.getUTCHours(); m = shifted.getUTCMinutes()
  }
  const hour = Number.isFinite(h) ? h : 13.5
  const minute = Number.isFinite(m) ? m : 0
  return (hour % 24) + minute / 60
}

/** WMO weather_code → 游戏三态。雾/毛毛雨→mist；雨/雪/雷暴→rain；其余→clear。 */
export function wmoToWeather(code: number): Weather {
  if (!Number.isFinite(code)) return 'clear'
  if (code === 45 || code === 48 || (code >= 51 && code <= 57)) return 'mist'
  if ((code >= 61 && code <= 67) || (code >= 71 && code <= 77) ||
      (code >= 80 && code <= 86) || (code >= 95 && code <= 99)) return 'rain'
  return 'clear'
}

/** WMO 代码 → 中文短标签（界面可选用）。 */
const WMO_LABEL: [number[], string][] = [
  [[0], '晴'], [[1, 2], '多云'], [[3], '阴'], [[45, 48], '雾'],
  [[51, 53, 55, 56, 57], '毛毛雨'], [[61, 63, 65], '雨'], [[66, 67], '冻雨'],
  [[71, 73, 75, 77], '雪'], [[80, 81, 82], '阵雨'], [[85, 86], '阵雪'], [[95, 96, 97, 99], '雷暴'],
]
export function wmoLabel(code: number | null): string {
  if (code === null || !Number.isFinite(code)) return '—'
  for (const [codes, label] of WMO_LABEL) if (codes.includes(code)) return label
  return '—'
}

/** 气象风向（来向角度）→ 中文方位，用于状态栏与场景说明。 */
export function windLabel(deg: number | null): string {
  if (deg === null || !Number.isFinite(deg)) return ''
  const dirs = ['北','东北','东','东南','南','西南','西','西北']
  return dirs[Math.round(((deg % 360) + 360) % 360 / 45) % 8] + '风'
}

/** wttr.in 自己的 code（非 WMO）+ 英文描述 → 三态。 */
export function wttrToWeather(code: number, desc = ''): Weather {
  if (code === 143 || code === 149 || code === 248) return 'mist'
  const text = desc.toLowerCase()
  if (/rain|drizzle|shower|snow|thunder|ice|sleet/.test(text)) return 'rain'
  if (/fog|mist|haze|cloud|overcast/.test(text)) return 'mist'
  return 'clear'
}

interface OpenMeteoResponse {
  current?: {
    temperature_2m?: number; relative_humidity_2m?: number; apparent_temperature?: number
    is_day?: number; precipitation?: number; weather_code?: number
    wind_speed_10m?: number; wind_direction_10m?: number; time?: string
  }
}

/** 严格解析 Open-Meteo 响应；字段缺失或类型不对时返回 null（交由调用方走兜底）。 */
export function parseOpenMeteo(payload: unknown): RealWeather | null {
  if (!payload || typeof payload !== 'object') return null
  const current = (payload as OpenMeteoResponse).current
  if (!current || typeof current !== 'object') return null
  const code = typeof current.weather_code === 'number' && Number.isFinite(current.weather_code)
    ? current.weather_code : null
  if (code === null) return null
  const num = (v: unknown): number | null => typeof v === 'number' && Number.isFinite(v) ? v : null
  return {
    category: wmoToWeather(code), code,
    temp: num(current.temperature_2m), humidity: num(current.relative_humidity_2m),
    wind: num(current.wind_speed_10m), windDir: num(current.wind_direction_10m),
    precip: num(current.precipitation),
    observed: typeof current.time === 'string' ? current.time : null,
    source: 'open-meteo',
  }
}

interface WttrResponse {
  current_condition?: Array<{
    weatherCode?: string; weatherDesc?: Array<{value?: string}>
    temp_C?: string; humidity?: string; windspeedKmph?: string; winddirDegree?: string; localObsDateTime?: string
  }>
}

/** 解析 wttr.in 的 j1 JSON（Content-Type 是 text/plain，但 r.json() 仍能解析）。 */
export function parseWttr(payload: unknown): RealWeather | null {
  if (!payload || typeof payload !== 'object') return null
  const first = (payload as WttrResponse).current_condition?.[0]
  if (!first) return null
  const code = Number(first.weatherCode)
  const desc = first.weatherDesc?.[0]?.value ?? ''
  const num = (v: unknown): number | null => { const n = Number(v); return Number.isFinite(n) ? n : null }
  return {
    category: wttrToWeather(Number.isFinite(code) ? code : 0, desc),
    code: null, temp: num(first.temp_C), humidity: num(first.humidity), wind: num(first.windspeedKmph),
    windDir: num(first.winddirDegree), precip: null,
    observed: typeof first.localObsDateTime === 'string' ? first.localObsDateTime : null,
    source: 'wttr.in',
  }
}

/**
 * 取一次桂林实时天气：Open-Meteo 优先，失败退 wttr.in，再失败返回上一次结果（标 source:'stale'）。
 * 带 10 分钟缓存 + 30 秒失败退避 —— 这个函数可以放心地每秒调用。
 */
export function createGuilinWeather(fetchFn: typeof fetch = fetch) {
  let cached: RealWeather | null = null
  let lastTry = -Infinity
  let inFlight: Promise<RealWeather | null> | null = null

  const refresh = async (): Promise<RealWeather | null> => {
    // 用注入的 fetchFn 临时替换全局 fetch 并不安全；把 fetchFn 传给内部请求函数。
    const get = async (url: string) => {
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), FETCH_MS)
      try {
        const response = await fetchFn(url, {signal: controller.signal, cache: 'no-store'})
        if (!response.ok) throw new Error(`HTTP ${response.status}`)
        return await response.json()
      } finally { clearTimeout(timer) }
    }
    try {
      const primary = parseOpenMeteo(await get(OPEN_METEO_URL))
      if (primary) return primary
    } catch { /* 走兜底 */ }
    try {
      const fallback = parseWttr(await get(WTTR_URL))
      if (fallback) return fallback
    } catch { /* 保留上次结果 */ }
    return cached ? {...cached, source: 'stale'} : null
  }

  return {
    /** 当前天气；到缓存期就返回缓存，否则触发一次刷新。 */
    async get(): Promise<RealWeather | null> {
      const now = Date.now()
      if (cached && now - lastTry < CACHE_MS) return cached
      if (now - lastTry < FAIL_BACKOFF_MS && !cached) return null
      if (inFlight) return inFlight
      inFlight = refresh().then(result => {
        lastTry = Date.now()
        if (result && result.source !== 'stale') { cached = result; return cached }
        // 两源都挂：返回带 stale 标记的上次结果，让界面能显示「缓存/过期」。
        return result
      }).finally(() => { inFlight = null })
      return inFlight
    },
    /** 当前已缓存结果（同步，不触发请求）。 */
    peek(): RealWeather | null { return cached },
    /** 强制下一帧重新请求（设置面板手动刷新用）。 */
    invalidate(): void { lastTry = -Infinity },
  }
}

export type GuilinWeather = ReturnType<typeof createGuilinWeather>
