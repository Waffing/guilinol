import {fetchWorld,worldUrl} from './world-url'
import {cacheResponse,fault} from './telemetry'
import {captureError,captureSignal} from './sentry'
import {installAssetReporter} from './asset-reporter'
import {allocateWithDowngrade} from './lib/memory-alloc'
import {fetchValidatedAsset} from './lib/rapier-wasm'
import * as THREE from 'three'
import {buildingGeometry,hangingFoundations,isLegacyKuiguangSliver,type Building} from './buildings'
import {legacyHiddenParts} from './legacy-hidden'
import {ensureShardForTile,hasShardForTile} from './city-upgrade/state'
import {loadStreetGeometry} from './street-loader'
import type {StationPavingStyle,Streets} from './street-worker'
import {bridgeGeometry} from './look/bridge'
import {alignCrossings} from './aligned-crossings'
import {thinBeds,thinTrees} from './tree-thinning'
import {closeVergeNotches} from './verge-notches'
import {bakedFix,setBakedFixes} from './baked-fixes'
import {widenShizijieCorners} from './shizijie-kerb'
import {approachDecor,openYangqiaoChannel,yangqiaoDeck,type YangqiaoDeckBake} from './yangqiao-deck'
import {dropMouthFootways,dropRoadFootways,dropStairSlabs,isJiefangMouthTile,isJiefangStairTile} from './jiefang-stairs'
import {xinyiAsphalt} from './xinyi-bridge'
import {ximenAsphalt} from './ximen-bridge'
import {isNanzhouTile,openNanzhouMouths} from './nanzhou-bridge'
import {clearMinzuUnderpass,isMinzuUnderpassTile} from './minzu-underpass'
import {isLizeMedianTile,lizeMedian} from './lize-median'
import {look} from './look/config'
import {nightGround} from './look/night'
import {countryside,setupCountryside,touchesCountryside} from './look/countryside'
import {urbanGround} from './look/urban-ground'
import {chunkWater, farWater} from './look/water'
import type {TileBatchInput} from './batch'
import type {Peaks} from './peaks'
import {cutPortalStreets,cutStairwellStreets,getRegisteredShizijieUnderground,groundStairwellsReady,joinPortalRoads,tunnelGeometry,type GroundCutout,type ShizijieUnderpass,type Tunnel} from './tunnels'
import {gradeRenminShoulder,gradeWangchengShoulder,isRenminTile,isWangchengTerrainTile,repairBridgeDeck,setBridgeRepairKeepouts} from './ground-repair'
import {freezeStatic} from './static-freeze'

interface Asset {file:string; bytes:number}
import {refinePlatformTerrain,type RefinedTerrainFace} from './platform-access'
export interface Tile extends Asset {grass?:string; railGallery?:{shell:[number,number,number][];terrain:RefinedTerrainFace[]}; buildingColliderRings?:Record<number,Building[2]>; platformAccess?:RefinedTerrainFace[]; x:number; z:number; stationPaving?:StationPavingStyle; roadbeds?:number[]; hiddenParts?:number[]}
export function physicalBuildingRings(tile:Tile, rendered:Building[]):Building[]{
  const rings=!tile.buildingColliderRings?rendered:rendered.map((building,i)=>{
    const loops=tile.buildingColliderRings?.[i]
    if(!loops)return building
    const physical:Building=[...building]
    physical[2]=loops
    return physical
  })
  const hidden=legacyHiddenParts(tile.x,tile.z,index=>rendered[index]?.[5])
  return tile.x===-1536 && tile.z===-256 || hidden.size
    ? rings.filter((part,index)=>!hidden.has(index) && !isLegacyKuiguangSliver(tile.x,tile.z,part)) : rings
}
export interface Manifest {
  bakedFixes?:string[]
  airportProps?:Asset
  airportMarkings?:Asset
  hashes?:Record<string,string>
  tileHashes?:string
  region?:import('../../lib/play-region').Region
  tunnels?:Tunnel[]
  groundCutouts?:GroundCutout[]
  shizijieUnderpass?:ShizijieUnderpass
  builtArea?:{type:'Polygon';coordinates:[number,number][][]}
  distantBuildings?:Asset
  landmarks?:import('./landmarks').Landmark[]
  /** 世界包格式版本（IDOK-933）；旧包没有，按 1。见 world-format.ts。 */
  formatVersion?:number
  version:number; bbox:[number,number,number,number]; extent:[number,number,number,number]; grid:number; chunkSize:number; chunks:Tile[];
  peaks:Peaks; atlas:Asset; vehicles?:Asset; overview:{step:number; heights:Asset; underlay:Asset; packedUnderlay?:Asset; texture:Asset; waterMask?:string}
}
export let bytes = 0
type ByteProgress=(done:number,total:number)=>void
installAssetReporter((info, error) => fault('error', info.url, info.status ?? 0, error))

export async function fetchAsset(file:string, signal?:AbortSignal,progress?:ByteProgress) {
  const data = await fetchValidatedAsset(worldUrl(file), {
    fetchFn: (_url, init) => fetchWorld(file, init),
    retries: 2,
    retryDelayMs: 350,
    signal,
    progress,
    onResponse: cacheResponse,
  })
  bytes += data.byteLength
  return data
}

