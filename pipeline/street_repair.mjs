// Runs street-worker patches for pipeline/street_repair.py, with the client's own TypeScript (Node >= 22.6,
// no build step), so the baked data is exactly what the worker used to compute.
// argv[2]: stage. stdin: one JSON line per tile `{"tile", "origin": [x, z], "streets": [...]}` (the street lists).
// Every line also carries `baked`, the pack's bakedFixes.
// stdout: one JSON line per tile with the stage's result. Kerb edges are `[x1, z1, x2, z2]` chunk-local cm in
// curbEdgeKeyCm order.
import {createInterface} from 'node:readline'
import {register} from 'node:module'

// The client modules import JSON without attributes and some TypeScript without extensions (Vite/tsx resolve
// both); teach Node the same two things instead of requiring node_modules.
// The 民主路 underpass module imports three.js for Vector3 and Color only; the world build has no node_modules,
// so `three` resolves to a stand-in: a Vector3 that holds x, y, z and a Color that keeps its hex for the worker.
const THREE_SHIM = 'data:text/javascript,' + encodeURIComponent(
  'export class Vector3 { constructor(x = 0, y = 0, z = 0) { this.x = x; this.y = y; this.z = z } }\n' +
  'export class Color { constructor(hex) { this.hex = hex } }\n')
register('data:text/javascript,' + encodeURIComponent(`export async function resolve(specifier, context, next) {
  if (specifier === 'three') return {url: ${JSON.stringify(THREE_SHIM)}, shortCircuit: true}
  let result
  try { result = await next(specifier, context) }
  catch (error) { if (error.code !== 'ERR_MODULE_NOT_FOUND' || /\\.[a-z]+$/.test(specifier)) throw error; result = await next(specifier + '.ts', context) }
  return result.url.endsWith('.json') ? {...result, importAttributes: {type: 'json'}} : result
}`))
const {setBakedFixes} = await import('../web/src/baked-fixes.ts')
const {curbEdgeKeyCm, repairStreetPaths} = await import('../web/src/ground-repair.ts')
const {findCornerPits} = await import('../web/src/corner-pits.ts')
const mouths = await import('../web/src/side-road-mouths.ts')
const pinches = await import('../web/src/verge-pinches.ts')
const osmanthus = await import('../web/src/outer-osmanthus.ts')
const lize = await import('../web/src/lize-median.ts')
const minzu = await import('../web/src/minzu-underpass.ts')

const edge = key => key.split(/[|,]/).map(Number)

