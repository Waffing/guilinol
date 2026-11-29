import {before, after, test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp, readFile, rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {pathToFileURL} from 'node:url'
import {build} from 'esbuild'
import * as THREE from 'three'
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js'

const threeEntryUrl = import.meta.resolve('three')

let tempDir
let rigMod
let locoMod

async function loadAvatarScene(file = 'figure_m') {
  const bytes = await readFile(`public/avatar/${file}.glb`)
  let data = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)
  if (file !== 'figure') {
    const doc = JSON.parse(bytes.subarray(20, 20 + bytes.readUInt32LE(12)))
    const bin = await readFile(`public/avatar/${doc.buffers[0].uri}`)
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
    data = packed.buffer
  }
  const {scene, animations} = await new GLTFLoader().parseAsync(data, '')
  return {scene, animations}
}

function measureSoleLocalY(scene, rig) {
  scene.updateMatrixWorld(true)
  let minY = Infinity
  const v = new THREE.Vector3()
  for (const fp of rig.footProbes) {
    for (const pt of fp.points) {
      v.copy(pt).applyMatrix4(fp.joint.matrixWorld)
      if (v.y < minY) minY = v.y
    }
  }
  return minY
}

/** Lowest foot-probe point per foot (world y), so a planted foot can be checked on its own. */
function measureSolePerSide(scene, rig) {
  scene.updateMatrixWorld(true)
  const out = {l: Infinity, r: Infinity}
  const v = new THREE.Vector3()
  for (const fp of rig.footProbes) {
    const side = fp.joint.name.endsWith('_l') ? 'l' : 'r'
    for (const pt of fp.points) {
      v.copy(pt).applyMatrix4(fp.joint.matrixWorld)
      if (v.y < out[side]) out[side] = v.y
    }
  }
  return out
}

/** A planted foot's lowest probe may rise at most this far above its rest height (world m) before it reads as floating. */
const STANCE_FLOAT = 0.025
/** Fist fingertip leaf must stay this far out of the palm (CP units from the hand bone axis): pads on the palm, not in it. */
const FIST_TIP_PALMAR = 0.012
/** Walking hands: closest digit tip to the body midline (CP |x|) while the hand hangs below the hip line. */
const TIP_CLEAR = 0.2
const DEG = 180 / Math.PI
const DIGITS = ['index', 'middle', 'ring', 'pinky']

/** Bind-time local quaternions of every hand joint (call before the animator touches the skeleton). */
function bindLocals(scene) {
  const out = new Map()
  scene.traverse(o => { if (/^(hand|thumb|index|middle|ring|pinky)_/.test(o.name)) out.set(o.name, o.quaternion.clone()) })
  return out
}

function segmentDistance(p, a, b) {
  const ab = b.clone().sub(a)
  const t = Math.min(1, Math.max(0, p.clone().sub(a).dot(ab) / ab.lengthSq()))
  return p.distanceTo(a.clone().addScaledVector(ab, t))
}

/**
 * Hand metrics in CreatorProportions (rig-local) units, measured in the live hand frame (the emote handAxes
 * construction: along = wrist → knuckles, radial = thumb side, palmar = out of the palm).
 */
function handMetrics(scene, bind, side) {
  scene.updateMatrixWorld(true)
  const inv = new THREE.Matrix4().copy(scene.getObjectByName('CreatorProportions').matrixWorld).invert()
  const P = n => scene.getObjectByName(`${n}_${side}`).getWorldPosition(new THREE.Vector3()).applyMatrix4(inv)
  const hand = P('hand')
  const knuckles = new THREE.Vector3()
  for (const f of DIGITS) knuckles.addScaledVector(P(`${f}_01`), 0.25)
  const along = knuckles.sub(hand).normalize()
  const radial = P('index_01').sub(P('pinky_01'))
  radial.addScaledVector(along, -radial.dot(along)).normalize()
  const palmar = along.clone().cross(radial).multiplyScalar(side === 'l' ? 1 : -1)
  const local = v => {
    const d = v.clone().sub(hand)
    return {a: d.dot(along), p: d.dot(palmar), r: d.dot(radial)}
  }
  const bent = n => {
    const bone = scene.getObjectByName(`${n}_${side}`)
    return bone.quaternion.angleTo(bind.get(bone.name))
  }
  const thumbTip = P('thumb_04_leaf')
  return {
    wrist: hand,
    /** Summed joint rotation per finger (deg): an upper bound on the total curl. */
    curl: DIGITS.map(f => (bent(`${f}_01`) + bent(`${f}_02`) + bent(`${f}_03`)) * DEG),
    /** thumb_01 (metacarpal / thenar base) rotation away from its bind orientation (deg). */
    thumb01: bent('thumb_01') * DEG,
    tips: DIGITS.map(f => local(P(`${f}_04_leaf`))),
    knuckles: DIGITS.map(f => local(P(`${f}_01`))),
    thumbTip: local(thumbTip),
    /** Thumb tip to the nearer of the index / middle middle phalanges. */
    tuck: Math.min(segmentDistance(thumbTip, P('index_02'), P('index_03')), segmentDistance(thumbTip, P('middle_02'), P('middle_03'))),
    /** Closest digit tip (incl. thumb) to the body midline, |x|. */
    tipX: Math.min(Math.abs(thumbTip.x), ...DIGITS.map(f => Math.abs(P(`${f}_04_leaf`).x))),
  }
}

/** Grounded steady gait at `speed`, settled for `settle` frames. */
function settleGait(loco, speed, settle = 60, dt = 1 / 60) {
  loco.halt()
  Object.assign(loco.frame, {enabled: true, grounded: true, moving: speed > 0, crouching: false, speed, vy: 0, jumped: false})
  for (let i = 0; i < settle; i++) { loco.reset(); loco.update(dt) }
}

before(async () => {
  tempDir = await mkdtemp(join(tmpdir(), 'glol-loco-test-'))
  const resolveThree = {
    name: 'resolve-three',
    setup(buildCtx) {
      buildCtx.onResolve({filter: /^three(\/.*)?$/}, args => ({path: import.meta.resolve(args.path), external: true}))
    },
  }
  const entries = [
    ['rig', 'web/src/walk/avatar-rig.ts'],
    ['loco', 'web/src/walk/locomotion-anim.ts'],
  ]
  const loaded = {}
  for (const [key, entry] of entries) {
    const outfile = join(tempDir, `${key}.mjs`)
    await build({
      entryPoints: [entry],
      outfile,
      bundle: true,
      format: 'esm',
      platform: 'neutral',
      mainFields: ['module', 'main'],
      plugins: [resolveThree],
      external: ['three/*', threeEntryUrl],
    })
    loaded[key] = await import(pathToFileURL(outfile).href)
  }
  rigMod = loaded.rig
  locoMod = loaded.loco
})

after(async () => {
  if (tempDir) await rm(tempDir, {recursive: true, force: true})
})

test('男女跑步参数显著差异化且克制自然（步频、步幅、前倾、臂展、小臂内收、骨盆律动与裙摆保护）', () => {
  const {LOCOMOTION_PROFILES, sampleGait, createGaitSample} = locoMod
  const pm = LOCOMOTION_PROFILES.m
  const pf = LOCOMOTION_PROFILES.f

  // 女性步频明显高于男性约 12%~20%，跑步步幅更精致且受裙摆分裂上限保护
  const cadenceRatio = pf.cadence / pm.cadence
  assert.ok(cadenceRatio >= 1.10 && cadenceRatio <= 1.22, `cadenceRatio=${cadenceRatio}`)
  assert.ok(pm.runStride > pf.runStride, '男性跑步步幅应大于女性')
  assert.ok(pf.splitMax < pm.splitMax && pf.thighFwdMax < pm.thighFwdMax, '女性大腿张角与劈叉上限应保护裙摆')

  // 采样中速跑 (5.0 m/s) 与疾跑 (9.0 m/s)
  for (const speed of [5.0, 9.0]) {
    const gm = sampleGait(pm, speed, 0.963, createGaitSample())
    const gf = sampleGait(pf, speed, 0.907, createGaitSample())

    assert.ok(gf.cadence > gm.cadence * 1.08, `v=${speed}: 女性步频应明显快于男性`)
    assert.ok(Math.abs(gm.lean) > Math.abs(gf.lean), `v=${speed}: 男性躯干前倾应更有力量推进感`)
    assert.ok(gm.abduct > gf.abduct * 1.8, `v=${speed}: 男性大臂外展更宽阔，女性更微贴躯干`)
    assert.ok(gf.forearmIn > gm.forearmIn * 2.0, `v=${speed}: 女性小臂更自然向胸前内收轻摆`)
    assert.ok(gm.armSwing > gf.armSwing, `v=${speed}: 男性前后摆臂弧度更大更干脆`)
    assert.ok(gf.pelvisRoll > gm.pelvisRoll && gf.sway > gm.sway, `v=${speed}: 女性髋部微律动更柔和灵动`)
    assert.ok(gm.chestYaw > gf.chestYaw, `v=${speed}: 男性胸廓反相扭转更沉稳有力`)
    // 防止过度夸张刻板
    assert.ok(gf.pelvisRoll <= 0.08 && gf.sway <= 0.02, `v=${speed}: 女性骨盆律动须保持克制真实`)
    // 手型：男性收拳更干脆，女性始终是灵动半握
    assert.ok(gm.grip > gf.grip + 0.4, `v=${speed}: 男性跑拳应明显紧于女性 (m=${gm.grip}, f=${gf.grip})`)
  }
})

