/** 公交线路离线工具共用的路网读取与寻路（IDOK-639 / IDOK-811）。 */
import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'

export const STOPS_PATH = 'public/street-furniture/bus-stops.json'

/**
 * 解放东路由西向东在正阳步行街路口断开：路网按无车区裁掉了 6328394558 → 1364086550 → 2642187932 两段
 * （OSM way/259020569 是连续的，路面也在，见 web/src/game/jiefang-junction.json）。公交离线寻路按 OSM 补回。
 */
/** 世界里没有开挖的山体隧道（manifest.tunnels 无此洞，山是实心的）：路网有车道，公交不能走。 */
const UNBUILT_TUNNELS = /^(蜈蚣山隧道|犁头山隧道)$/
const MISSING = [{ after: 6328394558, via: { id: 1364086550, x: -611.2, z: -94.6, y: 151.6 }, before: 2642187932 }]

export function loadGraph(world = 'public/world') {
  const g = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(world, 'roads/graph.json.gz'))).toString('utf8'))
  for (const { after, via, before } of MISSING) {
    if (g.lanes.some(l => l.from === after && l.kind === 'motor')) continue
    const like = g.lanes.filter(l => l.to === after && l.kind === 'motor').sort((a, b) => b.offset - a.offset)[0]
    if (!like || !g.nodes.some(n => n.id === before)) continue
    g.nodes.push(via)
    g.lanes.push(
      { ...like, id: -after, from: after, to: via.id, heights: undefined },
      { ...like, id: -before, from: via.id, to: before, heights: undefined },
    )
  }
  g.lanes = g.lanes.filter(l => !UNBUILT_TUNNELS.test(l.street ?? ''))
  return g
}

/** `base` = 来自 OSM 的行数；后面的行是 pipeline/bus_extra_stops.py 按公交线路补立的站牌。 */
export function loadStops() {
  const raw = JSON.parse(fs.readFileSync(STOPS_PATH, 'utf8'))
  const stops = raw.stops.map((r, id) => ({ id, x: r[0], z: r[1], yaw: r[2], shelter: r[3] === 1, name: (r[5] ?? '').trim(), en: (r[6] ?? '').trim() }))
  return { stops, base: raw.osmRows ?? stops.length, extraKeys: raw.extraKeys ?? [] }
}

