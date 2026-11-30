/**
 * 桂林 10.5m 纯电城市公交「网上桂林 · 山水印」—— 模块级共享几何体（IDOK-639 M2）。
 *
 * 坐标：+Z 车头，+Y 上，-X 右侧（路沿/车门侧），+X 左侧（驾驶侧），y=0 轮胎接地面。
 * 全部几何体首次 createBusModel 时惰性构建一次，供全城 15 辆车共享；单车 dispose 不得释放。
 *
 * 分层（无对数深度缓冲，near 可达 0.04；LOD1 远至 125m）：外观尽量不做共面叠层——
 * 玻璃只铺在立柱之间、灯罩/LED 暗框做成凸出 10–12mm 的盒体，镜片再前出 6mm；
 * 仅贴花与 LED 面板（材质自带 polygonOffset）贴面 4–6mm。
 */
import * as THREE from 'three'
import {
  GeoBuilder,
  SKIP_NX,
  SKIP_NY,
  SKIP_NZ,
  SKIP_PX,
  SKIP_PY,
  SKIP_PZ,
  inFrame,
  insetPolygon,
  pathArc,
  pathLine,
  roundedLoop,
  xf,
  type PathPt,
  type Profile,
} from './geometry-kit.ts'
import { DECAL, atlasUv } from './decals.ts'
import { LED_RECT, ledUv } from './led-display.ts'
import { LIVERY_Y0, LIVERY_Y1 } from './livery.ts'
import { BUS_FLOOR_Y, BUS_SEATS, type BusAccent } from './types.ts'

type P2 = [number, number]
type Span = readonly [number, number]

// ---------------------------------------------------------------------------
// 主尺寸
// ---------------------------------------------------------------------------

export const HL = 5.25
export const HW = 1.25
const CR = 0.22
const ZC = HL - CR
const XC = HW - CR
const XIN = 1.17
const ZIN = 5.17
const XF = 1.254
const XG = 1.258
/** 护轮胶条（浮出 12mm，远距离也不与涂装争深度）。 */
const XR = 1.262
/** 灯罩盒前出量与镜片前出量。 */
const LAMP_BOX = 0.01
const LENS = 0.016

const SKIRT = 0.28
const SKIRT_TOP = 0.58
const SILL = 1.2
const SILL_LOW = 1.05
const WIN_TOP = 2.48
const WS_TOP = 2.4
const EAVE = 2.72
const ROOF = 2.88
const ROOF_R = 0.16
const CEIL_SIDE = 2.7
const CEIL_MID = 2.82
const FLOOR = BUS_FLOOR_Y
const STEP_Y = 0.52
const PLAT_Y = 0.62
const STEP_Z0 = -1.75
const STEP_Z1 = -1.46
const DOOR_TOP = 2.42
const DOOR_STEP = 0.3
/** 推拉窗横框：M2 实机精修上移 0.21m 贴近窗顶梁（窗顶 2.48、顶釉 2.44），不再横切窗景上部。 */
const TRANSOM_Y = 2.31

export const FRONT_AXLE_Z = 2.38
export const REAR_AXLE_Z = -2.6
export const TRACK_X = 1.04
export const WHEEL_R = 0.48
const ARCH_R = 0.56
const ARCH_Y = 0.48
const ARCH_PHI = Math.asin((ARCH_Y - SKIRT) / ARCH_R)

export const FRONT_DOOR: Span = [3.04, 4.06]
export const REAR_DOOR: Span = [-1.4, -0.3]
export const DOOR_PIVOT_X = -1.2
export const DOOR_MAX_ANGLE = (88 * Math.PI) / 180

export interface DoorLeafSpec {
  readonly door: 'front' | 'rear'
  readonly pivotZ: number
  /** 门扇自铰链沿 dir·Z 延伸；开门 rotation.y = dir·θ 向车内摆。 */
  readonly dir: 1 | -1
  readonly len: number
}

export const DOOR_LEAVES: readonly DoorLeafSpec[] = [
  { door: 'front', pivotZ: 3.08, dir: 1, len: 0.47 },
  { door: 'front', pivotZ: 4.02, dir: -1, len: 0.47 },
  { door: 'rear', pivotZ: -1.34, dir: 1, len: 0.49 },
  { door: 'rear', pivotZ: -0.36, dir: -1, len: 0.49 },
]

export const CARD_READER_POS = new THREE.Vector3(-0.15, FLOOR + 0.95, 3.65)
export const CARD_READER_YAW = (-3 * Math.PI) / 4

/**
 * 顶部纵向扶手杆（M2 实机精修）：从走道边（|x| 0.52）外移到座位正上方 |x| 0.80——
 * 观景座眼点在 |x| 0.74，扶手杆、吊杆与吊环全部落在眼点外侧，六个座位抬头看前顶 / 中舱报站屏的视锥内零遮挡；
 * 前端收在前门导流隔板（z 2.98）之前，前顶报站屏正下方不再悬吊环。
 */
const RAIL_X = 0.8
const RAIL_Y = 2.33
const RAIL_Z0 = -4.3
const RAIL_Z1 = 2.9
/** 扶手杆吊杆挂到侧顶斜板上（侧顶斜板：x 1.17 → 0.66，y 2.70 → 2.79）。 */
const RAIL_CEIL_Y = CEIL_SIDE + ((XIN - RAIL_X) / (XIN - 0.66)) * (2.79 - CEIL_SIDE)
const RAIL_HANGERS: readonly number[] = [-4.2, -2.6, -1.0, 0.6, 2.2, 2.85]
/** 抬高座位（R3/L3 与后排侧座）头顶不挂吊环。 */
const LOOP_SKIP_Z: Span = [-3.72, -2.12]
/** 前排竖立柱贴墙（并入 z 1.32–1.38 窗立柱，距内墙 1.6cm）。 */
const WALL_POLE_X = 1.135
/** 后排平台走道边立柱。 */
const AISLE_POLE_X = 0.52
/** 前门导流隔板走道侧端柱（外移 6cm，让出前顶报站屏视锥的近端）。 */
const GUARD_X1 = 0.66

// ---------------------------------------------------------------------------
// 配色（sRGB）
// ---------------------------------------------------------------------------

const COL = {
  paper: 0xf2ede2,
  roof: 0xe6e1d5,
  ink: 0x1e3230,
  frit: 0x121918,
  visor: 0x0f1514,
  liner: 0x141817,
  rubber: 0x1c1f1f,
  sidewall: 0x262a2a,
  rim: 0xbfc3bf,
  rimDark: 0x8a8f8c,
  housing: 0x1a1f1f,
  lens: 0xe6ecee,
  reverse: 0xd9dfe0,
  mirrorArm: 0x22292a,
  mirrorFace: 0x8ea3a8,
  wiper: 0x151818,
  acPod: 0xdcd7cb,
  grille: 0x2a2f2f,
  wall: 0xe4dfd3,
  wallLow: 0xcfc8bb,
  kick: 0x2c5f6b,
  trim: 0xd6d0c3,
  ceiling: 0xeee9df,
  vent: 0x8d877c,
  floor: 0x8c8579,
  floorAisle: 0x978f82,
  wheelhouse: 0x6f695f,
  wheelhouseTop: 0x857f74,
  yellow: 0xe8b931,
  black: 0x1a1a1a,
  seatShell: 0x2c5f6b,
  linen: 0xcbbfa6,
  ochre: 0xc98e5a,
  stainless: 0xa9adab,
  stainlessDark: 0x8f9391,
  cavity: 0x0f1313,
  coin: 0xd8b25a,
  dash: 0x2a3132,
  dashTop: 0x1d2324,
  driverSeat: 0x353d3e,
  shirt: 0xa9c2d0,
  trousers: 0x2a3338,
  skin: 0xd9b08c,
  hair: 0x1d1a18,
  shoe: 0x161616,
  screenHousing: 0x1a1f20,
  bellBase: 0xe9e4d8,
  steel: 0xb8bcbb,
  /** 推拉窗横框：浅银哑光（走 interior 非金属材质，逆光下不再发黑）。 */
  transom: 0xc9cdca,
  mapLine: 0x2f6f62,
  mapDot: 0xb9412e,
} as const

const GLOW = {
  head: 0xfff4dc,
  drl: 0xeaf4ff,
  marker: 0xffa630,
  strip: 0xffe6bf,
  dash: 0x5fd3e0,
  ok: 0x5be37a,
  windowWarm: 0xffc985,
  led: 0xffb02e,
} as const

// ---------------------------------------------------------------------------
// 工具
// ---------------------------------------------------------------------------

function cornerPath(cx: number, cz: number, r: number, a0: number, a1: number, steps: number): PathPt[] {
  const out: PathPt[] = []
  pathArc(out, cx, cz, r, a0, a1, steps)
  return out
}

const CORNER_FR = (r: number) => cornerPath(-XC, ZC, r, Math.PI, Math.PI / 2, 6)
const CORNER_FL = (r: number) => cornerPath(XC, ZC, r, Math.PI / 2, 0, 6)
const CORNER_RL = (r: number) => cornerPath(XC, -ZC, r, 0, -Math.PI / 2, 6)
const CORNER_RR = (r: number) => cornerPath(-XC, -ZC, r, -Math.PI / 2, -Math.PI, 6)

function frontPath(r: number): PathPt[] {
  const out: PathPt[] = []
  pathArc(out, -XC, ZC, r, Math.PI, Math.PI / 2, 6)
  pathLine(out, -XC, ZC + r, XC, ZC + r)
  pathArc(out, XC, ZC, r, Math.PI / 2, 0, 6)
  return out
}

function rearPath(r: number): PathPt[] {
  const out: PathPt[] = []
  pathArc(out, XC, -ZC, r, 0, -Math.PI / 2, 6)
  pathLine(out, XC, -ZC - r, -XC, -ZC - r)
  pathArc(out, -XC, -ZC, r, -Math.PI / 2, -Math.PI, 6)
  return out
}

function vprof(y0: number, y1: number, out = 0): Profile {
  return [
    [out, y0],
    [out, y1],
  ]
}

