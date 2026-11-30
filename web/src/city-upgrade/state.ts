import * as THREE from 'three'
import {compactTextures} from '../compact-textures'
import {allocateWithDowngradeSync, isAllocationError, readMemoryDiagnostics} from '../lib/memory-alloc'
import {fetchValidatedAsset} from '../lib/rapier-wasm'
import {captureError, captureSignal} from '../sentry'

export interface BuildingOverride {
  h: number
  f: number
  u: number
  s: number
  r: number
  c: number
  // [edge of the outer ring, street level per bay in dm above the base] where the street is not level with the base
  g?: [number, ...number[]][]
}

export interface StreetSignDef {
  x: number
  y: number
  z: number
  yaw: number
  zh: string
  en: string
  cross?: string
}

export interface CityUpgradeShardMeta {
  ring: string
  buildings: number
  fascias: number
}

export interface CityUpgradeIndex {
  version: number
  shardSize: number
  fasciaGrid: [number, number]
  bladeGrid?: [number, number]
  rings: Record<string, string[]>
  shards: Record<string, CityUpgradeShardMeta>
}

export interface CityUpgradeShard {
  overrides?: Record<string, BuildingOverride>
  // [x1, z1, x2, z2, y, nx, nz, kind]
  eaves?: [number, number, number, number, number, number, number, number][]
  // [x, y, z, yaw]
  acUnits?: [number, number, number, number][]
  // [x, y, z, yaw, w, h, d, atlasIdx]
  fascias?: [number, number, number, number, number, number, number, number][]
  // [x, y, z, yaw, bladeIdx]
  blades?: [number, number, number, number, number][]
  streetSigns?: StreetSignDef[]
  // [x1, z1, x2, z2, y1, y2, kind]
  walls?: [number, number, number, number, number, number, number][]
}

// Phones sample the facade library at half size: three 512² × 12 RGBA arrays are 36 MB of JS memory plus
// 48 MB on the GPU, a large share of what iOS Safari grants a page (IDOK-481).
const LAYER_SIZE = compactTextures ? 256 : 512
const LAYER_COUNT = 12
const BASE_URL = './city-upgrade'

function readUrlOverride(): boolean | null {
  if (typeof location === 'undefined') return null
  const raw = new URLSearchParams(location.search).get('cityUpgrade')
  if (raw === '0' || raw === 'false') return false
  if (raw === '1' || raw === 'true') return true
  return null
}

export type CityUpgradeQuality = 'low' | 'mid' | 'high'

const urlOverride = readUrlOverride()
let enabled = urlOverride !== null ? urlOverride : true
let currentQuality: CityUpgradeQuality = 'mid'
let maxTextureAnisotropy = 8
let indexData: CityUpgradeIndex | null = null
let indexPromise: Promise<CityUpgradeIndex | null> | null = null
let texPromise: Promise<boolean> | null = null

const indexShardKeys = new Set<string>()
const loadedShards = new Map<string, CityUpgradeShard>()
const shardPromises = new Map<string, Promise<CityUpgradeShard | null>>()
const shardRetryAfter = new Map<string, number>()
const overridesByTile = new Map<string, Map<number, BuildingOverride>>()
const shardOverrideTiles = new Map<string, Set<string>>()
const shardUpgradedTiles = new Map<string, Set<string>>()
const upgradedTileRefs = new Map<string, number>()
const upgradedTiles = new Set<string>()

const toggleListeners = new Set<(on: boolean) => void>()
const qualityListeners = new Set<(q: CityUpgradeQuality) => void>()
const anisoListeners = new Set<(aniso: number) => void>()
const shardListeners = new Set<(key: string, shard: CityUpgradeShard | null) => void>()