test('手型阶梯（open/relaxed/half/fist）：契约卷曲上限、男女慢走/慢跑/疾跑与跳跃各阶段手型', () => {
  const {HAND_LEVELS, LOCOMOTION_PROFILES, DEFAULT_LOCOMOTION_METRICS, sampleGait, createGaitSample, createLocomotionState, createLocomotionPose, sampleLocomotionPose} = locoMod

  // 1) 四档手型对齐 IDOK-601 契约：总卷曲 ≤ 245°，紧实拳 ≈ 225°，握拳拇指 tuck 横压
  assert.equal(HAND_LEVELS.length, 4)
  const totals = lv => DIGITS.map((_, f) => (lv.curls[f * 3] + lv.curls[f * 3 + 1] + lv.curls[f * 3 + 2]) * DEG)
  for (const lv of HAND_LEVELS) for (const t of totals(lv)) assert.ok(t <= 245, `手型总卷曲 ${t.toFixed(1)}° 超过 245° 红线`)
  const [open, relaxed, half, fist] = HAND_LEVELS
  for (const t of totals(fist)) assert.ok(t >= 215 && t <= 235, `紧实拳应 ≈225° (got ${t.toFixed(1)}°)`)
  assert.ok(fist.tuck >= 0.92 && fist.tuck <= 1, `fist tuck=${fist.tuck}`)
  // 半握：拇指轻搭食指侧上方（轻 tuck），绝不深扣成男拳；四指微开不并死
  assert.ok(Math.abs(half.tuck - 0.14) < 1e-9 && Math.abs(half.thumbBend - 0.19) < 1e-9 && Math.abs(half.spread - 0.01) < 1e-9)
  // 空中平衡手：柔和指缝 + 拇指微曲向掌侧（圆润虎口）
  assert.ok(open.spread === 0.055 && open.thumbBend === 0.15 && relaxed.spread === 0.02 && relaxed.thumbBend === 0.14)
  assert.ok(!open.tuck && !relaxed.tuck, '张手/放松手拇指不应 tuck')
  for (let f = 0; f < 4; f++) {
    const [o, r, h, x] = [open, relaxed, half, fist].map(lv => totals(lv)[f])
    assert.ok(o < r && r < h && h < x, `手指 ${DIGITS[f]} 卷曲应逐档递增 (${[o, r, h, x].map(v => v.toFixed(0))})`)
  }
  // 雕塑感舒展平衡手（open）：食→小指清晰弧度梯度，绝非 0° 笔直木板 / 扁平梳子
  const OPEN_RANGE = [[26, 34], [36, 44], [46, 54], [54, 64]]
  // 灵动半握（half）：食→小指渐进梯度，掌心与指尖间留透气空腔，与 ~225° 实拳一眼分明
  const HALF_RANGE = [[95, 108], [112, 126], [126, 138], [136, 148]]
  for (const [label, lv, range] of [['open', open, OPEN_RANGE], ['half', half, HALF_RANGE]]) {
    const t = totals(lv)
    t.forEach((v, f) => assert.ok(v >= range[f][0] && v <= range[f][1], `${label} ${DIGITS[f]} 总弯 ${v.toFixed(1)}° 应在 ${range[f][0]}°–${range[f][1]}°`))
    for (let f = 1; f < 4; f++) assert.ok(t[f] > t[f - 1] + 5, `${label}: 食→小指应有清晰梯度 (${t.map(v => v.toFixed(0))})`)
  }

  // 2) 地面步态：慢走放松手 → 男 half→fist(0.35) / 女 relaxed↔half(0.52) → 男 fist(0.95) / 女稳稳停在 half(1.98)
  const grip = (body, v) => sampleGait(LOCOMOTION_PROFILES[body], v, 1, createGaitSample()).grip
  for (const body of ['m', 'f']) assert.ok(Math.abs(grip(body, 1.2) - 1) < 1e-6, `${body}: 慢走应为 relaxed`)
  assert.ok(Math.abs(grip('m', 4.0) - 2.35) < 0.02, `m 慢跑 half→fist(0.35): ${grip('m', 4.0)}`)
  assert.ok(Math.abs(grip('m', 9.0) - 2.95) < 0.02, `m 疾跑 fist(0.95): ${grip('m', 9.0)}`)
  assert.ok(Math.abs(grip('f', 4.0) - 1.52) < 0.02, `f 慢跑 relaxed↔half(0.52): ${grip('f', 4.0)}`)
  assert.ok(Math.abs(grip('f', 9.0) - 1.98) < 0.02 && grip('f', 9.5) <= 2.0 + 1e-9, `f 疾跑稳稳停在 half 半握，不死攥: ${grip('f', 9.0)}`)
  assert.ok(grip('m', 9.0) - grip('f', 9.0) > 0.9, '男实拳 vs 女半握：疾跑手型应一眼分明')
  // 腕屈伸：慢走/男疾跑不动腕，女疾跑轻盈微扬 +0.08
  const wrist = (body, v) => sampleGait(LOCOMOTION_PROFILES[body], v, 1, createGaitSample()).wristPitch
  assert.ok(wrist('m', 1.2) === 0 && wrist('f', 1.2) === 0 && wrist('m', 9.0) === 0, '慢走 / 男疾跑不应额外动腕')
  assert.ok(Math.abs(wrist('f', 9.0) - 0.08) < 1e-6, `f 疾跑腕部轻盈微扬 +0.08 (got ${wrist('f', 9.0)})`)
  let prev = -Infinity
  for (let v = 0.2; v <= 9.5; v += 0.1) {
    const g = grip('m', v)
    assert.ok(g >= prev - 1e-9, `m: 手型应随速度单调收紧 (v=${v.toFixed(1)})`)
    prev = g
  }

  // 3) 跳跃：男起跳/上升干脆收拳，顶点/下落放松到 open↔relaxed；女滞空更舒展；落地顺势微收 half
  const pose = createLocomotionPose()
  const air = (body, vy, jumpTime, speed = 5) => {
    const st = createLocomotionState()
    Object.assign(st, {speed, air: 1, jumped: true, jumpTime, vy, runJump: 0.5, leadLeft: true})
    sampleLocomotionPose(LOCOMOTION_PROFILES[body], DEFAULT_LOCOMOTION_METRICS, st, pose)
    return pose.grip
  }
  const m = {tk: air('m', 6.8, 0.02), rise: air('m', 4.5, 0.25), apex: air('m', 0, 0.35), fall: air('m', -6.5, 0.55)}
  const f = {tk: air('f', 6.8, 0.02), rise: air('f', 4.5, 0.25), apex: air('f', 0, 0.35), fall: air('f', -6.5, 0.55)}
  assert.ok(m.tk >= 2.9 && m.rise >= 2.7, `m 起跳/上升应收拳发力 (${m.tk}, ${m.rise})`)
  // 男跳落平衡手：relaxed → half 约 55%–65% 的有力 C 形（正面也不是平直梳子），仍远松于起跳收拳
  assert.ok(m.apex >= 1.5 && m.apex <= 1.8 && m.fall >= 1.4 && m.fall <= 1.7 && m.fall < m.apex,
    `m 顶点/下落应 relaxed→half 55%–65% 有力 C 形 (${m.apex}, ${m.fall})`)
  assert.ok(m.rise - m.fall > 1.0, `m 起跳收拳与下落平衡手应有明显张合节奏 (${m.rise}, ${m.fall})`)
  assert.ok(f.apex < 0.5 && f.fall < 0.5 && f.apex < m.apex && f.fall < m.fall, `f 滞空应更偏 open (${f.apex}, ${f.fall})`)
  assert.ok(f.tk < m.tk && f.tk <= 2.5, `f 起跳半握不死攥 (${f.tk})`)
  const land = (body, speed, landMoving) => {
    const st = createLocomotionState()
    Object.assign(st, {speed, land: 1, landDepth: 0.15, landMoving})
    sampleLocomotionPose(LOCOMOTION_PROFILES[body], DEFAULT_LOCOMOTION_METRICS, st, pose)
    return pose.grip
  }
  assert.ok(Math.abs(land('m', 0, 0) - LOCOMOTION_PROFILES.m.gripLand) < 1e-6 && LOCOMOTION_PROFILES.m.gripLand === 2, 'm 静止落地应顺势微收至 half')
  assert.ok(land('f', 0, 0) > 1.5 && land('f', 0, 0) < 2, 'f 静止落地轻收')
  assert.ok(land('m', 9, 1) >= grip('m', 9) - 1e-9, '疾跑落地不应把跑拳松开')
})

