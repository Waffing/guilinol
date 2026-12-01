/**
 * 玻璃钢吉祥物 3D 雕塑几何（IDOK-732 返工）：转角半身大头招牌与室内站姿立像共用同一头部构建器。
 *
 * 造型基准：
 * - 宽包子头：W:H ≈ 1.15、最宽处在头心下方（下腮饱满）、D:H ≈ 0.87（前凸后收）；
 * - 纯白 5 齿 U 谷波浪冠：前中齿最高、左右次之、后两齿低且错落，齿顶大白圆珠，冠座下沉加宽埋入头面无缝贴合（零金色）；
 * - 宝蓝竖椭圆"吃豆"眼：观众视角右上（≈2 点钟）浅楔缺口（切深止于边缘往内 35%），无眼白 / 描边 / 瞳孔，斜倒角浮雕；
 * - 圆钝头短胡萝卜鼻：向观众右上（+X）微弯微翘，无描边；
 * - 宝蓝圆头笑弧 + 观众左嘴角（−X）上翘外甩饱满红水滴舌，脸颊纯白（无腮红）；
 * - 倒 V 前襟红披风（宽厚外翻翻领包肩、露白胸，两侧与背后垂坠、下摆微褶）+ 粗短圆锥雪翅手臂（一体半球收口）
 *   + 落地金杆菱格华夫甜筒权杖（三层旋顶，杆底金圆座坐实台面）。
 *
 * 局部坐标：+Y 向上、+Z 为雕塑正面、+X 为观众右侧（雕塑自身左手）。全部部件输出为 {@link SculptPart}
 * （色板 swatch + 未刷 UV 的几何），由 mesh.ts 统一刷色板 UV、施加世界变换并按材质合批。
 * 所有网格"缠绕与法线一致且朝外"（DoubleSide 下按 gl_FrontFacing 翻转法线亦正确）。
 */
import * as THREE from 'three'
import type { DrinksPaletteSwatchId } from './materials.ts'

export interface SculptPart {
  readonly sw: DrinksPaletteSwatchId
  readonly geo: THREE.BufferGeometry
}

const TAU = Math.PI * 2
const Y_AXIS = new THREE.Vector3(0, 1, 0)

function v3(x: number, y: number, z: number): THREE.Vector3 {
  return new THREE.Vector3(x, y, z)
}

// ─────────────────────────────────────────────────────────────────────────────
// 网格工具
// ─────────────────────────────────────────────────────────────────────────────

/** 同位顶点（参数接缝 / 极点）法线求和归一，消除接缝明暗断层。 */
function weldNormals(geo: THREE.BufferGeometry): void {
  const pos = geo.getAttribute('position') as THREE.BufferAttribute
  const nor = geo.getAttribute('normal') as THREE.BufferAttribute
  const sums = new Map<string, THREE.Vector3>()
  const keys: string[] = new Array(pos.count)
  for (let i = 0; i < pos.count; i++) {
    const key = `${Math.round(pos.getX(i) * 1e4)}|${Math.round(pos.getY(i) * 1e4)}|${Math.round(pos.getZ(i) * 1e4)}`
    keys[i] = key
    const s = sums.get(key)
    if (s) s.set(s.x + nor.getX(i), s.y + nor.getY(i), s.z + nor.getZ(i))
    else sums.set(key, v3(nor.getX(i), nor.getY(i), nor.getZ(i)))
  }
  for (let i = 0; i < pos.count; i++) {
    const s = sums.get(keys[i])!
    const len = s.length() || 1
    nor.setXYZ(i, s.x / len, s.y / len, s.z / len)
  }
  nor.needsUpdate = true
}

/** 写入第 (i, j) 个网格顶点 `p` 及其"内侧参考点" `ref`（外法线应大致背离 ref）。 */
type GridSampler = (i: number, j: number, p: THREE.Vector3, ref: THREE.Vector3) => void

/**
 * (nu+1)×(nv+1) 参数网格：法线经焊接平滑后按 Σ n·(p−ref) 判定整体朝向，
 * 必要时整体翻转缠绕与法线，保证缠绕与法线一致且朝外。
 */
function gridGeometry(nu: number, nv: number, at: GridSampler): THREE.BufferGeometry {
  const row = nu + 1
  const count = row * (nv + 1)
  const pos = new Float32Array(count * 3)
  const outward = new Float32Array(count * 3)
  const p = new THREE.Vector3()
  const ref = new THREE.Vector3()
  for (let j = 0; j <= nv; j++) {
    for (let i = 0; i <= nu; i++) {
      p.set(0, 0, 0)
      ref.set(0, 0, 0)
      at(i, j, p, ref)
      const k = (j * row + i) * 3
      pos[k] = p.x
      pos[k + 1] = p.y
      pos[k + 2] = p.z
      outward[k] = p.x - ref.x
      outward[k + 1] = p.y - ref.y
      outward[k + 2] = p.z - ref.z
    }
  }
  const index: number[] = []
  for (let j = 0; j < nv; j++) {
    for (let i = 0; i < nu; i++) {
      const a = j * row + i
      const b = a + 1
      const c = a + row
      const d = c + 1
      index.push(a, b, d, a, d, c)
    }
  }
  const geo = new THREE.BufferGeometry()
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3))
  geo.setIndex(index)
  geo.computeVertexNormals()
  weldNormals(geo)
  const nor = geo.getAttribute('normal') as THREE.BufferAttribute
  let facing = 0
  for (let v = 0; v < count; v++) {
    facing += nor.getX(v) * outward[v * 3] + nor.getY(v) * outward[v * 3 + 1] + nor.getZ(v) * outward[v * 3 + 2]
  }
  if (facing < 0) {
    for (let t = 0; t < index.length; t += 3) {
      const tmp = index[t + 1]
      index[t + 1] = index[t + 2]
      index[t + 2] = tmp
    }
    geo.setIndex(index)
    for (let v = 0; v < count; v++) nor.setXYZ(v, -nor.getX(v), -nor.getY(v), -nor.getZ(v))
    nor.needsUpdate = true
  }
  return geo
}

/** 绕 +Y 车削：profile 为自下而上的 [半径, 高度]，半径 0 处自动成极点。 */
function latheGeometry(profile: ReadonlyArray<readonly [number, number]>, segments: number): THREE.BufferGeometry {
  return gridGeometry(segments, profile.length - 1, (i, j, p, ref) => {
    const [r, y] = profile[j]
    const a = (TAU * i) / segments
    p.set(r * Math.cos(a), y, r * Math.sin(a))
    ref.set(0, y, 0)
  })
}

export interface SculptTubeOptions {
  readonly radial: number
  /** 起 / 止端半球封口。 */
  readonly capStart?: boolean
  readonly capEnd?: boolean
  /** 半球封口环数（含极点环）。 */
  readonly capRings?: number
}

