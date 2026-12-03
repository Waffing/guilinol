// Sentry 前端错误上报。DSN 由构建期注入（VITE_SENTRY_DSN），公开仓库里不存任何 key。
// 只在有 DSN 时初始化：本地开发或没配 DSN 的构建保持原来的行为，不额外加载 SDK。
import * as Sentry from '@sentry/browser'
import type {AssetFetchFailure} from './lib/rapier-wasm'
import {isUserScriptThrow} from './lib/error-normalize'
import type {SeverityLevel} from '@sentry/browser'
import {identityTags} from './lib/identity'
import {EXPECTED_ABORT_MESSAGE_RE, INJECTED_JSBRIDGE_RE, THIRD_PARTY_WEBVIEW_ERROR_RE, hasOwnOriginFrame, isExpectedAbort, isFramelessSyntaxError, isInjectedBrowserScriptError, isInjectedRejectionEvent, isInjectedRejectionObject, isThirdPartyWebViewError, isTransportTypeError} from './lib/error-normalize'

const PRODUCTION_HOSTNAMES = new Set(['glol.rcpd.cc'])
const PRIVATE_OR_LOCAL_HOST_RE = /^(?:localhost|127\.\d+\.\d+\.\d+|0\.0\.0\.0|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(?:1[6-9]|2\d|3[01])\.\d+\.\d+|169\.254\.\d+\.\d+|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d+\.\d+|\[?(?:::1|fe80:.*|fc[0-9a-f]{2}:.*|fd[0-9a-f]{2}:.*)\]?)$/i

