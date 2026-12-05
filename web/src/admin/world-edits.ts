// 世界编辑器的纯逻辑（IDOK-932）：草稿 ⇄ pipeline/fixes/*.json、分块编号、预览链接。
// 文件格式见 docs/landmark-pipeline.md「世界数据修补」，两个步骤见 pipeline/landmark_moves.py、map_marks.py。
import {ll2xz, xz2ll} from '../../../lib/projection'
import {MARK_KINDS, type LandmarkMove, type MapMark, type MarkKind, type WorldDraft} from '../world-draft'

export const NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
export const ISSUE = /^IDOK-\d+$/
/** 与 pipeline/landmark_moves.py MAX_SHIFT 一致：更远的移动要改 pipeline/landmarks.json 的 anchor。 */
export const MAX_SHIFT = 50

interface Place {id: string; issue: string; note: string; tiles?: string[]; geometry: {type: 'Point'; coordinates: number[]}; params: Record<string, unknown>}
export interface FixFile {fix: string; class: 'B'; step: string; summary: string; crs: 'lonlat'; places: Place[]}

export const SUMMARY = {
  'landmark-moves': '在世界编辑器里微调的地标摆放：位置、朝向和高度（不改模型和地面挖填）。',
  'map-marks': '在世界编辑器里标注的地图点位：任务点、拍照点、停车点、码头。',
} as const

const round7 = (value: number) => Math.round(value * 1e7) / 1e7
const round2 = (value: number) => Math.round(value * 100) / 100
const lonlat = (x: number, z: number) => {
  const {lat, lon} = xz2ll(x, z)
  return [round7(lon), round7(lat)]
}

/** 分块编号 "列_行"：按清单里任意一个分块的文件名推出偏移（分块 256 m）。 */
export function tileKey(chunks: {x: number; z: number; file: string}[], x: number, z: number) {
  const ref = chunks.find((chunk) => /^-?\d+_-?\d+\./.test(chunk.file))
  if (!ref) return null
  const [col, row] = ref.file.split('.')[0].split('_').map(Number)
  return `${col + Math.floor((x - ref.x) / 256)}_${row + Math.floor((z - ref.z) / 256)}`
}

export const placeId = (landmark: string) => landmark.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')

export function movesFile(moves: LandmarkMove[], chunks: {x: number; z: number; file: string}[]): FixFile {
  return {
    fix: 'landmark-moves', class: 'B', step: 'landmark_moves', summary: SUMMARY['landmark-moves'], crs: 'lonlat',
    places: [...moves].sort((a, b) => a.landmark.localeCompare(b.landmark)).map((move) => {
      const tile = tileKey(chunks, move.x, move.z)
      const params: Record<string, unknown> = {landmark: move.landmark, rotation: round2(move.rotation)}
      if (move.dy) params.dy = round2(move.dy)
      return {id: placeId(move.landmark), issue: move.issue, note: move.note.trim(), ...(tile ? {tiles: [tile]} : {}),
        geometry: {type: 'Point', coordinates: lonlat(move.x, move.z)}, params}
    }),
  }
}

export function marksFile(marks: MapMark[], chunks: {x: number; z: number; file: string}[]): FixFile {
  return {
    fix: 'map-marks', class: 'B', step: 'map_marks', summary: SUMMARY['map-marks'], crs: 'lonlat',
    places: [...marks].sort((a, b) => a.id.localeCompare(b.id)).map((mark) => {
      const tile = tileKey(chunks, mark.x, mark.z)
      const params: Record<string, unknown> = {kind: mark.kind, name: mark.name.trim()}
      if (mark.yaw != null) params.yaw = Math.round(((mark.yaw % 360) + 360) % 360)
      if (mark.radius != null && mark.radius !== 6) params.radius = round2(mark.radius)
      return {id: mark.id, issue: mark.issue, note: mark.note.trim(), ...(tile ? {tiles: [tile]} : {}),
        geometry: {type: 'Point', coordinates: lonlat(mark.x, mark.z)}, params}
    }),
  }
}

