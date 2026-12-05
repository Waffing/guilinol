/**
 * 存档 schema 与版本迁移（IDOK-935），前后端共用。
 *
 * 读取任何来源的存档（本地 `glol.save.v1`、云端 `player_saves.payload_json`）都先经过 `migrateSave`：
 * 识别版本 → 按 v1→v2→… 链式执行纯函数迁移 → 得到最新版本的对象。之后：
 *  - 客户端 `web/src/game/save.ts` 的 `sanitizeSave` 再逐字段清洗、补默认值；
 *  - 服务端 `lib/cloud-save.ts` 用 `checkSaveV2` 校验提交的存档。
 *
 * 规则（见 docs/cloud-save.md「存档 schema 与迁移」）：
 *  - 只增加带默认值的可选字段：不升版本，但要在 `SAVE_V2_FIELDS` 登记，并在 scripts/fixtures/saves/ 加样本。
 *  - 改名、改含义、改单位、删除字段：升 `SAVE_SCHEMA_VERSION`，在 `SAVE_MIGRATIONS` 加一步迁移函数和样本。
 */

export const SAVE_SCHEMA_VERSION = 2
/** 云存档请求体和数据库 payload 的上限，字节。 */
export const SAVE_MAX_BYTES = 65_536
/** 钱的上限，与 web/src/game/catalog.ts `MAX_SAFE_MONEY` 一致。 */
export const SAVE_MAX_MONEY = 99_999_999

type Obj = Record<string, unknown>

const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v)
const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [])
const uniq = (list: string[]) => [...new Set(list)]

/**
 * v1：docs/plan-2.md 最初的游客存档（2026-11-21 之前），没有 `schemaVersion` 或为 1。
 * IDOK-123/128 的任务分支还会把领奖记录写在顶层别名里。
 */
export interface SaveV1 {
  schemaVersion?: 1
  money?: number
  owned?: string[]
  spotsFound?: string[]
  missionsDone?: string[]
  updatedAt?: number
  /** 别名，v2 起为 `economy.claimedSpotBounties`。 */
  spotsClaimed?: string[]
  /** 别名，v2 起为 `economy.claimedMissionFirstClear`。 */
  firstClearClaimed?: string[]
  /** 别名，v2 起为 `economy.missionHistory`。 */
  missionHistory?: Record<string, {count: number; lastAt: number}>
}

/**
 * v2：IDOK-122（2026-11-21）起的存档。这里只约束共用的骨架；
 * 各玩法块（fishing、cards、achievements…）的细节由客户端各自的 read/sanitize 函数负责。
 */
export interface SaveV2Envelope {
  schemaVersion: 2
  money: number
  owned: string[]
  spotsFound: string[]
  missionsDone: string[]
  updatedAt: number
  wardrobe: {ownedItemIds: string[]; ownedPresetIds: string[]; [k: string]: unknown}
  economy?: Obj
  [k: string]: unknown
}

/**
 * v2 顶层字段登记表：字段 → 加入时间与来源。新增顶层字段必须登记在这里，
 * `npm run test:save` 会检查 `createDefaultSave()` 的字段和本表一致，且最新样本覆盖全部字段。
 * `optional: true` 表示读取时可以缺省（老存档没有），由客户端补默认值。
 */
export const SAVE_V2_FIELDS: Readonly<Record<string, {since: string; optional?: true}>> = {
  schemaVersion: {since: '2026-11-21 IDOK-122'},
  money: {since: 'v1'},
  owned: {since: 'v1'},
  spotsFound: {since: 'v1'},
  missionsDone: {since: 'v1'},
  updatedAt: {since: 'v1'},
  wardrobe: {since: '2026-11-21 IDOK-122'},
  garage: {since: '2026-11-21 IDOK-122'},
  economy: {since: '2026-11-21 IDOK-122'},
  saveMeta: {since: '2026-11-21 IDOK-122'},
  'glol.avatar.v1': {since: '2026-11-22 IDOK-136', optional: true},
  packs: {since: '2026-11-25 IDOK-289', optional: true},
  fishing: {since: '2026-11-25 IDOK-337', optional: true},
  achievements: {since: '2026-11-29 IDOK-643', optional: true},
  cards: {since: '2026-11-30 cards', optional: true},
  onboarding: {since: '2026-12-04 IDOK-903', optional: true},
  checkpoints: {since: '2026-12-05 IDOK-501', optional: true},
}

