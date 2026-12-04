// IDOK-842: city-wide wheel grounding audit for the traffic cars, ported from
// PR #277 (IDOK-242) onto the current runtime.
//
// A traffic car is placed in one of three ways (web/src/traffic/sim.ts, index.ts):
// - near: where the walking physics is loaded (`collisionRadius`), its centre
//   snaps to `carSupportAt` and `alignWheels` fits a plane through the support
//   under its four wheels;
// - baked: farther out, before IDOK-842, it stayed on the lane's baked
//   reference (`contactPose` with a `floor` profile, else `heights`, flat);
// - drawn: farther out since IDOK-842, `withDrawnGround` reads the drawn street
//   and tile ground, then the same plane fit; lanes with a `floor` profile
//   (bridges, tunnels, crossings) keep their baked pose.
// Every pose is measured wheel by wheel against one independent target: the
// surface of the lane's own layer under each wheel. A station whose layer is
// ambiguous (two surfaces near the lane) is counted apart, not scored.
//
//   [SHARD=i/n] [LANES=k] tsx scripts/vehicle-grounding.ts <world dir> <output dir>
import fs from 'node:fs'
import path from 'node:path'
import {gunzipSync} from 'node:zlib'
import {vehicleLayers} from './vehicle-surface'
import {contactPose,axleHeight} from '../web/src/traffic/lane-surface'
import {withDrawnGround} from '../web/src/traffic/wheel-pose'
import {TRAFFIC_ROAD_REACH} from '../web/src/walk/support'
import {ownLayer,stationsAt} from './lane-layer'

const [world='public/world',output='captures/vehicle-grounding']=process.argv.slice(2)
const LIMIT=.25, STEP=2, REACH=.6, SLOPE=52*Math.PI/180 // walk/config.ts slope; drawn-ground.ts DRAWN_REACH
const FRONT=1.34, REAR=-1.31, HALF=.795 // reference car, mountWheel in vehicle-model.ts
const WHEELS=[[FRONT,-HALF],[FRONT,HALF],[REAR,-HALF],[REAR,HALF]]
const graph=JSON.parse(gunzipSync(fs.readFileSync(path.join(world,'roads/graph.json.gz'))).toString())
const manifest=JSON.parse(fs.readFileSync(path.join(world,'manifest.json'),'utf8'))
const layers=vehicleLayers(world,manifest)
const [left,top,width,depth]=manifest.extent
const chunks=new Set(manifest.chunks.map(e=>e.x+','+e.z))
const inWorld=(x:number,z:number)=>x>=left&&z>=top&&x<left+width&&z<top+depth&&chunks.has(Math.floor(x/256)*256+','+Math.floor(z/256)*256)
const highestIn=(ys:number[],lo:number,hi:number)=>{let best=-Infinity;for(const y of ys)if(y>=lo&&y<=hi&&y>best)best=y;return best}

// Physics, as the runtime casts it (walk/physics.ts `surface`: the first hit going down, i.e. the highest in range).
// Tunnel and cut floors are road colliders. A landmark is the first hit in the ray, then refused if steeper than the
// walking slope (no lower landmark is looked for).
// - PHYSICS=traffic (default): `trafficSupportAt` (IDOK-883), what moving traffic cars stand on;
// - PHYSICS=car: `carSupportAt`, the player's car and traffic before IDOK-883.
const PHYSICS=process.env.PHYSICS??'traffic'
const highest=(ys:number[])=>ys.length?Math.max(...ys):undefined
function physics(x:number,z:number,refY:number){
  const l=layers(x,z),top=refY+.55,bottom=top-1.8,roads=[...l.road,...l.tunnel]
  const lmHit=l.landmark.filter(([y])=>y>=bottom&&y<=top).sort((a,b)=>b[0]-a[0])[0]
  const landmark=lmHit&&lmHit[1]<=SLOPE?lmHit[0]:-Infinity
  const bridge=Math.max(highestIn(l.deck,bottom,top),landmark)
  if(Number.isFinite(bridge))return bridge
  const ground=Number.isFinite(l.terrain)?l.terrain:undefined,sidewalk=highest(l.sidewalk)
  if(PHYSICS==='car'){
    const road=highestIn(roads,bottom,top)
    if(Number.isFinite(road))return road
    return highest(roads)??ground??sidewalk
  }
  const road=highest(roads)
  if(road!==undefined){
    if(road<=top&&road>=bottom)return road
    if(road>top){
      const inRay=highestIn(roads,bottom,top)
      if(Number.isFinite(inRay))return inRay
      const close=highestIn(roads,refY-TRAFFIC_ROAD_REACH,refY+TRAFFIC_ROAD_REACH)
      if(Number.isFinite(close))return close
    }else if(road>=refY-TRAFFIC_ROAD_REACH)return road
  }
  if(ground!==undefined&&ground>=bottom&&ground<=top)return ground
  return road??ground??sidewalk
}
// The centre of a moving car (traffic/sim.ts `place`): placed from the lane's height, then re-read from where it was
// placed, at most three more times, until it stays.
function centrePhysics(x:number,z:number,ref:number){
  let y=physics(x,z,ref)
  if(y===undefined||y===ref)return y
  for(let pass=0;pass<3;pass++){const next=physics(x,z,y);if(next===undefined||next===y)break;y=next}
  return y
}

