// IDOK-652: lit area around the walked trail; IDOK-619: mission navigation target switching.
// node --import tsx --test scripts/test-mission-nav.mjs
import test from 'node:test'
import assert from 'node:assert/strict'
import {addLit, litCenter, fogCell, fogCellCenter, fogReveal, fogValidKey, FOG_LIT, FOG_OUTER_BASE, litCell} from '../lib/fog.ts'

const store = new Map()
globalThis.localStorage = {getItem:k=>store.has(k)?store.get(k):null, setItem:(k,v)=>store.set(k,String(v)), removeItem:k=>store.delete(k)}
globalThis.window = new EventTarget()
globalThis.CustomEvent ??= class extends Event {constructor(t,o){super(t); this.detail = o?.detail}}
const {createMissionNav, placeFromStep, missionNavEnabled, setMissionNavEnabled} = await import('../web/src/play/mission-nav.ts')

test('lit area: a walked spot lights about FOG_LIT metres around it, and no more', () => {
  const lit = new Set(), c = fogCellCenter(fogCell(100, 100))
  addLit(c.x, c.z, lit)
  for (let a = 0; a < 12; a++) {
    const at = r => lit.has(litCell(c.x + Math.cos(a) * r, c.z + Math.sin(a) * r))
    assert.equal(at(FOG_LIT - 20), true); assert.equal(at(FOG_LIT + 20), false)
  }
  assert.equal(litCell(1e6, 1e6), -1)
  assert.equal(lit.has(-1), false)
})

test('lit area: the bin centre is inside its own bin, whichever cell came first', () => {
  for (const [x, z] of [[20, 20], [4, 4], [-4000.5, 812]]) {
    const c = litCenter(litCell(x, z))
    assert.equal(litCell(c.x, c.z), litCell(x, z)); assert.ok(Math.hypot(c.x - x, c.z - z) < 17)
  }
})

test('fog grid: the airport outside the 48 km grid is recorded and lit (IDOK-907)', () => {
  const ax = -25620, az = 7080, key = fogCell(ax, az)
  assert.ok(key >= FOG_OUTER_BASE && fogValidKey(key), `airport key ${key}`)
  const c = fogCellCenter(key); assert.ok(Math.hypot(c.x - ax, c.z - az) < 6)
  assert.equal(fogCell(c.x, c.z), key)
  const cells = new Set(); assert.ok(fogReveal(ax, az, cells) > 0)
  for (const k of cells) assert.ok(fogValidKey(k))
  const lit = new Set(); addLit(c.x, c.z, lit); assert.ok(lit.has(litCell(ax, az)))
  assert.ok(key < 2 ** 31)
})

test('fog grid: old keys inside the 48 km grid keep their numbers; outer keys are unique', () => {
  assert.equal(fogCell(-24000, -24000), 0)
  assert.equal(fogCell(23999, 23999), 6000 * 6000 - 1)
  assert.equal(fogCell(100, 100), 3012 * 6000 + 3012)
  // a cell straddling the old edge: both sides valid, neighbours, never the same number
  const a = fogCell(-23996, 0), b = fogCell(-24004, 0)
  assert.ok(a < FOG_OUTER_BASE && b >= FOG_OUTER_BASE && fogValidKey(a) && fogValidKey(b))
  // an outer-ring number that points inside the old grid would double-count that ground
  assert.equal(fogValidKey(FOG_OUTER_BASE + 6000 * 12000 + 6000), false)
  assert.equal(fogValidKey(FOG_OUTER_BASE + 12000 * 12000), false)
  assert.equal(fogCell(-48001, 0), -1)
  // revealing across the old edge lights both sides
  const cells = new Set(); fogReveal(-24000, 0, cells)
  assert.ok([...cells].some(k => k < FOG_OUTER_BASE) && [...cells].some(k => k >= FOG_OUTER_BASE))
})

test('lit area: the walked trail that is stored stays thin', () => {
  const cells = new Set(); fogReveal(0, 0, cells)
  assert.ok(cells.size < 10, `${cells.size} cells`)
})

test('placeFromStep pulls the place name out of step text', () => {
  assert.equal(placeFromStep('开车到十字街接客'), '十字街')
  assert.equal(placeFromStep('送客到象鼻山北门'), '象鼻山北门')
  assert.equal(placeFromStep('在正阳路口老粉摊取餐打包'), '正阳路口老粉摊')
  assert.equal(placeFromStep('送达 杉湖北路双塔观景口'), '杉湖北路双塔观景口')
  assert.equal(placeFromStep('稳稳送到 解放桥滨江码头'), '解放桥滨江码头')
  assert.equal(placeFromStep('途经 中心广场东侧路口'), '中心广场东侧路口')
  assert.equal(placeFromStep(''), '任务地点')
  assert.equal(placeFromStep('随便看看'), '任务地点')
})

