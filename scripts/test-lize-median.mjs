import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import test from 'node:test'
import {gunzipSync} from 'node:zlib'
import {buildRoadBarriers, ROAD_BARRIER_STRIDE} from '../web/src/road-barriers.ts'
import {dividerBaseLevel, lizeMedian} from '../web/src/lize-median.ts'

const raw = gunzipSync(readFileSync('public/world/98_38.glc'))
const [vertices, indices, json, image, triangles] = [4, 8, 12, 16, 20].map(o => raw.readUInt32LE(o))
const start = 16924 + vertices * 9 + indices * 4 + json + image
const deck = Float32Array.from({length: triangles * 9}, (_, i) => raw.readInt16LE(start + i * 2) / 100)
test('IDOK-680: the rail stands on the deck, continuously and solid', () => {
  const {line, decor} = lizeMedian(deck, [])
  const level = dividerBaseLevel(line, () => 0)
  for (const [x, z, y] of line) assert.ok(Math.abs(level(x, z) + .045 - y) < .02)
  assert.deepEqual(decor[0].slice(5, 7), [13437, 5371])
  for (let i = 1; i < decor.length; i++) assert.deepEqual(decor[i].slice(5, 7), decor[i - 1].slice(7, 9))
  const bars = buildRoadBarriers(decor, level, [-1792, -256])
  let length = 0
  for (let i = 0; i < bars.length; i += ROAD_BARRIER_STRIDE) length += bars[i + 3] * 2
  assert.ok(length > 115, `solid for ${length} m`)
})
