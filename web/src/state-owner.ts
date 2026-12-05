// 状态所有权的开发期断言（IDOK-929）。所有权表见 docs/game-loop.md「状态所有权」。
//
// 每块核心状态只有一个拥有者，只有拥有者能写；别的系统通过拥有者的命令接口改。
// 写入者 = 最内层 withOwner() 声明的拥有者；没有声明时取主循环当前正在执行的系统。
// 只在 `?debug`（或测试里 setOwnershipChecks(true)）时检查，关闭时 checkWrite 只是一次布尔判断。
import {activeSystem, type SystemName} from './game-loop'

export type StateOwner = 'player' | 'traffic' | 'npc' | 'gameplay' | 'missions' | 'wallet' | 'net' | 'camera'

/** 主循环系统默认代表的拥有者：物理步属于角色（Rapier 世界里的角色体由 walker 拥有）。 */
const systemOwner: Partial<Record<SystemName, StateOwner>> = {
  input: 'player', gameplay: 'gameplay', player: 'player', physics: 'player', traffic: 'traffic', npc: 'npc', camera: 'camera',
}

export interface OwnershipViolation {
  state: string
  owner: StateOwner
  writer: string
  count: number
  /** 第一次越权写入的调用栈（截断）。 */
  stack: string
}

const query = typeof location === 'undefined' ? null : new URLSearchParams(location.search)
let enabled = !!query?.has('debug')
const stack: StateOwner[] = []
const violations = new Map<string, OwnershipViolation>()

export function setOwnershipChecks(on: boolean) { enabled = on }
export function ownershipChecksEnabled() { return enabled }

/** 以 owner 身份执行 fn：拥有者的命令处理、事件回调等主循环之外的入口用它声明身份。 */
export function withOwner<T>(owner: StateOwner, fn: () => T): T {
  stack.push(owner)
  try { return fn() } finally { stack.pop() }
}

export function currentWriter(): string {
  const declared = stack[stack.length - 1]
  if (declared) return declared
  const system = activeSystem()
  return system ? systemOwner[system] ?? system : 'outside-loop'
}

/** 拥有者的写入口调用：写入者不是 owner 时记一次越权，并在控制台报警（每个 state+writer 只报一次）。 */
export function checkWrite(state: string, owner: StateOwner): void {
  if (!enabled) return
  const writer = currentWriter()
  if (writer !== owner) reportViolation(state, owner, writer)
}

/** 拥有者自己判定的越权（例如没占座的玩法去摆乘客姿态）：owner 是状态拥有者，writer 是越权方。 */
export function reportViolation(state: string, owner: StateOwner, writer: string): void {
  if (!enabled) return
  const key = `${state}|${writer}`
  const seen = violations.get(key)
  if (seen) { seen.count++; return }
  const trace = (new Error().stack ?? '').split('\n').slice(2, 8).join('\n')
  violations.set(key, {state, owner, writer, count: 1, stack: trace})
  console.warn(`[ownership] ${writer} wrote ${state} (owner: ${owner}); send a command to the owner instead.\n${trace}`)
}

/**
 * 给拥有者的对象套上写入检查：methods 里列出的方法被调用前先 checkWrite。
 * 检查关闭时原样返回，不包任何东西。
 */
export function guardOwned<T extends object>(target: T, state: string, owner: StateOwner, methods: readonly (keyof T)[]): T {
  if (!enabled) return target
  for (const name of methods) {
    const original = target[name]
    if (typeof original !== 'function') continue
    ;(target as Record<keyof T, unknown>)[name] = function (this: unknown, ...args: unknown[]) {
      checkWrite(state, owner)
      return (original as (...a: unknown[]) => unknown).apply(this, args)
    }
  }
  return target
}

export function ownershipViolations(): OwnershipViolation[] { return [...violations.values()] }
export function resetOwnershipViolations() { violations.clear() }

if (enabled && typeof window !== 'undefined') {
  Object.assign(window, {__glolOwnership: {violations: ownershipViolations, reset: resetOwnershipViolations}})
}
