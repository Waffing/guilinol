#!/usr/bin/env node
/**
 * 把真实公交站序落到路网上（IDOK-811）：为每条线、每个方向的每一站选定站牌（已有的 OSM 站牌，或要新立的站牌），
 * 写出 pipeline/bus-routes/resolved.json（每线一串站牌引用）和 pipeline/bus-routes/extra-sites.json（要新立的站牌近似位置）。
 *
 * 用法：node --import tsx scripts/resolve-bus-routes.mjs <完整世界目录>
 * 之后：pipeline/bus_extra_stops.py → scripts/bake-bus-routes.mjs，见 docs/bus-routes.md。
 *
 * 选站是一条动态规划：相邻两站的实际行车距离 + 新立站牌的代价最小；车只能停在行车方向右侧的站牌。
 */
import fs from 'node:fs'
import path from 'node:path'
import { loadGraph, buildRightmostMotorGraph, rightLanes, routeSearch, loadStops } from './lib/bus-graph.mjs'
import { inRegion } from '../lib/play-region.ts'

const world = process.argv[2]
if (!world) throw new Error('usage: resolve-bus-routes.mjs <world dir>')
const DIR = 'pipeline/bus-routes'
const source = JSON.parse(fs.readFileSync(path.join(DIR, 'source.json'), 'utf8'))
const manifest = JSON.parse(fs.readFileSync(path.join(world, 'manifest.json'), 'utf8'))
const graph = buildRightmostMotorGraph(loadGraph(world), (x, z) => inRegion(manifest, x, z))
const search = routeSearch(graph, { uturn: 2000 })
const { stops, base } = loadStops()
const osm = stops.slice(0, base)

const bare = s => s.replace(/[（(].*?[)）]/g, '').trim()
const byName = new Map()
for (const s of osm) if (s.name) byName.set(bare(s.name), [...(byName.get(bare(s.name)) ?? []), s])

const NEW_SITE_COST = 140
const SITE_RADIUS = 110
const edges = [...graph.rightEdge.values()]
const edgeGrid = new Map()
for (const e of edges) {
  const n = Math.ceil(e.len / 100)
  const keys = new Set()
  for (let i = 0; i <= n; i++) keys.add(`${Math.floor((e.ax + (e.bx - e.ax) * i / n) / 200)},${Math.floor((e.az + (e.bz - e.az) * i / n) / 200)}`)
  for (const k of keys) edgeGrid.set(k, [...(edgeGrid.get(k) ?? []), e])
}
const SLOW = new Set(['service', 'residential', 'living_street', 'unclassified'])

/** 路网上靠近 (x,z) 的右侧车道点，每条车道一个，离路口至少 12 m（能做到的话）。 */
function lanesNear(x, z, radius) {
  const out = []
  const seen = new Set()
  for (let gx = Math.floor((x - radius) / 200); gx <= Math.floor((x + radius) / 200); gx++) for (let gz = Math.floor((z - radius) / 200); gz <= Math.floor((z + radius) / 200); gz++) {
    for (const e of edgeGrid.get(`${gx},${gz}`) ?? []) {
      if (seen.has(e.id)) continue
      seen.add(e.id)
      if (e.len < 20) continue // 立牌时还要前后挪几米，太短的连接段放不下
      const margin = Math.min(12, e.len * 0.4)
      const along = Math.max(margin, Math.min(e.len - margin, (x - e.ax) * e.ux + (z - e.az) * e.uz))
      const px = e.ax + e.ux * along, pz = e.az + e.uz * along
      const d = Math.hypot(px - x, pz - z)
      if (d <= radius) out.push({ lane: e, t: along / e.len, px, pz, d })
    }
  }
  return out.sort((a, b) => a.d - b.d).slice(0, 24)
}

const extra = []
/** 同一站名附近、同一行车方向上已经要立的站牌直接共用。 */
function siteFor(name, c) {
  const hit = extra.find(s => bare(s.name) === bare(name) && Math.hypot(s.x - c.px, s.z - c.pz) < 60 && s.ux * c.lane.ux + s.uz * c.lane.uz > 0.7)
  if (hit) return hit
  const site = { key: `n${extra.length}`, name, x: c.px, z: c.pz, ux: c.lane.ux, uz: c.lane.uz, off: c.lane.width / 2 }
  extra.push(site)
  return site
}

function candidates(route, name) {
  if (source.anchors[name] === null) return null
  const anchor = route.anchors[name] ?? route.anchors[bare(name)] ?? source.anchors[name] ?? source.anchors[bare(name)]
  const rows = anchor?.stops ? anchor.stops.map(i => osm[i]) : anchor ? [] : byName.get(bare(name)) ?? []
  if (!rows.length && !anchor) return null
  const list = []
  for (const s of rows) {
    for (const m of rightLanes(s, graph.rightEdge)) list.push({ ref: s.id, name, ...m, cost: m.d * 2 + (SLOW.has(m.lane.cls) ? 100 : 0) })
  }
  const centres = rows.length ? rows.map(s => [s.x, s.z]) : [anchor.at]
  for (const [x, z] of centres) for (const c of lanesNear(x, z, SITE_RADIUS)) {
    const shared = extra.find(s => bare(s.name) === bare(name) && Math.hypot(s.x - c.px, s.z - c.pz) < 60 && s.ux * c.lane.ux + s.uz * c.lane.uz > 0.7)
    list.push({ name, ...c, cost: (shared ? 0 : NEW_SITE_COST) + c.d * 1.5 + (SLOW.has(c.lane.cls) ? 150 : 0) })
  }
  return list
}

