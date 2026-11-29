import test from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import * as THREE from 'three'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { bindRotation, cameraAnchorLocalPose, cameraHoldLayer } from '../../walk/camera-hold.ts'
import {
  _withDrinkInFlightLockForTest,
  createDrinkLockKey,
  purchaseDrinkWithWallet,
  refundDrinkWithWallet,
} from './payment-core.ts'
import {
  DRINK_FINISH_FADE_SEC,
  DRINK_HOLD_STORAGE_KEY,
  DRINK_SIP_HOTKEY,
  DRINK_SIP_LATENCY_SEC,
  DRINK_SIP_RAMP_SEC,
  DrinkHoldSession,
  ORIGIN_MAIN_KEY_AUDIT,
  bakeDrinkHandFingerPose,
  computeDrinkCupGripOffset,
  createDrinkHoldVisual,
  evaluateHoldHostAction,
  mountDrinkHoldHud,
  readHoldHostState,
  resolveCupEmptyDurationSec,
  sampleCupOuterRadiusAtY,
} from './hold-controller.ts'
import { createDrinkCupModel } from './cup-model.ts'
import { createDrinkStrawAudio, DRINK_LOW_ENERGY_THRESHOLD } from './straw-audio.ts'
import { DEFAULT_DRINKS_SKIN, DRINKS_MENU, getDrinkById } from '../menu/menu.ts'

function createMockWallet(initialMoney, opts) {
  let persisted = { money: initialMoney, updatedAt: 1000, economy: { txHistoryRing: [] } }
  let memoryMoney = initialMoney
  let failPersist = Boolean(opts?.failPersist)
  const events = []

  const clone = src => ({
    money: src.money,
    updatedAt: src.updatedAt,
    economy: { txHistoryRing: src.economy.txHistoryRing.map(x => ({ ...x })) },
  })

  const wallet = {
    getBalance: () => memoryMoney,
    getSnapshot: () => clone(persisted),
    cloneSnapshot: clone,
    persist: next => {
      if (failPersist) return false
      persisted = clone(next)
      return true
    },
    commitMoney: money => {
      memoryMoney = money
    },
    emitMoneyChange: (delta, balance) => {
      events.push({ kind: 'money:change', delta, balance })
    },
    emitShopBuy: (_shopId, _itemId, price) => {
      events.push({ kind: 'shop:buy', price })
    },
  }

  return {
    wallet,
    events,
    setFailPersist: on => { failPersist = on },
    getPersistedSave: () => persisted,
  }
}

test('主钱包饮品扣款：余额不足精确拒绝且零扣款，不扣负余额', () => {
  const { wallet, events, getPersistedSave } = createMockWallet(5)
  const tea = getDrinkById('mango_pomelo_sago') // ¥10

  const poor = purchaseDrinkWithWallet(
    {
      menuItemId: tea.id,
      quantity: 1,
      expectedUnitPrice: tea.price,
      idempotencyKey: 'drink_poor_1',
    },
    wallet,
    2000,
  )

  assert.equal(poor.ok, false)
  assert.equal(poor.code, 'INSUFFICIENT_FUNDS')
  assert.equal(poor.charged, 0)
  assert.equal(poor.balanceAfter, 5)
  assert.equal(poor.deficit, 5)
  assert.equal(wallet.getBalance(), 5)
  assert.equal(getPersistedSave().money, 5)
  assert.equal(events.length, 0)

  const twoPoor = purchaseDrinkWithWallet(
    {
      menuItemId: 'ice_lemon_water', // ¥4 x 2 = ¥8
      quantity: 2,
      expectedUnitPrice: 4,
      idempotencyKey: 'drink_poor_qty2',
    },
    wallet,
    2001,
  )
  assert.equal(twoPoor.ok, false)
  assert.equal(twoPoor.code, 'INSUFFICIENT_FUNDS')
  assert.equal(twoPoor.deficit, 3)
  assert.equal(wallet.getBalance(), 5)
})

test('主钱包饮品扣款：付款重复点击幂等拦截 + 同步重入锁 + 写盘失败回滚', () => {
  const { wallet, events, setFailPersist, getPersistedSave } = createMockWallet(30)
  const item = getDrinkById('pearl_milk_tea') // ¥6

  const lockKey = createDrinkLockKey(DEFAULT_DRINKS_SKIN.shopId, item.id, 'burst_key_1')
  const locked = _withDrinkInFlightLockForTest(lockKey, () =>
    purchaseDrinkWithWallet(
      {
        menuItemId: item.id,
        quantity: 1,
        expectedUnitPrice: item.price,
        idempotencyKey: 'burst_key_1',
      },
      wallet,
      3000,
    ),
  )
  assert.equal(locked.ok, false)
  assert.equal(locked.code, 'IN_FLIGHT')
  assert.equal(wallet.getBalance(), 30)

  const results = []
  for (let i = 0; i < 10; i++) {
    results.push(
      purchaseDrinkWithWallet(
        {
          menuItemId: item.id,
          quantity: 1,
          expectedUnitPrice: item.price,
          idempotencyKey: 'burst_key_1',
        },
        wallet,
        3010 + i,
      ),
    )
  }

  assert.equal(results[0].ok, true)
  assert.equal(results[0].code, 'OK')
  assert.equal(results[0].charged, 6)
  assert.equal(results[0].balanceAfter, 24)
  assert.ok(results[0].txId)

  for (let i = 1; i < results.length; i++) {
    assert.equal(results[i].ok, true)
    assert.equal(results[i].code, 'IDEMPOTENT_REPLAY')
    assert.equal(results[i].charged, 0)
    assert.equal(results[i].balanceAfter, 24)
    assert.equal(results[i].txId, results[0].txId)
  }
  assert.equal(wallet.getBalance(), 24)
  assert.equal(events.filter(e => e.kind === 'shop:buy').length, 1)

  const secondCup = purchaseDrinkWithWallet(
    {
      menuItemId: item.id,
      quantity: 2,
      expectedUnitPrice: item.price,
      idempotencyKey: 'second_order_key',
    },
    wallet,
    3100,
  )
  assert.equal(secondCup.ok, true)
  assert.equal(secondCup.charged, 12)
  assert.equal(secondCup.balanceAfter, 12)

  const mismatch = purchaseDrinkWithWallet(
    {
      menuItemId: item.id,
      quantity: 1,
      expectedUnitPrice: 1,
      idempotencyKey: 'stale_price_key',
    },
    wallet,
    3200,
  )
  assert.equal(mismatch.ok, false)
  assert.equal(mismatch.code, 'PRICE_MISMATCH')
  assert.equal(mismatch.expectedUnitPrice, 6)
  assert.equal(wallet.getBalance(), 12)

  setFailPersist(true)
  const failRes = purchaseDrinkWithWallet(
    {
      menuItemId: 'ice_lemon_water',
      quantity: 1,
      expectedUnitPrice: 4,
      idempotencyKey: 'persist_fail_key',
    },
    wallet,
    3300,
  )
  assert.equal(failRes.ok, false)
  assert.equal(failRes.code, 'PERSIST_FAILED')
  assert.equal(wallet.getBalance(), 12)
  assert.equal(getPersistedSave().money, 12)
  setFailPersist(false)

  const refund1 = refundDrinkWithWallet(
    {
      menuItemId: item.id,
      quantity: 2,
      amount: 12,
      idempotencyKey: 'second_order_key',
      reason: 'shop_closed',
    },
    wallet,
    3400,
  )
  assert.equal(refund1.ok, true)
  assert.equal(refund1.refunded, 12)
  assert.equal(refund1.balanceAfter, 24)

  const refund2 = refundDrinkWithWallet(
    {
      menuItemId: item.id,
      quantity: 2,
      amount: 12,
      idempotencyKey: 'second_order_key',
      reason: 'shop_closed',
    },
    wallet,
    3401,
  )
  assert.equal(refund2.ok, true)
  assert.equal(refund2.code, 'IDEMPOTENT_REPLAY')
  assert.equal(refund2.refunded, 0)
  assert.equal(wallet.getBalance(), 24)

  // 未购买过的订单退款与超额退款均被拒绝
  const fakeRefund = refundDrinkWithWallet(
    {
      menuItemId: item.id,
      quantity: 1,
      amount: 6,
      idempotencyKey: 'never_paid_key',
      reason: 'fake',
    },
    wallet,
    3402,
  )
  assert.equal(fakeRefund.ok, false)
  assert.equal(fakeRefund.code, 'PURCHASE_NOT_FOUND')
  assert.equal(wallet.getBalance(), 24)

  const buyOne = purchaseDrinkWithWallet(
    {
      menuItemId: 'ice_lemon_water',
      quantity: 1,
      expectedUnitPrice: 4,
      idempotencyKey: 'single_cup_key',
    },
    wallet,
    3410,
  )
  assert.equal(buyOne.ok, true)
  assert.equal(wallet.getBalance(), 20)

  const overRefund = refundDrinkWithWallet(
    {
      menuItemId: 'ice_lemon_water',
      quantity: 1,
      amount: 10,
      idempotencyKey: 'single_cup_key',
      reason: 'over',
    },
    wallet,
    3411,
  )
  assert.equal(overRefund.ok, false)
  assert.equal(overRefund.code, 'AMOUNT_EXCEEDS_CHARGE')
  assert.equal(wallet.getBalance(), 20)
})

