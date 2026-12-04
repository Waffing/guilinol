import * as THREE from 'three'
import {vehicleForbiddenAt} from './game/car-free'
import {buildingMaterial} from './look/buildings'
import {bridgeMaterial} from './look/bridge'
import {WATER_LAYER, waterMaterial} from './look/water'
import {streetFenceMat, streetFurnitureGeo, streetFurnitureMat, streetSurfaceMat} from './streets'
import type {Tile} from './world'
import {vehicleModel} from './walk/vehicle-model'
import {look} from './look/config'
import {addLamps, removeLamps, updateLampPools} from './look/lamp-pools'
import {flags} from './debug'
import {tunnelLiningMaterial,tunnelLightMaterial} from './station-tunnels'
import {freezeStatic} from './static-freeze'
import {busShelterClearsParked, onBusShelterClearance} from './traffic/bus-shelter-clearance'
import {
  hasShardForTile,
  isCityUpgradeEnabled,
  isCoordInUpgradedTile,
  onCityUpgradeShard,
  onCityUpgradeToggle,
} from './city-upgrade/state'
import {isAllocationError, readMemoryDiagnostics} from './lib/memory-alloc'

function isProceduralShopBox(matrices:Float32Array, index:number):boolean {
  const o = index * 16
  const sy = matrices[o + 5]
  const sz = Math.hypot(matrices[o + 8], matrices[o + 10])
  // Match procedural plastic awnings, blank fascia strips & grey rolling shutters (street-worker.ts:384-389)
  return (
    (Math.abs(sy - 0.12) < 0.015 && Math.abs(sz - 1.1) < 0.08) ||
    (Math.abs(sy - 0.53) < 0.02 && Math.abs(sz - 0.12) < 0.02) ||
    (Math.abs(sy - 2.32) < 0.05 && Math.abs(sz - 0.06) < 0.015) ||
    (Math.abs(sy - 0.035) < 0.008 && Math.abs(sz - 0.03) < 0.008)
  )
}

function isCityUpgradeExcludedShopBox(matrices:Float32Array, index:number, tileUpgraded = false):boolean {
  if (!isProceduralShopBox(matrices, index)) return false
  if (tileUpgraded) return true
  const o = index * 16
  return isCoordInUpgradedTile(matrices[o + 12], matrices[o + 14])
}

export interface TileBatchInput {
  tile:Tile
  minY:number
  maxY:number
  midY:number
  walls:THREE.BufferGeometry|null
  pond:Float32Array|null
  bridge:THREE.BufferGeometry|null
  galleryLining?:THREE.BufferGeometry
  tunnelLining?:THREE.BufferGeometry
  streetLining?:THREE.BufferGeometry
  tunnelLights?:THREE.BufferGeometry
  streetSurface:THREE.BufferGeometry|null
  streetFence?:THREE.BufferGeometry|null
  furnitureMatrices:Float32Array
  furnitureColors:Float32Array
  detailCount:number
  /** Rail sleepers sit at [sleeperStart, detailCount) and draw out to 60 m. */
  sleeperStart?:number
  railLodCount:number
  parked:Float32Array
}

interface IndexedSlice {
  tile:Tile
  farCount:number
  indices:THREE.TypedArray|null
  vertexStart:number
  count:number
}

export type ParkedBike={id:string;x:number;y:number;z:number;yaw:number}

// Clear city-generated parked e-bikes overlapping Tianyuan Mifen storefront, Lv3 outdoor apron,
// front viewing strip (3 blue shared bikes), and west-alley shop scooters.
const TIANYUAN_CENTER_X = -1139.2
const TIANYUAN_CENTER_Z = -55.5
const TIANYUAN_ROT = 2.83616 - Math.PI
const TIANYUAN_COS = Math.cos(TIANYUAN_ROT)
const TIANYUAN_SIN = Math.sin(TIANYUAN_ROT)

const DRINKS_CENTER_X = -595.459
const DRINKS_CENTER_Z = -70.778
const DRINKS_COS = Math.cos(2.921681)
const DRINKS_SIN = Math.sin(2.921681)

export function isTianyuanExcludedParkedBike(wx:number, wz:number):boolean {
  const dx = wx - TIANYUAN_CENTER_X, dz = wz - TIANYUAN_CENTER_Z
  if(dx*dx + dz*dz > 225) return false
  const lx = dx*TIANYUAN_COS - dz*TIANYUAN_SIN
  const lz = dx*TIANYUAN_SIN + dz*TIANYUAN_COS
  return lx>=-5.6 && lx<=4.6 && lz>=-8.5 && lz<=13.0
}

export function isWangchengDrinksExcludedParkedBike(wx:number, wz:number):boolean {
  const dx = wx - DRINKS_CENTER_X, dz = wz - DRINKS_CENTER_Z
  if(dx*dx + dz*dz > 144) return false
  const lx = dx*DRINKS_COS - dz*DRINKS_SIN
  const lz = dx*DRINKS_SIN + dz*DRINKS_COS
  return lx>=-6.8 && lx<=6.8 && lz>=-5.6 && lz<=6.8
}

