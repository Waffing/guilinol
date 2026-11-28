// IDOK-603 拳击出拳 / 受击动画：连招推导、架势、动力链、IK 正解核对、受击方向、顿帧、预览钩子。
// 关节角由 poses.ts 解析 IK 写出；这里用独立的正解（同一套 figure_m 骨架几何）把关节角还原成手腕 / 脚位置来核对。
// 手型（IDOK-603 c7）：在真 figure_m / figure_f 骨架（IDOK-601 统一人体比例手模）上核对烘焙手型、拇指扣位、受击手型差异、零分配与击中标定。
import {before, after, test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp, readFile, rm, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {pathToFileURL} from 'node:url'
import {build} from 'esbuild'
import * as THREE from 'three'
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js'

const threeEntryUrl = import.meta.resolve('three')
// rt/ 在部分工作区不存在：与 mp-duty-arrest 测试同一份公开桩数据
const COMBAT_CONFIG = {
  hpMax: 100,
  damage: {jab: 8, hook: 15},
  zone: {head: 1.5, body: 1},
  comboWindowMs: 850,
  punchCooldownMs: {jab: 350, hook: 650},
  cooldownSlackMs: 120,
  reachM: 0.9,
  networkMarginM: 0.4,
  downSeconds: 15,
  reviveHoldSeconds: 3,
  reviveDecayPerSec: 0.5,
  reviveHpRatio: 0.4,
  selfRiseHpRatio: 0.3,
  regenDelaySeconds: 8,
  regenPerSec: 3,
  crawlSpeed: 0.6,
  reviveRangeM: 1.6,
  reviveMoveM: 0.3,
  overheadBarHideSeconds: 5,
}

function createEventHub() {
  const map = new Map()
  return {
    addEventListener(type, fn, opts) {
      let list = map.get(type)
      if (!list) map.set(type, (list = []))
      list.push({fn, once: Boolean(opts && typeof opts === 'object' ? opts.once : false)})
    },
    removeEventListener(type, fn) {
      const list = map.get(type)
      if (list) map.set(type, list.filter((item) => item.fn !== fn))
    },
    dispatchEvent(ev) {
      for (const item of [...(map.get(ev.type) ?? [])]) {
        if (item.once) this.removeEventListener(ev.type, item.fn)
        item.fn(ev)
      }
      return true
    },
  }
}
function createMockElement(tag = 'div') {
  const classes = new Set()
  const children = new Map()
  return {
    tagName: tag.toUpperCase(),
    className: '',
    hidden: false,
    textContent: '',
    innerHTML: '',
    isContentEditable: false,
    dataset: {},
    style: {setProperty() {}},
    onclick: null,
    onpointerdown: null,
    onlostpointercapture: null,
    classList: {
      toggle(name, force) {
        const on = force === undefined ? !classes.has(name) : Boolean(force)
        if (on) classes.add(name)
        else classes.delete(name)
        return on
      },
      contains: (name) => classes.has(name),
    },
    setAttribute() {},
    getAttribute: () => null,
    hasAttribute: () => false,
    closest: () => null,
    setPointerCapture() {},
    animate: () => ({onfinish: null}),
    remove() {},
    append() {},
    querySelector(sel) {
      if (!children.has(sel)) children.set(sel, createMockElement(sel.includes('btn') ? 'button' : 'div'))
      return children.get(sel)
    },
    ...createEventHub(),
  }
}

const orig = {
  window: globalThis.window,
  document: globalThis.document,
  localStorage: globalThis.localStorage,
  AudioContext: globalThis.AudioContext,
  innerWidth: globalThis.innerWidth,
  innerHeight: globalThis.innerHeight,
  perfNow: performance.now.bind(performance),
}
let tempDir, M, mockWindow, mockBody
let appended = []
let nowMs = 20000

before(async () => {
  const store = new Map()
  mockWindow = createEventHub()
  mockBody = createMockElement('body')
  mockBody.append = (node) => appended.push(node)
  globalThis.window = mockWindow
  globalThis.document = {body: mockBody, activeElement: null, createElement: (t) => createMockElement(t), querySelector: () => null}
  globalThis.localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
  }
  globalThis.AudioContext = class MockAudioContext {
    state = 'suspended'
    resume() {
      this.state = 'running'
      return Promise.resolve()
    }
  }
  globalThis.innerWidth = 1280
  globalThis.innerHeight = 720
  performance.now = () => nowMs

  tempDir = await mkdtemp(join(tmpdir(), 'glol-boxing-anim-'))
  const cwd = process.cwd()
  const src = (p) => JSON.stringify(join(cwd, 'web/src/combat', p))
  const web = (p) => JSON.stringify(join(cwd, 'web/src', p))
  const barrel = join(tempDir, 'barrel.ts')
  await writeFile(
    barrel,
    [
      `export {Fighter, timing} from ${src('state.ts')}`,
      `export {pose, poseDebug, applyHandShape, HAND_SHAPES} from ${src('poses.ts')}`,
      `export {combatController} from ${src('controller.ts')}`,
      `export {contact} from ${src('hitdetect.ts')}`,
      `export {ensureAvatarRig} from ${web('walk/avatar-rig.ts')}`,
      `export {handAxes} from ${web('emote/rig.ts')}`,
      `export {FIST, SQUEEZE, RELAXED} from ${web('emote/presets.ts')}`,
    ].join('\n'),
    'utf8',
  )
  const outfile = join(tempDir, 'bundle.mjs')
  await build({
    entryPoints: [barrel],
    outfile,
    bundle: true,
    format: 'esm',
    platform: 'neutral',
    mainFields: ['module', 'main'],
    loader: {'.css': 'empty'},
    plugins: [
      {
        name: 'stubs',
        setup(b) {
          b.onResolve({filter: /^three$/}, () => ({path: threeEntryUrl, external: true}))
          b.onResolve({filter: /combat-config\.json$/}, () => ({path: 'stub:combat-config', namespace: 'stub'}))
          b.onLoad({filter: /.*/, namespace: 'stub'}, () => ({contents: JSON.stringify(COMBAT_CONFIG), loader: 'json'}))
        },
      },
    ],
    external: ['three/*', threeEntryUrl],
  })
  M = await import(pathToFileURL(outfile).href)
})

after(async () => {
  performance.now = orig.perfNow
  globalThis.window = orig.window
  globalThis.document = orig.document
  globalThis.localStorage = orig.localStorage
  globalThis.AudioContext = orig.AudioContext
  globalThis.innerWidth = orig.innerWidth
  globalThis.innerHeight = orig.innerHeight
  if (tempDir) await rm(tempDir, {recursive: true, force: true})
})

