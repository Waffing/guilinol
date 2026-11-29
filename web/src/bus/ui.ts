/**
 * 公交乘车 UI「山水印」（IDOK-639 M3）。
 *
 * 只有三件：
 *  ① `.bus-platform` 底部正中站台签：候车墨牌（线路印 + 「站名 · 约 N 秒进站」）/ 全屏唯一朱印主键「上车 ¥2」/ 余额不足墨牌；
 *  ② `.bus-banner`  顶部正中报站签：单行墨牌 + 线路印，「下一站 / 即将到站 / 已到站 · 站名」，刷卡回执淡显在右；
 *  ③ `.bus-dock`    右下乘车工具牌：换座（A/D）· 窗景/车外（T）· 按铃 → 已按铃 → 下车（F，开门时唯一朱印）。
 *
 * - 只用 theme.css 令牌与原语（.ui-seal-btn / .ui-key / .ui-num），浮在画布上不开 backdrop-filter（IDOK-297）。
 * - 逐字段脏检查：每帧只做数值 / 引用比较，状态不变零 DOM 写入、零字符串拼接；倒计时归一到整秒 / 整分才重写。
 * - 读屏：类别变化（进站、可上车、余额不足、报站、换座、刷卡）经 aria-live="polite" 播报，倒计时秒数不播报。
 */
import './bus.css'
import type {
  BusAccent,
  BusPlatformUiState,
  BusRideUiState,
  BusSeatId,
  BusUiCallbacks,
  BusUiHandle,
} from './types.ts'

type PlatformMode = 'wait' | 'ready' | 'short'
type BannerTone = 'run' | 'near' | 'open'
type MainTone = 'bell' | 'rung' | 'alight'

const SVG_NS = 'http://www.w3.org/2000/svg'

/** 24 网格刻线小像（1.6 描边、圆头，颜色跟 currentColor）。 */
const ICON = {
  prev: ['M14.6 5.4 8 12l6.6 6.6'],
  next: ['M9.4 5.4 16 12l-6.6 6.6'],
  window: [
    'M4.5 5h15a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1h-15a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1z',
    'm3.8 16.2 4.4-4.9 3.1 3.3 2.5-2.7 6.4 5.4',
  ],
  outside: [
    'M4.2 16.2V8.4a2.2 2.2 0 0 1 2.2-2.2h11.2a2.2 2.2 0 0 1 2.2 2.2v7.8',
    'M3 16.2h18',
    'M4.6 10.6h14.8',
    'M6.4 16.2a1.5 1.5 0 1 0 3 0',
    'M14.6 16.2a1.5 1.5 0 1 0 3 0',
  ],
  bell: [
    'M12 4.6a4.9 4.9 0 0 0-4.9 4.9v3.4L5.5 15.6h13l-1.6-2.7V9.5A4.9 4.9 0 0 0 12 4.6z',
    'M10.2 18.4a1.9 1.9 0 0 0 3.6 0',
  ],
  alight: ['M13.4 4.6H6.2v14.8h7.2', 'M10.6 12h9', 'm16.8 8.8 3.2 3.2-3.2 3.2'],
} as const

type IconName = keyof typeof ICON

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, text?: string): HTMLElementTagNameMap[K] {
  const n = document.createElement(tag)
  n.className = cls
  if (text !== undefined) n.textContent = text
  return n
}

function icon(name: IconName): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, 'svg')
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('class', 'bus-ico')
  svg.setAttribute('data-ico', name)
  svg.setAttribute('fill', 'none')
  svg.setAttribute('stroke', 'currentColor')
  svg.setAttribute('stroke-width', '1.6')
  svg.setAttribute('stroke-linecap', 'round')
  svg.setAttribute('stroke-linejoin', 'round')
  svg.setAttribute('aria-hidden', 'true')
  svg.setAttribute('focusable', 'false')
  for (const d of ICON[name]) {
    const p = document.createElementNS(SVG_NS, 'path')
    p.setAttribute('d', d)
    svg.append(p)
  }
  return svg
}

function keycap(k: string): HTMLElement {
  const n = el('kbd', 'ui-key', k)
  n.setAttribute('aria-hidden', 'true')
  return n
}

function hiddenDot(): HTMLElement {
  const n = el('span', 'bus-dot', '·')
  n.setAttribute('aria-hidden', 'true')
  return n
}

