import assert from 'node:assert/strict'
import test from 'node:test'
import {Color,Vector3} from 'three'
import {clearMinzuUnderpass,emitMinzuUnderpass,insideMinzuUnderpass,retainEmbankment} from '../web/src/minzu-underpass.ts'

// Road frame of the module: metres along (s) and across (v) Minzu Road, tile-local.
const at=(s,v)=>[183+.9047*(s-.335*v)+.4262*v,105-.4262*(s-.335*v)+.9047*v]
const faces=[],boxes=[]
const bars=emitMinzuUnderpass((a,b,c)=>faces.push([a,b,c]),(...args)=>boxes.push(args),new Color(1,1,1))
const hit=(x,y,z,r=.95)=>{
  for(let i=0;i<bars.length;i+=7){
    const [cx,cy,cz,hx,hy,hz,yaw]=bars.slice(i,i+7),dx=x-cx,dz=z-cz
    const u=dx*Math.cos(yaw)-dz*Math.sin(yaw),w=dx*Math.sin(yaw)+dz*Math.cos(yaw)
    if(Math.abs(u)<hx&&Math.abs(w)<hz+r&&Math.abs(y-cy)<hy)return true
  }
  return false
}

test('every lane of Minzu Road stays clear of walls up to 4 m',()=>{
  // Lane lines in v: main carriageways (6.7, -2), their lanes, service lanes, cycle tracks and sidewalks.
  for(const v of [4.6,6.7,8.6,-4,-2,0,-7,12.2,-12,17.6])for(let s=-25;s<=25;s+=.5)for(const y of [155.3,158.3])
    assert.equal(hit(...[at(s,v)[0],y,at(s,v)[1]],v===-12||v===17.6?.4:.9),false,`v=${v} s=${s} y=${y}`)
})

test('walls and roof are solid',()=>{
  for(const v of [-17,-8.5,2.35,13.8,20.5])for(let s=-7;s<=7;s+=1)assert.equal(hit(at(s,v)[0],156,at(s,v)[1],0),true,`wall ${v}`)
  for(let v=-19;v<21;v+=1)for(let s=-6;s<=6;s+=2)assert.equal(hit(at(s,v)[0],159.4,at(s,v)[1],0),true,`roof ${v}`)
})

test('faces are finite and not degenerate',()=>{
  assert.ok(faces.length>100&&boxes.length>50)
  for(const [a,b,c] of faces){
    const area=new Vector3().crossVectors(b.clone().sub(a),c.clone().sub(a)).length()
    assert.ok(Number.isFinite(area)&&area>1e-4)
  }
})

test('furniture inside is cleared and the rest stays',()=>{
  const dm=(s,v)=>at(s,v).map(value=>Math.round(value*10))
  assert.equal(clearMinzuUnderpass([dm(0,-12),dm(30,-12)],0,1).length,1)
  assert.equal(clearMinzuUnderpass([[1,...dm(0,2.3)],[5,...dm(20,11.7)]],1,1.6).length,1)
  assert.equal(insideMinzuUnderpass(...at(0,30)),false)
})

test('embankment slopes end behind the retaining walls',()=>{
  const out=[],face=retainEmbankment((a,b,c)=>out.push(a,b,c))
  const p=(s,v,y)=>{const [x,z]=at(s,v);return new Vector3(x,y,z)}
  face(p(-9,24,159),p(-18,24,154),p(-9,16,158),new Color(),[0,1,2],7)
  assert.ok(out.length>0)
  for(const q of out){const v=(q.x-183)*.4262+(q.z-105)*.9047;assert.ok(v>20.69,`v=${v}`)}
  out.length=0
  face(p(-30,200,159),p(-18,200,154),p(-9,216,158),new Color(),[0,1,2],7)
  assert.equal(out.length,3)
})
