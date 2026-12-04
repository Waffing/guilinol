/**
 * 联机同步的共享时间轴。
 *
 * 一个全局时钟 + 每个角色一份位置缓冲。
 *
 * 为什么必须共享时钟：远端玩家的位置被网络抖动污染，如果每人各算一套播放头，
 * A 可能画在 tick 100、B 画在 tick 102，两个人的相对位置就差了 100ms——
 * 这本身就是「不同步」。共用一个播放头，所有人都在同一刻被绘制。
 *
 * 为什么每个角色仍要独立缓冲：抖动、降频、丢包各自发生，缓冲深度要跟着各自的
 * 发包节奏走，不能一个人网络差就拖慢全场。
 *
 * 关键点：
 *  - 位置包带服务端 tick，客户端按 tick 排队，永远播放一小段延迟之前的时刻。
 *  - 抖动用「tick 差 vs 到达间隔差」的 EMA 估出来，抖得厉害就多缓冲几格。
 *  - 播放头只允许 ±10% 变速追/等上游：不跳帧，也不会累积漂移。
 *  - 缓冲空了才外推，且封顶，避免「滑出去再被拉回来」。
 *  - 载具位姿与人存在同一份样本里：车单独一条时间线一定会和人错开。
 */

/** 服务端 tick 的粒度（ms）。发包上限 20Hz；远端降频时同一 tick 跨多个包。 */
export const TICK_MS = 50
/** 抖动死区：低于这个值不额外缓冲（看不出差别，却白加延迟）。 */
const JITTER_FLOOR_MS = 15
/** 抖动补偿最多多等这么多个 tick。 */
const MAX_EXTRA_TICKS = 2
/** 追帧速率范围。±10% 肉眼不可见；再大就成了「加速跑」。 */
const RATE_MIN = 0.9
const RATE_MAX = 1.1
/** 播放头与目标偏差超过这么多格，判定为断流/重连而不是抖动。 */
const RESET_TICKS = 20
/** 单次推进间隔超过这么久（切后台回来），直接重新对齐。 */
const RESYNC_AFTER_MS = 1000
/** tick 倒退超过这么多 → 换会话。 */
const STALE_TICKS = 8
/** 缓冲里相邻样本间隔超过这么久，中间那段就是没有观测的空洞。
 *  不能用 STALE_TICKS：5Hz 远端丢两个包就有 400ms 间隔，那是正常丢包，
 *  清掉反而让它重新入场。真正的断流是秒级，取 800ms。 */
const GAP_CLEAR_MS = 800
/** 缓冲空时最多外推多久。 */
const MAX_EXTRAPOLATE_MS = 120
/** 每个角色的样本上限：20Hz 下 24 个 = 1.2s 历史。 */
const CAPACITY = 24

const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a))
const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v)

/**
 * 共享时钟：只负责估计「服务端此刻是第几 tick」，全场一个实例。
 * 播放头按角色各自维护（见 createPoseBuffer），因为每条流的发包周期不同。
 */
