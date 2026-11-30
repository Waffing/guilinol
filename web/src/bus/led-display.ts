/**
 * 每车 LED 点阵牌图集（512×256，单张 CanvasTexture）：
 *  - front（0,0,512,72）  前额线路牌：线路号 + 起讫站 + 下一站/到站
 *  - rear （0,72,256,72） 后牌：线路号 + 起讫站
 *  - side （256,72,256,52）右侧前门旁：线路号 + 下一站
 *  - cabin（0,144,512,84）车内报站屏：上 62px 主信息 + 「有客下车」，下 22px 滚动字幕
 * 仅在线路/站名/到站状态/下车铃变化时重绘（脏检查不分配）。
 */
import * as THREE from 'three'
import type { UvRect } from './geometry-kit.ts'
import type { LedTickerBand } from './materials.ts'
import type { BusVisualState } from './types.ts'

export const LED_W = 512
export const LED_H = 256

export interface LedRect {
  readonly x: number
  readonly y: number
  readonly w: number
  readonly h: number
}

export const LED_RECT = {
  front: { x: 0, y: 0, w: 512, h: 72 },
  rear: { x: 0, y: 72, w: 256, h: 72 },
  side: { x: 256, y: 72, w: 256, h: 52 },
  cabin: { x: 0, y: 144, w: 512, h: 84 },
} as const satisfies Record<string, LedRect>

const TICKER_H = 22
const TICKER_Y = LED_RECT.cabin.y + LED_RECT.cabin.h - TICKER_H

/** 滚动字幕所在纹理 v 区间（略内缩，避免邻行采样串色）。 */
export const LED_TICKER_BAND: LedTickerBand = {
  v0: 1 - (TICKER_Y + TICKER_H - 0.5) / LED_H,
  v1: 1 - (TICKER_Y + 0.5) / LED_H,
}

export function ledUv(r: LedRect): UvRect {
  return [r.x / LED_W, 1 - (r.y + r.h) / LED_H, (r.x + r.w) / LED_W, 1 - r.y / LED_H]
}

const FONT = '"PingFang SC","Noto Sans SC","Microsoft YaHei",sans-serif'
const AMBER = '#ffb02e'
const AMBER_DIM = '#c98419'
const BG = '#120c06'
const RED = '#ff3b2a'

/** 「十字街 · 象山 · … · 王城」→「十字街 ⇄ 王城」。 */
export function terminiText(subtitle: string): string {
  const parts = subtitle
    .split(/[·・|/]/)
    .map(s => s.trim())
    .filter(s => s.length > 0)
  if (parts.length >= 2) return `${parts[0]} ⇄ ${parts[parts.length - 1]}`
  return parts[0] ?? ''
}

export function routeLabel(routeCode: string): string {
  return routeCode.endsWith('路') ? routeCode : `${routeCode}路`
}

function fit(ctx: CanvasRenderingContext2D, text: string, px: number, maxW: number, weight = '700'): number {
  let size = px
  ctx.font = `${weight} ${size}px ${FONT}`
  while (size > 9 && ctx.measureText(text).width > maxW) {
    size -= 1
    ctx.font = `${weight} ${size}px ${FONT}`
  }
  return ctx.measureText(text).width
}

function panel(ctx: CanvasRenderingContext2D, r: LedRect): void {
  ctx.fillStyle = BG
  ctx.fillRect(r.x, r.y, r.w, r.h)
}

export interface LedDisplay {
  readonly texture: THREE.CanvasTexture
  /** 若内容变化则重绘并返回 true。 */
  update(state: BusVisualState): boolean
  dispose(): void
}

