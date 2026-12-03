import {AMBIENT_MOBILE_VOLUME_RATIO, defaultAmbientVolume, onPrefs, prefs, setPrefs} from '../ui/prefs.ts'
import {masterVolume, rideSoundMuted} from '../walk/ride-sound-pref.ts'

export {AMBIENT_MOBILE_VOLUME_RATIO, defaultAmbientVolume}
export const AMBIENT_PREF_EVENT = 'glol:ambient-pref'

function clamp01(value: number): number {
  return Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0
}

function emitAmbientPref(): void {
  if (typeof window === 'undefined' || typeof window.dispatchEvent !== 'function') return
  const {enabled, volume} = prefs().ambient
  window.dispatchEvent(new CustomEvent(AMBIENT_PREF_EVENT, {detail: {enabled, volume}}))
}

export function ambientEnabled(): boolean {
  return prefs().ambient.enabled
}

export function ambientVolume(): number {
  return clamp01(prefs().ambient.volume)
}

export function setAmbientEnabled(enabled: boolean): void {
  const next = Boolean(enabled)
  if (prefs().ambient.enabled === next) {
    emitAmbientPref()
    return
  }
  setPrefs(value => ({...value, ambient: {...value.ambient, enabled: next}}))
  emitAmbientPref()
}

export function setAmbientVolume(volume: number): void {
  if (!Number.isFinite(volume)) return
  const next = Math.round(clamp01(volume) * 100) / 100
  if (prefs().ambient.volume === next) {
    emitAmbientPref()
    return
  }
  setPrefs(value => ({...value, ambient: {...value.ambient, volume: next}}))
  emitAmbientPref()
}

export function effectiveAmbientBusGain(opts?: {
  muted?: boolean
  masterVol?: number
  enabled?: boolean
  ambientVol?: number
}): number {
  const muted = opts?.muted ?? rideSoundMuted()
  const enabled = opts?.enabled ?? ambientEnabled()
  if (muted || !enabled) return 0
  const master = clamp01(opts?.masterVol ?? masterVolume())
  const ambient = clamp01(opts?.ambientVol ?? ambientVolume())
  return master * ambient
}

export function onAmbientPref(listener: (state: {enabled: boolean; volume: number}) => void): () => void {
  const offPrefs = onPrefs(next => listener({...next.ambient}))
  if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return offPrefs
  const onEvent = () => listener({...prefs().ambient})
  window.addEventListener(AMBIENT_PREF_EVENT, onEvent)
  return () => {
    offPrefs()
    if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
      window.removeEventListener(AMBIENT_PREF_EVENT, onEvent)
    }
  }
}
