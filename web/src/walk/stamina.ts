/**
 * Pure running stamina state machine (IDOK-691).
 *
 * Dependency-free (zero DOM / zero Three.js) so `walk/index.ts`, HUD layers,
 * and unit tests share a single source of truth:
 * - Total stamina: 21 seconds, split evenly into 3 tiers of 7 seconds each.
 *   - Tier 3 (> 14s, (2/3, 1]): 1x run speed (9 m/s, 32.4 km/h)
 *   - Tier 2 (7s < s <= 14s, (1/3, 2/3]): 2/3 run speed (6 m/s, 21.6 km/h)
 *   - Tier 1 (0 < s <= 7s, (0, 1/3]): 1/3 run speed (3 m/s, 10.8 km/h)
 *   - Tier 0 (0s or exhausted lockout): cannot sprint, falls back to walk speed (1.65 m/s)
 * - Drain: 1 s/s only while on foot, holding run, and actively moving horizontally.
 * - Exhausted lockout: hitting 0 locks running until stamina regenerates to >= 3.5s
 *   (half of tier 1; prevents rapid walk/run sputter when holding Shift or max touch joystick).
 * - Auto-regen: after 0.8s stop-running delay, recovers smoothly at 2.6 s/s (idle / non-foot)
 *   or 1.8 s/s (normal walking).
 */

export const STAMINA_MAX_SEC = 21
export const STAMINA_TIERS = 3
export const STAMINA_SEGMENT_SEC = STAMINA_MAX_SEC / STAMINA_TIERS // 7
export const STAMINA_TIER_MULTIPLIERS = [0, 1 / 3, 2 / 3, 1] as const
export const STAMINA_DRAIN_RATE = 1.0
export const STAMINA_REGEN_DELAY_SEC = 0.8
export const STAMINA_REGEN_RATE_IDLE = 2.6
export const STAMINA_REGEN_RATE_WALK = 1.8
export const STAMINA_RESTART_MIN_SEC = 3.5
export const STAMINA_DEFAULT_RUN_SPEED = 9
export const STAMINA_DEFAULT_WALK_SPEED = 1.65

export type StaminaTier = 0 | 1 | 2 | 3
export type StaminaPhase = 'full' | 'draining' | 'delay' | 'recovering' | 'exhausted'

export interface StaminaConfig {
  readonly maxSec: number
  readonly drainRate: number
  readonly regenDelaySec: number
  readonly regenRateIdle: number
  readonly regenRateWalk: number
  readonly restartMinSec: number
  readonly runSpeed: number
  readonly walkSpeed: number
}

export const DEFAULT_STAMINA_CONFIG: Readonly<StaminaConfig> = {
  maxSec: STAMINA_MAX_SEC,
  drainRate: STAMINA_DRAIN_RATE,
  regenDelaySec: STAMINA_REGEN_DELAY_SEC,
  regenRateIdle: STAMINA_REGEN_RATE_IDLE,
  regenRateWalk: STAMINA_REGEN_RATE_WALK,
  restartMinSec: STAMINA_RESTART_MIN_SEC,
  runSpeed: STAMINA_DEFAULT_RUN_SPEED,
  walkSpeed: STAMINA_DEFAULT_WALK_SPEED,
}

export interface StaminaStepContext {
  /** True only when on foot and eligible to sprint (not riding/driving/boat/bus/drone/fly/down/crouch/cutscene). */
  onFoot: boolean
  /** True when the player is holding Sprint / pushing stick past run threshold. */
  wantsRun: boolean
  /** True when there is actual horizontal movement input/displacement (standing still holding Shift = false). */
  moving: boolean
  /** True when actively walking on foot without draining stamina (selects slower walk regen rate). */
  walking?: boolean
  /** Set false to freeze both drain and regen (e.g. paused/locked simulation). Defaults to true. */
  canRegen?: boolean
}

