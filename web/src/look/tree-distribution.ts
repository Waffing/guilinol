// Guilin ecological habitat resolver for runtime tree distribution (IDOK-1038).
// Mirrors pipeline/vegetation.json + pipeline/scatter.py when loading world packs baked
// before `guilin-trees-v2`:
//   - Mountain slopes (slopeTree)        -> 杉树 (conifer, 4) in cohesive hillside stands
//   - Li River & Ronghu waterfront       -> 榕树 (banyan, 1) groves along riverbanks & old town
//   - Guilin parks & avenues             -> 桂花树 (osmanthus, 2) preserved & reinforced in parks
//   - Courtyards & local/old streets     -> 槐树 (pagoda, 11) in block-coherent clusters (no random scatter)
// Preserves kind 5 (karst shrub, collider-exempt), palm (3), Wangcheng ginkgo (9), and willow (10).

const CAMPHOR = 0
const BANYAN = 1
const OSMANTHUS = 2
const PALM = 3
const CONIFER = 4
const SHRUB = 5
const VIRENS = 6
const BISCHOFIA = 7
const ELAEOCARPUS = 8
const GINKGO = 9
const WILLOW = 10
const PAGODA = 11

function cellHash(cx: number, cz: number, salt: number): number {
  let h = Math.imul(cx | 0, 374761393) ^ Math.imul(cz | 0, 668265263) ^ Math.imul(salt | 0, 2147483647)
  h = Math.imul(h ^ (h >>> 13), 1274126177)
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296
}

/** Main Li River corridor (North-South channel through urban Guilin) & Ronghu lakeshore. */
export function inWaterfrontBanyanZone(x: number, z: number): boolean {
  // Ronghu Lake & historic Rongyin / South Gate banyan belt
  if (x >= -1340 && x <= -520 && z >= 120 && z <= 620) return true
  // Li River west & east banks (Diecai -> Fubo -> Jiefang Bridge -> Xiangbishan)
  const riverCenterX = z < -400
    ? -110 - (z + 400) * 0.14
    : z < 450
      ? -110 - (z + 400) * 0.20
      : -280 - (z - 450) * 0.45
  return Math.abs(x - riverCenterX) <= 135 && z >= -1800 && z <= 1850
}

/** Seven Star Park (七星公园) & primary osmanthus parklands east of Li River. */
export function inOsmanthusParkZone(x: number, z: number): boolean {
  return (x >= 260 && x <= 1280 && z >= 140 && z <= 1020)
    || (x >= -760 && x <= -420 && z >= -520 && z <= -180) // Wangcheng / historic osmanthus core
}

/** Shanhu (杉湖), Guihu (桂湖), and Mulonghu (木龙湖) wetland lakeshores where deciduous Metasequoia (水杉) grow. */
export function inMetasequoiaWaterfrontZone(x: number, z: number): boolean {
  // Shanhu Lake & Twin Pagodas (shores.json shanhu: x=[-1148,-908], z=[324,572] + 55m riparian buffer)
  if (x >= -1205 && x <= -830 && z >= 285 && z <= 625) return true
  // Guihu Lake (shores.json guihu: x=[-1636,-1420], z=[-408,-168] + 55m riparian buffer)
  if (x >= -1690 && x <= -1365 && z >= -460 && z <= -115) return true
  // Mulonghu Lake (shores.json mulonghu: x=[-596,-392], z=[-1656,-1476] + 50m riparian buffer)
  if (x >= -645 && x <= -345 && z >= -1705 && z <= -1425) return true
  return false
}

const EVERGREEN_FIR_VARIANTS = [0, 1, 3] as const

/**
 * Habitat-aware morphological & seasonal variant selector (IDOK-1038).
 * - Karst mountain slopes (`slopeTree`) & upland conifers are evergreen Chinese Fir (*Cunninghamia lanceolata*):
 *   strictly restricted to evergreen variants [0, 1, 3] (NEVER autumn copper-bronze Metasequoia v2).
 * - Shanhu / Guihu / Mulonghu lakeside wetlands (`!slopeTree && inMetasequoiaWaterfrontZone`) express
 *   authentic seasonal copper-bronze Metasequoia (v2) alongside lush green lakeside firs.
 */
