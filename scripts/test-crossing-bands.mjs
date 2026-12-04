// IDOK-843: level-crossing rails, flangeways and paving are adjacent bands, and a
// crossing that turns at a node shares one mitred cross-section on both sides.
import assert from 'node:assert/strict'
import test from 'node:test'
import {railwayGeometry} from '../web/src/railways.ts'
import style from '../pipeline/railway-style.json' with {type:'json'}

const LEVEL=16
function draw(sections){
  const faces=[]
  const level=(a,b,c,color,h)=>faces.push({points:[a,b,c],color:color.getHexString(),h})
  railwayGeometry(sections,[],()=>0,(_x,_z,y)=>y,()=>{},()=>{},level)
  return faces
}
const key=p=>`${p.x.toFixed(4)},${p.z.toFixed(4)}`

test('a bent crossing shares its cross-section at the bend',()=>{
  // 10 m east, then 10 m turning about 15 degrees.
  const bend=[1000+Math.round(1000*Math.cos(.26)),Math.round(1000*Math.sin(.26))]
  const faces=draw([[0,0,0,1000,0,0,0,LEVEL],[1000,0,0,bend[0],bend[1],0,1000,LEVEL]])
  const seen=new Set(faces.flatMap(f=>f.points).map(key))
  const len=Math.hypot(bend[0]-1000,bend[1]),nA=[0,1],nB=[-bend[1]/len,(bend[0]-1000)/len]
  const dot=nA[0]*nB[0]+nA[1]*nB[1],m=[(nA[0]+nB[0])/(1+dot),(nA[1]+nB[1])/(1+dot)]
  const g=style.gauge/2,w=style.headWidth,f=style.flangewayWidth
  for(const offset of [-1.7,-g-w,-g,-g+f,g-f,g,g+w,1.7]){
    assert.ok(seen.has(key({x:10+m[0]*offset,z:m[1]*offset})),`mitred edge ${offset} missing`)
    assert.ok(!seen.has(key({x:10+nA[0]*offset,z:nA[1]*offset})),`square end ${offset} left on the first section`)
    assert.ok(!seen.has(key({x:10+nB[0]*offset,z:nB[1]*offset})),`square end ${offset} left on the second section`)
  }
})

test('bands tile the crossing without overlap and no rail floats on top',()=>{
  const faces=draw([[0,0,0,1000,0,0,0,LEVEL]])
  const g=style.gauge/2,w=style.headWidth,f=style.flangewayWidth
  const edges=[...new Set(faces.flatMap(t=>t.points.map(p=>p.z.toFixed(4))))].map(Number).sort((a,b)=>a-b)
  assert.deepEqual(edges,[-1.7,-g-w,-g,-g+f,g-f,g,g+w,1.7].map(v=>+v.toFixed(4)).sort((a,b)=>a-b))
  assert.ok(faces.every(t=>t.h===.009))
  const colours=new Set(faces.map(t=>t.color))
  assert.ok(!colours.has(style.steel.slice(1)),'plain running rail drawn over the crossing')
  assert.ok(colours.has(style.crossingSteel.slice(1))&&colours.has(style.flangeway.slice(1)))
})

// Section from the node at (10, 0) heading `deg` degrees, in the cm encoding.
const leg=(deg,len=1000)=>{const r=deg*Math.PI/180;return [1000,0,0,1000+Math.round(len*Math.cos(r)),Math.round(len*Math.sin(r)),0,1000,LEVEL]}
const squareEnds=(faces,sections)=>{
  const seen=new Set(faces.flatMap(f=>f.points).map(key))
  return sections.every(([ax,az,,bx,bz])=>{
    const len=Math.hypot(bx-ax,bz-az),n=[-(bz-az)/len,(bx-ax)/len]
    return [-1.7,1.7].every(o=>seen.has(key({x:10+n[0]*o,z:n[1]*o})))
  })
}

test('a turnout keeps square ends on every section at the node',()=>{
  const sections=[[0,0,0,1000,0,0,0,LEVEL],leg(10),leg(-10)]
  const faces=draw(sections)
  assert.ok(squareEnds(faces,sections),'a branch section was mitred from one side')
  // No mitred outer edge anywhere near the node.
  const xs=faces.flatMap(f=>f.points).filter(p=>Math.abs(Math.abs(p.z)-1.7)<.02&&Math.abs(p.x-10)<.5).map(p=>+p.x.toFixed(3))
  assert.ok(xs.every(x=>Math.abs(x-10)<.02||Math.abs(x-10)>.2),`outer edges ${[...new Set(xs)]}`)
})

test('bends over 20 degrees keep square ends, smaller ones are mitred',()=>{
  const over=[[0,0,0,1000,0,0,0,LEVEL],leg(20.5)]
  assert.ok(squareEnds(draw(over),over))
  const under=[[0,0,0,1000,0,0,0,LEVEL],leg(19.5)]
  assert.ok(!squareEnds(draw(under),under))
})
