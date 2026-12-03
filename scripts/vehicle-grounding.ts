// IDOK-842: city-wide wheel grounding audit for the traffic cars, ported from
// PR #277 (IDOK-242) onto the current runtime.
//
// A traffic car is placed in one of two ways (web/src/traffic/sim.ts, index.ts):
// - near the player, where the walking physics is loaded (`collisionRadius`),
//   its centre snaps to `carSupportAt` and `alignWheels` fits a plane through
//   the support under its four wheels;
// - farther out it stays on the lane's baked reference: `contactPose` when the
//   lane has a `floor` profile, otherwise `heights` with no pitch or roll.
// Both are measured against the drawn surface (scripts/vehicle-surface.ts),
// read with the same layer order as `carSupportAt`. A wheel more than
// LIMIT metres off the surface is an outlier.
//
//   tsx scripts/vehicle-grounding.ts <world dir> <output dir>
import fs from 'node:fs'
import path from 'node:path'
import {gunzipSync} from 'node:zlib'
import {vehicleLayers} from './vehicle-surface'
import {contactPose,axleHeight} from '../web/src/traffic/lane-surface'

const [world='public/world',output='captures/vehicle-grounding']=process.argv.slice(2)
const LIMIT=.25, STEP=2
const FRONT=1.34, REAR=-1.31, HALF=.795 // reference car, mountWheel in vehicle-model.ts
const graph=JSON.parse(gunzipSync(fs.readFileSync(path.join(world,'roads/graph.json.gz'))).toString())
const manifest=JSON.parse(fs.readFileSync(path.join(world,'manifest.json'),'utf8'))
const layers=vehicleLayers(world,manifest)
const [left,top,width,depth]=manifest.extent
const chunks=new Set(manifest.chunks.map(e=>e.x+','+e.z))
const inWorld=(x:number,z:number)=>x>=left&&z>=top&&x<left+width&&z<top+depth&&chunks.has(Math.floor(x/256)*256+','+Math.floor(z/256)*256)

// carSupportAt: a deck or landmark hit within the ray from refY+.55 down 1.8 m,
// else a road in that ray, else the highest road, else terrain.
function carSupport(x:number,z:number,refY:number){
  const l=layers(x,z),top=refY+.55,bottom=top-1.8
  const inRay=(ys:number[])=>{let best=-Infinity;for(const y of ys)if(y<=top&&y>=bottom&&y>best)best=y;return best}
  const bridge=Math.max(inRay(l.deck),inRay(l.landmark))
  if(Number.isFinite(bridge))return {y:bridge,layer:'deck'}
  const road=inRay(l.road)
  if(Number.isFinite(road))return {y:road,layer:'road'}
  if(l.road.length)return {y:Math.max(...l.road),layer:'roadFar'}
  return {y:l.terrain,layer:'terrain'}
}

function trackHeight(lane,dist:number){
  if(lane.floor)return axleHeight(lane,dist)
  const fraction=Math.min(1,Math.max(0,dist/lane.length)),h=lane.heights
  if(!h)return lane.start.y+(lane.end.y-lane.start.y)*fraction
  let lo=0,hi=h.length/2-1
  while(hi-lo>1){const mid=(lo+hi)>>>1;if(h[mid*2]<=fraction)lo=mid;else hi=mid}
  const i=lo*2
  return h[i+1]+(h[i+3]-h[i+1])*(fraction-h[i])/(h[i+2]-h[i])
}

const nodes=new Map(graph.nodes.map(n=>[n.id,n]))
const lanesAll=graph.lanes.filter(l=>l.kind!=='nonmotor').map(lane=>{
  const start=nodes.get(lane.from),end=nodes.get(lane.to)
  const length=Math.hypot(end.x-start.x,end.z-start.z)
  return {...lane,start,end,length,dx:(end.x-start.x)/length,dz:(end.z-start.z)/length}
}).filter(l=>l.length>.5).sort((a,b)=>Math.floor(a.start.z/256)-Math.floor(b.start.z/256)||Math.floor(a.start.x/256)-Math.floor(b.start.x/256))
// SHARD=i/n audits one contiguous band of the sorted lanes; merge with --merge.
const [shard,shards]=(process.env.SHARD??'0/1').split('/').map(Number)
const band=lanesAll.slice(Math.floor(shard*lanesAll.length/shards),Math.floor((shard+1)*lanesAll.length/shards))
const lanes=band.slice(0,Number(process.env.LANES||Infinity))

fs.mkdirSync(output,{recursive:true})
const outFile=path.join(output,'outliers.ndjson');fs.writeFileSync(outFile,'')
let buffer=''
const stats={lanes:lanes.length,floorLanes:0,samples:0,skipped:0,
  near:{wheels:0,outliers:0,lanes:0,p99:0},far:{wheels:0,outliers:0,lanes:0,sunk:0,floating:0,p99:0},drawn:{wheels:0,outliers:0,lanes:0,p99:0,unread:0},layerMismatch:0}
