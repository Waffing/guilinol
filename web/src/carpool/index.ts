// 共乘（IDOK-839）：附近有空座的车 → F 上车；乘客期间接管人物与镜头（同公交 / 直升机），座位由联机服务裁定。
import * as THREE from 'three'
import {hits} from '../input/keymap'
import {isGlobalHotkeyBlocked,isModalOrOverlayOpen} from '../walk/input-guard'
import {vehicleModel} from '../walk/vehicle-model'
import {seatPoint,type VehiclePose} from './seats'
import {createSeatUi} from './ui'
import {REASONS,onRide,ride,rideOp,type RidePacket,type RideState} from './state'
import type {walk} from '../walk'

type Walker=Awaited<ReturnType<typeof walk>>
const REACH=4.2

export function createCarpool({scene,camera,walker}:{scene:THREE.Scene;camera:THREE.PerspectiveCamera;walker:()=>Walker|undefined}){
  const toast=(text:string)=>window.dispatchEvent(new CustomEvent('walk:toast',{detail:{text,ms:2200}}))
  let offer:{to:string}|null=null,aboard=false,nextScan=0,spare:THREE.Mesh|null=null
  const pose:VehiclePose={x:0,y:0,z:0,yaw:0,pitch:0,lean:0,speed:0}
  const actor=new THREE.Vector3(),turn=new THREE.Quaternion(),euler=new THREE.Euler(0,0,0,'YXZ'),focus=new THREE.Vector3(),eye=new THREE.Vector3()
  const ui=createSeatUi({
    seat:seat=>rideOp('seat',{seat}),kick:seat=>rideOp('kick',{seat}),lock:on=>rideOp('lock',{on}),
    leave:()=>rideOp('leave'),board,
  })
  function board(){if(offer)rideOp('join',{to:offer.to})}
  function dropSpare(){spare?.removeFromParent();spare=null}
  function setOffer(next:typeof offer,text=''){
    offer=next;ui.offer(text)
    if(next)document.body.dataset.carpoolOffer='1';else delete document.body.dataset.carpoolOffer
  }

  function enter(state:RideState){
    const player=walker();if(!player)return
    aboard=true;document.body.dataset.carpool='passenger';setOffer(null)
    player.passenger.board('carpool')
    player.heli.resetView(0,.3)
    Object.assign(pose,state.vehicle,{pitch:0,lean:0,speed:0})
  }
  function exit(packet:RidePacket){
    aboard=false;delete document.body.dataset.carpool;dropSpare()
    const player=walker();if(!player?.active)return
    player.carpool.exit(lastMode,pose.x,pose.y,pose.z,pose.yaw)
    if(packet.park)player.carpool.adopt(packet.park,false)
  }
  let lastMode:'bike'|'car'='bike'
  onRide((next,packet)=>{
    const player=walker()
    if(packet.handed)player?.carpool.surrender()
    // 已经拿到驾驶位、载具还没在本地接手：交给步行系统开车，随后的 vstate 就是确认
    if(next&&aboard&&next.seat===0){
      const v=next.vehicle
      aboard=false;delete document.body.dataset.carpool;dropSpare()
      player?.carpool.adopt({p:v.p,x:v.x,y:v.y,z:v.z,yaw:v.yaw},true)
    }else if(next&&next.seat>0){
      lastMode=next.vehicle.mode
      if(!aboard)enter(next)
    }else if(!next&&aboard)exit(packet)
    if(packet.reason&&packet.reason!=='left'&&REASONS[packet.reason])toast(REASONS[packet.reason])
    ui.update(next,player?.net?.me().id??'')
  })
  window.addEventListener('glol:ride-ack',event=>{const {ok,reason}=(event as CustomEvent).detail;if(!ok&&reason)toast(REASONS[reason]??'操作没有成功')})

  window.addEventListener('keydown',event=>{
    if(event.repeat||isGlobalHotkeyBlocked(event.target))return
    if(hits(event.code,'interact')&&(aboard||offer)){
      event.stopImmediatePropagation();event.preventDefault()
      if(aboard)rideOp('leave');else board()
    }else if(aboard&&/^Digit[1-4]$/.test(event.code)){
      const seat=Number(event.code.slice(5))-1,state=ride()
      event.stopImmediatePropagation();event.preventDefault()
      if(state&&seat<state.vehicle.seats.length&&seat!==state.seat)rideOp('seat',{seat})
    }
  },true)

  function scan(player:Walker){
    const net=player.net,now=performance.now()
    if(now<nextScan)return
    nextScan=now+200
    player.carpool.setOccupied(net?.occupied()??new Set())
    if(!net||ride()||!player.heli.available()||isModalOrOverlayOpen()){setOffer(null);return}
    // 店铺、扶车、执勤等更急的交互不抢 F
    const decision=player.shop.getInteractDecision?.()
    if(decision&&decision.action!=='none'&&decision.priority<=4){setOffer(null);return}
    const at=player.footPosition,near=net.vehicles().filter(v=>v.taken<v.seats&&v.speed<3&&Math.abs(v.y-at.y)<3)
      .map(v=>({v,d:Math.hypot(v.x-at.x,v.z-at.z)})).filter(item=>item.d<REACH).sort((a,b)=>a.d-b.d)[0]
    if(near)setOffer({to:near.v.to},`搭 ${near.v.name} 的${near.v.seats===4?'车':'电动车'} ${near.v.taken}/${near.v.seats}`)
    else setOffer(null)
  }

  function tick(dt:number){
    const player=walker()
    if(!player?.active){if(aboard){aboard=false;delete document.body.dataset.carpool;dropSpare();rideOp('leave')}if(offer)setOffer(null);return}
    const state=ride()
    if(!aboard||!state){scan(player);return}
    const v=state.vehicle
    // 有驾驶员或别的乘客时由 net-players 画车；车上只剩我，就自己画
    const live=player.net?.vehicle(v.id)
    if(live){Object.assign(pose,live);dropSpare()}
    else{
      const driven=!!v.seats[0]
      if(!driven)Object.assign(pose,{x:v.x,y:v.y,z:v.z,yaw:v.yaw,pitch:0,lean:0,speed:0})
      if(!spare){spare=vehicleModel(v.k==='sbike'?'bike':v.k,v.p,{shared:v.k==='sbike',kickstand:false}) as THREE.Mesh;scene.add(spare)}
      spare.position.set(pose.x,pose.y,pose.z);spare.rotation.set(pose.pitch,pose.yaw,pose.lean,'YXZ')
    }
    seatPoint(v.k,state.seat,pose,actor)
    turn.setFromEuler(euler.set(pose.pitch*.45,pose.yaw,pose.lean*.9,'YXZ'))
    player.carpool.sit(actor,pose.yaw,turn,v.k,state.seat,pose.speed,dt)
    if(document.body.dataset.photo==='on')return
    const view=player.heli.view(),yaw=pose.yaw+view.yaw,pitch=THREE.MathUtils.clamp(view.pitch,.05,1.2),radius=(v.mode==='car'?6.5:4.2)+view.arm*.5
    focus.set(pose.x,pose.y+1.35,pose.z)
    eye.set(Math.sin(yaw)*Math.cos(pitch),Math.sin(pitch),Math.cos(yaw)*Math.cos(pitch)).multiplyScalar(radius)
    camera.position.copy(focus).add(eye);player.carpool.clampCamera(focus,camera.position);camera.lookAt(focus)
  }
  return {tick,get active(){return aboard}}
}
