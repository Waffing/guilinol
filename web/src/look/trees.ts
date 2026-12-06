import * as THREE from 'three'
import {treeCards} from './tree-cards'
import {shareAtmosphere} from './atmosphere'
import {getTreeAtlas} from './tree-atlas'
import treeSpecs from '../../../pipeline/tree-specs.json'
import {look} from './config'
import {RENDER_RADIUS_DEFAULT, deriveRangeMetrics} from '../render-range'

type Vec2 = [number, number]
type Vec3 = [number, number, number]
type VariantSpec = {
  scale: Vec3
  lean: number
  bend?: number
  spread?: number
  bloom?: number
  tint: Vec3
}
type PartSpec = Record<string, any>
type SpeciesSpec = {
  id: number
  name: string
  zh: string
  latin: string
  variants: VariantSpec[]
  near: PartSpec[]
  mid: PartSpec[]
  far: PartSpec[]
}

const specs = (treeSpecs as unknown as {species: SpeciesSpec[]}).species
export const TREE_SPECIES_COUNT = specs.length

const tmpC0 = new THREE.Color(), tmpC1 = new THREE.Color(), tmpC2 = new THREE.Color(), tmpOut = new THREE.Color()
const tmpObj = new THREE.Object3D()

// Standard outward-facing unit icosahedron + 1-level geodesic subdivision (42 verts, 80 tris)
const PHI = (1 + Math.sqrt(5)) / 2
const ICO_RAW: Vec3[] = [
  [-1, PHI, 0], [1, PHI, 0], [-1, -PHI, 0], [1, -PHI, 0],
  [0, -1, PHI], [0, 1, PHI], [0, -1, -PHI], [0, 1, -PHI],
  [PHI, 0, -1], [PHI, 0, 1], [-PHI, 0, -1], [-PHI, 0, 1],
]
const ICO_VERTS: Vec3[] = ICO_RAW.map(([x, y, z]) => {
  const ln = Math.hypot(x, y, z)
  return [x / ln, y / ln, z / ln]
})
const ICO_FACES: [number, number, number][] = [
  [0, 11, 5], [0, 5, 1], [0, 1, 7], [0, 7, 10], [0, 10, 11],
  [1, 5, 9], [5, 11, 4], [11, 10, 2], [10, 7, 6], [7, 1, 8],
  [3, 9, 4], [3, 4, 2], [3, 2, 6], [3, 6, 8], [3, 8, 9],
  [4, 9, 5], [2, 4, 11], [6, 2, 10], [8, 6, 7], [9, 8, 1],
]

function subdivideIco(verts: Vec3[], faces: [number, number, number][]) {
  const vOut: Vec3[] = verts.slice()
  const cache = new Map<string, number>()
  const mid = (i: number, j: number) => {
    const key = i < j ? `${i}_${j}` : `${j}_${i}`
    const hit = cache.get(key)
    if (hit !== undefined) return hit
    const [ax, ay, az] = vOut[i], [bx, by, bz] = vOut[j]
    const mx = (ax + bx) * 0.5, my = (ay + by) * 0.5, mz = (az + bz) * 0.5
    const ln = Math.hypot(mx, my, mz)
    const idx = vOut.length
    vOut.push([mx / ln, my / ln, mz / ln])
    cache.set(key, idx)
    return idx
  }
  const fOut: [number, number, number][] = []
  for (const [a, b, c] of faces) {
    const ab = mid(a, b), bc = mid(b, c), ca = mid(c, a)
    fOut.push([a, ab, ca], [b, bc, ab], [c, ca, bc], [ab, bc, ca])
  }
  return {verts: vOut, faces: fOut}
}

const ICO_1 = subdivideIco(ICO_VERTS, ICO_FACES)
const SOLID_TILE: Vec2 = [3, 3]
const UNIT_UVS: [Vec2, Vec2, Vec2] = [[0.5, 0.5], [0.5, 0.5], [0.5, 0.5]]

function evalBlob(
  [rx, ry, rz]: Vec3, [px, py, pz]: Vec3, yaw: number, seed: number, subdiv: number, jitter = 0.15,
): {tris: Vec3[][]; center: Vec3} {
  const verts = subdiv >= 1 ? ICO_1.verts : ICO_VERTS
  const faces = subdiv >= 1 ? ICO_1.faces : ICO_FACES
  const cy = Math.cos(yaw), sy = Math.sin(yaw)
  const pts: Vec3[] = verts.map(([ux, uy, uz]) => {
    const d1 = Math.sin(seed * 1.73 + ux * 3.17 + uy * 2.63 + uz * 3.53)
    const d2 = Math.cos(seed * 2.91 - ux * 4.31 + uy * 3.79 - uz * 2.87)
    const disp = 1 + jitter * (0.62 * d1 + 0.38 * d2)
    const lx = ux * rx * disp, ly = uy * ry * disp, lz = uz * rz * disp
    return [lx * cy + lz * sy + px, ly + py, -lx * sy + lz * cy + pz]
  })
  return {tris: faces.map(([a, b, c]) => [pts[a], pts[b], pts[c]]), center: [px, py, pz]}
}

function chaikinPts(pts: number[][]): number[][] {
  if (pts.length < 3) return pts
  const out: number[][] = [pts[0]]
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i], b = pts[i + 1]
    out.push([a[0] * 0.75 + b[0] * 0.25, a[1] * 0.75 + b[1] * 0.25, a[2] * 0.75 + b[2] * 0.25, a[3] * 0.75 + b[3] * 0.25])
    out.push([a[0] * 0.25 + b[0] * 0.75, a[1] * 0.25 + b[1] * 0.75, a[2] * 0.25 + b[2] * 0.75, a[3] * 0.25 + b[3] * 0.75])
  }
  out.push(pts[pts.length - 1])
  return out
}

function evalTube(
  pts: number[][], sides: number, flute?: number[], fin?: number[], smooth = false,
): {tris: Vec3[][]; norms: Vec3[][]; uvs: Vec2[][]} {
  if (smooth) pts = chaikinPts(pts)
  const rings: Vec3[][] = [], ringNorms: Vec3[][] = [], arcVs: number[] = []
  const n = pts.length
  const finRad = fin ? fin[0] : 1
  const finTan = fin ? fin[1] : 1
  const fluteFreq = flute ? flute[0] : 0
  const fluteAmp = flute ? flute[1] : 0
  const fluteTwist = flute && flute.length > 2 ? flute[2] : 0

  let rSum = 0, arc = 0
  for (let i = 0; i < n; i++) rSum += pts[i][3]
  const avgR = rSum / Math.max(1, n)
  const avgCirc = Math.max(0.50, Math.PI * 2 * avgR)
  const repeatU = avgR < 0.14 ? 1 : Math.max(1, Math.round(avgCirc / 0.85))
  // Match V tile period to circumference so bark texels stay 1:1 square on trunks AND thin limbs (ZERO vertical smearing!)
  const vPeriod = Math.max(0.48, Math.min(1.30, (avgCirc / repeatU) * 1.05))
  for (let i = 0; i < n; i++) {
    if (i > 0) {
      arc += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1], pts[i][2] - pts[i - 1][2])
    }
    arcVs.push(arc / vPeriod)
  }

  for (let i = 0; i < n; i++) {
    const [cx, cy, cz, r] = pts[i]
    const p0 = pts[Math.max(0, i - 1)], p1 = pts[Math.min(n - 1, i + 1)]
    let tx = p1[0] - p0[0], ty = p1[1] - p0[1], tz = p1[2] - p0[2]
    const tl = Math.hypot(tx, ty, tz) || 1
    tx /= tl; ty /= tl; tz /= tl
    let ux: number, uy: number, uz: number
    const hl = Math.hypot(cx, cz)
    if (fin && hl > 1e-3) {
      const rxh = cx / hl, rzh = cz / hl
      const dotT = rxh * tx + rzh * tz
      ux = rxh - dotT * tx; uy = -dotT * ty; uz = rzh - dotT * tz
    } else {
      const upX = Math.abs(ty) > 0.92 ? 1 : 0, upY = Math.abs(ty) > 0.92 ? 0 : 1
      ux = -tz * upY; uy = tz * upX; uz = tx * upY - ty * upX
    }
    const ul = Math.hypot(ux, uy, uz) || 1
    ux /= ul; uy /= ul; uz /= ul
    const vx = ty * uz - tz * uy, vy = tz * ux - tx * uz, vz = tx * uy - ty * ux
    const ring: Vec3[] = [], nring: Vec3[] = []
    for (let s = 0; s < sides; s++) {
      const ang = (s / sides) * Math.PI * 2, ca = Math.cos(ang), sa = Math.sin(ang)
      const rm = fluteFreq > 0 ? 1 + fluteAmp * Math.sin(fluteFreq * ang + cy * fluteTwist) : 1
      const ru = r * rm * finRad, rv = r * rm * finTan
      const ox = ca * ru * ux + sa * rv * vx
      const oy = ca * ru * uy + sa * rv * vy
      const oz = ca * ru * uz + sa * rv * vz
      ring.push([cx + ox, cy + oy, cz + oz])
      const nx = (ca / finRad) * ux + (sa / finTan) * vx
      const ny = (ca / finRad) * uy + (sa / finTan) * vy
      const nz = (ca / finRad) * uz + (sa / finTan) * vz
      const nl = Math.hypot(nx, ny, nz) || 1
      nring.push([nx / nl, ny / nl, nz / nl])
    }
    rings.push(ring)
    ringNorms.push(nring)
  }
  const tris: Vec3[][] = [], norms: Vec3[][] = [], uvs: Vec2[][] = []
  for (let i = 0; i < n - 1; i++) {
    const r0 = rings[i], r1 = rings[i + 1], n0 = ringNorms[i], n1 = ringNorms[i + 1]
    const v0 = arcVs[i], v1 = arcVs[i + 1]
    for (let s = 0; s < sides; s++) {
      const sn = (s + 1) % sides
      const u0 = (s / sides) * repeatU
      const u1 = ((s + 1) / sides) * repeatU
      tris.push([r0[s], r0[sn], r1[sn]], [r0[s], r1[sn], r1[s]])
      norms.push([n0[s], n0[sn], n1[sn]], [n0[s], n1[sn], n1[s]])
      uvs.push([[u0, v0], [u1, v0], [u1, v1]], [[u0, v0], [u1, v1], [u0, v1]])
    }
  }
  return {tris, norms, uvs}
}

