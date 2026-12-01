// 相机机身表（IDOK-182 / IDOK-188）：每台机器的传感器、可调范围、开关能力与录制档位。
// 品牌统一为 GLI，机身只保留两类：全画幅单反（可换镜头）与 Pocket 口袋云台。
// ID 沿用历史命名（mirrorless / pocket），展示名与品牌以这里为准，避免动到存档与 glTF 资源。
// 所有范围都按真实机型量级写；UI 只显示这台机器支持的项，成像按这里的传感器/ISO 出噪声。

export type BodyId = 'mirrorless' | 'pocket'

/** 录制档位：分辨率 + 帧率 + 码率；容器固定 MP4。 */
export interface VideoPreset {
  label: string
  width: number
  height: number
  fps: number
  bitrate: number
}

export interface CameraBody {
  id: BodyId
  name: string
  short: string
  /** 一句卖点，挂在读数卡第二行 */
  tagline: string
  sensor: string
  baseIso: number
  /** ISO 挡位（跟真机一样是一挡一挡的） */
  iso: number[]
  /** 快门：秒。1/8000 = 0.000125 */
  shutter: number[]
  /** 光圈挡位，没有可换光圈的机器留空 */
  aperture: number[]
  /** 等效焦距 mm，step 是滑杆的步长 */
  focal: {min: number; max: number; step: number; fixed?: boolean}
  /** 数码变焦上限（1 = 不放大） */
  zoomMax: number
  /** 白平衡范围（K） */
  wb: {min: number; max: number; step: number}
  /** 曝光补偿范围（EV） */
  ev: {min: number; max: number; step: number}
  formats: ('jpeg' | 'png')[]
  raw: boolean
  macro: boolean
  wide: boolean
  level: boolean
  grid: boolean
  /** 录制档位，第一条是默认档 */
  video: {presets: VideoPreset[]}
  /** 机身尺寸（米），程序化占位模型用 */
  size: [number, number, number]
  lens: {length: number; radius: number} | null
  color: {body: string; accent: string; metal: string; grip: string}
}

const SHUTTER_FAST = [1 / 8000, 1 / 4000, 1 / 2000, 1 / 1000, 1 / 500, 1 / 250, 1 / 125, 1 / 60, 1 / 30, 1 / 15, 1 / 8, 1 / 4]
const SHUTTER_SLOW = [1 / 2, 1, 2, 4, 8, 15, 30]

const preset = (label: string, width: number, height: number, fps: number, bitrate: number): VideoPreset => ({label, width, height, fps, bitrate})

export const CAMERAS: Record<BodyId, CameraBody> = {
  mirrorless: {
    id: 'mirrorless',
    name: 'GLI 单反',
    short: '单反',
    tagline: '全画幅 · 可换镜头 · 专业档位齐',
    sensor: '全画幅 36×24mm',
    baseIso: 100,
    iso: [100, 200, 400, 800, 1600, 3200, 6400, 12800, 25600, 51200],
    shutter: [...SHUTTER_FAST, ...SHUTTER_SLOW],
    aperture: [1.4, 2, 2.8, 4, 5.6, 8, 11, 16],
    focal: {min: 24, max: 120, step: 1},
    zoomMax: 3,
    wb: {min: 2500, max: 10000, step: 100},
    ev: {min: -3, max: 3, step: 1 / 3},
    formats: ['jpeg', 'png'],
    raw: true,
    macro: false,
    wide: false,
    level: true,
    grid: true,
    video: {presets: [preset('4K 30', 3840, 2160, 30, 24000000), preset('4K 24', 3840, 2160, 24, 20000000), preset('1080 60', 1920, 1080, 60, 16000000)]},
    size: [0.12, 0.085, 0.065],
    lens: {length: 0.07, radius: 0.032},
    color: {body: '#454b54', accent: '#e2dcd0', metal: '#d6dce3', grip: '#2c3037'},
  },
  pocket: {
    id: 'pocket',
    name: 'GLI Pocket',
    short: 'Pocket',
    tagline: '1 英寸底 · 三轴云台 · 单手稳拍',
    sensor: '1 英寸 20mm',
    baseIso: 100,
    iso: [100, 200, 400, 800, 1600, 3200, 6400],
    shutter: [1 / 4000, 1 / 2000, 1 / 1000, 1 / 500, 1 / 250, 1 / 120, 1 / 60, 1 / 30, 1 / 8, 1 / 2, 1, 2],
    aperture: [2, 2.8, 4, 5.6, 8, 11],
    focal: {min: 20, max: 40, step: 1},
    zoomMax: 4,
    wb: {min: 2500, max: 8000, step: 100},
    ev: {min: -2, max: 2, step: 1 / 3},
    formats: ['jpeg', 'png'],
    raw: true,
    macro: false,
    wide: false,
    level: true,
    grid: true,
    video: {presets: [preset('4K 60', 3840, 2160, 60, 28000000), preset('4K 30', 3840, 2160, 30, 22000000), preset('1080 120', 1920, 1080, 120, 18000000)]},
    size: [0.035, 0.125, 0.035],
    lens: {length: 0.012, radius: 0.011},
    color: {body: '#4b525c', accent: '#efe8d8', metal: '#d6dce3', grip: '#30343a'},
  },
}

