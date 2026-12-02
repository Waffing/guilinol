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