/** 沿折线扫掠圆管（平行移动标架，零扭转），半径按弧长参数 t∈[0,1] 取值。 */
export function sculptTube(
  path: readonly THREE.Vector3[],
  radius: (t: number) => number,
  opts: SculptTubeOptions,
): THREE.BufferGeometry {
  const n = path.length
  const tangents: THREE.Vector3[] = []
  for (let k = 0; k < n; k++) {
    const a = path[Math.max(0, k - 1)]
    const b = path[Math.min(n - 1, k + 1)]
    tangents.push(b.clone().sub(a).normalize())
  }
  const t0 = tangents[0]
  const seed = Math.abs(t0.y) < 0.9 ? v3(0, 1, 0) : v3(1, 0, 0)
  let prev = seed.addScaledVector(t0, -seed.dot(t0)).normalize()
  const normals: THREE.Vector3[] = []
  for (let k = 0; k < n; k++) {
    const t = tangents[k]
    const nk = prev.clone().addScaledVector(t, -prev.dot(t))
    if (nk.lengthSq() < 1e-12) nk.copy(prev)
    nk.normalize()
    normals.push(nk)
    prev = nk
  }
  interface Ring {
    readonly c: THREE.Vector3
    readonly t: THREE.Vector3
    readonly n: THREE.Vector3
    readonly r: number
  }
  const rings: Ring[] = []
  const capRings = Math.max(1, opts.capRings ?? 3)
  const r0 = radius(0)
  const r1 = radius(1)
  if (opts.capStart) {
    for (let q = capRings; q >= 1; q--) {
      const a = ((q / capRings) * Math.PI) / 2
      rings.push({ c: path[0].clone().addScaledVector(tangents[0], -r0 * Math.sin(a)), t: tangents[0], n: normals[0], r: r0 * Math.cos(a) })
    }
  }
  for (let k = 0; k < n; k++) rings.push({ c: path[k], t: tangents[k], n: normals[k], r: radius(n > 1 ? k / (n - 1) : 0) })
  if (opts.capEnd) {
    for (let q = 1; q <= capRings; q++) {
      const a = ((q / capRings) * Math.PI) / 2
      rings.push({ c: path[n - 1].clone().addScaledVector(tangents[n - 1], r1 * Math.sin(a)), t: tangents[n - 1], n: normals[n - 1], r: r1 * Math.cos(a) })
    }
  }
  const radial = opts.radial
  const b = new THREE.Vector3()
  return gridGeometry(radial, rings.length - 1, (i, j, p, ref) => {
    const ring = rings[j]
    const a = (TAU * i) / radial
    b.crossVectors(ring.t, ring.n)
    p.copy(ring.c).addScaledVector(ring.n, Math.cos(a) * ring.r).addScaledVector(b, Math.sin(a) * ring.r)
    ref.copy(ring.c)
  })
}

/** 自由三角网格：每个三角形缠绕自动对齐三顶点法线均值（硬边 / 倒角件用）。 */
class MeshBuilder {
  private readonly pos: number[] = []
  private readonly nor: number[] = []
  private readonly idx: number[] = []

  vert(p: THREE.Vector3, n: THREE.Vector3): number {
    this.pos.push(p.x, p.y, p.z)
    this.nor.push(n.x, n.y, n.z)
    return this.pos.length / 3 - 1
  }

  tri(a: number, b: number, c: number): void {
    const P = this.pos
    const N = this.nor
    const e1x = P[b * 3] - P[a * 3]
    const e1y = P[b * 3 + 1] - P[a * 3 + 1]
    const e1z = P[b * 3 + 2] - P[a * 3 + 2]
    const e2x = P[c * 3] - P[a * 3]
    const e2y = P[c * 3 + 1] - P[a * 3 + 1]
    const e2z = P[c * 3 + 2] - P[a * 3 + 2]
    const fx = e1y * e2z - e1z * e2y
    const fy = e1z * e2x - e1x * e2z
    const fz = e1x * e2y - e1y * e2x
    const nx = N[a * 3] + N[b * 3] + N[c * 3]
    const ny = N[a * 3 + 1] + N[b * 3 + 1] + N[c * 3 + 1]
    const nz = N[a * 3 + 2] + N[b * 3 + 2] + N[c * 3 + 2]
    if (fx * nx + fy * ny + fz * nz >= 0) this.idx.push(a, b, c)
    else this.idx.push(a, c, b)
  }

  /** 四边形（a→b→c→d 环序）。 */
  quad(a: number, b: number, c: number, d: number): void {
    this.tri(a, b, c)
    this.tri(a, c, d)
  }

  build(): THREE.BufferGeometry {
    const geo = new THREE.BufferGeometry()
    geo.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3))
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(this.nor, 3))
    geo.setIndex(this.idx)
    return geo
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// 宽包子头 + 五官 + 波浪冠
// ─────────────────────────────────────────────────────────────────────────────

/** 头半宽 / 上半高 / 下半高 / 前深 / 后深（× 头高 H；前后深已按下腮鼓起量 1.068 归一）。 */
const HEAD_A = 0.545
const HEAD_TOP = 0.52
const HEAD_BOT = 0.48
const HEAD_DF = 0.47 / 1.068
const HEAD_DB = 0.41 / 1.068

/** 宽包子头：头高 H、头心 c；面向 +Z。 */
class BunHead {
  readonly H: number
  readonly c: THREE.Vector3

  constructor(H: number, c: THREE.Vector3) {
    this.H = H
    this.c = c.clone()
  }

  /** 横向鼓起系数（dy∈[−1,1]）：头心下 ≈0.1 处最宽（下腮饱满），顶部微收成包子顶。 */
  static swell(dy: number): number {
    const top = Math.max(0, dy)
    return 1 + 0.075 * Math.exp(-(((dy + 0.3) / 0.45) ** 2)) - 0.05 * top * top
  }

  /** 单位球方向 → 头表面点。 */
  map(dx: number, dy: number, dz: number, out: THREE.Vector3): THREE.Vector3 {
    const s = BunHead.swell(dy)
    return out.set(
      this.c.x + HEAD_A * this.H * s * dx,
      this.c.y + (dy >= 0 ? HEAD_TOP : HEAD_BOT) * this.H * dy,
      this.c.z + (dz >= 0 ? HEAD_DF : HEAD_DB) * this.H * s * dz,
    )
  }

  private frontZ(X: number, Y: number): number {
    const dy = THREE.MathUtils.clamp(Y / ((Y >= 0 ? HEAD_TOP : HEAD_BOT) * this.H), -0.999, 0.999)
    const s = BunHead.swell(dy)
    const dx = X / (HEAD_A * this.H * s)
    return HEAD_DF * this.H * s * Math.sqrt(Math.max(0, 1 - dx * dx - dy * dy))
  }

