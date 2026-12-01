import assert from 'node:assert/strict'
import {test} from 'node:test'
import {DoubleSide,Mesh,MeshBasicMaterial,Raycaster,Vector3} from 'three'
import {buildingGeometry,hangingFoundations} from '../web/src/buildings.ts'

// A 20 m square whose base (160 m) was sampled on a rise, 8 m above the street.
const ring=[[1000,1000],[1000,3000],[3000,3000],[3000,1000]]
function packed(base,roof,loop){
  const positions=loop.flatMap(([x,z])=>[x,roof,z]),normals=loop.flatMap(()=>[0,127,0]),indices=[0,1,2,0,2,3]
  for(let i=0;i<loop.length;i++){
    const [x,z]=loop[i],[ex,ez]=loop[(i+1)%loop.length],len=Math.hypot(ex-x,ez-z),start=positions.length/3
    positions.push(x,base-30,z,x,roof,z,ex,roof,ez,ex,base-30,ez)
    for(let k=0;k<4;k++)normals.push(Math.round(127*(ez-z)/len),0,-Math.round(127*(ex-x)/len))
    indices.push(...[0,1,2,0,2,3].map(v=>v+start))
  }
  return [Int16Array.from(positions),Int8Array.from(normals),Uint32Array.from(indices)]
}
const building=()=>[1600,1660,[ring],0,2,7,[],[],0]
const slope=x=>x<20?152:160
const hits=(geometry,y)=>new Raycaster(new Vector3(0,y,20),new Vector3(1,0,0),0,15)
  .intersectObject(new Mesh(geometry,new MeshBasicMaterial({side:DoubleSide}))).length

test('a base sampled on a rise gets walls, storeys and a collider down to the street',()=>{
  const parts=[building()],foundations=hangingFoundations(parts,slope)
  assert.ok(Math.abs(foundations[0]-151.7)<1e-9)
  const arrays=packed(1600,1660,ring)
  assert.equal(hits(buildingGeometry(...arrays,[building()]),153),0)
  const geometry=buildingGeometry(...arrays,parts,0,0,foundations)
  for(const y of [152.1,153,156.9,158,159.9,160.1,165])assert.ok(hits(geometry,y)>0,`open at ${y}`)
  assert.equal(parts[0][0],1517)
  assert.equal(parts[0][1],1660)
  const y=geometry.getAttribute('position'),floor=geometry.getAttribute('aFloor')
  for(let i=24;i<y.count;i++)if(Math.abs(y.getY(i)-160)<.01&&floor.getX(i)>=2)assert.equal(floor.getX(i)%1,0)
})

test('rebuilding from the untouched parts is stable',()=>{
  const arrays=packed(1600,1660,ring),foundations=hangingFoundations([building()],slope)
  const build=()=>Array.from(buildingGeometry(...arrays,[building()],0,0,foundations).getAttribute('position').array)
  assert.deepEqual(build(),build())
})

test('covered skirts, raised decks and walk floors are untouched',()=>{
  const raised=[...building(),true],floor=[...building(),undefined,[0,0,160]]
  assert.deepEqual(hangingFoundations([building(),raised,floor],()=>157.1),[undefined,undefined,undefined])
  assert.deepEqual(hangingFoundations([raised,floor],()=>150),[undefined,undefined])
  const arrays=packed(1600,1660,ring),parts=[building()]
  const same=buildingGeometry(...arrays,parts,0,0,[undefined])
  assert.deepEqual(parts,[building()])
  assert.deepEqual(same.getAttribute('position').array,buildingGeometry(...arrays,[building()]).getAttribute('position').array)
})
