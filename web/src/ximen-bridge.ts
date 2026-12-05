// Ximen Bridge (OSM way/129250764, IDOK-684). The packed world draws the way as one paved slab and
// plants trees where the landmark's footways stand.

import {bakedFix} from './baked-fixes'

// World metres: model origin, unit vector east along the deck, unit vector to its south side.
const ORIGIN=[-1938.583,694.996] as const
const ALONG=[.92764,-.37347] as const
const ACROSS=[.37347,.92764] as const

function local(x:number,z:number):[number,number]{
  const dx=x-ORIGIN[0],dz=z-ORIGIN[1]
  return [dx*ALONG[0]+dz*ALONG[1],dx*ACROSS[0]+dz*ACROSS[1]]
}

export function onXimenBridge(x:number,z:number){
  const [along,across]=local(x,z)
  return along>-49&&along<48&&Math.abs(across)<11
}

/** Adds the faces of this deck to the asphalt list; the street at both ends is asphalt already. */
export function ximenAsphalt(tileX:number,tileZ:number,deck:Float32Array,asphalt:number[]){
  if(tileX!==-2048||tileZ!==512)return asphalt
  // Baked by pipeline/fixes/bridge-asphalt.json (IDOK-931) on newer packs.
  if(bakedFix('bridge-asphalt'))return asphalt
  const faces=new Set(asphalt)
  for(let at=0;at<deck.length;at+=9)if([0,3,6].every(corner=>{
    const [along,across]=local(tileX+deck[at+corner],tileZ+deck[at+corner+2])
    // The packed deck is one plane falling to the east.
    return Math.abs(along)<43.4&&Math.abs(across)<6.2&&Math.abs(deck[at+corner+1]-(155.529-.0363772*along))<.1
  }))faces.add(at/9)
  return faces.size===asphalt.length?asphalt:[...faces]
}