function filterExcludedParkedBikes(parked:Float32Array):Float32Array {
  let drop = 0
  for(let i=0;i<parked.length;i+=16) if(isTianyuanExcludedParkedBike(parked[i+12],parked[i+14])||isWangchengDrinksExcludedParkedBike(parked[i+12],parked[i+14])) drop++
  if(!drop) return parked
  const kept = new Float32Array(parked.length - drop*16)
  let out = 0
  for(let i=0;i<parked.length;i+=16) {
    if(isTianyuanExcludedParkedBike(parked[i+12],parked[i+14])||isWangchengDrinksExcludedParkedBike(parked[i+12],parked[i+14])) continue
    kept.set(parked.subarray(i,i+16),out)
    out += 16
  }
  return kept
}

const WORLD_SPHERE = new THREE.Sphere(new THREE.Vector3(0,200,0),25000)

function shiftPositions(geom:THREE.BufferGeometry, dx:number, dz:number) {
  const pos = geom.getAttribute('position') as THREE.BufferAttribute
  const arr = pos.array as Float32Array
  for(let i=0;i<arr.length;i+=3) { arr[i]+=dx; arr[i+2]+=dz }
}

function inFrustum(frustum:THREE.Frustum, pt:THREE.Vector3, radius:number) {
  const planes = frustum.planes
  for(let i=0;i<6;i++) if(planes[i].distanceToPoint(pt)<-radius) return false
  return true
}

export interface BatchAllocationDiagnostic {
  reason: 'oversized' | 'allocation-failed'
  tiles: string[]
  chunks: number
  totalVerts: number
  totalIdx: number
  estimatedBytes: number
  requestedBytes?: number
  deviceMemory?: number | null
  dpr?: number | null
  downgraded?: boolean
  droppedTiles?: number
  file?: string
}

export type BatchErrorReporter = (diag: BatchAllocationDiagnostic, error?: unknown) => void

let batchErrorReporter: BatchErrorReporter | null = null

export function setBatchErrorReporter(reporter: BatchErrorReporter | null): void {
  batchErrorReporter = reporter
}

const CPU_READ_ATTRS = new Set(['position','normal','aSurface'])

// three reads `array` only for a new upload (the version never changes here) and to pick the GL type, which it caches.
function releaseArray(this:THREE.BufferAttribute) {
  const empty = this.array.constructor as new (length:number) => THREE.TypedArray
  this.array = new empty(0)
}

class StaticLayerBatch {
  mesh:THREE.Mesh
  private geom = new THREE.BufferGeometry()
  private slices:IndexedSlice[] = []
  private idxArray = new Uint32Array(0)
  private idxAttr:THREE.BufferAttribute|null = null
  private lastMask = ''

  constructor(material:THREE.Material, private attrDefs:{name:string; size:number; ctor:'f32'|'u8'}[], layer=0) {
    this.geom.boundingSphere = WORLD_SPHERE
    this.mesh = freezeStatic(new THREE.Mesh(this.geom,material))
    this.mesh.userData.sourceTile=(vertex:number)=>{for(let index=this.slices.length-1;index>=0;index--)if(this.slices[index].vertexStart<=vertex)return this.slices[index].tile}
    this.mesh.userData.tileSlices=()=>this.slices
    this.mesh.frustumCulled = false
    this.mesh.visible = false
    if(layer) this.mesh.layers.set(layer)
  }

