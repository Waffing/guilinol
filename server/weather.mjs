// 桂林实时天气：**小米天气为主，中国气象局为辅，中国天气网兜底**，全部由服务端统一拉取。
//
// 为什么都在服务端：
//  - 小米天气（weatherapi.market.xiaomi.com）不发 CORS 头，浏览器拿不到；且靠固定 appKey/sign。
//  - 中国天气网（d1.weather.com.cn）只有 HTTP，且必须带 Referer —— HTTPS 页面直连会被混合内容拦。
//  - 中国气象局（weather.cma.cn）虽然可以浏览器直连，但统一走服务端只有一个出口，便于缓存与降级。
//
// 组合策略：小米 → 气象局 → 天气网，按顺序取**主**源；其余源只用来补缺失字段（比如小米不给降水量）。
// 三个都挂时返回上一次缓存并标 stale，不把接口打成 500。

const STATION = '57957'                       // 中国气象局站号：57957 = 桂林
const CITY_CODE = '101300501'                 // 中国天气网 / 小米的城市码：桂林
const CMA_NOW = `https://weather.cma.cn/api/now/${STATION}`
const CMA_DAILY = `https://weather.cma.cn/api/weather/${STATION}`
const WCN_NOW = `http://d1.weather.com.cn/sk_2d/${CITY_CODE}.html`
const WCN_DAILY = `http://d1.weather.com.cn/dingzhi/${CITY_CODE}.html`
/** 小米天气：locationKey 用中国天气网的城市码。 */
const xiaomiUrl = (ts) => 'https://weatherapi.market.xiaomi.com/wtr-v3/weather/all'
  + '?latitude=25.27&longitude=110.29&locationKey=weathercn%3A' + CITY_CODE + '&days=2'
  + '&appKey=weather20151024&sign=zUFJoAR2ZVrDy1vF3D07&isGlobal=false&locale=zh_cn'
  + `&ts=${ts}`

const CACHE_MS = 10 * 60_000
/** 单个上游源的超时：5 秒 < 客户端 6 秒，三源并行时整体不会越过浏览器截止时间。 */
const FETCH_MS = 5_000
/** 刷新失败后的退避：30 秒内不再重复打三个源，直接返回缓存（标 stale）或 null。 */
const FAIL_BACKOFF_MS = 30_000
/** 中国天气网的接口要求带 Referer，否则 403。 */
const WCN_HEADERS = {'referer': 'http://www.weather.com.cn/', 'user-agent': 'Mozilla/5.0 glol-weather'}

/**
 * 桂林 17 个区县的中国天气网城市码（市级 101300501 = 桂林）。
 * 区县之间天气确实不同（同一时刻资源 18.3℃ 雾、恭城 22.4℃ 多云），所以按玩家所在区县取数。
 */
export const GUILIN_ZONES = [
  {code: '101300502', name: '秀峰区'},
  {code: '101300503', name: '龙胜县'},
  {code: '101300504', name: '永福县'},
  {code: '101300505', name: '临桂区'},
  {code: '101300506', name: '兴安县'},
  {code: '101300507', name: '灵川县'},
  {code: '101300508', name: '全州县'},
  {code: '101300509', name: '灌阳县'},
  {code: '101300510', name: '阳朔县'},
  {code: '101300511', name: '恭城县'},
  {code: '101300512', name: '平乐县'},
  {code: '101300513', name: '荔浦市'},
  {code: '101300514', name: '资源县'},
  {code: '101300515', name: '叠彩区'},
  {code: '101300516', name: '象山区'},
  {code: '101300517', name: '七星区'},
  {code: '101300518', name: '雁山区'},
]
/** 区县聚合时同时在飞的请求上限：一次 17 个全打出去会被源站限流，这里最多 5 个。 */
const ZONE_CONCURRENCY = 5