export interface StaminaSnapshot {
  readonly value: number
  readonly max: number
  readonly ratio: number
  readonly tier: StaminaTier
  readonly speedMultiplier: number
  readonly speedMs: number
  readonly draining: boolean
  readonly recovering: boolean
  readonly exhausted: boolean
  readonly canRun: boolean
  readonly phase: StaminaPhase
  readonly regenDelay: number
}

export interface StaminaController {
  readonly config: Readonly<StaminaConfig>
  step(dt: number, ctx: StaminaStepContext): StaminaSnapshot
  getSnapshot(): StaminaSnapshot
  resolveRunSpeed(wantsRun: boolean): {running: boolean; speedMs: number; tier: StaminaTier; multiplier: number}
  reset(): StaminaSnapshot
  setValue(sec: number, exhausted?: boolean): StaminaSnapshot
}

const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v)

/** Maps remaining stamina seconds to discrete tier 3 / 2 / 1 / 0 using exact 1/3 and 2/3 boundaries. */
export function resolveStaminaTier(
  valueSec: number,
  exhausted = false,
  maxSec = STAMINA_MAX_SEC,
): StaminaTier {
  if (exhausted || !Number.isFinite(valueSec) || valueSec <= 0) return 0
  const max = Number.isFinite(maxSec) && maxSec > 0 ? maxSec : STAMINA_MAX_SEC
  const seg = max / STAMINA_TIERS
  if (valueSec > seg * 2) return 3
  if (valueSec > seg) return 2
  return 1
}

/** Returns run speed multiplier (1, 2/3, 1/3, or 0) for a given stamina tier. */
export function staminaTierMultiplier(tier: StaminaTier): number {
  return STAMINA_TIER_MULTIPLIERS[tier]
}

/** Returns effective target speed (m/s) when trying to run at the given tier; tier 0 falls back to walkSpeed. */
export function resolveStaminaRunSpeed(
  tier: StaminaTier,
  runSpeed = STAMINA_DEFAULT_RUN_SPEED,
  walkSpeed = STAMINA_DEFAULT_WALK_SPEED,
): number {
  if (tier === 0) return walkSpeed
  return runSpeed * STAMINA_TIER_MULTIPLIERS[tier]
}