  rebuild(entries:{tile:Tile; geom:THREE.BufferGeometry}[], focus?:{x:number; z:number}) {
    this.lastMask = ''
    this.geom.dispose()
    this.geom = new THREE.BufferGeometry()
    this.geom.boundingSphere = WORLD_SPHERE
    this.mesh.geometry = this.geom
    this.idxAttr = null
    const MAX_BATCH_VERTS = 4_000_000
    const MAX_BATCH_INDICES = 16_000_000
    const MAX_BATCH_BYTES = 128 * 1024 * 1024
    const bytesPerVert = this.attrDefs.reduce((sum, def) => sum + def.size * (def.ctor === 'u8' ? 1 : 4), 0)
    const validEntries:{tile:Tile; geom:THREE.BufferGeometry}[] = []
    let totalVerts = 0, totalIdx = 0
    for(const entry of entries) {
      const posAttr = entry.geom.getAttribute('position')
      if(!posAttr) continue
      const vCount = posAttr.count
      const iCount = entry.geom.index ? entry.geom.index.count : vCount
      if(!Number.isInteger(vCount) || vCount <= 0 || !Number.isInteger(iCount) || iCount <= 0) continue
      let attrsValid = true
      for(const def of this.attrDefs) {
        const attr = entry.geom.getAttribute(def.name)
        if(!attr || attr.array.length < vCount * def.size) { attrsValid = false; break }
      }
      if(!attrsValid) continue
      const nextVerts = totalVerts + vCount
      const nextIdx = totalIdx + iCount
      const estimatedBytes = nextVerts * bytesPerVert + nextIdx * 4
      if(nextVerts > MAX_BATCH_VERTS || nextIdx > MAX_BATCH_INDICES || estimatedBytes > MAX_BATCH_BYTES) {
        const mem = readMemoryDiagnostics(estimatedBytes)
        const diag: BatchAllocationDiagnostic = {
          reason: 'oversized',
          tiles: [`${entry.tile.x},${entry.tile.z}`],
          chunks: entries.length,
          totalVerts: nextVerts,
          totalIdx: nextIdx,
          estimatedBytes,
          requestedBytes: mem.requestedBytes,
          deviceMemory: mem.deviceMemory,
          dpr: mem.dpr,
          file: entry.tile.file,
        }
        console.warn('[batch] skipping oversized tile during rebuild', {
          tile: [entry.tile.x, entry.tile.z],
          file: entry.tile.file,
          chunks: entries.length,
          vCount,
          iCount,
          nextVerts,
          estimatedBytes,
        })
        try { batchErrorReporter?.(diag, new RangeError(`Batch geometry limit exceeded (${estimatedBytes} B)`)) } catch {}
        continue
      }
      validEntries.push(entry)
      totalVerts = nextVerts
      totalIdx = nextIdx
    }
    if(!totalVerts || !validEntries.length) {
      this.slices = []
      this.mesh.visible = false
      this.geom.setDrawRange(0,0)
      return
    }

    const sortedByFocus = () => {
      if (!focus || !Number.isFinite(focus.x) || !Number.isFinite(focus.z)) return validEntries
      return [...validEntries].sort(
        (a, b) =>
          Math.hypot(a.tile.x + 128 - focus.x, a.tile.z + 128 - focus.z) -
          Math.hypot(b.tile.x + 128 - focus.x, b.tile.z + 128 - focus.z),
      )
    }

    const tryAllocate = (subset: {tile:Tile; geom:THREE.BufferGeometry}[]) => {
      let verts = 0, idxs = 0
      for (const e of subset) {
        const vc = e.geom.getAttribute('position').count
        verts += vc
        idxs += e.geom.index ? e.geom.index.count : vc
      }
      this.geom.dispose()
      this.geom = new THREE.BufferGeometry()
      this.geom.boundingSphere = WORLD_SPHERE
      this.mesh.geometry = this.geom
      // A single tile can bind its source buffers directly. Rebuilding a
      // neighbouring bucket must never translate or mutate those buffers.
      for(const def of this.attrDefs) {
        if(subset.length===1){
          this.geom.setAttribute(def.name,subset[0].geom.getAttribute(def.name))
          continue
        }
        const merged = def.ctor==='u8' ? new Uint8Array(verts*def.size) : new Float32Array(verts*def.size)
        let offset = 0
        for(const {geom} of subset) {
          const vCount = geom.getAttribute('position').count
          const src = geom.getAttribute(def.name).array as Float32Array|Uint8Array
          const len = vCount * def.size
          merged.set(src.length === len ? src : src.subarray(0, len), offset)
          offset += len
        }
        const attribute = new THREE.BufferAttribute(merged,def.size)
        // Merged copy of data the tiles still hold. Once on the GPU nothing reads it, except the attributes
        // raycasts and drawn-ground.ts look at; restore() rebuilds it after a lost context (IDOK-481).
        if(!CPU_READ_ATTRS.has(def.name)) attribute.onUpload(releaseArray)
        this.geom.setAttribute(def.name,attribute)
      }

      let vertexStart=0
      this.slices=subset.map(({tile,geom})=>{
        const vertices=geom.getAttribute('position').count
        const count=geom.index?.count??vertices
        const slice={tile,vertexStart,count,indices:geom.index?.array??null,farCount:geom.userData.farIndexCount??count}
        vertexStart+=vertices
        return slice
      })
      if(idxs>this.idxArray.length) this.idxArray = new Uint32Array(Math.max(idxs,1024))
      this.idxAttr = new THREE.BufferAttribute(this.idxArray,1)
      this.idxAttr.setUsage(THREE.DynamicDrawUsage)
      this.geom.setIndex(this.idxAttr)
      this.geom.setDrawRange(0,0)
    }

    try {
      tryAllocate(validEntries)
    } catch (firstError) {
      const estimatedBytes = totalVerts * bytesPerVert + totalIdx * 4
      const mem = readMemoryDiagnostics(estimatedBytes)
      let downgraded = false
      let droppedTiles = 0
      let finalError: unknown = firstError
      if (isAllocationError(firstError) && validEntries.length > 1) {
        const ordered = sortedByFocus()
        let keepCount = Math.max(1, Math.floor(ordered.length / 2))
        while (keepCount >= 1) {
          try {
            tryAllocate(ordered.slice(0, keepCount))
            downgraded = true
            droppedTiles = ordered.length - keepCount
            break
          } catch (retryError) {
            finalError = retryError
            if (!isAllocationError(retryError) || keepCount === 1) break
            keepCount = Math.max(1, Math.floor(keepCount / 2))
          }
        }
      }
      const diag: BatchAllocationDiagnostic = {
        reason: 'allocation-failed',
        tiles: validEntries.map(e => `${e.tile.x},${e.tile.z}`),
        chunks: entries.length,
        totalVerts,
        totalIdx,
        estimatedBytes,
        requestedBytes: mem.requestedBytes,
        deviceMemory: mem.deviceMemory,
        dpr: mem.dpr,
        downgraded,
        ...(droppedTiles > 0 ? { droppedTiles } : {}),
      }
      console.warn('[batch] buffer allocation failed; ' + (downgraded ? `retained nearest ${validEntries.length - droppedTiles}/${validEntries.length} tiles` : 'skipping bucket layer'), diag, finalError)
      try { batchErrorReporter?.(diag, finalError) } catch {}
      if (!downgraded) {
        this.geom.dispose()
        this.geom = new THREE.BufferGeometry()
        this.geom.boundingSphere = WORLD_SPHERE
        this.mesh.geometry = this.geom
        this.slices = []
        this.idxAttr = null
        this.mesh.visible = false
        this.geom.setDrawRange(0,0)
      }
    }
  }

