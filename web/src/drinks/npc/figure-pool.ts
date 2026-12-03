import * as THREE from 'three'
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js'
import { clone as cloneSkinned } from 'three/addons/utils/SkeletonUtils.js'
import type { Avatar } from '../../../../lib/avatar'
import { backgroundSlot } from '../../after-entry.ts'
import { avatar as figureSpec } from '../../look/avatar.ts'
import { blendPasserbyWeights, syncPasserbyActions } from '../../traffic/crowd-anim.ts'
import type { Age } from '../../traffic/crowd.ts'
import type { AvatarRig } from '../../walk/avatar-rig.ts'
import { cameraHoldLayer } from '../../walk/camera-hold.ts'
import {
  bakeDrinkHandFingerPose,
  computeDrinkCupGripOffset,
  type DrinkCupGripDimensions,
} from '../hold/hold-controller.ts'
import type { CustomerRoleKind } from '../sim/types.ts'
import type { DrinksNpcSkinConfig } from './types.ts'

export type NpcFigureKind = 'clerk' | CustomerRoleKind

export const NPC_FIGURE_KINDS: readonly NpcFigureKind[] = ['clerk', 'student', 'office', 'tourist', 'local', 'rider']

/** walk 片段的设计步速（与 traffic/crowd.ts 一致） */
export const NPC_WALK_STRIDE_MPS = 1.65
/** 坐姿骨盆离地高度（店内餐椅 0.44 m） */
export const NPC_SEATED_PELVIS_Y = 0.5

/** 与 `hold/cup-model.ts` 默认杯型一致的握杯尺寸：挂点偏移复用 `computeDrinkCupGripOffset` */
export const NPC_CUP_DIMENSIONS: DrinkCupGripDimensions = {
  heightM: 0.152,
  topRadiusM: 0.042,
  bottomRadiusM: 0.03,
  sleeveCenterY: 0.152 * 0.36,
  sleeveHeightM: 0.152 * 0.29,
  gripYOffsetM: -0.005,
}

type PasserbyLook = Avatar & { age: Age; height: number; girth: number; hairTint?: string }

/** 只在浏览器里动态加载的主线角色基座（Node 无头测试永不触发） */
export interface DrinksFigureModules {
  previewCharacter(look: Avatar): Promise<{ scene: THREE.Group; animations: THREE.AnimationClip[] }>
  ensureAvatarRig(root: THREE.Group): AvatarRig
  randomPasserby(random: () => number, age?: Age): PasserbyLook
}

export type DrinksFigureModulesLoader = () => Promise<DrinksFigureModules>

const defaultModulesLoader: DrinksFigureModulesLoader = async () => {
  const [character, rig, crowd] = await Promise.all([
    import('../../walk/character.ts'),
    import('../../walk/avatar-rig.ts'),
    import('../../traffic/crowd.ts'),
  ])
  return {
    previewCharacter: look => character.previewCharacter(look),
    ensureAvatarRig: root => rig.ensureAvatarRig(root),
    randomPasserby: (random, age) => crowd.randomPasserby(random, age),
  }
}

/** 有真实浏览器（location + document + fetch）时才去拉 GLB；Node 与假 DOM 一律走占位容器。 */
export function canLoadFigureModels(): boolean {
  try {
    return (
      typeof window !== 'undefined' &&
      typeof document !== 'undefined' &&
      typeof document.createElement === 'function' &&
      typeof fetch === 'function' &&
      typeof location !== 'undefined' &&
      typeof location.href === 'string' &&
      /^(https?|file):/.test(location.href)
    )
  } catch {
    return false
  }
}

interface TemplatePlan {
  age: Age
  looks?: readonly Avatar['look'][]
  bodies: readonly Avatar['body'][]
}

/** 五类顾客映射主线 randomPasserby 年龄穿搭；店员是青年便装（外挂帽 + 围裙）。 */
const TEMPLATE_PLAN: Readonly<Record<NpcFigureKind, TemplatePlan>> = {
  clerk: { age: 'young', looks: ['basic'], bodies: ['m', 'f'] },
  student: { age: 'student', bodies: ['m', 'f'] },
  office: { age: 'middle', looks: ['office'], bodies: ['m', 'f'] },
  tourist: { age: 'young', looks: ['outdoor', 'sport'], bodies: ['f', 'm'] },
  local: { age: 'elder', bodies: ['m', 'f'] },
  rider: { age: 'young', looks: ['shell', 'track'], bodies: ['m', 'f'] },
}

export interface FigureTemplate {
  readonly id: string
  readonly kind: NpcFigureKind
  readonly scene: THREE.Group
  readonly clips: THREE.AnimationClip[]
  readonly height: number
  readonly girth: number
}

/** 统计一个节点下可见网格的 draw call 数（多材质按组计） */
export function countDrawCalls(root: THREE.Object3D): number {
  let n = 0
  root.traverseVisible(node => {
    const mesh = node as THREE.Mesh
    if (!(mesh.isMesh || (node as THREE.Sprite).isSprite)) return
    if ((mesh as unknown as THREE.InstancedMesh).isInstancedMesh && (mesh as unknown as THREE.InstancedMesh).count === 0) return
    const mats = Array.isArray(mesh.material) ? mesh.material.length : 1
    n += Math.max(1, mats)
  })
  return n
}

