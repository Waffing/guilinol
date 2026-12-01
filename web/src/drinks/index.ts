import * as THREE from 'three'
import type { Walker } from '../play/host.ts'
import { setCrowdThinningZone } from '../traffic/crowd-thinning.ts'
import type { ObstacleBox, ObstacleVolumeSpec } from '../walk/obstacle-volumes.ts'
import { createDrinksAudio, type DrinksAudioController, type DrinksAudioStats } from './audio/index.ts'
import type {
  DrinksFrameContract,
  DrinksMountSlots,
  DrinksObstacleContribution,
  DrinksViewMode,
  DrinksViewModeAdapter,
  DrinksZoneId,
} from './contract.ts'
import {
  createDrinkHoldVisual,
  DrinkHoldSession,
  mountDrinkHoldHud,
  type DrinkHoldHudController,
  type DrinkHoldSnapshot,
  type DrinkHoldVisualAdapter,
  type DrinkSipResult,
} from './hold/hold-controller.ts'
import type { DrinkWalletBackend } from './hold/payment-core.ts'
import {
  createDrinksIndoorViewController,
  type DrinksIndoorViewController,
  type DrinksIndoorViewState,
} from './integration/indoor-view.ts'
import {
  computeDistanceXZ,
  createDrinksLodController,
  DEFAULT_DRINKS_LOD_CONFIG,
  mapSimEventToSound,
  resolveHeldDrinkPause,
  type DrinksLodConfig,
} from './integration/runtime.ts'
import { DEFAULT_DRINKS_SKIN, DRINKS_MENU, type DrinksShopSkinConfig } from './menu/menu.ts'
import { DEFAULT_MASTER_DRINKS_SKIN } from './menu/skin.ts'
import {
  createDrinksNpcRenderer,
  type BubbleVisibleInfo,
  type DrinksNpcFacingProbe,
  type DrinksNpcMetrics,
  type DrinksNpcRenderer,
} from './npc/index.ts'
import {
  buildDrinksShopMesh,
  DRINKS_CROWD_THINNING_DEFAULTS,
  DRINKS_DOOR_LANDING_STEPS,
  DRINKS_HOST_CANOPY_SLAB_M,
  DRINKS_SHOP_ANCHORS,
  DRINKS_SHOP_DOORWAY,
  DRINKS_SHOP_INTERIOR,
  DRINKS_SHOP_PATIO,
  sampleEntranceLandingLocalY,
  type DrinksShopBuildResult,
  type DrinksShopMetrics,
} from './shop/index.ts'
import {
  createDrinksSim,
  MAX_CONCURRENT_CUSTOMERS,
  type CollectPlayerOrderResult,
  type DrinksSim,
  type DrinksSimMetrics,
  type OrderSnapshot,
} from './sim/index.ts'
import {
  DEFAULT_DRINKS_SITE_ID,
  DRINKS_SITE_CANDIDATES,
  resolveDrinksSite,
  resolveDrinksSiteId,
  shopLocalToWorld,
  shouldMountDrinksShop,
  SITE,
  worldToShopLocal,
  type DrinksSiteCandidate,
  type DrinksSiteId,
} from './site.ts'
import { mountDrinksOrderPanel, type DrinksOrderPanelController } from './ui/order-panel.ts'
import { mountDrinksPickupHud, type DrinksPickupHudController } from './ui/pickup-hud.ts'
import {
  createDrinksStaffController,
  type DrinksStaffController,
  type DrinksStaffProbe,
  type DrinksStaffSnapshot,
  type StaffRewardCreditor,
} from './staff/index.ts'

export {
  DEFAULT_DRINKS_SITE_ID,
  DRINKS_SITE_CANDIDATES,
  resolveDrinksSite,
  resolveDrinksSiteId,
  shopLocalToWorld,
  shouldMountDrinksShop,
  SITE,
  worldToShopLocal,
  type DrinksSiteCandidate,
  type DrinksSiteId,
} from './site.ts'

import { recoverFromChunkError } from '../lib/chunk-recovery.ts'

export {
  DRINKS_CROWD_THINNING_DEFAULTS,
  DRINKS_DOOR_LANDING_STEPS,
  DRINKS_SHOP_ANCHORS,
  DRINKS_SHOP_DOORWAY,
  DRINKS_SHOP_INTERIOR,
  DRINKS_SHOP_PATIO,
  createDrinksShopLayoutFromAnchors,
  sampleEntranceLandingLocalY,
  type DrinksExtendedAnchors,
  // IDOK-314 → IDOK-316 只读契约直通（纯增量）
  DRINKS_SHOP_WORK_ZONES,
  DRINKS_SHOP_WORK_ZONE_INPUT_KEYS,
  DRINKS_BAR_STATION_CONTRACT,
  DRINKS_BAR_STATION_IDS,
  DRINKS_CUP_SLOT_SIZE,
  type DrinksShopWorkZones,
  type DrinksBarStationContract,
  type DrinksBarStation,
  type DrinksBarStationId,
  type DrinksBarEquipment,
  type DrinksWorkZone,
  type DrinksCupSlot,
} from './shop/anchors.ts'

export {
  createDrinksIndoorViewController,
  isLocalPointInsideDrinksShop,
  resolveDrinksIndoorTriggerBounds,
  type DrinksIndoorTriggerBounds,
  type DrinksIndoorViewController,
  type DrinksIndoorViewOptions,
  type DrinksIndoorViewState,
} from './integration/indoor-view.ts'

export type {
  DrinksBox2D,
  DrinksDoorwayBounds,
  DrinksFrameContract,
  DrinksInteriorBounds,
  DrinksMountSlots,
  DrinksObstacleContribution,
  DrinksPatioBounds,
  DrinksStepSlabSpec,
  DrinksViewMode,
  DrinksViewModeAdapter,
  DrinksZoneId,
} from './contract.ts'

if (typeof document !== 'undefined' && typeof window !== 'undefined' && 'CSS' in globalThis) {
  const onCssFail = (name: string) => (error: unknown) => {
    console.warn(`[drinks] ${name} preload failed`, error)
    void recoverFromChunkError(error, { force: true })
  }
  void import('./ui/order-panel.css').catch(onCssFail('order-panel.css'))
  void import('./hold/drink-action.css').catch(onCssFail('drink-action.css'))
  void import('./staff/hud.css').catch(onCssFail('staff/hud.css'))
}

