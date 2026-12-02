import {inRegion} from '../../../lib/play-region'
import {isUnsafeStairwellSpot} from '../safe-spot'
import neHall from '../../../pipeline/landmarks/central_square_ne_hall.json'
import R from '@dimforge/rapier3d-compat'
import * as THREE from 'three'
import type {PeakColliderData, PeaksGroup} from '../peaks'
import type {Stream} from '../stream'
import {fetchAsset,type Manifest,type Tile} from '../world'
import {look} from '../look/config'
import {isStrictMobileDevice} from '../render-config'
import {bikeConfig, walkConfig as cfg} from './config'
import {probeCarDismount, probeCarMount} from './car'
import {trafficPushGuard} from './traffic-push'
import {probeLocalDismount, probeLocalMount} from './ride'
import {onOldSouthSlope,yueyaShoulderHeight} from '../yueya-slope'
import {CAR_SCALE} from '../drive/scale'
import {ROAD_BARRIER_STRIDE} from '../road-barriers'
import {fault} from '../telemetry'
import {breadcrumb,captureError,captureSignal} from '../sentry'
import {
  createOomBurstTracker,
  createRapierReportBudget,
  createSafeHeightfieldCollider,
  createSafeTrimeshCollider,
  getRapierWasmBytes,
  initRapierWithMemoryProbe,
  isFiniteVec3,
  isPositiveFinite,
  isRapierOomError,
  isRapierWorldLockedError,
  safeWorldStep,
  type TrimeshData,
} from './rapier-guard'
import {
  clampCameraToObstacleVolumes,
  expandVolumeToCuboids,
  resolveObstacleVolumesStep,
  type ObstacleStepActor,
  type ObstacleStepResult,
  type ObstacleVolumeSpec,
} from './obstacle-volumes'

type Outline = import('../buildings').Building
type Kind = 'ground'|'overview'|'road'|'deck'|'deckThin'|'building'|'peak'|'tree'|'rail'|'sidewalk'|'landmark'
type Detail = Awaited<ReturnType<typeof import('../world').detail>>
type Region = {data:Detail|undefined,colliders:R.Collider[],barrierColliders:R.Collider[],rings:Outline[],surfaces?:Generator<boolean>}

export interface BikeHullProbeInput {
  prevX: number
  prevZ: number
  x: number
  z: number
  footY: number
  heading: number
  pitch?: number
  dirSign: -1 | 0 | 1
  kind?: 'bike' | 'bicycle'
}

export interface BikeHullProbeResult {
  blocked: boolean
  reason: '' | 'building' | 'collision'
  normalX: number
  normalZ: number
  wasOverlapping: boolean
}
const identity = {x:0,y:0,z:0,w:1}, down = {x:0,y:-1,z:0}, up = {x:0,y:1,z:0}
const candidates = [{dx:0,dz:0}]
for(let dx=-cfg.search;dx<=cfg.search;dx+=2) for(let dz=-cfg.search;dz<=cfg.search;dz+=2)
  if((dx||dz)&&Math.hypot(dx,dz)<=cfg.search)candidates.push({dx,dz})
candidates.sort((first,second)=>Math.hypot(first.dx,first.dz)-Math.hypot(second.dx,second.dz))
// 复位（IDOK-234）在 cfg.search 之外再用 4 m 网格搜到 200 m：漓江江心离岸可能超过 64 m。
const unstuckCandidates=[...candidates]
for(let dx=-200;dx<=200;dx+=4) for(let dz=-200;dz<=200;dz+=4){const d=Math.hypot(dx,dz);if(d>cfg.search&&d<=200)unstuckCandidates.push({dx,dz})}
unstuckCandidates.sort((first,second)=>Math.hypot(first.dx,first.dz)-Math.hypot(second.dx,second.dz))

function field(cells:number,sample:(col:number,row:number)=>number){
  const heights = new Float32Array((cells+1)**2)
  for(let col=0;col<=cells;col++)for(let row=0;row<=cells;row++){
    const value=sample(col,row)
    heights[col*(cells+1)+row]=Number.isFinite(value)?value:0
  }
  return {cells,heights}
}
function fineField(data:Awaited<ReturnType<typeof import('../world').detail>>){
  const geometry=data.groundMesh.geometry, positions=geometry.getAttribute('position')
  const stride=geometry.parameters.widthSegments+1
  const tile=data.group.position
  const yueya=tile.x<=504&&tile.x+256>=167&&tile.z<=856&&tile.z+256>=536
  return field(64,(col,row)=>{
    const at=row*65+col, coarse=(row>>1)*stride+(col>>1)
    const visible=stride===65?positions.getY(at):(col%2&&row%2)?(positions.getY(coarse+1)+positions.getY(coarse+stride))/2:
      (positions.getY(coarse)+positions.getY(coarse+(col%2)+(row%2)*stride))/2
    if(data.water[at]===-32768 && data.railCutVertices.size){
      const cuts=data.railCutVertices
      if(stride===65 ? cuts.has(at) : (col%2 && row%2)
        ? cuts.has(coarse+1)||cuts.has(coarse+stride)
        : cuts.has(coarse)||cuts.has(coarse+(col%2)+(row%2)*stride))return visible
    }
    if(yueya&&data.water[at]===-32768){
      const east=tile.x+col*4,south=tile.z+row*4
      if(onOldSouthSlope(east,south))return visible
      return Math.max(visible,yueyaShoulderHeight(east,data.terrain[at]/10,south))
    }
    return Math.max(visible,(data.water[at]===-32768?data.terrain[at]:data.water[at])/10)
  })
}
function vertexWeldKey(x:number,y:number,z:number):number|string{
  const ix=Math.round(x*100), iy=Math.round(y*100), iz=Math.round(z*100)
  // Fast safe-integer 52-bit key for tile-local / near-origin coordinates (17 + 18 + 17 bits), zero string GC.
  if(ix>=-65536&&ix<65536&&iy>=-65536&&iy<196608&&iz>=-65536&&iz<65536){
    return ((ix+65536)*34359738368)+((iy+65536)*131072)+(iz+65536)
  }
  return `${ix},${iy},${iz}`
}
function weldedIndexed(vertices:Float32Array, rawIndices:number[]):TrimeshData|null{
  const verts:number[]=[],idxList:number[]=[],seen=new Map<number|string,number>()
  const vertexCount=Math.floor(vertices.length/3)
  const addVertex=(corner:number)=>{
    if(!Number.isInteger(corner)||corner<0||corner>=vertexCount)return -1
    const i=3*corner
    const x=vertices[i],y=vertices[i+1],z=vertices[i+2]
    if(!isFiniteVec3(x,y,z))return -1
    const key=vertexWeldKey(x,y,z)
    let idx=seen.get(key)
    if(idx===undefined){idx=verts.length/3;seen.set(key,idx);verts.push(x,y,z)}
    return idx
  }
  for(let t=0;t+2<rawIndices.length;t+=3){
    const a=addVertex(rawIndices[t]),b=addVertex(rawIndices[t+1]),c=addVertex(rawIndices[t+2])
    if(a>=0&&b>=0&&c>=0&&a!==b&&b!==c&&c!==a)idxList.push(a,b,c)
  }
  return idxList.length?{vertices:Float32Array.from(verts),indices:Uint32Array.from(idxList),flags:R.TriMeshFlags.FIX_INTERNAL_EDGES}:null
}
function filterBridgeOverRoad(road: Float32Array, deck: Float32Array) {
  if (!road.length || !deck.length) return road
  const pad = cfg.radius + .06, cell = 8, dim = 32
  const buckets = new Map<number, number[]>()
  const dBounds: number[] = []
  for (let i = 0, tri = 0; i + 8 < deck.length; i += 9, tri++) {
    const minX = Math.min(deck[i], deck[i + 3], deck[i + 6]) - pad
    const maxX = Math.max(deck[i], deck[i + 3], deck[i + 6]) + pad
    const minZ = Math.min(deck[i + 2], deck[i + 5], deck[i + 8]) - pad
    const maxZ = Math.max(deck[i + 2], deck[i + 5], deck[i + 8]) + pad
    const minY = Math.min(deck[i + 1], deck[i + 4], deck[i + 7])
    const maxY = Math.max(deck[i + 1], deck[i + 4], deck[i + 7])
    dBounds.push(minX, maxX, minZ, maxZ, minY, maxY)
    const cx0 = Math.max(0, Math.min(dim - 1, Math.floor(minX / cell)))
    const cx1 = Math.max(0, Math.min(dim - 1, Math.floor(maxX / cell)))
    const cz0 = Math.max(0, Math.min(dim - 1, Math.floor(minZ / cell)))
    const cz1 = Math.max(0, Math.min(dim - 1, Math.floor(maxZ / cell)))
    for (let cz = cz0; cz <= cz1; cz++) for (let cx = cx0; cx <= cx1; cx++) {
      const k = cz * dim + cx
      let arr = buckets.get(k)
      if (!arr) { arr = []; buckets.set(k, arr) }
      arr.push(tri)
    }
  }
  const kept: number[] = []
  for (let i = 0; i + 8 < road.length; i += 9) {
    const minX = Math.min(road[i], road[i + 3], road[i + 6])
    const maxX = Math.max(road[i], road[i + 3], road[i + 6])
    const minZ = Math.min(road[i + 2], road[i + 5], road[i + 8])
    const maxZ = Math.max(road[i + 2], road[i + 5], road[i + 8])
    const minY = Math.min(road[i + 1], road[i + 4], road[i + 7])
    const midY = (road[i + 1] + road[i + 4] + road[i + 7]) / 3
    const cx0 = Math.max(0, Math.min(dim - 1, Math.floor(minX / cell)))
    const cx1 = Math.max(0, Math.min(dim - 1, Math.floor(maxX / cell)))
    const cz0 = Math.max(0, Math.min(dim - 1, Math.floor(minZ / cell)))
    const cz1 = Math.max(0, Math.min(dim - 1, Math.floor(maxZ / cell)))
    let blockedByBridge = false
    outer: for (let cz = cz0; cz <= cz1; cz++) for (let cx = cx0; cx <= cx1; cx++) {
      const list = buckets.get(cz * dim + cx)
      if (!list) continue
      for (const tri of list) {
        const b = tri * 6
        if (maxX >= dBounds[b] && minX <= dBounds[b + 1] && maxZ >= dBounds[b + 2] && minZ <= dBounds[b + 3]
          && midY > dBounds[b + 5] + .08 && minY < dBounds[b + 4] + 2.5) {
          blockedByBridge = true
          break outer
        }
      }
    }
    if (!blockedByBridge) {
      for (let j = 0; j < 9; j++) kept.push(road[i + j])
    }
  }
  return kept.length === road.length ? road : Float32Array.from(kept)
}

