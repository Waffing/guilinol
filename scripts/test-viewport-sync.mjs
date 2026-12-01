import assert from 'node:assert/strict'
import test from 'node:test'
import {createViewportSync} from '../web/src/viewport.ts'

function harness() {
  const page = {width: 390, height: 844, zoom: 1}
  const state = {applied: {x: 390, y: 844}, resizes: 0}
  const sync = createViewportSync({
    size: () => page,
    applied: () => state.applied,
    resize: () => { state.resizes++; state.applied = {x: page.width, y: page.height} },
  })
  return {page, state, sync}
}

test('a late landscape size without a resize event is picked up once', () => {
  const {page, state, sync} = harness()
  assert.equal(sync.sync(), false)
  Object.assign(page, {width: 844, height: 390})
  assert.equal(sync.sync(), true)
  assert.deepEqual(state.applied, {x: 844, y: 390})
  assert.equal(sync.sync(), false)
  assert.equal(state.resizes, 1)
})

test('zero sizes and pinch zoom never resize', () => {
  const {page, state, sync} = harness()
  Object.assign(page, {width: 0, height: 0})
  assert.equal(sync.sync(), false)
  Object.assign(page, {width: 195, height: 422, zoom: 2})
  assert.equal(sync.sync(), false)
  assert.equal(state.resizes, 0)
})
