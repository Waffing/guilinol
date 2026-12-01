import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import * as THREE from 'three'
import { createDrinksAudio } from '../audio/index.ts'
import { DRINKS_MENU } from '../menu/menu.ts'
import { DRINK_CATALOG } from '../props/catalog.ts'
import { buildRecruitStandee } from '../props/recruit-sign.ts'
import { DRINKS_SHOP_ANCHORS, DRINKS_SHOP_WORK_ZONES } from '../shop/anchors.ts'
import { createDrinksSim } from '../sim/index.ts'
import {
  BACKFILL_MIN_INTERVAL_SEC,
  CRAFT_BOUNCE_DURATION_SEC,
  CRAFT_DUMP_HOLD_SEC,
  CRAFT_STEP_LOCK_SEC,
  CRAFT_TEST_POUR_THRESHOLD,
  CraftBenchSession,
  DRINKS_STAFF_GATE_OPEN_RAD,
  DrinksStaffShiftSession,
  MAX_STAFF_TICKETS,
  STAFF_IDLE_SETTLE_SEC,
  STAFF_MIN_CRAFT_SEC,
  STAFF_SHIFT_PAY_CAP_YUAN,
  STAFF_SHIFT_REF_ID,
  StaffTicketRail,
  buildCraftRecipe,
  computeCupWage,
  createDrinksBenchCameraController,
  createDrinksStaffController,
  createDrinksStaffStage,
  createStaffUniformController,
  evaluateCupQuality,
  evaluatePrepScore,
  evaluateShakeBeatScore,
  evaluateZoneScore,
  isDrinksRushHour,
  listAllCraftDrinkIds,
  resolveDrinksStaffAnchors,
  settleStaffShiftToWallet,
} from './index.ts'

const HERE = dirname(fileURLToPath(import.meta.url))

function createMemoryStorage() {
  const map = new Map()
  return {
    map,
    getItem: k => map.get(k) ?? null,
    setItem: (k, v) => {
      map.set(k, String(v))
    },
    removeItem: k => {
      map.delete(k)
    },
  }
}

function createMockCreditor(startBalance = 100) {
  let balance = startBalance
  const calls = []
  const seenKeys = new Set()
  return {
    calls,
    getBalance: () => balance,
    creditor: {
      creditReward(req) {
        calls.push(req)
        if (req.idempotencyKey && seenKeys.has(req.idempotencyKey)) {
          return {
            ok: true,
            code: 'IDEMPOTENT_REPLAY',
            credited: 0,
            balanceAfter: balance,
          }
        }
        if (req.idempotencyKey) seenKeys.add(req.idempotencyKey)
        balance += req.amount
        return {
          ok: true,
          code: 'OK',
          credited: req.amount,
          balanceAfter: balance,
        }
      },
    },
  }
}

test('全部 10 款饮品配方与 ④ 封口形态严格派生自 DRINK_CATALOG.lid 且料槽 <= 4 格', () => {
  const ids = listAllCraftDrinkIds()
  assert.equal(ids.length, 10)
  for (const id of ids) {
    const recipe = buildCraftRecipe(id)
    assert.ok(recipe.prepSlots.length >= 1 && recipe.prepSlots.length <= 4, `${id} prepSlots=${recipe.prepSlots.length}`)
    for (const slot of recipe.prepSlots) {
      assert.equal(slot.maxCount, slot.targetCount + 2, `${id} slot ${slot.id} maxCount`)
    }
    const catalogLid = DRINK_CATALOG[id].lid
    assert.equal(recipe.seal.lidKind, catalogLid)
    if (catalogLid === 'heat_seal_red' || catalogLid === 'heat_seal_clear') {
      assert.equal(recipe.seal.mode, 'heat_seal')
    } else if (catalogLid === 'hemisphere_dome') {
      assert.equal(recipe.seal.mode, 'dome_lid')
    } else if (catalogLid === 'open_swirl') {
      assert.equal(recipe.seal.mode, 'insert_spoon')
    } else {
      assert.equal(recipe.seal.mode, 'press_lid')
    }

    // 10 款饮品都能通过制作台状态机完整走通到 3★
    const bench = new CraftBenchSession(`t-${id}`, recipe)
    const done = bench.autoPerfectStepThrough(4.2)
    assert.equal(done.report.stars, 3, `${id} should achieve 3 stars`)
    assert.equal(done.recipe.drinkId, id)
  }

  // 黑糖珍珠牛乳跳过 ③ 摇杯（保留虎纹），权重自动归一化仍能拿 3★
  const brownRecipe = buildCraftRecipe('brown_sugar_milk')
  assert.equal(brownRecipe.finish.kind, 'skip')
  const qSkip = evaluateCupQuality({ prep: 1, pour: 1, finish: 0, seal: 1, hasFinishStep: false })
  assert.equal(qSkip.stars, 3)
  assert.equal(qSkip.quality, 1)
})

