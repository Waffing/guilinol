import { config, type CombatPacket, type Kind, type Side } from './net'
export type Phase =
  | 'idle'
  | 'guard'
  | 'windup'
  | 'strike'
  | 'recover'
  | 'stagger'
  | 'falling'
  | 'down'
  | 'crawling'
  | 'being_revived'
  | 'reviving'
  | 'rising'
export type Zone = 'head' | 'body'
/** 0 = 前手刺拳 Jab，1 = 后手直拳 Cross，2 = 前手摆拳 Hook（与服务端连招顺序一致） */
export type Step = 0 | 1 | 2

// IDOK-603 拳击节奏（ms）。windup 0–100 → strike 100–160（120 为击打帧，hitdetect 也取这一帧）→ recover → guard。
export const timing = {
  strike: 100,
  impact: 120,
  strikeEnd: 160,
  /** 架势进入 / 退出 */
  stanceIn: 140,
  stanceOut: 260,
  /** 连招窗口之外再多保持架势的时长 */
  guardHold: 400,
  /** 换架（左右前手互换）时双脚的垫步时长 */
  leadSwitch: 170,
  /** 顿帧结束后，姿态时钟追回真实时间的时长 */
  catchUp: 80,
}
const other = (side: Side): Side => (side === 'l' ? 'r' : 'l')

export class Fighter {
  hp = config.hpMax
  down = false
  deadline = 0
  helper = ''
  assistProgress = 0
  helping = ''
  progress = 0
  hpShownUntil = 0
  kind: Kind = 'jab'
  side: Side = 'l'
  punched = -Infinity
  struck = -Infinity
  fallen = -Infinity
  riseWeight = 1
  risen = -Infinity
  dir = 0
  heavy = false
  // —— IDOK-603 动画层（只影响表现，不参与协议）——
  comboStep: Step = 0
  /** 当前架势的前手 / 前脚 */
  lead: Side = 'l'
  leadPrev: Side = 'l'
  leadAt = -Infinity
  /** 最近一拳的起拳时刻：挨打会清 punched，但姿态层要靠它把拳收回去而不是瞬间消失 */
  swungAt = -Infinity
  punchCutAt = -Infinity
  /** 最近一次受击的时间线（出拳会清 struck，姿态层用 reactCutAt 平滑收掉） */
  hitAt = -Infinity
  reactCutAt = -Infinity
  zone: Zone = 'body'
  hitKind: Kind = 'jab'
  /** 本地出拳的目标距离（角色前方 m）与横 / 纵偏移；0 = 空挥 */
  aim = 0
  aimX = 0
  aimY = 0
  moving = false
  stanceFrom = -Infinity
  guardUntil = -Infinity
  /** 顿帧：只冻结姿态时钟，不影响 phase / 物理 / 网络 */
  stopAt = -Infinity
  stopMs = 0
  lastSwing = -Infinity

  /** 受击硬直时长：轻 280，摆拳打身 360，重击（摆拳打头）440 */
  get staggerMs() {
    return this.heavy ? 440 : this.hitKind === 'hook' ? 360 : 280
  }
  /** 架势权重 0–1（线性；姿态层再做缓动） */
  guardLevel(now: number) {
    if (!(now < this.guardUntil)) return 0
    const a = (now - this.stanceFrom) / timing.stanceIn,
      b = (this.guardUntil - now) / timing.stanceOut
    return Math.max(0, Math.min(1, a, b))
  }
  hitstop(at: number, ms: number) {
    this.stopAt = at
    this.stopMs = ms
  }
  /** 姿态时钟：在 stopAt 冻结 stopMs，再用 catchUp 线性追回真实时间 */
  clock(t: number) {
    const a = this.stopAt,
      m = this.stopMs,
      c = timing.catchUp
    if (t <= a || t >= a + m + c) return t
    if (t <= a + m) return a
    return a + ((t - a - m) * (m + c)) / c
  }
  swing(kind: Kind, side: Side, now: number, step?: Step) {
    // 远端先收 windup 再收同一拳的 swing（now-100）：同拳去重，不重复推进连招
    if (Math.abs(now - this.lastSwing) < 200 && kind === this.kind && side === this.side) return
    const gap = now - this.lastSwing
    this.comboStep =
      step ?? (kind === 'hook' ? 2 : gap <= config.comboWindowMs + 150 && this.comboStep === 0 ? 1 : 0)
    const g = this.guardLevel(now),
      lead = this.comboStep === 1 ? other(side) : side
    if (lead !== this.lead) {
      this.leadPrev = this.lead
      this.leadAt = g > 0.05 ? now : -Infinity
      this.lead = lead
    }
    if (now - this.hitAt < this.staggerMs) this.reactCutAt = now
    this.kind = kind
    this.side = side
    this.punched = now
    this.swungAt = now
    this.struck = -Infinity
    this.lastSwing = now
    this.stanceFrom = now - timing.stanceIn * g
    this.guardUntil = now + config.comboWindowMs + timing.guardHold
  }
  receive(p: CombatPacket, now: number, local = false) {
    if (!local) {
      if (p.windup) this.swing(p.windup, p.side ?? 'l', now)
      if (p.swing) this.swing(p.swing, p.side ?? 'l', now - 100)
    }
    if (p.dmg) {
      if (Number.isFinite(this.punched)) this.punchCutAt = now
      this.struck = now
      this.hitAt = now
      this.punched = -Infinity
      this.dir = p.dir ?? 0
      this.heavy = !!p.heavy
      this.zone = p.zone ?? 'body'
      this.hitKind = p.kind ?? (this.heavy ? 'hook' : 'jab')
      this.hpShownUntil = now + config.overheadBarHideSeconds * 1000
      const ms = this.staggerMs
      this.hitstop(now + 28, this.heavy ? 55 : this.hitKind === 'hook' ? 42 : 30)
      // 挨打后半段自然举起架势；本来就在架势里则保持连续
      const g = this.guardLevel(now)
      this.stanceFrom = g > 0 ? now - timing.stanceIn * g : now + 0.45 * ms
      this.guardUntil = Math.max(this.guardUntil, now + ms + 600)
    }
    if (p.dn && !this.down) this.fallen = now
    if (!p.dn && this.down) {
      this.risen = now
      this.riseWeight = this.helper ? 1 - 0.45 * this.progress : 1
    }
    this.hp = p.hp ?? config.hpMax
    this.down = !!p.dn
    this.deadline = now + (p.remaining ?? 0)
    this.helper = p.helper ?? ''
    this.progress = p.progress ?? 0
  }
  phase(now: number, moving: boolean): Phase {
    this.moving = moving
    // 一走动立刻收架（不滑步）；出拳本身照常播放
    if (moving && this.guardUntil > now) this.guardUntil = now
    if (this.down) {
      if (this.helper) return 'being_revived'
      if (now - this.fallen < 320) return 'falling'
      return moving ? 'crawling' : 'down'
    }
    if (now - this.risen < 420) return 'rising'
    if (this.helping) return 'reviving'
    if (now - this.struck < this.staggerMs) return 'stagger'
    const t = now - this.punched
    if (t < timing.strike) return 'windup'
    if (t < timing.strikeEnd) return 'strike'
    if (t < config.punchCooldownMs[this.kind]) return 'recover'
    if (now < this.guardUntil) return 'guard'
    return 'idle'
  }
}
