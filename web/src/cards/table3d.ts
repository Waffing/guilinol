/**
 * 3D 牌桌：把牌局状态摆成一桌立体的牌。只负责摆放和动画，不碰规则。
 * 只在有东西动的时候渲染，关掉牌局就释放显存；建不起 WebGL 时返回 null，界面退回平面牌桌。
 */
import * as THREE from 'three'
import {RoundedBoxGeometry} from 'three/examples/jsm/geometries/RoundedBoxGeometry.js'
import {backCanvas, faceCanvas} from './faces'
import type {CardGameId} from './save-block'
import type {CardView, GameState} from './types'

type Pose = {pos: THREE.Vector3; quat: THREE.Quaternion; scale: number}
interface Piece {mesh: THREE.Group; face: string; from: Pose; to: Pose; start: number; ms: number; lift: number}
interface Want {id: string; card: CardView | null; pose: Pose; birth?: Pose; delay?: number}

/** 宽 × 高 × 厚 */
const DIM: Record<CardGameId, [number, number, number]> = {mahjong: [1, 1.35, .72], zipai: [.9, 2.3, .06], doudizhu: [1.5, 2.1, .05]}
const FELT: Record<CardGameId, number> = {mahjong: 0x1f6b57, zipai: 0x6d2f2a, doudizhu: 0x27506f}
const HALF = 11.2
const Y = new THREE.Vector3(0, 1, 0)

export interface Table3D {
  canvas: HTMLCanvasElement
  update(s: GameState, me: number, hideBottom: boolean): void
  resize(w: number, h: number): void
  redrawFaces(): void
  /** 还在动的牌数，测试用 */
  busy(): number
  finish(): void
  dispose(): void
}

