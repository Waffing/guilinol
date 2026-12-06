// IDOK-935 存档 schema 与迁移测试：npm run test:save
// 样本在 scripts/fixtures/saves/：prod-* 为线上真实存档（去标识），v1-* / v2-* 为按历史结构构造的样本，bad-* 为异常样本。
import assert from 'node:assert/strict'
import {test} from 'node:test'
import {readFileSync, readdirSync} from 'node:fs'
import {
  SAVE_MAX_BYTES, SAVE_SCHEMA_VERSION, SAVE_V2_FIELDS, SAVE_MIGRATIONS,
  checkSaveV2, detectSaveVersion, isGameSave, migrateSave,
} from '../lib/save-schema.ts'
import {cloudSave} from '../lib/cloud-save.ts'
import {
  SAVE_CORRUPT_BACKUP_KEY, SAVE_NEWER_BACKUP_KEY, SAVE_STORAGE_KEY, createDefaultSave, loadLocalSave, sanitizeSave, validateCloudPayload,
} from '../web/src/game/save.ts'

const DIR = new URL('./fixtures/saves/', import.meta.url)
const files = readdirSync(DIR).sort()
const text = name => readFileSync(new URL(name, DIR), 'utf8')
const valid = files.filter(f => !f.startsWith('bad-')).map(name => ({name, raw: JSON.parse(text(name))}))
const games = valid.filter(f => isGameSave(f.raw))
const NOW = 1_800_000_000_000
const clone = v => JSON.parse(JSON.stringify(v))
const memoryStorage = (init = {}) => {
  const map = new Map(Object.entries(init))
  return {getItem: k => (map.has(k) ? map.get(k) : null), setItem: (k, v) => void map.set(k, String(v)), removeItem: k => void map.delete(k), map}
}

test('每个历史版本至少有一份样本，最新样本覆盖全部登记字段', () => {
  for (let v = 1; v <= SAVE_SCHEMA_VERSION; v++)
    assert.ok(valid.some(f => detectSaveVersion(f.raw) === v), `缺少 v${v} 样本`)
  const prod = files.filter(f => f.startsWith('prod-'))
  assert.ok(prod.length >= 5, '线上真实样本不足')
  const current = JSON.parse(text(`v${SAVE_SCHEMA_VERSION}-current.json`))
  for (const key of Object.keys(SAVE_V2_FIELDS)) assert.ok(key in current, `v${SAVE_SCHEMA_VERSION}-current.json 缺字段 ${key}`)
  for (const key of Object.keys(current)) assert.ok(key in SAVE_V2_FIELDS, `v${SAVE_SCHEMA_VERSION}-current.json 有未登记字段 ${key}`)
})

test('createDefaultSave 的顶层字段都已登记（新增字段要同时登记并补样本）', () => {
  const required = Object.entries(SAVE_V2_FIELDS).filter(([, v]) => !v.optional).map(([k]) => k)
  const fresh = Object.keys(createDefaultSave(NOW))
  for (const key of fresh) assert.ok(key in SAVE_V2_FIELDS, `新顶层字段 ${key} 未在 lib/save-schema.ts SAVE_V2_FIELDS 登记`)
  for (const key of required) assert.ok(fresh.includes(key), `必需字段 ${key} 不在默认存档里`)
})

test('迁移链连续，每一步是不改入参的纯函数', () => {
  for (let v = 1; v < SAVE_SCHEMA_VERSION; v++) assert.equal(typeof SAVE_MIGRATIONS[v], 'function', `缺少 v${v}→v${v + 1}`)
  for (const {name, raw} of valid) {
    const before = clone(raw)
    const a = migrateSave(raw), b = migrateSave(clone(raw))
    assert.ok(a.ok, name)
    assert.deepEqual(raw, before, `${name}：迁移改了入参`)
    assert.deepEqual(a, b, `${name}：迁移结果不确定`)
    assert.equal(a.save.schemaVersion, SAVE_SCHEMA_VERSION, name)
  }
})

