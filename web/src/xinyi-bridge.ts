// Xinyi Bridge (OSM way/121981951, IDOK-683). The packed world draws the 229 m way as one paved slab and
// plants trees where the landmark's footways and bank stairs stand.

import {bakedFix} from './baked-fixes'

// World metres: model origin, unit vector north along the deck, unit vector to its east side.
const ORIGIN=[-1879.63,276.89] as const
const ALONG=[.12627,-.991996] as const
const ACROSS=[.991996,.12627] as const

function local(x:number,z:number):[number,number]{
  const dx=x-ORIGIN[0],dz=z-ORIGIN[1]
  return [dx*ALONG[0]+dz*ALONG[1],dx*ACROSS[0]+dz*ACROSS[1]]
}

export function onXinyiBridge(x:number,z:number){
  const [along,across]=local(x,z)
  // The south side reaches further: those crowns stood on the ramp and hid the arches from Xinyi Road.
  return along>-46&&along<26&&Math.abs(across)<17
}

/** Adds the faces of this deck to the asphalt list; the street at both ends is asphalt already. */
export function xinyiAsphalt(tileX:number,tileZ:number,deck:Float32Array,asphalt:number[]){
  if(tileX!==-2048&&tileX!==-1792||tileZ!==0&&tileZ!==256)return asphalt
  // Baked by pipeline/fixes/bridge-asphalt.json (IDOK-931) on newer packs.
  if(bakedFix('bridge-asphalt'))return asphalt
  const faces=new Set(asphalt)
  for(let at=0;at<deck.length;at+=9)if([0,3,6].every(corner=>{
    const [along,across]=local(tileX+deck[at+corner],tileZ+deck[at+corner+2])
    // The packed ramp is one plane: 156.55 m at the south end, 152.27 m at the north end.
    return along>-110&&along<130&&Math.abs(across)<6.4&&Math.abs(deck[at+corner+1]-(154.596-.018605*along))<.15
  }))faces.add(at/9)
  return faces.size===asphalt.length?asphalt:[...faces]
}
