import test from 'node:test'
import assert from 'node:assert/strict'
import * as THREE from 'three'
import { DRINKS_SHOP_ANCHORS } from '../shop/anchors.ts'
import { DRINKS_SITE_CANDIDATES, worldToShopLocal } from '../site.ts'
import {
  createDrinksSim,
  DRINKS_TACTILE_STRIP_BAND,
  isInDoorwayClearance,
  isInTactileStripBand,
  MAX_DOORWAY_QUEUE,
} from '../sim/index.ts'
import {
  BUBBLE_MAX_CHARS,
  BUBBLE_MIN_DWELL_SEC,
  BUBBLE_SCREEN_PX,
  BUBBLE_TEXTURE_LRU_LIMIT,
  BubbleTextureLru,
  bubbleWorldHeightAt,
  countDrawCalls,
  createDrinksNpcRenderer,
  DEFAULT_DRINKS_NPC_SKIN,
  DRINKS_BUBBLE_TIER_PAINT,
  DRINKS_DIALOGUE_COPY,
  DRINKS_NPC_DRAW_CALL_BUDGET,
  DRINKS_NPC_MAX_TOTAL,
  DrinksBubbleLayer,
  DrinksFigurePool,
  getInteractionBadgeVisual,
  resolveInteractionBadge,
  SILENT_BUBBLE_KINDS,
} from './index.ts'

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------

function fakeCanvasFactory(stats = { created: 0 }) {
  return () => {
    stats.created++
    const ctx = {
      font: '',
      fillStyle: '',
      strokeStyle: '',
      lineWidth: 1,
      textAlign: 'left',
      textBaseline: 'alphabetic',
      ops: [],
      clearRect() {},
      fillRect(x, y, w, h) {
        this.ops.push({ op: 'fillRect', style: this.fillStyle, x, y, w, h })
      },
      strokeRect(x, y, w, h) {
        this.ops.push({ op: 'strokeRect', style: this.strokeStyle, x, y, w, h })
      },
      fillText(text) {
        this.ops.push({ op: 'fillText', style: this.fillStyle, text })
      },
      measureText(text) {
        return { width: 30 * Array.from(text).length }
      },
    }
    return { width: 0, height: 0, ctx, getContext: () => ctx }
  }
}

function badge(key, tier = 'npc', priority = 50, text = key.slice(0, 6)) {
  return { key: `${tier}:${key}`, text, tier, accent: '#000', bg: '#000', ink: '#fff', priority }
}

function countLights(root) {
  let n = 0
  root.traverse(obj => {
    if (obj.isLight) n++
  })
  return n
}

function charLen(s) {
  return Array.from(s).length
}

function skins2Brand() {
  return { ...DEFAULT_DRINKS_NPC_SKIN, shopBrandName: '漓江鲜饮', dialogueOverrides: { chat_pair_a: ['{brand}真好喝！'] } }
}

function peakSim(seed, extra = {}) {
  return createDrinksSim({ seed, now: 0, hourOf: () => 19.5, clerkCount: 5, maxCustomers: 26, ...extra })
}

// ---------------------------------------------------------------------------
// 1. 文案：<= 8 字、无感叹号、无品牌名、静默类不出泡、三档分层
// ---------------------------------------------------------------------------

