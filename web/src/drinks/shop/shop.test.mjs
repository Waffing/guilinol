import { deepEqual as looseDeepEqual } from 'node:assert'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import * as THREE from 'three'
import { createDefaultDrinksLayout } from '../sim/menu.ts'
import * as anchorsModule from './anchors.ts'
import * as meshModule from './mesh.ts'
import {
  DRINKS_BAR_STATION_CONTRACT,
  DRINKS_BAR_STATION_IDS,
  DRINKS_CANDIDATE_IDS,
  DRINKS_CUP_SLOT_SIZE,
  DRINKS_EMISSIVE_TIERS,
  DRINKS_FASCIA_ATLAS_SIZE,
  DRINKS_SHOP_ANCHORS,
  DRINKS_SHOP_BRAND,
  DRINKS_SHOP_CANDIDATES,
  DRINKS_SHOP_INTERIOR,
  DRINKS_SHOP_WORK_ZONES,
  DRINKS_SHOP_WORK_ZONE_INPUT_KEYS,
  DRINKS_SCULPT_SHADING_KEY,
  aimDrinksSculptKey,
  buildDrinksShopMesh,
  packDrinksAtlas,
  validateAllDrinksBlueprints,
} from './index.ts'

const EPS = 1e-6
const near = (a, b, tol = 1e-3) => Math.abs(a - b) <= tol
const overlap1 = (a0, a1, b0, b1) => Math.min(a1, b1) - Math.max(a0, b0) > EPS
const overlap2 = (a, b) => overlap1(a.minX, a.maxX, b.minX, b.maxX) && overlap1(a.minZ, a.maxZ, b.minZ, b.maxZ)
const overlap3 = (a, b) => overlap2(a, b) && overlap1(a.minY, a.maxY, b.minY, b.maxY)
const inside2 = (x, z, b) => x >= b.minX && x <= b.maxX && z >= b.minZ && z <= b.maxZ

/** 统计落入给定体积内的网格顶点数（合批网格矩阵为单位阵，仍按 matrixWorld 严格变换）。 */
function countVerticesInside(root, vol) {
  root.updateMatrixWorld(true)
  const v = new THREE.Vector3()
  let count = 0
  root.traverse(o => {
    if (!o.isMesh) return
    const pos = o.geometry.getAttribute('position')
    for (let i = 0; i < pos.count; i++) {
      v.fromBufferAttribute(pos, i).applyMatrix4(o.matrixWorld)
      if (v.x > vol.minX && v.x < vol.maxX && v.y > vol.minY && v.y < vol.maxY && v.z > vol.minZ && v.z < vol.maxZ) count++
    }
  })
  return count
}

const isHeroSign = o => o.name.endsWith('.hero-sign')

/** 门店本体包围盒（排除雨棚顶转角大头招牌子组，招牌另有专项净空断言）。 */
function shopBodyBox(group) {
  group.updateMatrixWorld(true)
  const box = new THREE.Box3()
  for (const child of group.children) if (!isHeroSign(child)) box.expandByObject(child)
  return box
}

test('双候选蓝图每条尺寸均含有效「实拍可见」「推算」「无资料」标签与来源且数值对齐 layout', () => {
  const reports = validateAllDrinksBlueprints()
  const layout = createDefaultDrinksLayout()

  for (const id of DRINKS_CANDIDATE_IDS) {
    const report = reports[id]
    const bp = DRINKS_SHOP_CANDIDATES[id]
    assert.equal(report.valid, true, `${id} blueprint errors: ${report.errors.join(', ')}`)
    assert.ok(report.count >= 25, `${id} expected >= 25 blueprint entries, got ${report.count}`)
    assert.ok(report.countsByTag['实拍可见'] >= 4, `${id} missing 实拍可见 entries`)
    assert.ok(report.countsByTag['推算'] >= 5, `${id} missing 推算 entries`)
    assert.ok(report.countsByTag['无资料'] >= 15, `${id} missing honest 无资料 entries`)

    assert.equal(bp.map.shop_width.valueM, layout.width)
    assert.equal(bp.map.total_depth.valueM, layout.depth)
  }

  assert.equal(DRINKS_SHOP_CANDIDATES.poi_zhengyang208.map.facade_podium_storeys.valueM, 1)
  assert.equal(DRINKS_SHOP_CANDIDATES.wangcheng_mall.map.facade_podium_storeys.valueM, 1)
  // IDOK-314 实测偏差修正条目
  const wang = DRINKS_SHOP_CANDIDATES.wangcheng_mall.map
  assert.equal(wang.east_stone_seam_width.valueM, 0.18)
  assert.equal(wang.counter_soffit_bottom.valueM, 2.88)
  assert.equal(wang.menu_screen_bottom.valueM, 2.4)
  assert.equal(wang.mascot_statue_crown_height.valueM, DRINKS_SHOP_BRAND.mascot.statueCrownTopM)
  assert.equal(wang.station_cup_slot_width.valueM, DRINKS_CUP_SLOT_SIZE.widthM)
  assert.equal(wang.front_counter_height.valueM, DRINKS_BAR_STATION_CONTRACT.frontCounterHeightM)
  assert.equal(wang.prep_bar_height.valueM, DRINKS_BAR_STATION_CONTRACT.prepBarHeightM)
})