test('移动落地放宽 beta：支撑脚触地点按地速锁地，landGrip 变化时连续，landGrip=0 时与原步态等价', () => {
  const {LOCOMOTION_PROFILES, DEFAULT_LOCOMOTION_METRICS: M, sampleGait, createGaitSample, createLocomotionState, createLocomotionPose, sampleLocomotionPose} = locoMod
  // Ground lock of a planted foot: undo the heel / ball roll of the solved ankle target, giving the flat-foot
  // ankle position the sole is pinned to (the same for either pivot, so heel-off cannot fake a slide).
  const pivotZ = (side, leg) => {
    const a = M.ankle[side], piv = leg.foot >= 0 ? M.heel[side] : M.ball[side]
    const ry = a.y - piv.y, rz = a.z - piv.z
    return leg.ankleZ - ry * Math.sin(leg.foot) - rz * Math.cos(leg.foot) - (piv.z - a.z)
  }
  for (const body of ['m', 'f']) {
    const p = LOCOMOTION_PROFILES[body]
    for (const speed of [3.2, 6.0, 9.0]) {
      const g = sampleGait(p, speed, 1, createGaitSample())
      const sample = (phase, land) => {
        const st = createLocomotionState()
        Object.assign(st, {speed, phase, land, landDepth: 0.15, landMoving: 1, leadLeft: true})
        const pose = sampleLocomotionPose(p, M, st, createLocomotionPose())
        return pose.legs[0]
      }
      for (const phase of [0.02, 0.06, g.duty * 0.8]) {
        const base = sample(phase, 0)
        assert.equal(base.planted, 1, `${body} v=${speed}: 支撑期左脚应 planted`)
        for (const land of [0.1, 0.45, 0.9, 1]) {
          const leg = sample(phase, land)
          assert.ok(Math.abs(pivotZ(0, leg) - pivotZ(0, base)) < 1e-9,
            `${body} v=${speed} φ=${phase.toFixed(3)} land=${land}: 支撑脚触地点不应随 landGrip 前后滑动 (Δ=${(pivotZ(0, leg) - pivotZ(0, base)).toExponential(2)})`)
        }
      }
      // Planted travel per unit phase equals the ground travel (stance / duty) even with the widened landing duty.
      const d = 0.01, a0 = sample(0.03, 0.8), a1 = sample(0.03 + d, 0.8)
      const rate = (pivotZ(0, a1) - pivotZ(0, a0)) / d
      assert.ok(Math.abs(rate - g.stance / g.duty) < 1e-6, `${body} v=${speed}: 支撑脚位移速度 ${rate} 应等于地速 ${g.stance / g.duty}`)
      // The widened stance stays within the crouch's reach: at most +12 cm of extra planted travel.
      let last = 0
      for (let phase = 0; phase < 0.5; phase += 0.002) if (sample(phase, 1).planted === 1) last = phase
      assert.ok(last >= g.duty - 0.002, `${body} v=${speed}: 落地支撑期不应短于原步态`)
      assert.ok((last - g.duty) * g.stance / g.duty <= 0.12 + 1e-3, `${body} v=${speed}: 落地额外支撑行程 ${((last - g.duty) * g.stance / g.duty).toFixed(3)} 超出可达范围`)
    }
  }
})

test('慢走 / 跑步 / 疾跑连续速度谱单调递进（步频、抬膝、摆臂、前倾、脚踝迎角）', () => {
  const {LOCOMOTION_PROFILES, sampleGait, createGaitSample} = locoMod
  for (const body of ['m', 'f']) {
    const p = LOCOMOTION_PROFILES[body]
    const scale = body === 'm' ? 0.963 : 0.907
    const walk = sampleGait(p, 1.65, scale, createGaitSample())
    const run = sampleGait(p, 5.0, scale, createGaitSample())
    const sprint = sampleGait(p, 9.0, scale, createGaitSample())

    assert.ok(walk.cadence < run.cadence && run.cadence < sprint.cadence, `${body}: 步频应随速度递增`)
    assert.ok(walk.lift < run.lift && run.lift < sprint.lift, `${body}: 摆动腿抬高应随速度递增`)
    assert.ok(walk.armSwing < run.armSwing && run.armSwing < sprint.armSwing, `${body}: 摆臂幅度应递增`)
    assert.ok(Math.abs(walk.lean) < Math.abs(run.lean) && Math.abs(run.lean) < Math.abs(sprint.lean), `${body}: 前倾应递增`)
    assert.ok(walk.duty > run.duty && run.duty > sprint.duty, `${body}: 支撑占空比应随速度递减（从双支撑到腾空）`)
    assert.ok(walk.pitchStrike > run.pitchStrike && run.pitchStrike > sprint.pitchStrike, `${body}: 应由足跟着地平滑过渡到前掌着地`)
  }
})

