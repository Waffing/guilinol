/**
 * Ground shopfronts on sloping streets (IDOK-687).
 *
 * build_city_upgrade.py puts every shopfront, sign, eave and AC unit on the building's base, one height for all
 * sides. Where a street runs above or below the base this buries signs in the carriageway or leaves them a storey
 * up. This pass measures the drawn ground (terrain, paving and bridge approaches of the released world) in front
 * of every facade bay, stores it in the building override (`g`) and moves the props to the matching storey.
 *
 *   npx tsx scripts/city-upgrade/ground-storefronts.ts           # bake freshly built shards, once
 *   npx tsx scripts/city-upgrade/ground-storefronts.ts --check   # audit: exits 1 on buried or floating signs
 */
import fs from 'node:fs'
import path from 'node:path'
import {gunzipSync} from 'node:zlib'
import {tileFaces} from '../dingjiang-visible-surfaces'
import {NO_SHOP,storefrontBand} from '../../web/src/city-upgrade/storefront'

const WORLD=process.env.WORLD_DIR ?? 'public/world'
const DIR='public/city-upgrade', check=process.argv.includes('--check')
/** Streets this close to the base keep the level shopfront. */
const LEVEL=.6
/** ... and walls without signs this close. */
const LEVEL_BARE=1
/** Adjacent bays share one shop floor while the street varies by no more than this. */
const STEP=.6
/** Bridge decks further above the ground than this are overhead, not an approach ramp. */
const RAMP=3
const OUT=[.4,.9,1.5], ALONG=[.12,.5,.88]
type Pt=[number,number]

const manifest=JSON.parse(fs.readFileSync(`${WORLD}/manifest.json`,'utf8'))
const tiles=new Map<string,any>(manifest.chunks.map((tile:any)=>[`${tile.x},${tile.z}`,tile]))

function groundOf(tile:any){
  const bins=new Map<number,number[][]>(), key=(x:number,z:number)=>x*100000+z
  tileFaces(WORLD,tile,manifest.tunnels??[],([a,b,c],role)=>{
    const deck=role==='deck'
    if(!deck && role!=='terrain' && !role.startsWith('paving-'))return
    if(Math.abs((b[0]-a[0])*(c[2]-a[2])-(b[2]-a[2])*(c[0]-a[0]))<1e-6)return
    const xs=[a[0],b[0],c[0]],zs=[a[2],b[2],c[2]],face=[...a,...b,...c,deck?1:0]
    for(let x=Math.floor(Math.min(...xs)/4);x<=Math.floor(Math.max(...xs)/4);x++)
      for(let z=Math.floor(Math.min(...zs)/4);z<=Math.floor(Math.max(...zs)/4);z++){
        const list=bins.get(key(x,z))
        if(list)list.push(face); else bins.set(key(x,z),[face])
      }
  })
  return (x:number,z:number)=>{
    let ground=-Infinity
    const decks:number[]=[]
    for(const v of bins.get(key(Math.floor(x/4),Math.floor(z/4)))??[]){
      const ax=v[3]-v[0],az=v[5]-v[2],bx=v[6]-v[0],bz=v[8]-v[2],det=ax*bz-az*bx,dx=x-v[0],dz=z-v[2]
      const p=(dx*bz-dz*bx)/det,q=(ax*dz-az*dx)/det
      if(p<-1e-6||q<-1e-6||p+q>1.000001)continue
      const y=v[1]+p*(v[4]-v[1])+q*(v[7]-v[1])
      if(v[9])decks.push(y); else ground=Math.max(ground,y)
    }
    return Math.max(ground,...decks.filter(y=>y<=ground+RAMP))
  }
}
let ground:(x:number,z:number)=>number=()=>-Infinity, groundTile:any
/** Walls stand in the tile that owns them; the last 1.5 m past its border reads the border itself. */
function groundAt(tile:any,x:number,z:number){
  if(groundTile!==tile){ground=groundOf(tile);groundTile=tile}
  return ground(Math.min(tile.x+255.99,Math.max(tile.x+.01,x)),Math.min(tile.z+255.99,Math.max(tile.z+.01,z)))
}

const inRing=(x:number,z:number,ring:Pt[])=>{
  let hit=false
  for(let i=0,j=ring.length-1;i<ring.length;j=i++){
    const [ax,az]=ring[i],[bx,bz]=ring[j]
    if((az>z)!==(bz>z)&&x<(bx-ax)*(z-az)/(bz-az)+ax)hit=!hit
  }
  return hit
}
function readParts(tile:any){
  const raw=gunzipSync(fs.readFileSync(path.join(WORLD,tile.file)))
  const [v,i,n]=[4,8,12].map(at=>raw.readUInt32LE(at)), off=16924+9*v+4*i
  return JSON.parse(raw.toString('utf8',off,off+n))[0] as any[]
}

