import type { DrinkSoundId } from '../audio/catalog.ts'
import type { CraftDrinkRecipe, PrepSlotSpec } from './recipes.ts'
import {
  evaluateCupQuality,
  evaluatePrepScore,
  evaluateShakeBeatScore,
  evaluateZoneScore,
  type CupQualityReport,
  type StepVerdict,
} from './scoring.ts'

export type CraftStage = 'prep' | 'pour' | 'finish' | 'seal' | 'serve'

export const CRAFT_STEP_LOCK_SEC = 0.22
export const CRAFT_TEST_POUR_THRESHOLD = 0.15
export const CRAFT_DUMP_HOLD_SEC = 0.5
export const CRAFT_BOUNCE_DURATION_SEC = 0.38

export interface CraftCupCompletion {
  readonly ticketId: string
  readonly recipe: CraftDrinkRecipe
  readonly report: CupQualityReport
  readonly craftDurationSec: number
}

export interface CraftBenchSnapshot {
  readonly ticketId: string
  readonly recipe: CraftDrinkRecipe
  readonly stage: CraftStage
  readonly locked: boolean
  readonly lockRemainingSec: number
  readonly paused: boolean
  readonly craftDurationSec: number
  /** ① 备料：各料槽已点计数（与 recipe.prepSlots 1:1 对应） */
  readonly prepCounts: readonly number[]
  readonly prepScore: number | null
  readonly prepVerdict: StepVerdict | null
  readonly prepAllSatisfied: boolean
  readonly lastAddedSlotIndex: number | null
  readonly bounceProgress: number
  /** ② 注液 / 旋打冰淇淋 */
  readonly pourLevel: number
  readonly pourHolding: boolean
  readonly pourLocked: boolean
  readonly pourTestHint: boolean
  readonly pourScore: number | null
  readonly pourVerdict: StepVerdict | null
  /** ③ 调（摇杯节拍 / 萃取点缀按住 / 跳过） */
  readonly finishProgress: number
  readonly finishBeatsDone: number
  readonly finishBeatsTarget: number
  readonly finishHolding: boolean
  readonly finishLocked: boolean
  readonly finishScore: number | null
  readonly finishVerdict: StepVerdict | null
  readonly lastBeatVerdict: StepVerdict | null
  /** ④ 封口（单程游标） */
  readonly sealRunning: boolean
  readonly sealCursor: number
  readonly sealLocked: boolean
  readonly sealScore: number | null
  readonly sealVerdict: StepVerdict | null
  /** ⑤ 出杯预览 */
  readonly previewReport: CupQualityReport | null
  /** 倒掉废杯按住进度 0..1（需按住 0.5s） */
  readonly dumpHoldProgress: number
  /** 3D 精细杯体分步显示状态（直接映射 IDOK-317 setStageVisual + setFillRatio） */
  readonly cupVisual: {
    readonly fillRatio: number
    readonly showIce: boolean
    readonly showToppings: boolean
    readonly showLid: boolean
    readonly showStraw: boolean
    readonly showSleeve: boolean
    readonly swirlSpin: number
  }
}

/**
 * 奶茶实感制作台纯状态机（零 DOM / Three.js 依赖）：
 * 固定 4 步（① 备料点数 -> ② 按住注液/打旋 -> ③ 116 BPM 摇杯/按住萃取点缀/跳过 -> ④ 单程游标封口）+ ⑤ 叫号出杯。
 * 内置全部防误触：步间 220ms 锁、试倒 <0.15 允许续倒、每料格上限 目标+2、倒掉需按住 0.5s、切后台暂停计时。
 */
export class CraftBenchSession {
  readonly ticketId: string
  readonly recipe: CraftDrinkRecipe

  private stage: CraftStage = 'prep'
  private lockTimer = 0
  private paused = false
  private craftDurationSec = 0

  private prepCounts: number[]
  private prepScore: number | null = null
  private prepVerdict: StepVerdict | null = null
  private lastAddedSlotIndex: number | null = null
  private bounceElapsed = CRAFT_BOUNCE_DURATION_SEC

