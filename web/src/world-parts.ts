import {fetchValidatedAsset} from './lib/rapier-wasm'
import type {Tunnel} from './station-tunnels'
import type {StationPavingStyle} from './street-worker'

// IDOK-627: scripts/split-manifest.mjs moves the bulky per-tile records out of manifest.json. A tile that has some carries
// {part} in its stationPaving slot; a manifest that was never split (development, older deployments) has no marker.
export interface PartMarker {part?:string; tunnels?:1}
type TunnelPart=Pick<Tunnel,'joints'|'footprint'|'wallTop'|'stations'|'crossingFloor'>
interface TilePart {stationPaving?:StationPavingStyle; roadbeds?:number[]; tunnels?:Record<string,TunnelPart>}

let tunnels:Tunnel[]=[]
export function registerPartTunnels(list:Tunnel[]){tunnels=list}

const loads=new Map<string,Promise<TilePart>>()
async function read(name:string):Promise<TilePart>{
  const data=await fetchValidatedAsset(`./world/parts/${name}`,{retries:2,retryDelayMs:350})
  const head=new Uint8Array(data,0,2)
  // A proxy may already have undone the gzip.
  if(head[0]!==0x1f||head[1]!==0x8b)return JSON.parse(new TextDecoder().decode(data))
  return new Response(new Blob([data]).stream().pipeThrough(new DecompressionStream('gzip'))).json()
}
/** Part names carry a content hash: a session older than the last world release looks its tile's current name up.
 *  no-store also skips the service worker's copy of the manifest, which may be the old one. */
async function currentName(name:string){
  const response=await fetch('./world/manifest.json',{cache:'no-store'})
  if(!response.ok)return
  const file=name.split('.')[0]+'.glc'
  const manifest=await response.json() as {chunks:{file:string;stationPaving?:PartMarker}[]}
  const next=manifest.chunks.find(tile=>tile.file===file)?.stationPaving?.part
  return next===name?undefined:next
}
async function load(name:string){
  const part=await read(name).catch(async error=>{
    const next=await currentName(name).catch(()=>undefined)
    if(!next)throw error
    return read(next)
  })
  for(const tunnel of tunnels){
    const data=tunnel.part!==undefined&&part.tunnels?.[tunnel.part]
    if(data){Object.assign(tunnel,data);delete tunnel.part}
  }
  return part
}
/** Loads a tile's part and completes the tunnels it touches. Rejects on failure, so the caller's tile is retried. */
export function tilePart(marker:PartMarker|undefined){
  const name=marker?.part
  if(!name)return Promise.resolve(undefined)
  let job=loads.get(name)
  if(!job){
    job=load(name)
    loads.set(name,job)
    job.catch(()=>loads.delete(name))
  }
  return job
}
