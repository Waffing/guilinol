import * as T from 'three'
import type {Avatar} from '../../../lib/avatar'

/**
 * IDOK-674 R4a: 3D garment details baked INTO the creator body SkinnedMesh (+0 draw calls).
 *
 * The folded hood pile + drawcords, funnel / stand / mandarin / rib collars and turn-down shirt collars are extra
 * vertices appended once to the figure_m / figure_f body geometry (styleCharacter, before the ink outline is built).
 * They are NOT in the body index: the outfit controller appends the current top's detail triangles to the drawn index,
 * so hidden pieces cost nothing per frame, and every piece shares the body's material (streetShading key light,
 * characterLight.uNight dimming, cloth weave via clothZone 4/5/6), skeleton and BackSide ink outline.
 *
 * Fitting: rays from a point inside the neck base sample the real body surface in COLS vertical half-planes (azimuth
 * θ about the neck axis; θ = 0 front +z, θ > 0 anatomical left +x). The garment neckline is found per half-plane
 * from the glb palette, and each piece is laid out in those half-planes with an explicit clearance over the cloth.
 * Skin weights are the barycentric blend of the nearest surface hit (arm bones folded onto clavicle / spine_03), so
 * each piece rides spine_03 / neck_01 exactly like the cloth under it.
 */

const COLS = 96
const DTH = (Math.PI * 2) / COLS
const PHI_LO = -60
const PHI_HI = 80
const ROWS = PHI_HI - PHI_LO + 1
const TAU = Math.PI * 2
const MAX_T = 0.3

const ROLE = {shell: 0, lining: 1, edge: 2, stripe: 3, stitch: 4, zip: 5, glint: 6, cord: 7, tip: 8} as const
type RoleName = keyof typeof ROLE
const ROLE_NAMES = Object.keys(ROLE) as RoleName[]
const DEFAULT_TONES: Readonly<Record<RoleName, string>> = {
  shell: '~1', lining: '~.62', edge: '~.9', stripe: '#efece4', stitch: '~.75', zip: '~.42', glint: '#d9dde0', cord: '#ece8de', tip: '~.5',
}

/** Detail zones (clothZone attribute): 4 garment weave, 5 rib knit, 6 smooth trims (zips, cords, aglets). */
export const DETAIL_ZONE = {weave: 4, rib: 5, smooth: 6} as const

interface DetailLook {
  pieces: readonly string[]
  /** '~k' (top primary x k), '#rrggbb', '#rrggbb~k', '@a' (item accent) or '@a~k' */
  tones?: Partial<Record<RoleName, string>>
}

/** Tops that get 3D details, with their pieces and trim tones. */
export const STARTER_DETAIL_LOOKS: Readonly<Record<string, DetailLook>> = {
  // hood with 3D drawcords
  // R4-Final: brighter cord + aglet so the drawcords pop off the slate fleece in the front view
  top_guilin_hoodie: {pieces: ['hood', 'cords'], tones: {lining: '~.7', cord: '#f4f1e8~1.12', tip: '#c9a457'}},
  top_starter_hoodie: {pieces: ['hood', 'cords'], tones: {lining: '~.7', cord: '#e9e6de'}},
  top_starter_chinese: {pieces: ['hood', 'cords'], tones: {lining: '~.74', cord: '~1.3', tip: '~.6'}},
  // shell / fleece funnel stand collars
  top_lijiang_shell: {pieces: ['funnelTall'], tones: {lining: '~.55', edge: '~.86', zip: '#14191e'}},
  top_starter_shell: {pieces: ['funnel'], tones: {shell: '@a', lining: '@a~.6', edge: '@a~.86', zip: '@a~.42'}},
  top_daily_halfzip: {pieces: ['funnelFleece'], tones: {lining: '~.7', edge: '#3c4741', zip: '#2f3833'}},
  // mandarin collars with piping
  top_guochao_pankou: {pieces: ['mandarin'], tones: {lining: '~.7', edge: '#c84b3c'}},
  top_daily_neochinese: {pieces: ['mandarinLow'], tones: {lining: '~.76', edge: '#2f4740'}},
  // turn-down shirt collars (band + leaf)
  top_starter_denim: {pieces: ['bandOpen', 'leafOpen'], tones: {lining: '~.78', stitch: '#c08a4c'}},
  top_starter_plaid: {pieces: ['bandOpen', 'leafOpen'], tones: {lining: '~.74', stitch: '~1.25'}},
  top_starter_office: {pieces: ['band', 'leaf'], tones: {lining: '~.86', stitch: '~.86', edge: '~.95'}},
  top_daily_utility: {pieces: ['band', 'leaf'], tones: {lining: '~.78', stitch: '~.7'}},
  // sport / varsity rib stand collars
  top_starter_track: {pieces: ['ribTall'], tones: {shell: '~.8', lining: '~.6', edge: '~.74', zip: '~.36'}},
  top_starter_campus: {pieces: ['rib'], tones: {shell: '#536e90', lining: '#536e90~.66', edge: '#536e90~.86', zip: '#2c3440'}},
  top_daily_varsity: {pieces: ['ribOpen'], tones: {shell: '~.9', lining: '~.62', edge: '~.82', stripe: '#e8dfc8'}},
  top_night_moto: {pieces: ['ribMoto'], tones: {shell: '~.95', lining: '~.7', edge: '#20d6c1', zip: '#15171b'}},
}

interface RingSpec {
  kind: 'ring'
  hB: number
  hF: number
  t: number
  /** d(radius)/d(height): negative leans the wall in toward the neck */
  lean: number
  /** half-angle of the front opening (0 = closed ring) */
  gap: number
  /** top-corner rounding at an open front (m) */
  corner: number
  zip: boolean
  stripes: number
  rib: boolean
  capRole: number
  ow: number
}
interface LeafSpec {
  kind: 'leaf'
  band: string
  /** azimuth of the collar points from the centre front */
  start: number
  ow: number
}
type PieceSpec = RingSpec | LeafSpec | {kind: 'hood'; ow: number} | {kind: 'cords'; ow: number}

const ring = (o: Partial<RingSpec> & Pick<RingSpec, 'hB' | 'hF' | 't' | 'lean'>): RingSpec => ({
  kind: 'ring', gap: 0, corner: 0, zip: false, stripes: 0, rib: false, capRole: ROLE.shell, ow: 0.5, ...o,
})
const PIECES: Readonly<Record<string, PieceSpec>> = {
  hood: {kind: 'hood', ow: 0.8},
  cords: {kind: 'cords', ow: 0.22},
  funnelTall: ring({hB: 0.058, hF: 0.05, t: 0.0045, lean: -0.12, zip: true}),
  funnel: ring({hB: 0.055, hF: 0.047, t: 0.0045, lean: -0.12, zip: true}),
  funnelFleece: ring({hB: 0.048, hF: 0.042, t: 0.0058, lean: -0.1, zip: true}),
  mandarin: ring({hB: 0.03, hF: 0.026, t: 0.0036, lean: -0.16, gap: 0.07, corner: 0.012, capRole: ROLE.edge}),
  mandarinLow: ring({hB: 0.028, hF: 0.024, t: 0.0034, lean: -0.16, gap: 0.075, corner: 0.011, capRole: ROLE.edge}),
  ribTall: ring({hB: 0.036, hF: 0.03, t: 0.0042, lean: -0.05, zip: true, rib: true}),
  rib: ring({hB: 0.03, hF: 0.026, t: 0.004, lean: -0.05, zip: true, rib: true}),
  ribOpen: ring({hB: 0.028, hF: 0.024, t: 0.004, lean: -0.05, gap: 0.085, corner: 0.006, stripes: 2, rib: true}),
  ribMoto: ring({hB: 0.034, hF: 0.029, t: 0.0042, lean: -0.06, zip: true, rib: true}),
  band: ring({hB: 0.022, hF: 0.016, t: 0.003, lean: -0.06, gap: 0.16, corner: 0.004, ow: 0.45}),
  bandOpen: ring({hB: 0.022, hF: 0.017, t: 0.003, lean: -0.06, gap: 0.5, corner: 0.004, ow: 0.45}),
  leaf: {kind: 'leaf', band: 'band', start: 0.2, ow: 0.45},
  leafOpen: {kind: 'leaf', band: 'bandOpen', start: 0.55, ow: 0.45},
}

