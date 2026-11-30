import test from 'node:test'
import assert from 'node:assert/strict'
import {
  DEFAULT_STAMINA_CONFIG,
  STAMINA_DRAIN_RATE,
  STAMINA_MAX_SEC,
  STAMINA_REGEN_DELAY_SEC,
  STAMINA_REGEN_RATE_IDLE,
  STAMINA_REGEN_RATE_WALK,
  STAMINA_RESTART_MIN_SEC,
  STAMINA_SEGMENT_SEC,
  STAMINA_TIERS,
  createStaminaController,
  resolveStaminaRunSpeed,
  resolveStaminaTier,
  staminaTierMultiplier,
} from './stamina.ts'
import {walkConfig} from './config.ts'

const approx = (actual, expected, eps = 1e-6, msg = '') => {
  assert.ok(
    Math.abs(actual - expected) <= eps,
    `${msg ? `${msg}: ` : ''}expected ${expected}, got ${actual}`,
  )
}

test('constants & tier boundary mapping match 21s / 3 equal tiers (9 / 6 / 3 / 1.65 m/s)', () => {
  assert.equal(STAMINA_MAX_SEC, 21)
  assert.equal(STAMINA_TIERS, 3)
  assert.equal(STAMINA_SEGMENT_SEC, 7)
  assert.equal(STAMINA_DRAIN_RATE, 1)
  assert.equal(DEFAULT_STAMINA_CONFIG.runSpeed, walkConfig.run)
  assert.equal(DEFAULT_STAMINA_CONFIG.walkSpeed, walkConfig.walk)

  // Tier 3: (14, 21]
  assert.equal(resolveStaminaTier(21), 3)
  assert.equal(resolveStaminaTier(14.0001), 3)
  assert.equal(staminaTierMultiplier(3), 1)
  approx(resolveStaminaRunSpeed(3, walkConfig.run, walkConfig.walk), 9)

  // Tier 2: (7, 14]
  assert.equal(resolveStaminaTier(14), 2)
  assert.equal(resolveStaminaTier(10.5), 2)
  assert.equal(resolveStaminaTier(7.0001), 2)
  approx(staminaTierMultiplier(2), 2 / 3)
  approx(resolveStaminaRunSpeed(2, walkConfig.run, walkConfig.walk), 6)

  // Tier 1: (0, 7]
  assert.equal(resolveStaminaTier(7), 1)
  assert.equal(resolveStaminaTier(3.5), 1)
  assert.equal(resolveStaminaTier(0.0001), 1)
  approx(staminaTierMultiplier(1), 1 / 3)
  approx(resolveStaminaRunSpeed(1, walkConfig.run, walkConfig.walk), 3)

  // Tier 0: 0 or exhausted lockout
  assert.equal(resolveStaminaTier(0), 0)
  assert.equal(resolveStaminaTier(-1), 0)
  assert.equal(resolveStaminaTier(0.9, true), 0)
  assert.equal(staminaTierMultiplier(0), 0)
  approx(resolveStaminaRunSpeed(0, walkConfig.run, walkConfig.walk), walkConfig.walk)
})

test('continuous sprinting drains at 1 s/s across all 3 tiers and hits exhausted lockout at 21s', () => {
  const ctrl = createStaminaController()
  let snap = ctrl.getSnapshot()
  assert.equal(snap.value, 21)
  assert.equal(snap.tier, 3)
  assert.equal(snap.phase, 'full')
  approx(snap.speedMs, 9)

  // Run 6.9s -> still tier 3 (14.1s left)
  for (let i = 0; i < 69; i++) {
    snap = ctrl.step(0.1, {onFoot: true, wantsRun: true, moving: true})
  }
  approx(snap.value, 14.1, 1e-5)
  assert.equal(snap.tier, 3)
  assert.equal(snap.draining, true)
  assert.equal(snap.phase, 'draining')
  approx(snap.speedMs, 9)

  // Cross 14.0s exact boundary -> drops to tier 2 (6 m/s)
  snap = ctrl.step(0.1, {onFoot: true, wantsRun: true, moving: true})
  approx(snap.value, 14.0, 1e-5)
  assert.equal(snap.tier, 2)
  approx(snap.speedMs, 6)
  approx(ctrl.resolveRunSpeed(true).speedMs, 6)

  // Run another 7.0s -> hits 7.0s exact boundary -> drops to tier 1 (3 m/s)
  for (let i = 0; i < 70; i++) {
    snap = ctrl.step(0.1, {onFoot: true, wantsRun: true, moving: true})
  }
  approx(snap.value, 7.0, 1e-5)
  assert.equal(snap.tier, 1)
  approx(snap.speedMs, 3)
  approx(ctrl.resolveRunSpeed(true).speedMs, 3)

  // Run another 7.0s -> hits 0s -> exhausted lockout & falls back to walk speed (1.65 m/s)
  for (let i = 0; i < 70; i++) {
    snap = ctrl.step(0.1, {onFoot: true, wantsRun: true, moving: true})
  }
  assert.equal(snap.value, 0)
  assert.equal(snap.tier, 0)
  assert.equal(snap.exhausted, true)
  assert.equal(snap.canRun, false)
  assert.equal(snap.draining, false)
  assert.equal(snap.phase, 'exhausted')
  approx(snap.speedMs, walkConfig.walk)
  assert.equal(ctrl.resolveRunSpeed(true).running, false)
  approx(ctrl.resolveRunSpeed(true).speedMs, walkConfig.walk)
})

