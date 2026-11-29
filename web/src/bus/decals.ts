/**
 * 公交贴花图集（按线路共享，1024×512）：车牌、朱砂线路印、投币/刷卡标签、爱心专座、
 * 车门上下车提示、小心夹手、「网上桂林 · 山水印」字标、驾驶仪表面板。
 */
import * as THREE from 'three'
import type { UvRect } from './geometry-kit.ts'

export const DECAL_W = 1024
export const DECAL_H = 512

export interface AtlasRect {
  readonly x: number
  readonly y: number
  readonly w: number
  readonly h: number
}

export const DECAL = {
  plate: { x: 0, y: 0, w: 448, h: 128 },
  seal: { x: 456, y: 0, w: 128, h: 128 },
  coin: { x: 592, y: 0, w: 224, h: 128 },
  reader: { x: 824, y: 0, w: 200, h: 60 },
  priority: { x: 824, y: 66, w: 200, h: 62 },
  doorIn: { x: 0, y: 136, w: 256, h: 96 },
  doorOut: { x: 264, y: 136, w: 256, h: 96 },
  pinch: { x: 528, y: 136, w: 160, h: 140 },
  gauge: { x: 696, y: 136, w: 328, h: 120 },
  wordmark: { x: 0, y: 288, w: 640, h: 112 },
} as const satisfies Record<string, AtlasRect>

/** 画布矩形 → 纹理 UV（flipY：v = 1 - y/H）。 */
export function atlasUv(r: AtlasRect, W = DECAL_W, H = DECAL_H): UvRect {
  return [r.x / W, 1 - (r.y + r.h) / H, (r.x + r.w) / W, 1 - r.y / H]
}

const FONT = '"PingFang SC","Noto Sans SC","Microsoft YaHei",sans-serif'
const FONT_BRUSH = '"STKaiti","KaiTi","Kaiti SC","Noto Serif SC","Songti SC",serif'

/** 线路号数字（'2路' → '2'）。 */
export function routeDigits(routeCode: string): string {
  const d = routeCode.replace(/\D/g, '')
  return d.length > 0 ? d : routeCode.slice(0, 2)
}

/** 车牌号：桂C·{两位线路}{639}，2 路 → 桂C·02639，11 路 → 桂C·11639。 */
export function plateText(routeCode: string): string {
  return `桂C·${routeDigits(routeCode).padStart(2, '0').slice(-2)}639`
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  ctx.beginPath()
  ctx.moveTo(x + r, y)
  ctx.lineTo(x + w - r, y)
  ctx.quadraticCurveTo(x + w, y, x + w, y + r)
  ctx.lineTo(x + w, y + h - r)
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h)
  ctx.lineTo(x + r, y + h)
  ctx.quadraticCurveTo(x, y + h, x, y + h - r)
  ctx.lineTo(x, y + r)
  ctx.quadraticCurveTo(x, y, x + r, y)
  ctx.closePath()
}

function fitText(ctx: CanvasRenderingContext2D, text: string, weight: string, px: number, font: string, maxW: number): void {
  let size = px
  ctx.font = `${weight} ${size}px ${font}`
  while (size > 8 && ctx.measureText(text).width > maxW) {
    size -= 1
    ctx.font = `${weight} ${size}px ${font}`
  }
}

function centerText(ctx: CanvasRenderingContext2D, text: string, cx: number, cy: number): void {
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.fillText(text, cx, cy)
}

function drawPlate(ctx: CanvasRenderingContext2D, r: AtlasRect, text: string): void {
  // 大型新能源号牌风格：黄绿双拼底、黑字、白细边
  roundRect(ctx, r.x + 2, r.y + 4, r.w - 4, r.h - 8, 10)
  ctx.save()
  ctx.clip()
  ctx.fillStyle = '#e6c21e'
  ctx.fillRect(r.x, r.y, r.w * 0.3, r.h)
  const g = ctx.createLinearGradient(r.x + r.w * 0.3, 0, r.x + r.w, 0)
  g.addColorStop(0, '#5cb85a')
  g.addColorStop(1, '#3e9a4c')
  ctx.fillStyle = g
  ctx.fillRect(r.x + r.w * 0.3, r.y, r.w * 0.7, r.h)
  ctx.restore()
  ctx.strokeStyle = '#f4f4ee'
  ctx.lineWidth = 4
  roundRect(ctx, r.x + 9, r.y + 11, r.w - 18, r.h - 22, 7)
  ctx.stroke()
  ctx.fillStyle = '#111512'
  fitText(ctx, text, '700', 76, FONT, r.w - 50)
  centerText(ctx, text, r.x + r.w / 2, r.y + r.h / 2 + 3)
  // 铆钉
  ctx.fillStyle = '#c8cbc6'
  for (const dx of [0.2, 0.8]) {
    ctx.beginPath()
    ctx.arc(r.x + r.w * dx, r.y + 18, 4, 0, Math.PI * 2)
    ctx.fill()
  }
}

