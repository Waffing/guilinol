import type {
  DrinksBox2D,
  DrinksDoorwayBounds,
  DrinksInteriorBounds,
  DrinksPatioBounds,
  DrinksStepSlabSpec,
} from '../contract.ts'
import type {
  CashierSpot,
  DirectedSpot,
  DrinkShopLayout,
  Point2D,
  PrepStationSpot,
  SeatSpot,
  ShopAnchorsLike,
} from '../sim/types.ts'
import { layoutFromShopAnchors } from '../sim/menu.ts'

/**
 * Single authoritative shop-local spatial contract for Wangcheng flagship beverage shop (`IDOK-313`).
 * Local axes:
 * - `+Z`: outward toward Jiefang East Rd (North-Northeast, bearing 13.4 deg)
 * - `-Z`: inward toward back wall
 * - `-X`: East (toward neighboring 桂林臻选·伴手礼)
 * - `+X`: West (toward Zhengyang Pedestrian St slope)
 * - `Y = 0`: finished indoor floor tile top surface
 */
export const DRINKS_SHOP_DOORWAY: DrinksDoorwayBounds = Object.freeze({
  centerX: 0.2,
  minX: -1.2,
  maxX: 1.6,
  widthM: 2.8,
  z: 2.8,
  heightM: 2.75,
})

export const DRINKS_SHOP_INTERIOR: DrinksInteriorBounds = Object.freeze({
  minX: -5.7,
  maxX: 5.7,
  minZ: -4.6,
  maxZ: 2.8,
  widthM: 11.4,
  depthM: 7.4,
  ceilingHeightM: 3.22,
  defaultCanopyClearM: 3.64,
})

export const DRINKS_SHOP_PATIO: DrinksPatioBounds = Object.freeze({
  minX: -5.7,
  maxX: 5.7,
  minZ: 2.8,
  maxZ: 5.2,
  depthM: 2.4,
})

/**
 * Compact flush entrance landing + low transition tread (`y = 0` flush at threshold)
 * bridging the subtle ~4–10 cm threshold onto Wangcheng Mall's level granite forecourt.
 */
export const DRINKS_DOOR_LANDING_STEPS: readonly DrinksStepSlabSpec[] = Object.freeze([
  // Level threshold mat right outside the 2.80 m doorway
  { id: 'step:landing', minX: -1.5, maxX: 1.9, minZ: 2.8, maxZ: 3.45, topY: 0.0, bottomY: -0.55 },
  // Gentle lower tread easing cleanly into granite civic_plaza forecourt
  { id: 'step:front-lower', minX: -1.65, maxX: 2.05, minZ: 3.45, maxZ: 3.88, topY: -0.09, bottomY: -0.65 },
])

export const DRINKS_CROWD_THINNING_DEFAULTS = Object.freeze({
  outerRadius: 18,
  innerRadius: 8.5,
  maxInOuter: 2,
})

export interface DrinksExtendedAnchors extends ShopAnchorsLike {
  readonly width: number
  readonly depth: number
  readonly doorway: DrinksDoorwayBounds
  readonly interior: DrinksInteriorBounds
  readonly patio: DrinksPatioBounds
  readonly frontCounter: DrinksBox2D & { readonly heightM: number }
  readonly prepBar: DrinksBox2D & { readonly heightM: number }
  /** Clear doorway walkthrough corridor (`IDOK-315` queue folding & NPC avoidance). */
  readonly doorClearCorridor: DrinksBox2D
  /** Staff-only hinged counter gate on East end of front counter (`IDOK-316`). */
  readonly staffCounterGate: DrinksBox2D & { readonly pivotX: number; readonly pivotZ: number }
  /** Behind-counter staff working aisle (`IDOK-316`). */
  readonly staffStationZone: DrinksBox2D
  /** Outdoor recruit standee anchor on level East side, clear of doorway corridor (`IDOK-316`). */
  readonly recruitSign: DirectedSpot
  readonly menuBoardSlots: readonly DirectedSpot[]
  readonly cashiers: readonly CashierSpot[]
  readonly prepStations: readonly PrepStationSpot[]
  readonly pickupSlots: readonly DirectedSpot[]
  readonly pickupClerkPos: DirectedSpot
  readonly waitingSpots: readonly DirectedSpot[]
  readonly seats: readonly SeatSpot[]
  readonly storagePos: DirectedSpot
  readonly patrolPoints: readonly DirectedSpot[]
  readonly entrance: Point2D
  readonly approachLeft: Point2D
  readonly approachRight: Point2D
}