test('气泡文案：全类型 <= 8 字、无感叹号无品牌名，making/restock/clean_table 不出泡且与 skin 解耦', () => {
  const skins = [
    DEFAULT_DRINKS_NPC_SKIN,
    { ...DEFAULT_DRINKS_NPC_SKIN, shopBrandName: '蜜雪林城', greetingLine: '欢迎光临蜜雪林城！！' },
    {
      ...DEFAULT_DRINKS_NPC_SKIN,
      shopBrandName: '漓江鲜饮',
      greetingLine: '漓江鲜饮欢迎您',
      dialogueOverrides: { call_number: ['请取{var}!'], chat_pair_a: ['{brand}真好喝！'] },
    },
  ]
  for (const skin of skins) {
    for (const kind of Object.keys(DRINKS_DIALOGUE_COPY)) {
      for (let v = 0; v < 4; v++) {
        const b = resolveInteractionBadge(kind, skin, 'A012', v)
        if (SILENT_BUBBLE_KINDS.has(kind)) {
          assert.equal(b, null, `${kind} must not show a bubble`)
          continue
        }
        assert.ok(b, `missing badge for ${kind}`)
        assert.ok(charLen(b.text) >= 2 && charLen(b.text) <= BUBBLE_MAX_CHARS, `'${b.text}' (${kind}) must be 2..8 chars`)
        assert.ok(!/[!！]/.test(b.text), `'${b.text}' (${kind}) must not contain exclamation marks`)
        assert.ok(!b.text.includes(skin.shopBrandName), `'${b.text}' (${kind}) must not contain brand name`)
        assert.ok(!b.text.includes(skin.shopBrandName.slice(0, 4)), `'${b.text}' (${kind}) must not contain brand prefix`)
      }
    }
  }
  for (const kind of ['making', 'restock', 'clean_table']) {
    assert.ok(SILENT_BUBBLE_KINDS.has(kind))
    assert.equal(getInteractionBadgeVisual(kind, DEFAULT_DRINKS_NPC_SKIN, null, 0), null)
  }

  const callB = resolveInteractionBadge('call_number', skins[2], 'P009', 0)
  assert.equal(callB?.text, '请取P009')
  // 招呼语换 skin 生效但品牌名被剥离
  const greet = resolveInteractionBadge('clerk_greet_player', skins[2], null, 0)
  assert.ok(greet && !greet.text.includes('漓江鲜饮') && greet.text.includes('欢迎'))
})

test('气泡三档：NPC 间墨青印框 / 对玩家宣纸无线 / 叫玩家号宣纸底边朱砂', () => {
  assert.deepEqual(
    { bg: DRINKS_BUBBLE_TIER_PAINT.npc.bg, mode: DRINKS_BUBBLE_TIER_PAINT.npc.lineMode },
    { bg: '#162421', mode: 'frame' },
  )
  assert.deepEqual(
    [DRINKS_BUBBLE_TIER_PAINT.player.bg, DRINKS_BUBBLE_TIER_PAINT.player.ink, DRINKS_BUBBLE_TIER_PAINT.player.lineMode],
    ['#f4efe2', '#14211e', 'none'],
  )
  assert.deepEqual(
    [DRINKS_BUBBLE_TIER_PAINT.player_call.bg, DRINKS_BUBBLE_TIER_PAINT.player_call.line, DRINKS_BUBBLE_TIER_PAINT.player_call.lineMode],
    ['#f4efe2', '#a9503c', 'base'],
  )

  const skin = DEFAULT_DRINKS_NPC_SKIN
  assert.equal(resolveInteractionBadge('chat_pair_a', skin, null, 0)?.tier, 'npc')
  assert.equal(resolveInteractionBadge('chat_pair_a', skins2Brand(), null, 0)?.text, '真好喝')
  assert.equal(resolveInteractionBadge('clerk_greet_player', skin, null, 0)?.tier, 'player')
  assert.equal(resolveInteractionBadge('call_number', skin, 'A001', 0)?.tier, 'npc')
  assert.equal(resolveInteractionBadge('call_number', skin, 'P001', 0, { playerCall: true })?.tier, 'player_call')
  assert.equal(resolveInteractionBadge('handover_cup', skin, null, 0, { towardPlayer: true })?.tier, 'player')

  // 画布：底边朱砂 3px（按 64px 画布换算）、印框一道 strokeRect、宣纸档零描线
  const stats = { created: 0 }
  const lru = new BubbleTextureLru(24, fakeCanvasFactory(stats))
  const call = lru.acquire(resolveInteractionBadge('call_number', skin, 'P001', 0, { playerCall: true }))
  const npc = lru.acquire(resolveInteractionBadge('chat_pair_a', skin, null, 0))
  const plain = lru.acquire(resolveInteractionBadge('clerk_greet_player', skin, null, 0))
  const ops = e => e.texture.image.ctx.ops
  const base = ops(call).filter(o => o.op === 'fillRect' && o.style === '#a9503c')
  assert.equal(base.length, 1)
  assert.equal(base[0].h, Math.round((3 * 64) / 28))
  assert.equal(ops(npc).filter(o => o.op === 'strokeRect').length, 1)
  assert.equal(ops(plain).filter(o => o.op === 'strokeRect').length, 0)
  assert.equal(ops(plain).filter(o => o.op === 'fillRect').length, 1)
  lru.dispose()
})

// ---------------------------------------------------------------------------
// 2. 气泡 LRU 24 / 同屏 4 / 朱砂叫号 1 / 停留 1.8 s / 距离尺寸与淡出
// ---------------------------------------------------------------------------

