/**
 * 桂林 10.5m 纯电城市公交「网上桂林 · 山水印」整车模型（IDOK-639 M2）。
 *
 * - 几何体与共享材质均为模块级池（model-geometry.ts / materials.ts），全城 15 辆车共用；
 *   每车独有的只有 LED 点阵牌 CanvasTexture + 其材质、刷卡机屏/光晕材质与吊环 InstancedMesh。
 * - 夜景全部来自 atmo.uNight 驱动的自发光 / 暖光着色器补丁与加色光晕面片，零实时光源。
 * - LOD：0 = 全部；1 = 车身/车轮/灯/牌 + 车厢壳（远景暗玻璃）；2 = 单网格极简外壳（1 draw call）。
 * - animate() 零分配：只改 rotation/材质引用/预分配数组；LED 画布仅在线路/站名/到站/下车铃变化时重绘。
 */
import * as THREE from 'three'
import { atmo } from '../look/time.ts'
import { LED_TICKER_BAND, createLedDisplay } from './led-display.ts'
import { busMaterials, createLedMaterial, decalMaterial, liveryMaterial } from './materials.ts'
import {
  DOOR_LEAVES,
  DOOR_MAX_ANGLE,
  DOOR_PIVOT_X,
  FRONT_AXLE_Z,
  REAR_AXLE_Z,
  TRACK_X,
  WHEEL_R,
  busGeometries,
  busLod2Geometry,
} from './model-geometry.ts'
import {
  BUS_FLOOR_Y,
  BUS_SEATS,
  type BusAccent,
  type BusAnchorName,
  type BusLodLevel,
  type BusModelHandle,
  type BusVisualState,
} from './types.ts'

const WHEELBASE = FRONT_AXLE_Z - REAR_AXLE_Z
const GRAVITY = 9.8
const BLINK_PERIOD = 0.7
const BLINK_ON = 0.4
const LOOP_DAMPING = 2.2
const READER_IDLE = new THREE.Color(0x1f8f9c)
const READER_OK = new THREE.Color(0x3cf08a)

interface WheelSpec {
  readonly anchor: BusAnchorName
  readonly x: number
  readonly z: number
  readonly front: boolean
}

/** wheel_FL 在 +X（驾驶侧/左），右侧车轮以 scale.x = -1 镜像使轮毂朝外。 */
const WHEELS: readonly WheelSpec[] = [
  { anchor: 'wheel_FL', x: TRACK_X, z: FRONT_AXLE_Z, front: true },
  { anchor: 'wheel_FR', x: -TRACK_X, z: FRONT_AXLE_Z, front: true },
  { anchor: 'wheel_RL', x: TRACK_X, z: REAR_AXLE_Z, front: false },
  { anchor: 'wheel_RR', x: -TRACK_X, z: REAR_AXLE_Z, front: false },
]

const _m4 = new THREE.Matrix4()
const _eul = new THREE.Euler(0, 0, 0, 'XYZ')

let haloTex: THREE.CanvasTexture | null = null

/** 刷卡成功绿光晕（径向渐变，全城共享一张 64² 贴图）。 */
function haloTexture(): THREE.CanvasTexture {
  if (haloTex) return haloTex
  const c = document.createElement('canvas')
  c.width = 64
  c.height = 64
  const ctx = c.getContext('2d')
  if (ctx) {
    const g = ctx.createRadialGradient(32, 32, 0, 32, 32, 32)
    g.addColorStop(0, 'rgba(255,255,255,1)')
    g.addColorStop(0.3, 'rgba(255,255,255,0.5)')
    g.addColorStop(1, 'rgba(255,255,255,0)')
    ctx.fillStyle = g
    ctx.fillRect(0, 0, 64, 64)
  }
  haloTex = new THREE.CanvasTexture(c)
  haloTex.colorSpace = THREE.SRGBColorSpace
  return haloTex
}

function smooth01(t: number): number {
  const x = t < 0 ? 0 : t > 1 ? 1 : t
  return x * x * (3 - 2 * x)
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v
}

