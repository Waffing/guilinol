// IDOK-619: fogNear (route fog clipping) + mission navigation target switching.
// node --import tsx --test scripts/test-mission-nav.mjs
import test from 'node:test'
import assert from 'node:assert/strict'
import {fogCell, fogCellCenter, fogNear, fogReveal, FOG_CELL} from '../lib/fog.ts'

const store = new Map()
globalThis.localStorage = {getItem:k=>store.has(k)?store.get(k):null, setItem:(k,v)=>store.set(k,String(v)), removeItem:k=>store.delete(k)}
globalThis.window = new EventTarget()
globalThis.CustomEvent ??= class extends Event {constructor(t,o){super(t); this.detail = o?.detail}}
const {createMissionNav, placeFromStep, missionNavEnabled, setMissionNavEnabled} = await import('../web/src/play/mission-nav.ts')

test('fogNear: own cell lit', () => {
  const cells = new Set([fogCell(100, 100)])
  const c = fogCellCenter(fogCell(100, 100))
  assert.equal(fogNear(c.x, c.z, cells, 0), true)
  assert.equal(fogNear(c.x + FOG_CELL, c.z, cells, 0), false)
})

test('fogNear: lit area grows by pad metres, measured to the cell edge', () => {
  const key = fogCell(4, 4), c = fogCellCenter(key), cells = new Set([key])
  const edge = c.x + FOG_CELL / 2
  assert.equal(fogNear(edge + 9.9, c.z, cells), true)
  assert.equal(fogNear(edge + 10, c.z, cells), true) // exactly pad away, search bound on a cell border
  assert.equal(fogNear(c.x, c.z + FOG_CELL / 2 + 10, cells), true)
  assert.equal(fogNear(edge + 10.1, c.z, cells), false)
  // diagonal: distance to the cell corner, not to the centre
  assert.equal(fogNear(edge + 7, c.z + FOG_CELL / 2 + 7, cells), true)
  assert.equal(fogNear(edge + 7.2, c.z + FOG_CELL / 2 + 7.2, cells), false)
  assert.equal(fogNear(edge + 15, c.z, cells, 20), true)
})

test('fogNear: a walked spot (reveal 10 m) is visible ~20 m out, not 40 m', () => {
  const cells = new Set(); fogReveal(0, 0, cells)
  assert.equal(fogNear(0, 0, cells), true)
  assert.equal(fogNear(17, 0, cells), true)
  assert.equal(fogNear(40, 0, cells), false)
  assert.equal(fogNear(0, 0, new Set()), false)
  assert.equal(fogNear(1e6, 1e6, cells), false) // outside the world grid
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
