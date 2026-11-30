/**
 * 公交模型几何拼装工具（IDOK-639 M2）。
 *
 * 所有静态部件在模块初始化时一次性写入 `GeoBuilder`，最终合并为少量共享 BufferGeometry：
 *  - `color` 顶点色（sRGB hex → 线性）承担同材质内的分色；
 *  - `aGlow`（vec4）= 夜间自发光 rgb × 增益，w = 白天保留比例，由 materials.ts 的 uNight 着色器钩子读取。
 * 仅在建模阶段分配内存；运行期动画不触碰这里。
 */
import * as THREE from 'three'

/** UV 子矩形：u0, v0（下）, u1, v1（上）。 */
export type UvRect = readonly [number, number, number, number]
export const FULL_UV: UvRect = [0, 0, 1, 1]

/** 平面轮廓路径点（XZ），n 为朝外法线；约定 outward = (-tz, tx)，即右侧(-X)向 +Z 前进。 */
export interface PathPt {
  readonly x: number
  readonly z: number
  readonly nx: number
  readonly nz: number
}

/** 截面轮廓 [outwardOffset, y]，自下而上。 */
export type Profile = readonly (readonly [number, number])[]

/** box() 跳过面掩码 */
export const SKIP_PX = 1
export const SKIP_NX = 2
export const SKIP_PY = 4
export const SKIP_NY = 8
export const SKIP_PZ = 16
export const SKIP_NZ = 32

const _pv = new THREE.Vector3()
const _nv = new THREE.Vector3()
const _nmat = new THREE.Matrix3()
const _col = new THREE.Color()
const _mat = new THREE.Matrix4()
const _mat2 = new THREE.Matrix4()
const _quat = new THREE.Quaternion()
const _eul = new THREE.Euler()
const _pos = new THREE.Vector3()
const _scl = new THREE.Vector3()
const _dir = new THREE.Vector3()
const _yAxis = new THREE.Vector3(0, 1, 0)

/** 共享临时变换（立即消费，勿持有）。欧拉顺序 YXZ，缩放先于旋转。 */
export function xf(
  x: number,
  y: number,
  z: number,
  rx = 0,
  ry = 0,
  rz = 0,
  sx = 1,
  sy = 1,
  sz = 1,
): THREE.Matrix4 {
  _eul.set(rx, ry, rz, 'YXZ')
  _quat.setFromEuler(_eul)
  _pos.set(x, y, z)
  _scl.set(sx, sy, sz)
  return _mat.compose(_pos, _quat, _scl)
}

/** 共享临时变换：局部 +Y 对齐线段 a→b，原点位于中点（圆柱/胶囊用）。 */
export function xfSeg(ax: number, ay: number, az: number, bx: number, by: number, bz: number, sx = 1, sz = 1): THREE.Matrix4 {
  _dir.set(bx - ax, by - ay, bz - az)
  const len = _dir.length() || 1
  _dir.multiplyScalar(1 / len)
  _quat.setFromUnitVectors(_yAxis, _dir)
  _pos.set((ax + bx) * 0.5, (ay + by) * 0.5, (az + bz) * 0.5)
  _scl.set(sx, 1, sz)
  return _mat.compose(_pos, _quat, _scl)
}

export function segLength(ax: number, ay: number, az: number, bx: number, by: number, bz: number): number {
  return Math.hypot(bx - ax, by - ay, bz - az)
}

/** 父坐标系 × 局部变换（共享临时矩阵 _mat2，立即消费）。 */
export function inFrame(frame: THREE.Matrix4, local: THREE.Matrix4): THREE.Matrix4 {
  return _mat2.multiplyMatrices(frame, local)
}

export class GeoBuilder {
  private readonly pos: number[] = []
  private readonly nor: number[] = []
  private readonly uvs: number[] = []
  private readonly col: number[] = []
  private readonly glw: number[] = []
  private readonly idx: number[] = []
  private r = 1
  private g = 1
  private b = 1
  private gr = 0
  private gg = 0
  private gb = 0
  private gd = 0

  get count(): number {
    return this.pos.length / 3
  }

  /** 基础反照率（sRGB hex），并清除自发光。 */
  plain(hex: number): this {
    _col.setHex(hex)
    this.r = _col.r
    this.g = _col.g
    this.b = _col.b
    this.gr = 0
    this.gg = 0
    this.gb = 0
    this.gd = 0
    return this
  }

  /** 夜间自发光（sRGB hex × gain），day = 白天保留比例。需在 plain() 之后调用。 */
  glow(hex: number, gain: number, day = 0): this {
    _col.setHex(hex)
    this.gr = _col.r * gain
    this.gg = _col.g * gain
    this.gb = _col.b * gain
    this.gd = day
    return this
  }