  private pourLevel = 0
  private pourHolding = false
  private pourHoldSec = 0
  private pourLocked = false
  private pourTestHint = false
  private pourScore: number | null = null
  private pourVerdict: StepVerdict | null = null
  private pourSoundFired = false

  private finishProgress = 0
  private finishBeatsDone = 0
  private finishBeatScores: number[] = []
  private finishHolding = false
  private finishLocked = false
  private finishScore: number | null = null
  private finishVerdict: StepVerdict | null = null
  private lastBeatVerdict: StepVerdict | null = null
  private finishSoundFired = false

  private sealRunning = false
  private sealCursor = 0
  private sealLocked = false
  private sealScore: number | null = null
  private sealVerdict: StepVerdict | null = null

  private dumpHolding = false
  private dumpHoldSec = 0
  private swirlSpin = 0

  private readonly pendingSounds: DrinkSoundId[] = []

  constructor(ticketId: string, recipe: CraftDrinkRecipe) {
    this.ticketId = ticketId
    this.recipe = recipe
    this.prepCounts = recipe.prepSlots.map(() => 0)
  }

  private queueSound(id: DrinkSoundId): void {
    this.pendingSounds.push(id)
  }

  private enterStage(next: CraftStage, lock = true): void {
    this.stage = next
    this.lockTimer = lock ? CRAFT_STEP_LOCK_SEC : 0
  }

  setPaused(paused: boolean): void {
    this.paused = Boolean(paused)
    if (this.paused) {
      this.pourHolding = false
      this.finishHolding = false
      this.dumpHolding = false
      this.dumpHoldSec = 0
    }
  }

  /** ① 备料：点按指定料格（0..3），上限 目标数 + 2。 */
  tapPrepSlot(slotIndex: number): boolean {
    if (this.paused || this.stage !== 'prep' || this.lockTimer > 0) return false
    const slot: PrepSlotSpec | undefined = this.recipe.prepSlots[slotIndex]
    if (!slot) return false
    const cur = this.prepCounts[slotIndex] ?? 0
    if (cur >= slot.maxCount) {
      this.queueSound('action_reject')
      return false
    }
    this.prepCounts[slotIndex] = cur + 1
    this.lastAddedSlotIndex = slotIndex
    this.bounceElapsed = 0
    this.queueSound(slot.soundId)
    return true
  }

  /** ① 备料确认进入 ② 注液/打旋。 */
  confirmPrep(): boolean {
    if (this.paused || this.stage !== 'prep' || this.lockTimer > 0) return false
    const targets = this.recipe.prepSlots.map(s => s.targetCount)
    const score = evaluatePrepScore(targets, this.prepCounts)
    this.prepScore = score
    this.prepVerdict = score >= 0.85 ? 'perfect' : score >= 0.58 ? 'good' : 'miss'
    this.queueSound(this.prepVerdict === 'perfect' ? 'staff_step_done' : 'cup_drop')
    this.enterStage('pour', true)
    return true
  }

  /** ② 开始按住注液 / 打冰淇淋。 */
  startPour(): boolean {
    if (this.paused || this.stage !== 'pour' || this.lockTimer > 0 || this.pourLocked) return false
    this.pourHolding = true
    this.pourTestHint = false
    if (!this.pourSoundFired) {
      this.pourSoundFired = true
      this.queueSound(this.recipe.pour.soundId)
    }
    return true
  }

  /** ② 松手锁液位；若液面 < 0.15 仅算试倒不锁死，可继续按住补倒。 */
  releasePour(): boolean {
    if (!this.pourHolding) return false
    this.pourHolding = false
    if (this.stage !== 'pour' || this.pourLocked) return false
    if (this.pourLevel < CRAFT_TEST_POUR_THRESHOLD) {
      this.pourTestHint = true
      this.pourSoundFired = false
      return true
    }
    return this.lockPourAt(this.pourLevel)
  }

