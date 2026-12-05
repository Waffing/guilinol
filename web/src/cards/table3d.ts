/**
 * 3D 牌桌「漓江夜茶馆」：桂林夜里茶馆的一角。纸灯笼照着红木大漆牌桌，月洞窗外是月下峰林和漓江。
 * 只管摆牌、光影、粒子和镜头，不碰规则；建不起 WebGL 时返回 null，界面退回平面牌桌。
 * 画质 5 档：?cardgfx=0..4 锁档；否则跟主场景画质（?gfx / 设置里的 low·mid·high）或按设备起档，掉帧自动降档。
 * 减少动态效果、自动化测试没锁档时，只在有东西动时渲染。
 * 鼠标：拖拽转视角，滚轮或双指缩放，双击复位，悬停的牌会浮起；座位在屏幕上的位置写进 .cd-felt 的 --at-* 变量。
 */
import * as THREE from 'three'
import {RoundedBoxGeometry} from 'three/examples/jsm/geometries/RoundedBoxGeometry.js'
import {EffectComposer} from 'three/examples/jsm/postprocessing/EffectComposer.js'
import {OutputPass} from 'three/examples/jsm/postprocessing/OutputPass.js'
import {RenderPass} from 'three/examples/jsm/postprocessing/RenderPass.js'
import {UnrealBloomPass} from 'three/examples/jsm/postprocessing/UnrealBloomPass.js'
import {backCanvas, faceCanvas} from './faces'
import {createComic, type Pow} from './comic'
import {FLOOR_Y, HEAD_TOP_M, PER_M, SEAT_R, createPeople} from './people'
import type {CardGameId} from './save-block'
import type {CardView, GameState} from './types'
import {playModules, type PlayModule} from '../play-module'

type Pose = {pos: THREE.Vector3; quat: THREE.Quaternion; scale: number}
/** 落桌特效：牌河/出牌扬尘，吃碰杠闪金。 */
/** 落桌特效：别人出牌 land、自己出牌 slam（拖尾、冲击、轻震）、吃碰杠 meld、胡牌摊牌 win。 */
type Fx = 'land' | 'slam' | 'meld' | 'win'
interface Piece {mesh: THREE.Group; face: string; up: boolean; from: Pose; to: Pose; start: number; ms: number; lift: number; fx?: Fx; landed: boolean; hover: number; punch: number}
/** by：谁打出的这张（牌河、字牌、斗地主出牌），人物据此做出牌动作、喊牌。 */
interface Want {id: string; card: CardView | null; pose: Pose; birth?: Pose; delay?: number; fx?: Fx; by?: number}
interface Tier {ratio: number; bloom: boolean; shadow: number; fx: boolean; fps: number}
interface Emit {at: THREE.Vector3; n: number; speed: [number, number]; el: [number, number]; color: [number, number, number]; life: [number, number]; size: [number, number]; gravity?: number; drag?: number; jitter?: number}

/** 宽 × 高 × 厚 */
const DIM: Record<CardGameId, [number, number, number]> = {mahjong: [1, 1.35, .72], zipai: [.9, 2.3, .06], doudizhu: [1.5, 2.1, .05]}
/** 呢毡底色与自发光：灯笼是暖光，偏冷的底色要靠一点自发光才不发黑。 */
const FELT: Record<CardGameId, [string, number]> = {mahjong: ['#17644b', .05], zipai: ['#5e2620', .04], doudizhu: ['#2a4f8c', .26]}
const HALF = 11.2
const RIM = 1.5
const RIM_TOP = .36
const CORNER = HALF + RIM / 2
/** 地面按真人比例：桌高 0.75 米，1 米 = PER_M 个单位。 */
const FLOOR = FLOOR_Y
const WALL_Z = -30
const GATE_Y = 6.4
const GATE_R = 10
/** 侧墙：离中线的距离、墙中线 z、墙长；方窗中心 z 和半边长；小灯笼 z。 */
const SIDE_X = 46
const SIDE_ZC = 10
const SIDE_LEN = 80
const SIDE_WIN_Z = -10
const SIDE_WIN = 4.4
const SIDE_LAMP_Z = 6
const LANTERN = new THREE.Vector3(0, 18, -1.2)
const SPOT = 1100
const Y = new THREE.Vector3(0, 1, 0)
const TAU = Math.PI * 2
const SEATS: Record<number, {angles: number[]; places: string[]}> = {
  3: {angles: [0, Math.PI / 2, -Math.PI / 2], places: ['bottom', 'right', 'left']},
  4: {angles: [0, Math.PI / 2, Math.PI, -Math.PI / 2], places: ['bottom', 'right', 'top', 'left']},
}
/**
 * 画质档只砍特效（辉光、阴影、粒子、帧率），不砍分辨率：牌面字和桌面纹理糊了比少一圈光晕难受得多。
 * 主场景加载时常因掉帧把画质存成 low，牌桌跟着落到第 3 档——以前那一档像素比只有 1，Retina 上整桌半分辨率。
 * 只有最后一档、实在带不动时才把像素比让到 1.5。
 */
const TIERS: Tier[] = [
  {ratio: 2, bloom: true, shadow: 2048, fx: true, fps: 60},
  {ratio: 2, bloom: true, shadow: 1024, fx: true, fps: 60},
  {ratio: 2, bloom: false, shadow: 1024, fx: true, fps: 60},
  {ratio: 2, bloom: false, shadow: 1024, fx: false, fps: 30},
  {ratio: 1.5, bloom: false, shadow: 0, fx: false, fps: 24},
]
const SERIF = '"Noto Serif SC", "Songti SC", "STSong", "SimSun", serif'
const SPARKS = 720
/** 第一次打开牌局放完整开场运镜，之后只轻轻落位。 */
let introShown = false
/** 两个机位：seat 坐在自己位子上的第一视角，top 俯身拉近看牌河。选择记在本机。 */
export type ViewMode = 'seat' | 'top'
const VIEW_KEY = 'glol.cards.view'
export function readView(): ViewMode {
  try { return localStorage.getItem(VIEW_KEY) === 'top' ? 'top' : 'seat' } catch { return 'seat' }
}

export interface Table3D {
  canvas: HTMLCanvasElement
  update(s: GameState, me: number, hideBottom: boolean): void
  resize(w: number, h: number): void
  redrawFaces(): void
  /** 切机位：第一视角 / 俯视 */
  setView(mode: ViewMode): void
  view(): ViewMode
  /** 还在动的牌数，测试用 */
  busy(): number
  finish(): void
  dispose(): void
}

// ───────────── 程序化贴图 ─────────────

function rng(seed: number): () => number {
  return () => {
    seed = seed + 0x6D2B79F5 | 0
    let t = Math.imul(seed ^ seed >>> 15, 1 | seed)
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t
    return ((t ^ t >>> 14) >>> 0) / 4294967296
  }
}

function paper(w: number, h: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const canvas = document.createElement('canvas')
  canvas.width = w; canvas.height = h
  return [canvas, canvas.getContext('2d')!]
}

/** 圆顶陡壁的喀斯特峰剪影。 */
function ridge(g: CanvasRenderingContext2D, x0: number, x1: number, base: number, amp: number, seed: number, step: number, fill: string): void {
  const r = rng(seed)
  g.fillStyle = fill
  g.beginPath()
  g.moveTo(x0, base)
  let x = x0
  while (x < x1) {
    const w = step * (.7 + r() * .9), h = amp * (.4 + r() * .6)
    g.bezierCurveTo(x + w * .08, base - h * .95, x + w * .22, base - h, x + w * .5, base - h)
    g.bezierCurveTo(x + w * .78, base - h, x + w * .92, base - h * .95, x + w, base - h * .1)
    x += w
  }
  g.lineTo(x, base + amp * 3)
  g.lineTo(x0, base + amp * 3)
  g.closePath()
  g.fill()
}

/** 回纹角花。 */
function meander(g: CanvasRenderingContext2D, x: number, y: number, sx: number, sy: number, u: number, color: string): void {
  g.save()
  g.translate(x, y)
  g.scale(sx, sy)
  g.strokeStyle = color
  g.lineWidth = u * .28
  g.lineJoin = 'miter'
  g.beginPath()
  g.moveTo(0, 5 * u); g.lineTo(0, 0); g.lineTo(5 * u, 0); g.lineTo(5 * u, 4 * u); g.lineTo(u, 4 * u)
  g.lineTo(u, u); g.lineTo(4 * u, u); g.lineTo(4 * u, 3 * u); g.lineTo(2 * u, 3 * u); g.lineTo(2 * u, 2 * u)
  g.stroke()
  g.restore()
}

function paintFelt(g: CanvasRenderingContext2D, S: number, color: string): void {
  const r = rng(11)
  g.globalAlpha = 1
  g.fillStyle = color
  g.fillRect(0, 0, S, S)
  for (let i = 0; i < 26; i++) {
    const x = r() * S, y = r() * S, rad = 60 + r() * 220
    const cloud = g.createRadialGradient(x, y, 0, x, y, rad)
    cloud.addColorStop(0, r() < .5 ? 'rgba(0,0,0,.07)' : 'rgba(255,255,255,.035)')
    cloud.addColorStop(1, 'rgba(0,0,0,0)')
    g.fillStyle = cloud
    g.fillRect(x - rad, y - rad, rad * 2, rad * 2)
  }
  // 绒面纤维
  g.lineWidth = 1
  for (let i = 0; i < 16000; i++) {
    const x = r() * S, y = r() * S, a = r() * Math.PI, l = 1.5 + r() * 4
    g.strokeStyle = r() < .5 ? `rgba(255,255,255,${.015 + r() * .03})` : `rgba(0,0,0,${.02 + r() * .05})`
    g.beginPath(); g.moveTo(x, y); g.lineTo(x + Math.cos(a) * l, y + Math.sin(a) * l); g.stroke()
  }
  // 桌心同色山水章：月、峰、水纹
  const c = S / 2
  g.save()
  g.beginPath(); g.arc(c, c, S * .17, 0, TAU); g.clip()
  g.fillStyle = 'rgba(0,0,0,.13)'
  g.fillRect(0, 0, S, S)
  g.fillStyle = 'rgba(255,236,190,.17)'
  g.beginPath(); g.arc(c + S * .065, c - S * .075, S * .028, 0, TAU); g.fill()
  ridge(g, c - S * .2, c + S * .2, c + S * .06, S * .11, 5, S * .045, 'rgba(0,0,0,.16)')
  ridge(g, c - S * .2, c + S * .2, c + S * .1, S * .08, 9, S * .035, 'rgba(0,0,0,.22)')
  g.strokeStyle = 'rgba(255,236,190,.13)'
  g.lineWidth = 2
  for (let k = 0; k < 4; k++) {
    g.beginPath()
    for (let x = c - S * .2; x < c + S * .2; x += 4) g.lineTo(x, c + S * .125 + k * S * .014 + Math.sin(x * .05 + k) * 2)
    g.stroke()
  }
  g.restore()
  g.strokeStyle = 'rgba(232,190,110,.34)'
  g.lineWidth = 3; g.beginPath(); g.arc(c, c, S * .172, 0, TAU); g.stroke()
  g.lineWidth = 1.2; g.beginPath(); g.arc(c, c, S * .184, 0, TAU); g.stroke()
  // 双线金边 + 四角回纹
  const m = S * .035
  g.strokeStyle = 'rgba(232,190,110,.72)'
  g.lineWidth = 3; g.strokeRect(m, m, S - m * 2, S - m * 2)
  g.lineWidth = 1.4; g.strokeRect(m + 12, m + 12, S - m * 2 - 24, S - m * 2 - 24)
  for (const [sx, sy] of [[1, 1], [-1, 1], [1, -1], [-1, -1]]) meander(g, sx > 0 ? m + 24 : S - m - 24, sy > 0 ? m + 24 : S - m - 24, sx, sy, 9, 'rgba(232,190,110,.6)')
  const v = g.createRadialGradient(c, c, S * .32, c, c, S * .74)
  v.addColorStop(0, 'rgba(0,0,0,0)')
  v.addColorStop(1, 'rgba(0,0,0,.34)')
  g.fillStyle = v
  g.fillRect(0, 0, S, S)
}

function paintWood(g: CanvasRenderingContext2D, W: number, H: number, base: string, seed: number): void {
  const r = rng(seed)
  g.fillStyle = base
  g.fillRect(0, 0, W, H)
  for (let i = 0; i < 160; i++) {
    const y0 = r() * H, amp = 4 + r() * 16, f = .004 + r() * .01, ph = r() * 6
    g.strokeStyle = r() < .7 ? '#0d0201' : '#7a3a22'
    g.globalAlpha = .06 + r() * .16
    g.lineWidth = .6 + r() * 2.4
    g.beginPath()
    for (let x = 0; x <= W; x += 8) g.lineTo(x, y0 + Math.sin(x * f + ph) * amp + Math.sin(x * f * 3.1 + ph * 2) * amp * .3)
    g.stroke()
  }
  g.globalAlpha = 1
}

function paintFloor(g: CanvasRenderingContext2D, S: number): void {
  const r = rng(21)
  const rows = 8, pw = S / rows
  for (let i = 0; i < rows; i++) {
    let y = -r() * S * .5
    while (y < S) {
      const len = S * (.35 + r() * .5)
      g.fillStyle = `hsl(${20 + r() * 8}, ${34 + r() * 10}%, ${11 + r() * 6}%)`
      g.fillRect(i * pw, y, pw, len)
      for (let k = 0; k < 10; k++) {
        g.strokeStyle = `rgba(8,3,0,${.1 + r() * .16})`
        g.lineWidth = .6 + r() * 1.8
        const x0 = i * pw + 4 + r() * (pw - 8)
        g.beginPath()
        for (let t = 0; t <= len; t += 10) g.lineTo(x0 + Math.sin(t * .02 + k) * 3, y + t)
        g.stroke()
      }
      g.fillStyle = 'rgba(0,0,0,.6)'
      g.fillRect(i * pw, y, pw, 2)
      y += len
    }
    g.fillStyle = 'rgba(0,0,0,.65)'
    g.fillRect(i * pw, 0, 2, S)
  }
}

function paintRug(g: CanvasRenderingContext2D, S: number): void {
  const r = rng(31)
  g.fillStyle = '#3c1511'
  g.fillRect(0, 0, S, S)
  g.strokeStyle = 'rgba(0,0,0,.28)'
  g.lineWidth = 3
  for (let k = -S; k < S * 2; k += 56) {
    g.beginPath(); g.moveTo(k, 0); g.lineTo(k + S, S); g.stroke()
    g.beginPath(); g.moveTo(k, S); g.lineTo(k + S, 0); g.stroke()
  }
  const band = (inset: number, w: number, color: string): void => {
    g.strokeStyle = color
    g.lineWidth = w
    g.strokeRect(inset + w / 2, inset + w / 2, S - inset * 2 - w, S - inset * 2 - w)
  }
  band(0, 76, '#14243a')
  band(10, 3, 'rgba(214,170,90,.75)')
  band(63, 3, 'rgba(214,170,90,.75)')
  band(92, 12, '#5c1e16')
  for (let t = 96; t < S - 96; t += 58) {
    for (const [x, y, sx, sy] of [[t, 22, 1, 1], [S - 22, t, -1, 1], [S - t, S - 22, -1, -1], [22, S - t, 1, -1]]) meander(g, x, y, sx, sy, 6.4, 'rgba(214,170,90,.5)')
  }
  for (let i = 0; i < 26000; i++) {
    g.fillStyle = r() < .5 ? `rgba(255,220,180,${r() * .06})` : `rgba(0,0,0,${r() * .1})`
    g.fillRect(r() * S, r() * S, 1.5, 1.5)
  }
}

/** 月洞窗棂：只在外圈一圈花格，中间敞开看月亮。白=实木。 */
function paintLattice(g: CanvasRenderingContext2D, S: number): void {
  const c = S / 2, R = S / 2, r0 = R * .74, mid = (R + r0) / 2
  g.fillStyle = '#000'
  g.fillRect(0, 0, S, S)
  g.strokeStyle = '#fff'
  g.lineCap = 'round'
  const circle = (rad: number, w: number): void => { g.lineWidth = w; g.beginPath(); g.arc(c, c, rad, 0, TAU); g.stroke() }
  circle(R - 10, 18)
  circle(r0 + 7, 13)
  circle(mid, 7)
  const at = (rad: number, a: number): [number, number] => [c + Math.cos(a) * rad, c + Math.sin(a) * rad]
  g.lineWidth = 6
  for (let i = 0; i < 40; i++) {
    const a = i / 40 * TAU, b = (i + .5) / 40 * TAU
    g.beginPath(); g.moveTo(...at(mid, a)); g.lineTo(...at(R - 10, a)); g.stroke()
    // 内圈冰裂折线
    g.beginPath(); g.moveTo(...at(r0 + 7, a)); g.lineTo(...at((r0 + mid) / 2 + 6, b)); g.lineTo(...at(mid, a + TAU / 40)); g.stroke()
    g.beginPath(); g.moveTo(...at((r0 + mid) / 2 + 6, b)); g.lineTo(...at(mid, a)); g.stroke()
  }
}

