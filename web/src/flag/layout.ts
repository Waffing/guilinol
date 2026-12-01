// IDOK-713 中心广场国旗. Pole: pipeline/landmarks/central_square.py, `_ax_pt(-26, 0)` from the landmark anchor.
export const POLE = {x: -869.3907, z: 222.9993, foot: 154.76, top: 175.36}
/** 3:2, hoist against the pole. */
export const FLAG_WIDTH = 3.84, FLAG_HEIGHT = 2.56
export const FLAG_UP = POLE.top - 0.12 - FLAG_HEIGHT / 2
export const FLAG_DOWN = POLE.foot + 1.6 + FLAG_HEIGHT / 2
export const BUTTON_RANGE = 12

/** The anthem recording: music between these seconds (silence around it). The flag moves with the music. */
export const ANTHEM = {file: './audio/national-anthem.mp3', start: 0.48, end: 48.7, length: 49.8}
export const raiseAt = (seconds: number) => Math.min(1, Math.max(0, (seconds - ANTHEM.start) / (ANTHEM.end - ANTHEM.start)))
export const flagHeight = (progress: number) => FLAG_DOWN + (FLAG_UP - FLAG_DOWN) * progress

/**
 * 国旗法 drawing (GB 12982): a 30 x 20 grid, big star at (5, 5) radius 3, four small stars of radius 1 whose one tip
 * points at the big star's centre. Units from the top-left of the hoist side, y down.
 */
export const STARS: readonly (readonly [x: number, y: number, r: number])[] = [
  [5, 5, 3], [10, 2, 1], [12, 4, 1], [12, 7, 1], [10, 9, 1],
]
export function starPoints([cx, cy, r]: readonly [number, number, number]): [number, number][] {
  const [bx, by] = STARS[0]
  const tip = cx === bx && cy === by ? -Math.PI / 2 : Math.atan2(by - cy, bx - cx)
  const inner = r * Math.sin(Math.PI / 10) / Math.sin(3 * Math.PI / 10)
  return Array.from({length: 10}, (_, i) => {
    const a = tip + i * Math.PI / 5, d = i % 2 ? inner : r
    return [cx + d * Math.cos(a), cy + d * Math.sin(a)]
  })
}
