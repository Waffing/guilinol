import assert from 'node:assert/strict'
import {createHash, timingSafeEqual} from 'node:crypto'
import {readdir, readFile} from 'node:fs/promises'
import {DatabaseSync} from 'node:sqlite'
import test from 'node:test'
import {
  AVATAR_KEY,
  DEFAULT_OWNED_OUTFIT_ITEM_IDS,
  DEFAULT_OWNED_OUTFIT_PRESET_IDS,
  NPC_ONLY_OUTFIT_IDS,
  defaultAvatar,
  hydrateServerAvatar,
  resolveServerAvatarWardrobe,
  sanitizeAvatar,
  starterOutfit,
} from '../lib/avatar.ts'
import {onRequest} from '../functions/api/[[path]].ts'
import {
  COVER_HERO_OUTFIT,
  DEFAULT_OWNED_OUTFIT_ITEMS,
  DEFAULT_OWNED_OUTFIT_PRESETS,
  NPC_ONLY_OUTFIT_ITEMS,
  OUTFIT_ITEMS,
  OUTFIT_ITEMS_BY_ID,
} from '../web/src/game/catalog.ts'
import {equipOutfit, equipOutfitItem} from '../web/src/game/commerce.ts'
import {loadLocalSave, resetSaveForTesting, setSaveStorageForTest} from '../web/src/game/save.ts'
import {_resetGameStateForTest, getState as getGameState, onState} from '../web/src/game/state.ts'
import {mirrorAvatarState, resolveSignInAvatarSync} from '../web/src/ui/avatar-account.ts'
import {heroAvatar} from '../web/src/ui/cover/hero.ts'
import {
  formatOutfitSummary,
  getCreatorOutfitCatalog,
  pickRandomCreatorOutfit,
} from '../web/src/ui/outfit-catalog.ts'
import {resolveAvatarOutfit} from '../web/src/walk/character.ts'

function createMemoryStorage() {
  const map = new Map()
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => {
      map.set(k, String(v))
    },
    removeItem: (k) => {
      map.delete(k)
    },
    clear: () => {
      map.clear()
    },
  }
}

async function createTestApiEnv() {
  const sql = new DatabaseSync(':memory:')
  for (const file of (await readdir('migrations')).sort()) {
    sql.exec(await readFile('migrations/' + file, 'utf8'))
  }
  const statement = (query, args = []) => {
    const prepared = sql.prepare(query)
    return {
      bind: (...values) => statement(query, values),
      first: () => prepared.get(...args) ?? null,
      all: () => ({results: prepared.all(...args)}),
      run: () => ({meta: {changes: prepared.run(...args).changes}}),
    }
  }
  const DB = {
    prepare: statement,
    batch(statements) {
      sql.exec('BEGIN')
      try {
        const results = statements.map((s) => s.run())
        sql.exec('COMMIT')
        return results
      } catch (error) {
        sql.exec('ROLLBACK')
        throw error
      }
    },
  }
  if (typeof crypto !== 'undefined' && crypto.subtle) {
    crypto.subtle.timingSafeEqual = (a, b) => a.byteLength === b.byteLength && timingSafeEqual(a, b)
  }
  const callApi = (path, init = {}) =>
    onRequest({
      env: {DB, EMAIL_DEV_LOG: '1'},
      request: new Request('https://glol.test' + path, {
        ...init,
        headers: {Origin: 'https://glol.test', ...(init.headers ?? {})},
      }),
    })
  const email = 'wardrobe-sync@example.invalid'
  const password = 'test-password-703'
  const regRes = await callApi('/api/auth/register', {
    method: 'POST',
    headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({email, password, nickname: '桂林穿搭师'}),
  })
  assert.equal(regRes.status, 200)
  const digest = createHash('sha256').update(email + ':verify:123456').digest('hex')
  sql.prepare('UPDATE email_codes SET digest=? WHERE email=?').run(digest, email)
  const verifyRes = await callApi('/api/auth/verify', {
    method: 'POST',
    headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({email, password, code: '123456'}),
  })
  assert.equal(verifyRes.status, 200)
  const setCookie = verifyRes.headers.get('set-cookie') ?? ''
  const sessionCookie = setCookie.split(';')[0]
  assert.match(sessionCookie, /^glol_session=/)
  const userRow = sql.prepare('SELECT id FROM users WHERE email=?').get(email)
  return {sql, callApi, sessionCookie, userId: userRow.id}
}