test('真实 glol.save.v1 钱包联调：验证 payment.ts 扣款写盘、不碰 glol.mifen.v1 且余额不足拒绝', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'glol-drinks-pay-'))
  try {
    const gameOut = join(dir, 'game.mjs')
    const payOut = join(dir, 'pay.mjs')
    await Promise.all([
      build({ entryPoints: ['web/src/game/index.ts'], outfile: gameOut, bundle: true, format: 'esm', platform: 'node', logLevel: 'silent' }),
      build({ entryPoints: ['web/src/drinks/hold/payment.ts'], outfile: payOut, bundle: true, format: 'esm', platform: 'node', logLevel: 'silent' }),
    ])
    // 注意：bundle 各自打包会有独立模块状态，因此联合入口一次性打包来测真实共享状态
    const combinedOut = join(dir, 'combined.mjs')
    const entry = join(dir, 'entry.ts')
    const { writeFile } = await import('node:fs/promises')
    await writeFile(
      entry,
      `
export * from '${join(process.cwd(), 'web/src/game/index.ts').replace(/\\/g, '/')}'
export { purchaseDrink, refundDrinkPurchase } from '${join(process.cwd(), 'web/src/drinks/hold/payment.ts').replace(/\\/g, '/')}'
`,
    )
    await build({ entryPoints: [entry], outfile: combinedOut, bundle: true, format: 'esm', platform: 'node', logLevel: 'silent' })
    const mod = await import(pathToFileURL(combinedOut).href)

    const map = new Map()
    map.set('glol.mifen.v1', JSON.stringify({ funds: 888 }))
    const store = {
      getItem: k => (map.has(k) ? map.get(k) : null),
      setItem: (k, v) => { map.set(k, String(v)) },
      removeItem: k => { map.delete(k) },
    }
    mod.setSaveStorageForTest(store)
    mod._resetGameStateForTest()
    mod.resetSaveForTesting(9, store) // 主钱包 ¥9

    const r1 = mod.purchaseDrink({ menuItemId: 'pearl_milk_tea', quantity: 1, expectedUnitPrice: 6, idempotencyKey: 'real_buy_1' })
    assert.equal(r1.ok, true)
    assert.equal(r1.charged, 6)
    assert.equal(mod.getState().money, 3)

    // 重复点击同一 idempotencyKey 不重扣
    const r1Dup = mod.purchaseDrink({ menuItemId: 'pearl_milk_tea', quantity: 1, expectedUnitPrice: 6, idempotencyKey: 'real_buy_1' })
    assert.equal(r1Dup.code, 'IDEMPOTENT_REPLAY')
    assert.equal(r1Dup.charged, 0)
    assert.equal(mod.getState().money, 3)

    // 再点一杯 ¥4，主钱包只剩 ¥3 -> 余额不足拒绝
    const r2Poor = mod.purchaseDrink({ menuItemId: 'ice_lemon_water', quantity: 1, expectedUnitPrice: 4, idempotencyKey: 'real_buy_2' })
    assert.equal(r2Poor.ok, false)
    assert.equal(r2Poor.code, 'INSUFFICIENT_FUNDS')
    assert.equal(r2Poor.deficit, 1)
    assert.equal(mod.getState().money, 3)

    // 持久化落地到 glol.save.v1，且米粉营业款 glol.mifen.v1 丝毫未动
    const savedMain = JSON.parse(map.get('glol.save.v1'))
    assert.equal(savedMain.money, 3)
    assert.equal(JSON.parse(map.get('glol.mifen.v1')).funds, 888)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('长按持续喝能量条连续扣减 + 松手即停 + 3D杯液面同步下降 + 吸管音效生命周期', () => {
  const session = new DrinkHoldSession({ storage: null })
  const lemon = getDrinkById('ice_lemon_water') // 700ml -> 5.4s 喝完
  const cup = createDrinkCupModel()
  cup.setDrink(lemon)
  const audio = createDrinkStrawAudio({ muted: true })

  // 空手不可启动
  assert.equal(session.getSnapshot().active, false)
  assert.equal(session.startDrinking().code, 'NO_DRINK')
  assert.equal(session.sip().code, 'NO_DRINK')

  // 取杯：100% 满格能量条，700ml
  const s0 = session.pickup(lemon, { ice: '少冰', sugar: '七分糖' }, 'ord_hold_1')
  assert.equal(s0.active, true)
  assert.equal(s0.state, 'holding')
  assert.equal(s0.energy, 1)
  assert.equal(s0.energyPct, 100)
  assert.equal(s0.fillRatio, 1)
  assert.equal(s0.drinking, false)

  // 长按开始持续喝 -> 前 DRINK_SIP_LATENCY_SEC 内抬杯蓄压不秒掉能量，随后平滑连续消耗
  assert.equal(session.startDrinking().ok, true)
  assert.equal(session.startDrinking().code, 'ALREADY_DRINKING')
  audio.triggerStrawPoke()
  audio.setDrinking(true, 1)

  // 验证起吸延迟手感（0.10s < 0.14s 抬杯阶段：手臂抬起但余量暂稳在 100%）
  session.step(0.1)
  assert.equal(session.getSnapshot().energy, 1)
  assert.ok(session.getSnapshot().sipProgress > 0.5)

  const energies = []
  for (let i = 0; i < 4; i++) {
    session.step(0.25)
    energies.push(session.getSnapshot().energy)
    cup.setFillRatio(session.getSnapshot().fillRatio)
  }
  // 验证能量严格连续递减（非整口阶跃），且符合蓄压曲线积分
  assert.ok(energies[0] > energies[1] && energies[1] > energies[2] && energies[2] > energies[3])
  const totalElapsed = 0.1 + 4 * 0.25
  const effectiveSec = totalElapsed - DRINK_SIP_LATENCY_SEC - DRINK_SIP_RAMP_SEC * 0.5
  const expectedAfter = 1 - effectiveSec / resolveCupEmptyDurationSec(lemon)
  assert.ok(Math.abs(energies[3] - expectedAfter) < 1e-4)
  assert.ok(session.getSnapshot().sipProgress > 0.8)

  // 松手立即停止：继续空转 2.0s 能量与液面一丝不动
  const frozenEnergy = session.getSnapshot().energy
  assert.equal(session.stopDrinking(), true)
  audio.setDrinking(false, frozenEnergy)
  assert.equal(session.stopDrinking(), false)
  for (let k = 0; k < 10; k++) session.step(0.2)
  assert.equal(session.getSnapshot().state, 'holding')
  assert.equal(session.getSnapshot().drinking, false)
  assert.equal(session.getSnapshot().energy, frozenEnergy)
  assert.equal(session.getSnapshot().sipProgress, 0)
  assert.equal(audio.getStats().active, false)
  assert.equal(audio.getStats().pokeCount, 1)
  assert.equal(audio.getStats().drawPulseCount, 1)
  assert.equal(audio.getStats().lowWarningCount, 0)

  // 暂停保护期间不可喝
  session.setPaused(true)
  assert.equal(session.startDrinking().code, 'PAUSED')
  assert.equal(session.sip().code, 'PAUSED')
  session.setPaused(false)

  // 继续长按跨过 DRINK_LOW_ENERGY_THRESHOLD -> 触发快空预警音一次且不刷屏 -> 喝空收回
  assert.equal(session.startDrinking().ok, true)
  let lowTriggeredCountDuringSip = 0
  let finishedNow = false
  for (let i = 0; i < 40; i++) {
    if (session.step(0.2)) finishedNow = true
    const snapNow = session.getSnapshot()
    if (snapNow.drinking) {
      audio.setDrinking(true, snapNow.energy)
      if (snapNow.energy <= DRINK_LOW_ENERGY_THRESHOLD) lowTriggeredCountDuringSip += 1
    }
    cup.setFillRatio(snapNow.fillRatio)
  }
  assert.equal(finishedNow, true)
  assert.ok(lowTriggeredCountDuringSip >= 1)
  assert.equal(audio.getStats().lowWarningCount, 1)
  audio.triggerComplete()
  const endSnap = session.getSnapshot()
  assert.equal(endSnap.state, 'idle')
  assert.equal(endSnap.active, false)
  assert.equal(endSnap.energy, 0)
  assert.equal(endSnap.fillRatio, 0)
  assert.equal(endSnap.syncState.holding, false)
  assert.equal(audio.getStats().completeCount, 1)

  // 10 款饮品均可在 3D 杯模正常切换，且冷饮含冷凝水珠、热饮/圣代关闭冷珠并切出瓦楞/碗型
  for (const item of DRINKS_MENU) {
    cup.setDrink(item)
    cup.setFillRatio(0.42)
    const cond = cup.group.getObjectByName('drinks-condensation')
    const ribs = cup.group.getObjectByName('drinks-corrugated-ribs')
    assert.ok(cond)
    assert.ok(ribs)
    if (item.id === 'brown_sugar_milk') {
      assert.equal(cond.visible, false)
      assert.equal(ribs.visible, true)
    } else if (item.id === 'sundae_cup') {
      assert.equal(cond.visible, false)
      assert.equal(ribs.visible, false)
    } else {
      assert.equal(cond.visible, true)
      assert.equal(ribs.visible, false)
    }
  }

  // 主动收起
  session.pickup(lemon)
  assert.equal(session.discard(), true)
  assert.equal(session.discard(), false)
  cup.dispose()
  audio.dispose()
})

function installFakeDom() {
  const makeEl = tag => {
    const attrs = new Map()
    const el = {
      tagName: tag.toUpperCase(),
      className: '',
      classList: {
        _s: new Set(),
        toggle(c, force) {
          if (force) el.classList._s.add(c)
          else el.classList._s.delete(c)
        },
        contains: c => el.classList._s.has(c),
      },
      hidden: false,
      disabled: false,
      style: {},
      dataset: {},
      children: [],
      _listeners: new Map(),
      _innerHTML: '',
      _textContent: '',
      getContext() { return null },
      setAttribute(k, v) { attrs.set(k, String(v)) },
      getAttribute(k) { return attrs.get(k) ?? null },
      hasAttribute(k) { return attrs.has(k) },
      removeAttribute(k) { attrs.delete(k) },
      append(...nodes) { el.children.push(...nodes) },
      remove() {},
      addEventListener(t, fn) {
        if (!el._listeners.has(t)) el._listeners.set(t, [])
        el._listeners.get(t).push(fn)
      },
      dispatch(t, ev = {}) {
        for (const fn of el._listeners.get(t) ?? []) fn({ preventDefault() {}, button: 0, pointerType: 'touch', pointerId: 1, ...ev })
      },
      querySelector(sel) {
        const m = sel.match(/^\[([a-zA-Z0-9_-]+)(?:="([^"]*)")?\]$/)
        if (!m) return null
        return el.children.find(c => (m[2] === undefined ? c.hasAttribute(m[1]) : c.getAttribute(m[1]) === m[2])) ?? null
      },
      set innerHTML(v) {
        el._innerHTML = String(v)
        const matches = [...el._innerHTML.matchAll(/<(span|i|button|div)\b([^>]*)>/g)]
        el.children = matches.map(m => {
          const ch = makeEl(m[1])
          for (const am of m[2].matchAll(/([a-zA-Z0-9_-]+)(?:="([^"]*)")?/g)) {
            ch.setAttribute(am[1], am[2] ?? '')
          }
          return ch
        })
      },
      get innerHTML() { return el._innerHTML },
      set textContent(v) { el._textContent = String(v) },
      get textContent() { return el._textContent },
    }
    return el
  }

  const winListeners = new Map()
  const prevDoc = globalThis.document
  const prevWin = globalThis.window
  const body = makeEl('body')
  globalThis.document = { body, hidden: false, createElement: tag => makeEl(tag), addEventListener() {}, removeEventListener() {} }
  globalThis.window = {
    addEventListener: (t, fn) => {
      if (!winListeners.has(t)) winListeners.set(t, [])
      winListeners.get(t).push(fn)
    },
    removeEventListener: (t, fn) => {
      winListeners.set(t, (winListeners.get(t) ?? []).filter(x => x !== fn))
    },
  }

  const fireWin = (type, code, extra = {}) => {
    for (const fn of winListeners.get(type) ?? []) {
      fn({ code, repeat: false, altKey: false, ctrlKey: false, metaKey: false, target: null, ...extra })
    }
  }

  const restore = () => {
    globalThis.document = prevDoc
    globalThis.window = prevWin
  }

  return { body, fireWin, restore }
}

test('手捧饮品刷新恢复(连续能量) + 键位避让(KeyY/KeyH让位给KeyI长按松手) + 骑车自动收杯 + 拍照暂隐', () => {
  const mem = new Map()
  const storage = {
    getItem: k => (mem.has(k) ? mem.get(k) : null),
    setItem: (k, v) => { mem.set(k, String(v)) },
    removeItem: k => { mem.delete(k) },
  }

  // 1) 刷新恢复：拿 ¥6 珍珠奶茶 (4.5s 喝完) 长按喝 1.35s 松手 -> 重建 session 精确恢复对应百分比
  const milkTea = getDrinkById('pearl_milk_tea')
  const s1 = new DrinkHoldSession({ storage, resolveDrink: getDrinkById })
  s1.pickup(milkTea, { ice: '少冰', sugar: '七分糖' }, 'ord_refresh_1')
  assert.equal(s1.startDrinking().ok, true)
  for (let k = 0; k < 9; k++) s1.step(0.15)
  s1.stopDrinking()
  const savedPct = s1.getSnapshot().energyPct
  const expectedSavedPct = Math.round((1 - (1.35 - DRINK_SIP_LATENCY_SEC - DRINK_SIP_RAMP_SEC * 0.5) / 4.5) * 100)
  assert.equal(savedPct, expectedSavedPct)
  assert.ok(mem.has(DRINK_HOLD_STORAGE_KEY))

  const restored = new DrinkHoldSession({ storage, resolveDrink: getDrinkById })
  const rSnap = restored.getSnapshot()
  assert.equal(rSnap.active, true)
  assert.equal(rSnap.state, 'holding')
  assert.equal(rSnap.drink?.id, 'pearl_milk_tea')
  assert.equal(rSnap.energyPct, expectedSavedPct)
  assert.equal(rSnap.customization?.ice, '少冰')

  // 收杯后清档，刷新不再恢复
  restored.discard()
  assert.equal(mem.has(DRINK_HOLD_STORAGE_KEY), false)
  const afterDiscard = new DrinkHoldSession({ storage, resolveDrink: getDrinkById })
  assert.equal(afterDiscard.getSnapshot().active, false)

  // 2) origin/main 键位避让 + KeyI 长按/松手 + 触屏按钮 + 拍照暂隐 + 骑车自动收杯
  assert.equal(ORIGIN_MAIN_KEY_AUDIT.chosen, 'KeyI')
  assert.equal(DRINK_SIP_HOTKEY, 'KeyI')

  const { body, fireWin, restore } = installFakeDom()
  try {
    const s2 = new DrinkHoldSession({ storage, resolveDrink: getDrinkById })
    s2.pickup(milkTea)
    const hudAudio = createDrinkStrawAudio({ muted: true })
    const hud = mountDrinkHoldHud({ session: s2, strawAudio: hudAudio })
    try {
      assert.equal(hud.hotkey, 'KeyI')
      assert.equal(hud.root.hidden, false)

      // KeyY (useItem) 与 KeyH (车铃) 不误触发
      fireWin('keydown', 'KeyY')
      fireWin('keydown', 'KeyH')
      s2.step(0.25)
      assert.equal(s2.getSnapshot().energyPct, 100)

      // 拍照模式禁用快捷键且暂隐
      body.dataset.photo = 'on'
      hud.syncHostState()
      assert.equal(hud.root.hidden, true)
      fireWin('keydown', 'KeyI')
      s2.step(0.25)
      assert.equal(s2.getSnapshot().energyPct, 100)

      delete body.dataset.photo
      hud.syncHostState()
      assert.equal(hud.root.hidden, false)

      // KeyI 长按 -> step 连续掉量 (首帧 0.08s 处于起吸延迟期 data-phase=priming) -> 连续掉量 -> 松手停止
      fireWin('keydown', 'KeyI')
      assert.equal(s2.getSnapshot().drinking, true)
      assert.equal(hudAudio.getStats().active, true)
      s2.step(0.08)
      assert.equal(hud.root.dataset.phase, 'priming')
      s2.step(0.25)
      s2.step(0.25)
      assert.equal(hud.root.dataset.phase, 'drawing')
      const afterHalfSec = s2.getSnapshot().energyPct
      assert.ok(afterHalfSec < 96 && afterHalfSec > 80)
      // 推进至 <= 18% 快空区间 -> 触发一次低液位预警音与 data-low="1"
      for (let j = 0; j < 32 && s2.getSnapshot().energy > 0.14; j++) {
        s2.step(0.15)
      }
      assert.equal(hud.root.dataset.low, '1')
      assert.equal(hud.root.dataset.phase, 'low')
      assert.equal(hudAudio.getStats().lowWarningCount, 1)
      fireWin('keyup', 'KeyI')
      assert.equal(s2.getSnapshot().drinking, false)
      assert.equal(hudAudio.getStats().active, false)
      const frozenPct = s2.getSnapshot().energyPct
      s2.step(0.25)
      assert.equal(s2.getSnapshot().energyPct, frozenPct)

      // 触屏按钮 pointerdown 长按 -> pointerup 松手停止
      const sipBtn = hud.root.querySelector('[data-drinks-action="sip"]')
      sipBtn.dispatch('pointerdown')
      assert.equal(s2.getSnapshot().drinking, true)
      s2.step(0.2)
      s2.step(0.2)
      const afterTouchHold = s2.getSnapshot().energyPct
      assert.ok(afterTouchHold > 0 && afterTouchHold < frozenPct)
      sipBtn.dispatch('pointerup')
      assert.equal(s2.getSnapshot().drinking, false)
      s2.step(0.25)
      assert.equal(s2.getSnapshot().energyPct, afterTouchHold)

      // 骑车/开车 (data-aboard) 自动收杯暂存，下车恢复
      body.setAttribute('data-aboard', '')
      const resAboard = evaluateHoldHostAction(s2, readHoldHostState(body))
      hud.syncHostState()
      assert.equal(resAboard, 'stowed')
      assert.equal(s2.getSnapshot().paused, true)
      assert.equal(s2.startDrinking().code, 'PAUSED')
      assert.equal(hud.root.hidden, true)

      body.removeAttribute('data-aboard')
      const resFoot = evaluateHoldHostAction(s2, readHoldHostState(body))
      hud.syncHostState()
      assert.equal(resFoot, 'active')
      assert.equal(s2.getSnapshot().paused, false)
      assert.equal(s2.getSnapshot().energyPct, afterTouchHold)
      assert.equal(hud.root.hidden, false)

      s2.discard()
      assert.equal(mem.has(DRINK_HOLD_STORAGE_KEY), false)
    } finally {
      hud.dispose()
      hudAudio.dispose()
    }
  } finally {
    restore()
  }
})

test('长按喝验收：fillRatio/HUD能量条/3D液面连续同步下降 + 松手暂停 + 喝空自动收回杯子 + 骑车收杯不回归', () => {
  const { body, fireWin, restore } = installFakeDom()
  let hud = null
  let strawAudio = null
  let visual = null
  try {
    const session = new DrinkHoldSession({ storage: null })
    const lemon = getDrinkById('ice_lemon_water')
    session.pickup(lemon)

    strawAudio = createDrinkStrawAudio({ muted: true })
    hud = mountDrinkHoldHud({ session, strawAudio })

    const anchor = new THREE.Group()
    const holds = []
    const walker = {
      handAnchor: () => anchor,
      setCameraHold: (on, _opts) => holds.push(on),
    }
    visual = createDrinkHoldVisual(session)
    visual.bindWalker(walker, null)
    visual.step(0)
    assert.ok(anchor.getObjectByName('drinks-held-cup'))

    const fillEl = hud.root.querySelector('[data-drinks-hold-fill]')
    const meterEl = hud.root.querySelector('[data-drinks-hold-meter]')
    const liquidTop = () => {
      const liquidMesh = anchor.getObjectByName('drinks-liquid-body')
      assert.ok(liquidMesh)
      liquidMesh.geometry.computeBoundingBox()
      return liquidMesh.geometry.boundingBox.max.y
    }
    const hudScale = () => {
      const m = String(fillEl.style.transform ?? '').match(/^scaleX\(([^)]+)\)$/)
      assert.ok(m)
      return Number(m[1])
    }

    // 键盘长按：越过起吸期后 6 帧内 fillRatio / energy / HUD / 3D液面严格同步下降
    fireWin('keydown', 'KeyI')
    assert.equal(session.getSnapshot().drinking, true)
    visual.step(DRINK_SIP_LATENCY_SEC + DRINK_SIP_RAMP_SEC)

    const samples = []
    for (let i = 0; i < 6; i++) {
      visual.step(0.2)
      const snap = session.getSnapshot()
      samples.push({
        fill: snap.fillRatio,
        energy: snap.energy,
        hud: hudScale(),
        aria: Number(meterEl.getAttribute('aria-valuenow')),
        liquid: liquidTop(),
      })
    }
    for (let i = 0; i < samples.length; i++) {
      const cur = samples[i]
      assert.ok(Math.abs(cur.hud - cur.energy) < 1e-3)
      assert.equal(cur.fill, cur.energy)
      assert.ok(Math.abs(cur.aria - Math.round(cur.energy * 100)) <= 1)
      if (i > 0) {
        const prev = samples[i - 1]
        assert.ok(cur.fill < prev.fill)
        assert.ok(cur.energy < prev.energy)
        assert.ok(cur.hud < prev.hud)
        assert.ok(cur.liquid < prev.liquid)
        assert.ok(cur.aria <= prev.aria)
      }
    }
    assert.ok(samples[0].aria - samples[samples.length - 1].aria >= 10)

    // 松手暂停：余量、HUD、3D 液面完全冻结
    fireWin('keyup', 'KeyI')
    const frozen = {
      fill: session.getSnapshot().fillRatio,
      hud: hudScale(),
      liquid: liquidTop(),
    }
    for (let i = 0; i < 5; i++) {
      visual.step(0.2)
      const snap = session.getSnapshot()
      assert.equal(snap.fillRatio, frozen.fill)
      assert.equal(hudScale(), frozen.hud)
      assert.equal(liquidTop(), frozen.liquid)
      assert.equal(snap.drinking, false)
      assert.equal(snap.state, 'holding')
      assert.equal(hud.root.dataset.phase, 'idle')
    }

    // 骑车收杯不回归：上车暂停隐藏卸杯且禁喝，下车恢复挂杯且余量不变
    body.setAttribute('data-aboard', '')
    hud.syncHostState()
    visual.step(0.2)
    assert.equal(session.getSnapshot().paused, true)
    assert.equal(anchor.getObjectByName('drinks-held-cup'), undefined)
    assert.equal(hud.root.hidden, true)
    fireWin('keydown', 'KeyI')
    visual.step(0.2)
    assert.equal(session.getSnapshot().drinking, false)
    assert.equal(session.getSnapshot().fillRatio, frozen.fill)

    body.removeAttribute('data-aboard')
    hud.syncHostState()
    visual.step(0)
    assert.equal(session.getSnapshot().paused, false)
    assert.ok(anchor.getObjectByName('drinks-held-cup'))
    assert.equal(session.getSnapshot().fillRatio, frozen.fill)

    // 手里换成相机：杯子收起且暂停喝，HUD 隐藏；收起相机后恢复，余量不变
    const camProp = new THREE.Group()
    camProp.name = 'camera-test'
    anchor.add(camProp)
    visual.step(0.2)
    assert.equal(session.getSnapshot().paused, true)
    assert.equal(anchor.getObjectByName('drinks-held-cup'), undefined)
    assert.equal(hud.root.hidden, true)
    fireWin('keydown', 'KeyI')
    visual.step(0.2)
    assert.equal(session.getSnapshot().drinking, false)
    assert.equal(session.getSnapshot().fillRatio, frozen.fill)
    anchor.remove(camProp)
    visual.step(0)
    assert.equal(session.getSnapshot().paused, false)
    assert.ok(anchor.getObjectByName('drinks-held-cup'))
    assert.equal(hud.root.hidden, false)

    // macOS 按住 I 再按 Cmd 会吞掉 I 的 keyup：碰到修饰键立即停喝
    fireWin('keydown', 'KeyI')
    assert.equal(session.getSnapshot().drinking, true)
    fireWin('keydown', 'MetaLeft', { metaKey: true })
    assert.equal(session.getSnapshot().drinking, false)
    const afterMeta = session.getSnapshot().fillRatio
    visual.step(0.4)
    assert.equal(session.getSnapshot().fillRatio, afterMeta)

    // 触屏长按喝到空：自动收回杯子、隐藏 HUD、释放相机手持姿势
    const sipBtn = hud.root.querySelector('[data-drinks-action="sip"]')
    sipBtn.dispatch('pointerdown')
    let finishedNow = false
    for (let i = 0; i < 80 && session.getSnapshot().active; i++) {
      if (visual.step(0.2)) finishedNow = true
    }
    assert.equal(finishedNow, true)
    const endSnap = session.getSnapshot()
    assert.equal(endSnap.state, 'idle')
    assert.equal(endSnap.active, false)
    assert.equal(endSnap.energy, 0)
    assert.equal(endSnap.fillRatio, 0)
    assert.equal(hud.root.hidden, true)
    assert.equal(body.dataset.drinksHold, undefined)
    assert.equal(anchor.getObjectByName('drinks-held-cup'), undefined)
    assert.equal(holds[holds.length - 1], false)
    assert.doesNotThrow(() => sipBtn.dispatch('pointerup'))

    // 喝空后 HUD 已隐藏、手指还按着：松手产生的那一次 click 被吞掉，不点穿到下层「进店」按钮；之后的 click 正常
    const makeClick = () => {
      const ev = {
        prevented: false,
        stopped: false,
        preventDefault() { ev.prevented = true },
        stopPropagation() { ev.stopped = true },
        stopImmediatePropagation() { ev.stopped = true },
      }
      return ev
    }
    fireWin('pointerup', undefined, { type: 'pointerup', pointerId: 2 })
    const otherFingerClick = makeClick()
    fireWin('click', undefined, otherFingerClick)
    assert.equal(otherFingerClick.prevented, false, '其他手指（摇杆）松开不应吞 click')
    fireWin('pointerup', undefined, { type: 'pointerup', pointerId: 1 })
    const ghostClick = makeClick()
    fireWin('click', undefined, ghostClick)
    assert.equal(ghostClick.prevented, true)
    assert.equal(ghostClick.stopped, true)
    const nextClick = makeClick()
    fireWin('click', undefined, nextClick)
    assert.equal(nextClick.prevented, false)
  } finally {
    hud?.dispose()
    strawAudio?.dispose()
    visual?.dispose()
    restore()
  }
})

test('IDOK-316 共用杯体 API：tabletop 模式杯底居中、getDimensions 覆盖 10 款、setStageVisual 分步制作可控', () => {
  const cup = createDrinkCupModel(undefined, { mountMode: 'tabletop' })
  try {
    const pivot = cup.group.getObjectByName('drinks-cup-pivot')
    assert.ok(pivot)
    assert.deepEqual([pivot.position.x, pivot.position.y, pivot.position.z], [0, 0, 0])

    for (const item of DRINKS_MENU) {
      cup.setDrink(item)
      const dim = cup.getDimensions()
      assert.ok(dim.heightM >= 0.1 && dim.heightM <= 0.2, `${item.id} heightM 合理`)
      assert.ok(dim.topRadiusM > dim.bottomRadiusM && dim.bottomRadiusM > 0.02, `${item.id} 锥度合理`)
      assert.ok(dim.sleeveHeightM > 0 && dim.sleeveCenterY > 0, `${item.id} 杯套维度完整`)
    }

    // 模拟奶茶打工分步制作：空杯（无盖/无吸管/无小料/无冰/无套）→ 加料倒茶 → 封口插管
    const pearl = getDrinkById('pearl_milk_tea')
    cup.setDrink(pearl)
    cup.setStageVisual({ showLid: false, showStraw: false, showToppings: false, showIce: false, showSleeve: false })
    cup.setFillRatio(0)
    assert.equal(cup.group.getObjectByName('drinks-bottom-toppings')?.visible, false)
    assert.equal(cup.group.getObjectByName('drinks-cup-sleeve')?.visible, false)
    assert.equal(cup.group.getObjectByName('drinks-straw-group')?.visible, false)
    assert.equal(cup.group.getObjectByName('drinks-liquid-body')?.visible, false)

    // 倒茶加料（增量合并：只传 showToppings/showSleeve，应保留 showLid=false & showStraw=false）
    cup.setStageVisual({ showToppings: true, showSleeve: true })
    cup.setFillRatio(0.75)
    assert.equal(cup.group.getObjectByName('drinks-bottom-toppings')?.visible, true)
    assert.equal(cup.group.getObjectByName('drinks-cup-sleeve')?.visible, true)
    assert.equal(cup.group.getObjectByName('drinks-straw-group')?.visible, false)
    assert.equal(cup.group.getObjectByName('drinks-liquid-body')?.visible, true)

    // 封口插管出杯（传空默认全显）
    cup.setStageVisual()
    assert.equal(cup.group.getObjectByName('drinks-straw-group')?.visible, true)

    // 支持外部按需设置握持偏移
    cup.setGripOffset(-0.02, -0.06, -0.017)
    assert.ok(Math.abs(pivot.position.x + 0.02) < 1e-6)
  } finally {
    cup.dispose()
  }
})

// Node 无 ProgressEvent：GLTFLoader 以 fetch(data:) 读取捏脸体外链 creator-rig.bin 时会构造进度事件
globalThis.ProgressEvent ??= class ProgressEvent extends Event {
  constructor(type, init = {}) {
    super(type)
    Object.assign(this, init)
  }
}

const AVATAR_FILES = ['figure.glb', 'figure_m.glb', 'figure_f.glb']
let creatorRigDataUri = null

/** 载入 `public/avatar/*.glb`；捏脸男/女体的外链 `creator-rig.bin` 以 data URI 注入 */
async function loadAvatarFigure(file) {
  const buf = await readFile(new URL(`../../../../public/avatar/${file}`, import.meta.url))
  if (!creatorRigDataUri) {
    const rig = await readFile(new URL('../../../../public/avatar/creator-rig.bin', import.meta.url))
    creatorRigDataUri = `data:application/octet-stream;base64,${rig.toString('base64')}`
  }
  const loader = new GLTFLoader()
  loader.manager.setURLModifier(url => (url.endsWith('creator-rig.bin') ? creatorRigDataUri : url))
  const gltf = await loader.parseAsync(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength), '/avatar/')
  return gltf.scene
}