function makeRandom(seed: number): () => number {
  let state = seed >>> 0 || 0x9e3779b9
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return state / 2 ** 32
  }
}

// ---------------------------------------------------------------------------
// 共享轻量配件：值班帽 / 红标围裙 / 头盔 / 相机 / 料箱 / 手持杯（按 cupColor 缓存）/ 桌面脏杯 / 占位人形
// ---------------------------------------------------------------------------

interface ColoredPart {
  geom: THREE.BufferGeometry
  hex: string
}

function mergeColored(parts: readonly ColoredPart[]): THREE.BufferGeometry {
  const prepared = parts.map(({ geom, hex }) => {
    const g = geom.index ? geom.toNonIndexed() : geom
    if (g !== geom) geom.dispose()
    for (const name of Object.keys(g.attributes)) {
      if (name !== 'position' && name !== 'normal') g.deleteAttribute(name)
    }
    const c = new THREE.Color(hex)
    const count = g.getAttribute('position').count
    const colors = new Float32Array(count * 3)
    for (let i = 0; i < count; i++) {
      colors[i * 3] = c.r
      colors[i * 3 + 1] = c.g
      colors[i * 3 + 2] = c.b
    }
    g.setAttribute('color', new THREE.BufferAttribute(colors, 3))
    return g
  })
  const merged = mergeGeometries(prepared, false) ?? prepared[0]!.clone()
  for (const g of prepared) g.dispose()
  merged.computeBoundingSphere()
  return merged
}

function lighten(hex: string, t: number): string {
  return '#' + new THREE.Color(hex).lerp(new THREE.Color('#ffffff'), t).getHexString()
}

/** 头骨局部坐标（−Z 朝前，发顶约 +0.2065）：红顶黑檐值班帽 */
function buildCapGeometry(skin: DrinksNpcSkinConfig): THREE.BufferGeometry {
  const crown = new THREE.SphereGeometry(1, 14, 8, 0, Math.PI * 2, 0, Math.PI * 0.54)
  crown.scale(0.12, 0.108, 0.139)
  crown.translate(0, 0.112, 0.014)
  const band = new THREE.CylinderGeometry(0.121, 0.122, 0.026, 14, 1, true)
  band.scale(1, 1, 1.15)
  band.translate(0, 0.11, 0.014)
  const brim = new THREE.BoxGeometry(0.158, 0.011, 0.095)
  brim.rotateX(-0.08)
  brim.translate(0, 0.104, -0.145)
  return mergeColored([
    { geom: crown, hex: skin.clerkCapColor },
    { geom: band, hex: '#1c2023' },
    { geom: brim, hex: '#1c2023' },
  ])
}

/** spine_02 局部坐标（−Z 朝前）：墨色围裙 + 胸前红标 */
function buildApronGeometry(skin: DrinksNpcSkinConfig): THREE.BufferGeometry {
  // 开口圆柱 θ=π 为正前（−Z），左右各包 62°；前沿约 z=−0.15 / −0.16，罩在胸腹之外
  const body = new THREE.CylinderGeometry(0.178, 0.188, 0.56, 12, 1, true, Math.PI - 1.08, 2.16)
  body.scale(1, 1, 0.92)
  body.translate(0, -0.08, 0.015)
  const label = new THREE.BoxGeometry(0.11, 0.05, 0.006)
  label.translate(0, 0.04, -0.16)
  const tie = new THREE.BoxGeometry(0.3, 0.022, 0.006)
  tie.translate(0, -0.2, -0.168)
  return mergeColored([
    { geom: body, hex: '#22282b' },
    { geom: label, hex: skin.clerkApronColor },
    { geom: tie, hex: '#2e3538' },
  ])
}

/** 头骨局部坐标：骑手轻量头盔 */
function buildHelmetGeometry(): THREE.BufferGeometry {
  const shell = new THREE.SphereGeometry(1, 14, 9, 0, Math.PI * 2, 0, Math.PI * 0.58)
  shell.scale(0.126, 0.118, 0.144)
  shell.translate(0, 0.11, 0.012)
  const visor = new THREE.CylinderGeometry(0.131, 0.131, 0.04, 14, 1, true, Math.PI * 0.68, Math.PI * 0.64)
  visor.scale(1, 1, 1.12)
  visor.translate(0, 0.085, 0.012)
  return mergeColored([
    { geom: shell, hex: '#e8b62c' },
    { geom: visor, hex: '#1c2023' },
  ])
}

/** attach_hand_r 局部坐标（−Z 镜头朝前、+Y 朝上）：游客轻量相机 */
function buildCameraGeometry(): THREE.BufferGeometry {
  const body = new THREE.BoxGeometry(0.11, 0.068, 0.045)
  body.translate(-0.04, 0.012, 0)
  const lens = new THREE.CylinderGeometry(0.022, 0.024, 0.04, 12)
  lens.rotateX(Math.PI / 2)
  lens.translate(-0.04, 0.012, -0.042)
  return mergeColored([
    { geom: body, hex: '#25292c' },
    { geom: lens, hex: '#3b4246' },
  ])
}