function diskY(b: GeoBuilder, cx: number, y: number, cz: number, r: number, seg: number, facing = 1): void {
  const pts: P2[] = []
  for (let i = 0; i < seg; i++) {
    const a = (i / seg) * Math.PI * 2
    pts.push([cx + r * Math.cos(a), cz + r * Math.sin(a)])
  }
  b.polyY(y, pts, facing)
}

/** 绕 X 轴的圆筒面（车轮用）：inward = 法线朝轴心。 */
function tubeX(b: GeoBuilder, x0: number, x1: number, r: number, seg: number, inward: boolean): void {
  for (let i = 0; i < seg; i++) {
    const a0 = (i / seg) * Math.PI * 2
    const a1 = ((i + 1) / seg) * Math.PI * 2
    const am = (a0 + a1) * 0.5
    const s = inward ? -1 : 1
    b.quadFacing(
      x0, r * Math.cos(a0), r * Math.sin(a0),
      x0, r * Math.cos(a1), r * Math.sin(a1),
      x1, r * Math.cos(a1), r * Math.sin(a1),
      x1, r * Math.cos(a0), r * Math.sin(a0),
      0, s * Math.cos(am), s * Math.sin(am),
    )
  }
}

/** 绕 X 轴的环形盘面（法线 ±X）。 */
function ringX(b: GeoBuilder, x: number, r0: number, r1: number, seg: number, facing: number): void {
  for (let i = 0; i < seg; i++) {
    const a0 = (i / seg) * Math.PI * 2
    const a1 = ((i + 1) / seg) * Math.PI * 2
    b.quadFacing(
      x, r0 * Math.cos(a0), r0 * Math.sin(a0),
      x, r1 * Math.cos(a0), r1 * Math.sin(a0),
      x, r1 * Math.cos(a1), r1 * Math.sin(a1),
      x, r0 * Math.cos(a1), r0 * Math.sin(a1),
      facing, 0, 0,
    )
  }
}

const _ta = new THREE.Vector3()
const _tb = new THREE.Vector3()

/** 在坐标系 F 中画不锈钢管（两端点为 F 局部坐标）。 */
function rodIn(b: GeoBuilder, F: THREE.Matrix4, ax: number, ay: number, az: number, bx: number, by: number, bz: number, r: number): void {
  _ta.set(ax, ay, az).applyMatrix4(F)
  _tb.set(bx, by, bz).applyMatrix4(F)
  b.rod(_ta.x, _ta.y, _ta.z, _tb.x, _tb.y, _tb.z, r, 8)
}

function frame(x: number, y: number, z: number, rx = 0, ry = 0, rz = 0): THREE.Matrix4 {
  return new THREE.Matrix4().copy(xf(x, y, z, rx, ry, rz))
}

/** 侧裙板轮廓（含轮拱缺口）：[z, y]。 */
function liveryOutline(z0: number, z1: number, arches: readonly number[], topHi: number, stepZ: number | null): P2[] {
  const pts: P2[] = [[z0, SKIRT]]
  const dz = ARCH_R * Math.cos(ARCH_PHI)
  const a0 = Math.PI + ARCH_PHI
  const a1 = -ARCH_PHI
  const n = 16
  for (const zc of arches) {
    pts.push([zc - dz, SKIRT])
    for (let i = 1; i < n; i++) {
      const a = a0 + ((a1 - a0) * i) / n
      pts.push([zc + ARCH_R * Math.cos(a), ARCH_Y + ARCH_R * Math.sin(a)])
    }
    pts.push([zc + dz, SKIRT])
  }
  pts.push([z1, SKIRT])
  if (stepZ !== null && stepZ > z0 && stepZ < z1) {
    pts.push([z1, SILL_LOW], [stepZ, SILL_LOW], [stepZ, topHi], [z0, topHi])
  } else {
    pts.push([z1, topHi], [z0, topHi])
  }
  return pts
}

/** Sutherland–Hodgman：把 [z, y] 多边形裁到 zMin ≤ z ≤ zMax。 */
function clipZ(poly: readonly P2[], zMin: number, zMax: number): P2[] {
  const pass = (pts: readonly P2[], keep: (p: P2) => boolean, zCut: number): P2[] => {
    const out: P2[] = []
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i]
      const b = pts[(i + 1) % pts.length]
      const ia = keep(a)
      const ib = keep(b)
      if (ia) out.push(a)
      if (ia !== ib) {
        const t = (zCut - a[0]) / (b[0] - a[0])
        out.push([zCut, a[1] + (b[1] - a[1]) * t])
      }
    }
    return out
  }
  const r = pass(poly, p => p[0] >= zMin, zMin)
  return pass(r, p => p[0] <= zMax, zMax)
}

/** 黄黑斜纹警示带（x 平面）。 */
function hazardBandX(b: GeoBuilder, x: number, za: number, zb: number, y0: number, y1: number, facing: number, w = 0.06): void {
  const z0 = Math.min(za, zb)
  const z1 = Math.max(za, zb)
  const h = y1 - y0
  let k = 0
  for (let c = z0 - h - w; c < z1; c += w, k++) {
    const poly = clipZ(
      [
        [c, y0],
        [c + w, y0],
        [c + w + h, y1],
        [c + h, y1],
      ],
      z0,
      z1,
    )
    if (poly.length < 3) continue
    b.plain(k % 2 === 0 ? COL.yellow : COL.black).polyX(x, poly, facing)
  }
}

/** 黄黑分段踏步条（y 平面，沿 z 分段）。 */
function stepNosingY(b: GeoBuilder, y: number, x0: number, x1: number, za: number, zb: number, seg = 0.09): void {
  let k = 0
  for (let z = za; z < zb - 1e-4; z += seg, k++) {
    b.plain(k % 2 === 0 ? COL.yellow : COL.black).rectY(y, x0, x1, z, Math.min(zb, z + seg), 1)
  }
}

function stepNosingX(b: GeoBuilder, x: number, za: number, zb: number, y0: number, y1: number, facing: number, seg = 0.09): void {
  let k = 0
  for (let z = za; z < zb - 1e-4; z += seg, k++) {
    b.plain(k % 2 === 0 ? COL.yellow : COL.black).rectX(x, z, Math.min(zb, z + seg), y0, y1, facing)
  }
}

// ---------------------------------------------------------------------------
// 车窗布局
// ---------------------------------------------------------------------------

interface Ribbon {
  readonly z0: number
  readonly z1: number
  readonly sill: number
}

/** 右侧（-X）：前门 [3.04,4.06]、后门 [-1.40,-0.30] 处断开。 */
const R_RIBBONS: readonly Ribbon[] = [
  { z0: FRONT_DOOR[1], z1: ZC, sill: SILL_LOW },
  { z0: REAR_DOOR[1], z1: FRONT_DOOR[0], sill: SILL },
  { z0: -ZC, z1: REAR_DOOR[0], sill: SILL },
]
/** 左侧（+X）：驾驶窗 [3.78, 5.03] 低窗台。 */
const L_RIBBONS: readonly Ribbon[] = [
  { z0: 3.78, z1: ZC, sill: SILL_LOW },
  { z0: -ZC, z1: 3.78, sill: SILL },
]

/** 立柱（6cm 细柱，全部避开六个观景座位的视线中心）。 */
const R_PILLARS: readonly Span[] = [
  [4.06, 4.12],
  [2.98, 3.04],
  [1.32, 1.38],
  [-0.3, -0.24],
  [-1.46, -1.4],
  [-3.16, -3.1],
  [-4.46, -4.4],
  [-5.03, -4.99],
]
const L_PILLARS: readonly Span[] = [
  [4.38, 4.42],
  [3.72, 3.78],
  [2.98, 3.04],
  [1.32, 1.38],
  [-0.3, -0.24],
  [-1.46, -1.4],
  [-3.16, -3.1],
  [-4.46, -4.4],
  [-5.03, -4.99],
]

function sillAt(side: number, z: number): number {
  const ribbons = side < 0 ? R_RIBBONS : L_RIBBONS
  for (const r of ribbons) if (z >= r.z0 - 1e-6 && z <= r.z1 + 1e-6) return r.sill
  return SILL
}

/** 窗带内立柱之间的玻璃分格（玻璃不与黑釉立柱重叠 → 远处无深度争用）。 */
function panes(r: Ribbon, pillars: readonly Span[]): Span[] {
  const cuts = pillars.filter(p => p[1] > r.z0 + 1e-6 && p[0] < r.z1 - 1e-6).sort((a, b) => a[0] - b[0])
  const out: Span[] = []
  let z = r.z0
  for (const p of cuts) {
    if (p[0] > z + 1e-4) out.push([z, p[0]])
    z = Math.max(z, p[1])
  }
  if (r.z1 > z + 1e-4) out.push([z, r.z1])
  return out
}

const SILL_FRIT = 0.035
const TOP_FRIT = 0.04

// ---------------------------------------------------------------------------
// 外观车身（paint）
// ---------------------------------------------------------------------------

const BUMPER: Profile = [
  [0, 0.27],
  [0.035, 0.285],
  [0.05, 0.32],
  [0.05, 0.55],
  [0.03, 0.575],
  [0, 0.585],
]

function bumperCap(b: GeoBuilder, side: number, z: number, facing: number): void {
  const pts: P2[] = BUMPER.map(p => [side * (HW + p[0]), p[1]] as P2)
  b.plain(COL.ink).polyZ(z, pts, facing)
}

