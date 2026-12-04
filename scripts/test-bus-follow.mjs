// IDOK-853：客户端画出来的公交车跟着权威车队走，本机的障碍物（路人车流、路边停的车、蹭到的护栏）不能把车卡住。
//   node --import tsx --test scripts/test-bus-follow.mjs
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {test} from 'node:test'
import {createBusFleet, BUS_MOTION} from '../lib/bus-fleet.mjs'
import {BusRoutePolyline} from '../web/src/bus/polyline.ts'
import {createRouteFleet} from '../web/src/bus/schedule.ts'
import {createFollowState, followAuthority, FOLLOW_MAX_BLOCK_SEC, FOLLOW_MAX_LAG_M} from '../web/src/bus/follow.ts'

const dataset = JSON.parse(readFileSync(new URL('../web/src/bus/routes-data.json', import.meta.url)))
const signals = JSON.parse(readFileSync(new URL('../lib/bus-signals.json', import.meta.url)))
const T0 = 1_764_800_000
const DT = 1 / 30

function setup(routeId) {
  const fleet = createBusFleet(dataset, signals, T0)
  const route = dataset.routes.find(r => r.id === routeId)
  const agents = createRouteFleet(new BusRoutePolyline(route), T0)
  const first = fleet.buses.findIndex(b => b.line.id === routeId)
  return {fleet, agents, first}
}

const view = bus => ({index: bus.index, s: bus.s, v: bus.v, motion: BUS_MOTION[bus.motion], doorPhase: bus.doorPhase, door: bus.door, stop: bus.stop, next: bus.next, lateSec: bus.lateSec, at: 0})

test('a local obstacle that never moves only delays the drawn bus a few seconds', () => {
  const {fleet, agents, first} = setup('11')
  const agent = agents[0], bus = fleet.buses[first], state = createFollowState()
  agent.coasting = true
  // 一个永远停在车头前 8 m 的本机障碍物（最坏情况：每帧都跟着车走）
  let maxLag = 0, blockedFor = 0, maxBlocked = 0, t = 0
  for (; t < 180; t += DT) {
    fleet.step(DT, T0 + t)
    followAuthority(agent, view(bus), DT, 0, state, () => 8)
    const lag = agent.polyline.signedDist(agent.s, bus.s)
    maxLag = Math.max(maxLag, lag)
    blockedFor = agent.speed < 0.1 && bus.v > 1 ? blockedFor + DT : 0
    maxBlocked = Math.max(maxBlocked, blockedFor)
  }
  assert.ok(maxLag <= FOLLOW_MAX_LAG_M + 12, `lag ${maxLag.toFixed(1)} m`)
  assert.ok(maxBlocked <= FOLLOW_MAX_BLOCK_SEC + 1.5, `blocked ${maxBlocked.toFixed(1)} s`)
  assert.ok(Math.abs(agent.polyline.signedDist(agent.s, bus.s)) < FOLLOW_MAX_LAG_M + 12)
})

test('doors open only once the drawn bus has reached the stop, and it stops exactly there', () => {
  const {fleet, agents, first} = setup('2')
  const agent = agents[0], bus = fleet.buses[first], state = createFollowState()
  agent.coasting = true
  let sawOpen = false
  for (let t = 0; t < 400 && !sawOpen; t += DT) {
    fleet.step(DT, T0 + t)
    followAuthority(agent, view(bus), DT, 0, state)
    if (agent.frontDoorOpen > 0) {
      sawOpen = true
      assert.equal(agent.atStopIndex, bus.stop)
      assert.ok(Math.abs(agent.polyline.signedDist(agent.s, agent.polyline.route.stops[bus.stop].s)) < 0.01)
      assert.equal(agent.speed, 0)
    }
  }
  assert.ok(sawOpen, 'bus reached a stop and opened its doors')
})

test('follower tracks a server feed with extrapolation and no jitter', () => {
  const {fleet, agents, first} = setup('1')
  const agent = agents[0], bus = fleet.buses[first], state = createFollowState()
  agent.coasting = true
  let feed = null, worst = 0, back = 0
  for (let t = 0; t < 120; t += DT) {
    fleet.step(DT, T0 + t)
    const nowMs = (T0 + t) * 1000
    // 服务端 0.5 s 推一次、带 150 ms 网络延迟
    if (!feed || Math.round(t / DT) % 15 === 0) feed = {...view(bus), at: nowMs - 150}
    const before = agent.s
    followAuthority(agent, feed, DT, nowMs, state)
    const moved = agent.polyline.signedDist(before, agent.s)
    if (t > 0.1 && moved < -1e-6) back++
    if (t > 5) worst = Math.max(worst, Math.abs(agent.polyline.signedDist(agent.s, bus.s)))
  }
  assert.equal(back, 0, 'never rolls backwards')
  assert.ok(worst < 12, `max distance to authority ${worst.toFixed(2)} m`)
})

test('at 2 FPS the drawn bus still reaches the stop while the doors are open', () => {
  const {fleet, agents, first} = setup('2')
  const agent = agents[0], bus = fleet.buses[first], state = createFollowState()
  agent.coasting = true
  let opened = 0, dwells = 0, was = false
  for (let t = 0; t < 900; t += 0.5) {
    fleet.step(0.25, T0 + t); fleet.step(0.25, T0 + t + 0.25)
    followAuthority(agent, {...view(bus), at: (T0 + t) * 1000}, 0.5, (T0 + t) * 1000, state, () => 8)
    const dwelling = bus.mode === 'dwell' && bus.doorPhase === 'open'
    if (dwelling && !was) dwells++
    if (dwelling && agent.frontDoorOpen > 0.45) opened++
    was = dwelling
  }
  assert.ok(dwells >= 3 && opened >= dwells * 4, `${opened} open frames over ${dwells} stops`)
})
