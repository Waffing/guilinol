// 龟龟打车（IDOK-840）：叫车 → 车沿路开来 → 上车 → 地图上选路边 → 开走 → 过场传送 → 到站 → 下车，车自己开走。
// 联机时人的坐标始终留在路边（只有上下车挪一两米），车和镜头都是本机演出；传送走 walkTo 的正常联机流程。
import * as THREE from 'three'
type Walker = Awaited<ReturnType<typeof import('../walk').walk>>
import type {Veil} from '../ui/loading'
import type {Atlas} from '../map/atlas'
import type {TaxiPick} from '../play/map'
import type {Blocker} from '../traffic/overtake'
import {hits,isDutyScopeActive} from '../input/keymap'
import {isGlobalHotkeyBlocked,isModalOrOverlayOpen} from '../walk/input-guard'
import {getPlayMode} from '../game/play-mode'
import {getState} from '../game/state'
import {vehicleForbiddenAt} from '../game/car-free'
import {getLatestTraffic} from '../traffic/sim'
import {mpEnabled,mpJoining} from '../ui/mp-pref'
import {CAR_SCALE} from '../drive/scale'
import {onPath,taxiDistance,taxiFare,taxiRoads,type RoadPath,type TaxiRoad,type TaxiRoads} from './roads'
import {createTaxiModel,type TaxiModel} from './model'
import {chargeTaxi,taxiBalance} from './payment'
import {createTaxiSound} from './sound'
import {createTaxiUi,taxiTransit} from './ui'

type Phase = 'idle'|'calling'|'coming'|'waiting'|'boarding'|'picking'|'depart'|'transit'|'arriving'|'alighting'|'leaving'
/** 这些阶段人归打车流程管，步行输入停掉 */
const ABOARD:ReadonlySet<Phase> = new Set(['boarding','picking','depart','transit','arriving','alighting'])
export interface TaxiTarget {x:number;z:number;name:string}
export interface TaxiMap {loadAtlas():Promise<Atlas|undefined>;contains(x:number,z:number):boolean;pick(options:TaxiPick):void;cancelPick():void;guide(to:TaxiTarget):void;unguide(to:TaxiTarget):void}
export interface TaxiOptions {
  scene:THREE.Scene; camera:THREE.PerspectiveCamera; walker():Walker|undefined; map():TaxiMap|undefined
  ground(x:number,z:number,hintY?:number):number
  surfaceAt(x:number,z:number):readonly number[]|undefined
  /** 传送期间由过场画代替加载雾幕 */
  travel(x:number,z:number,yaw:number,name:string,cover:{view:Veil;signal:AbortSignal}):Promise<boolean>
  /** 切模式、飞行、室内等不能叫车的全局状态 */
  blocked():boolean
  night():number
  /** 新手引导（IDOK-903）：首单免费、地图预选目的地、到站回调。没有时一切照旧。 */
  newcomer?:TaxiNewcomer
}
export interface TaxiNewcomer {
  /** 这一单是否免费（新手首单还没用掉） */
  freeRide():boolean
  /** 叫车时没指定目的地，就预选这里 */
  preset():TaxiTarget|undefined
  /** 到站；waived = 这一单本该收费、因新手首单免了 */
  arrived(waived:boolean):void
}

/** 步行街、校园里车进不来，最远到 400 米外的路边等 */
const PICKUP_RANGE = 400, GUIDE_FROM = 45, APPROACH = 95, REACH = 7, WAIT_S = 60
/** 门外站位、座位（车身坐标，车头 −Z，已乘 CAR_SCALE） */
const OUT = {x:1.5,z:.5}, SEAT = {x:.34,z:.46}
const smooth = (t:number)=>{const k = Math.min(1,Math.max(0,t)); return k*k*(3-2*k)}
const toast = (text:string)=>window.dispatchEvent(new CustomEvent('walk:toast',{detail:{text,ms:2600}}))