/** Highest drawn ground in front of a stretch of wall. */
function streetAt(tile:any,a:Pt,b:Pt,normal:Pt,t0:number,t1:number){
  let high=-Infinity
  for(const s of ALONG)for(const out of OUT){
    const t=t0+(t1-t0)*s
    high=Math.max(high,groundAt(tile,a[0]+(b[0]-a[0])*t+normal[0]*out,a[1]+(b[1]-a[1])*t+normal[1]*out))
  }
  return high
}

const shardNames=fs.readdirSync(`${DIR}/shards`).sort()
const shards=new Map<string,any>(shardNames.map(name=>[name,JSON.parse(fs.readFileSync(`${DIR}/shards/${name}`,'utf8'))]))
if(!check && [...shards.values()].some(s=>Object.values<any>(s.overrides??{}).some(o=>o.g)))
  throw Error('Shards are already grounded; rebuild them with build_city_upgrade.py first')

// Props live in the shard of their own position, so look them up city-wide.
interface Prop {shard:any; list:string; item:any; x:number; z:number}
const props=new Map<string,Prop[]>()
const cell=(x:number,z:number)=>`${Math.floor(x/8)},${Math.floor(z/8)}`
for(const shard of shards.values())for(const list of ['fascias','eaves','acUnits','blades'])for(const item of shard[list]??[]){
  const [x,z]=list==='eaves'?[(item[0]+item[2])/2,(item[1]+item[3])/2]:[item[0],item[2]]
  const key=cell(x,z)
  if(!props.has(key))props.set(key,[])
  props.get(key)!.push({shard,list,item,x,z})
}
const owned=new Set<any>()
/** Props mounted on one wall, with their position along it. */
function onWall(a:Pt,b:Pt,normal:Pt,base:number){
  const dx=b[0]-a[0],dz=b[1]-a[1],len=Math.hypot(dx,dz),ux=dx/len,uz=dz/len,found:(Prop&{t:number})[]=[]
  const seen=new Set<string>()
  for(let d=0;d<=len+4;d+=4)for(let ox=-1;ox<=1;ox++)for(let oz=-1;oz<=1;oz++)
    seen.add(cell(a[0]+ux*d+ox*8,a[1]+uz*d+oz*8))
  for(const key of seen)for(const prop of props.get(key)??[]){
    const s=(prop.x-a[0])*ux+(prop.z-a[1])*uz, out=(prop.x-a[0])*normal[0]+(prop.z-a[1])*normal[1]
    const expect=({fascias:.04,eaves:0,acUnits:.2,blades:.34} as any)[prop.list]
    if(s<0||s>len||Math.abs(out-expect)>.03)continue
    const {item}=prop, facing=prop.list==='eaves'?item[5]*normal[0]+item[6]*normal[1]:Math.sin(item[3])*normal[0]+Math.cos(item[3])*normal[1]
    if(facing<.999)continue
    if(prop.list==='eaves'&&Math.abs(Math.hypot(item[2]-item[0],item[3]-item[1])+2*Math.min(.4,len*.08)-len)>.1)continue
    // Parts of one building can share a wall line; each prop belongs to the base it was placed from.
    if(!check){
      const rise=item[prop.list==='eaves'?4:1]-base
      const placed={fascias:[2.58+item[5]/2],eaves:[4.1,3.25],blades:[5.05],acUnits:[]}[prop.list]!
      if(placed.length?placed.every(y=>Math.abs(rise-y)>.04):Math.abs((rise-4.35)/3.1-Math.round((rise-4.35)/3.1))>.02)continue
      if(owned.has(item))continue
      owned.add(item)
    }
    found.push({...prop,t:s/len})
  }
  return found
}

const stats:Record<string,number>={missing:0,looseRemoved:0,walls:0,groundedWalls:0,bays:0,noShop:0,fasciasMoved:0,fasciasRemoved:0,eavesMoved:0,eavesRemoved:0,acRemoved:0,bladesMoved:0,bladesRemoved:0}
const problems:string[]=[], counts={buried:0,high:0,walls:0}, drop=new Map<any,Set<any>>(), matched=new Set<any>()
const dropProp=(prop:Prop)=>{
  if(!drop.has(prop.shard))drop.set(prop.shard,new Set())
  drop.get(prop.shard)!.add(prop.item)
}
// STREET_CACHE keeps the measured levels of one world between a bake and its check.
const cache=process.env.STREET_CACHE
const measured:Record<string,number[]>=cache&&fs.existsSync(cache)?JSON.parse(fs.readFileSync(cache,'utf8')):{}
const round=(v:number)=>Math.round(v*100)/100