export function createLedDisplay(initialRouteCode: string): LedDisplay {
  const canvas = document.createElement('canvas')
  canvas.width = LED_W
  canvas.height = LED_H
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('2D canvas unavailable for bus LED')
  const texture = new THREE.CanvasTexture(canvas)
  texture.colorSpace = THREE.SRGBColorSpace
  texture.anisotropy = 4

  let routeCode = initialRouteCode
  let subtitle = ''
  let nextStop = ''
  let curStop = ''
  let arriving = false
  let approaching = false
  let bell = false
  let drawn = false

  function stopLine(): string {
    if (arriving && curStop) return `到站 ${curStop}`
    if (nextStop) return `下一站 ${nextStop}`
    return '网上桂林 · 山水公交'
  }

  function cabinLine(): string {
    const head = routeLabel(routeCode)
    if (arriving && curStop) return `${head} · 到站：${curStop}`
    if (approaching && nextStop) return `${head} · 前方到站：${nextStop}`
    if (nextStop) return `${head} · 下一站：${nextStop}`
    return `${head} · 网上桂林 欢迎乘车`
  }

  function draw(): void {
    if (!ctx) return
    ctx.clearRect(0, 0, LED_W, LED_H)
    ctx.textBaseline = 'middle'
    const route = routeLabel(routeCode)
    const termini = terminiText(subtitle)

    // 前牌
    const fr = LED_RECT.front
    panel(ctx, fr)
    ctx.fillStyle = AMBER
    ctx.textAlign = 'left'
    const rw = fit(ctx, route, 58, 150, '800')
    ctx.fillText(route, fr.x + 10, fr.y + fr.h / 2 + 2)
    const tx = fr.x + 22 + rw
    const tw = fr.w - (tx - fr.x) - 10
    ctx.fillStyle = AMBER
    fit(ctx, termini || route, 28, tw)
    ctx.fillText(termini || route, tx, fr.y + 20)
    ctx.fillStyle = AMBER_DIM
    fit(ctx, stopLine(), 24, tw, '600')
    ctx.fillText(stopLine(), tx, fr.y + 52)

    // 后牌
    const rr = LED_RECT.rear
    panel(ctx, rr)
    ctx.fillStyle = AMBER
    const rrw = fit(ctx, route, 54, 120, '800')
    ctx.fillText(route, rr.x + 8, rr.y + rr.h / 2 + 2)
    ctx.fillStyle = AMBER_DIM
    const rtx = rr.x + 16 + rrw
    const parts = termini.split(' ⇄ ')
    fit(ctx, parts[0] ?? '', 22, rr.w - (rtx - rr.x) - 6, '600')
    ctx.fillText(parts[0] ?? '', rtx, rr.y + 22)
    fit(ctx, parts[1] ?? '', 22, rr.w - (rtx - rr.x) - 6, '600')
    ctx.fillText(parts[1] ?? '', rtx, rr.y + 50)

    // 侧牌
    const sr = LED_RECT.side
    panel(ctx, sr)
    ctx.fillStyle = AMBER
    const srw = fit(ctx, route, 40, 90, '800')
    ctx.fillText(route, sr.x + 6, sr.y + sr.h / 2 + 2)
    ctx.fillStyle = AMBER_DIM
    fit(ctx, stopLine(), 20, sr.w - srw - 20, '600')
    ctx.fillText(stopLine(), sr.x + srw + 14, sr.y + sr.h / 2 + 1)

    // 车内报站屏
    const cr = LED_RECT.cabin
    panel(ctx, cr)
    const bellW = 116
    const mainH = cr.h - TICKER_H
    ctx.fillStyle = arriving || approaching ? '#ffc65a' : AMBER
    fit(ctx, cabinLine(), 36, cr.w - bellW - 22)
    ctx.textAlign = 'left'
    ctx.fillText(cabinLine(), cr.x + 10, cr.y + mainH / 2 + 2)
    // 「有客下车」灯区
    const bx = cr.x + cr.w - bellW - 4
    const by = cr.y + 6
    const bh = mainH - 12
    if (bell) {
      ctx.fillStyle = RED
      ctx.fillRect(bx, by, bellW, bh)
      ctx.fillStyle = '#fff4ec'
    } else {
      ctx.strokeStyle = '#4a1610'
      ctx.lineWidth = 2
      ctx.strokeRect(bx + 1, by + 1, bellW - 2, bh - 2)
      ctx.fillStyle = '#5a1d14'
    }
    ctx.textAlign = 'center'
    fit(ctx, '有客下车', 26, bellW - 12, '800')
    ctx.fillText('有客下车', bx + bellW / 2, by + bh / 2 + 1)
    // 滚动字幕（恰好一个周期铺满 512px，着色器 fract 无缝循环）
    ctx.fillStyle = '#0c0803'
    ctx.fillRect(cr.x, TICKER_Y, cr.w, TICKER_H)
    ctx.fillStyle = AMBER_DIM
    ctx.textAlign = 'left'
    const ticker = nextStop
      ? `文明乘车 · 请为老弱病残孕让座 · 下一站 ${nextStop} · 桂林山水甲天下`
      : '文明乘车 · 请为老弱病残孕让座 · 桂林山水甲天下'
    fit(ctx, ticker, 17, cr.w - 40, '600')
    ctx.fillText(ticker, cr.x + 12, TICKER_Y + TICKER_H / 2 + 1)

    texture.needsUpdate = true
  }

  let routeIn = initialRouteCode
  draw()

  return {
    texture,
    update(s: BusVisualState): boolean {
      if (
        drawn &&
        s.routeCode === routeIn &&
        s.routeSubtitle === subtitle &&
        s.nextStopName === nextStop &&
        s.currentStopName === curStop &&
        s.arriving === arriving &&
        s.approaching === approaching &&
        s.bellActive === bell
      ) {
        return false
      }
      routeIn = s.routeCode
      routeCode = s.routeCode || initialRouteCode
      subtitle = s.routeSubtitle
      nextStop = s.nextStopName
      curStop = s.currentStopName
      arriving = s.arriving
      approaching = s.approaching
      bell = s.bellActive
      drawn = true
      draw()
      return true
    },
    dispose() {
      texture.dispose()
    },
  }
}
