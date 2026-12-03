import type {AvatarRig,AvatarJointName} from '../walk/avatar-rig'

export interface Point {x:number;y:number;z:number;yaw:number}
export interface VehiclePose extends Point {pitch:number;lean:number;speed:number}

/** 座位在载具坐标里的位置（左为负 x，车头朝 -z）。电动车后座紧贴驾驶员身后。 */
export function seatOffset(kind:string,seat:number):[number,number,number]{
  if(kind==='car')return [[-.36,-.1,-.1],[.36,-.1,-.1],[-.36,-.1,.75],[.36,-.1,.75]][seat] as [number,number,number]??[0,0,0]
  if(kind==='bicycle')return [0,.035,.22]
  return [0,0,seat>0?.62:.23]
}
export function seatPoint(kind:string,seat:number,v:VehiclePose,out:{x:number;y:number;z:number}){
  const [x,y,z]=seatOffset(kind,seat),c=Math.cos(v.yaw),s=Math.sin(v.yaw)
  out.x=v.x+x*c+z*s;out.y=v.y+y-z*Math.sin(v.pitch);out.z=v.z-x*s+z*c
  return out
}

/** 骑乘坐姿：每帧写关节角（动画用 idle 底），下一帧由 rig.clearPose() 还原。 */
export function seatPose(rig:Pick<AvatarRig,'joints'>,kind:string,seat:number,speed:number,phase:number){
  const set=(name:AvatarJointName,x:number,z=0)=>rig.joints[name]?.rotation.set(x,0,z)
  if(kind==='bicycle'){
    const turn=Math.abs(speed)>.35?Math.sin(phase)*.38:0
    set('ThighL',.95+turn);set('ShinL',-.95-turn*.6);set('ThighR',.95-turn);set('ShinR',-.95+turn*.6)
    set('ArmL',.86);set('ArmR',.86);set('ForearmL',.32);set('ForearmR',.32);set('Torso',-.14)
  }else if(seat>0){
    // 后座：两腿分开踩脚踏，双手扶住前面的人
    set('ThighL',1.2,-.2);set('ShinL',-1.3);set('ThighR',1.2,.2);set('ShinR',-1.3)
    set('ArmL',.72,.12);set('ArmR',.72,-.12);set('ForearmL',.62);set('ForearmR',.62);set('Torso',-.06)
  }else{
    // 停车时左脚落地
    const stopped=Math.abs(speed)<.35&&(kind==='bike'||kind==='sbike')
    set('ThighL',stopped?.56:1.25,stopped?-.22:0);set('ShinL',stopped?-.55:-1.4);set('ThighR',1.25);set('ShinR',-1.4)
    set('ArmL',.9);set('ArmR',.9);set('ForearmL',.35);set('ForearmR',.35);set('Torso',-.09)
  }
}

const wrap=(a:number)=>Math.atan2(Math.sin(a),Math.cos(a))
const DELAY=140,AHEAD=120
/** 载具轨迹：样本按发包节奏排时间（到达时间只用来慢慢校准，所以一阵卡顿后成串到达的包不会挤在同一刻），
 *  再延后 140 ms 插值；断流最多外推 120 ms。步行仍用原来的指数平滑。 */
export function createTrack(){
  let samples:(Point&{t:number})[]=[],gap=50,arrived=0
  return {
    push(now:number,p:Point){
      const last=samples.at(-1)
      let t=now
      if(last){
        if(Math.hypot(p.x-last.x,p.z-last.z)>25||now-last.t>1500)samples=[]
        else{
          gap+=(Math.max(40,Math.min(120,now-arrived))-gap)*.03
          const even=last.t+gap
          t=Math.max(last.t+gap*.6,even+(now-even)*.12)
        }
      }
      arrived=now
      samples.push({x:p.x,y:p.y,z:p.z,yaw:p.yaw,t})
      if(samples.length>24)samples.shift()
    },
    sample(now:number,out:Point){
      const last=samples.at(-1);if(!last)return false
      const t=now-DELAY
      let a=samples[0],b=a
      for(const s of samples){if(s.t<=t)a=s;b=s;if(s.t>t)break}
      let f=0
      if(b.t>a.t)f=Math.max(0,(t-a.t)/(b.t-a.t))
      else if(t>last.t&&samples.length>1){
        a=samples[samples.length-2];b=last
        f=1+Math.min(AHEAD,t-last.t)/Math.max(40,b.t-a.t)
      }
      out.x=a.x+(b.x-a.x)*f;out.y=a.y+(b.y-a.y)*f;out.z=a.z+(b.z-a.z)*f;out.yaw=a.yaw+wrap(b.yaw-a.yaw)*f
      return true
    },
  }
}
