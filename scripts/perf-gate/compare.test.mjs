import assert from 'node:assert/strict'
import {test} from 'node:test'
import {compare} from './compare.mjs'

const metrics = {fps: 60, frameP95: 20, longFramePct: 0, calls: 500, triangles: 80000, heap: 120}
const base = {viewport: {width: 1280, height: 720}, renderer: 'Metal', browser: 'Chrome', durationMs: 10000,
  seed: 926, routes: {walk: metrics, drive: metrics, fly: metrics}}

test('exact limits pass, 200 additional calls fail', () => {
  const head = structuredClone(base)
  head.routes.drive = {...metrics, calls: 525, fps: 54}
  assert(compare(base, head).every(row => row.pass))
  head.routes.drive.calls += 175
  assert.deepEqual(compare(base, head).filter(row => !row.pass).map(row => row.metric), ['calls'])
})

test('absolute budgets, fps direction, zero baseline and missing data', () => {
  const head = structuredClone(base)
  head.routes.walk = {...metrics, longFramePct: 1}
  const failed = compare(base, head, {fly: {fps: 61, heap: 119}}).filter(row => !row.pass)
  assert.deepEqual(failed.map(row => row.metric), ['longFramePct', 'fps', 'heap'])
  delete head.routes.walk.heap
  assert.throws(() => compare(base, head), /Missing metric/)
  assert.throws(() => compare(base, {...base, renderer: 'other'}), /measurement conditions/)
})