/** 灯笼纱面：绕一圈是 u，从下到上是 v；同一张图当发光贴图。 */
function paintLantern(g: CanvasRenderingContext2D, W: number, H: number): void {
  const grad = g.createLinearGradient(0, H, 0, 0)
  grad.addColorStop(0, '#4a0b05')
  grad.addColorStop(.16, '#c8461a')
  grad.addColorStop(.5, '#ffc477')
  grad.addColorStop(.84, '#c8461a')
  grad.addColorStop(1, '#4a0b05')
  g.fillStyle = grad
  g.fillRect(0, 0, W, H)
  g.strokeStyle = 'rgba(70,12,2,.5)'
  g.lineWidth = 3
  for (let i = 0; i < 22; i++) { g.beginPath(); g.moveTo(i / 22 * W, 0); g.lineTo(i / 22 * W, H); g.stroke() }
  g.fillStyle = 'rgba(255,214,120,.85)'
  g.fillRect(0, H * .09, W, H * .03)
  g.fillRect(0, H * .88, W, H * .03)
  g.fillStyle = 'rgba(60,6,0,.82)'
  g.font = `900 ${H * .4}px ${SERIF}`
  g.textAlign = 'center'
  g.textBaseline = 'middle'
  g.fillText('茶', W * .25, H * .5)
  g.fillText('茶', W * .75, H * .5)
}

function paintCouplet(g: CanvasRenderingContext2D, W: number, H: number, text: string): void {
  const grad = g.createLinearGradient(0, 0, W, 0)
  grad.addColorStop(0, '#6e110d')
  grad.addColorStop(.5, '#9e1f18')
  grad.addColorStop(1, '#6e110d')
  g.fillStyle = grad
  g.fillRect(0, 0, W, H)
  g.strokeStyle = 'rgba(240,196,110,.7)'
  g.lineWidth = 4
  g.strokeRect(8, 8, W - 16, H - 16)
  g.fillStyle = '#f2c66e'
  g.font = `900 ${W * .6}px ${SERIF}`
  g.textAlign = 'center'
  g.textBaseline = 'middle'
  const chars = [...text], step = (H - 60) / chars.length
  chars.forEach((ch, i) => g.fillText(ch, W / 2, 30 + step * (i + .5)))
}

function paintPlaque(g: CanvasRenderingContext2D, W: number, H: number, text: string): void {
  g.fillStyle = '#140705'
  g.fillRect(0, 0, W, H)
  g.strokeStyle = '#c99a4c'
  g.lineWidth = 6
  g.strokeRect(10, 10, W - 20, H - 20)
  g.fillStyle = '#e8bd68'
  g.font = `900 ${H * .52}px ${SERIF}`
  g.textAlign = 'center'
  g.textBaseline = 'middle'
  g.fillText(text, W / 2, H * .53)
}

/** 窗外月光投在地上的光斑：月洞的形状，带窗棂的影子。 */
function paintMoonPatch(g: CanvasRenderingContext2D, S: number): void {
  const c = S / 2
  const disc = g.createRadialGradient(c, c, S * .3, c, c, S * .5)
  disc.addColorStop(0, 'rgba(255,255,255,1)')
  disc.addColorStop(1, 'rgba(255,255,255,0)')
  g.fillStyle = disc
  g.fillRect(0, 0, S, S)
  g.globalCompositeOperation = 'destination-out'
  g.strokeStyle = 'rgba(0,0,0,.45)'
  g.lineWidth = S * .018
  for (let i = 0; i < 20; i++) {
    const a = i / 20 * TAU
    g.beginPath(); g.moveTo(c + Math.cos(a) * S * .38, c + Math.sin(a) * S * .38); g.lineTo(c + Math.cos(a) * S * .5, c + Math.sin(a) * S * .5); g.stroke()
  }
  g.lineWidth = S * .03
  g.beginPath(); g.arc(c, c, S * .37, 0, TAU); g.stroke()
  g.globalCompositeOperation = 'source-over'
}

function paintGlow(g: CanvasRenderingContext2D, S: number): void {
  const c = S / 2
  const grad = g.createRadialGradient(c, c, 0, c, c, c)
  grad.addColorStop(0, 'rgba(255,255,255,1)')
  grad.addColorStop(.25, 'rgba(255,255,255,.55)')
  grad.addColorStop(.6, 'rgba(255,255,255,.12)')
  grad.addColorStop(1, 'rgba(255,255,255,0)')
  g.fillStyle = grad
  g.fillRect(0, 0, S, S)
}

/** 后墙世界坐标：x -95…95，y FLOOR…FLOOR+WALL_H。墙贴图按这个范围铺。 */
const WALL_W = 190
const WALL_H = 64

/** 后墙底色：旧灰泥、水渍、下部木护墙板和腰线。 */
function paintWall(g: CanvasRenderingContext2D, W: number, H: number): void {
  const r = rng(23)
  const px = (x: number): number => (x / WALL_W + .5) * W
  const py = (y: number): number => (1 - (y - FLOOR) / WALL_H) * H
  g.fillStyle = '#6e5440'
  g.fillRect(0, 0, W, H)
  for (let i = 0; i < 160; i++) {
    const x = r() * W, y = r() * H, rad = 20 + r() * 120
    const cloud = g.createRadialGradient(x, y, 0, x, y, rad)
    cloud.addColorStop(0, r() < .55 ? 'rgba(40,24,14,.16)' : 'rgba(255,236,210,.07)')
    cloud.addColorStop(1, 'rgba(0,0,0,0)')
    g.fillStyle = cloud
    g.fillRect(x - rad, y - rad, rad * 2, rad * 2)
  }
  // 雨渍从梁下往下淌。
  for (let i = 0; i < 70; i++) {
    const x = r() * W, y0 = py(19 + r() * 20), len = 30 + r() * 160
    const streak = g.createLinearGradient(0, y0, 0, y0 + len)
    streak.addColorStop(0, 'rgba(36,22,12,.18)')
    streak.addColorStop(1, 'rgba(36,22,12,0)')
    g.fillStyle = streak
    g.fillRect(x, y0, 1 + r() * 3, len)
  }
  const grain = g.getImageData(0, 0, W, H)
  for (let i = 0; i < grain.data.length; i += 4) {
    const n = (r() - .5) * 14
    grain.data[i] += n; grain.data[i + 1] += n; grain.data[i + 2] += n
  }
  g.putImageData(grain, 0, 0)
  // 护墙板：深漆木，分格，带上下线脚。
  const top = py(FLOOR + 6.4)
  const wood = g.createLinearGradient(0, top, 0, H)
  wood.addColorStop(0, '#3b1a0f'); wood.addColorStop(1, '#22100a')
  g.fillStyle = wood
  g.fillRect(0, top, W, H - top)
  for (let x = -95; x < 95; x += 5.2) {
    const x0 = px(x + .35), x1 = px(x + 4.85)
    g.fillStyle = 'rgba(0,0,0,.28)'
    g.fillRect(x0, top + 10, x1 - x0, H - top - 22)
    g.fillStyle = 'rgba(255,190,130,.06)'
    g.fillRect(x0, top + 10, x1 - x0, 2)
  }
  g.fillStyle = '#4a2414'
  g.fillRect(0, top - 6, W, 8)
  g.fillStyle = 'rgba(255,200,140,.18)'
  g.fillRect(0, top - 6, W, 1.5)
  g.fillStyle = 'rgba(0,0,0,.45)'
  g.fillRect(0, top + 2, W, 3)
}

/** 墙上一块光：中心、内外半径、颜色、强度。内半径为 0 是光池，大于 0 是从窗口往外透的一圈。 */
type Glow = [x: number, y: number, r0: number, r1: number, rgb: string, k: number]

/** 墙面受光：把光池画在黑底上，再乘墙面底色，烘进自发光。坐标同 paintWall。 */
function paintWallLight(g: CanvasRenderingContext2D, W: number, H: number, base: HTMLCanvasElement, glows: Glow[]): void {
  const px = (x: number): number => (x / WALL_W + .5) * W
  const py = (y: number): number => (1 - (y - FLOOR) / WALL_H) * H
  const u = W / WALL_W
  g.fillStyle = '#000'
  g.fillRect(0, 0, W, H)
  g.globalCompositeOperation = 'lighter'
  for (const [x, y, r0, r1, rgb, k] of glows) {
    const grad = g.createRadialGradient(px(x), py(y), r0 * u, px(x), py(y), r1 * u)
    grad.addColorStop(0, `rgba(${rgb},${k})`)
    grad.addColorStop(.35, `rgba(${rgb},${k * .42})`)
    grad.addColorStop(1, `rgba(${rgb},0)`)
    g.fillStyle = grad
    g.fillRect(0, 0, W, H)
  }
  g.globalCompositeOperation = 'multiply'
  g.drawImage(base, 0, 0, W, H)
  g.globalCompositeOperation = 'source-over'
}

/** 侧墙方花窗：外框、内框、冰裂纹和四角斜撑。白是木格，黑是空。 */
function paintIceLattice(g: CanvasRenderingContext2D, S: number): void {
  const r = rng(41)
  g.fillStyle = '#000'
  g.fillRect(0, 0, S, S)
  g.strokeStyle = '#fff'
  g.lineCap = 'round'
  g.lineJoin = 'round'
  g.lineWidth = 30
  g.strokeRect(15, 15, S - 30, S - 30)
  const m = S * .13, span = S - 2 * m
  g.lineWidth = 12
  g.strokeRect(m, m, span, span)
  g.lineWidth = 9
  for (const [cx, cy] of [[0, 0], [S, 0], [0, S], [S, S]]) {
    g.beginPath(); g.moveTo(cx ? cx - 15 : 15, cy ? cy - 15 : 15); g.lineTo(cx ? S - m : m, cy ? S - m : m); g.stroke()
  }
  const n = 5
  const pt: [number, number][][] = []
  for (let i = 0; i <= n; i++) {
    pt.push([])
    for (let j = 0; j <= n; j++) {
      const inner = i > 0 && j > 0 && i < n && j < n
      pt[i].push([m + span * (i / n + (inner ? (r() - .5) * .14 : 0)), m + span * (j / n + (inner ? (r() - .5) * .14 : 0))])
    }
  }
  g.lineWidth = 8
  const seg = (a: [number, number], b: [number, number]): void => { g.beginPath(); g.moveTo(...a); g.lineTo(...b); g.stroke() }
  for (let i = 0; i <= n; i++) {
    for (let j = 0; j <= n; j++) {
      if (i < n && j > 0 && j < n && r() < .8) seg(pt[i][j], pt[i + 1][j])
      if (j < n && i > 0 && i < n && r() < .8) seg(pt[i][j], pt[i][j + 1])
      if (i < n && j < n && r() < .42) r() < .5 ? seg(pt[i][j], pt[i + 1][j + 1]) : seg(pt[i + 1][j], pt[i][j + 1])
    }
  }
}

function roundedRect<T extends THREE.Path>(p: T, h: number, r: number): T {
  p.moveTo(-h + r, -h)
  p.lineTo(h - r, -h); p.quadraticCurveTo(h, -h, h, -h + r)
  p.lineTo(h, h - r); p.quadraticCurveTo(h, h, h - r, h)
  p.lineTo(-h + r, h); p.quadraticCurveTo(-h, h, -h, h - r)
  p.lineTo(-h, -h + r); p.quadraticCurveTo(-h, -h, -h + r, -h)
  return p
}

const lathe = (pts: [number, number][], seg = 32): THREE.LatheGeometry => new THREE.LatheGeometry(pts.map(([r, y]) => new THREE.Vector2(r, y)), seg)

// ───────────── 着色器 ─────────────

const NOISE = /* glsl */`
float hash(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
float noise(vec2 p) {
  vec2 i = floor(p), f = fract(p), u = f * f * (3. - 2. * f);
  return mix(mix(hash(i), hash(i + vec2(1., 0.)), u.x), mix(hash(i + vec2(0., 1.)), hash(i + vec2(1., 1.)), u.x), u.y);
}
float fbm(vec2 p) { float v = 0., a = .5; for (int i = 0; i < 5; i++) { v += a * noise(p); p = p * 2.03 + 17.1; a *= .5; } return v; }
`
const OUT = /* glsl */`
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
`
const UV_VERT = /* glsl */`
varying vec2 vUv;
void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }
`

/** 窗外天穹：按视线方向（方位、仰角，弧度）画夜空、月、五层峰林、山脚雾、漓江倒影和月光路、渔火竹筏。球心跟着镜头，窗里的景只随视线变。 */
const SKY_VERT = /* glsl */`
varying vec3 vDir;
void main() { vDir = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }
`
const VISTA_FRAG = /* glsl */`
uniform float uTime;
varying vec3 vDir;
${NOISE}
const float HOR = -.118;
const vec2 MOON = vec2(.15, .03);
const float MOON_R = .02;

/** 喀斯特峰：陡壁圆顶，峰与峰之间留缝。 */
float peaks(float x, float seed, float cell, float amp) {
  float cx = x / cell, h = 0.;
  float i0 = floor(cx);
  for (int k = -2; k <= 2; k++) {
    float c = i0 + float(k);
    float r1 = hash(vec2(c, seed)), r2 = hash(vec2(seed, c + 3.1)), r3 = hash(vec2(c * .7, seed + 9.2));
    float d = abs(cx - (c + .5 + (r1 - .5) * .8)) / (.2 + r2 * .3);
    h = max(h, smoothstep(1., .5, d) * (1. - .32 * d * d) * (.3 + .7 * r3 * r3));
  }
  return h * amp * (.95 + .05 * noise(vec2(x * 900., seed)));
}

vec3 sky(vec2 a) {
  float y = (a.y - HOR) / .7;
  vec3 c = mix(vec3(.09, .1, .17), vec3(.032, .045, .095), smoothstep(0., .2, y));
  c = mix(c, vec3(.008, .012, .032), smoothstep(.2, 1., y));
  vec2 d = a - MOON;
  float r = length(d);
  c += vec3(.45, .55, .9) * .26 * exp(-r * 14.);
  c += vec3(.75, .8, 1.) * .4 * exp(-r * 55.);
  vec2 g = a * 260.;
  float s = hash(floor(g));
  float star = step(.993, s) * smoothstep(.45, .0, length(fract(g) - .5));
  star *= .5 + .5 * sin(uTime * (1. + s * 3.) + s * 40.);
  c += vec3(.8, .86, 1.) * star * smoothstep(.03, .15, y) * (1. - exp(-r * 16.)) * 1.6;
  float cl = fbm(vec2(a.x * 9. + uTime * .006, a.y * 30.));
  cl = smoothstep(.5, .85, cl) * smoothstep(.02, .12, y) * (1. - smoothstep(.5, .8, y));
  c = mix(c, vec3(.1, .12, .19) + vec3(.6, .66, .85) * .7 * exp(-r * 10.), cl * .55);
  float disc = smoothstep(MOON_R, MOON_R * .9, r);
  vec3 moon = vec3(1., .96, .86) * 5. * (1. - .2 * fbm(d * 260. + 3.));
  return mix(c, moon, disc);
}

vec3 land(vec2 a, vec3 c) {
  for (int i = 0; i < 5; i++) {
    float fi = float(i), depth = fi / 4.;
    float amp = .022 + fi * .017;
    float top = HOR + peaks(a.x, 11. + fi * 7.3, .028 + fi * .016, amp);
    if (a.y < top) {
      vec3 col = mix(vec3(.12, .145, .23), vec3(.01, .014, .028), depth);
      col *= .85 + .3 * fbm(a * vec2(500., 260.) + fi * 13.);
      float mist = smoothstep(HOR + amp * .7, HOR, a.y);
      col = mix(col, vec3(.16, .19, .3) * (1.15 - depth * .5), mist * (.9 - depth * .4));
      float edge = smoothstep(.004, 0., top - a.y);
      col += vec3(.45, .55, .9) * edge * exp(-abs(a.x - MOON.x) * 7.) * (.35 + depth * .5);
      c = col;
    }
  }
  return c;
}

vec3 river(vec2 a) {
  float dy = HOR - a.y;
  float wob = (noise(vec2(a.x * 300., dy * 1800. - uTime * .7)) - .5) * .004 * (dy * 12. + .15);
  vec2 m = vec2(a.x + wob, HOR + dy * 1.1);
  vec3 c = land(m, sky(m)) * .45;
  c = mix(c, vec3(.012, .02, .042), smoothstep(0., .12, dy) * .65);
  float path = exp(-pow((a.x - MOON.x) / (.004 + dy * .35), 2.));
  float glint = smoothstep(.55, .95, noise(vec2(a.x * 1400., dy * 5000. - uTime * 2.4)));
  c += vec3(.85, .88, 1.) * path * (.08 + glint * 2.) * smoothstep(0., .004, dy);
  c += vec3(.14, .16, .26) * exp(-dy * 300.) * .55;
  return c;
}

vec3 boats(vec2 a, vec3 c) {
  for (int i = 0; i < 3; i++) {
    float fi = float(i);
    vec2 p = vec2(-.09 + fi * .17 + .006 * sin(uTime * .05 + fi * 2.), HOR - .004 - fi * .007);
    vec2 d = a - p;
    float flick = .85 + .15 * sin(uTime * 7. + fi * 3.) * sin(uTime * 3.1 + fi);
    c += vec3(1., .52, .18) * (exp(-length(d) * 1600.) * 6. + exp(-length(d) * 260.) * .25) * flick;
    float raft = step(abs(d.x + .004), .012 - fi * .002) * step(abs(d.y + .0028), .0009);
    float man = step(abs(d.x + .008), .0008) * step(abs(d.y - .0008), .003);
    c = mix(c, vec3(.004), max(raft, man));
    float refl = exp(-pow(d.x * 700., 2.)) * step(a.y, p.y - .002) * exp(-(p.y - a.y) * 170.);
    refl *= .4 + .6 * noise(vec2(a.x * 1500., a.y * 3000. - uTime * 3.));
    c += vec3(1., .5, .16) * refl * flick;
  }
  return c;
}

void main() {
  vec3 dir = normalize(vDir);
  vec2 a = vec2(atan(dir.x, -dir.z), asin(clamp(dir.y, -1., 1.)));
  vec3 c = a.y >= HOR ? land(a, sky(a)) : river(a);
  gl_FragColor = vec4(boats(a, c), 1.);
  ${OUT}
}
`