function buildBody(b: GeoBuilder): void {
  // 车顶圆角 + 顶面
  const loop = roundedLoop(HW, HL, CR, 0, 6)
  const roofProf: P2[] = []
  for (let i = 0; i <= 6; i++) {
    const a = (i / 6) * Math.PI * 0.5
    roofProf.push([-ROOF_R + ROOF_R * Math.cos(a), EAVE + ROOF_R * Math.sin(a)])
  }
  b.plain(COL.paper).sweep(loop, roofProf)
  b.plain(COL.roof).polyY(ROOF, insetPolygon(loop, ROOF_R), 1)

  // 低矮一体式空调导流罩
  const pod = roundedLoop(0.95, 3.7, 0.38, -0.1, 5)
  b.plain(COL.acPod).sweep(pod, [
    [0, ROOF - 0.01],
    [0, 2.97],
    [-0.05, 3.05],
    [-0.14, 3.1],
  ])
  b.polyY(3.1, insetPolygon(pod, 0.14), 1)
  for (const z of [1.75, -1.95]) {
    b.plain(COL.grille)
    diskY(b, 0, 3.108, z, 0.34, 18)
    b.plain(0x3b4141)
    diskY(b, 0, 3.116, z, 0.1, 10)
  }
  b.plain(COL.grille)
  for (let i = 0; i < 6; i++) b.rectY(3.108, -0.6, 0.6, -0.42 + i * 0.12, -0.37 + i * 0.12, 1)
  // 逃生天窗
  b.plain(COL.roof).box(-0.32, 0.32, ROOF - 0.01, ROOF + 0.05, 3.85, 4.45, SKIP_NY)
  b.box(-0.32, 0.32, ROOF - 0.01, ROOF + 0.05, -4.6, -4.0, SKIP_NY)

  // 侧面檐带（窗上沿 → 车顶圆角）
  b.plain(COL.paper).rectX(-HW, -ZC, ZC, WIN_TOP, EAVE, -1)
  b.rectX(HW, -ZC, ZC, WIN_TOP, EAVE, 1)
  // 门楣黑带
  b.plain(COL.frit)
  for (const d of [FRONT_DOOR, REAR_DOOR]) b.rectX(-HW, d[0], d[1], DOOR_TOP, WIN_TOP, -1)

  // 车窗黑釉：立柱、上下边（玻璃只铺在其间）
  for (const side of [-1, 1]) {
    const x = side * XF
    const ribbons = side < 0 ? R_RIBBONS : L_RIBBONS
    const pillars = side < 0 ? R_PILLARS : L_PILLARS
    b.plain(COL.frit)
    for (const p of pillars) b.rectX(x, p[0], p[1], sillAt(side, (p[0] + p[1]) * 0.5), WIN_TOP, side)
    for (const r of ribbons) {
      for (const s of panes(r, pillars)) {
        b.rectX(x, s[0], s[1], r.sill, r.sill + SILL_FRIT, side)
        b.rectX(x, s[0], s[1], WIN_TOP - TOP_FRIT, WIN_TOP, side)
      }
    }
  }

  // 侧 LED 牌暗框（右侧前门旁；凸出盒体）
  b.plain(COL.visor).box(-HW - 0.012, -HW, 2.485, 2.715, 1.8, 2.89, SKIP_PX)

  // 车门门框（门洞侧壁 + 门楣底面）
  b.plain(COL.frit)
  for (const d of [FRONT_DOOR, REAR_DOOR]) {
    b.rectZ(d[0], -HW, -XIN, DOOR_STEP, DOOR_TOP, 1)
    b.rectZ(d[1], -HW, -XIN, DOOR_STEP, DOOR_TOP, -1)
    b.rectY(DOOR_TOP, -HW, -XIN, d[0], d[1], -1)
  }

  // 轮拱内衬 + 墨青护轮胶条
  for (const zc of [FRONT_AXLE_Z, REAR_AXLE_Z]) {
    for (const side of [-1, 1]) {
      const n = 18
      const a0 = Math.PI + ARCH_PHI
      const a1 = -ARCH_PHI - 0.02
      for (let i = 0; i < n; i++) {
        const pa = a0 + ((a1 - a0) * i) / n
        const pb = a0 + ((a1 - a0) * (i + 1)) / n
        const pm = (pa + pb) * 0.5
        const za = zc + ARCH_R * Math.cos(pa)
        const ya = ARCH_Y + ARCH_R * Math.sin(pa)
        const zb = zc + ARCH_R * Math.cos(pb)
        const yb = ARCH_Y + ARCH_R * Math.sin(pb)
        b.plain(COL.liner).quadFacing(
          side * HW, ya, za,
          side * HW, yb, zb,
          side * 0.84, yb, zb,
          side * 0.84, ya, za,
          0, -Math.sin(pm), -Math.cos(pm),
        )
        const r1 = ARCH_R + 0.065
        b.plain(COL.ink).quadFacing(
          side * XR, ya, za,
          side * XR, yb, zb,
          side * XR, ARCH_Y + r1 * Math.sin(pb), zc + r1 * Math.cos(pb),
          side * XR, ARCH_Y + r1 * Math.sin(pa), zc + r1 * Math.cos(pa),
          side, 0, 0,
        )
      }
      // 轮拱内侧封板（挡住车底/车厢方向的穿视）
      const inner: P2[] = []
      for (let i = 0; i <= n; i++) {
        const a = a0 + ((-ARCH_PHI - a0) * i) / n
        inner.push([zc + ARCH_R * Math.cos(a), ARCH_Y + ARCH_R * Math.sin(a)])
      }
      b.plain(COL.liner).polyX(side * 0.84, inner, side)
    }
  }

  // ---- 车头 ----
  b.plain(COL.ink).sweep(frontPath(CR), BUMPER)
  bumperCap(b, -1, ZC, -1)
  bumperCap(b, 1, ZC, -1)
  b.plain(COL.rubber).box(-0.62, 0.62, 0.33, 0.348, HL + 0.04, HL + 0.062, SKIP_NZ)
  b.plain(COL.paper).rectZ(HL, -XC, XC, SKIRT_TOP, SILL_LOW, 1)
  b.sweep(CORNER_FR(CR), vprof(SKIRT_TOP, SILL_LOW), false)
  b.sweep(CORNER_FL(CR), vprof(SKIRT_TOP, SILL_LOW), false)
  // A 柱 + 前额黑色遮阳檐（角部连续包覆）
  b.plain(COL.visor).sweep(CORNER_FR(CR), vprof(SILL_LOW, EAVE), false)
  b.sweep(CORNER_FL(CR), vprof(SILL_LOW, EAVE), false)
  b.rectZ(HL, -XC, XC, WS_TOP, EAVE, 1)
  b.plain(COL.frit).rectZ(HL + 0.003, -XC, XC, SILL_LOW, SILL_LOW + 0.04, 1)
  b.rectZ(HL + 0.003, -XC, XC, WS_TOP - 0.035, WS_TOP, 1)
  // 前脸「微笑」暗槽
  b.plain(COL.ink).box(-0.42, 0.42, 0.615, 0.635, HL - 0.01, HL + 0.008, SKIP_NZ)
  // 头灯组
  for (const s of [-1, 1]) {
    b.plain(COL.housing).box(s * 0.55, s * 1.0, 0.655, 0.935, HL - 0.01, HL + LAMP_BOX, SKIP_NZ)
    b.plain(COL.lens).glow(GLOW.head, 1.7, 0.04).rectZ(HL + LENS, s * 0.6, s * 0.84, 0.7, 0.88, 1)
    b.plain(0x9aa4a8).rectZ(HL + LENS, s * 0.585, s * 0.6, 0.7, 0.88, 1)
    b.plain(0xdfe8ee).glow(GLOW.drl, 1.3, 0.85).rectZ(HL + LENS, s * 0.58, s * 0.98, 0.893, 0.91, 1)
  }
  // 前额示廓灯
  b.plain(0x7a5520).glow(GLOW.marker, 1.5, 0)
  for (const s of [-1, 1]) b.box(s * 0.95, s * 1.0, 2.62, 2.68, HL - 0.01, HL + LAMP_BOX, SKIP_NZ)
  // 雨刮（停放位）
  b.plain(COL.wiper)
  b.boxM(0.74, 0.022, 0.016, xf(-0.26, 1.125, HL + 0.03, 0, 0, 0.06))
  b.boxM(0.7, 0.016, 0.022, xf(-0.25, 1.15, HL + 0.034, 0, 0, 0.06))
  b.boxM(0.7, 0.022, 0.016, xf(0.56, 1.125, HL + 0.03, 0, 0, 0.06))
  b.boxM(0.66, 0.016, 0.022, xf(0.57, 1.15, HL + 0.034, 0, 0, 0.06))
  b.cyl(0.025, 0.03, 10, xf(-0.62, 1.1, HL + 0.02, Math.PI / 2, 0, 0))
  b.cyl(0.025, 0.03, 10, xf(0.22, 1.1, HL + 0.02, Math.PI / 2, 0, 0))
  // 不对称兔耳后视镜：左（驾驶侧 +X）短，右（车门侧 -X）长
  for (const s of [-1, 1]) {
    const long = s < 0
    const headY = long ? 1.76 : 2.16
    const headH = long ? 0.4 : 0.34
    b.plain(COL.mirrorArm)
    b.capsule(s * 1.1, 2.62, 5.1, s * 1.33, 2.69, 5.25, 0.024)
    b.capsule(s * 1.33, 2.69, 5.25, s * 1.37, headY + headH * 0.5, 5.52, 0.022)
    b.boxM(0.2, headH, 0.07, xf(s * 1.37, headY, 5.55, 0, -s * 0.18, 0))
    b.plain(COL.mirrorFace).boxM(0.17, headH - 0.04, 0.01, xf(s * 1.37 + s * 0.006, headY, 5.513, 0, -s * 0.18, 0))
  }

  // ---- 车尾 ----
  b.plain(COL.ink).sweep(rearPath(CR), BUMPER)
  bumperCap(b, -1, -ZC, 1)
  bumperCap(b, 1, -ZC, 1)
  b.plain(COL.paper)
  b.rectZ(-HL, -XC, XC, SKIRT_TOP, 1.55, -1)
  b.rectZ(-HL, -XC, XC, 2.3, EAVE, -1)
  b.rectZ(-HL, -XC, -0.8, 1.55, 2.3, -1)
  b.rectZ(-HL, 0.8, XC, 1.55, 2.3, -1)
  b.sweep(CORNER_RL(CR), vprof(SKIRT_TOP, EAVE), false)
  b.sweep(CORNER_RR(CR), vprof(SKIRT_TOP, EAVE), false)
  // 后窗黑釉框 + 后牌暗框（凸出盒体）
  b.plain(COL.frit)
  b.rectZ(-HL - 0.003, -0.8, 0.8, 1.55, 1.59, -1)
  b.rectZ(-HL - 0.003, -0.8, 0.8, 2.26, 2.3, -1)
  b.rectZ(-HL - 0.003, -0.8, -0.76, 1.59, 2.26, -1)
  b.rectZ(-HL - 0.003, 0.76, 0.8, 1.59, 2.26, -1)
  b.plain(COL.visor).box(-0.52, 0.52, 2.33, 2.66, -HL - 0.012, -HL, SKIP_PZ)
  // 尾灯组外壳 + 倒车灯
  for (const s of [-1, 1]) {
    b.plain(COL.housing).box(s * 0.78, s * 0.99, 0.64, 1.3, -HL - LAMP_BOX, -HL + 0.01, SKIP_PZ)
    b.plain(COL.reverse).rectZ(-HL - LENS, s * 0.8, s * 0.97, 0.68, 0.84, -1)
  }
  // 后部电池舱散热百叶
  b.plain(COL.grille)
  for (const side of [-1, 1]) {
    for (let i = 0; i < 5; i++) {
      const y = 0.72 + i * 0.065
      b.box(side * HW, side * (HW + 0.006), y, y + 0.03, -4.95, -4.5, side < 0 ? SKIP_PX : SKIP_NX)
    }
  }
  // 侧示廓灯（夜间亮）
  b.plain(0x7a5520).glow(GLOW.marker, 1.3, 0)
  for (const z of [4.6, 1.0, -1.75, -4.2]) b.box(-HW - 0.01, -HW, 0.44, 0.49, z - 0.04, z + 0.04, SKIP_PX)
  for (const z of [4.6, 1.0, -1.0, -4.2]) b.box(HW, HW + 0.01, 0.44, 0.49, z - 0.04, z + 0.04, SKIP_NX)
}

