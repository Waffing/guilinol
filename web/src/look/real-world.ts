// 真实世界（桂林）：本机真实时间 + 实时天气（服务端统一拉取：小米 / 气象局 / 天气网）。
//
// 设计：
//  - 桂林真实时间只依赖 Asia/Shanghai 时区（UTC+8）与本机时钟，离线可用；「1 游戏小时 : 1 现实分钟」是
//    全服的确定性映射，真实时间模式则把时辰拨到桂林墙上钟点的小时（0..24），让晴雨与光照跟随现实。
//  - 天气源全部由服务端拉取（server/weather.mjs）：小米天气为主、中国气象局为辅、中国天气网兜底。
//    浏览器只请求 `/api/weather`，由服务端按「小米 → 气象局 → 天气网」组合，缺字段互相补齐。
//    **不使用任何境外源**：Open-Meteo 在国内 TLS 直接超时，wttr.in 属第三方且慢。
//  - 纯函数（guilinHour / textToWeather / parseWeatherApi）可直接单测，无副作用。

import type {Weather} from './time'

/** 桂林坐标（服务端按站号 57957 / 城市码 101300501 取数）。 */
export const GUILIN = {latitude: 25.27, longitude: 110.29, timezone: 'Asia/Shanghai', station: '57957'} as const


/** 缓存 10 分钟（实况本身 5–10 分钟一更）。 */
const CACHE_MS = 10 * 60_000
/** 请求超时，卡住就放弃，不阻塞渲染。 */
const FETCH_MS = 6_000
/** 失败后退避：30 秒内不再重试。 */
const FAIL_BACKOFF_MS = 30_000

