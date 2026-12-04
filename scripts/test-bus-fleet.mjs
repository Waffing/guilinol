// IDOK-853：全线跑车测试。每条线、每辆车用真实线路数据和真实路口配时模拟几个小时，
// 检查没有一辆车卡死、每个站都停过、发车间隔没有挤成一团。
//   node --test scripts/test-bus-fleet.mjs            （默认模拟 3 小时）
//   BUS_FLEET_HOURS=12 node --test scripts/test-bus-fleet.mjs
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {test} from 'node:test'
import {BUS_FLEET, createBusFleet, decodeBus, encodeBus, fleetKey, loopSec} from '../lib/bus-fleet.mjs'

const dataset = JSON.parse(readFileSync(new URL('../web/src/bus/routes-data.json', import.meta.url)))
const signals = JSON.parse(readFileSync(new URL('../lib/bus-signals.json', import.meta.url)))
const HOURS = Number(process.env.BUS_FLEET_HOURS || 3)
const DT = BUS_FLEET.tickSec
const T0 = 1_764_800_000

/** 跑 seconds 秒，记录每辆车最长的「非红灯、非停站」静止时长、停过的站、晚点。 */
function run(fleet, seconds, ctxAt = () => ({})) {
  const report = new Map(fleet.buses.map(bus => [bus, {maxStill: 0, still: 0, lastS: bus.s, stops: new Set(), maxLate: 0, minLate: 0, dist: 0}]))
  for (let t = 0; t < seconds; t += DT) {
    const at = T0 + t
    fleet.step(DT, at, ctxAt(at))
    for (const bus of fleet.buses) {
      const r = report.get(bus)
      const moved = ((bus.s - r.lastS) % bus.line.total + bus.line.total) % bus.line.total
      r.dist += moved > bus.line.total / 2 ? 0 : moved
      r.lastS = bus.s
      if (bus.mode === 'dwell') r.stops.add(bus.stop)
      const waiting = bus.mode === 'run' && bus.v < 0.05 && bus.motion !== 3
      r.still = waiting ? r.still + DT : 0
      r.maxStill = Math.max(r.maxStill, r.still)
      if (t > 1800) { r.maxLate = Math.max(r.maxLate, bus.lateSec); r.minLate = Math.min(r.minLate, bus.lateSec) }
    }
  }
  return report
}

test('every bus approach has a signal plan with a green phase for its lane', () => {
  const plans = new Map(signals.map(spec => [spec.node, spec]))
  const bad = dataset.routes.flatMap(route => route.signals
    .filter(sig => !plans.get(sig.node)?.phases.some(phase => phase.green > 0 && phase.lanes.includes(sig.laneId)))
    .map(sig => `${route.id}: node ${sig.node} lane ${sig.laneId}`))
  assert.deepEqual(bad, [], 'rerun scripts/export-bus-signals.mjs')
})

test('fleet sizes: every line runs 3× the old fleet, headway ≤ 7.5 min', () => {
  for (const route of dataset.routes) {
    assert.ok(route.busCount >= 9, `${route.code} ${route.busCount} buses`)
    assert.ok(route.headwaySec <= 450, `${route.code} headway ${route.headwaySec}s`)
  }
  assert.equal(signals.length > 80, true)
})

