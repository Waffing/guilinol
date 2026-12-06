/**
 * Atomic commerce & anti-farm reward engine (`web/src/game/commerce.ts`).
 *
 * Implements the strict 6-step transaction contract from docs/commerce-shops-spec.md §2.3:
 *  1. Synchronous re-entry lock (`inFlightLocks`) -> `IN_FLIGHT`
 *  2. Idempotency replay detection in `economy.txHistoryRing` -> `IDEMPOTENT_REPLAY` (`charged: 0`)
 *  3. Single Source of Truth catalog pricing (`PRICE_MISMATCH` if caller price is stale)
 *  4. Pre-checks: `ALREADY_OWNED`, `SHARED_UPGRADE_FORBIDDEN`, `UPGRADE_CAP_EXCEEDED`, `ALREADY_FULL`
 *  5. Funds check: `INSUFFICIENT_FUNDS` with exact `deficit` (never negative balance)
 *  6. Clone -> Validate -> Persist to `localStorage['glol.save.v1']` FIRST -> Commit memory & emit events
 */

import {noteSettleEvidence} from './economy-sync'
import {
  evaluateSharedEbikeCompEligibility,
  localDayKey,
  SHARED_EBIKE_COMPENSATION_REASON,
  SHARED_EBIKE_COMPENSATION_YUAN,
  type SharedEbikeCompEligibility,
} from '../walk/shared-ebike-logic'
import {AVATAR_KEY, AVATAR_OUTFIT_SLOTS, sanitizeAvatar, type Avatar} from '../../../lib/avatar'
import {
  EBIKE_SERVICE_CATALOG,
  EBIKE_UPGRADES_BY_ID,
  EBIKE_VISUALS_BY_ID,
  defaultOwnedVisualIds,
  expandOwnedVisualIds,
  isEbikeVisualApplied,
  MAX_SAFE_MONEY,
  OUTFIT_ITEMS_BY_ID,
  OUTFIT_PRESETS_BY_ID,
  PERSONAL_EBIKE_MODELS,
  calcFullServiceCost,
  clampPersonalUpgrades,
  createDefaultVisualForModel,
  isPersonalEbikeModelId,
  resolvePersonalEbikeProfile,
  type EquippedOutfit,
  type OutfitSlot,
  type PersistedEbikeUpgrades,
} from './catalog'
import {
  TX_HISTORY_RING_LIMIT,
  cloneSave,
  getActiveSaveSnapshot,
  mirrorOwnedModels,
  persistSaveSync,
  scheduleThrottledSave,
  syncLegacyStamps,
  type LedgerTxRecord,
  type LocalSaveV1,
} from './save'
import {
  _commitPersistedSlice as commitSliceRaw,
  emit,
  getState,
  type OwnedPersonalEbike,
} from './state'
import {withOwner} from '../state-owner'
import {
  EBIKE_UPGRADE_MAX_KMH,
} from '../walk/tuning'
import {TITLE_BY_ID} from '../achievements/titles'

import {rules} from '../smoke/data'

// IDOK-929：钱包、衣柜、车库等存档状态归 wallet（commerce.ts + save.ts）；别的模块调本文件导出的命令。
const _commitPersistedSlice = (patch: Parameters<typeof commitSliceRaw>[0]) => withOwner('wallet', () => commitSliceRaw(patch))
import {RECENT_ACTION_LIMIT} from '../fishing/limits'
import {queueCommand} from '../helicopter/queue'
import {fareForTour} from '../../../lib/helicopter-clock'

export async function confirmHelicopterTicket(ticket:string,seat="1"){
  const state=await queueCommand('confirm',{ticket,seat});if(state.code==='OK')window.dispatchEvent(new Event('glol:save-written'));return state
}

export type CatalogItemType =
  | 'helicopter_tour'
  | 'cigarette_pack'
  | 'outfit_item'
  | 'outfit_preset'
  | 'ebike_model'
  | 'ebike_upgrade'
  | 'ebike_visual'
  | 'ebike_service'
  | 'title'

export interface PurchaseRequest {
  shopId: string
  itemType: CatalogItemType
  itemId: string
  targetVehicleId?: string
  expectedPrice: number
  idempotencyKey: string
}

export type PurchaseErrorCode =
  | 'IN_FLIGHT'
  | 'IDEMPOTENT_REPLAY'
  | 'INVALID_ITEM'
  | 'PRICE_MISMATCH'
  | 'ALREADY_OWNED'
  | 'ALREADY_FULL'
  | 'INSUFFICIENT_FUNDS'
  | 'VEHICLE_NOT_FOUND'
  | 'SHARED_UPGRADE_FORBIDDEN'
  | 'UPGRADE_CAP_EXCEEDED'
  | 'TITLE_LOCKED'
  | 'PERSIST_FAILED'

export interface PurchaseResult {
  ok: boolean
  code: 'OK' | PurchaseErrorCode
  charged: number
  balanceAfter: number
  txId?: string
  createdVehicleId?: string
  deficit?: number
  expectedPrice?: number
}

export interface RewardRequest {
  source: 'mission_delivery' | 'mission_errand' | 'mission_taxi' | 'mission_race' | 'spot_bounty' | 'mission_first_clear' | 'achievement'
  refId: string
  amount: number
  firstClearOnly?: boolean
  idempotencyKey: string
}

export interface RewardResult {
  ok: boolean
  code: 'OK' | 'ALREADY_CLAIMED' | 'IDEMPOTENT_REPLAY' | 'INVALID_AMOUNT' | 'PERSIST_FAILED'
  credited: number
  balanceAfter: number
  txId?: string
}

export interface FineRequest {
  amount: number
  reason: string
  idempotencyKey: string
}

export interface FineResult {
  ok: boolean
  code: 'OK' | 'IDEMPOTENT_REPLAY' | 'INVALID_AMOUNT' | 'PERSIST_FAILED'
  charged: number
  balanceAfter: number
  txId?: string
}