  /** 正面投影坐标 (X, Y)（相对头心）→ 头表面点与外法线（中心差分）。 */
  front(X: number, Y: number, outP: THREE.Vector3, outN?: THREE.Vector3): THREE.Vector3 {
    outP.set(this.c.x + X, this.c.y + Y, this.c.z + this.frontZ(X, Y))
    if (outN) {
      const h = 0.002 * this.H
      const gx = (this.frontZ(X + h, Y) - this.frontZ(X - h, Y)) / (2 * h)
      const gy = (this.frontZ(X, Y + h) - this.frontZ(X, Y - h)) / (2 * h)
      outN.set(-gx, -gy, 1).normalize()
    }
    return outP
  }

  /** 经纬网格（接缝置于后脑）。 */
  geometry(nu: number, nv: number): THREE.BufferGeometry {
    return gridGeometry(nu, nv, (i, j, p, ref) => {
      const phi = (Math.PI * j) / nv
      const theta = Math.PI + (TAU * i) / nu
      this.map(Math.sin(phi) * Math.sin(theta), Math.cos(phi), Math.sin(phi) * Math.cos(theta), p)
      ref.copy(this.c)
    })
  }
}

function headProfileMax(): number {
  let best = 0
  for (let k = 0; k <= 4000; k++) {
    const dy = -1 + k / 2000
    best = Math.max(best, BunHead.swell(dy) * Math.sqrt(Math.max(0, 1 - dy * dy)))
  }
  return best
}

const HEAD_PROFILE_MAX = headProfileMax()
/** 头宽 / 头高（≈1.15）。 */
export const SCULPT_HEAD_WIDTH_PER_HEIGHT = 2 * HEAD_A * HEAD_PROFILE_MAX
/** 头深 / 头高（≈0.87）。 */
export const SCULPT_HEAD_DEPTH_PER_HEIGHT = (HEAD_DF + HEAD_DB) * HEAD_PROFILE_MAX
/** 波浪冠（× 头高 H）：冠座纬线 dyB、齿谷底高、齿高、冠壁厚、前中齿顶珠半径、U 谷剖面系数（越小谷越平缓圆润）。 */
const CROWN_DY_BASE = 0.845
const CROWN_HB = 0.079
const CROWN_HT = 0.125
const CROWN_TAU = 0.034
const CROWN_BALL_R = 0.058
const CROWN_VK = 0.79
/** 冠顶（前中齿白珠顶）高出头心的距离 / 头高（≈0.728）。 */
export const SCULPT_CROWN_TOP_PER_HEIGHT = HEAD_TOP * CROWN_DY_BASE + CROWN_HB + CROWN_HT + 1.45 * CROWN_BALL_R

/**
 * 吃豆眼缺口（眼参数角，+X 起逆时针，+Y 向上）：张角 0.53rad，中线参数角 0.40 —— 竖椭圆上的视角 ≈ 32°，
 * 即观众视角右上 ≈ 2 点钟（落在 1:30–2:30 之间）。
 */
const EYE_NOTCH_FROM = 0.135
const EYE_NOTCH_TO = 0.665
/** 缺口楔尖位于眼心沿缺口中线 0.65 倍半径处（切深 = 自边缘往内 35%，不切到眼心）。 */
const EYE_NOTCH_APEX = 0.65

/**
 * 宝蓝竖椭圆吃豆眼：轮廓 = 楔形缺口顶点（自眼心向缺口方向 0.65 倍半径）+ 椭圆主弧；
 * 顶面随头面抬升 1.2%H（0.93 缩放），斜倒角侧壁落至头面下 0.6%H（硬边，零缝）。
 */
function pacEyeGeometry(head: BunHead, ex: number, ey: number, rx: number, ry: number, arcN: number): THREE.BufferGeometry {
  const H = head.H
  const mid = (EYE_NOTCH_FROM + EYE_NOTCH_TO) / 2
  const cm = Math.cos(mid)
  const sm = Math.sin(mid)
  const outline: Array<[number, number]> = [[ex + EYE_NOTCH_APEX * rx * cm, ey + EYE_NOTCH_APEX * ry * sm]]
  const sweep = EYE_NOTCH_FROM + TAU - EYE_NOTCH_TO
  for (let k = 0; k < arcN; k++) {
    const a = EYE_NOTCH_TO + (sweep * k) / (arcN - 1)
    outline.push([ex + rx * Math.cos(a), ey + ry * Math.sin(a)])
  }
  // 扇心取缺口反侧（轮廓对其星形可见），内圈 / 顶沿按扇心缩放
  const fx = ex - 0.25 * rx * cm
  const fy = ey - 0.25 * ry * sm
  const lift = 0.012 * H
  const sink = 0.006 * H
  const m = outline.length
  const mb = new MeshBuilder()
  const sp = new THREE.Vector3()
  const sn = new THREE.Vector3()
  const onSurface = (x: number, y: number, off: number): { p: THREE.Vector3; n: THREE.Vector3 } => {
    head.front(x, y, sp, sn)
    return { p: sp.clone().addScaledVector(sn, off), n: sn.clone() }
  }
  const towardFan = (k: number, sc: number): [number, number] => {
    const [x, y] = outline[k]
    return [fx + (x - fx) * sc, fy + (y - fy) * sc]
  }
  const centre = onSurface(fx, fy, lift)
  const c0 = mb.vert(centre.p, centre.n)
  const inner: number[] = []
  const rim: number[] = []
  const rimP: THREE.Vector3[] = []
  const baseP: THREE.Vector3[] = []
  const baseN: THREE.Vector3[] = []
  for (let k = 0; k < m; k++) {
    const [ix, iy] = towardFan(k, 0.5)
    const a = onSurface(ix, iy, lift)
    inner.push(mb.vert(a.p, a.n))
    const [tx, ty] = towardFan(k, 0.93)
    const b = onSurface(tx, ty, lift)
    rim.push(mb.vert(b.p, b.n))
    rimP.push(b.p)
    const [bx, by] = outline[k]
    const c = onSurface(bx, by, -sink)
    baseP.push(c.p)
    baseN.push(c.n)
  }
  for (let k = 0; k < m; k++) {
    const k1 = (k + 1) % m
    mb.tri(c0, inner[k], inner[k1])
    mb.quad(inner[k], inner[k1], rim[k1], rim[k])
    // 轮廓逆时针（观众视角），edge × n 指向轮廓外侧
    const edge = rimP[k1].clone().sub(rimP[k])
    const slant = rimP[k].clone().add(rimP[k1]).sub(baseP[k]).sub(baseP[k1])
    const outward = edge.clone().cross(baseN[k])
    const wn = edge.clone().cross(slant).normalize()
    if (wn.dot(outward) < 0) wn.negate()
    mb.quad(mb.vert(rimP[k], wn), mb.vert(rimP[k1], wn), mb.vert(baseP[k1], wn), mb.vert(baseP[k], wn))
  }
  return mb.build()
}