/** 小米/中国天气网的天气代码 → 中文（中国天气网标准代码表）。 */
const CODE_TEXT = {
  0: '晴', 1: '多云', 2: '阴', 3: '阵雨', 4: '雷阵雨', 5: '雷阵雨伴有冰雹', 6: '雨夹雪',
  7: '小雨', 8: '中雨', 9: '大雨', 10: '暴雨', 11: '大暴雨', 12: '特大暴雨',
  13: '阵雪', 14: '小雪', 15: '中雪', 16: '大雪', 17: '暴雪', 18: '雾', 19: '冻雨',
  20: '沙尘暴', 21: '小到中雨', 22: '中到大雨', 23: '大到暴雨', 24: '暴雨到大暴雨',
  25: '大暴雨到特大暴雨', 26: '小到中雪', 27: '中到大雪', 28: '大到暴雪',
  29: '浮尘', 30: '扬沙', 31: '强沙尘暴', 53: '霾', 99: '无',
}

/** 中文天气文本 → 游戏三态：雨雪雷→rain，雾霾沙尘烟→mist，其余 clear。 */
export function textToCategory(text, precip = null) {
  if (typeof precip === 'number' && Number.isFinite(precip) && precip > 0) return 'rain'
  const value = typeof text === 'string' ? text.trim() : ''
  if (!value) return 'clear'
  if (/雨|雪|雷|冰雹|冻雨/.test(value)) return 'rain'
  if (/雾|霾|烟|浮尘|扬沙|沙|尘/.test(value)) return 'mist'
  return 'clear'
}

const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null)
const str = (v) => (typeof v === 'string' && v.trim() ? v.trim() : null)

/**
 * 读数 → 数字。null / undefined / 空字符串一律视为**缺失**（返回 null），
 * 绝不落到 Number() 的 0 —— 否则「没给温度」会变成 0℃，「没给天气」会变成晴。
 */
const toNumber = (v) => {
  if (v === null || v === undefined) return null
  if (typeof v === 'string' && !v.trim()) return null
  const value = Number(v)
  return Number.isFinite(value) ? value : null
}

/** 06:00–18:00 算白天，其余算夜间（桂林当地时间）。 */
const isDayHour = (hour) => hour >= 6 && hour < 18

/** 按小时从昼夜两段里选文本/代码；缺一段就退另一段。 */
function daypart(weather, hour) {
  const day = isDayHour(hour)
  const text = (day ? weather.dayText : weather.nightText) ?? weather.dayText ?? weather.nightText ?? null
  const code = (day ? weather.dayCode : weather.nightCode) ?? weather.dayCode ?? weather.nightCode ?? null
  return {text, code}
}

/**
 * 出接口/读缓存前按当前小时重算昼夜文本与分类。
 * 缓存里同时存 dayText/nightText（以及各自 code），所以 06:00 / 18:00 边界一到就切换，
 * 不会把刷新时选定的时段沿用满 10 分钟。
 */
export function applyHour(weather, hour) {
  if (!weather) return null
  if (weather.dayText == null && weather.nightText == null) return weather
  const {text, code} = daypart(weather, hour)
  const resolved = text ?? weather.text ?? null
  return {
    ...weather,
    text: resolved,
    code: code ?? weather.code ?? null,
    category: textToCategory(resolved, typeof weather.precip === 'number' ? weather.precip : null),
  }
}

/**
 * 中国气象局的逐日接口在不同部署下会给出三种形状：裸数组、`{daily:[...]}`、
 * `{data:{daily:[...]}}`（`data` 本身是数组时也认）。统一取第一条。
 */
export function firstDaily(payload) {
  if (Array.isArray(payload)) return payload[0] ?? null
  if (!payload || typeof payload !== 'object') return null
  if (Array.isArray(payload.daily)) return payload.daily[0] ?? null
  const data = payload.data
  if (Array.isArray(data)) return data[0] ?? null
  if (data && typeof data === 'object' && Array.isArray(data.daily)) return data.daily[0] ?? null
  return null
}

