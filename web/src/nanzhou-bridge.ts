// Nanzhou Bridge (OSM way/129337919, way/264929311; IDOK-795). The packed riverside road lines its pavement with
// planters, tree pits and parked bikes straight across the mouths of the landmark's side decks.

import {bakedFix} from './baked-fixes'

// World metres: model origin and unit vector east along the deck.
const ORIGIN=[1891.4,-4376.5] as const
const ALONG=[.94202,.33555] as const

function local(x:number,z:number):[number,number]{
  const dx=x-ORIGIN[0],dz=z-ORIGIN[1]
  return [dx*ALONG[0]+dz*ALONG[1],dz*ALONG[0]-dx*ALONG[1]]
}

/** Trees inside the side decks, their landings and the stay anchorages on the east bank. */
export function onNanzhouBridge(x:number,z:number){
  const [along,across]=local(x,z)
  return along>-136.5&&along<(Math.abs(across)<16?130:96)&&Math.abs(across)<24
}

/** Mouths of the two side decks on the riverside pavement. */
function inMouth(x:number,z:number){
  const [along,across]=local(x,z)
  return along>-136&&along<-120&&Math.abs(across)>11.5&&Math.abs(across)<24
}

/** The mouth clearing moved to pipeline/fixes/street-clearance.json (IDOK-931); skipped on packs that list it. */
export function isNanzhouTile(x:number,z:number){return x===1536&&z===-4608&&!bakedFix('street-clearance')}

/** Drops street furniture in the mouths. Coordinates are tile-local decimetres, starting at the given offset. */
export function openNanzhouMouths<T extends readonly number[]>(items:readonly T[],offset:0|1){
  return items.filter(item=>!inMouth(1536+item[offset]/10,-4608+item[offset+1]/10))
}