function seal(): HTMLElement {
  const n = el('span', 'bus-seal ui-num')
  n.setAttribute('aria-hidden', 'true')
  return n
}

/** 「2路」→「2」：印面只刻线路号。 */
function routeDigits(code: string): string {
  return code.endsWith('路') ? code.slice(0, -1) : code
}

/** 「右窗中座」→「右窗中」。 */
function shortSeat(label: string): string {
  return label.endsWith('座') ? label.slice(0, -1) : label
}

/** 倒计时归一为整数键：-1 无来车；0 已进站；1–119 秒；≥1000 为 1000 + 分钟。 */
function etaKey(sec: number | undefined): number {
  if (sec === undefined || !Number.isFinite(sec)) return -1
  if (sec <= 0.5) return 0
  if (sec <= 119) return Math.max(1, Math.ceil(sec))
  return 1000 + Math.round(sec / 60)
}

function etaLong(key: number): string {
  if (key < 0) return '暂无来车'
  if (key === 0) return '车已进站'
  if (key < 1000) return `约 ${key} 秒进站`
  return `约 ${key - 1000} 分钟进站`
}

function etaShort(key: number): string {
  if (key === 0) return '已进站'
  if (key < 1000) return `${key}秒`
  return `${key - 1000}分`
}

/** 鼠标 / 触摸点按后交还焦点，避免空格等键再次触发按钮；键盘激活（detail = 0）保留焦点。 */
function releaseFocus(btn: HTMLButtonElement, e: MouseEvent): void {
  if (e.detail > 0) btn.blur()
}