function evalBundles(clusters: any[]): {tris: Vec3[][]; norms: Vec3[][]; uvs: Vec2[][]} {
  const tris: Vec3[][] = [], norms: Vec3[][] = [], uvs: Vec2[][] = []
  for (let ci = 0; ci < clusters.length; ci++) {
    const cl = clusters[ci]
    const [ox, oy, oz] = cl.p as Vec3
    const sp = cl.spread as number, r = cl.r as number, lengths = cl.lengths as number[]
    for (let k = 0; k < lengths.length; k++) {
      const ln = lengths[k]
      const ang = (k / lengths.length) * Math.PI * 2 + ci * 0.7
      const dx = Math.cos(ang) * sp, dz = Math.sin(ang) * sp
      const sx = Math.sin(ci * 1.9 + k * 2.3) * 0.10, sz = Math.cos(ci * 1.5 + k * 2.7) * 0.10
      const res = evalTube([
        [ox + dx * 0.45, oy + 0.15, oz + dz * 0.45, r],
        [ox + dx + sx * 0.5, oy - ln * 0.52, oz + dz + sz * 0.5, r * 0.68],
        [ox + dx * 1.15 + sx, oy - ln, oz + dz * 1.15 + sz, r * 0.28],
      ], 3)
      tris.push(...res.tris)
      norms.push(...res.norms)
      uvs.push(...res.uvs)
    }
  }
  return {tris, norms, uvs}
}

function evalWhorl(y: number, r: number, thick: number, lift: number, lobes: number, yaw: number, seed: number): Vec3[][] {
  const tris: Vec3[][] = []
  for (let i = 0; i < lobes; i++) {
    const ang = yaw + (i / lobes) * Math.PI * 2 + Math.sin(seed + i * 1.7) * 0.08
    const cs = Math.cos(ang), sn = Math.sin(ang)
    const rl = r * (0.90 + 0.16 * Math.sin(seed * 1.3 + i * 2.5))
    const w = rl * 0.44
    const p = (rad: number, lat: number, yy: number): Vec3 => [cs * rad - sn * lat, yy, sn * rad + cs * lat]
    const apex = p(0, 0, y + thick * 0.52)
    const base = p(0, 0, y - thick * 0.28)
    const mL = p(rl * 0.52, w, y + thick * 0.24 + lift * 0.22)
    const mR = p(rl * 0.52, -w, y + thick * 0.24 + lift * 0.22)
    const mB = p(rl * 0.52, 0, y - thick * 0.22)
    const tip = p(rl, 0, y + lift)
    tris.push(
      [apex, mL, tip], [apex, tip, mR], [apex, mR, mL],
      [base, mB, mL], [base, mR, mB], [mB, tip, mL], [mB, mR, tip],
    )
  }
  return tris
}

function evalFronds(
  [ox, oy, oz]: Vec3, count: number, length: number, width: number, rise: number, droop: number, segs: number, phase = 0,
): Vec3[][] {
  const tris: Vec3[][] = []
  for (let i = 0; i < count; i++) {
    const ang = phase + (i / count) * Math.PI * 2
    const cs = Math.cos(ang), sn = Math.sin(ang)
    const fLen = length * (0.94 + 0.10 * Math.sin(i * 2.3))
    const ring: [Vec3, Vec3, Vec3][] = []
    for (let s = 0; s <= segs; s++) {
      const t = s / segs
      const r = fLen * t
      const y = oy + rise * Math.sin(t * Math.PI * 0.68) - droop * t * t
      const w = width * Math.sin(Math.min(1, t * 1.05) * Math.PI * 0.85) * (1 - 0.12 * t)
      const vDrop = w * 0.30
      const wp = (rad: number, lat: number, yy: number): Vec3 => [ox + cs * rad - sn * lat, yy, oz + sn * rad + cs * lat]
      ring.push([wp(r, 0, y), wp(r, w, y - vDrop), wp(r, -w, y - vDrop)])
    }
    for (let s = 0; s < segs; s++) {
      const [c0, l0, r0] = ring[s], [c1, l1, r1] = ring[s + 1]
      tris.push([c0, l0, l1], [c0, l1, c1], [c0, r1, r0], [c0, c1, r1])
    }
  }
  return tris
}

function evalStrands(
  [ox, oy, oz]: Vec3, count: number, innerR: number, outerR: number, topY: number, arch: number, botY: number, width: number, segs: number, phase = 0,
): Vec3[][] {
  const tris: Vec3[][] = []
  for (let i = 0; i < count; i++) {
    const ang = phase + (i / count) * Math.PI * 2 + Math.sin(i * 3.1) * 0.08
    const cs = Math.cos(ang), sn = Math.sin(ang)
    const radOut = outerR * (0.86 + 0.24 * Math.sin(i * 2.1 + phase))
    const endY = botY + 0.45 * Math.sin(i * 1.9 + 0.7)
    const ring: [Vec3, Vec3][] = []
    for (let s = 0; s <= segs; s++) {
      const t = s / segs
      let r: number, y: number
      if (t < 0.28) {
        const u = t / 0.28
        r = innerR + (radOut - innerR) * Math.sin(u * Math.PI * 0.5)
        y = topY + arch * Math.sin(u * Math.PI)
      } else {
        const u = (t - 0.28) / 0.72
        r = radOut + 0.18 * Math.sin(u * Math.PI) + 0.14 * u * Math.sin(i * 2.7)
        y = topY - (topY - endY) * (u ** 1.15)
      }
      const hw = width * (0.55 + 0.45 * Math.sin(t * Math.PI)) * 0.5
      const wp = (lat: number): Vec3 => [ox + cs * r - sn * lat, y, oz + sn * r + cs * lat]
      ring.push([wp(-hw), wp(hw)])
    }
    for (let s = 0; s < segs; s++) {
      const [a0, b0] = ring[s], [a1, b1] = ring[s + 1]
      tris.push([a0, b0, b1], [a0, b1, a1])
    }
  }
  return tris
}

function evalSpray(
  [ox, oy, oz]: Vec3, [dx, dy, dz]: Vec3, length: number, width: number, arch: number, droop: number, pairs: number, seed = 1,
): Vec3[][] {
  const tris: Vec3[][] = []
  const dl = Math.hypot(dx, dy, dz) || 1
  const fx = dx / dl, fy = dy / dl, fz = dz / dl
  let sx = -fz, sz = fx
  const sl = Math.hypot(sx, sz)
  if (sl < 1e-3) { sx = 1; sz = 0 } else { sx /= sl; sz /= sl }
  const ux = -fy * sz, uy = fx * sz - fz * sx, uz = fy * sx
  const pt = (t: number, lat: number, up: number): Vec3 => {
    const dist = length * t
    const yCurve = arch * Math.sin(t * Math.PI * 0.85) - droop * t * t
    return [
      ox + fx * dist + sx * lat + ux * (up + yCurve),
      oy + fy * dist + uy * (up + yCurve),
      oz + fz * dist + sz * lat + uz * (up + yCurve),
    ]
  }
  const nPairs = Math.max(2, Math.floor(pairs))
  for (let i = 0; i < nPairs; i++) {
    const t0 = 0.08 + 0.82 * (i / nPairs)
    const t1 = Math.min(0.98, t0 + 0.78 / nPairs)
    const tm = 0.5 * (t0 + t1)
    const env = Math.sin(Math.min(1, tm * 1.04) * Math.PI * 0.90)
    const pw = width * (0.45 + 0.65 * env) * (0.90 + 0.18 * Math.sin(seed * 1.7 + i * 2.9))
    const flutter = 0.08 * Math.sin(seed * 2.3 + i * 3.1)
    const vDrop = pw * 0.24
    const pB = pt(t0, 0, 0.02)
    const pT = pt(t1, 0, 0.01)
    const pL = pt(tm, pw, -vDrop + flutter)
    const pR = pt(tm, -pw, -vDrop - flutter)
    const pLo = pt(tm, pw * 0.42, -vDrop * 1.35)
    const pRo = pt(tm, -pw * 0.42, -vDrop * 1.35)
    tris.push([pB, pL, pT], [pB, pT, pR], [pB, pLo, pL], [pB, pR, pRo])
  }
  const tipB = pt(0.84, 0, 0.02)
  const tipE = pt(1.04, 0, -width * 0.12)
  const tipL = pt(0.95, width * 0.26, -width * 0.06)
  const tipR = pt(0.95, -width * 0.26, -width * 0.06)
  tris.push([tipB, tipL, tipE], [tipB, tipE, tipR])
  return tris
}