function* weldedSurface(raw:Float32Array, corners:number[]|null, data:Detail, maxGap:number, minRun:number, maxRun:number, runScale:number){
  const verts:number[]=[],idxList:number[]=[],seen=new Map<number|string,number>()
  const addVertex=(corner:number)=>{
    const i=3*corner
    const key=vertexWeldKey(raw[i],raw[i+1],raw[i+2])
    let idx=seen.get(key)
    if(idx===undefined){idx=verts.length/3;seen.set(key,idx);verts.push(raw[i],raw[i+1],raw[i+2])}
    return idx
  }
  if(corners){
    for(let t=0;t+2<corners.length;t+=3){
      if(t&&t%1536===0)yield false
      const a=addVertex(corners[t]),b=addVertex(corners[t+1]),c=addVertex(corners[t+2])
      if(a!==b&&b!==c&&c!==a)idxList.push(a,b,c)
    }
  }else{
    for(let t=0;t+2<raw.length/3;t+=3){
      if(t&&t%1536===0)yield false
      const a=addVertex(t),b=addVertex(t+1),c=addVertex(t+2)
      if(a!==b&&b!==c&&c!==a)idxList.push(a,b,c)
    }
  }
  if(!idxList.length)return null
  // Smooth low dry abutment/road-shoulder edges onto terrain so pedestrians and vehicles glide up without snagging.
  const vertexCount=verts.length/3
  const boundary=new Map<number,[number,number,number]|null>()
  const addEdge=(u:number,v:number,w:number)=>{
    const key=Math.min(u,v)*vertexCount+Math.max(u,v)
    boundary.set(key,boundary.has(key)?null:[u,v,w])
  }
  for(let t=0;t<idxList.length;t+=3){
    if(t&&t%1536===0)yield false
    const a=idxList[t],b=idxList[t+1],c=idxList[t+2]
    addEdge(a,b,c);addEdge(b,c,a);addEdge(c,a,b)
  }
  const pos=data.groundMesh.geometry.getAttribute('position')
  const stride=data.groundMesh.geometry.parameters.widthSegments+1, step=256/(stride-1)
  const groundAt=(lx:number,lz:number)=>{
    const c=Math.min(stride-2,Math.max(0,Math.floor(lx/step))), r=Math.min(stride-2,Math.max(0,Math.floor(lz/step)))
    const u=lx/step-c, v=lz/step-r, at=r*stride+c
    const a=pos.getY(at), b=pos.getY(at+1), cc=pos.getY(at+stride), d=pos.getY(at+stride+1)
    const vis=u+v<=1?a+(b-a)*u+(cc-a)*v:d+(cc-d)*(1-u)+(b-d)*(1-v)
    const gi=Math.min(64,Math.max(0,Math.round(lz/4)))*65+Math.min(64,Math.max(0,Math.round(lx/4)))
    return Math.max(vis,(data.water[gi]===-32768?data.terrain[gi]:data.water[gi])/10)
  }
  const dryAt=(lx:number,lz:number)=>data.water[Math.min(64,Math.max(0,Math.round(lz/4)))*65+Math.min(64,Math.max(0,Math.round(lx/4)))]===-32768
  let visited=0
  for(const edge of boundary.values()){
    if(++visited%512===0)yield false
    if(!edge)continue
    const [u,v,w]=edge
    const ax=verts[u*3],ay=verts[u*3+1],az=verts[u*3+2]
    const bx=verts[v*3],by=verts[v*3+1],bz=verts[v*3+2]
    if((ax<.15&&bx<.15)||(ax>255.85&&bx>255.85)||(az<.15&&bz<.15)||(az>255.85&&bz>255.85))continue
    const ex=bx-ax, ez=bz-az, elen=Math.hypot(ex,ez); if(elen<.2)continue
    const mx=(ax+bx)*.5, mz=(az+bz)*.5
    let nx=-ez/elen, nz=ex/elen
    if((verts[w*3]-mx)*nx+(verts[w*3+2]-mz)*nz>0){nx=-nx;nz=-nz}
    const gA=groundAt(ax,az), gB=groundAt(bx,bz), gap=Math.max(ay-gA,by-gB)
    if(gap<=.04||gap>maxGap)continue
    const run=Math.min(maxRun,Math.max(minRun,gap*runScale))
    const a2x=ax+nx*run, a2z=az+nz*run, b2x=bx+nx*run, b2z=bz+nz*run
    if(a2x<.1||a2x>255.9||b2x<.1||b2x>255.9||a2z<.1||a2z>255.9||b2z<.1||b2z>255.9)continue
    if(!dryAt(ax,az)||!dryAt(bx,bz)||!dryAt(mx,mz)||!dryAt(a2x,a2z)||!dryAt(b2x,b2z)||!dryAt(mx+nx*run,mz+nz*run))continue
    const gA2=groundAt(a2x,a2z), gB2=groundAt(b2x,b2z)
    if(Math.max(ay-gA2,by-gB2)>maxGap)continue
    const u2=verts.length/3; verts.push(a2x,Math.min(ay-.02,gA2-.04),a2z)
    const v2=verts.length/3; verts.push(b2x,Math.min(by-.02,gB2-.04),b2z)
    if((bz-az)*(a2x-ax)-(bx-ax)*(a2z-az)>=0)idxList.push(u,v,v2,u,v2,u2)
    else idxList.push(u,v2,v,u,u2,v2)
  }
  return idxList.length?{vertices:Float32Array.from(verts),indices:Uint32Array.from(idxList),flags:R.TriMeshFlags.FIX_INTERNAL_EDGES}:null
}
function houses(rings:Outline[]):TrimeshData|null{
  const verts:number[]=[], indices:number[]=[]
  for(const ring of rings){
    const [bottom,top,loops]=ring, plane=ring[10]
    const shape=loops.map(loop=>loop.map(([east,south])=>new THREE.Vector2(east/100,south/100)))
    const faces=THREE.ShapeUtils.triangulateShape(shape[0],shape.slice(1)),start=verts.length/3,size=shape.flat().length
    for(const level of [bottom,top])for(const loop of shape)for(const pt of loop)verts.push(pt.x,plane ? plane[0]*pt.x+plane[1]*pt.y+plane[2]+(level-top)/10 : level/10,pt.y)
    for(const [first,second,third] of faces)indices.push(start+first,start+second,start+third,start+size+third,start+size+second,start+size+first)
    let offset=start
    for(const loop of shape){for(let at=0;at<loop.length;at++){
      const curr=offset+at,next=offset+(at+1)%loop.length
      indices.push(curr,curr+size,next+size,curr,next+size,next)
    }offset+=loop.length}
  }
  return indices.length?{vertices:Float32Array.from(verts),indices:Uint32Array.from(indices)}:null
}

