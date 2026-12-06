import * as T from 'three'
import {mergeGeometries} from 'three/addons/utils/BufferGeometryUtils.js'
import {airlinerLook} from './look/airport'

// A movable airliner in the live world (IDOK-1076): the arrival film flies it down Liangjiang's real runway. Same
// livery as the parked `airliner` props (airport-props.ts: white body, teal cheatline and fin, silver wings), modelled
// finer because the camera gets within a few metres of it. Nose toward local -z, wheels at y = 0 when the gear is down,
// metres. Vertex colours, one material in the look/ system, three draw calls (body, gear, reverser doors) plus lights.

const LIVERY = {white: '#e2e5e2', belly: '#cfd4d5', teal: '#248e92', silver: '#d0d5d6', glass: '#2a3c48', tire: '#364046'}
const C = (hex: string) => new T.Color(hex)

/** Cabin window rows in airliner-local z; the film's cabin sits on row 0. */
export const WINDOW_PITCH = 0.95
export const WINDOW_Z0 = -0.125
/** Where the window seat's passenger sits (local), and the window they look out of. */
export const SEAT = {x: -1.3, y: 3.08, z: 0.07 - 0.125}
export const WINDOW = new T.Vector3(-1.9, 4.72, WINDOW_Z0)

function paint(geo: T.BufferGeometry, color: T.Color | ((x: number, y: number, z: number) => T.Color)) {
  const g = geo.index ? geo.toNonIndexed() : geo
  const pos = g.attributes.position, colors = new Float32Array(pos.count * 3)
  for (let i = 0; i < pos.count; i++) {
    const c = typeof color === 'function' ? color(pos.getX(i), pos.getY(i), pos.getZ(i)) : color
    colors.set([c.r, c.g, c.b], i * 3)
  }
  g.setAttribute('color', new T.BufferAttribute(colors, 3))
  if (g.attributes.uv) g.deleteAttribute('uv')
  g.computeVertexNormals()
  return g
}

function box(w: number, h: number, d: number, x: number, y: number, z: number, color: string, ry = 0) {
  const g = new T.BoxGeometry(w, h, d)
  if (ry) g.rotateY(ry)
  g.translate(x, y, z)
  return paint(g, C(color))
}

function merged(parts: T.BufferGeometry[]) {
  const g = mergeGeometries(parts, false)!
  for (const p of parts) p.dispose()
  return g
}

/** Interior light baked into vertex colours (the cabin must not add a light to the city scene: every lit material would recompile). */
function shade(geo: T.BufferGeometry) {
  const n = geo.attributes.normal, c = geo.attributes.color
  for (let i = 0; i < n.count; i++) {
    const k = 0.62 + 0.38 * Math.max(0, n.getY(i) * 0.6 + n.getX(i) * 0.3 + 0.4)
    c.setXYZ(i, c.getX(i) * k, c.getY(i) * k, c.getZ(i) * k)
  }
  return geo
}

export type Airliner = {
  root: T.Group
  /** 0 = retracted, 1 = down and locked. */
  setGear(k: number): void
  /** Thrust reverser doors, 0 = stowed, 1 = deployed. */
  setReverse(k: number): void
  /** Nav/beacon/landing lights on or off. */
  setLights(on: boolean): void
  /** Local point → world (call after the root is posed). */
  local(x: number, y: number, z: number, out?: T.Vector3): T.Vector3
  dispose(): void
}

