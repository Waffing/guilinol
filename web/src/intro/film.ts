import * as T from 'three'
import {buildWorld, RIVER_X, SITE, type IntroWorld} from './scene'

// The arrival film's shot list (IDOK-904, storyboard on IDOK-898). Every shot is a pure function of the film clock, so
// skipping, a slow phone or a dropped frame never desynchronises picture and music.

export const FILM_SECONDS = 53

export type Caption = {title: string; sub?: string}
export type FilmFrame = {caption: Caption | null; fade: number; wordmark: number}

type Shot = {from: number; to: number; dusk: number; fov?: number; caption?: Caption; captionFrom?: number; run(w: IntroWorld, cam: T.PerspectiveCamera, s: number, t: number): void}

const v = (x: number, y: number, z: number) => new T.Vector3(x, y, z)
const ease = (x: number) => x * x * (3 - 2 * x)
const lerp = (a: number, b: number, k: number) => a + (b - a) * k
const lerpV = (a: T.Vector3, b: T.Vector3, k: number) => a.clone().lerp(b, k)

const GLIDE = Math.tan((3 * Math.PI) / 180)
const TOUCHDOWN_Z = SITE.runway.z - 400
const APPROACH_SPEED = 70

/** Places the airliner: position of the nose-down-the-runway body, heading (yaw, 0 = toward -z), pitch and bank. */
function pose(w: IntroWorld, at: T.Vector3, yaw: number, pitch = 0, bank = 0) {
  w.jet.root.position.copy(at)
  w.jet.root.rotation.set(pitch, yaw, bank, 'YXZ')
  w.jet.root.updateMatrixWorld(true)
}

/** Local point on the airliner → world. */
const onJet = (w: IntroWorld, x: number, y: number, z: number) => w.jet.root.localToWorld(v(x, y, z))