export function createBusUi(callbacks: BusUiCallbacks): BusUiHandle {
  // ---- 读屏播报（常驻、视觉隐藏）：站台类别变化走这里，元素出现即播报不丢 ----
  const announcer = el('div', 'bus-sr')
  announcer.dataset.busUi = 'announcer'
  announcer.setAttribute('aria-live', 'polite')
  announcer.setAttribute('aria-atomic', 'true')

  // =========================================================================
  // ① 站台签
  // =========================================================================
  const platform = el('div', 'bus-platform')
  platform.dataset.busUi = 'platform'
  platform.setAttribute('role', 'group')
  platform.setAttribute('aria-label', '公交站台')
  platform.hidden = true

  const wait = el('div', 'bus-platform__wait')
  const pSeal = seal()
  const pLine = el('span', 'bus-platform__line')
  const pStop = el('span', 'bus-platform__stop')
  const pEta = el('span', 'bus-platform__eta ui-num')
  pLine.append(pStop, hiddenDot(), pEta)
  const pAlt = el('span', 'bus-platform__alt ui-num')
  pAlt.hidden = true
  wait.append(pSeal, pLine, pAlt)

  const board = el('button', 'bus-platform__board ui-seal-btn')
  board.type = 'button'
  board.setAttribute('aria-keyshortcuts', 'F')
  const boardLabel = el('span', 'bus-platform__label ui-num')
  board.append(boardLabel, keycap('F'))
  board.addEventListener('click', e => {
    releaseFocus(board, e)
    if (!board.disabled) callbacks.onBoard()
  })
  platform.append(wait, board)

  // =========================================================================
  // ② 报站签
  // =========================================================================
  const banner = el('div', 'bus-banner')
  banner.dataset.busUi = 'banner'
  banner.setAttribute('role', 'group')
  banner.setAttribute('aria-label', '公交报站')
  banner.hidden = true

  const bSeal = seal()
  const bMain = el('span', 'bus-banner__main')
  bMain.setAttribute('aria-live', 'polite')
  bMain.setAttribute('aria-atomic', 'true')
  const bRoute = el('span', 'bus-sr')
  const bState = el('span', 'bus-banner__state')
  const bStop = el('span', 'bus-banner__stop')
  bMain.append(bRoute, bState, hiddenDot(), bStop)
  const bAside = el('span', 'bus-banner__aside')
  bAside.hidden = true
  const bFare = el('span', 'bus-banner__fare ui-num')
  bFare.setAttribute('aria-live', 'polite')
  bFare.hidden = true
  banner.append(bSeal, bMain, bAside, bFare)

  // =========================================================================
  // ③ 乘车工具牌
  // =========================================================================
  const dock = el('div', 'bus-dock')
  dock.dataset.busUi = 'dock'
  dock.setAttribute('role', 'group')
  dock.setAttribute('aria-label', '乘车操作')
  dock.hidden = true

  function dockButton(cls: string, shortcut: string, onPress: () => void): HTMLButtonElement {
    const b = el('button', cls)
    b.type = 'button'
    b.setAttribute('aria-keyshortcuts', shortcut)
    b.addEventListener('click', e => {
      releaseFocus(b, e)
      onPress()
    })
    return b
  }

  const seatGroup = el('div', 'bus-dock__seat')
  seatGroup.setAttribute('role', 'group')
  seatGroup.setAttribute('aria-label', '换座')
  const prev = dockButton('bus-dock__step', 'A', () => callbacks.onPrevSeat())
  prev.dataset.dir = 'prev'
  prev.setAttribute('aria-label', '上一个座位')
  prev.append(keycap('A'), icon('prev'))
  const seatName = el('span', 'bus-dock__seat-name')
  seatName.setAttribute('aria-live', 'polite')
  const next = dockButton('bus-dock__step', 'D', () => callbacks.onNextSeat())
  next.dataset.dir = 'next'
  next.setAttribute('aria-label', '下一个座位')
  next.append(icon('next'), keycap('D'))
  seatGroup.append(prev, seatName, next)

  const view = dockButton('bus-dock__view', 'T', () => callbacks.onToggleView())
  const viewLabel = el('span', 'bus-dock__label')
  view.append(icon('window'), icon('outside'), viewLabel, keycap('T'))

  const main = dockButton('bus-dock__main', 'F', () => callbacks.onBellOrAlight())
  const mainLabel = el('span', 'bus-dock__label')
  main.append(icon('bell'), icon('alight'), mainLabel, keycap('F'))

  const sep = (): HTMLElement => {
    const s = el('i', 'bus-dock__sep')
    s.setAttribute('aria-hidden', 'true')
    return s
  }
  dock.append(seatGroup, sep(), view, sep(), main)

  document.body.append(platform, banner, dock, announcer)

  // =========================================================================
  // 站台签更新（逐字段脏检查）
  // =========================================================================
  let pVisible = false
  let pMode: PlatformMode | '' = ''
  let pRoute = ''
  let pAccent: BusAccent | '' = ''
  let pStopName = ''
  let pEtaKey = -2
  let pAltCode: string | undefined
  let pAltKey = -2
  let pFare = -1
  let pFree: boolean | null = null

  function platformPhrase(): string {
    if (pMode === 'ready') {
      return pFree ? `${pRoute}已进站，可以免费上车` : `${pRoute}已进站，可以上车，车费 ${pFare} 元`
    }
    if (pMode === 'short') return `${pRoute}已进站，余额不足，乘车需 ${pFare} 元`
    return `${pStopName}，${pRoute}${etaLong(pEtaKey)}`
  }

  function updatePlatform(s: BusPlatformUiState): void {
    if (!s.visible) {
      if (pVisible) {
        pVisible = false
        platform.hidden = true
      }
      return
    }
    let speak = false
    let labelDirty = false
    if (!pVisible) {
      pVisible = true
      platform.hidden = false
      speak = true
    }
    if (s.routeCode !== pRoute) {
      pRoute = s.routeCode
      pSeal.textContent = routeDigits(s.routeCode)
      speak = true
    }
    if (s.accent !== pAccent) {
      pAccent = s.accent
      platform.dataset.accent = s.accent
    }
    if (s.stopName !== pStopName) {
      pStopName = s.stopName
      pStop.textContent = s.stopName
      speak = true
    }
    const mode: PlatformMode = !s.canBoard ? 'wait' : s.insufficientFunds ? 'short' : 'ready'
    if (mode !== pMode) {
      pMode = mode
      platform.dataset.state = mode
      board.disabled = mode === 'short'
      labelDirty = true
      speak = true
    }
    if (s.fareYuan !== pFare || s.freeTourMode !== pFree) {
      pFare = s.fareYuan
      pFree = s.freeTourMode
      labelDirty = true
    }
    if (labelDirty && mode !== 'wait') {
      if (mode === 'short') {
        boardLabel.textContent = `余额不足 · 需 ¥${pFare}`
        board.setAttribute('aria-label', `余额不足，乘车需 ${pFare} 元`)
      } else if (pFree) {
        boardLabel.textContent = '上车 · 免费'
        board.setAttribute('aria-label', `免费乘坐${pRoute}，上车`)
      } else {
        boardLabel.textContent = `上车 ¥${pFare}`
        board.setAttribute('aria-label', `乘坐${pRoute}，上车，车费 ${pFare} 元`)
      }
    }
    if (mode === 'wait') {
      const k = etaKey(s.etaSec)
      if (k !== pEtaKey) {
        pEtaKey = k
        pEta.textContent = etaLong(k)
      }
      const ak = s.altRouteCode ? etaKey(s.altEtaSec) : -1
      if (s.altRouteCode !== pAltCode || ak !== pAltKey) {
        pAltCode = s.altRouteCode
        pAltKey = ak
        const show = s.altRouteCode !== undefined && s.altRouteCode !== '' && ak >= 0
        pAlt.hidden = !show
        if (show) pAlt.textContent = `${s.altRouteCode} ${etaShort(ak)}`
      }
    }
    if (speak) announcer.textContent = platformPhrase()
  }

  // =========================================================================
  // 报站签 + 工具牌更新（逐字段脏检查）
  // =========================================================================
  let rActive = false
  let rRoute = ''
  let rAccent: BusAccent | '' = ''
  let rTone: BannerTone | '' = ''
  let rStop = ''
  let rLandmark: string | null = null
  let rFare: string | null = null
  let rSeated: boolean | null = null
  let rSeatId: BusSeatId | '' = ''
  let rFirst: boolean | null = null
  let rMain: MainTone | '' = ''

  function updateRide(s: BusRideUiState): void {
    if (!s.active) {
      if (rActive) {
        rActive = false
        banner.hidden = true
        dock.hidden = true
        rSeated = null
      }
      return
    }
    if (!rActive) {
      rActive = true
      banner.hidden = false
    }
    if (s.routeCode !== rRoute) {
      rRoute = s.routeCode
      bSeal.textContent = routeDigits(s.routeCode)
      bRoute.textContent = `${s.routeCode} `
    }
    if (s.accent !== rAccent) {
      rAccent = s.accent
      banner.dataset.accent = s.accent
    }
    const tone: BannerTone = s.doorsOpen ? 'open' : s.approaching ? 'near' : 'run'
    if (tone !== rTone) {
      rTone = tone
      banner.dataset.tone = tone
      bState.textContent = tone === 'open' ? '已到站' : tone === 'near' ? '即将到站' : '下一站'
    }
    const stop = s.doorsOpen ? s.currentStopName : s.nextStopName
    if (stop !== rStop) {
      rStop = stop
      bStop.textContent = stop
    }
    if (s.nextLandmark !== rLandmark) {
      rLandmark = s.nextLandmark
      bAside.textContent = s.nextLandmark
      bAside.hidden = s.nextLandmark === ''
    }
    if (s.fareNotice !== rFare) {
      rFare = s.fareNotice
      bFare.textContent = s.fareNotice
      bFare.hidden = s.fareNotice === ''
      banner.dataset.fare = s.fareNotice === '' ? '0' : '1'
    }

    const seated = s.phase === 'seated'
    if (seated !== rSeated) {
      rSeated = seated
      dock.hidden = !seated
    }
    if (s.seatId !== rSeatId) {
      rSeatId = s.seatId
      seatName.textContent = shortSeat(s.seatLabel)
    }
    if (s.firstPerson !== rFirst) {
      rFirst = s.firstPerson
      // 按键写的是「切换去」的视角：窗景中显示「车外」，车外时显示「窗景」
      const target = s.firstPerson ? 'outside' : 'window'
      view.dataset.target = target
      viewLabel.textContent = target === 'outside' ? '车外' : '窗景'
      view.setAttribute('aria-label', target === 'outside' ? '切换到车外视角' : '切换到窗景视角')
    }
    const mainTone: MainTone = s.doorsOpen ? 'alight' : s.bellRung ? 'rung' : 'bell'
    if (mainTone !== rMain) {
      rMain = mainTone
      main.dataset.tone = mainTone
      if (mainTone === 'alight') {
        mainLabel.textContent = '下车'
        main.setAttribute('aria-label', '下车')
      } else if (mainTone === 'rung') {
        mainLabel.textContent = '已按铃'
        main.setAttribute('aria-label', '已按下车铃，到站开门后下车')
      } else {
        mainLabel.textContent = '按铃'
        main.setAttribute('aria-label', '按下车铃')
      }
    }
  }

  function dispose(): void {
    platform.remove()
    banner.remove()
    dock.remove()
    announcer.remove()
  }

  return { updatePlatform, updateRide, dispose }
}
