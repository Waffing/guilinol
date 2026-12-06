// Runs the bridge deck repair for pipeline/bridge_decks.py with the client's own TypeScript (Node >= 22.6, no
// build step): `repairBridgeDeck` from web/src/ground-repair.ts on the ground world.ts builds while decoding.
// argv[2]: manifest path (bridge landmarks give the keep-out zones). stdin: one JSON line per tile with a deck
// `{"tile", "origin": [x, z], "underlay", "water", "deck" (cm, 9 per triangle), "thin", "paths" (street
// section 0), "ctrl" (street section 5), "railCuts", "baked"}`.
// stdout: one JSON line per tile: `added` (cm, the appended triangles), `thin` (indices into `added`).
import {createInterface} from 'node:readline'
import {readFileSync} from 'node:fs'
import {register} from 'node:module'

// Same resolve hook as street_repair.mjs: JSON imports without attributes, extensionless TypeScript.
register('data:text/javascript,' + encodeURIComponent(`export async function resolve(specifier, context, next) {
  let result
  try { result = await next(specifier, context) }
  catch (error) { if (error.code !== 'ERR_MODULE_NOT_FOUND' || /\\.[a-z]+$/.test(specifier)) throw error; result = await next(specifier + '.ts', context) }
  return result.url.endsWith('.json') ? {...result, importAttributes: {type: 'json'}} : result
}`))
const {setBakedFixes} = await import('../web/src/baked-fixes.ts')
const {repairBridgeDeck, setBridgeRepairKeepouts} = await import('../web/src/ground-repair.ts')
// web/src/yangqiao-deck.ts imports three.js; openYangqiaoChannel is repeated below from the same data file.
const channel = JSON.parse(readFileSync(new URL('./data/landmarks/yangqiao-channel.json', import.meta.url)))

setBridgeRepairKeepouts(JSON.parse(readFileSync(process.argv[2])).landmarks)
const DRY = -32768

/** world.ts detail(): the ground mesh heights (float32, like the BufferAttribute) and its terrainLevel. */
function groundOf([x, z], underlay, water, railCuts) {
  const sample = (col, row) => underlay[row * 65 + col] / 10
  const lerp = (a, b, t) => a + (b - a) * t
  const step = water.some(value => value !== DRY) ? 4 : 8, segments = 256 / step, stride = segments + 1
  const edgeWet = (vertical, edge) => Array.from({length: 65}, (_, at) => water[vertical ? at * 65 + edge : edge * 65 + at]).some(value => value !== DRY)
  const wetEdges = [edgeWet(true, 0), edgeWet(true, 64), edgeWet(false, 0), edgeWet(false, 64)]
  const heights = new Float32Array(stride * stride)
  for (let line = 0; line <= segments; line++) for (let column = 0; column <= segments; column++) {
    const col = column * step / 4, row = line * step / 4
    let y
    if ((col === 0 && !wetEdges[0]) || (col === 64 && !wetEdges[1])) y = lerp(sample(col, row & ~7), sample(col, Math.min(64, (row & ~7) + 8)), (row % 8) / 8)
    else if ((row === 0 && !wetEdges[2]) || (row === 64 && !wetEdges[3])) y = lerp(sample(col & ~7, row), sample(Math.min(64, (col & ~7) + 8), row), (col % 8) / 8)
    else y = sample(col, row)
    heights[line * stride + column] = y
  }
  if (step === 4 && z === 256 && (x === -1280 || x === -1024)) {
    // openYangqiaoChannel on a copy of the underlay; the client also floods `water` here.
    const bed = Int16Array.from(underlay)
    for (const [east, south, level] of channel.cuts) {
      const column = (east - x) / 4, row = (south - z) / 4
      if (column < 0 || column > 64 || row < 0 || row > 64) continue
      const index = row * 65 + column
      bed[index] = Math.min(bed[index], level)
      if (bed[index] < channel.waterDm) water[index] = channel.waterDm
    }
    for (let index = 0; index < bed.length; index++) if (bed[index] !== underlay[index]) heights[index] = bed[index] / 10
  }
  for (const [index, cm] of railCuts) heights[index] = cm / 100
  return (lx, lz) => {
    const col = Math.min(segments - 1, Math.max(0, Math.floor(lx / step))), row = Math.min(segments - 1, Math.max(0, Math.floor(lz / step))), at = row * stride + col
    const u = lx / step - col, v = lz / step - row, a = heights[at], b = heights[at + 1], c = heights[at + stride], d = heights[at + stride + 1]
    return u + v <= 1 ? a + (b - a) * u + (c - a) * v : d + (c - d) * (1 - u) + (b - d) * (1 - v)
  }
}

for await (const line of createInterface({input: process.stdin, crlfDelay: Infinity})) {
  if (!line) continue
  const input = JSON.parse(line), [x, z] = input.origin
  setBakedFixes(input.baked)
  const water = Int16Array.from(input.water), underlay = Int16Array.from(input.underlay)
  const terrainLevel = groundOf(input.origin, underlay, water, input.railCuts)
  // world.ts: Float32Array.from(int16 deck, cm / 100)
  const deck = Float32Array.from(input.deck, value => value / 100), count = deck.length / 9
  const repaired = repairBridgeDeck(deck, new Set(input.thin), x, z, water, terrainLevel, input.paths, input.ctrl)
  const added = Array.from(repaired.deck.subarray(deck.length), value => Math.round(value * 100))
  const thin = [...repaired.thin].filter(index => index >= count).map(index => index - count).sort((a, b) => a - b)
  if ([...repaired.thin].some(index => index < count && !input.thin.includes(index))) throw new Error(`${input.tile}: repair marked an original triangle thin`)
  process.stdout.write(JSON.stringify({tile: input.tile, added, thin}) + '\n')
}