// ---------------------------------------------------------------------------
// 涂装侧裙（livery 贴图，UV：u 沿车长、v = (y-0.28)/0.92）
// ---------------------------------------------------------------------------

function buildLivery(b: GeoBuilder): void {
  const vOf = (y: number) => (y - LIVERY_Y0) / (LIVERY_Y1 - LIVERY_Y0)
  const uvR = (z: number, y: number): readonly [number, number] => [(z + HL) / (2 * HL), vOf(y)]
  const uvL = (z: number, y: number): readonly [number, number] => [(HL - z) / (2 * HL), vOf(y)]
  b.plain(0xffffff)
  b.polyX(-HW, liveryOutline(-ZC, REAR_DOOR[0], [REAR_AXLE_Z], SILL, null), -1, uvR)
  b.polyX(-HW, liveryOutline(REAR_DOOR[1], FRONT_DOOR[0], [FRONT_AXLE_Z], SILL, null), -1, uvR)
  b.polyX(-HW, liveryOutline(FRONT_DOOR[1], ZC, [], SILL_LOW, null), -1, uvR)
  b.polyX(HW, liveryOutline(-ZC, ZC, [REAR_AXLE_Z, FRONT_AXLE_Z], SILL, 3.78), 1, uvL)
}

// ---------------------------------------------------------------------------
// 外侧玻璃（仅正面 = 朝外；车内观景零遮挡）
// ---------------------------------------------------------------------------

function buildGlass(b: GeoBuilder): void {
  b.plain(0xffffff)
  for (const side of [-1, 1]) {
    const pillars = side < 0 ? R_PILLARS : L_PILLARS
    for (const r of side < 0 ? R_RIBBONS : L_RIBBONS) {
      for (const s of panes(r, pillars)) b.rectX(side * XG, s[0], s[1], r.sill + SILL_FRIT, WIN_TOP - TOP_FRIT, side)
    }
  }
  // 前风挡（两角为黑色 A 柱包角，玻璃只铺平面段，避免与包角叠层）
  b.rectZ(HL + 0.006, -XC, XC, SILL_LOW + 0.04, WS_TOP - 0.035, 1)
  b.rectZ(-HL - 0.006, -0.76, 0.76, 1.59, 2.26, -1)
}

// ---------------------------------------------------------------------------
// LED 牌（前额 / 后 / 右侧）
// ---------------------------------------------------------------------------

function buildSigns(b: GeoBuilder): void {
  b.plain(0xffffff)
  b.rectZ(HL + 0.008, -0.92, 0.92, 2.44, 2.7, 1, ledUv(LED_RECT.front))
  b.rectZ(-HL - 0.016, -0.48, 0.48, 2.36, 2.63, -1, ledUv(LED_RECT.rear))
  b.rectX(-HW - 0.016, 1.82, 2.87, 2.495, 2.705, -1, ledUv(LED_RECT.side))
}

// ---------------------------------------------------------------------------
// 外观贴花：车牌、朱砂线路印、字标、上下车提示
// ---------------------------------------------------------------------------

function buildExteriorDecals(b: GeoBuilder): void {
  b.plain(0xffffff)
  const plate = atlasUv(DECAL.plate)
  const seal = atlasUv(DECAL.seal)
  b.rectZ(HL + 0.054, -0.22, 0.22, 0.36, 0.5, 1, plate)
  b.rectZ(-HL - 0.054, -0.22, 0.22, 0.36, 0.5, -1, plate)
  b.rectZ(HL + 0.004, -0.13, 0.13, 0.69, 0.95, 1, seal)
  // 车尾朱砂印：M2 实机精修放大 1.9×（0.24 → 0.456m 见方），中心保持 y 1.04
  b.rectZ(-HL - 0.004, -0.228, 0.228, 0.812, 1.268, -1, seal)
  b.rectZ(-HL - 0.004, -0.42, 0.42, 1.33, 1.477, -1, atlasUv(DECAL.wordmark))
  b.rectX(-HW - 0.005, 3.29, 3.82, 2.5, 2.7, -1, atlasUv(DECAL.doorIn))
  b.rectX(-HW - 0.005, -1.115, -0.585, 2.5, 2.7, -1, atlasUv(DECAL.doorOut))
}

// ---------------------------------------------------------------------------
// 灯具（材质切换：刹车 / 左转 / 右转）
// ---------------------------------------------------------------------------

function buildLamps(brake: GeoBuilder, turnL: GeoBuilder, turnR: GeoBuilder): void {
  brake.plain(0xffffff)
  turnL.plain(0xffffff)
  turnR.plain(0xffffff)
  for (const s of [-1, 1]) {
    // turnSignal：+1 = 右转（-X，进站靠边），-1 = 左转（+X，出站并线）
    const t = s > 0 ? turnL : turnR
    // 尾部：刹车/示宽（上）、转向（中）
    brake.rectZ(-HL - LENS, s * 0.8, s * 0.97, 1.02, 1.26, -1)
    t.rectZ(-HL - LENS, s * 0.8, s * 0.97, 0.87, 1.0, -1)
    // 前部转向
    t.rectZ(HL + LENS, s * 0.86, s * 0.98, 0.7, 0.88, 1)
    // 侧转向重复灯（前轮拱后）
    t.box(s * HW, s * (HW + 0.012), 0.8, 0.86, 1.58, 1.72, s < 0 ? SKIP_PX : SKIP_NX)
  }
  // 高位刹车灯
  brake.box(-0.25, 0.25, 2.668, 2.7, -HL - 0.01, -HL, SKIP_PZ)
}

// ---------------------------------------------------------------------------
// 夜间光晕（加色）
// ---------------------------------------------------------------------------

function buildFlares(b: GeoBuilder): void {
  // 头灯光晕
  b.plain(0xfff0d0)
  for (const s of [-1, 1]) b.rectZ(HL + 0.03, s * 0.42, s * 1.02, 0.54, 1.04, 1)
  // （路面光池已移至 buildGroundGlow：解析式双锥头灯 + 门窗暖光池，见 materials.groundGlow）
  // 尾灯光晕：略放大并偏朱红，夜间形成一圈克制的红色晕
  b.plain(0xa82416)
  for (const s of [-1, 1]) b.rectZ(-HL - 0.03, s * 0.6, s * 1.16, 0.84, 1.44, -1)
  // 前额示廓灯 / LED 牌柔光
  b.plain(0x8a5a1a)
  for (const s of [-1, 1]) b.rectZ(HL + 0.02, s * 0.88, s * 1.07, 2.55, 2.75, 1)
  b.plain(0x5a3a10).rectZ(HL + 0.025, -1.05, 1.05, 2.36, 2.78, 1)
}

/**
 * 夜间贴地光（y = 0.035，四块互不重叠的承托面；形状完全由 materials.groundGlow 按局部 xz 解析计算）：
 * 车头前方双锥头灯、左右两侧门窗暖琥珀光池（右侧前/后门处略强）、车尾一抹淡红。
 * 互不重叠保证加色混合不会双重叠亮；白天整体隐藏。
 */
function buildGroundGlow(b: GeoBuilder): void {
  const y = 0.035
  b.plain(0xffffff)
  b.rectY(y, -2.9, 2.9, HL + 0.05, HL + 9.4, 1)
  b.rectY(y, -HW - 2.1, -HW + 0.18, -4.9, 4.9, 1)
  b.rectY(y, HW - 0.18, HW + 2.1, -4.9, 4.9, 1)
  b.rectY(y, -1.5, 1.5, -HL - 1.9, -HL - 0.02, 1)
}

// ---------------------------------------------------------------------------
// 车轮（局部：轴向 X，外侧 +X；右侧车轮 scale.x = -1 镜像）
// ---------------------------------------------------------------------------

function buildWheel(): THREE.BufferGeometry {
  const b = new GeoBuilder()
  const R = WHEEL_R
  b.plain(COL.rubber)
  tubeX(b, -0.15, 0.15, R, 32, false)
  // 胎侧（外/内）
  b.plain(COL.sidewall)
  ringX(b, 0.15, 0.31, R, 32, 1)
  ringX(b, -0.15, 0.3, R, 32, -1)
  b.plain(COL.cavity)
  ringX(b, -0.15, 0.0, 0.3, 16, -1)
  // 轮辋（内凹）
  b.plain(COL.rimDark)
  tubeX(b, 0.105, 0.15, 0.31, 24, true)
  b.plain(COL.rim)
  ringX(b, 0.105, 0.0, 0.31, 24, 1)
  // 通风孔（暗色小块，径向排布）
  b.plain(COL.rimDark)
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2 + Math.PI / 8
    b.boxM(0.004, 0.07, 0.035, xf(0.107, 0.235 * Math.cos(a), 0.235 * Math.sin(a), a, 0, 0))
  }
  // 轮毂螺母
  b.plain(COL.steel)
  for (let i = 0; i < 10; i++) {
    const a = (i / 10) * Math.PI * 2
    b.cyl(0.015, 0.026, 6, xf(0.118, 0.155 * Math.cos(a), 0.155 * Math.sin(a), 0, 0, Math.PI / 2))
  }
  // 墨青轮毂盖 + 宣纸白细环
  b.plain(COL.ink).cyl(0.095, 0.05, 20, xf(0.125, 0, 0, 0, 0, Math.PI / 2))
  b.plain(COL.paper)
  ringX(b, 0.153, 0.06, 0.072, 20, 1)
  return b.build()
}

