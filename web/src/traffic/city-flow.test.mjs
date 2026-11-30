import test from 'node:test'
import assert from 'node:assert/strict'
import {existsSync, readFileSync} from 'node:fs'
import {dirname, join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {gunzipSync} from 'node:zlib'

if (typeof globalThis.addEventListener !== 'function') globalThis.addEventListener = () => {}
if (typeof globalThis.matchMedia !== 'function') globalThis.matchMedia = () => ({matches: false})

import {
  computeStreetQuota,
  sampleCityTide,
  sampleSpatialHeat,
  stepSmoothedValue,
} from './city-flow-profile.ts'
import {
  FLOW_DESKTOP_ACTORS,
  FLOW_MOBILE_ACTORS,
  MAX_ACTORS,
  MOBILE_ACTORS,
  Traffic,
  VISIBLE_SPAWN_MIN,
} from './sim.ts'
import {selectCrowdWalkers} from './crowd-thinning.ts'
import {isPointInQuietZone} from '../game/quiet-zones.ts'

const {
  DESKTOP_MAX_SKELETONS,
  DESKTOP_RIDER_LIMIT,
  MOBILE_MAX_SKELETONS,
  MOBILE_RIDER_LIMIT,
  selectWithinSkeletonBudget,
} = await import('./rider-pool.ts')

const root = join(dirname(fileURLToPath(import.meta.url)), '../../..')

function makeRng(seed = 64099) {
  let s = seed >>> 0
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0
    return s / 2 ** 32
  }
}

test('spatial heat gradient distinguishes Guilin core commercial/pedestrian hubs from quiet outskirts', () => {
  const zhengyang = sampleSpatialHeat(-624, -75)
  const shizijie = sampleSpatialHeat(-879.8, -169.6)
  const jiefang = sampleSpatialHeat(-200, 35)
  const outskirts = sampleSpatialHeat(2500, 2500)

  assert.equal(zhengyang.inPedestrianCore, true)
  assert.ok(zhengyang.pedBoost > 2.0, `Zhengyang pedBoost expected >2.0, got ${zhengyang.pedBoost}`)
  assert.ok(shizijie.pedBoost > 1.7 && shizijie.motorBoost > 1.3)
  assert.ok(jiefang.motorBoost > 1.6, `Jiefang arterial motorBoost expected >1.6, got ${jiefang.motorBoost}`)
  assert.equal(outskirts.pedBoost, 1)
  assert.equal(outskirts.motorBoost, 1)
  assert.equal(outskirts.inPedestrianCore, false)
})

test('24h Guilin diurnal tide and weather modulation follow real urban rhythm', () => {
  const nightArterial = sampleCityTide(2.5, 'clear', 'arterial_bridge')
  const amRushArterial = sampleCityTide(8.1, 'clear', 'arterial_bridge')
  const pmRushArterial = sampleCityTide(18.0, 'clear', 'arterial_bridge')
  const eveningMall = sampleCityTide(20.5, 'clear', 'pedestrian_mall')
  const eveningNormal = sampleCityTide(20.5, 'clear', 'residential_alley')
  const rainEveningMall = sampleCityTide(18.0, 'rain', 'pedestrian_mall')
  const clearEveningMall = sampleCityTide(18.0, 'clear', 'pedestrian_mall')

  assert.ok(amRushArterial.motorFactor > nightArterial.motorFactor * 3.5)
  assert.ok(pmRushArterial.motorFactor > nightArterial.motorFactor * 4.0)
  assert.ok(amRushArterial.scooterShare >= 0.45 && pmRushArterial.scooterShare >= 0.48)
  assert.ok(nightArterial.scooterShare <= 0.3)
  // Nightlife: Zhengyang / waterfront stays lively around 20:30 while regular streets cool down
  assert.ok(eveningMall.pedFactor > eveningNormal.pedFactor * 1.5)
  // Rain reduces pedestrians & scooter share while nudging walk speed faster
  assert.ok(rainEveningMall.pedFactor < clearEveningMall.pedFactor * 0.65)
  assert.ok(rainEveningMall.scooterShare < clearEveningMall.scooterShare - 0.05)
  assert.ok(rainEveningMall.pedSpeedFactor > 1.05)
})