test('CraftBenchSession 防误触：220ms 步间锁、试倒 <0.15 不锁死、料槽上限 +2、0.5s 按住倒掉重做', () => {
  const recipe = buildCraftRecipe('ice_lemon_water', { ice: '正常冰', sugar: '七分糖' })
  const bench = new CraftBenchSession('t-lemon', recipe)

  // 料槽点击上限 target + 2
  const slot0 = recipe.prepSlots[0]
  for (let i = 0; i < slot0.maxCount; i++) {
    assert.equal(bench.tapPrepSlot(0), true)
  }
  assert.equal(bench.tapPrepSlot(0), false, 'exceeding maxCount must be rejected')
  assert.ok(bench.getSnapshot().bounceProgress < 1)
  bench.step(0.2)
  bench.step(0.22)
  assert.equal(bench.getSnapshot().bounceProgress, 1)

  // 确认备料进入 ② 注液并触发 220ms 锁
  assert.equal(bench.confirmPrep(), true)
  assert.equal(bench.getSnapshot().stage, 'pour')
  assert.equal(bench.getSnapshot().locked, true)
  assert.equal(bench.startPour(), false, 'locked stage must ignore premature pour')

  // 解锁后试倒 < 0.15 松手不锁死，可继续按住补倒
  bench.step(CRAFT_STEP_LOCK_SEC + 0.02)
  assert.equal(bench.startPour(), true)
  bench.step(0.15)
  assert.ok(bench.getSnapshot().pourLevel < CRAFT_TEST_POUR_THRESHOLD)
  assert.equal(bench.releasePour(), true)
  assert.equal(bench.getSnapshot().stage, 'pour')
  assert.equal(bench.getSnapshot().pourLocked, false)
  assert.equal(bench.getSnapshot().pourTestHint, true)

  // 继续按住直达目标区松手进入 ③ 摇杯
  assert.equal(bench.startPour(), true)
  for (let i = 0; i < 20; i++) {
    bench.step(0.08)
    if (bench.getSnapshot().pourLevel >= recipe.pour.zoneMin + 0.02) break
  }
  assert.equal(bench.releasePour(), true)
  assert.equal(bench.getSnapshot().stage, 'finish')

  // 按住倒掉 0.5s 重置本杯回 ① 备料，且不重置已累计耗时
  const elapsedBeforeDump = bench.getSnapshot().craftDurationSec
  bench.setDumpHolding(true)
  bench.step(CRAFT_DUMP_HOLD_SEC * 0.5)
  assert.equal(bench.getSnapshot().stage, 'finish')
  const dumpRes = bench.step(CRAFT_DUMP_HOLD_SEC * 0.6)
  assert.equal(dumpRes.dumped, true)
  assert.equal(bench.getSnapshot().stage, 'prep')
  assert.ok(bench.getSnapshot().craftDurationSec > elapsedBeforeDump)

  // 评分纯函数边界检查
  assert.equal(evaluatePrepScore([2, 2], [2, 2]), 1)
  assert.equal(evaluateZoneScore(0.82, 0.76, 0.88).verdict, 'perfect')
  assert.equal(evaluateZoneScore(0.2, 0.76, 0.88).verdict, 'miss')
  assert.equal(evaluateShakeBeatScore(0.05).verdict, 'perfect')
  assert.equal(evaluateShakeBeatScore(0.5).verdict, 'miss')
})

