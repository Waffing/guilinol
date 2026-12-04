import {Color,Vector3} from 'three'
import style from '../../pipeline/railway-style.json'
import {look} from './look/config'

/** Local x,z,y at both ends in cm, chainage in cm, flags and optional portal bits. */
export type RailSection=[number,number,number,number,number,number,number,number,number?]
/** Local centimetre endpoints and the finished crossing pavement elevation in metres. */
export type CrossingPanel=[number,number,number,number,number]
export type CrossingSign=[number,number,number,number]
type Box=(x:number,y:number,z:number,w:number,h:number,d:number,yaw:number,tint:Color,pitch?:number)=>void
// Surface 11 is running-rail steel the far shader drops. Ballast bed tops carry
// their across-track position as surface 12..244, read by the far bed texture.
export type RailFace=(a:Vector3,b:Vector3,c:Vector3,color:Color,along:number[],kind:number|number[])=>void
export const RAIL_STEEL=11,BED_LEFT=12,BED_RIGHT=244
const ballast=new Color(style.ballast),steel=new Color(style.steel),panel=new Color(style.panel)
const pole=new Color(style.pole),wire=new Color(style.wire),fence=new Color(style.fence)
const crossingSteel=new Color(style.crossingSteel),flangeway=new Color(style.flangeway)
const sleeper=new Color(style.sleeper),warning=new Color(style.warning),concrete=new Color(look.bridgeSide)
const BRIDGE=1,TUNNEL=2,ELECTRIC=4,FENCE=8,LEVEL=16,RESERVED=32,PAINTED=64,GALLERY=128