function createDummyArrayTexture(): THREE.DataArrayTexture {
  const tex = new THREE.DataArrayTexture(new Uint8Array([255, 255, 255, 255]), 1, 1, 1)
  tex.format = THREE.RGBAFormat
  tex.type = THREE.UnsignedByteType
  tex.colorSpace = THREE.NoColorSpace
  tex.needsUpdate = true
  return tex
}

const dummyArrayTex = createDummyArrayTexture()

export const cityUpgradeUniforms = {
  uCityUpgradeEnabled: { value: enabled ? 1.0 : 0.0 },
  uFacadeReady: { value: false },
  uFacadeParallax: { value: 1.0 },
  uFacadeAlbedo: { value: dummyArrayTex as THREE.DataArrayTexture },
  uFacadeNormH: { value: dummyArrayTex as THREE.DataArrayTexture },
  uFacadeProps: { value: dummyArrayTex as THREE.DataArrayTexture },
}

export function isCityUpgradeEnabled(): boolean {
  return enabled
}

export function getCityUpgradeQuality(): CityUpgradeQuality {
  return currentQuality
}

export function getCityUpgradeAnisotropy(): number {
  return maxTextureAnisotropy
}

export function setCityUpgradeEnabled(next: boolean): boolean {
  if (enabled === next) return false
  enabled = next
  cityUpgradeUniforms.uCityUpgradeEnabled.value = next ? 1.0 : 0.0
  for (const fn of toggleListeners) fn(next)
  return true
}

export function syncCityUpgradeQuality(quality: CityUpgradeQuality): boolean {
  const qualityChanged = currentQuality !== quality
  currentQuality = quality
  cityUpgradeUniforms.uFacadeParallax.value = compactTextures && quality === 'low' ? 0.0 : 1.0
  if (qualityChanged) {
    for (const fn of qualityListeners) fn(quality)
  }
  // Keep city-upgrade enabled on 'low' (mobile default & auto-downgrade) so players
  // always keep crisp vector-icon signage instead of falling back to blank plastic boxes.
  // Quality tier controls prop draw distances & AC culling in props.ts.
  const target = urlOverride !== null ? urlOverride : true
  return setCityUpgradeEnabled(target)
}

export function onCityUpgradeToggle(fn: (on: boolean) => void): () => void {
  toggleListeners.add(fn)
  return () => toggleListeners.delete(fn)
}

export function onCityUpgradeQuality(fn: (q: CityUpgradeQuality) => void): () => void {
  qualityListeners.add(fn)
  return () => qualityListeners.delete(fn)
}

export function onCityUpgradeAnisotropy(fn: (aniso: number) => void): () => void {
  anisoListeners.add(fn)
  return () => anisoListeners.delete(fn)
}

export function onCityUpgradeShard(fn: (key: string, shard: CityUpgradeShard | null) => void): () => void {
  shardListeners.add(fn)
  return () => shardListeners.delete(fn)
}

export function getCityUpgradeIndex(): CityUpgradeIndex | null {
  return indexData
}

export function getShardSize(): number {
  return indexData?.shardSize ?? 512
}

export function shardKeyForCoord(x: number, z: number): string {
  const s = getShardSize()
  return `${Math.floor(x / s)},${Math.floor(z / s)}`
}

export function shardKeyForTile(tileX: number, tileZ: number): string {
  return shardKeyForCoord(tileX + 128, tileZ + 128)
}

export function hasShardKey(key: string): boolean {
  return indexShardKeys.has(key)
}

export function hasShardForTile(tileX: number, tileZ: number): boolean {
  return indexShardKeys.has(shardKeyForTile(tileX, tileZ))
}

export function getLoadedShard(key: string): CityUpgradeShard | undefined {
  return loadedShards.get(key)
}

export function getLoadedShardKeys(): string[] {
  return Array.from(loadedShards.keys())
}

export function getBuildingOverride(tileX: number, tileZ: number, partIndex: number): BuildingOverride | undefined {
  if (!enabled) return undefined
  return overridesByTile.get(`${tileX},${tileZ}`)?.get(partIndex)
}