test('经济与防刷铁律：整数元、单杯 <3.5s 记 0 元、单班 ¥180 封顶+10min 冷却、60s 闲置自动结清、每班仅调 1 次 creditReward', () => {
  assert.equal(isDrinksRushHour(12.2), true)
  assert.equal(isDrinksRushHour(18.0), true)
  assert.equal(isDrinksRushHour(15.0), false)

  // < 3.5s 记 0 元
  const tooFast = computeCupWage({
    drinkPriceYuan: 8,
    stars: 3,
    streakBeforeCup: 4,
    customerPatienceRatio: 0.9,
    hour: 12.5,
    craftDurationSec: STAFF_MIN_CRAFT_SEC - 0.1,
  })
  assert.equal(tooFast.rejectedTooFast, true)
  assert.equal(tooFast.totalYuan, 0)

  // 正常满额单杯 <= 9 整数元
  const maxCup = computeCupWage({
    drinkPriceYuan: 8,
    stars: 3,
    streakBeforeCup: 8,
    customerPatienceRatio: 0.9,
    hour: 12.5,
    craftDurationSec: 5.2,
  })
  assert.equal(Number.isSafeInteger(maxCup.totalYuan), true)
  assert.equal(maxCup.totalYuan, 9)

  // 幂等结算仅入账一次
  const storage = createMemoryStorage()
  const mock = createMockCreditor(50)
  const r1 = settleStaffShiftToWallet('shift-a', 24, { creditor: mock.creditor, storage })
  const r2 = settleStaffShiftToWallet('shift-a', 24, { creditor: mock.creditor, storage })
  assert.equal(r1.creditedYuan, 24)
  assert.equal(r2.idempotentReplay, true)
  assert.equal(mock.getBalance(), 74)
  assert.equal(mock.calls[0].source, 'mission_errand')
  assert.equal(mock.calls[0].refId, STAFF_SHIFT_REF_ID)

  // 完整班次：做 3 杯 -> 收工仅触发 1 次 creditReward
  const storage2 = createMemoryStorage()
  const mock2 = createMockCreditor(100)
  let now = 1_700_000_000_000
  const session = new DrinksStaffShiftSession({
    workZones: DRINKS_SHOP_WORK_ZONES,
    getHour: () => 12.5,
    creditor: mock2.creditor,
    storage: storage2,
    nowMs: () => now,
  })
  assert.equal(session.clockIn({ force: true }), true)
  for (let i = 0; i < 3; i++) {
    if (i > 0) {
      for (let s = 0; s < 50; s++) session.step(0.25)
    }
    const done = session.completeActiveCupDeterministic(4.5)
    assert.ok(done && done.wage.totalYuan > 0)
  }
  assert.equal(mock2.calls.length, 0, 'must NOT credit wallet per cup')
  const summary = session.confirmClockOut()
  assert.ok(summary && summary.settled && summary.creditedYuan > 0)
  assert.equal(mock2.calls.length, 1, 'must credit wallet exactly ONCE on shift settlement')
  assert.equal(mock2.getBalance(), 100 + summary.creditedYuan)

  // 单班 ¥180 封顶后触发 10 分钟冷却且拒绝立即再上岗
  const storage3 = createMemoryStorage()
  const mock3 = createMockCreditor(0)
  const capSession = new DrinksStaffShiftSession({
    workZones: DRINKS_SHOP_WORK_ZONES,
    getHour: () => 18.0,
    creditor: mock3.creditor,
    storage: storage3,
    nowMs: () => now,
  })
  assert.equal(capSession.clockIn({ force: true }), true)
  for (let i = 0; i < 40; i++) {
    if (capSession.getSnapshot().settlingOpen) break
    // 推进 12s 补单冷却以合法拿到下一单（验证无法零等待绕过补单节流）
    for (let s = 0; s < 50; s++) capSession.step(0.25)
    capSession.completeActiveCupDeterministic(4.5)
  }
  assert.equal(capSession.getSnapshot().hitCap, true)
  assert.equal(capSession.getSnapshot().settlingOpen, true)
  assert.equal(capSession.getSnapshot().earningsYuan, STAFF_SHIFT_PAY_CAP_YUAN)
  const capSettled = capSession.confirmClockOut()
  assert.equal(capSettled.creditedYuan, STAFF_SHIFT_PAY_CAP_YUAN)
  capSession.updatePlayerLocalPos(DRINKS_SHOP_WORK_ZONES.recruitStandee.x, DRINKS_SHOP_WORK_ZONES.recruitStandee.z)
  assert.equal(capSession.clockIn(), false, 'must block clockIn during 10min cap cooldown')
  assert.ok(capSession.getCooldownRemainingSec() > 0)

  // 闲置 60s 自动结清
  const storage4 = createMemoryStorage()
  const mock4 = createMockCreditor(20)
  const idleSession = new DrinksStaffShiftSession({
    workZones: DRINKS_SHOP_WORK_ZONES,
    getHour: () => 15.0,
    creditor: mock4.creditor,
    storage: storage4,
    nowMs: () => now + 700_000,
  })
  idleSession.clockIn({ force: true })
  idleSession.completeActiveCupDeterministic(4.5)
  for (let i = 0; i < Math.ceil((STAFF_IDLE_SETTLE_SEC + 2) / 0.25); i++) {
    idleSession.step(0.25)
  }
  assert.equal(idleSession.getSnapshot().onDuty, false)
  assert.equal(mock4.calls.length, 1)
  assert.ok(mock4.getBalance() > 20)
})

