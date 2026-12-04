/**
 * IDOK-853：公交车队的「权威状态」从哪来。
 *  - 联机且收到服务端的车队广播（t:'bus'，0.5 s 一次）：用服务端的；
 *  - 单人离线、服务端没推、线路数据对不上（客户端旧版本）：本机跑同一份 lib/bus-fleet.mjs。
 * 客户端画车时以这里为准（见 follow.ts），本机的路人车流只能让车稍微落后几米，不能把车卡住。
 */
import {createBusFleet, decodeBus, type BusFleet, type BusFleetBus, type BusFleetContext, type DecodedBus} from '../../../lib/bus-fleet.mjs'
import signalSpecs from '../../../lib/bus-signals.json' with {type: 'json'}
import type {BakedBusDataset} from './types.ts'

export interface AuthorityBus extends DecodedBus {
  /** 状态对应的时刻（全服 epoch ms）；本机车队就是当前时刻。 */
  at: number
}

/** 服务端广播超过这么久没来就退回本机车队。 */
const FEED_STALE_MS = 2500
/** 本机车队固定 10 Hz 推进（168 辆车不跟着帧率跑），两步之间靠 follow.ts 外推。 */
const LOCAL_STEP_SEC = 0.1
const LOCAL_CATCHUP_SEC = 2

export interface BusAuthority {
  readonly local: BusFleet
  /** 正在用服务端车队。 */
  readonly online: boolean
  /** 线路数据和服务端不一致（客户端是旧版本），只能用本机车队。 */
  readonly mismatch: boolean
  /** 第 i 辆车的状态；联机时离玩家太远（服务端没推近况）返回 null。 */
  get(index: number): AuthorityBus | null
  /** 第 i 辆车的大致位置（站台倒计时、远处的车用）。 */
  sAt(index: number, nowMs: number): number
  step(dt: number, epochSec: number, ctx: BusFleetContext): void
  dispose(): void
}

export function createBusAuthority(dataset: BakedBusDataset, epochSec: number): BusAuthority {
  const local = createBusFleet(dataset, signalSpecs as never, epochSec)
  const n = local.buses.length
  const near: (AuthorityBus | null)[] = new Array(n).fill(null)
  const nearRecv = new Float64Array(n)
  const farS = new Float64Array(n).fill(NaN)
  let farAt = 0
  let feedRecv = -Infinity
  let mismatch = false
  let wasOnline = false
  let localDebt = 0
  let localAt = epochSec * 1000
  const scratch: AuthorityBus[] = local.buses.map(() => ({index: 0, s: 0, v: 0, motion: 'cruising', doorPhase: 'closed', door: 0, stop: -1, next: 0, lateSec: 0, at: 0}))

  const onFeed = (event: Event) => {
    const msg = (event as CustomEvent).detail as {k?: string; at?: number; b?: unknown[]; all?: number[]} | undefined
    if (!msg || typeof msg.at !== 'number') return
    if (msg.k !== local.key) { mismatch = true; return }
    mismatch = false
    const recv = performance.now()
    feedRecv = recv
    for (const row of msg.b ?? []) {
      const d = decodeBus(row)
      if (!d || d.index < 0 || d.index >= n) continue
      near[d.index] = {...d, at: msg.at}
      nearRecv[d.index] = recv
    }
    if (Array.isArray(msg.all) && msg.all.length === n) {
      for (let i = 0; i < n; i++) farS[i] = Number(msg.all[i]) / 10
      farAt = msg.at
    }
  }
  window.addEventListener('glol:bus-net', onFeed)

  const isOnline = () => !mismatch && performance.now() - feedRecv < FEED_STALE_MS

  function nextAfter(bus: BusFleetBus, s: number): number {
    const L = bus.line.total
    let best = 0, bestD = Infinity
    for (const stop of bus.line.stops) {
      const d = (((stop.s - s - 0.5) % L) + L) % L
      if (d < bestD) { bestD = d; best = stop.index }
    }
    return best
  }

  /** 服务端断了：本机车队从服务端最后的状态接着跑，车不会跳回时刻表位置。 */
  function adoptRemote() {
    for (let i = 0; i < n; i++) {
      // 只认断线前最后一批近况；更早见过、后来开远了的车用全城位置
      const r = feedRecv - nearRecv[i] < 1000 ? near[i] : null
      const bus = local.buses[i] as BusFleetBus
      if (r) {
        bus.s = r.s
        bus.v = r.v
        bus.next = r.next
        if (r.stop >= 0) {
          bus.mode = 'dwell'
          bus.stop = r.stop
          bus.doorPhase = r.doorPhase
          bus.door = r.door
          bus.dwellLeft = 3
        } else {
          bus.mode = 'run'
          bus.stop = -1
          bus.doorPhase = 'closed'
          bus.door = 0
        }
      } else if (Number.isFinite(farS[i])) {
        Object.assign(bus, { mode: 'run', stop: -1, doorPhase: 'closed', door: 0 })
        bus.next = nextAfter(bus, farS[i])
        bus.s = farS[i]
      }
      local.moveTo(bus, bus.s)
    }
  }

  return {
    local,
    get online() { return isOnline() },
    get mismatch() { return mismatch },
    get(index) {
      if (isOnline()) {
        const r = near[index]
        return r && performance.now() - nearRecv[index] < FEED_STALE_MS ? r : null
      }
      const bus = local.buses[index]
      const out = scratch[index]
      out.index = index
      out.s = bus.s
      out.v = bus.v
      out.motion = (['cruising', 'approaching', 'dwelling', 'signal_wait', 'traffic_wait', 'player_wait'] as const)[bus.motion] ?? 'cruising'
      out.doorPhase = bus.doorPhase
      out.door = bus.door
      out.stop = bus.stop
      out.next = bus.next
      out.lateSec = bus.lateSec
      out.at = localAt
      return out
    },
    sAt(index, nowMs) {
      if (!isOnline()) return local.buses[index].s
      const line = local.buses[index].line
      const r = near[index]
      if (r && performance.now() - nearRecv[index] < FEED_STALE_MS) return r.s
      if (!Number.isFinite(farS[index])) return local.buses[index].s
      // 5 s 一次的全城位置：按平均车速外推
      const avg = line.total / Math.max(60, line.headwaySec * line.busCount)
      const s = farS[index] + avg * Math.max(0, Math.min(10, (nowMs - farAt) / 1000))
      return ((s % line.total) + line.total) % line.total
    },
    step(dt, epochSec, ctx) {
      const online = isOnline()
      if (wasOnline && !online) adoptRemote()
      wasOnline = online
      if (online) { localDebt = 0; return }
      localDebt = Math.min(LOCAL_CATCHUP_SEC, localDebt + dt)
      while (localDebt >= LOCAL_STEP_SEC) {
        localDebt -= LOCAL_STEP_SEC
        local.step(LOCAL_STEP_SEC, epochSec - localDebt, ctx)
        localAt = (epochSec - localDebt) * 1000
      }
    },
    dispose() { window.removeEventListener('glol:bus-net', onFeed) },
  }
}
