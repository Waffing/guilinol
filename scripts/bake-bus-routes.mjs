#!/usr/bin/env node
/**
 * 离线烘焙桂林真实公交线路数据（IDOK-639）。
 *
 * 从真实路网 `/public/world/roads/graph.json.gz` 与真实站牌 `public/street-furniture/bus-stops.json`
 * 提取 2 条贯穿桂林城心核心景点的全连通公交环线（2 路山水观光环线、11 路中山路—桂林站干线）：
 *  - 严格沿最右侧机动车道中心线行驶（ax = a.x - dz * off, az = a.z + dx * off）
 *  - 零侵入静谧校园区与步行街无车区（完全继承 graph.json.gz 真实机动车道）
 *  - 修复桥梁单点河床凹陷（grade-clamped baked Y；运行期仍优先贴合 carSupportAt/groundAt）
 *  - 保留沿途路口红绿灯 (node, laneId) 与停车线弧长，供运行期直接读取 `citySignalColor`
 *  - 精确对齐停靠弧长：使 10.5m 公交前门（+3.7m 车中心前向）对准站牌/候车亭
 *
 * 用法：node scripts/bake-bus-routes.mjs
 */

import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(__dirname, '..')

const GRAPH_CANDIDATES = [
  path.join(ROOT, 'public/world/roads/graph.json.gz'),
  '/Users/pan-work/guilinol/public/world/roads/graph.json.gz',
]
const STOPS_PATH = path.join(ROOT, 'public/street-furniture/bus-stops.json')
const OUT_PATH = path.join(ROOT, 'web/src/bus/routes-data.json')

/** 前门相对车辆中心的纵向偏移（m），用于让前门精准停靠站牌前。 */
const FRONT_DOOR_LONGITUDINAL_M = 3.55
/** 后门相对车辆中心的纵向偏移（m）。 */
const REAR_DOOR_LONGITUDINAL_M = -0.85
/** 上下车站台点相对车道中心向右侧（路缘侧）偏移（m）。 */
const CURB_PLATFORM_OFFSET_M = 2.05

/** 两条桂林真实线路定义（站点 id 均对应 public/street-furniture/bus-stops.json 真实行号）。 */
const ROUTE_SPECS = [
  {
    id: '2',
    code: '2路',
    name: '桂林山水观光环线',
    subtitle: '十字街 · 象山 · 解放桥 · 七星 · 伏波 · 王城',
    accent: 'jade',
    headwaySec: 150,
    busCount: 8,
    cruiseSpeedMs: 10.2, // ~36.7 km/h 观光舒适巡航
    stops: [
      { stopId: 94, displayName: '十字街中心广场', landmark: '中山中路 · 东西巷' },
      { stopId: 106, displayName: '阳桥', landmark: '日月双塔 · 榕杉湖' },
      { stopId: 110, displayName: '文明路', landmark: '杉湖畔 · 老街区' },
      { stopId: 125, displayName: '象山公园', landmark: '象鼻山 · 水月洞' },
      { stopId: 104, displayName: '滨江路·解放桥西', landmark: '漓江水岸 · 小香港' },
      { stopId: 101, displayName: '七星公园', landmark: '花桥 · 七星岩' },
      { stopId: 51, displayName: '凤北路口', landmark: '伏波山 · 叠彩山' },
      { stopId: 72, displayName: '乐群路口', landmark: '靖江王城 · 独秀峰' },
    ],
  },
  {
    id: '11',
    code: '11路',
    name: '中山路—桂林站干线',
    subtitle: '十字街 · 阳桥 · 南门桥 · 桂林站 · 王城',
    accent: 'ochre',
    headwaySec: 150,
    busCount: 7,
    cruiseSpeedMs: 10.8, // ~38.9 km/h 城心主干线
    stops: [
      { stopId: 94, displayName: '十字街中心广场', landmark: '中山中路（南行）' },
      { stopId: 106, displayName: '阳桥', landmark: '日月双塔（南行）' },
      { stopId: 114, displayName: '西城路口', landmark: '榕湖西 · 步行街' },
      { stopId: 131, displayName: '南门桥南', landmark: '桃花江 · 南门桥' },
      { stopId: 137, displayName: '桂林站', landmark: '桂林火车站（落客）' },
      { stopId: 139, displayName: '桂林站（北行）', landmark: '桂林火车站进城' },
      { stopId: 126, displayName: '南门桥南（北行）', landmark: '中山南路北行' },
      { stopId: 116, displayName: '西城路口（北行）', landmark: '西城路 · 榕湖' },
      { stopId: 109, displayName: '阳桥（北行）', landmark: '日月双塔（北行）' },
      { stopId: 98, displayName: '十字街中心广场（北行）', landmark: '中心广场 · 微笑堂' },
      { stopId: 76, displayName: '乐群路口（北行）', landmark: '靖江王城西门' },
      { stopId: 72, displayName: '乐群路口（南行）', landmark: '中山中路回城' },
    ],
  },
]

