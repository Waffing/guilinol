import {worldUrl} from './world-url'
import * as THREE from 'three'
import {look} from './look/config'
import {nightLit, nightPeaks} from './look/night'
import {sharedKtx2Loader} from './look/tiles'
import {fetchAsset} from './world'
import type {PeakWorkerInput, PeakWorkerOutput} from './peaks-worker'
import {freezeStatic} from './static-freeze'
import {bakedFix} from './baked-fixes'

interface Section {offset:number; vertices:number; indices:number; indexOffset:number}
export interface Peaks {
  file:string; sectorSize?:number; entries:{name:string; center:[number,number,number]; baseHeight?:number; lods:Section[]; model?:string}[]
}
export interface PeakColliderData {
  name:string
  center:[number,number,number]
  vertices:Float32Array
  indices:Uint32Array
}
export interface PeaksGroup extends THREE.Group {
  colliders:PeakColliderData[]
  modelPeaks:THREE.Object3D[]
  stats:{calls:number; lod0Peaks:number; lod1Peaks:number}
  loadModels(renderer:THREE.WebGLRenderer):void
  update(camera:THREE.PerspectiveCamera, mirrorLevel?:number, range?:{cullHorizon?:number; peakLodSplit?:number},loadSectors?:boolean):void
}

function inFrustum(frustum:THREE.Frustum, pt:THREE.Vector3, radius:number) {
  const planes = frustum.planes
  for(let i=0;i<6;i++) if(planes[i].distanceToPoint(pt)<-radius) return false
  return true
}

function loadBatch(asset:Peaks, sector?:'coarse'|'detail') {
  const worker = new Worker(new URL('./peaks-worker.ts',import.meta.url),{type:'module'})
  const palette = [
    look.peakFoot,look.peakGreen,look.peakGreenDark,look.peakGreenLight,
    look.peakRock,look.peakRockDark,look.peakRockOchre,
  ].map(hex=>new THREE.Color(hex).toArray())

  let markDispatched!:()=>void
  const dispatched = new Promise<void>(r=>{markDispatched=r})
  const workerDone = fetchAsset(asset.file).then(packed=>{
    let entries = asset.entries
    if(sector) {
      // Each procedural peak has two pairs of uint32 offsets before the gzip member.
      const header = new DataView(packed)
      let cursor = 0
      entries = entries.map(entry=>{
        if(entry.model)return entry
        const lods = entry.lods.map(lod=>{
          const source = sector==='coarse'?entry.lods[1]:lod
          const indexOffset = header.getUint32(cursor,true), offset = header.getUint32(cursor+4,true)
          cursor += 8
          return {...source,indexOffset,offset}
        })
        return {...entry,lods}
      })
      packed = packed.slice(cursor)
    }
    const workerPromise = new Promise<PeakWorkerOutput>((resolve,reject)=>{
      worker.onmessage = event=>{worker.terminate();resolve(event.data)}
      worker.onerror = err=>{worker.terminate();reject(err)}
      const msg:PeakWorkerInput = {
        packed, entries, palette,
        bareFrom:look.peakBareFrom, rockShare:look.peakRockShare, jitter:look.peakJitter,
        yueyaBaked:bakedFix('yueya-slope'),
      }
      worker.postMessage(msg,[packed])
    })
    markDispatched()
    return workerPromise
  }).catch(err=>{markDispatched();throw err})

  const modelEntries = asset.entries.filter(e=>e.model)
  const finish = workerDone.then(data=>{
    const group = assemblePeaks(data,[])
    group.userData.sector = sector
    group.userData.modelEntries = modelEntries
    return group
  })
  return {dispatched, finish}
}

