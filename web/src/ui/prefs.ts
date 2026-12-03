// 玩家偏好（IDOK-178）：HUD 读数开关、第一/第三人称、自定义键位。
// 全部存在 localStorage 的一个 JSON 里，读失败就回到默认，任何一项坏了都不影响进游戏。

import {isStrictMobileDevice} from '../strict-mobile.ts'

export type StatsPrefs = {fps: boolean; net: boolean; online: boolean}
export type ViewMode = 'third' | 'first'
/** IDOK-182：相机装备。owned 是背包里的机身，equipped 是手上那台。 */
export type GearPrefs = {equipped: import('../gear/cameras').BodyId; owned: import('../gear/cameras').BodyId[]}
/** IDOK-256：手机按键布局。layout 是右下动作键的排法，scale 是按钮大小，mirror 把摇杆换到右边（左手模式）。 */
export type ThumbLayout = 'arc' | 'column' | 'corner'
export type ThumbPrefs = {layout: ThumbLayout; scale: number; mirror: boolean}
/** IDOK-447：环境声开关与独立音量（手机默认值为桌面的 60%）。 */
export type AmbientPrefs = {enabled: boolean; volume: number}
export const AMBIENT_MOBILE_VOLUME_RATIO = 0.6
export const THUMB_SCALE_MIN = 0.8
export const THUMB_SCALE_MAX = 1.15

// IDOK-水印：拍照水印样式。
//   bar = 底部纯色底图横条；over = 无底图、直接叠加在照片上。
export type WatermarkStyle = 'bar' | 'over'
// logo 在底图/叠加层里的水平位置：居中或居左（居左时右侧可带一条补充信息）。
export type WatermarkAlign = 'center' | 'left'
// 居左时右侧显示项：无 / 当前地面 / 今天日期 / 拍摄时段 / 拍摄滤镜。
export type WatermarkInfo = 'none' | 'ground' | 'date' | 'hour' | 'filter'
// 叠加（over）时 logo 落在照片的哪一处：中下或左侧。
export type WatermarkOverPlace = 'bottom' | 'left'
export type WatermarkPrefs = {
  /** 是否给成片加水印。 */
  enabled: boolean
  style: WatermarkStyle
  /** 纯色底图颜色（bar 模式的有效字段），形如 #rrggbb。 */
  color: string
  align: WatermarkAlign
  info: WatermarkInfo
  /** over 模式里 logo 的落点。 */
  overPlace: WatermarkOverPlace
  /** 水印文字/标志是否显示（logo + 项目名称总开关），关掉则只留底图/叠加信息。 */
  showBrand: boolean
}

export const WATERMARK_COLORS: [string, string][] = [
  ['#1b2a33', '墨青'],
  ['#000000', '墨黑'],
  ['#ffffff', '宣白'],
  ['#7a2e24', '朱砂'],
  ['#3c5a46', '松绿'],
]

// IDOK-真实世界：桂林真实时间 / 实时天气 / 3D 云。
//   三项都只在「个人预览」里生效，联机时自动锁定为全服统一时钟与天气。
export type RealWorldPrefs = {
  /** 用桂林墙上钟点驱动时辰（0..24）。 */
  realTime: boolean
  /** 用中国气象局实时天气驱动晴/雾/雨。 */
  realWeather: boolean
  /** 用体积感 3D 云团替代天空球上的 2D fbm 假云。 */
  clouds3d: boolean
}

export type Prefs = {autoFullscreen: boolean; stats: StatsPrefs; view: ViewMode; keys: Record<string, string[]>; gear: GearPrefs; thumb: ThumbPrefs; watermark: WatermarkPrefs; realWorld: RealWorldPrefs; ambient: AmbientPrefs}

export function defaultAmbientVolume(): number {
  return isStrictMobileDevice() ? AMBIENT_MOBILE_VOLUME_RATIO : 1
}

const STORAGE_KEY = 'glol.prefs'

export const DEFAULT_PREFS: Prefs = {
  autoFullscreen: true,
  stats: {fps: true, net: true, online: true},
  view: 'third',
  keys: {},
  gear: {equipped: 'mirrorless', owned: ['mirrorless', 'pocket']},
  thumb: {layout: 'arc', scale: 1, mirror: false},
  watermark: {enabled: false, style: 'bar', color: '#1b2a33', align: 'center', info: 'date', overPlace: 'bottom', showBrand: true},
  realWorld: {realTime: false, realWeather: false, clouds3d: true},
  ambient: {enabled: true, volume: 1},
}

let current: Prefs = load()
const listeners = new Set<(next: Prefs) => void>()

function defaults(): Prefs {
  return {...DEFAULT_PREFS, stats: {...DEFAULT_PREFS.stats}, keys: {}, gear: {equipped: DEFAULT_PREFS.gear.equipped, owned: [...DEFAULT_PREFS.gear.owned]}, thumb: {...DEFAULT_PREFS.thumb}, watermark: {...DEFAULT_PREFS.watermark}, realWorld: {...DEFAULT_PREFS.realWorld}, ambient: {enabled: DEFAULT_PREFS.ambient.enabled, volume: defaultAmbientVolume()}}
}