export interface RealWeather {
  /** clear / mist / rain。 */
  category: Weather
  /** 中国气象局的天气代码（dayCode / nightCode），无则为 null。 */
  code: number | null
  /** 原始中文天气文本（如「多云」「雾转阴」），界面优先用这个。 */
  text: string | null
  /** 逐日预报的白天/夜间文本。缓存里两段都留着，读取时按当前小时再选一次。 */
  dayText: string | null
  nightText: string | null
  /** 对应 dayText / nightText 的天气代码。 */
  dayCode: number | null
  nightCode: number | null
  temp: number | null
  humidity: number | null
  /** 风速，km/h（接口给 m/s，这里换算）。 */
  wind: number | null
  /** 风向：气象学「来向」角度（0=北，90=东，顺时针）。 */
  windDir: number | null
  /** 当前降水量，mm（无降水为 0）。 */
  precip: number | null
  /** 数据时间（中国气象局给的「2026/12/03 20:55」）。 */
  observed: string | null
  /** 数据来源（只在内部与测试里用，界面不展示）。 */
  source: 'xiaomi' | 'cma' | 'weather.com.cn' | 'stale'
  /** 未来两小时逐分钟降水量（mm/h），用来让雨势随现实变化；没有分钟级数据时为 null。 */
  rainNext: number[] | null
  /** rainNext[0] 对应的时刻（ISO）。 */
  rainNextAt: string | null
  /** 这份数据是什么时候取到的（本地毫秒），用来推算当前落在 rainNext 的哪一分钟。 */
  fetchedAt: number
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

/**
 * 中文天气文本 → 游戏三态。雨雪雷、阵性降水 → rain；雾霾沙尘 → mist；其余（晴/多云/阴）→ clear。
 * 有降水量时一律按 rain 处理，避免「小雨」被预报文本写成「阴」时漏判。
 */
export function textToWeather(text: string | null | undefined, precip: number | null = null): Weather {
  if (precip !== null && Number.isFinite(precip) && precip > 0) return 'rain'
  const value = (text ?? '').trim()
  if (!value) return 'clear'
  if (/雨|雪|雷|冰雹|冻雨|阵水/.test(value)) return 'rain'
  if (/雾|霾|沙|尘|烟|浮尘|扬沙|强浓/.test(value)) return 'mist'
  return 'clear'
}

/** 气象风向（来向角度）→ 中文方位，用于状态栏与场景说明。 */
export function windLabel(deg: number | null): string {
  if (deg === null || !Number.isFinite(deg)) return ''
  const dirs = ['北','东北','东','东南','南','西南','西','西北']
  return dirs[Math.round(((deg % 360) + 360) % 360 / 45) % 8] + '风'
}

/**
 * 从分钟级曲线里取「此刻」的降水量（mm/h）。
 * 曲线按分钟步进，取相邻两点线性插值，雨势就不会一分钟一跳。
 */
export function precipAt(weather: RealWeather | null, now = Date.now()): number | null {
  if (!weather) return null
  const series = weather.rainNext
  if (!Array.isArray(series) || !series.length) return weather.precip
  const start = weather.rainNextAt ? Date.parse(weather.rainNextAt) : NaN
  const base = Number.isFinite(start) ? start : weather.fetchedAt
  const minutes = (now - base) / 60_000
  if (!Number.isFinite(minutes) || minutes < 0) return series[0]
  const index = Math.floor(minutes)
  if (index >= series.length - 1) return series[series.length - 1]
  const frac = minutes - index
  const a = series[index], b = series[index + 1] ?? a
  return a + (b - a) * frac
}

/** 自家源站的天气接口：服务端按「小米 → 气象局 → 天气网」组合后统一返回。 */
export const WEATHER_API_URL = '/api/weather'
/** 区县聚合接口：一次给出桂林 17 个区县的实况。 */
export const ZONES_API_URL = '/api/weather/zones'

/** 一个区县的实况（服务端已把 17 个区县聚合好）。 */
export interface ZoneWeather {
  /** 中国天气网区县码，如 101300502。 */
  code: string
  name: string
  category: Weather
  text: string | null
  temp: number | null
  humidity: number | null
  /** 风速 km/h。 */
  wind: number | null
  windDir: number | null
  precip: number | null
  observed: string | null
  /** 这次没取到、沿用了上一次的值（或干脆没数据）。 */
  stale: boolean
}

/** 世界坐标里的区县锚点（只收世界 manifest 里确实存在地标的区）。 */
export interface DistrictAnchor {
  code: string
  name: string
  x: number
  z: number
}

/**
 * 有可靠地标的三个区：独秀峰（秀峰）、叠彩山·明月峰（叠彩）、南溪山小学（象山）。
 * 七星/雁山等区在世界里没有可信锚点，**不猜坐标**——没有锚点的区域一律用市级天气。
 */
export const DISTRICT_ANCHORS: readonly DistrictAnchor[] = [
  {code: '101300502', name: '秀峰区', x: -513, z: -679},
  {code: '101300515', name: '叠彩区', x: -111, z: -1463},
  {code: '101300516', name: '象山区', x: -1969, z: 2331},
]
/** 跨区滞回：新区的距离要赢过旧区 40 米才改判，站在边界上不会来回抖。 */
export const DISTRICT_HYSTERESIS_M = 40
/** 锚点覆盖半径：只把锚点周边视作该区（约等于区中心的活动范围）；再远就回落到市级天气。 */
export const DISTRICT_RANGE_M = 2000

/**
 * 按玩家世界坐标选最近的区县。
 * 超过锚点覆盖半径、或坐标无效 → null（调用方用市级 101300501 天气）。
 * prevCode 传入当前所在区，40 米内仍判给旧区，避免边界抖动。
 */
export function pickDistrict(x: number, z: number, prevCode: string | null = null): DistrictAnchor | null {
  if (!Number.isFinite(x) || !Number.isFinite(z)) return null
  const distance = (anchor: DistrictAnchor) => Math.hypot(x - anchor.x, z - anchor.z)
  let best: DistrictAnchor | null = null
  let bestDistance = Infinity
  for (const anchor of DISTRICT_ANCHORS) {
    const d = distance(anchor)
    if (d < bestDistance) { best = anchor; bestDistance = d }
  }
  if (!best || bestDistance > DISTRICT_RANGE_M) return null
  if (prevCode && prevCode !== best.code) {
    const prev = DISTRICT_ANCHORS.find(anchor => anchor.code === prevCode)
    if (prev && distance(prev) <= bestDistance + DISTRICT_HYSTERESIS_M) return prev
  }
  return best
}

const num = (v: unknown): number | null => typeof v === 'number' && Number.isFinite(v) ? v : null
const str = (v: unknown): string | null => typeof v === 'string' && v.trim() ? v.trim() : null

/**
 * 按当前小时从昼夜两段里选文本/代码，并重算分类。
 * 缓存里存的是 dayText/nightText（服务端也是），所以 06:00 / 18:00 一过就切换，
 * 不会把上一时段的选择沿用满 10 分钟。
 */
export function resolveDaypart(weather: RealWeather, hour = guilinHour()): RealWeather {
  if (weather.dayText === null && weather.nightText === null) return weather
  const day = hour >= 6 && hour < 18
  const text = (day ? weather.dayText : weather.nightText) ?? weather.dayText ?? weather.nightText ?? weather.text
  const code = (day ? weather.dayCode : weather.nightCode) ?? weather.dayCode ?? weather.nightCode ?? weather.code
  return {...weather, text, code, category: textToWeather(text, weather.precip)}
}

/** 解析源站返回；字段不合规时返回 null，调用方保留上一次结果。 */
export function parseWeatherApi(payload: unknown, hour = guilinHour()): RealWeather | null {
  if (!payload || typeof payload !== 'object') return null
  const src = payload as Partial<RealWeather> & {stale?: unknown}
  const temp = num(src.temp)
  const text = str(src.text)
  if (temp === null && text === null) return null
  const category = src.category === 'rain' || src.category === 'mist' || src.category === 'clear'
    ? src.category : textToWeather(text, num(src.precip))
  const weather: RealWeather = {
    category,
    code: num(src.code),
    text,
    dayText: str(src.dayText),
    nightText: str(src.nightText),
    dayCode: num(src.dayCode),
    nightCode: num(src.nightCode),
    temp,
    humidity: num(src.humidity),
    wind: num(src.wind),
    windDir: num(src.windDir),
    precip: num(src.precip),
    observed: str(src.observed),
    rainNext: Array.isArray(src.rainNext) ? (src.rainNext as unknown[]).map(Number).filter((v) => Number.isFinite(v)) : null,
    rainNextAt: str(src.rainNextAt),
    fetchedAt: Date.now(),
    source: src.stale ? 'stale'
      : src.source === 'xiaomi' ? 'xiaomi'
        : src.source === 'weather.com.cn' ? 'weather.com.cn' : 'cma',
  }
  return resolveDaypart(weather, hour)
}

/**
 * 取一次桂林实时天气：只打自家 `/api/weather`（服务端统一拉取并组合三个源），失败用上一次结果（标 stale）。
 * 带 10 分钟缓存 + 30 秒失败退避（无论有没有缓存都退避）—— 这个函数可以放心地每秒调用。
 */
export function createGuilinWeather(fetchFn: typeof fetch = fetch, clock: () => number = Date.now) {
  let cached: RealWeather | null = null
  let cachedAt = -Infinity
  let lastTry = -Infinity
  let inFlight: Promise<RealWeather | null> | null = null
  /** 上次刷新失败：缓存里的旧数据必须一直按 stale 返回，不能假装新鲜。 */
  let lastStale = false

  const get = async (url: string) => {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), FETCH_MS)
    try {
      const response = await fetchFn(url, {signal: controller.signal, cache: 'no-store'})
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      return await response.json()
    } finally { clearTimeout(timer) }
  }

  const stale = (hour: number) => cached ? {...resolveDaypart(cached, hour), source: 'stale' as const} : null

  const refresh = async (hour: number): Promise<RealWeather | null> => {
    // 统一由服务端拉取（小米为主、气象局为辅、天气网兜底），前端只认自家接口。
    try {
      const viaOrigin = parseWeatherApi(await get(WEATHER_API_URL), hour)
      if (viaOrigin) {
        cached = viaOrigin
        cachedAt = clock()
        lastStale = false
        return resolveDaypart(viaOrigin, hour)
      }
    } catch { /* 服务端暂时不可用 → 用上一次结果 */ }
    lastStale = true
    return stale(hour)
  }

  return {
    /** 当前天气；到缓存期就返回缓存，否则触发一次刷新。 */
    async get(): Promise<RealWeather | null> {
      const now = clock()
      const hour = guilinHour(new Date(now))
      if (cached && !lastStale && now - cachedAt < CACHE_MS) return resolveDaypart(cached, hour)
      if (inFlight) return inFlight
      // 退避期内不再请求：有缓存返回缓存（标 stale），没有就 null。
      if (now - lastTry < FAIL_BACKOFF_MS) return lastStale ? stale(hour) : null
      lastTry = now
      inFlight = refresh(hour).finally(() => { inFlight = null })
      return inFlight
    },
  }
}

