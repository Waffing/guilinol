// 第一/第三人称（IDOK-178 / IDOK-313）：落地步行时用；骑车/开车固定第三人称。
// 室内自动第一人称走纯内存覆盖层（绝不写 localStorage prefs），玩家任意手动切换（V 键/按钮/设置页）立即优先。
import {onPrefs, prefs, setPrefs, type ViewMode} from '../ui/prefs.ts'

const indoorOwners = new Set<string>()
let manualIndoorOverride: ViewMode | null = null
const viewListeners = new Set<(mode: ViewMode) => void>()

function emitViewMode(): void {
  const mode = effectiveViewMode()
  for (const listener of viewListeners) listener(mode)
}

onPrefs(() => {
  emitViewMode()
})

export function effectiveViewMode(): ViewMode {
  if (indoorOwners.size > 0) {
    return manualIndoorOverride ?? 'first'
  }
  return prefs().view
}

export function isFirstPerson(): boolean {
  return effectiveViewMode() === 'first'
}

export function setViewMode(mode: ViewMode): void {
  if (indoorOwners.size > 0) {
    manualIndoorOverride = mode
  }
  setPrefs(value => ({...value, view: mode}))
  emitViewMode()
}

export function toggleViewMode(): ViewMode {
  const next: ViewMode = isFirstPerson() ? 'third' : 'first'
  setViewMode(next)
  return next
}

export function enterIndoorFirstPerson(ownerId: string): void {
  const prevFirst = isFirstPerson()
  const wasEmpty = indoorOwners.size === 0
  indoorOwners.add(ownerId)
  if (wasEmpty) {
    manualIndoorOverride = null
  }
  if (isFirstPerson() !== prevFirst) {
    emitViewMode()
  }
}

export function leaveIndoorFirstPerson(ownerId: string): void {
  if (!indoorOwners.delete(ownerId)) return
  const prevFirst = isFirstPerson()
  if (indoorOwners.size === 0) {
    manualIndoorOverride = null
  }
  if (isFirstPerson() !== prevFirst) {
    emitViewMode()
  }
}

export function isIndoorFirstPersonActive(): boolean {
  return indoorOwners.size > 0
}

export function onViewMode(listener: (mode: ViewMode) => void): () => void {
  viewListeners.add(listener)
  return () => viewListeners.delete(listener)
}

export function viewModeLabel(): string {
  return isFirstPerson() ? '第一人称' : '第三人称'
}