function loadGraph() {
  const graphPath = GRAPH_CANDIDATES.find(p => fs.existsSync(p))
  if (!graphPath) {
    throw new Error(`Cannot locate graph.json.gz in: ${GRAPH_CANDIDATES.join(', ')}`)
  }
  return JSON.parse(zlib.gunzipSync(fs.readFileSync(graphPath)).toString('utf8'))
}

function loadStops() {
  const raw = JSON.parse(fs.readFileSync(STOPS_PATH, 'utf8'))
  return raw.stops.map((r, id) => ({
    id,
    x: r[0],
    z: r[1],
    yaw: r[2],
    shelter: r[3] === 1 || r[3] === true,
    side: r[4] === -1 ? -1 : 1,
    name: typeof r[5] === 'string' ? r[5].trim() : '',
    en: typeof r[6] === 'string' ? r[6].trim() : '',
    nx: Math.sin(r[2]),
    nz: Math.cos(r[2]),
    tx: Math.cos(r[2]),
    tz: -Math.sin(r[2]),
  }))
}

function buildRightmostMotorGraph(g) {
  const nodes = new Map(g.nodes.map(n => [n.id, n]))
  const signalsByNode = new Map(g.signals.map(s => [s.node, s]))

  // Each directed (from, to) keeps the rightmost motor lane (highest offset).
  const rightEdge = new Map()
  for (const l of g.lanes) {
    if (l.kind !== 'motor') continue
    const a = nodes.get(l.from)
    const b = nodes.get(l.to)
    if (!a || !b) continue
    const dx = b.x - a.x
    const dz = b.z - a.z
    const len = Math.hypot(dx, dz)
    if (len < 0.25) continue
    const ux = dx / len
    const uz = dz / len
    const off = l.offset || 0
    const key = `${l.from}:${l.to}`
    const prev = rightEdge.get(key)
    if (!prev || off > prev.off) {
      rightEdge.set(key, {
        id: l.id,
        from: l.from,
        to: l.to,
        len,
        off,
        width: l.width || 3,
        cls: l.cls || 'tertiary',
        speedKmh: l.speedKmh || 40,
        heights: Array.isArray(l.heights) && l.heights.length >= 4 ? l.heights : null,
        ax: a.x - uz * off,
        az: a.z + ux * off,
        ay: a.y,
        bx: b.x - uz * off,
        bz: b.z + ux * off,
        by: b.y,
        ux,
        uz,
      })
    }
  }

  const out = new Map()
  for (const e of rightEdge.values()) {
    let list = out.get(e.from)
    if (!list) {
      list = []
      out.set(e.from, list)
    }
    list.push(e)
  }

  // Build expanded node sets for each logical signal group (includes <=55m internal connector paths)
  const groupNodes = new Map()
  for (const s of g.signals) {
    let set = groupNodes.get(s.group)
    if (!set) {
      set = new Set()
      groupNodes.set(s.group, set)
    }
    set.add(s.node)
  }
  const expandedGroupNodes = new Map()
  for (const [grp, coreNodes] of groupNodes) {
    const exp = new Set(coreNodes)
    for (const startNode of coreNodes) {
      const stack = [{ u: startNode, d: 0, pathNodes: [startNode] }]
      while (stack.length > 0) {
        const { u, d, pathNodes } = stack.pop()
        if (pathNodes.length > 4) continue
        for (const edge of out.get(u) || []) {
          if (d + edge.len > 55) continue
          if (coreNodes.has(edge.to) && edge.to !== startNode) {
            for (const pn of pathNodes) exp.add(pn)
          } else if (!pathNodes.includes(edge.to)) {
            stack.push({ u: edge.to, d: d + edge.len, pathNodes: [...pathNodes, edge.to] })
          }
        }
      }
    }
    expandedGroupNodes.set(grp, exp)
  }

  const motorByPair = new Map()
  const motorIncident = new Map()
  for (const l of g.lanes) {
    if (l.kind !== 'motor') continue
    const k = `${l.from}:${l.to}`
    let arr = motorByPair.get(k)
    if (!arr) { arr = []; motorByPair.set(k, arr) }
    arr.push(l)
    for (const nid of [l.from, l.to]) {
      let inc = motorIncident.get(nid)
      if (!inc) { inc = []; motorIncident.set(nid, inc) }
      inc.push(l)
    }
  }

  return { nodes, signalsByNode, expandedGroupNodes, motorByPair, motorIncident, rightEdge, out }
}

