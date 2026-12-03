import * as THREE from 'three'
import {isNight,isSunriseSet} from '../achievements/catalog'
import {listShops} from '../game/shops'
import {spots} from '../play/spots'
import type {MountActorSnapshot} from '../traffic'
import type {Host} from '../play/host'
import './drone.css'
import {DRONE_IDS, drone, type DroneId} from './specs'
import {buildDroneAsync, disposeDrone, spinProps, type DroneMesh} from './models'
import {createFlight, cancelReturn, landNow, lensPose, liftOff, requestHome, stepFlight, telemetry, type Flight, type Sticks} from './flight'
import {PilotInput, type DroneAction} from './input'
import {stepAcro, ACRO_CENTER, type Acro} from './acro'
import {createRc, type RcView} from './rc-ui'
import {createNav, type NavMark, type NavTarget, type NavView} from './radar'
import {createRoute, type RouteView} from './route'
import {addWear, batteryOf, chargeFleet, clearDamage, damageOf, DAMAGE_INTEGRITY, healthSnapshot, integrityOf, raiseDamage, resetHealth, setBattery, setCharging, stateOf, CHARGE_SECONDS, type DamageCause} from './health'
import {campusReturn} from './campus-return'
import {getState} from '../game/state'
import {setAirFishPose} from '../game/air-fish'
import {roster} from '../mp-roster'
import {applyFine} from '../game/commerce'
import {recordingProblem, startRecording, saveRecording, type Recording} from '../gear/video'

// IDOK-215: 机库 → 放置 → 起飞 → 遥控画面。The dock entry opens the hangar; once a drone is out,
// the same entry becomes 起飞, and the RC overlay takes over the camera until 退出.

export type LoadKind = 'none' | 'cargo' | 'person' | 'ebike' | 'car'

/** IDOK-653: 遥控画面里扫描到的可挂载物。人、车、电动车/外卖都走同一张表。 */
export interface MountCandidate {
  id:string
  kind:Exclude<LoadKind,'none'>
  label:string
  weightG:number
  x:number
  /** 目标的世界高度；空中吊挂时要算飞机与目标的落差。 */
  y?:number
  z:number
  /** 到飞机的水平距离（米），面板里直接显示。 */
  distance?:number
  /** 真人玩家（联机）才带；挂载前要本人确认。 */
  playerId?:string
  /** 本机玩家自己：不需要确认，挂上后把玩家本体吊到机腹下一起飞。 */
  self?:boolean
  /** 车辆涂装索引。 */
  paint?:number
}

/** IDOK-613: 地图上的一块残骸标记。 */
export interface DroneWreck {
  id:DroneId
  label:string
  cause:DamageCause
  x:number
  z:number
  since:number
}

export interface DroneMode {
  tick(dt:number):void
  open():void
  get active():boolean
  get placed():DroneId|null
  mountEntry(host:HTMLElement):void
  /** IDOK-613: 损坏待修的机身位置，地图据此画残骸标记并导航过去。 */
  wrecks():DroneWreck[]
  /** 当前在飞/已放置机身的位置（没有就是 null），开图与挂载扫描用。 */
  position():{x:number,z:number}|null
  /** IDOK-643: 成就引擎用 —— 在飞时的机身坐标/高度（离地也算在飞）。 */
  flightPose():{x:number;y:number;z:number;active:boolean}|null
  /** Test hook: place + lift off + enter RC without a pointer. */
  debugStart?(id:DroneId):Promise<void>
  /**
   * Test hook: advance the flight model without waiting for animation frames. Software rendering
   * can drop to a frame every few seconds, so wall-clock stepping makes the suite flaky.
   */
  debugStep?(dt:number, repeats?:number):Record<string,unknown>|null
  debugState?():Record<string,unknown>
  /** IDOK-529: reset the hangar records (battery + damage) between test runs. */
  debugReset?():void
  /** IDOK-613: 测试钩子 —— 直接把某台的电量写成指定值（不影响损坏状态）。 */
  debugBattery?(id:DroneId, percent:number):number
  /** IDOK-613: 测试钩子 —— 开关游戏时间，用来验证充电是否跟着游戏速度走。 */
  debugFlow?(on:boolean):boolean
  /** IDOK-613: 测试钩子 —— 直接挂一个指定类型的载荷（不依赖附近刚好有人）。 */
  debugMount?(kind:Exclude<LoadKind,'none'>):boolean
  /** IDOK-613: 测试钩子 —— 往「附近可挂载」里塞一项，验证面板按钮。 */
  debugAddMount?(kind:Exclude<LoadKind,'none'>):boolean
  /** 测试钩子 —— 直接设载重（克），用来比较空载 / 半载 / 满载的限速与实飞速度。 */
  debugSetLoad?(grams:number):number
  /** IDOK-653: 测试钩子 —— 在任意世界坐标跑一次真实扫描，验证数据源接线。 */
  debugScanAt?(x:number,y:number,z:number):Record<string,unknown>[]
  /** 测试钩子 —— 直接挂载「我自己」（不依赖扫描时机）。 */
  debugMountSelf?():boolean
  /** 测试钩子 —— 把飞机瞬移到世界坐标，用来飞到河边钓点上空。 */
  debugFlyTo?(x:number,y:number,z:number):boolean
  /** 测试钩子 —— 开关空中垂钓。 */
  debugAirFish?(on:boolean):boolean
  debugCrash?(cause?:DamageCause):boolean
  debugRepair?(seconds:number):number|null
  /** Test hook: third-person chase camera on the placed / flying drone (null = normal camera). */
  debugChase?(view:{distance:number; height:number; side:number}|null):void
}

const PLACE_DISTANCE = 4.2
const PLACE_SIDE = .42
/** IDOK-653: 挂载物的估重；运载机 200 kg 以内才允许挂，超重的照旧列出来但标「超载」。 */
const MOUNT_WEIGHT:Record<Exclude<LoadKind,'none'>,number> = {cargo:100000,person:80000,ebike:80000,car:1200000}
/** 店铺门口待送的外卖箱比整车轻得多，单独给个重量。 */
const DELIVERY_BOX_G = 25000
/** IDOK-653: 遥控画面里附近可挂载物的水平扫描半径（米）。 */
const MOUNT_SCAN = 40
/** 从空中往下吊：目标在飞机下方这段落差内都算「飞到上方」；比飞机还高的楼顶物件不算。 */
const MOUNT_MAX_DROP = 90
const MOUNT_MAX_ABOVE = 12
/** 联机挂真人：等对方确认的时长，比服务端 20 秒的有效期略长；确认卡略短，保证点了就算数。 */
const MOUNT_WAIT_MS = 21000
const CONSENT_MS = 18000
/** 拒绝之后一分钟内不再弹同一个人的请求。 */
const CONSENT_MUTE_MS = 60000
/** IDOK-613: 维修一次 10 元，修好才允许充电。 */
const REPAIR_FEE = 10