export function createTaxiRide(options:TaxiOptions) {
  const {scene,camera,walker} = options
  const sound = createTaxiSound(), ui = createTaxiUi({board:()=>board(),cancel:()=>cancel()})
  let phase:Phase = 'idle', clock = 0, ride = 0
  const session = Date.now().toString(36)
  let model:TaxiModel|undefined, roads:TaxiRoads|undefined, roadsOf:Atlas|undefined
  let path:RoadPath|undefined, s = 0, speed = 0, kerb = 0, lane = 0, blockedFor = 0, plate = ''
  let pickup:TaxiTarget|undefined
  const stopGuide = ()=>{if(pickup) options.map()?.unguide(pickup); pickup = undefined}
  let preset:TaxiTarget|undefined, target:TaxiTarget&{fare:number;meta:string;waived?:boolean}|undefined
  const pos = new THREE.Vector3(), seat = new THREE.Vector3(), step = new THREE.Vector3(), anchor = new THREE.Vector3()
  const eye = new THREE.Vector3(), look = new THREE.Vector3(), eyeTo = new THREE.Vector3(), lookTo = new THREE.Vector3()
  const a = {x:0,z:0}, b = {x:0,z:0}
  let measure:(()=>number)|undefined
  let yaw = 0, pitch = 0, steer = 0
  let route:THREE.Vector3[] = [], routeLength = 0, honked = false, cut = true
  let transit:ReturnType<typeof taxiTransit>|undefined
  const blocker:Blocker = {x:0,y:0,z:0,yaw:0,halfWidth:.9*CAR_SCALE,halfLength:2.2*CAR_SCALE}

  function set(next:Phase) {
    phase = next; clock = 0
    if(ABOARD.has(next)) document.body.dataset.taxiRide = next; else delete document.body.dataset.taxiRide
  }
  const point = (x:number,z:number,y:number,out:THREE.Vector3)=>{
    const c = Math.cos(yaw), n = Math.sin(yaw)
    return out.set(pos.x+(x*c+z*n)*CAR_SCALE,pos.y+y,pos.z+(-x*n+z*c)*CAR_SCALE)
  }

  // --- 车 ---------------------------------------------------------------------------------------
  function offsetAt(at:number) {
    const near = 1-smooth((Math.abs(at-path!.stop)-3)/18)
    return lane+(kerb-lane)*near
  }
  function place(dt:number) {
    const half = 1.35*CAR_SCALE
    onPath(path!,s+half,offsetAt(s+half),a); onPath(path!,s-half,offsetAt(s-half),b)
    const dx = a.x-b.x, dz = a.z-b.z
    if(Math.hypot(dx,dz)>.2) {
      const next = Math.atan2(-dx,-dz), turn = Math.atan2(Math.sin(next-yaw),Math.cos(next-yaw))
      steer = dt>0&&speed>.5?THREE.MathUtils.clamp(-turn/dt*.9,-1,1):0
      yaw += dt>0?turn*(1-Math.exp(-dt*9)):turn
    }
    const front = options.ground(a.x,a.z,pos.y), rear = options.ground(b.x,b.z,pos.y)
    const y = (front+rear)/2, nose = THREE.MathUtils.clamp(Math.atan2(front-rear,half*2),-.3,.3)
    // 路口接缝偶尔有一两级小台阶，按时间抹平；刚出场直接就位
    const k = dt>0?1-Math.exp(-dt*12):1
    pos.set((a.x+b.x)/2,pos.y+(y-pos.y)*k,(a.z+b.z)/2); pitch += (nose-pitch)*k
  }
  function draw(dt:number,braking:boolean) {
    const signal = Math.sin(performance.now()*.0115)>0, pulling = phase==='coming'||phase==='arriving', parked = speed<.05
    const night = THREE.MathUtils.clamp(options.night(),0,1)
    model!.setNight(night)
    model!.rig.update({pos,heading:yaw,groundPitch:pitch,speed,steerInput:steer,braking,reversing:false,dt,
      headlight:'low',night,rightSignalLit:signal&&(parked||(pulling&&path!.stop-s<30)),leftSignalLit:signal&&(parked||((phase==='depart'||phase==='leaving')&&s-path!.stop<16))})
    blocker.x = pos.x; blocker.y = pos.y; blocker.z = pos.z; blocker.yaw = yaw
  }
  /** 前方 9 米内有车或行人就停；堵了 4 秒还不走，就当对方让了，免得一直等不来车。 */
  function roadBusy(dt:number) {
    const fx = -Math.sin(yaw), fz = -Math.cos(yaw)
    const hit = (x:number,z:number,wide:number)=>{const ahead = (x-pos.x)*fx+(z-pos.z)*fz; return ahead>1&&ahead<9&&Math.abs((x-pos.x)*-fz+(z-pos.z)*fx)<wide}
    const me = walker()
    let busy = !ABOARD.has(phase)&&!!me?.active&&hit(me.position.x,me.position.z,1.3)
    if(!busy) for(const actor of getLatestTraffic()?.actors??[])
      if(Math.abs(actor.y-pos.y)<3&&hit(actor.x,actor.z,.9+actor.halfWidth)){busy = true; break}
    blockedFor = busy?blockedFor+dt:Math.max(0,blockedFor-dt*.5)
    return busy&&blockedFor<4
  }
  /** 开向 `end`（到那里正好停住）；返回是否到了 */
  function drive(dt:number,end:number,top:number,stop = true) {
    // 叫车时停车点那一块路面可能还没载入；快靠边时按实际路沿再量一次
    if(measure&&(phase==='coming'||phase==='arriving')&&path!.stop-s<24){kerb = measure(); measure = undefined}
    const left = end-s, want = roadBusy(dt)?0:stop?Math.min(top,Math.sqrt(Math.max(0,2*2.6*left))+.15):top
    const before = speed
    speed = want<speed?Math.max(want,speed-dt*7):Math.min(want,speed+dt*3.6)
    s = Math.min(end,s+speed*dt)
    const there = end-s<.03
    if(there&&stop) speed = 0
    place(dt); draw(dt,speed<before-.01||speed===0)
    return there
  }

  /** 停车点：路边不压人行道、不挤路边停着的车 */
  function layOut(next:RoadPath) {
    path = next; lane = Math.min(next.width/4,2.7)
    const kindsAt = (at:number,off:number)=>{onPath(next,at,off,a); return options.surfaceAt(a.x,a.z)}
    const heightAt = (at:number,off:number)=>{onPath(next,at,off,a); return options.ground(a.x,a.z,pos.y)}
    // 从行车道往右量到路沿：路面分类变了（人行道、绿化带、广场铺装）或有一级台阶就停。图上路宽只当没载入时的估计。
    const kerbAt = (at:number)=>{
      const middle = kindsAt(at,lane); if(!middle) return Math.max(0,next.width/2-1.6)
      const open = (off:number)=>{
        const kinds = kindsAt(at,off); if(!kinds) return off<next.width/2
        if(kinds.length?!kinds.includes(0)||[1,4,6].some(k=>kinds.includes(k)):middle.length>0) return false
        return heightAt(at,off)-heightAt(at,off-.5)<.06
      }
      let off = 0; while(off<next.width/2+4&&open(off+.25)) off += .25
      return Math.max(0,off-1)
    }
    measure = ()=>kerbAt(next.stop)
    const parked = walker()?.parked('car')??[], base = next.stop
    let best = base
    for(const shift of [0,-6,6,-12,12,-18,18]) {
      const at = base+shift; if(at<8||at>next.length-8) continue
      onPath(next,at,kerbAt(at),b)
      if(!parked.some(p=>Math.hypot(p[0]-b.x,p[2]-b.z)<4.6)){best = at; break}
    }
    next.stop = Math.min(Math.max(best,.5),Math.max(.5,next.length-.5)); kerb = kerbAt(next.stop)
  }
  function summon(next:RoadPath,from:number,height:number,startSpeed:number) {
    if(!model){model = createTaxiModel(); scene.add(model.root,model.rig.smokeGroup)}
    pos.y = height; layOut(next)
    s = Math.max(0,next.stop-from); speed = startSpeed; blockedFor = 0
    model.root.visible = true; model.setDoor(0); place(0); draw(0,false)
  }
  function dismiss() {
    if(model) model.root.visible = false
    ui.hide(); stopGuide(); preset = target = undefined; set('idle')
  }

  // --- 叫车 -------------------------------------------------------------------------------------
  function refusal(player:Walker|undefined) {
    if(!player?.active||options.blocked()) return '走在街上才能叫车'
    if(mpEnabled()&&mpJoining()) return '联机中，稍后再叫车'
    if(isDutyScopeActive()) return '执勤中不能叫车'
    const mission = getState().mission
    if(mission&&!['available','completed','failed','abandoned'].includes(mission.status??'active')) return '任务进行中不能叫车'
    const set = document.body.dataset
    // The shops leave these flags at '0' once their module has loaded, so only '1' means busy (IDOK-1060).
    if(!player.heli.available()||player.combat.f.down||player.combat.f.helping||set.mifenCooking==='1'||set.drinksStaff==='1'||set.drinksHold==='1') return '先忙完手上的事再叫车'
    return ''
  }
  async function loadRoads() {
    const map = options.map(), atlas = await map?.loadAtlas()
    if(!map||!atlas) return undefined
    if(roadsOf!==atlas){roadsOf = atlas; roads = taxiRoads(atlas.roads as TaxiRoad[],(x,z)=>map.contains(x,z)&&!vehicleForbiddenAt(x,z))}
    return roads
  }
  async function hail(to?:TaxiTarget):Promise<boolean> {
    if(phase==='coming'||phase==='waiting'){if(to){preset = to; toast(`目的地改为${to.name}`)} return true}
    if(phase!=='idle'&&phase!=='leaving') return false
    const reason = refusal(walker()); if(reason){toast(reason); return false}
    const welcome = !!options.newcomer?.freeRide()
    if(getPlayMode()==='solo'&&!welcome&&taxiBalance()<taxiFare(0)){toast(`余额不足，起步价 ¥${taxiFare(0)}`); return false}
    dismiss(); set('calling')
    const index = await loadRoads().catch(()=>undefined), player = walker()
    if((phase as Phase)!=='calling') return false
    const again = refusal(player)
    if(!index||again||!player){set('idle'); toast(again||'路网没有载入，请再叫一次'); return false}
    const foot = player.footPosition, hit = index.nearest(foot.x,foot.z,PICKUP_RANGE)
    if(!hit){set('idle'); toast('附近没有车能到的路'); return false}
    preset = to??options.newcomer?.preset(); ride++; honked = false
    plate = `桂C·D${String(1000+Math.floor(Math.random()*9000))}`
    summon(index.path(hit,foot.x,foot.z,APPROACH,70),APPROACH,foot.y,8)
    set('coming')
    onPath(path!,path!.stop,kerb,a)
    if(Math.hypot(a.x-foot.x,a.z-foot.z)>GUIDE_FROM) {
      pickup = {x:a.x,z:a.z,name:'龟龟打车上车点'}; options.map()?.guide(pickup)
      toast(`车进不来这里，到${hit.name||'路边'}上车`)
    }
    return true
  }
  function cancel() {
    if(phase==='coming'||phase==='waiting'){ui.hide(); stopGuide(); preset = undefined; set('leaving')}
    else if(phase==='calling') set('idle')
  }

  // --- 上车、选点 -------------------------------------------------------------------------------
  function canBoard() {
    const player = walker(); if(phase!=='waiting'||!player||refusal(player)) return false
    point(OUT.x,OUT.z,0,step)
    return Math.hypot(player.footPosition.x-step.x,player.footPosition.z-step.z)<REACH
  }
  function board() {
    const player = walker(); if(!canBoard()||!player) return false
    const from = player.heli.figure.position.clone()
    point(OUT.x,OUT.z,0,step); step.y = options.ground(step.x,step.z,pos.y)
    // 人在车左侧就从车尾绕过去，不穿车
    const local = (from.x-pos.x)*Math.cos(yaw)-(from.z-pos.z)*Math.sin(yaw)
    route = [from]
    if(local<.9) route.push(point(-1.5,2.95,0,new THREE.Vector3()),point(1.5,2.95,0,new THREE.Vector3()))
    route.push(step.clone())
    for(const p of route.slice(1)) p.y = options.ground(p.x,p.z,pos.y)
    routeLength = 0; for(let i=1;i<route.length;i++) routeLength += route[i].distanceTo(route[i-1])
    ui.hide(); stopGuide(); player.passenger.board('taxi'); cut = true; set('boarding')
    return true
  }
  function along(points:THREE.Vector3[],metres:number,out:THREE.Vector3) {
    for(let i=1;i<points.length;i++) {
      const l = points[i].distanceTo(points[i-1])
      if(metres<=l||i===points.length-1){
        out.lerpVectors(points[i-1],points[i],l?Math.min(1,metres/l):1)
        return Math.atan2(points[i].x-points[i-1].x,points[i].z-points[i-1].z)
      }
      metres -= l
    }
    return yaw
  }
  function openMap() {
    set('picking')
    const map = options.map(), index = roads
    if(!map||!index){stepOut(); return}
    const here = {x:anchor.x,z:anchor.z}, tour = getPlayMode()==='tour'
    // 新手首单（IDOK-903）：本该收费的那一单免掉；游览模式本来就不收费，免费单留着
    const waived = !tour&&!!options.newcomer?.freeRide(), free = tour||waived
    map.pick({origin:here,preset,
      snap(x,z,reach) {
        const hit = index.nearest(x,z,Math.max(60,reach)); if(!hit) return null
        const metres = taxiDistance(here.x,here.z,hit.x,hit.z), fare = free?0:taxiFare(metres)
        const short = !free&&taxiBalance()<fare, near = metres<150
        return {x:hit.x,z:hit.z,name:hit.name||'无名路',ok:!short&&!near,
          meta:near?'就在附近':`${(metres/1000).toFixed(1)} 公里${waived?` · 新手首单免费`:free?'':` · ¥${fare}`}${short?' · 余额不足':''}`}
      },
      go(choice) {
        if(phase!=='picking') return
        const metres = taxiDistance(here.x,here.z,choice.x,choice.z)
        target = {x:choice.x,z:choice.z,name:choice.name,fare:free?0:taxiFare(metres),meta:choice.meta,waived}
        set('depart'); sound.door(false)
      },
      cancel(){if(phase==='picking') stepOut()},
    })
  }
  function stepOut(){set('alighting'); sound.door(true)}

  // --- 开走、过场、到站 -------------------------------------------------------------------------
  async function go() {
    const to = target!, index = roads!, player = walker()
    const abort = new AbortController()
    set('transit')
    const id = ride, view = transit = taxiTransit({name:to.name,meta:to.meta,onCancel:()=>abort.abort(new DOMException('taxi cancelled','AbortError'))})
    cancelTravel = ()=>abort.abort(new DOMException('taxi aborted','AbortError'))
    const stale = ()=>phase!=='transit'||ride!==id
    try {
      await view.covered
      if(stale()) return
      const hit = index.nearest(to.x,to.z,40), from = {x:anchor.x,z:anchor.z}
      const line = hit&&index.path(hit,from.x,from.z,40,70)
      let landed = false
      if(hit&&line) {
        // 落在行车方向右侧的路边
        onPath(line,line.stop,hit.width/2+1.2,a); onPath(line,Math.min(line.length,line.stop+2),0,b)
        landed = await options.travel(a.x,a.z,Math.atan2(-(b.x-hit.x),-(b.z-hit.z)),to.name,{view,signal:abort.signal}).catch(error=>{console.warn('taxi travel',error); return false})
      }
      if(stale()) return
      const now = walker()
      if(!landed||!now?.active) {
        if(now?.active) {
          place(0); anchor.copy(now.footPosition); summonBack(); now.passenger.board('taxi'); stepOut()
        } else abortRide()
        toast('行程没有完成，没有收费')
        return
      }
      anchor.copy(now.footPosition)
      // 落点可能被挪了几米，车按人的实际位置重新找路边
      const real = index.nearest(anchor.x,anchor.z,60)
      summon(real?index.path(real,anchor.x,anchor.z,40,70):line!,26,anchor.y,9)
      now.passenger.board('taxi'); cut = true; set('arriving'); draw(0,false); frame(0,now)
      if(to.fare) {if(chargeTaxi(to.fare,`${session}-${id}`)) sound.paid(); else toast('扣费没有成功，这趟免单')}
      options.newcomer?.arrived(!!to.waived)
    } finally {
      cancelTravel = undefined
      await view.leave()
      if(transit===view) transit = undefined
    }
  }
  let cancelTravel:(()=>void)|undefined
  function summonBack(){s = path!.stop; speed = 0; place(0); model!.root.visible = true; draw(0,true)}

  // --- 镜头 -------------------------------------------------------------------------------------
  function aim(x:number,y:number,z:number,lx:number,ly:number,lz:number){point(x/CAR_SCALE,z/CAR_SCALE,y,eyeTo); point(lx/CAR_SCALE,lz/CAR_SCALE,ly,lookTo)}
  function frame(dt:number,player:Walker) {
    if(phase==='arriving') {
      // 车从远处驶来：镜头定在停车点前方的路面上
      const at = Math.min(path!.length,path!.stop+7.5)
      onPath(path!,at,Math.max(0,kerb-2.4),a); eyeTo.set(a.x,options.ground(a.x,a.z,anchor.y)+1.35,a.z); lookTo.copy(pos); lookTo.y += .85
    } else if(phase==='depart') {
      // 起步时镜头留在原地慢慢升高，目送车开走
      eyeTo.copy(eye); eyeTo.y += dt*1.5; lookTo.copy(pos); lookTo.y += .8
    } else aim(3.1,1.9,5.2,.6,.75,.1)
    const under = options.ground(eyeTo.x,eyeTo.z,pos.y)+.6; if(eyeTo.y<under&&under-eyeTo.y<4) eyeTo.y = under
    if(cut&&(phase==='arriving'||phase==='picking')) {eye.copy(eyeTo); look.copy(lookTo)}
    else if(cut) {eye.copy(camera.position); camera.getWorldDirection(look); look.multiplyScalar(Math.max(3,eye.distanceTo(player.heli.figure.position))).add(eye)}
    cut = false
    const k = 1-Math.exp(-dt*(phase==='arriving'?6:3.2))
    eye.lerp(eyeTo,phase==='depart'?1:k); look.lerp(lookTo,phase==='arriving'||phase==='depart'?1-Math.exp(-dt*8):k)
    camera.position.copy(eye); camera.lookAt(look)
  }

  // --- 每帧 -------------------------------------------------------------------------------------
  function tick(elapsed:number) {
    if(phase==='idle'||phase==='calling'||phase==='transit') return
    const dt = Math.min(.1,elapsed), player = walker()
    if(!player?.active){abortRide(); return}
    clock += dt
    const passengerSeat = player.passenger
    if(phase==='coming') {
      const there = drive(dt,path!.stop,11)
      ui.coming(plate,path!.stop-s)
      if(there){if(!honked){honked = true; sound.honk()} set('waiting')}
    } else if(phase==='waiting') {
      draw(dt,true); const gap = pos.distanceTo(player.footPosition)
      ui.ready(plate,gap,canBoard())
      if(gap>25) clock = Math.max(0,clock-dt*.75)
      if(clock>WAIT_S||gap>PICKUP_RANGE+120){toast('等太久，车先走了'); cancel()}
    } else if(phase==='boarding') {
      const walking = routeLength/3.2, t = clock-walking
      model!.setDoor(smooth((clock-walking+.45)/.45)*(1-smooth((t-.95)/.4)))
      if(clock-dt<walking-.45&&clock>=walking-.45||clock-dt<=0&&walking<.45) sound.door(true)
      if(t<0) {const angle = along(route,clock*3.2,step); passengerSeat.pose('taxi',step,angle,'walk',dt,false)}
      else {
        const k = smooth(t/.75); point(SEAT.x,SEAT.z,.08,seat); point(OUT.x,OUT.z,0,step); step.y = route[route.length-1].y
        anchor.copy(step); step.lerp(seat,k); passengerSeat.pose('taxi',step,yaw+Math.PI,k>.35?'sit':'walk',dt,k>=1)
      }
      draw(dt,true); frame(dt,player)
      if(t>1.5){sound.door(false); openMap()}
    } else if(phase==='picking') {
      draw(dt,true); passengerSeat.pose('taxi',anchor,yaw+Math.PI,'sit',dt,true); frame(dt,player)
    } else if(phase==='depart') {
      drive(dt,path!.length,10,false); passengerSeat.pose('taxi',anchor,yaw+Math.PI,'sit',dt,true); frame(dt,player)
      if(clock>2.6||path!.length-s<1) void go()
    } else if(phase==='arriving') {
      const there = drive(dt,path!.stop,9)
      passengerSeat.pose('taxi',anchor,yaw+Math.PI,'sit',dt,true); frame(dt,player)
      if(there&&!transit) stepOut()
    } else if(phase==='alighting') {
      model!.setDoor(smooth(clock/.45)*(1-smooth((clock-1.7)/.4)))
      point(SEAT.x,SEAT.z,.08,seat); point(OUT.x,OUT.z,0,step); step.y = options.ground(step.x,step.z,pos.y)
      const out = smooth((clock-.4)/.7), away = smooth((clock-1.1)/.6)
      // 下车后往路边再走两步，给车让出来
      if(away>0) {point(OUT.x+1.1,OUT.z+.2,0,seat); seat.y = options.ground(seat.x,seat.z,pos.y); if(Math.abs(seat.y-step.y)<.5) step.lerp(seat,away)}
      else step.lerpVectors(seat,step,out)
      passengerSeat.pose('taxi',step,yaw+Math.PI/2,out<.4?'sit':'walk',dt,clock<.4)
      draw(dt,true); frame(dt,player)
      if(clock>2.1) {
        sound.door(false); const at = step.clone()
        preset = target = undefined; set('leaving'); passengerSeat.alight('taxi',at); player.face(yaw,.2)
      }
    } else if(phase==='leaving') {
      model!.setDoor(0)
      const end = drive(dt,path!.length,10,false)
      if(end||clock>14) dismiss()
    }
  }
  function abortRide() {
    if(phase==='idle') return
    const picking = phase==='picking'
    cancelTravel?.(); transit?.remove(); transit = undefined
    dismiss()
    if(picking) options.map()?.cancelPick()
  }

  window.addEventListener('keydown',event=>{
    if(event.repeat) return
    if(ABOARD.has(phase)) {
      // 上下车动画期间吞掉动作键，免得顺手开了旁边的店或骑走路边的车；Esc、地图搜索不受影响
      if(phase!=='picking'&&(hits(event.code,'interact')||hits(event.code,'view')||event.code==='KeyV'||event.code==='KeyM')) {event.stopImmediatePropagation(); event.preventDefault()}
      return
    }
    if(isGlobalHotkeyBlocked(event.target)) return
    if(phase==='waiting'&&hits(event.code,'interact')) {
      const decision = walker()?.shop.getInteractDecision?.()
      if(decision&&decision.action!=='none'&&decision.priority>=1&&decision.priority<=4) return
      if(board()){event.stopImmediatePropagation(); event.preventDefault()}
    } else if(hits(event.code,'taxi')&&walker()?.active&&walker()?.vehicle==='foot'&&!isModalOrOverlayOpen()) {event.preventDefault(); void hail()}
  },true)
  window.addEventListener('taxi:hail',event=>void hail((event as CustomEvent<TaxiTarget|undefined>).detail??undefined))

  return {
    tick,hail,board,cancel,abort:abortRide,
    get active(){return ABOARD.has(phase)},
    get phase(){return phase},
    /** 停着 / 开着的车，给街上的车流避让 */
    get blocker(){return model?.root.visible&&phase!=='transit'?blocker:undefined},
    get probe(){return {phase,plate,s,speed,stop:path?.stop??0,length:path?.length??0,kerb,lane,yaw,car:{x:pos.x,y:pos.y,z:pos.z},anchor:{x:anchor.x,y:anchor.y,z:anchor.z},door:model?.door??0,target}},
  }
}
export type TaxiRide = ReturnType<typeof createTaxiRide>