export function resolveTreeVariantIndex(
  species: number,
  seed: number,
  x: number,
  z: number,
  slopeTree: number,
  variantCount: number,
): number {
  if (variantCount <= 1) return 0
  if (species === CONIFER && variantCount >= 4) {
    if (!slopeTree && inMetasequoiaWaterfrontZone(x, z)) {
      const m = seed & 3
      return m < 2 ? 2 : (m === 2 ? 0 : 3)
    }
    return EVERGREEN_FIR_VARIANTS[seed % EVERGREEN_FIR_VARIANTS.length]
  }
  return seed % variantCount
}

/** Protected signature corridors whose field-verified species must stay intact. */
function inProtectedCorridor(x: number, z: number): boolean {
  // Yiwu Rd (翊武路 bischofia tunnel) & Xinyi Rd (信义路 osmanthus)
  if (x >= -1220 && x <= -940 && z >= -760 && z <= -220) return true
  // Shanhu Lake (杉湖 conifers / Metasequoia)
  if (x >= -1205 && x <= -830 && z >= 285 && z <= 625) return true
  return false
}

export function resolveEcologicalKind(
  x: number,
  _y: number,
  z: number,
  rawKind: number,
  scale: number,
  seed: number,
  slopeTree: number,
  speciesCount: number,
): number {
  const kind = rawKind < speciesCount ? rawKind : CAMPHOR
  if (speciesCount <= PAGODA) return kind
  // Preserve collider-exempt karst scrub, palms, Wangcheng ginkgos, willows, and already-baked pagodas.
  if (kind === SHRUB || kind === PALM || kind === GINKGO || kind === WILLOW || kind === PAGODA) return kind

  // 1. Mountain slopes (karst hills): replace hillside camphor/osmanthus with coherent Chinese fir stands.
  if (slopeTree) {
    const stand = cellHash(Math.floor(x / 36), Math.floor(z / 36), 41)
    const local = ((seed * 73 + 19) & 255) / 255
    if (stand < 0.82 && local < 0.84) return CONIFER
    return kind
  }

  // 2. Li River & Ronghu waterfront: reinforce iconic wide-canopy banyans in cohesive riverside groves.
  if (inWaterfrontBanyanZone(x, z)) {
    if (kind === BANYAN) return BANYAN
    if (kind === CAMPHOR || kind === VIRENS) {
      const grove = cellHash(Math.floor(x / 40), Math.floor(z / 40), 17)
      if (grove < 0.44 && (seed & 3) !== 0) return BANYAN
    }
    return kind
  }

  // 3. Guilin parks (Seven Star Park etc.): reinforce golden/orange/ivory Osmanthus groves.
  if (inOsmanthusParkZone(x, z)) {
    if (kind === OSMANTHUS) return OSMANTHUS
    if (kind === CAMPHOR || kind === BISCHOFIA || kind === ELAEOCARPUS) {
      const grove = cellHash(Math.floor(x / 44), Math.floor(z / 44), 29)
      if (grove < 0.48 && (seed & 3) !== 0) return OSMANTHUS
    }
    return kind
  }

  // 4. Courtyards & local/old-town streets: cohesive Pagoda tree groves (block-aligned, never salt-and-pepper).
  if (!inProtectedCorridor(x, z)) {
    const block = cellHash(Math.floor(x / 52), Math.floor(z / 52), 71)
    if (kind === BISCHOFIA || kind === ELAEOCARPUS) {
      if (block < 0.62) return PAGODA
    } else if (kind === CAMPHOR && scale < 1.07) {
      // Lower-scale courtyard & residential-street trees (arterials bake at 1.06-1.24x)
      if (block >= 0.30 && block < 0.64 && (seed & 7) < 5) return PAGODA
    }
  }

  return kind
}
