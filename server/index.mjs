import {smokeDefaults,validRules} from '../lib/smoke.ts'
import {gfxDefaults,validGfx} from '../lib/gfx.ts'
import {normalizeScreen,validScreenUpdate} from '../lib/square-screen.ts'
import {serve} from '@hono/node-server'
import {timingSafeEqual} from 'node:crypto'
import pg from 'pg'
import {monitor} from './perf-monitor.mjs'
import {analytics} from './admin-analytics.mjs'
import {receive,queryPerf} from './telemetry.mjs'
import {onRequest} from '../functions/api/[[path]].ts'
import {withSentry} from './sentry.mjs'
import {database, measuredConnections} from './postgres.mjs'
import {bucket} from './bucket.mjs'
import {cardRoutes} from './update-cards.mjs'
import {createReadiness} from './readiness.mjs'
import {presence, mpPresence} from './live.mjs'
import {multiplayer} from './mp-admin.mjs'
import {createCheatCaptureService} from './cheat-captures.mjs'
import {npcDefaults,validNpc} from '../lib/npc.ts'
import {resolveClientIp} from './client-ip.mjs'
import {createPerfCache} from './perf-cache.mjs'
import {fishingStore} from './fishing.mjs'
import {helicopterStore} from './helicopter.mjs'
import {createEconomy} from './economy.mjs'
import {ownershipCatalog,ownershipStore} from './ownership.mjs'
import {traceRoutes} from './trace-routes.mjs'
import {createWeatherService, createZoneService, zonesPayload} from './weather.mjs'

