import { Euler, Matrix4, Quaternion, Vector3, type Object3D } from 'three'
import { FIST, RELAXED, SQUEEZE } from '../emote/presets'
import { curlAdd, shapeHand, type Bind, type Digits } from '../emote/rig'
import type { AvatarJointName, AvatarRig } from '../walk/avatar-rig'
import { timing, type Fighter, type Phase } from './state'

// IDOK-603 拳击全身姿态。
// 程序化后 avatar-rig 每帧把全部骨骼复位到 bind，再按 11 个关节叠加，所以这里每帧写满 11 个关节。
// 手腕 / 脚踝用解析双骨 IK 求解（几何取 figure_m 骨架，三套人物共用 bind），
// 拳路、受击都只描述「手腕 / 脚落点 + 躯干角度」，再由 IK 反解成关节角。
// 手指走 IDOK-601 统一手模契约（emote/rig.shapeHand + presets 配方），每个 rig 首帧烘焙一次，运行时只 slerp。
// 每帧零分配：所有临时量都是模块级 scratch。

const v3 = (x: number, y: number, z: number) => new Vector3(x, y, z)
// —— 骨架（角色空间：-Z 前，+Y 上，左 -X）——
const PELVIS = v3(0, 0.9167, 0.0501)
const SPINE1 = v3(0, 1.0174, 0.0241)
const SPINE2 = v3(0, 1.1405, 0.0088)
const SPINE3 = v3(0, 1.2817, 0.0132)
const NECK = v3(0, 1.4524, 0.051)
const HEAD = v3(0, 1.5686, -0.0119)
const SHOULDER = [v3(-0.174, 1.446, 0.065), v3(0.174, 1.446, 0.065)]
const HIP = [v3(-0.089, 0.932, -0.0014), v3(0.089, 0.932, -0.0014)]
const UPPER = 0.2966,
  FORE = 0.2798,
  REACH = UPPER + FORE,
  THIGH = 0.4066,
  SHIN = 0.4332
const DROP = Math.PI * 0.48 // avatar-rig ARMS_DROP_ANGLE：关节全 0 时手臂自然下垂
const D0 = [v3(-Math.cos(DROP), -Math.sin(DROP), 0), v3(Math.cos(DROP), -Math.sin(DROP), 0)]
const T0 = v3(0, -0.999, -0.0436).normalize() // 大腿静止方向
const T2 = v3(0, T0.z, -T0.y) // 矢状面内垂直于大腿、朝后（屈膝方向）
const C0 = v3(0, -0.9877, 0.156).normalize() // 小腿静止方向
const TOE = v3(0, -0.095, -0.2) // 踝 → 脚尖着地点
const HEEL = v3(0, -0.095, 0.06) // 踝 → 脚跟着地点
const KT = C0.clone().multiplyScalar(SHIN).add(TOE) // 膝 → 脚尖（后脚踮脚时的末端）
const TOE_LEN = KT.length()
const sagittal = (d: Vector3) => Math.atan2(d.dot(T2), d.dot(T0))
const KNEE0 = sagittal(C0),
  TOE0 = sagittal(KT)
const REST_ANKLE = HIP.map((h) => h.clone().addScaledVector(T0, THIGH).addScaledVector(C0, SHIN))
const REST_TOE = REST_ANKLE.map((a) => a.clone().add(TOE))
const SOLE_Y = REST_ANKLE[0].y + TOE.y
const AXIS_X = v3(1, 0, 0)
const I = new Quaternion()

// 落点（角色空间）。下标 0 = 左，1 = 右；sh = +1 左 / -1 右，x 写成「-k·sh」即朝外。
// 双拳分居眉外 / 颧外，正脸露出双眼不捂脸；前后脚拉开约 0.37m 拳击步幅。
// IDOK-601 新手模（腕 → 中指尖 16.53cm，掌长 8.3–8.6cm）握拳后拳面离腕约 9.3cm，比旧竹节手短约 2cm：
// 手腕落点沿小臂方向补回 ~1.5–2cm（前手偏前探、后手 / 护颊偏上抬），拳峰仍停在原眉外 / 颧外高度，不贴脸也不远离。
const GUARD_LEAD = v3(-0.15, -0.04, -0.385) // 前手：眉外前探，正面露眼、追尾可见剪影
const GUARD_REAR = v3(-0.15, -0.065, -0.18) // 后手：贴颧骨 / 下颌外侧
const GUARD_TUCK = v3(-0.12, -0.065, -0.13) // 出拳时非出拳手紧贴左/右颧骨护颊
const LEAD_ANKLE = v3(-0.13, 0, -0.2) // 前脚踝前跨
const REAR_TOE = v3(-0.17, 0, 0.16) // 后脚尖在后方着地（后跟抬起，拉开拳击前后步）
const AIM_HEAD = 1.63,
  AIM_BODY = 1.35,
  FREE_SWING = 0.92,
  STRAIGHT_REACH = 0.985, // 直拳最远伸展（× 上臂 + 小臂），肘留 ~20° 微屈不锁死
  SQUEEZE_FROM = 0.6, // 出拳 ext 超过它开始叠加击打紧捏
  FALL_FIST = 0.6 // KO 瞬间残留的半握，倒下过程中松开

const NAMES: readonly AvatarJointName[] = [
  'Hips',
  'Torso',
  'Head',
  'ArmL',
  'ArmR',
  'ForearmL',
  'ForearmR',
  'ThighL',
  'ThighR',
  'ShinL',
  'ShinR',
]
const J = Object.fromEntries(NAMES.map((n) => [n, new Vector3()])) as Record<AvatarJointName, Vector3>
const ARM = [J.ArmL, J.ArmR],
  FOREARM = [J.ForearmL, J.ForearmR],
  THIGHS = [J.ThighL, J.ThighR],
  SHINS = [J.ShinL, J.ShinR]

const clamp01 = (x: number) => (x < 0 ? 0 : x > 1 ? 1 : x)
const smooth = (x: number) => {
  x = clamp01(x)
  return x * x * (3 - 2 * x)
}
const ramp = (t: number, a: number, b: number) => smooth((t - a) / (b - a))
const outCubic = (x: number) => 1 - (1 - clamp01(x)) ** 3
const bump = (t: number, a: number, b: number) => {
  const x = (t - a) / (b - a)
  return x <= 0 || x >= 1 ? 0 : Math.sin(Math.PI * x)
}
const lerp = (a: number, b: number, t: number) => a + (b - a) * t