  /** 确定性接口（用于单测与探针）：直接锁定注液液位。 */
  lockPourAt(level: number): boolean {
    if (this.stage !== 'pour' || this.pourLocked) return false
    const clamped = Math.max(0, Math.min(1, Number.isFinite(level) ? level : 0))
    this.pourLevel = clamped
    this.pourHolding = false
    this.pourLocked = true
    this.pourTestHint = false
    const res = evaluateZoneScore(clamped, this.recipe.pour.zoneMin, this.recipe.pour.zoneMax)
    this.pourScore = res.score
    this.pourVerdict = res.verdict
    this.queueSound(res.verdict === 'perfect' ? 'pour_perfect' : 'staff_step_done')
    if (this.recipe.finish.kind === 'skip') {
      this.finishLocked = true
      this.finishScore = 1
      this.finishVerdict = 'perfect'
      this.enterStage('seal', true)
    } else {
      this.enterStage('finish', true)
    }
    return true
  }

  /** ③ 摇杯节拍拍打（跟随 BGM 116 BPM `beatPhase` 0..1）。 */
  tapShakeBeat(beatPhase = 0): boolean {
    if (this.paused || this.stage !== 'finish' || this.lockTimer > 0 || this.finishLocked) return false
    if (this.recipe.finish.kind !== 'shake') return false
    const target = Math.max(1, this.recipe.finish.targetBeats)
    const evalBeat = evaluateShakeBeatScore(beatPhase)
    this.finishBeatScores.push(evalBeat.score)
    this.finishBeatsDone += 1
    this.lastBeatVerdict = evalBeat.verdict
    this.finishProgress = Math.min(1, this.finishBeatsDone / target)
    this.queueSound('shaker_shake')
    if (this.finishBeatsDone >= target) {
      const avg = this.finishBeatScores.reduce((a, b) => a + b, 0) / this.finishBeatScores.length
      this.finishScore = Math.round(avg * 1000) / 1000
      this.finishVerdict = avg >= 0.85 ? 'perfect' : avg >= 0.62 ? 'good' : 'miss'
      this.finishLocked = true
      this.queueSound(this.finishVerdict === 'perfect' ? 'pour_perfect' : 'staff_step_done')
      this.enterStage('seal', true)
    }
    return true
  }

  /** ③ 开始按住（萃取浓缩 / 挤奶盖 / 铺鲜芒 / 淋黑糖）。 */
  startFinishHold(): boolean {
    if (this.paused || this.stage !== 'finish' || this.lockTimer > 0 || this.finishLocked) return false
    if (this.recipe.finish.kind !== 'hold') return false
    this.finishHolding = true
    if (!this.finishSoundFired) {
      this.finishSoundFired = true
      this.queueSound(this.recipe.finish.soundId)
    }
    return true
  }

  /** ③ 松手锁定按住类调饮；进度 < 0.15 算试按允许续按。 */
  releaseFinishHold(): boolean {
    if (!this.finishHolding) return false
    this.finishHolding = false
    if (this.stage !== 'finish' || this.finishLocked || this.recipe.finish.kind !== 'hold') return false
    if (this.finishProgress < CRAFT_TEST_POUR_THRESHOLD) {
      this.finishSoundFired = false
      return true
    }
    return this.lockFinishHoldAt(this.finishProgress)
  }

  lockFinishHoldAt(progress: number): boolean {
    if (this.stage !== 'finish' || this.finishLocked || this.recipe.finish.kind !== 'hold') return false
    const clamped = Math.max(0, Math.min(1, Number.isFinite(progress) ? progress : 0))
    this.finishProgress = clamped
    this.finishHolding = false
    this.finishLocked = true
    const res = evaluateZoneScore(clamped, this.recipe.finish.zoneMin, this.recipe.finish.zoneMax)
    this.finishScore = res.score
    this.finishVerdict = res.verdict
    this.queueSound(res.verdict === 'perfect' ? 'pour_perfect' : 'staff_step_done')
    this.enterStage('seal', true)
    return true
  }

