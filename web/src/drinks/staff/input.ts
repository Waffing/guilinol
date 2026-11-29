import { isTextInputTarget } from '../../walk/input-guard.ts'
import type { DrinksStaffShiftSession } from './shift.ts'

export interface DrinksStaffInputOptions {
  readonly session: DrinksStaffShiftSession
  readonly onAfterInput?: () => void
}

export interface DrinksStaffInputController {
  setActive(active: boolean): void
  dispose(): void
}

const DIGIT_SLOT_MAP: Readonly<Record<string, number>> = {
  Digit1: 0,
  Digit2: 1,
  Digit3: 2,
  Digit4: 3,
}

const CLOSE_MOVE_KEYS = new Set(['KeyW', 'KeyA', 'KeyS', 'KeyD', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'])

/**
 * 奶茶打工桌面快捷键与切后台暂停监听：
 * - `visibilitychange` 切后台自动暂停计时与耐心条；
 * - 制作台打开时（capture 阶段优先拦截，绝不漏给走路/跳跃）：
 *   - `1–4`：对应备料 4 格
 *   - `Space`：主键按住/松手/拍打/压膜/叫号（自动忽略 `e.repeat`）
 *   - `5`：按住 0.5s 倒掉废杯重做
 *   - `Tab`：切换下一张挂票
 *   - `Esc` / 轻推 `WASD`：收台并保留当前半成品进度
 */
export function bindDrinksStaffInput(opts: DrinksStaffInputOptions): DrinksStaffInputController {
  const { session, onAfterInput } = opts
  let keyListenersBound = false
  let disposed = false

  function onVisibilityChange(): void {
    if (disposed || typeof document === 'undefined') return
    session.setPaused(Boolean(document.hidden))
    onAfterInput?.()
  }

  function onKeyDown(e: KeyboardEvent): void {
    if (disposed) return
    if (isTextInputTarget(e.target)) return
    const snap = session.getSnapshot()

    if (snap.settlingOpen) {
      if (e.code === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        if (!snap.hitCap) {
          session.resumeShiftFromSettlement()
        } else {
          session.confirmClockOut()
        }
        onAfterInput?.()
      }
      return
    }

    if (!snap.craftingOpen) return

    if (e.code === 'Escape' || CLOSE_MOVE_KEYS.has(e.code)) {
      e.preventDefault()
      e.stopPropagation()
      session.closeCraftBench()
      onAfterInput?.()
      return
    }

    if (e.code === 'Tab') {
      e.preventDefault()
      e.stopPropagation()
      if (!e.repeat) {
        session.cycleTicket()
        onAfterInput?.()
      }
      return
    }

    if (e.code in DIGIT_SLOT_MAP) {
      e.preventDefault()
      e.stopPropagation()
      if (!e.repeat) {
        session.tapPrepSlot(DIGIT_SLOT_MAP[e.code]!)
        onAfterInput?.()
      }
      return
    }

    if (e.code === 'Space') {
      e.preventDefault()
      e.stopPropagation()
      if (!e.repeat) {
        session.primaryPressDown()
        onAfterInput?.()
      }
      return
    }

    if (e.code === 'Digit5') {
      e.preventDefault()
      e.stopPropagation()
      if (!e.repeat) {
        session.setDumpHolding(true)
        onAfterInput?.()
      }
    }
  }

  function onKeyUp(e: KeyboardEvent): void {
    if (disposed) return
    const snap = session.getSnapshot()
    if (!snap.craftingOpen) return

    if (e.code === 'Space') {
      e.preventDefault()
      e.stopPropagation()
      session.primaryPressUp()
      onAfterInput?.()
      return
    }

    if (e.code === 'Digit5') {
      e.preventDefault()
      e.stopPropagation()
      session.setDumpHolding(false)
      onAfterInput?.()
    }
  }

  function onWindowBlur(): void {
    if (disposed) return
    const snap = session.getSnapshot()
    if (!snap.craftingOpen) return
    session.primaryPressUp()
    session.setDumpHolding(false)
    onAfterInput?.()
  }

  function bindKeyListeners(): void {
    if (keyListenersBound || disposed || typeof window === 'undefined' || typeof window.addEventListener !== 'function') return
    keyListenersBound = true
    window.addEventListener('keydown', onKeyDown, true)
    window.addEventListener('keyup', onKeyUp, true)
    window.addEventListener('blur', onWindowBlur)
  }

  function unbindKeyListeners(): void {
    if (!keyListenersBound || typeof window === 'undefined' || typeof window.removeEventListener !== 'function') return
    keyListenersBound = false
    window.removeEventListener('keydown', onKeyDown, true)
    window.removeEventListener('keyup', onKeyUp, true)
    window.removeEventListener('blur', onWindowBlur)
  }

  if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
    document.addEventListener('visibilitychange', onVisibilityChange)
  }

  return {
    setActive(active: boolean) {
      if (disposed) return
      if (active) bindKeyListeners()
      else unbindKeyListeners()
    },
    dispose() {
      if (disposed) return
      disposed = true
      unbindKeyListeners()
      if (typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
        document.removeEventListener('visibilitychange', onVisibilityChange)
      }
    },
  }
}