test('跳跃全五阶段（takeoff → rise → apex → fall → land）与落地欠阻尼回弹曲线', () => {
  const {LOCOMOTION_PROFILES, DEFAULT_LOCOMOTION_METRICS, createLocomotionState, createLocomotionPose, sampleLocomotionPose, resolveJumpPhase, landingCurve} = locoMod

  // 1) 离散阶段解析覆盖全部 5 个跳跃阶段 + none
  assert.equal(resolveJumpPhase(true, true, 0.04, 6.5, false, 0.1), 'takeoff')
  assert.equal(resolveJumpPhase(true, true, 0.18, 4.2, false, 0.1), 'rise')
  assert.equal(resolveJumpPhase(true, true, 0.34, 0.3, false, 0.1), 'apex')
  assert.equal(resolveJumpPhase(true, true, 0.50, -4.8, false, 0.1), 'fall')
  assert.equal(resolveJumpPhase(false, false, 0, 0, true, 0.1), 'land')
  assert.equal(resolveJumpPhase(false, false, 0, 0, false, 0.1), 'none')

  // 2) 落地曲线：起点终点严格为 0，约 20% 处达正向压缩峰值，后段有轻微负向弹性回弹过冲
  assert.equal(landingCurve(0, 0.3), 0)
  assert.equal(landingCurve(0.3, 0.3), 0)
  let maxVal = -Infinity, minVal = Infinity, peakAt = 0
  for (let i = 1; i < 60; i++) {
    const t = (i / 60) * 0.3
    const v = landingCurve(t, 0.3)
    if (v > maxVal) { maxVal = v; peakAt = t / 0.3 }
    if (v < minVal) minVal = v
  }
  assert.ok(maxVal > 0.92 && maxVal < 1.08, `peak=${maxVal}`)
  assert.ok(peakAt > 0.12 && peakAt < 0.30, `peakAt=${peakAt}`)
  assert.ok(minVal < -0.05 && minVal > -0.22, `elastic overshoot=${minVal}`)

  // 3) 采样对比：上升展体 vs 顶点微收 vs 下落预备伸腿 vs 落地缓冲
  const pm = LOCOMOTION_PROFILES.m
  const pose = createLocomotionPose()
  const sampleAir = (vy, jumpTime, jumped = true) => {
    const st = createLocomotionState()
    st.air = 1; st.jumped = jumped; st.jumpTime = jumpTime; st.vy = vy; st.runJump = 0.5; st.leadLeft = true
    sampleLocomotionPose(pm, DEFAULT_LOCOMOTION_METRICS, st, pose)
    return {
      leadKnee: pose.legs[0].thigh - pose.legs[0].shin,
      trailKnee: pose.legs[1].thigh - pose.legs[1].shin,
      leadFoot: pose.legs[0].foot,
      armSwing: pose.arms[1].swing,
      armAbduct: pose.arms[0].abduct,
      torsoPitch: pose.torsoPitch,
    }
  }
  const tk = sampleAir(6.8, 0.08, true)
  const rise = sampleAir(4.5, 0.22, true)
  const apex = sampleAir(0.0, 0.35, true)
  const fall = sampleAir(-6.5, 0.55, true)
  assert.ok(tk.armSwing > rise.armSwing * 0.9, '起跳瞬间双臂应有力前上提摆')
  assert.ok(apex.trailKnee > rise.trailKnee + 0.25, '最高点后腿应自然微收蓄势')
  assert.ok(fall.armAbduct > rise.armAbduct + 0.25, '下落阶段手臂应向侧上外展维持平衡')
  assert.ok(fall.leadKnee < apex.leadKnee - 0.3, '下落阶段腿部应向前下探伸预备迎地')

  // 4) Fall 双臂：原地跳左右对称前外展开（仅 ≤0.05 呼吸差）；跑跳一前（斜前上）一后（后外侧）舒展剪影，
  //    长距下坠 alert 不把后臂拽回胸前；空中平衡手腕部轻盈微背伸
  for (const body of ['m', 'f']) {
    const p = LOCOMOTION_PROFILES[body]
    const air = (runJump, vy, jumpTime, alert = 0) => {
      const st = createLocomotionState()
      Object.assign(st, {speed: runJump ? 7.5 : 0, air: 1, jumped: true, jumpTime, vy, runJump, leadLeft: true, alert})
      const pose = sampleLocomotionPose(p, DEFAULT_LOCOMOTION_METRICS, st, createLocomotionPose())
      // leadLeft → the right arm (1) is the forward arm, the left (0) the back arm.
      return {fwd: pose.arms[1], back: pose.arms[0], legs: pose.legs}
    }
    for (const alert of [0, 1]) {
      const s = air(0, -6.5, 0.55, alert)
      for (const k of ['swing', 'abduct', 'elbow']) {
        assert.ok(Math.abs(s.fwd[k] - s.back[k]) <= 0.05 + 1e-9, `${body} 原地跳 Fall alert=${alert}: 双臂 ${k} 应左右对称 (Δ=${(s.fwd[k] - s.back[k]).toFixed(3)})`)
      }
      // 前外平衡姿：既前举又外展（任何 45° 侧视都不会有一臂直指镜头），不再是 60° 纯侧平伸
      assert.ok(s.fwd.swing > 0.35 && s.fwd.abduct > 0.5, `${body} 原地跳 Fall: 双臂应前外展开平衡 (${JSON.stringify(s.fwd)})`)
      if (!alert) assert.ok(s.fwd.abduct < 0.9 && s.fwd.abduct < s.fwd.swing * 2.2, `${body} 原地跳 Fall: 不应是纯侧平伸 (${JSON.stringify(s.fwd)})`)
      const r = air(1, -6.5, 0.55, alert)
      assert.ok(r.fwd.swing > 0.5 && r.fwd.abduct > 0.35 && r.fwd.elbow < 1.0, `${body} 跑跳 Fall alert=${alert}: 前臂应斜前上展开 (${JSON.stringify(r.fwd)})`)
      assert.ok(r.back.swing <= -0.6 && r.back.abduct > r.fwd.abduct, `${body} 跑跳 Fall alert=${alert}: 后臂应向后外侧舒展 (${JSON.stringify(r.back)})`)
      assert.ok(r.fwd.swing - r.back.swing > 1.1, `${body} 跑跳 Fall alert=${alert}: 一前一后剪影应干脆分明`)
    }
    assert.ok(Math.abs(air(1, -6.5, 0.55, 1).back.swing - air(1, -6.5, 0.55, 0).back.swing) < 1e-9, `${body}: alert 不应把跑跳后臂往前拽回胸前`)
    // 腕屈伸：起跳发力不动腕，下落平衡手 +0.14..+0.20 迎风微背伸，全程 ≤ 0.22 rad（无腕口台阶）
    const tkArms = air(1, 6.8, 0.02)
    assert.ok(tkArms.fwd.wristPitch === 0 && tkArms.back.wristPitch === 0, `${body}: 起跳发力手腕应保持中立`)
    for (const run of [0, 1]) {
      const f = air(run, -6.5, 0.55)
      for (const arm of [f.fwd, f.back]) assert.ok(arm.wristPitch >= 0.14 && arm.wristPitch <= 0.2, `${body} run=${run}: 下落平衡手腕背伸 ${arm.wristPitch.toFixed(3)} 应在 0.14–0.20`)
      const ap = air(run, 0, 0.35)
      for (const arm of [ap.fwd, ap.back]) assert.ok(arm.wristPitch > 0 && arm.wristPitch < 0.14, `${body} run=${run}: 顶点手腕应只轻微背伸`)
    }
  }
})

const smoothstepT = (a, b, v) => {
  const x = Math.min(1, Math.max(0, (v - a) / (b - a)))
  return x * x * (3 - 2 * x)
}

test('跑跳起跳至下落前脚与异侧前臂全程连贯同向不翻相（全相位纯解算扫描：Takeoff → Rise → Apex → Fall）', () => {
  const {LOCOMOTION_PROFILES, DEFAULT_LOCOMOTION_METRICS: M, createLocomotionState, createLocomotionPose, sampleLocomotionPose, resolveTakeoffLead} = locoMod
  // Ankle reach in front of the hip from the solved sagittal angles (the air pose does not rewrite ankleZ).
  const footFwd = (leg, side) => M.thighLen[side] * Math.sin(leg.thigh) + M.shinLen[side] * Math.sin(leg.shin)
  const gaitPose = createLocomotionPose(), airPose = createLocomotionPose()
  let oldFlip = 0, lagged = 0
  for (const body of ['m', 'f']) {
    const p = LOCOMOTION_PROFILES[body]
    for (const speed of [3.2, 5.0, 7.5, 9.0]) {
      for (let i = 0; i < 100; i++) {
        const phase = i / 100
        const st = createLocomotionState()
        Object.assign(st, {speed, phase})
        sampleLocomotionPose(p, M, st, gaitPose)
        const footGap = gaitPose.legs[1].ankleZ - gaitPose.legs[0].ankleZ // > 0: the left foot is ahead (forward −Z)
        const armGap = gaitPose.arms[0].swing - gaitPose.arms[1].swing // > 0: the left arm is ahead
        // The resolver reads the frozen ground gait, ignoring (and restoring) a partly faded-in air pose.
        st.air = 0.7
        resolveTakeoffLead(p, M, st)
        assert.equal(st.air, 0.7)
        const label = `${body} v=${speed} φ=${phase.toFixed(2)}`
        assert.equal(st.leadLeft, footGap >= 0, `${label}: 主导腿应为离地前步态在前的那只脚`)
        if (Math.abs(footGap) > 0.02 && st.leadLeft !== phase >= 0.5) oldFlip++
        // Gait arms trail the legs: in this window the lead leg's same-side arm is still (barely) forward.
        if (st.leadLeft ? armGap > 0 : armGap < 0) lagged++
        Object.assign(st, {air: 1, jumped: true, runJump: smoothstepT(1, 4, speed)})
        for (const [ph, vy, jumpTime] of [['takeoff0', 6.8, 0], ['takeoff', 6.8, 0.03], ['takeoff', 6.8, 0.06], ['rise', 4.5, 0.25], ['apex', 0, 0.35], ['fall', -6.5, 0.55]]) {
          Object.assign(st, {vy, jumpTime})
          sampleLocomotionPose(p, M, st, airPose)
          const lead = st.leadLeft ? 0 : 1, trail = 1 - lead
          const L = airPose.legs[lead], T = airPose.legs[trail]
          assert.ok(L.thigh > T.thigh + 0.3 && footFwd(L, lead) > footFwd(T, trail) + 0.15,
            `${label} ${ph}: 前脚 ${lead ? 'r' : 'l'} 应全程保持在前，不倒脚 (thigh ${L.thigh.toFixed(2)}/${T.thigh.toFixed(2)})`)
          // Takeoff → Fall: the forward arm is contralateral to the lead leg on every frame, including the takeoff
          // instant of the lagged-arm window (no whole-arm counter-blend, so Takeoff → Rise never swaps arms).
          assert.ok(airPose.arms[trail].swing > airPose.arms[lead].swing + 0.3,
            `${label} ${ph} t=${jumpTime}: 前臂应与前腿异侧且全程连贯同向，无 Takeoff→Rise 翻相`)
        }
      }
    }
  }
  assert.ok(oldFlip > 0, '回归覆盖：旧判定 phase ≥ 0.5 在刚着地脚仍在前的窗口会倒脚')
  assert.ok(lagged > 0, '回归覆盖：手臂相位略滞后于腿（同侧臂仍在前）的起跳窗口')
})

