// Minzu Road passes under the Hengyang-Liuzhou railway beside Ximen market in a concrete box underpass (IDOK-689).
// OSM carries two single-track rail bridges (ways 221882704, 259082274) over four parallel road ways, so the packed
// world only draws two bare decks. The road grade and the rail grade already leave 4.5 m of headroom; this module
// adds the walls, roof, portals and wing walls around them and clears the street furniture they replace.
import {Color,Vector3} from 'three'
import {bakedFix} from './baked-fixes'

const TILE=[-2560,768] as const
export function isMinzuUnderpassTile(x:number,z:number){return x===TILE[0]&&z===TILE[1]}

// Road frame: s runs east along Minzu Road, v runs south across it. The rails cross askew, so every portal line is
// s = const + SKEW * v.
const ORIGIN=[-2377-TILE[0],873-TILE[1]] as const
const U=[.9047,-.4262] as const,N=[.4262,.9047] as const
const SKEW=-.335
/** Half length of the box along the road: both decks plus a portal beam. */
const HALF=7.6
/** Outer faces of the abutments, and of the box across the road. */
const NORTH=-20.2,SOUTH=21.6
const SOFFIT=-1.26,TOP=-.5,BEAM=.5
const FOUNDATION=152.6
/** Ground beside the abutments, and the half thickness of the retaining walls. */
const GRADE=154.1,THICK=.25
/** Lines of the road-parallel retaining walls; nothing of the embankment shows between them. */
const RETAIN_NORTH=-19.3,RETAIN_SOUTH=20.7
/** Metres square to the track per metre along the road. */
const OBLIQUE=.9463
/** Walls between the cells [from, to] in v. They stand on the verges and the median, clear of every lane. */
const WALLS:readonly (readonly [number,number])[]=[[NORTH,-15.2],[-8.9,-8.1],[2.03,2.65],[13.4,14.15],[19.9,SOUTH]]
/** Motor and side cells that get ceiling lights, at their middle v. */
const CELLS=[-12,-3,6.7,17]
/** The four rail-bridge ends in world metres, and the side of the pair that the embankment falls towards. */
const ENDS:readonly (readonly [number,number,number])[]=[[-2376.05,851.2,1],[-2382.58,852.55,-1],[-2371.26,894.07,1],[-2377.21,896.12,-1]]
const ACROSS=[.9939,-.1104] as const

const concrete=new Color(0xa9a59a),shade=new Color(0x8d8a81),bedTop=new Color(0x736e63),soffit=new Color(0xf2efe6),yellow=new Color(0xe0ae32),black=new Color(0x2b2b2a)

type Point=readonly [number,number]
type Triangle=(a:Vector3,b:Vector3,c:Vector3,color:Color)=>void
type Box=(x:number,y:number,z:number,w:number,h:number,d:number,yaw:number,tint:Color,pitch?:number)=>void

const at=(s:number,v:number):Point=>[ORIGIN[0]+U[0]*(s+SKEW*v)+N[0]*v,ORIGIN[1]+U[1]*(s+SKEW*v)+N[1]*v]
/** Railhead along the pair; both tracks share it within 2 cm. */
const railhead=(v:number)=>160.25-.0128*v
function frame(x:number,z:number){
  const dx=x-ORIGIN[0],dz=z-ORIGIN[1],v=dx*N[0]+dz*N[1]
  return [dx*U[0]+dz*U[1]-SKEW*v,v] as const
}
const yawAlong=-Math.atan2(U[1],U[0])
const skewX=U[0]*SKEW+N[0],skewZ=U[1]*SKEW+N[1]
const yawPortal=-Math.atan2(skewZ,skewX),perV=Math.hypot(skewX,skewZ)

/** Underside of the railway deck in world metres; anything above it is over the underpass, not in it. */
export const MINZU_SOFFIT_Y=158.7

/** True where the structure replaces a lamp, hedge, planter or median rail. Parked bikes (decor 3) stay. */
export function insideMinzuUnderpass(x:number,z:number,margin=0){
  const [s,v]=frame(x,z)
  return Math.abs(s)<HALF+margin&&v>NORTH&&v<SOUTH
}

type Placed=readonly number[]
/** Drops the lamps, planters and dividers that would stand inside the walls. Coordinates are tile-local decimetres. */
export function clearMinzuUnderpass<T extends Placed>(items:readonly T[],offset:0|1,margin:number){
  // Baked by pipeline/fixes/street-clearance.json (IDOK-931) on newer packs.
  if(bakedFix('street-clearance'))return items.slice()
  return items.filter(item=>!insideMinzuUnderpass(item[offset]/10,item[offset+1]/10,margin))
}