test('气泡 CanvasTexture LRU 上限 24：超限淘汰即 dispose，钉住键不淘汰，dispose 全释放', () => {
  const lru = new BubbleTextureLru(BUBBLE_TEXTURE_LRU_LIMIT, fakeCanvasFactory())
  assert.equal(BUBBLE_TEXTURE_LRU_LIMIT, 24)
  const disposed = new Set()
  const textures = []
  lru.setPinned(new Set(['npc:k0']))
  for (let i = 0; i < 40; i++) {
    const e = lru.acquire(badge(`k${i}`))
    assert.ok(e)
    textures.push(e.texture)
    e.texture.addEventListener('dispose', () => disposed.add(e.texture))
    assert.ok(lru.size <= 24, `LRU exceeded 24: ${lru.size}`)
  }
  assert.equal(lru.size, 24)
  assert.equal(lru.evictedCount, 16)
  assert.equal(disposed.size, 16)
  assert.ok(lru.has('npc:k0'), 'pinned key must survive eviction')
  assert.ok(!lru.has('npc:k1'))
  // 命中不重复建贴图
  assert.equal(lru.acquire(badge('k39')).texture, textures[39])
  lru.dispose()
  assert.equal(lru.size, 0)
  assert.equal(disposed.size, 40)
})

test('气泡层：同屏 <= 4、朱砂叫号 <= 1、至少停留 1.8 s、2–9 m 恒定约 28px、13–16 m 淡出', () => {
  const layer = new DrinksBubbleLayer({ canvasFactory: fakeCanvasFactory() })
  // 宿主大气雾覆写 ShaderChunk.fog_vertex 引用 transformed，SpriteMaterial 必须关 fog 否则着色器编译失败隐形
  assert.ok(layer.group.children.length > 0)
  for (const ch of layer.group.children) {
    assert.equal(ch.material.fog, false, 'bubble SpriteMaterial must disable fog')
  }
  const view = { fovRad: THREE.MathUtils.degToRad(50), viewportHeightPx: 720 }
  const cam = new THREE.Vector3(0, 1.6, 0)
  const anchors = new Map()
  const cands = []
  for (let i = 0; i < 10; i++) {
    anchors.set(`e${i}`, new THREE.Vector3(i * 0.9 - 4, 1.9, -5))
    cands.push({ entityKey: `e${i}`, badge: badge(`line${i}`, i < 3 ? 'player_call' : 'npc', 50 + i) })
  }
  let t = 0
  for (let f = 0; f < 30; f++, t += 1 / 30) {
    const n = layer.update(cands, anchors, t, cam, view)
    assert.ok(n <= 4, `visible ${n} > 4`)
    assert.ok(layer.getVisible().filter(v => v.tier === 'player_call').length <= 1)
  }
  const shown = layer.getVisible()
  assert.equal(shown.length, 4)
  assert.equal(shown.filter(v => v.tier === 'player_call').length, 1)

  // 互动消失后仍至少停留 1.8 s
  const startedAt = Math.max(...shown.map(v => v.shownAtSec))
  while (t < startedAt + BUBBLE_MIN_DWELL_SEC - 0.05) {
    assert.equal(layer.update([], anchors, t, cam, view), 4, `bubble dropped before dwell at t=${t.toFixed(2)}`)
    t += 1 / 30
  }
  t = startedAt + BUBBLE_MIN_DWELL_SEC + 0.01
  assert.equal(layer.update([], anchors, t, cam, view), 0)

  // 尺寸：2–9 m 投影恒定 28px，<2 / >9 m 钳制
  for (const d of [2, 5, 9]) {
    const h = bubbleWorldHeightAt(d, view)
    const px = (h * view.viewportHeightPx) / (2 * d * Math.tan(view.fovRad / 2))
    assert.ok(Math.abs(px - BUBBLE_SCREEN_PX) < 1e-6, `at ${d} m bubble is ${px}px`)
  }
  assert.equal(bubbleWorldHeightAt(1, view), bubbleWorldHeightAt(2, view))
  assert.equal(bubbleWorldHeightAt(12, view), bubbleWorldHeightAt(9, view))

  // 淡出：14.5 m 约半透明，17 m 不显示
  const one = [{ entityKey: 'far', badge: badge('far') }]
  anchors.set('far', new THREE.Vector3(0, 1.6, -14.5))
  t += 1
  layer.update(one, anchors, t, cam, view)
  layer.update(one, anchors, t + 1, cam, view)
  const far = layer.getVisible().find(v => v.entityKey === 'far')
  assert.ok(far && far.opacity > 0.4 && far.opacity < 0.6, `14.5 m opacity ${far?.opacity}`)
  anchors.set('far', new THREE.Vector3(0, 1.6, -17))
  assert.equal(layer.update(one, anchors, t + 2, cam, view), 0)

  layer.dispose()
  assert.equal(layer.cache.size, 0)
})

