// IDOK-595 — pure grounding helpers for drivable roadside pickup cars (`web/src/walk/vehicles.ts`).
// Kept free of DOM/WebGL side effects so Node unit tests exercise the exact production logic.
import type {Solid, SolidGrid} from '../traffic/contact'

const PICKUP_GROUND_BAND = 0.8
const PICKUP_MOVE_EPS = 0.008
const PICKUP_SETTLE_LOOKS = 3
const PICKUP_RECHECK_MS = 1000
const PICKUP_SETTLED_RECHECK_MS = 8000
const PICKUP_RETRY_MS = 1500

export type ParkedCarRecordLike = {
  name: string
  position: {x: number; y: number; z: number}
  userData: Record<string, unknown>
  updateMatrix(): void
}

/**
 * Reset reference elevation and settling state when a drivable car is re-parked into a cell,
 * so the old spawn `bakedY` never blocks re-grounding at a new elevation.
 */
export function resetReparkedCarGroundState(record: Pick<ParkedCarRecordLike, 'name' | 'position' | 'userData'>) {
  if (record.name !== 'car') return
  record.userData.bakedY = record.position.y
  record.userData.groundStable = 0
  record.userData.nextGroundProbe = 0
}

/**
 * Sample road support for a parked pickup car, lifting/lowering it onto the carriageway collider
 * and invalidating the `pickups` spatial grid revision whenever `solid.y` changes.
 */
export function probeParkedPickupCarGround(
  mesh: ParkedCarRecordLike,
  carSupportYAt: (x: number, z: number, refY: number) => number | undefined,
  now: number,
  solid?: Solid,
  grid?: Pick<SolidGrid, 'touch'>,
): boolean {
  const refY = typeof mesh.userData.bakedY === 'number' ? mesh.userData.bakedY : mesh.position.y
  const ground = carSupportYAt(mesh.position.x, mesh.position.z, mesh.position.y)
  if (typeof ground === 'number' && Number.isFinite(ground) && Math.abs(ground - refY) <= PICKUP_GROUND_BAND) {
    if (Math.abs(mesh.position.y - ground) > PICKUP_MOVE_EPS) {
      mesh.position.y = ground
      mesh.updateMatrix()
      if (solid) {
        solid.y = ground
        grid?.touch()
      }
      mesh.userData.groundStable = 1
      mesh.userData.nextGroundProbe = now + PICKUP_RECHECK_MS
      return true
    }
    const stable = (typeof mesh.userData.groundStable === 'number' ? mesh.userData.groundStable : 0) + 1
    mesh.userData.groundStable = stable
    mesh.userData.nextGroundProbe = now + (stable >= PICKUP_SETTLE_LOOKS ? PICKUP_SETTLED_RECHECK_MS : PICKUP_RECHECK_MS)
    return false
  }
  mesh.userData.nextGroundProbe = now + PICKUP_RETRY_MS
  return false
}
