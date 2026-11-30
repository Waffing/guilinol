import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {readFile,readdir} from 'node:fs/promises'
import {randomBytes, createHash} from 'node:crypto'
import {setTimeout as delay} from 'node:timers/promises'
import pg from 'pg'
import {createServer} from 'vite'
import {chromium} from 'playwright'
import {browserOptions} from './qa-browser.mjs'
import {database} from '../server/postgres.mjs'
import {onRequest} from '../functions/api/[[path]].ts'

const docker=(...args)=>execFileSync('docker',args,{encoding:'utf8'}).trim()
const password=randomBytes(16).toString('hex')
const container=docker('run','--pull=never','--rm','-d','--label','project=idoknow/guilinol','-e',`POSTGRES_PASSWORD=${password}`,'-p','127.0.0.1::5432','postgres:16-alpine')
let pool,server,browser
try {
  pool=new pg.Pool({host:'127.0.0.1',port:Number(docker('port',container,'5432/tcp').split(':').at(-1)),user:'postgres',database:'postgres',password})
  for(let attempt=0;;attempt++)try{await pool.query('SELECT 1');break}catch(error){if(attempt>=80)throw error;await delay(250)}
  for(const file of (await readdir('deploy/postgres')).filter(file=>/^\d.*\.sql$/.test(file)).sort())await pool.query(await readFile('deploy/postgres/'+file,'utf8'))
  const token=randomBytes(32).toString('hex')
  await pool.query("INSERT INTO users(id,email,nickname,salt,digest,verified) VALUES('test','test@example.invalid','test','','',1)")
  await pool.query("INSERT INTO sessions VALUES($1,'test',unixepoch()+600)",[createHash('sha256').update(token).digest('hex')])
  const DB=database(pool)
  server=await createServer({root:'web',configFile:'web/vite.config.ts',server:{host:'127.0.0.1',port:0},plugins:[{name:'cloud-test',configureServer(vite){
    vite.middlewares.use(async(req,res,next)=>{
      if(req.url==='/blank'){res.writeHead(200,{'Content-Type':'text/html'});return res.end('<!doctype html><title>blank</title>')}
      if(!req.url.startsWith('/api/'))return next()
      const chunks=[];for await(const chunk of req)chunks.push(chunk)
      const response=await onRequest({request:new Request('http://'+req.headers.host+req.url,{method:req.method,headers:req.headers,...(chunks.length?{body:Buffer.concat(chunks)}:{})}),env:{DB}})
      res.writeHead(response.status,Object.fromEntries(response.headers));res.end(await response.text())
    })
  }}]})
  await server.listen()
  const url=`http://127.0.0.1:${server.httpServer.address().port}`
  browser=await chromium.launch(browserOptions())
  const open=async(signedIn)=>{
    const context=await browser.newContext();if(signedIn)await context.addCookies([{name:'glol_session',value:token,url}])
    const page=await context.newPage();page.setDefaultTimeout(90000);await page.goto(url);if(signedIn)await page.waitForFunction(()=>localStorage.getItem('glol.save.owner')==='test')
    return page
  }
  const edit=(page,money)=>page.evaluate(async money=>{
    const {loadLocalSave,persistSaveSync}=await import('/src/game/save.ts');const {save}=loadLocalSave();save.money=money;save.updatedAt=Date.now();persistSaveSync(save)
  },money)
  const stored=async()=>JSON.parse((await pool.query('SELECT payload_json FROM player_saves')).rows[0]?.payload_json??'null')
  const waitDB=async money=>{for(let attempt=0;;attempt++){if((await stored())?.money===money)return;if(attempt>=600)assert.fail(`Expected ${money} in Postgres`);await delay(100)}}
  const waitLocal=(page,money)=>page.waitForFunction(money=>JSON.parse(localStorage.getItem('glol.save.v1'))?.money===money,money)
  const waitAchievement=async id=>{for(let attempt=0;;attempt++){if((await stored())?.achievements?.unlocked[id])return;if(attempt>=600)assert.fail(`Expected ${id} in Postgres`);await delay(100)}}
  const guest=await open(false);await edit(guest,10);assert.equal(await stored(),null)
  const first=await open(true);await edit(first,400);await waitDB(400)
  const second=await open(true);await waitLocal(second,400)
  await first.context().setOffline(true);await edit(second,500);await waitDB(500);await edit(first,600);await waitLocal(first,600)
  await first.context().setOffline(false);await waitDB(600)
  await second.evaluate(()=>window.dispatchEvent(new Event('focus')));await waitLocal(second,600)
  await first.context().setOffline(true);await edit(first,700);await edit(second,800);await waitDB(800)
  await first.context().setOffline(false);await waitLocal(first,800)
  // IDOK-643: achievements never decide whose money wins, and never follow the player into another account.
  // Blank pages load the real modules without the title scene, which starves timers on software GL.
  await Promise.all([first.context().close(),second.context().close()])
  const device=async(context,boot=true)=>{
    if(!context){context=await browser.newContext();await context.addCookies([{name:'glol_session',value:token,url}])}
    const page=await context.newPage();page.setDefaultTimeout(90000);await page.goto(url+'/blank')
    await page.evaluate(async boot=>{
      const {setCloudAccount}=await import('/src/game/cloud-session.ts'),{loadLocalSave}=await import('/src/game/save.ts')
      await setCloudAccount('test');loadLocalSave()
      if(boot){window.ach=await import('/src/achievements/index.ts');ach.bootAchievements()}
    },boot)
    return page
  }
  const still={dt:.016,x:0,z:0,vehicle:'foot',hour:12,weather:'clear',drone:null,heli:null,bikeDown:false,landed:true}
  const a=await device(undefined,false),b=await device();await edit(a,810);await waitDB(810);await waitLocal(b,810)
  await delay(21000);await edit(a,900);await waitDB(900)
  await b.evaluate(still=>{ach.tick(still);ach.debugAddStats({punches:60})},still);await waitAchievement('punch_50')
  assert.equal((await stored()).money,900,'an idle device keeps its hands off newer money')
  await waitLocal(b,900)
  // A stale device that boots while its first sync fails.
  const context=b.context();await b.close();await edit(a,950);await waitDB(950)
  await context.route('**/api/me/save',route=>route.abort());const third=await device(context)
  assert.equal(await third.evaluate(()=>JSON.parse(localStorage.getItem('glol.save.v1')).money),900)
  await context.unroute('**/api/me/save');await third.evaluate(()=>window.dispatchEvent(new Event('focus')));await waitLocal(third,950)
  assert.equal((await stored()).money,950)
  const cash=await third.evaluate(()=>{const once=ach.claimAchievementReward('punch_50');return {once:once.credited,twice:ach.claimAchievementReward('punch_50').code}})
  assert.deepEqual(cash,{once:300,twice:'ALREADY_CLAIMED'});await waitDB(1250)
  assert.ok((await stored()).achievements.claimed.punch_50)
  const other=await third.evaluate(async()=>{const {setCloudAccount}=await import('/src/game/cloud-session.ts');setCloudAccount('other');await new Promise(done=>setTimeout(done,800))
    const save=ach.achievementsState(),state={punches:save.stats.punches,unlocked:Object.keys(save.unlocked)};setCloudAccount('test');await new Promise(done=>setTimeout(done,500))
    return {...state,back:ach.achievementsState().stats.punches}})
  assert.deepEqual(other,{punches:0,unlocked:[],back:60},'another account starts empty; the first one keeps its progress')
  const merge=await third.evaluate(async()=>{const s=await import('/src/achievements/store.ts'),a=s.emptyAchievements(),b=s.emptyAchievements();a.unlocked={first_login:1,first_fish:2};a.points=15;b.unlocked={first_bike:1};b.points=10;b.titleId='ach:first_bike';a.titleAt=5;return s.mergeAchievements(a,b)})
  assert.equal(merge.points,25);assert.equal(merge.titleId,null,'taking a title off survives a merge')
  assert.equal((await guest.request.get(url+'/api/me/save')).status(),401)
  assert.equal((await a.request.get(url+'/api/me/save',{headers:{'X-Save-Owner':'other'}})).status(),409)
  console.log('PostgreSQL 16: two contexts synchronized; offline/local and remote winners converged; guest and owner isolation passed')
}finally{await browser?.close();await server?.close();await pool?.end();docker('stop','--time','1',container)}