export function buildRightmostMotorGraph(g, inside = () => true) {
  const nodes = new Map(g.nodes.map(n => [n.id, n]))
  const signalsByNode = new Map(g.signals.map(s => [s.node, s]))

  // Each directed (from, to) keeps the rightmost motor lane (highest offset).
  const rightEdge = new Map()
  for (const l of g.lanes) {
    if (l.kind !== 'motor') continue
    const a = nodes.get(l.from)
    const b = nodes.get(l.to)
    if (!a || !b || !inside(a.x, a.z) || !inside(b.x, b.z)) continue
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

export function nearestRightLane(stop, rightEdge) {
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

export function sampleEdgeHeight(edge, t) {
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

/** 站牌右侧 18 m 内的所有车道（不只最近一条）：辅路、小区路离站牌更近时，公交仍可停主路。 */
export function rightLanes(stop, rightEdge) {
  const list = []
  for (const l of rightEdge.values()) {
    if (Math.abs(l.ax - stop.x) > l.len + 20 || Math.abs(l.az - stop.z) > l.len + 20) continue
    const t = ((stop.x - l.ax) * l.ux + (stop.z - l.az) * l.uz) / l.len
    if (t < -0.02 || t > 1.02) continue
    const c = Math.max(0.001, Math.min(0.999, t)), px = l.ax + l.ux * l.len * c, pz = l.az + l.uz * l.len * c
    const d = Math.hypot(px - stop.x, pz - stop.z)
    if (d <= 18 && (stop.x - px) * -l.uz + (stop.z - pz) * l.ux > 0.3) list.push({ lane: l, t: c, px, pz, d })
  }
  return list
}

class Heap {
  constructor() { this.a = [] }
  get size() { return this.a.length }
  push(v) { const a = this.a; let i = a.push(v) - 1; while (i) { const p = (i - 1) >> 1; if (a[p][0] <= a[i][0]) break; [a[p], a[i]] = [a[i], a[p]]; i = p } }
  pop() {
    const a = this.a, top = a[0], last = a.pop()
    if (a.length) { a[0] = last; let i = 0; for (;;) { let c = 2 * i + 1; if (c >= a.length) break; if (c + 1 < a.length && a[c + 1][0] < a[c][0]) c++; if (a[i][0] <= a[c][0]) break; [a[c], a[i]] = [a[i], a[c]]; i = c } }
    return top
  }
}

const isUturn = (p, e) => p.ux * e.ux + p.uz * e.uz < -0.85

/** 以车道为状态的 Dijkstra：能按“从哪条车道来”罚掉头，公交宁可绕街区也不在路中间原地调头。 */
export function routeSearch(graph, { uturn = 900, sharp = 60 } = {}) {
  const { out } = graph
  const slow = { service: 6, residential: 5, unclassified: 3, living_street: 8 }
  const cache = new Map()
  function tree(lane) {
    let t = cache.get(lane.id)
    if (!t) {
      // each tree holds a whole-city search: keep memory bounded
      if (cache.size >= 1500) cache.clear()
      t = { dist: new Map([[lane, 0]]), prev: new Map(), done: new Set(), q: new Heap() }; t.q.push([0, lane]); cache.set(lane.id, t) }
    return t
  }
  /** dist = 从 lane 的终点走到目标车道的终点。 */
  function settle(lane, target, max) {
    const t = tree(lane)
    while (!t.done.has(target) && t.q.size) {
      if (t.q.a[0][0] > max) break
      const [d, e] = t.q.pop()
      if (t.done.has(e)) continue
      t.done.add(e)
      for (const f of out.get(e.to) ?? []) {
        const dot = e.ux * f.ux + e.uz * f.uz
        const nd = d + f.len * (slow[f.cls] ?? 1) + (isUturn(e, f) ? uturn : dot < 0 ? sharp : 0)
        if (nd < (t.dist.get(f) ?? Infinity)) { t.dist.set(f, nd); t.prev.set(f, e); t.q.push([nd, f]) }
      }
    }
    return t.done.has(target) ? t : null
  }
  const ahead = (a, b) => a.lane === b.lane && b.t > a.t + 1e-6
  return {
    distances(a, targets, max) {
      return targets.map(b => {
        if (ahead(a, b)) return (b.t - a.t) * a.lane.len
        if (a.lane === b.lane) return Infinity
        const t = settle(a.lane, b.lane, max)
        return t ? (1 - a.t) * a.lane.len + t.dist.get(b.lane) - (1 - b.t) * b.lane.len * (slow[b.lane.cls] ?? 1) : Infinity
      })
    },
    /** edges 含首尾两条车道。 */
    path(a, b) {
      if (ahead(a, b)) return { edges: [a.lane], length: (b.t - a.t) * a.lane.len, uturns: 0 }
      const t = settle(a.lane, b.lane, Infinity)
      if (!t) return null
      const edges = [b.lane]
      while (edges[0] !== a.lane) edges.unshift(t.prev.get(edges[0]))
      let length = (1 - a.t) * a.lane.len + b.t * b.lane.len, uturns = 0
      const at = []
      for (let i = 1; i < edges.length; i++) { if (i < edges.length - 1) length += edges[i].len; if (isUturn(edges[i - 1], edges[i])) { uturns++; at.push(`${edges[i].ax | 0},${edges[i].az | 0}`) } }
      return { edges, length, uturns, at }
    },
    pointOnLeg(leg, a, b, f) {
      const want = leg.length * f
      let s0 = -a.t * a.lane.len, best = null
      for (const e of leg.edges) {
        const m = Math.min(12, e.len * 0.4), s = Math.max(m, Math.min(e.len - m, want - s0))
        const miss = Math.abs(s0 + s - want) + (e.len < 20 ? 500 : 0)
        if (!best || miss < best.miss) best = { miss, lane: e, t: s / e.len, px: e.ax + e.ux * s, pz: e.az + e.uz * s }
        s0 += e.len
      }
      return best
    },
  }
}