// —— 骨架几何与独立正解（avatar-rig 重定向：脊柱三段 slerp 0.25/0.65/1，手臂挂在 spine_03 上，脚与小腿刚连）——
const V = (x, y, z) => new THREE.Vector3(x, y, z)
const PELVIS = V(0, 0.9167, 0.0501),
  SPINE1 = V(0, 1.0174, 0.0241),
  SPINE2 = V(0, 1.1405, 0.0088),
  SPINE3 = V(0, 1.2817, 0.0132),
  SHOULDER = [V(-0.174, 1.446, 0.065), V(0.174, 1.446, 0.065)],
  HIP = [V(-0.089, 0.932, -0.0014), V(0.089, 0.932, -0.0014)],
  UPPER = 0.2966,
  FORE = 0.2798,
  THIGH = 0.4066,
  SHIN = 0.4332,
  DROP = Math.PI * 0.48,
  D0 = [V(-Math.cos(DROP), -Math.sin(DROP), 0), V(Math.cos(DROP), -Math.sin(DROP), 0)],
  T0 = V(0, -0.999, -0.0436).normalize(),
  C0 = V(0, -0.9877, 0.156).normalize(),
  TOE = V(0, -0.095, -0.2),
  HEEL = V(0, -0.095, 0.06)
const SOLE_Y = HIP[0].y + T0.y * THIGH + C0.y * SHIN + TOE.y
const NAMES = ['Hips', 'Torso', 'Head', 'ArmL', 'ArmR', 'ForearmL', 'ForearmR', 'ThighL', 'ThighR', 'ShinL', 'ShinR']
const quat = (e) => new THREE.Quaternion().setFromEuler(new THREE.Euler(e.x, e.y, e.z, 'XYZ'))
function fk(j) {
  const qH = quat(j.Hips),
    qT = quat(j.Torso),
    part = (w) => new THREE.Quaternion().slerp(qT, w).premultiply(qH)
  const s1 = SPINE1.clone().sub(PELVIS).applyQuaternion(qH).add(PELVIS),
    s2 = SPINE2.clone().sub(SPINE1).applyQuaternion(part(0.25)).add(s1),
    s3 = SPINE3.clone().sub(SPINE2).applyQuaternion(part(0.65)).add(s2),
    q3 = qH.clone().multiply(qT)
  const out = {shoulder: [], elbow: [], wrist: [], ankle: [], toe: [], heel: []}
  for (const i of [0, 1]) {
    const s = i ? 'R' : 'L'
    const S = SHOULDER[i].clone().sub(SPINE3).applyQuaternion(q3).add(s3),
      qA = q3.clone().multiply(quat(j['Arm' + s])),
      E = D0[i].clone().applyQuaternion(qA).multiplyScalar(UPPER).add(S),
      qF = qA.clone().multiply(quat(j['Forearm' + s])),
      W = D0[i].clone().applyQuaternion(qF).multiplyScalar(FORE).add(E)
    const H = HIP[i].clone().sub(PELVIS).applyQuaternion(qH).add(PELVIS),
      qTh = qH.clone().multiply(quat(j['Thigh' + s])),
      K = T0.clone().applyQuaternion(qTh).multiplyScalar(THIGH).add(H),
      qC = qTh.clone().multiply(quat(j['Shin' + s])),
      A = C0.clone().applyQuaternion(qC).multiplyScalar(SHIN).add(K)
    out.shoulder.push(S)
    out.elbow.push(E)
    out.wrist.push(W)
    out.ankle.push(A)
    out.toe.push(TOE.clone().applyQuaternion(qC).add(A))
    out.heel.push(HEEL.clone().applyQuaternion(qC).add(A))
  }
  return out
}

function makeRig() {
  const joints = Object.fromEntries(NAMES.map((n) => [n, new THREE.Object3D()]))
  return {
    joints,
    footProbes: [],
    soleOffset: 0,
    clearPose() {
      for (const n of NAMES) joints[n].rotation.set(0, 0, 0)
    },
    batch() {},
    attachmentAt() {
      return undefined
    },
  }
}
const snap = (rig) => Object.fromEntries(NAMES.map((n) => [n, {x: rig.joints[n].rotation.x, y: rig.joints[n].rotation.y, z: rig.joints[n].rotation.z}]))
/** 直接摆一帧（yaw=0、无 root → 用解析脚底落地），返回关节、正解与调试读数的快照 */
function frame(f, t, rig = makeRig()) {
  const drop = M.pose(rig, f, f.phase(t, false), t, 0)
  const j = snap(rig),
    d = M.poseDebug
  return {
    drop,
    j,
    fk: fk(j),
    age: d.age,
    ext: d.ext,
    guard: d.guard,
    legs: d.legs,
    react: d.react,
    family: d.family,
    wrist: d.wrist.map((v) => v.clone()),
    feet: d.feet.map((v) => v.clone()),
  }
}
const T = 50000
const BASE_PACKET = {id: 'me', hp: 100, dn: 0, remaining: 0, helper: '', progress: 0}
/** 一直站在架势里的人（guardUntil=∞） */
function guarded(lead = 'l') {
  const f = new M.Fighter()
  f.guardUntil = Infinity
  f.lead = f.leadPrev = lead
  return f
}
const leadOf = (step, side) => (step === 1 ? (side === 'l' ? 'r' : 'l') : side)
/** 架势里在 T 时刻出第 step 拳（0 Jab / 1 Cross / 2 Hook） */
function puncher(step, side, aim = 0) {
  const f = guarded(leadOf(step, side))
  f.aim = aim
  f.swing(step === 2 ? 'hook' : 'jab', side, T, step)
  f.guardUntil = Infinity
  return f
}
/** 没在架势里、T 时刻挨了一下；from = 攻击者相对朝向的角度（0 正前、90 右、180 背后） */
function struck({from = 0, zone = 'head', kind = 'jab', heavy = false} = {}) {
  const f = new M.Fighter()
  f.receive({...BASE_PACKET, dmg: 8, dir: Math.PI - (from * Math.PI) / 180, zone, kind, heavy}, T, true)
  return f
}
const ages = (a, b, s = 10) => Array.from({length: Math.floor((b - a) / s) + 1}, (_, i) => a + i * s)

// —— 控制器装配（与 duty-gate 测试同构，rig 换成可读关节的假人，可选「拳头跟随 IK 手腕」）——
function mount({trackFist = false} = {}) {
  appended = []
  const canvas = createMockElement('canvas')
  const figure = new THREE.Group()
  const fist = new THREE.Object3D()
  figure.add(fist)
  const camera = new THREE.PerspectiveCamera(60, 16 / 9, 0.1, 100)
  camera.position.set(0, 1.6, 3)
  camera.lookAt(0, 1, 0)
  camera.updateMatrixWorld(true)
  const packets = []
  let peers = []
  let allowed = true
  const rig = makeRig()
  if (trackFist)
    rig.attachmentAt = (name) => {
      fist.position.copy(M.poseDebug.wrist[name === 'hand_l' ? 0 : 1])
      return fist
    }
  const ctrl = M.combatController({
    canvas,
    figure,
    camera,
    rig,
    allowed: () => allowed,
    peers: () => peers,
    send: (p) => packets.push(p),
    onDown() {},
    align: () => true,
  })
  const punchBtn = appended.at(-1).querySelector('.cb-btn-punch')
  return {
    ctrl,
    rig,
    figure,
    packets,
    punch: () => punchBtn.onclick(),
    /** 推进时间并按 walk 的帧序：resetPose → tick */
    step(ms, moving = false) {
      nowMs += ms
      ctrl.resetPose()
      ctrl.tick(moving)
    },
    setPeers(next) {
      peers = next
    },
    setAllowed(v) {
      allowed = v
    },
  }
}

