// Horizontal reach of the rendered near mesh, shared proxy, and far cards.
// Yaw preserves radius. A slope tilt adds at most |height| * sin(treeLean).
import {Color, Matrix4, Quaternion, Vector3} from 'three'
import {applyTreeVariant, buildTreeProxyMeshes, treeNearAsset} from '../web/src/look/trees'
import {look} from '../web/src/look/config'
import treeSpecs from '../pipeline/tree-specs.json'

const proxies = buildTreeProxyMeshes()
const radii = treeSpecs.species.map(spec => {
  const near = treeNearAsset(spec.id).geometry.getAttribute('position')
  return spec.variants.map((_, seed) => {
    const nearMatrix = new Matrix4(), proxyMatrix = new Matrix4()
    const group = applyTreeVariant(spec.id, seed, 1, 0, new Quaternion(), 0, 0, 0,
      nearMatrix, proxyMatrix, new Color(), new Color())
    let radius = 0
    function measure(p: Vector3, matrix: Matrix4) {
      p.applyMatrix4(matrix)
      radius = Math.max(radius, Math.hypot(p.x, p.z) + Math.abs(p.y) * Math.sin(look.treeLean))
    }
    for (let i = 0; i < near.count; i++) measure(new Vector3().fromBufferAttribute(near,i),nearMatrix)
    const proxy = proxies[group]
    proxy.computeBoundingBox()
    const {min,max} = proxy.boundingBox!
    // Each card, including the horizontal canopy, fits inside the proxy's box.
    for (const x of [min.x,max.x]) for (const y of [min.y,max.y]) for (const z of [min.z,max.z])
      measure(new Vector3(x,y,z),proxyMatrix)
    return radius + 0.001
  })
})
console.log(JSON.stringify(radii))