test('quota computation keeps alleys motor-free and scales smoothly with length and tide', () => {
  const baseRules = {carMin: 1, carMax: 2, personMin: 3, personMax: 6}
  const alley = computeStreetQuota({
    street: '@walk:alley',
    primaryCls: 'tertiary',
    motorLenM: 0,
    walkLenM: 220,
    midX: 1800,
    midZ: 1800,
    isWalkGraphOnly: true,
    mobile: false,
    rules: baseRules,
    hour: 18,
    weather: 'clear',
  })
  const trunkPeak = computeStreetQuota({
    street: '中山中路',
    primaryCls: 'trunk',
    motorLenM: 380,
    walkLenM: 360,
    midX: -968,
    midZ: 100,
    isWalkGraphOnly: false,
    mobile: false,
    rules: baseRules,
    hour: 18,
    weather: 'clear',
  })
  const trunkNight = computeStreetQuota({
    street: '中山中路',
    primaryCls: 'trunk',
    motorLenM: 380,
    walkLenM: 360,
    midX: -968,
    midZ: 100,
    isWalkGraphOnly: false,
    mobile: false,
    rules: baseRules,
    hour: 2.5,
    weather: 'clear',
  })

  assert.equal(alley.motorTarget, 0, 'alley must remain strictly motor-free')
  assert.ok(alley.pedTarget >= 1 && alley.pedTarget <= 6)
  assert.ok(trunkPeak.motorTarget > trunkNight.motorTarget * 2)
  assert.ok(trunkPeak.pedTarget > trunkNight.pedTarget * 2)
  assert.ok(trunkPeak.priority > alley.priority)
  assert.ok(stepSmoothedValue(1.0, 2.0, 1, 10) > 1.05 && stepSmoothedValue(1.0, 2.0, 1, 10) < 1.2)
})

test('legacy actor cap constants are preserved and FLOW caps respect IDOK-672 mobile load ceiling', () => {
  assert.equal(MAX_ACTORS, 100)
  assert.equal(MOBILE_ACTORS, 56)
  assert.ok(FLOW_DESKTOP_ACTORS > MAX_ACTORS)
  assert.ok(FLOW_MOBILE_ACTORS > MOBILE_ACTORS && FLOW_MOBILE_ACTORS <= 68)
  assert.equal(DESKTOP_RIDER_LIMIT, 8)
  assert.equal(MOBILE_RIDER_LIMIT, 4)
  assert.equal(DESKTOP_MAX_SKELETONS, 16)
  assert.equal(MOBILE_MAX_SKELETONS, 8)
})

