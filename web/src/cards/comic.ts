/**
 * 漫画层：叠在 3D 牌桌上的一层 DOM，放爆字（碰！杠！！胡！！）、喊牌气泡、集中线、冲击帧和震屏。
 * 3D 只给世界坐标，这里投影成屏幕位置；减少动态效果时只淡入淡出文字，不震、不闪、不拉集中线。
 * 最近一次爆字写在层的 data-pow 上，自动化测试和 Agent 不用截图也能确认特效放了什么。
 */
import * as THREE from 'three'

export type Pow = 'pon' | 'chi' | 'kong' | 'win' | 'lose' | 'slap' | 'bomb' | 'rocket' | 'call'

/** 每种字的尺寸（相对牌桌短边）、停留时间、要不要集中线和冲击帧。 */
const KIND: Record<Pow, {size: number; ms: number; lines: boolean; impact: number; quake: boolean}> = {
  pon: {size: .2, ms: 1000, lines: false, impact: 0, quake: false},
  chi: {size: .17, ms: 900, lines: false, impact: 0, quake: false},
  kong: {size: .27, ms: 1300, lines: true, impact: 90, quake: true},
  win: {size: .46, ms: 1400, lines: true, impact: 120, quake: true},
  lose: {size: .26, ms: 1300, lines: false, impact: 0, quake: false},
  slap: {size: .12, ms: 560, lines: false, impact: 0, quake: false},
  bomb: {size: .3, ms: 1300, lines: true, impact: 90, quake: true},
  rocket: {size: .36, ms: 1600, lines: true, impact: 120, quake: true},
  call: {size: 0, ms: 1250, lines: false, impact: 0, quake: false},
}

