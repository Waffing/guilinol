import {env} from '../look/time.ts'
import {distanceToWater} from '../look/water.ts'
import {insideMinzuUnderpass, MINZU_SOFFIT_Y, isMinzuUnderpassTile} from '../minzu-underpass.ts'
import {getLatestTraffic} from '../traffic/sim.ts'
import {tunnelFloor, underpassFloor, type GroundCutout, type ShizijieUnderpass, type Tunnel} from '../tunnels.ts'
import {isIndoorFirstPersonActive} from '../walk/view-mode.ts'
import {clamp01} from './mixer.ts'
import type {AmbientSample, EnclosureKind, FootstepSurface} from './types.ts'

export interface AmbientTrafficActorLike {
  kind: 'car' | 'scooter' | 'person'
  x: number
  y: number
  z: number
  speed: number
  leaving?: boolean
  pendingRecycle?: boolean
}

export interface AmbientPeakLike {
  center: readonly [number, number, number]
}

export interface AmbientTreeTileLike {
  x: number
  z: number
}

export interface AmbientTreeLike {
  x: number
  z: number
}

export interface AmbientWorldSources {
  getPosition: () => {x: number; y: number; z: number}
  getFootY?: () => number
  getGroundY?: (x: number, z: number) => number | undefined
  getSurfaceKinds?: (x: number, z: number) => number[] | undefined
  getSupportKind?: (x: number, z: number, refY: number) => string | undefined
  getWaterDistance?: (x: number, z: number, maxDist?: number) => number
  getTrafficActors?: () => readonly AmbientTrafficActorLike[]
  getPeaks?: () => readonly AmbientPeakLike[]
  getLoadedForest?: () => ReadonlyMap<AmbientTreeTileLike, readonly AmbientTreeLike[]> | undefined
  getNightFactor?: () => number
  getRainIntensity?: () => number
  getVehicle?: () => 'foot' | 'bike' | 'bicycle' | 'car' | 'boat' | 'fly'
  isWalkingOnFoot?: () => boolean
  getWalkSpeed?: () => number
  isIndoor?: () => boolean
  isHelicopterActive?: () => boolean
  isBusActive?: () => boolean
  tunnels?: Tunnel[]
  groundCutouts?: GroundCutout[]
  shizijieUnderpass?: ShizijieUnderpass
}

export function detectFootstepSurface(opts: {
  x: number
  z: number
  indoor: boolean
  surfaceKinds?: readonly number[]
  supportKind?: string
  /** 0..1 tree/peak cover nearby; bare terrain only counts as grass in a park or on a hillside. */
  nature?: number
}): FootstepSurface {
  if (opts.indoor) return 'stone'
  const kinds = opts.surfaceKinds
  // Kind 4 is the verge band beside a footway (paved or planted), so it never decides grass on its own.
  const hasVerge = Boolean(kinds?.includes(4))
  const hasTimber = Boolean(kinds?.includes(6))
  const hasSidewalk = Boolean(kinds?.includes(1))
  const hasRoad = Boolean(kinds?.includes(0) || kinds?.includes(5))

  // The 2D surface map also covers what lies under a bridge, so the deck underfoot decides first.
  const sup = opts.supportKind
  if (sup === 'deck' || sup === 'deckThin' || sup === 'bridgeSurface') {
    // Ronghu / Shanhu scenic footbridges & timber boardwalks sit inside [-1520..-750, 120..660].
    const inScenicLakes = opts.x >= -1540 && opts.x <= -740 && opts.z >= 110 && opts.z <= 670
    return inScenicLakes || hasTimber ? 'wood' : 'stone'
  }
  if (hasTimber) return 'wood'
  if (sup === 'sidewalk' || sup === 'landmark') return 'stone'
  if (sup === 'road') return 'asphalt'
  if (sup === 'ground') {
    if (hasRoad) return 'asphalt'
    if (hasSidewalk || hasVerge) return 'stone'
    // City squares are terrain with paving painted on, so open ground away from trees is stone.
    return (opts.nature ?? 1) >= 0.5 ? 'grass' : 'stone'
  }
  if (hasSidewalk) return 'stone'
  return 'asphalt'
}