// Tile order keeps the ground cache small.
const work:{tile:string; index:number; ov:any}[]=[]
for(const shard of shards.values())for(const [key,ov] of Object.entries<any>(shard.overrides??{}))
  if(ov.s>=0){const [tile,index]=key.split(':');work.push({tile,index:Number(index),ov})}
work.sort((a,b)=>a.tile<b.tile?-1:a.tile>b.tile?1:a.index-b.index)
let parts:any[]=[], partsKey=''
for(const {tile,index,ov} of work){
  const entry=tiles.get(tile)
  if(!entry)continue
  if(partsKey!==tile){parts=readParts(entry);partsKey=tile}
  // Overrides may outlive a building dropped from the world.
  if(!parts[index]){stats.missing++;continue}
  const [base10,,loops,,,,,,,raised,walkPlane]=parts[index]
  if(raised||walkPlane)continue
  const base=base10/10, ring=(loops[0] as Pt[]).map(([x,z]):Pt=>[entry.x+x/100,entry.z+z/100])
  for(let edge=0;edge<ring.length;edge++){
    const a=ring[edge],b=ring[(edge+1)%ring.length],dx=b[0]-a[0],dz=b[1]-a[1],len=Math.hypot(dx,dz)
    if(len<2.4)continue
    if((a[0]===b[0]&&(a[0]===entry.x||a[0]===entry.x+256))||(a[1]===b[1]&&(a[1]===entry.z||a[1]===entry.z+256)))continue
    let normal:Pt=[dz/len,-dx/len]
    const mid:Pt=[(a[0]+b[0])/2,(a[1]+b[1])/2]
    if(inRing(mid[0]+normal[0]*.3,mid[1]+normal[1]*.3,ring))normal=[-normal[0],-normal[1]]
    const found=onWall(a,b,normal,base), fascias=found.filter(p=>p.list==='fascias')
    // A wall built against its neighbour has no street.
    const lx=(mid[0]+normal[0]*.8-entry.x)*100,lz=(mid[1]+normal[1]*.8-entry.z)*100
    if(!fascias.length && parts.some((p,k)=>k!==index&&!p[9]&&!p[10]&&inRing(lx,lz,p[2][0])))continue
    for(const prop of fascias)matched.add(prop.item)
    stats.walls++
    const stored:number[]|undefined=check?ov.g?.find((g:number[])=>g[0]===edge)?.slice(1):undefined
    const bays=stored?stored.length:fascias.length?Math.max(1,Math.round(len/(fascias[0].item[4]+.18))):Math.max(1,Math.round(len/5))
    const street=(measured[`${tile}:${index}:${edge}:${bays}`]??=Array.from({length:bays},(_,k)=>round(streetAt(entry,a,b,normal,k/bays,(k+1)/bays)))).map(y=>y-base)
    if(street.some(v=>!Number.isFinite(v)))continue
    const level=fascias.length?LEVEL:LEVEL_BARE
    let levels:number[]
    if(check)levels=(stored??street.map(()=>0)).map(v=>v/10)
    else{
      levels=[]
      for(let k=0;k<bays;){
        let end=k+1,low=street[k],high=street[k]
        while(end<bays&&Math.max(high,street[end])-Math.min(low,street[end])<=STEP){low=Math.min(low,street[end]);high=Math.max(high,street[end]);end++}
        const floor=Math.abs(high)<=level&&Math.abs(low)<=level?0:Math.ceil(high*10)/10
        while(k<end){levels.push(floor);k++}
      }
    }
    const bands=levels.map(level=>level===NO_SHOP/10?null:storefrontBand(level,ov.h))
    if(check){
      for(const prop of fascias){
        const bottom=prop.item[1]-prop.item[5]/2-base, bay=Math.min(bays-1,Math.floor(prop.t*bays)), gap=bottom-street[bay]
        if(gap<1.9)counts.buried++
        if(gap>4.5)counts.high++
        if(gap<1.9)problems.push(`sign ${prop.item[0]},${prop.item[2]}: underside only ${gap.toFixed(2)} m above the street`)
        else if(gap>4.5)problems.push(`sign ${prop.item[0]},${prop.item[2]}: ${gap.toFixed(2)} m above the street`)
      }
      levels.forEach((floor,k)=>{
        if(floor===NO_SHOP/10)return
        const gap=floor-street[k]
        if(Math.abs(gap)<=(floor?STEP:LEVEL_BARE)+.15)return
        counts.walls++
        problems.push(`shopfront ${tile}:${index} edge ${edge} bay ${k}: floor ${gap.toFixed(2)} m off the street`)
      })
      continue
    }
    if(levels.every(level=>level===0))continue
    stats.groundedWalls++;stats.bays+=bays
    const normalBottom=2.58
    const shifts=bands.map(band=>band?band.fasciaBottom-normalBottom:null)
    ;(ov.g??=[]).push([edge,...levels.map((v,k)=>bands[k]?Math.round(v*10):NO_SHOP)])
    stats.noShop+=bands.filter(band=>!band).length
    for(const prop of found){
      const {item,list}=prop, bay=Math.min(bays-1,Math.floor(prop.t*bays)), moved=levels[bay]!==0
      if(list==='fascias'){
        if(!moved)continue
        const bottom=bands[bay]?.fasciaBottom
        if(bottom===undefined||bottom+item[5]>=ov.h-.15){dropProp(prop);stats.fasciasRemoved++;continue}
        item[1]=round(base+bottom+item[5]/2);stats.fasciasMoved++
      }else if(list==='eaves'){
        // One eave spans the wall: it only fits over shops that share a floor.
        const first=shifts[0]
        if(first===null||shifts.some(s=>s===null||Math.abs(s-first)>.3)||item[4]+first>base+ov.h-.6){dropProp(prop);stats.eavesRemoved++;continue}
        item[4]=round(item[4]+Math.max(...shifts as number[]));stats.eavesMoved++
      }else if(list==='acUnits'){
        if(moved&&item[1]-base<(bands[bay]?.shopTop??street[bay]+3)+.6){dropProp(prop);stats.acRemoved++}
      }else{
        if(!moved)continue
        const shift=shifts[bay]
        if(shift===null||item[1]+shift>=base+ov.h-1.2){dropProp(prop);stats.bladesRemoved++;continue}
        item[1]=round(item[1]+shift);stats.bladesMoved++
      }
    }
  }
}
// Signs whose wall has changed in the world since the shards were built: keep those the ground suits.
const loose=[...shards.values()].flatMap(shard=>(shard.fascias??[]).filter((item:any)=>!matched.has(item)).map((item:any)=>({shard,item,tile:`${Math.floor(item[0]/256)*256},${Math.floor(item[2]/256)*256}`})))
loose.sort((a,b)=>a.tile<b.tile?-1:a.tile>b.tile?1:0)
for(const {shard,item,tile} of loose){
  const entry=tiles.get(tile), [x,y,z,yaw,w,h]=item
  if(!entry)continue
  const normal:Pt=[Math.sin(yaw),Math.cos(yaw)], side:Pt=[Math.cos(yaw)*w/2,-Math.sin(yaw)*w/2]
  const [street]=measured[`sign:${x}:${z}`]??=[round(streetAt(entry,[x-side[0],z-side[1]],[x+side[0],z+side[1]],normal,0,1))]
  const gap=y-h/2-street
  if(gap>=1.9&&gap<=4.5||!Number.isFinite(street))continue
  if(check)problems.push(`loose sign ${x},${z}: ${gap.toFixed(2)} m above the street`)
  else{dropProp({shard,list:'fascias',item,x,z});stats.looseRemoved++}
}
if(cache)fs.writeFileSync(cache,JSON.stringify(measured))
if(check){
  const total=[...shards.values()].reduce((sum,s)=>sum+(s.fascias?.length??0),0)
  console.log(`${stats.walls} shop walls, ${matched.size} of ${total} signs matched to a wall, the rest measured alone, ${problems.length} problems`,counts)
  for(const line of problems.slice(0,40))console.log('  '+line)
  process.exit(problems.length?1:0)
}
const index=JSON.parse(fs.readFileSync(`${DIR}/index.json`,'utf8'))
for(const [name,shard] of shards){
  const gone=drop.get(shard)
  if(gone)for(const list of ['fascias','eaves','acUnits','blades'])if(shard[list])shard[list]=shard[list].filter((item:any)=>!gone.has(item))
  const text=JSON.stringify(shard)
  if(text!==JSON.stringify(JSON.parse(fs.readFileSync(`${DIR}/shards/${name}`,'utf8'))))fs.writeFileSync(`${DIR}/shards/${name}`,text)
  const key=name.replace('.json',''), meta=index.shards[key]??index.shards[key.replace('_',',')]
  if(meta)meta.fascias=shard.fascias?.length??0
}
fs.writeFileSync(`${DIR}/index.json`,JSON.stringify(index))
console.log(stats)