function bitmapMaterial(bitmap:ImageBitmap,bakedWater=false) {
  const map = new THREE.Texture(bitmap)
  map.colorSpace = THREE.SRGBColorSpace
  map.needsUpdate = true
  const material = new THREE.MeshStandardMaterial({
    map, roughness:look.roughness, metalness:look.metalness,
    polygonOffset:true, polygonOffsetFactor:2, polygonOffsetUnits:4,
  })
  nightGround(material,bakedWater)
  return material
}

async function decodeBitmapWithDowngrade(
  blob: Blob,
  imageOrientation: 'flipY' | 'none',
  label: string,
  resizeFallbackSizes: readonly number[] = [512, 256],
) {
  const levels: Array<number | null> = [null, ...resizeFallbackSizes]
  const res = await allocateWithDowngrade(
    levels,
    (resize) =>
      resize === null
        ? createImageBitmap(blob, { imageOrientation })
        : createImageBitmap(blob, {
            imageOrientation,
            resizeWidth: resize,
            resizeHeight: resize,
            resizeQuality: 'low',
          }),
    {
      estimateBytes: (resize) => (resize ? resize * resize * 4 : Math.max(blob.size * 4, 1024 * 1024)),
      onDowngrade({ failedLevel, nextLevel, diagnostics, error }) {
        console.warn('[world] ImageBitmap allocation failed, downgrading', {
          label,
          failedLevel: failedLevel ?? 'native',
          nextLevel: nextLevel ?? null,
          ...diagnostics,
        })
        captureSignal('World texture downgraded after allocation failure', {
          subsystem: label,
          failedLevel: failedLevel ?? 'native',
          nextLevel: nextLevel ?? null,
          ...diagnostics,
        })
        if (nextLevel === undefined) {
          captureError(error, { subsystem: label, ...diagnostics })
        }
      },
    },
  )
  return res.value
}

async function surfaceMaterial(data:ArrayBuffer,bakedWater=false) {
  const bitmap = await decodeBitmapWithDowngrade(new Blob([data],{type:'image/png'}), 'flipY', 'surface-material', [512, 256])
  return bitmapMaterial(bitmap,bakedWater)
}

function ground(width:number, depth:number, step:number, height:(col:number,row:number)=>number) {
  const geometry = new THREE.PlaneGeometry(width,depth,width/step,depth/step)
  geometry.rotateX(-Math.PI/2).translate(width/2,0,depth/2)
  const positions = geometry.getAttribute('position')
  for(let row=0;row<=depth/step;row++) for(let col=0;col<=width/step;col++)
    positions.setY(row*(width/step+1)+col,height(col,row))
  geometry.computeVertexNormals()
  return geometry
}

// GLF1 is independent of the chunk table and the peak-sector catalogue.
export async function openingTerrain(progress?:ByteProgress){
  const data=await fetchAsset('opening.bin',undefined,progress)
  const view=new DataView(data)
  if(view.getUint32(0)!==0x474c4631)throw Error('Invalid opening terrain')
  const bbox=Array.from({length:4},(_,i)=>view.getFloat64(4+i*8,true)) as Manifest['bbox']
  const extent=Array.from({length:4},(_,i)=>view.getInt32(36+i*4,true)) as Manifest['extent']
  const [left,top,width,depth]=extent, step=view.getUint32(52,true)
  const cols=width/step+1, rows=depth/step+1
  const heights=new Int16Array(data,56,cols*rows)
  const material=await surfaceMaterial(data.slice(56+heights.byteLength),true)
  const mesh=new THREE.Mesh(ground(width,depth,step,(x,z)=>heights[z*cols+x]/10),material)
  mesh.position.set(left,0,top)
  freezeStatic(mesh)
  const index=mesh.geometry.index!
  function toggle(tile:Tile,show:boolean){
    const tx=(tile.x-left)/step,tz=(tile.z-top)/step,side=256/step
    for(let row=tz;row<tz+side;row++){
      const start=6*(row*(cols-1)+tx)
      if(show){
        for(let col=0;col<side;col++){
          const a=row*cols+tx+col,b=a+cols
          index.array.set([a,b,a+1,b,b+1,a+1],start+6*col)
        }
      }else index.array.fill(0,start,start+6*side)
      index.addUpdateRange(start,6*side)
    }
    index.needsUpdate=true
  }
  return {bbox,extent,mesh,toggle,dispose(){
    mesh.removeFromParent()
    mesh.geometry.dispose()
    material.map?.source.data.close()
    material.map?.dispose()
    material.dispose()
  }}
}

export function measureFirstWorldBytes(firstMs:number, publish:(bytes:number)=>void){
  const root=new URL('./world/',document.baseURI).href
  let total=0
  function add(entries:PerformanceEntry[]){
    for(const resource of entries as PerformanceResourceTiming[]){
      if(resource.name.startsWith(root) && resource.startTime<=firstMs)total+=resource.encodedBodySize
    }
    publish(total)
  }
  // Loads already in flight at the boundary can publish their resource
  // timing after the first frame. Include them once their size is known.
  const observer=new PerformanceObserver(list=>add(list.getEntries()))
  observer.observe({entryTypes:['resource']})
  add(performance.getEntriesByType('resource'))
}