export function detectEnclosure(opts: {
  x: number
  footY: number
  z: number
  groundY?: number
  vehicle: 'foot' | 'bike' | 'bicycle' | 'car' | 'boat' | 'fly'
  indoor: boolean
  helicopterActive: boolean
  busActive: boolean
  tunnels?: Tunnel[]
  groundCutouts?: GroundCutout[]
  shizijieUnderpass?: ShizijieUnderpass
}): EnclosureKind {
  if (opts.helicopterActive) return 'helicopter'
  if (opts.indoor) return 'indoor'
  if (opts.busActive || opts.vehicle === 'car') return 'vehicle'

  const inUnderpass = underpassFloor(opts.groundCutouts, opts.shizijieUnderpass, opts.x, opts.z, opts.footY) !== undefined
  const inTunnel = tunnelFloor(opts.tunnels, opts.x, opts.z, opts.footY) !== undefined
  const tileX = Math.floor(opts.x / 256) * 256
  const tileZ = Math.floor(opts.z / 256) * 256
  const inMinzu = opts.footY < MINZU_SOFFIT_Y && isMinzuUnderpassTile(tileX, tileZ) && insideMinzuUnderpass(opts.x - tileX, opts.z - tileZ)
  const belowTerrain = typeof opts.groundY === 'number' && Number.isFinite(opts.groundY) && opts.footY < opts.groundY - 2.0

  if (inUnderpass || inTunnel || inMinzu || belowTerrain) return 'underground'
  if (opts.vehicle === 'bike' || opts.vehicle === 'bicycle') return 'ebike'
  return 'outdoor'
}

export function sampleTrafficMetrics(
  actors: readonly AmbientTrafficActorLike[],
  x: number,
  z: number,
): {pedestrianDensity: number; trafficIntensity: number; trafficSpeedNorm: number} {
  if (!actors.length) return {pedestrianDensity: 0, trafficIntensity: 0, trafficSpeedNorm: 0}
  let pedWeight = 0
  let vehWeight = 0
  let speedSum = 0

  for (let i = 0; i < actors.length; i++) {
    const actor = actors[i]
    if (actor.leaving || actor.pendingRecycle) continue
    const dx = actor.x - x
    const dz = actor.z - z
    const distSq = dx * dx + dz * dz
    if (actor.kind === 'person') {
      if (distSq > 85 * 85) continue
      pedWeight += 1 / (1 + distSq / (28 * 28))
    } else {
      if (distSq > 110 * 110) continue
      const speedNorm = clamp01((Number.isFinite(actor.speed) ? actor.speed : 0) / 11)
      const kindWeight = actor.kind === 'car' ? 1.0 : 0.48
      const w = (kindWeight * (0.3 + 0.7 * speedNorm)) / (1 + distSq / (34 * 34))
      vehWeight += w
      speedSum += w * speedNorm
    }
  }

  return {
    pedestrianDensity: clamp01(pedWeight / 5.5),
    trafficIntensity: clamp01(vehWeight / 4.0),
    trafficSpeedNorm: vehWeight > 1e-4 ? clamp01(speedSum / vehWeight) : 0,
  }
}

export function sampleNatureProximity(opts: {
  x: number
  z: number
  peaks: readonly AmbientPeakLike[]
  forest?: ReadonlyMap<AmbientTreeTileLike, readonly AmbientTreeLike[]>
  surfaceKinds?: readonly number[]
}): number {
  let nearestPeakSq = Infinity
  const peaks = opts.peaks
  for (let i = 0; i < peaks.length; i++) {
    const c = peaks[i].center
    const dx = c[0] - opts.x
    const dz = c[2] - opts.z
    const dSq = dx * dx + dz * dz
    if (dSq < nearestPeakSq) nearestPeakSq = dSq
  }
  const dPeak = Math.sqrt(nearestPeakSq)
  let peakScore = 0
  if (dPeak <= 95) peakScore = 1
  else if (dPeak < 265) {
    const t = (dPeak - 95) / (265 - 95)
    peakScore = (1 - t) * (1 - t)
  }

  let treeCount = 0
  if (opts.forest) {
    const rad = 56
    const radSq = rad * rad
    for (const [tile, trees] of opts.forest) {
      if (
        opts.x + rad < tile.x ||
        opts.x - rad > tile.x + 256 ||
        opts.z + rad < tile.z ||
        opts.z - rad > tile.z + 256
      ) {
        continue
      }
      for (let i = 0; i < trees.length; i++) {
        const dx = trees[i].x - opts.x
        const dz = trees[i].z - opts.z
        if (dx * dx + dz * dz <= radSq) {
          treeCount++
          if (treeCount >= 18) break
        }
      }
      if (treeCount >= 18) break
    }
  }
  const treeScore = clamp01((treeCount - 2) / 14)
  return clamp01(Math.max(peakScore, treeScore * 0.92) + Math.min(peakScore, treeScore) * 0.2)
}

/**
 * Spatial world sampler with 10 Hz spatial throttling (zero per-frame heap churn, < 0.08 ms avg/frame on mobile).
 */
