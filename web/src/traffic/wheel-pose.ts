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
/** Offsets from the baked height around which the drawn ground is read for a wheel, in order. */
export const WHEEL_DRAWN_BANDS=[.5,-.5,1.5] as const

/**
 * IDOK-842: the ground under a traffic wheel. The walking physics (`sampleGround`) only reaches 384 m on desktop and
 * 96 m on phones; beyond it a car kept its lane's baked height, which on most lanes is a coarse profile under the drawn
 * road (city audit `scripts/vehicle-grounding.ts`: 7.9% of wheel positions more than 0.25 m off, mostly sunk). There
 * the wheel reads the ground as drawn (`drawn-ground.ts`): the carriageway first, then any street surface or the tile
 * ground, within its reach of a band just above the baked height, one just below, then one higher up. A tile not yet
 * read gives `undefined`, which leaves the pose as the caller set it.
 */
export function withDrawnGround(sampleGround:Ground|undefined,drawn:DrawnAt):Ground{
  return (x,z,reference,car)=>{
    const support=sampleGround?.(x,z,reference,car)
    if(support!==undefined&&support!==null)return support
    for(const roadOnly of [true,false])for(const band of WHEEL_DRAWN_BANDS){
      const found=drawn(x,z,reference+band,roadOnly)
      if(found===undefined)return undefined
      if(found!==null)return found
    }
    return undefined
  }
}