test('连招推导：本地按服务端顺序 Jab→Cross→Hook，后手直拳不换架；远端 windup+swing 同拳去重不重复计数', () => {
  const f = new M.Fighter()
  f.swing('jab', 'l', 1000, 0)
  assert.deepEqual([f.comboStep, f.lead], [0, 'l'])
  f.swing('jab', 'r', 1400, 1)
  assert.deepEqual([f.comboStep, f.lead, f.side], [1, 'l', 'r'], 'Cross 是后手出拳，架势前手不变')
  f.swing('hook', 'l', 1800, 2)
  assert.deepEqual([f.comboStep, f.lead], [2, 'l'])
  f.swing('jab', 'r', 2500, 0)
  assert.deepEqual([f.comboStep, f.lead, f.leadPrev, f.leadAt], [0, 'r', 'l', 2500], '下一轮换前手：记录换架起点做垫步过渡')

  const r = new M.Fighter(),
    p = {...BASE_PACKET, id: 'p2'}
  r.receive({...p, windup: 'jab', side: 'l'}, 5000)
  r.receive({...p, swing: 'jab', side: 'l'}, 5100)
  assert.deepEqual([r.comboStep, r.punched], [0, 5000], '同一拳的 windup 与 swing 只算一次')
  r.receive({...p, windup: 'jab', side: 'r'}, 5400)
  r.receive({...p, swing: 'jab', side: 'r'}, 5500)
  assert.deepEqual([r.comboStep, r.lead], [1, 'l'])
  r.receive({...p, windup: 'hook', side: 'l'}, 5800)
  assert.equal(r.comboStep, 2)
  r.receive({...p, swing: 'jab', side: 'r'}, 7600)
  assert.deepEqual([r.comboStep, r.punched, r.lead], [0, 7500, 'r'], '只收到 swing（windup 丢包）也能按 now-100 推导，超窗重置')
})

test('控制器：连招顺序 / 冷却 / 超窗重置不变，windup 与 punch 包结构与旧版一致', () => {
  const h = mount()
  h.step(16)
  h.punch()
  assert.deepEqual(h.packets.at(-1), {t: 'windup', kind: 'jab', s: 1})
  assert.equal(h.ctrl.f.phase(nowMs, false), 'windup')
  assert.deepEqual([h.ctrl.f.comboStep, h.ctrl.f.side, h.ctrl.f.lead], [0, 'l', 'l'])
  h.step(100)
  assert.deepEqual(h.packets.at(-1), {t: 'punch', kind: 'jab', zone: 'body', s: 1})
  h.step(100)
  const n = h.packets.length
  h.punch()
  assert.equal(h.packets.length, n, 'Jab 冷却 350ms 内不出拳')
  h.step(200)
  h.punch()
  assert.deepEqual(h.packets.at(-1), {t: 'windup', kind: 'jab', s: 2})
  assert.deepEqual([h.ctrl.f.comboStep, h.ctrl.f.side, h.ctrl.f.lead], [1, 'r', 'l'])
  h.step(100)
  h.step(300)
  h.punch()
  assert.deepEqual(h.packets.at(-1), {t: 'windup', kind: 'hook', s: 3})
  assert.deepEqual([h.ctrl.f.comboStep, h.ctrl.f.side, h.ctrl.f.lead], [2, 'l', 'l'])
  h.step(100)
  assert.deepEqual(h.packets.at(-1), {t: 'punch', kind: 'hook', zone: 'body', s: 3})
  h.step(400)
  const m = h.packets.length
  h.punch()
  assert.equal(h.packets.length, m, 'Hook 冷却 650ms 内不出拳')
  h.step(200)
  h.punch()
  assert.deepEqual([h.packets.at(-1).kind, h.ctrl.f.comboStep, h.ctrl.f.lead], ['jab', 0, 'r'], '三连后回到 Jab，换前手')
  h.step(100)
  h.step(900)
  h.punch()
  assert.equal(h.ctrl.f.comboStep, 0, '超出 850ms 连招窗口重置为 Jab')
})

test('架势：收拳后站定保持架势（微屈膝、贴地下沉），一走动立即收架；combat:state 对外仍报 idle', () => {
  const h = mount(),
    states = []
  mockWindow.addEventListener('combat:state', (e) => states.push(e.detail.state))
  h.step(16)
  h.punch()
  h.step(50)
  assert.equal(h.ctrl.debug.phase, 'windup')
  h.step(80)
  assert.equal(h.ctrl.debug.phase, 'strike')
  h.step(170)
  assert.equal(h.ctrl.debug.phase, 'recover')
  h.step(300)
  assert.equal(h.ctrl.debug.phase, 'guard')
  assert.ok(M.poseDebug.guard > 0.99 && M.poseDebug.legs > 0.99, '站定时完整架势')
  assert.ok(h.ctrl.drop > 0.02, `屈膝后整体下沉贴地 drop=${h.ctrl.drop}`)
  assert.ok(h.rig.joints.ShinL.rotation.x < -0.1 && h.rig.joints.ShinR.rotation.x < -0.1, '双膝微屈')
  h.step(100, true)
  assert.equal(h.ctrl.debug.phase, 'idle', '走动立即收架')
  h.step(100)
  assert.equal(h.ctrl.debug.phase, 'idle', '停下后不会弹回架势')
  assert.ok(states.includes('windup') && states.includes('recover'))
  assert.ok(!states.includes('guard'), 'guard 只是表现层，不进 combat:state 词表')
})

test('静止姿态精确还原：不在架势 / 没出拳 / 没挨打时关节全零、drop≈0', () => {
  const r = frame(new M.Fighter(), T)
  for (const n of NAMES) for (const k of ['x', 'y', 'z']) assert.ok(Math.abs(r.j[n][k]) < 1e-4, `${n}.${k}=${r.j[n][k]}`)
  assert.ok(Math.abs(r.drop) < 1e-4)
})

test('架势几何：手护头、肘弯、前脚平踩、后脚踮起，IK 正解与目标一致', () => {
  const r = frame(guarded(), T)
  assert.ok(r.j.ForearmL.x > 1 && r.j.ForearmR.x > 1, `肘明显弯曲 L=${r.j.ForearmL.x} R=${r.j.ForearmR.x}`)
  for (const i of [0, 1]) {
    assert.ok(r.fk.wrist[i].distanceTo(r.wrist[i]) < 0.01, `手腕正解偏差 ${r.fk.wrist[i].distanceTo(r.wrist[i])}`)
    assert.ok(r.fk.wrist[i].y > r.fk.shoulder[i].y, '拳在肩上方护头')
    assert.ok(r.fk.elbow[i].y < r.fk.wrist[i].y - 0.1, '肘下垂护肋')
  }
  assert.ok(r.fk.wrist[0].z < r.fk.wrist[1].z - 0.05, '左前手在前、右后手贴下巴')
  assert.ok(Math.abs(r.fk.heel[0].y - r.fk.toe[0].y) < 0.03, '前脚基本平踩')
  assert.ok(r.fk.heel[1].y - r.fk.toe[1].y > 0.02, '后脚跟抬起')
  assert.ok(r.fk.ankle[0].z < r.fk.ankle[1].z - 0.25, '前后脚明显分开形成拳击步')
  assert.ok(Math.abs(r.fk.wrist[0].x) > 0.1 && Math.abs(r.fk.wrist[1].x) > 0.1, '双拳护在脸颊外侧不捂眼')
  for (const i of [0, 1]) {
    const low = Math.min(r.fk.toe[i].y, r.fk.heel[i].y) - r.drop
    assert.ok(low > SOLE_Y - 0.005 && low < SOLE_Y + 0.015, `脚 ${i} 贴地 ${low - SOLE_Y}`)
  }
})