crypto.subtle.timingSafeEqual = (left,right) => left.byteLength===right.byteLength && timingSafeEqual(left,right)
// 连接/查询都有上限：卡住的查询不能长期占着 5 连接的池子
// 后台首屏会同时发十几条聚合查询；pool 只给 5 条连接时它们要排队，光排队就能把首屏拖到几秒。
// Postgres max_connections=100，这里给 12 条足够。
// 慢查询不能再把请求打成 500：24h 总览单次就要 12-20s，15s 超时正好卡在边缘，
// 抖动一下越线就抛 «Query read timeout»，前端显示「服务暂时不可用」。
const pool=new pg.Pool({connectionString:process.env.DATABASE_URL,max:Number(process.env.PG_POOL_MAX||12),connectionTimeoutMillis:3000,query_timeout:Number(process.env.PG_QUERY_TIMEOUT||45000),idleTimeoutMillis:30000})
// 空闲连接被服务端断开（postgres 重启/维护）时 pg.Pool 会 emit 'error'，不监听就整个进程崩溃
pool.on('error',error=>console.error('postgres idle client error',error.code??error.message))
const readiness=createReadiness({query:sql=>pool.query(sql)})
let warmAdminCache=()=>{}
const metrics=monitor(pool,{onHourlyReady:()=>warmAdminCache()})
const connections=measuredConnections(pool,metrics)
const runPerfQuery = (path, params) => (path.startsWith('admin/perf') ? queryPerf : analytics)(connections, path, params)
const cachedPerfQuery = createPerfCache({ runPerfQuery })
const mp=multiplayer(pool,process.env,{cache:cachedPerfQuery})
let warming=false
warmAdminCache=()=>{
  if(warming||process.env.ADMIN_WARMUP==='0')return
  warming=true
  const snap=300000
  const toMs=Math.ceil(Date.now()/snap)*snap
  const from=new Date(toMs-86400e3).toISOString(),to=new Date(toMs).toISOString()
  // 后台首屏 24h 常用查询提前预热进内存缓存，管理员首开页面直接命中
  Promise.allSettled([
    cachedPerfQuery('admin/live',new URLSearchParams()),
    cachedPerfQuery('admin/overview',new URLSearchParams({from,to})),
    cachedPerfQuery('admin/timeseries',new URLSearchParams({from,to,metric:'visitors',bucket:'1h'})),
    cachedPerfQuery('admin/timeseries',new URLSearchParams({from,to,metric:'sessions',bucket:'1h'})),
    cachedPerfQuery('admin/funnel',new URLSearchParams({from,to})),
  ]).finally(()=>{warming=false})
}
const warmTimer=setInterval(()=>warmAdminCache(),120000)
warmTimer.unref()
const readNpc=async()=> (await pool.query('select settings from npc_settings where singleton')).rows[0]?.settings??npcDefaults
async function npcAdmin(request){
  if(request.method==='GET')return json(await readNpc())
  if(request.method!=='POST')return json({error:'method'},405)
  const rules=await request.json().catch(()=>null)
  if(!validNpc(rules))return json({error:'invalid NPC settings'},400)
  await pool.query('insert into npc_settings(singleton,settings) values(true,$1) on conflict(singleton) do update set settings=excluded.settings',[rules])
  return json({ok:true})
}
async function readSmoke(){
  const {rows}=await pool.query("SELECT detail FROM admin_audit WHERE target_type='smoke' AND target_id='settings' AND action='smoke.settings' ORDER BY id DESC LIMIT 1")
  const stored=rows[0]?.detail
  if(!stored)return smokeDefaults
  if(stored.catalogVersion===2)return stored
  // Pre-expansion settings could only contain the original six brands.
  return {...stored,brands:[...stored.brands,...smokeDefaults.brands.slice(6)]}
}
async function smokeAdmin(request,user){
  if(request.method==='GET')return json(await readSmoke())
  if(request.method!=='POST')return json({error:'method'},405)
  const rules=await request.json().catch(()=>null)
  if(!validRules(rules))return json({error:'invalid smoke settings'},400)
  await pool.query("INSERT INTO admin_audit(actor_id,action,target_type,target_id,detail) VALUES($1,'smoke.settings','smoke','settings',$2)",[user,{...rules,catalogVersion:2}])
  return json({ok:true})
}
async function readGfx(){
  const {rows}=await pool.query("SELECT detail FROM admin_audit WHERE target_type='gfx' AND target_id='settings' AND action='gfx.settings' ORDER BY id DESC LIMIT 1")
  return validGfx(rows[0]?.detail)?rows[0].detail:gfxDefaults
}
async function gfxAdmin(request,user){
  if(request.method==='GET')return json(await readGfx())
  if(request.method!=='PUT')return json({error:'method'},405)
  const config=await request.json().catch(()=>null)
  if(!validGfx(config))return json({error:'invalid gfx settings'},400)
  await pool.query("INSERT INTO admin_audit(actor_id,action,target_type,target_id,detail) VALUES($1,'gfx.settings','gfx','settings',$2)",[user,config])
  return json({ok:true})
}
// IDOK-835 中心广场大屏：片源和开关机。玩家靠近广场时每 30 秒读一次，这里缓存 5 秒，不让一群人打满数据库。
let screenCache={at:0,value:null}
async function readScreen(){
  if(screenCache.value&&Date.now()-screenCache.at<5000)return screenCache.value
  const {rows}=await pool.query("SELECT detail,created_at FROM admin_audit WHERE target_type='square-screen' AND target_id='settings' AND action='screen.settings' ORDER BY id DESC LIMIT 1")
  const value=normalizeScreen(rows[0]?{...rows[0].detail,updatedAt:Number(rows[0].created_at)*1000}:null)
  screenCache={at:Date.now(),value}
  return value
}
async function screenAdmin(request,user){
  if(request.method==='GET')return json(await readScreen())
  if(request.method!=='PUT')return json({error:'method'},405)
  const update=await request.json().catch(()=>null)
  if(!validScreenUpdate(update))return json({error:'invalid screen settings'},400)
  await pool.query("INSERT INTO admin_audit(actor_id,action,target_type,target_id,detail) VALUES($1,'screen.settings','square-screen','settings',$2)",[user,update])
  screenCache={at:0,value:null}
  return json(await readScreen())
}
// 后台：按玩家查金额流水、冲正、调整（IDOK-934）。
function economyAdmin(store){
  return async (path,request,actor)=>{
    const url=new URL(request.url)
    if(path==='admin/economy/ledger'&&request.method==='GET'){
      const before=url.searchParams.get('before')
      const result=await store.ledger(url.searchParams.get('q'),{limit:url.searchParams.get('limit'),before:/^\d{1,15}$/.test(before??'')?Number(before):null})
      return result?json(result):json({error:{code:'not_found',message:'找不到这个玩家'}},404)
    }
    if(request.method!=='POST')return json({error:{code:'method',message:'不支持的请求方式'}},405)
    const body=await request.json().catch(()=>null)
    if(!body||typeof body!=='object')return json({error:{code:'invalid',message:'请求格式不对'}},400)
    let result
    if(path==='admin/economy/reverse'&&typeof body.txId==='string')result=await store.reverse(actor,body.txId,body.note)
    else if(path==='admin/economy/adjust'&&typeof body.userId==='string')result=await store.adjust(actor,body.userId,body.delta,body.note)
    else return json({error:{code:'not_found',message:'接口不存在'}},404)
    if(result.code!=='OK')return json({error:{code:result.code,message:result.code}},result.code==='NOT_FOUND'?404:400)
    await pool.query("INSERT INTO admin_audit(actor_id,action,target_type,target_id,detail) VALUES($1,$2,'ledger',$3,$4)",[actor,path==='admin/economy/reverse'?'economy.reverse':'economy.adjust',result.txId,body])
    return json(result)
  }
}
const env = {...process.env, gfxAdmin,smokeAdmin,npcAdmin,screenAdmin,mpAdmin:mp.route, perfQuery:cachedPerfQuery, DB:database(connections), FEEDBACK:bucket(process.env.S3_ENDPOINT)}
env.loginEvent=async(ip,kind,subject)=>(await pool.query('select web_guard_event($1,$2,$3) banned',[ip,kind,subject])).rows[0].banned
env.countProtection=category=>pool.query('select web_guard_hit($1)',[category])
const cheatCaptures=createCheatCaptureService(pool,env,{bucket:env.FEEDBACK,resolvePlace:mp.resolvePlace})
mp.setCheatCaptures(cheatCaptures)
env.cheatCaptureUpload=cheatCaptures.upload
const appealMod=await import('./appeal-triage.mjs').catch(()=>null)
if(appealMod?.createAppealTriage)env.appealTriage=appealMod.createAppealTriage(pool)
const origin = new URL(process.env.PUBLIC_ORIGIN).origin
Object.assign(env,traceRoutes(pool,env))
env.updateCards=cardRoutes(pool,env)
env.fishing=fishingStore(connections)
env.helicopter=helicopterStore(connections)
// IDOK-934 服务端权威经济：表和任务表就绪才启用；没就绪每分钟重试，期间按旧逻辑运行。
// 私有仓库可提供 server/economy-rules.mjs 导出更严格的 rules（不进公开仓库）。
const economyRules=(await import('./economy-rules.mjs').catch(()=>null))?.rules
async function enableEconomy(){
  const store=await createEconomy(connections,{rules:economyRules})
  if(!store)return false
  env.economy=store
  env.economyAdmin=economyAdmin(store)
  // 物品所有权要用商品目录；镜像里没有目录时只核对钱，不核对物品。
  const catalog=await import('../web/src/game/catalog.ts').catch(error=>{console.error('ownership check disabled: catalog not found',error.code??error.message);return null})
  if(catalog)env.ownership=ownershipStore(connections,ownershipCatalog(catalog))
  return true
}
if(!await enableEconomy()){const retry=setInterval(()=>void enableEconomy().then(ok=>{if(ok)clearInterval(retry)}),60000);retry.unref()}
const online = presence(pool)
const mpOnline = mpPresence()

