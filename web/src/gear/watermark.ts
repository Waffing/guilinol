// 拍照水印绘制模块（IDOK-水印）。
//
// 两种样式：
//   bar  —— 底部一条纯色底图，logo + 项目名居中，或 logo 居左、右侧带一项补充信息
//           （当前地面 / 今天日期 / 拍摄时段 / 拍摄滤镜）。
//   over —— 无底图，logo + 项目名直接叠加在照片上（中下或左侧）。
//
// 本模块只依赖 canvas 2D，方便用 node-canvas/纯函数做单元测试；logo 资源由调用方
// 以 HTMLImageElement|null 传入（未加载好时退化为纯文字水印）。

import type {WatermarkPrefs} from '../ui/prefs'
import {label} from '../look/time'
import {focalLabel, shutterLabel, type CameraBody} from './cameras'
import type {ShotSettings} from './capture'

/** 绘制水印所需的全部上下文（由 photo.ts 在按下快门时组装）。 */
export interface WatermarkContext {
  /** 当前地点名（放置水印上的项目名称处）。 */
  place: string
  /** 当前时间（小时，含小数），用于「拍摄时段」。 */
  hour: number
  /** 当前地面高度/描述；未提供时「当前地面」项退化为「—」。 */
  ground?: string | null
  /** 当前滤镜名（如「青绿」），用于「拍摄滤镜」项。 */
  filterName: string
  /** 拍摄用的相机机身与参数，用于纯文字信息兜底。 */
  body: CameraBody
  settings: ShotSettings
  /** 已加载的 logo 图片（同源 /brand/emblem-clear.webp）。 */
  logo?: HTMLImageElement | null
}

/** 底图横条中 logo 与文字的左右边距（按横条高度比例）。 */
export const BAR_PADDING_RATIO = 0.32
/** 底图横条高度占整张照片的比例。 */
export const BAR_HEIGHT_RATIO = 0.105
/** 纯文字兜底时项目名称字号（相对底图高度）。 */
export const NAME_FONT_RATIO = 0.34
/** 右侧补充信息字号（相对底图高度）。 */
export const INFO_FONT_RATIO = 0.26

/** 判断颜色是否需要在其上绘制浅色文字。宣白等亮色底图配深色字。 */
export function isLightColor(color: string): boolean {
  const hex = color.replace('#', '')
  if (!/^[0-9a-fA-F]{6}$/.test(hex)) return false
  const r = parseInt(hex.slice(0, 2), 16)
  const g = parseInt(hex.slice(2, 4), 16)
  const b = parseInt(hex.slice(4, 6), 16)
  // 相对亮度（sRGB 近似），> 0.6 视为亮色底。
  return (r * 0.299 + g * 0.587 + b * 0.114) / 255 > 0.6
}

/** 右侧补充信息文本：由 prefs 中的选项 + 拍摄上下文算出。 */
export function infoText(info: WatermarkPrefs['info'], ctx: WatermarkContext): string {
  switch (info) {
    case 'ground':
      return ctx.ground ? `地面 ${ctx.ground}` : '地面 —'
    case 'date': {
      const d = new Date()
      const pad = (n: number) => String(n).padStart(2, '0')
      return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
    }
    case 'hour':
      return label(ctx.hour)
    case 'filter':
      return ctx.filterName || '原片'
    default:
      return ''
  }
}

/** 拍摄参数摘要（水印里可选展示，也给媒体文件元数据复用）。 */
export function shotSummary(ctx: WatermarkContext): string {
  const {body, settings} = ctx
  return `${body.short} · ${shutterLabel(settings.shutter)} · ISO ${settings.iso} · ${focalLabel(body.focal.min)}`
}

/** 在 canvas 上绘制水印；只在 prefs.enabled 时真正落笔，返回是否绘制。 */
export function drawWatermark(g: CanvasRenderingContext2D, width: number, height: number, prefs: WatermarkPrefs, ctx: WatermarkContext): boolean {
  if (!prefs.enabled) return false
  if (prefs.style === 'over') drawOver(g, width, height, prefs, ctx)
  else drawBar(g, width, height, prefs, ctx)
  return true
}

/**
 * 底图横条模式。返回横条矩形，便于调用方把原图内容限制在其上方（如需）。
 */