test('所有样本迁移到最新版本，钱、拥有物、任务进度不丢', () => {
  for (const {name, raw} of games) {
    const {save} = sanitizeSave(clone(raw), NOW)
    const eco = raw.economy ?? {}
    assert.equal(save.money, raw.money, `${name} money`)
    for (const k of raw.owned ?? []) assert.ok(save.owned.includes(k), `${name} owned ${k}`)
    assert.deepEqual(new Set(save.spotsFound), new Set(raw.spotsFound ?? []), `${name} spotsFound`)
    assert.deepEqual(new Set(save.missionsDone), new Set(raw.missionsDone ?? []), `${name} missionsDone`)
    for (const k of [...(eco.claimedSpotBounties ?? []), ...(raw.spotsClaimed ?? [])])
      assert.ok(save.economy.claimedSpotBounties.includes(k), `${name} bounty ${k}`)
    for (const k of [...(eco.claimedMissionFirstClear ?? []), ...(raw.firstClearClaimed ?? [])])
      assert.ok(save.economy.claimedMissionFirstClear.includes(k), `${name} firstClear ${k}`)
    for (const [m, h] of Object.entries(eco.missionHistory ?? raw.missionHistory ?? {}))
      assert.ok((save.economy.missionHistory[m]?.count ?? 0) >= h.count, `${name} missionHistory ${m}`)
    assert.equal(save.economy.helicopterTours, eco.helicopterTours ?? 0, `${name} helicopterTours`)
    for (const id of Object.keys(raw.garage?.vehicles ?? {})) assert.ok(save.garage.vehicles[id], `${name} vehicle ${id}`)
    for (const [id, v] of Object.entries(raw.garage?.vehicles ?? {}))
      for (const x of v.ownedVisualIds ?? []) assert.ok(save.garage.vehicles[id]?.ownedVisualIds.includes(x), `${name} vehicle ${id} visual ${x}`)
    for (const id of raw.wardrobe?.ownedItemIds ?? []) assert.ok(save.wardrobe.ownedItemIds.includes(id), `${name} wardrobe ${id}`)
    if (raw.fishing) assert.equal(save.fishing.bag.length, raw.fishing.bag.length, `${name} fishing bag`)
    if (raw.achievements) assert.equal(save.achievements.points, raw.achievements.points, `${name} achievement points`)
    if (raw.packs) assert.equal(save.packs.length, raw.packs.length, `${name} packs`)
    if (raw.checkpoints) assert.equal(save.checkpoints.records.length, raw.checkpoints.records.length, `${name} checkpoints`)
    // 写回后再读一遍完全一致；服务端校验通过；不超过云存档上限。
    assert.deepEqual(clone(sanitizeSave(clone(save), NOW).save), clone(save), `${name} 不幂等`)
    assert.equal(checkSaveV2(save, NOW), null, `${name} 服务端校验不通过`)
    assert.ok(Buffer.byteLength(JSON.stringify(save)) <= SAVE_MAX_BYTES, `${name} 超过 64 KiB`)
  }
})

test('v1：顶层别名并入 economy，owned 里的个人电动车补进车库', () => {
  const a = sanitizeSave(JSON.parse(text('v1-aliases.json')), NOW)
  assert.equal(a.migratedFrom, 'v1')
  assert.deepEqual(a.save.economy.claimedSpotBounties.sort(), ['elephant', 'fubo'])
  assert.deepEqual(a.save.economy.claimedMissionFirstClear, ['mifen_first'])
  assert.equal(a.save.economy.missionHistory.mifen_first.count, 3)
  assert.ok(Object.values(a.save.garage.vehicles).some(v => v.modelId === 'city_range'))
  const m = migrateSave(JSON.parse(text('v1-aliases.json')))
  assert.ok(m.ok && !('spotsClaimed' in m.save) && !('firstClearClaimed' in m.save) && !('missionHistory' in m.save))
  const p = sanitizeSave(JSON.parse(text('v1-plan2.json')), NOW).save
  assert.ok(Object.values(p.garage.vehicles).some(v => v.modelId === 'lijiang_light'))
})