const inFlightLocks = new Set<string>()
export function fishingTransaction(key:string,ref:string,change:(block:LocalSaveV1['fishing'])=>number|string){
  const lock='fishing', base=getActiveSaveSnapshot()
  if(inFlightLocks.has(lock))return {ok:false,code:'IN_FLIGHT'}
  if(!key||base.fishing.recentActions.includes(key)||findIdempotentTx(base,key))return {ok:false,code:'IDEMPOTENT_REPLAY'}
  inFlightLocks.add(lock)
  try{
    const next=cloneSave(base),delta=change(next.fishing)
    if(typeof delta==='string')return {ok:false,code:delta}
    if(!Number.isSafeInteger(delta)||base.money+delta>MAX_SAFE_MONEY)return {ok:false,code:'INVALID_AMOUNT'}
    if(base.money+delta<0)return {ok:false,code:'INSUFFICIENT_FUNDS'}
    next.money+=delta;const at=Date.now(),txId=nextTxId(at);next.updatedAt=at
    if(delta!==0)appendTx(next,{txId,at,idempotencyKey:key,kind:delta>0?'reward':'purchase',refId:`fishing:${ref}`,delta,balanceAfter:next.money})
    else next.fishing.recentActions=[...next.fishing.recentActions,key].slice(-RECENT_ACTION_LIMIT)
    if(!persistSaveSync(next))return {ok:false,code:'PERSIST_FAILED'}
    if(delta){_commitPersistedSlice({money:next.money,bumpWalletSeq:true});emit({type:'money:change',delta,balance:next.money,reason:'fishing',txId})}
    return {ok:true,code:'OK',delta}
  }finally{inFlightLocks.delete(lock)}
}
/** 牌局结算：战绩与金币一次落盘，key 用 roundId 防重复结算。 */
export function cardsTransaction(key: string, ref: string, change: (block: LocalSaveV1['cards']) => number | string) {
  const lock = 'cards', base = getActiveSaveSnapshot()
  if (inFlightLocks.has(lock)) return {ok: false, code: 'IN_FLIGHT', delta: 0}
  if (!key || base.cards.recentActions.includes(key) || findIdempotentTx(base, key)) {
    return {ok: false, code: 'IDEMPOTENT_REPLAY', delta: 0}
  }
  inFlightLocks.add(lock)
  try {
    const next = cloneSave(base)
    const delta = change(next.cards)
    if (typeof delta === 'string') return {ok: false, code: delta, delta: 0}
    if (!Number.isSafeInteger(delta) || base.money + delta > MAX_SAFE_MONEY) return {ok: false, code: 'INVALID_AMOUNT', delta: 0}
    if (base.money + delta < 0) return {ok: false, code: 'INSUFFICIENT_FUNDS', delta: 0}
    next.money += delta
    const at = Date.now(), txId = nextTxId(at)
    next.updatedAt = at
    if (delta !== 0) {
      appendTx(next, {txId, at, idempotencyKey: key, kind: delta > 0 ? 'reward' : 'purchase', refId: `cards:${ref}`, delta, balanceAfter: next.money})
    } else {
      next.cards.recentActions = [...next.cards.recentActions, key].slice(-RECENT_ACTION_LIMIT)
    }
    if (!persistSaveSync(next)) return {ok: false, code: 'PERSIST_FAILED', delta: 0}
    if (delta) {
      _commitPersistedSlice({money: next.money, bumpWalletSeq: true})
      emit({type: 'money:change', delta, balance: next.money, reason: 'cards', txId})
    }
    return {ok: true, code: 'OK', delta}
  } finally {
    inFlightLocks.delete(lock)
  }
}

let txCounter = 0

function nextTxId(nowMs: number): string {
  txCounter = (txCounter + 1) % 100_000
  return `tx_${nowMs}_${String(txCounter).padStart(5, '0')}`
}

function appendTx(save: LocalSaveV1, tx: LedgerTxRecord): void {
  save.economy.txHistoryRing.push(tx)
  if (save.economy.txHistoryRing.length > TX_HISTORY_RING_LIMIT) {
    save.economy.txHistoryRing = save.economy.txHistoryRing.slice(-TX_HISTORY_RING_LIMIT)
  }
}

function findIdempotentTx(save: Readonly<LocalSaveV1>, idempotencyKey: string): LedgerTxRecord | undefined {
  if (!idempotencyKey) return undefined
  return save.economy.txHistoryRing.find(tx => tx.idempotencyKey === idempotencyKey)
}

function isSharedVehicleId(vehicleId?: string): boolean {
  if (!vehicleId) return false
  return (
    vehicleId === 'shared' ||
    vehicleId.startsWith('shared:') ||
    vehicleId.startsWith('shared_') ||
    vehicleId.startsWith('test-ride:')
  )
}

/**
 * Helper for tests to simulate concurrent in-flight lock contention cleanly.
 */
export function _withInFlightLockForTest<T>(lockKey: string, fn: () => T): T {
  inFlightLocks.add(lockKey)
  try {
    return fn()
  } finally {
    inFlightLocks.delete(lockKey)
  }
}

/**
 * Resolves the authoritative price for a catalog item (returns null if invalid).
 */
export function quotePurchasePrice(
  itemType: CatalogItemType,
  itemId: string,
  targetVehicleId?: string,
  save: Readonly<LocalSaveV1> = getActiveSaveSnapshot(),
): number | null {
  switch (itemType) {
    case 'helicopter_tour': return itemId === 'ticket' ? fareForTour(save.economy.helicopterTours) : null
    case 'cigarette_pack': return rules.brands.find(b => b.id === itemId)?.price ?? null
    case 'outfit_item':
      return OUTFIT_ITEMS_BY_ID[itemId]?.price ?? null
    case 'outfit_preset':
      return OUTFIT_PRESETS_BY_ID[itemId]?.price ?? null
    case 'ebike_model':
      return isPersonalEbikeModelId(itemId) ? PERSONAL_EBIKE_MODELS[itemId].price : null
    case 'ebike_upgrade':
      return EBIKE_UPGRADES_BY_ID[itemId]?.price ?? null
    case 'ebike_visual':
      return EBIKE_VISUALS_BY_ID[itemId]?.price ?? null
    case 'ebike_service': {
      const service = EBIKE_SERVICE_CATALOG[itemId as keyof typeof EBIKE_SERVICE_CATALOG]
      if (!service) return null
      if (service.fixedPrice !== undefined) return service.fixedPrice
      const v = targetVehicleId ? save.garage.vehicles[targetVehicleId] : undefined
      if (!v) return null
      return calcFullServiceCost(v.batteryPct, v.durabilityPct)
    }
    case 'title': {
      const def = TITLE_BY_ID.get(itemId)
      return def?.kind === 'purchase' ? def.price ?? null : null
    }
    default:
      return null
  }
}

