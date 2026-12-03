import * as THREE from 'three'
import {mergeGeometries} from 'three/addons/utils/BufferGeometryUtils.js'
import {bindStreetSurface,streetSurfaceMat} from './streets'
import {MAIN_DETAIL_LAYER} from './look/mirror-layer'

// Retain the authored road and sidewalk material slots in the GLB for the
// pipeline. The street renderer distinguishes the two by vertex attributes,
// so their strips can share one draw per LOD after decoding.
export function batchRiverBridgePaving(root:THREE.Object3D, retired:Set<THREE.BufferGeometry|THREE.Material|THREE.Texture>) {
  root.updateWorldMatrix(true,true)
  for(const name of ['lod0','lod1','lod2']){
    const lod=root.getObjectByName(name)
    if(!lod)continue
    const local=new THREE.Matrix4().copy(lod.matrixWorld).invert()
    const parts:THREE.BufferGeometry[]=[]
    const sources:THREE.Mesh[]=[]
    lod.traverse(node=>{
      if(!(node instanceof THREE.Mesh)||node.material!==streetSurfaceMat)return
      const input=node.geometry as THREE.BufferGeometry
      const pos=input.getAttribute('position'),kind=input.getAttribute('aSurface')
      const transform=new THREE.Matrix4().multiplyMatrices(local,node.matrixWorld)
      const vertex=new THREE.Vector3(),positions=new Float32Array(pos.count*3)
      for(let i=0;i<pos.count;i++)vertex.fromBufferAttribute(pos,i).applyMatrix4(transform).toArray(positions,3*i)
      const part=new THREE.BufferGeometry()
      part.setAttribute('position',new THREE.BufferAttribute(positions,3))
      part.setIndex(input.index)
      bindStreetSurface(part,kind.getX(0)===0?'road':'sidewalk')
      sources.push(node)
      parts.push(part)
    })
    if(parts.length){
      const geometry=mergeGeometries(parts)
      if(geometry){
        for(const source of sources){source.removeFromParent();retired.add(source.geometry)}
        const mesh=new THREE.Mesh(geometry,streetSurfaceMat)
        mesh.name=name+'_paving'
        // The solid girder below the paving is the reflecting surface from the river.
        mesh.layers.set(MAIN_DETAIL_LAYER)
        lod.add(mesh)
      }
      for(const part of parts)part.dispose()
    }
  }
}
