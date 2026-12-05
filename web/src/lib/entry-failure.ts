import {isChunkLoadError} from './chunk-recovery'
import {JsonError} from './json'
import {isTransportFailure} from './rapier-wasm'
import {WorldFormatError} from '../world-format'

/** three throws this when the browser refuses a context, e.g. right after a GPU process crash. */
export const isWebGLUnavailable = (error: unknown) =>
  error instanceof Error && /creating WebGL context/i.test(error.message)

/** 资源取回来了但不是资源：错误码、CDN/SPA 兜底返回 HTML、截断、空负载、二进制头不对。 */
const RESOURCE_FAILURE_RE =
  /\bHTTP \d{3}\b|unexpected HTML response|WASM returned HTML|truncated response|empty response payload|payload too small|unexpected binary header/i

/** 超时：英文 timed out / timeout 与中文「超时」。 */
const TIMEOUT_RE = /timed? ?out|timeout|超时/i

/** 模块过期 / chunk 加载失败。 */
export const CHUNK_FAILURE_MESSAGE = '页面已更新或模块加载失败，请点击重试刷新'
/** 浏览器拿不到 WebGL。 */
export const WEBGL_FAILURE_MESSAGE = '浏览器暂时无法使用显卡（WebGL）。请重试；仍不行就完全关闭浏览器再打开'
/** 只有真的连不上或资源取不回来时才说的那句。 */
export const NETWORK_FAILURE_MESSAGE = '网络或场景资源不可用，请重试'
/** 加载/预热超时：不是网络问题，别让玩家去换网。 */
export const TIMEOUT_FAILURE_MESSAGE = '进场等得有点久，请再试一次（设备较忙或网络较慢时容易这样）'
/** 兜底：既不是网络也不是已知类别的内部错误。 */
export const GENERIC_FAILURE_MESSAGE = '进入桂林时出了点问题，请重试'

/** 场景资源不可用：传输层失败（复用 rapier-wasm 的那一份判据）+ 取回错误码 / HTML / 截断 / 空负载。 */
export function isSceneResourceFailure(error: unknown): boolean {
  if (error instanceof JsonError) return true
  const message = error instanceof Error ? error.message : typeof error === 'string' ? error : ''
  return RESOURCE_FAILURE_RE.test(message) || isTransportFailure(message)
}

/**
 * 进场失败时给玩家的一句话（IDOK-352）。
 * 旧实现把所有未知错误都兜成「网络或场景资源不可用，请重试」：加载超时、内部报错也这么说，玩家会去换网。
 * 六档各说各的：模块过期 / WebGL 不可用 / 街区数据 / 超时 / 场景资源不可用 / 其它内部错误。
 */
export function landingFailureMessage(error: unknown): string {
  if (isChunkLoadError(error)) return CHUNK_FAILURE_MESSAGE
  if (isWebGLUnavailable(error)) return WEBGL_FAILURE_MESSAGE
  if (error instanceof WorldFormatError) return error.message
  const message = error instanceof Error ? error.message : ''
  if (message.includes('街区')) return message
  // JsonError 自带 4xx/5xx 文案（504 就是「网关超时（504）」），先于超时判定：那是服务端回的错误，不是等太久。
  if (error instanceof JsonError) return NETWORK_FAILURE_MESSAGE
  if (TIMEOUT_RE.test(message)) return TIMEOUT_FAILURE_MESSAGE
  if (isSceneResourceFailure(error)) return NETWORK_FAILURE_MESSAGE
  return GENERIC_FAILURE_MESSAGE
}
