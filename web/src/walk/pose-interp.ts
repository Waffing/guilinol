export interface InterpolatedPose {
  x: number
  y: number
  z: number
  yaw: number
}

function shortestAngleDiff(from: number, to: number): number {
  return Math.atan2(Math.sin(to - from), Math.cos(to - from))
}

/**
 * Fixed-timestep visual pose interpolator (IDOK-672).
 *
 * Stores previous and current authoritative physics poses per individual fixed substep
 * and blends them by `alpha = accumulator / step` for rendering & camera follow.
 * Automatically snaps when the physics body is moved externally (teleport, mount,
 * dismount, rescue, reset) or displaces beyond `maxSnapDist` in a single substep.
 */
export class PoseInterpolator {
  private prevX = 0
  private prevY = 0
  private prevZ = 0
  private currX = 0
  private currY = 0
  private currZ = 0
  private prevYaw = 0
  private currYaw = 0
  private hasYaw = false
  private initialized = false
  private readonly maxSnapDistSq: number

  constructor(maxSnapDist = 2.5) {
    this.maxSnapDistSq = maxSnapDist * maxSnapDist
  }

  invalidate(): void { this.initialized = false }

  snap(x: number, y: number, z: number, yaw?: number): void {
    this.prevX = this.currX = x
    this.prevY = this.currY = y
    this.prevZ = this.currZ = z
    if (yaw !== undefined && Number.isFinite(yaw)) {
      this.prevYaw = this.currYaw = yaw
      this.hasYaw = true
    } else {
      this.hasYaw = false
    }
    this.initialized = true
  }

  /** Detect any external body translation made outside the substep loop and auto-snap. */
  syncBeforeSubsteps(x: number, y: number, z: number, yaw?: number): void {
    if (!this.initialized) {
      this.snap(x, y, z, yaw)
      return
    }
    const dx = x - this.currX
    const dy = y - this.currY
    const dz = z - this.currZ
    if (dx * dx + dy * dy + dz * dz > 1e-6) {
      this.snap(x, y, z, yaw)
      return
    }
    if (yaw !== undefined && Number.isFinite(yaw)) {
      if (!this.hasYaw || Math.abs(shortestAngleDiff(this.currYaw, yaw)) > 0.5) {
        this.prevYaw = this.currYaw = yaw
        this.hasYaw = true
      }
    } else {
      this.hasYaw = false
    }
  }

  beginSubstep(x: number, y: number, z: number, yaw?: number): void {
    if (!this.initialized) {
      this.snap(x, y, z, yaw)
      return
    }
    this.prevX = x
    this.prevY = y
    this.prevZ = z
    if (yaw !== undefined && Number.isFinite(yaw)) {
      this.prevYaw = yaw
      this.hasYaw = true
    } else {
      this.hasYaw = false
    }
  }

  endSubstep(x: number, y: number, z: number, yaw?: number): void {
    if (!this.initialized) {
      this.snap(x, y, z, yaw)
      return
    }
    const dx = x - this.prevX
    const dy = y - this.prevY
    const dz = z - this.prevZ
    if (dx * dx + dy * dy + dz * dz > this.maxSnapDistSq) {
      this.snap(x, y, z, yaw)
      return
    }
    this.currX = x
    this.currY = y
    this.currZ = z
    if (yaw !== undefined && Number.isFinite(yaw)) {
      if (!this.hasYaw) {
        this.prevYaw = this.currYaw = yaw
        this.hasYaw = true
      } else {
        this.currYaw = yaw
      }
    } else {
      this.hasYaw = false
    }
  }

  sample(
    alpha: number,
    liveX: number,
    liveY: number,
    liveZ: number,
    liveYaw?: number,
    snapNow = false,
    out: InterpolatedPose = {x: 0, y: 0, z: 0, yaw: 0},
  ): InterpolatedPose {
    if (!this.initialized) {
      this.snap(liveX, liveY, liveZ, liveYaw)
    } else {
      const dx = liveX - this.currX
      const dy = liveY - this.currY
      const dz = liveZ - this.currZ
      if (dx * dx + dy * dy + dz * dz > 1e-6) {
        this.snap(liveX, liveY, liveZ, liveYaw)
      }
    }
    if (snapNow) {
      out.x = liveX
      out.y = liveY
      out.z = liveZ
      out.yaw = liveYaw ?? this.currYaw
      return out
    }
    const t = alpha <= 0 ? 0 : alpha >= 1 ? 1 : alpha
    out.x = this.prevX + (this.currX - this.prevX) * t
    out.y = this.prevY + (this.currY - this.prevY) * t
    out.z = this.prevZ + (this.currZ - this.prevZ) * t
    if (liveYaw !== undefined && Number.isFinite(liveYaw)) {
      out.yaw = this.hasYaw
        ? this.prevYaw + shortestAngleDiff(this.prevYaw, this.currYaw) * t
        : liveYaw
    } else {
      out.yaw = 0
    }
    return out
  }
}