test('动力链：髋先于肩转、肩先于手到位；左拳负向转、右拳正向转；Cross 有反向蓄力', () => {
  for (const [step, side] of [
    [0, 'l'],
    [1, 'r'],
    [2, 'l'],
    [0, 'r'],
  ]) {
    const f = puncher(step, side),
      g = frame(guarded(leadOf(step, side)), T),
      sgn = side === 'l' ? 1 : -1,
      at = (a) => frame(f, T + a),
      hit = at(120)
    const dh = (r) => -sgn * (r.j.Hips.y - g.j.Hips.y),
      dt = (r) => -sgn * (r.j.Torso.y - g.j.Torso.y)
    assert.ok(dh(hit) > 0.05 && dt(hit) > 0.05, `step ${step}${side}: 击打帧髋 / 肩朝出拳方向转 h=${dh(hit)} t=${dt(hit)}`)
    const mid = at(step === 0 ? 85 : 92)
    assert.ok(dh(mid) / dh(hit) > dt(mid) / dt(hit) + 0.1, `step ${step}: 髋领先于肩`)
    assert.ok(hit.ext > 0.999 && at(95).ext < 0.9, `step ${step}: 手臂在 120ms 打满`)
    if (step === 1) assert.ok(dt(at(50)) < -0.03, 'Cross 先反向蓄力')
  }
})

test('三种拳形：直拳 120ms 伸到最远、Hook 平肘横扫；整段 IK 可达且双脚不滑', () => {
  for (const step of [0, 1, 2]) {
    // 三拳都在左前手架势里：下标 0 = 前脚（平踩，查脚踝），1 = 后脚（踮脚，查脚尖）
    const side = step === 1 ? 'r' : 'l',
      i = side === 'l' ? 0 : 1,
      f = puncher(step, side),
      seq = ages(0, 520).map((a) => frame(f, T + a)),
      hit = seq[12]
    assert.equal(hit.age, 120)
    for (const r of seq) {
      for (const k of [0, 1]) assert.ok(r.fk.wrist[k].distanceTo(r.wrist[k]) < 0.01, `step ${step} age ${r.age} 手 ${k} IK 偏差`)
      assert.ok(Math.hypot(r.fk.ankle[0].x - seq[0].fk.ankle[0].x, r.fk.ankle[0].z - seq[0].fk.ankle[0].z) < 0.015, `前脚不滑 age ${r.age}`)
      assert.ok(Math.hypot(r.fk.toe[1].x - seq[0].fk.toe[1].x, r.fk.toe[1].z - seq[0].fk.toe[1].z) < 0.015, `后脚尖不滑 age ${r.age}`)
      assert.ok(r.drop > 0.02, '整段保持下沉贴地')
    }
    const reach = (r) => r.fk.wrist[i].distanceTo(r.fk.shoulder[i])
    if (step < 2) {
      const best = Math.max(...seq.map(reach))
      assert.ok(reach(hit) > best - 0.005, `step ${step}: 120ms 最远 ${reach(hit)} / ${best}`)
      assert.ok(reach(hit) > 0.45, '直拳打直')
    } else {
      const S = hit.fk.shoulder[i],
        E = hit.fk.elbow[i]
      assert.ok(E.y > S.y - 0.1, `Hook 肘抬到肩高 ${E.y - S.y}`)
      assert.ok(E.x < S.x, 'Hook 肘在外侧')
      assert.ok(hit.fk.wrist[i].x - seq[9].fk.wrist[i].x > 0.05, 'Hook 击打前拳头由外向内横扫')
      assert.ok(hit.j.ForearmL.x > 1.15 && hit.j.ForearmL.x < 2.05, `Hook 肘角应紧实屈肘横摆，非直臂侧捅: ${hit.j.ForearmL.x}`)
    }
  }
  const cross = frame(puncher(1, 'r'), T + 120),
    jab = frame(puncher(0, 'l'), T + 120)
  assert.ok(cross.fk.wrist[1].y < jab.fk.wrist[0].y - 0.1, 'Cross 打身比 Jab 打头低')
  assert.ok(cross.fk.wrist[1].y > 1.22, `Cross 打胸腹不过低: y=${cross.fk.wrist[1].y}`)
  assert.ok(cross.fk.wrist[0].z > -0.35, `Cross 非出拳左手应回拉护颊不前飞: z=${cross.fk.wrist[0].z}`)
  assert.ok(cross.drop > jab.drop + 0.02, 'Cross 降重心')
})

test('受击方向：正面打头后仰、正面打身弓身、右来左甩、左来右甩、背后前扑后回头；360° 连续', () => {
  const peak = (opts) => frame(struck(opts), T + 60)
  const fh = peak({from: 0, zone: 'head'})
  assert.ok(fh.j.Head.x > 0.15 && fh.j.Torso.x > 0.1, `正面打头：头 / 上身后仰 ${fh.j.Head.x} ${fh.j.Torso.x}`)
  const fb = peak({from: 0, zone: 'body'})
  assert.ok(fb.j.Torso.x < -0.15, `正面打身：弓身 ${fb.j.Torso.x}`)
  const right = peak({from: 90}),
    left = peak({from: -90})
  assert.ok(right.j.Head.y > 0.15 && right.j.Torso.z > 0.05, '右侧来拳：头向左甩、上身左倾')
  assert.ok(left.j.Head.y < -0.15 && left.j.Torso.z < -0.05, '左侧来拳：镜像')
  for (const n of ['Head', 'Torso']) assert.ok(Math.abs(right.j[n].y + left.j[n].y) < 1e-6 && Math.abs(right.j[n].z + left.j[n].z) < 1e-6, `${n} 左右镜像`)
  const back = struck({from: 180})
  assert.ok(frame(back, T + 60).j.Torso.x < -0.1, '背后：前扑')
  const glance = Math.max(...ages(150, 260).map((a) => Math.abs(frame(back, T + a).j.Head.y)))
  assert.ok(glance > 0.2, `背后：后半段回头看 ${glance}`)
  let prev
  for (let from = 0; from <= 360; from += 10) {
    const r = peak({from})
    if (prev)
      for (const [n, k] of [
        ['Torso', 'x'],
        ['Torso', 'z'],
        ['Head', 'x'],
        ['Head', 'y'],
      ])
        assert.ok(Math.abs(r.j[n][k] - prev.j[n][k]) < 0.1, `${from}° ${n}.${k} 跳变`)
    prev = r
  }
})