export function createAirliner(): Airliner {
  const g: T.BufferGeometry[] = []
  // Fuselage: a lathe along z (nose cone, cylinder, tapered tail).
  const profile: T.Vector2[] = []
  const lathe = [[0, 0], [0.35, 0.03], [0.75, 0.09], [0.92, 0.16], [1, 0.24], [1, 0.72], [0.9, 0.84], [0.62, 0.95], [0.25, 1]]
  for (const [r, t] of lathe) profile.push(new T.Vector2(r * 2.05 + 0.001, t * 38))
  const body = new T.LatheGeometry(profile, 18).rotateX(Math.PI / 2)
  body.translate(0, 4.2, -19)
  g.push(paint(body, (x, y) => (y < 3.4 ? C(LIVERY.belly) : y > 4.25 && y < 4.62 && Math.abs(x) > 1.3 ? C(LIVERY.teal) : C(LIVERY.white))))
  const slab = (pts: number[][], thick: number, color: string) => {
    const s = new T.Shape(pts.map(([x, z]) => new T.Vector2(x, z)))
    return paint(new T.ExtrudeGeometry(s, {depth: thick, bevelEnabled: false}).rotateX(Math.PI / 2), C(color))
  }
  for (const side of [-1, 1]) {
    const wing = slab([[0, -3], [side * 17, 5], [side * 17, 7.2], [0, 4.5]], 0.45, LIVERY.silver)
    wing.rotateZ(side * 0.07)
    wing.translate(0, 3.4, 0)
    g.push(wing)
    g.push(box(0.25, 2.2, 1.6, side * 17.1, 4.9, 6.2, LIVERY.teal))
    const stab = slab([[0, 13.5], [side * 6.5, 17.5], [side * 6.5, 18.6], [0, 17.6]], 0.25, LIVERY.white)
    stab.translate(0, 5.2, 0)
    g.push(stab)
    const nacelle = new T.CylinderGeometry(1.05, 0.85, 4.2, 16).rotateX(Math.PI / 2)
    nacelle.translate(side * 6, 2.3, -0.6)
    g.push(paint(nacelle, (_x, y) => C(y > 2.9 ? LIVERY.teal : LIVERY.silver)))
    const intake = new T.CircleGeometry(0.85, 16).rotateY(Math.PI)
    intake.translate(side * 6, 2.3, -2.72)
    g.push(paint(intake, C(LIVERY.tire)))
    g.push(box(0.3, 1.0, 2.2, side * 6, 3.2, 0.2, LIVERY.silver))
  }
  const finShape = new T.Shape([new T.Vector2(12, 0), new T.Vector2(17.2, 7.5), new T.Vector2(19.2, 7.5), new T.Vector2(18.8, 0)])
  g.push(paint(new T.ExtrudeGeometry(finShape, {depth: 0.35, bevelEnabled: false}).rotateY(-Math.PI / 2).translate(0.17, 5.6, 0), C(LIVERY.teal)))
  for (const side of [-1, 1]) g.push(box(0.6, 0.35, 0.8, side * 0.65, 5.15, -16.6, LIVERY.glass, side * 0.35))
  // Painted window dashes between the real openings (the openings are cut by the shader below).
  for (let k = -13; k <= 12; k++) for (const side of [-1, 1]) {
    const z = WINDOW_Z0 + k * WINDOW_PITCH
    if (Math.abs(z) < 0.6) continue
    g.push(box(0.04, 0.3, 0.2, side * 1.99, 4.72, z, LIVERY.glass))
  }
  const skin = airlinerLook(new T.MeshStandardMaterial({vertexColors: true, flatShading: true}))
  // The window-seat row (z ≈ WINDOW_Z0 ± 1 pitch) has real openings, so the cabin camera looks out at the city.
  const look = skin.onBeforeCompile
  skin.onBeforeCompile = (shader, renderer) => {
    look(shader, renderer)
    shader.vertexShader = shader.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vSkin;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvSkin = position;')
    shader.fragmentShader = shader.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec3 vSkin;')
      .replace('void main() {', `void main() {
  if (vSkin.x < -1.6 && vSkin.x > -2.2 && abs(vSkin.z - ${WINDOW_Z0.toFixed(3)}) < 1.5) {
    float dz = mod(vSkin.z - ${WINDOW_Z0.toFixed(3)} + ${(WINDOW_PITCH / 2).toFixed(3)}, ${WINDOW_PITCH.toFixed(3)}) - ${(WINDOW_PITCH / 2).toFixed(3)};
    float dy = vSkin.y - 4.72;
    if (dz * dz / 0.0225 + dy * dy / 0.0784 < 1.0) discard;
  }`)
  }
  skin.customProgramCacheKey = () => 'guilinol-airliner-livery-windows'
  const plane = new T.Mesh(merged(g), skin)
  plane.name = 'Airliner'
  // Landing gear: struts swing up into the belly as k goes to 0.
  const gearParts: T.BufferGeometry[] = []
  const leg = (x: number, z: number) => {
    gearParts.push(box(0.22, 2.4, 0.22, x, 1.9, z, LIVERY.silver))
    for (const dx of [-0.32, 0.32]) {
      const w = new T.CylinderGeometry(0.55, 0.55, 0.35, 14).rotateZ(Math.PI / 2)
      w.translate(x + dx, 0.55, z)
      gearParts.push(paint(w, C(LIVERY.tire)))
    }
  }
  const mains = new T.Group(), nose = new T.Group()
  leg(-2.6, 1.5); leg(2.6, 1.5)
  const mainGeo = merged(gearParts.splice(0))
  leg(0, -14)
  const noseGeo = merged(gearParts.splice(0))
  // Pivot each gear about its top (y = 3.1) so it folds into the fuselage.
  mainGeo.translate(0, -3.1, -1.5); noseGeo.translate(0, -3.1, 14)
  const mainMesh = new T.Mesh(mainGeo, skin), noseMesh = new T.Mesh(noseGeo, skin)
  mains.position.set(0, 3.1, 1.5); nose.position.set(0, 3.1, -14)
  mains.add(mainMesh); nose.add(noseMesh)
  // Reverser doors: two plates per engine that open out of the nacelle's rear half.
  const doors: T.BufferGeometry[] = []
  for (const side of [-1, 1]) for (const up of [-1, 1]) doors.push(box(1.5, 0.08, 1.2, side * 6, 2.3 + up * 0.92, 0.9, LIVERY.silver))
  const reverser = new T.Mesh(merged(doors), skin)
  reverser.visible = false
  // Nav lights (red left, green right, white tail), beacon, and the landing lights in the wing roots.
  const bulbs = new T.Group()
  const bulb = (color: string, x: number, y: number, z: number, r = 0.22) => {
    const m = new T.Mesh(new T.SphereGeometry(r, 8, 6), new T.MeshBasicMaterial({color, toneMapped: false, fog: false}))
    m.position.set(x, y, z)
    bulbs.add(m)
    return m
  }
  bulb('#ff4a3d', -17.2, 4.95, 6.4); bulb('#5bff7a', 17.2, 4.95, 6.4); bulb('#ffffff', 0, 13.1, 19.1)
  const beacon = bulb('#ff3a2a', 0, 6.3, 0, 0.26)
  for (const side of [-1, 1]) bulb('#fff4dc', side * 2.4, 3.3, -2.6, 0.32)
  const root = new T.Group()
  root.name = 'Arrival airliner'
  root.add(plane, mains, nose, reverser, bulbs)
  let lightsOn = true
  return {
    root,
    setGear(k) {
      const fold = (1 - Math.min(1, Math.max(0, k))) * (Math.PI / 2)
      mains.rotation.x = -fold; nose.rotation.x = fold
      mains.visible = nose.visible = k > 0.02
    },
    setReverse(k) { reverser.visible = k > 0.05; reverser.position.z = 0.9 * k },
    setLights(on) {
      lightsOn = on
      bulbs.visible = on
    },
    local(x, y, z, out = new T.Vector3()) {
      // The beacon blinks with whoever asks for a point this frame (cheap and good enough for a film).
      if (lightsOn) beacon.visible = (performance.now() % 1200) < 160
      return root.localToWorld(out.set(x, y, z))
    },
    dispose() {
      root.traverse(node => {
        const mesh = node as T.Mesh
        mesh.geometry?.dispose()
        const material = mesh.material as T.Material | undefined
        material?.dispose()
      })
      root.removeFromParent()
    },
  }
}

