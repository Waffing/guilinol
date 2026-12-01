/** 牌面全部用画布现画（万筒条字 / 字牌 / 扑克），3D 牌桌和手牌共用，不加载任何图片。 */
import type {CardGameId} from './save-block'
import type {CardView} from './types'

const SERIF = '"Noto Serif SC", "Songti SC", "STSong", "SimSun", serif'
const INK = {red: '#b3261e', black: '#1f2328', jade: '#1c7a4f', blue: '#1f4f94', gold: '#9c6b18'} as const
const NUMS = '一二三四五六七八九'
/** 每种牌的画布尺寸；3D 尺寸按同样比例。 */
export const FACE_SIZE: Record<CardGameId, [number, number]> = {mahjong: [120, 162], zipai: [84, 216], doudizhu: [128, 180]}

type Ctx = CanvasRenderingContext2D

function text(g: Ctx, s: string, x: number, y: number, size: number, color: string, weight = 700): void {
  g.fillStyle = color
  g.font = `${weight} ${size}px ${SERIF}`
  g.textAlign = 'center'
  g.textBaseline = 'middle'
  g.fillText(s, x, y)
}

function ring(g: Ctx, x: number, y: number, r: number, color: string): void {
  const disc = (rr: number, c: string): void => { g.fillStyle = c; g.beginPath(); g.arc(x, y, rr, 0, Math.PI * 2); g.fill() }
  disc(r, color)
  disc(r * .74, '#fdf9ec')
  disc(r * .56, color)
  g.strokeStyle = '#fdf9ec'
  g.lineWidth = r * .12
  for (let i = 0; i < 4; i++) {
    const a = i * Math.PI / 4
    g.beginPath()
    g.moveTo(x - Math.cos(a) * r * .5, y - Math.sin(a) * r * .5)
    g.lineTo(x + Math.cos(a) * r * .5, y + Math.sin(a) * r * .5)
    g.stroke()
  }
  disc(r * .2, '#fdf9ec')
}

function stick(g: Ctx, x: number, y: number, w: number, h: number, color: string): void {
  g.fillStyle = color
  g.beginPath(); g.roundRect(x - w / 2, y - h / 2, w, h, w / 2); g.fill()
  g.fillStyle = '#fdf9ec'
  g.fillRect(x - w * .09, y - h * .4, w * .18, h * .3)
  g.fillRect(x - w * .09, y + h * .1, w * .18, h * .3)
  g.fillStyle = color
  g.beginPath(); g.ellipse(x, y, w * .72, h * .08, 0, 0, Math.PI * 2); g.fill()
}

const DOTS: Record<number, [number, number, 'b' | 'r' | 'g'][]> = {
  1: [[.5, .5, 'r']],
  2: [[.5, .27, 'g'], [.5, .73, 'b']],
  3: [[.26, .2, 'b'], [.5, .5, 'r'], [.74, .8, 'g']],
  4: [[.3, .27, 'b'], [.7, .27, 'g'], [.3, .73, 'g'], [.7, .73, 'b']],
  5: [[.27, .23, 'b'], [.73, .23, 'g'], [.5, .5, 'r'], [.27, .77, 'g'], [.73, .77, 'b']],
  6: [[.3, .2, 'g'], [.7, .2, 'g'], [.3, .53, 'r'], [.7, .53, 'r'], [.3, .81, 'r'], [.7, .81, 'r']],
  7: [[.22, .13, 'g'], [.5, .22, 'g'], [.78, .31, 'g'], [.3, .58, 'r'], [.7, .58, 'r'], [.3, .83, 'r'], [.7, .83, 'r']],
  8: [.14, .38, .62, .86].flatMap(y => [[.3, y, 'b'], [.7, y, 'b']] as [number, number, 'b'][]),
  9: ([[.18, 'b'], [.5, 'r'], [.82, 'g']] as [number, 'b' | 'r' | 'g'][]).flatMap(([y, c]) => [.2, .5, .8].map(x => [x, y, c] as [number, number, 'b' | 'r' | 'g'])),
}
const STICKS: Record<number, [number, number, 'r' | 'g' | 'b'][]> = {
  2: [[.5, .27, 'g'], [.5, .73, 'b']],
  3: [[.5, .27, 'g'], [.3, .73, 'b'], [.7, .73, 'b']],
  4: [[.3, .27, 'g'], [.7, .27, 'b'], [.3, .73, 'b'], [.7, .73, 'g']],
  5: [[.22, .27, 'g'], [.78, .27, 'b'], [.5, .5, 'r'], [.22, .73, 'b'], [.78, .73, 'g']],
  6: [.22, .5, .78].flatMap(x => [[x, .27, 'g'], [x, .73, 'b']] as [number, number, 'g' | 'b'][]),
  7: [[.5, .18, 'r'], ...[.5, .82].flatMap(y => [.22, .5, .78].map(x => [x, y, 'g'] as [number, number, 'g']))],
  8: [.27, .73].flatMap((y, k) => [.16, .39, .61, .84].map(x => [x, y, k ? 'b' : 'g'] as [number, number, 'g' | 'b'])),
  9: [.2, .5, .8].flatMap((y, k) => [.22, .5, .78].map(x => [x, y, (['g', 'r', 'b'] as const)[k]] as [number, number, 'g' | 'r' | 'b'])),
}
const TONE = {b: INK.blue, r: INK.red, g: INK.jade}

