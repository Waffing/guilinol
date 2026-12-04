import {readFileSync, writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {gunzipSync, gzipSync} from 'node:zlib'
import {extractCollectorSoftDelineators} from '../web/src/road-divider-profiles.ts'
import {streetGeometry} from '../web/src/street-worker.ts'
import {readFinishedTile} from './dingjiang-visible-surfaces.ts'

const world=process.argv[2]
const manifestPath=join(world,'manifest.json')
const manifest=JSON.parse(readFileSync(manifestPath))
const bins=new Map(), candidates=[], changes=[], files=[]
function read(tile){
  const raw=gunzipSync(readFileSync(join(world,tile.file)))
  const offset=16924+9*raw.readUInt32LE(4)+4*raw.readUInt32LE(8), size=raw.readUInt32LE(12)
  return {raw,offset,size,collision:JSON.parse(raw.toString('utf8',offset,offset+size))}
}
for(const tile of manifest.chunks){
  const {collision}=read(tile), streets=collision[1]
  if(streets?.[19]?.length || streets?.[0]?.some(path=>path[0]===4)) candidates.push(tile)
  for(const [ax,az,ay,bx,bz,by,,flags] of collision[4]??[]){
    if(flags&3) continue
    const chord=[tile.x+ax/100,tile.z+az/100,tile.x+bx/100,tile.z+bz/100,ay/100,by/100]
    for(let col=Math.floor((Math.min(chord[0],chord[2])-5)/256);col<=Math.floor((Math.max(chord[0],chord[2])+5)/256);col++){
      for(let row=Math.floor((Math.min(chord[1],chord[3])-5)/256);row<=Math.floor((Math.max(chord[1],chord[3])+5)/256);row++){
        const key=`${col},${row}`
        if(!bins.has(key)) bins.set(key,[])
        bins.get(key).push(chord)
      }
    }
  }
}
let posts=0
for(const tile of candidates){
  const {raw,offset,size,collision}=read(tile), streets=collision[1], origin=[tile.x,tile.z]
  const chords=(bins.get(`${tile.x/256},${tile.z/256}`)??[]).map(([ax,az,bx,bz,ay,by])=>[ax-tile.x,az-tile.z,bx-tile.x,bz-tile.z,ay,by])
  const blockers=(streets[9]??[]).filter(([kind])=>[1,2,5,6,7,12,13,14,15].includes(kind)).map(([,east,south])=>[east/10,south/10])
  const count=changes.length
  let planHits=0,drops=0
  const result=extractCollectorSoftDelineators(streets[0],blockers,origin,chords,(_,after)=>{planHits++;if(!after)drops++})
  posts+=result.length+drops
  if(planHits){
    const {sample,g}=readFinishedTile(world,tile), probe=streets.slice();probe[19]=chords
    streetGeometry(probe,sample(false),[],[],sample(true),tile.stationPaving,new Set(tile.roadbeds),origin,undefined,undefined,undefined,undefined,(before,after)=>changes.push({tile:tile.file,origin,before,after}))
    g.dispose()
  }
  const required=changes.length===count?[]:chords
  if(JSON.stringify(streets[19]??[])===JSON.stringify(required)) continue
  while(streets.length<19) streets.push([5,11,12,13].includes(streets.length)?null:[])
  streets[19]=required
  const encoded=Buffer.from(JSON.stringify(collision))
  raw.writeUInt32LE(encoded.length,12)
  const packed=gzipSync(Buffer.concat([raw.subarray(0,offset),encoded,raw.subarray(offset+size)]))
  writeFileSync(join(world,tile.file),packed); tile.bytes=packed.length; files.push(tile.file)
}
if(files.length) writeFileSync(manifestPath,JSON.stringify(manifest)+'\n')
console.log(JSON.stringify({tiles:manifest.chunks.length,posts,files,changes},null,2))
