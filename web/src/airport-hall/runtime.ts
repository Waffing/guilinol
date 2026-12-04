import * as THREE from 'three'
import { HALL_ANCHOR, HALL_DOORS, doorLanding, doorUnderWalker, type HallDoor } from './frame.ts'
import { DOOR_EXIT_X, HALL_SPAWN, LANES, OBSTACLES, PLAYER, SERVICE_COUNTER, WALKABLE, CEILING_Y, COLUMNS, COLUMN_HALF } from './layout.ts'
import { moveInHall } from './collision.ts'
import { createHallGuidePath } from './guide-path.ts'
import type { HallXZ } from './frame.ts'
import { createHallScene, type HallScene } from './scene.ts'
import { STICK_RUN_MAG, createIndoorLook, thumbStick } from '../lib/indoor-touch.ts'
import { isRendererContextLost, warmShaders } from '../shader-warmup.ts'
import { XXG_CROWD_MAX, XXG_CROWD_MAX_TOUCH, createXxgCrowd, type XxgCrowd, type XxgCrowdAgent } from '../xiaoxianggang/runtime/crowd.ts'
import { createXxgCrowdFigures, type XxgCrowdFigures } from '../xiaoxianggang/runtime/crowd-figures.ts'
import type { XxgLayout } from '../xiaoxianggang/contract.ts'
import { env } from '../look/time.ts'

export type HallState = 'idle' | 'entering' | 'inside' | 'exiting' | 'disposed'

export interface HallHost {
  readonly renderer: THREE.WebGLRenderer
  readonly worldCamera: THREE.PerspectiveCamera
  getWalker(): { position: { x: number; y: number; z: number }; velocity: { x: number; z: number }; yaw?: number; pitch?: number } | null
  openVeil(destination: string): { done(): Promise<void> }
  suspendWorld(): void
  resumeWorldAt(point: { x: number; z: number; yaw: number }): Promise<boolean>
  readonly bodyFlag: string
}

export interface HallSnapshot { x: number; z: number; yaw: number; pitch: number; worldX: number; worldZ: number; nearCounter: boolean }

export interface HallRuntime {
  readonly state: HallState
  /** Veiled entry: through a door (1–6) or straight to the carousel spawn ('spawn', the arrival film's hand-over). */
  enter(at: number | 'spawn'): Promise<boolean>
  /** Veiled exit through `doorId` (default: the nearest door). */
  exit(doorId?: number): Promise<boolean>
  /** `walker` is the street walker the lazy entry read this frame (reading it twice zeroes its velocity). */
  step(dt: number, walker?: ReturnType<HallHost['getWalker']>): void
  render(): boolean
  /** Forced leave (reset, teleport, mode switch): hand back where the walker should stand, no veil. */
  abortToSurface(): { x: number; z: number; yaw: number } | null
  /** The walker was moved elsewhere: drop the indoor view, hand nothing back. */
  abandon(): void
  snapshot(): HallSnapshot
  /** QA: put the indoor player at hall (x, z) with a view, through the same collision as walking. */
  place(x: number, z: number, yaw: number, pitch?: number): HallSnapshot
  metrics(): { drawCalls: number; triangles: number; crowd: number; lastSwapMs: number }
  /** Floor guide line through these hall points (新手引导, IDOK-903); null clears it. */
  setGuide(points: readonly HallXZ[] | null): void
  dispose(): void
}

const LOOK_RAD_PER_PX = 0.0026
const MOVE_KEYS = ['KeyW', 'KeyA', 'KeyS', 'KeyD', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight']
const KEY_TURN_RAD_PER_SEC = 1.85
const VEIL_MS = 90
/** Passers-by of the meeting hall: more than the mall (it is an airport), still capped for phones. */
const CROWD_DESKTOP = XXG_CROWD_MAX + 5
const CROWD_TOUCH = XXG_CROWD_MAX_TOUCH + 2
const DRAW_BUDGET = 90
const TRIANGLE_BUDGET = 180_000

const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))
const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a))

function editable(target: EventTarget | null): boolean {
  const el = target as { tagName?: string; isContentEditable?: boolean } | null
  const tag = typeof el?.tagName === 'string' ? el.tagName.toUpperCase() : ''
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || Boolean(el?.isContentEditable)
}