// —— scratch ——
const _n = new Vector3(),
  _bp = new Vector3(),
  _u = new Vector3(),
  _b2 = new Vector3(),
  _b3 = new Vector3(),
  _f = new Vector3(),
  _a2 = new Vector3(),
  _a3 = new Vector3(),
  _k = new Vector3(),
  _mA = new Matrix4(),
  _mB = new Matrix4(),
  _q = new Quaternion(),
  _qi = new Quaternion(),
  _qa = new Quaternion(),
  _qb = new Quaternion(),
  _e = new Euler(0, 0, 0, 'XYZ'),
  _knee = new Vector3(),
  _ankle = new Vector3(),
  _p = new Vector3(),
  _t1 = new Vector3(),
  _t2 = new Vector3(),
  _t3 = new Vector3(),
  _W = new Vector3(),
  _H = new Vector3(),
  _Wr = new Vector3(),
  _Hr = new Vector3(),
  _P = new Vector3(),
  _A = new Vector3(),
  _tA = new Vector3(),
  _eA = new Vector3()
const qH = new Quaternion(),
  qT = new Quaternion(),
  qS3 = new Quaternion(),
  qPart = new Quaternion(),
  qLook = new Quaternion(),
  qHead = new Quaternion()
const vS1 = new Vector3(),
  vS2 = new Vector3(),
  vS3 = new Vector3(),
  vNeck = new Vector3(),
  vHead = new Vector3(),
  vSh = [new Vector3(), new Vector3()],
  vHip = [new Vector3(), new Vector3()]

/** 调试 / 预览 / 测试读数（每次 pose 覆写，不分配） */
export const poseDebug = {
  family: 'stance' as 'stance' | 'knock',
  age: 0,
  guard: 0,
  legs: 0,
  ext: 0,
  sink: 0,
  drop: 0,
  fist: 0,
  react: 0,
  wrist: [new Vector3(), new Vector3()],
  feet: [new Vector3(), new Vector3()],
  /** 每只手（0 左 / 1 右）的手型权重：fist 0=relaxed→1=fist，squeeze 击打紧捏叠加，grip 0=bind→1=手型 */
  hand: { fist: [0, 0], squeeze: [0, 0], grip: [0, 0] },
}

/** 解析双骨 IK：S→W，长 L1/L2，bend = 第二节相对第一节弯向的方向（中间关节落在反侧）。写 _u/_b2，返回夹角。 */
function chain(S: Vector3, W: Vector3, L1: number, L2: number, bend: Vector3) {
  _n.subVectors(W, S)
  let d = _n.length()
  if (d < 1e-6) _n.set(0, -1, 0)
  else _n.multiplyScalar(1 / d)
  d = Math.min(Math.max(d, Math.abs(L1 - L2) + 0.02), 0.9995 * (L1 + L2))
  _bp.copy(bend).addScaledVector(_n, -bend.dot(_n))
  if (_bp.lengthSq() < 1e-8) _bp.set(_n.y, -_n.x, 0)
  if (_bp.lengthSq() < 1e-8) _bp.set(0, _n.z, -_n.y)
  _bp.normalize()
  const a = (L1 * L1 - L2 * L2 + d * d) / (2 * d),
    h = Math.sqrt(Math.max(0, L1 * L1 - a * a))
  _u.copy(_n).multiplyScalar(a / L1).addScaledVector(_bp, -h / L1)
  _b2.copy(_n).multiplyScalar(h / L1).addScaledVector(_bp, a / L1)
  _f.copy(_n).multiplyScalar((d - a) / L2).addScaledVector(_bp, h / L2)
  return Math.acos(Math.max(-1, Math.min(1, _u.dot(_f))))
}
/** 把静止标架 (a1,a2) 旋到 IK 标架 (_u,_b2)，换算到父骨局部，写 XYZ 欧拉 */
function orient(a1: Vector3, a2: Vector3, parent: Quaternion, out: Vector3) {
  _a3.crossVectors(a1, a2)
  _b3.crossVectors(_u, _b2)
  _mA.makeBasis(a1, a2, _a3).transpose()
  _mB.makeBasis(_u, _b2, _b3).multiply(_mA)
  _q.setFromRotationMatrix(_mB).premultiply(_qi.copy(parent).invert())
  _e.setFromQuaternion(_q, 'XYZ')
  out.set(_e.x, _e.y, _e.z)
}
function arm(i: number, W: Vector3, bend: Vector3) {
  const alpha = chain(vSh[i], W, UPPER, FORE, bend),
    d0 = D0[i],
    dx2 = d0.x * d0.x
  // 小臂绕 X 屈肘，而下垂方向 d0 不严格垂直于 X：按圆锥关系换算真实肘角
  const phi = Math.acos(Math.max(-1, Math.min(1, (Math.cos(alpha) - dx2) / (1 - dx2)))),
    c = Math.cos(phi),
    s = Math.sin(phi)
  _a2.set(d0.x, d0.y * c - d0.z * s, d0.y * s + d0.z * c)
  _a2.addScaledVector(d0, -_a2.dot(d0))
  if (_a2.lengthSq() < 1e-10) _a2.set(0, -d0.z, d0.y)
  _a2.normalize()
  orient(d0, _a2, qS3, ARM[i])
  FOREARM[i].set(phi, 0, 0)
}
/** 腿 IK：toe=false 解到脚踝，toe=true 解到脚尖（踮脚）。kneeFwd 为膝盖朝向。返回 Shin.x */
function leg(i: number, W: Vector3, kneeFwd: Vector3, toe: boolean, out: Vector3) {
  _k.copy(kneeFwd).negate()
  const alpha = chain(vHip[i], W, THIGH, toe ? TOE_LEN : SHIN, _k)
  orient(T0, T2, qH, out)
  return (toe ? TOE0 : KNEE0) - alpha
}
/** 由关节角正解脚掌最低点（脚尖 / 脚跟），可选输出脚踝 */
function sole(i: number, thigh: Vector3, shinX: number, ankleOut?: Vector3) {
  _qa.setFromEuler(_e.set(thigh.x, thigh.y, thigh.z, 'XYZ')).premultiply(qH)
  _knee.copy(T0).multiplyScalar(THIGH).applyQuaternion(_qa).add(vHip[i])
  _qb.setFromAxisAngle(AXIS_X, shinX).premultiply(_qa)
  _ankle.copy(C0).multiplyScalar(SHIN).applyQuaternion(_qb).add(_knee)
  if (ankleOut) ankleOut.copy(_ankle)
  return _ankle.y + Math.min(_p.copy(TOE).applyQuaternion(_qb).y, _p.copy(HEEL).applyQuaternion(_qb).y)
}
/** 平脚落地：先解一次，按小腿前倾带来的脚尖 / 脚跟下沉把踝抬高再解一次（无踝关节，脚与小腿刚连） */
function plant(i: number, A: Vector3, kneeFwd: Vector3) {
  let shin = leg(i, A, kneeFwd, false, THIGHS[i])
  const under = A.y + TOE.y - sole(i, THIGHS[i], shin)
  if (under > 5e-4) {
    _tA.copy(A)
    _tA.y += under
    shin = leg(i, _tA, kneeFwd, false, THIGHS[i])
  }
  return shin
}
function spine() {
  vS1.subVectors(SPINE1, PELVIS).applyQuaternion(qH).add(PELVIS)
  qPart.copy(I).slerp(qT, 0.25).premultiply(qH)
  vS2.subVectors(SPINE2, SPINE1).applyQuaternion(qPart).add(vS1)
  qPart.copy(I).slerp(qT, 0.65).premultiply(qH)
  vS3.subVectors(SPINE3, SPINE2).applyQuaternion(qPart).add(vS2)
  qS3.copy(qH).multiply(qT)
  for (let i = 0; i < 2; i++) {
    vSh[i].subVectors(SHOULDER[i], SPINE3).applyQuaternion(qS3).add(vS3)
    vHip[i].subVectors(HIP[i], PELVIS).applyQuaternion(qH).add(PELVIS)
  }
  vNeck.subVectors(NECK, SPINE3).applyQuaternion(qS3).add(vS3)
  vHead.subVectors(HEAD, NECK).applyQuaternion(qS3).add(vNeck)
}

