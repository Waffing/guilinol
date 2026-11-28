// 必须是 entry 的第一个 import：Sentry 要在其它模块（telemetry/three/世界数据）之前初始化，
// 才能捕获启动阶段的错误并给后续请求带上 trace 头。
// 在 initSentry() 之前安装预期取消拦截器，确保 window AT_TARGET 触发顺序早于 Sentry / MXANA。
import {installExpectedAbortGuard} from './lib/error-normalize'
import {initSentry} from './sentry'

installExpectedAbortGuard()
initSentry()