test('双候选点位几何结构对齐营业工位/座位/门洞/候餐点，零灯光、嵌入式 1F 零外扩且合批 ≤30 draw calls', t => {
  for (const candidate of DRINKS_CANDIDATE_IDS) {
    const built = buildDrinksShopMesh({ candidate })
    const metrics = built.getMetrics()
    t.diagnostic(`${candidate}: meshes(drawCalls)=${metrics.meshes} triangles=${metrics.triangles} colliders=${metrics.colliderCount}`)

    assert.equal(metrics.candidate, candidate)
    assert.equal(metrics.lights, 0, `${candidate} must contain zero THREE.Light nodes`)
    let lightNodes = 0
    built.group.traverse(o => {
      if (o.isLight) lightNodes++
    })
    assert.equal(lightNodes, 0)
    // IDOK-314 旗舰精修预算 + IDOK-732 转角大头招牌；IDOK-732 返工：半身雕塑（宽包子头 / 波浪冠 / 披风 / 双臂 / 甜筒权杖）+ 立像精修 → ≤ 24000 三角面
    assert.ok(metrics.triangles > 300 && metrics.triangles <= 24000, `${candidate} polycount ${metrics.triangles}`)
    assert.ok(metrics.meshes <= 30, `${candidate} expected batched draw meshes <= 30, got ${metrics.meshes}`)
    assert.equal(metrics.drawCalls, metrics.meshes)
    assert.equal(metrics.blueprintValid, true)
    assert.ok(built.doorway.widthM >= 2.4, `${candidate} doorway width must be >= 2.4m, got ${built.doorway.widthM}`)
    assert.equal(built.doorway.widthM, 2.8)
    assert.equal(built.workZones, DRINKS_SHOP_WORK_ZONES)
    assert.equal(built.barStationContract, DRINKS_BAR_STATION_CONTRACT)

    const layout = built.layout
    const box = shopBodyBox(built.group)
    assert.equal(built.group.children.some(isHeroSign), candidate === 'wangcheng_mall', `${candidate} hero sign presence`)
    assert.ok(box.max.x - box.min.x >= layout.width, `${candidate} width must contain layout`)
    if (candidate === 'wangcheng_mall') {
      assert.ok(box.max.y >= 3.4 && box.max.y <= 3.95, `${candidate} expected embedded 1F height 3.4..3.95m, got ${box.max.y}`)
      // 严禁复现旧 2F-6F 假商厦、东侧抢占邻居与西侧 8 格弧翼外扩
      assert.ok(box.min.x >= -6.0, `${candidate} east seam exceeded recess: minX=${box.min.x}`)
      assert.ok(box.max.x <= 6.0, `${candidate} west wing protruded past curb: maxX=${box.max.x}`)
      assert.ok(box.max.z <= 4.0, `${candidate} front footprint exceeded landing steps: maxZ=${box.max.z}`)
    } else {
      assert.ok(box.max.y >= 4.4 && box.max.y <= 5.5, `${candidate} expected 1F pavilion 4.4..5.5m, got ${box.max.y}`)
    }

    const insideCollider = (x, z) =>
      built.colliders.find(c => x >= c.minX && x <= c.maxX && z >= c.minZ && z <= c.maxZ)

    assert.equal(insideCollider(layout.entrance.x, layout.entrance.z), undefined, `${candidate} entrance blocked`)
    // 验证从西入口到正门走廊不撞到门前立像
    for (let k = 0; k <= 10; k++) {
      const s = k / 10
      const px = layout.approachLeft.x + (layout.entrance.x - layout.approachLeft.x) * s
      const pz = layout.approachLeft.z + (layout.entrance.z - layout.approachLeft.z) * s
      assert.equal(insideCollider(px, pz), undefined, `${candidate} approach path(${px.toFixed(2)},${pz.toFixed(2)}) blocked`)
    }
    for (const c of layout.cashiers) {
      assert.equal(insideCollider(c.customerPos.x, c.customerPos.z), undefined, `${candidate} ${c.id} customer blocked`)
      assert.equal(insideCollider(c.clerkPos.x, c.clerkPos.z), undefined, `${candidate} ${c.id} clerk blocked`)
    }
    for (const p of layout.prepStations) {
      assert.equal(insideCollider(p.x, p.z), undefined, `${candidate} ${p.id} prep blocked`)
    }
    for (const w of layout.waitingSpots) {
      assert.equal(insideCollider(w.x, w.z), undefined, `${candidate} wait(${w.x},${w.z}) blocked`)
    }
    for (const s of layout.seats) {
      assert.equal(insideCollider(s.x, s.z), undefined, `${candidate} ${s.id} seat blocked`)
    }
    assert.equal(insideCollider(layout.pickupClerkPos.x, layout.pickupClerkPos.z), undefined, `${candidate} pickup clerk blocked`)
    assert.equal(insideCollider(layout.storagePos.x, layout.storagePos.z), undefined, `${candidate} storage blocked`)
    for (const station of built.barStationContract.stations) {
      const sp = station.staffPos
      assert.equal(insideCollider(sp.x, sp.z), undefined, `${candidate} ${station.id} staff spot blocked`)
    }
    assert.equal(
      built.colliders.some(c => /guard|sneeze|glass-shield/i.test(c.label)),
      false,
      `${candidate} 取餐口不得再有玻璃挡板`,
    )

    // cutaway：上层（天花/门头/吊楣）整体收起，再展开
    const upper = built.group.children.find(o => o.name.endsWith('upper-cutaway'))
    assert.ok(upper, `${candidate} missing upper cutaway group`)
    built.setCutaway(true)
    assert.equal(upper.visible, false)
    built.setCutaway(false)
    assert.equal(upper.visible, true)
    built.setNight(1)
    built.step(0.016, 1, 0.5)
    built.dispose()
  }
})

test('wangcheng_mall 外立面严格遵守 maxFacadeHeightM 雨棚封顶约束（门头去浮雕，大头招牌独立坐落雨棚顶）', () => {
  const capped = buildDrinksShopMesh({ candidate: 'wangcheng_mall', maxFacadeHeightM: 3.55 })
  const box = shopBodyBox(capped.group)
  assert.ok(capped.facadeTopY <= 3.55 + 1e-6)
  assert.ok(box.max.y <= 3.58, `facade top ${box.max.y} exceeded canopy cap 3.55`)
  assert.ok(box.min.x >= -6.0 && box.max.x <= 6.0 && box.max.z <= 4.0, 'capped facade must not expand outward')
  assert.equal(capped.facadeSpec.reliefHead, null, 'north fascia relief head is replaced by the corner hero sign')
  assert.ok(capped.facadeSpec.heroMascotSign, 'wangcheng must carry the corner hero sign')
  capped.dispose()

  const full = buildDrinksShopMesh({ candidate: 'wangcheng_mall' })
  const spec = full.facadeSpec
  assert.equal(spec.reliefHead, null)
  assert.ok(spec.fasciaBottomY >= full.doorway.heightM, 'fascia must sit above the 2.75m door head')
  assert.equal(spec.eastSeamWidthM, 0.18)
  // 檐底改为 ≈0.85m 间距嵌入式筒灯（北 + 西两排）
  assert.ok(spec.downlightCount >= 20, `canopy soffit downlights too sparse: ${spec.downlightCount}`)
  assert.ok(spec.downlightPitchM >= 0.75 && spec.downlightPitchM <= 0.95, `downlight pitch ${spec.downlightPitchM}`)
  assert.equal(spec.soffitBottomY, 2.88)
  assert.equal(spec.menuScreenBottomY, 2.4)
  // 室内东窗站姿立像：冠顶 2.12m、完全在室内且鼻尖距北玻璃 ≥ 4cm
  const statue = spec.mascotStatue
  assert.ok(near(statue.crownTopY, DRINKS_SHOP_BRAND.mascot.statueCrownTopM, 0.005), `statue crown ${statue.crownTopY}`)
  // 落地权杖旋顶齐平或略高于冠顶（≤ 10cm）
  assert.ok(statue.bounds.maxY >= statue.crownTopY - 1e-6 && statue.bounds.maxY <= statue.crownTopY + 0.1, `statue top ${statue.bounds.maxY}`)
  assert.ok(near(statue.bounds.minY, 0, 1e-3), 'statue pedestal must stand on finished floor (no floating)')
  assert.ok(statue.bounds.minX >= DRINKS_SHOP_INTERIOR.minX + 0.11, `statue clips east wall: ${statue.bounds.minX}`)
  assert.ok(statue.bounds.maxZ <= DRINKS_SHOP_INTERIOR.maxZ - 0.04, `statue clips north glass: ${statue.bounds.maxZ}`)
  for (const s of full.layout.seats) {
    assert.equal(inside2(s.x, s.z, statue.bounds), false, `statue overlaps ${s.id}`)
  }
  full.dispose()
})

