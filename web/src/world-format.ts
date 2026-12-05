// 世界包格式版本（IDOK-933）。唯一来源是 lib/world-format.json：管线写 current，客户端接受 clientMin..clientMax。
// 改 manifest 或分块格式时同一个 PR 里同时改这里和 docs/chunk-format.md 的「格式版本」表。
import format from '../../lib/world-format.json'

export const WORLD_FORMAT_MIN = format.clientMin
export const WORLD_FORMAT_MAX = format.clientMax

/** 版本号之前发布的包没有 formatVersion，等同 1。 */
export const worldFormatOf = (manifest: {formatVersion?: unknown}) =>
  manifest.formatVersion === undefined ? 1 : Number(manifest.formatVersion)

export const WORLD_FORMAT_NEWER_MESSAGE = '世界数据已经更新，当前页面版本太旧读不了。请刷新页面；仍不行就清除本站缓存后再打开'
export const WORLD_FORMAT_OLDER_MESSAGE = '世界数据版本比游戏旧，暂时无法进入。我们已经收到报告，请稍后刷新再试'

export class WorldFormatError extends Error {
  constructor(readonly found: number, readonly newer: boolean) {
    super(newer ? WORLD_FORMAT_NEWER_MESSAGE : WORLD_FORMAT_OLDER_MESSAGE)
    this.name = 'WorldFormatError'
  }
}

/** 不在客户端支持范围内就抛 WorldFormatError（带给玩家看的文案），不让后面的解码在半路白屏。 */
export function assertWorldFormat(manifest: {formatVersion?: unknown}) {
  const found = worldFormatOf(manifest)
  if (!Number.isInteger(found)) throw new WorldFormatError(found, true)
  if (found > WORLD_FORMAT_MAX) throw new WorldFormatError(found, true)
  if (found < WORLD_FORMAT_MIN) throw new WorldFormatError(found, false)
  return found
}