/** 小米天气：current + forecastDaily[0]。最新（约 5 分钟一更），字段最全。 */
export function normalizeXiaomi(payload, hour = 12) {
  const current = payload && typeof payload === 'object' ? payload.current : null
  if (!current || typeof current !== 'object') return null
  // 读数先过 toNumber：null / '' 是「缺失」，不是 0。
  const temp = toNumber(current.temperature?.value)
  if (temp === null) return null
  const code = toNumber(current.weather)
  const currentText = code === null ? null : CODE_TEXT[code] ?? null
  const forecast = payload.forecastDaily?.weather?.value
  const daily = Array.isArray(forecast) ? forecast[0] : null
  const fromCode = toNumber(daily?.from)
  const toCode = toNumber(daily?.to)
  // 实况代码优先（此刻看到的就是它）；没有实况代码时用逐日的白天 from / 夜间 to。
  const dayText = currentText ?? (fromCode === null ? null : CODE_TEXT[fromCode] ?? null)
  const nightText = currentText ?? (toCode === null ? null : CODE_TEXT[toCode] ?? null)
  // 连天气状态都没有的响应是不完整的：交给下一个源，别当成「晴」。
  if (!dayText && !nightText) return null
  const dayCode = code ?? fromCode
  const nightCode = code ?? toCode
  const {text, code: resolvedCode} = daypart({dayText, nightText, dayCode, nightCode}, hour)
  const windSpeed = toNumber(current.wind?.speed?.value)
  const windDir = toNumber(current.wind?.direction?.value)
  // 分钟级降水：120 个点，逐分钟 mm/h（小米/彩云口径）。用来让雨势随现实变化，而不是一个静态值。
  const minute = payload.minutely && payload.minutely.precipitation ? payload.minutely.precipitation : null
  const series = Array.isArray(minute?.value)
    ? minute.value.map(toNumber).filter((v) => v !== null && v >= 0).slice(0, 120)
    : []
  return {
    source: 'xiaomi',
    rainNext: series.length ? series : null,
    rainNextAt: str(minute?.pubTime) || str(current.pubTime) || null,
    category: textToCategory(text),
    text,
    code: resolvedCode,
    dayText, nightText, dayCode, nightCode,
    temp,
    humidity: toNumber(current.humidity?.value),
    wind: windSpeed === null ? null : Math.round(windSpeed),
    windDir,
    precip: null,
    observed: str(current.pubTime) || null,
  }
}

/** 中国气象局：实况 + 逐日。官方数据，但没有降水量以外的分钟级。 */
export function normalizeCma(nowPayload, dailyPayload, hour = 12) {
  const data = nowPayload && typeof nowPayload === 'object' ? nowPayload.data : null
  const current = data && typeof data === 'object' ? data.now : null
  if (!current || typeof current !== 'object') return null
  // 逐日可能是裸数组 / {daily:[...]} / {data:{daily:[...]}}，统一取第一条。
  const daily = firstDaily(dailyPayload)
  const dayText = str(daily?.dayText)
  const nightText = str(daily?.nightText)
  const dayCode = toNumber(daily?.dayCode)
  const nightCode = toNumber(daily?.nightCode)
  const precip = num(current.precipitation)
  const temp = num(current.temperature)
  if (temp === null) return null
  const {text, code} = daypart({dayText, nightText, dayCode, nightCode}, hour)
  // 只有温度、没有昼夜预报文本的响应是不完整的（否则会被归成「晴」），交给下一个源；
  // 实况降水量 > 0 时至少能确定在下雨，按 rain 收下。
  if (text === null && !(precip !== null && precip > 0)) return null
  const speed = num(current.windSpeed)
  return {
    source: 'cma',
    category: textToCategory(text, precip),
    text,
    code,
    dayText, nightText, dayCode, nightCode,
    temp,
    humidity: num(current.humidity),
    wind: speed === null ? null : Math.round(speed * 3.6),
    windDir: num(current.windDirectionDegree),
    precip,
    observed: str(data.lastUpdate) || null,
  }
}

/**
 * 中国天气网：`sk_2d` 是 `var dataSK={...}`、`dingzhi` 是 `var cityDZ…={...}`，
 * 都不是纯 JSON，得先截出花括号内容。
 */
export function parseWcnScript(body) {
  if (typeof body !== 'string') return null
  const match = /=\s*(\{[\s\S]*\})\s*;?\s*(?:var\s|$)/.exec(body)
  const raw = match ? match[1] : null
  if (!raw) return null
  try { return JSON.parse(raw) } catch { return null }
}

