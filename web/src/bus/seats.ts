/**
 * IDOK-853：公交座位。
 *  - 乘客在位置包里报 bu = "<车序号>.<座位号>.<阶段>"（b 上车 / s 坐着 / a 下车），旁人据此把他画在那个座位上；
 *  - 上车时在空座里随机挑一个；两人挑到同一个座位，后坐下的人换座。
 */
import type * as THREE from 'three'
import {BUS_SEATS} from './types.ts'

export type RiderPhase = 'b' | 's' | 'a'

export interface RemoteRider {
  bus: number
  seat: number
  phase: RiderPhase
  /** 第一次看到他坐在这个座位的时刻（performance.now）。 */
  since: number
}

const riders = new Map<string, RemoteRider>()

export function parseBu(bu: unknown): {bus: number; seat: number; phase: RiderPhase} | null {
  if (typeof bu !== 'string') return null
  const m = /^(\d{1,4})\.(\d{1,2})\.([bsa])$/.exec(bu)
  if (!m) return null
  const seat = Number(m[2])
  if (seat >= BUS_SEATS.length) return null
  return {bus: Number(m[1]), seat, phase: m[3] as RiderPhase}
}

/** net-players 收到别人的位置包时调用（bu 缺省 = 不在车上）。 */
export function noteRemoteRider(id: string, bu: unknown): RemoteRider | null {
  const parsed = parseBu(bu)
  if (!parsed) { riders.delete(id); return null }
  const prev = riders.get(id)
  if (prev && prev.bus === parsed.bus && prev.seat === parsed.seat) { prev.phase = parsed.phase; return prev }
  const next = {...parsed, since: performance.now()}
  riders.set(id, next)
  return next
}

export function forgetRemoteRider(id: string): void {
  riders.delete(id)
}

export function clearRemoteRiders(): void {
  riders.clear()
}

/** 这辆车上别人占着的座位 → 最早坐下的时刻。 */
export function occupiedSeats(bus: number): Map<number, number> {
  const out = new Map<number, number>()
  for (const r of riders.values()) {
    if (r.bus !== bus) continue
    const prev = out.get(r.seat)
    if (prev === undefined || r.since < prev) out.set(r.seat, r.since)
  }
  return out
}

/** 在空座里随机挑一个（都满了就随便挑）；rand 可注入，测试用。 */
export function pickSeat(bus: number, rand: () => number = Math.random, exclude = -1): number {
  const taken = occupiedSeats(bus)
  const free: number[] = []
  for (let i = 0; i < BUS_SEATS.length; i++) if (!taken.has(i) && i !== exclude) free.push(i)
  const pool = free.length ? free : BUS_SEATS.map((_, i) => i).filter(i => i !== exclude)
  return pool[Math.min(pool.length - 1, Math.floor(rand() * pool.length))]
}

/** 座位世界坐标解析器（公交运行时注册）：画得出这辆车就返回 true。 */
export type SeatResolver = (bus: number, seat: number, position: THREE.Vector3, quaternion: THREE.Quaternion) => boolean
let resolver: SeatResolver | null = null
export function setSeatResolver(fn: SeatResolver | null): void {
  resolver = fn
}
export function resolveSeat(bus: number, seat: number, position: THREE.Vector3, quaternion: THREE.Quaternion): boolean {
  return resolver ? resolver(bus, seat, position, quaternion) : false
}
