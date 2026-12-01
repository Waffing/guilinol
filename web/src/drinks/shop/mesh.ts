import * as THREE from 'three'
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js'
import type { DrinksBox2D, DrinksDoorwayBounds, DrinksInteriorBounds } from '../contract.ts'
import { DEFAULT_DRINK_SKIN, resolveDrinkSkin, type DrinkSkinConfig } from '../props/skins.ts'
import type { DrinkShopLayout } from '../sim/types.ts'
import {
  DRINKS_BAR_STATION_CONTRACT,
  DRINKS_DOOR_LANDING_STEPS,
  DRINKS_SHOP_ANCHORS,
  DRINKS_SHOP_INTERIOR,
  DRINKS_SHOP_WORK_ZONES,
  createDrinksShopLayoutFromAnchors,
  type DrinksBarEquipment,
  type DrinksBarStationContract,
  type DrinksShopWorkZones,
} from './anchors.ts'
import {
  getDrinksBlueprint,
  validateDrinksBlueprint,
  type BlueprintDimensionEntry,
  type DrinksCandidateId,
  type DrinksShopCandidateSite,
} from './blueprint.ts'
import {
  DRINKS_SHOP_BRAND,
  deriveDrinksShopBrandFromSkin,
  resolveDrinksShopBrand,
  type DrinksShopBrand,
  type DrinksShopBrandOverride,
} from './brand.ts'
import {
  DRINKS_GRANITE_TILE_M,
  DRINKS_POSTER_SIZE_M,
  DRINKS_SUBWAY_TILE_M,
  DRINKS_ZONE_SIGN_SIZE_M,
  aimDrinksSculptKey,
  createDrinksShopMaterials,
  drinksPaletteUv,
  type DrinksAtlasRect,
  type DrinksPaletteSwatchId,
  type DrinksShopMaterialPack,
} from './materials.ts'
import {
  SCULPT_HERO_SKIRT_TOP_M,
  SCULPT_STATUE_CROWN_TOP,
  SCULPT_STATUE_PEDESTAL_R,
  buildHeroSculpture,
  buildMascotStatueParts,
  sculptTube,
  type SculptPart,
} from './sculpt.ts'

export interface DrinksCollider {
  minX: number
  maxX: number
  minZ: number
  maxZ: number
  label: string
}

export interface DrinksShopBuildOptions {
  candidate?: DrinksCandidateId
  layout?: Partial<DrinkShopLayout>
  skin?: Partial<DrinkSkinConfig>
  /** 品牌覆盖（缺省：王城点位用 `brand.ts` 单点品牌，正阳点位按皮肤派生）。 */
  brand?: DrinksShopBrandOverride
  cutaway?: boolean
  /** Safe upper ceiling for exterior fascia/parapet in shop-local meters (prevents clipping host 2F canopy). */
  maxFacadeHeightM?: number
  /** 宿主雨棚顶面 shop-local Y（王城转角大头招牌坐落基准；缺省 {@link DRINKS_HOST_CANOPY_TOP_Y}）。 */
  hostCanopyTopY?: number
}

export interface DrinksShopMetrics {
  candidate: DrinksCandidateId
  triangles: number
  meshes: number
  /** 合批后绘制调用数（= 可见 Mesh 数）。 */
  drawCalls: number
  lights: number
  colliderCount: number
  blueprintCount: number
  blueprintValid: boolean
}

export interface DrinksShopFacadeSpec {
  readonly fasciaBottomY: number
  /** 门头面板上沿（白顶压条下沿）。 */
  readonly fasciaTopY: number
  /** 门头面板前表面 Z。 */
  readonly fasciaFrontZ: number
  readonly facadeTopY: number
  readonly eastSeamWidthM: number
  /** 门扇外折角度：180° 平贴外侧固定玻璃，零侵占门洞。 */
  readonly doorLeafFoldDeg: number
  readonly doorLeaves: readonly DrinksBox2D[]
  readonly downlightCount: number
  /** 檐底嵌入式筒灯实际间距（m）。 */
  readonly downlightPitchM: number
  /** 檐底筒灯凸面灯珠最低点 Y（须高于门洞净高）；无筒灯时为 +∞。 */
  readonly downlightBottomY: number
  /** 檐底筒灯灯心 XZ（北排自西向东 + 西排自北向南），供前沿退距 / 立柱净空校验。 */
  readonly downlightCenters: readonly { readonly x: number; readonly z: number }[]
  /** 西立面南端正红收口立柱（含银色包角条）包围盒；非王城为 null。 */
  readonly westEndPillar: DrinksBox3DSpec | null
  /** 西立面海报灯箱正红框体 XZ 包围盒（自南向北）；非王城为空。 */
  readonly westPosterFrames: readonly DrinksBox2D[]
  readonly soffitBottomY: number
  readonly menuScreenBottomY: number
  /** 旧北门头浮雕头像已由西北转角 3D 大头招牌取代（门头保留 2D 徽标），恒为 null。 */
  readonly reliefHead: {
    readonly x: number
    readonly z: number
    readonly crownTopY: number
    readonly bottomY: number
    readonly maxZ: number
    /** 浮雕自门头面板前表面向外凸出量（m）。 */
    readonly depthM: number
    readonly bounds: DrinksBox3DSpec
  } | null
  /** 西北转角雨棚顶 3D 大头招牌（构建时坐标，shop-local）；非王城为 null。 */
  readonly heroMascotSign: DrinksHeroMascotSignSpec | null
  readonly mascotStatue: {
    readonly x: number
    readonly z: number
    readonly yaw: number
    readonly crownTopY: number
    readonly radiusM: number
    readonly bounds: DrinksBox3DSpec
  }
}

export interface DrinksBox3DSpec extends DrinksBox2D {
  readonly minY: number
  readonly maxY: number
}

export interface DrinksHeroMascotSignSpec {
  /** 头心 XZ（落在转角对角线上）。 */
  readonly x: number
  readonly z: number
  /** 朝向（rotation.y；π/4 = 面向西北转角对角线）。 */
  readonly yaw: number
  readonly headCenterY: number
  /** 宽包子头最大宽 / 高 / 深（m；W:H ≈ 1.15、D:H ≈ 0.87）。 */
  readonly headWidthM: number
  readonly headHeightM: number
  readonly headDepthM: number
  /** 裙台 / 背板底面（沉入雨棚顶面 {@link DRINKS_HERO_SIGN_SEAT_DEPTH_M}）。 */
  readonly bottomY: number
  /** 全招牌最高点（= 落地甜筒权杖旋顶，高出冠顶珠 ≈0.13H，低于 2F 檐口 ≥ 0.35m）。 */
  readonly topY: number
  readonly heightM: number
  /** 冠顶前中齿白珠顶（= 头部总成最高点）。 */
  readonly crownTopY: number
  /** 华夫甜筒权杖旋顶最高点。 */
  readonly scepterTopY: number
  readonly hostCanopyTopY: number
  readonly hostCanopyUndersideY: number
  /** 2F 檐口下沿 Y（招牌顶须低于此）。 */
  readonly hostCorniceY: number
  /** 2F 转角外包络（雨棚顶以上 x < corner.x 且 z < corner.z 为禁入象限）。 */
  readonly hostCorner: { readonly x: number; readonly z: number }
  /** 雨棚外沿。 */
  readonly canopyEdge: { readonly x: number; readonly z: number }
  /** 雕塑局部原点（身体中轴 × 裙台底面）沿对角线距 2F 转角棱的距离（m，按构造求得：全部顶点距背板前表面 ≥ 1.4cm）。 */
  readonly sculptureOffsetM: number
  /** 转角红背板两翼：后表面贴 2F 西 / 北立面（留缝 gapM），顶沿向转角抬高，外露白 LED 描边 + 3D 雪花。 */
  readonly backboard: {
    readonly minY: number
    readonly maxY: number
    /** 每翼沿立面自转角棱起的长度（m）。 */
    readonly wingLengthM: number
    readonly gapM: number
    readonly thicknessM: number
  }
  /** L 形红裙台（外沿收进雨棚外沿）。 */
  readonly plinth: DrinksBox3DSpec
  readonly snowflakeCount: number
  /** 头部总成（头 + 冠 + 五官）。 */
  readonly head: DrinksBox3DSpec
  /** 半身雕塑总成（头 + 身 + 披风 + 双臂 + 权杖）。 */
  readonly sculpture: DrinksBox3DSpec
  readonly scepter: DrinksBox3DSpec
  readonly bounds: DrinksBox3DSpec
}

export interface DrinksShopBuildResult {
  readonly candidate: DrinksCandidateId
  readonly group: THREE.Group
  readonly layout: DrinkShopLayout
  readonly site: DrinksShopCandidateSite
  readonly blueprint: Readonly<Record<string, BlueprintDimensionEntry>>
  readonly blueprintEntries: readonly BlueprintDimensionEntry[]
  readonly colliders: readonly DrinksCollider[]
  readonly materials: DrinksShopMaterialPack
  readonly brand: DrinksShopBrand
  readonly doorway: DrinksDoorwayBounds
  readonly interiorBounds: DrinksInteriorBounds
  readonly facadeTopY: number
  readonly facadeSpec: DrinksShopFacadeSpec
  /** `ShopWorkZonesInput` 兼容工位区（IDOK-316 零适配挂载）。 */
  readonly workZones: DrinksShopWorkZones
  /** 6 工位 + 设备矩阵吧台契约。 */
  readonly barStationContract: DrinksBarStationContract
  setCutaway(open: boolean): void
  setNight(night: number): void
  /** 地面贴合后按宿主雨棚顶面 shop-local Y 重新坐落转角大头招牌（底座恒沉入 8cm）；非王城无操作。 */
  seatHeroSign(hostCanopyTopY: number): void
  step(dtSec: number, timeSec: number, night: number): void
  getMetrics(): DrinksShopMetrics
  dispose(): void
}

// ─────────────────────────────────────────────────────────────────────────────
// 几何工具
// ─────────────────────────────────────────────────────────────────────────────

const UP = new THREE.Vector3(0, 1, 0)
const ONE = new THREE.Vector3(1, 1, 1)

function trs(x: number, y: number, z: number, rx = 0, ry = 0, rz = 0, sx = 1, sy = 1, sz = 1): THREE.Matrix4 {
  return new THREE.Matrix4().compose(
    new THREE.Vector3(x, y, z),
    new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz, 'YXZ')),
    new THREE.Vector3(sx, sy, sz),
  )
}

function paintUv(geo: THREE.BufferGeometry, u: number, v: number): void {
  const count = geo.getAttribute('position').count
  let uv = geo.getAttribute('uv') as THREE.BufferAttribute | undefined
  if (!uv) {
    uv = new THREE.Float32BufferAttribute(new Float32Array(count * 2), 2)
    geo.setAttribute('uv', uv)
  }
  for (let i = 0; i < count; i++) uv.setXY(i, u, v)
  uv.needsUpdate = true
}

function remapUv(geo: THREE.BufferGeometry, rect: Pick<DrinksAtlasRect, 'u0' | 'u1' | 'v0' | 'v1'>): void {
  const uv = geo.getAttribute('uv') as THREE.BufferAttribute
  for (let i = 0; i < uv.count; i++) {
    uv.setXY(i, rect.u0 + uv.getX(i) * (rect.u1 - rect.u0), rect.v0 + uv.getY(i) * (rect.v1 - rect.v0))
  }
  uv.needsUpdate = true
}

function planarUvXZ(geo: THREE.BufferGeometry, tileM: number): void {
  const pos = geo.getAttribute('position') as THREE.BufferAttribute
  const uv = geo.getAttribute('uv') as THREE.BufferAttribute
  for (let i = 0; i < pos.count; i++) uv.setXY(i, pos.getX(i) / tileM, -pos.getZ(i) / tileM)
  uv.needsUpdate = true
}

/** 按面法线主轴的世界坐标平铺 UV（石材 / 瓷砖跨盒体连续对缝，零拉伸）。须在世界变换之后调用。 */
function projectUvByNormal(geo: THREE.BufferGeometry, tileM: number): void {
  const pos = geo.getAttribute('position') as THREE.BufferAttribute
  const nor = geo.getAttribute('normal') as THREE.BufferAttribute
  const uv = geo.getAttribute('uv') as THREE.BufferAttribute
  for (let i = 0; i < pos.count; i++) {
    const ax = Math.abs(nor.getX(i))
    const ay = Math.abs(nor.getY(i))
    const az = Math.abs(nor.getZ(i))
    const x = pos.getX(i)
    const y = pos.getY(i)
    const z = pos.getZ(i)
    if (ax >= ay && ax >= az) uv.setXY(i, -z / tileM, y / tileM)
    else if (ay >= az) uv.setXY(i, x / tileM, -z / tileM)
    else uv.setXY(i, x / tileM, y / tileM)
  }
  uv.needsUpdate = true
}

