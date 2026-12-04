import * as T from 'three'
import {mergeGeometries} from 'three/addons/utils/BufferGeometryUtils.js'

// Arrival film scenery (IDOK-904). One small procedural world, independent of the streamed city: a dusk sky, cloud
// deck, a Li River ribbon through karst towers, three town vignettes (象鼻山 · 解放桥 · 十字街), an airliner with a
// cabin you can sit in, and Liangjiang's runway and terminal. Low-poly, vertex colours, flat shading (docs/style.md,
// 青绿山水); no textures except the terminal sign, so it costs a few MB of GPU memory and ~40 draw calls.

export const RIVER_X = (z: number) => 260 * Math.sin(z / 1400) + 120 * Math.sin(z / 530 + 1.3)

/** Places in the film world (metres; y up, the river flows along z). */
export const SITE = {
  elephant: new T.Vector3(RIVER_X(-1800) + 95, 0, -1800),
  bridge: new T.Vector3(RIVER_X(-600), 0, -600),
  street: new T.Vector3(RIVER_X(500) - 420, 0, 500),
  /** Runway threshold; the runway runs along -z from here. */
  runway: new T.Vector3(-2600, 0, 3600),
  runwayLength: 2800,
  terminal: new T.Vector3(-2600 + 330, 0, 3600 - 1500),
}

const C = (hex: string) => new T.Color(hex)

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

function box(w: number, h: number, d: number, x: number, y: number, z: number, color: string | T.Color, ry = 0) {
  const g = new T.BoxGeometry(w, h, d)
  if (ry) g.rotateY(ry)
  g.translate(x, y, z)
  return paint(g, typeof color === 'string' ? C(color) : color)
}

function merged(parts: T.BufferGeometry[]) {
  const g = mergeGeometries(parts, false)!
  for (const p of parts) p.dispose()
  return g
}

function rand(seed: number) {
  let s = seed >>> 0
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296)
}

// ---------------------------------------------------------------- sky

function sky() {
  const material = new T.ShaderMaterial({
    side: T.BackSide, depthWrite: false, fog: false,
    uniforms: {
      uZenith: {value: C('#5f7ea4')}, uHorizon: {value: C('#f3c497')}, uSun: {value: C('#ffb066')},
      uSunDir: {value: new T.Vector3(-0.8, 0.08, 0.6).normalize()}, uNight: {value: 0},
    },
    vertexShader: `varying vec3 vDir;void main(){vDir=normalize(position);gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);gl_Position.z=gl_Position.w;}`,
    fragmentShader: `uniform vec3 uZenith,uHorizon,uSun,uSunDir;uniform float uNight;varying vec3 vDir;
      void main(){float h=clamp(vDir.y,-.2,1.);vec3 c=mix(uHorizon,uZenith,pow(clamp(h,0.,1.),.55));
        float s=max(dot(vDir,uSunDir),0.);c+=uSun*(pow(s,8.)*.55+pow(s,180.)*1.6);
        c=mix(c,vec3(.05,.08,.14)+uHorizon*.12*(1.-h),uNight);gl_FragColor=vec4(c,1.);}`,
  })
  const mesh = new T.Mesh(new T.SphereGeometry(30000, 32, 16), material)
  mesh.frustumCulled = false
  mesh.renderOrder = -1
  return {mesh, material}
}

// ---------------------------------------------------------------- land

/** One karst tower: a bulging lathe with jittered rings, foot olive → green body → grey limestone streaks. */
function karst(seed: number) {
  const r = rand(seed)
  const profile: T.Vector2[] = []
  const steps = 9
  for (let i = 0; i <= steps; i++) {
    const t = i / steps
    // Steep tower with a rounded crown and a short skirt at the foot (Guilin fenglin, not hills).
    const crown = Math.pow(Math.max(0, 1 - Math.pow(t, 3.2)), 0.55)
    const skirt = 1 + 0.45 * Math.max(0, 0.18 - t) / 0.18
    profile.push(new T.Vector2(i === steps ? 0.001 : 0.5 * crown * skirt * (0.9 + 0.2 * r()), t))
  }
  const g = new T.LatheGeometry(profile, 7)
  const pos = g.attributes.position
  for (let i = 0; i < pos.count; i++) {
    const y = pos.getY(i)
    const k = 0.14 * Math.sin(pos.getX(i) * 7 + seed) * Math.cos(pos.getZ(i) * 5 + seed * 2)
    pos.setX(i, pos.getX(i) * (1 + k))
    pos.setZ(i, pos.getZ(i) * (1 - k))
    if (y > 0.05 && y < 0.98) pos.setY(i, y + 0.03 * Math.sin(i * 1.7 + seed))
  }
  const foot = C('#5d6b3e'), body = C('#3a6334'), lit = C('#62873f'), rock = C('#bab8ae'), stain = C('#57544c')
  return paint(g, (x, y, z) => {
    const c = foot.clone().lerp(body, Math.min(1, y / 0.18))
    const face = Math.sin(Math.atan2(z, x) * 3 + seed)
    if (y > 0.35 && face > 0.55) c.lerp(rock, 0.7).lerp(stain, (1 - y) * 0.35)
    else if (y > 0.6) c.lerp(lit, 0.45)
    return c
  })
}

