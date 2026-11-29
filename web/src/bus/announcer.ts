/**
 * 桂林公交车厢语音播报调度器（IDOK-639）。
 *
 * 复刻桂林公交经典车载广播：
 *  - 上车迎宾：「欢迎乘坐桂林公交 2路 / 11路无人售票车……」
 *  - 桂林文明公益广播：「爱国爱家爱桂林，讲德讲孝讲文明……」
 *  - 起步预报：「车辆起步，请扶好坐稳。下一站，XX……」
 *  - 到站提示：「XX 到了。请从后门下车，开门请当心，下车请注意安全。」
 *
 * 工程红线：
 *  - 按需懒加载 `./audio/bus/*.mp3`，首屏零体积；缓存最近使用的 Audio 实例
 *  - 单轨顺序排队 + 到站高优抢占，绝不两句叠播吵架
 *  - 同步全局静音 (`RIDE_SOUND_EVENT`) 与音量 (`VOLUME_EVENT`)，离车/切模式瞬停清空队列
 *  - 任何浏览器自动播放限制或网络失败均静默降级，绝不抛未捕获异常
 */

import { masterVolume, RIDE_SOUND_EVENT, rideSoundMuted, VOLUME_EVENT } from '../walk/ride-sound-pref.ts'
import type { BusRouteId } from './types.ts'

export type BusStopAudioSlug =
  | 'shizijie'
  | 'yangqiao'
  | 'wenminglu'
  | 'xiangshan'
  | 'binjianglu'
  | 'qixing'
  | 'fengbei'
  | 'lequn'
  | 'xicheng'
  | 'nanmenqiao'
  | 'guilinzhan'

export const BUS_AUDIO_BASE_URL = './audio/bus'

/** 真实 `bus-stops.json` 站号 → 语音文件 slug 映射（同站南北行复用清晰站名播报）。 */
export const STOP_ID_TO_AUDIO_SLUG: Readonly<Record<number, BusStopAudioSlug>> = {
  94: 'shizijie',
  98: 'shizijie',
  106: 'yangqiao',
  109: 'yangqiao',
  110: 'wenminglu',
  125: 'xiangshan',
  104: 'binjianglu',
  101: 'qixing',
  51: 'fengbei',
  72: 'lequn',
  76: 'lequn',
  114: 'xicheng',
  116: 'xicheng',
  126: 'nanmenqiao',
  131: 'nanmenqiao',
  137: 'guilinzhan',
  139: 'guilinzhan',
}

/** 根据真实站点 `stopId` 或站名解析对应语音 slug。 */
export function resolveStopAudioSlug(stopId: number, stopName = ''): BusStopAudioSlug | null {
  const byId = STOP_ID_TO_AUDIO_SLUG[stopId]
  if (byId) return byId
  if (stopName.includes('十字街')) return 'shizijie'
  if (stopName.includes('阳桥')) return 'yangqiao'
  if (stopName.includes('文明')) return 'wenminglu'
  if (stopName.includes('象山')) return 'xiangshan'
  if (stopName.includes('滨江') || stopName.includes('解放桥')) return 'binjianglu'
  if (stopName.includes('七星')) return 'qixing'
  if (stopName.includes('凤北')) return 'fengbei'
  if (stopName.includes('乐群')) return 'lequn'
  if (stopName.includes('西城')) return 'xicheng'
  if (stopName.includes('南门桥')) return 'nanmenqiao'
  if (stopName.includes('桂林站')) return 'guilinzhan'
  return null
}

export function busClipUrl(clipId: string): string {
  return `${BUS_AUDIO_BASE_URL}/${clipId}.mp3`
}

export interface BusAnnouncementSnapshot {
  readonly currentClip: string | null
  readonly queueLength: number
  readonly playedCount: number
  readonly lastPlayedClip: string | null
  readonly recentClips: readonly string[]
  readonly muted: boolean
}

export interface BusAnnouncerController {
  /** 玩家刷卡上车后触发：先播线路迎宾，再紧跟桂林公益广告「爱国爱家爱桂林，讲德讲孝讲文明」。 */
  announceBoard(routeId: BusRouteId): void
  /** 起步出站后预报下一站（低优先排队，不打断正在播的迎宾或公益语）。 */
  announceNextStop(stopId: number, stopName: string): boolean
  /** 穿插播放桂林公益文明播报（每经过若干站自动触发一次）。 */
  announcePsa(): boolean
  /** 临近到站 / 停稳开门高优播报「XX 到了，请从后门下车」。 */
  announceArrival(stopId: number, stopName: string): boolean
  /** 调试/验收直播指定 clipId（如 `psa-guilin` / `next-xiangshan`）。 */
  playClip(clipId: string, priority?: 'normal' | 'urgent'): boolean
  /** 离车或切换模式立即停播并清空队列。 */
  stop(): void
  getSnapshot(): BusAnnouncementSnapshot
  dispose(): void
}

const PA_VOLUME_SCALE = 0.86