export function executePurchase(req: PurchaseRequest): PurchaseResult {
  const currentBalance = getState().money
  if (!req || !req.idempotencyKey || typeof req.idempotencyKey !== 'string') {
    return {ok: false, code: 'INVALID_ITEM', charged: 0, balanceAfter: currentBalance}
  }

  const lockKey = `${req.itemType}:${req.itemId}:${req.targetVehicleId ?? ''}`
  // Step 1: Synchronous re-entry lock
  if (inFlightLocks.has(lockKey)) {
    return {ok: false, code: 'IN_FLIGHT', charged: 0, balanceAfter: currentBalance}
  }
  inFlightLocks.add(lockKey)

  try {
    const baseSave = getActiveSaveSnapshot()
    const nowMs = Date.now()

    // Step 2: Idempotency replay interception
    const replayed = findIdempotentTx(baseSave, req.idempotencyKey)
    if (replayed) {
      return {
        ok: true,
        code: 'IDEMPOTENT_REPLAY',
        charged: 0,
        balanceAfter: baseSave.money,
        txId: replayed.txId,
      }
    }

    // Step 3 & 4: Validate item, ownership, shared-vehicle restriction, caps, and SSOT pricing
    const nextSave = cloneSave(baseSave)
    let realPrice: number | null = null
    let createdVehicleId: string | undefined
    let postCommitEvents: (() => void)[] = []

    if (req.itemType === 'helicopter_tour') {
      return {ok:false,code:'INVALID_ITEM',charged:0,balanceAfter:currentBalance}
    } else if (req.itemType === 'cigarette_pack') {
      realPrice = quotePurchasePrice(req.itemType, req.itemId)
      if (nextSave.packs.length >= 3) return {ok:false,code:'ALREADY_FULL',charged:0,balanceAfter:baseSave.money}
      nextSave.packs.push({brand:req.itemId, remaining:20, opened:false})
    } else if (req.itemType === 'outfit_item') {
      const def = OUTFIT_ITEMS_BY_ID[req.itemId]
      if (!def) return {ok: false, code: 'INVALID_ITEM', charged: 0, balanceAfter: baseSave.money}
      if (baseSave.wardrobe.ownedItemIds.includes(def.id)) {
        return {ok: true, code: 'ALREADY_OWNED', charged: 0, balanceAfter: baseSave.money}
      }
      realPrice = def.price
      nextSave.wardrobe.ownedItemIds.push(def.id)
      nextSave.wardrobe.equipped[def.slot] = def.id
      const mirroredAvatar = syncAvatarOutfitInSave(nextSave)
      postCommitEvents.push(() => {
        emit({type: 'outfit:equip', equipped: {...nextSave.wardrobe.equipped}})
        broadcastAvatarOutfitChange(mirroredAvatar)
      })
    } else if (req.itemType === 'outfit_preset') {
      const preset = OUTFIT_PRESETS_BY_ID[req.itemId]
      if (!preset) return {ok: false, code: 'INVALID_ITEM', charged: 0, balanceAfter: baseSave.money}
      const allPiecesOwned = Object.values(preset.items).every(id => baseSave.wardrobe.ownedItemIds.includes(id))
      if (baseSave.wardrobe.ownedPresetIds.includes(preset.id) || allPiecesOwned) {
        return {ok: true, code: 'ALREADY_OWNED', charged: 0, balanceAfter: baseSave.money}
      }
      realPrice = preset.price
      if (!nextSave.wardrobe.ownedPresetIds.includes(preset.id)) {
        nextSave.wardrobe.ownedPresetIds.push(preset.id)
      }
      for (const [slot, itemId] of Object.entries(preset.items) as [OutfitSlot, string][]) {
        if (!nextSave.wardrobe.ownedItemIds.includes(itemId)) {
          nextSave.wardrobe.ownedItemIds.push(itemId)
        }
        nextSave.wardrobe.equipped[slot] = itemId
      }
      const mirroredAvatar = syncAvatarOutfitInSave(nextSave)
      postCommitEvents.push(() => {
        emit({type: 'outfit:equip', equipped: {...nextSave.wardrobe.equipped}})
        broadcastAvatarOutfitChange(mirroredAvatar)
      })
    } else if (req.itemType === 'ebike_model') {
      if (!isPersonalEbikeModelId(req.itemId)) {
        return {ok: false, code: 'INVALID_ITEM', charged: 0, balanceAfter: baseSave.money}
      }
      const existingModel = Object.values(baseSave.garage.vehicles).find(v => v.modelId === req.itemId)
      if (existingModel) {
        return {
          ok: true,
          code: 'ALREADY_OWNED',
          charged: 0,
          balanceAfter: baseSave.money,
          createdVehicleId: existingModel.id,
        }
      }
      const model = PERSONAL_EBIKE_MODELS[req.itemId]
      realPrice = model.price
      const vehicleId = `ebike_${nowMs}_${Math.random().toString(36).slice(2, 6)}`
      const ownedBike: OwnedPersonalEbike = {
        id: vehicleId,
        modelId: model.modelId,
        purchasedAt: nowMs,
        batteryPct: 100,
        durabilityPct: 100,
        odometerKm: 0,
        upgrades: clampPersonalUpgrades(model.modelId, null),
        visual: createDefaultVisualForModel(model.modelId),
        ownedVisualIds: defaultOwnedVisualIds(model.modelId),
      }
      nextSave.garage.vehicles[vehicleId] = ownedBike
      nextSave.garage.activeVehicleId = vehicleId
      nextSave.owned = mirrorOwnedModels(nextSave.garage.vehicles, nextSave.owned)
      createdVehicleId = vehicleId
      postCommitEvents.push(() => emit({type: 'garage:select', vehicleId}))
    } else if (req.itemType === 'ebike_upgrade') {
      if (isSharedVehicleId(req.targetVehicleId)) {
        return {ok: false, code: 'SHARED_UPGRADE_FORBIDDEN', charged: 0, balanceAfter: baseSave.money}
      }
      const upg = EBIKE_UPGRADES_BY_ID[req.itemId]
      if (!upg) return {ok: false, code: 'INVALID_ITEM', charged: 0, balanceAfter: baseSave.money}
      if (!req.targetVehicleId || !nextSave.garage.vehicles[req.targetVehicleId]) {
        return {ok: false, code: 'VEHICLE_NOT_FOUND', charged: 0, balanceAfter: baseSave.money}
      }
      const vehicle = nextSave.garage.vehicles[req.targetVehicleId]
      const modelDef = PERSONAL_EBIKE_MODELS[vehicle.modelId]
      const field: keyof PersistedEbikeUpgrades =
        upg.kind === 'motor' ? 'motorLevel' : upg.kind === 'controller' ? 'controllerLevel' : 'batteryLevel'
      if (upg.level > modelDef.maxUpgrades[field]) {
        return {ok: false, code: 'UPGRADE_CAP_EXCEEDED', charged: 0, balanceAfter: baseSave.money}
      }
      if (vehicle.upgrades[field] >= upg.level) {
        return {ok: true, code: 'ALREADY_OWNED', charged: 0, balanceAfter: baseSave.money}
      }
      const candidateUpgrades: PersistedEbikeUpgrades = {...vehicle.upgrades, [field]: upg.level}
      const resolved = resolvePersonalEbikeProfile(vehicle.modelId, candidateUpgrades)
      if (resolved.tierMaxKmh > EBIKE_UPGRADE_MAX_KMH) {
        return {ok: false, code: 'UPGRADE_CAP_EXCEEDED', charged: 0, balanceAfter: baseSave.money}
      }
      realPrice = upg.price
      vehicle.upgrades = candidateUpgrades
      postCommitEvents.push(() =>
        emit({type: 'garage:mod', vehicleId: vehicle.id, upgrades: {...vehicle.upgrades}, visual: {...vehicle.visual}}),
      )
    } else if (req.itemType === 'ebike_visual') {
      if (isSharedVehicleId(req.targetVehicleId)) {
        return {ok: false, code: 'SHARED_UPGRADE_FORBIDDEN', charged: 0, balanceAfter: baseSave.money}
      }
      const vis = EBIKE_VISUALS_BY_ID[req.itemId]
      if (!vis) return {ok: false, code: 'INVALID_ITEM', charged: 0, balanceAfter: baseSave.money}
      if (!req.targetVehicleId || !nextSave.garage.vehicles[req.targetVehicleId]) {
        return {ok: false, code: 'VEHICLE_NOT_FOUND', charged: 0, balanceAfter: baseSave.money}
      }
      const vehicle = nextSave.garage.vehicles[req.targetVehicleId]
      const modelDef = PERSONAL_EBIKE_MODELS[vehicle.modelId]
      if (!modelDef.allowedVisuals.includes(vis.slotKey)) {
        return {ok: false, code: 'UPGRADE_CAP_EXCEEDED', charged: 0, balanceAfter: baseSave.money}
      }
      // IDOK-1115：「已拥有」按这辆车的购买记录判定，不看当前外观。已买过的再点只是免费装上。
      if (vehicle.ownedVisualIds.includes(vis.id)) {
        if (!isEbikeVisualApplied(vehicle.visual, vis.id)) {
          vehicle.visual = {...vehicle.visual, ...vis.patch}
          nextSave.updatedAt = nowMs
          if (!persistSaveSync(nextSave)) {
            return {ok: false, code: 'PERSIST_FAILED', charged: 0, balanceAfter: baseSave.money}
          }
          _commitPersistedSlice({
            garage: {activeVehicleId: nextSave.garage.activeVehicleId, vehicles: nextSave.garage.vehicles},
          })
          emit({type: 'garage:mod', vehicleId: vehicle.id, upgrades: {...vehicle.upgrades}, visual: {...vehicle.visual}})
        }
        return {ok: true, code: 'ALREADY_OWNED', charged: 0, balanceAfter: baseSave.money}
      }
      realPrice = vis.price
      vehicle.visual = {...vehicle.visual, ...vis.patch}
      vehicle.ownedVisualIds = expandOwnedVisualIds(vehicle.modelId, [...vehicle.ownedVisualIds, vis.id])
      postCommitEvents.push(() =>
        emit({type: 'garage:mod', vehicleId: vehicle.id, upgrades: {...vehicle.upgrades}, visual: {...vehicle.visual}}),
      )
    } else if (req.itemType === 'ebike_service') {
      if (isSharedVehicleId(req.targetVehicleId)) {
        return {ok: false, code: 'SHARED_UPGRADE_FORBIDDEN', charged: 0, balanceAfter: baseSave.money}
      }
      const service = EBIKE_SERVICE_CATALOG[req.itemId as keyof typeof EBIKE_SERVICE_CATALOG]
      if (!service) return {ok: false, code: 'INVALID_ITEM', charged: 0, balanceAfter: baseSave.money}
      if (!req.targetVehicleId || !nextSave.garage.vehicles[req.targetVehicleId]) {
        return {ok: false, code: 'VEHICLE_NOT_FOUND', charged: 0, balanceAfter: baseSave.money}
      }
      const vehicle = nextSave.garage.vehicles[req.targetVehicleId]
      if (service.id === 'slow_charge') {
        if (vehicle.batteryPct >= 80) {
          return {ok: true, code: 'ALREADY_FULL', charged: 0, balanceAfter: baseSave.money}
        }
        realPrice = 0
        vehicle.batteryPct = 80
      } else if (service.id === 'fast_charge') {
        if (vehicle.batteryPct >= 100) {
          return {ok: true, code: 'ALREADY_FULL', charged: 0, balanceAfter: baseSave.money}
        }
        realPrice = service.fixedPrice ?? 20
        vehicle.batteryPct = 100
      } else if (service.id === 'full_repair') {
        if (vehicle.durabilityPct >= 100) {
          return {ok: true, code: 'ALREADY_FULL', charged: 0, balanceAfter: baseSave.money}
        }
        realPrice = service.fixedPrice ?? 80
        vehicle.durabilityPct = 100
      } else {
        if (vehicle.batteryPct >= 100 && vehicle.durabilityPct >= 100) {
          return {ok: true, code: 'ALREADY_FULL', charged: 0, balanceAfter: baseSave.money}
        }
        realPrice = calcFullServiceCost(vehicle.batteryPct, vehicle.durabilityPct)
        vehicle.batteryPct = 100
        vehicle.durabilityPct = 100
      }
      const chargedCost = realPrice
      postCommitEvents.push(() =>
        emit({
          type: 'garage:service',
          vehicleId: vehicle.id,
          batteryPct: vehicle.batteryPct,
          durabilityPct: vehicle.durabilityPct,
          cost: chargedCost,
        }),
      )
    } else if (req.itemType === 'title') {
      // 成就面板的购买型称号：定价以称号目录为 SSOT，门槛（成就点/达成数）由引擎侧判定，
      // 这里只挡重复购买与非法商品；真实余额扣减、落盘、事件走下面的统一六步流程。
      const def = TITLE_BY_ID.get(req.itemId)
      if (!def || def.kind !== 'purchase' || !Number.isSafeInteger(def.price ?? NaN)) {
        return {ok: false, code: 'INVALID_ITEM', charged: 0, balanceAfter: baseSave.money}
      }
      if ((baseSave.achievements.titles ?? []).includes(req.itemId)) {
        return {ok: true, code: 'ALREADY_OWNED', charged: 0, balanceAfter: baseSave.money}
      }
      realPrice = def.price ?? null
    } else {
      return {ok: false, code: 'INVALID_ITEM', charged: 0, balanceAfter: baseSave.money}
    }

    if (realPrice === null || !Number.isSafeInteger(realPrice) || realPrice < 0) {
      return {ok: false, code: 'INVALID_ITEM', charged: 0, balanceAfter: baseSave.money}
    }
    if (!Number.isSafeInteger(req.expectedPrice) || req.expectedPrice !== realPrice) {
      return {
        ok: false,
        code: 'PRICE_MISMATCH',
        charged: 0,
        balanceAfter: baseSave.money,
        expectedPrice: realPrice,
      }
    }

    // Step 5: Funds check (strictly prevents negative balance)
    if (baseSave.money < realPrice) {
      return {
        ok: false,
        code: 'INSUFFICIENT_FUNDS',
        charged: 0,
        balanceAfter: baseSave.money,
        deficit: realPrice - baseSave.money,
      }
    }

    // Step 6: Clone -> Validate -> Persist FIRST -> Commit memory & emit
    const balanceAfter = baseSave.money - realPrice
    const txId = nextTxId(nowMs)
    nextSave.money = balanceAfter
    nextSave.updatedAt = nowMs
    appendTx(nextSave, {
      txId,
      idempotencyKey: req.idempotencyKey,
      kind: req.itemType === 'ebike_service' ? 'service' : 'purchase',
      delta: -realPrice,
      balanceAfter,
      refId: `${req.itemType}:${req.itemId}`,
      at: nowMs,
    })

    if (!persistSaveSync(nextSave)) {
      return {ok: false, code: 'PERSIST_FAILED', charged: 0, balanceAfter: baseSave.money}
    }

    _commitPersistedSlice({
      money: nextSave.money,
      wardrobe: nextSave.wardrobe,
      garage: {
        activeVehicleId: nextSave.garage.activeVehicleId,
        vehicles: nextSave.garage.vehicles,
      },
      bumpWalletSeq: true,
    })

    emit({
      type: 'money:change',
      delta: -realPrice,
      balance: balanceAfter,
      reason: `${req.shopId}:${req.itemType}:${req.itemId}`,
      txId,
    })
    emit({
      type: 'shop:buy',
      shopId: req.shopId,
      itemType: req.itemType,
      itemId: req.itemId,
      price: realPrice,
      txId,
    })
    for (const fire of postCommitEvents) fire()

    return {
      ok: true,
      code: 'OK',
      charged: realPrice,
      balanceAfter,
      txId,
      ...(createdVehicleId ? {createdVehicleId} : {}),
    }
  } finally {
    inFlightLocks.delete(lockKey)
  }
}