/** spine_02 局部坐标：胸前补料箱 */
function buildCrateGeometry(): THREE.BufferGeometry {
  const box = new THREE.BoxGeometry(0.34, 0.16, 0.24)
  box.translate(0, -0.2, -0.3)
  return mergeColored([{ geom: box, hex: '#c9b48a' }])
}

/** 杯底 y=0：杯身（按 cupColor）/ 腰封 / 杯盖 / 吸管 */
function buildCupGeometry(cupColor: string, bandColor: string): THREE.BufferGeometry {
  const d = NPC_CUP_DIMENSIONS
  const body = new THREE.CylinderGeometry(d.topRadiusM, d.bottomRadiusM, d.heightM, 12, 1, false)
  body.translate(0, d.heightM * 0.5, 0)
  const sleeveR0 = THREE.MathUtils.lerp(d.bottomRadiusM, d.topRadiusM, (d.sleeveCenterY - d.sleeveHeightM * 0.5) / d.heightM)
  const sleeveR1 = THREE.MathUtils.lerp(d.bottomRadiusM, d.topRadiusM, (d.sleeveCenterY + d.sleeveHeightM * 0.5) / d.heightM)
  const sleeve = new THREE.CylinderGeometry(sleeveR1 * 1.02, sleeveR0 * 1.02, d.sleeveHeightM, 12, 1, true)
  sleeve.translate(0, d.sleeveCenterY, 0)
  const lid = new THREE.CylinderGeometry(d.topRadiusM * 0.9, d.topRadiusM * 1.04, 0.012, 12)
  lid.translate(0, d.heightM + 0.006, 0)
  const straw = new THREE.CylinderGeometry(0.0045, 0.0045, 0.07, 6)
  straw.translate(0.01, d.heightM + 0.04, 0)
  return mergeColored([
    { geom: body, hex: lighten(cupColor, 0.12) },
    { geom: sleeve, hex: bandColor },
    { geom: lid, hex: '#f3f1ea' },
    { geom: straw, hex: '#2a302c' },
  ])
}

function buildTableCupBodyGeometry(): THREE.BufferGeometry {
  const d = NPC_CUP_DIMENSIONS
  const body = new THREE.CylinderGeometry(d.topRadiusM, d.bottomRadiusM, d.heightM, 10, 1, false)
  body.translate(0, d.heightM * 0.5, 0)
  return mergeColored([{ geom: body, hex: '#ffffff' }])
}

function buildTableCupTrimGeometry(): THREE.BufferGeometry {
  const d = NPC_CUP_DIMENSIONS
  const lid = new THREE.CylinderGeometry(d.topRadiusM * 0.9, d.topRadiusM * 1.04, 0.012, 10)
  lid.translate(0, d.heightM + 0.006, 0)
  const straw = new THREE.CylinderGeometry(0.0045, 0.0045, 0.07, 5)
  straw.rotateZ(0.32)
  straw.translate(0.016, d.heightM + 0.036, 0)
  return mergeColored([
    { geom: lid, hex: '#efece4' },
    { geom: straw, hex: '#2a302c' },
  ])
}

/** 角色空间（−Z 朝前、+X 为右）极轻占位人形：一个合并网格 = 1 draw call */
function buildPlaceholderGeometry(): THREE.BufferGeometry {
  const body = new THREE.CapsuleGeometry(0.17, 0.78, 3, 8)
  body.translate(0, 0.86, 0)
  const head = new THREE.SphereGeometry(0.115, 10, 8)
  head.translate(0, 1.58, 0)
  return mergeColored([
    { geom: body, hex: '#3d4b46' },
    { geom: head, hex: '#d7bfa2' },
  ])
}