export const DRINKS_SHOP_ANCHORS: DrinksExtendedAnchors = Object.freeze<DrinksExtendedAnchors>({
  width: DRINKS_SHOP_INTERIOR.widthM,
  depth: DRINKS_SHOP_INTERIOR.depthM + DRINKS_SHOP_PATIO.depthM,
  doorway: DRINKS_SHOP_DOORWAY,
  interior: DRINKS_SHOP_INTERIOR,
  patio: DRINKS_SHOP_PATIO,
  entrance: { x: DRINKS_SHOP_DOORWAY.centerX, z: DRINKS_SHOP_DOORWAY.z },
  approachLeft: { x: -7.2, z: 4.95 },
  approachRight: { x: 7.2, z: 4.95 },
  frontCounter: { minX: -3.5, maxX: 4.3, minZ: -0.75, maxZ: -0.13, heightM: 0.96 },
  prepBar: { minX: -4.2, maxX: 3.8, minZ: -3.74, maxZ: -2.96, heightM: 0.88 },
  doorClearCorridor: {
    minX: DRINKS_SHOP_DOORWAY.minX - 0.15,
    maxX: DRINKS_SHOP_DOORWAY.maxX + 0.15,
    minZ: 1.15,
    maxZ: 5.2,
  },
  staffCounterGate: {
    minX: -5.45,
    maxX: -3.55,
    minZ: -0.75,
    maxZ: -0.13,
    pivotX: -3.55,
    pivotZ: -0.44,
  },
  staffStationZone: { minX: -4.4, maxX: 4.0, minZ: -2.95, maxZ: -0.82 },
  recruitSign: { x: -2.65, z: 3.35, yaw: 0 },
  menuBoardSlots: [
    { x: -1.7, z: 2.05, yaw: Math.PI },
    { x: -0.55, z: 2.05, yaw: Math.PI },
    { x: 0.55, z: 2.05, yaw: Math.PI },
    { x: 1.65, z: 2.05, yaw: Math.PI },
  ],
  cashiers: [
    {
      id: 'cashier_left',
      clerkPos: { x: -2.55, z: -0.92, yaw: 0 },
      customerPos: { x: -2.55, z: 0.14, yaw: Math.PI },
      queueAnchor: { x: -2.55, z: 1.08 },
      queueDir: { x: 0, z: 1.02 },
    },
    {
      id: 'cashier_right',
      clerkPos: { x: -0.35, z: -0.92, yaw: 0 },
      customerPos: { x: -0.35, z: 0.14, yaw: Math.PI },
      queueAnchor: { x: -0.35, z: 1.08 },
      queueDir: { x: 0, z: 1.02 },
    },
  ],
  prepStations: [
    { id: 'prep_lemon_1', kind: 'lemon_ice', x: -3.2, z: -2.35, yaw: Math.PI },
    { id: 'prep_tea_1', kind: 'tea_shake', x: -1.35, z: -2.35, yaw: Math.PI },
    { id: 'prep_tea_2', kind: 'tea_shake', x: 0.5, z: -2.35, yaw: Math.PI },
    { id: 'prep_cream_1', kind: 'cream_top', x: 2.25, z: -2.35, yaw: Math.PI },
  ],
  pickupClerkPos: { x: 2.35, z: -0.92, yaw: 0 },
  pickupSlots: [
    { x: 1.4, z: 0.18, yaw: Math.PI },
    { x: 2.25, z: 0.18, yaw: Math.PI },
    { x: 3.1, z: 0.18, yaw: Math.PI },
    { x: 3.9, z: 0.18, yaw: Math.PI },
  ],
  waitingSpots: [
    { x: 1.35, z: 1.15, yaw: Math.PI },
    { x: 2.25, z: 1.15, yaw: Math.PI },
    { x: 3.15, z: 1.15, yaw: Math.PI },
    { x: 4.0, z: 1.15, yaw: Math.PI },
    { x: 1.85, z: 2.05, yaw: Math.PI },
    { x: 2.65, z: 2.05, yaw: Math.PI },
    { x: 3.55, z: 2.05, yaw: Math.PI },
    { x: 4.45, z: 2.05, yaw: Math.PI },
  ],
  seats: [
    // 东侧客席收至北窗角桌（table -4.20, 1.68），在吧台（maxZ -0.13）前留出 1.45m 宽直通员工通道
    { id: 'seat_in_1', zone: 'indoor', x: -4.85, z: 1.32, yaw: Math.PI * 0.35 },
    { id: 'seat_in_2', zone: 'indoor', x: -3.68, z: 1.36, yaw: -Math.PI * 0.5 },
    { id: 'seat_in_3', zone: 'indoor', x: -4.2, z: 2.3, yaw: Math.PI },
    { id: 'seat_in_4', zone: 'indoor', x: 4.75, z: 0.45, yaw: -Math.PI * 0.5 },
    { id: 'seat_in_5', zone: 'indoor', x: 4.75, z: 1.45, yaw: -Math.PI * 0.5 },
    { id: 'seat_in_6', zone: 'indoor', x: 4.75, z: 2.25, yaw: -Math.PI * 0.5 },
  ],
  storagePos: { x: -4.4, z: -3.15, yaw: -Math.PI * 0.5 },
  patrolPoints: [
    { x: -3.35, z: -1.75, yaw: 0 },
    { x: -1.45, z: -1.65, yaw: 0 },
    { x: 0.55, z: -1.65, yaw: 0 },
    { x: 3.55, z: -1.45, yaw: 0 },
  ],
})