export function loadAmbientPrefs(raw: unknown): AmbientPrefs {
  const value = (raw && typeof raw === 'object' ? raw : {}) as Partial<AmbientPrefs>
  const enabled = typeof value.enabled === 'boolean' ? value.enabled : DEFAULT_PREFS.ambient.enabled
  const volume = typeof value.volume === 'number' && Number.isFinite(value.volume)
    ? Math.round(Math.min(1, Math.max(0, value.volume)) * 100) / 100
    : defaultAmbientVolume()
  return {enabled, volume}
}

function load(): Prefs {
  try {
    const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}') as Partial<Prefs> | null
    if (!raw || typeof raw !== 'object') return defaults()
    const stats = (raw.stats ?? {}) as Partial<StatsPrefs>
    const keys: Record<string, string[]> = {}
    if (raw.keys && typeof raw.keys === 'object') {
      for (const [action, codes] of Object.entries(raw.keys)) {
        if (!Array.isArray(codes)) continue
        const clean = codes.filter(code => typeof code === 'string' && /^[A-Za-z0-9]{2,24}$/.test(code))
        if (clean.length) keys[action] = clean
      }
    }
    return {
      stats: {
        fps: typeof stats.fps === 'boolean' ? stats.fps : DEFAULT_PREFS.stats.fps,
        net: typeof stats.net === 'boolean' ? stats.net : DEFAULT_PREFS.stats.net,
        online: typeof stats.online === 'boolean' ? stats.online : DEFAULT_PREFS.stats.online,
      },
      autoFullscreen: raw.autoFullscreen !== false,
      view: raw.view === 'first' ? 'first' : 'third',
      keys,
      gear: loadGear(raw.gear),
      thumb: loadThumb(raw.thumb),
      watermark: loadWatermark(raw.watermark),
      realWorld: loadRealWorld(raw.realWorld),
      ambient: loadAmbientPrefs(raw.ambient),
    }
  } catch {
    return defaults()
  }
}

export function loadThumb(raw: unknown): ThumbPrefs {
  const value = (raw && typeof raw === 'object' ? raw : {}) as Partial<ThumbPrefs>
  const layout: ThumbLayout = value.layout === 'column' || value.layout === 'corner' ? value.layout : 'arc'
  const scale = typeof value.scale === 'number' && Number.isFinite(value.scale)
    ? Math.round(Math.min(THUMB_SCALE_MAX, Math.max(THUMB_SCALE_MIN, value.scale)) * 100) / 100
    : 1
  return {layout, scale, mirror: value.mirror === true}
}

export function loadWatermark(raw: unknown): WatermarkPrefs {
  const fallback = DEFAULT_PREFS.watermark
  const value = (raw && typeof raw === 'object' ? raw : {}) as Partial<WatermarkPrefs>
  const style: WatermarkStyle = value.style === 'over' ? 'over' : fallback.style
  const align: WatermarkAlign = value.align === 'left' ? 'left' : fallback.align
  const info: WatermarkInfo = value.info === 'none' || value.info === 'ground' || value.info === 'date' || value.info === 'hour' || value.info === 'filter' ? value.info : fallback.info
  const overPlace: WatermarkOverPlace = value.overPlace === 'left' ? 'left' : fallback.overPlace
  const color = typeof value.color === 'string' && /^#[0-9a-fA-F]{6}$/.test(value.color) ? value.color : fallback.color
  return {
    enabled: value.enabled === true,
    style,
    color,
    align,
    info,
    overPlace,
    showBrand: value.showBrand !== false,
  }
}

export function loadRealWorld(raw: unknown): RealWorldPrefs {
  const fallback = DEFAULT_PREFS.realWorld
  const value = (raw && typeof raw === 'object' ? raw : {}) as Partial<RealWorldPrefs>
  return {
    realTime: typeof value.realTime === 'boolean' ? value.realTime : fallback.realTime,
    realWeather: typeof value.realWeather === 'boolean' ? value.realWeather : fallback.realWeather,
    clouds3d: typeof value.clouds3d === 'boolean' ? value.clouds3d : fallback.clouds3d,
  }
}

function loadGear(raw: unknown): GearPrefs {
  const fallback: GearPrefs = {equipped: DEFAULT_PREFS.gear.equipped, owned: [...DEFAULT_PREFS.gear.owned]}
  if (!raw || typeof raw !== 'object') return fallback
  const value = raw as Partial<GearPrefs>
  const valid = new Set<string>(DEFAULT_PREFS.gear.owned)
  const owned = Array.isArray(value.owned) ? value.owned.filter(id => valid.has(id)) : []
  const equipped = typeof value.equipped === 'string' && valid.has(value.equipped) ? value.equipped : fallback.equipped
  return {equipped: owned.includes(equipped) ? equipped : owned[0] ?? fallback.equipped, owned: owned.length ? owned : fallback.owned}
}

function persist() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(current))
  } catch {
    // 隐私模式/配额满：本次会话照旧生效，只是不落盘。
  }
}

export function prefs(): Prefs {
  return current
}

export function setPrefs(patch: (value: Prefs) => Prefs) {
  const next = patch(current)
  current = next
  persist()
  for (const listener of listeners) listener(current)
}

export function onPrefs(listener: (next: Prefs) => void) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}