/** 仓库里已有的数据文件 → 草稿条目（编辑器打开时作为起点）。 */
export function movesFromFile(file: FixFile | undefined): LandmarkMove[] {
  return (file?.places ?? []).map((place) => {
    const [lon, lat] = place.geometry.coordinates
    const {x, z} = ll2xz(lat, lon)
    const dy = Number(place.params.dy ?? 0)
    return {landmark: String(place.params.landmark), x, z, rotation: Number(place.params.rotation ?? 0), dy, baseDy: dy, issue: place.issue, note: place.note}
  })
}

export function marksFromFile(file: FixFile | undefined): MapMark[] {
  return (file?.places ?? []).map((place) => {
    const [lon, lat] = place.geometry.coordinates
    const {x, z} = ll2xz(lat, lon)
    return {id: place.id, kind: place.params.kind as MarkKind, name: String(place.params.name ?? ''), x, z,
      yaw: place.params.yaw == null ? undefined : Number(place.params.yaw),
      radius: place.params.radius == null ? undefined : Number(place.params.radius), issue: place.issue, note: place.note}
  })
}

/** 新点位的 id：类型 + 序号，文件内唯一。 */
export function nextMarkId(marks: MapMark[], kind: MarkKind) {
  let n = 1
  while (marks.some((mark) => mark.id === `${kind}-${n}`)) n++
  return `${kind}-${n}`
}

/** 导出前的检查：返回给人看的问题列表，空数组表示可以导出。 */
export function problems(draft: WorldDraft, origin: Map<string, {x: number; z: number}>) {
  const out: string[] = []
  const ids = new Set<string>()
  for (const move of draft.moves) {
    const label = move.name ?? move.landmark
    if (!ISSUE.test(move.issue)) out.push(`地标「${label}」：issue 编号要写成 IDOK-123`)
    if (!move.note.trim()) out.push(`地标「${label}」：请写一句说明（原来哪里不对）`)
    const from = origin.get(move.landmark)
    if (from && Math.hypot(move.x - from.x, move.z - from.z) > MAX_SHIFT)
      out.push(`地标「${label}」：移动超过 ${MAX_SHIFT} m，这么远要改 pipeline/landmarks.json 的 anchor，请找程序同事`)
  }
  for (const mark of draft.marks) {
    const label = mark.name || mark.id
    if (!NAME.test(mark.id)) out.push(`点位「${label}」：编号只能用小写字母、数字和 -`)
    if (ids.has(mark.id)) out.push(`点位编号 ${mark.id} 重复`)
    ids.add(mark.id)
    if (!MARK_KINDS.includes(mark.kind)) out.push(`点位「${label}」：类型不对`)
    if (!mark.name.trim()) out.push(`点位「${mark.id}」：请填名称`)
    if (!ISSUE.test(mark.issue)) out.push(`点位「${label}」：issue 编号要写成 IDOK-123`)
    if (!mark.note.trim()) out.push(`点位「${label}」：请写一句说明`)
  }
  return out
}

export const fileText = (file: FixFile) => JSON.stringify(file, null, 2) + '\n'

/** `?worldDraft&view=` 预览链接：飞行视角，从目标南侧斜上方看过去。 */
export function previewUrl(target: {x: number; z: number; y?: number}, origin = location.origin) {
  const ground = target.y ?? 160
  const distance = 120, height = 90
  const x = target.x, z = target.z + distance, y = ground + height
  const {lat, lon} = xz2ll(x, z)
  const pitch = -Math.round(Math.atan2(height, distance) * 180 / Math.PI)
  const view = {mode: 'fly', x, y, z, lat, lon, yaw: 0, pitch, fov: 60, alt: height, heading: 0, target: null, landmark_id: null, build: '0'.repeat(40)}
  const token = btoa(JSON.stringify(view)).replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_')
  return `${origin}/?worldDraft&view=${token}`
}
