// `?worldDraft` 预览（IDOK-932）：把草稿里的点位画成一根竖光柱，颜色区分类型。
// 静态网格，不随帧更新；地面高度未知，光柱从海拔 100 m 立到 400 m，桂林全城都能穿过地面。
import * as THREE from 'three'
import type {MarkKind} from './world-draft'

const COLOR: Record<MarkKind, number> = {mission: 0xa9503c, photo: 0xd9822b, parking: 0x1f5aa6, dock: 0x2f7d70}

export function showDraftMarks(scene: THREE.Scene, marks: {kind: MarkKind; x: number; z: number; radius?: number}[] | undefined) {
  if (!marks?.length) return
  const group = new THREE.Group()
  group.name = 'world-draft-marks'
  const geometry = new THREE.CylinderGeometry(1.2, 1.2, 300, 8, 1, true)
  const materials = new Map<MarkKind, THREE.Material>()
  for (const mark of marks) {
    let material = materials.get(mark.kind)
    if (!material) materials.set(mark.kind, material = new THREE.MeshBasicMaterial({color: COLOR[mark.kind] ?? 0xa9503c, transparent: true, opacity: .55, depthWrite: false}))
    const beam = new THREE.Mesh(geometry, material)
    beam.position.set(mark.x, 250, mark.z)
    beam.frustumCulled = false
    group.add(beam)
  }
  scene.add(group)
}