function evalBlossom(pts: number[][], style = 'axil'): Vec3[][] {
  const tris: Vec3[][] = []
  const aspectY = style === 'panicle' ? 1.55 : 0.88
  const sides = 5
  for (let idx = 0; idx < pts.length; idx++) {
    const [x, y, z, r] = pts[idx]
    const h = r * aspectY
    const yaw = idx * 1.37
    const leanX = style === 'panicle' ? Math.cos(yaw) * r * 0.26 : 0
    const leanZ = style === 'panicle' ? Math.sin(yaw) * r * 0.26 : 0
    const top: Vec3 = [x + leanX, y + h, z + leanZ]
    const bot: Vec3 = [x, y - h * 0.55, z]
    const ring: Vec3[] = []
    for (let k = 0; k < sides; k++) {
      const a = yaw + (k / sides) * Math.PI * 2
      const rk = r * (0.86 + 0.22 * Math.sin(idx * 2.1 + k * 2.7))
      ring.push([x + Math.cos(a) * rk, y + h * 0.12, z + Math.sin(a) * rk])
    }
    for (let k = 0; k < sides; k++) {
      const kn = (k + 1) % sides
      tris.push([ring[k], ring[kn], top], [bot, ring[kn], ring[k]])
    }
  }
  return tris
}

// ============================================================================
// IDOK-1038 Round-2 Botanical Card & Volumetric Foliage Evaluators
// ============================================================================
type CanopyEval = {
  tris: Vec3[][]
  norms: Vec3[][]
  uvs: Vec2[][]
  tiles: Vec2[]
  clusters: number[]
}

function evalCanopy(
  lobes: number[][], cardsPerLobe: number, cardSize: number, coreScale: number, seed: number, tile: Vec2,
): CanopyEval {
  const tris: Vec3[][] = [], norms: Vec3[][] = [], uvs: Vec2[][] = [], tiles: Vec2[] = [], clusters: number[] = []
  const golden = 2.39996323

  for (let li = 0; li < lobes.length; li++) {
    const [px, py, pz, rx, ry, rz] = lobes[li]
    // Recessed solid dark interior volume so Banyan/Osmanthus never look hollow at center
    if (coreScale > 0.05) {
      const core = evalBlob([rx * coreScale, ry * coreScale, rz * coreScale], [px, py, pz], li * 0.7, seed + li * 13, 0, 0.12)
      for (const tri of core.tris) {
        tris.push(tri)
        const n3 = tri.map(p => {
          const dx = p[0] - px, dy = p[1] - py, dz = p[2] - pz
          const ln = Math.hypot(dx, dy, dz) || 1
          return [dx / ln, dy / ln, dz / ln] as Vec3
        })
        norms.push(n3)
        uvs.push(UNIT_UVS)
        tiles.push(SOLID_TILE)
        clusters.push(li + 1)
      }
    }

    for (let k = 0; k < cardsPerLobe; k++) {
      const u = (k + 0.5) / cardsPerLobe
      const vy = 1 - 2 * u
      const radXz = Math.sqrt(Math.max(0, 1 - vy * vy))
      const ang = k * golden + li * 1.9 + seed * 0.37
      const ux = Math.cos(ang) * radXz, uz = Math.sin(ang) * radXz
      // Clamp card centers strictly inside 0.18..0.76 of lobe radius -> ZERO floating detached sky cards!
      const shell = 0.18 + 0.58 * (((k * 7 + li * 3 + seed) % 11) / 10)
      const cx = px + ux * rx * shell
      const cy = py + vy * ry * shell
      const cz = pz + uz * rz * shell
      const nl = Math.hypot(ux, vy, uz) || 1
      const nx = ux / nl, ny = vy / nl, nz = uz / nl
      let tx = -nz, ty = 0, tz = nx
      const tl = Math.hypot(tx, tz)
      if (tl < 1e-3) { tx = 1; ty = 0; tz = 0 } else { tx /= tl; tz /= tl }
      const bx = ny * tz - nz * ty, by = nz * tx - nx * tz, bz = nx * ty - ny * tx
      const spin = (k * 1.13 + li * 0.77 + seed) % (Math.PI * 2)
      const cs = Math.cos(spin), sn = Math.sin(spin)
      const ax = tx * cs + bx * sn, ay = ty * cs + by * sn, az = tz * cs + bz * sn
      let cx2 = -tx * sn + bx * cs, cy2 = -ty * sn + by * cs, cz2 = -tz * sn + bz * cs
      const tilt = ((k % 3) - 1) * 0.48
      const ct = Math.cos(tilt), st = Math.sin(tilt)
      cx2 = cx2 * ct + nx * st; cy2 = cy2 * ct + ny * st; cz2 = cz2 * ct + nz * st
      const sz = cardSize * (0.80 + 0.36 * Math.sin(seed * 1.3 + li * 2.1 + k * 1.7) * 0.5 + 0.18)
      const hw = sz * 0.50, hh = sz * 0.48, fold = sz * 0.20

      const tlP: Vec3 = [cx - ax * hw + cx2 * hh - nx * fold, cy - ay * hw + cy2 * hh - ny * fold, cz - az * hw + cz2 * hh - nz * fold]
      const tmP: Vec3 = [cx + cx2 * hh + nx * fold * 0.5, cy + cy2 * hh + ny * fold * 0.5, cz + cz2 * hh + nz * fold * 0.5]
      const trP: Vec3 = [cx + ax * hw + cx2 * hh - nx * fold, cy + ay * hw + cy2 * hh - ny * fold, cz + az * hw + cz2 * hh - nz * fold]
      const blP: Vec3 = [cx - ax * hw - cx2 * hh - nx * fold, cy - ay * hw - cy2 * hh - ny * fold, cz - az * hw - cz2 * hh - nz * fold]
      const bmP: Vec3 = [cx - cx2 * hh + nx * fold * 0.5, cy - cy2 * hh + ny * fold * 0.5, cz - cz2 * hh + nz * fold * 0.5]
      const brP: Vec3 = [cx + ax * hw - cx2 * hh - nx * fold, cy + ay * hw - cy2 * hh - ny * fold, cz + az * hw - cz2 * hh - nz * fold]

      // Smooth spherical-outward transferred normal (lifted upward slightly for soft daylight foliage shading)
      const snx = nx, sny = ny * 0.85 + 0.24, snz = nz
      const snl = Math.hypot(snx, sny, snz) || 1
      const sN: Vec3 = [snx / snl, sny / snl, snz / snl]

      const cardTris: [Vec3, Vec3, Vec3][] = [
        [blP, bmP, tmP], [blP, tmP, tlP],
        [bmP, brP, trP], [bmP, trP, tmP],
      ]
      const cardUvs: [Vec2, Vec2, Vec2][] = [
        [[0, 0], [0.5, 0], [0.5, 1]], [[0, 0], [0.5, 1], [0, 1]],
        [[0.5, 0], [1, 0], [1, 1]], [[0.5, 0], [1, 1], [0.5, 1]],
      ]
      for (let q = 0; q < 4; q++) {
        tris.push(cardTris[q])
        norms.push([sN, sN, sN])
        uvs.push(cardUvs[q])
        tiles.push(tile)
        clusters.push(li + 1)
      }
    }
  }
  return {tris, norms, uvs, tiles, clusters}
}

function evalFirTiers(tiers: number[][], topY: number, seed: number, tile: Vec2): CanopyEval {
  const tris: Vec3[][] = [], norms: Vec3[][] = [], uvs: Vec2[][] = [], tiles: Vec2[] = [], clusters: number[] = []
  const cRoll = Math.cos(0.733), sRoll = Math.sin(0.733) // +/-42 deg X-crossed 3D J-curved boughs
  const norm3 = (v: Vec3): Vec3 => {
    const l = Math.hypot(v[0], v[1], v[2]) || 1
    return [v[0] / l, v[1] / l, v[2] / l]
  }
  for (let ti = 0; ti < tiers.length; ti++) {
    const [y, r, count, droop, boughW] = tiers[ti]
    const nBoughs = Math.floor(count)
    const yaw0 = ti * 0.89 + seed * 0.13 + Math.sin(ti * 2.1) * 0.18
    for (let k = 0; k < nBoughs; k++) {
      const ang = yaw0 + (k / nBoughs) * Math.PI * 2 + Math.sin(seed + ti * 3.1 + k * 1.9) * 0.14
      const cs = Math.cos(ang), sn = Math.sin(ang)
      const rl = r * (0.74 + 0.30 * (0.5 + 0.5 * Math.sin(seed * 1.7 + ti * 2.9 + k * 3.3)))
      const hw = boughW * (0.86 + 0.24 * Math.cos(ti * 1.7 + k * 2.3))
      const yJit = Math.sin(ti * 4.3 + k * 2.7) * 0.10
      const r0 = 0.06, r1 = rl * 0.56, r2 = rl * 1.03
      const y0 = y + yJit + 0.08, y1 = y + yJit - droop * 0.82, y2 = y + yJit - droop * 0.34 + 0.24
      const nOut = norm3([cs * 0.72, 0.58, sn * 0.72])
      const nMid = norm3([cs * 0.62, 0.72, sn * 0.62])
      const nIn = norm3([cs * 0.45, 0.55, sn * 0.45])

      for (const sgn of [1, -1]) {
        const lx = -sn * cRoll, ly = sgn * sRoll, lz = cs * cRoll
        const w0 = hw * 0.52, w1 = hw * 0.98, w2 = hw * 0.42
        const bL: Vec3 = [cs * r0 - lx * w0, y0 - ly * w0, sn * r0 - lz * w0]
        const bR: Vec3 = [cs * r0 + lx * w0, y0 + ly * w0, sn * r0 + lz * w0]
        const mL: Vec3 = [cs * r1 - lx * w1, y1 - ly * w1, sn * r1 - lz * w1]
        const mR: Vec3 = [cs * r1 + lx * w1, y1 + ly * w1, sn * r1 + lz * w1]
        const tL: Vec3 = [cs * r2 - lx * w2, y2 - ly * w2, sn * r2 - lz * w2]
        const tR: Vec3 = [cs * r2 + lx * w2, y2 + ly * w2, sn * r2 + lz * w2]
        tris.push([bL, bR, mR], [bL, mR, mL], [mL, mR, tR], [mL, tR, tL])
        norms.push([nIn, nIn, nMid], [nIn, nMid, nMid], [nMid, nMid, nOut], [nMid, nOut, nOut])
        uvs.push(
          [[0, 0], [1, 0], [1, 0.54]], [[0, 0], [1, 0.54], [0, 0.54]],
          [[0, 0.54], [1, 0.54], [1, 1]], [[0, 0.54], [1, 1], [0, 1]],
        )
        tiles.push(tile, tile, tile, tile)
        clusters.push(ti + 1, ti + 1, ti + 1, ti + 1)
      }
    }
  }
  const apexBot = tiers.length ? Math.max(tiers[tiers.length - 1][0] - 0.30, topY - 1.10) : topY - 1.0
  const apexW = 0.26
  for (let k = 0; k < 2; k++) {
    const a = k * (Math.PI * 0.5) + 0.35
    const cs = Math.cos(a), sn = Math.sin(a)
    const bl: Vec3 = [-cs * apexW, apexBot, -sn * apexW]
    const br: Vec3 = [cs * apexW, apexBot, sn * apexW]
    const tr: Vec3 = [cs * 0.03, topY, sn * 0.03]
    const tl: Vec3 = [-cs * 0.03, topY, -sn * 0.03]
    const aN: Vec3 = [0, 1, 0]
    tris.push([bl, br, tr], [bl, tr, tl])
    norms.push([aN, aN, aN], [aN, aN, aN])
    uvs.push([[0, 0], [1, 0], [1, 1]], [[0, 0], [1, 1], [0, 1]])
    tiles.push(tile, tile)
    clusters.push(tiers.length + 1, tiers.length + 1)
  }
  return {tris, norms, uvs, tiles, clusters}
}