/** 统一为 position/normal/uv + 索引，保证跨几何类型可合批。 */
function normalizeForMerge(geo: THREE.BufferGeometry): THREE.BufferGeometry {
  for (const key of Object.keys(geo.attributes)) {
    if (key !== 'position' && key !== 'normal' && key !== 'uv') geo.deleteAttribute(key)
  }
  const count = geo.getAttribute('position').count
  if (!geo.getAttribute('uv')) geo.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array(count * 2), 2))
  if (!geo.getAttribute('normal')) geo.computeVertexNormals()
  if (!geo.index) {
    const idx = count > 65535 ? new Uint32Array(count) : new Uint16Array(count)
    for (let i = 0; i < count; i++) idx[i] = i
    geo.setIndex(new THREE.BufferAttribute(idx, 1))
  }
  geo.clearGroups()
  return geo
}

/** 按材质合批：每个材质在每个父节点下仅 1 次绘制调用。 */
class BatchCollector {
  readonly label: string
  private readonly buckets = new Map<THREE.Material, THREE.BufferGeometry[]>()

  constructor(label: string) {
    this.label = label
  }

  push(geo: THREE.BufferGeometry, mat: THREE.Material): void {
    normalizeForMerge(geo)
    const list = this.buckets.get(mat)
    if (list) list.push(geo)
    else this.buckets.set(mat, [geo])
  }

  flush(parent: THREE.Object3D, mergedGeos: THREE.BufferGeometry[]): void {
    for (const [mat, list] of this.buckets) {
      const merged = list.length === 1 ? list[0] : mergeGeometries(list, false)
      if (list.length > 1) for (const g of list) g.dispose()
      if (!merged) continue
      merged.computeBoundingSphere()
      merged.computeBoundingBox()
      mergedGeos.push(merged)
      const mesh = new THREE.Mesh(merged, mat)
      mesh.name = `${this.label}:${mat.name || mat.type}`
      mesh.matrixAutoUpdate = false
      mesh.updateMatrix()
      parent.add(mesh)
    }
    this.buckets.clear()
  }
}

/** 弧形平板（吊楣跌级）：后沿直线、前沿圆弧外凸；返回几何与前沿 z(x) 采样函数。 */
function arcSlab(
  minX: number,
  maxX: number,
  backZ: number,
  chordZ: number,
  sagitta: number,
  yBottom: number,
  yTop: number,
  segments = 28,
): { geo: THREE.BufferGeometry; frontZ(x: number): number; normalYaw(x: number): number } {
  const cx = (minX + maxX) / 2
  const halfL = (maxX - minX) / 2
  const R = (halfL * halfL + sagitta * sagitta) / (2 * sagitta)
  const zc = chordZ + sagitta - R
  const frontZ = (x: number) => zc + Math.sqrt(Math.max(0, R * R - (x - cx) * (x - cx)))
  const normalYaw = (x: number) => Math.atan2(x - cx, frontZ(x) - zc)
  // Shape 平面坐标 (x, s=-z)，拉伸方向经 rotateX(-π/2) 映射为 +Y
  const shape = new THREE.Shape()
  shape.moveTo(minX, -backZ)
  shape.lineTo(maxX, -backZ)
  for (let i = 0; i <= segments; i++) {
    const x = maxX - ((maxX - minX) * i) / segments
    shape.lineTo(x, -frontZ(x))
  }
  shape.closePath()
  const geo = new THREE.ExtrudeGeometry(shape, { depth: yTop - yBottom, bevelEnabled: false, curveSegments: 1 })
  geo.rotateX(-Math.PI / 2)
  geo.translate(0, yBottom, 0)
  return { geo, frontZ, normalYaw }
}

// ─────────────────────────────────────────────────────────────────────────────
// 吉祥物雕塑（几何见 sculpt.ts，256² 色板单材质合批）+ 转角大头招牌宿主常量
// ─────────────────────────────────────────────────────────────────────────────

/** 宿主雨棚实体厚度：檐底（`canopyClearWorldY`）至顶面（m）。 */
export const DRINKS_HOST_CANOPY_SLAB_M = 0.556
/** 王城宿主雨棚顶面缺省 shop-local Y（地面贴合后实测 ≈ 4.26）。 */
export const DRINKS_HOST_CANOPY_TOP_Y = 4.26
/** 转角大头招牌底座沉入雨棚顶面的深度（m）：地形 ±6cm 仍坐实，且远离檐底。 */
export const DRINKS_HERO_SIGN_SEAT_DEPTH_M = 0.08
/** 2F 西北转角外包络：雨棚顶以上 x < X 且 z < Z 为禁入象限（北柱前沿 z / 西柱前沿 x）。 */
const HOST_2F_CORNER = Object.freeze({ x: 6.08, z: 3.17 })
/** 雨棚外沿（西 x / 北 z）。 */
const HOST_CANOPY_EDGE = Object.freeze({ x: 6.87, z: 3.96 })
/** 2F 檐口高出雨棚顶面的距离（8.00 − 4.26）。 */
const HOST_2F_CORNICE_ABOVE_CANOPY_M = 3.74

function partsBounds(parts: readonly SculptPart[]): THREE.Box3 {
  const box = new THREE.Box3()
  for (const p of parts) {
    p.geo.computeBoundingBox()
    if (p.geo.boundingBox) box.union(p.geo.boundingBox)
  }
  return box
}

// ─────────────────────────────────────────────────────────────────────────────
// 主构建
// ─────────────────────────────────────────────────────────────────────────────

