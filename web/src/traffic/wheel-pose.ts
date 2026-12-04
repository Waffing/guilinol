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
  pose.rotation.set(-Math.atan(longitudinal),yaw,Math.atan(lateral/Math.sqrt(1+longitudinal*longitudinal))+lean,'YXZ')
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
    // Carriageway first, then any surface (no array per call: this runs for every wheel of every car).
    for(let pass=0;pass<2;pass++){
      const roadOnly=pass===0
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
/** Smoothing of a traffic car's pose (IDOK-842): its height changes speed by at most this acceleration (m/s²), closing
 * gaps at most this fast (m/s); pitch and roll turn at most this fast (rad/s). Farther off than
 * `SNAP_METRES` (a spawn, a teleport), or with no time given, it is taken at once. */
export const CORRECTION_ACCEL=20, CORRECTION_SPEED=4, CORRECTION_TURN=1.5, SNAP_METRES=3
/** The aligned height moving faster than this (m/s) is a step in the ground read, not a slope: its pace is not followed. */
export const SLOPE_PACE=2
/** A car the physics reached (near the player) shows at most this far (m) from its aligned height, so its body stays on
 * the collider the player meets; only far cars ease over a whole step. */
export const NEAR_LAG=.1

/**
 * IDOK-842: per traffic car, the alignment of its wheels to the ground.
 * - Far cars (beyond the physics, read from the drawn ground) are aligned every other update, split into two groups by
 *   update parity; on its off update a car reuses its last correction to the baked pose (height, pitch, roll). A car the
 *   physics reached at its last alignment is aligned every update.
 * - The pose a car shows follows the aligned one with bounded vertical acceleration and turn rate (`CORRECTION_*`): where
 *   the ground read under a wheel changes layer, band or kerb between two updates the car eases over instead of jumping.
 */
export function staggeredWheels(){
  type Fix={track:object,group:number,far:boolean,valid:boolean,dy:number,dpitch:number,droll:number,
    shown:boolean,fy:number,vy:number,rawY:number,pace:number,cpitch:number,croll:number,tpitch:number,troll:number}
  const fixes=new WeakMap<object,Fix>()
  let tick=0,groups=0,dt=0
  const toward=(from:number,to:number,step:number)=>from+Math.max(-step,Math.min(step,to-from))
  return {
    /** Starts an update `seconds` of simulation after the last one (not a render frame's time). */
    next(seconds=0){tick++;dt=seconds},
    /** Whether the pose `owner` shows still moves toward its aligned one with nothing else changing: such a car must be
     * aligned again even while standing still. */
    easing(owner:object|undefined){
      const fix=owner&&fixes.get(owner)
      return !!fix&&fix.shown&&(Math.abs(fix.fy-fix.rawY)>1e-4||Math.abs(fix.vy)>1e-4||Math.abs(fix.cpitch-fix.tpitch)>1e-5||Math.abs(fix.croll-fix.troll)>1e-5)
    },
    /** `readFar()` tells whether the alignment just run read the drawn ground (the physics had nothing there). */
    align(pose:Pose,wheels:readonly Wheel[],ground:Ground,car:boolean,lean:number,owner:object|undefined,track:object|undefined,readFar:()=>boolean):'aligned'|'reused'{
      let fix=owner&&track?fixes.get(owner):undefined
      if(owner&&track&&!fix)fixes.set(owner,fix={track,group:groups++&1,far:false,valid:false,dy:0,dpitch:0,droll:0,shown:false,fy:0,vy:0,rawY:0,pace:0,cpitch:0,croll:0,tpitch:0,troll:0})
      if(fix&&fix.track!==track){fix.track=track!;fix.valid=false}
      const y=pose.position.y,pitch=pose.rotation.x,roll=pose.rotation.z
      // Each write to `rotation` recomputes the quaternion: the pose is set once, at the end.
      let how:'aligned'|'reused'='aligned',raw:number,dpitch:number,droll:number
      if(fix?.valid&&fix.far&&(tick&1)!==fix.group){
        raw=y+fix.dy;dpitch=fix.dpitch;droll=fix.droll
        how='reused'
      }else{
        alignWheels(pose as Object3D,wheels,ground,car,lean)
        raw=pose.position.y;dpitch=pose.rotation.x-pitch;droll=pose.rotation.z-roll
        if(fix){fix.valid=true;fix.far=readFar();fix.dy=raw-y;fix.dpitch=dpitch;fix.droll=droll}
      }
      if(!fix)return how // 'reused' needs a fix: the pose is already aligned
      // The height shown follows the aligned one: it keeps pace with the aligned height's own speed on a slope (`SLOPE_PACE`) and closes any gap braking to a stop on it, changing speed by at most `CORRECTION_ACCEL`.
      if(!fix.shown||dt<=0||Math.abs(raw-fix.fy)>SNAP_METRES){fix.shown=true;fix.fy=raw;fix.vy=0;fix.pace=0;fix.cpitch=dpitch;fix.croll=droll}
      else{
        const step=CORRECTION_ACCEL*dt,speed=(raw-fix.rawY)/dt,pace=Math.abs(speed)<=SLOPE_PACE?speed:fix.pace,error=raw-fix.fy
        fix.pace=pace
        // Fastest closing speed from which steps of `step` still stop within the gap (discrete braking).
        // The gap left once the aligned height's own move this update (`pace·dt`) is set aside.
        const gap=error-pace*dt,close=Math.sign(gap)*Math.min(CORRECTION_SPEED,step*(Math.sqrt(.25+2*Math.abs(gap)/(step*dt))-.5))
        fix.vy=toward(fix.vy,pace+close,step)
        fix.fy+=fix.vy*dt
        fix.cpitch=toward(fix.cpitch,dpitch,CORRECTION_TURN*dt);fix.croll=toward(fix.croll,droll,CORRECTION_TURN*dt)
        if(!fix.far){
          const lo=raw-NEAR_LAG,hi=raw+NEAR_LAG
          if(fix.fy<lo||fix.fy>hi){fix.fy=Math.max(lo,Math.min(hi,fix.fy));fix.vy=pace}
        }
        // Settled: stop exactly on the aligned pose rather than creeping toward it.
        if(Math.abs(raw-fix.fy)<1e-4&&Math.abs(fix.vy-pace)<1e-3){fix.fy=raw;fix.vy=pace}
      }
      fix.rawY=raw;fix.tpitch=dpitch;fix.troll=droll
      pose.position.y=fix.fy
      const shownPitch=pitch+fix.cpitch,shownRoll=roll+fix.croll
      if(how==='reused'||Math.abs(shownPitch-pose.rotation.x)>1e-9||Math.abs(shownRoll-pose.rotation.z)>1e-9)pose.rotation.set(shownPitch,pose.rotation.y,shownRoll)
      return how
    },
  }
}