test('SSOT lockstep: lib/avatar.ts default owned IDs stay 100% aligned with web/src/game/catalog.ts', () => {
  assert.deepEqual(
    [...DEFAULT_OWNED_OUTFIT_ITEM_IDS].sort(),
    [...DEFAULT_OWNED_OUTFIT_ITEMS].sort(),
    'lib/avatar.ts and catalog.ts defaultOwned item IDs must never drift',
  )
  assert.deepEqual(
    [...DEFAULT_OWNED_OUTFIT_PRESET_IDS].sort(),
    [...DEFAULT_OWNED_OUTFIT_PRESETS].sort(),
    'lib/avatar.ts and catalog.ts defaultOwned preset IDs must never drift',
  )
  assert.deepEqual(
    [...NPC_ONLY_OUTFIT_IDS].sort(),
    NPC_ONLY_OUTFIT_ITEMS.map((i) => i.id).sort(),
    'lib/avatar.ts and catalog.ts NPC_ONLY_OUTFIT_IDS must stay in lockstep',
  )
  for (const item of OUTFIT_ITEMS) {
    assert.ok(
      item.id.startsWith(item.slot + '_'),
      `catalog item ${item.id} must follow <slot>_* naming convention for server slot checks`,
    )
  }
})

test('creator outfit catalog dynamically syncs SSOT free 20x20, unlocks full 26x26 when owned, excludes duty uniforms, and auto-picks new free items', () => {
  const freshCatalog = getCreatorOutfitCatalog()
  assert.equal(freshCatalog.slots.top.length, 20, '20 free tops (12 starters + 8 IDOK-674 daily)')
  assert.equal(freshCatalog.slots.bottom.length, 20, '20 free bottoms (12 starters + 8 IDOK-674 daily)')
  assert.equal(freshCatalog.slots.shoes.length, 12, '12 free shoes')
  assert.equal(freshCatalog.presets.length, 12, '12 free starter presets')
  assert.deepEqual(freshCatalog.visibleSlots, ['top', 'bottom', 'shoes'])

  const allFreshIds = [
    ...freshCatalog.slots.top,
    ...freshCatalog.slots.bottom,
    ...freshCatalog.slots.shoes,
    ...freshCatalog.slots.hat,
    ...freshCatalog.slots.bag,
  ].map((i) => i.id)
  assert.equal(allFreshIds.some((id) => id.includes('_traffic_')), false, 'duty/volunteer pieces excluded')
  assert.ok(allFreshIds.includes('top_daily_varsity'), 'includes IDOK-674 daily top')
  assert.ok(allFreshIds.includes('bottom_daily_cord_wide'), 'includes IDOK-674 daily bottom')
  assert.equal(allFreshIds.includes('top_guochao_pankou'), false, 'unowned paid shop top excluded')

  // When player owns all shop items (editing mode), full 26x26 + hat/bag tabs become dynamically available.
  const allNonDutyIds = OUTFIT_ITEMS.filter((i) => !i.id.includes('_traffic_')).map((i) => i.id)
  const fullCatalog = getCreatorOutfitCatalog(allNonDutyIds)
  assert.equal(fullCatalog.slots.top.length, 26, 'all 26 tops unlocked in edit mode')
  assert.equal(fullCatalog.slots.bottom.length, 26, 'all 26 bottoms unlocked in edit mode')
  assert.deepEqual(fullCatalog.visibleSlots, ['top', 'bottom', 'shoes', 'hat', 'bag'])

  // Dynamic SSOT propagation: adding a synthetic free item automatically appears without touching UI code.
  const futureItem = {
    id: 'top_daily_future_silk',
    slot: 'top',
    name: '漓江晴岚真丝衫',
    tier: 0,
    price: 0,
    colorHex: '#94b8ad',
    accentHex: '#f1ede2',
    description: '测试新增免费单品',
    defaultOwned: true,
    style: 'guochao',
  }
  const extendedCatalog = getCreatorOutfitCatalog(undefined, undefined, [...OUTFIT_ITEMS, futureItem])
  assert.equal(extendedCatalog.slots.top.length, 21)
  assert.ok(extendedCatalog.slots.top.some((i) => i.id === 'top_daily_future_silk'))

  const mix = pickRandomCreatorOutfit(freshCatalog, starterOutfit('basic'), () => 0.35)
  assert.ok(OUTFIT_ITEMS_BY_ID[mix.top]?.slot === 'top')
  assert.ok(OUTFIT_ITEMS_BY_ID[mix.bottom]?.slot === 'bottom')
  assert.ok(OUTFIT_ITEMS_BY_ID[mix.shoes]?.slot === 'shoes')

  const summary = formatOutfitSummary({
    top: 'top_daily_varsity',
    bottom: 'bottom_daily_cord_wide',
    shoes: 'shoes_starter_denim',
    hat: 'hat_none',
    bag: 'bag_none',
  })
  assert.equal(summary.presetName, undefined)
  assert.deepEqual(
    summary.pieces.map((p) => p.name),
    ['青梧复古棒球夹克', '焦糖灯芯绒阔腿裤', '牛仔外套鞋'],
  )
})

