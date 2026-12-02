// 拍照水印 + 媒体相机参数 单元测试（IDOK-水印）。
// 运行：node --import tsx --test scripts/test-watermark.mjs
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {isLightColor, infoText, shotSummary, drawWatermark, barHeight} from '../web/src/gear/watermark.ts'
import {exifApp1, exifDate, injectExif, mediaSidecar, photoCameraParams} from '../web/src/gear/exif.ts'
import {loadWatermark} from '../web/src/ui/prefs.ts'
import {camera} from '../web/src/gear/cameras.ts'

const baseCtx = {
  place: '网上桂林',
  hour: 10.5,
  ground: '128.4m',
  filterName: '青绿',
  body: camera('mirrorless'),
  settings: {exposure: 0, meter: 0, iso: 400, baseIso: 100, sensor: 864, shutter: 1 / 250, aperture: 2.8, wb: 5200, zoom: 1, macro: false, grid: 'none', format: 'jpeg', raw: false, level: false},
  logo: null,
}

test('isLightColor 正确区分亮/暗底图', () => {
  assert.equal(isLightColor('#ffffff'), true)
  assert.equal(isLightColor('#f5f5f5'), true)
  assert.equal(isLightColor('#1b2a33'), false)
  assert.equal(isLightColor('#000000'), false)
  assert.equal(isLightColor('#7a2e24'), false)
  assert.equal(isLightColor('not-a-color'), false)
})

test('infoText 四种补充信息都按拍摄上下文生成', () => {
  assert.match(infoText('ground', baseCtx), /地面 128\.4m/)
  assert.equal(infoText('ground', {...baseCtx, ground: null}), '地面 —')
  assert.match(infoText('date', baseCtx), /^\d{4}-\d{2}-\d{2}$/)
  assert.match(infoText('hour', baseCtx), /时/)
  assert.equal(infoText('filter', baseCtx), '青绿')
  assert.equal(infoText('filter', {...baseCtx, filterName: ''}), '原片')
  assert.equal(infoText('none', baseCtx), '')
})

test('shotSummary 包含机身/快门/ISO/焦距', () => {
  const s = shotSummary(baseCtx)
  assert.match(s, /单反/)
  assert.match(s, /1\/250/)
  assert.match(s, /ISO 400/)
  assert.match(s, /24mm/)
})

test('drawWatermark 关闭时不绘制、开启时按样式绘制', () => {
  const calls = []
  const g = new Proxy({}, {
    get(_t, key) {
      if (key === 'measureText') return () => ({width: 80})
      if (typeof key === 'string' && ['save', 'restore', 'fillRect', 'fillText', 'drawImage'].includes(key)) return (...args) => calls.push([key, ...args])
      return undefined
    },
    set(_t, key, value) {
      calls.push(['set:' + String(key), value])
      return true
    },
  })
  const prefs = {enabled: false, style: 'bar', color: '#1b2a33', align: 'center', info: 'date', overPlace: 'bottom', showBrand: true}
  assert.equal(drawWatermark(g, 1200, 800, prefs, baseCtx), false)
  assert.equal(calls.length, 0)
  assert.equal(drawWatermark(g, 1200, 800, {...prefs, enabled: true}, baseCtx), true)
  assert.ok(calls.some(c => c[0] === 'fillRect'))
  assert.ok(calls.some(c => c[0] === 'fillText'))
  calls.length = 0
  drawWatermark(g, 1200, 800, {...prefs, enabled: true, style: 'over', overPlace: 'left'}, baseCtx)
  assert.ok(calls.some(c => c[0] === 'fillText'))
})

test('loadWatermark 容错：缺失字段回退默认、非法值纠正', () => {
  const d = loadWatermark(undefined)
  assert.deepEqual(d, {enabled: false, style: 'bar', color: '#1b2a33', align: 'center', info: 'date', overPlace: 'bottom', showBrand: true})
  assert.equal(loadWatermark({enabled: true}).enabled, true)
  const p = loadWatermark({enabled: false, style: 'over', color: 'red', align: 'right', info: 'bogus', overPlace: 'top', showBrand: false})
  assert.equal(p.enabled, false)
  assert.equal(p.style, 'over')
  assert.equal(p.color, '#1b2a33')
  assert.equal(p.align, 'center')
  assert.equal(p.info, 'date')
  assert.equal(p.overPlace, 'bottom')
  assert.equal(p.showBrand, false)
})