function drawSeal(ctx: CanvasRenderingContext2D, r: AtlasRect, digits: string): void {
  const pad = 6
  roundRect(ctx, r.x + pad, r.y + pad, r.w - pad * 2, r.h - pad * 2, 12)
  ctx.fillStyle = '#b9412e'
  ctx.fill()
  ctx.strokeStyle = '#f2ede2'
  ctx.lineWidth = 4
  roundRect(ctx, r.x + 15, r.y + 15, r.w - 30, r.h - 30, 7)
  ctx.stroke()
  ctx.fillStyle = '#f2ede2'
  fitText(ctx, digits, '800', 66, FONT_BRUSH, r.w - 44)
  centerText(ctx, digits, r.x + r.w / 2, r.y + r.h * 0.43)
  ctx.font = `700 22px ${FONT_BRUSH}`
  centerText(ctx, '路 · 桂林', r.x + r.w / 2, r.y + r.h * 0.78)
  // 印泥斑驳：随机擦除细点
  ctx.save()
  ctx.globalCompositeOperation = 'destination-out'
  let s = digits.charCodeAt(0) * 977 + 13
  for (let i = 0; i < 90; i++) {
    s = (s * 1103515245 + 12345) & 0x7fffffff
    const px = r.x + pad + (s % (r.w - pad * 2))
    s = (s * 1103515245 + 12345) & 0x7fffffff
    const py = r.y + pad + (s % (r.h - pad * 2))
    ctx.fillStyle = `rgba(0,0,0,${0.25 + (s % 50) / 100})`
    ctx.fillRect(px, py, 1 + (s % 3), 1 + ((s >> 3) % 2))
  }
  ctx.restore()
}

function drawSticker(
  ctx: CanvasRenderingContext2D,
  r: AtlasRect,
  bg: string,
  fg: string,
  title: string,
  sub: string,
  titlePx: number,
): void {
  roundRect(ctx, r.x + 3, r.y + 3, r.w - 6, r.h - 6, 12)
  ctx.fillStyle = bg
  ctx.fill()
  ctx.strokeStyle = 'rgba(255,255,255,0.55)'
  ctx.lineWidth = 2
  roundRect(ctx, r.x + 8, r.y + 8, r.w - 16, r.h - 16, 8)
  ctx.stroke()
  ctx.fillStyle = fg
  if (sub) {
    fitText(ctx, title, '700', titlePx, FONT, r.w - 28)
    centerText(ctx, title, r.x + r.w / 2, r.y + r.h * 0.4)
    fitText(ctx, sub, '500', Math.round(titlePx * 0.42), FONT, r.w - 28)
    centerText(ctx, sub, r.x + r.w / 2, r.y + r.h * 0.76)
  } else {
    fitText(ctx, title, '700', titlePx, FONT, r.w - 28)
    centerText(ctx, title, r.x + r.w / 2, r.y + r.h / 2 + 1)
  }
}

function drawPinch(ctx: CanvasRenderingContext2D, r: AtlasRect): void {
  const cx = r.x + r.w / 2
  ctx.beginPath()
  ctx.moveTo(cx, r.y + 6)
  ctx.lineTo(r.x + r.w - 8, r.y + r.h * 0.72)
  ctx.lineTo(r.x + 8, r.y + r.h * 0.72)
  ctx.closePath()
  ctx.fillStyle = '#f0c419'
  ctx.fill()
  ctx.lineWidth = 6
  ctx.strokeStyle = '#151515'
  ctx.stroke()
  ctx.fillStyle = '#151515'
  ctx.font = `900 46px ${FONT}`
  centerText(ctx, '!', cx, r.y + r.h * 0.46)
  ctx.fillStyle = '#f0c419'
  roundRect(ctx, r.x + 10, r.y + r.h * 0.76, r.w - 20, r.h * 0.22, 6)
  ctx.fill()
  ctx.fillStyle = '#151515'
  fitText(ctx, '小心夹手', '700', 24, FONT, r.w - 30)
  centerText(ctx, '小心夹手', cx, r.y + r.h * 0.87)
}