test('IDOK-732 西北转角雨棚顶 3D 大头招牌：坐实雨棚、不穿檐底 / 2F / 檐口，尺度与 45° 朝向达标', () => {
  const zy = buildDrinksShopMesh({ candidate: 'poi_zhengyang208' })
  assert.equal(zy.facadeSpec.heroMascotSign, null)
  zy.seatHeroSign(4.3)
  zy.dispose()

  const built = buildDrinksShopMesh({ candidate: 'wangcheng_mall' })
  const hero = built.facadeSpec.heroMascotSign
  assert.ok(hero, 'wangcheng hero sign spec missing')
  assert.ok(Object.isFrozen(hero))
  const C = hero.hostCorner
  const E = hero.canopyEdge
  const heroGroup = built.group.children.find(isHeroSign)
  assert.ok(heroGroup, 'hero sign must live in its own group (outside the cutaway group)')

  // 坐实：底座沉入雨棚顶 6–8cm（缺省 y≈4.18），最低顶点即底座，远离 3.70 檐底
  assert.equal(hero.hostCanopyTopY, meshModule.DRINKS_HOST_CANOPY_TOP_Y)
  const sink = hero.hostCanopyTopY - hero.bottomY
  assert.ok(sink >= 0.06 - EPS && sink <= 0.08 + EPS, `seat sink ${sink}`)
  assert.ok(near(hero.bottomY, 4.18, 0.005), `seat y ${hero.bottomY}`)
  assert.ok(near(hero.bounds.minY, hero.bottomY, 1e-6), `lowest vertex ${hero.bounds.minY} must be the seat ${hero.bottomY}`)
  assert.ok(near(hero.hostCanopyUndersideY, hero.hostCanopyTopY - meshModule.DRINKS_HOST_CANOPY_SLAB_M, 1e-9))
  // 地形 ±6cm：静态仍沉入雨棚且不触檐底；运行期 seatHeroSign 恒沉入 8cm
  for (const dTop of [-0.06, 0.06]) {
    const top = hero.hostCanopyTopY + dTop
    assert.ok(hero.bottomY < top - 0.015 && hero.bottomY > top - meshModule.DRINKS_HOST_CANOPY_SLAB_M + 0.3, `static seat at dTop=${dTop}`)
    built.seatHeroSign(top)
    assert.ok(near(top - (hero.bottomY + heroGroup.position.y), meshModule.DRINKS_HERO_SIGN_SEAT_DEPTH_M, 1e-9), `reseat dTop=${dTop}`)
  }
  built.seatHeroSign(Number.NaN)
  built.seatHeroSign(hero.hostCanopyTopY)
  assert.ok(near(heroGroup.position.y, 0, 1e-9))

  // 尺度（IDOK-732 精修：宽半身 + 近竖直落地甜筒权杖）：总高 2.9–3.48m、最高点（权杖旋顶）7.10–7.65m
  // （低于 2F 檐口 8.00 − 0.35 与弧形招牌 9.18）
  assert.ok(hero.heightM >= 2.9 && hero.heightM <= 3.48, `hero height ${hero.heightM}`)
  assert.ok(hero.topY >= 7.1 && hero.topY <= 7.65, `hero top ${hero.topY}`)
  assert.ok(near(hero.bounds.maxY, hero.topY, 1e-6))
  assert.ok(hero.topY <= hero.hostCorniceY - 0.35 && hero.topY < 9.18, `hero pierces cornice: ${hero.topY}`)
  assert.ok(near(hero.hostCorniceY, 8.0, 0.001))
  // 宽包子头：头宽 1.80–2.05m（= 品牌值），W:H ≈ 1.15、D:H 0.85–0.95；冠顶 = 头部最高点，权杖旋顶高出冠顶珠 10%–15%H 为全招牌最高点
  assert.ok(hero.headWidthM >= 1.8 && hero.headWidthM <= 2.05, `head width ${hero.headWidthM}`)
  assert.ok(near(hero.headWidthM, DRINKS_SHOP_BRAND.mascot.heroSign.headWidthM, 0.01))
  const wh = hero.headWidthM / hero.headHeightM
  const dh = hero.headDepthM / hero.headHeightM
  assert.ok(wh >= 1.1 && wh <= 1.2, `head W:H ${wh}`)
  assert.ok(dh >= 0.85 && dh <= 0.95, `head D:H ${dh}`)
  const headSpan = hero.head.maxY - hero.head.minY
  assert.ok(headSpan >= 1.12 * hero.headHeightM && headSpan <= 1.26 * hero.headHeightM, `head + crown span ${headSpan}`)
  assert.ok(near(hero.crownTopY, hero.head.maxY, 1e-9) && near(hero.scepterTopY, hero.topY, 1e-6), 'scepter swirl is the summit')
  const crownRise = (hero.crownTopY - hero.headCenterY) / hero.headHeightM
  assert.ok(crownRise >= 0.6 && crownRise <= 0.8, `crown rise ${crownRise}`)
  const scepterOver = (hero.scepterTopY - hero.crownTopY) / hero.headHeightM
  assert.ok(scepterOver >= 0.1 && scepterOver <= 0.15, `scepter swirl over crown ${scepterOver}`)
  assert.ok(hero.scepter.maxY - hero.scepter.minY >= 1.0, 'giant waffle-cone scepter')
  // 45° 朝向西北转角：头心落在转角对角线上，冠顶破出背板上沿（出框）
  assert.ok(near(hero.yaw, Math.PI / 4, 1e-9))
  assert.ok(near(hero.x - C.x, hero.z - C.z, 1e-9) && hero.x > C.x, 'head centre must sit on the corner diagonal')
  const bb = hero.backboard
  assert.ok(near(bb.minY, hero.bottomY, 1e-9) && bb.maxY - bb.minY >= 2.0, `backboard span ${bb.minY}..${bb.maxY}`)
  assert.ok(hero.crownTopY > bb.maxY + 0.3, `crown ${hero.crownTopY} must break out above the backboard ${bb.maxY}`)
  assert.ok(near(bb.gapM, 0.005, 1e-9) && bb.thicknessM >= 0.04 && bb.wingLengthM >= 0.98 && bb.wingLengthM <= 1.12, 'corner backboard wings')
  assert.ok(hero.sculptureOffsetM > 0, 'sculpture stands proud of the backboard')
  assert.ok(hero.snowflakeCount >= 2 && hero.snowflakeCount <= 3, `snowflakes ${hero.snowflakeCount}`)

  // L 形红裙台：内沿贴 2F 立面、外沿收进雨棚外沿、两臂与背板两翼等长；半身下沿坐入裙台（零悬空）
  const p = hero.plinth
  assert.ok(near(p.minY, hero.bottomY, 1e-6))
  assert.ok(p.maxX <= E.x - 0.05 && p.maxZ <= E.z - 0.05, `plinth outer edge ${p.maxX},${p.maxZ} past canopy edge`)
  assert.ok(near(p.minX, C.x - bb.wingLengthM, 0.01) && near(p.minZ, C.z - bb.wingLengthM, 0.01), 'skirt arms hug both 2F faces')
  const sc = hero.sculpture
  assert.ok(sc.minY < p.maxY && sc.minY > p.maxY - 0.12, `bust base ${sc.minY} vs skirt top ${p.maxY}`)
  assert.ok(sc.maxY >= hero.head.maxY - 1e-9 && sc.minY <= hero.scepter.minY, 'sculpture bounds cover head + scepter')
  // 权杖金杆直通落地：杆底金圆座坐在裙台顶面（沉入 ≤ 3cm，零悬空）
  assert.ok(hero.scepter.minY < p.maxY && hero.scepter.minY > p.maxY - 0.03, `scepter foot ${hero.scepter.minY} vs skirt top ${p.maxY}`)

  // 零穿模 2F：所有顶点不得进入楼体象限 x < C.x 且 z < C.z
  const quadrant = { minX: -100, maxX: C.x, minY: -100, maxY: 100, minZ: -100, maxZ: C.z }
  assert.equal(countVerticesInside(heroGroup, quadrant), 0, 'hero sign intrudes the 2F corner')
  // 零缝：红背板两翼后表面紧贴北、西立面（5mm 防闪烁）
  let westTouch = 0
  let northTouch = 0
  const v = new THREE.Vector3()
  heroGroup.traverse(o => {
    if (!o.isMesh) return
    const pos = o.geometry.getAttribute('position')
    for (let i = 0; i < pos.count; i++) {
      v.fromBufferAttribute(pos, i)
      if (v.y > hero.hostCanopyTopY + 0.5 && Math.abs(v.x - C.x) <= 0.006 && v.z < C.z - 0.2) westTouch++
      if (v.y > hero.hostCanopyTopY + 0.5 && Math.abs(v.z - C.z) <= 0.006 && v.x < C.x - 0.2) northTouch++
    }
  })
  assert.ok(westTouch > 0 && northTouch > 0, `backboard wings must sit flush on both 2F faces (${westTouch}/${northTouch})`)

  // 独立材质三档（雕塑 / 红背板裙台 / 白 LED + 雪花）、恰 3 次绘制、零灯光
  const pack = built.materials
  const heroMats = new Set([pack.heroHeadMat, pack.heroBackboardMat, pack.heroRingMat])
  let heroMeshes = 0
  heroGroup.traverse(o => {
    assert.equal(Boolean(o.isLight), false)
    if (!o.isMesh) return
    heroMeshes++
    assert.ok(heroMats.has(o.material), `unexpected hero material ${o.material.name}`)
  })
  assert.equal(heroMeshes, 3, `hero draw calls ${heroMeshes}`)
  assert.ok(pack.emissiveTiers.heroHead.includes(pack.heroHeadMat))
  assert.ok(pack.emissiveTiers.heroBackboard.includes(pack.heroBackboardMat))
  assert.ok(pack.emissiveTiers.heroRing.includes(pack.heroRingMat))
  built.dispose()

  // 构建期可直接传入宿主雨棚顶面
  const custom = buildDrinksShopMesh({ candidate: 'wangcheng_mall', hostCanopyTopY: 4.206 })
  assert.ok(near(custom.facadeSpec.heroMascotSign.bottomY, 4.126, 1e-9))
  custom.dispose()
})

