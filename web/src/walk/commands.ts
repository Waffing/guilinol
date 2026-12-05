// 角色（player）的命令队列（IDOK-929）。别的系统要改角色状态时只能在这里排一条命令，
// 由 walker 在自己的下一次帧更新开头（tickWalk）统一处理，不直接调 knockdown 单例或改角色体。
// 所有权表见 docs/game-loop.md「状态所有权」。
import type {KnockdownDirInput, KnockdownKind, KnockdownTriggerOptions} from './knockdown'

export type PlayerCommand =
  | {type: 'knockdown'; kind: KnockdownKind; dir: KnockdownDirInput; severity?: number; opts?: KnockdownTriggerOptions; source: string}

const queue: PlayerCommand[] = []
/** 同一帧最多排这么多条；超出丢最旧的，避免角色未激活时无限堆积。 */
const LIMIT = 16

function push(command: PlayerCommand) {
  queue.push(command)
  if (queue.length > LIMIT) queue.shift()
}

export const playerCommands = {
  /** 请角色摔倒（车撞、执勤剧情等）。是否真的摔由角色决定：已倒地、上车、执勤互斥时忽略。 */
  knockdown(source: string, kind: KnockdownKind, dir: KnockdownDirInput, severity?: number, opts?: KnockdownTriggerOptions) {
    push({type: 'knockdown', kind, dir, severity, opts, source})
  },
  /** 排队中的命令数（测试与调试用）。 */
  get pending() { return queue.length },
}

/** 只由 walker 调用：按排队顺序取出全部命令。 */
export function drainPlayerCommands(handle: (command: PlayerCommand) => void) {
  if (!queue.length) return
  const batch = queue.splice(0, queue.length)
  for (const command of batch) handle(command)
}

/** 角色不在场（未激活、换场景）时丢弃排队命令，不在下次进入时补摔。 */
export function clearPlayerCommands() { queue.length = 0 }
