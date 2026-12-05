// 分系统耗时（docs/perf-budget.md §4）：字段顺序与主循环一致，`main` 是整帧合计。
// 窗口缓冲在创建时一次分配，逐帧写入不再分配内存。
export const systemFields = ['input', 'player', 'physics', 'traffic', 'gameplay', 'npc', 'camera', 'stream', 'env', 'render', 'ui', 'main'] as const
export type SystemField = typeof systemFields[number]
export type SystemFrame = Float64Array
const count = systemFields.length

export function createSystemFrame(): SystemFrame { return new Float64Array(count) }

/** 10 秒窗口：每帧 push 一次，summary() 给出各系统 p95（毫秒，保留 1 位小数）并清空。 */
export function createSystemWindow(capacity = 2400) {
  const samples = new Float64Array(capacity * count)
  const column = new Float64Array(capacity)
  let size = 0
  return {
    get size() { return size },
    push(frame: SystemFrame) {
      if (size >= capacity) return
      samples.set(frame, size * count)
      size++
    },
    summary(): Record<SystemField, number> | null {
      if (!size) return null
      const out = {} as Record<SystemField, number>
      const rank = Math.max(0, Math.ceil(size * .95) - 1)
      for (let f = 0; f < count; f++) {
        for (let i = 0; i < size; i++) column[i] = samples[i * count + f]
        const sorted = column.subarray(0, size).sort()
        out[systemFields[f]] = Math.round(Math.max(0, sorted[rank]) * 10) / 10
      }
      size = 0
      return out
    },
  }
}

/** ?debug 面板用的指数平滑：每帧向新值靠近 `weight`。 */
export function smoothSystems(into: SystemFrame, frame: SystemFrame, weight = .1) {
  for (let f = 0; f < count; f++) into[f] += (frame[f] - into[f]) * weight
}