// ---------------------------------------------------------------------------
// 车门门扇（局部：铰链在原点；外表面 x = -0.05 ≈ 车身 -1.25）
// ---------------------------------------------------------------------------

function buildDoorLeaf(spec: DoorLeafSpec): { frame: THREE.BufferGeometry; glass: THREE.BufferGeometry } {
  const f = new GeoBuilder()
  const g = new GeoBuilder()
  const d = spec.dir
  const L = spec.len
  const y0 = DOOR_STEP + 0.006
  const y1 = DOOR_TOP - 0.006
  const zs = (v: number) => d * v
  const xo = -0.05
  const xi = -0.01
  f.plain(COL.ink)
  // 下裙板、上横框、铰链侧竖框、对接侧竖框
  f.box(xo, xi, y0, 0.56, zs(0), zs(L))
  f.box(xo, xi, 2.33, y1, zs(0), zs(L))
  f.box(xo, xi, 0.56, 2.33, zs(0), zs(0.055))
  f.box(xo, xi, 0.56, 2.33, zs(L - 0.045), zs(L))
  // 对接橡胶密封条
  f.plain(COL.rubber).box(xo + 0.005, xi - 0.005, y0, y1, zs(L), zs(L + 0.012))
  // 黄黑斜纹警示带（内外两面）
  hazardBandX(f, xo - 0.004, zs(0.02), zs(L - 0.02), 0.34, 0.5, -1)
  hazardBandX(f, xi + 0.003, zs(0.02), zs(L - 0.02), 0.34, 0.5, 1)
  // 内侧竖扶手
  f.plain(COL.steel)
  const zh = zs(L * 0.55)
  f.rod(xi + 0.045, 0.95, zh, xi + 0.045, 1.8, zh, 0.014, 8)
  f.rod(xi, 0.98, zh, xi + 0.045, 0.98, zh, 0.01, 6)
  f.rod(xi, 1.77, zh, xi + 0.045, 1.77, zh, 0.01, 6)
  // 外侧玻璃（朝外，车内看不到反面）
  g.plain(0xffffff).rectX(xo - 0.002, zs(0.055), zs(L - 0.045), 0.56, 2.33, -1)
  return { frame: f.build(), glass: g.build() }
}

// ---------------------------------------------------------------------------
// 车厢壳体（interior）：内墙、窗台、立柱内饰、地板台阶、顶棚灯带、轮罩
// ---------------------------------------------------------------------------

function buildShell(b: GeoBuilder): void {
  for (const side of [-1, 1]) {
    const x = side * XIN
    const inward = -side
    const ribbons = side < 0 ? R_RIBBONS : L_RIBBONS
    const pillars = side < 0 ? R_PILLARS : L_PILLARS
    // 下墙（地板 → 窗台），车门处断开
    const lower: { z0: number; z1: number; top: number }[] =
      side < 0
        ? [
            { z0: -ZC, z1: REAR_DOOR[0], top: SILL },
            { z0: REAR_DOOR[1], z1: FRONT_DOOR[0], top: SILL },
            { z0: FRONT_DOOR[1], z1: ZC, top: SILL_LOW },
          ]
        : [
            { z0: -ZC, z1: 3.78, top: SILL },
            { z0: 3.78, z1: ZC, top: SILL_LOW },
          ]
    for (const s of lower) {
      b.plain(COL.kick).rectX(x, s.z0, s.z1, FLOOR, FLOOR + 0.08, inward)
      b.plain(COL.wallLow).rectX(x, s.z0, s.z1, FLOOR + 0.08, s.top - 0.03, inward)
      b.plain(COL.trim).rectX(x, s.z0, s.z1, s.top - 0.03, s.top, inward)
    }
    if (side > 0) b.plain(COL.trim).rectZ(3.78, XIN, HW, SILL_LOW, SILL, 1)
    // 窗台台面、窗楣底面
    for (const r of ribbons) {
      b.plain(COL.trim).rectY(r.sill, x, side * XG, r.z0, r.z1, 1)
      b.rectY(WIN_TOP, x, side * XG, r.z0, r.z1, -1)
    }
    // 立柱内饰（细、浅色）
    for (const p of pillars) {
      const sill = sillAt(side, (p[0] + p[1]) * 0.5)
      let skip = SKIP_PY | SKIP_NY | (side < 0 ? SKIP_NX : SKIP_PX)
      if (side < 0 && Math.abs(p[1] - FRONT_DOOR[0]) < 1e-6) skip |= SKIP_PZ
      if (side < 0 && Math.abs(p[0] - FRONT_DOOR[1]) < 1e-6) skip |= SKIP_NZ
      if (side < 0 && Math.abs(p[1] - REAR_DOOR[0]) < 1e-6) skip |= SKIP_PZ
      if (side < 0 && Math.abs(p[0] - REAR_DOOR[1]) < 1e-6) skip |= SKIP_NZ
      b.plain(COL.trim).box(side * XIN, side * HW, sill, WIN_TOP, p[0], p[1], skip)
    }
    // 上墙（窗楣 → 顶棚）+ 线路图带
    b.plain(COL.wall).rectX(x, -ZC, ZC, WIN_TOP, CEIL_SIDE, inward)
    if (side < 0) for (const d of [FRONT_DOOR, REAR_DOOR]) b.plain(COL.wall).rectX(x, d[0], d[1], DOOR_TOP, WIN_TOP, inward)
    const xm = x + inward * 0.002
    b.plain(COL.mapLine).rectX(xm, -4.6, 3.0, 2.592, 2.604, inward)
    for (let z = -4.5; z <= 2.95; z += 0.62) {
      b.plain(z > -0.4 && z < 0.4 ? COL.mapDot : COL.mapLine).rectX(x + inward * 0.003, z - 0.018, z + 0.018, 2.58, 2.616, inward)
    }
  }

  // 车门踏步（黄黑踏步条）
  for (const d of [FRONT_DOOR, REAR_DOOR]) {
    stepNosingY(b, DOOR_STEP, -HW, -1.2, d[0], d[1])
    b.plain(COL.floor).rectY(DOOR_STEP, -1.2, -1.05, d[0], d[1], 1)
    stepNosingX(b, -1.05, d[0], d[1], DOOR_STEP, FLOOR, -1)
  }

  // 地板：两侧 + 走道浅色带
  b.plain(COL.floor)
  b.rectY(FLOOR, -1.05, -0.36, STEP_Z1, ZIN, 1)
  b.rectY(FLOOR, 0.36, XIN, STEP_Z1, ZIN, 1)
  b.plain(COL.floorAisle).rectY(FLOOR, -0.36, 0.36, STEP_Z1, ZIN, 1)
  b.plain(COL.floor)
  for (const s of [
    [STEP_Z1, REAR_DOOR[0]],
    [REAR_DOOR[1], FRONT_DOOR[0]],
    [FRONT_DOOR[1], ZIN],
  ] as const) {
    b.rectY(FLOOR, -XIN, -1.05, s[0], s[1], 1)
  }
  // 后部两级台阶（与 R3/L3 抬高座位匹配）
  b.plain(COL.floor).rectY(STEP_Y, -XIN, XIN, STEP_Z0, STEP_Z1 - 0.06, 1)
  b.plain(COL.yellow).rectY(STEP_Y, -XIN, XIN, STEP_Z1 - 0.06, STEP_Z1, 1)
  b.plain(COL.yellow).rectZ(STEP_Z1, -XIN, XIN, FLOOR, STEP_Y, 1)
  b.plain(COL.floor).rectY(PLAT_Y, -XIN, XIN, -ZIN, STEP_Z0 - 0.06, 1)
  b.plain(COL.yellow).rectY(PLAT_Y, -XIN, XIN, STEP_Z0 - 0.06, STEP_Z0, 1)
  b.plain(COL.yellow).rectZ(STEP_Z0, -XIN, XIN, STEP_Y, PLAT_Y, 1)
  // 后排座台
  b.plain(COL.wallLow).box(-XIN, XIN, PLAT_Y, 0.74, -ZIN, -4.36, SKIP_NY | SKIP_NZ | SKIP_PX | SKIP_NX)
  b.plain(COL.yellow).rectZ(-4.36 + 0.0008, -XIN, XIN, 0.72, 0.74, 1)

  // 驾驶台底座
  b.plain(COL.wallLow).box(0.14, XIN, FLOOR, PLAT_Y, 3.72, ZIN, SKIP_NY | SKIP_PX | SKIP_PZ)

  // 轮罩
  for (const side of [-1, 1]) {
    const xi = side * 0.8
    const xo = side * XIN
    const skip = SKIP_NY | (side < 0 ? SKIP_NX : SKIP_PX)
    b.plain(COL.wheelhouse).box(xi, xo, FLOOR, 1.0, 1.8, 2.96, skip | SKIP_PY)
    b.plain(COL.wheelhouseTop).rectY(1.0, xi, xo, 1.8, 2.96, 1)
    b.plain(COL.wheelhouse).box(xi, xo, PLAT_Y, 0.98, -3.18, -2.02, skip)
  }

  // 前后内墙 + 圆角内饰
  b.plain(COL.wallLow).rectZ(ZIN, -XC, XC, FLOOR, SILL_LOW, -1)
  b.plain(COL.dashTop).rectZ(ZIN, -XC, XC, WS_TOP, CEIL_MID, -1)
  b.plain(COL.wall)
  b.rectZ(-ZIN, -XC, XC, PLAT_Y, 1.55, 1)
  b.rectZ(-ZIN, -XC, XC, 2.3, CEIL_MID, 1)
  b.rectZ(-ZIN, -XC, -0.8, 1.55, 2.3, 1)
  b.rectZ(-ZIN, 0.8, XC, 1.55, 2.3, 1)
  b.plain(COL.trim)
  b.rectY(1.55, -0.8, 0.8, -HL, -ZIN, 1)
  b.rectY(2.3, -0.8, 0.8, -HL, -ZIN, -1)
  b.rectX(-0.8, -HL, -ZIN, 1.55, 2.3, 1)
  b.rectX(0.8, -HL, -ZIN, 1.55, 2.3, -1)
  const rIn = CR - 0.08
  b.plain(COL.dashTop).sweep(CORNER_FR(rIn), vprof(FLOOR, CEIL_SIDE), false, true)
  b.sweep(CORNER_FL(rIn), vprof(FLOOR, CEIL_SIDE), false, true)
  b.plain(COL.wall).sweep(CORNER_RL(rIn), vprof(PLAT_Y, CEIL_SIDE), false, true)
  b.sweep(CORNER_RR(rIn), vprof(PLAT_Y, CEIL_SIDE), false, true)

  // 顶棚：两侧斜板 + 暖光灯带 + 中央平顶（带出风口）
  for (const s of [-1, 1]) {
    b.plain(COL.ceiling).quadFacing(
      s * XIN, CEIL_SIDE, -ZIN,
      s * XIN, CEIL_SIDE, ZIN,
      s * 0.66, 2.79, ZIN,
      s * 0.66, 2.79, -ZIN,
      -s * 0.2, -1, 0,
    )
    b.plain(0xfff6e6).glow(GLOW.strip, 1.15, 0.16).rectY(2.792, s * 0.66, s * 0.54, -5.0, 5.0, -1)
    b.plain(COL.ceiling).rectX(s * 0.54, -ZIN, ZIN, 2.792, CEIL_MID, -s)
  }
  b.plain(COL.ceiling).rectY(CEIL_MID, -0.54, 0.54, -ZIN, ZIN, -1)
  b.plain(COL.vent)
  for (let z = -4.4; z < 4.4; z += 1.2) b.rectY(CEIL_MID - 0.002, -0.3, 0.3, z, z + 0.05, -1)
}