function peaks(avoid: (x: number, z: number) => boolean) {
  const shapes = [karst(1), karst(2), karst(3), karst(4)]
  const material = new T.MeshLambertMaterial({vertexColors: true, flatShading: true})
  const r = rand(904)
  const group = new T.Group()
  const dummy = new T.Object3D()
  const meshes = shapes.map(g => new T.InstancedMesh(g, material, 120))
  const counts = [0, 0, 0, 0]
  for (let tries = 0, placed = 0; tries < 6000 && placed < 470; tries++) {
    const z = -7000 + r() * 19000
    const x = RIVER_X(z) + (r() - 0.5) * 9000
    const clear = Math.abs(x - RIVER_X(z))
    if (clear < 170 || avoid(x, z)) continue
    const height = 110 + r() * 200 + (clear > 2500 ? r() * 140 : 0)
    const width = height * (0.5 + r() * 0.35)
    dummy.position.set(x, -4, z)
    dummy.scale.set(width, height, width * (0.8 + r() * 0.4))
    dummy.rotation.set(0, r() * 6.28, (r() - 0.5) * 0.08)
    dummy.updateMatrix()
    const k = placed % 4
    if (counts[k] >= 120) continue
    meshes[k].setMatrixAt(counts[k]++, dummy.matrix)
    placed++
  }
  meshes.forEach((m, i) => {
    m.count = counts[i]
    m.instanceMatrix.needsUpdate = true
    m.computeBoundingSphere()
    group.add(m)
  })
  return group
}

function land() {
  const group = new T.Group()
  const ground = new T.Mesh(
    paint(new T.PlaneGeometry(40000, 40000, 1, 1).rotateX(-Math.PI / 2), C('#7a8650')),
    new T.MeshLambertMaterial({vertexColors: true}),
  )
  ground.position.y = -0.5
  group.add(ground)
  // Fields: a scatter of flat, slightly different greens so the aerial reads as farmland, not felt.
  const r = rand(7)
  const fields: T.BufferGeometry[] = []
  const tones = ['#8aa37c', '#7d9361', '#94a06a', '#a3a874', '#6f8a5a']
  for (let i = 0; i < 700; i++) {
    const z = -6500 + r() * 18500, x = RIVER_X(z) + (r() - 0.5) * 6000
    if (Math.abs(x - RIVER_X(z)) < 120) continue
    const g = new T.PlaneGeometry(60 + r() * 140, 40 + r() * 110).rotateX(-Math.PI / 2).rotateY(r() * 3)
    g.translate(x, -0.3, z)
    fields.push(paint(g, C(tones[i % tones.length])))
  }
  group.add(new T.Mesh(merged(fields), new T.MeshLambertMaterial({vertexColors: true})))
  // The river: a ribbon following RIVER_X, jade water that catches the sunset.
  const pts: number[] = [], idx: number[] = []
  const steps = 260
  for (let i = 0; i <= steps; i++) {
    const z = -7000 + (19000 * i) / steps, x = RIVER_X(z), w = 95 + 25 * Math.sin(z / 900)
    const dx = (RIVER_X(z + 1) - x)
    const n = new T.Vector2(1, -dx).normalize()
    pts.push(x - n.x * w, 0, z - n.y * w, x + n.x * w, 0, z + n.y * w)
    if (i) idx.push(2 * i - 2, 2 * i - 1, 2 * i, 2 * i - 1, 2 * i + 1, 2 * i)
  }
  const river = new T.BufferGeometry()
  river.setAttribute('position', new T.Float32BufferAttribute(pts, 3))
  river.setIndex(idx)
  river.computeVertexNormals()
  const water = new T.MeshStandardMaterial({color: '#6c9c97', roughness: 0.18, metalness: 0.2, emissive: '#3c6660', side: T.DoubleSide})
  const riverMesh = new T.Mesh(river, water)
  riverMesh.position.y = 0.2
  group.add(riverMesh)
  return {group, water}
}

// ---------------------------------------------------------------- clouds

function clouds() {
  const r = rand(11)
  const parts: T.BufferGeometry[] = []
  for (let i = 0; i < 70; i++) {
    const cx = (r() - 0.5) * 14000, cz = -6000 + r() * 12000, cy = 1150 + r() * 400
    const puffs = 3 + Math.floor(r() * 4)
    for (let p = 0; p < puffs; p++) {
      const s = 90 + r() * 160
      const g = new T.IcosahedronGeometry(1, 1).scale(s * (1.4 + r()), s * 0.45, s)
      g.translate(cx + (p - puffs / 2) * s * 1.3, cy + r() * 30, cz + (r() - 0.5) * s)
      parts.push(paint(g, (x, y) => C('#fff4e6').lerp(C('#e3b8a0'), y < cy ? 0.55 : 0.05)))
    }
  }
  const mesh = new T.Mesh(merged(parts), new T.MeshLambertMaterial({vertexColors: true, flatShading: true, emissive: '#5a4a48', transparent: true, opacity: 0.92}))
  return mesh
}

