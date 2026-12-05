/**
 * 桂林真实路线可乘坐公交车运行时总控（IDOK-639）。
 *
 * 完整体验闭环：
 *  - 10 条现实线路（IDOK-811，数据见 docs/bus-routes.md）按 24 小时全局时刻表运行；只有玩家附近的车逐帧模拟，其余直接取时刻表位置
 *  - `tour` 模式下自动复用现成 `busStops()` 显示站牌，切入 `solo` 时自动让位避免双绘
 *  - 站台候车实时倒计时 → 停稳开门靠近前门按 `F` 刷卡/投币（¥2，幂等原子扣费，`tour` 免票体验）
 *  - 自动步入前门落座默认靠窗观景黄金座（`R2`），默认切入车厢第一人称自由环顾窗外桂林山水
 *  - `A/D` 切换 6 个靠窗座位，`T`（`hits(code,'view')`）切换第一/第三人称，`F` 行车按铃 / 到站开门顺畅下车
 *  - 零每帧内存分配；严格遵守高优先级交互（执勤/进店/扶车）不抢 F 键、乘车中禁止传送红线
 */

import * as THREE from 'three'
import { worldNow } from '../global-time.ts'
import { getPlayMode } from '../game/play-mode.ts'
import { avatar as avatarSpec } from '../look/avatar.ts'
import { hits } from '../input/keymap.ts'
import { isStrictMobileDevice } from '../render-config.ts'
import { busStops } from '../traffic/bus-stops.ts'
import { citySignalClock } from '../traffic/signals.ts'
import { isGlobalHotkeyBlocked } from '../walk/input-guard.ts'
import { createBusAnnouncer } from './announcer.ts'
import { placeBusCabinCamera } from './cabin-camera.ts'
import { createBusAuthority } from './authority.ts'
import {
  clearBusSolids,
  dropBusSolid,
  probeAheadTrafficDistance,
  setExemptBusCollision,
  syncBusSolid,
} from './collision.ts'
import { coastTo, createFollowState, followAuthority, type FollowState } from './follow.ts'
import { occupiedSeats, pickSeat, setSeatResolver } from './seats.ts'
import {
  createBusGroundPose,
  updateBusGrounding,
  type BusGroundPose,
  type BusGroundSampler,
} from './grounding.ts'
import { createBusModel } from './model.ts'
import { canAffordBusFare, chargeBusFare } from './payment.ts'
import { BusRoutePolyline } from './polyline.ts'
import routesJson from './routes-data.json' with { type: 'json' }
import {
  BUS_DWELL_PLAYER_BOARD_GRACE_SEC,
  createRouteFleet,
  currentOrNextStop,
  estimateStopEtaSec,
  type BusAgentState,
  type BusScheduleEnv,
} from './schedule.ts'
import { createBusAudio } from './sound.ts'
import {
  BUS_FARE_YUAN,
  BUS_SEATS,
  DEFAULT_BUS_SEAT_ID,
  type BakedBusDataset,
  type BakedBusRoute,
  type BakedBusStop,
  type BusLodLevel,
  type BusModelHandle,
  type BusPlatformUiState,
  type BusRidePhase,
  type BusRideUiState,
  type BusRouteId,
  type BusSeatId,
  type BusSeatSpec,
  type BusVisualState,
} from './types.ts'
import { createBusUi } from './ui.ts'

type Walker = Awaited<ReturnType<typeof import('../walk').walk>>

export interface CityBusOptions {
  scene: THREE.Scene
  camera: THREE.PerspectiveCamera
  walker: () => Walker | undefined
  sampleGround?: BusGroundSampler
  /** Wheel support for the baked-route chassis (IDOK-984): tolerates a lane baked below the deck it drives on. */
  sampleWheelGround?: BusGroundSampler
  surfaceAt?: BusScheduleEnv['surfaceAt']
  walkTo?: (
    x: number,
    z: number,
    yaw: number,
    reason: string,
    name?: string,
  ) => Promise<boolean>
  verify?: boolean
}

export interface BusUnit {
  /** 全城车队里的序号（与 lib/bus-fleet.mjs、服务端广播一致）。 */
  readonly index: number
  readonly follow: FollowState
  readonly agent: BusAgentState
  readonly route: BakedBusRoute
  /** Built (or taken back from the pool) on first use and returned when the bus goes out of sight. */
  readonly model: BusModelHandle
  readonly ground: BusGroundPose
  lod: BusLodLevel
  visible: boolean
  fareFlash: number
  prevDoorOpen: boolean
}

const DATASET = routesJson as unknown as BakedBusDataset

const MOBILE_BUS_BUDGET = isStrictMobileDevice()
const SHOW_DIST_SQ = (MOBILE_BUS_BUDGET ? 190 : 240) ** 2
const HIDE_DIST_SQ = (MOBILE_BUS_BUDGET ? 215 : 265) ** 2
const LOD0_DIST_SQ = (MOBILE_BUS_BUDGET ? 32 : 44) ** 2
const LOD1_DIST_SQ = (MOBILE_BUS_BUDGET ? 88 : 125) ** 2
/** Simulate a bus within this distance of the player; farther ones follow the timetable (well outside SHOW_DIST). */
const WAKE_DIST_SQ = 420 ** 2
const SLEEP_DIST_SQ = 500 ** 2
const PLATFORM_DETECT_RADIUS = 26
const BOARD_DOOR_RADIUS = 6.8
const BOARD_STOP_RADIUS = 9.5
const BOARDING_DUR_SEC = 1.65
/** 坐姿人物原点（脚底）在坐垫上表面以下多少。 */
const SEAT_HIP_DROP = 0.52
/** 坐姿动画的骨盆在人物原点后方约 0.33 m：原点往座位前方挪这么多，骨盆才落在坐垫中间略靠后（IDOK-853 实测）。 */
const SEAT_ROOT_FORWARD = 0.26
const ALIGHTING_DUR_SEC = 1.45

function easeSmooth(t: number): number {
  const c = t <= 0 ? 0 : t >= 1 ? 1 : t
  return c * c * (3 - 2 * c)
}

function seatById(id: BusSeatId): BusSeatSpec {
  return BUS_SEATS.find(s => s.id === id) ?? BUS_SEATS[1]
}