test('IDOK-732 返工：零灯光「泛光雕塑」定向明暗（立像 / 大头共用着色补丁，主光朝雕塑正面偏上）', () => {
  const built = buildDrinksShopMesh({ candidate: 'wangcheng_mall' })
  const m = built.materials
  for (const mat of [m.heroHeadMat, m.statueMat]) {
    assert.equal(mat.isMeshPhysicalMaterial, true)
    assert.equal(mat.customProgramCacheKey(), DRINKS_SCULPT_SHADING_KEY)
    assert.ok(mat.clearcoat >= 0.8, 'glossy fibreglass clearcoat')
    assert.equal(mat.side, THREE.DoubleSide)
    const key = mat.userData.sculptKey.value
    assert.ok(near(key.length(), 1, 1e-9) && key.y > 0.3, `key light ${key.x},${key.y},${key.z}`)
    const shader = {
      uniforms: {},
      vertexShader: '#include <common>\nvoid main() {\n#include <begin_vertex>\n}',
      fragmentShader: '#include <common>\nvoid main() {\n#include <emissivemap_fragment>\n}',
    }
    mat.onBeforeCompile(shader, undefined)
    assert.equal(shader.uniforms.uSculptKey.value, key)
    assert.ok(shader.vertexShader.includes('vSculptN = objectNormal'))
    assert.ok(shader.fragmentShader.includes('uniform vec3 uSculptKey') && shader.fragmentShader.includes('totalEmissiveRadiance *='))
  }
  // 转角大头主光：朝雕塑正面（对角线外侧 +X+Z）偏上
  const hk = m.heroHeadMat.userData.sculptKey.value
  assert.ok(hk.x > 0.3 && hk.z > 0.3 && hk.y > 0.3, `hero key ${hk.x},${hk.y},${hk.z}`)
  assert.equal(aimDrinksSculptKey(m.solidMat, 1, 0, 0), false, 'non-sculpt materials are untouched')
  assert.equal(aimDrinksSculptKey(m.statueMat, 0, 0, 0), true)
  assert.ok(near(m.statueMat.userData.sculptKey.value.y, 1, 1e-9), 'degenerate aim falls back to straight up')
  built.dispose()
})