  /** ④ 单程游标封口：第 1 次点击启动游标，第 2 次点击在宣纸准区压下锁定。 */
  triggerSeal(): boolean {
    if (this.paused || this.stage !== 'seal' || this.lockTimer > 0 || this.sealLocked) return false
    if (!this.sealRunning) {
      this.sealRunning = true
      this.sealCursor = 0
      this.queueSound('cup_drop')
      return true
    }
    return this.lockSealAt(this.sealCursor)
  }

  lockSealAt(cursorPos: number): boolean {
    if (this.stage !== 'seal' || this.sealLocked) return false
    const clamped = Math.max(0, Math.min(1, Number.isFinite(cursorPos) ? cursorPos : 0))
    this.sealCursor = clamped
    this.sealRunning = false
    this.sealLocked = true
    const res = evaluateZoneScore(clamped, this.recipe.seal.zoneMin, this.recipe.seal.zoneMax)
    this.sealScore = res.score
    this.sealVerdict = res.verdict
    this.queueSound(this.recipe.seal.soundId)
    this.queueSound('label_apply')
    if (res.verdict === 'perfect') this.queueSound('pour_perfect')
    this.enterStage('serve', true)
    return true
  }

  /** ⑤ 叫号出杯，返回最终质量报告。 */
  completeServe(): CraftCupCompletion | null {
    if (this.paused || this.stage !== 'serve' || this.lockTimer > 0) return null
    const report = this.computeReport()
    this.queueSound('call_number')
    return {
      ticketId: this.ticketId,
      recipe: this.recipe,
      report,
      craftDurationSec: Math.round(this.craftDurationSec * 100) / 100,
    }
  }

  /** 统一主键按下（PC Space / 手机底部残边朱印主键）。 */
  primaryPressDown(beatPhase = 0): { served?: CraftCupCompletion } {
    if (this.paused || this.lockTimer > 0) return {}
    if (this.stage === 'prep') {
      this.confirmPrep()
      return {}
    }
    if (this.stage === 'pour') {
      this.startPour()
      return {}
    }
    if (this.stage === 'finish') {
      if (this.recipe.finish.kind === 'shake') {
        this.tapShakeBeat(beatPhase)
      } else if (this.recipe.finish.kind === 'hold') {
        this.startFinishHold()
      }
      return {}
    }
    if (this.stage === 'seal') {
      this.triggerSeal()
      return {}
    }
    if (this.stage === 'serve') {
      const served = this.completeServe()
      return served ? { served } : {}
    }
    return {}
  }

  /** 统一主键松手（仅按住类步骤生效）。 */
  primaryPressUp(): void {
    if (this.stage === 'pour' && this.pourHolding) {
      this.releasePour()
    } else if (this.stage === 'finish' && this.finishHolding) {
      this.releaseFinishHold()
    }
  }

  /** 按住「倒掉」（键 5 / 按钮）0.5s 重置本杯重做，保留原小票。 */
  setDumpHolding(holding: boolean): void {
    if (this.paused) return
    this.dumpHolding = Boolean(holding)
    if (!this.dumpHolding) this.dumpHoldSec = 0
  }

  /** 重置本杯工序（保留已累计耗时防绕过 3.5s 护栏）。 */
  resetCurrentCup(): void {
    this.stage = 'prep'
    this.lockTimer = CRAFT_STEP_LOCK_SEC
    this.prepCounts = this.recipe.prepSlots.map(() => 0)
    this.prepScore = null
    this.prepVerdict = null
    this.lastAddedSlotIndex = null
    this.bounceElapsed = CRAFT_BOUNCE_DURATION_SEC
    this.pourLevel = 0
    this.pourHolding = false
    this.pourHoldSec = 0
    this.pourLocked = false
    this.pourTestHint = false
    this.pourScore = null
    this.pourVerdict = null
    this.pourSoundFired = false
    this.finishProgress = 0
    this.finishBeatsDone = 0
    this.finishBeatScores = []
    this.finishHolding = false
    this.finishLocked = false
    this.finishScore = null
    this.finishVerdict = null
    this.lastBeatVerdict = null
    this.finishSoundFired = false
    this.sealRunning = false
    this.sealCursor = 0
    this.sealLocked = false
    this.sealScore = null
    this.sealVerdict = null
    this.dumpHolding = false
    this.dumpHoldSec = 0
    this.queueSound('cup_drop')
  }

