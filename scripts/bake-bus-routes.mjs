#!/usr/bin/env node
/**
 * 离线烘焙公交线路数据 web/src/bus/routes-data.json（IDOK-639，IDOK-811 换成现实线路）。
 *
 * 线路号、站序、起终点来自 pipeline/bus-routes/source.json（现实站序 + 出处），站牌落位来自 resolved.json
 * （scripts/resolve-bus-routes.mjs 按路网选定）。本脚本只负责把它们变成行车折线：
 *  - 严格沿最右侧机动车道中心线行驶（ax = a.x - dz * off, az = a.z + dx * off）
 *  - 修复桥梁单点河床凹陷（grade-clamped baked Y；运行期仍优先贴合 carSupportAt/groundAt）
 *  - 保留沿途路口红绿灯 (node, laneId) 与停车线弧长，供运行期直接读取 `citySignalColor`
 *  - 精确对齐停靠弧长：使 10.5m 公交前门（+3.55m）对准站牌
 *
 * 用法：node --import tsx scripts/bake-bus-routes.mjs <完整世界目录>，整条链路见 docs/bus-routes.md。
 */

import fs from 'node:fs'
import path from 'node:path'
import { buildRightmostMotorGraph, loadGraph, loadStops, routeSearch, sampleEdgeHeight } from './lib/bus-graph.mjs'
import { inRegion } from '../lib/play-region.ts'

/** 路缘有护栏桩、不能往里靠的站（bus-stops.json 行号：象山公园、七星公园）。 */
const NO_BAY = new Set([125, 101])
const OUT_PATH = 'web/src/bus/routes-data.json'
const SOURCE_DIR = 'pipeline/bus-routes'
/** 计划平均速度（含停站与红灯）。IDOK-900：巡航 10.8→13 m/s，同比例 6.4→7.7，否则车队总是早点、被准点控制压速。 */
const SCHEDULE_SPEED_MS = 7.7
/**
 * 车辆数（IDOK-811：路上不能全是公交）。全城车队按线路长度分配，同时限制最挤的路段：
 * 几条线重叠的街道上，每公里（两个方向合计）最多 MAX_PER_KM 辆；每条线至少 3 辆、发车间隔最长 20 分钟。
 */
const FLEET_BUDGET = 64
const MAX_PER_KM = 4
const MIN_BUSES = 3
const MAX_HEADWAY_SEC = 1200
/** IDOK-853: Rock wants the wait cut to a third, so every line runs three times the sized fleet (the road cap above is for the base fleet). */
const FREQUENCY_FACTOR = 3

/** 前门相对车辆中心的纵向偏移（m），用于让前门精准停靠站牌前。 */
const FRONT_DOOR_LONGITUDINAL_M = 3.55
/** 后门相对车辆中心的纵向偏移（m）。 */
const REAR_DOOR_LONGITUDINAL_M = -0.85
/** 上下车站台点相对车道中心向右侧（路缘侧）偏移（m）。 */
const CURB_PLATFORM_OFFSET_M = 2.05

/**
 * 去除局部桥面单点河床凹陷：若某点比左右 35m 邻域连线低超过 2.0m 且总跌落宽度 < 70m，
 * 线性抬回桥面连续高程，避免远景未加载物理网格时公交车瞬沉河床。
 */
function repairBridgeDips(pts) {
  const n = pts.length
  const s = new Float64Array(n)
  for (let i = 1; i < n; i++) {
    s[i] = s[i - 1] + Math.hypot(pts[i].x - pts[i - 1].x, pts[i].z - pts[i - 1].z)
  }
  const totalLen = s[n - 1] + Math.hypot(pts[0].x - pts[n - 1].x, pts[0].z - pts[n - 1].z)
  let repaired = 0

  for (let pass = 0; pass < 3; pass++) {
    const nextY = pts.map(p => p.y)
    for (let i = 0; i < n; i++) {
      // Find nearest anchor >= 30m before and >= 30m after along closed loop.
      let back = i
      let distB = 0
      while (distB < 32) {
        const prevIdx = (back - 1 + n) % n
        distB += Math.hypot(pts[back].x - pts[prevIdx].x, pts[back].z - pts[prevIdx].z)
        back = prevIdx
        if (back === i) break
      }
      let fwd = i
      let distF = 0
      while (distF < 32) {
        const nextIdx = (fwd + 1) % n
        distF += Math.hypot(pts[nextIdx].x - pts[fwd].x, pts[nextIdx].z - pts[fwd].z)
        fwd = nextIdx
        if (fwd === i) break
      }
      const span = distB + distF
      if (span <= 1) continue
      const interpY = pts[back].y + ((pts[fwd].y - pts[back].y) * distB) / span
      if (interpY - pts[i].y > 1.8) {
        nextY[i] = interpY
        repaired++
      }
    }
    for (let i = 0; i < n; i++) pts[i].y = nextY[i]
  }

  // Gentle cyclic smoothing on elevation only (zero XZ shift, preserves exact lane centreline).
  const smoothed = new Float64Array(n)
  for (let i = 0; i < n; i++) {
    const a = pts[(i - 1 + n) % n].y
    const b = pts[i].y
    const c = pts[(i + 1) % n].y
    smoothed[i] = a * 0.2 + b * 0.6 + c * 0.2
  }
  for (let i = 0; i < n; i++) pts[i].y = smoothed[i]

  return { totalLen, repaired }
}