export function isPrivateOrLocalHostname(hostname: string): boolean {
  const host = hostname.trim().toLowerCase().replace(/\.$/, '')
  if (!host) return true
  if (PRIVATE_OR_LOCAL_HOST_RE.test(host)) return true
  if (host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal') || host.endsWith('.localdomain')) return true
  // 纯 IP 字面量一律不当作正式生产域名入口
  if (/^\d+(?:\.\d+){3}$/.test(host) || host.includes(':')) return true
  return false
}

export function isProductionBrowser(loc: Pick<Location, 'protocol' | 'hostname'> | undefined = typeof location !== 'undefined' ? location : undefined): boolean {
  if (!loc) return false
  if (loc.protocol !== 'https:') return false
  const host = loc.hostname.trim().toLowerCase().replace(/\.$/, '')
  if (!host || isPrivateOrLocalHostname(host)) return false
  return PRODUCTION_HOSTNAMES.has(host)
}

const dsn = (import.meta as { env?: Record<string, string | undefined> }).env?.VITE_SENTRY_DSN
const release = typeof __BUILD_SHA__ === 'string' ? __BUILD_SHA__ : undefined
// 只在正式 HTTPS 生产域名初始化，本地 dev / preview / 内网地址即便编译了 DSN 也不上报
const production = isProductionBrowser()
const tracesSampleRate = 0.1

export const sentryEnabled = Boolean(dsn) && production

let state: (() => { mode: string; x: number; z: number }) | undefined
const warnedAssets = new Set<string>()

export function reportAssetTransport(info: AssetFetchFailure): boolean {
  if (info.reason !== 'network-transport' && !info.reason.startsWith('network-error')) return false
  if (!sentryEnabled) return true
  breadcrumb('assetTransportFailure', {...info})
  if (warnedAssets.has(info.url)) return true
  warnedAssets.add(info.url)
  const key = `glol.assetTransport:${info.url}`
  try {
    if (sessionStorage.getItem(key)) return true
    sessionStorage.setItem(key, '1')
  } catch {}
  captureSignal('asset_fetch_transport_failed', {...info}, {level: 'warning', fingerprint: ['asset_fetch_transport_failed']})
  return true
}
/** telemetry 提供的当前玩法/位置快照，用来给事件打标签（同一个玩家位置便于复现）。 */
export function setSentryState(read: () => { mode: string; x: number; z: number }) {
  state = read
}

export function initSentry(loc?: Pick<Location, 'protocol' | 'hostname'>) {
  if (!dsn || !isProductionBrowser(loc)) return
  Sentry.init({
    dsn,
    release,
    environment: 'production',
    tracesSampleRate,
    // IP 只由 Sentry 入库侧记录（userInfo），UA 由浏览器自动上报；身份用显式 tag（IDOK-835）。
    // v11 用 dataCollection 控制（sendDefaultPii 已移除）。
    // userInfo: true 才会让 Sentry 记录请求来源 IP（浏览器直连 sentry.io，拿到的是真实客户端 IP）。
    dataCollection: {userInfo: true, cookies: false, httpBodies: [], urlQueryParams: false},
    integrations: [
      // 只采页面导航与 fetch 性能；不装 Session Replay（canvas 游戏录不到画面，反而吃掉移动端带宽）
      // 排除 blob:/data: 内存对象 URL（Three.js GLTFLoader 内嵌贴图解码会产生多次 blob: fetch，避免误报 N+1 API Call）
      Sentry.browserTracingIntegration({
        shouldCreateSpanForRequest: (url) => !/^(?:blob|data):/i.test(url),
      }),
    ],
    // 跨域脚本拿不到堆栈，留着只是噪音；真正要查的 ourselves 错误有完整 stack。
    ignoreErrors: [
      /^Script error\.?$/i,
      /^ResizeObserver loop (completed with undelivered notifications|limit exceeded)/i,
      // 落地/传送被取消是预期流程，不是故障（上层已在 land() 里处理）
      /^AbortError: signal is aborted without reason$/i,
      EXPECTED_ABORT_MESSAGE_RE,
      // 国内安卓 WebView / 壳浏览器注入的卸载回调（宿主侧缺少 window.android.unLoad 方法）
      THIRD_PARTY_WEBVIEW_ERROR_RE,
      // 浏览器扩展注入的脚本
      /Cannot redefine property: ethereum/i,
    ],
    denyUrls: [
      /^chrome-extension:\/\//i,
      /^moz-extension:\/\//i,
      /^safari-extension:\/\//i,
      /^safari-web-extension:\/\//i,
      /ucbrowser_script\.js/i,
    ],
    beforeSend(event, hint) {
      if (!isProductionBrowser()) return null
      const wrapped = hint?.originalException as {assetFailure?: AssetFetchFailure} | undefined
      const info = wrapped?.assetFailure
      if (typeof info?.reason === 'string' && typeof info.url === 'string' && reportAssetTransport(info)) return null
      if (isUserScriptThrow(hint?.originalException, event)) return null
      if (isExpectedAbort(hint?.originalException)) return null
      if (isThirdPartyWebViewError(hint?.originalException, event.message)) return null
      // 宿主/壳浏览器注入脚本的噪音：每条都要求「没有任何本站 origin 的栈帧」，
      // 同样的错误只要带本站帧就必须照常上报（IDOK-715 Z/11/R）
      const here = typeof location !== 'undefined' ? location.origin : ''
      const ownFrame = here ? hasOwnOriginFrame(event, here) : false
      if (!ownFrame) {
        if (INJECTED_JSBRIDGE_RE.test(event.message ?? '')) return null
        if (isFramelessSyntaxError(event)) return null
        // 壳浏览器注入脚本自己抛的错（如 UC 的 ucbrowser_script.js）：栈里没有任何本站帧就丢弃（IDOK-792 C）
        if (isInjectedBrowserScriptError(hint?.originalException, here)) return null
      }
      if (!ownFrame && isInjectedRejectionObject(hint?.originalException)) return null
      if (!ownFrame && isInjectedRejectionEvent(event)) return null
      // 纯传输失败不是代码缺陷：降级成 warning 并固定指纹，不丢弃（IDOK-715 M/P）
      if (!ownFrame && isTransportTypeError(event)) {
        event.level = 'warning'
        event.fingerprint = ['network-transport']
      }
      const snapshot = state?.()
      if (snapshot) {
        event.tags = { ...event.tags, play_mode: snapshot.mode, grid: `${Math.floor(snapshot.x / 250)},${Math.floor(snapshot.z / 250)}` }
      }
      // 身份标签（uid / 昵称 / 设备指纹，IDOK-835）：只在登录后存在，登出立刻消失。
      const ids = identityTags()
      if (Object.keys(ids).length) event.tags = { ...event.tags, ...ids }
      return event
    },
  })
}

/** 业务里已经判定为异常、但被 catch 住不想抛的地方，用这个显式上报。 */
/** 非 Error 的抛出（Firefox 内存耗尽会抛字符串 'out of memory'）归一成 Error，避免上报成不可读事件。 */
function normalizeThrown(error: unknown): Error {
  if (error instanceof Error) return error
  let text: string
  if (typeof error === 'string') text = error
  else {
    try { text = JSON.stringify(error) ?? String(error) } catch { text = String(error) }
  }
  const normalized = new Error(text || 'Non-Error thrown')
  normalized.name = 'NonError'
  return normalized
}

export function captureError(
  error: unknown,
  context?: Record<string, unknown>,
  tags?: Record<string, string>,
) {
  if (!sentryEnabled) return
  // tags 会进 Sentry 的分面筛选；rapier 这类错误必须能按区块/标签聚合（IDOK-715 F-5）
  Sentry.captureException(normalizeThrown(error), {
    ...(context ? { extra: context } : {}),
    ...(tags ? { tags } : {}),
  })
}

/** 非异常信号（WebGL 上下文丢失等）。用 captureEvent 而不是 captureMessage：
 *  Sentry v11 默认 attachStacktrace，captureMessage 会被合成为无类型的 exception，
 *  标题变成 captureSignal 这类函数名，一条信号被拆成多条 issue（IDOK-715 F-J/H/9/W）。 */
export function captureSignal(
  message: string,
  context?: Record<string, unknown>,
  options: { level?: SeverityLevel; fingerprint?: string[] } = {},
) {
  if (!sentryEnabled) return
  Sentry.captureEvent({
    message,
    level: options.level ?? 'warning',
    extra: context,
    fingerprint: options.fingerprint ?? ['signal', message],
  })
}

/** 现有的自定义遥测事件转成 breadcrumb：出错时能看到当时在干什么。 */
export function breadcrumb(category: string, data?: Record<string, unknown>) {
  if (!sentryEnabled) return
  Sentry.addBreadcrumb({ category, data, level: 'info' })
}