export function buildDrinksShopMesh(options: DrinksShopBuildOptions = {}): DrinksShopBuildResult {
  const candidate: DrinksCandidateId = options.candidate ?? 'wangcheng_mall'
  const isWang = candidate === 'wangcheng_mall'
  const bpProfile = getDrinksBlueprint(candidate)
  const bp = bpProfile.map
  const layout = createDrinksShopLayoutFromAnchors(options.layout)
  const skinInput: Partial<DrinkSkinConfig> = { ...(options.skin ?? {}) }
  const skin = resolveDrinkSkin({ ...DEFAULT_DRINK_SKIN, ...skinInput })
  const brand: DrinksShopBrand = options.brand
    ? resolveDrinksShopBrand(options.brand)
    : isWang
      ? DRINKS_SHOP_BRAND
      : deriveDrinksShopBrandFromSkin(skin)

  const mergedGeos: THREE.BufferGeometry[] = []
  const colliders: DrinksCollider[] = []
  const addCol = (minX: number, maxX: number, minZ: number, maxZ: number, label: string) => {
    colliders.push({ minX, maxX, minZ, maxZ, label })
  }

  const group = new THREE.Group()
  group.name = `drinks.shop.${candidate}`
  const upperCutawayGroup = new THREE.Group()
  upperCutawayGroup.name = `drinks.shop.${candidate}.upper-cutaway`
  group.add(upperCutawayGroup)
  const base = new BatchCollector(`drinks.shop.${candidate}.base`)
  const upper = new BatchCollector(`drinks.shop.${candidate}.upper`)

  // ─── 0. 关键尺寸 ───
  const W = layout.width // 11.40
  const halfW = W * 0.5 // 5.70
  const zBack = DRINKS_SHOP_INTERIOR.minZ // -4.60
  const zFront = DRINKS_SHOP_INTERIOR.maxZ // +2.80
  const zDepthIn = zFront - zBack // 7.40
  const zCenterIn = (zBack + zFront) * 0.5 // -0.90
  const H1 = bp.floor1_height.valueM // 王城 3.22 / 正阳 3.35
  const wallT = 0.22
  const inner = 0.11 // 墙内表面退距
  const doorW = Math.max(2.4, bp.door_width.valueM) // 2.80
  const doorHalfW = doorW * 0.5
  const doorCx = layout.entrance.x // 0.20
  const doorH = bp.door_height.valueM // 2.75
  const doorMinX = doorCx - doorHalfW // -1.20
  const doorMaxX = doorCx + doorHalfW // +1.60
  const doorway: DrinksDoorwayBounds = Object.freeze({ centerX: doorCx, minX: doorMinX, maxX: doorMaxX, widthM: doorW, z: zFront, heightM: doorH })
  const interiorBounds: DrinksInteriorBounds = DRINKS_SHOP_INTERIOR

  // 门头封顶：严守 maxFacadeHeightM（不顶穿商厦 2F 挑檐与屋顶招牌）
  let facadeTopY = bp.podium_total_height?.valueM ?? bp.parapet_height?.valueM ?? H1 + 0.42
  if (isWang) {
    const requested =
      typeof options.maxFacadeHeightM === 'number' && Number.isFinite(options.maxFacadeHeightM) ? options.maxFacadeHeightM : facadeTopY
    facadeTopY = Math.max(doorH + 0.65, Math.min(3.95, requested))
  } else {
    facadeTopY = bp.parapet_height.valueM
  }
  const trimH = 0.05
  const fasciaBotY = isWang ? doorH + 0.05 : H1 + 0.03 // 王城 2.80
  const fasciaTopY = isWang ? facadeTopY - trimH : Math.min(facadeTopY - 0.02, fasciaBotY + bp.fascia_height.valueM)
  const fasciaH = fasciaTopY - fasciaBotY
  const fasciaDepth = 0.36
  const fasciaFrontZ = zFront + fasciaDepth // 3.16
  const signH = Math.max(0.3, fasciaH - 0.08)
  const northSignMinX = isWang ? -5.62 : -4.95
  const northSignMaxX = isWang ? 5.88 : 4.95
  const northSignW = northSignMaxX - northSignMinX
  const westSignMaxZ = fasciaFrontZ - 0.08 // 3.08
  const westSignMinZ = zBack + 0.08 // -4.52
  const westSignW = isWang ? westSignMaxZ - westSignMinZ : 0

  // 门头不再嵌浮雕头像（由西北转角雨棚顶 3D 大头招牌承担主视觉），字面保留 2D 徽标
  const mats = createDrinksShopMaterials(skinInput, {
    brand,
    fascia: { northWidthM: northSignW, westWidthM: westSignW, heightM: signH },
  })

  // ─── 绘制助手 ───
  const solidGeo = (target: BatchCollector, sw: DrinksPaletteSwatchId, geo: THREE.BufferGeometry, m: THREE.Matrix4, mat: THREE.Material = mats.solidMat) => {
    const { u, v } = drinksPaletteUv(sw)
    paintUv(geo, u, v)
    geo.applyMatrix4(m)
    target.push(geo, mat)
  }
  const box = (target: BatchCollector, sw: DrinksPaletteSwatchId, w: number, h: number, d: number, x: number, y: number, z: number, ry = 0, rx = 0) =>
    solidGeo(target, sw, new THREE.BoxGeometry(w, h, d), trs(x, y, z, rx, ry))
  const boxMM = (
    target: BatchCollector,
    sw: DrinksPaletteSwatchId,
    minX: number,
    maxX: number,
    minY: number,
    maxY: number,
    minZ: number,
    maxZ: number,
  ) => box(target, sw, maxX - minX, maxY - minY, maxZ - minZ, (minX + maxX) / 2, (minY + maxY) / 2, (minZ + maxZ) / 2)
  const cyl = (
    target: BatchCollector,
    sw: DrinksPaletteSwatchId,
    rt: number,
    rb: number,
    h: number,
    x: number,
    y: number,
    z: number,
    seg = 12,
    rx = 0,
    rz = 0,
  ) => solidGeo(target, sw, new THREE.CylinderGeometry(rt, rb, h, seg), trs(x, y, z, rx, 0, rz))
  const sph = (target: BatchCollector, sw: DrinksPaletteSwatchId, r: number, x: number, y: number, z: number, sx = 1, sy = 1, sz = 1, ws = 8, hs = 6) =>
    solidGeo(target, sw, new THREE.SphereGeometry(r, ws, hs), trs(x, y, z, 0, 0, 0, sx, sy, sz))
  const plainBox = (target: BatchCollector, mat: THREE.Material, minX: number, maxX: number, minY: number, maxY: number, minZ: number, maxZ: number) => {
    const geo = new THREE.BoxGeometry(maxX - minX, maxY - minY, maxZ - minZ)
    geo.applyMatrix4(trs((minX + maxX) / 2, (minY + maxY) / 2, (minZ + maxZ) / 2))
    target.push(geo, mat)
  }
  const glowBox = (target: BatchCollector, minX: number, maxX: number, minY: number, maxY: number, minZ: number, maxZ: number) =>
    plainBox(target, mats.warmGlowMat, minX, maxX, minY, maxY, minZ, maxZ)
  /** 世界坐标平铺贴图盒（花岗岩 / 地铁砖）：跨盒体对缝连续。 */
  const tiledBox = (
    target: BatchCollector,
    mat: THREE.Material,
    tileM: number,
    minX: number,
    maxX: number,
    minY: number,
    maxY: number,
    minZ: number,
    maxZ: number,
  ) => {
    const geo = new THREE.BoxGeometry(maxX - minX, maxY - minY, maxZ - minZ)
    geo.applyMatrix4(trs((minX + maxX) / 2, (minY + maxY) / 2, (minZ + maxZ) / 2))
    projectUvByNormal(geo, tileM)
    target.push(geo, mat)
  }
  /** 筒灯凸面灯珠外露高度（檐底板下表面以下）。 */
  const DOWNLIGHT_BEAD_DROP_M = 0.018
  const downlightCenters: { x: number; z: number }[] = []
  let downlightBottomY = Number.POSITIVE_INFINITY
  /**
   * 嵌入式暖白小圆筒灯：外圈暗金属薄环（顶面嵌入檐底 1cm、下沿仅外露 6mm）+ 微凸暖白扁半球灯珠
   * （赤道贴檐底、沿 Y 压扁至外露 {@link DOWNLIGHT_BEAD_DROP_M}，穿出环底 1.2cm；底面 ≈ soffitY − 0.018，仍高于 2.75m 门头）。
   * 凸面灯珠取代旧水平圆片：平视 / 45° 转角小仰角下依旧呈饱满发光圆点，不被灯圈侧沿遮挡。
   * `soffitY` = 檐底板下表面。
   */
  const recessedLamp = (target: BatchCollector, x: number, soffitY: number, z: number, ringR = 0.072, coreR = 0.056) => {
    solidGeo(target, 'downlightRing', new THREE.CylinderGeometry(ringR, ringR, 0.016, 8), trs(x, soffitY + 0.002, z))
    // 下半球（θ ∈ [π/2, π]）7×2 分段 = 21 面：压扁到 1.8cm 后外观饱满平滑，严控 ≤ 13500 三角面预算
    const bead = new THREE.SphereGeometry(coreR, 7, 2, 0, Math.PI * 2, Math.PI / 2, Math.PI / 2)
    bead.applyMatrix4(trs(x, soffitY, z, 0, 0, 0, 1, DOWNLIGHT_BEAD_DROP_M / coreR, 1))
    target.push(bead, mats.ceilingLampMat)
    downlightCenters.push({ x, z })
    downlightBottomY = Math.min(downlightBottomY, soffitY - DOWNLIGHT_BEAD_DROP_M)
  }
  const texPlane = (
    target: BatchCollector,
    mat: THREE.Material,
    rect: DrinksAtlasRect | undefined,
    w: number,
    h: number,
    x: number,
    y: number,
    z: number,
    ry = 0,
    rx = 0,
  ) => {
    const geo = new THREE.PlaneGeometry(w, h)
    if (rect) remapUv(geo, rect)
    geo.applyMatrix4(trs(x, y, z, rx, ry))
    target.push(geo, mat)
  }
  /** 吉祥物合批入 statueMat（或指定调色板材质），返回变换后真实世界包围盒（供契约/单测校验净空）。 */
  const emitMascot = (
    target: BatchCollector,
    parts: readonly SculptPart[],
    frame: THREE.Matrix4,
    mat: THREE.Material = mats.statueMat,
  ): DrinksBox3DSpec => {
    const bounds = new THREE.Box3()
    for (const p of parts) {
      const { u, v } = drinksPaletteUv(p.sw)
      paintUv(p.geo, u, v)
      p.geo.applyMatrix4(frame)
      p.geo.computeBoundingBox()
      if (p.geo.boundingBox) bounds.union(p.geo.boundingBox)
      target.push(p.geo, mat)
    }
    return Object.freeze({
      minX: bounds.min.x,
      maxX: bounds.max.x,
      minY: bounds.min.y,
      maxY: bounds.max.y,
      minZ: bounds.min.z,
      maxZ: bounds.max.z,
    })
  }

  // ─── 1. 单店浅花岗岩裙脚 + 入口踏步（零悬空）+ y=0 奶白微花水磨石地坪 ───
  {
    const floor = new THREE.PlaneGeometry(W - inner * 2, zDepthIn - inner)
    floor.applyMatrix4(trs(0, 0, (zBack + inner + zFront) / 2, -Math.PI / 2))
    planarUvXZ(floor, 1.6)
    base.push(floor, mats.floorMat)
    boxMM(base, 'granite', -halfW - 0.04, halfW + 0.04, -0.062, -0.002, zBack - 0.04, zFront + 0.04)
  }
  if (isWang) {
    // 顺坡裙脚：深灰麻面花岗岩（细颗粒 + 0.6×0.3m 错缝砖缝，世界坐标连续对缝）
    tiledBox(base, mats.graniteMat, DRINKS_GRANITE_TILE_M, -halfW - 0.02, halfW + 0.02, -0.88, -0.03, zBack - 0.02, zFront + 0.02)
    for (const step of DRINKS_DOOR_LANDING_STEPS) {
      boxMM(base, step.id === 'step:landing' ? 'granite' : 'graniteDark', step.minX, step.maxX, step.bottomY, step.topY, step.minZ, step.maxZ)
      if (step.id !== 'step:landing') continue
      // 正红迎宾地垫：1.5cm 厚嵌入踏步面（仅高出 2mm，零悬翘）+ 奶油白细边，对齐 2.80m 门洞
      const mMinX = doorMinX - 0.05
      const mMaxX = doorMaxX + 0.05
      const mMinZ = Math.max(step.minZ, zFront) + 0.055
      const mMaxZ = step.maxZ - 0.06
      const edge = 0.035
      const y0 = step.topY - 0.013
      const y1 = step.topY + 0.002
      boxMM(base, 'matRed', mMinX + edge, mMaxX - edge, y0, y1, mMinZ + edge, mMaxZ - edge)
      boxMM(base, 'matCream', mMinX, mMaxX, y0, y1, mMinZ, mMinZ + edge)
      boxMM(base, 'matCream', mMinX, mMaxX, y0, y1, mMaxZ - edge, mMaxZ)
      boxMM(base, 'matCream', mMinX, mMinX + edge, y0, y1, mMinZ + edge, mMaxZ - edge)
      boxMM(base, 'matCream', mMaxX - edge, mMaxX, y0, y1, mMinZ + edge, mMaxZ - edge)
    }
  } else {
    box(base, 'sidewalk', W + 0.4, 0.08, 2.4, 0, -0.04, zFront + 1.2)
  }

  // ─── 2. 围护：后墙 / 东墙（邻铺实墙）/ 西墙（王城：后场实墙 + 前厅转角玻璃）───
  boxMM(base, 'wallWhite', -halfW, halfW, 0, H1, zBack - wallT / 2, zBack + wallT / 2)
  addCol(-halfW, halfW, zBack - 0.15, zBack + 0.15, 'wall:back')
  boxMM(base, 'wallWhite', -halfW - wallT / 2, -halfW + wallT / 2, 0, H1, zBack, zFront)
  addCol(-halfW - 0.15, -halfW + 0.15, zBack, zFront, 'wall:west')
  // 后场背景墙：明亮洁白地铁釉面砖（清晰浅灰砖缝）+ y=1.62m 正红腰线 + y=1.55m 操作台暖白工作灯条
  const tileFaceZ = zBack + inner + 0.012
  tiledBox(base, mats.tileMat, DRINKS_SUBWAY_TILE_M, -halfW + inner, halfW - inner, 0.86, 2.96, zBack + inner, tileFaceZ)
  boxMM(base, 'brandRed', -halfW + inner, halfW - inner, 1.6, 1.64, zBack + inner, tileFaceZ + 0.008)
  {
    const pbx = DRINKS_SHOP_ANCHORS.prepBar
    // 铝型材灯壳（贴砖 4.5cm 出挑）+ 底面高亮暖白灯条（朝下照亮 6 工位）
    boxMM(base, 'brushedSteel', pbx.minX + 0.1, pbx.maxX - 0.1, 1.535, 1.575, tileFaceZ, tileFaceZ + 0.045)
    plainBox(base, mats.ceilingLampMat, pbx.minX + 0.12, pbx.maxX - 0.12, 1.528, 1.536, tileFaceZ + 0.006, tileFaceZ + 0.04)
  }
  // 东墙客席段浅原木护墙 + 红压线
  boxMM(base, 'lightWood', -halfW + inner, -halfW + inner + 0.02, 0, 1.05, -0.7, zFront - 0.12)
  boxMM(base, 'brandRed', -halfW + inner, -halfW + inner + 0.025, 1.05, 1.09, -0.7, zFront - 0.12)

  const westGlassMinZ = -0.3
  const pillarW = isWang ? bp.corner_pillar_width.valueM : 0.32 // 0.42
  const glassRightMax = halfW - pillarW // 5.28
  const glassTop = isWang ? fasciaBotY - 0.025 : H1 - 0.05
  if (isWang) {
    boxMM(base, 'wallWhite', halfW - wallT / 2, halfW + wallT / 2, 0, H1, zBack, westGlassMinZ)
    // 西内墙后半段（吧台右尽头）浅原木护墙 + 正红细压线：与东墙客席段对称（冰柜距墙 17cm，零干涉）
    boxMM(base, 'lightWood', halfW - inner - 0.02, halfW - inner, 0, 1.05, zBack + inner, westGlassMinZ)
    boxMM(base, 'brandRed', halfW - inner - 0.025, halfW - inner, 1.05, 1.09, zBack + inner, westGlassMinZ)
  } else {
    boxMM(base, 'wallWhite', halfW - wallT / 2, halfW + wallT / 2, 0, H1, zBack, zFront)
  }
  addCol(halfW - 0.15, halfW + 0.15, zBack, zFront, 'wall:east')

  // ─── 3. 正红细铝框高透玻璃幕墙 + 180° 外折门扇（零侵占 2.80m 门洞）───
  const bayW = bp.curtain_bay_width.valueM
  const frame = (minX: number, maxX: number, minY: number, maxY: number, minZ: number, maxZ: number) =>
    boxMM(base, 'alumRed', minX, maxX, minY, maxY, minZ, maxZ)
  const glassRunX = (minX: number, maxX: number) => {
    plainBox(base, mats.glassMat, minX, maxX, 0.06, glassTop - 0.05, zFront - 0.01, zFront + 0.01)
    frame(minX, maxX, 0, 0.06, zFront - 0.04, zFront + 0.04)
    frame(minX, maxX, glassTop - 0.05, glassTop, zFront - 0.04, zFront + 0.04)
    for (let x = minX + bayW; x < maxX - 0.25; x += bayW) frame(x - 0.025, x + 0.025, 0.06, glassTop - 0.05, zFront - 0.04, zFront + 0.04)
  }
  const glassRunZ = (minZ: number, maxZ: number) => {
    plainBox(base, mats.glassMat, halfW - 0.01, halfW + 0.01, 0.06, glassTop - 0.05, minZ, maxZ)
    frame(halfW - 0.04, halfW + 0.04, 0, 0.06, minZ, maxZ)
    frame(halfW - 0.04, halfW + 0.04, glassTop - 0.05, glassTop, minZ, maxZ)
    for (let z = maxZ - bayW; z > minZ + 0.25; z -= bayW) frame(halfW - 0.04, halfW + 0.04, 0.06, glassTop - 0.05, z - 0.025, z + 0.025)
  }
  const jambW = 0.06
  const glassLeftMin = isWang ? -halfW : -halfW + 0.32 // 正阳：东侧白石墩
  glassRunX(glassLeftMin, doorMinX - jambW)
  glassRunX(doorMaxX + jambW, glassRightMax)
  addCol(-halfW, doorMinX, zFront - 0.1, zFront + 0.1, 'facade:glass-west')
  addCol(doorMaxX, glassRightMax, zFront - 0.1, zFront + 0.1, 'facade:glass-east')
  // 门框立柱 + 门楣（门洞净高 doorH）
  frame(doorMinX - jambW, doorMinX, 0, glassTop, zFront - 0.05, zFront + 0.05)
  frame(doorMaxX, doorMaxX + jambW, 0, glassTop, zFront - 0.05, zFront + 0.05)
  const headerTop = Math.max(doorH + 0.025, Math.min(glassTop, doorH + 0.05))
  frame(doorMinX - jambW, doorMaxX + jambW, doorH, headerTop, zFront - 0.05, zFront + 0.05)
  if (!isWang && glassTop - doorH > 0.2) {
    // 正阳：门楣上方亮子玻璃 + 顶框
    plainBox(base, mats.glassMat, doorMinX, doorMaxX, headerTop, glassTop - 0.05, zFront - 0.01, zFront + 0.01)
    frame(doorMinX - jambW, doorMaxX + jambW, glassTop - 0.05, glassTop, zFront - 0.04, zFront + 0.04)
  }
  // 门边竖向暖白灯带（贴门框外立面，不进入门洞）
  glowBox(base, doorMinX - 0.045, doorMinX - 0.015, 0.06, doorH - 0.02, zFront + 0.05, zFront + 0.065)
  glowBox(base, doorMaxX + 0.015, doorMaxX + 0.045, 0.06, doorH - 0.02, zFront + 0.05, zFront + 0.065)
  // 180° 外折门扇：平贴两侧固定玻璃外表面
  const leafW = doorHalfW - 0.02
  const leafZ0 = zFront + 0.07
  const leafZ1 = zFront + 0.11
  const doorLeaves: DrinksBox2D[] = [
    { minX: doorMinX - jambW - leafW, maxX: doorMinX - jambW, minZ: leafZ0, maxZ: leafZ1 },
    { minX: doorMaxX + jambW, maxX: doorMaxX + jambW + leafW, minZ: leafZ0, maxZ: leafZ1 },
  ]
  doorLeaves.forEach((leaf, idx) => {
    const top = doorH - 0.04
    frame(leaf.minX, leaf.maxX, 0.02, 0.1, leaf.minZ, leaf.maxZ)
    frame(leaf.minX, leaf.maxX, top - 0.06, top, leaf.minZ, leaf.maxZ)
    frame(leaf.minX, leaf.minX + 0.05, 0.02, top, leaf.minZ, leaf.maxZ)
    frame(leaf.maxX - 0.05, leaf.maxX, 0.02, top, leaf.minZ, leaf.maxZ)
    plainBox(base, mats.glassMat, leaf.minX + 0.05, leaf.maxX - 0.05, 0.1, top - 0.06, leaf.minZ + 0.015, leaf.maxZ - 0.015)
    // 自由端不锈钢竖拉手（外折后朝外）
    const hx = idx === 0 ? leaf.minX + 0.12 : leaf.maxX - 0.12
    boxMM(base, 'brushedSteel', hx - 0.015, hx + 0.015, 0.75, 1.65, leaf.maxZ, leaf.maxZ + 0.05)
  })
  if (isWang) glassRunZ(westGlassMinZ, zFront - 0.22)

  // ─── 4. 天花 + 线性暖白灯带 + 幕墙内侧白色封边梁（室内仰视不露门头红背板；cutaway 收起）───
  boxMM(upper, 'ceilingWhite', -halfW + 0.06, halfW - 0.06, H1, H1 + 0.12, zBack + 0.05, zFront - 0.1)
  boxMM(upper, 'ceilingWhite', -halfW + 0.11, isWang ? halfW - 0.045 : glassRightMax, glassTop, H1 + 0.12, zFront - 0.1, zFront - 0.045)
  if (isWang) boxMM(upper, 'ceilingWhite', halfW - 0.1, halfW - 0.045, glassTop, H1 + 0.12, westGlassMinZ, zFront - 0.045)
  else if (fasciaBotY > glassTop) boxMM(upper, 'wallWhite', -halfW, halfW, glassTop, fasciaBotY + 0.02, zFront - 0.07, zFront + 0.2)
  // 天花线性灯槽：暖白强发光灯带（lamp 档）+ 两侧暗铝收边
  for (const lz of [-3.3, -2.0, 0.9, 1.9]) {
    plainBox(upper, mats.ceilingLampMat, -4.8, 4.8, H1 - 0.02, H1, lz - 0.06, lz + 0.06)
    boxMM(upper, 'steelDark', -4.83, 4.83, H1 - 0.026, H1, lz - 0.08, lz - 0.06)
    boxMM(upper, 'steelDark', -4.83, 4.83, H1 - 0.026, H1, lz + 0.06, lz + 0.08)
  }

  // ─── 5. 立面门头 ───
  let downlightCount = 0
  let downlightPitchM = 0
  let westEndPillar: DrinksBox3DSpec | null = null
  const westPosterFrames: DrinksBox2D[] = []
  /** 西立面南端正红收口立柱北沿（王城）：立柱 z ∈ [zBack − 0.02, −4.12]，西檐筒灯排须止于其北侧。 */
  const westEndPillarMaxZ = zBack + 0.48 // -4.12
  /** 沿 [a, b] 等距（≈ pitch，或固定 `count` 盏）布置一排嵌入式筒灯，返回实际间距。 */
  const downlightRow = (a: number, b: number, pitch: number, place: (t: number) => void, count?: number): number => {
    const n = Math.max(2, count ?? Math.round(Math.abs(b - a) / pitch) + 1)
    const step = (b - a) / (n - 1)
    for (let i = 0; i < n; i++) {
      place(a + step * i)
      downlightCount++
    }
    return Math.abs(step)
  }

  if (isWang) {
    // 东侧 0.18m 石材收口：上至 facadeTopY，下探裙脚；前缘与门头白顶压条前沿（fasciaFrontZ + 0.02）齐平。
    // 背后补 0.06m 同色石材回填条（退后 0.3m，不改变 0.18m 收口外观宽度），封死与商厦邻铺之间的暗缝。
    const eastSeamW = 0.18
    boxMM(base, 'stoneSeam', -halfW - eastSeamW, -halfW, -0.85, facadeTopY, zBack - 0.02, fasciaFrontZ + 0.02)
    boxMM(base, 'stoneSeam', -halfW - eastSeamW - 0.06, -halfW - eastSeamW, -0.85, facadeTopY, zBack - 0.02, fasciaFrontZ - 0.28)

    // NW 一体化正红品牌转角柱 + 精致细银色 L 形包角条（2.5cm，去掉旧 20cm 宽不锈钢包板 / 踢脚造成的灰红双柱感）
    const pillarMinZ = zFront - 0.22
    const pillarMaxZ = zFront + 0.18
    boxMM(base, 'brandRed', glassRightMax, halfW, -0.03, glassTop, pillarMinZ, pillarMaxZ)
    boxMM(base, 'brushedSteel', halfW - 0.025, halfW + 0.008, -0.03, glassTop, pillarMaxZ - 0.002, pillarMaxZ + 0.008)
    boxMM(base, 'brushedSteel', halfW - 0.002, halfW + 0.008, -0.03, glassTop, pillarMaxZ - 0.025, pillarMaxZ - 0.002)
    addCol(glassRightMax, halfW + 0.02, pillarMinZ, pillarMaxZ + 0.02, 'facade:corner-pillar')

    // 西实墙（正阳步行街顺坡）南段旗舰展示面：深灰花岗岩踢脚腰带 + 2 块发光海报大灯箱 + 南端正红收口立柱
    {
      const wallFaceX = halfW + wallT / 2 // 5.81
      const southPillarMaxZ = westEndPillarMaxZ // -4.12
      const southPillarMaxX = halfW + 0.26 // 与西门头盒外沿齐平
      const southPillarTopY = fasciaBotY - 0.025
      // 南端 0.50m 正红收口立柱：南侧 ≈0.22m 贴紧商厦 1F 凹槽灰柱，北侧净露出 ≥ 0.28m 正红柱面；
      // 顶部无缝咬合西面门头檐底，下探裙脚
      boxMM(base, 'brandRed', halfW, southPillarMaxX, -0.85, southPillarTopY, zBack - 0.02, southPillarMaxZ)
      // 柱前北角 2.5cm 细银色 L 形包角条（与 NW 转角红柱同款，首尾对称呼应）
      boxMM(base, 'brushedSteel', southPillarMaxX - 0.025, southPillarMaxX + 0.008, -0.85, southPillarTopY, southPillarMaxZ - 0.002, southPillarMaxZ + 0.008)
      boxMM(base, 'brushedSteel', southPillarMaxX - 0.002, southPillarMaxX + 0.008, -0.85, southPillarTopY, southPillarMaxZ - 0.025, southPillarMaxZ - 0.002)
      westEndPillar = Object.freeze({
        minX: halfW,
        maxX: southPillarMaxX + 0.008,
        minY: -0.85,
        maxY: southPillarTopY,
        minZ: zBack - 0.02,
        maxZ: southPillarMaxZ + 0.008,
      })
      addCol(halfW, southPillarMaxX + 0.01, zBack - 0.02, southPillarMaxZ + 0.01, 'facade:west-end-pillar')
      // 踢脚腰带 y ≤ 0.68m（向下包住裙脚西侧面，与裙脚同材质连续对缝）
      tiledBox(base, mats.graniteMat, DRINKS_GRANITE_TILE_M, wallFaceX, wallFaceX + 0.025, -0.86, 0.68, southPillarMaxZ, westGlassMinZ)
      boxMM(base, 'steelDark', wallFaceX, wallFaceX + 0.03, 0.68, 0.695, southPillarMaxZ, westGlassMinZ)
      // 海报灯箱：正红框体（6cm 出挑，外框宽 1.47m）+ 白边高清海报面（lightbox 档自发光），自南向北 z = -3.24 / -1.52；
      // 南框与南端红柱（含包角条）留 ≥ 0.13m 花岗岩 / 白墙呼吸缝，两框间距 0.25m
      const pw = DRINKS_POSTER_SIZE_M.widthM
      const ph = DRINKS_POSTER_SIZE_M.heightM
      const frameM = 0.06
      const posterY = 1.62
      const boxFaceX = wallFaceX + 0.05
      brand.westPosters.slice(0, 2).forEach((poster, idx) => {
        const pz = idx === 0 ? -3.24 : -1.52
        const fMinZ = pz - pw / 2 - frameM
        const fMaxZ = pz + pw / 2 + frameM
        boxMM(base, 'brandRed', wallFaceX, boxFaceX, posterY - ph / 2 - frameM, posterY + ph / 2 + frameM, fMinZ, fMaxZ)
        boxMM(base, 'white', boxFaceX, boxFaceX + 0.004, posterY - ph / 2 - 0.012, posterY + ph / 2 + 0.012, pz - pw / 2 - 0.012, pz + pw / 2 + 0.012)
        texPlane(base, mats.posterMat, mats.atlases.poster.rects[poster.id], pw, ph, boxFaceX + 0.007, posterY, pz, Math.PI / 2)
        westPosterFrames.push(Object.freeze({ minX: wallFaceX, maxX: boxFaceX, minZ: fMinZ, maxZ: fMaxZ }))
      })
      if (westPosterFrames.length > 0) {
        const lbMinZ = Math.min(...westPosterFrames.map(f => f.minZ)) - 0.01
        const lbMaxZ = Math.max(...westPosterFrames.map(f => f.maxZ)) + 0.01
        addCol(wallFaceX - 0.02, boxFaceX + 0.01, lbMinZ, lbMaxZ, 'facade:west-lightbox')
      }
    }

    // 北立面：深红背板体块（三级）+ 发光字面（一级）+ 白顶压条 + 霓虹顶线 + 白色檐底 + 密集暖白筒灯（二级）
    const northMinX = -halfW
    const northMaxX = halfW + 0.26
    plainBox(upper, mats.fasciaBackMat, northMinX, northMaxX, fasciaBotY, fasciaTopY, zFront - 0.04, fasciaFrontZ)
    texPlane(upper, mats.fasciaSignMat, mats.atlases.fascia.rects.north, northSignW, signH, (northSignMinX + northSignMaxX) / 2, fasciaBotY + fasciaH / 2, fasciaFrontZ + 0.003)
    boxMM(upper, 'white', northMinX, northMaxX + 0.02, fasciaTopY, facadeTopY, zFront - 0.04, fasciaFrontZ + 0.02)
    glowBox(upper, northMinX + 0.02, northMaxX - 0.02, fasciaTopY - 0.03, fasciaTopY - 0.008, fasciaFrontZ, fasciaFrontZ + 0.012)
    boxMM(upper, 'soffitWhite', northMinX, northMaxX, fasciaBotY - 0.025, fasciaBotY, zFront - 0.04, fasciaFrontZ)
    // 檐底嵌入式暖白筒灯（间距 ≈0.87m，14 盏）：暗金属薄灯圈外露 6mm + 凸面暖白灯珠（底面 2.757m，仍高于 2.75m 门头）。
    // 灯排前移至 z = zFront + 0.24（距门头前沿仅 12cm），首盏 x 与西排同列对齐转角
    const soffitY = fasciaBotY - 0.025
    const northLampZ = zFront + 0.24
    const westLampX = halfW + 0.18 // 距西门头前沿 8cm
    downlightPitchM = downlightRow(westLampX, -halfW + 0.3, 0.85, x => recessedLamp(upper, x, soffitY, northLampZ))

    // 西立面（正阳步行街）转角延伸
    const westMinX = halfW - 0.04
    const westMaxX = halfW + 0.26
    plainBox(upper, mats.fasciaBackMat, westMinX, westMaxX, fasciaBotY, fasciaTopY, zBack - 0.02, zFront - 0.04)
    texPlane(
      upper,
      mats.fasciaSignMat,
      mats.atlases.fascia.rects.west,
      westSignW,
      signH,
      westMaxX + 0.003,
      fasciaBotY + fasciaH / 2,
      (westSignMinZ + westSignMaxZ) / 2,
      Math.PI / 2,
    )
    boxMM(upper, 'white', westMinX - 0.02, westMaxX + 0.02, fasciaTopY, facadeTopY, zBack - 0.02, zFront - 0.04)
    glowBox(upper, westMaxX, westMaxX + 0.012, fasciaTopY - 0.03, fasciaTopY - 0.008, zBack + 0.02, fasciaFrontZ - 0.02)
    boxMM(upper, 'soffitWhite', westMinX, westMaxX, fasciaBotY - 0.025, fasciaBotY, zBack - 0.02, zFront - 0.04)
    // 西排 9 盏（北 + 西共 23 盏）：首盏距转角北排一个间距；末盏灯圈距南端红柱北沿 ≥ 8cm，零穿模
    downlightRow(northLampZ - 0.85, westEndPillarMaxZ + 0.16, 0.85, z => recessedLamp(upper, westLampX, soffitY, z), 9)
  } else {
    // 候选点位 A（正阳路）：平铺沿街大开间 + 横向条招 + 红白条纹遮阳篷 + 侧挑刀旗
    const HParapet = facadeTopY
    boxMM(base, 'wallWhite', glassRightMax, halfW, 0, H1, zFront - 0.15, zFront + 0.23)
    boxMM(base, 'wallWhite', -halfW, -halfW + 0.32, 0, H1, zFront - 0.15, zFront + 0.23)
    addCol(glassRightMax, halfW, zFront - 0.15, zFront + 0.25, 'facade:east-stone-pier')
    // 红白条纹遮阳篷
    const stripes = 12
    const awW = W - 0.6
    for (let i = 0; i < stripes; i++) {
      const sx = -awW / 2 + (awW / stripes) * (i + 0.5)
      box(upper, i % 2 === 0 ? 'brandRed' : 'cream', awW / stripes, 0.09, 0.96, sx, 2.86, zFront + 0.46, 0, 0.18)
    }
    boxMM(upper, 'alumRed', -awW / 2, awW / 2, 2.9, 2.97, zFront - 0.02, zFront + 0.1)
    // 侧挑双面刀旗
    box(base, 'brandRed', 0.56, 2.05, 0.16, halfW + 0.34, 3.1, zFront + 0.06)
    texPlane(base, mats.decalMat, mats.atlases.decal.rects.blade_sign, 0.46, 1.85, halfW + 0.34, 3.1, zFront + 0.145)
    texPlane(base, mats.decalMat, mats.atlases.decal.rects.blade_sign, 0.46, 1.85, halfW + 0.34, 3.1, zFront - 0.025, Math.PI)
    // 女儿墙 + 屋面 + 横向门头
    boxMM(upper, 'wallWhite', -halfW, halfW, H1, HParapet, zBack - wallT / 2, zBack + wallT / 2)
    boxMM(upper, 'wallWhite', -halfW - wallT / 2, -halfW + wallT / 2, H1, HParapet, zBack, zFront)
    boxMM(upper, 'wallWhite', halfW - wallT / 2, halfW + wallT / 2, H1, HParapet, zBack, zFront)
    box(upper, 'ceilingWhite', W + 0.22, 0.16, zDepthIn + 0.28, 0, HParapet + 0.06, zCenterIn + 0.04)
    plainBox(upper, mats.fasciaBackMat, -halfW + 0.05, halfW - 0.05, fasciaBotY, fasciaTopY, zFront - 0.07, zFront + 0.23)
    texPlane(upper, mats.fasciaSignMat, mats.atlases.fascia.rects.north, northSignW, signH, 0, fasciaBotY + fasciaH / 2, zFront + 0.233)
    box(upper, 'cream', W + 0.16, 0.14, 0.36, 0, HParapet + 0.04, zFront + 0.1)
  }

  // ─── 6. 前厅吧台：米白台身 + 正红线描暗纹 + 金属收边 + 石英台面 0.96 + 暖白踢脚灯（零递杯挡板）───
  const fc = DRINKS_SHOP_ANCHORS.frontCounter
  const frontTop = DRINKS_BAR_STATION_CONTRACT.frontCounterHeightM // 0.96
  boxMM(base, 'counterWhite', fc.minX, fc.maxX, 0.12, frontTop - 0.06, fc.minZ, fc.maxZ)
  boxMM(base, 'kickShadow', fc.minX + 0.02, fc.maxX - 0.02, 0, 0.12, fc.minZ, fc.maxZ - 0.08)
  // 暖白踢脚灯带 #FFE2A3（lamp 档，y 0.05~0.11）：嵌在内凹踢脚立面上，台身底沿遮挡灯珠直射
  plainBox(base, mats.ceilingLampMat, fc.minX + 0.05, fc.maxX - 0.05, 0.05, 0.11, fc.maxZ - 0.08, fc.maxZ - 0.068)
  // 地坪柔和洗光（y = 0.006，加色混合 + 不写深度；v=0 贴台脚最亮，向客区与两端渐隐）
  {
    const spillD = 0.62
    const spill = new THREE.PlaneGeometry(fc.maxX - fc.minX - 0.02, spillD)
    const uv = spill.getAttribute('uv') as THREE.BufferAttribute
    for (let i = 0; i < uv.count; i++) uv.setY(i, 1 - uv.getY(i))
    spill.applyMatrix4(trs((fc.minX + fc.maxX) / 2, 0.006, fc.maxZ - 0.07 + spillD / 2, -Math.PI / 2))
    base.push(spill, mats.kickSpillMat)
  }
  texPlane(base, mats.decalMat, mats.atlases.decal.rects.counter_front, fc.maxX - fc.minX - 0.1, 0.66, (fc.minX + fc.maxX) / 2, 0.51, fc.maxZ + 0.003)
  boxMM(base, 'brushedSteel', fc.minX - 0.02, fc.maxX + 0.02, frontTop - 0.1, frontTop - 0.06, fc.maxZ, fc.maxZ + 0.02)
  boxMM(base, 'brandRed', fc.minX - 0.02, fc.minX + 0.02, 0.12, frontTop - 0.06, fc.minZ, fc.maxZ + 0.01)
  boxMM(base, 'brandRed', fc.maxX - 0.02, fc.maxX + 0.02, 0.12, frontTop - 0.06, fc.minZ, fc.maxZ + 0.01)
  boxMM(base, 'quartzTop', fc.minX - 0.04, fc.maxX + 0.04, frontTop - 0.06, frontTop, fc.minZ - 0.03, fc.maxZ + 0.03)
  addCol(fc.minX, fc.maxX, fc.minZ, fc.maxZ, 'counter:front')

  // ─── 7. 浅原木 + 正红双层跌级弧形吊楣（底 2.88m）+ 菜单大屏（底 2.40m）+ 分栏叫号屏 + 点餐/取餐发光字 ───
  const soffitBottomY = 2.88
  const menuBottomY = 2.4
  const soffitMinX = fc.minX - 0.05
  const soffitMaxX = fc.maxX + 0.05
  const upperTier = arcSlab(soffitMinX, soffitMaxX, fc.minZ - 0.11, fc.maxZ + 0.08, 0.16, 3.03, H1)
  solidGeo(upper, 'lightWood', upperTier.geo, new THREE.Matrix4())
  const lowerTier = arcSlab(soffitMinX + 0.1, soffitMaxX - 0.1, fc.minZ - 0.07, fc.maxZ - 0.04, 0.14, soffitBottomY, 3.03)
  solidGeo(upper, 'brandRed', lowerTier.geo, new THREE.Matrix4())
  const orderX = DRINKS_SHOP_WORK_ZONES.orderDesk.cupSlot.x
  const pickupX = DRINKS_SHOP_WORK_ZONES.pickupCounter.cupSlot.x + 0.3
  for (const [id, lx] of [
    ['label_order', orderX],
    ['label_pickup', pickupX],
  ] as const) {
    const yaw = lowerTier.normalYaw(lx)
    const lz = lowerTier.frontZ(lx) + 0.004
    texPlane(upper, mats.menuScreenMat, mats.atlases.menu.rects[id], 1.5, 0.12, lx, (soffitBottomY + 3.03) / 2, lz, yaw)
  }
  const screenZ = (fc.minZ + fc.maxZ) / 2 + 0.02
  for (const [id, sx, sw] of [
    ['menu_main', orderX, 3.4],
    ['call_screen', DRINKS_SHOP_WORK_ZONES.pickupCounter.cupSlot.x + 0.3, 1.3],
  ] as const) {
    // 前：黑色窄边框屏体；后（面向后场）：浅冷银铝背板 + 四周退缩 2.2cm 的 8mm 深灰装饰槽线；顶：对称短金属吊杆 + 法兰盘咬合弧形吊楣
    const screenTop = menuBottomY + 0.42
    boxMM(upper, 'screenBlack', sx - sw / 2 - 0.04, sx + sw / 2 + 0.04, menuBottomY, screenTop, screenZ - 0.035, screenZ)
    const bpMinX = sx - sw / 2 - 0.03
    const bpMaxX = sx + sw / 2 + 0.03
    const bpMinY = menuBottomY + 0.01
    const bpMaxY = screenTop - 0.01
    const bpBackZ = screenZ - 0.06
    boxMM(upper, 'metalPanel', bpMinX, bpMaxX, bpMinY, bpMaxY, bpBackZ, screenZ - 0.035)
    {
      // 槽线：嵌入背板 2mm、外凸 1.5mm（避开共面 Z-fighting），合入 solidMat 零新增 draw call
      const g = 0.022
      const lw = 0.008
      const z0 = bpBackZ - 0.0015
      const z1 = bpBackZ + 0.002
      boxMM(upper, 'charcoal', bpMinX + g, bpMaxX - g, bpMaxY - g - lw, bpMaxY - g, z0, z1)
      boxMM(upper, 'charcoal', bpMinX + g, bpMaxX - g, bpMinY + g, bpMinY + g + lw, z0, z1)
      boxMM(upper, 'charcoal', bpMinX + g, bpMinX + g + lw, bpMinY + g + lw, bpMaxY - g - lw, z0, z1)
      boxMM(upper, 'charcoal', bpMaxX - g - lw, bpMaxX - g, bpMinY + g + lw, bpMaxY - g - lw, z0, z1)
    }
    texPlane(upper, mats.menuScreenMat, mats.atlases.menu.rects[id], sw, 0.4, sx, (menuBottomY + screenTop) / 2, screenZ + 0.003)
    const hangerDX = Math.max(0.2, sw / 2 - 0.25)
    for (const hx of [sx - hangerDX, sx + hangerDX]) {
      cyl(upper, 'brushedSteel', 0.018, 0.018, soffitBottomY - screenTop + 0.03, hx, (screenTop + soffitBottomY + 0.03) / 2, screenZ - 0.03, 6)
      cyl(upper, 'brushedSteel', 0.042, 0.042, 0.012, hx, soffitBottomY - 0.006, screenZ - 0.03, 8)
      boxMM(upper, 'brushedSteel', hx - 0.05, hx + 0.05, screenTop, screenTop + 0.012, screenZ - 0.05, screenZ - 0.01)
    }
  }

  // ─── 8. 后场 0.88m 精准顶面操作台 + 6 工位商用设备矩阵 ───
  const pb = DRINKS_SHOP_ANCHORS.prepBar
  const prepTop = DRINKS_BAR_STATION_CONTRACT.prepBarHeightM // 0.88
  boxMM(base, 'stainless', pb.minX, pb.maxX, 0.1, prepTop - 0.04, pb.minZ, pb.maxZ)
  boxMM(base, 'steelDark', pb.minX + 0.02, pb.maxX - 0.02, 0, 0.1, pb.minZ + 0.04, pb.maxZ - 0.06)
  boxMM(base, 'brushedSteel', pb.minX - 0.03, pb.maxX + 0.03, prepTop - 0.04, prepTop, pb.minZ - 0.03, pb.maxZ + 0.03)
  boxMM(base, 'stainless', pb.minX - 0.03, pb.maxX + 0.03, prepTop, prepTop + 0.22, pb.minZ - 0.03, pb.minZ)
  for (let x = pb.minX + 0.62; x < pb.maxX - 0.2; x += 0.62) {
    boxMM(base, 'steelDark', x - 0.005, x + 0.005, 0.14, prepTop - 0.08, pb.maxZ, pb.maxZ + 0.004)
    boxMM(base, 'brushedSteel', x - 0.2, x - 0.06, prepTop - 0.16, prepTop - 0.14, pb.maxZ, pb.maxZ + 0.02)
  }
  addCol(pb.minX, pb.maxX, pb.minZ, pb.maxZ, 'counter:prep')

  const renderEquipment = (e: DrinksBarEquipment) => {
    const y0 = e.minY
    const cx = (e.minX + e.maxX) / 2
    const cz = (e.minZ + e.maxZ) / 2
    const w = e.maxX - e.minX
    const d = e.maxZ - e.minZ
    switch (e.kind) {
      case 'ice_maker':
        boxMM(base, 'stainless', e.minX, e.maxX, y0, e.maxY - 0.06, e.minZ, e.maxZ - 0.04)
        boxMM(base, 'steelDark', e.minX, e.maxX, e.maxY - 0.06, e.maxY, e.minZ, e.maxZ - 0.04)
        boxMM(base, 'charcoal', e.minX + 0.06, e.maxX - 0.06, y0 + 0.3, y0 + 0.58, e.maxZ - 0.04, e.maxZ - 0.01)
        boxMM(base, 'brushedSteel', e.minX + 0.15, e.maxX - 0.15, y0 + 0.6, y0 + 0.62, e.maxZ - 0.04, e.maxZ)
        boxMM(base, 'steelDark', e.minX + 0.12, e.maxX - 0.12, y0, y0 + 0.03, e.maxZ - 0.04, e.maxZ)
        break
      case 'pearl_warmer': {
        const r = Math.min(w, d) / 2 - 0.01
        cyl(base, 'stainless', r, r * 0.92, 0.26, cx, y0 + 0.13, cz, 16)
        cyl(base, 'steelDark', r * 1.02, r * 1.02, 0.04, cx, y0 + 0.28, cz, 16)
        sph(base, 'black', 0.02, cx, e.maxY - 0.02, cz)
        boxMM(base, 'screenBlack', cx - 0.06, cx + 0.06, y0 + 0.06, y0 + 0.12, e.maxZ - 0.012, e.maxZ)
        break
      }
      case 'gn_topping_well':
      case 'sauce_well': {
        boxMM(base, 'stainless', e.minX, e.maxX, y0, e.maxY - 0.02, e.minZ, e.maxZ)
        const fills: DrinksPaletteSwatchId[] =
          e.kind === 'gn_topping_well' ? ['pearl', 'mango', 'coconut', 'redBean'] : ['chocolate', 'strawberry', 'mango']
        const cellW = (w - 0.04) / fills.length
        fills.forEach((sw, i) => {
          const x0 = e.minX + 0.02 + i * cellW
          boxMM(base, sw, x0 + 0.01, x0 + cellW - 0.01, e.maxY - 0.035, e.maxY - 0.012, e.minZ + 0.03, e.maxZ - 0.03)
        })
        break
      }
      case 'cup_dispenser':
      case 'sundae_cup_stack': {
        const n = e.kind === 'cup_dispenser' ? 3 : 2
        const pitch = w / n
        boxMM(base, 'stainless', e.minX, e.maxX, y0, y0 + 0.02, e.minZ, e.maxZ)
        const r = Math.min(pitch, d) / 2 - 0.02
        const h = e.maxY - y0 - 0.03
        for (let i = 0; i < n; i++) {
          const x = e.minX + pitch * (i + 0.5)
          cyl(base, 'cupPaper', r, r * 0.78, h, x, y0 + 0.02 + h / 2, cz, 10)
          cyl(base, 'brandRed', r * 1.01, r * 1.01, 0.03, x, y0 + 0.02 + h - 0.05, cz, 10)
        }
        break
      }
      case 'fructose_dispenser':
        boxMM(base, 'printerGrey', e.minX, e.maxX, y0 + 0.08, e.maxY, e.minZ, e.maxZ - 0.06)
        boxMM(base, 'stainless', e.minX, e.maxX, y0, y0 + 0.02, e.minZ, e.maxZ)
        boxMM(base, 'screenBlack', cx - 0.09, cx + 0.09, e.maxY - 0.14, e.maxY - 0.05, e.maxZ - 0.062, e.maxZ - 0.05)
        boxMM(base, 'steelDark', cx - 0.12, cx + 0.12, y0 + 0.2, y0 + 0.24, e.maxZ - 0.1, e.maxZ - 0.02)
        break
      case 'tea_barrel_bank': {
        boxMM(base, 'stainless', e.minX, e.maxX, y0, y0 + 0.03, e.minZ, e.maxZ - 0.06)
        const pitch = w / 4
        const r = Math.min(pitch / 2 - 0.02, 0.12)
        const bz = e.minZ + r + 0.01
        for (let i = 0; i < 4; i++) {
          const x = e.minX + pitch * (i + 0.5)
          const bodySw: DrinksPaletteSwatchId = i % 2 === 0 ? 'teaBarrelRed' : 'black'
          const lidSw: DrinksPaletteSwatchId = i % 2 === 0 ? 'lidBlack' : 'teaBarrelRed'
          cyl(base, bodySw, r, r, 0.4, x, y0 + 0.23, bz, 12)
          cyl(base, lidSw, r * 1.03, r * 1.03, 0.05, x, y0 + 0.455, bz, 12)
          sph(base, lidSw, 0.022, x, e.maxY - 0.022, bz)
          boxMM(base, 'brushedSteel', x - 0.02, x + 0.02, y0 + 0.08, y0 + 0.12, bz + r - 0.01, e.maxZ)
        }
        break
      }
      case 'shaker_rack': {
        boxMM(base, 'stainless', e.minX, e.maxX, y0, y0 + 0.04, e.minZ, e.maxZ)
        const h = e.maxY - y0 - 0.06
        for (let row = 0; row < 2; row++) {
          for (let col = 0; col < 3; col++) {
            const x = e.minX + (w / 3) * (col + 0.5)
            const z = e.minZ + (d / 2) * (row + 0.5)
            cyl(base, 'stainless', 0.04, 0.048, h, x, y0 + 0.04 + h / 2, z, 10)
          }
        }
        break
      }
      case 'ingredient_canisters': {
        const lids: DrinksPaletteSwatchId[] = ['mango', 'matcha', 'strawberry', 'chocolate']
        const pitch = w / lids.length
        lids.forEach((lid, i) => {
          const x = e.minX + pitch * (i + 0.5)
          cyl(base, 'white', 0.05, 0.05, 0.2, x, y0 + 0.1, cz, 10)
          cyl(base, lid, 0.053, 0.053, 0.02, x, y0 + 0.21, cz, 10)
        })
        break
      }
      case 'cup_sealer':
        boxMM(base, 'brandRed', e.minX, e.maxX, y0, y0 + 0.12, e.minZ, e.maxZ)
        boxMM(base, 'brandRed', e.minX, e.maxX, y0 + 0.12, y0 + 0.34, e.minZ, e.minZ + 0.2)
        boxMM(base, 'brandRed', e.minX, e.maxX, y0 + 0.34, e.maxY, e.minZ, e.maxZ)
        boxMM(base, 'charcoal', e.minX + 0.02, e.maxX - 0.02, y0 + 0.12, y0 + 0.34, e.minZ + 0.2, e.minZ + 0.22)
        cyl(base, 'steelDark', 0.05, 0.05, 0.04, cx, y0 + 0.14, e.maxZ - 0.16, 14)
        boxMM(base, 'screenBlack', cx - 0.08, cx + 0.08, e.maxY - 0.14, e.maxY - 0.06, e.maxZ - 0.004, e.maxZ)
        break
      case 'label_printer':
        boxMM(base, 'printerGrey', e.minX, e.maxX, y0, e.maxY - 0.04, e.minZ, e.maxZ)
        boxMM(base, 'black', e.minX, e.maxX, e.maxY - 0.04, e.maxY, e.minZ, e.maxZ)
        boxMM(base, 'white', e.minX + 0.03, e.maxX - 0.03, y0 + 0.05, y0 + 0.06, e.maxZ - 0.004, e.maxZ)
        break
      case 'soft_serve_machine': {
        const bodyMaxZ = e.maxZ - 0.08
        boxMM(base, 'steelBright', e.minX, e.maxX, y0 + 0.04, e.maxY - 0.05, e.minZ, bodyMaxZ)
        boxMM(base, 'steelDark', e.minX, e.maxX, y0, y0 + 0.04, e.minZ, e.maxZ)
        for (const hx of [-0.13, 0.13]) cyl(base, 'steelDark', 0.09, 0.09, 0.05, cx + hx, e.maxY - 0.025, e.minZ + 0.2, 16)
        boxMM(base, 'brushedSteel', e.minX + 0.05, e.maxX - 0.05, y0 + 0.28, y0 + 0.5, bodyMaxZ, bodyMaxZ + 0.03)
        boxMM(base, 'screenBlack', cx - 0.1, cx + 0.1, e.maxY - 0.2, e.maxY - 0.12, bodyMaxZ, bodyMaxZ + 0.006)
        boxMM(base, 'brandRed', e.minX - 0.001, e.minX + 0.004, y0 + 0.3, y0 + 0.62, e.minZ + 0.1, bodyMaxZ - 0.1)
        for (const nx of [-0.14, 0, 0.14]) {
          cyl(base, 'stainless', 0.022, 0.016, 0.08, cx + nx, y0 + 0.24, bodyMaxZ + 0.05, 10)
          box(base, 'black', 0.025, 0.16, 0.025, cx + nx, y0 + 0.43, bodyMaxZ + 0.05, 0, -0.5)
        }
        boxMM(base, 'steelDark', e.minX + 0.04, e.maxX - 0.04, y0 + 0.04, y0 + 0.07, bodyMaxZ, e.maxZ)
        break
      }
      case 'cone_rack': {
        boxMM(base, 'brushedSteel', e.minX, e.maxX, y0, y0 + 0.03, e.minZ, e.maxZ)
        boxMM(base, 'brushedSteel', e.minX, e.maxX, y0 + 0.11, y0 + 0.125, e.minZ, e.maxZ)
        for (const [px, pz] of [
          [e.minX + 0.02, e.minZ + 0.02],
          [e.maxX - 0.02, e.minZ + 0.02],
          [e.minX + 0.02, e.maxZ - 0.02],
          [e.maxX - 0.02, e.maxZ - 0.02],
        ] as const) {
          boxMM(base, 'brushedSteel', px - 0.008, px + 0.008, y0 + 0.03, y0 + 0.11, pz - 0.008, pz + 0.008)
        }
        for (let row = 0; row < 2; row++) {
          for (let col = 0; col < 3; col++) {
            const x = e.minX + (w / 3) * (col + 0.5)
            const z = e.minZ + (d / 2) * (row + 0.5)
            cyl(base, 'cone', 0.036, 0.008, 0.16, x, y0 + 0.11, z, 10)
          }
        }
        break
      }
      case 'pos_terminal': {
        // 深炭灰机身 #2d333c + 斜置屏框；店员侧（-Z）亮屏点单 UI，顾客侧（+Z）小副屏
        boxMM(base, 'posBody', cx - 0.11, cx + 0.11, y0, y0 + 0.018, cz - 0.09, cz + 0.07)
        boxMM(base, 'posBody', cx - 0.045, cx + 0.045, y0 + 0.018, y0 + 0.12, cz - 0.035, cz + 0.035)
        const screenY = y0 + 0.21
        box(base, 'posBody', w - 0.04, 0.21, 0.02, cx, screenY, cz, 0, 0.35)
        const uiW = Math.min(0.26, w - 0.07)
        const uiH = uiW * (0.17 / 0.26)
        // 屏框半厚 0.01 + 1.5mm 防 Z-fighting；法线 n = (0, ±sin0.35, ∓cos0.35)，屏面内上方向 up = (0, cos0.35, sin0.35)
        const off = 0.0115
        const sn = Math.sin(0.35)
        const cs = Math.cos(0.35)
        texPlane(base, mats.menuScreenMat, mats.atlases.menu.rects.pos_ui, uiW, uiH, cx, screenY + sn * off, cz - cs * off, Math.PI, -0.35)
        const upD = 0.03
        texPlane(base, mats.menuScreenMat, mats.atlases.menu.rects.pos_ui, uiW * 0.62, uiH * 0.62, cx, screenY - sn * off + cs * upD, cz + cs * off + sn * upD, 0, 0.35)
        break
      }
      case 'receipt_printer':
        // 白色机身 + 正红翻盖 + 出纸口与小票
        boxMM(base, 'printerWhite', e.minX, e.maxX, y0, e.maxY - 0.03, e.minZ, e.maxZ)
        boxMM(base, 'brandRed', e.minX + 0.004, e.maxX - 0.004, e.maxY - 0.03, e.maxY, e.minZ + 0.01, e.maxZ - 0.045)
        boxMM(base, 'charcoal', e.minX + 0.02, e.maxX - 0.02, e.maxY - 0.03, e.maxY - 0.022, e.maxZ - 0.04, e.maxZ - 0.012)
        boxMM(base, 'white', e.minX + 0.03, e.maxX - 0.03, e.maxY - 0.1, e.maxY - 0.024, e.maxZ + 0.001, e.maxZ + 0.003)
        boxMM(base, 'charcoal', e.minX + 0.03, e.maxX - 0.03, y0 + 0.03, y0 + 0.036, e.maxZ, e.maxZ + 0.002)
        break
      case 'qr_stand':
        boxMM(base, 'black', e.minX, e.maxX, y0, y0 + 0.02, e.minZ, e.maxZ)
        boxMM(base, 'white', e.minX + 0.005, e.maxX - 0.005, y0 + 0.02, e.maxY, cz - 0.005, cz + 0.005)
        break
      case 'pickup_sign':
        boxMM(base, 'black', e.minX, e.maxX, y0, y0 + 0.02, e.minZ, e.maxZ)
        boxMM(base, 'brandRed', e.minX, e.maxX, y0 + 0.02, e.maxY, cz - 0.01, cz + 0.01)
        boxMM(base, 'white', e.minX + 0.03, e.maxX - 0.03, e.maxY - 0.14, e.maxY - 0.08, cz + 0.01, cz + 0.013)
        break
      case 'double_door_freezer': {
        // 明亮拉丝不锈钢 #cbd3dc 柜体 + 顶部眉板绿白温显 + 双门中缝 + 黑色立式拉手（带支脚）
        const bodyMaxZ = e.maxZ - 0.03
        boxMM(base, 'steelBright', e.minX, e.maxX, e.minY + 0.1, e.maxY - 0.12, e.minZ, bodyMaxZ)
        boxMM(base, 'charcoal', e.minX, e.maxX, e.minY, e.minY + 0.1, e.minZ, bodyMaxZ - 0.02)
        boxMM(base, 'steelBright', e.minX, e.maxX, e.maxY - 0.12, e.maxY, e.minZ, bodyMaxZ + 0.006)
        boxMM(base, 'steelDark', e.minX, e.maxX, e.maxY - 0.126, e.maxY - 0.118, bodyMaxZ, bodyMaxZ + 0.008)
        boxMM(base, 'screenBlack', cx - 0.095, cx + 0.095, e.maxY - 0.095, e.maxY - 0.035, bodyMaxZ + 0.006, bodyMaxZ + 0.01)
        texPlane(base, mats.menuScreenMat, mats.atlases.menu.rects.temp_display, 0.16, 0.05, cx, e.maxY - 0.065, bodyMaxZ + 0.0115)
        boxMM(base, 'black', cx - 0.004, cx + 0.004, e.minY + 0.1, e.maxY - 0.12, bodyMaxZ, bodyMaxZ + 0.004)
        for (const hx of [cx - 0.07, cx + 0.07]) {
          boxMM(base, 'black', hx - 0.011, hx + 0.011, 0.85, 1.45, bodyMaxZ + 0.016, e.maxZ)
          for (const hy of [0.88, 1.42]) boxMM(base, 'black', hx - 0.008, hx + 0.008, hy - 0.012, hy + 0.012, bodyMaxZ, bodyMaxZ + 0.016)
        }
        addCol(e.minX, e.maxX, e.minZ, e.maxZ, 'equipment:freezer')
        break
      }
    }
  }
  for (const e of DRINKS_BAR_STATION_CONTRACT.equipment) renderEquipment(e)

  // 后墙分区牌 + 东墙 SOP 公示栏
  const zoneSigns: Array<[string, number]> = [
    ['zone_topping', DRINKS_SHOP_WORK_ZONES.toppingStation.cupSlot.x],
    ['zone_tea', DRINKS_SHOP_WORK_ZONES.teaMilkStation.cupSlot.x],
    ['zone_shaker', DRINKS_SHOP_WORK_ZONES.shakeStation.cupSlot.x],
    ['zone_icecream', DRINKS_SHOP_WORK_ZONES.iceCreamStation.cupSlot.x],
  ]
  // 分区牌整体上移至 y 2.28~2.62（避开 1.55m 工作灯条 / 1.62m 红腰线与台面设备）
  for (const [id, zx] of zoneSigns) {
    texPlane(base, mats.decalMat, mats.atlases.decal.rects[id], DRINKS_ZONE_SIGN_SIZE_M.widthM, DRINKS_ZONE_SIGN_SIZE_M.heightM, zx, 2.45, tileFaceZ + 0.003)
  }
  texPlane(base, mats.decalMat, mats.atlases.decal.rects.sop_board, 0.9, 0.62, -halfW + inner + 0.004, 1.6, -2.0, Math.PI / 2)

  // 后场仓储货架（避开 storagePos）
  {
    const sx = layout.storagePos.x - 0.55
    const sz = layout.storagePos.z
    boxMM(base, 'stainless', sx - 0.41, sx + 0.41, 0, 1.75, sz - 0.57, sz + 0.07)
    boxMM(base, 'crate', sx - 0.33, sx + 0.33, 0.09, 0.51, sz + 0.13, sz + 0.59)
    boxMM(base, 'crate', sx - 0.31, sx + 0.31, 0.53, 0.91, sz + 0.15, sz + 0.57)
    addCol(sx - 0.44, sx + 0.44, sz - 0.58, sz + 0.62, 'storage:crates')
  }

  // ─── 9. 客席桌椅 ───
  const seatH = bp.dining_seat_height.valueM
  for (const seat of layout.seats) {
    box(base, seat.zone === 'patio' ? 'chairWood' : 'chairRed', 0.42, 0.06, 0.42, seat.x, seatH, seat.z, seat.yaw)
    boxMM(base, 'steelDark', seat.x - 0.18, seat.x - 0.13, 0, seatH - 0.03, seat.z - 0.18, seat.z - 0.13)
    boxMM(base, 'steelDark', seat.x + 0.13, seat.x + 0.18, 0, seatH - 0.03, seat.z + 0.13, seat.z + 0.18)
    boxMM(base, 'steelDark', seat.x - 0.18, seat.x - 0.13, 0, seatH - 0.03, seat.z + 0.13, seat.z + 0.18)
    boxMM(base, 'steelDark', seat.x + 0.13, seat.x + 0.18, 0, seatH - 0.03, seat.z - 0.18, seat.z - 0.13)
    // 椅背减薄至 3.5cm 并内收 5mm：西窗座位椅背外沿离窗框多留 ≈1.3cm 呼吸感（座位锚点坐标不变）
    const bx = seat.x - Math.sin(seat.yaw) * 0.175
    const bz = seat.z - Math.cos(seat.yaw) * 0.175
    box(base, seat.zone === 'patio' ? 'chairWood' : 'chairRed', 0.38, 0.36, 0.035, bx, seatH + 0.2, bz, seat.yaw)
  }
  const addCafeTable = (tx: number, tz: number, w: number, d: number, parasol = false) => {
    box(base, 'tableTop', w, 0.05, d, tx, 0.74, tz)
    cyl(base, 'steelDark', 0.04, 0.04, 0.72, tx, 0.36, tz, 8)
    cyl(base, 'steelDark', 0.2, 0.22, 0.03, tx, 0.015, tz, 10)
    addCol(tx - w * 0.5, tx + w * 0.5, tz - d * 0.5, tz + d * 0.5, `table:${tx.toFixed(1)},${tz.toFixed(1)}`)
    if (parasol) {
      cyl(base, 'stainless', 0.025, 0.025, 2.35, tx, 1.9, tz, 8)
      cyl(upper, 'brandRedMatte', 0.06, 0.88, 0.3, tx, 2.95, tz, 12)
    }
  }
  // 东侧客席桌北移至 (-4.20, 1.68)，在吧台前留出 1.45m 宽无遮挡直线走廊直通员工门
  addCafeTable(-4.2, 1.68, 0.48, 0.72)
  addCafeTable(4.22, 0.45, 0.42, 0.42)
  addCafeTable(4.22, 1.45, 0.42, 0.42)
  addCafeTable(4.22, 2.35, 0.42, 0.42)

  // ─── 10. 玻璃钢站姿立像（王城：室内东窗角冠顶 2.12m，3/4 朝向北窗路人与门洞；正阳：门前打卡）───
  const statueParts = buildMascotStatueParts(brand.mascot.crownPoints)
  const sb = partsBounds(statueParts)
  const statueCrown = isWang ? brand.mascot.statueCrownTopM : bp.mascot_showcase_height.valueM
  // 按冠顶（非包络顶）缩放：落地权杖旋顶略高于冠顶
  const statueScale = statueCrown / SCULPT_STATUE_CROWN_TOP
  let statuePos = { x: -5.25, z: 3.02, yaw: 0.28 }
  if (isWang) {
    // 王城：yaw 0.55 微笑 3/4 朝向北窗路人与门洞；按旋转缩放后的真实外包络贴靠东墙（minX = −5.57）与北玻璃
    // （maxZ = 2.71）自动落位 —— 底盘外径 0.57m 恰夹在东墙与 seat_in_3 椅面（x ≥ −4.41）之间、北侧让开 seat_in_1 椅角，
    // 中心 x ≈ −5.00 已是可行域最东偏右位（北玻璃竖框 x = −4.75 由此落在大头一侧而非正中）；
    // 权杖握在左手（室内侧，杖头高于桌面 0.6m+），包络 maxX ≈ −4.35、minZ ≈ 1.61，远离 seat_in_3 与吧台前员工通道
    const yaw = 0.55
    const c = Math.cos(yaw)
    const s = Math.sin(yaw)
    let dxMin = Infinity
    let dzMax = -Infinity
    for (const p of statueParts) {
      const pos = p.geo.getAttribute('position')
      for (let i = 0; i < pos.count; i++) {
        const x = pos.getX(i)
        const z = pos.getZ(i)
        dxMin = Math.min(dxMin, (x * c + z * s) * statueScale)
        dzMax = Math.max(dzMax, (z * c - x * s) * statueScale)
      }
    }
    statuePos = { x: -5.57 - dxMin, z: 2.71 - dzMax, yaw }
  }
  const statueRadius = Math.max(-sb.min.x, sb.max.x, -sb.min.z, sb.max.z, SCULPT_STATUE_PEDESTAL_R) * statueScale
  const pedestalR = (SCULPT_STATUE_PEDESTAL_R + 0.024) * statueScale
  const statueBounds = emitMascot(base, statueParts, trs(statuePos.x, 0, statuePos.z, 0, statuePos.yaw, 0, statueScale, statueScale, statueScale))
  // 夜景雕塑定向明暗：主光自正前上方偏左手（室内 / 门洞）侧打来（shop-local 物体空间；随 yaw 0.55 同步转向）
  aimDrinksSculptKey(
    mats.statueMat,
    0.8 * Math.sin(statuePos.yaw) + 0.25 * Math.cos(statuePos.yaw),
    0.62,
    0.8 * Math.cos(statuePos.yaw) - 0.25 * Math.sin(statuePos.yaw),
  )
  addCol(statuePos.x - pedestalR - 0.02, statuePos.x + pedestalR + 0.02, statuePos.z - pedestalR - 0.02, statuePos.z + pedestalR + 0.02, 'decor:mascot-statue')
  if (!isWang) {
    addCafeTable(-3.3, 4.28, 1.36, 0.56, true)
    addCafeTable(3.1, 4.28, 1.3, 0.56, true)
  }

  // ─── 11. 西北转角雨棚顶 3D 大头招牌（王城：独立子组，不随 cutaway 收起；零灯光，夜景经 hero* 自发光分档）───
  const heroGroup = new THREE.Group()
  heroGroup.name = `drinks.shop.${candidate}.hero-sign`
  const heroBatch = new BatchCollector(`drinks.shop.${candidate}.hero-sign`)
  let heroDraft: Omit<DrinksHeroMascotSignSpec, 'bounds'> | null = null
  let heroSeatY = 0
  if (isWang) {
    const hs = brand.mascot.heroSign
    const canopyTopY =
      typeof options.hostCanopyTopY === 'number' && Number.isFinite(options.hostCanopyTopY)
        ? options.hostCanopyTopY
        : DRINKS_HOST_CANOPY_TOP_Y
    const yaw = Math.PI / 4
    const fx = Math.sin(yaw)
    const fz = Math.cos(yaw)
    const cx = HOST_2F_CORNER.x
    const cz = HOST_2F_CORNER.z
    const freezeBox = (b: THREE.Box3): DrinksBox3DSpec =>
      Object.freeze({ minX: b.min.x, maxX: b.max.x, minY: b.min.y, maxY: b.max.y, minZ: b.min.z, maxZ: b.max.z })
    const unionBox = (...boxes: DrinksBox3DSpec[]): DrinksBox3DSpec =>
      Object.freeze({
        minX: Math.min(...boxes.map(b => b.minX)),
        maxX: Math.max(...boxes.map(b => b.maxX)),
        minY: Math.min(...boxes.map(b => b.minY)),
        maxY: Math.max(...boxes.map(b => b.maxY)),
        minZ: Math.min(...boxes.map(b => b.minZ)),
        maxZ: Math.max(...boxes.map(b => b.maxZ)),
      })

    // 裙台 / 背板底面沉入雨棚顶面 8cm（檐底在其下 ≈0.48m，地形 ±6cm 仍坐实），红裙台露出 ≈0.48m
    heroSeatY = canopyTopY - DRINKS_HERO_SIGN_SEAT_DEPTH_M
    const skirtTopY = heroSeatY + SCULPT_HERO_SKIRT_TOP_M
    const gap = 0.005
    const wingT = 0.06
    const wingFront = gap + wingT
    // 两翼收至 1.10m：止于 2F 转角柱 / 首格窗框前，不再半截切窗
    const wingLen = 1.1
    // 背板顶沿：转角处最高（V 形门楣托住大头），向两翼外端渐低
    const wingTopCorner = 2.42
    const wingTopEnd = 1.86
    const wingTopAt = (s: number): number =>
      heroSeatY + wingTopCorner - (wingTopCorner - wingTopEnd) * Math.pow(Math.min(1, Math.max(0, s) / wingLen), 1.6)
    const outX = HOST_CANOPY_EDGE.x - 0.055
    const outZ = HOST_CANOPY_EDGE.z - 0.055
    const rc = 0.32
    const acx = outX - rc
    const acz = outZ - rc

    // ① L 形圆角红裙台：内沿贴 2F 北 / 西立面（留 5mm 防闪烁），外沿收进雨棚外沿 5.5cm，两臂与背板两翼等长
    const skirtShape = new THREE.Shape()
    skirtShape.moveTo(cx + gap, -(cz - wingLen))
    skirtShape.lineTo(outX, -(cz - wingLen))
    for (let i = 0; i <= 8; i++) {
      const a = (i / 8) * (Math.PI / 2)
      skirtShape.lineTo(acx + rc * Math.cos(a), -(acz + rc * Math.sin(a)))
    }
    skirtShape.lineTo(cx - wingLen, -outZ)
    skirtShape.lineTo(cx - wingLen, -(cz + gap))
    skirtShape.lineTo(cx + gap, -(cz + gap))
    skirtShape.closePath()
    const skirtGeo = new THREE.ExtrudeGeometry(skirtShape, { depth: skirtTopY - heroSeatY, bevelEnabled: false, curveSegments: 1 })
    skirtGeo.rotateX(-Math.PI / 2)
    skirtGeo.translate(0, heroSeatY, 0)
    skirtGeo.computeBoundingBox()
    const plinthBounds = freezeBox(skirtGeo.boundingBox!)
    heroBatch.push(skirtGeo, mats.heroBackboardMat)

    // ② 转角红背板两翼：后表面贴 2F 西（x = C.x）/ 北（z = C.z）立面留 5mm，厚 6cm；Shape 平面 (s 沿立面, y)，
    //    A 翼基 (−Z, +Y, +X)、B 翼取镜像 Shape 配单位基（两者行列式均 +1，缠绕不翻）
    const wingShape = (s0: number, mirror: number): THREE.Shape => {
      const sh = new THREE.Shape()
      sh.moveTo(mirror * s0, 0)
      sh.lineTo(mirror * wingLen, 0)
      for (let i = 0; i <= 10; i++) {
        const s = wingLen * (1 - i / 10)
        sh.lineTo(mirror * s, wingTopAt(s) - heroSeatY)
      }
      sh.lineTo(mirror * s0, wingTopAt(0) - heroSeatY)
      sh.closePath()
      return sh
    }
    const wingGeo = (s0: number, mirror: number, basis: THREE.Matrix4): THREE.BufferGeometry => {
      const g = new THREE.ExtrudeGeometry(wingShape(s0, mirror), { depth: wingT, bevelEnabled: false, curveSegments: 1 })
      g.applyMatrix4(basis)
      return g
    }
    const basisA = (x: number, y: number, z: number): THREE.Matrix4 =>
      new THREE.Matrix4().makeBasis(new THREE.Vector3(0, 0, -1), UP, new THREE.Vector3(1, 0, 0)).setPosition(x, y, z)
    heroBatch.push(wingGeo(-wingFront, 1, basisA(cx + gap, heroSeatY, cz)), mats.heroBackboardMat)
    heroBatch.push(wingGeo(-gap, -1, new THREE.Matrix4().makeTranslation(cx, heroSeatY, cz + gap)), mats.heroBackboardMat)

    // ③ 白 LED 描边：背板外露沿（A 翼端沿 → 顶沿 → 转角 → B 翼顶沿 → 端沿，一笔连续）+ 裙台外顶沿
    const ledR = 0.02
    const xA = cx + wingFront
    const zB = cz + wingFront
    const ledPath: THREE.Vector3[] = []
    for (let i = 0; i <= 2; i++) ledPath.push(new THREE.Vector3(xA, skirtTopY + ((wingTopAt(wingLen) - skirtTopY) * i) / 2, cz - wingLen))
    for (let i = 1; i <= 10; i++) {
      const s = wingLen * (1 - i / 10)
      ledPath.push(new THREE.Vector3(xA, wingTopAt(s), cz - s))
    }
    ledPath.push(new THREE.Vector3(xA, wingTopAt(0), zB))
    for (let i = 0; i <= 10; i++) {
      const s = (wingLen * i) / 10
      ledPath.push(new THREE.Vector3(cx - s, wingTopAt(s), zB))
    }
    for (let i = 1; i <= 2; i++) {
      ledPath.push(new THREE.Vector3(cx - wingLen, wingTopAt(wingLen) + ((skirtTopY - wingTopAt(wingLen)) * i) / 2, zB))
    }
    heroBatch.push(sculptTube(ledPath, () => ledR, { radial: 5, capStart: true, capEnd: true, capRings: 2 }), mats.heroRingMat)
    const skirtLed: THREE.Vector3[] = [new THREE.Vector3(outX, skirtTopY, cz - wingLen)]
    for (let i = 0; i <= 8; i++) {
      const a = (i / 8) * (Math.PI / 2)
      skirtLed.push(new THREE.Vector3(acx + rc * Math.cos(a), skirtTopY, acz + rc * Math.sin(a)))
    }
    skirtLed.push(new THREE.Vector3(cx - wingLen, skirtTopY, outZ))
    heroBatch.push(sculptTube(skirtLed, () => 0.022, { radial: 6, capStart: true, capEnd: true, capRings: 2 }), mats.heroRingMat)

    // ④ 3D 白雪花（6 主辐 + 每辐 V 形枝杈），浮贴背板前表面：宽半身挡住两翼内段，雪花只落在两翼外段（s ≥ 0.6）
    //    侧向露出区 —— 西翼一大一小错落，北翼一大（让开北臂上的落地权杖）
    const flakeD = 0.04
    const snowflake = (R: number, frame: THREE.Matrix4): void => {
      const bar = (len: number, w: number, ang: number, ox: number, oy: number): void => {
        const g = new THREE.BoxGeometry(len, w, flakeD)
        g.applyMatrix4(new THREE.Matrix4().makeRotationZ(ang).setPosition(ox, oy, 0))
        g.applyMatrix4(frame)
        heroBatch.push(g, mats.heroRingMat)
      }
      for (let k = 0; k < 3; k++) bar(2 * R, 0.13 * R, (k * Math.PI) / 3, 0, 0)
      for (let k = 0; k < 6; k++) {
        const a = (k * Math.PI) / 3
        for (const side of [-1, 1]) {
          const b = a + side * 0.85
          bar(0.4 * R, 0.1 * R, b, Math.cos(a) * 0.58 * R + Math.cos(b) * 0.2 * R, Math.sin(a) * 0.58 * R + Math.sin(b) * 0.2 * R)
        }
      }
    }
    const flakes: ReadonlyArray<readonly [number, THREE.Matrix4]> = [
      [0.21, basisA(xA + flakeD / 2, heroSeatY + 1.42, cz - 0.86)],
      [0.12, basisA(xA + flakeD / 2, heroSeatY + 1.86, cz - 0.7)],
      [0.21, new THREE.Matrix4().makeTranslation(cx - 0.78, heroSeatY + 1.45, zB + flakeD / 2)],
    ]
    for (const [R, m] of flakes) snowflake(R, m)

    // ⑤ 半身雕塑（局部原点 = 身体中轴 × 裙台底面，面向 +Z）：中轴落在转角对角线上，身体下沿埋入裙台；
    //    对角偏移按构造求得 —— 全部顶点满足 d + w + |u| ≥ (gap + 厚)·√2 + 2cm（u/w = 局部 X/Z），即距背板前表面 ≥ 1.4cm；
    //    落地权杖杆底金圆座（半径 0.10–0.11m）落在裙台北臂中外段：距北臂端 ≥ 2cm、距裙台外沿 LED 管 ≥ 1.5cm
    const sculpt = buildHeroSculpture(hs.headWidthM, brand.mascot.crownPoints, {
      clearM: wingFront * Math.SQRT2 + 0.02,
      scepterFootDx: -(wingLen - 0.13),
      scepterFootDz: outZ - cz - 0.145,
    })
    const diag = sculpt.cornerOffsetM
    const sculptFrame = trs(cx + fx * diag, heroSeatY, cz + fz * diag, 0, yaw, 0)
    const headBounds = emitMascot(heroBatch, sculpt.headParts, sculptFrame, mats.heroHeadMat)
    const bodyBounds = emitMascot(heroBatch, sculpt.bodyParts, sculptFrame, mats.heroHeadMat)
    const scepterBounds = emitMascot(heroBatch, sculpt.scepterParts, sculptFrame, mats.heroHeadMat)
    const headCenter = sculpt.headCenter.clone().applyMatrix4(sculptFrame)
    // 「泛光」主光方向（shop-local）：正面偏上，略偏雕塑左手侧（观众右）
    aimDrinksSculptKey(mats.heroHeadMat, fx * 0.8 + Math.cos(yaw) * 0.15, 0.6, fz * 0.8 - Math.sin(yaw) * 0.15)
    const topY = Math.max(headBounds.maxY, scepterBounds.maxY)

    heroDraft = {
      x: headCenter.x,
      z: headCenter.z,
      yaw,
      headCenterY: headCenter.y,
      headWidthM: sculpt.headWidthM,
      headHeightM: sculpt.headHeightM,
      headDepthM: sculpt.headDepthM,
      bottomY: heroSeatY,
      topY,
      heightM: topY - heroSeatY,
      crownTopY: headBounds.maxY,
      scepterTopY: scepterBounds.maxY,
      hostCanopyTopY: canopyTopY,
      hostCanopyUndersideY: canopyTopY - DRINKS_HOST_CANOPY_SLAB_M,
      hostCorniceY: canopyTopY + HOST_2F_CORNICE_ABOVE_CANOPY_M,
      hostCorner: Object.freeze({ ...HOST_2F_CORNER }),
      canopyEdge: Object.freeze({ ...HOST_CANOPY_EDGE }),
      sculptureOffsetM: diag,
      backboard: Object.freeze({ minY: heroSeatY, maxY: wingTopAt(0), wingLengthM: wingLen, gapM: gap, thicknessM: wingT }),
      plinth: plinthBounds,
      snowflakeCount: flakes.length,
      head: headBounds,
      sculpture: unionBox(headBounds, bodyBounds, scepterBounds),
      scepter: scepterBounds,
    }
  }

  base.flush(group, mergedGeos)
  upper.flush(upperCutawayGroup, mergedGeos)
  let heroMascotSign: DrinksHeroMascotSignSpec | null = null
  if (heroDraft) {
    heroBatch.flush(heroGroup, mergedGeos)
    group.add(heroGroup)
    const hb = new THREE.Box3()
    for (const child of heroGroup.children) {
      const geo = (child as THREE.Mesh).geometry
      if (geo?.boundingBox) hb.union(geo.boundingBox)
    }
    heroMascotSign = Object.freeze({
      ...heroDraft,
      topY: Math.max(heroDraft.topY, hb.max.y),
      heightM: Math.max(heroDraft.topY, hb.max.y) - heroDraft.bottomY,
      bounds: Object.freeze({ minX: hb.min.x, maxX: hb.max.x, minY: hb.min.y, maxY: hb.max.y, minZ: hb.min.z, maxZ: hb.max.z }),
    })
  }

  let cutawayOpen = Boolean(options.cutaway)
  const setCutaway = (open: boolean) => {
    cutawayOpen = open
    upperCutawayGroup.visible = !cutawayOpen
  }
  setCutaway(cutawayOpen)

  const bpVal = validateDrinksBlueprint(bpProfile.entries)
  const facadeSpec: DrinksShopFacadeSpec = Object.freeze({
    fasciaBottomY: fasciaBotY,
    fasciaTopY,
    fasciaFrontZ: isWang ? fasciaFrontZ : zFront + 0.233,
    facadeTopY,
    eastSeamWidthM: isWang ? 0.18 : 0,
    doorLeafFoldDeg: 180,
    doorLeaves: Object.freeze(doorLeaves.map(l => Object.freeze({ ...l }))),
    downlightCount,
    downlightPitchM,
    downlightBottomY,
    downlightCenters: Object.freeze(downlightCenters.map(c => Object.freeze({ ...c }))),
    westEndPillar,
    westPosterFrames: Object.freeze([...westPosterFrames]),
    soffitBottomY,
    menuScreenBottomY: menuBottomY,
    reliefHead: null,
    heroMascotSign,
    mascotStatue: Object.freeze({
      x: statuePos.x,
      z: statuePos.z,
      yaw: statuePos.yaw,
      crownTopY: statueScale * SCULPT_STATUE_CROWN_TOP,
      radiusM: statueRadius,
      bounds: statueBounds,
    }),
  })

  let disposed = false
  return {
    candidate,
    group,
    layout,
    site: bpProfile.site,
    blueprint: bp,
    blueprintEntries: bpProfile.entries,
    colliders,
    materials: mats,
    brand,
    doorway,
    interiorBounds,
    facadeTopY,
    facadeSpec,
    workZones: DRINKS_SHOP_WORK_ZONES,
    barStationContract: DRINKS_BAR_STATION_CONTRACT,
    setCutaway,
    setNight: night => mats.setNight(night),
    seatHeroSign(hostCanopyTopY) {
      if (!heroMascotSign || typeof hostCanopyTopY !== 'number' || !Number.isFinite(hostCanopyTopY)) return
      const dy = hostCanopyTopY - DRINKS_HERO_SIGN_SEAT_DEPTH_M - heroSeatY
      heroGroup.position.y = THREE.MathUtils.clamp(dy, -0.5, 0.5)
      heroGroup.updateMatrixWorld(true)
    },
    step(_dtSec, _timeSec, night) {
      mats.setNight(night)
    },
    getMetrics() {
      let triangles = 0
      let meshes = 0
      let lights = 0
      group.traverse(o => {
        if ((o as THREE.Light).isLight) lights++
        const mesh = o as THREE.Mesh
        if (mesh.isMesh && mesh.geometry) {
          meshes++
          const idx = mesh.geometry.index
          triangles += idx ? idx.count / 3 : mesh.geometry.attributes.position.count / 3
        }
      })
      return {
        candidate,
        triangles: Math.round(triangles),
        meshes,
        drawCalls: meshes,
        lights,
        colliderCount: colliders.length,
        blueprintCount: bpVal.count,
        blueprintValid: bpVal.valid,
      }
    },
    dispose() {
      if (disposed) return
      disposed = true
      group.removeFromParent()
      for (const g of mergedGeos) g.dispose()
      mergedGeos.length = 0
      mats.dispose()
    },
  }
}

/** IDOK-316 跨票契约直通（与 `anchors.ts` 同一冻结实例）。 */
export { DRINKS_SHOP_WORK_ZONES, DRINKS_BAR_STATION_CONTRACT }