const RIGHT_HAND_BONES = new Set([
  'hand_r',
  'thumb_01_r', 'thumb_02_r', 'thumb_03_r',
  'index_01_r', 'index_02_r', 'index_03_r',
  'middle_01_r', 'middle_02_r', 'middle_03_r',
  'ring_01_r', 'ring_02_r', 'ring_03_r',
  'pinky_01_r', 'pinky_02_r', 'pinky_03_r',
])
const CUP_RIM_BAND_M = 0.008
const CUP_RIM_BULGE_M = 0.003

/** 挂好 `attach_hand_r` + 握杯可视化，返回逐组合几何测量器（右手蒙皮顶点按主导骨骼归类） */
function rigHeldGrip(figure) {
  figure.updateMatrixWorld(true)
  const handR = figure.getObjectByName('hand_r')
  assert.ok(handR)
  const handBind = bindRotation(figure, handR)
  assert.ok(handBind)
  const anchorPose = cameraAnchorLocalPose(handBind)
  const anchor = new THREE.Group()
  anchor.name = 'attach_hand_r'
  anchor.position.copy(anchorPose.position)
  anchor.quaternion.copy(anchorPose.quaternion)
  handR.add(anchor)

  let skinned = null
  figure.traverse(n => {
    if (!skinned && n instanceof THREE.SkinnedMesh) skinned = n
  })
  assert.ok(skinned)
  const bones = skinned.skeleton.bones
  const bindPos = new Map()
  bones.forEach((b, i) => {
    bindPos.set(b.name, new THREE.Vector3().setFromMatrixPosition(new THREE.Matrix4().copy(skinned.skeleton.boneInverses[i]).invert()))
  })
  const pa = skinned.geometry.getAttribute('position')
  const sia = skinned.geometry.getAttribute('skinIndex')
  const swa = skinned.geometry.getAttribute('skinWeight')
  const handVerts = []
  for (let i = 0; i < pa.count; i++) {
    let hw = 0
    let best = 0
    let bestW = -1
    for (let k = 0; k < 4; k++) {
      const bi = sia.getComponent(i, k)
      const w = swa.getComponent(i, k)
      if (RIGHT_HAND_BONES.has(bones[bi].name)) hw += w
      if (w > bestW) {
        bestW = w
        best = bi
      }
    }
    if (hw > 0.45) handVerts.push({ index: i, bone: bones[best].name })
  }

  const holdLayer = cameraHoldLayer(figure)
  const session = new DrinkHoldSession({ storage: null })
  let holdAim = { forward: 0.25, up: 0.02, side: 0.13 }
  const walker = {
    handAnchor: () => anchor,
    setCameraHold: (_on, opts) => {
      if (opts?.aim) holdAim = { ...holdAim, ...opts.aim }
    },
  }
  const visual = createDrinkHoldVisual(session)
  visual.bindWalker(walker, figure)

  const v = new THREE.Vector3()
  const az = p => THREE.MathUtils.radToDeg(Math.atan2(p.z, p.x))

  /** 在当前姿态下测量杯体（`drinks-cup-pivot`）柱坐标几何 */
  function measure(dim) {
    const cupPivot = anchor.getObjectByName('drinks-cup-pivot')
    assert.ok(cupPivot)
    figure.updateMatrixWorld(true)
    skinned.skeleton.update()
    const worldToCup = cupPivot.matrixWorld.clone().invert()
    const meshToCup = worldToCup.clone().multiply(skinned.matrixWorld)
    const boneGap = {}
    let minSkinGapMm = Infinity
    let worstBone = ''
    let thumbSkinMaxY = -Infinity
    for (const { index, bone } of handVerts) {
      v.fromBufferAttribute(pa, index)
      skinned.applyBoneTransform(index, v)
      v.applyMatrix4(meshToCup)
      if (bone.startsWith('thumb_')) thumbSkinMaxY = Math.max(thumbSkinMaxY, v.y)
      if (v.y < -CUP_RIM_BAND_M) continue // 杯底以下无杯体
      // 全高度零裁剪：杯沿 8 mm 带叠加卷边外凸 3 mm，越过杯口的顶点按杯口半径从严判定
      const wall = sampleCupOuterRadiusAtY(dim, v.y) + (v.y >= dim.heightM - CUP_RIM_BAND_M ? CUP_RIM_BULGE_M : 0)
      const mm = (Math.hypot(v.x, v.z) - wall) * 1000
      if (mm < minSkinGapMm) {
        minSkinGapMm = mm
        worstBone = bone
      }
      boneGap[bone] = Math.min(boneGap[bone] ?? Infinity, mm)
    }
    const joint = name => figure.getObjectByName(name).getWorldPosition(new THREE.Vector3()).applyMatrix4(worldToCup)
    const cupQInv = cupPivot.getWorldQuaternion(new THREE.Quaternion()).invert()
    // 拇指三节指腹法线（骨骼局部 +Z）与杯轴内向夹角：均投影到骨轴法平面
    const thumbPadDeg = ['thumb_01_r', 'thumb_02_r', 'thumb_03_r'].map((name, k) => {
      const a = joint(name)
      const b = joint(['thumb_02_r', 'thumb_03_r', 'thumb_04_leaf_r'][k])
      const axis = b.clone().sub(a).normalize()
      const q = figure.getObjectByName(name).getWorldQuaternion(new THREE.Quaternion()).premultiply(cupQInv)
      const pad = new THREE.Vector3(0, 0, 1).applyQuaternion(q)
      pad.addScaledVector(axis, -pad.dot(axis))
      const mid = a.add(b).multiplyScalar(0.5)
      const inward = new THREE.Vector3(-mid.x, 0, -mid.z)
      inward.addScaledVector(axis, -inward.dot(axis))
      return THREE.MathUtils.radToDeg(pad.angleTo(inward))
    })
    const chain = finger => [1, 2, 3, 4].map(i => joint(`${finger}_0${i}${i === 4 ? '_leaf' : ''}_r`))
    /** 相邻骨段夹角（deg）：[seg1→seg2, seg2→seg3]，即拇指 MCP/IP 或四指 PIP/DIP 屈曲角 */
    const bends = pts => [0, 1].map(k =>
      THREE.MathUtils.radToDeg(pts[k + 1].clone().sub(pts[k]).angleTo(pts[k + 2].clone().sub(pts[k + 1]))),
    )
    const thumbPts = chain('thumb')
    const fingerBendDeg = Object.fromEntries(['index', 'middle', 'ring'].map(f => [f, bends(chain(f))]))
    const [t1, , , t4] = thumbPts
    const m4 = joint('middle_04_leaf_r')
    return {
      minSkinGapMm,
      worstBone,
      boneGap,
      thumbSkinMaxY,
      thumbRiseM: t4.y - t1.y,
      thumbAzRoot: az(t1),
      thumbAzTip: az(t4),
      pinchDeg: Math.abs(az(t4)) + Math.abs(az(m4)),
      indexLevelM: joint('index_04_leaf_r').y - joint('index_01_r').y,
      middleLevelM: m4.y - joint('middle_01_r').y,
      thumbPadDeg,
      thumbRadiiM: thumbPts.map(p => Math.hypot(p.x, p.z)),
      thumbBendDeg: bends(thumbPts),
      fingerBendDeg,
    }
  }

  return {
    handR,
    anchor,
    session,
    visual,
    handLenM: bindPos.get('middle_04_leaf_r').distanceTo(bindPos.get('hand_r')),
    pose() {
      holdLayer.apply(1.0, holdAim)
      visual.step(0.016)
      holdLayer.apply(1.0, holdAim)
      visual.step(0)
    },
    measure,
  }
}

