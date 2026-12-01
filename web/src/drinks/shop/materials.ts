import * as THREE from 'three'
import { DRINKS_MENU_BY_ID } from '../menu/menu.ts'
import { DEFAULT_DRINK_SKIN, resolveDrinkSkin, type DrinkSkinConfig } from '../props/skins.ts'
import { DRINKS_SHOP_BRAND, type DrinksShopBrand } from './brand.ts'

// ─────────────────────────────────────────────────────────────────────────────
// 1. 256² 单调色板（16 × 16 格 · 每格 16px 纯色）：
//    一张 albedo + 一张 PBR(G=粗糙度, B=金属度) + 一张自发光遮罩，所有纯色体块共用同一材质 → 单次绘制。
// ─────────────────────────────────────────────────────────────────────────────

export const DRINKS_PALETTE_SIZE_PX = 256
export const DRINKS_PALETTE_CELL_PX = 16
const PALETTE_GRID = DRINKS_PALETTE_SIZE_PX / DRINKS_PALETTE_CELL_PX

export const DRINKS_PALETTE_SWATCH_IDS = [
  // 墙顶地 / 石材 / 金属
  'wallWhite',
  'tileWhite',
  'ceilingWhite',
  'soffitWhite',
  'lightWood',
  'woodDark',
  'brandRed',
  'brandRedMatte',
  'deepRed',
  'alumRed',
  'brushedSteel',
  'stainless',
  'steelDark',
  'black',
  'charcoal',
  'granite',
  'graniteDark',
  'stoneSeam',
  'quartzTop',
  'counterWhite',
  'kickShadow',
  'cream',
  'white',
  // 3D 玻璃钢吉祥物（纯色宝蓝眼 / 笑弧，零眼白 / 描边 / 瞳孔 / 腮红；纯白冠零金色）
  'mascotBody',
  'mascotEye',
  'mascotSmile',
  'mascotNose',
  'mascotTongue',
  'mascotCrown',
  'mascotCrownGem',
  'mascotCape',
  'waffle',
  'waffleDark',
  'softServe',
  'gold',
  'pedestal',
  'pedestalBand',
  // 吧台设备 / 物料
  'teaBarrelRed',
  'lidBlack',
  'printerGrey',
  'screenBlack',
  'mango',
  'pearl',
  'coconut',
  'redBean',
  'lemon',
  'grape',
  'matcha',
  'strawberry',
  'chocolate',
  'cupPaper',
  'cone',
  'crate',
  // 客席 / 室外
  'tableTop',
  'chairRed',
  'chairWood',
  'sidewalk',
  // IDOK-314 精修追加（追加于尾部，既有格位 UV 不变）
  'steelBright',
  'posBody',
  'metalPanel',
  'printerWhite',
  'graniteCharcoal',
  'matRed',
  'matCream',
  'downlightRing',
] as const

export type DrinksPaletteSwatchId = (typeof DRINKS_PALETTE_SWATCH_IDS)[number]

export interface DrinksPaletteSwatch {
  readonly hex: string
  readonly roughness: number
  readonly metalness: number
  /** 自发光遮罩倍率（0 = 不随夜景提亮；1 = 按自身颜色提亮；>1 = 高光点）。 */
  readonly glow: number
}

const SWATCH_INDEX: Readonly<Record<DrinksPaletteSwatchId, number>> = Object.freeze(
  Object.fromEntries(DRINKS_PALETTE_SWATCH_IDS.map((id, idx) => [id, idx])) as Record<DrinksPaletteSwatchId, number>,
)

/** 色板格中心 UV（DataTexture 行 0 位于 v≈0；最近邻采样 → 纯色零串色）。 */
export function drinksPaletteUv(id: DrinksPaletteSwatchId): { u: number; v: number } {
  const index = SWATCH_INDEX[id]
  const col = index % PALETTE_GRID
  const row = Math.floor(index / PALETTE_GRID)
  return {
    u: (col * DRINKS_PALETTE_CELL_PX + DRINKS_PALETTE_CELL_PX / 2) / DRINKS_PALETTE_SIZE_PX,
    v: (row * DRINKS_PALETTE_CELL_PX + DRINKS_PALETTE_CELL_PX / 2) / DRINKS_PALETTE_SIZE_PX,
  }
}

export function createDrinksPaletteSwatches(brand: DrinksShopBrand): Readonly<Record<DrinksPaletteSwatchId, DrinksPaletteSwatch>> {
  const c = brand.colors
  const m = brand.mascot.colors
  const s = (hex: string, roughness: number, metalness = 0, glow = 1): DrinksPaletteSwatch => ({ hex, roughness, metalness, glow })
  const table: Record<DrinksPaletteSwatchId, DrinksPaletteSwatch> = {
    // 室内墙 / 天花夜间基础自发光压低（glow < 1），把夜景层次让给灯槽 / 踢脚灯 / 工作灯条
    wallWhite: s('#f5f2ec', 0.6, 0, 0.55),
    tileWhite: s('#fbfbf8', 0.16, 0, 0.7),
    ceilingWhite: s('#f2efe9', 0.8, 0, 0.45),
    soffitWhite: s('#f6f4ef', 0.5, 0, 0.8),
    lightWood: s('#dcbf93', 0.48),
    woodDark: s('#b38755', 0.6),
    brandRed: s(c.red, 0.34, 0, 0.9),
    brandRedMatte: s(c.red, 0.62, 0, 0.7),
    deepRed: s(c.deepRed, 0.45, 0, 0.6),
    alumRed: s(c.frameRed, 0.3, 0.35, 0.5),
    brushedSteel: s('#c6cdd3', 0.3, 0.6, 0.6),
    stainless: s('#d9dee2', 0.22, 0.55, 0.7),
    steelDark: s('#7d858d', 0.38, 0.5, 0.5),
    black: s('#15181d', 0.45, 0.1, 0.3),
    charcoal: s('#2b3038', 0.5, 0.1, 0.4),
    granite: s('#cfcac1', 0.78, 0, 0.25),
    graniteDark: s('#a7a197', 0.82, 0, 0.2),
    stoneSeam: s('#c3bcb1', 0.8, 0, 0.25),
    quartzTop: s('#f1eee9', 0.18, 0, 0.9),
    counterWhite: s('#fbf8f3', 0.3, 0, 0.9),
    kickShadow: s('#353a41', 0.7, 0, 0.2),
    cream: s(c.cream, 0.5),
    white: s(c.white, 0.4),
    // 雕塑漆面：主体 #F9FBFE 粗糙 0.2（+ 材质清漆 0.85）；夜间眼 / 笑弧低亮、披风深红饱满、冠与主体暖白主光
    mascotBody: s(m.body, 0.2, 0, 0.95),
    mascotEye: s(m.eye, 0.16, 0, 0.3),
    mascotSmile: s(m.eye, 0.2, 0, 0.3),
    mascotNose: s(m.nose, 0.24, 0, 0.9),
    mascotTongue: s(m.tongue, 0.26, 0, 0.6),
    mascotCrown: s(m.crown, 0.18, 0, 1),
    mascotCrownGem: s(m.crownGem, 0.14, 0, 1),
    mascotCape: s(m.cape, 0.22, 0, 0.6),
    waffle: s(m.waffle, 0.58, 0, 0.75),
    waffleDark: s(m.waffleDark, 0.62, 0, 0.55),
    softServe: s(m.softServe, 0.26, 0, 0.95),
    gold: s(c.gold, 0.3, 0.5, 0.8),
    pedestal: s(m.pedestal, 0.2),
    pedestalBand: s(m.pedestalBand, 0.24),
    teaBarrelRed: s('#c9161f', 0.3, 0.05),
    lidBlack: s('#1b1b1d', 0.4),
    printerGrey: s('#e4e6e9', 0.4),
    screenBlack: s('#0d1015', 0.22, 0.1, 0.2),
    mango: s('#ffb21c', 0.4),
    pearl: s('#2a1810', 0.3),
    coconut: s('#f3eee0', 0.5),
    redBean: s('#7d2f2a', 0.5),
    lemon: s('#f7df3f', 0.45),
    grape: s('#7a3d9e', 0.4),
    matcha: s('#8cbf4c', 0.5),
    strawberry: s('#e8435a', 0.4),
    chocolate: s('#5a3420', 0.5),
    cupPaper: s('#f7f6f2', 0.5),
    cone: s('#d49448', 0.6),
    crate: s('#b8844c', 0.8),
    tableTop: s('#f4efe6', 0.34),
    chairRed: s(c.red, 0.5, 0, 0.8),
    chairWood: s('#d9b88a', 0.55),
    sidewalk: s('#86887f', 0.88, 0, 0.15),
    // 高光拉丝不锈钢浅银灰：低金属度保住漫反射（无环境贴图时高金属度会发黑），glow 略 >1 夜间不死灰
    steelBright: s('#cbd3dc', 0.28, 0.22, 1.1),
    posBody: s('#2d333c', 0.62, 0.12, 0.35),
    // 菜单屏 / 叫号屏后场背板：干净浅冷银铝板（低金属度 + glow 略 >1，无 envMap 的室内背光面不发黑，与冷柜拉丝钢统一）
    metalPanel: s('#c2cad4', 0.34, 0.16, 1.05),
    printerWhite: s('#f4f5f7', 0.36, 0, 0.9),
    graniteCharcoal: s('#5a5e66', 0.86, 0, 0.3),
    matRed: s(c.red, 0.92, 0, 0.6),
    matCream: s(c.cream, 0.85, 0, 0.6),
    downlightRing: s('#5b6068', 0.36, 0.4, 0.3),
  }
  return Object.freeze(table)
}

function hexToRgb(hex: string): [number, number, number] {
  const h = hex.replace('#', '')
  const full = h.length === 3 ? h.split('').map(ch => ch + ch).join('') : h.padEnd(6, '0').slice(0, 6)
  const n = Number.parseInt(full, 16)
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255]
}

function makeDataTexture(data: Uint8Array, size: number, srgb: boolean): THREE.DataTexture {
  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat, THREE.UnsignedByteType)
  tex.magFilter = THREE.NearestFilter
  tex.minFilter = THREE.NearestFilter
  tex.generateMipmaps = false
  tex.wrapS = THREE.ClampToEdgeWrapping
  tex.wrapT = THREE.ClampToEdgeWrapping
  if (srgb) tex.colorSpace = THREE.SRGBColorSpace
  tex.needsUpdate = true
  return tex
}

function buildPaletteTextures(swatches: Readonly<Record<DrinksPaletteSwatchId, DrinksPaletteSwatch>>): {
  albedo: THREE.DataTexture
  pbr: THREE.DataTexture
  glow: THREE.DataTexture
} {
  const size = DRINKS_PALETTE_SIZE_PX
  const cell = DRINKS_PALETTE_CELL_PX
  const albedo = new Uint8Array(size * size * 4)
  const pbr = new Uint8Array(size * size * 4)
  const glow = new Uint8Array(size * size * 4)
  // 未占用格：中性浅灰、粗糙、不发光（便于肉眼排查错误 UV）
  for (let i = 0; i < size * size; i++) {
    albedo.set([200, 200, 200, 255], i * 4)
    pbr.set([255, 210, 0, 255], i * 4)
    glow.set([0, 0, 0, 255], i * 4)
  }
  DRINKS_PALETTE_SWATCH_IDS.forEach((id, index) => {
    const sw = swatches[id]
    const [r, g, b] = hexToRgb(sw.hex)
    const gr = Math.min(255, Math.round(r * sw.glow))
    const gg = Math.min(255, Math.round(g * sw.glow))
    const gb = Math.min(255, Math.round(b * sw.glow))
    const rough = Math.round(THREE.MathUtils.clamp(sw.roughness, 0.02, 1) * 255)
    const metal = Math.round(THREE.MathUtils.clamp(sw.metalness, 0, 1) * 255)
    const col = index % PALETTE_GRID
    const row = Math.floor(index / PALETTE_GRID)
    for (let py = row * cell; py < row * cell + cell; py++) {
      for (let px = col * cell; px < col * cell + cell; px++) {
        const o = (py * size + px) * 4
        albedo[o] = r
        albedo[o + 1] = g
        albedo[o + 2] = b
        pbr[o + 1] = rough
        pbr[o + 2] = metal
        glow[o] = gr
        glow[o + 1] = gg
        glow[o + 2] = gb
      }
    }
  })
  return { albedo: makeDataTexture(albedo, size, true), pbr: makeDataTexture(pbr, size, false), glow: makeDataTexture(glow, size, true) }
}