/** 识别版本：非对象返回 null；缺省或 1 视为 v1；其余返回声明的整数版本（可能大于当前版本）。 */
export function detectSaveVersion(raw: unknown): number | null {
  if (!isObj(raw)) return null
  const v = raw.schemaVersion
  if (v === undefined || v === null || v === 1) return 1
  return typeof v === 'number' && Number.isSafeInteger(v) && v > 0 ? v : null
}

/** v1 → v2：把顶层别名并入 `economy` 的正式字段，删除别名，写上版本号。纯函数，不改入参。 */
export function migrateV1ToV2(raw: Obj): Obj {
  const {spotsClaimed, firstClearClaimed, missionHistory, ...rest} = raw
  const eco: Obj = isObj(rest.economy) ? {...rest.economy} : {}
  const bounties = uniq([...strings(eco.claimedSpotBounties), ...strings(eco.spotsClaimed), ...strings(spotsClaimed)])
  const firstClear = uniq([...strings(eco.claimedMissionFirstClear), ...strings(eco.firstClearClaimed), ...strings(firstClearClaimed)])
  delete eco.spotsClaimed
  delete eco.firstClearClaimed
  if (bounties.length) eco.claimedSpotBounties = bounties
  if (firstClear.length) eco.claimedMissionFirstClear = firstClear
  if (!isObj(eco.missionHistory) && isObj(missionHistory)) eco.missionHistory = {...missionHistory}
  const out: Obj = {...rest, schemaVersion: 2}
  if (Object.keys(eco).length || isObj(rest.economy)) out.economy = eco
  return out
}

/** 迁移链：键是起始版本，函数把它升一级。新增版本时在这里加一项。 */
export const SAVE_MIGRATIONS: Readonly<Record<number, (raw: Obj) => Obj>> = {
  1: migrateV1ToV2,
}

export type MigrateResult =
  | {ok: true; save: Obj; from: number; steps: number[]}
  | {ok: false; reason: 'not_object' | 'bad_version' | 'newer_version'; from?: number}

/**
 * 把任意已解析的存档迁移到 `SAVE_SCHEMA_VERSION`。只做结构迁移，不清洗数值。
 * 比当前版本新的存档返回 `newer_version`，调用方决定是否尽力读取（不要直接覆盖写回）。
 */
export function migrateSave(raw: unknown): MigrateResult {
  if (!isObj(raw)) return {ok: false, reason: 'not_object'}
  const from = detectSaveVersion(raw)
  if (from === null) return {ok: false, reason: 'bad_version'}
  if (from > SAVE_SCHEMA_VERSION) return {ok: false, reason: 'newer_version', from}
  let save: Obj = raw
  const steps: number[] = []
  for (let v = from; v < SAVE_SCHEMA_VERSION; v++) {
    const step = SAVE_MIGRATIONS[v]
    if (!step) return {ok: false, reason: 'bad_version', from}
    save = step(save)
    steps.push(v)
  }
  return {ok: true, save, from, steps}
}

/** 是否为游戏存档（有钱）。线上有一批只存了头像和衣柜、没有 `money` 的行，它们不算游戏存档。 */
export function isGameSave(raw: unknown): boolean {
  return isObj(raw) && typeof raw.money === 'number'
}

/**
 * 校验客户端提交的 v2 存档骨架。通过返回 null，否则返回原因。
 * `nowMs` 用于拒绝来自未来 5 分钟以后的 `updatedAt`。
 */
export function checkSaveV2(raw: unknown, nowMs = Date.now()): string | null {
  if (!isObj(raw)) return 'not_object'
  if (raw.schemaVersion !== SAVE_SCHEMA_VERSION) return 'schema_version'
  const money = raw.money
  if (typeof money !== 'number' || !Number.isSafeInteger(money) || money < 0 || money > SAVE_MAX_MONEY) return 'money'
  const w = raw.wardrobe
  if (!isObj(w) || !Array.isArray(w.ownedItemIds) || !Array.isArray(w.ownedPresetIds)) return 'wardrobe'
  for (const k of ['owned', 'spotsFound', 'missionsDone'] as const)
    if (raw[k] !== undefined && !Array.isArray(raw[k])) return k
  const at = raw.updatedAt
  if (typeof at !== 'number' || !Number.isSafeInteger(at) || at <= 0 || at > nowMs + 300_000) return 'updated_at'
  if (raw.economy !== undefined && !isObj(raw.economy)) return 'economy'
  return null
}
