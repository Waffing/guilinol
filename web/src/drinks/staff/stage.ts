import * as THREE from 'three'
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js'
import type { AvatarRig } from '../../walk/avatar-rig.ts'
import { createDrinkCupModel, type DrinkCupVisual } from '../hold/cup-model.ts'
import { DRINKS_MENU_BY_ID } from '../menu/menu.ts'
import { DEFAULT_MASTER_DRINKS_SKIN } from '../menu/skin.ts'
import type { DrinkId } from '../props/catalog.ts'
import { buildRecruitStandee, type RecruitStandeeController } from '../props/recruit-sign.ts'
import type { DrinksCupSlot } from '../shop/anchors.ts'
import { DRINKS_SHOP_BRAND } from '../shop/brand.ts'
import type { DrinksStaffAnchors } from './anchors.ts'
import type { CraftBenchSnapshot } from './craft.ts'
import type { DrinksStaffSnapshot } from './shift.ts'

export interface DrinksStaffStageOptions {
  readonly parent: THREE.Object3D
  readonly anchors: DrinksStaffAnchors
  readonly sampleLocalGroundY?: (lx: number, lz: number) => number
}

export interface DrinksStaffStageMetrics {
  readonly lightsCount: number
  readonly recruitStandeeMounted: boolean
  readonly cupVisible: boolean
  readonly activeCupDrinkId: string | null
  readonly activeSlotY: number
  /** 员工翻板门目标状态（= `snap.staffGateOpen`，与碰撞开关同源）。 */
  readonly staffGateOpen: boolean
  /** 翻板门当前开角（0 = 与吧台沿对齐关闭；{@link DRINKS_STAFF_GATE_OPEN_RAD} = 全开摆向后场）。 */
  readonly staffGateAngleRad: number
  /** 地面进工位引导箭头是否可见。 */
  readonly staffGuideVisible: boolean
}

/** 员工翻板门全开角：东 / 西双扇对开，各自摆向后场（-Z）95°。 */
export const DRINKS_STAFF_GATE_OPEN_RAD = (95 * Math.PI) / 180
/** 回弹下限：关门时轻微越过吧台线外摆后回正。 */
const GATE_MIN_RAD = (-12 * Math.PI) / 180
const GATE_TOP_Y = 0.94
/** 西扇铰轴自吧台东端内收 5cm：全开时扇面与石英台面东沿保持 ≥1cm 净距。 */
const GATE_WEST_AXIS_INSET_M = 0.05
/** 两扇关闭时中缝。 */
const GATE_CENTER_GAP_M = 0.04
const GATE_KNUCKLES: ReadonlyArray<readonly [number, number]> = [
  [0.24, 0.4],
  [0.68, 0.84],
]
const GUIDE_COLOR = '#c84b31'
const GUIDE_MAX_OPACITY = 0.72
const GUIDE_SPACING_M = 0.75

function paintVertexColor(geo: THREE.BufferGeometry, hex: string): THREE.BufferGeometry {
  const c = new THREE.Color(hex)
  const n = geo.getAttribute('position').count
  const arr = new Float32Array(n * 3)
  for (let i = 0; i < n; i++) {
    arr[i * 3] = c.r
    arr[i * 3 + 1] = c.g
    arr[i * 3 + 2] = c.b
  }
  geo.setAttribute('color', new THREE.BufferAttribute(arr, 3))
  return geo
}

function mergeOwned(parts: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const merged = mergeGeometries(parts, false)
  for (const p of parts) p.dispose()
  if (!merged) throw new Error('drinks staff gate: geometry merge failed')
  return merged
}

interface GatePalette {
  readonly cream: string
  readonly red: string
  readonly steel: string
}

