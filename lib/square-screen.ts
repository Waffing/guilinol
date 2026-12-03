// IDOK-835 中心广场大屏：只播我们自己放上去的视频（public/square-screen/），管理员在屏幕前切换片源和开关机。
// 加片：把视频按 scripts/square-screen/ 的规格转成 hi/lo 两个 mp4 放进 public/square-screen/，再在这里登记。
export interface ScreenVideo {id: string; title: string; hi: string; lo: string; seconds: number}
export const SCREEN_VIDEOS: readonly ScreenVideo[] = [
  {id: 'guilin-loop', title: '网上桂林 · 山水与城市小贴士', hi: 'square-screen/loop.mp4', lo: 'square-screen/loop-lo.mp4', seconds: 72},
  {id: 'elephant-moon', title: '象山水月', hi: 'square-screen/elephant.mp4', lo: 'square-screen/elephant-lo.mp4', seconds: 18},
  {id: 'plaza-dance', title: '音乐喷泉 · 广场舞时间', hi: 'square-screen/dance.mp4', lo: 'square-screen/dance-lo.mp4', seconds: 12},
]
export interface ScreenState {power: boolean; video: string; updatedAt: number}
export const screenDefaults: ScreenState = {power: true, video: SCREEN_VIDEOS[0].id, updatedAt: 0}

export const screenVideo = (id: string) => SCREEN_VIDEOS.find((video) => video.id === id)

/** What an admin may PUT: exactly {power, video} with a known video. */
export function validScreenUpdate(value: unknown): value is {power: boolean; video: string} {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const keys = Object.keys(value)
  const {power, video} = value as Record<string, unknown>
  return keys.length === 2 && typeof power === 'boolean' && typeof video === 'string' && !!screenVideo(video)
}

/** Stored or fetched state, falling back field by field so a removed video never breaks the screen. */
export function normalizeScreen(value: unknown): ScreenState {
  if (!value || typeof value !== 'object') return screenDefaults
  const {power, video, updatedAt} = value as Record<string, unknown>
  return {
    power: typeof power === 'boolean' ? power : screenDefaults.power,
    video: typeof video === 'string' && screenVideo(video) ? video : screenDefaults.video,
    updatedAt: typeof updatedAt === 'number' && Number.isFinite(updatedAt) ? updatedAt : 0,
  }
}
