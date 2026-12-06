// IDOK-1075：新角色入场落点（creator:airport）的客户端规则。需要私有覆盖层里的 rt/travel-sites.json。
// npm run test:mp-travel
import test from 'node:test'
import assert from 'node:assert/strict'
import {airportArrival} from './intro/arrival.ts'
import {cancelCreatorClaim,claimCreatorArrival,creatorVerdict,pendingCreatorClaim,settleCreatorClaim,travelTarget} from './mp-travel.ts'

const toasts=[]
globalThis.window??=new EventTarget()
window.addEventListener('walk:toast',event=>toasts.push(event.detail))
const {x,z}=airportArrival

test('creator:airport is the T2 arrivals landing and only the creator reason reaches it',()=>{
  assert.equal(travelTarget('creator',x,z),'creator:airport')
  assert.equal(travelTarget('creator',x+5,z),undefined)
  for(const reason of ['map','flight','geolocation','spot'])assert.equal(travelTarget(reason,x,z),undefined,reason)
  // 其他站点照旧
  assert.equal(travelTarget('map',-185,35),'spot:bridge')
  assert.equal(travelTarget('creator',-185,35),undefined)
})

test('solo: the claim is accepted at once and cleared',async()=>{
  const claim=claimCreatorArrival(x,z)
  assert.equal(pendingCreatorClaim(),claim)
  assert.equal(await creatorVerdict(claim,false),true)
  assert.equal(pendingCreatorClaim(),undefined)
})

test('online: the join verdict settles the claim; a refusal says why',async()=>{
  const accepted=claimCreatorArrival(x,z)
  const waiting=creatorVerdict(accepted,true,5000)
  settleCreatorClaim(true)
  assert.equal(await waiting,true)
  toasts.length=0
  const refused=claimCreatorArrival(x,z)
  const verdict=creatorVerdict(refused,true,5000)
  settleCreatorClaim(false)
  assert.equal(await verdict,false)
  assert.equal(toasts.length,1)
  assert.equal(pendingCreatorClaim(),undefined)
})

test('online: no answer in time is late, the claim stays for the join that is still coming',async()=>{
  const claim=claimCreatorArrival(x,z)
  assert.equal(await creatorVerdict(claim,true,20),'late')
  assert.equal(pendingCreatorClaim(),claim)
  settleCreatorClaim(true)
  assert.equal(await claim.promise,true)
})

test('cancel and a newer claim both end the older one quietly',async()=>{
  toasts.length=0
  const first=claimCreatorArrival(x,z)
  const second=claimCreatorArrival(x,z)
  assert.equal(await first.promise,false)
  cancelCreatorClaim()
  assert.equal(await second.promise,false)
  assert.equal(pendingCreatorClaim(),undefined)
  assert.equal(toasts.length,0)
})