/** 体积光：越正对镜头越厚，两头渐隐，带缓慢流动的噪声。 */
const BEAM_VERT = /* glsl */`
varying vec3 vN; varying vec3 vW; varying float vH;
void main() {
  vec4 w = modelMatrix * vec4(position, 1.);
  vW = w.xyz; vN = normalize(mat3(modelMatrix) * normal); vH = uv.y;
  gl_Position = projectionMatrix * viewMatrix * w;
}
`
const BEAM_FRAG = /* glsl */`
uniform float uTime; uniform float uPower; uniform vec3 uColor;
varying vec3 vN; varying vec3 vW; varying float vH;
${NOISE}
void main() {
  float facing = pow(abs(dot(normalize(vN), normalize(cameraPosition - vW))), 1.4);
  float fade = smoothstep(0., .55, vH) * (1. - smoothstep(.9, 1., vH));
  float n = .6 + .4 * fbm(vW.xz * .22 + vec2(uTime * .03, vW.y * .1 - uTime * .05));
  gl_FragColor = vec4(uColor, facing * fade * n * uPower);
  ${OUT}
}
`

/** 轮到谁：座位那条桌边亮一道流动的金线。 */
const TURN_FRAG = /* glsl */`
uniform float uTime; uniform float uOn; uniform vec3 uColor;
varying vec2 vUv;
void main() {
  float ends = smoothstep(0., .4, 1. - abs(vUv.x - .5) * 2.);
  float core = exp(-pow((vUv.y - .18) * 26., 2.));
  float glow = exp(-pow((vUv.y - .18) * 4.2, 2.)) * .32;
  float flow = .7 + .3 * sin(vUv.x * 26. - uTime * 2.6);
  float pulse = .85 + .15 * sin(uTime * 3.);
  gl_FragColor = vec4(uColor, (core * flow + glow) * ends * pulse * uOn);
  ${OUT}
}
`

/** 常驻粒子：灯笼光柱里的浮尘、盖碗茶气、香炉青烟，位置全在着色器里算。 */
const AMBIENT_VERT = /* glsl */`
attribute vec4 aSeed; attribute float aKind;
uniform float uTime, uPx, uConeTan; uniform vec3 uLantern, uTea, uIncense;
varying vec4 vColor;
void main() {
  vec3 p; float size;
  if (aKind < .5) {
    float r = sqrt(aSeed.x) * 9.5, a = aSeed.y * 6.2832 + uTime * (.015 + aSeed.z * .03);
    p = vec3(cos(a) * r, .8 + aSeed.w * 14. + sin(uTime * .15 + aSeed.x * 20.) * .6, sin(a) * r + uLantern.z);
    p.x += sin(uTime * .21 + aSeed.w * 30.) * .5;
    float coneR = (uLantern.y - p.y) * uConeTan;
    float beam = smoothstep(coneR, coneR * .5, length(p.xz - uLantern.xz));
    vColor = vec4(1., .78, .5, beam * (.5 + .5 * sin(uTime * (1.3 + aSeed.z * 2.) + aSeed.y * 40.)) * .95);
    size = .06 + aSeed.z * .06;
  } else if (aKind < 1.5) {
    float life = fract(uTime * (.16 + aSeed.z * .06) + aSeed.x);
    p = uTea + vec3(sin(life * 5. + aSeed.y * 6.2832 + uTime * .3) * .25 * life + (aSeed.w - .5) * .2, life * 3.4, cos(life * 4. + aSeed.y * 6.) * .2 * life);
    vColor = vec4(1., .93, .84, sin(life * 3.1416) * .14);
    size = .35 + life * 1.1;
  } else {
    float life = fract(uTime * (.07 + aSeed.z * .02) + aSeed.x);
    p = uIncense + vec3(sin(life * 4. + uTime * .45 + aSeed.y * 2.) * (.12 + life * .7), life * 7., sin(life * 3. + uTime * .3) * .25 * life);
    vColor = vec4(.6, .66, .8, sin(life * 3.1416) * smoothstep(0., .08, life) * .12);
    size = .16 + life * .9;
  }
  vec4 mv = modelViewMatrix * vec4(p, 1.);
  gl_Position = projectionMatrix * mv;
  gl_PointSize = size * uPx / -mv.z;
}
`
const SPARK_VERT = /* glsl */`
attribute vec4 aColor; attribute float aSize;
uniform float uPx;
varying vec4 vColor;
void main() {
  vColor = aColor;
  vec4 mv = modelViewMatrix * vec4(position, 1.);
  gl_Position = projectionMatrix * mv;
  gl_PointSize = aSize * uPx / -mv.z;
}
`
const POINT_FRAG = /* glsl */`
varying vec4 vColor;
void main() {
  float d = length(gl_PointCoord - .5);
  float a = smoothstep(.5, 0., d);
  gl_FragColor = vec4(vColor.rgb * (1. + 1.5 * smoothstep(.16, 0., d)), vColor.a * a * a);
  ${OUT}
}
`

// ───────────── 牌桌 ─────────────