  cull(visibleTiles:Set<Tile>, farTiles?:Set<Tile>) {
    if(!this.slices.length||!this.idxAttr) { this.mesh.visible = false; return }
    let mask = ''
    for(let i=0;i<this.slices.length;i++) mask += visibleTiles.has(this.slices[i].tile) ? (farTiles?.has(this.slices[i].tile)?'2':'1') : '0'
    if(mask===this.lastMask) return
    this.lastMask = mask
    let cursor = 0
    for(const slice of this.slices) {
      if(!visibleTiles.has(slice.tile)) continue
      const count=farTiles?.has(slice.tile)?slice.farCount:slice.count
      const indices=slice.indices
      if(indices && !slice.vertexStart){
        this.idxArray.set(indices.subarray(0,count),cursor)
      }else{
        for(let i=0;i<count;i++)this.idxArray[cursor+i]=slice.vertexStart+(indices?indices[i]:i)
      }
      cursor+=count
    }
    this.idxAttr.clearUpdateRanges()
    if(cursor>0) this.idxAttr.addUpdateRange(0,cursor)
    this.idxAttr.needsUpdate = true
    this.geom.setDrawRange(0,cursor)
    this.mesh.visible = cursor>0
  }
}

type AttrDef = {name:string;size:number;ctor:'f32'|'u8'}

const BUILDING_ATTRS:AttrDef[] = [
  {name:'position',size:3,ctor:'f32'},
  {name:'normal',size:3,ctor:'f32'},
  {name:'color',size:3,ctor:'f32'},
  {name:'aFloor',size:1,ctor:'f32'},
  {name:'aFacade',size:1,ctor:'f32'},
  {name:'aKind',size:1,ctor:'u8'},
  {name:'aRoof',size:1,ctor:'u8'},
]
const WATER_ATTRS:AttrDef[] = [{name:'position',size:3,ctor:'f32'}]
const BRIDGE_ATTRS:AttrDef[] = [
  {name:'position',size:3,ctor:'f32'},
  {name:'normal',size:3,ctor:'f32'},
  {name:'color',size:3,ctor:'f32'},
  {name:'aEdge',size:1,ctor:'f32'},
]
const STREET_ATTRS:AttrDef[] = [
  {name:'aSurface',size:1,ctor:'u8'},
  {name:'aAlong',size:1,ctor:'f32'},
  {name:'position',size:3,ctor:'f32'},
  {name:'normal',size:3,ctor:'f32'},
  {name:'color',size:3,ctor:'f32'},
]
const FENCE_ATTRS:AttrDef[] = [
  {name:'aAlong',size:1,ctor:'f32'},
  {name:'position',size:3,ctor:'f32'},
  {name:'normal',size:3,ctor:'f32'},
  {name:'color',size:3,ctor:'f32'},
]

// A bucket owns the merged geometry of a small group of tiles. Adding or dropping one tile only
// rebuilds its own bucket, so the cost stops scaling with how far the player has already walked.
// ?nobatch=1 collapses this to a single bucket for ablation runs.
// Default 3 tiles per side keeps the usual 480 m view inside two or three buckets, so the extra
// draw calls stay in single digits while a rebuild still only touches ~9 tiles instead of every
// tile the player has ever visited. ?buckets=N retunes the split, ?nobatch=1 collapses it to one
// bucket, so the draw-call / rebuild trade-off can be measured instead of guessed.

function bucketKey(tile:Tile) {
  const span = flags.noBatch ? Number.POSITIVE_INFINITY : 256 * flags.bucketTiles
  return `${Math.floor(tile.x/span)}:${Math.floor(tile.z/span)}`
}

class Bucket {
  readonly buildings:StaticLayerBatch
  readonly water:StaticLayerBatch
  readonly bridges:StaticLayerBatch
  readonly streets:StaticLayerBatch
  fences:StaticLayerBatch|null = null
  readonly items = new Map<Tile,TileBatchInput>()
  dirty = false

  constructor(private scene:THREE.Scene) {
    this.buildings = new StaticLayerBatch(buildingMaterial,BUILDING_ATTRS)
    this.water = new StaticLayerBatch(waterMaterial,WATER_ATTRS,WATER_LAYER)
    this.bridges = new StaticLayerBatch(bridgeMaterial,BRIDGE_ATTRS)
    this.streets = new StaticLayerBatch(streetSurfaceMat,STREET_ATTRS)
    scene.add(this.buildings.mesh,this.water.mesh,this.bridges.mesh,this.streets.mesh)
  }

  staticMeshes(){return [this.buildings.mesh,this.bridges.mesh]}