for (const file of AVATAR_FILES) {
  test(`IDOK-317 握杯手型几何红线（${file}）：10 款饮品 × 静握/吸饮 零穿模、拇指凸弧短扣不越杯口、四指 C 弧贴壁`, async () => {
    const figure = await loadAvatarFigure(file)
    const rig = rigHeldGrip(figure)
    assert.ok(rig.handLenM < 0.185, `${file} 须为 IDOK-601 16.53cm 新手模（实测 ${(rig.handLenM * 100).toFixed(2)}cm）`)
    const probeCup = createDrinkCupModel()
    try {
      let worstGapMm = Infinity
      for (const item of DRINKS_MENU) {
        probeCup.setDrink(item)
        const dim = probeCup.getDimensions()
        const off = computeDrinkCupGripOffset(dim)
        assert.ok(Number.isFinite(off.x) && Number.isFinite(off.y) && Number.isFinite(off.z))

        const baked = bakeDrinkHandFingerPose(figure, dim)
        assert.equal(baked.entries.length, 15, `${item.id} 烘焙全部 15 根右手手指骨骼`)
        assert.ok(baked.maxThumb01Deg <= 35, `${item.id} thumb_01 偏角 ${baked.maxThumb01Deg.toFixed(1)}° 必须 <= 35°`)
        assert.ok(baked.maxFingerCurlDeg <= 240, `${item.id} 四指总卷曲 ${baked.maxFingerCurlDeg.toFixed(1)}° 必须 <= 240°`)

        rig.session.pickup(item)
        for (const drinking of [false, true]) {
          if (drinking) {
            rig.session.startDrinking()
            rig.session.step(0.25)
          } else {
            rig.session.stopDrinking()
          }
          rig.pose()
          const m = rig.measure(dim)
          const tag = `${file} ${item.id} ${drinking ? '吸饮' : '静握'}`
          const mm = n => `${n.toFixed(2)}mm`

          // 红线 1：全高度零裁剪（含杯口卷边 +3 mm）全手蒙皮净距 >= 0.5 mm
          assert.ok(m.minSkinGapMm >= 0.5, `${tag} 全手蒙皮最小净距 ${mm(m.minSkinGapMm)}（${m.worstBone}）须 >= 0.5mm`)
          worstGapMm = Math.min(worstGapMm, m.minSkinGapMm)

          // 红线 2：拇指远低于杯口，且不再竖成长棍
          const thumbCap = Math.min(dim.heightM - 0.025, dim.heightM * 0.75)
          assert.ok(m.thumbSkinMaxY <= thumbCap, `${tag} 拇指蒙皮最高点 ${(m.thumbSkinMaxY * 100).toFixed(2)}cm 须 <= ${(thumbCap * 100).toFixed(2)}cm`)
          assert.ok(m.thumbRiseM <= 0.032, `${tag} 拇指竖跨 ${(m.thumbRiseM * 100).toFixed(2)}cm 须 <= 3.2cm`)

          // 红线 3：拇指沿杯背周向对掌包覆
          assert.ok(m.thumbAzTip - m.thumbAzRoot >= 50, `${tag} 拇指周向包角 ${(m.thumbAzTip - m.thumbAzRoot).toFixed(1)}° 须 >= 50°`)
          assert.ok(m.thumbAzTip >= 105, `${tag} 拇指尖方位角 ${m.thumbAzTip.toFixed(1)}° 须 >= 105°`)

          // 红线 4：中/远节指腹贴壁，既不穿模也不悬空
          for (const bone of ['index_02_r', 'middle_02_r', 'ring_02_r']) {
            const gap = m.boneGap[bone]
            assert.ok(gap >= 0.5 && gap <= 5.5, `${tag} ${bone} 蒙皮净距 ${mm(gap)} 须在 [0.5, 5.5]mm`)
          }
          for (const bone of ['thumb_03_r', 'index_03_r', 'middle_03_r', 'ring_03_r', 'pinky_03_r']) {
            const gap = m.boneGap[bone]
            assert.ok(gap >= 0.5 && gap <= 4.5, `${tag} ${bone} 蒙皮净距 ${mm(gap)} 须在 [0.5, 4.5]mm`)
          }

          // 红线 5：拇指—中指 C 形对捏总包角超过半圆
          assert.ok(m.pinchDeg >= 200, `${tag} 拇指—中指对捏总包角 ${m.pinchDeg.toFixed(1)}° 须 >= 200°`)

          // 红线 6：食指/中指水平环抱，不扇形上翘
          assert.ok(Math.abs(m.indexLevelM) <= 0.012, `${tag} 食指高差 ${(m.indexLevelM * 100).toFixed(2)}cm 须 <= 1.2cm`)
          assert.ok(Math.abs(m.middleLevelM) <= 0.012, `${tag} 中指高差 ${(m.middleLevelM * 100).toFixed(2)}cm 须 <= 1.2cm`)

          // 红线 7：拇指单调凸弧，关节半径逐节收拢、无 W 形外弹反折
          const [r1, r2, r3, r4] = m.thumbRadiiM
          assert.ok(r1 > r2 && r2 > r3 && r3 >= r4 - 0.002, `${tag} 拇指关节半径 ${m.thumbRadiiM.map(r => (r * 100).toFixed(2)).join('→')}cm 须单调收拢`)
          const [mcp, ip] = m.thumbBendDeg
          assert.ok(mcp <= 48 && ip <= 45, `${tag} 拇指 MCP/IP 折角 ${mcp.toFixed(1)}°/${ip.toFixed(1)}° 须 <= 48°/45°`)

          // 红线 8：四指自然 C 弧（PIP 充分屈曲、DIP 不急勾），杜绝鹅颈折角
          for (const [finger, [pip, dip]] of Object.entries(m.fingerBendDeg)) {
            assert.ok(pip >= 22 && dip <= pip + 10, `${tag} ${finger} PIP/DIP ${pip.toFixed(1)}°/${dip.toFixed(1)}° 须 PIP >= 22° 且 DIP <= PIP + 10°`)
          }

          // 指腹朝向：大鱼际与拇指近/远节指腹朝杯轴内侧（远节最严），无轴向翻面（翻面 > 90°）
          const [pad1, pad2, pad3] = m.thumbPadDeg
          assert.ok(pad1 <= 30 && pad2 <= 45 && pad3 <= 40, `${tag} 拇指指腹偏角 ${m.thumbPadDeg.map(d => d.toFixed(1)).join('/')}° 须 <= 30/45/40°`)
        }
      }
      assert.ok(worstGapMm >= 0.5, `${file} 全 10 款杯体须零穿模 (worst=${worstGapMm.toFixed(2)}mm)`)
    } finally {
      probeCup.dispose()
      rig.visual.dispose()
    }
  })
}