// —— 受击（方向 × 部位 × 轻重，360° 连续）——
const R = {
  on: false,
  u: 0,
  k: 0,
  arm: 0,
  head: 0,
  heavy: 0,
  wF: 0,
  wB: 0,
  wR: 0,
  wL: 0,
  glance: 1,
  hx: 0,
  hy: 0,
  hz: 0,
  tx: 0,
  ty: 0,
  tz: 0,
  ex: 0,
  ey: 0,
  ez: 0,
  sink: 0,
}
function react(f: Fighter, pc: number, yaw: number) {
  R.on = false
  R.hx = R.hy = R.hz = R.tx = R.ty = R.tz = R.ex = R.ey = R.ez = R.sink = R.arm = R.k = 0
  const ms = f.staggerMs,
    age = pc - f.hitAt
  if (!(age >= 0 && age < ms)) return R
  const cut = f.reactCutAt > f.hitAt ? 1 - clamp01((pc - f.reactCutAt) / 90) : 1
  if (cut <= 0) return R
  const u = age / ms,
    heavy = f.heavy ? 1 : 0,
    head = f.zone === 'head' ? 1 : 0,
    base = heavy ? 1 : f.hitKind === 'hook' ? 0.85 : head ? 0.62 : 0.55,
    k = base * cut
  // 包络：easeOutCubic 冲到峰值 → 保持（重击更久）→ smoothstep 回落
  const up = 0.13,
    hold = heavy ? 0.22 : 0.12,
    e = u < up ? outCubic(u / up) : u < up + hold ? 1 : 1 - smooth((u - up - hold) / (1 - up - hold)),
    ke = k * e,
    wob = heavy * Math.sin(u * Math.PI * 4.8) * Math.exp(-4 * u) * 0.35,
    sway = heavy * k * bump(u, 0.45, 0.92)
  // 攻击者在受击者角色空间的方位：localFwd=-cos(dir-yaw)，localRight=sin(dir-yaw)
  const lf = -Math.cos(f.dir - yaw),
    lr = Math.sin(f.dir - yaw),
    n = Math.abs(lf) + Math.abs(lr) || 1,
    wF = Math.max(0, lf) / n,
    wB = Math.max(0, -lf) / n,
    wR = Math.max(0, lr) / n,
    wL = Math.max(0, -lr) / n
  // 正面打头：头颈猛仰、上身后挺；重击后半段反向回摆稳住
  const fh = wF * head
  R.tx += 0.36 * fh * ke - 0.11 * fh * sway
  R.hx += 0.08 * fh * ke
  R.ex += 0.54 * fh * ke * (1 + wob)
  R.sink += 0.028 * fh * ke
  // 正面打身：大幅收腹弓背卸力、膝明显下沉
  const fb = wF * (1 - head)
  R.tx += -0.62 * fb * ke + 0.14 * fb * sway
  R.hx += 0.12 * fb * ke
  R.ex += 0.14 * fb * ke
  R.sink += 0.08 * fb * ke
  // 侧面：头随拳猛甩（右来向左甩），躯干同步侧倾 + 拧腰卸力
  const side = wR - wL,
    lat = wR + wL,
    hs = head ? 1 : 0.55
  R.ey += 0.56 * hs * side * ke * (1 + wob)
  R.ez += 0.34 * hs * side * ke
  R.tz += 0.28 * side * ke - 0.1 * side * sway
  R.ty += 0.25 * side * ke
  R.hz += 0.08 * side * ke
  R.tx += -0.18 * (1 - head) * lat * ke
  R.sink += 0.04 * lat * ke
  // 背后：大幅前扑耸肩失衡（前倾 ~32°），后段躯干回拧 + 猛回头超 100° 瞪向身后偷袭方向
  const glance = lr >= 0 ? -1 : 1
  const lookBack = bump(u, 0.36, 0.95)
  const backScale = (0.68 + 0.32 * base) * cut
  R.tx += -0.66 * wB * backScale * e
  R.hx += -0.18 * wB * backScale * e
  R.ex += 0.32 * wB * backScale * bump(u, 0, 0.36)
  R.ty += glance * 0.72 * wB * backScale * lookBack
  R.ey += glance * 1.18 * wB * backScale * lookBack
  R.sink += 0.06 * wB * ke
  R.on = true
  R.u = u
  R.k = k
  R.arm = e * (0.25 + 0.75 * base) * cut
  R.head = head
  R.heavy = heavy
  R.wF = wF
  R.wB = wB
  R.wR = wR
  R.wL = wL
  R.glance = glance
  return R
}
const acc = (out: Vector3, v: Vector3, w: number) => (w > 0 ? out.addScaledVector(v, w) : out)
/** 受击手臂落点（加权求和；各方向权重和为 1） */
function reactArm(i: number) {
  const sh = i === 0 ? 1 : -1,
    S = vSh[i]
  _Wr.set(0, 0, 0)
  _Hr.set(0, 0, 0)
  const fh = R.wF * R.head,
    fb = R.wF * (1 - R.head)
  if (fh > 0) {
    // 非对称本能护面 + 卸力（避免对称举手投降 W 形）：左手横抬护面，右手顺势向侧下外甩找平衡
    if (i === 0) {
      _t1.set(-0.08, -0.06, -0.24).applyQuaternion(qS3).add(vHead)
      _t2.set(-0.11, -0.08, -0.2).applyQuaternion(qS3).add(vHead)
      acc(_Wr, _t1.lerp(_t2, ramp(R.u, 0.2, 0.55)), fh)
      acc(_Hr, _t3.set(-0.25, 0.95, 0.18), fh)
    } else {
      _t1.set(0.28, -0.16, -0.18).applyQuaternion(qS3).add(S)
      _t2.set(0.14, -0.1, -0.2).applyQuaternion(qS3).add(vHead)
      acc(_Wr, _t1.lerp(_t2, ramp(R.u, 0.32, 0.72)), fh)
      acc(_Hr, _t3.set(0.3, 0.85, -0.25), fh)
    }
  }
  if (fb > 0) {
    // 双手下移至腹肋区护腹，左右错开 4cm 避免手指互穿
    _t1.set((i === 0 ? 0.11 : -0.1) * sh, i === 0 ? -0.39 : -0.35, -0.22).applyQuaternion(qS3).add(S)
    acc(_Wr, _t1, fb)
    acc(_Hr, _t3.set(sh * 0.75, 0.25, -0.35), fb)
  }
  // 侧面：被打一侧的手贴颊外前侧护颊 / 护肋（不摸耳后也不穿眼），远侧手统一向外后展找平衡
  const struck = i === 1 ? R.wR : R.wL,
    far = i === 1 ? R.wL : R.wR
  if (struck > 0) {
    if (R.head) _t1.set(-0.16 * sh, -0.06, -0.15).applyQuaternion(qS3).add(vHead)
    else _t1.set(0.05 * sh, -0.24, -0.2).applyQuaternion(qS3).add(S)
    acc(_Wr, _t1, struck)
    acc(_Hr, _t3.set(-0.15 * sh, 1, 0.2), struck)
  }
  if (far > 0) {
    acc(_Wr, _t1.set(-0.32 * sh, -0.2, -0.12).applyQuaternion(qS3).add(S), far)
    acc(_Hr, _t3.set(-0.2 * sh, 0.55, -0.8), far)
  }
  if (R.wB > 0) {
    // 背后受击：双臂向斜下外侧前甩找平衡（告别胸前捧西瓜），回头段略收回
    _t1.set(-0.24 * sh, -0.32, -0.34).applyQuaternion(qS3).add(S)
    _t2.set(-0.16 * sh, -0.2, -0.26).applyQuaternion(qS3).add(S)
    acc(_Wr, _t1.lerp(_t2, ramp(R.u, 0.42, 0.85)), R.wB)
    acc(_Hr, _t3.set(-0.2 * sh, 0.85, -0.3), R.wB)
  }
}
// 受击手型（与 reactArm 同一套方向权重，和为 1）：护面 / 护颊 / 护腹的手收成柔和半拳警戒，
// 向外甩开找平衡的手自然松开到 relaxed（生理本能，不再两只铁拳一起甩飞）。
const HAND_GUARD = 0.7, // 护面 / 护颊半拳：贴面颊外侧，不穿脸
  HAND_BELLY = 0.75, // 护腹：双拳略紧
  HAND_FLING = 0.2, // 甩臂找平衡：自然松手
  HAND_BACK = 0.18 // 背后受击前扑双臂找平衡