test('损坏样本：备份原文并重置为默认存档，不抛错', () => {
  for (const name of ['bad-truncated.txt', 'bad-array-root.txt', 'bad-null.txt']) {
    const raw = text(name)
    const storage = memoryStorage({[SAVE_STORAGE_KEY]: raw})
    const result = loadLocalSave(storage, NOW)
    assert.equal(result.corruptBackedUp, true, name)
    assert.equal(result.source, 'default', name)
    assert.equal(storage.map.get(SAVE_CORRUPT_BACKUP_KEY), raw, `${name} 未备份`)
    assert.equal(checkSaveV2(JSON.parse(storage.map.get(SAVE_STORAGE_KEY)), NOW), null, `${name} 重置后的存档无效`)
  }
})

test('缺字段、类型错误、数值溢出：读出合法存档，不抛错', () => {
  for (const name of ['bad-missing-fields.json', 'bad-wrong-types.json', 'bad-money-overflow.json']) {
    const storage = memoryStorage({[SAVE_STORAGE_KEY]: text(name)})
    const {save} = loadLocalSave(storage, NOW)
    assert.equal(checkSaveV2(save, NOW), null, name)
    assert.ok(Number.isSafeInteger(save.money) && save.money >= 0, name)
  }
  assert.equal(sanitizeSave(JSON.parse(text('bad-money-overflow.json')), NOW).save.money <= 99_999_999, true)
})

test('比当前新的版本：迁移返回 newer_version，服务端拒收', () => {
  const raw = JSON.parse(text('bad-newer-version.json'))
  assert.deepEqual(migrateSave(raw), {ok: false, reason: 'newer_version', from: 3})
  assert.equal(checkSaveV2(raw, NOW), 'schema_version')
  assert.equal(sanitizeSave(raw, NOW).newer, true)
  // 客户端尽力读取，并在覆盖前把原文备份到 glol.save.v1.newer。
  const storage = memoryStorage({[SAVE_STORAGE_KEY]: text('bad-newer-version.json')})
  const {save} = loadLocalSave(storage, NOW)
  assert.equal(save.money, 5000)
  assert.equal(storage.map.get(SAVE_NEWER_BACKUP_KEY), text('bad-newer-version.json'))
})

test('清洗代码抛错时按损坏处理，不白屏', () => {
  const raw = JSON.parse(text('v2-current.json'))
  Object.defineProperty(raw, 'money', {enumerable: true, get() { throw new Error('boom') }})
  const textRaw = '{"schemaVersion":2,"money":1}'
  const storage = memoryStorage({[SAVE_STORAGE_KEY]: textRaw})
  const parse = JSON.parse
  JSON.parse = (t, ...rest) => (t === textRaw ? raw : parse(t, ...rest))
  try {
    const result = loadLocalSave(storage, NOW)
    assert.equal(result.corruptBackedUp, true)
    assert.equal(storage.map.get(SAVE_CORRUPT_BACKUP_KEY), textRaw)
  } finally {
    JSON.parse = parse
  }
})

test('客户端读取 v1 时标记迁移来源并写回最新版本', () => {
  const storage = memoryStorage({[SAVE_STORAGE_KEY]: text('v1-aliases.json')})
  const result = loadLocalSave(storage, NOW)
  assert.equal(result.migratedFrom, 'v1')
  assert.equal(JSON.parse(storage.map.get(SAVE_STORAGE_KEY)).schemaVersion, SAVE_SCHEMA_VERSION)
})

