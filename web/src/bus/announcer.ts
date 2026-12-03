/**
 * 桂林公交车厢语音播报调度器（IDOK-639）。
 *
 * 复刻桂林公交经典车载广播：
 *  - 上车迎宾：「欢迎乘坐桂林公交 X 路无人售票车……」
 *  - 桂林文明公益广播：「爱国爱家爱桂林，讲德讲孝讲文明……」
 *  - 起步预报：「车辆起步，请扶好坐稳。下一站，」+ 站名
 *  - 到站提示：站名 + 「到了。请从后门下车，开门请当心，下车请注意安全。」
 *    两句都由公共短语和站名拼成（队列项写作 `a+b`，段间只停 60 ms），加站只需加一条站名语音
 *
 * 工程红线：
 *  - 按需懒加载 `./audio/bus/*.mp3`，首屏零体积；缓存最近使用的 Audio 实例
 *  - 单轨顺序排队 + 到站高优抢占，绝不两句叠播吵架
 *  - 同步全局静音 (`RIDE_SOUND_EVENT`) 与音量 (`VOLUME_EVENT`)，离车/切模式瞬停清空队列
 *  - 任何浏览器自动播放限制或网络失败均静默降级，绝不抛未捕获异常
 */

import { masterVolume, RIDE_SOUND_EVENT, rideSoundMuted, VOLUME_EVENT } from '../walk/ride-sound-pref.ts'
import type { BusRouteId } from './types.ts'

export const BUS_AUDIO_BASE_URL = './audio/bus'

/** 站名 → 站名语音 `stop-<hash>`（scripts/gen-bus-audio.mjs 用同一函数命名），同名站共用一条。 */
export function stopClipId(stopName: string): string {
  let h = 0x811c9dc5
  for (const ch of stopName) h = Math.imul(h ^ ch.codePointAt(0)!, 0x01000193)
  return `stop-${(h >>> 0).toString(16).padStart(8, '0')}`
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
  announceNextStop(stopName: string): boolean
  /** 穿插播放桂林公益文明播报（每经过若干站自动触发一次）。 */
  announcePsa(): boolean
  /** 临近到站 / 停稳开门高优播报「XX 到了，请从后门下车」。 */
  announceArrival(stopName: string): boolean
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

    const [nextId, ...rest] = queue.shift()!.split('+')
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
        if (rest.length) queue.unshift(rest.join('+'))
        gapTimer = setTimeout(() => {
          gapTimer = null
          pumpQueue()
        }, rest.length ? 60 : 420)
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
    announceNextStop(stopName: string) {
      return enqueue(`say-next+${stopClipId(stopName)}`, 'normal')
    },
    announcePsa() {
      return enqueue('psa-guilin', 'normal')
    },
    announceArrival(stopName: string) {
      return enqueue(`say-chime+${stopClipId(stopName)}+say-arrived`, 'urgent')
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