function evalCurtain(items: number[][], tile: Vec2): CanopyEval {
  const tris: Vec3[][] = [], norms: Vec3[][] = [], uvs: Vec2[][] = [], tiles: Vec2[] = [], clusters: number[] = []
  for (let idx = 0; idx < items.length; idx++) {
    const [x, topY, z, width, drop] = items[idx]
    const hw = width * 0.5, botY = topY - drop
    const ang0 = idx * 0.95
    const rLen = Math.hypot(x, z) || 1
    const oN: Vec3 = [x / rLen * 0.75, 0.35, z / rLen * 0.75]
    const nl = Math.hypot(oN[0], oN[1], oN[2]) || 1
    const cN: Vec3 = [oN[0] / nl, oN[1] / nl, oN[2] / nl]
    for (let p = 0; p < 2; p++) {
      const ang = ang0 + p * Math.PI * 0.5
      const cs = Math.cos(ang), sn = Math.sin(ang)
      const tl: Vec3 = [x - cs * hw, topY, z - sn * hw]
      const tr: Vec3 = [x + cs * hw, topY, z + sn * hw]
      const bl: Vec3 = [x - cs * hw * 1.06, botY, z - sn * hw * 1.06]
      const br: Vec3 = [x + cs * hw * 1.06, botY, z + sn * hw * 1.06]
      tris.push([bl, br, tr], [bl, tr, tl])
      norms.push([cN, cN, cN], [cN, cN, cN])
      uvs.push([[0, 0], [1, 0], [1, 1]], [[0, 0], [1, 1], [0, 1]])
      tiles.push(tile, tile)
      clusters.push(0, 0)
    }
  }
  return {tris, norms, uvs, tiles, clusters}
}

function evalPanicles(pts: number[][], tile: Vec2): CanopyEval {
  const tris: Vec3[][] = [], norms: Vec3[][] = [], uvs: Vec2[][] = [], tiles: Vec2[] = [], clusters: number[] = []
  for (let idx = 0; idx < pts.length; idx++) {
    const [x, y, z, size] = pts[idx]
    const hw = size * 0.54, h = size * 1.12
    const rl = Math.hypot(x, z) || 1
    const ox = x / rl, oz = z / rl
    const tilt = 0.42 + 0.14 * Math.sin(idx * 2.1)
    const ax = ox * tilt, ay = Math.sqrt(Math.max(0.2, 1 - tilt * tilt)), az = oz * tilt
    const pnl = Math.hypot(ax, ay, az) || 1
    const uN: Vec3 = [ax / pnl, ay / pnl, az / pnl]
    const ang0 = idx * 1.25
    for (let p = 0; p < 2; p++) {
      const ang = ang0 + p * Math.PI * 0.5
      const cs = Math.cos(ang), sn = Math.sin(ang)
      const bx = cs, by = -ox * cs * tilt * 0.5 - oz * sn * tilt * 0.5, bz = sn
      const bl: Vec3 = [x - bx * hw, y - by * hw - size * 0.12, z - bz * hw]
      const br: Vec3 = [x + bx * hw, y + by * hw - size * 0.12, z + bz * hw]
      const tr: Vec3 = [x + ax * h + bx * hw * 0.88, y + ay * h + by * hw * 0.88, z + az * h + bz * hw * 0.88]
      const tl: Vec3 = [x + ax * h - bx * hw * 0.88, y + ay * h - by * hw * 0.88, z + az * h - bz * hw * 0.88]
      tris.push([bl, br, tr], [bl, tr, tl])
      norms.push([uN, uN, uN], [uN, uN, uN])
      uvs.push([[0, 0], [1, 0], [1, 1]], [[0, 0], [1, 1], [0, 1]])
      tiles.push(tile, tile)
      clusters.push((idx % 8) + 1, (idx % 8) + 1)
    }
  }
  return {tris, norms, uvs, tiles, clusters}
}

function triNormal(a: Vec3, b: Vec3, c: Vec3): Vec3 {
  const abx = b[0] - a[0], aby = b[1] - a[1], abz = b[2] - a[2]
  const acx = c[0] - a[0], acy = c[1] - a[1], acz = c[2] - a[2]
  const nx = aby * acz - abz * acy, ny = abz * acx - abx * acz, nz = abx * acy - aby * acx
  const ln = Math.hypot(nx, ny, nz) || 1
  return [nx / ln, ny / ln, nz / ln]
}

type EvalResult = {
  tris: Vec3[][]
  norms?: Vec3[][]
  uvs?: Vec2[][]
  tiles?: Vec2[]
  clusters?: number[]
  tile: Vec2
  center?: Vec3
  isWood: boolean
  matType: number
  cluster: number
}

function evalPart(part: PartSpec): EvalResult {
  const op = part.op as string
  const cluster = (part.cluster as number | undefined) ?? 0
  const tile: Vec2 = Array.isArray(part.tile) ? [part.tile[0], part.tile[1]] : SOLID_TILE
  if (op === 'tube') {
    const res = evalTube(part.pts, part.sides, part.flute, part.fin, Boolean(part.smooth))
    return {tris: res.tris, norms: res.norms, uvs: res.uvs, tile, isWood: true, matType: 0, cluster}
  }
  if (op === 'bundles') {
    const res = evalBundles(part.clusters)
    return {tris: res.tris, norms: res.norms, uvs: res.uvs, tile, isWood: true, matType: 0, cluster}
  }
  if (op === 'curtain') {
    const res = evalCurtain(part.items, tile)
    return {tris: res.tris, norms: res.norms, uvs: res.uvs, tiles: res.tiles, clusters: res.clusters, tile, isWood: true, matType: 5, cluster}
  }
  if (op === 'canopy') {
    const res = evalCanopy(part.lobes, part.cardsPerLobe, part.cardSize, part.coreScale ?? 0, part.seed ?? 1, tile)
    return {tris: res.tris, norms: res.norms, uvs: res.uvs, tiles: res.tiles, clusters: res.clusters, tile, isWood: false, matType: 1, cluster}
  }
  if (op === 'firtiers') {
    const res = evalFirTiers(part.tiers, part.topY, part.seed ?? 1, tile)
    return {tris: res.tris, norms: res.norms, uvs: res.uvs, tiles: res.tiles, clusters: res.clusters, tile, isWood: false, matType: 2, cluster}
  }
  if (op === 'panicles') {
    const res = evalPanicles(part.pts, tile)
    return {tris: res.tris, norms: res.norms, uvs: res.uvs, tiles: res.tiles, clusters: res.clusters, tile, isWood: false, matType: 4, cluster}
  }
  if (op === 'blob') {
    const res = evalBlob(part.r, part.p, part.yaw, part.seed, part.subdiv, part.jitter ?? 0.15)
    return {tris: res.tris, tile: SOLID_TILE, center: res.center, isWood: false, matType: (part.matType as number | undefined) ?? 1, cluster}
  }
  if (op === 'whorl') {
    return {tris: evalWhorl(part.y, part.r, part.thick, part.lift, part.lobes, part.yaw, part.seed), tile: SOLID_TILE, center: [0, part.y, 0], isWood: false, matType: 2, cluster}
  }
  if (op === 'fronds') {
    return {tris: evalFronds(part.origin, part.count, part.length, part.width, part.rise, part.droop, part.segs, part.phase ?? 0), tile: SOLID_TILE, center: part.origin, isWood: false, matType: 1, cluster}
  }
  if (op === 'strands') {
    return {tris: evalStrands(part.origin, part.count, part.innerR, part.outerR, part.topY, part.arch, part.botY, part.width, part.segs, part.phase ?? 0), tile: SOLID_TILE, center: part.origin, isWood: false, matType: 5, cluster}
  }
  if (op === 'spray') {
    return {tris: evalSpray(part.origin, part.dir, part.length, part.width, part.arch, part.droop, part.pairs, part.seed ?? 1), tile: SOLID_TILE, center: part.origin, isWood: false, matType: 3, cluster}
  }
  if (op === 'blossom') {
    return {tris: evalBlossom(part.pts, part.style ?? 'axil'), tile: SOLID_TILE, isWood: false, matType: 4, cluster}
  }
  return {tris: [], tile: SOLID_TILE, isWood: false, matType: 1, cluster: 0}
}

