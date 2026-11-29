// 浏览器兼容小工具（IDOK-620）：国产浏览器常见 Chromium 86–100，没有 AbortSignal.timeout / roundRect；
// 隐私模式下 localStorage 会直接抛错。

/** AbortSignal.timeout 的兼容写法（Chromium <103、Safari <16 没有，直接调会抛错导致请求根本没发）。 */
export function timeoutSignal(ms:number):AbortSignal {
  if (typeof AbortSignal.timeout === 'function') return AbortSignal.timeout(ms)
  const controller = new AbortController()
  setTimeout(() => controller.abort(),ms)
  return controller.signal
}

const memory = new Map<string,string>()
/** localStorage，写不进去（隐私模式、配额满）时退回内存，本次会话内照样可用。 */
export const safeStore = {
  getItem(key:string):string|null {
    if (memory.has(key)) return memory.get(key)!
    try { return localStorage.getItem(key) } catch { return null }
  },
  setItem(key:string, value:string) {
    try { localStorage.setItem(key,value); memory.delete(key) } catch { memory.set(key,value) }
  },
  removeItem(key:string) {
    memory.delete(key)
    try { localStorage.removeItem(key) } catch { /* 隐私模式 */ }
  },
}

/** 页面关闭时也送得出去的 POST：优先 sendBeacon（Firefox 133 以前 fetch keepalive 不可用）。 */
export function sendOnExit(url:string, data:unknown):boolean {
  const body = JSON.stringify(data)
  try { if (navigator.sendBeacon?.(url,new Blob([body],{type:'application/json'}))) return true } catch { /* 换 fetch */ }
  try { void fetch(url,{method:'POST',headers:{'Content-Type':'application/json'},body,keepalive:true}).catch(() => {}); return true } catch { return false }
}

/** 退出 / 切后台：iOS Safari 的 pagehide 不可靠，两个事件都听。 */
export function onExit(run:() => void) {
  addEventListener('pagehide',run)
  document.addEventListener('visibilitychange',() => { if (document.visibilityState === 'hidden') run() })
}

/** 老 Chromium（<99）/ Firefox（<112）没有 roundRect，画地图会中途抛错。 */
export function polyfillRoundRect() {
  for (const proto of [globalThis.CanvasRenderingContext2D?.prototype,globalThis.Path2D?.prototype]) {
    if (!proto || typeof proto.roundRect === 'function') continue
    const define = proto as unknown as {roundRect:(x:number,y:number,w:number,h:number,r?:number|number[])=>void}
    define.roundRect = function(this:CanvasRenderingContext2D, x, y, w, h, r = 0) {
      const want = Array.isArray(r) ? Number(r[0] ?? 0) : r, k = Math.max(0,Math.min(want,Math.abs(w)/2,Math.abs(h)/2))
      this.moveTo(x+k,y); this.lineTo(x+w-k,y); this.quadraticCurveTo(x+w,y,x+w,y+k); this.lineTo(x+w,y+h-k); this.quadraticCurveTo(x+w,y+h,x+w-k,y+h)
      this.lineTo(x+k,y+h); this.quadraticCurveTo(x,y+h,x,y+h-k); this.lineTo(x,y+k); this.quadraticCurveTo(x,y,x+k,y); this.closePath()
    }
  }
}