// ---------------------------------------------------------------- town vignettes

function elephantHill() {
  const g: T.BufferGeometry[] = []
  const stone = (x: number, y: number, z: number) => C('#8f9a72').lerp(C('#bab8ae'), Math.max(0, Math.min(1, (y - 20) / 40)) * 0.6 + 0.15 * Math.sin(x * 0.3 + z))
  // Body (the elephant's back) and a half-ring for head + trunk standing in the water: the opening is the moon arch.
  const body = new T.IcosahedronGeometry(1, 2).scale(62, 40, 42)
  body.translate(-34, 22, 0)
  g.push(paint(body, stone))
  const arch = new T.TorusGeometry(24, 10, 8, 14, Math.PI)
  arch.scale(1, 1.15, 1.6)
  arch.translate(28, 0, 0)
  g.push(paint(arch, stone))
  const head = new T.IcosahedronGeometry(1, 2).scale(26, 18, 30)
  head.translate(8, 36, 0)
  g.push(paint(head, stone))
  for (const [x, y, sx] of [[-46, 56, 30], [-18, 52, 26], [10, 48, 18]]) {
    const bush = new T.IcosahedronGeometry(1, 1).scale(sx, 10, 26)
    bush.translate(x, y, 0)
    g.push(paint(bush, C('#3f6a3a')))
  }
  // Puxian pagoda on top.
  for (let i = 0; i < 4; i++) g.push(box(6 - i, 3, 6 - i, -30, 62 + i * 3, 0, i % 2 ? '#d9d2c0' : '#8b8778'))
  const mesh = new T.Mesh(merged(g), new T.MeshLambertMaterial({vertexColors: true, flatShading: true}))
  mesh.position.copy(SITE.elephant)
  mesh.rotation.y = Math.PI
  return mesh
}

function bridge(lamps: T.Vector3[]) {
  const g: T.BufferGeometry[] = []
  const span = 420
  g.push(box(18, 2, span, 0, 14, 0, '#c4bca8'))
  g.push(box(18.4, 1.2, span, 0, 12.6, 0, '#938d7e'))
  for (const side of [-1, 1]) {
    g.push(box(0.6, 1.2, span, side * 8.8, 15.6, 0, '#e9e5da'))
    for (let a = 0; a < 3; a++) {
      // Three arches per side, as segmented boxes.
      const cz = (a - 1) * 130
      for (let s = 0; s < 12; s++) {
        const t0 = s / 12, t1 = (s + 1) / 12
        const y0 = 13 * Math.sin(Math.PI * t0), y1 = 13 * Math.sin(Math.PI * t1)
        const z0 = cz - 60 + 120 * t0, z1 = cz - 60 + 120 * t1
        const len = Math.hypot(z1 - z0, y1 - y0)
        const seg = new T.BoxGeometry(1.4, 1.4, len)
        seg.rotateX(-Math.atan2(y1 - y0, z1 - z0))
        seg.translate(side * 7, (y0 + y1) / 2, (z0 + z1) / 2)
        g.push(paint(seg, C('#d8d2c1')))
      }
    }
    for (let z = -span / 2 + 10; z <= span / 2; z += 30) lamps.push(new T.Vector3(side * 8.8, 19, z))
  }
  for (const z of [-195, -65, 65, 195]) g.push(box(14, 14, 8, 0, 6, z, '#b5ae9c'))
  const mesh = new T.Mesh(merged(g), new T.MeshLambertMaterial({vertexColors: true, flatShading: true}))
  const at = SITE.bridge
  mesh.position.copy(at)
  // Across the river: rotate so the deck spans x.
  mesh.rotation.y = Math.PI / 2
  for (const lamp of lamps) lamp.applyAxisAngle(new T.Vector3(0, 1, 0), Math.PI / 2).add(at)
  return mesh
}