/** A short cabin around the left window seat (row z = WINDOW_Z0): wall panels with window openings, seats, bins. */
export function createCabin() {
  const group = new T.Group()
  const g: T.BufferGeometry[] = []
  g.push(box(0.1, 2.2, 6, 1.6, 4.3, 0, '#ece9e2'))
  // Ceiling narrower than the fuselage at that height, so it never shows through the skin in the outside window shot.
  g.push(box(2.6, 0.1, 6, 0, 5.82, 0, '#f4f2ec'))
  g.push(box(0.1, 0.65, 6, -1.7, 3.45, 0, '#5d6a72'))
  const windowShape = (r: number) => {
    const p = new T.Path()
    p.absarc(0, 0.22, r, 0, Math.PI, false)
    p.absarc(0, -0.08, r, Math.PI, Math.PI * 2, false)
    return p
  }
  for (let k = -3; k <= 3; k++) {
    const panel = new T.Shape([new T.Vector2(-0.475, -0.9), new T.Vector2(0.475, -0.9), new T.Vector2(0.475, 0.62), new T.Vector2(-0.475, 0.62)])
    panel.holes.push(windowShape(0.17))
    const wall = new T.ExtrudeGeometry(panel, {depth: 0.08, bevelEnabled: false, curveSegments: 10})
    wall.rotateY(Math.PI / 2).translate(-1.7, 4.65, k * WINDOW_PITCH)
    g.push(paint(wall, C('#f1efe9')))
    const ring = new T.Shape()
    ring.absarc(0, 0.22, 0.23, 0, Math.PI, false)
    ring.absarc(0, -0.08, 0.23, Math.PI, Math.PI * 2, false)
    ring.holes.push(windowShape(0.17))
    g.push(paint(new T.ExtrudeGeometry(ring, {depth: 0.05, bevelEnabled: false, curveSegments: 10}).rotateY(Math.PI / 2).translate(-1.64, 4.65, k * WINDOW_PITCH), C('#d9d6ce')))
    // Window shade, pulled up.
    g.push(box(0.03, 0.1, 0.36, -1.58, 5.06, k * WINDOW_PITCH, '#c8c4ba'))
  }
  // Overhead bins, a lit strip under them and the passenger service units.
  g.push(box(0.75, 0.42, 6, -1.0, 5.5, 0, '#f4f2ec'))
  g.push(box(0.04, 0.05, 6, -0.6, 5.28, 0, '#ffe7b8'))
  g.push(box(0.75, 0.42, 6, 1.0, 5.5, 0, '#f4f2ec'))
  for (const z of [-1.9, -0.95, 0, 0.95, 1.9]) {
    for (const x of [-1.35, -0.85, -0.35, 0.45, 0.95]) {
      // The window seat one row ahead stays empty: the film's camera sits there.
      if (z === -0.95 && x === -1.35) continue
      g.push(box(0.46, 0.14, 0.48, x, 3.45, z + 0.05, '#2c6f74'))
      g.push(box(0.46, 0.72, 0.12, x, 3.88, z + 0.32, '#2c6f74'))
      g.push(box(0.44, 0.18, 0.13, x, 4.3, z + 0.31, '#e9e4d8'))
    }
    g.push(box(0.06, 0.08, 1.9, -1.55, 3.6, z, '#8a9397'))
  }
  g.push(box(3.2, 0.04, 6, 0, 3.06, 0, '#4c565c'))
  g.push(box(0.5, 0.02, 6, 0.05, 3.09, 0, '#7b3d36'))
  const mesh = new T.Mesh(shade(merged(g)), new T.MeshBasicMaterial({vertexColors: true}))
  mesh.name = 'Arrival cabin'
  group.add(mesh)
  group.position.z = WINDOW_Z0
  return group
}