test('女跑跳 Takeoff/Rise 腿角不破膝长裙上限（后伸 ≥ −0.34、前抬 ≤ thighFwdMax、张角 ≤ 0.92·splitMax），起跳后摆臂外清', () => {
  const {LOCOMOTION_PROFILES, DEFAULT_LOCOMOTION_METRICS: M, createLocomotionState, createLocomotionPose, sampleLocomotionPose} = locoMod
  const pf = LOCOMOTION_PROFILES.f, pm = LOCOMOTION_PROFILES.m
  assert.ok(pf.airThighBackMin >= -0.34 && pf.airSplitMax <= pf.splitMax * 0.92 + 1e-9, '女裙空中腿角限位应收紧')
  assert.ok(pm.airThighBackMin <= pm.thighBackMin && pm.airSplitMax >= pm.splitMax, '男性空中腿角不受裙摆限位影响')
  const pose = createLocomotionPose()
  const keys = [[6.8, 0], [6.8, 0.03], [6.8, 0.06], [6.8, 0.1], [6.8, 0.14], [4.5, 0.25], [2.0, 0.3], [0, 0.35], [-3, 0.45], [-6.5, 0.55]]
  for (const speed of [1.5, 3.2, 5.0, 7.5, 9.0]) {
    for (const leadLeft of [true, false]) {
      for (const [vy, jumpTime] of keys) {
        const st = createLocomotionState()
        Object.assign(st, {speed, phase: 0.1, air: 1, jumped: true, jumpTime, vy, runJump: smoothstepT(1, 4, speed), leadLeft})
        sampleLocomotionPose(pf, M, st, pose)
        const [l, r] = pose.legs
        const label = `f v=${speed} lead=${leadLeft ? 'l' : 'r'} vy=${vy} t=${jumpTime}`
        for (const leg of [l, r]) {
          assert.ok(leg.thigh >= pf.airThighBackMin - 1e-9, `${label}: 后蹬腿后伸 ${leg.thigh.toFixed(3)} 破裙摆后下沿`)
          assert.ok(leg.thigh <= pf.thighFwdMax + 1e-9, `${label}: 前抬腿 ${leg.thigh.toFixed(3)} 超过 thighFwdMax`)
        }
        assert.ok(Math.abs(l.thigh - r.thigh) <= pf.airSplitMax + 1e-9, `${label}: 双腿张角 ${Math.abs(l.thigh - r.thigh).toFixed(3)} 超过裙摆上限`)
      }
    }
  }
  // The push-off leg gives its extension to a little more knee fold (the trailing shin still reads dynamic).
  const st = createLocomotionState()
  Object.assign(st, {speed: 7.5, air: 1, jumped: true, jumpTime: 0.1, vy: 6.8, runJump: 1, leadLeft: true})
  sampleLocomotionPose(pf, M, st, pose)
  const trail = pose.legs[1]
  assert.ok(trail.thigh - trail.shin > 0.2, `f 起跳后蹬腿应略增屈膝缓冲 (knee=${(trail.thigh - trail.shin).toFixed(3)})`)
  // Takeoff: the back-swung arm clears the skirt waist from behind.
  Object.assign(st, {jumpTime: 0.02})
  sampleLocomotionPose(pf, M, st, pose)
  assert.ok(pose.arms[0].swing < -0.3 && pose.arms[0].abduct >= 0.3, `f 起跳后摆臂应略外清 (swing=${pose.arms[0].swing.toFixed(2)}, abduct=${pose.arms[0].abduct.toFixed(2)})`)
})

test('真实 figure_m / figure_f 骨架：接地不穿地不浮空、手指朝掌心弯曲、静止与跑动落地均有缓冲、热切性别及 reset 零漂移', async () => {
  const {createLocomotionAnimator} = locoMod
  const {ensureAvatarRig} = rigMod

  for (const body of ['m', 'f']) {
    const {scene} = await loadAvatarScene(`figure_${body}`)
    const rig = ensureAvatarRig(scene)
    const loco = createLocomotionAnimator(scene, body)
    const pelvis = scene.getObjectByName('pelvis')
    const restPelvisPos = pelvis.position.clone()
    const restPelvisQuat = pelvis.quaternion.clone()

    // 1) idle (<0.12 m/s) 权重应保持 0，骨骼 100% 不被改动
    loco.frame.enabled = true
    loco.frame.grounded = true
    loco.frame.moving = false
    loco.frame.speed = 0
    for (let i = 0; i < 20; i++) { loco.reset(); loco.update(1 / 60) }
    assert.equal(loco.probe().blend, 0, `${body}: idle blend 必须为 0`)
    assert.ok(pelvis.position.distanceTo(restPelvisPos) < 1e-6, `${body}: idle 不应改变 pelvis.position`)

    // 2) walk / run / sprint 全周期脚底贴地包络检查 + 支撑期（planted，contact > 0.5）逐帧贴地不浮空不穿地
    const restSole = measureSolePerSide(scene, rig)
    for (const speed of [1.65, 5.0, 9.0]) {
      loco.halt()
      loco.frame.enabled = true
      loco.frame.grounded = true
      loco.frame.moving = true
      loco.frame.crouching = false
      loco.frame.speed = speed
      loco.frame.vy = 0
      loco.frame.jumped = false
      for (let i = 0; i < 40; i++) { loco.reset(); loco.update(1 / 60) }
      let minSole = Infinity
      const stanceFrames = {l: 0, r: 0}
      for (let i = 0; i < 60; i++) {
        loco.reset()
        loco.update(1 / 60)
        const sy = measureSoleLocalY(scene, rig)
        if (sy < minSole) minSole = sy
        const pr = loco.probe(), sole = measureSolePerSide(scene, rig)
        for (const [k, side] of [[0, 'l'], [1, 'r']]) {
          if (!(pr.planted[k] > 0.5 && pr.contact[k] > 0.5)) continue
          stanceFrames[side]++
          const yWorld = sole[side]
          assert.ok(yWorld <= STANCE_FLOAT && yWorld >= -0.045,
            `${body} v=${speed} frame=${i} ${side}: 支撑脚应逐帧贴地 (世界高 ${(yWorld * 100).toFixed(2)} cm, phase=${pr.stridePhase})`)
        }
      }
      assert.ok(minSole >= -0.045 && minSole <= 0.02, `${body} v=${speed}: minSole=${minSole} 超出安全贴地包络`)
      assert.ok(stanceFrames.l > 3 && stanceFrames.r > 3, `${body} v=${speed}: 两脚都应有支撑帧 (${JSON.stringify(stanceFrames)})`)
    }

    // 3) 疾跑自然握拳：指节朝掌心内弯且指尖收紧贴近手腕/掌心（不再呈张开铁爪）
    scene.updateMatrixWorld(true)
    const pHandL = new THREE.Vector3(), pIdx1L = new THREE.Vector3(), pIdx3L = new THREE.Vector3(), pTipL = new THREE.Vector3()
    const pHandR = new THREE.Vector3(), pIdx1R = new THREE.Vector3(), pIdx3R = new THREE.Vector3(), pTipR = new THREE.Vector3()
    scene.getObjectByName('hand_l').getWorldPosition(pHandL)
    scene.getObjectByName('index_01_l').getWorldPosition(pIdx1L)
    scene.getObjectByName('index_03_l').getWorldPosition(pIdx3L)
    scene.getObjectByName('index_04_leaf_l').getWorldPosition(pTipL)
    scene.getObjectByName('hand_r').getWorldPosition(pHandR)
    scene.getObjectByName('index_01_r').getWorldPosition(pIdx1R)
    scene.getObjectByName('index_03_r').getWorldPosition(pIdx3R)
    scene.getObjectByName('index_04_leaf_r').getWorldPosition(pTipR)
    assert.ok(pIdx3L.x - pIdx1L.x > 0.01, `${body}: 左手四指应向掌心内弯 (+X), delta=${pIdx3L.x - pIdx1L.x}`)
    assert.ok(pIdx3R.x - pIdx1R.x < -0.01, `${body}: 右手四指应向掌心内弯 (-X), delta=${pIdx3R.x - pIdx1R.x}`)
    assert.ok(pTipL.distanceTo(pHandL) < 0.12 && pTipR.distanceTo(pHandR) < 0.12, `${body}: 疾跑握拳指尖应紧收向掌心 (L=${pTipL.distanceTo(pHandL).toFixed(3)}, R=${pTipR.distanceTo(pHandR).toFixed(3)})`)

    // 4) 静止起跳 + 跑动起跳完整物理弧，覆盖全部五阶段且落地缓冲不穿地；halt() 后从干净确定相位重跑（连拍两段跑跳逐帧一致）
    const runTraces = []
    for (const runSpeed of [0, 7.5, 7.5]) {
      loco.halt()
      const h0 = loco.probe()
      assert.ok(h0.stridePhase === 0 && h0.speed === 0 && h0.airBlend === 0, `${body}: halt() 应归零相位/速度/滞空 (${JSON.stringify(h0)})`)
      const trace = []
      loco.frame.enabled = true
      loco.frame.grounded = true
      loco.frame.moving = runSpeed > 0
      loco.frame.speed = runSpeed
      loco.frame.vy = 0
      loco.frame.jumped = false
      if (runSpeed > 0) for (let i = 0; i < 30; i++) { loco.reset(); loco.update(1 / 60) }

      let y = 0, vy = Math.sqrt(48), grounded = false
      const seen = new Set()
      let maxLandCompress = 0, minLandSole = Infinity
      for (let i = 0; i < 80; i++) {
        const dt = 1 / 60
        if (!grounded) {
          vy += (vy > 0 ? -20 : -28) * dt
          y += vy * dt
          if (y <= 0) { y = 0; vy = 0; grounded = true }
        }
        loco.reset()
        loco.frame.grounded = grounded
        loco.frame.vy = vy
        loco.frame.jumped = i < 4
        loco.update(dt)
        const pr = loco.probe()
        seen.add(pr.jumpPhase)
        trace.push(`${pr.jumpPhase}/${pr.leadLeg}/${pr.stridePhase}/${pr.grip}/${pr.pelvisOffsetY}`)
        if (pr.jumpPhase === 'land') {
          maxLandCompress = Math.max(maxLandCompress, pr.landCompress)
          minLandSole = Math.min(minLandSole, measureSoleLocalY(scene, rig))
        }
      }
      for (const ph of ['takeoff', 'rise', 'apex', 'fall', 'land']) {
        assert.ok(seen.has(ph), `${body} runSpeed=${runSpeed}: 缺少跳跃阶段 ${ph} (seen=${[...seen]})`)
      }
      assert.ok(maxLandCompress > 0.5, `${body} runSpeed=${runSpeed}: 落地缓冲应显著触发 (max=${maxLandCompress})`)
      assert.ok(minLandSole >= -0.045, `${body} runSpeed=${runSpeed}: 落地缓冲不应穿地 (minLandSole=${minLandSole})`)
      if (runSpeed > 0) runTraces.push(trace.join(' '))
    }
    assert.equal(runTraces[0], runTraces[1], `${body}: halt() 后连拍第二段跑跳应与第一段逐帧一致（无残留相位偏移）`)

    // 5) reset() 与 halt() 完整恢复骨骼与 pelvis.position，无任何漂移
    loco.reset()
    assert.ok(pelvis.position.distanceTo(restPelvisPos) < 1e-6, `${body}: reset 后 pelvis.position 须完全还原`)
    assert.ok(pelvis.quaternion.angleTo(restPelvisQuat) < 1e-6, `${body}: reset 后 pelvis.quaternion 须完全还原`)

    // 6) 热切性别 setBody
    const nextBody = body === 'm' ? 'f' : 'm'
    loco.setBody(nextBody)
    assert.equal(loco.body, nextBody)
    assert.equal(loco.probe().body, nextBody)
  }
})