export function isCoordInUpgradedTile(wx: number, wz: number): boolean {
  if (!enabled) return false
  const tx = Math.floor(wx / 256) * 256
  const tz = Math.floor(wz / 256) * 256
  return upgradedTiles.has(`${tx},${tz}`) || hasShardForTile(tx, tz)
}

export function getCityUpgradeStats() {
  return {
    enabled,
    quality: currentQuality,
    anisotropy: maxTextureAnisotropy,
    indexReady: indexData !== null,
    texturesReady: cityUpgradeUniforms.uFacadeReady.value,
    indexedShards: indexShardKeys.size,
    loadedShards: loadedShards.size,
    upgradedTiles: upgradedTiles.size,
    fasciaGrid: indexData?.fasciaGrid ?? [6, 16],
  }
}

function normalizeShardKey(raw: string): string {
  return raw.includes('_') && !raw.includes(',') ? raw.replace('_', ',') : raw
}

function shardFilename(key: string): string {
  return `${key.replace(',', '_')}.json`
}

function indexShardOverrides(key: string, shard: CityUpgradeShard): void {
  removeShardOverrides(key)
  const ovTiles = new Set<string>()
  const upTiles = new Set<string>()
  const ovs = shard.overrides
  if (ovs) {
    for (const [fullKey, ov] of Object.entries(ovs)) {
      const sep = fullKey.indexOf(':')
      if (sep <= 0) continue
      const tileKey = fullKey.slice(0, sep)
      const partIdx = Number(fullKey.slice(sep + 1))
      if (!Number.isInteger(partIdx)) continue
      let map = overridesByTile.get(tileKey)
      if (!map) {
        map = new Map<number, BuildingOverride>()
        overridesByTile.set(tileKey, map)
      }
      map.set(partIdx, ov)
      ovTiles.add(tileKey)
      upTiles.add(tileKey)
    }
  }
  const fascias = shard.fascias
  if (fascias) {
    for (const f of fascias) {
      const tileKey = `${Math.floor(f[0] / 256) * 256},${Math.floor(f[2] / 256) * 256}`
      upTiles.add(tileKey)
    }
  }
  for (const tileKey of upTiles) {
    upgradedTileRefs.set(tileKey, (upgradedTileRefs.get(tileKey) ?? 0) + 1)
    upgradedTiles.add(tileKey)
  }
  shardOverrideTiles.set(key, ovTiles)
  shardUpgradedTiles.set(key, upTiles)
}

function removeShardOverrides(key: string): void {
  const ovTiles = shardOverrideTiles.get(key)
  if (ovTiles) {
    for (const tileKey of ovTiles) {
      overridesByTile.delete(tileKey)
    }
    shardOverrideTiles.delete(key)
  }
  const upTiles = shardUpgradedTiles.get(key)
  if (upTiles) {
    for (const tileKey of upTiles) {
      const next = (upgradedTileRefs.get(tileKey) ?? 1) - 1
      if (next <= 0) {
        upgradedTileRefs.delete(tileKey)
        upgradedTiles.delete(tileKey)
      } else {
        upgradedTileRefs.set(tileKey, next)
      }
    }
    shardUpgradedTiles.delete(key)
  }
}

export function preloadCityUpgradeIndex(): Promise<CityUpgradeIndex | null> {
  if (indexPromise) return indexPromise
  if (typeof fetch !== 'function') return Promise.resolve(null)
  indexPromise = fetch(`${BASE_URL}/index.json`)
    .then(async res => {
      if (!res.ok) return null
      const data = (await res.json()) as CityUpgradeIndex
      indexData = data
      indexShardKeys.clear()
      if (data?.shards) {
        for (const k of Object.keys(data.shards)) indexShardKeys.add(normalizeShardKey(k))
      }
      return data
    })
    .catch(err => {
      console.warn('City upgrade index unavailable', err)
      return null
    })
  return indexPromise
}