export function createTable3D(): Table3D | null {
  let renderer: THREE.WebGLRenderer
  try {
    renderer = new THREE.WebGLRenderer({antialias: true, stencil: false})
  } catch { return null }
  const params = new URLSearchParams(location.search)
  const query = params.get('cardgfx')
  const locked = query !== null && /^[0-4]$/.test(query)
  let main = params.get('gfx')
  try { main ??= localStorage.getItem('glol.gfx') } catch { /* 隐私模式 */ }
  const calm = matchMedia('(prefers-reduced-motion: reduce)').matches
  /** 只在有东西动时才画：减少动态效果，或自动化测试没锁画质。 */
  const lazy = calm || (navigator.webdriver && !locked)
  const small = matchMedia('(pointer: coarse)').matches || Math.min(screen.width, screen.height) < 700
  // 手机默认不开泛光；核少或内存小的机型再降一档（30 帧、关粒子），卡了还会自动往下降。
  const weak = (navigator.hardwareConcurrency || 8) <= 4 || ((navigator as {deviceMemory?: number}).deviceMemory ?? 8) <= 4
  const auto = small ? (weak ? 3 : 2) : (navigator.hardwareConcurrency || 8) <= 4 ? 1 : 0
  let tierAt = locked ? Number(query) : navigator.webdriver ? 3 : main === 'low' ? 3 : main === 'mid' ? Math.max(1, auto) : auto
  let tier = TIERS[tierAt]

  renderer.setPixelRatio(Math.min(Math.max(1, devicePixelRatio || 1), tier.ratio))
  renderer.outputColorSpace = THREE.SRGBColorSpace
  renderer.toneMapping = THREE.ACESFilmicToneMapping
  renderer.toneMappingExposure = 1
  renderer.shadowMap.enabled = true
  renderer.shadowMap.type = small ? THREE.PCFShadowMap : THREE.PCFSoftShadowMap
  const canvas = renderer.domElement
  canvas.className = 'cd-canvas'
  canvas.setAttribute('aria-hidden', 'true')
  canvas.style.touchAction = 'none'
  canvas.style.cursor = 'grab'
  const aniso = renderer.capabilities.getMaxAnisotropy()

  const owned: {dispose(): void}[] = []
  const own = <T extends {dispose(): void}>(item: T): T => { owned.push(item); return item }
  const texOf = (c: HTMLCanvasElement, repeat = 0): THREE.CanvasTexture => {
    const t = own(new THREE.CanvasTexture(c))
    t.colorSpace = THREE.SRGBColorSpace
    t.anisotropy = aniso
    if (repeat) { t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(repeat, repeat) }
    return t
  }
  const painted = (w: number, h: number, paint: (g: CanvasRenderingContext2D, w: number, h: number) => void, repeat = 0): THREE.CanvasTexture => {
    const [c, g] = paper(w, h)
    paint(g, w, h)
    return texOf(c, repeat)
  }

  const scene = new THREE.Scene()
  scene.background = new THREE.Color(0x05070c)
  // 不挂场景雾：线性雾在这间暗屋里把墙、地毯、灯晕统统罩成一层平灰；远处靠墙面贴图自身的明暗收住。
  const camera = new THREE.PerspectiveCamera(34, 1, .5, 420)

  // 环境反射：暗屋子里一盏暖灯笼、一扇冷窗，给大漆和象牙牌面留高光。
  {
    const env = new THREE.Scene()
    const parts: {dispose(): void}[] = []
    const box = new THREE.BoxGeometry(1, 1, 1)
    const plane = new THREE.PlaneGeometry(1, 1)
    parts.push(box, plane)
    const add = (color: THREE.Color, geo: THREE.BufferGeometry, side: THREE.Side, sx: number, sy: number, sz: number, x: number, y: number, z: number, rx = 0): void => {
      const mat = new THREE.MeshBasicMaterial({color, side})
      parts.push(mat)
      const mesh = new THREE.Mesh(geo, mat)
      mesh.scale.set(sx, sy, sz)
      mesh.position.set(x, y, z)
      mesh.rotation.x = rx
      env.add(mesh)
    }
    add(new THREE.Color(0x0b0806), box, THREE.BackSide, 44, 30, 44, 0, 8, 0)
    add(new THREE.Color(1, .55, .25).multiplyScalar(9), plane, THREE.DoubleSide, 5, 5, 1, 0, 17, 0, Math.PI / 2)
    add(new THREE.Color(.3, .42, .9).multiplyScalar(2.4), plane, THREE.DoubleSide, 18, 12, 1, 0, 7, -21.5)
    add(new THREE.Color(1, .5, .2).multiplyScalar(2), plane, THREE.DoubleSide, 2, 2.6, 1, -14, 10, -20)
    add(new THREE.Color(1, .5, .2).multiplyScalar(2), plane, THREE.DoubleSide, 2, 2.6, 1, 14, 10, -20)
    const pmrem = new THREE.PMREMGenerator(renderer)
    const target = own(pmrem.fromScene(env, .03))
    pmrem.dispose()
    for (const part of parts) part.dispose()
    scene.environment = target.texture
    scene.environmentIntensity = .5
  }

  // ── 灯光 ──
  scene.add(new THREE.HemisphereLight(0x33405e, 0x1a0f08, .55))
  const spot = own(new THREE.SpotLight(0xffb36b, SPOT, 0, .9, .62, 2))
  spot.position.copy(LANTERN).y -= 1.4
  spot.castShadow = tier.shadow > 0
  spot.shadow.mapSize.set(tier.shadow || 1024, tier.shadow || 1024)
  spot.shadow.bias = -.0003
  spot.shadow.normalBias = .03
  spot.shadow.camera.near = 4
  spot.shadow.camera.far = 64
  spot.target.position.set(0, 0, .6)
  scene.add(spot, spot.target)
  const moon = new THREE.DirectionalLight(0x93aeff, .6)
  moon.position.set(12, 26, -40)
  scene.add(moon)
  const turnLight = new THREE.PointLight(0xffc46a, 0, 18, 2)
  const fxLight = new THREE.PointLight(0xffb04a, 0, 34, 2)
  const wallLight = new THREE.PointLight(0xff9a4a, 22, 36, 2)
  wallLight.position.set(0, GATE_Y + 9, WALL_Z + 5)
  scene.add(turnLight, fxLight, wallLight)

  // ── 材质 ──
  const woodTex = painted(1024, 1024, (g, w, h) => paintWood(g, w, h, '#3a120b', 3), .07)
  const lacquer = own(new THREE.MeshPhysicalMaterial({map: woodTex, roughness: .32, clearcoat: 1, clearcoatRoughness: .07}))
  const lacquerPlain = own(new THREE.MeshPhysicalMaterial({color: 0x3a110a, roughness: .38, clearcoat: .8, clearcoatRoughness: .12}))
  const gold = own(new THREE.MeshStandardMaterial({color: 0xd9a54e, metalness: 1, roughness: .28}))
  // 四家人物（主城同款角色）坐鼓凳；模型异步到位后补一帧。
  const people = createPeople({own, lacquer: lacquerPlain, brass: gold, kick: () => kick()})
  scene.add(people.group)
  const comic = createComic({canvas, camera, calm})
  const glowTex = painted(128, 128, (g, w) => paintGlow(g, w))

  // ── 桌子 ──
  const [feltCanvas, feltG] = paper(1024, 1024)
  const feltTex = texOf(feltCanvas)
  const feltMat = own(new THREE.MeshPhysicalMaterial({map: feltTex, emissiveMap: feltTex, emissive: 0xffffff, emissiveIntensity: 0, roughness: .9, sheen: 1, sheenRoughness: .5, sheenColor: new THREE.Color(0x3a6a58)}))
    // 绒布几乎不反射：环境里的冷窗映在近处桌面会成一团青绿。
  feltMat.envMapIntensity = .25
const felt = new THREE.Mesh(own(new THREE.PlaneGeometry(HALF * 2, HALF * 2).rotateX(-Math.PI / 2)), feltMat)
  felt.receiveShadow = true
  scene.add(felt)

  const outer = HALF + RIM
  const frameShape = roundedRect(new THREE.Shape(), outer, .9)
  frameShape.holes.push(roundedRect(new THREE.Path(), HALF, .25))
  const rim = new THREE.Mesh(own(new THREE.ExtrudeGeometry(frameShape, {depth: .9, bevelEnabled: true, bevelThickness: .14, bevelSize: .14, bevelSegments: 4, curveSegments: 10}).rotateX(-Math.PI / 2)), lacquer)
  rim.position.y = RIM_TOP - 1.04
  rim.castShadow = rim.receiveShadow = true
  scene.add(rim)
  const inlayShape = roundedRect(new THREE.Shape(), HALF + .64, .32)
  inlayShape.holes.push(roundedRect(new THREE.Path(), HALF + .55, .27))
  const inlay = new THREE.Mesh(own(new THREE.ShapeGeometry(inlayShape, 8).rotateX(-Math.PI / 2)), gold)
  inlay.position.y = RIM_TOP + .004
  scene.add(inlay)
  const apron = new THREE.Mesh(own(new RoundedBoxGeometry(outer * 2 - .7, 1.6, outer * 2 - .7, 2, .2)), lacquerPlain)
  apron.position.y = RIM_TOP - 1.04 - .8
  apron.castShadow = true
  scene.add(apron)
  const legTop = apron.position.y - .8
  const legGeo = own(new THREE.CylinderGeometry(.95, .62, legTop - FLOOR, 4, 1).rotateY(Math.PI / 4))
  for (const [sx, sz] of [[1, 1], [1, -1], [-1, 1], [-1, -1]]) {
    const leg = new THREE.Mesh(legGeo, lacquerPlain)
    leg.position.set(sx * (outer - 1.1), (legTop + FLOOR) / 2, sz * (outer - 1.1))
    leg.castShadow = true
    scene.add(leg)
  }

  // ── 屋子：地板、地毯、后墙月洞窗、对联匾额、立柱 ──
  const floor = new THREE.Mesh(own(new THREE.PlaneGeometry(240, 240).rotateX(-Math.PI / 2)),
    own(new THREE.MeshStandardMaterial({map: painted(1024, 1024, (g, w) => paintFloor(g, w), 6.5), roughness: .6})))
  floor.position.y = FLOOR
  floor.receiveShadow = true
  scene.add(floor)
  const rug = new THREE.Mesh(own(new THREE.PlaneGeometry(58, 58).rotateX(-Math.PI / 2)),
    own(new THREE.MeshStandardMaterial({map: painted(1024, 1024, (g, w) => paintRug(g, w)), roughness: 1})))
  rug.position.y = FLOOR + .03
  rug.receiveShadow = true
  scene.add(rug)

  const wallShape = new THREE.Shape()
  wallShape.moveTo(-95, FLOOR); wallShape.lineTo(95, FLOOR); wallShape.lineTo(95, FLOOR + WALL_H); wallShape.lineTo(-95, FLOOR + WALL_H); wallShape.closePath()
  wallShape.holes.push(new THREE.Path().absarc(0, GATE_Y, GATE_R, 0, TAU, true))
  // ShapeGeometry 的 uv 就是世界 xy，用 repeat/offset 把整面墙对到一张贴图上。
  const [wallCanvas, wallG] = paper(2048, 560)
  paintWall(wallG, 2048, 560)
  const wallLit = painted(2048, 560, (g, w, h) => paintWallLight(g, w, h, wallCanvas, [
    [-16.2, GATE_Y + 7.4, 0, 11, '255,150,70', .95], [-16.2, GATE_Y + 5, 0, 4, '255,190,120', .6],
    [16.2, GATE_Y + 7.4, 0, 11, '255,150,70', .95], [16.2, GATE_Y + 5, 0, 4, '255,190,120', .6],
    [0, GATE_Y + 16, 0, 40, '255,140,70', .32], [0, FLOOR + 3, 0, 34, '255,130,60', .18],
    [0, GATE_Y, GATE_R, GATE_R + 5, '110,140,230', .5],
  ]))
  const wallTex = texOf(wallCanvas)
  for (const t of [wallTex, wallLit]) { t.repeat.set(1 / WALL_W, 1 / WALL_H); t.offset.set(.5, -FLOOR / WALL_H) }
  const wallMat = own(new THREE.MeshStandardMaterial({map: wallTex, emissiveMap: wallLit, emissive: 0xffffff, emissiveIntensity: 1.1, roughness: .92}))
  const wall = new THREE.Mesh(own(new THREE.ShapeGeometry(wallShape, 64)), wallMat)
  wall.position.z = WALL_Z
  scene.add(wall)

  // 侧墙：把屋子围住，拖到极侧也看不穿；各开一扇冰裂纹方窗看天穹，窗边挂一盏小灯笼。
  // 墙面本地 x 沿墙走，和后墙共用一张贴图坐标：左墙朝 +x、本地 x 指向 -z；右墙朝 -x、本地 x 指向 +z。
  const iceLattice = painted(1024, 1024, (g, w) => paintIceLattice(g, w))
  const latticeMat = own(new THREE.MeshStandardMaterial({color: 0x1c0e08, roughness: .8, alphaMap: iceLattice, alphaTest: .5, side: THREE.DoubleSide}))
  const sideLanterns: [number, number, number][] = []
  for (const sx of [-1, 1]) {
    const along = (z: number): number => sx * (z - SIDE_ZC)
    const hole = along(SIDE_WIN_Z)
    const shape = new THREE.Shape()
    shape.moveTo(-SIDE_LEN / 2, FLOOR); shape.lineTo(SIDE_LEN / 2, FLOOR); shape.lineTo(SIDE_LEN / 2, FLOOR + WALL_H); shape.lineTo(-SIDE_LEN / 2, FLOOR + WALL_H); shape.closePath()
    shape.holes.push(new THREE.Path().moveTo(hole - SIDE_WIN, GATE_Y - SIDE_WIN).lineTo(hole + SIDE_WIN, GATE_Y - SIDE_WIN).lineTo(hole + SIDE_WIN, GATE_Y + SIDE_WIN).lineTo(hole - SIDE_WIN, GATE_Y + SIDE_WIN).closePath())
    const lamp = along(SIDE_LAMP_Z)
    const lit = painted(1024, 280, (g, w, h) => paintWallLight(g, w, h, wallCanvas, [
      [lamp, GATE_Y + 7.4, 0, 10, '255,150,70', .9], [lamp, GATE_Y + 5, 0, 3.6, '255,190,120', .55],
      [lamp, GATE_Y + 4, 0, 48, '255,140,70', .14],
      [hole, GATE_Y, SIDE_WIN * 1.1, SIDE_WIN * 2.4, '110,140,230', .42],
    ]))
    lit.repeat.set(1 / WALL_W, 1 / WALL_H)
    lit.offset.set(.5, -FLOOR / WALL_H)
    const side = new THREE.Mesh(own(new THREE.ShapeGeometry(shape, 1).rotateY(-sx * Math.PI / 2)),
      own(new THREE.MeshStandardMaterial({map: wallTex, emissiveMap: lit, emissive: 0xffffff, emissiveIntensity: 1.1, roughness: .92})))
    side.position.set(sx * SIDE_X, 0, SIDE_ZC)
    scene.add(side)
    const pane = new THREE.Mesh(own(new THREE.PlaneGeometry(SIDE_WIN * 2, SIDE_WIN * 2).rotateY(-sx * Math.PI / 2)), latticeMat)
    pane.position.set(sx * (SIDE_X + .35), GATE_Y, SIDE_WIN_Z)
    scene.add(pane)
    // 窗框四条边。
    for (const [dy, dz, h, d] of [[SIDE_WIN + .3, 0, .6, SIDE_WIN * 2 + 1.2], [-SIDE_WIN - .3, 0, .6, SIDE_WIN * 2 + 1.2], [0, SIDE_WIN + .3, SIDE_WIN * 2, .6], [0, -SIDE_WIN - .3, SIDE_WIN * 2, .6]]) {
      const bar = new THREE.Mesh(own(new THREE.BoxGeometry(.7, h, d)), lacquerPlain)
      bar.position.set(sx * (SIDE_X - .2), GATE_Y + dy, SIDE_WIN_Z + dz)
      scene.add(bar)
    }
    sideLanterns.push([sx * (SIDE_X - 2.6), GATE_Y + 7.4, SIDE_LAMP_Z])
  }
  const reveal = new THREE.Mesh(own(new THREE.CylinderGeometry(GATE_R, GATE_R, 1.8, 96, 1, true).rotateX(Math.PI / 2)),
    own(new THREE.MeshStandardMaterial({color: 0x24130c, roughness: .8, side: THREE.BackSide})))
  reveal.position.set(0, GATE_Y, WALL_Z - .9)
  scene.add(reveal)
  const gateRing = new THREE.Mesh(own(new THREE.TorusGeometry(GATE_R + .25, .42, 16, 128)), lacquerPlain)
  gateRing.position.set(0, GATE_Y, WALL_Z + .08)
  const gateLine = new THREE.Mesh(own(new THREE.TorusGeometry(GATE_R - .06, .08, 8, 128)), gold)
  gateLine.position.set(0, GATE_Y, WALL_Z + .2)
  const lattice = new THREE.Mesh(own(new THREE.RingGeometry(GATE_R * .74, GATE_R, 128, 1)),
    own(new THREE.MeshStandardMaterial({color: 0x1c0e08, roughness: .8, alphaMap: painted(1024, 1024, (g, w) => paintLattice(g, w)), alphaTest: .5, side: THREE.DoubleSide})))
  lattice.position.set(0, GATE_Y, WALL_Z - .4)
  scene.add(gateRing, gateLine, lattice)

  const vistaUniforms = {uTime: {value: 0}}
  const vista = new THREE.Mesh(own(new THREE.SphereGeometry(200, 64, 32)),
    own(new THREE.ShaderMaterial({uniforms: vistaUniforms, vertexShader: SKY_VERT, fragmentShader: VISTA_FRAG, fog: false, depthWrite: false, side: THREE.BackSide})))
  vista.frustumCulled = false
  vista.renderOrder = -1
  scene.add(vista)

  const pillarGeo = own(new THREE.BoxGeometry(1.9, WALL_H, 1.9))
  for (const sx of [-1, 1]) {
    const pillar = new THREE.Mesh(pillarGeo, lacquerPlain)
    pillar.position.set(sx * 20, FLOOR + WALL_H / 2, WALL_Z + 1)
    scene.add(pillar)
  }
  const beam = new THREE.Mesh(own(new THREE.BoxGeometry(44, 1.7, 1.9)), lacquerPlain)
  beam.position.set(0, GATE_Y + 12.6, WALL_Z + 1)
  scene.add(beam)
  const plaque = new THREE.Mesh(own(new THREE.PlaneGeometry(9, 2.4)),
    own(new THREE.MeshStandardMaterial({map: painted(768, 204, (g, w, h) => paintPlaque(g, w, h, '漓江茶话')), roughness: .5, metalness: .1})))
  plaque.position.set(0, GATE_Y + 12.6, WALL_Z + 2)
  scene.add(plaque)
  const coupletGeo = own(new THREE.PlaneGeometry(2.1, 10.6))
  ;['半盏清茶四座春', '一江烟雨千峰月'].forEach((text, i) => {
    const couplet = new THREE.Mesh(coupletGeo, own(new THREE.MeshStandardMaterial({map: painted(128, 640, (g, w, h) => paintCouplet(g, w, h, text)), roughness: .85})))
    couplet.position.set((i ? -1 : 1) * 12.9, GATE_Y + .3, WALL_Z + .12)
    scene.add(couplet)
  })

  // ── 灯笼 ──
  const lanternTex = painted(512, 256, (g, w, h) => paintLantern(g, w, h))
  const lanternMat = own(new THREE.MeshStandardMaterial({map: lanternTex, emissiveMap: lanternTex, emissive: 0xffffff, emissiveIntensity: 1.5, roughness: .8, side: THREE.DoubleSide}))
  const lanternGeo = own(lathe(Array.from({length: 17}, (_, i) => [.42 + 1.15 * Math.sin(Math.PI * i / 16) ** .8, (i / 16 - .5) * 2.5] as [number, number]), 40))
  const capGeo = own(new THREE.CylinderGeometry(.55, .62, .26, 24))
  const tasselGeo = own(new THREE.CylinderGeometry(.05, .2, 1.3, 10))
  const tasselMat = own(new THREE.MeshStandardMaterial({color: 0xb3261e, emissive: 0x3a0600, roughness: .9}))
  const cordGeo = own(new THREE.CylinderGeometry(.035, .035, 1, 6))
  const cordMat = own(new THREE.MeshStandardMaterial({color: 0x1a0d08, roughness: .9}))
  const haloMat = own(new THREE.SpriteMaterial({map: glowTex, color: 0xff8a3a, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true, opacity: .38, fog: false}))
  const makeLantern = (scale: number, cord: number): THREE.Group => {
    const group = new THREE.Group()
    const body = new THREE.Mesh(lanternGeo, lanternMat)
    const top = new THREE.Mesh(capGeo, gold)
    top.position.y = 1.36
    const bottom = new THREE.Mesh(capGeo, gold)
    bottom.position.y = -1.36
    const tassel = new THREE.Mesh(tasselGeo, tasselMat)
    tassel.position.y = -2.15
    const rope = new THREE.Mesh(cordGeo, cordMat)
    rope.scale.y = cord
    rope.position.y = 1.5 + cord / 2
    const halo = new THREE.Sprite(haloMat)
    halo.scale.set(8, 8, 1)
    group.add(body, top, bottom, tassel, rope, halo)
    group.scale.setScalar(scale)
    return group
  }
  // 主灯笼挂在桌子正上方，挂点在上面，轻轻摆。
  const pivot = new THREE.Group()
  pivot.position.set(LANTERN.x, LANTERN.y + 6, LANTERN.z)
  const lantern = makeLantern(1.35, 30)
  lantern.position.y = -6
  pivot.add(lantern)
  scene.add(pivot)
  for (const sx of [-1, 1]) {
    const side = makeLantern(.9, 4)
    side.position.set(sx * 16.2, GATE_Y + 7.4, WALL_Z + 2.6)
    scene.add(side)
  }
  for (const [x, y, z] of sideLanterns) {
    const side = makeLantern(.8, 4)
    side.position.set(x, y, z)
    scene.add(side)
  }

  // 灯笼光柱与浮尘
  const coneH = LANTERN.y - .2
  const coneTan = Math.tan(.5)
  const beamUniforms = {uTime: {value: 0}, uPower: {value: .05}, uColor: {value: new THREE.Color(1, .7, .42)}}
  const cone = new THREE.Mesh(own(new THREE.ConeGeometry(coneH * coneTan, coneH, 64, 1, true)),
    own(new THREE.ShaderMaterial({uniforms: beamUniforms, vertexShader: BEAM_VERT, fragmentShader: BEAM_FRAG, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: false})))
  cone.position.y = -6 - coneH / 2
  pivot.add(cone)

  // 月光：从月洞斜照进来，地上一块窗形冷光，空中一道淡光束。
  const gateCentre = new THREE.Vector3(0, GATE_Y, WALL_Z)
  // 光斑落在桌子左前方的地毯上：默认俯视也看得见一块带窗棂影的冷月光，和桌上的暖灯一冷一暖。
  const patchAt = new THREE.Vector3(-21, FLOOR + .05, -3)
  const shaftDir = gateCentre.clone().sub(patchAt)
  const shaftLen = shaftDir.length()
  const moonUniforms = {uTime: {value: 0}, uPower: {value: .032}, uColor: {value: new THREE.Color(.42, .55, 1)}}
  const shaft = new THREE.Mesh(own(new THREE.CylinderGeometry(GATE_R * .72, GATE_R * .9, shaftLen, 48, 1, true)),
    own(new THREE.ShaderMaterial({uniforms: moonUniforms, vertexShader: BEAM_VERT, fragmentShader: BEAM_FRAG, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: false})))
  shaft.position.copy(gateCentre).add(patchAt).multiplyScalar(.5)
  shaft.quaternion.setFromUnitVectors(Y, shaftDir.normalize())
  const patch = new THREE.Mesh(own(new THREE.PlaneGeometry(14, 17).rotateX(-Math.PI / 2)),
    own(new THREE.MeshBasicMaterial({map: painted(256, 256, (g, w) => paintMoonPatch(g, w)), color: new THREE.Color(.085, .115, .25), blending: THREE.AdditiveBlending, transparent: true, depthWrite: false})))
  patch.position.copy(patchAt)
  patch.rotation.y = Math.atan2(-shaftDir.x, -shaftDir.z)
  scene.add(shaft, patch)

  // ── 盖碗、香炉（鼓凳跟人物一起在 people.ts）──
  const celadon = own(new THREE.MeshPhysicalMaterial({color: 0x8fbfa6, roughness: .12, clearcoat: 1, clearcoatRoughness: .05, side: THREE.DoubleSide}))
  const tea = new THREE.Group()
  tea.add(new THREE.Mesh(own(lathe([[0, 0], [.55, 0], [.66, .05], [.7, .1], [.6, .08], [0, .08]])), celadon))
  tea.add(new THREE.Mesh(own(lathe([[.2, .08], [.25, .13], [.31, .22], [.46, .5], [.57, .72], [.6, .75]])), celadon))
  const lid = new THREE.Mesh(own(lathe([[0, .3], [.1, .3], [.11, .24], [.08, .2], [.36, .14], [.52, .05], [.56, 0]])), celadon)
  lid.position.set(.08, .74, 0)
  lid.rotation.z = -.22
  tea.add(lid)
  tea.position.set(-CORNER, RIM_TOP, -CORNER)
  tea.traverse(o => { o.castShadow = true })
  scene.add(tea)

  const bronze = own(new THREE.MeshStandardMaterial({color: 0x6b4a2a, metalness: .85, roughness: .42}))
  const burner = new THREE.Group()
  const pot = new THREE.Mesh(own(lathe([[0, .2], [.36, .2], [.5, .33], [.55, .55], [.5, .74], [.42, .79], [.46, .84], [0, .84]])), bronze)
  burner.add(pot)
  const footGeo = own(new THREE.CylinderGeometry(.06, .045, .26, 8))
  for (let i = 0; i < 3; i++) {
    const foot = new THREE.Mesh(footGeo, bronze)
    foot.position.set(Math.cos(i * TAU / 3) * .3, .1, Math.sin(i * TAU / 3) * .3)
    burner.add(foot)
  }
  const earGeo = own(new THREE.TorusGeometry(.13, .035, 6, 16))
  for (const sx of [-1, 1]) {
    const ear = new THREE.Mesh(earGeo, bronze)
    ear.position.set(sx * .4, .95, 0)
    burner.add(ear)
  }
  const stick = new THREE.Mesh(own(new THREE.CylinderGeometry(.014, .014, 1.2, 5)), cordMat)
  stick.position.set(0, 1.4, 0)
  stick.rotation.z = .06
  const ember = new THREE.Mesh(own(new THREE.SphereGeometry(.03, 8, 6)), own(new THREE.MeshBasicMaterial({color: new THREE.Color(4, 1.4, .4)})))
  ember.position.set(-.036, 2, 0)
  burner.add(stick, ember)
  burner.position.set(CORNER, RIM_TOP, -CORNER)
  burner.traverse(o => { o.castShadow = true })
  scene.add(burner)

  // ── 常驻粒子 ──
  const DUST = 420, STEAM = 70, SMOKE = 90
  const ambientCount = DUST + STEAM + SMOKE
  const seeds = new Float32Array(ambientCount * 4), kinds = new Float32Array(ambientCount)
  for (let i = 0; i < ambientCount; i++) {
    for (let k = 0; k < 4; k++) seeds[i * 4 + k] = Math.random()
    kinds[i] = i < DUST ? 0 : i < DUST + STEAM ? 1 : 2
  }
  const ambientGeo = own(new THREE.BufferGeometry())
  ambientGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(ambientCount * 3), 3))
  ambientGeo.setAttribute('aSeed', new THREE.BufferAttribute(seeds, 4))
  ambientGeo.setAttribute('aKind', new THREE.BufferAttribute(kinds, 1))
  const ambientUniforms = {
    uTime: {value: 0}, uPx: {value: 600}, uConeTan: {value: coneTan}, uLantern: {value: LANTERN.clone()},
    uTea: {value: new THREE.Vector3(-CORNER, RIM_TOP + .8, -CORNER)}, uIncense: {value: new THREE.Vector3(CORNER - .04, RIM_TOP + 2, -CORNER)},
  }
  const ambient = new THREE.Points(ambientGeo, own(new THREE.ShaderMaterial({uniforms: ambientUniforms, vertexShader: AMBIENT_VERT, fragmentShader: POINT_FRAG, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: false})))
  ambient.frustumCulled = false
  ambient.visible = tier.fx && !lazy
  scene.add(ambient)

  // ── 事件粒子池：落牌扬尘、吃碰杠闪金、炸弹、胡牌金雨 ──
  const sp = {
    pos: new Float32Array(SPARKS * 3), vel: new Float32Array(SPARKS * 3), col: new Float32Array(SPARKS * 4), tint: new Float32Array(SPARKS * 3),
    size: new Float32Array(SPARKS), size0: new Float32Array(SPARKS), life: new Float32Array(SPARKS), max: new Float32Array(SPARKS),
    grav: new Float32Array(SPARKS), drag: new Float32Array(SPARKS),
  }
  let spNext = 0, spAlive = 0
  const sparkGeo = own(new THREE.BufferGeometry())
  const spPos = new THREE.BufferAttribute(sp.pos, 3).setUsage(THREE.DynamicDrawUsage)
  const spCol = new THREE.BufferAttribute(sp.col, 4).setUsage(THREE.DynamicDrawUsage)
  const spSize = new THREE.BufferAttribute(sp.size, 1).setUsage(THREE.DynamicDrawUsage)
  sparkGeo.setAttribute('position', spPos)
  sparkGeo.setAttribute('aColor', spCol)
  sparkGeo.setAttribute('aSize', spSize)
  const sparkUniforms = {uPx: {value: 600}}
  const sparks = new THREE.Points(sparkGeo, own(new THREE.ShaderMaterial({uniforms: sparkUniforms, vertexShader: SPARK_VERT, fragmentShader: POINT_FRAG, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: false})))
  sparks.frustumCulled = false
  scene.add(sparks)
  const ringGeo = own(new THREE.RingGeometry(.84, 1, 72).rotateX(-Math.PI / 2))
  const rings = Array.from({length: 10}, () => {
    const mat = own(new THREE.MeshBasicMaterial({color: 0xffc46a, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false, fog: false}))
    const mesh = new THREE.Mesh(ringGeo, mat)
    mesh.visible = false
    scene.add(mesh)
    return {mesh, mat, start: 0, ms: 1, size: 1, power: 1}
  })
  let ringNext = 0
  const streams: {until: number; at: THREE.Vector3}[] = []
  const later: {at: number; run: () => void}[] = []
  let shake = 0
  /** 镜头冲一下：大动作时往桌面推近一点再弹回。 */
  let punch = 0
  const shakeBy = new THREE.Vector3()

  // ── 桌上的标记：最近一手、轮到谁、麻将桌心 ──
  const focusGlow = new THREE.Mesh(own(new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2)),
    own(new THREE.MeshBasicMaterial({map: glowTex, color: 0xffa94a, blending: THREE.AdditiveBlending, transparent: true, depthWrite: false, opacity: .85})))
  focusGlow.position.y = .012
  focusGlow.visible = false
  const gem = new THREE.Mesh(own(new THREE.OctahedronGeometry(.3, 0)),
    own(new THREE.MeshStandardMaterial({color: 0xffd27a, emissive: 0xffa53a, emissiveIntensity: 2.4, metalness: .4, roughness: .2, flatShading: true})))
  gem.visible = false
  scene.add(focusGlow, gem)
  const focusAt = new THREE.Vector3()

  const turnUniforms = {uTime: {value: 0}, uOn: {value: 0}, uColor: {value: new THREE.Color(1.15, .78, .32)}}
  const turnStrip = new THREE.Mesh(own(new THREE.PlaneGeometry(17, 1.7).rotateX(-Math.PI / 2)),
    own(new THREE.ShaderMaterial({uniforms: turnUniforms, vertexShader: UV_VERT, fragmentShader: TURN_FRAG, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: false})))
  turnStrip.position.set(0, .014, HALF - .95)
  const turnGroup = new THREE.Group()
  turnGroup.add(turnStrip)
  scene.add(turnGroup)
  let turnAngle = 0, turnAim = 0, turnMix = 0, turnOn = 0, turnFlash = 0, lastActing = -1

  const [hubCanvas, hubG] = paper(512, 512)
  const hubTex = texOf(hubCanvas)
  const hub = new THREE.Group()
  const hubBase = new THREE.Mesh(own(new THREE.CylinderGeometry(2.6, 2.72, .18, 64)), lacquerPlain)
  hubBase.position.y = .09
  hubBase.castShadow = hubBase.receiveShadow = true
  const hubFace = new THREE.Mesh(own(new THREE.CircleGeometry(2.56, 64).rotateX(-Math.PI / 2)),
    own(new THREE.MeshPhysicalMaterial({map: hubTex, emissiveMap: hubTex, emissive: 0xffffff, emissiveIntensity: .25, roughness: .25, clearcoat: 1, clearcoatRoughness: .08})))
  hubFace.position.y = .182
  hubFace.receiveShadow = true
  const hubRim = new THREE.Mesh(own(new THREE.TorusGeometry(2.62, .05, 6, 72).rotateX(Math.PI / 2)), gold)
  hubRim.position.y = .18
  hub.add(hubBase, hubFace, hubRim)
  hub.visible = false
  scene.add(hub)

  // ── 牌 ──
  const ivory = own(new THREE.MeshPhysicalMaterial({color: 0xf2e9d2, emissive: 0x2e2618, roughness: .4, clearcoat: .35, clearcoatRoughness: .36}))
  const paperMat = own(new THREE.MeshStandardMaterial({color: 0xf4eddb, emissive: 0x241e14, roughness: .6}))
  const geos = {} as Record<CardGameId, {body: THREE.BufferGeometry; back: THREE.BufferGeometry; face: THREE.BufferGeometry}>
  const faceMats = new Map<string, THREE.MeshStandardMaterial>()

  function geometry(game: CardGameId): (typeof geos)[CardGameId] {
    if (geos[game]) return geos[game]
    const [w, h, d] = DIM[game]
    return geos[game] = game === 'mahjong'
      // 麻将牌两层：象牙白在前，绿竹背在后。
      ? {body: own(new RoundedBoxGeometry(w, h, d * .62, 2, .09).translate(0, 0, d * .19)), back: own(new RoundedBoxGeometry(w, h, d * .42, 2, .09).translate(0, 0, -d * .29)), face: own(new THREE.PlaneGeometry(w * .86, h * .88).translate(0, 0, d / 2 + .004))}
      : {body: own(new RoundedBoxGeometry(w, h, d, 1, d * .45)), back: own(new THREE.PlaneGeometry(w * .96, h * .97).rotateY(Math.PI).translate(0, 0, -d / 2 - .004)), face: own(new THREE.PlaneGeometry(w * .96, h * .97).translate(0, 0, d / 2 + .004))}
  }

  function material(game: CardGameId, card: CardView | null): THREE.MeshStandardMaterial {
    const key = card ? `${game}:${card.suit ?? ''}:${card.rank}:${card.label}` : `${game}:back`
    let mat = faceMats.get(key)
    if (!mat) {
      const map = new THREE.CanvasTexture(card ? faceCanvas(game, card, 2) : backCanvas(game, 2))
      map.colorSpace = THREE.SRGBColorSpace
      map.anisotropy = aniso
      // 牌面在灯下容易过曝：底色略压、漆面放毛，灯笼在自家弃牌区的镜面反射才不会把牌面冲成白板；背面带点自发光让背光的一侧不成黑块。
      const glow = card ? {} : {emissiveMap: map, emissive: new THREE.Color(.16, .16, .16)}
      mat = game === 'mahjong'
        ? new THREE.MeshPhysicalMaterial({map, ...glow, color: card ? 0xebe5d8 : 0xffffff, roughness: .5, clearcoat: .2, clearcoatRoughness: .44})
        : new THREE.MeshStandardMaterial({map, ...glow, color: card ? 0xe6e2da : 0xffffff, roughness: .74})
      faceMats.set(key, mat)
    }
    return mat
  }

  function build(game: CardGameId, card: CardView | null): THREE.Group {
    const geo = geometry(game)
    const group = new THREE.Group()
    const block = new THREE.Mesh(geo.body, game === 'mahjong' ? ivory : paperMat)
    const back = new THREE.Mesh(geo.back, material(game, null))
    block.castShadow = back.castShadow = true
    block.receiveShadow = back.receiveShadow = true
    group.add(block, back)
    // 纸牌暗牌两面都印牌背：扇面转到正面朝镜头时不露白板。
    if (card || game !== 'mahjong') {
      const face = new THREE.Mesh(geo.face, material(game, card))
      face.receiveShadow = true
      group.add(face)
    }
    return group
  }

  const pieces = new Map<string, Piece>()
  let blocks: THREE.Object3D[] = []
  let blocksDirty = true
  let game: CardGameId | null = null
  let seatCount = 0
  let roundId = ''
  let primed = false
  let lastPlayKey = ''
  /** 各座位每组副露的张数，用来认出刚成形的吃碰杠和补杠（状态对象会被原地改，不能拿上一份比）。 */
  let lastMelds: number[][] = []
  /** 上一次 update 时是否已有结算；同理不能读 prev.s.result。 */
  let hadResult = false
  let width = 0, height = 0
  let lastState: {s: GameState; me: number; hideBottom: boolean} | null = null
  let disposed = false

  function drop(id: string): void {
    const piece = pieces.get(id)
    if (!piece) return
    scene.remove(piece.mesh)
    pieces.delete(id)
    blocksDirty = true
  }

  function apply(piece: Piece, now: number): boolean {
    const k = piece.ms ? Math.min(1, Math.max(0, (now - piece.start) / piece.ms)) : 1
    const e = 1 - (1 - k) ** 3
    piece.mesh.position.lerpVectors(piece.from.pos, piece.to.pos, e)
    piece.mesh.position.y += Math.sin(Math.PI * e) * piece.lift
    piece.mesh.quaternion.slerpQuaternions(piece.from.quat, piece.to.quat, e)
    piece.mesh.scale.setScalar(piece.from.scale + (piece.to.scale - piece.from.scale) * e)
    // 纸牌不砸：出牌一路左右荡、打着旋落下，像纸片飘到桌上。
    if (piece.fx && game !== 'mahjong' && k < 1) {
      const air = Math.sin(Math.PI * e)
      piece.mesh.position.x += Math.sin(e * Math.PI * 3) * .32 * air
      piece.mesh.rotateZ(Math.sin(e * Math.PI * 4) * .32 * air)
    }
    return k < 1
  }

  /** 座位本地坐标 → 桌面：x 向右、z 朝向这个座位的人。 */
  /** tilt：flat 面朝上、down 面朝下（扣着的牌露背）、stand 立着、lean 斜靠。 */
  function at(angle: number, x: number, y: number, z: number, tilt: 'flat' | 'down' | 'stand' | 'lean', spin = 0, scale = 1): Pose {
    const pos = new THREE.Vector3(x, y, z).applyAxisAngle(Y, angle)
    const pitch = tilt === 'flat' ? -Math.PI / 2 : tilt === 'down' ? Math.PI / 2 : tilt === 'lean' ? .85 : 0
    const quat = new THREE.Quaternion().setFromAxisAngle(Y, angle + spin)
      .multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), pitch))
    return {pos, quat, scale}
  }

  const seatsOf = (count: number): {angles: number[]; places: string[]} => SEATS[count] ?? SEATS[4]

  function layout(s: GameState, me: number, hideBottom: boolean): Want[] {
    const out: Want[] = []
    const count = s.seats.length
    const [w, h, d] = DIM[s.game]
    const angles = seatsOf(count).angles
    const rel = (i: number): number => (i - me + count) % count
    const angleOf = (i: number): number => angles[rel(i)]
    const flat = d / 2
    const seatHome = (i: number): Pose => at(angleOf(i), 0, h / 2 + .6, HALF - 2, 'stand')
    const over = !!s.result
    const winner = over ? (s.data as {winner?: number}).winner ?? -1 : -1

    s.seats.forEach((seat, i) => {
      const angle = angleOf(i)
      const own = rel(i) === 0
      // 手牌：自己的在屏幕下方，其他人立在桌边背对你；结束后摊开。
      let x = 0
      if (!own) {
        const gap = s.game === 'mahjong' ? w + .03 : .52
        const meldSpan = seat.melds.reduce((n, m) => n + (s.game === 'mahjong' ? m.cards.length * .86 + .3 : 0), 0)
        x = -((seat.hand.length * gap + meldSpan) / 2) + gap / 2
        seat.hand.forEach((card, k) => {
          const show = over && !!card.label
          const back = at(angle, x, h / 2 + (s.game === 'mahjong' ? 0 : k * .02), HALF - 1.3 + (s.game === 'mahjong' ? 0 : k * .012), s.game === 'mahjong' ? 'stand' : 'lean')
          // 摊牌：从立着的位置原地翻倒，一张接一张像浪一样，赢家的牌落下带金光。
          out.push(show
            ? {id: card.id, card, pose: at(angle, x, flat + (s.game === 'mahjong' ? 0 : k * .012), HALF - 1.3, 'flat'), birth: back,
                delay: 380 + k * 48 + rel(i) * 140, fx: i === winner ? 'win' : undefined}
            : {id: `back-${i}-${k}`, card: null, pose: back, birth: at(0, 0, 1, 0, 'down'), delay: roundId === s.roundId ? 0 : k * 26 + i * 40})
          x += gap
        })
      }
      // 吃碰杠
      const scale = s.game === 'mahjong' ? .84 : .62
      let mx = own ? 0 : s.game === 'mahjong' ? x + .25 : 0
      const spans = seat.melds.map(m => m.cards.length * (w * scale + .02) + .35)
      if (own || s.game !== 'mahjong') mx = -spans.reduce((a, b) => a + b, 0) / 2
      seat.melds.forEach((m, k) => {
        const hidden = m.label.startsWith('暗杠')
        m.cards.forEach((card, j) => {
          const faceDown = hidden && (j === 0 || j === 3)
          const pose = at(angle, mx + (j + .5) * (w * scale + .02), flat * scale, own || s.game === 'mahjong' ? HALF - 1.3 : HALF - 4.6, faceDown ? 'down' : 'flat', 0, scale)
          out.push({id: card.id, card: faceDown ? null : card, pose, birth: seatHome(i), fx: 'meld'})
        })
        mx += spans[k]
      })
    })

    const rivers = (s.data as {rivers?: CardView[][]}).rivers
    if (rivers) {
      rivers.forEach((river, i) => river.forEach((card, k) => {
        const row = Math.floor(k / 6)
        out.push({id: card.id, card, pose: at(angleOf(i), (k % 6 - 2.5) * 1.04, flat, 3.84 + row * 1.4, 'flat'), birth: seatHome(i), fx: rel(i) === 0 ? 'slam' : 'land', by: i})
      }))
    } else if (s.game === 'doudizhu') {
      const last = lastPlayOf(s)
      if (last) {
        const cards = last.combo.cards
        const gap = Math.min(1.7, 15 / cards.length)
        // 牌始终正对自己，只把位置挪到出牌人那一侧。
        const home = new THREE.Vector3(0, 0, 3.2).applyAxisAngle(Y, angleOf(last.seat))
        cards.forEach((card, k) => out.push({
          id: card.id, card, delay: k * 22, birth: seatHome(last.seat), fx: 'land', by: last.seat,
          pose: at(0, home.x * 1.35 + (k - (cards.length - 1) / 2) * gap, flat + k * .03, home.z + 1, 'flat', 0, 2),
        }))
      }
      s.bottom.forEach((card, k) => {
        const hide = hideBottom || !card.label
        out.push({id: `bottom-${k}`, card: hide ? null : card, pose: at(0, (k - 1) * 2.2, flat, -HALF + 2, 'flat', 0, 1.35), birth: at(0, 0, 3, -6, 'stand')})
      })
    } else {
      const taken = new Set(s.seats.flatMap(seat => seat.melds.flatMap(m => m.cards.map(c => c.id))))
      const list = s.discard.filter(c => !taken.has(c.id)).slice(-27)
      const pend = (s.data as {pending?: {at: number; card: CardView} | null}).pending
      list.forEach((card, k) => {
        const row = Math.floor(k / 9)
        // 没人要的牌已离开 pending、轮次也交给了下家，出牌的是上一家。
        const from = pend?.card.id === card.id ? pend.at : (s.turn - 1 + count) % count
        // 字牌是纸牌：打出去时在空中转半圈再拍到桌上。
        out.push({id: card.id, card, pose: at(0, (k % 9 - 4) * 1.15, flat, -4 + row * 2.75, 'flat', 0, 1.08), birth: at(angleOf(from), 0, h / 2 + .6, HALF - 2, 'stand', Math.PI), fx: rel(from) === 0 ? 'slam' : 'land', by: from})
      })
    }
    return out
  }

  function lastPlayOf(s: GameState): {seat: number; combo: {type?: string; cards: CardView[]}} | null {
    return (s.data as {lastPlay?: {seat: number; combo: {type?: string; cards: CardView[]}} | null}).lastPlay ?? null
  }

  function paintHub(s: GameState, me: number, acting: number): void {
    hub.visible = s.game === 'mahjong'
    if (!hub.visible) return
    const g = hubG, S = 512, c = S / 2
    g.clearRect(0, 0, S, S)
    const lac = g.createRadialGradient(c, c * .75, 20, c, c, c)
    lac.addColorStop(0, '#2c100a')
    lac.addColorStop(1, '#100403')
    g.fillStyle = lac
    g.beginPath(); g.arc(c, c, c - 2, 0, TAU); g.fill()
    g.strokeStyle = '#e0b260'
    g.lineWidth = 6; g.beginPath(); g.arc(c, c, c - 16, 0, TAU); g.stroke()
    g.lineWidth = 2; g.beginPath(); g.arc(c, c, c - 28, 0, TAU); g.stroke()
    g.beginPath(); g.arc(c, c, c * .42, 0, TAU); g.stroke()
    g.textAlign = 'center'
    g.textBaseline = 'middle'
    for (let i = 0; i < 4; i++) {
      const on = acting === (me + i) % 4
      g.save()
      g.translate(c, c)
      g.rotate(-i * Math.PI / 2)
      if (on) {
        const lit = g.createRadialGradient(0, c * .7, 0, 0, c * .7, c * .5)
        lit.addColorStop(0, 'rgba(255,214,120,1)')
        lit.addColorStop(1, 'rgba(255,170,60,.65)')
        g.fillStyle = lit
        g.beginPath()
        g.arc(0, 0, c - 32, Math.PI / 2 - .5, Math.PI / 2 + .5)
        g.arc(0, 0, c * .45, Math.PI / 2 + .5, Math.PI / 2 - .5, true)
        g.closePath()
        g.fill()
      }
      g.fillStyle = on ? '#2a0d06' : '#e8cf9a'
      g.font = `900 66px ${SERIF}`
      g.fillText('东南西北'[(me + i) % 4], 0, c * .7)
      g.restore()
    }
    g.fillStyle = '#ffd98a'
    g.font = `900 108px ${SERIF}`
    g.fillText(String(s.deckCount), c, c - 10)
    g.fillStyle = 'rgba(232,207,154,.75)'
    g.font = `700 30px ${SERIF}`
    g.fillText('剩余', c, c + 62)
    hubTex.needsUpdate = true
  }

  function dress(next: CardGameId, count: number): void {
    if (next !== game) {
      const [tone, glow] = FELT[next]
      paintFelt(feltG, 1024, tone)
      feltTex.needsUpdate = true
      feltMat.sheenColor.set(tone).offsetHSL(0, -.05, .2)
      feltMat.emissiveIntensity = glow
    }
    seatCount = count
  }

  // ── 粒子与特效 ──
  const sparksOn = (): boolean => !lazy && tierAt < 4
  const rand = (lo: number, hi: number): number => lo + Math.random() * (hi - lo)

  function emit(o: Emit): void {
    if (!sparksOn()) return
    for (let i = 0; i < o.n; i++) {
      const k = spNext
      spNext = (spNext + 1) % SPARKS
      const a = Math.random() * TAU, el = rand(...o.el), v = rand(...o.speed), j = o.jitter ?? 0
      sp.pos.set([o.at.x + (Math.random() - .5) * j, o.at.y, o.at.z + (Math.random() - .5) * j], k * 3)
      sp.vel.set([Math.cos(a) * Math.cos(el) * v, Math.sin(el) * v, Math.sin(a) * Math.cos(el) * v], k * 3)
      const tint = rand(.75, 1.25)
      sp.tint.set([o.color[0] * tint, o.color[1] * tint, o.color[2] * tint], k * 3)
      sp.max[k] = sp.life[k] = rand(...o.life)
      sp.size0[k] = rand(...o.size)
      sp.grav[k] = o.gravity ?? 9
      sp.drag[k] = o.drag ?? 1.2
    }
    spAlive = SPARKS
    kick()
  }

  function stepSparks(dt: number): boolean {
    if (!spAlive) return false
    let alive = 0
    for (let k = 0; k < SPARKS; k++) {
      if (sp.life[k] <= 0) continue
      sp.life[k] -= dt
      if (sp.life[k] <= 0) { sp.size[k] = 0; sp.col[k * 4 + 3] = 0; continue }
      alive++
      const i = k * 3
      sp.vel[i + 1] -= sp.grav[k] * dt
      const drag = Math.exp(-sp.drag[k] * dt)
      sp.vel[i] *= drag; sp.vel[i + 1] *= drag; sp.vel[i + 2] *= drag
      sp.pos[i] += sp.vel[i] * dt; sp.pos[i + 1] += sp.vel[i + 1] * dt; sp.pos[i + 2] += sp.vel[i + 2] * dt
      const ground = Math.abs(sp.pos[i]) < HALF && Math.abs(sp.pos[i + 2]) < HALF ? .03 : FLOOR + .05
      if (sp.pos[i + 1] < ground && sp.vel[i + 1] < 0) { sp.pos[i + 1] = ground; sp.vel[i + 1] *= -.3; sp.vel[i] *= .6; sp.vel[i + 2] *= .6 }
      const t = sp.life[k] / sp.max[k]
      const twinkle = .7 + .3 * Math.sin(k * 12.9 + sp.life[k] * 30)
      const c = k * 4
      sp.col[c] = sp.tint[i]; sp.col[c + 1] = sp.tint[i + 1]; sp.col[c + 2] = sp.tint[i + 2]
      sp.col[c + 3] = Math.min(1, (1 - t) * 8) * Math.sqrt(t) * twinkle
      sp.size[k] = sp.size0[k] * (.4 + .6 * t)
    }
    spAlive = alive
    spPos.needsUpdate = spCol.needsUpdate = spSize.needsUpdate = true
    return alive > 0
  }

  function ring(where: THREE.Vector3, size: number, ms: number, color: number, power: number): void {
    if (!sparksOn()) return
    const r = rings[ringNext]
    ringNext = (ringNext + 1) % rings.length
    r.mesh.position.set(where.x, Math.max(.03, where.y - .2), where.z)
    r.mat.color.setHex(color)
    Object.assign(r, {start: performance.now(), ms, size, power})
    r.mesh.visible = true
  }

  function stepRings(now: number): boolean {
    let live = false
    for (const r of rings) {
      if (!r.mesh.visible) continue
      const t = (now - r.start) / r.ms
      if (t >= 1) { r.mesh.visible = false; continue }
      live = true
      const e = 1 - (1 - t) ** 3
      r.mesh.scale.setScalar(.2 + e * r.size)
      r.mat.opacity = (1 - t) ** 1.6 * r.power
    }
    return live
  }

  function flash(where: THREE.Vector3, power: number, color = 0xffb04a): void {
    if (!sparksOn()) return
    fxLight.position.set(where.x, where.y + 2.6, where.z)
    fxLight.color.setHex(color)
    fxLight.intensity = Math.max(fxLight.intensity, power)
  }

  let lastSlap = 0
  function land(piece: Piece): void {
    const p = piece.mesh.position
    if (piece.fx !== 'land' && !calm) piece.punch = 1
    if (piece.fx === 'meld') {
      emit({at: p, n: 14, speed: [2.5, 6], el: [.5, 1.4], color: [3.2, 2, .7], life: [.5, 1.1], size: [.12, .22], gravity: 7, drag: 1.4, jitter: .6})
      ring(p, 2.2, 600, 0xffc46a, .7)
    } else if (piece.fx === 'win') {
      emit({at: p, n: 12, speed: [1.5, 4.5], el: [.7, 1.5], color: [3.4, 2.3, .8], life: [.6, 1.2], size: [.1, .2], gravity: 4, drag: 1.2, jitter: .5})
      ring(p, 1.9, 520, 0xffd27a, .8)
      flash(p, 30)
    } else if (piece.fx === 'slam') {
      // 自己出的牌重重拍下：扬一圈尘、两道冲击波、镜头轻轻一沉。
      emit({at: p, n: 20, speed: [1.2, 3.4], el: [.05, .45], color: [1.1, .95, .75], life: [.4, .8], size: [.1, .2], gravity: 2, drag: 3.2, jitter: .7})
      emit({at: p, n: 8, speed: [2, 4], el: [.6, 1.3], color: [2.6, 1.8, .7], life: [.35, .6], size: [.08, .14], gravity: 6, drag: 1.6, jitter: .3})
      ring(p, 3.2, 700, 0xffe2b0, .6)
      ring(p, 1.5, 360, 0xfff6e0, .9)
      flash(p, 16, 0xffd8a0)
      shake = Math.max(shake, .07)
      punch = Math.max(punch, .5)
      // 揭牌、快进时一口气落好几张，只喊一声。
      const t = performance.now()
      if (t - lastSlap > 600) { lastSlap = t; comic.pop('slap', Math.random() < .5 ? '啪!' : '啪!!', p.clone()) }
    } else {
      emit({at: p, n: 10, speed: [.6, 1.8], el: [.05, .5], color: [.9, .8, .65], life: [.35, .7], size: [.1, .18], gravity: 2, drag: 3.5, jitter: .5})
      ring(p, 1.6, 420, 0xfff0d0, .32)
    }
  }

  /** 吃碰杠成形：一柱金光冲起、两圈冲击波、镜头一推；杠再加一把朱砂火星。 */
  function meldBurst(where: THREE.Vector3, gang: boolean, mine: boolean): void {
    emit({at: where, n: gang ? 110 : 60, speed: [5, 10.5], el: [1.15, 1.55], color: [3.4, 2.2, .75], life: [.7, 1.4], size: [.12, .24], gravity: 7, drag: .9, jitter: 1.4})
    if (gang) emit({at: where, n: 46, speed: [3, 8], el: [.2, 1.2], color: [3.6, .8, .35], life: [.5, 1.1], size: [.1, .2], gravity: 8, drag: 1.2, jitter: 1})
    ring(where, gang ? 7.5 : 4.6, 820, 0xffc46a, 1)
    ring(where, gang ? 3.6 : 2.4, 480, 0xfff0c0, .9)
    flash(where, gang ? 150 : 85)
    shake = Math.max(shake, gang ? .2 : mine ? .11 : .07)
    punch = Math.max(punch, gang ? 1 : .7)
  }

  function boom(where: THREE.Vector3, rocket: boolean): void {
    emit({at: where, n: rocket ? 240 : 180, speed: [4, 13], el: [-.1, 1.45], color: rocket ? [3.4, 1.1, 2.8] : [3.8, 1.3, .35], life: [.6, 1.6], size: [.12, .3], gravity: 9, drag: 1.1, jitter: 1})
    emit({at: where, n: 90, speed: [2, 7], el: [.6, 1.5], color: [3.4, 2.4, .9], life: [1, 1.9], size: [.1, .2], gravity: 5, drag: .9, jitter: 2})
    ring(where, 10, 950, 0xff7a3a, 1.2)
    ring(where, 5.5, 620, 0xffd37a, 1)
    flash(where, 260, 0xff8a3a)
    shake = Math.max(shake, .3)
  }

  /** 有人胡了：赢家那侧冲起一圈金光，镜头一推。 */
  function crown(where: THREE.Vector3): void {
    emit({at: where, n: 90, speed: [4, 9], el: [1, 1.55], color: [3.4, 2.3, .8], life: [.8, 1.6], size: [.12, .24], gravity: 6, drag: .9, jitter: 3})
    ring(where, 8, 1000, 0xffc46a, 1)
    flash(where, 120, 0xffc46a)
    punch = Math.max(punch, 1)
  }

  function celebrate(): void {
    const centre = new THREE.Vector3(0, .4, 0)
    streams.push({until: performance.now() + 1900, at: centre})
    ring(centre, 13, 1500, 0xffc46a, 1.1)
    ring(centre, 7, 900, 0xfff0c0, .8)
    flash(centre, 220, 0xffc46a)
  }

  function sigh(): void {
    emit({at: new THREE.Vector3(0, .3, 0), n: 70, speed: [.4, 1.6], el: [.8, 1.5], color: [.55, .66, 1.1], life: [1.6, 2.8], size: [.08, .16], gravity: -.35, drag: .7, jitter: 8})
  }

  // ── 镜头 ──
  /**
   * 两个机位：
   * - seat 第一视角：眼睛在自己座位上（坐高略抬，像探身看桌），能看清手边、牌河和对面三家；拖动只能小幅转头、低抬头，滚轮/双指微调视野。
   * - top 俯视：从自己这侧高处往下压，拉近看牌河；能小幅绕桌转和推拉。
   * view/aim 存的是相对当前机位基准的偏移，切机位时偏移归零，blend 在两个机位之间平滑飞过去。
   */
  const view = {az: 0, el: 0, zoom: 1}
  const aim = {az: 0, el: 0, zoom: 1}
  const par = {x: 0, y: 0, tx: 0, ty: 0}
  let mode: ViewMode = readView()
  let blend = mode === 'top' ? 1 : 0, blendAim = blend
  let rebuilding = false
  people.hideSelf(true)
  let seatFov = 56, seatPitch = -.45, topDist = 34, lanternLift = 0
  const SEAT_EYE = new THREE.Vector3(0, 16.5, 25.5)
  const TOP_EL = 1.3
  const TOP_FOV = 34
  const LIMIT = {
    seat: {az: .36, elLo: -.14, elHi: .2, zoomLo: .82, zoomHi: 1.12},
    top: {az: .6, elLo: -.32, elHi: .24, zoomLo: .62, zoomHi: 1.3},
  }
  let intro: {start: number; ms: number} | null = null
  let touched = 0, activeAt = 0
  const lookAt = new THREE.Vector3()
  const eyeA = new THREE.Vector3(), lookA = new THREE.Vector3(), eyeB = new THREE.Vector3(), lookB = new THREE.Vector3()
  const dirA = new THREE.Vector3()

  /** 第一视角机位：yaw 正值往左转头，pitch 负值低头。 */
  function seatRig(az: number, el: number): void {
    const yaw = -az, pitch = seatPitch - el
    dirA.set(-Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), -Math.cos(yaw) * Math.cos(pitch))
    eyeA.copy(SEAT_EYE)
    lookA.copy(eyeA).addScaledVector(dirA, 30)
  }
  /** 俯视机位：绕牌河中心的轨道。 */
  function topRig(az: number, el: number, zoom: number): void {
    const e = TOP_EL + el, dist = topDist * zoom
    lookB.set(0, 0, .35)
    eyeB.set(Math.sin(az) * Math.cos(e) * dist, Math.sin(e) * dist, Math.cos(az) * Math.cos(e) * dist).add(lookB)
  }

  function placeCamera(az: number, el: number, zoom: number, kick = 0): void {
    const b = blend * blend * (3 - 2 * blend)
    seatRig(b < 1 ? az : 0, b < 1 ? el : 0)
    topRig(b > 0 ? az : 0, b > 0 ? el : 0, b > 0 ? zoom : 1)
    camera.position.lerpVectors(eyeA, eyeB, b)
    // 换机位时往上划一道弧，像起身探头。
    camera.position.y += Math.sin(Math.PI * b) * 5
    lookAt.lerpVectors(lookA, lookB, b)
    const fov = (seatFov * (b < 1 ? zoom : 1)) * (1 - b) + TOP_FOV * b
    if (Math.abs(camera.fov - fov * (1 - kick)) > 1e-3) { camera.fov = fov * (1 - kick); camera.updateProjectionMatrix() }
    if (shake) camera.position.add(shakeBy.set(Math.random() - .5, Math.random() - .5, Math.random() - .5).multiplyScalar(shake * 1.6))
    camera.lookAt(lookAt)
    camera.updateMatrixWorld()
    vista.position.copy(camera.position)
  }

  /** 俯视取景装到多远：斗地主远端还摆着三张底牌，麻将四家立牌与吃碰杠在 HALF - 1.3 外沿。 */
  let topFar = HALF - .4
  function syncLantern(): number {
    const lift = lanternLift + blend * 16
    pivot.position.y = LANTERN.y + 6 + lift
    cone.scale.y = (coneH + lift) / coneH
    cone.position.y = -6 - (coneH + lift) / 2
    return lift
  }

  /** 按画面比例算两个机位：第一视角横向要装下左右两家，竖着要从对家头顶装到自己手边的碰杠；俯视装满牌河与四家明牌。 */
  function fit(): void {
    camera.aspect = width / height
    camera.clearViewOffset()
    // 竖屏镜头里主灯笼会挡对家：吊高出画，光柱拉长接回桌面，光源留在原高度。
    lanternLift = camera.aspect < .9 ? 8 : 0
    syncLantern()
    const deg = THREE.MathUtils.degToRad
    seatFov = THREE.MathUtils.clamp(THREE.MathUtils.radToDeg(2 * Math.atan(Math.tan(deg(43)) / camera.aspect)), 50, 76)
    const half = deg(seatFov) / 2
    const head = Math.atan2(FLOOR + HEAD_TOP_M * PER_M + .8 - SEAT_EYE.y, SEAT_EYE.z + SEAT_R)
    const near = Math.atan2(-SEAT_EYE.y, SEAT_EYE.z - (HALF - 2.2))
    // 先保对家头顶留在画里，装不下时宁可切头也要看见自己手边。
    seatPitch = Math.min(head + deg(2.5) - half, near - deg(1.5) + half)
    const keep = shake
    shake = 0
    const corner = new THREE.Vector3()
    const tan = Math.tan(deg(TOP_FOV) / 2)
    camera.fov = TOP_FOV
    camera.updateProjectionMatrix()
    const side = HALF - .5
    const nearZ = HALF - .4
    const farZ = Math.max(topFar, HALF - .4)
    // 顶部留出对家座牌高度，防止俯视时对家座牌压住对家立牌。
    const topRoom = Math.min(.36, 156 / Math.max(1, height))
    const sideLim = camera.aspect < 1 ? .94 : .96
    for (let dist = 12; dist < 90; dist += .5) {
      topDist = dist
      topRig(0, 0, 1)
      camera.position.copy(eyeB)
      camera.lookAt(lookB)
      camera.updateMatrixWorld()
      const fits = [
        [-side, 1.4, -farZ], [side, 1.4, -farZ],
        [-side, 0, nearZ], [side, 0, nearZ],
      ].every(([x, y, z]) => {
        // 俯视装下四家牌河、立牌和吃碰杠明牌，顶部留出对家座牌空间。
        corner.set(x, y, z).project(camera)
        return Math.abs(corner.x) <= sideLim && corner.y >= -.95 && corner.y <= 1 - topRoom
      })
      if (fits || tan <= 0) break
    }
    shake = keep
  }

  function resetView(): void {
    aim.az = 0; aim.el = 0; aim.zoom = 1
  }

  function setView(next: ViewMode): void {
    if (next === mode) return
    mode = next
    blendAim = next === 'top' ? 1 : 0
    resetView()
    try { localStorage.setItem(VIEW_KEY, next) } catch { /* 隐私模式 */ }
    if (calm || lazy) { blend = blendAim; view.az = view.el = 0; view.zoom = 1 }
    syncLantern()
    touch()
  }

  const clamp = THREE.MathUtils.clamp
  function touch(): void {
    touched = activeAt = performance.now()
    intro = null
    kick()
  }

  const pointers = new Map<number, {x: number; y: number}>()
  let pinch = 0
  const ndc = new THREE.Vector2(9, 9)
  let hoverDirty = false
  let hovered: THREE.Object3D | null = null
  const ray = new THREE.Raycaster()
  const spread = (): number => {
    const [a, b] = [...pointers.values()]
    return Math.hypot(a.x - b.x, a.y - b.y)
  }
  const onDown = (e: PointerEvent): void => {
    if (e.pointerType === 'mouse' && e.button !== 0) return
    canvas.setPointerCapture(e.pointerId)
    pointers.set(e.pointerId, {x: e.clientX, y: e.clientY})
    pinch = pointers.size === 2 ? spread() : 0
    canvas.style.cursor = 'grabbing'
    touch()
  }
  const onMove = (e: PointerEvent): void => {
    const p = pointers.get(e.pointerId)
    if (!p) {
      if (e.pointerType !== 'mouse' || !width) return
      const box = canvas.getBoundingClientRect()
      if (!box.width || !box.height) return
      const x = (e.clientX - box.left) / box.width, y = (e.clientY - box.top) / box.height
      if (!lazy) { par.tx = (x - .5) * 2; par.ty = (y - .5) * 2 }
      ndc.set(x * 2 - 1, 1 - y * 2)
      hoverDirty = true
      kick()
      return
    }
    const dx = e.clientX - p.x, dy = e.clientY - p.y
    p.x = e.clientX; p.y = e.clientY
    const lim = LIMIT[mode]
    if (pointers.size === 1) {
      // 第一视角只是坐着转头：拖得再猛也只转一小角。
      const gain = mode === 'seat' ? .6 : 1
      aim.az = clamp(aim.az - dx * .0055 * gain, -lim.az, lim.az)
      aim.el = clamp(aim.el + dy * .0045 * gain, lim.elLo, lim.elHi)
    } else if (pointers.size === 2) {
      const d = spread()
      if (pinch && d) aim.zoom = clamp(aim.zoom * pinch / d, lim.zoomLo, lim.zoomHi)
      pinch = d
    }
    touch()
  }
  const onUp = (e: PointerEvent): void => {
    pointers.delete(e.pointerId)
    pinch = pointers.size === 2 ? spread() : 0
    if (!pointers.size) canvas.style.cursor = 'grab'
  }
  const onLeave = (): void => { par.tx = par.ty = 0; ndc.set(9, 9); hoverDirty = true; kick() }
  const onWheel = (e: WheelEvent): void => {
    e.preventDefault()
    aim.zoom = clamp(aim.zoom * Math.exp(e.deltaY * .0011), LIMIT[mode].zoomLo, LIMIT[mode].zoomHi)
    touch()
  }
  const onDouble = (): void => { resetView(); touch() }
  canvas.addEventListener('pointerdown', onDown)
  canvas.addEventListener('pointermove', onMove)
  canvas.addEventListener('pointerup', onUp)
  canvas.addEventListener('pointercancel', onUp)
  canvas.addEventListener('lostpointercapture', onUp)
  canvas.addEventListener('pointerleave', onLeave)
  canvas.addEventListener('wheel', onWheel, {passive: false})
  canvas.addEventListener('dblclick', onDouble)

  /** 座位在画面上的位置给 HUD：.cd-felt 上的 --at-{bottom,right,top,left}-{x,y}。 */
  let anchorKey = '', anchorHost: HTMLElement | null = null
  const anchorPt = new THREE.Vector3()
  function anchors(): void {
    const host = canvas.parentElement
    if (!host || !width || !lastState) return
    comic.mount(host, width, height)
    // 第一视角座牌挂在人物头顶；俯视贴桌边。CSS 按 data-view 换摆法。
    const seated = blend < .5
    const shown = seated ? 'seat' : 'top'
    if (host.dataset.view !== shown) host.dataset.view = shown
    const {angles, places} = seatsOf(lastState.s.seats.length)
    const n = lastState.s.seats.length
    const vars: [string, string][] = []
    places.forEach((place, r) => {
      if (seated && r) people.anchorOf((lastState!.me + r) % n, anchorPt, .3)
      // 俯视时左右两家的座牌沿桌沿外侧靠中段停靠，避开牌河和顶部对家。
      else anchorPt.set(place === 'left' || place === 'right' ? Math.sign(Math.sin(angles[r])) * HALF * .22 : 0, .6, HALF + RIM * .85).applyAxisAngle(Y, angles[r])
      anchorPt.project(camera)
      vars.push([`--at-${place}-x`, `${Math.round((anchorPt.x + 1) / 2 * width)}px`], [`--at-${place}-y`, `${Math.round((1 - anchorPt.y) / 2 * height)}px`])
    })
    const key = vars.map(v => v[1]).join()
    if (key === anchorKey && host === anchorHost) return
    anchorKey = key
    anchorHost = host
    for (const [name, value] of vars) host.style.setProperty(name, value)
  }

  // ── 画质 ──
  let composer: EffectComposer | null = null
  const passes: {dispose(): void}[] = []
  function post(): EffectComposer {
    if (composer) return composer
    composer = new EffectComposer(renderer, new THREE.WebGLRenderTarget(1, 1, {type: THREE.HalfFloatType, samples: 4}))
    composer.setPixelRatio(renderer.getPixelRatio())
    composer.setSize(width, height)
    const bloom = new UnrealBloomPass(new THREE.Vector2(width, height), .36, .5, .9)
    const out = new OutputPass()
    const base = new RenderPass(scene, camera)
    passes.push(base, bloom, out)
    composer.addPass(base)
    composer.addPass(bloom)
    composer.addPass(out)
    return composer
  }

  function sizeUniforms(): void {
    const px = renderer.getDrawingBufferSize(new THREE.Vector2()).y / (2 * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)))
    ambientUniforms.uPx.value = sparkUniforms.uPx.value = px
  }

  function setTier(next: number): void {
    tierAt = next
    tier = TIERS[next]
    const ratio = Math.min(Math.max(1, devicePixelRatio || 1), tier.ratio)
    renderer.setPixelRatio(ratio)
    if (width) {
      renderer.setSize(width, height, false)
      composer?.setPixelRatio(ratio)
      composer?.setSize(width, height)
    }
    // 降到不带辉光的档就把后期链整条释放，省下两张半精度渲染目标。
    if (!tier.bloom && composer) {
      for (const pass of passes) pass.dispose()
      passes.length = 0
      composer.dispose()
      composer = null
    }
    spot.castShadow = tier.shadow > 0
    if (tier.shadow && spot.shadow.mapSize.x !== tier.shadow) {
      spot.shadow.mapSize.set(tier.shadow, tier.shadow)
      spot.shadow.map?.dispose()
      spot.shadow.map = null
    }
    ambient.visible = tier.fx && !lazy
    sizeUniforms()
  }

  /** 掉帧检测：按「实际间隔 / 目标间隔」累计，怠速降帧和刚醒的那一帧不会被当成卡顿。 */
  let frames = 0, spent = 0, warm = 0, lastFps = 0
  function watch(gap: number, fps: number): void {
    if (locked || lazy || gap > 250) return
    if (fps !== lastFps) { lastFps = fps; return }
    if (warm < 45) { warm++; return }
    frames++
    spent += gap * fps / 1000
    if (frames < 100) return
    const slow = spent / frames > 1.45
    frames = spent = 0
    if (slow && tierAt < TIERS.length - 1) { warm = 0; setTier(tierAt + 1) }
  }

  // ── 每帧 ──
  function step(now: number, dt: number): boolean {
    let moving = false
    const t = now / 1000

    if (blocksDirty) { blocks = [...pieces.values()].filter(p => p.up).map(p => p.mesh.children[0]); blocksDirty = false }
    if (hoverDirty) {
      hoverDirty = false
      ray.setFromCamera(ndc, camera)
      hovered = pointers.size ? null : ray.intersectObjects(blocks, false)[0]?.object ?? null
    }
    const trails = sparksOn() && tier.fx
    for (const piece of pieces.values()) {
      if (apply(piece, now)) {
        moving = true
        // 飞行拖尾：自己出的牌、吃碰杠、赢家摊牌才拖，别人的普通出牌保持干净。
        if (trails && piece.fx && piece.fx !== 'land' && now > piece.start && Math.random() < dt * 50) {
          const gold = piece.fx === 'slam' ? [1.7, 1.35, .9] as const : [3, 2, .7] as const
          emit({at: piece.mesh.position, n: 1, speed: [.1, .5], el: [-1, 1.5], color: [...gold], life: [.25, .5], size: [.08, .16], gravity: -.6, drag: 3, jitter: .35})
        }
      } else if (!piece.landed) { piece.landed = true; if (piece.fx) land(piece) }
      if (piece.punch) {
        piece.punch = Math.max(0, piece.punch - dt * 4.5)
        piece.mesh.scale.multiplyScalar(1 + Math.sin(piece.punch * Math.PI) * .16)
        moving = true
      }
      const want = piece.mesh.children[0] === hovered ? 1 : 0
      if (piece.hover !== want) {
        piece.hover += (want - piece.hover) * (1 - Math.exp(-dt * 16))
        if (Math.abs(piece.hover - want) < .01) piece.hover = want
        moving = true
      }
      if (piece.hover) {
        piece.mesh.position.y += piece.hover * .5
        piece.mesh.scale.multiplyScalar(1 + piece.hover * .07)
      }
    }

    // 镜头：开局从俯视飞落到座位上（入座）；平时偏移和机位都缓动追目标。
    if (intro) {
      if (!intro.start) intro.start = now
      const k = Math.min(1, (now - intro.start) / intro.ms)
      blend = 1 - (k < .5 ? 4 * k ** 3 : 1 - (-2 * k + 2) ** 3 / 2) * (1 - blendAim)
      if (k >= 1) { intro = null; blend = blendAim }
      moving = true
    } else {
      if (!pointers.size && now - touched > 15000 && (aim.az || aim.el || aim.zoom !== 1)) resetView()
      const dB = blendAim - blend
      if (Math.abs(dB) > 1e-3) { blend += dB * (1 - Math.exp(-dt * 4.2)); moving = true } else blend = blendAim
    }
    const ck = 1 - Math.exp(-dt * 7)
    for (const key of ['az', 'el', 'zoom'] as const) {
      const d = aim[key] - view[key]
      if (Math.abs(d) > 1e-4) { view[key] += d * ck; moving = true } else view[key] = aim[key]
    }
    const pk = 1 - Math.exp(-dt * 3.5)
    par.x += (par.tx - par.x) * pk
    par.y += (par.ty - par.y) * pk
    if (Math.abs(par.tx - par.x) + Math.abs(par.ty - par.y) > .002) moving = true
    // 减少动态效果：特效照放，镜头不晃不推。
    if (calm) shake = punch = 0
    if (shake) { shake *= Math.exp(-dt * 6); if (shake < .004) shake = 0; else moving = true }
    if (punch) { punch *= Math.exp(-dt * 5); if (punch < .004) punch = 0; else moving = true }
    people.hideSelf(true)
    const lift = syncLantern()
    if (people.step(now, dt, calm || lazy)) moving = true
    placeCamera(view.az - par.x * .03, view.el + par.y * .02, view.zoom, punch * .06)

    // 光与氛围
    if (!lazy) {
      pivot.rotation.z = Math.sin(t * .63) * .02
      pivot.rotation.x = Math.sin(t * .41 + 1) * .015
      const flicker = 1 + .035 * Math.sin(t * 13.1) * Math.sin(t * 7.7) + .02 * Math.sin(t * 2.3)
      spot.intensity = SPOT * flicker
      lanternMat.emissiveIntensity = 1.5 * flicker
      lantern.getWorldPosition(spot.position)
      spot.position.y -= 1.4 + lift
      vistaUniforms.uTime.value = beamUniforms.uTime.value = moonUniforms.uTime.value = ambientUniforms.uTime.value = turnUniforms.uTime.value = t
      gem.rotation.y = t * 1.6
    }
    const tk = 1 - Math.exp(-dt * 6)
    let dA = turnAim - turnAngle
    if (Math.abs(dA) > 1e-3) { turnAngle += dA * tk; moving = true } else turnAngle = turnAim
    turnGroup.rotation.y = turnAngle
    dA = turnOn - turnMix
    if (Math.abs(dA) > 1e-3) { turnMix += dA * tk; moving = true } else turnMix = turnOn
    if (turnFlash) { turnFlash = Math.max(0, turnFlash - dt * 1.4); moving = true }
    turnUniforms.uOn.value = .6 * turnMix * (1 + turnFlash)
    // 灯挂在座位那侧桌沿上方，照亮桌沿和座位，不把近处的弃牌照成白板。
    turnLight.position.set(Math.sin(turnAngle) * 10.5, 4.8, Math.cos(turnAngle) * 10.5)
    turnLight.intensity = 14 * turnMix * (1 + turnFlash)
    if (gem.visible) gem.position.set(focusAt.x, focusAt.y + 1.25 + (lazy ? 0 : Math.sin(t * 2.2) * .12), focusAt.z)
    if (focusGlow.visible && !lazy) (focusGlow.material as THREE.MeshBasicMaterial).opacity = .62 + .26 * Math.sin(t * 3.1)

    // 事件
    for (let i = later.length - 1; i >= 0; i--) if (now >= later[i].at) { const job = later[i]; later.splice(i, 1); job.run() }
    for (let i = streams.length - 1; i >= 0; i--) {
      const s = streams[i]
      if (now > s.until) { streams.splice(i, 1); continue }
      emit({at: s.at, n: Math.ceil(240 * dt), speed: [7, 12.5], el: [1.25, 1.52], color: [3.4, 2.2, .8], life: [1.2, 2.3], size: [.14, .26], gravity: 8, drag: .55, jitter: 1.6})
    }
    if (fxLight.intensity > .5) { fxLight.intensity *= Math.exp(-dt * 4.5); moving = true } else fxLight.intensity = 0
    if (stepSparks(dt)) moving = true
    if (stepRings(now)) moving = true
    return moving || later.length > 0 || streams.length > 0
  }

  function draw(): void {
    if (tier.bloom) post().render()
    else renderer.render(scene, camera)
    anchors()
  }

  // 帧由主循环经 playModules 驱动（IDOK-930）；wanted 表示下一帧需要再画。
  let wanted = false, lastDraw = 0, onScreen = true
  function frame(now: number): void {
    wanted = false
    if (disposed || !canvas.isConnected || document.hidden || !onScreen || !width) return
    // 静止 9 秒后只留灯笼呼吸和浮尘，手机降到 15 帧省电。
    const fps = now - activeAt > 9000 ? Math.min(small ? 15 : 30, tier.fps) : tier.fps
    if (lastDraw && now - lastDraw < 1000 / fps - 2) { wanted = true; return }
    const gap = lastDraw ? now - lastDraw : 16
    lastDraw = now
    const moving = step(now, Math.min(.1, gap / 1000))
    if (moving) activeAt = now
    draw()
    watch(gap, fps)
    if (!lazy || moving) wanted = true
  }
  function kick(): void { if (!disposed) wanted = true }
  const seen = new IntersectionObserver(entries => {
    onScreen = entries.at(-1)?.isIntersecting ?? true
    if (onScreen) kick()
  })
  seen.observe(canvas)
  // 切后台时手指/鼠标可能抬起却收不到 pointerup，回来别卡在拖拽态。
  const onVisible = (): void => {
    if (!document.hidden) { kick(); return }
    pointers.clear()
    pinch = 0
    canvas.style.cursor = 'grab'
  }
  document.addEventListener('visibilitychange', onVisible)

  function update(s: GameState, me: number, hideBottom: boolean): void {
    lastState = {s, me, hideBottom}
    const now = performance.now()
    const fresh = game !== s.game || roundId !== s.roundId
    if (game !== s.game || seatCount !== s.seats.length) dress(s.game, s.seats.length)
    if (fresh) {
      for (const id of [...pieces.keys()]) drop(id)
      // 上一局排队的金光、鞭炮和镜头震动不带进新局。
      later.length = streams.length = 0
      shake = punch = 0
      lastMelds = []
      hadResult = false
      game = s.game
      if (primed) resetView()
      people.reset()
      comic.clear()
    }
    const angles = seatsOf(s.seats.length).angles
    const far = s.game === 'doudizhu' ? HALF - .2 : HALF - .4
    if (far !== topFar) { topFar = far; if (width && height) fit() }
    people.setSeats(s.seats.map((seat, i) => ({name: seat.name.replace('（庄）', ''), angle: angles[(i - me + s.seats.length) % s.seats.length], self: i === me})))
    const wants = new Map<string, Want>()
    // 同一张牌只摆一次，吃碰杠优先于牌河。
    for (const want of layout(s, me, hideBottom)) if (!wants.has(want.id)) wants.set(want.id, want)
    roundId = s.roundId
    const live = primed && !fresh
    /** 这一轮谁打出了新牌（每人只算第一张，斗地主一手多张算一次）。 */
    const threw = new Map<number, Want>()
    const gone = [...pieces.keys()].filter(id => !wants.has(id))
    for (const want of wants.values()) {
      const faceId = want.card ? `${want.card.suit}:${want.card.rank}:${want.card.label}` : ''
      let piece = pieces.get(want.id)
      if (piece && piece.face !== faceId) { drop(want.id); piece = undefined }
      if (!piece) {
        const mesh = build(s.game, want.card)
        scene.add(mesh)
        const from = want.birth ?? want.pose
        piece = {mesh, face: faceId, up: !!want.card, from, to: want.pose, start: now + (want.delay ?? 0), ms: 420, lift: 1.6, fx: live ? want.fx : undefined, landed: false, hover: 0, punch: 0}
        pieces.set(want.id, piece)
        if (live && want.by !== undefined && !threw.has(want.by)) threw.set(want.by, want)
        blocksDirty = true
        apply(piece, now)
      } else if (piece.to.pos.distanceToSquared(want.pose.pos) > 1e-4 || Math.abs(piece.to.quat.dot(want.pose.quat)) < .9999) {
        const base = {pos: piece.mesh.position.clone(), quat: piece.mesh.quaternion.clone(), scale: piece.mesh.scale.x}
        base.pos.y -= piece.hover * .5
        Object.assign(piece, {from: base, to: want.pose, start: now, ms: 260, lift: base.pos.distanceTo(want.pose.pos) > 3 ? 1.2 : 0, landed: true})
      }
      if (calm) piece.ms = 0
    }
    for (const id of gone) drop(id)
    for (const [by, want] of threw) {
      people.act(by, 'discard')
      // 别人打牌像真人一样喊出牌名；自己的那张落桌时拍出「啪！」。
      if (by !== me && want.card && s.game !== 'doudizhu') {
        const card = want.card
        // 泡泡浮在出牌人胸前、桌沿上方，不压头顶的座牌。
        const angle = angles[(by - me + s.seats.length) % s.seats.length]
        // 气泡挂在出牌人脸的右侧（从自己看过去），不挡对家的脸。
        const mouth = new THREE.Vector3(Math.sin(angle) * (HALF + 2.5) - Math.cos(angle) * 5.5, 9.5, Math.cos(angle) * (HALF + 2.5) + Math.sin(angle) * 5.5)
        later.push({at: now + 180, run: () => comic.pop('call', `${card.label}！`, mouth)})
      }
    }

    // 最近一手：桌面金光 + 悬浮宝石
    const [w, h] = DIM[s.game]
    let focus: Want[] = []
    const last = lastPlayOf(s)
    if (s.game === 'doudizhu') focus = (last?.combo.cards ?? []).flatMap(c => wants.get(c.id) ?? [])
    else {
      const pending = (s.data as {pending?: {card?: CardView} | null}).pending
      const card = pending?.card ?? s.discard.at(-1)
      const want = card && wants.get(card.id)
      if (want) focus = [want]
    }
    const showFocus = focus.length > 0 && !s.result
    focusGlow.visible = gem.visible = showFocus
    if (showFocus) {
      focusAt.set(0, 0, 0)
      let minX = Infinity, maxX = -Infinity
      for (const f of focus) { focusAt.add(f.pose.pos); minX = Math.min(minX, f.pose.pos.x); maxX = Math.max(maxX, f.pose.pos.x) }
      focusAt.divideScalar(focus.length)
      const scale = focus[0].pose.scale
      const yaw = new THREE.Euler().setFromQuaternion(focus[0].pose.quat, 'YXZ').y
      focusGlow.position.set(focusAt.x, .012, focusAt.z)
      focusGlow.rotation.y = s.game === 'doudizhu' ? 0 : yaw
      focusGlow.scale.set((maxX - minX) + w * scale * 2, 1, h * scale * 1.8)
    }

    // 轮到谁
    const claim = (s.data as {claimSeat?: number}).claimSeat
    const acting = s.result ? -1 : s.phase === 'claim' ? claim ?? -1 : s.turn
    turnOn = acting >= 0 ? 1 : 0
    if (acting >= 0) {
      const target = seatsOf(s.seats.length).angles[(acting - me + s.seats.length) % s.seats.length]
      turnAim += Math.atan2(Math.sin(target - turnAim), Math.cos(target - turnAim))
      if (!primed) turnAngle = turnAim
      if (live && acting === me && lastActing !== me) turnFlash = 1
    }
    // 轮到谁谁伸手摸牌；大家都看着他，结算时看赢家。
    if (live && acting >= 0 && acting !== lastActing && s.phase !== 'claim' && s.game !== 'doudizhu') people.act(acting, 'draw')
    const winnerSeat = s.result ? (s.data as {winner?: number}).winner ?? -1 : -1
    people.focus(acting, acting >= 0 ? acting : winnerSeat)
    lastActing = acting

    // 大场面：炸弹、王炸、胡牌
    const playKey = last ? last.combo.cards.map(c => c.id).join() : ''
    if (live && playKey && playKey !== lastPlayKey && /bomb|rocket/.test(last?.combo.type ?? '')) {
      const where = focusAt.clone().setY(.6)
      const rocket = last?.combo.type === 'rocket'
      // 最后一手炸完直接结算：只放炸的特效，爆字让给终局的「赢!!/输了…」。
      later.push({at: now + 400, run: () => { boom(where, rocket); if (!s.result) comic.pop(rocket ? 'rocket' : 'bomb', rocket ? '王炸!!!' : '炸!!', where) }})
    }
    lastPlayKey = playKey
    s.seats.forEach((seat, i) => {
      const before = lastMelds[i] ?? []
      const m = seat.melds.find((g, k) => g.cards.length !== (before[k] ?? 0))
      if (!live || !m) return
      const spots = m.cards.flatMap(c => wants.get(c.id)?.pose.pos ?? [])
      if (!spots.length) return
      const where = spots.reduce((a, b) => a.add(b), new THREE.Vector3()).divideScalar(spots.length).setY(.5)
      const gang = m.cards.length >= 4
      people.act(i, gang ? 'gang' : 'meld')
      // 麻将写「碰 …」「暗杠 …」，字牌写「… （碰）」。
      const kind = /（(.+?)）/.exec(m.label)?.[1] ?? m.label.trim().split(/\s/)[0]
      const pow: [Pow, string] = gang || kind.includes('杠') ? ['kong', '杠!!'] : kind === '吃' ? ['chi', '吃!'] : ['pon', `${kind || '碰'}!`]
      later.push({at: now + 440, run: () => { meldBurst(where, gang, i === me); comic.pop(pow[0], pow[1], where) }})
    })
    lastMelds = s.seats.map(seat => seat.melds.map(g => g.cards.length))
    if (live && s.result && !hadResult) {
      const mine = s.result.deltas?.[me] ?? s.result.delta
      const winner = (s.data as {winner?: number}).winner ?? -1
      if (winner >= 0) {
        const angle = seatsOf(s.seats.length).angles[(winner - me + s.seats.length) % s.seats.length]
        const where = new THREE.Vector3(Math.sin(angle) * (HALF - 2), .6, Math.cos(angle) * (HALF - 2))
        later.push({at: now + 120, run: () => crown(where)})
      }
      later.push({at: now + 260, run: () => { if (mine > 0) celebrate(); else if (mine < 0) sigh() }})
      // 赢家蹦起来振臂，输钱的拍脑门趴桌。
      s.seats.forEach((_, i) => {
        const d = s.result!.deltas?.[i] ?? (i === me ? mine : 0)
        if (i === winner || (winner < 0 && d > 0)) people.act(i, 'win')
        else if (d < 0) people.act(i, 'lose')
      })
      const title = s.result.title
      const pow: [Pow, string] | null = /自摸/.test(title) ? ['win', '自摸!!'] : /胡/.test(title) ? ['win', '胡!!']
        : mine > 0 ? ['win', '赢!!'] : mine < 0 ? ['lose', '输了…'] : /荒庄/.test(title) ? ['lose', '荒庄…'] : null
      // 先爆字，结算面板 1.1s 后才亮（anim.result），两者交叉淡出淡入。
      if (pow) later.push({at: now + 140, run: () => comic.pop(pow[0], pow[1], null)})
    }
    hadResult = !!s.result

    paintHub(s, me, acting)
    if (!primed && !rebuilding && !lazy && !calm && mode === 'seat') {
      intro = {start: 0, ms: introShown ? 1300 : 2600}
      blend = 1
      introShown = true
    }
    primed = true
    activeAt = now
    anchors()
    kick()
  }

  function resize(w: number, h: number): void {
    if (!(w > 0 && h > 0)) return
    if (w !== width || h !== height) {
      width = w; height = h
      renderer.setSize(w, h, false)
      composer?.setSize(w, h)
      fit()
      sizeUniforms()
      anchorKey = ''
    }
    kick()
  }

  function finish(): void {
    for (const piece of pieces.values()) piece.ms = 0
    intro = null
    kick()
  }

  const api: Table3D = {
    canvas, update, resize, finish,
    redrawFaces() {
      for (const mat of faceMats.values()) { mat.map?.dispose(); mat.dispose() }
      faceMats.clear()
      for (const id of [...pieces.keys()]) drop(id)
      if (lastState) {
        // 重画牌面不算新出牌，不放特效，也不重置镜头过渡。
        primed = false
        rebuilding = true
        const keep = intro
        try {
          update(lastState.s, lastState.me, lastState.hideBottom)
          finish()
        } finally {
          rebuilding = false
          intro = keep
        }
      }
    },
    setView,
    view: () => mode,
    busy: () => [...pieces.values()].filter(p => performance.now() < p.start + p.ms).length,
    dispose() { playModules.exit(cardsTableModule) },
  }
  function teardown(): void {
    disposed = true
    later.length = streams.length = 0
    people.dispose()
    comic.dispose()
    wanted = false
    seen.disconnect()
    document.removeEventListener('visibilitychange', onVisible)
    canvas.removeEventListener('pointerdown', onDown)
    canvas.removeEventListener('pointermove', onMove)
    canvas.removeEventListener('pointerup', onUp)
    canvas.removeEventListener('pointercancel', onUp)
    canvas.removeEventListener('lostpointercapture', onUp)
    canvas.removeEventListener('pointerleave', onLeave)
    canvas.removeEventListener('wheel', onWheel)
    canvas.removeEventListener('dblclick', onDouble)
    for (const mat of faceMats.values()) { mat.map?.dispose(); mat.dispose() }
    for (const item of owned) item.dispose()
    for (const pass of passes) pass.dispose()
    composer?.dispose()
    pieces.clear()
    renderer.dispose()
    renderer.forceContextLoss()
    canvas.remove()
  }
  const cardsTableModule: PlayModule = {
    name: 'cards-table',
    group: 'cards',
    runsWhileCityPaused: true,
    resources: {owner: 'module', renderer: 'own'},
    update() { if (wanted) frame(performance.now()) },
    dispose: teardown,
  }
  playModules.enter(cardsTableModule, undefined)
  return api
}