// ---------------------------------------------------------------------------
// 3. 渲染器：密度上限 / 0 光源 / draw call / 朝向探针 / 王城坐标零遮挡 / 员工模式 / 释放
// ---------------------------------------------------------------------------

test('密度：高峰并发顾客 <= 8、排队 <= 4、NPC 总数 <= 13（maxNpcs 超限亦被钳制）、0 光源、draw call <= 160', () => {
  const scene = new THREE.Scene()
  const sim = peakSim('npc-density-cap')
  const renderer = createDrinksNpcRenderer({
    scene,
    sim,
    maxNpcs: 48,
    maxVisibleBadges: 12,
    bubbleCanvasFactory: fakeCanvasFactory(),
  })
  const cam = new THREE.Vector3(3, 4, 9)
  let peakCustomers = 0
  let peakVisible = 0
  let peakBubbles = 0
  for (let i = 0; i < 2400; i++) {
    sim.step(0.1)
    renderer.step(0.1, cam)
    const snap = sim.getSnapshot()
    const m = renderer.getMetrics()
    assert.ok(snap.customers.length <= 8, `tick ${i}: ${snap.customers.length} customers > 8`)
    assert.ok(snap.metrics.queueLength <= MAX_DOORWAY_QUEUE, `tick ${i}: queue ${snap.metrics.queueLength} > 4`)
    assert.ok(m.visibleCount <= DRINKS_NPC_MAX_TOTAL, `tick ${i}: ${m.visibleCount} NPCs > 13`)
    assert.ok(m.visibleBadgeCount <= 4, `tick ${i}: ${m.visibleBadgeCount} bubbles > 4`)
    assert.ok(m.drawCallsEstimate <= DRINKS_NPC_DRAW_CALL_BUDGET, `tick ${i}: draw calls ${m.drawCallsEstimate}`)
    assert.ok(m.bubbleTextureCount <= 24)
    for (const b of renderer.getVisibleBubbles()) {
      assert.ok(charLen(b.text) <= 8 && !/[!！]/.test(b.text), `bad bubble '${b.text}'`)
    }
    if (i % 200 === 0) assert.equal(m.drawCallsEstimate, countDrawCalls(renderer.group), `tick ${i}: estimate drift`)
    peakCustomers = Math.max(peakCustomers, snap.customers.length)
    peakVisible = Math.max(peakVisible, m.visibleCount)
    peakBubbles = Math.max(peakBubbles, m.visibleBadgeCount)
  }
  assert.ok(peakCustomers >= 5, `peak should be busy, got ${peakCustomers}`)
  assert.ok(peakVisible >= 10 && peakVisible <= 13, `peak NPCs ${peakVisible}`)
  assert.ok(peakBubbles >= 1, 'peak should show at least one bubble')
  assert.ok(renderer.group.getObjectByName('drinks-npc-actors').children.length <= 13)
  assert.equal(countLights(renderer.group), 0)
  let shadowCasters = 0
  renderer.group.traverse(o => {
    if (o.isMesh && o.castShadow) shadowCasters++
  })
  assert.equal(shadowCasters, 0, 'NPC layer must not cast shadows')

  // Node 下无模板：全部占位、状态 disabled，指标字段齐全
  const m = renderer.getMetrics()
  assert.equal(m.figurePoolStatus, 'disabled')
  assert.equal(m.figureReadyCount, 0)
  assert.equal(m.fallbackCount, m.visibleCount)
  assert.equal(m.drawCallLayers, m.drawCallsEstimate)
  for (const k of ['activeTotal', 'clerksCount', 'customersCount', 'holdingCupCount', 'seatedCount', 'dirtySeatsCount', 'lastUpdateMs', 'peakTotal']) {
    assert.equal(typeof m[k], 'number', `metric ${k} missing`)
  }
  renderer.dispose()
})

