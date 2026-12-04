import * as THREE from 'three'
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js'
import { HALL_DEPTH, HALL_DOORS, HALL_DOOR_HALF_WIDTH, HALL_HALF_WIDTH, HALL_TAXI_DOORS } from './frame.ts'
import {
  CAROUSEL, CAROUSEL_ZS, CEILING_Y, COLUMNS, COLUMN_HALF, GATE_HALF, PARTITION_HALF, PARTITION_HEIGHT, PARTITION_X,
  SEAT_BLOCKS, SERVICE_COUNTER, SHOPS, type Rect,
} from './layout.ts'

/**
 * Arrivals hall look (sg claude, IDOK-902). Low-poly, flat-shaded like the city (docs/style.md): warm stone floor,
 * pale slatted ceiling with daylight strips, teal airport accents shared with airport-props.ts, dark wayfinding
 * signs with white bilingual text and amber arrows. About a dozen draw calls before the passers-by.
 */
export interface HallScene {
  readonly scene: THREE.Scene
  readonly triangles: number
  readonly meshes: number
  /** Advance belts, bags and doors; `night` 0..1 follows the street sky; `player` opens the sliding doors. */
  update(dt: number, night: number, player: { x: number; z: number }): void
  dispose(): void
}

const FONT = '"PingFang SC","Noto Sans CJK SC","Source Han Sans SC","Microsoft YaHei","Heiti SC",sans-serif'
const SIGN_BG = '#22323a'
const SIGN_AMBER = '#f2c14e'
const TEAL = 0x248e92

type Paint = (g: CanvasRenderingContext2D, w: number, h: number) => void
/** `w, h` are paint units; `s` scales them to atlas pixels (small or distant signs need fewer). */
interface Label { readonly w: number; readonly h: number; readonly paint: Paint; readonly s?: number }

/** Shelf-packed canvas atlas: every sign in the hall is one texture and one draw call. */
function buildAtlas(labels: Record<string, Label>): { texture: THREE.Texture; uv: Record<string, [number, number, number, number]> } {
  const size = 2048
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = size
  const g = canvas.getContext('2d')!
  const uv: Record<string, [number, number, number, number]> = {}
  let x = 0, y = 0, row = 0
  for (const [key, label] of Object.entries(labels)) {
    const scale = label.s ?? 1, w = Math.ceil(label.w * scale), h = Math.ceil(label.h * scale)
    if (x + w > size) { x = 0; y += row + 4; row = 0 }
    if (y + h > size) console.warn(`Airport hall sign atlas overflow at ${key}`)
    g.save()
    g.translate(x, y)
    g.beginPath(); g.rect(0, 0, w, h); g.clip()
    g.scale(scale, scale)
    label.paint(g, label.w, label.h)
    g.restore()
    uv[key] = [(x + 1) / size, 1 - (y + h - 1) / size, (x + w - 1) / size, 1 - (y + 1) / size]
    x += w + 4
    row = Math.max(row, h)
  }
  const texture = new THREE.CanvasTexture(canvas)
  texture.colorSpace = THREE.SRGBColorSpace
  texture.anisotropy = 4
  texture.generateMipmaps = true
  return { texture, uv }
}

function text(g: CanvasRenderingContext2D, s: string, x: number, y: number, px: number, color: string, align: CanvasTextAlign = 'left', weight = 600) {
  g.font = `${weight} ${px}px ${FONT}`
  g.fillStyle = color
  g.textAlign = align
  g.textBaseline = 'middle'
  g.fillText(s, x, y)
}

function arrow(g: CanvasRenderingContext2D, cx: number, cy: number, r: number, angle: number, color = SIGN_AMBER) {
  g.save(); g.translate(cx, cy); g.rotate(angle); g.fillStyle = color
  g.beginPath()
  g.moveTo(r, 0); g.lineTo(0, -r * .8); g.lineTo(0, -r * .32); g.lineTo(-r, -r * .32); g.lineTo(-r, r * .32); g.lineTo(0, r * .32); g.lineTo(0, r * .8)
  g.closePath(); g.fill(); g.restore()
}

/** Pictograms drawn as simple shapes so no icon font is needed. */
function icon(g: CanvasRenderingContext2D, kind: 'taxi' | 'bus' | 'parking' | 'bag' | 'info' | 'exit', cx: number, cy: number, s: number) {
  g.save(); g.translate(cx, cy)
  g.fillStyle = SIGN_AMBER; g.strokeStyle = SIGN_AMBER; g.lineWidth = s * .08
  const round = (x: number, y: number, w: number, h: number, r: number) => { g.beginPath(); g.roundRect(x, y, w, h, r); g.fill() }
  if (kind === 'taxi' || kind === 'bus') {
    round(-s * .45, -s * .15, s * .9, s * .32, s * .06)
    if (kind === 'taxi') round(-s * .25, -s * .34, s * .5, s * .22, s * .06)
    else round(-s * .45, -s * .38, s * .9, s * .26, s * .06)
    g.fillStyle = SIGN_BG
    for (const wx of [-.27, .27]) { g.beginPath(); g.arc(wx * s, s * .19, s * .1, 0, Math.PI * 2); g.fill() }
    if (kind === 'taxi') { g.fillStyle = SIGN_BG; g.fillRect(-s * .08, -s * .44, s * .16, s * .08) }
  } else if (kind === 'parking') {
    round(-s * .38, -s * .38, s * .76, s * .76, s * .1)
    text(g, 'P', 0, s * .02, s * .62, SIGN_BG, 'center', 800)
  } else if (kind === 'bag') {
    round(-s * .3, -s * .22, s * .6, s * .5, s * .06)
    g.beginPath(); g.lineWidth = s * .07; g.strokeRect(-s * .12, -s * .36, s * .24, s * .16)
  } else if (kind === 'info') {
    g.beginPath(); g.arc(0, 0, s * .4, 0, Math.PI * 2); g.fill()
    text(g, 'i', 0, s * .02, s * .55, SIGN_BG, 'center', 800)
  } else {
    // A walking figure through a door frame.
    g.lineWidth = s * .07; g.strokeRect(-s * .38, -s * .4, s * .5, s * .8)
    g.beginPath(); g.arc(s * .2, -s * .24, s * .08, 0, Math.PI * 2); g.fill()
    g.beginPath(); g.moveTo(s * .2, -s * .12); g.lineTo(s * .1, s * .14); g.lineTo(s * .26, s * .38); g.moveTo(s * .1, s * .14); g.lineTo(-s * .04, s * .38)
    g.moveTo(s * .17, -s * .04); g.lineTo(s * .36, s * .06); g.stroke()
  }
  g.restore()
}

