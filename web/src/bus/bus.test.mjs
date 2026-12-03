import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { BusRoutePolyline, createPolylineSample } from './polyline.ts'
import {
  BUS_STOP_TOLERANCE_M,
  createRouteFleet,
  estimateStopEtaSec,
  scheduledBusS,
  stepRouteFleet,
} from './schedule.ts'
import { chargeBusFareWithWallet } from './payment.ts'
import { createBusGroundPose, updateBusGrounding } from './grounding.ts'
import { createBusAnnouncer, stopClipId } from './announcer.ts'
import { BUS_FARE_YUAN, BUS_HALF_LENGTH_M } from './types.ts'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const dataset = JSON.parse(fs.readFileSync(path.join(__dirname, 'routes-data.json'), 'utf8'))

test('baked dataset: fifteen real lines, stop alignment <= 0.30m and clean elevations (IDOK-811)', () => {
  assert.equal(dataset.version, 2)
  assert.deepEqual(dataset.routes.map(r => r.id), ['1', '2', '3', '9', '10', '11', '16', '24', '91', '100', '88', '85', 'K2', '65', '13'])
  const source = JSON.parse(fs.readFileSync(path.join(__dirname, '../../../pipeline/bus-routes/source.json'), 'utf8'))
  const signs = JSON.parse(fs.readFileSync(path.join(__dirname, '../../../public/street-furniture/bus-stops.json'), 'utf8')).stops

  const bare = name => name.replace(/[（(].*?[)）]/g, '')
  for (const route of dataset.routes) {
    assert.ok(route.totalLength > 15000, `route ${route.id} should be > 15km`)
    // Every stop stands at a sign that really is drawn, in the order of the real timetable.
    for (const st of route.stops) assert.deepEqual([st.poleX, st.poleZ], signs[st.stopId].slice(0, 2), `${route.id} ${st.name}`)
    const spec = source.routes.find(r => r.id === route.id)
    const order = [...spec.outbound, ...spec.inbound].map(bare)
    let at = 0
    for (const st of route.stops) {
      const found = order.indexOf(bare(st.name), at)
      assert.ok(found >= 0, `route ${route.id}: ${st.name} out of order`)
      at = found + 1
    }
    assert.ok(route.stops.length >= order.length - 4, `route ${route.id} lost stops`)
    // 13路 runs the eastern suburbs (金鸡岭—尧山) with no signalised junction in the open region.
    if (route.id !== '13') assert.ok(route.signals.length >= 1, `route ${route.id} should keep external intersection entry signals`)
    // Verify no consecutive internal signals from the same signal group remain within 65m
    for (let i = 0; i < route.signals.length; i++) {
      const a = route.signals[i]
      const b = route.signals[(i + 1) % route.signals.length]
      if (a !== b && a.group !== undefined && a.group === b.group) {
        let cyc = Math.abs(b.s - a.s)
        if (cyc > route.totalLength * 0.5) cyc = route.totalLength - cyc
        assert.ok(cyc >= 65, `route ${route.id} retains internal signal pair at group ${a.group} (${cyc.toFixed(1)}m)`)
      }
    }
    for (const st of route.stops) {
      assert.ok(
        (st.longErrM ?? 0) <= 0.3,
        `route ${route.id} stop ${st.name} longitudinal error ${st.longErrM}m exceeds ±0.30m`,
      )
    }
    // Check no cliff-like baked elevation spikes (> 3.5m step between adjacent vertices)
    const pts = route.points
    for (let i = 0; i + 5 < pts.length; i += 3) {
      const dy = Math.abs(pts[i + 4] - pts[i + 1])
      // Straight stretches are stored as one segment, so judge the grade, not the step (13路 climbs the real 尧山 road at up to ~14%).
      const run = Math.hypot(pts[i + 3] - pts[i], pts[i + 5] - pts[i + 2])
      assert.ok(dy < Math.max(3.5, run * 0.15), `route ${route.id} elevation jump ${dy}m at vertex ${i / 3}`)
    }
  }
})

test('polyline sampler wraps cleanly and pulls smoothly into stop bay', () => {
  const poly = new BusRoutePolyline(dataset.routes[1])
  const sample = createPolylineSample()
  const stop0 = poly.route.stops[0]

  // At exact stop arc-length, bay offset equals baked bayOffset and heading is unit-length
  poly.sample(stop0.s, sample)
  assert.ok(Math.abs(sample.bayOffset - stop0.bayOffset) < 0.05)
  assert.ok(Math.abs(Math.hypot(sample.ux, sample.uz) - 1) < 1e-6)
  assert.ok(Number.isFinite(sample.x) && Number.isFinite(sample.y) && Number.isFinite(sample.z))

  // Far from any stop, bay offset returns to 0
  const midS = poly.wrap(stop0.s + 120)
  assert.equal(poly.bayOffsetAt(midS), 0)

  // Wrap negative & > totalLength
  const a = createPolylineSample()
  const b = createPolylineSample()
  poly.sample(-10, a)
  poly.sample(poly.totalLength - 10, b)
  assert.ok(Math.hypot(a.x - b.x, a.z - b.z) < 1e-4)
})