function fakeNav() {
  const calls = []
  const nav = {target:null, source:'map', meta:'',
    set(t, o = {}) { calls.push(t ? {x:t.x, z:t.z, name:t.name, ...o} : null); if (t) { nav.target = {...t}; nav.source = o.source ?? 'map' } else nav.target = null },
    setMeta(m) { nav.meta = m }}
  return {nav, calls}
}
const taxi = (stepIndex, at, text, timer) => ({id:'taxi-01', step:text, target:at, stepIndex, timer})

test('mission nav follows step targets quietly and ends with the mission', () => {
  store.clear()
  const {nav, calls} = fakeNav()
  const mn = createMissionNav(nav, {solo:()=>true})
  mn.update(taxi(0, [-826, -158], '开车到十字街接客'))
  assert.deepEqual(calls.at(-1), {x:-826, z:-158, name:'十字街', source:'mission', quiet:true})
  mn.update(taxi(0, [-826, -158], '开车到十字街接客')) // timer tick, same target → no re-plan
  assert.equal(calls.length, 1)
  mn.update(taxi(1, [-869, 881], '送客到象鼻山北门', 299))
  assert.deepEqual(calls.at(-1), {x:-869, z:881, name:'象鼻山北门', source:'mission', quiet:true})
  assert.equal(nav.meta, '限时 4:59')
  mn.update(null) // completed / failed / abandoned
  assert.equal(calls.at(-1), null)
  assert.equal(nav.target, null)
})

test('manual map navigation overrides, mission resumes when it ends', () => {
  store.clear()
  const {nav, calls} = fakeNav()
  const mn = createMissionNav(nav, {solo:()=>true})
  mn.update(taxi(0, [-826, -158], '开车到十字街接客'))
  nav.set({x:10, z:10, name:'象鼻山'}, {source:'map'}); mn.mapNav(nav.target)
  mn.update(taxi(1, [-869, 881], '送客到象鼻山北门')) // step switch while manual route active: keep manual
  assert.equal(nav.source, 'map'); assert.equal(nav.target.name, '象鼻山')
  nav.target = null; mn.navEnded('map') // manual route arrived / × pressed
  assert.deepEqual(calls.at(-1), {x:-869, z:881, name:'象鼻山北门', source:'mission', quiet:true})
  nav.set(null); mn.mapNav(null) // cancelling a manual route via the map also resumes
  assert.equal(nav.source, 'mission'); assert.equal(nav.target.name, '象鼻山北门')
})

test('toggle: off ends mission nav and persists; on re-plans with the toast', () => {
  store.clear()
  assert.equal(missionNavEnabled(), true) // default on
  const {nav, calls} = fakeNav()
  const mn = createMissionNav(nav, {solo:()=>true})
  mn.update({id:'noodle-zhengyang-shanhu', step:'在正阳路口老粉摊取餐打包', target:[1, 2]})
  mn.toggle(false)
  assert.equal(store.get('glol.missionNav'), '0'); assert.equal(nav.target, null)
  mn.update({id:'noodle-zhengyang-shanhu', step:'送达 杉湖北路双塔观景口', target:[5, 6]})
  assert.equal(nav.target, null) // off: step switches don't start navigation
  mn.toggle(true)
  assert.deepEqual(calls.at(-1), {x:5, z:6, name:'杉湖北路双塔观景口', source:'mission', quiet:false})
  // the card's × on a mission route turns the toggle off
  nav.target = null; mn.navEnded('mission')
  assert.equal(missionNavEnabled(), false)
  setMissionNavEnabled(true)
})

test('only noodle/taxi in 联机模式 (solo) navigate', () => {
  store.clear()
  const {nav, calls} = fakeNav()
  let solo = false
  const mn = createMissionNav(nav, {solo:()=>solo})
  mn.update(taxi(0, [1, 1], '开车到十字街接客'))
  assert.equal(calls.length, 0)
  solo = true
  mn.update({id:'race-01', step:'冲线', target:[3, 3]})
  assert.equal(calls.length, 0)
  mn.update({id:'taxi-02', step:'开车到杉湖北路接客'}) // no target
  assert.equal(calls.length, 0)
})