export async function ensureShardByKey(key: string): Promise<CityUpgradeShard | null> {
  if (!enabled) return null
  if (!indexData) await preloadCityUpgradeIndex()
  if (!indexShardKeys.has(key)) return null
  const existing = loadedShards.get(key)
  if (existing) return existing
  const retryAt = shardRetryAfter.get(key)
  if (retryAt !== undefined && performance.now() < retryAt) return null
  let pending = shardPromises.get(key)
  if (!pending) {
    pending = fetch(`${BASE_URL}/shards/${shardFilename(key)}`)
      .then(async res => {
        if (!res.ok) throw Error(`HTTP ${res.status}`)
        const shard = (await res.json()) as CityUpgradeShard
        shardRetryAfter.delete(key)
        loadedShards.set(key, shard)
        indexShardOverrides(key, shard)
        for (const fn of shardListeners) fn(key, shard)
        return shard
      })
      .catch(err => {
        shardRetryAfter.set(key, performance.now() + 5000)
        console.warn(`City upgrade shard ${key} unavailable`, err)
        return null
      })
      .finally(() => {
        shardPromises.delete(key)
      })
    shardPromises.set(key, pending)
  }
  return pending
}

export async function ensureShardForTile(tileX: number, tileZ: number): Promise<CityUpgradeShard | null> {
  if (!enabled) return null
  if (!indexData) await preloadCityUpgradeIndex()
  const key = shardKeyForTile(tileX, tileZ)
  if (!indexShardKeys.has(key)) return null
  return ensureShardByKey(key)
}

export function releaseUnusedShards(keepKeys: Set<string>): string[] {
  const released: string[] = []
  for (const key of loadedShards.keys()) {
    if (keepKeys.has(key)) continue
    loadedShards.delete(key)
    removeShardOverrides(key)
    released.push(key)
    for (const fn of shardListeners) fn(key, null)
  }
  return released
}

// One draw per layer: scaling the strip as a whole would blend neighbouring layers at their seams.
function drawLayers(
  ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
  bitmap: ImageBitmap,
  layerSize: number,
) {
  const side = bitmap.height / LAYER_COUNT
  ctx.imageSmoothingQuality = 'high'
  for (let layer = 0; layer < LAYER_COUNT; layer++) {
    ctx.drawImage(bitmap, 0, layer * side, bitmap.width, side, 0, layer * layerSize, layerSize, layerSize)
  }
}

