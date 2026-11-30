import assert from 'node:assert/strict'
import {spawn,execFileSync} from 'node:child_process'
import {once} from 'node:events'
import {mkdtemp,mkdir,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createServer} from 'node:net'
import {setTimeout as delay} from 'node:timers/promises'
import {chromium} from 'playwright'
import {fixture} from './selfhost-test.mjs'
import {preview} from 'vite'

const adminUI=process.argv.includes('--admin-ui'),feedbackUI=process.argv.includes('--feedback-ui'),ui=adminUI||feedbackUI||process.argv.includes('--ui'), email='walker@example.test', password='local-test-password', nickname='漓江访客'
const state=await mkdtemp(join(tmpdir(),'glol-auth-'))
let child,browser,logs='',closed,storage,site
async function sql(command){return storage.sql(command)}
try {
  storage=await fixture()
  if(!ui)await (await import('./social-test.mjs')).testSocialUpgrade(storage)
  if(!ui)await (await import('./player-uid-test.mjs')).testPlayerUid(storage.env.DATABASE_URL)
  const probe=createServer();probe.listen(0,'127.0.0.1');await once(probe,'listening');const port=probe.address().port;await new Promise(resolve=>probe.close(resolve))
  const staticDir=ui?'dist':join(state,'empty-site');if(!ui)await mkdir(staticDir)
  site=await preview({configFile:false,build:{outDir:staticDir},preview:{host:'127.0.0.1',port:0,proxy:{'/api':`http://127.0.0.1:${port}`}}})
  const origin=`http://127.0.0.1:${site.httpServer.address().port}`
  child=spawn(process.execPath,['--import','tsx','server/index.mjs'],{env:{...process.env,...storage.env,PORT:String(port),PUBLIC_ORIGIN:origin,BRIDGE_TOKEN:'local-test',EMAIL_DEV_LOG:'1',VERIFIED_LOGIN_IP:'1'},stdio:['ignore','pipe','pipe'],detached:true});closed=once(child,'exit')
  for(const stream of [child.stdout,child.stderr])stream.on('data',chunk=>logs+=chunk)
  for(let attempt=0;attempt<200;attempt++) {
    if(await fetch(origin+'/api/me').then(response=>response.status===401).catch(()=>false))break
    if(child.exitCode!==null||attempt===199)throw Error('Wrangler failed: '+logs)
    await delay(150)
  }
  async function code(purpose,index=0){for(let attempt=0;attempt<50;attempt++){
    const match=Array.from(logs.matchAll(new RegExp(`DEV_EMAIL ${email} ${purpose} (\\d{6})`,'g')))[index];if(match)return match[1];await delay(100)
  }throw Error('Missing local email')}
  if(ui) {
    const gpuArgs=process.platform==='darwin'?['--use-gl=angle','--use-angle=metal']:['--use-angle=swiftshader','--enable-unsafe-swiftshader']
    browser=await chromium.launch({executablePath:process.env.CHROMIUM,args:gpuArgs})
    await mkdir('captures/auth',{recursive:true})
    const context=await browser.newContext({viewport:{width:feedbackUI?960:1100,height:feedbackUI?620:740}}),page=await context.newPage()
    if(adminUI){
      await (await import('./admin-test.mjs')).browserTest({page,origin,email,password,nickname,code,sql})
    }else if(feedbackUI){
      await page.request.post(origin+'/api/auth/register',{headers:{Origin:origin},data:{email,password,nickname}})
      await page.request.post(origin+'/api/auth/verify',{headers:{Origin:origin},data:{email,password,code:await code('verify')}})
      assert.equal((await page.request.get(origin+'/api/me')).status(),200)
      await page.goto(origin+'/?verify');await page.locator('.btn-feedback').waitFor({state:'attached',timeout:120000})
      await (await import('./feedback-test.mjs')).uiTest(page,origin,sql)
    }else{
    await page.goto(origin+'/?verify');await page.locator('.account-entry').click();if(feedbackUI)await page.evaluate(()=>window.viewer.freeze())
    const dialog=page.getByRole('dialog'),click=name=>dialog.getByRole('button',{name,exact:true}).click(),fill=(name,value)=>dialog.getByLabel(name).fill(value)
    await page.screenshot({path:'captures/auth/login.png'});await dialog.getByRole('tab',{name:'注册'}).click();await fill('邮箱',email);await fill('密码',password);await fill('昵称',nickname);await click('注册账号');await fill('六位验证码',await code('verify'));await click('验证邮箱')
    await page.locator('.creator [data-skip]').click();await page.locator('.creator').waitFor({state:'detached'});await page.locator('.account-entry').click();await page.screenshot({path:'captures/auth/registered.png'});await click('退出登录');await fill('密码',password);await click('登录');await dialog.getByText('已登录',{exact:true}).waitFor();await click('关闭');assert.equal(await page.locator('.account-entry').textContent(),nickname)
    await page.close();if(!feedbackUI){const mobile=await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true});await mobile.goto(origin+'/?verify');await mobile.locator('.account-entry').tap();await mobile.getByRole('dialog').waitFor();await mobile.screenshot({path:'captures/auth/mobile.png'})}
    }
  }else{
    let cookie=''
    async function api(path,data,status=200,code,options={}){
      const method=options.method??(data?'POST':'GET')
      const response=await fetch(origin+'/api/'+path,{method,headers:{Origin:origin,Cookie:cookie,'Content-Type':'application/json','X-Glol-Ip-Trusted':'1','CF-Connecting-IP':'192.0.2.1',...options.headers},body:data?JSON.stringify(data):undefined})
      const result=await response.json();assert.equal(response.status,status,`${path}: ${JSON.stringify(result)}`);if(code)assert.equal(result.error.code,code)
      const set=response.headers.get('set-cookie');if(set){assert.match(set,/HttpOnly; Secure; SameSite=Lax/);cookie=set.split(';')[0]}
      return result
    }
    const register={email,password,nickname},login={email,password}
    const firstPassword='first-registration-password'
    await api('auth/register',register,403,'origin',{headers:{Origin:'https://example.test'}});await api('auth/register',{},400,'invalid_input');await api('auth/register',{...register,password:firstPassword})
    await sql('UPDATE mail_events SET sent=sent-61');await api('auth/register',register)
    await api('auth/resend',{email,purpose:'verify'},429,'rate_limited');await api('auth/login',login,403,'unverified')
    const verification={email,code:await code('verify',1)}
    await api('auth/verify',verification,400,'invalid_code');await api('auth/verify',{...verification,password:firstPassword},400,'invalid_code');await api('me',null,401,'unauthorized')
    await api('auth/verify',{...verification,password});await api('auth/verify',{...verification,password},400,'invalid_code');const me=await api('me');assert.equal(me.verified,true);assert.equal(me.uid,100000)
    await sql(`UPDATE users SET banned_at=unixepoch(),ban_reason='fixture' WHERE id='${me.id}'`)
    const deniedTicket=await api('rt/ticket',{},403,'banned');assert.equal(deniedTicket.ticket,undefined)
    await sql(`UPDATE users SET banned_at=0,ban_reason='' WHERE id='${me.id}'`)
    await (await import('./citizen-test.mjs')).citizenTest({origin,me,cookie,sql,api})
    await (await import('./cards-board-test.mjs')).cardsBoardTest({me,sql,api})
    // IDOK-588 地图迷雾：GET 空 → POST 并集只增不减 → 非法格子/超量/跨站拒绝。
    assert.deepEqual((await api('walk/fog')).cells,[])
    assert.deepEqual(await api('walk/fog',{add:[5,7,5]}).then(r=>[r.count,r.added]),[2,2])
    assert.deepEqual(await api('walk/fog',{add:[7,9]}).then(r=>[r.count,r.added]),[3,1])
    assert.deepEqual((await api('walk/fog')).cells.sort((a,b)=>a-b),[5,7,9])
    // IDOK-605：格子口径换成 8 m 后，旧口径（version=1）的记录按没开过图处理，再写入时换成新口径。
    await sql(`UPDATE walk_fog SET version=1 WHERE user_id='${me.id}'`);assert.deepEqual((await api('walk/fog')).cells,[])
    assert.deepEqual(await api('walk/fog',{add:[5]}).then(r=>[r.count,r.added]),[1,1]);assert.equal((await sql(`SELECT version FROM walk_fog WHERE user_id='${me.id}'`))[0].results[0].version,2)
    await api('walk/fog',{add:[-1]},400,'invalid_input');await api('walk/fog',{add:[1.5]},400,'invalid_input');await api('walk/fog',{add:Array.from({length:601},(_,i)=>i)},400,'invalid_input')
    await api('walk/fog',{add:[11]},403,'origin',{headers:{Origin:'https://example.test'}})
    // IDOK-620：并发补报不丢格子；换账号的迟到上报被拒。
    await Promise.all([[101],[102],[103],[104]].map(add=>api('walk/fog',{owner:me.id,add})));assert.deepEqual((await api('walk/fog')).cells.sort((a,b)=>a-b),[5,101,102,103,104])
    await api('walk/fog',{owner:'someone-else',add:[12]},409,'account_changed')
    // IDOK-620 上次退出的位置：空 → 写入 → 旧的不盖新的 → 非法/跨站/换号拒绝。
    assert.deepEqual((await api('walk/spot')).spots,{})
    const spot={x:-812.3,z:190.1,yaw:1.2,t:Date.now()-1000},post=(value,...rest)=>api('walk/spot',{owner:me.id,mode:'solo',spot:value},...rest)
    await post(spot);assert.deepEqual((await api('walk/spot')).spots,{solo:spot})
    await post({...spot,x:1,t:spot.t-5000});assert.deepEqual((await api('walk/spot')).spots,{solo:spot})
    await post({...spot,x:5,t:spot.t+500});assert.equal((await api('walk/spot')).spots.solo.x,5)
    await post({...spot,x:1e9},400,'invalid_input');await api('walk/spot',{owner:me.id,mode:'online',spot},400,'invalid_input')
    await post(spot,403,'origin',{headers:{Origin:'https://example.test'}});await api('walk/spot',{owner:'someone-else',mode:'solo',spot},409,'account_changed')
    console.log('Verification requires the latest registration password: missing and stale passwords rejected; current password accepted')
    assert.equal((await api('me',{nickname:'江岸' },200,null,{method:'PATCH'})).nickname,'江岸');const sessionRows=(await sql('SELECT digest FROM sessions'))[0].results;assert.equal(sessionRows.length,1);assert.notEqual(sessionRows[0].digest,cookie.split('=')[1]);assert.notEqual((await sql('SELECT digest FROM users'))[0].results[0].digest,password)
    await api('auth/logout',{});await api('me',null,401,'unauthorized');await api('auth/login',login)
    await (await import('./social-test.mjs')).socialTest({api,origin,sql,env:storage.env});await api('auth/login',login)
    if(process.env.GLOL_BRIDGE_TEST) await (await import(process.env.GLOL_BRIDGE_TEST)).bridgeTest({api,origin,cookie,state,staticDir,sql,mailLog:()=>logs})
    else await (await import('./feedback-test.mjs')).apiTest({api,origin,cookie,sql,getCookie:()=>cookie})
    const untrusted={headers:{'X-Glol-Ip-Trusted':'0','CF-Connecting-IP':'192.0.2.222'}}
    for(let attempt=1;attempt<=8;attempt++)await api('auth/login',{email,password:'incorrect'},attempt===8?429:401,attempt===8?'locked':'credentials',untrusted);await api('auth/login',login,429,'locked')
    await sql('UPDATE mail_events SET sent=sent-61');await api('auth/resend',{email,purpose:'reset'});const reset={email,code:await code('reset'),password:'new-password'};await api('auth/reset',reset);await api('me',null,401,'unauthorized');await api('auth/reset',reset,400,'invalid_code');await api('auth/login',login,401,'credentials');await api('auth/login',reset)
    for(let index=0;index<7;index++)await api('auth/resend',{email:`other${index}@example.test`,purpose:'reset'});await api('auth/resend',{email:'capped@example.test',purpose:'reset'},429,'rate_limited')
    for(let index=0;index<12;index++)await api('auth/resend',{email:`shared${index}@example.test`,purpose:'reset'},200,null,untrusted)
    await api('auth/resend',{email:'shared0@example.test',purpose:'reset'},429,'rate_limited',untrusted)
    assert.equal((await sql("SELECT key FROM rate_limits WHERE key LIKE '%192.0.2.222'"))[0].results.length,0)
    const attempt={headers:{'CF-Connecting-IP':'192.0.2.241'}}, badLogin={email:'absent@example.test',password:'not-a-real-password'}
    for(let failure=1;failure<=20;failure++){
      if(failure>1&&failure%5===1)await sql("UPDATE rate_limits SET until=0 WHERE key='login-failed:192.0.2.241'")
      await api('auth/login',badLogin,failure%5===0?429:401,failure%5===0?'rate_limited':'credentials',attempt)
    }
    const durable=(await sql("select expires-now() between interval '23 hours 59 minutes' and interval '24 hours' valid from web_ip_bans where ip='192.0.2.241'"))[0].results
    assert.equal(durable[0]?.valid,true)
    for(let index=1;index<=15;index++)await api('auth/login',{...badLogin,email:`fixture-${index}@example.test`},index<5?401:429,index<5?'credentials':'rate_limited',{headers:{'CF-Connecting-IP':'192.0.2.242'}})
    assert.equal((await sql("select expires-now() between interval '119 minutes' and interval '120 minutes' valid from web_ip_bans where ip='192.0.2.242'"))[0].results[0]?.valid,true)
    for(let index=0;index<21;index++)await api('auth/login',{...badLogin,email:`guest-${index}@example.test`},401,'credentials',untrusted)
    assert.equal((await sql("select ip from web_ip_bans where ip='192.0.2.222'"))[0].results.length,0)
    assert.equal((await sql("select id from admin_audit where action='web.ip.ban' and target_id='192.0.2.241'"))[0].results.length,1)
    await api('auth/register',{...register,email:'weak@example.test',password:'password123'},400,'weak_password')
    await api('admin/bans/protection',null,403,'forbidden')
    await sql(`UPDATE users SET role='admin' WHERE id='${me.id}'`)
    const guard=await api('admin/bans/protection');assert(guard.bans.some(ban=>ban.ip==='192.0.2.241'));assert.equal(guard.rules.find(rule=>rule.id==='reputation').enabled,false)
    await api('admin/bans/ip/unban',{ip:'192.0.2.241'},403,'origin',{headers:{Origin:'https://example.test'}})
    const badUnban=await fetch(origin+'/api/admin/bans/ip/unban',{method:'POST',headers:{Origin:origin,Cookie:cookie,'Content-Type':'application/json'},body:'{bad'});assert.equal(badUnban.status,400)
    await api('admin/bans/ip/unban',{ip:'192.0.2.241'})
    assert.equal((await sql("select id from admin_audit where action='web.ip.unban' and target_id='192.0.2.241'"))[0].results.length,1)
    await sql(`UPDATE users SET role='user' WHERE id='${me.id}'`)
    console.log('Verified 5/8/15/20 boundaries, unverified shared-IP exemption, expiry and audit passed')
    await Promise.all(['first','second'].map(label=>api('auth/register',{...register,email:`${label}@race.test`},200,null,{headers:{'CF-Connecting-IP':'192.0.2.83'}})))
    const race=(await sql("SELECT uid FROM users WHERE email LIKE '%@race.test' ORDER BY uid"))[0].results.map(row=>Number(row.uid));assert.equal(race.length,2);assert.equal(race[1],race[0]+1)
  }
  console.log(adminUI?'Admin access, lists, photo viewer, status timeline and three screenshots passed':ui?'UI registration, login and mobile screenshots passed':'API lifecycle, storage, lockout, cooldown, IP limit and Origin passed')
}catch(error){
  console.error(logs.slice(-6000).replace(/(DEV_EMAIL \S+ \S+) \d{6}/g,'$1 [redacted]'));throw error
}finally{
  await browser?.close();if(child&&child.exitCode===null&&child.signalCode===null){process.kill(-child.pid,'SIGTERM');await closed}await site?.close();await storage?.close();await rm(state,{recursive:true,force:true})
}
