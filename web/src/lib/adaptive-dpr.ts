export interface AdaptiveDprBounds {
  min: number
  max: number
}

export interface AdaptiveDprOptions {
  mobile: boolean
  windowFrames?: number
  downThresholdMs?: number
  hardDownThresholdMs?: number
  upThresholdMs?: number
  downStep?: number
  upStep?: number
  downCooldownMs?: number
  upCooldownMs?: number
  upConsecutiveWindows?: number
  oscillationLockMs?: number
  cpuBoundRatio?: number
}

export interface AdaptiveDprSample {
  elapsedMs: number
  mainMs: number
  nowMs: number
  currentDpr: number
  bounds: AdaptiveDprBounds
}

const roundDpr = (v: number) => Math.round(v * 20) / 20

/**
 * Hysteresis + CPU-bottleneck-aware adaptive DPR controller (IDOK-672).
 *
 * Key invariants:
 * - Never steps DPR down on pure CPU stalls (dropping pixel ratio blurs without raising FPS).
 * - Uses reachable 60Hz up-thresholds (< 18.5ms mobile / < 17.5ms desktop) with 2 consecutive calm
 *   windows so DPR can actually recover without oscillating.
 * - Locks the upper DPR ceiling temporarily if a down->up->down ping-pong occurs.
 */
export class AdaptiveDprController {
  private readonly windowFrames: number
  private readonly downThresholdMs: number
  private readonly hardDownThresholdMs: number
  private readonly upThresholdMs: number
  private readonly downStep: number
  private readonly upStep: number
  private readonly downCooldownMs: number
  private readonly upCooldownMs: number
  private readonly upConsecutiveWindows: number
  private readonly oscillationLockMs: number
  private readonly cpuBoundRatio: number

  private winFrameSum = 0
  private winMainSum = 0
  private winCount = 0
  private fastStreak = 0
  private lastAdjustAt = -Infinity
  private lastDirection: -1 | 0 | 1 = 0
  private lockedCeiling = Infinity
  private lockUntil = -Infinity

  constructor(options: AdaptiveDprOptions) {
    const m = options.mobile
    this.windowFrames = options.windowFrames ?? 30
    this.downThresholdMs = options.downThresholdMs ?? (m ? 28 : 22)
    this.hardDownThresholdMs = options.hardDownThresholdMs ?? (m ? 48 : 40)
    this.upThresholdMs = options.upThresholdMs ?? (m ? 18.5 : 17.5)
    this.downStep = options.downStep ?? 0.1
    this.upStep = options.upStep ?? 0.1
    this.downCooldownMs = options.downCooldownMs ?? (m ? 5000 : 3500)
    this.upCooldownMs = options.upCooldownMs ?? (m ? 8000 : 6000)
    this.upConsecutiveWindows = options.upConsecutiveWindows ?? 2
    this.oscillationLockMs = options.oscillationLockMs ?? 30000
    this.cpuBoundRatio = options.cpuBoundRatio ?? 0.72
  }

  reset(): void {
    this.winFrameSum = 0
    this.winMainSum = 0
    this.winCount = 0
    this.fastStreak = 0
  }

  noteExternalChange(nowMs: number): void {
    this.reset()
    this.lastAdjustAt = nowMs
  }

  sample(input: AdaptiveDprSample): number | null {
    const {elapsedMs, mainMs, nowMs, currentDpr, bounds} = input
    if (!(elapsedMs > 0 && elapsedMs < 150)) return null
    this.winFrameSum += elapsedMs
    if (mainMs > 0 && mainMs < 150) this.winMainSum += mainMs
    this.winCount++
    if (this.winCount < this.windowFrames) return null

    const avgMs = this.winFrameSum / this.winCount
    const avgMainMs = this.winMainSum / this.winCount
    this.winFrameSum = 0
    this.winMainSum = 0
    this.winCount = 0

    if (nowMs >= this.lockUntil) this.lockedCeiling = Infinity
    const effectiveMax = Math.min(bounds.max, this.lockedCeiling)
    const cpuBound = avgMainMs > 0 && avgMainMs >= avgMs * this.cpuBoundRatio

    if (avgMs > this.downThresholdMs) {
      this.fastStreak = 0
      if (cpuBound && avgMs < this.hardDownThresholdMs) return null
      if (currentDpr <= bounds.min + 0.01) return null
      if (nowMs - this.lastAdjustAt < this.downCooldownMs) return null
      const next = roundDpr(Math.max(bounds.min, currentDpr - this.downStep))
      if (Math.abs(next - currentDpr) < 0.01) return null
      if (this.lastDirection === 1 && nowMs - this.lastAdjustAt < this.oscillationLockMs) {
        this.lockedCeiling = next
        this.lockUntil = nowMs + this.oscillationLockMs
      }
      this.lastDirection = -1
      this.lastAdjustAt = nowMs
      return next
    }

    if (avgMs < this.upThresholdMs) {
      this.fastStreak++
      if (this.fastStreak < this.upConsecutiveWindows) return null
      if (currentDpr >= effectiveMax - 0.01) return null
      if (nowMs - this.lastAdjustAt < this.upCooldownMs) return null
      const next = roundDpr(Math.min(effectiveMax, currentDpr + this.upStep))
      if (Math.abs(next - currentDpr) < 0.01) return null
      this.fastStreak = 0
      this.lastDirection = 1
      this.lastAdjustAt = nowMs
      return next
    }

    this.fastStreak = 0
    return null
  }
}

export function initialAdaptiveDpr(bounds: AdaptiveDprBounds, mobile: boolean): number {
  if (!mobile) return bounds.max
  return roundDpr(Math.min(bounds.max, Math.max(bounds.min, 1.0)))
}
