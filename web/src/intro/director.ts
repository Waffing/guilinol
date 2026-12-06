import * as T from 'three'
import {createAirliner, createCabin, createTouchdownSmoke, SEAT, type Airliner} from '../airliner'
import {fetchAsset} from '../world'
import {HALL_DOORS} from '../airport-hall/frame'
import {setNameplatesHidden} from '../look/nameplates'
import {landing, runwayFromProps, type LandingState, type Runway} from './runway'
import {FALLBACK_RUNWAY} from './shots'
import type {Stream} from '../stream'
import type {Manifest} from '../world'

// Arrival film director (IDOK-1076). The film is shot in the live game: the game's renderer, scene, lights, fog, clock,
// streamed city, crowd and traffic. A rig handed to main.ts places the game camera every frame from the camera system
// (no second renderer, no animation loop of its own) and moves the stream / traffic / shop focus to the shot. Shots are
// data (shots.ts): one object each, a camera that is a pure function of the shot's progress, and an anchor the stream
// must have loaded before the cut — the director holds on black until it has, so the film never shows a blank tile.

export type Vec3 = {x: number; y: number; z: number}
export type CameraPose = {pos: Vec3; look: Vec3; fov?: number; roll?: number}

type Clock = {hour: number; weather: string; world: boolean; flowing: boolean; blendMs: number}
type Walker = {active: boolean; position: T.Vector3; showFigure(on: boolean): void}

/** What main.ts exposes to the film (cinemaHost). */
export type DirectorHost = {
  scene: T.Scene; camera: T.PerspectiveCamera; renderer: T.WebGLRenderer; stream: Stream; manifest: Manifest
  clock: Clock
  walker(): Walker | undefined
  /** Inner tiles and collision landmarks around (x, z) are attached. */
  ready(x: number, z: number): boolean
  traffic(sample?: number): {cell: string; actors: number; people: number; ready: boolean; walkers?: number[][]} | undefined
  paused(): boolean
}

export type ShotContext = {
  host: DirectorHost
  /** Liangjiang's runway from the world data (a recorded fit when the pack has no airport). */
  runway: Runway
  jet: Airliner
  cabin: T.Group
  /** Ground height (m) at x, z; falls back to the shot anchor's ground while a tile is still loading. */
  ground(x: number, z: number): number
  /** Ground under the shot anchor, sampled when the shot starts. */
  base: number
  /** The airliner's landing state `s` seconds from touchdown, and placing the model there. */
  landing(s: number): LandingState
  poseJet(state: LandingState): void
  /** Tyre smoke at the main gear for a state after touchdown. */
  smoke(state: LandingState): void
  /** The player's freshly made character, seated in the cabin's window seat (undefined until it has loaded). */
  player(): T.Object3D | undefined
  /** Puts the real crowd and traffic simulation (and the shop staff) around a point for this shot. */
  crowd(at: {x: number; z: number}): void
  /** Seconds since the shot started (wall time inside the film, not progress). */
  elapsed: number
}

export interface Shot {
  id: string
  seconds: number
  /** The area that must be streamed in before this shot is shown. `aerial` uses the flight (helicopter) budget. */
  anchor: {x: number; z: number; radius?: number; aerial?: boolean; ground?: number}
  /** World clock: a fixed hour or [from, to] across the shot. */
  hour?: number | [number, number]
  camera(t: number, ctx: ShotContext): CameraPose
  setup?(ctx: ShotContext): void | (() => void)
  caption?: {title: string; sub?: string}
  /** Point for the crowd/traffic/shop simulation (defaults to the anchor). */
  npc?: {x: number; z: number}
  /** Wait for the traffic cell around `npc` to be simulated before the cut. */
  people?: boolean
  /** Hard cut instead of a dip to black. */
  cut?: boolean
  near?: number
}

export type FilmFrame = {fade: number; wordmark: number; caption: {title: string; sub?: string} | null}
export type DirectorResult = 'done' | 'skipped'

type Options = {
  coarse: boolean
  /** The shot list for this runway (shots.ts). */
  shots(runway: Runway): Shot[]
  host: DirectorHost
  setRig(rig?: {frame(dt: number): void; focus: T.Vector3; npc: T.Vector3; aerial: boolean; ahead?: T.Vector3}): void
  onFrame(frame: FilmFrame): void
  /** Called on black once the film is over: put the player where the game continues (T2 arrivals hall). */
  arrive(): Promise<void>
}

const NEAR_HOP = 3000          // m: anchors closer than this preload while the previous shot plays
const HOLD_NEAR = 4            // s: longest black hold for a near cut
const HOLD_FAR = 12            // s: the 25 km jump from the city to the airport, or a slow phone
const HOLD_HAND_OVER = 10      // s: ground under the player before control comes back
const DIP = 0.3                // s: dip to black on either side of a soft cut
const OPENING = 2.6            // s: wordmark on black before the first shot

