import './update-check.css'
import {
  fetchLiveBuildSha,
  registerChunkRecoveryHandler,
  runChunkRecovery,
  type ChunkRecoveryOptions,
} from '../lib/chunk-recovery'

// IDOK-204: a phone tab can stay open across releases. Each release replaces the hashed chunks, so a stale page keeps
// running but its lazy imports (map/atlas, settings, …) 404 and those parts of the HUD silently never appear.
// Compare our build sha with /version.json and offer a one-tap refresh instead of leaving a half-built HUD.

const BUILD = typeof __BUILD_SHA__ === 'string' ? __BUILD_SHA__ : ''
const PERIOD = 30*60_000, MIN_GAP = 5*60_000
let lastCheck = 0, shown = false, pending: Promise<void> | undefined

export function checkForUpdate(force = false): Promise<void> {
  if (!BUILD || shown) return Promise.resolve()
  if (pending) return pending
  if (!force && Date.now()-lastCheck < MIN_GAP) return Promise.resolve()
  lastCheck = Date.now()
  return pending = fetchLiveBuildSha()
    .then(sha => { if (sha && sha !== BUILD) showRefresh('网上桂林有新版本') })
    .catch(() => {})
    .finally(() => { pending = undefined })
}

function showRefresh(label = '网上桂林有新版本') {
  if (shown) return
  shown = true
  const bar = document.createElement('button')
  bar.type = 'button'; bar.className = 'update-pill'
  bar.setAttribute('aria-label', `${label}，点按刷新`)
  const badge = document.createElement('i')
  badge.setAttribute('aria-hidden', 'true')
  badge.textContent = label.includes('新版本') ? '新' : '!'
  const text = document.createElement('span')
  text.textContent = label
  const action = document.createElement('b')
  action.textContent = '刷新'
  bar.append(badge, text, action)
  bar.onclick = () => location.reload()
  document.body.append(bar)
  requestAnimationFrame(() => bar.classList.add('show'))
}

/** Shared refresh pill banner (reused by Rapier lock/OOM fallback without duplicating DOM). */
export function showRefreshPill(label = '网上桂林有新版本') {
  showRefresh(label)
}

export async function recoverFromChunkError(error: unknown, options: ChunkRecoveryOptions = {}): Promise<boolean> {
  return runChunkRecovery(
    error,
    {
      buildSha: BUILD,
      storage: typeof sessionStorage !== 'undefined' ? sessionStorage : null,
      reload: () => location.reload(),
      showRefresh,
      notifyToast: (text, ms = 3500) => {
        window.dispatchEvent(new CustomEvent('walk:toast', { detail: { text, ms } }))
      },
    },
    options,
  )
}

registerChunkRecoveryHandler(recoverFromChunkError)

export function watchForUpdates() {
  if (!BUILD) return
  // Vite fires a cancelable vite:preloadError when a lazy JS chunk or CSS asset cannot be fetched.
  // Do NOT call event.preventDefault(): suppressing the default throw makes Vite resolve dynamic
  // import() to undefined (causing "Cannot read properties of undefined (reading 'preloadWalk')" / FRONTEND-3).
  window.addEventListener('vite:preloadError', event => {
    const payload = (event as Event & { payload?: unknown }).payload
    console.warn('[update-check] vite:preloadError', payload)
    void recoverFromChunkError(payload ?? new Error('Unable to preload CSS for stale chunk'), { force: true })
  })
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') void checkForUpdate() })
  window.addEventListener('pageshow', event => { if (event.persisted) void checkForUpdate(true) })
  window.setInterval(() => { if (document.visibilityState === 'visible') void checkForUpdate() }, PERIOD)
  lastCheck = Date.now()
}