export function drawBar(g: CanvasRenderingContext2D, width: number, height: number, prefs: WatermarkPrefs, ctx: WatermarkContext): {x: number; y: number; w: number; h: number} {
  const h = Math.max(28, Math.round(height * BAR_HEIGHT_RATIO))
  const y = height - h
  const pad = Math.max(10, Math.round(h * BAR_PADDING_RATIO))
  g.save()
  g.fillStyle = prefs.color
  g.fillRect(0, y, width, h)

  const dark = !isLightColor(prefs.color)
  const primary = dark ? '#ffffff' : '#1a1a1a'
  const secondary = dark ? 'rgba(255,255,255,0.78)' : 'rgba(26,26,26,0.72)'
  g.textBaseline = 'middle'

  const info = prefs.align === 'left' ? infoText(prefs.info, ctx) : ''
  const brandWidth = Math.round(h * 0.95)
  const nameFont = Math.max(11, Math.round(h * NAME_FONT_RATIO))
  const name = prefs.showBrand ? ctx.place || '网上桂林' : ''

  const drawBrand = (cx: number, anchor: CanvasTextAlign) => {
    if (!prefs.showBrand) return
    g.font = `600 ${nameFont}px "PingFang SC","Microsoft YaHei",sans-serif`
    const tw = g.measureText(name).width
    const gap = Math.max(6, Math.round(h * 0.18))
    const logo = ctx.logo
    const total = (logo && logo.complete && logo.naturalWidth > 0 ? brandWidth : 0) + (tw > 0 ? gap + tw : 0)
    let x = anchor === 'center' ? cx - total / 2 : cx
    if (logo && logo.complete && logo.naturalWidth > 0) {
      const lh = Math.round(h * 0.62)
      const lw = Math.round(lh * logo.naturalWidth / logo.naturalHeight)
      g.drawImage(logo, x, y + (h - lh) / 2, lw, lh)
      x += lw + gap
    }
    if (tw > 0) {
      g.fillStyle = primary
      g.textAlign = 'left'
      g.fillText(name, x, y + h / 2)
    }
  }

  if (prefs.align === 'center') {
    g.textAlign = 'center'
    drawBrand(width / 2, 'center')
  } else {
    g.textAlign = 'left'
    drawBrand(pad, 'left')
    if (info) {
      g.font = `500 ${Math.max(10, Math.round(h * INFO_FONT_RATIO))}px "PingFang SC","Microsoft YaHei",sans-serif`
      g.fillStyle = secondary
      g.textAlign = 'right'
      g.fillText(info, width - pad, y + h / 2)
    }
  }
  g.restore()
  return {x: 0, y, w: width, h}
}

/** 无底图叠加模式：logo + 项目名带半透明阴影叠在照片上（中下或左侧）。 */
export function drawOver(g: CanvasRenderingContext2D, width: number, height: number, prefs: WatermarkPrefs, ctx: WatermarkContext): void {
  const unit = Math.max(width, height) / 1600
  const logoSize = Math.round(unit * 92)
  const nameFont = Math.max(13, Math.round(unit * 34))
  const pad = Math.round(unit * 34)
  const gap = Math.round(unit * 14)
  const place = prefs.overPlace === 'left' ? 'left' : 'bottom'
  let x: number
  let y: number
  if (place === 'left') {
    x = pad
    y = height / 2 - logoSize / 2
  } else {
    x = width / 2
    y = height - pad - logoSize
  }
  g.save()
  g.textBaseline = 'middle'
  g.shadowColor = 'rgba(0,0,0,0.55)'
  g.shadowBlur = Math.round(unit * 10)
  const logo = ctx.logo
  const name = prefs.showBrand ? ctx.place || '网上桂林' : ''
  g.font = `600 ${nameFont}px "PingFang SC","Microsoft YaHei",sans-serif`
  const tw = g.measureText(name).width
  const hasLogo = !!(logo && logo.complete && logo.naturalWidth > 0)
  const total = (hasLogo ? logoSize : 0) + (tw > 0 ? gap + tw : 0)
  let left = place === 'left' ? x : x - total / 2
  if (hasLogo) {
    g.drawImage(logo!, left, y, logoSize, logoSize)
    left += logoSize + gap
  }
  if (tw > 0) {
    g.fillStyle = '#ffffff'
    g.textAlign = 'left'
    g.fillText(name, left, y + logoSize / 2)
  }
  g.restore()
}
