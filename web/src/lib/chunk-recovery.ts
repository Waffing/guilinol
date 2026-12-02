// Stale dynamic chunk / Vite CSS preload failure classification and single-reload debounce.

const RELOAD_STORAGE_KEY = 'glol.chunkReload'
const CHUNK_ERROR_RE =
  /Failed to fetch dynamically imported module|error loading dynamically imported module|Importing a module script failed|Unable to preload CSS for|Loading (?:CSS )?chunk .* failed|Stale chunk module|Cannot read properties of undefined \(reading '(?:preloadWalk|walk|boot|mainPass|play|landmarkStream)'\)/i

export class StaleChunkModuleError extends Error {
  readonly isStaleChunkModule = true
  readonly moduleLabel: string
  readonly missingExports: readonly string[]

  constructor(moduleLabel: string, missingExports: readonly string[]) {
    super(
      `Stale chunk module "${moduleLabel}": missing export(s) ${missingExports.join(', ')}`,
    )
    this.name = 'StaleChunkModuleError'
    this.moduleLabel = moduleLabel
    this.missingExports = missingExports
  }
}

export function assertModuleExports<T extends Record<string, unknown>>(
  mod: unknown,
  moduleLabel: string,
  requiredFunctions: readonly (keyof T & string)[],
): T {
  const rec = mod && typeof mod === 'object' ? (mod as Record<string, unknown>) : null
  const missing = requiredFunctions.filter((name) => !rec || typeof rec[name] !== 'function')
  if (missing.length > 0) {
    throw new StaleChunkModuleError(moduleLabel, missing)
  }
  return mod as T
}

export function isChunkLoadError(error: unknown): boolean {
  if (
    error instanceof StaleChunkModuleError ||
    (typeof error === 'object' &&
      error !== null &&
      (error as { isStaleChunkModule?: unknown }).isStaleChunkModule === true)
  ) {
    return true
  }
  const message =
    typeof error === 'string'
      ? error
      : error instanceof Error
        ? error.message
        : typeof error === 'object' && error !== null && 'message' in error
          ? String((error as { message?: unknown }).message ?? '')
          : ''
  return CHUNK_ERROR_RE.test(message)
}

export interface StorageLike {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
}

export async function loadPageChunk<T>(load: () => Promise<T>, workerControlled = !!globalThis.navigator?.serviceWorker?.controller,
  wait = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))): Promise<T> {
  try { return await load() } catch (error) {
    if (workerControlled || !isChunkLoadError(error)) throw error
    await wait(250)
    return load()
  }
}

/**
 * Allows at most one automatic reload per build SHA inside `cooldownMs` so a broken CDN/offline
 * network never loops indefinitely.
 */
export function tryDebouncedReload(
  storage: StorageLike | null | undefined,
  buildSha: string,
  now = Date.now(),
  cooldownMs = 60_000,
): boolean {
  if (!storage || !buildSha) return false
  try {
    const raw = storage.getItem(RELOAD_STORAGE_KEY)
    if (raw) {
      const prev = JSON.parse(raw) as { sha?: unknown; at?: unknown }
      if (prev.sha === buildSha && typeof prev.at === 'number' && now - prev.at < cooldownMs) {
        return false
      }
    }
    storage.setItem(RELOAD_STORAGE_KEY, JSON.stringify({ sha: buildSha, at: now }))
    return true
  } catch {
    return false
  }
}

export async function fetchLiveBuildSha(
  fetchFn: typeof fetch = fetch,
  now = Date.now(),
): Promise<string | null> {
  try {
    const response = await fetchFn(`./version.json?t=${now}`, { cache: 'no-store' })
    if (!response.ok) return null
    const live = (await response.json()) as { sha?: unknown }
    if (typeof live?.sha === 'string' && /^[0-9a-f]{7,40}$/.test(live.sha)) {
      return live.sha
    }
    return null
  } catch {
    return null
  }
}

export interface ChunkRecoveryOptions {
  autoReload?: boolean
  force?: boolean
}

export interface ChunkRecoveryRuntime {
  buildSha: string
  fetchLiveSha?: () => Promise<string | null>
  storage?: StorageLike | null
  reload: () => void
  showRefresh: (label: string) => void
  notifyToast: (text: string, ms?: number) => void
}

export async function runChunkRecovery(
  error: unknown,
  runtime: ChunkRecoveryRuntime,
  options: ChunkRecoveryOptions = {},
): Promise<boolean> {
  if (!options.force && !isChunkLoadError(error)) return false
  const fetchSha = runtime.fetchLiveSha ?? (() => fetchLiveBuildSha())
  const liveSha = runtime.buildSha ? await fetchSha() : null
  if (liveSha && runtime.buildSha && liveSha !== runtime.buildSha) {
    if (options.autoReload !== false && tryDebouncedReload(runtime.storage, runtime.buildSha)) {
      runtime.reload()
      return true
    }
    runtime.showRefresh('网上桂林有新版本')
    return true
  }
  runtime.showRefresh('模块加载失败，请刷新重试')
  runtime.notifyToast('模块加载失败，请检查网络或刷新页面', 3500)
  return true
}

export type ChunkRecoveryHandler = (error: unknown, options?: ChunkRecoveryOptions) => Promise<boolean>

let registeredHandler: ChunkRecoveryHandler | null = null

export function registerChunkRecoveryHandler(handler: ChunkRecoveryHandler | null): void {
  registeredHandler = handler
}

export async function recoverFromChunkError(
  error: unknown,
  options: ChunkRecoveryOptions = {},
): Promise<boolean> {
  if (registeredHandler) return registeredHandler(error, options)
  if (!options.force && !isChunkLoadError(error)) return false
  if (typeof window !== 'undefined' && typeof CustomEvent === 'function') {
    window.dispatchEvent(new CustomEvent('walk:toast', { detail: { text: '模块加载失败，请检查网络或刷新页面', ms: 3500 } }))
    return true
  }
  return false
}

export interface GuardedChunkLoader {
  readonly state: 'idle' | 'loading' | 'loaded' | 'failed'
  maybeLoad(): boolean
  reset(): void
}

/**
 * One-shot hot-path dynamic chunk loader (e.g. post.ts loadHigh()).
 * Moves idle -> loading -> loaded | failed and never resets back to idle after failure,
 * preventing 60fps retry/log storms when a chunk 404s or the user is offline.
 * Callers may explicitly invoke reset() after a recoverable environment transition
 * such as webglcontextrestored; a generation counter drops stale in-flight results.
 */
export function createGuardedChunkLoader<T>(options: {
  load: () => Promise<T>
  onLoaded: (value: T) => void
  onChunkError?: (error: unknown) => void
  onError?: (error: unknown) => void
}): GuardedChunkLoader {
  let state: 'idle' | 'loading' | 'loaded' | 'failed' = 'idle'
  let generation = 0
  return {
    get state() { return state },
    maybeLoad() {
      if (state !== 'idle') return false
      state = 'loading'
      const run = ++generation
      void options.load().then(
        value => {
          if (run !== generation) return
          state = 'loaded'
          try {
            options.onLoaded(value)
          } catch (error) {
            // A throwing onLoaded must not become an unhandled rejection (IDOK-784).
            if (run !== generation) return
            state = 'failed'
            options.onError?.(error)
          }
        },
        error => {
          if (run !== generation) return
          state = 'failed'
          if (isChunkLoadError(error)) {
            options.onChunkError?.(error)
          }
          options.onError?.(error)
        },
      )
      return true
    },
    reset() {
      generation++
      state = 'idle'
    },
  }
}