/**
 * 钱包命令：自带扣费流程的模块（公交、奶茶、出租）在写盘成功后，用它把新余额提交到内存状态。
 * 余额的唯一写入口仍在钱包；调用方负责先 persistSaveSync 再调用。
 */
export function commitWalletBalance(money: number): void {
  _commitPersistedSlice({money, bumpWalletSeq: true})
}

/** 钱包命令：换装同步写盘后把衣柜提交到内存状态。 */
export function commitWardrobeSlice(wardrobe: LocalSaveV1['wardrobe']): void {
  _commitPersistedSlice({wardrobe})
}

/**
 * Atomic anti-farm reward credit (used by missions, errands, and viewpoint first-check-in bounties).
 */
export function creditReward(req: RewardRequest): RewardResult {
  const baseSave = getActiveSaveSnapshot()
  if (
    !req ||
    !req.idempotencyKey ||
    !req.refId ||
    typeof req.amount !== 'number' ||
    !Number.isSafeInteger(req.amount) ||
    req.amount <= 0
  ) {
    return {ok: false, code: 'INVALID_AMOUNT', credited: 0, balanceAfter: baseSave.money}
  }

  const replayed = findIdempotentTx(baseSave, req.idempotencyKey)
  if (replayed) {
    return {
      ok: true,
      code: 'IDEMPOTENT_REPLAY',
      credited: 0,
      balanceAfter: baseSave.money,
      txId: replayed.txId,
    }
  }

  if (req.source === 'spot_bounty' && baseSave.economy.claimedSpotBounties.includes(req.refId)) {
    return {ok: false, code: 'ALREADY_CLAIMED', credited: 0, balanceAfter: baseSave.money}
  }
  if ((req.source === 'mission_first_clear' || req.firstClearOnly) && baseSave.economy.claimedMissionFirstClear.includes(req.refId)) {
    return {ok: false, code: 'ALREADY_CLAIMED', credited: 0, balanceAfter: baseSave.money}
  }

  const nowMs = Date.now()
  const nextSave = cloneSave(baseSave)
  const balanceAfter = Math.min(MAX_SAFE_MONEY, baseSave.money + req.amount)
  const credited = balanceAfter - baseSave.money
  const txId = nextTxId(nowMs)

  nextSave.money = balanceAfter
  nextSave.updatedAt = nowMs

  if (req.source === 'spot_bounty') {
    if (!nextSave.spotsFound.includes(req.refId)) nextSave.spotsFound.push(req.refId)
    if (!nextSave.economy.claimedSpotBounties.includes(req.refId)) {
      nextSave.economy.claimedSpotBounties.push(req.refId)
    }
  } else if (req.source === 'achievement') {
    // 成就奖励只发钱：不写任务/观景点账本，避免污染 missionsDone、completedMissionCounts 等统计。
    // 领取标记存在 achievements.claimed 里，由成就引擎自己持久化。
  } else {
    if (!nextSave.missionsDone.includes(req.refId)) nextSave.missionsDone.push(req.refId)
    if (req.source === 'mission_first_clear' || req.firstClearOnly) {
      if (!nextSave.economy.claimedMissionFirstClear.includes(req.refId)) {
        nextSave.economy.claimedMissionFirstClear.push(req.refId)
      }
    }
    const prevCount = nextSave.economy.completedMissionCounts[req.refId] ?? 0
    nextSave.economy.completedMissionCounts[req.refId] = prevCount + 1
    nextSave.economy.missionHistory[req.refId] = {count: prevCount + 1, lastAt: nowMs}
  }

  appendTx(nextSave, {
    txId,
    idempotencyKey: req.idempotencyKey,
    kind: 'reward',
    delta: credited,
    balanceAfter,
    refId: `${req.source}:${req.refId}`,
    at: nowMs,
  })

  if (!persistSaveSync(nextSave)) {
    return {ok: false, code: 'PERSIST_FAILED', credited: 0, balanceAfter: baseSave.money}
  }

  if (req.source === 'spot_bounty') {
    syncLegacyStamps(nextSave.spotsFound)
  }

  _commitPersistedSlice({
    money: nextSave.money,
    spotsFound: nextSave.spotsFound,
    missionsDone: nextSave.missionsDone,
    bumpWalletSeq: true,
  })

  emit({
    type: 'money:change',
    delta: credited,
    balance: balanceAfter,
    reason: `${req.source}:${req.refId}`,
    txId,
  })

  return {ok: true, code: 'OK', credited, balanceAfter, txId}
}