function round2(v) {
  return Math.round(v * 100) / 100
}

function bakeRoute(spec, stops, extraKeys, graph, search, tunnels) {
  const { rightEdge, out, signalsByNode, expandedGroupNodes, motorByPair, motorIncident, nodes } = graph
  const rowOf = ref => (typeof ref === 'number' ? ref : stops.length - extraKeys.length + extraKeys.indexOf(ref))
  const matched = spec.stops
    .filter(st => typeof st.ref === 'number' || extraKeys.includes(st.ref))
    .map(st => {
      const stop = stops[rowOf(st.ref)]
      const lane = rightEdge.get(st.edge)
      if (!lane) throw new Error(`${spec.code} ${st.name}: 路网里没有车道 ${st.edge}`)
      const along = ((stop.x - lane.ax) * lane.ux + (stop.z - lane.az) * lane.uz) / lane.len
      return { ...st, stop, stopId: stop.id, displayName: st.name, lane, t: Math.max(0.001, Math.min(0.999, along)) }
    })
  const fullEdges = [matched[0].lane]
  const stopRecords = [{ spec: matched[0], edgeIdx: 0, edgeT: matched[0].t }]
  for (let i = 0; i < matched.length; i++) {
    const last = i === matched.length - 1
    const next = last ? matched[0] : matched[i + 1]
    const leg = search.path(matched[i], next)
    if (!leg) throw new Error(`${spec.code}: ${matched[i].name} → ${next.name} 不通`)
    fullEdges.push(...leg.edges.slice(1, last ? -1 : undefined))
    if (!last) stopRecords.push({ spec: next, edgeIdx: fullEdges.length - 1, edgeT: next.t })
  }

  // Convert stitched directed edges into continuous closed polyline points + exact arc lengths for stops & signals.
  const rawPts = []
  const edgeStartS = new Float64Array(fullEdges.length)
  const edgeLenArr = new Float64Array(fullEdges.length)
  const rawSignals = []
  let accumS = 0

  for (let i = 0; i < fullEdges.length; i++) {
    const e = fullEdges[i]
    edgeStartS[i] = accumS

    // Bridge small lateral offset step between adjacent edges smoothly.
    if (rawPts.length > 0) {
      const prevPt = rawPts[rawPts.length - 1]
      const gap = Math.hypot(e.ax - prevPt.x, e.az - prevPt.z)
      if (gap > 0.35) {
        accumS += gap
        edgeStartS[i] = accumS
      }
    }

    // Subdivide long edges every ~14m so elevation & lane curvature stay crisp.
    const steps = Math.max(1, Math.ceil(e.len / 14))
    let localS = 0
    for (let k = 0; k < steps; k++) {
      const t = k / steps
      const x = e.ax + (e.bx - e.ax) * t
      const z = e.az + (e.bz - e.az) * t
      const y = sampleEdgeHeight(e, t)
      if (rawPts.length > 0) {
        const last = rawPts[rawPts.length - 1]
        const segD = Math.hypot(x - last.x, z - last.z)
        if (segD < 0.3) continue
        accumS += segD
        localS += segD
      }
      rawPts.push({ x, y, z, s: accumS, speedKmh: e.speedKmh, graded: Boolean(e.heights) })
    }

    // Advance by final sub-segment to edge end (bx, bz) so next edgeStartS aligns accurately.
    const lastPt = rawPts[rawPts.length - 1]
    const tailD = Math.hypot(e.bx - lastPt.x, e.bz - lastPt.z)
    if (tailD >= 0.3) {
      accumS += tailD
      localS += tailD
      rawPts.push({ x: e.bx, y: sampleEdgeHeight(e, 1), z: e.bz, s: accumS, speedKmh: e.speedKmh, graded: Boolean(e.heights) })
    }
    edgeLenArr[i] = Math.max(0.1, accumS - edgeStartS[i])

    // Record intersection signal ONLY on external entry into a logical signal group (never on internal junction connectors).
    if (signalsByNode.has(e.to)) {
      const sigSpec = signalsByNode.get(e.to)
      const grp = sigSpec.group
      const expSet = expandedGroupNodes.get(grp)
      const prevSig = rawSignals.length > 0 ? rawSignals[rawSignals.length - 1] : null
      const isInternal =
        Boolean(expSet && expSet.has(e.from)) ||
        Boolean(prevSig && prevSig.group === grp && accumS - prevSig.s < 65)
      if (!isInternal) {
        const phaseLanes = new Set(sigSpec.phases.flatMap(p => p.lanes))
        let matchedLaneId = e.id
        if (!phaseLanes.has(matchedLaneId)) {
          const siblings = motorByPair.get(`${e.from}:${e.to}`) || []
          const found = siblings.find(s => phaseLanes.has(s.id))
          if (found) matchedLaneId = found.id
        }
        let crossHalfW = 2.5
        for (const inc of motorIncident.get(e.to) || []) {
          const a = nodes.get(inc.from), b = nodes.get(inc.to)
          if (!a || !b) continue
          const il = Math.hypot(b.x - a.x, b.z - a.z) || 1
          const iux = (b.x - a.x) / il, iuz = (b.z - a.z) / il
          const sin = Math.abs(e.ux * iuz - e.uz * iux)
          if (sin > 0.45) {
            crossHalfW = Math.max(crossHalfW, Math.abs(inc.offset || 0) + (inc.width || 3) * 0.5)
          }
        }
        const stopSetback = Math.min(10.5, Math.max(5.5, crossHalfW + 3.2))
        const nodeS = accumS
        rawSignals.push({
          node: e.to,
          group: grp,
          fromNode: e.from,
          laneId: matchedLaneId,
          s: nodeS,
          stopSetback,
        })
      }
    }
  }

  // Repair bridge dips & compute exact cyclic total length.
  tunnels(rawPts)
  const rawY = rawPts.map(p => p.y)
  const { repaired } = repairBridgeDips(rawPts)
  const lift = rawPts.reduce((best, p, i) => (Math.abs(p.y - rawY[i]) > Math.abs(best.d) ? { d: p.y - rawY[i], x: p.x | 0, z: p.z | 0 } : best), { d: 0 })

  // Recompute exact arc length `s` after any cleanup.
  let totalLength = 0
  rawPts[0].s = 0
  for (let i = 1; i < rawPts.length; i++) {
    totalLength += Math.hypot(rawPts[i].x - rawPts[i - 1].x, rawPts[i].z - rawPts[i - 1].z)
    rawPts[i].s = totalLength
  }
  const closeGap = Math.hypot(rawPts[0].x - rawPts[rawPts.length - 1].x, rawPts[0].z - rawPts[rawPts.length - 1].z)
  totalLength += closeGap

  const wrapS = v => ((v % totalLength) + totalLength) % totalLength

  // Helper to sample position & unit forward tangent along closed rawPts.
  function sampleAtS(queryS) {
    const s = wrapS(queryS)
    let lo = 0
    let hi = rawPts.length - 1
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1
      if (rawPts[mid].s <= s) lo = mid
      else hi = mid - 1
    }
    const a = rawPts[lo]
    const b = rawPts[(lo + 1) % rawPts.length]
    const segLen = lo === rawPts.length - 1 ? closeGap : b.s - a.s
    const u = segLen > 1e-4 ? Math.max(0, Math.min(1, (s - a.s) / segLen)) : 0
    const dx = b.x - a.x
    const dz = b.z - a.z
    const d = Math.hypot(dx, dz) || 1
    return {
      x: a.x + dx * u,
      y: a.y + (b.y - a.y) * u,
      z: a.z + dz * u,
      ux: dx / d,
      uz: dz / d,
    }
  }

  // Project each stop onto the final closed polyline near its matched edge to eliminate any arc-length drift.
  function projectStopNearS(targetX, targetZ, hintS, searchWindow = 70) {
    let bestD = Infinity
    let bestS = wrapS(hintS)
    for (let i = 0; i < rawPts.length; i++) {
      const a = rawPts[i]
      const b = rawPts[(i + 1) % rawPts.length]
      // Cyclic distance from hintS
      let diff = Math.abs(a.s - wrapS(hintS))
      if (diff > totalLength * 0.5) diff = totalLength - diff
      if (diff > searchWindow) continue
      const dx = b.x - a.x
      const dz = b.z - a.z
      const segLen = Math.hypot(dx, dz)
      if (segLen < 1e-4) continue
      const ux = dx / segLen
      const uz = dz / segLen
      const t = Math.max(0, Math.min(1, ((targetX - a.x) * ux + (targetZ - a.z) * uz) / segLen))
      const px = a.x + ux * segLen * t
      const pz = a.z + uz * segLen * t
      const d = Math.hypot(px - targetX, pz - targetZ)
      const rightDot = (targetX - px) * -uz + (targetZ - pz) * ux
      if (rightDot <= 0) continue
      if (d < bestD) {
        bestD = d
        bestS = wrapS(a.s + segLen * t)
      }
    }
    return { poleS: bestS, lateralDist: bestD }
  }

  // Compute exact stop anchors so front door (+3.55m forward of bus center) lines up with the real bus stop sign.
  const bakedStops = stopRecords.map((rec, index) => {
    const roughS = wrapS(edgeStartS[rec.edgeIdx] + edgeLenArr[rec.edgeIdx] * rec.edgeT)
    const { poleS, lateralDist } = projectStopNearS(rec.spec.stop.x, rec.spec.stop.z, roughS)
    // Bus center stops FRONT_DOOR_LONGITUDINAL_M behind the pole so the front door opens right beside the sign!
    let stopS = wrapS(poleS - FRONT_DOOR_LONGITUDINAL_M)
    let center = sampleAtS(stopS)
    // 站牌旁的车道带弯时，投影点减固定长度会差几十厘米：沿线微调到前门正对站牌。
    for (let k = 0; k < 12; k++) {
      const err = (rec.spec.stop.x - center.x) * center.ux + (rec.spec.stop.z - center.z) * center.uz - FRONT_DOOR_LONGITUDINAL_M
      if (Math.abs(err) < 0.02) break
      stopS = wrapS(stopS + err * 0.8)
      center = sampleAtS(stopS)
    }
    const rx = -center.uz
    const rz = center.ux

    // Conservative bay pull-in only on very wide multi-lane trunks (lateralDist > 5.8m),
    // keeping >= 4.4m clearance from kerbside bollards/poles so the chassis never clips street furniture.
    const bayOffset = NO_BAY.has(rec.spec.stopId) ? 0 : lateralDist > 5.8 ? Math.min(1.2, lateralDist - 5.2) : 0
    const stopX = center.x + rx * bayOffset
    const stopZ = center.z + rz * bayOffset

    const frontDoorX = stopX + center.ux * FRONT_DOOR_LONGITUDINAL_M
    const frontDoorZ = stopZ + center.uz * FRONT_DOOR_LONGITUDINAL_M
    const rearDoorX = stopX + center.ux * REAR_DOOR_LONGITUDINAL_M
    const rearDoorZ = stopZ + center.uz * REAR_DOOR_LONGITUDINAL_M

    // Curbside safe standing points (beside front & rear doors, stepping onto kerbside pavement).
    const stepOut = Math.min(Math.max(2.1, lateralDist - bayOffset - 0.6), 3.4)
    const boardX = frontDoorX + rx * stepOut
    const boardZ = frontDoorZ + rz * stepOut
    const exitX = rearDoorX + rx * stepOut
    const exitZ = rearDoorZ + rz * stepOut

    const signDist = Math.hypot(frontDoorX - rec.spec.stop.x, frontDoorZ - rec.spec.stop.z)
    const longErr = Math.abs(
      (frontDoorX - rec.spec.stop.x) * center.ux + (frontDoorZ - rec.spec.stop.z) * center.uz
    )
    return {
      index,
      stopId: rec.spec.stopId,
      name: rec.spec.displayName.startsWith('十字街') ? rec.spec.displayName : rec.spec.displayName.replace(/[（(].*?[)）]/g, ''),
      landmark: `开往 ${rec.spec.dir ? spec.outbound[0] : spec.outbound.at(-1)}`.replace(/[（(].*?[)）]/g, ''),
      poleX: round2(rec.spec.stop.x),
      poleZ: round2(rec.spec.stop.z),
      shelter: rec.spec.stop.shelter,
      s: round2(stopS),
      poleS: round2(poleS),
      bayOffset: round2(bayOffset),
      x: round2(stopX),
      y: round2(center.y),
      z: round2(stopZ),
      yaw: round2(Math.atan2(center.ux, center.uz)),
      boardX: round2(boardX),
      boardZ: round2(boardZ),
      exitX: round2(exitX),
      exitZ: round2(exitZ),
      signGapM: round2(signDist),
      longErrM: round2(longErr),
    }
  })

  // Re-project signals accurately onto final polyline as well (including loop-closure same-group dedup).
  const signals = []
  for (const sig of rawSignals) {
    const sWrapped = wrapS(sig.s)
    const stopLineWrapped = wrapS(sig.s - sig.stopSetback)
    if (signals.some(prev => {
      let cyc = Math.abs(prev.s - sWrapped)
      if (cyc > totalLength * 0.5) cyc = totalLength - cyc
      return (prev.node === sig.node && cyc < 15) || (prev.group === sig.group && cyc < 65)
    })) continue
    signals.push({
      node: sig.node,
      group: sig.group,
      fromNode: sig.fromNode,
      laneId: sig.laneId,
      s: round2(sWrapped),
      stopLineS: round2(stopLineWrapped),
    })
  }

  // Drop points the line does not need (5 cm sideways, 6 cm in height): 10 citywide loops stay small enough to bundle.
  const points = []
  let from = 0
  for (let i = 0; i < rawPts.length; ) {
    points.push(round2(rawPts[i].x), round2(rawPts[i].y), round2(rawPts[i].z))
    from = i
    let to = i + 1
    while (to + 1 < rawPts.length && rawPts[to + 1].s - rawPts[from].s < 160 && straight(rawPts, from, to + 1)) to++
    i = to
  }

  console.log(
    `[bake] ${spec.code} ${spec.name}: ${(totalLength / 1000).toFixed(2)} km, ` +
      `${rawPts.length} pts, ${bakedStops.length} stops, ${signals.length} signals, ` +
      `bridgeDipsRepaired=${repaired} (max ${lift.d.toFixed(1)} m @ ${lift.x},${lift.z}), closeGap=${closeGap.toFixed(2)}m`
  )
  bakedStops.forEach((st, i) => {
    if (i > 1 && st.s <= bakedStops[i - 1].s) throw new Error(`${spec.code}: ${st.name} 的停靠弧长没有递增`)
    if (st.signGapM > 12 || st.longErrM > 0.3) console.log(`   ! ${st.name} signGap=${st.signGapM} longErr=${st.longErrM}`)
  })
  return {
    id: spec.id,
    code: spec.code,
    name: spec.name,
    subtitle: spec.name,
    accent: spec.accent,
    hours: spec.hours,
    headwaySec: 0,
    busCount: 0,
    cruiseSpeedMs: 13,
    totalLength: round2(totalLength),
    stops: bakedStops,
    signals,
    points,
  }
}

