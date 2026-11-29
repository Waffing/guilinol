import assert from 'node:assert/strict'
import test from 'node:test'
import {pagedBits} from '../web/src/walk/bitmask.ts'
import {armCrashGuard, takeCrash} from '../web/src/crash-guard.ts'

test('pagedBits answers every index like the flat mask and drops empty pages', () => {
  const flat = new Uint8Array(4096 * 3 + 100)
  for (let i = 4096; i < 8192; i++) flat[i] = (i * 73) & 255
  flat[flat.length - 1] = 1
  const bits = pagedBits(flat)
  for (let index = 0; index < flat.length * 8; index++) {
    assert.equal(bits.has(index), !!(flat[index >> 3] & (128 >> (index & 7))), `bit ${index}`)
  }
  assert.equal(bits.bytes, 4096 + 100)
  assert.equal(bits.has(flat.length * 8), false)
})

function tab() {
  const data = new Map(), handlers = {}
  const store = {getItem: k => data.get(k) ?? null, setItem: (k, v) => data.set(k, v), removeItem: k => data.delete(k)}
  const page = {hidden: false, on: (type, run) => { handlers[type] = run }}
  return {store, page, fire: (type, hidden = page.hidden) => { page.hidden = hidden; handlers[type]() }}
}

test('a foreground kill is detected and the reduced range sticks for the tab', () => {
  const {store, page} = tab()
  assert.deepEqual(takeCrash(store), {crashed: false, reduced: false})
  armCrashGuard(store, page)
  assert.deepEqual(takeCrash(store), {crashed: true, reduced: true})
  armCrashGuard(store, page)
  store.removeItem('glol.alive') // an ordinary reload
  assert.deepEqual(takeCrash(store), {crashed: false, reduced: true})
})

test('reloading, closing or being killed in the background is not a crash', () => {
  for (const leave of [t => t.fire('hide'), t => t.fire('change', true)]) {
    const t = tab()
    armCrashGuard(t.store, t.page)
    leave(t)
    assert.deepEqual(takeCrash(t.store), {crashed: false, reduced: false})
  }
  const back = tab()
  armCrashGuard(back.store, back.page)
  back.fire('change', true); back.fire('change', false)
  assert.equal(takeCrash(back.store).crashed, true)
})