const resolved = []
for (const route of source.routes) {
  const seq = [...route.outbound.map(name => ({ name, dir: 0 })), ...route.inbound.map(name => ({ name, dir: 1 }))]
  // 首末站：同名的终到站和始发站合成一站（车在这里掉头）只在找得到同一站牌时发生，由后面的去重处理。
  const fixed = []
  seq.forEach((s, i) => { const c = candidates(route, s.name); if (c?.length) fixed.push({ ...s, i, c }) })
  const n = fixed.length
  let best = null
  // 闭合环：对第一站的每个候选跑一遍（取代价最小的 6 个）。
  for (const first of [...fixed[0].c].sort((a, b) => a.cost - b.cost).slice(0, 6)) {
    let layer = [{ c: first, total: first.cost, prev: null }]
    for (let k = 1; k <= n; k++) {
      const targets = k === n ? [first] : fixed[k].c
      const next = targets.map(() => null)
      for (const st of layer) {
        const ds = search.distances(st.c, targets, 9000)
        targets.forEach((t, j) => {
          const total = st.total + ds[j] + (k === n ? 0 : t.cost)
          if (Number.isFinite(total) && (!next[j] || total < next[j].total)) next[j] = { c: t, total, prev: st }
        })
      }
      layer = next.filter(Boolean)
      if (!layer.length) { console.log(`  ✗ ${route.code} 断在 ${fixed[k - 1].name} → ${fixed[k % n].name}`); break }
    }
    if (layer.length === 1 && (!best || layer[0].total < best.total)) best = layer[0]
  }
  if (!best) { console.log(`${route.code} 无解`); continue }
  const chain = []
  for (let st = best.prev; st; st = st.prev) chain.unshift(st.c)
  const picked = []
  let synth = 0, inter = 0
  for (let k = 0; k < n; k++) {
    const a = chain[k], b = chain[(k + 1) % n]
    const ref = a.ref ?? siteFor(a.name, a).key
    if (a.ref === undefined) synth++
    picked.push({ name: fixed[k].name, dir: fixed[k].dir, ref, edge: `${a.lane.from}:${a.lane.to}` })
    const gap = seq.slice(fixed[k].i + 1, k + 1 < n ? fixed[k + 1].i : seq.length)
    if (!gap.length) continue
    const leg = search.path(a, b)
    gap.forEach((g, j) => {
      const p = search.pointOnLeg(leg, a, b, (j + 1) / (gap.length + 1))
      picked.push({ name: g.name, dir: g.dir, ref: siteFor(g.name, p).key, edge: `${p.lane.from}:${p.lane.to}`, interpolated: true })
      inter++
    })
  }
  const legs = chain.map((a, k) => search.path(a, chain[(k + 1) % n]))
  const km = legs.reduce((s, l) => s + l.length, 0) / 1000
  const turns = legs.reduce((s, l) => s + l.uturns, 0)
  console.log(`${route.code} ${km.toFixed(1)} km  ${picked.length} 站（新立 ${synth}，其中推定等分另 ${inter}）  原地掉头 ${turns}`)
  chain.forEach((a, k) => { const b = chain[(k + 1) % n], line = Math.hypot(a.px - b.px, a.pz - b.pz); if (legs[k].uturns) console.log(`   掉头 ${fixed[k].name} → ${fixed[(k + 1) % n].name} @ ${legs[k].at}`); if (legs[k].length > line * 1.7 + 350) console.log(`   绕路 ${fixed[k].name} → ${fixed[(k + 1) % n].name}: ${legs[k].length | 0} m / 直线 ${line | 0} m`) })
  // 首末站终到、始发落在同一处时并成一站：车到站即换向，不连停两次。
  const spot = ref => typeof ref === 'number' ? osm[ref] : extra.find(s => s.key === ref)
  for (let k = picked.length - 1; k >= 0 && picked.length > 2; k--) {
    const a = spot(picked[k].ref), b = spot(picked[(k + 1) % picked.length].ref)
    if (Math.hypot(a.x - b.x, a.z - b.z) < 25 && bare(picked[k].name) === bare(picked[(k + 1) % picked.length].name)) picked.splice((k + 1) % picked.length === 0 ? k : k + 1, 1)
  }
  // 线路首尾同名（同一个首末站的上下客两块牌子）：只留始发那块，车在这里换向。
  if (picked.length > 2 && bare(picked.at(-1).name) === bare(picked[0].name)) picked.pop()
  resolved.push({ id: route.id, stops: picked })
}
const r2 = v => Math.round(v * 100) / 100
fs.writeFileSync(path.join(DIR, 'extra-sites.json'), JSON.stringify(extra.map(s => ({ key: s.key, name: s.name, x: r2(s.x), z: r2(s.z), ux: Math.round(s.ux * 1e4) / 1e4, uz: Math.round(s.uz * 1e4) / 1e4 })), null, 1) + '\n')
fs.writeFileSync(path.join(DIR, 'resolved.json'), JSON.stringify(resolved, null, 1) + '\n')
console.log(`新站牌 ${extra.length}`)