export const BODY_IDS: BodyId[] = ['mirrorless', 'pocket']

export function camera(id: BodyId): CameraBody {
  return CAMERAS[id]
}

/** MediaRecorder 的 MP4 候选 mime（IDOK-211：录像固定 MP4，编不出来才退 WebM）。 */
export const MP4_MIMES = ['video/mp4;codecs=avc1.42E01E,mp4a.40.2', 'video/mp4;codecs=avc1.42E01E', 'video/mp4']

export function videoPreset(body: CameraBody, index: number): VideoPreset {
  return body.video.presets[Math.min(Math.max(index, 0), body.video.presets.length - 1)]
}

/** 白平衡预设：读数是色温，按钮给个好记的名字。 */
export const WB_PRESETS: [string, number][] = [
  ['烛光', 2700],
  ['白炽', 3200],
  ['日光', 5500],
  ['阴天', 6500],
  ['阴影', 7500],
  ['晴天阴影', 9000],
]

/** 快门显示：1/8000 → "1/8000"，2 → "2s" */
export function shutterLabel(seconds: number): string {
  if (seconds >= 1) return `${seconds % 1 ? seconds.toFixed(1) : seconds}s`
  return `1/${Math.round(1 / seconds)}`
}

export function isoLabel(iso: number): string {
  return String(Math.round(iso))
}

export function focalLabel(mm: number): string {
  return `${Math.round(mm)}mm`
}

/** 最近一挡（ISO/光圈/快门都是挡位表，滑杆只负责选最接近的挡） */
export function nearest<T>(list: T[], value: number, pick: (item: T) => number): T {
  let best = list[0]
  let gap = Infinity
  for (const item of list) {
    const d = Math.abs(pick(item) - value)
    if (d < gap) {
      gap = d
      best = item
    }
  }
  return best
}

/** 焦距 → 垂直 FOV（度）。按 24mm 高（全画幅）折算，等效焦距本来就是按这个口径给的。 */
export function focalToFov(mm: number): number {
  const sensorHeight = 24
  return (2 * Math.atan(sensorHeight / 2 / mm) * 180) / Math.PI
}

/** 机身几何尺寸（米）：Pocket 是手柄高度，单反含镜头长度 */
export function bodyBox(body: CameraBody): [number, number, number] {
  return body.size
}

/** 测光基准：默认挡位（ISO 基础感光、1/125、第三挡光圈）= 场景正常曝光。 */
export const METER_SHUTTER = 1 / 125
export function meterAperture(body: CameraBody): number | null {
  return body.aperture.length ? body.aperture[Math.min(2, body.aperture.length - 1)] : null
}

/** 这台机器表里最接近 1/125 的那一挡（1/120 之类），默认停在这里 = 0 档。 */
export function meterShutter(body: CameraBody): number {
  return nearest(body.shutter, Math.log2(METER_SHUTTER), value => Math.log2(value))
}

/**
 * 手动曝光相对测光基准差多少档（IDOK-182）：ISO 翻倍 +1，快门慢一倍 +1，光圈大一档（f 值 ÷√2）+1。
 * 跟真机一样三者互相抵消：ISO 加两档、快门快两档 = 亮度不变、噪点变多。
 */
export function meterStops(body: CameraBody, iso: number, shutter: number, aperture: number | null): number {
  const ref = meterAperture(body)
  const av = aperture && ref ? 2 * Math.log2(ref / aperture) : 0
  return Math.log2(iso / body.baseIso) + Math.log2(shutter / meterShutter(body)) + av
}

/** 超广角模式：等效焦距 ×0.7（16mm → 11mm），FOV 真的变宽。 */
export const WIDE_FACTOR = 0.7

/** 传感器面积（mm²）——噪声强度按它归一 */
export function sensorArea(body: CameraBody): number {
  return body.id === 'mirrorless' ? 36 * 24 : 13.2 * 8.8
}