test('server /api/me/avatar persists free 20x20 mix, blocks unowned paid/NPC spoofing, allows owned paid items, and syncs GET view', async () => {
  const {sql, callApi, sessionCookie, userId} = await createTestApiEnv()
  try {
    const baseAvatar = {...defaultAvatar(1700000001000), body: 'f', hair: 'f_pony'}
    const freeMix = {
      top: 'top_daily_varsity',
      bottom: 'bottom_daily_cord_wide',
      shoes: 'shoes_starter_denim',
      hat: 'hat_none',
      bag: 'bag_none',
    }
    const putFree = await callApi('/api/me/avatar', {
      method: 'PUT',
      headers: {'Content-Type': 'application/json', Cookie: sessionCookie},
      body: JSON.stringify({avatar: {...baseAvatar, outfit: freeMix}, equipped: freeMix, equipStarter: true}),
    })
    assert.equal(putFree.status, 200)
    const putFreeBody = await putFree.json()
    assert.deepEqual(putFreeBody.avatar.outfit, freeMix)

    const savedRow = JSON.parse(sql.prepare('SELECT payload_json FROM player_saves WHERE user_id=?').get(userId).payload_json)
    assert.deepEqual(savedRow.wardrobe.equipped, freeMix)
    for (const id of DEFAULT_OWNED_OUTFIT_ITEM_IDS) {
      assert.ok(savedRow.wardrobe.ownedItemIds.includes(id), `default owned item ${id} must be granted`)
    }

    // Spoofing attempt: unowned paid items + NPC officer uniform + cross-slot bottom in top slot.
    const spoofed = {
      top: 'top_guochao_pankou',
      bottom: 'bottom_police_trousers',
      shoes: 'shoes_night_moto',
      hat: 'hat_night_visor',
      bag: 'bag_guochao_satchel',
    }
    const putSpoof = await callApi('/api/me/avatar', {
      method: 'PUT',
      headers: {'Content-Type': 'application/json', Cookie: sessionCookie},
      body: JSON.stringify({avatar: {...baseAvatar, outfit: spoofed}, equipped: spoofed, equipStarter: false}),
    })
    assert.equal(putSpoof.status, 200)
    const spoofBody = await putSpoof.json()
    // Every spoofed slot must fall back to the previously worn valid free mix, NEVER accepting unowned/NPC items.
    assert.deepEqual(spoofBody.avatar.outfit, freeMix)

    // Cross-slot spoof (putting a bottom ID into top slot) must also be rejected.
    const crossSlot = resolveServerAvatarWardrobe(
      savedRow,
      {...baseAvatar, outfit: {top: 'bottom_daily_cord_wide'}},
      {top: 'bottom_daily_cord_wide'},
      false,
    )
    assert.equal(crossSlot.wardrobe.equipped.top, 'top_daily_varsity')
    assert.equal(crossSlot.avatar.outfit?.top, 'top_daily_varsity')

    // Grant a purchased shop item in DB and confirm PUT /api/me/avatar allows equipping it.
    savedRow.wardrobe.ownedItemIds.push('top_guochao_pankou', 'hat_guilin_cap')
    sql.prepare('UPDATE player_saves SET payload_json=? WHERE user_id=?').run(JSON.stringify(savedRow), userId)
    const ownedShopMix = {...freeMix, top: 'top_guochao_pankou', hat: 'hat_guilin_cap'}
    const putOwned = await callApi('/api/me/avatar', {
      method: 'PUT',
      headers: {'Content-Type': 'application/json', Cookie: sessionCookie},
      body: JSON.stringify({avatar: {...baseAvatar, outfit: ownedShopMix}, equipped: ownedShopMix}),
    })
    assert.equal(putOwned.status, 200)
    assert.deepEqual((await putOwned.json()).avatar.outfit, ownedShopMix)

    // Simulate in-game /api/me/save updating wardrobe.equipped while leaving payload[AVATAR_KEY] untouched:
    // GET /api/me/avatar must project the latest wardrobe.equipped into avatar.outfit.
    const afterShopSave = JSON.parse(sql.prepare('SELECT payload_json FROM player_saves WHERE user_id=?').get(userId).payload_json)
    afterShopSave.wardrobe.equipped.bottom = 'bottom_daily_plaid_campus'
    sql.prepare('UPDATE player_saves SET payload_json=? WHERE user_id=?').run(JSON.stringify(afterShopSave), userId)
    const getSynced = await callApi('/api/me/avatar', {headers: {Cookie: sessionCookie}})
    assert.equal(getSynced.status, 200)
    const getBody = await getSynced.json()
    assert.equal(getBody.avatar.outfit.bottom, 'bottom_daily_plaid_campus')
    assert.equal(getBody.avatar.outfit.top, 'top_guochao_pankou')

    // Simulate real cloud-save PUT /api/me/save after in-game wardrobe change:
    // must protect immutable face/body from tampering while syncing avatar.outfit from wardrobe.equipped!
    const getSaveRes = await callApi('/api/me/save', {
      headers: {Cookie: sessionCookie, 'X-Save-Owner': userId},
    })
    assert.equal(getSaveRes.status, 200)
    const {revision} = await getSaveRes.json()
    const currentPayload = JSON.parse(sql.prepare('SELECT payload_json FROM player_saves WHERE user_id=?').get(userId).payload_json)
    const nextCloudSave = {
      ...currentPayload,
      schemaVersion: 2,
      money: 200,
      updatedAt: Date.now() + 5000,
      [AVATAR_KEY]: {...baseAvatar, body: 'm', face: 5}, // tampered body/face must be ignored
      wardrobe: {
        ...currentPayload.wardrobe,
        equipped: {...currentPayload.wardrobe.equipped, top: 'top_daily_neochinese'},
      },
    }
    const putSaveRes = await callApi('/api/me/save', {
      method: 'PUT',
      headers: {'Content-Type': 'application/json', Cookie: sessionCookie, 'X-Save-Owner': userId, 'If-Match': `"${revision}"`},
      body: JSON.stringify(nextCloudSave),
    })
    assert.equal(putSaveRes.status, 200)
    const putSaveBody = await putSaveRes.json()
    assert.equal(putSaveBody.save[AVATAR_KEY].body, 'f', 'cloud-save must keep server body immutable')
    assert.equal(putSaveBody.save[AVATAR_KEY].outfit.top, 'top_daily_neochinese', 'cloud-save must project latest wardrobe.equipped into avatar.outfit')

    // Legacy save with no wardrobe & no outfit stays compatible without throwing or injecting unexpected outfit keys.
    const legacyOnly = hydrateServerAvatar({[AVATAR_KEY]: defaultAvatar(1700000002000)})
    assert.ok(legacyOnly)
    assert.equal('outfit' in legacyOnly, false)

    // Avatar with exclusively invalid/unowned outfit pieces has `outfit` stripped cleanly instead of leaking raw IDs.
    const allBadHydrated = hydrateServerAvatar({
      [AVATAR_KEY]: {...defaultAvatar(1700000002000), outfit: {top: 'top_traffic_police_shirt', bottom: 'bottom_guochao_drape'}},
    })
    assert.ok(allBadHydrated)
    assert.equal('outfit' in allBadHydrated, false)
  } finally {
    sql.close()
  }
})