export function createSyncClock() {
  /** 最新收到的 tick。 */
  let latest = -1
  /** 最新样本到达的本地时间。 */
  let receivedAt = 0
  /** 到达抖动 EMA（ms）。 */
  let jitter = 0

  function reset() {
    latest = -1
    receivedAt = 0
    jitter = 0
  }

  /** 收到服务端 tick 时调用（每帧一次即可，传最大 tick）。 */
  function receive(tick: number, now: number) {
    if (!Number.isFinite(tick) || tick < 0) return
    const previous = latest
    if (latest >= 0 && tick < latest) {
      // 服务端 tick 是绝对时间且单调，倒退只可能是乱序迟到的包。
      // 那时候重置整条时间轴会让全场一起后退（一个迟到包惩罚所有人），
      // 正确做法是直接丢弃：这个时刻的信息已经过期，但对别人仍然有效。
      return
    }
    if (latest >= 0 && tick > latest) {
      const expected = (tick - latest) * TICK_MS
      const actual = now - receivedAt
      // 断流恢复时 actual 会很离谱，那是重置不是抖动
      if (actual > 0 && actual < 1500) {
        jitter += (Math.min(Math.abs(actual - expected), 120) - jitter) * 0.125
      }
    }
    latest = tick
    // 只有「真的往前推进」才刷新到达时刻。同一 tick 会被别人重复喂入，
    // 若每次都刷新 receivedAt，estimate() 会被拽回去（实测偏 -14ms）。
    if (previous !== tick) receivedAt = now
  }

  /** 估计「服务端此刻」的 tick（不含延迟）。全场共用这一个参照系。 */
  function estimate(now: number) {
    if (latest < 0) return 0
    return latest + clamp((now - receivedAt) / TICK_MS, 0, 64)
  }

  /** 网络抖动折算成「多等几格」，各角色共用同一份网络观感。 */
  const jitterTicks = () => Math.min(MAX_EXTRA_TICKS, Math.max(0, jitter - JITTER_FLOOR_MS) / TICK_MS)

  /**
   * 时钟只负责回答「服务端此刻是第几 tick」。
   *
   * 播放头不能放在这里：每条流的发包周期不同（近处 20Hz、AOI 外圈 5Hz），
   * 需要落后的量也不同。放在全局就意味着谁发得快谁定全场延迟，慢的那条
   * 永远拿不到足够缓冲——直接表现为外圈玩家 90% 的帧在原地打颤。
   * 所以播放头跟着 buffer 走，见 createPoseBuffer。
   */
  return {
    receive,
    reset,
    estimate,
    /** 网络抖动折算的额外延迟（格），各 buffer 叠加到自己的基础延迟上。 */
    jitterTicks,
    stats: () => ({latest, jitter: Math.round(jitter)}),
  }
}

export type SyncClock = ReturnType<typeof createSyncClock>

export interface PoseInput {
  x: number
  y: number
  z: number
  yaw: number
  v: number
  /** 载具世界位置；徒步时省略，等于人物位置。 */
  bx?: number
  bz?: number
  byaw?: number
  /** 车身相对人的高度差。 */
  vo?: number
  /** 有载具。 */
  riding?: boolean
}

export interface PosePoint {
  x: number
  y: number
  z: number
  yaw: number
  v: number
  bx: number
  bz: number
  byaw: number
  vo: number
  riding: boolean
}

interface PoseSample extends PosePoint {
  tick: number
}

const blank = (): PosePoint => ({x: 0, y: 0, z: 0, yaw: 0, v: 0, bx: 0, bz: 0, byaw: 0, vo: 0, riding: false})

/**
 * 单个角色的位置缓冲，自带播放头。
 *
 * 播放头必须按角色独立，不能全场共用一个：近处是 20Hz、AOI 外圈是 5Hz，
 * 需要落后的量差好几格。共用一个就等于让最快的那条流决定全场延迟，
 * 慢流永远来不及拿到下一个样本，只能在最后一格上硬外推——实测外圈玩家
 * 43%~92% 的帧在原地打颤，正是要修的「频闪」。
 *
 * 载具位姿和人存在同一个样本里，天然不可能错开。
 */