/** 单扇翻板（铰轴为原点、沿 +X 伸出）：奶油面板 + 品牌红顶沿 / 腰线 + 钢踢脚板 + 圆润红端柱 + 双铰 + 两面红底奶油心圆标。 */
function buildGateLeafGeometry(len: number, pal: GatePalette): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = []
  const slab = (x0: number, x1: number, y0: number, y1: number, halfT: number, hex: string) => {
    const g = new THREE.BoxGeometry(x1 - x0, y1 - y0, halfT * 2)
    g.translate((x0 + x1) / 2, (y0 + y1) / 2, 0)
    parts.push(paintVertexColor(g, hex))
  }
  const x0 = 0.025
  const x1 = len - 0.02
  slab(x0, x1, 0.16, 0.86, 0.016, pal.cream)
  slab(x0, x1, 0.86, GATE_TOP_Y, 0.02, pal.red)
  slab(x0, x1, 0.5, 0.56, 0.0185, pal.red)
  slab(x0, x1, 0.12, 0.2, 0.0185, pal.steel)
  const stile = new THREE.CylinderGeometry(0.02, 0.02, GATE_TOP_Y - 0.12, 8)
  stile.translate(len - 0.02, (GATE_TOP_Y + 0.12) / 2, 0)
  parts.push(paintVertexColor(stile, pal.red))
  for (const [y0, y1] of GATE_KNUCKLES) {
    const knuckle = new THREE.CylinderGeometry(0.016, 0.016, y1 - y0, 6)
    knuckle.translate(0, (y0 + y1) / 2, 0)
    parts.push(paintVertexColor(knuckle, pal.steel))
    slab(0, 0.06, y0 + 0.02, y1 - 0.02, 0.019, pal.steel)
  }
  for (const side of [1, -1]) {
    const outer = new THREE.CircleGeometry(0.075, 16)
    const inner = new THREE.CircleGeometry(0.042, 12)
    if (side < 0) {
      outer.rotateY(Math.PI)
      inner.rotateY(Math.PI)
    }
    outer.translate(len * 0.5, 0.71, side * 0.0195)
    inner.translate(len * 0.5, 0.71, side * 0.0215)
    parts.push(paintVertexColor(outer, pal.red), paintVertexColor(inner, pal.cream))
  }
  return mergeOwned(parts)
}

/** 地面 V 形引导箭头（平铺于地面，尖端指向局部 -Z）。 */
function buildChevronGeometry(): THREE.BufferGeometry {
  const w = 0.2
  const h = 0.2
  const t = 0.085
  const s = new THREE.Shape()
  s.moveTo(0, h)
  s.lineTo(w, h - w)
  s.lineTo(w, h - w - t)
  s.lineTo(0, h - t)
  s.lineTo(-w, h - w - t)
  s.lineTo(-w, h - w)
  s.closePath()
  const geo = new THREE.ShapeGeometry(s)
  geo.translate(0, -(h - w - t + h) / 2, 0)
  geo.rotateX(-Math.PI / 2)
  return geo
}

export interface DrinksStaffStageController {
  readonly group: THREE.Group
  readonly recruitStandee: RecruitStandeeController
  sync(snap: DrinksStaffSnapshot, dtSec: number, figure?: THREE.Object3D | null): void
  resetCharacterPose(figure?: THREE.Object3D | null): void
  getMetrics(): DrinksStaffStageMetrics
  dispose(): void
}

function resolveTargetCupSlot(anchors: DrinksStaffAnchors, bench: CraftBenchSnapshot): DrinksCupSlot {
  if (bench.stage === 'prep') return anchors.toppingStation.cupSlot
  if (bench.stage === 'pour') {
    return bench.recipe.pour.mode === 'soft_serve'
      ? anchors.iceCreamStation.cupSlot
      : anchors.teaMilkStation.cupSlot
  }
  if (bench.stage === 'finish') {
    if (bench.recipe.finish.kind === 'shake') return anchors.shakeStation.cupSlot
    if (bench.recipe.finish.icon === 'softserve') return anchors.iceCreamStation.cupSlot
    return anchors.teaMilkStation.cupSlot
  }
  return anchors.sealStation.cupSlot
}

/**
 * 蜜雪打工 3D 舞台层（严守单父节点 `slots.staff`、零 `THREE.Light`）：
 * - 门外真实 A 字金属招聘立牌（对齐 `anchors.recruitStandee` + `sampleLocalGroundY`）；
 * - 复用 `IDOK-317` 精细 3D 饮品杯（`mountMode: 'tabletop'`，杯底严丝合缝贴合 `IDOK-314` 工位 `cupSlot`），
 *   随 ①备料→②注液→③摇杯/点缀→④封口→⑤递出餐台实时切换小料/液位/盖勺、带阻尼弹跳与摇晃动效；
 * - 值班操作时微幅驱动玩家双臂工作手势，离班/收台自动归零。
 */
