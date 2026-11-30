import test from 'node:test'
import assert from 'node:assert/strict'
import {readMpSpot, saveMpSpot, clearMpSpot, MP_SPOT_KEY} from '../web/src/mp-spot.ts'

const mem = () => { const m = new Map(); return {getItem:k=>m.has(k)?m.get(k):null,setItem:(k,v)=>m.set(k,String(v)),removeItem:k=>m.delete(k),m} }

test('round-trips a walker spot', () => {
  const s = mem(); saveMpSpot({x:-812.34, z:190.06, yaw:1.23456}, s, 1000)
  assert.deepEqual(readMpSpot(s, 2000), {x:-812.3, z:190.1, yaw:1.235})
})
test('expires after 30 days and rejects junk', () => {
  const s = mem(); saveMpSpot({x:1, z:2, yaw:0}, s, 0)
  assert.equal(readMpSpot(s, 31*24*3600*1000), null)
  for (const raw of ['nope','null','[]','{"x":1,"z":2,"yaw":0}','{"x":"1","z":2,"yaw":0,"t":1}','{"x":1e9,"z":2,"yaw":0,"t":1}']) {
    s.setItem(MP_SPOT_KEY, raw); assert.equal(readMpSpot(s, 2), null, raw)
  }
  saveMpSpot({x:NaN, z:0, yaw:0}, s); assert.equal(s.getItem(MP_SPOT_KEY), '{"x":1e9,"z":2,"yaw":0,"t":1}')
  clearMpSpot(s); assert.equal(readMpSpot(s), null)
})

// IDOK-620：位置存服务端。隐私模式（localStorage 抛错）+ 没有 AbortSignal.timeout 的老浏览器也要能用。
test('server spot sync: newest wins, account switch clears, exit uses beacon', async () => {
  const realTimeout = AbortSignal.timeout
  AbortSignal.timeout = undefined
  const beacons = [], posts = []
  let remote = {solo:{x:10,z:20,yaw:1,t:Date.now()-5000}}
  Object.defineProperty(globalThis,'localStorage',{configurable:true,get(){throw new Error('SecurityError')}})
  Object.defineProperty(globalThis,'navigator',{configurable:true,value:{sendBeacon:(url,blob)=>{beacons.push([url,blob]);return true}}})
  globalThis.fetch = async (url,init) => { if(init?.method==='POST'){posts.push(JSON.parse(init.body));return Response.json({ok:true})} return Response.json({spots:remote}) }
  const {pullSpots,pushSpot,SOLO_SPOT_KEY} = await import('../web/src/spot-sync.ts')
  const {safeStore} = await import('../web/src/lib/compat.ts')
  try {
    await pullSpots('a')
    assert.deepEqual(readMpSpot(safeStore,Date.now(),SOLO_SPOT_KEY),{x:10,z:20,yaw:1})
    saveMpSpot({x:50,z:60,yaw:0},safeStore,Date.now(),SOLO_SPOT_KEY)
    pushSpot('solo'); assert.equal(posts.length,1); assert.equal(posts[0].owner,'a'); assert.equal(posts[0].spot.x,50)
    saveMpSpot({x:51,z:60,yaw:0},safeStore,Date.now(),SOLO_SPOT_KEY)
    pushSpot('solo'); assert.equal(posts.length,1,'throttled')
    pushSpot('solo',true); assert.equal(beacons.length,1); assert.equal(JSON.parse(await beacons[0][1].text()).spot.x,51)
    remote = {}
    await pullSpots('b'); assert.equal(readMpSpot(safeStore,Date.now(),SOLO_SPOT_KEY),null)
  } finally { AbortSignal.timeout = realTimeout }
})

test('IDOK-634: clearMpSpot supports custom key and dirty soloSpot relocates + overwrites server cache', async () => {
  const s = mem()
  saveMpSpot({x:100, z:200, yaw:0.5}, s, 1000, MP_SPOT_KEY)
  saveMpSpot({x:-890, z:215, yaw:0.5}, s, 1000, 'glol.soloSpot')
  clearMpSpot(s, 'glol.soloSpot')
  assert.equal(readMpSpot(s, 2000, 'glol.soloSpot'), null)
  assert.deepEqual(readMpSpot(s, 2000, MP_SPOT_KEY), {x:100, z:200, yaw:0.5})

  const {sanitizeResumeSpot, isUnsafeStairwellSpot} = await import('../web/src/safe-spot.ts')
  const {XXG_PORTAL_SPECS, XXG_STAIRWELL, indoorToWorld, rotateLocal} = await import('../web/src/xiaoxianggang/frame.ts')
  const e1 = XXG_PORTAL_SPECS[0]
  const origin = indoorToWorld({x:e1.along, z:e1.across})
  const off = rotateLocal({x:0, z:XXG_STAIRWELL.enterZ}, e1.yaw)
  const dirty = {x:origin.x + off.x, z:origin.z + off.z, yaw:0}
  saveMpSpot(dirty, s, 5000, 'glol.soloSpot')
  const readDirty = readMpSpot(s, 6000, 'glol.soloSpot')
  assert.ok(readDirty)
  const sanitized = sanitizeResumeSpot(readDirty)
  assert.equal(sanitized.relocated, true)
  assert.equal(isUnsafeStairwellSpot(sanitized.spot.x, sanitized.spot.z), false)
  saveMpSpot(sanitized.spot, s, 7000, 'glol.soloSpot')
  const readClean = readMpSpot(s, 8000, 'glol.soloSpot')
  assert.ok(readClean && !isUnsafeStairwellSpot(readClean.x, readClean.z))
})