test('hot-update state sync: mirrorAvatarState & commerce equipOutfit sync localStorage, gameState.wardrobe, cover hero & resolveAvatarOutfit', () => {
  const prevStorage = globalThis.localStorage
  const prevWindow = globalThis.window
  const prevCustomEvent = globalThis.CustomEvent
  const storage = createMemoryStorage()
  const dispatched = []

  globalThis.localStorage = storage
  globalThis.CustomEvent = class MockCustomEvent {
    constructor(type, init) {
      this.type = type
      this.detail = init?.detail
    }
  }
  globalThis.window = {
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent(ev) {
      dispatched.push(ev)
      return true
    },
  }
  setSaveStorageForTest(storage)
  _resetGameStateForTest()
  resetSaveForTesting(200, storage)

  const wardrobeChanges = []
  const unsub = onState((s, changed) => {
    if (changed.has('wardrobe')) wardrobeChanges.push({...s.wardrobe.equipped})
  })

  try {
    const outfitA = {
      top: 'top_daily_varsity',
      bottom: 'bottom_daily_cord_wide',
      shoes: 'shoes_starter_denim',
      hat: 'hat_none',
      bag: 'bag_none',
    }
    const avatarA = {...defaultAvatar(1700000003000), outfit: outfitA}
    mirrorAvatarState(avatarA, outfitA, true)

    assert.deepEqual(getGameState().wardrobe.equipped, outfitA, 'in-memory gameState.wardrobe updated immediately')
    assert.deepEqual(sanitizeAvatar(JSON.parse(storage.getItem(AVATAR_KEY)))?.outfit, outfitA)
    assert.deepEqual(loadLocalSave(storage).save.wardrobe.equipped, outfitA)
    assert.deepEqual(heroAvatar().outfit, outfitA, 'cover heroAvatar reads latest custom outfit')
    assert.ok(wardrobeChanges.some((eq) => eq.top === 'top_daily_varsity' && eq.bottom === 'bottom_daily_cord_wide'))

    // In-game wardrobe/shop swap updates AVATAR_KEY + broadcasts glol:avatar-change for cover & MP.
    dispatched.length = 0
    assert.equal(equipOutfitItem('top_daily_neochinese'), true)
    assert.equal(getGameState().wardrobe.equipped.top, 'top_daily_neochinese')
    assert.equal(sanitizeAvatar(JSON.parse(storage.getItem(AVATAR_KEY)))?.outfit?.top, 'top_daily_neochinese')
    assert.equal(heroAvatar().outfit.top, 'top_daily_neochinese')
    assert.ok(dispatched.some((e) => e.type === 'glol:avatar-change' && e.detail?.outfit?.top === 'top_daily_neochinese'))

    // Multi-slot atomic equipOutfit updates cleanly and rejects unowned paid pieces.
    assert.equal(equipOutfit({top: 'top_guochao_pankou'}), false, 'unowned paid top rejected by commerce')
    assert.equal(
      equipOutfit({top: 'top_daily_layered', bottom: 'bottom_daily_raw_straight'}),
      true,
    )
    assert.equal(getGameState().wardrobe.equipped.top, 'top_daily_layered')
    assert.equal(getGameState().wardrobe.equipped.bottom, 'bottom_daily_raw_straight')
    assert.equal(heroAvatar().outfit.bottom, 'bottom_daily_raw_straight')

    // P1 regression: stale prefetched cloud avatar must NOT roll back unpushed local outfit for the same character.
    const staleCloudAvatar = {...defaultAvatar(1700000003000), outfit: starterOutfit('basic')}
    const localNewOutfit = {...outfitA, top: 'top_daily_neochinese'}
    const cachedLocalAvatar = {...defaultAvatar(1700000003000), outfit: localNewOutfit}
    const sameCharPlan = resolveSignInAvatarSync(staleCloudAvatar, cachedLocalAvatar, localNewOutfit)
    assert.equal(sameCharPlan.outfit.top, 'top_daily_neochinese', 'same character keeps local wardrobe.equipped')
    assert.equal(sameCharPlan.avatar.outfit?.top, 'top_daily_neochinese')
    assert.equal(sameCharPlan.trustCloudOwned, false)

    // Different/fresh browser (no cached avatar) adopts cloud outfit cleanly.
    const cloudCustomAvatar = {...defaultAvatar(1700000009999), outfit: outfitA}
    const freshDevicePlan = resolveSignInAvatarSync(cloudCustomAvatar, undefined, starterOutfit('basic'))
    assert.deepEqual(freshDevicePlan.outfit, outfitA)
    assert.equal(freshDevicePlan.trustCloudOwned, true)

    // resolveAvatarOutfit blocks NPC-only uniforms from avatar.outfit while allowing explicit cover overrides.
    const npcAttempt = resolveAvatarOutfit({
      ...defaultAvatar(1),
      outfit: {top: 'top_traffic_police_shirt', bottom: 'bottom_daily_linen_wide'},
    })
    assert.equal(npcAttempt.top, 'top_default_tee', 'NPC-only top in avatar.outfit falls back to starter')
    assert.equal(npcAttempt.bottom, 'bottom_daily_linen_wide')
    const coverOverride = resolveAvatarOutfit(defaultAvatar(1), COVER_HERO_OUTFIT)
    assert.equal(coverOverride.top, 'top_cover_dusk', 'explicit cover hero override still works')
  } finally {
    unsub()
    setSaveStorageForTest(null)
    if (prevStorage === undefined) delete globalThis.localStorage
    else globalThis.localStorage = prevStorage
    if (prevWindow === undefined) delete globalThis.window
    else globalThis.window = prevWindow
    if (prevCustomEvent === undefined) delete globalThis.CustomEvent
    else globalThis.CustomEvent = prevCustomEvent
  }
})