export function createTable3D(): Table3D | null {
  let renderer: THREE.WebGLRenderer
  try {
    renderer = new THREE.WebGLRenderer({antialias: true, alpha: true, powerPreference: 'low-power'})
  } catch { return null }
  const calm = matchMedia('(prefers-reduced-motion: reduce)').matches
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2))
  renderer.outputColorSpace = THREE.SRGBColorSpace
  renderer.shadowMap.enabled = true
  renderer.shadowMap.type = THREE.PCFShadowMap
  const canvas = renderer.domElement
  canvas.className = 'cd-canvas'
  canvas.setAttribute('aria-hidden', 'true')

  const scene = new THREE.Scene()
  const camera = new THREE.PerspectiveCamera(34, 1, 1, 120)
  scene.add(new THREE.HemisphereLight(0xfff6e6, 0x4a4034, 1.7))
  const sun = new THREE.DirectionalLight(0xfff0d8, 2.2)
  sun.position.set(-9, 22, 8)
  sun.castShadow = true
  sun.shadow.mapSize.set(1024, 1024)
  sun.shadow.bias = -.0008
  sun.shadow.normalBias = .03
  Object.assign(sun.shadow.camera, {left: -17, right: 17, top: 17, bottom: -17, near: 1, far: 50})
  scene.add(sun)

  const owned: {dispose(): void}[] = []
  const own = <T extends {dispose(): void}>(item: T): T => { owned.push(item); return item }

  // 桌面：呢子 + 木边
  const feltMat = own(new THREE.MeshStandardMaterial({roughness: 1}))
  const felt = new THREE.Mesh(own(new THREE.PlaneGeometry(HALF * 2, HALF * 2)), feltMat)
  felt.rotation.x = -Math.PI / 2
  felt.receiveShadow = true
  scene.add(felt)
  const wood = own(new THREE.MeshStandardMaterial({color: 0x6b4426, roughness: .55}))
  const rail = own(new RoundedBoxGeometry(HALF * 2 + 2.4, 1.1, 1.2, 2, .3))
  for (let i = 0; i < 4; i++) {
    const side = new THREE.Mesh(rail, wood)
    side.position.set(Math.sin(i * Math.PI / 2) * (HALF + .6), .1, Math.cos(i * Math.PI / 2) * (HALF + .6))
    side.rotation.y = i * Math.PI / 2
    side.castShadow = side.receiveShadow = true
    scene.add(side)
  }

  // 桌心：剩余张数 + 风位 + 轮到谁
  const hubCanvas = document.createElement('canvas')
  hubCanvas.width = hubCanvas.height = 256
  const hubTex = own(new THREE.CanvasTexture(hubCanvas))
  hubTex.colorSpace = THREE.SRGBColorSpace
  const hub = new THREE.Mesh(own(new THREE.PlaneGeometry(5.6, 5.6)), own(new THREE.MeshBasicMaterial({map: hubTex, transparent: true})))
  hub.rotation.x = -Math.PI / 2
  hub.position.y = .02
  scene.add(hub)

  // 最后打出的牌上方的小箭头
  const marker = new THREE.Mesh(own(new THREE.ConeGeometry(.34, .6, 4)), own(new THREE.MeshBasicMaterial({color: 0xffc24a})))
  marker.rotation.x = Math.PI
  marker.visible = false
  scene.add(marker)

  const body = own(new THREE.MeshStandardMaterial({color: 0xf6efdc, roughness: .42}))
  const geos = {} as Record<CardGameId, {body: THREE.BufferGeometry; back: THREE.BufferGeometry | null; face: THREE.BufferGeometry}>
  const faceMats = new Map<string, THREE.MeshStandardMaterial>()

  function geometry(game: CardGameId): (typeof geos)[CardGameId] {
    if (geos[game]) return geos[game]
    const [w, h, d] = DIM[game]
    return geos[game] = game === 'mahjong'
      // 麻将牌两层：象牙白在前，绿竹背在后。
      ? {body: own(new RoundedBoxGeometry(w, h, d * .62, 2, .09).translate(0, 0, d * .19)), back: own(new RoundedBoxGeometry(w, h, d * .42, 2, .09).translate(0, 0, -d * .29)), face: own(new THREE.PlaneGeometry(w * .86, h * .88).translate(0, 0, d / 2 + .004))}
      : {body: own(new RoundedBoxGeometry(w, h, d, 1, d * .45)), back: own(new THREE.PlaneGeometry(w * .96, h * .97).rotateY(Math.PI).translate(0, 0, -d / 2 - .004)), face: own(new THREE.PlaneGeometry(w * .96, h * .97).translate(0, 0, d / 2 + .004))}
  }

  function material(game: CardGameId, card: CardView | null): THREE.MeshStandardMaterial {
    const key = card ? `${game}:${card.suit ?? ''}:${card.rank}:${card.label}` : `${game}:back`
    let mat = faceMats.get(key)
    if (!mat) {
      const map = new THREE.CanvasTexture(card ? faceCanvas(game, card) : backCanvas(game))
      map.colorSpace = THREE.SRGBColorSpace
      map.anisotropy = 4
      mat = new THREE.MeshStandardMaterial({map, roughness: .5})
      faceMats.set(key, mat)
    }
    return mat
  }

  function build(game: CardGameId, card: CardView | null): THREE.Group {
    const geo = geometry(game)
    const group = new THREE.Group()
    const block = new THREE.Mesh(geo.body, body)
    const back = new THREE.Mesh(geo.back!, material(game, null))
    block.castShadow = back.castShadow = true
    block.receiveShadow = true
    group.add(block, back)
    if (card) group.add(new THREE.Mesh(geo.face, material(game, card)))
    return group
  }

  const pieces = new Map<string, Piece>()
  let game: CardGameId | null = null
  let roundId = ''
  let frame = 0
  let width = 0, height = 0
  let lastState: {s: GameState; me: number; hideBottom: boolean} | null = null

  function drop(id: string): void {
    const piece = pieces.get(id)
    if (!piece) return
    scene.remove(piece.mesh)
    pieces.delete(id)
  }

  function apply(piece: Piece, now: number): boolean {
    const k = piece.ms ? Math.min(1, Math.max(0, (now - piece.start) / piece.ms)) : 1
    const e = 1 - (1 - k) ** 3
    piece.mesh.position.lerpVectors(piece.from.pos, piece.to.pos, e)
    piece.mesh.position.y += Math.sin(Math.PI * e) * piece.lift
    piece.mesh.quaternion.slerpQuaternions(piece.from.quat, piece.to.quat, e)
    piece.mesh.scale.setScalar(piece.from.scale + (piece.to.scale - piece.from.scale) * e)
    return k < 1
  }

  function draw(): void {
    frame = 0
    const now = performance.now()
    let moving = false
    for (const piece of pieces.values()) if (apply(piece, now)) moving = true
    renderer.render(scene, camera)
    if (moving) kick()
  }
  function kick(): void { frame ||= requestAnimationFrame(draw) }

  /** 座位本地坐标 → 桌面：x 向右、z 朝向这个座位的人。 */
  function at(angle: number, x: number, y: number, z: number, tilt: 'flat' | 'stand' | 'lean', spin = 0, scale = 1): Pose {
    const pos = new THREE.Vector3(x, y, z).applyAxisAngle(Y, angle)
    const pitch = tilt === 'flat' ? -Math.PI / 2 : tilt === 'lean' ? .85 : 0
    const quat = new THREE.Quaternion().setFromAxisAngle(Y, angle + spin)
      .multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), pitch))
    return {pos, quat, scale}
  }

  function layout(s: GameState, me: number, hideBottom: boolean): Want[] {
    const out: Want[] = []
    const count = s.seats.length
    const [w, h, d] = DIM[s.game]
    const angles = count === 4 ? [0, Math.PI / 2, Math.PI, -Math.PI / 2] : [0, Math.PI / 2, -Math.PI / 2]
    const rel = (i: number): number => (i - me + count) % count
    const angleOf = (i: number): number => angles[rel(i)]
    const flat = d / 2
    const seatHome = (i: number): Pose => at(angleOf(i), 0, h / 2 + .6, HALF - 2, 'stand')
    const over = !!s.result

    s.seats.forEach((seat, i) => {
      const angle = angleOf(i)
      const own = rel(i) === 0
      // 手牌：自己的在屏幕下方，其他人立在桌边背对你；结束后摊开。
      let x = 0
      if (!own) {
        const gap = s.game === 'mahjong' ? w + .03 : .52
        const meldSpan = seat.melds.reduce((n, m) => n + (s.game === 'mahjong' ? m.cards.length * .86 + .3 : 0), 0)
        x = -((seat.hand.length * gap + meldSpan) / 2) + gap / 2
        seat.hand.forEach((card, k) => {
          const show = over && !!card.label
          out.push({
            id: show ? card.id : `back-${i}-${k}`, card: show ? card : null,
            pose: show
              ? at(angle, x, flat + (s.game === 'mahjong' ? 0 : k * .012), HALF - 1.3, 'flat')
              : at(angle, x, h / 2 + (s.game === 'mahjong' ? 0 : k * .02), HALF - 1.3 + (s.game === 'mahjong' ? 0 : k * .012), s.game === 'mahjong' ? 'stand' : 'lean'),
            birth: at(0, 0, 1, 0, 'flat'), delay: roundId === s.roundId ? 0 : k * 26 + i * 40,
          })
          x += gap
        })
      }
      // 吃碰杠
      const scale = s.game === 'mahjong' ? .84 : .62
      let mx = own ? 0 : s.game === 'mahjong' ? x + .25 : 0
      const spans = seat.melds.map(m => m.cards.length * (w * scale + .02) + .35)
      if (own || s.game !== 'mahjong') mx = -spans.reduce((a, b) => a + b, 0) / 2
      seat.melds.forEach((m, k) => {
        const hidden = m.label.startsWith('暗杠')
        m.cards.forEach((card, j) => {
          const faceDown = hidden && (j === 0 || j === 3)
          const pose = at(angle, mx + (j + .5) * (w * scale + .02), flat * scale, own || s.game === 'mahjong' ? HALF - 1.3 : HALF - 4.6, 'flat', 0, scale)
          out.push({id: card.id, card: faceDown ? null : card, pose, birth: seatHome(i)})
        })
        mx += spans[k]
      })
    })

    const rivers = (s.data as {rivers?: CardView[][]}).rivers
    if (rivers) {
      rivers.forEach((river, i) => river.forEach((card, k) => {
        const row = Math.floor(k / 6)
        out.push({id: card.id, card, pose: at(angleOf(i), (k % 6 - 2.5) * 1.04, flat, 3.84 + row * 1.4, 'flat'), birth: seatHome(i)})
      }))
    } else if (s.game === 'doudizhu') {
      const last = (s.data as {lastPlay?: {seat: number; combo: {cards: CardView[]}} | null}).lastPlay
      if (last) {
        const cards = last.combo.cards
        const gap = Math.min(1.7, 15 / cards.length)
        const angle = angleOf(last.seat)
        // 牌始终正对自己，只把位置挪到出牌人那一侧。
        const home = new THREE.Vector3(0, 0, 3.2).applyAxisAngle(Y, angle)
        cards.forEach((card, k) => out.push({
          id: card.id, card, delay: k * 22, birth: seatHome(last.seat),
          pose: at(0, home.x * 1.35 + (k - (cards.length - 1) / 2) * gap, flat + k * .03, home.z + 1, 'flat', 0, 2),
        }))
      }
      s.bottom.forEach((card, k) => {
        const hide = hideBottom || !card.label
        out.push({id: `bottom-${k}`, card: hide ? null : card, pose: at(0, (k - 1) * 2.2, flat, -HALF + 2, 'flat', 0, 1.35), birth: at(0, 0, 3, -6, 'stand')})
      })
    } else {
      const taken = new Set(s.seats.flatMap(seat => seat.melds.flatMap(m => m.cards.map(c => c.id))))
      const list = s.discard.filter(c => !taken.has(c.id)).slice(-27)
      const owner = s.turn
      list.forEach((card, k) => {
        const row = Math.floor(k / 9)
        out.push({id: card.id, card, pose: at(0, (k % 9 - 4) * 1.15, flat, -4 + row * 2.75, 'flat', 0, 1.08), birth: seatHome(owner)})
      })
    }
    return out
  }

  function paintHub(s: GameState, me: number): void {
    const g = hubCanvas.getContext('2d')!
    g.clearRect(0, 0, 256, 256)
    hub.visible = s.game === 'mahjong'
    if (!hub.visible) return
    g.fillStyle = '#14332b'
    g.beginPath(); g.roundRect(8, 8, 240, 240, 30); g.fill()
    g.strokeStyle = '#d9b46a'
    g.lineWidth = 4
    g.stroke()
    g.textAlign = 'center'
    g.textBaseline = 'middle'
    for (let i = 0; i < 4; i++) {
      const on = !s.result && s.turn === (me + i) % 4
      g.save()
      g.translate(128, 128)
      g.rotate(-i * Math.PI / 2)
      if (on) {
        g.fillStyle = '#ffc24a'
        g.beginPath(); g.moveTo(-74, 116); g.lineTo(74, 116); g.lineTo(44, 64); g.lineTo(-44, 64); g.closePath(); g.fill()
      }
      g.fillStyle = on ? '#14332b' : '#cfe3d8'
      g.font = '900 34px "Noto Serif SC", serif'
      g.fillText('东南西北'[(me + i) % 4], 0, 92)
      g.restore()
    }
    g.fillStyle = '#ffe2a0'
    g.font = '900 52px "Noto Serif SC", serif'
    g.fillText(String(s.deckCount), 128, 122)
    g.font = '700 17px "Noto Serif SC", serif'
    g.fillText('剩余', 128, 155)
    hubTex.needsUpdate = true
  }

  function update(s: GameState, me: number, hideBottom: boolean): void {
    lastState = {s, me, hideBottom}
    if (game !== s.game || roundId !== s.roundId) {
      for (const id of [...pieces.keys()]) drop(id)
      game = s.game
      feltMat.color.setHex(FELT[s.game])
    }
    const wants = new Map<string, Want>()
    // 同一张牌只摆一次，吃碰杠优先于牌河。
    for (const want of layout(s, me, hideBottom)) if (!wants.has(want.id)) wants.set(want.id, want)
    roundId = s.roundId
    const now = performance.now()
    const gone = [...pieces.keys()].filter(id => !wants.has(id))
    for (const want of wants.values()) {
      const faceId = want.card ? `${want.card.suit}:${want.card.rank}:${want.card.label}` : ''
      let piece = pieces.get(want.id)
      if (piece && piece.face !== faceId) { drop(want.id); piece = undefined }
      if (!piece) {
        const mesh = build(s.game, want.card)
        scene.add(mesh)
        const from = want.birth ?? want.pose
        piece = {mesh, face: faceId, from, to: want.pose, start: now + (want.delay ?? 0), ms: 420, lift: 1.6}
        pieces.set(want.id, piece)
      } else if (piece.to.pos.distanceToSquared(want.pose.pos) > 1e-4 || Math.abs(piece.to.quat.dot(want.pose.quat)) < .9999) {
        const base = {pos: piece.mesh.position.clone(), quat: piece.mesh.quaternion.clone(), scale: piece.mesh.scale.x}
        Object.assign(piece, {from: base, to: want.pose, start: now, ms: 260, lift: base.pos.distanceTo(want.pose.pos) > 3 ? 1.2 : 0})
      }
      if (calm) piece.ms = 0
    }
    for (const id of gone) drop(id)

    const pending = (s.data as {pending?: {card: CardView} | null}).pending
    const lastCard = pending?.card ?? (s.game === 'doudizhu' ? undefined : s.discard.at(-1))
    const target = lastCard && wants.get(lastCard.id)
    marker.visible = !!target && !s.result
    if (target) marker.position.copy(target.pose.pos).add(new THREE.Vector3(0, 1.3, 0))
    paintHub(s, me)
    kick()
  }

  function resize(w: number, h: number): void {
    if (!w || !h) return
    if (w !== width || h !== height) {
      width = w; height = h
      renderer.setSize(w, h, false)
      camera.aspect = w / h
      // 保证整张桌子横竖都装得下。
      const half = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2))
      const tip = camera.aspect < .9 ? 1.2 : 1.02
      const corner = new THREE.Vector3()
      for (let dist = 14; dist < 90; dist += 1) {
        camera.position.set(0, Math.sin(tip) * dist, Math.cos(tip) * dist)
        camera.lookAt(0, 0, 0)
        // 看台面中心偏下一点，让近处和远处两条边上下都贴满。
        const shift = (HALF * .3 / dist) / half
        camera.setViewOffset(w, h, 0, shift * h * .12, w, h)
        camera.updateProjectionMatrix()
        camera.updateMatrixWorld()
        const fits = [[-1, -1, 1.2], [1, -1, 1.2], [-1, 1, 0], [1, 1, 0]].every(([x, z, y]) => {
          corner.set(x * (HALF + 1), y, z * (HALF + .6)).project(camera)
          return Math.abs(corner.x) <= .99 && Math.abs(corner.y) <= 1
        })
        if (fits) break
      }
    }
    kick()
  }

  return {
    canvas, update, resize,
    redrawFaces() {
      for (const mat of faceMats.values()) { mat.map?.dispose(); mat.dispose() }
      faceMats.clear()
      for (const id of [...pieces.keys()]) drop(id)
      if (lastState) { update(lastState.s, lastState.me, lastState.hideBottom); finish() }
    },
    busy: () => [...pieces.values()].filter(p => performance.now() < p.start + p.ms).length,
    finish,
    dispose() {
      cancelAnimationFrame(frame)
      for (const mat of faceMats.values()) { mat.map?.dispose(); mat.dispose() }
      for (const item of owned) item.dispose()
      pieces.clear()
      renderer.dispose()
      renderer.forceContextLoss()
      canvas.remove()
    },
  }

  function finish(): void {
    for (const piece of pieces.values()) piece.ms = 0
    kick()
  }
}