test('二轮 QA P1：浅银背板 / 檐底凸面筒灯平视可见 / 西南端红柱露出 + 海报呼吸缝', () => {
  const built = buildDrinksShopMesh({ candidate: 'wangcheng_mall' })
  const spec = built.facadeSpec
  const I = DRINKS_SHOP_INTERIOR
  const westFasciaFrontX = I.maxX + 0.26

  // ① 菜单屏 / 叫号屏后场背板：浅冷银铝板（无 envMap 背光面不发黑）
  const panel = built.materials.swatches.metalPanel
  const rgb = Number.parseInt(panel.hex.replace('#', ''), 16)
  for (const ch of [(rgb >> 16) & 255, (rgb >> 8) & 255, rgb & 255]) assert.ok(ch >= 0xb0, `metalPanel too dark: ${panel.hex}`)
  assert.ok(panel.metalness <= 0.2, `metalPanel metalness ${panel.metalness} renders black without envMap`)
  assert.ok(panel.glow >= 1, 'metalPanel must not dim at night')

  // ② 23 盏凸面筒灯：灯珠底面高于 2.75m 门头；北排距门头前沿 12cm、西排距西前沿 8cm
  assert.ok(DRINKS_EMISSIVE_TIERS.lamp.night >= 2.3, 'soffit lamps must read clearly at night')
  assert.equal(spec.downlightCount, 23)
  assert.equal(spec.downlightCenters.length, 23)
  assert.ok(near(spec.downlightBottomY, spec.fasciaBottomY - 0.025 - 0.018, 1e-6), `lamp bead bottom ${spec.downlightBottomY}`)
  assert.ok(spec.downlightBottomY > built.doorway.heightM, 'lamp beads must stay above the door head')
  const north = spec.downlightCenters.filter(c => c.z > I.maxZ)
  const west = spec.downlightCenters.filter(c => c.z <= I.maxZ)
  assert.equal(north.length, 14)
  assert.equal(west.length, 9)
  for (const c of north) assert.ok(near(spec.fasciaFrontZ - c.z, 0.12, 1e-6), `north lamp z ${c.z}`)
  for (const c of west) assert.ok(near(westFasciaFrontX - c.x, 0.08, 1e-6), `west lamp x ${c.x}`)
  // 灯圈（r = 0.072）完整落在檐底板内
  for (const c of spec.downlightCenters) {
    assert.ok(c.x + 0.072 <= westFasciaFrontX + EPS && c.z + 0.072 <= spec.fasciaFrontZ + EPS, `lamp ring overhangs soffit at ${c.x},${c.z}`)
  }
  const westZs = west.map(c => c.z).sort((a, b) => b - a)
  for (let i = 1; i < westZs.length; i++) {
    const pitch = westZs[i - 1] - westZs[i]
    assert.ok(pitch >= 0.75 && pitch <= 0.95, `west downlight pitch ${pitch}`)
  }

  // ③ 西南端正红收口立柱：南贴商厦、北侧（商厦灰柱 zBack + 0.20 以北）净露出 ≥ 0.28m，外沿齐西门头盒
  const p = spec.westEndPillar
  assert.ok(p, 'west end pillar spec missing')
  assert.ok(near(p.minZ, I.minZ - 0.02, 1e-6))
  assert.ok(p.maxZ - (I.minZ + 0.2) >= 0.28 - EPS, `west end pillar exposed only ${p.maxZ - (I.minZ + 0.2)}m`)
  assert.ok(near(p.minX, I.maxX, 1e-6) && p.maxX >= westFasciaFrontX - EPS && p.maxX <= 6.0, `west end pillar x ${p.minX}..${p.maxX}`)
  assert.ok(near(p.maxY, spec.fasciaBottomY - 0.025, 1e-6), 'west end pillar must meet the soffit seamlessly')
  for (const c of west) assert.ok(c.z - 0.072 >= p.maxZ + 0.05, `west lamp at z=${c.z} clips the end pillar`)
  assert.ok(
    built.colliders.some(c => c.label === 'facade:west-end-pillar' && c.maxZ >= p.maxZ - EPS && c.maxX >= p.maxX - EPS),
    'west end pillar collider must cover the widened pillar',
  )

  // 海报灯箱：南框距红柱 ≥ 0.12m 呼吸缝，两框不重叠，北框止于西玻璃（z = -0.30）之前
  const frames = spec.westPosterFrames
  assert.equal(frames.length, 2)
  assert.ok(frames[0].minZ - p.maxZ >= 0.12 - EPS, `south poster gap ${frames[0].minZ - p.maxZ}`)
  assert.ok(frames[1].minZ - frames[0].maxZ >= 0.12 - EPS, 'poster frames too tight')
  assert.ok(frames[1].maxZ <= -0.3 - 0.12, `north poster frame reaches west glass: ${frames[1].maxZ}`)
  built.dispose()
})

test('IDOK-314 1:1 品牌要素集中于 brand.ts 单点源（可覆盖切换，正阳点位按皮肤派生）', () => {
  const built = buildDrinksShopMesh({ candidate: 'wangcheng_mall' })
  assert.equal(built.brand, DRINKS_SHOP_BRAND)
  assert.equal(built.materials.brand, DRINKS_SHOP_BRAND)
  assert.equal(built.brand.nameZh, '蜜雪冰城')
  assert.equal(built.brand.nameEn, 'MIXUE')
  assert.equal(built.brand.mascot.nameZh, '雪王')
  assert.equal(built.brand.mascot.crownPoints, 3)
  assert.equal(built.brand.mascot.statueCrownTopM, 2.12)
  assert.ok(Object.isFrozen(DRINKS_SHOP_BRAND) && Object.isFrozen(DRINKS_SHOP_BRAND.colors) && Object.isFrozen(DRINKS_SHOP_BRAND.mascot.colors))
  // 色板取色全部来自 brand.ts
  const sw = built.materials.swatches
  assert.equal(sw.brandRed.hex, DRINKS_SHOP_BRAND.colors.red)
  assert.equal(sw.deepRed.hex, DRINKS_SHOP_BRAND.colors.deepRed)
  assert.equal(sw.alumRed.hex, DRINKS_SHOP_BRAND.colors.frameRed)
  for (const [swatch, key] of [
    ['mascotBody', 'body'],
    ['mascotEye', 'eye'],
    ['mascotSmile', 'eye'],
    ['mascotNose', 'nose'],
    ['mascotTongue', 'tongue'],
    ['mascotCape', 'cape'],
    ['mascotCrown', 'crown'],
    ['mascotCrownGem', 'crownGem'],
    ['waffle', 'waffle'],
    ['waffleDark', 'waffleDark'],
    ['softServe', 'softServe'],
  ]) {
    assert.equal(sw[swatch].hex, DRINKS_SHOP_BRAND.mascot.colors[key], `${swatch} must come from brand.ts`)
  }
  built.dispose()

  const alt = buildDrinksShopMesh({ candidate: 'wangcheng_mall', brand: { nameZh: '测试店', colors: { red: '#123456' } } })
  assert.equal(alt.brand.nameZh, '测试店')
  assert.equal(alt.materials.swatches.brandRed.hex, '#123456')
  assert.equal(alt.brand.mascot.nameZh, DRINKS_SHOP_BRAND.mascot.nameZh)
  alt.dispose()

  const poi = buildDrinksShopMesh({ candidate: 'poi_zhengyang208' })
  assert.notEqual(poi.brand.nameZh, DRINKS_SHOP_BRAND.nameZh)
  assert.notEqual(poi.brand.mascot.nameZh, DRINKS_SHOP_BRAND.mascot.nameZh)
  poi.dispose()
})

test('2.80m 门洞完全净空：门扇 180° 外折平贴、零碰撞体与零几何侵入', () => {
  for (const candidate of DRINKS_CANDIDATE_IDS) {
    const built = buildDrinksShopMesh({ candidate })
    const d = built.doorway
    assert.equal(d.widthM, 2.8)
    assert.ok(near(d.maxX - d.minX, 2.8, 1e-9))
    const spec = built.facadeSpec
    assert.equal(spec.doorLeafFoldDeg, 180)
    assert.equal(spec.doorLeaves.length, 2)
    for (const leaf of spec.doorLeaves) {
      assert.equal(overlap1(leaf.minX, leaf.maxX, d.minX, d.maxX), false, `${candidate} door leaf intrudes doorway`)
      assert.ok(leaf.minZ >= d.z - EPS, `${candidate} door leaf must fold outward`)
    }
    const corridor = { minX: d.minX, maxX: d.maxX, minZ: d.z - 0.5, maxZ: d.z + 1.08 }
    for (const c of built.colliders) {
      assert.equal(overlap2(c, corridor), false, `${candidate} collider ${c.label} blocks doorway`)
    }
    const opening = { minX: d.minX + 0.01, maxX: d.maxX - 0.01, minY: 0.03, maxY: d.heightM - 0.03, minZ: d.z - 0.3, maxZ: d.z + 0.3 }
    assert.equal(countVerticesInside(built.group, opening), 0, `${candidate} geometry intrudes the 2.80m doorway`)
    built.dispose()
  }
})