export function createCityBusSystem(options: CityBusOptions) {
  const { scene, camera, walker, sampleGround, walkTo, verify = false } = options
  const sampleWheelGround = options.sampleWheelGround ?? sampleGround
  const busGroup = new THREE.Group()
  busGroup.name = 'guilin-city-buses'
  scene.add(busGroup)

  const sound = createBusAudio()
  const announcer = createBusAnnouncer()
  const polylines = new Map<BusRouteId, BusRoutePolyline>()
  const fleets = new Map<BusRouteId, BusAgentState[]>()
  const units: BusUnit[] = []
  const unitByBusId = new Map<string, BusUnit>()

  const modelPool = new Map<BusRouteId, BusModelHandle[]>()
  const unitModels = new Map<BusUnit, BusModelHandle>()
  function modelOf(unit: BusUnit): BusModelHandle {
    let model = unitModels.get(unit)
    if (!model) {
      model = modelPool.get(unit.route.id)?.pop() ?? createBusModel(unit.route.code, unit.route.accent)
      model.root.visible = unit.visible
      model.setLod(unit.lod)
      busGroup.add(model.root)
      unitModels.set(unit, model)
    }
    return model
  }
  function releaseModel(unit: BusUnit) {
    const model = unitModels.get(unit)
    if (!model) return
    unitModels.delete(unit)
    model.root.removeFromParent()
    const pool = modelPool.get(unit.route.id)
    if (pool) pool.push(model)
    else modelPool.set(unit.route.id, [model])
  }

  const params = new URLSearchParams(location.search)
  const dataset = verify && params.get('busFleet') === 'empty' ? { ...DATASET, routes: [] } : DATASET
  const seededRoute = verify && params.has('perfSeed') && params.has('solo')
  const epochMs = Date.UTC(2026, 11, 4, 9)
  // Use the same timetable pose through setup, then advance at real speed during the route.
  const fleetNow = () => {
    if (!seededRoute) return worldNow()
    const start = scene.userData.perfRouteStartedAt
    return epochMs + (typeof start === 'number' ? performance.now() - start : 0)
  }
  const startEpochSec = fleetNow() / 1000
  for (const route of dataset.routes) {
    const poly = new BusRoutePolyline(route)
    polylines.set(route.id, poly)
    const fleet = createRouteFleet(poly, startEpochSec)
    fleets.set(route.id, fleet)
    for (const agent of fleet) {
      const unit: BusUnit = {
        index: units.length,
        follow: createFollowState(),
        agent,
        route,
        get model() {
          return modelOf(this)
        },
        ground: createBusGroundPose(agent.pose.y),
        lod: 2,
        visible: false,
        fareFlash: 0,
        prevDoorOpen: false,
      }
      units.push(unit)
      unitByBusId.set(agent.id, unit)
    }
  }

  // IDOK-853：车队的权威状态（联机 = 服务端，离线 = 本机同一份模拟）
  const authority = createBusAuthority(dataset, startEpochSec)
  if (authority.local.buses.length !== units.length) console.warn('bus fleet size mismatch', authority.local.buses.length, units.length)

  // 别人坐在哪辆车哪个座位：画在座位上（net-players 通过 seats.ts 查询）
  setSeatResolver((busIndex, seatIndex, position, quaternion) => {
    const unit = units[busIndex]
    const seat = BUS_SEATS[seatIndex]
    if (!unit || !seat || !unit.visible) return false
    const anchor = unit.model.anchor(seat.anchor)
    seatPoint(anchor, position)
    anchor.getWorldQuaternion(quaternion).multiply(_seatFlipQuat)
    return true
  })

  /** 坐在这个座位上时人物原点（脚底）的世界坐标。 */
  const _seatFwd = new THREE.Vector3()
  const _seatQ = new THREE.Quaternion()
  function seatPoint(anchor: THREE.Object3D, out: THREE.Vector3): THREE.Vector3 {
    anchor.getWorldPosition(out)
    _seatFwd.set(0, 0, 1).applyQuaternion(anchor.getWorldQuaternion(_seatQ))
    out.x += _seatFwd.x * SEAT_ROOT_FORWARD
    out.z += _seatFwd.z * SEAT_ROOT_FORWARD
    out.y -= SEAT_HIP_DROP
    return out
  }

  // Tour-mode fallback bus-stop shelters/signs (when traffic() is not running).
  let tourStops: ReturnType<typeof busStops> | null = null
  let tourStopsAttempted = false
  const _tourFocus = { x: 0, z: 0 }
  // 车流（?traffic=1）自带一套 'G2 bus stops' 时不再叠站牌。按名查要整树遍历，所以 1s 复查一次、跳过自家同名网格
  // （原 getObjectByName('G2 bus stop') 名字对不上、永远 false，还每帧整树遍历一遍场景）
  let mainStopsProbe = 0
  let mainStopsPresent = false
  function probeMainStops(): boolean {
    let found = false
    scene.traverseVisible(o => {
      if (!found && o.name === 'G2 bus stops' && o !== tourStops?.mesh) found = true
    })
    return found
  }

  function syncTourStops(dt: number, focusX: number, focusZ: number) {
    const isSolo = getPlayMode() === 'solo'
    if (!isSolo && (mainStopsProbe -= dt) <= 0) {
      mainStopsProbe = 1
      mainStopsPresent = probeMainStops()
    }
    if (isSolo || mainStopsPresent) {
      if (tourStops) {
        tourStops.mesh.visible = false
        tourStops.faces.visible = false
      }
      return
    }
    if (!tourStops && !tourStopsAttempted && sampleGround) {
      tourStopsAttempted = true
      try {
        tourStops = busStops(scene, (x, z, y) => sampleGround(x, z, y ?? 153))
      } catch (err) {
        console.warn('Bus tour stops unavailable', err)
      }
    }
    if (tourStops) {
      tourStops.mesh.visible = true
      tourStops.faces.visible = true
      _tourFocus.x = focusX
      _tourFocus.z = focusZ
      tourStops.update(dt, _tourFocus)
    }
  }

  // --- Ride state machine ---
  let phase: BusRidePhase = 'idle'
  let rideClock = 0
  let activeUnit: BusUnit | null = null
  let activeSeatId: BusSeatId = DEFAULT_BUS_SEAT_ID
  let firstPerson = true
  let savedCamNear: number | undefined
  let boardSeq = 0
  const boardSession = Date.now().toString(36)
  let fareNotice = ''
  let fareNoticeTimer = 0
  let exemptReleaseTimer = 0
  let lastAlightBusId: string | null = null
  let rideLastNextStop = -1
  let rideLastArriveStop = -1
  let rideDepartedStop = -1
  let rideStopsRidden = 0
  let verifyYawOverride: number | undefined
  let verifyPitchOverride: number | undefined

  // Reusable scratch objects (zero per-frame heap allocations)
  const _fromPos = new THREE.Vector3()
  const _entryPos = new THREE.Vector3()
  const _insidePos = new THREE.Vector3()
  const _seatPos = new THREE.Vector3()
  const _rearInPos = new THREE.Vector3()
  const _exitPos = new THREE.Vector3()
  const _actorPos = new THREE.Vector3()
  const _lookAhead = new THREE.Vector3()
  const _camTarget = new THREE.Vector3()
  const _camOffset = new THREE.Vector3()
  const _actorQuat = new THREE.Quaternion()
  const _seatQuat = new THREE.Quaternion()
  const _frontDoorWorld = new THREE.Vector3()
  // IDOK-853：人物模型的「正前方」与座位锚点相反（直升机座位同样转 π，见 helicopter/seat-frame.ts）；
  // 以前转 0°，乘客背对车头、屁股悬在坐垫前沿外，看起来像站在过道里
  const _seatFlipQuat = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI + avatarSpec.yaw)

  const _visualState: BusVisualState = {
    dt: 0,
    speed: 0,
    steer: 0,
    wheelSpin: 0,
    frontDoorOpen: 0,
    rearDoorOpen: 0,
    brakeLight: false,
    turnSignal: 0,
    bellActive: false,
    currentStopName: '',
    nextStopName: '',
    approaching: false,
    arriving: false,
    routeCode: '2路',
    routeSubtitle: '',
    accent: 'jade',
    fareFlash: 0,
    playerAboard: false,
  }

  const _platformUi: BusPlatformUiState = {
    visible: false,
    stopName: '',
    landmark: '',
    routeCode: '2路',
    accent: 'jade',
    etaSec: 0,
    canBoard: false,
    insufficientFunds: false,
    fareYuan: BUS_FARE_YUAN,
    freeTourMode: false,
    altRouteCode: undefined,
    altEtaSec: undefined,
  }

  const _rideUi: BusRideUiState = {
    active: false,
    phase: 'idle',
    routeCode: '2路',
    accent: 'jade',
    currentStopName: '',
    nextStopName: '',
    nextLandmark: '',
    doorsOpen: false,
    approaching: false,
    bellRung: false,
    firstPerson: true,
    seatId: DEFAULT_BUS_SEAT_ID,
    seatLabel: seatById(DEFAULT_BUS_SEAT_ID).label,
    fareNotice: '',
  }

  // Boardable candidate cached each tick
  let boardCandidate: { unit: BusUnit; stop: BakedBusStop } | null = null

  function setPhase(next: BusRidePhase) {
    phase = next
    rideClock = 0
    if (next === 'idle') {
      delete document.body.dataset.bus
      delete document.body.dataset.busRoute
      delete document.body.dataset.busSeat
    } else {
      document.body.dataset.bus = next
      // IDOK-771：联机位置包带上线路号，服务端按这条线路核实乘车位移（不再被当成无票直升机乘客拉回上车点）
      if (activeUnit) document.body.dataset.busRoute = activeUnit.route.id
      syncSeatTag()
    }
  }

  /** IDOK-853：位置包里的 bu = 车序号.座位号.阶段，服务端据此让车等人上下车，旁人据此把我画在座位上。 */
  function syncSeatTag() {
    if (!activeUnit || phase === 'idle') return
    const seat = Math.max(0, BUS_SEATS.findIndex(s => s.id === activeSeatId))
    document.body.dataset.busSeat = `${activeUnit.index}.${seat}.${phase === 'boarding' ? 'b' : phase === 'alighting' ? 'a' : 's'}`
  }

  /** 两个人挑到同一个座位：后坐下的人换到别的空座。 */
  let seatSince = 0
  let seatCheck = 0
  function resolveSeatConflict(dt: number) {
    if (!activeUnit || phase === 'idle' || (seatCheck -= dt) > 0) return
    seatCheck = 0.5
    const mine = BUS_SEATS.findIndex(s => s.id === activeSeatId)
    const other = occupiedSeats(activeUnit.index).get(mine)
    if (other !== undefined && other <= seatSince) {
      activeSeatId = BUS_SEATS[pickSeat(activeUnit.index, Math.random, mine)].id
      seatSince = performance.now()
      syncSeatTag()
    }
  }

  function restoreCamNear() {
    if (savedCamNear !== undefined) {
      camera.near = savedCamNear
      savedCamNear = undefined
      camera.updateProjectionMatrix()
    }
  }

  function isPlayerFreeToBoard(player: Walker | undefined): player is Walker {
    if (!player || !player.active) return false
    if (!player.heli.available()) return false
    if (document.body.dataset.helicopter || document.body.dataset.bus) return false
    return true
  }

  function hasHigherPriorityInteract(player: Walker): boolean {
    const decision = player.shop.getInteractDecision?.()
    if (!decision) return false
    // Priorities 1..4 are locked/aboard/pickup/duty/shop — never steal F from them.
    return decision.action !== 'none' && decision.priority >= 1 && decision.priority <= 4
  }

  function attemptBoard(forcedUnit?: BusUnit): boolean {
    const player = walker()
    if (phase !== 'idle' || !isPlayerFreeToBoard(player)) return false
    const unit = forcedUnit ?? boardCandidate?.unit
    if (!unit) return false
    const { agent } = unit
    if (agent.atStopIndex < 0 || agent.frontDoorOpen < 0.45) return false

    const freeTourMode = getPlayMode() === 'tour'
    const stop = unit.route.stops[agent.atStopIndex]

    if (!canAffordBusFare(BUS_FARE_YUAN, freeTourMode)) {
      window.dispatchEvent(
        new CustomEvent('walk:toast', {
          detail: { text: `余额不足，乘坐 ${unit.route.code} 需 ¥${BUS_FARE_YUAN}`, ms: 2600 },
        }),
      )
      return false
    }

    sound.unlock()
    boardSeq++
    // 带会话戳：boardSeq 每次刷新页面从 0 起，账本环又是持久化的，旧键会被当成重放 → 白坐一趟还显示「刷卡 ¥2」
    const idempotencyKey = `bus-board-${boardSession}-${agent.id}-${stop.stopId}-${boardSeq}`
    const fareRes = chargeBusFare(
      { routeId: agent.routeId, stopId: stop.stopId, fareYuan: BUS_FARE_YUAN, idempotencyKey },
      { freeTourMode },
    )
    if (!fareRes.ok) {
      window.dispatchEvent(
        new CustomEvent('walk:toast', {
          detail: {
            text:
              fareRes.code === 'INSUFFICIENT_FUNDS'
                ? `余额不足，乘坐 ${unit.route.code} 需 ¥${BUS_FARE_YUAN}`
                : '扣费未能完成，请稍后再试',
            ms: 2600,
          },
        }),
      )
      return false
    }

    // Hold doors open cleanly while player walks in（关门途中刷卡：门回弹重开，closing 段不读 dwellRemaining）
    if (agent.doorPhase === 'closing') agent.doorPhase = 'opening'
    agent.dwellRemaining = Math.max(agent.dwellRemaining, BUS_DWELL_PLAYER_BOARD_GRACE_SEC)
    agent.playerAboard = true
    agent.bellRung = false
    activeUnit = unit
    // IDOK-853：在空座里随机挑（多人同车不再全挤在同一个默认座位）
    activeSeatId = BUS_SEATS[pickSeat(unit.index)].id ?? DEFAULT_BUS_SEAT_ID
    seatSince = performance.now()
    firstPerson = true
    unit.fareFlash = 1.0
    fareNotice = freeTourMode ? '漫游免票 · 刷卡成功' : `刷卡 ¥${BUS_FARE_YUAN} · 余额 ¥${fareRes.balanceAfter}`
    fareNoticeTimer = 3.2
    lastAlightBusId = null
    exemptReleaseTimer = 0
    setExemptBusCollision(agent.id)

    _fromPos.copy(player.heli.figure.position)
    player.passenger.board('bus')
    // Reset neutral look toward window
    player.heli.resetView?.(0, 0.34)
    setPhase('boarding')
    rideLastNextStop = -1
    rideLastArriveStop = agent.atStopIndex
    rideDepartedStop = agent.atStopIndex
    rideStopsRidden = 0
    sound.playFareBeep()
    announcer.announceBoard(agent.routeId)
    return true
  }

  function cycleSeat(delta: -1 | 1): boolean {
    if (phase !== 'seated' || !activeUnit) return false
    const idx = BUS_SEATS.findIndex(s => s.id === activeSeatId)
    // 跳过别人坐着的座位
    const taken = occupiedSeats(activeUnit.index)
    let nextIdx = idx
    for (let k = 1; k <= BUS_SEATS.length; k++) {
      const cand = (idx + delta * k + BUS_SEATS.length * k) % BUS_SEATS.length
      if (!taken.has(cand)) { nextIdx = cand; break }
    }
    activeSeatId = BUS_SEATS[nextIdx].id
    seatSince = performance.now()
    syncSeatTag()
    walker()?.heli.resetView?.(0, 0.34)
    return true
  }

  function selectSeat(seatId: BusSeatId): boolean {
    if (phase !== 'seated' || !activeUnit) return false
    if (!BUS_SEATS.some(s => s.id === seatId)) return false
    activeSeatId = seatId
    seatSince = performance.now()
    syncSeatTag()
    walker()?.heli.resetView?.(0, 0.34)
    return true
  }

  function toggleView(): boolean {
    if (phase !== 'seated' || !activeUnit) return false
    firstPerson = !firstPerson
    if (!firstPerson) restoreCamNear()
    return true
  }

  function triggerBellOrAlight(): boolean {
    if (phase !== 'seated' || !activeUnit) return false
    const { agent } = activeUnit
    const doorsOpen = agent.atStopIndex >= 0 && agent.rearDoorOpen > 0.45
    if (doorsOpen) {
      // 后门关到一半才按下车：门回弹重开，不然车照常起步、人从开走的车门被放到路上
      if (agent.doorPhase === 'closing') agent.doorPhase = 'opening'
      agent.dwellRemaining = Math.max(agent.dwellRemaining, 3.6)
      restoreCamNear()
      setPhase('alighting')
      return true
    }
    if (!agent.bellRung) {
      agent.bellRung = true
      sound.playBell()
    }
    return true
  }

  function finishAlighting() {
    const player = walker()
    const unit = activeUnit
    if (unit) {
      unit.agent.playerAboard = false
      unit.agent.bellRung = false
      lastAlightBusId = unit.agent.id
      exemptReleaseTimer = 1.6
      unit.model.anchor('door_rear_exit').getWorldPosition(_exitPos)
    }
    restoreCamNear()
    announcer.stop()
    rideLastNextStop = -1
    rideLastArriveStop = -1
    rideDepartedStop = -1
    rideStopsRidden = 0
    activeUnit = null
    firstPerson = true
    fareNotice = ''
    fareNoticeTimer = 0
    setPhase('idle')
    if (player && unit) {
      // Fall back safely to baked curbside exit coordinates if world position is missing
      const groundY = sampleGround?.(_exitPos.x, _exitPos.z, _exitPos.y) ?? _exitPos.y
      _exitPos.y = groundY
      player.passenger.alight('bus', _exitPos)
    }
  }

  /** 步行者离场（切 tour↔solo / 回标题）时直接清掉乘车态，不走下车动画；人物交给 walker.leave() 复位。 */
  function abortRide() {
    if (phase === 'idle') return
    if (activeUnit) {
      activeUnit.agent.playerAboard = false
      activeUnit.agent.bellRung = false
    }
    setExemptBusCollision(null)
    lastAlightBusId = null
    exemptReleaseTimer = 0
    restoreCamNear()
    announcer.stop()
    rideLastNextStop = -1
    rideLastArriveStop = -1
    rideDepartedStop = -1
    rideStopsRidden = 0
    activeUnit = null
    firstPerson = true
    fareNotice = ''
    fareNoticeTimer = 0
    setPhase('idle')
    _rideUi.active = false
    ui.updateRide(_rideUi)
  }

  const ui = createBusUi({
    onBoard: () => {
      attemptBoard()
    },
    onPrevSeat: () => {
      cycleSeat(-1)
    },
    onNextSeat: () => {
      cycleSeat(1)
    },
    onToggleView: () => {
      toggleView()
    },
    onBellOrAlight: () => {
      triggerBellOrAlight()
    },
  })

  // Global keyboard handler (capture phase, mirrors helicopter pattern and respects interact-arbiter priority)
  const onKeyDown = (event: KeyboardEvent) => {
    if (isGlobalHotkeyBlocked(event.target, { allowPhoto: true }) || event.repeat) return
    if (phase !== 'idle') {
      // 上 / 下车动画期间 toggleView / triggerBellOrAlight 返回 false，也必须吞掉 V / F（同直升机）：
      // 否则漏给 interact-arbiter 去开旁边的店、骑路边的车，或切步行视角
      if (hits(event.code, 'view')) {
        toggleView()
        event.stopImmediatePropagation()
        event.preventDefault()
        return
      }
      if (hits(event.code, 'interact')) {
        triggerBellOrAlight()
        event.stopImmediatePropagation()
        event.preventDefault()
        return
      }
      if (phase === 'seated') {
        if (event.code === 'KeyA' || event.code === 'ArrowLeft') {
          cycleSeat(-1)
          event.stopImmediatePropagation()
          event.preventDefault()
          return
        }
        if (event.code === 'KeyD' || event.code === 'ArrowRight') {
          cycleSeat(1)
          event.stopImmediatePropagation()
          event.preventDefault()
          return
        }
      }
      return
    }

    // Idle on foot: board if near an open front door and no higher-priority interaction owns F.
    if (boardCandidate && hits(event.code, 'interact')) {
      const player = walker()
      if (player && isPlayerFreeToBoard(player) && !hasHigherPriorityInteract(player)) {
        if (attemptBoard()) {
          event.stopImmediatePropagation()
          event.preventDefault()
        }
      }
    }
  }
  window.addEventListener('keydown', onKeyDown, true)

  /** IDOK-853：推进权威车队（离线时本机跑；联机时只收服务端的），再让每辆画出来的车跟上去。 */
  const _localPlayers: { x: number; z: number }[] = []
  let lastFleetMs = seededRoute ? fleetNow() : performance.now()
  const _probeAhead = (agent: BusAgentState) => probeAheadTrafficDistance(agent.id, agent.pose, agent)
  function stepFleet(epochSec: number, focusX: number, focusZ: number, player: Walker | undefined) {
    // 车队按真实时间走，不用封顶 0.1 s 的帧时长：低帧率时画出来的车也要赶得上停站
    const realMs = seededRoute ? fleetNow() : performance.now()
    const dt = Math.min(2, Math.max(0, (realMs - lastFleetMs) / 1000))
    lastFleetMs = realMs
    const nowMs = fleetNow()
    const online = authority.online
    // 联机时红绿灯时钟对齐全服时间：服务端的车按这个钟停红灯，本机看到的灯也必须是同一个颜色
    if (online && !verify && getPlayMode() !== 'tour') citySignalClock.now = epochSec
    _localPlayers.length = 0
    if (!online && phase === 'idle' && player?.active) _localPlayers.push({ x: player.position.x, z: player.position.z })
    const activeIndex = activeUnit ? activeUnit.index : -1
    authority.step(dt, epochSec, {
      signalTime: citySignalClock.now,
      players: _localPlayers,
      // 正在上下车 / 站在开着的前门旁：车多等一会儿（服务端同样按乘客位置包里的阶段等人）
      hold: bus => (bus.index === activeIndex && (phase === 'boarding' || phase === 'alighting')) || boardCandidate?.unit.index === bus.index,
      riders: bus => (bus.index === activeIndex ? 1 : 0),
      watched: bus => Math.abs(bus.x - focusX) < 700 && Math.abs(bus.z - focusZ) < 700,
    })
    const ahead = getPlayMode() === 'tour' ? undefined : _probeAhead
    for (let i = 0; i < units.length; i++) {
      const u = units[i]
      const agent = u.agent
      const a = authority.get(u.index)
      const isActive = u === activeUnit
      const dSq = (agent.pose.x - focusX) ** 2 + (agent.pose.z - focusZ) ** 2
      const awake = isActive || dSq <= (agent.coasting ? WAKE_DIST_SQ : SLEEP_DIST_SQ)
      if (!a || !awake) {
        const sNow = authority.sAt(u.index, nowMs)
        coastTo(agent, sNow, a?.next ?? agent.polyline.nextStopIndex(sNow, 0.5))
        continue
      }
      followAuthority(agent, a, dt, nowMs, u.follow, ahead)
    }
  }

  function stepModelsAndAudio(dt: number, focusX: number, focusZ: number) {
    let nearestMotorDist = Infinity
    let nearestMotorSpeed = 0

    for (let i = 0; i < units.length; i++) {
      const u = units[i]
      const { agent, route, ground } = u
      if (agent.coasting) {
        if (u.visible) {
          u.visible = false
          releaseModel(u)
        }
        dropBusSolid(agent.id)
        continue
      }
      const dx = agent.pose.x - focusX
      const dz = agent.pose.z - focusZ
      const distSq = dx * dx + dz * dz
      const isActive = u === activeUnit

      // Visibility hysteresis
      if (!u.visible && (isActive || distSq <= SHOW_DIST_SQ)) {
        u.visible = true
        u.model.root.visible = true
      } else if (u.visible && !isActive && distSq > HIDE_DIST_SQ) {
        u.visible = false
        releaseModel(u)
      }

      // Grounding: full 4-wheel sampler for near/active buses, baked fallback afar
      const near = isActive || distSq <= LOD1_DIST_SQ
      updateBusGrounding(
        agent.pose.x,
        agent.pose.z,
        agent.pose.yaw,
        agent.pose.y,
        dt,
        near,
        near ? sampleWheelGround : undefined,
        ground,
      )

      // Update collision solid (keeps stationary buses registered in curbside & protects walking players)
      syncBusSolid(agent, ground.y)

      if (!u.visible) continue

      const model = u.model
      const nextLod: BusLodLevel = isActive || distSq <= LOD0_DIST_SQ ? 0 : distSq <= LOD1_DIST_SQ ? 1 : 2
      if (nextLod !== u.lod) {
        u.lod = nextLod
        model.setLod(nextLod)
      }

      model.root.position.set(agent.pose.x, ground.y, agent.pose.z)
      model.root.rotation.set(ground.pitch, agent.pose.yaw, ground.roll, 'YXZ')
      model.root.updateMatrixWorld(false)

      // Door audio trigger for nearby/active buses
      const doorsNowOpen = agent.doorPhase === 'opening' || agent.doorPhase === 'open'
      if (doorsNowOpen !== u.prevDoorOpen) {
        u.prevDoorOpen = doorsNowOpen
        if (isActive || distSq < 28 * 28) {
          sound.playDoorHiss(doorsNowOpen)
        }
      }

      // Cabin PA voice announcements for active rider (welcome + Guilin PSA + next-stop + arrival)
      if (isActive && phase === 'seated') {
        if (agent.atStopIndex >= 0) {
          if (rideLastArriveStop !== agent.atStopIndex) {
            const curStop = route.stops[agent.atStopIndex]
            rideLastArriveStop = agent.atStopIndex
            if (!announcer.announceArrival(curStop.name)) {
              sound.playStopChime()
            }
          }
        } else {
          const upcoming = route.stops[agent.nextStopIndex]
          const distRem = agent.polyline.forwardDist(agent.s, upcoming.s)
          const departedIdx = agent.lastDepartedStopIndex >= 0 ? agent.lastDepartedStopIndex : rideDepartedStop
          const departedDist =
            departedIdx >= 0 ? agent.polyline.forwardDist(route.stops[departedIdx].s, agent.s) : 999

          if (departedIdx >= 0 && departedIdx !== rideDepartedStop) {
            rideDepartedStop = departedIdx
            rideStopsRidden++
          }

          if (departedDist > 18 && distRem > 75 && rideLastNextStop !== agent.nextStopIndex) {
            rideLastNextStop = agent.nextStopIndex
            announcer.announceNextStop(upcoming.name)
            if (rideStopsRidden >= 2 && rideStopsRidden % 2 === 0) {
              announcer.announcePsa()
            }
          } else if (distRem < 52 && rideLastArriveStop !== agent.nextStopIndex) {
            rideLastArriveStop = agent.nextStopIndex
            if (!announcer.announceArrival(upcoming.name)) {
              sound.playStopChime()
            }
          }
        }
      }

      if (u.fareFlash > 0) {
        u.fareFlash = Math.max(0, u.fareFlash - dt * 1.4)
      }

      const curStop = currentOrNextStop(agent)
      const nextStop = route.stops[agent.nextStopIndex]
      const distToNext = agent.atStopIndex >= 0 ? 0 : agent.polyline.forwardDist(agent.s, nextStop.s)

      _visualState.dt = dt
      _visualState.speed = agent.speed
      _visualState.steer = agent.steer
      _visualState.wheelSpin = agent.wheelSpin
      _visualState.frontDoorOpen = agent.frontDoorOpen
      _visualState.rearDoorOpen = agent.rearDoorOpen
      _visualState.brakeLight = agent.brakeLight
      _visualState.turnSignal = agent.turnSignal
      _visualState.bellActive = agent.bellRung
      _visualState.currentStopName = curStop.name
      _visualState.nextStopName = nextStop.name
      _visualState.approaching = agent.atStopIndex < 0 && distToNext < 90
      _visualState.arriving = agent.atStopIndex >= 0
      _visualState.routeCode = route.code
      _visualState.routeSubtitle = route.subtitle
      _visualState.accent = route.accent
      _visualState.fareFlash = u.fareFlash
      _visualState.playerAboard = isActive && phase === 'seated' && firstPerson

      model.animate(_visualState)

      if (!isActive) {
        const d = Math.sqrt(distSq)
        if (d < nearestMotorDist) {
          nearestMotorDist = d
          nearestMotorSpeed = agent.speed
        }
      }
    }

    if (activeUnit) {
      sound.updateMotor(activeUnit.agent.speed, 0, firstPerson, true)
    } else {
      sound.updateMotor(nearestMotorSpeed, nearestMotorDist, false, nearestMotorDist < 38)
    }
  }

  function updatePlatformUi(player: Walker | undefined) {
    boardCandidate = null
    if (phase !== 'idle' || !isPlayerFreeToBoard(player) || hasHigherPriorityInteract(player)) {
      _platformUi.visible = false
      ui.updatePlatform(_platformUi)
      return
    }

    const px = player.position.x
    const pz = player.position.z

    // 1. Check if player is right beside any dwelling bus with open front door
    let bestBoard: { unit: BusUnit; stop: BakedBusStop; dist: number } | null = null
    for (let i = 0; i < units.length; i++) {
      const u = units[i]
      if (!u.visible || u.agent.atStopIndex < 0 || u.agent.frontDoorOpen < 0.45) continue
      const stop = u.route.stops[u.agent.atStopIndex]
      u.model.anchor('door_front_entry').getWorldPosition(_frontDoorWorld)
      const dDoor = Math.hypot(_frontDoorWorld.x - px, _frontDoorWorld.z - pz)
      const dPole = Math.hypot(stop.poleX - px, stop.poleZ - pz)
      if (dDoor <= BOARD_DOOR_RADIUS || dPole <= BOARD_STOP_RADIUS) {
        const score = Math.min(dDoor, dPole)
        if (!bestBoard || score < bestBoard.dist) {
          bestBoard = { unit: u, stop, dist: score }
        }
      }
    }

    const freeTourMode = getPlayMode() === 'tour'
    const insufficient = !canAffordBusFare(BUS_FARE_YUAN, freeTourMode)

    if (bestBoard) {
      boardCandidate = { unit: bestBoard.unit, stop: bestBoard.stop }
      _platformUi.visible = true
      _platformUi.stopName = bestBoard.stop.name
      _platformUi.landmark = bestBoard.stop.landmark
      _platformUi.routeCode = bestBoard.unit.route.code
      _platformUi.accent = bestBoard.unit.route.accent
      _platformUi.etaSec = 0
      _platformUi.canBoard = true
      _platformUi.insufficientFunds = insufficient
      _platformUi.fareYuan = BUS_FARE_YUAN
      _platformUi.freeTourMode = freeTourMode
      _platformUi.altRouteCode = undefined
      _platformUi.altEtaSec = undefined
      ui.updatePlatform(_platformUi)
      return
    }

    // 2. Otherwise check if player is waiting near any bus stop served by our routes
    let primaryStop: {
      route: BakedBusRoute
      stop: BakedBusStop
      etaSec: number
      dist: number
    } | null = null
    let altInfo: { code: string; etaSec: number } | undefined

    for (const route of dataset.routes) {
      const poly = polylines.get(route.id)!
      const found = poly.nearestStop(px, pz, PLATFORM_DETECT_RADIUS)
      if (!found) continue
      const fleet = fleets.get(route.id)!
      const est = estimateStopEtaSec(fleet, found.stop.index)
      if (!primaryStop || est.etaSec < primaryStop.etaSec) {
        if (primaryStop && primaryStop.route.id !== route.id) {
          altInfo = { code: primaryStop.route.code, etaSec: primaryStop.etaSec }
        }
        primaryStop = { route, stop: found.stop, etaSec: est.etaSec, dist: found.dist }
      } else if (primaryStop.route.id !== route.id) {
        altInfo = { code: route.code, etaSec: est.etaSec }
      }
    }

    if (primaryStop) {
      _platformUi.visible = true
      _platformUi.stopName = primaryStop.stop.name
      _platformUi.landmark = primaryStop.stop.landmark
      _platformUi.routeCode = primaryStop.route.code
      _platformUi.accent = primaryStop.route.accent
      _platformUi.etaSec = primaryStop.etaSec
      _platformUi.canBoard = false
      _platformUi.insufficientFunds = insufficient
      _platformUi.fareYuan = BUS_FARE_YUAN
      _platformUi.freeTourMode = freeTourMode
      _platformUi.altRouteCode = altInfo?.code
      _platformUi.altEtaSec = altInfo?.etaSec
      ui.updatePlatform(_platformUi)
    } else {
      _platformUi.visible = false
      ui.updatePlatform(_platformUi)
    }
  }

  function stepRideCameraAndPose(dt: number, player: Walker | undefined) {
    if (phase === 'idle' || !activeUnit || !player) {
      _rideUi.active = false
      ui.updateRide(_rideUi)
      return
    }

    const u = activeUnit
    const { agent, route, model } = u
    const seatSpec = seatById(activeSeatId)
    const seatAnchor = model.anchor(seatSpec.anchor)

    // Keep passenger oriented forward (+Z) inside bus
    seatAnchor.getWorldQuaternion(_seatQuat)
    _actorQuat.copy(_seatQuat).multiply(_seatFlipQuat)

    rideClock += dt
    if (fareNoticeTimer > 0) {
      fareNoticeTimer = Math.max(0, fareNoticeTimer - dt)
      if (fareNoticeTimer === 0) fareNotice = ''
    }

    // Hold doors gently if player is boarding/alighting or rang bell & arrived
    if (phase === 'boarding' || phase === 'alighting') {
      if (agent.atStopIndex >= 0 && agent.doorPhase === 'open') {
        agent.dwellRemaining = Math.max(agent.dwellRemaining, 2.2)
      }
    } else if (phase === 'seated' && agent.atStopIndex >= 0 && agent.bellRung && agent.doorPhase === 'open') {
      // Extra comfortable alighting window when passenger requested this stop
      agent.dwellRemaining = Math.max(agent.dwellRemaining, 5.5)
      agent.bellRung = false
    }

    let clip: 'walk' | 'sit' = 'sit'
    let hideAvatar = false

    if (phase === 'boarding') {
      const f = Math.min(1, rideClock / BOARDING_DUR_SEC)
      model.anchor('door_front_entry').getWorldPosition(_entryPos)
      model.anchor('door_front_inside').getWorldPosition(_insidePos)
      seatPoint(seatAnchor, _seatPos)

      if (f < 0.35) {
        _actorPos.lerpVectors(_fromPos, _entryPos, easeSmooth(f / 0.35))
        clip = 'walk'
      } else if (f < 0.65) {
        _actorPos.lerpVectors(_entryPos, _insidePos, easeSmooth((f - 0.35) / 0.3))
        clip = 'walk'
      } else {
        _actorPos.lerpVectors(_insidePos, _seatPos, easeSmooth((f - 0.65) / 0.35))
        clip = f > 0.88 ? 'sit' : 'walk'
      }
      player.passenger.pose('bus', _actorPos, agent.pose.yaw, clip, dt, false, clip === 'sit' ? _actorQuat : undefined)
      if (f >= 1) {
        setPhase('seated')
      }
    } else if (phase === 'seated') {
      seatPoint(seatAnchor, _seatPos)
      _actorPos.copy(_seatPos)
      hideAvatar = firstPerson
      player.passenger.pose('bus', _actorPos, agent.pose.yaw, 'sit', dt, hideAvatar, _actorQuat)
    } else if (phase === 'alighting') {
      const f = Math.min(1, rideClock / ALIGHTING_DUR_SEC)
      seatPoint(seatAnchor, _seatPos)
      model.anchor('door_rear_inside').getWorldPosition(_rearInPos)
      model.anchor('door_rear_exit').getWorldPosition(_exitPos)
      const groundY = sampleGround?.(_exitPos.x, _exitPos.z, _exitPos.y) ?? _exitPos.y
      _exitPos.y = groundY

      if (f < 0.45) {
        _actorPos.lerpVectors(_seatPos, _rearInPos, easeSmooth(f / 0.45))
      } else {
        _actorPos.lerpVectors(_rearInPos, _exitPos, easeSmooth((f - 0.45) / 0.55))
      }
      clip = 'walk'
      player.passenger.pose('bus', _actorPos, agent.pose.yaw - Math.PI * 0.5, clip, dt, false)
      if (f >= 1) {
        finishAlighting()
        _rideUi.active = false
        ui.updateRide(_rideUi)
        return
      }
    }

    // Update streaming look-ahead so scenery ahead along route loads smoothly before bus arrives
    _lookAhead.set(
      agent.pose.x + agent.pose.ux * 26,
      u.ground.y + 2,
      agent.pose.z + agent.pose.uz * 26,
    )

    // Place camera (respect photo mode!)
    if (document.body.dataset.photo !== 'on') {
      const view = player.heli.view()
      const yaw = verifyYawOverride ?? view.yaw
      const pitch = verifyPitchOverride ?? view.pitch

      if (phase === 'seated' && firstPerson) {
        if (savedCamNear === undefined) {
          savedCamNear = camera.near
          camera.near = Math.min(camera.near, 0.04)
          camera.updateProjectionMatrix()
        }
        placeBusCabinCamera(
          camera,
          seatAnchor,
          seatSpec.side,
          yaw,
          pitch,
          model.root.quaternion,
          seatSpec.windowYawBias,
          seatSpec.windowPitchBias ?? 0,
        )
      } else {
        restoreCamNear()
        _camTarget.copy(phase === 'seated' ? model.root.position : _actorPos)
        _camTarget.y += phase === 'seated' ? 2.1 : 1.15
        const radius = phase === 'seated' ? 11.5 + view.arm * 0.6 : 4.2
        const followYaw = phase === 'seated' ? agent.pose.yaw + Math.PI + yaw : yaw
        const followPitch = THREE.MathUtils.clamp(pitch, 0.05, 0.95)
        _camOffset
          .set(
            Math.sin(followYaw) * Math.cos(followPitch),
            Math.sin(followPitch),
            Math.cos(followYaw) * Math.cos(followPitch),
          )
          .multiplyScalar(radius)
        camera.position.copy(_camTarget).add(_camOffset)
        camera.lookAt(_camTarget)
      }
    }

    // Sync compact riding HUD
    const curStop = currentOrNextStop(agent)
    const nextStop = route.stops[agent.nextStopIndex]
    const distToNext = agent.atStopIndex >= 0 ? 0 : agent.polyline.forwardDist(agent.s, nextStop.s)

    _rideUi.active = true
    _rideUi.phase = phase
    _rideUi.routeCode = route.code
    _rideUi.accent = route.accent
    _rideUi.currentStopName = curStop.name
    _rideUi.nextStopName = nextStop.name
    _rideUi.nextLandmark = nextStop.landmark
    _rideUi.doorsOpen = agent.atStopIndex >= 0 && agent.rearDoorOpen > 0.45
    _rideUi.approaching = agent.atStopIndex < 0 && distToNext < 90
    _rideUi.bellRung = agent.bellRung
    _rideUi.firstPerson = firstPerson
    _rideUi.seatId = activeSeatId
    _rideUi.seatLabel = seatSpec.label
    _rideUi.fareNotice = fareNotice
    ui.updateRide(_rideUi)
  }

  function tick(dt: number) {
    const safeDt = dt > 0 ? Math.min(0.1, dt) : 0
    const epochSec = fleetNow() / 1000

    // Release post-alighting collision grace window cleanly
    if (exemptReleaseTimer > 0) {
      exemptReleaseTimer -= safeDt
      if (exemptReleaseTimer <= 0 && phase === 'idle' && lastAlightBusId) {
        setExemptBusCollision(null)
        lastAlightBusId = null
      }
    }

    const player = walker()
    // 兜底：乘车中步行者被别的路径 leave 掉，不能留着 data-bus / active 把传送、切模式全锁死
    if (phase !== 'idle' && !player?.active) abortRide()
    const focusX = activeUnit
      ? activeUnit.agent.pose.x
      : player?.active
        ? player.position.x
        : camera.position.x
    const focusZ = activeUnit
      ? activeUnit.agent.pose.z
      : player?.active
        ? player.position.z
        : camera.position.z

    stepFleet(epochSec, focusX, focusZ, player)
    resolveSeatConflict(safeDt)

    syncTourStops(safeDt, focusX, focusZ)
    stepModelsAndAudio(safeDt, focusX, focusZ)
    updatePlatformUi(player)
    stepRideCameraAndPose(safeDt, player)
  }

  function dispose() {
    window.removeEventListener('keydown', onKeyDown, true)
    authority.dispose()
    setSeatResolver(null)
    restoreCamNear()
    clearBusSolids()
    announcer.dispose()
    sound.dispose()
    ui.dispose()
    for (const model of unitModels.values()) model.dispose()
    for (const pool of modelPool.values()) for (const model of pool) model.dispose()
    busGroup.removeFromParent()
    delete document.body.dataset.bus
    delete document.body.dataset.busRoute
  }

  /** verify 用：把本机权威车队里的这辆车直接摆到某站（停站开门，或站前 leadM 米驶来）；联机时服务端说了算，不生效。 */
  function forceAuthority(unit: BusUnit, stopIndex: number, leadM: number) {
    const lb = authority.local.buses[unit.index]
    const stop = unit.route.stops[stopIndex]
    if (!lb || !stop) return
    if (leadM <= 0.1) {
      Object.assign(lb, { s: stop.s, v: 0, mode: 'dwell', stop: stopIndex, next: stopIndex, doorPhase: 'open', door: 1, dwellLeft: 14, holdUsed: 0 })
    } else {
      Object.assign(lb, { s: unit.agent.polyline.wrap(stop.s - leadM), v: Math.min(unit.route.cruiseSpeedMs, Math.sqrt(2 * 1.4 * leadM)), mode: 'run', stop: -1, next: stopIndex, doorPhase: 'closed', door: 0, ghostM: 0, waitSec: 0 })
    }
    authority.local.moveTo(lb, lb.s)
    unit.agent.coasting = true
  }

  // --- Verification & debug probe (verify / DEV only) ---
  function getProbe() {
    return {
      snapshot() {
        return {
          phase,
          activeBusId: activeUnit?.agent.id ?? null,
          authority: authority.online ? 'server' : 'local',
          seatTag: document.body.dataset.busSeat ?? null,
          routeCode: activeUnit?.route.code ?? null,
          seatId: activeSeatId,
          firstPerson,
          bellRung: activeUnit?.agent.bellRung ?? false,
          doorsOpen: Boolean(activeUnit && activeUnit.agent.atStopIndex >= 0 && activeUnit.agent.rearDoorOpen > 0.45),
          busSpeed: activeUnit ? +activeUnit.agent.speed.toFixed(2) : 0,
          boardCandidate: boardCandidate
            ? { busId: boardCandidate.unit.agent.id, routeCode: boardCandidate.unit.route.code, stop: boardCandidate.stop.name }
            : null,
          platformUi: { ..._platformUi },
          rideUi: { ..._rideUi },
          announcement: announcer.getSnapshot(),
          buses: units.map(u => ({
            id: u.agent.id,
            route: u.route.code,
            s: +u.agent.s.toFixed(1),
            x: +u.agent.pose.x.toFixed(1),
            y: +u.ground.y.toFixed(2),
            z: +u.agent.pose.z.toFixed(1),
            speed: +u.agent.speed.toFixed(2),
            motion: u.agent.motion,
            atStop: u.agent.atStopIndex >= 0 ? u.route.stops[u.agent.atStopIndex].name : null,
            nextStop: u.route.stops[u.agent.nextStopIndex].name,
            doorOpen: +u.agent.frontDoorOpen.toFixed(2),
            lod: u.lod,
            visible: u.visible,
          })),
        }
      },
      routes() {
        return dataset.routes.map(r => ({
          id: r.id,
          code: r.code,
          name: r.name,
          lengthKm: +(r.totalLength / 1000).toFixed(2),
          busCount: r.busCount,
          stops: r.stops.map(s => ({ index: s.index, name: s.name, landmark: s.landmark, x: s.boardX, z: s.boardZ })),
        }))
      },
      /** Move the closest bus on `routeId` right into `stopIndex` (optionally `leadM` metres before stop). */
      summonBusToStop(routeId: BusRouteId, stopIndex: number, leadM = 0) {
        const fleet = fleets.get(routeId)
        if (!fleet?.length) return null
        const bus = fleet[0]
        bus.coasting = false
        const stop = bus.polyline.route.stops[stopIndex]
        if (!stop) return null
        if (leadM <= 0.1) {
          bus.s = stop.s
          bus.speed = 0
          bus.atStopIndex = stopIndex
          bus.nextStopIndex = stopIndex
          bus.lastDepartedStopIndex = -1
          bus.doorPhase = 'open'
          bus.frontDoorOpen = 1
          bus.rearDoorOpen = 1
          bus.dwellRemaining = 14
          bus.motion = 'dwelling'
        } else {
          bus.s = bus.polyline.wrap(stop.s - leadM)
          bus.speed = Math.min(bus.polyline.route.cruiseSpeedMs, Math.sqrt(2 * 1.4 * leadM))
          bus.atStopIndex = -1
          bus.nextStopIndex = stopIndex
          bus.lastDepartedStopIndex = -1
          bus.doorPhase = 'closed'
          bus.frontDoorOpen = 0
          bus.rearDoorOpen = 0
          bus.motion = 'approaching'
        }
        bus.detour = undefined
        bus.polyline.sample(bus.s, bus.pose)
        const summoned = unitByBusId.get(bus.id)
        if (summoned) forceAuthority(summoned, stopIndex, leadM)
        return { busId: bus.id, stop: stop.name, x: bus.pose.x, z: bus.pose.z }
      },
      /** Teleport player to the safe curbside boarding spot of `(routeId, stopIndex)` facing the bus right-side doors. */
      async teleportToStop(routeId: BusRouteId, stopIndex: number) {
        const poly = polylines.get(routeId)
        const stop = poly?.route.stops[stopIndex]
        if (!stop || !walkTo) return false
        // Compute yaw pointing from curbside platform toward bus front door (walk camera looks along -dir).
        const dx = stop.x - stop.boardX
        const dz = stop.z - stop.boardZ
        const faceBusYaw = Math.atan2(-dx, -dz)
        return walkTo(stop.boardX, stop.boardZ, faceBusYaw, 'bus-stop-verify', stop.name)
      },
      /** Jump the currently boarded bus smoothly near any stop along its route (verify helper). */
      advanceActiveToStop(stopIndex: number, leadM = 0) {
        if (!activeUnit) return false
        const bus = activeUnit.agent
        const stop = bus.polyline.route.stops[stopIndex]
        if (!stop) return false
        if (leadM <= 0.1) {
          bus.s = stop.s
          bus.speed = 0
          bus.atStopIndex = stopIndex
          bus.nextStopIndex = stopIndex
          bus.lastDepartedStopIndex = -1
          bus.doorPhase = 'open'
          bus.frontDoorOpen = 1
          bus.rearDoorOpen = 1
          bus.dwellRemaining = 14
          bus.motion = 'dwelling'
        } else {
          bus.s = bus.polyline.wrap(stop.s - leadM)
          bus.speed = bus.polyline.route.cruiseSpeedMs * 0.85
          bus.atStopIndex = -1
          bus.nextStopIndex = stopIndex
          bus.lastDepartedStopIndex = -1
          bus.doorPhase = 'closed'
          bus.frontDoorOpen = 0
          bus.rearDoorOpen = 0
          bus.motion = 'cruising'
        }
        bus.detour = undefined
        bus.polyline.sample(bus.s, bus.pose)
        forceAuthority(activeUnit, stopIndex, leadM)
        if (rideLastNextStop === stopIndex && leadM > 60) rideLastNextStop = -1
        if (rideLastArriveStop === stopIndex && leadM > 60) rideLastArriveStop = -1
        return true
      },
      /** 当前座位的世界坐标与车头朝向（verify 截图摆机位用）。 */
      activeSeat() {
        if (!activeUnit) return null
        const spec = seatById(activeSeatId)
        const p = new THREE.Vector3()
        activeUnit.model.anchor(spec.anchor).getWorldPosition(p)
        return { seatId: activeSeatId, side: spec.side, x: p.x, y: p.y, z: p.z, yaw: activeUnit.agent.pose.yaw }
      },
      board: () => attemptBoard(),
      ringBell: () => triggerBellOrAlight(),
      alight: () => triggerBellOrAlight(),
      selectSeat: (id: BusSeatId) => selectSeat(id),
      toggleView: () => toggleView(),
      playAnnouncement: (clipId: string, priority?: 'normal' | 'urgent') => announcer.playClip(clipId, priority),
      setLook(yaw?: number, pitch?: number) {
        verifyYawOverride = yaw
        verifyPitchOverride = pitch
      },
    }
  }

  return {
    tick,
    dispose,
    abort: abortRide,
    get active() {
      return phase !== 'idle'
    },
    get phase() {
      return phase
    },
    get first() {
      return phase === 'seated' && firstPerson
    },
    get lookAhead() {
      return phase !== 'idle' && activeUnit ? _lookAhead : null
    },
    ...(verify || import.meta.env.DEV ? { probe: getProbe() } : {}),
  }
}