test('受击轻重：重击（摆拳打头）幅度更大、硬直更久；挨打后段自然举起架势', () => {
  const light = struck({}),
    heavy = struck({kind: 'hook', heavy: true}),
    span = ages(0, 600, 5)
  const amp = (f) => Math.max(...span.map((a) => frame(f, T + a).j.Torso.x))
  const last = (f) => Math.max(...span.filter((a) => frame(f, T + a).react > 0))
  assert.ok(amp(heavy) > amp(light) * 1.3, `幅度 heavy=${amp(heavy)} light=${amp(light)}`)
  assert.ok(last(heavy) > last(light) + 100, `时长 heavy=${last(heavy)} light=${last(light)}`)
  assert.equal(light.phase(T + 300, false), 'guard')
  assert.equal(heavy.phase(T + 300, false), 'stagger')
  assert.ok(frame(light, T + 500).guard > 0.9, '硬直结束后已在架势里')
})

test('顿帧：只冻结姿态时钟（定格击打帧再线性追回），phase 走真实时间', () => {
  const f = new M.Fighter()
  f.hitstop(1000, 30)
  assert.equal(f.clock(990), 990)
  assert.equal(f.clock(1020), 1000)
  assert.equal(f.clock(1030), 1000)
  assert.ok(Math.abs(f.clock(1070) - 1055) < 1e-9)
  assert.equal(f.clock(1110), 1110)
  let prev = -Infinity
  for (let t = 980; t <= 1130; t++) {
    assert.ok(f.clock(t) >= prev)
    prev = f.clock(t)
  }
  const p = puncher(2, 'l')
  p.hitstop(T + 120, 55)
  for (const a of [120, 140, 160, 175]) assert.equal(frame(p, T + a).age, 120, `顿帧内定格在击打帧 ${a}`)
  assert.equal(p.phase(T + 150, false), 'strike')
  assert.equal(p.phase(T + 170, false), 'recover')
  assert.equal(frame(p, T + 255).age, 255, '追回后与真实时间一致')
})

test('控制器命中：正前方有人时 Jab 打头 / Cross 打身 / Hook 打头，出拳方顿帧，包字段不变', () => {
  const h = mount({trackFist: true})
  h.setPeers([{id: 'p2', x: 0, y: 0, z: -0.7, gr: true, foot: true, dn: false, bike: false}])
  h.step(16)
  const zones = []
  for (const [kind, stop] of [
    ['jab', 30],
    ['jab', 30],
    ['hook', 55],
  ]) {
    h.punch()
    assert.ok(Math.abs(h.ctrl.f.aim - 0.7) < 1e-9, '瞄准正前方最近的人')
    h.step(100)
    const pkt = h.packets.at(-1)
    assert.deepEqual(Object.keys(pkt).sort(), ['contact', 'id', 'kind', 's', 't', 'zone'])
    assert.deepEqual([pkt.t, pkt.kind, pkt.id], ['punch', kind, 'p2'])
    zones.push(pkt.zone)
    assert.deepEqual([h.ctrl.f.stopAt, h.ctrl.f.stopMs], [h.ctrl.f.punched + 120, stop], '命中帧顿一下')
    h.step(300)
  }
  assert.deepEqual(zones, ['head', 'body', 'head'])
  h.setPeers([])
  h.step(1000)
  h.punch()
  h.step(100)
  assert.equal(h.ctrl.f.aim, 0, '没人时空挥')
  assert.equal(h.packets.at(-1).id, undefined)
})

test('受击回调：本地挨打进 stagger、combat:hit 事件不变，特效层懒创建不抛错', () => {
  const h = mount(),
    hits = []
  mockWindow.addEventListener('combat:hit', (e) => hits.push(e.detail))
  h.step(16)
  h.ctrl.receive({...BASE_PACKET, hp: 88, dmg: 12, dir: Math.PI / 2, zone: 'head', kind: 'jab', by: 'p2'}, 'me')
  assert.deepEqual(hits, [{dmg: 12, heavy: false, dir: Math.PI / 2}])
  assert.ok(appended.some((n) => n.className === 'cb-fx'), '首次命中才创建 .cb-fx 层')
  h.step(60)
  assert.equal(h.ctrl.debug.phase, 'stagger')
  assert.ok(M.poseDebug.react > 0)
})

test('预览钩子：不发包、不改真实战斗状态；定格出拳 / 受击 / 倒地，null 退出', () => {
  const h = mount()
  h.step(16)
  const n = h.packets.length
  h.ctrl.preview({move: 'cross', at: 120})
  h.step(16)
  assert.deepEqual([M.poseDebug.age, M.poseDebug.ext], [120, 1])
  assert.ok(h.rig.joints.Torso.rotation.y > 0, '右手 Cross 肩正向转')
  assert.equal(h.packets.length, n)
  assert.equal(h.ctrl.f.phase(nowMs, false), 'idle')
  assert.equal(h.ctrl.debug.preview.move, 'cross')
  h.ctrl.preview({hit: {from: 90, zone: 'head'}, at: 60})
  h.step(16)
  assert.ok(M.poseDebug.react > 0)
  h.ctrl.preview({hit: {from: 0, kind: 'hook', ko: true}, at: 1000})
  h.step(16)
  assert.equal(M.poseDebug.family, 'knock')
  h.ctrl.preview(null)
  h.step(16)
  assert.equal(h.ctrl.debug.preview, null)
  assert.equal(h.packets.length, n)
})

test('R2 精修回归：非允许态（放表情/起跳/切道具）立即清架不冲突；KO falling 初段自然下垮不浮空', () => {
  const h = mount()
  h.punch()
  h.step(360)
  assert.equal(h.ctrl.debug.phase, 'guard', '收拳静止进入抱架')
  h.setAllowed(false)
  h.step(16)
  assert.equal(h.ctrl.debug.phase, 'idle', '切表情 / 起跳 / 换道具时 allowed=false 立即收架')
  h.setAllowed(true)
  h.step(16)
  assert.equal(h.ctrl.debug.phase, 'idle', '恢复 allowed 后不会弹回架势')

  const ko = struck({from: 0, zone: 'head', kind: 'hook', heavy: true})
  ko.down = true
  ko.fallen = T
  const f110 = frame(ko, T + 110)
  assert.equal(f110.family, 'knock')
  assert.ok(f110.drop > 0.12, `KO falling 初段应真实屈膝下垮 drop=${f110.drop}`)
})

