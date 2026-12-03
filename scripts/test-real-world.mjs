// 真实世界（前端）单测：桂林时区 / 中文文本→三态 / 源站接口解析 / 缓存与降级。
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  guilinHour, textToWeather, windLabel, parseWeatherApi, precipAt, createGuilinWeather, WEATHER_API_URL,
} from '../web/src/look/real-world.ts'

test('桂林真实时间：UTC+8，跨日与分钟小数', () => {
  assert.equal(guilinHour(new Date('2024-01-01T00:30:00Z')), 8.5)
  assert.equal(guilinHour(new Date('2024-06-15T16:15:00Z')), 0.25)
  assert.equal(guilinHour(new Date('2024-06-15T04:45:00Z')), 12.75)
})

test('中文天气文本 → 三态', () => {
  assert.equal(textToWeather('晴'), 'clear')
  assert.equal(textToWeather('阴'), 'clear')
  assert.equal(textToWeather('雾'), 'mist')
  assert.equal(textToWeather('霾'), 'mist')
  assert.equal(textToWeather('小雨'), 'rain')
  assert.equal(textToWeather('雷阵雨'), 'rain')
  assert.equal(textToWeather(null), 'clear')
  assert.equal(textToWeather('阴', 0.8), 'rain')
})

test('烟雾文本也归 mist（与服务端分类器一致）', () => {
  assert.equal(textToWeather('烟'), 'mist')
  assert.equal(textToWeather('烟雾'), 'mist')
  assert.equal(textToWeather('扬沙'), 'mist')
})

test('风向角度 → 中文方位', () => {
  assert.equal(windLabel(0), '北风')
  assert.equal(windLabel(90), '东风')
  assert.equal(windLabel(null), '')
})

test('前端只认自家接口', () => {
  assert.equal(WEATHER_API_URL, '/api/weather')
})

test('解析源站返回：三个源的名字都能认', () => {
  const base = {category: 'mist', text: '雾', temp: 21, humidity: 87, wind: 9, windDir: 28, precip: 0, observed: '2026-12-03T21:10:08+08:00'}
  assert.equal(parseWeatherApi({...base, source: 'xiaomi'}).source, 'xiaomi')
  assert.equal(parseWeatherApi({...base, source: 'cma'}).source, 'cma')
  assert.equal(parseWeatherApi({...base, source: 'weather.com.cn'}).source, 'weather.com.cn')
  assert.equal(parseWeatherApi({...base, source: 'xiaomi', stale: true}).source, 'stale')
  assert.equal(parseWeatherApi({}), null)
  assert.equal(parseWeatherApi(null), null)
})

test('缺 category 时按文本重算', () => {
  const got = parseWeatherApi({text: '小雨', temp: 18})
  assert.equal(got.category, 'rain')
})

test('解析保留昼夜两段，读取时按小时选', () => {
  const payload = {source: 'cma', temp: 21, precip: 0, dayText: '小雨', nightText: '阴',
    dayCode: 7, nightCode: 2}
  const day = parseWeatherApi(payload, 12)
  assert.equal(day.text, '小雨')
  assert.equal(day.category, 'rain')
  assert.equal(day.code, 7)
  const night = parseWeatherApi(payload, 22)
  assert.equal(night.text, '阴')
  assert.equal(night.category, 'clear')
  assert.equal(night.code, 2)
})

test('缓存 10 分钟；接口失败时退回上一次结果并标 stale', async () => {
  let calls = 0
  let mode = 'ok'
  let now = Date.parse('2026-12-03T21:00:00+08:00')
  const fetchFn = async () => {
    calls += 1
    if (mode === 'down') throw new Error('offline')
    return {ok: true, json: async () => ({source: 'xiaomi', category: 'clear', text: '阴', temp: 21})}
  }
  const weather = createGuilinWeather(fetchFn, () => now)
  const first = await weather.get()
  assert.equal(first.temp, 21)
  assert.equal((await weather.get()).temp, 21)
  assert.equal(calls, 1, '十分钟内不重复请求')
})

