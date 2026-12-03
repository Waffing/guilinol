import assert from 'node:assert/strict'
import {test} from 'node:test'
import {backgroundOpen, backgroundSlot, holdBackground, releaseBackground} from '../web/src/after-entry.ts'

const flush = async () => { for (let i = 0; i < 5; i++) await Promise.resolve() }

test('background builds run at once until an entry holds them, then one per gap (IDOK-781)', async t => {
  t.mock.timers.enable({apis: ['setTimeout']})
  const done = []
  backgroundSlot().then(() => done.push('free')); await flush()
  assert.deepEqual(done, ['free']); assert.equal(backgroundOpen(), true)

  holdBackground()
  for (const name of ['a', 'b']) void backgroundSlot().then(() => done.push(name))
  t.mock.timers.tick(5000); await flush()
  assert.deepEqual(done, ['free']); assert.equal(backgroundOpen(), false)

  releaseBackground()
  t.mock.timers.tick(1500); await flush()
  assert.deepEqual(done, ['free', 'a'], 'one build per turn')
  t.mock.timers.tick(120); await flush()
  assert.deepEqual(done, ['free', 'a', 'b'])
  t.mock.timers.tick(120)

  holdBackground()
  void backgroundSlot().then(() => done.push('late'))
  t.mock.timers.tick(120_000); await flush()
  assert.equal(done.at(-1), 'late', 'a hung entry opens the queue by itself')
})