export class DrinksNpcAccessories {
  readonly material = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.88, metalness: 0 })
  readonly cupMaterial = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.5, metalness: 0 })
  readonly placeholderMaterial = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.92, metalness: 0 })
  readonly tableCupMaterial = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.55, metalness: 0 })
  readonly placeholder = buildPlaceholderGeometry()
  readonly helmet = buildHelmetGeometry()
  readonly camera = buildCameraGeometry()
  readonly crate = buildCrateGeometry()
  readonly tableCupBody = buildTableCupBodyGeometry()
  readonly tableCupTrim = buildTableCupTrimGeometry()
  cap: THREE.BufferGeometry
  apron: THREE.BufferGeometry
  private readonly cups = new Map<string, THREE.BufferGeometry>()
  private bandColor: string
  private readonly capMeshes = new Set<THREE.Mesh>()
  private readonly apronMeshes = new Set<THREE.Mesh>()
  private readonly cupMeshes = new Set<THREE.Mesh>()

  constructor(skin: DrinksNpcSkinConfig) {
    this.cap = buildCapGeometry(skin)
    this.apron = buildApronGeometry(skin)
    this.bandColor = skin.cupBrandBandColor
  }

  makeMesh(geom: THREE.BufferGeometry, name: string, material: THREE.Material = this.material): THREE.Mesh {
    const mesh = new THREE.Mesh(geom, material)
    mesh.name = name
    mesh.castShadow = false
    mesh.receiveShadow = false
    mesh.matrixAutoUpdate = true
    if (geom === this.cap) this.capMeshes.add(mesh)
    if (geom === this.apron) this.apronMeshes.add(mesh)
    return mesh
  }

  makeCupMesh(cupColor: string): THREE.Mesh {
    const mesh = new THREE.Mesh(this.cupGeometry(cupColor), this.cupMaterial)
    mesh.name = 'drinks-npc-cup'
    mesh.castShadow = false
    mesh.receiveShadow = false
    mesh.userData.cupColor = cupColor
    const off = computeDrinkCupGripOffset(NPC_CUP_DIMENSIONS)
    mesh.position.set(off.x, off.y, off.z)
    this.cupMeshes.add(mesh)
    return mesh
  }

  setCupColor(mesh: THREE.Mesh, cupColor: string): void {
    if (mesh.userData.cupColor === cupColor) return
    mesh.geometry = this.cupGeometry(cupColor)
    mesh.userData.cupColor = cupColor
  }

  forget(mesh: THREE.Mesh): void {
    this.capMeshes.delete(mesh)
    this.apronMeshes.delete(mesh)
    this.cupMeshes.delete(mesh)
  }

  get cupGeometryCount(): number {
    return this.cups.size
  }

  private cupGeometry(cupColor: string): THREE.BufferGeometry {
    const key = cupColor.toLowerCase()
    let g = this.cups.get(key)
    if (!g) {
      if (this.cups.size >= 32) {
        // 色板外的杯色过多时回收最早的一条（仍在使用的杯子在下一次 setCupColor 时换成新色几何）
        const [oldKey, oldGeom] = this.cups.entries().next().value as [string, THREE.BufferGeometry]
        this.cups.delete(oldKey)
        for (const mesh of this.cupMeshes) {
          if (mesh.geometry === oldGeom) mesh.userData.cupColor = null
        }
        oldGeom.dispose()
      }
      g = buildCupGeometry(cupColor, this.bandColor)
      this.cups.set(key, g)
    }
    return g
  }

  /** 换肤：重建帽 / 围裙 / 杯几何并替换到已挂网格上 */
  setSkin(skin: DrinksNpcSkinConfig): void {
    const cap = buildCapGeometry(skin)
    const apron = buildApronGeometry(skin)
    for (const m of this.capMeshes) m.geometry = cap
    for (const m of this.apronMeshes) m.geometry = apron
    this.cap.dispose()
    this.apron.dispose()
    this.cap = cap
    this.apron = apron
    if (skin.cupBrandBandColor !== this.bandColor) {
      this.bandColor = skin.cupBrandBandColor
      const old = [...this.cups.values()]
      this.cups.clear()
      for (const mesh of this.cupMeshes) {
        const color = mesh.userData.cupColor as string | null
        mesh.userData.cupColor = null
        if (color) this.setCupColor(mesh, color)
      }
      for (const g of old) g.dispose()
    }
  }

  dispose(): void {
    for (const g of [this.placeholder, this.helmet, this.camera, this.crate, this.tableCupBody, this.tableCupTrim, this.cap, this.apron]) {
      g.dispose()
    }
    for (const g of this.cups.values()) g.dispose()
    this.cups.clear()
    this.material.dispose()
    this.cupMaterial.dispose()
    this.placeholderMaterial.dispose()
    this.tableCupMaterial.dispose()
    this.capMeshes.clear()
    this.apronMeshes.clear()
    this.cupMeshes.clear()
  }
}

// ---------------------------------------------------------------------------
// 单个人物：三层骨骼驱动
// ---------------------------------------------------------------------------

export interface ArmAim {
  forward: number
  up: number
  side: number
}

export interface NpcDriveState {
  speed: number
  seated: boolean
  /** 右臂覆写目标；null 表示交回 walk/idle 片段 */
  aim: ArmAim | null
  /** 是否握杯（叠加 15 根指骨握杯姿态） */
  gripCup: boolean
}

interface BakedFinger {
  bone: THREE.Object3D
  target: THREE.Quaternion
}

const ARM_BLEND_SEC = 0.22
const AIM_FOLLOW_RATE = 12

export class NpcFigure {
  /** 外层容器：转 180° 并承载身高/胖瘦缩放，使角色面朝实体本地 +Z（= sim 的 sin/cos(yaw)） */
  readonly holder = new THREE.Group()
  readonly isFigure: boolean
  readonly kind: NpcFigureKind
  readonly templateId: string | null
  readonly body: THREE.Object3D
  readonly handAnchor: THREE.Object3D
  readonly headAnchor: THREE.Object3D
  readonly torsoAnchor: THREE.Object3D
  readonly shoulderL: THREE.Object3D
  readonly shoulderR: THREE.Object3D
  readonly heightScale: number
  readonly pelvisY: number
  readonly outlines: THREE.Object3D[] = []
  /** 不含动态道具（杯/相机/料箱）的静态 draw call */
  baseDrawCalls = 0
  readonly rig: AvatarRig | null
  readonly mixer: THREE.AnimationMixer | null
  private readonly walk?: THREE.AnimationAction
  private readonly idle?: THREE.AnimationAction
  private readonly hold: ReturnType<typeof cameraHoldLayer> | null
  private readonly fingers: BakedFinger[]
  private walkWeight = 0
  private poseMode: 'clip' | 'seated' = 'clip'
  private armBlend = 0
  private readonly aimCur: ArmAim = { forward: 0.25, up: 0.02, side: 0.13 }
  private disposed = false