/**
 * 圆钝头短胡萝卜鼻：根部埋入头面 3.5%H，长 0.205H；根粗 0.09H → 钝圆鼻尖 0.048H（pow(1−t, 0.65) 柔和收分），
 * 先微上翘前伸，再以 0.45rad 圆弧弯向观众右上（+X / +Y）。
 */
function carrotNoseGeometry(head: BunHead, radial: number, rings: number): THREE.BufferGeometry {
  const H = head.H
  const base = new THREE.Vector3()
  const n = new THREE.Vector3()
  head.front(0, -0.09 * H, base, n)
  base.addScaledVector(n, -0.035 * H)
  const t0 = v3(0.03, 0.14, 1).normalize()
  const bend = v3(0.85, 0.5, 0)
  bend.addScaledVector(t0, -bend.dot(t0)).normalize()
  const L = 0.205 * H
  const turn = 0.45
  const R = L / turn
  const path: THREE.Vector3[] = []
  for (let k = 0; k < rings; k++) {
    const a = (turn * k) / (rings - 1)
    path.push(base.clone().addScaledVector(t0, R * Math.sin(a)).addScaledVector(bend, R * (1 - Math.cos(a))))
  }
  const r0 = 0.09 * H
  const rTip = 0.048 * H
  return sculptTube(path, t => rTip + (r0 - rTip) * Math.pow(1 - t, 0.65), { radial, capEnd: true, capRings: 3 })
}

/** 宝蓝笑弧：贴头面的舒展抛物线圆管（半宽 0.20H、弧深 0.072H、管径 0.021H，两端圆头），65% 露出头面。 */
function smileGeometry(head: BunHead, pathN: number, radial: number): THREE.BufferGeometry {
  const H = head.H
  const r = 0.021 * H
  const halfW = 0.2 * H
  const p = new THREE.Vector3()
  const n = new THREE.Vector3()
  const pts: THREE.Vector3[] = []
  for (let k = 0; k < pathN; k++) {
    const u = -1 + (2 * k) / (pathN - 1)
    head.front(u * halfW, -0.325 * H + 0.072 * H * u * u, p, n)
    pts.push(p.clone().addScaledVector(n, 0.35 * r))
  }
  return sculptTube(pts, () => r, { radial, capStart: true, capEnd: true, capRings: 2 })
}

/** 观众左嘴角（−X）饱满红水滴舌：根部压住笑弧端点（−0.20H, −0.253H）、向左上外甩，贴头面包覆（根窄尖圆）。 */
function tongueGeometry(head: BunHead, nu: number, nv: number): THREE.BufferGeometry {
  const H = head.H
  const cx = -0.262 * H
  const cy = -0.205 * H
  const al = Math.hypot(0.82, 0.57)
  const ax = -0.82 / al
  const ay = 0.57 / al
  const halfLen = 0.088 * H
  const halfWid = 0.056 * H
  const thick = 0.022 * H
  const lift = 0.004 * H
  const sp = new THREE.Vector3()
  const sn = new THREE.Vector3()
  return gridGeometry(nu, nv, (i, j, p, ref) => {
    const phi = (Math.PI * j) / nv // 0 = 根部（嘴角），π = 舌尖
    const th = (TAU * i) / nu
    const du = -Math.cos(phi)
    const taper = 0.45 + 0.55 * Math.pow((du + 1) / 2, 0.7)
    const u = halfLen * du
    const v = halfWid * Math.sin(phi) * Math.cos(th) * taper
    const w = thick * Math.sin(phi) * Math.sin(th) * taper
    head.front(cx + u * ax - v * ay, cy + u * ay + v * ax, sp, sn)
    p.copy(sp).addScaledVector(sn, lift + w)
    ref.copy(sp).addScaledVector(sn, lift)
  })
}

/**
 * 纯白 5 齿 U 谷波浪冠：冠底沿头面纬线（dy=0.845，下沉加宽）埋入头内，冠壁随高度外扩；
 * 齿顶高 = 谷底 hb + ht·齿高系数（前 1 / 左右 0.88 / 后 0.76）× 平缓圆弧 U 谷剖面；齿顶大白圆珠盖住尖点。
 */
function crownParts(head: BunHead, crownPoints: number, perTooth: number, ballW: number, ballH: number): SculptPart[] {
  const H = head.H
  const teeth = Math.max(3, Math.min(7, Math.round(crownPoints) + 2))
  const dyB = CROWN_DY_BASE
  const ring = Math.sqrt(1 - dyB * dyB) * BunHead.swell(dyB) * H
  const rx = HEAD_A * ring
  const rzF = HEAD_DF * ring
  const rzB = HEAD_DB * ring
  const yBase = head.c.y + HEAD_TOP * H * dyB
  const hb = CROWN_HB * H
  const ht = CROWN_HT * H
  const tau = CROWN_TAU * H
  const yBot = -0.04 * H
  const spacing = TAU / teeth
  const ringDist = (k: number): number => {
    const m = ((k % teeth) + teeth) % teeth
    return Math.min(m, teeth - m)
  }
  const toothScale = (k: number): number => 1 - 0.12 * ringDist(k)
  const VK = CROWN_VK
  const VN = 1 - Math.sqrt(1 - VK * VK)
  const wallPoint = (alpha: number, y: number, dr: number, out: THREE.Vector3): THREE.Vector3 => {
    const sa = Math.sin(alpha)
    const ca = Math.cos(alpha)
    const f = 0.965 + (0.85 * y) / H
    const ex = rx * f
    const ez = (ca >= 0 ? rzF : rzB) * f
    const nx = sa / ex
    const nz = ca / ez
    const nl = Math.hypot(nx, nz) || 1
    return out.set(head.c.x + ex * sa + (nx / nl) * dr, yBase + y, head.c.z + ez * ca + (nz / nl) * dr)
  }
  // 齿间按正弦重参数化采样（齿尖处加密），U 谷剖面 1 − √(1 − (VK·v)²)
  const na = teeth * perTooth
  const alphas: number[] = []
  const tops: number[] = []
  for (let i = 0; i <= na; i++) {
    const seg = Math.min(teeth - 1, Math.floor(i / perTooth))
    const v = Math.sin((Math.PI / 2) * (-1 + (2 * (i - seg * perTooth)) / perTooth))
    const w = (v + 1) / 2
    alphas.push((seg + w) * spacing)
    const sc = toothScale(seg) + (toothScale(seg + 1) - toothScale(seg)) * w
    tops.push(hb + ht * sc * ((1 - Math.sqrt(1 - VK * VK * v * v)) / VN))
  }
  // 闭合剖面：内底 → 外底 → 外壁 → 圆润顶唇 → 内壁
  const profile = (h: number): ReadonlyArray<readonly [number, number]> => [
    [-tau, yBot],
    [0, yBot],
    [0, yBot + 0.025 * H],
    [0, h - 0.45 * tau],
    [-0.2 * tau, h - 0.1 * tau],
    [-0.5 * tau, h],
    [-0.8 * tau, h - 0.1 * tau],
    [-tau, h - 0.45 * tau],
  ]
  const band = gridGeometry(na, 8, (i, j, p, ref) => {
    const h = tops[i]
    const [dr, y] = profile(h)[j % 8]
    wallPoint(alphas[i], y, dr, p)
    wallPoint(alphas[i], (yBot + h) / 2, -0.5 * tau, ref)
  })
  const parts: SculptPart[] = [{ sw: 'mascotCrown', geo: band }]
  const tip = new THREE.Vector3()
  for (let k = 0; k < teeth; k++) {
    const rb = (CROWN_BALL_R - 0.0045 * ringDist(k)) * H
    wallPoint(k * spacing, hb + ht * toothScale(k), -0.5 * tau, tip)
    const ball = new THREE.SphereGeometry(rb, ballW, ballH)
    ball.translate(tip.x, tip.y + 0.45 * rb, tip.z)
    parts.push({ sw: 'mascotCrownGem', geo: ball })
  }
  return parts
}

