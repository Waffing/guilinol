import * as THREE from 'three'
import {drainPerSecond, speedLimit, type DroneSpec} from './specs'

// IDOK-215: a spec-driven arcade flight model. Every clamp below comes from the aircraft's sheet
// (web/src/drone/specs.ts) so a Mini 5 Pro really does feel tamer than an FPV racer.
export type Phase = 'landed' | 'takeoff' | 'flying' | 'returning' | 'landing'

export interface Sticks { throttle:number; yaw:number; pitch:number; roll:number }

export const CENTER:Sticks = {throttle:0,yaw:0,pitch:0,roll:0}

export interface Flight {
  spec:DroneSpec
  pos:THREE.Vector3
  vel:THREE.Vector3
  home:THREE.Vector3
  yaw:number
  gimbal:number
  battery:number
  phase:Phase
  /** Payload in grams, only meaningful for the FlyCart. */
  load:number
  signal:number
  /** Seconds the link has been below 4%, for the "lost link" auto-return. */
  lostFor:number
  elapsed:number
  /** 视觉姿态：横滚 / 俯仰（度）与各自的弹簧角速度，遥控画面的人工水平仪读它们。 */
  bank:number
  bankVel:number
  tilt:number
  tiltVel:number
  /** 特技翻滚：机体绕自身前后 / 左右轴的连续角（弧度）。翻滚摇杆驱动，松手补到整圈。 */
  acroRoll:number
  acroPitch:number
  acroRollTarget:number
  acroPitchTarget:number
  /** Metres above the ground under the aircraft; fed in by the rig each frame. */
  agl:number
  maxAgl:number
  landing:number
}

/** DJI caps manual flight at 500 m above the takeoff point; so do we. */
export const MAX_AGL = 500

/**
 * IDOK-658: 遥控画面里那枚人工水平仪要看得见「机身在倾」。
 * 横滚 / 俯仰各用一根欠阻尼弹簧追目标角度：打左右杆时慢慢倾过去，急停（松杆/反打）时
 * 不会瞬间弹平，而是带着一点余倾摆两下再归零 —— 就是真机刹车时那一下甩尾。
 * 目标角度里掺了机体侧向 / 前向速度，所以横移越快倾得越明显，速度掉下去倾角才跟着收。
 */
const BANK_MAX = 26       // 最大横滚（度）
const TILT_MAX = 16       // 最大俯仰（度）
const ATT_K = 38          // 弹簧刚度
const ATT_D = 9.2         // 阻尼（小于 2√k，故为欠阻尼 → 有回摆）

function stepAttitude(flight:Flight, dt:number, ctrl:Sticks) {
  const step = Math.min(Math.max(dt,0),.1)
  if (step === 0) return
  const yaw = flight.yaw
  const rightX = Math.cos(yaw), rightZ = -Math.sin(yaw)
  const fwdX = -Math.sin(yaw), fwdZ = -Math.cos(yaw)
  const lateral = flight.vel.x * rightX + flight.vel.z * rightZ
  const forward = flight.vel.x * fwdX + flight.vel.z * fwdZ
  const bankTarget = THREE.MathUtils.clamp(ctrl.roll * 20 + lateral * .34,-BANK_MAX,BANK_MAX)
  const tiltTarget = THREE.MathUtils.clamp(-ctrl.pitch * 13 - forward * .1,-TILT_MAX,TILT_MAX)
  flight.bankVel += ((bankTarget - flight.bank) * ATT_K - flight.bankVel * ATT_D) * step
  flight.bank += flight.bankVel * step
  flight.tiltVel += ((tiltTarget - flight.tilt) * ATT_K - flight.tiltVel * ATT_D) * step
  flight.tilt += flight.tiltVel * step
  // 落地别留着残余摇摆；数值上收紧到 0，免得下次起飞一上来就是歪的。
  if (flight.phase === 'landed') {
    flight.bank *= .8; flight.tilt *= .8
    flight.bankVel *= .7; flight.tiltVel *= .7
    if (Math.abs(flight.bank) < .05) { flight.bank = 0; flight.bankVel = 0 }
    if (Math.abs(flight.tilt) < .05) { flight.tilt = 0; flight.tiltVel = 0 }
  }
}