  constructor(init: {
    kind: NpcFigureKind
    templateId: string | null
    body: THREE.Object3D
    handAnchor: THREE.Object3D
    headAnchor: THREE.Object3D
    torsoAnchor: THREE.Object3D
    shoulderL: THREE.Object3D
    shoulderR: THREE.Object3D
    height: number
    girth: number
    rig?: AvatarRig
    clips?: THREE.AnimationClip[]
  }) {
    this.kind = init.kind
    this.templateId = init.templateId
    this.body = init.body
    this.handAnchor = init.handAnchor
    this.headAnchor = init.headAnchor
    this.torsoAnchor = init.torsoAnchor
    this.shoulderL = init.shoulderL
    this.shoulderR = init.shoulderR
    this.heightScale = init.height
    this.isFigure = Boolean(init.rig)
    this.rig = init.rig ?? null
    this.holder.name = this.isFigure ? 'drinks-npc-figure' : 'drinks-npc-placeholder'
    this.holder.rotation.y = Math.PI
    this.holder.scale.set(init.girth * init.height, init.height, init.girth * init.height)
    this.holder.add(init.body)

    if (this.rig && init.clips) {
      const root = init.body
      // Layer 2 覆写层须在绑定姿态下创建（rest = 绑定四元数），再求首帧
      this.hold = cameraHoldLayer(root)
      this.fingers = bakeDrinkHandFingerPose(root, NPC_CUP_DIMENSIONS).entries.map(e => ({ bone: e.bone, target: e.target }))
      const mixer = new THREE.AnimationMixer(root)
      const clip = (name: string) => init.clips!.find(c => c.name === name)
      const walkClip = clip(figureSpec.clips.walk)
      const idleClip = clip(figureSpec.clips.idle)
      this.walk = walkClip ? mixer.clipAction(walkClip).setLoop(THREE.LoopRepeat, Infinity) : undefined
      this.idle = idleClip ? mixer.clipAction(idleClip).setLoop(THREE.LoopRepeat, Infinity) : undefined
      if (this.walk) this.walk.time = Math.random() * this.walk.getClip().duration
      if (this.idle) this.idle.time = Math.random() * this.idle.getClip().duration
      syncPasserbyActions(this.walk, this.idle, 0)
      this.mixer = mixer
      this.holder.updateMatrixWorld(true)
      const pelvis = root.getObjectByName('pelvis')
      this.pelvisY = pelvis ? pelvis.getWorldPosition(new THREE.Vector3()).y : 0.95 * init.height
      // 首帧立即求值，杜绝绑定 T-Pose
      mixer.update(0)
      root.traverse(node => {
        if (node.name === 'creator-body-outline' || node.name === 'creator-outline') this.outlines.push(node)
      })
    } else {
      this.hold = null
      this.fingers = []
      this.mixer = null
      this.pelvisY = 0.95 * init.height
    }
    this.holder.traverse(node => {
      const mesh = node as THREE.Mesh
      if (mesh.isMesh) {
        mesh.castShadow = false
        mesh.receiveShadow = false
      }
    })
  }

  /** 统计静态 draw call（挂完帽/围裙/头盔后调用一次） */
  measureDrawCalls(): number {
    this.baseDrawCalls = countDrawCalls(this.holder)
    return this.baseDrawCalls
  }

  get visibleOutlineCount(): number {
    let n = 0
    for (const o of this.outlines) if (o.visible) n++
    return n
  }

  setOutlinesVisible(visible: boolean): void {
    for (const o of this.outlines) o.visible = visible
  }