function plate(paint: Paint): Paint {
  return (g, w, h) => {
    g.fillStyle = SIGN_BG; g.fillRect(0, 0, w, h)
    g.fillStyle = 'rgba(255,255,255,.07)'; g.fillRect(0, 0, w, h * .08)
    paint(g, w, h)
  }
}

function labels(): Record<string, Label> {
  const out: Record<string, Label> = {}
  const doorIcon: Record<number, ['taxi' | 'bus' | 'parking', string, string] | undefined> = {
    1: ['parking', '停车场', 'Parking'], 3: ['taxi', '出租车', 'Taxi'], 4: ['taxi', '出租车', 'Taxi'], 6: ['bus', '机场大巴', 'Airport Bus'],
  }
  for (const d of HALL_DOORS) {
    const extra = doorIcon[d.id]
    out[`door-${d.id}`] = {
      w: 512, h: 128, paint: plate((g, w, h) => {
        text(g, `${d.id}`, 70, h / 2, 96, SIGN_AMBER, 'center', 800)
        text(g, '号门', 150, h * .36, 42, '#fff')
        text(g, `Gate ${d.id}`, 150, h * .72, 30, '#cfd8dc', 'left', 500)
        if (extra) { icon(g, extra[0], 330, h / 2, 76); text(g, extra[1], 380, h * .36, 34, '#fff'); text(g, extra[2], 380, h * .7, 24, '#cfd8dc', 'left', 500) }
        else icon(g, 'exit', 330, h / 2, 76)
      }),
    }
  }
  out.greet = {
    w: 1536, h: 192, paint: plate((g, w, h) => {
      const cell = w / 3
      const items: ['taxi' | 'bus' | 'parking', string, string, string, number][] = [
        ['parking', '停车场', 'Parking', '1 号门', -Math.PI * .75],
        ['taxi', '出租车', 'Taxi', `${HALL_TAXI_DOORS.join('·')} 号门`, 0],
        ['bus', '机场大巴', 'Airport Bus', '6 号门', Math.PI * .75],
      ]
      items.forEach(([kind, zh, en, door, a], i) => {
        const x0 = i * cell
        arrow(g, x0 + 62, h / 2, 34, a)
        icon(g, kind, x0 + 150, h / 2, 92)
        text(g, zh, x0 + 210, h * .34, 52, '#fff')
        text(g, en, x0 + 210, h * .7, 32, '#cfd8dc', 'left', 500)
        text(g, door, x0 + cell - 28, h / 2, 40, SIGN_AMBER, 'right', 700)
        if (i) { g.fillStyle = 'rgba(255,255,255,.18)'; g.fillRect(x0, h * .15, 3, h * .7) }
      })
    }),
  }
  out.exit = {
    w: 1024, h: 192, paint: plate((g, w, h) => {
      icon(g, 'exit', 110, h / 2, 120)
      text(g, '到达出口', 210, h * .36, 70, '#fff', 'left', 700)
      text(g, 'Arrivals Exit', 210, h * .74, 40, '#cfd8dc', 'left', 500)
      arrow(g, w - 110, h / 2, 50, -Math.PI / 2)
    }),
  }
  out.welcome = {
    w: 1024, h: 192, paint: (g, w, h) => {
      g.fillStyle = '#1d6f73'; g.fillRect(0, 0, w, h)
      text(g, '欢迎来到桂林', w / 2, h * .38, 78, '#fff', 'center', 700)
      text(g, 'Welcome to Guilin', w / 2, h * .76, 40, '#d8efed', 'center', 500)
    },
  }
  out.claim = {
    w: 1024, h: 160, paint: plate((g, w, h) => {
      icon(g, 'bag', 90, h / 2, 110)
      text(g, '行李提取', 170, h * .36, 58, '#fff', 'left', 700)
      text(g, 'Baggage Claim', 170, h * .74, 34, '#cfd8dc', 'left', 500)
      text(g, '1 – 4', w - 60, h / 2, 64, SIGN_AMBER, 'right', 800)
    }),
  }
  out.service = {
    w: 1024, h: 192, paint: (g, w, h) => {
      g.fillStyle = '#f4f1ea'; g.fillRect(0, 0, w, h)
      g.fillStyle = '#248e92'; g.fillRect(0, h - 26, w, 26)
      g.save(); g.translate(0, -8)
      g.fillStyle = '#248e92'; g.beginPath(); g.arc(110, h / 2, 62, 0, Math.PI * 2); g.fill()
      text(g, 'i', 110, h / 2 + 3, 92, '#fff', 'center', 800)
      text(g, '旅客服务', 210, h * .38, 74, '#1e3d42', 'left', 700)
      text(g, 'Passenger Service', 212, h * .76, 40, '#3f6166', 'left', 500)
      g.restore()
    },
  }
  for (const s of SHOPS) {
    out[`shop-${s.id}`] = {
      w: 1024, h: 128, s: .75, paint: (g, w, h) => {
        g.fillStyle = '#2b2622'; g.fillRect(0, 0, w, h)
        g.fillStyle = `#${s.tint.toString(16).padStart(6, '0')}`; g.fillRect(0, h - 10, w, 10)
        text(g, s.zh, 40, h * .45, 64, '#fff5e6', 'left', 700)
        g.font = `700 64px ${FONT}`
        const after = 40 + g.measureText(s.zh).width + 30
        text(g, s.en, after, h * .5, 34, '#e8d7c0', 'left', 500)
      },
    }
    // The lit interior seen through the shop glass: shelves and goods in the shop's colour.
    out[`window-${s.id}`] = {
      w: 512, h: 256, s: .5, paint: (g, w, h) => {
        const grad = g.createLinearGradient(0, 0, 0, h)
        grad.addColorStop(0, '#fff3dd'); grad.addColorStop(1, '#e9d6b8')
        g.fillStyle = grad; g.fillRect(0, 0, w, h)
        const tint = new THREE.Color(s.tint)
        for (let shelf = 0; shelf < 3; shelf++) {
          const y = h * (.22 + shelf * .25)
          g.fillStyle = '#b9a184'; g.fillRect(0, y + 34, w, 6)
          for (let i = 0; i < 18; i++) {
            const c = tint.clone().offsetHSL(((i * 37) % 11 - 5) / 60, 0, ((i * 53) % 9 - 4) / 30)
            g.fillStyle = `#${c.getHexString()}`
            g.fillRect(8 + i * 28, y + 34 - 14 - (i * 7) % 16, 20, 14 + (i * 7) % 16)
          }
        }
        g.fillStyle = 'rgba(255,255,255,.35)'
        for (let i = 0; i < 4; i++) g.fillRect(i * 140 + 30, 0, 18, h)
      },
    }
  }
  const flights = ['GX8851 北京 Beijing', 'CZ3291 广州 Guangzhou', 'MU5613 上海 Shanghai', 'ZH9137 深圳 Shenzhen']
  CAROUSEL_ZS.forEach((_, i) => {
    out[`belt-${i + 1}`] = {
      w: 768, h: 192, s: .667, paint: (g, w, h) => {
        g.fillStyle = '#0f1a1f'; g.fillRect(0, 0, w, h)
        g.fillStyle = SIGN_AMBER; g.fillRect(0, 0, 150, h)
        text(g, `${i + 1}`, 75, h / 2, 120, '#0f1a1f', 'center', 800)
        text(g, flights[i]!, 180, h * .32, 44, '#fff', 'left', 600)
        text(g, i === 3 ? '等待行李 Waiting' : '行李提取中 Delivering', 180, h * .7, 36, i === 3 ? '#9fb3bb' : '#7ee0b5', 'left', 500)
      },
    }
  })
  out.pass = {
    w: 768, h: 384, s: .667, paint: (g, w, h) => {
      // Advertising light box on the partition: the Guilin Pass the counter hands out (IDOK-903).
      const grad = g.createLinearGradient(0, 0, w, h)
      grad.addColorStop(0, '#2fa39f'); grad.addColorStop(1, '#1b5f6a')
      g.fillStyle = grad; g.fillRect(0, 0, w, h)
      g.fillStyle = 'rgba(255,255,255,.12)'
      for (let i = 0; i < 5; i++) { g.beginPath(); g.moveTo(0, h * (.55 + i * .1)); g.quadraticCurveTo(w * .3, h * (.35 + i * .1), w * .55, h * (.6 + i * .08)); g.quadraticCurveTo(w * .8, h * (.8 + i * .05), w, h * (.5 + i * .1)); g.lineTo(w, h); g.lineTo(0, h); g.fill() }
      text(g, 'Guilin Pass', 48, h * .3, 76, '#fff', 'left', 800)
      text(g, '到旅客服务台领取 · 一卡畅游桂林', 50, h * .52, 34, '#e5f6f4', 'left', 500)
      g.fillStyle = '#f4f1ea'; g.beginPath(); g.roundRect(w - 260, h - 170, 200, 126, 14); g.fill()
      g.fillStyle = '#248e92'; g.fillRect(w - 260, h - 128, 200, 18)
    },
  }
  return out
}