  rebuild(focus?:{x:number; z:number}) {
    this.dirty = false
    const wallList:{tile:Tile; geom:THREE.BufferGeometry}[] = []
    const waterList:{tile:Tile; geom:THREE.BufferGeometry}[] = []
    const bridgeList:{tile:Tile; geom:THREE.BufferGeometry}[] = []
    const streetList:{tile:Tile; geom:THREE.BufferGeometry}[] = []
    const fenceList:{tile:Tile; geom:THREE.BufferGeometry}[] = []
    for(const [tile, item] of this.items) {
      if(item.walls) wallList.push({tile, geom:item.walls})
      if(item.pond?.length) {
        const geometry = new THREE.BufferGeometry()
        geometry.setAttribute('position',new THREE.BufferAttribute(item.pond,3))
        waterList.push({tile, geom:geometry})
      }
      if(item.bridge) bridgeList.push({tile, geom:item.bridge})
      if(item.streetSurface) streetList.push({tile, geom:item.streetSurface})
      if(item.streetLining) streetList.push({tile, geom:item.streetLining})
      if(item.streetFence) fenceList.push({tile, geom:item.streetFence})
    }
    this.buildings.rebuild(wallList, focus)
    this.water.rebuild(waterList, focus)
    this.bridges.rebuild(bridgeList, focus)
    this.streets.rebuild(streetList, focus)
    if(fenceList.length){
      if(!this.fences){
        this.fences = new StaticLayerBatch(streetFenceMat,FENCE_ATTRS)
        this.scene.add(this.fences.mesh)
      }
      this.fences.rebuild(fenceList, focus)
    }else if(this.fences){
      this.scene.remove(this.fences.mesh)
      this.fences.mesh.geometry.dispose()
      this.fences = null
    }
  }

  cull(visible:Set<Tile>, far:Set<Tile>, visibleStreets:Set<Tile>) {
    this.buildings.cull(visible,far)
    this.water.cull(visible)
    this.bridges.cull(visible)
    this.streets.cull(visibleStreets)
    this.fences?.cull(visibleStreets)
  }

  dispose() {
    for(const mesh of [this.buildings.mesh,this.water.mesh,this.bridges.mesh,this.streets.mesh,...(this.fences?[this.fences.mesh]:[])]) {
      this.scene.remove(mesh)
      mesh.geometry.dispose()
    }
    this.fences = null
  }
}

export class ChunkBatcher {
  feedbackMeshes(){return [...this.buckets.values()].flatMap(bucket=>bucket.staticMeshes())}
  private items = new Map<Tile,TileBatchInput>()
  private lastFocus = new THREE.Vector3(Infinity,Infinity,Infinity)
  private lastPos = new THREE.Vector3(Infinity,Infinity,Infinity)
  private lastQuat = new THREE.Quaternion()
  private lastMirror = NaN
  private lastHorizon = NaN
  private lastBuildingLod = NaN
  private lastStreetRadius = NaN
  private frustum = new THREE.Frustum()
  private projScreen = new THREE.Matrix4()
  private pt = new THREE.Vector3()

  private buckets = new Map<string,Bucket>()

  private furniture:THREE.InstancedMesh|null = null
  private parked:THREE.InstancedMesh|null = null
  private takenBikes=new Set<string>()

  nearestBike(x:number,z:number,footY:number|undefined,reach:number):ParkedBike|null {
    let nearest:ParkedBike|null=null, best=reach*reach
    for(const {tile,parked} of this.items.values()){
      if(x<tile.x-reach||x>tile.x+256+reach||z<tile.z-reach||z>tile.z+256+reach)continue
      for(let offset=0;offset<parked.length;offset+=16){
        const east=parked[offset+12],height=parked[offset+13],south=parked[offset+14]
        const distance=(east-x)**2+(south-z)**2
        if(distance>=best||footY!==undefined&&Math.abs(footY-height)>1.5)continue
        const id=`${tile.x}:${tile.z}:${offset/16}`
        if(this.takenBikes.has(id)||vehicleForbiddenAt(east,south)||isTianyuanExcludedParkedBike(east,south)||isWangchengDrinksExcludedParkedBike(east,south)||busShelterClearsParked(parked,offset/16))continue
        nearest={id,x:east,y:height,z:south,yaw:Math.atan2(parked[offset+8],parked[offset+10])};best=distance
      }
    }
    return nearest
  }

  /** IDOK-653: every parked bike within `reach` of x/z, from source data (the rendered set stops 30 m from the camera). */
  bikesWithin(x:number,z:number,reach:number):{id:string;x:number;y:number;z:number}[] {
    const out:{id:string;x:number;y:number;z:number}[]=[]
    for(const {tile,parked} of this.items.values()){
      if(x<tile.x-reach||x>tile.x+256+reach||z<tile.z-reach||z>tile.z+256+reach)continue
      for(let offset=0;offset<parked.length;offset+=16){
        const east=parked[offset+12],south=parked[offset+14]
        if((east-x)**2+(south-z)**2>reach*reach)continue
        const id=`${tile.x}:${tile.z}:${offset/16}`
        if(this.takenBikes.has(id)||vehicleForbiddenAt(east,south)||isTianyuanExcludedParkedBike(east,south)||isWangchengDrinksExcludedParkedBike(east,south)||busShelterClearsParked(parked,offset/16))continue
        out.push({id,x:east,y:parked[offset+13],z:south})
      }
    }
    return out
  }