/** 奶白微花高反光水磨石（可无缝平铺、无 DOM 依赖的确定性 DataTexture）。 */
function buildTerrazzoTexture(): THREE.DataTexture {
  const size = 256
  const data = new Uint8Array(size * size * 4)
  let seed = 0x5eed1234
  const rand = () => {
    seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  for (let i = 0; i < size * size; i++) {
    const n = Math.round((rand() - 0.5) * 6)
    data.set([244 + n, 240 + n, 232 + n, 255], i * 4)
  }
  const chips: Array<[number, number, number, number]> = [
    [168, 164, 158, 0.46],
    [212, 196, 170, 0.3],
    [96, 96, 98, 0.14],
    [214, 98, 86, 0.06],
    [250, 250, 248, 0.04],
  ]
  for (let k = 0; k < 1500; k++) {
    let pick = rand()
    let chip = chips[0]
    for (const c of chips) {
      if (pick < c[3]) {
        chip = c
        break
      }
      pick -= c[3]
    }
    const cx = rand() * size
    const cy = rand() * size
    const r = 0.6 + rand() * rand() * 2.4
    for (let dy = -3; dy <= 3; dy++) {
      for (let dx = -3; dx <= 3; dx++) {
        if (dx * dx + dy * dy > r * r) continue
        const px = (Math.floor(cx + dx) + size) % size
        const py = (Math.floor(cy + dy) + size) % size
        data.set([chip[0], chip[1], chip[2], 255], (py * size + px) * 4)
      }
    }
  }
  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat, THREE.UnsignedByteType)
  tex.wrapS = THREE.RepeatWrapping
  tex.wrapT = THREE.RepeatWrapping
  tex.magFilter = THREE.LinearFilter
  tex.minFilter = THREE.LinearMipmapLinearFilter
  tex.generateMipmaps = true
  tex.anisotropy = 4
  tex.colorSpace = THREE.SRGBColorSpace
  tex.needsUpdate = true
  return tex
}

