// Mobile memory allocation failure classification, diagnostic collection, and step-down retry helpers.
// Prevents RangeError("Array buffer allocation failed") (FRONTEND-F) from crashing texture/terrain paths.

const ALLOCATION_ERROR_RE =
  /array buffer allocation failed|out of memory|cannot allocate|allocation failed|invalid typed array length|not enough memory|wasm memory/i

export interface MemoryDiagnostics {
  requestedBytes: number
  deviceMemory: number | null
  jsHeapUsedBytes: number | null
  jsHeapLimitBytes: number | null
  dpr: number | null
}

export interface MemoryDowngradeInfo<L> {
  failedLevel: L
  nextLevel: L | undefined
  attemptIndex: number
  diagnostics: MemoryDiagnostics
  error: unknown
}

export interface MemoryDowngradeResult<T, L> {
  value: T
  level: L
  downgraded: boolean
  attempts: number
}

export function isAllocationError(error: unknown): boolean {
  if (!error) return false
  const msg =
    typeof error === 'string'
      ? error
      : error instanceof Error
        ? error.message
        : typeof error === 'object' && 'message' in error
          ? String((error as { message?: unknown }).message ?? '')
          : ''
  if (ALLOCATION_ERROR_RE.test(msg)) return true
  if (error instanceof RangeError && /allocat|buffer|length|memory/i.test(msg)) return true
  return false
}

export function readMemoryDiagnostics(requestedBytes: number): MemoryDiagnostics {
  const nav = typeof navigator !== 'undefined'
    ? (navigator as Navigator & { deviceMemory?: unknown })
    : undefined
  const deviceMemory =
    typeof nav?.deviceMemory === 'number' && Number.isFinite(nav.deviceMemory)
      ? nav.deviceMemory
      : null

  const perfMem = typeof performance !== 'undefined'
    ? (performance as Performance & {
        memory?: { usedJSHeapSize?: unknown; jsHeapSizeLimit?: unknown }
      }).memory
    : undefined
  const jsHeapUsedBytes =
    typeof perfMem?.usedJSHeapSize === 'number' && Number.isFinite(perfMem.usedJSHeapSize)
      ? perfMem.usedJSHeapSize
      : null
  const jsHeapLimitBytes =
    typeof perfMem?.jsHeapSizeLimit === 'number' && Number.isFinite(perfMem.jsHeapSizeLimit)
      ? perfMem.jsHeapSizeLimit
      : null

  const dpr =
    typeof window !== 'undefined' && typeof window.devicePixelRatio === 'number' && Number.isFinite(window.devicePixelRatio)
      ? window.devicePixelRatio
      : null

  return {
    requestedBytes: Math.max(0, Math.round(Number.isFinite(requestedBytes) ? requestedBytes : 0)),
    deviceMemory,
    jsHeapUsedBytes,
    jsHeapLimitBytes,
    dpr,
  }
}

export function allocateWithDowngradeSync<T, L>(
  levels: readonly L[],
  attempt: (level: L, index: number) => T,
  options?: {
    estimateBytes?: (level: L) => number
    onDowngrade?: (info: MemoryDowngradeInfo<L>) => void
  },
): MemoryDowngradeResult<T, L> {
  if (!levels.length) throw new RangeError('allocateWithDowngradeSync requires at least one level')
  let lastError: unknown
  for (let i = 0; i < levels.length; i++) {
    const level = levels[i]
    try {
      const value = attempt(level, i)
      return { value, level, downgraded: i > 0, attempts: i + 1 }
    } catch (error) {
      if (!isAllocationError(error)) throw error
      lastError = error
      const diagnostics = readMemoryDiagnostics(options?.estimateBytes?.(level) ?? 0)
      try {
        options?.onDowngrade?.({
          failedLevel: level,
          nextLevel: levels[i + 1],
          attemptIndex: i,
          diagnostics,
          error,
        })
      } catch {
        // Diagnostic hooks must never mask allocation recovery.
      }
    }
  }
  throw lastError
}

export async function allocateWithDowngrade<T, L>(
  levels: readonly L[],
  attempt: (level: L, index: number) => Promise<T> | T,
  options?: {
    estimateBytes?: (level: L) => number
    onDowngrade?: (info: MemoryDowngradeInfo<L>) => void
  },
): Promise<MemoryDowngradeResult<T, L>> {
  if (!levels.length) throw new RangeError('allocateWithDowngrade requires at least one level')
  let lastError: unknown
  for (let i = 0; i < levels.length; i++) {
    const level = levels[i]
    try {
      const value = await attempt(level, i)
      return { value, level, downgraded: i > 0, attempts: i + 1 }
    } catch (error) {
      if (!isAllocationError(error)) throw error
      lastError = error
      const diagnostics = readMemoryDiagnostics(options?.estimateBytes?.(level) ?? 0)
      try {
        options?.onDowngrade?.({
          failedLevel: level,
          nextLevel: levels[i + 1],
          attemptIndex: i,
          diagnostics,
          error,
        })
      } catch {
        // Diagnostic hooks must never mask allocation recovery.
      }
    }
  }
  throw lastError
}