interface HeadDetail {
  readonly seg: readonly [number, number]
  readonly eyeArc: number
  readonly nose: readonly [number, number]
  readonly smile: readonly [number, number]
  readonly tongue: readonly [number, number]
  readonly crownPerTooth: number
  readonly ball: readonly [number, number]
}

const HERO_HEAD_DETAIL: HeadDetail = Object.freeze({
  seg: [36, 26] as const,
  eyeArc: 34,
  nose: [12, 10] as const,
  smile: [15, 7] as const,
  tongue: [10, 7] as const,
  crownPerTooth: 10,
  ball: [9, 6] as const,
})

const STATUE_HEAD_DETAIL: HeadDetail = Object.freeze({
  seg: [24, 16] as const,
  eyeArc: 24,
  nose: [9, 8] as const,
  smile: [12, 6] as const,
  tongue: [8, 6] as const,
  crownPerTooth: 7,
  ball: [6, 4] as const,
})

/** 头部总成：白头 + 双吃豆眼（眼心 ±0.20H、上提 0.05H，眼高 21%H）+ 胡萝卜鼻 + 笑弧 + 水滴舌 + 波浪冠。 */
function headParts(head: BunHead, crownPoints: number, d: HeadDetail): SculptPart[] {
  const H = head.H
  const parts: SculptPart[] = [{ sw: 'mascotBody', geo: head.geometry(d.seg[0], d.seg[1]) }]
  for (const side of [-1, 1]) {
    parts.push({ sw: 'mascotEye', geo: pacEyeGeometry(head, side * 0.2 * H, 0.05 * H, 0.072 * H, 0.105 * H, d.eyeArc) })
  }
  parts.push({ sw: 'mascotNose', geo: carrotNoseGeometry(head, d.nose[0], d.nose[1]) })
  parts.push({ sw: 'mascotSmile', geo: smileGeometry(head, d.smile[0], d.smile[1]) })
  parts.push({ sw: 'mascotTongue', geo: tongueGeometry(head, d.tongue[0], d.tongue[1]) })
  parts.push(...crownParts(head, crownPoints, d.crownPerTooth, d.ball[0], d.ball[1]))
  return parts
}

// ─────────────────────────────────────────────────────────────────────────────
// 身体 / 披风 / 手臂 / 权杖
// ─────────────────────────────────────────────────────────────────────────────

interface BodyForm {
  /** 身体椭球中心高度与半轴（前后分深）。 */
  readonly yb: number
  readonly bx: number
  readonly by: number
  readonly bzF: number
  readonly bzB: number
  /** 下腹鼓起量（梨形肚）。 */
  readonly belly: number
}

function bodyPoint(b: BodyForm, phi: number, theta: number, out: THREE.Vector3): THREE.Vector3 {
  const dy = Math.cos(phi)
  const sp = Math.sin(phi)
  const s = 1 + b.belly * Math.exp(-(((dy + 0.35) / 0.5) ** 2))
  const ct = Math.cos(theta)
  return out.set(b.bx * s * sp * Math.sin(theta), b.yb + b.by * dy, (ct >= 0 ? b.bzF : b.bzB) * s * sp * ct)
}

function bodyNormal(b: BodyForm, p: THREE.Vector3, out: THREE.Vector3): THREE.Vector3 {
  const dz = p.z >= 0 ? b.bzF : b.bzB
  return out.set(p.x / (b.bx * b.bx), (p.y - b.yb) / (b.by * b.by), p.z / (dz * dz)).normalize()
}

function bodyGeometry(b: BodyForm, nu: number, nv: number): THREE.BufferGeometry {
  const centre = v3(0, b.yb, 0)
  return gridGeometry(nu, nv, (i, j, p, ref) => {
    bodyPoint(b, (Math.PI * j) / nv, Math.PI + (TAU * i) / nu, p)
    ref.copy(centre)
  })
}

interface CapeForm {
  /** 领口极角（埋入下巴内）。 */
  readonly phi0: number
  /** 前襟 / 后摆下沿极角。 */
  readonly hemFront: number
  readonly hemBack: number
  /** 倒 V 前襟半开角：θo(t) = open0 + open1·t^0.9（t：领口 0 → 下摆 1）。 */
  readonly open0: number
  readonly open1: number
  /** 离体 / 卷边尺度（≈ 头高）。 */
  readonly scale: number
  /** 翻领角宽（rad，自前襟沿 θ 向外铺开）。 */
  readonly lapel: number
  /** 翻领内沿抬起厚度（× scale）。 */
  readonly lapelT: number
}

interface CapeDetail {
  readonly nu: number
  readonly nv: number
  readonly hemRadial: number
  /** 翻领沿前襟 / 横向分段与卷边圆管径向段数。 */
  readonly lapelRows: number
  readonly lapelCols: number
  readonly lapelRadial: number
}

/**
 * 倒 V 前襟红披风：贴身偏移随下摆加大并带 7 折微褶；前襟两侧宽厚外翻翻领（内沿抬起 T、以 0.55T 圆管卷边，
 * 外沿平顺落回披风面，自领口包肩直下、近下摆收薄）；下摆圆润卷边。中间露白胸。
 */