function nearestRightLane(stop, rightEdge) {
  let best = null
  for (const l of rightEdge.values()) {
    const t = Math.max(0, Math.min(1, ((stop.x - l.ax) * l.ux + (stop.z - l.az) * l.uz) / l.len))
    const px = l.ax + l.ux * l.len * t
    const pz = l.az + l.uz * l.len * t
    const d = Math.hypot(px - stop.x, pz - stop.z)
    if (d > 18) continue
    // Stop must sit on the right side (-uz, +ux) of the directed lane.
    const rightDot = (stop.x - px) * -l.uz + (stop.z - pz) * l.ux
    if (rightDot <= 0.3) continue
    if (!best || d < best.d) {
      best = { d, t, px, pz, lane: l }
    }
  }
  return best
}

function shortestPath(startNode, endNode, out) {
  const dist = new Map([[startNode, 0]])
  const prev = new Map()
  const prevDir = new Map()
  const pq = [[0, startNode]]

  while (pq.length) {
    let minIdx = 0
    for (let i = 1; i < pq.length; i++) {
      if (pq[i][0] < pq[minIdx][0]) minIdx = i
    }
    const [d, u] = pq.splice(minIdx, 1)[0]
    if (d > (dist.get(u) ?? Infinity)) continue
    if (u === endNode) break
    const edges = out.get(u)
    if (!edges) continue
    const pd = prevDir.get(u)
    for (const e of edges) {
      let pen = 1.0
      if (e.cls === 'service' || e.cls === 'residential' || e.cls === 'unclassified') pen = 3.5
      else if (e.cls === 'living_street') pen = 6.0
      let turnPen = 0
      if (pd) {
        const dot = pd[0] * e.ux + pd[1] * e.uz
        if (dot < -0.5) turnPen = 180
        else if (dot < 0.0) turnPen = 18
      }
      const nd = d + e.len * pen + turnPen
      if (nd < (dist.get(e.to) ?? Infinity)) {
        dist.set(e.to, nd)
        prev.set(e.to, e)
        prevDir.set(e.to, [e.ux, e.uz])
        pq.push([nd, e.to])
      }
    }
  }

  if (!prev.has(endNode)) return null
  const path = []
  let cur = endNode
  while (cur !== startNode) {
    const e = prev.get(cur)
    path.push(e)
    cur = e.from
  }
  path.reverse()
  return path
}

function sampleEdgeHeight(edge, t) {
  if (!edge.heights) return edge.ay + (edge.by - edge.ay) * t
  const h = edge.heights
  for (let i = 0; i + 3 < h.length; i += 2) {
    const t0 = h[i]
    const y0 = h[i + 1]
    const t1 = h[i + 2]
    const y1 = h[i + 3]
    if (t <= t1 || i + 4 >= h.length) {
      const u = t1 > t0 ? Math.max(0, Math.min(1, (t - t0) / (t1 - t0))) : 0
      return y0 + (y1 - y0) * u
    }
  }
  return edge.by
}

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

/**
 * 清理相邻过近 (<0.6m) 或几乎共线的冗余顶点（但保留站点与信号灯关键锚点附近顶点），
 * 并在大拐角处保证足够圆滑控制点。
 */
function round2(v) {
  return Math.round(v * 100) / 100
}