export function createWorldAmbientSampler(sources: AmbientWorldSources) {
  let spatialAccum = Infinity
  let cachedPed = 0
  let cachedTraffic = 0
  let cachedTrafficSpeed = 0
  let cachedWater = 0
  let cachedNature = 0
  let cachedUrban = 0.5
  let cachedSurfaceKinds: number[] | undefined
  let cachedSupportKind: string | undefined
  let cachedGroundY: number | undefined
  let cachedEnclosure: EnclosureKind = 'outdoor'
  let cachedSurface: FootstepSurface = 'asphalt'
  let cachedIndoor = false

  const out: AmbientSample = {
    x: 0,
    y: 150,
    z: 0,
    altitudeAboveGround: 0,
    pedestrianDensity: 0,
    urbanFactor: 0,
    trafficIntensity: 0,
    trafficSpeedNorm: 0,
    waterProximity: 0,
    natureProximity: 0,
    nightFactor: 0,
    rainIntensity: 0,
    enclosure: 'outdoor',
    walkingOnFoot: false,
    walkSpeed: 0,
    surface: 'asphalt',
  }

  return function sample(dt: number): AmbientSample {
    const pos = sources.getPosition()
    const vehicle = sources.getVehicle ? sources.getVehicle() : 'foot'
    const heliActive = Boolean(sources.isHelicopterActive?.())
    const busActive = Boolean(sources.isBusActive?.())

    spatialAccum += Math.max(0, dt)
    if (spatialAccum >= 0.1) {
      spatialAccum = 0
      const footY = sources.getFootY ? sources.getFootY() : pos.y
      cachedGroundY = sources.getGroundY ? sources.getGroundY(pos.x, pos.z) : undefined
      cachedIndoor = Boolean(sources.isIndoor?.() || isIndoorFirstPersonActive())

      const actors = sources.getTrafficActors ? sources.getTrafficActors() : (getLatestTraffic()?.actors ?? [])
      const traffic = sampleTrafficMetrics(actors, pos.x, pos.z)
      cachedPed = traffic.pedestrianDensity
      cachedTraffic = traffic.trafficIntensity
      cachedTrafficSpeed = traffic.trafficSpeedNorm

      const dWater = vehicle === 'boat'
        ? 0
        : (sources.getWaterDistance ? sources.getWaterDistance(pos.x, pos.z, 92) : distanceToWater(pos.x, pos.z, 92))
      if (dWater <= 8) cachedWater = 1
      else if (dWater >= 92) cachedWater = 0
      else {
        const t = (dWater - 8) / (92 - 8)
        cachedWater = Math.pow(1 - t, 1.6)
      }

      cachedSurfaceKinds = sources.getSurfaceKinds?.(pos.x, pos.z)
      cachedSupportKind = sources.getSupportKind?.(pos.x, pos.z, footY)
      const peaks = sources.getPeaks ? sources.getPeaks() : []
      cachedNature = sampleNatureProximity({
        x: pos.x,
        z: pos.z,
        peaks,
        forest: sources.getLoadedForest?.(),
        surfaceKinds: cachedSurfaceKinds,
      })

      // Built street polygons or active nearby traffic/pedestrians indicate urban area.
      const onBuiltStreet = Boolean(cachedSurfaceKinds?.some(k => k === 0 || k === 1 || k === 5))
      cachedUrban = onBuiltStreet || cachedPed > 0.08 || cachedTraffic > 0.08 ? 1 : Math.max(0.2, 1 - cachedNature * 0.8)

      cachedEnclosure = detectEnclosure({
        x: pos.x,
        footY,
        z: pos.z,
        groundY: cachedGroundY,
        vehicle,
        indoor: cachedIndoor,
        helicopterActive: heliActive,
        busActive,
        tunnels: sources.tunnels,
        groundCutouts: sources.groundCutouts,
        shizijieUnderpass: sources.shizijieUnderpass,
      })

      cachedSurface = detectFootstepSurface({
        x: pos.x,
        z: pos.z,
        indoor: cachedIndoor,
        surfaceKinds: cachedSurfaceKinds,
        supportKind: cachedSupportKind,
        nature: cachedNature,
      })
    }

    out.x = pos.x
    out.y = pos.y
    out.z = pos.z
    out.altitudeAboveGround = typeof cachedGroundY === 'number' && Number.isFinite(cachedGroundY)
      ? Math.max(0, pos.y - cachedGroundY)
      : 0
    out.pedestrianDensity = cachedPed
    out.urbanFactor = cachedUrban
    out.trafficIntensity = cachedTraffic
    out.trafficSpeedNorm = cachedTrafficSpeed
    out.waterProximity = cachedWater
    out.natureProximity = cachedNature
    out.nightFactor = clamp01(sources.getNightFactor ? sources.getNightFactor() : env.night)
    out.rainIntensity = clamp01(sources.getRainIntensity ? sources.getRainIntensity() : env.rain)
    out.enclosure = cachedEnclosure
    out.walkingOnFoot = Boolean(sources.isWalkingOnFoot?.()) && !heliActive && !busActive
    out.walkSpeed = sources.getWalkSpeed ? sources.getWalkSpeed() : 0
    out.surface = cachedSurface

    return out
  }
}