test('IDOK-316 工位契约：9 键全兼容、6 工位零碰撞、杯位净空、台面高度精准且 JSON 可序列化', () => {
  const wz = DRINKS_SHOP_WORK_ZONES
  const c = DRINKS_BAR_STATION_CONTRACT
  assert.equal(meshModule.DRINKS_SHOP_WORK_ZONES, wz)
  assert.equal(meshModule.DRINKS_BAR_STATION_CONTRACT, c)
  assert.equal(anchorsModule.DRINKS_SHOP_WORK_ZONES, wz)
  assert.equal(anchorsModule.DRINKS_BAR_STATION_CONTRACT, c)

  assert.deepEqual(
    [...DRINKS_SHOP_WORK_ZONE_INPUT_KEYS].sort(),
    ['iceCreamStation', 'orderDesk', 'pickupCounter', 'pickupCupSlot', 'prepStations', 'sealStation', 'shakeStation', 'teaMilkStation', 'toppingStation'],
  )
  for (const key of DRINKS_SHOP_WORK_ZONE_INPUT_KEYS) assert.ok(wz[key] !== undefined, `workZones.${key} missing`)
  assert.deepEqual(
    [...DRINKS_BAR_STATION_IDS],
    ['order_desk', 'topping_station', 'tea_milk_station', 'shaker_sealer_station', 'ice_cream_station', 'pickup_counter'],
  )
  assert.deepEqual(c.stations.map(s => s.id), [...DRINKS_BAR_STATION_IDS])
  assert.equal(c.frontCounterHeightM, 0.96)
  assert.equal(c.prepBarHeightM, 0.88)
  assert.equal(wz.frontCounterHeightM, 0.96)
  assert.equal(wz.prepBarHeightM, 0.88)
  assert.deepEqual(wz.cupSlotSizeM, { widthM: 0.45, depthM: 0.4, clearHeightM: 0.32 })
  assert.ok(wz.recruitStandee && wz.backstageBounds && wz.shopInteriorBounds)
  assert.deepEqual({ ...wz.shopInteriorBounds }, { ...DRINKS_SHOP_INTERIOR })

  // JSON 可序列化（无函数 / 循环 / undefined 键 / 非有限数）
  const assertPlainData = (value, path) => {
    if (Array.isArray(value)) return value.forEach((v, i) => assertPlainData(v, `${path}[${i}]`))
    if (value && typeof value === 'object') {
      for (const [k, v] of Object.entries(value)) assertPlainData(v, `${path}.${k}`)
      return
    }
    assert.ok(['string', 'boolean'].includes(typeof value) || Number.isFinite(value), `${path} not JSON-safe: ${String(value)}`)
  }
  assertPlainData(c, 'contract')
  assertPlainData(wz, 'workZones')
  looseDeepEqual(JSON.parse(JSON.stringify(c)), c)
  looseDeepEqual(JSON.parse(JSON.stringify(wz)), wz)
  assert.ok(Object.isFrozen(c) && Object.isFrozen(c.stations) && Object.isFrozen(wz.orderDesk))

  const surfaceY = { front_counter: 0.96, prep_bar: 0.88 }
  const surfaceBox = { front_counter: c.frontCounter, prep_bar: c.prepBar }
  const equipById = new Map(c.equipment.map(e => [e.id, e]))
  assert.equal(equipById.size, c.equipment.length, 'equipment ids must be unique')

  for (const s of c.stations) {
    assert.equal(s.surfaceY, surfaceY[s.surface], `${s.id} surfaceY`)
    const slot = s.cupSlot
    assert.ok(near(slot.maxX - slot.minX, 0.45) && near(slot.maxZ - slot.minZ, 0.4) && near(slot.maxY - slot.minY, 0.32), `${s.id} slot size`)
    assert.ok(near(slot.minY, s.surfaceY) && near(slot.y, s.surfaceY), `${s.id} slot must sit on its surface`)
    const counter = surfaceBox[s.surface]
    assert.ok(slot.minX >= counter.minX - EPS && slot.maxX <= counter.maxX + EPS, `${s.id} slot x off counter`)
    assert.ok(slot.minZ >= counter.minZ - EPS && slot.maxZ <= counter.maxZ + EPS, `${s.id} slot z off counter`)
    assert.ok(slot.minX >= s.bounds.minX - EPS && slot.maxX <= s.bounds.maxX + EPS, `${s.id} slot outside its station`)
    for (const e of c.equipment) assert.equal(overlap3(slot, e), false, `${s.id} cup slot collides with ${e.id}`)
    // 员工站位：后场区内、不在任何台面 / 设备内
    assert.ok(inside2(s.staffPos.x, s.staffPos.z, c.backstageBounds), `${s.id} staff outside backstage`)
    assert.equal(inside2(s.staffPos.x, s.staffPos.z, c.frontCounter), false)
    assert.equal(inside2(s.staffPos.x, s.staffPos.z, c.prepBar), false)
    for (const e of c.equipment) assert.equal(inside2(s.staffPos.x, s.staffPos.z, e), false, `${s.id} staff inside ${e.id}`)
    for (const id of s.equipmentIds) {
      const e = equipById.get(id)
      assert.ok(e, `${s.id} references unknown equipment ${id}`)
      assert.equal(e.stationId, s.id)
    }
  }
  // 同台面工位占用段零重叠
  for (let i = 0; i < c.stations.length; i++) {
    for (let j = i + 1; j < c.stations.length; j++) {
      const a = c.stations[i]
      const b = c.stations[j]
      if (a.surface !== b.surface) continue
      assert.equal(overlap2(a.bounds, b.bounds), false, `${a.id} overlaps ${b.id}`)
    }
  }
  // 设备：两两零碰撞、落在所属工位台面上
  for (let i = 0; i < c.equipment.length; i++) {
    const e = c.equipment[i]
    for (let j = i + 1; j < c.equipment.length; j++) {
      assert.equal(overlap3(e, c.equipment[j]), false, `${e.id} collides with ${c.equipment[j].id}`)
    }
    if (e.stationId === 'backstage') {
      assert.ok(near(e.minY, 0), `${e.id} must stand on floor`)
      assert.ok(inside2(e.minX, e.minZ, c.backstageBounds) && inside2(e.maxX, e.maxZ, c.backstageBounds), `${e.id} outside backstage`)
      continue
    }
    const st = c.stations.find(s => s.id === e.stationId)
    assert.ok(st, `${e.id} unknown station ${e.stationId}`)
    assert.ok(near(e.minY, st.surfaceY), `${e.id} must sit on ${st.surface}`)
    assert.ok(e.minX >= st.bounds.minX - EPS && e.maxX <= st.bounds.maxX + EPS, `${e.id} outside ${st.id}`)
    const counter = surfaceBox[st.surface]
    assert.ok(e.minZ >= counter.minZ - EPS && e.maxZ <= counter.maxZ + EPS, `${e.id} off counter depth`)
  }
  const kinds = new Set(c.equipment.map(e => e.kind))
  for (const kind of [
    'ice_maker',
    'pearl_warmer',
    'gn_topping_well',
    'cup_dispenser',
    'tea_barrel_bank',
    'fructose_dispenser',
    'shaker_rack',
    'cup_sealer',
    'label_printer',
    'soft_serve_machine',
    'cone_rack',
    'double_door_freezer',
  ]) {
    assert.ok(kinds.has(kind), `bar equipment matrix missing ${kind}`)
  }

  // ShopWorkZonesInput 条目即员工站位 {x,z,yaw}，与 sim 后场 prepStations 一一对齐
  const layout = createDefaultDrinksLayout()
  for (const key of ['orderDesk', 'toppingStation', 'teaMilkStation', 'shakeStation', 'sealStation', 'iceCreamStation', 'pickupCounter']) {
    const zone = wz[key]
    assert.ok(Number.isFinite(zone.x) && Number.isFinite(zone.z) && Number.isFinite(zone.yaw), `${key} spot`)
    assert.equal(zone.surfaceY, surfaceY[zone.surface], `${key} surfaceY`)
    assert.ok(near(zone.cupSlot.maxX - zone.cupSlot.minX, 0.45), `${key} cup slot width`)
  }
  assert.deepEqual(wz.pickupCupSlot, wz.pickupCounter.cupSlot)
  assert.equal(wz.prepStations.length, layout.prepStations.length)
  for (const p of layout.prepStations) {
    const zone = wz.prepStations.find(z => z.prepStationId === p.id)
    assert.ok(zone, `prep station ${p.id} has no work zone`)
    assert.ok(near(zone.x, p.x) && near(zone.z, p.z) && near(zone.yaw, p.yaw), `${p.id} position drift`)
    assert.equal(zone.kind, p.kind)
  }

  // 招聘立牌：不挡门洞走廊、不压任何碰撞体
  const built = buildDrinksShopMesh({ candidate: 'wangcheng_mall' })
  const standee = wz.recruitStandee
  assert.equal(overlap2(standee.bounds, DRINKS_SHOP_ANCHORS.doorClearCorridor), false, 'recruit standee blocks door corridor')
  for (const col of built.colliders) assert.equal(overlap2(standee.bounds, col), false, `recruit standee hits ${col.label}`)
  built.dispose()
})

