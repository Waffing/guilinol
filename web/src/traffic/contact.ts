import {KNOCK_SPEED,startKnock,type Knock} from './knock.ts'
import {checkWrite,currentWriter} from '../state-owner.ts'
export type Solid={
  x:number,y:number,z:number,yaw:number,halfWidth:number,halfLength:number,height:number,
  holdUntil?:number,knock?:Knock,
  speed?:number,ux?:number,uz?:number,
  isBus?:boolean,isDwelling?:boolean,
  /** IDOK-900: on a bus, it is crawling by itself (not held by a light or a vehicle ahead), so it may be passed. */
  crawling?:boolean,busId?:string,
  kind?:string,waitingForSignal?:boolean,onCrosswalk?:boolean,
  /** IDOK-753: on a bus, the path its front will sweep next ([x0,z0,x1,z1,…]); set while it asks a vehicle to yield. */
  path?:Float64Array,
  /** IDOK-753: on a bus, where its body will stand over the next few metres ([x,z,yaw,…]), for vehicles beside a bend. */
  sweep?:Float64Array,
  /** IDOK-753: on a street vehicle, the bus that has been held up by it and asks it to clear the bus path; renewed every bus frame. */
  yieldBus?:Solid,yieldBusTtl?:number,
}
type Point={x:number,y:number,z:number}
type KnockImpulse=Parameters<typeof startKnock>[1]
// IDOK-929：交通实体（含公交碰撞体）归 traffic。角色撞车、车撞人时只排命令，
// traffic 槽在自己的固定步开头 applyTrafficCommands() 统一写入；traffic 自己调用时立即生效。
const pendingHold=new Map<Solid,number>(),pendingKnock=new Map<Solid,KnockImpulse>()
export const trafficCommands={
  /** 让这辆车至少停到 untilMs（performance.now() 毫秒），等前面的人或车让开。 */
  hold(solid:Solid,untilMs:number){
    if(currentWriter()==='traffic'){solid.holdUntil=Math.max(solid.holdUntil??0,untilMs);return}
    pendingHold.set(solid,Math.max(pendingHold.get(solid)??0,untilMs))
  },
  /** 把骑手连车撞倒（IDOK-649 的被撞摔车）。已经倒地或排过队的忽略。 */
  knock(solid:Solid,impulse:KnockImpulse){
    if(solid.knock||pendingKnock.has(solid))return
    if(currentWriter()==='traffic'){solid.knock=startKnock(solid,impulse);return}
    pendingKnock.set(solid,impulse)
  },
  /** 已倒地或已排队待倒地。 */
  knocked:(solid:Solid)=>!!solid.knock||pendingKnock.has(solid),
}
/** 只由 traffic 槽调用：把排队的命令写进交通实体。 */
export function applyTrafficCommands(){
  if(!pendingHold.size&&!pendingKnock.size)return
  checkWrite('traffic.solids','traffic')
  for(const [solid,until] of pendingHold)solid.holdUntil=Math.max(solid.holdUntil??0,until)
  for(const [solid,impulse] of pendingKnock)if(!solid.knock)solid.knock=startKnock(solid,impulse)
  pendingHold.clear();pendingKnock.clear()
}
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
/** IDOK-811: a bus nobody is near leaves the registry, so 88 citywide buses cost the traffic scan nothing. */
export function dropRegisteredBusSolid(solid:Solid):void{
  const i=activeBusList.indexOf(solid)
  if(i>=0)activeBusList.splice(i,1)
}
export function clearRegisteredBusSolids():void{
  activeBusList.length=0
}
export function getActiveBusSolids():readonly Solid[]{
  return activeBusList
}
/**
 * IDOK-753: how far (m) a vehicle at x,z with this pose reaches into the lane a bus is about to sweep.
 * Mirrors the corridor of `probeAheadTrafficDistance` (bus/collision.ts) plus `margin`, so that a vehicle which
 * brings this to 0 is no longer seen as blocking by the bus. 0 when the bus has published no path.
 */