export function createFlight(spec:DroneSpec, at:THREE.Vector3, yaw = 0):Flight {
  return {
    spec, pos:at.clone(), vel:new THREE.Vector3(), home:at.clone(), yaw,
    gimbal:-12, battery:100, phase:'landed', load:0, signal:1, lostFor:0, elapsed:0, agl:0, maxAgl:0, landing:0,
    bank:0, bankVel:0, tilt:0, tiltVel:0,
    acroRoll:0, acroPitch:0, acroRollTarget:0, acroPitchTarget:0,
  }
}

export function liftOff(flight:Flight) {
  if (flight.phase !== 'landed') return
  flight.phase = 'takeoff'
  flight.velocityBoost = 2.2
}

declare module './flight' {}
export interface Flight { velocityBoost?:number }

export function requestHome(flight:Flight) {
  if (flight.phase === 'landed' || flight.phase === 'landing') return
  flight.phase = 'returning'
}

export function landNow(flight:Flight) {
  if (flight.phase === 'landed' || flight.phase === 'landing') return
  flight.phase = 'landing'
}

export function speedNow(flight:Flight) {
  return Math.hypot(flight.vel.x,flight.vel.z)
}

export function batteryMinutes(flight:Flight) {
  const drain = drainPerSecond(flight.spec,flight.load)
  return flight.battery / drain / 60
}

/**
 * Advance the aircraft. `groundAt` returns terrain height under a world x/z; the rig passes the
 * play layer's ground ray so the drone lands on roofs and hills, not at y=0.
 */