function prism(face:Triangle,ring:readonly Point[],low:readonly number[],high:readonly number[],color:Color,top=color){
  let area=0
  ring.forEach(([x,z],i)=>{const [u,w]=ring[(i+1)%ring.length];area+=x*w-z*u})
  // Positive area in x,z winds downwards, so walk the ring backwards for outward faces.
  const order=ring.map((_,i)=>i);if(area>0)order.reverse()
  const b=order.map(i=>new Vector3(ring[i][0],low[i],ring[i][1])),t=order.map(i=>new Vector3(ring[i][0],high[i],ring[i][1]))
  const count=order.length
  for(let i=1;i+1<count;i++){face(t[0],t[i],t[i+1],top);face(b[0],b[i+1],b[i],color)}
  for(let i=0;i<count;i++){const j=(i+1)%count;face(b[i],b[j],t[j],color);face(b[i],t[j],t[i],color)}
}
const quad=(s0:number,s1:number,v0:number,v1:number):Point[]=>[at(s0,v0),at(s1,v0),at(s1,v1),at(s0,v1)]
const levels=(v0:number,v1:number,offset:number)=>[railhead(v0)+offset,railhead(v0)+offset,railhead(v1)+offset,railhead(v1)+offset]

/** Draws the box and returns cuboids [cx,cy,cz,hx,hy,hz,yaw] in the road-barrier layout. */
export function emitMinzuUnderpass(face:Triangle,box:Box,lampHead:Color){
  const bars:number[]=[]
  const solid=(v0:number,v1:number,s0:number,s1:number,low:number,high:number)=>{
    const [x,z]=at((s0+s1)/2,(v0+v1)/2)
    bars.push(x,(low+high)/2,z,(s1-s0)/2,(high-low)/2,(v1-v0)/2,yawAlong)
  }
  for(const [v0,v1] of WALLS){
    const base=Array(4).fill(FOUNDATION)
    // Walls stop inside the portal beams so no two faces share a plane.
    prism(face,quad(-HALF+.02,HALF-.02,v0,v1),base,levels(v0,v1,SOFFIT+.02),v1-v0>1?concrete:shade)
    for(let v=v0;v<v1-.01;v+=3){const end=Math.min(v1,v+3);solid(v,end,-HALF,HALF,FOUNDATION,railhead(v)+SOFFIT)}
  }
  for(let v=NORTH;v<SOUTH-.01;v+=3){
    const end=Math.min(SOUTH,v+3),mid=(v+end)/2
    solid(v,end,-HALF,HALF,railhead(mid)+SOFFIT,railhead(mid)+TOP)
  }
  prism(face,quad(-HALF+.02,HALF-.02,NORTH,SOUTH),levels(NORTH,SOUTH,SOFFIT),levels(NORTH,SOUTH,TOP),soffit,bedTop)
  for(const side of [-1,1]){
    const s0=side>0?HALF-BEAM:-HALF,s1=side>0?HALF:-HALF+BEAM
    prism(face,quad(s0,s1,NORTH,SOUTH),levels(NORTH,SOUTH,SOFFIT-.02),levels(NORTH,SOUTH,.35),concrete)
    // Coping and a warning band on the lintel of every cell.
    const copeS=side*(HALF-BEAM/2),span=SOUTH-NORTH
    const [cx,cz]=at(copeS,(NORTH+SOUTH)/2)
    box(cx,railhead((NORTH+SOUTH)/2)+.4,cz,span*perV,.1,BEAM+.2,yawPortal,shade,-Math.atan2(.0128,perV))
    for(let w=0;w+1<WALLS.length;w++){
      const from=WALLS[w][1],to=WALLS[w+1][0],count=Math.round((to-from)/.8),step=(to-from)/count
      for(let i=0;i<count;i++){
        const v=from+(i+.5)*step,[x,z]=at(side*(HALF+.02),v)
        box(x,railhead(v)+SOFFIT+.17,z,step*perV,.3,.06,yawPortal,i%2?black:yellow)
      }
    }
    // Warning bands on the pier noses that face traffic.
    for(const [v0,v1] of WALLS.slice(1,-1)){
      const [x,z]=at(side*HALF,(v0+v1)/2)
      for(let i=0;i<5;i++)box(x,154.75+i*.28,z,.06,.28,v1-v0+.04,yawAlong,i%2?black:yellow)
    }
  }
  for(const v of CELLS)for(const s of [-4.8,0,4.8]){
    const [x,z]=at(s,v);box(x,railhead(v)+SOFFIT-.04,z,1.4,.08,.24,yawAlong,lampHead)
  }
  // Retaining walls that close the ends of the embankments beside the abutments. Where the embankment end leans
  // over the sidewalk (north-east, south-west) the wall follows the road; elsewhere it stays square to the track.
  const retain=(x:number,z:number,dx:number,dz:number,from:number,to:number,h0:number,h1:number)=>{
    const nx=-dz*THICK,nz=dx*THICK
    const ring:Point[]=[[x+dx*from-nx,z+dz*from-nz],[x+dx*to-nx,z+dz*to-nz],[x+dx*to+nx,z+dz*to+nz],[x+dx*from+nx,z+dz*from+nz]]
    prism(face,ring,Array(4).fill(FOUNDATION),[h0,h1,h1,h0],concrete)
    const steps=h0===h1?1:4
    for(let i=0;i<steps;i++){
      const a=from+(to-from)*i/steps,b=from+(to-from)*(i+1)/steps,h=h0+(h1-h0)*(i+.5)/steps,mid=(a+b)/2
      bars.push(x+dx*mid,(FOUNDATION+h)/2,z+dz*mid,(b-a)/2,(h-FOUNDATION)/2,THICK,-Math.atan2(dz,dx))
    }
  }
  for(const [wx,wz,side] of ENDS){
    const x=wx-TILE[0],z=wz-TILE[1],v=frame(x,z)[1],south=v>0?1:-1,top=railhead(v)-.2,fall=(top-GRADE)/1.75
    if(south===side){
      const dx=ACROSS[0]*side,dz=ACROSS[1]*side
      // The offset keeps the wall on the road side of the embankment end.
      const px=x+ACROSS[1]*THICK*south,pz=z-ACROSS[0]*THICK*south
      retain(px,pz,dx,dz,-1.7,2,top-.4,top-.4)
      retain(px,pz,dx,dz,2,2+fall,top,GRADE)
    }else{
      const [px,pz]=at(side*3.4,south>0?RETAIN_SOUTH:RETAIN_NORTH),dx=U[0]*side,dz=U[1]*side
      const bed=HALF-3.4,drop=(bed*OBLIQUE-1.7)/1.75
      retain(px,pz,dx,dz,bed-.3,(1.7+(top-GRADE)*1.75)/OBLIQUE,top-drop+.3,GRADE)
    }
  }
  return bars
}

