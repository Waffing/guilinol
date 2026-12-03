// 天气源单测：小米为主 / 气象局为辅 / 天气网兜底，服务端统一拉取并合并。
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  textToCategory, normalizeXiaomi, normalizeCma, normalizeWcn, parseWcnScript, mergeWeather, createWeatherService,
} from '../server/weather.mjs'

const XIAOMI = {current: {weather: '18', temperature: {value: '21'}, humidity: {value: '87'},
  wind: {speed: {value: '9.0'}, direction: {value: '28.0'}}, pubTime: '2026-12-03T21:10:08+08:00'},
  forecastDaily: {weather: {value: [{from: '7', to: '2'}]}},
  minutely: {precipitation: {pubTime: '2026-12-03T21:27:35+08:00', value: [0, 0.2, 0.8, 1.5]}}}
const CMA_NOW = {data: {location: {id: '57957', name: '桂林'}, lastUpdate: '2026/12/03 21:05',
  now: {precipitation: 0.6, temperature: 21.2, humidity: 86, windSpeed: 1, windDirectionDegree: 343}}}
const CMA_DAILY = {data: {daily: [{date: '2026/12/03', dayText: '小雨', dayCode: 7, nightText: '阴', nightCode: 2}]}}
const WCN_NOW = 'var dataSK={"cityname":"桂林","temp":"20.9","WD":"北风","WS":"2级","sd":"84%","weather":"多云","wse":"5km/h","rain":"0","time":"20:50"}'
const WCN_DAILY = 'var cityDZ101300501 ={"weatherinfo":{"cityname":"桂林","weather":"雾转阴"}};var alarmDZ101300501 ={"w":[]}'

const reply = (body) => ({ok: true, status: 200, text: async () => body})

test('中文文本 → 三态', () => {
  assert.equal(textToCategory('晴'), 'clear')
  assert.equal(textToCategory('雾'), 'mist')
  assert.equal(textToCategory('小雨'), 'rain')
  assert.equal(textToCategory(null), 'clear')
  assert.equal(textToCategory('阴', 0.4), 'rain')
})

test('小米解析：代码 18 = 雾', () => {
  const w = normalizeXiaomi(XIAOMI, 22)
  assert.equal(w.source, 'xiaomi')
  assert.equal(w.text, '雾')
  assert.equal(w.category, 'mist')
  assert.equal(w.temp, 21)
  assert.equal(w.wind, 9)
  assert.equal(w.precip, null, '小米不给实况降水量，交给气象局补')
  assert.deepEqual(w.rainNext, [0, 0.2, 0.8, 1.5], '分钟级降水原样带出')
  assert.equal(w.rainNextAt, '2026-12-03T21:27:35+08:00')
})

test('气象局解析：m/s → km/h、昼夜文本', () => {
  const w = normalizeCma(CMA_NOW, CMA_DAILY, 12)
  assert.equal(w.source, 'cma')
  assert.equal(w.text, '小雨')
  assert.equal(w.wind, 4)
  assert.equal(w.precip, 0.6)
  assert.equal(normalizeCma(CMA_NOW, CMA_DAILY, 22).text, '阴')
})

test('天气网解析：var 脚本 → JSON', () => {
  assert.equal(parseWcnScript(WCN_NOW).temp, '20.9')
  const w = normalizeWcn(WCN_NOW, WCN_DAILY, 12)
  assert.equal(w.source, 'weather.com.cn')
  assert.equal(w.text, '多云')
  assert.equal(w.temp, 20.9)
  assert.equal(normalizeWcn('garbage', null, 12), null)
})

test('合并只补空字段，不覆盖主源', () => {
  const primary = {source: 'xiaomi', text: '雾', temp: 21, precip: null, wind: 9}
  const secondary = {source: 'cma', text: '小雨', temp: 21.2, precip: 0.6, wind: 4}
  const merged = mergeWeather(primary, secondary)
  assert.equal(merged.text, '雾')
  assert.equal(merged.temp, 21)
  assert.equal(merged.wind, 9)
  assert.equal(merged.precip, 0.6)
})

test('服务：小米为主，气象局补字段', async () => {
  const seen = []
  const fetchFn = async (url) => {
    seen.push(url)
    if (url.includes('xiaomi')) return reply(JSON.stringify(XIAOMI))
    if (url.includes('cma.cn/api/now')) return reply(JSON.stringify(CMA_NOW))
    if (url.includes('cma.cn/api/weather')) return reply(JSON.stringify(CMA_DAILY))
    throw new Error('不该请求天气网: ' + url)
  }
  const service = createWeatherService(fetchFn, () => 1_800_000_000_000)
  const got = await service.get()
  assert.equal(got.source, 'xiaomi')
  assert.equal(got.text, '雾')
  assert.equal(got.precip, 0.6, '降水量来自气象局')
  assert.deepEqual(got.sources, ['xiaomi', 'cma'])
  assert.equal(got.stale, false)
})

test('服务：小米挂了用气象局', async () => {
  const fetchFn = async (url) => {
    if (url.includes('xiaomi')) throw new Error('xiaomi down')
    if (url.includes('/now')) return reply(JSON.stringify(CMA_NOW))
    if (url.includes('/weather/')) return reply(JSON.stringify(CMA_DAILY))
    throw new Error('unexpected')
  }
  const service = createWeatherService(fetchFn, () => 1_800_000_000_000)
  const got = await service.get()
  assert.equal(got.source, 'cma')
  assert.equal(got.text, '小雨')
})

test('服务：小米和气象局都挂 → 天气网兜底', async () => {
  const fetchFn = async (url) => {
    if (url.includes('d1.weather.com.cn/sk_2d')) return reply(WCN_NOW)
    if (url.includes('d1.weather.com.cn/dingzhi')) return reply(WCN_DAILY)
    throw new Error('down')
  }
  const service = createWeatherService(fetchFn, () => 1_800_000_000_000)
  const got = await service.get()
  assert.equal(got.source, 'weather.com.cn')
  assert.equal(got.text, '多云')
})

test('服务：三个都挂 → 返回 stale 缓存，不打 500', async () => {
  let ok = true
  const fetchFn = async (url) => {
    if (ok) {
      if (url.includes('xiaomi')) return reply(JSON.stringify(XIAOMI))
      if (url.includes('/now')) return reply(JSON.stringify(CMA_NOW))
      if (url.includes('/weather/')) return reply(JSON.stringify(CMA_DAILY))
    }
    throw new Error('down')
  }
  let now = 1_800_000_000_000
  const service = createWeatherService(fetchFn, () => now)
  assert.equal((await service.get()).stale, false)
  ok = false
  now += 11 * 60_000
  const stale = await service.get()
  assert.equal(stale.stale, true)
  assert.equal(stale.temp, 21)
})

test('服务：10 分钟内命中缓存', async () => {
  let calls = 0
  const fetchFn = async (url) => {
    calls += 1
    if (url.includes('xiaomi')) return reply(JSON.stringify(XIAOMI))
    if (url.includes('/now')) return reply(JSON.stringify(CMA_NOW))
    return reply(JSON.stringify(CMA_DAILY))
  }
  let now = 1_800_000_000_000
  const service = createWeatherService(fetchFn, () => now)
  await service.get()
  const first = calls
  now += 60_000
  await service.get()
  assert.equal(calls, first, '缓存期内不再请求')
})