/**
 * 解析 `/api/weather/zones`：只收字段齐全（code + temp）的区县，
 * 没有数据的区县（服务端 temp=null）直接跳过 —— 调用方保留市级天气。
 */
export function parseZonesApi(payload: unknown): ZoneWeather[] {
  const raw = payload && typeof payload === 'object' ? (payload as {zones?: unknown}).zones : null
  if (!Array.isArray(raw)) return []
  const zones: ZoneWeather[] = []
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const zone = item as Record<string, unknown>
    const code = str(zone.code)
    const temp = num(zone.temp)
    if (!code || temp === null) continue
    const text = str(zone.text)
    const category: Weather = zone.category === 'rain' || zone.category === 'mist' || zone.category === 'clear'
      ? zone.category
      : textToWeather(text, num(zone.precip))
    zones.push({
      code, name: str(zone.name) ?? code, category, text, temp,
      humidity: num(zone.humidity), wind: num(zone.wind), windDir: num(zone.windDir),
      precip: num(zone.precip), observed: str(zone.observed), stale: zone.stale === true,
    })
  }
  return zones
}

/**
 * 拉一次区县聚合。失败返回空数组（界面继续用市级天气），不抛错、不阻塞渲染。
 * 调用方自己按 10 分钟缓存，别每帧打。
 */
export async function fetchZones(fetchFn: typeof fetch = fetch): Promise<ZoneWeather[]> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), FETCH_MS)
  try {
    const response = await fetchFn(ZONES_API_URL, {signal: controller.signal, cache: 'no-store'})
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
    return parseZonesApi(await response.json())
  } catch {
    return []
  } finally { clearTimeout(timer) }
}