// ---------------------------------------------------------------------------------------------------------------
// Body probe
// ---------------------------------------------------------------------------------------------------------------

type P2 = [number, number]
interface Sample {
  rho: number
  y: number
  /** palette class: 1 top garment, 2 skin / hair (or head-locked), 3 pack / strap, 4 other */
  cls: number
  bi: readonly number[]
  bw: readonly number[]
}
interface Curve {
  pts: (Sample | null)[]
  yN: number
  rN: number
  kN: number
}
interface Probe {
  zA: number
  yC: number
  cols: (Sample | null)[][]
  kN: Int16Array
  yN: Float64Array
  rN: Float64Array
  /** straight ray against the whole probe region (drawcords) */
  cast(o: readonly number[], d: readonly number[]): {s: Sample; p: number[]; n: number[]} | null
}

const PALETTE: readonly [number, number, number, number][] = (
  [['#dcb48e', 2], ['#1f1b19', 2], ['#f09a4a', 1], ['#c06a2c', 1], ['#f2efe8', 1], ['#55708f', 4], ['#eeeae2', 4], ['#c49a6c', 4], ['#66737b', 3], ['#343b40', 3]] as const
).map(([hex, cls]): [number, number, number, number] => [parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16), cls])

function srgbByte(lin: number) {
  const c = Math.max(0, Math.min(1, lin))
  return Math.round((c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(c, 1 / 2.4) - 0.055) * 255)
}
function paletteClass(r: number, g: number, b: number) {
  const R = srgbByte(r), G = srgbByte(g), B = srgbByte(b)
  let best = 4, bd = Infinity
  for (const [pr, pg, pb, cls] of PALETTE) {
    const d = (R - pr) ** 2 + (G - pg) ** 2 + (B - pb) ** 2
    if (d < bd) { bd = d; best = cls }
  }
  return best
}
const smooth = (a: number, b: number, x: number) => {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)))
  return t * t * (3 - 2 * t)
}
const lerp = (a: number, b: number, t: number) => a + (b - a) * t
const wrapAngle = (a: number) => ((a % TAU) + TAU) % TAU
const angDist = (a: number, b: number) => {
  const d = Math.abs(wrapAngle(a) - wrapAngle(b))
  return Math.min(d, TAU - d)
}

type Attr = T.BufferAttribute | T.InterleavedBufferAttribute
const GET = ['getX', 'getY', 'getZ', 'getW'] as const
const SET = ['setX', 'setY', 'setZ', 'setW'] as const

