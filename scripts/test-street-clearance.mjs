// IDOK-931: Nanzhou mouth and Minzu underpass clearing moved to pipeline/fixes/street-clearance.json.
import test from 'node:test'
import assert from 'node:assert/strict'
import {setBakedFixes} from '../web/src/baked-fixes.ts'
import {isNanzhouTile} from '../web/src/nanzhou-bridge.ts'
import {clearMinzuUnderpass} from '../web/src/minzu-underpass.ts'

test('packs with the fix baked in are left alone', () => {
  const items = [[1830, 1050]]
  assert.ok(isNanzhouTile(1536, -4608))
  assert.equal(clearMinzuUnderpass(items, 0, 1).length, 0)
  setBakedFixes(['street-clearance'])
  try {
    assert.ok(!isNanzhouTile(1536, -4608))
    assert.equal(clearMinzuUnderpass(items, 0, 1), items)
  } finally { setBakedFixes([]) }
})