export function createBusAnnouncer(): BusAnnouncerController {
  const queue: string[] = []
  const recentClips: string[] = []
  const cache = new Map<string, HTMLAudioElement>()
  let activeAudio: HTMLAudioElement | null = null
  let currentClip: string | null = null
  let lastPlayedClip: string | null = null
  let playedCount = 0
  let gapTimer: ReturnType<typeof setTimeout> | null = null
  let muted = typeof window !== 'undefined' ? rideSoundMuted() : false
  let volume = typeof window !== 'undefined' ? masterVolume() : 1
  let disposed = false

  function effectiveVolume(): number {
    if (muted) return 0
    return Math.max(0, Math.min(1, volume * PA_VOLUME_SCALE))
  }

  function clearGapTimer() {
    if (gapTimer !== null) {
      clearTimeout(gapTimer)
      gapTimer = null
    }
  }

  function stopCurrentAudio() {
    if (!activeAudio) return
    try {
      activeAudio.onended = null
      activeAudio.onerror = null
      activeAudio.pause()
      activeAudio.currentTime = 0
    } catch {}
    activeAudio = null
    currentClip = null
  }

  function getOrCreateAudio(clipId: string): HTMLAudioElement | null {
    if (typeof Audio === 'undefined') return null
    let el = cache.get(clipId)
    if (!el) {
      el = new Audio(busClipUrl(clipId))
      el.preload = 'auto'
      cache.set(clipId, el)
    }
    return el
  }

  function pumpQueue() {
    if (disposed || activeAudio || gapTimer !== null) return
    if (queue.length === 0) return

    const nextId = queue.shift()!
    if (muted) {
      queue.length = 0
      return
    }

    const audio = getOrCreateAudio(nextId)
    if (!audio) return

    activeAudio = audio
    currentClip = nextId
    lastPlayedClip = nextId
    playedCount++
    recentClips.push(nextId)
    if (recentClips.length > 8) recentClips.shift()

    try {
      audio.currentTime = 0
      audio.volume = effectiveVolume()
    } catch {}

    const finish = () => {
      if (activeAudio === audio) {
        activeAudio = null
        currentClip = null
      }
      if (!disposed && queue.length > 0) {
        clearGapTimer()
        gapTimer = setTimeout(() => {
          gapTimer = null
          pumpQueue()
        }, 420)
      }
    }

    audio.onended = finish
    audio.onerror = finish

    const playPromise = audio.play()
    if (playPromise && typeof playPromise.catch === 'function') {
      playPromise.catch(() => {
        finish()
      })
    }
  }

  function enqueue(clipId: string, priority: 'normal' | 'urgent' = 'normal'): boolean {
    if (disposed || muted || !clipId) return false
    if (priority === 'urgent') {
      clearGapTimer()
      stopCurrentAudio()
      queue.length = 0
      queue.push(clipId)
      pumpQueue()
      return true
    }
    if (currentClip === clipId || queue.includes(clipId)) return false
    if (queue.length >= 3) queue.shift()
    queue.push(clipId)
    pumpQueue()
    return true
  }

  const onMutePref = () => {
    muted = rideSoundMuted()
    if (muted) {
      clearGapTimer()
      stopCurrentAudio()
      queue.length = 0
    } else if (activeAudio) {
      activeAudio.volume = effectiveVolume()
    }
  }

  const onVolumePref = () => {
    volume = masterVolume()
    if (activeAudio) {
      activeAudio.volume = effectiveVolume()
    }
  }

  if (typeof window !== 'undefined') {
    window.addEventListener(RIDE_SOUND_EVENT, onMutePref)
    window.addEventListener(VOLUME_EVENT, onVolumePref)
  }

  return {
    announceBoard(routeId: BusRouteId) {
      enqueue(`welcome-${routeId}`, 'normal')
      enqueue('psa-guilin', 'normal')
    },
    announceNextStop(stopId: number, stopName: string) {
      const slug = resolveStopAudioSlug(stopId, stopName)
      return slug ? enqueue(`next-${slug}`, 'normal') : false
    },
    announcePsa() {
      return enqueue('psa-guilin', 'normal')
    },
    announceArrival(stopId: number, stopName: string) {
      const slug = resolveStopAudioSlug(stopId, stopName)
      return slug ? enqueue(`arrive-${slug}`, 'urgent') : false
    },
    playClip(clipId: string, priority: 'normal' | 'urgent' = 'urgent') {
      return enqueue(clipId, priority)
    },
    stop() {
      clearGapTimer()
      stopCurrentAudio()
      queue.length = 0
    },
    getSnapshot(): BusAnnouncementSnapshot {
      return {
        currentClip,
        queueLength: queue.length,
        playedCount,
        lastPlayedClip,
        recentClips: [...recentClips],
        muted,
      }
    },
    dispose() {
      if (disposed) return
      disposed = true
      clearGapTimer()
      stopCurrentAudio()
      queue.length = 0
      cache.clear()
      if (typeof window !== 'undefined') {
        window.removeEventListener(RIDE_SOUND_EVENT, onMutePref)
        window.removeEventListener(VOLUME_EVENT, onVolumePref)
      }
    },
  }
}
