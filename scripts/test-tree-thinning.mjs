// IDOK-812: thinning keeps crowns apart, never touches protected or slope trees, and leaves no pit without its tree.
import test from 'node:test'
import assert from 'node:assert/strict'
import {existsSync, readFileSync} from 'node:fs'
import {gunzipSync} from 'node:zlib'
import {thinBeds, thinTrees} from '../web/src/tree-thinning.ts'

const payload = trees => {
  const data = new DataView(new ArrayBuffer(trees.length * 12))
  trees.forEach(([x, z, kind, slope = 0], i) => {
    data.setUint16(i * 12, x * 100, true); data.setUint16(i * 12 + 2, z * 100, true)
    data.setUint8(i * 12 + 6, kind); data.setUint8(i * 12 + 7, 100); data.setInt8(i * 12 + 10, slope)
  })
  return data
}
const row = (kind, slope) => Array.from({length: 9}, (_, i) => [20 + 7 * i, 20, kind, slope])
const FAR = 60000 // outside every protected street

test('a 7 m camphor row loses every other tree, and the pits follow', () => {
  const data = payload(row(0)), dropped = thinTrees(data, FAR, FAR)
  assert.deepEqual([...dropped], [0, 1, 0, 1, 0, 1, 0, 1, 0])
  assert.deepEqual(thinBeds(row(0).map(([x, z]) => [x * 10, z * 10, 0, 1]), data, dropped).map(b => b[0]), [200, 340, 480, 620, 760])
})
test('small crowns and slope vegetation stay', () => {
  assert.equal(thinTrees(payload(row(2)), FAR, FAR).some(Boolean), false)
  assert.equal(thinTrees(payload(row(0, 20)), FAR, FAR).some(Boolean), false)
})
// Packs with `tree-thinning` in bakedFixes are already thinned by pipeline/tree_thinning.py; thinning them again measures nothing.
const builtBaked = existsSync('public/world/manifest.json') && (JSON.parse(readFileSync('public/world/manifest.json', 'utf8')).bakedFixes ?? []).includes('tree-thinning')
test('built world', {skip: !existsSync('public/world/manifest.json') ? 'no public/world' : builtBaked && 'public/world is already thinned (tree-thinning baked)'}, () => {
  const {chunks} = JSON.parse(readFileSync('public/world/manifest.json', 'utf8'))
  let flat = 0, gone = 0, ms = 0
  for (const tile of chunks) {
    const raw = gunzipSync(readFileSync('public/world/' + tile.file.replace('.glc', '.trees')))
    const data = new DataView(raw.buffer, raw.byteOffset, raw.byteLength), t = performance.now()
    const dropped = thinTrees(data, tile.x, tile.z)
    ms += performance.now() - t
    for (let i = 0; i < dropped.length; i++) if (!data.getInt8(i * 12 + 10) && !data.getInt8(i * 12 + 11)) {flat++; gone += dropped[i]}
  }
  console.log(`${flat} trees off the slopes, ${gone} thinned (${(100 * gone / flat).toFixed(1)}%), ${(ms / chunks.length).toFixed(2)} ms per tile`)
  assert.ok(gone / flat > .2 && gone / flat < .4)
})

test('packs with thinning baked in keep every tree', async () => {
  const {setBakedFixes} = await import('../web/src/baked-fixes.ts')
  const raw = new DataView(new ArrayBuffer(24))
  for (const i of [0, 1]) { raw.setUint16(i * 12, 10000 + i * 300, true); raw.setUint16(i * 12 + 2, 10000, true); raw.setUint8(i * 12 + 6, 1); raw.setUint8(i * 12 + 7, 100) }
  assert.equal(thinTrees(raw, 100000, 100000).reduce((a, b) => a + b, 0), 1)
  setBakedFixes(['tree-thinning'])
  try { assert.equal(thinTrees(raw, 100000, 100000).reduce((a, b) => a + b, 0), 0) } finally { setBakedFixes([]) }
})