const hist={near:new Map<number,number>(),far:new Map<number,number>(),drawn:new Map<number,number>()}
const worst={near:new Map(),far:new Map(),drawn:new Map(),layer:new Map()}
const record=(mode:'near'|'far'|'drawn',error:number)=>{const mm=Math.ceil(error*100);hist[mode].set(mm,(hist[mode].get(mm)??0)+1);stats[mode].wheels++}
const keep=(group:Map<number,any>,lane,point)=>{const old=group.get(lane.id);if(!old||point.error>old.error)group.set(lane.id,point)}
const started=Date.now()
let done=0
for(const lane of lanes){
  if(lane.floor)stats.floorLanes++
  const {dx,dz,start,offset}=lane
  const at=(along:number,right:number)=>[start.x+dx*along+dz*(right-offset),start.z+dz*along-dx*(right-offset)]
  const count=Math.max(1,Math.ceil(lane.length/STEP))
  let nearOver=0,farOver=0,drawnOver=0
  for(let i=0;i<=count;i++){
    const dist=lane.length*i/count
    const [cx,cz]=at(dist,0)
    if(!inWorld(cx,cz)){stats.skipped++;continue}
    const ref=trackHeight(lane,dist)
    stats.samples++
    // Near: centre on carSupportAt, plane through the four wheel supports.
    const centre=carSupport(cx,cz,ref)
    if(Math.abs(centre.y-ref)>.5){
      stats.layerMismatch++
      keep(worst.layer,lane,{lane:lane.id,street:lane.street,x:cx,z:cz,ref,support:centre.y,layer:centre.layer,error:Math.abs(centre.y-ref)})
    }
    const w:number[]=[]
    let outside=false
    for(const [f,r] of [[FRONT,-HALF],[FRONT,HALF],[REAR,-HALF],[REAR,HALF]]){
      const [x,z]=at(dist+f,r)
      if(!inWorld(x,z)){outside=true;break}
      w.push(carSupport(x,z,centre.y).y)
    }
    if(!outside){
      const residual=Math.abs(w[0]-w[1]-w[2]+w[3])/4
      for(let k=0;k<4;k++)record('near',residual)
      if(residual>LIMIT){
        stats.near.outliers+=4;nearOver++
        const point={mode:'near',lane:lane.id,street:lane.street,cls:lane.cls,x:cx,z:cz,dist,error:residual,wheels:w}
        buffer+=JSON.stringify(point)+'\n';keep(worst.near,lane,point)
      }
    }
    // Drawn: beyond the physics, the wheels read the drawn carriageway
    // (traffic/drawn-ground.ts, roadOnly) within DRAWN_REACH of the baked
    // height, first a band above it, then one below; any wheel unread keeps
    // the baked pose (the far reading below).
    const drawnAt=(x:number,z:number)=>{
      const l=layers(x,z),road=l.road.length?l.road:[l.terrain]
      for(const near of [ref+.5,ref-.5,ref+1.5]){let best=-Infinity;for(const y of road)if(Math.abs(y-near)<=.6&&y>best)best=y;if(Number.isFinite(best))return best}
      return undefined
    }
    const d:number[]=[]
    for(const [f,r] of [[FRONT,-HALF],[FRONT,HALF],[REAR,-HALF],[REAR,HALF]]){
      const [x,z]=at(dist+f,r)
      const y=inWorld(x,z)?drawnAt(x,z):undefined
      if(y===undefined)break
      d.push(y)
    }
    const drawnFit=d.length===4
    if(drawnFit){
      const residual=Math.abs(d[0]-d[1]-d[2]+d[3])/4
      for(let k=0;k<4;k++)record('drawn',residual)
      if(residual>LIMIT){
        stats.drawn.outliers+=4;drawnOver++
        const point={mode:'drawn',lane:lane.id,street:lane.street,cls:lane.cls,x:cx,z:cz,dist,error:residual}
        buffer+=JSON.stringify(point)+'\n';keep(worst.drawn,lane,point)
      }
    }else stats.drawn.unread++
    // Far: the baked reference pose, under the rotated contact.
    const pose=lane.floor?contactPose(lane,dist):{y:ref,pitch:0,roll:0}
    for(const forward of [REAR,FRONT])for(const right of [-HALF,HALF]){
      const rx=right*Math.cos(pose.roll),ry=right*Math.sin(pose.roll)
      const along=dist+ry*Math.sin(pose.pitch)+forward*Math.cos(pose.pitch)
      const [x,z]=at(along,rx)
      if(!inWorld(x,z))continue
      const ground=carSupport(x,z,ref).y
      const gap=pose.y+ry*Math.cos(pose.pitch)-forward*Math.sin(pose.pitch)-ground,error=Math.abs(gap)
      record('far',error)
      if(!drawnFit){record('drawn',error);if(error>LIMIT){stats.drawn.outliers++;drawnOver++}}
      if(error>LIMIT){
        stats.far.outliers++;farOver++
        if(gap>0)stats.far.floating++;else stats.far.sunk++
        const point={mode:'far',lane:lane.id,street:lane.street,cls:lane.cls,floor:!!lane.floor,x,z,dist,gap,error}
        buffer+=JSON.stringify(point)+'\n';keep(worst.far,lane,point)
      }
    }
  }
  if(nearOver)stats.near.lanes++
  if(farOver)stats.far.lanes++
  if(drawnOver)stats.drawn.lanes++
  if(buffer.length>262144){fs.appendFileSync(outFile,buffer);buffer=''}
  if(++done%5000===0)console.error(`${done}/${lanes.length} lanes ${((Date.now()-started)/1000).toFixed(0)} s`)
}
fs.appendFileSync(outFile,buffer)
for(const mode of ['near','far','drawn'] as const){
  let seen=0
  for(const [cm,n] of [...hist[mode]].sort((a,b)=>a[0]-b[0])){seen+=n;if(seen>=.99*stats[mode].wheels){stats[mode].p99=cm/100;break}}
}
const top50=Object.fromEntries(Object.entries(worst).map(([k,v])=>[k,[...v.values()].sort((a,b)=>b.error-a.error).slice(0,50)]))
fs.writeFileSync(path.join(output,'audit.json'),JSON.stringify({world:manifest.version??null,limit:LIMIT,summary:stats,top50},null,1))
console.log(JSON.stringify(stats,null,1))
