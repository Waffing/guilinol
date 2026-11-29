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

test('legacy actor cap constants are preserved and FLOW caps are distinct', () => {
  assert.equal(MAX_ACTORS, 100)
  assert.equal(MOBILE_ACTORS, 80)
  assert.ok(FLOW_DESKTOP_ACTORS > MAX_ACTORS)
  assert.ok(FLOW_MOBILE_ACTORS > MOBILE_ACTORS)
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
    ['duty_behind', 'front_mid', 'behind_near'],
    'duty violator always first, then visible front rider, then <16m behind rider; >16m behind skipped',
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

test('ebb-tide soft retirement never pops out visible near actors', () => {
  const graphPath = join(root, 'public/world/roads/graph.json.gz')
  if (!existsSync(graphPath)) return
  const graph = JSON.parse(gunzipSync(readFileSync(graphPath)))
  const sim = new Traffic(graph, makeRng(64055), FLOW_DESKTOP_ACTORS, undefined, undefined, {
    enabled: true,
    walkGraph: true,
    initialHour: 18,
    initialWeather: 'clear',
  })
  const cam = {x: -265, y: 168, z: 15}
  const visible = pt => pt.x > cam.x - 10 // forward half-space
  for (let i = 0; i < 300; i++) sim.step(0.05, cam, undefined, visible)
  const peakCount = sim.actors.length
  // Switch to 02:30 late night -> gentle ebb tide
  sim.setCityClock(2.5, 'clear')
  let popOutVisibleNear = 0
  let prev = new Set(sim.actors)
  for (let i = 0; i < 600; i++) {
    sim.step(0.05, cam, undefined, visible)
    const cur = new Set(sim.actors)
    for (const a of prev) {
      if (!cur.has(a) && a.scale > 0.5 && visible(a) && Math.hypot(a.x - cam.x, a.z - cam.z) < VISIBLE_SPAWN_MIN) {
        popOutVisibleNear++
      }
    }
    prev = cur
  }
  assert.equal(popOutVisibleNear, 0, 'ebb-tide retirement must never pop out a visible near actor')
  assert.ok(sim.actors.length < peakCount, `expected late-night count (${sim.actors.length}) < evening peak (${peakCount})`)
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
  for (let i = 0; i < 300; i++) {
    sim.step(0.05, zyCam)
    for (const a of sim.actors) {
      if (a.kind !== 'person' && isPointInQuietZone(a.x, a.z)) quietMotorViolations++
    }
  }
  const near60Peds = sim.actors.filter(a => a.kind === 'person' && Math.hypot(a.x - zyCam.x, a.z - zyCam.z) <= 60).length
  assert.equal(quietMotorViolations, 0, 'quiet zones must remain 100% motor-free under cityFlow')
  assert.ok(near60Peds >= 8, `Zhengyang pedestrian mall should have active near walkers, got ${near60Peds}`)
})
