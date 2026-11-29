// Helpers for tagging intentional cancellation aborts and normalizing non-Error rejection payloads.

const expectedAborts = new WeakSet<object>()
const guardedTargets = new WeakSet<object>()

export const EXPECTED_ABORT_MESSAGE_RE = /^(?:AbortError:\s*)?Aborted:\s+/i
export const THIRD_PARTY_WEBVIEW_ERROR_RE = /window\.android\.unLoad is not a function|\bandroid\.unLoad\b/i

export function isThirdPartyWebViewError(reason: unknown, message = ''): boolean {
  if (message && THIRD_PARTY_WEBVIEW_ERROR_RE.test(message)) return true
  if (typeof reason === 'string') return THIRD_PARTY_WEBVIEW_ERROR_RE.test(reason)
  if (reason instanceof Error) return THIRD_PARTY_WEBVIEW_ERROR_RE.test(reason.message)
  if (typeof reason === 'object' && reason !== null && 'message' in reason) {
    return THIRD_PARTY_WEBVIEW_ERROR_RE.test(String((reason as { message?: unknown }).message ?? ''))
  }
  return false
}

export function createExpectedAbort(tag: string): Error {
  const message = `Aborted: ${tag}`
  const reason =
    typeof DOMException === 'function'
      ? new DOMException(message, 'AbortError')
      : Object.assign(new Error(message), { name: 'AbortError' })
  expectedAborts.add(reason)
  return reason
}

export function isExpectedAbort(reason: unknown): boolean {
  return typeof reason === 'object' && reason !== null && expectedAborts.has(reason)
}

export function installExpectedAbortGuard(
  target: Pick<EventTarget, 'addEventListener'> | null | undefined = typeof window !== 'undefined' ? window : undefined,
): void {
  if (!target || typeof target.addEventListener !== 'function' || guardedTargets.has(target)) return
  guardedTargets.add(target)
  // Register BEFORE Sentry/MXANA so AT_TARGET listener order suppresses our intentional internal aborts first.
  target.addEventListener('unhandledrejection', event => {
    const reason = (event as Event & { reason?: unknown }).reason
    if (isExpectedAbort(reason)) {
      event.preventDefault()
      event.stopImmediatePropagation()
    }
  }, true)
}

export function isAbortError(reason: unknown): boolean {
  if (isExpectedAbort(reason)) return true
  if (typeof reason === 'object' && reason !== null && 'name' in reason) {
    return (reason as { name?: unknown }).name === 'AbortError'
  }
  return false
}

export function isCrossOriginScriptError(event: {
  message?: string
  filename?: string
  lineno?: number
  error?: unknown
}): boolean {
  return (
    !event.error &&
    !event.filename &&
    (!event.lineno || event.lineno === 0) &&
    /script error/i.test(event.message ?? '')
  )
}

export interface NormalizedRejection {
  summary: string
  filename: string
  line: number
  isPlainObject: boolean
}

export function describeRejectionReason(reason: unknown): NormalizedRejection {
  if (reason instanceof Error) {
    let filename = ''
    let line = 0
    if (typeof reason.stack === 'string') {
      const frame = reason.stack
        .split('\n')
        .slice(1)
        .join('\n')
        .match(/(?:https?:\/\/[^\s)]+\/)([^/\s)]+?):(\d+):\d+(?:\)|$)/m)
      if (frame) {
        filename = frame[1]
        line = Number(frame[2])
      }
    }
    const label = [reason.name, reason.message].filter(Boolean).join(': ').slice(0, 160)
    return { summary: label || 'Error', filename, line, isPlainObject: false }
  }

  if (typeof reason === 'object' && reason !== null) {
    const rec = reason as Record<string, unknown>
    const parts: string[] = []
    for (const key of ['name', 'code', 'status', 'message', 'error', 'reason'] as const) {
      const v = rec[key]
      if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') {
        parts.push(`${key}=${String(v).slice(0, 80)}`)
      }
    }
    if (!parts.length) {
      try {
        const json = JSON.stringify(reason)
        if (json && json !== '{}') parts.push(json.slice(0, 160))
      } catch {
        const keys = Object.keys(rec).slice(0, 6)
        if (keys.length) parts.push(`keys=${keys.join(',')}`)
      }
    }
    const tag = Object.prototype.toString.call(reason)
    return {
      summary: (parts.length ? parts.join(' ') : tag).slice(0, 160),
      filename: '',
      line: 0,
      isPlainObject: true,
    }
  }

  return {
    summary: String(reason ?? 'undefined').slice(0, 160),
    filename: '',
    line: 0,
    isPlainObject: false,
  }
}

export function sendTelemetryPayload(
  url: string,
  blob: Blob,
  nav: { sendBeacon?: (u: string, data: BodyInit) => boolean } | undefined = typeof navigator !== 'undefined' ? navigator : undefined,
  fetchFn: typeof fetch | undefined = typeof fetch === 'function' ? fetch : undefined,
): boolean {
  if (nav && typeof nav.sendBeacon === 'function') {
    try {
      return nav.sendBeacon(url, blob)
    } catch {
      // Fall through to keepalive fetch fallback.
    }
  }
  if (typeof fetchFn === 'function') {
    void fetchFn(url, {
      method: 'POST',
      body: blob,
      keepalive: true,
      credentials: 'same-origin',
    }).catch(() => {})
    return true
  }
  return false
}