function blendOrganicNormal(p: Vec3, flat: Vec3, clusterCenter: Vec3 | undefined, crownCenter: Vec3, smoothFactor: number): Vec3 {
  let bx = flat[0], by = flat[1], bz = flat[2]
  if (clusterCenter) {
    let lx = p[0] - clusterCenter[0], ly = p[1] - clusterCenter[1], lz = p[2] - clusterCenter[2]
    const ll = Math.hypot(lx, ly, lz) || 1
    lx /= ll; ly /= ll; lz /= ll
    let gx = p[0] - crownCenter[0], gy = (p[1] - crownCenter[1]) * 0.85, gz = p[2] - crownCenter[2]
    const gl = Math.hypot(gx, gy, gz) || 1
    gx /= gl; gy /= gl; gz /= gl
    const rx = lx * 0.65 + gx * 0.35, ry = ly * 0.65 + gy * 0.35 + 0.16, rz = lz * 0.65 + gz * 0.35
    bx = flat[0] * (1 - smoothFactor) + rx * smoothFactor
    by = flat[1] * (1 - smoothFactor) + ry * smoothFactor
    bz = flat[2] * (1 - smoothFactor) + rz * smoothFactor
  }
  const ln = Math.hypot(bx, by, bz) || 1
  return [bx / ln, by / ln, bz / ln]
}

// Authentic radial-AO & daylight shading ramps for atlas-textured vertices (deep inner core -> sunlit outer rim!)
const TEX_BARK_LO = new THREE.Color(0.60, 0.62, 0.66)
const TEX_BARK_MID = new THREE.Color(0.96, 0.95, 0.93)
const TEX_BARK_HI = new THREE.Color(1.16, 1.13, 1.07)

const TEX_FOL_LO = new THREE.Color(0.36, 0.45, 0.43)
const TEX_FOL_MID = new THREE.Color(0.92, 0.95, 0.90)
const TEX_FOL_HI = new THREE.Color(1.15, 1.13, 0.99)

const TEX_FIR_LO = new THREE.Color(0.50, 0.58, 0.52)
const TEX_FIR_MID = new THREE.Color(1.02, 1.04, 0.96)
const TEX_FIR_HI = new THREE.Color(1.24, 1.22, 1.06)

const TEX_CURT_LO = new THREE.Color(0.68, 0.70, 0.72)
const TEX_CURT_MID = new THREE.Color(0.95, 0.94, 0.92)
const TEX_CURT_HI = new THREE.Color(1.12, 1.10, 1.04)

const TEX_PAN_LO = new THREE.Color(0.84, 0.86, 0.80)
const TEX_PAN_MID = new THREE.Color(0.98, 0.97, 0.92)
const TEX_PAN_HI = new THREE.Color(1.12, 1.10, 1.02)

function buildGeometry(parts: PartSpec[], speciesId: number, neutralWhite = false, forCardBake = false) {
  const evaluated = parts.map(part => ({part, ...evalPart(part)}))
  let cYmin = Infinity, cYmax = -Infinity, cSumX = 0, cSumY = 0, cSumZ = 0, cCnt = 0
  for (const item of evaluated) {
    if (item.isWood) continue
    for (const [a, b, c] of item.tris) {
      cYmin = Math.min(cYmin, a[1], b[1], c[1])
      cYmax = Math.max(cYmax, a[1], b[1], c[1])
      cSumX += a[0] + b[0] + c[0]; cSumY += a[1] + b[1] + c[1]; cSumZ += a[2] + b[2] + c[2]; cCnt += 3
    }
  }
  if (!Number.isFinite(cYmin)) { cYmin = 0; cYmax = 1 }
  const cSpan = Math.max(0.5, cYmax - cYmin)
  const crownCenter: Vec3 = cCnt ? [cSumX / cCnt, cSumY / cCnt, cSumZ / cCnt] : [0, (cYmin + cYmax) * 0.5, 0]
  let crownRadMax = 1.0
  for (const item of evaluated) {
    if (item.isWood) continue
    for (const [a, b, c] of item.tris) {
      for (const p of [a, b, c]) {
        const d = Math.hypot(p[0] - crownCenter[0], (p[1] - crownCenter[1]) * 1.1, p[2] - crownCenter[2])
        if (d > crownRadMax) crownRadMax = d
      }
    }
  }

  const pos: number[] = [], nrm: number[] = [], col: number[] = [], uvArr: number[] = [], tileArr: number[] = [], meta: number[] = []
  for (const {part, tris, norms, uvs, tiles, clusters, tile, center, isWood, matType, cluster} of evaluated) {
    if (!tris.length) continue
    const isBlossom = matType === 4
    const isCurtain = matType === 5 && isWood
    const cHex = neutralWhite && !isWood && !isBlossom ? 0x4c7a3a : (part.c as number)
    const litHex = neutralWhite && !isWood && !isBlossom ? 0x7ba855 : (part.lit as number)
    const darkHex = neutralWhite && !isWood && !isBlossom ? 0x244222 : (part.dark as number)
    tmpC0.setHex(darkHex); tmpC1.setHex(cHex); tmpC2.setHex(litHex)

    if (isWood) {
      let wMin = Infinity, wMax = -Infinity
      for (const [a, b, c] of tris) {
        const ym = (a[1] + b[1] + c[1]) / 3
        if (ym < wMin) wMin = ym
        if (ym > wMax) wMax = ym
      }
      const wSpan = Math.max(0.2, wMax - wMin)
      for (let ti = 0; ti < tris.length; ti++) {
        const [a, b, c] = tris[ti]
        const fn = triNormal(a, b, c)
        const vn = norms ? norms[ti] : [fn, fn, fn]
        const vt = uvs ? uvs[ti] : UNIT_UVS
        const tTile = tiles ? tiles[ti] : tile
        const tCl = clusters ? clusters[ti] : cluster
        const isTextured = !forCardBake && (tTile[0] !== 3 || tTile[1] !== 3)
        const cLo = isTextured ? (isCurtain ? TEX_CURT_LO : TEX_BARK_LO) : tmpC0
        const cMd = isTextured ? (isCurtain ? TEX_CURT_MID : TEX_BARK_MID) : tmpC1
        const cHi = isTextured ? (isCurtain ? TEX_CURT_HI : TEX_BARK_HI) : tmpC2
        const pts3: [Vec3, Vec3, Vec3] = [a, b, c]
        for (let k = 0; k < 3; k++) {
          const p = pts3[k], n = vn[k], uv = vt[k]
          const hFrac = Math.max(0, Math.min(1, (p[1] - wMin) / wSpan))
          const sun = Math.max(0, Math.min(1, (-0.42 * n[0] + 0.36 * n[1] + 0.56 * n[2]) * 0.5 + 0.5))
          const t = 0.36 * hFrac + 0.64 * sun
          if (t < 0.5) tmpOut.copy(cLo).lerp(cMd, t * 2)
          else tmpOut.copy(cMd).lerp(cHi, (t - 0.5) * 2)
          pos.push(p[0], p[1], p[2])
          nrm.push(n[0], n[1], n[2])
          col.push(tmpOut.r, tmpOut.g, tmpOut.b)
          uvArr.push(uv[0], uv[1])
          tileArr.push(tTile[0], tTile[1])
          meta.push(matType, tCl, hFrac, speciesId)
        }
      }
    } else {
      const smoothF = part.op === 'blob' ? 0.68 : part.op === 'whorl' ? 0.32 : part.op === 'spray' ? 0.45 : 0.25
      for (let ti = 0; ti < tris.length; ti++) {
        const [a, b, c] = tris[ti]
        const fn = triNormal(a, b, c)
        const vn = norms ? norms[ti] : undefined
        const vt = uvs ? uvs[ti] : UNIT_UVS
        const tTile = tiles ? tiles[ti] : tile
        const tCl = clusters ? clusters[ti] : cluster
        const isTextured = !forCardBake && (tTile[0] !== 3 || tTile[1] !== 3)
        const isFir = matType === 2
        const cLo = isTextured ? (isBlossom ? TEX_PAN_LO : isFir ? TEX_FIR_LO : TEX_FOL_LO) : tmpC0
        const cMd = isTextured ? (isBlossom ? TEX_PAN_MID : isFir ? TEX_FIR_MID : TEX_FOL_MID) : tmpC1
        const cHi = isTextured ? (isBlossom ? TEX_PAN_HI : isFir ? TEX_FIR_HI : TEX_FOL_HI) : tmpC2
        const pts3: [Vec3, Vec3, Vec3] = [a, b, c]
        for (let k = 0; k < 3; k++) {
          const p = pts3[k], uv = vt[k]
          let on: Vec3 = vn ? vn[k] : blendOrganicNormal(p, fn, center, crownCenter, smoothF)
          // Blend 75% toward global spherical-outward crown normal for billowing AAA 3D canopy volume!
          if (part.op === 'canopy' || part.op === 'firtiers') {
            const gx = p[0] - crownCenter[0]
            const gy = (p[1] - crownCenter[1]) * 0.85 + crownRadMax * 0.18
            const gz = p[2] - crownCenter[2]
            const gl = Math.hypot(gx, gy, gz) || 1
            const wSph = part.op === 'canopy' ? 0.72 : 0.45
            const bx = on[0] * (1 - wSph) + (gx / gl) * wSph
            const by = on[1] * (1 - wSph) + (gy / gl) * wSph
            const bz = on[2] * (1 - wSph) + (gz / gl) * wSph
            const bl = Math.hypot(bx, by, bz) || 1
            on = [bx / bl, by / bl, bz / bl]
          }
          const hT = Math.max(0, Math.min(1, (p[1] - cYmin) / cSpan))
          const nT = on[1] * 0.5 + 0.5
          // True 3D radial inner-crown AO (deep cool forest cavity near trunk -> sunlit outer leaf tips!)
          const rDist = Math.hypot(p[0] - crownCenter[0], (p[1] - crownCenter[1]) * 1.05, p[2] - crownCenter[2])
          const rNorm = Math.max(0, Math.min(1, rDist / crownRadMax))
          const t = isBlossom
            ? Math.max(0, Math.min(1, 0.45 + 0.35 * hT + 0.20 * nT))
            : isTextured
              ? Math.max(0, Math.min(1, 0.42 * rNorm + 0.34 * hT + 0.24 * nT))
              : Math.max(0, Math.min(1, (0.52 * hT + 0.48 * nT) * (0.68 + 0.32 * rNorm)))
          if (t < 0.5) tmpOut.copy(cLo).lerp(cMd, t * 2)
          else tmpOut.copy(cMd).lerp(cHi, (t - 0.5) * 2)
          pos.push(p[0], p[1], p[2])
          nrm.push(on[0], on[1], on[2])
          col.push(tmpOut.r, tmpOut.g, tmpOut.b)
          uvArr.push(uv[0], uv[1])
          tileArr.push(tTile[0], tTile[1])
          meta.push(matType, tCl, hT, speciesId)
        }
      }
    }
  }
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nrm, 3))
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3))
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uvArr, 2))
  g.setAttribute('aTreeUv', new THREE.Float32BufferAttribute(uvArr, 2))
  g.setAttribute('aTile', new THREE.Float32BufferAttribute(tileArr, 2))
  g.setAttribute('aTreeMeta', new THREE.Float32BufferAttribute(meta, 4))
  return g
}