  /**
   * 每帧三层骨骼驱动：
   * 1. 走/站：`mixer.update(dt)` 驱动 walk/idle（步速对齐 1.65 m/s）；坐：`rig.joints` + `rig.batch` 成批摆骨盆/腿/上肢
   * 2. 动作：`mixer.update` 之后用 `cameraHoldLayer` 直接覆写右臂骨骼（走路态绝不碰 `rig.joints`）
   * 3. 握杯：拷贝 `bakeDrinkHandFingerPose` 烘焙好的 15 根指骨四元数
   */
  drive(state: NpcDriveState, dtSec: number): void {
    if (this.disposed) return
    const dt = Math.max(0, Math.min(0.1, Number.isFinite(dtSec) ? dtSec : 0))
    const targetBlend = state.aim ? 1 : 0
    const step = dt > 0 ? dt / ARM_BLEND_SEC : 1
    this.armBlend = targetBlend > this.armBlend ? Math.min(1, this.armBlend + step) : Math.max(0, this.armBlend - step)
    if (state.aim) {
      const k = dt > 0 ? 1 - Math.exp(-AIM_FOLLOW_RATE * dt) : 1
      this.aimCur.forward += (state.aim.forward - this.aimCur.forward) * k
      this.aimCur.up += (state.aim.up - this.aimCur.up) * k
      this.aimCur.side += (state.aim.side - this.aimCur.side) * k
    }

    if (!this.rig || !this.mixer) {
      this.holder.position.y = state.seated ? -0.36 * this.heightScale : 0
      return
    }

    // 覆写层先按 LIFO 复位，再让片段/坐姿写骨骼
    this.hold?.reset()

    if (state.seated) {
      if (this.poseMode !== 'seated') {
        this.poseMode = 'seated'
        const j = this.rig.joints
        this.rig.batch?.(true)
        j.Hips?.rotation.set(0, 0, 0)
        j.Torso?.rotation.set(-0.05, 0, 0)
        j.Head?.rotation.set(0.04, 0, 0)
        j.ThighL?.rotation.set(Math.PI * 0.47, 0, 0.03)
        j.ThighR?.rotation.set(Math.PI * 0.47, 0, -0.03)
        j.ShinL?.rotation.set(-Math.PI * 0.47, 0, 0)
        j.ShinR?.rotation.set(-Math.PI * 0.47, 0, 0)
        j.ArmL?.rotation.set(0.42, 0, 0.04)
        j.ArmR?.rotation.set(0.42, 0, -0.04)
        j.ForearmL?.rotation.set(0.78, 0, 0)
        j.ForearmR?.rotation.set(0.78, 0, 0)
        this.rig.batch?.(false)
        this.holder.position.y = NPC_SEATED_PELVIS_Y - this.pelvisY
      }
    } else {
      if (this.poseMode === 'seated') {
        this.rig.clearPose()
        this.poseMode = 'clip'
        this.holder.position.y = 0
      }
      const speed = Math.max(0, state.speed)
      this.walkWeight = blendPasserbyWeights(this.walkWeight, speed > 0.15, dt)
      this.walk?.setEffectiveTimeScale(THREE.MathUtils.clamp(speed / NPC_WALK_STRIDE_MPS, 0.45, 1.25))
      syncPasserbyActions(this.walk, this.idle, this.walkWeight)
      this.mixer.update(dt)
    }

    if (this.hold && this.armBlend > 1e-3) {
      this.hold.apply(this.armBlend, this.aimCur)
      if (state.gripCup) {
        for (const f of this.fingers) f.bone.quaternion.slerp(f.target, this.armBlend)
      }
    }
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.hold?.reset()
    if (this.mixer) {
      this.mixer.stopAllAction()
      this.mixer.uncacheRoot(this.body)
    }
    this.body.traverse(node => {
      const skinned = node as THREE.SkinnedMesh
      if (skinned.isSkinnedMesh && skinned.skeleton) skinned.skeleton.dispose()
    })
    this.holder.removeFromParent()
  }
}

function createPlaceholderFigure(kind: NpcFigureKind, acc: DrinksNpcAccessories): NpcFigure {
  const body = new THREE.Group()
  body.name = 'drinks-npc-placeholder-body'
  body.add(acc.makeMesh(acc.placeholder, 'drinks-npc-placeholder-mesh', acc.placeholderMaterial))
  const probe = (name: string, x: number, y: number, z: number) => {
    const o = new THREE.Object3D()
    o.name = name
    o.position.set(x, y, z)
    body.add(o)
    return o
  }
  // 与真实骨骼同名的肩探针：角色空间面朝 −Z、右肩在 +X，可用两肩连线叉乘推导正前向
  const shoulderL = probe('upperarm_l', -0.19, 1.38, 0)
  const shoulderR = probe('upperarm_r', 0.19, 1.38, 0)
  const hand = probe('attach_hand_r', 0.22, 1.0, -0.2)
  const head = probe('attach_head', 0, 1.55, 0)
  const torso = probe('attach_torso', 0, 1.12, 0)
  const height = kind === 'student' ? 0.92 : kind === 'local' ? 0.95 : 1
  const fig = new NpcFigure({
    kind,
    templateId: null,
    body,
    handAnchor: hand,
    headAnchor: head,
    torsoAnchor: torso,
    shoulderL,
    shoulderR,
    height,
    girth: 1,
  })
  fig.measureDrawCalls()
  return fig
}

// ---------------------------------------------------------------------------
// 模板池
// ---------------------------------------------------------------------------

export type DrinksFigurePoolStatus = 'disabled' | 'idle' | 'loading' | 'ready' | 'failed'

export interface DrinksFigurePoolOptions {
  skin: DrinksNpcSkinConfig
  /** 'auto'（默认）= 仅真实浏览器加载 figure_m/figure_f GLB */
  figures?: boolean | 'auto'
  seed?: number
  loader?: DrinksFigureModulesLoader
}

const MAX_PARKED = 4

