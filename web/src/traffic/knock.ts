/**
 * IDOK-649: a two-wheeler hit by the player's car is thrown, lies on the road for a moment, gets up and rides on.
 * No simulation step drives it meanwhile; `stepKnock` runs every frame so the flight is smooth.
 */
export type KnockBody={x:number,y:number,z:number,vx:number,vy:number,vz:number,yaw:number,pitch:number,roll:number,spinYaw:number,spinPitch:number,ground:number,travelled:number}
export type Pose={x:number,y:number,z:number,yaw:number}
export type Knock={
  time:number,phase:'air'|'down'|'up',downAt:number,upAt:number
  /** Longest way the bodies may go before a wall. */
  reach:number,side:1|-1
  bike:KnockBody,rider:KnockBody
  /** 0 seated .. 1 sprawled, for the rider's limbs. */
  limp:number
  target?:Pose
  from?:{bike:KnockBody,rider:KnockBody}
}
export type KnockHit={vx:number,vz:number,side:1|-1,reach:number}
type Ground=(x:number,z:number,y:number)=>number|undefined
const GRAVITY=13
/** Height of the turning point above the ground, standing and lying. */
export const BIKE_PIVOT=.5,BIKE_LYING=.24,RIDER_PIVOT=.95,RIDER_LYING=.2
export const DOWN_SECONDS=2.6,UP_SECONDS=1.1
/** Closing speed (m/s) below which a touch only blocks the car, as before. */
export const KNOCK_SPEED=3.2

export function startKnock(at:Pose,hit:KnockHit,random:()=>number=Math.random):Knock{
  const speed=Math.hypot(hit.vx,hit.vz),power=Math.min(1,speed/14)
  const ux=speed?hit.vx/speed:0,uz=speed?hit.vz/speed:0
  // Bike and rider part ways a little: one to each side of the car's line.
  const body=(push:number,lift:number,drift:number,pivot:number,flips:number):KnockBody=>({
    x:at.x,y:at.y+pivot,z:at.z,
    vx:ux*push-uz*drift,vy:lift,vz:uz*push+ux*drift,
    yaw:at.yaw,pitch:0,roll:0,spinYaw:(random()-.5)*(1+3*power),spinPitch:flips,ground:at.y,travelled:0,
  })
  const push=Math.min(speed*.85,13)
  return {
    time:0,phase:'air',downAt:0,upAt:0,reach:Math.max(0,hit.reach),side:hit.side,limp:0,
    bike:body(push*.8,1.6+2.4*power,-hit.side*.5,BIKE_PIVOT,hit.side*(1+power)),
    rider:body(push,2.6+3.4*power,hit.side*.9,RIDER_PIVOT,0),
  }
}

function flyBody(body:KnockBody,dt:number,reach:number,lying:number,groundAt?:Ground){
  const move=Math.hypot(body.vx,body.vz)*dt
  if(move>0&&body.travelled+move<=reach){
    const x=body.x+body.vx*dt,z=body.z+body.vz*dt
    const ground=groundAt?.(x,z,body.ground)
    // A kerb is fine; a wall, a drop or ground that has not loaded stops the slide.
    if(groundAt&&(ground===undefined||Math.abs(ground-body.ground)>.6))body.vx=body.vz=0
    else{body.x=x;body.z=z;body.travelled+=move;if(ground!==undefined)body.ground=ground}
  }else if(move>0)body.vx=body.vz=0
  body.vy-=GRAVITY*dt;body.y+=body.vy*dt
  const floor=body.ground+lying
  if(body.y<=floor&&body.vy<=0){
    body.y=floor
    body.vy=body.vy<-2.2?-body.vy*.28:0
    const grip=Math.exp(-dt*(body.vy?1:4.5));body.vx*=grip;body.vz*=grip
    body.spinYaw*=Math.exp(-dt*6)
  }
  body.yaw+=body.spinYaw*dt
}
const toward=(from:number,to:number,rate:number)=>from+(to-from)*rate
function turn(from:number,to:number,rate:number){
  let way=(to-from)%(2*Math.PI)
  if(way>Math.PI)way-=2*Math.PI;else if(way<-Math.PI)way+=2*Math.PI
  return from+way*rate
}

/** Advances one frame. `rejoin` is asked once, when the rider gets up, for the place to ride on from. Returns true when over. */
export function stepKnock(knock:Knock,dt:number,groundAt:Ground|undefined,rejoin:()=>Pose){
  dt=Math.min(dt,.1);knock.time+=dt
  const {bike,rider}=knock
  if(knock.phase==='up'){
    const part=knock.time>=9.9?1:Math.min(1,(knock.time-knock.upAt)/UP_SECONDS),ease=part*part*(3-2*part),from=knock.from!,target=knock.target!
    const raise=(body:KnockBody,start:KnockBody,pivot:number)=>{
      body.x=toward(start.x,target.x,ease);body.z=toward(start.z,target.z,ease);body.y=toward(start.y,target.y+pivot,ease)
      body.yaw=turn(start.yaw,target.yaw,ease);body.pitch=toward(start.pitch,0,ease);body.roll=toward(start.roll,0,ease)
    }
    raise(bike,from.bike,BIKE_PIVOT);raise(rider,from.rider,RIDER_PIVOT)
    knock.limp=1-ease
    return part>=1
  }
  if(knock.time>=8.6){
    knock.phase='up';knock.upAt=knock.time
    knock.from={bike:{...bike},rider:{...rider}}
    knock.target=rejoin()
    return false
  }
  flyBody(bike,dt,knock.reach,BIKE_LYING,groundAt);flyBody(rider,dt,knock.reach,RIDER_LYING,groundAt)
  const fall=1-Math.exp(-dt*5)
  bike.roll=toward(bike.roll,knock.side*1.42,fall)
  bike.pitch+=(bike.spinPitch*Math.exp(-knock.time*3)-bike.pitch)*(1-Math.exp(-dt*4))
  rider.pitch=toward(rider.pitch,1.5,fall);rider.roll=toward(rider.roll,-knock.side*.25,fall)
  knock.limp=toward(knock.limp,1,1-Math.exp(-dt*7))
  if(knock.phase==='air'){
    const still=[bike,rider].every(body=>body.vy===0&&Math.hypot(body.vx,body.vz)<.5)
    if(still||knock.time>4){
      bike.vx=bike.vz=rider.vx=rider.vz=0
      knock.phase='down';knock.downAt=knock.time
    }
  }else if(knock.time-knock.downAt>=DOWN_SECONDS){
    knock.phase='up';knock.upAt=knock.time
    knock.from={bike:{...bike},rider:{...rider}}
    knock.target=rejoin()
  }
  return false
}