export const treeFar = deriveRangeMetrics(RENDER_RADIUS_DEFAULT).treeFar
export const treeFarUniform = {value: treeFar}
export function setTreeFar(distance: number) { treeFarUniform.value = distance }

// Shared atmosphere + far screen-door fade + shade-floor patch (used by far cards & 3D trees alike)
function patchTreeBaseShader(shader: THREE.WebGLProgramParametersWithUniforms) {
  shareAtmosphere(shader)
  shader.uniforms.uTreeFar = treeFarUniform
  shader.fragmentShader = shader.fragmentShader
    .replace('#include <common>', '#include <common>\nuniform float uTreeFar;')
    .replace('#include <clipping_planes_fragment>', `#include <clipping_planes_fragment>
#ifdef USE_FOG
  float fade = smoothstep(max(60., uTreeFar-120.), uTreeFar, distance(vFogWorld,cameraPosition));
  if(fade > fract(52.9829189 * fract(dot(gl_FragCoord.xy,vec2(.06711056,.00583715))))) discard;
#endif`)
    .replace('#include <opaque_fragment>', `#if NUM_HEMI_LIGHTS > 0
  outgoingLight = max(outgoingLight, diffuseColor.rgb * hemisphereLights[0].skyColor * ${look.treeShadeFloor.toFixed(3)});
#endif
#include <opaque_fragment>`)
  if (!shader.fragmentShader.includes('hemisphereLights[0].skyColor')) {
    throw Error('Tree shade floor did not patch the fragment shader')
  }
}

const cardBaseMaterial = new THREE.MeshStandardMaterial({
  vertexColors: false, flatShading: false, roughness: 0.92, metalness: 0, side: THREE.DoubleSide,
})

// Single shared botanical atlas + normal-mapped + alpha-cutout material for ALL 12 species (0 extra draw calls!)
const material = new THREE.MeshStandardMaterial({
  vertexColors: true, flatShading: false, roughness: 0.84, metalness: 0, side: THREE.DoubleSide,
})
material.customProgramCacheKey = () => 'glol-tree-atlas-v2'