/**
 * Atomic deduction for fines / shared-bike unlock fees (clamped at 0; never negative).
 */
export function applyFine(req: FineRequest): FineResult {
  const baseSave = getActiveSaveSnapshot()
  if (!req || !req.idempotencyKey || !Number.isSafeInteger(req.amount) || req.amount <= 0) {
    return {ok: false, code: 'INVALID_AMOUNT', charged: 0, balanceAfter: baseSave.money}
  }
  const replayed = findIdempotentTx(baseSave, req.idempotencyKey)
  if (replayed) {
    return {ok: true, code: 'IDEMPOTENT_REPLAY', charged: 0, balanceAfter: baseSave.money, txId: replayed.txId}
  }
  const nowMs = Date.now()
  const nextSave = cloneSave(baseSave)
  const charged = Math.min(baseSave.money, req.amount)
  const balanceAfter = baseSave.money - charged
  const txId = nextTxId(nowMs)
  nextSave.money = balanceAfter
  nextSave.updatedAt = nowMs
  appendTx(nextSave, {
    txId,
    idempotencyKey: req.idempotencyKey,
    kind: 'fine',
    delta: -charged,
    balanceAfter,
    refId: req.reason,
    at: nowMs,
  })
  if (!persistSaveSync(nextSave)) {
    return {ok: false, code: 'PERSIST_FAILED', charged: 0, balanceAfter: baseSave.money}
  }
  _commitPersistedSlice({money: balanceAfter, bumpWalletSeq: true})
  emit({type: 'money:change', delta: -charged, balance: balanceAfter, reason: req.reason, txId})
  emit({type: 'fine', amount: charged, reason: req.reason})
  return {ok: true, code: 'OK', charged, balanceAfter, txId}
}

function readStoredAvatar(): Avatar | undefined {
  if (typeof localStorage === 'undefined') return undefined
  try {
    return sanitizeAvatar(JSON.parse(localStorage.getItem(AVATAR_KEY) ?? 'null'))
  } catch {
    return undefined
  }
}