  takeBike(id:string){
    if(this.takenBikes.has(id))return false
    const [east,south,index]=id.split(':').map(Number)
    if(!Number.isInteger(index)||index<0||id!==`${east}:${south}:${index}`)return false
    for(const {tile,parked} of this.items.values()){
      if(tile.x!==east||tile.z!==south||index>=parked.length/16)continue
      if(vehicleForbiddenAt(parked[16*index+12],parked[16*index+14])||isTianyuanExcludedParkedBike(parked[16*index+12],parked[16*index+14])||isWangchengDrinksExcludedParkedBike(parked[16*index+12],parked[16*index+14])||busShelterClearsParked(parked,index))return false
      this.takenBikes.add(id);this.furnitureStale=true;return true
    }
    return false
  }

  returnBike(id:string){if(this.takenBikes.delete(id))this.furnitureStale=true}
  private lastFurnitureMask = ''
  private furnitureStale = false
  private lastFurniturePos = new THREE.Vector3(Infinity,Infinity,Infinity)

  private tunnelDirty=false
  private tunnelLining=new StaticLayerBatch(tunnelLiningMaterial,[
    {name:'position',size:3,ctor:'f32'},{name:'normal',size:3,ctor:'f32'},{name:'color',size:3,ctor:'f32'},
  ])
  private tunnelLights=new StaticLayerBatch(tunnelLightMaterial,[
    {name:'position',size:3,ctor:'f32'},{name:'color',size:3,ctor:'f32'},
  ])

  constructor(private scene:THREE.Scene) {
    scene.add(this.tunnelLining.mesh,this.tunnelLights.mesh)
    onCityUpgradeShard(() => this.invalidateFurniture())
    onCityUpgradeToggle(() => this.invalidateFurniture())
    // IDOK-399 5c: a row of e-bikes with one inside a bus shelter's footprint is neither drawn nor rideable (indices, hence ids, unchanged).
    onBusShelterClearance(() => this.invalidateFurniture())
  }

  add(input:TileBatchInput) {
    const {tile} = input
    for(const geom of [input.tunnelLining,input.galleryLining,input.tunnelLights])if(geom){
      shiftPositions(geom,tile.x,tile.z);this.tunnelDirty=true
    }
    if(input.walls) shiftPositions(input.walls,tile.x,tile.z)
    if(input.bridge) shiftPositions(input.bridge,tile.x,tile.z)
    if(input.streetSurface) shiftPositions(input.streetSurface,tile.x,tile.z)
    if(input.streetLining) shiftPositions(input.streetLining,tile.x,tile.z)
    if(input.streetFence) shiftPositions(input.streetFence,tile.x,tile.z)
    for(const mats of [input.furnitureMatrices,input.parked])for(let i=0;i<mats.length;i+=16) { mats[i+12]+=tile.x; mats[i+14]+=tile.z }
    addLamps(tile,input.furnitureMatrices)
    input.parked = filterExcludedParkedBikes(input.parked)
    this.items.set(tile,input)
    const key = bucketKey(tile)
    let bucket = this.buckets.get(key)
    if(!bucket) { bucket = new Bucket(this.scene); this.buckets.set(key,bucket) }
    bucket.items.set(tile,input)
    bucket.dirty = true
  }

  replaceWalls(tile:Tile, nextWalls:THREE.BufferGeometry|null, nextMaxY?:number) {
    const item = this.items.get(tile)
    if(!item) return
    const prev = item.walls
    if(nextWalls) shiftPositions(nextWalls, tile.x, tile.z)
    item.walls = nextWalls
    if(nextMaxY !== undefined) item.maxY = nextMaxY
    prev?.dispose()
    const bucket = this.buckets.get(bucketKey(tile))
    if(bucket) bucket.dirty = true
    this.furnitureStale = true
    this.lastFocus.set(Infinity, Infinity, Infinity)
  }

  /** After a restored WebGL context: merged arrays were released, so merge them again from the tiles. */
  restore() {
    for(const bucket of this.buckets.values()) bucket.dirty = true
    this.tunnelDirty = true
    this.invalidateFurniture()
  }

  invalidateFurniture() {
    this.furnitureStale = true
    this.lastFocus.set(Infinity, Infinity, Infinity)
  }

  remove(tile:Tile) {
    const item=this.items.get(tile)
    if(item?.tunnelLining||item?.galleryLining||item?.tunnelLights)this.tunnelDirty=true
    if(!this.items.delete(tile)) return
    removeLamps(tile)
    const key = bucketKey(tile)
    const bucket = this.buckets.get(key)
    if(!bucket) return
    bucket.items.delete(tile)
    if(bucket.items.size) { bucket.dirty = true; return }
    bucket.dispose()
    this.buckets.delete(key)
    // The emptied bucket's street furniture lives in the shared instance meshes, so the selection
    // has to be redone even if the camera never moves again.
    this.furnitureStale = true
  }

  private anyDirty() {
    if(this.tunnelDirty)return true
    for(const bucket of this.buckets.values()) if(bucket.dirty) return true
    return false
  }

