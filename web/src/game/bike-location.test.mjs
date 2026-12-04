import assert from 'node:assert/strict'
import test from 'node:test'
import {createDefaultSave,sanitizeSave} from './save.ts'
import {parkingOf,lastRidden} from './bike-location.ts'
import {getShop} from './shops.ts'

test('a reloaded garage retains distinct parking poses and selects the last ridden bike',()=>{
  const save=createDefaultSave()
  const first={id:'first',modelId:'city_range',purchasedAt:100,lastRiddenAt:500,parking:{x:0,y:150,z:-12,yaw:.7}}
  const second={id:'second',modelId:'lijiang_light',purchasedAt:300}
  save.garage={activeVehicleId:second.id,vehicles:{first,second}}
  const restored=sanitizeSave(JSON.parse(JSON.stringify(save))).save.garage.vehicles
  assert.equal(lastRidden(restored).id,first.id)
  assert.deepEqual(parkingOf(restored.first),first.parking)
  assert.deepEqual(parkingOf(restored.second),getShop('shop_shizijie_ebike').deliveryBay)
})