function street(lamps: T.Vector3[], windows: T.Vector3[]) {
  const r = rand(5)
  const g: T.BufferGeometry[] = []
  const at = SITE.street
  g.push(box(16, 0.2, 520, 0, 0.1, 0, '#5b5f61'))
  g.push(box(520, 0.21, 16, 0, 0.11, 0, '#5b5f61'))
  for (const [sx, sz] of [[1, 1], [1, -1], [-1, 1], [-1, -1]]) {
    for (let k = 0; k < 6; k++) {
      // Rows of shophouses along both streets: white walls, grey roofs, a few taller blocks behind.
      const along = 22 + k * 36 + r() * 6
      const h = 9 + r() * 14, w = 26 + r() * 8, d = 18 + r() * 8
      for (const axis of [0, 1]) {
        const x = axis ? sx * along : sx * (14 + d / 2), z = axis ? sz * (14 + d / 2) : sz * along
        const bw = axis ? w : d, bd = axis ? d : w
        g.push(box(bw, h, bd, x, h / 2, z, '#e9e5da'))
        g.push(box(bw + 1, 1.2, bd + 1, x, h + 0.6, z, '#646b6d'))
        const face = axis ? new T.Vector3(x, 0, z - sz * (bd / 2 + 0.05)) : new T.Vector3(x - sx * (bw / 2 + 0.05), 0, z)
        for (let f = 1; f < h / 3.2; f++) if (r() > 0.4) windows.push(face.clone().setY(f * 3.2).add(at))
        if (r() > 0.6) {
          const t = 30 + r() * 40
          g.push(box(bw * 0.8, t, bd * 0.8, x * 1.6, t / 2, z * 1.6, '#d6d3c9'))
        }
      }
    }
  }
  for (let z = -240; z <= 240; z += 22) for (const s of [-1, 1]) lamps.push(new T.Vector3(s * 9, 6, z).add(at), new T.Vector3(z, 6, s * 9).add(at))
  const mesh = new T.Mesh(merged(g), new T.MeshLambertMaterial({vertexColors: true, flatShading: true}))
  mesh.position.copy(at)
  return mesh
}

/** Warm points of light (lamps, lit windows, runway lights) as one Points cloud with a soft round sprite. */
function lights(points: T.Vector3[], colors: T.Color[], size: number) {
  const g = new T.BufferGeometry().setFromPoints(points)
  const c = new Float32Array(points.length * 3)
  points.forEach((_, i) => colors[i % colors.length].toArray(c, i * 3))
  g.setAttribute('color', new T.BufferAttribute(c, 3))
  const material = new T.ShaderMaterial({
    transparent: true, depthWrite: false, blending: T.AdditiveBlending,
    uniforms: {uSize: {value: size}, uGain: {value: 0}, uScale: {value: 400}},
    vertexShader: `uniform float uSize,uScale;attribute vec3 color;varying vec3 vColor;void main(){vColor=color;vec4 mv=modelViewMatrix*vec4(position,1.);
      gl_Position=projectionMatrix*mv;gl_PointSize=clamp(uSize*uScale/-mv.z,1.5,48.);}`,
    fragmentShader: `uniform float uGain;varying vec3 vColor;void main(){vec2 p=gl_PointCoord*2.-1.;float d=dot(p,p);if(d>1.)discard;
      gl_FragColor=vec4(vColor*uGain*(exp(-d*4.)+.35*exp(-d*.8)),1.);}`,
  })
  const mesh = new T.Points(g, material)
  mesh.frustumCulled = false
  return {mesh, material}
}

// ---------------------------------------------------------------- airliner

/** Cabin window rows in airliner-local z (the cabin's seat row sits on one of them). */
const WINDOW_PITCH = 0.95, WINDOW_Z0 = -0.125

const LIVERY = {white: '#eef0ee', belly: '#d4d8d9', teal: '#248e92', engine: '#c9ced0', glass: '#2a3c48', dark: '#364046'}