export const DRINKS_VOLUME_ID = 'wangcheng_drinks_shop'
export const DRINKS_ROOT_NAME = 'wangcheng_drinks_root'

/** Wangcheng Mall 1F continuous overhanging canopy underside world Y (`anchorY 152.08 + y1f - 0.53`). */
const DEFAULT_WANGCHENG_CANOPY_WORLD_Y = 152.08 + 8.87

/** 10-point interior + threshold footprint samples used once to lock floorY above real 4m fine terrain. */
const GROUND_FOOTPRINT_SAMPLES: readonly (readonly [number, number])[] = Object.freeze([
  [-5.5, -4.4],
  [0.0, -4.4],
  [5.5, -4.4],
  [-5.5, 0.0],
  [0.0, 0.0],
  [5.5, 0.0],
  [-5.5, 2.8],
  [0.0, 2.8],
  [5.5, 2.8],
  [0.2, 3.4],
])

export function notifyCancelSmoke(): void {
  if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
    const ev = typeof Event === 'function' ? new Event('smoke:cancel') : ({ type: 'smoke:cancel' } as Event)
    window.dispatchEvent(ev)
  }
}

export interface DrinksInteractCandidate {
  readonly shopId: 'wangcheng_drinks_shop'
  readonly brandName: string
  readonly distanceM: number
  readonly hasReadyOrder: boolean
  readonly readyOrderId: string | null
  readonly insideShop?: boolean
  readonly actionLabel?: string
}

export interface DrinksWalkerLike extends Walker {
  readonly vehicle?: 'foot' | 'bike' | 'bicycle' | 'car' | 'boat' | string
  readonly figure?: THREE.Object3D
  readonly syncObstacleVolume?: (spec: ObstacleVolumeSpec) => void
  readonly removeObstacleVolume?: (id: string) => void
  readonly enter?: (
    x: number,
    z: number,
    heading: number,
    reason: string,
    override?: boolean,
    signal?: AbortSignal,
    progress?: (fraction: number, detail: string) => void,
    targetY?: number,
  ) => Promise<boolean>
}

export interface DrinksMountContext {
  scene: THREE.Scene
  camera: THREE.Camera
  getPlayerPos: () => THREE.Vector3 | null
  getWalker?: () => DrinksWalkerLike | null | undefined
  getHour?: () => number
  getNightFactor?: () => number
  /**
   * 4m fine-terrain ground sampler (e.g. `stream.groundAt(x, z) ?? NaN`).
   * Must never raycast the shop's own walkable floor colliders or coarse 8m meshes.
   */
  sampleGroundY?: (x: number, z: number) => number
  /** Host Wangcheng Mall 1F canopy underside world Y; caps fascia height to avoid clipping 2F. */
  canopyClearWorldY?: number
  /** Memory-layered view-mode adapter (`walk/view-mode.ts`) for doorway auto first-person. */
  viewMode?: DrinksViewModeAdapter
  walkTo?: (x: number, z: number, yaw: number, reason: string) => Promise<boolean>
  container?: HTMLElement | null
  siteId?: DrinksSiteId
  site?: DrinksSiteCandidate
  skin?: DrinksShopSkinConfig
  wallet?: DrinkWalletBackend
  staffCreditor?: StaffRewardCreditor
  lod?: DrinksLodConfig
  seed?: number | string
  open24h?: boolean
  clerkCount?: number
  maxCustomers?: number
  showNpcBadges?: boolean
}

export interface DrinksProbeState {
  site: DrinksSiteCandidate
  disposed: boolean
  visualActive: boolean
  nearInteract: boolean
  distanceM: number
  groundY: number
  groundSnapped: boolean
  canopyClearWorldY: number
  maxFacadeLocalY: number
  doorwayWidthM: number
  rootParentName: string
  childSlotNames: readonly string[]
  insideShop: boolean
  viewMode: DrinksViewMode
  isFirstPerson: boolean
  indoorView: DrinksIndoorViewState
  simTimeSec: number
  hour: number
  phase: string
  isOpen: boolean
  playerOnDuty: boolean
  metrics: DrinksSimMetrics
  activeOrdersCount: number
  playerOrders: OrderSnapshot[]
  npcMetrics: DrinksNpcMetrics
  shopMetrics: DrinksShopMetrics
  hold: DrinkHoldSnapshot
  stowedForRide: boolean
  cupAttached: boolean
  orderPanelOpen: boolean
  pickupHudVisible: boolean
  holdHudVisible: boolean
  audioStats: DrinksAudioStats
  staff: DrinksStaffSnapshot
}

export interface DrinksDebugProbe {
  readonly site: DrinksSiteCandidate
  readonly sim: DrinksSim
  readonly holdSession: DrinkHoldSession
  readonly staff: DrinksStaffProbe
  getState(): DrinksProbeState
  getFrameContract(): DrinksFrameContract
  getMountSlots(): DrinksMountSlots
  teleportToShop(): Promise<boolean>
  openOrder(drinkId?: string): boolean
  closeOrder(): void
  getInteractCandidate(): DrinksInteractCandidate | null
  interact(): boolean
  stowHeldDrink(): boolean
  getObstacleVolumeSpec(): ObstacleVolumeSpec
  getNpcFacingProbes(): DrinksNpcFacingProbe[]
  getVisibleNpcBubbles(): BubbleVisibleInfo[]
  collectReady(): CollectPlayerOrderResult | null
  setPlayerStaffMode(onDuty: boolean): void
  isPlayerStaffMode(): boolean
  sip(): DrinkSipResult
  discard(): boolean
  fastForward(seconds: number): DrinksProbeState
  /** IDOK-314：`ShopWorkZonesInput` 兼容工位区（只读，JSON 可序列化）。 */
  getWorkZones(): DrinksShopBuildResult['workZones']
  /** IDOK-314：6 工位 + 设备矩阵吧台契约（只读，JSON 可序列化）。 */
  getBarStationContract(): DrinksShopBuildResult['barStationContract']
}

