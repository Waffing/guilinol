// WebGL context-loss recovery watchdog, 10-minute shared reload debounce,
// repeat-loss quality/DPR step-down policy, and structured recovery telemetry (IDOK-661 / IDOK-662).

export type StorageLike = Pick<Storage, 'getItem' | 'setItem'>

const RECOVERY_RELOAD_KEY = 'glol.recoveryReload'
const WEBGL_LOSSES_KEY = 'glol.webglLosses'
const WEBGL_DPR_PENALTY_KEY = 'glol.webglDprPenalty'

export const DEFAULT_RESTORE_TIMEOUT_MS = 8_000
export const DEFAULT_RECOVERY_WINDOW_MS = 10 * 60_000

/**
 * Shared 10-minute auto-reload debounce used by both WebGL unrecovered-context timeout
 * and Rapier physics-world lock exhaustion. Allows at most 1 automatic reload per window
 * so unstable devices never enter a reload loop.
 */
export function tryRecoveryAutoReload(
  storage: StorageLike | null | undefined,
  now = Date.now(),
  windowMs = DEFAULT_RECOVERY_WINDOW_MS,
): boolean {
  if (!storage) return false
  try {
    const raw = storage.getItem(RECOVERY_RELOAD_KEY)
    if (raw) {
      const parsed = JSON.parse(raw) as { at?: unknown }
      if (typeof parsed?.at === 'number' && now - parsed.at < windowMs) {
        return false
      }
    }
    storage.setItem(RECOVERY_RELOAD_KEY, JSON.stringify({ at: now }))
    return true
  } catch {
    return false
  }
}

/**
 * Records a WebGL context loss timestamp in a 10-minute sliding window.
 * When >= `threshold` (default 2) losses occur inside the window, marks a persistent
 * DPR downgrade hint so the current session (and any subsequent reload) steps down load.
 */
export function recordWebGLLossInWindow(
  storage: StorageLike | null | undefined,
  now = Date.now(),
  windowMs = DEFAULT_RECOVERY_WINDOW_MS,
  threshold = 2,
): { lossesInWindow: number; shouldDowngrade: boolean } {
  let recent: number[] = []
  if (storage) {
    try {
      const raw = storage.getItem(WEBGL_LOSSES_KEY)
      if (raw) {
        const parsed = JSON.parse(raw) as unknown
        if (Array.isArray(parsed)) {
          recent = parsed.filter((t): t is number => typeof t === 'number' && Number.isFinite(t) && now - t < windowMs)
        }
      }
    } catch {
      recent = []
    }
  }
  recent.push(now)
  const shouldDowngrade = recent.length >= threshold
  if (storage) {
    try {
      storage.setItem(WEBGL_LOSSES_KEY, JSON.stringify(recent.slice(-8)))
      if (shouldDowngrade) {
        storage.setItem(WEBGL_DPR_PENALTY_KEY, JSON.stringify({ at: now, penalty: 0.25 }))
      }
    } catch {
      // Ignore private-mode / quota storage errors.
    }
  }
  return { lossesInWindow: recent.length, shouldDowngrade }
}

/** Reads an active DPR penalty (0..0.5) persisted after repeated WebGL context losses within 10 minutes. */
export function readWebGLDprPenalty(
  storage: StorageLike | null | undefined,
  now = Date.now(),
  windowMs = DEFAULT_RECOVERY_WINDOW_MS,
): number {
  if (!storage) return 0
  try {
    const raw = storage.getItem(WEBGL_DPR_PENALTY_KEY)
    if (!raw) return 0
    const parsed = JSON.parse(raw) as { at?: unknown; penalty?: unknown }
    if (
      typeof parsed?.at === 'number' &&
      typeof parsed?.penalty === 'number' &&
      Number.isFinite(parsed.penalty) &&
      parsed.penalty > 0 &&
      now - parsed.at < windowMs
    ) {
      return Math.min(0.5, parsed.penalty)
    }
  } catch {
    // Ignore storage read errors.
  }
  return 0
}

export type WebGLRecoveryAction = 'restored' | 'auto-reload' | 'manual-banner'

export interface WebGLRecoveryReport {
  recovered: boolean
  durationMs: number
  action: WebGLRecoveryAction
  quality: string
  dpr: number
  lossesInWindow: number
  downgraded: boolean
}

export interface WebGLRestoreWatchdogOptions {
  timeoutMs?: number
  windowMs?: number
  downgradeThreshold?: number
  storage?: StorageLike | null
  isVisible?: () => boolean
  now?: () => number
  setTimer?: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>
  clearTimer?: (id: ReturnType<typeof setTimeout>) => void
  getQuality: () => string
  getDpr: () => number
  onDowngrade?: (lossesInWindow: number) => boolean | void
  onBeforeReload?: () => void
  reload: () => void
  onManualFallback: () => void
  onReport?: (report: WebGLRecoveryReport) => void
}

