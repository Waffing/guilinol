import {createTrack,seatPoint,seatPose,type VehiclePose} from './carpool/seats'
import {ride} from './carpool/state'
import {createCorrection} from './net-correction'
import {createSyncClock,createPoseBuffer,TICK_MS} from './net-smooth'
import {remoteSeat} from './helicopter/remote-seat'
import {forgetRemoteRider,noteRemoteRider,resolveSeat} from './bus/seats'
import {ensureAvatarRig,type AvatarRig} from './walk/avatar-rig'
import {createLocomotionAnimator,createRemoteLocomotionFeed,type LocomotionAnimator} from './walk/locomotion-anim'
import {Fighter} from './combat/state'
import {pose as combatPose} from './combat/poses'
import {config,type CombatPacket} from './combat/net'
import {emotePlayback} from './emote/playback'
import {emoteSpan,emotesEnabled} from './emote/emotes'
import {smokeEnabled} from './citizen/use-item'
import {RemoteSmoke} from './smoke/session'
import {smokeVisual} from './smoke/visual'
import * as THREE from 'three'
import {clone} from 'three/addons/utils/SkeletonUtils.js'
import {defaultAvatar, sanitizeAvatar, type Avatar} from '../../lib/avatar'
import {previewCharacter} from './walk/character'
import {vehicleModel} from './walk/vehicle-model'
import {avatar as figure} from './look/avatar'
import {touchUi} from './ui/input-mode'
import {registerNameplate,removeNameplate} from './look/nameplates'

export interface Pose {foot?:boolean;x:number;y:number;z:number;yaw:number;v:number;gr:number;bike:string;bx:number;bz:number;byaw:number;sc:number;sb:number;sp:number;br:number;sd?:number;ss?:number;sr?:number;passenger?:boolean;bus?:string;vk?:string;vp?:number;vl?:number;vo?:number;vh?:string;vs?:number;vid?:string;kd?:number;cr?:number;rd?:number;bu?:string;k?:number}
export interface Player extends Pose {hp?:number;dn?:number;helper?:string;progress?:number;remaining?:number;em?:number;es?:number;expires?:number;id:string;uid?:number;jt?:number;name:string;avatar:Avatar}

const busSeatPos=new THREE.Vector3(), busSeatQuat=new THREE.Quaternion()
function busSeatOf(bu:string):[number,number]{const [bus,seat]=bu.split('.');return [Number(bus),Number(seat)]}

// 名牌只在「面前」显示（IDOK-222）：40 m 内、在视野里，34 m 起淡出；远近都保持约 22 px 高（贴脸时最小 0.14 m），不会缩成一粒点也不会糊满屏。
const NAME_H=.3, NAME_Y=2.12, NAME_NEAR=34, NAME_FAR=40, NAME_PX=22, NAME_MIN=.14
// 昵称牌（IDOK-192）：墨青玻璃小签 + 宣纸色宋体字，左边一颗青玉点，和 HUD 读数同一套颜色。
const TAG_FONT='600 30px "Noto Serif SC","Source Han Serif SC","Songti SC",serif'
export function label(name:string) {
  const canvas=document.createElement('canvas'),ctx=canvas.getContext('2d')!
  ctx.font=TAG_FONT
  const text=name.length>12?`${name.slice(0,11)}…`:name
  const h=52,padX=20,dot=10,gap=10,w=Math.ceil(Math.min(420,padX*2+dot+gap+ctx.measureText(text).width))
  canvas.width=w;canvas.height=h
  ctx.font=TAG_FONT
  const r=h/2-4
  ctx.beginPath();ctx.roundRect(2,4,w-4,h-8,r)
  ctx.fillStyle='rgba(24,40,37,.72)';ctx.fill()
  ctx.lineWidth=2;ctx.strokeStyle='rgba(244,239,226,.32)';ctx.stroke()
  ctx.beginPath();ctx.arc(padX+dot/2,h/2,dot/2,0,Math.PI*2);ctx.fillStyle='#8fc1b5';ctx.fill()
  ctx.fillStyle='#f4efe2';ctx.textBaseline='middle';ctx.textAlign='left'
  ctx.fillText(text,padX+dot+gap,h/2+1,w-padX*2-dot-gap)
  const texture=new THREE.CanvasTexture(canvas);texture.colorSpace=THREE.SRGBColorSpace;texture.anisotropy=4
  const material=new THREE.SpriteMaterial({map:texture,fog:false,depthWrite:false,transparent:true})
  const sprite=new THREE.Sprite(material);sprite.userData.aspect=w/h;sprite.scale.set(NAME_H*w/h,NAME_H,1);sprite.position.y=NAME_Y;sprite.renderOrder=2
  return sprite
}

