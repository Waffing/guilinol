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
    { id: 'seat_in_1', zone: 'indoor', x: -4.65, z: 0.35, yaw: Math.PI * 0.5 },
    { id: 'seat_in_2', zone: 'indoor', x: -4.65, z: 1.5, yaw: Math.PI * 0.5 },
    { id: 'seat_in_3', zone: 'indoor', x: -3.45, z: 0.95, yaw: -Math.PI * 0.5 },
    { id: 'seat_in_4', zone: 'indoor', x: 4.75, z: 0.45, yaw: -Math.PI * 0.5 },
    { id: 'seat_in_5', zone: 'indoor', x: 4.75, z: 1.45, yaw: -Math.PI * 0.5 },
    { id: 'seat_in_6', zone: 'indoor', x: 4.75, z: 2.25, yaw: -Math.PI * 0.5 },
  ],
  storagePos: { x: -4.4, z: -3.15, yaw: -Math.PI * 0.5 },
  patrolPoints: [
    { x: -3.8, z: -1.55, yaw: 0 },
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

export function sampleEntranceLandingLocalY(lx: number, lz: number): number | null {
  let best: number | null = null
  for (const step of DRINKS_DOOR_LANDING_STEPS) {
    if (lx >= step.minX && lx <= step.maxX && lz >= step.minZ && lz <= step.maxZ) {
      if (best === null || step.topY > best) best = step.topY
    }
  }
  return best
}