export function normalizeWcn(nowBody, dailyBody, hour = 12) {
  const now = parseWcnScript(nowBody)
  if (!now || typeof now !== 'object') return null
  const temp = Number(now.temp)
  if (!Number.isFinite(temp)) return null
  const daily = parseWcnScript(dailyBody)?.weatherinfo ?? null
  const text = str(now.weather) ?? str(daily?.weather) ?? null
  const wind = Number.parseFloat(String(now.wse ?? '').replace(/[^\d.]/g, ''))
  return {
    source: 'weather.com.cn',
    category: textToCategory(text, Number(now.rain) || null),
    text,
    code: null,
    temp,
    humidity: Number.parseFloat(String(now.sd ?? '')) || null,
    wind: Number.isFinite(wind) ? Math.round(wind) : null,
    windDir: null,
    precip: Number.isFinite(Number(now.rain)) ? Number(now.rain) : null,
    observed: str(now.time) ? `${str(now.time)}` : null,
  }
}

/** 用后备源补齐主源缺失的字段（主源已有的值不覆盖）。 */
export function mergeWeather(primary, ...fallbacks) {
  if (!primary) return null
  const out = {...primary}
  for (const fb of fallbacks) {
    if (!fb) continue
    for (const [key, value] of Object.entries(fb)) {
      if (key === 'source') continue
      if (out[key] === null || out[key] === undefined || out[key] === '') out[key] = value
    }
  }
  return out
}

/**
 * 区县实况（`sk_2d/{code}.html`，仍是 `var dataSK={...}`）。
 * 与市级不同，区县接口把风速放在 `wse`（如 `9km/h`），`WS` 只有「2级」；优先取 wse，取不到再退 WS。
 */
export function normalizeZone(body, meta) {
  const now = parseWcnScript(body)
  if (!now || typeof now !== 'object') return null
  const temp = Number(now.temp)
  if (!Number.isFinite(temp)) return null
  const number = (value) => {
    if (value === null || value === undefined) return null
    const n = Number.parseFloat(String(value).replace(/[^\d.-]/g, ''))
    return Number.isFinite(n) ? n : null
  }
  const wind = number(now.wse) ?? number(now.WS)
  const precip = number(now.rain)
  const text = str(now.weather)
  return {
    code: meta.code,
    name: meta.name,
    category: textToCategory(text, precip),
    text,
    temp,
    humidity: number(now.sd),
    wind: wind === null ? null : Math.round(wind),
    windDir: null,
    precip,
    observed: str(now.time) || null,
    stale: false,
  }
}

/** 以最多 `limit` 个并发跑完 items，结果按下标原位返回（不串行阻塞）。 */
export async function mapLimit(items, limit, fn) {
  const out = new Array(items.length)
  let cursor = 0
  const workers = Array.from({length: Math.min(Math.max(1, limit), items.length)}, async () => {
    while (cursor < items.length) {
      const index = cursor++
      out[index] = await fn(items[index], index)
    }
  })
  await Promise.all(workers)
  return out
}

/**
 * 区县天气服务：并发限流拉 17 个区县，10 分钟缓存。
 * 单个区县失败只把这一项标 `stale`（有上次成功值就沿用，没有就给一条 temp=null 的空记录），
 * 不影响其他区，也不把接口打成 500。
 */
export function createZoneService(fetchFn = fetch, clock = () => Date.now()) {
  let cached = null
  let cachedAt = 0
  let inFlight = null
  /** 上一次成功的区县实况，用来在单点失败时兜底。 */
  const lastGood = new Map()

  const one = async (meta) => {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), FETCH_MS)
    try {
      const response = await fetchFn(`http://d1.weather.com.cn/sk_2d/${meta.code}.html`, {
        signal: controller.signal, headers: WCN_HEADERS,
      })
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      const zone = normalizeZone(await response.text(), meta)
      if (!zone) throw new Error('unparseable')
      lastGood.set(meta.code, zone)
      return zone
    } catch {
      const prev = lastGood.get(meta.code)
      if (prev) return {...prev, stale: true}
      return {
        code: meta.code, name: meta.name, category: 'clear', text: null, temp: null,
        humidity: null, wind: null, windDir: null, precip: null, observed: null, stale: true,
      }
    } finally { clearTimeout(timer) }
  }

  const refresh = async () => {
    const zones = await mapLimit(GUILIN_ZONES, ZONE_CONCURRENCY, one)
    return {updatedAt: new Date(clock()).toISOString(), zones}
  }

  return {
    /** 返回 {updatedAt, zones:[17]}；整体失败时退回上一次结果。 */
    async get() {
      const now = clock()
      if (cached && now - cachedAt < CACHE_MS) return cached
      if (!inFlight) inFlight = refresh().finally(() => { inFlight = null })
      const fresh = await inFlight
      if (fresh) { cached = fresh; cachedAt = now; return fresh }
      return cached
    },
  }
}