test('bus approaches stop smoothly, halts within ±0.30m, cycles doors, and departs cleanly', () => {
  const poly = new BusRoutePolyline(dataset.routes[1])
  const fleet = createRouteFleet(poly, 1000)
  const bus = fleet[0]
  const stop = poly.route.stops[1]

  // Place bus 55m before stop 1 moving at cruise speed
  bus.s = poly.wrap(stop.s - 55)
  bus.speed = poly.route.cruiseSpeedMs
  bus.atStopIndex = -1
  bus.nextStopIndex = 1
  bus.lastDepartedStopIndex = -1
  bus.doorPhase = 'closed'
  bus.frontDoorOpen = 0
  bus.rearDoorOpen = 0
  poly.sample(bus.s, bus.pose)

  let stoppedError = Infinity
  let sawDoorFullOpen = false
  let departed = false
  let epoch = 1000

  for (let step = 0; step < 500; step++) {
    epoch += 0.1
    stepRouteFleet([bus], 0.1, epoch)
    if (bus.atStopIndex === 1) {
      const err = Math.abs(poly.signedDist(stop.s, bus.s))
      stoppedError = Math.min(stoppedError, err)
      if (bus.frontDoorOpen >= 0.99 && bus.rearDoorOpen >= 0.99) sawDoorFullOpen = true
    } else if (sawDoorFullOpen && bus.speed > 1.0) {
      departed = true
      break
    }
  }

  assert.ok(stoppedError <= BUS_STOP_TOLERANCE_M, `stop error ${stoppedError}m exceeds ${BUS_STOP_TOLERANCE_M}m`)
  assert.equal(sawDoorFullOpen, true, 'doors should open completely while dwelling')
  assert.equal(departed, true, 'bus should close doors and depart after dwell')
  assert.equal(bus.frontDoorOpen, 0, 'front door must be closed while cruising')
  assert.equal(bus.nextStopIndex, 2, 'next stop index should advance after departure')
})

test('bus obeys red traffic signal at stop line and yields to ahead obstacle without deadlock', () => {
  const poly = new BusRoutePolyline(dataset.routes[1])
  const sig = poly.route.signals[0]
  const fleet = createRouteFleet(poly, 0)
  const bus = fleet[0]

  // Place bus so its front bumper starts 35m before traffic signal stop line
  bus.s = poly.wrap(sig.stopLineS - BUS_HALF_LENGTH_M - 35)
  bus.speed = 9.0
  bus.atStopIndex = -1
  bus.committedSignalNode = -1
  bus.nextStopIndex = poly.nextStopIndex(bus.s, 0.5)
  poly.sample(bus.s, bus.pose)

  let red = true
  const env = {
    signalColor: (node, laneId) => (node === sig.node && laneId === sig.laneId ? (red ? 'red' : 'green') : 'green'),
  }

  for (let i = 0; i < 140; i++) {
    stepRouteFleet([bus], 0.1, i * 0.1, env)
  }
  assert.ok(bus.speed < 0.1, `bus must halt at red light, speed=${bus.speed}`)
  assert.equal(bus.motion, 'signal_wait')
  const frontS = poly.wrap(bus.s + BUS_HALF_LENGTH_M)
  const frontBehindLineM = poly.signedDist(frontS, sig.stopLineS)
  assert.ok(
    frontBehindLineM >= 0 && frontBehindLineM <= 3.0,
    `bus front bumper must stop cleanly behind stopLineS: behind=${frontBehindLineM.toFixed(2)}m`,
  )

  // Switch light green -> bus accelerates cleanly
  red = false
  for (let i = 0; i < 60; i++) {
    stepRouteFleet([bus], 0.1, 12 + i * 0.1, env)
  }
  assert.ok(bus.speed > 4.0, `bus should resume on green light, speed=${bus.speed}`)

  // Ahead obstacle check -> bus brakes smoothly without moving backwards
  let obstacleDist = 9.0
  const obsEnv = { aheadObstacleDistance: () => obstacleDist }
  for (let i = 0; i < 80; i++) {
    stepRouteFleet([bus], 0.1, 20 + i * 0.1, obsEnv)
  }
  assert.ok(bus.speed < 0.25 || bus.motion === 'traffic_wait', 'bus should yield to ahead obstacle')
  obstacleDist = Infinity
  for (let i = 0; i < 50; i++) {
    stepRouteFleet([bus], 0.1, 30 + i * 0.1, obsEnv)
  }
  assert.ok(bus.speed > 3.5, 'bus should accelerate once obstacle clears')
})

