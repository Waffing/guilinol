import assert from 'node:assert/strict'
import test from 'node:test'
import {randomUUID} from 'node:crypto'
import {validate,receive} from '../server/telemetry.mjs'
import {Histogram,route} from '../server/perf-monitor.mjs'
import {resolveClientIp} from '../server/client-ip.mjs'
import {resolveClientIp as resolveRtClientIp} from '../rt/client-ip.mjs'
import {createPerfCache} from '../server/perf-cache.mjs'
import {database,isReadOnlySql} from '../server/postgres.mjs'
const batch=()=>({sid:randomUUID(),context:{device:'desktop'},rows:[{kind:'window',fps:60,grid:'-3,2',mode:'fly'}]})
test('bounded minute histogram',()=>{
  const h=new Histogram()
  assert.equal(h.percentile(.5),null)
  for(let i=1;i<=100;i++)h.add(i)
  assert.ok(h.percentile(.5)>=50&&h.percentile(.5)<55)
  assert.ok(h.percentile(.95)>=95&&h.percentile(.95)<105)
  assert.equal(h.count,100)
})
test('bounded routes omit player supplied identifiers',()=>{
  assert.equal(route('/api/feedback/example/photos/5'),'/api/feedback/:id/photos/:n')
  assert.equal(route('/api/me'),'/api/me')
  assert.equal(route('/api/admin/mp/gameplay'),'/api/admin/mp/gameplay')
  assert.equal(route('/api/admin/mp/activities'),'/api/admin/mp/activities')
  assert.equal(route('/api/admin/chat/settings'),'/api/admin/chat/settings')
  assert.equal(route('/api/admin/users/abc-123/role'),'/api/admin/users/:id/role')
  assert.equal(route('/api/admin/signups'),'/api/admin/signups')
  assert.equal(route('/api/secret'),'/api/other')
})
test('payload validation excludes identity, URLs and unsupported coordinates',()=>{
  assert.ok(validate(batch()))
  for(const extra of [{email:'a@b.com'},{x:21},{ms:-1},{count:'6'},{grid:'1.2,3'}])
    assert.equal(validate({...batch(),rows:[{kind:'window',...extra}]}),false)
})
test('bounded stream rejects oversized body before SQL',async()=>{
  const request=new Request('http://localhost/api/t',{method:'POST',body:'a'.repeat(4097)})
  assert.equal((await receive(request,null,'http://localhost')).status,413)
})
test('collision timeout accepts bounded landmark IDs, including tile-only waits',()=>{
  // IDOK-846 entry stall row: worst stall, total and the phase it happened in
  assert.equal(validate({...batch(),rows:[{kind:'entryStall',ms:2400,total:5100,phase:'landWarm',mode:'walk'}]}),true)
  assert.equal(validate({...batch(),rows:[{kind:'entryStall',ms:0,total:0,phase:'none'}]}),true)
  assert.equal(validate({...batch(),rows:[{kind:'entryStall',ms:10,total:10,phase:'<script>'}]}),false)
  const valid=value=>validate({...batch(),rows:[{kind:'collisionTimeout',ms:60005,missingLandmarks:value}]})
  for(const ids of ['','jingjiang','jingjiang,wangcheng_teaching'])assert.equal(valid(ids),true)
  for(const ids of [['jingjiang'],'https://example.org',Array(13).fill('a').join(',')])assert.equal(valid(ids),false)
})
test('receiver inserts one batch with trusted client_ip and node_ip outside event payload',async()=>{
  const message=batch(),calls=[]
  const db={async query(sql,args){calls.push({sql,args})}}
  const request=new Request('http://localhost/api/t',{method:'POST',headers:{Origin:'http://localhost','CF-Connecting-IP':'192.0.2.10','CF-IPCountry':'CN'},body:JSON.stringify(message)})
  assert.equal((await receive(request,db,'http://localhost',{remoteAddr:'127.0.0.1'})).status,204)
  assert.equal(calls.length,1)
  const [{args}]=calls
  assert.equal(args[0],'192.0.2.10')
  assert.equal(args[2],message.sid)
  assert.equal(args[7],'CN')
  assert.deepEqual(args[8],message.context)
  assert.deepEqual(JSON.parse(args[9]),message.rows)
  assert.equal(args[10],'192.0.2.10')
  assert.equal(args[11],'127.0.0.1')
})
test('receiver rejects forged forwarded headers from untrusted remote_addr and falls back on invalid literals',async()=>{
  const message=batch(),calls=[]
  const db={async query(sql,args){calls.push({sql,args})}}
  // 不可信直连对端伪造 X-Forwarded-For / CF-Connecting-IP / CF-IPCountry：全部忽略，退回 remoteAddr
  const forged=new Request('http://localhost/api/t',{method:'POST',headers:{Origin:'http://localhost','CF-Connecting-IP':'202.103.225.68','X-Real-IP':'202.103.225.68','X-Forwarded-For':'202.103.225.68, 111.223.13.41','CF-IPCountry':'US'},body:JSON.stringify(message)})
  assert.equal((await receive(forged,db,'http://localhost',{remoteAddr:'198.51.100.99'})).status,204)
  assert.equal(calls[0].args[0],'198.51.100.99')
  assert.equal(calls[0].args[7],null)
  assert.equal(calls[0].args[10],'198.51.100.99')
  assert.equal(calls[0].args[11],'198.51.100.99')

  // 可信代理但头里是非法 IP 字面量：退回 remoteAddr
  const invalid=new Request('http://localhost/api/t',{method:'POST',headers:{Origin:'http://localhost','X-Real-IP':'not-an-ip','X-Forwarded-For':'192.0.2.1:8080'},body:JSON.stringify(message)})
  assert.equal((await receive(invalid,db,'http://localhost',{remoteAddr:'10.42.0.8'})).status,204)
  assert.equal(calls[1].args[0],'10.42.0.8')
  assert.equal(calls[1].args[10],'10.42.0.8')
  assert.equal(calls[1].args[11],'10.42.0.8')

  // CDN -> Traefik/nginx：x-real-ip 为真实客户端 IP，x-forwarded-for 带 CDN 节点 IP
  const cdn=new Request('http://localhost/api/t',{method:'POST',headers:{Origin:'http://localhost','X-Real-IP':'202.103.225.68','X-Forwarded-For':'202.103.225.68, 111.223.13.41'},body:JSON.stringify(message)})
  assert.equal((await receive(cdn,db,'http://localhost',{remoteAddr:'10.42.0.8'})).status,204)
  assert.equal(calls[2].args[0],'202.103.225.68')
  assert.equal(calls[2].args[10],'202.103.225.68')
  assert.equal(calls[2].args[11],'111.223.13.41')
})
test('receiver falls back gracefully when perf_event lacks client_ip/node_ip columns (42703)',async()=>{
  const message=batch(),calls=[]
  const db={async query(sql,args){
    calls.push({sql,args})
    if(sql.includes('client_ip'))throw Object.assign(new Error('column missing'),{code:'42703'})
  }}
  const request=new Request('http://localhost/api/t',{method:'POST',headers:{Origin:'http://localhost','X-Real-IP':'202.103.225.68'},body:JSON.stringify(message)})
  assert.equal((await receive(request,db,'http://localhost',{remoteAddr:'127.0.0.1'})).status,204)
  assert.equal(calls.length,2)
  assert.equal(calls[1].args.length,10)
  assert.equal(calls[1].args[0],'202.103.225.68')
})
test('client-ip resolver priority, trusted proxy CIDRs, and rt parity',()=>{
  for(const resolve of [resolveClientIp,resolveRtClientIp]){
    assert.deepEqual(
      resolve({'cf-connecting-ip':'202.103.225.68','x-real-ip':'198.51.100.1','x-forwarded-for':'111.223.13.41'},'::ffff:10.42.0.5'),
      {clientIp:'202.103.225.68',nodeIp:'111.223.13.41',trusted:true},
    )
    assert.deepEqual(
      resolve({'x-real-ip':'202.103.225.68','x-forwarded-for':'111.223.13.41'},'127.0.0.1'),
      {clientIp:'202.103.225.68',nodeIp:'111.223.13.41',trusted:true},
    )
    assert.deepEqual(
      resolve({'x-forwarded-for':'202.103.225.68, 111.223.13.41'},'43.248.12.3',{trustedProxies:'43.248.0.0/16'}),
      {clientIp:'202.103.225.68',nodeIp:'43.248.12.3',trusted:true},
    )
    assert.deepEqual(
      resolve({'x-forwarded-for':'202.103.225.68','x-real-ip':'202.103.225.68'},'198.51.100.55'),
      {clientIp:'198.51.100.55',nodeIp:'198.51.100.55',trusted:false},
    )
    assert.deepEqual(
      resolve({'x-forwarded-for':'bad, 202.103.225.68'},'127.0.0.1'),
      {clientIp:'127.0.0.1',nodeIp:'202.103.225.68',trusted:true},
    )
    // 生产 Traefik 覆盖头场景：remote 为内网，cf-connecting-ip / x-real-ip / xff 均为同一个 CDN 节点 IP
    assert.deepEqual(
      resolve({'cf-connecting-ip':'43.248.185.1','x-real-ip':'43.248.185.1','x-forwarded-for':'43.248.185.1'},'127.0.0.1'),
      {clientIp:'43.248.185.1',nodeIp:'43.248.185.1',trusted:true},
    )
    // XFF 只有内网跳时，nodeIp 回退到非内网的 x-real-ip
    assert.deepEqual(
      resolve({'cf-connecting-ip':'202.103.225.68','x-real-ip':'43.248.185.1','x-forwarded-for':'10.42.10.1'},'127.0.0.1'),
      {clientIp:'202.103.225.68',nodeIp:'43.248.185.1',trusted:true},
    )
    assert.deepEqual(
      resolve({'cf-connecting-ip':'202.103.225.68','x-real-ip':'10.42.10.1','x-forwarded-for':'10.42.10.1'},'127.0.0.1'),
      {clientIp:'202.103.225.68',nodeIp:'127.0.0.1',trusted:true},
    )
    // CDNFly 链路：x-real-ip 被改写成本节点地址，真实客户端 IP 走自定义头 X-Client-IP，必须优先采信
    assert.deepEqual(
      resolve({'x-client-ip':'202.103.225.68','x-real-ip':'103.45.143.210','x-forwarded-for':'103.45.143.210'},'127.0.0.1'),
      {clientIp:'202.103.225.68',nodeIp:'103.45.143.210',trusted:true},
    )
    // 没有自定义头时退回 x-real-ip（Cloudflare/直连场景保持原行为）
    assert.deepEqual(
      resolve({'x-real-ip':'202.103.225.68','x-forwarded-for':'111.223.13.41'},'127.0.0.1'),
      {clientIp:'202.103.225.68',nodeIp:'111.223.13.41',trusted:true},
    )
  }
})
test('perf cache deduplicates concurrent queries, canonicalizes param order, and serves hits/stale within ms',async()=>{
  let clock=1000000,calls=0
  const cache=createPerfCache({
    now:()=>clock,
    ttlMs:120000,
    staleMs:900000,
    runPerfQuery:async(path,params)=>{
      calls++
      await new Promise(r=>setTimeout(r,20))
      return Response.json({path,from:params.get('from'),calls})
    },
  })
  const p1=new URLSearchParams({from:'2026-11-24T00:00:00Z',to:'2026-11-25T00:00:00Z'})
  const p2=new URLSearchParams({to:'2026-11-25T00:00:00Z',from:'2026-11-24T00:00:00Z'})
  // 并发同 key（参数顺序不同）只打 1 次库
  const [r1,r2]=await Promise.all([cache('admin/overview',p1),cache('admin/overview',p2)])
  assert.equal(calls,1)
  assert.deepEqual(await r1.json(),await r2.json())
  // 缓存命中
  const t0=performance.now()
  const r3=await cache('admin/overview',p2)
  assert.ok(performance.now()-t0<50)
  assert.equal((await r3.json()).calls,1)
  // 过期但在 stale 窗口内：立即返回旧值并在后台刷新
  clock+=125000
  const r4=await cache('admin/overview',p1)
  assert.equal((await r4.json()).calls,1)
  await new Promise(r=>setTimeout(r,40))
  assert.equal(calls,2)
  const r5=await cache('admin/overview',p1)
  assert.equal((await r5.json()).calls,2)
})
test('admin aggregate rejects invalid dimensions and ranges before querying',async()=>{
  const {queryPerf}=await import('../server/telemetry.mjs')
  for(const query of ['group=unexpected','metric=unknown','to=invalid','from=2025-01-02&to=2025-01-01']){
    const response=await queryPerf(null,'admin/perf',new URLSearchParams(query))
    assert.equal(response.status,400)
  }
})
test('anonymous session context and event schemas',()=>{
  const context={vid:randomUUID(),firstDay:'2026-11-22',language:'zh',referrer:'search',maxTextureSize:8192,webgl2:1}
  const rows=[{kind:'vitals',cls:0},{kind:'session',total:42,walkMeters:10,walkSeconds:4},{kind:'error',count:1,errorKind:'error',signature:'deadbeef'},
    {kind:'error',count:1,errorKind:'script',signature:'feedface'},
    {kind:'retry',category:'landmark'},{kind:'failure',category:'chunk'},{kind:'funnel',step:'feedbackSuccess'},
    {kind:'funnel',step:'manifestReady',ms:640},{kind:'funnel',step:'landmarkReady',ms:1820},{kind:'funnel',step:'firstChunk',ms:2190}]
  assert.ok(validate({...batch(),context,rows}))
  for(const playMode of ['tour','solo']) assert.ok(validate({...batch(),context,rows:[{kind:'session',total:42,playMode}]}))
  const error={kind:'error',count:1,errorKind:'error',signature:'deadbeef'}
  assert.ok(validate({...batch(),context,rows:[{...error,message:'TypeError: 无法读取 x',stack:'main-a1.js:1:2|stream-b.js:30:4'}]}))
  for(const bad of [{message:'a\nb'},{message:'\ud800'},{message:'x'.repeat(161)},{stack:'at f (https://x/a.js:1:2)'},{stack:Array(6).fill('a.js:1:2').join('|')}])
    assert.equal(validate({...batch(),context,rows:[{...error,...bad}]}),false)
  for(const row of [{kind:'session',total:42,playMode:'other'},{kind:'error',count:1,signature:'main.js:42'},{kind:'funnel',step:'admin@example.test'},{kind:'funnel',ms:100},{kind:'funnel',step:'manifestReady',ms:-5}])
    assert.equal(validate({...batch(),context,rows:[row]}),false)
})
test('admin funnel returns four loading stages followed by playable and account/feedback steps',async()=>{
  const {analytics}=await import('../server/admin-analytics.mjs')
  const db={async query(){return {rows:[{step:'manifestReady',sessions:10},{step:'landmarkReady',sessions:9},{step:'firstChunk',sessions:8},{step:'playable',sessions:7},{step:'loginOpen',sessions:5}]}}}
  const res=await analytics(db,'admin/funnel',new URLSearchParams({from:'2026-11-28T00:00:00Z',to:'2026-11-29T00:00:00Z'}))
  assert.equal(res.status,200)
  const items=await res.json()
  assert.deepEqual(items.map(r=>r.step),['manifestReady','landmarkReady','firstChunk','playable','loginOpen','loginSuccess','feedbackOpen','feedbackSuccess'])
  assert.deepEqual(items.slice(0,5).map(r=>r.sessions),[10,9,8,7,5])
})
test('postgres read-only queries skip BEGIN and global advisory lock while writes stay serialized',async()=>{
  assert.equal(isReadOnlySql('SELECT id FROM users WHERE id=?'),true)
  assert.equal(isReadOnlySql("  WITH t AS (SELECT 'UPDATE' AS label) SELECT * FROM t"),true)
  assert.equal(isReadOnlySql('UPDATE users SET role=? WHERE id=?'),false)
  assert.equal(isReadOnlySql('WITH x AS (UPDATE users SET role=? RETURNING id) SELECT * FROM x'),false)
  assert.equal(isReadOnlySql('SELECT * FROM users FOR UPDATE'),false)
  assert.equal(isReadOnlySql("SELECT nextval('users_uid_seq')"),false)

  const poolQueries=[],clientQueries=[]
  const fakePool={
    async query(sql,args){poolQueries.push({sql,args});return {rows:[{id:'u1',rowid:1}],rowCount:1,command:'SELECT'}},
    async connect(){
      return {
        async query(sql,args){clientQueries.push({sql,args});return {rows:[],rowCount:1,command:sql.startsWith('SELECT')?'SELECT':'UPDATE'}},
        release(){},
      }
    },
  }
  const db=database(fakePool)
  const [r1,r2]=await db.batch([db.prepare('SELECT id FROM users WHERE id=?').bind('u1'),db.prepare('SELECT count(*) n FROM users')])
  assert.equal(r1.results[0].id,'u1')
  assert.equal('rowid' in r1.results[0],false)
  assert.equal(r2.results.length,1)
  assert.equal(poolQueries.length,2)
  assert.equal(clientQueries.length,0)

  await db.batch([db.prepare('UPDATE users SET nickname=? WHERE id=?').bind('新名字','u1')])
  assert.equal(clientQueries[0].sql,'BEGIN')
  assert.ok(clientQueries[1].sql.includes('pg_advisory_xact_lock(907071)'))
  assert.equal(clientQueries.at(-1).sql,'COMMIT')
})
test('perf cache deduplicates breakdown p50/p95 keys, caches live/stats/mp, and supports invalidate',async()=>{
  let calls=0
  const cache=createPerfCache({
    ttlMs:60000,
    staleMs:120000,
    runPerfQuery:async(path,params)=>{calls++;return Response.json({path,metric:params.get('metric'),calls})},
  })
  const b1=await cache('admin/breakdown',new URLSearchParams({dim:'device',metric:'chunk.p50'}))
  const b2=await cache('admin/breakdown',new URLSearchParams({dim:'device',metric:'chunk.p95'}))
  assert.equal(calls,1)
  assert.deepEqual(await b1.json(),await b2.json())

  let statCalls=0
  const runStats=async()=>{statCalls++;return Response.json({n:statCalls})}
  assert.equal((await (await cache('admin/stats',new URLSearchParams(),runStats)).json()).n,1)
  assert.equal((await (await cache('admin/stats',new URLSearchParams(),runStats)).json()).n,1)
  cache.invalidate('admin/stats?')
  assert.equal((await (await cache('admin/stats',new URLSearchParams(),runStats)).json()).n,2)
})
test('admin/perf/server summary=1 downsamples series and aggregates routes while default keeps raw items',async()=>{
  const {queryPerf}=await import('../server/telemetry.mjs')
  const t0=new Date('2026-11-24T00:00:00Z'),t1=new Date('2026-11-24T00:05:00Z'),t2=new Date('2026-11-24T01:00:00Z')
  const fakePool={
    async query(){
      return {rows:[
        {minute:t0,sample:{cpuCores:0.2,rss:100,loopP99:5,pgP95:10,routes:[{route:'/api/me',count:10,errors:0,p95:8,p99:12}]}},
        {minute:t1,sample:{cpuCores:0.6,rss:120,loopP99:15,pgP95:25,routes:[{route:'/api/me',count:5,errors:1,p95:18,p99:30}]}},
        {minute:t2,sample:{cpuCores:0.4,rss:110,loopP99:8,pgP95:12,routes:[{route:'/api/admin/mp',count:20,errors:0,p95:40,p99:55}]}},
      ]}
    },
  }
  const base='from=2026-11-24T00:00:00Z&to=2026-11-25T00:00:00Z'
  const raw=await (await queryPerf(fakePool,'admin/perf/server',new URLSearchParams(base))).json()
  assert.equal(raw.items.length,3)

  const sum=await (await queryPerf(fakePool,'admin/perf/server',new URLSearchParams(base+'&summary=1'))).json()
  assert.equal(sum.summary,true)
  assert.equal(sum.count,3)
  assert.equal('items' in sum,false)
  assert.equal(sum.series.cpuCores.length,2)
  assert.equal(sum.series.cpuCores[0].v,0.6)
  assert.equal(sum.routes[0].route,'/api/admin/mp')
  assert.deepEqual(sum.routes[1],{route:'/api/me',count:15,errors:1,p95:18,p99:30})
})
test('loading deep-link whitelist, no-fake-verify guard, and SW .glc/.glb truncation checks',async()=>{
  const {readFileSync}=await import('node:fs')
  const {gzipSync}=await import('node:zlib')
  const html=readFileSync(new URL('../web/index.html',import.meta.url),'utf8')
  const deeplinkTs=readFileSync(new URL('../web/src/deeplink.ts',import.meta.url),'utf8')
  const tsMatch=deeplinkTs.match(/DEEP_LINK_KEYS\s*=\s*\[([^\]]+)\]/)
  const htmlMatch=html.match(/\/\*__DEEP_LINK_KEYS__\*\/(\[[^\]]+\])/)
  assert.ok(tsMatch&&htmlMatch,'DEEP_LINK_KEYS must exist in both deeplink.ts and index.html')
  const tsKeys=JSON.parse('['+tsMatch[1].replace(/'/g,'"')+']')
  const htmlKeys=JSON.parse(htmlMatch[1])
  assert.deepEqual(htmlKeys,tsKeys)
  for(const nonDeep of ['?code=test','?mifen=1','?fly=1','?xxg=1','?szj=1','']){
    const p=new URLSearchParams(nonDeep)
    assert.equal(htmlKeys.some(k=>p.has(k)),false,nonDeep)
  }
  for(const deep of ['?verify','?solo=1','?cam=foot','?spawn=zhengyang','?mode=walk','?view=x','?feedback=1','?play=1','?slot=0']){
    const p=new URLSearchParams(deep)
    assert.equal(htmlKeys.some(k=>p.has(k)),true,deep)
  }

  const loadingTs=readFileSync(new URL('../web/src/ui/loading.ts',import.meta.url),'utf8')
  assert.equal(/\bverify\b/.test(loadingTs),false,'loading.ts must not branch on ?verify')
  const worldTs=readFileSync(new URL('../web/src/world.ts',import.meta.url),'utf8')
  assert.equal(worldTs.includes('fetchAsset(tile.file,signal,undefined,0)'),false,'world.ts must keep fast retries on .glc')

  const swSrc=readFileSync(new URL('../web/sw.js',import.meta.url),'utf8')
  const fnMatch=swSrc.match(/async function validWorldBytes\(buf, pathname\) \{[\s\S]*?\n\}/)
  assert.ok(fnMatch,'validWorldBytes must exist in sw.js')
  const validWorldBytes=new Function('return ('+fnMatch[0]+')')()

  // Construct minimal valid GL04 buffer (vertices=0, count=0, collision=2 "[]", imageBytes=0, triangles=0 => 24+8450+8450+2 = 16926 B)
  const gl04=new ArrayBuffer(24+8450+8450+2)
  const dv=new DataView(gl04)
  dv.setUint32(0,0x474c3034,false)
  dv.setUint32(12,2,true)
  new Uint8Array(gl04,24+16900,2).set([0x5b,0x5d])
  assert.equal(await validWorldBytes(gl04,'/world/t.glc'),true)
  assert.equal(await validWorldBytes(gl04.slice(0,gl04.byteLength-4),'/world/t.glc'),false)

  const gz=gzipSync(Buffer.from(gl04))
  const gzBuf=gz.buffer.slice(gz.byteOffset,gz.byteOffset+gz.byteLength)
  assert.equal(await validWorldBytes(gzBuf,'/world/t.glc'),true)
  const truncatedGz=gzBuf.slice(0,gzBuf.byteLength-10)
  assert.equal(new Uint8Array(truncatedGz)[0],0x1f)
  assert.equal(await validWorldBytes(truncatedGz,'/world/t.glc'),false)

  const glb=new ArrayBuffer(20)
  const gdv=new DataView(glb)
  gdv.setUint32(0,0x676c5446,false)
  gdv.setUint32(4,2,true)
  gdv.setUint32(8,20,true)
  assert.equal(await validWorldBytes(glb,'/landmarks/a.glb'),true)
  assert.equal(await validWorldBytes(glb.slice(0,16),'/landmarks/a.glb'),false)
})
test('systems rows carry the twelve per-system p95 fields and nothing else',async()=>{
  const {systemKeys,metrics}=await import('../server/telemetry.mjs')
  assert.equal(systemKeys.length,12)
  const row={kind:'systems',mode:'walk',grid:'-3,2',...Object.fromEntries(systemKeys.map((k,i)=>[k,i/10]))}
  const ok=batch();ok.rows=[row]
  assert.equal(validate(ok),true)
  for(const bad of [{...row,unknown:1},{...row,render:-0.1},{...row,fps:60},{kind:'systems',mode:'walk'}]){
    const b=batch();b.rows=[bad];assert.equal(validate(b),false,JSON.stringify(bad))
  }
  const mixed=batch();mixed.rows=[{kind:'window',fps:60,render:3}]
  assert.equal(validate(mixed),false)
  assert.deepEqual(metrics['system.render'],['systems','render'])
})