function capeParts(b: BodyForm, c: CapeForm, d: CapeDetail): SculptPart[] {
  const nrm = new THREE.Vector3()
  const openAt = (t: number): number => c.open0 + c.open1 * Math.pow(t, 0.9)
  const thetaAt = (t: number, s: number): number => {
    const o = openAt(t)
    return o + (TAU - 2 * o) * s
  }
  const capeAt = (t: number, theta: number, out: THREE.Vector3): THREE.Vector3 => {
    const hem = c.hemFront + (c.hemBack - c.hemFront) * Math.pow((1 - Math.cos(theta)) / 2, 1.5)
    bodyPoint(b, c.phi0 + t * (hem - c.phi0), theta, out)
    bodyNormal(b, out, nrm)
    const t2 = t * t
    return out.addScaledVector(nrm, c.scale * (0.018 + 0.03 * t2 + 0.0075 * t2 * (1 + Math.sin(7 * theta))))
  }
  const centre = v3(0, b.yb, 0)
  const sheet = gridGeometry(d.nu, d.nv, (i, j, p, ref) => {
    const t = j / d.nv
    capeAt(t, thetaAt(t, i / d.nu), p)
    ref.copy(centre)
  })
  const parts: SculptPart[] = [{ sw: 'mascotCape', geo: sheet }]
  // 下摆卷边：两端圆头，藏进翻领尾端
  const hem: THREE.Vector3[] = []
  const nh = Math.max(8, Math.round(d.nu * 0.6))
  for (let k = 0; k <= nh; k++) hem.push(capeAt(1, thetaAt(1, k / nh), v3(0, 0, 0)))
  parts.push({
    sw: 'mascotCape',
    geo: sculptTube(hem, () => c.scale * 0.014, { radial: d.hemRadial, capStart: true, capEnd: true, capRings: 2 }),
  })
  // 翻领：领口端埋入下巴；近下摆收薄至 0.3T（由下摆卷边盖住）；外沿保留 0.4%·scale 离面防 z 冲突
  const fade = (t: number): number => 1 - 0.7 * THREE.MathUtils.smoothstep(t, 0.8, 1)
  const T = c.scale * c.lapelT
  for (const side of [1, -1]) {
    const thetaL = (t: number, s: number): number => {
      const th = openAt(t) + s * c.lapel
      return side > 0 ? th : TAU - th
    }
    const lift = (t: number, s: number): number => c.scale * 0.004 + T * fade(t) * Math.pow(Math.cos((Math.PI / 2) * s), 0.8)
    const flap = gridGeometry(d.lapelCols, d.lapelRows, (i, j, p, ref) => {
      const t = j / d.lapelRows
      const s = i / d.lapelCols
      capeAt(t, thetaL(t, s), p)
      p.addScaledVector(nrm, lift(t, s))
      ref.copy(centre)
    })
    parts.push({ sw: 'mascotCape', geo: flap })
    const roll: THREE.Vector3[] = []
    for (let j = 0; j <= d.lapelRows; j++) {
      const t = j / d.lapelRows
      const p = capeAt(t, thetaL(t, 0), v3(0, 0, 0))
      roll.push(p.addScaledVector(nrm, 0.5 * lift(t, 0)))
    }
    parts.push({
      sw: 'mascotCape',
      geo: sculptTube(roll, t => 0.55 * lift(t, 0), { radial: d.lapelRadial, capEnd: true, capRings: 2 }),
    })
  }
  return parts
}

interface ArmForm {
  /** 肩根（埋入身体）→ 手端 的控制点（centripetal 样条，无肘折）。 */
  readonly path: ReadonlyArray<readonly [number, number, number]>
  /** 肩根 / 手端半径（smoothstep 收分）。 */
  readonly r0: number
  readonly r1: number
}

interface ArmDetail {
  readonly path: number
  readonly radial: number
  readonly cap: number
}

/** 粗短圆锥雪翅手臂：样条锥管 + 手端一体化半球收口（无手套球 / 拇指）。 */
function armPart(a: ArmForm, d: ArmDetail): SculptPart {
  const curve = new THREE.CatmullRomCurve3(a.path.map(([x, y, z]) => v3(x, y, z)), false, 'centripetal')
  const pts = curve.getPoints(d.path - 1)
  const geo = sculptTube(pts, t => a.r0 + (a.r1 - a.r0) * t * t * (3 - 2 * t), { radial: d.radial, capEnd: true, capRings: d.cap })
  return { sw: 'mascotBody', geo }
}

interface ScepterForm {
  /** 杆底落地点（台面上的杆轴中心）。 */
  readonly foot: THREE.Vector3
  /** 杆轴方向（自落地点向上，内部归一）。 */
  readonly axis: THREE.Vector3
  /** 杖头整体缩放（华夫筒 / 冰淇淋尺寸 × k）。 */
  readonly k: number
  /** 旋顶最高点目标高度（局部 y）：据此沿杆轴反推杖头位置，杆长自动补足至落地点。 */
  readonly topY: number
  /** 落地金圆座半径 / 厚（底面沉入台面 1cm·k）。 */
  readonly footR: number
  readonly footH: number
}

interface ScepterDetail {
  readonly seg: number
  readonly ribbonsPerFamily: number
  readonly ribbonPts: number
  readonly swirlPts: number
  readonly swirlRadial: number
}

/** 杆轴上高度 y 处的点。 */
function scepterRodAt(f: ScepterForm, y: number): THREE.Vector3 {
  const a = f.axis.clone().normalize()
  return f.foot.clone().addScaledVector(a, (y - f.foot.y) / a.y)
}

function geometryMaxY(geo: THREE.BufferGeometry): number {
  const pos = geo.getAttribute('position')
  let m = -Infinity
  for (let i = 0; i < pos.count; i++) m = Math.max(m, pos.getY(i))
  return m
}

/**
 * 落地金杆菱格华夫甜筒权杖（杖头局部沿 +Y，全部尺寸 × k）：
 * 落地金圆座 + 通长金杆 → 金托杯 → 倒锥华夫筒（正反螺旋深色棱成菱格）+ 筒口卷沿 → 奶白圆顶 + 2.75 圈三层旋顶冰淇淋。
 * 杖头按旋顶目标高度沿杆轴定位，金杆自杖头托杯直通落地点（零悬空）。
 */
