// IDOK-931: the Ximen / Xinyi deck asphalt moved to pipeline/fixes/bridge-asphalt.json; the client skips it on baked packs.
import test from 'node:test'
import assert from 'node:assert/strict'
import {setBakedFixes} from '../web/src/baked-fixes.ts'
import {ximenAsphalt} from '../web/src/ximen-bridge.ts'
import {xinyiAsphalt} from '../web/src/xinyi-bridge.ts'

// One face on the Ximen deck plane at its model origin (tile -2048, 512; tile-local metres).
const deck = Float32Array.from([109.417, 155.529, 182.996, 110.417, 155.529, 182.996, 109.417, 155.529, 183.996])

test('deck faces become asphalt on packs without the fix', () => {
  assert.deepEqual(ximenAsphalt(-2048, 512, deck, []), [0])
  assert.deepEqual(xinyiAsphalt(0, 0, deck, [3]), [3])
})

test('packs with the fix baked in are left alone', () => {
  setBakedFixes(['bridge-asphalt'])
  try { assert.deepEqual(ximenAsphalt(-2048, 512, deck, []), []) } finally { setBakedFixes([]) }
})
