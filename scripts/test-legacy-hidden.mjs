// IDOK-727: generic buildings packed in frozen downtown tiles under People's Hospital must not render.
// Needs the full world in public/world (the dev world has no hospital tile): node --import tsx scripts/test-legacy-hidden.mjs
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {gunzipSync} from 'node:zlib'
// buildings.ts reaches ui/input-mode.ts, which touches window APIs at import.
globalThis.addEventListener??=()=>{}
globalThis.matchMedia??=()=>({matches:false,addEventListener(){}})
const {buildingGeometry}=await import('../web/src/buildings.ts')
const {hideLegacyBuildings,legacyHiddenParts}=await import('../web/src/legacy-hidden.ts')

const table=JSON.parse(readFileSync(new URL('../web/src/legacy-hidden.json',import.meta.url)))
const world=new URL('../public/world/',import.meta.url)
const manifest=JSON.parse(readFileSync(new URL('manifest.json',world)))
if(!manifest.landmarks?.some(({id})=>id==='renmin_hospital')){
  console.log('skip: world has no renmin_hospital')
  process.exit(0)
}
let removedTotal=0
for(const [key,listed] of Object.entries(table.renmin_hospital)){
  const [x,z]=key.split(',').map(Number)
  const tile=manifest.chunks.find(tile=>tile.x===x&&tile.z===z)
  const data=gunzipSync(readFileSync(new URL(tile.file,world)))
  const vertexCount=data.readUInt32LE(4),indexCount=data.readUInt32LE(8)
  let offset=16924
  const section=(Type,count)=>new Type(Uint8Array.from(data.subarray(offset,offset+=Type.BYTES_PER_ELEMENT*count)).buffer)
  const positions=section(Int16Array,vertexCount*3),normals=section(Int8Array,vertexCount*3),indices=section(Uint32Array,indexCount)
  const [parts]=JSON.parse(data.subarray(offset,offset+data.readUInt32LE(12)))
  const seeds=index=>parts[index]?.[5]

  hideLegacyBuildings({landmarks:[]})
  assert.equal(legacyHiddenParts(x,z,seeds).size,0,'nothing hidden without the landmark')
  const original=buildingGeometry(positions,normals,indices,parts.map(part=>[...part]),x,z)

  hideLegacyBuildings(manifest)
  const hidden=legacyHiddenParts(x,z,seeds)
  assert.deepEqual([...hidden].sort((a,b)=>a-b),listed.map(([index])=>index),`${key}: every listed part matches its seed`)
  const fixed=buildingGeometry(positions,normals,indices,parts.map(part=>[...part]),x,z)

  // Kept triangles keep their order; every removed packed triangle lies inside a hidden part's footprint box.
  const triangles=geometry=>{const a=geometry.index.array,out=[];for(let i=0;i<a.length;i+=3)out.push(`${a[i]},${a[i+1]},${a[i+2]}`);return out}
  const before=triangles(original),after=triangles(fixed)
  let j=0
  for(const t of before)if(j<after.length&&after[j]===t)j++
  assert.equal(j,after.length,`${key}: kept triangles are a subsequence of the original`)
  const boxes=[...hidden].map(index=>{
    const ring=parts[index][2].flat()
    return [Math.min(...ring.map(p=>p[0])),Math.min(...ring.map(p=>p[1])),Math.max(...ring.map(p=>p[0])),Math.max(...ring.map(p=>p[1]))]
  })
  const kept=new Set(after)
  for(const t of before){
    if(kept.has(t))continue
    for(const v of t.split(',').map(Number)){
      if(v>=vertexCount)continue
      const px=positions[3*v],pz=positions[3*v+2]
      assert.ok(boxes.some(([x0,z0,x1,z1])=>px>=x0&&px<=x1&&pz>=z0&&pz<=z1),`${key}: removed vertex ${v} outside hidden parts`)
    }
  }
  assert.ok(fixed.userData.occluders.length<original.userData.occluders.length,`${key}: hidden walls stop occluding`)
  removedTotal+=before.length-after.length
}
assert.ok(removedTotal>0)
console.log(`People's Hospital: ${removedTotal} legacy triangles hidden across ${Object.keys(table.renmin_hospital).length} tiles`)