function canvasTexture(w: number, h: number, paint: Paint, repeat?: [number, number]): THREE.CanvasTexture {
  const c = document.createElement('canvas')
  c.width = w; c.height = h
  paint(c.getContext('2d')!, w, h)
  const t = new THREE.CanvasTexture(c)
  t.colorSpace = THREE.SRGBColorSpace
  if (repeat) { t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(repeat[0], repeat[1]) }
  t.anisotropy = 4
  return t
}

export function createHallScene(): HallScene {
  const scene = new THREE.Scene()
  scene.name = 'airport_hall'
  const disposables: { dispose(): void }[] = []
  const keep = <T extends { dispose(): void }>(x: T) => (disposables.push(x), x)
  let triangles = 0
  let meshes = 0
  const add = (mesh: THREE.Mesh | THREE.InstancedMesh) => {
    const g = mesh.geometry
    const count = (g.index ? g.index.count : g.getAttribute('position').count) / 3
    triangles += count * ((mesh as THREE.InstancedMesh).isInstancedMesh ? (mesh as THREE.InstancedMesh).count : 1)
    meshes++
    mesh.matrixAutoUpdate = false
    mesh.updateMatrix()
    scene.add(mesh)
    return mesh
  }

  // ---- solid boxes, vertex coloured, one draw call -------------------------------------------------------------
  const boxes: THREE.BufferGeometry[] = []
  const tint = new THREE.Color()
  function box(color: number, minX: number, maxX: number, minY: number, maxY: number, minZ: number, maxZ: number) {
    if (maxX - minX < 1e-3 || maxY - minY < 1e-3 || maxZ - minZ < 1e-3) return
    const geo = new THREE.BoxGeometry(maxX - minX, maxY - minY, maxZ - minZ).toNonIndexed()
    geo.deleteAttribute('uv')
    geo.translate((minX + maxX) / 2, (minY + maxY) / 2, (minZ + maxZ) / 2)
    const colors = new Float32Array(geo.getAttribute('position').count * 3)
    tint.setHex(color)
    // Faces facing down read a touch darker, like the city's flat shading under a sky light.
    const normals = geo.getAttribute('normal')
    for (let i = 0; i < colors.length / 3; i++) {
      const shade = normals.getY(i) < -.5 ? .82 : 1
      colors[i * 3] = tint.r * shade; colors[i * 3 + 1] = tint.g * shade; colors[i * 3 + 2] = tint.b * shade
    }
    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3))
    boxes.push(geo)
  }
  const boxR = (color: number, r: Rect, minY: number, maxY: number) => box(color, r.minX, r.maxX, minY, maxY, r.minZ, r.maxZ)
  function prism(color: number, cx: number, cz: number, radius: number, minY: number, maxY: number, sides = 8) {
    const geo = new THREE.CylinderGeometry(radius, radius, maxY - minY, sides, 1).toNonIndexed()
    geo.deleteAttribute('uv')
    geo.translate(cx, (minY + maxY) / 2, cz)
    const colors = new Float32Array(geo.getAttribute('position').count * 3)
    tint.setHex(color)
    for (let i = 0; i < colors.length; i += 3) tint.toArray(colors, i)
    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3))
    boxes.push(geo)
  }

  const W = HALL_DEPTH, H = HALL_HALF_WIDTH
  const WALL = 0xe9e5dd, WALL_LOW = 0xcfc8bb, WOOD = 0xa9825a, STEEL = 0xb9c0c4, STEEL_DARK = 0x7d878c, MULLION = 0x56646a
  const HOUSING = 0x263238, WHITE = 0xf1efe9

  // Shell: west wall with the belt openings, north and south walls, skirting.
  box(WALL, -W - .4, -W, 0, CEILING_Y, -H, H)
  box(WALL, -W, 0, 0, CEILING_Y, -H - .4, -H)
  box(WALL, -W, 0, 0, CEILING_Y, H, H + .4)
  box(WALL_LOW, -W, -W + .06, 0, 1.1, -H, H)
  box(WALL_LOW, -W, 0, 0, .12, -H, -H + .06)
  box(WALL_LOW, -W, 0, 0, .12, H - .06, H)

  // East curtain wall: mullions every 3 m, transoms, door portals.
  const doorZ = HALL_DOORS.map(d => d.indoor.z)
  for (let z = -H; z <= H + 1e-6; z += 3) {
    if (doorZ.some(dz => Math.abs(z - dz) < HALL_DOOR_HALF_WIDTH + .05)) continue
    box(MULLION, -.08, .08, 0, CEILING_Y, z - .06, z + .06)
  }
  for (const y of [3.05, 6.1]) box(MULLION, -.1, .1, y - .06, y + .06, -H, H)
  box(MULLION, -.12, .12, CEILING_Y - .3, CEILING_Y, -H, H)
  for (const dz of doorZ) {
    box(MULLION, -.25, .25, 0, 3.05, dz - HALL_DOOR_HALF_WIDTH - .14, dz - HALL_DOOR_HALF_WIDTH)
    box(MULLION, -.25, .25, 0, 3.05, dz + HALL_DOOR_HALF_WIDTH, dz + HALL_DOOR_HALF_WIDTH + .14)
    box(MULLION, -.25, .25, 2.85, 3.1, dz - HALL_DOOR_HALF_WIDTH - .14, dz + HALL_DOOR_HALF_WIDTH + .14)
    // Door mat inside and out.
    box(0x55524c, -2.2, 1.1, 0, .012, dz - HALL_DOOR_HALF_WIDTH, dz + HALL_DOOR_HALF_WIDTH)
    // Housing for the door number sign.
    box(HOUSING, -.42, -.22, 3.25, 4.15, dz - 1.86, dz + 1.86)
  }

  // Partition between baggage claim and the meeting hall, with the arrivals exit opening.
  for (const [a, b] of [[-H, -GATE_HALF], [GATE_HALF, H]] as const) {
    box(WALL_LOW, PARTITION_X - PARTITION_HALF, PARTITION_X + PARTITION_HALF, 0, PARTITION_HEIGHT, a, b)
    box(WOOD, PARTITION_X - PARTITION_HALF - .02, PARTITION_X + PARTITION_HALF + .02, PARTITION_HEIGHT - .55, PARTITION_HEIGHT, a, b)
    box(WALL_LOW, PARTITION_X - PARTITION_HALF - .02, PARTITION_X + PARTITION_HALF + .02, 0, .14, a, b)
  }
  // Exit portal: posts, header carrying the signs, open one-way gate leaves and queue rails.
  for (const s of [-1, 1]) box(STEEL_DARK, PARTITION_X - .4, PARTITION_X + .4, 0, 5.9, s * GATE_HALF - .2, s * GATE_HALF + .2)
  box(HOUSING, PARTITION_X - .45, PARTITION_X + .45, 4.6, 5.9, -GATE_HALF - .2, GATE_HALF + .2)
  for (const s of [-1, 1]) {
    box(STEEL, PARTITION_X + .3, PARTITION_X + 2.6, .95, 1.0, s * (GATE_HALF - .4) - .03, s * (GATE_HALF - .4) + .03)
    for (const x of [PARTITION_X + .4, PARTITION_X + 2.5]) box(STEEL, x - .04, x + .04, 0, 1, s * (GATE_HALF - .4) - .04, s * (GATE_HALF - .4) + .04)
  }

  // Columns, round and white, a teal band at head height.
  for (const c of COLUMNS) {
    prism(WHITE, c.x, c.z, COLUMN_HALF, 0, CEILING_Y, 10)
    prism(TEAL, c.x, c.z, COLUMN_HALF + .02, 2.35, 2.55, 10)
  }

  // Baggage carousels: steel body, the raised centre island, a chute from the west wall over the walkway.
  for (const cz of CAROUSEL_ZS) {
    box(STEEL, CAROUSEL.minX, CAROUSEL.maxX, 0, .4, cz - CAROUSEL.half, cz + CAROUSEL.half)
    box(STEEL_DARK, CAROUSEL.minX + .3, CAROUSEL.maxX - .3, .4, .78, cz - .85, cz + .85)
    box(STEEL, CAROUSEL.minX + .3, CAROUSEL.maxX - .3, .78, .84, cz - .6, cz + .6)
    box(STEEL_DARK, -W, CAROUSEL.minX + 1.2, 2.5, 3.2, cz - .9, cz + .9)
    box(STEEL_DARK, CAROUSEL.minX + .6, CAROUSEL.minX + 1.2, .4, 2.5, cz - .9, cz + .9)
    box(0x1d2326, -W + .01, -W + .05, 2.2, 3.4, cz - 1.1, cz + 1.1)
    // Screen post at the east end.
    box(STEEL_DARK, CAROUSEL.maxX + .2, CAROUSEL.maxX + .4, 0, 3.2, cz - .1, cz + .1)
    box(HOUSING, CAROUSEL.maxX + .14, CAROUSEL.maxX + .46, 2.95, 4.45, cz - 1.55, cz + 1.55)
  }

  // Shops on the partition: back walls, fascia housings, mullioned glass fronts (the lit window is in the atlas).
  for (const s of SHOPS) {
    const r = s.rect
    box(WALL_LOW, r.minX, r.maxX, 0, PARTITION_HEIGHT, r.minZ, r.minZ + .2)
    box(WALL_LOW, r.minX, r.maxX, 0, PARTITION_HEIGHT, r.maxZ - .2, r.maxZ)
    box(0x2b2622, r.maxX - .1, r.maxX + .12, 3.05, 4.15, r.minZ, r.maxZ)
    for (let z = r.minZ + .2; z <= r.maxZ - .19; z += (r.maxZ - r.minZ - .4) / Math.max(1, Math.round((r.maxZ - r.minZ) / 2.6))) {
      box(MULLION, r.maxX - .04, r.maxX + .04, 0, 3.05, z - .04, z + .04)
    }
    box(s.tint, r.maxX - .3, r.maxX - .1, 0, .9, r.minZ + 1, r.maxZ - 1)
  }

  // Passenger service counter: white desk with a teal kick and a low front ledge; the back wall carries the sign.
  const desk = SERVICE_COUNTER.desk
  boxR(WHITE, desk, 0, 1.05)
  box(TEAL, desk.maxX, desk.maxX + .02, .1, .3, desk.minZ, desk.maxZ)
  box(0xd9d3c6, desk.minX - .05, desk.maxX + .25, 1.05, 1.1, desk.minZ - .05, desk.maxZ + .05)
  boxR(WHITE, SERVICE_COUNTER.back, 0, 3.4)
  box(TEAL, SERVICE_COUNTER.back.minX - .02, SERVICE_COUNTER.back.maxX + .02, 3.4, 3.55, SERVICE_COUNTER.back.minZ, SERVICE_COUNTER.back.maxZ)
  // A slim queue stanchion line in front of the desk.
  for (const z of [desk.minZ - .4, desk.maxZ + .4]) {
    for (const x of [-12.4, -14.2]) box(STEEL, x - .04, x + .04, 0, .95, z - .04, z + .04)
    box(0x1e5e66, -14.2, -12.4, .86, .92, z - .02, z + .02)
  }

  // Seat rows: back-to-back beam seating, a chair every 0.62 m.
  for (const r of SEAT_BLOCKS) {
    const mid = (r.minX + r.maxX) / 2
    box(STEEL, mid - .05, mid + .05, .3, .42, r.minZ, r.maxZ)
    for (let z = r.minZ + .35; z <= r.maxZ - .3; z += .62) {
      for (const side of [-1, 1]) {
        const x0 = side < 0 ? r.minX : mid + .05, x1 = side < 0 ? mid - .05 : r.maxX
        box(0x40525c, x0, x1, .42, .5, z - .27, z + .27)
        const bx = side < 0 ? mid - .14 : mid + .06
        box(0x40525c, bx, bx + .08, .5, .95, z - .27, z + .27)
      }
    }
    for (const z of [r.minZ + .2, r.maxZ - .2]) box(STEEL, r.minX + .1, r.maxX - .1, 0, .42, z - .05, z + .05)
  }

  // Hanging sign housings.
  box(HOUSING, -14.9, -14.7, 4.3, 5.45, -4.9, 4.9)
  for (const z of [-24, 24]) box(HOUSING, -44.15, -43.95, 4.3, 5.35, z - 4.1, z + 4.1)
  for (const [x, z] of [[-14.8, -4.6], [-14.8, 4.6], [-44.05, -27.8], [-44.05, -20.2], [-44.05, 20.2], [-44.05, 27.8]] as const) box(STEEL_DARK, x - .02, x + .02, 5.4, CEILING_Y, z - .02, z + .02)
  // Light box on the partition (greeter side) for the Guilin Pass.
  box(HOUSING, PARTITION_X + PARTITION_HALF, PARTITION_X + PARTITION_HALF + .16, 1.1, 3.25, -12.2, -7.8)

  // Outside: kerb paving, the covered pickup road, the canopy and its columns.
  box(0xbfb7a8, 0, 4.2, -.05, .02, -H - 30, H + 30)
  box(0x8f8a80, 4.2, 4.5, -.05, .14, -H - 30, H + 30)
  box(0x5a5f62, 4.5, 60, -.08, -.01, -H - 30, H + 30)
  for (let z = -H - 28; z < H + 28; z += 6) for (const x of [8.2, 12.2]) box(0xe8e4d8, x - .07, x + .07, -.009, 0, z, z + 3)
  box(0x3c4447, 0, 18, 10.6, 11.2, -H - 30, H + 30)
  box(0xd8d4cb, 0, 18, 10.45, 10.6, -H - 30, H + 30)
  for (const z of [-21, -7, 7, 21, -49, 49]) prism(0x5d6a70, 16, z, .32, 0, 10.5, 8)

  const solidGeo = keep(mergeGeometries(boxes)!)
  for (const g of boxes) g.dispose()
  const solidMat = keep(new THREE.MeshLambertMaterial({ vertexColors: true }))
  add(new THREE.Mesh(solidGeo, solidMat))

  // ---- floor: large warm stone tiles ---------------------------------------------------------------------------
  const floorTex = keep(canvasTexture(512, 512, (g, w, h) => {
    g.fillStyle = '#d8d2c6'; g.fillRect(0, 0, w, h)
    for (let i = 0; i < 2; i++) for (let j = 0; j < 2; j++) {
      const shade = 210 + ((i * 3 + j * 5) % 4) * 3
      g.fillStyle = `rgb(${shade},${shade - 6},${shade - 16})`
      g.fillRect(i * w / 2 + 2, j * h / 2 + 2, w / 2 - 4, h / 2 - 4)
    }
    for (let k = 0; k < 900; k++) {
      g.fillStyle = `rgba(120,100,80,${.03 + (k % 7) * .006})`
      g.fillRect((k * 197) % w, (k * 331) % h, 2 + (k % 3), 2)
    }
  }, [W / 2.4, (2 * H) / 2.4]))
  const floorMat = keep(new THREE.MeshLambertMaterial({ map: floorTex }))
  const floorGeo = keep(new THREE.PlaneGeometry(W, 2 * H).rotateX(-Math.PI / 2).translate(-W / 2, 0, 0))
  add(new THREE.Mesh(floorGeo, floorMat))

  // ---- ceiling: pale slats with recessed downlights (unlit, brightness set per frame) ------------------------------
  const ceilTex = keep(canvasTexture(256, 256, (g, w, h) => {
    g.fillStyle = '#d9d4ca'; g.fillRect(0, 0, w, h)
    for (let i = 0; i < 8; i++) { g.fillStyle = '#f3f0e9'; g.fillRect(0, i * 32 + 4, w, 22) }
    for (const [x, y] of [[64, 64], [192, 192]]) {
      const grad = g.createRadialGradient(x, y, 2, x, y, 22)
      grad.addColorStop(0, '#fffdf4'); grad.addColorStop(.45, '#fff2d2'); grad.addColorStop(1, 'rgba(255,242,210,0)')
      g.fillStyle = grad; g.beginPath(); g.arc(x, y, 22, 0, Math.PI * 2); g.fill()
    }
  }, [W / 4, (2 * H) / 4]))
  const ceilMat = keep(new THREE.MeshBasicMaterial({ map: ceilTex }))
  add(new THREE.Mesh(keep(new THREE.PlaneGeometry(W, 2 * H).rotateX(Math.PI / 2).translate(-W / 2, CEILING_Y, 0)), ceilMat))

  // Daylight strips along the hall (sky by day, a dim blue glow at night).
  const strips: THREE.BufferGeometry[] = []
  for (let z = -40.5; z <= 40.6; z += 13.5) strips.push(new THREE.PlaneGeometry(W - 4, 2.4).rotateX(Math.PI / 2).translate(-W / 2, CEILING_Y - .02, z))
  const stripGeo = keep(mergeGeometries(strips)!)
  for (const g of strips) g.dispose()
  const stripMat = keep(new THREE.MeshBasicMaterial({ color: 0xffffff }))
  add(new THREE.Mesh(stripGeo, stripMat))

  // ---- signs: one atlas ----------------------------------------------------------------------------------------
  const atlas = buildAtlas(labels())
  keep(atlas.texture)
  const quads: THREE.BufferGeometry[] = []
  /** A sign quad of width w (m) and height h centred at (x, y, z), facing +x (nx = 1), -x, +z or -z. */
  function sign(key: string, x: number, y: number, z: number, w: number, h: number, facing: 'px' | 'nx' | 'pz' | 'nz') {
    const uv = atlas.uv[key]
    if (!uv) return
    const geo = new THREE.PlaneGeometry(w, h)
    const a = geo.getAttribute('uv') as THREE.BufferAttribute
    // PlaneGeometry uv order: (0,1) (1,1) (0,0) (1,0)
    a.setXY(0, uv[0], uv[3]); a.setXY(1, uv[2], uv[3]); a.setXY(2, uv[0], uv[1]); a.setXY(3, uv[2], uv[1])
    geo.rotateY({ pz: 0, px: Math.PI / 2, nz: Math.PI, nx: -Math.PI / 2 }[facing])
    geo.translate(x, y, z)
    quads.push(geo)
  }
  for (const d of HALL_DOORS) sign(`door-${d.id}`, -.43, 3.7, d.indoor.z, 3.6, .9, 'nx')
  sign('greet', -14.92, 4.87, 0, 9.6, 1.1, 'nx')
  sign('greet', -14.68, 4.87, 0, 9.6, 1.1, 'px')
  sign('exit', PARTITION_X - .46, 5.25, 0, 10, 1.25, 'nx')
  sign('welcome', PARTITION_X + .46, 5.25, 0, 10, 1.25, 'px')
  for (const z of [-24, 24]) { sign('claim', -44.17, 4.82, z, 8, 1.03, 'nx'); sign('claim', -43.93, 4.82, z, 8, 1.03, 'px') }
  sign('service', SERVICE_COUNTER.back.maxX + .01, 2.55, (SERVICE_COUNTER.back.minZ + SERVICE_COUNTER.back.maxZ) / 2, 5.4, 1.0, 'px')
  for (const s of SHOPS) {
    const r = s.rect, mz = (r.minZ + r.maxZ) / 2, len = r.maxZ - r.minZ
    sign(`shop-${s.id}`, r.maxX + .13, 3.6, mz, Math.min(len - .4, 8.4), 1.05 * Math.min(1, (len - .4) / 8.4), 'px')
    sign(`window-${s.id}`, r.maxX - .02, 1.55, mz, len - .4, 2.95, 'px')
  }
  CAROUSEL_ZS.forEach((cz, i) => { sign(`belt-${i + 1}`, CAROUSEL.maxX + .47, 3.7, cz, 2.9, .72, 'px'); sign(`belt-${i + 1}`, CAROUSEL.maxX + .13, 3.7, cz, 2.9, .72, 'nx') })
  sign('pass', PARTITION_X + PARTITION_HALF + .17, 2.17, -10, 4.2, 2.1, 'px')
  const signGeo = keep(mergeGeometries(quads)!)
  for (const g of quads) g.dispose()
  const signMat = keep(new THREE.MeshBasicMaterial({ map: atlas.texture }))
  add(new THREE.Mesh(signGeo, signMat))

  // ---- belts: rubber plates scrolling round each carousel ------------------------------------------------------
  const beltTex = keep(canvasTexture(64, 64, (g, w, h) => {
    g.fillStyle = '#2c3135'; g.fillRect(0, 0, w, h)
    g.fillStyle = '#1b1f22'; g.fillRect(0, 0, 5, h)
    g.fillStyle = '#3a4045'; g.fillRect(8, 6, w - 14, h - 12)
  }))
  beltTex.wrapS = beltTex.wrapT = THREE.RepeatWrapping
  const beltParts: THREE.BufferGeometry[] = []
  const beltLen = CAROUSEL.maxX - CAROUSEL.minX - .2
  for (const cz of CAROUSEL_ZS) {
    for (const side of [-1, 1]) {
      const geo = new THREE.PlaneGeometry(beltLen, 1.55).rotateX(-Math.PI / 2)
      const uv = geo.getAttribute('uv') as THREE.BufferAttribute
      // One plate per 0.6 m; the south strip runs its texture backwards so the loop turns one way.
      for (let i = 0; i < uv.count; i++) uv.setXY(i, (side < 0 ? uv.getX(i) : 1 - uv.getX(i)) * beltLen / .6, uv.getY(i))
      geo.translate((CAROUSEL.minX + CAROUSEL.maxX) / 2, .41, cz + side * 1.68)
      beltParts.push(geo)
    }
  }
  const beltGeo = keep(mergeGeometries(beltParts)!)
  for (const g of beltParts) g.dispose()
  const beltMat = keep(new THREE.MeshLambertMaterial({ map: beltTex }))
  add(new THREE.Mesh(beltGeo, beltMat))

  // Bags riding the belts (instanced).
  const BAGS_PER = 13
  const bagGeo = keep(new THREE.BoxGeometry(.62, .34, .42))
  const bagMat = keep(new THREE.MeshLambertMaterial())
  const bags = new THREE.InstancedMesh(bagGeo, bagMat, CAROUSEL_ZS.length * BAGS_PER)
  const bagColors = [0x2f3b4a, 0x8a2f35, 0x2b6e74, 0x4b4b4b, 0xc9a227, 0x3d5c3b, 0x6b4a8a, 0x1f2328, 0xb5653a]
  for (let i = 0; i < bags.count; i++) bags.setColorAt(i, tint.setHex(bagColors[(i * 5) % bagColors.length]!))
  bags.instanceMatrix.setUsage(THREE.DynamicDrawUsage)
  bags.frustumCulled = false
  add(bags)
  const loop = 2 * (beltLen - 1.6)
  const bagPhase = Array.from({ length: bags.count }, (_, i) => ((i % BAGS_PER) / BAGS_PER) * loop + ((i * 2.37) % 1.3))
  const bagDummy = new THREE.Object3D()

  // ---- glass: curtain wall panes (door openings cut) and the sliding door leaves -----------------------------------
  const panes: THREE.BufferGeometry[] = []
  const paneZ = [-H, ...doorZ.flatMap(dz => [dz - HALL_DOOR_HALF_WIDTH - .14, dz + HALL_DOOR_HALF_WIDTH + .14]), H]
  for (let i = 0; i < paneZ.length; i += 2) {
    const a = paneZ[i]!, b = paneZ[i + 1]!
    panes.push(new THREE.PlaneGeometry(b - a, CEILING_Y).rotateY(Math.PI / 2).translate(0, CEILING_Y / 2, (a + b) / 2))
  }
  for (const dz of doorZ) panes.push(new THREE.PlaneGeometry(2 * HALL_DOOR_HALF_WIDTH + .28, CEILING_Y - 3.1).rotateY(Math.PI / 2).translate(0, 3.1 + (CEILING_Y - 3.1) / 2, dz))
  // Upper glazing of the partition so the meeting hall still reads as one big room.
  for (const [a, b] of [[-H, -GATE_HALF - .2], [GATE_HALF + .2, H]] as const) panes.push(new THREE.PlaneGeometry(b - a, CEILING_Y - PARTITION_HEIGHT).rotateY(Math.PI / 2).translate(PARTITION_X, PARTITION_HEIGHT + (CEILING_Y - PARTITION_HEIGHT) / 2, (a + b) / 2))
  const glassGeo = keep(mergeGeometries(panes)!)
  for (const g of panes) g.dispose()
  const glassMat = keep(new THREE.MeshBasicMaterial({ color: 0xa9cdd6, transparent: true, opacity: .16, depthWrite: false, side: THREE.DoubleSide }))
  const glass = add(new THREE.Mesh(glassGeo, glassMat))
  glass.renderOrder = 2

  const leafGeo = keep(new THREE.BoxGeometry(.05, 2.8, HALL_DOOR_HALF_WIDTH))
  const leafMat = keep(new THREE.MeshBasicMaterial({ color: 0x9cc6d0, transparent: true, opacity: .3, depthWrite: false }))
  const leaves = new THREE.InstancedMesh(leafGeo, leafMat, doorZ.length * 2)
  leaves.instanceMatrix.setUsage(THREE.DynamicDrawUsage)
  leaves.renderOrder = 3
  leaves.frustumCulled = false
  add(leaves)
  const doorOpen = doorZ.map(() => 0)
  const leafDummy = new THREE.Object3D()
  function placeLeaves() {
    doorZ.forEach((dz, i) => {
      for (const s of [-1, 1]) {
        leafDummy.position.set(0, 1.4, dz + s * (HALL_DOOR_HALF_WIDTH / 2 + doorOpen[i]! * (HALL_DOOR_HALF_WIDTH - .1)))
        leafDummy.updateMatrix()
        leaves.setMatrixAt(i * 2 + (s > 0 ? 1 : 0), leafDummy.matrix)
      }
    })
    leaves.instanceMatrix.needsUpdate = true
  }
  placeLeaves()

  // ---- the view out: sky and the car park beyond the pickup road -------------------------------------------------
  const skyTex = keep(canvasTexture(16, 256, (g, w, h) => {
    const grad = g.createLinearGradient(0, 0, 0, h)
    grad.addColorStop(0, '#ffffff'); grad.addColorStop(.62, '#f1f1ee'); grad.addColorStop(.63, '#7d8a83'); grad.addColorStop(.7, '#6f7a70'); grad.addColorStop(1, '#5d6459')
    g.fillStyle = grad; g.fillRect(0, 0, w, h)
  }))
  const skyMat = keep(new THREE.MeshBasicMaterial({ map: skyTex, color: 0x9fc4e0 }))
  const sky = add(new THREE.Mesh(keep(new THREE.PlaneGeometry(260, 46).rotateY(-Math.PI / 2).translate(62, 18, 0)), skyMat))
  sky.renderOrder = -1
  scene.background = new THREE.Color(0x9fc4e0)

  // Street lamps outside: bright heads that read as lights at night.
  const lampParts: THREE.BufferGeometry[] = []
  for (let z = -H - 24; z <= H + 24; z += 16) {
    lampParts.push(new THREE.BoxGeometry(.5, .16, 1).translate(27, 7.9, z))
  }
  const lampGeo = keep(mergeGeometries(lampParts)!)
  for (const g of lampParts) g.dispose()
  const lampMat = keep(new THREE.MeshBasicMaterial({ color: 0xc9c4b8 }))
  add(new THREE.Mesh(lampGeo, lampMat))
  const poles: THREE.BufferGeometry[] = []
  for (let z = -H - 24; z <= H + 24; z += 16) poles.push(new THREE.CylinderGeometry(.1, .12, 8, 6).translate(27, 4, z))
  const poleGeo = keep(mergeGeometries(poles)!)
  for (const g of poles) g.dispose()
  add(new THREE.Mesh(poleGeo, keep(new THREE.MeshLambertMaterial({ color: 0x5d6a70 }))))

  // ---- light -------------------------------------------------------------------------------------------------
  const hemi = new THREE.HemisphereLight(0xfff6e8, 0xcdc4b4, 1.15)
  const sun = new THREE.DirectionalLight(0xffffff, .55)
  sun.position.set(20, 30, 10)
  scene.add(hemi, sun)
  scene.updateMatrixWorld(true)

  const day = { sky: new THREE.Color(0x9fc4e0), strip: new THREE.Color(0xf4f8ff), ceil: new THREE.Color(0xe6e1d8), lamp: new THREE.Color(0xc9c4b8), hemiSky: new THREE.Color(0xfff6e8), hemiGround: new THREE.Color(0xcdc4b4) }
  const nightC = { sky: new THREE.Color(0x101a2c), strip: new THREE.Color(0x30405a), ceil: new THREE.Color(0xf6ead8), lamp: new THREE.Color(0xffe2a8), hemiSky: new THREE.Color(0xfff0dc), hemiGround: new THREE.Color(0xb9ab98) }
  let lastNight = -1
  let beltOffset = 0
  let disposed = false

  function applyNight(n: number) {
    lastNight = n
    skyMat.color.copy(day.sky).lerp(nightC.sky, n)
    ;(scene.background as THREE.Color).copy(skyMat.color)
    stripMat.color.copy(day.strip).lerp(nightC.strip, n)
    ceilMat.color.copy(day.ceil).lerp(nightC.ceil, n).multiplyScalar(1 - .1 * n)
    lampMat.color.copy(day.lamp).lerp(nightC.lamp, n)
    hemi.color.copy(day.hemiSky).lerp(nightC.hemiSky, n)
    hemi.groundColor.copy(day.hemiGround).lerp(nightC.hemiGround, n)
    hemi.intensity = 1.15 - .2 * n
    sun.intensity = .55 * (1 - n) + .12
    glassMat.opacity = .16 + .2 * n
  }
  applyNight(0)

  return {
    scene,
    get triangles() { return triangles },
    meshes,
    update(dt, night, player) {
      if (disposed) return
      const n = Math.round(Math.min(1, Math.max(0, night)) * 50) / 50
      if (n !== lastNight) applyNight(n)
      beltOffset = (beltOffset + dt * .45 / .6) % 1
      beltTex.offset.x = -beltOffset
      CAROUSEL_ZS.forEach((cz, c) => {
        for (let k = 0; k < BAGS_PER; k++) {
          const i = c * BAGS_PER + k
          bagPhase[i] = (bagPhase[i]! + dt * .45) % loop
          const s = bagPhase[i]!, half = loop / 2, x0 = CAROUSEL.minX + .9, x1 = CAROUSEL.maxX - .9
          const north = s < half
          const x = north ? x0 + s : x1 - (s - half)
          bagDummy.position.set(x, .6, cz + (north ? -1.68 : 1.68))
          bagDummy.rotation.set(0, (k % 3) * .35 - .3, (k % 2) * .5 * (k % 4 === 1 ? 1 : 0))
          bagDummy.updateMatrix()
          bags.setMatrixAt(i, bagDummy.matrix)
        }
      })
      bags.instanceMatrix.needsUpdate = true
      let moved = false
      doorZ.forEach((dz, i) => {
        const near = Math.abs(player.z - dz) < 2.6 && player.x > -3.4
        const next = near ? Math.min(1, doorOpen[i]! + dt / .7) : Math.max(0, doorOpen[i]! - dt / 1.1)
        if (next !== doorOpen[i]) { doorOpen[i] = next; moved = true }
      })
      if (moved) placeLeaves()
    },
    dispose() {
      if (disposed) return
      disposed = true
      for (const d of disposables) d.dispose()
      bags.dispose()
      leaves.dispose()
      scene.clear()
    },
  }
}
