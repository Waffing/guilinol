import * as THREE from 'three'
import type { AvatarRig } from '../../walk/avatar-rig.ts'
import { createDrinkCupModel, type DrinkCupVisual } from '../hold/cup-model.ts'
import { DRINKS_MENU_BY_ID } from '../menu/menu.ts'
import { DEFAULT_MASTER_DRINKS_SKIN } from '../menu/skin.ts'
import type { DrinkId } from '../props/catalog.ts'
import { buildRecruitStandee, type RecruitStandeeController } from '../props/recruit-sign.ts'
import type { DrinksCupSlot } from '../shop/anchors.ts'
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
    }),
    dispose() {
      if (disposed) return
      disposed = true
      recruitStandee.dispose()
      cupVisual.dispose()
      for (const g of ringGeos) g.dispose()
      for (const m of ringMats) m.dispose()
      group.removeFromParent()
    },
  }
}