export function startPeaks(asset:Peaks) {
  const size = asset.sectorSize
  if(!size)return loadBatch(asset)
  const coarse = loadBatch({...asset,file:'peaks-far.bin'},'coarse')
  const finish = coarse.finish.then(base=>{
    const groups = new Map<string,Peaks['entries']>()
    for(const entry of asset.entries) {
      if(entry.model)continue
      const [x,,z] = entry.center
      const key = Math.floor(x/size)+'_'+Math.floor(z/size)
      const group = groups.get(key)??[]
      group.push(entry);groups.set(key,group)
    }
    const loaded = new Map<string,PeaksGroup>()
    const retry = new Map<string,number>()
    const hidden = new Set<string>()
    const coarseColliders = base.colliders
    let pending = false
    const scene = new THREE.Group()
    scene.matrixAutoUpdate = false
    scene.matrixWorldAutoUpdate = false
    scene.add(base)
    const group:PeaksGroup = Object.assign(scene,{
      colliders:coarseColliders, modelPeaks:base.modelPeaks, stats:{...base.stats},
      loadModels:(renderer:THREE.WebGLRenderer)=>base.loadModels(renderer),
      update(camera:THREE.PerspectiveCamera,level?:number,range?:Parameters<PeaksGroup['update']>[2],loadSectors=true) {
        const {x,z} = camera.position
        const near = new Map<string,number>()
        const demand=Math.max(800,(range?.peakLodSplit??800)*camera.zoom+256)
        for(let rz=Math.floor((z-demand)/size);rz<=Math.floor((z+demand)/size);rz++) {
          for(let cx=Math.floor((x-demand)/size);cx<=Math.floor((x+demand)/size);cx++) {
            const key = cx+'_'+rz
            const entries=groups.get(key)
            if(!entries)continue
            let nearest=Infinity
            for(const {center:[px,,pz]} of entries)nearest=Math.min(nearest,Math.hypot(px-x,pz-z))
            if(nearest<=demand)near.set(key,nearest)
          }
        }
        let changed = false
        for(const [key,batch] of loaded) if(!near.has(key)) {
          group.remove(batch)
          batch.traverse(node=>{
            if(node instanceof THREE.Mesh){node.geometry.dispose();node.material.dispose()}
          })
          loaded.delete(key);changed=true
        }
        if(loadSectors && !pending) {
          const next = [...near].filter(([key])=>!loaded.has(key)&&(retry.get(key)??0)<=performance.now())
            .sort((a,b)=>a[1]-b[1])[0]
          if(next) {
            const key = next[0]
            pending=true
            void loadBatch({entries:groups.get(key)!,file:'peaks-'+key+'.bin'},'detail').finish.then(batch=>{
              loaded.set(key,batch);group.add(batch);refreshColliders()
            }).catch(err=>{retry.set(key,performance.now()+10000);console.warn(key,err)})
              .finally(()=>{pending=false})
          }
        }
        if(changed)refreshColliders()
        base.update(camera,level,range)
        Object.assign(group.stats,base.stats)
        for(const batch of loaded.values()){
          batch.update(camera,level,range)
          group.stats.calls+=batch.stats.calls
          group.stats.lod0Peaks+=batch.stats.lod0Peaks
          group.stats.lod1Peaks+=batch.stats.lod1Peaks
        }
      },
    })
    function refreshColliders(){
      hidden.clear()
      const detail:PeakColliderData[]=[]
      for(const batch of loaded.values())for(const collider of batch.colliders){
        hidden.add(collider.name);detail.push(collider)
      }
      base.userData.hidden = hidden
      base.userData.visibilityChanged = true
      group.colliders=coarseColliders.filter(c=>!hidden.has(c.name)).concat(detail)
    }
    return group
  })
  return {dispatched:coarse.dispatched,finish}
}

export async function loadPeaks(asset:Peaks):Promise<PeaksGroup> {
  return startPeaks(asset).finish
}