export function stepFlight(flight:Flight, dt:number, sticks:Sticks, groundAt:(x:number,z:number)=>number) {
  const spec = flight.spec
  const limit = speedLimit(spec,flight.load)
  const groundY = groundAt(flight.pos.x,flight.pos.z)
  const half = spec.height * .5
  flight.elapsed += dt

  // Battery first: it decides the phase later on.
  const loadFactor = 1 + Math.min(1.4,(flight.load / Math.max(1,spec.payloadG ?? spec.weightG)) * .9)
  const drain = drainPerSecond(spec,flight.load) * loadFactor * (flight.phase === 'landed' ? .06 : 1)
  flight.battery = Math.max(0, flight.battery - drain * dt)

  if (flight.phase === 'landed') {
    flight.pos.y = groundY + half + Math.max(0,spec.height * .3)
    flight.vel.set(0,0,0)
    flight.agl = 0
    flight.yaw -= THREE.MathUtils.degToRad(40) * sticks.yaw * dt
    flight.gimbal = THREE.MathUtils.clamp(flight.gimbal + sticks.pitch * -10 * dt, spec.gimbal.tiltMin, spec.gimbal.tiltMax)
    stepAttitude(flight,dt,sticks)
    return flight
  }

  // Takeoff: climb straight up at the published ascent rate before handing over to the sticks.
  if (flight.phase === 'takeoff') {
    flight.vel.set(0,spec.ascent * .55,0)
    flight.pos.addScaledVector(flight.vel,dt)
    flight.agl = flight.pos.y - half - groundY
    if (flight.agl > 1.4) { flight.phase = 'flying'; flight.velocityBoost = undefined }
    else if (flight.agl > .2) flight.velocityBoost = 2
    stepAttitude(flight,dt,CENTER)
    return flight
  }

  const ctrl = flight.phase === 'returning' ? homeSticks(flight,groundY) : sticks
  const speed = Math.min(limit, Math.hypot(ctrl.pitch,ctrl.roll) * limit)
  // 载重比：0 空载、1 满载。运载机按它把加速度和升降一起压下去，挂重货起步/爬升都更肉。
  const massRatio = Math.min(1,Math.max(0,flight.load) / Math.max(1,spec.payloadG ?? spec.weightG))
  // 定点悬停：手动飞行且完全没有杆量时 GNSS 锁位，风不再把机身推着慢慢画圈。
  // 起降 / 返航是自动阶段，不能套这把锁 —— 降落要靠下降速度触发落地判定。
  const still = Math.hypot(ctrl.pitch,ctrl.roll) < 1e-3
  const hold = flight.phase === 'flying' && still && ctrl.throttle === 0

  // Horizontal: velocity chases the stick vector in the aircraft's own frame.
  const fwd = new THREE.Vector3(-Math.sin(flight.yaw),0,-Math.cos(flight.yaw))
  const right = new THREE.Vector3(Math.cos(flight.yaw),0,-Math.sin(flight.yaw))
  const want = new THREE.Vector3()
  want.addScaledVector(fwd,ctrl.pitch * limit)
  want.addScaledVector(right,ctrl.roll * limit)
  if (flight.phase === 'landing' || flight.phase === 'returning') want.multiplyScalar(flight.phase === 'landing' ? .25 : .8)
  if (speed === 0) want.set(0,0,0)
  // IDOK-613: 穿越机推重比高；运载机本来慢，满载再把加速度砍一半，重货起步明显更钝。
  const accel = (spec.payloadG ? 3.2 : 10) * (1 - .55 * massRatio)
  const gain = Math.min(1,(hold ? 12 : accel) * dt)
  flight.vel.x += (want.x - flight.vel.x) * gain
  flight.vel.z += (want.z - flight.vel.z) * gain
  // 悬停锁：把速度收干净，别让浮点尾巴每帧推着位置走。
  if (hold && Math.hypot(flight.vel.x,flight.vel.z) < .02) { flight.vel.x = 0; flight.vel.z = 0 }

  // Vertical: left stick. Braking/landing overrides it.
  const climbScale = 1 - .45 * massRatio
  let climbTarget = (ctrl.throttle > 0 ? ctrl.throttle * spec.ascent : ctrl.throttle * spec.descent) * climbScale
  if (flight.phase === 'landing') climbTarget = -Math.min(spec.descent, 1.6)
  flight.vel.y += (climbTarget - flight.vel.y) * Math.min(1,(hold ? 12 : 4) * dt)
  if (hold && Math.abs(flight.vel.y) < .02) flight.vel.y = 0

  // Stick right (+1) turns clockwise seen from above, i.e. towards decreasing yaw.
  flight.yaw -= THREE.MathUtils.degToRad(90) * ctrl.yaw * dt

  // 风只在主动飞行时给一点侧风手感；松杆悬停时 drift = 0，机身钉在原地不再自己乱动。
  const drift = still ? 0 : Math.min(1,Math.hypot(flight.vel.x,flight.vel.z) / Math.max(1,limit))
  const gust = Math.sin(flight.elapsed * .21) * spec.wind * .015 * drift
  const gustZ = Math.cos(flight.elapsed * .17) * spec.wind * .015 * drift
  flight.pos.x += gust * dt
  flight.pos.z += gustZ * dt
  flight.pos.addScaledVector(flight.vel,dt)

  // Ceiling: 500 m above the takeoff point, and never below the terrain.
  const maxY = flight.home.y + MAX_AGL
  if (flight.pos.y > maxY) { flight.pos.y = maxY; flight.vel.y = Math.min(0,flight.vel.y) }
  const floor = groundY + half
  if (flight.pos.y <= floor) {
    flight.pos.y = floor
    if (flight.phase === 'landing' && Math.abs(flight.vel.y) < 1.4) {
      flight.phase = 'landed'
      flight.vel.set(0,0,0)
    }
    flight.vel.y = Math.max(0,flight.vel.y)
  }
  flight.agl = Math.max(0, flight.pos.y - half - groundY)
  flight.maxAgl = Math.max(flight.maxAgl, flight.agl)

  // Link quality falls off with range; below 4% for three seconds the aircraft brings itself home.
  const range = flight.pos.distanceTo(flight.home)
  const link = Math.max(0, 1 - range / (spec.transmitKm * 1000 * .45))
  flight.signal = Math.max(flight.signal * .985, link)
  flight.lostFor = flight.signal < .04 ? flight.lostFor + dt : 0
  if (flight.lostFor > 3 && flight.phase === 'flying') flight.phase = 'returning'

  // Auto-return on low battery, like DJI's smart return.
  if (flight.phase === 'flying' && flight.battery < 18) flight.phase = 'returning'
  stepAttitude(flight,dt,ctrl)
  return flight
}

/** Height (metres above the ground under the aircraft) the aircraft cruises home at. */
export const RTH_CRUISE_AGL = 25

