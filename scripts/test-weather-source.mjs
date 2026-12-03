// 天气源单测：小米为主 / 气象局为辅 / 天气网兜底，服务端统一拉取并合并。
import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {
  textToCategory, normalizeXiaomi, normalizeCma, normalizeWcn, parseWcnScript, mergeWeather,
  createWeatherService, firstDaily, applyHour,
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
const pathname = (url) => new URL(url).pathname
const repoFile = (...parts) => join(fileURLToPath(new URL('.', import.meta.url)), '..', ...parts)

test('中文文本 → 三态', () => {
  assert.equal(textToCategory('晴'), 'clear')
  assert.equal(textToCategory('雾'), 'mist')
  assert.equal(textToCategory('小雨'), 'rain')
  assert.equal(textToCategory(null), 'clear')
  assert.equal(textToCategory('阴', 0.4), 'rain')
})

test('烟雾文本也归 mist（与前端分类器一致）', () => {
  assert.equal(textToCategory('烟'), 'mist')
  assert.equal(textToCategory('烟雾'), 'mist')
  assert.equal(textToCategory('霾'), 'mist')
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

test('小米解析：null / 空字符串读数不能变成 0 或「晴」', () => {
  for (const value of [null, '', '   ', undefined]) {
    assert.equal(normalizeXiaomi({current: {weather: '18', temperature: {value}}}, 12), null,
      `温度 ${JSON.stringify(value)} 缺失 → 整条不完整，交给下一个源`)
  }
  const w = normalizeXiaomi({current: {weather: '18', temperature: {value: '21'},
    humidity: {value: null}, wind: {speed: {value: ''}, direction: {value: null}}}}, 12)
  assert.equal(w.temp, 21)
  assert.equal(w.humidity, null, '缺失的湿度必须是 null，不是 0')
  assert.equal(w.wind, null, '缺失的风速必须是 null，不是 0')
  assert.equal(w.windDir, null)
  // 天气代码缺失且没有逐日文本：不能凭空得出「晴」，整条交下一个源。
  assert.equal(normalizeXiaomi({current: {weather: null, temperature: {value: '21'}}}, 12), null)
})

test('小米解析：没有实况代码时按小时取逐日的 from（白天）/ to（夜间）', () => {
  // current.weather 用未映射的代码，文本只能来自 forecastDaily：from/to 选错就会红。
  const payload = {current: {weather: '', temperature: {value: '21'}},
    forecastDaily: {weather: {value: [{from: '7', to: '2'}]}}}
  const day = normalizeXiaomi(payload, 12)
  assert.equal(day.text, '小雨', '白天取 from')
  assert.equal(day.code, 7)
  const night = normalizeXiaomi(payload, 22)
  assert.equal(night.text, '阴', '夜间取 to')
  assert.equal(night.code, 2)
  assert.equal(night.dayText, '小雨')
  assert.equal(night.nightText, '阴')
})

test('气象局解析：m/s → km/h、昼夜文本', () => {
  const w = normalizeCma(CMA_NOW, CMA_DAILY, 12)
  assert.equal(w.source, 'cma')
  assert.equal(w.text, '小雨')
  assert.equal(w.wind, 4)
  assert.equal(w.precip, 0.6)
  assert.equal(normalizeCma(CMA_NOW, CMA_DAILY, 22).text, '阴')
  assert.equal(w.dayText, '小雨')
  assert.equal(w.nightText, '阴')
  assert.equal(w.dayCode, 7)
  assert.equal(w.nightCode, 2)
})

test('气象局逐日：裸数组 / {daily} / {data:{daily}} 三种形状都认', () => {
  const entry = {date: '2026/12/03', dayText: '中雨', dayCode: 8, nightText: '多云', nightCode: 1}
  for (const payload of [[entry], {daily: [entry]}, {data: {daily: [entry]}}]) {
    assert.equal(firstDaily(payload), entry)
    const day = normalizeCma(CMA_NOW, payload, 12)
    assert.equal(day.text, '中雨', `白天文本来自 ${JSON.stringify(payload).slice(0, 24)}…`)
    assert.equal(day.code, 8)
    assert.equal(normalizeCma(CMA_NOW, payload, 22).text, '多云')
  }
})

test('气象局解析：只有温度、没有昼夜文本 → 视为不完整，不能是晴', () => {
  const now = {data: {now: {precipitation: 0, temperature: 21}}}
  assert.equal(normalizeCma(now, null, 12), null)
  assert.equal(normalizeCma(now, {data: {daily: []}}, 12), null)
  assert.equal(normalizeCma(now, [], 12), null)
  // 有实况降水读数时可以确定在下雨，允许文本为空。
  const wet = normalizeCma({data: {now: {precipitation: 1.2, temperature: 21}}}, null, 12)
  assert.equal(wet.category, 'rain')
  assert.equal(wet.text, null)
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

test('applyHour：按当前小时重选昼夜文本与分类', () => {
  const w = {text: '小雨', category: 'rain', code: 7, dayText: '小雨', nightText: '阴',
    dayCode: 7, nightCode: 2, precip: 0}
  assert.equal(applyHour(w, 16).text, '小雨')
  assert.equal(applyHour(w, 18).text, '阴')
  assert.equal(applyHour(w, 18).category, 'clear')
  assert.equal(applyHour(w, 5).text, '阴')
  assert.equal(applyHour(w, 6).text, '小雨')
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
  assert.equal(seen.length, 5)
})

test('服务：三个源并行拉取，总耗时不被串行翻倍', async () => {
  const started = []
  const pending = []
  const fetchFn = (url) => new Promise((resolve) => { started.push(url); pending.push(resolve) })
  const now = Date.parse('2026-12-03T13:00:00+08:00')
  const service = createWeatherService(fetchFn, () => now)
  const promise = service.get()
  assert.equal(started.length, 5,
    '小米 / 气象局(now+daily) / 天气网(now+daily) 应当同时发出；串行实现这里只会是 1')
  for (const resolve of pending) resolve(reply(JSON.stringify(XIAOMI)))
  const got = await promise
  assert.equal(got.source, 'xiaomi')
  // 超时预算：单源 5s < 客户端 6s，三源并行时整体仍在浏览器截止时间内。
  const server = readFileSync(repoFile('server', 'weather.mjs'), 'utf8')
  const client = readFileSync(repoFile('web', 'src', 'look', 'real-world.ts'), 'utf8')
  const ms = (source, name) => Number(new RegExp(`const ${name} = ([\\d_]+)`).exec(source)[1].replaceAll('_', ''))
  assert.ok(ms(server, 'FETCH_MS') < ms(client, 'FETCH_MS'), '服务端单源超时必须小于客户端超时')
})

test('服务：小米挂了用气象局（记录 URL，确认没有跳过 CMA）', async () => {
  const urls = []
  const fetchFn = async (url) => {
    urls.push(url)
    if (url.includes('xiaomi')) throw new Error('xiaomi down')
    if (url.includes('cma.cn/api/now')) return reply(JSON.stringify(CMA_NOW))
    if (url.includes('cma.cn/api/weather')) return reply(JSON.stringify(CMA_DAILY))
    throw new Error('unexpected')
  }
  const service = createWeatherService(fetchFn, () => 1_800_000_000_000)
  const got = await service.get()
  assert.equal(got.source, 'cma')
  assert.equal(got.text, '小雨')
  // 回退链必须真的试过小米，再去气象局；两个 CMA 端点都发出过请求，不能凭空跳过。
  assert.ok(urls[0].includes('xiaomi'), '第一优先源是小米')
  assert.ok(urls.some((url) => url.includes('cma.cn/api/now')), '气象局实况被请求过')
  assert.ok(urls.some((url) => url.includes('cma.cn/api/weather')), '气象局逐日被请求过')
  assert.equal(pathname(urls[0]), '/wtr-v3/weather/all')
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

test('服务：三个都挂 → 返回 stale 缓存，source 标 stale，不打 500', async () => {
  let ok = true
  const fetchFn = async (url) => {
    if (ok) {
      if (url.includes('xiaomi')) return reply(JSON.stringify(XIAOMI))
      if (url.includes('/now')) return reply(JSON.stringify(CMA_NOW))
      if (url.includes('/weather')) return reply(JSON.stringify(CMA_DAILY))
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
  assert.equal(stale.source, 'stale', '旧数据必须标成 stale 来源')
  assert.equal(stale.temp, 21)
  // 退避期内的下一次读取仍然是 stale，不能摇身一变当新鲜数据。
  now += 5_000
  const again = await service.get()
  assert.equal(again.stale, true)
  assert.equal(again.source, 'stale')
})

test('服务：刷新失败后 30 秒退避，期间不再打上游', async () => {
  let calls = 0
  const fetchFn = async () => { calls += 1; throw new Error('down') }
  let now = 1_800_000_000_000
  const service = createWeatherService(fetchFn, () => now)
  assert.equal(await service.get(), null, '没有任何源可用时返回 null')
  const burst = calls
  assert.equal(burst, 5, '一次刷新会并行打 5 个上游 URL')
  for (let i = 0; i < 5; i += 1) {
    now += 1_000
    assert.equal(await service.get(), null)
  }
  assert.equal(calls, burst, '30 秒内重复请求不得重打上游')
  now += 30_000
  await service.get()
  assert.equal(calls, burst * 2, '退避结束后才重试')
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

test('服务：缓存跨 18:00 边界按当前小时重选昼夜文本', async () => {
  const fetchFn = async (url) => {
    if (url.includes('xiaomi')) throw new Error('down')
    if (url.includes('cma.cn/api/now')) {
      return reply(JSON.stringify({data: {lastUpdate: '2026/12/03 17:55',
        now: {precipitation: 0, temperature: 21, humidity: 80, windSpeed: 1}}}))
    }
    if (url.includes('cma.cn/api/weather')) return reply(JSON.stringify(CMA_DAILY))
    throw new Error('down')
  }
  // 17:59 刷新：白天 → 小雨；两分钟后（仍在 10 分钟缓存内）已经 18:01 → 阴。
  let now = Date.parse('2026-12-03T17:59:00+08:00')
  const service = createWeatherService(fetchFn, () => now)
  const day = await service.get()
  assert.equal(day.text, '小雨')
  assert.equal(day.category, 'rain')
  now += 2 * 60_000
  const night = await service.get()
  assert.equal(night.text, '阴', '缓存不能沿用上一时段的文本')
  assert.equal(night.category, 'clear')
})

test('路由：Node 服务与 CF Pages 兜底都暴露 /api/weather', () => {
  const node = readFileSync(repoFile('server', 'index.mjs'), 'utf8')
  assert.match(node, /url\.pathname==='\/api\/weather'/, 'Node 服务暴露 /api/weather')
  const pages = readFileSync(repoFile('functions', 'api', '[[path]].ts'), 'utf8')
  assert.match(pages, /weather:\['GET'\]/, 'CF Pages 的 methods 表包含 weather GET')
  assert.match(pages, /path==='weather'/, 'CF Pages 路由分派到天气服务（否则兜底 404）')
})