function drawGauge(ctx: CanvasRenderingContext2D, r: AtlasRect): void {
  roundRect(ctx, r.x + 2, r.y + 2, r.w - 4, r.h - 4, 18)
  ctx.fillStyle = '#0c1416'
  ctx.fill()
  const cy = r.y + r.h / 2
  const dial = (cx: number, rad: number, frac: number) => {
    ctx.lineWidth = 5
    ctx.strokeStyle = 'rgba(95,211,224,0.35)'
    ctx.beginPath()
    ctx.arc(cx, cy, rad, Math.PI * 0.75, Math.PI * 2.25)
    ctx.stroke()
    ctx.strokeStyle = '#5fd3e0'
    ctx.beginPath()
    ctx.arc(cx, cy, rad, Math.PI * 0.75, Math.PI * (0.75 + 1.5 * frac))
    ctx.stroke()
    for (let i = 0; i <= 10; i++) {
      const a = Math.PI * (0.75 + 0.15 * i)
      ctx.lineWidth = i % 5 === 0 ? 3 : 1.5
      ctx.beginPath()
      ctx.moveTo(cx + Math.cos(a) * (rad - 12), cy + Math.sin(a) * (rad - 12))
      ctx.lineTo(cx + Math.cos(a) * (rad - 4), cy + Math.sin(a) * (rad - 4))
      ctx.stroke()
    }
  }
  dial(r.x + 62, 44, 0.32)
  dial(r.x + r.w - 62, 44, 0.78)
  // 中央 LCD
  roundRect(ctx, r.x + 122, r.y + 22, r.w - 244, r.h - 44, 6)
  ctx.fillStyle = '#123236'
  ctx.fill()
  ctx.fillStyle = '#9ff0f4'
  ctx.font = `700 26px ${FONT}`
  centerText(ctx, 'READY', r.x + r.w / 2, cy - 12)
  ctx.font = `500 16px ${FONT}`
  centerText(ctx, 'SOC 78%', r.x + r.w / 2, cy + 16)
}

function drawWordmark(ctx: CanvasRenderingContext2D, r: AtlasRect): void {
  ctx.fillStyle = '#1e3230'
  fitText(ctx, '网上桂林 · 山水印', '700', 66, FONT_BRUSH, r.w - 130)
  ctx.textAlign = 'left'
  ctx.textBaseline = 'middle'
  ctx.fillText('网上桂林 · 山水印', r.x + 12, r.y + r.h / 2 + 2)
  const sx = r.x + r.w - 96
  const sy = r.y + 18
  roundRect(ctx, sx, sy, 76, 76, 6)
  ctx.fillStyle = '#b9412e'
  ctx.fill()
  ctx.fillStyle = '#f2ede2'
  ctx.font = `700 30px ${FONT_BRUSH}`
  centerText(ctx, '山水', sx + 38, sy + 38)
}

export function createDecalTexture(routeCode: string): THREE.CanvasTexture {
  const canvas = document.createElement('canvas')
  canvas.width = DECAL_W
  canvas.height = DECAL_H
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('2D canvas unavailable for bus decals')
  ctx.clearRect(0, 0, DECAL_W, DECAL_H)
  const digits = routeDigits(routeCode)

  drawPlate(ctx, DECAL.plate, plateText(routeCode))
  drawSeal(ctx, DECAL.seal, digits)
  drawSticker(ctx, DECAL.coin, '#2c5f6b', '#f7f3ea', '投币 2 元', '不设找零 · 请自备零钱', 52)
  drawSticker(ctx, DECAL.reader, '#1e3230', '#f7f3ea', '刷卡 · 扫码', '', 30)
  drawSticker(ctx, DECAL.priority, '#c98e5a', '#fffaf0', '♥ 爱心专座', '', 30)
  drawSticker(ctx, DECAL.doorIn, '#2f7f5b', '#f7f3ea', '上车 ▲', '前门上车 · 刷卡投币', 44)
  drawSticker(ctx, DECAL.doorOut, '#b9412e', '#f7f3ea', '下车 ▼', '后门下车 · 请勿倚靠', 44)
  drawPinch(ctx, DECAL.pinch)
  drawGauge(ctx, DECAL.gauge)
  drawWordmark(ctx, DECAL.wordmark)

  const tex = new THREE.CanvasTexture(canvas)
  tex.colorSpace = THREE.SRGBColorSpace
  tex.anisotropy = 4
  tex.needsUpdate = true
  return tex
}