function homeSticks(flight:Flight, groundY:number):Sticks {
  const toHome = flight.home.clone().sub(flight.pos)
  const dist = Math.hypot(toHome.x,toHome.z)
  // IDOK-530: 到家了就落 —— 老判据要求 dist<1.2 且 agl<1.5 才切 landing，
  // 结果飞机在人物头顶 25 m 上绕圈、永远差这零点几米。现在只要压到 8 m 内、高度已经贴近地面
  // （风把机身吹偏一两米也可能），就直接进 landing，让降落逻辑把它按到机库地坪上。
  if (dist < 8 && flight.agl < 2.5) {
    flight.phase = 'landing'
    return {throttle:-1,yaw:0,pitch:0,roll:0}
  }
  const wantYaw = Math.atan2(-toHome.x,-toHome.z)
  const delta = Math.atan2(Math.sin(wantYaw - flight.yaw),Math.cos(wantYaw - flight.yaw))
  // IDOK-529: the old line kept feeding +0.35 throttle for as long as the aircraft was high, so a
  // return trip climbed until it hit the 500 m ceiling and never came down. Fly a fixed cruise
  // altitude instead, then drop straight onto the pad once it is overhead.
  const ceilingAgl = Math.max(RTH_CRUISE_AGL, flight.home.y - groundY + RTH_CRUISE_AGL)
  let throttle = 0
  let pitch = 0
  if (dist > 12) {
    pitch = .6
    if (flight.agl > ceilingAgl + 3) throttle = -.3
    else if (flight.agl < ceilingAgl - 2) throttle = .32
  } else if (dist > 6) {
    // 接近段：机头对准了就别再猛推，慢慢压到机库上方，免得到家门口冲过去再绕回来。
    pitch = .28
    if (flight.agl > ceilingAgl + 3) throttle = -.3
  } else {
    // 已经在自己头顶：不再前推，垂直下降，落到 4 m 以下交给 landing。
    pitch = 0
    throttle = flight.agl > 2.2 ? -.6 : -.45
  }
  return {throttle, yaw:THREE.MathUtils.clamp(-delta * 1.6,-1,1), pitch, roll:0}
}

/** IDOK-530: 取消返航 —— 遥控里那个「取消返航」，回到手动悬停。 */
export function cancelReturn(flight:Flight) {
  if (flight.phase !== 'returning') return false
  flight.phase = 'flying'
  return true
}

/** Camera pose for the RC view: lens position + gimbal attitude. */
export function lensPose(flight:Flight, out:{pos:THREE.Vector3, yaw:number, pitch:number}) {
  const spec = flight.spec
  const forward = new THREE.Vector3(-Math.sin(flight.yaw),0,-Math.cos(flight.yaw))
  out.pos.copy(flight.pos).addScaledVector(forward,spec.span * .18).add(new THREE.Vector3(0,-spec.height * .35,0))
  out.yaw = flight.yaw
  out.pitch = THREE.MathUtils.degToRad(flight.gimbal)
  return out
}

export type Telemetry = ReturnType<typeof telemetry>

export function telemetry(flight:Flight) {
  const speed = speedNow(flight)
  return {
    phase:flight.phase,
    agl:+flight.agl.toFixed(1),
    altitude:+flight.pos.y.toFixed(1),
    distance:+Math.hypot(flight.pos.x-flight.home.x,flight.pos.z-flight.home.z).toFixed(1),
    speed:+speed.toFixed(1),
    speedKmh:+(speed * 3.6).toFixed(0),
    /** 当前载重下的水平限速，m/s；挂得越重越低。 */
    speedLimit:+speedLimit(flight.spec,flight.load).toFixed(1),
    vs:+flight.vel.y.toFixed(1),
    gimbal:+flight.gimbal.toFixed(0),
    /** IDOK-658: 机身姿态，遥控画面的人工水平仪用（度）。 */
    roll:+flight.bank.toFixed(1),
    attitudePitch:+flight.tilt.toFixed(1),
    yaw:+THREE.MathUtils.radToDeg(flight.yaw).toFixed(0),
    battery:+flight.battery.toFixed(1),
    signal:+(flight.signal * 100).toFixed(0),
    minutes:+batteryMinutes(flight).toFixed(1),
    load:flight.load / 1000,
    maxAgl:+flight.maxAgl.toFixed(1),
  }
}