test('日 / 夜三级 emissiveIntensity 显著提升：一级白字 > 二级暖光 > 三级深红（不过曝）', () => {
  const T = DRINKS_EMISSIVE_TIERS
  assert.ok(T.tier1.night >= T.tier1.day * 2, 'tier1 must rise strongly at night')
  assert.ok(T.tier2.night >= T.tier2.day * 2, 'tier2 must rise strongly at night')
  assert.ok(T.tier3.night > T.tier3.day && T.tier3.night <= 0.8, 'tier3 deep red must stay subdued')
  assert.ok(T.tier1.night > T.tier2.night && T.tier2.night > T.tier3.night && T.tier3.night > T.ambient.night)
  assert.ok(T.tier1.day >= 0.6, 'daytime north fascia must stay vivid, not grey')
  // 转角大头招牌：暖柔白头部（夜间明显提亮但 ≤1，不过曝；日间非零不发黑）/ 沉稳红背板 / 暖白内灯环
  assert.ok(T.heroHead.day >= 0.3 && T.heroHead.night > T.heroHead.day && T.heroHead.night <= 1, 'hero head soft warm glow, clean white by day')
  assert.ok(T.statue.day >= 0.3 && T.statue.night > T.statue.day && T.statue.night <= 1, 'indoor statue clean white by day')
  assert.ok(T.heroBackboard.night > T.heroBackboard.day && T.heroBackboard.night <= 0.8, 'hero backboard red stays subdued')
  assert.ok(T.heroRing.night > T.heroHead.night && T.heroRing.night < T.lamp.night, 'hero ring warm white, below lamp beads')

  const built = buildDrinksShopMesh({ candidate: 'wangcheng_mall' })
  const m = built.materials
  const read = () => ({
    tier1: m.fasciaSignMat.emissiveIntensity,
    menu: m.menuScreenMat.emissiveIntensity,
    tier2: m.warmGlowMat.emissiveIntensity,
    tier3: m.fasciaBackMat.emissiveIntensity,
    ambient: m.solidMat.emissiveIntensity,
    heroHead: m.heroHeadMat.emissiveIntensity,
    heroBackboard: m.heroBackboardMat.emissiveIntensity,
    heroRing: m.heroRingMat.emissiveIntensity,
  })
  built.setNight(0)
  const day = read()
  built.setNight(1)
  const night = read()
  built.setNight(0.5)
  const dusk = read()
  assert.ok(night.tier1 >= day.tier1 * 2 && night.menu >= day.menu * 2, 'tier1 fascia/menu night boost')
  assert.ok(night.tier2 >= day.tier2 * 2, 'tier2 warm downlight/kick night boost')
  assert.ok(night.tier3 > day.tier3 && night.tier3 <= 0.8, 'tier3 deep red subdued')
  assert.ok(night.tier1 > night.tier2 && night.tier2 > night.tier3 && night.tier3 > night.ambient)
  assert.ok(dusk.tier1 > day.tier1 && dusk.tier1 < night.tier1, 'setNight must interpolate')
  for (const key of ['heroHead', 'heroBackboard', 'heroRing']) {
    assert.ok(near(day[key], T[key].day, 1e-9) && near(night[key], T[key].night, 1e-9), `${key} tier endpoints`)
    assert.ok(dusk[key] > day[key] && dusk[key] < night[key], `${key} must interpolate`)
  }
  // 头部五官经调色板自发光遮罩保留色相（宝蓝眼 / 橙鼻非纯白），夜间仍可读
  const sw = m.swatches
  assert.notEqual(sw.mascotEye.hex.toLowerCase(), sw.mascotBody.hex.toLowerCase())
  assert.equal(sw.mascotEye.hex.toLowerCase(), '#1446c2', 'solid royal-blue pac-man eyes')
  assert.equal(sw.mascotSmile.hex, sw.mascotEye.hex, 'smile arc shares the eye blue')
  assert.ok(sw.mascotEye.glow < sw.mascotBody.glow && sw.mascotSmile.glow < sw.mascotBody.glow, 'dark features stay dark at night')
  assert.ok(sw.mascotCape.glow < sw.mascotBody.glow, 'cape stays saturated red at night')
  // IDOK-732 返工：纯色眼（无眼白 / 描边 / 瞳孔 / 高光）、零腮红、零金冠带
  for (const gone of ['mascotEyeWhite', 'mascotEyeOutline', 'mascotIris', 'mascotPupil', 'mascotHighlight', 'mascotMouth', 'mascotBlush', 'mascotCrownBand']) {
    assert.equal(sw[gone], undefined, `${gone} swatch must be removed`)
  }
  for (const gone of ['eyeWhite', 'eyeOutline', 'iris', 'pupil', 'highlight', 'mouth', 'blush', 'crownBand']) {
    assert.equal(Object.hasOwn(DRINKS_SHOP_BRAND.mascot.colors, gone), false, `brand colour ${gone} must be removed`)
  }
  assert.equal(DRINKS_SHOP_BRAND.mascot.colors.crown.toLowerCase(), '#ffffff', 'all-white crown (zero gold)')
  assert.equal(DRINKS_SHOP_BRAND.mascot.colors.crownGem.toLowerCase(), '#ffffff', 'white crown balls')
  assert.equal(m.getNight(), 0.5)
  built.setNight(Number.NaN)
  assert.equal(m.getNight(), 0)
  built.dispose()
})

