import assert from 'node:assert/strict'
import test from 'node:test'
import {CAMPUS_RETURN, campusReturn} from './campus-return.ts'
import {QUIET_ZONES, getQuietZoneAt} from '../game/quiet-zones.ts'

test('every return point is a known campus, outside every campus', () => {
  for (const [id,[x,z]] of Object.entries(CAMPUS_RETURN)) {
    assert.ok(QUIET_ZONES.some(zone => zone.id === id),id)
    assert.equal(getQuietZoneAt(x,z,0),null,id)
    assert.equal(campusReturn(x,z),null,id)
  }
})

test('a wreck on the Yixian sports ground is handed back on the street', () => {
  const back = campusReturn(-1770,1800)
  assert.deepEqual(back,{name:'桂林市逸仙中学',x:-1562,z:1876})
})

test('a wreck inside the north campus of Zhongshan Middle School is handed back on the street', () => {
  const back = campusReturn(1230,-6330)
  assert.deepEqual([back.x,back.z],[1412,-6302.5])
  assert.equal(campusReturn(back.x,back.z),null)
})

test('wrecks outside a closed campus stay where they fell', () => {
  assert.equal(campusReturn(-1732.88,1728.56),null) // IDOK-618 player, outside the fence
  assert.equal(campusReturn(NaN,0),null)
  for (const id of ['glmu_dongcheng','wangcheng_teaching']) {
    const {polygon} = QUIET_ZONES.find(zone => zone.id === id)
    const x = polygon.reduce((sum,p) => sum + p[0],0) / polygon.length
    const z = polygon.reduce((sum,p) => sum + p[1],0) / polygon.length
    assert.equal(campusReturn(x,z),null,id)
  }
})

test('raised and saved damage both end up reachable', async () => {
  const store = new Map([['glol.drone-health',JSON.stringify({fpv:{battery:50,damage:{cause:'撞击',x:-1770,y:157,z:1800,since:1}}})]])
  globalThis.localStorage = {getItem:key => store.get(key) ?? null,setItem:(key,value) => store.set(key,value)}
  const health = await import('./health.ts')
  const saved = health.damageOf('fpv')
  assert.deepEqual([saved.x,saved.z,saved.since],[-1562,1876,1])
  health.clearDamage('fpv')
  const fresh = health.raiseDamage('fpv','撞击',{x:-1770,y:157,z:1800})
  assert.deepEqual([fresh.x,fresh.z],[-1562,1876])
  health.clearDamage('fpv')
  const near = health.raiseDamage('fpv','撞击',{x:-1732.88,y:157,z:1728.56})
  assert.deepEqual([near.x,near.z],[-1732.88,1728.56])
})

test('a wreck inside No.17 Middle School is handed back on Tiexi Middle Road', () => {
  const back = campusReturn(-2640,1420)
  assert.deepEqual([back.x,back.z],[-2654,1531.5])
  assert.equal(campusReturn(back.x,back.z),null)
})