function probeBody(mesh: T.SkinnedMesh): Probe | null {
  const g = mesh.geometry
  const pos = g.getAttribute('position') as Attr | undefined
  const col = g.getAttribute('color') as Attr | undefined
  if (!g.getAttribute('normal')) g.computeVertexNormals()
  const nrm = g.getAttribute('normal') as Attr | undefined
  const si = g.getAttribute('skinIndex') as Attr | undefined
  const sw = g.getAttribute('skinWeight') as Attr | undefined
  const index = g.getIndex()
  if (!pos || !col || !nrm || !si || !sw || !index) return null
  const bones = mesh.skeleton?.bones ?? []
  const n = pos.count
  const boneIdx = (name: string) => bones.findIndex(b => b.name === name)
  const head = new Set([boneIdx('head'), boneIdx('head_leaf')].filter(i => i >= 0))
  const cls = new Int8Array(n)
  for (let i = 0; i < n; i++) {
    let c = paletteClass(col.getX(i), col.getY(i), col.getZ(i))
    if (c === 1) {
      let bestW = -1, bone = -1
      for (let k = 0; k < 4; k++) {
        const w = sw[GET[k]](i)
        if (w > bestW) { bestW = w; bone = si[GET[k]](i) }
      }
      // the outfit partition locks head-bound / y >= 1.51 cloth to skin, so the visible neckline is below that
      if (pos.getY(i) >= 1.51 || head.has(Math.round(bone))) c = 2
    }
    cls[i] = c
  }
  // Arm bones fold onto the clavicle / spine_03 so a collar or hood never swings with an upper arm.
  const spine3 = [boneIdx('spine_03'), boneIdx('spine_02'), boneIdx('spine_01')].find(i => i >= 0) ?? -1
  const remap = bones.map((b, i) => {
    const m = /^(upperarm|lowerarm|hand|thumb|index|middle|ring|pinky)_([lr])/.exec(b.name)
    if (!m || spine3 < 0) return i
    const clav = boneIdx('clavicle_' + m[2])
    return clav >= 0 ? clav : spine3
  })

  // neck axis: centre of the neck skin depth
  let zLo = Infinity, zHi = -Infinity
  for (let i = 0; i < n; i++) {
    const y = pos.getY(i)
    if (cls[i] === 2 && y > 1.47 && y < 1.51 && Math.abs(pos.getX(i)) < 0.07) {
      const z = pos.getZ(i)
      zLo = Math.min(zLo, z); zHi = Math.max(zHi, z)
    }
  }
  const zA = Number.isFinite(zLo) && zHi - zLo > 0.04 && zHi - zLo < 0.2 ? (zLo + zHi) / 2 : -0.02
  // rough neckline height (vertex palette) only places the ray origin
  const bucket = new Float64Array(24).fill(-Infinity)
  for (let i = 0; i < n; i++) {
    const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i) - zA
    if (cls[i] !== 1 || y < 1.36 || y > 1.51 || Math.hypot(x, z) > 0.12) continue
    const k = Math.floor(wrapAngle(Math.atan2(x, z)) / (TAU / 24)) % 24
    bucket[k] = Math.max(bucket[k], y)
  }
  const found = [...bucket].filter(Number.isFinite)
  if (found.length < 6) return null
  const yC = found.reduce((a, v) => a + v, 0) / found.length - 0.075

  // probe triangles (pack / strap islands excluded: they are never drawn on the creator bodies)
  const tv: number[] = [], tid: number[] = []
  const bins: number[][] = Array.from({length: COLS}, () => [])
  const all: number[] = []
  for (let t = 0; t + 2 < index.count; t += 3) {
    const a = index.getX(t), b = index.getX(t + 1), c = index.getX(t + 2)
    if (cls[a] === 3 || cls[b] === 3 || cls[c] === 3) continue
    const cy = (pos.getY(a) + pos.getY(b) + pos.getY(c)) / 3
    if (cy < yC - 0.26 || cy > yC + 0.5) continue
    const vx = [pos.getX(a), pos.getX(b), pos.getX(c)], vy = [pos.getY(a), pos.getY(b), pos.getY(c)], vz = [pos.getZ(a), pos.getZ(b), pos.getZ(c)]
    const rs = vx.map((x, k) => Math.hypot(x, vz[k] - zA))
    if (Math.min(...rs) > 0.3) continue
    const k = tid.length / 3
    tid.push(a, b, c)
    tv.push(vx[0], vy[0], vz[0], vx[1] - vx[0], vy[1] - vy[0], vz[1] - vz[0], vx[2] - vx[0], vy[2] - vy[0], vz[2] - vz[0])
    all.push(k)
    const az = vx.map((x, m) => Math.atan2(x, vz[m] - zA))
    const d1 = Math.atan2(Math.sin(az[1] - az[0]), Math.cos(az[1] - az[0]))
    const d2 = Math.atan2(Math.sin(az[2] - az[0]), Math.cos(az[2] - az[0]))
    const lo = az[0] + Math.min(0, d1, d2), hi = az[0] + Math.max(0, d1, d2)
    if (Math.min(...rs) < 0.012 || hi - lo > Math.PI) {
      for (const bin of bins) bin.push(k)
    } else {
      for (let j = Math.ceil((lo - 1e-4) / DTH); j <= Math.floor((hi + 1e-4) / DTH); j++) bins[((j % COLS) + COLS) % COLS].push(k)
    }
  }
  const TV = Float64Array.from(tv)
  const hitT: number[] = [], hitK: number[] = [], hitU: number[] = [], hitV: number[] = []
  function castList(list: readonly number[], o: readonly number[], d: readonly number[]) {
    hitT.length = hitK.length = hitU.length = hitV.length = 0
    for (const k of list) {
      const q = k * 9
      const e1x = TV[q + 3], e1y = TV[q + 4], e1z = TV[q + 5], e2x = TV[q + 6], e2y = TV[q + 7], e2z = TV[q + 8]
      const px = d[1] * e2z - d[2] * e2y, py = d[2] * e2x - d[0] * e2z, pz = d[0] * e2y - d[1] * e2x
      const det = e1x * px + e1y * py + e1z * pz
      if (Math.abs(det) < 1e-14) continue
      const inv = 1 / det
      const sx = o[0] - TV[q], sy = o[1] - TV[q + 1], sz = o[2] - TV[q + 2]
      const u = (sx * px + sy * py + sz * pz) * inv
      if (u < -1e-7 || u > 1 + 1e-7) continue
      const qx = sy * e1z - sz * e1y, qy = sz * e1x - sx * e1z, qz = sx * e1y - sy * e1x
      const v = (d[0] * qx + d[1] * qy + d[2] * qz) * inv
      if (v < -1e-7 || u + v > 1 + 1e-7) continue
      const t = (e2x * qx + e2y * qy + e2z * qz) * inv
      if (t > 1e-4 && t < MAX_T) { hitT.push(t); hitK.push(k); hitU.push(u); hitV.push(v) }
    }
    if (!hitT.length) return null
    // first surface out of the body; of coincident cloth / skin layers keep the outermost
    const t0 = Math.min(...hitT)
    let best = -1
    for (let h = 0; h < hitT.length; h++) if (hitT[h] <= t0 + 0.006 && (best < 0 || hitT[h] > hitT[best])) best = h
    return {t: hitT[best], k: hitK[best], u: hitU[best], v: hitV[best]}
  }
  function sampleOf(k: number, u: number, v: number, rho: number, y: number): Sample {
    const vs = [tid[k * 3], tid[k * 3 + 1], tid[k * 3 + 2]], ws = [1 - u - v, u, v]
    const acc = new Map<number, number>()
    for (let m = 0; m < 3; m++)
      for (let c = 0; c < 4; c++) {
        const w = sw![GET[c]](vs[m]) * ws[m]
        if (w <= 0) continue
        const bone = remap[Math.round(si![GET[c]](vs[m]))] ?? 0
        acc.set(bone, (acc.get(bone) ?? 0) + w)
      }
    const top = [...acc.entries()].sort((a, b) => b[1] - a[1]).slice(0, 4)
    const sum = top.reduce((a, e) => a + e[1], 0) || 1
    const main = ws[0] >= ws[1] && ws[0] >= ws[2] ? vs[0] : ws[1] >= ws[2] ? vs[1] : vs[2]
    return {rho, y, cls: cls[main], bi: top.map(e => e[0]), bw: top.map(e => e[1] / sum)}
  }

  const cols: (Sample | null)[][] = []
  for (let j = 0; j < COLS; j++) {
    const th = j * DTH, sth = Math.sin(th), cth = Math.cos(th)
    const column: (Sample | null)[] = []
    for (let r = 0; r < ROWS; r++) {
      const phi = ((PHI_LO + r) * Math.PI) / 180, cp = Math.cos(phi), sp = Math.sin(phi)
      const h = castList(bins[j], [0, yC, zA], [cp * sth, sp, cp * cth])
      column.push(h ? sampleOf(h.k, h.u, h.v, h.t * cp, yC + h.t * sp) : null)
    }
    cols.push(column)
  }
  // neckline per half-plane: scanning down from the head, the first garment-coloured hit
  const kN = new Int16Array(COLS).fill(-1)
  const yRaw = new Float64Array(COLS).fill(NaN), rRaw = new Float64Array(COLS).fill(NaN)
  for (let j = 0; j < COLS; j++) {
    let seenSkin = false
    for (let r = ROWS - 1; r >= 0; r--) {
      const s = cols[j][r]
      if (!s) continue
      if (s.cls === 2) seenSkin = true
      else if (s.cls === 1 && seenSkin) {
        kN[j] = r
        const up = cols[j][r + 1]
        yRaw[j] = up ? (s.y + up.y) / 2 : s.y
        rRaw[j] = up ? (s.rho + up.rho) / 2 : s.rho
        break
      }
    }
  }
  if ([...kN].filter(k => k >= 0).length < COLS / 2) return null
  for (let j = 0; j < COLS; j++)
    if (kN[j] < 0)
      for (let d = 1; d < COLS / 2; d++) {
        const m = [(j + d) % COLS, (j - d + COLS) % COLS].find(q => kN[q] >= 0 && Number.isFinite(yRaw[q]))
        if (m !== undefined) { kN[j] = kN[m]; yRaw[j] = yRaw[m]; rRaw[j] = rRaw[m]; break }
      }
  const yN = new Float64Array(COLS), rN = new Float64Array(COLS)
  const tap = [1, 2, 3, 2, 1]
  for (let j = 0; j < COLS; j++) {
    let ys = 0, rs = 0
    for (let d = -2; d <= 2; d++) {
      const q = (j + d + COLS) % COLS
      ys += yRaw[q] * tap[d + 2]; rs += rRaw[q] * tap[d + 2]
    }
    yN[j] = ys / 9; rN[j] = rs / 9
  }
  for (let j = 1; j < COLS / 2; j++) {
    const m = COLS - j
    const y = (yN[j] + yN[m]) / 2, r = (rN[j] + rN[m]) / 2
    yN[j] = yN[m] = y; rN[j] = rN[m] = r
  }
  return {
    zA, yC, cols, kN, yN, rN,
    cast(o, d) {
      const h = castList(all, o, d)
      if (!h) return null
      const p = [o[0] + d[0] * h.t, o[1] + d[1] * h.t, o[2] + d[2] * h.t]
      const vs = [tid[h.k * 3], tid[h.k * 3 + 1], tid[h.k * 3 + 2]], ws = [1 - h.u - h.v, h.u, h.v]
      const nn = [0, 0, 0]
      for (let m = 0; m < 3; m++) { nn[0] += nrm.getX(vs[m]) * ws[m]; nn[1] += nrm.getY(vs[m]) * ws[m]; nn[2] += nrm.getZ(vs[m]) * ws[m] }
      const l = Math.hypot(nn[0], nn[1], nn[2]) || 1
      let nx = nn[0] / l, ny = nn[1] / l, nz = nn[2] / l
      if (nx * d[0] + ny * d[1] + nz * d[2] < 0) { nx = -nx; ny = -ny; nz = -nz }
      return {s: sampleOf(h.k, h.u, h.v, Math.hypot(p[0], p[2] - zA), p[1]), p, n: [nx, ny, nz]}
    },
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Half-plane helpers
// ---------------------------------------------------------------------------------------------------------------

function curveAt(p: Probe, th: number): Curve {
  const f = wrapAngle(th) / DTH
  const j0 = Math.floor(f) % COLS, j1 = (j0 + 1) % COLS, t = f - Math.floor(f)
  const A = p.cols[j0], B = p.cols[j1]
  const pts: (Sample | null)[] = new Array(ROWS)
  for (let r = 0; r < ROWS; r++) {
    const a = A[r], b = B[r]
    if (a && b) {
      const near = t < 0.5 ? a : b
      pts[r] = {rho: lerp(a.rho, b.rho, t), y: lerp(a.y, b.y, t), cls: near.cls, bi: near.bi, bw: near.bw}
    } else pts[r] = (t < 0.5 ? a ?? b : b ?? a) ?? null
  }
  return {pts, yN: lerp(p.yN[j0], p.yN[j1], t), rN: lerp(p.rN[j0], p.rN[j1], t), kN: Math.round(lerp(p.kN[j0], p.kN[j1], t))}
}

/** Widest neck radius at height y (samples above the neckline); -Infinity when the neck isn't sampled there. */
function neckR(c: Curve, y: number) {
  let best = -Infinity
  let prev: Sample | null = null
  for (let r = Math.max(0, c.kN - 1); r < ROWS; r++) {
    const s = c.pts[r]
    if (!s) { prev = null; continue }
    if (s.y > y + 0.03) break
    if (Math.abs(s.y - y) < 0.004) best = Math.max(best, s.rho)
    if (prev && prev.y !== s.y && (prev.y - y) * (s.y - y) <= 0) best = Math.max(best, lerp(prev.rho, s.rho, (y - prev.y) / (s.y - prev.y)))
    prev = s
  }
  return best
}

/** The cloth below the neckline as a downward polyline (neckline point first), stopped at a jump or a turn up. */
function lowerPath(c: Curve, maxLen: number): {pts: P2[]; anchors: Sample[]} {
  const pts: P2[] = [[c.rN, c.yN]]
  const first = c.pts[c.kN] ?? c.pts[Math.max(0, c.kN - 1)]
  const anchors: Sample[] = first ? [first] : []
  let len = 0
  for (let r = c.kN - 1; r >= 0 && first; r--) {
    const s = c.pts[r]
    if (!s) break
    const last = pts[pts.length - 1]
    const seg = Math.hypot(s.rho - last[0], s.y - last[1])
    if (seg > 0.03 || s.y > last[1] + 0.004) break
    if (seg < 1e-5) continue
    pts.push([s.rho, s.y]); anchors.push(s)
    len += seg
    if (len > maxLen + 0.012) break
  }
  return {pts, anchors}
}
/** Height where the cloth below the neckline reaches radius rho (null on a vertical chest). */
function lowerAt(c: Curve, rho: number) {
  const {pts} = lowerPath(c, 0.05)
  for (let i = 1; i < pts.length; i++)
    if (pts[i][0] >= rho && pts[i - 1][0] < rho) return lerp(pts[i - 1][1], pts[i][1], (rho - pts[i - 1][0]) / (pts[i][0] - pts[i - 1][0]))
  return null
}
function cumLen(pl: readonly P2[]) {
  const cum = [0]
  for (let i = 1; i < pl.length; i++) cum.push(cum[i - 1] + Math.hypot(pl[i][0] - pl[i - 1][0], pl[i][1] - pl[i - 1][1]))
  return cum
}
/** Point + unit direction (downward along the path) + outward normal at arc length s. */
function along(pl: readonly P2[], cum: readonly number[], s: number): {p: P2; d: P2; n: P2} {
  const end = cum[cum.length - 1]
  const x = Math.max(0, Math.min(end, s))
  let i = 1
  while (i < pl.length - 1 && cum[i] < x) i++
  const a = pl[i - 1], b = pl[Math.min(i, pl.length - 1)]
  const seg = Math.max(1e-9, cum[Math.min(i, pl.length - 1)] - cum[i - 1])
  const k = Math.max(0, Math.min(1, (x - cum[i - 1]) / seg))
  let dx = b[0] - a[0], dy = b[1] - a[1]
  const l = Math.hypot(dx, dy) || 1
  dx /= l; dy /= l
  return {p: [lerp(a[0], b[0], k), lerp(a[1], b[1], k)], d: [dx, dy], n: [-dy, dx]}
}
function offsetPath(pl: readonly P2[], dist: number): P2[] {
  return pl.map((q, i) => {
    const a = pl[Math.max(0, i - 1)], b = pl[Math.min(pl.length - 1, i + 1)]
    let dx = b[0] - a[0], dy = b[1] - a[1]
    const l = Math.hypot(dx, dy) || 1
    dx /= l; dy /= l
    return [q[0] - dy * dist, q[1] + dx * dist] as P2
  })
}
function nearestSample(c: Curve, q: P2): Sample {
  let best: Sample | null = null, bd = Infinity
  for (const s of c.pts) {
    if (!s) continue
    const d = (s.rho - q[0]) ** 2 + (s.y - q[1]) ** 2
    if (d < bd) { bd = d; best = s }
  }
  return best ?? {rho: 0, y: 0, cls: 4, bi: [0], bw: [1]}
}

// ---------------------------------------------------------------------------------------------------------------
// Geometry builder
// ---------------------------------------------------------------------------------------------------------------

class Builder {
  pos: number[] = []
  ref: number[] = []
  roles: number[] = []
  ao: number[] = []
  bi: number[] = []
  bw: number[] = []
  tris: number[] = []
  /** R6: vertices that are seam seals by construction (see Built.seam), on top of the neckline band. */
  seal: number[] = []
  readonly zA: number
  constructor(zA: number) {
    this.zA = zA
  }
  at3(th: number, q: P2) {
    return [Math.sin(th) * q[0], q[1], this.zA + Math.cos(th) * q[0]]
  }
  vert(p: readonly number[], role: number, ao: number, s: Sample, ref?: readonly number[]) {
    const i = this.pos.length / 3
    this.pos.push(p[0], p[1], p[2])
    const r = ref ?? p
    this.ref.push(r[0], r[1], r[2])
    this.roles.push(role)
    this.ao.push(ao)
    for (let c = 0; c < 4; c++) { this.bi.push(s.bi[c] ?? 0); this.bw.push(s.bw[c] ?? 0) }
    return i
  }
  /** cols[c][k]: profile k (a closed loop) of column c; open strips get end caps. */
  grid(cols: number[][], closed: boolean, capRole: number) {
    const C = cols.length, K = cols[0].length
    for (let c = 0; c < (closed ? C : C - 1); c++) {
      const nc = (c + 1) % C
      for (let k = 0; k < K; k++) {
        const k1 = (k + 1) % K
        const a = cols[c][k], b = cols[nc][k], d = cols[nc][k1], e = cols[c][k1]
        this.tris.push(a, b, d, a, d, e)
      }
    }
    if (closed) return
    for (const [col, start] of [[cols[0], true], [cols[C - 1], false]] as const) {
      const ctr = [0, 0, 0], rf = [0, 0, 0]
      for (const v of col) for (let m = 0; m < 3; m++) { ctr[m] += this.pos[v * 3 + m] / K; rf[m] += this.ref[v * 3 + m] / K }
      const v0 = col[0]
      const s: Sample = {rho: 0, y: 0, cls: 4, bi: this.bi.slice(v0 * 4, v0 * 4 + 4), bw: this.bw.slice(v0 * 4, v0 * 4 + 4)}
      const ci = this.vert(ctr, capRole, 0.9, s, rf)
      for (let k = 0; k < K; k++) {
        const k1 = (k + 1) % K
        if (start) this.tris.push(ci, col[k], col[k1])
        else this.tris.push(ci, col[k1], col[k])
      }
    }
  }
}

interface BuiltPiece {
  first: number
  count: number
  tris: Uint32Array
}
interface Built {
  count: number
  pos: Float32Array
  nrm: Float32Array
  ref: Float32Array
  bi: Uint16Array
  bw: Float32Array
  role: Uint8Array
  ao: Float32Array
  zone: Uint8Array
  ow: Float32Array
  /**
   * R4-Final: 1 = neckline seam seal. The pieces are laid on the smoothed + mirrored neckline, which can sit ~2 cm
   * under a raw shoulder-top garment edge; there the collar / leaf / hood base tucks into the garment by design
   * (no see-through slit, hidden under the piece itself). Band: <= 3 cm under the local garment top edge, within
   * 2.5 cm of it radially. Runtime ignores it; check-outfits leaves it out of the rest-clearance test.
   * R6: the hood pile is a closed tube, so its inner wall below the standing roll (lining, u >= HOOD_SEAL_INNER: laid on
   * the back cloth, enclosed by the shell) and its thin hem fold (u >= HOOD_SEAL_HEM, both walls: tucked onto the
   * back's inward curve, R7: from the shoulder-blade hollow down) are seals too. The neck-facing roll lining and the
   * outer pile above the hem fold stay tested.
   */
  seam: Uint8Array
  pieces: Record<string, BuiltPiece>
  hood?: BuiltPiece
}

/** Ring frame of a stand collar at azimuth th. */
function ringFrame(p: Probe, spec: RingSpec, th: number) {
  const c = curveAt(p, th)
  const gapC = 0.0022
  let h = spec.hF + ((spec.hB - spec.hF) * (1 - Math.cos(th))) / 2
  if (spec.gap > 0 && spec.corner > 0) {
    const dEnd = Math.max(0, Math.min(wrapAngle(th) - spec.gap, TAU - spec.gap - wrapAngle(th))) * Math.max(0.04, c.rN)
    if (dEnd < spec.corner) h -= spec.corner - Math.sqrt(Math.max(0, spec.corner ** 2 - (spec.corner - dEnd) ** 2))
  }
  const yb = c.yN - 0.0015
  const R0 = Math.max(c.rN, neckR(c, yb + 0.003)) + gapC
  const Rin = (s: number) => Math.max(R0 + spec.lean * s, neckR(c, yb + s) + gapC)
  const tt = (f: number) => spec.t * (1 + 0.25 * (1 - f))
  const ys = lowerAt(c, R0 + tt(0))
  const drop = ys === null ? 0 : Math.max(0, Math.min(0.008, yb - ys - 0.0006))
  return {c, h, yb, R0, Rin, tt, drop}
}

function buildRing(p: Probe, b: Builder, spec: RingSpec) {
  const rl = spec.t / 2
  // profile template: inner wall up, rounded lip, outer wall down (tipping stripes on the outer face)
  type Tp = {side: 0 | 1 | 2; f: number; role: number}
  const tpl: Tp[] = [0, 0.35, 0.7, 1].map(f => ({side: 0 as const, f, role: ROLE.lining}))
  for (const a of [0.25, 0.5, 0.75]) tpl.push({side: 1, f: a * Math.PI, role: ROLE.edge})
  tpl.push({side: 2, f: 1, role: ROLE.shell})
  let lastF = 1
  for (let i = 0; i < spec.stripes; i++) {
    const top = (spec.hB - 0.0055 - i * 0.0055 - rl) / (spec.hB - rl), bot = top - 0.003 / (spec.hB - rl)
    tpl.push({side: 2, f: top, role: ROLE.shell}, {side: 2, f: top, role: ROLE.stripe}, {side: 2, f: bot, role: ROLE.stripe}, {side: 2, f: bot, role: ROLE.shell})
    lastF = bot
  }
  for (const f of [0.7, 0.35, 0]) if (f < lastF - 0.08 || f === 0) tpl.push({side: 2, f, role: ROLE.shell})

  const thetas: number[] = []
  if (spec.gap > 0) {
    const g = spec.gap
    thetas.push(g, g + 0.01, g + 0.025)
    for (let k = 0; k < 48; k++) {
      const th = k * (TAU / 48)
      if (th > g + 0.05 && th < TAU - g - 0.05) thetas.push(th)
    }
    thetas.push(TAU - g - 0.025, TAU - g - 0.01, TAU - g)
  } else {
    for (let k = 0; k < 48; k++) {
      const th = k * (TAU / 48)
      if (!spec.zip || angDist(th, 0) > 0.1) thetas.push(th)
    }
    if (spec.zip) thetas.push(0, 0.05, 0.075, TAU - 0.075, TAU - 0.05)
    thetas.sort((x, y) => x - y)
  }
  const cols: number[][] = []
  for (const th of thetas) {
    const fr = ringFrame(p, spec, th)
    const zip = spec.zip && angDist(th, 0) <= 0.051
    const top = fr.h - rl
    const column: number[] = []
    for (const e of tpl) {
      let q: P2, inner: P2
      if (e.side === 0) {
        const s = e.f * top
        q = inner = [fr.Rin(s), fr.yb + s]
      } else if (e.side === 1) {
        const r0 = fr.Rin(top)
        inner = [r0, fr.yb + top]
        q = [r0 + rl - rl * Math.cos(e.f), fr.yb + top + rl * Math.sin(e.f) * (spec.rib ? 0.9 : 1)]
      } else {
        const s = e.f * top
        inner = [fr.Rin(s), fr.yb + s]
        q = [fr.Rin(s) + fr.tt(e.f), fr.yb + s - (e.f === 0 ? fr.drop : 0)]
      }
      const role = zip && e.side !== 0 ? ROLE.zip : e.role
      const ao = e.side === 0 ? 0.55 + 0.35 * e.f : e.side === 1 ? 1 : 0.84 + 0.16 * e.f
      column.push(b.vert(b.at3(th, q), role, ao, nearestSample(fr.c, inner)))
    }
    cols.push(column)
  }
  b.grid(cols, spec.gap === 0, spec.capRole)
}

/**
 * R6 hood seam seals (Built.seam): lining from u .15 down sits on the back cloth (past the standing roll at every
 * azimuth, u <= .13); from u .64 the pile thins into the hem fold that tucks onto the back — the R5 4 cm extension,
 * whose surface distance dips behind the back's inward curve (host R5: m -25.00 / f -26.68 mm, 0 visible in 28 views).
 * R7: .85 → .64 also seals outer rows 9-10 (u .698 / .796, the shoulder-blade hollow, host R6 -25 mm, 0 visible);
 * outer rows 0-8 (u <= .602, 9 of 13) stay tested.
 */
const HOOD_SEAL_INNER = 0.15
const HOOD_SEAL_HEM = 0.55

function buildHood(p: Probe, b: Builder) {
  const M = 13
  const us = Array.from({length: M}, (_, i) => (i / (M - 1)) ** 1.25)
  // thick rolled fold at the top, the pile tapering down the back to a ~1 cm thick hem (R5: .08, was .06)
  const shape = (u: number) => (u < 0.35 ? 0.62 + 0.38 * Math.sin((Math.PI / 2) * (u / 0.35)) : 0.08 + 0.92 * (1 - smooth(0.35, 1, u)))
  const cols: number[][] = []
  for (let a = -157.5; a <= 157.5 + 1e-6; a += 7.5) {
    const ar = (a * Math.PI) / 180, th = Math.PI + ar
    const c = curveAt(p, th)
    const wB = Math.cos(ar / 2) ** 2
    // R4-Final: a fuller pile that still reads round long hair — thicker behind the neck (5.6 cm), a longer drop down
    // the back and flatter side falloff (wS) so the shoulder-neck sides bulge out past a collarbone bob.
    const wS = Math.cos(ar / 2) ** 1.4
    // R5: the hood bag reads in profile even past a collarbone bob — the roll itself (u < .25: lip height, nape
    // clearance) is unchanged, but the pile drops ~4 cm further down to the upper shoulder blades (L 18.4 → 22.6 cm
    // at the back), its shoulder-side folds widen (wT / wP fall off flatter than wS) and an extra pile (Tp, up to
    // 1.6 cm) fills u .2-.8, laid along the cloth normal (below) so it bulges out to -Z instead of sliding down the back.
    const wT = Math.cos(ar / 2) ** 1.15, wP = Math.cos(ar / 2) ** 0.9
    // (rise keeps R4a's 2.2 cm at the back so the thicker roll's lip stays ~4 mm under the old one, clear of the nape)
    const rise = 0.004 + 0.018 * wS, L = 0.036 + 0.19 * wB ** 1.5, Tm = 0.012 + 0.044 * wT, Tp = 0.016 * wP, gapH = 0.0015
    // inner surface: straight up from the neckline for the standing roll, then down the cloth at a fixed clearance
    const path: P2[] = [1, 0.5, 0].map(f => {
      const y = c.yN + rise * f
      return [Math.max(c.rN, neckR(c, y)) + gapH, y] as P2
    })
    path.push(...offsetPath(lowerPath(c, L).pts, gapH).slice(1))
    const cum = cumLen(path)
    const S = Math.min(rise + L, cum[cum.length - 1])
    // star centre inside the neck base: thickness offsets along its rays never fold over the concave junction
    const star: P2 = [Math.max(0, c.rN - 0.06), c.yN - 0.025 - 0.03 * (1 - wB)]
    const inner: P2[] = [], outer: P2[] = [], anchors: Sample[] = []
    for (const u of us) {
      const at = along(path, cum, u * S), q = at.p
      let dx = q[0] - star[0], dy = q[1] - star[1]
      const l = Math.hypot(dx, dy) || 1
      dx /= l; dy /= l
      // R5: below the roll the thickness turns from the star ray onto the cloth's outward normal (a slow blend over
      // u .25-.85 keeps the outer surface monotonic — no fold — while the pile stands off the back)
      const kn = smooth(0.25, 0.85, u)
      dx = lerp(dx, at.n[0], kn); dy = lerp(dy, at.n[1], kn)
      const ln = Math.hypot(dx, dy) || 1
      dx /= ln; dy /= ln
      const T0 = Tm * shape(u) + Tp * smooth(0.2, 0.45, u) * (1 - 0.55 * smooth(0.75, 1, u))
      inner.push(q)
      outer.push([q[0] + dx * T0, q[1] + dy * T0])
      anchors.push(nearestSample(c, q))
    }
    const column: number[] = []
    const in3 = inner.map(q => b.at3(th, q))
    for (let i = M - 1; i >= 0; i--) {
      const v = b.vert(in3[i], ROLE.lining, 0.6 + 0.3 * (1 - us[i]), anchors[i])
      if (us[i] >= HOOD_SEAL_INNER) b.seal.push(v)
      column.push(v)
    }
    // rounded lip between the inner and outer top
    const i0 = inner[0], o0 = outer[0]
    const half = Math.hypot(o0[0] - i0[0], o0[1] - i0[1]) / 2
    const w: P2 = [(o0[0] - i0[0]) / (2 * half || 1), (o0[1] - i0[1]) / (2 * half || 1)]
    // lip bulge: the perpendicular of the inner→outer chord that points up over the roll
    const up: P2 = w[0] >= 0 ? [-w[1], w[0]] : [w[1], -w[0]]
    const mid: P2 = [(i0[0] + o0[0]) / 2, (i0[1] + o0[1]) / 2]
    for (const al of [0.25, 0.5, 0.75]) {
      const ang = al * Math.PI
      const q: P2 = [mid[0] - Math.cos(ang) * half * w[0] + Math.sin(ang) * half * 0.8 * up[0], mid[1] - Math.cos(ang) * half * w[1] + Math.sin(ang) * half * 0.8 * up[1]]
      column.push(b.vert(b.at3(th, q), ROLE.shell, 0.98, anchors[0], in3[0]))
    }
    for (let i = 0; i < M; i++) {
      const ao = (1 - 0.25 * smooth(0.55, 1, us[i])) * (Math.abs(a) < 1e-6 && us[i] > 0.12 ? 0.86 : 1)
      const v = b.vert(b.at3(th, outer[i]), ROLE.shell, ao, anchors[i], in3[i])
      if (us[i] >= HOOD_SEAL_HEM) b.seal.push(v)
      column.push(v)
    }
    cols.push(column)
  }
  b.grid(cols, false, ROLE.shell)
}

function buildCords(p: Probe, b: Builder) {
  const rows = 13, seg = 6
  for (const side of [-1, 1]) {
    const path: {p: number[]; n: number[]; s: Sample}[] = []
    for (let i = 0; i < rows; i++) {
      const t = i / (rows - 1)
      const x = side * (0.024 + 0.012 * t)
      const c = curveAt(p, Math.atan2(x, 0.07))
      const y = c.yN - 0.004 - 0.105 * t
      const hit = p.cast([x, y, p.zA], [0, 0, 1])
      if (!hit) break
      // R4-Final: the thicker cord stands proud of the chest (3.4 mm clear at the ends) and bows ~2.6 mm forward
      // mid-length, so it never lies flat in the front view.
      const off = 0.0068 + 0.0026 * Math.sin(Math.PI * t)
      path.push({p: [hit.p[0] + hit.n[0] * off, hit.p[1] + hit.n[1] * off, hit.p[2] + hit.n[2] * off], n: hit.n, s: hit.s})
    }
    if (path.length < rows) continue
    const cols: number[][] = []
    for (let i = 0; i < rows; i++) {
      const a = path[Math.max(0, i - 1)].p, c = path[Math.min(rows - 1, i + 1)].p
      const tg = new T.Vector3(c[0] - a[0], c[1] - a[1], c[2] - a[2]).normalize()
      const nv = new T.Vector3(path[i].n[0], path[i].n[1], path[i].n[2])
      const bv = new T.Vector3().crossVectors(tg, nv).normalize()
      const nn = new T.Vector3().crossVectors(bv, tg).normalize()
      const tip = i >= rows - 2
      const r = tip ? 0.0042 : 0.0034
      const column: number[] = []
      for (let k = 0; k < seg; k++) {
        const ang = (k / seg) * TAU
        const q = [0, 1, 2].map(m => path[i].p[m] + r * (Math.cos(ang) * nn.getComponent(m) + Math.sin(ang) * bv.getComponent(m)))
        column.push(b.vert(q, tip ? ROLE.tip : ROLE.cord, tip ? 1 : 0.97 + 0.03 * Math.cos(ang), path[i].s))
      }
      cols.push(column)
    }
    b.grid(cols, false, ROLE.tip)
  }
}

function buildLeaf(p: Probe, b: Builder, spec: LeafSpec) {
  const band = PIECES[spec.band] as RingSpec
  const tk = 0.003
  const vs = [0, 0.1, 0.25, 0.42, 0.6, 0.76, 0.88, 1]
  const th0 = spec.start
  // underside of the leaf at azimuth th: over the band top, down its outer wall, then out over the cloth
  const pathAt = (th: number) => {
    const fr = ringFrame(p, band, th)
    const A: P2 = [fr.Rin(fr.h) + band.t + 0.0025, fr.yb + fr.h + 0.0016]
    const B: P2 = [fr.R0 + band.t * 1.25 + 0.0025, fr.yb - fr.drop * 0.5]
    const body = offsetPath(lowerPath(fr.c, 0.12).pts, 0.0035).filter(q => q[0] > B[0] + 0.001 && q[1] < B[1])
    const pts = [A, B, ...body]
    return {c: fr.c, pts, cum: cumLen(pts)}
  }
  const thetas = [th0]
  for (let k = 0; k < 48; k++) {
    const th = k * (TAU / 48)
    if (th > th0 + 0.05 && th < TAU - th0 - 0.05) thetas.push(th)
  }
  thetas.push(TAU - th0)
  const cols: number[][] = []
  for (const thc of thetas) {
    const bk = (1 - Math.cos(thc)) / 2
    const dEnd = Math.min(thc - th0, TAU - th0 - thc)
    const pt = 1 - smooth(0, 0.4, dEnd)
    const W = 0.04 - 0.004 * bk + 0.03 * pt
    const spr = (thc < Math.PI ? 1 : -1) * 0.22 * pt
    const U: {th: number; p: P2; d: P2; n: P2; s: Sample}[] = vs.map(v => {
      const th = thc + spr * v
      const pa = pathAt(th)
      const q = along(pa.pts, pa.cum, v * Math.min(W, pa.cum[pa.cum.length - 1]))
      return {th, ...q, s: nearestSample(pa.c, q.p)}
    })
    const column: number[] = []
    const u0 = U[0]
    const fold: P2 = [u0.p[0] + u0.n[0] * tk * 0.5 - u0.d[0] * tk * 0.6, u0.p[1] + u0.n[1] * tk * 0.5 - u0.d[1] * tk * 0.6]
    column.push(b.vert(b.at3(u0.th, fold), ROLE.shell, 1, u0.s))
    U.forEach((u, i) => {
      const q: P2 = [u.p[0] + u.n[0] * tk, u.p[1] + u.n[1] * tk]
      column.push(b.vert(b.at3(u.th, q), vs[i] === 0.88 ? ROLE.stitch : ROLE.shell, 1 - 0.06 * vs[i], u.s))
    })
    const ue = U[U.length - 1]
    const edge: P2 = [ue.p[0] + ue.n[0] * tk * 0.5 + ue.d[0] * tk * 0.5, ue.p[1] + ue.n[1] * tk * 0.5 + ue.d[1] * tk * 0.5]
    column.push(b.vert(b.at3(ue.th, edge), ROLE.edge, 0.92, ue.s))
    for (let i = U.length - 1; i >= 0; i--) column.push(b.vert(b.at3(U[i].th, U[i].p), ROLE.lining, 0.62, U[i].s))
    cols.push(column)
  }
  b.grid(cols, false, ROLE.edge)
}

function finishPiece(b: Builder, start: number, triStart: number) {
  const P = b.pos, tr = b.tris
  // outward winding: flip the piece if its signed volume is negative (closed tubes / capped strips)
  let cx = 0, cy = 0, cz = 0, nv = 0
  for (let v = start; v < P.length / 3; v++) { cx += P[v * 3]; cy += P[v * 3 + 1]; cz += P[v * 3 + 2]; nv++ }
  cx /= nv || 1; cy /= nv || 1; cz /= nv || 1
  let vol = 0
  for (let t = triStart; t < tr.length; t += 3) {
    const a = tr[t] * 3, bb = tr[t + 1] * 3, c = tr[t + 2] * 3
    const ax = P[a] - cx, ay = P[a + 1] - cy, az = P[a + 2] - cz
    const bx = P[bb] - cx, by = P[bb + 1] - cy, bz = P[bb + 2] - cz
    const qx = P[c] - cx, qy = P[c + 1] - cy, qz = P[c + 2] - cz
    vol += ax * (by * qz - bz * qy) - ay * (bx * qz - bz * qx) + az * (bx * qy - by * qx)
  }
  if (vol < 0) for (let t = triStart; t < tr.length; t += 3) { const s = tr[t + 1]; tr[t + 1] = tr[t + 2]; tr[t + 2] = s }
}

function buildAll(p: Probe): Built {
  const b = new Builder(p.zA)
  const ranges: Record<string, {first: number; count: number; t0: number; t1: number; rib: boolean; ow: number}> = {}
  for (const [name, spec] of Object.entries(PIECES)) {
    const first = b.pos.length / 3, t0 = b.tris.length
    if (spec.kind === 'ring') buildRing(p, b, spec)
    else if (spec.kind === 'hood') buildHood(p, b)
    else if (spec.kind === 'cords') buildCords(p, b)
    else buildLeaf(p, b, spec)
    finishPiece(b, first, t0)
    ranges[name] = {first, count: b.pos.length / 3 - first, t0, t1: b.tris.length, rib: spec.kind === 'ring' && spec.rib, ow: spec.ow}
  }
  const count = b.pos.length / 3
  const pos = Float32Array.from(b.pos)
  const nrm = new Float32Array(count * 3)
  for (let t = 0; t < b.tris.length; t += 3) {
    const a = b.tris[t] * 3, bb = b.tris[t + 1] * 3, c = b.tris[t + 2] * 3
    const ux = pos[bb] - pos[a], uy = pos[bb + 1] - pos[a + 1], uz = pos[bb + 2] - pos[a + 2]
    const vx = pos[c] - pos[a], vy = pos[c + 1] - pos[a + 1], vz = pos[c + 2] - pos[a + 2]
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx
    for (const v of [a, bb, c]) { nrm[v] += nx; nrm[v + 1] += ny; nrm[v + 2] += nz }
  }
  for (let v = 0; v < count; v++) {
    const l = Math.hypot(nrm[v * 3], nrm[v * 3 + 1], nrm[v * 3 + 2])
    if (l > 1e-12) { nrm[v * 3] /= l; nrm[v * 3 + 1] /= l; nrm[v * 3 + 2] /= l } else nrm[v * 3 + 1] = 1
  }
  const role = Uint8Array.from(b.roles)
  const zone = new Uint8Array(count), ow = new Float32Array(count)
  const pieces: Record<string, BuiltPiece> = {}
  for (const [name, r] of Object.entries(ranges)) {
    for (let v = r.first; v < r.first + r.count; v++) {
      const ro = role[v]
      zone[v] = ro === ROLE.zip || ro === ROLE.glint || ro === ROLE.cord || ro === ROLE.tip ? DETAIL_ZONE.smooth : r.rib ? DETAIL_ZONE.rib : DETAIL_ZONE.weave
      ow[v] = r.ow
    }
    pieces[name] = {first: r.first, count: r.count, tris: Uint32Array.from(b.tris.slice(r.t0, r.t1))}
  }
  // neckline seam seal (see Built.seam): local garment top edge per half-plane = max(smoothed neckline, raw hit)
  const yTop = new Float64Array(COLS), rTop = new Float64Array(COLS)
  for (let j = 0; j < COLS; j++) {
    const s = p.kN[j] >= 0 ? p.cols[j][p.kN[j]] : null
    yTop[j] = Math.max(p.yN[j], s?.y ?? -Infinity)
    rTop[j] = Math.max(p.rN[j], s?.rho ?? -Infinity)
  }
  const seam = new Uint8Array(count)
  for (let v = 0; v < count; v++) {
    const x = pos[v * 3], y = pos[v * 3 + 1], z = pos[v * 3 + 2] - p.zA
    const f = wrapAngle(Math.atan2(x, z)) / DTH
    const j0 = Math.floor(f) % COLS, j1 = (j0 + 1) % COLS, t = f - Math.floor(f)
    const yt = lerp(yTop[j0], yTop[j1], t), rt = lerp(rTop[j0], rTop[j1], t)
    seam[v] = y < yt + 0.002 && y > yt - 0.03 && Math.hypot(x, z) < rt + 0.025 ? 1 : 0
  }
  for (const v of b.seal) seam[v] = 1
  return {
    count, pos, nrm, ref: Float32Array.from(b.ref), bi: Uint16Array.from(b.bi), bw: Float32Array.from(b.bw),
    role, ao: Float32Array.from(b.ao), zone, ow, seam, pieces, hood: pieces.hood,
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Bake + runtime API (pure data; used by outfits.ts)
// ---------------------------------------------------------------------------------------------------------------

export interface StarterDetailBake {
  /** first appended vertex (= the glb body vertex count) */
  base: number
  count: number
  built: Built
  /** absolute vertex ids of each top's detail triangles */
  tris: Map<string, Uint32Array>
  hoodSquash: number
}

const BUILT = new Map<string, Built>()
const BAKES = new WeakMap<T.BufferGeometry, StarterDetailBake>()

function handle(base: number, built: Built): StarterDetailBake {
  // NaN: the first settle always writes (a cloned geometry may carry a folded hood)
  return {base, count: built.count, built, tris: new Map(), hoodSquash: NaN}
}

/** The bake of a creator body geometry (also after a geometry clone), or undefined. */
export function starterDetailsOf(geometry: T.BufferGeometry): StarterDetailBake | undefined {
  const have = BAKES.get(geometry)
  if (have) return have
  const base = geometry.userData.starterDetailBase as number | undefined
  const built = BUILT.get(geometry.userData.starterDetailKey as string)
  if (base === undefined || !built || geometry.getAttribute('position')?.count !== base + built.count) return undefined
  const h = handle(base, built)
  BAKES.set(geometry, h)
  return h
}

/**
 * Appends every detail piece to the creator body geometry once (idempotent; fitted per body + face shape and cached).
 * Call before `addOutline` so the ink hull picks up the details' normals and `aOutlineW`.
 */
export function bakeStarterDetails(mesh: T.SkinnedMesh, avatar: Pick<Avatar, 'body' | 'face'>): StarterDetailBake | undefined {
  const g = mesh.geometry
  const existing = starterDetailsOf(g)
  if (existing || g.userData.starterDetailBase !== undefined) return existing
  const pos = g.getAttribute('position') as Attr | undefined
  if (!pos || !g.getIndex()) return undefined
  const key = `${avatar.body}:${avatar.face}:${pos.count}`
  const cached = BUILT.get(key)
  const probe = cached ? null : probeBody(mesh)
  if (!cached && !probe) return undefined
  const built = cached ?? buildAll(probe!)
  BUILT.set(key, built)
  const base = pos.count, extra = built.count
  const fills: Record<string, readonly [ArrayLike<number>, number]> = {
    position: [built.pos, 3], normal: [built.nrm, 3], aOutlineNormal: [built.nrm, 3], skinIndex: [built.bi, 4], skinWeight: [built.bw, 4],
    clothZone: [built.zone, 1], aOutlineW: [built.ow, 1],
  }
  for (const [name, attr] of Object.entries(g.attributes) as [string, Attr][]) {
    const s = attr.itemSize
    const src = attr instanceof T.InterleavedBufferAttribute ? attr.data.array : attr.array
    const Ctor = src.constructor as new (length: number) => Float32Array
    const dst = new T.BufferAttribute(new Ctor((base + extra) * s), s, attr.normalized)
    for (let i = 0; i < base; i++) for (let c = 0; c < s; c++) dst[SET[c]](i, attr[GET[c]](i))
    const fill = fills[name]
    for (let i = 0; i < extra; i++)
      for (let c = 0; c < s; c++) {
        const v = fill ? (c < fill[1] ? fill[0][i * fill[1] + c] : 0) : name === 'color' ? (c === 3 ? 1 : 0.5) : 0
        dst[SET[c]](base + i, v)
      }
    g.setAttribute(name, dst)
  }
  for (const [name, list] of Object.entries(g.morphAttributes)) {
    ;(g.morphAttributes as Record<string, Attr[]>)[name] = list.map(attr => {
      const s = attr.itemSize
      const dst = new T.BufferAttribute(new Float32Array((base + extra) * s), s)
      for (let i = 0; i < base; i++) for (let c = 0; c < s; c++) dst[SET[c]](i, attr[GET[c]](i))
      if (!g.morphTargetsRelative && (name === 'position' || name === 'normal'))
        for (let i = 0; i < extra; i++) for (let c = 0; c < s; c++) dst[SET[c]](base + i, (name === 'position' ? built.pos : built.nrm)[i * 3 + c] ?? 0)
      return dst
    })
  }
  const ow = new Float32Array(base + extra).fill(1)
  ow.set(built.ow, base)
  g.setAttribute('aOutlineW', new T.BufferAttribute(ow, 1))
  g.userData.starterDetailBase = base
  g.userData.starterDetailKey = key
  g.boundingBox = null
  g.boundingSphere = null
  ;(mesh as {boundingSphere: T.Sphere | null; boundingBox: T.Box3 | null}).boundingSphere = null
  ;(mesh as {boundingSphere: T.Sphere | null; boundingBox: T.Box3 | null}).boundingBox = null
  const h = handle(base, built)
  BAKES.set(g, h)
  return h
}

/** Absolute vertex ids of the 3D detail triangles drawn with this top (null: none). */
export function starterDetailTriangles(bake: StarterDetailBake, topId: string): Uint32Array | null {
  const look = STARTER_DETAIL_LOOKS[topId]
  if (!look) return null
  let tris = bake.tris.get(topId)
  if (!tris) {
    const parts = look.pieces.map(n => bake.built.pieces[n]).filter((x): x is BuiltPiece => !!x)
    tris = new Uint32Array(parts.reduce((a, q) => a + q.tris.length, 0))
    let o = 0
    for (const q of parts) {
      for (let i = 0; i < q.tris.length; i++) tris[o + i] = q.tris[i] + bake.base
      o += q.tris.length
    }
    bake.tris.set(topId, tris)
  }
  return tris.length ? tris : null
}
/** Largest per-top detail index count (sizes the controller's fixed dynamic index). */
export function starterDetailMaxIndex(bake: StarterDetailBake): number {
  return Math.max(0, ...Object.keys(STARTER_DETAIL_LOOKS).map(id => starterDetailTriangles(bake, id)?.length ?? 0))
}

const _tone = new T.Color()
function resolveTone(out: T.Color, spec: string, primary: T.Color, accent: T.Color) {
  const [head, k] = spec.split('~')
  if (head === '') out.copy(primary)
  else if (head === '@a') out.copy(accent)
  else out.set(head)
  if (k !== undefined) out.multiplyScalar(Number(k))
  return out
}

/** Vertex colours (linear, x baked AO) of the current top's detail pieces. */
export function paintStarterDetails(bake: StarterDetailBake, topId: string, primary: T.Color, accent: T.Color, col: T.BufferAttribute | T.InterleavedBufferAttribute) {
  const look = STARTER_DETAIL_LOOKS[topId]
  if (!look) return
  const tones = ROLE_NAMES.map(r => resolveTone(new T.Color(), look.tones?.[r] ?? DEFAULT_TONES[r], primary, accent))
  const {role, ao} = bake.built
  for (const name of look.pieces) {
    const piece = bake.built.pieces[name]
    if (!piece) continue
    for (let v = piece.first; v < piece.first + piece.count; v++) {
      _tone.copy(tones[role[v]] ?? tones[0]).multiplyScalar(ao[v])
      col.setXYZ(bake.base + v, _tone.r, _tone.g, _tone.b)
    }
  }
}

/**
 * Any bag hangs on the back: the hood pile below the bag top (rest y ~1.445) folds flat under it, the roll behind
 * the neck stays. Returns true when positions changed.
 */
export function settleStarterHood(bake: StarterDetailBake, position: T.BufferAttribute | T.InterleavedBufferAttribute, bag: boolean) {
  // R4-Final: .12 of the thicker pile kept the folded layer under a bag as thin as R4a's .14 of 4.6 cm; R5's fuller
  // pile (up to ~7 cm) folds to .095 → the same ~6.7 mm flat layer, so any bag still sits on a flat back
  const k = bag ? 0.095 : 1
  const hood = bake.built.hood
  if (!hood || bake.hoodSquash === k) return false
  bake.hoodSquash = k
  const {pos, ref} = bake.built
  for (let v = hood.first; v < hood.first + hood.count; v++) {
    const f = lerp(k, 1, smooth(1.445, 1.49, ref[v * 3 + 1]))
    position.setXYZ(bake.base + v,
      ref[v * 3] + (pos[v * 3] - ref[v * 3]) * f,
      ref[v * 3 + 1] + (pos[v * 3 + 1] - ref[v * 3 + 1]) * f,
      ref[v * 3 + 2] + (pos[v * 3 + 2] - ref[v * 3 + 2]) * f)
  }
  return true
}
