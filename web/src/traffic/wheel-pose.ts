import type {Object3D} from 'three'

type Wheel={x:number,y:number,z:number}
type Ground=(x:number,z:number,reference:number,car:boolean)=>number|undefined

/**
 * Sets pitch, roll and height of a vehicle from the ground under its wheels. `lean` (radians, IDOK-731) is the
 * cornering roll on top of the ground's: cars tip a little outwards, two-wheelers lean into the turn. Where the
 * ground is not known the pose is left as the caller set it, so the caller sets its roll with the lean included.
 */
export function alignWheels(pose:Object3D,wheels:readonly Wheel[],ground:Ground,car:boolean,lean=0){
  if(!wheels.length)return
  const scale=pose.scale.x, yaw=pose.rotation.y, cosine=Math.cos(yaw), sine=Math.sin(yaw)
  const {x,y,z}=pose.position
  let sumX=0,sumZ=0,sumY=0,sumXX=0,sumZZ=0,sumXY=0,sumZY=0
  for(const wheel of wheels){
    const lateral=wheel.x*scale,forward=wheel.z*scale
    const support=ground(x+cosine*lateral+sine*forward,z-sine*lateral+cosine*forward,y,car)
    if(support===undefined)return
    const height=support-y-wheel.y*scale
    sumX+=lateral;sumZ+=forward;sumY+=height;sumXX+=lateral*lateral;sumZZ+=forward*forward
    sumXY+=lateral*height;sumZY+=forward*height
  }
  const count=wheels.length,widthVariance=sumXX-sumX*sumX/count,lengthVariance=sumZZ-sumZ*sumZ/count
  const lateral=widthVariance>1e-8?(sumXY-sumX*sumY/count)/widthVariance:0
  const longitudinal=lengthVariance>1e-8?(sumZY-sumZ*sumY/count)/lengthVariance:0
  pose.rotation.set(-Math.atan(longitudinal),yaw,Math.atan(lateral/Math.hypot(1,longitudinal))+lean,'YXZ')
  pose.position.y+=(sumY-sumX*lateral-sumZ*longitudinal)/count
}

type DrawnAt=(x:number,z:number,near:number,roadOnly?:boolean)=>number|null|undefined
/** How far above or below the baked height a sunk or floating lane profile is looked for, beyond the drawn reader's own reach. */
export const WHEEL_DRAWN_STEP=1.2

/**
 * IDOK-842: the ground under a traffic wheel. The walking physics (`sampleGround`) only reaches 384 m on desktop and
 * 96 m on phones; beyond it a car kept its lane's baked height, which on most lanes is a coarse profile under the drawn
 * road. There the wheel reads the ground as drawn (`drawn-ground.ts`), carriageway first, then any street surface or
 * the tile ground:
 * - a surface within the reader's reach (0.6 m) of the baked height is the lane's own;
 * - else one in the band just above or just below (`WHEEL_DRAWN_STEP`), if only one of the two has one; with both, the
 *   lane's layer is not known (an underpass beneath a deck, a ramp beside a road) and the wheel reads nothing.
 * Nothing read (or a tile not read yet) gives `undefined`, which leaves the baked pose as the caller set it.
 */
export function withDrawnGround(sampleGround:Ground|undefined,drawn:DrawnAt):Ground{
  return (x,z,reference,car)=>{
    const support=sampleGround?.(x,z,reference,car)
    if(support!==undefined&&support!==null)return support
    for(const roadOnly of [true,false]){
      const own=drawn(x,z,reference,roadOnly)
      if(own!==null)return own??undefined
      const above=drawn(x,z,reference+WHEEL_DRAWN_STEP,roadOnly),below=drawn(x,z,reference-WHEEL_DRAWN_STEP,roadOnly)
      if(above===undefined||below===undefined)return undefined
      if(above!==null&&below!==null)return undefined
      if(above!==null||below!==null)return above??below!
    }
    return undefined
  }
}

type Pose=Pick<Object3D,'position'|'rotation'>
/**
 * IDOK-842 review: the wheels of far cars (beyond the physics, read from the drawn ground) are aligned every other update,
 * the cars split into two groups by update parity so each update carries half of them. On its off update a car reuses
 * the correction its last alignment made to the baked pose (height, pitch, roll); a change of lane drops it. A car the
 * physics reached at its last alignment is aligned every update.
 */
export function staggeredWheels(){
  type Fix={track:object,group:number,far:boolean,valid:boolean,dy:number,dpitch:number,droll:number}
  const fixes=new WeakMap<object,Fix>()
  let tick=0,groups=0
  return {
    next(){tick++},
    /** `readFar()` tells whether the alignment just run read the drawn ground (the physics had nothing there). */
    align(pose:Pose,wheels:readonly Wheel[],ground:Ground,car:boolean,lean:number,owner:object|undefined,track:object|undefined,readFar:()=>boolean):'aligned'|'reused'{
      let fix=owner&&track?fixes.get(owner):undefined
      if(owner&&track&&!fix)fixes.set(owner,fix={track,group:groups++&1,far:false,valid:false,dy:0,dpitch:0,droll:0})
      if(fix&&fix.track!==track){fix.track=track!;fix.valid=false}
      if(fix?.valid&&fix.far&&(tick&1)!==fix.group){
        pose.position.y+=fix.dy;pose.rotation.x+=fix.dpitch;pose.rotation.z+=fix.droll
        return 'reused'
      }
      const y=pose.position.y,pitch=pose.rotation.x,roll=pose.rotation.z
      alignWheels(pose as Object3D,wheels,ground,car,lean)
      if(fix){fix.valid=true;fix.far=readFar();fix.dy=pose.position.y-y;fix.dpitch=pose.rotation.x-pitch;fix.droll=pose.rotation.z-roll}
      return 'aligned'
    },
  }
}
