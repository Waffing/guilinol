import assert from 'node:assert/strict'
import test from 'node:test'
import {createGameLoop} from './game-loop.ts'
import {checkWrite, currentWriter, guardOwned, ownershipViolations, resetOwnershipViolations, setOwnershipChecks, withOwner} from './state-owner.ts'
import {applyTrafficCommands, trafficCommands} from './traffic/contact.ts'
import {clearPlayerCommands, drainPlayerCommands, playerCommands} from './walk/commands.ts'

test('writer is the declared owner, else the running loop system', () => {
  assert.equal(currentWriter(), 'outside-loop')
  assert.equal(withOwner('wallet', () => currentWriter()), 'wallet')
  const seen = []
  createGameLoop({
    physics: {fixedUpdate() { seen.push(currentWriter()) }},
    traffic: {fixedUpdate() { seen.push(currentWriter()); seen.push(withOwner('missions', () => currentWriter())) }},
    ui: {update() { seen.push(currentWriter()) }},
  }).frame(1 / 60)
  // physics 步里写的是角色体，归 player；未登记拥有者的系统按系统名记。
  assert.deepEqual(seen, ['player', 'traffic', 'missions', 'ui'])
  assert.equal(currentWriter(), 'outside-loop')
})

test('checkWrite reports a non-owner once per state and writer, only when enabled', () => {
  resetOwnershipViolations()
  setOwnershipChecks(false)
  checkWrite('wallet', 'wallet')
  assert.equal(ownershipViolations().length, 0)
  setOwnershipChecks(true)
  const warn = console.warn
  const lines = []
  console.warn = line => lines.push(line)
  try {
    withOwner('wallet', () => checkWrite('wallet', 'wallet'))
    withOwner('traffic', () => { checkWrite('wallet', 'wallet'); checkWrite('wallet', 'wallet') })
  } finally { console.warn = warn }
  const [v] = ownershipViolations()
  assert.equal(ownershipViolations().length, 1)
  assert.deepEqual([v.state, v.owner, v.writer, v.count], ['wallet', 'wallet', 'traffic', 2])
  assert.equal(lines.length, 1)
  resetOwnershipViolations()
  setOwnershipChecks(false)
})

test('guardOwned checks the listed methods and keeps their result', () => {
  setOwnershipChecks(true)
  const warn = console.warn
  console.warn = () => {}
  try {
    const target = guardOwned({hits: 0, hit() { return ++this.hits }, read() { return this.hits }}, 'player.knockdown', 'player', ['hit'])
    assert.equal(withOwner('player', () => target.hit()), 1)
    assert.equal(ownershipViolations().length, 0)
    assert.equal(target.hit(), 2)
    assert.equal(target.read(), 2)
    assert.deepEqual(ownershipViolations().map(v => v.writer), ['outside-loop'])
  } finally { console.warn = warn; resetOwnershipViolations(); setOwnershipChecks(false) }
})

test('player commands queue in order and drain once', () => {
  clearPlayerCommands()
  playerCommands.knockdown('traffic-duty', 'vehicle_hit', {x: 1, z: 0}, .7)
  playerCommands.knockdown('test', 'bike_crash', {x: 0, z: 1})
  const got = []
  drainPlayerCommands(c => got.push([c.source, c.kind]))
  drainPlayerCommands(c => got.push(c))
  assert.deepEqual(got, [['traffic-duty', 'vehicle_hit'], ['test', 'bike_crash']])
  for (let i = 0; i < 40; i++) playerCommands.knockdown('spam', 'vehicle_hit', {x: 1, z: 0})
  assert.equal(playerCommands.pending, 16)
  clearPlayerCommands()
})

test('traffic commands from other systems wait for the traffic step; traffic writes at once', () => {
  const car = {x: 0, y: 0, z: 0, yaw: 0, halfWidth: 1, halfLength: 2, height: 1.5}
  withOwner('player', () => trafficCommands.hold(car, 1000))
  withOwner('player', () => trafficCommands.hold(car, 500))
  assert.equal(car.holdUntil, undefined)
  withOwner('traffic', applyTrafficCommands)
  assert.equal(car.holdUntil, 1000)
  withOwner('traffic', () => trafficCommands.hold(car, 2000))
  assert.equal(car.holdUntil, 2000)
  const rider = {x: 0, y: 0, z: 0, yaw: 0, halfWidth: .4, halfLength: .9, height: 1.6, kind: 'scooter'}
  withOwner('player', () => trafficCommands.knock(rider, {vx: 6, vz: 0, side: 1, reach: 3}))
  assert.equal(rider.knock, undefined)
  assert.equal(trafficCommands.knocked(rider), true)
  withOwner('traffic', applyTrafficCommands)
  assert.ok(rider.knock)
})
