// Runs the 阳桥 deck rebuild for pipeline/yangqiao_deck.py with the client's own TypeScript (Node >= 22.6, no build
// step): `yangqiaoDeckFaces` and `approachDecor` from web/src/yangqiao-grade.ts (no three.js).
// stdin: one JSON line per 阳桥 tile `{"tile", "origin": [x, z], "deck" (section 10, cm), "repair" (collision
// element 8 or null), "thin" (element 2), "asphalt" (element 3), "decor" (street section 9)}`.
// stdout: one JSON line per tile: `bake` (collision element 9) and `decor` (street section 9 without the approach
// decor on the bridge lanes).
import {createInterface} from 'node:readline'
import {register} from 'node:module'

// Same resolve hook as street_repair.mjs: JSON imports without attributes, extensionless TypeScript.
register('data:text/javascript,' + encodeURIComponent(`export async function resolve(specifier, context, next) {
  let result
  try { result = await next(specifier, context) }
  catch (error) { if (error.code !== 'ERR_MODULE_NOT_FOUND' || /\\.[a-z]+$/.test(specifier)) throw error; result = await next(specifier + '.ts', context) }
  return result.url.endsWith('.json') ? {...result, importAttributes: {type: 'json'}} : result
}`))
const {approachDecor, isYangqiaoTile, yangqiaoDeckFaces} = await import('../web/src/yangqiao-grade.ts')

/** Shortest decimal that parses back to the same float32, so the client's Float32Array.from gets every bit back. */
function f32(value) {
  for (let digits = 1; digits < 9; digits++) {
    const short = Number(value.toPrecision(digits))
    if (Math.fround(short) === value) return short
  }
  return value
}

for await (const line of createInterface({input: process.stdin, crlfDelay: Infinity})) {
  if (!line) continue
  const input = JSON.parse(line), tile = {x: input.origin[0], z: input.origin[1]}
  if (!isYangqiaoTile(tile)) throw new Error(`${input.tile}: not a 阳桥 tile`)
  // world.ts: Float32Array.from(int16 deck, cm / 100), then bakedDeckRepair appends element 8 the same way.
  const repair = input.repair?.[0]?.length ? input.repair : null
  const deck = new Float32Array(input.deck.length + (repair ? repair[0].length : 0))
  input.deck.forEach((cm, at) => { deck[at] = cm / 100 })
  const thin = new Set(input.thin)
  if (repair) {
    repair[0].forEach((cm, at) => { deck[input.deck.length + at] = cm / 100 })
    for (const index of repair[1]) thin.add(input.deck.length / 9 + index)
  }
  const faces = yangqiaoDeckFaces(tile, deck, thin, input.asphalt)
  const sorted = set => [...set].sort((a, b) => a - b)
  const bake = [Array.from(faces.deck, f32), sorted(faces.thin), faces.asphalt, sorted(faces.pavedTops), sorted(faces.flushEnds)]
  process.stdout.write(JSON.stringify({tile: input.tile, bake, decor: input.decor && approachDecor(tile, input.decor)}) + '\n')
}