function reactFist(i: number) {
  const fh = R.wF * R.head,
    fb = R.wF * (1 - R.head),
    struck = i === 1 ? R.wR : R.wL,
    far = i === 1 ? R.wL : R.wR
  // 正面打头：左手横抬护面；右手先外甩松开，后段回到护颊时重新半握
  const face = i === 0 ? HAND_GUARD : lerp(HAND_FLING, HAND_GUARD, ramp(R.u, 0.32, 0.72))
  const back = lerp(HAND_BACK, 0.35, ramp(R.u, 0.42, 0.85))
  return fh * face + fb * HAND_BELLY + struck * HAND_GUARD + far * HAND_FLING + R.wB * back
}

// —— 架势 / 出拳 / 受击 / 移动：上半身 IK + 下半身落脚 ——
function stance(f: Fighter, t: number, yaw: number) {
  const pc = f.clock(t),
    moving = f.moving,
    g = smooth(f.guardLevel(t)),
    breath = Math.sin(t * 0.0024)
  // 换架：前半段脚收回中位、后半段落到新架势；手与躯干平滑过渡
  const sw = clamp01((t - f.leadAt) / timing.leadSwitch),
    sm = smooth(sw),
    legLead = sw < 0.5 ? f.leadPrev : f.lead,
    m = lerp(f.leadPrev === 'l' ? 1 : -1, f.lead === 'l' ? 1 : -1, sm)
  // 出拳时间轴（Cross 时长对齐 jab 冷却 350ms，避免边走边打 Cross 在 350ms 处跳回）
  const step = f.comboStep,
    age = pc - f.swungAt,
    len = step === 2 ? 520 : step === 1 ? 350 : 320
  let pw = age >= 0 && age < len ? 1 : 0
  if (pw && f.punchCutAt > f.swungAt) pw = Math.max(0, 1 - (pc - f.punchCutAt) / 100)
  const armsG = Math.max(g, pw * ramp(age, 0, 60) * (1 - ramp(age, len - 120, len))),
    legsW = moving ? 0 : g * (sw < 1 ? Math.abs(1 - 2 * sw) : 1),
    standing = moving ? 0 : 1,
    r = react(f, pc, yaw)
  let hx = 0,
    hy = 0,
    hz = 0,
    tx = 0,
    ty = 0,
    tz = 0,
    ex = 0,
    ey = 0,
    ez = 0,
    sink = 0
  // 架势：明显拳击侧身（约 29° 前手肩在前）、含胸收下巴、微屈膝；受击峰值期让位于受击姿态防抵消
  const gPose = armsG * (r.on ? 1 - 0.65 * clamp01(r.arm) : 1)
  hy += -0.3 * m * gPose
  ty += -0.2 * m * gPose
  tx += (-0.13 + 0.014 * breath) * gPose
  sink += (0.04 + 0.006 * Math.sin(t * 0.0048)) * legsW
  // 出拳：髋 → 躯干 → 手臂有相位差；drive>0 = 出拳侧肩向前
  const sgn = f.side === 'l' ? 1 : -1
  let wind = 0,
    ext = 0,
    fol = 0,
    bow = 0,
    rh = 0,
    rt = 0
  if (pw > 0) {
    let dh: number, dt: number
    if (step === 0) {
      // Jab：快脆刺拳，前肩明显前送护下巴，躯干轻拧
      wind = ramp(age, 0, 55) * (1 - ramp(age, 60, 95))
      rh = ramp(age, 55, 108) * (1 - ramp(age, 140, 300))
      rt = ramp(age, 65, 118) * (1 - ramp(age, 140, 300))
      ext = outCubic((age - 72) / 48) * (1 - ramp(age, 138, 270))
      dh = -0.09 * wind + 0.2 * rh
      dt = -0.11 * wind + 0.28 * rt
      tx += -0.07 * rt * pw
    } else if (step === 1) {
      // Cross：深度右转后拉蓄力 → 猛烈转髋送肩 → 后腿踮脚碾地、降重心水平直击胸腹
      wind = ramp(age, 0, 80) * (1 - ramp(age, 82, 104))
      rh = ramp(age, 60, 110) * (1 - ramp(age, 160, 360))
      rt = ramp(age, 70, 120) * (1 - ramp(age, 160, 360))
      ext = outCubic((age - 85) / 35) * (1 - ramp(age, 140, 300))
      dh = -0.22 * wind + 0.64 * rh
      dt = -0.26 * wind + 0.68 * rt
      tx += -0.17 * rt * pw
      ez += -sgn * 0.13 * rt * pw
      sink += (0.02 * wind + 0.055 * rt) * pw * standing
    } else {
      // Hook：沉肩外展蓄力 → 90° 平肘水平大弧横扫（追尾视角清晰露出外撑肘尖与摆臂剪影）→ 强随挥甩过中线
      wind = ramp(age, 0, 85) * (1 - ramp(age, 86, 108))
      rh = ramp(age, 70, 112) * (1 - ramp(age, 210, 490))
      rt = (ramp(age, 78, 120) + 0.32 * ramp(age, 120, 205)) * (1 - ramp(age, 230, 490))
      ext = outCubic((age - 88) / 32) * (1 - ramp(age, 225, 490))
      fol = ramp(age, 132, 210) * (1 - ramp(age, 235, 480))
      bow = age < timing.impact ? Math.sin(Math.PI * ext) : 0
      dh = -0.18 * wind + 0.42 * rh
      dt = -0.26 * wind + 0.56 * rt
      tx += -0.12 * rt * pw
      tz += sgn * (0.14 * wind - 0.14 * rt) * pw
      sink += (0.015 * wind + 0.025 * rh) * pw * standing
    }
    hy += -sgn * dh * pw
    ty += -sgn * dt * pw
    wind *= pw
    ext *= pw
    fol *= pw
    bow *= pw
    rh *= pw
    rt *= pw
  }
  if (r.on) {
    hx += r.hx
    hy += r.hy
    hz += r.hz
    tx += r.tx
    ty += r.ty
    tz += r.tz
    ex += r.ex
    ey += r.ey
    ez += r.ez
    sink += r.sink * standing
  }
  if (moving) hy *= 0.4
  qH.setFromEuler(_e.set(hx, hy, hz, 'XYZ'))
  qT.setFromEuler(_e.set(tx, ty, tz, 'XYZ'))
  spine()
  J.Hips.set(hx, hy, hz)
  J.Torso.set(tx, ty, tz)
  // 头：架势里视线锁正前（下巴微收），反抵躯干转动；受击期间释放视线锁定，让甩头 / 背后猛回头充分表达
  qLook.setFromEuler(_e.set(-0.07, 0, 0, 'XYZ'))
  qHead.copy(qS3).invert().multiply(qLook)
  const lookLock = 0.9 * armsG * (r.on ? 1 - clamp01(r.arm * 1.15) : 1)
  _q.copy(I).slerp(qHead, lookLock)
  _e.setFromQuaternion(_q, 'XYZ')
  J.Head.set(_e.x + ex, _e.y + ey, _e.z + ez)

  // —— 手臂 ——
  const aw = clamp01(Math.max(armsG, r.on ? r.arm : 0) * 3)
  // 手型：抱架 / 出拳双拳紧握（收架时经 relaxed 过渡回 bind），出拳手击打爆发叠加紧捏，受击按方向差异化
  const hand = poseDebug.hand
  for (let i = 0; i < 2; i++) {
    hand.fist[i] = armsG
    hand.squeeze[i] = 0
    hand.grip[i] = aw
  }
  for (let i = 0; i < 2; i++) {
    if (aw <= 0) {
      ARM[i].set(0, 0, 0)
      FOREARM[i].set(0, 0, 0)
      continue
    }
    const h = i === 0 ? 'l' : 'r',
      sh = i === 0 ? 1 : -1,
      was = h === f.leadPrev ? GUARD_LEAD : GUARD_REAR,
      now = h === f.lead ? GUARD_LEAD : GUARD_REAR
    // 架势落点（相对头）与放松下垂落点之间按 armsG 混合
    _t1.lerpVectors(was, now, sm)
    _t1.x *= sh
    _t1.add(vHead)
    _t1.y += 0.004 * breath
    _W.copy(D0[i]).multiplyScalar(REACH).applyQuaternion(qS3).add(vSh[i]).lerp(_t1, armsG)
    _H.set(0, 0, -1).applyQuaternion(qS3).lerp(_t2.set(-0.22 * sh, 1, 0.15), armsG)
    if (pw > 0 && h === f.side) {
      // 击打帧目标 W*：Jab 打头、Cross 水平打胸腹；Hook 严格收束到 ~0.415m 形成 90° 平肘大弧横扫
      const D = f.aim > 0 ? f.aim : FREE_SWING
      _P.set(f.aimX, (step === 1 ? AIM_BODY : AIM_HEAD) + f.aimY, -D)
      if (step === 2) {
        // Hook：肘部大力外撑至肩外侧 + 90° 平肘勾弧，让正面 / 侧前 / 背面追尾都能一眼看出宽幅横摆剪影。
        // 有目标时手腕落在目标近侧颊外前方（新手模拳面离腕 ~9.3cm 沿小臂内扣），拳面正好砸在对手颊 / 下颌侧面；
        // 旧落点（腕过中线 +4cm、距对手 0.24m）在 0.7m 目标下拳面停在对方脸前 ~15cm 外横扫空过。
        const zHit = f.aim > 0 ? 0.1 - f.aim : -0.4
        _A.set(f.aimX + (f.aim > 0 ? -0.1 : -0.05) * sgn, Math.min(AIM_HEAD + 0.02 + f.aimY, vSh[i].y + 0.18), zHit).sub(vSh[i])
        const d = _A.length()
        if (d > 0.425) _A.multiplyScalar(0.425 / d)
        else if (d < 0.36 && d > 1e-4) _A.multiplyScalar(0.36 / d)
        _A.add(vSh[i])
      } else {
        // 直拳：按新手模短 ~5cm（拳面离腕 ~9.3cm）重标腕前留量 0.14（头）/ 0.12（身），确保 0.7m 目标上拳峰扎实贴脸/贴胸、零空打；
        // 远距（≥0.85m）时手臂上限由 0.96 放到 0.985·REACH（肘仍留 ~20° 微屈），补回新手模短掉的拳面长度
        _t3.subVectors(_P, vSh[i])
        const d = _t3.length() || 1,
          reach = Math.min(Math.max(d - (step === 1 ? 0.12 : 0.14), 0.34), STRAIGHT_REACH * REACH)
        _A.copy(vSh[i]).addScaledVector(_t3, reach / d)
      }
      // W = G + wind·Vw + ext·(W*−G) + fol·Vf + bow·Vb
      _t3.subVectors(_A, _W)
      _W.addScaledVector(_t3, ext)
      if (step === 0) _W.addScaledVector(_t3.set(-0.02 * sgn, -0.02, 0.07), wind)
      else if (step === 1) _W.addScaledVector(_t3.set(-0.09 * sgn, -0.05, 0.18), wind)
      else {
        _W.addScaledVector(_t3.set(-0.28 * sgn, -0.08, 0.14), wind)
        _W.addScaledVector(_t3.set(0.28 * sgn, -0.03, 0.12), fol)
        _W.x += -0.24 * sgn * bow
      }
      // 肘的走向：直拳内旋（肘外翻、拳心向下），摆拳大臂平抬外撑（留柔和仰角防肩腕奇异扭绞）
      if (step === 2) _H.lerp(_t3.set(0.95 * sgn, 0.28, 0.1), Math.max(ext, wind, fol))
      else _H.lerp(_t3.set(0.55 * sgn, 0.82, 0.05), ext)
      // 出拳手：ext > 0.6 的爆发段叠加紧捏，120ms 击打帧（及命中顿帧定格）攥到最紧
      hand.squeeze[i] = smooth((ext - SQUEEZE_FROM) / 0.3)
    } else if (pw > 0) {
      // 出拳时非出拳手强制回收贴腮护面（Cross / Hook 深转体时随头部紧贴颧骨，杜绝左手外飞！）
      const tuckW = step === 1 ? Math.max(rt, ext) : Math.max(rt, ext) * 0.7
      _t3.set(GUARD_TUCK.x * sh, GUARD_TUCK.y, GUARD_TUCK.z).add(vHead)
      _W.lerp(_t3, clamp01(tuckW))
      _H.lerp(_t2.set(-0.18 * sh, 1, 0.25), clamp01(tuckW))
    }
    if (r.on && r.arm > 0) {
      reactArm(i)
      _W.lerp(_Wr, Math.min(1, r.arm))
      _H.lerp(_Hr, Math.min(1, r.arm))
      // 手指反射比手臂快：受击包络过半前就切到受击手型，包络回落时再交回架势拳
      const hw = smooth(r.arm / 0.45)
      hand.fist[i] = lerp(hand.fist[i], reactFist(i), hw)
      hand.squeeze[i] *= 1 - hw
    }
    poseDebug.wrist[i].copy(_W)
    arm(i, _W, _H)
    if (aw < 1) {
      ARM[i].multiplyScalar(aw)
      FOREARM[i].multiplyScalar(aw)
    }
  }

  // —— 双腿 ——
  if (moving) {
    // 边走边出拳：程序化步态（混合器的走路被程序化姿态整体覆盖）
    const ph = pc * ((2 * Math.PI) / 700)
    for (let i = 0; i < 2; i++) {
      const p = ph + (i ? Math.PI : 0)
      THIGHS[i].set(0.3 * Math.sin(p), 0, 0)
      SHINS[i].set(-0.1 - 0.5 * Math.max(0, Math.cos(p)), 0, 0)
    }
  } else {
    // 受击垫步：出去 + 回来两步，每步都抬脚，不滑步
    const u = r.on ? r.u : 0,
      sp = r.on ? ramp(u, 0.06, 0.36) - ramp(u, 0.62, 0.92) : 0,
      lift = r.on ? bump(u, 0.06, 0.36) + bump(u, 0.62, 0.92) : 0
    for (let i = 0; i < 2; i++) {
      const sh = i === 0 ? 1 : -1,
        lead = (i === 0) === (legLead === 'l')
      let ox = 0,
        oz = 0
      if (r.on) {
        if (!lead) oz += 0.1 * r.wF * r.head * r.heavy // 正面重击：后脚后撤
        if (lead) oz -= 0.12 * r.wB * r.k // 背后：前脚前扑
        ox += i === 0 ? -0.08 * r.wR * r.heavy : 0.08 * r.wL * r.heavy // 侧面重击：远侧脚外撤
      }
      const stepLift = 0.4 * Math.hypot(ox, oz) * lift
      ox *= sp
      oz *= sp
      // 平脚（前脚 / 非架势时的双脚）：解到脚踝
      _A.lerpVectors(REST_ANKLE[i], _t1.set(LEAD_ANKLE.x * sh, REST_ANKLE[i].y, LEAD_ANKLE.z), lead ? legsW : 0)
      _A.x += ox
      _A.z += oz
      _A.y += sink + stepLift + (lead ? 0.05 * Math.sin(Math.PI * legsW) : 0)
      const kneeLead = _t2.set(0.12 * sh, 0, -1)
      if (lead && step === 2) kneeLead.x += 0.33 * sh * rh // 摆拳前脚碾转
      _t3.set(0, 0, -1).lerp(kneeLead, lead ? legsW : 0)
      let shin = plant(i, _A, _t3)
      if (!lead && legsW > 0) {
        // 后脚：脚尖着地、后跟抬起；直拳时膝内扣、后跟外转（碾脚）
        _eA.copy(THIGHS[i])
        _tA.lerpVectors(REST_TOE[i], _t1.set(REAR_TOE.x * sh, SOLE_Y, REAR_TOE.z), legsW)
        _tA.x += ox
        _tA.z += oz
        _tA.y += sink + stepLift
        _t2.set(-0.45 * sh, 0, -1)
        if (step === 1) _t2.x += 0.7 * sh * rt
        _t3.set(0, 0, -1).lerp(_t2, legsW)
        _A.copy(_tA)
        const toe = leg(i, _A, _t3, true, THIGHS[i])
        THIGHS[i].lerpVectors(_eA, THIGHS[i], legsW)
        shin = lerp(shin, toe, legsW)
      }
      SHINS[i].set(shin, 0, 0)
      poseDebug.feet[i].copy(_A)
    }
  }
  const low = Math.min(sole(0, J.ThighL, J.ShinL.x), sole(1, J.ThighR, J.ShinR.x))
  poseDebug.family = 'stance'
  poseDebug.age = age
  poseDebug.guard = armsG
  poseDebug.legs = legsW
  poseDebug.ext = ext
  poseDebug.sink = sink
  poseDebug.react = r.on ? r.k : 0
  poseDebug.fist = Math.max(hand.fist[0] * hand.grip[0], hand.fist[1] * hand.grip[1])
  return low - SOLE_Y
}