export interface WebGLRestoreWatchdog {
  readonly waiting: boolean
  readonly lastReport: WebGLRecoveryReport | null
  onLost(): void
  onRestored(): void
  setVisible(visible: boolean): void
  dispose(): void
}

/**
 * Tracks a WebGL context loss until either:
 * 1) `onRestored()` arrives -> cancels timer and reports recovery duration/quality/DPR, or
 * 2) `timeoutMs` (default 8s) elapses WHILE THE PAGE IS VISIBLE (background time does not count)
 *    -> saves player state and triggers at most 1 automatic reload per 10 minutes; if already
 *    reloaded inside the window, stays on the manual refresh banner to prevent reload loops.
 *
 * Also downgrades quality/DPR when >= 2 losses occur within 10 minutes.
 */
export function createWebGLRestoreWatchdog(options: WebGLRestoreWatchdogOptions): WebGLRestoreWatchdog {
  const timeoutMs = Math.max(100, options.timeoutMs ?? DEFAULT_RESTORE_TIMEOUT_MS)
  const windowMs = options.windowMs ?? DEFAULT_RECOVERY_WINDOW_MS
  const downgradeThreshold = options.downgradeThreshold ?? 2
  const nowFn = options.now ?? (() => Date.now())
  const setTimerFn = options.setTimer ?? ((fn, ms) => setTimeout(fn, ms))
  const clearTimerFn = options.clearTimer ?? ((id) => clearTimeout(id))

  let waiting = false
  let lostAt = 0
  let visibleAccumMs = 0
  let visibleSince: number | null = null
  let timer: ReturnType<typeof setTimeout> | null = null
  let currentLossesInWindow = 0
  let currentDowngraded = false
  let lastReport: WebGLRecoveryReport | null = null

  const clearCountdown = () => {
    if (timer !== null) {
      clearTimerFn(timer)
      timer = null
    }
  }

  const pauseVisibleClock = (now: number) => {
    if (visibleSince !== null) {
      visibleAccumMs += Math.max(0, now - visibleSince)
      visibleSince = null
    }
    clearCountdown()
  }

  const fireTimeout = () => {
    timer = null
    if (!waiting) return
    const now = nowFn()
    pauseVisibleClock(now)
    waiting = false
    const durationMs = Math.max(0, Math.round(now - lostAt))
    const canAutoReload = tryRecoveryAutoReload(options.storage, now, windowMs)
    const report: WebGLRecoveryReport = {
      recovered: false,
      durationMs,
      action: canAutoReload ? 'auto-reload' : 'manual-banner',
      quality: options.getQuality(),
      dpr: options.getDpr(),
      lossesInWindow: currentLossesInWindow,
      downgraded: currentDowngraded,
    }
    lastReport = report
    options.onReport?.(report)
    if (canAutoReload) {
      try {
        options.onBeforeReload?.()
      } catch {
        // Never block reload fallback on state-save failure.
      }
      options.reload()
    } else {
      options.onManualFallback()
    }
  }

  const armCountdownIfVisible = (visible: boolean) => {
    if (!waiting) return
    const now = nowFn()
    if (!visible) {
      pauseVisibleClock(now)
      return
    }
    if (visibleSince === null) {
      visibleSince = now
    }
    const elapsed = visibleAccumMs + Math.max(0, now - visibleSince)
    const remaining = timeoutMs - elapsed
    if (remaining <= 0) {
      fireTimeout()
      return
    }
    clearCountdown()
    timer = setTimerFn(fireTimeout, remaining)
  }

  return {
    get waiting() { return waiting },
    get lastReport() { return lastReport },
    onLost() {
      const now = nowFn()
      const { lossesInWindow, shouldDowngrade } = recordWebGLLossInWindow(
        options.storage,
        now,
        windowMs,
        downgradeThreshold,
      )
      currentLossesInWindow = lossesInWindow
      currentDowngraded = shouldDowngrade ? Boolean(options.onDowngrade?.(lossesInWindow) ?? true) : false
      if (waiting) return
      waiting = true
      lostAt = now
      visibleAccumMs = 0
      visibleSince = null
      const visible = options.isVisible ? options.isVisible() : true
      armCountdownIfVisible(visible)
    },
    onRestored() {
      if (!waiting) return
      const now = nowFn()
      pauseVisibleClock(now)
      waiting = false
      const report: WebGLRecoveryReport = {
        recovered: true,
        durationMs: Math.max(0, Math.round(now - lostAt)),
        action: 'restored',
        quality: options.getQuality(),
        dpr: options.getDpr(),
        lossesInWindow: currentLossesInWindow,
        downgraded: currentDowngraded,
      }
      lastReport = report
      options.onReport?.(report)
    },
    setVisible(visible: boolean) {
      armCountdownIfVisible(visible)
    },
    dispose() {
      waiting = false
      visibleSince = null
      clearCountdown()
    },
  }
}