test('30-minute soak test across every bus: zero NaN, zero stall, stable headway', () => {
  const fleets = dataset.routes.map(route => {
    const poly = new BusRoutePolyline(route)
    return { poly, fleet: createRouteFleet(poly, 5000) }
  })

  const totalMoved = new Map()
  const prevS = new Map()
  for (const { fleet } of fleets) {
    for (const b of fleet) {
      totalMoved.set(b.id, 0)
      prevS.set(b.id, b.s)
    }
  }

  // 1800 seconds (30 minutes) at 0.1s fixed steps = 18,000 steps per route
  let epoch = 5000
  const dt = 0.1
  for (let step = 0; step < 18000; step++) {
    epoch += dt
    for (const { poly, fleet } of fleets) {
      stepRouteFleet(fleet, dt, epoch)
      for (const b of fleet) {
        const moved = poly.forwardDist(prevS.get(b.id), b.s)
        totalMoved.set(b.id, totalMoved.get(b.id) + moved)
        prevS.set(b.id, b.s)
        if (step % 600 === 0) {
          assert.ok(Number.isFinite(b.s) && Number.isFinite(b.speed) && Number.isFinite(b.pose.x))
          assert.ok(b.speed >= 0 && b.speed <= 16)
        }
      }
    }
  }

  // Every bus must cover > 8 km in 30 minutes (proving zero deadlock or stall) and stay separated
  for (const { poly, fleet } of fleets) {
    for (const b of fleet) {
      const dist = totalMoved.get(b.id)
      assert.ok(dist > 8000, `${b.id} only moved ${dist.toFixed(0)}m in 30 minutes`)
    }
    const eta = estimateStopEtaSec(fleet, 0)
    assert.ok(Number.isFinite(eta.etaSec) && eta.etaSec <= poly.route.headwaySec * 1.5 + 120, `route ${poly.route.id} ETA=${eta.etaSec}s too high`)
    // Verify deterministic schedule helper is periodic and bounded
    const s0 = scheduledBusS(poly, 0, 5000)
    const s1 = scheduledBusS(poly, 0, 5000 + poly.route.headwaySec * poly.route.busCount)
    assert.ok(Math.abs(poly.signedDist(s0, s1)) < 0.01)
  }
})

test('4-wheel grounding matches sloped roadway within <= 0.05m and rejects river-bed spikes', () => {
  const pose = createBusGroundPose(153)
  // Gentle 3% uphill slope along +Z: y(x, z) = 153 + 0.03 * z
  const slopeSampler = (_x, z) => 153 + 0.03 * z
  for (let i = 0; i < 40; i++) {
    updateBusGrounding(0, 10, 0, 153.3, 0.05, true, slopeSampler, pose)
  }
  const expectedY = 153 + 0.03 * (10 + (2.38 - 2.6) * 0.5)
  assert.ok(Math.abs(pose.y - expectedY) <= 0.05, `grounding error ${Math.abs(pose.y - expectedY)}m > 0.05m`)
  assert.ok(pose.pitch < -0.02 && pose.pitch > -0.04, `uphill pitch should tilt nose up (negative X rot), got ${pose.pitch}`)

  // River-bed spike (-12m sudden dip) must be rejected cleanly
  const spikeSampler = () => 140
  updateBusGrounding(0, 10, 0, 153.3, 0.05, true, spikeSampler, pose)
  assert.ok(Math.abs(pose.y - 153.3) < 0.25, 'wild elevation spike must be rejected')
})