test('页面重载补结：sessionStorage 遗留待结班次在构造时使用原幂等键自动补结一次', () => {
  const storage = createMemoryStorage()
  const mock = createMockCreditor(10)
  const s1 = new DrinksStaffShiftSession({
    workZones: DRINKS_SHOP_WORK_ZONES,
    creditor: mock.creditor,
    storage,
  })
  s1.clockIn({ force: true })
  s1.completeActiveCupDeterministic(4.5)
  const pendingYuan = s1.getSnapshot().earningsYuan
  assert.ok(pendingYuan > 0)
  assert.equal(mock.calls.length, 0)

  // 模拟页面刷新：重建 session 自动补结
  const s2 = new DrinksStaffShiftSession({
    workZones: DRINKS_SHOP_WORK_ZONES,
    creditor: mock.creditor,
    storage,
  })
  assert.equal(mock.calls.length, 1)
  assert.equal(mock.getBalance(), 10 + pendingYuan)
  assert.equal(s2.getSnapshot().onDuty, false)
})

test('StaffTicketRail 优先认领真实 sim 顾客单、补单节流 >=12s、收工释放未做单且 sim 不变量恒真', () => {
  const sim = createDrinksSim({
    menu: DRINKS_MENU,
    anchors: DRINKS_SHOP_ANCHORS,
    seed: 'staff-sim-handoff',
    open24h: true,
    hourOf: () => 14.5,
  })
  sim.setPlayerStaffMode(true)
  sim.fastForward(45)

  const rail = new StaffTicketRail({ sim })
  const added = rail.pullAvailableTickets({ allowImmediateFirstBackfill: true })
  assert.ok(added.length >= 1)
  assert.ok(rail.listTickets().length <= MAX_STAFF_TICKETS)

  // 完成 1 张单，检查 sim 不变量恒真
  const first = rail.listTickets()[0]
  rail.completeTicket(first.id, 3)
  assert.equal(sim.validateInvariants().ok, true)

  // 补单节流：短时间内不会狂塞补单
  rail.releaseAll()
  const r2 = new StaffTicketRail()
  r2.pullAvailableTickets({ allowImmediateFirstBackfill: true })
  assert.equal(r2.listTickets().length, 1)
  r2.step(BACKFILL_MIN_INTERVAL_SEC * 0.5, false)
  assert.equal(r2.listTickets().length, 1, 'backfill must throttle under 12s')
  r2.step(BACKFILL_MIN_INTERVAL_SEC, false)
  assert.equal(r2.listTickets().length, 1, 'at most 1 concurrent synthetic backfill')

  // 退出员工模式释放未完成认领单
  sim.setPlayerStaffMode(false)
  assert.equal(sim.validateInvariants().ok, true)
})

