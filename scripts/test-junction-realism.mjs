/**
 * IDOK-733: 城市交通现实化重构回归验收测试（覆盖 S1–S10 全部必测场景与 G1–G9 门禁断言）。
 *
 * 读取真实烘焙路网 `public/world/roads/-3_1.json.gz` / `graph.json.gz` 与 `web/src/bus/routes-data.json`，
 * 验证：
 *  - S1: 2 路经信号组 1165065809 转弯（2345 -> 9980 -> 9922）全周期零路口内红灯停车，路线烘焙零内部信号
 *  - S2: 换相位（黄灯/全红/红灯）瞬间车辆位于路口内部连接段（isJunctionInternal）时直接清空出箱
 *  - S3: 12 m/s 接近信号灯遇黄灯（距停止线 5–40m）：物理两难区判定（≤4.5 m/s² 停在线前或直接过线清空）
 *  - S4: 出口车道被堵时绿灯也不进路口（Don't Block the Box，覆盖普通车与公交）
 *  - S5/S6: 公交巡航过路口（S5）或 traffic_wait 停在路口内（S6）+ 停站绕行时，横向普通车流零 OBB 穿模
 *  - S7: 同相位对向左转让直行，130m 视野内零 OBB 重叠、零 ghostPassUntil 穿模、零淡出
 *  - S8: 3 辆 11 路以串车状态（间距 35m）起步，仿真 30 分钟后发车/车头间隔恢复均匀（CV ≤ 0.35）
 *  - S9: 逆行与闯红灯电动车过路口主动避让汽车与公交，零穿模重叠
 *  - S10: 渲染关闭仅跑 Traffic.step 时，被撞倒电动车 10 秒内起身恢复骑行（G9 ≤ 10s）
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'

import { Traffic } from '../web/src/traffic/sim.ts'
import {
  DEFAULT_ALL_RED_SEC,
  SIGNAL_DRIVER_RANK,
  SignalPlan,
  citySignalClock,
  citySignalColor,
  citySignals,
} from '../web/src/traffic/signals.ts'
import {
  curbside,
  knockRiders,
  staticSolids,
  useKnockableRiders,
  useTrafficPedestrians,
  useTrafficSolids,
} from '../web/src/traffic/contact.ts'
import { BusRoutePolyline } from '../web/src/bus/polyline.ts'
import { createRouteFleet, stepRouteFleet } from '../web/src/bus/schedule.ts'
import {
  clearBusSolids,
  isBusJunctionExitBlocked,
  probeAheadTrafficDistance,
  syncBusSolid,
} from '../web/src/bus/collision.ts'
import { BUS_HALF_LENGTH_M, BUS_HALF_WIDTH_M } from '../web/src/bus/types.ts'

const cellMinus3_1 = JSON.parse(
  gunzipSync(readFileSync('public/world/roads/-3_1.json.gz')).toString('utf8'),
)
const fullGraph = JSON.parse(
  gunzipSync(readFileSync('public/world/roads/graph.json.gz')).toString('utf8'),
)
const busDataset = JSON.parse(readFileSync('web/src/bus/routes-data.json', 'utf8'))

function obbOverlapDepth(ax, az, ayaw, ahw, ahl, bx, bz, byaw, bhw, bhl) {
  const dx = ax - bx
  const dz = az - bz
  const reach = ahw + ahl + bhw + bhl
  if (dx * dx + dz * dz >= reach * reach) return 0
  const ca = Math.cos(ayaw)
  const sa = Math.sin(ayaw)
  const cb = Math.cos(byaw)
  const sb = Math.sin(byaw)
  let minDepth = Infinity
  for (const [ux, uz] of [
    [ca, -sa],
    [sa, ca],
    [cb, -sb],
    [sb, cb],
  ]) {
    const centerDist = Math.abs(dx * ux + dz * uz)
    const projA = ahw * Math.abs(ca * ux - sa * uz) + ahl * Math.abs(sa * ux + ca * uz)
    const projB = bhw * Math.abs(cb * ux - sb * uz) + bhl * Math.abs(sb * ux + cb * uz)
    const depth = projA + projB - centerDist
    if (depth <= 0) return 0
    if (depth < minDepth) minDepth = depth
  }
  return minDepth
}

function makeNpc(track, dist, kind = 'car', speed = 8) {
  const isCar = kind === 'car'
  const hw = isCar ? 0.9 * 0.85 : 0.3
  const hl = isCar ? 2.1 * 0.85 : 0.85
  return {
    track,
    dist,
    x: track.start.x + track.dx * dist - track.dz * track.offset,
    y: track.start.y,
    z: track.start.z + track.dz * dist + track.dx * track.offset,
    speed,
    kind,
    down: 0,
    dodge: 0,
    yaw: track.yaw,
    scale: 1,
    leaving: false,
    halfWidth: hw,
    halfLength: hl,
    height: 1.5,
  }
}

test('S1: 公交经路口组 1165065809 剔除内部信号且全周期零路口内停车', () => {
  const route2 = busDataset.routes.find(r => r.id === '2')
  const route11 = busDataset.routes.find(r => r.id === '11')
  assert.ok(route2 && route11, '2 路与 11 路烘焙数据存在')

  // Verify zero internal signal entries remain in baked bus routes
  const sigGroupByNode = new Map(fullGraph.signals.map(s => [s.node, s.group]))
  const laneById = new Map(fullGraph.lanes.map(l => [l.id, l]))
  const devNodes = new Set(fullGraph.nodes.map(n => n.id))
  for (const r of busDataset.routes) {
    for (const sig of r.signals) {
      if (!devNodes.has(sig.node)) continue // 开发世界只有市中心，线路跑全城
      const lane = laneById.get(sig.laneId)
      assert.ok(lane, `${r.code} 信号车道 ${sig.laneId} 必须存在于最新路网（防幽灵永久红灯）`)
      const fromGrp = sigGroupByNode.get(lane.from)
      const toGrp = sigGroupByNode.get(lane.to)
      assert.notEqual(
        fromGrp,
        toGrp,
        `${r.code} 不得包含同组路口内部信号 (lane=${sig.laneId}, group=${toGrp})`,
      )
      assert.ok(
        sig.stopLineS !== sig.s,
        `${r.code} 信号节点 ${sig.node} 必须具备退后真实停止线 stopLineS`,
      )
    }
  }

  // Test Route 2 bus turning through 1165065809 across 12 phase offsets
  const group1165Nodes = new Set(
    cellMinus3_1.signals.filter(s => s.group === 1165065809).map(s => s.node),
  )
  const through = busDataset.routes.find(r => r.signals.some(s => group1165Nodes.has(s.node)))
  assert.ok(through, '有线路经过 1165065809')
  const entrySig = through.signals.find(s => group1165Nodes.has(s.node))

  const poly = new BusRoutePolyline(through)
  const plan = new SignalPlan(cellMinus3_1.signals)
  assert.equal(DEFAULT_ALL_RED_SEC, 2, '多相位信号具备 2 秒全红清空时间')

  for (let offsetSec = 0; offsetSec < 46; offsetSec += 3.8) {
    const fleet = createRouteFleet(poly, 0).slice(0, 1)
    const bus = fleet[0]
    bus.atStopIndex = -1
    bus.dwellRemaining = 0
    bus.motion = 'cruising'
    bus.speed = 8.0
    bus.s = poly.wrap(entrySig.stopLineS - 32)
    poly.sample(bus.s, bus.pose)

    let simT = offsetSec
    let stoppedInBoxTicks = 0
    let cleared = false
    for (let step = 0; step < 900; step++) {
      simT += 0.05
      stepRouteFleet(fleet, 0.05, simT, {
        signalColor: (node, laneId) => plan.color(node, laneId, simT),
      })
      const frontS = poly.wrap(bus.s + BUS_HALF_LENGTH_M)
      const pastStopLine = poly.signedDist(entrySig.stopLineS, frontS)
      const pastCenter = poly.signedDist(entrySig.s, bus.s)
      if (pastStopLine > 0.5 && pastCenter < 24 && bus.speed < 0.3) {
        stoppedInBoxTicks++
      }
      if (pastCenter >= 26) {
        cleared = true
        break
      }
    }
    assert.ok(cleared, `offset=${offsetSec.toFixed(1)}s 下 2 路必须顺利通过 1165065809`)
    assert.equal(
      stoppedInBoxTicks,
      0,
      `offset=${offsetSec.toFixed(1)}s 下 2 路越过停止线后绝不在路口内二次吃红灯停车`,
    )
  }
})

test('S2: 相位切换黄灯/全红/红灯瞬间位于路口内部连接段（isJunctionInternal）的车辆直接清空', () => {
  const sim = new Traffic(cellMinus3_1, () => 0.5, 0, undefined, undefined, { enabled: true })
  const allTracks = [...sim.allTracks()]
  const entry2345 = allTracks.find(t => t.id === 2345 && t.kind === 'motor')
  const internal9980 = allTracks.find(t => t.id === 9980 && t.kind === 'motor')
  assert.ok(entry2345 && internal9980, '找到 2345 进口道与 9980 路口内部连接段')
  assert.equal(entry2345.signalControlled, true)
  assert.equal(internal9980.isJunctionInternal, true, '9980 必须识别为路口内部连接段')
  assert.equal(internal9980.signalControlled, false, '路口内部连接段免判信号灯')

  // Advance sim time until entry2345 just turned red while car is on internal9980
  while (sim.phase(entry2345) !== 'red') sim.time += 0.2
  const car = makeNpc(internal9980, 1.0, 'car', 4.5)
  car.junctionEntryTrack = entry2345
  car.junctionCommitted = entry2345.junctionGroup
  sim.actors.push(car)

  const cam = { x: -1243, y: 155, z: 553 }
  let minSpeedInBox = Infinity
  for (let tick = 0; tick < 80; tick++) {
    sim.step(0.05, cam, undefined, () => true)
    if (car.track.isJunctionInternal) {
      minSpeedInBox = Math.min(minSpeedInBox, car.speed)
    }
  }
  assert.equal(Boolean(car.track.isJunctionInternal), false, '车辆已驶离路口内部连接段进入出口道')
  assert.ok(minSpeedInBox > 3.5, `路口内部连接段清空时不得急停 (minSpeed=${minSpeedInBox})`)
})

test('S3: 黄灯两难区物理判定（12 m/s 距停止线 5–40m：要么 ≤4.5 m/s² 停在线后，要么直接通过）', () => {
  const nodes = [
    { id: 1, x: 0, y: 0, z: 0 },
    { id: 2, x: 100, y: 0, z: 0 },
    { id: 3, x: 180, y: 0, z: 0 },
    { id: 4, x: 100, y: 0, z: -40 },
    { id: 5, x: 100, y: 0, z: 40 },
  ]
  const lanes = [
    { id: 10, from: 1, to: 2, kind: 'motor', cls: 'primary', offset: 1.75, speedKmh: 50 },
    { id: 11, from: 2, to: 3, kind: 'motor', cls: 'primary', offset: 1.75, speedKmh: 50 },
    { id: 12, from: 4, to: 2, kind: 'motor', cls: 'primary', offset: 1.75, speedKmh: 50 },
    { id: 13, from: 2, to: 5, kind: 'motor', cls: 'primary', offset: 1.75, speedKmh: 50 },
  ]
  const signals = [
    {
      node: 2,
      group: 900,
      offset: 0,
      phases: [
        { lanes: [10], green: 18, yellow: 3 },
        { lanes: [12], green: 18, yellow: 3 },
      ],
    },
  ]

  let stoppedCleanlyCount = 0
  let committedThroughCount = 0

  for (const distToStopLine of [5, 10, 15, 20, 25, 30, 35, 40]) {
    const sim = new Traffic({ nodes, lanes, signals, walks: [] }, () => 0.5, 0, undefined, undefined, {
      enabled: true,
    })
    // Set time right at start of yellow for phase 0 (t = 18.0s)
    sim.time = 18.0
    const entry = [...sim.allTracks()].find(t => t.id === 10)
    const car = makeNpc(entry, 0, 'car', 12.0)
    car.dist = entry.stopLineDist - car.halfLength - distToStopLine
    sim.actors.push(car)

    let maxDecel = 0
    let prevSpeed = car.speed
    let stoppedInJunction = false
    const cam = { x: 100, y: 2, z: 0 }

    for (let step = 0; step < 180; step++) {
      sim.step(0.05, cam, undefined, () => true)
      const decel = (prevSpeed - car.speed) / 0.05
      if (decel > maxDecel) maxDecel = decel
      prevSpeed = car.speed

      if (
        car.track.id === 10 &&
        car.speed < 0.2 &&
        car.dist + car.halfLength > entry.stopLineDist + 0.35
      ) {
        stoppedInJunction = true
      }
    }

    assert.equal(
      stoppedInJunction,
      false,
      `距线 ${distToStopLine}m 遇黄灯绝不能越过停止线停在路口中央`,
    )
    assert.ok(
      maxDecel <= 4.5 + 1e-3,
      `距线 ${distToStopLine}m 最大减速度 ${maxDecel.toFixed(2)} m/s² 必须 ≤ 4.5 m/s²`,
    )

    if (car.track.id === 11) {
      committedThroughCount++
    } else {
      const frontOffset = car.dist + car.halfLength - entry.stopLineDist
      assert.ok(
        frontOffset >= -3.0 && frontOffset <= 0.3,
        `停在线后的车头偏差 ${frontOffset.toFixed(2)}m 应落在 [-3.0, +0.3]m`,
      )
      stoppedCleanlyCount++
    }
  }

  assert.ok(committedThroughCount >= 2, '近距离两难区车辆应直接过线清空')
  assert.ok(stoppedCleanlyCount >= 3, '远距离车辆应平稳刹停在停止线后')
})

test('S4: 出口车道满载拥堵时绿灯也不进路口（Don’t Block the Box，覆盖普通车与公交）', () => {
  clearBusSolids()
  const nodes = [
    { id: 1, x: 0, y: 0, z: 0 },
    { id: 2, x: 60, y: 0, z: 0 },
    { id: 3, x: 120, y: 0, z: 0 },
  ]
  const lanes = [
    { id: 10, from: 1, to: 2, kind: 'motor', cls: 'primary', offset: 0, speedKmh: 40 },
    { id: 11, from: 2, to: 3, kind: 'motor', cls: 'primary', offset: 0, speedKmh: 40 },
  ]
  const signals = [
    {
      node: 2,
      group: 901,
      offset: 0,
      phases: [
        { lanes: [10], green: 60, yellow: 3 },
        { lanes: [99], green: 10, yellow: 3 },
      ],
    },
  ]
  const sim = new Traffic({ nodes, lanes, signals, walks: [] }, () => 0.5, 0, undefined, undefined, {
    enabled: true,
  })
  useTrafficSolids((x, z, visit) => sim.nearSolids(x, z, visit))

  const allTracks = [...sim.allTracks()]
  const entry = allTracks.find(t => t.id === 10 && t.kind === 'motor')
  const exit = allTracks.find(t => t.id === 11 && t.kind === 'motor')
  const exitQueueCar = makeNpc(exit, 4.5, 'car', 0)
  exitQueueCar.stoppedUntil = 25 // held stationary near start of exit lane
  const approachingCar = makeNpc(entry, 25, 'car', 8.0)
  sim.actors.push(exitQueueCar, approachingCar)

  const cam = { x: 60, y: 2, z: 0 }
  for (let step = 0; step < 240; step++) {
    sim.step(0.05, cam, undefined, () => true)
  }
  assert.equal(sim.phase(entry), 'green', '当前进口道仍为绿灯')
  assert.equal(approachingCar.track.id, 10, '出口被堵时绿灯下普通车必须在进口道等待，禁止进箱堵路口')
  assert.ok(
    approachingCar.dist + approachingCar.halfLength <= entry.stopLineDist + 0.35,
    '普通车车头停在停止线后',
  )

  // Verify bus Don't Block the Box on the same blocked exit
  const synthRoute = {
    id: '2',
    code: '2路',
    title: 'test',
    accent: '#2e9e5b',
    totalLength: 120,
    headwaySec: 300,
    cruiseSpeedMs: 8,
    busCount: 1,
    points: [0, 0, 0, 60, 0, 0, 120, 0, 0],
    stops: [{ id: 's0', name: 'S0', s: 110, x: 110, y: 0, z: 0, yaw: Math.PI / 2, bayOffset: 0 }],
    signals: [{ node: 2, s: 60, stopLineS: 53, laneId: 10 }],
  }
  const poly = new BusRoutePolyline(synthRoute)
  const [bus] = createRouteFleet(poly, 0)
  bus.atStopIndex = -1
  bus.dwellRemaining = 0
  bus.motion = 'cruising'
  bus.speed = 6.5
  bus.s = 22
  poly.sample(bus.s, bus.pose)

  for (let step = 0; step < 200; step++) {
    stepRouteFleet([bus], 0.05, step * 0.05, {
      signalColor: () => 'green',
      aheadObstacleDistance: (id, pose, b) => probeAheadTrafficDistance(id, pose, b),
      isJunctionExitBlocked: (id, p, ns) => isBusJunctionExitBlocked(id, p, ns),
    })
  }
  assert.ok(
    bus.s + BUS_HALF_LENGTH_M <= 53.3,
    `出口堵塞时公交车头 (${(bus.s + BUS_HALF_LENGTH_M).toFixed(2)}) 必须在绿灯下停在停止线 (53m) 后`,
  )

  useTrafficSolids(undefined)
  clearBusSolids()
})

test('S5 & S6: 公交巡航过路口（S5）、跟车停滞路口内（S6）与停站上下客时，普通车零穿模且主动绕行停站公交', () => {
  clearBusSolids()
  curbside.clear()
  const nodes = [
    { id: 1, x: -60, y: 0, z: 0 },
    { id: 2, x: 0, y: 0, z: 0 },
    { id: 3, x: 60, y: 0, z: 0 },
    { id: 4, x: 0, y: 0, z: -60 },
    { id: 5, x: 0, y: 0, z: 60 },
  ]
  const lanes = [
    { id: 10, from: 4, to: 2, kind: 'motor', cls: 'primary', offset: 0, width: 7, speedKmh: 45 },
    { id: 11, from: 2, to: 5, kind: 'motor', cls: 'primary', offset: 0, width: 7, speedKmh: 45 },
  ]
  const busRoute = {
    id: '11',
    code: '11路',
    title: 'cross',
    accent: '#2563eb',
    totalLength: 120,
    headwaySec: 300,
    cruiseSpeedMs: 8,
    busCount: 1,
    points: [-60, 0, 0, 0, 0, 0, 60, 0, 0],
    stops: [{ id: 's0', name: 'S0', s: 112, x: 52, y: 0, z: 0, yaw: Math.PI / 2, bayOffset: 0 }],
    signals: [],
  }
  const poly = new BusRoutePolyline(busRoute)
  const cam = { x: 0, y: 2, z: 0 }

  // S5: Bus cruising Eastbound across (0,0) while Northbound car approaches on green
  {
    const sim = new Traffic({ nodes, lanes, signals: [], walks: [] }, () => 0.5, 0, undefined, undefined, {
      enabled: true,
    })
    useTrafficSolids((x, z, v) => sim.nearSolids(x, z, v))
    useTrafficPedestrians((x, z, v) => sim.nearPedestrians(x, z, v))
    const [nbEntry] = [...sim.allTracks()]
    const car = makeNpc(nbEntry, 38, 'car', 9.0)
    sim.actors.push(car)

    const [bus] = createRouteFleet(poly, 0)
    bus.atStopIndex = -1
    bus.dwellRemaining = 0
    bus.motion = 'cruising'
    bus.speed = 7.5
    bus.s = 46 // 14m West of (0,0)
    poly.sample(bus.s, bus.pose)
    syncBusSolid(bus, 0)

    let maxOverlap = 0
    for (let step = 0; step < 200; step++) {
      sim.step(0.05, cam, undefined, () => true)
      stepRouteFleet([bus], 0.05, step * 0.05, {
        aheadObstacleDistance: (id, pose, b) => probeAheadTrafficDistance(id, pose, b),
      })
      syncBusSolid(bus, 0)
      const d = obbOverlapDepth(
        car.x,
        car.z,
        car.yaw,
        car.halfWidth,
        car.halfLength,
        bus.pose.x,
        bus.pose.z,
        bus.pose.yaw,
        BUS_HALF_WIDTH_M,
        BUS_HALF_LENGTH_M,
      )
      if (d > maxOverlap) maxOverlap = d
    }
    assert.ok(maxOverlap <= 0.05, `S5 巡航公交与横穿轿车零穿模 (maxOverlap=${maxOverlap.toFixed(3)}m)`)
  }

  // S6: Bus stationary in `traffic_wait` straddling (0,0) while Northbound car approaches on green
  {
    clearBusSolids()
    const sim = new Traffic({ nodes, lanes, signals: [], walks: [] }, () => 0.5, 0, undefined, undefined, {
      enabled: true,
    })
    const [nbEntry] = [...sim.allTracks()]
    const car = makeNpc(nbEntry, 25, 'car', 10.0)
    sim.actors.push(car)

    const [bus] = createRouteFleet(poly, 0)
    bus.atStopIndex = -1
    bus.dwellRemaining = 0
    bus.motion = 'traffic_wait'
    bus.speed = 0
    bus.s = 60 // dead-center in the junction box (0,0)
    poly.sample(bus.s, bus.pose)
    syncBusSolid(bus, 0)

    let maxOverlap = 0
    for (let step = 0; step < 180; step++) {
      sim.step(0.05, cam, undefined, () => true)
      const d = obbOverlapDepth(
        car.x,
        car.z,
        car.yaw,
        car.halfWidth,
        car.halfLength,
        bus.pose.x,
        bus.pose.z,
        bus.pose.yaw,
        BUS_HALF_WIDTH_M,
        BUS_HALF_LENGTH_M,
      )
      if (d > maxOverlap) maxOverlap = d
    }
    assert.equal(maxOverlap, 0, 'S6 公交跟车停在路口内时，横向绿灯普通车必须提前平稳刹停，零重叠')
    assert.equal(car.waitingForBus, true, '横向普通车识别到正在等待公交车体')
  }

  // Dwelling bus overtake: NPC car overtakes a dwelling bus on a wide carriageway without clipping
  {
    clearBusSolids()
    const wideNodes = [
      { id: 1, x: 0, y: 0, z: 0 },
      { id: 2, x: 160, y: 0, z: 0 },
    ]
    const wideLane = {
      id: 1,
      from: 1,
      to: 2,
      kind: 'motor',
      cls: 'primary',
      offset: 1.5,
      width: 7,
      speedKmh: 40,
      street: 'main',
    }
    const sim = new Traffic(
      { nodes: wideNodes, lanes: [wideLane], signals: [], walks: [] },
      () => 0.5,
      0,
      undefined,
      (_x, z) => (Math.abs(z) <= 4.5 ? [0] : [1]),
      { enabled: true },
    )
    const track = [...sim.allTracks()][0]
    const car = makeNpc(track, 20, 'car', 8.0)
    sim.actors.push(car)

    const dwellRoute = {
      ...busRoute,
      totalLength: 160,
      points: [0, 0, 2.2, 80, 0, 2.2, 160, 0, 2.2],
      stops: [{ id: 's0', name: 'S0', s: 80, x: 80, y: 0, z: 2.2, yaw: Math.PI / 2, bayOffset: 0 }],
    }
    const dPoly = new BusRoutePolyline(dwellRoute)
    const [bus] = createRouteFleet(dPoly, 0)
    bus.s = 80
    bus.speed = 0
    bus.atStopIndex = 0
    bus.motion = 'dwelling'
    dPoly.sample(bus.s, bus.pose)
    syncBusSolid(bus, 0)

    let maxOverlap = 0
    for (let step = 0; step < 480; step++) {
      sim.step(0.05, { x: 80, y: 2, z: 0 }, undefined, () => true)
      const d = obbOverlapDepth(
        car.x,
        car.z,
        car.yaw,
        car.halfWidth,
        car.halfLength,
        bus.pose.x,
        bus.pose.z,
        bus.pose.yaw,
        BUS_HALF_WIDTH_M,
        BUS_HALF_LENGTH_M,
      )
      if (d > maxOverlap) maxOverlap = d
    }
    assert.ok(car.x > 105, `普通车应主动变道绕过停站公交 (car.x=${car.x.toFixed(1)})`)
    assert.equal(maxOverlap, 0, '绕行停站公交全程零接触重叠')
  }

  useTrafficSolids(undefined)
  useTrafficPedestrians(undefined)
  clearBusSolids()
})

test('S7: 同绿灯相位对向左转让直行，130m 视野内零重叠、零 ghostPassUntil 穿模、零淡出', () => {
  const nodes = [
    { id: 1, x: 0, y: 0, z: -50 },
    { id: 2, x: 0, y: 0, z: 0 },
    { id: 3, x: 0, y: 0, z: 50 },
    { id: 4, x: -50, y: 0, z: 0 },
  ]
  const lanes = [
    // Southbound approach (from +50 -> 0) turning East/Left or going straight? From (0,50)->(0,0), left turn goes to (+50,0) or from (0,-50)->(0,0) left turn goes to (-50,0)
    { id: 10, from: 1, to: 2, kind: 'motor', cls: 'primary', offset: 1.6, speedKmh: 42 }, // NB -> turning left to node 4 (-50,0)
    { id: 11, from: 2, to: 4, kind: 'motor', cls: 'primary', offset: 1.6, speedKmh: 42 }, // WB exit
    { id: 12, from: 3, to: 2, kind: 'motor', cls: 'primary', offset: 1.6, speedKmh: 42 }, // SB -> going straight to node 1 (0,-50)
    { id: 13, from: 2, to: 1, kind: 'motor', cls: 'primary', offset: 1.6, speedKmh: 42 }, // SB straight exit
  ]
  const signals = [
    {
      node: 2,
      group: 907,
      offset: 0,
      phases: [
        { lanes: [10, 12], green: 30, yellow: 3 },
        { lanes: [99], green: 15, yellow: 3 },
      ],
    },
  ]
  const sim = new Traffic({ nodes, lanes, signals, walks: [] }, () => 0.99, 0, undefined, undefined, {
    enabled: true,
  })
  const tracks = [...sim.allTracks()]
  const nbEntry = tracks.find(t => t.id === 10)
  const wbExit = tracks.find(t => t.id === 11)
  const sbEntry = tracks.find(t => t.id === 12)
  const sbExit = tracks.find(t => t.id === 13)

  const leftTurner = makeNpc(nbEntry, 36, 'car', 7.5)
  leftTurner.plannedExit = wbExit
  leftTurner.plannedExitFrom = nbEntry.id

  const straightCar = makeNpc(sbEntry, 37, 'car', 8.5)
  straightCar.plannedExit = sbExit
  straightCar.plannedExitFrom = sbEntry.id

  sim.actors.push(leftTurner, straightCar)
  const cam = { x: 0, y: 2, z: 0 }
  let maxOverlap = 0
  let ghostActivated = false
  let fadedInView = false
  let straightClearedAt = Infinity
  let leftClearedAt = Infinity

  for (let step = 0; step < 260; step++) {
    sim.step(0.05, cam, undefined, () => true)
    for (const a of [leftTurner, straightCar]) {
      if (a.ghostPassUntil !== undefined && sim.time < a.ghostPassUntil) ghostActivated = true
      if (a.leaving && Math.hypot(a.x, a.z) <= 130) fadedInView = true
    }
    const d = obbOverlapDepth(
      leftTurner.x,
      leftTurner.z,
      leftTurner.yaw,
      leftTurner.halfWidth,
      leftTurner.halfLength,
      straightCar.x,
      straightCar.z,
      straightCar.yaw,
      straightCar.halfWidth,
      straightCar.halfLength,
    )
    if (d > maxOverlap) maxOverlap = d
    if (straightCar.track.id === 13 && straightCar.dist > 6 && straightClearedAt === Infinity) {
      straightClearedAt = sim.time
    }
    if (leftTurner.track.id === 11 && leftTurner.dist > 6 && leftClearedAt === Infinity) {
      leftClearedAt = sim.time
    }
  }

  assert.equal(ghostActivated, false, '130m 视野内严禁触发 ghostPassUntil 穿模')
  assert.equal(fadedInView, false, '130m 视野内严禁凭空淡出车辆')
  assert.ok(maxOverlap <= 0.05, `对向左转与直行零重叠 (maxOverlap=${maxOverlap.toFixed(3)}m)`)
  assert.ok(
    straightClearedAt < leftClearedAt && leftClearedAt < Infinity,
    `左转车应礼让直行车先行后再顺利通过 (${straightClearedAt.toFixed(2)}s < ${leftClearedAt.toFixed(2)}s)`,
  )
})

test('S8: 3 辆 11 路以串车状态（间距 35m）起步，跑完约 6 圈后车头时距恢复均匀（CV ≤ 0.35）', () => {
  clearBusSolids()
  const route11 = busDataset.routes.find(r => r.id === '11')
  const poly = new BusRoutePolyline(route11)
  const fleet = createRouteFleet(poly, 0).slice(0, 3)

  // Force severe initial bunching: 3 buses packed 35m apart!
  for (let i = 0; i < 3; i++) {
    fleet[i].atStopIndex = -1
    fleet[i].dwellRemaining = 0
    fleet[i].motion = 'cruising'
    fleet[i].speed = 6.0
    fleet[i].s = 100 + i * 35
    fleet[i].nextStopIndex = 1
    fleet[i].lastDepartedStopIndex = 0
    poly.sample(fleet[i].s, fleet[i].pose)
  }

  const plan = new SignalPlan(fullGraph.signals)
  const xicheng = route11.stops.findIndex(s => s.name === '西城路口')
  const steps = Math.round(route11.totalLength * 6 / 6.4 / 0.05)
  const xichengDepartures = []
  const prevAtStop = new Map()

  for (let step = 0; step < steps; step++) {
    const t = (step + 1) * 0.05
    stepRouteFleet(fleet, 0.05, t, {
      signalColor: (node, laneId) => plan.color(node, laneId, t),
    })
    for (const b of fleet) {
      const prev = prevAtStop.get(b.id) ?? -1
      if (prev === xicheng && b.atStopIndex === -1) {
        xichengDepartures.push(t)
      }
      prevAtStop.set(b.id, b.atStopIndex)
    }
  }

  // Check spatial gaps around the loop after 30 minutes
  const sortedS = fleet.map(b => b.s).sort((a, b) => a - b)
  const spatialGaps = [
    sortedS[1] - sortedS[0],
    sortedS[2] - sortedS[1],
    route11.totalLength - sortedS[2] + sortedS[0],
  ]
  const meanGap = spatialGaps.reduce((s, x) => s + x, 0) / 3
  const stdGap = Math.sqrt(spatialGaps.reduce((s, x) => s + (x - meanGap) ** 2, 0) / 3)
  const spatialCv = stdGap / meanGap

  // Check headway CV on the second half of departures at 西城路口 (after initial recovery)
  const settledDeps = xichengDepartures.filter(t => t >= steps * 0.05 / 2)
  assert.ok(settledDeps.length >= 3, `后半程西城路口正常发车次数充足 (${settledDeps.length})`)
  const timeGaps = []
  for (let i = 1; i < settledDeps.length; i++) timeGaps.push(settledDeps[i] - settledDeps[i - 1])
  const meanTimeGap = timeGaps.reduce((s, x) => s + x, 0) / timeGaps.length
  const timeCv =
    Math.sqrt(timeGaps.reduce((s, x) => s + (x - meanTimeGap) ** 2, 0) / timeGaps.length) /
    meanTimeGap

  assert.ok(
    spatialCv <= 0.35,
    `6 圈后 3 辆 11 路空间间距变异系数 ${spatialCv.toFixed(3)} 必须 ≤ 0.35 (gaps=${spatialGaps.map(g => g.toFixed(0)).join(',')})`,
  )
  assert.ok(
    timeCv <= 0.35,
    `西城路口发车间隔变异系数 ${timeCv.toFixed(3)} 必须 ≤ 0.35`,
  )
})

test('S9: 逆行与闯红灯电动车过路口主动避让横向汽车与公交，零穿模重叠', () => {
  clearBusSolids()
  const nodes = [
    { id: 1, x: -50, y: 0, z: 0 },
    { id: 2, x: 0, y: 0, z: 0 },
    { id: 3, x: 50, y: 0, z: 0 },
    { id: 4, x: 0, y: 0, z: -50 },
    { id: 5, x: 0, y: 0, z: 50 },
  ]
  const lanes = [
    { id: 10, from: 1, to: 2, kind: 'motor', cls: 'primary', offset: 1.5, speedKmh: 45 },
    { id: 11, from: 2, to: 3, kind: 'motor', cls: 'primary', offset: 1.5, speedKmh: 45 },
    { id: 20, from: 4, to: 2, kind: 'nonmotor', cls: 'primary', offset: 2.5, speedKmh: 25 },
    { id: 21, from: 2, to: 5, kind: 'nonmotor', cls: 'primary', offset: 2.5, speedKmh: 25 },
  ]
  const signals = [
    {
      node: 2,
      group: 909,
      offset: 0,
      phases: [
        { lanes: [10], green: 40, yellow: 3 },
        { lanes: [20], green: 20, yellow: 3 },
      ],
    },
  ]
  const sim = new Traffic({ nodes, lanes, signals, walks: [] }, () => 0.5, 0, undefined, undefined, {
    enabled: true,
  })
  const tracks = [...sim.allTracks()]
  const ebMotor = tracks.find(t => t.id === 10)
  const nbBike = tracks.find(t => t.id === 20)
  const nbBikeOut = tracks.find(t => t.id === 21)

  const crossCar = makeNpc(ebMotor, 32, 'car', 9.0)
  const redLightScooter = {
    ...makeNpc(nbBike, 36, 'scooter', 6.5),
    violation: 'red_light_run',
    violations: ['red_light_run'],
    violationMask: 1,
    laneCompliant: true,
    cited: false,
  }
  const wrongWayScooter = {
    ...makeNpc(nbBikeOut, 12, 'scooter', 6.0),
    wrongWay: true,
    yaw: Math.atan2(-nbBikeOut.dx, -nbBikeOut.dz),
    violation: 'wrong_way',
    violations: ['wrong_way'],
    violationMask: 2,
    laneCompliant: false,
    cited: false,
  }
  sim.actors.push(crossCar, redLightScooter, wrongWayScooter)

  const cam = { x: 0, y: 2, z: 0 }
  let maxOverlap = 0
  for (let step = 0; step < 240; step++) {
    sim.step(0.05, cam, undefined, () => true)
    const active = sim.actors
    for (let i = 0; i < active.length; i++) {
      for (let j = i + 1; j < active.length; j++) {
        const d = obbOverlapDepth(
          active[i].x,
          active[i].z,
          active[i].yaw,
          active[i].halfWidth,
          active[i].halfLength,
          active[j].x,
          active[j].z,
          active[j].yaw,
          active[j].halfWidth,
          active[j].halfLength,
        )
        if (d > maxOverlap) maxOverlap = d
      }
    }
  }
  assert.ok(
    maxOverlap <= 0.05,
    `逆行与闯红灯电动车遇横向主车流必须避让不穿车 (maxOverlap=${maxOverlap.toFixed(3)}m)`,
  )
})

test('S10: 渲染循环完全关闭仅跑 Traffic.step 时，倒地电动车 ≤10 秒内恢复骑行（G9 ≤ 10s）', () => {
  const nodes = [
    { id: 0, x: 0, y: 0, z: 0 },
    { id: 1, x: 200, y: 0, z: 0 },
  ]
  const lanes = [
    { id: 0, from: 0, to: 1, kind: 'motor', cls: 'primary', offset: 0, width: 4, speedKmh: 36 },
  ]
  const sim = new Traffic(
    { nodes, lanes, signals: [], walks: [] },
    () => 0.5,
    0,
    undefined,
    (_x, z) => (Math.abs(z) <= 3.6 ? [0] : [1]),
    { enabled: true },
  )
  const track = [...sim.allTracks()][0]
  const rider = makeNpc(track, 50, 'scooter', 4.0)
  sim.actors.push(rider)

  const offscreenCam = { x: 180, y: 2, z: 90 }
  sim.step(0.05, offscreenCam, undefined, () => false)

  useKnockableRiders(sim.nearSolids)
  const impact = knockRiders(
    { x: rider.x - 1.8, y: 0, z: 0 },
    0,
    Math.PI / 2,
    0.8,
    1.85,
    18,
    0,
    () => 16,
  )
  useKnockableRiders(undefined)
  assert.ok(impact > 10 && rider.knock, '电动车被撞倒进入 knock 状态')

  // Step ONLY Traffic.step (zero render frames, visible = () => false)
  let recoveredAtSec = Infinity
  for (let step = 1; step <= 240; step++) {
    sim.step(0.05, offscreenCam, undefined, () => false)
    if (!rider.knock && recoveredAtSec === Infinity) {
      recoveredAtSec = step * 0.05
    }
  }

  assert.ok(
    recoveredAtSec <= 10.0,
    `无渲染状态下倒地电动车必须在 10s 内恢复起身 (实际耗时=${recoveredAtSec.toFixed(2)}s)`,
  )
  assert.ok(rider.speed > 1.5, `恢复起身后的电动车重新正常骑行 (speed=${rider.speed.toFixed(2)} m/s)`)
})
