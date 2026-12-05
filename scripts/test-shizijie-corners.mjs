// IDOK-931: the Shizijie corner paving moved to pipeline/fixes/shizijie-corners.json.
import test from 'node:test'
import assert from 'node:assert/strict'
import {setBakedFixes} from '../web/src/baked-fixes.ts'
import {widenShizijieCorners} from '../web/src/shizijie-kerb.ts'

test('packs with the fix baked in are left alone', () => {
  const tile = {x: -1024, z: -256}, paths = [[0, [[0, 0], [100, 0], [100, 100]]]]
  assert.ok(widenShizijieCorners(tile, paths).paths.length > paths.length)
  setBakedFixes(['shizijie-corners'])
  try {
    const out = widenShizijieCorners(tile, paths)
    assert.equal(out.paths, paths); assert.equal(out.stubs.size, 0)
  } finally { setBakedFixes([]) }
})
