// IDOK-908: the drawn surface a traffic lane runs on, station by station.
//
// A lane belongs to its street: the carriageway triangles of the drawn street
// mesh (street-worker.ts), never a deck, a landmark road or a tunnel floor,
// which are other ways' structures (those ways' lanes carry a `floor` profile
// or are grade separated, and are not handled here). Where the street mesh is
// drawn in one layer at a station, that layer is the lane's. Where it is drawn
// in several (a layered road over a covered one), the lane's layer is tracked
// from its unambiguous stations, from both ends; the station is unsure when
// neither end reaches it, or the two ends reach different layers.
//
// Bridge lanes without a `floor` profile (`gradeSeparated: linear`) follow the deck triangles where a deck is
// drawn and the street at their approaches; tunnel lanes without one are left alone.
//
// A lane is `layerUnsure` (IDOK-864) when any station is unsure, or when
// another paved surface (deck, landmark road, tunnel floor) lies 0.5-1.8 m
// from its layer: there the runtime cannot tell the layers apart by height,
// so the lane keeps its baked pose. Bridge lanes on a deck are marked too
// (scripts/lane-drawn-heights.ts): the drawn reader does not see decks.
import type {vehicleLayers} from './vehicle-surface'

type Layers=ReturnType<typeof vehicleLayers>
export const SLOPE=52*Math.PI/180 // walk/config.ts slope
/** Surfaces this close are one layer, seen at its top. */
export const MERGE=.5
/** Another paved surface this close to the lane's layer (and farther than MERGE) makes its layer unsure at runtime. */
export const STACK=1.8
/** Ground hiding the street by at most this much is the surface seen. */
const HIDDEN=1

function clusters(ys:number[]){
  const sorted=ys.filter(Number.isFinite).sort((a,b)=>b-a),out:number[]=[]
  for(const y of sorted)if(!out.length||out[out.length-1]-y>MERGE)out.push(y)
  return out // tops, descending
}

export type Station={d:number,x:number,z:number,street:number[],deck:number[],other:number[],terrain:number}
export type OwnLayer={
  /** The lane's own surface at each station; undefined where no street is drawn or the layer is unsure. */
  y:(number|undefined)[],
  /** Stations with several street layers that neither end reached, or that the two ends disagree on. */
  unsure:number[],
  /** Stations where another paved surface lies within STACK of the lane's layer. */
  stacked:number[],
  stations:Station[],
}

export function laneFrame(lane,nodes:Map<number,any>){
  const start=nodes.get(lane.from),end=nodes.get(lane.to)
  const length=Math.hypot(end.x-start.x,end.z-start.z)
  const dx=(end.x-start.x)/length,dz=(end.z-start.z)/length
  // Same convention as the grounding audit: `right` metres to the right of the lane centre.
  const at=(along:number,right=0):[number,number]=>[start.x+dx*along+dz*(right-lane.offset),start.z+dz*along-dx*(right-lane.offset)]
  return {start,end,length,dx,dz,at}
}

export function stationsAt(layers:Layers,at:(d:number)=>[number,number],distances:number[]):Station[]{
  return distances.map(d=>{
    const [x,z]=at(d),l=layers(x,z)
    const other=[...l.tunnel,...l.landmark.filter(([,slope])=>slope<=SLOPE).map(([y])=>y)]
    return {d,x,z,street:clusters(l.road),deck:clusters(l.deck),other:clusters(other),terrain:l.terrain}
  })
}

/** The street layer the lane is on at each station (see the header). */
/** `refs`: the lane's baked heights at the stations, if any. A station whose baked height lies on another paved
 * surface (within 1 m of it, and more than 1 m from the street) is on that structure, not on the street drawn below
 * or above it: it is left out and counted unsure. */
export function ownLayer(stations:Station[],refs?:number[],bridge=false):OwnLayer{
  const n=stations.length
  // A bridge lane (OSM bridge without a `floor` profile, `gradeSeparated: linear`) is on the deck where one is drawn,
  // on the street at its approaches; a street lane is on the street, and a deck is another way's.
  const own=(s:Station)=>bridge&&s.deck.length?s.deck:s.street
  const others=(s:Station)=>bridge&&s.deck.length?[...s.street,...s.other]:[...s.deck,...s.other]
  const track=(order:number[])=>{
    const out:(number|undefined)[]=new Array(n).fill(undefined)
    let prev:number|undefined,prevD=0
    for(const i of order){
      const street=own(stations[i]),d=stations[i].d
      if(!street.length)continue
      if(street.length===1){out[i]=street[0];prev=street[0];prevD=d;continue}
      if(prev===undefined)continue
      // A lane climbs at most ~25% between stations, plus the street's own crossfall.
      const reach=.35+.25*Math.abs(d-prevD)
      const near=street.filter(y=>Math.abs(y-prev!)<=reach)
      if(near.length!==1){prev=undefined;continue} // lost: re-seed at the next single layer
      out[i]=near[0];prev=near[0];prevD=d
    }
    return out
  }
  const index=[...Array(n).keys()]
  const forward=track(index),backward=track(index.slice().reverse())
  const y:(number|undefined)[]=[],unsure:number[]=[],stacked:number[]=[]
  for(let i=0;i<n;i++){
    const s=stations[i],f=forward[i],b=backward[i]
    const layers=own(s),other=others(s)
    let mine:number|undefined
    if(layers.length>1&&(f===undefined&&b===undefined||f!==undefined&&b!==undefined&&Math.abs(f-b)>.05))unsure.push(i)
    else mine=f??b
    const ref=refs?.[i]
    if(mine!==undefined&&ref!==undefined&&Math.abs(mine-ref)>1&&other.some(o=>Math.abs(o-ref)<=1)){mine=undefined;unsure.push(i)}
    if(mine!==undefined){
      // Ground drawn just above the street hides it: the car is seen on the ground.
      if(s.terrain>mine&&s.terrain-mine<=HIDDEN)mine=s.terrain
      if(other.some(o=>Math.abs(o-mine!)>MERGE&&Math.abs(o-mine!)<=STACK))stacked.push(i)
    }
    y.push(mine)
  }
  return {y,unsure,stacked,stations}
}
