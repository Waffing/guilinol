import type * as THREE from 'three'

/** Real Guilin line number ('1', '2', … '100'); the lines live in routes-data.json. */
export type BusRouteId = string
export type BusAccent = 'jade' | 'ochre'

export type BusSeatId = 'L1' | 'L2' | 'L3' | 'L4' | 'L5' | 'R1' | 'R2' | 'R3' | 'R5' | 'B1' | 'B2' | 'B3' | 'B4' | 'B5'

export interface BusSeatSpec {
  readonly id: BusSeatId
  readonly label: string
  /** -1 = left window (driver side), +1 = right window (curbside / Li River scenic side) */
  readonly side: -1 | 1
  /** Seat anchor name on BusModelHandle */
  readonly anchor: BusSeatAnchorName
  /** Local seat coordinates inside the 10.5m low-entry cabin (Y from bus floor origin). */
  readonly localX: number
  readonly localY: number
  readonly localZ: number
  /** Default view yaw bias so seated first-person naturally opens toward the window scenery. */
  readonly windowYawBias: number
  /** Optional default pitch bias (rad, + = look up), e.g. to bring the mid-cabin LED screen into frame. */
  readonly windowPitchBias?: number
}

export type BusSeatAnchorName =
  | 'seat_L1'
  | 'seat_L2'
  | 'seat_L3'
  | 'seat_R1'
  | 'seat_R2'
  | 'seat_R3'
  | 'seat_L4'
  | 'seat_L5'
  | 'seat_R5'
  | 'seat_B1'
  | 'seat_B2'
  | 'seat_B3'
  | 'seat_B4'
  | 'seat_B5'

export type BusAnchorName =
  | BusSeatAnchorName
  | 'door_front_entry'
  | 'door_front_inside'
  | 'card_reader'
  | 'door_rear_inside'
  | 'door_rear_exit'
  | 'wheel_FL'
  | 'wheel_FR'
  | 'wheel_RL'
  | 'wheel_RR'

/** Standard Guilin 10.5m low-entry electric city bus dimensions (meters). */
export const BUS_LENGTH_M = 10.5
export const BUS_WIDTH_M = 2.5
export const BUS_HEIGHT_M = 3.1
export const BUS_HALF_LENGTH_M = BUS_LENGTH_M * 0.5
export const BUS_HALF_WIDTH_M = BUS_WIDTH_M * 0.5
export const BUS_FLOOR_Y = 0.42
export const BUS_FARE_YUAN = 2

/**
 * 6 scenic window seats (ordered for A/D cycling: right-window front→rear, then left-window front→rear).
 * Default seat is `R2` (mid right window — curb & riverside scenic side, unobstructed view frame).
 * Local bus frame: +Z = forward, +Y = up, -X = right side (curbside in Three.js RH when facing +Z!).
 * Note: in Three.js RH coordinates, if forward is (0, 0, +1) and up is (0, +1, 0),
 * then `forward × up = (+1, 0, 0)` is LEFT? Wait:
 *   Z × Y = -X! So RIGHT = (-1, 0, 0) = -X, and LEFT = (+1, 0, 0) = +X!
 * Let's verify with `rotation.y = yaw`:
 *   forward = (sin(yaw), 0, cos(yaw))
 *   local +X maps to (cos(yaw), 0, -sin(yaw))
 *   In world (+X east, +Z south): when yaw=0 (facing +Z south), right is WEST (-X), left is EAST (+X).
 *   Indeed local -X = RIGHT (curbside / doors), local +X = LEFT (driver side)!
 */
export const BUS_SEATS: readonly BusSeatSpec[] = [
  // M2 实机精修：中排偏向窗侧 53°，把 z 1.32–1.38 窗立柱推到画面左缘 15% 内（不再压在 35% 处），整扇车窗铺满画面中右部；
  // 前排偏 52°，前后两根窗立柱对称落在画面 12% / 88% 处成取景框；R3 偏 57° 纯观景；
  // L3 只偏 6° 并微抬头 4.6°，左半画面车窗、右上中舱报站屏两相兼顾。
  { id: 'R1', label: '右窗前座', side: 1, anchor: 'seat_R1', localX: -0.82, localY: 0.86, localZ: 1.3, windowYawBias: -0.9 },
  { id: 'R2', label: '右窗中座', side: 1, anchor: 'seat_R2', localX: -0.82, localY: 0.86, localZ: -0.05, windowYawBias: -0.93 },
  { id: 'R3', label: '右窗后座', side: 1, anchor: 'seat_R3', localX: -0.82, localY: 1.06, localZ: -2.45, windowYawBias: -1.0 },
  { id: 'L1', label: '左窗前座', side: -1, anchor: 'seat_L1', localX: 0.82, localY: 0.86, localZ: 1.3, windowYawBias: 0.9 },
  { id: 'L2', label: '左窗中座', side: -1, anchor: 'seat_L2', localX: 0.82, localY: 0.86, localZ: -0.05, windowYawBias: 0.93 },
  {
    id: 'L3',
    label: '左窗后座',
    side: -1,
    anchor: 'seat_L3',
    localX: 0.82,
    localY: 1.06,
    localZ: -2.45,
    windowYawBias: 0.1,
    windowPitchBias: 0.08,
  },
  // IDOK-853：车里其余的座位也能坐（多人同车时随机分座）。左侧中后座、轮罩后两侧座、最后一排五连座。
  { id: 'L4', label: '左窗中后座', side: -1, anchor: 'seat_L4', localX: 0.82, localY: 0.86, localZ: -0.95, windowYawBias: 0.9 },
  { id: 'R5', label: '右窗末座', side: 1, anchor: 'seat_R5', localX: -0.82, localY: 1.06, localZ: -3.35, windowYawBias: -1.0 },
  { id: 'L5', label: '左窗末座', side: -1, anchor: 'seat_L5', localX: 0.82, localY: 1.06, localZ: -3.35, windowYawBias: 1.0 },
  { id: 'B1', label: '后排右窗', side: 1, anchor: 'seat_B1', localX: -0.88, localY: 1.18, localZ: -4.66, windowYawBias: -0.5 },
  { id: 'B2', label: '后排右座', side: 1, anchor: 'seat_B2', localX: -0.44, localY: 1.18, localZ: -4.66, windowYawBias: 0 },
  { id: 'B3', label: '后排中座', side: 1, anchor: 'seat_B3', localX: 0, localY: 1.18, localZ: -4.66, windowYawBias: 0 },
  { id: 'B4', label: '后排左座', side: -1, anchor: 'seat_B4', localX: 0.44, localY: 1.18, localZ: -4.66, windowYawBias: 0 },
  { id: 'B5', label: '后排左窗', side: -1, anchor: 'seat_B5', localX: 0.88, localY: 1.18, localZ: -4.66, windowYawBias: 0.5 },
] as const