  vtx(x: number, y: number, z: number, nx: number, ny: number, nz: number, u: number, v: number): number {
    this.pos.push(x, y, z)
    this.nor.push(nx, ny, nz)
    this.uvs.push(u, v)
    this.col.push(this.r, this.g, this.b)
    this.glw.push(this.gr, this.gg, this.gb, this.gd)
    return this.pos.length / 3 - 1
  }

  tri(a: number, b: number, c: number): void {
    this.idx.push(a, b, c)
  }

  /** 四边形：a 左下、b 右下、c 右上、d 左上（自正面看逆时针），平面法线。 */
  quad(
    ax: number, ay: number, az: number,
    bx: number, by: number, bz: number,
    cx: number, cy: number, cz: number,
    dx: number, dy: number, dz: number,
    uv: UvRect = FULL_UV,
  ): this {
    const ux = bx - ax
    const uy = by - ay
    const uz = bz - az
    const wx = cx - ax
    const wy = cy - ay
    const wz = cz - az
    let nx = uy * wz - uz * wy
    let ny = uz * wx - ux * wz
    let nz = ux * wy - uy * wx
    const l = Math.hypot(nx, ny, nz) || 1
    nx /= l
    ny /= l
    nz /= l
    const i0 = this.vtx(ax, ay, az, nx, ny, nz, uv[0], uv[1])
    const i1 = this.vtx(bx, by, bz, nx, ny, nz, uv[2], uv[1])
    const i2 = this.vtx(cx, cy, cz, nx, ny, nz, uv[2], uv[3])
    const i3 = this.vtx(dx, dy, dz, nx, ny, nz, uv[0], uv[3])
    this.idx.push(i0, i1, i2, i0, i2, i3)
    return this
  }

  /** 自动定向四边形：保证法线与 (fx, fy, fz) 同向。 */
  quadFacing(
    ax: number, ay: number, az: number,
    bx: number, by: number, bz: number,
    cx: number, cy: number, cz: number,
    dx: number, dy: number, dz: number,
    fx: number, fy: number, fz: number,
  ): this {
    const ux = bx - ax
    const uy = by - ay
    const uz = bz - az
    const wx = cx - ax
    const wy = cy - ay
    const wz = cz - az
    const nx = uy * wz - uz * wy
    const ny = uz * wx - ux * wz
    const nz = ux * wy - uy * wx
    if (nx * fx + ny * fy + nz * fz >= 0) {
      return this.quad(ax, ay, az, bx, by, bz, cx, cy, cz, dx, dy, dz)
    }
    return this.quad(bx, by, bz, ax, ay, az, dx, dy, dz, cx, cy, cz)
  }

  /** x 平面矩形，facing = 法线 ±X。u 沿观察者右手、v 向上。 */
  rectX(x: number, za: number, zb: number, ya: number, yb: number, facing: number, uv: UvRect = FULL_UV): this {
    const z0 = Math.min(za, zb)
    const z1 = Math.max(za, zb)
    const y0 = Math.min(ya, yb)
    const y1 = Math.max(ya, yb)
    if (facing > 0) return this.quad(x, y0, z1, x, y0, z0, x, y1, z0, x, y1, z1, uv)
    return this.quad(x, y0, z0, x, y0, z1, x, y1, z1, x, y1, z0, uv)
  }

  /** z 平面矩形，facing = 法线 ±Z。 */
  rectZ(z: number, xa: number, xb: number, ya: number, yb: number, facing: number, uv: UvRect = FULL_UV): this {
    const x0 = Math.min(xa, xb)
    const x1 = Math.max(xa, xb)
    const y0 = Math.min(ya, yb)
    const y1 = Math.max(ya, yb)
    if (facing > 0) return this.quad(x0, y0, z, x1, y0, z, x1, y1, z, x0, y1, z, uv)
    return this.quad(x1, y0, z, x0, y0, z, x0, y1, z, x1, y1, z, uv)
  }

  /** y 平面矩形，facing = 法线 ±Y。 */
  rectY(y: number, xa: number, xb: number, za: number, zb: number, facing: number, uv: UvRect = FULL_UV): this {
    const x0 = Math.min(xa, xb)
    const x1 = Math.max(xa, xb)
    const z0 = Math.min(za, zb)
    const z1 = Math.max(za, zb)
    if (facing > 0) return this.quad(x0, y, z1, x1, y, z1, x1, y, z0, x0, y, z0, uv)
    return this.quad(x0, y, z0, x1, y, z0, x1, y, z1, x0, y, z1, uv)
  }