/** A ~40 m twin-engine airliner, nose toward -z, wheels at y = 0. Returns the body and its wheel group. */
function airliner(cabinGap = false) {
  const g: T.BufferGeometry[] = []
  // Fuselage: a lathe along z (nose cone, cylinder, tapered tail).
  const profile: T.Vector2[] = []
  const shape = [[0, 0], [0.35, 0.03], [0.75, 0.09], [0.92, 0.16], [1, 0.24], [1, 0.72], [0.9, 0.84], [0.62, 0.95], [0.25, 1]]
  for (const [r, t] of shape) profile.push(new T.Vector2(r * 2.05 + 0.001, t * 38))
  const body = new T.LatheGeometry(profile, 16).rotateX(Math.PI / 2)
  body.translate(0, 4.2, -19)
  g.push(paint(body, (x, y) => (y < 3.6 ? C(LIVERY.belly) : y > 4.25 && y < 4.75 && Math.abs(x) > 1.3 ? C(LIVERY.teal) : C(LIVERY.white))))
  // Wings with a little dihedral and sweep, winglets, horizontal stabiliser, fin.
  const slab = (pts: number[][], thick: number, color: string) => {
    const s = new T.Shape(pts.map(([x, z]) => new T.Vector2(x, z)))
    const geo = new T.ExtrudeGeometry(s, {depth: thick, bevelEnabled: false}).rotateX(Math.PI / 2)
    return paint(geo, C(color))
  }
  for (const side of [-1, 1]) {
    const wing = slab([[0, -3], [side * 17, 5], [side * 17, 7.2], [0, 4.5]], 0.45, LIVERY.engine)
    wing.rotateZ(side * 0.07)
    wing.translate(0, 3.4, 0)
    g.push(wing)
    const tip = box(0.25, 2.2, 1.6, side * 17.1, 4.9, 6.2, LIVERY.teal)
    g.push(tip)
    const stab = slab([[0, 13.5], [side * 6.5, 17.5], [side * 6.5, 18.6], [0, 17.6]], 0.25, LIVERY.white)
    stab.translate(0, 5.2, 0)
    g.push(stab)
    // Engines under the wings.
    const nacelle = new T.CylinderGeometry(1.05, 0.85, 4.2, 14).rotateX(Math.PI / 2)
    nacelle.translate(side * 6, 2.3, -0.6)
    g.push(paint(nacelle, C(LIVERY.engine)))
    const intake = new T.CircleGeometry(0.85, 14).rotateY(Math.PI)
    intake.translate(side * 6, 2.3, -2.72)
    g.push(paint(intake, C(LIVERY.dark)))
    g.push(box(0.3, 1.0, 2.2, side * 6, 3.2, 0.2, LIVERY.engine))
  }
  const finShape = new T.Shape([new T.Vector2(12, 0), new T.Vector2(17.2, 7.5), new T.Vector2(19.2, 7.5), new T.Vector2(18.8, 0)])
  const finGeo = new T.ExtrudeGeometry(finShape, {depth: 0.35, bevelEnabled: false}).rotateY(-Math.PI / 2).translate(0.17, 5.6, 0)
  g.push(paint(finGeo, C(LIVERY.teal)))
  // Cockpit windows.
  for (const side of [-1, 1]) g.push(box(0.6, 0.35, 0.8, side * 0.65, 5.15, -16.6, LIVERY.glass, side * 0.35))
  const skin = new T.MeshStandardMaterial({vertexColors: true, flatShading: true, roughness: 0.45, metalness: 0.15, side: T.DoubleSide})
  // Cabin windows are real openings cut in the skin (rows at z = WINDOW_Z0 + k · WINDOW_PITCH), so a camera outside
  // can look in at the passenger; a warm-lit lining behind them makes the row glow at dusk.
  skin.onBeforeCompile = shader => {
    shader.vertexShader = shader.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vSkin;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvSkin = position;')
    shader.fragmentShader = shader.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec3 vSkin;')
      .replace('void main() {', `void main() {
  if (abs(vSkin.x) > 1.6 && abs(vSkin.x) < 2.2 && vSkin.z > -12.5 && vSkin.z < 11.5) {
    float dz = mod(vSkin.z - ${WINDOW_Z0.toFixed(3)} + ${(WINDOW_PITCH / 2).toFixed(3)}, ${WINDOW_PITCH.toFixed(3)}) - ${(WINDOW_PITCH / 2).toFixed(3)};
    float dy = vSkin.y - 4.72;
    if (dz * dz / 0.0225 + dy * dy / 0.0784 < 1.0) discard;
  }`)
  }
  const plane = new T.Mesh(merged(g), skin)
  const lining: T.BufferGeometry[] = []
  for (const [from, to] of cabinGap ? [[-12.5, -4.6], [4.6, 11.5]] : [[-12.5, 11.5]]) {
    const tube = new T.CylinderGeometry(1.97, 1.97, to - from, 14, 1, true).rotateX(Math.PI / 2)
    tube.translate(0, 4.3, (from + to) / 2)
    lining.push(paint(tube, C('#e8c99a')))
  }
  const liningMesh = new T.Mesh(merged(lining), new T.MeshBasicMaterial({vertexColors: true, side: T.BackSide}))
  // Landing gear (separate so it can stay retracted in cruise).
  const gear: T.BufferGeometry[] = []
  const wheel = (x: number, z: number) => {
    gear.push(box(0.22, 2.4, 0.22, x, 1.9, z, LIVERY.engine))
    for (const dx of [-0.32, 0.32]) {
      const w = new T.CylinderGeometry(0.55, 0.55, 0.35, 12).rotateZ(Math.PI / 2)
      w.translate(x + dx, 0.55, z)
      gear.push(paint(w, C(LIVERY.dark)))
    }
  }
  wheel(-2.6, 1.5); wheel(2.6, 1.5); wheel(0, -14)
  const gearMesh = new T.Mesh(merged(gear), plane.material)
  const root = new T.Group()
  root.add(plane, gearMesh, liningMesh)
  // Nav and beacon lights.
  const nav = lights([new T.Vector3(-17.2, 3.9, 6.6), new T.Vector3(17.2, 3.9, 6.6), new T.Vector3(0, 6.4, 0), new T.Vector3(0, 13, 19)],
    [C('#ff4040'), C('#40ff70'), C('#ff3030'), C('#ffffff')], 1.2)
  nav.material.uniforms.uGain.value = 2.2
  root.add(nav.mesh)
  return {root, gear: gearMesh, plane}
}

