/**
 * 「网上桂林 · 山水印」车身腰线涂装画布（IDOK-639 M2，原创设计，不模仿任何商用品牌）。
 *
 * 画布 2048×256 映射车身侧裙 y ∈ [0.28, 1.20]：
 *  - v 0 → 0.326（y 0.28 → 0.58）：墨青下裙；
 *  - 其上三层喀斯特峰林剪影（远淡近浓）+ 漓江水波倒影 + 晨雾留白 + 细腰线；
 *  - 宣纸白底，局部淡墨颗粒。
 * accent：jade = 漓江碧玉系；ochre = 暖赭石系。两侧共享一张贴图（无文字，镜像无碍）。
 */
import * as THREE from 'three'
import { BUS_LENGTH_M, type BusAccent } from './types.ts'

export const LIVERY_Y0 = 0.28
export const LIVERY_Y1 = 1.2
export const PAPER_WHITE = 0xf2ede2
export const INK_TEAL = 0x1e3230
export const CINNABAR = 0xb9412e

interface Palette {
  far: string
  mid: string
  near: string
  water: string
  line: string
}

const PALETTES: Record<BusAccent, Palette> = {
  jade: { far: '#b9d6c8', mid: '#6fa996', near: '#2f6f62', water: '#8fc2b1', line: '#2f6f62' },
  ochre: { far: '#ecd2a9', mid: '#cf9a63', near: '#9a5f33', water: '#e2b98a', line: '#9a5f33' },
}

const W = 2048
const H = 256
/** 下裙顶边对应画布像素行。 */
const SKIRT_TOP_PX = Math.round(H * (1 - (0.58 - LIVERY_Y0) / (LIVERY_Y1 - LIVERY_Y0)))
/**
 * 侧面朱砂印边长（米）：旧印约 8.2×5.8cm（16px 方块在横纵像素密度不同的画布上被压扁），
 * 按等面积边长 6.9cm × 1.9 ≈ 13cm 取见方印面。
 */
const SEAL_M = 0.13

/** 确定性伪随机（每个 accent 的峰形固定，不同车一致）。 */
function rng(seed: number): () => number {
  let s = seed >>> 0
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0
    return s / 4294967296
  }
}

/** 车身两端与轮拱处压低峰高，避免被前段低窗台裁切。 */
function envelope(u: number): number {
  const ends = Math.min(1, u / 0.12, (1 - u) / 0.16)
  return 0.35 + 0.65 * Math.max(0, ends)
}

interface Peak {
  c: number
  w: number
  h: number
}

function peaksFor(seed: number, count: number, hMin: number, hMax: number, wMin: number, wMax: number): Peak[] {
  const r = rng(seed)
  const out: Peak[] = []
  for (let i = 0; i < count; i++) {
    const c = (i + 0.2 + r() * 0.6) / count
    out.push({ c, w: wMin + r() * (wMax - wMin), h: (hMin + r() * (hMax - hMin)) * envelope(c) })
  }
  return out
}

/** 喀斯特塔峰：陡壁圆顶（1 - t²)^0.55，并取最大值形成独立峰丛剪影。 */
function ridgeHeight(peaks: readonly Peak[], u: number): number {
  let h = 0
  for (const p of peaks) {
    const t = (u - p.c) / p.w
    if (t <= -1 || t >= 1) continue
    const v = p.h * Math.pow(1 - t * t, 0.55)
    if (v > h) h = v
  }
  return h
}

function drawRidge(ctx: CanvasRenderingContext2D, peaks: readonly Peak[], baseY: number, color: string, alpha: number): void {
  ctx.save()
  ctx.globalAlpha = alpha
  ctx.fillStyle = color
  ctx.beginPath()
  ctx.moveTo(0, baseY + 2)
  for (let x = 0; x <= W; x += 4) {
    const u = x / W
    const y = baseY - ridgeHeight(peaks, u) * H
    ctx.lineTo(x, y)
  }
  ctx.lineTo(W, baseY + 2)
  ctx.closePath()
  ctx.fill()
  ctx.restore()
}