  /** 轴对齐盒（可跳过不可见面）。 */
  box(xa: number, xb: number, ya: number, yb: number, za: number, zb: number, skip = 0): this {
    const x0 = Math.min(xa, xb)
    const x1 = Math.max(xa, xb)
    const y0 = Math.min(ya, yb)
    const y1 = Math.max(ya, yb)
    const z0 = Math.min(za, zb)
    const z1 = Math.max(za, zb)
    if (!(skip & SKIP_PX)) this.rectX(x1, z0, z1, y0, y1, 1)
    if (!(skip & SKIP_NX)) this.rectX(x0, z0, z1, y0, y1, -1)
    if (!(skip & SKIP_PY)) this.rectY(y1, x0, x1, z0, z1, 1)
    if (!(skip & SKIP_NY)) this.rectY(y0, x0, x1, z0, z1, -1)
    if (!(skip & SKIP_PZ)) this.rectZ(z1, x0, x1, y0, y1, 1)
    if (!(skip & SKIP_NZ)) this.rectZ(z0, x0, x1, y0, y1, -1)
    return this
  }

  /** 并入一个临时几何体（变换后写入，并释放源几何体）。 */
  add(geo: THREE.BufferGeometry, m: THREE.Matrix4 | null = null, uv: UvRect | null = null): this {
    const pa = geo.getAttribute('position')
    const na = geo.hasAttribute('normal') ? geo.getAttribute('normal') : null
    const ua = geo.hasAttribute('uv') ? geo.getAttribute('uv') : null
    if (m) _nmat.getNormalMatrix(m)
    const base = this.count
    for (let i = 0; i < pa.count; i++) {
      _pv.fromBufferAttribute(pa, i)
      if (m) _pv.applyMatrix4(m)
      if (na) {
        _nv.fromBufferAttribute(na, i)
        if (m) _nv.applyMatrix3(_nmat)
        _nv.normalize()
      } else {
        _nv.set(0, 1, 0)
      }
      let u = ua ? ua.getX(i) : 0
      let v = ua ? ua.getY(i) : 0
      if (uv) {
        u = uv[0] + u * (uv[2] - uv[0])
        v = uv[1] + v * (uv[3] - uv[1])
      }
      this.vtx(_pv.x, _pv.y, _pv.z, _nv.x, _nv.y, _nv.z, u, v)
    }
    const flip = m ? m.determinant() < 0 : false
    const index = geo.getIndex()
    if (index) {
      for (let i = 0; i + 2 < index.count; i += 3) {
        const a = base + index.getX(i)
        const b = base + index.getX(i + 1)
        const c = base + index.getX(i + 2)
        if (flip) this.idx.push(a, c, b)
        else this.idx.push(a, b, c)
      }
    } else {
      for (let i = 0; i + 2 < pa.count; i += 3) {
        if (flip) this.idx.push(base + i, base + i + 2, base + i + 1)
        else this.idx.push(base + i, base + i + 1, base + i + 2)
      }
    }
    geo.dispose()
    return this
  }

  boxM(sx: number, sy: number, sz: number, m: THREE.Matrix4): this {
    return this.add(new THREE.BoxGeometry(sx, sy, sz), m)
  }

  /** 圆柱（局部 Y 轴）。 */
  cyl(r: number, h: number, seg: number, m: THREE.Matrix4, rTop = r, open = false): this {
    return this.add(new THREE.CylinderGeometry(rTop, r, h, seg, 1, open), m)
  }

  sphere(r: number, m: THREE.Matrix4, ws = 14, hs = 10, thetaLen = Math.PI): this {
    return this.add(new THREE.SphereGeometry(r, ws, hs, 0, Math.PI * 2, 0, thetaLen), m)
  }

  /** 线段间圆柱。 */
  rod(ax: number, ay: number, az: number, bx: number, by: number, bz: number, r: number, seg = 8): this {
    const len = segLength(ax, ay, az, bx, by, bz)
    return this.cyl(r, len, seg, xfSeg(ax, ay, az, bx, by, bz))
  }

  /** 线段间胶囊（可椭圆截面）。 */
  capsule(ax: number, ay: number, az: number, bx: number, by: number, bz: number, r: number, sx = 1, sz = 1): this {
    const len = Math.max(0.001, segLength(ax, ay, az, bx, by, bz))
    return this.add(new THREE.CapsuleGeometry(r, len, 4, 10), xfSeg(ax, ay, az, bx, by, bz, sx, sz))
  }

