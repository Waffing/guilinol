// Liangjiang's real runway, read from the world's airport props (pipeline/airport.py → airport-props.json): the edge
// lights give the centreline, length, width and elevation; the landing direction is the one whose roll-out ends toward
// the T2 terminal. `landing(s)` is the arrival airliner's state `s` seconds from main-gear touchdown (negative = still
// on approach), a pure function so any camera can sample it at any time.

export type Runway = {
  /** Centre of the paved strip (m). */
  cx: number; cz: number; elevation: number
  /** Unit vector along the landing direction (x, z). */
  ux: number; uz: number
  halfLength: number; halfWidth: number
  /** Landing threshold (start of the usable runway in the landing direction). */
  thresholdX: number; thresholdZ: number
}

type Row = number[]

/** Fits the runway through the edge lights (principal axis); returns undefined when the pack has no airport. */
export function runwayFromProps(rows: Record<string, Row[]>, terminal: {x: number; z: number}): Runway | undefined {
  const lights = rows.edgeLight
  if (!lights || lights.length < 8) return
  let cx = 0, cz = 0, cy = 0
  for (const [x, y, z] of lights) { cx += x; cy += y; cz += z }
  cx /= lights.length; cz /= lights.length; cy /= lights.length
  let sxx = 0, sxz = 0, szz = 0
  for (const [x, , z] of lights) { const dx = x - cx, dz = z - cz; sxx += dx * dx; sxz += dx * dz; szz += dz * dz }
  const angle = 0.5 * Math.atan2(2 * sxz, sxx - szz)
  let ux = Math.cos(angle), uz = Math.sin(angle)
  let along = 0, across = 0
  for (const [x, , z] of lights) {
    const dx = x - cx, dz = z - cz
    along = Math.max(along, Math.abs(dx * ux + dz * uz))
    across = Math.max(across, Math.abs(-dx * uz + dz * ux))
  }
  // Land toward the terminal: the roll-out then ends near T2, where the film hands over.
  if ((terminal.x - cx) * ux + (terminal.z - cz) * uz < 0) { ux = -ux; uz = -uz }
  return {cx, cz, elevation: cy, ux, uz, halfLength: along, halfWidth: across,
    thresholdX: cx - ux * along, thresholdZ: cz - uz * along}
}

export type LandingState = {
  /** Main-gear contact point under the airliner (world, m). */
  x: number; y: number; z: number
  /** Heading as a three.js yaw for a model whose nose is local -z. */
  yaw: number
  /** Nose-up pitch and right-wing-down roll (rad). */
  pitch: number; roll: number
  /** Gear 0..1, reverser 0..1, ground speed m/s, seconds since touchdown (negative before). */
  gear: number; reverse: number; speed: number; since: number
  /** On the ground: main gear (≥0 s), nose gear (after the de-rotation). */
  mains: boolean; noseDown: boolean
  /** Distance from the threshold along the runway (m). */
  along: number
}

const GLIDE = Math.tan((3 * Math.PI) / 180)
export const TOUCHDOWN = 330         // m past the threshold (the aiming point markings sit around 300–400 m)
export const APPROACH_SPEED = 70     // m/s (≈ 136 kt)
const FLARE = 300                    // m before touchdown the flare starts
const DEROTATE = 2.6                 // s from main gear to nose gear
const REVERSE_FROM = 3, REVERSE_TO = 17

/** Speed after touchdown (m/s): idle roll, reversers and brakes, then a taxi speed. */
function rollSpeed(s: number) {
  if (s <= REVERSE_FROM) return APPROACH_SPEED - 1.2 * s
  const v3 = APPROACH_SPEED - 1.2 * REVERSE_FROM
  if (s <= REVERSE_TO) return Math.max(12, v3 - 3.4 * (s - REVERSE_FROM))
  return Math.max(9, 12 - 0.4 * (s - REVERSE_TO))
}

/** Distance rolled since touchdown, integrated once into a table (0.05 s steps, 0–60 s). */
const ROLL: number[] = []
{
  let d = 0
  for (let i = 0; i <= 1200; i++) { ROLL.push(d); d += rollSpeed(i * 0.05) * 0.05 }
}
function rolled(s: number) {
  const k = Math.min(1199.999, Math.max(0, s / 0.05)), i = Math.floor(k)
  return ROLL[i] + (ROLL[i + 1] - ROLL[i]) * (k - i)
}

/** Height above the runway at `x` metres before touchdown: 3° glide, then a Hermite flare to a gentle contact. */
function heightBefore(x: number) {
  if (x >= FLARE) return x * GLIDE
  const t = x / FLARE, h1 = FLARE * GLIDE, m1 = GLIDE * FLARE, m0 = 0.012 * FLARE
  const t2 = t * t, t3 = t2 * t
  return (t3 - 2 * t2 + t) * m0 + (-2 * t3 + 3 * t2) * h1 + (t3 - t2) * m1
}

export function landing(rw: Runway, s: number): LandingState {
  let along: number, height: number, pitch: number, speed: number
  const deg = Math.PI / 180
  if (s < 0) {
    const x = -s * APPROACH_SPEED
    along = TOUCHDOWN - x
    height = heightBefore(x)
    const flare = x < FLARE ? 1 - x / FLARE : 0
    pitch = (2.5 + 3.5 * flare * flare) * deg
    speed = APPROACH_SPEED
  } else {
    along = TOUCHDOWN + rolled(s)
    height = 0
    const k = Math.min(1, s / DEROTATE)
    pitch = 6 * deg * (1 - k * k)
    speed = rollSpeed(s)
  }
  const reverse = s < REVERSE_FROM - 0.6 ? 0 : s < REVERSE_FROM ? (s - REVERSE_FROM + 0.6) / 0.6 : s < REVERSE_TO ? 1 : Math.max(0, 1 - (s - REVERSE_TO) / 1.5)
  return {
    x: rw.thresholdX + rw.ux * along, z: rw.thresholdZ + rw.uz * along, y: rw.elevation + height,
    yaw: Math.atan2(-rw.ux, -rw.uz), pitch, roll: s < -30 ? Math.sin(-s * 0.21) * 0.035 : 0,
    gear: s < -75 ? 0 : s < -65 ? (s + 75) / 10 : 1, reverse, speed, since: s,
    mains: s >= 0, noseDown: s >= DEROTATE, along,
  }
}