// ---------------------------------------------------------------------------
// 车厢细节（interiorDetail）
// ---------------------------------------------------------------------------

interface DetailKits {
  readonly detail: GeoBuilder
  readonly chrome: GeoBuilder
  readonly innerGlass: GeoBuilder
  readonly innerSigns: GeoBuilder
  readonly innerDecals: GeoBuilder
  readonly bells: GeoBuilder
  readonly readerScreen: GeoBuilder
  readonly readerHalo: GeoBuilder
}

interface SeatOpts {
  readonly priority?: boolean
  readonly guard?: boolean
  readonly handle?: boolean
  readonly leg?: boolean
  readonly bracket?: boolean
}

/** 乘客座椅：局部原点 = 坐垫上表面中心（与 seat_* 锚点一致），面向 +Z。 */
function buildSeat(K: DetailKits, x: number, cy: number, z: number, floorY: number, o: SeatOpts): void {
  const B = K.detail
  const C = K.chrome
  const side = x >= 0 ? 1 : -1
  const aisle = -side
  const fabric = o.priority ? COL.ochre : COL.linen
  // 椅盆 + 坐垫 + 前缘圆滚
  B.plain(COL.seatShell).box(x - 0.23, x + 0.23, cy - 0.115, cy - 0.06, z - 0.22, z + 0.235)
  B.plain(fabric).box(x - 0.212, x + 0.212, cy - 0.07, cy - 0.004, z - 0.2, z + 0.2)
  B.cyl(0.034, 0.424, 10, xf(x, cy - 0.038, z + 0.2, 0, 0, Math.PI / 2))
  // 靠背（后仰约 7°）
  const F = frame(x, cy - 0.02, z - 0.2, -0.12, 0, 0)
  B.plain(COL.seatShell).boxM(0.46, 0.64, 0.05, inFrame(F, xf(0, 0.32, -0.035)))
  B.cyl(0.03, 0.46, 10, inFrame(F, xf(0, 0.64, -0.032, 0, 0, Math.PI / 2)))
  B.plain(fabric).boxM(0.4, 0.5, 0.032, inFrame(F, xf(0, 0.31, 0.004)))
  B.plain(COL.seatShell).boxM(0.4, 0.012, 0.034, inFrame(F, xf(0, 0.2, 0.006)))
  if (o.priority) {
    K.innerDecals.plain(0xffffff).add(new THREE.PlaneGeometry(0.3, 0.094), inFrame(F, xf(0, 0.44, -0.0612, 0, Math.PI, 0)), atlasUv(DECAL.priority))
  }
  // 走道侧护板
  if (o.guard) {
    const xg = x + aisle * 0.232
    B.plain(COL.seatShell).box(xg - 0.013, xg + 0.013, cy - 0.3, cy + 0.15, z - 0.17, z + 0.1)
    B.cyl(0.013, 0.27, 8, xf(xg, cy + 0.15, z - 0.035, Math.PI / 2, 0, 0))
  }
  // 椅背顶部不锈钢扶手
  if (o.handle) {
    C.plain(COL.steel)
    rodIn(C, F, aisle * 0.04, 0.715, -0.035, aisle * 0.215, 0.715, -0.035, 0.013)
    rodIn(C, F, aisle * 0.04, 0.64, -0.035, aisle * 0.04, 0.715, -0.035, 0.011)
    rodIn(C, F, aisle * 0.215, 0.64, -0.035, aisle * 0.215, 0.715, -0.035, 0.011)
  }
  // 走道侧不锈钢腿 + 墙侧托架
  if (o.leg) {
    C.plain(COL.steel)
    C.rod(x + aisle * 0.17, cy - 0.115, z + 0.12, x + aisle * 0.17, floorY, z + 0.12, 0.016, 8)
    C.rod(x + aisle * 0.17, floorY + 0.004, z + 0.06, x + aisle * 0.17, floorY + 0.004, z + 0.18, 0.012, 6)
  }
  if (o.bracket) {
    B.plain(COL.dash).box(x + side * 0.2, side * XIN, cy - 0.17, cy - 0.115, z - 0.12, z + 0.08)
  }
}