export function railwayGeometry(sections:RailSection[],signs:CrossingSign[],ground:(x:number,z:number)=>number,
  roadLevel:(x:number,z:number,fallback:number)=>number,face:RailFace,box:Box,levelFace:(a:Vector3,b:Vector3,c:Vector3,color:Color,h:number,painted:boolean)=>void, inspectSlope?:(a:Vector3,b:Vector3,c:Vector3)=>void, panels:CrossingPanel[]=[], sleeperBox:Box=box, slopeCut?:(a:Vector3,b:Vector3,c:Vector3)=>Vector3[][]){
  const barriers:number[]=[]
  const fittedPanel=(ax:number,az:number,bx:number,bz:number)=>panels.find(p=>p[0]===ax && p[1]===az && p[2]===bx && p[3]===bz)
  // Where a level crossing turns at an OSM node, both sides share one mitred
  // cross-section so the paving bands and rails meet edge to edge (IDOK-843).
  // Fitted panels keep their surveyed square ends.
  type End={nx:number,nz:number,level:boolean}
  const joints=new Map<string,End[]>(),degree=new Map<string,number>()
  const MITRE_MAX=20*Math.PI/180
  if(sections.some(s=>s[7]&LEVEL))for(const [ax,az,ay,bx,bz,by,,flags] of sections){
    // Every section touching a node counts, so a turnout is never mitred from one side only.
    for(const key of [`${ax},${az},${ay}`,`${bx},${bz},${by}`])degree.set(key,(degree.get(key)??0)+1)
    const len=Math.hypot(bx-ax,bz-az)
    if(len<50 || flags&TUNNEL || fittedPanel(ax,az,bx,bz))continue  // cm
    const nx=(az-bz)/len,nz=(bx-ax)/len
    for(const [px,pz,py,sign] of [[ax,az,ay,1],[bx,bz,by,-1]]){
      const key=`${px},${pz},${py}`
      joints.set(key,[...joints.get(key)??[],{nx:sign*nx,nz:sign*nz,level:!!(flags&LEVEL)}])
    }
  }
  for(const [ax,az,ay,bx,bz,by,chainage,flags,ends=0] of sections){
    const fitted=flags&LEVEL ? fittedPanel(ax,az,bx,bz) : undefined
    const x=ax/100,z=az/100,dx=(bx-ax)/100,dz=(bz-az)/100
    const len=Math.hypot(dx,dz)
    if(len<.005)continue
    const nx=-dz/len,nz=dx/len,yaw=-Math.atan2(dz,dx)
    // Offset direction at each end: the plain normal, or the mitre shared with
    // the one continuing section at that node when either side is a crossing.
    const mitre=(key:string,sign:number):[number,number]=>{
      // Only a plain two-section node turning by at most 20 degrees: a branch
      // (turnout or second track sharing the node) keeps square ends on every side.
      if(fitted || len<.5 || degree.get(key)!==2)return [nx,nz]
      for(const other of joints.get(key)??[]){
        if(!(flags&LEVEL) && !other.level)continue
        const tx=-sign*other.nx,tz=-sign*other.nz,dot=nx*tx+nz*tz
        if(dot<Math.cos(MITRE_MAX))continue  // includes this section itself (dot -1)
        return [(nx+tx)/(1+dot),(nz+tz)/(1+dot)]
      }
      return [nx,nz]
    }
    const [lx,lz]=mitre(`${ax},${az},${ay}`,1),[rx,rz]=mitre(`${bx},${bz},${by}`,-1)
    const at=(t:number,offset:number,h:number)=>{
      const east=x+t*dx+(lx+(rx-lx)*t)*offset,south=z+t*dz+(lz+(rz-lz)*t)*offset
      const y=(ay+(by-ay)*t)/100
      return new Vector3(east,(fitted?fitted[4]:(flags&LEVEL)?roadLevel(east,south,flags&PAINTED?ground(east,south):y):y)+h,south)
    }
    function strip(left:number,right:number,hLeft:number,hRight:number,color:Color,kind=7){
      const count=flags&LEVEL?Math.ceil(len/.5):1
      for(let k=0;k<count;k++){
        const t=k/count,u=(k+1)/count
        const a=at(t,left,hLeft),b=at(u,left,hLeft),c=at(u,right,hRight),d=at(t,right,hRight)
        const s=chainage/100+t*len,e=chainage/100+u*len
        if((flags&LEVEL) && !fitted){
          levelFace(a,c,b,color,hLeft,!!(flags&PAINTED))
          levelFace(a,d,c,color,hLeft,!!(flags&PAINTED))
        }else{
          face(a,c,b,color,[s,e,e],kind===8?[BED_LEFT,BED_RIGHT,BED_LEFT]:kind)
          face(a,d,c,color,[s,s,e],kind===8?[BED_LEFT,BED_RIGHT,BED_RIGHT]:kind)
        }
      }
    }
    function ballastSide(side:number,width:number){
      const left=at(0,side*width,-.22),right=at(1,side*width,-.22)
      const toe=(p:Vector3)=>{
        const span=Math.max(.52,(p.y-ground(p.x,p.z))*style.ballastSlope)
        const east=p.x+side*nx*span,south=p.z+side*nz*span
        return new Vector3(east,ground(east,south)-.03,south)
      }
      const a=toe(left),b=toe(right)
      for(const tri of [[left,right,b],[left,b,a]]){
        const [p,q,r]=tri
        for(const poly of slopeCut?.(p,q,r)??[tri]){
          for(let i=1;i+1<poly.length;i++){
            face(poly[0],poly[i],poly[i+1],ballast,[0,0,0],7)
            inspectSlope?.(poly[0],poly[i],poly[i+1])
          }
        }
      }
    }
    const beam=(offset:number,h:number,size:number,depth:number,color:Color)=>{
      const mid=at(.5,offset,h)
      box(mid.x,mid.y,mid.z,len,size,depth,yaw,color,Math.atan2((by-ay)/100,len))
    }
    if((flags&TUNNEL) && !(flags&GALLERY)){
      for(const [bit,t] of [[1,0],[2,1]]){
        if(!(ends&bit))continue
        for(const side of [-1,1]){
          const p=at(t,side*2.55,0),base=ground(p.x,p.z)
          box(p.x,(base+p.y+6.8)/2,p.z,.85,Math.max(.2,p.y+6.8-base),.55,yaw,concrete)
        }
        const p=at(t,0,6.9);box(p.x,p.y,p.z,.85,.55,5.65,yaw,concrete)
      }
      continue
    }
    if(fitted){
      // Three flush slabs leave a flangeway beside each steel head. Fill the
      // slot below the rail, and carry the exposed slab edges down to ballast.
      const inner=style.gauge/2, outer=inner+style.headWidth, width=style.ballastHalfWidth
      strip(-width,width,-.07,-.07,ballast)
      strip(-width,-outer-.015,.003,.003,panel)
      strip(-inner+.045,inner-.045,.003,.003,panel)
      strip(outer+.015,width,.003,.003,panel)
      for(const side of [-1,1]){
        strip(side*width,side*width,.003,-.22,concrete)
        ballastSide(side,width)
      }
    }else if(flags&LEVEL){
      // Paving, rail head and flangeway as adjacent bands at one level: the
      // steel no longer floats on a full-width slab (IDOK-843).
      const g=style.gauge/2,w=style.headWidth,f=style.flangewayWidth
      const bands:[number,number,Color][]=[
        [-1.7,-g-w,panel],[-g-w,-g,crossingSteel],[-g,-g+f,flangeway],
        [-g+f,g-f,panel],[g-f,g,flangeway],[g,g+w,crossingSteel],[g+w,1.7,panel],
      ]
      for(const [lo,hi,tint] of bands)strip(lo,hi,.009,.009,tint)
    }else{
      const bed=style.ballastHalfWidth
      strip(-bed,bed,-.22,-.22,ballast,8)
      for(const side of [-1,1]){
        if(flags&BRIDGE){
          strip(side*bed,side*2.05,-.22,-.48,ballast)
          strip(side*2.05,side*2.05,-.48,-1.2,concrete)
        }else if(!(flags&GALLERY)){
          ballastSide(side,bed)
        }
      }
      if(flags&BRIDGE)strip(-2.05,2.05,-1.2,-1.2,concrete)
      const start=chainage/100
      // Sleeper boxes stop at 60 m; beyond that the mipmapped bed texture carries them.
      for(let s=Math.ceil((start-.00001)/style.sleeperSpacing)*style.sleeperSpacing;s<start+len-.00001;s+=style.sleeperSpacing){
        const p=at((s-start)/len,0,-.155)
        sleeperBox(p.x,p.y,p.z,.22,.13,2.55,yaw,sleeper)
      }
    }
    if(!(flags&LEVEL) || fitted)for(const side of [-1,1]){
      const inner=side*style.gauge/2,outer=inner+side*style.headWidth
      const kind=fitted?7:RAIL_STEEL
      strip(inner,outer,.009,.009,steel,kind)
      if(!(flags&LEVEL))strip(outer,outer,.009,-.095,steel,kind)
    }
    if(flags&ELECTRIC && !(flags&LEVEL))beam(0,6.1,.027,.027,wire)
    if(flags&(RESERVED|LEVEL|GALLERY))continue
    const start=chainage/100
    const postAt=Math.ceil(start/style.mastSpacing)*style.mastSpacing
    if(postAt<start+len && flags&(BRIDGE|ELECTRIC)){
      const t=(postAt-start)/len
      if(flags&BRIDGE){
        const p=at(t,0,-1.2),base=ground(p.x,p.z)
        if(p.y>base)box(p.x,(base+p.y)/2,p.z,1.15,p.y-base,1.7,yaw,concrete)
      }
      if(flags&ELECTRIC){
        const p=at(t,3,0),base=flags&BRIDGE?p.y-1.2:ground(p.x,p.z)
        // Bridge masts sit on the deck edge.
        if(flags&BRIDGE){p.x-=nx*1.1;p.z-=nz*1.1}
        box(p.x,(base+p.y+6.4)/2,p.z,.19,p.y+6.4-base,.2,yaw,pole)
        const arm=at(t,flags&BRIDGE?.95:1.5,6.18)
        box(arm.x,arm.y,arm.z,.1,.10,flags&BRIDGE?2:3.1,yaw,pole)
      }
    }
    if(flags&FENCE && !(flags&BRIDGE)){
      for(const side of [-1,1]){
        const a=at(0,side*3.5,0),b=at(1,side*3.5,0)
        a.y=ground(a.x,a.z);b.y=ground(b.x,b.z)
        barriers.push(a.x,a.y,a.z,b.x,b.y,b.z)
        const topA=a.clone();topA.y+=1.4
        const topB=b.clone();topB.y+=1.4
        face(a,topB,b,fence,[0,len,len],9);face(a,topA,topB,fence,[0,0,len],9)
        box(a.x,a.y+.7,a.z,.065,1.4,.065,yaw,pole)
      }
    }
  }
  for(const [cx,cz,,angle] of signs){
    const x=cx/100,z=cz/100,y=ground(x,z),yaw=-angle/1000
    box(x,y+1.2,z,.1,2.4,.1,yaw,pole)
    box(x,y+2.12,z,.08,.55,.92,yaw,warning)
    const gateX=x+.38*Math.sin(yaw),gateZ=z+.38*Math.cos(yaw)
    box(gateX,ground(gateX,gateZ)+1.45,gateZ,.09,2.9,.09,yaw,warning)
  }
  return Float32Array.from(barriers)
}
