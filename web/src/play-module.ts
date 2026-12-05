// 副玩法统一接口（IDOK-930）。说明见 docs/play-modules.md。
import type {GameSystem} from './game-loop'

/** 模块占用的资源。`owner: 'module'` 表示退出时由模块自己的 dispose 释放；`shared` 表示复用全局缓存，不在退出时释放。 */
export interface PlayResources {
  owner: 'module' | 'shared'
  /** `own`：模块自建 WebGLRenderer，dispose 必须 renderer.dispose() + forceContextLoss()。 */
  renderer?: 'main' | 'own' | 'none'
  textures?: readonly string[]
  models?: readonly string[]
}

export interface PlayModule<Ctx = void> {
  readonly name: string
  /** 同组同时只允许一个模块；不填等于 name。不同组可以并存。 */
  readonly group?: string
  readonly resources?: PlayResources
  /** 城市暂停（菜单、牌局盖住全城、主画布丢上下文）时仍调用 update。纯模拟不要开。 */
  readonly runsWhileCityPaused?: boolean
  enter?(ctx: Ctx): void
  exit?(): void
  fixedUpdate?(dt: number): void
  update?(dt: number, alpha: number): void
  dispose?(): void
}

export interface MemorySample { geometries: number; textures: number; heapBytes?: number }
export interface ExitRecord { name: string; at: number; ms: number; before: MemorySample; after: MemorySample; geometries: number; textures: number; heapBytes?: number }

interface Active { module: PlayModule<any>; group: string; before: MemorySample; enteredAt: number }

export function createPlayModules(options: {memory?: () => MemorySample | undefined; now?: () => number; onError?: (name: string, error: unknown) => void} = {}) {
  let memory = options.memory
  const now = options.now ?? (() => performance.now())
  const onError = options.onError ?? ((name, error) => console.error(`[play] ${name} failed; exiting it`, error))
  const active: Active[] = []
  const records: ExitRecord[] = []
  let lastPaused = 0
  const sample = (): MemorySample => memory?.() ?? {geometries: 0, textures: 0}

  function find(name: string) { return active.findIndex(entry => entry.module.name === name) }
  function exitAt(index: number) {
    const [entry] = active.splice(index, 1)
    const {module} = entry
    try { module.exit?.() } catch (error) { onError(module.name, error) }
    try { module.dispose?.() } catch (error) { onError(module.name, error) }
    const after = sample()
    const record: ExitRecord = {
      name: module.name, at: now(), ms: now() - entry.enteredAt, before: entry.before, after,
      geometries: after.geometries - entry.before.geometries, textures: after.textures - entry.before.textures,
    }
    if (after.heapBytes !== undefined && entry.before.heapBytes !== undefined) record.heapBytes = after.heapBytes - entry.before.heapBytes
    records.push(record)
    if (records.length > 200) records.shift()
    return record
  }
  function run(entry: Active, call: () => void) {
    try { call() } catch (error) {
      onError(entry.module.name, error)
      const index = active.indexOf(entry)
      if (index >= 0) exitAt(index)
    }
  }

  const system: GameSystem = {
    fixedUpdate(dt) { for (const entry of active.slice()) if (entry.module.fixedUpdate) run(entry, () => entry.module.fixedUpdate!(dt)) },
    update(dt, alpha) { lastPaused = 0; for (const entry of active.slice()) if (entry.module.update) run(entry, () => entry.module.update!(dt, alpha)) },
  }

  return {
    /** 主循环注册到 `gameplay` 键。 */
    system,
    configure(next: {memory?: () => MemorySample | undefined}) { if (next.memory) memory = next.memory },
    /** 进入模块：同组（含同名的旧实例）已有模块先 exit 再 enter。同一对象重复进入是空操作并返回 false。 */
    enter<Ctx>(module: PlayModule<Ctx>, ctx: Ctx): boolean {
      if (active.some(entry => entry.module === module)) return false
      const same = find(module.name)
      if (same >= 0) exitAt(same)
      const group = module.group ?? module.name
      for (let i = active.length - 1; i >= 0; i--) if (active[i].group === group) exitAt(i)
      const entry: Active = {module, group, before: sample(), enteredAt: now()}
      active.push(entry)
      try { module.enter?.(ctx) } catch (error) {
        onError(module.name, error)
        exitAt(active.indexOf(entry))
        return false
      }
      return true
    },
    /** 退出并释放；返回本次资源检查记录。未激活返回 undefined。模块自己调用时传对象，避免误退同名的新实例。 */
    exit(target: string | PlayModule<any>): ExitRecord | undefined {
      const index = typeof target === 'string' ? find(target) : active.findIndex(entry => entry.module === target)
      return index >= 0 ? exitAt(index) : undefined
    },
    exitAll() { while (active.length) exitAt(active.length - 1) },
    isActive(name: string) { return find(name) >= 0 },
    active() { return active.map(entry => entry.module.name) },
    /** 城市不推进的帧（暂停、牌局、主画布丢失）：只调用 runsWhileCityPaused 的模块。nowMs 为 rAF 时间戳。 */
    pausedFrame(nowMs: number) {
      const dt = lastPaused ? Math.max(0, Math.min(.1, (nowMs - lastPaused) / 1000)) : 0
      lastPaused = nowMs
      for (const entry of active.slice()) if (entry.module.runsWhileCityPaused && entry.module.update) run(entry, () => entry.module.update!(dt, 0))
    },
    /** 最近的退出记录（最多 200 条），供验收脚本读取。 */
    records() { return records.slice() },
    clearRecords() { records.length = 0 },
  }
}
export type PlayModules = ReturnType<typeof createPlayModules>

/** 全局唯一的模块管理器；main.ts 把 `playModules.system` 注册到主循环的 `gameplay` 键。 */
export const playModules = createPlayModules()
