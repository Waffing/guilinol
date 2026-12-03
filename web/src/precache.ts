import {isWeakNetwork} from './lib/network'

/** 注册 PWA 预缓存 service worker（仅生产构建）。
 *  预缓存会一次性发出上百个请求，不能在首屏和「开始游览」的资源下载抢带宽：
 *  等页面完全空闲再注册；省流量模式、2G/3G 直接跳过（下次网络好再装）。
 *  世界数据（manifest / opening / overview / 核心地标）不在安装时下载：进城可操作后由 `warmWorldPrecache()`
 *  通知 SW 在空闲时以低优先级、并发 2 补齐，见 sw.js 的 WORLD_PRECACHE（IDOK-495）。 */
const swUsable = () =>
  !import.meta.env.DEV && 'serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')

type IdleWindow = Window & { requestIdleCallback?: (cb: () => void, options?: { timeout: number }) => void }
const whenIdle = (run: () => void, timeout: number, fallback: number) => {
  const idle = (window as IdleWindow).requestIdleCallback
  if (idle) idle.call(window, run, { timeout })
  else globalThis.setTimeout(run, fallback)
}

export function registerPrecache() {
  if (!swUsable() || isWeakNetwork()) return
  const register = () => {
    navigator.serviceWorker.register(`/sw/${__BUILD_SHA__}`, { scope: '/' }).catch(() => {})
  }
  const idle = () => whenIdle(register, 8000, 3000)
  if (document.readyState === 'complete') idle()
  else window.addEventListener('load', idle, { once: true })
}

function loadedWorldPaths(): string[] {
  try {
    const out: string[] = []
    for (const entry of performance.getEntriesByType('resource') as PerformanceResourceTiming[]) {
      const url = new URL(entry.name)
      if (url.origin !== location.origin) continue
      const p = url.pathname
      if (/^\/landmarks\/[^/]+\.(?:glb|json)$/.test(p) || /^\/city-upgrade\/(?:index\.json|shards\/.+\.json)$/.test(p) || /^\/world\/(?:opening(?:\.[0-9a-f]{8})?\.bin|peaks[^/]*\.bin|overview[^/]*|underlay[^/]*|.+\.glc)$/.test(p)) {
        out.push(p)
      }
    }
    return [...new Set(out)]
  } catch { return [] }
}

let warmed = false
/** 进城可操作之后调用一次：空闲时请已激活的 SW 补齐世界缓存（含本次首屏已下载但先于 SW 激活的地标/瓦片）。弱网 / 省流量 / 无 SW 时什么都不做。 */
export function warmWorldPrecache() {
  if (warmed || !swUsable() || isWeakNetwork()) return
  warmed = true
  whenIdle(() => {
    void navigator.serviceWorker.ready
      .then(registration => {
        if (!isWeakNetwork()) registration.active?.postMessage({ type: 'warm-world', extra: loadedWorldPaths() })
      })
      .catch(() => {})
  }, 10000, 4000)
}
