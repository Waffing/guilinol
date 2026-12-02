// IDOK-731: how NPC vehicles turn at real junctions (十字街, 解放桥), headless, on the baked road graph and surfaces.
// Counts heading jumps per tick, vehicles drawn over pavement/verge, and quiet-zone entries; prints one JSON line.
// Run from a tree with public/world installed: node --import tsx scripts/verify-corner-turns.mjs [seconds]
import {readFile} from 'node:fs/promises'
import {existsSync} from 'node:fs'
import {gunzipSync} from 'node:zlib'
import {Traffic} from '../web/src/traffic/sim.ts'
import {isPointInQuietZone} from '../web/src/game/quiet-zones.ts'

const seconds = Number(process.argv[2] ?? 90)
const SITES = [
  {name: 'shizijie', cell: '-2_-1', camera: {x: -879.75, y: 151.3, z: -169.63}},
  {name: 'jiefang', cell: '-1_0', camera: {x: -168, y: 155, z: 40}},
]

function decodeStreets(buf) {
  const data = gunzipSync(buf)
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength)
  const vertices = view.getUint32(4, true), indices = view.getUint32(8, true), length = view.getUint32(12, true)
  const offset = 24 + 4 * (256 / 4 + 1) ** 2 + 9 * vertices + 4 * indices
  return JSON.parse(data.subarray(offset, offset + length).toString('utf8'))[1]
}
const inRing = (px, pz, ring) => {
  let inside = false
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, zi] = ring[i], [xj, zj] = ring[j]
    if ((zi > pz) !== (zj > pz) && px < ((xj - xi) * (pz - zi)) / (zj - zi) + xi) inside = !inside
  }
  return inside
}
async function surfaces(cell) {
  const [cx, cz] = cell.split('_').map(Number)
  const polys = []
  // A 512 m graph cell spans 2×2 tiles of 256 m; take one more ring of tiles for lanes that run over the edge.
  for (let tx = cx * 2 - 1; tx <= cx * 2 + 2; tx++) for (let tz = cz * 2 - 1; tz <= cz * 2 + 2; tz++) {
    const file = `public/world/${tx + 105}_${tz + 39}.glc`
    if (!existsSync(file)) continue
    const ox = tx * 256, oz = tz * 256
    for (const [kind, ...rings] of decodeStreets(await readFile(file))[0] ?? []) {
      if (kind === 2 || !(rings[0]?.length >= 3)) continue
      const outer = rings[0].map(([x, z]) => [ox + x / 100, oz + z / 100])
      const xs = outer.map(p => p[0]), zs = outer.map(p => p[1])
      polys.push({kind, outer, holes: rings.slice(1).map(r => r.map(([x, z]) => [ox + x / 100, oz + z / 100])),
        minX: Math.min(...xs), maxX: Math.max(...xs), minZ: Math.min(...zs), maxZ: Math.max(...zs)})
    }
  }
  return (x, z) => {
    const kinds = []
    for (const p of polys) {
      if (x < p.minX || x > p.maxX || z < p.minZ || z > p.maxZ || !inRing(x, z, p.outer) || p.holes.some(h => inRing(x, z, h))) continue
      if (!kinds.includes(p.kind)) kinds.push(p.kind)
    }
    return kinds.length ? kinds : undefined
  }
}
const offRoad = kinds => !!kinds && (kinds.includes(1) || kinds.includes(4) || kinds.includes(6)) && !kinds.includes(0) && !kinds.includes(5)
const turn = (a, b) => Math.atan2(Math.sin(b - a), Math.cos(b - a))

const report = {}
for (const site of SITES) {
  const surfaceAt = await surfaces(site.cell)
  const graph = JSON.parse(gunzipSync(await readFile(`public/world/roads/${site.cell}.json.gz`)).toString('utf8'))
  let seed = 731
  const sim = new Traffic(graph, () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32), 160, undefined, surfaceAt)
  const last = new Map()
  const stats = {vehicleTicks: 0, moving: 0, pivots20: 0, pivots10: 0, maxStep: 0, maxRate: 0, newOffRoad: 0, quiet: 0, curved: 0, transitions: 0, maxLean: 0}
  for (let tick = 0; tick < seconds * 20; tick++) {
    sim.step(.05, site.camera, undefined, () => true)
    for (const actor of sim.actors) {
      if (actor.kind === 'person' || actor.leaving || actor.scale < .99) continue
      if (Math.hypot(actor.x - site.camera.x, actor.z - site.camera.z) > 160) continue
      stats.vehicleTicks++
      if (actor.cornerKappa !== undefined) stats.curved++
      stats.maxLean = Math.max(stats.maxLean, Math.abs(actor.lean ?? 0))
      if (isPointInQuietZone(actor.x, actor.z)) stats.quiet++
      const prev = last.get(actor)
      last.set(actor, {x: actor.x, z: actor.z, yaw: actor.yaw, track: actor.track, off: offRoad(surfaceAt(actor.x, actor.z))})
      if (!prev) continue
      const moved = Math.hypot(actor.x - prev.x, actor.z - prev.z)
      if (moved > 3 || moved < .02) continue
      stats.moving++
      if (prev.track !== actor.track) stats.transitions++
      const step = Math.abs(turn(prev.yaw, actor.yaw))
      stats.maxStep = Math.max(stats.maxStep, step)
      // Heading change per metre travelled: a pivot is a big change over a short move.
      stats.maxRate = Math.max(stats.maxRate, step / moved)
      if (step > .35) stats.pivots20++
      if (step > .175) stats.pivots10++
      // Drawn over pavement / verge where the previous tick was on road (lanes that already run there are not counted).
      if (!prev.off && offRoad(surfaceAt(actor.x, actor.z))) stats.newOffRoad++
    }
  }
  stats.maxStep = +stats.maxStep.toFixed(3)
  stats.maxRate = +stats.maxRate.toFixed(3)
  stats.maxLean = +stats.maxLean.toFixed(3)
  report[site.name] = stats
}
console.log(JSON.stringify(report))
