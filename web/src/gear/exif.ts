// 媒体文件携带相机参数（IDOK-水印 附加需求）。
//
// 浏览器没有现成的 EXIF 写入库，这里手写一个最小但标准的 EXIF 3.0 APP1 段，
// 直接注入 canvas.toBlob 产出的 JPEG，让照片本身（而不是旁车文件）带上机身、
// ISO、快门、光圈、焦距、白平衡、拍摄时间等参数。PNG/WebP/视频无法用 JPEG 的
// APP1 方案，统一用 mediaSidecar() 输出 JSON 旁车。

import {focalLabel, isoLabel, shutterLabel, type CameraBody} from './cameras'
import type {ShotSettings} from './capture'

/** 一份可写进媒体文件的相机参数。由机身 + 拍摄设置 + 场景组装。 */
export interface CameraParams {
  make: string
  model: string
  /** 机身 id（ASCII），EXIF 里中文机身名放不下时用它。 */
  modelId?: string
  lens: string
  iso: number
  /** 曝光时间，秒。 */
  shutter: number
  aperture: number | null
  /** 实际焦距，毫米。 */
  focal: number
  /** 等效 35mm 焦距，毫米。 */
  focal35: number
  whiteBalance: number
  width: number
  height: number
  place: string
  /** 拍摄地时辰（小时，含小数）。 */
  hour: number
  weather: string
  /** ISO 8601 拍摄时间。 */
  when: string
}

const enc = () => new TextEncoder()

function ascii(value: string): Uint8Array {
  const bytes = enc().encode(value)
  const out = new Uint8Array(bytes.length + 1)
  out.set(bytes)
  return out
}

function short(value: number): Uint8Array {
  const out = new Uint8Array(4)
  new DataView(out.buffer).setUint16(0, value & 0xffff, true)
  return out
}

function long(value: number): Uint8Array {
  const out = new Uint8Array(4)
  new DataView(out.buffer).setUint32(0, value >>> 0, true)
  return out
}

function rational(num: number, den: number): Uint8Array {
  const out = new Uint8Array(8)
  const view = new DataView(out.buffer)
  view.setUint32(0, Math.max(0, Math.round(num)) >>> 0, true)
  view.setUint32(4, Math.max(1, Math.round(den)) >>> 0, true)
  return out
}

/** 快门秒数 → EXIF 有理数（1/8000 之类）。 */
function exposureRational(seconds: number): Uint8Array {
  if (seconds >= 1) return rational(Math.round(seconds * 100), 100)
  // 取倒数并四舍五入到整数分母，1/8000、1/125 都能精确表达。
  return rational(1, Math.round(1 / seconds))
}

type Entry = {tag: number; type: number; count: number; data: Uint8Array}
const TYPE_ASCII = 2
const TYPE_SHORT = 3
const TYPE_LONG = 4
const TYPE_RATIONAL = 5
const TYPE_UNDEFINED = 7

/** EXIF 日期必须是 "YYYY:MM:DD HH:MM:SS"（本地时间，19 字符），ISO 8601 读图软件不认。 */
export function exifDate(when: string): string | null {
  if (/^\d{4}:\d{2}:\d{2} \d{2}:\d{2}:\d{2}$/.test(when)) return when
  const d = new Date(when)
  if (!Number.isFinite(d.getTime())) return null
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}:${pad(d.getMonth() + 1)}:${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
}

/** EXIF ASCII 字段只能放 7-bit 字符；中文机身名等放不进时用兜底值（中文参数仍在 JSON 旁车里）。 */
function asciiOr(value: string, fallback: string): string {
  return /^[\x20-\x7e]*$/.test(value) && value ? value : fallback
}

function concat(parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, part) => sum + part.length, 0)
  const out = new Uint8Array(total)
  let at = 0
  for (const part of parts) {
    out.set(part, at)
    at += part.length
  }
  return out
}

