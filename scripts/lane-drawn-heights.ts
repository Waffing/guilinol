// IDOK-908: bake each lane's height profile on its own drawn street (scripts/lane-layer.ts) instead of the
// terrain-based profile from pipeline/traffic.py, and mark lanes whose layer is unsure (`layerUnsure`, IDOK-864).
// Writes the changes, lane id -> {heights?, layerUnsure?}, and a summary; pipeline/lane_drawn_heights.py applies them.
//
//   [SHARD=i/n] tsx scripts/lane-drawn-heights.ts <world dir> <changes.json>
import fs from 'node:fs'
import path from 'node:path'
import {gunzipSync} from 'node:zlib'
import {axleHeight} from '../web/src/traffic/lane-surface'
import {vehicleLayers} from './vehicle-surface'
import {laneFrame,ownLayer,stationsAt} from './lane-layer'

const [world,output]=process.argv.slice(2)
const STEP=2, MAX_CHANGE=5, DECK_CHANGE=15, TOLERANCE=.03, KEEP=.05, FADE=10
const graph=JSON.parse(gunzipSync(fs.readFileSync(path.join(world,'roads/graph.json.gz'))).toString())
const manifest=JSON.parse(fs.readFileSync(path.join(world,'manifest.json'),'utf8'))
const layers=vehicleLayers(world,manifest)
const nodes=new Map<number,any>(graph.nodes.map(n=>[n.id,n]))
const [left,top,width,depth]=manifest.extent
const chunks=new Set(manifest.chunks.map(e=>e.x+','+e.z))
const inWorld=(x:number,z:number)=>x>=left&&z>=top&&x<left+width&&z<top+depth&&chunks.has(Math.floor(x/256)*256+','+Math.floor(z/256)*256)

export function profileAt(heights:number[],fraction:number){
  let lo=0,hi=heights.length/2-1
  while(hi-lo>1){const mid=(lo+hi)>>>1;if(heights[mid*2]<=fraction)lo=mid;else hi=mid}
  const i=lo*2
  return heights[i+1]+(heights[i+3]-heights[i+1])*(fraction-heights[i])/(heights[i+2]-heights[i])
}

// Douglas-Peucker over (distance, height), keeping both ends.
function simplify(d:number[],y:number[]){
  const keep=new Set([0,d.length-1]),pending=[[0,d.length-1]]
  while(pending.length){
    const [a,b]=pending.pop()!
    let max=TOLERANCE,cut=-1
    for(let i=a+1;i<b;i++){
      const error=Math.abs(y[i]-y[a]-(y[b]-y[a])*(d[i]-d[a])/(d[b]-d[a]))
      if(error>max){max=error;cut=i}
    }
    if(cut>=0){keep.add(cut);pending.push([a,cut],[cut,b])}
  }
  return [...keep].sort((a,b)=>a-b)
}

// An incremental road reconstruction may explicitly request dense heights on its
// newly surveyed floor lanes. Use the new floor as the reference on their new geometry.
const floorList=process.argv[4]
const denseIds=floorList ? new Set<number>(JSON.parse(fs.readFileSync(floorList,'utf8'))) : undefined
const lanes=graph.lanes.filter(l=>denseIds ? denseIds.has(l.id) && l.floor : !l.floor&&(l.gradeSeparated==='linear'||!l.gradeSeparated&&l.heights)).map(lane=>({lane,...laneFrame(lane,nodes)}))
  .filter(l=>l.length>.5)
  .sort((a,b)=>Math.floor(a.start.z/256)-Math.floor(b.start.z/256)||Math.floor(a.start.x/256)-Math.floor(b.start.x/256))
const [shard,shards]=(process.env.SHARD??'0/1').split('/').map(Number)
const only=process.env.LANE_IDS?new Set(process.env.LANE_IDS.split(',').map(Number)):null
const band=(only?lanes.filter(l=>only.has(l.lane.id)):lanes).slice(Math.floor(shard*lanes.length/shards),Math.floor((shard+1)*lanes.length/shards)+(only?Infinity:0))

const changes:Record<string,{heights?:number[],layerUnsure?:1}>={}
const stats={lanes:band.length,stations:0,ownStations:0,noStreet:0,unsureStations:0,stackedStations:0,tooFar:0,
  offWorld:0,skippedLinear:0,bridgeLanes:0,mixedLanes:0,changed:0,unsure:0,lowered:0,raised:0,maxChange:0,changeHistogram:{} as Record<string,number>}