function straight(pts, a, b) {
  const A = pts[a], B = pts[b], L = Math.hypot(B.x - A.x, B.z - A.z)
  if (L < 1) return false
  for (let i = a + 1; i < b; i++) {
    const p = pts[i], t = ((p.x - A.x) * (B.x - A.x) + (p.z - A.z) * (B.z - A.z)) / (L * L)
    if (Math.abs((p.x - A.x) * (B.z - A.z) - (p.z - A.z) * (B.x - A.x)) / L > 0.05 || Math.abs(A.y + (B.y - A.y) * t - p.y) > 0.06) return false
  }
  return true
}

/** 隧道里的路网节点取的是山体高程：改用 manifest.tunnels 的路面纵断面（洞口连线插值）。 */
function tunnelHeights(manifest) {
  const list = (manifest.tunnels ?? []).filter(t => t.length > 60).map(t => ({ a: t.portals[0], b: t.portals.at(-1), half: t.halfWidth }))
  return pts => {
    for (const p of pts) for (const t of list) {
      const dx = t.b[0] - t.a[0], dz = t.b[2] - t.a[2], L2 = dx * dx + dz * dz
      const u = ((p.x - t.a[0]) * dx + (p.z - t.a[2]) * dz) / L2
      if (p.graded || u < 0 || u > 1 || Math.abs((p.x - t.a[0]) * dz - (p.z - t.a[2]) * dx) / Math.sqrt(L2) > t.half + 3) continue
      p.y = t.a[1] + (t.b[1] - t.a[1]) * u
      break
    }
  }
}

