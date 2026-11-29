import assert from 'node:assert/strict'
import test from 'node:test'
import {readFileSync} from 'node:fs'
import {gunzipSync} from 'node:zlib'
import * as THREE from 'three'
import {gradeWangchengShoulder, repairStreetPaths} from '../web/src/ground-repair.ts'
import {traceDividerChains} from '../web/src/median-rails.ts'
import {buildRoadBarriers, ROAD_BARRIER_STRIDE} from '../web/src/road-barriers.ts'
import {
  JIEFANG_BRIDGEHEAD_JOIN_WX,
  JIEFANG_BRIDGEHEAD_JOIN_WZ,
  repairContinuousRoadDecor,
} from '../web/src/road-divider-profiles.ts'
import {streetGeometry} from '../web/src/street-worker.ts'
import {createJiefangRailingsVisual} from '../web/src/traffic-duty/jiefang-railings.ts'

const ORIGIN = [-512, -256]

function load103_38() {
  const raw = gunzipSync(readFileSync('public/world/103_38.glc'))
  const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength)
  const [vCnt, iCnt, cLen, imgBytes, triCnt] = [4, 8, 12, 16, 20].map(o => view.getUint32(o, true))
  const start = 16924 + 9 * vCnt + 4 * iCnt
  const [, streets] = JSON.parse(raw.subarray(start, start + cLen).toString('utf8'))
  const heights = new Int16Array(raw.buffer, raw.byteOffset + 24, 4225).slice()
  const water = new Int16Array(raw.buffer, raw.byteOffset + 8474, 4225).slice()
  const tail = start + cLen + imgBytes + triCnt * 18
  const underlay = raw.byteLength - tail === 8450
    ? new Int16Array(raw.buffer, raw.byteOffset + tail, 4225).slice()
    : heights.slice()
  gradeWangchengShoulder(ORIGIN[0], ORIGIN[1], heights, underlay, water)
  // Match web/src/world.ts exact terrain grid step (8 m on dry tiles like 103_38, 4 m on water tiles)
  const step = water.some(v => v !== -32768) ? 4 : 8
  const segments = 256 / step
  const stride = segments + 1
  const grid = new Float32Array(stride * stride)
  for (let row = 0; row <= segments; row++) {
    for (let col = 0; col <= segments; col++) {
      grid[row * stride + col] = underlay[(row * step / 4) * 65 + (col * step / 4)] / 10
    }
  }
  const ground = (x, z) => {
    const c = Math.min(segments - 1, Math.max(0, Math.floor(x / step)))
    const r = Math.min(segments - 1, Math.max(0, Math.floor(z / step)))
    const idx = r * stride + c, u = x / step - c, v = z / step - r
    const a = grid[idx], b = grid[idx + 1], cc = grid[idx + stride], d = grid[idx + stride + 1]
    return u + v <= 1 ? a + (b - a) * u + (cc - a) * v : d + (cc - d) * (1 - u) + (b - d) * (1 - v)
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
      const exact = item[8] !== undefined
      const lx = item[1] / 10, lz = item[2] / 10, h = item[3] / 100, sp = item[4] / 10
      const dx = Math.cos(h) * sp / 2, dz = Math.sin(h) * sp / 2
      return {
        group: 'median_metal_rail',
        rawKind: item[0],
        sideSign: 0,
        banner: item[0] === 2,
        startX: exact ? item[5] / 100 : lx - dx,
        startZ: exact ? item[6] / 100 : lz - dz,
        endX: exact ? item[7] / 100 : lx + dx,
        endZ: exact ? item[8] / 100 : lz + dz,
        exact,
      }
    })
  const chains = traceDividerChains(segs)
  const mainChain = chains.find(c => c.totalLength > 180)
  assert(mainChain, `expected single continuous Jiefang East median chain > 180m, got ${JSON.stringify(chains.map(c => c.totalLength))}`)

  const pts = mainChain.legs.flatMap(l => [l.start, l.end])
  const minWX = ORIGIN[0] + Math.min(...pts.map(p => p.x))
  const eastmost = pts.reduce((best, p) => (p.x > best.x ? p : best), pts[0])
  const eastWX = ORIGIN[0] + eastmost.x
  const eastWZ = ORIGIN[1] + eastmost.z
  assert(minWX <= -485, `expected continuous chain starting west of -485, got ${minWX}`)
  // BLOCKER-2: east end must terminate cleanly at/west of Jiefang Bridge west post (-301.2783, -4.4704) with <= 1 cm Z drift
  assert(eastWX <= JIEFANG_BRIDGEHEAD_JOIN_WX + 0.001, `east guardrail overshoots bridge post: ${eastWX} > ${JIEFANG_BRIDGEHEAD_JOIN_WX}`)
  assert(eastWX >= JIEFANG_BRIDGEHEAD_JOIN_WX - 0.02, `east guardrail falls short of bridge post: ${eastWX}`)
  assert(Math.abs(eastWZ - JIEFANG_BRIDGEHEAD_JOIN_WZ) <= 0.015, `east guardrail Z drift too large: ${eastWZ} vs ${JIEFANG_BRIDGEHEAD_JOIN_WZ}`)

  // Rapier road barriers must cover GAP 1, GAP 2, GAP 3, and bridgehead join with zero gap and zero overshoot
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