const SHOTS: Shot[] = [
  // 1 · black, the wordmark fades in (handled by the overlay); the aerial starts underneath at the end.
  {from: 0, to: 3, dusk: 0, run(w, cam, s) {
    cam.position.set(RIVER_X(-5600) + 220, 380, -5600)
    cam.lookAt(RIVER_X(-3400) - 150, 30, -3400)
    w.jet.root.visible = false
  }},
  // 2 · over the Li River and the karst at sunset, clouds drifting under the camera.
  {from: 3, to: 10, dusk: 0.05, caption: {title: '欢迎来到桂林', sub: '漓江 · 喀斯特峰林'}, run(w, cam, s) {
    const z = lerp(-5600, -4300, s)
    cam.position.set(RIVER_X(z) + 220 - 120 * s, 380 - 40 * s, z)
    cam.lookAt(RIVER_X(z + 2200) - 150, 30, z + 2200)
    w.jet.root.visible = false
  }},
  // 3a · 象鼻山 from across the water, low over the river.
  {from: 10, to: 13, dusk: 0.35, caption: {title: '骑电驴、打车、吃米粉、执勤……', sub: '象鼻山'}, run(w, cam, s) {
    const e = SITE.elephant
    cam.position.set(e.x - 70 + 20 * s, 5 + 2 * s, e.z - 250 + 30 * s)
    cam.lookAt(e.x - 25, 26, e.z)
  }},
  // 3b · 解放桥 from the river surface, its lamps coming on.
  {from: 13, to: 16, dusk: 0.6, caption: {title: '骑电驴、打车、吃米粉、执勤……', sub: '解放桥'}, captionFrom: 10, run(w, cam, s) {
    const b = SITE.bridge
    cam.position.set(b.x + 40, 4 + 2 * s, b.z + 150 - 35 * s)
    cam.lookAt(b.x - 30, 13, b.z)
  }},
  // 3c · 十字街 at street level, shop windows lit.
  {from: 16, to: 19, dusk: 0.75, caption: {title: '骑电驴、打车、吃米粉、执勤……', sub: '十字街'}, captionFrom: 10, run(w, cam, s) {
    const c = SITE.street
    cam.position.set(c.x + 2, 2.2, c.z + 190 - 60 * s)
    cam.lookAt(c.x - 1, 6 + 2 * s, c.z - 60)
  }},
  // 4 · outside the airliner, close on one window: you, in the window seat, looking out at the karst; then the camera
  // drifts back along the fuselage to show the wing and the land below (the GTA Online cabin shot, from outside).
  {from: 19, to: 29, dusk: 0.2, fov: 38, caption: {title: '你就坐在这架飞机上', sub: '航班即将抵达桂林'}, captionFrom: 20, run(w, cam, s, t) {
    const z = lerp(4600, 4600 - 75 * 10, s)
    pose(w, v(RIVER_X(z) + 900, 640 - 10 * s, z), 0.15, 0.02, -0.05 + 0.02 * Math.sin(t * 0.7))
    w.jet.root.visible = true
    w.jet.gear.visible = false
    w.seat.visible = true
    const k = ease(Math.min(1, Math.max(0, (s - 0.5) / 0.5)))
    const near = v(-3.0 - 0.3 * s, 4.78, -0.42 + 0.1 * s)
    const eye = lerpV(near, v(-11, 7.2, -7.5), k)
    const look = lerpV(v(-1.35, 4.62, -0.1), v(-2, 4.2, 2.5), k)
    eye.y += 0.03 * Math.sin(t * 1.7)
    cam.position.copy(w.jet.root.localToWorld(eye))
    cam.up.set(0, 1, 0).applyQuaternion(w.jet.root.quaternion)
    cam.lookAt(w.jet.root.localToWorld(look))
  }},
  // 5 · out through the window: chase the airliner as it banks onto the final approach, runway lights far ahead.
  {from: 29, to: 35, dusk: 0.55, run(w, cam, s, t) {
    w.seat.visible = true
    w.jet.root.visible = true
    w.jet.gear.visible = s > 0.5
    const d = lerp(6400, 6400 - 75 * 6, s)
    const z = TOUCHDOWN_Z + d, side = 520 * (1 - ease(s)) ** 1.5
    const bank = -0.35 * (1 - ease(s))
    pose(w, v(SITE.runway.x + side, 30 + d * GLIDE, z), -0.18 * (1 - s), -0.03, bank)
    const swing = ease(s)
    cam.position.copy(onJet(w, lerp(44, 30, swing), lerp(12, 7, swing), lerp(62, 75, swing)))
    cam.up.set(0, 1, 0)
    cam.lookAt(onJet(w, -6, 2, -40 - 60 * s))
    cam.position.y += Math.sin(t * 1.3) * 0.4
  }},
  // 6 · touchdown seen from beside the runway: wheels, smoke, the airliner rolling past the low camera.
  {from: 35, to: 43, dusk: 0.8, caption: {title: '两江国际机场', sub: '桂林 · 临桂'}, captionFrom: 36, run(w, cam, s, t) {
    w.jet.root.visible = true
    w.jet.gear.visible = true
    const local = t - 39 // seconds since touchdown
    let along: number, height: number, pitch: number
    if (local < 0) {
      along = -local * APPROACH_SPEED
      const glide = along * GLIDE
      height = glide * (along < 260 ? 0.25 + 0.75 * (along / 260) ** 2 : 1)
      pitch = -0.03 - 0.07 * (1 - Math.min(1, along / 260))
    } else {
      along = -(APPROACH_SPEED * local - 3.2 * local * local)
      height = 0
      pitch = -0.1 * Math.max(0, 1 - local / 1.6)
    }
    pose(w, v(SITE.runway.x, height, TOUCHDOWN_Z + along), 0, pitch, 0)
    const left = onJet(w, -2.6, 0, 1.5), right = onJet(w, 2.6, 0, 1.5)
    w.puffs.update(local, left, right)
    cam.position.set(SITE.runway.x + 46, 1.6, TOUCHDOWN_Z - 70)
    const target = onJet(w, 0, 3.5, 0)
    cam.lookAt(target.x, lerp(target.y, 3, 0.3), target.z)
  }},
  // 7 · the terminal from the arrivals kerb; the sign lights up as the camera pushes in.
  {from: 43, to: 50, dusk: 0.9, run(w, cam, s) {
    w.jet.root.visible = false
    w.puffs.update(-1, v(0, 0, 0), v(0, 0, 0))
    const t = SITE.terminal, k = ease(s)
    cam.position.set(t.x + 190 - 80 * k, 6 + 3 * k, t.z + 70 - 60 * k)
    cam.lookAt(t.x + 51, 15 + 1 * k, t.z + 4 - 4 * k)
    const lit = Math.min(1, Math.max(0, (s - 0.25) / 0.2))
    ;(w.port.sign.material as T.MeshBasicMaterial).color.setScalar(0.33 + 0.67 * lit)
  }},
  // 8 · hand-over: the overlay fades to the live game, standing at the arrivals door.
  {from: 50, to: FILM_SECONDS, dusk: 0.9, run(w, cam, s) {
    const t = SITE.terminal
    cam.position.set(t.x + 110, 9, t.z + 10)
    cam.lookAt(t.x + 51, 16, t.z)
  }},
]