async function loadStripAsArrayTexture(
  url: string,
  anisotropy: number,
): Promise<THREE.DataArrayTexture | null> {
  const buffer = await fetchValidatedAsset(url, { retries: 2 })
  if (!enabled) return null
  const blob = new Blob([buffer])
  const bitmap = await createImageBitmap(blob)
  try {
    if (!enabled) return null
    await new Promise<void>(resolve => setTimeout(resolve, 0))
    if (!enabled) return null
    const levels = LAYER_SIZE > 256 ? [512, 256, 128] : [256, 128]
    const allocated = allocateWithDowngradeSync(
      levels,
      (layerSize) => {
        const w = layerSize
        const h = layerSize * LAYER_COUNT
        let rgba: Uint8Array<ArrayBuffer>
        if (typeof OffscreenCanvas !== 'undefined') {
          const canvas = new OffscreenCanvas(w, h)
          try {
            const ctx = canvas.getContext('2d', { willReadFrequently: true })!
            drawLayers(ctx, bitmap, layerSize)
            const img = ctx.getImageData(0, 0, w, h)
            // Reuse ImageData's backing buffer directly instead of allocating a second ArrayBuffer copy.
            rgba = new Uint8Array(img.data.buffer as ArrayBuffer, img.data.byteOffset, img.data.byteLength)
          } finally {
            canvas.width = 0
            canvas.height = 0
          }
        } else {
          const canvas = document.createElement('canvas')
          canvas.width = w
          canvas.height = h
          try {
            const ctx = canvas.getContext('2d', { willReadFrequently: true })!
            drawLayers(ctx, bitmap, layerSize)
            const img = ctx.getImageData(0, 0, w, h)
            rgba = new Uint8Array(img.data.buffer as ArrayBuffer, img.data.byteOffset, img.data.byteLength)
          } finally {
            canvas.width = 0
            canvas.height = 0
          }
        }
        return { rgba, layerSize }
      },
      {
        estimateBytes: (layerSize) => layerSize * layerSize * LAYER_COUNT * 4,
        onDowngrade({ failedLevel, nextLevel, diagnostics, error }) {
          console.warn('[city-upgrade] facade texture allocation failed, downgrading', {
            url,
            failedLevel,
            nextLevel,
            ...diagnostics,
          })
          captureSignal('City upgrade texture downgraded after allocation failure', {
            subsystem: 'city-upgrade-texture',
            url,
            failedLevel,
            nextLevel: nextLevel ?? null,
            ...diagnostics,
          })
          if (nextLevel === undefined) {
            captureError(error, {
              subsystem: 'city-upgrade-texture',
              url,
              failedLevel,
              ...diagnostics,
            })
          }
        },
      },
    )
    const { rgba, layerSize } = allocated.value
    const tex = new THREE.DataArrayTexture(rgba, layerSize, layerSize, LAYER_COUNT)
    tex.format = THREE.RGBAFormat
    tex.type = THREE.UnsignedByteType
    tex.colorSpace = THREE.NoColorSpace
    tex.wrapS = THREE.RepeatWrapping
    tex.wrapT = THREE.RepeatWrapping
    tex.generateMipmaps = true
    tex.minFilter = THREE.LinearMipmapLinearFilter
    tex.magFilter = THREE.LinearFilter
    tex.anisotropy = anisotropy
    tex.needsUpdate = true
    return tex
  } catch (error) {
    if (isAllocationError(error)) {
      const diagnostics = readMemoryDiagnostics(128 * 128 * LAYER_COUNT * 4)
      console.warn('[city-upgrade] facade texture skipped after all memory downgrades failed', {
        url,
        ...diagnostics,
      })
      return null
    }
    throw error
  } finally {
    bitmap.close()
  }
}

export function loadCityUpgradeTextures(renderer: THREE.WebGLRenderer): Promise<boolean> {
  const aniso = Math.min(8, Math.max(1, renderer.capabilities.getMaxAnisotropy()))
  if (maxTextureAnisotropy !== aniso) {
    maxTextureAnisotropy = aniso
    for (const fn of anisoListeners) fn(aniso)
  }
  if (!enabled) return Promise.resolve(false)
  if (texPromise) return texPromise
  texPromise = (async () => {
    const albedo = await loadStripAsArrayTexture(`${BASE_URL}/facade-albedo.webp`, aniso)
    if (!albedo || !enabled) { albedo?.dispose(); texPromise = null; return false }
    const normh = await loadStripAsArrayTexture(`${BASE_URL}/facade-normh.png`, aniso)
    if (!normh || !enabled) { albedo.dispose(); normh?.dispose(); texPromise = null; return false }
    const props = await loadStripAsArrayTexture(`${BASE_URL}/facade-props.png`, aniso)
    if (!props || !enabled) { albedo.dispose(); normh.dispose(); props?.dispose(); texPromise = null; return false }
    cityUpgradeUniforms.uFacadeAlbedo.value = albedo
    cityUpgradeUniforms.uFacadeNormH.value = normh
    cityUpgradeUniforms.uFacadeProps.value = props
    cityUpgradeUniforms.uFacadeReady.value = true
    return true
  })().catch(err => {
    texPromise = null
    console.warn('City upgrade PBR facade library unavailable', err)
    return false
  })
  return texPromise
}