test(`all lines, ${HOURS} h: no bus stalls, every stop served, timetable holds`, () => {
  const fleet = createBusFleet(dataset, signals, T0)
  assert.equal(fleet.buses.length, dataset.routes.reduce((n, r) => n + r.busCount, 0))
  const report = run(fleet, HOURS * 3600)
  const problems = []
  for (const line of fleet.lines) {
    const buses = fleet.buses.filter(bus => bus.line === line)
    const served = new Set(buses.flatMap(bus => [...report.get(bus).stops]))
    if (served.size !== line.stops.length) problems.push(`${line.code}: served ${served.size}/${line.stops.length} stops`)
    for (const bus of buses) {
      const r = report.get(bus)
      if (r.maxStill > 60) problems.push(`${bus.id}: stood still ${r.maxStill.toFixed(0)} s outside stops/lights`)
      if (r.maxLate > 420 || r.minLate < -420) problems.push(`${bus.id}: lateness ${r.minLate.toFixed(0)}..${r.maxLate.toFixed(0)} s`)
      const expected = (line.total / loopSec(line)) * HOURS * 3600
      if (r.dist < expected * 0.85) problems.push(`${bus.id}: drove ${(r.dist / 1000).toFixed(1)} km, timetable ${(expected / 1000).toFixed(1)} km`)
    }
  }
  console.log(`[bus-fleet] ${fleet.buses.length} buses × ${HOURS} h: ghosts ${fleet.stats.ghosts}, watchdog ${fleet.stats.watchdog}, resyncs ${fleet.stats.resyncs}`)
  assert.deepEqual(problems, [])
  assert.equal(fleet.stats.watchdog, 0, 'watchdog should never be needed without players')
  assert.equal(fleet.stats.resyncs, 0)
})

test('a player standing in front of a bus holds it a few seconds, never forever', () => {
  const fleet = createBusFleet(dataset, signals, T0)
  const bus = fleet.buses.find(b => b.mode === 'run' && b.line.id === '11')
  // 站在车头前路中间不走的玩家；车绕过去（穿过去）以后又跑到它前面站着（最坏情况）
  const players = [{x: 0, z: 0}]
  const standAhead = () => { players[0].x = bus.x + bus.ux * 25; players[0].z = bus.z + bus.uz * 25 }
  standAhead()
  let held = 0, maxHeld = 0, start = bus.s, travelled = 0, last = bus.s, ghosting = false
  for (let t = 0; t < 300; t += DT) {
    fleet.step(DT, T0 + t, {players})
    held = bus.motion === 5 && bus.v < 0.05 ? held + DT : 0
    maxHeld = Math.max(maxHeld, held)
    travelled += ((bus.s - last) % bus.line.total + bus.line.total) % bus.line.total; last = bus.s
    if (bus.ghostM > 0) ghosting = true
    else if (ghosting) { ghosting = false; standAhead() }
  }
  assert.ok(maxHeld > 3, `bus should stop for the player (held ${maxHeld.toFixed(1)} s)`)
  assert.ok(maxHeld <= BUS_FLEET.playerWaitSec + 1, `held ${maxHeld.toFixed(1)} s`)
  assert.ok(travelled > 300, `bus kept going (${travelled.toFixed(0)} m from ${start.toFixed(0)})`)
})

test('boarding hold keeps the doors open, capped', () => {
  const fleet = createBusFleet(dataset, signals, T0)
  let bus = null, open = 0, t = 0
  for (; t < 600 && !bus; t += DT) {
    fleet.step(DT, T0 + t)
    bus = fleet.buses.find(b => b.doorPhase === 'open') ?? null
  }
  assert.ok(bus)
  const t0 = T0 + t
  for (let t = 0; t < 60; t += DT) {
    fleet.step(DT, t0 + t, {hold: b => b === bus})
    if (bus.mode === 'dwell' && bus.door > 0.5) open += DT
  }
  assert.ok(open > BUS_FLEET.dwellMinSec + 5, `door open ${open.toFixed(1)} s`)
  assert.equal(bus.mode, 'run', 'hold is capped, bus left')
})

test('wire encoding round-trips', () => {
  const fleet = createBusFleet(dataset, signals, T0)
  fleet.step(DT, T0)
  for (const bus of fleet.buses.slice(0, 20)) {
    const d = decodeBus(JSON.parse(JSON.stringify(encodeBus(bus))))
    assert.equal(d.index, bus.index)
    assert.ok(Math.abs(d.s - bus.s) < 0.06)
    assert.equal(d.next, bus.next)
  }
  assert.equal(decodeBus(['x']), null)
  assert.equal(typeof fleetKey(dataset), 'string')
})