export const DEFAULT_BUS_SEAT_ID: BusSeatId = 'R2'

export interface BakedBusStop {
  readonly index: number
  readonly stopId: number
  readonly name: string
  readonly landmark: string
  readonly poleX: number
  readonly poleZ: number
  readonly shelter: boolean
  readonly s: number
  readonly poleS: number
  readonly bayOffset: number
  readonly x: number
  readonly y: number
  readonly z: number
  readonly yaw: number
  readonly boardX: number
  readonly boardZ: number
  readonly exitX: number
  readonly exitZ: number
  readonly signGapM: number
  readonly longErrM?: number
}

export interface BakedBusSignal {
  readonly node: number
  readonly group?: number
  readonly fromNode?: number
  readonly laneId: number
  readonly s: number
  readonly stopLineS: number
}

export interface BakedBusRoute {
  readonly id: BusRouteId
  readonly code: string
  readonly name: string
  readonly subtitle: string
  readonly accent: BusAccent
  /** Real service hours, shown on the map; in game the buses run round the clock. */
  readonly hours: string
  readonly headwaySec: number
  readonly busCount: number
  readonly cruiseSpeedMs: number
  readonly totalLength: number
  readonly stops: readonly BakedBusStop[]
  readonly signals: readonly BakedBusSignal[]
  /** Flat [x0, y0, z0, x1, y1, z1, ...] closed polyline along rightmost motor lanes. */
  readonly points: readonly number[]
}

export interface BakedBusDataset {
  readonly version: number
  readonly generatedBy: string
  readonly routes: readonly BakedBusRoute[]
}

export type BusDoorPhase = 'closed' | 'opening' | 'open' | 'closing'

export type BusMotionState = 'cruising' | 'approaching' | 'dwelling' | 'signal_wait' | 'traffic_wait'

export interface BusVisualState {
  dt: number
  speed: number
  steer: number
  wheelSpin: number
  frontDoorOpen: number
  rearDoorOpen: number
  brakeLight: boolean
  turnSignal: -1 | 0 | 1
  bellActive: boolean
  currentStopName: string
  nextStopName: string
  approaching: boolean
  arriving: boolean
  routeCode: string
  routeSubtitle: string
  accent: BusAccent
  /** 0..1 flash pulse when player taps card / drops coin on boarding */
  fareFlash: number
  /** Whether the player is currently riding this specific bus */
  playerAboard: boolean
}

export type BusLodLevel = 0 | 1 | 2

export interface BusModelHandle {
  readonly root: THREE.Group
  anchor(name: BusAnchorName): THREE.Object3D
  setLod(level: BusLodLevel): void
  animate(state: BusVisualState): void
  dispose(): void
}

export type BusRidePhase = 'idle' | 'boarding' | 'seated' | 'alighting'

export interface BusPlatformUiState {
  visible: boolean
  stopName: string
  landmark: string
  routeCode: string
  accent: BusAccent
  /** Seconds until next bus arrives (0 when stopped with door open). */
  etaSec: number
  /** True when bus is stopped at platform with doors open and player is within boarding range. */
  canBoard: boolean
  /** True if player does not have enough balance in solo mode. */
  insufficientFunds: boolean
  fareYuan: number
  freeTourMode: boolean
  /** Optional second route summary if stop is shared by multiple routes (e.g. 2路 & 11路). */
  altRouteCode?: string
  altEtaSec?: number
}

export interface BusRideUiState {
  active: boolean
  phase: BusRidePhase
  routeCode: string
  accent: BusAccent
  currentStopName: string
  nextStopName: string
  nextLandmark: string
  /** True when dwelling at a stop with doors open */
  doorsOpen: boolean
  /** True when approaching next stop (< 90m) */
  approaching: boolean
  bellRung: boolean
  firstPerson: boolean
  seatId: BusSeatId
  seatLabel: string
  /** Transient fare / arrival toast line inside banner if needed */
  fareNotice: string
}

export interface BusUiCallbacks {
  onBoard(): void
  onPrevSeat(): void
  onNextSeat(): void
  onToggleView(): void
  onBellOrAlight(): void
}

export interface BusUiHandle {
  updatePlatform(state: BusPlatformUiState): void
  updateRide(state: BusRideUiState): void
  dispose(): void
}