function scepterParts(f: ScepterForm, d: ScepterDetail): SculptPart[] {
  const k = f.k
  const axis = f.axis.clone().normalize()
  const quat = new THREE.Quaternion().setFromUnitVectors(Y_AXIS, axis)
  const frame = new THREE.Matrix4().compose(new THREE.Vector3(), quat, new THREE.Vector3(k, k, k))
  const head: SculptPart[] = []
  const add = (sw: DrinksPaletteSwatchId, geo: THREE.BufferGeometry): void => {
    geo.applyMatrix4(frame)
    head.push({ sw, geo })
  }
  add('gold', latheGeometry([[0.03, 0.33], [0.07, 0.37], [0.088, 0.42], [0.06, 0.448]], d.seg))
  add('waffle', latheGeometry([[0.014, 0.4], [0.08, 0.56], [0.145, 0.72], [0.21, 0.88]], d.seg))
  const coneR = (y: number): number => 0.014 + ((0.21 - 0.014) * (y - 0.4)) / 0.48
  for (const sigma of [1, -1]) {
    for (let q = 0; q < d.ribbonsPerFamily; q++) {
      const pts: THREE.Vector3[] = []
      for (let s = 0; s < d.ribbonPts; s++) {
        const u = s / (d.ribbonPts - 1)
        const y = 0.45 + 0.415 * u
        const r = coneR(y) + 0.004
        const a = (TAU * q) / d.ribbonsPerFamily + sigma * 1.3 * Math.PI * u
        pts.push(v3(r * Math.cos(a), y, r * Math.sin(a)))
      }
      add('waffleDark', sculptTube(pts, () => 0.009, { radial: 3 }))
    }
  }
  const rim = new THREE.TorusGeometry(0.205, 0.03, 5, d.seg)
  rim.rotateX(Math.PI / 2)
  rim.translate(0, 0.88, 0)
  add('waffle', rim)
  add('softServe', latheGeometry([[0.205, 0.87], [0.18, 0.93], [0.11, 0.972], [0, 0.99]], d.seg))
  const swirl: THREE.Vector3[] = []
  for (let s = 0; s < d.swirlPts; s++) {
    const u = s / (d.swirlPts - 1)
    const a = TAU * 2.75 * u
    const rh = 0.14 * Math.pow(1 - u, 0.9)
    swirl.push(v3(rh * Math.cos(a), 0.93 + 0.44 * u, rh * Math.sin(a)))
  }
  add('softServe', sculptTube(swirl, t => 0.085 - 0.055 * t, { radial: d.swirlRadial, capStart: true, capEnd: true, capRings: 2 }))
  // 杖头沿杆轴定位：旋顶最高点精确落在 topY
  let top = -Infinity
  for (const p of head) top = Math.max(top, geometryMaxY(p.geo))
  const origin = scepterRodAt(f, f.topY - top)
  for (const p of head) p.geo.translate(origin.x, origin.y, origin.z)
  // 通长金杆：落地点 → 托杯内（0.42k），杆底藏入落地圆座
  const rodLen = origin.clone().sub(f.foot).length() + 0.42 * k
  const rod = new THREE.CylinderGeometry(0.035 * k, 0.035 * k, rodLen, 8, 1, true)
  rod.translate(0, rodLen / 2, 0)
  rod.applyMatrix4(new THREE.Matrix4().compose(f.foot, quat, new THREE.Vector3(1, 1, 1)))
  const disc = new THREE.CylinderGeometry(f.footR, f.footR * 1.1, f.footH, 12, 1)
  disc.translate(f.foot.x, f.foot.y + f.footH / 2 - 0.01 * k, f.foot.z)
  return [{ sw: 'gold', geo: disc }, { sw: 'gold', geo: rod }, ...head]
}

// ─────────────────────────────────────────────────────────────────────────────
// 成品：转角半身招牌 / 室内站姿立像
// ─────────────────────────────────────────────────────────────────────────────

/** 半身招牌裙台顶面高出雕塑局部原点（= 裙台底面）的高度（m）。 */
export const SCULPT_HERO_SKIRT_TOP_M = 0.56
/** 半身招牌头底（下巴）局部高度：头心 = 此值 + 0.48H。 */
const HERO_CHIN_Y = 1.27
/** 半身招牌权杖旋顶高出冠顶珠的量（× 头高 H）。 */
const HERO_SCEPTER_OVER_CROWN = 0.13
/** 半身招牌握杖高度（局部 m）：杆中段（落地点 0.56 与托杯 ≈2.08 之间）。 */
const HERO_GRIP_Y = 1.4

/**
 * 45° 转角贴合参数（mesh.ts 提供）。局部 X / Z 记作 u / w，雕塑沿转角对角线外移 d 后：
 * 离西立面 dx = (u + w + d)/√2、离北立面 dz = (−u + w + d)/√2（相对 2F 转角）。
 */
export interface HeroCornerFit {
  /** 全部顶点须满足 w + |u| + d ≥ clearM（= 背板前表面 (gap + 厚)·√2 + 余量）。 */
  readonly clearM: number
  /** 权杖落地点（相对 2F 转角，世界轴向）：沿北立面 dx（负 = 远离转角）、离北立面 dz（落在 L 形裙台北臂上）。 */
  readonly scepterFootDx: number
  readonly scepterFootDz: number
}

export interface HeroSculpture {
  /** 头部总成（头 + 冠 + 五官），局部坐标。 */
  readonly headParts: SculptPart[]
  /** 身体 + 披风 + 双臂。 */
  readonly bodyParts: SculptPart[]
  readonly scepterParts: SculptPart[]
  readonly headCenter: THREE.Vector3
  readonly headWidthM: number
  readonly headHeightM: number
  readonly headDepthM: number
  /** 沿转角对角线外移量 d（m）：全部顶点恰满足 w + |u| + d ≥ fit.clearM。 */
  readonly cornerOffsetM: number
}

function minCornerDiag(parts: readonly SculptPart[]): number {
  let m = Infinity
  for (const p of parts) {
    const pos = p.geo.getAttribute('position')
    for (let i = 0; i < pos.count; i++) m = Math.min(m, pos.getZ(i) + Math.abs(pos.getX(i)))
  }
  return m
}

/**
 * 转角半身大头招牌雕塑（局部原点 = 身体中轴 × 裙台底面，面向 +Z）：
 * 敦实宽半身（肩腹宽 ≈ 1.13 × 头宽）下沿埋入裙台 3cm，宽厚翻领红披风露白胸；
 * 右手（−X，观众左）自宽肩短平伸出握住近竖直落地甜筒权杖中段 —— L 形裙台仅 0.735m 宽，身侧竖杆只能落在
 * 裙台北臂上（身体中面后方 ≈0.8m），故右臂沿北立面短平侧伸、略向后收；左手（+X）贴圆肚右侧斜向下垂。
 */