function buildDetail(K: DetailKits): void {
  const B = K.detail
  const C = K.chrome

  // ---- 乘客座椅 ----
  for (const s of BUS_SEATS) {
    const raised = s.localY > 0.95
    const row1 = s.id === 'R1' || s.id === 'L1'
    buildSeat(K, s.localX, s.localY, s.localZ, raised ? PLAT_Y : FLOOR, {
      priority: row1,
      guard: true,
      handle: true,
      leg: !raised,
      bracket: !raised,
    })
  }
  buildSeat(K, 0.82, 0.86, -0.95, FLOOR, { guard: true, handle: true, leg: true, bracket: true })
  buildSeat(K, -0.82, 1.06, -3.35, PLAT_Y, { guard: true, handle: true })
  buildSeat(K, 0.82, 1.06, -3.35, PLAT_Y, { guard: true, handle: true })
  for (const x of [-0.88, -0.44, 0, 0.44, 0.88]) buildSeat(K, x, 1.18, -4.66, 0.74, {})
  // R3/L3（骑在后轮罩上）与后排侧座的座下基座
  for (const sx of [-1, 1]) {
    B.plain(COL.seatShell).box(sx * 0.6, sx * 0.8, PLAT_Y, 0.95, -2.62, -2.28)
    B.box(sx * 0.6, sx * XIN, PLAT_Y, 0.95, -3.52, -3.18)
  }

  // ---- 不锈钢立柱 / 顶部扶手杆 / 吊杆 ----
  // M2 实机精修：扶手杆外移到座位正上方（|x| 0.80，眼点外侧），吊杆挂侧顶斜板；
  // 前排立柱贴墙并入窗立柱，后门台阶柱合并为车厢中线单柱，六座抬头看两块报站屏全程无遮挡。
  C.plain(COL.steel)
  for (const sx of [-1, 1]) {
    const x = sx * RAIL_X
    C.rod(x, RAIL_Y, RAIL_Z0, x, RAIL_Y, RAIL_Z1, 0.016, 10)
    for (const z of RAIL_HANGERS) C.rod(x, RAIL_Y, z, x, RAIL_CEIL_Y + 0.02, z, 0.011, 6)
  }
  const poles: [number, number, number, number][] = [
    [-WALL_POLE_X, 1.35, FLOOR, 2.71],
    [WALL_POLE_X, 1.35, FLOOR, 2.71],
    [0, -1.62, STEP_Y, CEIL_MID],
    [-AISLE_POLE_X, -3.62, PLAT_Y, CEIL_MID],
    [AISLE_POLE_X, -3.62, PLAT_Y, CEIL_MID],
    [-1.08, 4.16, FLOOR, 2.71],
    [-1.08, -1.52, STEP_Y, 2.71],
    [-1.08, -0.18, FLOOR, 2.71],
    [-GUARD_X1, 2.98, FLOOR, 2.79],
  ]
  for (const p of poles) C.rod(p[0], p[2], p[1], p[0], p[3], p[1], 0.019, 10)
  // 刷卡机立柱：只到驾驶区隔断顶横杆高度（1.95m）并与之相接，不再穿进前顶报站屏视锥
  C.rod(-0.12, FLOOR, 3.62, -0.12, 1.95, 3.62, 0.019, 10)
  C.rod(-0.12, 1.95, 3.62, 0.14, 1.95, 3.72, 0.014, 8)
  // 车窗上部推拉窗横框：贴近窗顶梁、细浅银（interior 非金属，逆光不发黑）
  for (const side of [-1, 1]) {
    for (const r of side < 0 ? R_RIBBONS : L_RIBBONS) {
      B.plain(COL.transom).rod(side * 1.212, TRANSOM_Y, r.z0 + 0.01, side * 1.212, TRANSOM_Y, r.z1 - 0.01, 0.0055, 6)
    }
  }

  // ---- 下车铃 ----
  const bellOnPole: [number, number, number][] = [
    [-WALL_POLE_X, 1.35, 1.42],
    [WALL_POLE_X, 1.35, 1.42],
    [0, -1.62, 1.5],
    [-AISLE_POLE_X, -3.62, 1.6],
    [AISLE_POLE_X, -3.62, 1.6],
    [-1.08, -1.52, 1.45],
    [-1.08, -0.18, 1.42],
  ]
  for (const p of bellOnPole) {
    B.plain(COL.bellBase).box(p[0] - 0.03, p[0] + 0.03, p[2] - 0.05, p[2] + 0.05, p[1] - 0.03, p[1] + 0.03)
    K.bells.plain(0xffffff).box(p[0] - 0.022, p[0] + 0.022, p[2] - 0.022, p[2] + 0.022, p[1] - 0.032, p[1] + 0.032)
  }
  for (const side of [-1, 1]) {
    for (const zc of [-3.13]) {
      const x = side * XIN
      B.plain(COL.bellBase).box(x - side * 0.012, x, 1.36, 1.46, zc - 0.03, zc + 0.03, side < 0 ? SKIP_NX : SKIP_PX)
      K.bells.box(x - side * 0.022, x - side * 0.012, 1.39, 1.43, zc - 0.018, zc + 0.018, side < 0 ? SKIP_NX : SKIP_PX)
    }
  }
  // 后门「有客下车」红灯（门楣上方墙面，避开门扇摆动范围）
  B.plain(COL.screenHousing).box(-XIN, -XIN + 0.03, 2.485, 2.575, -1.06, -0.64, SKIP_NX)
  K.bells.box(-XIN + 0.03, -XIN + 0.036, 2.495, 2.565, -1.03, -0.67, SKIP_NX)

  // ---- 报站屏：前部（面向车厢后方）+ 中部（服务后排） ----
  for (const zs of [3.7, -0.8]) {
    B.plain(COL.screenHousing).box(-0.59, 0.59, 2.4, 2.64, zs, zs + 0.07)
    C.plain(COL.steel)
    for (const sx of [-0.45, 0.45]) C.rod(sx, 2.64, zs + 0.035, sx, CEIL_MID, zs + 0.035, 0.01, 6)
    K.innerSigns.plain(0xffffff).rectZ(zs - 0.004, -0.55, 0.55, 2.43, 2.61, -1, ledUv(LED_RECT.cabin))
  }

  // ---- 前门导流玻璃隔板 ----
  B.plain(COL.stainless).box(-XIN, -GUARD_X1, FLOOR, 0.62, 2.965, 2.995)
  K.innerGlass.plain(0xffffff).rectZ(2.98, -XIN, -(GUARD_X1 + 0.02), 0.62, 1.85, -1)
  C.plain(COL.steel).rod(-XIN, 1.86, 2.98, -GUARD_X1, 1.86, 2.98, 0.016, 8)
  C.rod(-XIN, 0.64, 2.98, -GUARD_X1, 0.64, 2.98, 0.012, 6)

  // ---- 投币箱（投币口、透明观币窗、贴纸） ----
  const cx0 = -0.13
  const cx1 = 0.11
  const cz0 = 3.8
  const cz1 = 4.1
  const wy0 = 0.95
  const wy1 = 1.2
  const wz0 = 3.85
  const wz1 = 4.05
  B.plain(COL.stainless).box(cx0, cx1, FLOOR, 1.3, cz0, cz1, SKIP_NX | SKIP_NY)
  B.rectX(cx0, cz0, cz1, FLOOR, wy0, -1)
  B.rectX(cx0, cz0, cz1, wy1, 1.3, -1)
  B.rectX(cx0, cz0, wz0, wy0, wy1, -1)
  B.rectX(cx0, wz1, cz1, wy0, wy1, -1)
  B.plain(COL.cavity)
  B.rectX(-0.06, wz0, wz1, wy0, wy1, -1)
  B.rectY(wy0, cx0, -0.06, wz0, wz1, 1)
  B.rectY(wy1, cx0, -0.06, wz0, wz1, -1)
  B.rectZ(wz0, cx0, -0.06, wy0, wy1, 1)
  B.rectZ(wz1, cx0, -0.06, wy0, wy1, -1)
  B.plain(COL.coin)
  const coins: [number, number, number][] = [
    [-0.1, 3.9, 5],
    [-0.085, 3.96, 3],
    [-0.105, 4.0, 4],
    [-0.08, 3.88, 2],
    [-0.095, 4.03, 2],
  ]
  for (const c of coins) {
    for (let i = 0; i < c[2]; i++) B.cyl(0.0125, 0.003, 10, xf(c[0] + i * 0.0015, wy0 + 0.0016 + i * 0.0032, c[1] + (i % 2) * 0.003))
  }
  B.cyl(0.0125, 0.003, 10, xf(-0.09, wy0 + 0.02, 3.935, 0.6, 0, 0.4))
  K.innerGlass.rectX(cx0 - 0.002, wz0, wz1, wy0, wy1, -1)
  B.plain(COL.stainlessDark).box(cx0 - 0.01, cx1 + 0.01, 1.3, 1.36, cz0 - 0.01, cz1 + 0.01)
  B.plain(COL.stainless).box(cx0 + 0.02, cx1 - 0.02, 1.36, 1.42, cz0 + 0.03, cz1 - 0.03, SKIP_NY)
  B.plain(COL.cavity).rectY(1.4205, -0.06, 0.04, 3.935, 3.965, 1)
  B.plain(COL.cavity).rectX(cx0 - 0.0105, 3.88, 4.02, 1.33, 1.342, -1)
  K.innerDecals.plain(0xffffff).rectX(cx0 - 0.0015, 3.845, 4.055, 1.215, 1.295, -1, atlasUv(DECAL.coin))

  // ---- 刷卡机（card_reader 锚点）----
  const R = frame(CARD_READER_POS.x, CARD_READER_POS.y, CARD_READER_POS.z, 0, CARD_READER_YAW, 0)
  B.plain(COL.dash).boxM(0.13, 0.18, 0.05, inFrame(R, xf(0, 0, -0.025)))
  B.plain(0x3a4344).boxM(0.135, 0.02, 0.055, inFrame(R, xf(0, 0.095, -0.025)))
  K.readerScreen.plain(0xffffff).add(new THREE.PlaneGeometry(0.095, 0.065), inFrame(R, xf(0, 0.035, 0.0015)))
  K.innerDecals.add(new THREE.PlaneGeometry(0.11, 0.033), inFrame(R, xf(0, -0.055, 0.0015)), atlasUv(DECAL.reader))
  K.readerHalo.plain(0xffffff).add(new THREE.PlaneGeometry(0.34, 0.34), inFrame(R, xf(0, 0.02, 0.006)))
  C.plain(COL.steel).rod(CARD_READER_POS.x, CARD_READER_POS.y, CARD_READER_POS.z, -0.12, CARD_READER_POS.y, 3.62, 0.012, 6)

  // ---- 驾驶区：半封闭玻璃安全门 ----
  B.plain(COL.wallLow).box(0.14, XIN, FLOOR, SILL, 3.705, 3.735)
  B.box(0.125, 0.155, PLAT_Y, SILL, 3.735, 4.45)
  K.innerGlass.rectZ(3.72, 0.16, XIN, SILL, 1.95, -1)
  K.innerGlass.rectX(0.14, 3.735, 4.45, SILL, 1.95, -1)
  C.plain(COL.steel)
  C.rod(0.14, 1.95, 3.72, XIN, 1.95, 3.72, 0.014, 8)
  C.rod(0.14, 1.95, 3.72, 0.14, 1.95, 4.45, 0.014, 8)
  C.rod(0.14, FLOOR, 3.72, 0.14, 1.95, 3.72, 0.018, 8)
  C.rod(0.14, PLAT_Y, 4.45, 0.14, 1.95, 4.45, 0.016, 8)

  // ---- 仪表台（夜间青色背光） ----
  B.plain(COL.dash).box(-1.12, 1.12, FLOOR, 1.08, 4.86, ZIN, SKIP_PZ | SKIP_NY)
  B.plain(COL.dashTop).box(-1.12, 1.12, 1.08, 1.1, 4.84, ZIN, SKIP_PZ | SKIP_NY)
  B.plain(COL.dash).box(0.36, 0.88, 1.1, 1.25, 4.8, 5.0, SKIP_NY)
  K.innerDecals.rectZ(4.796, 0.38, 0.86, 1.105, 1.235, -1, atlasUv(DECAL.gauge))
  B.plain(0x1b3b40).glow(GLOW.dash, 0.9, 0.3).rectZ(4.836, 0.38, 0.86, 1.082, 1.098, -1)
  for (let i = 0; i < 6; i++) {
    const bx = 0.02 + i * 0.05
    B.plain(0x203032).glow(i % 3 === 0 ? GLOW.ok : GLOW.dash, 0.7, 0.4).rectY(1.1015, bx, bx + 0.03, 4.9, 4.93, 1)
  }

  // 方向盘（盘面后仰约 37°；10 点 / 2 点握位 ≈ (±0.18, 1.40, 4.70)）
  const W = frame(0.62, 1.34, 4.62, 0.927, 0, 0)
  B.plain(0x1c2122).add(new THREE.TorusGeometry(0.21, 0.017, 8, 30), W)
  B.boxM(0.4, 0.028, 0.012, inFrame(W, xf(0, 0, 0)))
  B.boxM(0.028, 0.2, 0.012, inFrame(W, xf(0, -0.1, 0)))
  B.cyl(0.05, 0.05, 14, inFrame(W, xf(0, 0, 0, Math.PI / 2, 0, 0)))
  B.capsule(0.62, 1.33, 4.64, 0.62, 1.0, 4.9, 0.035)

  // 驾驶座（靠背后仰 8°，头枕不穿出身后的安全门玻璃）
  B.plain(COL.dash).box(0.5, 0.74, PLAT_Y, 0.95, 4.1, 4.34)
  B.plain(COL.driverSeat).box(0.38, 0.86, 0.95, 1.04, 3.98, 4.46)
  const DS = frame(0.62, 1.02, 4.02, -0.14, 0, 0)
  B.boxM(0.48, 0.72, 0.08, inFrame(DS, xf(0, 0.36, -0.04)))
  B.boxM(0.28, 0.16, 0.08, inFrame(DS, xf(0, 0.82, -0.04)))

  // 司机剪影
  B.plain(COL.trousers).box(0.47, 0.77, 1.04, 1.16, 4.04, 4.32)
  for (const lx of [0.54, 0.7]) {
    B.capsule(lx, 1.1, 4.15, lx, 1.11, 4.52, 0.068)
    B.capsule(lx, 1.09, 4.55, lx, 0.72, 4.66, 0.054)
    B.plain(COL.shoe).box(lx - 0.045, lx + 0.045, PLAT_Y, 0.7, 4.6, 4.81)
    B.plain(COL.trousers)
  }
  B.plain(COL.shirt).capsule(0.62, 1.22, 4.1, 0.62, 1.5, 4.14, 0.15, 1.28, 0.78)
  B.plain(COL.skin).cyl(0.045, 0.1, 10, xf(0.62, 1.67, 4.14))
  B.sphere(0.105, xf(0.62, 1.79, 4.16), 16, 12)
  B.plain(COL.hair).sphere(0.11, xf(0.62, 1.805, 4.15), 16, 8, Math.PI * 0.5)
  for (const s of [-1, 1]) {
    B.plain(COL.shirt).capsule(0.62 + s * 0.19, 1.53, 4.14, 0.62 + s * 0.24, 1.32, 4.38, 0.05)
    B.plain(COL.skin).capsule(0.62 + s * 0.24, 1.32, 4.38, 0.62 + s * 0.18, 1.39, 4.67, 0.042)
    B.sphere(0.045, xf(0.62 + s * 0.18, 1.405, 4.7), 10, 8)
  }
}

