import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import * as THREE from 'three'
import { ll2xz, xz2ll } from '../../../../lib/projection.ts'
import {
  bearingDegToWorldYaw,
  DEFAULT_DRINKS_SITE_ID,
  DRINKS_SITE_CANDIDATES,
  lonLatToWorldXZ,
  resolveDrinksSite,
  resolveDrinksSiteId,
  shopLocalToWorld,
  shouldMountDrinksShop,
  SITE,
  worldToShopLocal,
  worldXZToLonLat,
} from '../site.ts'
import {
  DRINKS_ROOT_NAME,
  DRINKS_SHOP_DOORWAY,
  DRINKS_VOLUME_ID,
  mountDrinksShop,
} from '../index.ts'
import { mapSimEventToSound, resolveHeldDrinkPause } from './runtime.ts'
import {
  getCrowdThinningZones,
  selectCrowdWalkers,
} from '../../traffic/crowd-thinning.ts'
import { resolveObstacleVolumesStep } from '../../walk/obstacle-volumes.ts'
import {
  enterIndoorFirstPerson,
  isFirstPerson,
  isIndoorFirstPersonActive,
  leaveIndoorFirstPerson,
  setViewMode,
} from '../../walk/view-mode.ts'

function installMockDom() {
  const winListeners = new Map()

  const makeClassList = el => ({
    add: (...cls) => {
      const s = new Set((el.className || '').split(/\s+/).filter(Boolean))
      for (const c of cls) s.add(c)
      el.className = [...s].join(' ')
    },
    remove: (...cls) => {
      const s = new Set((el.className || '').split(/\s+/).filter(Boolean))
      for (const c of cls) s.delete(c)
      el.className = [...s].join(' ')
    },
    toggle: (c, force) => {
      const s = new Set((el.className || '').split(/\s+/).filter(Boolean))
      const on = force === undefined ? !s.has(c) : Boolean(force)
      if (on) s.add(c)
      else s.delete(c)
      el.className = [...s].join(' ')
      return on
    },
    contains: c => (el.className || '').split(/\s+/).includes(c),
  })

  const matches = (el, sel) => {
    for (const part of sel.split(',')) {
      const s = part.trim()
      if (s.startsWith('.') && el.classList.contains(s.slice(1))) return true
      const m = s.match(/^\[([a-zA-Z0-9_-]+)(?:="([^"]*)")?\]$/)
      if (m) {
        const has = el.attributes.has(m[1])
        if (m[2] === undefined ? has : el.attributes.get(m[1]) === m[2]) return true
      }
    }
    return false
  }

  const makeEl = tagName => {
    const el = {
      tagName: tagName.toUpperCase(),
      className: '',
      hidden: false,
      disabled: false,
      width: 0,
      height: 0,
      dataset: {},
      attributes: new Map(),
      children: [],
      parent: null,
      _innerHTML: '',
      _textContent: '',
      listeners: new Map(),
      getContext: () => null,
      setAttribute(k, v) {
        this.attributes.set(k, String(v))
        if (k.startsWith('data-')) {
          const camel = k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase())
          this.dataset[camel] = String(v)
        }
      },
      removeAttribute(k) {
        this.attributes.delete(k)
      },
      hasAttribute(k) {
        return this.attributes.has(k)
      },
      getAttribute(k) {
        return this.attributes.get(k) ?? null
      },
      append(...nodes) {
        for (const n of nodes) {
          n.parent = this
          this.children.push(n)
        }
      },
      remove() {
        if (!this.parent) return
        this.parent.children = this.parent.children.filter(c => c !== this)
        this.parent = null
      },
      addEventListener(type, fn) {
        if (!this.listeners.has(type)) this.listeners.set(type, [])
        this.listeners.get(type).push(fn)
      },
      removeEventListener(type, fn) {
        if (!this.listeners.has(type)) return
        this.listeners.set(type, this.listeners.get(type).filter(x => x !== fn))
      },
      querySelector(sel) {
        return this.querySelectorAll(sel)[0] ?? null
      },
      querySelectorAll(sel) {
        const out = []
        const walk = node => {
          for (const ch of node.children) {
            if (matches(ch, sel)) out.push(ch)
            walk(ch)
          }
        }
        walk(this)
        return out
      },
      closest(sel) {
        let cur = this
        while (cur) {
          if (matches(cur, sel)) return cur
          cur = cur.parent
        }
        return null
      },
      get innerHTML() {
        return this._innerHTML
      },
      set innerHTML(html) {
        this._innerHTML = String(html)
        this.children = []
        const tagRe = /<(button|span|div|header|footer|strong|ol|ul|li|i)\b([^>]*)>/gi
        let m
        while ((m = tagRe.exec(this._innerHTML)) !== null) {
          const child = makeEl(m[1])
          const attrRe = /([a-zA-Z0-9_-]+)(?:="([^"]*)")?/g
          let am
          while ((am = attrRe.exec(m[2])) !== null) {
            const name = am[1]
            const val = am[2] ?? ''
            if (name === 'class') child.className = val
            else if (name === 'hidden') child.hidden = true
            else if (name === 'disabled') child.disabled = true
            else child.setAttribute(name, val)
          }
          child.parent = this
          this.children.push(child)
        }
      },
      get textContent() {
        return this._textContent || this._innerHTML.replace(/<[^>]+>/g, '')
      },
      set textContent(v) {
        this._textContent = String(v)
        this._innerHTML = String(v)
      },
    }
    el.classList = makeClassList(el)
    return el
  }

  const body = makeEl('body')
  const doc = {
    body,
    hidden: false,
    createElement: tag => makeEl(tag),
    querySelector: sel => body.querySelector(sel),
  }
  const win = {
    dispatchedEvents: [],
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, new Set())
      winListeners.get(type).add(fn)
    },
    removeEventListener(type, fn) {
      winListeners.get(type)?.delete(fn)
    },
    dispatchEvent(ev) {
      this.dispatchedEvents.push(ev?.type ?? String(ev))
      for (const fn of [...(winListeners.get(ev?.type) ?? [])]) fn(ev)
      return true
    },
    listenerCount(type) {
      return winListeners.get(type)?.size ?? 0
    },
  }

  const prevDoc = globalThis.document
  const prevWin = globalThis.window
  globalThis.document = doc
  globalThis.window = win
  return {
    body,
    win,
    cleanup() {
      if (prevDoc === undefined) delete globalThis.document
      else globalThis.document = prevDoc
      if (prevWin === undefined) delete globalThis.window
      else globalThis.window = prevWin
    },
  }
}

