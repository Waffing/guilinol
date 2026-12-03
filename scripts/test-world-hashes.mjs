import assert from 'node:assert/strict'
import {mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import test from 'node:test'
import vm from 'node:vm'
import {hashWorld,hashedName as buildName,rewriteEntries} from './hash-world.mjs'
import {fetchWorld,hashedName,registerWorldHashes,worldUrl} from '../web/src/world-url.ts'

function build(t,tile='tile'){
  const dist=mkdtempSync(join(tmpdir(),'world-hash-')),put=(file,text)=>writeFileSync(join(dist,file),text)
  t.after(()=>rmSync(dist,{recursive:true}))
  for(const dir of ['world','world/roads','world/parts','sw'])mkdirSync(join(dist,dir))
  put('world/1_2.glc',tile);put('world/1_2.trees','trees');put('world/atlas.bin','atlas');put('world/opening.bin','open')
  put('world/roads/-1_0.json.gz','road');put('world/roads/cells.json','[]');put('world/parts/1_2.0123456789ab.json.gz','part')
  put('world/manifest.json',JSON.stringify({version:4,chunks:[{x:0,z:0,file:'1_2.glc'}]}))
  put('index.html','<title>x</title><link rel="preload" href="./world/opening.bin" id="opening-terrain">')
  put('precache-manifest.json','{"core":["/world/manifest.json","/world/opening.bin"],"tiles":["/world/1_2.glc"]}')
  put('sw/abc',`const A=["/world/1_2.glc","/world/manifest.json"];const H=/*__WORLD_MANIFEST__*/''`)
  return dist
}

test('client and build agree on names, and every named file exists with the same bytes',t=>{
  const dist=build(t),{names}=hashWorld(dist)
  assert.equal(names.size,7)
  for(const [file,hash] of names){
    assert.equal(hashedName(file,hash),buildName(file,hash))
    assert.deepEqual(readFileSync(join(dist,'world',buildName(file,hash))),readFileSync(join(dist,'world',file)))
  }
  assert.equal(names.get('1_2.glc'),names.get('1_2.trees'))
  assert.deepEqual(Object.keys(JSON.parse(readFileSync(join(dist,'world/manifest.json'))).hashes),['atlas.bin','opening.bin','roads/'])
  assert.equal(buildName('roads/-1_0.json.gz','01234567'),'roads/-1_0.01234567.json.gz')
  registerWorldHashes(JSON.parse(readFileSync(join(dist,'world/manifest.json'))))
  for(const file of ['1_2.glc','1_2.trees','atlas.bin','roads/-1_0.json.gz'])assert.equal(worldUrl(file),'./world/'+buildName(file,names.get(file)))
  assert.equal(hashWorld(dist),null,'second run must not hash the hashed names')
})
test('a changed tile changes the manifest name; unchanged files keep theirs',t=>{
  const a=hashWorld(build(t)).names,b=hashWorld(build(t,'other')).names
  assert.notEqual(a.get('1_2.glc'),b.get('1_2.glc'));assert.notEqual(a.get('manifest.json'),b.get('manifest.json'))
  assert.equal(a.get('atlas.bin'),b.get('atlas.bin'))
})
test('entry page, precache list and worker point at the hashed names',t=>{
  const dist=build(t),{names}=hashWorld(dist),text=file=>readFileSync(join(dist,file),'utf8')
  rewriteEntries(dist,names)
  assert.ok(text('index.html').includes(`./world/opening.${names.get('opening.bin')}.bin`))
  assert.ok(text('index.html').includes(`"manifest.json":"${names.get('manifest.json')}"`))
  assert.ok(text('precache-manifest.json').includes(`/world/1_2.${names.get('1_2.glc')}.glc`))
  assert.ok(text('sw/abc').includes(`H="${names.get('manifest.json')}"`)&&text('sw/abc').includes('"/world/manifest.json"'))
})
test('requests use the manifest hashes and fall back to the plain name only on 404',async t=>{
  assert.equal(worldUrl('5_5.glc'),'./world/5_5.glc')
  registerWorldHashes({chunks:[{file:'5_5.glc'}],tileHashes:Buffer.from('aaaaaaaa','hex').toString('base64'),hashes:{'roads/':'bbbbbbbb'}})
  assert.equal(worldUrl('5_5.trees'),'./world/5_5.aaaaaaaa.trees');assert.equal(worldUrl('roads/cells.json'),'./world/roads/cells.bbbbbbbb.json')
  const real=globalThis.fetch,seen=[];t.after(()=>{globalThis.fetch=real})
  let status=404
  globalThis.fetch=async url=>{seen.push(url);return new Response('x',{status:/aaaaaaaa/.test(url)?status:200})}
  assert.equal((await fetchWorld('5_5.glc')).status,200);assert.deepEqual(seen,['./world/5_5.aaaaaaaa.glc','./world/5_5.glc'])
  status=503;seen.length=0
  assert.equal((await fetchWorld('5_5.glc')).status,503);assert.equal(seen.length,1)
})

test('successive workers share unchanged tiles, discard changed and removed tiles, and pass through 404',async()=>{
  const origin='https://x.test',store=new Map(),net=[]
  const cache={match:async key=>store.get(key.url??key)?.clone(),put:async(key,r)=>{store.set(key.url??key,r)},
    delete:async key=>store.delete(key.url??key),keys:async()=>[...store.keys()].filter(k=>k.startsWith('http')).map(url=>({url}))}
  let reply
  const slots=['aaaaaaaa','b5544b97','cccccccc']
  const manifest=n=>{const chunks=(n===1?['1_2','3_59','4_5']:['1_2','3_59']).map(id=>({file:id+'.glc'}))
    const tileHashes=Buffer.from((n===1?slots:['dddddddd',slots[1]]).join(''),'hex').toString('base64')
    const r=new Response(JSON.stringify({version:4,chunks,tileHashes,n}),{headers:{'content-type':'application/json'}});Object.defineProperty(r,'type',{value:'basic'});const c=r.clone.bind(r);r.clone=()=>{const x=c();Object.defineProperty(x,'type',{value:'basic'});return x};return r}
  const caches={open:async name=>{assert.equal(name,'glol-world-v1');return cache},keys:async()=>[],match:async()=>undefined}
  function worker(hash){
    const handlers={},self={location:{origin},addEventListener:(type,run)=>{handlers[type]=run},clients:{},registration:{}}
    const source=readFileSync(new URL('../web/sw.js',import.meta.url),'utf8').replace("/*__WORLD_MANIFEST__*/''",JSON.stringify(hash))
    vm.runInNewContext(source,{self,caches,atob,fetch:async request=>{net.push(new URL(request.url).pathname);return reply()},Response,Request,Headers,URL,Blob,DecompressionStream,TextDecoder,DataView,Uint8Array,setTimeout,console})
    return path=>new Promise((ok,no)=>handlers.fetch({request:new Request(origin+path),respondWith:p=>Promise.resolve(p).then(ok,no),waitUntil(){}}))
  }
  let ask=worker('11111111')
  reply=()=>manifest(1)
  assert.equal((await (await ask('/world/manifest.11111111.json')).json()).n,1)
  store.set(origin+'/world/1_2.aaaaaaaa.glc',new Response('old'))
  store.set(origin+'/world/3_59.b5544b97.glc',new Response('visited'))
  store.set(origin+'/world/4_5.cccccccc.glc',new Response('removed'))
  assert.equal((await (await ask('/world/manifest.11111111.json')).json()).n,1);assert.equal(net.length,1)
  assert.ok(store.has(origin+'/world/1_2.aaaaaaaa.glc'))
  reply=()=>manifest(2)
  ask=worker('22222222')
  assert.equal((await (await ask('/world/manifest.22222222.json')).json()).n,2)
  assert.ok(!store.has(origin+'/world/1_2.aaaaaaaa.glc'));assert.ok(store.has(origin+'/world/manifest.json'))
  assert.ok(!store.has(origin+'/world/4_5.cccccccc.glc'))
  assert.equal(await (await ask('/world/3_59.b5544b97.glc')).text(),'visited');assert.equal(net.length,2)
  reply=()=>new Response('',{status:404})
  assert.equal((await ask('/world/manifest.33333333.json')).status,404)
  assert.equal(store.get(origin+'/world/manifest.json').headers.get('x-world-hash'),'22222222')
})