test('Step 1-C frustum LOD prioritizes visible walkers/riders and retains 12m/16m omni ring + hysteresis', () => {
  const walkers = [
    {id: 'behind_far', x: 0, y: 0, z: -25, kind: 'person', down: 0},
    {id: 'behind_near', x: 0, y: 0, z: -8, kind: 'person', down: 0},
    {id: 'front_mid', x: 0, y: 0, z: 35, kind: 'person', down: 0},
    {id: 'front_far_out', x: 0, y: 0, z: 110, kind: 'person', down: 0},
  ]
  const isVisible = a => a.z > 0
  const {near} = selectCrowdWalkers(walkers, 0, 0, 0, 140, 2, null, {
    isVisible,
    nearOmniRadius: 12,
    visibleRange: 90,
    hysteresisM: 6,
  })
  assert.deepEqual(
    near.map(a => a.id),
    ['front_mid', 'behind_near'],
    'must pick visible front walker first, then <12m behind walker, dropping >12m behind & >90m front',
  )

  const riders = [
    {id: 'duty_behind', x: 0, y: 0, z: -40, yaw: 0, speed: 0, scale: 1, down: 0, kind: 'scooter', dutyState: 'pulled_over'},
    {id: 'knocked_behind', x: 0, y: 0, z: -45, yaw: 0, speed: 0, scale: 1, down: 0, kind: 'scooter', knock: {phase: 'air'}},
    {id: 'behind_far', x: 0, y: 0, z: -30, yaw: 0, speed: 4, scale: 1, down: 0, kind: 'scooter'},
    {id: 'front_mid', x: 0, y: 0, z: 35, yaw: 0, speed: 4, scale: 1, down: 0, kind: 'scooter'},
    {id: 'behind_near', x: 0, y: 0, z: -10, yaw: 0, speed: 4, scale: 1, down: 0, kind: 'scooter'},
  ]
  const sel = selectWithinSkeletonBudget(riders, {x: 0, z: 0}, true, () => false, {
    isVisible: r => r.z > 0,
    nearOmniRadius: 16,
    hysteresisM: 6,
  })
  assert.deepEqual(
    sel.selected.map(r => r.id),
    ['duty_behind', 'knocked_behind', 'front_mid', 'behind_near'],
    'duty & knocked riders always tier 0, then visible front rider, then <16m behind rider; >16m behind skipped',
  )
})

test('Step 1-B walkGraph activates synthetic pedestrian mall with branching & dead-end pause turn', () => {
  // Synthetic pedestrian mall near Zhengyang (-620, -60) with a T-branch and dead-end
  const graph = {
    nodes: [
      {id: 1, x: -620, y: 155, z: -80},
      {id: 2, x: -620, y: 155, z: -60},
      {id: 3, x: -620, y: 155, z: -40},
      {id: 4, x: -605, y: 155, z: -60},
    ],
    lanes: [],
    walks: [
      [1, 2, 0, 101],
      [2, 3, 0, 102],
      [2, 4, 0, 103],
    ],
    signals: [],
    quiet: [],
  }
  const sim = new Traffic(graph, makeRng(101), FLOW_DESKTOP_ACTORS, undefined, () => [], {
    enabled: true,
    walkGraph: true,
    initialHour: 18,
    initialWeather: 'clear',
  })
  const cam = {x: -620, y: 156, z: -60}
  for (let i = 0; i < 400; i++) sim.step(0.05, cam)
  const diag = sim.getCityFlowDiagnostics()
  assert.ok(diag.walkGraphAccepted >= 3, `expected walkGraph edges accepted, got ${diag.walkGraphAccepted}`)
  assert.ok(sim.actors.length >= 4, `expected pedestrian mall walkers spawned, got ${sim.actors.length}`)
  assert.ok(sim.actors.every(a => a.kind === 'person'), 'pedestrian mall walkGraph spawns zero motors')
  assert.ok(sim.transitions > 0, 'walkers should branch and turn smoothly instead of freezing at dead-ends')
})

