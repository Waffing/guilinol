// IDOK-934 物品所有权：云存档上传时，新出现的服装、套装、电动车、改装等级必须有已入账的购买流水，
// 原来云存档里就有的一律保留（期初）。规则见 docs/economy.md「物品所有权」。
import {splitRef} from '../lib/economy.ts'

const isObj = v => typeof v === 'object' && v !== null && !Array.isArray(v)
const strings = v => Array.isArray(v) ? v.filter(x => typeof x === 'string') : []
const FIELDS = {motor: 'motorLevel', controller: 'controllerLevel', battery: 'batteryLevel'}

/** 从 web/src/game/catalog.ts 取所有权核对要用的目录。 */
export function ownershipCatalog(c) {
  return {
    defaultItems: new Set(c.DEFAULT_OWNED_OUTFIT_ITEMS),
    defaultPresets: new Set(c.DEFAULT_OWNED_OUTFIT_PRESETS),
    presetItems: Object.fromEntries(Object.values(c.OUTFIT_PRESETS_BY_ID).map(p => [p.id, Object.values(p.items)])),
    itemSlot: Object.fromEntries(Object.values(c.OUTFIT_ITEMS_BY_ID).map(i => [i.id, i.slot])),
    defaultEquipped: {...c.DEFAULT_EQUIPPED_OUTFIT},
    upgrades: Object.fromEntries(Object.values(c.EBIKE_UPGRADES_BY_ID).map(u => [u.id, {field: FIELDS[u.kind], level: u.level}])),
  }
}

/**
 * 按购买流水过滤客户端提交的存档（纯函数，返回新对象和被去掉的条目）。
 * `prev`：数据库里现有的存档（可为 null）；`purchases`：该账号已入账、未冲正的购买 refId 列表。
 */
export function enforceOwnership(prev, next, purchases, catalog) {
  const bought = {outfit_item: new Set(), outfit_preset: new Set(), ebike_model: [], ebike_upgrade: new Set()}
  for (const refId of purchases) {
    const {source, rest} = splitRef(refId)
    if (source === 'ebike_model') bought.ebike_model.push(rest)
    else if (bought[source]) bought[source].add(rest)
  }
  const removed = []
  const out = {...next}

  // 服装与套装
  if (isObj(next.wardrobe)) {
    const pw = isObj(prev?.wardrobe) ? prev.wardrobe : {}
    const presets = new Set([...catalog.defaultPresets, ...strings(pw.ownedPresetIds), ...bought.outfit_preset])
    const items = new Set([...catalog.defaultItems, ...strings(pw.ownedItemIds), ...bought.outfit_item])
    for (const p of presets) for (const id of catalog.presetItems[p] ?? []) items.add(id)
    const w = {...next.wardrobe}
    w.ownedPresetIds = strings(w.ownedPresetIds).filter(id => presets.has(id) || !removed.push(`outfit_preset:${id}`))
    w.ownedItemIds = strings(w.ownedItemIds).filter(id => items.has(id) || !removed.push(`outfit_item:${id}`))
    if (isObj(w.equipped)) {
      const eq = {...w.equipped}
      for (const [slot, id] of Object.entries(eq)) if (typeof id === 'string' && !items.has(id)) eq[slot] = catalog.defaultEquipped[slot] ?? null
      w.equipped = eq
    }
    out.wardrobe = w
  }

  // 电动车：原有车辆保留；新车辆要有同车型的购买，且同车型新车数量不超过购买次数
  if (isObj(next.garage) && isObj(next.garage.vehicles)) {
    const pv = isObj(prev?.garage?.vehicles) ? prev.garage.vehicles : {}
    const credit = {}
    for (const m of bought.ebike_model) credit[m] = (credit[m] ?? 0) + 1
    for (const v of Object.values(pv)) if (isObj(v) && typeof v.modelId === 'string' && credit[v.modelId]) credit[v.modelId]--
    const purchasedMax = {}
    for (const id of bought.ebike_upgrade) {
      const u = catalog.upgrades[id]
      if (u) purchasedMax[u.field] = Math.max(purchasedMax[u.field] ?? 0, u.level)
    }
    const vehicles = {}
    for (const [id, v] of Object.entries(next.garage.vehicles)) {
      if (!isObj(v)) continue
      const old = isObj(pv[id]) ? pv[id] : null
      if (!old) {
        if (!credit[v.modelId]) { removed.push(`ebike_model:${v.modelId}`); continue }
        credit[v.modelId]--
      }
      const up = isObj(v.upgrades) ? {...v.upgrades} : v.upgrades
      if (isObj(up)) for (const field of Object.values(FIELDS)) {
        const allowed = Math.max(Number(old?.upgrades?.[field]) || 0, purchasedMax[field] ?? 0)
        if (typeof up[field] === 'number' && up[field] > allowed) { removed.push(`ebike_upgrade:${field}:${up[field]}`); up[field] = allowed }
      }
      vehicles[id] = {...v, upgrades: up}
    }
    const garage = {...next.garage, vehicles}
    if (garage.activeVehicleId && !vehicles[garage.activeVehicleId]) garage.activeVehicleId = null
    out.garage = garage
    if (Array.isArray(next.owned)) {
      const models = new Set([...Object.values(vehicles).map(v => v.modelId), ...strings(prev?.owned)])
      out.owned = strings(next.owned).filter(m => models.has(m))
    }
  }
  return {save: out, removed}
}

/** 服务端：读该账号已入账、未冲正的购买 refId。 */
export function ownershipStore(pool, catalog) {
  return async function enforce(user, prev, next) {
    const {rows} = await pool.query(`SELECT ref_id FROM player_ledger_txns t WHERE user_id=$1 AND kind='purchase'
      AND source IN ('outfit_item','outfit_preset','ebike_model','ebike_upgrade')
      AND NOT EXISTS (SELECT 1 FROM player_ledger_txns r WHERE r.reversal_of=t.tx_id)`, [user])
    return enforceOwnership(prev, next, rows.map(r => r.ref_id), catalog)
  }
}
