import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {gunzipSync} from 'node:zlib'
import test from 'node:test'
import {dropRoadFootways, dropStairSlabs, isJiefangStairTile} from '../web/src/jiefang-stairs.ts'

const slab = (y, shift = 0) => [174, y, 90, 176, y, 90, 175, y, 92].map((v, i) => i % 3 === 0 ? v + shift : v)

test('only the flat stair slabs leave the deck and flags keep their faces', () => {
  const deck = Float32Array.from([...slab(152.7), ...slab(149.59), ...slab(151.2), ...slab(149.59, 60)])
  const result = dropStairSlabs(deck, new Set([1, 2]), [0, 3])
  assert.equal(result.deck.length, 27)
  assert.deepEqual([...result.thin], [1])
  assert.deepEqual(result.asphalt, [0, 2])
})

test('removing the footway moves the lower road index with it', () => {
  const road = [0, [[0, 0], [10, 0], [10, 10]]]
  const tongue = [1, [[18680, 9974], [19503, 9974], [19503, 10571], [18680, 10571]]]
  const paths = [road, tongue, [1, [[1, 1], [2, 1], [2, 2]]], road]
  const lower = [3, [], []]
  assert.equal(dropRoadFootways(paths, lower), 1)
  assert.equal(paths.length, 3)
  assert.equal(lower[0], 2)
  assert.equal(dropRoadFootways(paths, lower), 0)
})

test('the packed tile loses exactly the two slabs and four footways', async t => {
  const file = new URL('../public/world/104_39.glc', import.meta.url)
  const raw = await readFile(file).then(gunzipSync, () => null)
  if (!raw) return t.skip('development world not installed')
  assert(isJiefangStairTile(-256, 0) && !isJiefangStairTile(0, 0))
  const [vertices, indices, size, png, faces] = [4, 8, 12, 16, 20].map(at => raw.readUInt32LE(at))
  const start = 24 + 16900 + 9 * vertices + 4 * indices
  const [, streets, thin = [], asphalt = []] = JSON.parse(raw.subarray(start, start + size))
  const deck = Float32Array.from({length: faces * 9}, (_, i) => raw.readInt16LE(start + size + png + i * 2) / 100)
  const before = streets[0].length, boundary = streets[11][0]
  const removed = dropRoadFootways(streets[0], streets[11])
  assert([0, 4].includes(removed))
  assert.equal(streets[0].length, before - removed)
  assert.equal(streets[11][0], boundary - removed)
  const result = dropStairSlabs(deck, new Set(thin), asphalt)
  const dropped = faces - result.deck.length / 9
  assert([0, 68].includes(dropped), `${dropped} faces`)
})

test('packs with the fix baked in are left alone', async () => {
  const {setBakedFixes} = await import('../web/src/baked-fixes.ts')
  const {isJiefangMouthTile} = await import('../web/src/jiefang-stairs.ts')
  setBakedFixes(['jiefang-stairs'])
  try { assert(!isJiefangStairTile(-256, 0) && !isJiefangMouthTile(-512, -256)) } finally { setBakedFixes([]) }
  assert(isJiefangStairTile(-256, 0) && isJiefangMouthTile(-512, -256))
})