/** Mirrors `nextSave.wardrobe.equipped` into `nextSave[AVATAR_KEY].outfit` so cover, MP and creator edit stay in sync. */
function syncAvatarOutfitInSave(nextSave: LocalSaveV1): Avatar | undefined {
  const existing = sanitizeAvatar(nextSave[AVATAR_KEY]) ?? readStoredAvatar()
  if (!existing) return undefined
  const updated: Avatar = {...existing, outfit: {...nextSave.wardrobe.equipped}}
  nextSave[AVATAR_KEY] = updated
  return updated
}

function broadcastAvatarOutfitChange(updated: Avatar | undefined): void {
  if (!updated) return
  if (typeof localStorage !== 'undefined') {
    try {
      localStorage.setItem(AVATAR_KEY, JSON.stringify(updated))
    } catch {}
  }
  if (typeof window !== 'undefined' && typeof CustomEvent !== 'undefined') {
    window.dispatchEvent(new CustomEvent('glol:avatar-change', {detail: updated}))
  }
}

/** Atomically equips a multi-slot owned outfit combination and syncs local avatar / MP / cover without flicker. */
export function equipOutfit(nextEquipped: Partial<EquippedOutfit>): boolean {
  const baseSave = getActiveSaveSnapshot()
  const owned = new Set(baseSave.wardrobe.ownedItemIds)
  const resolved: EquippedOutfit = {...baseSave.wardrobe.equipped}
  let changed = false
  for (const slot of AVATAR_OUTFIT_SLOTS) {
    const id = nextEquipped[slot]
    if (id === undefined) continue
    const def = OUTFIT_ITEMS_BY_ID[id]
    if (!def || def.slot !== slot || !owned.has(def.id)) return false
    if (resolved[slot] !== def.id) {
      resolved[slot] = def.id
      changed = true
    }
  }
  if (!changed) return true
  const nextSave = cloneSave(baseSave)
  nextSave.wardrobe.equipped = resolved
  const mirroredAvatar = syncAvatarOutfitInSave(nextSave)
  nextSave.updatedAt = Date.now()
  if (!persistSaveSync(nextSave)) return false
  _commitPersistedSlice({wardrobe: nextSave.wardrobe})
  emit({type: 'outfit:equip', equipped: {...nextSave.wardrobe.equipped}})
  broadcastAvatarOutfitChange(mirroredAvatar)
  return true
}

/** Equips an owned single outfit piece immediately and persists to `glol.save.v1`. */
export function equipOutfitItem(itemId: string): boolean {
  const def = OUTFIT_ITEMS_BY_ID[itemId]
  const baseSave = getActiveSaveSnapshot()
  if (!def || !baseSave.wardrobe.ownedItemIds.includes(def.id)) return false
  if (baseSave.wardrobe.equipped[def.slot] === def.id) return true
  const nextSave = cloneSave(baseSave)
  nextSave.wardrobe.equipped[def.slot] = def.id
  const mirroredAvatar = syncAvatarOutfitInSave(nextSave)
  nextSave.updatedAt = Date.now()
  if (!persistSaveSync(nextSave)) return false
  _commitPersistedSlice({wardrobe: nextSave.wardrobe})
  emit({type: 'outfit:equip', equipped: {...nextSave.wardrobe.equipped}})
  broadcastAvatarOutfitChange(mirroredAvatar)
  return true
}

/** Equips an owned outfit preset immediately and persists to `glol.save.v1`. */
export function equipOutfitPreset(presetId: string): boolean {
  const preset = OUTFIT_PRESETS_BY_ID[presetId]
  const baseSave = getActiveSaveSnapshot()
  if (!preset) return false
  const owned =
    baseSave.wardrobe.ownedPresetIds.includes(preset.id) ||
    Object.values(preset.items).every(id => baseSave.wardrobe.ownedItemIds.includes(id))
  if (!owned) return false
  const nextSave = cloneSave(baseSave)
  nextSave.wardrobe.equipped = {...preset.items}
  const mirroredAvatar = syncAvatarOutfitInSave(nextSave)
  nextSave.updatedAt = Date.now()
  if (!persistSaveSync(nextSave)) return false
  _commitPersistedSlice({wardrobe: nextSave.wardrobe})
  emit({type: 'outfit:equip', equipped: {...nextSave.wardrobe.equipped}})
  broadcastAvatarOutfitChange(mirroredAvatar)
  return true
}

/** Toggles auto-helmet on e-bike ride and persists immediately. */
export function setAutoHelmetOnRide(enabled: boolean): boolean {
  const baseSave = getActiveSaveSnapshot()
  if (baseSave.wardrobe.autoHelmetOnRide === enabled) return true
  const nextSave = cloneSave(baseSave)
  nextSave.wardrobe.autoHelmetOnRide = enabled
  nextSave.updatedAt = Date.now()
  if (!persistSaveSync(nextSave)) return false
  _commitPersistedSlice({wardrobe: nextSave.wardrobe})
  return true
}

/** Selects an owned personal e-bike as active primary ride and persists immediately. */
export function selectActivePersonalVehicle(vehicleId: string): boolean {
  const baseSave = getActiveSaveSnapshot()
  if (!baseSave.garage.vehicles[vehicleId]) return false
  if (baseSave.garage.activeVehicleId === vehicleId) return true
  const nextSave = cloneSave(baseSave)
  nextSave.garage.activeVehicleId = vehicleId
  nextSave.updatedAt = Date.now()
  if (!persistSaveSync(nextSave)) return false
  _commitPersistedSlice({garage: {activeVehicleId: vehicleId, vehicles: nextSave.garage.vehicles}})
  emit({type: 'garage:select', vehicleId})
  return true
}

/**
 * Updates high-frequency personal e-bike telemetry (`batteryPct`, `durabilityPct`, `odometerKm`).
 * Uses 1500ms throttled save during continuous riding, or immediate sync save on dismount / crash / shop entry.
 */
export function updatePersonalVehicleTelemetry(
  vehicleId: string,
  patch: {batteryPct?: number; durabilityPct?: number; deltaOdometerKm?: number; parking?:OwnedPersonalEbike['parking']; lastRiddenAt?:number},
  immediate = false,
): boolean {
  const baseSave = getActiveSaveSnapshot()
  const existing = baseSave.garage.vehicles[vehicleId]
  if (!existing) return false
  const nextSave = cloneSave(baseSave)
  const target = nextSave.garage.vehicles[vehicleId]
  if (patch.parking) target.parking = {...patch.parking}
  if (patch.lastRiddenAt !== undefined) target.lastRiddenAt = patch.lastRiddenAt
  if (patch.batteryPct !== undefined && Number.isFinite(patch.batteryPct)) {
    target.batteryPct = Math.max(0, Math.min(100, +patch.batteryPct.toFixed(2)))
  }
  if (patch.durabilityPct !== undefined && Number.isFinite(patch.durabilityPct)) {
    // Durability floor = 15% on crash/wear per spec §3.2 (never bricked)
    target.durabilityPct = Math.max(15, Math.min(100, +patch.durabilityPct.toFixed(2)))
  }
  if (patch.deltaOdometerKm !== undefined && Number.isFinite(patch.deltaOdometerKm) && patch.deltaOdometerKm > 0) {
    target.odometerKm = +(target.odometerKm + patch.deltaOdometerKm).toFixed(3)
  }
  nextSave.updatedAt = Date.now()
  if (immediate) {
    if (!persistSaveSync(nextSave)) return false
  } else {
    scheduleThrottledSave(nextSave)
  }
  _commitPersistedSlice({garage: {vehicles: nextSave.garage.vehicles}})
  return true
}

