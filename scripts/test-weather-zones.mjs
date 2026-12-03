// 区县级天气单测 (IDOK-850)：
//   (a) pickDistrict 命中三个有锚点的区
//   (b) 边界 40 米滞回，来回走不抖
//   (c) 无锚点 / 坐标非法 → null（回落市级）
//   (d) 服务端 sk_2d 解析（var dataSK={...}、wse 5km/h 取数字）
//   (e) /api/weather/zones 的响应体 17 项、category 合法、并发 ≤5、失败只标 stale
import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {
  GUILIN_ZONES, normalizeZone, createZoneService, zonesPayload,
} from '../server/weather.mjs'
import {
  DISTRICT_ANCHORS, DISTRICT_HYSTERESIS_M, pickDistrict, parseZonesApi,
} from '../web/src/look/real-world.ts'

const CATEGORIES = new Set(['clear', 'mist', 'rain'])
const anchor = (code) => DISTRICT_ANCHORS.find((item) => item.code === code)

// 真实 sk_2d 的形状：var 脚本、wse 带转义斜杠、WS 只有「2级」。
const sk2d = (name, temp, weather, {wse = '9km\\/h', ws = '2级', rain = '0', sd = '85%'} = {}) =>
  'var dataSK={"nameen":"x","cityname":"' + name + '","city":"101300502","temp":"' + temp
  + '","WD":"东北风","WS":"' + ws + '","wse":"' + wse + '","SD":"' + sd + '","sd":"' + sd
  + '","time":"21:40","rain":"' + rain + '","weather":"' + weather + '"}'

test('(a) pickDistrict：三个有锚点的区都能命中', () => {
  assert.equal(pickDistrict(-513, -679)?.code, '101300502')
  assert.equal(pickDistrict(-111, -1463)?.code, '101300515')
  assert.equal(pickDistrict(-1969, 2331)?.code, '101300516')
  // 锚点附近（<40 米）仍算同一个区
  assert.equal(pickDistrict(-503, -689)?.name, '秀峰区')
  assert.equal(pickDistrict(-101, -1453)?.name, '叠彩区')
})

test('(b) 边界 40 米滞回：贴着分界走不会来回抖', () => {
  const a = anchor('101300502'), b = anchor('101300515')
  const length = Math.hypot(b.x - a.x, b.z - a.z)
  const ux = (b.x - a.x) / length, uz = (b.z - a.z) / length
  const mid = {x: (a.x + b.x) / 2, z: (a.z + b.z) / 2}
  const at = (metres, prev) => pickDistrict(mid.x + ux * metres, mid.z + uz * metres, prev)

  // 刚跨过分界 5 米：新区的优势只有 10 米 < 40 米滞回 → 仍算秀峰
  assert.equal(at(5, a.code)?.code, a.code, '刚跨界不立刻改判')
  assert.equal(at(-5, a.code)?.code, a.code, '退回来也不改判')
  // 在分界附近来回抖 10 次，结果不变
  let code = a.code
  for (let i = 0; i < 10; i++) code = at(i % 2 ? 6 : -6, code)?.code ?? null
  assert.equal(code, a.code)

  // 走出滞回带（120 米）就应改判到叠彩
  assert.equal(at(120, a.code)?.code, b.code, '明确进入叠彩应切换')
  // 没有 prevCode 时按最近锚点直接判
  assert.equal(at(5, null)?.code, b.code)
  assert.ok(DISTRICT_HYSTERESIS_M >= 30)
})

test('(c) 无锚点 / 坐标非法 → null，回落市级', () => {
  assert.equal(pickDistrict(20000, 20000), null, '远离所有锚点')
  assert.equal(pickDistrict(6000, 0), null, '锚点覆盖半径之外')
  assert.equal(pickDistrict(2400, -679), null, '离秀峰锚点 2.4km，超出覆盖半径')
  assert.equal(pickDistrict(Number.NaN, 0), null)
  assert.equal(pickDistrict(Infinity, -Infinity), null)
})

test('(d) sk_2d 解析：var dataSK={...} 截取、5km/h 取数字', () => {
  const zone = normalizeZone(sk2d('秀峰', '20.5', '多云'), {code: '101300502', name: '秀峰区'})
  assert.equal(zone.code, '101300502')
  assert.equal(zone.name, '秀峰区')
  assert.equal(zone.temp, 20.5)
  assert.equal(zone.text, '多云')
  assert.equal(zone.category, 'clear')
  assert.equal(zone.humidity, 85)
  assert.equal(zone.wind, 9, 'wse=9km/h → 9')
  assert.equal(zone.precip, 0)
  assert.equal(zone.observed, '21:40')
  assert.equal(zone.stale, false)

  // 只有 WS（有的区县不给 wse）
  const viaWs = normalizeZone(sk2d('资源', '18.3', '雾', {wse: '', ws: '5km/h', sd: '97%'}),
    {code: '101300514', name: '资源县'})
  assert.equal(viaWs.wind, 5, 'WS=5km/h → 5')
  assert.equal(viaWs.category, 'mist')

  // 有降水就是 rain，哪怕文本写「阴」
  const wet = normalizeZone(sk2d('恭城', '22.4', '阴', {rain: '0.6'}), {code: '101300511', name: '恭城县'})
  assert.equal(wet.category, 'rain')
  assert.equal(wet.precip, 0.6)

  assert.equal(normalizeZone('garbage', {code: '101300502', name: '秀峰区'}), null)
  assert.equal(normalizeZone('var dataSK={"temp":"--"}', {code: '101300502', name: '秀峰区'}), null)
})