export function createDrinksShopLayoutFromAnchors(overrides?: Partial<DrinkShopLayout>): DrinkShopLayout {
  const base = layoutFromShopAnchors(DRINKS_SHOP_ANCHORS)
  if (!overrides) return base
  return {
    ...base,
    ...overrides,
    cashiers: overrides.cashiers ?? base.cashiers,
    prepStations: overrides.prepStations ?? base.prepStations,
    pickupSlots: overrides.pickupSlots ?? base.pickupSlots,
    waitingSpots: overrides.waitingSpots ?? base.waitingSpots,
    seats: overrides.seats ?? base.seats,
    menuBoardSlots: overrides.menuBoardSlots ?? base.menuBoardSlots,
    patrolPoints: overrides.patrolPoints ?? base.patrolPoints,
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// IDOK-314 · 宽敞打工吧台跨单契约（供 IDOK-316 零适配挂载与探针读取）
// 纯数据、可 JSON 序列化、深冻结；数值全部派生自上方冻结锚点，零修改既有 sim 布局。
// ─────────────────────────────────────────────────────────────────────────────

export type DrinksBarStationId =
  | 'order_desk'
  | 'topping_station'
  | 'tea_milk_station'
  | 'shaker_sealer_station'
  | 'ice_cream_station'
  | 'pickup_counter'

export type DrinksBarSurfaceId = 'front_counter' | 'prep_bar' | 'floor'

export type DrinksBarEquipmentKind =
  | 'ice_maker'
  | 'pearl_warmer'
  | 'gn_topping_well'
  | 'cup_dispenser'
  | 'fructose_dispenser'
  | 'tea_barrel_bank'
  | 'shaker_rack'
  | 'ingredient_canisters'
  | 'cup_sealer'
  | 'label_printer'
  | 'soft_serve_machine'
  | 'sundae_cup_stack'
  | 'cone_rack'
  | 'sauce_well'
  | 'pos_terminal'
  | 'receipt_printer'
  | 'qr_stand'
  | 'pickup_sign'
  | 'double_door_freezer'

export interface DrinksBox3D extends DrinksBox2D {
  readonly minY: number
  readonly maxY: number
}

export interface DrinksStaffSpot {
  readonly x: number
  readonly z: number
  readonly yaw: number
}

/** 工位台面上的 0.45m × 0.40m × 0.32m 干净动态杯位（任何静态设备不得侵入）。 */
export interface DrinksCupSlot extends DrinksBox3D {
  readonly id: string
  readonly surface: DrinksBarSurfaceId
  readonly x: number
  /** 杯底落点（= 台面高度）。 */
  readonly y: number
  readonly z: number
  readonly widthM: number
  readonly depthM: number
  readonly clearHeightM: number
}

export interface DrinksBarEquipment extends DrinksBox3D {
  readonly id: string
  readonly kind: DrinksBarEquipmentKind
  readonly stationId: DrinksBarStationId | 'backstage'
  readonly label: string
}

export interface DrinksBarStation {
  readonly id: DrinksBarStationId
  readonly label: string
  readonly surface: DrinksBarSurfaceId
  readonly surfaceY: number
  /** 工位台面占用段（与相邻工位零重叠）。 */
  readonly bounds: DrinksBox2D
  readonly staffPos: DrinksStaffSpot
  readonly cupSlot: DrinksCupSlot
  readonly equipmentIds: readonly string[]
  /** 对齐 `sim` 既有后场 prepStations（仅后场 4 工位）。 */
  readonly prepStationId?: string
  readonly prepKind?: PrepStationSpot['kind']
}

/** `ShopWorkZonesInput` 兼容条目：自身即 `{ x, z, yaw }` 员工站位（DirectedSpot 超集）。 */
export interface DrinksWorkZone extends DrinksStaffSpot {
  readonly id: string
  readonly stationId: DrinksBarStationId
  readonly label: string
  readonly surface: DrinksBarSurfaceId
  readonly surfaceY: number
  readonly radiusM: number
  readonly staffPos: DrinksStaffSpot
  readonly bounds: DrinksBox2D
  readonly cupSlot: DrinksCupSlot
  readonly prepStationId?: string
  readonly kind?: PrepStationSpot['kind']
}

export interface DrinksRecruitStandeeZone extends DrinksStaffSpot {
  readonly id: 'recruit_standee'
  readonly widthM: number
  readonly depthM: number
  readonly heightM: number
  readonly bounds: DrinksBox2D
}

export interface DrinksCupSlotSize {
  readonly widthM: number
  readonly depthM: number
  readonly clearHeightM: number
}

export interface DrinksShopWorkZones {
  readonly version: string
  readonly frontCounterHeightM: number
  readonly prepBarHeightM: number
  readonly cupSlotSizeM: DrinksCupSlotSize
  readonly orderDesk: DrinksWorkZone
  readonly toppingStation: DrinksWorkZone
  readonly teaMilkStation: DrinksWorkZone
  readonly shakeStation: DrinksWorkZone
  readonly sealStation: DrinksWorkZone
  readonly iceCreamStation: DrinksWorkZone
  readonly pickupCounter: DrinksWorkZone
  readonly pickupCupSlot: DrinksCupSlot
  readonly prepStations: readonly DrinksWorkZone[]
  readonly recruitStandee: DrinksRecruitStandeeZone
  readonly backstageBounds: DrinksBox2D
  readonly shopInteriorBounds: DrinksInteriorBounds
  readonly staffCounterGate: DrinksBox2D & { readonly pivotX: number; readonly pivotZ: number }
}

export interface DrinksBarStationContract {
  readonly version: string
  readonly frontCounterHeightM: number
  readonly prepBarHeightM: number
  readonly cupSlotSizeM: DrinksCupSlotSize
  readonly frontCounter: DrinksBox2D & { readonly heightM: number }
  readonly prepBar: DrinksBox2D & { readonly heightM: number }
  readonly stations: readonly DrinksBarStation[]
  readonly equipment: readonly DrinksBarEquipment[]
  readonly recruitStandee: DrinksRecruitStandeeZone
  readonly backstageBounds: DrinksBox2D
  readonly shopInteriorBounds: DrinksInteriorBounds
  readonly staffCounterGate: DrinksBox2D & { readonly pivotX: number; readonly pivotZ: number }
}

/** `ShopWorkZonesInput`（IDOK-316）全部键名，供契约自检。 */
export const DRINKS_SHOP_WORK_ZONE_INPUT_KEYS = Object.freeze([
  'orderDesk',
  'toppingStation',
  'teaMilkStation',
  'shakeStation',
  'sealStation',
  'iceCreamStation',
  'pickupCounter',
  'pickupCupSlot',
  'prepStations',
] as const)

export const DRINKS_BAR_STATION_IDS: readonly DrinksBarStationId[] = Object.freeze([
  'order_desk',
  'topping_station',
  'tea_milk_station',
  'shaker_sealer_station',
  'ice_cream_station',
  'pickup_counter',
])

export const DRINKS_CUP_SLOT_SIZE: DrinksCupSlotSize = Object.freeze({ widthM: 0.45, depthM: 0.4, clearHeightM: 0.32 })

const round3 = (v: number): number => Math.round(v * 1000) / 1000

function deepFreezeData<T>(value: T): T {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value)
    for (const key of Object.keys(value as object)) deepFreezeData((value as Record<string, unknown>)[key])
  }
  return value
}

