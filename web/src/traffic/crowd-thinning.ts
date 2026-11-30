import type * as THREE from 'three'

export interface CrowdThinningZone {
  readonly x: number
  readonly z: number
  /** 外圈降密半径（米）：最多允许 maxInOuter 名街面路人进入 */
  readonly outerRadius: number
  /** 内圈清场半径（米）：避免街面路人穿过门洞与门店室内 */
  readonly innerRadius: number
  readonly maxInOuter: number
}

export const CROWD_THINNING_KEY = 'crowdThinningZones'

export function setCrowdThinningZone(scene: THREE.Scene, id: string, zone: CrowdThinningZone | null): void {
  const existing = scene.userData[CROWD_THINNING_KEY] as Map<string, CrowdThinningZone> | undefined
  if (zone) {
    const map = existing ?? new Map<string, CrowdThinningZone>()
    if (!existing) scene.userData[CROWD_THINNING_KEY] = map
    map.set(id, zone)
  } else if (existing) {
    existing.delete(id)
    if (existing.size === 0) delete scene.userData[CROWD_THINNING_KEY]
  }
}

export function getCrowdThinningZones(scene: THREE.Scene): readonly CrowdThinningZone[] {
  const map = scene.userData[CROWD_THINNING_KEY] as Map<string, CrowdThinningZone> | undefined
  return map?.size ? [...map.values()] : []
}

export interface CrowdWalkerLike {
  readonly x: number
  readonly y: number
  readonly z: number
  readonly kind: string
  readonly down: number
}

export interface CrowdSelectOptions<T extends CrowdWalkerLike = CrowdWalkerLike> {
  /** Optional frustum visibility predicate; when omitted, preserves omnidirectional selection. */
  readonly isVisible?: (actor: T) => boolean
  /** Currently rigged actors from previous step for hysteresis (prevents LOD boundary flicker). */
  readonly active?: { readonly has: (actor: T) => boolean }
  /** Omnidirectional near radius (m) kept rigged even behind camera to prevent snap-turn flashes. Default 12. */
  readonly nearOmniRadius?: number
  /** Distance hysteresis bonus (m) for already-rigged actors. Default 6. */
  readonly hysteresisM?: number
  /** Tighter max distance (m) for visible rigged walkers; falls back to `range`. */
  readonly visibleRange?: number
}

/**
 * Selects nearby rigged pedestrians and returns the thinning-excluded set so
 * `traffic/index.ts` hides BatchedMesh stand-ins for both rigged AND thinned/cleared walkers.
 */
export function selectCrowdWalkers<T extends CrowdWalkerLike>(
  actors: readonly T[],
  cx: number,
  cy: number,
  cz: number,
  range: number,
  limit: number,
  zones?: ReadonlyMap<string, CrowdThinningZone> | readonly CrowdThinningZone[] | null,
  options?: CrowdSelectOptions<T>,
): { near: T[]; hiddenByZone: Set<T> } {
  const zoneEntries: readonly [string, CrowdThinningZone][] = !zones
    ? []
    : zones instanceof Map
      ? [...zones.entries()]
      : [...(zones as readonly CrowdThinningZone[]).entries()].map(([i, z]) => [String(i), z] as const)
  const hiddenByZone = new Set<T>()
  const isVisible = options?.isVisible
  const activeSet = options?.active
  const omniR = options?.nearOmniRadius ?? 12
  const hyst = options?.hysteresisM ?? 6
  const visRange = options?.visibleRange ?? range
  const rangeSq = range * range
  const candidates: { actor: T; vis: boolean; score: number }[] = []
  for (const a of actors) {
    if (a.kind !== 'person' || a.down) continue
    let cleared = false
    for (const [, z] of zoneEntries) {
      if (z.innerRadius > 0 && (a.x - z.x) ** 2 + (a.z - z.z) ** 2 < z.innerRadius * z.innerRadius) {
        cleared = true
        break
      }
    }
    if (cleared) {
      hiddenByZone.add(a)
      continue
    }
    const dx = a.x - cx, dz = a.z - cz, dy = a.y - cy
    const dist2dSq = dx * dx + dz * dz
    const dist3dSq = dist2dSq + dy * dy
    if (!isVisible) {
      if (dist3dSq < rangeSq) {
        candidates.push({ actor: a, vis: true, score: dist2dSq })
      }
      continue
    }
    const isActive = Boolean(activeSet?.has(a))
    const vis = isVisible(a)
    if (vis) {
      const maxR = Math.min(range, visRange + (isActive ? hyst : 0))
      if (dist3dSq >= maxR * maxR) continue
      const score = Math.sqrt(dist2dSq) - (isActive ? hyst : 0)
      candidates.push({ actor: a, vis: true, score })
    } else {
      const maxOmni = omniR + (isActive ? hyst * 0.5 : 0)
      if (dist3dSq >= maxOmni * maxOmni) continue
      const score = Math.sqrt(dist2dSq) - (isActive ? hyst * 0.5 : 0)
      candidates.push({ actor: a, vis: false, score })
    }
  }
  candidates.sort((a, b) => {
    if (a.vis !== b.vis) return a.vis ? -1 : 1
    return a.score - b.score
  })
  const near: T[] = []
  const zoneCounts = zoneEntries.length ? new Map<string, number>() : null
  for (const { actor: a } of candidates) {
    let thinned = false
    if (zoneCounts) {
      for (const [zid, z] of zoneEntries) {
        if (z.outerRadius > 0 && (a.x - z.x) ** 2 + (a.z - z.z) ** 2 < z.outerRadius * z.outerRadius) {
          const used = zoneCounts.get(zid) ?? 0
          if (used >= z.maxInOuter) {
            thinned = true
            break
          }
          zoneCounts.set(zid, used + 1)
        }
      }
    }
    if (thinned) {
      hiddenByZone.add(a)
      continue
    }
    if (near.length < limit) near.push(a)
  }
  return { near, hiddenByZone }
}