// Corner = point, along, surface kind (ballast tops vary their kind across the bed).
type Corner=readonly [Vector3,number,number]
function clip(polygon:readonly Corner[],inside:(p:Vector3)=>number){
  const out:Corner[]=[]
  polygon.forEach(([p,along,kind],i)=>{
    const [q,next,nextKind]=polygon[(i+1)%polygon.length],a=inside(p),b=inside(q)
    if(a>=0)out.push([p,along,kind])
    if((a>0&&b<0)||(a<0&&b>0)){const t=a/(a-b);out.push([p.clone().lerp(q,t),along+(next-along)*t,kind+(nextKind-kind)*t])}
  })
  return out
}

type AlongFace=(a:Vector3,b:Vector3,c:Vector3,color:Color,along:number[],kind:number|number[])=>void
/** Keeps embankment slopes behind the retaining walls; they used to spill over the sidewalk. */
export function retainEmbankment(face:AlongFace):AlongFace{
  return (a,b,c,color,along,kind)=>{
    const frames=[a,b,c].map(p=>frame(p.x,p.z))
    const kinds=typeof kind==='number'?[kind,kind,kind]:kind
    const spills=kinds.every(k=>k<8.5||k>10.5)&&frames.some(([s])=>Math.abs(s)>HALF)&&frames.some(([,v])=>v>RETAIN_NORTH&&v<RETAIN_SOUTH)
    if(!spills||frames.some(([s,v])=>Math.abs(s)>40||Math.abs(v)>60))return face(a,b,c,color,along,kind)
    const s=(p:Vector3)=>frame(p.x,p.z)[0],v=(p:Vector3)=>frame(p.x,p.z)[1]
    const whole:Corner[]=[[a,along[0],kinds[0]],[b,along[1],kinds[1]],[c,along[2],kinds[2]]]
    // Over the box only the deck stays; a slope hanging below the soffit would cut through a cell.
    const mid=clip(clip(whole,p=>HALF-s(p)),p=>HALF+s(p)),box=clip(clip(mid,p=>v(p)-NORTH),p=>SOUTH-v(p))
    const pieces=[clip(box,p=>p.y-railhead(v(p))-SOFFIT),clip(mid,p=>NORTH-v(p)),clip(mid,p=>v(p)-SOUTH)]
    for(const side of [-1,1]){
      const bank=clip(whole,p=>side*s(p)-HALF)
      pieces.push(clip(bank,p=>v(p)-RETAIN_SOUTH),clip(bank,p=>RETAIN_NORTH-v(p)))
    }
    for(const piece of pieces)for(let i=1;i+1<piece.length;i++)
      face(piece[0][0],piece[i][0],piece[i+1][0],color,[piece[0][1],piece[i][1],piece[i+1][1]],typeof kind==='number'?kind:[piece[0][2],piece[i][2],piece[i+1][2]])
  }
}