/** `GET /api/weather/zones` 的响应体；路由与单测共用同一段逻辑。 */
export async function zonesPayload(service) {
  const data = await service.get()
  return data ?? {updatedAt: new Date().toISOString(), zones: []}
}

/**
 * 天气服务：小米 → 气象局 → 天气网，取第一个成功的主源，其余补字段；全挂则返回上次缓存（stale）。
 * 三个源**并行**拉取（单源 5s 超时 < 客户端 6s），缓存 10 分钟；并发请求合并；失败退避 30 秒。
 */
export function createWeatherService(fetchFn = fetch, clock = () => Date.now()) {
  let cached = null
  let cachedAt = 0
  let inFlight = null
  /** 上次刷新失败：缓存里的旧数据必须一直按 stale 返回，不能假装新鲜。 */
  let cachedStale = false
  /** 失败退避截止时间：这段时间内不再打上游。 */
  let backoffUntil = 0

  const guilinHour = () => ((new Date(clock()).getUTCHours() + 8) % 24)
  const shape = (data, stale) => {
    if (!data) return null
    // 昼夜文本/分类在**读取时**按当前小时算，缓存里存的是 dayText/nightText 两段。
    const resolved = applyHour(data, guilinHour())
    return stale ? {...resolved, stale: true, source: 'stale'} : {...resolved, stale: false}
  }

  const get = async (url, headers) => {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), FETCH_MS)
    try {
      const response = await fetchFn(url, { signal: controller.signal, headers: {'user-agent': 'Mozilla/5.0 glol-weather', ...headers} })
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      return await response.text()
    } finally { clearTimeout(timer) }
  }
  const getJson = async (url, headers) => JSON.parse(await get(url, headers))

  const refresh = async () => {
    const hour = guilinHour()
    // 三个源并行拉，先全部拿到，再按优先级组合（不能 CMA 超时后才去拉小米：那样会撞上客户端 6s 超时）。
    const [xiaomi, cma, wcn] = await Promise.all([
      getJson(xiaomiUrl(Math.floor(clock() / 1000))).then((p) => normalizeXiaomi(p, hour)).catch(() => null),
      Promise.all([getJson(CMA_NOW).catch(() => null), getJson(CMA_DAILY).catch(() => null)])
        .then(([now, daily]) => normalizeCma(now, daily, hour)).catch(() => null),
      Promise.all([get(WCN_NOW, WCN_HEADERS).catch(() => null), get(WCN_DAILY, WCN_HEADERS).catch(() => null)])
        .then(([now, daily]) => normalizeWcn(now, daily, hour)).catch(() => null),
    ])
    const primary = xiaomi || cma || wcn
    if (!primary) return null
    const merged = mergeWeather(primary, xiaomi, cma, wcn)
    merged.sources = [xiaomi, cma, wcn].filter(Boolean).map((w) => w.source)
    // 主源没给分类时用合并后的文本重算一次。
    if (!merged.category) merged.category = textToCategory(merged.text, merged.precip)
    return merged
  }

  return {
    /** 返回 { ...weather, sources, stale }。 */
    async get() {
      const now = clock()
      if (cached && !cachedStale && now - cachedAt < CACHE_MS) return shape(cached, false)
      // 退避期内不再打上游：有缓存就给缓存（标 stale），没有就 null。
      if (now < backoffUntil) return shape(cached, true)
      if (!inFlight) inFlight = refresh().finally(() => { inFlight = null })
      const fresh = await inFlight
      if (fresh) {
        cached = fresh
        cachedAt = now
        cachedStale = false
        backoffUntil = 0
        return shape(fresh, false)
      }
      // 刷新失败：旧缓存从此按 stale 返回，并在 30 秒内不再重试。
      cachedStale = true
      backoffUntil = now + FAIL_BACKOFF_MS
      return shape(cached, true)
    },
  }
}
