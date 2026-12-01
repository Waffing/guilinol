// Shopfronts on sloping ground: which storey of a shop building meets the street, per bay of each facade.
// Shared by the wall mesh (buildings.ts) and the offline bake (scripts/city-upgrade/ground-storefronts.ts),
// so the painted shopfront and the sign above it always use the same storey.

/** Packed walls start 3 m under the base; shop walls map [0..1] to the shop storey and 1 unit to each 3.1 m above. */
export const SKIRT=3, SHOP=3.8, STOREY=3.1
/** A shop storey lower than this has no headroom under its sign. */
const MIN_SHOP=2.6, MAX_SHOP=4.2, TALL_SHOP=3.2
/** The fascia hangs this far down from the top of the shop storey (2.58 m above a level street). */
const FASCIA_DROP=.42
/** Bay offset, in dm, for "no shopfront on this bay". */
export const NO_SHOP=999

export interface StorefrontBand {
  /** Street level, relative to the building base. */
  street:number
  /** Top of the painted shopfront. */
  shopTop:number
  /** Floor line the ordinary storeys continue from. */
  floorLine:number
  /** Underside of the sign. */
  fasciaBottom:number
}

/** vFloor of an ordinary (level) shop wall at `height` above its base, as the packed quad interpolates it. */
export function levelFloor(height:number,wallHeight:number){
  const low=-SKIRT/SHOP, top=wallHeight<=SHOP?wallHeight/SHOP:1+(wallHeight-SHOP)/STOREY
  return low+(height+SKIRT)*(top-low)/(wallHeight+SKIRT)
}

/** Height of floor line `n` (1 = top of the level shop storey) on an ordinary shop wall. */
export function floorLine(n:number,wallHeight:number){
  const slope=levelFloor(1,wallHeight)-levelFloor(0,wallHeight)
  return (n-levelFloor(0,wallHeight))/slope
}

/** The storey that meets a street `street` metres above the base, or null when the wall has no room for a shop. */
export function storefrontBand(street:number,wallHeight:number):StorefrontBand|null{
  const n=Math.ceil(levelFloor(street+MIN_SHOP,wallHeight)-1e-9)
  const line=floorLine(n,wallHeight)
  if(line>wallHeight+1e-6)return null
  const height=line-street, shopTop=height>MAX_SHOP?street+TALL_SHOP:line
  return {street,shopTop,floorLine:line,fasciaBottom:shopTop-FASCIA_DROP}
}