export async function createPhysics(manifest:Manifest,stream:Stream,peaks:PeaksGroup,rapierInit?:Promise<void>){
  const [,buffer]=await Promise.all([rapierInit??initRapierWithMemoryProbe(()=>R.init()),fetchAsset(manifest.overview.heights.file)])
  const sessionStartedAt=performance.now()
  const overview=new Int16Array(buffer), [left,top,width]=manifest.extent
  const world=new R.World({x:0,y:cfg.gravity,z:0}), controller=world.createCharacterController(cfg.skin)
  controller.setMaxSlopeClimbAngle(cfg.slope);controller.setMinSlopeSlideAngle(cfg.slope)
  controller.enableAutostep(cfg.step,cfg.stepWidth,false);controller.enableSnapToGround(cfg.snap)
  const shape=new R.Capsule(cfg.height/2-cfg.radius,cfg.radius)
  const body=world.createRigidBody(R.RigidBodyDesc.kinematicPositionBased().setTranslation(0,-500,0))
  const capsule=world.createCollider(new R.ColliderDesc(shape),body)
  const regions=new Map<Tile,Region>(), mountains=new Map<PeakColliderData,R.Collider>(), failedPeaks=new Set<PeakColliderData>(), modelMountains=new Map<THREE.Object3D,R.Collider[]>(), kinds=new Map<number,Kind>()
  const colliderTris=new Map<number,number>()
  let totalTriangles=0
  const lastValidBodyPose={x:0,y:-500,z:0}

  // Scope-bound failed label suppression: once a label fails, skip retries until its owning
  // tile/landmark/model leaves range and returns (IDOK-662 PR2 item 3).
  type FailureScope = Tile | THREE.Group | THREE.Object3D
  const failedLabels=new Set<string>()
  const scopedFailedLabels=new Map<FailureScope,Set<string>>()
  function markLabelFailed(label:string,scope?:FailureScope){
    failedLabels.add(label)
    if(scope){
      let bucket=scopedFailedLabels.get(scope)
      if(!bucket){bucket=new Set();scopedFailedLabels.set(scope,bucket)}
      bucket.add(label)
    }
  }
  function clearScopedFailures(scope:FailureScope){
    const bucket=scopedFailedLabels.get(scope)
    if(!bucket)return
    for(const label of bucket)failedLabels.delete(label)
    scopedFailedLabels.delete(scope)
  }

  let worldLocked=false
  const lockedListeners=new Set<(context:string,error:unknown)=>void>()
  const oomBurstListeners=new Set<(label:string,distinctCount:number)=>void>()
  const oomBurst=createOomBurstTracker(30_000,3)
  const reportBudget=createRapierReportBudget(5)
  const fallbackReportBudget=createRapierReportBudget(5)

  function collectDiagStats(){
    const collidersByKind:Record<string,number>={}
    for(const k of kinds.values())collidersByKind[k]=(collidersByKind[k]??0)+1
    const nav=typeof navigator!=='undefined'?(navigator as Navigator & {deviceMemory?:number}):undefined
    return {
      colliders:kinds.size,
      collidersByKind,
      totalTriangles,
      wasmBytes:getRapierWasmBytes(),
      deviceMemory:typeof nav?.deviceMemory==='number'?nav.deviceMemory:null,
      sessionDurationSec:Math.max(0,Math.round((performance.now()-sessionStartedAt)/1000)),
    }
  }

  function reportRapierError(error:unknown,extra:Record<string,unknown>){
    if(!reportBudget.take())return
    // tags 里放 label/tris：拿不到堆栈时也能按碰撞体聚合（IDOK-715 F-5）
    const rawLabel=String(extra.label??extra.context??'')
    const tags:Record<string,string>={subsystem:String(extra.subsystem??'rapier')}
    if(rawLabel)tags.label=rawLabel.slice(0,180)
    if(extra.tris!==undefined)tags.tris=String(extra.tris)
    if(extra.verts!==undefined)tags.verts=String(extra.verts)
    captureError(error,{...extra,...collectDiagStats()},tags)
  }

  function reportFallbackNoFix(subsystem:'rapier-trimesh'|'rapier-heightfield',colliderKind:Kind,extra:Record<string,unknown>){
    const payload:Record<string,unknown>={subsystem,colliderKind,...extra,...collectDiagStats()}
    if(payload.wasmBytes===null||(typeof payload.wasmBytes==='number'&&payload.wasmBytes<0))delete payload.wasmBytes
    breadcrumb('rapierFallbackNoFix',payload)
    if(!fallbackReportBudget.take())return
    captureSignal('rapier_fallback_no_fix',payload)
  }

  function markWorldLocked(context:string,error:unknown){
    if(worldLocked)return
    worldLocked=true
    console.error('[physics] Rapier World locked',{context,...collectDiagStats()},error)
    fault('error','physics.ts',275,error)
    reportRapierError(error,{subsystem:'rapier-world-locked',context})
    for(const fn of lockedListeners){
      try{fn(context,error)}catch(err){console.warn('[physics] onWorldLocked listener failed',err)}
    }
  }

  function probeBodyLocked(context:string):boolean{
    try{
      body.translation()
      return false
    }catch(err){
      if(isRapierWorldLockedError(err)){
        markWorldLocked(context,err)
        return true
      }
      return false
    }
  }

  // wasm trap 后不要继续硬塞大块 trimesh：本会话只留小块（脚下/近处），大块直接跳过（IDOK-715 F-5 止血）
  let trimeshTrapCount = 0, trimeshDegraded = false
  function noteColliderFailure(subsystem:string,diag:Record<string,unknown>,error:unknown,label:string,scope?:FailureScope){
    markLabelFailed(label,scope)
    console.warn(`[physics] ${subsystem} collider skipped`,{...diag,...collectDiagStats()},error)
    fault('error','physics.ts',subsystem==='rapier-trimesh'?245:262,error)
    reportRapierError(error,{subsystem,...diag})
    if(isRapierWorldLockedError(error)){
      markWorldLocked(label,error)
      return
    }
    // trap 之后 wasm-bindgen 可能还持有借用：此时同步再调 rapier（body.translation）
    // 会抛 “recursive use of an object … unsafe aliasing in rust”（线上 GUILINOL-FRONTEND-1E）。
    // 探测推到下一个宏任务，并吞掉探测自身的错误，避免把二次异常当成新故障上报。
    queueMicrotask(()=>{
      try{ probeBodyLocked(label) }catch{}
    })
    if(subsystem==='rapier-trimesh'&&isRapierOomError(error)){
      trimeshTrapCount++
      if(!trimeshDegraded){
        trimeshDegraded=true
        breadcrumb('trimeshDegraded',{label,tris:diag.tris,trapCount:trimeshTrapCount,...collectDiagStats()})
      }
    }
    if(isRapierOomError(error)&&oomBurst.record(label)){
      for(const fn of oomBurstListeners){
        try{fn(label,oomBurst.distinctCount)}catch(err){console.warn('[physics] onOomBurst listener failed',err)}
      }
    }
  }

  function add(desc:R.ColliderDesc,kind:Kind){const coll=world.createCollider(desc);kinds.set(coll.handle,kind);return coll}
  const DEGRADED_MAX_TRIS=12000
  // Parry 为每个 trimesh 建 BVH，单块过大在 wasm 里分配失败会直接 trap（IDOK-715 F-5）
  const MAX_TRIS_PER_COLLIDER=250000
  const oversizedReported=new Set<string>()
  function addTrimesh(data:TrimeshData|null,kind:Kind,label:string,translate?:readonly [number,number,number],scope?:FailureScope){
    if(!data||worldLocked||failedLabels.has(label))return null
    let builtTris=Math.floor(data.indices.length/3)
    if(builtTris>MAX_TRIS_PER_COLLIDER){
      breadcrumb('trimeshOversized',{label,tris:builtTris})
      if(!oversizedReported.has(label)){
        oversizedReported.add(label)
        captureSignal('trimesh_oversized',{label,tris:builtTris,...collectDiagStats()})
      }
      return null
    }
    if(trimeshDegraded&&builtTris>DEGRADED_MAX_TRIS){breadcrumb('trimeshSkippedDegraded',{label,tris:builtTris});return null}
    const coll=createSafeTrimeshCollider(world,R,data.vertices,data.indices,{
      flags:data.flags,
      translate,
      label,
      onFallback:(diag,error)=>console.warn('[physics] trimesh FIX_INTERNAL_EDGES fallback',{...diag,colliders:kinds.size},error),
      onFallbackSuccess:(diag)=>{
        builtTris=diag.tris
        reportFallbackNoFix('rapier-trimesh',kind,{label:diag.label,verts:diag.verts,tris:diag.tris,droppedTris:diag.droppedTris})
      },
      onFailure:(diag,error)=>noteColliderFailure('rapier-trimesh',diag,error,label,scope),
    })
    if(coll){
      kinds.set(coll.handle,kind)
      colliderTris.set(coll.handle,builtTris)
      totalTriangles+=builtTris
    }
    return coll
  }
  function addHeightfield(data:{cells:number;heights:Float32Array},kind:Kind,label:string,translate:readonly [number,number,number],scope?:FailureScope){
    if(worldLocked||failedLabels.has(label))return null
    const coll=createSafeHeightfieldCollider(world,R,data.cells,data.heights,{x:256,y:1,z:256},{
      flags:R.HeightFieldFlags.FIX_INTERNAL_EDGES,
      translate,
      label,
      onFallback:(diag,error)=>console.warn('[physics] heightfield FIX_INTERNAL_EDGES fallback',{...diag,colliders:kinds.size},error),
      onFallbackSuccess:(diag)=>{
        reportFallbackNoFix('rapier-heightfield',kind,{label:diag.label,cells:diag.cells})
      },
      onFailure:(diag,error)=>noteColliderFailure('rapier-heightfield',diag,error,label,scope),
    })
    if(coll)kinds.set(coll.handle,kind)
    return coll
  }
  function safeStep(context='step'){
    if(worldLocked)return false
    return safeWorldStep(world,body,lastValidBodyPose,context,(ctx,error)=>{
      if(isRapierWorldLockedError(error)){
        markWorldLocked(ctx,error)
        return
      }
      console.error('[physics] world.step failed',{context:ctx,...collectDiagStats()},error)
      fault('error','physics.ts',275,error)
      reportRapierError(error,{subsystem:'rapier-step',context:ctx})
      probeBodyLocked(ctx)
    })
  }
  const thinDecks=new Set<number>()
  const sources=new Map<number,string>()
  const bridgeSurfaces=new Set<number>()
  function remove(coll:R.Collider){
    if(!kinds.has(coll.handle))return
    const tris=colliderTris.get(coll.handle)
    if(tris!==undefined){totalTriangles=Math.max(0,totalTriangles-tris);colliderTris.delete(coll.handle)}
    bridgeSurfaces.delete(coll.handle);sources.delete(coll.handle);thinDecks.delete(coll.handle);kinds.delete(coll.handle)
    try{world.removeCollider(coll,false)}catch(error){console.warn('[physics] removeCollider failed',coll.handle,error)}
  }
  const trunks=new Map<import('../forest').Tree,R.Collider>()
  const landmarks=new Map<THREE.Group,R.Collider[]>()
  const landmarkBounds=new Map<THREE.Group,{minX:number,maxX:number,minZ:number,maxZ:number}>()
  const obstacleVolumeSpecs=new Map<string,ObstacleVolumeSpec>()
  const obstacleColliders=new Map<string,R.Collider[]>()
  function materializeObstacleVolume(spec:ObstacleVolumeSpec){
    if(worldLocked)return
    const prev=obstacleColliders.get(spec.id)
    if(prev)prev.forEach(remove)
    const colliders:R.Collider[]=[]
    for(const c of expandVolumeToCuboids(spec)){
      if(!isPositiveFinite(c.hx)||!isPositiveFinite(c.hy)||!isPositiveFinite(c.hz)||!isFiniteVec3(c.x,c.y,c.z)||!Number.isFinite(c.yaw))continue
      const halfYaw=c.yaw*.5
      const desc=R.ColliderDesc.cuboid(c.hx,c.hy,c.hz)
        .setTranslation(c.x,c.y,c.z)
        .setRotation({x:0,y:Math.sin(halfYaw),z:0,w:Math.cos(halfYaw)})
      const coll=add(desc,c.walkable?'sidewalk':'building')
      sources.set(coll.handle,`${spec.id}/${c.label}`)
      colliders.push(coll)
    }
    obstacleColliders.set(spec.id,colliders)
  }
  function removeObstacleVolume(id:string){
    const existing=obstacleColliders.get(id)
    if(existing)existing.forEach(remove)
    obstacleColliders.delete(id)
    obstacleVolumeSpecs.delete(id)
    if(existing)safeStep('removeObstacleVolume')
  }
  function syncObstacleVolume(spec:ObstacleVolumeSpec){
    obstacleVolumeSpecs.set(spec.id,spec)
    materializeObstacleVolume(spec)
    safeStep('syncObstacleVolume')
  }
  function getObstacleVolumeIds(){return [...obstacleVolumeSpecs.keys()]}
  function resolveObstacleStep(
    prev:{x:number;y:number;z:number},
    next:{x:number;y:number;z:number},
    actor:ObstacleStepActor,
  ):ObstacleStepResult{
    if(!obstacleVolumeSpecs.size)return {blocked:false,normalX:0,normalZ:0,label:''}
    return resolveObstacleVolumesStep(prev,next,actor,obstacleVolumeSpecs.values())
  }
  function clampCamera(
    playerPos:{x:number;y:number;z:number},
    camPos:{x:number;y:number;z:number},
    camMargin:number,
  ){
    if(worldLocked||!obstacleVolumeSpecs.size)return false
    return clampCameraToObstacleVolumes(playerPos,camPos,camMargin,obstacleVolumeSpecs.values())
  }
  function buildTileRoadBarriers(tile:Tile,roadBars:Float32Array){
    const built:R.Collider[]=[]
    if(!roadBars.length)return built
    const nearBoxes:{minX:number,maxX:number,minZ:number,maxZ:number}[]=[]
    for(const b of landmarkBounds.values()){
      if(b.maxX>=tile.x-1&&b.minX<=tile.x+257&&b.maxZ>=tile.z-1&&b.minZ<=tile.z+257)nearBoxes.push(b)
    }
    const pushCuboid=(wx:number,cy:number,wz:number,hx:number,hy:number,hz:number,halfYaw:number)=>{
      if(!isPositiveFinite(hx)||!isPositiveFinite(hy)||!isPositiveFinite(hz)||!isFiniteVec3(wx,cy,wz)||!Number.isFinite(halfYaw))return
      const desc=R.ColliderDesc.cuboid(hx,hy,hz)
        .setTranslation(wx,cy,wz)
        .setRotation({x:0,y:Math.sin(halfYaw),z:0,w:Math.cos(halfYaw)})
      const coll=add(desc,'rail')
      sources.set(coll.handle,'road-barrier')
      built.push(coll)
    }
    for(let i=0;i<roadBars.length;i+=ROAD_BARRIER_STRIDE){
      const cx=roadBars[i],cy=roadBars[i+1],cz=roadBars[i+2]
      const hx=roadBars[i+3],hy=roadBars[i+4],hz=roadBars[i+5],yaw=roadBars[i+6]
      const wx=tile.x+cx,wz=tile.z+cz,halfYaw=yaw*.5
      if(!nearBoxes.length){pushCuboid(wx,cy,wz,hx,hy,hz,halfYaw);continue}
      const reach=hx+hz+.5
      let touchesBox=false
      for(const b of nearBoxes){
        if(wx+reach>=b.minX&&wx-reach<=b.maxX&&wz+reach>=b.minZ&&wz-reach<=b.maxZ){touchesBox=true;break}
      }
      if(!touchesBox){pushCuboid(wx,cy,wz,hx,hy,hz,halfYaw);continue}
      const len=hx*2,slices=Math.max(1,Math.ceil(len/2)),stepLen=len/slices
      const tx=Math.cos(yaw),tz=-Math.sin(yaw)
      const rot={x:0,y:Math.sin(halfYaw),z:0,w:Math.cos(halfYaw)}
      // Lift probe bottom +0.40 m above embedded base so horizontal landmark slabs never suppress vertical guardrails.
      const probeHy=Math.max(.15,hy-.2),probeCy=cy+.2
      const probe=new R.Cuboid(stepLen*.5,probeHy,hz+.35)
      let runStart=-1
      for(let s=0;s<=slices;s++){
        let blocked=true
        if(s<slices){
          const offset=-hx+(s+.5)*stepLen
          blocked=!!world.intersectionWithShape({x:wx+tx*offset,y:probeCy,z:wz+tz*offset},rot,probe,undefined,undefined,capsule,undefined,landmarkFilter)
        }
        if(!blocked&&runStart<0)runStart=s
        else if(blocked&&runStart>=0){
          const segLen=(s-runStart)*stepLen
          const segCenter=-hx+(runStart+s)*.5*stepLen
          pushCuboid(wx+tx*segCenter,cy,wz+tz*segCenter,segLen*.5,hy,hz,halfYaw)
          runStart=-1
        }
      }
    }
    return built
  }
  function* surfaces(tile:Tile,data:Detail,colliders:R.Collider[]){
    const {sidewalk,road}=data.streets
    function* install(raw:Float32Array,corners:number[]|null,kind:'sidewalk'|'road'|'deck',settings:[number,number,number,number],thin=false){
      const meshData=yield* weldedSurface(raw,corners,data,...settings)
      if(!meshData)return
      yield true
      const collider=addTrimesh(meshData,kind,`${kind}:${tile.file}`,[tile.x,0,tile.z],tile)
      if(!collider)return
      colliders.push(collider)
      if(kind==='road')sources.set(collider.handle,tile.file)
      if(thin)thinDecks.add(collider.handle)
      yield true
    }
    if(sidewalk.length)yield* install(sidewalk,null,'sidewalk',[.65,.38,1.4,2.4])
    if(road.length)yield* install(filterBridgeOverRoad(road,data.deck),null,'road',[.65,.8,1.8,4])
    if(data.deck.length){
      const indices:[number[],number[]]=[[],[]]
      for(let face=0;face<data.deck.length/9;face++)indices[data.thin.has(face)?1:0].push(face*3,face*3+1,face*3+2)
      for(const [thin,faces] of indices.entries())if(faces.length)yield* install(data.deck,faces,'deck',[.80,1.2,2.8,5],!!thin)
    }
  }
  const deferredBudgetMs=isStrictMobileDevice()?1.2:2
  let lastTreeScanX=Infinity,lastTreeScanZ=Infinity,lastForestLoaded=-1
  let lastSyncX=Infinity,lastSyncZ=Infinity,lastSyncTileRev=-1,lastSyncLmCount=-1,lastSyncRadius=-1,lastSyncPeaks=-1,lastSyncModels=-1,hasDeferredSurfaces=false,hasPendingRegionUpgrade=false
  function sync(east:number,south:number,frame=false){
    if(worldLocked)return
    if(
      frame &&
      !hasDeferredSurfaces &&
      !hasPendingRegionUpgrade &&
      obstacleColliders.size===obstacleVolumeSpecs.size &&
      lastSyncTileRev===stream.tileRevision &&
      lastSyncLmCount===stream.collisionLandmarks.size &&
      lastSyncRadius===stream.radius &&
      lastSyncPeaks===peaks.colliders.length &&
      lastSyncModels===peaks.modelPeaks.length &&
      lastForestLoaded===stream.forest.loaded.size &&
      (east-lastSyncX)**2+(south-lastSyncZ)**2<.25
    )return
    let changed=false
    let landmarksChanged=false
    const dirtyLandmarkBoxes:{minX:number,maxX:number,minZ:number,maxZ:number}[]=[]
    for(const [id,spec] of obstacleVolumeSpecs){
      if(!obstacleColliders.has(id)){materializeObstacleVolume(spec);changed=true}
    }
    const collisionRadius=Math.min(cfg.collisionRadius,Math.max(256,stream.radius))
    const nearLandmarks=new Set<THREE.Group>()
    for(const [entry,root] of stream.collisionLandmarks){
      if(entry.collision==='none'||Math.hypot(east-root.position.x,south-root.position.z)>collisionRadius+entry.sphere[3])continue
      nearLandmarks.add(root);if(landmarks.has(root))continue
      const colliders:R.Collider[]=[]
      let minX=Infinity,maxX=-Infinity,minZ=Infinity,maxZ=-Infinity
      if(entry.collision==='box'){
        const bounds=new THREE.Box3().setFromObject(root,true),center=bounds.getCenter(new THREE.Vector3()),half=bounds.getSize(new THREE.Vector3()).multiplyScalar(.5)
        if(!bounds.isEmpty()&&isPositiveFinite(half.x)&&isPositiveFinite(half.y)&&isPositiveFinite(half.z)&&isFiniteVec3(center.x,center.y,center.z)){
          minX=bounds.min.x;maxX=bounds.max.x;minZ=bounds.min.z;maxZ=bounds.max.z
          colliders.push(add(R.ColliderDesc.cuboid(half.x,half.y,half.z).setTranslation(center.x,center.y,center.z),'landmark'))
        }
      }else root.traverse(node=>{
        if(!(node instanceof THREE.Mesh)||node.userData.skipCollision||node.parent?.userData.skipCollision)return
        let parent:THREE.Object3D|null=node;while(parent&&parent!==root&&!/^collision/i.test(parent.name))parent=parent.parent
        if(!parent||parent===root){
          // IDOK-620：地标自带的道路/人行道接缝铺装（lod0_road_* / lod0_sidewalk_*）原先只有渲染没有碰撞，
          // 人和车落到更低的地形上，看起来陷进路面（中山中学漓滨校区门口约 0.25 m）。朝上的面补成可走表面。
          const apron=node.parent&&/^lod0_(road|sidewalk)_/i.exec(node.parent.name)
          if(!apron)return
          const pos=node.geometry.getAttribute('position'),rawIdx=node.geometry.index?node.geometry.index.array:null
          const vertices=new Float32Array(pos.count*3),point=new THREE.Vector3()
          for(let index=0;index<pos.count;index++)point.fromBufferAttribute(pos,index).applyMatrix4(node.matrixWorld).toArray(vertices,3*index)
          const triCount=rawIdx?rawIdx.length/3:pos.count/3,up:number[]=[]
          for(let t=0;t<triCount;t++){
            const i0=rawIdx?rawIdx[t*3]:t*3,i1=rawIdx?rawIdx[t*3+1]:t*3+1,i2=rawIdx?rawIdx[t*3+2]:t*3+2
            const e1x=vertices[i1*3]-vertices[i0*3],e1y=vertices[i1*3+1]-vertices[i0*3+1],e1z=vertices[i1*3+2]-vertices[i0*3+2]
            const e2x=vertices[i2*3]-vertices[i0*3],e2y=vertices[i2*3+1]-vertices[i0*3+1],e2z=vertices[i2*3+2]-vertices[i0*3+2]
            const nx=e1y*e2z-e1z*e2y,ny=e1z*e2x-e1x*e2z,nz=e1x*e2y-e1y*e2x,len=Math.hypot(nx,ny,nz)
            if(len>1e-6&&ny/len>=.7)up.push(i0,i1,i2)
          }
          const apronData=up.length?weldedIndexed(vertices,up):null
          const apronColl=addTrimesh(apronData,apron[1].toLowerCase()==='road'?'road':'sidewalk',`${entry.id}/apron/${node.name}`,undefined,root)
          if(apronColl)colliders.push(apronColl)
          return
        }
        if(parent.userData.skipCollision)return
        const pos=node.geometry.getAttribute('position'),rawIdx=node.geometry.index?node.geometry.index.array:null
        const vertices=new Float32Array(pos.count*3),point=new THREE.Vector3()
        for(let index=0;index<pos.count;index++)point.fromBufferAttribute(pos,index).applyMatrix4(node.matrixWorld).toArray(vertices,3*index)
        const triCount=rawIdx?rawIdx.length/3:pos.count/3,filtered:number[]=[],lowSlabs:number[]=[],slabCap=root.position.y+.22
        const keepLowSlab=parent.name==='collision_stairs'||/bridge|huaqiao|ronghu|mulong/.test(entry.id)
        for(let t=0;t<triCount;t++){
          const i0=rawIdx?rawIdx[t*3]:t*3,i1=rawIdx?rawIdx[t*3+1]:t*3+1,i2=rawIdx?rawIdx[t*3+2]:t*3+2
          const x0=vertices[i0*3],y0=vertices[i0*3+1],z0=vertices[i0*3+2]
          const x1=vertices[i1*3],y1=vertices[i1*3+1],z1=vertices[i1*3+2]
          const x2=vertices[i2*3],y2=vertices[i2*3+1],z2=vertices[i2*3+2]
          const hi=Math.max(y0,y1,y2),lo=Math.min(y0,y1,y2)
          if(!keepLowSlab&&hi<=slabCap){
            const e1x=x1-x0,e1y=y1-y0,e1z=z1-z0,e2x=x2-x0,e2y=y2-y0,e2z=z2-z0
            const nx=e1y*e2z-e1z*e2y,ny=e1z*e2x-e1x*e2z,nz=e1x*e2y-e1y*e2x,len=Math.hypot(nx,ny,nz)
            if(len>1e-6&&ny/len>=.7){lowSlabs.push(i0,i1,i2);continue}
            // IDOK-634: 仅在 central_square 地下楼梯井范围内保留严格位于地下的非水平面（B1 门垛/门框），
            // 严禁纳入地面路缘裙边与朝下底面，确保全城其余地标零回归。
            const keepSubgradeWellWall=
              entry.id==='central_square'
              && len>1e-6
              && Math.abs(ny)/len<.7
              && hi<root.position.y-.5
              && lo<root.position.y-.6
              && isUnsafeStairwellSpot((x0+x1+x2)/3,(z0+z1+z2)/3,.6)
            if(!keepSubgradeWellWall)continue
          }
          if(x0<minX)minX=x0;if(x0>maxX)maxX=x0;if(z0<minZ)minZ=z0;if(z0>maxZ)maxZ=z0
          if(x1<minX)minX=x1;if(x1>maxX)maxX=x1;if(z1<minZ)minZ=z1;if(z1>maxZ)maxZ=z1
          if(x2<minX)minX=x2;if(x2>maxX)maxX=x2;if(z2<minZ)minZ=z2;if(z2>maxZ)maxZ=z2
          filtered.push(i0,i1,i2)
        }
        const solidData=filtered.length?weldedIndexed(vertices,filtered):null
        const solidColl=addTrimesh(solidData,'landmark',`${entry.id}/${parent.name}/${node.name}`,undefined,root)
        if(solidColl){sources.set(solidColl.handle,`${entry.id}/${parent.name}/${node.name}`);colliders.push(solidColl)
          if(entry.id==='jiefang_bridge'&&parent.name==='collision_surface')bridgeSurfaces.add(solidColl.handle)}
        const slabData=lowSlabs.length?weldedIndexed(vertices,lowSlabs):null
        const slabColl=addTrimesh(slabData,'sidewalk',`${entry.id}/${parent.name}/slab/${node.name}`,undefined,root)
        if(slabColl)colliders.push(slabColl)
      })
      landmarks.set(root,colliders)
      if(Number.isFinite(minX)){const box={minX,maxX,minZ,maxZ};landmarkBounds.set(root,box);dirtyLandmarkBoxes.push(box)}
      changed=true;landmarksChanged=true
    }
    for(const [root,colliders] of landmarks)if(!nearLandmarks.has(root)){
      colliders.forEach(remove);landmarks.delete(root);clearScopedFailures(root)
      const box=landmarkBounds.get(root);if(box){dirtyLandmarkBoxes.push(box);landmarkBounds.delete(root)}
      changed=true;landmarksChanged=true
    }
    if(landmarksChanged){
      safeStep('sync:landmarks')
      if(dirtyLandmarkBoxes.length){
        for(const [tile,region] of regions){
          if(!region.data)continue
          const data=stream.loaded.get(tile)
          if(!data||!data.streets.roadBarriers.length)continue
          const overlapsDirty=dirtyLandmarkBoxes.some(b=>b.maxX>=tile.x-1&&b.minX<=tile.x+257&&b.maxZ>=tile.z-1&&b.minZ<=tile.z+257)
          if(!overlapsDirty)continue
          region.barrierColliders.forEach(remove)
          region.barrierColliders=buildTileRoadBarriers(tile,data.streets.roadBarriers)
          changed=true
        }
      }
    }
    const rescanTrees=!frame || lastForestLoaded!==stream.forest.loaded.size || (east-lastTreeScanX)**2+(south-lastTreeScanZ)**2>=4
    if(rescanTrees){
      lastTreeScanX=east;lastTreeScanZ=south;lastForestLoaded=stream.forest.loaded.size
      for(const [tree,collider] of trunks)if(Math.hypot(east-tree.x,south-tree.z)>48){remove(collider);trunks.delete(tree);changed=true}
    }
    const distance=(tile:Tile)=>Math.hypot(Math.max(0,Math.abs(east-tile.x-128)-128),Math.max(0,Math.abs(south-tile.z-128)-128))
    const inRange=(tile:Tile)=>distance(tile)<=collisionRadius
    let deferred:Region|undefined,nearest=Infinity,started=false
    hasPendingRegionUpgrade=false
    for(const [tile,region] of regions){
      if(inRange(tile))continue
      region.colliders.forEach(remove);region.barrierColliders.forEach(remove);regions.delete(tile);clearScopedFailures(tile);changed=true
    }
    for(const tile of stream.grid.near(east,south,collisionRadius+128)){
      const range=distance(tile),near=range<=collisionRadius,urgent=range<=(frame?12:cfg.search)
      let data=stream.loaded.get(tile)
      const region=regions.get(tile)
      if(rescanTrees){
        const trees=stream.forest.loaded.get(tile)
        if(trees&&Math.max(Math.abs(east-tile.x-128),Math.abs(south-tile.z-128))<168)for(const tree of trees){
          const trunkR=.42*tree.scale
          if(tree.kind!==5&&!trunks.has(tree)&&Math.hypot(east-tree.x,south-tree.z)<40&&isPositiveFinite(trunkR)&&isFiniteVec3(tree.x,tree.y,tree.z)){
            trunks.set(tree,add(R.ColliderDesc.cylinder(1.8,trunkR).setTranslation(tree.x,tree.y+1.8,tree.z),'tree'));changed=true
          }}
      }
      if(data&&data!==region?.data&&!urgent&&(!frame||started)){if(near)hasPendingRegionUpgrade=true;continue}
      if(region&&region.data!==data){region.colliders.forEach(remove);region.barrierColliders.forEach(remove);regions.delete(tile);clearScopedFailures(tile);changed=true}
      if(near&&region?.data===data&&region?.surfaces){
        if(urgent){while(!region.surfaces.next().done){};region.surfaces=undefined;changed=true}
        else if(range<nearest){deferred=region;nearest=range}
      }
      if(!near||regions.has(tile))continue
      if(data&&!urgent)started=true
      const spacing=manifest.overview.step,stride=width/spacing+1,start=(tile.z-top)/spacing*stride+(tile.x-left)/spacing
      const colliders:R.Collider[]=[]
      let barrierColliders:R.Collider[]=[]
      if(data && (data.tunnel || tile.platformAccess?.length)){
        for(const [mesh,kind] of [[data.groundMesh,'ground'],[data.tunnel?.fringe,'ground'],[data.tunnel?.floor,'road'],[data.tunnel&&'ghost' in data.tunnel?data.tunnel.ghost:undefined,'road'],[data.tunnel?.portal,'rail'],[data.tunnel?.interior,'rail']] as const){
          if(!mesh)continue
          const geometry=mesh.geometry,positions=geometry.getAttribute('position');if(!positions.count)continue
          const indices=geometry.index?Array.from(geometry.index.array):Array.from({length:positions.count},(_,index)=>index)
          const meshData=weldedIndexed(Float32Array.from(positions.array),indices)
          const coll=addTrimesh(meshData,kind,`tunnel:${kind}:${tile.file}`,[tile.x,0,tile.z],tile)
          if(coll)colliders.push(coll)
        }
      }else{
        const ground=data?fineField(data):field(256/spacing,(col,row)=>overview[start+row*stride+col]/10)
        const coll=addHeightfield(ground,data?'ground':'overview',`ground:${tile.file}`,[tile.x+128,0,tile.z+128],tile)
        if(coll)colliders.push(coll)
      }
      const rings=data?.rings??[]
      if(data){const {banks}=data.streets
        for(const [ax,az,bx,bz,top,bottom,endTop=top] of banks){
          const angle=-Math.atan2(bz-az,bx-ax),height=((top+endTop)/2-bottom)/10+1.25
          const hx=Math.hypot(bx-ax,bz-az)/20+.03,hy=height/2,tx=tile.x+(ax+bx)/20,ty=bottom/10+hy,tz=tile.z+(az+bz)/20
          if(!isPositiveFinite(hx)||!isPositiveFinite(hy)||!isFiniteVec3(tx,ty,tz)||!Number.isFinite(angle))continue
          colliders.push(add(R.ColliderDesc.cuboid(hx,hy,.09).setRotation({x:0,y:Math.sin(angle/2),z:0,w:Math.cos(angle/2)}).setTranslation(tx,ty,tz),'rail'))}}
      if(data){
        const bars=data.streets.railBarriers
        for(let i=0;i<bars.length;i+=6){
          const [ax,ay,az,bx,by,bz]=bars.subarray(i,i+6),yaw=-Math.atan2(bz-az,bx-ax)
          const hx=Math.hypot(bx-ax,bz-az)/2,tx=tile.x+(ax+bx)/2,ty=(ay+by)/2+.7,tz=tile.z+(az+bz)/2
          if(!isPositiveFinite(hx)||!isFiniteVec3(tx,ty,tz)||!Number.isFinite(yaw))continue
          const desc=R.ColliderDesc.cuboid(hx,.7,.04)
            .setTranslation(tx,ty,tz)
            .setRotation({x:0,y:Math.sin(yaw/2),z:0,w:Math.cos(yaw/2)})
          colliders.push(add(desc,'rail'))
        }
        barrierColliders=buildTileRoadBarriers(tile,data.streets.roadBarriers)
      }
      if(rings.length){
        const passageFloors=rings.filter(r=>r[10])
        const solids=passageFloors.length?rings.filter(r=>!r[10]):rings
        if(solids.length){
          const coll=addTrimesh(houses(solids),'building',`houses:${tile.file}`,[tile.x,0,tile.z],tile)
          if(coll)colliders.push(coll)
        }
        if(passageFloors.length){
          const coll=addTrimesh(houses(passageFloors),'sidewalk',`passages:${tile.file}`,[tile.x,0,tile.z],tile)
          if(coll)colliders.push(coll)
        }
      }
      const pending=data?surfaces(tile,data,colliders):undefined
      if(urgent&&pending)while(!pending.next().done){}
      regions.set(tile,{colliders,barrierColliders,rings,data,surfaces:urgent?undefined:pending});changed=true
    }
    if(frame&&!started&&deferred?.surfaces){
      const deadline=performance.now()+deferredBudgetMs, count=deferred.colliders.length
      do{
        const step=deferred.surfaces.next()
        if(step.done){deferred.surfaces=undefined;break}
        if(step.value)break
      }while(performance.now()<deadline)
      if(count!==deferred.colliders.length)changed=true
    }
    for(const [peak,collider] of mountains)if(!peaks.colliders.includes(peak)){remove(collider);mountains.delete(peak);changed=true}
    for(const peak of failedPeaks)if(!peaks.colliders.includes(peak))failedPeaks.delete(peak)
    for(const peak of peaks.colliders){
      const near=Math.hypot(east-peak.center[0],south-peak.center[2])<=cfg.peakRadius
      const peakLabel=`peak:${Math.round(peak.center[0])},${Math.round(peak.center[2])}`
      if(!near){
        failedPeaks.delete(peak)
        failedLabels.delete(peakLabel)
        if(mountains.has(peak)){remove(mountains.get(peak)!);mountains.delete(peak);changed=true}
        continue
      }
      if(!mountains.has(peak)&&!failedPeaks.has(peak)){
        const coll=addTrimesh({vertices:peak.vertices,indices:peak.indices},'peak',peakLabel)
        if(coll){mountains.set(peak,coll);changed=true}
        else failedPeaks.add(peak)
      }
    }
    for(const model of peaks.modelPeaks){
      const near=Math.hypot(east-model.position.x,south-model.position.z)<=cfg.peakRadius
      if(!near){
        clearScopedFailures(model)
        if(modelMountains.has(model)){modelMountains.get(model)!.forEach(remove);modelMountains.delete(model);changed=true}
      }
      if(near&&!modelMountains.has(model)){
        const list:R.Collider[]=[],pt=new THREE.Vector3()
        model.updateWorldMatrix(true,true)
        const meshes:THREE.Mesh[]=[]
        model.traverse(node=>{if(node instanceof THREE.Mesh)meshes.push(node)})
        const collision=meshes.filter(node=>{
          let parent:THREE.Object3D|null=node
          while(parent&&parent!==model){if(/^collision/i.test(parent.name))return true;parent=parent.parent}
          return /^collision/i.test(node.name)
        })
        for(const node of (collision.length?collision:meshes)){
          const pos=node.geometry.getAttribute('position'),verts=new Float32Array(pos.count*3)
          for(let i=0;i<pos.count;i++)pt.fromBufferAttribute(pos,i).applyMatrix4(node.matrixWorld).toArray(verts,i*3)
          const idx=node.geometry.index?Uint32Array.from(node.geometry.index.array):Uint32Array.from({length:pos.count},(_,i)=>i)
          const coll=addTrimesh({vertices:verts,indices:idx},'peak',`modelPeak:${model.name||node.name}`,undefined,model)
          if(coll)list.push(coll)
        }
        modelMountains.set(model,list);changed=true
      }
    }
    if(changed)safeStep('sync')
    hasDeferredSurfaces=false
    for(const region of regions.values()){if(region.surfaces){hasDeferredSurfaces=true;break}}
    lastSyncX=east;lastSyncZ=south
    lastSyncTileRev=stream.tileRevision
    lastSyncLmCount=stream.collisionLandmarks.size
    lastSyncRadius=stream.radius
    lastSyncPeaks=peaks.colliders.length
    lastSyncModels=peaks.modelPeaks.length
  }
  const tiles=new Map(manifest.chunks.map(tile=>[`${tile.x},${tile.z}`,tile]))
  const tileAt=(east:number,south:number)=>tiles.get(`${Math.floor(east/256)*256},${Math.floor(south/256)*256}`)
  const surfaceRay=new R.Ray({x:0,y:0,z:0},down)
  const upRay=new R.Ray({x:0,y:0,z:0},up)
  const segmentRay=new R.Ray({x:0,y:0,z:0},{x:1,y:0,z:0})
  const hullBoxes=new Map<string,R.Cuboid>()
  const deckFilter=(coll:R.Collider)=>{const k=kinds.get(coll.handle);return k==='deck'||k==='deckThin'}
  const spanFilter=(coll:R.Collider)=>{const k=kinds.get(coll.handle);return k==='landmark'||k==='peak'}
  const wallFilter=(coll:R.Collider)=>{const k=kinds.get(coll.handle);return k==='landmark'||k==='peak'||k==='building'}
  const hullFilter=(coll:R.Collider)=>{const k=kinds.get(coll.handle);return k==='landmark'||k==='peak'||k==='rail'||k==='building'}
  const carWallFilter=(coll:R.Collider)=>{const k=kinds.get(coll.handle);return k==='building'||k==='rail'||k==='peak'||k==='tree'}
  const bikeWallFilter=(coll:R.Collider)=>{const k=kinds.get(coll.handle);return k==='landmark'||k==='peak'||k==='rail'||k==='building'||k==='tree'}
  const bikeRayWallFilter=(coll:R.Collider)=>{if(bridgeSurfaces.has(coll.handle))return false;const k=kinds.get(coll.handle);return k==='landmark'||k==='peak'||k==='rail'||k==='building'||k==='tree'}
  const canTrafficPushRaw=trafficPushGuard(world,capsule,bikeWallFilter,insideHouse)
  const canTrafficPush:typeof canTrafficPushRaw=(...args)=>worldLocked?false:canTrafficPushRaw(...args)
  const landmarkFilter=(coll:R.Collider)=>kinds.get(coll.handle)==='landmark'
  const bridgeSurfaceFilter=(coll:R.Collider)=>bridgeSurfaces.has(coll.handle)
  const coveredWaterFilter=(coll:R.Collider)=>{const kind=kinds.get(coll.handle);return !!kind&&kind!=='ground'&&kind!=='overview'}
  const kindFilters=new Map<Kind,(coll:R.Collider)=>boolean>()
  const filterForKind=(kind:Kind|'bridgeSurface')=>{
    if(kind==='deck')return deckFilter
    if(kind==='bridgeSurface')return bridgeSurfaceFilter
    let fn=kindFilters.get(kind)
    if(!fn){fn=(coll:R.Collider)=>kinds.get(coll.handle)===kind;kindFilters.set(kind,fn)}
    return fn
  }
  const walkableFilter=(coll:R.Collider)=>{const k=kinds.get(coll.handle);return k==='deck'||k==='deckThin'||k==='sidewalk'||k==='road'||k==='ground'||k==='overview'||k==='landmark'}
  function surface(east:number,south:number,kind:Kind|'bridgeSurface',origin=4000,reach=6000){
    if(worldLocked)return null
    if(kind==='bridgeSurface'&&!bridgeSurfaces.size)return null
    surfaceRay.origin.x=east;surfaceRay.origin.y=origin;surfaceRay.origin.z=south
    const hit=world.castRayAndGetNormal(surfaceRay,reach,false,undefined,undefined,capsule,undefined,filterForKind(kind))
    const thin=!!hit&&(thinDecks.has(hit.collider.handle)||kinds.get(hit.collider.handle)==='deckThin')
    return hit?{y:origin-hit.timeOfImpact,slope:Math.acos(Math.min(1,Math.abs(hit.normal.y))),thin}:null
  }
  function groundSurface(east:number,south:number,footY:number){
    if(worldLocked)return null
    const origin=footY+.18
    surfaceRay.origin.x=east;surfaceRay.origin.y=origin;surfaceRay.origin.z=south
    const hit=world.castRayAndGetNormal(surfaceRay,.5,false,undefined,undefined,capsule,undefined,walkableFilter)
    if(!hit)return null
    const slope=Math.acos(Math.min(1,Math.abs(hit.normal.y)))
    if(slope>cfg.slope+.18)return null
    return {y:origin-hit.timeOfImpact,slope,kind:kinds.get(hit.collider.handle)!}
  }
  const knockdownSeamOffsets:readonly [number,number][]=[[0,0],[.08,0],[-.08,0],[0,.08],[0,-.08]]
  function sampleKnockdownGround(east:number,south:number,refFootY:number){
    if(worldLocked)return null
    const origin=refFootY+.55
    const maxSlope=cfg.slope+.22
    for(const [dx,dz] of knockdownSeamOffsets){
      surfaceRay.origin.x=east+dx;surfaceRay.origin.y=origin;surfaceRay.origin.z=south+dz
      const hit=world.castRayAndGetNormal(surfaceRay,1.15,false,undefined,undefined,capsule,undefined,walkableFilter)
      if(!hit)continue
      const slope=Math.acos(Math.min(1,Math.abs(hit.normal.y)))
      if(slope>maxSlope)continue
      const y=origin-hit.timeOfImpact
      if(y>refFootY+.55)continue
      return {y,slope,kind:kinds.get(hit.collider.handle)!}
    }
    let best:{y:number;slope:number;kind:Kind}|null=null
    for(const kind of ['deck','landmark','sidewalk','road','ground'] as const){
      const hit=surface(east,south,kind,origin,1.35)
      if(!hit||hit.slope>maxSlope||hit.y>refFootY+.55)continue
      if(!best||Math.abs(hit.y-refFootY)<Math.abs(best.y-refFootY)){
        best={y:hit.y,slope:hit.slope,kind}
      }
    }
    return best
  }
  const fishingColumn=new R.Cuboid(1,150,1)
  function coveredWater(x:number,z:number,height:number){
    if(worldLocked)return false
    return !!world.intersectionWithShape({x,y:height+150-.02,z},identity,fishingColumn,undefined,undefined,capsule,undefined,coveredWaterFilter)
  }
  function waterCeiling(east:number,south:number,waterY:number){
    if(worldLocked)return Infinity
    let bottom=Infinity
    if(hasDeck(east,south)){
      upRay.origin.x=east;upRay.origin.y=waterY-.8;upRay.origin.z=south
      const deckHit=world.castRayAndGetNormal(upRay,16,false,undefined,undefined,capsule,undefined,deckFilter)
      if(deckHit){const thick=(thinDecks.has(deckHit.collider.handle)||kinds.get(deckHit.collider.handle)==='deckThin')?.6:look.bridgeDepth
        bottom=Math.min(bottom,waterY-.8+deckHit.timeOfImpact-thick)}
    }
    upRay.origin.x=east;upRay.origin.y=waterY+.15;upRay.origin.z=south
    const spanHit=world.castRayAndGetNormal(upRay,15,false,undefined,undefined,capsule,undefined,spanFilter)
    if(spanHit)bottom=Math.min(bottom,waterY+.15+spanHit.timeOfImpact)
    return bottom
  }
  function waterOverlap(x:number,y:number,z:number,heading:number,halfW:number,halfH:number,halfL:number){
    if(worldLocked)return false
    const key=`${halfW.toFixed(3)},${halfH.toFixed(3)},${halfL.toFixed(3)}`
    let box=hullBoxes.get(key)
    if(!box){box=new R.Cuboid(halfW,halfH,halfL);hullBoxes.set(key,box)}
    const half=heading*.5
    return !!world.intersectionWithShape({x,y,z},{x:0,y:Math.sin(half),z:0,w:Math.cos(half)},box,undefined,undefined,capsule,undefined,hullFilter)
  }
  function raycastObstacle(x:number,y:number,z:number,dx:number,dy:number,dz:number,maxDist:number){
    if(worldLocked)return null
    const len=Math.hypot(dx,dy,dz)
    if(len<1e-5||maxDist<=0)return null
    segmentRay.origin.x=x;segmentRay.origin.y=y;segmentRay.origin.z=z
    segmentRay.dir.x=dx/len;segmentRay.dir.y=dy/len;segmentRay.dir.z=dz/len
    const hit=world.castRayAndGetNormal(segmentRay,maxDist,true,undefined,undefined,capsule,undefined,bikeWallFilter)
    if(!hit)return null
    const kind=kinds.get(hit.collider.handle)
    if(!kind)return null
    return {
      distance:hit.timeOfImpact,
      kind,
      point:[x+segmentRay.dir.x*hit.timeOfImpact,y+segmentRay.dir.y*hit.timeOfImpact,z+segmentRay.dir.z*hit.timeOfImpact] as [number,number,number],
      normal:[hit.normal.x,hit.normal.y,hit.normal.z] as [number,number,number],
    }
  }
  function bikePathBlocked(x0:number,z0:number,x1:number,z1:number,y:number,maxSlope:number){
    const dx=x1-x0,dz=z1-z0,len=Math.hypot(dx,dz)
    if(len<1e-3)return '' as const
    const hit=raycastObstacle(x0,y,z0,dx,0,dz,len)
    if(!hit||hit.normal[1]>=Math.cos(maxSlope))return '' as const
    return hit.kind==='building'?'building' as const:'collision' as const
  }
  function pathBlocked(x0:number,z0:number,x1:number,z1:number,y:number,endY=y){
    if(worldLocked)return false
    const dx=x1-x0,dy=endY-y,dz=z1-z0,len=Math.hypot(dx,dy,dz)
    if(len<1e-3)return false
    segmentRay.origin.x=x0;segmentRay.origin.y=y;segmentRay.origin.z=z0
    segmentRay.dir.x=dx/len;segmentRay.dir.y=dy/len;segmentRay.dir.z=dz/len
    return !!world.castRay(segmentRay,len,true,undefined,undefined,capsule,undefined,wallFilter)
  }
  function freeCapsule(x:number,y:number,z:number){
    if(worldLocked)return false
    return !world.intersectionWithShape({x,y,z},identity,shape,undefined,undefined,capsule)
  }
  function wet(east:number,south:number){const tile=tileAt(east,south),data=tile&&stream.loaded.get(tile);if(!tile||!data)return true
    const at=Math.round((south-tile.z)/4)*65+Math.round((east-tile.x)/4)
    return data.water[at]!==-32768&&data.water[at]-data.terrain[at]>5
  }
  const landmarkVolumes=(manifest.landmarks??[]).flatMap(entry=>{
    const volumes=[...(entry.solid??[])]
    if(entry.id==='central_square'){
      const [east,elevation,south]=entry.position,angle=entry.rotation*Math.PI/180
      const cos=Math.cos(angle),sin=Math.sin(angle)
      volumes.push([elevation+neHall.base,elevation+neHall.roof,neHall.footprint.map(([x,z])=>[east+x*cos+z*sin,south-x*sin+z*cos])])
    }
    return volumes
  })
  const solidLandmarks=landmarkVolumes.map(([bottom,top,loop])=>{
    let minX=Infinity,maxX=-Infinity,minZ=Infinity,maxZ=-Infinity
    for(const [lx,lz] of loop){if(lx<minX)minX=lx;if(lx>maxX)maxX=lx;if(lz<minZ)minZ=lz;if(lz>maxZ)maxZ=lz}
    return {bottom,top,loop,minX,maxX,minZ,maxZ}
  })
  function insideHouse(east:number,south:number,y?:number){if(worldLocked)return false;const tile=tileAt(east,south);if(!tile)return false
    const px=(east-tile.x)*100,pz=(south-tile.z)*100
    const inRing=regions.get(tile)?.rings.some(ring=>{
      const [bottom,top,loops]=ring
      if(ring[10])return false
      if(y===undefined && ring[9])return false
      if(y!==undefined&&(y<bottom/10||y>top/10))return false
      let inside=false
      for(const loop of loops)for(let at=0,prev=loop.length-1;at<loop.length;prev=at++){
        const [ax,az]=loop[at],[bx,bz]=loop[prev];if((az>pz)!==(bz>pz)&&px<(bx-ax)*(pz-az)/(bz-az)+ax)inside=!inside
      }return inside})??false
    if(inRing)return true
    for(const solid of solidLandmarks){
      if(east<solid.minX||east>solid.maxX||south<solid.minZ||south>solid.maxZ)continue
      if(y!==undefined&&(y<solid.bottom||y>solid.top))continue
      let inside=false
      const loop=solid.loop
      for(let at=0,prev=loop.length-1;at<loop.length;prev=at++){
        const [ax,az]=loop[at],[bx,bz]=loop[prev];if((az>south)!==(bz>south)&&east<(bx-ax)*(south-az)/(bz-az)+ax)inside=!inside
      }
      if(inside)return true
    }
    return false
  }
  // IDOK-623：地标楼体的碰撞是空心壳（多数只有外墙，没有屋顶），insideHouse 只认城市建筑轮廓和少数实心地标，
  // 胶囊站在空教学楼里碰不到任何面，会被当成露天平地。向 8 个方向看最近的墙：
  // 几乎都是背面 → 在壳里；个别模型的墙面朝向是反的，改看「头顶有顶且 40 m 内 8 向都有墙」。
  // 站在露天（校园、围合院子）看到的是墙的正面、头顶无顶；射线取 2.8 m 高，越过只有单面的围墙和栏杆，
  // 否则整个校园都会被围墙背面判成室内。
  const SHELL_REACH=90,SHELL_ROOM=40,SHELL_BACKS=6,SHELL_DIRS=Array.from({length:8},(_,i)=>({x:Math.cos(i*Math.PI/4+.2),z:Math.sin(i*Math.PI/4+.2)}))
  function insideLandmarkShell(x:number,floor:number,z:number){
    if(worldLocked)return false
    let near=false
    for(const b of landmarkBounds.values())if(x>=b.minX&&x<=b.maxX&&z>=b.minZ&&z<=b.maxZ){near=true;break}
    if(!near)return false
    const y=floor+2.8
    segmentRay.origin.x=x;segmentRay.origin.y=y;segmentRay.origin.z=z;segmentRay.dir.y=0
    let back=0,walls=0,left=SHELL_DIRS.length
    for(const dir of SHELL_DIRS){
      segmentRay.dir.x=dir.x;segmentRay.dir.z=dir.z;left--
      const hit=world.castRayAndGetNormal(segmentRay,SHELL_REACH,false,undefined,undefined,capsule,undefined,landmarkFilter)
      // Rapier 的三角网射线：featureId 0 = 命中正面，1 = 命中背面。
      if(hit&&hit.featureType===R.FeatureType.Face&&hit.featureId===1&&hit.collider.shapeType()===R.ShapeType.TriMesh)back++
      if(hit&&hit.timeOfImpact<=SHELL_ROOM)walls++
      if(back>=SHELL_BACKS)return true
      if(back+left<SHELL_BACKS&&walls+left<SHELL_DIRS.length)return false
    }
    if(walls<SHELL_DIRS.length)return false
    upRay.origin.x=x;upRay.origin.y=y;upRay.origin.z=z
    return !!world.castRay(upRay,SHELL_REACH,false,undefined,undefined,capsule,undefined,landmarkFilter)
  }
  function withinBounds(x:number,z:number){
    return inRegion(manifest,x,z)
  }
  function tryPreferredLandmark(x:number,z:number,tile:Tile,dx:number,dz:number,dryOnly:boolean,preferY:number){
    const preferred=surface(x,z,'landmark',preferY+1,2)
    if(!preferred||preferred.slope>cfg.slope||preferred.y<preferY-1-1e-4||preferred.y>preferY+1+1e-4)return null
    if(insideHouse(x,z,preferred.y+.5))return null
    if(wet(x,z)){
      if(dryOnly)return null
      const data=stream.loaded.get(tile),waterAt=data?data.water[Math.round((z-tile.z)/4)*65+Math.round((x-tile.x)/4)]:-32768
      const waterY=waterAt===-32768?-Infinity:waterAt/10
      if(preferred.y<waterY+.1)return null
    }
    const peak=surface(x,z,'peak');if(peak&&peak.y>preferred.y+.05)return null
    const y=preferred.y+cfg.height/2+.055
    if(world.intersectionWithShape({x,y,z},identity,shape,undefined,undefined,capsule))return null
    const deck=surface(x,z,'deck')
    return {x,y,z,rule:(dx||dz?'search-':'')+(deck||wet(x,z)?'bridge':'land')}
  }
  function findWalkableSpawn(east:number,south:number,override=false,dryOnly=false,preferY?:number,reject?:(why:string,x:number,z:number,hitY?:number,slope?:number)=>void){
    if(worldLocked)return null
    const offsets=override?[candidates[0]]:candidates
    if(preferY!==undefined&&Number.isFinite(preferY)&&landmarks.size){
      for(const {dx,dz} of offsets){const x=east+dx,z=south+dz,tile=tileAt(x,z)
        if(!withinBounds(x,z)||!tile||!stream.loaded.has(tile)||(dryOnly&&wet(x,z))||(!override&&isUnsafeStairwellSpot(x,z)))continue
        let inBox=false
        for(const b of landmarkBounds.values()){if(x>=b.minX&&x<=b.maxX&&z>=b.minZ&&z<=b.maxZ){inBox=true;break}}
        if(!inBox)continue
        const hit=tryPreferredLandmark(x,z,tile,dx,dz,dryOnly,preferY)
        if(hit)return hit
      }
    }
    let enclosed:{x:number,y:number,z:number,rule:string}|null=null
    for(const {dx,dz} of offsets){const x=east+dx,z=south+dz,tile=tileAt(x,z)
      const unavailable=!withinBounds(x,z)?'outside-bounds':!tile||!stream.loaded.has(tile)?'missing-tile':dryOnly&&wet(x,z)?'wet':insideHouse(x,z)?'inside-house':(!override&&isUnsafeStairwellSpot(x,z))?'stairwell-hazard':null
      if(unavailable){reject?.(unavailable,x,z);continue}
      const deck=surface(x,z,'deck'),paved=deck??surface(x,z,'sidewalk')??surface(x,z,'road'),support=paved??surface(x,z,'ground')
      if(!support){reject?.(tile&&regions.has(tile)?'ray-miss':'missing-collision',x,z);continue}
      if(support.slope>cfg.slope||(!deck&&wet(x,z))){reject?.(support.slope>cfg.slope?'steep':'wet',x,z,support.y,support.slope);continue}
      const peak=surface(x,z,'peak');if(peak&&peak.y>support.y+.05){reject?.('below-peak',x,z,support.y);continue}
      const tread=surface(x,z,'landmark',support.y+cfg.step+.02,cfg.step+.04)
      const floor=tread&&tread.slope<=cfg.slope?Math.max(tread.y,support.y):support.y
      const y=floor+cfg.height/2+.055
      if(world.intersectionWithShape({x,y,z},identity,shape,undefined,undefined,capsule)){reject?.('capsule-blocked',x,z,floor);continue}
      const found={x,y,z,rule:(dx||dz?'search-':'')+(deck?'bridge':'land')}
      // 只拦落在裸地形上的空心楼（真正能进的室内有自己的楼面）；周围都没有露天落点时仍用它，不让传送失败。
      if(!override&&!paved&&!(tread&&tread.y>=support.y)&&insideLandmarkShell(x,floor,z)){enclosed??=found;reject?.('inside-landmark',x,z,floor);continue}
      return found
    }return enclosed
  }
  // IDOK-234 复位：玩家卡进墙 / 掉进水里时，找最近的一块「平地」。
  // 不要原地（≥2 m，否则卡在死角里按了也没反应）；铺装路面 / 人行道 / 桥面优先（开阔、连通），
  // 草地、土坡只在近得多时才选（加 PAVED_BONUS 米的距离惩罚）；坡度 ≤ FLAT，找不到再放宽到能站的坡度。
  const FLAT=12*Math.PI/180, PAVED_BONUS=10
  function findFlatGround(east:number,south:number){
    if(worldLocked)return null
    type Spot={x:number,y:number,z:number,rule:string,score:number}
    let best:Spot|null=null,steep:Spot|null=null,enclosed:Spot|null=null
    for(const {dx,dz} of unstuckCandidates){const d=Math.hypot(dx,dz);if(d<2)continue
      if(best&&d>=best.score)break
      const x=east+dx,z=south+dz,tile=tileAt(x,z)
      if(!withinBounds(x,z)||!tile||!stream.loaded.has(tile)||insideHouse(x,z)||isUnsafeStairwellSpot(x,z,.85))continue
      const deck=surface(x,z,'deck'),walk=deck??surface(x,z,'sidewalk'),paved=walk??surface(x,z,'road'),support=paved??surface(x,z,'ground')
      if(!support||support.slope>cfg.slope||(!deck&&wet(x,z)))continue
      const peak=surface(x,z,'peak');if(peak&&peak.y>support.y+.05)continue
      const tread=surface(x,z,'landmark',support.y+cfg.step+.02,cfg.step+.04)
      const floor=tread&&tread.slope<=cfg.slope?Math.max(tread.y,support.y):support.y
      const y=floor+cfg.height/2+.055
      if(world.intersectionWithShape({x,y,z},identity,shape,undefined,undefined,capsule))continue
      const spot={x,y,z,rule:'unstuck-'+(deck?'bridge':walk?'sidewalk':paved?'road':'ground'),score:d+(paved?0:PAVED_BONUS)}
      // 复位不落在楼里（IDOK-623）；只有 200 m 内全是室内才退回。
      if((!best||spot.score<best.score)&&insideLandmarkShell(x,floor,z)){if(!enclosed||spot.score<enclosed.score)enclosed=spot;continue}
      if(support.slope>FLAT){if(!steep||spot.score<steep.score)steep=spot;continue}
      if(!best||spot.score<best.score)best=spot
    }
    return best??steep??enclosed
  }
  function hasDeck(east:number,south:number){const tile=tileAt(east,south);return !!(tile&&stream.loaded.get(tile)?.deck.length)}
  function overlaps(kind:Kind){if(worldLocked)return false;return !!world.intersectionWithShape(body.translation(),identity,shape,undefined,undefined,capsule,undefined,kind==='deck'?deckFilter:coll=>kinds.get(coll.handle)===kind)}
  function clear(){if(worldLocked)return;lastTreeScanX=Infinity;lastTreeScanZ=Infinity;lastForestLoaded=-1;lastSyncX=Infinity;lastSyncZ=Infinity;lastSyncTileRev=-1;lastSyncLmCount=-1;lastSyncRadius=-1;lastSyncPeaks=-1;lastSyncModels=-1;hasDeferredSurfaces=false;hasPendingRegionUpgrade=false;for(const region of regions.values()){region.colliders.forEach(remove);region.barrierColliders.forEach(remove)}regions.clear();mountains.forEach(remove);mountains.clear();failedPeaks.clear();modelMountains.forEach(list=>list.forEach(remove));modelMountains.clear();trunks.forEach(remove);trunks.clear();landmarks.forEach(colliders=>colliders.forEach(remove));landmarks.clear();landmarkBounds.clear();for(const colliders of obstacleColliders.values())colliders.forEach(remove);obstacleColliders.clear();for(const spec of obstacleVolumeSpecs.values())materializeObstacleVolume(spec);if(obstacleVolumeSpecs.size)safeStep('clear')}
  function findLocalDismount(cx:number,cz:number,heading:number,bikeY:number){
    if(worldLocked)return null
    const local=probeLocalDismount({world,capsule,shape,kinds,stream,tileAt,surface,wet,insideHouse},cx,cz,heading,bikeY)
    if(local||!wet(cx,cz))return local
    const tile=tileAt(cx,cz),data=tile&&stream.loaded.get(tile)
    if(!tile||!data)return null
    const waterY=data.water[Math.round((cz-tile.z)/4)*65+Math.round((cx-tile.x)/4)]/10
    const tread=surface(cx,cz,'deck',bikeY+.6,1.4)??surface(cx,cz,'landmark',bikeY+.6,1.4)??surface(cx,cz,'road',bikeY+.6,1.4)
    if(tread&&tread.y>=waterY)return null
    sync(cx,cz)
    const shore=findWalkableSpawn(cx,cz,false,true)
    return shore&&{...shore,rule:'water-rescue'}
  }
  function findLocalMount(px:number,py:number,pz:number,bx:number,by:number,bz:number){
    if(worldLocked)return {ok:false as const,reason:'blocked' as const}
    return probeLocalMount({world,capsule,shape,kinds,stream,tileAt,surface,wet,insideHouse},px,py,pz,bx,by,bz)
  }
  function findCarDismount(cx:number,cz:number,heading:number,carY:number){
    if(worldLocked)return null
    return probeCarDismount({world,capsule,shape,kinds,stream,tileAt,surface,wet,insideHouse},cx,cz,heading,carY)
  }
  function findCarMount(px:number,py:number,pz:number,cx:number,cy:number,cz:number){
    if(worldLocked)return {ok:false as const,reason:'blocked' as const}
    return probeCarMount({world,capsule,shape,kinds,stream,tileAt,surface,wet,insideHouse},px,py,pz,cx,cy,cz)
  }
  function carOverlap(x:number,footY:number,z:number,heading:number,dirSign:-1|0|1=0){
    if(worldLocked)return false
    const fx=-Math.sin(heading),fz=-Math.cos(heading),rx=Math.cos(heading),rz=-Math.sin(heading)
    const S=CAR_SCALE,halfL=(dirSign===0?2.12:1.62)*S,shift=dirSign*.52*S
    const key=`car:${halfL.toFixed(2)}`
    let box=hullBoxes.get(key)
    if(!box){box=new R.Cuboid(.86*S,.48,halfL);hullBoxes.set(key,box)}
    const half=heading*.5
    if(world.intersectionWithShape({x:x+fx*shift,y:footY+.82,z:z+fz*shift},{x:0,y:Math.sin(half),z:0,w:Math.cos(half)},box,undefined,undefined,capsule,undefined,carWallFilter))return true
    const dirs:[number,number,number][]=[]
    if(dirSign>=0)dirs.push([fx,fz,2.18*S],[(fx*2.14-rx*.84)*S,(fz*2.14-rz*.84)*S,1],[(fx*2.14+rx*.84)*S,(fz*2.14+rz*.84)*S,1])
    if(dirSign<=0)dirs.push([-fx,-fz,2.18*S],[(-fx*2.14-rx*.84)*S,(-fz*2.14-rz*.84)*S,1],[(-fx*2.14+rx*.84)*S,(-fz*2.14+rz*.84)*S,1])
    for(const oy of [.65,1.15]){
      segmentRay.origin.x=x;segmentRay.origin.y=footY+oy;segmentRay.origin.z=z
      for(const [dx,dz,scale] of dirs){
        const len=scale===1?Math.hypot(dx,dz):scale
        segmentRay.dir.x=dx/(scale===1?len:1);segmentRay.dir.y=0;segmentRay.dir.z=dz/(scale===1?len:1)
        if(world.castRay(segmentRay,len,true,undefined,undefined,capsule,undefined,landmarkFilter))return true
      }
    }
    return false
  }
  function isBlockedAt(x:number,y:number,z:number){
    if(worldLocked)return false
    return !!world.intersectionWithShape({x,y,z},identity,shape,undefined,undefined,capsule,undefined,coll=>{
      const k=kinds.get(coll.handle)
      return k==='building'||k==='rail'||k==='peak'||k==='tree'||k==='landmark'
    })
  }
  const bikeMaxClimbCos=Math.cos(bikeConfig.maxSlope)
  function isPavedAt(east:number,south:number,refFootY?:number){
    if(worldLocked)return false
    const isPavedKind=(k:Kind|undefined,slope:number)=>
      k==='road'||k==='sidewalk'||k==='deck'||k==='deckThin'||(k==='landmark'&&slope<=cfg.slope)
    if(refFootY!==undefined&&Number.isFinite(refFootY)){
      const origin=refFootY+.35
      surfaceRay.origin.x=east;surfaceRay.origin.y=origin;surfaceRay.origin.z=south
      const hit=world.castRayAndGetNormal(surfaceRay,.95,false,undefined,undefined,capsule,undefined,walkableFilter)
      if(hit){
        const k=kinds.get(hit.collider.handle)
        const slope=Math.acos(Math.min(1,Math.abs(hit.normal.y)))
        if(bridgeSurfaces.has(hit.collider.handle)||isPavedKind(k,slope))return true
      }
      // Guard tiny trimesh seams where bare terrain peaks within 1-2 cm of a road/cycleway/bridge surface.
      const roadHit=surface(east,south,'road',origin,.75)
      if(roadHit&&roadHit.slope<=cfg.slope+.12)return true
      const deckHit=surface(east,south,'deck',origin,.75)
      if(deckHit&&deckHit.slope<=cfg.slope+.12)return true
      const swHit=surface(east,south,'sidewalk',origin,.75)
      if(swHit&&swHit.slope<=cfg.slope+.12)return true
      return false
    }
    surfaceRay.origin.x=east;surfaceRay.origin.y=4000;surfaceRay.origin.z=south
    const hit=world.castRayAndGetNormal(surfaceRay,6000,false,undefined,undefined,capsule,undefined,walkableFilter)
    if(!hit)return false
    const k=kinds.get(hit.collider.handle)
    const slope=Math.acos(Math.min(1,Math.abs(hit.normal.y)))
    return bridgeSurfaces.has(hit.collider.handle)||isPavedKind(k,slope)
  }
  function isWetSurfaceAt(east:number,south:number,refFootY:number){
    if(!wet(east,south))return false
    const tile=tileAt(east,south),data=tile&&stream.loaded.get(tile)
    if(!tile||!data)return false
    const at=Math.round((south-tile.z)/4)*65+Math.round((east-tile.x)/4)
    const rawWater=data.water[at]
    if(rawWater===-32768)return false
    const waterY=rawWater/10
    if(refFootY>=waterY+.15){
      const origin=refFootY+.45
      const dryDeck=surface(east,south,'deck',origin,1.2)
      if(dryDeck&&dryDeck.y>=waterY+.10)return false
      const dryLm=surface(east,south,'landmark',origin,1.2)
      if(dryLm&&dryLm.slope<=cfg.slope&&dryLm.y>=waterY+.10)return false
      const dryRoad=surface(east,south,'road',origin,1.2)
      if(dryRoad&&dryRoad.y>=waterY+.10)return false
      const drySw=surface(east,south,'sidewalk',origin,1.2)
      if(drySw&&drySw.y>=waterY+.10)return false
    }
    return true
  }
  function probeBikeHull(params:BikeHullProbeInput):BikeHullProbeResult{
    if(worldLocked)return {blocked:false,reason:'',normalX:0,normalZ:0,wasOverlapping:false}
    const {prevX,prevZ,x,z,footY,heading,dirSign}=params
    const isBicycle=params.kind==='bicycle'
    const halfW=isBicycle?.30:.34
    const frontL=isBicycle?.78:.86
    const rearL=isBicycle?.74:.80
    const fwdX=-Math.sin(heading),fwdZ=-Math.cos(heading)
    const rightX=Math.cos(heading),rightZ=-Math.sin(heading)
    const sign: -1|1=dirSign<0?-1:1
    const leadL=sign>0?frontL:rearL
    const leadDirX=fwdX*sign,leadDirZ=fwdZ*sign
    const pitchSin=Math.sin(params.pitch??0)
    const tipLift=Math.max(-.22,Math.min(.28,sign*leadL*pitchSin))
    const boxHalfH=.46
    const boxCy=footY+.88+tipLift*.5
    const boxHalfL=dirSign===0?(frontL+rearL)*.5:(leadL+.08)*.5
    const boxShift=dirSign===0?(frontL-rearL)*.5:(leadL-.08)*.5
    const boxKey=`bike:${halfW.toFixed(2)},${boxHalfL.toFixed(2)}`
    let box=hullBoxes.get(boxKey)
    if(!box){box=new R.Cuboid(halfW,boxHalfH,boxHalfL);hullBoxes.set(boxKey,box)}
    const halfYaw=heading*.5
    const rot={x:0,y:Math.sin(halfYaw),z:0,w:Math.cos(halfYaw)}
    const cornerW=halfW
    const checkHouse=(cx:number,cz:number)=>{
      const hy=footY+.85
      const tipX=cx+leadDirX*leadL,tipZ=cz+leadDirZ*leadL
      const corX=cx+leadDirX*(leadL-.04),corZ=cz+leadDirZ*(leadL-.04)
      return insideHouse(tipX,tipZ,hy)
        ||insideHouse(corX-rightX*halfW,corZ-rightZ*halfW,hy)
        ||insideHouse(corX+rightX*halfW,corZ+rightZ*halfW,hy)
        ||insideHouse(cx-rightX*halfW,cz-rightZ*halfW,hy)
        ||insideHouse(cx+rightX*halfW,cz+rightZ*halfW,hy)
    }
    const checkCuboid=(cx:number,cz:number):''|'building'|'collision'=>{
      const hit=world.intersectionWithShape(
        {x:cx+leadDirX*boxShift,y:boxCy,z:cz+leadDirZ*boxShift},
        rot,box,undefined,undefined,capsule,undefined,carWallFilter,
      )
      if(!hit)return ''
      return kinds.get(hit.handle)==='building'?'building':'collision'
    }
    const houseHit=checkHouse(x,z)
    const cuboidHit=checkCuboid(x,z)
    const rayState: {reason: ''|'building'|'collision'; bestDist: number; bestNx: number; bestNz: number} = {
      reason: '',
      bestDist: Infinity,
      bestNx: 0,
      bestNz: 0,
    }
    const yLow=footY+.48+tipLift*.5,yHigh=footY+.96+tipLift*.5
    const castSwept=(ox:number,oz:number,tx:number,tz:number,ry:number,normalOnly=false)=>{
      const dx=tx-ox,dz=tz-oz,len=Math.hypot(dx,dz)
      if(len<1e-4)return
      segmentRay.origin.x=ox;segmentRay.origin.y=ry;segmentRay.origin.z=oz
      segmentRay.dir.x=dx/len;segmentRay.dir.y=0;segmentRay.dir.z=dz/len
      const hit=world.castRayAndGetNormal(segmentRay,len,true,undefined,undefined,capsule,undefined,bikeRayWallFilter)
      if(!hit||hit.normal.y>=bikeMaxClimbCos)return
      const k=kinds.get(hit.collider.handle)
      if(!k)return
      if(!normalOnly){
        const r: 'building'|'collision'=k==='building'?'building':'collision'
        if(r==='building'||!rayState.reason)rayState.reason=r
      }
      const nLen=Math.hypot(hit.normal.x,hit.normal.z)
      if(hit.timeOfImpact<rayState.bestDist&&nLen>1e-3){
        rayState.bestDist=hit.timeOfImpact
        rayState.bestNx=hit.normal.x/nLen
        rayState.bestNz=hit.normal.z/nLen
      }
    }
    for(const ry of [yLow,yHigh]){
      for(const lat of [0,-cornerW,cornerW]){
        const lx=rightX*lat,lz=rightZ*lat
        castSwept(prevX+lx,prevZ+lz,x+leadDirX*leadL+lx,z+leadDirZ*leadL+lz,ry)
      }
      // Lateral handlebar whiskers match exact hull halfW (no inflated clearance that would snag oblique wall-slides).
      castSwept(x,z,x-rightX*halfW,z-rightZ*halfW,ry)
      castSwept(x,z,x+rightX*halfW,z+rightZ*halfW,ry)
    }
    if(!houseHit&&!cuboidHit&&!rayState.reason){
      return {blocked:false,reason:'',normalX:0,normalZ:0,wasOverlapping:false}
    }
    const reason: 'building'|'collision'=houseHit||cuboidHit==='building'||rayState.reason==='building'?'building':'collision'
    const wasOverlapping=checkHouse(prevX,prevZ)||!!checkCuboid(prevX,prevZ)
    if(rayState.bestNx===0&&rayState.bestNz===0){
      // Cuboid or house footprint hit without a swept ray hit: fan out normal-only probes from prev center to recover true wall normal for smooth wall-slide.
      const probeLen=leadL+.14
      const sideProbe=halfW+.18
      for(const ry of [yLow,yHigh]){
        castSwept(prevX,prevZ,prevX+leadDirX*probeLen,prevZ+leadDirZ*probeLen,ry,true)
        castSwept(prevX,prevZ,prevX+leadDirX*probeLen-rightX*sideProbe,prevZ+leadDirZ*probeLen-rightZ*sideProbe,ry,true)
        castSwept(prevX,prevZ,prevX+leadDirX*probeLen+rightX*sideProbe,prevZ+leadDirZ*probeLen+rightZ*sideProbe,ry,true)
        castSwept(prevX,prevZ,prevX-rightX*sideProbe,prevZ-rightZ*sideProbe,ry,true)
        castSwept(prevX,prevZ,prevX+rightX*sideProbe,prevZ+rightZ*sideProbe,ry,true)
      }
    }
    let {bestNx,bestNz}=rayState
    if(bestNx===0&&bestNz===0){
      const mdx=x-prevX,mdz=z-prevZ,mLen=Math.hypot(mdx,mdz)
      if(mLen>1e-4){
        bestNx=-mdx/mLen;bestNz=-mdz/mLen
      }else{
        bestNx=-leadDirX;bestNz=-leadDirZ
      }
    }
    // Anti-stuck escape: if bike was already grazing an obstacle at prevPos and moves strictly outward without entering a house, let it escape.
    if(wasOverlapping&&!houseHit){
      const outDot=(x-prevX)*bestNx+(z-prevZ)*bestNz
      if(outDot>.002&&!cuboidHit){
        return {blocked:false,reason:'',normalX:0,normalZ:0,wasOverlapping:true}
      }
    }
    return {blocked:true,reason,normalX:bestNx,normalZ:bestNz,wasOverlapping}
  }
  return {
    world,body,capsule,controller,kinds,sources,sync,safeStep,clear,overlaps,tileAt,hasDeck,surface,groundSurface,sampleKnockdownGround,coveredWater,waterCeiling,waterOverlap,carOverlap,raycastObstacle,bikePathBlocked,pathBlocked,freeCapsule,wet,insideHouse,withinBounds,findWalkableSpawn,findFlatGround,findLocalDismount,findLocalMount,findCarDismount,findCarMount,isBlockedAt,isPavedAt,isWetSurfaceAt,probeBikeHull,canTrafficPush,syncObstacleVolume,removeObstacleVolume,getObstacleVolumeIds,resolveObstacleStep,clampCamera,
    get locked(){return worldLocked},
    getCachedBodyPose(){return {x:lastValidBodyPose.x,y:lastValidBodyPose.y,z:lastValidBodyPose.z}},
    syncCachedBodyPose(pos:{x:number;y:number;z:number}){
      if(isFiniteVec3(pos.x,pos.y,pos.z)){lastValidBodyPose.x=pos.x;lastValidBodyPose.y=pos.y;lastValidBodyPose.z=pos.z}
    },
    onWorldLocked(fn:(context:string,error:unknown)=>void){lockedListeners.add(fn);return()=>lockedListeners.delete(fn)},
    onOomBurst(fn:(label:string,distinctCount:number)=>void){oomBurstListeners.add(fn);return()=>oomBurstListeners.delete(fn)},
    getDiagStats:collectDiagStats,
  }
}