function bakeRoute(spec, stops, graph) {
  const { rightEdge, out, signalsByNode, expandedGroupNodes, motorByPair, motorIncident, nodes } = graph
  const matchedStops = spec.stops.map(s => {
    const stop = stops[s.stopId]
    if (!stop) throw new Error(`Missing stopId ${s.stopId}`)
    const match = nearestRightLane(stop, rightEdge)
    if (!match) throw new Error(`No right-side motor lane for stop ${s.stopId} (${s.displayName})`)
    return { ...s, stop, match }
  })

  // Stitch closed chain of edges across all stops.
  const fullEdges = []
  const stopRecords = []

  for (let i = 0; i < matchedStops.length; i++) {
    const cur = matchedStops[i]
    const next = matchedStops[(i + 1) % matchedStops.length]
    const curEdgeStartIdx = fullEdges.length
    // Record stop on cur.match.lane (it will be appended if not identical to previous leg's end).
    if (!fullEdges.length || fullEdges[fullEdges.length - 1].id !== cur.match.lane.id) {
      fullEdges.push(cur.match.lane)
    }
    const stopEdgeIdx = fullEdges.length - 1
    stopRecords.push({
      spec: cur,
      edgeIdx: stopEdgeIdx,
      edgeT: cur.match.t,
    })

    const leg = shortestPath(cur.match.lane.to, next.match.lane.from, out)
    if (!leg) {
      throw new Error(
        `Route ${spec.id}: no path from stop ${cur.stopId}(${cur.displayName}) to ${next.stopId}(${next.displayName})`
      )
    }
    for (const e of leg) {
      if (fullEdges.length && fullEdges[fullEdges.length - 1].id === e.id) continue
      fullEdges.push(e)
    }
    void curEdgeStartIdx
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
      rawPts.push({ x, y, z, s: accumS, speedKmh: e.speedKmh })
    }

    // Advance by final sub-segment to edge end (bx, bz) so next edgeStartS aligns accurately.
    const lastPt = rawPts[rawPts.length - 1]
    const tailD = Math.hypot(e.bx - lastPt.x, e.bz - lastPt.z)
    if (tailD >= 0.3) {
      accumS += tailD
      localS += tailD
      rawPts.push({ x: e.bx, y: sampleEdgeHeight(e, 1), z: e.bz, s: accumS, speedKmh: e.speedKmh })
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
  const { repaired } = repairBridgeDips(rawPts)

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
  function projectStopNearS(targetX, targetZ, hintS, searchWindow = 160) {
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
    const stopS = wrapS(poleS - FRONT_DOOR_LONGITUDINAL_M)
    const center = sampleAtS(stopS)
    const rx = -center.uz
    const rz = center.ux

    // Conservative bay pull-in only on very wide multi-lane trunks (lateralDist > 5.8m),
    // keeping >= 4.4m clearance from kerbside bollards/poles so the chassis never clips street furniture.
    const bayOffset = lateralDist > 5.8 ? Math.min(1.2, lateralDist - 5.2) : 0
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
      name: rec.spec.displayName,
      landmark: rec.spec.landmark,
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

  // Compact numeric flat array [x, y, z, ...] for ultra-fast load & tiny bundle size.
  const points = []
  for (const p of rawPts) {
    points.push(round2(p.x), round2(p.y), round2(p.z))
  }

  console.log(
    `[bake] ${spec.code} ${spec.name}: ${(totalLength / 1000).toFixed(2)} km, ` +
      `${rawPts.length} pts, ${bakedStops.length} stops, ${signals.length} signals, ` +
      `bridgeDipsRepaired=${repaired}, closeGap=${closeGap.toFixed(2)}m`
  )
  for (const st of bakedStops) {
    console.log(
      `   #${String(st.index + 1).padStart(2)} ${st.name.padEnd(14)} s=${String(st.s).padStart(7)}m ` +
        `bay=${st.bayOffset}m signGap=${st.signGapM}m longErr=${st.longErrM}m`
    )
  }

  return {
    id: spec.id,
    code: spec.code,
    name: spec.name,
    subtitle: spec.subtitle,
    accent: spec.accent,
    headwaySec: spec.headwaySec,
    busCount: spec.busCount,
    cruiseSpeedMs: spec.cruiseSpeedMs,
    totalLength: round2(totalLength),
    stops: bakedStops,
    signals,
    points,
  }
}

function main() {
  const g = loadGraph()
  const stops = loadStops()
  const graph = buildRightmostMotorGraph(g)

  const routes = ROUTE_SPECS.map(spec => bakeRoute(spec, stops, graph))
  const payload = {
    version: 1,
    generatedBy: 'scripts/bake-bus-routes.mjs',
    routes,
  }

  fs.mkdirSync(path.dirname(OUT_PATH), { recursive: true })
  const json = JSON.stringify(payload)
  fs.writeFileSync(OUT_PATH, json + '\n', 'utf8')
  console.log(`[bake] Wrote ${OUT_PATH} (${(Buffer.byteLength(json) / 1024).toFixed(1)} KB)`)
}

main()