test('IDOK-601 握杯回归：静态骨架手腕微倾不逐帧叠加，松手还原至最新外部指骨姿态', async () => {
  const figure = await loadAvatarFigure('figure.glb')
  const { handR, session, visual } = rigHeldGrip(figure)
  try {
    session.pickup(getDrinkById('pearl_milk_tea'))
    visual.step(0) // 先切到休息态，取干净基准手腕四元数
    const idxBone = figure.getObjectByName('index_02_r')
    const baseWristQ = handR.quaternion.clone()
    session.startDrinking()
    // 模拟动画暂停（外部不再每帧重写 hand_r），连续多帧喝水时手腕倾斜应稳定在上限 ~12.6°，不逐帧叠加
    for (let i = 0; i < 12; i++) {
      visual.step(0.05)
    }
    const maxAngleDeg = THREE.MathUtils.radToDeg(handR.quaternion.angleTo(baseWristQ))
    assert.ok(maxAngleDeg > 11 && maxAngleDeg < 14, `静态骨架多帧喝水手腕倾角应收敛在 ~12.6°，实际=${maxAngleDeg.toFixed(2)}°`)
    // 模拟外部写入新的平滑过渡指骨态，再释放饮品时应还原到最新外部姿态而非第一帧旧态
    const latestExternalQ = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), 0.33)
    idxBone.quaternion.copy(latestExternalQ)
    visual.step(0.016)
    session.discard()
    visual.step(0)
    assert.ok(idxBone.quaternion.angleTo(latestExternalQ) < 1e-4, '松手释放应还原到最新一帧外部指骨姿态，无跳帧')
  } finally {
    visual.dispose()
  }
})