test('atomic bus fare payment follows 6-step contract: service ledger, idempotent replay, insufficient funds, persist failure', () => {
  function makeWallet(initialMoney, persistOk = true) {
    let save = { money: initialMoney, updatedAt: 0, economy: { txHistoryRing: [] } }
    let committedMoney = initialMoney
    const events = []
    return {
      get save() { return save },
      get committedMoney() { return committedMoney },
      events,
      backend: {
        getBalance: () => committedMoney,
        getSnapshot: () => save,
        cloneSnapshot: s => JSON.parse(JSON.stringify(s)),
        persist: next => {
          if (!persistOk) return false
          save = next
          return true
        },
        commitMoney: m => { committedMoney = m },
        emitMoneyChange: (delta, balance, reason, txId) => events.push({ delta, balance, reason, txId }),
      },
    }
  }

  // 1. Happy path: deducts exactly ¥2 as kind='service'
  const w1 = makeWallet(10)
  const r1 = chargeBusFareWithWallet(
    { routeId: '2', stopId: 94, fareYuan: BUS_FARE_YUAN, idempotencyKey: 'board-1' },
    w1.backend,
    1700000000000,
  )
  assert.equal(r1.ok, true)
  assert.equal(r1.code, 'OK')
  assert.equal(r1.charged, 2)
  assert.equal(r1.balanceAfter, 8)
  assert.equal(w1.committedMoney, 8)
  assert.equal(w1.save.economy.txHistoryRing.length, 1)
  assert.equal(w1.save.economy.txHistoryRing[0].kind, 'service')
  assert.equal(w1.events.length, 1)
  assert.equal(w1.events[0].delta, -2)

  // 2. Idempotent replay: same key must NOT deduct twice
  const r2 = chargeBusFareWithWallet(
    { routeId: '2', stopId: 94, fareYuan: BUS_FARE_YUAN, idempotencyKey: 'board-1' },
    w1.backend,
    1700000000500,
  )
  assert.equal(r2.ok, true)
  assert.equal(r2.code, 'IDEMPOTENT_REPLAY')
  assert.equal(r2.charged, 0)
  assert.equal(w1.committedMoney, 8)
  assert.equal(w1.save.economy.txHistoryRing.length, 1)

  // 3. Insufficient funds: hard block, never negative
  const w2 = makeWallet(1)
  const r3 = chargeBusFareWithWallet(
    { routeId: '11', stopId: 137, fareYuan: BUS_FARE_YUAN, idempotencyKey: 'board-poor' },
    w2.backend,
    1700000001000,
  )
  assert.equal(r3.ok, false)
  assert.equal(r3.code, 'INSUFFICIENT_FUNDS')
  assert.equal(r3.deficit, 1)
  assert.equal(w2.committedMoney, 1)

  // 4. Persist failure: zero dirty in-memory state
  const w3 = makeWallet(20, false)
  const r4 = chargeBusFareWithWallet(
    { routeId: '11', stopId: 137, fareYuan: BUS_FARE_YUAN, idempotencyKey: 'board-fail' },
    w3.backend,
    1700000002000,
  )
  assert.equal(r4.ok, false)
  assert.equal(r4.code, 'PERSIST_FAILED')
  assert.equal(w3.committedMoney, 20)
  assert.equal(w3.events.length, 0)
})

test('buses far from the player follow the timetable and wake up where it puts them (IDOK-811)', () => {
  const poly = new BusRoutePolyline(dataset.routes[1])
  const fleet = createRouteFleet(poly, 5000)
  let near = false
  const env = { isNearPlayer: bus => near && bus.slotIndex === 0 }
  let epoch = 5000
  for (let i = 0; i < 3000; i++) stepRouteFleet(fleet, 0.1, (epoch += 0.1), env)
  for (const b of fleet) {
    assert.equal(b.coasting, true)
    assert.ok(Math.abs(poly.signedDist(scheduledBusS(poly, b.slotIndex, epoch), b.s)) < 5, `${b.id} off its timetable`)
  }
  near = true
  const before = fleet[0].s
  stepRouteFleet(fleet, 0.1, (epoch += 0.1), env)
  assert.equal(fleet[0].coasting, false)
  assert.ok(Math.abs(poly.signedDist(before, fleet[0].s)) < 2, 'no jump when it wakes up')
  assert.equal(fleet[1].coasting, true)
})

test('CPU frame budget: one busy place costs under 0.6ms, buses elsewhere only follow the timetable', () => {
  const fleets = dataset.routes.map(route => {
    const poly = new BusRoutePolyline(route)
    return {
      poly,
      fleet: createRouteFleet(poly, 8000),
      grounds: Array.from({ length: route.busCount }, () => createBusGroundPose(153)),
    }
  })
  const flatSampler = (_x, _z, hintY) => hintY
  // 十字街：八条线经过，最坏的地方
  const env = { isNearPlayer: bus => Math.hypot(bus.pose.x + 939, bus.pose.z + 38) < 500 }

  // Warm up JIT
  for (let i = 0; i < 60; i++) {
    for (const item of fleets) {
      stepRouteFleet(item.fleet, 1 / 60, 8000 + i / 60, env)
      for (let k = 0; k < item.fleet.length; k++) {
        const b = item.fleet[k]
        if (b.coasting) continue
        updateBusGrounding(b.pose.x, b.pose.z, b.pose.yaw, b.pose.y, 1 / 60, k < 2, flatSampler, item.grounds[k])
      }
    }
  }

  const frames = 600
  const t0 = performance.now()
  for (let i = 0; i < frames; i++) {
    for (const item of fleets) {
      stepRouteFleet(item.fleet, 1 / 60, 8010 + i / 60, env)
      for (let k = 0; k < item.fleet.length; k++) {
        const b = item.fleet[k]
        if (b.coasting) continue
        updateBusGrounding(b.pose.x, b.pose.z, b.pose.yaw, b.pose.y, 1 / 60, k < 2, flatSampler, item.grounds[k])
      }
    }
  }
  const avgMs = (performance.now() - t0) / frames
  assert.ok(avgMs < 0.6, `bus sim+grounding avg ${avgMs.toFixed(3)}ms/frame exceeds 0.6ms budget`)
})