function createMockWallet(initialMoney) {
  let persisted = { money: initialMoney, updatedAt: 1000, economy: { txHistoryRing: [] } }
  let balance = initialMoney
  const clone = src => ({
    money: src.money,
    updatedAt: src.updatedAt,
    economy: { txHistoryRing: src.economy.txHistoryRing.map(x => ({ ...x })) },
  })
  return {
    wallet: {
      getBalance: () => balance,
      getSnapshot: () => clone(persisted),
      cloneSnapshot: clone,
      persist: next => {
        persisted = clone(next)
        return true
      },
      commitMoney: money => {
        balance = money
      },
      emitMoneyChange: () => {},
      emitShopBuy: () => {},
    },
    getBalance: () => balance,
    getPersistedMoney: () => persisted.money,
  }
}

function createMockWalker(pos) {
  const handAnchorObj = new THREE.Group()
  handAnchorObj.name = 'hand_r'
  const figure = new THREE.Group()
  figure.add(handAnchorObj)
  const syncedVolumes = new Map()
  const holdCalls = []
  return {
    walker: {
      active: true,
      yaw: 0,
      vehicle: 'foot',
      position: pos,
      figure,
      hold() {},
      face() {},
      showFigure() {},
      handAnchor: () => handAnchorObj,
      setCameraHold(on, pose) {
        holdCalls.push({ on, pose })
      },
      syncObstacleVolume(spec) {
        syncedVolumes.set(spec.id, spec)
      },
      removeObstacleVolume(id) {
        syncedVolumes.delete(id)
      },
    },
    handAnchorObj,
    holdCalls,
    syncedVolumes,
  }
}

test('drinks/site 坐标换算：默认 wangcheng_mall 且双候选（正阳路208号与王城商厦 way/264901525）正反可逆', () => {
  assert.equal(DEFAULT_DRINKS_SITE_ID, 'wangcheng_mall')
  assert.equal(SITE.id, DEFAULT_DRINKS_SITE_ID)
  assert.equal(Object.keys(DRINKS_SITE_CANDIDATES).length, 2)

  const poi = DRINKS_SITE_CANDIDATES.zhengyang_208
  assert.equal(poi.lon, 110.2938048)
  assert.equal(poi.lat, 25.2806767)
  const expectedPoi = ll2xz(poi.lat, poi.lon)
  assert.ok(Math.abs(poi.worldX - expectedPoi.x) < 0.002)
  assert.ok(Math.abs(poi.worldZ - expectedPoi.z) < 0.002)
  const backPoi = worldXZToLonLat(poi.worldX, poi.worldZ)
  assert.ok(Math.abs(backPoi.lon - poi.lon) < 1e-6)
  assert.ok(Math.abs(backPoi.lat - poi.lat) < 1e-6)

  const mall = DRINKS_SITE_CANDIDATES.wangcheng_mall
  assert.equal(mall.osmRef, 'way/264901525')
  const expectedMallCentroid = lonLatToWorldXZ(110.2942305, 25.2803115)
  assert.ok(Math.abs(mall.centroidWorldX - expectedMallCentroid.x) < 0.002)
  assert.ok(Math.abs(mall.centroidWorldZ - expectedMallCentroid.z) < 0.002)
  // docs/landmarks.md:265: 王城商厦 way/264901525 轮廓 x ∈ [-619, -543], z ∈ [-71, -3]
  assert.ok(mall.centroidWorldX >= -619 && mall.centroidWorldX <= -543)
  assert.ok(mall.centroidWorldZ >= -71 && mall.centroidWorldZ <= -3)
  assert.ok(mall.worldX >= -619 && mall.worldX <= -543)
  assert.ok(mall.worldZ >= -71.5 && mall.worldZ <= -3)

  // Bearing -> worldYaw maps shop-local +Z to true compass outward normal (sin θ, -cos θ)
  for (const [deg, expX, expZ] of [
    [0, 0, -1],
    [90, 1, 0],
    [180, 0, 1],
    [270, -1, 0],
    [13.4, Math.sin((13.4 * Math.PI) / 180), -Math.cos((13.4 * Math.PI) / 180)],
  ]) {
    const yaw = bearingDegToWorldYaw(deg)
    assert.ok(Math.abs(Math.sin(yaw) - expX) < 1e-9, `bearing ${deg} sin mismatch`)
    assert.ok(Math.abs(Math.cos(yaw) - expZ) < 1e-9, `bearing ${deg} cos mismatch`)
  }

  // shopLocalToWorld <-> worldToShopLocal exact roundtrip on both sites
  for (const cand of [poi, mall]) {
    const w = shopLocalToWorld(cand, 2.35, -3.1)
    const l = worldToShopLocal(cand, w.x, w.z)
    assert.ok(Math.abs(l.x - 2.35) < 1e-9)
    assert.ok(Math.abs(l.z - -3.1) < 1e-9)
    const backLl = xz2ll(w.x, w.z)
    assert.ok(Number.isFinite(backLl.lat) && Number.isFinite(backLl.lon))
  }

  assert.equal(resolveDrinksSiteId('?drinksSite=wangcheng_mall'), 'wangcheng_mall')
  assert.equal(resolveDrinksSiteId('?drinksSite=way/264901525'), 'wangcheng_mall')
  assert.equal(resolveDrinksSite('?drinksSite=zhengyang_208').id, 'zhengyang_208')
})