  private rebuildDirty(focus?:{x:number; z:number}) {
    if(this.tunnelDirty){
      const items=[...this.items.values()]
      this.tunnelLining.rebuild(items.flatMap(({tile,tunnelLining,galleryLining})=>
        [tunnelLining,galleryLining].flatMap(geom=>geom?[{tile,geom}]:[])), focus)
      this.tunnelLights.rebuild(items.flatMap(({tile,tunnelLights:geom})=>geom?[{tile,geom}]:[]), focus)
      this.tunnelDirty=false
    }
    let rebuilt = false
    for(const bucket of this.buckets.values()) if(bucket.dirty) { bucket.rebuild(focus); rebuilt = true }
    // Only a geometry rebuild invalidates the furniture selection; a pure camera turn must not
    // re-run the selection loop and re-upload the instance buffers.
    if(rebuilt) this.lastFurnitureMask = ''
    return rebuilt
  }

  update(focus:THREE.Vector3, camera:THREE.PerspectiveCamera, mirrorLevel=148, range?:{cullHorizon?:number; buildingFarLod?:number; streetRadius?:number}) {
    updateLampPools(camera.position.x,camera.position.z)
    const cullHorizon = range?.cullHorizon ?? look.fogHorizonTo
    const buildingFarLod = range?.buildingFarLod ?? 280
    const streetRadius = range?.streetRadius ?? 300
    if(!this.items.size) {
      this.rebuildDirty(focus)
      if(this.furniture) this.furniture.visible = false
      if(this.parked) this.parked.visible=false
      return
    }
    const moved = focus.distanceToSquared(this.lastFocus)>=4 ||
      camera.position.distanceToSquared(this.lastPos)>=4 ||
      this.lastQuat.angleTo(camera.quaternion)>=.012 ||
      cullHorizon!==this.lastHorizon ||
      buildingFarLod!==this.lastBuildingLod ||
      streetRadius!==this.lastStreetRadius ||
      !(mirrorLevel===this.lastMirror || (Number.isFinite(mirrorLevel) && Number.isFinite(this.lastMirror) && Math.abs(mirrorLevel-this.lastMirror)<.5))
    if(!moved && !this.anyDirty() && !this.furnitureStale) return

    this.rebuildDirty(focus)
    this.lastFocus.copy(focus); this.lastPos.copy(camera.position); this.lastQuat.copy(camera.quaternion); this.lastMirror = mirrorLevel
    this.lastHorizon = cullHorizon; this.lastBuildingLod = buildingFarLod; this.lastStreetRadius = streetRadius
    camera.updateMatrixWorld()
    this.frustum.setFromProjectionMatrix(this.projScreen.multiplyMatrices(camera.projectionMatrix,camera.matrixWorldInverse))
    const mirrorOn = Number.isFinite(mirrorLevel) && camera.position.y>=mirrorLevel+.2 && camera.position.y<=4000

    const visibleChunks = new Set<Tile>()
    const farBuildings = new Set<Tile>()
    const visibleStreets = new Set<Tile>()
    let furnMask = ''

    for(const [tile, item] of this.items) {
      const cx = tile.x+128, cz = tile.z+128
      const cy = (item.minY+item.maxY)*.5
      const halfH = Math.max(20,(item.maxY-item.minY)*.5+35)
      // Bounding sphere of a 256×256 tile prism: sqrt(128^2 + 128^2 + halfH^2).
      const radius = Math.hypot(181.02,halfH)
      this.pt.set(cx,cy,cz)
      if(this.pt.distanceTo(camera.position)-radius>cullHorizon){furnMask+='0';continue}
      let vis = inFrustum(this.frustum,this.pt,radius)
      if(!vis && mirrorOn && cy+radius>=mirrorLevel) {
        this.pt.set(cx,2*mirrorLevel-cy,cz)
        vis = inFrustum(this.frustum,this.pt,radius)
      }
      if(vis) {
        visibleChunks.add(tile)
        if(this.pt.set(cx,cy,cz).distanceTo(camera.position)-radius>buildingFarLod)farBuildings.add(tile)
        const nearStreet = Math.hypot(
          Math.max(0,Math.abs(focus.x-cx)-128),
          Math.max(0,Math.abs(focus.z-cz)-128),
          focus.y-item.midY,
        )<=streetRadius
        if(nearStreet) {
          visibleStreets.add(tile)
          furnMask += '1'
          continue
        }
      }
      furnMask += '0'
    }

    for(const bucket of this.buckets.values()) bucket.cull(visibleChunks,farBuildings,visibleStreets)
    this.tunnelLining.cull(visibleChunks)
    this.tunnelLights.cull(visibleStreets)

    if(this.furnitureStale || furnMask!==this.lastFurnitureMask || camera.position.distanceToSquared(this.lastFurniturePos)>=4) {
      this.furnitureStale = false
      this.lastFurnitureMask = furnMask
      this.lastFurniturePos.copy(camera.position)
      const near=(matrices:Float32Array,index:number,radius=30)=>{
        const offset=index*16,position=camera.position
        return (matrices[offset+12]-position.x)**2+(matrices[offset+13]-position.y)**2+(matrices[offset+14]-position.z)**2<=radius**2
      }
      const hideOldShops = isCityUpgradeEnabled()
      const selections=Array.from(visibleStreets,tile=>{
        const item=this.items.get(tile)!, bikes:number[]=[],boxes:number[]=[]
        const position=camera.position
        const tileDistance=Math.max(tile.x-position.x,position.x-tile.x-256,tile.z-position.z,position.z-tile.z-256)
        const tileUpgraded=hideOldShops && hasShardForTile(tile.x,tile.z)
        if(tileDistance<=122){
          for(let index=0;index<item.railLodCount;index++){
            if(hideOldShops && isCityUpgradeExcludedShopBox(item.furnitureMatrices,index,tileUpgraded))continue
            if(near(item.furnitureMatrices,index,120))boxes.push(index)
          }
        }
        if(tileDistance<=32){
          for(let index=0;index<item.parked.length/16;index++)if(near(item.parked,index)&&(!this.takenBikes.size||!this.takenBikes.has(`${tile.x}:${tile.z}:${index}`))&&!busShelterClearsParked(item.parked,index))bikes.push(index)
          for(let index=item.railLodCount;index<(item.sleeperStart??item.detailCount);index++){
            if(hideOldShops && isCityUpgradeExcludedShopBox(item.furnitureMatrices,index,tileUpgraded))continue
            if(near(item.furnitureMatrices,index))boxes.push(index)
          }
        }
        if(tileDistance<=62 && item.sleeperStart!==undefined){
          for(let index=item.sleeperStart;index<item.detailCount;index++)if(near(item.furnitureMatrices,index,60))boxes.push(index)
        }
        return {item,bikes,boxes}
      })
      const count=selections.reduce((total,{bikes})=>total+bikes.length,0)
      if(count && (!this.parked || this.parked.instanceMatrix.count<count)){
        if(this.parked){this.scene.remove(this.parked);this.parked.dispose()}
        const bike=vehicleModel('bike',1)
        this.parked=new THREE.InstancedMesh(bike.geometry,bike.material,2**Math.ceil(Math.log2(count)))
        // IDOK-653: 停放的共享单车/电动车是 InstancedMesh，没有逐车节点；给个名字让遥控画面
        // 能从 instanceMatrix 里读出世界坐标，作为可挂载目标。
        this.parked.name='G2 parked bikes'
        this.parked.instanceColor=new THREE.InstancedBufferAttribute(new Float32Array(this.parked.instanceMatrix.count*3),3)
        const shared=new THREE.Color(look.streets.sharedBike),privateBike=new THREE.Color(0xffffff)
        for(let index=0;index<this.parked.instanceMatrix.count;index++)this.parked.setColorAt(index,Math.floor(index/3)%3===0?shared:privateBike)
        this.parked.frustumCulled=false;this.scene.add(freezeStatic(this.parked))
      }
      if(this.parked){
        this.parked.visible=!!count;this.parked.count=count;let offset=0
        for(const {item,bikes} of selections)for(const index of bikes){this.parked.instanceMatrix.array.set(item.parked.subarray(index*16,index*16+16),offset);offset+=16}
        this.parked.instanceMatrix.clearUpdateRanges();this.parked.instanceMatrix.addUpdateRange(0,offset)
        this.parked.instanceMatrix.needsUpdate=true
      }
      const boxCount=selections.reduce((total,{item,boxes})=>total+item.furnitureMatrices.length/16-item.detailCount+boxes.length,0)
      if(!boxCount) {
        if(this.furniture) this.furniture.visible = false
        return
      }
      if(!this.furniture || this.furniture.instanceMatrix.count<boxCount) {
        if(this.furniture) { this.scene.remove(this.furniture); this.furniture.dispose() }
        const cap = Math.max(64,2**Math.ceil(Math.log2(boxCount)))
        this.furniture = new THREE.InstancedMesh(streetFurnitureGeo,streetFurnitureMat,cap)
        this.furniture.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(cap*3),3)
        this.furniture.frustumCulled = false
        this.scene.add(freezeStatic(this.furniture))
      }
      const matArr = this.furniture.instanceMatrix.array as Float32Array
      const colArr = this.furniture.instanceColor!.array as Float32Array
      let mCursor = 0, cCursor = 0
      for(const {item,boxes} of selections) {
        for(const index of boxes){
          matArr.set(item.furnitureMatrices.subarray(index*16,index*16+16),mCursor);mCursor+=16
          colArr.set(item.furnitureColors.subarray(index*3,index*3+3),cCursor);cCursor+=3
        }
        const matrices=item.furnitureMatrices.subarray(item.detailCount*16),colors=item.furnitureColors.subarray(item.detailCount*3)
        matArr.set(matrices,mCursor);mCursor+=matrices.length
        colArr.set(colors,cCursor);cCursor+=colors.length
      }
      this.furniture.count = boxCount
      this.furniture.visible = true
      this.furniture.instanceMatrix.clearUpdateRanges()
      this.furniture.instanceMatrix.addUpdateRange(0,mCursor)
      this.furniture.instanceMatrix.needsUpdate = true
      this.furniture.instanceColor!.clearUpdateRanges()
      this.furniture.instanceColor!.addUpdateRange(0,cCursor)
      this.furniture.instanceColor!.needsUpdate = true
    }
  }
}