export interface DrinksShopHandle {
  readonly site: DrinksSiteCandidate
  readonly rootGroup: THREE.Group
  readonly slots: DrinksMountSlots
  readonly sim: DrinksSim
  readonly shop: DrinksShopBuildResult
  readonly npc: DrinksNpcRenderer
  readonly audio: DrinksAudioController
  readonly holdSession: DrinkHoldSession
  readonly indoorView: DrinksIndoorViewController
  readonly orderPanel: DrinksOrderPanelController | null
  readonly pickupHud: DrinksPickupHudController | null
  readonly holdHud: DrinkHoldHudController | null
  readonly staff: DrinksStaffController
  step(dtSec: number): void
  fastForward(seconds: number): void
  isVisualActive(): boolean
  isDisposed(): boolean
  getFrameContract(): DrinksFrameContract
  getMountSlots(): DrinksMountSlots
  registerObstacleContributor(id: string, contribution: DrinksObstacleContribution): void
  unregisterObstacleContributor(id: string): void
  getInteractCandidate(): DrinksInteractCandidate | null
  interact(): boolean
  stowHeldDrink(): boolean
  setPlayerStaffMode(onDuty: boolean): void
  isPlayerStaffMode(): boolean
  getObstacleVolumeSpec(): ObstacleVolumeSpec
  getProbe(): DrinksDebugProbe
  dispose(): void
}

function isPlayerOrderInSim(sim: DrinksSim, orderId: string | undefined): boolean {
  if (!orderId) return false
  return sim.getOrder(orderId)?.source === 'player'
}

function isCupAttachedToWalker(walker: DrinksWalkerLike | null | undefined): boolean {
  const anchor = walker?.handAnchor?.()
  if (!anchor) return false
  return anchor.children.some(child => child.name === 'drinks-held-cup')
}

function createFallbackViewModeAdapter(): DrinksViewModeAdapter {
  let pref: DrinksViewMode = 'third'
  let indoorOwner: string | null = null
  let manualOverride = false
  return {
    isFirstPerson: () => (indoorOwner && !manualOverride ? true : pref === 'first'),
    setViewMode(mode: DrinksViewMode) {
      pref = mode
      if (indoorOwner) manualOverride = true
    },
    enterIndoorFirstPerson(ownerId: string) {
      indoorOwner = ownerId
      manualOverride = false
    },
    leaveIndoorFirstPerson(ownerId: string) {
      if (indoorOwner === ownerId) {
        indoorOwner = null
        manualOverride = false
      }
    },
  }
}

/**
 * Mounts the Wangcheng flagship beverage shop under one frozen single-parent root (`rootGroup`):
 * - `rootGroup` is the sole node added to `ctx.scene`, owning `(site.worldX, floorY, site.worldZ)` & `site.worldYaw`.
 * - Four zero-origin local slots (`shop`, `npc`, `staff`, `props`) stay pinned at `(0,0,0)` for 314/315/316 mounting.
 * - Locks `floorY` once from 4m fine terrain (`max + clearance`) with zero hardcoded elevation tables or 83m plinths.
 * - Decouples walkable indoor/step collision volume from LOD visibility and keeps doorway auto-FP layered in memory.
 */