export function createPoseBuffer() {
  const samples: PoseSample[] = []
  const out = blank()
  /** 这条流相邻样本的最大 tick 跨度。外圈 5Hz 是 4，近处 20Hz 是 1。
   *  既是延迟的依据，也是「多大的间隔才算断流」的依据。 */
  let maxGap = 1
  /** 本角色的播放头（tick，可带小数）。 */
  let head: number | undefined
  /** 上次推进播放头的本地时间。 */
  let drawnAt = 0

  function clear() {
    samples.length = 0
    head = undefined
    drawnAt = 0
  }

  function receive(tick: number, pose: PoseInput, now?: number) {
    if (!Number.isFinite(tick) || tick < 0) return
    // 到达间隔：网络绕路会让样本比发送周期更晚到，延迟得按实际到达算，
    // 否则播放头追到「还没到」的位置只能硬外推。
    if (now !== undefined) {
      if (arrivedAt && now > arrivedAt) {
        const gap = now - arrivedAt
        if (gap < 2000) arriveGap = arriveGap ? arriveGap + (gap - arriveGap) * 0.2 : gap
      }
      arrivedAt = now
    }
    const last = samples[samples.length - 1]
    if (last) {
      // 同一 tick 的重复包：后到的是更新的数据（快照/逐包混流时会出现），
      // 直接覆盖而不是丢弃，否则 last-write-wins 会变成 first-write-wins。
      if (tick === last.tick) {
        last.x = pose.x
        last.y = pose.y
        last.z = pose.z
        last.yaw = pose.yaw
        last.v = pose.v
        last.bx = pose.bx ?? pose.x
        last.bz = pose.bz ?? pose.z
        last.byaw = pose.byaw ?? pose.yaw
        last.vo = pose.vo ?? 0
        last.riding = pose.riding ?? false
        return
      }
      if (tick < last.tick) {
        // 迟到包：落在历史里就丢；倒退太多说明换了会话，整条重建
        if (last.tick - tick > Math.max(STALE_TICKS, Math.ceil(maxGap * 2.5))) clear()
        return
      }
      // 间隔远超这条流自己的发包节奏：中间那段没有观测。保留旧样本会让
      // at() 在「很久以前」和「现在」之间做假插值，画出一个不存在的中间位置。
      // 阈值按自身 maxGap 走：外圈 5Hz 丢两个包是 8 tick，那是正常丢包不是断流。
      const gap = tick - last.tick
      if (gap * TICK_MS > Math.max(GAP_CLEAR_MS, maxGap * 2.5 * TICK_MS)) clear()
      else if (gap < 128) maxGap = Math.max(gap, maxGap - (maxGap - 1) * 0.02)
    }
    samples.push({
      tick,
      x: pose.x,
      y: pose.y,
      z: pose.z,
      yaw: pose.yaw,
      v: pose.v,
      bx: pose.bx ?? pose.x,
      bz: pose.bz ?? pose.z,
      byaw: pose.byaw ?? pose.yaw,
      vo: pose.vo ?? 0,
      riding: pose.riding ?? false,
    })
    if (samples.length > CAPACITY) samples.shift()
  }

  /** 有没有可用样本；调用方据此决定是否退回旧的平滑逻辑。 */
  const ready = () => samples.length > 0

  /** 最新样本的 tick。 */
  const latest = () => (samples.length ? samples[samples.length - 1].tick : -1)

  /** 这条流实际被观测到的到达间隔（ms 的 EMA）。maxGap 只反映发送侧的跨度，
   *  网络绕路导致的额外延迟不体现在里面，所以要用到达间隔兜住。 */
  let arriveGap = 0
  /** 上一个样本的到达本地时间。 */
  let arrivedAt = 0

  /** 本角色要落后多少格。
   *  - 发送侧：自己的发包周期（20Hz → 1 格，5Hz → 4 格）
   *  - 接收侧：实际到达间隔（含网络绕路，比发送周期更能说明「多久才有下一个样本」）
   *  两者取大，再 +1 格留出插值余量，最后叠加共享的网络抖动。 */
  const delayTicks = (jitterTicks = 0) =>
    clamp(Math.round(Math.max(maxGap, arriveGap / TICK_MS)) + 1, 2, 12) + jitterTicks

  /**
   * 推进本角色的播放头。每条流独立调用，返回该画第几 tick。
   *
   * @param now 本地时间（performance.now()）
   * @param estimate 共享时钟给出的「服务端此刻是第几 tick」
   * @param jitterTicks 全局抖动补偿（格）
   */
  function advance(now: number, estimate: number, jitterTicks = 0): number | undefined {
    if (!samples.length) return undefined
    const target = estimate - delayTicks(jitterTicks)
    const elapsed = drawnAt ? Math.max(0, now - drawnAt) : 0
    if (head === undefined || elapsed > RESYNC_AFTER_MS || Math.abs(target - head) > RESET_TICKS) {
      // 首次、切后台回来、或真断流：直接对齐。这是唯一允许跳的地方。
      head = target
      drawnAt = now
      return head
    }
    // 只进不退：迟到包、上游抖动都不该让这个角色往回退一帧，
    // 那一下退步就是玩家眼里的「闪回去」。
    const step = elapsed / TICK_MS
    const rate = clamp(1 + (target - head - step) * 0.05, RATE_MIN, RATE_MAX)
    head = Math.max(head, head + step * rate)
    drawnAt = now
    return head
  }

  function copy(from: PoseSample, to: PosePoint) {
    to.x = from.x
    to.y = from.y
    to.z = from.z
    to.yaw = from.yaw
    to.v = from.v
    to.bx = from.bx
    to.bz = from.bz
    to.byaw = from.byaw
    to.vo = from.vo
    to.riding = from.riding
  }

  /**
   * 在给定 tick 处取值。两端之外分别取端点 / 有上限外推。
   * 返回内部复用对象，需要保留请立刻取值。
   */
  function at(tick: number, to: PosePoint = out): PosePoint | null {
    if (!samples.length) return null
    const last = samples[samples.length - 1]
    const first = samples[0]
    if (tick <= first.tick) {
      copy(first, to)
      return to
    }
    if (tick >= last.tick) {
      const prev = samples[samples.length - 2]
      if (!prev) {
        copy(last, to)
        return to
      }
      const span = (last.tick - prev.tick) * TICK_MS
      const over = Math.min(MAX_EXTRAPOLATE_MS, (tick - last.tick) * TICK_MS)
      // k 必须封顶到 1：按「最后一段位移」外推一整段是合理的，超过一段就是
      // 拿旧速度赌未来。样本间隔很小（1 tick）时 over/span 能到 2.4，
      // 刚停下或急转的人会被推出 2.4 个身位再被拉回来——那一下就是过冲。
      const k = span > 0 ? Math.min(1, over / span) : 0
      to.x = last.x + (last.x - prev.x) * k
      to.y = last.y + (last.y - prev.y) * k
      to.z = last.z + (last.z - prev.z) * k
      to.yaw = last.yaw + wrap(last.yaw - prev.yaw) * k
      to.bx = last.bx + (last.bx - prev.bx) * k
      to.bz = last.bz + (last.bz - prev.bz) * k
      to.byaw = last.byaw + wrap(last.byaw - prev.byaw) * k
      // v 必须随 k 衰减：停下来的人如果还带着最后一格的速度，会一直被判定
      // 成 run，动作和步频都对不上。
      to.v = last.v * (1 - k)
      to.vo = last.vo
      to.riding = last.riding
      return to
    }
    let lo = first
    let hi = last
    for (let i = 1; i < samples.length; i++) {
      if (samples[i].tick >= tick) {
        hi = samples[i]
        lo = samples[i - 1]
        break
      }
    }
    const span = hi.tick - lo.tick
    const f = span > 0 ? clamp((tick - lo.tick) / span, 0, 1) : 0
    to.x = lo.x + (hi.x - lo.x) * f
    to.y = lo.y + (hi.y - lo.y) * f
    to.z = lo.z + (hi.z - lo.z) * f
    to.yaw = lo.yaw + wrap(hi.yaw - lo.yaw) * f
    to.v = lo.v + (hi.v - lo.v) * f
    to.bx = lo.bx + (hi.bx - lo.bx) * f
    to.bz = lo.bz + (hi.bz - lo.bz) * f
    to.byaw = lo.byaw + wrap(hi.byaw - lo.byaw) * f
    to.vo = lo.vo + (hi.vo - lo.vo) * f
    // 上下车是离散状态，不插值
    to.riding = f < 0.5 ? lo.riding : hi.riding
    return to
  }

  return {receive, at, clear, ready, latest, advance, delayTicks, gap: () => maxGap}
}

export type PoseBuffer = ReturnType<typeof createPoseBuffer>