/** 构造一个 IFD；data ≤ 4 字节内联，否则放进 heap（堆地址写进 value 字段）。 */
function buildIfd(entries: Entry[], heap: Uint8Array[], heapStart: number): Uint8Array {
  const out = new Uint8Array(2 + entries.length * 12 + 4)
  const view = new DataView(out.buffer)
  view.setUint16(0, entries.length, true)
  entries.forEach((entry, index) => {
    const at = 2 + index * 12
    view.setUint16(at, entry.tag, true)
    view.setUint16(at + 2, entry.type, true)
    view.setUint32(at + 4, entry.count, true)
    if (entry.data.length <= 4) out.set(entry.data, at + 8)
    else {
      const offset = heapStart + heap.reduce((sum, item) => sum + item.length, 0)
      view.setUint32(at + 8, offset, true)
      heap.push(entry.data)
    }
  })
  view.setUint32(2 + entries.length * 12, 0, true) // 无下一个 IFD
  return out
}

/** 生成 TIFF（II 小端）+ Exif SubIFD，返回 Exif\0\0 + TIFF 的 APP1 负载。 */
function exifPayload(params: CameraParams): Uint8Array {
  const when = exifDate(params.when)
  const date = when ? ascii(when) : null
  // 条目按 tag 升序（TIFF 规范要求）。
  const exif: Entry[] = [
    {tag: 0x829a, type: TYPE_RATIONAL, count: 1, data: exposureRational(params.shutter)}, // ExposureTime
    ...(params.aperture ? [{tag: 0x829d, type: TYPE_RATIONAL, count: 1, data: rational(params.aperture * 10, 10)}] : []), // FNumber（f/2.8 不能取整成 3）
    {tag: 0x8827, type: TYPE_SHORT, count: 1, data: short(params.iso)}, // ISOSpeedRatings
    {tag: 0x9000, type: TYPE_UNDEFINED, count: 4, data: enc().encode('0232')}, // ExifVersion（必填）
    ...(date ? [{tag: 0x9003, type: TYPE_ASCII, count: date.length, data: date}] : []), // DateTimeOriginal
    {tag: 0x9209, type: TYPE_SHORT, count: 1, data: short(0)}, // Flash: 未闪
    {tag: 0x920a, type: TYPE_RATIONAL, count: 1, data: rational(params.focal * 10, 10)}, // FocalLength
    {tag: 0xa002, type: TYPE_LONG, count: 1, data: long(params.width)}, // PixelXDimension
    {tag: 0xa003, type: TYPE_LONG, count: 1, data: long(params.height)}, // PixelYDimension
    {tag: 0xa405, type: TYPE_SHORT, count: 1, data: short(params.focal35)}, // FocalLengthIn35mmFilm
  ]
  // IFD0 里放机身信息与指向 Exif SubIFD 的指针（指针值依赖条目数，先算好）。
  const make = ascii(asciiOr(params.make, 'Guilin Online'))
  const model = ascii(asciiOr(params.model, `GLOL ${params.modelId ?? 'camera'}`))
  const ifd0Count = date ? 5 : 4
  const ifd0Size = 2 + ifd0Count * 12 + 4
  const exifOffset = 8 + ifd0Size
  const heapStart = exifOffset + 2 + exif.length * 12 + 4
  const ifd0: Entry[] = [
    {tag: 0x010f, type: TYPE_ASCII, count: make.length, data: make}, // Make
    {tag: 0x0110, type: TYPE_ASCII, count: model.length, data: model}, // Model
    {tag: 0x0112, type: TYPE_SHORT, count: 1, data: short(1)}, // Orientation: 正向
    ...(date ? [{tag: 0x0132, type: TYPE_ASCII, count: date.length, data: date}] : []), // DateTime
    {tag: 0x8769, type: TYPE_LONG, count: 1, data: long(exifOffset)}, // ExifIFD 指针
  ]

  const header = new Uint8Array(8)
  header.set([0x49, 0x49], 0) // "II" 小端
  const headerView = new DataView(header.buffer)
  headerView.setUint16(2, 42, true) // TIFF magic
  headerView.setUint32(4, 8, true) // IFD0 偏移

  const heap: Uint8Array[] = []
  const ifd0Bytes = buildIfd(ifd0, heap, heapStart)
  const exifBytes = buildIfd(exif, heap, heapStart)
  const tiff = concat([header, ifd0Bytes, exifBytes, concat(heap)])
  return concat([enc().encode('Exif'), new Uint8Array([0, 0]), tiff])
}