// —— IDOK-603 c7：真骨架手型（IDOK-601 统一人体比例手模：腕→中指尖 16.53cm、拇指 9.05cm + 大鱼际垫）——
const FIGURES = ['figure_m', 'figure_f']
const SIDES = ['l', 'r']
const FINGER_NAMES = ['index', 'middle', 'ring', 'pinky']
const DEG = 180 / Math.PI
const figures = new Map()
async function loadFigure(body) {
  const bytes = await readFile('public/avatar/' + body + '.glb')
  let data = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)
  const doc = JSON.parse(bytes.subarray(20, 20 + bytes.readUInt32LE(12)))
  if (doc.buffers?.[0]?.uri) {
    // 与 scripts/emote-test 同法：把外置共享 bin 内联成 GLB BIN 块，供 Node 的纯文件加载
    const bin = await readFile('public/avatar/' + doc.buffers[0].uri)
    delete doc.buffers[0].uri
    const json = Buffer.from(JSON.stringify(doc))
    const length = (json.length + 3) & ~3
    const packed = Buffer.alloc(28 + length + bin.length)
    bytes.copy(packed, 0, 0, 20)
    packed.writeUInt32LE(packed.length, 8)
    packed.writeUInt32LE(length, 12)
    packed.fill(0x20, 20, 20 + length)
    json.copy(packed, 20)
    packed.writeUInt32LE(bin.length, 20 + length)
    packed.write('BIN\0', 24 + length)
    bin.copy(packed, 28 + length)
    data = packed.buffer.slice(packed.byteOffset, packed.byteOffset + packed.byteLength)
  }
  const {scene} = await new GLTFLoader().parseAsync(data, '')
  const rig = M.ensureAvatarRig(scene)
  assert.ok(rig.isSkinned && rig.skinnedMesh, `${body} 应是蒙皮 rig`)
  const sk = rig.skinnedMesh.skeleton
  const bindPos = new Map(sk.bones.map((b, i) => [b.name, new THREE.Vector3().setFromMatrixPosition(sk.boneInverses[i].clone().invert())]))
  const rest = new Map(sk.bones.map((b) => [b.name, b.quaternion.clone()]))
  return {body, scene, rig, sk, bindPos, rest}
}
const figure = (body) => {
  if (!figures.has(body)) figures.set(body, loadFigure(body))
  return figures.get(body)
}
const bone = (fig, name) => fig.scene.getObjectByName(name)
/** 两个本地四元数之间的转角（°） */
const turn = (a, b) => 2 * Math.acos(Math.min(1, Math.abs(a.dot(b)))) * DEG
const fromRest = (fig, name) => turn(bone(fig, name).quaternion, fig.rest.get(name))
const fingerCurl = (fig, finger, side) => [1, 2, 3].reduce((s, i) => s + fromRest(fig, `${finger}_0${i}_${side}`), 0)
/** 当前姿态下骨骼位置换算到「手在 bind」的坐标系：B_hand · hand.matrixWorld⁻¹ · p（与手臂姿态无关） */
function handPoints(fig, side) {
  fig.scene.updateMatrixWorld(true)
  const hand = bone(fig, 'hand_' + side)
  const m = fig.sk.boneInverses[fig.sk.bones.indexOf(hand)].clone().invert().multiply(hand.matrixWorld.clone().invert())
  return (name) => bone(fig, name).getWorldPosition(new THREE.Vector3()).applyMatrix4(m)
}
/** bind 空间点 → 手掌坐标（a 腕→指根、p 掌心外法向、r 拇指侧），原点在腕 */
function palmFrame(fig, side) {
  const bind = (n) => fig.bindPos.get(n).clone()
  const {along, palmar, radial} = M.handAxes(bind, side)
  const o = bind('hand_' + side)
  return (v) => {
    const d = v.clone().sub(o)
    return {a: d.dot(along), p: d.dot(palmar), r: d.dot(radial)}
  }
}
function segDist(a0, a1, b0, b1) {
  const p = new THREE.Vector3(),
    q = new THREE.Vector3()
  let best = Infinity
  for (let i = 0; i <= 24; i++)
    for (let j = 0; j <= 24; j++) best = Math.min(best, p.lerpVectors(a0, a1, i / 24).distanceTo(q.lerpVectors(b0, b1, j / 24)))
  return best
}
/** 倒地静止的人 */
function downed() {
  const f = new M.Fighter()
  f.receive({...BASE_PACKET, hp: 0, dn: 1, remaining: 15000}, T - 2000, true)
  return f
}
/**
 * 统计 fn 期间 three 数学对象的构造次数：three 0.180 的构造器会写 isQuaternion / isEuler（实例）与
 * Vector3.prototype.isVector3 / Matrix4.prototype.isMatrix4（原型），在原型上挂 setter 即可计数；先自检再测，结束还原。
 */
function countAllocs(fn) {
  const kinds = [
    [THREE.Quaternion, 'isQuaternion'],
    [THREE.Vector3, 'isVector3'],
    [THREE.Matrix4, 'isMatrix4'],
    [THREE.Euler, 'isEuler'],
  ]
  const counts = Object.fromEntries(kinds.map(([C]) => [C.name, 0]))
  const saved = kinds.map(([C, key]) => [C, key, Object.getOwnPropertyDescriptor(C.prototype, key)])
  for (const [C, key] of saved)
    Object.defineProperty(C.prototype, key, {
      configurable: true,
      get: () => true,
      set() {
        counts[C.name]++
      },
    })
  try {
    for (const [C] of kinds) new C()
    assert.deepEqual(Object.values(counts), [1, 1, 1, 1], `分配计数钩子自检失败（three 版本构造器形态变了？）${JSON.stringify(counts)}`)
    for (const k in counts) counts[k] = 0
    fn()
    return counts
  } finally {
    for (const [C, key, d] of saved) {
      if (d) Object.defineProperty(C.prototype, key, d)
      else delete C.prototype[key]
    }
  }
}

test('IDOK-601 手长契约：figure_m / figure_f 腕→中指尖 ≈16.5cm、拇指链 ≈9.05cm（拳击手型 / 击中标定都基于这套新手模）', async () => {
  for (const body of FIGURES) {
    const fig = await figure(body)
    for (const side of SIDES) {
      const P = (n) => fig.bindPos.get(n + '_' + side)
      const path = (names) => names.slice(1).reduce((s, n, i) => s + P(n).distanceTo(P(names[i])), 0)
      const hand = path(['hand', 'middle_01', 'middle_02', 'middle_03', 'middle_04_leaf']),
        thumb = path(['thumb_01', 'thumb_02', 'thumb_03', 'thumb_04_leaf'])
      assert.ok(hand > 0.16 && hand < 0.17, `${body} ${side} 腕→中指尖 ${(hand * 100).toFixed(2)}cm`)
      assert.ok(thumb > 0.087 && thumb < 0.094, `${body} ${side} 拇指链 ${(thumb * 100).toFixed(2)}cm`)
    }
  }
})

