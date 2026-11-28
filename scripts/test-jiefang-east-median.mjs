import assert from 'node:assert/strict'
import test from 'node:test'
import {readFileSync} from 'node:fs'
import {gunzipSync} from 'node:zlib'
import {gradeWangchengShoulder, repairStreetPaths} from '../web/src/ground-repair.ts'
import {traceDividerChains} from '../web/src/median-rails.ts'
import {buildRoadBarriers, ROAD_BARRIER_STRIDE} from '../web/src/road-barriers.ts'
import {repairContinuousRoadDecor} from '../web/src/road-divider-profiles.ts'
import {streetGeometry} from '../web/src/street-worker.ts'

const ORIGIN = [-512, -256]

function load103_38() {
  const raw = gunzipSync(readFileSync('public/world/103_38.glc'))
  const vCnt = raw.readUInt32LE(4), iCnt = raw.readUInt32LE(8), cLen = raw.readUInt32LE(12)
  const start = 16924 + 9 * vCnt + 4 * iCnt
  const [, streets] = JSON.parse(raw.subarray(start, start + cLen).toString('utf8'))
  const heights = new Int16Array(raw.buffer, raw.byteOffset + 24, 4225).slice()
  const water = new Int16Array(raw.buffer, raw.byteOffset + 8474, 4225)
  const vis = heights.slice()
  gradeWangchengShoulder(ORIGIN[0], ORIGIN[1], heights, vis, water)
  const ground = (x, z) => {
    const c = Math.min(63, Math.max(0, Math.floor(x / 4)))
    const r = Math.min(63, Math.max(0, Math.floor(z / 4)))
    const idx = r * 65 + c, u = x / 4 - c, v = z / 4 - r
    const a = vis[idx], b = vis[idx + 1], cc = vis[idx + 65], d = vis[idx + 66]
    return (u + v <= 1 ? a + (b - a) * u + (cc - a) * v : d + (cc - d) * (1 - u) + (b - d) * (1 - v)) / 10
  }
  return {streets, ground}
}

const {streets, ground} = load103_38()

test('IDOK-611: repairStreetPaths seals all three bare-earth ground holes and north sidewalk corner cleanly and idempotently', () => {
  const pass1 = repairStreetPaths(streets[0], ORIGIN)
  const pass2 = repairStreetPaths(pass1.paths, ORIGIN)
  assert(pass1.repairedRoadSlots >= 5, `expected >= 5 slot/median/corner repairs, got ${pass1.repairedRoadSlots}`)
  assert.equal(pass2.repairedNotches, 0)
  assert.equal(pass2.repairedStripGaps, 0)
  assert.equal(pass2.repairedRoadSlots, 0, 'repairStreetPaths must be strictly idempotent')
  assert.equal(pass1.paths.length, pass2.paths.length)

  // Original lower-deck index boundary (54) must stay completely unshifted
  assert.equal(pass1.paths[54][0], streets[0][54][0])

  const geom = streetGeometry(streets, ground, [], [], ground, undefined, new Set(), ORIGIN)
  const query = (wx, wz) => {
    const lx = wx - ORIGIN[0], lz = wz - ORIGIN[1]
    const hits = []
    for (let i = 0; i < geom.positions.length; i += 9) {
      const ax = geom.positions[i], ay = geom.positions[i + 1], az = geom.positions[i + 2]
      const bx = geom.positions[i + 3], by = geom.positions[i + 4], bz = geom.positions[i + 5]
      const cx = geom.positions[i + 6], cy = geom.positions[i + 7], cz = geom.positions[i + 8]
      const dx = bx - ax, dz = bz - az, ex = cx - ax, ez = cz - az, det = dx * ez - dz * ex
      if (Math.abs(det) < 1e-8) continue
      const u = ((lx - ax) * ez - (lz - az) * ex) / det
      const v = (dx * (lz - az) - dz * (lx - ax)) / det
      if (u >= -1e-5 && v >= -1e-5 && u + v <= 1 + 1e-5) {
        hits.push({kind: geom.kinds[i / 3], y: ay + u * (by - ay) + v * (cy - ay)})
      }
    }
    return hits
  }

  // Holes #1, #2, #3 must have zero uncovered gaps
  for (const [label, wx, wz, expectedKind] of [
    ['Hole #1 west central median pit', -441.5, -52.5, 1],
    ['GAP 1 central median midpoint', -431.3, -48.9, 1],
    ['Hole #2 east central median pit', -421.0, -45.3, 1],
    ['Hole #2 north curb wedge (formerly bare)', -418.0, -45.2, 1],
    ['Hole #3 west north verge pit', -439.5, -62.8, 0],
    ['Corner #4 north sidewalk triangle', -412.0, -57.8, 1],
    ['Corner #4 north sidewalk sliver', -415.35, -56.4, 1],
    ['Corner #4 former green grass tip', -415.6, -55.7, 1],
    ['Corner #4 former bare west wedge', -416.2, -56.2, 1],
    ['GAP 2 central median midpoint', -387.2, -34.0, 1],
    ['GAP 3 central median midpoint', -342.2, -18.6, 1],
    ['Bridgehead join median', -303.0, -5.0, 1],
  ]) {
    const hits = query(wx, wz)
    assert(hits.length > 0, `${label} at (${wx}, ${wz}) still has bare-earth hole`)
    assert(hits.some(h => h.kind === expectedKind), `${label} expected surface kind=${expectedKind}, got ${JSON.stringify(hits)}`)
  }
})

