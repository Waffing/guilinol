/**
 * Touch input shared by the street walker's thumb stick and the indoor scenes (小香港, 十字街 B1).
 *
 * The indoor scenes own the camera while the street walker is held, so they read the stick themselves and take over
 * view drags in the capture phase. Before IDOK-610 they only read the keyboard and swallowed every pointerdown, the
 * stick's included: a phone player who walked down the stairs could neither move nor leave.
 */

/** Thumb stick deflection: x right, y down, mag 0..1. Written by ui/walk, read by the indoor scenes. */
export const thumbStick = { x: 0, y: 0, mag: 0 }

/** ui/walk: pushed past this, the stick runs. */
export const STICK_RUN_MAG = 0.9
/** walk/config touchSensitivity / sensitivity: a finger turns the view this much faster than a mouse. */
const TOUCH_LOOK_SCALE = 0.0046 / 0.003

/** A press on the HUD (stick, buttons, panels) belongs to the HUD; only the canvas and the bare page turn the view. */
function onScene(target: EventTarget | null): boolean {
  const tag = (target as { tagName?: unknown } | null)?.tagName
  return typeof tag !== 'string' || tag === 'CANVAS' || tag === 'BODY' || tag === 'HTML'
}

export interface IndoorLook {
  down(e: PointerEvent): void
  move(e: PointerEvent): void
  up(e: PointerEvent): void
  reset(): void
}

/** One finger or the mouse (held, or locked) turns the indoor view; `turn` gets mouse-equivalent pixels. */
export function createIndoorLook(inside: () => boolean, turn: (dx: number, dy: number) => void): IndoorLook {
  let pointer: number | null = null
  let lastX = 0
  let lastY = 0
  return {
    down(e) {
      if (!inside() || e.button !== 0 || !onScene(e.target)) return
      e.stopPropagation?.()
      if (pointer !== null) return
      pointer = e.pointerId
      lastX = e.clientX
      lastY = e.clientY
    },
    move(e) {
      if (!inside()) return
      const locked = typeof document !== 'undefined' && Boolean(document.pointerLockElement)
      if (!locked && (pointer === null || e.pointerId !== pointer)) return
      const scale = e.pointerType === 'touch' ? TOUCH_LOOK_SCALE : 1
      const dx = locked ? e.movementX : e.clientX - lastX
      const dy = locked ? e.movementY : e.clientY - lastY
      lastX = e.clientX
      lastY = e.clientY
      turn(dx * scale, dy * scale)
      e.stopPropagation?.()
    },
    up(e) {
      if (e.pointerId === pointer) pointer = null
    },
    reset() {
      pointer = null
    },
  }
}
