import type {CardColor, CardView} from './types'

/** 可复现随机：验证脚本用固定种子跑完整牌局。 */
export function makeRng(seed?: number): () => number {
  let s = (seed ?? Math.floor(Math.random() * 2 ** 31)) >>> 0
  if (!s) s = 0x9e3779b9
  return () => {
    s ^= s << 13
    s >>>= 0
    s ^= s >>> 17
    s ^= s << 5
    s >>>= 0
    return s / 0x100000000
  }
}

export function shuffle<T>(list: readonly T[], rng: () => number): T[] {
  const out = [...list]
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1))
    ;[out[i], out[j]] = [out[j], out[i]]
  }
  return out
}

export function card(id: string, label: string, rank: number, color: CardColor, suit?: string, sub?: string): CardView {
  return {id, label, rank, color, suit, sub}
}

export function draw(deck: CardView[], n: number): CardView[] {
  return deck.splice(0, Math.min(n, deck.length))
}

export function sortHand(hand: CardView[]): CardView[] {
  return [...hand].sort((a, b) => a.rank - b.rank || a.id.localeCompare(b.id))
}

export const removeAt = <T,>(list: T[], index: number): T | undefined => {
  if (index < 0 || index >= list.length) return undefined
  return list.splice(index, 1)[0]
}