test('Gate #3 回归护栏：过期走单不原地重领且 F/做茶 不可绕过 12s 补单节流', () => {
  // 1) 过期 sim 订单放回后，同帧和冷却期内绝不重复认领同一 orderId
  const sim = createDrinksSim({
    menu: DRINKS_MENU,
    anchors: DRINKS_SHOP_ANCHORS,
    seed: 'staff-expire-no-reclaim',
    open24h: true,
    clerkCount: 1,
    hourOf: () => 12.5,
  })
  sim.setPlayerStaffMode(true)
  for (let i = 0; i < 400; i++) {
    sim.step(0.25)
    if (sim.getSnapshot().orders.some(o => o.source === 'npc' && o.status === 'queued' && !o.clerkId)) break
  }

  const rail = new StaffTicketRail({ sim })
  const initial = rail.pullAvailableTickets({ allowImmediateFirstBackfill: false })
  const simTicket = initial.find(t => t.simOrderId)
  assert.ok(simTicket, 'should claim at least one real sim order')
  const expiredOrderId = simTicket.simOrderId

  // 推进超过 72s 使该票过期走单
  let expiredList = []
  for (let i = 0; i < 300; i++) {
    const exp = rail.step(0.25, false)
    if (exp.length) {
      expiredList.push(...exp)
      break
    }
  }
  assert.ok(expiredList.some(t => t.simOrderId === expiredOrderId), 'ticket must expire')
  // 同帧和 5 秒内再拉单，绝不能重新认领刚才放回的同一张单
  assert.equal(rail.listTickets().some(t => t.simOrderId === expiredOrderId), false)
  rail.pullAvailableTickets()
  assert.equal(rail.listTickets().some(t => t.simOrderId === expiredOrderId), false)
  for (let i = 0; i < 20; i++) rail.step(0.25, false)
  assert.equal(rail.listTickets().some(t => t.simOrderId === expiredOrderId), false)
  assert.equal(sim.validateInvariants().ok, true)
  rail.releaseAll()

  // 2) 无真实顾客时：入职首杯可立即做，出杯后立即按 F/openCraftBench 不可绕过 12s 补单节流
  const storage = createMemoryStorage()
  const mock = createMockCreditor(50)
  const session = new DrinksStaffShiftSession({
    workZones: DRINKS_SHOP_WORK_ZONES,
    creditor: mock.creditor,
    storage,
  })
  assert.equal(session.clockIn({ force: true }), true)
  assert.ok(session.completeActiveCupDeterministic(4.5))
  assert.equal(session.getSnapshot().cupsServed, 1)
  assert.equal(session.getSnapshot().tickets.length, 0)
  assert.equal(session.openCraftBench(), false, 'openCraftBench must NOT bypass 12s backfill throttle after first cup')
  // 推进 12.25s 后合法补单
  for (let i = 0; i < 50; i++) session.step(0.25)
  assert.equal(session.getSnapshot().tickets.length, 1)
  assert.equal(session.openCraftBench(), true)
  session.confirmClockOut()
})