function mahjong(g: Ctx, c: CardView, w: number, h: number): void {
  if (c.suit === 'm') {
    text(g, NUMS[c.rank - 1], w / 2, h * .3, 62, INK.black, 900)
    text(g, '萬', w / 2, h * .71, 60, INK.red, 900)
  } else if (c.suit === 'p') {
    const r = [0, 46, 30, 22, 24, 22, 19, 16, 16, 18][c.rank]
    for (const [x, y, tone] of DOTS[c.rank]) ring(g, x * w, h * (.06 + y * .88), r, TONE[tone])
  } else if (c.suit === 's') {
    if (c.rank === 1) {
      // 一条画一根带叶的竹子。
      stick(g, w / 2, h * .52, 26, h * .72, INK.jade)
      g.fillStyle = INK.red
      for (const side of [-1, 1]) {
        g.beginPath(); g.ellipse(w / 2 + side * 27, h * .3, 22, 8, side * -.6, 0, Math.PI * 2); g.fill()
      }
    } else {
      const tall = c.rank === 7 || c.rank === 9 ? .25 : .38
      const thin = c.rank === 8 ? 14 : 17
      for (const [x, y, tone] of STICKS[c.rank]) stick(g, x * w, h * (.04 + y * .92), thin, h * tall, TONE[tone])
    }
  } else if (c.label === '白') {
    g.strokeStyle = INK.blue
    g.lineWidth = 7
    g.strokeRect(w * .2, h * .16, w * .6, h * .68)
    g.lineWidth = 2.5
    g.strokeRect(w * .29, h * .23, w * .42, h * .54)
  } else {
    text(g, c.label === '发' ? '發' : c.label, w / 2, h * .52, 88, c.color === 'black' ? INK.blue : INK[c.color], 900)
  }
}

function zipai(g: Ctx, c: CardView, w: number, h: number): void {
  const color = c.color === 'red' ? INK.red : INK.black
  g.strokeStyle = color
  g.lineWidth = 2
  g.strokeRect(6, 6, w - 12, h - 12)
  const big = c.suit === 'b'
  const size = big ? 54 : 60
  text(g, c.label, w / 2, h * .27, size, color, 900)
  g.save()
  g.translate(w / 2, h * .73)
  g.rotate(Math.PI)
  text(g, c.label, 0, 0, size, color, 900)
  g.restore()
  g.fillStyle = color
  for (const dx of [-14, 0, 14]) { g.beginPath(); g.arc(w / 2 + dx, h / 2, big ? 4 : 2.5, 0, Math.PI * 2); g.fill() }
}

function poker(g: Ctx, c: CardView, w: number, h: number): void {
  const color = INK[c.color]
  if (c.rank >= 16) {
    // 王：竖排两字加一座小山，不用任何现成图案。
    ;['王', c.rank === 17 ? '大' : '小'].reverse().forEach((ch, i) => text(g, ch, 24, 28 + i * 30, 27, color, 900))
    g.fillStyle = color
    g.beginPath()
    g.moveTo(w * .34, h * .82); g.quadraticCurveTo(w * .46, h * .3, w * .58, h * .52)
    g.quadraticCurveTo(w * .7, h * .22, w * .9, h * .82); g.closePath(); g.fill()
    g.beginPath(); g.arc(w * .78, h * .2, 11, 0, Math.PI * 2); g.fill()
    return
  }
  const pip = c.sub ?? ''
  const corner = (): void => {
    text(g, c.label, 24, 28, c.label.length > 1 ? 32 : 38, color, 900)
    text(g, pip, 24, 62, 30, color, 400)
  }
  corner()
  g.save(); g.translate(w, h); g.rotate(Math.PI); corner(); g.restore()
  text(g, pip, w / 2, h / 2, 74, color, 400)
}