  /**
   * 推进实时计时（返回 `{ dumped: true }` 若按住倒掉满 0.5s）。
   */
  step(dtSec: number): { dumped: boolean } {
    const dt = Math.max(0, Math.min(0.25, Number.isFinite(dtSec) ? dtSec : 0))
    if (dt <= 0 || this.paused) return { dumped: false }

    this.craftDurationSec += dt
    if (this.lockTimer > 0) {
      this.lockTimer = Math.max(0, this.lockTimer - dt)
    }
    if (this.bounceElapsed < CRAFT_BOUNCE_DURATION_SEC) {
      this.bounceElapsed = Math.min(CRAFT_BOUNCE_DURATION_SEC, this.bounceElapsed + dt)
    }

    if (this.dumpHolding) {
      this.dumpHoldSec += dt
      if (this.dumpHoldSec >= CRAFT_DUMP_HOLD_SEC) {
        this.resetCurrentCup()
        return { dumped: true }
      }
    }

    if (this.stage === 'pour' && this.pourHolding && !this.pourLocked) {
      this.pourHoldSec += dt
      const speed = this.recipe.pour.baseRatePerSec + this.recipe.pour.accelPerSec * this.pourHoldSec
      this.pourLevel = Math.min(1, this.pourLevel + speed * dt)
      if (this.recipe.pour.mode === 'soft_serve') {
        this.swirlSpin = (this.swirlSpin + dt * 5.2) % (Math.PI * 2)
      }
      if (this.pourLevel >= 1) {
        this.lockPourAt(1)
      }
    }

    if (this.stage === 'finish' && this.finishHolding && !this.finishLocked && this.recipe.finish.kind === 'hold') {
      this.finishProgress = Math.min(1, this.finishProgress + this.recipe.finish.holdRatePerSec * dt)
      if (this.finishProgress >= 1) {
        this.lockFinishHoldAt(1)
      }
    }

    if (this.stage === 'seal' && this.sealRunning && !this.sealLocked) {
      this.sealCursor = Math.min(1, this.sealCursor + this.recipe.seal.cursorSpeedPerSec * dt)
      if (this.sealCursor >= 1) {
        this.lockSealAt(1)
      }
    }

    return { dumped: false }
  }

  /** 确定性完整走完一杯（与真实玩家走同一套计分与耗时门禁）。 */
  autoPerfectStepThrough(minDurationSec = 4.0): CraftCupCompletion {
    this.craftDurationSec = Math.max(this.craftDurationSec, minDurationSec)
    this.lockTimer = 0
    if (this.stage === 'prep') {
      this.recipe.prepSlots.forEach((slot, idx) => {
        this.prepCounts[idx] = slot.targetCount
      })
      this.confirmPrep()
      this.lockTimer = 0
    }
    if (this.stage === 'pour') {
      const mid = (this.recipe.pour.zoneMin + this.recipe.pour.zoneMax) * 0.5
      this.lockPourAt(mid)
      this.lockTimer = 0
    }
    if (this.stage === 'finish') {
      if (this.recipe.finish.kind === 'shake') {
        while (this.stage === 'finish') {
          this.tapShakeBeat(0)
        }
      } else if (this.recipe.finish.kind === 'hold') {
        const mid = (this.recipe.finish.zoneMin + this.recipe.finish.zoneMax) * 0.5
        this.lockFinishHoldAt(mid)
      }
      this.lockTimer = 0
    }
    if (this.stage === 'seal') {
      const mid = (this.recipe.seal.zoneMin + this.recipe.seal.zoneMax) * 0.5
      this.lockSealAt(mid)
      this.lockTimer = 0
    }
    return this.completeServe()!
  }

