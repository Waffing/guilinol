import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {test} from 'node:test'
import {runInNewContext} from 'node:vm'
import {loadPageChunk} from '../web/src/lib/chunk-recovery.ts'

test('uncontrolled page retries a transient import once; controlled page leaves it to SW', async () => {
  for (const controlled of [true,false]) {
    let calls = 0
    const result = loadPageChunk(async () => {
      if (++calls === 1) throw new TypeError('Importing a module script failed.')
      return 'ok'
    },controlled, async ms => assert.equal(ms,250))
    if (controlled) await assert.rejects(result); else assert.equal(await result,'ok')
    assert.equal(calls,controlled ? 1 : 2)
  }
})

const script = readFileSync(new URL('../web/sw.js', import.meta.url),'utf8')
const request = new Request('https://glol.example/assets/main.js')
test('retry one transient chunk failure after backoff, propagate second failure', async () => {
  const load = runInNewContext(script+';fetchShell',{self:{addEventListener(){}}, URL})
  for (const succeeds of [true,false]) {
    const delays = []; let calls = 0
    const result = load(request, async () => {
      if (++calls === 2 && succeeds) return new Response('ok')
      throw new TypeError('offline')
    }, ms => delays.push(ms))
    if (succeeds) assert.equal(await (await result).text(),'ok')
    else await assert.rejects(result,/offline/)
    assert.equal(calls,2); assert.deepEqual(delays,[250])
  }
})
test('unreadable asset cache falls through to network', async () => {
  const handlers = {}; let result; let calls = 0
  const cache = {match:async()=>{throw new DOMException('read','NotReadableError')},put:async()=>{}}
  runInNewContext(script,{self:{location:new URL(request.url),addEventListener:(name,handler)=>handlers[name]=handler},
    URL,caches:{open:async()=>cache},fetch:async()=>{calls++;return new Response('network')}})
  handlers.fetch({request,respondWith:promise=>{result=promise}})
  assert.equal(await (await result).text(),'network'); assert.equal(calls,1)
})