  /** 沿平面路径扫掠截面（车身倒角、保险杠、风挡等）。inward = 法线朝内（车厢内饰面）。 */
  sweep(path: readonly PathPt[], profile: Profile, smooth = true, inward = false): this {
    const flipSign = inward ? -1 : 1
    const nP = profile.length
    if (nP < 2 || path.length < 2) return this
    const sn: number[] = []
    for (let k = 0; k < nP - 1; k++) {
      const dO = profile[k + 1][0] - profile[k][0]
      const dY = profile[k + 1][1] - profile[k][1]
      const l = Math.hypot(dO, dY) || 1
      sn.push(dY / l, -dO / l)
    }
    const vn: number[] = []
    for (let j = 0; j < nP; j++) {
      let o = 0
      let y = 0
      if (j > 0) {
        o += sn[2 * (j - 1)]
        y += sn[2 * (j - 1) + 1]
      }
      if (j < nP - 1) {
        o += sn[2 * j]
        y += sn[2 * j + 1]
      }
      const l = Math.hypot(o, y) || 1
      vn.push(o / l, y / l)
    }
    let total = 0
    const acc: number[] = [0]
    for (let i = 1; i < path.length; i++) {
      total += Math.hypot(path[i].x - path[i - 1].x, path[i].z - path[i - 1].z)
      acc.push(total)
    }
    const inv = total > 0 ? 1 / total : 0
    for (let k = 0; k < nP - 1; k++) {
      const base = this.count
      for (let i = 0; i < path.length; i++) {
        const p = path[i]
        for (let r = k; r <= k + 1; r++) {
          const no = smooth ? vn[2 * r] : sn[2 * k]
          const ny = smooth ? vn[2 * r + 1] : sn[2 * k + 1]
          const out = profile[r][0]
          const y = profile[r][1]
          let nx = p.nx * no
          let nz = p.nz * no
          let nyy = ny
          const l = (Math.hypot(nx, nyy, nz) || 1) * flipSign
          nx /= l
          nyy /= l
          nz /= l
          this.vtx(p.x + p.nx * out, y, p.z + p.nz * out, nx, nyy, nz, acc[i] * inv, r === k ? 0 : 1)
        }
      }
      for (let i = 0; i < path.length - 1; i++) {
        const a = base + 2 * i
        const d = a + 1
        const b = base + 2 * (i + 1)
        const c = b + 1
        if (inward) this.idx.push(a, c, b, a, d, c)
        else this.idx.push(a, b, c, a, c, d)
      }
    }
    return this
  }

  /** x 平面多边形（pts = [z, y]），自动三角化并按 facing 定向。 */
  polyX(
    x: number,
    pts: readonly (readonly [number, number])[],
    facing: number,
    uvFn: ((z: number, y: number) => readonly [number, number]) | null = null,
  ): this {
    const contour = pts.map(p => new THREE.Vector2(p[0], p[1]))
    const tris = THREE.ShapeUtils.triangulateShape(contour, [])
    const base = this.count
    for (const p of pts) {
      const uv = uvFn ? uvFn(p[0], p[1]) : null
      this.vtx(x, p[1], p[0], facing > 0 ? 1 : -1, 0, 0, uv ? uv[0] : 0, uv ? uv[1] : 0)
    }
    for (const t of tris) {
      const i0 = t[0]
      const i1 = t[1]
      const i2 = t[2]
      const area = (pts[i1][0] - pts[i0][0]) * (pts[i2][1] - pts[i0][1]) - (pts[i2][0] - pts[i0][0]) * (pts[i1][1] - pts[i0][1])
      const ok = facing < 0 ? area > 0 : area < 0
      if (ok) this.idx.push(base + i0, base + i1, base + i2)
      else this.idx.push(base + i0, base + i2, base + i1)
    }
    return this
  }

  /** z 平面多边形（pts = [x, y]）。 */
  polyZ(z: number, pts: readonly (readonly [number, number])[], facing: number): this {
    const contour = pts.map(p => new THREE.Vector2(p[0], p[1]))
    const tris = THREE.ShapeUtils.triangulateShape(contour, [])
    const base = this.count
    for (const p of pts) this.vtx(p[0], p[1], z, 0, 0, facing > 0 ? 1 : -1, 0.5, 0.5)
    for (const t of tris) {
      const i0 = t[0]
      const i1 = t[1]
      const i2 = t[2]
      const area = (pts[i1][0] - pts[i0][0]) * (pts[i2][1] - pts[i0][1]) - (pts[i2][0] - pts[i0][0]) * (pts[i1][1] - pts[i0][1])
      const ok = facing > 0 ? area > 0 : area < 0
      if (ok) this.idx.push(base + i0, base + i1, base + i2)
      else this.idx.push(base + i0, base + i2, base + i1)
    }
    return this
  }