const reply = (body) => ({ok: true, status: 200, text: async () => body})

test('(e) zones 响应：17 项、category 合法、并发 ≤5、单点失败只标 stale', async () => {
  let inFlight = 0, peak = 0
  const seen = []
  const fetchFn = async (url) => {
    const code = /sk_2d\/(\d+)\.html/.exec(url)?.[1]
    assert.ok(code, '只应打 sk_2d: ' + url)
    seen.push(code)
    inFlight++
    peak = Math.max(peak, inFlight)
    await new Promise((resolve) => setTimeout(resolve, 5))
    inFlight--
    // 灌阳这一个区挂掉，其他区不受影响
    if (code === '101300509') return {ok: false, status: 503, text: async () => ''}
    return reply(sk2d('区' + code, (18 + Number(code.slice(-2)) / 10).toFixed(1), '多云'))
  }
  const service = createZoneService(fetchFn, () => 1_800_000_000_000)
  const payload = await zonesPayload(service)

  assert.equal(payload.zones.length, 17)
  assert.deepEqual(payload.zones.map((zone) => zone.code), GUILIN_ZONES.map((zone) => zone.code))
  assert.equal(new Set(payload.zones.map((zone) => zone.code)).size, 17)
  assert.equal(new Date(payload.updatedAt).getTime(), 1_800_000_000_000)
  for (const zone of payload.zones) {
    assert.ok(CATEGORIES.has(zone.category), zone.code + ' category=' + zone.category)
    assert.equal(typeof zone.name, 'string')
    assert.ok('temp' in zone && 'humidity' in zone && 'wind' in zone && 'precip' in zone)
  }
  const failed = payload.zones.find((zone) => zone.code === '101300509')
  assert.equal(failed.stale, true)
  assert.equal(failed.temp, null, '没拿到过数据的区县 temp=null，前端会跳过它')
  assert.equal(payload.zones.filter((zone) => zone.stale).length, 1, '失败不连坐其他区')
  assert.equal(seen.length, 17)
  assert.ok(peak <= 5, '并发上限 5，实测峰值 ' + peak)
  assert.ok(peak > 1, '不是串行：峰值并发 ' + peak)
})

test('(e2) 第二次刷新沿用上次成功值，并标 stale；10 分钟内走缓存不再请求', async () => {
  let failing = false
  let calls = 0
  const fetchFn = async (url) => {
    calls++
    if (failing) throw new Error('down')
    const code = /sk_2d\/(\d+)\.html/.exec(url)[1]
    return reply(sk2d('区' + code, '20.0', '小雨'))
  }
  let now = 1_800_000_000_000
  const service = createZoneService(fetchFn, () => now)

  const first = await zonesPayload(service)
  assert.equal(first.zones.every((zone) => zone.stale === false), true)
  assert.equal(calls, 17)

  // 缓存期内：再取一次不打源站
  await zonesPayload(service)
  assert.equal(calls, 17, '10 分钟缓存')

  // 过了缓存期、源站全挂：沿用上一次成功的区县值，但每项标 stale
  now += 11 * 60_000
  failing = true
  const second = await zonesPayload(service)
  assert.equal(second.zones.length, 17)
  assert.equal(second.zones.every((zone) => zone.stale === true), true)
  assert.ok(second.zones.every((zone) => zone.temp === 20), '有上次成功值就沿用')
})

test('前端 parseZonesApi：跳过没有数据的区县，坏报文不炸', () => {
  const good = {code: '101300502', name: '秀峰区', category: 'mist', text: '雾', temp: 20.5,
    humidity: 85, wind: 9, windDir: null, precip: 0, observed: '21:40', stale: false}
  const empty = {code: '101300503', name: '龙胜县', category: 'clear', temp: null, stale: true}
  const noCategory = {code: '101300516', name: '象山区', text: '小雨', temp: 19, precip: 0.8}
  const zones = parseZonesApi({zones: [good, empty, noCategory, null, 'x']})
  assert.deepEqual(zones.map((zone) => zone.code), ['101300502', '101300516'])
  assert.equal(zones[0].category, 'mist')
  assert.equal(zones[1].category, 'rain', '缺 category 按文本/降水重算')
  assert.deepEqual(parseZonesApi({}), [])
  assert.deepEqual(parseZonesApi(null), [])
})

test('路由已接线：server/index.mjs 暴露 /api/weather/zones', () => {
  const source = readFileSync(new URL('../server/index.mjs', import.meta.url), 'utf8')
  assert.match(source, /url\.pathname==='\/api\/weather\/zones'/)
  assert.match(source, /zonesPayload\(zoneService\)/)
})