test('IDOK-611: Jiefang East Rd central guardrail & Rapier barriers are 100% continuous across GAP 1/2/3 up to Jiefang Bridge', () => {
  const repaired = repairContinuousRoadDecor(streets[9], ORIGIN)
  const twice = repairContinuousRoadDecor(repaired, ORIGIN)
  assert.equal(twice.length, repaired.length, 'repairContinuousRoadDecor must be idempotent')

  // Stray 0.5m kind=6 fragment on the median must be removed
  const stray = repaired.filter(d => d[0] === 6 && d[4] <= 10 && ORIGIN[0] + d[1] / 10 >= -420 && ORIGIN[0] + d[1] / 10 <= -415)
  assert.equal(stray.length, 0)

  const segs = repaired
    .filter(d => d[0] === 1 || d[0] === 2)
    .map(item => {
      const lx = item[1] / 10, lz = item[2] / 10, h = item[3] / 100, sp = item[4] / 10
      const dx = Math.cos(h) * sp / 2, dz = Math.sin(h) * sp / 2
      return {group: 'median_metal_rail', rawKind: item[0], sideSign: 0, banner: item[0] === 2, startX: lx - dx, startZ: lz - dz, endX: lx + dx, endZ: lz + dz, exact: false}
    })
  const chains = traceDividerChains(segs)
  const mainChain = chains.find(c => c.totalLength > 180)
  assert(mainChain, `expected single continuous Jiefang East median chain > 180m, got ${JSON.stringify(chains.map(c => c.totalLength))}`)

  const minWX = ORIGIN[0] + Math.min(...mainChain.legs.flatMap(l => [l.start.x, l.end.x]))
  const maxWX = ORIGIN[0] + Math.max(...mainChain.legs.flatMap(l => [l.start.x, l.end.x]))
  assert(minWX <= -485, `expected continuous chain starting west of -485, got ${minWX}`)
  assert(Math.abs(maxWX - (-301.28)) < 0.3, `expected continuous chain reaching Jiefang Bridge join -301.28, got ${maxWX}`)

  // Rapier road barriers must cover GAP 1, GAP 2, GAP 3, and bridgehead join with zero gap
  const barriers = buildRoadBarriers(streets[9], ground, ORIGIN)
  const boxes = []
  for (let i = 0; i < barriers.length; i += ROAD_BARRIER_STRIDE) {
    boxes.push({
      wx: ORIGIN[0] + barriers[i],
      wz: ORIGIN[1] + barriers[i + 2],
      hx: barriers[i + 3],
      hz: barriers[i + 5],
      yaw: barriers[i + 6],
    })
  }
  const hasBarrierAt = (wx, wz) => boxes.some(b => {
    const dx = wx - b.wx, dz = wz - b.wz
    const tx = Math.cos(b.yaw), tz = -Math.sin(b.yaw)
    const nx = Math.sin(b.yaw), nz = Math.cos(b.yaw)
    const along = dx * tx + dz * tz
    const across = dx * nx + dz * nz
    return Math.abs(along) <= b.hx + 0.05 && Math.abs(across) <= b.hz + 0.2
  })
  for (const [label, wx, wz] of [
    ['GAP 1 (-431.3, -48.9)', -431.3, -48.9],
    ['GAP 2 (-387.2, -34.0)', -387.2, -34.0],
    ['GAP 3 (-342.2, -18.6)', -342.2, -18.6],
    ['Bridge join (-305.0, -5.8)', -305.0, -5.8],
  ]) {
    assert(hasBarrierAt(wx, wz), `missing Rapier barrier collider at ${label}`)
  }
})