export function busPathIntrusion(bus:Solid,x:number,z:number,yaw:number,halfWidth:number,halfLength:number,margin=.25):number{
  let worst=0
  const sweep=bus.sweep
  if(sweep)for(let i=0;i+2<sweep.length;i+=3){
    const depth=boxOverlap(x,z,yaw,halfWidth+margin,halfLength+margin,sweep[i],sweep[i+1],sweep[i+2],bus.halfWidth,bus.halfLength)
    if(depth>worst)worst=depth
  }
  const path=bus.path
  if(!path||path.length<4)return worst
  const ux0=Math.sin(yaw),uz0=Math.cos(yaw)
  let best=Infinity,corridor=0
  for(let i=0;i+3<path.length;i+=2){
    const ax=path[i],az=path[i+1],sx=path[i+2]-ax,sz=path[i+3]-az,sl=Math.hypot(sx,sz)||1
    const ux=sx/sl,uz=sz/sl
    const raw=((x-ax)*ux+(z-az)*uz)/sl
    if(i===0&&raw<-.15/sl)continue
    const t=Math.max(0,Math.min(1,raw))
    const d=Math.hypot(x-(ax+sx*t),z-(az+sz*t))
    if(d<best){
      best=d
      const dot=ux0*ux+uz0*uz,absC=Math.abs(dot),absS=Math.sqrt(Math.max(0,1-absC*absC))
      corridor=bus.halfWidth+halfWidth*absC+halfLength*absS+(dot<-.5?.03:.10)+margin
    }
  }
  return best===Infinity?worst:Math.max(worst,corridor-best)
}
/** Penetration depth (m) of two yawed boxes, 0 when apart (separating-axis test). */
function boxOverlap(ax:number,az:number,ayaw:number,ahw:number,ahl:number,bx:number,bz:number,byaw:number,bhw:number,bhl:number){
  const ca=Math.cos(ayaw),sa=Math.sin(ayaw),cb=Math.cos(byaw),sb=Math.sin(byaw)
  const dx=ax-bx,dz=az-bz
  let min=Infinity
  for(let k=0;k<4;k++){
    const px=k===0?ca:k===1?sa:k===2?cb:sb,pz=k===0?-sa:k===1?ca:k===2?-sb:cb
    const depth=ahw*Math.abs(ca*px-sa*pz)+ahl*Math.abs(sa*px+ca*pz)+bhw*Math.abs(cb*px-sb*pz)+bhl*Math.abs(sb*px+cb*pz)-Math.abs(dx*px+dz*pz)
    if(depth<=0)return 0
    if(depth<min)min=depth
  }
  return min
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
    trafficCommands.hold(solid,performance.now()+250)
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
    if(solid.kind!=='scooter'||trafficCommands.knocked(solid)||solid.leaving||(solid.scale??1)<.6)return
    const dx=solid.x-point.x,dz=solid.z-point.z,far=Math.hypot(dx,dz)||1
    const speed=solid.speed??0
    const rx=vx-Math.sin(solid.yaw)*speed,rz=vz-Math.cos(solid.yaw)*speed
    const closing=Math.hypot(rx,rz)
    // The car itself must be moving into the rider: being run into while standing throws nobody.
    if(closing<KNOCK_SPEED||Math.hypot(vx,vz)<KNOCK_SPEED||vx*dx+vz*dz<=0||rx*dx+rz*dz<=0)return
    if(!resolveContact({...point},footY,yaw,width,length,(_x,_z,visitOne)=>visitOne(solid)))return
    const ux=.8*rx/closing+.2*dx/far,uz=.8*rz/closing+.2*dz/far,norm=Math.hypot(ux,uz)||1
    const free=Math.max(0,reach(solid.x,solid.z,ux/norm,uz/norm,solid.y)-1)
    trafficCommands.knock(solid,{vx:ux/norm*closing,vz:uz/norm*closing,side:dz*vx-dx*vz>=0?1:-1,reach:free})
    hardest=Math.max(hardest,closing)
  })
  return hardest
}