test('IDOK-611: bridgehead join matches bridge top rail elevation (<= 3 cm), skips duplicate ground post, and drops severed red terminal sleeve', () => {
  const geom = streetGeometry(streets, ground, [], [], ground, undefined, new Set(), ORIGIN)
  const mats = geom.furnitureMatrices
  const m = new THREE.Matrix4()
  const pos = new THREE.Vector3(), quat = new THREE.Quaternion(), scl = new THREE.Vector3()
  const vA = new THREE.Vector3(), vB = new THREE.Vector3()

  let dupPostsNearBridge = 0
  let bestEastTopBeamTopY = -Infinity
  let bestEastTopBeamX = -Infinity

  for (let i = 0; i < mats.length; i += 16) {
    m.fromArray(mats, i)
    m.decompose(pos, quat, scl)
    const wx = ORIGIN[0] + pos.x
    const wz = ORIGIN[1] + pos.z

    // Ground posts (0.064 x 0.83 x 0.064) and plinth bases (0.16 x 0.16 x 0.20) must NOT duplicate bridge west post
    const isPostOrBase =
      (Math.abs(scl.x - 0.064) < 0.01 && Math.abs(scl.y - 0.83) < 0.02) ||
      (Math.abs(scl.x - 0.16) < 0.01 && Math.abs(scl.y - 0.16) < 0.01 && Math.abs(scl.z - 0.20) < 0.01)
    if (isPostOrBase && Math.hypot(wx - JIEFANG_BRIDGEHEAD_JOIN_WX, wz - JIEFANG_BRIDGEHEAD_JOIN_WZ) < 0.65) {
      dupPostsNearBridge++
    }

    // Top white median rail beam has h = 0.085, d = 0.075, w >= 1.0
    const isTopBeam = Math.abs(scl.y - 0.085) < 0.005 && Math.abs(scl.z - 0.075) < 0.005 && scl.x >= 1.0
    if (isTopBeam && wx > -312 && Math.abs(wz - (-5.5)) < 4.0) {
      // Evaluate both ends' top-center world coordinates
      vA.set(-0.5, 0.5, 0).applyMatrix4(m)
      vB.set(0.5, 0.5, 0).applyMatrix4(m)
      const eastV = vA.x >= vB.x ? vA : vB
      const eastWX = ORIGIN[0] + eastV.x
      if (eastWX > bestEastTopBeamX) {
        bestEastTopBeamX = eastWX
        bestEastTopBeamTopY = eastV.y
      }
    }
  }

  assert.equal(dupPostsNearBridge, 0, `found ${dupPostsNearBridge} duplicate ground post/base within 0.65 m of Jiefang Bridge west post`)
  assert(bestEastTopBeamX <= JIEFANG_BRIDGEHEAD_JOIN_WX + 0.005, `top beam east end overshoots bridge post: ${bestEastTopBeamX}`)
  assert(bestEastTopBeamX >= JIEFANG_BRIDGEHEAD_JOIN_WX - 0.02, `top beam east end stops short of bridge post: ${bestEastTopBeamX}`)

  // Compare against Jiefang Bridge west center_median top beam (152.974..152.980 m)
  const bridgeTopRailRef = 152.974
  const elevDiff = Math.abs(bestEastTopBeamTopY - bridgeTopRailRef)
  assert(
    elevDiff <= 0.03,
    `bridgehead top beam Y mismatch: ground east top=${bestEastTopBeamTopY.toFixed(4)}m vs bridge=${bridgeTopRailRef}m (diff ${(elevDiff * 100).toFixed(2)} cm > 3 cm)`,
  )

  // Verify Jiefang Bridge west center_median post uses normal amber collar (not dead-end red terminal sleeve)
  const bridgeVis = createJiefangRailingsVisual()
  try {
    bridgeVis.group.updateMatrixWorld(true)
    const collarMesh = bridgeVis.group.getObjectByName('jiefang-railings-collars')
    const col = new THREE.Color()
    const wm = new THREE.Matrix4()
    let foundWestCenter = false
    for (let i = 0; i < collarMesh.count; i++) {
      collarMesh.getMatrixAt(i, m)
      wm.multiplyMatrices(bridgeVis.group.matrixWorld, m)
      wm.decompose(pos, quat, scl)
      if (Math.hypot(pos.x - JIEFANG_BRIDGEHEAD_JOIN_WX, pos.z - JIEFANG_BRIDGEHEAD_JOIN_WZ) < 0.2) {
        foundWestCenter = true
        collarMesh.getColorAt(i, col)
        assert.equal(col.getHex(), 0xd29732, `west center_median post should use continuous amber collar, got #${col.getHexString()}`)
        assert(Math.abs(scl.y - 0.11) < 0.005, `west center_median collar height should be 0.11 m, got ${scl.y}`)
      }
    }
    assert(foundWestCenter, 'did not locate Jiefang Bridge west center_median collar instance')
  } finally {
    bridgeVis.dispose()
  }
})
