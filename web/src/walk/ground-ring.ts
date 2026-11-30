// IDOK-679 — the interaction ring under the vehicle F would act on. A flat disc sank into any road with a
// slope or crown, so the ring is laid on the ground vertex by vertex. DOM/WebGL free for Node unit tests.

export const GROUND_RING_SEGMENTS = 40
export const GROUND_RING_LOOPS = 2
const LIFT = 0.07
/** Ground further than this from the vehicle's own level is a wall top, a bank or a deck overhead. */
const STEP_LIMIT = 0.75

/**
 * Heights, relative to `y`, for a ring of GROUND_RING_SEGMENTS + 1 spokes by GROUND_RING_LOOPS loops, inner loop
 * first (the last spoke repeats the first). Each vertex takes the highest of itself and its direct neighbours, so a
 * kerb between two samples can never cut through the face that spans it.
 */
export function drapeGroundRing(
  x: number,
  y: number,
  z: number,
  inner: number,
  outer: number,
  sample: (x: number, z: number, refY: number) => number | undefined,
  out = new Float32Array((GROUND_RING_SEGMENTS + 1) * GROUND_RING_LOOPS),
) {
  const n = GROUND_RING_SEGMENTS, loops = GROUND_RING_LOOPS
  const raw = new Float32Array(n * loops)
  for (let loop = 0; loop < loops; loop++) {
    const r = inner + (outer - inner) * loop / (loops - 1)
    for (let i = 0; i < n; i++) {
      const a = i / n * Math.PI * 2
      const ground = sample(x + Math.cos(a) * r, z + Math.sin(a) * r, y)
      const dy = ground === undefined ? NaN : ground - y
      raw[loop * n + i] = Math.abs(dy) <= STEP_LIMIT ? dy : NaN
    }
  }
  // Holes (over a bank, behind a wall) continue at the level of the nearest vertex that has ground.
  const filled = raw.slice()
  for (let loop = 0; loop < loops; loop++) for (let i = 0; i < n; i++) {
    const at = loop * n + i
    if (!Number.isNaN(raw[at])) continue
    let best = Infinity
    filled[at] = 0
    for (let l = 0; l < loops; l++) for (let j = 0; j < n; j++) {
      const value = raw[l * n + j]
      if (Number.isNaN(value)) continue
      const d = Math.abs(j - i), steps = Math.min(d, n - d) + Math.abs(l - loop) * 0.5
      if (steps < best) { best = steps; filled[at] = value }
    }
  }
  for (let loop = 0; loop < loops; loop++) for (let i = 0; i <= n; i++) {
    let top = -Infinity
    for (let l = Math.max(0, loop - 1); l <= Math.min(loops - 1, loop + 1); l++)
      for (let k = -1; k <= 1; k++) top = Math.max(top, filled[l * n + (i + k + n) % n])
    out[loop * (n + 1) + i] = top + LIFT
  }
  return out
}

/** Unit-space XZ positions (radius `inner`..`outer`) and indices matching drapeGroundRing's vertex order. */
export function groundRingTopology(inner: number, outer: number) {
  const n = GROUND_RING_SEGMENTS, loops = GROUND_RING_LOOPS
  const position = new Float32Array((n + 1) * loops * 3)
  const index: number[] = []
  for (let loop = 0; loop < loops; loop++) {
    const r = inner + (outer - inner) * loop / (loops - 1)
    for (let i = 0; i <= n; i++) {
      const a = i / n * Math.PI * 2, at = (loop * (n + 1) + i) * 3
      position[at] = Math.cos(a) * r
      position[at + 2] = Math.sin(a) * r
      if (loop === loops - 1 || i === n) continue
      const p = loop * (n + 1) + i, q = p + n + 1
      index.push(p, p + 1, q, q, p + 1, q + 1)
    }
  }
  return {position, index}
}
