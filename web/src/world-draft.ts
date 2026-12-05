// 世界编辑草稿（IDOK-932）：/admin/?view=world 的未提交改动存在本机 localStorage，
// 游戏页带 `?worldDraft` 打开时把草稿叠到清单上预览。只影响本机这一次预览，不改线上数据；
// 正式生效要把导出的 pipeline/fixes/*.json 合进仓库、重建世界包（docs/world-editor.md）。
import type {Manifest} from './world'

export const MARK_KINDS = ['mission', 'photo', 'parking', 'dock'] as const
export type MarkKind = typeof MARK_KINDS[number]
export const MARK_LABEL: Record<MarkKind, string> = {mission: '任务点', photo: '拍照点', parking: '停车点', dock: '码头'}

/** 一个地标的最终摆放（世界米制，x 向东、z 向南）。`baseDy` 是仓库里已有文件写过的高度改动。 */
export interface LandmarkMove {
  landmark: string; name?: string; x: number; z: number; rotation: number; dy: number
  issue: string; note: string; baseDy?: number
}
export interface MapMark {
  id: string; kind: MarkKind; name: string; x: number; z: number; yaw?: number; radius?: number
  issue: string; note: string
}
export interface WorldDraft {v: 1; issue: string; moves: LandmarkMove[]; marks: MapMark[]; savedAt: number}

export const DRAFT_KEY = 'glol.worldDraft.v1'

export function readDraft(): WorldDraft | null {
  try {
    const value = JSON.parse(localStorage.getItem(DRAFT_KEY) ?? 'null')
    return value && value.v === 1 && Array.isArray(value.moves) && Array.isArray(value.marks) ? value : null
  } catch {
    return null
  }
}

export function writeDraft(draft: WorldDraft) {
  localStorage.setItem(DRAFT_KEY, JSON.stringify({...draft, savedAt: Date.now()}))
}

/** 叠加草稿：按草稿移动 manifest.landmarks、替换 manifest.marks。返回是否叠加了。 */
export function applyWorldDraft(manifest: Manifest & {marks?: unknown[]}, draft = readDraft()) {
  if (!draft) return false
  const baked = manifest.bakedFixes?.includes('landmark-moves') ?? false
  for (const move of draft.moves) {
    const entry = manifest.landmarks?.find((item) => item.id === move.landmark)
    if (!entry) continue
    const dy = move.dy - (baked ? move.baseDy ?? 0 : 0)
    entry.position = [move.x, entry.position[1] + dy, move.z]
    entry.rotation = move.rotation
    delete entry.solid
  }
  manifest.marks = draft.marks.map(({id, kind, name, x, z, yaw, radius}) => ({id, kind, name, x, z, yaw, radius}))
  return true
}