/** 每条线经过的 100 m 格子（同一格同一条线只算一次，往返两个方向各算一次）。 */
function cellsOf(route) {
  const cells = new Map()
  const p = route.points
  for (let i = 0; i < p.length; i += 3) {
    const j = (i + 3) % p.length, n = Math.max(1, Math.ceil(Math.hypot(p[j] - p[i], p[j + 2] - p[i + 2]) / 25))
    for (let k = 0; k < n; k++) {
      const x = p[i] + ((p[j] - p[i]) * k) / n, z = p[i + 2] + ((p[j + 2] - p[i + 2]) * k) / n
      const dx = p[j] - p[i], dz = p[j + 2] - p[i + 2]
      const key = `${Math.floor(x / 100)},${Math.floor(z / 100)},${Math.abs(dx) > Math.abs(dz) ? (dx > 0 ? 'e' : 'w') : dz > 0 ? 's' : 'n'}`
      cells.set(key, true)
    }
  }
  return [...cells.keys()].map(k => k.split(',').slice(0, 2).join(','))
}

function sizeFleet(routes) {
  const cells = routes.map(cellsOf)
  const total = routes.reduce((n, r) => n + r.totalLength, 0)
  let headway = total / SCHEDULE_SPEED_MS / FLEET_BUDGET
  const count = r => Math.max(MIN_BUSES, Math.round(r.totalLength / SCHEDULE_SPEED_MS / Math.min(MAX_HEADWAY_SEC, headway)))
  let worst
  for (let pass = 0; pass < 40; pass++) {
    const load = new Map()
    routes.forEach((r, i) => {
      const perCell = (count(r) / r.totalLength) * 100 // buses in 100 m of this line
      for (const c of cells[i]) load.set(c, (load.get(c) ?? 0) + perCell)
    })
    worst = [...load.entries()].sort((a, b) => b[1] - a[1])[0]
    if (worst[1] * 10 <= MAX_PER_KM) break
    headway *= 1.05
  }
  for (const r of routes) {
    r.busCount = count(r) * FREQUENCY_FACTOR
    r.headwaySec = Math.round(r.totalLength / SCHEDULE_SPEED_MS / r.busCount)
  }
  const [x, z] = worst[0].split(',').map(v => v * 100)
  console.log(`[bake] 车队 ${routes.reduce((n, r) => n + r.busCount, 0)} 辆，基准发车间隔 ${(Math.min(MAX_HEADWAY_SEC, headway) / 60).toFixed(1)} 分钟；最挤路段 (${x},${z}) 每公里 ${(worst[1] * 10).toFixed(2)} 辆`)
}

