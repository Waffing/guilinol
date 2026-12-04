// IDOK-627: the bake keeps every tunnel mitre and station-paving record inline in manifest.json (24 MB). Only tiles next
// to them need them, so the built site ships them as world/parts/<tile>.<hash>.json.gz, read by web/src/world-parts.ts.
// Runs on the build output only: public/world keeps the complete manifest for the pipeline and the audits.
import {createHash} from 'node:crypto'
import {existsSync,mkdirSync,readdirSync,readFileSync,rmSync,writeFileSync} from 'node:fs'
import {join,relative} from 'node:path'
import {pathToFileURL} from 'node:url'
import {gzipSync} from 'node:zlib'

export const tunnelFields=['stations','joints','footprint','wallTop','crossingFloor']
const tileFields=['stationPaving','roadbeds']

/** Same reach as nearbyTunnels() in station-tunnels.ts, so a hydrated tile can answer every query inside it. */
export function tunnelTiles({portals:[a,b],halfWidth}){
  const pad=halfWidth+32,keys=[]
  for(let i=Math.floor((Math.min(a[0],b[0])-pad)/256);i<=Math.floor((Math.max(a[0],b[0])+pad)/256);i++)
    for(let j=Math.floor((Math.min(a[2],b[2])-pad)/256);j<=Math.floor((Math.max(a[2],b[2])+pad)/256);j++)keys.push(i*256+','+j*256)
  return keys
}

export function splitManifest(full){
  const manifest=structuredClone(full),near=new Map(),used=new Map()
  for(const tunnel of manifest.tunnels??[]){
    const base=[tunnel.way,...tunnel.nodes??[]].join(':'),copy=used.get(base)??0
    used.set(base,copy+1)
    const id=copy?base+'#'+copy:base,data={}
    for(const field of tunnelFields)if(tunnel[field]!==undefined){data[field]=tunnel[field];delete tunnel[field]}
    tunnel.part=id
    // Cached bundles from before the split read stations without checking; portal to portal keeps them running.
    tunnel.stations=[[0,tunnel.portals[0][1]],[tunnel.length,tunnel.portals[1][1]]]
    for(const key of tunnelTiles(tunnel)){
      if(!near.has(key))near.set(key,{})
      near.get(key)[id]=data
    }
  }
  const parts=new Map()
  for(const tile of manifest.chunks){
    const tunnels=near.get(tile.x+','+tile.z),part={}
    if(tunnels)part.tunnels=tunnels
    for(const field of tileFields)if(tile[field]!==undefined){part[field]=tile[field];delete tile[field]}
    if(!Object.keys(part).length)continue
    const body=gzipSync(JSON.stringify(part),{level:9})
    const name=`${tile.file.replace(/\.glc$/,'')}.${createHash('sha256').update(JSON.stringify(part)).digest('hex').slice(0,12)}.json.gz`
    parts.set(name,body)
    tile.stationPaving={part:name,...(tunnels?{tunnels:1}:{})}
  }
  return {manifest,parts}
}

if(import.meta.url===pathToFileURL(process.argv[1]??'').href){
  const directory=process.argv[2]
  if(!directory)throw Error('Usage: node scripts/split-manifest.mjs <world directory>')
  const file=join(directory,'manifest.json')
  if(!existsSync(file)){console.log('No world supplied; skipping manifest split');process.exit(0)}
  const full=JSON.parse(readFileSync(file))
  if(full.tunnels?.some(tunnel=>tunnel.part)||full.chunks.some(tile=>tile.stationPaving?.part)){console.log('Manifest already split');process.exit(0)}
  const {manifest,parts}=splitManifest(full),out=join(directory,'parts')
  rmSync(out,{recursive:true,force:true});mkdirSync(out)
  let total=0
  for(const [name,body] of parts){writeFileSync(join(out,name),body);total+=body.length}
  // sw.js empties its world cache when the manifest changes. Tiles and city-upgrade shards are not revalidated there, so
  // their content has to show up in the manifest even when their sizes do not change.
  const digest=createHash('sha256')
  for(const dir of [directory,join(directory,'../city-upgrade')]){
    if(!existsSync(dir))continue
    for(const entry of readdirSync(dir,{recursive:true,withFileTypes:true}).filter(entry=>entry.isFile())
      .map(entry=>join(entry.parentPath,entry.name)).filter(name=>name!==file).sort())
      digest.update(relative(directory,entry)).update('\0').update(createHash('sha256').update(readFileSync(entry)).digest())
  }
  manifest.content=digest.digest('hex').slice(0,16)
  const text=JSON.stringify(manifest),gz=gzipSync(text,{level:1}).length
  writeFileSync(file,text)
  console.log(`Manifest ${text.length} B (gzip ${gz} B), ${parts.size} tile parts, ${total} B`)
  if(gz>300_000)throw Error(`Manifest is ${gz} B gzipped; the limit is 300000 B`)
}