/** The cabin around one window seat on the left side (x = -2), row at z = 0 of the airliner. */
function cabin() {
  const group = new T.Group()
  const g: T.BufferGeometry[] = []
  // Inner shell: floor, ceiling and the far wall as boxes; the near (left) wall is a row of window panels, so the
  // view out is open. Window centres sit between the fuselage's painted window dashes (rows at z = k · 0.95).
  // Everything stays inside the hull (radius 2.05 about y = 4.2) or it pokes through the skin in outside shots.
  g.push(box(0.1, 2.2, 9, 1.6, 4.3, 0, '#ece9e2'))
  g.push(box(2.2, 0.1, 9, 0, 5.82, 0, '#f4f2ec'))
  g.push(box(0.1, 0.65, 9, -1.7, 3.45, 0, '#5d6a72'))
  const windowShape = (r: number) => {
    const p = new T.Path()
    p.absarc(0, 0.22, r, 0, Math.PI, false)
    p.absarc(0, -0.08, r, Math.PI, Math.PI * 2, false)
    return p
  }
  for (let k = -4; k <= 4; k++) {
    const panel = new T.Shape([new T.Vector2(-0.475, -0.9), new T.Vector2(0.475, -0.9), new T.Vector2(0.475, 0.62), new T.Vector2(-0.475, 0.62)])
    panel.holes.push(windowShape(0.17))
    const wall = new T.ExtrudeGeometry(panel, {depth: 0.08, bevelEnabled: false, curveSegments: 10})
    wall.rotateY(Math.PI / 2).translate(-1.7, 4.65, k * 0.95)
    g.push(paint(wall, C('#f1efe9')))
    const ring = new T.Shape()
    ring.absarc(0, 0.22, 0.23, 0, Math.PI, false)
    ring.absarc(0, -0.08, 0.23, Math.PI, Math.PI * 2, false)
    ring.holes.push(windowShape(0.17))
    const frame = new T.ExtrudeGeometry(ring, {depth: 0.05, bevelEnabled: false, curveSegments: 10}).rotateY(Math.PI / 2).translate(-1.64, 4.65, k * 0.95)
    g.push(paint(frame, C('#d9d6ce')))
    g.push(box(0.03, 0.1, 0.36, -1.58, 5.06, k * 0.95, '#c8c4ba'))
  }
  // Overhead bins and a ceiling light strip.
  g.push(box(0.7, 0.4, 9, -1.0, 5.5, 0, '#f4f2ec'))
  g.push(box(0.04, 0.05, 9, -0.6, 5.3, 0, '#ffe7b8'))
  // Two rows of seats: teal cloth, headrest covers.
  for (const z of [-0.85, 0.0, 0.85]) {
    for (const x of [-1.35, -0.85, -0.35]) {
      g.push(box(0.46, 0.14, 0.48, x, 3.45, z + 0.05, '#2c6f74'))
      g.push(box(0.46, 0.72, 0.12, x, 3.88, z + 0.32, '#2c6f74'))
      g.push(box(0.44, 0.18, 0.13, x, 4.3, z + 0.31, '#e9e4d8'))
    }
    g.push(box(0.06, 0.08, 1.9, -1.55, 3.6, z, '#8a9397'))
  }
  g.push(box(2.8, 0.04, 9, 0, 3.06, 0, '#4c565c'))
  group.add(new T.Mesh(merged(g), new T.MeshLambertMaterial({vertexColors: true, flatShading: true})))
  const warm = new T.PointLight('#ffdcae', 6, 4, 1.2)
  warm.position.set(-0.9, 5.4, -0.3)
  group.add(warm)
  return group
}

// ---------------------------------------------------------------- airport

function signTexture() {
  const canvas = document.createElement('canvas')
  canvas.width = 1024
  canvas.height = 160
  const ctx = canvas.getContext('2d')!
  ctx.fillStyle = '#20262b'
  ctx.fillRect(0, 0, 1024, 160)
  ctx.fillStyle = '#ffffff'
  ctx.textAlign = 'center'
  ctx.font = '600 76px "PingFang SC","Noto Sans SC","Microsoft YaHei",sans-serif'
  ctx.fillText('桂林两江国际机场', 512, 86)
  ctx.font = '500 30px "Helvetica Neue",Arial,sans-serif'
  ctx.fillStyle = '#d7e3e4'
  ctx.fillText('GUILIN LIANGJIANG INTERNATIONAL AIRPORT', 512, 134)
  const texture = new T.CanvasTexture(canvas)
  texture.colorSpace = T.SRGBColorSpace
  texture.anisotropy = 4
  return texture
}

