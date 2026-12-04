/**
 * Liangjiang T2 arrivals level, hall coordinates (frame.ts). One storey, floor y = 0.
 *
 * Plan, east (landside glass, doors 1–6) on the right:
 *
 *   x = -60 ......... -26 ............................ 0
 *   | baggage claim   |  meeting hall (迎客大厅)          |
 *   | 4 carousels     |  shops on the partition, service | doors 1–6 → kerb, taxi rank
 *   | belts from west | counter, seats, columns          |
 *               arrivals exit (到达出口) in the partition at z = 0
 *
 * Real T2: floor 1 is arrivals and baggage claim with numbered doors onto the kerb (airline guide; the Yangshuo bus
 * leaves from outside door 6). No public floor plan was found, so the claim hall / exit / meeting hall order follows
 * the usual Chinese terminal arrivals floor, sized to fit the T2 ground storey behind the covered pickup road.
 */
import type { HallXZ } from './frame.ts'
import { HALL_DEPTH, HALL_DOORS, HALL_DOOR_HALF_WIDTH, HALL_HALF_WIDTH } from './frame.ts'

export interface Rect { readonly id: string; readonly minX: number; readonly maxX: number; readonly minZ: number; readonly maxZ: number }

const rect = (id: string, minX: number, maxX: number, minZ: number, maxZ: number): Rect => ({ id, minX, maxX, minZ, maxZ })

export const CEILING_Y = 9
export const PARTITION_X = -26
export const PARTITION_HALF = 0.3
export const PARTITION_HEIGHT = 4.2
/** Arrivals exit opening in the partition. */
export const GATE_HALF = 5
export const CAROUSEL_ZS = [-36, -12, 12, 36] as const
export const CAROUSEL = { minX: -54, maxX: -34, half: 2.5 } as const

export interface Shop { readonly id: string; readonly rect: Rect; readonly zh: string; readonly en: string; readonly tint: number }
export const SHOPS: readonly Shop[] = [
  { id: 'mifen', rect: rect('shop-mifen', -25.7, -23, -42, -31), zh: '桂林米粉', en: 'Guilin Rice Noodles', tint: 0xd9a35b },
  { id: 'mart', rect: rect('shop-mart', -25.7, -23, -24, -16.5), zh: '便利店', en: 'Convenience Store', tint: 0x7fb7a4 },
  { id: 'local', rect: rect('shop-local', -25.7, -23, 14, 24), zh: '桂林特产', en: 'Local Specialties', tint: 0xc9785a },
  { id: 'cafe', rect: rect('shop-cafe', -25.7, -23, 31, 42), zh: '咖啡', en: 'Café', tint: 0x9a7a5c },
]

/** 旅客服务 (passenger service) counter: the desk, the back wall, and where a player stands to be served (IDOK-903). */
export const SERVICE_COUNTER = {
  desk: rect('counter-desk', -17, -15, -15.5, -10.8),
  back: rect('counter-back', -19.2, -18.7, -16, -10.3),
  staff: { x: -18.05, z: -13.15 } as HallXZ,
  /** Player stand-in point in front of the desk and the yaw that faces the clerk (looking west). */
  stand: { x: -14.1, z: -13.15 } as HallXZ,
  standYaw: Math.PI / 2,
} as const

export const SEAT_BLOCKS: readonly Rect[] = [
  rect('seats-1', -10.4, -8.6, -42, -31),
  rect('seats-2', -10.4, -8.6, -23, -13),
  rect('seats-3', -10.4, -8.6, 13, 23),
  rect('seats-4', -10.4, -8.6, 31, 42),
]

export const COLUMNS: readonly HallXZ[] = [
  { x: -12, z: -40 }, { x: -12, z: -20 }, { x: -12, z: 20 }, { x: -12, z: 40 },
]
export const COLUMN_HALF = 0.45

/** Where a new character stands when the arrival film hands over: beside carousel 2, facing the arrivals exit. */
export const HALL_SPAWN = { x: -41.5, z: -7.6, yaw: -Math.PI / 2 } as const

export const PLAYER = { radius: 0.3, eyeHeight: 1.62, walkSpeed: 1.6, runSpeed: 3.6, fovDeg: 70 } as const

/** Inside the door vestibule past this x, the player leaves through that door. */
export const DOOR_EXIT_X = 0.55

const W = HALL_DEPTH, H = HALL_HALF_WIDTH
export const WALKABLE: readonly Rect[] = [
  rect('hall', -W + 0.3, -0.15, -H + 0.3, H - 0.3),
  ...HALL_DOORS.map(d => rect(`door-${d.id}`, -1.5, 1.1, d.indoor.z - HALL_DOOR_HALF_WIDTH + 0.2, d.indoor.z + HALL_DOOR_HALF_WIDTH - 0.2)),
]

export const OBSTACLES: readonly Rect[] = [
  rect('partition-n', PARTITION_X - PARTITION_HALF, PARTITION_X + PARTITION_HALF, -H, -GATE_HALF),
  rect('partition-s', PARTITION_X - PARTITION_HALF, PARTITION_X + PARTITION_HALF, GATE_HALF, H),
  ...SHOPS.map(s => s.rect),
  SERVICE_COUNTER.desk,
  SERVICE_COUNTER.back,
  ...SEAT_BLOCKS,
  ...CAROUSEL_ZS.map((z, i) => rect(`carousel-${i + 1}`, CAROUSEL.minX, CAROUSEL.maxX, z - CAROUSEL.half, z + CAROUSEL.half)),
  ...COLUMNS.map((c, i) => rect(`column-${i}`, c.x - COLUMN_HALF, c.x + COLUMN_HALF, c.z - COLUMN_HALF, c.z + COLUMN_HALF)),
]

/** Walking lanes for the passers-by (xiaoxianggang crowd graph: axis-aligned centre lines with a clear width). */
export interface Lane { readonly id: string; readonly from: HallXZ; readonly to: HallXZ; readonly width: number }
const lane = (id: string, fx: number, fz: number, tx: number, tz: number, width: number): Lane => ({ id, from: { x: fx, z: fz }, to: { x: tx, z: tz }, width })
export const LANES: readonly Lane[] = [
  lane('greet-front', -4, -52, -4, 52, 5),
  lane('greet-back', -21, -52, -21, 52, 3.6),
  ...HALL_DOORS.map(d => lane(`to-door-${d.id}`, -21, d.indoor.z, -1, d.indoor.z, 3)),
  lane('gate', -30, 0, -1, 0, 4),
  lane('claim-east', -30, -52, -30, 52, 3),
  lane('claim-west', -56.5, -52, -56.5, 52, 3),
  lane('claim-a', -56.5, -24, -30, -24, 4),
  lane('claim-b', -56.5, 0, -30, 0, 4),
  lane('claim-c', -56.5, 24, -30, 24, 4),
]
