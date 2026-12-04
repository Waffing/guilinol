import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import * as THREE from 'three'
import {readFinishedTile} from './dingjiang-visible-surfaces.ts'
import {streetGeometry} from '../web/src/street-worker.ts'

const world=process.argv[2],manifest=JSON.parse(fs.readFileSync(path.join(world,'manifest.json')))
const tile=manifest.chunks.find(tile=>tile.file==='96_51.glc'),{sample,paths,rails}=readFinishedTile(world,tile)
const moves=[]
const data=streetGeometry(paths,sample(false),rails,[],sample(true),tile.stationPaving,new Set(tile.roadbeds),[tile.x,tile.z],undefined,undefined,undefined,undefined,(before,after)=>moves.push({before,after}))
assert.equal(moves.length,1)
const {before,after}=moves[0],{x,z,yaw}=after
const corners=[[-.1,-.1],[-.1,.1],[.1,.1],[.1,-.1]].map(([east,south])=>[x+east*Math.cos(yaw)+south*Math.sin(yaw),z-east*Math.sin(yaw)+south*Math.cos(yaw)])
function distance([east,south],[ax,az,bx,bz]){
  const dx=bx-ax,dz=bz-az,along=Math.max(0,Math.min(1,((east-ax)*dx+(south-az)*dz)/(dx*dx+dz*dz)))
  return Math.hypot(east-ax-along*dx,south-az-along*dz)
}
const clearance=Math.min(...paths[19].flatMap(chord=>corners.flatMap((corner,index)=>{
  const edge=[...corner,...corners[(index+1)%4]]
  return [distance(corner,chord),distance(chord.slice(0,2),edge),distance(chord.slice(2,4),edge)]
})))-3.7
const support=[],skirt=[]
for(let index=0;index<data.positions.length;index+=9){
  const triangle=[0,3,6].map(k=>new THREE.Vector3(...data.positions.slice(index+k,index+k+3)))
  const kind=data.kinds[index/3]
  if([0,1].includes(kind))support.push(triangle)
  if(kind===7 && triangle.every(p=>Math.hypot(p.x-x,p.z-z)<.143 && p.y>154.2 && p.y<154.4))skirt.push(triangle)
}
assert.ok(skirt.length>0 && skirt.length%2===0)
const up=new THREE.Vector3(0,-1,0),hit=new THREE.Vector3()
let gap=0,depth=0,perimeter=0
for(let index=0;index<skirt.length;index+=2){
  const [start,end]=skirt[index]
  perimeter+=Math.hypot(start.x-end.x,start.z-end.z)
  for(const fraction of [.1,.5,.9]){
    const p=start.clone().lerp(end,fraction),ray=new THREE.Ray(new THREE.Vector3(p.x,200,p.z),up)
    let top=-Infinity
    for(const face of support)if(ray.intersectTriangle(...face,false,hit))top=Math.max(top,hit.y)
    gap=Math.max(gap,p.y-top);depth=Math.max(depth,top-p.y)
  }
}
assert.ok(clearance>=.3 && Math.abs(perimeter-.8)<.001 && gap<.001 && depth<.001)
console.log(JSON.stringify({clearanceM:clearance,retreatM:Math.hypot(before.x-x,before.z-z),perimeterM:perimeter,maxGapM:gap,maxPenetrationM:depth,skirtFaces:skirt.length},null,2))