test('B1 negative: walkGraph strictly rejects tertiary/residential carriageways and kind=0 asphalt while snapping alleys to kind=1 sidewalks', () => {
  const graph = {
    nodes: [
      {id: 1, x: 0, y: 155, z: 0},
      {id: 2, x: 80, y: 155, z: 0},
      {id: 3, x: 0, y: 155, z: 30},
      {id: 4, x: 80, y: 155, z: 30},
    ],
    lanes: [
      // Tertiary road with baked kind=1 sidewalks at z=±9m (like 依仁路)
      {id: 501, from: 1, to: 2, offset: 1.5, width: 3, kind: 'motor', cls: 'tertiary', speedKmh: 30, street: '依仁路'},
      {id: 502, from: 2, to: 1, offset: 1.5, width: 3, kind: 'motor', cls: 'tertiary', speedKmh: 30, street: '依仁路'},
      // Living street with kind=0 wall-to-wall asphalt and NO sidewalk anywhere
      {id: 503, from: 3, to: 4, offset: 0, width: 4, kind: 'motor', cls: 'living_street', speedKmh: 20, street: '无步道窄巷'},
    ],
    walks: [
      // Bad walk directly on tertiary centerline & on living_street carriageway
      [1, 2, 0, 901],
      [3, 4, 0, 902],
    ],
    signals: [],
    quiet: [],
  }
  const surfaceAt = (_x, z) => {
    if (Math.abs(z) <= 6.5) return [0]
    if (Math.abs(z) >= 8.2 && Math.abs(z) <= 10.4) return [1]
    if (Math.abs(z - 30) <= 14) return [0]
    return []
  }
  const sim = new Traffic(graph, makeRng(64011), FLOW_DESKTOP_ACTORS, undefined, surfaceAt, {
    enabled: true,
    walkGraph: true,
    initialHour: 18,
    initialWeather: 'clear',
  })
  const cam = {x: 40, y: 156, z: 10}
  let pedSamples = 0
  for (let i = 0; i < 240; i++) {
    sim.step(0.05, cam)
    for (const a of sim.actors) {
      if (a.kind !== 'person') continue
      pedSamples++
      assert.equal(sim.hitsMotorLane(a.x, a.z, 0.35), false, `B1 violation: pedestrian hit motor lane at z=${a.z.toFixed(2)}`)
      const ks = surfaceAt(a.x, a.z)
      assert.equal(ks.includes(0), false, `B1 violation: pedestrian on kind=0 asphalt at z=${a.z.toFixed(2)}`)
      assert.ok(ks.includes(1), `expected alley walker on real kind=1 sidewalk, got ${JSON.stringify(ks)} at z=${a.z.toFixed(2)}`)
    }
  }
  assert.ok(pedSamples > 50, `expected walkers on Yiren Rd kind=1 sidewalk, got ${pedSamples}`)
})

test('B2 negative: graph.walks honors left/right ±offset and never collapses roadside sidewalks onto carriageway centerline', () => {
  const graph = {
    nodes: [
      {id: 10, x: 0, y: 155, z: 0},
      {id: 11, x: 90, y: 155, z: 0},
    ],
    lanes: [
      {id: 601, from: 10, to: 11, offset: 0, width: 3, kind: 'motor', cls: 'tertiary', speedKmh: 30},
    ],
    walks: [
      [10, 11, -2.5, 701],
      [10, 11, 2.5, 702],
    ],
    signals: [],
    quiet: [],
  }
  const surfaceAt = (_x, z) => (Math.abs(z) <= 1.7 ? [0] : [1])
  const sim = new Traffic(graph, makeRng(64022), FLOW_DESKTOP_ACTORS, undefined, surfaceAt, {
    enabled: true,
    walkGraph: true,
    initialHour: 18,
    initialWeather: 'clear',
  })
  const walkGraphTracks = [...sim.allTracks()].filter(t => t.walkGraph && !t.alleySynth)
  assert.equal(walkGraphTracks.length, 4, 'left (-2.5) and right (+2.5) walks must produce 2 bidirectional pairs (4 tracks)')
  const zSet = new Set(walkGraphTracks.map(t => +t.start.z.toFixed(1)))
  assert.ok(zSet.has(-2.5) && zSet.has(2.5), `expected both z=-2.5 and z=+2.5 tracks, got ${JSON.stringify([...zSet])}`)
  assert.equal(zSet.has(0), false, 'must never collapse offset walks onto z=0 centerline')
  const cam = {x: 45, y: 156, z: 0}
  for (let i = 0; i < 180; i++) {
    sim.step(0.05, cam)
    for (const a of sim.actors) {
      if (a.kind !== 'person') continue
      assert.equal(sim.hitsMotorLane(a.x, a.z, 0.35), false)
      assert.ok(Math.abs(a.z) >= 2.0, `walker drifted toward centerline: z=${a.z.toFixed(2)}`)
    }
  }
})