function main() {
  const world = process.argv[2]
  if (!world) throw new Error('usage: bake-bus-routes.mjs <world dir>')
  const manifest = JSON.parse(fs.readFileSync(path.join(world, 'manifest.json'), 'utf8'))
  const source = JSON.parse(fs.readFileSync(path.join(SOURCE_DIR, 'source.json'), 'utf8'))
  const resolved = new Map(JSON.parse(fs.readFileSync(path.join(SOURCE_DIR, 'resolved.json'), 'utf8')).map(r => [r.id, r.stops]))
  const { stops, extraKeys } = loadStops()
  const graph = buildRightmostMotorGraph(loadGraph(world), (x, z) => inRegion(manifest, x, z))
  const search = routeSearch(graph, { uturn: 2000 })
  const tunnels = tunnelHeights(manifest)
  const routes = source.routes.map(r => bakeRoute({ ...r, stops: resolved.get(r.id) }, stops, extraKeys, graph, search, tunnels))
  sizeFleet(routes)
  const json = JSON.stringify({ version: 2, generatedBy: 'scripts/bake-bus-routes.mjs', routes })
  fs.writeFileSync(OUT_PATH, json + '\n', 'utf8')
  console.log(`[bake] ${routes.length} 条线 ${routes.reduce((n, r) => n + r.busCount, 0)} 辆车 ${new Set(routes.flatMap(r => r.stops.map(s => s.stopId))).size} 个站牌 ${(Buffer.byteLength(json) / 1024).toFixed(1)} KB`)
}

main()
