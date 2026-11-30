/** 弱网 / 省流检测（IDOK-495）。每次调用都现读 navigator.connection，DevTools 或 Playwright 运行时切网速立刻生效；
 *  `?net=slow` 强制弱网，供确定性测试用。只做判断，不缓存结果。 */
type NetworkInformation = EventTarget & {saveData?: boolean; effectiveType?: string}

const SLOW_TYPE = /(^|-)2g$|3g/i

function connection(): NetworkInformation | undefined {
  return (navigator as Navigator & {connection?: NetworkInformation}).connection
}

let parsedSearch: string | undefined, parsedSlow = false
/** URL 强制弱网：`?net=slow`。按 location.search 字符串记忆（replaceState 改了就重读），进城前每帧调用也不重复解析。 */
export function forcedSlowNetwork(): boolean {
  try {
    const search = location.search
    if (search !== parsedSearch) { parsedSearch = search; parsedSlow = new URLSearchParams(search).get('net') === 'slow' }
    return parsedSlow
  } catch { return false }
}

export function saveDataEnabled(): boolean {
  return connection()?.saveData === true
}

/** 2G / 3G（含 slow-2g）或省流模式。 */
export function isWeakNetwork(): boolean {
  if (forcedSlowNetwork()) return true
  const info = connection()
  if (!info) return false
  return info.saveData === true || (!!info.effectiveType && SLOW_TYPE.test(info.effectiveType))
}

/** 网络档位变化（不支持 Network Information API 的浏览器永不触发）。返回取消订阅。 */
export function onNetworkChange(listener: () => void): () => void {
  const info = connection()
  if (!info?.addEventListener) return () => {}
  info.addEventListener('change', listener)
  return () => info.removeEventListener('change', listener)
}
