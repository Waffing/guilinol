import * as THREE from 'three'
import {mergeGeometries} from 'three/addons/utils/BufferGeometryUtils.js'

export function parkedAirframe(root: THREE.Object3D, animations: THREE.AnimationClip[]) {
  const animated = new Set(animations.flatMap(clip => clip.tracks.map(track => THREE.PropertyBinding.parseTrackName(track.name).nodeName)))
  const batches = new Map<THREE.Material, THREE.Mesh[]>()
  const collect = (node: THREE.Object3D) => {
    if (!node.visible || animated.has(node.name) || node.name.startsWith('rotor_') || node instanceof THREE.Bone) return
    if (node instanceof THREE.Mesh && !(node instanceof THREE.SkinnedMesh) && !node.morphTargetInfluences &&
        !Array.isArray(node.material) && !node.material.transparent && node.children.length === 0) {
      const list = batches.get(node.material) ?? []
      list.push(node); batches.set(node.material, list)
    }
    node.children.forEach(collect)
  }
  collect(root)
  root.updateWorldMatrix(true,true)
  const inverse = root.matrixWorld.clone().invert(), parked = new THREE.Group(), originals: THREE.Mesh[] = []
  for (const [material, parts] of batches) {
    if (parts.length < 2) continue
    const signature = (mesh: THREE.Mesh) => Object.keys(mesh.geometry.attributes).sort().join(',')
    if (parts.some(mesh => signature(mesh) !== signature(parts[0]))) continue
    const geometries = parts.map(mesh => {
      const source = mesh.geometry, geometry = new THREE.BufferGeometry()
      for (const [key, attr] of Object.entries(source.attributes)) {
        const data = new Float32Array(attr.count * attr.itemSize)
        for (let vertex=0; vertex<attr.count; vertex++) for (let axis=0; axis<attr.itemSize; axis++) {
          data[vertex*attr.itemSize+axis] = attr.getComponent(vertex,axis)
        }
        geometry.setAttribute(key,new THREE.BufferAttribute(data,attr.itemSize))
      }
      if (source.index) geometry.setIndex(source.index)
      geometry.applyMatrix4(new THREE.Matrix4().multiplyMatrices(inverse,mesh.matrixWorld))
      return geometry
    })
    const geometry = mergeGeometries(geometries)
    if (!geometry) continue
    parked.add(new THREE.Mesh(geometry,material)); originals.push(...parts)
  }
  root.add(parked); parked.visible=false
  return (enabled:boolean) => {
    if (enabled === parked.visible) return
    parked.visible=enabled
    for (const mesh of originals) mesh.visible=!enabled
  }
}