test('真实 figure_m / figure_f 新手模红线：thumb_01 ≤35°、四指 ≤245°、指尖不穿掌不穿背、握拳拇指 tuck 横压、慢走垂手不蹭腿', async () => {
  const {createLocomotionAnimator} = locoMod
  const {ensureAvatarRig} = rigMod

  let shotM
  for (const body of ['m', 'f']) {
    const {scene} = await loadAvatarScene(`figure_${body}`)
    ensureAvatarRig(scene)
    const bind = bindLocals(scene)
    const loco = createLocomotionAnimator(scene, body)
    // 新手模（IDOK-601）：手长 16.53 cm、拇指 9.05 cm（CP 单位下手腕→中指尖骨链）
    {
      scene.updateMatrixWorld(true)
      const inv = new THREE.Matrix4().copy(scene.getObjectByName('CreatorProportions').matrixWorld).invert()
      const P = n => scene.getObjectByName(n).getWorldPosition(new THREE.Vector3()).applyMatrix4(inv)
      const chain = names => names.reduce((s, n, i) => (i ? s + P(n).distanceTo(P(names[i - 1])) : 0), 0)
      const hand = chain(['hand_l', 'middle_01_l', 'middle_02_l', 'middle_03_l', 'middle_04_leaf_l'])
      const thumb = chain(['thumb_01_l', 'thumb_02_l', 'thumb_03_l', 'thumb_04_leaf_l'])
      assert.ok(hand > 0.14 && hand < 0.175, `${body}: 手骨链长 ${(hand * 100).toFixed(2)} cm 应符合 16.53 cm 新手模`)
      assert.ok(thumb > 0.07 && thumb < 0.1, `${body}: 拇指骨链长 ${(thumb * 100).toFixed(2)} cm 应符合 9.05 cm 新手模`)
    }

    const redLines = (label, h) => {
      assert.ok(h.thumb01 <= 35, `${label}: thumb_01 偏离绑定 ${h.thumb01.toFixed(1)}° > 35°（大鱼际会拧塌）`)
      h.curl.forEach((c, f) => assert.ok(c <= 245, `${label}: ${DIGITS[f]} 总卷曲 ${c.toFixed(1)}° > 245°`))
      h.tips.forEach((t, f) => assert.ok(t.p > 0.004, `${label}: ${DIGITS[f]} 指尖扎向手背一侧 (palmar=${(t.p * 100).toFixed(2)} cm)`))
      assert.ok(h.thumbTip.p > 0, `${label}: 拇指尖不应翻到手背 (palmar=${(h.thumbTip.p * 100).toFixed(2)} cm)`)
    }
    const shot = {}
    for (const [gait, speed] of [['slow', 0.8], ['walk', 1.4], ['run', 4.0], ['sprint', 9.0]]) {
      settleGait(loco, speed, 90)
      let hipFrames = 0, minWristHip = Infinity, minTipLow = Infinity
      for (let i = 0; i < 96; i++) {
        loco.reset()
        loco.update(1 / 60)
        for (const side of ['l', 'r']) {
          const h = handMetrics(scene, bind, side)
          redLines(`${body} ${gait} ${side} #${i}`, h)
          if (h.wrist.y >= 0.85 && h.wrist.y <= 0.92) { hipFrames++; minWristHip = Math.min(minWristHip, Math.abs(h.wrist.x)) }
          if (h.wrist.y < 0.98) minTipLow = Math.min(minTipLow, h.tipX)
        }
      }
      if (gait === 'slow' || gait === 'walk') {
        // 垂手经过髋部高度时腕部外清、指尖/拇指尖也不蹭大腿/裙
        assert.ok(hipFrames > 0, `${body} ${gait}: 垂手应经过髋部高度`)
        // 女性 A 字膝长裙在髋下外张：慢走垂手需更宽日照净空，拇指外沿不贴裙沿
        const wristClear = body === 'f' ? 0.245 : 0.23
        assert.ok(minWristHip >= wristClear, `${body} ${gait}: 腕部经过髋部 |x|=${minWristHip.toFixed(3)} 应 ≥ ${wristClear}`)
        assert.ok(minTipLow >= TIP_CLEAR, `${body} ${gait}: 指尖/拇指尖 |x|=${minTipLow.toFixed(3)} 应 ≥ ${TIP_CLEAR}`)
      }
      shot[gait] = ['l', 'r'].map(side => handMetrics(scene, bind, side))
    }

    // 放松手（慢走）：拇指顺贴食指侧、不外撇不翘掌心，指尖自然微曲
    for (const h of shot.walk) {
      assert.ok(h.curl.every(c => c > 20 && c < 80), `${body} walk: 放松手微曲 (${h.curl.map(c => c.toFixed(0))})`)
      assert.ok(h.thumbTip.r - h.knuckles[0].r < 0.025, `${body} walk: 拇指不外撇 (Δradial=${((h.thumbTip.r - h.knuckles[0].r) * 100).toFixed(2)} cm)`)
      assert.ok(h.thumbTip.p < 0.04, `${body} walk: 拇指不翘向大腿 (palmar=${(h.thumbTip.p * 100).toFixed(2)} cm)`)
    }
    const sprintCurl = shot.sprint[0].curl[0], runCurl = shot.run[0].curl[0], walkCurl = shot.walk[0].curl[0]
    assert.ok(walkCurl < runCurl && runCurl < sprintCurl, `${body}: 手型应随步态收紧 (${walkCurl.toFixed(0)} → ${runCurl.toFixed(0)} → ${sprintCurl.toFixed(0)})`)
    if (body === 'm') {
      // 男性疾跑紧实跑拳：指腹落在掌心前（不穿掌）、指尖收回到指节线以内、拇指 tuck 横压食/中指中节
      for (const h of shot.sprint) {
        assert.ok(h.curl.every(c => c > 200), `m sprint: 应为紧实跑拳 (${h.curl.map(c => c.toFixed(0))})`)
        h.tips.forEach((t, f) => {
          assert.ok(t.p >= FIST_TIP_PALMAR, `m sprint: ${DIGITS[f]} 指尖扎进掌心 (palmar=${(t.p * 100).toFixed(2)} cm)`)
          assert.ok(t.a < h.knuckles[f].a - 0.015, `m sprint: ${DIGITS[f]} 指尖应收回到掌心 (along ${(t.a * 100).toFixed(1)} vs 指节 ${(h.knuckles[f].a * 100).toFixed(1)} cm)`)
        })
        assert.ok(h.tuck <= 0.03, `m sprint: 拇指应横压食/中指中节 (距离 ${(h.tuck * 100).toFixed(2)} cm)`)
        assert.ok(h.thumbTip.p > h.knuckles[0].p + 0.02, `m sprint: 拇指不能悬空在拳侧 (palmar=${(h.thumbTip.p * 100).toFixed(2)} cm)`)
        assert.ok(h.thumbTip.r < h.knuckles[0].r, `m sprint: 拇指不能外撇到食指外侧 (radial=${(h.thumbTip.r * 100).toFixed(2)} cm)`)
      }
    } else {
      // 女性疾跑：灵动轻盈半握（95°–155°，食→小指梯度 + 掌心透气空腔），与男 ~220° 实拳一眼分明
      for (const h of shot.sprint) {
        assert.ok(h.curl.every(c => c >= 95 && c <= 155), `f sprint: 应为灵动半握 95°–155° (${h.curl.map(c => c.toFixed(0))})`)
        for (let f = 1; f < 4; f++) assert.ok(h.curl[f] > h.curl[f - 1], `f sprint: 食→小指应渐进收拢 (${h.curl.map(c => c.toFixed(0))})`)
        assert.ok(shotM.sprint.every(hm => hm.curl[0] - h.curl[0] > 80), `f sprint 食指 ${h.curl[0].toFixed(0)}° 应明显松于男实拳`)
      }
    }

    // 跳跃：起跳收拳 / 顶点与下落舒展平衡手（女更舒展） / 全程红线
    settleGait(loco, 0, 4)
    let y = 0, vy = Math.sqrt(48), grounded = false
    const phaseCurl = {}
    const fallFinger = [Infinity, Infinity, Infinity, Infinity]
    for (let i = 0; i < 80; i++) {
      const dt = 1 / 60
      if (!grounded) {
        vy += (vy > 0 ? -20 : -28) * dt
        y += vy * dt
        if (y <= 0) { y = 0; vy = 0; grounded = true }
      }
      loco.reset()
      loco.frame.grounded = grounded
      loco.frame.vy = vy
      loco.frame.jumped = i < 4
      loco.update(dt)
      const pr = loco.probe()
      // After the landing the layer fades out and the (test-less) mixer pose is the straight bind hand.
      if (pr.jumpPhase === 'none') continue
      for (const side of ['l', 'r']) {
        const h = handMetrics(scene, bind, side)
        redLines(`${body} jump ${pr.jumpPhase} ${side} #${i}`, h)
        const c = h.curl.reduce((s, v) => s + v, 0) / 4
        const k = pr.jumpPhase
        phaseCurl[k] = phaseCurl[k] ? {min: Math.min(phaseCurl[k].min, c), max: Math.max(phaseCurl[k].max, c)} : {min: c, max: c}
        if (k === 'fall') for (let j = 0; j < 4; j++) fallFinger[j] = Math.min(fallFinger[j], h.curl[j])
      }
    }
    for (const ph of ['takeoff', 'rise', 'apex', 'fall', 'land']) assert.ok(phaseCurl[ph], `${body}: 跳跃缺少阶段 ${ph}`)
    assert.ok(phaseCurl.fall.min >= 35 && phaseCurl.apex.min >= 35, `${body}: 平衡手应有雕塑感弧度，不是笔直木板 (${JSON.stringify(phaseCurl)})`)
    // 女跳落平衡手：偏 open 的舒展轻盈手
    if (body === 'f') assert.ok(phaseCurl.fall.min < 70 && phaseCurl.apex.min < 80, `f: 顶点/下落应舒展平衡手 (${JSON.stringify(phaseCurl)})`)
    // 男跳落平衡手：relaxed→half 55%–65%，四指 ≈ 75° / 88° / 99° / 108°（平均 ≈ 91°–99°），正侧面均为有力 C 形
    // 而非平直梳子，且仍明显松于起跳收拳（~205°–225°）
    if (body === 'm') assert.ok(phaseCurl.fall.min >= 80 && phaseCurl.fall.min <= 108 && phaseCurl.apex.min >= 80 && phaseCurl.apex.min <= 115,
      `m: 跳落平衡手应为 relaxed→half 55%–65% 有力 C 形 (${JSON.stringify(phaseCurl)})`)
    // 男下落四指逐指均弯（食→小指 ≈ 75° / 88° / 99° / 108°），食指单指也不得回到直板
    if (body === 'm') assert.ok(fallFinger.every((v, j) => v >= 60 + 6 * j && v <= 125),
      `m: 下落四指应均匀弯曲 (${fallFinger.map(v => v.toFixed(0)).join('/')})`)
    assert.ok(phaseCurl.rise.max > phaseCurl.fall.min + 60, `${body}: 起跳/上升应明显收紧 (${JSON.stringify(phaseCurl)})`)
    shot.jump = phaseCurl
    if (body === 'm') shotM = shot
    else assert.ok(shot.jump.fall.min < shotM.jump.fall.min, `f 下落手应比 m 更舒展 (${shot.jump.fall.min.toFixed(0)} vs ${shotM.jump.fall.min.toFixed(0)})`)
  }
})