test('朝向探针：两肩连线叉乘推导的正前向与 sim yaw 点积 >= 0.97（含旋转站点 worldYaw）', () => {
  const site = DRINKS_SITE_CANDIDATES.wangcheng_mall
  for (const worldYaw of [0, site.worldYaw]) {
    const scene = new THREE.Scene()
    const sim = peakSim(`npc-facing-${worldYaw.toFixed(3)}`)
    const renderer = createDrinksNpcRenderer({ scene, sim, worldOrigin: [12, 0, -7], worldYaw })
    let samples = 0
    for (let i = 0; i < 900; i++) {
      sim.step(0.1)
      renderer.step(0.1)
      if (i % 30 !== 0) continue
      renderer.step(0) // 去掉平滑滞后，检查外层节点与 sim yaw 严格一致
      for (const p of renderer.getFacingProbes()) {
        assert.ok(p.dot >= 0.97, `${p.id} facing dot ${p.dot.toFixed(4)} < 0.97 (yaw ${p.simYaw.toFixed(3)})`)
        samples++
      }
    }
    assert.ok(samples >= 150, `expected many facing samples, got ${samples}`)
    renderer.dispose()
  }
})

test('王城坐标系下门口通道与盲道零遮挡（NPC 节点 + 桌面脏杯）', () => {
  const site = DRINKS_SITE_CANDIDATES.wangcheng_mall
  const scene = new THREE.Scene()
  const sim = createDrinksSim({ seed: 'npc-wangcheng-clearance', anchors: DRINKS_SHOP_ANCHORS, now: 0, hourOf: () => 19.5 })
  const layout = sim.getLayout()
  const renderer = createDrinksNpcRenderer({
    scene,
    sim,
    worldOrigin: [site.worldX, site.fallbackGroundY, site.worldZ],
    worldYaw: site.worldYaw,
    sampleGroundY: () => site.fallbackGroundY,
  })
  const tableCups = renderer.group.getObjectByName('drinks-npc-table-cups')
  const m4 = new THREE.Matrix4()
  const p = new THREE.Vector3()
  let stationaryChecks = 0
  let cupChecks = 0
  for (let i = 0; i < 2400; i++) {
    sim.step(0.1)
    renderer.step(0.1)
    if (i % 10 !== 0) continue
    renderer.step(0)
    const snap = sim.getSnapshot()
    const byId = new Map(snap.customers.map(c => [c.id, c]))
    for (const probe of renderer.getFacingProbes()) {
      const local = worldToShopLocal(site, probe.x, probe.z)
      assert.equal(isInTactileStripBand(local.z), false, `tick ${i}: ${probe.id} on tactile strip (local z=${local.z.toFixed(2)})`)
      assert.ok(local.z <= DRINKS_TACTILE_STRIP_BAND.safeMaxZ + 1e-6, `tick ${i}: ${probe.id} beyond safeMaxZ`)
      const cu = byId.get(probe.id)
      if (cu && cu.speed === 0 && cu.phase !== 'entering' && cu.phase !== 'leaving') {
        assert.equal(
          isInDoorwayClearance(local.x, local.z, layout.entrance),
          false,
          `tick ${i}: stationary ${probe.id} (${cu.phase}) blocks the doorway at (${local.x.toFixed(2)}, ${local.z.toFixed(2)})`,
        )
        stationaryChecks++
      }
    }
    const cups = renderer.group.getObjectByName('drinks-npc-table-cups') ?? tableCups
    for (let k = 0; k < (cups?.count ?? 0); k++) {
      cups.getMatrixAt(k, m4)
      p.setFromMatrixPosition(m4)
      const local = worldToShopLocal(site, p.x, p.z)
      assert.equal(isInDoorwayClearance(local.x, local.z, layout.entrance, DRINKS_SHOP_ANCHORS.doorClearCorridor), false)
      assert.equal(isInTactileStripBand(local.z), false)
      cupChecks++
    }
  }
  assert.ok(stationaryChecks >= 100, `expected stationary samples, got ${stationaryChecks}`)
  assert.ok(cupChecks >= 0)
  renderer.dispose()
})