test('B3 negative: cross-cell inherit never teleports alley walkers to a different alley and preserves matching alleys seamlessly', () => {
  const cellA = {
    nodes: [
      {id: 100, x: 0, y: 155, z: 0},
      {id: 101, x: 60, y: 155, z: 0},
      {id: 102, x: 10, y: 155, z: 40},
      {id: 103, x: 70, y: 155, z: 40},
    ],
    lanes: [
      {id: 8001, from: 100, to: 101, offset: 0, width: 3, kind: 'motor', cls: 'tertiary', speedKmh: 25, street: '老城甲巷'},
      {id: 8002, from: 102, to: 103, offset: 0, width: 3, kind: 'motor', cls: 'tertiary', speedKmh: 25, street: '共享乙巷'},
    ],
    walks: [],
    signals: [],
    quiet: [],
  }
  const cellB = {
    nodes: [
      {id: 200, x: 400, y: 155, z: 400},
      {id: 201, x: 460, y: 155, z: 400},
      {id: 102, x: 10, y: 155, z: 40},
      {id: 103, x: 70, y: 155, z: 40},
    ],
    lanes: [
      // Completely different alley far away, listed first in cellB!
      {id: 9001, from: 200, to: 201, offset: 0, width: 3, kind: 'motor', cls: 'tertiary', speedKmh: 25, street: '远处丙巷'},
      // Shared alley from cellA
      {id: 8002, from: 102, to: 103, offset: 0, width: 3, kind: 'motor', cls: 'tertiary', speedKmh: 25, street: '共享乙巷'},
    ],
    walks: [],
    signals: [],
    quiet: [],
  }
  const opts = {enabled: true, walkGraph: true, initialHour: 18, initialWeather: 'clear'}
  const simA = new Traffic(cellA, makeRng(64033), FLOW_DESKTOP_ACTORS, undefined, undefined, opts)
  const cam = {x: 35, y: 156, z: 20}
  for (let i = 0; i < 160; i++) simA.step(0.05, cam)
  const beforePos = new Map(simA.actors.map(a => [a, {x: a.x, z: a.z, street: a.track.street}]))
  assert.ok(beforePos.size > 0, 'cellA should spawn alley walkers')

  const simB = new Traffic(cellB, makeRng(64034), FLOW_DESKTOP_ACTORS, undefined, undefined, opts)
  simB.inherit(simA)
  simB.step(0.05, cam)
  for (const a of simB.actors) {
    const prev = beforePos.get(a)
    if (!prev) continue
    const jump = Math.hypot(a.x - prev.x, a.z - prev.z)
    assert.ok(jump < 1.5, `B3 violation: inherited actor teleported ${jump.toFixed(1)}m from ${prev.street} to ${a.track.street}`)
    assert.equal(a.track.street, prev.street)
  }
})

