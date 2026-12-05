/**
 * IDOK-501 存档点的纯数据逻辑（无 DOM、无 store 依赖），`save.ts` 直接调用。
 * 放在 `web/src/game/` 而不是根 `lib/`：CI 的 route-perf 只构建 `web/`，`lib/` 会取 main 上的旧版本，
 * 新增在 `lib/` 的文件会导致那边构建失败（第二轮审核意见 1）。
 */
import {CHECKPOINT_IDS} from './checkpoints'

export interface CheckpointRecord {
  id: string
  at: number
}

export interface CheckpointsSaveBlock {
  records: CheckpointRecord[]
  activeId: string | null
  /** 删除墓碑：id → 删除时刻。合并时比记录新就丢弃该记录。 */
  removed: Record<string, number>
}

export const CHECKPOINT_LIMIT = 16

/** 目录 id 白名单由 `lib/checkpoints.ts` 单一生成，不再手写（评审意见 7）。 */
export const VALID_CHECKPOINT_IDS: ReadonlySet<string> = new Set(CHECKPOINT_IDS)

export function emptyCheckpoints(): CheckpointsSaveBlock {
  return {records: [], activeId: null, removed: {}}
}

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v)

/** 消毒：丢弃未知 id、非法时刻、已删除（墓碑更新）的记录，按时刻升序并裁剪到上限。 */
export function sanitizeCheckpoints(raw: unknown): CheckpointsSaveBlock {
  const block = emptyCheckpoints()
  if (!isPlainObject(raw)) return block

  const rawRemoved = isPlainObject(raw.removed) ? raw.removed : {}
  for (const [id, at] of Object.entries(rawRemoved)) {
    if (!VALID_CHECKPOINT_IDS.has(id)) continue
    if (typeof at !== 'number' || !Number.isFinite(at) || at <= 0) continue
    block.removed[id] = Math.trunc(at)
  }

  const rawRecords = Array.isArray(raw.records) ? raw.records : []
  const byId = new Map<string, CheckpointRecord>()
  for (const entry of rawRecords) {
    if (!isPlainObject(entry)) continue
    const {id, at} = entry
    if (typeof id !== 'string' || !VALID_CHECKPOINT_IDS.has(id)) continue
    if (typeof at !== 'number' || !Number.isFinite(at) || at <= 0) continue
    const stamp = Math.trunc(at)
    // 墓碑晚于记录 = 这条已被删掉，不再复活。
    if ((block.removed[id] ?? -Infinity) >= stamp) continue
    const prev = byId.get(id)
    if (!prev || stamp >= prev.at) byId.set(id, {id, at: stamp})
  }
  block.records = [...byId.values()].sort((a, b) => a.at - b.at).slice(-CHECKPOINT_LIMIT)

  const active = raw.activeId
  if (typeof active === 'string' && block.records.some(r => r.id === active)) block.activeId = active
  else block.activeId = block.records.length ? block.records[block.records.length - 1].id : null
  return block
}

/**
 * 云/本地合并：按记录时刻取并集（同 id 取更新），墓碑取较晚者并裁掉更新的记录；
 * 活跃点取「最后记录时刻更新」那一侧，失效则回退到最新记录（评审意见 6）。
 */
export function mergeCheckpoints(
  local: CheckpointsSaveBlock,
  cloud: CheckpointsSaveBlock,
): CheckpointsSaveBlock {
  const merged = emptyCheckpoints()

  for (const [id, at] of [...Object.entries(cloud.removed), ...Object.entries(local.removed)]) {
    if (!VALID_CHECKPOINT_IDS.has(id)) continue
    const prev = merged.removed[id]
    if (prev === undefined || at > prev) merged.removed[id] = at
  }

  const byId = new Map<string, CheckpointRecord>()
  for (const record of [...cloud.records, ...local.records]) {
    if (!VALID_CHECKPOINT_IDS.has(record.id)) continue
    if ((merged.removed[record.id] ?? -Infinity) >= record.at) continue
    const prev = byId.get(record.id)
    if (!prev || record.at >= prev.at) byId.set(record.id, {...record})
  }
  merged.records = [...byId.values()].sort((a, b) => a.at - b.at).slice(-CHECKPOINT_LIMIT)

  const lastAt = (list: CheckpointRecord[]) => (list.length ? list[list.length - 1].at : -Infinity)
  const pick = lastAt(local.records) >= lastAt(cloud.records) ? local.activeId : cloud.activeId
  merged.activeId =
    pick && merged.records.some(r => r.id === pick)
      ? pick
      : merged.records.length
        ? merged.records[merged.records.length - 1].id
        : null
  return merged
}

/** 记录（或重记）一个点：刷新时刻、置为活跃、清掉它的墓碑。返回新块。 */
export function withRecordedCheckpoint(block: CheckpointsSaveBlock, id: string, nowMs: number): CheckpointsSaveBlock {
  if (!VALID_CHECKPOINT_IDS.has(id)) return block
  const at = Math.trunc(nowMs)
  const removed = {...block.removed}
  delete removed[id]
  const records = block.records.filter(r => r.id !== id).concat({id, at})
  return {
    records: records.sort((a, b) => a.at - b.at).slice(-CHECKPOINT_LIMIT),
    activeId: id,
    removed,
  }
}

/** 切换活跃点；点未记录则原样返回。 */
export function withActiveCheckpoint(block: CheckpointsSaveBlock, id: string): CheckpointsSaveBlock {
  if (!block.records.some(r => r.id === id)) return block
  if (block.activeId === id) return block
  return {...block, activeId: id}
}

/** 删除：留墓碑（时间取 nowMs，保证比记录新），并按需回退活跃点。id 省略 = 清空全部。 */
export function withClearedCheckpoints(
  block: CheckpointsSaveBlock,
  nowMs: number,
  id?: string,
): CheckpointsSaveBlock {
  const at = Math.trunc(nowMs)
  if (id === undefined) {
    const removed = {...block.removed}
    for (const record of block.records) removed[record.id] = at
    return {records: [], activeId: null, removed}
  }
  const records = block.records.filter(r => r.id !== id)
  const activeId =
    block.activeId === id ? (records.length ? records[records.length - 1].id : null) : block.activeId
  return {records, activeId, removed: {...block.removed, [id]: at}}
}