function airport(points: T.Vector3[], pointColors: T.Color[]) {
  const group = new T.Group()
  const g: T.BufferGeometry[] = []
  const {runway: th, runwayLength: L} = SITE
  // Runway: asphalt, threshold piano keys, centreline dashes, touchdown zone bars; taxiway and apron.
  g.push(box(60, 0.2, L, th.x, 0.1, th.z - L / 2, '#5b5f61'))
  g.push(box(160, 0.1, L + 400, th.x, 0.02, th.z - L / 2, '#8a9a6c'))
  for (let k = -6; k <= 6; k++) if (k) g.push(box(2, 0.22, 34, th.x + k * 4, 0.12, th.z - 25, '#eef0ee'))
  for (let z = 70; z < L - 60; z += 55) g.push(box(0.9, 0.22, 30, th.x, 0.12, th.z - z, '#eef0ee'))
  for (const z of [300, 450]) for (const s of [-1, 1]) g.push(box(4, 0.22, 45, th.x + s * 10, 0.12, th.z - z, '#eef0ee'))
  g.push(box(23, 0.18, L, th.x + 220, 0.09, th.z - L / 2, '#5a5d5e'))
  g.push(box(300, 0.16, 520, th.x + 420, 0.08, SITE.terminal.z - 20, '#7c7f7f'))
  // Edge lights every 60 m, threshold greens, approach lights out in the grass.
  for (let z = 0; z <= L; z += 60) for (const s of [-1, 1]) points.push(new T.Vector3(th.x + s * 31, 0.6, th.z - z)), pointColors.push(C('#ffe6b0'))
  for (let k = -7; k <= 7; k++) points.push(new T.Vector3(th.x + k * 4, 0.5, th.z + 2)), pointColors.push(C('#4cff7a'))
  for (let k = -7; k <= 7; k++) points.push(new T.Vector3(th.x + k * 4, 0.5, th.z - L - 2)), pointColors.push(C('#ff4a3a'))
  for (let d = 30; d <= 600; d += 30) {
    for (let k = -2; k <= 2; k++) points.push(new T.Vector3(th.x + k * 2.2, 1, th.z + d)), pointColors.push(C('#fff3d6'))
    if (d === 300) for (let k = -10; k <= 10; k++) points.push(new T.Vector3(th.x + k * 3, 1, th.z + d)), pointColors.push(C('#fff3d6'))
  }
  for (let z = 0; z <= L; z += 50) points.push(new T.Vector3(th.x + 220 + 12.5, 0.4, th.z - z)), pointColors.push(C('#3d8cff'))
  group.add(new T.Mesh(merged(g), new T.MeshLambertMaterial({vertexColors: true, flatShading: true})))

  // Terminal (T2, after the BIAD render): glazed hall under a white layered roof, landside facade toward +x.
  const t = SITE.terminal
  const hall: T.BufferGeometry[] = []
  const W = 90, D = 420, H = 18
  hall.push(box(W, 2, D, t.x, 1, t.z, '#c4cacb'))
  // Roof: three stepped shells, each a gentle arc in section.
  for (let layer = 0; layer < 3; layer++) {
    const arc = new T.CylinderGeometry(70 - layer * 10, 70 - layer * 10, D - layer * 70, 20, 1, true, -0.55, 1.1)
    arc.rotateX(Math.PI / 2).rotateY(0)
    arc.rotateZ(Math.PI / 2)
    arc.translate(t.x - 58 + layer * 4, H + 4 + layer * 3.5 - 62 + layer * 10, t.z)
    hall.push(paint(arc, C(layer === 2 ? '#e3e6e3' : '#f1f2ef')))
  }
  hall.push(box(W + 64, 1.8, D + 40, t.x + 20, H + 4.4, t.z, '#f1f2ef'))
  hall.push(box(2, 1.2, D + 40, t.x + W / 2 + 51, H + 3.2, t.z, '#d0d5d6'))
  for (let z = -D / 2; z <= D / 2; z += 36) if (Math.abs(z) > 50) hall.push(box(1.4, H + 4, 1.4, t.x + W / 2 + 44, (H + 4) / 2, t.z + z, '#d0d5d6'))
  for (let z = -D / 2; z <= D / 2; z += 15) hall.push(box(1.2, H, 1.2, t.x + W / 2 + 6, H / 2, t.z + z, '#d0d5d6'))
  // Canopy over the arrivals kerb, and the kerb road.
  hall.push(box(16, 0.8, D - 40, t.x + W / 2 + 12, 7, t.z, '#e9ebe8'))
  hall.push(box(30, 0.2, D + 200, t.x + W / 2 + 32, 0.1, t.z, '#4a4d50'))
  hall.push(box(1, 0.3, D, t.x + W / 2 + 17, 0.25, t.z, '#b8b4a8'))
  // Jet bridges reaching the apron (airside, -x).
  for (let k = -2; k <= 2; k++) {
    hall.push(box(28, 3, 3.2, t.x - W / 2 - 14, 5, t.z + k * 70, '#c4cacb'))
    hall.push(box(1, 5, 1, t.x - W / 2 - 26, 2.5, t.z + k * 70, '#9aa6aa'))
  }
  group.add(new T.Mesh(merged(hall), new T.MeshStandardMaterial({vertexColors: true, flatShading: true, roughness: 0.42, metalness: 0.18})))
  // Glazing: one emissive box per face so dusk shows a warm interior behind blue-grey glass.
  const glass = new T.MeshStandardMaterial({color: '#8fb0c0', roughness: 0.15, metalness: 0.3, emissive: '#ffcf8a', emissiveIntensity: 0})
  const glazing = new T.Mesh(new T.BoxGeometry(W, H - 2, D), glass)
  glazing.position.set(t.x, H / 2 + 1, t.z)
  group.add(glazing)
  // The sign over the main entrance.
  const signTex = signTexture()
  const sign = new T.Mesh(new T.PlaneGeometry(80, 12.5), new T.MeshBasicMaterial({map: signTex, color: '#555555'}))
  sign.position.set(t.x + W / 2 + 6.8, H + 0.5, t.z)
  sign.rotation.y = Math.PI / 2
  group.add(sign)
  // Parked airliners on the apron.
  return {group, glass, sign, signTex}
}