/** 生成完整的 JPEG APP1 段（含 FF E1 与长度）。 */
export function exifApp1(params: CameraParams): Uint8Array {
  const payload = exifPayload(params)
  const segment = new Uint8Array(payload.length + 4)
  segment[0] = 0xff
  segment[1] = 0xe1
  new DataView(segment.buffer).setUint16(2, payload.length + 2, false) // 大端长度，含自身 2 字节
  segment.set(payload, 4)
  return segment
}

/** 把 EXIF APP1 插到 JPEG 的 SOI 之后；不合法/已含 Exif 的 JPEG 原样返回。 */
export function injectExif(jpeg: Uint8Array, segment: Uint8Array): Uint8Array {
  if (jpeg[0] !== 0xff || jpeg[1] !== 0xd8) return jpeg
  // 已有 Exif APP1 就不重复插入（canvas 产出一般没有，防御性处理）。
  if (jpeg[2] === 0xff && jpeg[3] === 0xe1) return jpeg
  const out = new Uint8Array(jpeg.length + segment.length)
  out.set(jpeg.subarray(0, 2), 0)
  out.set(segment, 2)
  out.set(jpeg.subarray(2), 2 + segment.length)
  return out
}

/** 给 JPEG Blob 写入 EXIF；返回新的 Blob（type 保持 image/jpeg）。 */
export async function writeJpegExif(blob: Blob, params: CameraParams): Promise<Blob> {
  const bytes = new Uint8Array(await blob.arrayBuffer())
  return new Blob([injectExif(bytes, exifApp1(params)) as BlobPart], {type: 'image/jpeg'})
}

/** JSON 旁车：PNG/WebP/视频用，也可随 JPEG 一起给可复制的参数副本。 */
export function mediaSidecar(params: CameraParams, extra: Record<string, unknown> = {}): Blob {
  const payload = {
    schema: 'glol.media/1',
    camera: {make: params.make, model: params.model, lens: params.lens},
    exposure: {
      iso: isoLabel(params.iso),
      shutter: shutterLabel(params.shutter),
      aperture: params.aperture ? `f/${params.aperture}` : null,
      whiteBalance: params.whiteBalance,
      focal: `${params.focal}mm`,
      focal35: `${params.focal35}mm`,
    },
    frame: {width: params.width, height: params.height},
    scene: {place: params.place, hour: params.hour, weather: params.weather},
    when: params.when,
    ...extra,
  }
  return new Blob([JSON.stringify(payload, null, 2)], {type: 'application/json'})
}

/** 由拍照机身与设置组装相机参数。 */
export function photoCameraParams(body: CameraBody, settings: ShotSettings, size: {width: number; height: number}, scene: {place: string; hour: number; weather: string; when: string}): CameraParams {
  const focal = body.focal.min
  // 等效 35mm：按传感器宽度相对全画幅的比例换算（全画幅 36mm / 1 英寸约 13.2mm）。
  const sensorWidth = body.id === 'mirrorless' ? 36 : 13.2
  const focal35 = Math.round(focal * (36 / sensorWidth))
  return {
    make: '网上桂林',
    model: body.name,
    modelId: body.id,
    lens: `${focalLabel(focal)} 等效 ${focal35}mm`,
    iso: settings.iso,
    shutter: settings.shutter,
    aperture: settings.aperture,
    focal,
    focal35,
    whiteBalance: settings.wb,
    width: size.width,
    height: size.height,
    place: scene.place,
    hour: scene.hour,
    weather: scene.weather,
    when: scene.when,
  }
}