// ---------------------------------------------------------------------------
// 吊环（实例化；局部原点 = 横杆挂点，向下悬垂）
// ---------------------------------------------------------------------------

function buildLoop(): THREE.BufferGeometry {
  const b = new GeoBuilder()
  b.plain(COL.steel).box(-0.022, 0.022, -0.025, 0.02, -0.03, 0.03)
  b.plain(COL.seatShell).box(-0.016, 0.016, -0.235, -0.025, -0.004, 0.004)
  b.plain(0xede6d3).add(new THREE.TorusGeometry(0.068, 0.011, 8, 22), xf(0, -0.3, 0))
  b.plain(COL.seatShell).box(-0.02, 0.02, -0.25, -0.225, -0.008, 0.008)
  return b.build()
}

/**
 * 吊环挂点：沿外移后的扶手杆（|x| 0.80，眼点外侧）等距 0.42m；
 * 抬高座位头顶、吊杆两侧 12cm 内不挂，前端止于前门隔板之前——前顶报站屏正下方中心视域不再有吊环。
 * 每侧 10 个：z = -4.0, -1.9, -1.48, -0.64, -0.22, 0.20, 1.04, 1.46, 1.88, 2.72。
 */
function loopSpots(): Float32Array {
  const out: number[] = []
  for (const sx of [-1, 1]) {
    for (let k = 0; k < 18; k++) {
      const z = -4.0 + 0.42 * k
      if (z > RAIL_Z1 - 0.12) break
      if (z > LOOP_SKIP_Z[0] && z < LOOP_SKIP_Z[1]) continue
      if (RAIL_HANGERS.some(h => Math.abs(h - z) < 0.12)) continue
      out.push(sx * RAIL_X, RAIL_Y, z)
    }
  }
  return new Float32Array(out)
}

// ---------------------------------------------------------------------------
// LOD2 极简外壳（单网格单 draw call；夜间车窗暖光由 aGlow 提供）
// ---------------------------------------------------------------------------

const LOD2_ACCENT: Record<BusAccent, number> = { jade: 0x3f8573, ochre: 0xb07a45 }

function buildLod2(accent: BusAccent): THREE.BufferGeometry {
  const b = new GeoBuilder()
  const loop = roundedLoop(HW, HL, CR, 0, 2)
  b.plain(COL.ink).sweep(loop, vprof(SKIRT, SKIRT_TOP), false)
  b.plain(LOD2_ACCENT[accent]).sweep(loop, vprof(SKIRT_TOP, 0.8), false)
  b.plain(COL.paper).sweep(loop, vprof(0.8, SILL), false)
  b.plain(0x1f2b2c).glow(GLOW.windowWarm, 0.55, 0).sweep(loop, vprof(SILL, WIN_TOP), false)
  b.plain(COL.paper).sweep(
    loop,
    [
      [0, WIN_TOP],
      [0, EAVE],
      [-0.1, ROOF - 0.03],
      [-0.16, ROOF],
    ],
    false,
  )
  b.plain(COL.roof).polyY(ROOF, insetPolygon(loop, 0.16), 1)
  b.plain(COL.acPod).box(-0.95, 0.95, ROOF - 0.01, 3.08, -3.8, 3.6, SKIP_NY)
  b.plain(COL.rubber)
  for (const z of [FRONT_AXLE_Z, REAR_AXLE_Z]) {
    for (const s of [-1, 1]) b.box(s * 0.89, s * 1.19, 0, 0.5, z - 0.46, z + 0.46, SKIP_PY)
  }
  // 远景（≥125m）叠层统一前出 3cm，避免深度精度不足造成闪烁
  const O = 0.03
  b.plain(COL.lens).glow(GLOW.head, 1.6, 0.04)
  for (const s of [-1, 1]) b.rectZ(HL + O, s * 0.6, s * 0.9, 0.7, 0.88, 1)
  b.plain(0x2a1a08).glow(GLOW.led, 0.9, 0.55).rectZ(HL + O, -0.9, 0.9, 2.5, 2.7, 1)
  b.plain(0x4a1712).glow(0xff2a1a, 0.6, 0)
  for (const s of [-1, 1]) b.rectZ(-HL - O, s * 0.8, s * 0.98, 1.0, 1.25, -1)
  b.plain(0x1f2b2c)
  for (const d of [FRONT_DOOR, REAR_DOOR]) b.rectX(-HW - O, d[0], d[1], DOOR_STEP, DOOR_TOP, -1)
  return b.build()
}

// ---------------------------------------------------------------------------
// 共享几何体池
// ---------------------------------------------------------------------------

export interface BusGeometries {
  readonly body: THREE.BufferGeometry
  readonly livery: THREE.BufferGeometry
  readonly glass: THREE.BufferGeometry
  readonly signs: THREE.BufferGeometry
  readonly decals: THREE.BufferGeometry
  readonly brake: THREE.BufferGeometry
  readonly turnL: THREE.BufferGeometry
  readonly turnR: THREE.BufferGeometry
  readonly flares: THREE.BufferGeometry
  /** 夜间贴地光承托面（y 0.035，形状由 groundGlow 材质解析）。 */
  readonly groundGlow: THREE.BufferGeometry
  readonly wheel: THREE.BufferGeometry
  readonly doorFrames: readonly THREE.BufferGeometry[]
  readonly doorGlass: readonly THREE.BufferGeometry[]
  readonly shell: THREE.BufferGeometry
  readonly detail: THREE.BufferGeometry
  readonly chrome: THREE.BufferGeometry
  readonly innerGlass: THREE.BufferGeometry
  readonly innerSigns: THREE.BufferGeometry
  readonly innerDecals: THREE.BufferGeometry
  readonly bells: THREE.BufferGeometry
  readonly readerScreen: THREE.BufferGeometry
  readonly readerHalo: THREE.BufferGeometry
  readonly loop: THREE.BufferGeometry
  /** 吊环挂点（x, y, z 三元组）。 */
  readonly loopSpots: Float32Array
}

let pool: BusGeometries | null = null
const lod2Pool = new Map<BusAccent, THREE.BufferGeometry>()

export function busGeometries(): BusGeometries {
  if (pool) return pool
  const body = new GeoBuilder()
  buildBody(body)
  const livery = new GeoBuilder()
  buildLivery(livery)
  const glass = new GeoBuilder()
  buildGlass(glass)
  const signs = new GeoBuilder()
  buildSigns(signs)
  const decals = new GeoBuilder()
  buildExteriorDecals(decals)
  const brake = new GeoBuilder()
  const turnL = new GeoBuilder()
  const turnR = new GeoBuilder()
  buildLamps(brake, turnL, turnR)
  const flares = new GeoBuilder()
  buildFlares(flares)
  const groundGlow = new GeoBuilder()
  buildGroundGlow(groundGlow)
  const shell = new GeoBuilder()
  buildShell(shell)
  const K: DetailKits = {
    detail: new GeoBuilder(),
    chrome: new GeoBuilder(),
    innerGlass: new GeoBuilder(),
    innerSigns: new GeoBuilder(),
    innerDecals: new GeoBuilder(),
    bells: new GeoBuilder(),
    readerScreen: new GeoBuilder(),
    readerHalo: new GeoBuilder(),
  }
  buildDetail(K)
  const doors = DOOR_LEAVES.map(buildDoorLeaf)
  pool = {
    body: body.build(),
    livery: livery.build(),
    glass: glass.build(),
    signs: signs.build(),
    decals: decals.build(),
    brake: brake.build(),
    turnL: turnL.build(),
    turnR: turnR.build(),
    flares: flares.build(),
    groundGlow: groundGlow.build(),
    wheel: buildWheel(),
    doorFrames: doors.map(d => d.frame),
    doorGlass: doors.map(d => d.glass),
    shell: shell.build(),
    detail: K.detail.build(),
    chrome: K.chrome.build(),
    innerGlass: K.innerGlass.build(),
    innerSigns: K.innerSigns.build(),
    innerDecals: K.innerDecals.build(),
    bells: K.bells.build(),
    readerScreen: K.readerScreen.build(),
    readerHalo: K.readerHalo.build(),
    loop: buildLoop(),
    loopSpots: loopSpots(),
  }
  return pool
}

export function busLod2Geometry(accent: BusAccent): THREE.BufferGeometry {
  const hit = lod2Pool.get(accent)
  if (hit) return hit
  const g = buildLod2(accent)
  lod2Pool.set(accent, g)
  return g
}
