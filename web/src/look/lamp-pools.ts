import * as THREE from 'three'

// IDOK-789: ground light comes from the lamp heads that are actually drawn, not from a blind grid. A camera-centred
// map holds, per texel, the offset to the nearest head (rg), the pool strength (b) and a per-lamp pick (a).
const SIZE=256, METRES=1.5, SPAN=SIZE*METRES, REACH=11, STEP=24
const data=new Uint8Array(SIZE*SIZE*4)
const texture=new THREE.DataTexture(data,SIZE,SIZE,THREE.RGBAFormat)
texture.minFilter=texture.magFilter=THREE.LinearFilter
export const lampUniforms={uLampMap:{value:texture},uLampRect:{value:new THREE.Vector3(1e9,1e9,1/SPAN)}}

const tiles=new Map<object,Float32Array>()
let dirty=false,cx=Infinity,cz=Infinity

/** Lamp heads are the .32×.42 boxes of the street furniture batch (same test as nightStreets); matrices are in world space. */
export function lampHeads(matrices:Float32Array){
  const heads:number[]=[]
  for(let i=0;i<matrices.length;i+=16){
    if(Math.abs(Math.hypot(matrices[i],matrices[i+1],matrices[i+2])-.32)>=.02||Math.abs(Math.hypot(matrices[i+4],matrices[i+5],matrices[i+6])-.42)>=.02)continue
    const x=matrices[i+12],z=matrices[i+14],n=heads.length
    // The two heads of one post are consecutive: they make a single pool, centred on the post.
    if(n&&Math.hypot(heads[n-2]-x,heads[n-1]-z)<2){heads[n-2]=(heads[n-2]+x)/2;heads[n-1]=(heads[n-1]+z)/2}
    else heads.push(x,z)
  }
  return Float32Array.from(heads)
}
export function addLamps(tile:object,matrices:Float32Array){
  const heads=lampHeads(matrices)
  if(heads.length){tiles.set(tile,heads);dirty=true}
}
export function removeLamps(tile:object){if(tiles.delete(tile))dirty=true}

export function updateLampPools(x:number,z:number){
  if(!dirty&&Math.abs(x-cx)<STEP&&Math.abs(z-cz)<STEP)return
  dirty=false;cx=x;cz=z
  // Snapped to whole texels, so pools do not swim when the window moves.
  const left=Math.round((x-SPAN/2)/METRES)*METRES,top=Math.round((z-SPAN/2)/METRES)*METRES
  for(let i=0;i<data.length;i+=4){data[i]=data[i+1]=128;data[i+2]=data[i+3]=0}
  for(const heads of tiles.values())for(let h=0;h<heads.length;h+=2){
    const px=(heads[h]-left)/METRES-.5,pz=(heads[h+1]-top)/METRES-.5,r=REACH/METRES
    if(px<-r||pz<-r||px>SIZE+r||pz>SIZE+r)continue
    const pick=Math.abs(Math.sin(heads[h]*12.9898+heads[h+1]*78.233)*43758.5453)%1*255
    for(let row=Math.max(0,Math.ceil(pz-r));row<=Math.min(SIZE-1,pz+r);row++)for(let col=Math.max(0,Math.ceil(px-r));col<=Math.min(SIZE-1,px+r);col++){
      const dx=(col-px)*METRES,dz=(row-pz)*METRES,light=255*(1-THREE.MathUtils.smoothstep(Math.hypot(dx,dz),1,REACH)),at=(row*SIZE+col)*4
      if(light<=data[at+2])continue
      data[at]=128+dx/REACH*127;data[at+1]=128+dz/REACH*127;data[at+2]=light;data[at+3]=pick
    }
  }
  lampUniforms.uLampRect.value.set(left,top,1/SPAN)
  texture.needsUpdate=true
}