test('拳击手型烘焙：fist / squeeze 四指每关节精确落在 IDOK-601 FIST 配方上、单指合计 ≤245°，指尖压在掌面外沿不穿进掌心', async () => {
  for (const body of FIGURES) {
    const fig = await figure(body)
    for (const side of SIDES) {
      // grip=0 → 完全交还 bind；烘焙用的 bind 本地必须与 GLB 静止本地一致（否则收架时手指会跳一下）
      fig.rig.clearPose()
      assert.equal(M.applyHandShape(fig.rig, side, 1, 1, 0), true)
      for (const d of [...FINGER_NAMES, 'thumb'])
        for (let i = 1; i <= 3; i++) assert.ok(fromRest(fig, `${d}_0${i}_${side}`) < 0.5, `${body} ${d}_0${i}_${side} bind≠rest`)
      for (const [name, sw] of [
        ['fist', 0],
        ['squeeze', 1],
      ]) {
        fig.rig.clearPose()
        assert.equal(M.applyHandShape(fig.rig, side, 1, sw), true)
        const curls = M.HAND_SHAPES[name].curls,
          at = handPoints(fig, side),
          F = palmFrame(fig, side)
        if (name === 'fist') assert.deepEqual([...curls], [...M.FIST], 'fist 直接复用 IDOK-601 FIST 配方')
        FINGER_NAMES.forEach((d, k) => {
          let sum = 0
          for (let i = 1; i <= 3; i++) {
            const n = `${d}_0${i}_${side}`,
              got = fromRest(fig, n),
              want = curls[k * 3 + i - 1] * DEG
            // 01 关节叠了 spread 的小幅并指偏航，02 / 03 是纯铰链屈曲
            assert.ok(Math.abs(got - want) < (i === 1 ? 2 : 0.6), `${body} ${name} ${n} ${got.toFixed(1)}° vs 配方 ${want.toFixed(1)}°`)
            sum += got
          }
          assert.ok(sum <= 245 && sum >= 215, `${body} ${name} ${d}_${side} 合计 ${sum.toFixed(1)}°（旧硬编码 274° 已移除）`)
          const tip = F(at(`${d}_04_leaf_${side}`))
          assert.ok(tip.p > 0.0115 && tip.p < 0.03, `${body} ${name} ${d}_${side} 指尖 p=${(tip.p * 100).toFixed(2)}cm（掌面 ≈1.6–1.9cm，过小即穿进掌心）`)
          assert.ok(tip.a > 0.035, `${body} ${name} ${d}_${side} 指尖离腕 a=${(tip.a * 100).toFixed(2)}cm`)
        })
      }
    }
  }
})

test('拳击手型烘焙：拇指 tuck 横扣在食指 / 中指中节外侧——thumb_01 离 bind ≤35°，thumb_02/03 横跨、不塞进拳心也不外翘', async () => {
  for (const body of FIGURES) {
    const fig = await figure(body)
    for (const side of SIDES)
      for (const sw of [0, 1]) {
        fig.rig.clearPose()
        M.applyHandShape(fig.rig, side, 1, sw)
        const at = handPoints(fig, side),
          F = palmFrame(fig, side),
          c = (n) => F(at(n + '_' + side)),
          tag = `${body} ${side} ${sw ? 'squeeze' : 'fist'}`
        // 掌骨（thumb_01）只做大鱼际基座：本地转角与段方向变化都在 35° 红线内
        assert.ok(fromRest(fig, 'thumb_01_' + side) <= 35, `${tag} thumb_01 转角 ${fromRest(fig, 'thumb_01_' + side).toFixed(1)}°`)
        const B = (n) => fig.bindPos.get(n + '_' + side).clone()
        const seg = at('thumb_02_' + side).sub(at('thumb_01_' + side)).normalize(),
          seg0 = B('thumb_02').sub(B('thumb_01')).normalize()
        assert.ok(seg.angleTo(seg0) * DEG <= 35, `${tag} thumb_01 段方向偏 ${(seg.angleTo(seg0) * DEG).toFixed(1)}°`)
        const t2 = c('thumb_02'),
          t3 = c('thumb_03'),
          tip = c('thumb_04_leaf')
        const dirR = (u, v) => (v.r - u.r) / Math.hypot(v.a - u.a, v.p - u.p, v.r - u.r)
        assert.ok(dirR(t2, t3) < -0.2, `${tag} thumb_02 段应从拇指侧横向小指侧 r=${dirR(t2, t3).toFixed(2)}`)
        assert.ok(dirR(t3, tip) < -0.6, `${tag} thumb_03 段应横扣 r=${dirR(t3, tip).toFixed(2)}`)
        const mid = (d) => {
          const u = c(d + '_02'),
            v = c(d + '_03')
          return {a: (u.a + v.a) / 2, p: (u.p + v.p) / 2, r: (u.r + v.r) / 2}
        }
        const iM = mid('index'),
          mM = mid('middle')
        // 指尖横向停在食指与无名指之间（盖住中指中节），纵向落在中节范围内
        assert.ok(tip.r < c('index_02').r - 0.005 && tip.r > c('ring_02').r - 0.003, `${tag} 拇指尖 r=${(tip.r * 100).toFixed(2)}cm`)
        assert.ok(tip.a > c('index_03').a - 0.012 && tip.a < c('middle_02').a + 0.012, `${tag} 拇指尖 a=${(tip.a * 100).toFixed(2)}cm`)
        // 压在中节「外侧」（比四指中节更靠掌心外法向），不是塞进拳心
        assert.ok(tip.p > Math.max(iM.p, mM.p) + 0.005, `${tag} 拇指尖 p=${(tip.p * 100).toFixed(2)}cm vs 中节 ${(Math.max(iM.p, mM.p) * 100).toFixed(2)}cm`)
        assert.ok(t3.p > iM.p, `${tag} thumb_03 应在食指中节外侧`)
        // 贴住而不悬空：拇指远节轴线到食 / 中指中节轴线 0.8–3cm（两指半径和 ≈1.9cm，软关节允许压陷）
        const gap = Math.min(
          segDist(at('thumb_03_' + side), at('thumb_04_leaf_' + side), at('index_02_' + side), at('index_03_' + side)),
          segDist(at('thumb_03_' + side), at('thumb_04_leaf_' + side), at('middle_02_' + side), at('middle_03_' + side)),
        )
        assert.ok(gap > 0.008 && gap < 0.03, `${tag} 拇指远节到中节轴距 ${(gap * 100).toFixed(2)}cm`)
      }
  }
})