// ---------------------------------------------------------------- smoke

function smoke() {
  const count = 36
  const g = new T.IcosahedronGeometry(1, 1)
  const m = new T.MeshLambertMaterial({color: '#e6e2da', transparent: true, opacity: 0.55, depthWrite: false, flatShading: true})
  const mesh = new T.InstancedMesh(g, m, count)
  mesh.frustumCulled = false
  const puffs = Array.from({length: count}, (_, i) => ({t0: (i % 18) * 0.05, side: i < 18 ? -1 : 1, jitter: rand(i + 3)}))
  const dummy = new T.Object3D()
  /** age: seconds since touchdown; anchor: world positions of the two main gears. */
  function update(age: number, left: T.Vector3, right: T.Vector3) {
    puffs.forEach((p, i) => {
      const a = age - p.t0
      if (a < 0 || a > 2.6) {
        dummy.scale.setScalar(0.0001)
      } else {
        const at = p.side < 0 ? left : right
        const r = p.jitter
        dummy.position.set(at.x + (r() - 0.5) * 1.2, 0.6 + a * 1.4, at.z + 6 + a * 9 + p.t0 * 25)
        dummy.scale.setScalar(0.6 + a * 2.6)
      }
      dummy.updateMatrix()
      mesh.setMatrixAt(i, dummy.matrix)
    })
    mesh.instanceMatrix.needsUpdate = true
    m.opacity = 0.55 * Math.max(0, 1 - Math.max(0, age - 0.8) / 2)
  }
  return {mesh, update}
}

// ---------------------------------------------------------------- assemble

export function buildWorld() {
  const scene = new T.Scene()
  const fogColor = C('#e9cfae')
  scene.fog = new T.Fog(fogColor, 900, 9500)
  const skyDome = sky()
  scene.add(skyDome.mesh)
  const hemi = new T.HemisphereLight('#c9dcea', '#6f6a5e', 1.25)
  const sun = new T.DirectionalLight('#ffb066', 2.6)
  sun.position.set(-0.8, 0.25, 0.6)
  scene.add(hemi, sun)
  const runwayZone = (x: number, z: number) =>
    (Math.abs(x - (SITE.runway.x + 300)) < 900 && z < SITE.runway.z + 1300 && z > SITE.runway.z - SITE.runwayLength - 700) ||
    (Math.abs(x - SITE.runway.x - 250) < 750 && z >= SITE.runway.z && z < SITE.runway.z + 9000)
  const vignettes = (x: number, z: number) =>
    [SITE.elephant, SITE.bridge, SITE.street].some(s => Math.hypot(x - s.x, z - s.z) < 650)
  const ground = land()
  scene.add(ground.group, peaks((x, z) => runwayZone(x, z) || vignettes(x, z)), clouds())
  const lamps: T.Vector3[] = [], windows: T.Vector3[] = []
  scene.add(elephantHill(), bridge(lamps), street(lamps, windows))
  const runwayPts: T.Vector3[] = [], runwayColors: T.Color[] = []
  const port = airport(runwayPts, runwayColors)
  scene.add(port.group)
  const townLights = lights([...lamps, ...windows], [C('#ffb55e'), C('#ffd08a'), C('#ffc979')], 3)
  const fieldLights = lights(runwayPts, runwayColors, 2.2)
  scene.add(townLights.mesh, fieldLights.mesh)
  const jet = airliner(true)
  const seat = cabin()

  seat.position.z = -0.125
  jet.root.add(seat)
  scene.add(jet.root)
  const puffs = smoke()
  scene.add(puffs.mesh)
  // Two parked aircraft at the gates so the apron is not empty.
  for (const k of [-1, 1]) {
    const parked = airliner()
    parked.root.position.set(SITE.terminal.x - 110, 0, SITE.terminal.z + k * 70)
    parked.root.rotation.y = -Math.PI / 2
    parked.root.children.forEach(c => { if (c instanceof T.Points) c.visible = false })
    scene.add(parked.root)
  }
  /** 0 = golden dusk … 1 = blue hour with the lights on. */
  function setDusk(k: number) {
    skyDome.material.uniforms.uNight.value = k * 0.55
    sun.intensity = 2.6 * (1 - k * 0.7)
    hemi.intensity = 1.25 * (1 - k * 0.45)
    scene.fog!.color.copy(fogColor).lerp(C('#6f7690'), k * 0.8)
    townLights.material.uniforms.uGain.value = 0.25 + k * 1.6
    fieldLights.material.uniforms.uGain.value = 0.4 + k * 1.8
    port.glass.emissiveIntensity = 0.15 + k * 0.9
  }
  setDusk(0)
  return {scene, jet, seat, puffs, port, townLights, fieldLights, setDusk, water: ground.water}
}
export type IntroWorld = ReturnType<typeof buildWorld>
