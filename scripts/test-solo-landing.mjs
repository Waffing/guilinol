import {test} from 'node:test'
import assert from 'node:assert/strict'
import {trySoloLandings} from '../web/src/lib/solo-landing.ts'

test('try primary then spawn then fixed safe ground; stop on success', async()=>{
  const spots=[1,2,3].map(x=>({x,z:0,yaw:0}))
  for(const success of [1,2,3,0]){
    const seen=[]
    assert.equal(await trySoloLandings(...spots,async spot=>{seen.push(spot.x);return spot.x===success}),!!success)
    assert.deepEqual(seen,[1,2,3].slice(0,success||3))
  }
})
test('skip duplicate spawn but always try final extended safe search', async()=>{
  const spot={x:1,z:1,yaw:0}, reasons=[]
  await trySoloLandings(spot,spot,spot,async (_,reason)=>{reasons.push(reason);return false})
  assert.deepEqual(reasons,['solo','solo-safe'])
})