test('exhausted restart hysteresis prevents rapid sputter until >= 3.5s (half of tier 1) recovered', () => {
  const ctrl = createStaminaController()
  ctrl.step(21, {onFoot: true, wantsRun: true, moving: true})
  assert.equal(ctrl.getSnapshot().exhausted, true)
  assert.equal(ctrl.getSnapshot().value, 0)

  // Holding Shift + walking while exhausted: cannot drain, waits 0.8s delay, then regens at walk rate (1.8 s/s)
  let snap = ctrl.step(STAMINA_REGEN_DELAY_SEC, {onFoot: true, wantsRun: true, moving: true, walking: true})
  assert.equal(snap.value, 0)
  assert.equal(snap.exhausted, true)
  assert.equal(snap.canRun, false)

  // 1.5s walk regen -> 2.7s (< 3.5s restart threshold), still locked from running!
  snap = ctrl.step(1.5, {onFoot: true, wantsRun: true, moving: true, walking: true})
  approx(snap.value, 1.5 * STAMINA_REGEN_RATE_WALK, 1e-6)
  assert.ok(snap.value < STAMINA_RESTART_MIN_SEC)
  assert.equal(snap.exhausted, true)
  assert.equal(snap.canRun, false)
  assert.equal(snap.tier, 0)
  assert.equal(snap.recovering, true)
  assert.equal(ctrl.resolveRunSpeed(true).running, false)

  // Another 0.5s walk regen -> 3.6s (>= 3.5s) -> unlocks tier 1 run!
  snap = ctrl.step(0.5, {onFoot: true, wantsRun: true, moving: true, walking: true})
  assert.ok(snap.value >= STAMINA_RESTART_MIN_SEC)
  assert.equal(snap.exhausted, false)
  assert.equal(snap.canRun, true)
  assert.equal(snap.tier, 1)
  approx(snap.speedMs, 3)
  assert.equal(ctrl.resolveRunSpeed(true).running, true)
})

test('non-drain scenarios: standing still holding Shift, crouching/riding/downed/drone never drain and auto-regen', () => {
  const ctrl = createStaminaController()

  // Holding Shift while standing still (moving: false) -> zero drain
  let snap = ctrl.step(5, {onFoot: true, wantsRun: true, moving: false})
  assert.equal(snap.value, 21)
  assert.equal(snap.phase, 'full')

  // Drain down to 11s (tier 2)
  snap = ctrl.step(10, {onFoot: true, wantsRun: true, moving: true})
  approx(snap.value, 11, 1e-6)
  assert.equal(snap.tier, 2)

  // Immediately stop moving (still holding Shift) -> enters 0.8s delay, no drain
  snap = ctrl.step(0.5, {onFoot: true, wantsRun: true, moving: false})
  approx(snap.value, 11, 1e-6)
  assert.equal(snap.phase, 'delay')
  assert.equal(snap.recovering, false)
  approx(snap.regenDelay, 0.3, 1e-6)

  // Finish delay + 1.0s standing idle -> regens at idle rate (2.6 s/s)
  snap = ctrl.step(1.3, {onFoot: true, wantsRun: false, moving: false})
  approx(snap.value, 11 + 1.0 * STAMINA_REGEN_RATE_IDLE, 1e-6)
  assert.equal(snap.phase, 'recovering')
  assert.equal(snap.recovering, true)

  // Non-foot states (riding bike/car/boat/bus/drone/downed/crouching -> onFoot: false) never drain and regen at idle rate
  const beforeRide = snap.value
  snap = ctrl.step(1.0, {onFoot: false, wantsRun: true, moving: true, walking: false})
  approx(snap.value, beforeRide + STAMINA_REGEN_RATE_IDLE, 1e-6)
  assert.equal(snap.draining, false)

  // Walking regen is slower than idle regen (1.8 s/s vs 2.6 s/s)
  const beforeWalk = snap.value
  snap = ctrl.step(1.0, {onFoot: true, wantsRun: false, moving: true, walking: true})
  approx(snap.value, beforeWalk + STAMINA_REGEN_RATE_WALK, 1e-6)

  // Reaches full cap cleanly and settles into full phase
  snap = ctrl.step(10, {onFoot: true, wantsRun: false, moving: false})
  assert.equal(snap.value, 21)
  assert.equal(snap.ratio, 1)
  assert.equal(snap.tier, 3)
  assert.equal(snap.phase, 'full')
  assert.equal(snap.recovering, false)
})

test('setValue, reset, canRegen=false, and invalid dt guards behave deterministically', () => {
  const ctrl = createStaminaController()
  let snap = ctrl.setValue(7)
  assert.equal(snap.value, 7)
  assert.equal(snap.tier, 1)
  assert.equal(snap.exhausted, false)

  // Frozen simulation (canRegen: false) neither drains nor regens
  snap = ctrl.step(5, {onFoot: false, wantsRun: false, moving: false, canRegen: false})
  assert.equal(snap.value, 7)
  assert.equal(snap.recovering, false)

  // Invalid / non-positive dt is a strict no-op
  assert.equal(ctrl.step(0, {onFoot: true, wantsRun: true, moving: true}).value, 7)
  assert.equal(ctrl.step(-2, {onFoot: true, wantsRun: true, moving: true}).value, 7)
  assert.equal(ctrl.step(Number.NaN, {onFoot: true, wantsRun: true, moving: true}).value, 7)

  // Setting 0 triggers exhausted
  snap = ctrl.setValue(0)
  assert.equal(snap.value, 0)
  assert.equal(snap.exhausted, true)
  assert.equal(snap.tier, 0)

  // Reset restores full 21s
  snap = ctrl.reset()
  assert.equal(snap.value, 21)
  assert.equal(snap.tier, 3)
  assert.equal(snap.exhausted, false)
  assert.equal(snap.phase, 'full')
})