// All overview tiles share vertices, material and one draw. Only coarse cells
// touching a fine tile need the intermediate vertices along their common edge.
function terrainPattern(side:number,stride:number,coarse:boolean,edges:number){
  const out:number[]=[]
  const v=(x:number,z:number)=>x+z*stride
  const n=coarse?Math.min(4,side):1
  for(let z=0;z<side;z+=n)for(let x=0;x<side;x+=n){
    const a=v(x,z), b=v(x,z+n), c=v(x+n,z+n), d=v(x+n,z)
    const ring=[a]
    if(x===0 && edges&1)for(let i=1;i<n;i++)ring.push(v(x,z+i))
    ring.push(b)
    if(z+n===side && edges&2)for(let i=1;i<n;i++)ring.push(v(x+i,z+n))
    ring.push(c)
    if(x+n===side && edges&4)for(let i=1;i<n;i++)ring.push(v(x+n,z+n-i))
    ring.push(d)
    if(z===0 && edges&8)for(let i=1;i<n;i++)ring.push(v(x+n-i,z))
    if(ring.length===4)out.push(a,b,d,b,c,d)
    else for(let i=0;i<ring.length;i++)out.push(v(x+n/2,z+n/2),ring[i],ring[(i+1)%ring.length])
  }
  return out
}

// Carry the last measured elevation and colour into the surrounding ground
// plane. The apron is visual only and does not extend travel or physics bounds.
function perimeterApron(width:number,depth:number,step:number,samples:Int16Array,image:ImageBitmap) {
  // Sample the outer rim at capped resolution so mobile devices never allocate a 64 MB OffscreenCanvas.
  const maxDim = Math.max(image.width, image.height)
  const cap = maxDim > 1024 ? 1024 / maxDim : 1
  const sampleW = Math.max(16, Math.round(image.width * cap))
  const sampleH = Math.max(16, Math.round(image.height * cap))
  const canvas = new OffscreenCanvas(sampleW, sampleH)
  let pixels: Uint8ClampedArray
  try {
    const ctx = canvas.getContext('2d')!
    ctx.drawImage(image, 0, 0, sampleW, sampleH)
    pixels = ctx.getImageData(0, 0, sampleW, sampleH).data
  } finally {
    canvas.width = 0
    canvas.height = 0
  }
  const points:[number,number][] = []
  for(let x=0;x<width;x+=step)points.push([x,0])
  for(let z=0;z<depth;z+=step)points.push([width,z])
  for(let x=width;x>0;x-=step)points.push([x,depth])
  for(let z=depth;z>0;z-=step)points.push([0,z])
  const positions:number[]=[],colors:number[]=[],indices:number[]=[]
  const outer=new THREE.Color(look.outerGround),inner=new THREE.Color()
  for(const [i,[x,z]] of points.entries()) {
    const dx=x===0?-1:x===width?1:0, dz=z===0?-1:z===depth?1:0
    const px=Math.min(sampleW-1,Math.floor(x/width*sampleW))
    const py=Math.max(0,sampleH-1-Math.floor(z/depth*sampleH))
    const at=4*(py*sampleW+px)
    inner.setRGB(pixels[at]/255,pixels[at+1]/255,pixels[at+2]/255,THREE.SRGBColorSpace)
    positions.push(x,samples[z/step*(width/step+1)+x/step]/10,z,
                   x+512*dx,look.outerGroundY+.01,z+512*dz)
    colors.push(inner.r,inner.g,inner.b,outer.r,outer.g,outer.b)
    const a=i*2,b=(i+1)%points.length*2
    indices.push(a,b,b+1,a,b+1,a+1)
  }
  const geometry=new THREE.BufferGeometry()
  geometry.setAttribute('position',new THREE.Float32BufferAttribute(positions,3))
  geometry.setAttribute('color',new THREE.Float32BufferAttribute(colors,3))
  geometry.setIndex(indices)
  geometry.computeVertexNormals()
  return new THREE.Mesh(geometry,new THREE.MeshLambertMaterial({vertexColors:true}))
}

async function inflateMask(encoded:string) {
  const bytes=Uint8Array.from(atob(encoded),char=>char.charCodeAt(0))
  const stream=new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))
  return new Uint8Array(await new Response(stream).arrayBuffer())
}