material.onBeforeCompile = shader => {
  patchTreeBaseShader(shader)
  const atlas = getTreeAtlas()
  shader.uniforms.uTreeAtlas = {value: atlas?.map ?? null}
  shader.uniforms.uTreeNormal = {value: atlas?.normalMap ?? null}

  shader.vertexShader = shader.vertexShader
    .replace('#include <common>', `#include <common>
attribute vec2 aTreeUv;
attribute vec2 aTile;
attribute vec4 aTreeMeta;
#ifdef USE_INSTANCING
attribute vec4 aTreeVar;
#endif
varying vec2 vTreeUv;
varying vec2 vTreeTile;
varying vec3 vTreeLocal;
varying vec4 vTreeMeta;
varying vec4 vTreeVar;
varying float vTreeDist;`)
    .replace('#include <begin_vertex>', `#include <begin_vertex>
vec4 treeVar = vec4(0.0, 0.0, 0.0, 0.5);
#ifdef USE_INSTANCING
  treeVar = aTreeVar;
#endif
float vIdx = treeVar.x;
float spreadDelta = treeVar.y;
float bloomAmt = clamp(1.0 - treeVar.z, 0.0, 1.0);
float seedN = treeVar.w;
float matT = aTreeMeta.x;
float clId = aTreeMeta.y;
float spId = aTreeMeta.w;

// Genuine natural individual morphology across v0..v3 (asymmetric drift, wind-lean & broad shoulder — ZERO snowman!)
if (transformed.y > 0.08) {
  float hNormV = clamp(transformed.y / 12.0, 0.0, 1.2);
  float bendSign = (vIdx > 1.5 && vIdx < 2.5) ? 1.0 : (vIdx > 0.5 && vIdx < 1.5 ? -0.75 : (vIdx > 2.5 ? 0.55 : 0.0));
  float bendMag = (abs(spId - 4.0) < 0.5) ? 0.14 : (abs(spId - 2.0) < 0.5 ? 0.20 : 0.42);
  transformed.x += hNormV * hNormV * bendMag * bendSign;
  transformed.z += hNormV * bendMag * 0.35 * (seedN - 0.5) * step(0.5, vIdx);
}
if (matT >= 0.5 && clId > 0.5) {
  // Subtle organic silhouette variation keeping lobes tightly fused (ZERO detached sky islands!)
  float angS = clId * 2.39996 + vIdx * 2.09 + seedN * 6.2831;
  float asymX = (vIdx > 1.5 && vIdx < 2.5) ? (transformed.x > 0.0 ? 1.07 : 0.96) : 1.0;
  float rMul = (1.0 + spreadDelta * 0.22 + sin(angS) * 0.022 * step(0.5, vIdx)) * asymX;
  float yOff = cos(angS * 1.13) * 0.09 * step(0.5, vIdx);
  transformed.x *= rMul;
  transformed.z *= (1.0 + spreadDelta * 0.20 + cos(angS) * 0.022 * step(0.5, vIdx));
  transformed.y += yOff;
}
if (matT > 3.5 && matT < 4.5 && bloomAmt < 0.12) {
  // Hide terminal pagoda panicles cleanly on non-blooming v3 variant
  transformed *= 0.0001;
}
// Conifer v1 (Tall mountain timber fir): gracefully raise lower skirt tiers for taller clean timber trunk!
if (abs(spId - 4.0) < 0.5 && matT > 1.5 && matT < 2.5 && vIdx > 0.5 && vIdx < 1.5 && clId < 3.5) {
  transformed.y += 1.05;
  transformed.xz *= 0.88;
}

// Switch Osmanthus (species 2) foliage cell per variant: v0 JinGui (0,2), v1 DanGui (1,2), v2 YinGui (2,2), v3 Evergreen (2,1)
vec2 resolvedTile = aTile;
if (abs(spId - 2.0) < 0.5 && matT > 0.5 && matT < 1.5 && (aTile.x < 2.5 || aTile.y < 2.5)) {
  if (vIdx < 0.5) resolvedTile = vec2(0.0, 2.0);
  else if (vIdx < 1.5) resolvedTile = vec2(1.0, 2.0);
  else if (vIdx < 2.5) resolvedTile = vec2(2.0, 2.0);
  else resolvedTile = vec2(2.0, 1.0);
}

vTreeUv = aTreeUv;
vTreeTile = resolvedTile;
vTreeLocal = transformed;
vTreeMeta = aTreeMeta;
vTreeVar = vec4(vIdx, spreadDelta, bloomAmt, seedN);`)
    .replace('#include <project_vertex>', `#include <project_vertex>
vTreeDist = -mvPosition.z;`)

  shader.fragmentShader = shader.fragmentShader
    .replace('#include <common>', `#include <common>
uniform sampler2D uTreeAtlas;
uniform sampler2D uTreeNormal;
varying vec2 vTreeUv;
varying vec2 vTreeTile;
varying vec3 vTreeLocal;
varying vec4 vTreeMeta;
varying vec4 vTreeVar;
varying float vTreeDist;
float treeHash3(vec3 p) {
  p = fract(p * vec3(0.1031, 0.1030, 0.0973));
  p += dot(p, p.yxz + 33.33);
  return fract((p.x + p.y) * p.z);
}
float treeNoise3(vec3 p) {
  vec3 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(mix(treeHash3(i), treeHash3(i + vec3(1,0,0)), f.x),
        mix(treeHash3(i + vec3(0,1,0)), treeHash3(i + vec3(1,1,0)), f.x), f.y),
    mix(mix(treeHash3(i + vec3(0,0,1)), treeHash3(i + vec3(1,0,1)), f.x),
        mix(treeHash3(i + vec3(0,1,1)), treeHash3(i + vec3(1,1,1)), f.x), f.y),
    f.z
  );
}`)
    .replace('#include <color_fragment>', `#include <color_fragment>
float tMat = vTreeMeta.x;
float tH = vTreeMeta.z;
float tSp = vTreeMeta.w;
float tDetail = 1.0 - smoothstep(42.0, 105.0, vTreeDist);
bool isAtlasCell = (vTreeTile.x < 2.5 || vTreeTile.y < 2.5);
vec2 atlasUv = vec2(0.875, 0.125);
// Continuous derivatives computed before any branch/fract() + capped to prevent mipmap bleed across atlas tiles!
vec2 dUdx = clamp(dFdx(vTreeUv) * 0.25, vec2(-0.065), vec2(0.065));
vec2 dUdy = clamp(dFdy(vTreeUv) * 0.25, vec2(-0.065), vec2(0.065));
float tRough = 0.86;
float tSSS = 0.0;

if (isAtlasCell) {
  // Seamless world-meter wrap for bark (matType == 0), clamped card UVs for foliage/curtain/panicles
  vec2 localUv = (tMat < 0.5) ? fract(vTreeUv) : clamp(vTreeUv, 0.0, 1.0);
  localUv = clamp(localUv, vec2(0.012), vec2(0.988));
  vec2 cellOrigin = vec2(vTreeTile.x, 3.0 - vTreeTile.y) * 0.25;
  atlasUv = cellOrigin + localUv * 0.25;
  vec4 tex = textureGrad(uTreeAtlas, atlasUv, dUdx, dUdy);
  if (tMat >= 0.5) {
    // Mipmap coverage preservation: fine conifer needles relax more strongly at mid-range (64-340m)
    // so mipmapped sprays hold a full conical silhouette instead of thinning to bare twigs!
    bool isConifer = abs(tSp - 4.0) < 0.5;
    float baseCut = (tMat > 4.5) ? 0.30 : (tMat > 3.5 ? 0.36 : (isConifer ? 0.36 : 0.42));
    float distRelax = isConifer
      ? mix(1.0, 0.42, smoothstep(32.0, 120.0, vTreeDist))
      : mix(1.0, 0.70, smoothstep(24.0, 75.0, vTreeDist));
    float aCut = baseCut * distRelax;
    if (tex.a < aCut) discard;
  }
  vec3 albedo = tex.rgb;
  // Smooth bark-to-olive-sage gradient at base of Pagoda young shoots (tile [1,3], ZERO hard branch seam!)
  if (abs(tSp - 11.0) < 0.5 && tMat < 0.5 && vTreeTile.x > 0.5 && vTreeTile.y > 2.5) {
    float baseBlend = 1.0 - smoothstep(0.0, 0.36, tH);
    vec2 barkUv = vec2(3.0, 3.0) * 0.25 + localUv * 0.25;
    vec3 barkTex = textureGrad(uTreeAtlas, barkUv, dUdx, dUdy).rgb;
    albedo = mix(albedo, barkTex, baseBlend);
  }
  // Conifer v2 (Autumn Shanhu Copper-Bronze Metasequoia): authentic low-sat burnt sienna & oxidized bronze!
  if (abs(tSp - 4.0) < 0.5 && tMat >= 0.5 && vTreeVar.z > 0.5) {
    float lum = clamp(dot(albedo, vec3(0.299, 0.587, 0.114)) * 3.4, 0.0, 1.0);
    vec3 autumnLo = vec3(0.055, 0.024, 0.010);
    vec3 autumnHi = vec3(0.32, 0.125, 0.042);
    vec3 bronze = mix(autumnLo, autumnHi, lum);
    vec3 oliveBlend = albedo * vec3(1.18, 0.90, 0.52);
    albedo = mix(oliveBlend, bronze, 0.72 + 0.24 * smoothstep(0.15, 0.85, tH));
  }
  // Subtle organic macro color variation across the crown so repeated cards never tile identically
  float macroVar = treeNoise3(vTreeLocal * 0.65 + vec3(vTreeVar.w * 13.0));
  albedo *= mix(0.88, 1.12, macroVar);
  diffuseColor.rgb *= albedo;

  // Authentic matte-botanical roughness (subtle waxy evergreen sheen on Osmanthus dark holly leaves!)
  if (tMat < 0.5) {
    tRough = 0.92;
  } else if (tMat > 4.5) {
    tRough = 0.90;
  } else if (tMat > 3.5) {
    tRough = 0.80; tSSS = 0.28;
  } else if (abs(tSp - 2.0) < 0.5) {
    tRough = 0.64; tSSS = 0.20;
  } else if (abs(tSp - 1.0) < 0.5) {
    tRough = 0.74; tSSS = 0.22;
  } else if (abs(tSp - 4.0) < 0.5) {
    tRough = 0.82; tSSS = 0.22;
  } else {
    tRough = 0.80; tSSS = 0.32;
  }
} else {
  // Legacy untextured species & solid recessed inner canopy core (e.g., conifer mid-LOD conical core)
  float nVar = treeNoise3(vTreeLocal * 2.4 + vec3(vTreeVar.w * 9.0));
  diffuseColor.rgb *= mix(0.84, 1.14, nVar);
  if (abs(tSp - 4.0) < 0.5 && tMat >= 0.5 && vTreeVar.z > 0.5) {
    diffuseColor.rgb = mix(diffuseColor.rgb * vec3(1.18, 0.90, 0.52), vec3(0.20, 0.075, 0.025), 0.78);
  }
  tRough = (tMat < 0.5) ? 0.90 : 0.82;
  tSSS = (tMat >= 0.5) ? 0.16 : 0.0;
}`)
    .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
roughnessFactor = tRough;`)
    .replace('#include <normal_fragment_begin>', `#include <normal_fragment_begin>
// Preserve smooth crown-outward spherical normals on BOTH faces of double-sided foliage cards!
// Prevents dark-vs-bright checkerboard flipping when viewing card undersides/backfaces.
if (tMat >= 0.5) {
  normal = normalize(vNormal);
}`)
    .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
vec3 q0 = dFdx(vViewPosition);
vec3 q1 = dFdy(vViewPosition);
vec2 st0 = dFdx(vTreeUv);
vec2 st1 = dFdy(vTreeUv);
if (isAtlasCell && tDetail > 0.02) {
  vec3 mapN = textureGrad(uTreeNormal, atlasUv, dUdx, dUdy).xyz * 2.0 - 1.0;
  float nScale = (tMat < 0.5 ? 0.85 : 0.38) * tDetail;
  mapN.xy *= nScale;
  float det = st0.x * st1.y - st1.x * st0.y;
  if (abs(det) > 1e-6) {
    vec3 S = normalize((q0 * st1.y - q1 * st0.y) * sign(det));
    vec3 T = normalize((-q0 * st1.x + q1 * st0.x) * sign(det));
    vec3 N = normalize(normal);
    S = normalize(S - N * dot(N, S));
    T = cross(N, S);
    normal = normalize(S * mapN.x + T * mapN.y + N * max(0.2, mapN.z));
  }
}`)
    .replace('#include <opaque_fragment>', `#if NUM_HEMI_LIGHTS > 0
// Balanced sky-bounced ambient floor: preserves deep lush interior canopy AO while avoiding dead-black shadows!
float skyBounce = (tMat >= 0.5) ? 0.17 : 0.15;
outgoingLight = max(outgoingLight, diffuseColor.rgb * (hemisphereLights[0].skyColor * 0.62 + hemisphereLights[0].groundColor * 0.38) * skyBounce);
#endif
#if NUM_DIR_LIGHTS > 0
if (tSSS > 0.01) {
  vec3 viewDirT = normalize(vViewPosition);
  float backRim = pow(clamp(dot(-viewDirT, directionalLights[0].direction), 0.0, 1.0), 2.5);
  float sunWrap = clamp(dot(normal, directionalLights[0].direction) * 0.5 + 0.5, 0.0, 1.0);
  outgoingLight += diffuseColor.rgb * directionalLights[0].color * vec3(1.16, 1.14, 0.62) * tSSS * (0.14 * sunWrap + 0.48 * backRim);
}
#endif
#include <opaque_fragment>`)
}

export const builders = specs.map(spec => () => ({
  near: buildGeometry(spec.near, spec.id),
  mid: buildGeometry(spec.mid, spec.id),
  far: buildGeometry(spec.far, spec.id),
}))

export function treeNearAsset(species: number) {
  const sp = specs[species] ?? specs[0]
  return {geometry: buildGeometry(sp.near, sp.id), material}
}

export function treeGeometry(species: number) {
  const builder = builders[species] ?? builders[0]
  const {near, mid, far} = builder()
  return {near, mid, far, material}
}

