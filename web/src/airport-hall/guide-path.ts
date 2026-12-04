import * as THREE from 'three'
import type { HallXZ } from './frame.ts'

/**
 * Floor guide line for the arrivals hall (IDOK-903 新手引导): a jade chevron ribbon along a polyline plus a floating
 * arrow over the end point — the same look as the street navigation route (play/nav.ts, 漓江青 #20d6c1 = 路线).
 * Two draw calls while shown, none when cleared. Hall coordinates, floor y = 0.
 */
const WIDTH = 1.1
const TILE = 1.4
const LIFT = 0.025

function chevronTexture() {
  const c = document.createElement('canvas'); c.width = 64; c.height = 128
  const g = c.getContext('2d')!
  g.fillStyle = 'rgba(32,214,193,.5)'; g.fillRect(0, 0, 64, 128)
  g.fillStyle = 'rgba(190,255,247,.9)'; g.fillRect(0, 0, 4, 128); g.fillRect(60, 0, 4, 128)
  g.strokeStyle = 'rgba(255,255,255,.95)'; g.lineWidth = 9; g.lineCap = 'round'; g.lineJoin = 'round'
  g.beginPath(); g.moveTo(14, 86); g.lineTo(32, 58); g.lineTo(50, 86); g.stroke()
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace
  t.wrapS = THREE.ClampToEdgeWrapping; t.wrapT = THREE.RepeatWrapping; t.anisotropy = 4
  return t
}

function arrowTexture() {
  const c = document.createElement('canvas'); c.width = c.height = 128
  const g = c.getContext('2d')!
  g.shadowColor = 'rgba(0,0,0,.4)'; g.shadowBlur = 10; g.shadowOffsetY = 3
  g.fillStyle = '#20d6c1'; g.beginPath(); g.arc(64, 64, 48, 0, Math.PI * 2); g.fill()
  g.shadowColor = 'transparent'
  g.lineWidth = 6; g.strokeStyle = 'rgba(255,255,255,.95)'; g.beginPath(); g.arc(64, 64, 45, 0, Math.PI * 2); g.stroke()
  // pointing down, at the spot to stand on
  g.fillStyle = '#ffffff'; g.beginPath()
  g.moveTo(64, 100); g.lineTo(92, 64); g.lineTo(74, 64); g.lineTo(74, 30); g.lineTo(54, 30); g.lineTo(54, 64); g.lineTo(36, 64); g.closePath(); g.fill()
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace
  return t
}

export interface HallGuidePath {
  /** Show a route through these hall points (≥ 2), or clear it with null. */
  set(points: readonly HallXZ[] | null): void
  update(dt: number): void
  readonly visible: boolean
  dispose(): void
}

export function createHallGuidePath(scene: THREE.Scene): HallGuidePath {
  let ribbon: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial> | null = null
  let arrow: THREE.Sprite | null = null
  let clock = 0
  let end: HallXZ | null = null

  function objects() {
    if (ribbon && arrow) return { ribbon, arrow }
    const material = new THREE.MeshBasicMaterial({ map: chevronTexture(), transparent: true, opacity: .9, depthWrite: false, fog: false, toneMapped: false,
      side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -4 })
    ribbon = new THREE.Mesh(new THREE.BufferGeometry(), material)
    ribbon.name = 'apt-guide-route'; ribbon.renderOrder = 8; ribbon.frustumCulled = false
    arrow = new THREE.Sprite(new THREE.SpriteMaterial({ map: arrowTexture(), depthTest: false, fog: false, transparent: true, toneMapped: false }))
    arrow.name = 'apt-guide-arrow'; arrow.renderOrder = 11; arrow.scale.set(.9, .9, 1)
    scene.add(ribbon, arrow)
    return { ribbon, arrow }
  }

  function build(points: readonly HallXZ[]) {
    const { ribbon: mesh } = objects()
    // Miter-free strip: one quad per segment plus a joint quad; chevrons run along v = distance / TILE.
    const pos: number[] = [], uv: number[] = [], index: number[] = []
    let run = 0
    for (let i = 0; i < points.length; i++) {
      const a = points[Math.max(0, i - 1)]!, b = points[Math.min(points.length - 1, i + 1)]!
      let dx = b.x - a.x, dz = b.z - a.z
      const len = Math.hypot(dx, dz) || 1
      dx /= len; dz /= len
      const p = points[i]!
      if (i > 0) run += Math.hypot(p.x - points[i - 1]!.x, p.z - points[i - 1]!.z)
      const nx = -dz * WIDTH / 2, nz = dx * WIDTH / 2
      pos.push(p.x + nx, LIFT, p.z + nz, p.x - nx, LIFT, p.z - nz)
      uv.push(0, run / TILE, 1, run / TILE)
      if (i > 0) { const k = (i - 1) * 2; index.push(k, k + 1, k + 2, k + 1, k + 3, k + 2) }
    }
    const geometry = new THREE.BufferGeometry()
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
    geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2))
    geometry.setIndex(index)
    mesh.geometry.dispose()
    mesh.geometry = geometry
  }

  function dispose() {
    if (ribbon) { ribbon.removeFromParent(); ribbon.geometry.dispose(); ribbon.material.map?.dispose(); ribbon.material.dispose() }
    if (arrow) { arrow.removeFromParent(); arrow.material.map?.dispose(); arrow.material.dispose() }
    ribbon = null; arrow = null; end = null
  }

  return {
    set(points) {
      if (!points || points.length < 2) { dispose(); return }
      build(points)
      end = points[points.length - 1]!
      clock = 0
    },
    update(dt) {
      if (!ribbon || !arrow || !end) return
      clock += dt
      // chevrons flow forward; the arrow bobs over the spot
      ribbon.material.map!.offset.y = -clock * .9
      arrow.position.set(end.x, 2.35 + Math.sin(clock * 2.4) * .12, end.z)
    },
    get visible() { return !!ribbon },
    dispose,
  }
}
