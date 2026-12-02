import * as THREE from 'three'
import R from '@dimforge/rapier3d-compat'
import {walkConfig as cfg} from './config'
import {isUnsafeStairwellSpot} from '../safe-spot'
import {isFiniteVec3,type TrimeshData} from './rapier-guard'
type Detail = Awaited<ReturnType<typeof import('../world').detail>>
function vertexWeldKey(x:number,y:number,z:number):number|string{
  const ix=Math.round(x*100), iy=Math.round(y*100), iz=Math.round(z*100)
  // Fast safe-integer 52-bit key for tile-local / near-origin coordinates (17 + 18 + 17 bits), zero string GC.
  if(ix>=-65536&&ix<65536&&iy>=-65536&&iy<196608&&iz>=-65536&&iz<65536){
    return ((ix+65536)*34359738368)+((iy+65536)*131072)+(iz+65536)
  }
  return `${ix},${iy},${iz}`
}
export function weldedIndexed(vertices:Float32Array, rawIndices:number[]):TrimeshData|null{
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
export function filterBridgeOverRoad(road: Float32Array, deck: Float32Array) {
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

export function* weldedSurface(raw:Float32Array, corners:number[]|null, data:Detail, maxGap:number, minRun:number, maxRun:number, runScale:number){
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
export const roadSettings:[number,number,number,number]=[.65,.8,1.8,4]
export function landmarkFaces(node:THREE.Mesh,id:string,parentName:string,rootY:number){
  const pos=node.geometry.getAttribute('position'),rawIdx=node.geometry.index?node.geometry.index.array:null
  const vertices=new Float32Array(pos.count*3),point=new THREE.Vector3()
  for(let index=0;index<pos.count;index++)point.fromBufferAttribute(pos,index).applyMatrix4(node.matrixWorld).toArray(vertices,3*index)
  const triCount=rawIdx?rawIdx.length/3:pos.count/3,filtered:number[]=[],lowSlabs:number[]=[],slabCap=rootY+.22
  const keepLowSlab=parentName==='collision_stairs'||/bridge|huaqiao|ronghu|mulong/.test(id)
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
        id==='central_square'
        && len>1e-6
        && Math.abs(ny)/len<.7
        && hi<rootY-.5
        && lo<rootY-.6
        && isUnsafeStairwellSpot((x0+x1+x2)/3,(z0+z1+z2)/3,.6)
      if(!keepSubgradeWellWall)continue
    }
    filtered.push(i0,i1,i2)
  }
  return {vertices,filtered,lowSlabs}
}
