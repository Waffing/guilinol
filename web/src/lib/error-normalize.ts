// Helpers for tagging intentional cancellation aborts and normalizing non-Error rejection payloads.

const expectedAborts = new WeakSet<object>()
const guardedTargets = new WeakSet<object>()

export const EXPECTED_ABORT_MESSAGE_RE = /^(?:AbortError:\s*)?Aborted:\s+/i
// 国产安卓壳浏览器注入的 SDK：UC 的 UCShellJava、部分 ROM 的 LIDNotifyId（IDOK-715 13/16）
export const THIRD_PARTY_WEBVIEW_ERROR_RE = /window\.android\.unLoad is not a function|\bandroid\.unLoad\b|UCShellJava\.\w+ is not a function|\bLIDNotifyId is not defined\b/i

export function isThirdPartyWebViewError(reason: unknown, message = ''): boolean {
  if (reason && typeof reason === 'object' && 'stack' in reason && typeof reason.stack === 'string') {
    const detail = 'message' in reason ? String(reason.message) : message
    const frames = reason.stack.split('\n').filter(line => !/^\s*(?:Type)?Error:/.test(line))
    if (/undefined is not an object \(evaluating ['"]a\.tagName\.match['"]\)/.test(detail) &&
        frames.some(line => /\bucbrowser_script\.js\b/.test(line)) &&
        !frames.some(line => (typeof location !== 'undefined' && line.includes(location.origin + '/')) || /(?:^|[\s(@])\/?assets\//.test(line))) return true
  }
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

/** 宿主/壳浏览器注入脚本：报错与本站代码无关，且事件里没有任何本站 origin 的栈帧。 */
export const INJECTED_JSBRIDGE_RE = /^jsBridge is not defined$/i

type SentryEventLike = {
  message?: string
  exception?: {values?: {type?: string; value?: string; stacktrace?: {frames?: {filename?: string; abs_path?: string; in_app?: boolean}[]}}[]}
}

export function isUserScriptThrow(reason: unknown, event?: SentryEventLike): boolean {
  if (reason && typeof reason === 'object' && 'stack' in reason && typeof reason.stack === 'string') {
    const first = reason.stack.trim().split(/\r?\n/).find(line => line.trim() && !/^\s*(?:\w*Error|DOMException)(?:\s*:|$)/.test(line))
    if (first) return /^(?:\s*at\s+(?:[^()]*\s+\()?|[^@]*@)?user-script:[\w.-]+:\d+:\d+\)?\s*$/.test(first.trim())
  }
  const frames = event?.exception?.values?.[0]?.stacktrace?.frames
  const top = frames?.[frames.length - 1]
  return /^user-script:[\w.-]+$/.test(top?.abs_path || top?.filename || '')
}

export function compactFaultFrames(stack: string): string[] {
  return Array.from(stack.matchAll(/((?:user-script:)?[\w.-]{1,60}):(\d{1,7}):(\d{1,7})\)?$/gm),
    ([,file,line,column]) => `${file}:${line}:${column}`).slice(0,5)
}

/** 事件里是否存在本站 origin 的栈帧（有就说明可能是我们的代码，不能按注入噪音过滤）。 */
export function hasOwnOriginFrame(event: SentryEventLike, origin: string): boolean {
  const prefix = origin.replace(/\/+$/, '')
  for (const value of event.exception?.values ?? []) {
    for (const frame of value.stacktrace?.frames ?? []) {
      const file = frame.abs_path || frame.filename || ''
      if (!file) continue
      if (file.startsWith(prefix) || /^(?:\/assets\/|\.?\/(?:web|assets)\/)/.test(file)) return true
    }
  }
  return false
}

/** 未捕获拒绝里只有外部注入脚本才会出现的普通对象：键恰为 code + message。 */
export function isInjectedRejectionObject(reason: unknown): boolean {
  if (!reason || typeof reason !== 'object' || reason instanceof Error) return false
  const keys = Object.keys(reason as Record<string, unknown>).sort()
  if (keys.length !== 2 || keys[0] !== 'code' || keys[1] !== 'message') return false
  const value = (reason as {code?: unknown}).code
  return typeof value === 'string' || typeof value === 'number'
}

/** 无任何文件信息的语法错误：外部脚本注入或旧构建残留，本站代码会带文件名。 */
export function isFramelessSyntaxError(event: SentryEventLike): boolean {
  const values = event.exception?.values ?? []
  if (!values.length) return false
  const syntax = values.find((value) => value.type === 'SyntaxError')
  if (!syntax) return false
  return !(syntax.stacktrace?.frames ?? []).some((frame) => {
    const file = frame.filename ?? ''
    return !!file && !/^<.*>$/.test(file) && file !== 'native'
  })
}

/** Sentry 把未捕获拒绝归一成 UnhandledRejection 事件后，外部注入脚本的对象只剩「keys: code, message」。 */
export function isInjectedRejectionEvent(event: SentryEventLike): boolean {
  const value = (event.exception?.values ?? []).find((item) => item.type === 'UnhandledRejection')
  if (!value) return false
  return /keys: code, message$/i.test(value.value ?? '')
}

/** 纯传输失败的 TypeError（Safari「Load failed」/ Chrome「Failed to fetch」/ Firefox「NetworkError」）。 */
const TRANSPORT_MESSAGE_RE = /load failed|failed to fetch|networkerror when attempting|network request failed|the network connection was lost/i
export function isTransportTypeError(event: SentryEventLike): boolean {
  const values = event.exception?.values ?? []
  const hit = values.find((value) => value.type === 'TypeError')
  return !!hit && TRANSPORT_MESSAGE_RE.test(`${hit.value ?? ''} ${event.message ?? ''}`)
}

// 壳浏览器注入脚本：UC 浏览器的 ucbrowser_script.js 会把自己的 TypeError 冒泡成页面错误，
// 栈里全是它自己的帧（IDOK-792 C）。只按「栈文件名」判定，绝不按消息内容判定。
export const INJECTED_BROWSER_SCRIPT_RE = /(?:^|[^\w])ucbrowser_script(?:[._-][A-Za-z0-9]+)?\.js/i

/**
 * 本站打包产物的帧：与 hasOwnOriginFrame 用同一套判据（origin 可能不存在——CDN 域名与 location.origin
 * 不同，或 vite base 用了相对路径），所以除了 origin 还要认 /assets/ 与 ./web/ 这类路径（IDOK-794 #4）。
 */
const OWN_ASSET_FRAME_RE = /\/(?:assets|web)\/[^\s)]*\.js/

export function isInjectedBrowserScriptError(reason: unknown, origin = ''): boolean {
  if (!(reason instanceof Error)) return false
  const stack = reason.stack ?? ''
  if (!INJECTED_BROWSER_SCRIPT_RE.test(stack)) return false
  // 只要栈里出现本站的帧（origin 或本站产物路径），就可能牵涉我们的代码，一律不过滤
  if (origin && stack.includes(origin)) return false
  if (OWN_ASSET_FRAME_RE.test(stack)) return false
  return true
}

/** 只拿到文件名/URL 时（非 Error 的抛法）用它判断是不是壳浏览器注入的脚本。 */
export function isInjectedBrowserScriptFile(file: string | undefined | null): boolean {
  return typeof file === 'string' && INJECTED_BROWSER_SCRIPT_RE.test(file)
}