// —— 倒地 / 起身 / 救援：终态数值与旧版完全一致（倒地高度、救援对位、verify-combat 不变）——
function knock(f: Fighter, phase: Phase, t: number, yaw: number) {
  for (const n of NAMES) J[n].set(0, 0, 0)
  poseDebug.family = 'knock'
  poseDebug.fist = 0
  // 失力下垮 / 倒地 / 爬行 / 被救 / 施救：自然微弯 relaxed，绝不硬握拳、也不僵直伸五指
  const hand = poseDebug.hand
  hand.fist[0] = hand.fist[1] = hand.squeeze[0] = hand.squeeze[1] = 0
  hand.grip[0] = hand.grip[1] = 1
  if (phase === 'reviving') {
    const lift = Math.min(1, (1 - f.assistProgress) * 4)
    hand.grip[0] = hand.grip[1] = lift
    J.Torso.x = -0.85 * lift
    J.ThighL.x = 0.55
    J.ThighR.x = 0.55
    J.ShinL.x = -0.8
    J.ShinR.x = -0.8
    J.ArmL.x = 1.2 * lift
    J.ArmR.x = 1.2 * lift
    return 0.18 * lift
  }
  const weight =
    phase === 'falling'
      ? Math.min(1, (t - f.fallen) / 320)
      : phase === 'rising'
        ? f.riseWeight * Math.max(0, 1 - (t - f.risen) / 420)
        : 1
  const w = weight * (phase === 'being_revived' ? 1 - 0.45 * f.progress : 1)
  // 起身：手型随身体一起淡回 bind（之后 idle 交还走路层）
  if (phase === 'rising') hand.grip[0] = hand.grip[1] = clamp01(w)
  // KO 初段：拳从被打瞬间的半握随失力在前 ~70% 下垮里松开成 relaxed
  if (phase === 'falling') poseDebug.fist = hand.fist[0] = hand.fist[1] = FALL_FIST * (1 - smooth(weight / 0.7))
  const step = phase === 'crawling' ? Math.sin(t * 0.008) * 0.19 : 0
  J.Hips.x = -0.92 * w
  J.Torso.x = -0.46 * w
  J.Head.x = 0.38 * w
  J.ThighL.x = 1.25 * w + step
  J.ThighR.x = 1.25 * w - step
  J.ShinL.x = -1.95 * w
  J.ShinR.x = -1.95 * w
  J.ArmL.x = 1.52 * w - step
  J.ArmR.x = 1.52 * w + step
  if (phase === 'falling') {
    // KO 初段：保持小腿近垂直让鞋底贴地不双踮微浮、双膝失力软折、上身明显后仰侧倾失重、双臂外甩；终态（weight=1）无缝落回旧版跪倒
    const crumble = Math.sin(Math.PI * weight),
      w2 = weight * weight,
      kneeW = Math.pow(weight, 0.7)
    J.Hips.x = -0.92 * w2 + 0.16 * crumble
    J.Torso.x = -0.46 * w2 + 0.38 * crumble
    J.ThighL.x = 0.85 * kneeW + 0.4 * w2
    J.ThighR.x = 0.65 * kneeW + 0.6 * w2
    J.ShinL.x = -0.9 * kneeW - 1.05 * w2
    J.ShinR.x = -0.7 * kneeW - 1.25 * w2
    J.ArmL.set(1.52 * w2 + 0.55 * crumble, 0, -0.78 * crumble)
    J.ArmR.set(1.52 * w2 + 0.45 * crumble, 0, 0.78 * crumble)
    J.ForearmL.x = 0.65 * crumble
    J.ForearmR.x = 0.65 * crumble
    const r = react(f, f.clock(t), yaw),
      k = crumble * 0.9
    if (r.on && k > 0) {
      J.Hips.x += r.hx * k
      J.Hips.y += r.hy * k
      J.Hips.z += r.hz * k
      J.Torso.x += r.tx * k
      J.Torso.y += r.ty * k
      J.Torso.z += (r.tz + (r.wR - r.wL) * 0.24 + 0.26) * k
      J.Head.x += r.ex * k + 0.22 * crumble
      J.Head.y += r.ey * k
      J.Head.z += r.ez * k
    }
    return 0.58 * Math.max(w, kneeW * 0.6)
  }
  return 0.58 * w
}

