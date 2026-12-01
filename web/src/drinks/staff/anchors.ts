import type { DrinksBox2D, DrinksInteriorBounds } from '../contract.ts'
import {
  DRINKS_SHOP_ANCHORS,
  DRINKS_SHOP_WORK_ZONES,
  type DrinksCupSlot,
  type DrinksRecruitStandeeZone,
  type DrinksShopWorkZones,
  type DrinksWorkZone,
} from '../shop/anchors.ts'
import type { DrinkShopLayout, PrepStationKind } from '../sim/types.ts'

export interface StaffZonePoint {
  readonly x: number
  readonly z: number
  readonly yaw: number
  readonly y?: number
}

export interface StaffStationZone extends StaffZonePoint {
  readonly id: string
  readonly kind: PrepStationKind
  readonly label: string
  readonly cupSlot: DrinksCupSlot
}

export interface DrinksStaffAnchors {
  readonly frontCounterHeightM: number
  readonly prepBarHeightM: number
  readonly recruitStandee: DrinksRecruitStandeeZone
  readonly orderDesk: DrinksWorkZone
  readonly toppingStation: DrinksWorkZone
  readonly teaMilkStation: DrinksWorkZone
  readonly shakeStation: DrinksWorkZone
  readonly sealStation: DrinksWorkZone
  readonly iceCreamStation: DrinksWorkZone
  readonly pickupCounter: DrinksWorkZone
  readonly pickupCupSlot: DrinksCupSlot
  readonly prepStations: readonly StaffStationZone[]
  readonly backstageBounds: DrinksBox2D
  readonly shopInteriorBounds: DrinksInteriorBounds
  readonly staffStationZone: DrinksBox2D
  readonly staffCounterGate: DrinksBox2D & { readonly pivotX: number; readonly pivotZ: number }
}

/**
 * 解析门店内部员工操作区坐标（shop-local 米制）：
 * 优先直连 `IDOK-314` 导出的冻结契约 `workZones`（`DRINKS_SHOP_WORK_ZONES`），确保动态杯位与静态设备零穿模。
 */
export function resolveDrinksStaffAnchors(opts?: {
  workZones?: DrinksShopWorkZones | null
  layout?: Partial<DrinkShopLayout> | null
}): DrinksStaffAnchors {
  const wz = opts?.workZones ?? DRINKS_SHOP_WORK_ZONES
  const prepStations: StaffStationZone[] = [
    {
      id: wz.toppingStation.id,
      kind: 'lemon_ice',
      label: wz.toppingStation.label,
      x: wz.toppingStation.x,
      z: wz.toppingStation.z,
      yaw: wz.toppingStation.yaw,
      y: wz.toppingStation.surfaceY,
      cupSlot: wz.toppingStation.cupSlot,
    },
    {
      id: wz.teaMilkStation.id,
      kind: 'tea_shake',
      label: wz.teaMilkStation.label,
      x: wz.teaMilkStation.x,
      z: wz.teaMilkStation.z,
      yaw: wz.teaMilkStation.yaw,
      y: wz.teaMilkStation.surfaceY,
      cupSlot: wz.teaMilkStation.cupSlot,
    },
    {
      id: wz.shakeStation.id,
      kind: 'tea_shake',
      label: wz.shakeStation.label,
      x: wz.shakeStation.x,
      z: wz.shakeStation.z,
      yaw: wz.shakeStation.yaw,
      y: wz.shakeStation.surfaceY,
      cupSlot: wz.shakeStation.cupSlot,
    },
    {
      id: wz.iceCreamStation.id,
      kind: 'cream_top',
      label: wz.iceCreamStation.label,
      x: wz.iceCreamStation.x,
      z: wz.iceCreamStation.z,
      yaw: wz.iceCreamStation.yaw,
      y: wz.iceCreamStation.surfaceY,
      cupSlot: wz.iceCreamStation.cupSlot,
    },
  ]

  return {
    frontCounterHeightM: wz.frontCounterHeightM,
    prepBarHeightM: wz.prepBarHeightM,
    recruitStandee: wz.recruitStandee,
    orderDesk: wz.orderDesk,
    toppingStation: wz.toppingStation,
    teaMilkStation: wz.teaMilkStation,
    shakeStation: wz.shakeStation,
    sealStation: wz.sealStation,
    iceCreamStation: wz.iceCreamStation,
    pickupCounter: wz.pickupCounter,
    pickupCupSlot: wz.pickupCupSlot,
    prepStations,
    backstageBounds: wz.backstageBounds,
    shopInteriorBounds: wz.shopInteriorBounds,
    staffStationZone: DRINKS_SHOP_ANCHORS.staffStationZone,
    staffCounterGate: wz.staffCounterGate,
  }
}

export function pickPrepStationAnchor(anchors: DrinksStaffAnchors, kind: PrepStationKind): StaffStationZone {
  if (kind === 'lemon_ice') return anchors.prepStations[0]!
  if (kind === 'cream_top') return anchors.prepStations[3]!
  return anchors.prepStations[1]!
}

export function isInsideBox2D(x: number, z: number, box: DrinksBox2D, pad = 0): boolean {
  return x >= box.minX - pad && x <= box.maxX + pad && z >= box.minZ - pad && z <= box.maxZ + pad
}

export function isInsideBackstageArea(x: number, z: number, anchors: DrinksStaffAnchors): boolean {
  return isInsideBox2D(x, z, anchors.backstageBounds, 0.12)
}

/**
 * 员工通道翻板门滞回区（覆盖门体 ±0.55m）：
 * 与 `backstageBounds` 重叠 67cm 且向门外延伸至 `z = +0.42`（玩家半径 0.34m 脱出需 `z > +0.21`），
 * 供单向出门锁存使用，防止 60fps 逐帧走出时在 `z = -0.63` 过早关门把玩家顶回后场。
 */
export function isInsideStaffGateZone(x: number, z: number, anchors: DrinksStaffAnchors, pad = 0.55): boolean {
  return isInsideBox2D(x, z, anchors.staffCounterGate, pad)
}

export function isInsideShopInterior(x: number, z: number, anchors: DrinksStaffAnchors): boolean {
  return isInsideBox2D(x, z, anchors.shopInteriorBounds, 0.05)
}

export function distanceXZ(ax: number, az: number, bx: number, bz: number): number {
  return Math.hypot(ax - bx, az - bz)
}
