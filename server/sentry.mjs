// API 的 Sentry 接线（配合 server/instrument.mjs）。
// 没有 SENTRY_DSN 时 withSentry 原样直通，本地跑不加载任何上报逻辑。
import * as Sentry from '@sentry/node'

// 把路径里的 id 收敛成 :id，避免每个反馈/玩家 ID 都变成一条新路由标签
const ID_SEGMENT = /(?<=\/)(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|legacy-\d+|[0-9a-f]{16,64}|\d{3,})(?=\/|$)/gi

export function routeTag(pathname) {
  return pathname.replace(ID_SEGMENT, ':id').slice(0, 200)
}

/** 每个请求一个隔离 scope：带路由标签，抛出时上报再抛回（保持原来的 500 行为）。 */
export async function withSentry(request, run) {
  if (!Sentry.getClient()) return run()
  return Sentry.withIsolationScope(async scope => {
    const path = routeTag(new URL(request.url).pathname)
    scope.setTag('route', path)
    scope.setContext('request', {method: request.method, route: path})
    try {
      return await run()
    } catch (error) {
      Sentry.captureException(error)
      throw error
    }
  })
}