export function createComic(opts: {canvas: HTMLCanvasElement; camera: THREE.Camera; calm: boolean}) {
  const motion = typeof matchMedia === 'function' ? matchMedia('(prefers-reduced-motion: reduce)') : null
  const isCalm = (): boolean => opts.calm || !!motion?.matches
  const layer = document.createElement('div')
  layer.className = `cd-comic${isCalm() ? ' calm' : ''}`
  // 爆字是情绪，不是信息：出牌、吃碰杠、结算都另有文字记录，读屏不重复播。
  layer.setAttribute('aria-hidden', 'true')
  const timers = new Set<number>()
  const pt = new THREE.Vector3()
  let w = 0, h = 0
  let impactId = 0, quakeId = 0

  function later(ms: number, run: () => void): number {
    const id = window.setTimeout(() => { timers.delete(id); run() }, ms)
    timers.add(id)
    return id
  }

  function cancel(id: number): void {
    clearTimeout(id)
    timers.delete(id)
  }

  /** 记下出生时刻：层被挪到新 .cd-felt 时 CSS 动画会从头放，靠负延迟接上原来的进度。 */
  function born(el: HTMLElement): void {
    el.dataset.born = String(performance.now())
  }

  /** 层跟着牌桌 DOM 走：界面重渲染换掉 .cd-felt 时重新挂回去。 */
  function mount(host: HTMLElement, width: number, height: number): void {
    w = width; h = height
    if (layer.parentElement === host) return
    const t = performance.now()
    layer.querySelectorAll<HTMLElement>('[data-born]').forEach(el => { el.style.animationDelay = `${Math.round(Number(el.dataset.born) - t)}ms` })
    host.appendChild(layer)
  }

  function screen(at: THREE.Vector3 | null): [number, number] {
    if (!at) return [w / 2, h * .4]
    pt.copy(at).project(opts.camera)
    if (pt.z > 1) return [w / 2, h * .4]
    const padX = Math.min(56, w * .12), padY = Math.min(48, h * .12)
    let x = Math.min(w - padX, Math.max(padX, (pt.x + 1) / 2 * w))
    let y = Math.min(h - padY, Math.max(padY, (1 - pt.y) / 2 * h))
    // 避让右下角视角签筒，避免喊牌气泡或爆字被签筒盖住。
    const compact = w <= 720 || h <= 480
    const stickW = compact ? 120 : 155
    const stickH = compact ? 132 : 168
    if (x > w - stickW && y > h - stickH) y = Math.max(padY, h - stickH)
    return [x, y]
  }

  function pop(kind: Pow, text: string, at: THREE.Vector3 | null): void {
    if (!w || !h) return
    const spec = KIND[kind]
    const [x, y] = screen(kind === 'win' || kind === 'lose' ? null : at)
    const el = document.createElement('div')
    el.className = kind === 'call' ? 'cd-call' : `cd-pow cd-pow-${kind}`
    const short = Math.min(w, h)
    const size = Math.round(Math.max(kind === 'slap' ? 64 : 104, Math.min(kind === 'win' ? 360 : 230, short * spec.size)))
    const tilt = kind === 'call' ? 0 : (Math.random() * 2 - 1) * (kind === 'win' ? 4 : 10)
    el.style.cssText = `left:${x}px;top:${y}px;--s:${size}px;--tilt:${tilt.toFixed(1)}deg;--ms:${spec.ms}ms;--len:${[...text].length}`
    if (kind === 'call') el.textContent = text
    else {
      const label = document.createElement('b')
      label.textContent = text
      el.append(document.createElement('i'), label)
    }
    // 同屏限流：连续快走牌时不让多枚爆字/气泡叠糊整桌（主爆字最多 1 个，喊牌气泡最多 2 个）。
    if (kind === 'call') {
      const calls = layer.querySelectorAll('.cd-call')
      for (let i = 0; i <= calls.length - 2; i++) calls[i].remove()
    } else {
      layer.querySelectorAll('.cd-pow').forEach(old => old.remove())
    }
    born(el)
    layer.appendChild(el)
    layer.dataset.pow = text
    later(spec.ms + 60, () => el.remove())
    const calmNow = isCalm()
    layer.classList.toggle('calm', calmNow)
    if (calmNow) return
    if (spec.lines) speedLines(x, y, kind === 'win' ? 1 : .7)
    if (spec.impact) impact(spec.impact)
    if (spec.quake) quake(kind === 'win' || kind === 'rocket' ? 'big' : 'small')
  }

  /** 集中线：以爆字为心的放射细线，外圈实、里圈空。 */
  function speedLines(x: number, y: number, power: number): void {
    const el = document.createElement('div')
    el.className = 'cd-speed'
    el.style.cssText = `--x:${x}px;--y:${y}px;--rot:${Math.round(Math.random() * 360)}deg;--power:${power}`
    born(el)
    layer.appendChild(el)
    later(820, () => el.remove())
  }

  /** 冲击帧：整桌反相成黑白一两帧，再回到正常。 */
  function impact(ms: number): void {
    cancel(impactId)
    opts.canvas.style.filter = 'invert(1) grayscale(1) contrast(2.6)'
    impactId = later(ms, () => {
      opts.canvas.style.filter = 'grayscale(1) contrast(1.7) brightness(1.25)'
      impactId = later(70, () => { opts.canvas.style.filter = '' })
    })
  }

  function quake(level: 'small' | 'big'): void {
    const host = layer.parentElement
    if (!host) return
    host.classList.remove('cd-quake', 'cd-quake-big')
    void host.offsetWidth
    host.classList.add(level === 'big' ? 'cd-quake-big' : 'cd-quake')
    cancel(quakeId)
    quakeId = later(level === 'big' ? 620 : 420, () => host.classList.remove('cd-quake', 'cd-quake-big'))
  }

  /** 新局清场：没放完的字、线、滤镜都收掉。 */
  function clear(): void {
    for (const id of timers) clearTimeout(id)
    timers.clear()
    layer.replaceChildren()
    delete layer.dataset.pow
    opts.canvas.style.filter = ''
    layer.parentElement?.classList.remove('cd-quake', 'cd-quake-big')
  }

  const onMotion = (): void => {
    const calmNow = isCalm()
    layer.classList.toggle('calm', calmNow)
    if (calmNow) {
      cancel(impactId)
      cancel(quakeId)
      opts.canvas.style.filter = ''
      layer.parentElement?.classList.remove('cd-quake', 'cd-quake-big')
    }
  }
  motion?.addEventListener?.('change', onMotion)

  function dispose(): void {
    motion?.removeEventListener?.('change', onMotion)
    clear()
    layer.remove()
  }

  return {pop, mount, clear, dispose}
}

export type Comic = ReturnType<typeof createComic>
