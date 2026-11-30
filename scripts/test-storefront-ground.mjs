import assert from 'node:assert/strict'
import {readFileSync,readdirSync} from 'node:fs'
import {test} from 'node:test'

// The shard loader pulls in the page's input listeners.
Object.assign(globalThis,{addEventListener(){},matchMedia:()=>({matches:false,addEventListener(){}}),document:{documentElement:{classList:{toggle(){},add(){},remove(){}},dataset:{}},addEventListener(){},createElement:()=>({getContext:()=>null})},location:{search:''}})
globalThis.fetch=async url=>new Response(url.endsWith('index.json')?JSON.stringify({shardSize:512,shards:{'0,0':{}}}):JSON.stringify(shard))
const shard={overrides:{'0,0:0':{h:13.1,f:4,u:0,s:0,r:1,c:0xffffff,g:[[0,30,30],[1,-20,-20],[2,999,999]]}}}
const {buildingGeometry}=await import('../web/src/buildings.ts')
const {ensureShardByKey}=await import('../web/src/city-upgrade/state.ts')
const {floorLine,levelFloor,NO_SHOP,storefrontBand}=await import('../web/src/city-upgrade/storefront.ts')

test('a level street keeps the shop storey of an untouched wall',()=>{
  for(const h of [6.9,13.1,22.4]){
    const band=storefrontBand(0,h)
    assert.ok(Math.abs(band.floorLine-floorLine(1,h))<1e-9)
    assert.ok(Math.abs(levelFloor(h,h)-(1+(h-3.8)/3.1))<1e-9)
    assert.ok(Math.abs(band.fasciaBottom-2.58)<.4)
  }
})

test('every street height gets headroom under its sign and a shop of plausible height',()=>{
  for(const h of [6.9,10,13.1,22.4,41])for(let street=-9;street<h+2;street+=.1){
    const band=storefrontBand(street,h)
    if(!band){assert.ok(street>h-6.5,`${street} of ${h}`);continue}
    assert.ok(band.fasciaBottom-street>=2.1&&band.fasciaBottom-street<=3.9)
    assert.ok(band.shopTop<=band.floorLine+1e-9&&band.floorLine<=h+1e-6)
    const n=levelFloor(band.floorLine,h)
    assert.ok(Math.abs(n-Math.round(n))<1e-6,'storeys above line up with the other facades')
  }
})

test('each facade draws its shopfront on its own street',async()=>{
  await ensureShardByKey('0,0')
  const ring=[[1000,1000],[1000,3000],[3000,3000],[3000,1000]]
  const positions=ring.flatMap(([x,z])=>[x,1731,z]),normals=ring.flatMap(()=>[0,127,0]),indices=[0,1,2,0,2,3]
  ring.forEach(([x,z],i)=>{
    const [ex,ez]=ring[(i+1)%4],start=positions.length/3
    positions.push(x,1570,z,x,1731,z,ex,1731,ez,ex,1570,ez)
    for(let k=0;k<4;k++)normals.push(Math.round(127*(ez-z)/20e2),0,-Math.round(127*(ex-x)/20e2))
    indices.push(...[0,1,2,0,2,3].map(v=>v+start))
  })
  const part=[1600,1660,[ring],0,2,7,[],[],0]
  const g=buildingGeometry(Int16Array.from(positions),Int8Array.from(normals),Uint32Array.from(indices),[part],0,0)
  const p=g.getAttribute('position'),floor=g.getAttribute('aFloor'),n=g.getAttribute('normal'),index=g.index.array
  const shopSpan=facing=>{
    let low=Infinity,high=-Infinity
    for(let t=0;t<index.length;t+=3){
      const ids=[index[t],index[t+1],index[t+2]]
      if(!ids.every(v=>facing(n.getX(v),n.getZ(v)))||g.getAttribute('aRoof').getX(ids[0]))continue
      if(!ids.every(v=>floor.getX(v)>=0&&floor.getX(v)<=1.0005))continue
      for(const v of ids){low=Math.min(low,p.getY(v));high=Math.max(high,p.getY(v))}
    }
    return [low,high]
  }
  const west=shopSpan((x,z)=>x>.9),south=shopSpan((x,z)=>z<-.9),east=shopSpan((x,z)=>x<-.9)
  assert.ok(Math.abs(west[0]-163)<.01&&west[1]>165.5,`${west}`)
  assert.ok(Math.abs(south[0]-158)<.01&&south[1]>160.5,`${south}`)
  assert.deepEqual(east,[Infinity,-Infinity])
})

test('shards only ground edges with sane levels, and no sign is left on a bay without a shop',()=>{
  const dir=new URL('../public/city-upgrade/shards/',import.meta.url)
  let grounded=0
  for(const name of readdirSync(dir))for(const [key,ov] of Object.entries(JSON.parse(readFileSync(new URL(name,dir))).overrides??{}))for(const [edge,...bays] of ov.g??[]){
    grounded++
    assert.ok(Number.isInteger(edge)&&edge>=0&&bays.length>0&&ov.s>=0,key)
    for(const level of bays)assert.ok(level===NO_SHOP||storefrontBand(level/10,ov.h),`${key} edge ${edge}: ${level}`)
  }
  assert.ok(grounded>1000)
})