function overlayOpen(): boolean {
  const b = typeof document !== 'undefined' ? document.body : null
  return !!b && (b.hasAttribute('data-home') || b.dataset?.photo === 'on' || b.hasAttribute('data-photo'))
}

/** The crowd module reads an xiaoxianggang-shaped layout: lanes as corridors, our columns, no shops or exits. */
function crowdLayout(): XxgLayout {
  return {
    version: 1, units: 'm', ceilingHeight: CEILING_Y,
    bounds: { minX: -60, maxX: 0, minZ: -54, maxZ: 54 },
    corridors: LANES.map(l => ({ id: l.id, kind: 'main' as const, from: l.from, to: l.to, width: l.width })),
    shops: [], columns: { xs: [], zs: [], size: COLUMN_HALF * 2 }, exits: [], sources: [],
  }
}

export async function createHallRuntime(host: HallHost): Promise<HallRuntime> {
  const browser = typeof document !== 'undefined' && (host.renderer as { isWebGLRenderer?: boolean }).isWebGLRenderer === true
  const touch = browser && (await import('../ui/input-mode.ts').then(m => m.touchUi(), () => false))
  const hall: HallScene = createHallScene()
  const scene = hall.scene
  const guide = createHallGuidePath(scene)
  const camera = new THREE.PerspectiveCamera(PLAYER.fovDeg, host.worldCamera.aspect || 16 / 9, .08, 180)
  camera.rotation.order = 'YXZ'

  let state: HallState = 'idle'
  let x: number = HALL_SPAWN.x, z: number = HALL_SPAWN.z, yaw: number = HALL_SPAWN.yaw, pitch = 0
  let enterGen = 0
  let lastMoveAt = -Infinity
  let lastSwapMs = 0
  let drawCalls = 0
  const keys = new Set<string>()

  const maxAgents = touch ? CROWD_TOUCH : CROWD_DESKTOP
  const crowd: XxgCrowd = createXxgCrowd({ layout: crowdLayout(), maxAgents, seed: 0x902, columns: COLUMNS })
  const figures: XxgCrowdFigures = createXxgCrowdFigures({ slots: maxAgents + 2, seed: 0x902 })
  scene.add(figures.group)
  // The clerk behind the service desk: a passer-by look standing still, facing the hall.
  const clerk: XxgCrowdAgent = { id: 90_201, x: SERVICE_COUNTER.staff.x, z: SERVICE_COUNTER.staff.z, yaw: Math.PI / 2, speed: 0, look: 7 }
  let agents: XxgCrowdAgent[] = [clerk]

  function setFlags(on: boolean) {
    if (typeof document === 'undefined' || !document.body?.dataset) return
    if (on) { document.body.dataset[host.bodyFlag] = '1'; document.body.dataset.aptIndoor = '1' }
    else { delete document.body.dataset[host.bodyFlag]; delete document.body.dataset.aptIndoor }
  }

  const look = createIndoorLook(() => state === 'inside' && !overlayOpen(), (dx, dy) => {
    yaw = wrap(yaw - dx * LOOK_RAD_PER_PX)
    pitch = Math.max(-1.1, Math.min(1.1, pitch - dy * LOOK_RAD_PER_PX))
  })
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.metaKey || e.ctrlKey || e.altKey || editable(e.target) || overlayOpen()) return
    keys.add(e.code)
  }
  const onKeyUp = (e: KeyboardEvent) => { keys.delete(e.code) }
  const onBlur = () => { keys.clear(); look.reset() }
  let style: HTMLLinkElement | null = null
  if (typeof window !== 'undefined') {
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('keyup', onKeyUp)
    window.addEventListener('blur', onBlur)
    window.addEventListener('pointerdown', look.down, true)
    window.addEventListener('pointermove', look.move, true)
    window.addEventListener('pointerup', look.up, true)
    window.addEventListener('pointercancel', look.up, true)
    style = document.createElement('link')
    style.rel = 'stylesheet'
    style.href = new URL('./hall-ui.css', import.meta.url).href
    document.head.append(style)
  }

  function syncCamera() {
    const aspect = host.worldCamera.aspect
    if (aspect && Math.abs(camera.aspect - aspect) > 1e-4) { camera.aspect = aspect; camera.updateProjectionMatrix() }
    camera.rotation.set(pitch, yaw, 0, 'YXZ')
    const cp = Math.cos(pitch)
    camera.position.set(x - Math.sin(yaw) * cp * .08, PLAYER.eyeHeight + Math.sin(pitch) * .08, z - Math.cos(yaw) * cp * .08)
    camera.updateMatrixWorld(true)
  }

  // Compile shaders and upload textures while the player is still on the street (or under the film).
  try {
    if (browser && !isRendererContextLost(host.renderer)) {
      syncCamera()
      await warmShaders(host.renderer, scene, camera, scene)
    }
  } catch { /* the first indoor frame compiles instead */ }
  if (browser) void figures.prepare(host.renderer, scene, camera)

  const nearestDoor = (): HallDoor => HALL_DOORS.reduce((a, b) => (Math.abs(b.indoor.z - z) < Math.abs(a.indoor.z - z) ? b : a))

  async function enter(at: number | 'spawn'): Promise<boolean> {
    if (state !== 'idle') return false
    const door = at === 'spawn' ? null : HALL_DOORS.find(d => d.id === at)
    if (at !== 'spawn' && !door) return false
    state = 'entering'
    const gen = ++enterGen
    const veil = host.openVeil('两江机场到达厅')
    try {
      await sleep(VEIL_MS)
      if (gen !== enterGen || state !== 'entering') { void veil.done(); return false }
      const t0 = performance.now()
      setFlags(true)
      host.suspendWorld()
      if (door) { x = -2.2; z = door.indoor.z; yaw = Math.PI / 2 }
      else { x = HALL_SPAWN.x; z = HALL_SPAWN.z; yaw = HALL_SPAWN.yaw }
      pitch = 0
      keys.clear(); look.reset()
      crowd.reset({ x, z, yaw })
      state = 'inside'
      render()
      lastSwapMs = Math.round(performance.now() - t0)
      await veil.done()
      return true
    } catch {
      if (gen === enterGen && state === 'entering') { setFlags(false); state = 'idle' }
      await veil.done().catch(() => {})
      return false
    }
  }

  async function exit(doorId?: number): Promise<boolean> {
    if (state !== 'inside') return false
    const door = HALL_DOORS.find(d => d.id === doorId) ?? nearestDoor()
    state = 'exiting'
    keys.clear(); look.reset()
    const veil = host.openVeil(`${door.id} 号门`)
    try {
      await sleep(VEIL_MS)
      if (state !== 'exiting') { void veil.done(); return false }
      setFlags(false)
      const ok = await host.resumeWorldAt(doorLanding(door))
      state = 'idle'
      await veil.done()
      return ok
    } catch {
      if (state === 'exiting') { setFlags(false); state = 'idle' }
      await veil.done().catch(() => {})
      return false
    }
  }

  function step(dt: number, w?: ReturnType<HallHost['getWalker']>) {
    if (state === 'disposed') return
    dt = Math.max(0, Math.min(.1, Number.isFinite(dt) ? dt : 0))
    if (state === 'idle') {
      if (w && Math.hypot(w.velocity.x, w.velocity.z) > 1e-3) lastMoveAt = performance.now()
      // Pushing: moved a moment ago, or a move key / the stick is held while the glass stops the walker.
      const pushing = performance.now() - lastMoveAt < 1000 || MOVE_KEYS.some(k => keys.has(k)) || thumbStick.mag > .2
      const door = w && doorUnderWalker(w.position, w.velocity, w.yaw, pushing)
      if (door) void enter(door.id)
      return
    }
    if (state !== 'inside') return
    if (keys.has('KeyQ')) yaw = wrap(yaw + KEY_TURN_RAD_PER_SEC * dt)
    let fwd = 0, right = 0
    if (keys.has('KeyW') || keys.has('ArrowUp')) fwd += 1
    if (keys.has('KeyS') || keys.has('ArrowDown')) fwd -= 1
    if (keys.has('KeyD') || keys.has('ArrowRight')) right += 1
    if (keys.has('KeyA') || keys.has('ArrowLeft')) right -= 1
    const hud = overlayOpen()
    if (!hud) { fwd -= thumbStick.y; right += thumbStick.x }
    if ((Math.abs(fwd) > 1e-4 || Math.abs(right) > 1e-4) && dt > 0) {
      let wx = right * Math.cos(yaw) - fwd * Math.sin(yaw)
      let wz = -fwd * Math.cos(yaw) - right * Math.sin(yaw)
      const len = Math.hypot(wx, wz)
      if (len > 1) { wx /= len; wz /= len }
      const run = keys.has('ShiftLeft') || keys.has('ShiftRight') || (!hud && thumbStick.mag > STICK_RUN_MAG)
      const speed = run ? PLAYER.runSpeed : PLAYER.walkSpeed
      const moved = moveInHall(WALKABLE, OBSTACLES, PLAYER.radius, x, z, wx * speed * dt, wz * speed * dt)
      x = moved.x; z = moved.z
    }
    hall.update(dt, env.night, { x, z })
    guide.update(dt)
    crowd.step(dt, { x, z, yaw })
    syncCamera()
    agents = [clerk, ...crowd.getAgents()]
    figures.sync(agents, dt, camera, { drawCalls: DRAW_BUDGET - hall.meshes, triangles: TRIANGLE_BUDGET - hall.triangles })
    if (x > DOOR_EXIT_X) {
      const door = HALL_DOORS.find(d => Math.abs(d.indoor.z - z) < 1.6)
      if (door) void exit(door.id)
    }
  }

  function render(): boolean {
    if (state !== 'inside' && state !== 'exiting') return false
    syncCamera()
    host.renderer.info.reset()
    host.renderer.render(scene, camera)
    drawCalls = host.renderer.info.render.calls
    return true
  }

  function abortToSurface() {
    if (state !== 'inside' && state !== 'entering' && state !== 'exiting') return null
    enterGen++
    const landing = doorLanding(nearestDoor())
    state = 'idle'
    setFlags(false)
    keys.clear(); look.reset()
    return landing
  }

  function abandon() {
    if (state !== 'inside') return
    enterGen++
    state = 'idle'
    setFlags(false)
    keys.clear(); look.reset()
  }

  const snapshot = () => ({
    x: +x.toFixed(3), z: +z.toFixed(3), yaw: +yaw.toFixed(4), pitch: +pitch.toFixed(4),
    worldX: +(HALL_ANCHOR.x + x).toFixed(2), worldZ: +(HALL_ANCHOR.z + z).toFixed(2),
    nearCounter: Math.hypot(x - SERVICE_COUNTER.stand.x, z - SERVICE_COUNTER.stand.z) < 2.2,
  })

  return {
    get state() { return state },
    enter, exit, step, render, abortToSurface, abandon,
    setGuide: points => guide.set(points),
    place(px, pz, pyaw, ppitch = 0) {
      const settled = moveInHall(WALKABLE, OBSTACLES, PLAYER.radius, px, pz, 0, 0)
      x = settled.x; z = settled.z; yaw = wrap(pyaw); pitch = Math.max(-1.1, Math.min(1.1, ppitch))
      return snapshot()
    },
    snapshot,
    metrics: () => ({ drawCalls, triangles: hall.triangles + figures.getMetrics().triangles, crowd: crowd.getAgents().length, lastSwapMs }),
    dispose() {
      if (state === 'disposed') return
      if (state !== 'idle') setFlags(false)
      state = 'disposed'
      if (typeof window !== 'undefined') {
        window.removeEventListener('keydown', onKeyDown)
        window.removeEventListener('keyup', onKeyUp)
        window.removeEventListener('blur', onBlur)
        window.removeEventListener('pointerdown', look.down, true)
        window.removeEventListener('pointermove', look.move, true)
        window.removeEventListener('pointerup', look.up, true)
        window.removeEventListener('pointercancel', look.up, true)
      }
      style?.remove()
      guide.dispose()
      crowd.dispose()
      figures.dispose()
      hall.dispose()
    },
  }
}
