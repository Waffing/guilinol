// 必须是 entry 的第一个 import：Sentry 要在其它模块（telemetry/three/世界数据）之前初始化，
// 才能捕获启动阶段的错误并给后续请求带上 trace 头。
import {initSentry} from './sentry'

initSentry()
