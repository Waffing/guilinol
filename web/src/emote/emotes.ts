// Wire IDs are permanent. Append new entries without renumbering existing ones.
// `emotes` are the wheel gestures checked by `scripts/emote-test.mjs`; `hold` ones stay up until the player ends them.
// duty gestures live in `dutyEmotes` and are resolved together by `emoteById`.
export const emotes = [
  {id: 1, key: 'thumbs_up', label: '点赞', duration: 4},
  {id: 2, key: 'yixia_fanshang', label: '以下犯上', duration: 3},
  {id: 3, key: 'naiwa_laugh', label: '奶蛙笑', duration: 4.25},
  {id: 7, key: 'salute', label: '敬礼', duration: 1.2, hold: true},
  {id: 8, key: 'pioneer_salute', label: '少先队礼', duration: 2.1, hold: true},
] as const

export const dutyEmotes = [
  {id: 4, key: 'duty_whistle', label: '吹哨执勤', duration: 1.8},
  {id: 5, key: 'duty_flag_stop', label: '挥旗拦停', duration: 2.4},
  {id: 6, key: 'duty_flag_pass', label: '挥旗放行', duration: 2.4},
] as const

export type DutyEmoteKey = (typeof dutyEmotes)[number]['key']
export const allEmotes = [...emotes, ...dutyEmotes] as const
export type EmoteEntry = (typeof allEmotes)[number]

/** How long a held gesture is shown to others who never saw it end; same as rt/emote.mjs. */
const HOLD_SECONDS = 600
export const holds = (entry: EmoteEntry | undefined) => !!entry && 'hold' in entry
/** Seconds a gesture is visible on the wire. */
export const emoteSpan = (id: number) => {
  const entry = emoteById(id)
  return holds(entry) ? HOLD_SECONDS : (entry?.duration ?? 0)
}
export const emoteById = (id: number) => allEmotes.find((item) => item.id === id)
export const dutyEmoteByKey = (key: DutyEmoteKey) => dutyEmotes.find((item) => item.key === key)

export function interrupted(id: number, moving: boolean, busy: boolean) {
  return busy || (moving && (id === 1 || id === 2))
}
export function emotesEnabled() {
  return localStorage.getItem('glol.emotes') !== '0'
}