// —— 落地 ——
const _pt = new Vector3()
const BONES = new WeakMap<AvatarRig, { root: Object3D; bones: (Object3D | undefined)[] }>()
const BASE = new WeakMap<AvatarRig, number>()
function lowestProbe(rig: AvatarRig, root: Object3D) {
  root.updateWorldMatrix(true, false)
  const ground = root.matrixWorld.elements[13] - rig.soleOffset
  let lowest = Infinity
  for (const { joint, points } of rig.footProbes) {
    joint.updateWorldMatrix(true, false)
    for (const probe of points) lowest = Math.min(lowest, _pt.copy(probe).applyMatrix4(joint.matrixWorld).y)
  }
  return lowest - ground
}
/** 倒地族：沿用旧版绝对落地（脚 + 小腿 + 手），只把骨骼查找缓存下来 */
function groundDrop(rig: AvatarRig, root: Object3D, fallback: number) {
  let lowest = lowestProbe(rig, root)
  const ground = root.matrixWorld.elements[13] - rig.soleOffset
  let cache = BONES.get(rig)
  if (!cache || cache.root !== root) {
    cache = { root, bones: ['calf_l', 'calf_r', 'hand_l', 'hand_r'].map((n) => root.getObjectByName(n)) }
    BONES.set(rig, cache)
  }
  for (let i = 0; i < 4; i++) {
    const bone = cache.bones[i]
    if (bone) lowest = Math.min(lowest, bone.getWorldPosition(_pt).y - ground - (i < 2 ? 0.065 : 0.055))
  }
  return Number.isFinite(lowest) ? lowest : fallback
}