test('3D 舞台/员工服/立牌/镜头偏移契约：0 光源、复用 IDOK-317 桌面杯、零 outfits.ts 依赖', () => {
  const uniformSrc = readFileSync(join(HERE, 'uniform.ts'), 'utf8')
  assert.equal(/from\s+['"][^'"]*outfits/m.test(uniformSrc), false, 'uniform.ts must never import walk/outfits.ts')

  const parent = new THREE.Group()
  const anchors = resolveDrinksStaffAnchors({ workZones: DRINKS_SHOP_WORK_ZONES })
  const stage = createDrinksStaffStage({ parent, anchors })
  assert.equal(stage.getMetrics().lightsCount, 0)
  assert.equal(stage.getMetrics().recruitStandeeMounted, true)

  const standeeBounds = buildRecruitStandee().getBounds()
  assert.ok(standeeBounds.heightM >= 1.0 && standeeBounds.heightM <= 1.25)

  const sim = createDrinksSim({
    menu: DRINKS_MENU,
    anchors: DRINKS_SHOP_ANCHORS,
    seed: 'staff-stage-test',
    open24h: true,
  })
  const audio = createDrinksAudio({ syncRidePref: false })
  const camera = new THREE.PerspectiveCamera(50, 16 / 9, 0.1, 500)
  const controller = createDrinksStaffController({
    parent,
    workZones: DRINKS_SHOP_WORK_ZONES,
    sim,
    audio,
    camera,
    creditor: createMockCreditor(100).creditor,
  })

  // 穿脱员工服
  const mockFigure = new THREE.Group()
  const head = new THREE.Group()
  head.name = 'Head'
  const torso = new THREE.Group()
  torso.name = 'Torso'
  mockFigure.add(head, torso)
  const uniform = createStaffUniformController()
  assert.equal(uniform.equip(mockFigure), true)
  assert.equal(uniform.isEquipped(), true)
  assert.ok(uniform.getTriangles() > 40)
  uniform.unequip()
  assert.equal(uniform.isEquipped(), false)
  uniform.dispose()

  // 镜头 setViewOffset 激活与清除
  const camCtrl = createDrinksBenchCameraController(camera)
  camCtrl.setActive(true)
  camCtrl.step(0.4)
  assert.equal(camCtrl.getState().active, true)
  assert.ok(camCtrl.getState().offsetY > 0)
  camCtrl.setActive(false)
  camCtrl.step(0.4)
  assert.equal(camCtrl.getState().offsetY, 0)
  camCtrl.dispose()

  // 探针走通全班次：上岗 -> 开制作台（3D 杯体按工位显现） -> 完杯 -> 收工
  const probe = controller.getProbe()
  assert.equal(probe.clockIn(true), true)
  assert.equal(probe.openCraft(undefined, 'pearl_milk_tea'), true)
  controller.update({
    dtSec: 0.05,
    playerLocalX: anchors.teaMilkStation.x,
    playerLocalZ: anchors.teaMilkStation.z,
    distanceM: 1.5,
    insideShop: true,
    figure: mockFigure,
    hudAllowed: true,
  })
  assert.equal(controller.stage.getMetrics().cupVisible, true)
  assert.equal(controller.stage.getMetrics().activeCupDrinkId, 'pearl_milk_tea')
  assert.equal(controller.stage.getMetrics().lightsCount, 0)
  assert.equal(controller.uniform.isEquipped(), true)

  const served = probe.completeActiveCup(4.5)
  assert.ok(served && served.completion.report.stars === 3)
  const out = probe.clockOut()
  assert.ok(out && out.creditedYuan > 0)
  assert.equal(controller.uniform.isEquipped(), false)

  controller.dispose()
  stage.dispose()
  audio.dispose()
})

test('IDOK-732 员工通道双扇翻板门 + 地面进工位引导 + 「进工位」键：与碰撞同源开合、净宽 >= 1.75m、<= 600 三角、0 光源', async () => {
  const parent = new THREE.Group()
  const anchors = resolveDrinksStaffAnchors({ workZones: DRINKS_SHOP_WORK_ZONES })
  const gate = anchors.staffCounterGate
  const sim = createDrinksSim({
    menu: DRINKS_MENU,
    anchors: DRINKS_SHOP_ANCHORS,
    seed: 'staff-gate-test',
    open24h: true,
  })
  const audio = createDrinksAudio({ syncRidePref: false })
  const camera = new THREE.PerspectiveCamera(50, 16 / 9, 0.1, 500)
  const controller = createDrinksStaffController({
    parent,
    workZones: DRINKS_SHOP_WORK_ZONES,
    sim,
    audio,
    camera,
    creditor: createMockCreditor(100).creditor,
  })
  const probe = controller.getProbe()
  const metrics = () => probe.getStageMetrics()
  const run = (sec, dt = 1 / 30) => {
    let snap = probe.getState()
    for (let t = 0; t < sec - 1e-9; t += dt) snap = probe.step(dt)
    return snap
  }
  const front = { x: (gate.minX + gate.maxX) / 2, z: gate.maxZ + 1.2 }

  // 几何预算：两扇 + 门垛单材质 vertexColors，<= 600 三角，整棵舞台零光源
  const gateGroup = parent.getObjectByName('drinks-staff-gate')
  const eastLeaf = parent.getObjectByName('drinks-staff-gate-leaf-east')
  const westLeaf = parent.getObjectByName('drinks-staff-gate-leaf-west')
  assert.ok(gateGroup && eastLeaf && westLeaf)
  let gateTris = 0
  const gateMats = new Set()
  gateGroup.traverse(o => {
    if (!o.isMesh) return
    const g = o.geometry
    gateTris += (g.index ? g.index.count : g.getAttribute('position').count) / 3
    gateMats.add(o.material)
  })
  assert.ok(gateTris > 0 && gateTris <= 600, `gate tris ${gateTris}`)
  assert.equal(gateMats.size, 1)
  assert.equal([...gateMats][0].vertexColors, true)
  let lights = 0
  parent.traverse(o => {
    if (o.isLight) lights++
  })
  assert.equal(lights, 0)
  assert.equal(metrics().lightsCount, 0)

  // 未上岗：门关闭、与吧台沿对齐（两扇同处铰轴线，中缝 <= 8cm），无地面引导
  probe.setLocalPos(front.x, front.z)
  run(0.5)
  assert.equal(metrics().staffGateOpen, false)
  assert.equal(metrics().staffGateAngleRad, 0)
  assert.equal(metrics().staffGuideVisible, false)
  parent.updateMatrixWorld(true)
  const closedE = new THREE.Box3().setFromObject(eastLeaf)
  const closedW = new THREE.Box3().setFromObject(westLeaf)
  for (const b of [closedE, closedW]) {
    assert.ok(Math.abs((b.min.z + b.max.z) / 2 - gate.pivotZ) < 0.005)
    assert.ok(b.max.y <= 1.0 && b.min.y >= 0)
  }
  assert.ok(closedE.min.x >= gate.minX - 0.03 && closedW.max.x <= gate.maxX + 1e-3)
  const closedGap = closedW.min.x - closedE.max.x
  assert.ok(closedGap > 0 && closedGap <= 0.08, `closed center gap ${closedGap}`)

  // 上岗（仍在前厅）：门与碰撞同帧开始打开（弹簧摆开而非瞬切），全开后地面引导呼吸显示
  assert.equal(probe.clockIn(true), true)
  probe.setLocalPos(front.x, front.z)
  let snap = run(0.1)
  assert.equal(snap.onDuty, true)
  assert.equal(snap.inBackstage, false)
  assert.equal(metrics().staffGateOpen, true)
  const early = metrics().staffGateAngleRad
  assert.ok(early > 0 && early < DRINKS_STAFF_GATE_OPEN_RAD, `swing, not snap: ${early}`)
  run(2)
  assert.ok(Math.abs(metrics().staffGateAngleRad - DRINKS_STAFF_GATE_OPEN_RAD) < 1e-3)
  assert.ok(Math.abs(DRINKS_STAFF_GATE_OPEN_RAD - (95 * Math.PI) / 180) < 1e-9)
  assert.equal(metrics().staffGuideVisible, true)

  // 全开：两扇摆向后场 -Z，净宽 >= 1.75m；扇尖远离备料台 / 后场货箱，东扇不戳东墙
  parent.updateMatrixWorld(true)
  const openE = new THREE.Box3().setFromObject(eastLeaf)
  const openW = new THREE.Box3().setFromObject(westLeaf)
  const clearWidth = openW.min.x - openE.max.x
  assert.ok(clearWidth >= 1.75, `open clear width ${clearWidth.toFixed(3)}`)
  assert.ok(openE.max.z <= gate.pivotZ + 0.03 && openW.max.z <= gate.pivotZ + 0.03)
  assert.ok(Math.min(openE.min.z, openW.min.z) > DRINKS_SHOP_ANCHORS.prepBar.maxZ + 1.0)
  assert.ok(openE.min.x >= anchors.backstageBounds.minX)

  // 地面引导：贴地 V 箭头自门外经门洞指向奶茶工位，止于工位环外，呼吸透明度不过曝
  const guide = parent.getObjectByName('drinks-staff-guide')
  assert.ok(guide && guide.children.length >= 3)
  const tea = anchors.teaMilkStation
  for (const c of guide.children) {
    assert.ok(Math.abs(c.position.y - 0.016) < 1e-6)
    assert.ok(c.material.transparent && c.material.depthWrite === false)
    assert.ok(c.material.opacity > 0 && c.material.opacity <= 0.72 + 1e-9)
  }
  const first = guide.children[0]
  const last = guide.children[guide.children.length - 1]
  assert.ok(first.position.x > gate.minX && first.position.x < gate.maxX && first.position.z > gate.maxZ)
  assert.ok(Math.hypot(last.position.x - tea.x, last.position.z - tea.z) >= 0.6)

  // 打开制作台时引导隐去，关闭后恢复
  assert.equal(probe.openCraft(undefined, 'pearl_milk_tea'), true)
  run(1)
  assert.equal(metrics().staffGuideVisible, false)
  assert.equal(probe.closeCraft(), true)
  run(0.5)
  assert.equal(metrics().staffGuideVisible, true)

  // 一键进工位：进入后场，门保持打开、引导淡出
  assert.equal(await probe.enterWorkstation(), true)
  snap = run(1.5)
  assert.equal(snap.inBackstage, true)
  assert.equal(metrics().staffGateOpen, true)
  assert.equal(metrics().staffGuideVisible, false)

  // 走回前厅收工：门回摆关闭（轻欠阻尼回正，不越 -12° 限位），引导不再出现
  probe.setLocalPos(front.x, front.z)
  run(0.1)
  probe.clockOut()
  assert.equal(probe.getState().onDuty, false)
  let minAngle = Infinity
  for (let i = 0; i < 120; i++) {
    probe.step(1 / 30)
    minAngle = Math.min(minAngle, metrics().staffGateAngleRad)
    assert.equal(metrics().staffGateOpen, false)
  }
  assert.ok(minAngle >= (-12 * Math.PI) / 180 - 1e-9)
  assert.equal(metrics().staffGateAngleRad, 0)
  assert.equal(metrics().staffGuideVisible, false)

  // 未上岗从前厅贴近员工门滞回区（未锁存）：绝不误开门放行顾客进入后场
  probe.setLocalPos(front.x, 0.32)
  snap = run(0.1)
  assert.equal(snap.inBackstage, false)
  assert.equal(snap.inStaffGateZone, true)
  assert.equal(snap.staffGateOpen, false)
  assert.equal(metrics().staffGateOpen, false)

  // 重新上岗进入后场并就地收工：60fps 逐帧跨过 z=-0.63 门洞直至完全脱出 z>+0.42 期间门保持打开，彻底脱离后立即关门且再次折返不再开门
  assert.equal(probe.clockIn(true), true)
  assert.equal(await probe.enterWorkstation(), true)
  probe.clockOut()
  assert.equal(probe.getState().onDuty, false)
  for (const z of [-0.75, -0.62, -0.44, -0.13, 0.21, 0.38]) {
    probe.setLocalPos(front.x, z)
    snap = probe.step(1 / 60)
    assert.equal(snap.staffGateOpen, true, `gate must stay latched open while exiting at z=${z}`)
    assert.equal(metrics().staffGateOpen, true, `3D gate must stay open while exiting at z=${z}`)
  }
  probe.setLocalPos(front.x, 0.5)
  snap = probe.step(1 / 60)
  assert.equal(snap.inStaffGateZone, false)
  assert.equal(snap.staffGateOpen, false)
  assert.equal(metrics().staffGateOpen, false)
  // 脱离后再回头贴近门洞，保持锁定
  probe.setLocalPos(front.x, 0.3)
  snap = probe.step(1 / 60)
  assert.equal(snap.inStaffGateZone, true)
  assert.equal(snap.staffGateOpen, false)
  assert.equal(metrics().staffGateOpen, false)

  // HUD「进工位」键：同条件显示、委托点击接线、山水印 token 实色 + 细线，无渐变 / 模糊
  const hudSrc = readFileSync(join(HERE, 'hud.ts'), 'utf8')
  assert.match(hudSrc, /readonly onEnterWorkstation\?: \(\) => void/)
  assert.match(hudSrc, /'dsb-key dsb-key--line', \{ type: 'button', 'data-staff-action': 'enter-station' \}, '进工位'/)
  assert.match(hudSrc, /case 'enter-station':\s*opts\.onEnterWorkstation\?\.\(\)/)
  assert.match(
    hudSrc,
    /enterBtn,\s*!opts\.onEnterWorkstation \|\| !snap\.onDuty \|\| snap\.inBackstage \|\| snap\.craftingOpen \|\| snap\.settlingOpen/,
  )
  const cssSrc = readFileSync(join(HERE, 'hud.css'), 'utf8')
  const lineRules = cssSrc.match(/\.dsb-key--line[^{]*\{[^}]*\}/g) ?? []
  assert.ok(lineRules.length >= 2)
  for (const rule of lineRules) {
    assert.doesNotMatch(rule, /gradient|blur|backdrop-filter|#[0-9a-f]{3,8}\b/i)
    assert.match(rule, /var\(--ui-/)
  }
  const ctrlSrc = readFileSync(join(HERE, 'controller.ts'), 'utf8')
  assert.match(ctrlSrc, /onEnterWorkstation: \(\) => \{\s*void enterWorkstation\(\)/)

  controller.dispose()
  audio.dispose()
})