test('新主线互斥态守护：无人机遥控 / 十字街地下街 / 倒地状态自动暂停收杯并在退出后恢复', () => {
  const { body, fireWin, restore } = installFakeDom()
  let hud = null
  let strawAudio = null
  let visual = null
  try {
    const session = new DrinkHoldSession({ storage: null })
    session.pickup(getDrinkById('pearl_milk_tea'))
    strawAudio = createDrinkStrawAudio({ muted: true })
    hud = mountDrinkHoldHud({ session, strawAudio })

    const anchor = new THREE.Group()
    const walker = { handAnchor: () => anchor, setCameraHold: () => {} }
    visual = createDrinkHoldVisual(session)
    visual.bindWalker(walker, null)
    visual.step(0)
    assert.ok(anchor.getObjectByName('drinks-held-cup'))

    for (const [key, val] of [
      ['drone', 'rc'],
      ['szjActive', '1'],
      ['szjIndoor', '1'],
      ['tdKnockdown', '1'],
    ]) {
      body.dataset[key] = val
      hud.syncHostState()
      visual.step(0.1)
      assert.equal(session.getSnapshot().paused, true, `${key}=${val} 时应暂停持杯`)
      assert.equal(hud.root.hidden, true, `${key}=${val} 时应隐藏 HUD`)
      assert.equal(anchor.getObjectByName('drinks-held-cup'), undefined, `${key}=${val} 时应暂收 3D 杯子`)
      fireWin('keydown', 'KeyI')
      assert.equal(session.getSnapshot().drinking, false, `${key}=${val} 时按 I 不应开喝`)

      delete body.dataset[key]
      hud.syncHostState()
      visual.step(0)
      assert.equal(session.getSnapshot().paused, false, `${key} 退出后恢复持杯`)
      assert.equal(hud.root.hidden, false, `${key} 退出后恢复 HUD`)
      assert.ok(anchor.getObjectByName('drinks-held-cup'), `${key} 退出后恢复 3D 杯子`)
    }
  } finally {
    hud?.dispose()
    strawAudio?.dispose()
    visual?.dispose()
    restore()
  }
})
