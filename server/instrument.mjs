// 必须比应用先加载：node --import ./server/instrument.mjs server/index.mjs
// 这样 Sentry 才能在 pg / http 模块被 import 之前挂上自动埋点。
import * as Sentry from '@sentry/node'

const dsn = process.env.SENTRY_DSN

if (dsn) {
  Sentry.init({
    dsn,
    release: process.env.SENTRY_RELEASE || process.env.GIT_SHA || undefined,
    environment: process.env.NODE_ENV === 'production' ? 'production' : 'development',
    // 线上先采 10% 的 trace；错误事件不采样，全部上报。
    tracesSampleRate: Number(process.env.SENTRY_TRACES_SAMPLE_RATE ?? 0.1),
    // 玩家是学生、且这里有 QQ/微信身份：默认不上报 IP、请求体、cookie
    dataCollection: {userInfo: false, cookies: false, httpBodies: []},
  })
  Sentry.setTag('service', 'glol-api')
}