/** Tyre smoke at touchdown: a few grey puffs per main gear, rising and drifting back from the wheels. */
export function createTouchdownSmoke() {
  const count = 40
  const material = new T.MeshLambertMaterial({color: '#e6e2da', transparent: true, opacity: 0.55, depthWrite: false, flatShading: true})
  const mesh = new T.InstancedMesh(new T.IcosahedronGeometry(1, 1), material, count)
  mesh.frustumCulled = false
  mesh.name = 'Touchdown smoke'
  const seed = Array.from({length: count}, (_, i) => {
    let s = (i * 2654435761) >>> 0
    return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296)
  })
  const puffs = Array.from({length: count}, (_, i) => ({t0: (i % 20) * 0.045, side: i < 20 ? -1 : 1, r: seed[i]}))
  const dummy = new T.Object3D(), back = new T.Vector3()
  /** age: seconds since touchdown; left/right: main gear contact points; backDir: unit vector toward the tail. */
  function update(age: number, left: T.Vector3, right: T.Vector3, backDir: T.Vector3) {
    mesh.visible = age >= 0 && age < 3.4
    if (!mesh.visible) return
    puffs.forEach((p, i) => {
      const a = age - p.t0
      if (a < 0 || a > 2.8) dummy.scale.setScalar(0.0001)
      else {
        const at = p.side < 0 ? left : right
        const r = p.r
        back.copy(backDir).multiplyScalar(4 + a * 7 + p.t0 * 30)
        dummy.position.set(at.x + back.x + (r() - 0.5) * 1.4, at.y + 0.5 + a * 1.2, at.z + back.z + (r() - 0.5) * 1.4)
        dummy.scale.setScalar(0.5 + a * 2.4)
      }
      dummy.updateMatrix()
      mesh.setMatrixAt(i, dummy.matrix)
    })
    mesh.instanceMatrix.needsUpdate = true
    material.opacity = 0.6 * Math.max(0, 1 - Math.max(0, age - 0.7) / 2.4)
  }
  return {mesh, update, dispose() { mesh.geometry.dispose(); material.dispose(); mesh.removeFromParent() }}
}
