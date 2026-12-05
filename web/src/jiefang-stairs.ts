// Corrections to the packed tile under the east end of Jiefang Bridge (IDOK-625). Worlds packed
// before this fix drew two bank stairs (OSM way/1382522758, way/1382522760) as flat bridge decks,
// because both ends of each flight fell into one endpoint cluster, and let the ground footways at
// their feet run onto the lower carriageway of Linjiang Road. The landmark now carries the real flights, and
// newer worlds pack neither shape, so every match below is exact.
// Moved to pipeline/fixes/jiefang-stairs.json (IDOK-931): skipped on packs that list it in bakedFixes.
import {bakedFix} from './baked-fixes'

type Pair=[number,number]
type Path=[number,...Pair[][]]

// World metres. Every other deck in this tile lies above 151 m.
const SLABS:{level:number; min:Pair; max:Pair}[]=[
  {level:149.59,min:[-86.6,85.6],max:[-66.8,107.6]},
  {level:147.57,min:[-61,40.5],max:[-45.1,60.6]},
]
// Bounds in centimetres local to the tile; the first three lie wholly on the lower road's paving.
// The fourth was graded to the flat north slab and floats over the bank paving.
const FOOTWAYS=['13712,17254,14817,17801','21599,5211,22654,5875','18680,9974,19503,10571','20733,4871,21715,5437']

// Tile 103_38, west interchange: two footway slivers left across the open ramp mouths (IDOK-804).
const MOUTH_FOOTWAYS=['15257,21092,16229,21465','14235,24801,15227,25223']

export function isJiefangMouthTile(x:number,z:number){return x===-512&&z===-256&&!bakedFix('jiefang-stairs')}

export function isJiefangStairTile(x:number,z:number){return x===-256&&z===0&&!bakedFix('jiefang-stairs')}

export function dropStairSlabs(deck:Float32Array,thin:Set<number>,asphalt:number[]){
  const kept:number[]=[],newThin=new Set<number>(),newAsphalt:number[]=[],paved=new Set(asphalt)
  for(let at=0;at<deck.length;at+=9){
    if(SLABS.some(({level,min,max})=>[0,3,6].every(corner=>{
      const x=deck[at+corner]-256,y=deck[at+corner+1],z=deck[at+corner+2]
      return Math.abs(y-level)<.03&&x>min[0]&&x<max[0]&&z>min[1]&&z<max[1]
    })))continue
    const face=kept.length/9
    if(thin.has(at/9))newThin.add(face)
    if(paved.has(at/9))newAsphalt.push(face)
    for(let i=0;i<9;i++)kept.push(deck[at+i])
  }
  return {deck:Float32Array.from(kept),thin:newThin,asphalt:newAsphalt}
}

/** Drops the slivers the west ramp mouths now pave over. */
export function dropMouthFootways(paths:Path[],lower?:[number,...unknown[]]|null){
  return dropRoadFootways(paths,lower,MOUTH_FOOTWAYS)
}

/** Removes the footways in place. `lower` starts with the index of the first lower-road path. */
export function dropRoadFootways(paths:Path[],lower?:[number,...unknown[]]|null,footways=FOOTWAYS){
  let removed=0
  for(let index=paths.length-1;index>=0;index--){
    const [kind,shell,...holes]=paths[index]
    if(kind!==1||!shell?.length||holes.length||(lower&&index>=lower[0]))continue
    const xs=shell.map(point=>point[0]),zs=shell.map(point=>point[1])
    if(!footways.includes([Math.min(...xs),Math.min(...zs),Math.max(...xs),Math.max(...zs)].join()))continue
    paths.splice(index,1);removed++
  }
  if(lower)lower[0]-=removed
  return removed
}