test('synthetic ebb-tide runs at full actorLimit, never pops visible near actors, and protects all duty states', () => {
  // Always runs without requiring public/world/roads/graph.json.gz
  const nodes = []
  const walks = []
  for (let i = 0; i < 4; i++) {
    nodes.push({id: i * 2 + 1, x: -624 + (i - 1.5) * 20, y: 155, z: -190})
    nodes.push({id: i * 2 + 2, x: -624 + (i - 1.5) * 20, y: 155, z: 50})
    walks.push([i * 2 + 1, i * 2 + 2, 0, 2000 + i])
  }
  const graph = {nodes, lanes: [], walks, signals: [], quiet: []}
  const cap = 16
  const sim = new Traffic(graph, makeRng(64066), cap, undefined, () => [], {
    enabled: true,
    walkGraph: true,
    initialHour: 18,
    initialWeather: 'clear',
  })
  const cam = {x: -624, y: 156, z: -70}
  const visible = pt => pt.z > cam.z
  for (let i = 0; i < 300; i++) sim.step(0.05, cam, undefined, visible)
  assert.equal(sim.actors.length, cap, 'expected synthetic mall to reach full actorLimit at 18:00 peak')

  // Tag several actors with active duty states to verify ebb-tide never retires them
  const protectedStates = ['fleeing', 'evading', 'cited', 'leaving_with_ticket', 'pulled_over']
  const protectedActors = sim.actors.slice(0, protectedStates.length)
  protectedActors.forEach((a, idx) => {
    const st = protectedStates[idx]
    if (st === 'cited') { a.cited = true; a.ticketReceived = true }
    else a.dutyState = st
  })

  sim.setCityClock(2.5, 'clear')
  let popOutVisibleNear = 0
  let prev = new Set(sim.actors)
  for (let i = 0; i < 500; i++) {
    sim.step(0.05, cam, undefined, visible)
    const cur = new Set(sim.actors)
    for (const a of prev) {
      if (!cur.has(a) && a.scale > 0.5 && visible(a) && Math.hypot(a.x - cam.x, a.z - cam.z) < VISIBLE_SPAWN_MIN) {
        popOutVisibleNear++
      }
    }
    prev = cur
  }
  assert.equal(popOutVisibleNear, 0, 'ebb-tide must never pop out visible near actors')
  assert.ok(sim.getCityFlowDiagnostics().softRetiredCount > 0, 'ebb-tide must retire actors even when starting at full actorLimit')
  assert.ok(sim.actors.length < cap, `expected late-night actors (${sim.actors.length}) < full cap (${cap})`)
  for (const a of protectedActors) {
    assert.equal(Boolean(a.softRetiring), false, `duty-protected actor (${a.dutyState ?? 'cited'}) must never be soft-retired`)
  }
})

test('dead-end turnaround flips actor.dodge to prevent sideways snap', () => {
  const graph = {
    nodes: [{id: 1, x: -620, y: 155, z: -80}, {id: 2, x: -620, y: 155, z: -60}],
    lanes: [],
    walks: [[1, 2, 0, 3001]],
    signals: [],
    quiet: [],
  }
  const sim = new Traffic(graph, makeRng(64077), 4, undefined, () => [], {
    enabled: true,
    walkGraph: true,
    initialHour: 18,
    initialWeather: 'clear',
  })
  const fwd = [...sim.allTracks()].find(t => t.walkGraph && t.dz > 0)
  assert.ok(fwd)
  const actor = {
    track: fwd, dist: fwd.length - 0.1, speed: 1.2, pace: 1.2, kind: 'person', down: 0, dodge: 0.55,
    x: -620 - 0.55, y: 155, z: -60.1, yaw: 0, scale: 1, leaving: false, halfWidth: 0.3, halfLength: 0.3, height: 1.5,
  }
  sim.actors.push(actor)
  const cam = {x: -620, y: 156, z: -70}
  const prevX = -620 - 0.55
  // Step until dwell pause completes and walker reverses onto pairTrack
  for (let i = 0; i < 140; i++) {
    sim.step(0.05, cam)
    if (actor.track === fwd.pairTrack) break
  }
  assert.equal(actor.track, fwd.pairTrack, 'walker should reverse onto pairTrack after dead-end dwell')
  assert.ok(Math.abs(actor.x - prevX) < 0.25, `turnaround snapped laterally: prevX=${prevX.toFixed(2)} nowX=${actor.x.toFixed(2)}`)
})