const json=(body,status=200)=>new Response(JSON.stringify(body),{status,headers:{'content-type':'application/json','cache-control':'no-store'}})
const weatherService=createWeatherService()
const zoneService=createZoneService()

const apiFetch=async (request,serverEnv) => {
  const url = new URL(request.url)
  if (!url.pathname.startsWith('/api/')) return new Response(null,{status:404})
  if(url.pathname==='/api/smoke')return request.method==='GET'?json(await readSmoke()):json({error:'method'},405)
  if(url.pathname==='/api/square-screen')return request.method==='GET'?json(await readScreen()):json({error:'method'},405)
  if(url.pathname==='/api/gfx')return request.method==='GET'?json(await readGfx()):json({error:'method'},405)
  if(url.pathname==='/api/weather')return request.method==='GET'?json(await weatherService.get()):json({error:'method'},405)
  // 区县聚合（IDOK-850）：17 个区县一次给全，前端按玩家坐标选最近的一个。
  if(url.pathname==='/api/weather/zones')return request.method==='GET'?json(await zonesPayload(zoneService)):json({error:'method'},405)
  if(url.pathname==='/api/npc'){
    if(request.method!=='GET')return json({error:'method'},405)
    const body=JSON.stringify(await readNpc()),etag='"'+Buffer.from(await crypto.subtle.digest('SHA-256',Buffer.from(body))).toString('hex')+'"'
    const headers={'content-type':'application/json','cache-control':'public, no-cache',etag}
    return request.headers.get('if-none-match')===etag?new Response(null,{status:304,headers}):new Response(body,{headers})
  }
  // 就绪探针：读缓存、不阻塞、不打库。语义 = "进程起来且表结构已就绪"；
  // DB 之后抖一下不会把 pod 从端点里摘掉（静态页还得能出）。
  if (url.pathname === '/api/ready') {
    const status = readiness.status()
    return status.ready ? json({ok:true}) : json({ok:false,error:status.reason},503)
  }
  // 在线人数（IDOK-172）：公开只读，5 分钟活跃会话数，15 秒内存缓存。
  // mp = 联机服上已 join 的玩家数（IDOK-228）；rt 不通时为 null，不影响 online。
  if (url.pathname === '/api/live') {
    if (request.method !== 'GET') return json({error:{code:'method',message:'只支持 GET'}},405)
    try {
      const [n, mp] = await Promise.all([online(), mpOnline()])
      return json({online: n, mp})
    } catch (error) {
      console.error('live presence failed', error.code ?? error.message)
      return json({error:{code:'internal',message:'暂时拿不到在线人数'}},503)
    }
  }
  const start=performance.now()
  let status=500
  try {
    const remoteAddr=serverEnv?.incoming?.socket?.remoteAddress??''
    const resolved=resolveClientIp(request.headers,remoteAddr)
    const acceptsVerifiedIp=process.env.VERIFIED_LOGIN_IP==='1' && ['127.0.0.1','::1','::ffff:127.0.0.1'].includes(remoteAddr)
    const reqEnv={...env,clientIp:resolved.clientIp,acceptsVerifiedIp}
    const response=url.pathname==='/api/t'?await receive(request,connections,origin,{remoteAddr}):await onRequest({env:reqEnv,request:new Request(origin+url.pathname+url.search,request)})
    status=response.status
    if(request.method!=='GET'&&status<400&&/^\/api\/(?:admin|feedback|bridge|auth\/(?:register|verify))/.test(url.pathname)){
      cachedPerfQuery.invalidate('admin/stats?')
      cachedPerfQuery.invalidate('admin/signups?')
    }
    return response
  }finally{if(!request.headers.get('user-agent')?.startsWith('kube-probe/'))metrics.request(url.pathname,status,performance.now()-start)}
}
// Sentry 包一层：请求级隔离 scope + 未捕获异常上报；没配 DSN 时原样直通。
const server=serve({port:Number(process.env.PORT || 3000),fetch:(request,serverEnv)=>withSentry(request,()=>apiFetch(request,serverEnv))})

// 启动后立刻探一次，别让第一个探针等到 TTL 到期
void readiness.kick()
const stopMp=mp.start()

// 优雅退出：k8s 删 pod 时先 SIGTERM（配合 preStop 已先摘流量），等在途请求跑完再退出；
// 20 秒兜底，避免卡住的连接把滚动更新拖成超时。
let closing=false
for (const signal of ['SIGTERM','SIGINT']) {
  process.on(signal, () => {
    if (closing) return
    closing=true
    stopMp()
    setTimeout(() => process.exit(0), 20000).unref()
    server.close(async () => {
      try { await pool.end() } catch {}
      process.exit(0)
    })
  })
}