// Drawn: drawn-ground.ts. The street layer (carriageway only with roadOnly,
// else also pavements) highest within reach of `near`; without roadOnly the
// tile ground within reach when no street is higher. Tunnel floors are not read.
function drawn(x:number,z:number,near:number,roadOnly=false){
  const l=layers(x,z),lo=near-REACH,hi=near+REACH
  const street=highestIn(roadOnly?l.road:[...l.road,...l.sidewalk],lo,hi)
  if(roadOnly)return Number.isFinite(street)?street:null
  const ground=Math.abs(l.terrain-near)<=REACH?l.terrain:-Infinity
  const best=Math.max(street,ground)
  return Number.isFinite(best)?best:null
}
const drawnGround=withDrawnGround(undefined,drawn)

// Target (IDOK-908, TARGET=own, the default): the lane's own drawn street (scripts/lane-layer.ts), tracked along the
// lane independently of its baked heights, so a lane baked below its street (a far car buried under the road it is
// drawn on) is scored against the street. Stations whose street layer is unsure are counted apart; stations with no
// street drawn, a street farther than OWN_REACH from the baked grade (another way's road drawn above; a bridge lane's own deck is
// exempt), and `floor` or
// grade separated lanes use the nearest-layer target below (`top`).
//
// Nearest-layer target (TARGET=top before IDOK-908): the lane's own surface, independent of how a pose reads it. A lane
// runs on a paved surface (street, tunnel floor, deck, landmark road) where one
// lies within 1.8 m of the baked height, else on terrain. At the centre the
// nearest paved layer is the lane's, unless another paved layer (more than
// 0.3 m apart) is nearly as near: then the station is ambiguous. Under a wheel,
// the paved surface nearest the centre's (within 1 m), else terrain within 1 m.
// Paved surfaces within 0.5 m of each other are one layer, seen at the top.
// TARGET=top (default) | paved (nearest paved surface, no stacking rule) | any
// (nearest surface of any kind, terrain included) shows how far the figures
// depend on this definition: `top` resembles how the drawn reader picks.
const TARGET=process.env.TARGET??'own',OWN_REACH=5
function paved(x:number,z:number){
  const l=layers(x,z)
  if(TARGET==='any')return {paved:[...l.road,...l.tunnel,...l.deck,...l.landmark.map(([y])=>y),l.terrain],terrain:l.terrain}
  return {paved:[...l.road,...l.tunnel,...l.deck,...l.landmark.map(([y])=>y)],terrain:l.terrain}
}
function centreTarget(x:number,z:number,ref:number){
  const p=paved(x,z),near=p.paved.filter(y=>Math.abs(y-ref)<=1.8).sort((a,b)=>Math.abs(a-ref)-Math.abs(b-ref))
  if(!near.length)return Math.abs(p.terrain-ref)<=1.8?p.terrain:undefined
  // Surfaces stacked within 0.5 m (a road pad over a carriageway) are one
  // layer; the top one is what is seen.
  const other=near.find(y=>Math.abs(y-near[0])>.5)
  if(other!==undefined&&Math.abs(other-ref)-Math.abs(near[0]-ref)<.5)return undefined
  return TARGET!=='paved'&&TARGET!=='any'?Math.max(...near.filter(y=>Math.abs(y-near[0])<=.5)):near[0]
}
function wheelTarget(x:number,z:number,centre:number){
  const p=paved(x,z)
  let best:number|undefined
  for(const y of p.paved)if(Math.abs(y-centre)<=1&&(best===undefined||Math.abs(y-centre)<Math.abs(best-centre)))best=y
  if(best!==undefined)return TARGET==='paved'||TARGET==='any'?best:Math.max(...p.paved.filter(y=>Math.abs(y-best!)<=.5))
  return Math.abs(p.terrain-centre)<=1?p.terrain:undefined
}