export function buildHeroSculpture(headWidthM: number, crownPoints: number, fit: HeroCornerFit): HeroSculpture {
  const H = headWidthM / SCULPT_HEAD_WIDTH_PER_HEIGHT
  const head = new BunHead(H, v3(0, HERO_CHIN_Y + HEAD_BOT * H, 0.28))
  const heads = headParts(head, crownPoints, HERO_HEAD_DETAIL)
  const body: BodyForm = { yb: 1.15, bx: 1.04, by: 0.62, bzF: 0.74, bzB: 0.36, belly: 0.03 }
  const bodyParts: SculptPart[] = [{ sw: 'mascotBody', geo: bodyGeometry(body, 20, 14) }]
  bodyParts.push(
    ...capeParts(
      body,
      { phi0: 0.62, hemFront: 1.9, hemBack: 2.45, open0: 0.26, open1: 0.78, scale: 1.6, lapel: 0.34, lapelT: 0.032 },
      { nu: 30, nv: 9, hemRadial: 5, lapelRows: 10, lapelCols: 4, lapelRadial: 6 },
    ),
  )
  const armDetail: ArmDetail = { path: 10, radial: 10, cap: 3 }
  // 左手（+X）：肩根埋入身体，贴圆肚右侧斜向下垂（内半径埋入肚侧 / 披风）
  bodyParts.push(armPart({ path: [[0.62, 1.5, -0.02], [0.95, 1.33, 0.08], [1.1, 1.08, 0.2], [1.06, 0.86, 0.3]], r0: 0.26, r1: 0.175 }, armDetail))
  // 对角外移量 d 由头 / 身 / 披风 / 左臂决定（右臂与权杖位于北臂带内，不构成约束）
  const d = fit.clearM - minCornerDiag([...heads, ...bodyParts])
  const scepterForm: ScepterForm = {
    foot: v3(
      (fit.scepterFootDx - fit.scepterFootDz) / Math.SQRT2,
      SCULPT_HERO_SKIRT_TOP_M,
      (fit.scepterFootDx + fit.scepterFootDz) / Math.SQRT2 - d,
    ),
    axis: v3(-0.02, 1, 0.02),
    k: 1.24,
    topY: head.c.y + (SCULPT_CROWN_TOP_PER_HEIGHT + HERO_SCEPTER_OVER_CROWN) * H,
    footR: 0.1,
    footH: 0.05,
  }
  // 右手（−X）：宽肩短平伸出，半球手端包住杆中段
  const grip = scepterRodAt(scepterForm, HERO_GRIP_Y)
  const s1 = v3(-0.92, 1.47, -0.22)
  const s2 = s1.clone().lerp(grip, 0.55).add(v3(-0.04, 0, 0))
  bodyParts.push(armPart({ path: [[-0.62, 1.5, -0.06], [s1.x, s1.y, s1.z], [s2.x, s2.y, s2.z], [grip.x, grip.y, grip.z]], r0: 0.26, r1: 0.175 }, armDetail))
  const scepter = scepterParts(scepterForm, { seg: 14, ribbonsPerFamily: 4, ribbonPts: 8, swirlPts: 30, swirlRadial: 6 })
  return {
    headParts: heads,
    bodyParts,
    scepterParts: scepter,
    headCenter: head.c.clone(),
    headWidthM: H * SCULPT_HEAD_WIDTH_PER_HEIGHT,
    headHeightM: H,
    headDepthM: H * SCULPT_HEAD_DEPTH_PER_HEIGHT,
    cornerOffsetM: Math.max(d, fit.clearM - minCornerDiag([...heads, ...bodyParts, ...scepter])),
  }
}

/** 立像薄白圆盘底座半径（局部单位，头高 = 1）。 */
export const SCULPT_STATUE_PEDESTAL_R = 0.62
/** 立像头心局部高度（头高 = 1）。 */
const STATUE_HEAD_Y = 1.67
/** 立像冠顶（前中齿白珠顶）局部高度：mesh.ts 据此按冠顶高度整体缩放（权杖旋顶略高于冠顶，不参与缩放基准）。 */
export const SCULPT_STATUE_CROWN_TOP = STATUE_HEAD_Y + SCULPT_CROWN_TOP_PER_HEIGHT

/**
 * 室内站姿立像（局部单位：头高 = 1，原点 = 底座地面中心，面向 +Z；mesh.ts 按冠顶高度整体缩放）：
 * 头 : 身 ≈ 1 : 1.29，白肚坐薄白圆盘（红腰线），宽厚翻领红披风；左手（+X，室内迎客侧）短平伸出握住近竖直落地
 * 甜筒权杖中段（杆底落在圆盘顶面 y = 0.07，旋顶略高于冠顶）；右手（−X）贴圆肚自然斜垂。
 */
export function buildMascotStatueParts(crownPoints: number): SculptPart[] {
  const parts: SculptPart[] = []
  const disc = new THREE.CylinderGeometry(SCULPT_STATUE_PEDESTAL_R, SCULPT_STATUE_PEDESTAL_R + 0.02, 0.07, 28, 1)
  disc.translate(0, 0.035, 0)
  parts.push({ sw: 'pedestal', geo: disc })
  const band = new THREE.CylinderGeometry(SCULPT_STATUE_PEDESTAL_R + 0.024, SCULPT_STATUE_PEDESTAL_R + 0.024, 0.024, 28, 1, true)
  band.translate(0, 0.036, 0)
  parts.push({ sw: 'pedestalBand', geo: band })
  const body: BodyForm = { yb: 0.665, bx: 0.54, by: 0.645, bzF: 0.5, bzB: 0.47, belly: 0.05 }
  parts.push({ sw: 'mascotBody', geo: bodyGeometry(body, 16, 11) })
  parts.push(...headParts(new BunHead(1, v3(0, STATUE_HEAD_Y, 0.03)), crownPoints, STATUE_HEAD_DETAIL))
  parts.push(
    ...capeParts(
      body,
      { phi0: 0.4, hemFront: 1.95, hemBack: 2.55, open0: 0.24, open1: 0.75, scale: 1, lapel: 0.32, lapelT: 0.032 },
      { nu: 20, nv: 6, hemRadial: 4, lapelRows: 6, lapelCols: 3, lapelRadial: 5 },
    ),
  )
  // 权杖：杆底落在圆盘顶面（离轴 0.56 < 盘半径 0.62 − 圆座 0.055），外倾 6.6° 绕开肚侧 / 大头，杖头 × 0.83
  const scepterForm: ScepterForm = {
    foot: v3(0.545, 0.07, -0.13),
    axis: v3(0.116, 1, 0),
    k: 0.83,
    topY: SCULPT_STATUE_CROWN_TOP + 0.04,
    footR: 0.05,
    footH: 0.035,
  }
  const armDetail: ArmDetail = { path: 8, radial: 7, cap: 2 }
  const grip = scepterRodAt(scepterForm, 1.0)
  // 左手（+X）：短平伸出握杆中段；右手（−X）：贴圆肚左侧斜垂（内半径埋入肚侧 / 披风）
  parts.push(armPart({ path: [[0.36, 1.06, -0.02], [0.5, 1.03, -0.06], [grip.x, grip.y, grip.z]], r0: 0.16, r1: 0.11 }, armDetail))
  parts.push(armPart({ path: [[-0.36, 1.06, 0], [-0.56, 0.92, 0.08], [-0.62, 0.72, 0.18], [-0.56, 0.56, 0.26]], r0: 0.16, r1: 0.11 }, armDetail))
  parts.push(...scepterParts(scepterForm, { seg: 10, ribbonsPerFamily: 2, ribbonPts: 6, swirlPts: 18, swirlRadial: 5 }))
  return parts
}