/**
 * 可释放的 NPC 角色池：
 * - 模板来自主线 `previewCharacter`（figure_m / figure_f + 脸/发型/穿搭），实例用 SkeletonUtils.clone + `ensureAvatarRig`
 * - `dispose()` 释放模板几何、骨骼与克隆的身体/头发材质，绝不释放任何共享 Texture
 */
export class DrinksFigurePool {
  readonly accessories: DrinksNpcAccessories
  private readonly templates = new Map<NpcFigureKind, FigureTemplate[]>()
  private readonly parked: NpcFigure[] = []
  private readonly enabled: boolean
  private readonly loader: DrinksFigureModulesLoader
  private readonly seed: number
  private modules: DrinksFigureModules | null = null
  private loadPromise: Promise<boolean> | null = null
  private disposed = false
  status: DrinksFigurePoolStatus
  templateDisposeCount = 0

  constructor(opts: DrinksFigurePoolOptions) {
    this.accessories = new DrinksNpcAccessories(opts.skin)
    const mode = opts.figures ?? 'auto'
    this.enabled = mode === 'auto' ? canLoadFigureModels() : Boolean(mode)
    this.loader = opts.loader ?? defaultModulesLoader
    this.seed = opts.seed ?? 0x315
    this.status = this.enabled ? 'idle' : 'disabled'
  }

  get templateCount(): number {
    let n = 0
    for (const list of this.templates.values()) n += list.length
    return n
  }

  get parkedCount(): number {
    return this.parked.length
  }

  /** 异步加载全部模板；返回是否至少有一个模板可用（Node / 禁用时立即 false） */
  load(): Promise<boolean> {
    if (!this.enabled || this.disposed) return Promise.resolve(false)
    if (this.loadPromise) return this.loadPromise
    this.status = 'loading'
    this.loadPromise = (async () => {
      try {
        this.modules = await this.loader()
      } catch (error) {
        console.warn('[drinks/npc] figure modules unavailable', error)
        this.status = 'failed'
        return false
      }
      const random = makeRandom(this.seed)
      const jobs: Promise<void>[] = []
      for (const kind of NPC_FIGURE_KINDS) {
        const plan = TEMPLATE_PLAN[kind]
        plan.bodies.forEach((body, i) => {
          const look = this.pickLook(plan, body, i, random)
          jobs.push(
            this.buildTemplate(kind, `${kind}_${i}`, look)
              .then(t => {
                if (!t) return
                if (this.disposed) {
                  this.disposeTemplate(t)
                  return
                }
                const list = this.templates.get(kind) ?? []
                list.push(t)
                this.templates.set(kind, list)
              })
              .catch(error => console.warn('[drinks/npc] figure template failed', kind, error)),
          )
        })
      }
      await Promise.all(jobs)
      if (this.disposed) return false
      this.status = this.templateCount > 0 ? 'ready' : 'failed'
      return this.templateCount > 0
    })()
    return this.loadPromise
  }

  private pickLook(plan: TemplatePlan, body: Avatar['body'], index: number, random: () => number): PasserbyLook {
    const mods = this.modules!
    let look = mods.randomPasserby(random, plan.age)
    for (let tries = 0; tries < 12 && look.body !== body; tries++) look = mods.randomPasserby(random, plan.age)
    if (plan.looks && plan.looks.length > 0) look = { ...look, look: plan.looks[index % plan.looks.length]! }
    return look
  }