const started=Date.now()
let done=0
for(const {lane,length,at,start,end} of band){
  const count=Math.max(1,Math.ceil(length/STEP))
  const distances=Array.from({length:count+1},(_,i)=>length*i/count)
  if(distances.some(d=>!inWorld(...at(d)))){stats.offWorld++;continue}
  const track={floor:lane.floor,length}
  const refs=distances.map(d=>denseIds ? axleHeight(track,d) : lane.heights?profileAt(lane.heights,d/length):start.y+(end.y-start.y)*d/length)
  const stations=stationsAt(layers,d=>at(d),distances)
  const bridge=lane.gradeSeparated==='linear'
  // A grade separated lane with no deck drawn is a tunnel (or a span drawn as a landmark): not ours to re-bake.
  if(bridge&&!stations.some(s=>s.deck.length)){stats.skippedLinear++;continue}
  const own=ownLayer(stations,refs,bridge)
  stats.stations+=distances.length;stats.unsureStations+=own.unsure.length;stats.stackedStations+=own.stacked.length
  // Correction (own - baked) where the own surface is known and plausibly the lane's, interpolated between them and
  // faded out over FADE metres beyond the last one.
  const known:number[]=[]
  const correction=distances.map((_,i)=>{
    const y=own.y[i]
    if(y===undefined){if(!own.stations[i].street.length)stats.noStreet++;return undefined}
    // A bridge lane's deck is its own by identity, however far its terrain-based nodes are below it.
    const onDeck=bridge&&own.stations[i].deck.length>0
    if(Math.abs(y-refs[i])>(onDeck?DECK_CHANGE:MAX_CHANGE)){stats.tooFar++;return undefined}
    stats.ownStations++;known.push(i);return y-refs[i]
  })
  // A street drawn farther than MAX_CHANGE from the lane's grade is another way's (an elevated road drawn as street over
  // a lane at grade): the lane's own layer is not known along it, so the whole lane keeps its profile. It is not marked:
  // the drawn reader only looks within reach of the baked grade, which ignores that street.
  const mixed=correction.some((c,i)=>c===undefined&&own.y[i]!==undefined)
  if(mixed){stats.mixedLanes++;known.length=0}
  // Where the layer itself is unsure the original profile is kept as well: the lane only gets its mark.
  if(own.unsure.length)known.length=0
  // A bridge lane on its deck is marked as well: decks are not in the drawn street, so a far car would read the ground
  // under the bridge; it keeps the baked pose, now on the deck.
  const onDeck=bridge&&own.stations.some(s=>s.deck.length)
  const unsure=onDeck||own.unsure.length>0||own.stacked.length>0
  if(unsure){stats.unsure++;changes[lane.id]={layerUnsure:1}}
  if(!known.length){
    if(denseIds)changes[lane.id]={...changes[lane.id],heights:distances.flatMap((d,i)=>[d/length,Number(refs[i].toFixed(2))])}
    continue
  }
  const filled=distances.map((d,i)=>{
    if(correction[i]!==undefined)return correction[i]!
    const before=known.filter(k=>k<i).at(-1),after=known.find(k=>k>i)
    if(before!==undefined&&after!==undefined)
      return correction[before]!+(correction[after]!-correction[before]!)*(d-distances[before])/(distances[after]-distances[before])
    const edge=before??after!
    return correction[edge]!*Math.max(0,1-Math.abs(d-distances[edge])/FADE)
  })
  const largest=Math.max(...filled.map(Math.abs))
  if(largest<KEEP&&!denseIds)continue
  const ys=refs.map((r,i)=>r+filled[i])
  const keep=denseIds ? distances.map((_,i)=>i) : simplify(distances,ys)
  const heights=keep.flatMap(i=>[Number((distances[i]/length).toFixed(10)),Number(ys[i].toFixed(2))])
  heights[0]=0;heights[heights.length-2]=1
  changes[lane.id]={...changes[lane.id],heights}
  stats.changed++
  if(bridge)stats.bridgeLanes++
  stats.maxChange=Math.max(stats.maxChange,largest)
  const mean=filled.reduce((s,v)=>s+v,0)/filled.length
  if(mean<0)stats.lowered++;else stats.raised++
  const bucket=String(Math.min(6,Math.floor(largest*2)/2))
  stats.changeHistogram[bucket]=(stats.changeHistogram[bucket]??0)+1
  if(++done%2000===0)console.error(`${done} changed ${((Date.now()-started)/1000).toFixed(0)} s`)
}
fs.writeFileSync(output,JSON.stringify({stats,changes}))
console.log(JSON.stringify(stats))