  drainSounds(): DrinkSoundId[] {
    return this.pendingSounds.splice(0, this.pendingSounds.length)
  }

  private computeReport(): CupQualityReport {
    return evaluateCupQuality({
      prep: this.prepScore ?? 1,
      pour: this.pourScore ?? 1,
      finish: this.finishScore ?? 1,
      seal: this.sealScore ?? 1,
      hasFinishStep: this.recipe.finish.kind !== 'skip',
    })
  }

  getSnapshot(): CraftBenchSnapshot {
    const prepAllSatisfied = this.recipe.prepSlots.every((slot, idx) => (this.prepCounts[idx] ?? 0) === slot.targetCount)
    const iceSlotIdx = this.recipe.prepSlots.findIndex(s => s.kind === 'ice')
    const hasIceAdded = iceSlotIdx >= 0 ? (this.prepCounts[iceSlotIdx] ?? 0) > 0 : false
    const hasToppingAdded = this.recipe.prepSlots.some(
      (s, idx) => (s.kind === 'topping' || s.kind === 'muddle' || s.kind === 'swirl_wall') && (this.prepCounts[idx] ?? 0) > 0,
    )
    const showLid =
      this.stage === 'serve' ||
      (this.recipe.pour.mode === 'soft_serve' && this.pourLevel > 0.25 && this.recipe.seal.mode === 'insert_spoon')
    const showStraw = this.stage === 'serve'

    return {
      ticketId: this.ticketId,
      recipe: this.recipe,
      stage: this.stage,
      locked: this.lockTimer > 0,
      lockRemainingSec: Math.round(this.lockTimer * 1000) / 1000,
      paused: this.paused,
      craftDurationSec: Math.round(this.craftDurationSec * 100) / 100,
      prepCounts: [...this.prepCounts],
      prepScore: this.prepScore,
      prepVerdict: this.prepVerdict,
      prepAllSatisfied,
      lastAddedSlotIndex: this.lastAddedSlotIndex,
      bounceProgress: Math.min(1, this.bounceElapsed / CRAFT_BOUNCE_DURATION_SEC),
      pourLevel: Math.round(this.pourLevel * 1000) / 1000,
      pourHolding: this.pourHolding,
      pourLocked: this.pourLocked,
      pourTestHint: this.pourTestHint,
      pourScore: this.pourScore,
      pourVerdict: this.pourVerdict,
      finishProgress: Math.round(this.finishProgress * 1000) / 1000,
      finishBeatsDone: this.finishBeatsDone,
      finishBeatsTarget: this.recipe.finish.targetBeats,
      finishHolding: this.finishHolding,
      finishLocked: this.finishLocked,
      finishScore: this.finishScore,
      finishVerdict: this.finishVerdict,
      lastBeatVerdict: this.lastBeatVerdict,
      sealRunning: this.sealRunning,
      sealCursor: Math.round(this.sealCursor * 1000) / 1000,
      sealLocked: this.sealLocked,
      sealScore: this.sealScore,
      sealVerdict: this.sealVerdict,
      previewReport: this.stage === 'serve' ? this.computeReport() : null,
      dumpHoldProgress: Math.min(1, this.dumpHoldSec / CRAFT_DUMP_HOLD_SEC),
      cupVisual: {
        fillRatio:
          this.stage === 'prep'
            ? hasToppingAdded
              ? 0.08
              : 0
            : Math.max(0.05, Math.min(1, this.pourLevel)),
        showIce: hasIceAdded,
        showToppings: hasToppingAdded || this.stage !== 'prep',
        showLid,
        showStraw,
        showSleeve: true,
        swirlSpin: this.swirlSpin,
      },
    }
  }
}
