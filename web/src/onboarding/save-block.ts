/**
 * 新手存档块（IDOK-903）：Guilin Pass 是否领过、新手首单免费是否用过。
 *
 * 只有「新角色第一次进城」那一刻才写入这个块（pass、ride 都是 pending）。老存档、老账号没有这个块，
 * 一律视为 Guilin Pass 已持有、没有免费单——所以改动对老玩家完全透明。
 * 合并规则只往前走：任一端领过卡就是领过，任一端用过免费单就是用过。
 */
export interface OnboardingSave {
  version: 1
  pass: 'pending' | 'held'
  ride: 'pending' | 'used'
  /** 写入时间（ms），只用于排查 */
  since: number
}

export function newcomerBlock(now: number): OnboardingSave {
  return {version: 1, pass: 'pending', ride: 'pending', since: now}
}

/** 坏字段按“已完成”处理：宁可少给一次免费单，也不让老玩家变回未激活。 */
export function readOnboarding(raw: unknown): OnboardingSave | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const data = raw as Partial<OnboardingSave>
  return {
    version: 1,
    pass: data.pass === 'pending' ? 'pending' : 'held',
    ride: data.ride === 'pending' ? 'pending' : 'used',
    since: typeof data.since === 'number' && Number.isSafeInteger(data.since) && data.since > 0 ? data.since : 0,
  }
}

export function mergeOnboarding(a: unknown, b: unknown): OnboardingSave | undefined {
  const x = readOnboarding(a), y = readOnboarding(b)
  if (!x || !y) return x ?? y
  return {
    version: 1,
    pass: x.pass === 'held' || y.pass === 'held' ? 'held' : 'pending',
    ride: x.ride === 'used' || y.ride === 'used' ? 'used' : 'pending',
    since: Math.min(x.since || y.since, y.since || x.since),
  }
}

/** 没有块 = 老玩家，默认已持有。 */
export const passHeld = (block: OnboardingSave | undefined) => !block || block.pass === 'held'
export const freeRidePending = (block: OnboardingSave | undefined) => block?.ride === 'pending'
