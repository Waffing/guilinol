// Sentry 前端错误上报。DSN 由构建期注入（VITE_SENTRY_DSN），公开仓库里不存任何 key。
// 只在有 DSN 时初始化：本地开发或没配 DSN 的构建保持原来的行为，不额外加载 SDK。
import * as Sentry from '@sentry/browser'
import {EXPECTED_ABORT_MESSAGE_RE, THIRD_PARTY_WEBVIEW_ERROR_RE, isExpectedAbort, isThirdPartyWebViewError} from './lib/error-normalize'

const dsn = (import.meta as { env?: Record<string, string | undefined> }).env?.VITE_SENTRY_DSN
const release = typeof __BUILD_SHA__ === 'string' ? __BUILD_SHA__ : undefined
// 生产域名判定而不是 MODE：CDN 上的构建同样是 production mode，但要和本地 dev 区分开。
const production = typeof location !== 'undefined' && location.hostname === 'glol.rcpd.cc'
// 采样率按环境分开：本地全采，线上先取 0.1（可在 Sentry 项目里改）。
const tracesSampleRate = production ? 0.1 : 1.0

export const sentryEnabled = Boolean(dsn)

let state: (() => { mode: string; x: number; z: number }) | undefined
/** telemetry 提供的当前玩法/位置快照，用来给事件打标签（同一个玩家位置便于复现）。 */
export function setSentryState(read: () => { mode: string; x: number; z: number }) {
  state = read
}

export function initSentry() {
  if (!dsn) return
  Sentry.init({
    dsn,
    release,
    environment: production ? 'production' : 'development',
    tracesSampleRate,
    // 玩家身份、IP、请求体一律不上报：这是公开游戏，用户是学生。
    // v11 用 dataCollection 控制（sendDefaultPii 已移除）。
    dataCollection: {userInfo: false, cookies: false, httpBodies: [], urlQueryParams: false},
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
      if (isExpectedAbort(hint?.originalException)) return null
      if (isThirdPartyWebViewError(hint?.originalException, event.message)) return null
      const snapshot = state?.()
      if (snapshot) {
        event.tags = { ...event.tags, play_mode: snapshot.mode, grid: `${Math.floor(snapshot.x / 250)},${Math.floor(snapshot.z / 250)}` }
      }
      return event
    },
  })
}

/** 业务里已经判定为异常、但被 catch 住不想抛的地方，用这个显式上报。 */
export function captureError(error: unknown, context?: Record<string, unknown>) {
  if (!sentryEnabled) return
  Sentry.captureException(error, context ? { extra: context } : undefined)
}

/** 非异常信号（WebGL 上下文丢失等），发一条带标签的 message，不做指纹聚合之外的噪音。 */
export function captureSignal(message: string, context?: Record<string, unknown>) {
  if (!sentryEnabled) return
  Sentry.captureMessage(message, { level: 'warning', extra: context })
}

/** 现有的自定义遥测事件转成 breadcrumb：出错时能看到当时在干什么。 */
export function breadcrumb(category: string, data?: Record<string, unknown>) {
  if (!sentryEnabled) return
  Sentry.addBreadcrumb({ category, data, level: 'info' })
}