export function droneMode(host:Host, deps:{
  groundAt:(x:number,z:number)=>number
  name:()=>string
  spots?:()=>NavTarget[]
  /** IDOK-529: solid-world probe for 自动避障 and for spotting a crash into a building. */
  blockedAt?:(x:number,y:number,z:number)=>boolean
  /** IDOK-529: 桂林的天气 —— 淋雨会把机身泡坏。 */
  raining?:()=>boolean
  /** IDOK-529: 水面高度（没有水就是 null），落水直接报废。 */
  waterY?:(x:number,z:number)=>number|null
  /** IDOK-613: 机库里点损坏的卡片时，直接把步行导航设到残骸。 */
  navigateTo?:(x:number,z:number,name:string)=>void
  /** 飞机水平位置是否落在钓区水面上空（空中垂钓判定，由 play 层用 fishing/zones 提供）。 */
  fishingAt?:(x:number,z:number)=>boolean
  /** 把真实地图底图画到导航盘画布上（play/map.ts 的 paint，mini 模式）；返回是否已就绪。 */
  paintMap?:(g:CanvasRenderingContext2D,w:number,h:number,dpr:number,cx:number,cz:number,scale:number)=>boolean
}):DroneMode {
  const input = new PilotInput()
  let placed:DroneId|null = null
  let mesh:DroneMesh|null = null
  let flight:Flight|null = null
  let rc:RcView|null = null
  // IDOK-527: 空中导航 —— 小地图/雷达（radar.ts）+ 目标循环 + 自动飞。
  let nav:NavView|null = null
  let navSpots:NavTarget[] = []
  let navIndex = 0
  let navAuto = false
  // IDOK-529: 避障开关、损坏/维修状态、返航路线、寻找损坏机的信标。
  let avoidance = true
  let obstacle = 0
  let repairTimer = 0
  /** IDOK-530: 机内进水量（%）。下雨慢慢渗、贴水面猛灌，满了才算坏 —— 不是淋一下就报废。 */
  let moisture = 0
  /** 撞击连击冷却，避免同一堵墙每帧扣一次完整度。 */
  let hitCooldown = 0
  /** 四面障碍距离（米），避障红边用它画。 */
  const near = {front:Infinity,back:Infinity,left:Infinity,right:Infinity}
  /** IDOK-530: 云台不再跟着滑块瞬移，滑到目标值再慢慢追（灵敏度调低）。 */
  let gimbalTarget = 0
  /** IDOK-530: 地图上手动点的导航点。 */
  let customTarget:NavTarget|null = null
  /** 上一帧机身是否已经在实体里 —— 只有「刚撞上」才算事故（IDOK-529）。 */
  let wasBlocked = false
  let route:RouteView|null = null
  let beacon:THREE.Group|null = null
  let repairButton:HTMLButtonElement|null = null
  let findHint = ''
  /** IDOK-613: 当前挂着的载荷（遥控画面里点「挂载」后才有）。 */
  let mounted:MountCandidate|null = null
  let loadMesh:THREE.Object3D|null = null
  /** 货已经在机身上挂着了。 */
  let loadAttached = false
  /** 遥控画面里「附近可挂载」的刷新节拍。 */
  let mountScanAt = 0
  let mountables:MountCandidate[] = []
  /** IDOK-613: 联机挂真人时等待对方确认的请求。 */
  let pendingMount:{playerId:string;req:string;at:number}|null = null
  /** 最后一个确认不在实体里的位置：撞进墙里时退回这里，避免一帧一帧往里蹭。 */
  let safePos:THREE.Vector3|null = null
  /** 上一帧的障碍距离，只在「从无到有」时提示一次，避免每帧 toast 刷屏。 */
  let lastObstacle = 0
  let obstacleToastAt = 0
  /** 走近残骸时自动生成残骸模型 / 信标，避免只在地图上导航过来却没人可修。 */
  let wreckScanAt = 0
  let seekingId:DroneId|null = null
  let recording:{rec:Recording; started:number}|null = null
  let hint:HTMLElement|null = null
  const lens = {pos:new THREE.Vector3(),yaw:0,pitch:0}
  /** 特技翻滚摇杆（遥控画面中间那根）的当前杆量。 */
  let acroInput:Acro = {...ACRO_CENTER}

  // --- Hangar (机库): pick an aircraft, it lands a few metres ahead.
  const mask = document.createElement('div')
  mask.className = 'about-mask drone-mask'
  mask.hidden = true
  mask.innerHTML = `<div class="about-panel drone-panel" role="dialog" aria-label="无人机">
      <header><h2>无人机机库</h2><button class="about-close" aria-label="关闭">×</button></header>
      <div class="drone-grid"></div>
      <p class="drone-foot">选一台放到身前；没满电点「充电」，损坏的点卡片导航过去修（维修 ¥10，修好才能充电）。运载机进遥控画面后，左侧「附近可挂载」会自动扫描 40 m 内的路人、电动车、外卖箱与轿车，点一下就能吊起来，超重的会标出来。放好后点物品栏的遥控器进遥控画面（键盘 5）。</p>
    </div>`
  document.body.append(mask)
  const grid = mask.querySelector<HTMLElement>('.drone-grid')!
  mask.querySelector<HTMLButtonElement>('.about-close')!.onclick = () => closeHangar()
  mask.addEventListener('pointerdown',event => { if (event.target === mask) closeHangar() })

  // 载重：重量是唯一标准。货重可调，货/人/车都只在「不超过该机型载荷」时可选。
  function payloadOf(id:DroneId|null):number { return id ? drone(id).payloadG ?? 0 : 0 }
  /** IDOK-529: what the hangar card shows — parked battery plus any damage the airframe took. */
  function stateFor(id:DroneId) {
    const state = stateOf(id)
    return {battery:state.battery,charging:state.charging,damage:state.damage,integrity:state.integrity}
  }
  function loadGrams():number {
    return mounted ? Math.min(mounted.weightG,payloadOf(placed) || mounted.weightG) : 0
  }
  function kgText(grams:number):string {
    return grams % 1000 ? `${(grams / 1000).toFixed(1)} kg` : `${(grams / 1000).toFixed(0)} kg`
  }

  function renderHangar() {
    grid.innerHTML = DRONE_IDS.map(id => {
      const spec = drone(id)
      const isOut = placed === id
      const cap = spec.payloadG ?? 0
      const health = stateFor(id)
      const broken = health.damage
      const battery = Math.round(health.battery)
      // IDOK-530: 损坏的机身也要看得到电量 —— 修好之后能飞多久是选它的关键。
      const state = `<span class="drone-batt${battery < 20 ? ' is-low' : ''}${health.charging && battery < 100 ? ' is-charging' : ''}"><i style="width:${battery}%"></i><b>${battery}%${health.charging && battery < 100 ? ' 充电中' : ''}</b></span>`
      // IDOK-530: 完整度没满时要看得见 —— 撞过但还没坏的机身会带着伤留在机库里。
      const wear = !broken && health.integrity < 99.5
        ? `<span class="drone-wear${health.integrity < 45 ? ' is-low' : ''}">完整度 ${Math.round(health.integrity)}%</span>`
        : ''
      // IDOK-613: 充电改手动 —— 没满电才给按钮；损坏的先把「先修复」说清楚。
      const charge = broken
        ? `<span class="drone-charge-lock">损坏 · 修复后才能充电</span>`
        : battery >= 100
          ? ''
          : `<i class="drone-charge${health.charging ? ' on' : ''}" data-charge="${id}" role="button" tabindex="0" title="${health.charging ? '点一下停止充电' : `点一下开始充电，约 ${Math.max(1,Math.ceil((100 - battery) / (100 / CHARGE_SECONDS)))} 秒充满（按游戏时间）`}">${health.charging ? '充电中 · 点停' : '充电'}</i>`
      const cta = broken ? '寻找无人机' : isOut ? '召回' : '放到身前'
      return `<button class="drone-card${isOut ? ' out' : ''}${broken ? ' broken' : ''}" data-drone="${id}" type="button">
        <span class="drone-name">${spec.name}</span>
        <span class="drone-tag">${spec.tagline}</span>
        ${state}
        ${broken ? `<span class="drone-damage">${broken.cause}损坏</span>` : ''}
        ${wear}
        ${charge}
        <dl>
          <div><dt>相机</dt><dd>${spec.camera.sensor}</dd></div>
          <div><dt>画质</dt><dd>${spec.video.res}${spec.video.fps} · ${spec.camera.mp}MP</dd></div>
          <div><dt>续航</dt><dd>${spec.flightMin} 分钟</dd></div>
          <div><dt>极速</dt><dd>${spec.speed} m/s</dd></div>
          <div><dt>升限</dt><dd>${spec.ceiling} m</dd></div>
          <div><dt>图传</dt><dd>${spec.transmitKm} km</dd></div>
          <div><dt>重量</dt><dd>${(spec.weightG / 1000).toFixed(2)} kg</dd></div>
          <div><dt>遥控</dt><dd>${spec.rc === 'simple' ? '傻瓜式' : '专业遥控器'}</dd></div>
        </dl>
        ${cap ? `<span class="drone-load">载荷 ${(cap / 1000).toFixed(0)} kg · 遥控画面自动扫描附近 40 m 可挂载物</span>` : ''}
        <span class="drone-cta">${cta}</span>
      </button>`
    }).join('')
    for (const card of Array.from(grid.querySelectorAll<HTMLElement>('[data-drone]'))) {
      card.onclick = () => void choose(card.dataset.drone as DroneId)
    }
    // IDOK-613: 机库里点充电 / 点挂载 —— 都是卡片里的独立动作，不触发「选机」。
    for (const button of Array.from(grid.querySelectorAll<HTMLElement>('[data-charge]'))) {
      button.onclick = event => {
        event.stopPropagation()
        const id = button.dataset.charge as DroneId
        const state = stateOf(id)
        if (state.damage) {
          window.dispatchEvent(new CustomEvent('walk:toast',{detail:{text:`${drone(id).short} 还损坏着，先修复才能充电`,ms:3200}}))
          return
        }
        if (state.battery >= 100) return
        const on = !state.charging
        setCharging(id,on)
        renderHangar()
        window.dispatchEvent(new CustomEvent('walk:toast',{detail:{text:on ? `开始充电 · ${drone(id).short}` : `已停止充电 · ${drone(id).short}`,ms:2400}}))
      }
    }
  }

  let showFrame = 0

  /** IDOK-613: 充电时卡片上的电量和「充电中」要跟着走，不能只在打开机库那一刻画一次。 */
  function paintHangarLive() {
    if (mask.hidden) return
    for (const card of Array.from(grid.querySelectorAll<HTMLElement>('[data-drone]'))) {
      const id = card.dataset.drone as DroneId
      const state = stateOf(id)
      const battery = Math.round(state.battery)
      const batt = card.querySelector<HTMLElement>('.drone-batt')
      if (batt) {
        batt.classList.toggle('is-low',battery < 20)
        batt.classList.toggle('is-charging',state.charging && battery < 100)
        const bar = batt.querySelector<HTMLElement>('i')
        if (bar) bar.style.width = `${battery}%`
        const text = batt.querySelector<HTMLElement>('b')
        if (text) text.textContent = `${battery}%${state.charging && battery < 100 ? ' 充电中' : ''}`
      }
      const charge = card.querySelector<HTMLElement>('[data-charge]')
      if (charge) {
        if (state.damage || battery >= 100) charge.remove()
        else {
          charge.textContent = state.charging ? '充电中 · 点停' : '充电'
          charge.classList.toggle('on',state.charging)
        }
      }
    }
  }

  function openHangar() {
    // IDOK-526: the hangar is reachable from inside the RC screen too — leaving the session first,
    // otherwise the mask renders under a panel that owns the pointer layer.
    if (rcActive) exitRc()
    renderHangar()
    mask.hidden = false
    cancelAnimationFrame(showFrame)
    showFrame = requestAnimationFrame(() => mask.classList.add('show'))
  }
  function closeHangar() {
    // A close that lands before the opening frame (slow devices) must also cancel the pending fade-in,
    // otherwise the frame re-adds .show and the hangar stays up.
    cancelAnimationFrame(showFrame)
    mask.classList.remove('show')
    setTimeout(() => { if (!mask.classList.contains('show')) mask.hidden = true },220)
  }

  async function choose(id:DroneId) {
    if (placing) return
    // IDOK-529: 损坏的飞机不能拿出去飞 —— 卡片变成「寻找无人机」，先把人带到残骸跟前。
    const damage = damageOf(id)
    if (damage) {
      closeHangar()
      seekWreck(id)
      // IDOK-613: 「损坏的可以点击导航」—— 和地图上点残骸一样，直接把步行路线设过去。
      deps.navigateTo?.(damage.x,damage.z,`${drone(id).short} 残骸`)
      return
    }
    if (rcActive) exitRc()
    if (placed === id) { recall(); closeHangar(); return }
    await place(id)
    closeHangar()
  }

  async function place(id:DroneId) {
    if(document.body.dataset.helicopter)return
    if (placing) return
    if (damageOf(id)) {
      window.dispatchEvent(new CustomEvent('walk:toast',{detail:{text:`${drone(id).short} 还损坏着，先修好再飞`,ms:3200}}))
      return
    }
    placing = true
    try {
      // IDOK-529: 换机 = 旧机回仓，新机带上自己在仓库里攒下的电量。
      recall()
      loadAttached = false
      const built = await buildDroneAsync(id)
      mesh = built
      placed = id
      host.scene.add(built.root)
      const spec = drone(id)
      const origin = host.walker()?.active ? host.walker()!.position : host.camera.position
      const yaw = host.walker()?.active ? host.walker()!.yaw : 0
      // Ahead and a little to the right, so the third-person camera behind the walker can see it.
      const aim = yaw - PLACE_SIDE
      const x = origin.x - Math.sin(aim) * PLACE_DISTANCE
      const z = origin.z - Math.cos(aim) * PLACE_DISTANCE
      const groundY = deps.groundAt(x,z)
      const y = (Number.isFinite(groundY) ? groundY : origin.y) + spec.height * .8
      flight = createFlight(spec,new THREE.Vector3(x,y,z),yaw)
      safePos = flight.pos.clone()
      wasBlocked = false
      flight.load = spec.payloadG ? loadGrams() : 0
      flight.battery = batteryOf(id)
      setBattery(id,flight.battery,false)
      built.root.position.set(x,y,z)
      built.root.rotation.y = yaw
      showHint(`已放置 ${spec.short} · ${flight.battery.toFixed(0)}% 电量 · 点物品栏的遥控器进遥控画面`)
      refreshDock()
      notifySlot()
    } finally {
      placing = false
    }
  }

  function recall() {
    if (rcActive) exitRc()
    // IDOK-613: 回仓的飞机不再自动充电；电量留在仓库里，等玩家在机库点「充电」。
    if (placed && flight) setBattery(placed,flight.battery,false)
    if (mesh) { disposeDrone(mesh); mesh = null }
    detachLoad()
    loadAttached = false
    mounted = null
    flight = null
    placed = null
    hideHint()
    refreshDock()
    notifySlot()
  }

  function showHint(text:string) {
    if (!hint) { hint = document.createElement('div'); hint.className = 'drone-hint'; document.body.append(hint) }
    hint.textContent = text
    hint.hidden = false
  }
  function hideHint() { if (hint) hint.hidden = true }

  // --- 损坏 / 维修 / 寻找（IDOK-529）
  // A crashed airframe stays in the world as a wreck: the hangar card turns into 「寻找无人机」,
  // the pilot walks up to it, holds 维修 for 30 s and the fleet gets the aircraft back.
  let wreck:{id:DroneId; pos:THREE.Vector3; mesh:DroneMesh; cause:DamageCause}|null = null

  function crash(cause:DamageCause) {
    if (!flight || !mesh || !placed) return
    const id = placed
    const at = flight.pos.clone()
    raiseDamage(id,cause,{x:at.x,y:at.y,z:at.z})
    // IDOK-643: 成就 —— 炸机/潜水按原因记账（撞击按当前完整度折算损伤）。
    window.dispatchEvent(new CustomEvent('glol:drone-crash',{detail:{cause,damage:cause === '落水' || cause === '淋雨' ? 100 : Math.max(0,100 - integrityOf(id))}}))
    if (rcActive) exitRc()
    // IDOK-618: 摔进关着门的校园里走不过去，残骸改到校外公共街道上，走近时再重建模型。
    const back = campusReturn(at.x,at.z)
    const wreckMesh = mesh
    wreckMesh.root.position.y = deps.groundAt(at.x,at.z) + drone(id).height * .32
    wreckMesh.root.rotation.set(cause === '落水' ? 0 : .35,wreckMesh.root.rotation.y,1.15)
    if (back) disposeDrone(wreckMesh)
    else wreck = {id,pos:wreckMesh.root.position.clone(),mesh:wreckMesh,cause}
    mesh = null
    flight = null
    placed = null
    loadAttached = false
    mounted = null
    hideHint()
    refreshDock()
    notifySlot()
    window.dispatchEvent(new CustomEvent('walk:toast',{detail:{text:back ? `${drone(id).short} 掉进${back.name}，已送到校外路边，在机库点它就能导航过去` : `${drone(id).short} ${cause}损坏，走近它点击维修`,ms:5200}}))
  }

  function seekWreck(id:DroneId, quiet = false) {
    const damage = damageOf(id)
    if (!damage) return
    // IDOK-613: 两台都摔了也能一台一台找 —— 换目标时把上一台的残骸模型收走（损坏记录还在，
    // 回头走近会重新生成），免得 `if (wreck) return` 把第二台永远挡在门外。
    if (wreck && wreck.id !== id) {
      if (repairTimer > 0) { repairTimer = 0; host.walker()?.hold?.(false) }
      disposeDrone(wreck.mesh)
      wreck = null
      hideBeacon()
    }
    if (!wreck || wreck.id !== id) {
      // Reloaded session: rebuild the wreck where it fell so the pilot can still walk there.
      if (seekingId !== id) {
        seekingId = id
        void buildDroneAsync(id).then(built => {
          if (seekingId === id) seekingId = null
          if (wreck) { disposeDrone(built); return }
          host.scene.add(built.root)
          built.root.position.set(damage.x,deps.groundAt(damage.x,damage.z) + drone(id).height * .32,damage.z)
          built.root.rotation.set(.35,0,1.15)
          wreck = {id,pos:built.root.position.clone(),mesh:built,cause:damage.cause}
          showBeacon(wreck.pos)
        }).catch(error => { if (seekingId === id) seekingId = null; console.warn('drone wreck rebuild',error) })
      }
    } else showBeacon(wreck.pos)
    findHint = `${drone(id).short} 损坏在 ${spotText(damage.x,damage.z)}`
    updateRepairButton()
    if (!quiet) window.dispatchEvent(new CustomEvent('walk:toast',{detail:{text:`跟着绿色光柱去修 ${drone(id).short}`,ms:3600}}))
  }

  function spotText(x:number,z:number) {
    const walker = host.walker()
    const from = walker?.active ? walker.position : host.camera.position
    const dx = x - from.x
    const dz = z - from.z
    const dist = Math.hypot(dx,dz)
    const bearing = (Math.atan2(dx,-dz) * 180 / Math.PI + 360) % 360
    const names = ['北','东北','东','东南','南','西南','西','西北']
    const dir = names[Math.round(bearing / 45) % 8]
    return `${dist.toFixed(0)} m ${dir}`
  }

  function showBeacon(at:THREE.Vector3) {
    hideBeacon()
    const group = new THREE.Group()
    group.name = 'drone-wreck-beacon'
    const column = new THREE.Mesh(
      new THREE.CylinderGeometry(.5,.9,26,12,1,true),
      new THREE.MeshBasicMaterial({color:0x3ddc84,transparent:true,opacity:.22,depthWrite:false,side:THREE.DoubleSide}),
    )
    column.position.y = 13
    const ring = new THREE.Mesh(
      new THREE.RingGeometry(1.4,2.2,24),
      new THREE.MeshBasicMaterial({color:0x3ddc84,transparent:true,opacity:.75,depthWrite:false,side:THREE.DoubleSide}),
    )
    ring.rotation.x = -Math.PI / 2
    ring.position.y = .12
    ring.name = 'ring'
    group.add(column,ring)
    group.position.copy(at)
    host.scene.add(group)
    beacon = group
  }
  function hideBeacon() {
    if (!beacon) return
    host.scene.remove(beacon)
    beacon.traverse(node => {
      const mesh = node as THREE.Mesh
      mesh.geometry?.dispose?.()
      const material = mesh.material as THREE.Material | undefined
      material?.dispose?.()
    })
    beacon = null
  }

  function updateRepairButton() {
    if (!wreck) { repairButton?.remove(); repairButton = null; return }
    const walker = host.walker()
    const from = walker?.active ? walker.position : host.camera.position
    // IDOK-613: 7 m 是四舍五入后的边界，站到 7.0 m 也该能修 —— 放到 8 m，别让人再挪半步。
    const near = Math.hypot(wreck.pos.x - from.x,wreck.pos.z - from.z) < 8
    // IDOK-530: 走开就立刻打断 —— 人跑了，手上那把螺丝刀也得停。
    if (repairTimer > 0 && !near) {
      repairTimer = 0
      walker?.hold?.(false)
      window.dispatchEvent(new CustomEvent('walk:toast',{detail:{text:'离得太远，维修中断了',ms:3200}}))
    }
    if (!near && repairTimer <= 0) { repairButton?.remove(); repairButton = null; return }
    if (!repairButton) {
      repairButton = document.createElement('button')
      repairButton.className = 'drone-repair'
      repairButton.type = 'button'
      repairButton.onclick = () => {
        if (repairTimer > 0) {
          repairTimer = 0
          host.walker()?.hold?.(false)
          paintRepair()
          return
        }
        // IDOK-613: 维修要 10 元，钱不够就别让人白蹲 30 秒。
        if (getState().money < REPAIR_FEE) {
          window.dispatchEvent(new CustomEvent('walk:toast',{detail:{text:`维修需要 ¥${REPAIR_FEE}，余额不足`,ms:3200}}))
          return
        }
        repairTimer = 30
        // 维修中不能走：按住 walker 的操控，进度条才站得住。
        host.walker()?.hold?.(true)
        paintRepair()
      }
      document.body.append(repairButton)
    }
    paintRepair()
  }

  function paintRepair() {
    if (!repairButton || !wreck) return
    const running = repairTimer > 0
    repairButton.classList.toggle('on',running)
    const left = Math.max(0,repairTimer)
    const pct = Math.min(100,Math.max(0,(30 - left) / 30 * 100))
    repairButton.innerHTML = running
      ? `<b>维修中 ${left.toFixed(1)}s</b><i><u style="width:${pct.toFixed(1)}%"></u></i><span>走开就会中断 · 再点暂停 · 完工扣 ¥${REPAIR_FEE}</span>`
      : `<b>维修 ${wreck.cause}损坏的${drone(wreck.id).short} · ¥${REPAIR_FEE}</b><i><u style="width:0%"></u></i><span>站在机身旁边点这里，需要 30 秒 · 余额 ¥${getState().money}</span>`
  }

  function stepRepair(dt:number) {
    if (beacon) {
      const ring = beacon.getObjectByName('ring')
      if (ring) ring.scale.setScalar(1 + Math.sin(performance.now() / 320) * .18)
    }
    if (!wreck) return
    if (findHint) {
      const damage = damageOf(wreck.id)
      if (damage) {
        showHint(`修复点 · ${spotText(damage.x,damage.z)}`)
      }
    }
    updateRepairButton()
    if (repairTimer <= 0) return
    repairTimer -= dt
    paintRepair()
    if (repairTimer > 0) return
    // 30 秒到：先松手、再扣维修费，然后让机身回仓。
    repairTimer = 0
    host.walker()?.hold?.(false)
    const id = wreck.id
    const damage = damageOf(id)
    if (damage) {
      // 先确认余额还够，别让 applyFine 只扣到一半、机身却没修好。
      if (getState().money < REPAIR_FEE) {
        paintRepair()
        window.dispatchEvent(new CustomEvent('walk:toast',{detail:{text:`维修需要 ¥${REPAIR_FEE}，余额不足，机身还没修好`,ms:4200}}))
        return
      }
      window.dispatchEvent(new CustomEvent('glol:drone-repair',{detail:{id}}))
      const fee = applyFine({
        amount:REPAIR_FEE,
        reason:`drone_repair:${id}`,
        idempotencyKey:`drone-repair:${id}:${damage.since}`,
      })
      if (!fee.ok || (fee.code !== 'IDEMPOTENT_REPLAY' && fee.charged < REPAIR_FEE)) {
        paintRepair()
        window.dispatchEvent(new CustomEvent('walk:toast',{detail:{text:`维修需要 ¥${REPAIR_FEE}，余额不足，机身还没修好`,ms:4200}}))
        return
      }
    }
    disposeDrone(wreck.mesh)
    wreck = null
    seekingId = null
    hideBeacon()
    findHint = ''
    hideHint()
    repairButton?.remove()
    repairButton = null
    clearDamage(id,Math.max(35,batteryOf(id)))
    renderHangar()
    notifySlot()
    window.dispatchEvent(new CustomEvent('walk:toast',{detail:{text:`${drone(id).short} 维修完成，机库可以重新取用`,ms:4200}}))
  }

  // --- Payload (FlyCart): a crate, a passenger in a harness, or a car on the sling.
  // IDOK-275: winch mode — the cargo box comes off, a cable pays out from the `winch` node of the glTF
  // and the load (a real passer-by figure / the street car model) rests on the ground until the
  // cable goes taut. `rig` hangs at the cable end; `drop` is the cable length the frame loop sets.
  let payload:{group:THREE.Group; cable:THREE.Mesh; rig:THREE.Group; maxDrop:number; below:number; token:number}|null = null
  let payloadToken = 0
  function hookPoint() {
    const winch = mesh?.root.getObjectByName('winch')
    if (!mesh || !winch) return new THREE.Vector3(0,-.25,0)
    mesh.root.updateMatrixWorld(true)
    return mesh.root.worldToLocal(winch.getWorldPosition(new THREE.Vector3()))
  }
  function setCargoBox(visible:boolean) {
    const box = mesh?.root.getObjectByName('cargo_box')
    if (box) box.visible = visible
  }
  function attachLoad() {
    detachLoad()
    if (!mesh || !flight?.spec.payloadG || !mounted) { setCargoBox(true); loadAttached = false; return }
    setCargoBox(false)
    const kind = mounted.kind
    const token = ++payloadToken
    const group = new THREE.Group()
    group.name = 'drone-payload'
    group.position.copy(hookPoint())
    const strap = new THREE.MeshStandardMaterial({color:'#2a2d2c',roughness:.75,metalness:.2})
    const orange = new THREE.MeshStandardMaterial({color:'#e08a2e',roughness:.55,metalness:.1})
    // unit-length cable, scaled to the paid-out length every frame
    const cable = new THREE.Mesh(new THREE.CylinderGeometry(.012,.012,1,6).translate(0,-.5,0),strap)
    group.add(cable)
    const rig = new THREE.Group()
    group.add(rig)
    const hook = new THREE.Mesh(new THREE.TorusGeometry(.06,.016,6,14,Math.PI * 1.4),orange)
    hook.rotation.z = Math.PI * .8
    hook.position.y = -.05
    rig.add(hook)
    const sling = (from:THREE.Vector3,to:THREE.Vector3,r = .01) => {
      const len = from.distanceTo(to)
      const m = new THREE.Mesh(new THREE.CylinderGeometry(r,r,len,5),strap)
      m.position.copy(from).add(to).multiplyScalar(.5)
      m.quaternion.setFromUnitVectors(new THREE.Vector3(0,1,0),to.clone().sub(from).normalize())
      rig.add(m)
    }
    payload = {group,cable,rig,maxDrop:2.4,below:1,token}
    if (kind === 'cargo') {
      const crateMat = new THREE.MeshStandardMaterial({color:'#c96b3a',roughness:.85})
      const scale = Math.max(.55,Math.min(1.25,Math.cbrt(Math.max(1,mounted.weightG) / 100000)))
      const crate = new THREE.Mesh(new THREE.BoxGeometry(.7,.55,.9),crateMat)
      crate.scale.setScalar(scale)
      crate.position.y = -.36 - .275 * scale
      rig.add(crate)
      const band = new THREE.Mesh(new THREE.BoxGeometry(.72,.08,.92),strap)
      band.scale.set(scale,1,scale)
      band.position.y = -.4
      rig.add(band)
      for (const [x,z] of [[.33,.43],[-.33,.43],[.33,-.43],[-.33,-.43]]) sling(new THREE.Vector3(0,-.08,0),new THREE.Vector3(x,-.36,z))
      payload.below = .9
    } else if (kind === 'person') {
      for (const x of [-.12,.12]) sling(new THREE.Vector3(0,-.08,0),new THREE.Vector3(x,-.5,0),.012)
      payload.maxDrop = 2.6
      payload.below = 1.95
      // 挂的是玩家自己时不再造一个随机路人：真正被吊在绳上的是 walk 里的玩家本体。
      if (!mounted?.self) void Promise.all([import('../traffic/crowd'),import('../walk/character'),import('../walk/avatar-rig')]).then(async ([crowd,character,avatarRig]) => {
        const model = await character.previewCharacter(crowd.randomPasserby(Math.random))
        if (!payload || payload.token !== token) { character.disposeCharacterParts(model.scene); return }
        const figure = model.scene
        figure.position.y = -1.95
        const joints = avatarRig.getAvatarJoints(figure)
        joints.ArmL?.rotation.set(0,0,-2.55)
        joints.ArmR?.rotation.set(0,0,2.55)
        joints.ForearmL?.rotation.set(0,0,-.35)
        joints.ForearmR?.rotation.set(0,0,.35)
        joints.ThighL?.rotation.set(.18,0,0)
        joints.ThighR?.rotation.set(-.08,0,0)
        joints.ShinL?.rotation.set(-.3,0,0)
        joints.ShinR?.rotation.set(-.12,0,0)
        figure.userData.dronePayloadFigure = true
        rig.add(figure)
      }).catch(error => console.warn('drone passenger unavailable',error))
    } else if (kind === 'ebike') {
      payload.maxDrop = 2.2
      payload.below = 1.1
      void import('../walk/vehicle-model').then(({vehicleModel}) => {
        if (!payload || payload.token !== token) return
        const bike = vehicleModel('bike',mounted?.paint ?? 0,{shared:true}) as THREE.Mesh
        bike.userData.sharedGeometry = true
        const geometry = bike.geometry
        if (!geometry.boundingBox) geometry.computeBoundingBox()
        const bb = geometry.boundingBox!
        const top = .55
        bike.position.y = -top - bb.max.y
        rig.add(bike)
        const lift = -top - bb.max.y + (bb.max.y - bb.min.y) * .35
        const hw = (bb.max.x - bb.min.x) * .5 + .02, hl = (bb.max.z - bb.min.z) * .3
        const spreader = new THREE.Vector3(0,-.12,0)
        for (const [x,z] of [[hw,hl],[-hw,hl],[hw,-hl],[-hw,-hl]]) sling(spreader,new THREE.Vector3(x,lift,z),.012)
        if (payload) payload.below = top + (bb.max.y - bb.min.y)
      }).catch(error => console.warn('drone ebike payload unavailable',error))
    } else {
      // the street car model on a four-leg sling through the wheel arches
      payload.maxDrop = 2.2
      void import('../walk/vehicle-model').then(({vehicleModel}) => {
        if (!payload || payload.token !== token) return
        const car = vehicleModel('car',mounted?.paint ?? Math.floor(Math.random() * 4)) as THREE.Mesh
        car.userData.sharedGeometry = true
        const geometry = car.geometry
        if (!geometry.boundingBox) geometry.computeBoundingBox()
        const bb = geometry.boundingBox!
        const top = .6
        car.position.y = -top - bb.max.y
        rig.add(car)
        const lift = -top - bb.max.y + (bb.max.y - bb.min.y) * .35
        const hw = (bb.max.x - bb.min.x) * .5 + .04, hl = (bb.max.z - bb.min.z) * .32
        const spreader = new THREE.Vector3(0,-.12,0)
        for (const [x,z] of [[hw,hl],[-hw,hl],[hw,-hl],[-hw,-hl]]) sling(spreader,new THREE.Vector3(x,lift,z),.014)
        if (payload) payload.below = top + (bb.max.y - bb.min.y)
      }).catch(error => console.warn('drone car payload unavailable',error))
    }
    loadMesh = group
    mesh.root.add(group)
    loadAttached = true
  }
  function detachLoad() {
    setCargoBox(true)
    payload = null
    loadAttached = false
    if (!loadMesh) return
    loadMesh.removeFromParent()
    loadMesh.traverse(node => {
      const withGeometry = node as THREE.Mesh
      // the street car shares its geometry with traffic — never dispose that one
      if (withGeometry.geometry && !node.userData.sharedGeometry) withGeometry.geometry.dispose()
    })
    loadMesh = null
  }
  /** Cable pays out with altitude, so the load lifts off the ground instead of clipping through it. */
  function stepPayload() {
    if (!payload || !flight) return
    const hookAgl = flight.agl + flight.spec.height * .5 + payload.group.position.y
    const drop = THREE.MathUtils.clamp(hookAgl - payload.below,.15,payload.maxDrop)
    payload.cable.scale.y = drop
    payload.rig.position.y = -drop
    // 悬停停住时载荷也别自己晃：只有机身在移动才带一点摆动。
    const motion = Math.min(1,Math.hypot(flight.vel.x,flight.vel.z) / 4)
    const sway = flight.phase === 'landed' ? 0 : Math.min(1,hookAgl / 4) * motion
    payload.rig.rotation.z = Math.sin(flight.elapsed * 1.1) * .03 * sway
  }

  // --- RC session
  let rcActive = false
  let placing = false
  let ownsPhotoFlag = false
  let lookYaw = 0
  let lookPitch = 0
  let savedCamera:{pos:THREE.Vector3; quat:THREE.Quaternion; fov:number}|null = null

  /** IDOK-526: tell the hotbar whether the 遥控器 slot should be offered. */
  function notifySlot() {
    window.dispatchEvent(new CustomEvent('drone:slot', {detail: {placed: !!placed, rc: rcActive}}))
  }

  function enterRc() {
    if(document.body.dataset.helicopter)return
    if (!flight || rcActive) return
    if (flight.phase !== 'landed') return
    // IDOK-529: 坏了或没电的飞机飞不了 —— 先在机库里看电量、走近残骸修好它。
    const damage = damageOf(flight.spec.id)
    if (damage) {
      window.dispatchEvent(new CustomEvent('walk:toast',{detail:{text:`${drone(flight.spec.id).short} ${damage.cause}损坏，先维修`,ms:3600}}))
      return
    }
    if (flight.battery < 10) {
      window.dispatchEvent(new CustomEvent('walk:toast',{detail:{text:`电量 ${flight.battery.toFixed(0)}%，回仓充电一会再飞`,ms:3600}}))
      return
    }
    const cap = flight.spec.payloadG ?? 0
    if (cap && flight.load > cap) {
      window.dispatchEvent(new CustomEvent('walk:toast', {
        detail: {text: `超重 ${(flight.load / 1000).toFixed(0)} kg > ${(cap / 1000).toFixed(0)} kg 载荷，先卸货再起飞`, ms: 4200},
      }))
      return
    }
    rcActive = true
    lookYaw = 0
    lookPitch = 0
    if (mounted) attachLoad()
    savedCamera = {pos:host.camera.position.clone(),quat:host.camera.quaternion.clone(),fov:host.camera.fov}
    host.walker()?.hold(true)
    host.cinema = true
    document.body.dataset.drone = 'rc'
    // Reuse the photo-mode contract: every HUD piece (keys card, hotbar, chat, mission pills…) already
    // hides under data-photo=on, and global hotkeys (R 复位, J 景册…) stand down while it is set.
    ownsPhotoFlag = document.body.dataset.photo !== 'on'
    document.body.dataset.photo = 'on'
    hideHint()
    input.enabled = true
    input.attach()
    input.onAction(act)
    // IDOK-589: 上一趟下机时如果摇杆没回中（手指滑出垫子、pointercancel 丢了），
    // 或者 W 还按着，这些残留会让新起的飞机「自己往某个方向飞」。进遥控一律先归零。
    input.reset()
    acroInput = {...ACRO_CENTER}
    near.front = near.back = near.left = near.right = Infinity
    obstacle = 0
    wasBlocked = false
    safePos = flight.pos.clone()
    // IDOK-527: 进场时挑最近的三处景点当导航目标，再算一次就够，飞起来目标不会乱跳。
    const spots = deps.spots?.() ?? []
    navSpots = [...spots]
      .sort((a,b) => Math.hypot(a.x - flight!.pos.x,a.z - flight!.pos.z) - Math.hypot(b.x - flight!.pos.x,b.z - flight!.pos.z))
      .slice(0,3)
    navIndex = 0
    navAuto = false
    // IDOK-530: 云台目标角度从当前姿态起步，滑块只在后面慢慢追。
    gimbalTarget = flight.gimbal
    customTarget = null
    moisture = 0
    hitCooldown = 0
    rc = createRc(flight.spec,{
      takeoff:() => { if (!flight) return; if (flight.phase === 'landed') liftOff(flight); else landNow(flight) },
      land:() => { if (flight) landNow(flight) },
      rth:() => { if (flight) { requestHome(flight); droneToast('自动返航') } },
      // IDOK-530: 取消返航 —— 返航途中想自己飞，按一下就把控制权收回来。
      cancel:() => { if (flight && cancelReturn(flight)) droneToast('已取消返航 · 手动悬停') },
      photo:() => void snapshot(),
      record:() => void toggleRecord(),
      exit:() => exitRc(),
      // IDOK-658: 真实拖动滑块时角度直接跟手（不缓动）；键盘 Q/E 与程序化设定仍走原来的缓动追靶。
      gimbal:(deg,live) => {
        gimbalTarget = deg
        if (live && flight) flight.gimbal = deg
      },
      gimbalEnd:() => {
        // 松手即停：把目标锁到当前角度，advance() 里的缓动就再也没有差值可追。
        if (flight) gimbalTarget = flight.gimbal
      },
      sticks:patch => input.setTouch(patch),
      // 特技翻滚摇杆：只改姿态输入，不碰位移。
      acro:patch => { acroInput = {...acroInput,...patch} },
      mount:id => requestMount(id),
      unmount:() => unmount(),
      fish:() => toggleAirFish(),
      hangar:() => { exitRc(); openHangar() },
      avoid:(on:boolean) => {
        avoidance = on
        rc?.setAvoid(avoidance,obstacle > 0)
        droneToast(on ? '避障已打开' : '避障已关闭')
      },
      look:(dx,dy) => {
        // 傻瓜式向：镜头跟手转，左右不限，上下收在 ±1.1 rad 以内免得翻过去。
        lookYaw -= dx
        lookPitch = THREE.MathUtils.clamp(lookPitch - dy,-1.1,1.1)
      },
    })
    document.body.append(rc.root)
    // IDOK-527: 导航盘挂在遥控器里，退出遥控时随 rc.root 一起摘掉。
    nav = createNav(flight.spec,{cycle:() => cycleTarget(),auto:() => toggleAuto(),pick:(x,z) => pickSpot(x,z)})
    rc.root.append(nav.root)
    // IDOK-613: 进场先扫一次附近可挂载物，之后就按 0.6 s 的节拍刷新。
    mountables = scanMountables()
    refreshMountUI()
    liftOff(flight)
    refreshDock()
    notifySlot()
  }

  function droneToast(text:string,ms = 2600) {
    if (rc && rc.root.isConnected) { rc.toast(text); return }
    window.dispatchEvent(new CustomEvent('walk:toast',{detail:{text,ms}}))
  }

  function exitRc() {
    if (!rcActive) return
    rcActive = false
    // 下机前先把吊着的玩家放回地面、收掉空中垂钓，别把人留在天上。
    endCarry()
    input.enabled = false
    input.detach()
    acroInput = {...ACRO_CENTER}
    if (recording) { void stopRecord() }
    rc?.root.remove()
    rc = null
    nav = null
    pendingMount = null
    mountables = []
    navAuto = false
    navIndex = 0
    customTarget = null
    delete document.body.dataset.drone
    if (ownsPhotoFlag) delete document.body.dataset.photo
    ownsPhotoFlag = false
    host.cinema = false
    host.walker()?.hold(false)
    if (savedCamera) {
      // Leave the pilot where they stood: the walk rig reclaims the camera next frame, but the fov
      // and orientation are restored first so a solo (no walker) session still looks sane.
      host.camera.fov = savedCamera.fov
      host.camera.updateProjectionMatrix()
      savedCamera = null
    }
    if (flight && flight.phase !== 'landed') landNow(flight)
    refreshDock()
    notifySlot()
  }

  function act(action:DroneAction) {
    if (!flight || !rc) return
    if (action === 'takeoff') {
      if (flight.phase === 'landed') {
        const cap = flight.spec.payloadG ?? 0
        if (cap && flight.load > cap) { droneToast(`超重 ${(flight.load / 1000).toFixed(0)} kg > ${(cap / 1000).toFixed(0)} kg 载荷`); return }
        liftOff(flight)
      } else landNow(flight)
    }
    if (action === 'rth') { requestHome(flight); droneToast('自动返航') }
    if (action === 'photo') void snapshot()
    if (action === 'record') void toggleRecord()
    if (action === 'land') landNow(flight)
    if (action === 'stop') exitRc()
  }

  async function snapshot() {
    if (!rc) return
    const renderer = host.renderer
    const ratio = renderer.getPixelRatio()
    const long = Math.max(innerWidth,innerHeight)
    const hi = Math.min(4096 / long,Math.max(ratio,2560 / long))
    const size = renderer.getSize(new THREE.Vector2())
    renderer.setPixelRatio(hi)
    renderer.setSize(innerWidth,innerHeight,false)
    host.draw()
    const grab = document.createElement('canvas')
    grab.width = renderer.domElement.width
    grab.height = renderer.domElement.height
    grab.getContext('2d')!.drawImage(renderer.domElement,0,0)
    renderer.setPixelRatio(ratio)
    renderer.setSize(size.x,size.y,false)
    host.draw()
    const blob = await new Promise<Blob|null>(resolve => grab.toBlob(resolve,'image/jpeg',.94))
    if (!blob) return
    const name = `${deps.name() || '桂林'}-航拍-${stamp()}.jpg`
    save(blob,name)
    window.lastDronePhoto = {name,bytes:blob.size,width:grab.width,height:grab.height,drone:flight?.spec.id ?? null}
    // IDOK-643: 航拍成片计入拍照成就（航拍/夜景/雨景/日出日落）。
    const hour = host.clock.hour
    window.dispatchEvent(new CustomEvent('glol:photo-saved',{detail:{aerial:true,landmark:null,
      night:isNight(hour),rain:host.clock.weather === 'rain',sunrise:isSunriseSet(hour)}}))
    window.dispatchEvent(new CustomEvent('walk:toast',{detail:{text:`已保存航拍 ${name}`,ms:2600}}))
    if (rc && rc.root.isConnected) rc.toast(`已保存 ${name}`)
  }

  async function toggleRecord() {
    if (!flight || !rc) return
    if (recording) { await stopRecord(); return }
    const spec = flight.spec
    const preset = {label:`${spec.video.res}${spec.video.fps}`,width:1920,height:1080,fps:Math.min(60,spec.video.fps),bitrate:20000000}
    const started = await startRecording(host.renderer.domElement,{} as never,preset)
    if (!started) { droneToast('这台机器开不了录像'); return }
    recording = {rec:started,started:performance.now()}
    rc?.setRecording(true)
    droneToast('开始录像')
  }

  async function stopRecord() {
    if (!recording) return
    const current = recording
    recording = null
    rc?.setRecording(false)
    const result = await current.rec.stop()
    const saved = saveRecording(result,'航拍')
    if (!saved) {
      const problem = recordingProblem(result) ?? '录像保存失败'
      window.lastDroneClipProblem = problem
      droneToast(problem)
      return
    }
    window.lastDroneClip = {name:saved,container:result.container,mime:result.mime,seconds:result.seconds,width:result.width,height:result.height,fps:result.fps}
    droneToast(result.container === 'webm' ? `已保存 ${saved}（本机编不出 MP4）` : `已保存 ${saved}`)
  }

  function save(blob:Blob,name:string) {
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = name
    link.rel = 'noopener'
    document.body.append(link)
    link.click()
    link.remove()
    setTimeout(() => URL.revokeObjectURL(url),8000)
  }

  // --- Dock entry
  let entry:HTMLButtonElement|null = null
  function refreshDock() {
    if (!entry) return
    // IDOK-529: 工具里的入口永远是「无人机机库」——「飞无人机」会让玩家在驾驶时点不动它，换不了机。
    entry.textContent = '无人机'
    entry.dataset.stage = rcActive ? 'rc' : placed ? 'ready' : 'none'
    entry.setAttribute('aria-label',rcActive ? '遥控中（点开查看机库）' : '无人机机库')
  }
  function mountEntry(host_:HTMLElement) {
    if (entry) return
    entry = document.createElement('button')
    entry.className = 'dock-drone'
    entry.type = 'button'
    entry.onclick = () => {
      if (rcActive) return
      openHangar()
    }
    host_.append(entry)
    refreshDock()
  }

  // --- 空中导航（IDOK-527）
  /** 目标表：地图上手动点的自选点排最前，然后机库、飞行员站位、进场时最近的三处景点。 */
  function navTargets():NavTarget[] {
    const list:NavTarget[] = []
    if (!flight) return list
    if (customTarget) list.push(customTarget)
    list.push({label:'机库',x:flight.home.x,z:flight.home.z})
    const walker = host.walker()
    if (walker?.active) list.push({label:'我',x:walker.position.x,z:walker.position.z})
    list.push(...navSpots)
    return list
  }

  /** IDOK-530: 在地图上点一个点 → 直接变成导航目标（空中就顺手开始自动飞过去）。 */
  function pickSpot(x:number, z:number) {
    const walker = host.walker()
    const from = walker?.active ? walker.position : host.camera.position
    const dist = Math.hypot(x - from.x,z - from.z)
    // 别把点选在城里太离谱的地方：离自己 2 km 以上就按 2 km 收一下，免得飞到世界外面。
    const scale = dist > 2000 ? 2000 / dist : 1
    customTarget = {label:'自选点',x:from.x + (x - from.x) * scale,z:from.z + (z - from.z) * scale,picked:true}
    navIndex = 0
    droneToast('导航目标 · 自选点')
    if (flight && flight.phase !== 'landed') navAuto = true
  }

  function currentTarget():NavTarget|null {
    const list = navTargets()
    if (!list.length) return null
    return list[Math.min(navIndex,list.length - 1)] ?? null
  }

  function cycleTarget() {
    const list = navTargets()
    if (!list.length) return
    navIndex = (navIndex + 1) % list.length
    const target = currentTarget()
    if (target) droneToast(`导航目标 · ${target.label}`)
  }

  function toggleAuto() {
    if (!flight || flight.phase === 'landed') { droneToast('先起飞，再自动飞'); return }
    const target = currentTarget()
    if (!target) { droneToast('没有可选目标'); return }
    navAuto = !navAuto
    droneToast(navAuto ? `自动飞往 ${target.label} · 推摇杆可接管` : '自动导航已关闭')
  }

  /** 场景里的其它飞行物：带 userData.aircraft 的对象（观光直升机、以后可能加的飞机/鸟群）。 */
  function sceneAircraft():THREE.Object3D[] {
    const list:THREE.Object3D[] = []
    host.scene.traverse(node => {
      const label = node.userData?.aircraft
      if (typeof label !== 'string' || !label) return
      // 只收最外层那一个：螺旋桨、机身这些零件的父级已经报过点了；自己这架不算「附近」。
      if (node.parent?.userData?.aircraft) return
      if (mesh && (node === mesh.root || node === loadMesh)) return
      list.push(node)
    })
    return list
  }

  /** 导航盘的测试快照：目标、自动飞、盘面点数，以及到目标的水平距离。 */
  function navSnapshot() {
    if (!flight) return null
    const target = currentTarget()
    return {
      target,auto:navAuto,index:navIndex,spots:navSpots.length,marks:navMarks().length,
      radar:flight.spec.id === 'fpv',
      dist:target ? Math.hypot(target.x - flight.pos.x,target.z - flight.pos.z) : null,
      // 给套件/调试看的转向量：当前 yaw 与目标方位差（正=该往右/东转）。
      yaw:flight.yaw,
      turn:target ? Math.atan2(Math.sin(Math.atan2(target.x - flight.pos.x,-(target.z - flight.pos.z)) - flight.yaw),
        Math.cos(Math.atan2(target.x - flight.pos.x,-(target.z - flight.pos.z)) - flight.yaw)) : null,
    }
  }

  /** 小地图上的点：自己、机库、飞行员、附近所有飞行物（直升机/飞机…），以及所有景点。 */
  function navMarks():NavMark[] {
    const marks:NavMark[] = []
    if (!flight) return marks
    marks.push({kind:'home',label:'机库',x:flight.home.x,z:flight.home.z})
    const walker = host.walker()
    if (walker?.active) marks.push({kind:'player',label:'玩家',x:walker.position.x,z:walker.position.z})
    for (const node of sceneAircraft()) {
      const agl = node.position.y - deps.groundAt(node.position.x,node.position.z)
      marks.push({kind:'air',label:String(node.userData.aircraft),x:node.position.x,z:node.position.z,agl})
    }
    for (const spot of navSpots) marks.push({kind:'spot',label:spot.label,x:spot.x,z:spot.z})
    return marks
  }

  /** 自动飞的摇杆解：先把机头转向目标，再按距离给俯仰，高度锁在 30 m。 */
  function autoSticks(target:NavTarget):Sticks {
    const drone = flight!
    const dx = target.x - drone.pos.x
    const dz = target.z - drone.pos.z
    const dist = Math.hypot(dx,dz)
    // 机头前进向量是 (-sin yaw, -cos yaw)，所以「自正北顺时针」的方位角 = -yaw。
    let err = -Math.atan2(dx,-dz) - drone.yaw
    while (err > Math.PI) err -= Math.PI * 2
    while (err < -Math.PI) err += Math.PI * 2
    return {
      // 摇杆向右（正）是 yaw 变小，所以这里取 -err，否则会越转越偏、绕圈飞走。
      yaw: THREE.MathUtils.clamp(-err * 1.8,-1,1),
      throttle: THREE.MathUtils.clamp((30 - drone.agl) * .08,-.55,.6),
      pitch: Math.abs(err) > 1.1 ? .12 : dist > 14 ? .6 : .18,
      roll: 0,
    }
  }

  /**
   * IDOK-613: 75 m/s 下 0.1 s 就能穿 7.5 m，原来的「到墙边再收杆」会直接穿模。
   * 现在按速度提前看 9–48 m，进入刹车距离就只锁前进、不替玩家倒车/转向；
   * 真正的防穿模交给 stepFlightGuarded 的分段推进 + 回退。
   */
  function avoidSticks(sticks:Sticks):Sticks {
    if (!flight || !deps.blockedAt) return sticks
    const speed = Math.hypot(flight.vel.x,flight.vel.z)
    // 反应 + 减速距离：75 m/s 时约 21 m，低速时保底 4 m。
    const stopDist = Math.max(4,speed * .28)
    const look = Math.min(48,Math.max(9,stopDist + 12))
    const hit = frontHit(look)
    // 贴脸时把机身侧滑也压住：右边是墙就别再往右滚
    let roll = sticks.roll
    if (near.right < 1.6 && roll > 0) roll = 0
    if (near.left < 1.6 && roll < 0) roll = 0
    if (!Number.isFinite(hit)) {
      obstacle = 0
      if (sticks.throttle > .1 && deps.blockedAt(flight.pos.x,flight.pos.y + 3,flight.pos.z)) {
        return {...sticks,roll,throttle:Math.min(0,sticks.throttle)}
      }
      return roll === sticks.roll ? sticks : {...sticks,roll}
    }
    obstacle = hit
    // 屋檐/牌楼这类头顶障碍不在中心高度的四向探测里，补进前方读数，红光/读数才一致。
    if (hit < near.front) near.front = hit
    let pitch = sticks.pitch
    // 只压「往前推」的那根杆：后退、偏航、侧滑都留给玩家自己脱困。
    if (pitch > 0) {
      if (hit <= stopDist) pitch = 0
      else pitch *= THREE.MathUtils.clamp((hit - stopDist) / Math.max(1,look - stopDist),0,1)
    }
    // 头顶有屋檐/牌楼时别再上升。
    const throttle = sticks.throttle > .1 && deps.blockedAt(flight.pos.x,flight.pos.y + 2.5,flight.pos.z)
      ? Math.min(0,sticks.throttle)
      : sticks.throttle
    return {throttle,yaw:sticks.yaw,pitch,roll}
  }

  /** 前方多个高度、多个距离上最近的实体（Infinity = 空）。 */
  function frontHit(max:number):number {
    if (!flight || !deps.blockedAt) return Infinity
    const fx = -Math.sin(flight.yaw), fz = -Math.cos(flight.yaw)
    const samples = [1.5,3,5,8,12,17,23,30,38,48].filter(step => step <= max)
    let best = Infinity
    for (const step of samples) for (const dy of [0,1.4,-1.4]) {
      if (deps.blockedAt(flight.pos.x + fx * step,flight.pos.y + dy,flight.pos.z + fz * step)) {
        best = Math.min(best,step)
      }
    }
    return best
  }

  /**
   * IDOK-530: 某一方向 1..8 m 内最近的实体距离（Infinity = 空）。
   * 避障红边和「贴脸锁死」都靠它，所以顺路把四面距离缓存到 `near`。
   */
  function probe(x:number,z:number):number {
    if (!flight || !deps.blockedAt) return Infinity
    for (let step = 1; step <= 8; step += 1) {
      if (deps.blockedAt(flight.pos.x + x * step,flight.pos.y,flight.pos.z + z * step)) return step
    }
    return Infinity
  }

  function scanNear() {
    if (!flight) return
    const fx = -Math.sin(flight.yaw)
    const fz = -Math.cos(flight.yaw)
    const rx = -fz
    const rz = fx
    near.front = probe(fx,fz)
    near.back = probe(-fx,-fz)
    near.left = probe(-rx,-rz)
    near.right = probe(rx,rz)
  }

  // --- IDOK-653: 遥控画面里的「附近可挂载」
  /** 无人机附近的人 / 车 / 电动车 / 外卖箱；真人玩家带 playerId，联机时要本人确认。 */
  const mpOnline = () => host.walker()?.net?.status().state === 'online'
  /** 各数据源这一轮读到的候选数，供调试与回归套件核对接线是否通。 */
  let mountSources = {traffic:0,parked:0,cargo:0,players:0,self:0}
  /** 挂的是本机玩家自己：每帧把步行角色搬到机腹下，卸载/退出时落回地面。 */
  let selfCarried = false
  /** 「空中垂钓」已开启：借用飞机位置给钓鱼会话。 */
  let airFishOn = false

  function scanMountablesAt(at:THREE.Vector3,limit = 8):MountCandidate[] {
    const cap = flight?.spec.payloadG ?? 0
    const out:MountCandidate[] = []
    mountSources = {traffic:0,parked:0,cargo:0,players:0,self:0}
    if (!cap) return out
    const seen = new Set<string>()
    const add = (item:MountCandidate) => {
      if (seen.has(item.id)) return false
      const horizontal = Math.hypot(item.x - at.x,item.z - at.z)
      if (horizontal > MOUNT_SCAN) return false
      // 允许飞在目标上方往下吊；比飞机还高一截的楼顶物件不算，避免隔着楼列一堆够不着的目标。
      const drop = at.y - (item.y ?? at.y)
      if (drop < -MOUNT_MAX_ABOVE || drop > MOUNT_MAX_DROP) return false
      seen.add(item.id)
      item.distance = horizontal
      // 超重的照旧列出来，由面板标「超载」并禁用；以前在这里直接丢掉，玩家根本不知道有车可挂。
      out.push(item)
      return true
    }

    // 1) 动态交通：车 / 电动车 / 行人都在 BatchedMesh 里按 instance 渲染，场景里没有逐车 Object3D，
    //    旧代码靠 scene.traverse 找 'car'/'bike' 永远扫不到东西，改从 traffic 暴露的 sim 快照读世界坐标。
    const readActors = host.scene.getObjectByName('G2 traffic')?.userData.mountActors as (()=>MountActorSnapshot[]) | undefined
    for (const actor of readActors?.() ?? []) {
      if (!(actor.scale > .5)) continue
      const base = {x:actor.x,y:actor.y,z:actor.z}
      let listed:boolean
      if (actor.kind === 'person') {
        listed = add({id:`actor:${actor.id}`,kind:'person',label:'路人',weightG:MOUNT_WEIGHT.person,...base})
      } else if (actor.kind === 'scooter') {
        // 稳定地把一部分电动车标成外卖车，让「人 / 电动车 / 外卖 / 轿车」在列表里都看得见。
        const seq = Number.parseInt(actor.id.slice(1),36)
        const delivery = Number.isFinite(seq) && seq % 3 === 0
        listed = add({id:`actor:${actor.id}`,kind:'ebike',label:delivery ? '外卖电动车' : '电动车',weightG:MOUNT_WEIGHT.ebike,...base})
      } else {
        listed = add({id:`actor:${actor.id}`,kind:'car',label:'轿车',weightG:MOUNT_WEIGHT.car,...base})
      }
      if (listed) mountSources.traffic++
    }

    // 2) 路边停放的共享单车 / 电动车：读瓦片源数据，不受 30 m 渲染筛选影响，id 也稳定。
    for (const bike of host.stream.batches.bikesWithin(at.x,at.z,MOUNT_SCAN)) {
      if (add({id:`parked:${bike.id}`,kind:'ebike',label:'停放电动车',weightG:MOUNT_WEIGHT.ebike,x:bike.x,y:bike.y,z:bike.z})) mountSources.parked++

    }

    // 3) 静态挂载点：交通系统是懒加载的（低空且瓦片就绪后才起来），冷启动/高空时它还没数据。
    //    观景点、店铺配送口、玩家脚边的行李不依赖那套渲染，保证「附近可挂载」不会永远是空态。
    const boxAt = (id:string,label:string,x:number,z:number,y?:number) => {
      // 半径外的先跳过；高度不缓存——瓦片没就绪时 groundAt 给的是玩家脚下高度，缓存会一直错下去。
      if (Math.hypot(x - at.x,z - at.z) > MOUNT_SCAN) return
      if (add({id,kind:'cargo',label,weightG:DELIVERY_BOX_G,x,y:y ?? deps.groundAt(x,z),z})) mountSources.cargo++
    }
    for (const spot of spots) boxAt(`spot:${spot.id}`,`${spot.name} 行李`,spot.x,spot.z)
    for (const shop of listShops()) {
      const bay = shop.deliveryBay
      if (bay) boxAt(`cargo:${shop.shopId}`,'待送外卖箱',bay.x,bay.z,bay.y)
      else boxAt(`shop:${shop.shopId}`,'店铺货箱',shop.triggerPos[0],shop.triggerPos[2])
    }
    // 起飞时玩家一般就在机身附近：脚边的随身行李 + 玩家本人。以前只列行李、还要求 walker.active，
    // 进遥控后飞行者根本不在候选里，用户「飞到自己身边」当然点不到挂载。本人不需要确认。
    const walker = host.walker()
    const me = walker?.position
    if (me) {
      add({id:'self:me',kind:'person',label:'我自己',weightG:MOUNT_WEIGHT.person,
        x:me.x,y:me.y,z:me.z,self:true})
      mountSources.self++
      boxAt('self:luggage','随身行李',me.x,me.z,me.y)
    }

    // 4) 联机真人：列出来，点了之后要本人点「同意」才挂得上。
    if (mpOnline()) {
      for (const player of roster().players) {
        if (player.far) continue
        // 服务端只转发飞手本人 80 m 内的请求，够不着的就别列出来让人白等。
        const pilot = roster().me
        if (!pilot || Math.hypot(player.x - pilot.x,player.z - pilot.z) > 75) continue
        if (add({id:`player:${player.id}`,kind:'person',label:player.name,weightG:MOUNT_WEIGHT.person,
          x:player.x,z:player.z,playerId:player.id})) mountSources.players++
      }
    }
    out.sort((a,b) => (a.distance ?? 0) - (b.distance ?? 0))
    // 「我自己」永远排在最前：飞到身边时第一眼就能看到，不用在一堆车/行李里翻。
    const bySelf = (a:MountCandidate,b:MountCandidate) => a.self === b.self ? (a.distance ?? 0) - (b.distance ?? 0) : a.self ? -1 : 1
    if (out.length <= limit) return out.sort(bySelf)
    // 整排停放车或一队轿车会占满列表：超载最多 2 个、停放车最多 3 辆先入选，空位再按距离补齐。
    // 本人永远占一个名额，不被超载车或停放车挤掉。
    const over = out.filter(item => item.self || item.weightG > cap).slice(0,2)
    let parked = 0
    const liftable = out.filter(item => item.self || (item.weightG <= cap && (!item.id.startsWith('parked:') || parked++ < 3))).slice(0,limit - over.length)
    const pick = new Set([...over,...liftable])
    for (const item of out) { if (pick.size >= limit) break; pick.add(item) }
    return out.filter(item => pick.has(item)).sort(bySelf)
  }

  function scanMountables():MountCandidate[] {
    return flight ? scanMountablesAt(flight.pos) : []
  }

  function refreshMountUI() {
    if (!rc) return
    const cap = flight?.spec.payloadG ?? 0
    rc.setMounts(mounted ? [] : mountables.map(item => ({
      id:item.id,label:item.label,detail:kgText(item.weightG),
      disabled:item.weightG > cap,
      player:!!item.playerId,
      self:!!item.self,
      kind:item.kind,
      distance:item.distance ?? null,
    })), mounted ? {label:mounted.label,detail:kgText(mounted.weightG)} : null,
    pendingMount ? `等待 ${roster().players.find(p => p.id === pendingMount!.playerId)?.name ?? '对方'} 确认挂载…` : null,
    {radius:MOUNT_SCAN,lifter:cap > 0,count:mountables.length})
    refreshFishUI()
  }

  function applyMount(item:MountCandidate) {
    if (!flight) return
    const cap = flight.spec.payloadG ?? 0
    if (item.weightG > cap) { rc?.toast(`超重：${kgText(item.weightG)} > ${kgText(cap)} 载荷`); return }
    // 换挂别的载荷时，先把上一次吊着的「我自己」放回地面。
    if (selfCarried && !item.self) endCarry()
    mounted = item
    pendingMount = null
    flight.load = item.weightG
    attachLoad()
    // 挂的是本人：每帧把步行角色吊在机腹下，跟着飞机一起走（ Flying self = 真被运走）。
    if (item.self) { selfCarried = true; carrySelf() }
    refreshMountUI()
    rc?.toast(item.self ? `已挂载我自己 · 飞到河边可空中垂钓` : `已挂载 ${item.label} · ${kgText(item.weightG)}`)
  }

  function unmount() {
    if (!mounted) return
    endCarry()
    detachLoad()
    mounted = null
    if (flight) flight.load = 0
    refreshMountUI()
    rc?.toast('已卸下载荷')
  }

  // --- 运载「我自己」：把 walk 的角色搬到吊钩下，卸载/退出时落到飞机正下方的地面。
  /** 吊钩在机腹下约 3 m；RC 期间物理冻结，直接 setTranslation 不会被重力拉回。 */
  function carrySelf() {
    if (!flight || !selfCarried) return
    host.walker()?.carry?.({x:flight.pos.x,y:flight.pos.y - 3.1,z:flight.pos.z})
  }
  function endCarry() {
    if (!selfCarried) return
    selfCarried = false
    const walker = host.walker()
    if (walker?.carry && flight) {
      const ground = deps.groundAt(flight.pos.x,flight.pos.z)
      walker.carry({x:flight.pos.x,y:Number.isFinite(ground) ? ground : flight.pos.y - 3.1,z:flight.pos.z})
      walker.carry(null)
    }
    stopAirFish()
    refreshFishUI()
  }

  // --- 空中垂钓：把飞机位置借给钓鱼会话，RC 里给一个开关按钮。
  function publishAirFish() {
    if (!flight) return
    setAirFishPose(airFishOn ? {x:flight.pos.x,y:flight.pos.y,z:flight.pos.z,
      heading:flight.yaw + Math.PI,active:true} : null)
  }
  function refreshFishUI() {
    if (!rc || !flight) return
    const available = !!mounted?.self && !!deps.fishingAt?.(flight.pos.x,flight.pos.z)
    rc.setFish({available,on:airFishOn,carrying:selfCarried})
    // 飞离水面上空就自动收竿，别让钓鱼会话悬在空中判定失败。
    if (airFishOn && !available) { stopAirFish(); droneToast('离开水面上空，已收竿') }
  }
  function stopAirFish() {
    if (!airFishOn) return
    airFishOn = false
    setAirFishPose(null)
    delete document.body.dataset.airFishing
    if (document.body.dataset.fishing === 'on') {
      window.dispatchEvent(new Event('fishing:slot'))   // 让 hotbar 退回上一个槽位
      window.dispatchEvent(new Event('fishing:cancel')) // 兜底：同步清 UI，会话加载是微任务
    }
    refreshFishUI()
  }
  function toggleAirFish() {
    if (!flight || !mounted?.self) { droneToast('先挂载「我自己」才能空中垂钓'); return }
    if (airFishOn) { stopAirFish(); droneToast('已收竿'); return }
    if (!deps.fishingAt?.(flight.pos.x,flight.pos.z)) { droneToast('飞到河边钓点上空再开竿'); return }
    airFishOn = true
    publishAirFish()
    document.body.dataset.airFishing = 'on'
    // walk 层监听独立事件懒加载钓鱼会话并强制开竿；空中模式由 air-fish pose 接管位置/岸上判定。
    window.dispatchEvent(new Event('glol:air-fish'))
    refreshFishUI()
    droneToast('空中垂钓 · 悬停飞机就能抛竿')
  }

  function requestMount(id:string) {
    if (!flight || pendingMount) { if (pendingMount) rc?.toast('已有挂载请求在等对方确认'); return }
    const listed = mountables.find(candidate => candidate.id === id)
    if (!listed) return
    // 列表 0.6 s 才刷一次，车/人会开走：按下时再扫一遍，走远了就不挂（测试钩子塞的项除外）。
    // 重扫不受「前 8」限制，否则刚好掉到第 9 名的会被误判成走远。
    const item = id.startsWith('debug:') ? listed : scanMountablesAt(flight.pos,Infinity).find(candidate => candidate.id === id)
    if (!item) { rc?.toast(`${listed.label} 已离开挂载范围`); mountScanAt = 0; return }
    const cap = flight.spec.payloadG ?? 0
    if (item.weightG > cap) { rc?.toast(`超重：${kgText(item.weightG)} > ${kgText(cap)} 载荷`); return }
    if (item.playerId) {
      // 联机挂真人：先发请求，等对方点「同意」再挂。
      const net = host.walker()?.net
      if (!net || !mpOnline()) { rc?.toast('联机未连接，暂时不能挂载玩家'); return }
      const req = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2,7)}`
      pendingMount = {playerId:item.playerId,req,at:performance.now()}
      net.send({t:'drone_mount_req',to:item.playerId,req})
      refreshMountUI()
      rc?.toast(`已请求 ${item.label} 确认挂载`)
      return
    }
    applyMount(item)
  }

  /** 联机目标：别人请求挂载我，点「同意」才回执。昵称是玩家自己起的，只能走 textContent。 */
  const consentMuted = new Map<string,number>()
  function askMountConsent(detail:{from?:string;name?:string;req?:string}) {
    const {from,req} = detail
    if (!from || !req || document.querySelector('.drone-consent')) return
    if (performance.now() < (consentMuted.get(from) ?? 0)) return
    const box = document.createElement('div')
    box.className = 'drone-consent'
    box.setAttribute('role','alertdialog')
    box.setAttribute('aria-label','无人机挂载请求')
    const title = document.createElement('b')
    title.textContent = `${detail.name || '一位玩家'} 想用无人机挂载你`
    const note = document.createElement('span')
    note.textContent = matchMedia('(pointer:fine)').matches ? '同意后才会挂上 · 按 Alt 显示鼠标' : '同意后才会挂上'
    const row = document.createElement('div')
    const close = () => { clearTimeout(timer); box.remove() }
    const choice = (ok:boolean) => {
      const button = document.createElement('button')
      button.type = 'button'; button.dataset.ok = ok ? '1' : '0'; button.textContent = ok ? '同意' : '拒绝'
      button.onclick = () => {
        if (!ok) consentMuted.set(from,performance.now() + CONSENT_MUTE_MS)
        host.walker()?.net?.send({t:'drone_mount_res',to:from,req,ok})
        close()
      }
      return button
    }
    row.append(choice(false),choice(true))
    box.append(title,note,row)
    const timer = window.setTimeout(close,CONSENT_MS)
    document.body.append(box)
  }

  window.addEventListener('glol:drone-mount-req',event => askMountConsent((event as CustomEvent).detail ?? {}))
  window.addEventListener('glol:drone-mount-res',event => {
    const detail = (event as CustomEvent<{from?:string;req?:string;ok?:boolean}>).detail
    if (!pendingMount || !detail || detail.req !== pendingMount.req || detail.from !== pendingMount.playerId) return
    const item = mountables.find(candidate => candidate.playerId === pendingMount!.playerId)
    const name = roster().players.find(p => p.id === pendingMount!.playerId)?.name ?? '对方'
    pendingMount = null
    if (detail.ok && item) applyMount(item)
    else {
      refreshMountUI()
      rc?.toast(detail.ok ? '对方已同意，但已经离开挂载范围' : `${name} 拒绝了挂载`)
    }
  })

  // --- Frame
  let hangarPaintAt = 0
  /** IDOK-618: 远处重建的残骸拿不到当地地面高度，走近、碰撞加载好之后再落到地上。 */
  function settleWreck() {
    if (!wreck || !host.walker()?.active) return
    const y = deps.groundAt(wreck.pos.x,wreck.pos.z) + drone(wreck.id).height * .32
    if (Math.abs(y - wreck.pos.y) < .3) return
    wreck.pos.y = wreck.mesh.root.position.y = y
    if (beacon) beacon.position.y = y
  }

  function autoSeekNearby() {
    // 只在地面上找人：飞在天上时不为了 40 m 外的残骸去建模型。
    if (rcActive) return
    const now = performance.now()
    if (now < wreckScanAt) return
    wreckScanAt = now + 1500
    const walker = host.walker()
    const from = walker?.active ? walker.position : host.camera.position
    // 已经有一台残骸就在附近，就别为了另一台反复换模型。
    if (wreck && Math.hypot(wreck.pos.x - from.x,wreck.pos.z - from.z) < 48) {
      settleWreck()
      return
    }
    let best:DroneId|null = null
    let bestDist = 48
    for (const id of DRONE_IDS) {
      if (wreck?.id === id) continue
      const damage = damageOf(id)
      if (!damage) continue
      const distance = Math.hypot(damage.x - from.x,damage.z - from.z)
      if (distance < bestDist) { bestDist = distance; best = id }
    }
    if (best) seekWreck(best,true)
  }

  /**
   * IDOK-613: 分段推进，单段位移不超过 0.75 m。撞到实体时（避障开启）退回上一段的安全位置并清零速度；
   * 关掉避障则保留撞入状态，交给外层按撞击力度扣完整度/坠机。
   */
  function stepFlightGuarded(dt:number, sticks:Sticks, gnd:(x:number,z:number)=>number) {
    if (!flight) return
    const at = (x:number,y:number,z:number) => deps.blockedAt?.(x,y,z) ?? false
    const stepDt = Math.min(dt,.1)
    // 垂直速度也算进去：20 m/s 下降时一帧能穿 2 m，薄屋顶会被跳过。
    const speed = Math.hypot(flight.vel.x,flight.vel.y,flight.vel.z)
    const parts = Math.min(16,Math.max(1,Math.ceil(speed * stepDt / .75)))
    const per = stepDt / parts
    // 起降要贴着屋顶、山体走，探测体比机身大，这两段不拦，否则永远落不下来。
    const free = () => flight!.phase === 'takeoff' || flight!.phase === 'landing' || flight!.phase === 'landed'
    const settle = () => { flight!.agl = Math.max(0,flight!.pos.y - flight!.spec.height * .5 - gnd(flight!.pos.x,flight!.pos.z)) }
    const startBlocked = at(flight.pos.x,flight.pos.y,flight.pos.z)
    // 已经在实体里：安全点就在近旁才退回去，别继续往里钻，也别隔着半座城瞬移。
    if (avoidance && startBlocked && !free() && safePos && safePos.distanceTo(flight.pos) < 6 && !at(safePos.x,safePos.y,safePos.z)) {
      flight.pos.copy(safePos)
      flight.vel.set(0,0,0)
      settle()
      return
    }
    for (let i = 0; i < parts; i++) {
      const bx = flight.pos.x, by = flight.pos.y, bz = flight.pos.z
      stepFlight(flight,per,sticks,gnd)
      if (free() || startBlocked) continue
      if (!at(flight.pos.x,flight.pos.y,flight.pos.z)) { safePos?.copy(flight.pos); continue }
      // 关掉避障：停在撞入的这一段，外层按撞击力度扣完整度。
      if (!avoidance) break
      // 贴着墙时只挡水平，升降照常；返航途中被楼挡住就沿墙爬升翻过去，不然会一直顶着墙耗光电量。
      const y = flight.phase === 'returning' ? by + flight.spec.ascent * per : flight.pos.y
      const vy = flight.vel.y
      flight.vel.set(0,0,0)
      if (at(bx,y,bz)) flight.pos.set(bx,by,bz)
      else { flight.pos.set(bx,y,bz); flight.vel.y = vy }
      settle()
    }
  }

  function advance(dt:number) {
    // IDOK-613: 充电按游戏时钟走 —— 时间暂停就停，正常流速 1 游戏小时 = 60 秒。
    const clockRate = Number.isFinite(host.clock.rate) ? host.clock.rate : 1 / 60
    const gameSpeed = host.clock.flowing ? Math.max(0,clockRate) * 60 : 0
    chargeFleet(dt * gameSpeed)
    if (!mask.hidden && performance.now() >= hangarPaintAt) {
      hangarPaintAt = performance.now() + 500
      paintHangarLive()
    }
    stepRepair(dt)
    autoSeekNearby()
    if (!flight || !mesh) return
    const gnd = (x:number,z:number) => deps.groundAt(x,z)
    // IDOK-527: 自动飞在这一层接管摇杆；只要飞行员自己推了摇杆就立刻交还控制权。
    const manual = input.read()
    let sticks:Sticks = manual
    if (navAuto && flight.phase !== 'landed') {
      const target = currentTarget()
      const push = Math.abs(manual.throttle) + Math.abs(manual.yaw) + Math.abs(manual.pitch) + Math.abs(manual.roll)
      if (!target) navAuto = false
      else if (push > .35) { navAuto = false; droneToast('手动接管 · 自动导航已退出') }
      else if (Math.hypot(target.x - flight.pos.x,target.z - flight.pos.z) < 10) {
        navAuto = false
        droneToast(`已到达 ${target.label}`)
      } else sticks = autoSticks(target)
    }
    scanNear()
    if (avoidance && flight.phase !== 'landed') sticks = avoidSticks(sticks)
    else obstacle = 0
    if (flight.phase !== 'landed') stepFlightGuarded(Math.min(dt,.1),sticks,gnd)
    else stepFlight(flight,Math.min(dt,.1),{throttle:0,yaw:manual.yaw * .4,pitch:0,roll:0},gnd)
    // 特技翻滚：由独立摇杆驱动的连续机体姿态；落地/起飞阶段由 stepAcro 自己回正。
    stepAcro(flight,dt,acroInput)
    // IDOK-529: 电量跟着飞行走，仓库卡片才看得见每台飞机还剩多少。
    setBattery(flight.spec.id,flight.battery,false)
    // IDOK-530: 撞击按力度扣完整度，扣到阈值以下才报废；进水/淋雨走累计值。
    // 撞墙只在「从通畅变成受阻」的那一帧记账：机身本来就在屋檐/牌楼的碰撞体里起飞时不该立刻炸。
    hitCooldown = Math.max(0,hitCooldown - dt)
    const speed = Math.hypot(flight.vel.x,flight.vel.y,flight.vel.z)
    const blocked = deps.blockedAt?.(flight.pos.x,flight.pos.y,flight.pos.z) ?? false
    if (blocked && !wasBlocked && speed > 3 && flight.phase !== 'takeoff' && flight.phase !== 'landing' && hitCooldown <= 0) {
      const id = flight.spec.id
      const dmg = THREE.MathUtils.clamp((speed - 2.5) * 6,5,70)
      const left = addWear(id,dmg)
      hitCooldown = .6
      if (left <= DAMAGE_INTEGRITY) { crash('撞击'); return }
      // 没到报废就先弹开：把机身推离墙面、速度清零，别继续往里钻。
      const back = new THREE.Vector3(flight.vel.x,0,flight.vel.z)
      if (back.lengthSq() > 1e-4) back.normalize()
      flight.pos.addScaledVector(back,-.6)
      flight.vel.set(0,0,0)
      wasBlocked = false
      droneToast(`撞击 · 完整度 ${left.toFixed(0)}%`)
    }
    wasBlocked = blocked
    const water = deps.waterY?.(flight.pos.x,flight.pos.z) ?? null
    const soaking = water !== null && flight.pos.y - flight.spec.height * .5 <= water + .25
    const raining = (deps.raining?.() ?? false) && flight.phase !== 'landed'
    if (soaking) moisture += 30 * dt
    else if (raining) moisture += 3.5 * dt
    else moisture = Math.max(0,moisture - 4 * dt)
    if (moisture >= 100) { crash(soaking ? '落水' : '淋雨'); return }
    // IDOK-530: 云台追着目标角度走，滑块和 Q/E 不再瞬间跳到位。
    flight.gimbal += THREE.MathUtils.clamp(gimbalTarget - flight.gimbal,-18 * dt,18 * dt)
    mesh.root.position.copy(flight.pos)
    // 特技翻滚：在机体自身坐标系里先俯仰再横滚，最后叠加偏航（YXZ 顺序）。
    // three 里 +z 是左滚、+x 是抬头，所以都取反，推右就右滚、推前就低头。
    mesh.root.rotation.set(-flight.acroPitch,flight.yaw,-flight.acroRoll,'YXZ')
    const throttle = flight.phase === 'landed' ? .06 : .5 + Math.min(.5,Math.hypot(flight.vel.x,flight.vel.y,flight.vel.z) / Math.max(1,flight.spec.speed))
    spinProps(mesh,dt,throttle)
    mesh.gimbal.rotation.x = THREE.MathUtils.degToRad(flight.gimbal) * .35
    if (loadMesh) loadMesh.rotation.y = Math.sin(flight.elapsed * .7) * .04 * Math.min(1,Math.hypot(flight.vel.x,flight.vel.z) / 4)
    stepPayload()

    // IDOK-529: 返航路线 —— 绿色弧线 + 沿弧线流动的亮点，只在返航时出现。
    // IDOK-530: 光柱要落到地面（起落点在地面上），所以把机库脚下的地面高度一起传进去。
    const returning = flight.phase === 'returning'
    route ??= createRoute(host.scene)
    route.update(flight.pos,flight.home,returning,flight.elapsed,deps.groundAt(flight.home.x,flight.home.z))
    // IDOK-613: 只在「从空旷变成有障碍」的那一下提示一次；之前每帧 toast，字还没看清就被重置。
    if (obstacle > 0 && lastObstacle === 0 && rcActive && performance.now() - obstacleToastAt > 2600) {
      obstacleToastAt = performance.now()
      droneToast('避障：前方有障碍')
    }
    lastObstacle = obstacle

    if (rcActive && rc) {
      // 挂的是本人：玩家本体吊在机腹下跟着飞；空中垂钓的钓位也跟着飞机更新。
      if (selfCarried) carrySelf()
      publishAirFish()
      lensPose(flight,lens)
      host.camera.position.copy(lens.pos)
      // IDOK-526: the 傻瓜式 remote is the only one steered by the mouse/finger — add its look offset.
      const simple = flight.spec.rc === 'simple'
      // 特技翻滚：第一视角相机跟着机体一起转，桶滚时地平线会翻过来（真机 FPV 就是这么看的）。
      host.camera.rotation.set(lens.pitch - flight.acroPitch + (simple ? lookPitch : 0),lens.yaw + (simple ? lookYaw : 0),-flight.acroRoll,'YXZ')
      host.camera.updateMatrixWorld()
      // IDOK-613: 附近可挂载物跟着飞机走，人/车进入 28 m 就出现在面板里。
      if (performance.now() >= mountScanAt) {
        mountScanAt = performance.now() + 600
        mountables = scanMountables()
        // 对方没点、离线或太远（服务端不转发）都收不到回执，到点自己收掉，别把面板卡死。
        if (pendingMount && performance.now() - pendingMount.at > MOUNT_WAIT_MS) { pendingMount = null; rc.toast('对方没有回应，挂载已取消') }
        refreshMountUI()
      }
      rc.update(telemetry(flight),!!recording)
      // IDOK-527: 只有 FPV 带扫描扇面；其余机型看的是普通小地图。
      const fpvView = flight.spec.id === 'fpv'
      nav?.update({
        x:flight.pos.x,z:flight.pos.z,yaw:flight.yaw,
        marks:navMarks(),target:currentTarget(),
        // IDOK-527: 穿越机看得远（观光直升机常在 500 m 外的停机坪），普通航拍机量程收一点。
        radar:fpvView,range:fpvView ? 1000 : 400,auto:navAuto,
        // 导航盘改成真实地图底图；扫描扇面照旧保留。
        paintMap:deps.paintMap,
      })
      // IDOK-529: 返航时中间出现绿色返航条 + 距离，同时机身下面那条绿色弧线一起走。
      rc.setReturning(returning ? Math.hypot(flight.pos.x - flight.home.x,flight.pos.z - flight.home.z) : null)
      rc.setAvoid(avoidance,obstacle > 0)
      // IDOK-530/613: 靠近建筑的那一侧画面泛红；避障关掉时不显示红光，顶栏报完整度与进水量。
      rc.setProximity(near.front,near.back,near.left,near.right,avoidance)
      rc.setHealth(integrityOf(flight.spec.id),moisture)
      chaseView()
    } else if (placed) {
      const d = host.walker()?.active
        ? host.walker()!.position.distanceTo(flight.pos)
        : host.camera.position.distanceTo(flight.pos)
      if (findHint) showHint(findHint)
      else showHint(`${flight.spec.short} 就位 · ${flight.battery.toFixed(0)}% 电量 · 点物品栏的遥控器起飞${d > 60 ? '（离得有点远）' : ''}`)
      chaseView()
    }
  }

  // Test hook (screenshots): a third-person chase camera instead of the gimbal view.
  let chase:{distance:number; height:number; side:number}|null = null
  function chaseView() {
    if (!chase || !flight) return
    const back = new THREE.Vector3(Math.sin(flight.yaw),0,Math.cos(flight.yaw))
    const right = new THREE.Vector3(Math.cos(flight.yaw),0,-Math.sin(flight.yaw))
    host.camera.position.copy(flight.pos).addScaledVector(back,chase.distance).addScaledVector(right,chase.side).add(new THREE.Vector3(0,chase.height,0))
    host.camera.lookAt(flight.pos.x,flight.pos.y - chase.height * .25,flight.pos.z)
    host.camera.updateMatrixWorld()
  }

  function tick(dt:number) { advance(dt) }

  window.addEventListener('keydown',event => {
    if (event.code === 'Escape' && !mask.hidden) { closeHangar(); event.stopPropagation() }
    if (!rcActive || !flight || event.ctrlKey || event.metaKey || event.altKey) return
    // IDOK-526: Q/E walk the gimbal up and down without taking the hands off WASD/arrows.
    // IDOK-530: 按键只推目标角度，真正的云台在 advance() 里慢慢追上去。
    if (event.code === 'KeyQ' || event.code === 'KeyE') {
      const dir = event.code === 'KeyQ' ? -1 : 1
      const {tiltMin,tiltMax} = flight.spec.gimbal
      gimbalTarget = THREE.MathUtils.clamp(gimbalTarget + dir * 1.5,tiltMin,tiltMax)
      event.preventDefault()
    }
    // IDOK-530: X 取消返航，回到手动悬停。
    if (event.code === 'KeyX') {
      if (cancelReturn(flight)) droneToast('已取消返航 · 手动悬停')
      event.preventDefault()
    }
    // IDOK-526: G opens the hangar mid-session (same as the 机库 button).
    if (event.code === 'KeyG') { exitRc(); openHangar(); event.preventDefault() }
    // IDOK-527: T 换导航目标、B 开关自动飞。
    if (event.code === 'KeyT') { cycleTarget(); event.preventDefault() }
    if (event.code === 'KeyB') { toggleAuto(); event.preventDefault() }
  })
  // IDOK-526: the hotbar's 遥控器 slot enters/exits the RC session.
  window.addEventListener('drone:rc',() => {
    if (rcActive) { exitRc(); return }
    if (placed && flight && flight.phase === 'landed') enterRc()
    else openHangar()
  })

  const api:DroneMode = {
    tick, open: openHangar,
    get active() { return rcActive },
    get placed() { return placed },
    mountEntry,
    position: () => flight ? {x:flight.pos.x,z:flight.pos.z} : null,
    flightPose: () => flight ? {x:flight.pos.x,y:flight.pos.y,z:flight.pos.z,active:flight.phase !== 'landed'} : null,
    wrecks: () => DRONE_IDS.flatMap(id => {
      const damage = damageOf(id)
      if (!damage) return []
      return [{id,label:`${drone(id).short} 残骸`,cause:damage.cause,x:damage.x,z:damage.z,since:damage.since}]
    }),
    debugStart: async (id:DroneId) => { await place(id); if (flight) enterRc() },
    debugStep: (dt:number, repeats = 1) => {
      for (let i = 0; i < Math.max(1,repeats); i++) advance(dt)
      return flight ? telemetry(flight) : null
    },
    debugChase: view => { chase = view; chaseView() },
    // IDOK-529: 测试钩子 —— 清空仓库状态 / 让当前飞机摔下来 / 快进维修计时。
    debugReset: () => { resetHealth(); renderHangar(); notifySlot(); refreshDock() },
    debugBattery: (id:DroneId, percent:number) => { setBattery(id,percent,false); renderHangar(); return batteryOf(id) },
    debugFlow: (on:boolean) => { host.clock.flowing = on; return host.clock.flowing },
    debugMount: (kind:Exclude<LoadKind,'none'>) => {
      if (!flight || MOUNT_WEIGHT[kind] > (flight.spec.payloadG ?? 0)) return false
      applyMount({id:`debug:${kind}`,kind,label:kind === 'person' ? '测试乘客' : kind === 'ebike' ? '测试电动车' : kind === 'car' ? '测试轿车' : '测试货箱',weightG:MOUNT_WEIGHT[kind],x:flight.pos.x,z:flight.pos.z})
      return !!mounted
    },
    debugAddMount: (kind:Exclude<LoadKind,'none'>) => {
      if (!flight) return false
      const item:MountCandidate = {id:`debug:${kind}`,kind,label:kind === 'person' ? '测试乘客' : kind === 'ebike' ? '测试电动车' : kind === 'car' ? '测试轿车' : '测试货箱',weightG:MOUNT_WEIGHT[kind],x:flight.pos.x,z:flight.pos.z,distance:0}
      mountables = [item,...mountables.filter(candidate => candidate.id !== item.id)]
      mountScanAt = performance.now() + 60000
      refreshMountUI()
      return true
    },
    // 测试钩子：直接设载重（克），让回归能精确比较空载 / 半载 / 满载的限速与实飞速度。
    debugSetLoad: (grams:number) => { if (flight) flight.load = Math.max(0,grams); return flight ? flight.load : 0 },
    // IDOK-653: 不挪飞机，在任意世界坐标跑一次真实扫描，验证交通/停放/外卖箱数据源都接上了。
    debugScanAt: (x:number,y:number,z:number) => scanMountablesAt(new THREE.Vector3(x,y,z)).map(item => ({
      id:item.id,kind:item.kind,label:item.label,weightG:item.weightG,distance:item.distance,
      self:!!item.self,overload:item.weightG > (flight?.spec.payloadG ?? 0),
    })),
    debugMountSelf: () => {
      if (!flight) return false
      applyMount({id:'self:me',kind:'person',label:'我自己',weightG:MOUNT_WEIGHT.person,
        x:flight.pos.x,y:flight.pos.y,z:flight.pos.z,self:true})
      return selfCarried
    },
    debugFlyTo: (x:number,y:number,z:number) => {
      if (!flight) return false
      flight.pos.set(x,y,z); flight.vel.set(0,0,0)
      safePos = flight.pos.clone()
      return true
    },
    debugAirFish: (on:boolean) => {
      if (on !== airFishOn) toggleAirFish()
      return airFishOn
    },
    debugCrash: (cause:DamageCause = '撞击') => { crash(cause); return !!wreck },
    debugRepair: (seconds:number) => {
      if (!wreck) return null
      repairTimer = Math.max(0,seconds)
      paintRepair()
      return repairTimer
    },
    debugState: () => ({placed,rc:rcActive,load:mounted?.kind ?? 'none',attached:loadAttached,money:getState().money,mesh:mesh?.root.name ?? null,
      model:mesh ? {source:mesh.root.userData.source ?? 'procedural',props:mesh.props.map(node => node.name),gimbal:mesh.gimbal.name,lens:mesh.lens.name,gear:mesh.gear?.name ?? null,cargoBox:mesh.root.getObjectByName('cargo_box')?.visible ?? null} : null,
      mounts:mountables.map(item => ({id:item.id,kind:item.kind,label:item.label,weightG:item.weightG,player:!!item.playerId,self:!!item.self,distance:item.distance ?? null})),
      carry:{self:selfCarried,airFish:airFishOn,mountedSelf:!!mounted?.self,
        player:(() => {const p=host.walker()?.position;return p?{x:p.x,y:p.y,z:p.z}:null})(),
        fishingAt:flight ? !!deps.fishingAt?.(flight.pos.x,flight.pos.z) : false},
      mountScan:{radius:MOUNT_SCAN,maxDrop:MOUNT_MAX_DROP,sources:{...mountSources}},
      payload:payload ? {kind:mounted?.kind ?? 'none',parts:payload.rig.children.length,figure:payload.rig.children.some(node => node.userData.dronePayloadFigure)} : null,flight:flight ? {...telemetry(flight),x:flight.pos.x,y:flight.pos.y,z:flight.pos.z} : null,recording:!!recording,
      // IDOK-526: simple-mode drag look offsets, so tests can see the camera actually turned.
      look: {yaw:lookYaw,pitch:lookPitch},
      // IDOK-527: 导航盘目标/自动飞状态，套件据此断言小地图与雷达确实在更新。
      nav: navSnapshot(),
      // IDOK-529: 避障、损坏/维修、仓库电量 —— 套件与截图脚本要能看到这些状态。
      avoid: {on:avoidance, obstacle},
      wreck: wreck ? {id:wreck.id,cause:wreck.cause,x:wreck.pos.x,y:wreck.pos.y,z:wreck.pos.z,repair:Math.max(0,repairTimer)} : null,
      repair: Math.max(0,repairTimer),
      // IDOK-530: 机身完整度、进水量、四面障碍距离、云台目标角度、地图自选点。
      integrity: placed ? integrityOf(placed) : null,
      moisture,
      // Infinity 过不了 JSON，空方向报 99 m。
      proximity: {front:capMeters(near.front),back:capMeters(near.back),left:capMeters(near.left),right:capMeters(near.right)},
      gimbalTarget,
      rained: deps.raining?.() ?? false,
      picked: customTarget ? {x:customTarget.x,z:customTarget.z} : null,
      rain: moisture,
      // IDOK-529: 返航航线是否画在场景里（绿色弧线 + 流动光点）。
      route: {active: !!route?.root.visible, points: route?.root.children.length ?? 0},
      health: healthSnapshot()}),
  }
  if (typeof window !== 'undefined') {
    window.droneDebug = api.debugState
    window.droneStep = api.debugStep
    window.droneChase = api.debugChase
    // IDOK-527: 截图/核对脚本用一步到位的放置+起飞，省掉点机库那一串点击。
    window.droneStart = api.debugStart
    // IDOK-529: 仓库状态与损坏/维修的测试钩子。
    window.droneReset = api.debugReset
    window.droneBattery = api.debugBattery
    window.droneFlow = api.debugFlow
    window.droneMount = api.debugMount
    window.droneAddMount = api.debugAddMount
    window.droneSetLoad = api.debugSetLoad
    window.droneScanAt = api.debugScanAt
    window.droneMountSelf = api.debugMountSelf
    window.droneFlyTo = api.debugFlyTo
    window.droneAirFish = api.debugAirFish
    window.droneWrecks = api.wrecks
    window.droneCrash = api.debugCrash
    window.droneRepair = api.debugRepair
    // IDOK-530: 截图脚本直接开库（加载遮罩会吞掉合成点击，只能走这个口子）。
    window.droneOpen = () => openHangar()
  }
  return api
}

/** IDOK-530: 障碍距离过不了 JSON（Infinity），空方向的 99 m 只给调试/套件看。 */
function capMeters(meters:number) {
  return Number.isFinite(meters) ? Math.round(meters * 10) / 10 : 99
}

function stamp() {
  const now = new Date()
  const pad = (value:number) => String(value).padStart(2,'0')
  return `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`
}

declare global {
  interface Window {
    droneDebug?:() => Record<string,unknown>
    droneStep?:(dt:number, repeats?:number) => Record<string,unknown>|null
    droneStart?:(id:DroneId) => Promise<void>
    droneReset?:() => void
    droneBattery?:(id:DroneId, percent:number) => number
    droneFlow?:(on:boolean) => boolean
    droneMount?:(kind:Exclude<LoadKind,'none'>) => boolean
    droneAddMount?:(kind:Exclude<LoadKind,'none'>) => boolean
    droneSetLoad?:(grams:number) => number
    droneScanAt?:(x:number,y:number,z:number) => Record<string,unknown>[]
    droneMountSelf?:() => boolean
    droneFlyTo?:(x:number,y:number,z:number) => boolean
    droneAirFish?:(on:boolean) => boolean
    droneWrecks?:() => DroneWreck[]
    droneCrash?:(cause?:DamageCause) => boolean
    droneRepair?:(seconds:number) => number|null
    droneOpen?:() => void
    droneChase?:(view:{distance:number; height:number; side:number}|null) => void
    lastDronePhoto?:{name:string;bytes:number;width:number;height:number;drone:string|null}
    lastDroneClip?:{name:string;container:string;mime:string;seconds:number;width:number;height:number;fps:number}
    lastDroneClipProblem?:string
  }
}