export type Director = {
  done: Promise<DirectorResult>
  skip(): void
  seek(target: string | number): void
  pause(on?: boolean): boolean
  shot(): {id: string; index: number; t: number; phase: string}
  stats(): Record<string, unknown>
  duration: number
}

export async function createDirector(options: Options): Promise<Director> {
  const {host} = options
  const {camera, clock, stream} = host
  // The runway comes from the same airport props the world draws; without them the airport shots fall back to a
  // straight-in approach at the hall's longitude (dev world packs have no airport).
  const terminal = HALL_DOORS[2]!.world
  let fitted: Runway | undefined
  try {
    const file = host.manifest.airportProps?.file
    if (file) fitted = runwayFromProps(JSON.parse(new TextDecoder().decode(await fetchAsset(file))), terminal)
  } catch (error) { console.warn('[intro] runway unavailable', error) }
  const runway: Runway = fitted ?? FALLBACK_RUNWAY
  const shots = options.shots(runway)

  const jet = createAirliner(), cabin = createCabin(), smoke = createTouchdownSmoke()
  jet.root.add(cabin)
  jet.root.visible = false
  smoke.mesh.visible = false
  host.scene.add(jet.root, smoke.mesh)
  let seated: T.Object3D | undefined
  void import('../walk/character').then(async ({currentAvatar, previewCharacter}) => {
    const avatar = currentAvatar()
    if (!avatar) return
    const model = await previewCharacter(avatar)
    const {seatCharacter} = await import('./seat')
    if (disposed) return
    seated = seatCharacter(model.scene)
    seated.position.set(SEAT.x, SEAT.y, SEAT.z)
    // Facing the nose (the figure's front is local -z), shoulders turned toward the window, head the rest of the way: the face looks out of it.
    seated.rotation.y = 0.7
    jet.root.add(seated)
  }).catch(error => console.warn('[intro] character', error))

  // Saved engine state, restored on hand-over.
  const saved = {fov: camera.fov, near: camera.near, hour: clock.hour, weather: clock.weather, world: clock.world, flowing: clock.flowing, blendMs: clock.blendMs, marks: camera.layers.isEnabled(2)}
  // Landmark seals and fishing marks (camera layer 2) are game UI, not part of the film.
  camera.layers.disable(2)
  const walker = host.walker()
  walker?.showFigure(false)
  setNameplatesHidden(true)
  host.renderer.domElement.dataset.introStage = ''
  clock.flowing = false
  clock.blendMs = 1
  clock.weather = 'clear'

  const focus = new T.Vector3(), npc = new T.Vector3(), ahead = new T.Vector3()
  const rig = {frame, focus, npc, aerial: false, ahead: undefined as T.Vector3 | undefined}
  const pose = new T.Object3D(), tmp = new T.Vector3(), back = new T.Vector3()
  const ctx: ShotContext = {
    host, runway, jet, cabin, base: 0, elapsed: 0,
    ground: (x, z) => stream.groundAt(x, z) ?? ctx.base,
    landing: s => landing(runway, s),
    poseJet(state) {
      jet.root.visible = true
      jet.root.rotation.set(state.pitch, state.yaw, state.roll, 'YXZ')
      // The state is the main-gear contact point; the model's origin is 1.5 m ahead of it.
      pose.rotation.copy(jet.root.rotation)
      tmp.set(0, 0, 1.5).applyEuler(pose.rotation)
      jet.root.position.set(state.x - tmp.x, state.y - tmp.y, state.z - tmp.z)
      jet.setGear(state.gear)
      jet.setReverse(state.reverse)
      jet.root.updateMatrixWorld(true)
    },
    smoke(state) {
      const left = jet.local(-2.6, 0, 1.5, new T.Vector3()), right = jet.local(2.6, 0, 1.5, new T.Vector3())
      back.set(-runway.ux, 0, -runway.uz)
      smoke.update(state.since, left, right, back)
    },
    player: () => seated,
    crowd(at) { npcOverride = {x: at.x, z: at.z} },
  }
  let npcOverride: {x: number; z: number} | undefined

  const starts: number[] = []
  let total = 0
  for (const shot of shots) { starts.push(total); total += shot.seconds }

  type Phase = 'opening' | 'hold' | 'play' | 'out' | 'arriving' | 'over'
  let phase: Phase = 'opening', index = 0, t = 0, phaseTime = 0, fade = 1, paused = false, disposed = false
  let cleanup: void | (() => void)
  let resumeAt = 0
  let holdLimit = HOLD_FAR, holdSpent = 0, holds = 0
  let finish: (result: DirectorResult) => void = () => {}
  let result: DirectorResult = 'done'
  const done = new Promise<DirectorResult>(resolve => { finish = resolve })

  function anchorOf(shot: Shot) { return shot.anchor }
  function aim(i: number) {
    const shot = shots[i]!, a = anchorOf(shot)
    focus.set(a.x, a.ground ?? stream.groundAt(a.x, a.z) ?? focus.y, a.z)
    rig.aerial = !!a.aerial
    const n = shot.npc ?? a
    npc.set(n.x, focus.y, n.z)
    npcOverride = undefined
    // The next near shot streams in while this one plays; far jumps release this place first.
    const next = shots[i + 1]
    if (next && Math.hypot(next.anchor.x - a.x, next.anchor.z - a.z) < NEAR_HOP) {
      ahead.set(next.anchor.x, focus.y, next.anchor.z)
      rig.ahead = ahead
    } else rig.ahead = undefined
  }
  function enter(i: number) {
    if (typeof cleanup === 'function') cleanup()
    cleanup = undefined
    jet.root.visible = false
    smoke.mesh.visible = false
    const shot = shots[i]!
    const prev = shots[i - 1]
    index = i; t = 0; ctx.elapsed = 0
    const far = !prev || Math.hypot(prev.anchor.x - shot.anchor.x, prev.anchor.z - shot.anchor.z) >= NEAR_HOP
    holdLimit = far ? HOLD_FAR : HOLD_NEAR
    aim(i)
    phase = 'hold'; phaseTime = 0
  }
  function ready(shot: Shot) {
    if (!host.ready(shot.anchor.x, shot.anchor.z)) return false
    if (shot.people) {
      const traffic = host.traffic()
      if (traffic && !traffic.ready) return false
    }
    return true
  }
  function startShot() {
    const shot = shots[index]!
    ctx.base = shot.anchor.ground ?? stream.groundAt(shot.anchor.x, shot.anchor.z) ?? focus.y
    focus.y = ctx.base
    cleanup = shot.setup?.(ctx)
    t = resumeAt; ctx.elapsed = resumeAt * shot.seconds; resumeAt = 0
    if (npcOverride) npc.set(npcOverride.x, ctx.base, npcOverride.z)
    phase = 'play'; phaseTime = 0
  }

  function hourOf(shot: Shot, k: number) {
    const h = shot.hour
    if (h === undefined) return undefined
    return typeof h === 'number' ? h : h[0] + (h[1] - h[0]) * k
  }

  function place(shot: Shot, k: number) {
    const hour = hourOf(shot, k)
    if (hour !== undefined && Math.abs(clock.hour - hour) > 1e-3) clock.hour = hour
    const p = shot.camera(k, ctx)
    camera.position.set(p.pos.x, p.pos.y, p.pos.z)
    camera.up.set(0, 1, 0)
    camera.lookAt(p.look.x, p.look.y, p.look.z)
    if (p.roll) camera.rotateZ(p.roll)
    // Narrow screens (portrait phones) keep the horizontal framing.
    const wide = Math.max(1, 1.6 / camera.aspect)
    const fov = Math.min(80, (2 * Math.atan(Math.tan(((p.fov ?? 45) * Math.PI) / 360) * wide) * 180) / Math.PI)
    const near = shot.near ?? saved.near
    if (camera.fov !== fov || camera.near !== near) { camera.fov = fov; camera.near = near; camera.updateProjectionMatrix() }
    camera.updateMatrixWorld()
  }

  function caption(): FilmFrame['caption'] {
    if (phase !== 'play') return null
    const shot = shots[index]!
    if (!shot.caption) return null
    const left = (1 - t) * shot.seconds
    return ctx.elapsed > 0.4 && left > 0.35 ? shot.caption : null
  }

  function frame(dt: number) {
    if (disposed) return
    const step = paused ? 0 : Math.min(0.1, Math.max(0, dt))
    phaseTime += step
    const shot = shots[index]!
    const wordmark = 0
    if (phase === 'opening') {
      // Black with the wordmark while the first place streams in (at least OPENING seconds).
      fade = 1
      place(shot, 0)
      const go = phaseTime >= OPENING && ready(shot), late = phaseTime >= OPENING + HOLD_FAR
      if (!go && !late) { options.onFrame({fade, wordmark: Math.min(1, phaseTime / 0.8), caption: null}); return }
      if (late) holds++
      startShot()
    }
    if (phase === 'hold') {
      // Black until the stream has the next place (or the hold runs out).
      fade = Math.min(1, fade + step / DIP)
      holdSpent += step
      place(shot, 0)
      if ((fade >= 1 || shot.cut) && (ready(shot) || phaseTime >= holdLimit)) {
        if (phaseTime >= holdLimit) holds++
        startShot()
      }
    } else if (phase === 'play') {
      ctx.elapsed += step
      t = Math.min(1, t + step / shot.seconds)
      place(shot, t)
      const left = (1 - t) * shot.seconds
      const next = shots[index + 1]
      const fadeIn = shot.cut ? 1 : Math.min(1, ctx.elapsed / DIP)
      const fadeOut = !next ? 1 : next.cut ? 1 : Math.min(1, left / DIP)
      fade = Math.max(0, 1 - Math.min(fadeIn, fadeOut))
      if (index === 0) fade = Math.max(fade, 1 - Math.min(1, ctx.elapsed / 0.8))
      if (t >= 1) {
        if (next) {
          enter(index + 1)
          // A hard cut to a place that is already loaded needs no black frame.
          const nextShot = shots[index]!
          if (nextShot.cut && ready(nextShot)) { startShot(); place(nextShot, 0); fade = 0 }
        } else handOver('done')
      }
    } else if (phase === 'out' || phase === 'arriving') {
      fade = Math.min(1, fade + step / 0.5)
      if (phase === 'out') place(shot, t)
      const w = host.walker()
      if (phase === 'out' && fade >= 1) {
        // Back to the player: stream around them; hand over once their ground is real (bounded).
        rig.ahead = undefined
        rig.aerial = false
        if (w?.active) { focus.copy(w.position); npc.copy(w.position) }
        if (!w?.active || host.ready(focus.x, focus.z) || phaseTime > HOLD_HAND_OVER) {
          phase = 'arriving'
          void arriveAndRestore()
        }
      }
    }
    options.onFrame({fade, wordmark, caption: caption()})
  }

  function handOver(how: DirectorResult) {
    if (phase === 'out' || phase === 'arriving' || phase === 'over') return
    result = how
    if (typeof cleanup === 'function') cleanup()
    cleanup = undefined
    phase = 'out'; phaseTime = 0
  }

  async function arriveAndRestore() {
    restore()
    try { await options.arrive() } catch (error) { console.warn('[intro] arrival', error) }
    phase = 'over'
    finish(result)
  }

  function restore() {
    if (disposed) return
    disposed = true
    options.setRig(undefined)
    if (seated) seated.removeFromParent()
    jet.dispose()
    smoke.dispose()
    camera.fov = saved.fov; camera.near = saved.near; camera.updateProjectionMatrix()
    if (saved.marks) camera.layers.enable(2)
    clock.blendMs = saved.blendMs
    clock.weather = saved.weather
    if (saved.world) clock.world = true
    else clock.hour = saved.hour
    clock.flowing = saved.flowing
    delete host.renderer.domElement.dataset.introStage
    setNameplatesHidden(false)
    host.walker()?.showFigure(true)
  }

  aim(0)
  options.setRig(rig)
  return {
    done,
    duration: total,
    skip: () => handOver('skipped'),
    seek(target) {
      if (phase === 'out' || phase === 'arriving' || phase === 'over') return
      let i = typeof target === 'string' ? shots.findIndex(s => s.id === target) : starts.findIndex((s, k) => target >= s && target < s + shots[k]!.seconds)
      if (i < 0) i = typeof target === 'number' && target >= total ? shots.length - 1 : 0
      enter(i)
      // Seeking lands in the hold; once the place is ready the shot starts at the requested progress.
      resumeAt = typeof target === 'number' ? Math.max(0, Math.min(0.999, (target - starts[i]!) / shots[i]!.seconds)) : 0
    },
    pause(on) { paused = on ?? !paused; return paused },
    shot: () => ({id: shots[index]!.id, index, t, phase}),
    stats: () => ({
      shot: shots[index]!.id, index, t: +t.toFixed(3), phase, fade: +fade.toFixed(2), holds, holdSeconds: +holdSpent.toFixed(1),
      ready: ready(shots[index]!), loaded: stream.loaded.size, pending: stream.pending.size, traffic: host.traffic(40),
      calls: host.renderer.info.render.calls, triangles: host.renderer.info.render.triangles, hour: +clock.hour.toFixed(2),
      runway: {fitted: !!fitted, cx: +runway.cx.toFixed(1), cz: +runway.cz.toFixed(1), ux: +runway.ux.toFixed(4), uz: +runway.uz.toFixed(4), length: Math.round(runway.halfLength * 2)},
      camera: camera.position.toArray().map(v => +v.toFixed(1)),
    }),
  }
}