const cache = new Map<string, HTMLCanvasElement>()
const urls = new Map<string, string>()
const faceKey = (game: CardGameId, c: CardView): string => `${game}:${c.suit ?? ''}:${c.rank}:${c.label}`

/** scale>1 画高清版（3D 牌桌用），绘制坐标不变。 */
export function faceCanvas(game: CardGameId, c: CardView, scale = 1): HTMLCanvasElement {
  const key = `${faceKey(game, c)}@${scale}`
  let canvas = cache.get(key)
  if (canvas) return canvas
  const [w, h] = FACE_SIZE[game]
  canvas = document.createElement('canvas')
  canvas.width = w * scale; canvas.height = h * scale
  const g = canvas.getContext('2d')
  // 手机画布内存吃紧时拿不到 2D 上下文：给张空白牌、不进缓存，下次再试。
  if (!g) return canvas
  g.scale(scale, scale)
  g.fillStyle = '#fdf9ec'
  g.fillRect(0, 0, w, h)
  if (c.label) (game === 'mahjong' ? mahjong : game === 'zipai' ? zipai : poker)(g, c, w, h)
  cache.set(key, canvas)
  return canvas
}

export function backCanvas(game: CardGameId, scale = 1): HTMLCanvasElement {
  const key = `${game}:back@${scale}`
  let canvas = cache.get(key)
  if (canvas) return canvas
  const [w, h] = FACE_SIZE[game]
  canvas = document.createElement('canvas')
  canvas.width = w * scale; canvas.height = h * scale
  const g = canvas.getContext('2d')
  // 手机画布内存吃紧时拿不到 2D 上下文：给张空白牌、不进缓存，下次再试。
  if (!g) return canvas
  g.scale(scale, scale)
  g.fillStyle = game === 'doudizhu' ? '#24508a' : game === 'zipai' ? '#9c2f27' : '#1f7a5c'
  g.fillRect(0, 0, w, h)
  if (game !== 'mahjong') {
    g.strokeStyle = 'rgba(255, 246, 228, .55)'
    g.lineWidth = 3
    g.strokeRect(9, 9, w - 18, h - 18)
    // 山形水纹
    g.lineWidth = 2
    for (let y = 26; y < h - 12; y += 16) {
      g.beginPath()
      for (let x = 14; x <= w - 14; x += 2) g.lineTo(x, y + Math.sin(x / 7 + y) * 4)
      g.stroke()
    }
  }
  cache.set(key, canvas)
  return canvas
}

/** 手牌用的图片地址。 */
export function faceUrl(game: CardGameId, c: CardView): string {
  const key = faceKey(game, c)
  let url = urls.get(key)
  if (!url) { url = faceCanvas(game, c).toDataURL(); urls.set(key, url) }
  return url
}

const escape = (s: string): string => s.replace(/[&<>"]/g, ch => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;'}[ch] ?? ch))

/** 一张立体牌；默认带 attrs 时是可点的按钮，传 clickable=false 可保持展示标签并保留 data-* 属性。 */
export function faceHtml(game: CardGameId, c: CardView, extra = '', attrs = '', clickable = !!attrs): string {
  const tag = clickable ? 'button' : 'span'
  const role = clickable
    ? `type="button" aria-pressed="${extra.split(/\s+/).includes('on') ? 'true' : 'false'}"`
    : 'role="img"'
  const extraAttrs = attrs ? ` ${attrs}` : ''
  return `<${tag} ${role} class="cd-card cd-face cd-k-${game}${extra}"${extraAttrs} aria-label="${escape(c.label + (c.sub ?? ''))}" style="--face:url(${faceUrl(game, c)})"></${tag}>`
}

/** 面板打开时等字体就绪，避免先画成默认字体。 */
export async function fontsReady(): Promise<boolean> {
  const before = document.fonts.check(`900 60px "Noto Serif SC"`, '萬')
  await document.fonts.load(`900 60px "Noto Serif SC"`, '一二三四五六七八九十萬東南西北中發白壹贰叁肆伍陆柒捌玖拾').catch(() => [])
  if (before) return false
  cache.clear(); urls.clear()
  return true
}