export function createStaminaController(overrides?: Partial<StaminaConfig>): StaminaController {
  const config: StaminaConfig = {
    maxSec:
      Number.isFinite(overrides?.maxSec) && overrides!.maxSec! > 0
        ? overrides!.maxSec!
        : DEFAULT_STAMINA_CONFIG.maxSec,
    drainRate:
      Number.isFinite(overrides?.drainRate) && overrides!.drainRate! >= 0
        ? overrides!.drainRate!
        : DEFAULT_STAMINA_CONFIG.drainRate,
    regenDelaySec:
      Number.isFinite(overrides?.regenDelaySec) && overrides!.regenDelaySec! >= 0
        ? overrides!.regenDelaySec!
        : DEFAULT_STAMINA_CONFIG.regenDelaySec,
    regenRateIdle:
      Number.isFinite(overrides?.regenRateIdle) && overrides!.regenRateIdle! >= 0
        ? overrides!.regenRateIdle!
        : DEFAULT_STAMINA_CONFIG.regenRateIdle,
    regenRateWalk:
      Number.isFinite(overrides?.regenRateWalk) && overrides!.regenRateWalk! >= 0
        ? overrides!.regenRateWalk!
        : DEFAULT_STAMINA_CONFIG.regenRateWalk,
    restartMinSec:
      Number.isFinite(overrides?.restartMinSec) && overrides!.restartMinSec! >= 0
        ? overrides!.restartMinSec!
        : DEFAULT_STAMINA_CONFIG.restartMinSec,
    runSpeed:
      Number.isFinite(overrides?.runSpeed) && overrides!.runSpeed! > 0
        ? overrides!.runSpeed!
        : DEFAULT_STAMINA_CONFIG.runSpeed,
    walkSpeed:
      Number.isFinite(overrides?.walkSpeed) && overrides!.walkSpeed! > 0
        ? overrides!.walkSpeed!
        : DEFAULT_STAMINA_CONFIG.walkSpeed,
  }

  let value = config.maxSec
  let exhausted = false
  let draining = false
  let recovering = false
  let regenDelay = 0

  function snapshot(): StaminaSnapshot {
    const tier = resolveStaminaTier(value, exhausted, config.maxSec)
    const speedMultiplier = staminaTierMultiplier(tier)
    const speedMs = resolveStaminaRunSpeed(tier, config.runSpeed, config.walkSpeed)
    const canRun = !exhausted && value > 0
    const phase: StaminaPhase = draining
      ? 'draining'
      : exhausted
        ? 'exhausted'
        : value >= config.maxSec
          ? 'full'
          : regenDelay > 0
            ? 'delay'
            : 'recovering'
    return {
      value,
      max: config.maxSec,
      ratio: clamp(value / config.maxSec, 0, 1),
      tier,
      speedMultiplier,
      speedMs,
      draining,
      recovering,
      exhausted,
      canRun,
      phase,
      regenDelay,
    }
  }

  function step(dt: number, ctx: StaminaStepContext): StaminaSnapshot {
    if (!Number.isFinite(dt) || dt <= 0) return snapshot()

    const canDrain = Boolean(ctx.onFoot && ctx.wantsRun && ctx.moving && !exhausted && value > 0)
    if (canDrain) {
      draining = true
      recovering = false
      regenDelay = config.regenDelaySec
      value = Math.max(0, value - dt * config.drainRate)
      if (value <= 0) {
        value = 0
        exhausted = true
        draining = false
      }
      return snapshot()
    }

    draining = false
    const allowRegen = ctx.canRegen !== false
    if (!allowRegen || value >= config.maxSec) {
      recovering = false
      if (value >= config.maxSec) {
        value = config.maxSec
        regenDelay = 0
        exhausted = false
      }
      return snapshot()
    }

    let regenDt = dt
    if (regenDelay > 0) {
      if (regenDt <= regenDelay) {
        regenDelay = Math.max(0, regenDelay - regenDt)
        recovering = false
        return snapshot()
      }
      regenDt -= regenDelay
      regenDelay = 0
    }

    const rate = ctx.onFoot && ctx.walking ? config.regenRateWalk : config.regenRateIdle
    if (rate > 0 && regenDt > 0) {
      value = Math.min(config.maxSec, value + regenDt * rate)
      recovering = value < config.maxSec
      if (exhausted && value >= config.restartMinSec) {
        exhausted = false
      }
      if (value >= config.maxSec) {
        value = config.maxSec
        exhausted = false
        recovering = false
      }
    } else {
      recovering = false
    }
    return snapshot()
  }

  function resolveRunSpeed(wantsRun: boolean) {
    if (!wantsRun || exhausted || value <= 0) {
      return {running: false, speedMs: config.walkSpeed, tier: 0 as StaminaTier, multiplier: 0}
    }
    const tier = resolveStaminaTier(value, exhausted, config.maxSec)
    const multiplier = staminaTierMultiplier(tier)
    const speedMs = resolveStaminaRunSpeed(tier, config.runSpeed, config.walkSpeed)
    return {running: tier > 0, speedMs, tier, multiplier}
  }

  function reset(): StaminaSnapshot {
    value = config.maxSec
    exhausted = false
    draining = false
    recovering = false
    regenDelay = 0
    return snapshot()
  }

  function setValue(sec: number, nextExhausted?: boolean): StaminaSnapshot {
    const clamped = Number.isFinite(sec) ? clamp(sec, 0, config.maxSec) : config.maxSec
    value = clamped
    if (clamped <= 0) {
      exhausted = true
    } else if (typeof nextExhausted === 'boolean') {
      exhausted = nextExhausted
    } else if (clamped >= config.restartMinSec) {
      exhausted = false
    }
    draining = false
    recovering = false
    regenDelay = clamped < config.maxSec ? config.regenDelaySec : 0
    return snapshot()
  }

  return {
    config,
    step,
    getSnapshot: snapshot,
    resolveRunSpeed,
    reset,
    setValue,
  }
}