function makeCupSlot(id: string, surface: DrinksBarSurfaceId, x: number, zCenter: number, surfaceY: number): DrinksCupSlot {
  const { widthM, depthM, clearHeightM } = DRINKS_CUP_SLOT_SIZE
  return {
    id,
    surface,
    x: round3(x),
    y: round3(surfaceY),
    z: round3(zCenter),
    widthM,
    depthM,
    clearHeightM,
    minX: round3(x - widthM / 2),
    maxX: round3(x + widthM / 2),
    minY: round3(surfaceY),
    maxY: round3(surfaceY + clearHeightM),
    minZ: round3(zCenter - depthM / 2),
    maxZ: round3(zCenter + depthM / 2),
  }
}

function equip(
  id: string,
  kind: DrinksBarEquipmentKind,
  stationId: DrinksBarEquipment['stationId'],
  label: string,
  minX: number,
  maxX: number,
  minZ: number,
  maxZ: number,
  minY: number,
  maxY: number,
): DrinksBarEquipment {
  return { id, kind, stationId, label, minX, maxX, minY, maxY, minZ, maxZ }
}

function buildBarStationContract(): DrinksBarStationContract {
  const a = DRINKS_SHOP_ANCHORS
  const FRONT_TOP = a.frontCounter.heightM // 0.96
  const PREP_TOP = a.prepBar.heightM // 0.88
  const frontSlotZ = (a.frontCounter.minZ + a.frontCounter.maxZ) / 2 // -0.44 (台面居中)
  // 后场杯位贴靠员工侧台沿（z ∈ [-3.36, -2.96]），设备一律退到杯位两侧或后方
  const prepSlotZ = a.prepBar.maxZ - DRINKS_CUP_SLOT_SIZE.depthM / 2
  const prepAt = (x: number) => a.prepStations.find(p => Math.abs(p.x - x) < 1e-6)

  const equipment: DrinksBarEquipment[] = [
    // ① 加料工位：制冰机 / 珍珠保温锅 / GN 加料槽 / 纸杯架
    equip('topping:ice_maker', 'ice_maker', 'topping_station', '台式制冰机', -4.15, -3.55, -3.72, -3.04, PREP_TOP, 1.6),
    equip('topping:pearl_warmer', 'pearl_warmer', 'topping_station', '珍珠保温锅', -3.36, -3.04, -3.72, -3.4, PREP_TOP, 1.2),
    equip('topping:gn_well', 'gn_topping_well', 'topping_station', 'GN 加料槽', -2.94, -2.32, -3.38, -3.0, PREP_TOP, 0.98),
    equip('topping:cup_dispenser', 'cup_dispenser', 'topping_station', '纸杯架', -2.9, -2.34, -3.72, -3.42, PREP_TOP, 1.34),
    // ② 茶奶工位：4 联红黑茶桶 / 果糖机
    equip('tea:fructose', 'fructose_dispenser', 'tea_milk_station', '果糖定量机', -2.22, -1.86, -3.42, -3.0, PREP_TOP, 1.28),
    equip('tea:barrels', 'tea_barrel_bank', 'tea_milk_station', '4 联保温茶桶', -1.76, -0.64, -3.72, -3.4, PREP_TOP, 1.42),
    // ③ 摇杯封口工位：雪克杯架 / 原料罐 / 自动封口机 / 热敏贴标机
    equip('shaker:rack', 'shaker_rack', 'shaker_sealer_station', '雪克摇杯架', -0.36, 0.14, -3.44, -3.02, PREP_TOP, 1.12),
    equip('shaker:canisters', 'ingredient_canisters', 'shaker_sealer_station', '原料罐', 0.28, 0.72, -3.72, -3.42, PREP_TOP, 1.12),
    equip('shaker:sealer', 'cup_sealer', 'shaker_sealer_station', '自动封口机', 0.84, 1.16, -3.62, -3.04, PREP_TOP, 1.44),
    equip('shaker:label_printer', 'label_printer', 'shaker_sealer_station', '热敏贴标机', 1.2, 1.36, -3.4, -3.12, PREP_TOP, 1.02),
    // ④ 冰淇淋工位：三拉杆软冰淇淋机 / 圣代杯 / 脆筒架 / 酱料槽
    equip('icecream:soft_serve', 'soft_serve_machine', 'ice_cream_station', '三拉杆软冰淇淋机', 1.42, 1.98, -3.72, -2.98, PREP_TOP, 1.66),
    equip('icecream:sundae_cups', 'sundae_cup_stack', 'ice_cream_station', '圣代杯', 2.08, 2.42, -3.72, -3.42, PREP_TOP, 1.18),
    equip('icecream:cone_rack', 'cone_rack', 'ice_cream_station', '脆筒架', 2.56, 2.92, -3.44, -3.04, PREP_TOP, 1.16),
    equip('icecream:sauce_well', 'sauce_well', 'ice_cream_station', '酱料槽', 3.06, 3.66, -3.4, -3.0, PREP_TOP, 0.98),
    // ⑤ 后场落地：双门立式不锈钢大冰柜（西端，避开 staffStationZone 与 storagePos）
    equip('backstage:freezer', 'double_door_freezer', 'backstage', '双门立式冰柜', 4.12, 5.42, -4.46, -3.76, 0, 1.96),
    // ⑥ 前台：双收银 POS / 小票机 / 扫码牌 + 取餐指示牌
    equip('order:pos_left', 'pos_terminal', 'order_desk', '收银 POS', -2.72, -2.38, -0.66, -0.34, FRONT_TOP, 1.32),
    equip('order:printer_left', 'receipt_printer', 'order_desk', '小票机', -2.32, -2.14, -0.62, -0.4, FRONT_TOP, 1.1),
    equip('order:qr_left', 'qr_stand', 'order_desk', '扫码牌', -3.02, -2.88, -0.3, -0.2, FRONT_TOP, 1.16),
    equip('order:pos_right', 'pos_terminal', 'order_desk', '收银 POS', -0.52, -0.18, -0.66, -0.34, FRONT_TOP, 1.32),
    equip('order:printer_right', 'receipt_printer', 'order_desk', '小票机', -0.12, 0.06, -0.62, -0.4, FRONT_TOP, 1.1),
    equip('order:qr_right', 'qr_stand', 'order_desk', '扫码牌', -0.82, -0.68, -0.3, -0.2, FRONT_TOP, 1.16),
    equip('pickup:sign', 'pickup_sign', 'pickup_counter', '取餐指示牌', 3.92, 4.24, -0.72, -0.62, FRONT_TOP, 1.3),
  ]

  const idsOf = (stationId: DrinksBarStationId) => equipment.filter(e => e.stationId === stationId).map(e => e.id)
  const frontBounds = (minX: number, maxX: number): DrinksBox2D => ({ minX, maxX, minZ: a.frontCounter.minZ, maxZ: a.frontCounter.maxZ })
  const prepBounds = (minX: number, maxX: number): DrinksBox2D => ({ minX, maxX, minZ: a.prepBar.minZ, maxZ: a.prepBar.maxZ })
  const prepStation = (
    id: DrinksBarStationId,
    label: string,
    x: number,
    minX: number,
    maxX: number,
  ): DrinksBarStation => {
    const sim = prepAt(x)
    return {
      id,
      label,
      surface: 'prep_bar',
      surfaceY: PREP_TOP,
      bounds: prepBounds(minX, maxX),
      staffPos: { x, z: sim?.z ?? -2.35, yaw: sim?.yaw ?? Math.PI },
      cupSlot: makeCupSlot(`${id}:cup`, 'prep_bar', x, prepSlotZ, PREP_TOP),
      equipmentIds: idsOf(id),
      ...(sim ? { prepStationId: sim.id, prepKind: sim.kind } : {}),
    }
  }

  const orderX = (a.cashiers[0].clerkPos.x + a.cashiers[1].clerkPos.x) / 2 // -1.45（双收银之间）
  const pickupX = a.pickupClerkPos.x // 2.35
  const stations: DrinksBarStation[] = [
    {
      id: 'order_desk',
      label: '点餐收银台',
      surface: 'front_counter',
      surfaceY: FRONT_TOP,
      bounds: frontBounds(a.frontCounter.minX, 0.8),
      staffPos: { x: orderX, z: a.cashiers[0].clerkPos.z, yaw: a.cashiers[0].clerkPos.yaw },
      cupSlot: makeCupSlot('order_desk:cup', 'front_counter', orderX, frontSlotZ, FRONT_TOP),
      equipmentIds: idsOf('order_desk'),
    },
    prepStation('topping_station', '加料工位', a.prepStations[0].x, a.prepBar.minX, -2.275),
    prepStation('tea_milk_station', '茶奶工位', a.prepStations[1].x, -2.275, -0.425),
    prepStation('shaker_sealer_station', '摇杯封口工位', a.prepStations[2].x, -0.425, 1.375),
    prepStation('ice_cream_station', '冰淇淋工位', a.prepStations[3].x, 1.375, a.prepBar.maxX),
    {
      id: 'pickup_counter',
      label: '取餐台',
      surface: 'front_counter',
      surfaceY: FRONT_TOP,
      bounds: frontBounds(0.8, a.frontCounter.maxX),
      staffPos: { x: a.pickupClerkPos.x, z: a.pickupClerkPos.z, yaw: a.pickupClerkPos.yaw },
      cupSlot: makeCupSlot('pickup_counter:cup', 'front_counter', pickupX, frontSlotZ, FRONT_TOP),
      equipmentIds: idsOf('pickup_counter'),
    },
  ]

  const rs = a.recruitSign
  const recruitStandee: DrinksRecruitStandeeZone = {
    id: 'recruit_standee',
    x: rs.x,
    z: rs.z,
    yaw: rs.yaw,
    widthM: 0.6,
    depthM: 0.42,
    heightM: 1.8,
    bounds: { minX: round3(rs.x - 0.3), maxX: round3(rs.x + 0.3), minZ: round3(rs.z - 0.21), maxZ: round3(rs.z + 0.21) },
  }
  const wallHalfT = 0.11
  const backstageBounds: DrinksBox2D = {
    minX: round3(DRINKS_SHOP_INTERIOR.minX + wallHalfT),
    maxX: round3(DRINKS_SHOP_INTERIOR.maxX - wallHalfT),
    minZ: round3(DRINKS_SHOP_INTERIOR.minZ + wallHalfT),
    maxZ: a.frontCounter.minZ,
  }

  return {
    version: 'IDOK-314.bar-stations.v1',
    frontCounterHeightM: FRONT_TOP,
    prepBarHeightM: PREP_TOP,
    cupSlotSizeM: { ...DRINKS_CUP_SLOT_SIZE },
    frontCounter: { ...a.frontCounter },
    prepBar: { ...a.prepBar },
    stations,
    equipment,
    recruitStandee,
    backstageBounds,
    shopInteriorBounds: { ...DRINKS_SHOP_INTERIOR },
    staffCounterGate: { ...a.staffCounterGate },
  }
}

