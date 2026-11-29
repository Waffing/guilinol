export type PoseSource = {x: number; y: number; z: number; yaw: number}
export type RenderPose = {x: number; y: number; z: number; yaw: number}

/** A tick that moves an actor further than this is a spawn or a teleport, not motion. */
const SNAP_M = 3
/** Sideways travel of one tick that still counts as riding; what is beyond it fades out over several frames. */
const MAX_SIDESTEP_M = 0.16
const SETTLE_RATE = 6

type Sample = {
  fromX: number
  fromY: number
  fromZ: number
  fromYaw: number
  x: number
  y: number
  z: number
  yaw: number
  /** What is left of earlier sidesteps at time `at`. */
  offX: number
  offZ: number
  at: number
}

const turn = (from: number, to: number) => Math.atan2(Math.sin(to - from), Math.cos(to - from))

/**
 * Drawn poses of fixed-tick actors (IDOK-676): between the last two ticks instead of ahead of the last one.
 * Extrapolating by speed ran past whoever was braking and pulled them back at the next tick, and never drew
 * sideways motion between ticks.
 */
export class PoseTrack {
  private readonly samples = new WeakMap<object, Sample>()
  private readonly out: RenderPose = {x: 0, y: 0, z: 0, yaw: 0}
  private clock = 0

  constructor(private readonly tickSec: number) {}

  /** Call once per rendered frame, after the ticks of that frame were captured. */
  advance(dt: number): void {
    this.clock += dt
  }

  /** Call after every simulation tick. */
  capture(actors: readonly PoseSource[]): void {
    for (const actor of actors) {
      const last = this.samples.get(actor)
      if (!last) {
        this.samples.set(actor, {
          fromX: actor.x, fromY: actor.y, fromZ: actor.z, fromYaw: actor.yaw,
          x: actor.x, y: actor.y, z: actor.z, yaw: actor.yaw,
          offX: 0, offZ: 0, at: this.clock,
        })
        continue
      }
      last.fromX = last.x
      last.fromY = last.y
      last.fromZ = last.z
      last.fromYaw = last.yaw
      const dx = actor.x - last.x, dz = actor.z - last.z
      last.x = actor.x
      last.y = actor.y
      last.z = actor.z
      last.yaw = actor.yaw
      if (dx * dx + dz * dz > SNAP_M * SNAP_M) {
        last.fromX = actor.x
        last.fromY = actor.y
        last.fromZ = actor.z
        last.fromYaw = actor.yaw
        last.offX = last.offZ = 0
        continue
      }
      const sideX = Math.cos(actor.yaw), sideZ = -Math.sin(actor.yaw)
      const side = dx * sideX + dz * sideZ
      const excess = side - Math.max(-MAX_SIDESTEP_M, Math.min(MAX_SIDESTEP_M, side))
      if (excess) {
        const left = Math.exp(-SETTLE_RATE * (this.clock - last.at))
        last.offX = last.offX * left - excess * sideX
        last.offZ = last.offZ * left - excess * sideZ
        last.at = this.clock
        last.fromX += excess * sideX
        last.fromZ += excess * sideZ
      }
    }
  }

  /** `lag`: simulation time not yet stepped, 0 to one tick. The result is reused by the next call. */
  sample(actor: PoseSource, lag: number): Readonly<RenderPose> {
    const at = this.samples.get(actor)
    const out = this.out
    if (!at) {
      out.x = actor.x
      out.y = actor.y
      out.z = actor.z
      out.yaw = actor.yaw
      return out
    }
    const t = Math.max(0, Math.min(1, lag / this.tickSec))
    const left = at.offX || at.offZ ? Math.exp(-SETTLE_RATE * (this.clock - at.at)) : 0
    out.x = at.fromX + (at.x - at.fromX) * t + at.offX * left
    out.y = at.fromY + (at.y - at.fromY) * t
    out.z = at.fromZ + (at.z - at.fromZ) * t + at.offZ * left
    out.yaw = t < 1 ? at.fromYaw + turn(at.fromYaw, at.yaw) * t : at.yaw
    return out
  }
}
