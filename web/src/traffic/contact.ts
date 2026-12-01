import {KNOCK_SPEED,startKnock,type Knock} from './knock.ts'
export type Solid={
  x:number,y:number,z:number,yaw:number,halfWidth:number,halfLength:number,height:number,
  holdUntil?:number,knock?:Knock,
  speed?:number,ux?:number,uz?:number,
  isBus?:boolean,isDwelling?:boolean,busId?:string,
  kind?:string,waitingForSignal?:boolean,onCrosswalk?:boolean,
}
type Point={x:number,y:number,z:number}
export const cellKey=(col:number,row:number)=>col*65536+row
type Visit=(x:number,z:number,callback:(solid:Solid)=>void)=>void
export class SolidGrid {
  revision=0
  private bins=new Map<number,Set<Solid>>()
  add(solid:Solid){
    this.revision++
    const keys:number[]=[]
    for(let east=Math.floor((solid.x-7)/16);east<=Math.floor((solid.x+7)/16);east++)for(let south=Math.floor((solid.z-7)/16);south<=Math.floor((solid.z+7)/16);south++){
      const key=cellKey(east,south);let bin=this.bins.get(key)
      if(!bin){bin=new Set();this.bins.set(key,bin)}bin.add(solid);keys.push(key)
    }
    return ()=>{this.revision++;for(const key of keys){const bin=this.bins.get(key);if(bin?.delete(solid)&&!bin.size)this.bins.delete(key)}}
  }
  touch(){this.revision++}
  clear(){this.revision++;this.bins.clear()}
  near:Visit=(x,z,callback)=>{
    const bin=this.bins.get(cellKey(Math.floor(x/16),Math.floor(z/16)));if(bin)for(const solid of bin)callback(solid)
  }
  hasNearby(x:number,z:number){return this.bins.size!==0&&this.bins.has(cellKey(Math.floor(x/16),Math.floor(z/16)))}
}
export const pickups=new SolidGrid(),curbside=new SolidGrid()
export const nearStatic=(x:number,z:number)=>pickups.hasNearby(x,z)||curbside.hasNearby(x,z)
export const staticSolids:Visit=(x,z,callback)=>{pickups.near(x,z,callback);curbside.near(x,z,callback)}
let visit:Visit|undefined
export function useTrafficSolids(source?:Visit){visit=source}
export const visitTrafficSolids:Visit=(x,z,callback)=>{visit?.(x,z,callback)}
let pedVisit:Visit|undefined
export function useTrafficPedestrians(source?:Visit){pedVisit=source}
export const visitTrafficPedestrians:Visit=(x,z,callback)=>{pedVisit?.(x,z,callback)}
const activeBusList:Solid[]=[]
export function syncRegisteredBusSolid(solid:Solid):void{
  if(!activeBusList.includes(solid))activeBusList.push(solid)
}
export function clearRegisteredBusSolids():void{
  activeBusList.length=0
}
export function getActiveBusSolids():readonly Solid[]{
  return activeBusList
}
export const contactSamples:number[]=[]
let sampling=false,sampleIndex=0
export function sampleContacts(enabled:boolean){sampling=enabled}

export function resolveContact(point:Point,footY:number,yaw:number,width:number,length:number,source=visit,canPush?:(point:Point,dx:number,dz:number,yaw:number,length:number)=>boolean){
  const start=sampling?performance.now():0
  let hit=false
  source?.(point.x,point.z,solid=>{
    if(solid.knock)return
    if(footY>=solid.y+solid.height||footY+1.5<=solid.y)return
    const dx=point.x-solid.x,dz=point.z-solid.z
    const reach=width+length+solid.halfWidth+solid.halfLength
    if(dx*dx+dz*dz>reach*reach)return
    const cs=Math.cos(solid.yaw),sn=Math.sin(solid.yaw)
    let pushX=0,pushZ=0
    if(!length){
      const lateral=dx*cs-dz*sn,along=dx*sn+dz*cs
      const gapW=Math.abs(lateral)-solid.halfWidth,gapL=Math.abs(along)-solid.halfLength
      const outerW=Math.max(0,gapW),outerL=Math.max(0,gapL),distance=Math.hypot(outerW,outerL)
      if(distance>=width)return
      const stepW=(distance?outerW/distance*(width-distance):gapW>=gapL?width-gapW:0)*(lateral<0?-1:1)
      const stepL=(distance?outerL/distance*(width-distance):gapL>gapW?width-gapL:0)*(along<0?-1:1)
      pushX=stepW*cs+stepL*sn;pushZ=-stepW*sn+stepL*cs
    }else{
      const cp=Math.cos(yaw),sp=Math.sin(yaw)
      let min=Infinity
      for(const [ax,az] of [[cs,-sn],[sn,cs],[cp,-sp],[sp,cp]]){
        const center=dx*ax+dz*az
        const depth=width*Math.abs(cp*ax-sp*az)+length*Math.abs(sp*ax+cp*az)+solid.halfWidth*Math.abs(cs*ax-sn*az)+solid.halfLength*Math.abs(sn*ax+cs*az)-Math.abs(center)
        if(depth<=0)return
        if(depth<min){min=depth;pushX=ax*depth*(center<0?-1:1);pushZ=az*depth*(center<0?-1:1)}
      }
    }
    if(!canPush||canPush(point,pushX,pushZ,yaw,length)){point.x+=pushX;point.z+=pushZ}
    hit=true
    solid.holdUntil=Math.max(solid.holdUntil??0,performance.now()+250)
  })
  if(sampling)contactSamples[sampleIndex++%1024]=performance.now()-start
  return hit
}

type Rider=Solid&{kind?:string,speed?:number,scale?:number,leaving?:boolean}
let riders:Visit|undefined
/** The two-wheelers a car may throw: the street traffic's own, never those of a duty scene. */
export function useKnockableRiders(source?:Visit){riders=source}
/**
 * IDOK-649: throws every two-wheeler the player's car has driven into fast enough. `reach(x,z,ux,uz,y)` gives the
 * free distance in front of a wall. Returns the hardest closing speed, 0 when nobody was thrown.
 */
export function knockRiders(point:Point,footY:number,yaw:number,width:number,length:number,vx:number,vz:number,reach:(x:number,z:number,ux:number,uz:number,y:number)=>number){
  let hardest=0
  riders?.(point.x,point.z,(solid:Rider)=>{
    if(solid.kind!=='scooter'||solid.knock||solid.leaving||(solid.scale??1)<.6)return
    const dx=solid.x-point.x,dz=solid.z-point.z,far=Math.hypot(dx,dz)||1
    const speed=solid.speed??0
    const rx=vx-Math.sin(solid.yaw)*speed,rz=vz-Math.cos(solid.yaw)*speed
    const closing=Math.hypot(rx,rz)
    // The car itself must be moving into the rider: being run into while standing throws nobody.
    if(closing<KNOCK_SPEED||Math.hypot(vx,vz)<KNOCK_SPEED||vx*dx+vz*dz<=0||rx*dx+rz*dz<=0)return
    if(!resolveContact({...point},footY,yaw,width,length,(_x,_z,visitOne)=>visitOne(solid)))return
    const ux=.8*rx/closing+.2*dx/far,uz=.8*rz/closing+.2*dz/far,norm=Math.hypot(ux,uz)||1
    const free=Math.max(0,reach(solid.x,solid.z,ux/norm,uz/norm,solid.y)-1)
    solid.knock=startKnock(solid,{vx:ux/norm*closing,vz:uz/norm*closing,side:dz*vx-dx*vz>=0?1:-1,reach:free})
    hardest=Math.max(hardest,closing)
  })
  return hardest
}