export function createLiveryTexture(accent: BusAccent): THREE.CanvasTexture {
  const pal = PALETTES[accent]
  const canvas = document.createElement('canvas')
  canvas.width = W
  canvas.height = H
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('2D canvas unavailable for bus livery')

  // 宣纸白底 + 极淡纸纹
  ctx.fillStyle = '#f2ede2'
  ctx.fillRect(0, 0, W, H)
  const grain = rng(accent === 'jade' ? 7 : 11)
  ctx.fillStyle = 'rgba(120,108,88,0.035)'
  for (let i = 0; i < 2600; i++) {
    ctx.fillRect(grain() * W, grain() * SKIRT_TOP_PX, 1 + grain() * 2, 1)
  }

  const base = SKIRT_TOP_PX
  const seed = accent === 'jade' ? 1 : 5
  // 远山（最高、最淡）
  drawRidge(ctx, peaksFor(seed * 101 + 3, 17, 0.34, 0.5, 0.022, 0.04), base, pal.far, 0.85)
  // 晨雾留白带
  const mist = ctx.createLinearGradient(0, base - 0.3 * H, 0, base - 0.12 * H)
  mist.addColorStop(0, 'rgba(242,237,226,0)')
  mist.addColorStop(0.55, 'rgba(242,237,226,0.75)')
  mist.addColorStop(1, 'rgba(242,237,226,0)')
  ctx.fillStyle = mist
  ctx.fillRect(0, base - 0.3 * H, W, 0.18 * H)
  // 中景
  drawRidge(ctx, peaksFor(seed * 211 + 9, 13, 0.22, 0.34, 0.025, 0.045), base, pal.mid, 0.92)
  // 近景（最浓、最矮）
  drawRidge(ctx, peaksFor(seed * 307 + 17, 11, 0.1, 0.19, 0.03, 0.06), base, pal.near, 1)

  // 漓江水波倒影：近山脚下的细横纹
  const wr = rng(seed * 59 + 2)
  ctx.strokeStyle = pal.water
  ctx.lineCap = 'round'
  for (let i = 0; i < 70; i++) {
    const x = wr() * W
    const y = base - 3 - wr() * 0.07 * H
    const len = 18 + wr() * 70
    ctx.globalAlpha = 0.45 + wr() * 0.4
    ctx.lineWidth = 1.2 + wr() * 1.4
    ctx.beginPath()
    ctx.moveTo(x, y)
    ctx.lineTo(x + len, y)
    ctx.stroke()
  }
  ctx.globalAlpha = 1

  // 朱砂印点缀（M2 实机精修：放大约 1.9×，并按车身实际尺寸校正为见方印面）。
  // 印文为左右对称的「山」字白文 + 内框，无可读文字，两侧镜像对称无碍；中心与旧印保持一致。
  const sealCx = Math.round(W * 0.6) + 8
  const sealCy = Math.round(base - 0.47 * H) + 8
  const sw = Math.round((SEAL_M * W) / BUS_LENGTH_M)
  const sh = Math.round((SEAL_M * H) / (LIVERY_Y1 - LIVERY_Y0))
  ctx.save()
  ctx.translate(sealCx - sw / 2, sealCy - sh / 2)
  // 以 26×26 网格作画，非等比缩放抵消画布横纵像素密度差 → 车身上为正方形
  ctx.scale(sw / 26, sh / 26)
  ctx.fillStyle = '#b9412e'
  ctx.fillRect(0, 0, 26, 26)
  ctx.strokeStyle = '#f2ede2'
  ctx.lineWidth = 1.4
  ctx.strokeRect(2.6, 2.6, 20.8, 20.8)
  ctx.fillStyle = '#f2ede2'
  ctx.fillRect(6, 17.2, 14, 2.4)
  ctx.fillRect(6, 10, 2.4, 9.6)
  ctx.fillRect(17.6, 10, 2.4, 9.6)
  ctx.fillRect(11.8, 6.4, 2.4, 13.2)
  // 印泥斑驳：少量确定性留白点
  const mottle = rng(seed * 13 + 5)
  ctx.fillStyle = 'rgba(242,237,226,0.5)'
  for (let i = 0; i < 9; i++) {
    ctx.fillRect(1 + mottle() * 24, 1 + mottle() * 24, 0.6 + mottle() * 0.9, 0.6 + mottle() * 0.9)
  }
  ctx.restore()

  // 细腰线（窗台下方）
  ctx.fillStyle = pal.line
  ctx.fillRect(0, Math.round(H * 0.06), W, 3)
  ctx.globalAlpha = 0.5
  ctx.fillRect(0, Math.round(H * 0.06) + 6, W, 1)
  ctx.globalAlpha = 1

  // 墨青下裙 + 上沿高光线
  ctx.fillStyle = '#1e3230'
  ctx.fillRect(0, base, W, H - base)
  ctx.fillStyle = pal.line
  ctx.fillRect(0, base, W, 3)
  ctx.fillStyle = 'rgba(255,255,255,0.06)'
  ctx.fillRect(0, base + 3, W, 2)

  const tex = new THREE.CanvasTexture(canvas)
  tex.colorSpace = THREE.SRGBColorSpace
  tex.anisotropy = 4
  tex.wrapS = THREE.ClampToEdgeWrapping
  tex.wrapT = THREE.ClampToEdgeWrapping
  tex.needsUpdate = true
  return tex
}