export function createDrinksStaffStage(opts: DrinksStaffStageOptions): DrinksStaffStageController {
  const { parent, anchors, sampleLocalGroundY } = opts

  const group = new THREE.Group()
  group.name = 'drinks-staff-stage'
  group.position.set(0, 0, 0)
  group.rotation.set(0, 0, 0)
  parent.add(group)

  // 1) 门外双面 A 字招聘立牌
  const recruitStandee = buildRecruitStandee({
    brandName: '蜜雪冰城',
    headline: '招聘',
    rolesLine: '调饮师 · 全/兼职',
    salaryLine: '单班现结 · 多劳多得',
    actionHint: '门店直招 · 入职穿工装',
  })
  const standeeGroundY = sampleLocalGroundY
    ? sampleLocalGroundY(anchors.recruitStandee.x, anchors.recruitStandee.z)
    : 0
  recruitStandee.group.position.set(anchors.recruitStandee.x, standeeGroundY, anchors.recruitStandee.z)
  recruitStandee.group.rotation.y = anchors.recruitStandee.yaw
  group.add(recruitStandee.group)

  // 2) 低调地面环标识（零光源，仅在靠近立牌或吧台内待机时轻显）
  const ringGeos: THREE.BufferGeometry[] = []
  const ringMats: THREE.Material[] = []

  const recruitRingGeo = new THREE.RingGeometry(0.42, 0.5, 28)
  recruitRingGeo.rotateX(-Math.PI / 2)
  ringGeos.push(recruitRingGeo)
  const recruitRingMat = new THREE.MeshBasicMaterial({
    color: '#c84b31',
    transparent: true,
    opacity: 0.42,
    depthWrite: false,
    side: THREE.DoubleSide,
  })
  ringMats.push(recruitRingMat)
  const recruitRing = new THREE.Mesh(recruitRingGeo, recruitRingMat)
  recruitRing.name = 'drinks-staff-recruit-ring'
  recruitRing.position.set(anchors.recruitStandee.x, standeeGroundY + 0.018, anchors.recruitStandee.z)
  recruitRing.visible = false
  group.add(recruitRing)

  const benchRingGeo = new THREE.RingGeometry(0.36, 0.44, 28)
  benchRingGeo.rotateX(-Math.PI / 2)
  ringGeos.push(benchRingGeo)
  const benchRingMat = new THREE.MeshBasicMaterial({
    color: '#2e5e50',
    transparent: true,
    opacity: 0.4,
    depthWrite: false,
    side: THREE.DoubleSide,
  })
  ringMats.push(benchRingMat)
  const benchRing = new THREE.Mesh(benchRingGeo, benchRingMat)
  benchRing.name = 'drinks-staff-bench-ring'
  benchRing.position.set(anchors.teaMilkStation.x, 0.018, anchors.teaMilkStation.z)
  benchRing.visible = false
  group.add(benchRing)

  // 2.5) 员工通道双扇翻板门（东铰贴东墙门垛、西铰挂吧台东端；与碰撞同源 `onDuty || inBackstage` 驱动，零光源）
  const gate = anchors.staffCounterGate
  const gateAxisZ = gate.pivotZ
  const eastAxisX = gate.minX
  const westAxisX = gate.maxX - GATE_WEST_AXIS_INSET_M
  const leafLen = (westAxisX - eastAxisX - GATE_CENTER_GAP_M) / 2
  const gatePalette: GatePalette = {
    cream: DRINKS_SHOP_BRAND.colors.cream,
    red: DRINKS_SHOP_BRAND.colors.red,
    steel: '#aeb6be',
  }
  const gateLeafGeo = buildGateLeafGeometry(leafLen, gatePalette)
  const gateFrameGeo = (() => {
    const parts: THREE.BufferGeometry[] = []
    const block = (minX: number, maxX: number, minY: number, maxY: number, minZ: number, maxZ: number, hex: string) => {
      const g = new THREE.BoxGeometry(maxX - minX, maxY - minY, maxZ - minZ)
      g.translate((minX + maxX) / 2, (minY + maxY) / 2, (minZ + maxZ) / 2)
      parts.push(paintVertexColor(g, hex))
    }
    // 东门垛（贴东墙内表面）+ 东 / 西固定铰页（西侧铰页挂在吧台东端红收边上）
    const wallX = anchors.backstageBounds.minX + 0.005
    block(wallX, eastAxisX - 0.025, 0, GATE_TOP_Y + 0.02, gateAxisZ - 0.03, gateAxisZ + 0.03, gatePalette.cream)
    const counterEndX = gate.maxX + 0.03
    for (const [y0, y1] of GATE_KNUCKLES) {
      const ym = (y0 + y1) / 2
      block(eastAxisX - 0.025, eastAxisX, ym - 0.03, ym + 0.03, gateAxisZ - 0.012, gateAxisZ + 0.012, gatePalette.steel)
      block(westAxisX, counterEndX, ym - 0.03, ym + 0.03, gateAxisZ - 0.012, gateAxisZ + 0.012, gatePalette.steel)
    }
    return mergeOwned(parts)
  })()
  const gateMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.5, metalness: 0.1 })
  const gateGroup = new THREE.Group()
  gateGroup.name = 'drinks-staff-gate'
  const gateFrame = new THREE.Mesh(gateFrameGeo, gateMat)
  gateFrame.name = 'drinks-staff-gate-frame'
  const eastPivot = new THREE.Group()
  eastPivot.name = 'drinks-staff-gate-east'
  eastPivot.position.set(eastAxisX, 0, gateAxisZ)
  const westPivot = new THREE.Group()
  westPivot.name = 'drinks-staff-gate-west'
  westPivot.position.set(westAxisX, 0, gateAxisZ)
  const eastLeaf = new THREE.Mesh(gateLeafGeo, gateMat)
  eastLeaf.name = 'drinks-staff-gate-leaf-east'
  const westLeaf = new THREE.Mesh(gateLeafGeo, gateMat)
  westLeaf.name = 'drinks-staff-gate-leaf-west'
  eastPivot.add(eastLeaf)
  westPivot.add(westLeaf)
  gateGroup.add(gateFrame, eastPivot, westPivot)
  group.add(gateGroup)
  let gateOpen = false
  let gateAngle = 0
  let gateVel = 0
  const applyGateAngle = () => {
    // 东扇 +X 伸出、绕 Y 正转摆向 -Z；西扇同一几何翻转 180° 后反向转，两扇镜像对开
    eastPivot.rotation.y = gateAngle
    westPivot.rotation.y = Math.PI - gateAngle
  }
  applyGateAngle()
  /** 开门临界阻尼（干脆无回弹）；关门轻欠阻尼（越过吧台线少许后回正）。 */
  const stepGate = (dt: number) => {
    const target = gateOpen ? DRINKS_STAFF_GATE_OPEN_RAD : 0
    const omega = gateOpen ? 9 : 7
    const zeta = gateOpen ? 1 : 0.6
    let rem = dt
    while (rem > 1e-6) {
      const h = Math.min(rem, 1 / 120)
      gateVel += (omega * omega * (target - gateAngle) - 2 * zeta * omega * gateVel) * h
      gateAngle += gateVel * h
      rem -= h
    }
    if (gateAngle > DRINKS_STAFF_GATE_OPEN_RAD) {
      gateAngle = DRINKS_STAFF_GATE_OPEN_RAD
      gateVel = Math.min(0, gateVel)
    } else if (gateAngle < GATE_MIN_RAD) {
      gateAngle = GATE_MIN_RAD
      gateVel = Math.max(0, gateVel)
    }
    if (Math.abs(target - gateAngle) < 1e-4 && Math.abs(gateVel) < 1e-3) {
      gateAngle = target
      gateVel = 0
    }
    applyGateAngle()
  }

  // 2.6) 地面进工位引导：门外 → 翻板门洞 → 奶茶工位，暖色 V 形箭头自门口向工位依次呼吸（零光源）
  const guideGeo = buildChevronGeometry()
  const guideGroup = new THREE.Group()
  guideGroup.name = 'drinks-staff-guide'
  guideGroup.visible = false
  group.add(guideGroup)
  const guideMats: THREE.MeshBasicMaterial[] = []
  {
    const gateMidX = (gate.minX + gate.maxX) / 2
    const pts: Array<[number, number]> = [
      [gateMidX, gate.maxZ + 0.45],
      [gateMidX, gate.minZ - 0.25],
      [anchors.teaMilkStation.x, anchors.teaMilkStation.z],
    ]
    // 末段止于工位环外沿之外，箭头不压工位环
    const [bx, bz] = pts[1]!
    const [cx, cz] = pts[2]!
    const lastLen = Math.hypot(cx - bx, cz - bz)
    const stopLen = Math.max(0, lastLen - 0.75)
    pts[2] = [bx + ((cx - bx) * stopLen) / (lastLen || 1), bz + ((cz - bz) * stopLen) / (lastLen || 1)]
    let carry = 0
    for (let s = 0; s < pts.length - 1; s++) {
      const [ax, az] = pts[s]!
      const [ex, ez] = pts[s + 1]!
      const segLen = Math.hypot(ex - ax, ez - az)
      if (segLen < 1e-6) continue
      const yaw = Math.atan2(-(ex - ax), -(ez - az))
      let d = carry
      for (; d <= segLen + 1e-6; d += GUIDE_SPACING_M) {
        const mat = new THREE.MeshBasicMaterial({
          color: GUIDE_COLOR,
          transparent: true,
          opacity: 0,
          depthWrite: false,
          side: THREE.DoubleSide,
        })
        guideMats.push(mat)
        const chevron = new THREE.Mesh(guideGeo, mat)
        chevron.name = `drinks-staff-guide-${guideMats.length - 1}`
        chevron.position.set(ax + ((ex - ax) * d) / segLen, 0.016, az + ((ez - az) * d) / segLen)
        chevron.rotation.y = yaw
        guideGroup.add(chevron)
      }
      carry = Math.max(0, d - segLen)
    }
  }
  let guideFade = 0
  const stepGuide = (want: boolean, dt: number) => {
    const target = want ? 1 : 0
    guideFade += (target - guideFade) * Math.min(1, dt * 6)
    if (!want && guideFade < 0.01) guideFade = 0
    guideGroup.visible = guideFade > 0
    if (!guideGroup.visible) return
    const n = guideMats.length
    for (let i = 0; i < n; i++) {
      const pulse = 0.5 + 0.5 * Math.sin(animClock * 2.4 - i * 0.75)
      guideMats[i]!.opacity = GUIDE_MAX_OPACITY * guideFade * (0.3 + 0.7 * pulse)
    }
  }

  // 3) 复用 IDOK-317 精细 3D 饮品杯（tabletop 模式：杯底精准贴合 y = 0）
  const cupVisual: DrinkCupVisual = createDrinkCupModel(DEFAULT_MASTER_DRINKS_SKIN, {
    mountMode: 'tabletop',
  })
  cupVisual.group.name = 'drinks-staff-bench-cup'
  cupVisual.group.visible = false
  // 吧台制作特写轻微放大 1.28x，远景/手持仍保持真实比例
  cupVisual.group.scale.setScalar(1.28)
  group.add(cupVisual.group)

  let curCupDrinkId: DrinkId | null = null
  let cupPosX = anchors.toppingStation.cupSlot.x
  let cupPosY = anchors.toppingStation.cupSlot.y
  let cupPosZ = anchors.toppingStation.cupSlot.z
  let cupSlotInitialized = false
  let animClock = 0
  let poseDirty = false
  let disposed = false

  function applyDrinkToCup(drinkId: DrinkId): void {
    if (curCupDrinkId === drinkId) return
    const item = DRINKS_MENU_BY_ID[drinkId]
    if (!item) return
    curCupDrinkId = drinkId
    cupVisual.setDrink(item)
  }

  function resetCharacterPose(figure?: THREE.Object3D | null): void {
    if (!figure || !poseDirty) return
    poseDirty = false
    const rig = figure.userData.avatarRig as AvatarRig | undefined
    if (rig) {
      rig.joints.ArmL?.rotation.set(0, 0, 0)
      rig.joints.ArmR?.rotation.set(0, 0, 0)
      rig.joints.ForearmL?.rotation.set(0, 0, 0)
      rig.joints.ForearmR?.rotation.set(0, 0, 0)
      rig.joints.Head?.rotation.set(0, 0, 0)
      rig.syncPose()
      return
    }
    const armL = figure.getObjectByName('ArmL')
    const armR = figure.getObjectByName('ArmR')
    const head = figure.getObjectByName('Head')
    armL?.rotation.set(0, 0, 0)
    armR?.rotation.set(0, 0, 0)
    head?.rotation.set(0, 0, 0)
  }

  function syncCharacterPose(snap: DrinksStaffSnapshot, figure?: THREE.Object3D | null): void {
    if (!figure) return
    if (!snap.craftingOpen || !snap.bench) {
      resetCharacterPose(figure)
      return
    }
    const rig = figure.userData.avatarRig as AvatarRig | undefined
    const bench = snap.bench
    let armLX = -0.35
    let armRX = -0.42
    let armLZ = 0.08
    let armRZ = -0.08
    let headX = 0.14

    if (bench.stage === 'prep') {
      const pulse = Math.sin((1 - bench.bounceProgress) * Math.PI) * 0.25
      armRX = -0.56 - pulse
      armLX = -0.32
    } else if (bench.stage === 'pour') {
      armRX = bench.pourHolding ? -0.82 : -0.45
      armLX = -0.48
      headX = 0.18
    } else if (bench.stage === 'finish') {
      if (bench.recipe.finish.kind === 'shake') {
        const shake = Math.sin(animClock * 16) * 0.34
        armLX = -0.95 + shake
        armRX = -0.95 - shake
        armLZ = -0.22
        armRZ = 0.22
      } else {
        armRX = bench.finishHolding ? -0.78 : -0.46
      }
    } else if (bench.stage === 'seal') {
      armRX = bench.sealRunning ? -0.86 : -0.52
      armLX = -0.4
    } else if (bench.stage === 'serve') {
      armLX = -0.55
      armRX = -0.55
      headX = 0.04
    }

    poseDirty = true
    if (rig) {
      rig.joints.ArmL?.rotation.set(armLX, 0, armLZ)
      rig.joints.ArmR?.rotation.set(armRX, 0, armRZ)
      rig.joints.Head?.rotation.set(headX, 0, 0)
      rig.syncPose()
      return
    }
    const armL = figure.getObjectByName('ArmL')
    const armR = figure.getObjectByName('ArmR')
    const head = figure.getObjectByName('Head')
    armL?.rotation.set(armLX, 0, armLZ)
    armR?.rotation.set(armRX, 0, armRZ)
    head?.rotation.set(headX, 0, 0)
  }

  function sync(snap: DrinksStaffSnapshot, dtSec: number, figure?: THREE.Object3D | null): void {
    if (disposed) return
    const dt = Math.max(0, Math.min(0.25, Number.isFinite(dtSec) ? dtSec : 0))
    animClock += dt

    // 1) 立牌高亮 & 地面轻环
    recruitStandee.setHighlighted(snap.nearRecruit, snap.onDuty)
    recruitRing.visible = !snap.onDuty && snap.nearRecruit
    if (recruitRing.visible) {
      const s = 1 + Math.sin(animClock * 3.4) * 0.05
      recruitRing.scale.set(s, s, 1)
    }
    benchRing.visible = snap.onDuty && !snap.craftingOpen && !snap.settlingOpen
    if (benchRing.visible) {
      const s = 1 + Math.sin(animClock * 3.0) * 0.04
      benchRing.scale.set(s, s, 1)
    }
    // 翻板门与碰撞同源开合（含下班出门单向滞回）；地面引导仅在值班且尚未进入后场时显示
    gateOpen = snap.staffGateOpen
    stepGate(dt)
    stepGuide(snap.onDuty && !snap.inBackstage && !snap.craftingOpen && !snap.settlingOpen, dt)

    // 2) 桌面 3D 饮品杯状态同步（制作中 / 出杯滑向取餐台）
    if (snap.bench) {
      const bench = snap.bench
      applyDrinkToCup(bench.recipe.drinkId)
      cupVisual.setStageVisual({
        showIce: bench.cupVisual.showIce,
        showToppings: bench.cupVisual.showToppings,
        showLid: bench.cupVisual.showLid,
        showStraw: bench.cupVisual.showStraw,
        showSleeve: bench.cupVisual.showSleeve,
      })
      cupVisual.setFillRatio(bench.cupVisual.fillRatio)

      const slot = resolveTargetCupSlot(anchors, bench)
      if (!cupSlotInitialized) {
        cupPosX = slot.x
        cupPosY = slot.y
        cupPosZ = slot.z
        cupSlotInitialized = true
      } else {
        const lerpAlpha = Math.min(1, dt * 10)
        cupPosX += (slot.x - cupPosX) * lerpAlpha
        cupPosY += (slot.y - cupPosY) * lerpAlpha
        cupPosZ += (slot.z - cupPosZ) * lerpAlpha
      }

      // 加料 380ms 阻尼弹跳 + 摇杯左右轻晃 + 软冰淇淋打旋
      let bounceY = 0
      if (bench.bounceProgress < 1) {
        const p = bench.bounceProgress
        bounceY = Math.sin(p * Math.PI * 2.5) * Math.exp(-p * 3.5) * 0.028
      }
      let shakeX = 0
      let tiltZ = 0
      if (bench.stage === 'finish' && bench.recipe.finish.kind === 'shake' && bench.finishBeatsDone > 0) {
        shakeX = Math.sin(animClock * 22) * 0.018
        tiltZ = Math.sin(animClock * 22) * 0.14
      }
      cupVisual.group.visible = true
      cupVisual.group.position.set(cupPosX + shakeX, cupPosY + Math.max(0, bounceY), cupPosZ)
      cupVisual.group.rotation.set(0, bench.cupVisual.swirlSpin, tiltZ)
    } else if (snap.handoffCup?.active) {
      applyDrinkToCup(snap.handoffCup.drinkId)
      cupVisual.setStageVisual()
      cupVisual.setFillRatio(1)
      const t = Math.max(0, Math.min(1, snap.handoffCup.progress))
      const ease = 1 - Math.pow(1 - t, 3)
      const from = anchors.sealStation.cupSlot
      const to = anchors.pickupCupSlot
      cupPosX = from.x + (to.x - from.x) * ease
      cupPosY = from.y + (to.y - from.y) * ease + Math.sin(t * Math.PI) * 0.055
      cupPosZ = from.z + (to.z - from.z) * ease
      cupSlotInitialized = true
      cupVisual.group.visible = true
      cupVisual.group.position.set(cupPosX, cupPosY, cupPosZ)
      cupVisual.group.rotation.set(0, 0, 0)
    } else {
      cupVisual.group.visible = false
      cupSlotInitialized = false
    }

    syncCharacterPose(snap, figure)
  }

  function countLights(): number {
    let n = 0
    group.traverse(obj => {
      if ((obj as THREE.Light).isLight) n++
    })
    return n
  }

  return {
    group,
    recruitStandee,
    sync,
    resetCharacterPose,
    getMetrics: () => ({
      lightsCount: countLights(),
      recruitStandeeMounted: recruitStandee.group.parent === group,
      cupVisible: cupVisual.group.visible,
      activeCupDrinkId: curCupDrinkId,
      activeSlotY: Math.round(cupPosY * 1000) / 1000,
      staffGateOpen: gateOpen,
      staffGateAngleRad: gateAngle,
      staffGuideVisible: guideGroup.visible,
    }),
    dispose() {
      if (disposed) return
      disposed = true
      recruitStandee.dispose()
      cupVisual.dispose()
      for (const g of ringGeos) g.dispose()
      for (const m of ringMats) m.dispose()
      gateLeafGeo.dispose()
      gateFrameGeo.dispose()
      gateMat.dispose()
      guideGeo.dispose()
      for (const m of guideMats) m.dispose()
      group.removeFromParent()
    },
  }
}
