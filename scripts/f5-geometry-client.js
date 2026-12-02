import R from '@dimforge/rapier3d-compat'
import {detail} from '../web/src/world'
import {setBridgeRepairKeepouts} from '../web/src/ground-repair'
import {registerTunnels} from '../web/src/tunnels'
import {filterBridgeOverRoad, weldedSurface, roadSettings, landmarkFaces, weldedIndexed} from '../web/src/walk/collider-geometry'
import {sanitizeTrimesh,initRapierWithMemoryProbe,getRapierWasmBytes} from '../web/src/walk/rapier-guard'
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js'
import {MeshoptDecoder} from 'three/addons/libs/meshopt_decoder.module.js'
import {MathUtils, MeshBasicMaterial, Vector3} from 'three'

function summarize({vertices,indices}) {
  const points = Array.from({length:vertices.length/3}, (_,index)=>new Vector3().fromArray(vertices,index*3))
  const min = new Vector3(Infinity,Infinity,Infinity), max = min.clone().negate()
  for(const point of points){min.min(point);max.max(point)}
  const faces=new Set()
  let minEdge=Infinity,minArea=Infinity,collinear=0,duplicates=0
  for(let offset=0;offset<indices.length;offset+=3){
    const ids=Array.from(indices.subarray(offset,offset+3)), [first,second,third]=ids.map(id=>points[id])
    const area=second.clone().sub(first).cross(third.clone().sub(first)).length()/2
    minArea=Math.min(minArea,area);if(area===0)collinear++
    minEdge=Math.min(minEdge,first.distanceTo(second),second.distanceTo(third),third.distanceTo(first))
    const key=ids.sort((left,right)=>left-right).join(',');if(faces.has(key))duplicates++;faces.add(key)
  }
  return {vertices:points.length,triangles:indices.length/3,min:min.toArray(),max:max.toArray(),minEdge,minArea,collinear,duplicates,
    dropped:sanitizeTrimesh(vertices,indices)?.droppedTris??indices.length/3}
}

export async function audit(sample){
  const manifest=await (await fetch('./world/manifest.json')).json()
  setBridgeRepairKeepouts(manifest.landmarks)
  registerTunnels(manifest.tunnels,manifest.groundCutouts,manifest.shizijieUnderpass)
  const tile=manifest.chunks.find(chunk=>chunk.file==='102_38.glc')
  const data=await detail(tile,new AbortController().signal,undefined,manifest.tunnels,manifest.groundCutouts,manifest.shizijieUnderpass)
  const generator=weldedSurface(filterBridgeOverRoad(data.streets.road,data.deck),null,data,...roadSettings)
  let road=generator.next();while(!road.done)road=generator.next()
  if(sample==='walk'||sample==='fallback'){
    const {createPhysics}=await import('../web/src/walk/physics')
    const {TileGrid}=await import('../web/src/tile-grid')
    const neighbor=manifest.chunks.find(chunk=>chunk.file==='101_38.glc')
    const adjacent=await detail(neighbor,new AbortController().signal,undefined,manifest.tunnels,manifest.groundCutouts,manifest.shizijieUnderpass)
    const stream={radius:384,loaded:new Map([[tile,data],[neighbor,adjacent]]),grid:new TileGrid(manifest),tileRevision:1,collisionLandmarks:new Map(),forest:{loaded:new Map()}}
    const sim=await createPhysics(manifest,stream,{colliders:[],modelPeaks:[]})
    const fallback=sample==='fallback'
    let injected=0
    if(fallback){
      const build=sim.world.createCollider.bind(sim.world)
      sim.world.createCollider=(desc,...args)=>{
        if(desc.shape.indices?.length>3072){
          if(injected++)throw Error('Large mesh retried after injected failure')
          throw new Error('out of memory (test fixture)')
        }
        return build(desc,...args)
      }
    }
    let probes=0
    let maxBytes=0
    for(let east=-588;east>=-820;east-=2){
      sim.sync(east,-212)
      for(const offset of [-2,0,2]){
        if(!sim.surface(east+offset,-212,'ground'))throw Error(`Missing support at ${east+offset}`)
        probes++
      }
      maxBytes=Math.max(maxBytes,getRapierWasmBytes()??0)
    }
    const stats=sim.getDiagStats()
    if(sim.locked||stats.trimeshTrapCount!==(fallback?1:0)||!stats.compactCollisions||!(stats.wasmBytes>0))throw Error('Incomplete spawn collision world')
    if(fallback?injected!==1||stats.collisionRadiusLimit!==48:!stats.collidersByKind.road||!stats.collidersByKind.sidewalk)throw Error('Unexpected collision fallback')
    sim.world.free();return {probes,maxBytes,...stats}
  }
  if(sample){
    const sidewalk=weldedSurface(data.streets.sidewalk,null,data,.65,.38,1.4,2.4)
    let walk=sidewalk.next();while(!walk.done)walk=sidewalk.next()
    const mesh=sample.kind==='road'?road.value:walk.value
    await initRapierWithMemoryProbe(()=>R.init())
    const world=new R.World({x:0,y:-9.81,z:0}), before=getRapierWasmBytes()
    for(let copy=0;copy<4;copy++)world.createCollider(R.ColliderDesc.trimesh(mesh.vertices,mesh.indices,sample.fix?R.TriMeshFlags.FIX_INTERNAL_EDGES:undefined))
    const after=getRapierWasmBytes(),faces=4*mesh.indices.length/3
    world.free()
    if(!before||!after)throw Error('Missing memory probe')
    return {...sample,faces,before,after,heapGrowthBytesPerFace:(after-before)/faces}
  }
  const entry=manifest.landmarks.find(item=>item.id==='nikoniko')
  const loader=new GLTFLoader().setMeshoptDecoder(MeshoptDecoder)
  loader.register(()=>({name:'audit-skip-textures',loadMaterial:()=>Promise.resolve(new MeshBasicMaterial())}))
  const {scene}=await loader.parseAsync(await (await fetch(entry.file)).arrayBuffer(),'./')
  scene.position.fromArray(entry.position);scene.rotation.y=MathUtils.degToRad(entry.rotation);scene.updateMatrixWorld(true)
  const tagged=scene.getObjectByName('mesh_9'),parent=scene.getObjectByName('collision_surface')
  const meshes=[];parent?.traverse(child=>{if(child.isMesh)meshes.push(child)})
  if(!tagged||meshes.length!==1)throw Error('Unexpected landmark mesh hierarchy')
  const [node]=meshes
  const {vertices,lowSlabs}=landmarkFaces(node,entry.id,parent.name,scene.position.y)
  const slab=weldedIndexed(vertices,lowSlabs),rapier={}
  await R.init()
  for(const [name,mesh] of [['road',road.value],['slab',slab]])for(const flags of [undefined,R.TriMeshFlags.FIX_INTERNAL_EDGES]){
    const world=new R.World({x:0,y:-9.81,z:0})
    for(let count=0;count<300;count++)world.createCollider(R.ColliderDesc.trimesh(mesh.vertices,mesh.indices,flags))
    world.step();world.free()
    rapier[`${name}/${flags===undefined?'plain':'FIX_INTERNAL_EDGES'}`]='300 colliders built'
  }
  return {rapierVersion:R.version(),rapier,'road:102_38.glc':summarize(road.value),mesh9Parent:tagged.parent.name,[`nikoniko/collision_surface/slab/${node.name}`]:summarize(slab)}
}
