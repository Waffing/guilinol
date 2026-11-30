// node --import tsx --test scripts/test-split-manifest.mjs   (WORLD_DIR=public/world also checks a real world)
import assert from 'node:assert/strict'
import {existsSync,readFileSync} from 'node:fs'
import {join} from 'node:path'
import {test} from 'node:test'
import {splitManifest} from './split-manifest.mjs'

const joint={ring:[[1,1],[2,1],[2,2]],faces:[]}
const small=()=>({
  tunnels:[
    {way:7,nodes:[1,2],portals:[[10,150,10],[300,149,10]],length:290,halfWidth:6,clearance:5,approach:0,stations:[[0,150],[100,148],[290,149]],joints:[joint,null],footprint:[[[0,0],[1,0],[1,1]]]},
    {way:7,nodes:[1,2],portals:[[600,150,600],[650,150,600]],length:50,halfWidth:4,clearance:5,approach:0,stations:[[0,150],[50,150]]},
  ],
  chunks:[{x:0,z:0,file:'a.glc',bytes:1,stationPaving:{plaza:[[1,2]]},roadbeds:[3]},{x:256,z:0,file:'b.glc',bytes:1},
    {x:512,z:512,file:'c.glc',bytes:1},{x:2560,z:0,file:'d.glc',bytes:1}],
})
const worlds=[['synthetic',small()]]
const real=join(process.env.WORLD_DIR??'','manifest.json')
if(process.env.WORLD_DIR&&existsSync(real))worlds.push(['real',JSON.parse(readFileSync(real))])

let seq=0
const fresh=()=>import('../web/src/world-parts.ts?copy='+seq++)
const serve=(parts,manifest,calls=[])=>async url=>{
  calls.push(String(url))
  if(String(url).endsWith('/manifest.json'))return Response.json(manifest)
  const body=parts.get(String(url).split('/').pop())
  return body?new Response(body):new Response('',{status:404})
}
for(const [name,full] of worlds)test(`every tile and tunnel is restored exactly (${name})`,async()=>{
  const before=JSON.stringify(full),{manifest,parts}=splitManifest(full)
  assert.equal(JSON.stringify(full),before)
  const {registerPartTunnels,tilePart}=await fresh()
  globalThis.fetch=serve(parts,manifest)
  registerPartTunnels(manifest.tunnels)
  for(const [i,tile] of manifest.chunks.entries()){
    const part=await tilePart(tile.stationPaving)
    assert.deepEqual(part?.stationPaving,full.chunks[i].stationPaving)
    assert.deepEqual(part?.roadbeds,full.chunks[i].roadbeds)
  }
  const tiles=new Set(full.chunks.map(tile=>tile.x+','+tile.z))
  const {tunnelTiles}=await import('./split-manifest.mjs')
  for(const [i,tunnel] of manifest.tunnels.entries())
    if(tunnelTiles(full.tunnels[i]).some(key=>tiles.has(key)))assert.deepEqual(tunnel,full.tunnels[i])
})
test('a tile without records carries no marker and fetches nothing',async()=>{
  const {manifest,parts}=splitManifest(small()),calls=[]
  const {tilePart}=await fresh()
  globalThis.fetch=serve(parts,manifest,calls)
  assert.equal(manifest.chunks[3].stationPaving,undefined)
  assert.equal(await tilePart(manifest.chunks[3].stationPaving),undefined)
  assert.equal(await tilePart({plaza:[]}),undefined)
  assert.equal(calls.length,0)
})
test('a session older than the release finds the renamed part; failures are retried',async()=>{
  const old=splitManifest(small()),next=small()
  next.chunks[0].roadbeds=[4]
  const current=splitManifest(next)
  const {tilePart}=await fresh()
  globalThis.fetch=serve(current.parts,current.manifest)
  assert.deepEqual((await tilePart(old.manifest.chunks[0].stationPaving)).roadbeds,[4])
  globalThis.fetch=async()=>new Response('',{status:404})
  const marker=old.manifest.chunks[1].stationPaving
  await assert.rejects(tilePart(marker))
  globalThis.fetch=serve(old.parts,old.manifest)
  assert.ok((await tilePart(marker)).tunnels)
})