test('IDOK-732 默认开启进主线（生产与 DEV 裸 URL 均返回 true），保留 ?drinks=0/false/off/no 显式关闭，且 main.ts 不得静态顶层导入 ./drinks', () => {
  assert.equal(shouldMountDrinksShop({ isDev: false, search: '' }), true)
  assert.equal(shouldMountDrinksShop({ isDev: false, search: '?solo=1&mode=walk' }), true)
  assert.equal(shouldMountDrinksShop({ isDev: false, search: '?drinks' }), true)
  assert.equal(shouldMountDrinksShop({ isDev: false, search: '?drinks=0' }), false)
  assert.equal(shouldMountDrinksShop({ isDev: false, search: '?drinks=false' }), false)
  assert.equal(shouldMountDrinksShop({ isDev: false, search: '?drinks=off' }), false)
  assert.equal(shouldMountDrinksShop({ isDev: false, search: '?drinks=no' }), false)
  assert.equal(shouldMountDrinksShop({ isDev: false, search: '?drinks=1' }), true)
  assert.equal(shouldMountDrinksShop({ isDev: false, search: '?drinks=true' }), true)
  assert.equal(shouldMountDrinksShop({ isDev: true, search: '' }), true)
  assert.equal(shouldMountDrinksShop({ isDev: true, search: '?drinks' }), true)
  assert.equal(shouldMountDrinksShop({ isDev: true, search: '?drinks=0' }), false)

  const mainTs = readFileSync(join(process.cwd(), 'web/src/main.ts'), 'utf8')
  assert.equal(/^\s*import\s+.*mountDrinksShop.*from\s+['"]\.\/drinks['"]/m.test(mainTs), false)
})

test('远近切换状态接续：远离只跑数据（5分钟订单持续完成），靠近显示模型，再次远近切换无缝接续', () => {
  const dom = installMockDom()
  try {
    const scene = new THREE.Scene()
    const camera = new THREE.PerspectiveCamera(50, 16 / 9, 0.1, 1000)
    const farPos = new THREE.Vector3(SITE.worldX + 420, 156, SITE.worldZ + 280)
    const nearPos = new THREE.Vector3(SITE.worldX + 1.2, 156, SITE.worldZ - 3.5)
    const playerPos = farPos.clone()
    const { walker } = createMockWalker(playerPos)
    const { wallet } = createMockWallet(100)

    const handle = mountDrinksShop({
      scene,
      camera,
      getPlayerPos: () => playerPos,
      getWalker: () => walker,
      getHour: () => 15.0,
      getNightFactor: () => 0,
      sampleGroundY: () => 156.2,
      container: dom.body,
      wallet,
      showNpcBadges: false,
      seed: 'integration-lod-continuity',
    })

    // 初始在远处：模型隐藏、叫号屏隐藏
    assert.equal(handle.isVisualActive(), false)
    assert.equal(handle.shop.group.visible, false)
    assert.equal(handle.npc.group.visible, false)
    assert.equal(handle.pickupHud.root.hidden, true)

    // 远离 5 分钟（300s 模拟推进）：纯数据持续完成订单，零错误
    for (let i = 0; i < 3000; i++) {
      handle.step(0.1)
    }
    const farState = handle.getProbe().getState()
    assert.equal(farState.visualActive, false)
    assert.ok(farState.simTimeSec >= 299.9, `expected >= 300s sim time, got ${farState.simTimeSec}`)
    assert.ok(farState.metrics.ordersCompleted >= 10, `expected >= 10 completed orders while far, got ${farState.metrics.ordersCompleted}`)
    assert.ok(farState.metrics.totalRevenue > 0)
    assert.equal(handle.sim.validateInvariants().ok, true)

    // 走近门店：立即显示建筑与 NPC 模型，且订单数无缝接续不重置
    playerPos.copy(nearPos)
    camera.position.set(nearPos.x, nearPos.y + 2, nearPos.z - 4)
    handle.step(0.05)
    const nearState = handle.getProbe().getState()
    assert.equal(nearState.visualActive, true)
    assert.equal(handle.shop.group.visible, true)
    assert.equal(handle.npc.group.visible, true)
    assert.equal(nearState.pickupHudVisible, true)
    assert.ok(nearState.npcMetrics.activeTotal >= 5)
    assert.ok(nearState.metrics.ordersCompleted >= farState.metrics.ordersCompleted)

    // 再次远离 2 分钟，模型自动隐藏，数据继续上涨
    playerPos.copy(farPos)
    for (let i = 0; i < 1200; i++) {
      handle.step(0.1)
    }
    const farAgain = handle.getProbe().getState()
    assert.equal(farAgain.visualActive, false)
    assert.equal(handle.shop.group.visible, false)
    assert.ok(farAgain.metrics.ordersCompleted > nearState.metrics.ordersCompleted)

    // 再次回到近处：状态完整接上
    playerPos.copy(nearPos)
    handle.step(0.05)
    const backNear = handle.getProbe().getState()
    assert.equal(backNear.visualActive, true)
    assert.equal(handle.shop.group.visible, true)
    assert.ok(backNear.simTimeSec > 419)
    assert.ok(backNear.metrics.ordersCompleted >= farAgain.metrics.ordersCompleted)

    handle.dispose()
  } finally {
    dom.cleanup()
  }
})

test('重复挂载与 dispose 完整释放：无场景节点/DOM/事件监听器泄漏', () => {
  const dom = installMockDom()
  try {
    const scene = new THREE.Scene()
    const camera = new THREE.PerspectiveCamera(50, 16 / 9, 0.1, 1000)
    const baseSceneChildren = scene.children.length
    const baseDomChildren = dom.body.children.length
    const baseKeyListeners = dom.win.listenerCount('keydown')

    for (let round = 0; round < 3; round++) {
      const playerPos = new THREE.Vector3(SITE.worldX, 156, SITE.worldZ - 4)
      const { walker } = createMockWalker(playerPos)
      const { wallet } = createMockWallet(50)
      const handle = mountDrinksShop({
        scene,
        camera,
        getPlayerPos: () => playerPos,
        getWalker: () => walker,
        getHour: () => 14.0,
        container: dom.body,
        wallet,
        showNpcBadges: false,
        seed: `remount-${round}`,
      })

      handle.step(0.1)
      // Stage 1 单一父节点冻结契约：仅挂载唯一 rootGroup 到 scene，四大子槽全部挂于 rootGroup 局部零原点
      assert.equal(scene.children.length, baseSceneChildren + 1)
      assert.equal(handle.rootGroup.name, DRINKS_ROOT_NAME)
      assert.equal(handle.rootGroup.parent, scene)
      for (const slot of [handle.slots.shop, handle.slots.npc, handle.slots.staff, handle.slots.props]) {
        assert.equal(slot.parent, handle.rootGroup)
        assert.equal(slot.position.x, 0)
        assert.equal(slot.position.y, 0)
        assert.equal(slot.position.z, 0)
        assert.equal(slot.rotation.y, 0)
      }
      // 5 个挂载节点：orderPanel + pickupHud + pickupHud aria-live 播报区 + holdHud + staffHud
      assert.equal(dom.body.children.length, baseDomChildren + 5)

      handle.orderPanel.open()
      assert.equal(dom.body.dataset.drinksUiOpen, '1')

      handle.dispose()
      handle.dispose() // 幂等重复 dispose
      handle.step(0.5) // 释放后 step 安全空转

      assert.equal(handle.isDisposed(), true)
      assert.equal(scene.children.length, baseSceneChildren)
      assert.equal(dom.body.children.length, baseDomChildren)
      assert.equal(dom.win.listenerCount('keydown'), baseKeyListeners)
      assert.equal(dom.win.listenerCount('smoke:slot'), 0)
      assert.equal(dom.win.listenerCount('drinks:stow'), 0)
      assert.equal(dom.body.dataset.drinksUiOpen, undefined)
      assert.equal(dom.body.dataset.drinksHold, undefined)
      assert.equal(dom.body.dataset.drinksStaff, undefined)
      assert.equal(dom.body.dataset.drinksCraft, undefined)
      assert.equal(dom.body.dataset.drinksSettling, undefined)
    }
  } finally {
    dom.cleanup()
  }
})

test('点单扣款、叫号取杯、喝到空、丢杯与骑车自动收杯全闭环', async () => {
  const dom = installMockDom()
  try {
    const scene = new THREE.Scene()
    const camera = new THREE.PerspectiveCamera(50, 16 / 9, 0.1, 1000)
    const playerPos = new THREE.Vector3(SITE.worldX, 156, SITE.worldZ - 4)
    const { walker, handAnchorObj } = createMockWalker(playerPos)
    const { wallet, getBalance, getPersistedMoney } = createMockWallet(50)

    const handle = mountDrinksShop({
      scene,
      camera,
      getPlayerPos: () => playerPos,
      getWalker: () => walker,
      getHour: () => 14.0,
      container: dom.body,
      wallet,
      showNpcBadges: false,
      seed: 'integration-full-flow',
    })

    // 1. 下单并扣主钱包
    handle.orderPanel.open('ice_lemon_water') // ¥4
    const orderRes = await handle.orderPanel.submitOrder()
    assert.equal(orderRes.ok, true)
    assert.ok(orderRes.order)
    assert.equal(getBalance(), 46)
    assert.equal(getPersistedMoney(), 46)
    handle.orderPanel.close()

    // 2. 推进门店直到叫号就绪
    let readyOrder = null
    for (let i = 0; i < 400; i++) {
      handle.step(0.1)
      readyOrder = handle.sim.getOrder(orderRes.order.id)
      if (readyOrder?.status === 'ready_for_pickup') break
    }
    assert.equal(readyOrder?.status, 'ready_for_pickup')
    assert.ok((handle.audio.getStats().playedCounts.call_number ?? 0) >= 1)

    // 3. 取杯 -> 手部挂杯 & 显示喝一口 HUD
    const colRes = handle.getProbe().collectReady()
    assert.equal(colRes?.ok, true)
    handle.step(0.05)
    assert.equal(handle.holdSession.getSnapshot().active, true)
    assert.equal(handle.getProbe().getState().cupAttached, true)
    assert.equal(handAnchorObj.children.some(c => c.name === 'drinks-held-cup'), true)

    // 4. 骑车自动收杯 -> 3D 杯摘除、paused=true、HUD 隐藏；下车恢复
    walker.vehicle = 'bike'
    handle.step(0.05)
    const ridingState = handle.getProbe().getState()
    assert.equal(ridingState.stowedForRide, true)
    assert.equal(ridingState.hold.paused, true)
    assert.equal(ridingState.cupAttached, false)
    assert.equal(ridingState.holdHudVisible, false)
    assert.equal(handle.getProbe().sip().code, 'PAUSED')

    walker.vehicle = 'foot'
    handle.step(0.05)
    assert.equal(handle.getProbe().getState().cupAttached, true)
    assert.equal(handle.getProbe().getState().hold.paused, false)

    // 5. 连续喝到空自动收起
    const totalSips = handle.holdSession.getSnapshot().sipsTotal
    for (let s = 0; s < totalSips; s++) {
      const sipRes = handle.getProbe().sip()
      assert.equal(sipRes.ok, true)
      for (let k = 0; k < 20; k++) handle.step(0.1)
    }
    assert.equal(handle.holdSession.getSnapshot().state, 'idle')
    assert.equal(handle.getProbe().getState().cupAttached, false)

    // 6. 再点一杯并手动丢杯（收起）
    handle.orderPanel.open('iced_americano') // ¥5
    const order2 = await handle.orderPanel.submitOrder()
    assert.equal(order2.ok, true)
    assert.equal(getBalance(), 41)
    handle.orderPanel.close()
    for (let i = 0; i < 400; i++) {
      handle.step(0.1)
      if (handle.sim.getOrder(order2.order.id)?.status === 'ready_for_pickup') break
    }
    assert.equal(handle.getProbe().collectReady()?.ok, true)
    handle.step(0.05)
    assert.equal(handle.getProbe().getState().cupAttached, true)
    assert.equal(handle.getProbe().discard(), true)
    handle.step(0.05)
    assert.equal(handle.holdSession.getSnapshot().active, false)
    assert.equal(handle.getProbe().getState().cupAttached, false)

    // Pure helpers sanity checks
    assert.equal(resolveHeldDrinkPause({ walkerActive: true, vehicle: 'bicycle' }).stowedForRide, true)
    assert.equal(mapSimEventToSound({ type: 'order_called', timeSec: 10 }, 30, true)?.soundId, 'call_number')
    assert.equal(mapSimEventToSound({ type: 'order_called', timeSec: 10 }, 30, false), null)

    handle.dispose()
  } finally {
    dom.cleanup()
  }
})

test('drinks [F]仲裁接口、#294 物理碰撞同步与 PR #317 烟饮右手互斥全闭环', async () => {
  const dom = installMockDom()
  try {
    const scene = new THREE.Scene()
    const camera = new THREE.PerspectiveCamera(50, 16 / 9, 0.1, 1000)
    const playerPos = new THREE.Vector3(SITE.worldX + 0.5, 156, SITE.worldZ + 3.0)
    const { walker, handAnchorObj, syncedVolumes } = createMockWalker(playerPos)
    const { wallet } = createMockWallet(50)

    const keyCountBefore = dom.win.listenerCount('keydown')
    const handle = mountDrinksShop({
      scene,
      camera,
      getPlayerPos: () => playerPos,
      getWalker: () => walker,
      getHour: () => 14.5,
      container: dom.body,
      wallet,
      showNpcBadges: false,
      seed: 'arbiter-collider-smoke-contract',
    })

    // 1. 删除私有 KeyE 监听（keydown 仅含 audio(gestureUnlock) + orderPanel(Escape) + holdHud(KeyI) = +3），走 [F] getInteractCandidate / interact()
    assert.equal(dom.win.listenerCount('keydown'), keyCountBefore + 3)
    dom.win.dispatchEvent({ type: 'keydown', code: 'KeyE', key: 'e', preventDefault() {} })
    assert.equal(handle.orderPanel.isOpen(), false)
    const cand = handle.getInteractCandidate()
    assert.ok(cand && cand.brandName === '蜜雪冰城' && !cand.hasReadyOrder, `[F] 提示须与门头字标一致，实际：${cand?.brandName}`)
    assert.equal(handle.interact(), true)
    assert.equal(handle.orderPanel.isOpen(), true)

    // 2. #294 碰撞体同步到 walker.syncObstacleVolume
    const spec = handle.getObstacleVolumeSpec()
    assert.equal(spec.id, DRINKS_VOLUME_ID)
    assert.ok(spec.boxes.length >= 6)
    assert.ok(syncedVolumes.has(DRINKS_VOLUME_ID))

    // 3. 下单出杯后由 [F] interact() 一键取杯并触发 smoke:cancel，再由 smoke:slot 自动收杯互斥
    const placed = await handle.orderPanel.submitOrder()
    assert.equal(placed.ok, true)
    handle.orderPanel.close()
    for (let i = 0; i < 400; i++) {
      handle.step(0.1)
      if (handle.sim.getOrder(placed.order.id)?.status === 'ready_for_pickup') break
    }
    assert.equal(handle.getInteractCandidate()?.hasReadyOrder, true)
    dom.win.dispatchedEvents.length = 0
    assert.equal(handle.interact(), true)
    handle.step(0.05)
    assert.equal(dom.win.dispatchedEvents.includes('smoke:cancel'), true)
    assert.equal(handAnchorObj.children.some(c => c.name === 'drinks-held-cup'), true)

    // 喝一口同样发 smoke:cancel
    dom.win.dispatchedEvents.length = 0
    assert.equal(handle.getProbe().sip().ok, true)
    assert.equal(dom.win.dispatchedEvents.includes('smoke:cancel'), true)

    // 切烟槽 smoke:slot 时自动收杯，零右手冲突
    dom.win.dispatchEvent({ type: 'smoke:slot' })
    handle.step(0.05)
    assert.equal(handle.holdSession.getSnapshot().active, false)
    assert.equal(handAnchorObj.children.some(c => c.name === 'drinks-held-cup'), false)

    handle.dispose()
    assert.equal(syncedVolumes.has(DRINKS_VOLUME_ID), false)
    assert.equal(getCrowdThinningZones(scene).length, 0)
  } finally {
    dom.cleanup()
  }
})

test('Stage 1 单一父节点锚点契约、进店自动第一人称/出门恢复（零 localStorage 污染）与 BatchedMesh 降密清场', () => {
  const dom = installMockDom()
  const storageMap = new Map()
  const prevStorage = globalThis.localStorage
  globalThis.localStorage = {
    getItem: k => storageMap.get(k) ?? null,
    setItem: (k, v) => storageMap.set(k, String(v)),
    removeItem: k => storageMap.delete(k),
    clear: () => storageMap.clear(),
  }
  try {
    setViewMode('third')
    const savedBefore = storageMap.get('glol.prefs')

    const scene = new THREE.Scene()
    const camera = new THREE.PerspectiveCamera(50, 16 / 9, 0.1, 1000)
    const outsideW = shopLocalToWorld(SITE, DRINKS_SHOP_DOORWAY.centerX, 5.2)
    const playerPos = new THREE.Vector3(outsideW.x, 157.2, outsideW.z)
    const { walker, syncedVolumes } = createMockWalker(playerPos)
    const { wallet } = createMockWallet(50)

    const handle = mountDrinksShop({
      scene,
      camera,
      getPlayerPos: () => playerPos,
      getWalker: () => walker,
      getHour: () => 14.5,
      sampleGroundY: (wx, wz) => {
        const l = worldToShopLocal(SITE, wx, wz)
        // 模拟王城东高西低自然坡度
        return l.x > 0 ? 157.12 - l.x * 0.24 : 157.16
      },
      viewMode: {
        isFirstPerson,
        setViewMode,
        enterIndoorFirstPerson,
        leaveIndoorFirstPerson,
      },
      container: dom.body,
      wallet,
      showNpcBadges: false,
      seed: 'stage1-contract-fp-crowd',
    })

    // 1. 4m 精细地形一次性锁定且单父节点坐标与锚点契约完整
    const contract = handle.getFrameContract()
    assert.ok(contract.doorway.widthM >= 2.4 && contract.doorway.widthM === 2.8)
    assert.ok(contract.floorY >= 157.25 && contract.floorY <= 157.35, `unexpected floorY=${contract.floorY}`)
    assert.equal(contract.sampleLocalGroundY(0, 0), 0)
    assert.equal(contract.sampleLocalGroundY(0.2, 3.2), 0)
    assert.equal(contract.sampleLocalGroundY(0.2, 3.65), -0.09)
    assert.ok(contract.sampleLocalGroundY(7.2, 4.95) < -0.5, 'west outdoor NPC must follow slope downward')
    assert.equal(contract.classifyLocalZone(0, 1.0), 'hall')
    assert.equal(contract.classifyLocalZone(0, -1.5), 'behind_counter')
    assert.equal(contract.classifyLocalZone(0, 4.0), 'patio')
    assert.equal(contract.classifyLocalZone(0, 7.0), 'outside')

    // 2. 进门自动切第一人称且绝不写 localStorage，出门自动恢复第三人称
    assert.equal(isFirstPerson(), false)
    assert.equal(handle.getProbe().getState().insideShop, false)

    const insideW = shopLocalToWorld(SITE, DRINKS_SHOP_DOORWAY.centerX, 1.6)
    playerPos.set(insideW.x, contract.floorY, insideW.z)
    handle.step(0.05)
    assert.equal(handle.getProbe().getState().insideShop, true)
    assert.equal(isIndoorFirstPersonActive(), true)
    assert.equal(isFirstPerson(), true)
    assert.equal(dom.body.dataset.drinksIndoor, '1')
    assert.equal(storageMap.get('glol.prefs'), savedBefore, 'auto indoor FP must not mutate localStorage prefs')

    // 室内手动切换 V 键/第三人称立即生效
    setViewMode('third')
    assert.equal(isFirstPerson(), false)
    handle.step(0.05)
    assert.equal(isFirstPerson(), false, 'manual third-person override stays honored indoors')

    // 走出门洞恢复原状态，再重新进门再次自动切第一人称
    playerPos.set(outsideW.x, contract.floorY, outsideW.z)
    handle.step(0.05)
    assert.equal(handle.getProbe().getState().insideShop, false)
    assert.equal(isIndoorFirstPersonActive(), false)
    assert.equal(isFirstPerson(), false)

    playerPos.set(insideW.x, contract.floorY, insideW.z)
    handle.step(0.05)
    assert.equal(isFirstPerson(), true)
    assert.equal(handle.slots.staff.visible, true)
    assert.equal(handle.slots.props.visible, true)

    // 站在 2F 屋顶上方（超出 1F 净高 3.22m）绝不触发自动第一人称
    playerPos.set(insideW.x, contract.floorY + 5.0, insideW.z)
    handle.step(0.05)
    assert.equal(handle.getProbe().getState().insideShop, false)
    assert.equal(isFirstPerson(), false)

    // 回到 1F 店内重新进入自动第一人称
    playerPos.set(insideW.x, contract.floorY, insideW.z)
    handle.step(0.05)
    assert.equal(isFirstPerson(), true)

    // 3. 动态碰撞贡献者接口（供 IDOK-314 / IDOK-316 挂载门禁或新设施）
    handle.registerObstacleContributor('test-staff-gate', { staffGateOpen: false })
    handle.step(0.05)
    assert.ok(syncedVolumes.get(DRINKS_VOLUME_ID).boxes.some(b => b.label === 'counter:staff-gate'))
    handle.registerObstacleContributor('test-staff-gate', { staffGateOpen: true })
    handle.step(0.05)
    assert.equal(syncedVolumes.get(DRINKS_VOLUME_ID).boxes.some(b => b.label === 'counter:staff-gate'), false)
    handle.unregisterObstacleContributor('test-staff-gate')

    // 4. 街区行人降密区已注册，且 selectCrowdWalkers 同时屏蔽内圈清场与外圈降密路人的 BatchedMesh 方块替身
    const zones = getCrowdThinningZones(scene)
    assert.equal(zones.length, 1)
    const z = zones[0]
    const mockWalkers = [
      { id: 'inner1', x: z.x + 1, y: 157, z: z.z + 1, kind: 'person', down: 0 },
      { id: 'inner2', x: z.x - 3, y: 157, z: z.z + 2, kind: 'person', down: 0 },
      { id: 'outer1', x: z.x + 10, y: 157, z: z.z, kind: 'person', down: 0 },
      { id: 'outer2', x: z.x + 11, y: 157, z: z.z, kind: 'person', down: 0 },
      { id: 'outer3', x: z.x + 12, y: 157, z: z.z, kind: 'person', down: 0 },
      { id: 'outer4', x: z.x + 13, y: 157, z: z.z, kind: 'person', down: 0 },
      { id: 'far1', x: z.x + 25, y: 157, z: z.z, kind: 'person', down: 0 },
    ]
    const sel = selectCrowdWalkers(mockWalkers, z.x, 157, z.z, 40, 20, zones)
    assert.equal(sel.near.some(w => w.id.startsWith('inner')), false, 'inner walkers must be cleared')
    assert.equal(sel.hiddenByZone.has(mockWalkers[0]), true, 'inner1 BatchedMesh stand-in must be hidden')
    assert.equal(sel.hiddenByZone.has(mockWalkers[1]), true, 'inner2 BatchedMesh stand-in must be hidden')
    const outerKept = sel.near.filter(w => w.id.startsWith('outer'))
    const outerHidden = mockWalkers.filter(w => w.id.startsWith('outer') && sel.hiddenByZone.has(w))
    assert.equal(outerKept.length, z.maxInOuter)
    assert.equal(outerHidden.length, 4 - z.maxInOuter, 'excess outer walkers must be hidden from BatchedMesh')
    assert.equal(sel.near.some(w => w.id === 'far1'), true)

    // 4b. 员工在岗模式（IDOK-315/316）与降密上限接线验证
    assert.equal(handle.isPlayerStaffMode(), false)
    assert.equal(handle.getProbe().getState().playerOnDuty, false)
    handle.setPlayerStaffMode(true)
    assert.equal(handle.isPlayerStaffMode(), true, 'setPlayerStaffMode(true) must apply synchronously')
    handle.step(0.05)
    assert.equal(handle.isPlayerStaffMode(), true)
    assert.equal(handle.getProbe().getState().playerOnDuty, true)
    assert.ok(handle.getProbe().getState().npcMetrics.activeTotal <= 13)
    handle.setPlayerStaffMode(false)
    assert.equal(handle.isPlayerStaffMode(), false, 'setPlayerStaffMode(false) must clear presence.onDuty synchronously')
    handle.step(0.05)
    assert.equal(handle.isPlayerStaffMode(), false)

    // 4c. IDOK-316 员工 [F] 应聘 -> 进吧台 [F] 做茶 -> 收台 -> [F] 继续做茶 -> 完杯结算闭环
    const wz = handle.getProbe().getWorkZones()
    const standeeW = shopLocalToWorld(SITE, wz.recruitStandee.x + 0.1, wz.recruitStandee.z + 1.0)
    playerPos.set(standeeW.x, contract.floorY, standeeW.z)
    handle.step(0.05)
    assert.equal(handle.getInteractCandidate()?.actionLabel, '应聘 · 蜜雪冰城')
    assert.equal(handle.interact(), true)
    assert.equal(handle.getProbe().getState().staff.onDuty, true)
    assert.equal(handle.getProbe().getState().pickupHudVisible, false)

    const barW = shopLocalToWorld(SITE, wz.teaMilkStation.x, wz.teaMilkStation.z)
    playerPos.set(barW.x, contract.floorY, barW.z)
    handle.step(0.05)
    assert.equal(handle.getInteractCandidate()?.actionLabel, '做茶')
    assert.equal(handle.interact(), true)
    assert.equal(handle.getProbe().getState().staff.craftingOpen, true)
    assert.equal(handle.getInteractCandidate(), null)
    handle.getProbe().staff.closeCraft()
    handle.step(0.05)
    assert.equal(handle.getInteractCandidate()?.actionLabel, '继续做茶')
    handle.getProbe().staff.clockOut()
    handle.step(0.05)
    assert.equal(handle.getProbe().getState().staff.onDuty, false)

    // 5. dispose 期间自动退出室内第一人称并清理降密区
    handle.dispose()
    assert.equal(isIndoorFirstPersonActive(), false)
    assert.equal(isFirstPerson(), false)
    assert.equal(getCrowdThinningZones(scene).length, 0)
  } finally {
    if (prevStorage === undefined) delete globalThis.localStorage
    else globalThis.localStorage = prevStorage
    dom.cleanup()
  }
})

test('IDOK-732 端到端闭环：未应聘被员工门拦截 → 应聘开门无障碍走入工位 → 制作出餐 1 杯 → 下班后不反锁无缝走出并关门', async () => {
  const dom = installMockDom()
  try {
    const scene = new THREE.Scene()
    const camera = new THREE.PerspectiveCamera(50, 16 / 9, 0.1, 1000)
    const wz = DRINKS_SHOP_DOORWAY
    const startW = shopLocalToWorld(SITE, wz.centerX, 4.2)
    const playerPos = new THREE.Vector3(startW.x, 157.3, startW.z)
    const { walker, syncedVolumes } = createMockWalker(playerPos)
    const { wallet } = createMockWallet(50)

    const handle = mountDrinksShop({
      scene,
      camera,
      getPlayerPos: () => playerPos,
      getWalker: () => walker,
      getHour: () => 14.5,
      getNightFactor: () => 0,
      sampleGroundY: () => 157.18,
      container: dom.body,
      wallet,
      showNpcBadges: false,
      seed: 'idok-732-e2e-staff-walk',
    })

    const contract = handle.getFrameContract()
    const footActor = { radius: 0.34, height: 1.72, halfWidth: 0, halfLength: 0, heading: 0 }
    const walkWaypoints = (points) => {
      assert.ok(syncedVolumes.get(DRINKS_VOLUME_ID), 'drinks obstacle volume must be synced')
      let cur = { x: playerPos.x, y: contract.floorY + footActor.height * 0.5, z: playerPos.z }
      for (const [lx, lz] of points) {
        const tgtW = shopLocalToWorld(SITE, lx, lz)
        for (let step = 0; step < 260; step++) {
          // 真实 60fps 逐帧推进：每步同步玩家坐标、推进状态机并重新读取最新动态碰撞体
          playerPos.set(cur.x, contract.floorY, cur.z)
          handle.step(1 / 60)
          const vol = syncedVolumes.get(DRINKS_VOLUME_ID)
          assert.ok(vol, 'drinks obstacle volume must stay synced during walk')
          const dx = tgtW.x - cur.x
          const dz = tgtW.z - cur.z
          const dist = Math.hypot(dx, dz)
          if (dist < 0.05) break
          const move = Math.min(0.06, dist)
          const next = { x: cur.x + (dx / dist) * move, y: cur.y, z: cur.z + (dz / dist) * move }
          const res = resolveObstacleVolumesStep(cur, next, footActor, [vol])
          if (res.blocked && Math.hypot(next.x - cur.x, next.z - cur.z) < 1e-4) {
            cur = next
            break
          }
          cur = next
        }
      }
      playerPos.set(cur.x, contract.floorY, cur.z)
      handle.step(1 / 60)
      return worldToShopLocal(SITE, cur.x, cur.z)
    }

    // 1. 未应聘前：顾客可进前厅，但在员工门处被 counter:staff-gate 挡住无法进入后场（贴近滞回区也不误开门）
    assert.ok(syncedVolumes.get(DRINKS_VOLUME_ID).boxes.some(b => b.label === 'counter:staff-gate'))
    const blockedEnd = walkWaypoints([
      [0.2, 1.8],
      [0.2, 0.65],
      [-4.45, 0.65],
      [-4.45, -1.6],
    ])
    assert.ok(blockedEnd.z > 0.1, `off-duty player must be blocked by staff gate, got z=${blockedEnd.z.toFixed(2)}`)
    assert.equal(handle.getProbe().getState().staff.inBackstage, false)
    assert.equal(handle.getProbe().getState().staff.staffGateOpen, false)

    // 2. 回到门口招聘立牌，按 [F] 应聘入职 -> 员工门物理碰撞立即放行、提示切换「进入工位」
    const workZones = handle.getProbe().getWorkZones()
    const standeeW = shopLocalToWorld(SITE, workZones.recruitStandee.x, workZones.recruitStandee.z + 0.8)
    playerPos.set(standeeW.x, contract.floorY, standeeW.z)
    handle.step(0.05)
    assert.equal(handle.getInteractCandidate()?.actionLabel, '应聘 · 蜜雪冰城')
    assert.equal(handle.interact(), true)
    assert.equal(handle.getProbe().getState().staff.onDuty, true)
    assert.equal(syncedVolumes.get(DRINKS_VOLUME_ID).boxes.some(b => b.label === 'counter:staff-gate'), false)
    assert.equal(handle.getInteractCandidate()?.actionLabel, '做茶 · 进工位')

    // 3. 真实步行路径：门外 -> 门洞 -> 1.45m 走廊 -> 敞开员工门 -> 后场工位（零卡死）
    const prepEnd = walkWaypoints([
      [0.2, 3.6],
      [0.2, 0.65],
      [-4.45, 0.65],
      [-4.45, -1.65],
      [-1.35, -2.05],
    ])
    assert.ok(Math.hypot(prepEnd.x - -1.35, prepEnd.z - -2.05) < 0.25, `failed to walk into prep station: (${prepEnd.x.toFixed(2)}, ${prepEnd.z.toFixed(2)})`)
    assert.equal(handle.getProbe().getState().staff.inBackstage, true)
    assert.equal(handle.getInteractCandidate()?.actionLabel, '做茶')

    // 4. 在工位制作并出餐 1 杯
    assert.equal(handle.interact(), true)
    assert.equal(handle.getProbe().getState().staff.craftingOpen, true)
    const served = handle.getProbe().staff.completeActiveCup(4.2)
    assert.ok(served && served.completion.report.stars === 3)
    assert.equal(handle.getProbe().getState().staff.cupsServed, 1)

    // 5. 下班打卡：人在后场时员工门保持打开绝不反锁，步行顺利离开工位回到前厅后门自动关闭
    const summary = handle.getProbe().staff.clockOut()
    assert.ok(summary && summary.cupsServed === 1)
    handle.step(0.05)
    assert.equal(handle.getProbe().getState().staff.onDuty, false)
    assert.equal(handle.getProbe().getState().staff.inBackstage, true)
    assert.equal(
      syncedVolumes.get(DRINKS_VOLUME_ID).boxes.some(b => b.label === 'counter:staff-gate'),
      false,
      'staff gate must remain open after clockOut until player exits backstage',
    )

    const exitEnd = walkWaypoints([
      [-4.45, -1.65],
      [-4.45, 0.75],
      [0.2, 1.6],
    ])
    assert.ok(exitEnd.z > 1.2, `player failed to exit backstage after clockOut at 60fps: (${exitEnd.x.toFixed(2)}, ${exitEnd.z.toFixed(2)})`)
    assert.equal(handle.getProbe().getState().staff.inBackstage, false)
    assert.equal(handle.getProbe().getState().staff.staffGateOpen, false)
    assert.equal(
      syncedVolumes.get(DRINKS_VOLUME_ID).boxes.some(b => b.label === 'counter:staff-gate'),
      true,
      'staff gate must re-close once off-duty player clears gate zone',
    )

    // 6. 走出关门后再次折返：未应聘状态仍被拦截，绝不漏人进后场
    const reenterBlocked = walkWaypoints([
      [-4.45, 0.75],
      [-4.45, -1.6],
    ])
    assert.ok(reenterBlocked.z > 0.1, `re-entering off-duty must be blocked again, got z=${reenterBlocked.z.toFixed(2)}`)
    assert.equal(handle.getProbe().getState().staff.inBackstage, false)
    assert.equal(handle.getProbe().getState().staff.staffGateOpen, false)

    handle.dispose()
  } finally {
    dom.cleanup()
  }
})