function template(appearance:Avatar) {
  return previewCharacter(appearance).then(model=>{
    model.scene.userData={}
    return model.scene
  })
}
type Template={model:ReturnType<typeof template>;refs:number}
type Visual=ReturnType<typeof visual>
function visual(player:Player) {
  const root=new THREE.Group(), name=label(player.name), bike=vehicleModel('bike')
  registerNameplate(name)
  root.position.set(player.x,player.y,player.z); root.add(name); bike.visible=false
  root.rotation.order='YXZ'
  return {root,name,bike,mixerElapsed:0,craft:'',phase:0,fall:0,rig:undefined as AvatarRig|undefined,posed:false,sampled:false,wasSeated:false,over:undefined as HTMLElement|undefined,played:-1,emote:undefined as ReturnType<typeof emotePlayback>|undefined,smoke:new RemoteSmoke(),kit:undefined as ReturnType<typeof smokeVisual>|undefined,mixer:undefined as THREE.AnimationMixer|undefined,action:undefined as THREE.AnimationAction|undefined,key:'',loco:undefined as LocomotionAnimator|undefined,locoFeed:undefined as ReturnType<typeof createRemoteLocomotionFeed>|undefined}
}

export function players(scene:THREE.Scene,clips:THREE.AnimationClip[],camera:THREE.Camera) {
  const records=new Map<string,Player>(), visible=new Map<string,Visual>(), templates=new Map<string,Template>()
  const fighters=new Map<string,Fighter>(),screen=new THREE.Vector3()
  const limit=touchUi()?12:30
  // 全场共用一个时钟 + 每人一份位置缓冲：所有人都在同一刻被绘制。
  // 每人各算一套播放头会让 A 画在 tick 100、B 画在 tick 102，相对位置就差了
  // 100ms——这正是「不同步」的根因，不是延迟问题。
  const clock=createSyncClock()
  const buffers=new Map<string,ReturnType<typeof createPoseBuffer>>()
  // 每个角色的残差校正量：插值结果与实际渲染位置之差的衰减余量。
  const corrections=new Map<string,ReturnType<typeof createCorrection>>()
  const smoothPoint={x:0,y:0,z:0,yaw:0,v:0,bx:0,bz:0,byaw:0,vo:0,riding:false}
  // 残差校正的输出缓冲：apply 会写它，再拷到 pos，避免直接把 pos 传进去被内部读改写。
  const out={x:0,y:0,z:0,yaw:0}
  function poseBuffer(id:string){
    let buffer=buffers.get(id)
    if(!buffer)buffers.set(id,buffer=createPoseBuffer())
    return buffer
  }
  // 载具位姿按人算一份（IDOK-839）：驾驶员是车的位置，乘客直接用同一辆车的。
  // 载具位姿来自上面那份缓冲的同一次采样，所以车和人不可能落在不同时间线上。
  const tracks=new Map<string,ReturnType<typeof createTrack>>(),poses=new Map<string,VehiclePose>(),crews=new Map<string,VehiclePose>()
  const kindOf=(p:Player)=>p.vk||(p.bike&&p.bike!=='heli'?(p.bike==='bicycle'?'bicycle':'bike'):'')
  const point={x:0,y:0,z:0}
  // 我在开的共乘车：车由自己的步行系统画，车上的乘客坐在这辆车上（IDOK-905）
  const ownCraft:VehiclePose={x:0,y:0,z:0,yaw:0,pitch:0,lean:0,speed:0}
  function push(p:Player){
    if(!kindOf(p)){tracks.delete(p.id);poses.delete(p.id);return}
    let track=tracks.get(p.id);if(!track)tracks.set(p.id,track=createTrack())
    track.push(performance.now(),{x:p.bx,y:p.y+(p.vo??0),z:p.bz,yaw:p.byaw})
  }
  function syncVehicles(dt:number,anyTick:number|undefined,drawTicks:Map<string,number>){
    const now=performance.now();crews.clear()
    for(const [id,track] of tracks){
      const p=records.get(id);if(!p)continue
      let v=poses.get(id);const fresh=!v;if(!v)poses.set(id,v={x:p.bx,y:p.y,z:p.bz,yaw:p.byaw,pitch:0,lean:0,speed:0})
      const {x,y,z}=v
      // 载具位姿优先取这个人的同一次采样：车和人用的是同一个播放头，
      // 不可能落在不同时间线上。兜底路径换算到同一条时间轴，避免两条轴的延迟差。
      const buffer=buffers.get(id)
      const drawTick=drawTicks.get(id)??anyTick
      const sample=buffer&&drawTick!==undefined?buffer.at(drawTick,smoothPoint):null
      if(sample){v.x=sample.bx;v.y=sample.y+(sample.vo??0);v.z=sample.bz;v.yaw=sample.byaw}
      // 兜底时把 drawTick 换算成载具轨道自己的时间轴（毫秒），人车仍在同一刻
      else if(!track.sample(drawTick!==undefined?drawTick*TICK_MS:now,v))continue
      const run=Math.hypot(v.x-x,v.z-z),ahead=-Math.sin(v.yaw)*(v.x-x)-Math.cos(v.yaw)*(v.z-z),k=1-Math.exp(-6*dt)
      // 坡度没有上报，从自己走过的高差推
      if(!fresh&&run>.01&&run<5)v.pitch+=(THREE.MathUtils.clamp(Math.atan2((v.y-y)*Math.sign(ahead||1),run),-.4,.4)-v.pitch)*k
      v.lean+=((p.vl??0)-v.lean)*(1-Math.exp(-12*dt));v.speed=p.v
      if(p.vh&&(!crews.has(p.vh)||!p.vs))crews.set(p.vh,v)
    }
  }
  const frustum=new THREE.Frustum(), projection=new THREE.Matrix4(), bounds=new THREE.Sphere(new THREE.Vector3(),1.1)
  const enableSmoke=smokeEnabled()
  let nextSort=0
  function hide(id:string) {
    const view=visible.get(id); if(!view)return
    view.over?.remove();view.kit?.dispose();visible.delete(id); view.root.removeFromParent(); view.bike.removeFromParent()
    removeNameplate(view.name);view.name.material.map?.dispose(); view.name.material.dispose(); view.mixer?.stopAllAction()
    view.root.traverse(node=>{if(node instanceof THREE.SkinnedMesh)node.skeleton.dispose()})
    const entry=templates.get(view.key)
    if(entry&&!--entry.refs){templates.delete(view.key); void entry.model.then(root=>{
      const geometries=new Set<THREE.BufferGeometry>(),materials=new Set<THREE.Material>()
      root.traverse(node=>{if(node instanceof THREE.Mesh){geometries.add(node.geometry);for(const mat of [node.material].flat())materials.add(mat)};if(node instanceof THREE.SkinnedMesh)node.skeleton.dispose()})
      geometries.forEach(item=>item.dispose());materials.forEach(item=>item.dispose())
    },()=>{})}
  }
  function show(player:Player) {
    const view=visual(player); visible.set(player.id,view); scene.add(view.root,view.bike)
    const appearance=sanitizeAvatar(player.avatar)??defaultAvatar(1),key=JSON.stringify({...appearance,createdAt:0}); view.key=key
    let entry=templates.get(key); if(!entry){entry={model:template(appearance),refs:0};templates.set(key,entry)}
    entry.refs++
    void entry.model.then(model=>{if(visible.get(player.id)!==view)return
      const instance=clone(model); view.root.add(instance);view.rig=ensureAvatarRig(instance as THREE.Group)
      view.loco=createLocomotionAnimator(instance,appearance.body);view.locoFeed=createRemoteLocomotionFeed(view.loco) // IDOK-602, created at bind rest
      view.mixer=new THREE.AnimationMixer(instance);view.emote=emotePlayback(instance,undefined,view.mixer)
      const idleClip=clips.find(item=>item.name===figure.clips.idle)
      if(idleClip){const idleAct=view.mixer.clipAction(idleClip);idleAct.reset().setEffectiveWeight(1).play();view.action=idleAct;view.mixer.update(0)}
    }).catch(error=>console.warn('remote character unavailable',error))
  }
  function tick(dt:number,local:Pose) {
    if(performance.now()>=nextSort){nextSort=performance.now()+100
      const distance=(player:Player)=>(player.x-local.x)**2+(player.z-local.z)**2
      const nearest=new Set([...records.values()].sort((a,b)=>distance(a)-distance(b)).slice(0,limit).map(player=>player.id))
      for(const id of visible.keys())if(!nearest.has(id))hide(id)
      for(const id of nearest)if(!visible.has(id))show(records.get(id)!)
    }
    // 时钟只提供「服务端此刻」，每个角色自己推进播放头：近处 20Hz 与外圈 5Hz
    // 需要的延迟不同，共用一个播放头会让慢流永远来不及拿到下一个样本，
    // 只能在最后一格上硬外推——那就是外圈玩家的频闪。
    const frameTime=performance.now()
    const estimate=clock.estimate(frameTime)
    const jitterTicks=clock.jitterTicks()
    const drawTicks=new Map<string,number>()
    for(const [id,buffer] of buffers){
      const t=buffer.advance(frameTime,estimate,jitterTicks)
      if(t!==undefined)drawTicks.set(id,t)
    }
    // 载具同步需要一个参考时刻；没有载具时无用，取第一个可用的即可。
    const anyTick=drawTicks.size?drawTicks.values().next().value:undefined
    syncVehicles(dt,anyTick,drawTicks)
    camera.updateWorldMatrix(true,false)
    frustum.setFromProjectionMatrix(projection.multiplyMatrices(camera.projectionMatrix,camera.matrixWorldInverse))
    const enabled=emotesEnabled()
    const alpha=1-Math.exp(-20*dt)
    let bars=0
    const now=performance.now()
    const mine=ride(),ownVh=mine&&mine.seat===0?mine.vehicle.id:''
    if(ownVh)Object.assign(ownCraft,{x:local.bx,y:local.y+(local.vo??0),z:local.bz,yaw:local.byaw,pitch:0,lean:local.vl??0,speed:local.v})
    for(const [id,view] of visible){const player=records.get(id)!,pos=view.root.position
      // 有 tick 的人在时间轴上取值：位置由「这个包代表哪一刻」决定，与何时到达无关，
      // 所以网络抖动不会变成画面抖动。没有 tick 的旧服务端退回指数平滑。
      // 每个人用自己那条流的播放头取值：位置由「这个包代表哪一刻」决定，
      // 与何时到达无关，所以网络抖动不会变成画面抖动。
      const buffer=buffers.get(id)
      const ownTick=drawTicks.get(id)
      const sampled=buffer&&ownTick!==undefined?buffer.at(ownTick,smoothPoint):null
      if(sampled){
        // 残差校正：断流恢复、传送这类情况插值结果会和画面当前位置差一截，
        // 直接钉过去就是跳。apply 内部判断这是抖动还是传送，再把结果写回。
        let correction=corrections.get(id)
        if(!correction)corrections.set(id,correction=createCorrection())
        out.x=sampled.x;out.y=sampled.y;out.z=sampled.z;out.yaw=sampled.yaw
        correction.apply(dt,sampled,out)
        pos.set(out.x,out.y,out.z)
        view.root.rotation.y=out.yaw
      }else{
        pos.x+=(player.x-pos.x)*alpha;pos.y+=(player.y-pos.y)*alpha;pos.z+=(player.z-pos.z)*alpha
        const angle=player.yaw-view.root.rotation.y;view.root.rotation.y+=Math.atan2(Math.sin(angle),Math.cos(angle))*alpha
      }
      // IDOK-853：坐公交的人画在他报的那辆车、那个座位上（不再按车速在车厢里「跑步」）
      const onBus=!!player.bu&&player.bu.endsWith('.s')&&resolveSeat(...busSeatOf(player.bu),busSeatPos,busSeatQuat)
      const seated=!!remoteSeat.uid&&player.uid===remoteSeat.uid
      if(seated){pos.set(remoteSeat.x,remoteSeat.y,remoteSeat.z);view.root.quaternion.copy(remoteSeat.orientation)}
      else if(onBus){pos.copy(busSeatPos);view.root.quaternion.copy(busSeatQuat)}
      else if(view.wasSeated)view.root.rotation.set(0,player.yaw,0)
      view.wasSeated=seated||onBus
      const kind=seated||onBus?'':kindOf(player),seat=player.vs??0,craft=kind?(player.vh&&player.vh===ownVh?ownCraft:(player.vh&&crews.get(player.vh))||poses.get(id)):undefined
      // 驾驶员画车；没有驾驶员的车由座位号最小的乘客画。我在开这辆车时谁都不画（IDOK-905：否则会多出一辆跟车的车）
      const draws=!!craft&&(craft===poses.get(id))
      view.bike.visible=draws
      if(draws){
        const look=kind+':'+(player.vp??0)
        if(view.craft!==look){view.craft=look;const next=vehicleModel(kind==='sbike'?'bike':kind,player.vp??0,{shared:kind==='sbike',kickstand:false});view.bike.geometry=next.geometry;view.bike.clear();view.bike.add(...next.children)}
        view.bike.position.set(craft!.x,craft!.y,craft!.z)
        view.bike.rotation.set(craft!.pitch,craft!.yaw,craft!.lean,'YXZ')
        if(player.kd&&kind!=='car'){view.bike.rotation.z=1.4;view.bike.position.y+=.19}
      }
      const boat=kind==='boat'||kind==='raft'||kind==='rowboat'||kind==='freeRaft'
      if(craft&&!player.kd){
        if(boat)pos.set(craft.x,craft.y-(player.vo??0),craft.z)
        else{seatPoint(kind,seat,craft,point);pos.set(point.x,point.y,point.z)}
        view.root.rotation.set(boat?0:craft.pitch*.45,craft.yaw,craft.lean*.9)
      }else if(!seated&&!onBus&&!view.wasSeated){
        // 摔倒：绕脚往后躺平，起身时收回
        view.fall+=((player.kd?1:0)-view.fall)*(1-Math.exp(-9*dt))
        view.root.rotation.x=view.fall*Math.PI/2;view.root.rotation.z=0
      }
      const away=Math.hypot(pos.x-camera.position.x,pos.z-camera.position.z,pos.y+NAME_Y-camera.position.y)
      view.name.visible=away<NAME_FAR
      if(view.name.visible){
        const fov=(camera as THREE.PerspectiveCamera).fov??60
        const height=Math.max(NAME_MIN,NAME_PX/innerHeight*2*away*Math.tan(fov*Math.PI/360))
        view.name.scale.set(height*view.name.userData.aspect,height,1);view.name.position.y=(kind==='car'?1.75+seat*height*1.1:NAME_Y)+height/2-NAME_H/2
        view.name.material.opacity=Math.min(1,(NAME_FAR-away)/(NAME_FAR-NAME_NEAR))
      }
      // Reverse LIFO reset: apply order below is loco.update() -> emote.tick() -> kit.tick().
      if(view.posed){view.rig?.clearPose();view.posed=false}
      view.kit?.resetPose()
      view.emote?.reset()
      view.loco?.reset()
      const inRange=Math.hypot(player.x-local.x,player.z-local.z)<80
      bounds.center.set(player.x,player.y+.9,player.z)
      const eligible=enabled&&view.root.visible&&inRange&&frustum.intersectsSphere(bounds)&&performance.now()<(player.expires??0)
      if(view.emote){
        if(eligible&&player.em&&view.played!==player.es){view.emote.play(player.em,Math.max(0,emoteSpan(player.em)-((player.expires??0)-performance.now())/1000));view.played=player.es??0}
        if(!eligible||!player.em){view.emote.stop();view.played=-1}
      }
      // 公交上下车途中：车在开，v 是车速，按走路画
      // 用插值后的速度驱动动作选择与步频：位置已经平滑了，腿若还按原始 v
      // 走会看得出抖，等于白平滑。
      const speed=sampled?sampled.v:player.v
      const name=seated||onBus?'sit':player.bu?'walk':kind||player.kd?'idle':!player.gr?'jump':player.cr?(speed>.12?'crouchWalk':'crouchIdle'):speed>3?'run':speed>.12?'walk':'idle'
      const clip=clips.find(item=>item.name===figure.clips[name])??clips.find(item=>item.name===figure.clips.idle)
      if(clip&&view.mixer){const action=view.mixer.clipAction(clip)
        const restart=!view.action?.isRunning() || !view.action.enabled
        const actionChanged=restart || action!==view.action
        if(restart){
          view.mixer.stopAllAction()
          action.reset().setEffectiveWeight(1).play();view.action=action
        }else if(action!==view.action){
          view.action?.fadeOut(.12);action.reset().setEffectiveWeight(1).fadeIn(.12).play();view.action=action
        }
        view.mixerElapsed=actionChanged ? dt : view.mixerElapsed+dt
        if(visible.size<8 || away<80 || actionChanged || view.mixerElapsed>=.1){
          view.mixer.update(view.mixerElapsed)
          view.mixerElapsed=0
        }
      }
      // Procedural run/jump: vy and touchdown come from the smoothed root height and gr. No protocol change.
      view.locoFeed?.(dt,pos.y,player.y,!!player.gr,speed,view.root.rotation.y,!seated&&!onBus&&!player.bu&&!kind&&!player.kd&&!player.cr&&player.foot!==false&&!!view.mixer&&away<70)
      view.emote?.tick(dt,speed>.12)
      if(enableSmoke&&view.mixer){
        if(player.sc&&!view.kit)view.kit=smokeVisual(scene,view.root)
        if(view.kit){view.smoke.update(player.sc,player.sb,player.sp,player.br,dt,player.ss,player.sr);view.kit.tick(dt,view.smoke.view())}
      }
      if(view.rig&&kind&&!player.kd){
        view.phase+=player.v/.33*.48*dt
        seatPose(view.rig,kind,seat,player.v,view.phase);view.posed=true
      }
      // 车里看不见人（和自己开车时一致），只留名牌
      const inside=view.mixer?.getRoot()
      if(inside instanceof THREE.Object3D)inside.visible=kind!=='car'
      const fighter=fighters.get(id)!
      const phase=fighter.phase(now,player.v>.1)
      if(view.rig&&phase!=='idle'){
        const drop=combatPose(view.rig,fighter,phase,now,player.yaw,view.mixer?.getRoot() as THREE.Object3D)
        // Offset only the rendered avatar.
        const model=view.mixer?.getRoot()
        if(model instanceof THREE.Object3D)model.position.y=-drop
        view.posed=true
      }else if(view.mixer)(view.mixer.getRoot() as THREE.Object3D).position.y=0
      if(fighter.hpShownUntil>now&&away<20&&bars<4){
        screen.copy(pos);screen.y+=2.35;screen.project(camera)
        if(Math.abs(screen.x)<1&&Math.abs(screen.y)<1&&Math.abs(screen.z)<1){
          if(!view.over){view.over=document.createElement('div');view.over.className='cb-over';document.body.append(view.over)}
          view.over.hidden=false;view.over.style.left=((screen.x+1)*innerWidth/2-21)+'px';view.over.style.top=((1-screen.y)*innerHeight/2)+'px'
          view.over.style.setProperty('--p',String(fighter.hp/config.hpMax));view.over.style.opacity=String(Math.min(1,(fighter.hpShownUntil-now)/500));bars++;continue
        }
      }
      if(view.over)view.over.hidden=true
    }
  }
  function remove(id:string){corrections.delete(id);tracks.delete(id);poses.delete(id);buffers.delete(id);hide(id);fighters.delete(id);records.delete(id);forgetRemoteRider(id);nextSort=0}
  function clear(){for(const id of records.keys())remove(id)}
  function combat(p:CombatPacket){const fighter=fighters.get(p.id),record=records.get(p.id)
    if(!fighter||!record)return
    fighter.receive(p,performance.now());Object.assign(record,{hp:p.hp,dn:p.dn,helper:p.helper,progress:p.progress})
  }
  function helping(id:string,target:string,progress=0){const f=fighters.get(id);if(f){f.helping=target;f.assistProgress=progress}}
  function reveal(id:string){const f=fighters.get(id);if(f)f.hpShownUntil=performance.now()+config.overheadBarHideSeconds*1000}
  return {tick,clear,remove,combat,helping,reveal,list:()=>[...records.values()],add(player:Player){remove(player.id);const f=new Fighter();fighters.set(player.id,f);f.receive(player as CombatPacket,performance.now());records.set(player.id,{...player,expires:performance.now()+emoteSpan(player.em??0)*1000});push(records.get(player.id)!);noteRemoteRider(player.id,player.bu)
      // 入场快照同时作为时间轴的第一帧：新进视野的人从第一帧起就有历史，
      // 否则会先用一阵「不知道哪一刻」的位置，表现为入场瞬间的抖动。
      if(typeof player.k==='number'){
        clock.receive(player.k,performance.now())
        poseBuffer(player.id).receive(player.k,{x:player.x,y:player.y,z:player.z,yaw:player.yaw,v:player.v,bx:player.bx,bz:player.bz,byaw:player.byaw,vo:player.vo,riding:!!kindOf(player)},performance.now())
      }},
    emote(id:string,em:number,es:number){const p=records.get(id);if(!p||es<=(p.es??0))return
      Object.assign(p,{em,es,expires:performance.now()+emoteSpan(em)*1000})},
    reconcile(player:Player){const f=fighters.get(player.id);f?.receive(player as CombatPacket,performance.now())},
    move(id:string,pose:Pose){const player=records.get(id);if(!player)return
      // 传送/复活/上下载具会让位置突然跳很远。时间轴只会把它当成一个普通包，
      // 于是新位置闪一帧又被拉回旧位置、再高速滑过去——正是「频闪+瞬移」。
      // 超过 25m 视为不连续：清掉这条缓冲，让新包成为起点。
      if(Math.hypot(pose.x-player.x,pose.z-player.z)>25){
        visible.get(id)?.root.position.set(pose.x,pose.y,pose.z)
        buffers.get(id)?.clear();poses.delete(id)
      }
      // 带 tick 的包进共享时间轴（远端移动的主路径）
      if(typeof pose.k==='number'){
        clock.receive(pose.k,performance.now())
        poseBuffer(id).receive(pose.k,{
          x:pose.x,y:pose.y,z:pose.z,yaw:pose.yaw,v:pose.v,
          bx:pose.bx,bz:pose.bz,byaw:pose.byaw,vo:pose.vo,
          riding:!!kindOf(pose as unknown as Player),
        },performance.now())
      }
      if(player.sd!==undefined && pose.sd!==undefined && player.sd!==pose.sd){
        const view=visible.get(id)
        view?.kit?.drop(view.smoke.view().length)
      }
      // 这些字段只在需要时才发，缺了就是没有
      noteRemoteRider(id,pose.bu)
      Object.assign(player,{vk:'',vp:0,vl:0,vo:0,vh:undefined,vs:undefined,vid:undefined,kd:0,bu:undefined},pose)
      push(player)},
    /** 共乘载具当前位姿（乘客镜头用）。 */
    vehicle:(vh:string)=>crews.get(vh),
    /** 附近有座位的车：to 是车上任意一个人。 */
    vehicles(){
      const out=new Map<string,{to:string;name:string;seats:number;taken:number;speed:number;x:number;y:number;z:number}>()
      for(const p of records.values()){
        const v=p.vh&&crews.get(p.vh);if(!p.vh||!v)continue
        const item=out.get(p.vh)
        if(!item)out.set(p.vh,{to:p.id,name:p.name,seats:p.vk==='car'?4:2,taken:1,speed:p.v,x:v.x,y:v.y,z:v.z})
        else{item.taken++;if(!p.vs){item.to=p.id;item.name=p.name}}
      }
      return [...out.values()]
    },
    occupied(){const ids=new Set<string>();for(const p of records.values())if(p.vid)ids.add(p.vid);return ids},
    avatar(id:string,avatar:Avatar){const player=records.get(id);if(player){hide(id);player.avatar=avatar;nextSort=0}},
    probe:()=>[...visible].map(([id,view])=>({id,name:records.get(id)!.name,avatar:records.get(id)!.avatar,smoke:view.smoke.view().phase,puffs:view.smoke.view().puffs,clip:view.emote?.clip,ready:!!view.mixer,position:view.root.position.toArray()}))}
}