/** 局部变换恒为单位阵的静态网格：关闭 matrixAutoUpdate（世界矩阵仍随父级更新）。 */
function staticMesh(geo: THREE.BufferGeometry, mat: THREE.Material, parent: THREE.Object3D): THREE.Mesh {
  const m: THREE.Mesh = new THREE.Mesh(geo, mat)
  m.matrixAutoUpdate = false
  parent.add(m)
  return m
}

export function createBusModel(routeCode: string, accent: BusAccent): BusModelHandle {
  const geo = busGeometries()
  const mats = busMaterials()

  const root = new THREE.Group()
  root.name = `guilin-bus-${routeCode}`
  root.rotation.order = 'YXZ'

  // ---- 命名锚点（局部 -X = 右侧/车门侧，+Z = 车头） ----
  const anchors = new Map<BusAnchorName, THREE.Object3D>()
  const addAnchor = (name: BusAnchorName, x: number, y: number, z: number): THREE.Object3D => {
    const obj = new THREE.Object3D()
    obj.name = name
    obj.position.set(x, y, z)
    root.add(obj)
    anchors.set(name, obj)
    return obj
  }
  addAnchor('door_front_entry', -1.85, 0, 3.55)
  addAnchor('door_front_inside', -0.45, BUS_FLOOR_Y, 3.35)
  addAnchor('card_reader', -0.15, BUS_FLOOR_Y + 0.95, 3.65)
  addAnchor('door_rear_inside', -0.45, BUS_FLOOR_Y, -0.85)
  addAnchor('door_rear_exit', -1.85, 0, -0.85)
  for (const w of WHEELS) addAnchor(w.anchor, w.x, 0, w.z)
  for (const seat of BUS_SEATS) addAnchor(seat.anchor, seat.localX, seat.localY, seat.localZ)

  const exterior = new THREE.Group()
  exterior.name = 'bus-exterior'
  const interiorShell = new THREE.Group()
  interiorShell.name = 'bus-interior-shell'
  const interiorDetail = new THREE.Group()
  interiorDetail.name = 'bus-interior-detail'
  root.add(exterior, interiorShell, interiorDetail)

  // ---- 每车独有：LED 点阵牌 ----
  const led = createLedDisplay(routeCode)
  const ledMat = createLedMaterial(led.texture, LED_TICKER_BAND)
  const decalMat = decalMaterial(routeCode)

  // ---- 外观 ----
  staticMesh(geo.body, mats.paint, exterior)
  staticMesh(geo.livery, liveryMaterial(accent), exterior)
  const glass = staticMesh(geo.glass, mats.glass, exterior)
  staticMesh(geo.signs, ledMat, exterior)
  staticMesh(geo.decals, decalMat, exterior)
  const brake = staticMesh(geo.brake, mats.brakeOff, exterior)
  const turnL = staticMesh(geo.turnL, mats.amberOff, exterior)
  const turnR = staticMesh(geo.turnR, mats.amberOff, exterior)
  const flares = staticMesh(geo.flares, mats.flare, exterior)
  flares.visible = false
  flares.renderOrder = 2
  // 夜间贴地光：双锥头灯 + 门窗暖光池 + 尾部淡红（解析着色、加色、不写深度；白天隐藏）
  const ground = staticMesh(geo.groundGlow, mats.groundGlow, exterior)
  ground.visible = false
  ground.renderOrder = 2

  // 车轮：转向枢轴（前轮 rotation.y = steer）→ 滚动网格（rotation.x = wheelSpin）
  const steerPivots: THREE.Group[] = []
  const spinners: THREE.Mesh[] = []
  for (const w of WHEELS) {
    const pivot = new THREE.Group()
    pivot.position.set(w.x, WHEEL_R, w.z)
    if (w.x < 0) pivot.scale.x = -1
    const spin: THREE.Mesh = new THREE.Mesh(geo.wheel, mats.matte)
    pivot.add(spin)
    exterior.add(pivot)
    spinners.push(spin)
    if (w.front) steerPivots.push(pivot)
  }

  // 车门：四扇内摆门扇（铰链枢轴 rotation.y = dir · θ）
  const doorPivots: THREE.Group[] = []
  const glassMeshes: THREE.Mesh[] = [glass]
  for (let i = 0; i < DOOR_LEAVES.length; i++) {
    const spec = DOOR_LEAVES[i]
    const pivot = new THREE.Group()
    pivot.position.set(DOOR_PIVOT_X, 0, spec.pivotZ)
    const frameMesh: THREE.Mesh = new THREE.Mesh(geo.doorFrames[i], mats.paint)
    const glassMesh: THREE.Mesh = new THREE.Mesh(geo.doorGlass[i], mats.glass)
    frameMesh.matrixAutoUpdate = false
    glassMesh.matrixAutoUpdate = false
    pivot.add(frameMesh, glassMesh)
    exterior.add(pivot)
    doorPivots.push(pivot)
    glassMeshes.push(glassMesh)
  }

  // ---- 车厢 ----
  staticMesh(geo.shell, mats.interior, interiorShell)
  staticMesh(geo.detail, mats.interior, interiorDetail)
  staticMesh(geo.chrome, mats.chrome, interiorDetail)
  staticMesh(geo.innerGlass, mats.glassInner, interiorDetail)
  staticMesh(geo.innerSigns, ledMat, interiorDetail)
  staticMesh(geo.innerDecals, decalMat, interiorDetail)
  const bells = staticMesh(geo.bells, mats.bellOff, interiorDetail)

  const readerMat = new THREE.MeshBasicMaterial({ color: READER_IDLE })
  staticMesh(geo.readerScreen, readerMat, interiorDetail)
  const haloMat = new THREE.MeshBasicMaterial({
    map: haloTexture(),
    color: READER_OK,
    transparent: true,
    opacity: 0,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    side: THREE.DoubleSide,
  })
  const halo = staticMesh(geo.readerHalo, haloMat, interiorDetail)
  halo.visible = false

  // 吊环：InstancedMesh + 阻尼单摆（随纵向加速度前后摆、随转弯向心加速度左右摆）
  const spots = geo.loopSpots
  const loopCount = Math.floor(spots.length / 3)
  const loops = new THREE.InstancedMesh(geo.loop, mats.interior, loopCount)
  loops.name = 'bus-hand-loops'
  loops.instanceMatrix.setUsage(THREE.DynamicDrawUsage)
  for (let i = 0; i < loopCount; i++) {
    _m4.makeTranslation(spots[3 * i], spots[3 * i + 1], spots[3 * i + 2])
    loops.setMatrixAt(i, _m4)
  }
  loops.instanceMatrix.needsUpdate = true
  loops.computeBoundingSphere()
  loops.matrixAutoUpdate = false
  interiorDetail.add(loops)
  const angX = new Float32Array(loopCount)
  const velX = new Float32Array(loopCount)
  const angZ = new Float32Array(loopCount)
  const velZ = new Float32Array(loopCount)
  const stiff = new Float32Array(loopCount)
  for (let i = 0; i < loopCount; i++) stiff[i] = 16 + ((i * 7) % 11) * 0.45

  // ---- LOD2：单网格极简外壳 ----
  const lod2 = staticMesh(busLod2Geometry(accent), mats.paint, root)

  // ---- 运行时状态（全部标量，animate 零分配） ----
  let lod: BusLodLevel = 2
  let brakeLit = false
  let turnState = 0
  let blinkT = 0
  let leftLit = false
  let rightLit = false
  let bellLit = false
  let readerFlash = -1
  let prevSpeed = 0
  let accel = 0
  let swayT = 0

  function applyLod(level: BusLodLevel): void {
    lod = level
    exterior.visible = level < 2
    interiorShell.visible = level < 2
    interiorDetail.visible = level === 0
    lod2.visible = level === 2
    const g = level === 0 ? mats.glass : mats.glassFar
    for (let i = 0; i < glassMeshes.length; i++) glassMeshes[i].material = g
  }
  applyLod(2)

  function animateLoops(state: BusVisualState, dt: number): void {
    const h = Math.min(dt, 1 / 30)
    if (h <= 0) return
    swayT += h
    const tx = Math.atan(accel / GRAVITY)
    const lat = clamp((state.speed * state.speed * Math.tan(state.steer)) / WHEELBASE, -4, 4)
    const tz = -Math.atan(lat / GRAVITY)
    const jig = Math.min(1, Math.abs(state.speed) / 10) * 0.03
    for (let i = 0; i < loopCount; i++) {
      const k = stiff[i]
      const wobble = jig * Math.sin(swayT * 2.3 + i * 1.7)
      velX[i] += (k * (tx + wobble - angX[i]) - LOOP_DAMPING * velX[i]) * h
      angX[i] += velX[i] * h
      velZ[i] += (k * (tz + wobble * 0.6 - angZ[i]) - LOOP_DAMPING * velZ[i]) * h
      angZ[i] += velZ[i] * h
      _eul.set(angX[i], 0, angZ[i])
      _m4.makeRotationFromEuler(_eul)
      _m4.setPosition(spots[3 * i], spots[3 * i + 1], spots[3 * i + 2])
      loops.setMatrixAt(i, _m4)
    }
    loops.instanceMatrix.needsUpdate = true
  }

  return {
    root,
    anchor(name: BusAnchorName): THREE.Object3D {
      const a = anchors.get(name)
      if (!a) throw new Error(`Unknown bus anchor: ${name}`)
      return a
    },
    setLod(level: BusLodLevel) {
      if (level !== lod) applyLod(level)
    },
    animate(state: BusVisualState) {
      const dt = state.dt > 0 ? Math.min(state.dt, 0.1) : 0

      // 纵向加速度（平滑 + 限幅；所有 LOD 都跟踪，切到 LOD0 时不跳变）
      if (dt > 0) {
        const a = clamp((state.speed - prevSpeed) / dt, -4, 4)
        accel += (a - accel) * Math.min(1, dt * 5)
      }
      prevSpeed = state.speed

      // 转向灯节拍（信号变化时从「亮」相位重新起拍）
      if (state.turnSignal !== turnState) {
        turnState = state.turnSignal
        blinkT = 0
      } else {
        blinkT = (blinkT + dt) % BLINK_PERIOD
      }

      if (lod >= 2) return

      // 车轮
      for (let i = 0; i < spinners.length; i++) spinners[i].rotation.x = state.wheelSpin
      for (let i = 0; i < steerPivots.length; i++) steerPivots[i].rotation.y = state.steer

      // 车门
      const front = DOOR_MAX_ANGLE * smooth01(state.frontDoorOpen)
      const rear = DOOR_MAX_ANGLE * smooth01(state.rearDoorOpen)
      for (let i = 0; i < doorPivots.length; i++) {
        const spec = DOOR_LEAVES[i]
        doorPivots[i].rotation.y = spec.dir * (spec.door === 'front' ? front : rear)
      }

      // 灯具：仅在状态变化时换材质引用
      if (state.brakeLight !== brakeLit) {
        brakeLit = state.brakeLight
        brake.material = brakeLit ? mats.brakeOn : mats.brakeOff
      }
      const blinkOn = turnState !== 0 && blinkT < BLINK_ON
      const l = blinkOn && turnState === -1
      const r = blinkOn && turnState === 1
      if (l !== leftLit) {
        leftLit = l
        turnL.material = l ? mats.amberOn : mats.amberOff
      }
      if (r !== rightLit) {
        rightLit = r
        turnR.material = r ? mats.amberOn : mats.amberOff
      }
      const night = atmo.uNight.value > 0.05
      flares.visible = night
      ground.visible = night

      // LED 牌（脏检查，内容不变不重绘）
      led.update(state)

      if (lod !== 0) return

      if (state.bellActive !== bellLit) {
        bellLit = state.bellActive
        bells.material = bellLit ? mats.bellOn : mats.bellOff
      }

      const f = clamp(state.fareFlash, 0, 1)
      if (f !== readerFlash) {
        readerFlash = f
        readerMat.color.copy(READER_IDLE).lerp(READER_OK, f)
        haloMat.opacity = f * 0.85
        halo.visible = f > 0.01
      }

      animateLoops(state, dt)
    },
    dispose() {
      // 只释放每车独有资源；模块级共享几何体/材质/贴图保持不动。
      led.dispose()
      ledMat.dispose()
      readerMat.dispose()
      haloMat.dispose()
      loops.dispose()
    },
  }
}