test('玩家当员工（setPlayerStaffMode）时渲染器照常驱动且顾客持续出单、不对在岗玩家冒迎客/插队泡', () => {
  const scene = new THREE.Scene()
  const sim = createDrinksSim({ seed: 'npc-staff-mode', anchors: DRINKS_SHOP_ANCHORS, now: 0, hourOf: () => 19.5 })
  const renderer = createDrinksNpcRenderer({ scene, sim, bubbleCanvasFactory: fakeCanvasFactory() })
  sim.setPlayerStaffMode(true)
  const st = DRINKS_SHOP_ANCHORS.cashiers[0].clerkPos
  const cam = new THREE.Vector3(st.x, 1.6, st.z + 3)
  for (let i = 0; i < 3000; i++) {
    sim.setPlayerPresence({ active: true, x: st.x, z: st.z, yaw: st.yaw, onDuty: true })
    sim.step(0.1)
    renderer.step(0.1, cam)
    for (const b of renderer.getVisibleBubbles()) {
      assert.ok(!['欢迎光临', '里边请', '请按序排队', '队尾在后面'].includes(b.text), `staff got customer bubble '${b.text}'`)
    }
    assert.ok(renderer.getMetrics().visibleCount <= 13)
  }
  const snap = sim.getSnapshot()
  assert.ok(snap.metrics.totalOrdersCreated >= 10, `orders created ${snap.metrics.totalOrdersCreated}`)
  assert.ok(snap.metrics.ordersCompleted >= 8, `orders completed ${snap.metrics.ordersCompleted}`)
  assert.ok(renderer.getMetrics().customersCount > 0)
  renderer.dispose()
})

test('模板加载失败 / Node 环境回落占位：不阻塞、不抛错，占位也可获取与释放', async () => {
  const warn = console.warn
  console.warn = () => {}
  try {
    const pool = new DrinksFigurePool({
      skin: DEFAULT_DRINKS_NPC_SKIN,
      figures: true,
      loader: () => Promise.reject(new Error('no webgl in node')),
    })
    assert.equal(await pool.load(), false)
    assert.equal(pool.status, 'failed')
    const fig = pool.acquire('rider', 3)
    assert.equal(fig.isFigure, false)
    assert.ok(fig.baseDrawCalls >= 1)
    pool.release(fig)
    pool.dispose()
    assert.equal(pool.status, 'disabled')
  } finally {
    console.warn = warn
  }

  const scene = new THREE.Scene()
  const sim = peakSim('npc-fallback')
  const renderer = createDrinksNpcRenderer({ scene, sim, figures: 'auto' })
  assert.equal(await renderer.whenFiguresReady(), false)
  sim.fastForward(120)
  renderer.step(1 / 60)
  assert.ok(renderer.getMetrics().fallbackCount > 0)
  renderer.dispose()
})

test('释放干净：节点脱离、共享几何/材质/气泡贴图全部 dispose，二次 dispose 与 dispose 后 step 无副作用', () => {
  const scene = new THREE.Scene()
  const sim = peakSim('npc-dispose')
  const renderer = createDrinksNpcRenderer({ scene, sim, bubbleCanvasFactory: fakeCanvasFactory() })
  const cam = new THREE.Vector3(2, 4, 8)
  for (let i = 0; i < 1200; i++) {
    sim.step(0.1)
    renderer.step(0.1, cam)
  }
  renderer.setSkin({ clerkApronColor: '#2563eb', greetingLine: '换肤招呼' })
  renderer.step(1 / 60, cam)

  const resources = new Set()
  renderer.group.traverse(obj => {
    // Sprite 用 three 模块级共享几何，不属于 NPC 层
    if (obj.geometry && !obj.isSprite) resources.add(obj.geometry)
    const mats = Array.isArray(obj.material) ? obj.material : obj.material ? [obj.material] : []
    for (const mat of mats) {
      resources.add(mat)
      if (mat.map) resources.add(mat.map)
    }
  })
  assert.ok(resources.size > 0)
  const disposed = new Set()
  for (const r of resources) r.addEventListener('dispose', () => disposed.add(r))

  assert.equal(renderer.group.parent, scene)
  renderer.dispose()
  assert.equal(renderer.group.parent, null)
  assert.equal(renderer.group.getObjectByName('drinks-npc-actors').children.length, 0)
  const leaked = [...resources].filter(r => !disposed.has(r))
  assert.equal(leaked.length, 0, `undisposed: ${leaked.map(r => r.type ?? r.name).join(', ')}`)
  const m = renderer.getMetrics()
  assert.equal(m.visibleCount, 0)
  assert.equal(m.bubbleTextureCount, 0)
  renderer.dispose()
  renderer.step(0.1, cam)
  assert.equal(renderer.getMetrics().visibleCount, 0)
  assert.equal(countLights(scene), 0)
})