test('首次就失败也要退避：没有缓存时 30 秒内不重复请求', async () => {
  let calls = 0
  let now = Date.parse('2026-12-03T21:00:00+08:00')
  const weather = createGuilinWeather(async () => { calls += 1; throw new Error('offline') }, () => now)
  assert.equal(await weather.get(), null, '没有缓存且请求失败 → null')
  assert.equal(await weather.get(), null)
  now += 10_000
  assert.equal(await weather.get(), null)
  assert.equal(calls, 1, '30 秒退避期内不得重复请求')
  now += 30_000
  await weather.get()
  assert.equal(calls, 2, '退避结束后才重试')
})

test('过期数据标 stale，退避期间的下一次读取不能当新鲜数据', async () => {
  let calls = 0
  let mode = 'ok'
  let now = Date.parse('2026-12-03T21:00:00+08:00')
  const fetchFn = async () => {
    calls += 1
    if (mode === 'down') throw new Error('offline')
    return {ok: true, json: async () => ({source: 'xiaomi', category: 'clear', text: '阴', temp: 21})}
  }
  const weather = createGuilinWeather(fetchFn, () => now)
  assert.equal((await weather.get()).source, 'xiaomi')
  now += 11 * 60_000
  mode = 'down'
  const stale = await weather.get()
  assert.equal(stale.source, 'stale', '刷新失败后的旧数据必须标 stale')
  assert.equal(stale.temp, 21, '仍然给出可用的旧温度')
  now += 5_000
  const again = await weather.get()
  assert.equal(again.source, 'stale', '退避期内再读还是 stale，不能变回 xiaomi')
  assert.equal(calls, 2, '退避期内不重复请求')
})

test('缓存跨 18:00 边界按当前小时重选昼夜文本', async () => {
  let now = Date.parse('2026-12-03T17:59:00+08:00')
  const fetchFn = async () => ({ok: true, json: async () => ({
    source: 'cma', temp: 21, precip: 0, dayText: '小雨', nightText: '阴', dayCode: 7, nightCode: 2,
  })})
  const weather = createGuilinWeather(fetchFn, () => now)
  const day = await weather.get()
  assert.equal(day.text, '小雨')
  assert.equal(day.category, 'rain')
  now += 2 * 60_000
  const night = await weather.get()
  assert.equal(night.text, '阴', '缓存不能沿用上一时段的文本')
  assert.equal(night.category, 'clear')
})

test('接口 URL 精确匹配：/api/weather 不会误伤 /api/weather/57957', async () => {
  // 用 URL.pathname 精确判断；若前端改回直连 CMA（/api/weather/57957），这里会拿到 404 而不是数据。
  const requested = []
  const now = Date.parse('2026-12-03T21:00:00+08:00')
  const fetchFn = async (url) => {
    requested.push(url)
    const {pathname} = new URL(url, 'https://glol.example')
    if (pathname === '/api/weather') {
      return {ok: true, json: async () => ({source: 'xiaomi', category: 'clear', text: '阴', temp: 21})}
    }
    return {ok: false, status: 404, json: async () => ({})}
  }
  const weather = createGuilinWeather(fetchFn, () => now)
  const got = await weather.get()
  assert.equal(got.temp, 21)
  assert.deepEqual(requested.map((url) => new URL(url, 'https://glol.example').pathname), ['/api/weather'],
    '只允许精确命中自家接口，不能连 /api/weather/57957 一起匹配')
})

test('分钟级降水：按分钟插值，雨势连续变化', () => {
  const base = Date.parse('2026-12-03T21:30:00+08:00')
  const w = {rainNext: [0, 0.6, 1.2, 1.2, 0.3, 0], rainNextAt: '2026-12-03T21:30:00+08:00',
    fetchedAt: base, precip: 0, temp: 20}
  assert.equal(precipAt(w, base), 0)
  assert.equal(precipAt(w, base + 60_000), 0.6)
  assert.ok(Math.abs(precipAt(w, base + 90_000) - 0.9) < 1e-9)   // 0.6 与 1.2 的中点
  assert.equal(precipAt(w, base + 240_000), 0.3)
  assert.equal(precipAt(w, base + 900_000), 0)      // 超出曲线取最后一个点
  // 没有分钟级曲线时退回实况降水量
  assert.equal(precipAt({rainNext: null, rainNextAt: null, fetchedAt: base, precip: 2.5, temp: 20}, base), 2.5)
  assert.equal(precipAt(null, base), null)
})