test('联机远端角色 createRemoteLocomotionFeed：按各自 avatar.body 展现性别跑步差异并推算起跳/滞空/落地', async () => {
  const {createLocomotionAnimator, createRemoteLocomotionFeed} = locoMod
  const {ensureAvatarRig} = rigMod

  const mGlb = await loadAvatarScene('figure_m')
  const fGlb = await loadAvatarScene('figure_f')
  ensureAvatarRig(mGlb.scene)
  ensureAvatarRig(fGlb.scene)
  const locoM = createLocomotionAnimator(mGlb.scene, 'm')
  const locoF = createLocomotionAnimator(fGlb.scene, 'f')
  const feedM = createRemoteLocomotionFeed(locoM)
  const feedF = createRemoteLocomotionFeed(locoF)

  // 远端 7.5 m/s 跑步 1 秒：验证两者均生效且步频/姿态区分明显
  for (let i = 0; i < 60; i++) {
    locoM.reset(); locoF.reset()
    feedM(1 / 60, 0, 0, true, 7.5, 0, true)
    feedF(1 / 60, 0, 0, true, 7.5, 0, true)
  }
  const pm = locoM.probe(), pf = locoF.probe()
  assert.equal(pm.body, 'm')
  assert.equal(pf.body, 'f')
  assert.ok(pm.blend > 0.95 && pf.blend > 0.95, '远端跑步 blend 应拉满')
  assert.ok(pf.cadence > pm.cadence * 1.08, `远端女步频 (${pf.cadence}) 应明显快于男 (${pm.cadence})`)

  /**
   * Remote jump as net-players sees it: physics at `dt`, the pose packet (y, gr) only refreshed every `every`
   * frames (20 Hz at 60 fps), and the shown root chasing the latest packet with the same 1 − e^(−20·dt) smoothing.
   * `ledge`: the jump is caught by a ledge top while still rising (step-up / mantle), so the packet is grounded
   * above the shown root.
   */
  const remoteJump = (feed, loco, {dt = 1 / 60, every = 3, frames = 100, ledge = null, speed = 6} = {}) => {
    loco.halt()
    let y = 0, vy = 0, gr = true, packetY = 0, packetGr = true, shownY = 0
    const log = []
    for (let i = -6; i < frames; i++) {
      if (i === 0) { vy = Math.sqrt(48); gr = false }
      if (i >= 0 && !gr) {
        vy += (vy > 0 ? -20 : -28) * dt
        y += vy * dt
        if (ledge !== null && vy > 0 && y >= ledge) { y = ledge; vy = 0; gr = true }
        if (y <= 0) { y = 0; vy = 0; gr = true }
      }
      const k = i + 6
      if (k % every === 0) { packetY = y; packetGr = gr }
      shownY += (packetY - shownY) * (1 - Math.exp(-20 * dt))
      loco.reset()
      feed(dt, shownY, packetY, packetGr, speed, 0, true)
      if (i >= 0) log.push({i, shownY, packetY, packetGr, ...loco.probe()})
    }
    return log
  }

  // 1) 平地跳：20 Hz 发包 + 平滑跟随依然推算出 rise / apex / fall / land
  const flat = remoteJump(feedM, locoM)
  const flatPhases = new Set(flat.map(f => f.jumpPhase))
  for (const ph of ['rise', 'apex', 'fall', 'land']) assert.ok(flatPhases.has(ph), `远端跳跃缺少阶段 ${ph} (seen=${[...flatPhases]})`)
  const touch = flat.find(f => f.jumpPhase === 'land')
  assert.ok(Math.abs(touch.shownY - touch.packetY) < 0.08, `平地落地压缩应等到可见触地 (shown=${touch.shownY.toFixed(3)})`)

  // 2) 跳上高台（packetY > shownY）：包已落地但可见根节点还在台下，必须延迟到可见触地才进入落地压缩
  for (const [feed, loco, body] of [[feedM, locoM, 'm'], [feedF, locoF, 'f']]) {
    const log = remoteJump(feed, loco, {ledge: 0.65})
    const caught = log.findIndex(f => f.packetGr && f.packetY === 0.65)
    assert.ok(caught >= 0, `${body}: 高台用例应出现台上落地包`)
    assert.ok(log[caught].packetY - log[caught].shownY > 0.08, `${body}: 落地包到达时可见根节点应仍在台下 (Δ=${(log[caught].packetY - log[caught].shownY).toFixed(3)})`)
    const landAt = log.findIndex(f => f.jumpPhase === 'land')
    assert.ok(landAt > caught, `${body}: 应延迟到可见触地后才落地 (caught=${caught}, land=${landAt})`)
    for (let i = caught; i < landAt; i++) {
      assert.ok(log[i].landCompress === 0, `${body}: 台下可见阶段不得提前落地压缩 (#${i}, Δ=${(log[i].packetY - log[i].shownY).toFixed(3)})`)
    }
    assert.ok(log[landAt].packetY - log[landAt].shownY < 0.08, `${body}: 落地压缩应在可见触地时开始`)
  }

  // 3) 低帧率 dt=0.1：远端起跳检测首帧仍采样 takeoff（jumpTime = 0），不被直接跳过
  for (const [feed, loco, body] of [[feedM, locoM, 'm'], [feedF, locoF, 'f']]) {
    const log = remoteJump(feed, loco, {dt: 0.1, every: 1, frames: 12, speed: 0})
    const first = log.find(f => f.jumpPhase !== 'none')
    assert.ok(first, `${body}: dt=0.1 远端应识别起跳`)
    assert.equal(first.jumpPhase, 'takeoff', `${body}: dt=0.1 远端起跳首帧应为 takeoff (got ${first.jumpPhase})`)
  }
})