const STAGES = {
  // worker-1-ground-repair: input = section 0 as decoded.
  'ground-repair'({origin, streets: [paths]}) {
    const repaired = repairStreetPaths(paths, origin)
    return {paths: repaired.paths.slice(0, paths.length), added: repaired.paths.slice(paths.length),
      flush: repaired.flushPaths, skip: [...repaired.skipCurbEdges].map(edge)}
  },
  // worker-2-corner-pits: input = the repaired paths (sections 0 + 21), as the worker passes them.
  'corner-pits'({streets}) {
    const pits = findCornerPits([...streets[0], ...streets[21] ?? []], streets[11]?.[0])
    return {pits: pits.map(pit => [pit.asphalt, pit.sidewalk]),
      skip: pits.flatMap(pit => pit.seams.map(([a, b]) => edge(curbEdgeKeyCm(a[0], a[1], b[0], b[1]))))}
  },
  // worker-3-side-road-mouths: input = the paths after corner-pit search (sections 0 + 21; pits are appended
  // later), decor/beds/lamps as the worker receives them, and the tile's tree records `[x cm, z cm, slope]`.
  'side-road-mouths'({origin, streets, trees = []}) {
    const frames = mouths.tileMouths(origin), paths = streets[0], added = streets[21] ?? []
    // Trees go by world position against every mouth (a mouth near a tile edge reaches into the neighbour).
    // Slope trees are left to the client: it moves some of them along Yueya Hill before it filters.
    const dropTrees = trees.flatMap(([x, z, slope], i) => !slope && mouths.inSideRoadMouth(origin[0] + x / 100, origin[1] + z / 100, .8) ? [i] : [])
    if (!frames.length) return {dropTrees}
    const lower = streets[11], platform = streets[12]
    const end = Math.min(lower?.[0] ?? paths.length, platform?.[0] ?? paths.length, paths.length)
    const opened = mouths.openSideRoadMouths([...paths, ...added], frames, end)
    if (JSON.stringify(opened.paths.slice(paths.length)) !== JSON.stringify(added)) throw new Error('mouth opening edited an added path')
    return {dropTrees, paths: opened.paths.slice(0, paths.length), mouthAdded: opened.added,
      decor: mouths.openMouthDecor(streets[9] ?? [], frames),
      beds: (streets[7] ?? []).filter(([east, south]) => !mouths.inAnyMouth(frames, east / 10, south / 10, .5)),
      lamps: streets[1].filter(([east, south]) => !mouths.inAnyMouth(frames, east / 10, south / 10, .3))}
  },
  // worker-4-verge-pinches: input = the paths after the mouths (sections 0 + 21; mouth additions in 25 are
  // appended later), decor and beds, and the tile's tree records.
  'verge-pinches'({origin, streets, trees = []}) {
    const paths = streets[0], added = streets[21] ?? []
    const pinched = pinches.openVergePinches([...paths, ...added], origin)
    const local = (x, z) => pinches.inVergePinch(origin, x / 100, z / 100)
    const dropTrees = trees.flatMap(([x, z, slope], i) => !slope && local(x, z) ? [i] : [])
    if (!pinched.added.length) return {dropTrees}
    return {dropTrees, paths: pinched.paths.slice(0, paths.length), added: pinched.paths.slice(paths.length),
      pinchAdded: pinched.added,
      decor: (streets[9] ?? []).filter(([kind, east, south]) => kind !== 5 || !pinches.inVergePinch(origin, east / 10, south / 10)),
      beds: (streets[7] ?? []).filter(([east, south]) => !pinches.inVergePinch(origin, east / 10, south / 10))}
  },
  // worker-5-outer-osmanthus: the outer row of osmanthus (trees) and their square beds (section 7, unless arterial).
  'outer-osmanthus'({origin, streets, trees = []}) {
    const dropTrees = trees.flatMap(([x, z, slope, kind, scale], i) =>
      !slope && osmanthus.isOuterOsmanthus(origin[0] + x / 100, origin[1] + z / 100, kind, scale) ? [i] : [])
    const beds = streets[7] ?? []
    const kept = beds.filter(([east, south, heading, arterial]) => arterial || !osmanthus.isOuterOsmanthusBed(origin[0] + east / 10, origin[1] + south / 10, heading / 100))
    return kept.length === beds.length ? {dropTrees} : {dropTrees, beds: kept}
  },
  // worker-6-lize-median: the 丽泽桥 median rail (decor appended to section 9) and its support line, both read
  // from the packed deck (`deck`: the tile's deck section as int16, cm) exactly as world.ts decodes it.
  'lize-median'({origin, streets, deck}) {
    if (!deck || !lize.isLizeMedianTile(origin[0], origin[1]) || !streets[9]) return {}
    const median = lize.lizeMedian(Float32Array.from(deck, value => value / 100))
    return median ? {decor: [...streets[9], ...median.decor], line: median.line} : {}
  },
  // worker-8-minzu-underpass: the box underpass walls, roof, portals and lights (web/src/minzu-underpass.ts) as
  // the worker emitted them: rail-batch faces `[ax, ay, az, bx, by, bz, cx, cy, cz, hex]`, boxes
  // `[x, y, z, w, h, d, yaw, pitch, hex]` (no hex: the worker's lamp-head tone) and collider cuboids.
  'minzu-underpass'({origin}) {
    if (!minzu.isMinzuUnderpassTile(origin[0], origin[1])) return {}
    const lampHead = {}, faces = [], boxes = []
    const bars = minzu.emitMinzuUnderpass((a, b, c, color) => faces.push([a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z, color.hex]),
      (x, y, z, w, h, d, yaw, tint, pitch = 0) => boxes.push(tint === lampHead ? [x, y, z, w, h, d, yaw, pitch] : [x, y, z, w, h, d, yaw, pitch, tint.hex]),
      lampHead)
    return {underpass: [faces, boxes, bars]}
  },
}

const run = STAGES[process.argv[2]]
if (!run) throw new Error(`unknown stage ${process.argv[2]}`)
for await (const line of createInterface({input: process.stdin, crlfDelay: Infinity})) {
  if (!line) continue
  const input = JSON.parse(line)
  setBakedFixes(input.baked)  // client helpers must see the fixes already in the pack
  process.stdout.write(JSON.stringify({tile: input.tile, ...run(input)}) + '\n')
}