// —— 手型：IDOK-601 统一人体比例手模契约（emote/rig.shapeHand + presets 配方，与表情同源）——
// 每个 rig 首次用到时从 skinnedMesh.skeleton 的 bind（boneInverses）烘焙一次：左 / 右各 15 根指骨 ×
// relaxed / fist / squeeze 三套本地四元数。本地 = parentBind⁻¹ · parentDelta⁻¹ · delta · jointBind
// （与 emote/playback 同式；手掌 delta 取单位，指骨本地与手腕朝向无关，所以一张表适用于任意出拳姿态）。
// 运行时 applyHandShape 只在三张表之间就地 slerp：零分配、绝不每帧 shapeHand；无指骨的 legacy / mock rig 平滑跳过。
const DIGITS = ['index', 'middle', 'ring', 'pinky', 'thumb'] as const
export type HandShapeName = 'relaxed' | 'fist' | 'squeeze'
/**
 * 拳击三套手型配方。fist：FIST 四指合计 222–227°，拇指走 tuck 链（thumb_01 离 bind ≈13°，
 * thumb_02/03 横扣食指 / 中指中节外侧）；squeeze：击打瞬间再攥紧 ~8%（合计 ≤237°）；relaxed：自然微弯。
 */
export const HAND_SHAPES: Readonly<Record<HandShapeName, Digits>> = {
  relaxed: { curls: RELAXED, spread: 0.03, thumbBend: 0.14, tuck: 0 },
  fist: { curls: FIST, spread: -0.07, thumbBend: 0.24, tuck: 1 },
  squeeze: { curls: curlAdd(FIST, 0.08, SQUEEZE), spread: -0.08, thumbBend: 0.25, tuck: 1 },
}
interface HandTable {
  bones: Object3D[]
  /** bind 本地（= GLB 静止本地） */
  bind: Quaternion[]
  relaxed: Quaternion[]
  fist: Quaternion[]
  squeeze: Quaternion[]
}
interface BindJoint {
  parent: string
  position: Vector3
  world: Quaternion
}
type Hands = readonly [HandTable | null, HandTable | null]
const HANDS = new WeakMap<AvatarRig, Hands | null>()
function bakeHand(side: 'l' | 'r', bones: Map<string, Object3D>, rest: Map<string, BindJoint>): HandTable | null {
  const need = ['hand_' + side, 'thumb_04_leaf_' + side]
  for (const d of DIGITS) for (let i = 1; i <= 3; i++) need.push(`${d}_0${i}_${side}`)
  if (!need.every((n) => rest.has(n) && bones.has(n))) return null
  const bind: Bind = (name) => {
    const j = rest.get(name)
    if (!j) throw new Error(`[combat] hand bind missing ${name}`)
    return j.position.clone()
  }
  try {
    const order: HandShapeName[] = ['relaxed', 'fist', 'squeeze']
    const out: HandTable = { bones: [], bind: [], relaxed: [], fist: [], squeeze: [] }
    const shapes = order.map((n) => shapeHand(side, I, HAND_SHAPES[n], bind))
    for (const d of DIGITS)
      for (let i = 1; i <= 3; i++) {
        const name = `${d}_0${i}_${side}`,
          j = rest.get(name)!
        const parentInv = (rest.get(j.parent)?.world ?? I).clone().invert()
        out.bones.push(bones.get(name)!)
        out.bind.push(parentInv.clone().multiply(j.world).normalize())
        shapes.forEach((shape, s) => {
          const delta = shape.get(`${d}_0${i}`),
            parent = i === 1 ? I : shape.get(`${d}_0${i - 1}`)
          if (!delta || !parent) throw new Error(`[combat] hand shape missing ${d}_0${i}`)
          out[order[s]].push(parentInv.clone().multiply(parent.clone().invert()).multiply(delta).multiply(j.world).normalize())
        })
      }
    return out
  } catch (err) {
    console.warn('[combat] hand bake skipped', side, err)
    return null
  }
}
function handsFor(rig: AvatarRig): Hands | null {
  let h = HANDS.get(rig)
  if (h !== undefined) return h
  h = null
  const sk = rig.isSkinned ? rig.skinnedMesh?.skeleton : undefined
  if (sk?.bones.length) {
    const rest = new Map<string, BindJoint>(),
      bones = new Map<string, Object3D>()
    sk.bones.forEach((bone, i) => {
      const inv = sk.boneInverses[i]
      if (!inv) return
      const m = new Matrix4().copy(inv).invert()
      bones.set(bone.name, bone)
      rest.set(bone.name, {
        parent: bone.parent?.name ?? '',
        position: new Vector3().setFromMatrixPosition(m),
        world: new Quaternion().setFromRotationMatrix(new Matrix4().extractRotation(m)),
      })
    })
    const l = bakeHand('l', bones, rest),
      r = bakeHand('r', bones, rest)
    if (l || r) h = [l, r]
  }
  HANDS.set(rig, h)
  return h
}
const _qh = new Quaternion()
const w01 = (x: number) => (x > 0 ? (x < 1 ? x : 1) : 0) // NaN → 0
/**
 * 每帧手型：relaxed →(fistW) fist →(squeezeW) squeeze，再按 grip 从 bind 淡入（grip=0 即完全交还 bind）。
 * 只对预烘焙本地四元数做就地 slerp（模块级 scratch），零分配；无指骨的 rig 返回 false。
 * 必须在 rig.batch(false) 之后调用：avatar-rig.applyBones 每次会把指骨重置回 rest。
 */