function seededRandom(seed0: number): () => number {
  let seed = seed0 | 0
  return () => {
    seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function makeRepeatTexture(data: Uint8Array, w: number, h: number, srgb: boolean): THREE.DataTexture {
  const tex = new THREE.DataTexture(data, w, h, THREE.RGBAFormat, THREE.UnsignedByteType)
  tex.wrapS = THREE.RepeatWrapping
  tex.wrapT = THREE.RepeatWrapping
  tex.magFilter = THREE.LinearFilter
  tex.minFilter = THREE.LinearMipmapLinearFilter
  tex.generateMipmaps = true
  tex.anisotropy = 8
  if (srgb) tex.colorSpace = THREE.SRGBColorSpace
  tex.needsUpdate = true
  return tex
}

const clamp255 = (v: number) => Math.max(0, Math.min(255, Math.round(v)))

/** 深灰麻面花岗岩纹理覆盖的米制尺寸（0.6m 见方：两行 0.6×0.3m 错缝条石）。 */
export const DRINKS_GRANITE_TILE_M = 0.6

/** 深灰麻面花岗岩 #5a5e66：石英亮点 + 黑云母暗点细颗粒 + 0.6×0.3m 错缝砖缝（无 DOM 依赖，可无缝平铺）。 */
function buildGraniteTexture(): THREE.DataTexture {
  const size = 256
  const half = size / 2
  const data = new Uint8Array(size * size * 4)
  const rand = seededRandom(0x6a7e1d05)
  const rowShade = [4, -5]
  for (let py = 0; py < size; py++) {
    const row = py < half ? 0 : 1
    for (let px = 0; px < size; px++) {
      const o = (py * size + px) * 4
      const n = (rand() - 0.5) * 20 + rowShade[row]
      let r = 0x5a + n
      let g = 0x5e + n
      let b = 0x66 + n
      const p = rand()
      if (p < 0.045) {
        r += 42
        g += 42
        b += 44
      } else if (p < 0.11) {
        r -= 24
        g -= 24
        b -= 22
      } else if (p < 0.14) {
        r += 14
        g += 12
        b += 10
      }
      const jx = row === 0 ? px : (px + half) % size
      const joint = py % half < 2 || jx < 2
      if (joint) {
        r = 0x37
        g = 0x3a
        b = 0x40
      } else if (py % half === 2 || jx === 2) {
        // 砖缝下沿高光（倒角体积感）
        r += 10
        g += 10
        b += 10
      }
      data[o] = clamp255(r)
      data[o + 1] = clamp255(g)
      data[o + 2] = clamp255(b)
      data[o + 3] = 255
    }
  }
  return makeRepeatTexture(data, size, size, true)
}

/** 亮白地铁釉面砖纹理覆盖的米制尺寸（0.6m 见方：4 列 × 8 行 0.15×0.075m 错缝砖）。 */
export const DRINKS_SUBWAY_TILE_M = 0.6

/** 亮白地铁釉面砖 #f2f4f7 + 清晰浅灰瓷砖缝 + 釉面上沿高光（错缝铺贴）。 */
function buildSubwayTileTexture(): THREE.DataTexture {
  const size = 256
  const tw = 64
  const th = 32
  const data = new Uint8Array(size * size * 4)
  const rand = seededRandom(0x51b3a7)
  const shade: number[] = []
  for (let k = 0; k < 64; k++) shade.push((rand() - 0.5) * 5)
  for (let py = 0; py < size; py++) {
    const row = Math.floor(py / th)
    const ly = py % th
    for (let px = 0; px < size; px++) {
      const sx = (px + (row % 2 === 0 ? 0 : tw / 2)) % size
      const col = Math.floor(sx / tw)
      const lx = sx % tw
      const o = (py * size + px) * 4
      const s = shade[(row * 4 + col) % 64] + (rand() - 0.5) * 1.5
      let r = 0xf2 + s
      let g = 0xf4 + s
      let b = 0xf7 + s
      if (ly < 2 || lx < 2) {
        r = 0xc2
        g = 0xc7
        b = 0xcf
      } else if (ly === th - 1 || ly === th - 2) {
        // DataTexture 行 0 在下：砖面上沿（大 ly）釉面高光
        r += 8
        g += 8
        b += 8
      } else if (ly === 2) {
        r -= 9
        g -= 9
        b -= 8
      }
      data[o] = clamp255(r)
      data[o + 1] = clamp255(g)
      data[o + 2] = clamp255(b)
      data[o + 3] = 255
    }
  }
  return makeRepeatTexture(data, size, size, true)
}

/** 吧台踢脚灯带地面溢光：u 沿台身长度两端渐隐，v=0 贴台身最亮、向外柔和衰减到 0。 */
function buildSpillTexture(): THREE.DataTexture {
  const w = 64
  const h = 32
  const data = new Uint8Array(w * h * 4)
  for (let py = 0; py < h; py++) {
    const v = py / (h - 1)
    const fall = Math.pow(1 - v, 2.2)
    for (let px = 0; px < w; px++) {
      const u = px / (w - 1)
      const edge = Math.min(1, Math.min(u, 1 - u) / 0.08)
      const k = fall * edge * edge
      const o = (py * w + px) * 4
      data[o] = clamp255(255 * k)
      data[o + 1] = clamp255(226 * k)
      data[o + 2] = clamp255(163 * k)
      data[o + 3] = 255
    }
  }
  const tex = new THREE.DataTexture(data, w, h, THREE.RGBAFormat, THREE.UnsignedByteType)
  tex.wrapS = THREE.ClampToEdgeWrapping
  tex.wrapT = THREE.ClampToEdgeWrapping
  tex.magFilter = THREE.LinearFilter
  tex.minFilter = THREE.LinearFilter
  tex.generateMipmaps = false
  tex.colorSpace = THREE.SRGBColorSpace
  tex.needsUpdate = true
  return tex
}

// ─────────────────────────────────────────────────────────────────────────────
// 2. 贴图图集：统一像素密度（px/m 横纵相等）的货架打包 → 超宽门头零拉伸等比缩放。
// ─────────────────────────────────────────────────────────────────────────────

export interface DrinksAtlasItem {
  readonly id: string
  readonly widthM: number
  readonly heightM: number
}

export interface DrinksAtlasRect {
  readonly id: string
  readonly widthM: number
  readonly heightM: number
  readonly px: { readonly x: number; readonly y: number; readonly w: number; readonly h: number }
  readonly u0: number
  readonly u1: number
  readonly v0: number
  readonly v1: number
}

export interface DrinksAtlasLayout {
  readonly widthPx: number
  readonly heightPx: number
  readonly padPx: number
  /** 统一像素密度（px / m）。 */
  readonly pxPerM: number
  readonly rects: Readonly<Record<string, DrinksAtlasRect>>
}

function shelfPack(
  items: readonly DrinksAtlasItem[],
  widthPx: number,
  heightPx: number,
  padPx: number,
  pxPerM: number,
): Record<string, DrinksAtlasRect['px']> | null {
  const sorted = [...items].sort((a, b) => b.heightM - a.heightM)
  const out: Record<string, DrinksAtlasRect['px']> = {}
  let x = padPx
  let y = padPx
  let rowH = 0
  for (const item of sorted) {
    const w = Math.max(1, Math.floor(item.widthM * pxPerM))
    const h = Math.max(1, Math.floor(item.heightM * pxPerM))
    if (w + padPx * 2 > widthPx) return null
    if (x + w + padPx > widthPx) {
      y += rowH + padPx
      x = padPx
      rowH = 0
    }
    if (y + h + padPx > heightPx) return null
    out[item.id] = { x, y, w, h }
    x += w + padPx
    rowH = Math.max(rowH, h)
  }
  return out
}

/**
 * 将若干米制贴片按统一 px/m 打包进固定画布（二分搜索最大密度）。
 * 每个贴片像素宽高比 == 米制宽高比，杜绝超宽门头拉伸。
 */
export function packDrinksAtlas(items: readonly DrinksAtlasItem[], widthPx: number, heightPx: number, padPx = 6): DrinksAtlasLayout {
  const valid = items.filter(it => it.widthM > 0 && it.heightM > 0)
  let lo = 1
  let hi = Math.max(
    1,
    Math.min(...valid.map(it => (widthPx - padPx * 2) / it.widthM), ...valid.map(it => (heightPx - padPx * 2) / it.heightM)),
  )
  let best = shelfPack(valid, widthPx, heightPx, padPx, lo) ?? {}
  for (let iter = 0; iter < 32; iter++) {
    const mid = (lo + hi) / 2
    const packed = shelfPack(valid, widthPx, heightPx, padPx, mid)
    if (packed) {
      lo = mid
      best = packed
    } else {
      hi = mid
    }
  }
  const rects: Record<string, DrinksAtlasRect> = {}
  for (const item of valid) {
    const px = best[item.id]
    if (!px) continue
    rects[item.id] = {
      id: item.id,
      widthM: item.widthM,
      heightM: item.heightM,
      px,
      u0: px.x / widthPx,
      u1: (px.x + px.w) / widthPx,
      // CanvasTexture 默认 flipY：画布顶行 → v = 1
      v1: 1 - px.y / heightPx,
      v0: 1 - (px.y + px.h) / heightPx,
    }
  }
  return Object.freeze({ widthPx, heightPx, padPx, pxPerM: lo, rects: Object.freeze(rects) })
}

/** 北 / 西双立面门头 4096×240 超宽拼接画布。 */
export const DRINKS_FASCIA_ATLAS_SIZE = Object.freeze({ widthPx: 4096, heightPx: 240 })
export const DRINKS_MENU_ATLAS_SIZE = Object.freeze({ widthPx: 2048, heightPx: 512 })
export const DRINKS_DECAL_ATLAS_SIZE = Object.freeze({ widthPx: 2048, heightPx: 1024 })

/** 吊楣菜单大屏 / 分栏叫号屏 / 点餐取餐发光字（米制尺寸 = 网格实际尺寸）。 */
export const DRINKS_MENU_ATLAS_ITEMS: readonly DrinksAtlasItem[] = Object.freeze([
  { id: 'menu_main', widthM: 3.4, heightM: 0.4 },
  { id: 'call_screen', widthM: 1.3, heightM: 0.4 },
  { id: 'label_order', widthM: 1.5, heightM: 0.12 },
  { id: 'label_pickup', widthM: 1.5, heightM: 0.12 },
  // 前台 POS 触摸屏点单 UI / 冷柜温度数显（与菜单屏同批 tier1 自发光；第二行余量内，不降低菜单屏密度）
  { id: 'pos_ui', widthM: 0.26, heightM: 0.17 },
  { id: 'temp_display', widthM: 0.16, heightM: 0.05 },
])

/** 后场分区牌米制尺寸（墙面 y = 2.28..2.62m）。 */
export const DRINKS_ZONE_SIGN_SIZE_M = Object.freeze({ widthM: 1.5, heightM: 0.34 })

/** 吧台台身线描暗纹 / 后场分区牌 / SOP 公示栏 / 正阳候选刀旗。 */
export const DRINKS_DECAL_ATLAS_ITEMS: readonly DrinksAtlasItem[] = Object.freeze([
  { id: 'counter_front', widthM: 7.7, heightM: 0.66 },
  { id: 'zone_topping', ...DRINKS_ZONE_SIGN_SIZE_M },
  { id: 'zone_tea', ...DRINKS_ZONE_SIGN_SIZE_M },
  { id: 'zone_shaker', ...DRINKS_ZONE_SIGN_SIZE_M },
  { id: 'zone_icecream', ...DRINKS_ZONE_SIGN_SIZE_M },
  { id: 'sop_board', widthM: 0.9, heightM: 0.62 },
  { id: 'blade_sign', widthM: 0.46, heightM: 1.85 },
])

/** 西立面发光海报灯箱画面米制尺寸（白边 + 实拍海报风格，夜间整幅自发光）。 */
export const DRINKS_POSTER_SIZE_M = Object.freeze({ widthM: 1.35, heightM: 1.75 })
export const DRINKS_POSTER_ATLAS_SIZE = Object.freeze({ widthPx: 1024, heightPx: 720 })
export const DRINKS_POSTER_ATLAS_ITEMS: readonly DrinksAtlasItem[] = Object.freeze([
  { id: 'poster_lemon', ...DRINKS_POSTER_SIZE_M },
  { id: 'poster_icecream', ...DRINKS_POSTER_SIZE_M },
])

export interface DrinksFasciaSpec {
  /** 北立面（解放东路）门头字面宽。 */
  readonly northWidthM: number
  /** 西立面（正阳步行街）门头字面宽（0 = 无西立面）。 */
  readonly westWidthM: number
  readonly heightM: number
  /** 北立面 3D 浮雕头中心在字面上的相对位置（0..1，自左向右），用于避让字标。 */
  readonly reliefU?: number
}

// ─────────────────────────────────────────────────────────────────────────────
// 3. 日 / 夜三级光影（零 THREE.Light，全部经 emissiveIntensity 分级驱动）
// ─────────────────────────────────────────────────────────────────────────────

export type DrinksEmissiveTierId =
  | 'tier1'
  | 'tier2'
  | 'tier3'
  | 'ambient'
  | 'statue'
  | 'glass'
  | 'lamp'
  | 'lightbox'
  | 'spill'
  | 'tile'
  | 'heroHead'
  | 'heroBackboard'
  | 'heroRing'

/**
 * - tier1：强白字标 / 雪花 / 菜单屏 / POS 屏（夜间最亮；门头红底经 emissiveMap 压成深邃酒红）
 * - lamp：嵌入式暖白筒灯灯珠 / 天花灯槽 / 吧台踢脚灯带 / 后场工作灯条（`ceilingLampMat`）
 * - tier2：门边竖向灯带 / 门头霓虹顶线
 * - lightbox：西立面海报灯箱（日间柔和、夜间清晰可控）
 * - tier3：沉稳深红背板（夜间仅温和提亮，杜绝过曝惨白）
 * - spill：踢脚灯地面溢光（加色混合，日间几乎不可见）
 * - tile：后场亮白地铁砖（工作灯照明模拟，日夜均洁白不发灰）
 * - ambient / statue / glass：室内墙地设备、玻璃钢立像、玻璃幕墙的室内灯照模拟（夜间压低拉开层次）
 * - heroHead / heroBackboard / heroRing：西北转角雨棚顶 3D 半身雕塑招牌——暖柔白雕塑（定向明暗；蓝眼 / 笑弧低亮、
 *   披风深红）、沉稳红裙台与双翼背板、纯白 LED 描边与 3D 雪花（夜景最亮高光层，仍低于檐底灯珠）
 */
export const DRINKS_EMISSIVE_TIERS: Readonly<Record<DrinksEmissiveTierId, { readonly day: number; readonly night: number }>> =
  Object.freeze({
    // 门头发光字面（exteriorSignAtlasMat）夜间 1.45：白字纯白强亮，红底经 #3d0309 emissiveMap 沉为酒红
    tier1: Object.freeze({ day: 0.72, night: 1.45 }),
    tier2: Object.freeze({ day: 0.5, night: 1.3 }),
    tier3: Object.freeze({ day: 0.42, night: 0.78 }),
    ambient: Object.freeze({ day: 0.05, night: 0.26 }),
    // 立像 / 大头日间底亮提至 0.35 / 0.38：背阴面保持洁白烤漆通透感（不发水泥灰），夜间上限不变
    statue: Object.freeze({ day: 0.35, night: 0.42 }),
    glass: Object.freeze({ day: 0, night: 0.22 }),
    // 夜间 2.35：檐底凸面暖白灯珠平视 / 45° 转角连排清晰可读
    lamp: Object.freeze({ day: 0.62, night: 2.35 }),
    lightbox: Object.freeze({ day: 0.22, night: 1.3 }),
    spill: Object.freeze({ day: 0.03, night: 0.95 }),
    tile: Object.freeze({ day: 0.2, night: 0.36 }),
    // 雕塑经 {@link installDrinksSculptShading} 定向明暗（正 / 上表面暖亮、颌下 / 侧背冷灰），夜间上限提至 0.92 保主光面亮度
    heroHead: Object.freeze({ day: 0.38, night: 0.92 }),
    heroBackboard: Object.freeze({ day: 0.16, night: 0.72 }),
    heroRing: Object.freeze({ day: 0.5, night: 1.55 }),
  })

/** 夜间门头字面漫反射压暗系数（红底沉为酒红，白字由 emissiveMap 纯白强自发光托起）。 */
const FASCIA_NIGHT_ALBEDO = 0.42

/** 雕塑定向明暗着色器缓存键（立像 / 转角雕塑共用同一程序，主光方向为各自材质 uniform）。 */
export const DRINKS_SCULPT_SHADING_KEY = 'drinks-sculpt-floodlit-v1'

/**
 * 零灯光「泛光雕塑」明暗：在自发光（emissiveMap 之后）上叠加模型空间法线驱动的柔和定向明暗——
 * 主光面（正面 / 上表面）暖白、侧背与颌下 / 冠谷冷蓝灰，夜景仍有体积感而非一张平涂白片。
 * 双面材质按 `faceDirection` 翻转法线（披风内侧随之正确变暗）。主光方向存于 `userData.sculptKey`。
 */
function installDrinksSculptShading(mat: THREE.MeshPhysicalMaterial): void {
  const key = { value: new THREE.Vector3(0.5, 0.62, 0.6).normalize() }
  mat.userData.sculptKey = key
  mat.onBeforeCompile = function (shader, renderer) {
    THREE.Material.prototype.onBeforeCompile.call(this, shader, renderer)
    shader.uniforms.uSculptKey = key
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vSculptN;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\n  vSculptN = objectNormal;')
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vSculptN;\nuniform vec3 uSculptKey;')
      .replace(
        '#include <emissivemap_fragment>',
        [
          '#include <emissivemap_fragment>',
          '  {',
          '    vec3 sculptN = normalize( vSculptN ) * ( gl_FrontFacing ? 1.0 : -1.0 );',
          '    float sculptLit = smoothstep( -0.35, 0.85, dot( sculptN, uSculptKey ) );',
          '    float sculptUnder = mix( 0.76, 1.0, smoothstep( -0.65, 0.25, sculptN.y ) );',
          '    vec3 sculptTint = mix( vec3( 0.7, 0.8, 1.0 ), vec3( 1.0, 0.96, 0.9 ), sculptLit );',
          '    totalEmissiveRadiance *= mix( 0.46, 1.0, sculptLit ) * sculptUnder * sculptTint;',
          '  }',
        ].join('\n'),
      )
  }
  mat.customProgramCacheKey = () => DRINKS_SCULPT_SHADING_KEY
}

/** 设定雕塑主光方向（shop-local；通常 = 雕塑朝向 + 上仰分量），返回是否为雕塑明暗材质。 */
export function aimDrinksSculptKey(mat: THREE.Material, x: number, y: number, z: number): boolean {
  const key = mat.userData.sculptKey as { value: THREE.Vector3 } | undefined
  if (!key || !(key.value instanceof THREE.Vector3)) return false
  key.value.set(x, y, z)
  if (key.value.lengthSq() < 1e-12) key.value.set(0, 1, 0)
  key.value.normalize()
  return true
}

export interface DrinksShopMaterialOptions {
  readonly brand?: DrinksShopBrand
  readonly fascia?: DrinksFasciaSpec
}

export interface DrinksShopMaterialPack {
  readonly skin: DrinkSkinConfig
  readonly brand: DrinksShopBrand
  readonly swatches: Readonly<Record<DrinksPaletteSwatchId, DrinksPaletteSwatch>>
  readonly paletteTextures: { readonly albedo: THREE.DataTexture; readonly pbr: THREE.DataTexture; readonly glow: THREE.DataTexture }
  /** 纯色体块（墙/柜/设备/框料/石材）——单材质合批。 */
  readonly solidMat: THREE.MeshStandardMaterial
  /** 玻璃钢吉祥物（清漆高光，双面；自发光经雕塑定向明暗着色，主光方向见 {@link aimDrinksSculptKey}）。 */
  readonly statueMat: THREE.MeshPhysicalMaterial
  readonly floorMat: THREE.MeshStandardMaterial
  readonly glassMat: THREE.MeshStandardMaterial
  /** 向后兼容别名（`npc/preview.ts` 等旧调用方）：幕墙 / 门扇玻璃统一为 {@link glassMat}。 */
  readonly curtainGlassMat: THREE.MeshStandardMaterial
  readonly doorGlassMat: THREE.MeshStandardMaterial
  readonly fasciaSignMat: THREE.MeshStandardMaterial
  /** 语义别名：门头外立面发光字面图集材质（= {@link fasciaSignMat}）。 */
  readonly exteriorSignAtlasMat: THREE.MeshStandardMaterial
  readonly fasciaBackMat: THREE.MeshStandardMaterial
  readonly menuScreenMat: THREE.MeshStandardMaterial
  readonly decalMat: THREE.MeshStandardMaterial
  readonly warmGlowMat: THREE.MeshStandardMaterial
  /** 暖白强发光灯珠 / 灯槽 / 踢脚灯带 / 工作灯条（`lamp` 档，夜间 2.35）。 */
  readonly ceilingLampMat: THREE.MeshStandardMaterial
  /** 西立面海报灯箱（`lightbox` 档）。 */
  readonly posterMat: THREE.MeshStandardMaterial
  /** 踢脚灯地面溢光（加色混合、零深度写入）。 */
  readonly kickSpillMat: THREE.MeshStandardMaterial
  /** 深灰麻面花岗岩（裙脚 / 西墙踢脚腰带，世界坐标平铺 {@link DRINKS_GRANITE_TILE_M}）。 */
  readonly graniteMat: THREE.MeshStandardMaterial
  /** 后场亮白地铁釉面砖（世界坐标平铺 {@link DRINKS_SUBWAY_TILE_M}）。 */
  readonly tileMat: THREE.MeshStandardMaterial
  /** 转角半身雕塑招牌：头 / 冠 / 五官 / 身躯 / 披风 / 双臂 / 甜筒权杖（调色板 + 清漆 + 雕塑定向明暗，`heroHead` 档）。 */
  readonly heroHeadMat: THREE.MeshPhysicalMaterial
  /** 转角红裙台 / 双翼红背板（`heroBackboard` 档）。 */
  readonly heroBackboardMat: THREE.MeshStandardMaterial
  /** 白色 LED 描边 / 3D 雪花（`heroRing` 档，夜景高光层）。 */
  readonly heroRingMat: THREE.MeshStandardMaterial
  readonly atlases: {
    readonly fascia: DrinksAtlasLayout
    readonly menu: DrinksAtlasLayout
    readonly decal: DrinksAtlasLayout
    readonly poster: DrinksAtlasLayout
  }
  readonly emissiveTiers: Readonly<Record<DrinksEmissiveTierId, readonly THREE.MeshStandardMaterial[]>>
  uv(id: DrinksPaletteSwatchId): { u: number; v: number }
  setNight(night: number): void
  getNight(): number
  dispose(): void
}

// ─────────────────────────────────────────────────────────────────────────────
// 4. Canvas 绘制（仅浏览器；Node 单测下返回 null，几何 UV 仍按图集布局生成）
// ─────────────────────────────────────────────────────────────────────────────

const FONT_ZH = '"PingFang SC", "Noto Sans SC", "Microsoft YaHei", "Source Han Sans SC", sans-serif'
const FONT_EN = '"Arial Rounded MT Bold", "Helvetica Neue", Arial, sans-serif'

function makeCanvasTexture(
  w: number,
  h: number,
  draw: (ctx: CanvasRenderingContext2D, w: number, h: number) => void,
): THREE.CanvasTexture | null {
  if (typeof document === 'undefined') return null
  const canvas = document.createElement('canvas')
  canvas.width = w
  canvas.height = h
  const ctx = canvas?.getContext?.('2d')
  if (!ctx) return null
  try {
    draw(ctx, w, h)
  } catch {
    // 无头 / 桩 DOM 的 2D 上下文缺方法时回落为纯色材质，绝不中断建店
    return null
  }
  const tex = new THREE.CanvasTexture(canvas)
  tex.colorSpace = THREE.SRGBColorSpace
  tex.anisotropy = 4
  tex.needsUpdate = true
  return tex
}

function roundRectPath(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  const rr = Math.max(0, Math.min(r, w / 2, h / 2))
  ctx.beginPath()
  ctx.moveTo(x + rr, y)
  ctx.lineTo(x + w - rr, y)
  ctx.quadraticCurveTo(x + w, y, x + w, y + rr)
  ctx.lineTo(x + w, y + h - rr)
  ctx.quadraticCurveTo(x + w, y + h, x + w - rr, y + h)
  ctx.lineTo(x + rr, y + h)
  ctx.quadraticCurveTo(x, y + h, x, y + h - rr)
  ctx.lineTo(x, y + rr)
  ctx.quadraticCurveTo(x, y, x + rr, y)
  ctx.closePath()
}

function drawSnowflake(ctx: CanvasRenderingContext2D, cx: number, cy: number, r: number, color: string, lw: number): void {
  ctx.save()
  ctx.translate(cx, cy)
  ctx.strokeStyle = color
  ctx.lineWidth = lw
  ctx.lineCap = 'round'
  for (let k = 0; k < 6; k++) {
    ctx.save()
    ctx.rotate((k * Math.PI) / 3)
    ctx.beginPath()
    ctx.moveTo(0, 0)
    ctx.lineTo(0, -r)
    for (const [t, len] of [
      [0.42, 0.32],
      [0.7, 0.22],
    ] as const) {
      const by = -r * t
      const bl = r * len
      ctx.moveTo(0, by)
      ctx.lineTo(-bl * 0.8, by - bl * 0.72)
      ctx.moveTo(0, by)
      ctx.lineTo(bl * 0.8, by - bl * 0.72)
    }
    ctx.stroke()
    ctx.restore()
  }
  ctx.restore()
}

/**
 * 吉祥物 2D 徽标（实心彩色 / 线描 / 夜间发光遮罩），与 3D 雕塑同一造型基准：
 * 宽包子白头（W:H ≈ 1.16）+ 纯白 U 谷波浪冠（正视 3 齿 + 后 2 珠错落）+ 宝蓝竖椭圆吃豆眼（右上缺口，零眼白 / 描边）
 * + 右弯上翘圆钝胡萝卜鼻 + 宝蓝笑弧与观者左嘴角上挑红水滴舌 + 倒 V 红披风领。
 * 纵向包络 -1.42r … +1.04r、横向 ±r（与旧徽标同框，不越门头白框 / 刀旗 / 海报留白）。
 */
function drawMascotHead(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  r: number,
  brand: DrinksShopBrand,
  mode: 'fill' | 'line' | 'glow',
  lineColor = brand.colors.red,
): void {
  const m = brand.mascot.colors
  const line = mode === 'line'
  const lw = Math.max(1.5, r * 0.07)
  // fill：日间彩色（浅底上极淡冷灰轮廓）；glow：夜间自发光遮罩（外轮廓 / 冠纯白强发光，蓝眼 / 笑弧 / 披风低亮保持可读）
  const P =
    mode === 'glow'
      ? { body: '#9a9a9a', contour: '#ffffff', eye: '#0f2a6e', nose: '#b4560e', tongue: '#5c0810', crown: '#ffffff', cape: '#3d0309', capeEdge: '#d8d8d8' }
      : { body: m.body, contour: m.outline, eye: m.eye, nose: m.nose, tongue: m.tongue, crown: m.crown, cape: m.cape, capeEdge: '#ffffff' }
  const shape = (fill: string, stroke: string | null, width: number) => {
    if (line) {
      ctx.strokeStyle = lineColor
      ctx.lineWidth = lw
      ctx.stroke()
      return
    }
    ctx.fillStyle = fill
    ctx.fill()
    if (stroke) {
      ctx.strokeStyle = stroke
      ctx.lineWidth = width
      ctx.stroke()
    }
  }
  const solid = (fill: string) => {
    ctx.fillStyle = line ? lineColor : fill
    ctx.fill()
  }
  ctx.save()
  ctx.translate(cx, cy)
  ctx.lineJoin = 'round'
  ctx.lineCap = 'round'

  // 倒 V 红披风领（头后）+ 白胸口
  ctx.beginPath()
  ctx.moveTo(-r * 0.7, r * 0.52)
  ctx.quadraticCurveTo(-r * 0.98, r * 0.82, -r * 0.9, r * 1.04)
  ctx.lineTo(r * 0.9, r * 1.04)
  ctx.quadraticCurveTo(r * 0.98, r * 0.82, r * 0.7, r * 0.52)
  ctx.closePath()
  shape(P.cape, P.capeEdge, lw * 0.8)
  ctx.beginPath()
  ctx.moveTo(0, r * 0.7)
  ctx.lineTo(-r * 0.36, r * 1.04)
  ctx.lineTo(r * 0.36, r * 1.04)
  ctx.closePath()
  shape(P.body, null, 0)

  // 宽包子头：顶圆、下颊饱满、底略平
  ctx.beginPath()
  ctx.moveTo(0, -r * 0.84)
  ctx.bezierCurveTo(r * 0.6, -r * 0.84, r, -r * 0.44, r, r * 0.08)
  ctx.bezierCurveTo(r, r * 0.6, r * 0.6, r * 0.88, 0, r * 0.88)
  ctx.bezierCurveTo(-r * 0.6, r * 0.88, -r, r * 0.6, -r, r * 0.08)
  ctx.bezierCurveTo(-r, -r * 0.44, -r * 0.6, -r * 0.84, 0, -r * 0.84)
  ctx.closePath()
  shape(P.body, P.contour, mode === 'glow' ? lw * 1.6 : lw)

  // 纯白波浪冠：后两齿低珠从 U 谷间错落露出 → 冠体（侧齿尖 / 中齿尖之间为圆 U 谷）→ 前三珠
  for (const sx of [-1, 1]) {
    ctx.beginPath()
    ctx.arc(sx * r * 0.225, -r * 1.0, r * 0.065, 0, Math.PI * 2)
    shape(P.crown, P.contour, lw * 0.6)
  }
  const tipY = -r * 1.1
  const topY = -r * 1.27
  const valleyY = -r * 0.9
  ctx.beginPath()
  ctx.moveTo(-r * 0.38, -r * 0.66)
  ctx.lineTo(-r * 0.45, tipY)
  ctx.ellipse(-r * 0.225, tipY, r * 0.225, valleyY - tipY, 0, Math.PI, Math.PI / 2, true)
  ctx.ellipse(-r * 0.225, topY, r * 0.225, valleyY - topY, 0, Math.PI / 2, 0, true)
  ctx.ellipse(r * 0.225, topY, r * 0.225, valleyY - topY, 0, Math.PI, Math.PI / 2, true)
  ctx.ellipse(r * 0.225, tipY, r * 0.225, valleyY - tipY, 0, Math.PI / 2, 0, true)
  ctx.lineTo(r * 0.38, -r * 0.66)
  ctx.quadraticCurveTo(0, -r * 0.56, -r * 0.38, -r * 0.66)
  ctx.closePath()
  shape(P.crown, P.contour, lw * 0.8)
  for (const [bx, by, br] of [
    [-r * 0.45, -r * 1.15, 0.085],
    [0, -r * 1.32, 0.1],
    [r * 0.45, -r * 1.15, 0.085],
  ] as const) {
    ctx.beginPath()
    ctx.arc(bx, by, r * br, 0, Math.PI * 2)
    shape(P.crown, P.contour, lw * 0.6)
  }

  // 宝蓝竖椭圆吃豆眼：缺口统一朝右上（画布 y 向下：-38° … +5°），零眼白 / 描边 / 瞳孔
  const notch0 = -0.66
  const notch1 = 0.08
  const notchMid = (notch0 + notch1) / 2
  for (const sx of [-1, 1]) {
    const ex = sx * r * 0.36
    const ey = -r * 0.08
    const erx = r * 0.115
    const ery = r * 0.165
    ctx.beginPath()
    ctx.moveTo(ex + Math.cos(notchMid) * erx * 0.12, ey + Math.sin(notchMid) * ery * 0.12)
    ctx.ellipse(ex, ey, erx, ery, 0, notch1, notch0 + Math.PI * 2, false)
    ctx.closePath()
    solid(P.eye)
  }

  // 观者左嘴角红水滴舌（上挑外翻，压在笑弧端点之下）
  {
    const bx = -r * 0.3
    const by = r * 0.4
    const dx = -0.8
    const dy = -0.6
    const px = -dy
    const py = dx
    const len = r * 0.12
    const tr = r * 0.052
    const qx = bx + dx * len
    const qy = by + dy * len
    const ang = Math.atan2(py, px)
    ctx.beginPath()
    ctx.moveTo(bx + px * r * 0.022, by + py * r * 0.022)
    ctx.quadraticCurveTo(bx + dx * len * 0.45 + px * tr * 1.05, by + dy * len * 0.45 + py * tr * 1.05, qx + px * tr, qy + py * tr)
    ctx.arc(qx, qy, tr, ang, ang - Math.PI, true)
    ctx.quadraticCurveTo(bx + dx * len * 0.45 - px * tr * 1.05, by + dy * len * 0.45 - py * tr * 1.05, bx - px * r * 0.022, by - py * r * 0.022)
    ctx.closePath()
    solid(P.tongue)
  }
  // 宝蓝圆头笑弧
  ctx.beginPath()
  ctx.moveTo(-r * 0.3, r * 0.38)
  ctx.quadraticCurveTo(0, r * 0.76, r * 0.3, r * 0.38)
  ctx.strokeStyle = line ? lineColor : P.eye
  ctx.lineWidth = Math.max(1.5, r * 0.075)
  ctx.stroke()

  // 圆钝头胡萝卜鼻：自两眼间下方向观者右侧弯出并上翘（无描边）
  {
    const b0x = -r * 0.03
    const b0y = r * 0.13
    const ux = 0.926
    const uy = -0.377
    const nx = uy
    const ny = -ux
    const L = r * 0.29
    const r0 = r * 0.085
    const rt = r * 0.03
    const curl = r * 0.06
    const N = 12
    const at = (t: number): [number, number, number, number, number] => {
      const x = b0x + ux * L * t + nx * curl * t * t
      const y = b0y + uy * L * t + ny * curl * t * t
      let tx = ux * L + nx * curl * 2 * t
      let ty = uy * L + ny * curl * 2 * t
      const tl = Math.hypot(tx, ty) || 1
      tx /= tl
      ty /= tl
      return [x, y, ty, -tx, r0 + (rt - r0) * Math.pow(t, 0.9)]
    }
    ctx.beginPath()
    for (let i = 0; i <= N; i++) {
      const [x, y, ox, oy, rad] = at(i / N)
      if (i === 0) ctx.moveTo(x + ox * rad, y + oy * rad)
      else ctx.lineTo(x + ox * rad, y + oy * rad)
    }
    const [ex, ey, eox, eoy] = at(1)
    const tipAng = Math.atan2(eoy, eox)
    ctx.arc(ex, ey, rt, tipAng, tipAng + Math.PI, false)
    for (let i = N; i >= 0; i--) {
      const [x, y, ox, oy, rad] = at(i / N)
      ctx.lineTo(x - ox * rad, y - oy * rad)
    }
    const [sx0, sy0, sox, soy] = at(0)
    const baseAng = Math.atan2(-soy, -sox)
    ctx.arc(sx0, sy0, r0, baseAng, baseAng + Math.PI, false)
    ctx.closePath()
    shape(P.nose, null, 0)
  }
  ctx.restore()
}

function drawFasciaAtlas(
  ctx: CanvasRenderingContext2D,
  layout: DrinksAtlasLayout,
  brand: DrinksShopBrand,
  mode: 'color' | 'glow',
  reliefU: number | undefined,
): void {
  // 夜间三层反差：红底自发光压成深邃酒红，仅白字 / 徽标外轮廓 / 雪花 / 细发光边线保持纯白强自发光
  const red = mode === 'color' ? brand.colors.red : '#3d0309'
  const white = '#ffffff'
  ctx.fillStyle = red
  ctx.fillRect(0, 0, layout.widthPx, layout.heightPx)

  for (const rect of Object.values(layout.rects)) {
    const { x, y, w, h } = rect.px
    const pad = layout.padPx
    ctx.save()
    ctx.beginPath()
    ctx.rect(x - pad, y - pad, w + pad * 2, h + pad * 2)
    ctx.clip()
    ctx.fillStyle = red
    ctx.fillRect(x - pad, y - pad, w + pad * 2, h + pad * 2)
    if (mode === 'color') {
      // 顶部受光 / 底部内凹阴影（体块感，日间不发灰）
      const grad = ctx.createLinearGradient(0, y, 0, y + h)
      grad.addColorStop(0, 'rgba(255,255,255,0.10)')
      grad.addColorStop(0.55, 'rgba(255,255,255,0)')
      grad.addColorStop(1, 'rgba(60,0,4,0.18)')
      ctx.fillStyle = grad
      ctx.fillRect(x, y, w, h)
    }
    // 白色霓虹内框线
    const inset = h * 0.1
    ctx.strokeStyle = white
    ctx.lineWidth = Math.max(2, h * 0.028)
    roundRectPath(ctx, x + inset, y + inset, w - inset * 2, h - inset * 2, h * 0.12)
    ctx.stroke()

    const isNorth = rect.id === 'north'
    const reliefX = isNorth && reliefU !== undefined ? x + w * reliefU : null
    const headR = h * 0.3
    // 主字标区（避让北立面浮雕头）
    const textRight = reliefX !== null ? reliefX - h * 0.75 : x + w * 0.66
    const textLeft = x + inset + h * 0.35
    const textCx = (textLeft + textRight) / 2
    const titlePx = Math.round(h * 0.46)
    ctx.textBaseline = 'middle'
    ctx.textAlign = 'center'
    ctx.font = `900 ${titlePx}px ${FONT_ZH}`
    const titleW = Math.min(ctx.measureText(brand.nameZh).width, textRight - textLeft - headR * 3)
    const logoX = textCx - titleW / 2 - headR * 1.4
    drawMascotHead(ctx, logoX, y + h * 0.5, headR * 0.82, brand, mode === 'color' ? 'fill' : 'glow')
    ctx.fillStyle = white
    ctx.fillText(brand.nameZh, textCx + headR * 0.2, y + h * 0.46, textRight - textLeft - headR * 3)
    ctx.font = `700 ${Math.round(h * 0.14)}px ${FONT_EN}`
    ctx.fillText(`${brand.nameEn} · ${brand.tagline}`, textCx + headR * 0.2, y + h * 0.78, textRight - textLeft - headR * 3)
    if (isNorth) {
      // 门店标题距左侧白色内框线留足 ≥ 64px 呼吸边距（不贴框）
      ctx.textAlign = 'left'
      ctx.font = `800 ${Math.round(h * 0.2)}px ${FONT_ZH}`
      ctx.fillText(brand.storeTitle, x + inset + Math.max(64, h * 0.32), y + h * 0.78)
    }
    // 雪花群（避开字标与浮雕头）
    const flakes: Array<[number, number, number]> = isNorth
      ? [
          [0.035, 0.3, 0.12],
          [0.1, 0.26, 0.09],
          [textRight / w - x / w + 0.02, 0.28, 0.1],
          [(reliefX ?? x + w * 0.8) / w - x / w - 0.07, 0.3, 0.13],
          [(reliefX ?? x + w * 0.8) / w - x / w + 0.07, 0.32, 0.12],
          [(reliefX ?? x + w * 0.8) / w - x / w + 0.11, 0.7, 0.1],
          [0.97, 0.36, 0.1],
        ]
      : [
          [0.05, 0.32, 0.12],
          [0.12, 0.7, 0.09],
          [0.78, 0.3, 0.12],
          [0.88, 0.66, 0.1],
          [0.95, 0.32, 0.09],
        ]
    for (const [fu, fv, fr] of flakes) {
      if (fu <= 0.01 || fu >= 0.99) continue
      drawSnowflake(ctx, x + w * fu, y + h * fv, h * fr, white, Math.max(1.5, h * 0.022))
    }
    ctx.restore()
  }
}

function drawMenuAtlas(ctx: CanvasRenderingContext2D, layout: DrinksAtlasLayout, brand: DrinksShopBrand): void {
  ctx.fillStyle = '#101318'
  ctx.fillRect(0, 0, layout.widthPx, layout.heightPx)
  const r = layout.rects

  const main = r.menu_main
  if (main) {
    const { x, y, w, h } = main.px
    ctx.fillStyle = '#fffdf9'
    ctx.fillRect(x, y, w, h)
    const featured = ['passion_fruit_cup', 'mango_pomelo_sago', 'ice_lemon_water', 'pearl_milk_tea']
    const cardW = w / featured.length
    featured.forEach((id, idx) => {
      const item = DRINKS_MENU_BY_ID[id]
      const cx0 = x + idx * cardW
      const pad = h * 0.04
      // 高对比实拍卡片：饮品主色渐变底 + 杯身插画 + 果粒
      const grad = ctx.createLinearGradient(cx0, y, cx0 + cardW, y + h)
      grad.addColorStop(0, item?.cupColor ?? brand.colors.red)
      grad.addColorStop(1, brand.colors.deepRed)
      ctx.fillStyle = grad
      roundRectPath(ctx, cx0 + pad, y + pad, cardW - pad * 2, h - pad * 2, h * 0.06)
      ctx.fill()
      const cupX = cx0 + cardW * 0.28
      const cupTop = y + h * 0.2
      const cupBot = y + h * 0.9
      const cupW = cardW * 0.26
      ctx.fillStyle = 'rgba(255,255,255,0.9)'
      ctx.beginPath()
      ctx.moveTo(cupX - cupW / 2, cupTop)
      ctx.lineTo(cupX + cupW / 2, cupTop)
      ctx.lineTo(cupX + cupW * 0.38, cupBot)
      ctx.lineTo(cupX - cupW * 0.38, cupBot)
      ctx.closePath()
      ctx.fill()
      ctx.fillStyle = item?.cupColor ?? '#f2a73b'
      ctx.beginPath()
      ctx.moveTo(cupX - cupW * 0.46, cupTop + h * 0.1)
      ctx.lineTo(cupX + cupW * 0.46, cupTop + h * 0.1)
      ctx.lineTo(cupX + cupW * 0.37, cupBot - h * 0.02)
      ctx.lineTo(cupX - cupW * 0.37, cupBot - h * 0.02)
      ctx.closePath()
      ctx.fill()
      ctx.fillStyle = item?.accentColor ?? '#ffd34d'
      for (let k = 0; k < 5; k++) {
        ctx.beginPath()
        ctx.arc(cupX + (k - 2) * cupW * 0.17, cupTop + h * (0.34 + (k % 2) * 0.16), h * 0.05, 0, Math.PI * 2)
        ctx.fill()
      }
      ctx.strokeStyle = brand.colors.red
      ctx.lineWidth = Math.max(2, h * 0.02)
      ctx.beginPath()
      ctx.moveTo(cupX + cupW * 0.1, cupTop - h * 0.12)
      ctx.lineTo(cupX + cupW * 0.02, cupTop + h * 0.3)
      ctx.stroke()
      // 名称 + 价格（深色描边白字，高对比）
      ctx.textAlign = 'left'
      ctx.textBaseline = 'middle'
      const tx = cx0 + cardW * 0.5
      ctx.font = `900 ${Math.round(h * 0.15)}px ${FONT_ZH}`
      ctx.lineWidth = Math.max(3, h * 0.03)
      ctx.strokeStyle = 'rgba(40,10,10,0.55)'
      ctx.strokeText(item?.name ?? id, tx, y + h * 0.3, cardW * 0.46)
      ctx.fillStyle = '#ffffff'
      ctx.fillText(item?.name ?? id, tx, y + h * 0.3, cardW * 0.46)
      ctx.fillStyle = brand.colors.red
      roundRectPath(ctx, tx, y + h * 0.48, cardW * 0.4, h * 0.26, h * 0.06)
      ctx.fill()
      ctx.fillStyle = '#ffffff'
      ctx.font = `900 ${Math.round(h * 0.2)}px ${FONT_EN}`
      ctx.fillText(`¥${item?.price ?? '--'}`, tx + cardW * 0.04, y + h * 0.61, cardW * 0.34)
      ctx.fillStyle = '#3a2a1e'
      ctx.font = `700 ${Math.round(h * 0.08)}px ${FONT_ZH}`
      ctx.fillText(idx === 0 ? '人气 TOP1' : '招牌推荐', tx, y + h * 0.86, cardW * 0.44)
    })
    ctx.fillStyle = '#111'
    for (let k = 1; k < featured.length; k++) ctx.fillRect(x + k * cardW - 2, y, 4, h)
  }

  const call = r.call_screen
  if (call) {
    const { x, y, w, h } = call.px
    ctx.fillStyle = '#0d1117'
    ctx.fillRect(x, y, w, h)
    const split = x + w * 0.46
    ctx.fillStyle = '#262d38'
    ctx.fillRect(x, y, split - x, h * 0.24)
    ctx.fillStyle = brand.colors.red
    ctx.fillRect(split, y, x + w - split, h * 0.24)
    ctx.fillStyle = '#ffffff'
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.font = `800 ${Math.round(h * 0.12)}px ${FONT_ZH}`
    ctx.fillText('制作中 MAKING', (x + split) / 2, y + h * 0.12, split - x - 8)
    ctx.fillText(`${brand.callScreenTitle} READY`, (split + x + w) / 2, y + h * 0.12, x + w - split - 8)
    ctx.font = `700 ${Math.round(h * 0.13)}px ${FONT_EN}`
    ctx.fillStyle = '#c9d3df'
    ;['A011', 'A012', 'A013', 'A014'].forEach((num, idx) => {
      ctx.fillText(num, x + (split - x) * (idx % 2 === 0 ? 0.28 : 0.72), y + h * (0.42 + Math.floor(idx / 2) * 0.3))
    })
    ctx.fillStyle = '#ffd84a'
    ctx.font = `900 ${Math.round(h * 0.24)}px ${FONT_EN}`
    ctx.fillText('A008', (split + x + w) / 2, y + h * 0.48)
    ctx.fillStyle = '#ffffff'
    ctx.font = `800 ${Math.round(h * 0.17)}px ${FONT_EN}`
    ctx.fillText('A009', (split + x + w) / 2, y + h * 0.78)
    ctx.fillStyle = '#3a4250'
    ctx.fillRect(split - 2, y, 4, h)
  }

  for (const [id, text] of [
    ['label_order', brand.orderLabel],
    ['label_pickup', brand.pickupLabel],
  ] as const) {
    const lab = r[id]
    if (!lab) continue
    const { x, y, w, h } = lab.px
    ctx.fillStyle = brand.colors.red
    ctx.fillRect(x, y, w, h)
    ctx.fillStyle = '#ffffff'
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.font = `900 ${Math.round(h * 0.62)}px ${FONT_ZH}`
    ctx.fillText(text, x + w / 2, y + h * 0.54, w * 0.92)
  }

  // 前台 POS 触摸屏：深蓝底 + 红色顶栏 + 白色订单卡片（红价签）+ 红色结算键（微亮，不过曝）
  const pos = r.pos_ui
  if (pos) {
    const { x, y, w, h } = pos.px
    const bg = ctx.createLinearGradient(0, y, 0, y + h)
    bg.addColorStop(0, '#16336b')
    bg.addColorStop(1, '#0b1d42')
    ctx.fillStyle = bg
    ctx.fillRect(x, y, w, h)
    ctx.fillStyle = brand.colors.red
    ctx.fillRect(x, y, w, h * 0.16)
    ctx.fillStyle = '#ffffff'
    ctx.textAlign = 'left'
    ctx.textBaseline = 'middle'
    ctx.font = `800 ${Math.max(8, Math.round(h * 0.11))}px ${FONT_ZH}`
    ctx.fillText('点单 POS', x + w * 0.04, y + h * 0.085, w * 0.5)
    ctx.textAlign = 'right'
    ctx.fillText('A015', x + w * 0.96, y + h * 0.085, w * 0.3)
    const cardW = w * 0.29
    const cardH = h * 0.34
    for (let k = 0; k < 6; k++) {
      const col = k % 3
      const row = Math.floor(k / 3)
      const cx0 = x + w * 0.035 + col * (cardW + w * 0.02)
      const cy0 = y + h * 0.21 + row * (cardH + h * 0.03)
      ctx.fillStyle = k === 0 ? '#fff3c4' : '#ffffff'
      roundRectPath(ctx, cx0, cy0, cardW * 0.66, cardH, h * 0.03)
      ctx.fill()
      ctx.fillStyle = ['#f7d33f', '#e8435a', '#8cbf4c', '#d49448', '#7a3d9e', '#ffb21c'][k]
      ctx.beginPath()
      ctx.arc(cx0 + cardW * 0.33, cy0 + cardH * 0.38, cardH * 0.22, 0, Math.PI * 2)
      ctx.fill()
      ctx.fillStyle = brand.colors.red
      ctx.fillRect(cx0 + cardW * 0.06, cy0 + cardH * 0.72, cardW * 0.54, cardH * 0.18)
    }
    // 右侧订单栏 + 结算键
    const listX = x + w * 0.64
    ctx.fillStyle = '#ffffff'
    roundRectPath(ctx, listX, y + h * 0.21, w * 0.33, h * 0.5, h * 0.03)
    ctx.fill()
    ctx.fillStyle = '#9aa6b8'
    for (let k = 0; k < 4; k++) ctx.fillRect(listX + w * 0.03, y + h * (0.28 + k * 0.1), w * (0.18 - (k % 2) * 0.05), h * 0.04)
    ctx.fillStyle = brand.colors.red
    for (let k = 0; k < 4; k++) ctx.fillRect(listX + w * 0.25, y + h * (0.28 + k * 0.1), w * 0.05, h * 0.04)
    roundRectPath(ctx, listX, y + h * 0.76, w * 0.33, h * 0.18, h * 0.04)
    ctx.fill()
    ctx.fillStyle = '#ffffff'
    ctx.textAlign = 'center'
    ctx.font = `900 ${Math.max(8, Math.round(h * 0.12))}px ${FONT_ZH}`
    ctx.fillText('结算 ¥8', listX + w * 0.165, y + h * 0.85, w * 0.3)
  }

  // 冷柜顶部温度数显：黑底绿字 + 白色运行灯点
  const temp = r.temp_display
  if (temp) {
    const { x, y, w, h } = temp.px
    ctx.fillStyle = '#05080a'
    ctx.fillRect(x, y, w, h)
    ctx.fillStyle = '#3dff8a'
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.font = `800 ${Math.max(8, Math.round(h * 0.78))}px ${FONT_EN}`
    ctx.fillText('-18°C', x + w * 0.42, y + h * 0.54, w * 0.7)
    ctx.fillStyle = '#ffffff'
    ctx.beginPath()
    ctx.arc(x + w * 0.88, y + h * 0.5, h * 0.18, 0, Math.PI * 2)
    ctx.fill()
  }
}

function drawDecalAtlas(ctx: CanvasRenderingContext2D, layout: DrinksAtlasLayout, brand: DrinksShopBrand): void {
  ctx.fillStyle = '#f7f4ef'
  ctx.fillRect(0, 0, layout.widthPx, layout.heightPx)
  const r = layout.rects
  const red = brand.colors.red

  const front = r.counter_front
  if (front) {
    const { x, y, w, h } = front.px
    ctx.fillStyle = '#fbf8f3'
    ctx.fillRect(x, y, w, h)
    // 正红线描吉祥物暗纹（等距重复 + 雪花点缀）
    const step = front.px.w / Math.max(1, Math.round(front.widthM / 0.95))
    ctx.globalAlpha = 0.5
    for (let k = 0; k * step < w; k++) {
      const cx = x + step * (k + 0.5)
      if (k % 2 === 0) drawMascotHead(ctx, cx, y + h * 0.6, h * 0.2, brand, 'line', red)
      else drawSnowflake(ctx, cx, y + h * 0.52, h * 0.16, red, Math.max(1.5, h * 0.018))
    }
    ctx.globalAlpha = 1
    ctx.fillStyle = red
    ctx.fillRect(x, y, w, Math.max(3, h * 0.07))
    ctx.fillRect(x, y + h - Math.max(2, h * 0.03), w, Math.max(2, h * 0.03))
  }

  const zones: Array<[string, string, string]> = [
    ['zone_topping', '加料碎冰', 'TOPPINGS · ICE · CUPS'],
    ['zone_tea', '茶汤奶液', 'TEA & MILK · FRUCTOSE'],
    ['zone_shaker', '摇杯封口', 'SHAKE · SEAL · LABEL'],
    ['zone_icecream', '冰淇淋', 'SOFT SERVE · CONE · SUNDAE'],
  ]
  for (const [id, title, sub] of zones) {
    const z = r[id]
    if (!z) continue
    const { x, y, w, h } = z.px
    ctx.fillStyle = '#ffffff'
    ctx.fillRect(x, y, w, h)
    ctx.fillStyle = red
    ctx.fillRect(x, y, h * 0.16, h)
    ctx.textAlign = 'left'
    ctx.textBaseline = 'middle'
    ctx.fillStyle = red
    ctx.font = `900 ${Math.round(h * 0.42)}px ${FONT_ZH}`
    ctx.fillText(title, x + h * 0.32, y + h * 0.36, w - h * 0.5)
    ctx.fillStyle = '#4a4f57'
    ctx.font = `700 ${Math.round(h * 0.2)}px ${FONT_EN}`
    ctx.fillText(sub, x + h * 0.32, y + h * 0.76, w - h * 0.5)
  }

  const sop = r.sop_board
  if (sop) {
    const { x, y, w, h } = sop.px
    ctx.fillStyle = '#ffffff'
    ctx.fillRect(x, y, w, h)
    ctx.fillStyle = red
    ctx.fillRect(x, y, w, h * 0.16)
    ctx.fillStyle = '#ffffff'
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.font = `900 ${Math.round(h * 0.1)}px ${FONT_ZH}`
    ctx.fillText('操作规范 SOP', x + w / 2, y + h * 0.08, w * 0.9)
    ctx.fillStyle = '#b8bec6'
    for (let k = 0; k < 7; k++) {
      ctx.fillRect(x + w * 0.16, y + h * (0.24 + k * 0.1), w * (0.62 - (k % 3) * 0.08), h * 0.035)
      ctx.strokeStyle = red
      ctx.lineWidth = 2
      ctx.strokeRect(x + w * 0.06, y + h * (0.225 + k * 0.1), h * 0.05, h * 0.05)
    }
  }

  const blade = r.blade_sign
  if (blade) {
    const { x, y, w, h } = blade.px
    ctx.fillStyle = red
    ctx.fillRect(x, y, w, h)
    drawMascotHead(ctx, x + w / 2, y + w * 0.75, w * 0.26, brand, 'fill')
    ctx.fillStyle = '#ffffff'
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.font = `900 ${Math.round(w * 0.5)}px ${FONT_ZH}`
    const chars = [...brand.nameZh]
    chars.forEach((ch, idx) => ctx.fillText(ch, x + w / 2, y + w * 1.45 + idx * w * 0.62))
  }
}

/** 描边粗体标题（高对比海报字）。 */
function posterTitle(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, px: number, fill: string, stroke: string, maxW: number): void {
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.font = `900 ${Math.round(px)}px ${FONT_ZH}`
  ctx.lineJoin = 'round'
  ctx.lineWidth = Math.max(3, px * 0.16)
  ctx.strokeStyle = stroke
  ctx.strokeText(text, x, y, maxW)
  ctx.fillStyle = fill
  ctx.fillText(text, x, y, maxW)
}

function posterPriceBadge(ctx: CanvasRenderingContext2D, cx: number, cy: number, r: number, price: string, bg: string, fg: string): void {
  ctx.fillStyle = 'rgba(0,0,0,0.18)'
  ctx.beginPath()
  ctx.arc(cx + r * 0.06, cy + r * 0.08, r, 0, Math.PI * 2)
  ctx.fill()
  ctx.fillStyle = bg
  ctx.beginPath()
  ctx.arc(cx, cy, r, 0, Math.PI * 2)
  ctx.fill()
  ctx.strokeStyle = '#ffffff'
  ctx.lineWidth = Math.max(2, r * 0.08)
  ctx.beginPath()
  ctx.arc(cx, cy, r * 0.86, 0, Math.PI * 2)
  ctx.stroke()
  ctx.fillStyle = fg
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.font = `900 ${Math.round(r * 0.9)}px ${FONT_EN}`
  ctx.fillText(price, cx, cy + r * 0.04, r * 1.6)
}

function drawLemonHalf(ctx: CanvasRenderingContext2D, cx: number, cy: number, r: number): void {
  ctx.fillStyle = '#f4c20d'
  ctx.beginPath()
  ctx.arc(cx, cy, r, 0, Math.PI * 2)
  ctx.fill()
  ctx.fillStyle = '#fff7c8'
  ctx.beginPath()
  ctx.arc(cx, cy, r * 0.86, 0, Math.PI * 2)
  ctx.fill()
  ctx.fillStyle = '#ffe14a'
  for (let k = 0; k < 8; k++) {
    const a0 = (k / 8) * Math.PI * 2 + 0.06
    const a1 = ((k + 1) / 8) * Math.PI * 2 - 0.06
    ctx.beginPath()
    ctx.moveTo(cx + Math.cos((a0 + a1) / 2) * r * 0.1, cy + Math.sin((a0 + a1) / 2) * r * 0.1)
    ctx.arc(cx, cy, r * 0.78, a0, a1)
    ctx.closePath()
    ctx.fill()
  }
}

/** 西立面海报灯箱：白边 + 高对比实拍海报风格（大杯 / 大甜筒主体 + 价签 + 卖点条）。 */
function drawPosterAtlas(ctx: CanvasRenderingContext2D, layout: DrinksAtlasLayout, brand: DrinksShopBrand): void {
  ctx.fillStyle = '#ffffff'
  ctx.fillRect(0, 0, layout.widthPx, layout.heightPx)
  const red = brand.colors.red
  for (const poster of brand.westPosters) {
    const rect = layout.rects[poster.id]
    if (!rect) continue
    const { x: X, y: Y, w: W, h: H } = rect.px
    // 白色卡纸边
    ctx.fillStyle = '#ffffff'
    ctx.fillRect(X, Y, W, H)
    const b = Math.round(W * 0.045)
    const x = X + b
    const y = Y + b
    const w = W - b * 2
    const h = H - b * 2
    ctx.save()
    ctx.beginPath()
    ctx.rect(x, y, w, h)
    ctx.clip()
    if (poster.art === 'lemon_cup') {
      const bg = ctx.createLinearGradient(0, y, 0, y + h)
      bg.addColorStop(0, '#fff59a')
      bg.addColorStop(0.55, '#ffe23a')
      bg.addColorStop(1, '#ffc21a')
      ctx.fillStyle = bg
      ctx.fillRect(x, y, w, h)
      // 放射光芒
      ctx.fillStyle = 'rgba(255,255,255,0.28)'
      const sx = x + w * 0.5
      const sy = y + h * 0.56
      for (let k = 0; k < 14; k++) {
        const a = (k / 14) * Math.PI * 2
        ctx.beginPath()
        ctx.moveTo(sx, sy)
        ctx.arc(sx, sy, h, a, a + 0.12)
        ctx.closePath()
        ctx.fill()
      }
      // 大杯：透明杯身 + 柠檬水 + 冰块 + 柠檬片 + 红色杯套 + 穹顶盖 + 吸管
      const topY = y + h * 0.36
      const botY = y + h * 0.9
      const topW = w * 0.46
      const botW = w * 0.34
      const cxp = x + w * 0.46
      const cupPath = (inset: number) => {
        ctx.beginPath()
        ctx.moveTo(cxp - topW / 2 + inset, topY + inset)
        ctx.lineTo(cxp + topW / 2 - inset, topY + inset)
        ctx.lineTo(cxp + botW / 2 - inset, botY - inset)
        ctx.lineTo(cxp - botW / 2 + inset, botY - inset)
        ctx.closePath()
      }
      ctx.fillStyle = 'rgba(0,0,0,0.12)'
      ctx.beginPath()
      ctx.ellipse(cxp, botY + h * 0.012, botW * 0.62, h * 0.018, 0, 0, Math.PI * 2)
      ctx.fill()
      cupPath(0)
      ctx.fillStyle = 'rgba(255,255,255,0.7)'
      ctx.fill()
      cupPath(w * 0.012)
      const drink = ctx.createLinearGradient(0, topY, 0, botY)
      drink.addColorStop(0, '#fff3a0')
      drink.addColorStop(1, '#f7c80c')
      ctx.fillStyle = drink
      ctx.fill()
      ctx.save()
      cupPath(w * 0.012)
      ctx.clip()
      ctx.fillStyle = 'rgba(255,255,255,0.75)'
      for (const [ix, iy, s] of [
        [-0.12, 0.08, 0.09],
        [0.06, 0.05, 0.1],
        [0.13, 0.16, 0.08],
        [-0.05, 0.2, 0.085],
      ] as const) {
        roundRectPath(ctx, cxp + w * ix - (w * s) / 2, topY + h * iy, w * s, w * s, w * 0.02)
        ctx.fill()
      }
      drawLemonHalf(ctx, cxp - w * 0.1, topY + h * 0.36, w * 0.085)
      drawLemonHalf(ctx, cxp + w * 0.1, topY + h * 0.44, w * 0.075)
      ctx.restore()
      // 红色杯套 + 白雪花
      ctx.fillStyle = red
      const bandY = topY + h * 0.24
      const bandH = h * 0.085
      const kTop = (bandY - topY) / (botY - topY)
      const kBot = (bandY + bandH - topY) / (botY - topY)
      const wAt = (k: number) => topW + (botW - topW) * k
      ctx.beginPath()
      ctx.moveTo(cxp - wAt(kTop) / 2, bandY)
      ctx.lineTo(cxp + wAt(kTop) / 2, bandY)
      ctx.lineTo(cxp + wAt(kBot) / 2, bandY + bandH)
      ctx.lineTo(cxp - wAt(kBot) / 2, bandY + bandH)
      ctx.closePath()
      ctx.fill()
      drawSnowflake(ctx, cxp, bandY + bandH / 2, bandH * 0.36, '#ffffff', Math.max(1.5, bandH * 0.07))
      // 杯身高光
      ctx.fillStyle = 'rgba(255,255,255,0.55)'
      ctx.beginPath()
      ctx.moveTo(cxp - topW * 0.4, topY + h * 0.02)
      ctx.lineTo(cxp - topW * 0.3, topY + h * 0.02)
      ctx.lineTo(cxp - botW * 0.26, botY - h * 0.02)
      ctx.lineTo(cxp - botW * 0.36, botY - h * 0.02)
      ctx.closePath()
      ctx.fill()
      // 穹顶盖 + 吸管
      ctx.strokeStyle = 'rgba(255,255,255,0.95)'
      ctx.lineWidth = Math.max(2, w * 0.012)
      ctx.fillStyle = 'rgba(255,255,255,0.45)'
      ctx.beginPath()
      ctx.ellipse(cxp, topY, topW / 2 + w * 0.01, h * 0.075, 0, Math.PI, 0)
      ctx.closePath()
      ctx.fill()
      ctx.stroke()
      ctx.strokeStyle = red
      ctx.lineWidth = Math.max(4, w * 0.03)
      ctx.lineCap = 'round'
      ctx.beginPath()
      ctx.moveTo(cxp + w * 0.04, topY + h * 0.12)
      ctx.lineTo(cxp + w * 0.1, topY - h * 0.17)
      ctx.stroke()
      // 前景大柠檬
      drawLemonHalf(ctx, x + w * 0.12, y + h * 0.86, w * 0.14)
      drawLemonHalf(ctx, x + w * 0.86, y + h * 0.9, w * 0.12)
      // 标题 + 价签 + 卖点条
      posterTitle(ctx, poster.title, x + w * 0.5, y + h * 0.1, h * 0.085, red, '#ffffff', w * 0.92)
      ctx.fillStyle = red
      roundRectPath(ctx, x + w * 0.2, y + h * 0.17, w * 0.6, h * 0.065, h * 0.03)
      ctx.fill()
      ctx.fillStyle = '#ffffff'
      ctx.font = `800 ${Math.round(h * 0.042)}px ${FONT_ZH}`
      ctx.fillText(poster.sub, x + w * 0.5, y + h * 0.204, w * 0.56)
      posterPriceBadge(ctx, x + w * 0.8, y + h * 0.4, w * 0.13, poster.price, red, '#ffffff')
    } else {
      const bg = ctx.createLinearGradient(0, y, 0, y + h)
      bg.addColorStop(0, '#ff5a6a')
      bg.addColorStop(0.6, red)
      bg.addColorStop(1, brand.colors.deepRed)
      ctx.fillStyle = bg
      ctx.fillRect(x, y, w, h)
      for (const [fu, fv, fr] of [
        [0.1, 0.3, 0.05],
        [0.88, 0.62, 0.04],
        [0.16, 0.6, 0.035],
        [0.9, 0.3, 0.03],
        [0.5, 0.26, 0.03],
      ] as const) {
        drawSnowflake(ctx, x + w * fu, y + h * fv, w * fr * 1.6, 'rgba(255,255,255,0.55)', Math.max(1.5, w * 0.008))
      }
      // 大甜筒：华夫锥 + 三层螺旋白冰淇淋
      const cxp = x + w * 0.56
      const coneTop = y + h * 0.5
      const coneBot = y + h * 0.84
      const coneW = w * 0.32
      ctx.fillStyle = '#d99b52'
      ctx.beginPath()
      ctx.moveTo(cxp - coneW / 2, coneTop)
      ctx.lineTo(cxp + coneW / 2, coneTop)
      ctx.lineTo(cxp, coneBot)
      ctx.closePath()
      ctx.fill()
      ctx.save()
      ctx.clip()
      ctx.strokeStyle = '#a96c2e'
      ctx.lineWidth = Math.max(2, w * 0.008)
      for (let k = -6; k <= 6; k++) {
        ctx.beginPath()
        ctx.moveTo(cxp + k * w * 0.05, coneTop)
        ctx.lineTo(cxp + k * w * 0.05 + w * 0.2, coneBot)
        ctx.moveTo(cxp + k * w * 0.05, coneTop)
        ctx.lineTo(cxp + k * w * 0.05 - w * 0.2, coneBot)
        ctx.stroke()
      }
      ctx.restore()
      const cream = (cy: number, rw: number, rh: number) => {
        ctx.fillStyle = '#fffaf0'
        ctx.beginPath()
        ctx.ellipse(cxp, cy, rw, rh, 0, 0, Math.PI * 2)
        ctx.fill()
        ctx.strokeStyle = 'rgba(190,170,150,0.55)'
        ctx.lineWidth = Math.max(1.5, w * 0.006)
        ctx.beginPath()
        ctx.ellipse(cxp, cy + rh * 0.2, rw * 0.86, rh * 0.62, 0, 0.15 * Math.PI, 0.85 * Math.PI)
        ctx.stroke()
      }
      cream(coneTop - h * 0.005, coneW * 0.6, h * 0.05)
      cream(coneTop - h * 0.065, coneW * 0.48, h * 0.045)
      cream(coneTop - h * 0.12, coneW * 0.34, h * 0.04)
      ctx.fillStyle = '#fffaf0'
      ctx.beginPath()
      ctx.moveTo(cxp - coneW * 0.2, coneTop - h * 0.14)
      ctx.quadraticCurveTo(cxp + coneW * 0.05, coneTop - h * 0.24, cxp + coneW * 0.08, coneTop - h * 0.22)
      ctx.quadraticCurveTo(cxp + coneW * 0.12, coneTop - h * 0.16, cxp + coneW * 0.2, coneTop - h * 0.14)
      ctx.closePath()
      ctx.fill()
      // 吉祥物探头
      drawMascotHead(ctx, x + w * 0.2, y + h * 0.72, w * 0.13, brand, 'fill')
      posterTitle(ctx, poster.title, x + w * 0.5, y + h * 0.1, h * 0.085, '#ffffff', brand.colors.deepRed, w * 0.92)
      ctx.fillStyle = '#ffffff'
      roundRectPath(ctx, x + w * 0.26, y + h * 0.17, w * 0.48, h * 0.065, h * 0.03)
      ctx.fill()
      ctx.fillStyle = red
      ctx.textAlign = 'center'
      ctx.textBaseline = 'middle'
      ctx.font = `800 ${Math.round(h * 0.042)}px ${FONT_ZH}`
      ctx.fillText(poster.sub, x + w * 0.5, y + h * 0.204, w * 0.44)
      posterPriceBadge(ctx, x + w * 0.82, y + h * 0.4, w * 0.13, poster.price, '#ffd23f', red)
    }
    if (poster.footer) {
      ctx.fillStyle = brand.colors.deepRed
      ctx.fillRect(x, y + h * 0.9, w, h * 0.1)
      ctx.fillStyle = '#ffffff'
      ctx.textAlign = 'center'
      ctx.textBaseline = 'middle'
      ctx.font = `900 ${Math.round(h * 0.05)}px ${FONT_ZH}`
      ctx.fillText(poster.footer, x + w * 0.5, y + h * 0.952, w * 0.8)
      drawSnowflake(ctx, x + w * 0.07, y + h * 0.95, h * 0.03, '#ffffff', Math.max(1.5, h * 0.005))
      drawSnowflake(ctx, x + w * 0.93, y + h * 0.95, h * 0.03, '#ffffff', Math.max(1.5, h * 0.005))
    }
    ctx.restore()
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// 5. 材质包
// ─────────────────────────────────────────────────────────────────────────────

export function createDrinksShopMaterials(
  skinOverride?: Partial<DrinkSkinConfig>,
  options: DrinksShopMaterialOptions = {},
): DrinksShopMaterialPack {
  const skin = resolveDrinkSkin({ ...DEFAULT_DRINK_SKIN, ...skinOverride })
  const brand = options.brand ?? DRINKS_SHOP_BRAND
  const swatches = createDrinksPaletteSwatches(brand)
  const textures: THREE.Texture[] = []
  const materials: THREE.Material[] = []
  const tierOf = new Map<THREE.MeshStandardMaterial, DrinksEmissiveTierId>()
  let currentNight = 0

  const own = <T extends THREE.Texture | null>(t: T): T => {
    if (t) textures.push(t)
    return t
  }
  const register = <T extends THREE.MeshStandardMaterial>(mat: T, tier: DrinksEmissiveTierId, name: string): T => {
    mat.name = `drinks.shop.${name}`
    mat.emissiveIntensity = DRINKS_EMISSIVE_TIERS[tier].day
    materials.push(mat)
    tierOf.set(mat, tier)
    return mat
  }

  const palette = buildPaletteTextures(swatches)
  own(palette.albedo)
  own(palette.pbr)
  own(palette.glow)
  const terrazzo = own(buildTerrazzoTexture())
  const graniteTex = own(buildGraniteTexture())
  const subwayTex = own(buildSubwayTileTexture())
  const spillTex = own(buildSpillTexture())

  const fasciaSpec = options.fascia ?? { northWidthM: 11.5, westWidthM: 7.6, heightM: 0.7 }
  const fasciaItems: DrinksAtlasItem[] = [{ id: 'north', widthM: fasciaSpec.northWidthM, heightM: fasciaSpec.heightM }]
  if (fasciaSpec.westWidthM > 0) fasciaItems.push({ id: 'west', widthM: fasciaSpec.westWidthM, heightM: fasciaSpec.heightM })
  const fasciaAtlas = packDrinksAtlas(fasciaItems, DRINKS_FASCIA_ATLAS_SIZE.widthPx, DRINKS_FASCIA_ATLAS_SIZE.heightPx, 6)
  const menuAtlas = packDrinksAtlas(DRINKS_MENU_ATLAS_ITEMS, DRINKS_MENU_ATLAS_SIZE.widthPx, DRINKS_MENU_ATLAS_SIZE.heightPx, 8)
  const decalAtlas = packDrinksAtlas(DRINKS_DECAL_ATLAS_ITEMS, DRINKS_DECAL_ATLAS_SIZE.widthPx, DRINKS_DECAL_ATLAS_SIZE.heightPx, 8)

  const fasciaTex = own(
    makeCanvasTexture(fasciaAtlas.widthPx, fasciaAtlas.heightPx, ctx =>
      drawFasciaAtlas(ctx, fasciaAtlas, brand, 'color', fasciaSpec.reliefU),
    ),
  )
  // 自发光遮罩半分辨率（2048×120）：白字/雪花/霓虹框满亮，红底仅留深红
  const fasciaGlowTex = own(
    makeCanvasTexture(fasciaAtlas.widthPx / 2, fasciaAtlas.heightPx / 2, ctx => {
      ctx.scale(0.5, 0.5)
      drawFasciaAtlas(ctx, fasciaAtlas, brand, 'glow', fasciaSpec.reliefU)
    }),
  )
  const menuTex = own(makeCanvasTexture(menuAtlas.widthPx, menuAtlas.heightPx, ctx => drawMenuAtlas(ctx, menuAtlas, brand)))
  const decalTex = own(makeCanvasTexture(decalAtlas.widthPx, decalAtlas.heightPx, ctx => drawDecalAtlas(ctx, decalAtlas, brand)))
  const posterAtlas = packDrinksAtlas(DRINKS_POSTER_ATLAS_ITEMS, DRINKS_POSTER_ATLAS_SIZE.widthPx, DRINKS_POSTER_ATLAS_SIZE.heightPx, 8)
  const posterTex = own(makeCanvasTexture(posterAtlas.widthPx, posterAtlas.heightPx, ctx => drawPosterAtlas(ctx, posterAtlas, brand)))

  const paletteParams = {
    map: palette.albedo,
    roughnessMap: palette.pbr,
    metalnessMap: palette.pbr,
    roughness: 1,
    metalness: 1,
    emissive: new THREE.Color(0xffffff),
    emissiveMap: palette.glow,
  }

  const solidMat = register(new THREE.MeshStandardMaterial({ ...paletteParams }), 'ambient', 'solid')
  const statueMat = register(
    new THREE.MeshPhysicalMaterial({ ...paletteParams, clearcoat: 0.85, clearcoatRoughness: 0.1, side: THREE.DoubleSide }),
    'statue',
    'statue',
  )
  installDrinksSculptShading(statueMat)
  const floorMat = register(
    new THREE.MeshStandardMaterial({ map: terrazzo, roughness: 0.14, metalness: 0.02, emissive: new THREE.Color(0xffffff), emissiveMap: terrazzo }),
    'ambient',
    'terrazzo',
  )
  const glassMat = register(
    new THREE.MeshStandardMaterial({
      color: '#e4f3fa',
      roughness: 0.04,
      metalness: 0.15,
      transparent: true,
      opacity: 0.16,
      depthWrite: false,
      side: THREE.DoubleSide,
      emissive: new THREE.Color('#ffe6c0'),
    }),
    'glass',
    'glass',
  )
  const fasciaSignMat = register(
    new THREE.MeshStandardMaterial({
      map: fasciaTex,
      color: fasciaTex ? 0xffffff : brand.colors.red,
      roughness: 0.3,
      metalness: 0,
      emissive: new THREE.Color(fasciaTex ? 0xffffff : brand.colors.deepRed),
      emissiveMap: fasciaGlowTex,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    }),
    'tier1',
    'fascia-sign',
  )
  const fasciaBackMat = register(
    new THREE.MeshStandardMaterial({ color: brand.colors.red, roughness: 0.38, metalness: 0, emissive: new THREE.Color('#5a0610') }),
    'tier3',
    'fascia-back',
  )
  const menuScreenMat = register(
    new THREE.MeshStandardMaterial({
      map: menuTex,
      color: menuTex ? 0xffffff : '#20262f',
      roughness: 0.22,
      emissive: new THREE.Color(menuTex ? 0xffffff : '#3a4452'),
      emissiveMap: menuTex,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    }),
    'tier1',
    'menu-screen',
  )
  const decalMat = register(
    new THREE.MeshStandardMaterial({
      map: decalTex,
      color: decalTex ? 0xffffff : '#f6f1ea',
      roughness: 0.38,
      emissive: new THREE.Color(0xffffff),
      emissiveMap: decalTex,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    }),
    'ambient',
    'decal',
  )
  const warmGlowMat = register(
    new THREE.MeshStandardMaterial({ color: '#fff7ea', roughness: 0.3, emissive: new THREE.Color('#ffe2b0') }),
    'tier2',
    'warm-glow',
  )
  const ceilingLampMat = register(
    new THREE.MeshStandardMaterial({ color: '#fffaf0', roughness: 0.25, metalness: 0, emissive: new THREE.Color('#ffe4ac') }),
    'lamp',
    'ceiling-lamp',
  )
  const posterMat = register(
    new THREE.MeshStandardMaterial({
      map: posterTex,
      color: posterTex ? 0xffffff : '#ffe14a',
      roughness: 0.28,
      metalness: 0,
      emissive: new THREE.Color(posterTex ? 0xffffff : '#ffe14a'),
      emissiveMap: posterTex,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    }),
    'lightbox',
    'poster-lightbox',
  )
  const kickSpillMat = register(
    new THREE.MeshStandardMaterial({
      color: 0x000000,
      roughness: 1,
      metalness: 0,
      emissive: new THREE.Color('#ffd79a'),
      emissiveMap: spillTex,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      polygonOffset: true,
      polygonOffsetFactor: -4,
      polygonOffsetUnits: -4,
    }),
    'spill',
    'kick-spill',
  )
  const graniteMat = register(
    new THREE.MeshStandardMaterial({
      map: graniteTex,
      roughness: 0.86,
      metalness: 0,
      emissive: new THREE.Color(0xffffff),
      emissiveMap: graniteTex,
    }),
    'ambient',
    'granite-charcoal',
  )
  const tileMat = register(
    new THREE.MeshStandardMaterial({
      map: subwayTex,
      roughness: 0.14,
      metalness: 0,
      emissive: new THREE.Color(0xffffff),
      emissiveMap: subwayTex,
    }),
    'tile',
    'subway-tile',
  )
  const hero = brand.mascot.heroSign
  const heroHeadMat = register(
    new THREE.MeshPhysicalMaterial({
      ...paletteParams,
      emissive: new THREE.Color(hero.headGlow),
      clearcoat: 0.85,
      clearcoatRoughness: 0.12,
      side: THREE.DoubleSide,
    }),
    'heroHead',
    'hero-head',
  )
  installDrinksSculptShading(heroHeadMat)
  const heroBackboardMat = register(
    new THREE.MeshStandardMaterial({ color: hero.backboard, roughness: 0.38, metalness: 0, emissive: new THREE.Color(hero.backboardGlow) }),
    'heroBackboard',
    'hero-backboard',
  )
  const heroRingMat = register(
    new THREE.MeshStandardMaterial({ color: brand.colors.white, roughness: 0.28, metalness: 0, emissive: new THREE.Color(hero.ringGlow) }),
    'heroRing',
    'hero-ring',
  )

  const emissiveTiers: Record<DrinksEmissiveTierId, THREE.MeshStandardMaterial[]> = {
    tier1: [],
    tier2: [],
    tier3: [],
    ambient: [],
    statue: [],
    glass: [],
    lamp: [],
    lightbox: [],
    spill: [],
    tile: [],
    heroHead: [],
    heroBackboard: [],
    heroRing: [],
  }
  for (const [mat, tier] of tierOf) emissiveTiers[tier].push(mat)

  // 夜间门头字面 / 背板漫反射压暗（红底沉为酒红；白字由 emissiveMap 纯白强自发光托起）
  const albedoTints: Array<{ mat: THREE.MeshStandardMaterial; day: THREE.Color; night: THREE.Color }> = [
    fasciaSignMat,
    fasciaBackMat,
  ].map(mat => ({ mat, day: mat.color.clone(), night: mat.color.clone().multiplyScalar(FASCIA_NIGHT_ALBEDO) }))

  const setNight = (night: number) => {
    const n = THREE.MathUtils.clamp(Number.isFinite(night) ? night : 0, 0, 1)
    currentNight = n
    for (const [mat, tier] of tierOf) {
      const t = DRINKS_EMISSIVE_TIERS[tier]
      mat.emissiveIntensity = t.day + (t.night - t.day) * n
    }
    for (const t of albedoTints) t.mat.color.copy(t.day).lerp(t.night, n)
  }
  setNight(0)

  return {
    skin,
    brand,
    swatches,
    paletteTextures: palette,
    solidMat,
    statueMat,
    floorMat,
    glassMat,
    curtainGlassMat: glassMat,
    doorGlassMat: glassMat,
    fasciaSignMat,
    exteriorSignAtlasMat: fasciaSignMat,
    fasciaBackMat,
    menuScreenMat,
    decalMat,
    warmGlowMat,
    ceilingLampMat,
    posterMat,
    kickSpillMat,
    graniteMat,
    tileMat,
    heroHeadMat,
    heroBackboardMat,
    heroRingMat,
    atlases: { fascia: fasciaAtlas, menu: menuAtlas, decal: decalAtlas, poster: posterAtlas },
    emissiveTiers,
    uv: drinksPaletteUv,
    setNight,
    getNight: () => currentNight,
    dispose() {
      for (const m of materials) m.dispose()
      for (const t of textures) t.dispose()
      materials.length = 0
      textures.length = 0
    },
  }
}