test('EXIF APP1 段结构正确并能注入 JPEG', () => {
  const params = photoCameraParams(camera('mirrorless'), baseCtx.settings, {width: 1200, height: 800}, {
    place: '网上桂林', hour: 10.5, weather: 'clear', when: '2026:12:02 16:30:00',
  })
  const app1 = exifApp1(params)
  assert.equal(app1[0], 0xff)
  assert.equal(app1[1], 0xe1)
  // 大端长度 = payload.length + 2
  const len = (app1[2] << 8) | app1[3]
  assert.equal(len, app1.length - 4 + 2)
  assert.equal(String.fromCharCode(...app1.subarray(4, 10)), 'Exif\0\0')

  const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xdb, 0x00, 0x04, 0x01, 0x02, 0xff, 0xd9])
  const out = injectExif(jpeg, app1)
  assert.equal(out[0], 0xff)
  assert.equal(out[1], 0xd8)
  assert.equal(out[2], 0xff)
  assert.equal(out[3], 0xe1)
  assert.deepEqual(out.subarray(2 + app1.length), jpeg.subarray(2))
  // 幂等：再注入一次不应重复
  assert.equal(injectExif(out, app1), out)
  // 非法 JPEG 原样返回
  assert.equal(injectExif(new Uint8Array([1, 2, 3]), app1).length, 3)
})

test('photoCameraParams 等效焦距按传感器宽度换算', () => {
  const full = photoCameraParams(camera('mirrorless'), baseCtx.settings, {width: 1200, height: 800}, {place: '', hour: 0, weather: 'clear', when: ''})
  const pocket = photoCameraParams(camera('pocket'), baseCtx.settings, {width: 1200, height: 800}, {place: '', hour: 0, weather: 'clear', when: ''})
  assert.equal(full.focal35, full.focal) // 全画幅 1:1
  assert.ok(pocket.focal35 > pocket.focal) // 1 英寸约 2.7×
  assert.equal(full.make, '网上桂林')
  assert.equal(full.model, camera('mirrorless').name)
  assert.match(full.lens, /等效/)
})

test('mediaSidecar 输出完整相机参数 JSON', async () => {
  const params = photoCameraParams(camera('pocket'), baseCtx.settings, {width: 1920, height: 1080}, {place: '两江四湖', hour: 20.2, weather: 'mist', when: '2026-12-02T20:12:00Z'})
  const blob = mediaSidecar(params, {watermark: {style: 'bar'}})
  assert.equal(blob.type, 'application/json')
  const data = JSON.parse(await blob.text())
  assert.equal(data.schema, 'glol.media/1')
  assert.equal(data.camera.model, camera('pocket').name)
  assert.equal(data.exposure.iso, '400')
  assert.equal(data.exposure.shutter, '1/250')
  assert.equal(data.exposure.aperture, 'f/2.8')
  assert.equal(data.frame.width, 1920)
  assert.equal(data.scene.place, '两江四湖')
  assert.deepEqual(data.watermark, {style: 'bar'})
})

test('bar 横条接在照片下方，不覆盖照片区域', () => {
  const rects = []
  const g = new Proxy({}, {
    get(_t, key) {
      if (key === 'measureText') return () => ({width: 80})
      if (key === 'fillRect') return (...args) => rects.push(args)
      if (typeof key === 'string' && ['save', 'restore', 'fillText', 'drawImage'].includes(key)) return () => {}
      return undefined
    },
    set: () => true,
  })
  const prefs = {enabled: true, style: 'bar', color: '#1b2a33', align: 'center', info: 'date', overPlace: 'bottom', showBrand: true}
  drawWatermark(g, 1200, 800, prefs, baseCtx)
  assert.equal(rects.length, 1)
  const [, y, , h] = rects[0]
  assert.equal(y, 800)
  assert.equal(h, barHeight(800))
})

test('EXIF 日期格式、光圈小数、ExifVersion', () => {
  assert.equal(exifDate('2026:12:02 16:30:00'), '2026:12:02 16:30:00')
  assert.match(exifDate(new Date(2026, 11, 2, 9, 5, 7).toISOString()), /^2026:12:02 09:05:07$/)
  assert.equal(exifDate('bogus'), null)
  const params = {...photoCameraParams(camera('mirrorless'), {...baseCtx.settings, aperture: 2.8}, {width: 10, height: 10}, {place: '', hour: 0, weather: 'clear', when: '2026-12-02T08:00:00Z'})}
  const app1 = exifApp1(params)
  const tiff = app1.subarray(10)
  const view = new DataView(tiff.buffer, tiff.byteOffset, tiff.byteLength)
  const read = off => {
    const out = new Map()
    const n = view.getUint16(off, true)
    for (let i = 0; i < n; i++) {
      const at = off + 2 + i * 12
      out.set(view.getUint16(at, true), {type: view.getUint16(at + 2, true), count: view.getUint32(at + 4, true), value: view.getUint32(at + 8, true), at})
    }
    return out
  }
  const ifd0 = read(8)
  const make = ifd0.get(0x010f)
  assert.ok(Array.from(tiff.subarray(make.value, make.value + make.count - 1)).every(b => b >= 0x20 && b < 0x7f), 'Make 必须是 ASCII')
  const exif = read(ifd0.get(0x8769).value)
  const tags = [...exif.keys()]
  assert.deepEqual(tags, [...tags].sort((a, b) => a - b))
  assert.ok(exif.has(0x9000))
  const f = exif.get(0x829d).value
  assert.equal(view.getUint32(f, true) / view.getUint32(f + 4, true), 2.8)
  const dto = exif.get(0x9003)
  assert.equal(dto.count, 20)
})