export function applyHandShape(rig: AvatarRig, side: 'l' | 'r', fistW: number, squeezeW = 0, grip = 1): boolean {
  const h = handsFor(rig)?.[side === 'l' ? 0 : 1]
  if (!h) return false
  const fw = w01(fistW),
    sw = w01(squeezeW),
    g = w01(grip)
  for (let k = 0; k < h.bones.length; k++) {
    const q = h.bones[k].quaternion
    if (g <= 0) {
      q.copy(h.bind[k])
      continue
    }
    _qh.copy(h.relaxed[k]).slerp(h.fist[k], fw)
    if (sw > 0) _qh.slerp(h.squeeze[k], sw)
    if (g < 1) q.copy(h.bind[k]).slerp(_qh, g)
    else q.copy(_qh)
  }
  return true
}

const KNOCK = new Set<Phase>(['falling', 'down', 'crawling', 'being_revived', 'rising', 'reviving'])
/**
 * 写满 11 个关节并返回下沉量 drop（调用方把模型下移 drop 让脚贴地）。
 * 架势族：相对静止姿态的探针落地（静止基线每个 rig 量一次）；无 root / 探针时用解析脚底。
 * 倒地族：旧版绝对落地。
 */
export function pose(rig: AvatarRig, f: Fighter, phase: Phase, t: number, yaw: number, root?: Object3D) {
  const knocked = KNOCK.has(phase)
  let drop = 0
  rig.batch?.(true)
  try {
    if (knocked) drop = knock(f, phase, t, yaw)
    else {
      if (root && rig.footProbes.length && !BASE.has(rig)) {
        for (const n of NAMES) rig.joints[n]?.rotation.set(0, 0, 0)
        rig.batch?.(false)
        BASE.set(rig, lowestProbe(rig, root))
        rig.batch?.(true)
      }
      drop = stance(f, t, yaw)
    }
    for (const n of NAMES) {
      const j = J[n]
      rig.joints[n]?.rotation.set(j.x, j.y, j.z)
    }
  } finally {
    rig.batch?.(false)
  }
  // 手型写在 batch(false) 之后（applyBones 会把指骨复位）；左 = 0、右 = 1
  const hand = poseDebug.hand
  applyHandShape(rig, 'l', hand.fist[0], hand.squeeze[0], hand.grip[0])
  applyHandShape(rig, 'r', hand.fist[1], hand.squeeze[1], hand.grip[1])
  if (knocked) {
    drop = drop && root ? groundDrop(rig, root, drop) : drop
  } else {
    const base = BASE.get(rig)
    if (root && base !== undefined && Number.isFinite(base)) {
      const low = lowestProbe(rig, root)
      if (Number.isFinite(low)) drop = Math.min(0.3, Math.max(-0.03, low - base))
    }
  }
  poseDebug.drop = drop
  return drop
}
