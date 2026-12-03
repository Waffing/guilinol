// 真实世界模块单测：桂林时区 / WMO 映射 / Open-Meteo + wttr.in 解析 / 缓存退避。
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  guilinHour, wmoToWeather, wmoLabel, wttrToWeather, windLabel, parseOpenMeteo, parseWttr, createGuilinWeather,
} from '../web/src/look/real-world.ts'

test('桂林真实时间：UTC+8，跨日与分钟小数', () => {
  // 2024-01-01 00:30 UTC = 桂林 08:30
  assert.equal(guilinHour(new Date('2024-01-01T00:30:00Z')), 8.5)
  // 2024-06-15 16:15 UTC = 桂林 次日 00:15
  assert.equal(guilinHour(new Date('2024-06-15T16:15:00Z')), 0.25)
  // 2024-06-15 04:45 UTC = 桂林 12:45
  assert.equal(guilinHour(new Date('2024-06-15T04:45:00Z')), 12.75)
})

test('WMO 代码 → 三态天气', () => {
  assert.equal(wmoToWeather(0), 'clear')
  assert.equal(wmoToWeather(2), 'clear')
  assert.equal(wmoToWeather(45), 'mist')
  assert.equal(wmoToWeather(53), 'mist')
  assert.equal(wmoToWeather(61), 'rain')
  assert.equal(wmoToWeather(80), 'rain')
  assert.equal(wmoToWeather(95), 'rain')
  assert.equal(wmoToWeather(NaN), 'clear')
})

test('WMO 中文短标签', () => {
  assert.equal(wmoLabel(0), '晴')
  assert.equal(wmoLabel(45), '雾')
  assert.equal(wmoLabel(95), '雷暴')
  assert.equal(wmoLabel(null), '—')
})

test('wttr.in 自有代码 + 描述 → 三态', () => {
  assert.equal(wttrToWeather(143, 'Mist'), 'mist')
  assert.equal(wttrToWeather(0, 'Partly cloudy'), 'mist')
  assert.equal(wttrToWeather(0, 'Light rain'), 'rain')
  assert.equal(wttrToWeather(0, 'Sunny'), 'clear')
})

test('风向角度 → 中文方位', () => {
  assert.equal(windLabel(0), '北风')
  assert.equal(windLabel(90), '东风')
  assert.equal(windLabel(180), '南风')
  assert.equal(windLabel(270), '西风')
  assert.equal(windLabel(359), '北风')
  assert.equal(windLabel(null), '')
})

test('解析 Open-Meteo：字段与来源', () => {
  const result = parseOpenMeteo({current: {
    temperature_2m: 23.4, relative_humidity_2m: 61, weather_code: 61,
    wind_speed_10m: 12.3, wind_direction_10m: 135, precipitation: 2.5, time: '2024-06-15T12:00',
  }})
  assert.ok(result)
  assert.equal(result.category, 'rain')
  assert.equal(result.code, 61)
  assert.equal(result.temp, 23.4)
  assert.equal(result.humidity, 61)
  assert.equal(result.wind, 12.3)
  assert.equal(result.windDir, 135)
  assert.equal(result.precip, 2.5)
  assert.equal(result.observed, '2024-06-15T12:00')
  assert.equal(result.source, 'open-meteo')
  assert.equal(parseOpenMeteo({current: {}}), null)
  assert.equal(parseOpenMeteo({}), null)
  assert.equal(parseOpenMeteo(null), null)
})

test('解析 wttr.in：自有代码转三态', () => {
  const result = parseWttr({current_condition: [{
    weatherCode: '143', weatherDesc: [{value: 'Mist'}],
    temp_C: '22', humidity: '70', windspeedKmph: '9', winddirDegree: '270', localObsDateTime: '2024-06-15 12:00 PM',
  }]})
  assert.ok(result)
  assert.equal(result.category, 'mist')
  assert.equal(result.code, null)
  assert.equal(result.temp, 22)
  assert.equal(result.windDir, 270)
  assert.equal(result.source, 'wttr.in')
  assert.equal(parseWttr({}), null)
})

test('createGuilinWeather：主源优先、缓存、失败退避、stale 保留', async () => {
  let calls = []
  const responses = [
    {ok: true, json: async () => ({current: {weather_code: 0, temperature_2m: 30, time: 't1'}})}, // Open-Meteo 成功
  ]
  const fakeFetch = async (url) => {
    calls.push(url)
    return responses.shift() ?? {ok: false, status: 500, json: async () => ({})}
  }
  const weather = createGuilinWeather(fakeFetch)

  const first = await weather.get()
  assert.equal(first.category, 'clear')
  assert.equal(first.temp, 30)
  assert.ok(calls[0].includes('open-meteo.com'))

  // 缓存期内不再请求
  const second = await weather.get()
  assert.equal(second, first)
  assert.equal(calls.length, 1)

  // 强制失效后主源失败 → 走 wttr.in 兜底
  weather.invalidate()
  responses.push(
    {ok: false, status: 500, json: async () => ({})},
    {ok: true, json: async () => ({current_condition: [{weatherCode: '0', weatherDesc: [{value: 'Sunny'}], temp_C: '28'}]})},
  )
  const third = await weather.get()
  assert.equal(third.category, 'clear')
  assert.equal(third.temp, 28)
  assert.equal(third.source, 'wttr.in')
  assert.ok(calls[1].includes('open-meteo.com'))
  assert.ok(calls[2].includes('wttr.in'))

  // 再次失效后两源都失败 → 保留上次结果，标 stale
  weather.invalidate()
  responses.push(
    {ok: false, status: 500, json: async () => ({})},
    {ok: false, status: 500, json: async () => ({})},
  )
  const fourth = await weather.get()
  assert.equal(fourth.source, 'stale')
  assert.equal(fourth.temp, 28)
})