test('远端坡道/楼梯匀速跑动（±4.6 m/s 上下楼梯与坡道、20 Hz 发包）：gr 全程 true 时绝不误判离地', async () => {
  const {createLocomotionAnimator, createRemoteLocomotionFeed} = locoMod
  const {ensureAvatarRig} = rigMod

  /**
   * Remote run over stairs (0.17 m risers / 0.28 m treads, the packet height snaps per step) or a 30° ramp at
   * `speed` m/s, `dir` = +1 up / −1 down. Pose packets every `every` frames (20 Hz at 60 fps), gr stays true, and the
   * shown root chases the packet with the net-players 1 − e^(−20·dt) smoothing, so it trails by well over 8 cm.
   */
  const remoteSlope = (feed, loco, {speed = 4.6, dir = 1, stairs = true, dt = 1 / 60, every = 3, frames = 150} = {}) => {
    loco.halt()
    let x = 0, packetY = 0, shownY = 0
    const log = []
    for (let i = 0; i < frames; i++) {
      x += speed * dt
      const h = dir * (stairs ? Math.floor(x / 0.28) * 0.17 : x * Math.tan(Math.PI / 6))
      if (i % every === 0) packetY = h
      shownY += (packetY - shownY) * (1 - Math.exp(-20 * dt))
      loco.reset()
      feed(dt, shownY, packetY, true, speed, 0, true)
      log.push({gap: Math.abs(shownY - packetY), ...loco.probe()})
    }
    return log
  }

  for (const body of ['m', 'f']) {
    const glb = await loadAvatarScene(body === 'm' ? 'figure_m' : 'figure_f')
    ensureAvatarRig(glb.scene)
    const loco = createLocomotionAnimator(glb.scene, body)
    const feed = createRemoteLocomotionFeed(loco)
    for (const [label, dir, stairs] of [['上楼梯', 1, true], ['下楼梯', -1, true], ['上坡', 1, false], ['下坡', -1, false]]) {
      const tag = `${body} ${label}`
      const log = remoteSlope(feed, loco, {dir, stairs})
      const maxGap = log.reduce((m, f) => Math.max(m, f.gap), 0)
      assert.ok(maxGap > 0.08, `${tag}: 用例应复现可见根节点落后包高度 > 8 cm (maxGap=${maxGap.toFixed(3)})`)
      let advance = 0
      for (let i = 0; i < log.length; i++) {
        const f = log[i]
        assert.equal(f.jumpPhase, 'none', `${tag} #${i}: 不得误入跳跃阶段 (gap=${f.gap.toFixed(3)})`)
        assert.equal(f.airBlend, 0, `${tag} #${i}: 不得误触发滞空姿态 (air=${f.airBlend})`)
        assert.equal(f.landCompress, 0, `${tag} #${i}: 不得误触发落地缓冲下蹲 (land=${f.landCompress})`)
        if (i === 0) continue
        let d = f.stridePhase - log[i - 1].stridePhase
        if (d < -0.5) d += 1
        if (i >= 10) assert.ok(d > 0, `${tag} #${i}: 步态相位不得冻结/倒退 (Δ=${d})`)
        advance += d
      }
      assert.ok(advance > 2, `${tag}: 2.5 s 匀速跑动步态应持续推进 (advance=${advance.toFixed(2)} 周)`)
    }
  }
})

test('低帧率 dt=0.1：本地起跳检测首帧采样 jumpTime=0 的 takeoff', async () => {
  const {createLocomotionAnimator} = locoMod
  const {ensureAvatarRig} = rigMod
  for (const body of ['m', 'f']) {
    const {scene} = await loadAvatarScene(`figure_${body}`)
    ensureAvatarRig(scene)
    const loco = createLocomotionAnimator(scene, body)
    settleGait(loco, 0, 3, 0.1)
    loco.reset()
    Object.assign(loco.frame, {grounded: false, vy: 6.5, jumped: true})
    loco.update(0.1)
    const first = loco.probe()
    assert.equal(first.jumpPhase, 'takeoff', `${body}: dt=0.1 起跳首帧应为 takeoff (got ${first.jumpPhase})`)
    assert.ok(first.blend > 0.85, `${body}: 起跳首帧应立刻进入爆发混合 (blend=${first.blend})`)
    for (const vy of [4.5, 2.5]) {
      loco.reset()
      Object.assign(loco.frame, {vy, jumped: true})
      loco.update(0.1)
    }
    assert.equal(loco.probe().jumpPhase, 'rise', `${body}: jumpTime 0.2 s 后进入 rise`)
  }
})