/** Records a discovered viewpoint spot into `glol.save.v1` and dual-writes `glol.stamps`. */
export function recordSpotFound(spotId: string): boolean {
  const baseSave = getActiveSaveSnapshot()
  if (!spotId || baseSave.spotsFound.includes(spotId)) return false
  const nextSave = cloneSave(baseSave)
  nextSave.spotsFound.push(spotId)
  nextSave.updatedAt = Date.now()
  if (!persistSaveSync(nextSave)) return false
  syncLegacyStamps(nextSave.spotsFound)
  _commitPersistedSlice({spotsFound: nextSave.spotsFound})
  return true
}

// ---- Stage 1B mission payout, spot bounty & shared e-bike fare helpers (IDOK-123) ----

export const SPOT_BOUNTY_YUAN = 120
export const SHARED_EBIKE_FEE_YUAN = 2
export const SHARED_EBIKE_FREE_SECONDS = 0

export interface MissionPayoutShape {
  id: string
  line: 'noodle' | 'errand' | 'taxi' | 'race'
  reward: number
  fullSoupBonus?: number
  repeatReward?: number
  repeatFullSoupBonus?: number
  minReward?: number
  repeatMinReward?: number
}

export function hasClaimedSpotBounty(spotId: string): boolean {
  return getActiveSaveSnapshot().economy.claimedSpotBounties.includes(spotId)
}

export function hasClaimedMissionFirstClear(missionId: string): boolean {
  return getActiveSaveSnapshot().economy.claimedMissionFirstClear.includes(missionId)
}

export function claimSpotBounty(spotId: string, idempotencyKey = `spot_bounty:${spotId}`): RewardResult {
  const snap = getActiveSaveSnapshot()
  if (snap.economy.claimedSpotBounties.includes(spotId)) {
    return {ok: false, code: 'ALREADY_CLAIMED', credited: 0, balanceAfter: snap.money}
  }
  return creditReward({
    source: 'spot_bounty',
    refId: spotId,
    amount: SPOT_BOUNTY_YUAN,
    firstClearOnly: true,
    idempotencyKey,
  })
}

/** IDOK-1006 骑手补贴：米粉外卖以电动车/自行车/步行送达时赏金 ×1.3，开车送达拿基础价。 */
export const RIDER_BONUS_MULTIPLIER = 1.3

export function computeMissionPayout(mission: MissionPayoutShape, soupRatio: number, isFirstClear: boolean, taxiFare = 0, riderBonus = false): number {
  if (mission.line !== 'noodle') {
    const base = isFirstClear ? mission.reward : (mission.repeatReward ?? Math.round(mission.reward * 0.45))
    return base + (mission.line === 'taxi' ? Math.floor(taxiFare) : 0)
  }
  const clampedSoup = Math.max(0, Math.min(1, soupRatio))
  const spilledPct = Math.max(0, 1 - clampedSoup) * 100
  const base = isFirstClear ? mission.reward : (mission.repeatReward ?? Math.round(mission.reward * 0.55))
  const fullBonus = isFirstClear
    ? (mission.fullSoupBonus ?? 0)
    : (mission.repeatFullSoupBonus ?? Math.round((mission.fullSoupBonus ?? 0) * 0.65))
  const floor = isFirstClear
    ? (mission.minReward ?? Math.round(base * 0.5))
    : (mission.repeatMinReward ?? Math.round(base * 0.5))
  const spillSteps = Math.floor(spilledPct / 10)
  const penalty = spillSteps * 20
  const bonus = clampedSoup >= 0.90 ? fullBonus : 0
  const payout = Math.max(floor, base + bonus - penalty)
  return riderBonus ? Math.round(payout * RIDER_BONUS_MULTIPLIER) : payout
}

export function settleMissionReward(params: {
  mission: MissionPayoutShape
  taxiFare?: number
  riderBonus?: boolean
  soupRatio: number
  attemptNonce: string
  /** 任务开始时间（毫秒），随交易交给服务端核对用时（IDOK-934）。 */
  startedAt?: number
}): RewardResult & {isFirstClear: boolean; riderBonusApplied: boolean} {
  const {mission, soupRatio, attemptNonce} = params
  const isFirstClear = !hasClaimedMissionFirstClear(mission.id)
  const payout = computeMissionPayout(mission, soupRatio, isFirstClear, params.taxiFare, params.riderBonus === true)
  const source: RewardRequest['source'] = isFirstClear
    ? 'mission_first_clear'
    : mission.line === 'noodle'
      ? 'mission_delivery'
      : `mission_${mission.line}`
  const res = creditReward({
    source,
    refId: mission.id,
    amount: payout,
    firstClearOnly: isFirstClear,
    idempotencyKey: `mission:${mission.id}:${attemptNonce}`,
  })
  if (res.code === 'OK' && params.startedAt) noteSettleEvidence(`mission:${mission.id}:${attemptNonce}`, {startedAt: params.startedAt, finishedAt: Date.now()})
  return {...res, isFirstClear, riderBonusApplied: params.riderBonus === true && mission.line === 'noodle'}
}

const sharedUnlockInFlight = new Set<string>()

export interface SharedEbikeUnlockResult {
  ok: boolean
  code: 'OK' | 'IDEMPOTENT_REPLAY' | 'INSUFFICIENT_FUNDS' | 'FAILED'
  charged: number
  balanceAfter: number
  feeYuan: number
  deficitYuan: number
  message: string
}

/**
 * Atomically deducts the shared e-bike unlock fee (default ¥2) before boarding.
 * Strictly blocks riding when wallet balance is insufficient (never free, never negative).
 */
