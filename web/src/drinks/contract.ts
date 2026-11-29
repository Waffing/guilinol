import type * as THREE from 'three'
import type { ObstacleBox } from '../walk/obstacle-volumes.ts'
import type { DrinksSiteCandidate, WorldPoint2D } from './site.ts'

export type DrinksViewMode = 'third' | 'first'

/**
 * Memory-layered view-mode adapter matching `web/src/walk/view-mode.ts`.
 * Indoor auto-FP never mutates persisted localStorage prefs; manual switching always takes precedence.
 */
export interface DrinksViewModeAdapter {
  isFirstPerson(): boolean
  setViewMode(mode: DrinksViewMode): void
  enterIndoorFirstPerson?(ownerId: string): void
  leaveIndoorFirstPerson?(ownerId: string): void
}

export interface DrinksBox2D {
  readonly minX: number
  readonly maxX: number
  readonly minZ: number
  readonly maxZ: number
}

export interface DrinksDoorwayBounds {
  readonly centerX: number
  readonly minX: number
  readonly maxX: number
  readonly widthM: number
  readonly z: number
  readonly heightM: number
}

export interface DrinksInteriorBounds {
  readonly minX: number
  readonly maxX: number
  readonly minZ: number
  readonly maxZ: number
  readonly widthM: number
  readonly depthM: number
  /** Interior ceiling clear height above finished floor (`y = 0`). */
  readonly ceilingHeightM: number
  /** Fallback canopy underside clearance above finished floor when landmark manifest is absent. */
  readonly defaultCanopyClearM: number
}

export interface DrinksPatioBounds {
  readonly minX: number
  readonly maxX: number
  readonly minZ: number
  readonly maxZ: number
  readonly depthM: number
}

export interface DrinksStepSlabSpec {
  readonly id: string
  readonly minX: number
  readonly maxX: number
  readonly minZ: number
  readonly maxZ: number
  /** Finished top surface elevation in shop-local meters (`0` = indoor finished floor top). */
  readonly topY: number
  /** Skirt bottom depth in shop-local meters (embedded cleanly below surrounding slope). */
  readonly bottomY: number
}

export type DrinksZoneId = 'outside' | 'patio' | 'hall' | 'behind_counter'

/**
 * Single-parent mount tree frozen in Stage 1 (`IDOK-313`).
 * Only `root` carries `(site.worldX, floorY, site.worldZ)` and `rotation.y = site.worldYaw`.
 * Every child slot stays at local origin `(0, 0, 0)` with zero rotation (`y = 0` = finished floor top).
 */
export interface DrinksMountSlots {
  readonly root: THREE.Group
  readonly shop: THREE.Group
  readonly npc: THREE.Group
  readonly staff: THREE.Group
  readonly props: THREE.Group
}

/**
 * Shared coordinate & grounding contract exposed by `mountDrinksShop()` for downstream
 * IDOK-314 (facade/counter), IDOK-315 (NPC/crowd), and IDOK-316 (crafting/staff job).
 */
export interface DrinksFrameContract {
  readonly site: DrinksSiteCandidate
  /** Finished interior floor world elevation (local `y = 0`). */
  readonly floorY: number
  /** True once `floorY` has locked onto streamed 4m fine terrain rather than site fallback. */
  readonly groundSnapped: boolean
  /** Host Wangcheng Mall 1F canopy underside world Y (or fallback), capping facade height to avoid 2F clip. */
  readonly canopyClearWorldY: number
  /** Safe maximum shop-local Y for exterior fascia/signage (`canopyClearWorldY - floorY - 0.02`). */
  readonly maxFacadeLocalY: number
  readonly doorway: DrinksDoorwayBounds
  readonly interior: DrinksInteriorBounds
  readonly patio: DrinksPatioBounds
  localToWorld(lx: number, lz: number, ly?: number): { x: number; y: number; z: number }
  worldToLocal(wx: number, wz: number, wy?: number): { x: number; y: number; z: number }
  /**
   * Returns shop-local standing surface Y (`0` on interior floor, step top on entrance landing,
   * or underlying graded terrain/slope relative to `floorY` outside the footprint).
   */
  sampleLocalGroundY(lx: number, lz: number): number
  classifyLocalZone(lx: number, lz: number): DrinksZoneId
  localToWorldXZ(lx: number, lz: number): WorldPoint2D
  worldToLocalXZ(wx: number, wz: number): WorldPoint2D
}

export interface DrinksObstacleContribution {
  /** Extra obstacle boxes in shop-local coords (`y = 0` = finished floor top) merged into `DRINKS_VOLUME_ID`. */
  readonly boxes?: readonly ObstacleBox[]
  /** Optional counter gate toggle for IDOK-316 staff access (when open, staff can pass counter gate). */
  readonly staffGateOpen?: boolean
}