test('stop bay offsets stay within safe kerb clearance (no bollard clipping at narrow stops)', () => {
  for (const route of dataset.routes) {
    for (const st of route.stops) {
      assert.ok(st.bayOffset >= 0 && st.bayOffset <= 1.25, `stop ${st.name} bayOffset ${st.bayOffset}m out of safe range`)
      if (st.stopId === 125 || st.stopId === 101) {
        assert.equal(st.bayOffset, 0, `narrow stop ${st.name} must keep bayOffset=0 to avoid bollards`)
      }
    }
  }
})

test('Guilin bus voice audio covers every stop, route welcome and shared phrase', () => {
  const audioDir = path.resolve(__dirname, '../../../public/audio/bus')
  const required = new Set(['psa-guilin', 'say-next', 'say-chime', 'say-arrived'])
  const names = new Map()
  for (const route of dataset.routes) {
    required.add(`welcome-${route.id}`)
    for (const st of route.stops) {
      const id = stopClipId(st.name)
      assert.equal(names.get(id) ?? st.name, st.name, 'two stop names share a clip id')
      names.set(id, st.name)
      required.add(id)
    }
  }
  for (const clipId of required) {
    const file = path.join(audioDir, `${clipId}.mp3`)
    assert.ok(fs.existsSync(file), `missing generated bus audio file: ${clipId}.mp3`)
    assert.ok(fs.statSync(file).size > 1_000, `audio clip ${clipId}.mp3 unexpectedly small`)
  }
  assert.equal(fs.readdirSync(audioDir).length, required.size, 'no leftover clips')
})

test('bus announcer queues welcome + Guilin PSA sequentially, deduplicates, and preempts on urgent arrival', () => {
  const created = []
  const prevAudio = globalThis.Audio
  class MockAudio {
    constructor(src) {
      this.src = src
      this.preload = ''
      this.volume = 1
      this.currentTime = 0
      this.paused = true
      this.onended = null
      this.onerror = null
      this.playCalls = 0
      created.push(this)
    }
    play() {
      this.paused = false
      this.playCalls++
      return Promise.resolve()
    }
    pause() {
      this.paused = true
    }
  }

  globalThis.Audio = MockAudio
  try {
    const announcer = createBusAnnouncer()
    // 1. Boarding plays route welcome immediately and queues Guilin PSA behind it
    announcer.announceBoard('2')
    let snap = announcer.getSnapshot()
    assert.equal(snap.currentClip, 'welcome-2')
    assert.equal(snap.queueLength, 1)
    assert.equal(snap.playedCount, 1)

    // 2. Duplicate enqueue is ignored; next-stop queues cleanly behind PSA
    assert.equal(announcer.announcePsa(), false)
    assert.equal(announcer.announceNextStop('象山公园'), true)
    assert.equal(announcer.getSnapshot().queueLength, 2)

    // 3. Urgent arrival immediately interrupts current playback and clears stale queue
    assert.equal(announcer.announceArrival('象山公园'), true)
    snap = announcer.getSnapshot()
    assert.equal(snap.currentClip, 'say-chime')
    assert.equal(snap.queueLength, 0, 'stale queue cleared; the rest of the announcement follows when the chime ends')
    assert.equal(snap.playedCount, 2)
    assert.equal(created[0].paused, true, 'previous audio must pause on urgent preemption')

    // 4. Stopping clears active playback cleanly
    announcer.stop()
    assert.equal(announcer.getSnapshot().currentClip, null)
    assert.equal(announcer.getSnapshot().queueLength, 0)
    announcer.dispose()
  } finally {
    if (prevAudio === undefined) delete globalThis.Audio
    else globalThis.Audio = prevAudio
  }
})