export function unlockSharedEbike(req: {sessionKey: string; feeYuan?: number}): SharedEbikeUnlockResult {
  const rawFee = typeof req.feeYuan === 'number' && Number.isFinite(req.feeYuan) ? req.feeYuan : SHARED_EBIKE_FEE_YUAN
  const feeYuan = Math.max(1, Math.round(rawFee))
  const key = `shared_ride:${req.sessionKey}`
  const snap = getActiveSaveSnapshot()
  if (findIdempotentTx(snap, key)) {
    return {
      ok: true,
      code: 'IDEMPOTENT_REPLAY',
      charged: 0,
      balanceAfter: snap.money,
      feeYuan,
      deficitYuan: 0,
      message: '',
    }
  }
  if (sharedUnlockInFlight.has(key)) {
    return {
      ok: false,
      code: 'FAILED',
      charged: 0,
      balanceAfter: snap.money,
      feeYuan,
      deficitYuan: 0,
      message: '正在解锁共享电动车，请稍候',
    }
  }
  if (snap.money < feeYuan) {
    return {
      ok: false,
      code: 'INSUFFICIENT_FUNDS',
      charged: 0,
      balanceAfter: snap.money,
      feeYuan,
      deficitYuan: feeYuan - snap.money,
      message: `余额不足（需 ¥${feeYuan}），去送米粉/跑腿赚钱或步行吧`,
    }
  }

  sharedUnlockInFlight.add(key)
  try {
    const res = applyFine({amount: feeYuan, reason: 'shared_ebike_ride', idempotencyKey: key})
    if (!res.ok || res.charged < feeYuan) {
      const insufficient = res.balanceAfter < feeYuan
      return {
        ok: false,
        code: insufficient ? 'INSUFFICIENT_FUNDS' : 'FAILED',
        charged: 0,
        balanceAfter: res.balanceAfter,
        feeYuan,
        deficitYuan: Math.max(0, feeYuan - res.balanceAfter),
        message: insufficient
          ? `余额不足（需 ¥${feeYuan}），去送米粉/跑腿赚钱或步行吧`
          : '共享电动车解锁失败，请稍后重试',
      }
    }
    return {
      ok: true,
      code: 'OK',
      charged: res.charged,
      balanceAfter: res.balanceAfter,
      feeYuan,
      deficitYuan: 0,
      message: '',
    }
  } finally {
    sharedUnlockInFlight.delete(key)
  }
}

export interface SharedEbikeCompensationResult {
  ok: boolean
  code: 'OK' | 'ALREADY_CLAIMED' | 'COOLDOWN' | 'DAILY_CAP' | 'INVALID_KEY' | 'INVALID_AMOUNT' | 'IN_FLIGHT' | 'PERSIST_FAILED'
  credited: number
  balanceAfter: number
  txId?: string
  cooldownRemainingMs?: number
}

/**
 * Checks whether a shared e-bike bay is currently eligible for slip compensation
 * (permanent per-bay claim + 10 min real-time cooldown + 2/day cap).
 */
export function canCreditSharedEbikeCompensation(bikeKey: string, nowMs = Date.now()): SharedEbikeCompEligibility {
  const base = getActiveSaveSnapshot()
  return evaluateSharedEbikeCompEligibility(
    base.economy.claimedSharedEbikeComp ?? [],
    bikeKey,
    base.economy.sharedEbikeCompState,
    nowMs,
  )
}

/**
 * Atomically credits merchant slip compensation (+¥200) to the persisted wallet ledger
 * without polluting `missionsDone`. Enforces per-bay permanent claim + global cooldown/daily cap.
 */
export function creditSharedEbikeCompensation(req: {
  bikeKey: string
  amount?: number
  nowMs?: number
  bypassGate?: boolean
}): SharedEbikeCompensationResult {
  const base = getActiveSaveSnapshot()
  const nowMs = req.nowMs ?? Date.now()
  const amount = req.amount ?? SHARED_EBIKE_COMPENSATION_YUAN
  if (!req.bikeKey || typeof req.bikeKey !== 'string') {
    return {ok: false, code: 'INVALID_KEY', credited: 0, balanceAfter: base.money}
  }
  if (!Number.isSafeInteger(amount) || amount <= 0) {
    return {ok: false, code: 'INVALID_AMOUNT', credited: 0, balanceAfter: base.money}
  }
  const lockKey = `shared_ebike_comp:${req.bikeKey}`
  if (inFlightLocks.has(lockKey)) {
    return {ok: false, code: 'IN_FLIGHT', credited: 0, balanceAfter: base.money}
  }

  if (!req.bypassGate) {
    const elig = evaluateSharedEbikeCompEligibility(
      base.economy.claimedSharedEbikeComp ?? [],
      req.bikeKey,
      base.economy.sharedEbikeCompState,
      nowMs,
    )
    if (!elig.allowed) {
      const code =
        elig.reason === 'already_claimed'
          ? 'ALREADY_CLAIMED'
          : elig.reason === 'cooldown'
            ? 'COOLDOWN'
            : elig.reason === 'daily_cap'
              ? 'DAILY_CAP'
              : 'INVALID_KEY'
      return {
        ok: false,
        code,
        credited: 0,
        balanceAfter: base.money,
        ...(elig.cooldownRemainingMs !== undefined ? {cooldownRemainingMs: elig.cooldownRemainingMs} : {}),
      }
    }
  } else if ((base.economy.claimedSharedEbikeComp ?? []).includes(req.bikeKey)) {
    return {ok: false, code: 'ALREADY_CLAIMED', credited: 0, balanceAfter: base.money}
  }

  inFlightLocks.add(lockKey)
  try {
    const next = cloneSave(base)
    const balanceAfter = Math.min(MAX_SAFE_MONEY, base.money + amount)
    const credited = balanceAfter - base.money
    const txId = nextTxId(nowMs)
    const today = localDayKey(nowMs)
    const prevState = next.economy.sharedEbikeCompState ?? {lastAt: 0, dayKey: '', dayCount: 0}
    const prevCount = prevState.dayKey === today ? prevState.dayCount : 0

    next.money = balanceAfter
    next.updatedAt = nowMs
    if (!next.economy.claimedSharedEbikeComp.includes(req.bikeKey)) {
      next.economy.claimedSharedEbikeComp.push(req.bikeKey)
    }
    next.economy.sharedEbikeCompState = {
      lastAt: nowMs,
      dayKey: today,
      dayCount: prevCount + 1,
    }
    appendTx(next, {
      txId,
      idempotencyKey: `${SHARED_EBIKE_COMPENSATION_REASON}:${req.bikeKey}`,
      kind: 'reward',
      delta: credited,
      balanceAfter,
      refId: `${SHARED_EBIKE_COMPENSATION_REASON}:${req.bikeKey}`,
      at: nowMs,
    })

    if (!persistSaveSync(next)) {
      return {ok: false, code: 'PERSIST_FAILED', credited: 0, balanceAfter: base.money}
    }
    _commitPersistedSlice({money: balanceAfter, bumpWalletSeq: true})
    emit({
      type: 'money:change',
      delta: credited,
      balance: balanceAfter,
      reason: SHARED_EBIKE_COMPENSATION_REASON,
      txId,
    })
    return {ok: true, code: 'OK', credited, balanceAfter, txId}
  } finally {
    inFlightLocks.delete(lockKey)
  }
}

export function chargeSharedRideFee(sessionKey: string): {charged: number; balanceAfter: number; fallbackFree: boolean} {
  const res = unlockSharedEbike({sessionKey, feeYuan: SHARED_EBIKE_FEE_YUAN})
  return {
    charged: res.charged,
    balanceAfter: res.balanceAfter,
    fallbackFree: false,
  }
}

export function getActiveDeliverySoupSpillMultiplier(): number {
  const s = getState()
  if (s.mode !== 'ebike' || s.vehicle?.ownership !== 'personal' || !s.vehicle.modelId) return 1
  const bonus = PERSONAL_EBIKE_MODELS[s.vehicle.modelId]?.deliverySoupBonus ?? 0
  return Math.max(0.25, Math.min(1, 1 - bonus))
}
