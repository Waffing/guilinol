// Types for lib/bus-fleet.mjs (IDOK-853 authoritative bus fleet, shared by rt and the offline client).

export type BusFleetMotion = 'cruising' | 'approaching' | 'dwelling' | 'signal_wait' | 'traffic_wait' | 'player_wait'
export type BusFleetDoorPhase = 'closed' | 'opening' | 'open' | 'closing'

export interface BusSignalSpec {
  node: number
  group?: number
  offset: number
  phases: {lanes: number[]; green: number; yellow: number; allRed?: number}[]
}

export interface BusFleetLine {
  readonly index: number
  readonly id: string
  readonly code: string
  readonly name: string
  readonly total: number
  readonly headwaySec: number
  readonly busCount: number
  readonly cruise: number
  readonly stops: readonly {index: number; name: string; s: number; x: number; z: number}[]
}

export interface BusFleetBus {
  readonly index: number
  readonly id: string
  readonly line: BusFleetLine
  readonly slot: number
  s: number
  v: number
  x: number
  z: number
  ux: number
  uz: number
  mode: 'run' | 'dwell'
  /** Index into BUS_MOTION. */
  motion: number
  door: number
  doorPhase: BusFleetDoorPhase
  /** Stop index while dwelling, else -1 (indexes follow the route's stop order). */
  stop: number
  next: number
  dwellLeft: number
  lateSec: number
  waitSec: number
  ghostM: number
  riders: number
  ghosts: number
  resyncs: number
  holds: number
}

export interface BusFleetContext {
  signalTime?: number
  players?: readonly {x: number; z: number}[]
  hold?(bus: BusFleetBus): boolean
  riders?(bus: BusFleetBus): number
  watched?(bus: BusFleetBus): boolean
}

export interface BusFleet {
  readonly key: string
  readonly lines: readonly BusFleetLine[]
  readonly buses: readonly BusFleetBus[]
  readonly byId: ReadonlyMap<string, BusFleetBus>
  readonly stats: {ticks: number; ghosts: number; resyncs: number; watchdog: number; startedAt: number}
  step(dt: number, epochSec: number, ctx?: BusFleetContext): void
  resync(bus: BusFleetBus, epochSec: number): void
  moveTo(bus: BusFleetBus, s: number): void
}

export interface DecodedBus {
  index: number
  s: number
  v: number
  motion: BusFleetMotion
  doorPhase: BusFleetDoorPhase
  door: number
  stop: number
  next: number
  lateSec: number
}

export declare const BUS_FLEET: Readonly<Record<string, number>>
export declare const BUS_MOTION: readonly BusFleetMotion[]
export declare const DOOR_PHASES: readonly BusFleetDoorPhase[]
export declare function loopSec(route: {headwaySec: number; busCount: number}): number
export declare function scheduledS(line: BusFleetLine, slot: number, epochSec: number): number
export declare function createSignalPlan(specs?: readonly BusSignalSpec[]): {size: number; color(node: number, lane: number, time: number): 'green' | 'yellow' | 'red' | null}
export declare function fleetKey(dataset: {routes?: readonly unknown[]}): string
export declare function createBusFleet(dataset: unknown, signalSpecs: readonly BusSignalSpec[], epochSec: number): BusFleet
export declare function encodeBus(bus: BusFleetBus): number[]
export declare function decodeBus(row: unknown): DecodedBus | null
export declare function fleetAdminState(fleet: BusFleet, epochSec: number): unknown