  /** y 平面多边形（pts = [x, z]）。 */
  polyY(y: number, pts: readonly (readonly [number, number])[], facing: number): this {
    const contour = pts.map(p => new THREE.Vector2(p[0], p[1]))
    const tris = THREE.ShapeUtils.triangulateShape(contour, [])
    const base = this.count
    for (const p of pts) this.vtx(p[0], y, p[1], 0, facing > 0 ? 1 : -1, 0, 0.5, 0.5)
    for (const t of tris) {
      const i0 = t[0]
      const i1 = t[1]
      const i2 = t[2]
      const area = (pts[i1][0] - pts[i0][0]) * (pts[i2][1] - pts[i0][1]) - (pts[i2][0] - pts[i0][0]) * (pts[i1][1] - pts[i0][1])
      const ok = facing > 0 ? area < 0 : area > 0
      if (ok) this.idx.push(base + i0, base + i1, base + i2)
      else this.idx.push(base + i0, base + i2, base + i1)
    }
    return this
  }

  build(): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry()
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3))
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.nor, 3))
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uvs, 2))
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.col, 3))
    g.setAttribute('aGlow', new THREE.Float32BufferAttribute(this.glw, 4))
    g.setIndex(
      this.count > 65535 ? new THREE.Uint32BufferAttribute(this.idx, 1) : new THREE.Uint16BufferAttribute(this.idx, 1),
    )
    g.computeBoundingBox()
    g.computeBoundingSphere()
    return g
  }
}

// ---------------------------------------------------------------------------
// 平面路径
// ---------------------------------------------------------------------------

function pushPt(out: PathPt[], p: PathPt): void {
  const last = out[out.length - 1]
  if (last && Math.abs(last.x - p.x) + Math.abs(last.z - p.z) < 1e-6) return
  out.push(p)
}

/** 圆弧（角度递减 → 法线朝外）。角度自 +X 向 +Z 计。 */
export function pathArc(out: PathPt[], cx: number, cz: number, r: number, a0: number, a1: number, steps: number): void {
  for (let i = 0; i <= steps; i++) {
    const a = a0 + (a1 - a0) * (i / steps)
    const c = Math.cos(a)
    const s = Math.sin(a)
    pushPt(out, { x: cx + r * c, z: cz + r * s, nx: c, nz: s })
  }
}

export function pathLine(out: PathPt[], x0: number, z0: number, x1: number, z1: number): void {
  const l = Math.hypot(x1 - x0, z1 - z0) || 1
  const tx = (x1 - x0) / l
  const tz = (z1 - z0) / l
  pushPt(out, { x: x0, z: z0, nx: -tz, nz: tx })
  pushPt(out, { x: x1, z: z1, nx: -tz, nz: tx })
}

/** 闭合圆角矩形环（右侧 -X 自后向前起步）。 */
export function roundedLoop(hw: number, hl: number, r: number, cz: number, steps: number): PathPt[] {
  const out: PathPt[] = []
  const ix = hw - r
  const iz = hl - r
  pathLine(out, -hw, cz - iz, -hw, cz + iz)
  pathArc(out, -ix, cz + iz, r, Math.PI, Math.PI * 0.5, steps)
  pathLine(out, -ix, cz + hl, ix, cz + hl)
  pathArc(out, ix, cz + iz, r, Math.PI * 0.5, 0, steps)
  pathLine(out, hw, cz + iz, hw, cz - iz)
  pathArc(out, ix, cz - iz, r, 0, -Math.PI * 0.5, steps)
  pathLine(out, ix, cz - hl, -ix, cz - hl)
  pathArc(out, -ix, cz - iz, r, -Math.PI * 0.5, -Math.PI, steps)
  // 闭合：末点 == 起点（扫掠需要首尾相接）
  out.push(out[0])
  return out
}

/** 路径整体内缩后的多边形顶点（[x, z]，去掉闭合重复点）。 */
export function insetPolygon(path: readonly PathPt[], inset: number): [number, number][] {
  const pts: [number, number][] = []
  const n = path.length
  const closed = n > 1 && Math.abs(path[0].x - path[n - 1].x) + Math.abs(path[0].z - path[n - 1].z) < 1e-6
  const lim = closed ? n - 1 : n
  for (let i = 0; i < lim; i++) {
    const p = path[i]
    const x = p.x - p.nx * inset
    const z = p.z - p.nz * inset
    const last = pts[pts.length - 1]
    if (last && Math.abs(last[0] - x) + Math.abs(last[1] - z) < 1e-6) continue
    pts.push([x, z])
  }
  return pts
}
