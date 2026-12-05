import test from 'node:test'
import assert from 'node:assert/strict'
import {createPlayModules} from './play-module.ts'
import {createGameLoop} from './game-loop.ts'

function harness() {
  const mem = {geometries: 10, textures: 4}
  const errors = []
  const play = createPlayModules({memory: () => ({...mem}), now: () => 0, onError: (name, error) => errors.push([name, String(error)])})
  return {mem, errors, play}
}

test('enter → update → exit → dispose, records resource deltas', () => {
  const {mem, play} = harness()
  const calls = []
  const mod = {
    name: 'demo',
    enter: ctx => { calls.push(['enter', ctx]); mem.geometries += 3; mem.textures += 1 },
    fixedUpdate: dt => calls.push(['fixed', dt]),
    update: (dt, alpha) => calls.push(['update', dt, alpha]),
    exit: () => calls.push(['exit']),
    dispose: () => { calls.push(['dispose']); mem.geometries -= 3; mem.textures -= 1 },
  }
  assert.equal(play.enter(mod, 'ctx'), true)
  assert.equal(play.enter(mod, 'ctx'), false, 'same object twice is a no-op')
  const loop = createGameLoop({gameplay: play.system}, () => 0)
  loop.frame(1 / 30)
  const record = play.exit('demo')
  assert.deepEqual(calls.map(c => c[0]), ['enter', 'fixed', 'fixed', 'update', 'exit', 'dispose'])
  assert.equal(record.geometries, 0)
  assert.equal(record.textures, 0)
  assert.deepEqual(play.active(), [])
})

test('a leaking module shows non-zero deltas', () => {
  const {mem, play} = harness()
  play.enter({name: 'leaky', enter() { mem.geometries += 2 }}, undefined)
  assert.equal(play.exit('leaky').geometries, 2)
})

test('same group: old module exits before the new one enters; other groups coexist', () => {
  const {play} = harness()
  const order = []
  const a = {name: 'a', group: 'g', enter: () => order.push('enter a'), dispose: () => order.push('dispose a')}
  const b = {name: 'b', group: 'g', enter: () => order.push('enter b')}
  const c = {name: 'c', enter: () => order.push('enter c')}
  play.enter(a); play.enter(c); play.enter(b)
  assert.deepEqual(order, ['enter a', 'enter c', 'dispose a', 'enter b'])
  assert.deepEqual(play.active().sort(), ['b', 'c'])
})

test('exit by object does not remove a newer instance with the same name', () => {
  const {play} = harness()
  const old = {name: 'table'}, fresh = {name: 'table'}
  play.enter(old); play.enter(fresh)
  assert.equal(play.exit(old), undefined)
  assert.deepEqual(play.active(), ['table'])
  assert.ok(play.exit(fresh))
})

test('pausedFrame only runs runsWhileCityPaused modules, with clamped dt', () => {
  const {play} = harness()
  const seen = []
  play.enter({name: 'ui', runsWhileCityPaused: true, update: dt => seen.push(['ui', dt])})
  play.enter({name: 'sim', update: dt => seen.push(['sim', dt])})
  play.pausedFrame(1000)
  play.pausedFrame(1016)
  play.pausedFrame(3000)
  assert.deepEqual(seen.map(s => s[0]), ['ui', 'ui', 'ui'])
  assert.equal(seen[0][1], 0)
  assert.ok(Math.abs(seen[1][1] - .016) < 1e-9)
  assert.equal(seen[2][1], .1)
})

test('a throwing module is exited and disposed without breaking others', () => {
  const {play, errors} = harness()
  let disposed = false, ok = 0
  play.enter({name: 'bad', update() { throw Error('boom') }, dispose() { disposed = true }})
  play.enter({name: 'good', update() { ok++ }})
  play.system.update(1 / 60, 0, 1)
  play.system.update(1 / 60, 0, 1)
  assert.equal(disposed, true)
  assert.equal(ok, 2)
  assert.deepEqual(play.active(), ['good'])
  assert.equal(errors[0][0], 'bad')
})