function assemblePeaks(data:PeakWorkerOutput, models:THREE.Object3D[]):PeaksGroup {

  const material = new THREE.MeshStandardMaterial({flatShading:true,vertexColors:true,roughness:look.roughness,metalness:look.metalness})
  nightPeaks(material)

  const worldSphere = new THREE.Sphere(new THREE.Vector3(0,200,0),25000)

  function buildGeometry(pos:Float32Array, norm:Int8Array, col:Float32Array, height:Uint8Array, pick:Uint16Array) {
    const geom = new THREE.BufferGeometry()
    geom.setAttribute('position',new THREE.BufferAttribute(pos,3))
    geom.setAttribute('normal',new THREE.BufferAttribute(norm,3,true))
    geom.setAttribute('color',new THREE.BufferAttribute(col,3))
    geom.setAttribute('aHeight',new THREE.BufferAttribute(height,1,true))
    geom.setAttribute('aPick',new THREE.BufferAttribute(pick,1,true))
    geom.boundingSphere = worldSphere
    return geom
  }

  const geom0 = buildGeometry(data.pos0,data.norm0,data.col0,data.height0,data.pick0)
  const geom1 = buildGeometry(data.pos1,data.norm1,data.col1,data.height1,data.pick1)

  const perPeakIdx0 = data.peaks[0]?.idx0.length ?? 9216
  let idxArray0 = new Uint32Array(Math.min(data.peaks.length,28)*perPeakIdx0)
  let idxAttr0 = new THREE.BufferAttribute(idxArray0,1)
  idxAttr0.setUsage(THREE.DynamicDrawUsage)
  geom0.setIndex(idxAttr0)
  geom0.setDrawRange(0,0)

  const totalIdx1 = data.peaks.reduce((sum,p)=>sum+p.idx1.length,0)
  const idxArray1 = data.pos1.length/3 > 65535 ? new Uint32Array(totalIdx1) : new Uint16Array(totalIdx1)
  const idxAttr1 = new THREE.BufferAttribute(idxArray1,1)
  idxAttr1.setUsage(THREE.DynamicDrawUsage)
  geom1.setIndex(idxAttr1)
  geom1.setDrawRange(0,0)

  // Named proxy hierarchy so Raycaster hits keep `hit.object.parent.name === peak.name` (e.g. '独秀峰').
  const proxies = data.peaks.map(peak=>{
    const anchor = new THREE.Group()
    anchor.name = peak.name
    const proxy = new THREE.Object3D()
    anchor.add(proxy)
    return proxy
  })

  const mesh0 = freezeStatic(new THREE.Mesh(geom0,material))
  const mesh1 = freezeStatic(new THREE.Mesh(geom1,material))
  mesh0.frustumCulled = false; mesh0.visible = false; mesh0.name = 'peaks-lod0'
  mesh1.frustumCulled = false; mesh1.visible = false; mesh1.name = 'peaks-lod1'
  mesh0.raycast = ()=>{}
  mesh1.raycast = ()=>{}
  for(const [mesh,lod] of [[mesh0,0],[mesh1,1]] as const){
    const ends:number[]=[];let end=0
    for(const peak of data.peaks){
      if(!lod)end=peak.vStart0+peak.vCount0
      else for(const index of peak.idx1)end=Math.max(end,index+1)
      ends.push(end)
    }
    mesh.userData.peakRanges=()=>({ends,peaks:data.peaks})
    mesh.userData.peakSource=(vertex:number)=>data.peaks[ends.findIndex(limit=>vertex<limit)]
  }

  // Initial hysteresis state matches THREE.LOD: level 1 starts visible, so switching into LOD 0 uses 0.95*split.
  const farState = new Uint8Array(data.peaks.length).fill(1)
  let prevMask0 = -1n, prevMask1 = -1n
  const lastPos = new THREE.Vector3(Infinity,Infinity,Infinity)
  const lastQuat = new THREE.Quaternion()
  let lastMirror = NaN, lastHorizon = NaN, lastLodSplit = NaN
  const frustum = new THREE.Frustum()
  const projScreen = new THREE.Matrix4()
  const pt = new THREE.Vector3()
  const stats = {calls:0, lod0Peaks:0, lod1Peaks:0}

  const colliders:PeakColliderData[] = data.peaks.map(p=>({
    name:p.name,
    center:p.center,
    vertices:data.pos0.subarray(p.vStart0*3,(p.vStart0+p.vCount0)*3),
    indices:p.idx0.length===data.localIdx0.length ? data.localIdx0 : p.idx0.map(index=>index-p.vStart0),
  }))

  const group = Object.assign(new THREE.Group(),{
    colliders,
    modelPeaks:models,
    stats,
    update(camera:THREE.PerspectiveCamera, mirrorLevel=148, range?:{cullHorizon?:number; peakLodSplit?:number}) {
      const cullHorizon = range?.cullHorizon ?? look.fogHorizonTo
      const lodSplit = range?.peakLodSplit ?? 800
      if(
        !group.userData.visibilityChanged && camera.position.distanceToSquared(lastPos)<4 &&
        lastQuat.angleTo(camera.quaternion)<.012 &&
        cullHorizon===lastHorizon &&
        lodSplit===lastLodSplit &&
        (mirrorLevel===lastMirror || (Number.isFinite(mirrorLevel) && Number.isFinite(lastMirror) && Math.abs(mirrorLevel-lastMirror)<.5))
      ) return
      group.userData.visibilityChanged=false
      lastPos.copy(camera.position); lastQuat.copy(camera.quaternion); lastMirror = mirrorLevel
      lastHorizon = cullHorizon; lastLodSplit = lodSplit
      camera.updateMatrixWorld()
      frustum.setFromProjectionMatrix(projScreen.multiplyMatrices(camera.projectionMatrix,camera.matrixWorldInverse))
      const cxCam = camera.position.x, cyCam = camera.position.y, czCam = camera.position.z
      const invZoom = 1/camera.zoom
      const mirrorOn = Number.isFinite(mirrorLevel) && cyCam>=mirrorLevel+.2 && cyCam<=4000

      let mask0 = 0n, mask1 = 0n
      const vis0:number[] = [], vis1:number[] = []
      for(let i=0;i<data.peaks.length;i++) {
        const p = data.peaks[i]
        const [px,py,pz] = p.center
        const meters = Math.hypot(cxCam-px,cyCam-py,czCam-pz)
        if(meters-p.radius>cullHorizon)continue
        const dist = meters*invZoom
        // Independently streamed sectors and the city-wide coarse batch must
        // agree on which batch owns each peak at the transition.
        const limit = !group.userData.sector && farState[i] ? lodSplit*.95 : lodSplit
        const isFar = dist>=limit
        farState[i] = isFar ? 1 : 0

        pt.set(px,py,pz)
        let visible = inFrustum(frustum,pt,p.radius)
        if(!visible && mirrorOn && py+p.radius>=mirrorLevel) {
          pt.set(px,2*mirrorLevel-py,pz)
          visible = inFrustum(frustum,pt,p.radius)
        }
        if(!visible) continue
        if(isFar && group.userData.sector==='detail')continue
        if(!isFar && group.userData.hidden?.has(p.name))continue
        const bit = 1n<<BigInt(i)
        if(isFar || group.userData.sector==='coarse') { mask1 |= bit; vis1.push(i) }
        else { mask0 |= bit; vis0.push(i) }
      }

      if(mask0!==prevMask0) {
        prevMask0 = mask0
        const needed = vis0.reduce((sum,i)=>sum+data.peaks[i].idx0.length,0)
        if(needed>idxArray0.length) {
          idxArray0 = new Uint32Array(Math.max(needed,idxArray0.length*2))
          idxAttr0 = new THREE.BufferAttribute(idxArray0,1)
          idxAttr0.setUsage(THREE.DynamicDrawUsage)
          geom0.setIndex(idxAttr0)
        }
        let cursor = 0
        for(const i of vis0) {
          const slice = data.peaks[i].idx0
          idxArray0.set(slice,cursor)
          cursor += slice.length
        }
        idxAttr0.clearUpdateRanges()
        if(cursor>0) idxAttr0.addUpdateRange(0,cursor)
        idxAttr0.needsUpdate = true
        geom0.setDrawRange(0,cursor)
        mesh0.visible = cursor>0
      }

      if(mask1!==prevMask1) {
        prevMask1 = mask1
        let cursor = 0
        for(const i of vis1) {
          const slice = data.peaks[i].idx1
          idxArray1.set(slice,cursor)
          cursor += slice.length
        }
        idxAttr1.clearUpdateRanges()
        if(cursor>0) idxAttr1.addUpdateRange(0,cursor)
        idxAttr1.needsUpdate = true
        geom1.setDrawRange(0,cursor)
        mesh1.visible = cursor>0
      }

      stats.lod0Peaks = vis0.length
      stats.lod1Peaks = vis1.length
      stats.calls = (mesh0.visible?1:0)+(mesh1.visible?1:0)+models.length
    },
  }) as PeaksGroup

  const raySphere = new THREE.Sphere(), vA = new THREE.Vector3(), vB = new THREE.Vector3(), vC = new THREE.Vector3(), hitVec = new THREE.Vector3()
  group.raycast = (raycaster:THREE.Raycaster, intersects:THREE.Intersection[])=>{
    const ray = raycaster.ray
    for(let i=0;i<data.peaks.length;i++) {
      const p = data.peaks[i]
      if(group.userData.hidden?.has(p.name))continue
      raySphere.center.set(p.center[0],p.center[1],p.center[2])
      raySphere.radius = p.radius
      if(!ray.intersectsSphere(raySphere)) continue
      const {vertices:verts,indices:idx} = colliders[i]
      for(let t=0;t<idx.length;t+=3) {
        const a = idx[t]*3, b = idx[t+1]*3, c = idx[t+2]*3
        vA.set(verts[a],verts[a+1],verts[a+2])
        vB.set(verts[b],verts[b+1],verts[b+2])
        vC.set(verts[c],verts[c+1],verts[c+2])
        if(!ray.intersectTriangle(vA,vB,vC,true,hitVec)) continue
        const distance = ray.origin.distanceTo(hitVec)
        if(distance>=raycaster.near && distance<=raycaster.far) {
          intersects.push({distance, point:hitVec.clone(), object:proxies[i], faceIndex:t/3, face:null})
        }
      }
    }
  }

  group.add(mesh0,mesh1,...models)
  group.matrixAutoUpdate = false
  group.matrixWorldAutoUpdate = false
  group.loadModels = renderer => {
    const entries = group.userData.modelEntries as Peaks['entries']|undefined
    if(!entries?.length || group.userData.modelsStarted) return
    group.userData.modelsStarted = true
    void (async()=>{
      const [{GLTFLoader},{MeshoptDecoder},basis] = await Promise.all([
        import('three/addons/loaders/GLTFLoader.js'),
        import('three/addons/libs/meshopt_decoder.module.js'),
        sharedKtx2Loader(renderer),
      ])
      const loader = new GLTFLoader().setKTX2Loader(basis).setMeshoptDecoder(MeshoptDecoder)
      for(const entry of entries){
        if(!entry.model) continue
        const url = entry.model.includes('/')?`./${entry.model}`:worldUrl(entry.model)
        try{
          const {scene} = await loader.loadAsync(url)
          const holder = new THREE.Group()
          holder.name = entry.name
          holder.position.set(entry.center[0], entry.baseHeight??entry.center[1], entry.center[2])
          scene.traverse(node=>{
            if(/^collision/i.test(node.name)||node.name==='lod1'||node.name==='lod2') node.visible = false
            if(node instanceof THREE.Mesh) for(const material of [node.material].flat()) nightLit(material)
          })
          holder.add(scene)
          group.add(holder)
          freezeStatic(holder)
          models.push(holder)
        }catch(error){console.warn(entry.name, error)}
      }
    })()
  }
  return group
}
