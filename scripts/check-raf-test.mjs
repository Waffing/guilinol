import assert from 'node:assert/strict'
import {test} from 'node:test'
import {fileURLToPath} from 'node:url'
import {allowed, checkCalls, countCalls} from './check-raf.mjs'

test('current web/src passes the animation-loop whitelist', () => {
  const {errors} = checkCalls(countCalls(fileURLToPath(new URL('../web/src', import.meta.url))))
  assert.deepEqual(errors, [])
})

test('an unlisted file or a raised count fails; a lower count only asks to tighten', () => {
  const list = {'a.ts': {max: 2, kind: 'once', why: 'x'}}
  assert.equal(checkCalls({'b.ts': 1}, list).errors.length, 1)
  assert.equal(checkCalls({'a.ts': 3}, list).errors.length, 1)
  const lower = checkCalls({'a.ts': 1}, list)
  assert.deepEqual([lower.errors.length, lower.notes.length], [0, 1])
})

test('the main loop owner is the only main entry and the FPS chip has no loop of its own', () => {
  assert.deepEqual(Object.entries(allowed).filter(([, e]) => e.kind === 'main').map(([f]) => f), ['shader-warmup.ts'])
  assert.equal(allowed['ui/stats.ts'], undefined)
})
