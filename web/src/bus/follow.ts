/**
 * IDOK-853：客户端画出来的公交车跟着权威车队走（authority.ts）。
 *
 * 权威车队不知道本机的路人车流。前面有本机的车挡着时，画出来的车可以落后权威位置一点（最多 33 m、5 s），
 * 再久就直接穿过去追上，所以本机的任何东西都不能把车卡住（以前蹭到绿化带、路边停的车就停在原地）。
 * 停站、开关门、红灯都以权威状态为准；车追上权威位置以后才开门。
 */
import type {AuthorityBus} from './authority.ts'
import type {BusAgentState} from './schedule.ts'

/** 落后权威位置超过这么多就不再给本机车流让路。 */
export const FOLLOW_MAX_LAG_M = 33
/** 被本机车流挡住超过这么久就不再让路。 */
export const FOLLOW_MAX_BLOCK_SEC = 5
/** 和权威位置差这么多直接跳过去（刚出现、服务器重启、断线重连）。 */
const SNAP_M = 54
/** 一帧超过这么久（低帧率、切回标签页）：直接对齐权威位置，否则会越落越远、错过停站开门。 */
const SLOW_FRAME_SEC = 0.25
const GHOST_SEC = 8
const ACCEL = 2.7
const DECEL = 3.6

export interface FollowState {
  lagBlockSec: number
  ghostSec: number
  /** 上一帧是否被本机车流限速（调试 / 测试用）。 */
  yielding: boolean
}

export function createFollowState(): FollowState {
  return {lagBlockSec: 0, ghostSec: 0, yielding: false}
}

/**
 * 推进一辆车的显示状态。`ahead` 返回车头前本机障碍物的距离（m，无障碍为 Infinity）。
 * 返回车实际走了多少米。
 */
export function followAuthority(
  agent: BusAgentState,
  a: AuthorityBus,
  dt: number,
  nowMs: number,
  state: FollowState,
  ahead?: (agent: BusAgentState) => number,
): number {
  const poly = agent.polyline
  const stops = poly.route.stops
  const extrap = a.stop >= 0 || a.doorPhase !== 'closed' ? 0 : Math.max(0, Math.min(1.2, (nowMs - a.at) / 1000))
  // 外推：在减速（进站、等灯、跟车）就按刹车外推，进站不越过站点，免得停站时车往回跳
  const braking = a.motion === 'approaching' || a.motion === 'signal_wait' || a.motion === 'traffic_wait' || a.motion === 'player_wait'
  let ahead0 = braking ? Math.min(a.v * extrap - 1.1 * extrap * extrap, (a.v * a.v) / 4.4) : a.v * extrap
  if (a.motion === 'approaching') ahead0 = Math.min(ahead0, poly.forwardDist(a.s, stops[a.next].s))
  const target = a.at ? poly.wrap(a.s + Math.max(0, ahead0)) : a.s
  const prevS = agent.s
  let err = poly.signedDist(agent.s, target)

  if (agent.coasting || dt > SLOW_FRAME_SEC || Math.abs(err) > SNAP_M || err < -25) {
    agent.s = target
    agent.speed = a.v
    agent.coasting = false
    state.lagBlockSec = 0
    state.ghostSec = 0
    err = 0
  }

  // 想要的速度：权威车速 + 追赶量；本机跑到权威前面了就停下等它
  let desired = err < -0.5 ? 0 : Math.max(0, a.v + Math.max(-3, Math.min(5, err * 0.9)))
  // 追近停着（或很慢）的权威位置时按舒适减速度收住，不在最后一帧急停
  if (desired > 0) desired = Math.min(desired, a.v + Math.sqrt(2 * 2.4 * Math.max(0, err)))
  state.yielding = false
  state.ghostSec = Math.max(0, state.ghostSec - dt)
  if (ahead && state.ghostSec <= 0 && desired > 0) {
    const obs = ahead(agent)
    if (obs < 40) {
      const net = obs - 3.2
      const cap = net <= 0.05 ? 0 : Math.sqrt(2 * 2.5 * net)
      if (cap < desired) {
        if (err < FOLLOW_MAX_LAG_M && state.lagBlockSec < FOLLOW_MAX_BLOCK_SEC) {
          desired = cap
          state.yielding = true
          if (agent.speed < 0.3) state.lagBlockSec += dt
        } else {
          state.ghostSec = GHOST_SEC
          state.lagBlockSec = 0
        }
      }
    }
  }
  if (!state.yielding) state.lagBlockSec = Math.max(0, state.lagBlockSec - dt * 0.5)

  const prevSpeed = agent.speed
  agent.speed = agent.speed < desired ? Math.min(desired, agent.speed + ACCEL * dt) : Math.max(desired, agent.speed - DECEL * dt)
  let step = agent.speed * dt
  // 不超过权威位置（停站时正好停在站点上）
  if (step > err + 0.05) step = Math.max(0, err)
  agent.s = poly.wrap(agent.s + step)
  const gap = poly.signedDist(agent.s, a.s)
  const caught = Math.abs(gap) < 1.5

  if (a.stop >= 0 && caught) {
    if (gap > 0) agent.s = a.s
    agent.speed = 0
    agent.atStopIndex = a.stop
    agent.nextStopIndex = a.stop
    agent.lastDepartedStopIndex = -1
    agent.doorPhase = a.doorPhase
    agent.frontDoorOpen = a.door
    agent.rearDoorOpen = a.door
    agent.motion = 'dwelling'
    agent.turnSignal = a.doorPhase === 'closing' ? -1 : 1
    agent.brakeLight = true
  } else {
    agent.atStopIndex = -1
    agent.nextStopIndex = a.stop >= 0 ? a.stop : a.next
    agent.lastDepartedStopIndex = a.stop >= 0 ? (a.stop - 1 + stops.length) % stops.length : (a.next - 1 + stops.length) % stops.length
    agent.doorPhase = 'closed'
    agent.frontDoorOpen = 0
    agent.rearDoorOpen = 0
    agent.motion = state.yielding ? 'traffic_wait' : caught ? (a.motion === 'dwelling' ? 'approaching' : a.motion === 'player_wait' ? 'traffic_wait' : a.motion) : 'cruising'
    const toStop = poly.forwardDist(agent.s, stops[agent.nextStopIndex].s)
    agent.turnSignal = toStop < 36 ? 1 : 0
    agent.brakeLight = agent.speed < prevSpeed - 0.01 || agent.speed < 0.25
  }
  agent.trafficStuckSec = state.lagBlockSec

  const moved = poly.forwardDist(prevS, agent.s)
  const travelled = moved > poly.totalLength / 2 ? 0 : moved
  agent.wheelSpin = (agent.wheelSpin + travelled / 0.48) % (Math.PI * 2)
  poly.sample(agent.s, agent.pose)
  const rawSteer = Math.max(-0.42, Math.min(0.42, -agent.pose.curvature * 5.8))
  agent.steer += (rawSteer - agent.steer) * Math.min(1, dt * 8)
  return travelled
}

/** 离玩家很远、不画的车：只更新位置（站台倒计时用）。 */
export function coastTo(agent: BusAgentState, s: number, next: number): void {
  agent.coasting = true
  agent.s = s
  agent.speed = agent.polyline.route.cruiseSpeedMs * 0.7
  agent.atStopIndex = -1
  agent.nextStopIndex = next
  agent.doorPhase = 'closed'
  agent.frontDoorOpen = 0
  agent.rearDoorOpen = 0
  agent.motion = 'cruising'
  agent.polyline.sample(s, agent.pose)
}