/** Wordmark at 0–3 s, black dips between cuts. */
function frameInfo(t: number): FilmFrame {
  const shot = SHOTS.find(s => t >= s.from && t < s.to) ?? SHOTS[SHOTS.length - 1]
  const wordmark = t < 3 ? Math.min(1, t / 0.8) * Math.min(1, (3 - t) / 0.6) : 0
  let fade = t < 3 ? 1 : 0
  // Soft dips to black between shots; the three town shots are hard cuts.
  const hard = new Set([13, 16])
  if (t >= 3.6) {
    const since = t - shot.from, left = shot.to - t
    if (!hard.has(shot.from) && since < 0.25) fade = 1 - since / 0.25
    if (!hard.has(shot.to) && shot.to < FILM_SECONDS && left < 0.25) fade = Math.max(fade, 1 - left / 0.25)
  } else if (t >= 3) fade = 1 - (t - 3) / 0.6
  if (t > FILM_SECONDS - 3) fade = Math.max(fade, Math.min(1, (t - (FILM_SECONDS - 3)) / 2.5))
  const from = shot.captionFrom ?? shot.from
  const caption = shot.caption && t > from + 0.4 && t < shot.to - 0.4 ? shot.caption : null
  return {caption, fade: Math.max(0, Math.min(1, fade)), wordmark}
}

export type Film = {
  render(t: number): FilmFrame
  resize(width: number, height: number): void
  setCharacter(model: T.Object3D): void
  dispose(): void
  stats(): {calls: number; triangles: number}
}

export function createFilm(canvas: HTMLCanvasElement, coarse: boolean): Film {
  const renderer = new T.WebGLRenderer({canvas, antialias: !coarse, stencil: false, powerPreference: 'high-performance'})
  renderer.outputColorSpace = T.SRGBColorSpace
  renderer.toneMapping = T.ACESFilmicToneMapping
  renderer.toneMappingExposure = 1.05
  renderer.setClearColor(0x000000)
  const world = buildWorld()
  const camera = new T.PerspectiveCamera(45, 1, 0.05, 32000)
  let dpr = Math.min(devicePixelRatio || 1, coarse ? 1.5 : 2)
  function resize(width: number, height: number) {
    // Cap the backing store at about 1.6 MP so a 3× phone does not draw 9 MP for a film.
    dpr = Math.min(devicePixelRatio || 1, coarse ? 1.5 : 2, Math.sqrt(1.6e6 / Math.max(1, width * height)))
    renderer.setPixelRatio(dpr)
    renderer.setSize(width, height, false)
    camera.aspect = width / Math.max(1, height)
    camera.updateProjectionMatrix()
  }
  let character: T.Object3D | undefined
  return {
    render(t) {
      const shot = SHOTS.find(s => t >= s.from && t < s.to) ?? SHOTS[SHOTS.length - 1]
      const s = Math.min(1, Math.max(0, (t - shot.from) / (shot.to - shot.from)))
      world.setDusk(shot.dusk)
      const fov = shot.fov ?? 45
      // Narrow screens (portrait phones) keep the horizontal framing.
      const wide = Math.max(1, 1.6 / camera.aspect)
      const want = Math.min(80, (2 * Math.atan(Math.tan((fov * Math.PI) / 360) * wide) * 180) / Math.PI)
      if (camera.fov !== want) { camera.fov = want; camera.updateProjectionMatrix() }
      camera.up.set(0, 1, 0)
      shot.run(world, camera, s, t)
      renderer.render(world.scene, camera)
      return frameInfo(t)
    },
    resize,
    setCharacter(model) {
      character = model
      // Seated in the window seat (row z = 0, x = -1.35), facing the nose, head turned to the window.
      model.position.set(-1.3, 3.08, 0.07)
      // Shoulders half-turned to the window, head the rest of the way: the face looks straight out at the camera.
      model.rotation.y = Math.PI - 0.6
      world.seat.add(model)
    },
    dispose() {
      // The character shares cached avatar parts with the game: take it out before freeing the film's own scene.
      if (character) character.removeFromParent()
      world.scene.traverse(node => {
        const mesh = node as T.Mesh
        mesh.geometry?.dispose()
        const material = mesh.material as T.Material | T.Material[] | undefined
        if (Array.isArray(material)) material.forEach(m => m.dispose())
        else material?.dispose()
      })
      world.port.signTex.dispose()
      renderer.dispose()
      renderer.forceContextLoss()
    },
    stats: () => ({calls: renderer.info.render.calls, triangles: renderer.info.render.triangles}),
  }
}
