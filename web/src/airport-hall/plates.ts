import * as THREE from 'three'
import { HALL_DOORS, HALL_TAXI_DOORS } from './frame.ts'

const FONT = '"PingFang SC","Noto Sans CJK SC","Source Han Sans SC","Microsoft YaHei",sans-serif'

/**
 * Street side of the arrivals doors (IDOK-902): a lit number plate over each door on the T2 ground-floor wall, so a
 * player on the kerb can find the way in. One canvas, one merged mesh.
 */
export function createDoorPlates(): THREE.Mesh {
  const cell = 256, canvas = document.createElement('canvas')
  canvas.width = cell * 2; canvas.height = cell / 2 * HALL_DOORS.length
  const g = canvas.getContext('2d')!
  const parts: THREE.BufferGeometry[] = []
  HALL_DOORS.forEach((door, i) => {
    const y0 = i * cell / 2
    g.fillStyle = '#22323a'; g.fillRect(0, y0, cell * 2, cell / 2)
    g.fillStyle = '#f2c14e'; g.font = `800 92px ${FONT}`; g.textBaseline = 'middle'; g.textAlign = 'center'
    g.fillText(String(door.id), 64, y0 + cell / 4 + 4)
    g.fillStyle = '#fff'; g.textAlign = 'left'; g.font = `600 44px ${FONT}`
    g.fillText(HALL_TAXI_DOORS.includes(door.id) ? '到达 · 出租车' : '到达 Arrivals', 128, y0 + cell / 4 - 20)
    g.fillStyle = '#cfd8dc'; g.font = `500 30px ${FONT}`
    g.fillText(`Gate ${door.id}${HALL_TAXI_DOORS.includes(door.id) ? ' · Taxi' : ''}`, 130, y0 + cell / 4 + 30)
    const geo = new THREE.PlaneGeometry(2.6, .65)
    const uv = geo.getAttribute('uv') as THREE.BufferAttribute
    const v0 = 1 - (i + 1) / HALL_DOORS.length, v1 = 1 - i / HALL_DOORS.length
    uv.setXY(0, 0, v1); uv.setXY(1, 1, v1); uv.setXY(2, 0, v0); uv.setXY(3, 1, v0)
    // Plane faces +z; turn it to face out of the building.
    geo.rotateY(Math.atan2(door.out.x, door.out.z))
    geo.translate(door.world.x + door.out.x * .35, door.groundY + 3.35, door.world.z + door.out.z * .35)
    parts.push(geo)
  })
  const texture = new THREE.CanvasTexture(canvas)
  texture.colorSpace = THREE.SRGBColorSpace
  texture.anisotropy = 4
  const geo = mergeAll(parts)
  const mesh = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ map: texture, fog: false }))
  mesh.name = 'airport_door_plates'
  mesh.matrixAutoUpdate = false
  mesh.updateMatrix()
  return mesh
}

function mergeAll(parts: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const count = parts.reduce((n, p) => n + p.getAttribute('position').count, 0)
  const pos = new Float32Array(count * 3), uv = new Float32Array(count * 2), index: number[] = []
  let base = 0
  for (const p of parts) {
    pos.set(p.getAttribute('position').array as Float32Array, base * 3)
    uv.set(p.getAttribute('uv').array as Float32Array, base * 2)
    for (const i of p.index!.array) index.push(i + base)
    base += p.getAttribute('position').count
    p.dispose()
  }
  const out = new THREE.BufferGeometry()
  out.setAttribute('position', new THREE.BufferAttribute(pos, 3))
  out.setAttribute('uv', new THREE.BufferAttribute(uv, 2))
  out.setIndex(index)
  return out
}