test('real Guilin graph with cityFlow+walkGraph keeps quiet zones strictly motor-free and populates Zhengyang', () => {
  const graphPath = join(root, 'public/world/roads/graph.json.gz')
  if (!existsSync(graphPath)) return
  const graph = JSON.parse(gunzipSync(readFileSync(graphPath)))
  const sim = new Traffic(graph, makeRng(64077), FLOW_DESKTOP_ACTORS, undefined, undefined, {
    enabled: true,
    walkGraph: true,
    initialHour: 18,
    initialWeather: 'clear',
  })
  const zyCam = {x: -624, y: 160, z: -75}
  let quietMotorViolations = 0
  let motorHitViolations = 0
  for (let i = 0; i < 300; i++) {
    sim.step(0.05, zyCam)
    for (const a of sim.actors) {
      if (a.kind !== 'person' && isPointInQuietZone(a.x, a.z)) quietMotorViolations++
      if (a.kind === 'person' && sim.hitsMotorLane(a.x, a.z, 0.35)) motorHitViolations++
    }
  }
  const near60Peds = sim.actors.filter(a => a.kind === 'person' && Math.hypot(a.x - zyCam.x, a.z - zyCam.z) <= 60).length
  assert.equal(quietMotorViolations, 0, 'quiet zones must remain 100% motor-free under cityFlow')
  assert.equal(motorHitViolations, 0, 'real Guilin pedestrians must never hit any motor lane (all road classes)')
  assert.ok(near60Peds >= 8, `Zhengyang pedestrian mall should have active near walkers, got ${near60Peds}`)
})

test('buildWalkGraphTracks single-end trim keeps untrimmed node connectivity, clears motor lane >0.35m, and remaps height profile', () => {
  // Footpath from x=0 to x=40 with +4m arch at x=20; cross street motor lane runs along x=40 (width 4m -> x in [38,42]).
  const graph = {
    nodes: [
      {id: 1, x: 0, y: 150, z: 0},
      {id: 2, x: 40, y: 150, z: 0},
      {id: 3, x: 40, y: 150, z: -20},
      {id: 4, x: 40, y: 150, z: 20},
    ],
    lanes: [
      {id: 701, from: 3, to: 4, offset: 0, width: 4, kind: 'motor', cls: 'primary', speedKmh: 40, street: '横穿干道'},
    ],
    walks: [
      [1, 2, 0, 4001, [0, 150, 0.5, 154, 1, 150]],
    ],
    signals: [],
    quiet: [],
  }
  const sim = new Traffic(graph, makeRng(64088), 8, undefined, undefined, {
    enabled: true,
    walkGraph: true,
    initialHour: 18,
    initialWeather: 'clear',
  })
  const fwd = [...sim.allTracks()].find(t => t.walkGraph && t.dx > 0.9)
  assert.ok(fwd, 'trimmed walkGraph track should exist')
  assert.equal(fwd.from, 1, 'untrimmed start end must preserve original intersection node id')
  assert.notEqual(fwd.to, 2, 'trimmed end must use synthetic node id')
  assert.equal(sim.hitsMotorLane(fwd.end.x, fwd.end.z, 0.35), false, 'trimmed end must stay >0.35m clear of motor lane')
  assert.ok(Array.isArray(fwd.heights) && fwd.heights.length >= 6, 'non-linear height profile must be remapped, not dropped')
  // Verify height at x=20 (original midpoint t=0.5) stays near 154m arch peak rather than linear 150m
  const actor = {
    track: fwd, dist: 20, speed: 1.2, pace: 1.2, kind: 'person', down: 0, dodge: 0,
    x: 20, y: 150, z: 0, yaw: fwd.yaw, scale: 1, leaving: false, halfWidth: 0.3, halfLength: 0.3, height: 1.5,
  }
  sim.actors.push(actor)
  sim.step(0.05, {x: 20, y: 154, z: 0})
  assert.ok(actor.y > 153.5 && actor.y <= 154.05, `expected remapped arch height ~154m at x=20, got ${actor.y.toFixed(3)}`)
  // Also verify reverse track has correctly inverted remapped heights
  assert.ok(fwd.pairTrack && Array.isArray(fwd.pairTrack.heights) && fwd.pairTrack.heights[0] === 0 && fwd.pairTrack.heights[fwd.pairTrack.heights.length - 2] === 1)
})