// alignWheels (traffic/wheel-pose.ts): least-squares plane through the four
// supports; the wheel heights it leaves are that plane's values.
function plane(supports:number[]){
  const lat=WHEELS.map(([,r])=>r),fwd=WHEELS.map(([f])=>f),n=4
  const mean=(a:number[])=>a.reduce((s,v)=>s+v,0)/n
  const ml=mean(lat),mf=mean(fwd),my=mean(supports)
  const sl=lat.reduce((s,v,i)=>s+(v-ml)*(supports[i]-my),0)/lat.reduce((s,v)=>s+(v-ml)**2,0)
  const sf=fwd.reduce((s,v,i)=>s+(v-mf)*(supports[i]-my),0)/fwd.reduce((s,v)=>s+(v-mf)**2,0)
  return WHEELS.map(([f,r])=>my+sl*(r-ml)+sf*(f-mf))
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
const [shard,shards]=(process.env.SHARD??'0/1').split('/').map(Number)
const band=lanesAll.slice(Math.floor(shard*lanesAll.length/shards),Math.floor((shard+1)*lanesAll.length/shards))
// LANE_IDS=a,b,...: only these lanes, whatever the shard (fixed-point checks).
const only=process.env.LANE_IDS?new Set(process.env.LANE_IDS.split(',').map(Number)):null
const lanes=only?lanesAll.filter(l=>only.has(l.id)):band.slice(0,Number(process.env.LANES||Infinity))

// supports: every wheel exactly on its physics support, i.e. what the physics itself gets wrong (IDOK-883).
const MODES=['near','supports','baked','drawn'] as const
fs.mkdirSync(output,{recursive:true})
const outFile=path.join(output,'outliers.ndjson');fs.writeFileSync(outFile,'')
let buffer=''
const stats={lanes:lanes.length,floorLanes:0,unsureLanes:0,stations:0,uncertainStations:0,ownStations:0,ownUnsureStations:0,fallbackStations:0,drawnRead:0,drawnKeptBaked:0,
  ...Object.fromEntries(MODES.map(m=>[m,{wheels:0,outliers:0,sunk:0,floating:0,lanes:0,layer:0,mixed:0,fit:0}]))} as any
const hist=Object.fromEntries(MODES.map(m=>[m,new Map<number,number>()]))
const worst=Object.fromEntries(MODES.map(m=>[m,new Map()]))
const started=Date.now()
const perLane:Record<string,any>={} // LANE_IDS only: worst wheel per lane and mode
let done=0
for(const lane of lanes){
  if(lane.floor)stats.floorLanes++
  if(lane.layerUnsure)stats.unsureLanes++
  const {dx,dz,start,offset}=lane
  const at=(along:number,right:number)=>[start.x+dx*along+dz*(right-offset),start.z+dz*along-dx*(right-offset)]
  const count=Math.max(1,Math.ceil(lane.length/STEP))
  const distances=Array.from({length:count+1},(_,i)=>lane.length*i/count)
  const own=TARGET==='own'&&!lane.floor&&!lane.gradeSeparated&&distances.every(d=>inWorld(...(at(d,0) as [number,number])))
    ?ownLayer(stationsAt(layers,d=>at(d,0) as [number,number],distances),distances.map(d=>trackHeight(lane,d))):undefined
  const ownUnsure=new Set(own?.unsure)
  const over=Object.fromEntries(MODES.map(m=>[m,0]))
  for(let i=0;i<=count;i++){
    const dist=lane.length*i/count
    const [cx,cz]=at(dist,0)
    if(!inWorld(cx,cz))continue
    const points=WHEELS.map(([f,r])=>at(dist+f,r))
    if(points.some(([x,z])=>!inWorld(x,z)))continue
    stats.stations++
    const ref=trackHeight(lane,dist)
    if(ownUnsure.has(i)){stats.ownUnsureStations++;stats.uncertainStations++;continue}
    const ownY=own?.y[i]
    const owned=ownY!==undefined&&(Math.abs(ownY-ref)<=OWN_REACH||lane.gradeSeparated==='linear'&&own!.stations[i].deck.length>0)
    if(owned)stats.ownStations++;else stats.fallbackStations++
    const centre=owned?ownY:centreTarget(cx,cz,ref)
    const targets=centre===undefined?[]:points.map(([x,z])=>wheelTarget(x,z,centre))
    if(centre===undefined||targets.some(t=>t===undefined)){stats.uncertainStations++;continue}
    // Baked pose, wheel heights under pitch and roll (same order as WHEELS).
    const pose=lane.floor?contactPose(lane,dist):{y:ref,pitch:0,roll:0}
    const baked=WHEELS.map(([forward,right])=>pose.y+right*Math.sin(pose.roll)*Math.cos(pose.pitch)-forward*Math.sin(pose.pitch))
    // The sim places the centre from the baked pose's height (front/rear axle fit on a `floor` lane), not the axle height.
    const centreY=centrePhysics(cx,cz,pose.y)
    const nearSupports=points.map(([x,z])=>physics(x,z,centreY??pose.y))
    const near=nearSupports.some(y=>y===undefined)?baked:plane(nearSupports as number[])
    const drawnSupports=lane.floor||lane.layerUnsure?[undefined]:points.map(([x,z])=>drawnGround(x,z,ref,true))
    const read=drawnSupports.every(y=>y!==undefined)
    if(read)stats.drawnRead++;else stats.drawnKeptBaked++
    const physical=!nearSupports.some(y=>y===undefined)
    const fitted={near,supports:physical?nearSupports as number[]:baked,
      baked,drawn:read?plane(drawnSupports as number[]):baked}
    for(const mode of MODES){
      const s=stats[mode]
      // What went wrong at this station: the whole car on another layer (every wheel off the same way), one wheel on
      // another layer dragging the fitted body (mixed), or a plane through supports on the right layer (fit).
      const used=mode==='near'||mode==='supports'?(physical?nearSupports as number[]:baked):mode==='drawn'&&read?drawnSupports as number[]:baked
      const supportGaps=used.map((y,k)=>y-targets[k]!)
      const kind=supportGaps.every(g=>g>LIMIT)||supportGaps.every(g=>g<-LIMIT)?'layer':supportGaps.some(g=>Math.abs(g)>1)?'mixed':'fit'
      for(let k=0;k<4;k++){
        const gap=fitted[mode][k]-targets[k]!,error=Math.abs(gap)
        if(only){const e=perLane[lane.id]??={};if(!(e[mode]?.error>=error))e[mode]={error:+error.toFixed(3),gap:+gap.toFixed(3),target:+targets[k]!.toFixed(2),ref:+ref.toFixed(2),owned}}
        const cm=Math.ceil(error*100);hist[mode].set(cm,(hist[mode].get(cm)??0)+1);s.wheels++
        if(error<=LIMIT)continue
        s.outliers++;over[mode]++;s[kind]++
        if(gap>0)s.floating++;else s.sunk++
        const [x,z]=points[k]
        const point={mode,kind,owned,lane:lane.id,street:lane.street,cls:lane.cls,floor:!!lane.floor,x,z,dist,ref,target:targets[k],gap,error,
          onTerrain:!paved(x,z).paved.includes(targets[k]!),support:physical?nearSupports[k]:undefined}
        if(mode!=='baked')buffer+=JSON.stringify(point)+'\n'
        const old=worst[mode].get(lane.id)
        if(!old||error>old.error)worst[mode].set(lane.id,point)
      }
    }
  }
  for(const mode of MODES)if(over[mode])stats[mode].lanes++
  if(buffer.length>262144){fs.appendFileSync(outFile,buffer);buffer=''}
  if(++done%5000===0)console.error(`${done}/${lanes.length} lanes ${((Date.now()-started)/1000).toFixed(0)} s`)
}
fs.appendFileSync(outFile,buffer)
const histograms=Object.fromEntries(MODES.map(m=>[m,Object.fromEntries([...hist[m]].sort((a,b)=>a[0]-b[0]))]))
const top50=Object.fromEntries(MODES.map(m=>[m,[...worst[m].values()].sort((a,b)=>b.error-a.error).slice(0,50)]))
fs.writeFileSync(path.join(output,'audit.json'),JSON.stringify({limit:LIMIT,summary:stats,histograms,top50,...(only?{perLane}:{})},null,1))
console.log(JSON.stringify(stats,null,1))
