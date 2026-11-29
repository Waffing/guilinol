import * as THREE from 'three'

export interface BenchCameraOffsetState {
  readonly active: boolean
  readonly blend: number
  readonly offsetX: number
  readonly offsetY: number
}

export interface DrinksBenchCameraController {
  setActive(active: boolean): void
  step(dtSec: number): void
  getState(): BenchCameraOffsetState
  dispose(): void
}

const TRANSITION_SEC = 0.32

function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false
  try {
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches
  } catch {
    return false
  }
}

function getViewportSize(): { w: number; h: number } {
  if (typeof window === 'undefined') return { w: 1280, h: 720 }
  const w = Math.max(320, Math.round(window.innerWidth || 1280))
  const h = Math.max(320, Math.round(window.innerHeight || 720))
  return { w, h }
}

/**
 * 制作台取景视口偏移控制器（基于 `PerspectiveCamera.setViewOffset`，不改变世界坐标，杜绝镜头穿墙）：
 * - 桌面端与竖屏将 3D 吧台杯体轻抬至顶栏票夹与底侧制作台之间的中心视野；
 * - 横屏将 3D 视野轻移至左侧，避开右侧制作台操作抽屉；
 * - `prefers-reduced-motion: reduce` 时瞬时切换无缓动；收台/卸载时彻底 `clearViewOffset()`。
 */
export function createDrinksBenchCameraController(camera: THREE.Camera): DrinksBenchCameraController {
  const persp = (camera as THREE.PerspectiveCamera).isPerspectiveCamera
    ? (camera as THREE.PerspectiveCamera)
    : null

  let targetActive = false
  let blend = 0
  let appliedOffset = false
  let lastOffsetX = 0
  let lastOffsetY = 0
  let disposed = false

  function computeTargetOffsets(w: number, h: number): { ox: number; oy: number } {
    const isLandscapePhone = h <= 500 && w > h
    if (isLandscapePhone) {
      return {
        ox: Math.round(w * 0.14),
        oy: Math.round(h * 0.04),
      }
    }
    const isPortraitPhone = w <= 540 && h > w
    if (isPortraitPhone) {
      return {
        ox: 0,
        oy: Math.round(h * 0.14),
      }
    }
    return {
      ox: 0,
      oy: Math.round(h * 0.1),
    }
  }

  function applyOffset(): void {
    if (!persp) return
    if (blend <= 0.001) {
      if (appliedOffset) {
        persp.clearViewOffset()
        appliedOffset = false
        lastOffsetX = 0
        lastOffsetY = 0
      }
      return
    }
    const { w, h } = getViewportSize()
    const eased = 1 - Math.pow(1 - blend, 3)
    const { ox, oy } = computeTargetOffsets(w, h)
    const curX = Math.round(ox * eased)
    const curY = Math.round(oy * eased)
    persp.setViewOffset(w, h, curX, curY, w, h)
    appliedOffset = true
    lastOffsetX = curX
    lastOffsetY = curY
  }

  return {
    setActive(active: boolean) {
      if (disposed) return
      const next = Boolean(active)
      if (targetActive === next) return
      targetActive = next
      if (prefersReducedMotion()) {
        blend = next ? 1 : 0
        applyOffset()
      }
    },
    step(dtSec: number) {
      if (disposed) return
      const goal = targetActive ? 1 : 0
      if (prefersReducedMotion()) {
        if (blend !== goal) {
          blend = goal
          applyOffset()
        }
        return
      }
      const dt = Math.max(0, Math.min(0.25, Number.isFinite(dtSec) ? dtSec : 0))
      if (Math.abs(blend - goal) > 0.0005 && dt > 0) {
        const delta = dt / TRANSITION_SEC
        blend = blend < goal ? Math.min(goal, blend + delta) : Math.max(goal, blend - delta)
        applyOffset()
      } else if (appliedOffset && goal === 1) {
        applyOffset()
      }
    },
    getState: () => ({
      active: targetActive,
      blend: Math.round(blend * 1000) / 1000,
      offsetX: lastOffsetX,
      offsetY: lastOffsetY,
    }),
    dispose() {
      if (disposed) return
      disposed = true
      targetActive = false
      blend = 0
      if (persp && appliedOffset) {
        persp.clearViewOffset()
        appliedOffset = false
      }
      lastOffsetX = 0
      lastOffsetY = 0
    },
  }
}
