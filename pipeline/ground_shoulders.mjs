// Runs the 人民路 / 王城 shoulder grading for pipeline/ground_shoulders.py with the client's own TypeScript
// (Node >= 22.6, no build step), so the baked ground is exactly what world.ts used to compute while decoding.
// stdin: one JSON line per tile `{"tile", "origin": [x, z], "terrain", "underlay" (null when the tile has no
// separate underlay), "water", "ctrl" (street section 5), "buildings" (collision section 0), "trees" (baked
// root heights in dm, [east cm, south cm, y dm] each)}`.
// stdout: one JSON line per tile with the graded fields and the corrected tree root heights (dm).
import {createInterface} from 'node:readline'
import {register} from 'node:module'

// Same resolve hook as street_repair.mjs: JSON imports without attributes, extensionless TypeScript.
register('data:text/javascript,' + encodeURIComponent(`export async function resolve(specifier, context, next) {
  let result
  try { result = await next(specifier, context) }
  catch (error) { if (error.code !== 'ERR_MODULE_NOT_FOUND' || /\\.[a-z]+$/.test(specifier)) throw error; result = await next(specifier + '.ts', context) }
  return result.url.endsWith('.json') ? {...result, importAttributes: {type: 'json'}} : result
}`))
const {gradeRenminShoulder, gradeWangchengShoulder, isRenminTile, isWangchengTerrainTile} = await import('../web/src/ground-repair.ts')

for await (const line of createInterface({input: process.stdin, crlfDelay: Infinity})) {
  if (!line) continue
  const {tile, origin: [x, z], ...input} = JSON.parse(line)
  const terrain = Int16Array.from(input.terrain), water = Int16Array.from(input.water)
  // world.ts aliases the underlay to the terrain when the tile has no separate underlay section.
  const underlay = input.underlay ? Int16Array.from(input.underlay) : terrain
  const ctrl = input.ctrl ?? null
  let grade
  if (isRenminTile(x, z)) grade = gradeRenminShoulder(x, z, terrain, underlay, water, ctrl, input.buildings)
  if (isWangchengTerrainTile(x, z)) grade = gradeWangchengShoulder(x, z, terrain, underlay, water)
  // forest.ts: y = grade.rootHeight(east, south, baked y); the pack stores dm.
  const trees = grade ? input.trees.map(([east, south, y]) => Math.round(grade.rootHeight(east / 100, south / 100, y / 10) * 10)) : input.trees.map(t => t[2])
  process.stdout.write(JSON.stringify({tile, graded: Boolean(grade), terrain: [...terrain],
    underlay: input.underlay ? [...underlay] : null, ctrl, trees}) + '\n')
}