/** 6 大工位 + 设备矩阵 + 后场/室内边界的完整吧台契约（可 JSON 序列化）。 */
export const DRINKS_BAR_STATION_CONTRACT: DrinksBarStationContract = deepFreezeData(buildBarStationContract())

function toWorkZone(station: DrinksBarStation, overrides?: Partial<DrinksWorkZone>): DrinksWorkZone {
  return {
    id: station.id,
    stationId: station.id,
    label: station.label,
    x: station.staffPos.x,
    z: station.staffPos.z,
    yaw: station.staffPos.yaw,
    surface: station.surface,
    surfaceY: station.surfaceY,
    radiusM: 0.9,
    staffPos: { ...station.staffPos },
    bounds: { ...station.bounds },
    cupSlot: { ...station.cupSlot },
    ...(station.prepStationId ? { prepStationId: station.prepStationId, kind: station.prepKind } : {}),
    ...(overrides ?? {}),
  }
}

function buildWorkZones(contract: DrinksBarStationContract): DrinksShopWorkZones {
  const byId = new Map(contract.stations.map(s => [s.id, s]))
  const get = (id: DrinksBarStationId) => byId.get(id) as DrinksBarStation
  const sealer = contract.equipment.find(e => e.kind === 'cup_sealer') as DrinksBarEquipment
  const shaker = get('shaker_sealer_station')
  const sealX = round3((sealer.minX + sealer.maxX) / 2)

  const toppingStation = toWorkZone(get('topping_station'))
  const teaMilkStation = toWorkZone(get('tea_milk_station'))
  const shakeStation = toWorkZone(shaker, { id: 'shake_station' })
  const sealStation = toWorkZone(shaker, {
    id: 'seal_station',
    x: sealX,
    staffPos: { x: sealX, z: shaker.staffPos.z, yaw: shaker.staffPos.yaw },
  })
  const iceCreamStation = toWorkZone(get('ice_cream_station'))
  const pickupCounter = toWorkZone(get('pickup_counter'))

  return {
    version: contract.version,
    frontCounterHeightM: contract.frontCounterHeightM,
    prepBarHeightM: contract.prepBarHeightM,
    cupSlotSizeM: { ...contract.cupSlotSizeM },
    orderDesk: toWorkZone(get('order_desk')),
    toppingStation,
    teaMilkStation,
    shakeStation,
    sealStation,
    iceCreamStation,
    pickupCounter,
    pickupCupSlot: { ...pickupCounter.cupSlot },
    prepStations: [toppingStation, teaMilkStation, shakeStation, iceCreamStation],
    recruitStandee: { ...contract.recruitStandee, bounds: { ...contract.recruitStandee.bounds } },
    backstageBounds: { ...contract.backstageBounds },
    shopInteriorBounds: { ...contract.shopInteriorBounds },
    staffCounterGate: { ...contract.staffCounterGate },
  }
}

/** `ShopWorkZonesInput` 键名全兼容的工位区（IDOK-316 直接透传即可挂载）。 */
export const DRINKS_SHOP_WORK_ZONES: DrinksShopWorkZones = deepFreezeData(buildWorkZones(DRINKS_BAR_STATION_CONTRACT))

export function sampleEntranceLandingLocalY(lx: number, lz: number): number | null {
  let best: number | null = null
  for (const step of DRINKS_DOOR_LANDING_STEPS) {
    if (lx >= step.minX && lx <= step.maxX && lz >= step.minZ && lz <= step.maxZ) {
      if (best === null || step.topY > best) best = step.topY
    }
  }
  return best
}