test('超大样本：本地能读，云端超过 64 KiB 拒收', () => {
  const raw = JSON.parse(text('v2-current.json'))
  raw.junk = 'x'.repeat(80_000)
  raw.economy.txHistoryRing = Array.from({length: 5000}, (_, i) => ({...raw.economy.txHistoryRing[0], txId: `tx_${i}`}))
  assert.ok(JSON.stringify(raw).length > SAVE_MAX_BYTES)
  const {save} = loadLocalSave(memoryStorage({[SAVE_STORAGE_KEY]: JSON.stringify(raw)}), NOW)
  assert.equal(save.money, raw.money)
  assert.ok(JSON.stringify(save).length <= SAVE_MAX_BYTES, '清洗后应裁掉未知字段和超长流水')
  raw.missionsDone = Array.from({length: 8000}, (_, i) => `mission_${i}`)
  assert.deepEqual(validateCloudPayload(raw), {ok: false, reason: 'PAYLOAD_TOO_LARGE'})
})

// ---- 服务端 /api/me/save：用内存 DB 走真实处理函数 ----
function fakeEnv(row) {
  const state = {row, writes: []}
  const DB = {prepare(sql) {
    let args = []
    const stmt = {
      bind(...a) { args = a; return stmt },
      async first() {
        if (sql.includes('FROM sessions')) return sql.includes('banned_at<>0') ? null : {id: 'u1'}
        if (sql.includes('FROM player_saves')) return state.row
        return null
      },
      async run() {
        state.writes.push({sql, args})
        state.row = {payload_json: args[2], revision: (state.row?.revision ?? 0) + 1, updated_at: args[4]}
        return {meta: {changes: 1}}
      },
    }
    return stmt
  }}
  return {state, env: {DB}}
}
const call = (env, method, body, revision = 0) => cloudSave(new Request('https://glol.test/api/me/save', {
  method,
  headers: {Cookie: `glol_session=${'a'.repeat(64)}`, 'X-Save-Owner': 'u1', Origin: 'https://glol.test', 'If-Match': `"${revision}"`},
  ...(body === undefined ? {} : {body: typeof body === 'string' ? body : JSON.stringify(body)}),
}), env).then(r => r.json(), e => ({status: e.status, code: e.code}))

test('服务端读取：老版本行按迁移链返回，只有头像的行和损坏行返回 null', async () => {
  const v1 = text('v1-aliases.json')
  const got = await call(fakeEnv({payload_json: v1, revision: 3, updated_at: 1}).env, 'GET')
  assert.equal(got.save.schemaVersion, SAVE_SCHEMA_VERSION)
  assert.deepEqual(got.save.economy.claimedSpotBounties, ['elephant', 'fubo'])
  assert.equal(got.revision, 3)
  assert.equal((await call(fakeEnv({payload_json: text('prod-v2-avatar-only.json'), revision: 1, updated_at: 1}).env, 'GET')).save, null)
  assert.equal((await call(fakeEnv({payload_json: '{"money":', revision: 1, updated_at: 1}).env, 'GET')).save, null)
})

test('服务端写入：最新版本的样本都能写入并记录 schema_version，旧版本和新版本拒收', async () => {
  for (const {name, raw} of games) {
    const save = {...sanitizeSave(clone(raw), Date.now()).save, updatedAt: Date.now()}
    save.economy.helicopterTours = 0
    const {env, state} = fakeEnv(null)
    const got = await call(env, 'PUT', save)
    assert.equal(got.revision, 1, `${name}: ${JSON.stringify(got).slice(0, 120)}`)
    assert.equal(state.writes[0].args[1], SAVE_SCHEMA_VERSION)
  }
  const v1 = {...JSON.parse(text('v1-plan2.json')), updatedAt: Date.now()}
  assert.equal((await call(fakeEnv(null).env, 'PUT', v1)).status, 400)
  const newer = {...JSON.parse(text('v2-current.json')), schemaVersion: SAVE_SCHEMA_VERSION + 1, updatedAt: Date.now()}
  assert.equal((await call(fakeEnv(null).env, 'PUT', newer)).status, 400)
})