  private async buildTemplate(kind: NpcFigureKind, id: string, look: PasserbyLook): Promise<FigureTemplate | null> {
    const mods = this.modules
    if (!mods) return null
    await backgroundSlot()
    if (this.disposed) return null
    const model = await mods.previewCharacter(look)
    const scene = model.scene
    if (look.hairTint) {
      scene.getObjectByName('creator-hair')?.traverse(node => {
        const mesh = node as THREE.Mesh
        if (mesh.isMesh) {
          const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material]
          for (const m of mats) (m as THREE.MeshStandardMaterial).color?.set(look.hairTint!)
        }
      })
    }
    // previewCharacter 在 userData 里放了 rig / 骨骼引用：克隆前清空，避免 JSON 拷贝循环引用
    scene.userData = {}
    scene.traverse(node => {
      const mesh = node as THREE.Mesh
      if (mesh.isMesh) {
        mesh.castShadow = false
        mesh.receiveShadow = false
      }
    })
    return { id, kind, scene, clips: model.animations, height: look.height, girth: look.girth }
  }

  private pickTemplate(kind: NpcFigureKind, variant: number): FigureTemplate | null {
    const own = this.templates.get(kind)
    const list =
      own && own.length > 0 ? own : NPC_FIGURE_KINDS.map(k => this.templates.get(k)).find(l => l && l.length > 0)
    if (!list || list.length === 0) return null
    return list[Math.abs(Math.trunc(variant)) % list.length] ?? list[0]!
  }

  hasTemplates(): boolean {
    return this.templateCount > 0
  }

  /** 有模板则给真实角色（可复用停车位里的同类实例），否则给极轻占位容器 */
  acquire(kind: NpcFigureKind, variant: number): NpcFigure {
    const template = this.modules ? this.pickTemplate(kind, variant) : null
    if (!template || !this.modules) return createPlaceholderFigure(kind, this.accessories)
    const parkedIdx = this.parked.findIndex(f => f.kind === kind && f.templateId === template.id)
    if (parkedIdx >= 0) return this.parked.splice(parkedIdx, 1)[0]!
    return this.instantiate(kind, template)
  }

  private instantiate(kind: NpcFigureKind, template: FigureTemplate): NpcFigure {
    const mods = this.modules!
    const instance = cloneSkinned(template.scene) as THREE.Group
    const rig = mods.ensureAvatarRig(instance)
    const hand = rig.attachmentAt?.('hand_r') ?? instance.getObjectByName('hand_r') ?? instance
    const head = rig.attachments.head ?? instance.getObjectByName('head') ?? instance
    const torso = rig.attachments.torso ?? instance.getObjectByName('spine_02') ?? instance
    const shoulderL = instance.getObjectByName('upperarm_l') ?? instance
    const shoulderR = instance.getObjectByName('upperarm_r') ?? instance
    const fig = new NpcFigure({
      kind,
      templateId: template.id,
      body: instance,
      handAnchor: hand,
      headAnchor: head,
      torsoAnchor: torso,
      shoulderL,
      shoulderR,
      height: template.height,
      girth: template.girth,
      rig,
      clips: template.clips,
    })
    const acc = this.accessories
    if (kind === 'clerk') {
      head.add(acc.makeMesh(acc.cap, 'drinks-npc-clerk-cap'))
      torso.add(acc.makeMesh(acc.apron, 'drinks-npc-clerk-apron'))
    } else if (kind === 'rider') {
      const hair = instance.getObjectByName('creator-hair')
      if (hair) hair.visible = false
      head.add(acc.makeMesh(acc.helmet, 'drinks-npc-rider-helmet'))
    }
    fig.measureDrawCalls()
    return fig
  }

  /** 归还实例：同类停车复用（上限 4），其余立即释放 */
  release(fig: NpcFigure): void {
    fig.holder.removeFromParent()
    if (fig.isFigure && !this.disposed && this.parked.length < MAX_PARKED) {
      fig.drive({ speed: 0, seated: false, aim: null, gripCup: false }, 1)
      fig.setOutlinesVisible(true)
      this.parked.push(fig)
      return
    }
    this.disposeFigure(fig)
  }

  private disposeFigure(fig: NpcFigure): void {
    fig.holder.traverse(node => {
      if (node !== fig.holder && (node as THREE.Mesh).isMesh) this.accessories.forget(node as THREE.Mesh)
    })
    fig.dispose()
  }

  private disposeTemplate(t: FigureTemplate): void {
    const geoms = new Set<THREE.BufferGeometry>()
    const mats = new Set<THREE.Material>()
    t.scene.traverse(node => {
      const mesh = node as THREE.Mesh
      if (mesh.isMesh) {
        if (mesh.geometry) geoms.add(mesh.geometry)
        const list = Array.isArray(mesh.material) ? mesh.material : [mesh.material]
        for (const m of list) if (m) mats.add(m)
      }
      const skinned = node as THREE.SkinnedMesh
      if (skinned.isSkinnedMesh && skinned.skeleton) skinned.skeleton.dispose()
    })
    for (const g of geoms) g.dispose()
    // 只释放材质本身（克隆的身体 / 头发 / 描边 / 五官），贴图是主线共享资源，严禁释放
    for (const m of mats) m.dispose()
    t.scene.removeFromParent()
    this.templateDisposeCount++
  }

  setSkin(skin: DrinksNpcSkinConfig): void {
    this.accessories.setSkin(skin)
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    for (const fig of this.parked) this.disposeFigure(fig)
    this.parked.length = 0
    for (const list of this.templates.values()) for (const t of list) this.disposeTemplate(t)
    this.templates.clear()
    this.accessories.dispose()
    this.modules = null
    this.status = 'disabled'
  }
}

/**
 * 由两肩连线叉乘推导人物正前向（XZ 单位向量）：forward = up × (右肩 − 左肩)。
 * 传 `frame` 时换到该节点的本地坐标（如渲染器根节点 = sim 坐标系），否则为世界坐标。
 */
export function deriveShoulderForward(
  shoulderL: THREE.Object3D,
  shoulderR: THREE.Object3D,
  frame?: THREE.Object3D | null,
  out: { x: number; z: number } = { x: 0, z: 0 },
): { x: number; z: number } {
  const l = shoulderL.getWorldPosition(_vL)
  const r = shoulderR.getWorldPosition(_vR)
  if (frame) {
    frame.updateWorldMatrix(true, false)
    frame.worldToLocal(l)
    frame.worldToLocal(r)
  }
  const rx = r.x - l.x
  const rz = r.z - l.z
  // up(0,1,0) × right(rx,ry,rz) = (rz, 0, −rx)
  const fx = rz
  const fz = -rx
  const len = Math.hypot(fx, fz)
  out.x = len > 1e-9 ? fx / len : 0
  out.z = len > 1e-9 ? fz / len : 0
  return out
}

const _vL = new THREE.Vector3()
const _vR = new THREE.Vector3()
