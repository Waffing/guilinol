// IDOK-835 中心广场体育馆大屏. The baked LED quad is pipeline/landmarks/central_square.py
// `m.sign_quad(0, 5.25, 26.28, 18.4, 8.4, 'led_screen')` under pose (_ax_pt(96.5, 16.5), AXIS_YAW), landmark origin
// (-845.0027, 153.8, 231.9953). The video plane sits a few centimetres in front of it.
export const SCREEN = {
  x: -784.8506, z: 271.7663, y: 163.25,
  width: 18.4, height: 8.4,
  /** Unit normal pointing out of the screen, west-north-west across the square. */
  nx: -0.93821, nz: -0.34608,
}
export const SCREEN_LIFT = 0.05

/** Drawn closer than this (camera), played closer than PLAY (camera), audible inside SOUND_FAR (listener). */
export const RANGE = {draw: 520, play: 280, playMobile: 170, soundNear: 28, soundFar: 210, release: 900}
/** The loop is mixed loud; the screen sits under the master volume at this share. */
export const SCREEN_GAIN = 0.55

export const LOOP = {hi: './square-screen/loop.mp4', lo: './square-screen/loop-lo.mp4', length: 72}

/** Everyone watches the same moment: the loop is clocked off wall time, not off when you arrived. */
export function loopPosition(nowMs: number, length = LOOP.length) {
  return ((nowMs / 1000) % length + length) % length
}

/** Shortest distance between two positions on a loop of `length` seconds. */
export function loopDrift(a: number, b: number, length = LOOP.length) {
  const d = Math.abs(a - b) % length
  return Math.min(d, length - d)
}

export function soundFade(distance: number) {
  if (!(distance < RANGE.soundFar)) return 0
  if (distance <= RANGE.soundNear) return 1
  const t = (distance - RANGE.soundNear) / (RANGE.soundFar - RANGE.soundNear)
  return (1 - t) * (1 - t)
}

/** Positive in front of the screen; the video only plays for people who can see its face. */
export function frontDistance(x: number, z: number) {
  return (x - SCREEN.x) * SCREEN.nx + (z - SCREEN.z) * SCREEN.nz
}
