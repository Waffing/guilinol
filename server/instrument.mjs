// 必须比应用先加载：node --import ./server/instrument.mjs server/index.mjs
// 这样 Sentry 才能在 pg / http 模块被 import 之前挂上自动埋点。
import * as Sentry from '@sentry/node'

const LOCAL_OR_PRIVATE_HOST_RE = /^(?:localhost|127\.\d+\.\d+\.\d+|0\.0\.0\.0|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(?:1[6-9]|2\d|3[01])\.\d+\.\d+|169\.254\.\d+\.\d+|\[?(?:::1|fe80:.*|fc[0-9a-f]{2}:.*|fd[0-9a-f]{2}:.*)\]?)$/i

function isProductionOriginUrl(raw) {
  if (!raw) return true
  try {
    const parsed = new URL(raw)
    if (parsed.protocol !== 'https:') return false
    const host = parsed.hostname.toLowerCase()
    if (!host || LOCAL_OR_PRIVATE_HOST_RE.test(host) || host.endsWith('.local') || host.endsWith('.localhost')) return false
    return true
  } catch {
    return false
  }
}

/** 仅在 k8s 生产环境初始化（不以 pod 名判断），本地 dev / 预发即使带 DSN 也不上报。 */
export function resolveServerSentryConfig(env = process.env) {
  const dsn = env.SENTRY_DSN?.trim()
  if (!dsn) return { enabled: false, reason: 'missing_dsn' }
  if (env.NODE_ENV !== 'production') return { enabled: false, reason: 'non_production_node_env' }
  if (!env.KUBERNETES_SERVICE_HOST) return { enabled: false, reason: 'not_in_kubernetes' }
  const expectedNs = env.SENTRY_PROD_NAMESPACE || 'idoknow'
  if (env.K8S_NAMESPACE !== expectedNs) return { enabled: false, reason: 'non_production_namespace' }
  if (!env.K8S_NODE_NAME) return { enabled: false, reason: 'missing_node_name' }
  if (env.SENTRY_PROD_NODE && env.K8S_NODE_NAME !== env.SENTRY_PROD_NODE) return { enabled: false, reason: 'non_production_node' }
  if (!isProductionOriginUrl(env.PUBLIC_ORIGIN)) return { enabled: false, reason: 'non_production_origin' }
  return {
    enabled: true,
    dsn,
    release: env.SENTRY_RELEASE || env.GIT_SHA || undefined,
    environment: env.SENTRY_ENVIRONMENT || 'production-hk01',
    tracesSampleRate: Number(env.SENTRY_TRACES_SAMPLE_RATE ?? 0.1),
    namespace: env.K8S_NAMESPACE,
    node: env.K8S_NODE_NAME,
  }
}

const config = resolveServerSentryConfig()
if (config.enabled) {
  Sentry.init({
    dsn: config.dsn,
    release: config.release,
    environment: config.environment,
    // 线上先采 10% 的 trace；错误事件不采样，全部上报。
    tracesSampleRate: config.tracesSampleRate,
    // 玩家是学生、且这里有 QQ/微信身份：默认不上报 IP、请求体、cookie
    dataCollection: { userInfo: false, cookies: false, httpBodies: [] },
  })
  Sentry.setTag('service', 'glol-api')
  Sentry.setTag('k8s_namespace', config.namespace)
  Sentry.setTag('k8s_node', config.node)
}