// 4 organic 3D proxy archetypes for LOD1 & LOD2 (keeping active draw calls <= 12):
//   0: wide dome broadleaf (camphor/banyan/virens/bischofia/willow/shrub/pagoda)
//   1: upright ovoid/globular broadleaf (osmanthus/elaeocarpus/ginkgo)
//   2: narrow conical tiered spire (conifer)
//   3: tall-stemmed fan/royal palm (palm)
const NEUTRAL_BASE = new THREE.Color(0x4c7a3a)
const ARCHETYPE_SPECIES: [number, number, number, number] = [0, 8, 4, 3]

// Fast pure-math bounding width/height directly from PartSpec[] (0.05ms vs ~600ms full BufferGeometry build!)
function estimateSpecBounds(parts: PartSpec[]): [number, number] {
  let maxR = 0.25, maxY = 1.0
  for (const part of parts) {
    if (part.op === 'tube' && Array.isArray(part.pts)) {
      for (const p of part.pts as number[][]) {
        const rr = Math.hypot(p[0], p[2]) + (p[3] ?? 0.2)
        if (rr > maxR) maxR = rr
        if (p[1] > maxY) maxY = p[1]
      }
    } else if (part.op === 'blob' && Array.isArray(part.p) && Array.isArray(part.r)) {
      const p = part.p as number[], r = part.r as number[]
      const rr = Math.hypot(p[0], p[2]) + Math.max(r[0], r[2])
      if (rr > maxR) maxR = rr
      if (p[1] + r[1] > maxY) maxY = p[1] + r[1]
    } else if (part.op === 'canopy' && Array.isArray(part.lobes)) {
      const pad = ((part.cardSize as number) ?? 2.0) * 0.45
      for (const [px, py, pz, rx, ry, rz] of part.lobes as number[][]) {
        const rr = Math.hypot(px, pz) + Math.max(rx, rz) * 0.80 + pad
        if (rr > maxR) maxR = rr
        if (py + ry * 0.80 + pad > maxY) maxY = py + ry * 0.80 + pad
      }
    } else if (part.op === 'firtiers' && Array.isArray(part.tiers)) {
      const ty = (part.topY as number | undefined) ?? 15
      if (ty > maxY) maxY = ty
      for (const [y, r] of part.tiers as number[][]) {
        if (r * 1.05 > maxR) maxR = r * 1.05
        if (y > maxY) maxY = y
      }
    } else if (part.op === 'whorl' && typeof part.r === 'number' && typeof part.y === 'number') {
      if (part.r * 1.06 > maxR) maxR = part.r * 1.06
      if (part.y + ((part.thick as number) ?? 0.5) > maxY) maxY = part.y + ((part.thick as number) ?? 0.5)
    } else if (part.op === 'fronds' && Array.isArray(part.origin) && typeof part.length === 'number') {
      const o = part.origin as number[]
      const rr = Math.hypot(o[0], o[2]) + part.length
      if (rr > maxR) maxR = rr
      if (o[1] + ((part.rise as number) ?? 1) > maxY) maxY = o[1] + ((part.rise as number) ?? 1)
    } else if (part.op === 'panicles' && Array.isArray(part.pts)) {
      for (const [x, y, z, sz] of part.pts as number[][]) {
        const rr = Math.hypot(x, z) + sz * 0.55
        if (rr > maxR) maxR = rr
        if (y + sz > maxY) maxY = y + sz
      }
    }
  }
  return [Math.max(0.5, maxR * 2), Math.max(1.0, maxY)]
}

const REF_MID = ARCHETYPE_SPECIES.map(idx => estimateSpecBounds(specs[idx].mid))

const PROXY_META: {group: 0 | 1 | 2 | 3; midScale: Vec3; proxyTint: THREE.Color}[] = specs.map((spec, idx) => {
  const group: 0 | 1 | 2 | 3 = idx === 3 ? 3 : idx === 4 ? 2 : (idx === 2 || idx === 8 || idx === 9) ? 1 : 0
  const [w, h] = estimateSpecBounds(spec.near)
  const [rmW, rmH] = REF_MID[group]
  const leafPart = spec.near.find(p => p.op !== 'tube' && p.op !== 'bundles' && p.op !== 'curtain') ?? spec.near[0]
  const spCol = new THREE.Color(leafPart.c)
  // Dedicated single-species archetypes (palm=3, conifer=4) carry native colors/textures directly (tint=1,1,1);
  // Broadleaf textured mid-LOD + far-card proxies modulate gently around NEUTRAL_BASE without crushing shadows!
  const clampTint = (v: number) => Math.max(0.68, Math.min(1.48, v))
  const proxyTint = (idx === 3 || idx === 4) ? new THREE.Color(1, 1, 1) : new THREE.Color(
    clampTint(0.55 + 0.45 * Math.sqrt(spCol.r / Math.max(0.02, NEUTRAL_BASE.r))),
    clampTint(0.55 + 0.45 * Math.sqrt(spCol.g / Math.max(0.02, NEUTRAL_BASE.g))),
    clampTint(0.55 + 0.45 * Math.sqrt(spCol.b / Math.max(0.02, NEUTRAL_BASE.b))),
  )
  return {
    group,
    midScale: [w / rmW, h / rmH, w / rmW],
    proxyTint,
  }
})

export function buildTreeProxyMeshes() {
  return ARCHETYPE_SPECIES.map(idx => buildGeometry(specs[idx].mid, idx, idx !== 3 && idx !== 4, false))
}

function makeSharedProxies() {
  const mid = buildTreeProxyMeshes()
  // Bake far billboard cards from lightweight solid .far meshes so distant silhouettes bake cleanly & fast!
  const cardSources = ARCHETYPE_SPECIES.map(idx => buildGeometry(specs[idx].far, idx, idx !== 3 && idx !== 4, true))
  const far = cardSources.map(mesh => {
    const card = treeCards(mesh, cardBaseMaterial, patchTreeBaseShader)
    mesh.dispose()
    return card
  })
  return {mid, far, material}
}

let cachedShared: ReturnType<typeof makeSharedProxies> | undefined
export function sharedProxyAssets() {
  return cachedShared ??= makeSharedProxies()
}

export function forkInstancedGeometry(base: THREE.BufferGeometry, cap: number): THREE.BufferGeometry {
  // Lightweight wrapper sharing static vertex attributes (0 copy) while owning an isolated aTreeVar buffer
  const g = new THREE.BufferGeometry()
  for (const name in base.attributes) {
    if (name !== 'aTreeVar') g.setAttribute(name, base.attributes[name])
  }
  if (base.index) g.setIndex(base.index)
  if (base.boundingBox) g.boundingBox = base.boundingBox.clone()
  if (base.boundingSphere) g.boundingSphere = base.boundingSphere.clone()
  g.setAttribute('aTreeVar', new THREE.InstancedBufferAttribute(new Float32Array(cap * 4), 4))
  return g
}

export function disposeForkedGeometry(g: THREE.BufferGeometry) {
  // Release only the per-batch wrapper & private aTreeVar; preserve shared static GPU buffers on template asset
  g.deleteAttribute('aTreeVar')
  g.attributes = {}
  g.index = null
  g.dispose()
}

export function treeVariantCount(species: number): number {
  return (specs[species] ?? specs[0]).variants.length
}

export function packTreeVariantAttr(
  species: number,
  seed: number,
  out: Float32Array,
  offset: number,
  variantIdx?: number,
) {
  const sp = specs[species] ?? specs[0]
  const vIdx = variantIdx !== undefined ? (variantIdx % sp.variants.length) : (seed % sp.variants.length)
  const variant = sp.variants[vIdx]
  out[offset] = vIdx
  out[offset + 1] = (variant.spread ?? 1.0) - 1.0
  out[offset + 2] = 1.0 - (variant.bloom ?? 1.0)
  out[offset + 3] = ((seed * 137) % 256) / 255
}

export function applyTreeVariant(
  species: number,
  seed: number,
  baseScale: number,
  yawRad: number,
  slopeQuat: THREE.Quaternion,
  x: number, y: number, z: number,
  outNearMat: THREE.Matrix4,
  outMidMat: THREE.Matrix4,
  outNearTint: THREE.Color,
  outProxyTint: THREE.Color,
  variantIdx?: number,
): 0 | 1 | 2 | 3 {
  const sp = specs[species] ?? specs[0]
  const meta = PROXY_META[species] ?? PROXY_META[0]
  const vIdx = variantIdx !== undefined ? (variantIdx % sp.variants.length) : (seed % sp.variants.length)
  const variant = sp.variants[vIdx]
  const j = look.trees.treeJitter
  const h = ((seed * 37) % 256) / 255 - 0.5
  const v = ((seed * 101) % 256) / 255 - 0.5
  outNearTint.setRGB(
    (1 + v * j * 2 + h * j) * variant.tint[0],
    (1 + v * j * 2) * variant.tint[1],
    (1 + v * j * 2 - h * j * 1.5) * variant.tint[2],
  )
  outProxyTint.copy(outNearTint).multiply(meta.proxyTint)

  const obj = tmpObj
  obj.position.set(x, y, z)
  obj.quaternion.copy(slopeQuat)
  obj.rotateY(yawRad)
  if (Math.abs(variant.lean) > 1e-4) obj.rotateZ(-variant.lean)
  const sx = baseScale * variant.scale[0], sy = baseScale * variant.scale[1], sz = baseScale * variant.scale[2]
  obj.scale.set(sx, sy, sz)
  obj.updateMatrix()
  outNearMat.copy(obj.matrix)

  obj.scale.set(sx * meta.midScale[0], sy * meta.midScale[1], sz * meta.midScale[2])
  obj.updateMatrix()
  outMidMat.copy(obj.matrix)

  return meta.group
}