export function mountDrinksShop(ctx: DrinksMountContext): DrinksShopHandle {
  const site = ctx.site ?? resolveDrinksSite(ctx.siteId ?? DEFAULT_DRINKS_SITE_ID)
  const skin = ctx.skin ?? DEFAULT_DRINKS_SKIN
  const lod = createDrinksLodController(ctx.lod ?? DEFAULT_DRINKS_LOD_CONFIG)
  const viewModeAdapter = ctx.viewMode ?? createFallbackViewModeAdapter()

  const readHour = (): number => {
    const h = ctx.getHour?.()
    return typeof h === 'number' && Number.isFinite(h) ? h : 14.5
  }
  const readNight = (): number => {
    const n = ctx.getNightFactor?.()
    return typeof n === 'number' && Number.isFinite(n) ? Math.max(0, Math.min(1, n)) : 0
  }

  let groundY = site.fallbackGroundY
  let groundSnapped = false
  const groundClearanceM = site.id === 'wangcheng_mall' ? 0.12 : 0.06
  const canopyClearWorldY =
    typeof ctx.canopyClearWorldY === 'number' && Number.isFinite(ctx.canopyClearWorldY)
      ? ctx.canopyClearWorldY
      : site.id === 'wangcheng_mall'
        ? DEFAULT_WANGCHENG_CANOPY_WORLD_Y
        : groundY + 4.6

  // Single root parent + 4 zero-origin child slots frozen in Stage 1 (`IDOK-313`)
  const rootGroup = new THREE.Group()
  rootGroup.name = DRINKS_ROOT_NAME
  rootGroup.userData.site = site
  rootGroup.position.set(site.worldX, groundY, site.worldZ)
  rootGroup.rotation.y = site.worldYaw
  rootGroup.updateMatrixWorld(true)

  const shopSlot = new THREE.Group()
  shopSlot.name = 'drinks_slot_shop'
  shopSlot.visible = false
  const npcSlot = new THREE.Group()
  npcSlot.name = 'drinks_slot_npc'
  npcSlot.visible = false
  const staffSlot = new THREE.Group()
  staffSlot.name = 'drinks_slot_staff'
  staffSlot.visible = false
  const propsSlot = new THREE.Group()
  propsSlot.name = 'drinks_slot_props'
  propsSlot.visible = false
  rootGroup.add(shopSlot, npcSlot, staffSlot, propsSlot)

  const slots: DrinksMountSlots = Object.freeze({
    root: rootGroup,
    shop: shopSlot,
    npc: npcSlot,
    staff: staffSlot,
    props: propsSlot,
  })
  ctx.scene.add(rootGroup)

  const clampedClerkCount = Math.max(1, Math.min(5, Math.floor(ctx.clerkCount ?? 5)))
  const clampedMaxCustomers = Math.max(
    1,
    Math.min(MAX_CONCURRENT_CUSTOMERS, Math.floor(ctx.maxCustomers ?? MAX_CONCURRENT_CUSTOMERS)),
  )

  const sim = createDrinksSim({
    menu: DRINKS_MENU,
    anchors: DRINKS_SHOP_ANCHORS,
    seed: ctx.seed ?? `drinks-${site.id}`,
    now: 0,
    hourOf: () => readHour(),
    open24h: ctx.open24h ?? false,
    clerkCount: clampedClerkCount,
    maxCustomers: clampedMaxCustomers,
  })

  const candidateId = site.id === 'zhengyang_208' ? 'poi_zhengyang208' : 'wangcheng_mall'
  const initialMaxFacadeHeightM =
    candidateId === 'wangcheng_mall'
      ? Math.max(DRINKS_SHOP_DOORWAY.heightM + 0.65, canopyClearWorldY - groundY - 0.02)
      : undefined
  // 转角大头招牌坐落基准：宿主雨棚顶面 shop-local Y（地面贴合后经 `seatHeroSign` 重新坐实）
  const hostCanopyTopLocalY = (): number => canopyClearWorldY + DRINKS_HOST_CANOPY_SLAB_M - groundY
  const shop = buildDrinksShopMesh({
    candidate: candidateId,
    layout: sim.getLayout(),
    maxFacadeHeightM: initialMaxFacadeHeightM,
    hostCanopyTopY: candidateId === 'wangcheng_mall' ? hostCanopyTopLocalY() : undefined,
    skin: {
      brandLabel: skin.displayName,
      subLabel: DEFAULT_MASTER_DRINKS_SKIN.signboard.subLabel,
    },
  })
  shop.group.name = DRINKS_VOLUME_ID
  // [F] 交互提示与门头字标 1:1 对齐：王城点位未传自定义皮肤时取门头品牌单点源，否则沿用皮肤短名
  const interactBrandName =
    site.id === 'wangcheng_mall' && !ctx.skin && shop.brand.displayName
      ? shop.brand.displayName
      : skin.shortName || skin.displayName
  shop.group.userData.colliders = shop.colliders
  shop.group.userData.site = site
  shop.group.position.set(0, 0, 0)
  shop.group.rotation.set(0, 0, 0)
  shop.group.visible = false
  shopSlot.add(shop.group)

  function sampleLocalGroundY(lx: number, lz: number): number {
    if (
      lx >= DRINKS_SHOP_INTERIOR.minX &&
      lx <= DRINKS_SHOP_INTERIOR.maxX &&
      lz >= DRINKS_SHOP_INTERIOR.minZ &&
      lz <= DRINKS_SHOP_INTERIOR.maxZ
    ) {
      return 0
    }
    const stepY = sampleEntranceLandingLocalY(lx, lz)
    if (stepY !== null) return stepY
    if (ctx.sampleGroundY) {
      const w = shopLocalToWorld(site, lx, lz)
      const wy = ctx.sampleGroundY(w.x, w.z)
      if (Number.isFinite(wy)) {
        return Math.max(-2.2, Math.min(0.6, wy - groundY))
      }
    }
    return 0
  }

  function classifyLocalZone(lx: number, lz: number): DrinksZoneId {
    if (
      lx >= DRINKS_SHOP_INTERIOR.minX &&
      lx <= DRINKS_SHOP_INTERIOR.maxX &&
      lz >= DRINKS_SHOP_INTERIOR.minZ &&
      lz <= DRINKS_SHOP_INTERIOR.maxZ
    ) {
      return lz < DRINKS_SHOP_ANCHORS.frontCounter.minZ ? 'behind_counter' : 'hall'
    }
    if (
      lx >= DRINKS_SHOP_PATIO.minX &&
      lx <= DRINKS_SHOP_PATIO.maxX &&
      lz > DRINKS_SHOP_PATIO.minZ &&
      lz <= DRINKS_SHOP_PATIO.maxZ
    ) {
      return 'patio'
    }
    return 'outside'
  }

  const npc = createDrinksNpcRenderer({
    scene: ctx.scene,
    parent: npcSlot,
    sim,
    worldOrigin: [0, 0, 0],
    worldYaw: 0,
    sampleGroundY: (lx, lz) => sampleLocalGroundY(lx, lz),
    maxNpcs: Math.min(13, clampedClerkCount + clampedMaxCustomers),
    maxVisibleBadges: 4,
    showBadges: ctx.showNpcBadges ?? true,
    camera: ctx.camera,
  })
  npc.group.name = 'wangcheng_drinks_npcs'
  npc.group.visible = false

  // Register pedestrian crowd thinning + inner clearance zone on host scene (cleared on dispose)
  setCrowdThinningZone(ctx.scene, DRINKS_VOLUME_ID, {
    x: site.worldX,
    z: site.worldZ,
    ...DRINKS_CROWD_THINNING_DEFAULTS,
  })

  const indoorView = createDrinksIndoorViewController({
    site,
    bounds: {
      minX: DRINKS_SHOP_INTERIOR.minX,
      maxX: DRINKS_SHOP_INTERIOR.maxX,
      minZ: DRINKS_SHOP_INTERIOR.minZ,
      doorZ: shop.doorway.z,
    },
    viewMode: viewModeAdapter,
    ownerId: DRINKS_VOLUME_ID,
  })

  const audio = createDrinksAudio()
  const holdSession = new DrinkHoldSession()
  const holdVisual: DrinkHoldVisualAdapter = createDrinkHoldVisual(holdSession)

  const hasDom = typeof document !== 'undefined' && ctx.container !== null
  const uiContainer = hasDom ? (ctx.container ?? document.body) : null

  let orderPanel: DrinksOrderPanelController | null = null
  let pickupHud: DrinksPickupHudController | null = null
  let holdHud: DrinkHoldHudController | null = null

  let firstSipPending = false
  let stowedForRide = false
  let playerStaffMode = false
  let lastDistanceM = Infinity
  let lastNearInteract = false
  let lastSyncedObstacleKey = ''
  let obstacleVersion = 0
  const obstacleContributors = new Map<string, DrinksObstacleContribution>()
  let lastPickupVisible: boolean | null = null
  let lastOrderPanelOpenState: boolean | null = null
  let hudSyncAccum = 0
  let disposed = false
  const camLocalPos = new THREE.Vector3()

  function trySnapGroundY(): boolean {
    if (groundSnapped || !ctx.sampleGroundY) return false
    const samples: number[] = []
    for (const [lx, lz] of GROUND_FOOTPRINT_SAMPLES) {
      const w = shopLocalToWorld(site, lx, lz)
      const y = ctx.sampleGroundY(w.x, w.z)
      if (Number.isFinite(y)) samples.push(y)
    }
    if (!samples.length) return false
    const nextY = Math.max(...samples) + groundClearanceM
    groundY = nextY
    groundSnapped = true
    rootGroup.position.set(site.worldX, groundY, site.worldZ)
    if (candidateId === 'wangcheng_mall') shop.seatHeroSign(hostCanopyTopLocalY())
    rootGroup.updateMatrixWorld(true)
    lastSyncedObstacleKey = ''
    return true
  }

  function getFrameContract(): DrinksFrameContract {
    const safeMaxFacade = Math.min(shop.facadeTopY, Math.max(DRINKS_SHOP_INTERIOR.ceilingHeightM + 0.4, canopyClearWorldY - groundY - 0.02))
    return {
      site,
      floorY: groundY,
      groundSnapped,
      canopyClearWorldY,
      maxFacadeLocalY: Math.round(safeMaxFacade * 1000) / 1000,
      doorway: shop.doorway,
      interior: shop.interiorBounds,
      patio: DRINKS_SHOP_PATIO,
      localToWorld(lx: number, lz: number, ly = 0) {
        const w = shopLocalToWorld(site, lx, lz)
        return { x: w.x, y: groundY + ly, z: w.z }
      },
      worldToLocal(wx: number, wz: number, wy = groundY) {
        const l = worldToShopLocal(site, wx, wz)
        return { x: l.x, y: wy - groundY, z: l.z }
      },
      sampleLocalGroundY,
      classifyLocalZone,
      localToWorldXZ: (lx, lz) => shopLocalToWorld(site, lx, lz),
      worldToLocalXZ: (wx, wz) => worldToShopLocal(site, wx, wz),
    }
  }

  function getObstacleVolumeSpec(): ObstacleVolumeSpec {
    const wallTopY = Math.max(4.2, shop.facadeTopY + 0.1)
    const boxes: ObstacleBox[] = [
      // Walkable interior floor slab (y = 0 top surface, embedded 1.85m into west slope)
      {
        minX: DRINKS_SHOP_INTERIOR.minX - 0.05,
        maxX: DRINKS_SHOP_INTERIOR.maxX + 0.05,
        minZ: DRINKS_SHOP_INTERIOR.minZ - 0.05,
        maxZ: DRINKS_SHOP_INTERIOR.maxZ + 0.02,
        minY: -1.85,
        maxY: 0.0,
        walkable: true,
        label: 'floor:interior',
      },
      // Entrance landing & stepped transition slabs
      ...DRINKS_DOOR_LANDING_STEPS.map(step => ({
        minX: step.minX,
        maxX: step.maxX,
        minZ: step.minZ,
        maxZ: step.maxZ,
        minY: step.bottomY,
        maxY: step.topY,
        walkable: true,
        label: step.id,
      })),
      // Doorway lintel above 2.75m open entrance
      {
        minX: shop.doorway.minX,
        maxX: shop.doorway.maxX,
        minZ: shop.doorway.z - 0.12,
        maxZ: shop.doorway.z + 0.12,
        minY: shop.doorway.heightM,
        maxY: wallTopY,
        label: 'door:lintel',
      },
      // Walls, glazing, counters, tables, storage & decor colliders
      ...shop.colliders.map(c => {
        const isWall = c.label.startsWith('wall:') || c.label.startsWith('facade:')
        return {
          minX: c.minX,
          maxX: c.maxX,
          minZ: c.minZ,
          maxZ: c.maxZ,
          minY: 0,
          maxY: isWall ? wallTopY : 1.85,
          label: c.label,
        }
      }),
    ]

    let gateClosedRequested = false
    let gateOpenRequested = false
    for (const contrib of obstacleContributors.values()) {
      if (contrib.boxes?.length) boxes.push(...contrib.boxes)
      if (contrib.staffGateOpen === true) gateOpenRequested = true
      else if (contrib.staffGateOpen === false) gateClosedRequested = true
    }
    if (gateClosedRequested && !gateOpenRequested) {
      const gate = DRINKS_SHOP_ANCHORS.staffCounterGate
      boxes.push({
        minX: gate.minX,
        maxX: gate.maxX,
        minZ: gate.minZ,
        maxZ: gate.maxZ,
        minY: 0,
        maxY: 1.4,
        label: 'counter:staff-gate',
      })
    }

    return {
      id: DRINKS_VOLUME_ID,
      origin: [site.worldX, groundY, site.worldZ],
      rotationY: site.worldYaw,
      boxes,
      shell: {
        minX: DRINKS_SHOP_INTERIOR.minX + 0.15,
        maxX: DRINKS_SHOP_INTERIOR.maxX - 0.15,
        minZ: DRINKS_SHOP_INTERIOR.minZ + 0.15,
        maxZ: shop.doorway.z,
        minY: -0.5,
        maxY: wallTopY,
        ceilingY: DRINKS_SHOP_INTERIOR.ceilingHeightM,
        doorways: [
          {
            minX: shop.doorway.minX,
            maxX: shop.doorway.maxX,
            minZ: shop.doorway.z - 0.45,
            maxZ: shop.doorway.z + 0.45,
            maxY: shop.doorway.heightM,
            footOnly: true,
            label: 'door:front',
          },
        ],
      },
    }
  }

  function syncObstacleVolumeNow(): void {
    const walker = ctx.getWalker?.()
    if (!walker?.syncObstacleVolume) return
    const obsKey = `${groundY.toFixed(3)}|${site.worldX.toFixed(3)}|${site.worldZ.toFixed(3)}|${site.worldYaw.toFixed(5)}|${obstacleVersion}`
    if (obsKey !== lastSyncedObstacleKey) {
      lastSyncedObstacleKey = obsKey
      walker.syncObstacleVolume(getObstacleVolumeSpec())
    }
  }

  function registerObstacleContributor(id: string, contribution: DrinksObstacleContribution): void {
    if (disposed || !id) return
    obstacleContributors.set(id, contribution)
    obstacleVersion++
    lastSyncedObstacleKey = ''
    syncObstacleVolumeNow()
  }

  function unregisterObstacleContributor(id: string): void {
    if (!obstacleContributors.delete(id)) return
    obstacleVersion++
    lastSyncedObstacleKey = ''
    syncObstacleVolumeNow()
  }

  function performSip(): DrinkSipResult {
    const res = holdSession.sip()
    if (res.ok) {
      notifyCancelSmoke()
      if (firstSipPending) {
        firstSipPending = false
        audio.play('straw_poke')
      }
      audio.playSip()
    } else {
      audio.play('action_reject')
    }
    return res
  }

  function performDiscard(): boolean {
    const ok = holdSession.discard()
    if (ok) {
      firstSipPending = false
      audio.play('cup_drop')
    }
    return ok
  }

  if (uiContainer) {
    orderPanel = mountDrinksOrderPanel({
      sim,
      holdSession,
      wallet: ctx.wallet,
      skin,
      container: uiContainer,
      onOrderPlaced(order, custom) {
        pickupHud?.rememberCustomization(order.id, custom)
        pickupHud?.sync()
        audio.playOrderConfirm()
      },
      onOpenChange() {
        pickupHud?.sync()
      },
    })

    pickupHud = mountDrinksPickupHud({
      sim,
      holdSession,
      skin,
      container: uiContainer,
      onOpenOrder() {
        orderPanel?.open()
      },
      onCollected() {
        firstSipPending = true
        notifyCancelSmoke()
        audio.play('cup_drop')
        orderPanel?.close()
      },
    })
    pickupHud.setVisible(false)

    holdHud = mountDrinkHoldHud({
      container: uiContainer,
      session: holdSession,
      onSip: () => {
        performSip()
      },
      onDiscard: () => {
        performDiscard()
      },
    })
  }

  async function movePlayerToWorkstation(): Promise<boolean> {
    if (disposed) return false
    // 先确保员工门在物理碰撞中打开放行
    registerObstacleContributor('drinks_staff_gate', { staffGateOpen: true })
    const spot = shop.workZones.teaMilkStation
    // 站在备料吧台前安全通道内（z = -2.05），朝向 -Z（后场制杯操作台）
    const targetLocalX = spot.x
    const targetLocalZ = Math.max(-2.45, Math.min(-1.55, spot.z + 0.3))
    const world = shopLocalToWorld(site, targetLocalX, targetLocalZ)
    const facePrepYaw = site.worldYaw
    const walker = ctx.getWalker?.()
    if (walker?.enter) {
      const ok = await walker.enter(world.x, world.z, facePrepYaw, 'drinks-staff-station', true, undefined, undefined, groundY)
      if (ok) {
        updateVisualAndUi(0, true)
      }
      return ok
    }
    if (ctx.walkTo) {
      const ok = await ctx.walkTo(world.x, world.z, facePrepYaw, 'drinks-staff-station')
      if (ok) {
        updateVisualAndUi(0, true)
      }
      return ok
    }
    return true
  }

  const staff = createDrinksStaffController({
    parent: staffSlot,
    workZones: shop.workZones,
    sim,
    audio,
    camera: ctx.camera,
    getHour: readHour,
    sampleLocalGroundY,
    container: uiContainer,
    creditor: ctx.staffCreditor,
    onDutyChange(onDuty) {
      if (onDuty) {
        orderPanel?.close()
        if (pickupHud) {
          lastPickupVisible = false
          pickupHud.setVisible(false)
        }
      }
      setPlayerStaffMode(onDuty)
    },
    onStaffGateOpenChange(open) {
      registerObstacleContributor('drinks_staff_gate', { staffGateOpen: open })
    },
    onEnterWorkstation: movePlayerToWorkstation,
  })
  // 默认顾客不可穿行东侧吧台员工通道门禁；应聘值班后（或仍在吧台后场待离岗时）自动开门放行
  registerObstacleContributor('drinks_staff_gate', { staffGateOpen: false })

  function findReadyPlayerOrder(): OrderSnapshot | null {
    const snap = sim.getSnapshot()
    return snap.orders.find(o => o.source === 'player' && o.status === 'ready_for_pickup') ?? null
  }

  function hasActivePlayerOrder(): boolean {
    const snap = sim.getSnapshot()
    return snap.orders.some(
      o =>
        o.source === 'player' &&
        (o.status === 'queued' || o.status === 'preparing' || o.status === 'ready_for_pickup'),
    )
  }

  function collectReady(): CollectPlayerOrderResult | null {
    const ready = findReadyPlayerOrder()
    if (!ready) return null
    if (pickupHud) {
      return pickupHud.collectOrder(ready.id)
    }
    const res = sim.collectPlayerOrder(ready.id)
    if (res.ok && res.order) {
      const cat = DRINKS_MENU.find(m => m.id === res.order!.itemId)
      if (cat) {
        holdSession.pickup(cat, undefined, res.order.id)
        firstSipPending = true
        notifyCancelSmoke()
        audio.play('cup_drop')
      }
    }
    return res
  }

  function getInteractCandidate(): DrinksInteractCandidate | null {
    if (disposed || !lastNearInteract) return null
    if (orderPanel?.isOpen()) return null
    const staffSnap = staff.getSnapshot()
    if (staffSnap.craftingOpen || staffSnap.settlingOpen) return null
    const walker = ctx.getWalker?.()
    if (walker && walker.vehicle && walker.vehicle !== 'foot') return null
    const ready = findReadyPlayerOrder()
    const staffIntent = staff.getInteractIntent()
    if (staffIntent && (!ready || staffIntent.kind === 'craft')) {
      return {
        shopId: DRINKS_VOLUME_ID,
        brandName: interactBrandName,
        distanceM: lastDistanceM,
        hasReadyOrder: false,
        readyOrderId: null,
        insideShop: indoorView.isInside(),
        actionLabel: staffIntent.label,
      }
    }
    if (staffSnap.onDuty) return null
    return {
      shopId: DRINKS_VOLUME_ID,
      brandName: interactBrandName,
      distanceM: lastDistanceM,
      hasReadyOrder: Boolean(ready),
      readyOrderId: ready?.id ?? null,
      insideShop: indoorView.isInside(),
    }
  }

  function interact(): boolean {
    const cand = getInteractCandidate()
    if (!cand) return false
    if (cand.actionLabel) {
      return staff.interact()
    }
    if (cand.hasReadyOrder) {
      return Boolean(collectReady()?.ok)
    }
    if (!orderPanel) return false
    orderPanel.open()
    return true
  }

  const onSmokeConflict = () => {
    if (disposed) return
    if (holdSession.getSnapshot().active) {
      performDiscard()
    }
  }

  if (typeof window !== 'undefined' && hasDom) {
    window.addEventListener('smoke:slot', onSmokeConflict)
    window.addEventListener('drinks:stow', onSmokeConflict)
  }

  function updateVisualAndUi(dtSec: number, hadEvents: boolean): void {
    const playerPos = ctx.getPlayerPos()
    const focusX = playerPos ? playerPos.x : ctx.camera.position.x
    const focusZ = playerPos ? playerPos.z : ctx.camera.position.z
    const distM = computeDistanceXZ(focusX, focusZ, site.worldX, site.worldZ)
    lastDistanceM = distM

    const walker = ctx.getWalker?.() ?? null
    const doc = typeof document !== 'undefined' ? document : null
    const photoOn = doc?.body?.dataset.photo === 'on'
    const shopOpen = doc?.body?.dataset.shopOpen === '1'
    const homeOpen = Boolean(doc?.body?.hasAttribute?.('data-home'))
    const aboardAttr = Boolean(doc?.body?.hasAttribute?.('data-aboard'))
    const drinksUiOpen = Boolean(orderPanel?.isOpen())

    const snappedNow = !groundSnapped && trySnapGroundY()

    // Decoupled from LOD visibility: always keep walkable floor/wall obstacle volume synced while walker exists
    syncObstacleVolumeNow()

    // Doorway auto first-person: active on foot inside 1F vertical span when not in photo/home/other-shop modal
    const indoorViewEnabled =
      Boolean(playerPos) &&
      (!walker || (walker.active && (!walker.vehicle || walker.vehicle === 'foot'))) &&
      !photoOn &&
      !shopOpen &&
      !homeOpen &&
      !aboardAttr
    indoorView.update(
      playerPos ? { x: playerPos.x, y: playerPos.y, z: playerPos.z } : null,
      indoorViewEnabled,
      groundY,
    )

    const pauseDecision = resolveHeldDrinkPause({
      walkerActive: walker ? walker.active : Boolean(playerPos),
      vehicle: walker?.vehicle ?? null,
      aboardAttr,
      photoOn,
      shopOpen,
      drinksUiOpen,
    })
    stowedForRide = pauseDecision.stowedForRide
    holdSession.setPaused(pauseDecision.paused)
    holdVisual.bindWalker(walker, walker?.figure ?? null)
    const finishedDrinkNow = holdVisual.step(dtSec)
    if (finishedDrinkNow) {
      firstSipPending = false
      audio.play('cup_drop')
    }

    syncPlayerPresence(playerPos, distM, walker)

    const canShowHud = Boolean(playerPos) && !photoOn && !shopOpen && !homeOpen && !stowedForRide
    const playerLocalXZ = playerPos ? worldToShopLocal(site, playerPos.x, playerPos.z) : null
    staff.update({
      dtSec,
      playerLocalX: playerLocalXZ ? playerLocalXZ.x : null,
      playerLocalZ: playerLocalXZ ? playerLocalXZ.z : null,
      distanceM: distM,
      insideShop: indoorView.isInside(),
      figure: walker?.figure ?? null,
      hudAllowed: canShowHud,
    })

    const staffSnap = staff.getSnapshot()
    const lodState = lod.update(distM, hasActivePlayerOrder(), canShowHud)
    lastNearInteract = lodState.nearInteract
    const showPickupHud = lodState.showPickupHud && !staffSnap.onDuty

    if (lodState.shouldCloseOrderPanel && orderPanel?.isOpen()) {
      orderPanel.close()
    }

    const showVisuals = lodState.visualActive
    if (shopSlot.visible !== showVisuals) shopSlot.visible = showVisuals
    if (npcSlot.visible !== showVisuals) npcSlot.visible = showVisuals
    if (staffSlot.visible !== showVisuals) staffSlot.visible = showVisuals
    if (propsSlot.visible !== showVisuals) propsSlot.visible = showVisuals
    if (shop.group.visible !== showVisuals) shop.group.visible = showVisuals
    if (npc.group.visible !== showVisuals) npc.group.visible = showVisuals

    if (showVisuals) {
      const snapDt = lodState.visualEntered || snappedNow ? 0 : dtSec
      const night = readNight()
      shop.step(snapDt, sim.getSnapshot().timeSec, night)
      const camLocalXZ = worldToShopLocal(site, ctx.camera.position.x, ctx.camera.position.z)
      camLocalPos.set(camLocalXZ.x, ctx.camera.position.y - groundY, camLocalXZ.z)
      npc.step(snapDt, camLocalPos)
    }

    if (pickupHud) {
      if (lastPickupVisible !== showPickupHud) {
        lastPickupVisible = showPickupHud
        pickupHud.setVisible(showPickupHud)
      }
      hudSyncAccum += dtSec
      if (showPickupHud && (hadEvents || hudSyncAccum >= 0.5)) {
        hudSyncAccum = 0
        pickupHud.sync()
      }
    }
    if (orderPanel?.isOpen()) {
      const openNow = sim.getSnapshot().isOpen
      if (lastOrderPanelOpenState !== openNow) {
        lastOrderPanelOpenState = openNow
        orderPanel.sync()
      }
    } else {
      lastOrderPanelOpenState = null
    }
  }

  function step(dtSec: number): void {
    if (disposed) return
    const safeDt = Math.min(0.25, Math.max(0, Number.isFinite(dtSec) ? dtSec : 0))
    sim.step(safeDt)
    const events = sim.drainEvents()
    for (const ev of events) {
      const mapped = mapSimEventToSound(ev, lastDistanceM, isPlayerOrderInSim(sim, ev.orderId))
      if (mapped) {
        audio.play(mapped.soundId, { volume: mapped.volume })
      }
    }
    updateVisualAndUi(safeDt, events.length > 0)
  }

  function fastForward(seconds: number): void {
    if (disposed) return
    const dur = Math.max(0, Number.isFinite(seconds) ? seconds : 0)
    if (dur > 0) {
      sim.fastForward(dur)
      sim.drainEvents()
    }
    updateVisualAndUi(0, true)
  }

  function getProbeState(): DrinksProbeState {
    const snap = sim.getSnapshot()
    const walker = ctx.getWalker?.() ?? null
    const playerOrders = snap.orders.filter(o => o.source === 'player')
    const activeOrdersCount = snap.orders.filter(
      o => o.status === 'queued' || o.status === 'preparing' || o.status === 'ready_for_pickup',
    ).length
    const ivState = indoorView.getState()
    const fpNow = viewModeAdapter.isFirstPerson()
    return {
      site,
      disposed,
      visualActive: lod.isVisualActive(),
      nearInteract: lastNearInteract,
      distanceM: Number.isFinite(lastDistanceM) ? Math.round(lastDistanceM * 100) / 100 : Infinity,
      groundY: Math.round(groundY * 1000) / 1000,
      groundSnapped,
      canopyClearWorldY: Math.round(canopyClearWorldY * 1000) / 1000,
      maxFacadeLocalY: Math.round(shop.facadeTopY * 1000) / 1000,
      doorwayWidthM: shop.doorway.widthM,
      rootParentName: rootGroup.name,
      childSlotNames: rootGroup.children.map(ch => ch.name),
      insideShop: ivState.inside,
      viewMode: fpNow ? 'first' : 'third',
      isFirstPerson: fpNow,
      indoorView: ivState,
      simTimeSec: Math.round(snap.timeSec * 100) / 100,
      hour: Math.round(snap.hour * 100) / 100,
      phase: snap.phase,
      isOpen: snap.isOpen,
      playerOnDuty: snap.playerOnDuty,
      metrics: snap.metrics,
      activeOrdersCount,
      playerOrders,
      npcMetrics: npc.getMetrics(),
      shopMetrics: shop.getMetrics(),
      hold: holdSession.getSnapshot(),
      stowedForRide,
      cupAttached: isCupAttachedToWalker(walker),
      orderPanelOpen: Boolean(orderPanel?.isOpen()),
      pickupHudVisible: Boolean(pickupHud && !pickupHud.root.hidden),
      holdHudVisible: Boolean(holdHud && !holdHud.root.hidden),
      audioStats: audio.getStats(),
      staff: staff.getSnapshot(),
    }
  }

  async function teleportToShop(): Promise<boolean> {
    if (disposed || !ctx.walkTo) return false
    // Stand outside doorway on Jiefang East level forecourt facing straight into the 2.80m entrance
    const front = shopLocalToWorld(site, DRINKS_SHOP_DOORWAY.centerX, 5.2)
    const faceShopYaw = site.worldYaw
    const ok = await ctx.walkTo(front.x, front.z, faceShopYaw, 'drinks-shop')
    if (ok) {
      if (!groundSnapped) trySnapGroundY()
      updateVisualAndUi(0, true)
    }
    return ok
  }

  // Initial proximity evaluation so near spawns render on frame 0 and far spawns stay hidden.
  trySnapGroundY()
  updateVisualAndUi(0, true)

  function syncPlayerPresence(
    playerPos: THREE.Vector3 | null,
    distM: number,
    walker: DrinksWalkerLike | null,
  ): void {
    const doc = typeof document !== 'undefined' ? document : null
    const onDutyNow = playerStaffMode || doc?.body?.dataset.drinksStaff === '1'
    sim.setPlayerStaffMode(onDutyNow)
    if (playerPos && distM <= 18 && (!walker || walker.active)) {
      const localP = worldToShopLocal(site, playerPos.x, playerPos.z)
      const worldYaw = walker?.figure?.rotation.y ?? 0
      sim.setPlayerPresence({
        active: true,
        x: localP.x,
        z: localP.z,
        yaw: worldYaw - site.worldYaw,
        onDuty: onDutyNow,
      })
    } else {
      sim.setPlayerPresence(null)
    }
  }

  function setPlayerStaffMode(onDuty: boolean): void {
    if (disposed) return
    playerStaffMode = Boolean(onDuty)
    const playerPos = ctx.getPlayerPos()
    const focusX = playerPos ? playerPos.x : ctx.camera.position.x
    const focusZ = playerPos ? playerPos.z : ctx.camera.position.z
    const distM = computeDistanceXZ(focusX, focusZ, site.worldX, site.worldZ)
    syncPlayerPresence(playerPos, distM, ctx.getWalker?.() ?? null)
  }

  function isPlayerStaffMode(): boolean {
    return sim.isPlayerStaffMode()
  }

  const probe: DrinksDebugProbe = {
    site,
    sim,
    holdSession,
    staff: staff.getProbe(),
    getState: getProbeState,
    getFrameContract,
    getMountSlots: () => slots,
    teleportToShop,
    openOrder(drinkId?: string) {
      if (disposed || !orderPanel) return false
      orderPanel.open(drinkId)
      return true
    },
    closeOrder() {
      orderPanel?.close()
    },
    getInteractCandidate,
    interact,
    stowHeldDrink: performDiscard,
    getObstacleVolumeSpec,
    getNpcFacingProbes: () => npc.getFacingProbes(),
    getVisibleNpcBubbles: () => npc.getVisibleBubbles(),
    collectReady,
    setPlayerStaffMode,
    isPlayerStaffMode,
    sip: performSip,
    discard: performDiscard,
    getWorkZones: () => shop.workZones,
    getBarStationContract: () => shop.barStationContract,
    fastForward(seconds: number) {
      fastForward(seconds)
      return getProbeState()
    },
  }

  return {
    site,
    rootGroup,
    slots,
    sim,
    shop,
    npc,
    audio,
    holdSession,
    indoorView,
    orderPanel,
    pickupHud,
    holdHud,
    staff,
    step,
    fastForward,
    isVisualActive: () => lod.isVisualActive(),
    isDisposed: () => disposed,
    getFrameContract,
    getMountSlots: () => slots,
    registerObstacleContributor,
    unregisterObstacleContributor,
    getInteractCandidate,
    interact,
    stowHeldDrink: performDiscard,
    setPlayerStaffMode,
    isPlayerStaffMode,
    getObstacleVolumeSpec,
    getProbe: () => probe,
    dispose() {
      if (disposed) return
      disposed = true
      if (typeof window !== 'undefined' && hasDom) {
        window.removeEventListener('smoke:slot', onSmokeConflict)
        window.removeEventListener('drinks:stow', onSmokeConflict)
      }
      playerStaffMode = false
      sim.setPlayerStaffMode(false)
      sim.setPlayerPresence(null)
      indoorView.dispose()
      setCrowdThinningZone(ctx.scene, DRINKS_VOLUME_ID, null)
      if (lastSyncedObstacleKey) {
        lastSyncedObstacleKey = ''
        ctx.getWalker?.()?.removeObstacleVolume?.(DRINKS_VOLUME_ID)
      }
      obstacleContributors.clear()
      orderPanel?.dispose()
      pickupHud?.dispose()
      holdHud?.dispose()
      staff.dispose()
      holdVisual.dispose()
      holdSession.discard()
      npc.dispose()
      shop.dispose()
      rootGroup.removeFromParent()
      audio.dispose()
      lod.reset()
      if (typeof document !== 'undefined' && document.body) {
        delete document.body.dataset.drinksUiOpen
        delete document.body.dataset.drinksHold
        delete document.body.dataset.drinksIndoor
        delete document.body.dataset.drinksStaff
        delete document.body.dataset.drinksCraft
        delete document.body.dataset.drinksSettling
      }
    },
  }
}