test('门头 4096×240 超宽合图按统一 px/m 等比缩放（零拉伸）', () => {
  const built = buildDrinksShopMesh({ candidate: 'wangcheng_mall' })
  const atlas = built.materials.atlases.fascia
  assert.equal(atlas.widthPx, DRINKS_FASCIA_ATLAS_SIZE.widthPx)
  assert.equal(atlas.heightPx, DRINKS_FASCIA_ATLAS_SIZE.heightPx)
  assert.equal(atlas.widthPx, 4096)
  assert.equal(atlas.heightPx, 240)
  const rects = Object.values(atlas.rects)
  assert.deepEqual(Object.keys(atlas.rects).sort(), ['north', 'west'])
  for (const r of rects) {
    const sx = r.px.w / r.widthM
    const sy = r.px.h / r.heightM
    assert.ok(Math.abs(sx - sy) / sy < 0.02, `${r.id} aspect distorted: ${sx} vs ${sy} px/m`)
    assert.ok(Math.abs(sx - atlas.pxPerM) / atlas.pxPerM < 0.02, `${r.id} px/m differs from atlas density`)
    assert.ok(r.px.x >= 0 && r.px.y >= 0 && r.px.x + r.px.w <= atlas.widthPx && r.px.y + r.px.h <= atlas.heightPx)
    assert.ok(r.u0 >= 0 && r.u1 <= 1 && r.v0 >= 0 && r.v1 <= 1 && r.u1 > r.u0 && r.v1 > r.v0)
  }
  assert.ok(atlas.pxPerM >= 150, `fascia texel density too low: ${atlas.pxPerM} px/m`)
  // 打包器自身：任意超宽组合仍保持等比
  const packed = packDrinksAtlas(
    [
      { id: 'a', widthM: 12, heightM: 0.8 },
      { id: 'b', widthM: 3, heightM: 0.8 },
    ],
    4096,
    240,
  )
  for (const r of Object.values(packed.rects)) {
    assert.ok(Math.abs(r.px.w / r.widthM - r.px.h / r.heightM) / packed.pxPerM < 0.02)
  }
  built.dispose()
})

test('dispose() 完整释放全部几何 / 材质 / 纹理且幂等（零泄漏）', () => {
  for (const candidate of DRINKS_CANDIDATE_IDS) {
    const parent = new THREE.Group()
    const built = buildDrinksShopMesh({ candidate })
    parent.add(built.group)
    const geometries = new Set()
    const materials = new Set()
    const textures = new Set()
    built.group.traverse(o => {
      if (!o.isMesh) return
      geometries.add(o.geometry)
      materials.add(o.material)
    })
    const pack = built.materials
    for (const mat of [
      pack.solidMat,
      pack.statueMat,
      pack.floorMat,
      pack.glassMat,
      pack.fasciaSignMat,
      pack.fasciaBackMat,
      pack.menuScreenMat,
      pack.decalMat,
      pack.warmGlowMat,
      pack.heroHeadMat,
      pack.heroBackboardMat,
      pack.heroRingMat,
    ]) {
      materials.add(mat)
    }
    for (const mat of materials) {
      for (const key of ['map', 'emissiveMap', 'roughnessMap', 'metalnessMap']) if (mat[key]) textures.add(mat[key])
    }
    assert.ok(textures.size >= 4, `${candidate} expected palette + terrazzo textures`)
    const disposed = new Set()
    const watch = obj => obj.addEventListener('dispose', () => disposed.add(obj))
    for (const g of geometries) watch(g)
    for (const mat of materials) watch(mat)
    for (const tex of textures) watch(tex)

    built.dispose()
    built.dispose()
    assert.equal(built.group.parent, null, `${candidate} group must detach from parent`)
    for (const g of geometries) assert.ok(disposed.has(g), `${candidate} geometry leaked`)
    for (const mat of materials) assert.ok(disposed.has(mat), `${candidate} material ${mat.name} leaked`)
    for (const tex of textures) assert.ok(disposed.has(tex), `${candidate} texture leaked`)
  }
})

test('drinks/shop 源码零 mifen 依赖、零 Three Light，商标字样仅允许出现在 brand.ts', () => {
  const dir = new URL('.', import.meta.url).pathname
  const brandRe = /蜜雪冰城|mixue|雪王/i
  const sources = readdirSync(dir).filter(f => f.endsWith('.ts'))
  assert.ok(sources.includes('brand.ts'))
  for (const file of sources) {
    const text = readFileSync(join(dir, file), 'utf8')
    assert.equal(/\.\.\/mifen|\/mifen\//.test(text), false, `${file} 不应引用 mifen`)
    assert.equal(/new THREE\.[A-Za-z]*Light\b/.test(text), false, `${file} 禁止新建 Three Light`)
    if (file === 'brand.ts') {
      assert.equal(brandRe.test(text), true, 'brand.ts 必须承载 1:1 品牌要素')
    } else {
      assert.equal(brandRe.test(text), false, `${file} 品牌字样必须集中在 brand.ts`)
    }
  }
  for (const file of ['materials.ts', 'mesh.ts']) {
    const text = readFileSync(join(dir, file), 'utf8')
    assert.ok(text.includes("from './brand.ts'"), `${file} 必须经 brand.ts 取品牌要素`)
  }
})

test('drinks/index.ts 纯增量只读直通 IDOK-316 契约', async () => {
  const drinks = await import('../index.ts')
  assert.equal(drinks.DRINKS_SHOP_WORK_ZONES, DRINKS_SHOP_WORK_ZONES)
  assert.equal(drinks.DRINKS_BAR_STATION_CONTRACT, DRINKS_BAR_STATION_CONTRACT)
  assert.deepEqual([...drinks.DRINKS_SHOP_WORK_ZONE_INPUT_KEYS], [...DRINKS_SHOP_WORK_ZONE_INPUT_KEYS])
  assert.equal(typeof drinks.mountDrinksShop, 'function')
})
