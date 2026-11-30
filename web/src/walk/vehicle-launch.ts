/**
 * IDOK-675: a pedestrian run into by a car or an e-bike is thrown by the impact, flies a short arc and slides to a stop.
 * `evaluateVehicleContact` decides from the vehicle itself (not from the push-out, which often points sideways) whether
 * its front ran the player down; `stepLaunch` drives the body, `index.ts` keeps it on the ground it can reach.
 */
export const LAUNCH = {
  /** 15 km/h, as set in IDOK-620: parked and crawling vehicles only block. */
  minVehicleMs: 4.2,
  /** Running away from a vehicle at nearly its own speed is a nudge, not a hit. */
  minClosingMs: 3,
  /** The front must have reached the player this recently (s); later contact is with the vehicle's side. */
  frontWindowSec: .2,
  minMs: 2.8,
  /** Below what a runner may do, so a thrown player never looks like a speeder to other systems. */
  maxMs: 10.5,
  maxUpMs: 5.2,
  maxTravelM: 12,
  riseGravity: 20,
  fallGravity: 28,
  landKeep: .85,
  slideDecel: 7,
  maxSec: 4,
  /** Steps and slopes may take the body this far down (m) before it comes to rest; a bank ends the slide. */
  maxDescentM: 2.5,
} as const
/** Share of the closing speed passed on: the car hardly slows down, the e-bike weighs about as much as the player. */
const TRANSFER = {car: .85, scooter: .8} as const
const MAX_BY_KIND = {car: LAUNCH.maxMs, scooter: 7} as const

export type LaunchVehicle = {kind: 'car' | 'scooter', x: number, z: number, fx: number, fz: number, halfWidth: number, halfLength: number, speed: number}
export type LaunchPlayer = {x: number, z: number, vx: number, vz: number, radius: number}
export type VehicleLaunch = {vx: number, vz: number, vy: number, closing: number, severity: number, glancing: boolean, flightSec: number, slideSec: number}

/** Time in the air over flat ground. */
export function flightSeconds(vy: number) {
  const height = vy * vy / (2 * LAUNCH.riseGravity)
  return vy / LAUNCH.riseGravity + Math.sqrt(2 * height / LAUNCH.fallGravity)
}

/** Null: the vehicle only blocks or brushes past (parked, slow, its side touched, the player walked into it). */
export function evaluateVehicleContact(vehicle: LaunchVehicle, player: LaunchPlayer): VehicleLaunch | null {
  const {fx, fz, speed, halfWidth, halfLength, kind} = vehicle
  if (!(speed >= LAUNCH.minVehicleMs)) return null
  const dx = player.x - vehicle.x, dz = player.z - vehicle.z
  const along = dx * fx + dz * fz, side = dx * fz - dz * fx
  const playerAlong = player.vx * fx + player.vz * fz, playerSide = player.vx * fz - player.vz * fx
  const closing = Math.min(speed - playerAlong, speed + 3)
  if (closing < LAUNCH.minClosingMs) return null
  // Back to the moment the front bumper came up to the player: was the player in front of it then?
  const since = (halfLength + player.radius - along) / closing
  if (since > LAUNCH.frontWindowSec || since < -.1) return null
  const sideThen = side - playerSide * Math.max(0, since)
  const covered = halfWidth + player.radius - Math.abs(sideThen)
  if (covered <= .06) return null
  const square = Math.min(1, covered / Math.min(2 * player.radius, halfWidth + player.radius))
  const share = .55 + .45 * square
  const power = Math.min(MAX_BY_KIND[kind], Math.max(LAUNCH.minMs, closing * TRANSFER[kind] * share))
  const out = Math.sign(sideThen) * (.12 + .5 * (1 - square))
  const norm = Math.hypot(1, out)
  let vx = power * (fx + fz * out) / norm, vz = power * (fz - fx * out) / norm
  // Some of the player's own sideways run is kept.
  vx += fz * playerSide * .25; vz -= fx * playerSide * .25
  const total = Math.hypot(vx, vz)
  if (total > LAUNCH.maxMs) { vx *= LAUNCH.maxMs / total; vz *= LAUNCH.maxMs / total }
  const vy = Math.min(LAUNCH.maxUpMs, 1.6 + .32 * power)
  return {
    vx, vz, vy, closing, glancing: square < .55,
    severity: Math.min(1, .3 + (power - LAUNCH.minMs) / 10),
    flightSec: flightSeconds(vy),
    slideSec: Math.min(total, LAUNCH.maxMs) * LAUNCH.landKeep / LAUNCH.slideDecel,
  }
}

export type Launch = {vx: number, vz: number, air: boolean, time: number, travelled: number, /** Height of the ground last crossed. */ ground: number, start: number}
export function startLaunch(hit: VehicleLaunch, ground: number): Launch {
  return {vx: hit.vx, vz: hit.vz, air: true, time: 0, travelled: 0, ground, start: ground}
}
export function stopLaunch(launch: Launch) { launch.vx = launch.vz = 0 }
/** Advances the horizontal motion by one physics step; true in the step the body comes down. */
export function stepLaunch(launch: Launch, dt: number, grounded: boolean): boolean {
  launch.time += dt
  let down = false
  if (launch.air) {
    if (grounded && launch.time > .05) {
      launch.air = false; down = true
      launch.vx *= LAUNCH.landKeep; launch.vz *= LAUNCH.landKeep
    }
  } else {
    const speed = Math.hypot(launch.vx, launch.vz), keep = speed > 0 ? Math.max(0, speed - LAUNCH.slideDecel * dt) / speed : 0
    launch.vx *= keep; launch.vz *= keep
  }
  launch.travelled += Math.hypot(launch.vx, launch.vz) * dt
  if (launch.travelled >= LAUNCH.maxTravelM || launch.time > LAUNCH.maxSec) stopLaunch(launch)
  return down
}

export type LaunchWorld = {
  groundAt: (x: number, z: number, y: number) => number | undefined
  insideHouse: (x: number, z: number, y: number) => boolean
  pathBlocked: (x0: number, z0: number, x1: number, z1: number, y: number) => boolean
  withinBounds: (x: number, z: number) => boolean
}
/**
 * Keeps a thrown body where it can land: never through a wall, over a ledge, a bridge edge or a river bank, or out of
 * the map. `next` (capsule centre) is put back to `pos` and the flight's sideways motion ends when it would.
 */
export function confineLaunch(launch: Launch, pos: {x: number, y: number, z: number}, next: {x: number, y: number, z: number}, dt: number, world: LaunchWorld): boolean {
  const ground = world.groundAt(next.x, next.z, launch.ground)
  if (ground === undefined || ground < launch.ground - .6 || ground < launch.start - LAUNCH.maxDescentM || ground > launch.ground + .55 || !world.withinBounds(next.x, next.z)
    || world.insideHouse(next.x, next.z, next.y) || world.pathBlocked(pos.x, pos.z, next.x, next.z, next.y)) {
    next.x = pos.x; next.z = pos.z
    stopLaunch(launch)
    return false
  }
  launch.ground = ground
  const wanted = Math.hypot(launch.vx, launch.vz) * dt
  if (wanted > .01 && ((next.x - pos.x) * launch.vx + (next.z - pos.z) * launch.vz) * dt / wanted < wanted * .5) stopLaunch(launch)
  return true
}
