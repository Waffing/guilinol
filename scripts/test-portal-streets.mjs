import assert from 'node:assert/strict'
import test from 'node:test'
import * as THREE from 'three'
import {cutPortalStreets} from '../web/src/tunnels.ts'

// A 500 m bore along +x; the east portal sits at local x 100 of the tile.
const tile={x:400,z:0}
const bore=way=>({way,portals:[[0,266,50],[500,264,50]],length:500,halfWidth:6,clearance:5.1,approach:30,stations:[[0,266],[500,264]]})
const strip=(from,to,z0,z1)=>[from,265,z0, to,265,z0, to,265,z1, from,265,z0, to,265,z1, from,265,z1]
const streets=()=>{
  const surface=new THREE.BufferGeometry()
  surface.setAttribute('position',new THREE.BufferAttribute(Float32Array.from(strip(85,140,40,60)),3))
  surface.setAttribute('aSurface',new THREE.BufferAttribute(new Float32Array(6),1))
  return {road:Float32Array.from(strip(85,140,40,60)),sidewalk:Float32Array.from(strip(85,140,60,64)),surface}
}
const west=array=>Math.min(...Array.from(array).filter((_,i)=>i%3===0))

test('streets stop at the Wuling portal and stay whole outside it',()=>{
  const s=streets()
  cutPortalStreets(tile,[bore(237985762)],s)
  for(const soup of [s.road,s.sidewalk,s.surface.getAttribute('position').array]){
    assert.ok(Math.abs(west(soup)-100)<1e-3)
    assert.equal(Math.max(...Array.from(soup).filter((_,i)=>i%3===0)),140)
  }
})

test('other tunnels keep their streets',()=>{
  const s=streets(),road=s.road
  cutPortalStreets(tile,[bore(1494511149)],s)
  assert.equal(s.road,road)
})