export function startOverview(manifest:Manifest) {
  const {underlay,packedUnderlay,texture,step,waterMask} = manifest.overview
  const [left,top,width,depth] = manifest.extent
  if(manifest.region)setupCountryside(manifest.region,manifest.extent,step,manifest.chunkSize)
  setBridgeRepairKeepouts(manifest.landmarks)
  setBakedFixes(manifest.bakedFixes)
  const elevations = packedUnderlay
    ? fetchAsset(packedUnderlay.file).then(data=>new Response(new Blob([data]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer())
    : fetchAsset(underlay.file)
  const dispatched = Promise.all([elevations,fetchAsset(texture.file)]).then(([values,image])=>{
    const blob = new Blob([image],{type:'image/png'})
    const bitmaps = Promise.all([
      createImageBitmap(blob,{imageOrientation:'flipY'}),
      waterMask?inflateMask(waterMask):createImageBitmap(blob),
    ])
    return {values,bitmaps}
  })
  const finish = dispatched.then(async ({values,bitmaps})=>{
    const [flipped,upright] = await bitmaps
    const samples = new Int16Array(values), cols = width/step
    const mesh = new THREE.Group()
    mesh.position.set(left,0,top)
    const material = bitmapMaterial(flipped)
    countryside(material)
    urbanGround(material)
    const size=manifest.chunkSize, side=size/step, stride=cols+1
    const terrain=new THREE.BufferGeometry()
    const positions=new Float32Array(samples.length*3), normals=new Float32Array(samples.length*3)
    const uv=new Float32Array(samples.length*2)
    const rows=depth/step
    for(let z=0;z<=rows;z++)for(let x=0;x<=cols;x++){
      const i=z*stride+x
      positions[3*i]=x*step;positions[3*i+1]=samples[i]/10;positions[3*i+2]=z*step
      const dx=(samples[i+(x>0?-1:0)]-samples[i+(x<cols?1:0)])/(10*step*(x>0&&x<cols?2:1))
      const dz=(samples[i-(z>0?stride:0)]-samples[i+(z<rows?stride:0)])/(10*step*(z>0&&z<rows?2:1))
      const n=1/Math.sqrt(dx*dx+1+dz*dz)
      normals[3*i]=dx*n;normals[3*i+1]=n;normals[3*i+2]=dz*n
      uv[2*i]=x/cols;uv[2*i+1]=1-z/rows
    }
    terrain.setAttribute('position',new THREE.BufferAttribute(positions,3))
    terrain.setAttribute('normal',new THREE.BufferAttribute(normals,3))
    terrain.setAttribute('uv',new THREE.BufferAttribute(uv,2))
    terrain.setIndex(new THREE.BufferAttribute(new Uint32Array(cols*rows*6),1))
    const terrainMesh=new THREE.Mesh(terrain,material)
    mesh.add(terrainMesh)
    const index=terrain.index!
    index.setUsage(THREE.DynamicDrawUsage)
    const fine=terrainPattern(side,stride,false,0)
    const coarse=Array.from({length:16},(_,mask)=>terrainPattern(side,stride,true,mask))
    const covered=new Set<Tile>()
    // Bound both the measured terrain and its water reflection vertically;
    // the same index buffer serves the normal and mirrored cameras.
    let low=Infinity,highY=-Infinity
    for(const dm of samples){low=Math.min(low,dm/10);highY=Math.max(highY,dm/10)}
    const floor=2*low-highY,ceiling=2*highY-low
    // The overview covers the whole sampled terrain, including cells outside the play boundary.
    const tileCols = width/size, tileRows = depth/size
    const tiles = new Array<Tile | undefined>(tileCols*tileRows)
    for (const tile of manifest.chunks) {
      tiles[(tile.z-top)/size*tileCols+(tile.x-left)/size] = tile
    }
    const box = new THREE.Box3()
    const frustum=new THREE.Frustum(), projection=new THREE.Matrix4(), lastProj=new THREE.Matrix4()
    const lastPos=new THREE.Vector3(Infinity,0,0), lastQuat=new THREE.Quaternion()
    let dirty=true
    let lastFineRadius=0, lastFar=-1
    function update(camera:THREE.PerspectiveCamera,aerial=false){
      lake.update(camera)
      const {position,far}=camera
      const ax=Math.floor(position.x/size), az=Math.floor(position.z/size)
      const fineRadius=aerial?2:7
      const moved=dirty || lastFineRadius!==fineRadius || lastFar!==far ||
        !lastProj.equals(camera.projectionMatrix) ||
        position.distanceToSquared(lastPos)>=.0625 ||
        lastQuat.angleTo(camera.quaternion)>=.002
      if(!moved)return
      projection.multiplyMatrices(camera.projectionMatrix,camera.matrixWorldInverse)
      lastFineRadius=fineRadius; lastFar=far
      lastProj.copy(camera.projectionMatrix); lastPos.copy(position); lastQuat.copy(camera.quaternion); dirty=false
      frustum.setFromProjectionMatrix(projection)
      // The entire fine-detail streaming radius fits inside this square.
      const high=(x:number,z:number)=>Math.max(Math.abs(x-ax),Math.abs(z-az))<=fineRadius
      let cursor=0
      const radius = Math.ceil(far/size)+2
      const col0 = Math.max(0, Math.ceil(ax-left/size-radius)), col1 = Math.min(tileCols-1, Math.floor(ax-left/size+radius))
      const row0 = Math.max(0, Math.ceil(az-top/size-radius)), row1 = Math.min(tileRows-1, Math.floor(az-top/size+radius))
      for(let row=row0;row<=row1;row++)for(let col=col0;col<=col1;col++){
        const tile=tiles[row*tileCols+col]
        if(tile && covered.has(tile))continue
        const west=left+col*size,north=top+row*size
        const x=west/size,z=north/size
        if(Math.hypot(x-ax,z-az)*size>far+2*size)continue
        box.min.set(west,floor,north)
        box.max.set(west+size,ceiling,north+size)
        if(!frustum.intersectsBox(box))continue
        const mask=Number(high(x-1,z))+2*Number(high(x,z+1))+4*Number(high(x+1,z))+8*Number(high(x,z-1))
        const pattern=tile && high(x,z)?fine:coarse[mask]
        const offset=(north-top)/step*stride+(west-left)/step
        for(const i of pattern)index.array[cursor++]=offset+i
      }
      index.clearUpdateRanges()
      if(cursor)index.addUpdateRange(0,cursor)
      index.needsUpdate=true
      terrain.setDrawRange(0,cursor)
    }
    if(manifest.chunks.length>512)mesh.add(perimeterApron(width,depth,step,samples,flipped))
    const lake = await farWater(manifest,upright,samples)
    mesh.add(lake.mesh)
    lake.mesh.position.set(0,0,0)
    freezeStatic(mesh)
    function toggle(tile:Tile, show:boolean) {
      if(show)covered.delete(tile)
      else covered.add(tile)
      dirty=true
      lake.toggle(tile,show)
    }
    return {mesh,toggle,update,water:lake.mesh}
  })
  return {dispatched,finish}
}

export async function overview(manifest:Manifest) {
  return startOverview(manifest).finish
}

type SurfacePoly={kind:number,minX:number,maxX:number,minZ:number,maxZ:number,shell:[number,number][],holes:[number,number][][]}
function pointInRing(x:number,z:number,ring:[number,number][]){
  let hit=false
  for(let i=0,j=ring.length-1;i<ring.length;j=i++){
    const [ax,az]=ring[i],[bx,bz]=ring[j]
    if((az>z)!==(bz>z)&&x<(bx-ax)*(z-az)/(bz-az)+ax)hit=!hit
  }
  return hit
}
function buildSurfaceLookup(tile:Tile,paths:Streets){
  const polys:SurfacePoly[]=[]
  for(const [kind,...rings] of paths[0]){
    if(kind!==0&&kind!==1&&kind!==4&&kind!==5&&kind!==6)continue
    const shell=rings[0]
    if(!shell||shell.length<3)continue
    let minX=Infinity,maxX=-Infinity,minZ=Infinity,maxZ=-Infinity
    for(const [rx,rz] of shell){
      if(rx<minX)minX=rx;if(rx>maxX)maxX=rx
      if(rz<minZ)minZ=rz;if(rz>maxZ)maxZ=rz
    }
    polys.push({kind,minX,maxX,minZ,maxZ,shell,holes:rings.slice(1)})
  }
  return (wx:number,wz:number)=>{
    const lx=(wx-tile.x)*100,lz=(wz-tile.z)*100
    const kinds:number[]=[]
    for(const poly of polys){
      if(lx<poly.minX||lx>poly.maxX||lz<poly.minZ||lz>poly.maxZ)continue
      if(pointInRing(lx,lz,poly.shell)&&!poly.holes.some(h=>pointInRing(lx,lz,h)))kinds.push(poly.kind)
    }
    return kinds
  }
}

async function evictCorruptWorldAsset(file:string){
  if(typeof caches==='undefined')return
  try{
    const cache=await caches.open('glol-world-v1')
    const url=new URL(worldUrl(file),document.baseURI)
    await cache.delete(url.origin+url.pathname)
  }catch{/**/}
}

async function readDetailBuffer(tile:Tile,signal:AbortSignal){
  const compressed = await fetchAsset(tile.file,signal)
  try{
    return await new Response(new Blob([compressed]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer()
  }catch(error){
    await evictCorruptWorldAsset(tile.file)
    throw error
  }
}

/** The deck with the repair triangles the pack appends in collision element 8 (cm), or null without any. */
function bakedDeckRepair(deck:Float32Array,thin:Set<number>,repair?:[number[],number[]]){
  if(!repair?.[0].length)return null
  const merged=new Float32Array(deck.length+repair[0].length),base=deck.length/9
  merged.set(deck);repair[0].forEach((cm,at)=>{merged[deck.length+at]=cm/100})
  const mergedThin=new Set(thin);for(const index of repair[1])mergedThin.add(base+index)
  return {deck:merged,thin:mergedThin}
}

const shoulderGrades=new WeakMap<Tile,ReturnType<typeof gradeRenminShoulder>>()
function unpackDetail(tile:Tile,buffer:ArrayBuffer){
  const view = new DataView(buffer)
  if(view.getUint32(0)!==0x474c3034) throw Error('Invalid GL04 tile')
  const [vertices,count,collision,imageBytes,triangles] = [4,8,12,16,20].map(offset=>view.getUint32(offset,true))
  let offset = 24
  const terrain = new Int16Array(buffer,offset,4225); offset+=8450
  const water = new Int16Array(buffer,offset,4225); offset+=8450
  const positions = new Int16Array(buffer,offset,vertices*3); offset+=vertices*6
  const normals = new Int8Array(buffer,offset,vertices*3); offset+=vertices*3
  const indices = new Uint32Array(buffer.slice(offset,offset+count*4)); offset+=count*4
  const [solids,paths,thinIndices=[],packedAsphalt=[],rails=[],signs=[],railCuts=[],walkFloors=[],deckRepair,yangqiaoBake]:[Building[],Streets,number[]?,number[]?,import('./railways').RailSection[]?,import('./railways').CrossingSign[]?,[number,number][]?,Building[]?,[number[],number[]]?,YangqiaoDeckBake?]=JSON.parse(new TextDecoder().decode(new Uint8Array(buffer,offset,collision))); offset+=collision
  const rings=Array.isArray(walkFloors) && walkFloors.length ? solids.concat(walkFloors) : solids
  const end = offset+imageBytes, tail = end+triangles*18, extra = buffer.byteLength-tail
  if(extra!==0 && extra!==8450) throw Error('Invalid GL04 sections')
  const packedDeck = Float32Array.from(new Int16Array(buffer.slice(end,tail)),value=>value/100)
  const stairTile=isJiefangStairTile(tile.x,tile.z)
  if(stairTile)dropRoadFootways(paths[0],paths[11])
  if(isJiefangMouthTile(tile.x,tile.z))dropMouthFootways(paths[0],paths[11])
  // worker-6-lize-median: the rail is in section 9 and its support line in section 27 of baked packs.
  const median=!bakedFix('worker-6-lize-median')&&isLizeMedianTile(tile.x,tile.z)&&paths[9]?lizeMedian(packedDeck):null
  if(median)paths[9]=[...paths[9]!,...median.decor]
  if(isNanzhouTile(tile.x,tile.z)){
    paths[1]=openNanzhouMouths(paths[1],0)
    if(paths[7])paths[7]=openNanzhouMouths(paths[7],0)
    if(paths[9])paths[9]=openNanzhouMouths(paths[9],1)
  }
  if(isMinzuUnderpassTile(tile.x,tile.z)){
    paths[1]=clearMinzuUnderpass(paths[1],0,1)
    if(paths[7])paths[7]=clearMinzuUnderpass(paths[7],0,1.6)
    if(paths[9])paths[9]=clearMinzuUnderpass(paths[9],1,1.6)
  }
  const {deck,thin,asphalt}=stairTile?dropStairSlabs(packedDeck,new Set(thinIndices),packedAsphalt):{deck:packedDeck,thin:new Set(thinIndices),asphalt:xinyiAsphalt(tile.x,tile.z,packedDeck,ximenAsphalt(tile.x,tile.z,packedDeck,packedAsphalt))}
  const underlay = extra ? new Int16Array(buffer.slice(tail)) : terrain
  // Baked by pipeline/fixes/ground-shoulders.json (IDOK-1056): terrain, underlay, road control and tree roots.
  const shouldersBaked=bakedFix('ground-shoulders')
  if(!shouldersBaked&&isRenminTile(tile.x,tile.z))shoulderGrades.set(tile,gradeRenminShoulder(tile.x,tile.z,terrain,underlay,water,paths[5],solids))
  if(!shouldersBaked&&isWangchengTerrainTile(tile.x,tile.z))shoulderGrades.set(tile,gradeWangchengShoulder(tile.x,tile.z,terrain,underlay,water))
  return {vertices,terrain,underlay,water,paths,rings,thin,deck,deckRepair,yangqiaoBake,deckLine:median?.line??paths[27],rails,signs,railCuts,offset,end,indices,positions,normals,asphalt}
}

export async function treeGroundGrade(tile:Tile,signal:AbortSignal){
  if(bakedFix('ground-shoulders')||(!isRenminTile(tile.x,tile.z)&&!isWangchengTerrainTile(tile.x,tile.z)))return
  if(!shoulderGrades.has(tile))unpackDetail(tile,await readDetailBuffer(tile,signal))
  return shoulderGrades.get(tile)
}

/** Street tree pits of the trees that survive thinning; the same small payload the forest streams (HTTP-cached). */
async function plantedBeds<T extends readonly number[]>(tile:Tile,beds:T[],signal:AbortSignal){
  try{
    const raw=await fetchAsset(tile.file.replace('.glc','.trees'),signal)
    const data=new DataView(await new Response(new Blob([raw]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer())
    return thinBeds(beds,data,thinTrees(data,tile.x,tile.z))
  }catch(error){
    signal.throwIfAborted()
    console.error(error)   // an empty pit is better than a missing street
    return beds
  }
}

export async function detail(tile:Tile, signal:AbortSignal, parseSlot?:()=>Promise<void>, tunnels?:Tunnel[], groundCutouts?:GroundCutout[], underpass?:ShizijieUnderpass) {
  const shardReady = ensureShardForTile(tile.x,tile.z)
  const buffer=await readDetailBuffer(tile,signal)
  if(parseSlot) await parseSlot()
  signal.throwIfAborted()
  let parsed:ReturnType<typeof unpackDetail>
  try{
    parsed=unpackDetail(tile,buffer)
  }catch(error){
    await evictCorruptWorldAsset(tile.file)
    throw error
  }
  const {vertices,terrain,underlay,water,paths,rings,thin,deck,deckRepair,yangqiaoBake,deckLine,rails,signs,railCuts,offset,end,indices,positions,normals,asphalt}=parsed
  const sample = (col:number,row:number)=>{
    const index = row*65+col
    return underlay[index]/10
  }
  let minY = Infinity, maxY = -Infinity
  const step=water.some(value=>value!==-32768)?4:8, segments=256/step, stride=segments+1
  const edgeWet=(vertical:boolean,edge:number)=>Array.from({length:65},(_,at)=>water[vertical?at*65+edge:edge*65+at]).some(value=>value!==-32768)
  const wetEdges=[edgeWet(true,0),edgeWet(true,64),edgeWet(false,0),edgeWet(false,64)]
  const geometry = ground(256,256,step,(column,line)=>{
    const col=column*step/4,row=line*step/4
    let y:number
    if((col===0&&!wetEdges[0])||(col===64&&!wetEdges[1])) y = THREE.MathUtils.lerp(sample(col,row&~7),sample(col,Math.min(64,(row&~7)+8)),(row%8)/8)
    else if((row===0&&!wetEdges[2])||(row===64&&!wetEdges[3])) y = THREE.MathUtils.lerp(sample(col&~7,row),sample(Math.min(64,(col&~7)+8),row),(col%8)/8)
    else y = sample(col,row)
    if(y<minY) minY = y
    if(y>maxY) maxY = y
    return y
  })
  for(const [,topLevel] of rings) if(topLevel/10+8>maxY) maxY = topLevel/10+8
  const heights = geometry.getAttribute('position')
  const closed=closeVergeNotches(tile,paths[0],paths[9])
  const aligned=alignCrossings(tile,closed.paths,closed.decor)
  const widened=widenShizijieCorners(tile,aligned.paths)
  paths[0]=widened.paths
  if(aligned.decor)paths[9]=aligned.decor
  // Baked into section 9 by pipeline/fixes/worker-9-yangqiao-deck.json (IDOK-1077).
  if(paths[9]&&!bakedFix('worker-9-yangqiao-deck'))paths[9]=approachDecor(tile,paths[9])
  if(paths[7]?.length)paths[7]=await plantedBeds(tile,paths[7],signal)
  const streets = await loadStreetGeometry(paths,step,heights,rails,signs,railCuts,tile.stationPaving,widened.stubs.size?tile.roadbeds?.filter(index=>!widened.stubs.has(index)):tile.roadbeds,[tile.x,tile.z],deckLine,deck)
  if(tunnels)joinPortalRoads(tile,tunnels,[streets.road,streets.sidewalk,...(streets.surface?[streets.surface.getAttribute('position').array as Float32Array]:[])])
  if(tunnels)cutPortalStreets(tile,tunnels,streets)
  await groundStairwellsReady
  cutStairwellStreets(tile,streets)
  signal.throwIfAborted()
  const material = await surfaceMaterial(buffer.slice(offset,end))
  if(touchesCountryside(tile.x,tile.z))countryside(material)
  urbanGround(material)
  if(parseSlot)await parseSlot()
  const group = new THREE.Group()
  group.position.set(tile.x,0,tile.z)
  if(step===4&&tile.z===256&&(tile.x===-1280||tile.x===-1024)){
    const bed=underlay.slice();openYangqiaoChannel(tile,bed,water)
    for(let index=0;index<bed.length;index++)if(bed[index]!==underlay[index]){
      heights.setY(index,bed[index]/10);underlay[index]=bed[index];terrain[index]=bed[index]
    }
    geometry.computeVertexNormals();geometry.computeBoundingSphere()
  }
  // Cut after street construction to preserve the original carriageway grade.
  for(const [index,cm] of railCuts)heights.setY(index,cm/100)
  if(railCuts.length){geometry.computeVertexNormals();geometry.computeBoundingSphere()}
  if(tile.platformAccess?.length)refinePlatformTerrain(geometry,tile.platformAccess)
  let gallery:{geometry:THREE.BufferGeometry}|undefined
  let galleryLining:THREE.BufferGeometry|undefined
  if(tile.railGallery){
    refinePlatformTerrain(geometry,tile.railGallery.terrain)
    const shell=new THREE.BufferGeometry()
    shell.setAttribute('position',new THREE.Float32BufferAttribute(tile.railGallery.shell.flat(),3))
    gallery={geometry:shell}
    // The collider stays tile-local while the lining batch stores world coordinates.
    galleryLining=shell.clone()
    galleryLining.computeVertexNormals()
    const count=shell.getAttribute('position').count
    const gray=new THREE.Color(0x989898)
    const colors=new Float32Array(count*3)
    for(let i=0;i<count;i++)gray.toArray(colors,i*3)
    galleryLining.setAttribute('color',new THREE.BufferAttribute(colors,3))
  }
  const groundMesh = new THREE.Mesh(geometry,material)
  group.add(groundMesh)
  const tunnel=(tunnels?.length||groundCutouts?.length||underpass||getRegisteredShizijieUnderground())
    ?tunnelGeometry(tile,geometry,tunnels??[],paths[18],groundCutouts,underpass)
    :null
  const northLining=tunnel&&'band' in tunnel&&tunnel.band?.name==='north_station_tunnel_batch'?tunnel.band:null
  if(northLining){
    const count=northLining.geometry.getAttribute('position').count
    northLining.geometry.setAttribute('aSurface',new THREE.Uint8BufferAttribute(new Uint8Array(count).fill(7),1))
    northLining.geometry.setAttribute('aAlong',new THREE.Float32BufferAttribute(new Float32Array(count),1))
  }
  if(tunnel){
    if(tunnel.fringe){tunnel.fringe.material.dispose();tunnel.fringe.material=material}
    if('lining' in tunnel)group.add(tunnel.floor,tunnel.portal,tunnel.interior)
    else group.add(...Object.values(tunnel).filter((m):m is THREE.Mesh<THREE.BufferGeometry,THREE.Material>=>Boolean(m)&&m!==northLining))
  }
  const terrainLevel=(lx:number,lz:number)=>{
    const col=Math.min(segments-1,Math.max(0,Math.floor(lx/step))),row=Math.min(segments-1,Math.max(0,Math.floor(lz/step))),at=row*stride+col
    const u=lx/step-col,v=lz/step-row,a=heights.getY(at),b=heights.getY(at+1),c=heights.getY(at+stride),d=heights.getY(at+stride+1)
    return u+v<=1?a+(b-a)*u+(c-a)*v:d+(c-d)*(1-u)+(b-d)*(1-v)
  }
  const foundations = hangingFoundations(rings,terrainLevel)
  const pond = chunkWater(water,underlay,tile.x,tile.z)
  await shardReady
  signal.throwIfAborted()
  const hasUpgradeShard = hasShardForTile(tile.x,tile.z)
  const cityUpgradeRaw = hasUpgradeShard && vertices ? {
    positions: new Int16Array(positions),
    normals: new Int8Array(normals),
    indices: new Uint32Array(indices),
    origRings: rings.map(b => [...b] as Building),
    foundations,
  } : undefined
  const activeRings = hasUpgradeShard ? rings.map(b => [...b] as Building) : rings
  const walls = vertices ? buildingGeometry(positions,normals,indices,activeRings,tile.x,tile.z,foundations) : null
  for(const [,topLevel] of activeRings) if(topLevel/10+8>maxY) maxY = topLevel/10+8
  // Baked by pipeline/fixes/worker-7-bridge-decks.json (IDOK-1056): the appended triangles come with the tile.
  const repairedDeck = bakedFix('worker-7-bridge-decks') ? bakedDeckRepair(deck,thin,deckRepair)
    : deck.length ? repairBridgeDeck(deck,thin,tile.x,tile.z,water,terrainLevel,paths[0],paths[5]) : null
  const {deck:activeDeck,thin:activeThin,asphalt:activeAsphalt,pavedTops,flushEnds}=yangqiaoDeck(tile,repairedDeck?.deck??deck,repairedDeck?.thin??thin,asphalt,streets,terrainLevel,yangqiaoBake)
  const bridge = activeDeck.length ? bridgeGeometry(activeDeck,activeThin,activeAsphalt,pavedTops,flushEnds) : null
  const batch:TileBatchInput = {
    tile, minY, maxY, midY:heights.getY(segments/2*(stride+1)),
    walls, pond:pond?.positions ?? null, bridge,
    streetSurface:streets.surface,
    streetLining:northLining?.geometry,
    galleryLining,
    tunnelLining:tunnel && 'lining' in tunnel?tunnel.lining.geometry:undefined,
    tunnelLights:tunnel && 'lights' in tunnel?tunnel.lights.geometry:undefined,
    streetFence:streets.fence,
    detailCount:streets.detailCount, sleeperStart:streets.sleeperStart,
    railLodCount:streets.railLodCount,
    furnitureMatrices:streets.furnitureMatrices,
    furnitureColors:streets.furnitureColors,
    parked:streets.parked,
  }
  const surfaceAt = buildSurfaceLookup(tile, paths)
  return {
    group,groundMesh,gallery,terrain,underlay,water,rings:physicalBuildingRings(tile,activeRings),deck:activeDeck,thin:activeThin,streets,batch,tunnel,surfaceAt,cityUpgradeRaw,railCutVertices:new Set(railCuts.map(([index])=>index)),
    dispose(){
      gallery?.geometry.dispose();galleryLining?.dispose()
      if(tunnel){
        for(const mesh of Object.values(tunnel))if(mesh){
          mesh.geometry.dispose()
          if(tunnel.fringe && mesh!==tunnel.fringe)mesh.material.dispose()
        }
        if(!tunnel.fringe)tunnel.floor.material.dispose()
      }
      pond?.dispose(); streets.surface?.dispose(); streets.fence?.dispose(); bridge?.dispose(); geometry.dispose(); batch.walls?.dispose()
      material.map!.image.close(); material.map!.dispose(); material.dispose()
    },
  }
}