test('受击手型差异化：被打侧护颊 / 护面手留半拳（≈0.7），远侧甩开找平衡的手松到 relaxed（≈0.2）；背后前扑双手松、护腹双拳略紧', async () => {
  const at60 = (opts) => {
    frame(struck(opts), T + 60)
    const h = M.poseDebug.hand
    return {fist: [...h.fist], squeeze: [...h.squeeze], grip: [...h.grip]}
  }
  const near = (x, want, tol, msg) => assert.ok(Math.abs(x - want) <= tol, `${msg}: ${x.toFixed(3)} vs ${want}`)
  const inside = (x, a, b, msg) => assert.ok(x >= a && x <= b, `${msg}: ${x.toFixed(3)} ∉ [${a}, ${b}]`)
  const right = at60({from: 90})
  near(right.fist[1], 0.7, 0.03, '右来：右手护颊半拳')
  inside(right.fist[0], 0.12, 0.28, '右来：左手外甩松开')
  const left = at60({from: -90})
  near(left.fist[0], 0.7, 0.03, '左来：左手护颊半拳')
  inside(left.fist[1], 0.12, 0.28, '左来：右手外甩松开')
  const face = at60({from: 0, zone: 'head'})
  near(face.fist[0], 0.7, 0.03, '正面打头：左手横抬护面')
  inside(face.fist[1], 0.12, 0.28, '正面打头：右手先外甩松开')
  const back = at60({from: 180})
  assert.ok(back.fist[0] <= 0.3 && back.fist[1] <= 0.3, `背后：双臂前甩找平衡松手 ${back.fist}`)
  const belly = at60({from: 0, zone: 'body'})
  assert.ok(belly.fist[0] >= 0.6 && belly.fist[1] >= 0.6, `护腹：双拳略紧 ${belly.fist}`)
  for (const r of [right, left, face, back, belly]) {
    assert.deepEqual(r.squeeze, [0, 0], '受击不带击打紧捏')
    assert.ok(r.grip[0] > 0.99 && r.grip[1] > 0.99, '受击手型完全接管')
  }

  for (const body of FIGURES) {
    const fig = await figure(body)
    const f = struck({from: 90})
    fig.rig.clearPose()
    M.pose(fig.rig, f, f.phase(T + 60, false), T + 60, 0)
    const guard = fingerCurl(fig, 'index', 'r'),
      fling = fingerCurl(fig, 'index', 'l')
    assert.ok(guard > 140, `${body} 护颊手食指 ${guard.toFixed(0)}° 应是半拳`)
    assert.ok(fling > 40 && fling < 110, `${body} 外甩手食指 ${fling.toFixed(0)}° 应松到 relaxed 附近`)
    assert.ok(guard - fling > 50, `${body} 两手手型必须明显不同`)
    const d = downed()
    M.pose(fig.rig, d, d.phase(T, false), T, 0)
    for (const side of SIDES) {
      const k = fingerCurl(fig, 'index', side)
      assert.ok(k > 25 && k < 60, `${body} 倒地 ${side} 手 relaxed 自然微弯 ${k.toFixed(0)}°`)
    }
  }
})

test('手型零分配：烘焙后每帧 pose / applyHandShape 不 new 任何 Vector3 / Quaternion / Matrix4 / Euler；mock / legacy / 无指骨 rig 平滑跳过', async () => {
  const fig = await figure('figure_m')
  const fighters = [puncher(0, 'l', 0.7), puncher(1, 'r', 0.7), puncher(2, 'l', 0.7), puncher(2, 'r', 0), struck({from: 90}), struck({from: 180, zone: 'body'}), downed()]
  const ts = [T + 30, T + 90, T + 120, T + 200, T + 420]
  const run = () => {
    for (const f of fighters) for (const t of ts) M.pose(fig.rig, f, f.phase(t, false), t, 0, fig.scene)
    for (let k = 0; k <= 10; k++) {
      M.applyHandShape(fig.rig, 'l', k / 10, 1 - k / 10, k / 10)
      M.applyHandShape(fig.rig, 'r', 1, k / 10, 1)
    }
  }
  run()
  run()
  const counts = countAllocs(run)
  assert.deepEqual(counts, {Quaternion: 0, Vector3: 0, Matrix4: 0, Euler: 0}, `每帧分配 ${JSON.stringify(counts)}`)

  const legacy = M.ensureAvatarRig(new THREE.Group())
  assert.equal(legacy.isSkinned, false)
  const noFingers = {...makeRig(), isSkinned: true, skinnedMesh: {skeleton: {bones: [], boneInverses: []}}}
  for (const rig of [makeRig(), legacy, noFingers]) {
    assert.equal(M.applyHandShape(rig, 'l', 1, 1), false)
    assert.equal(M.applyHandShape(rig, 'r', 0.5), false)
    const f = puncher(0, 'l', 0.7)
    assert.doesNotThrow(() => M.pose(rig, f, f.phase(T + 120, false), T + 120, 0))
  }
})

test('腕部无糖纸扭：Jab / Cross / Hook 全程 hand_l / hand_r 本地 = 静止本地（手腕严格跟随小臂，手型只动 15 根指骨）', async () => {
  for (const body of FIGURES) {
    const fig = await figure(body)
    for (const [step, side] of [
      [0, 'l'],
      [1, 'r'],
      [2, 'l'],
    ]) {
      const f = puncher(step, side, 0.7)
      for (const t of ages(T, T + 420, 30)) {
        M.pose(fig.rig, f, f.phase(t, false), t, 0, fig.scene)
        for (const s of SIDES) assert.ok(fromRest(fig, 'hand_' + s) < 0.5, `${body} step${step} ${t - T}ms hand_${s} 扭 ${fromRest(fig, 'hand_' + s).toFixed(3)}°`)
      }
    }
  }
})

test('新手长击中标定：0.7m 目标 Jab→头 / Cross→身 / Hook→头 必中，拳峰（食 / 中指掌指关节）贴到目标，Hook 不再从脸前空扫', async () => {
  const peers = [{id: 'p2', x: 0, y: 0, z: -0.7, gr: true, foot: true, dn: false, bike: false}]
  for (const body of FIGURES) {
    const fig = await figure(body)
    // figure_f 的 CreatorProportions 缩放为 [0.853, 0.907, 0.907]（相对 figure_m 的 0.963 约 94.2% 身高/臂展），
    // contact 探针仍固定在 z=-0.7m 核验命中部位；画面拳峰贴目标按当前体型比例标定同体型对手靶心。
    const prop = fig.scene.getObjectByName('CreatorProportions')
    const scale = prop ? prop.scale.y / 0.963 : 1
    const HEAD = V(0, 1.56 * scale, -0.7 * scale),
      CHEST = V(0, 1.35 * scale, -0.7 * scale)
    const zones = []
    for (const [step, side, target, radius] of [
      [0, 'l', HEAD, 0.11],
      [1, 'r', CHEST, 0.13],
      [2, 'l', HEAD, 0.11],
    ]) {
      const f = puncher(step, side, 0.7),
        t = f.punched + M.timing.impact
      // 控制器击打探针：120ms 帧、不带 root（无下沉）
      fig.rig.clearPose()
      M.pose(fig.rig, f, 'strike', t, 0)
      fig.scene.updateMatrixWorld(true)
      zones.push(M.contact(fig.rig.attachmentAt('hand_' + side), V(0, 0, 0), peers)?.zone)
      // 画面：真实帧（带 root 下沉 drop）里拳峰贴到目标，不是在目标前方挥空
      const drop = M.pose(fig.rig, f, f.phase(t, false), t, 0, fig.scene)
      fig.scene.updateMatrixWorld(true)
      const knuckles = bone(fig, 'index_01_' + side)
        .getWorldPosition(V(0, 0, 0))
        .add(bone(fig, 'middle_01_' + side).getWorldPosition(V(0, 0, 0)))
        .multiplyScalar(0.5)
      knuckles.y -= drop
      const gap = knuckles.distanceTo(target)
      assert.ok(gap < radius + 0.06, `${body} step${step} 拳峰 (${knuckles.toArray().map((x) => x.toFixed(3))}) 离目标 ${gap.toFixed(3)}m`)
      // 握着拳打：击打帧四指合计 ≥215°（squeeze 叠满）
      assert.ok(fingerCurl(fig, 'middle', side) >= 215, `${body} step${step} 击打帧应攥紧`)
    }
    assert.deepEqual(zones, ['head', 'body', 'head'], `${body} 命中部位`)
  }
})
