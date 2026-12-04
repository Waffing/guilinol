/**
 * Liangjiang T2 arrivals hall (IDOK-902): the numbers the street side needs, safe to import from the main chunk.
 *
 * Hall coordinates are world metres offset from HALL_ANCHOR, axes unchanged (+x east, +z south), floor y = 0.
 * The landside glass is the plane x = 0; the hall runs west to x = -HALL_DEPTH. The six arrivals doors sit on the
 * real ground-floor wall of the T2 landmark (OSM way 631243397 less the covered 接客通道, as liangjiang_kit.py
 * builds it), so the world point of a door is where the street walker meets that wall.
 */
export interface HallXZ { readonly x: number; readonly z: number }

export interface HallDoor {
  /** 1–6, north to south, as numbered on the signs (门号). */
  readonly id: number
  /** Door centre on the indoor glass line (hall coordinates, x = 0). */
  readonly indoor: HallXZ
  /** Door centre on the T2 wall (world). */
  readonly world: HallXZ
  /** World unit vector pointing out of the building, onto the kerb. */
  readonly out: HallXZ
  /** Kerb height (world y) outside the door. */
  readonly groundY: number
}

export const HALL_ANCHOR: HallXZ = { x: -25495, z: 7435 }
export const HALL_DEPTH = 60
export const HALL_HALF_WIDTH = 54
export const HALL_DOOR_HALF_WIDTH = 1.4

// Wall points and outward normals sampled from the T2 solid footprint at each door (see the file comment).
// The kerb height is the street walker's foot 3.2 m out (world 2026-12, the forecourt falls gently to the north).
const DOOR_SPECS: readonly [number, number, number, number, number][] = [
  // [indoor z, world wall x, out x, out z, kerb y]
  [-45, -25495.33, 0.994, -0.108, 162.55],
  [-27, -25493.42, 0.997, -0.077, 162.66],
  [-9, -25492.63, 1, -0.018, 162.78],
  [9, -25492.89, 0.992, 0.124, 162.9],
  [27, -25497.55, 0.953, 0.302, 163.04],
  [45, -25503.25, 0.953, 0.302, 163.2],
]

export const HALL_DOORS: readonly HallDoor[] = DOOR_SPECS.map(([z, wx, ox, oz, groundY], index) => ({
  id: index + 1,
  indoor: { x: 0, z },
  world: { x: wx, z: HALL_ANCHOR.z + z },
  out: { x: ox / Math.hypot(ox, oz), z: oz / Math.hypot(ox, oz) },
  groundY,
}))

/** Taxi rank signs point at these doors; the Guilin Pass guide (IDOK-903) walks the player out through the first. */
export const HALL_TAXI_DOORS: readonly number[] = [3, 4]

/** walkTo / camera yaw that looks along `dir` (the camera looks down (-sin yaw, -cos yaw)). */
export function yawToward(dir: HallXZ): number {
  return Math.atan2(-dir.x, -dir.z)
}

/**
 * Where the street walker stands after leaving through `door`: on the kerb, facing out. 1.5 m keeps it between the
 * wall and the covered pickup road (its centre line runs about 6 m out, and its traffic knocks walkers down).
 */
export function doorLanding(door: HallDoor, distance = 1.5): { x: number; z: number; yaw: number } {
  return { x: door.world.x + door.out.x * distance, z: door.world.z + door.out.z * distance, yaw: yawToward(door.out) }
}

/**
 * The door the street walker is pushing into, or null. `velocity` is this frame's displacement, `yaw` the walker's
 * view (looking down (-sin yaw, -cos yaw)) and `pushing` whether the player is trying to move (moved a moment ago, or
 * holds a move key or the stick): the glass stops the walker, and on a slow frame it reaches the glass in one step, so
 * pushing against a door while facing it also counts.
 */
export function doorUnderWalker(pos: HallXZ, velocity: HallXZ, yaw?: number, pushing = false): HallDoor | null {
  const speed = Math.hypot(velocity.x, velocity.z)
  for (const door of HALL_DOORS) {
    const dx = pos.x - door.world.x
    const dz = pos.z - door.world.z
    const along = dx * door.out.x + dz * door.out.z
    const across = Math.abs(dx * door.out.z - dz * door.out.x)
    if (along < -0.8 || along > 1.4 || across > HALL_DOOR_HALF_WIDTH) continue
    // Walking into the glass, not along the facade.
    if (speed > 1e-3 && (velocity.x * door.out.x + velocity.z * door.out.z) / speed < -0.45) return door
    if (pushing && yaw !== undefined && along < 0.75 && -Math.sin(yaw) * door.out.x - Math.cos(yaw) * door.out.z < -0.6) return door
  }
  return null
}

/** Distance from the street walker to the nearest door (prefetch and door plates). */
export function hallDistance(pos: HallXZ): number {
  let best = Infinity
  for (const door of HALL_DOORS) best = Math.min(best, Math.hypot(pos.x - door.world.x, pos.z - door.world.z))
  return best
}
