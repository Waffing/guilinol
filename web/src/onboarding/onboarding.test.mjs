// IDOK-903 新手引导：存档块合并规则、导航线不穿墙，无需浏览器。
import test from 'node:test'
import assert from 'node:assert/strict'
import {freeRidePending,mergeOnboarding,newcomerBlock,passHeld,readOnboarding} from './save-block.ts'
import {CITY_PRESET,ROUTE_TO_COUNTER,ROUTE_TO_DOOR} from './routes.ts'
import {OBSTACLES,PLAYER,WALKABLE} from '../airport-hall/layout.ts'
import {clearAt} from '../airport-hall/collision.ts'
import {SHIZIJIE_ORIGIN} from '../shizijie-zone.ts'
import {sanitizeSave,mergeCloudAndLocalSave,createDefaultSave,cloneSave} from '../game/save.ts'

test('old saves have no block: pass held, no free ride',()=>{
  assert.equal(readOnboarding(undefined),undefined)
  assert.equal(passHeld(undefined),true)
  assert.equal(freeRidePending(undefined),false)
  assert.equal(sanitizeSave(createDefaultSave(1)).save.onboarding,undefined)
})

test('newcomer block survives sanitize and clone',()=>{
  const save = createDefaultSave(1); save.onboarding = newcomerBlock(5)
  const back = cloneSave(sanitizeSave(JSON.parse(JSON.stringify(save))).save)
  assert.deepEqual(back.onboarding,{version:1,pass:'pending',ride:'pending',since:5})
  assert.equal(passHeld(back.onboarding),false)
  assert.equal(freeRidePending(back.onboarding),true)
})

test('merge only moves forward',()=>{
  const fresh = newcomerBlock(5)
  assert.deepEqual(mergeOnboarding(fresh,undefined),fresh)
  assert.deepEqual(mergeOnboarding(undefined,fresh),fresh)
  const held = {...fresh,pass:'held'}, used = {...fresh,ride:'used'}
  assert.deepEqual(mergeOnboarding(held,used),{version:1,pass:'held',ride:'used',since:5})
  const local = createDefaultSave(10); local.onboarding = used
  const cloud = createDefaultSave(20); cloud.onboarding = fresh
  assert.equal(mergeCloudAndLocalSave(local,cloud,30).onboarding.ride,'used')
  // broken fields count as done (never re-lock an old player)
  assert.deepEqual(readOnboarding({pass:'x',ride:1}),{version:1,pass:'held',ride:'used',since:0})
})

test('hall guide lines stay clear of counter, seats, partition',()=>{
  for(const route of [ROUTE_TO_COUNTER,ROUTE_TO_DOOR]) for(let i=1;i<route.length;i++) {
    const a = route[i-1], b = route[i], n = Math.ceil(Math.hypot(b.x-a.x,b.z-a.z)/.25)
    for(let k=0;k<=n;k++) {
      const x = a.x+(b.x-a.x)*k/n, z = a.z+(b.z-a.z)*k/n
      assert.ok(clearAt(WALKABLE,OBSTACLES,PLAYER.radius,x,z),`blocked at ${x.toFixed(2)},${z.toFixed(2)}`)
    }
  }
})

test('city preset is the 十字街 crossing',()=>{
  assert.ok(Math.hypot(CITY_PRESET.x-SHIZIJIE_ORIGIN[0],CITY_PRESET.z-SHIZIJIE_ORIGIN[1])<1)
})
