import type { DrinksViewMode, DrinksViewModeAdapter } from '../contract.ts'
import { DRINKS_SHOP_DOORWAY, DRINKS_SHOP_INTERIOR } from '../shop/anchors.ts'
import { worldToShopLocal, type DrinksSiteCandidate } from '../site.ts'

export interface DrinksIndoorTriggerBounds {
  readonly minX: number
  readonly maxX: number
  readonly minZ: number
  readonly doorZ: number
  readonly enterMarginM: number
  readonly exitMarginM: number
  readonly minYOffsetM: number
  readonly maxYOffsetM: number
}

export interface DrinksIndoorViewState {
  readonly inside: boolean
  readonly activeOverride: boolean
  readonly localX: number | null
  readonly localZ: number | null
}

export interface DrinksIndoorViewOptions {
  site: Pick<DrinksSiteCandidate, 'worldX' | 'worldZ' | 'worldYaw'>
  bounds?: Partial<DrinksIndoorTriggerBounds>
  viewMode: DrinksViewModeAdapter
  ownerId?: string
  bodyDataset?: Record<string, string | undefined> | null
}

export interface DrinksIndoorViewController {
  update(playerWorldPos: { x: number; y?: number; z: number } | null, enabled?: boolean, floorY?: number): DrinksIndoorViewState
  isInside(): boolean
  getState(): DrinksIndoorViewState
  reset(): void
  dispose(): void
}

export function resolveDrinksIndoorTriggerBounds(
  overrides?: Partial<DrinksIndoorTriggerBounds>,
): DrinksIndoorTriggerBounds {
  return {
    minX: overrides?.minX ?? DRINKS_SHOP_INTERIOR.minX,
    maxX: overrides?.maxX ?? DRINKS_SHOP_INTERIOR.maxX,
    minZ: overrides?.minZ ?? DRINKS_SHOP_INTERIOR.minZ,
    doorZ: overrides?.doorZ ?? DRINKS_SHOP_DOORWAY.z,
    enterMarginM: overrides?.enterMarginM ?? 0.15,
    exitMarginM: overrides?.exitMarginM ?? 0.22,
    minYOffsetM: overrides?.minYOffsetM ?? -0.6,
    maxYOffsetM: overrides?.maxYOffsetM ?? DRINKS_SHOP_INTERIOR.ceilingHeightM,
  }
}

export function isLocalPointInsideDrinksShop(
  lx: number,
  lz: number,
  bounds: DrinksIndoorTriggerBounds,
  wasInside: boolean,
): boolean {
  if (!Number.isFinite(lx) || !Number.isFinite(lz)) return false
  if (!wasInside) {
    return (
      lx >= bounds.minX + bounds.enterMarginM &&
      lx <= bounds.maxX - bounds.enterMarginM &&
      lz >= bounds.minZ + bounds.enterMarginM &&
      lz <= bounds.doorZ - bounds.enterMarginM
    )
  }
  return (
    lx >= bounds.minX - bounds.exitMarginM &&
    lx <= bounds.maxX + bounds.exitMarginM &&
    lz >= bounds.minZ - bounds.exitMarginM &&
    lz <= bounds.doorZ + bounds.exitMarginM
  )
}

/**
 * Doorway automatic first-person view controller backed by `view-mode.ts` memory override layer:
 * - Crossing inward past the doorway activates the indoor first-person override without mutating localStorage prefs.
 * - Walking back outside (or riding/photo/reset/dispose) releases the override so the player's prior preference resumes cleanly.
 * - Manual view toggles inside the shop (V key / dock / settings) remain honored until exit.
 */
export function createDrinksIndoorViewController(
  opts: DrinksIndoorViewOptions,
): DrinksIndoorViewController {
  const bounds = resolveDrinksIndoorTriggerBounds(opts.bounds)
  const ownerId = opts.ownerId ?? 'drinks_shop'
  let inside = false
  let activeOverride = false
  let fallbackRestoreMode: DrinksViewMode | null = null
  let lastLocalX: number | null = null
  let lastLocalZ: number | null = null
  let disposed = false

  function writeBodyFlag(val: '1' | '0' | null): void {
    const ds =
      opts.bodyDataset !== undefined
        ? opts.bodyDataset
        : typeof document !== 'undefined' && document.body
          ? (document.body.dataset as Record<string, string | undefined>)
          : null
    if (!ds) return
    if (val === null) delete ds.drinksIndoor
    else ds.drinksIndoor = val
  }

  function enterInterior(): void {
    inside = true
    writeBodyFlag('1')
    if (typeof opts.viewMode.enterIndoorFirstPerson === 'function') {
      activeOverride = true
      opts.viewMode.enterIndoorFirstPerson(ownerId)
      return
    }
    const alreadyFirst = opts.viewMode.isFirstPerson()
    fallbackRestoreMode = alreadyFirst ? null : 'third'
    activeOverride = !alreadyFirst
    if (!alreadyFirst) opts.viewMode.setViewMode('first')
  }

  function exitInterior(deleteFlag = false): void {
    const hadOverride = activeOverride
    const restore = fallbackRestoreMode
    inside = false
    activeOverride = false
    fallbackRestoreMode = null
    writeBodyFlag(deleteFlag ? null : '0')
    if (!hadOverride) return
    if (typeof opts.viewMode.leaveIndoorFirstPerson === 'function') {
      opts.viewMode.leaveIndoorFirstPerson(ownerId)
    } else if (restore) {
      opts.viewMode.setViewMode(restore)
    }
  }

  function snapshot(): DrinksIndoorViewState {
    return {
      inside,
      activeOverride,
      localX: lastLocalX,
      localZ: lastLocalZ,
    }
  }

  return {
    update(playerWorldPos, enabled = true, floorY?: number): DrinksIndoorViewState {
      if (disposed) return snapshot()
      if (!enabled || !playerWorldPos) {
        lastLocalX = null
        lastLocalZ = null
        if (inside) exitInterior(false)
        return snapshot()
      }
      const local = worldToShopLocal(opts.site, playerWorldPos.x, playerWorldPos.z)
      lastLocalX = Math.round(local.x * 1000) / 1000
      lastLocalZ = Math.round(local.z * 1000) / 1000
      const withinVertical =
        typeof playerWorldPos.y !== 'number' ||
        !Number.isFinite(playerWorldPos.y) ||
        typeof floorY !== 'number' ||
        !Number.isFinite(floorY) ||
        (playerWorldPos.y - floorY >= bounds.minYOffsetM && playerWorldPos.y - floorY <= bounds.maxYOffsetM)
      const nextInside = withinVertical && isLocalPointInsideDrinksShop(local.x, local.z, bounds, inside)
      if (nextInside && !inside) {
        enterInterior()
      } else if (!nextInside && inside) {
        exitInterior(false)
      }
      return snapshot()
    },

    isInside: () => inside,
    getState: snapshot,

    reset() {
      if (inside) exitInterior(false)
      lastLocalX = null
      lastLocalZ = null
    },

    dispose() {
      if (disposed) return
      disposed = true
      if (inside) exitInterior(true)
      else writeBodyFlag(null)
      lastLocalX = null
      lastLocalZ = null
    },
  }
}
