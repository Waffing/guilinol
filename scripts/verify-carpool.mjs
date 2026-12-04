// 共乘浏览器验收（IDOK-839）：一个真实客户端 + 几个 WebSocket 玩家，真实联机服务、接口和数据库。
// 需要叠加私有 rt/ 并先构建：CHROMIUM=/usr/bin/chromium npm run verify:carpool [-- --mobile]
import {browserOptions} from './qa-browser.mjs'
import assert from 'node:assert/strict'
import {randomBytes,createHash,createHmac} from 'node:crypto'
import {spawn} from 'node:child_process'
import {mkdir} from 'node:fs/promises'
import {once} from 'node:events'
import {createServer} from 'node:net'
import {setTimeout as delay} from 'node:timers/promises'
import {chromium} from 'playwright'
import {preview} from 'vite'
import WebSocket from 'ws'
import {fixture} from './selfhost-test.mjs'

const secret=randomBytes(32).toString('hex'),children=[],sockets=[]
let failBrowser
const browserError=new Promise((_,reject)=>{failBrowser=reject})
const appearance={body:'f',v:1,createdAt:123,skin:2,face:1,brows:0,eyes:0,hair:'f_bun',hairColor:1,look:'sport'}
let database,site,browser,botsTimer
async function port(){const server=createServer().listen(0,'127.0.0.1');await once(server,'listening');const number=server.address().port;await new Promise(done=>server.close(done));return number}
async function service(entry,env,path,status){
  const number=await port(),host=`127.0.0.1:${number}`
  const child=spawn(process.execPath,['--import','tsx',entry],{env:{...process.env,...env,PORT:String(number)},stdio:'ignore'})
  children.push(child)
  for(let attempt=0;attempt<100;attempt++){
    if(await fetch('http://'+host+path).then(response=>response.status===status).catch(()=>false))return host
    if(child.exitCode!==null)break;await delay(100)
  }
  throw Error(`Could not start ${entry}`)
}
function ticket(uid,exp=Math.floor(Date.now()/1000)+60){const body=Buffer.from(JSON.stringify({uid,name:String(uid),exp})).toString('base64url');return body+'.'+createHmac('sha256',secret).update(body).digest('base64url')}
async function socket(host,options){const client=new WebSocket(`ws://${host}/ws`,options);sockets.push(client);await once(client,'open');return client}
async function verify(){
  database=await fixture({postgresOnly:true})
  const rt=await service('rt/server-realtime.mjs',{RT_JOIN_SECRET:secret},'/health',200)
  const number=await port(),origin=`http://127.0.0.1:${number}`
  const api=await service('server/index.mjs',{...database.env,PUBLIC_ORIGIN:origin,RT_JOIN_SECRET:secret},'/api/me',401)
  site=await preview({root:'web',configFile:'web/vite.config.ts',preview:{host:'127.0.0.1',port:number,strictPort:true,proxy:{'/api':'http://'+api,'/ws':{target:'ws://'+rt,ws:true}}}})
  browser=await chromium.launch({executablePath:process.env.CHROMIUM,args:browserOptions().args})
  const name='alice',mobile=process.argv.includes('--mobile'),page=await browser.newPage(mobile?{viewport:{width:844,height:390},isMobile:true,hasTouch:true}:{viewport:{width:1000,height:640}});page.on('pageerror',failBrowser)
    const token=randomBytes(32).toString('hex');await database.sql('INSERT INTO users(id,email,nickname,salt,digest,verified) VALUES($1,$2,$1,\'\',\'\',1)',[name,'alice@example.test']);await database.sql('INSERT INTO sessions VALUES($1,$2,unixepoch()+600)',[createHash('sha256').update(token).digest('hex'),name]);await page.context().addCookies([{name:'glol_session',value:token,url:origin,httpOnly:true}]);await page.addInitScript(avatar=>localStorage.setItem('glol.avatar.v1',JSON.stringify(avatar)),appearance)
  page.setDefaultTimeout(120000)
  const until=(fn,arg)=>page.waitForFunction(fn,arg,{polling:100})
  await page.goto(origin+'/?verify&play=solo&mp=1&flow=0&time=12')
  await until(()=>window.viewer?.walk?.active);await until(()=>window.viewer.walk.net?.status().state==='online')
  await page.evaluate(()=>window.viewer.setRenderRange?.(1));  await until(()=>![...document.querySelectorAll('.ld-veil')].some(n=>!n.hidden&&getComputedStyle(n).display!=='none'&&getComputedStyle(n).visibility!=='hidden'))
  // 失败时能看到服务端和界面说了什么
  page.on('console',message=>{if(message.text().startsWith('[cp]'))console.log(message.text())})
  await page.evaluate(()=>{for(const name of ['glol:ride-ack','walk:toast'])window.addEventListener(name,event=>console.log('[cp]',name,JSON.stringify(event.detail)));window.addEventListener('keydown',event=>console.log('[cp] key',event.code,document.body.dataset.carpoolOffer??'-',document.body.dataset.carpool??'-'),true)})
  const me=await page.evaluate(()=>{const p=window.viewer.walk.probe();return {x:p.x,y:p.foot,z:p.z}})
  const bots=[]
  async function bot(uid,dx,dz){
    const ws=await socket(rt,{localAddress:`127.0.0.${bots.length+2}`}),seen=[];ws.on('message',raw=>seen.push(JSON.parse(raw)))
    const b={ws,seen,pose:{x:me.x+dx,y:me.y,z:me.z+dz,yaw:0,v:0,gr:1,foot:true,bike:'',byaw:0},seq:0,
      send:packet=>ws.send(JSON.stringify(packet)),last:type=>seen.filter(m=>m.t===type).at(-1),
      ride(mode,look){this.send({t:'vstate',seq:++this.seq,mode,...(mode==='foot'?{}:{id:'spot:test:'+uid,x:this.pose.x,y:this.pose.y,z:this.pose.z})});const {x,y,z,byaw}=this.pose;this.pose={x,y,z,yaw:0,v:0,gr:1,byaw,foot:mode==='foot',bike:'',...look}}}
    b.send({t:'join',ticket:ticket(uid),avatar:appearance,caps:['vstate1'],vmode:'foot',...b.pose})
    for(let i=0;i<100&&!b.last('welcome');i++)await delay(20)
    b.id=b.last('welcome').me.id;bots.push(b);return b
  }
  botsTimer=setInterval(()=>{for(const b of bots){
    if(b.pose.v&&b.drive){b.pose.z-=b.pose.v*.05}
    b.send({t:'pos',...b.pose,bx:b.pose.x,bz:b.pose.z})}},50)
  const d=await bot(1000001,2.5,0),e=await bot(1000002,4.5,0);await delay(500)
  // 座位牌 / 上车键不能压住别的可点控件
  async function overlaps(label){
    for(const [width,height] of mobile?[[844,390],[390,844],[932,430]]:[[1000,640],[1000,560],[789,687],[1280,720],[1440,900]]){
      await page.setViewportSize({width,height});await delay(1500)
      const hit=await page.evaluate(()=>{
        const shown=n=>{const r=n.getBoundingClientRect(),c=getComputedStyle(n);return r.width>0&&r.height>0&&c.visibility!=='hidden'&&+c.opacity>.05&&!n.closest('[hidden]')}
        const mine=[...document.querySelectorAll('.cp-panel,.cp-prompt')].filter(shown),out=[]
        // 横屏提示层（z-index 60）整屏盖住时不算
        if([...document.querySelectorAll('.rotate-gate')].some(shown))return []
        for(const m of mine){const a=m.getBoundingClientRect();if(a.left<0||a.top<0||a.right>innerWidth||a.bottom>innerHeight)out.push('offscreen '+m.className)
          for(const n of document.querySelectorAll('button,a,input,.joystick,.ride-hud')){if(m.contains(n)||mine.includes(n)||!shown(n))continue
            const b=n.getBoundingClientRect();if(a.left<b.right-2&&b.left<a.right-2&&a.top<b.bottom-2&&b.top<a.bottom-2)out.push(m.className+' × '+(n.className||n.tagName)+' '+(n.textContent||n.ariaLabel||'').trim().slice(0,10))}}
        return out})
      console.log('layout',label,width+'x'+height,hit.length?JSON.stringify(hit):'ok')
    }
    await page.setViewportSize(mobile?{width:844,height:390}:{width:1000,height:640})
  }
  if(mobile)await page.evaluate(()=>sessionStorage.setItem('glol.portraitOk','1'))
  // —— 汽车：看见提示 → F 上车 → 换座 → 行驶
  d.ride('car',{vk:'car',vp:1});e.pose.x=d.pose.x+2
  await until(()=>!document.querySelector('.cp-prompt').hidden);console.log('prompt',await page.locator('.cp-prompt').innerText())
  await overlaps('prompt')
  await page.keyboard.press('KeyF');await until(()=>document.body.dataset.carpool==='passenger')
  await overlaps('passenger')
  e.send({t:'ride',op:'join',to:d.id,seat:2});await until(()=>document.querySelector('.cp-count').textContent==='3/4')
  await page.keyboard.press('Digit4');await until(()=>document.querySelector('.cp-seat[data-seat="3"]').dataset.state==='me')
  // 行驶 4 秒：车身位移逐帧采样，不能倒退、不能跳
  await page.evaluate(()=>{window.trail=[];const step=()=>{const v=window.viewer.walk.net.vehicles()[0];if(v)window.trail.push([performance.now(),v.z]);if(window.trail.length<4000)requestAnimationFrame(step)};step()})
  d.drive=true;d.pose.v=8;await delay(4000);d.pose.v=0
  await mkdir('captures/carpool',{recursive:true});await page.screenshot({path:'captures/carpool/car.png',timeout:180000});await delay(1500)
  const trail=await page.evaluate(()=>window.trail),back=Math.max(...trail.slice(1).map(([,z],i)=>z-trail[i][1]))
  const gap=await page.evaluate(([x,z])=>{const p=window.viewer.walk.probe();return Math.hypot(p.x-x,p.z-z)},[d.pose.x,d.pose.z])
  console.log('drove m',(me.z-d.pose.z).toFixed(1),'backward m',back.toFixed(3),'passenger gap m',gap.toFixed(2),'frames',trail.length);assert(back<.3);assert(gap<2.5)
  // —— 驾驶员下车 → 我接手驾驶位 → 开走 → 我下车，车留给还在车上的人
  d.ride('foot',{});await until(()=>/驾驶位空着/.test(document.querySelector('.cp-hint').textContent))
  await page.locator('.cp-seat[data-seat="0"]').click();await until(()=>window.viewer.walk.vehicle==='car')
  for(let i=0;i<1200&&e.last('pos')&&!e.seen.some(m=>m.t==='pos'&&m.vs===0&&m.vk==='car'&&m.id!==d.id);i++)await delay(50)
  assert(e.seen.some(m=>m.t==='pos'&&m.vs===0&&m.vk==='car'&&m.id!==d.id));assert.equal(e.last('ride').v.seats[0].name,'alice')
  // 超过占座时限仍是驾驶员，说明服务端确认了接手
  await delay(13000);assert.equal(e.last('ride').v.seats[0]?.name,'alice');assert.equal(await page.evaluate(()=>window.viewer.walk.vehicle),'car');console.log('took the wheel')
  await overlaps('driver')
  await page.waitForTimeout(1500);await page.screenshot({path:'captures/carpool/driver.png',timeout:180000})
  await page.keyboard.press('KeyF');await until(()=>window.viewer.walk.vehicle==='foot')
  for(let i=0;i<1200&&e.last('ride').v.seats[0];i++)await delay(50)
  assert.equal(e.last('ride').v.seats[0],null);e.send({t:'ride',op:'leave'});await delay(500);assert(e.last('ride').park);console.log('left, crew kept the car')
  // —— 电动车后座，摔车被甩下
  // 用原来的驾驶员（就站在车旁）：新进房的人由服务端安排落点，不一定在身边
  const f=d;f.drive=false;f.pose.v=0
  f.ride('bike',{bike:'bike',vk:'bike',vp:2});await until(()=>!document.querySelector('.cp-prompt').hidden&&/电动车/.test(document.querySelector('.cp-prompt').textContent))
  await page.keyboard.press('KeyF');await until(()=>document.body.dataset.carpool==='passenger');await delay(2500)
  await page.evaluate(()=>window.viewer.walk.heli.resetView(-1.5,.12))
  await delay(1500);await page.screenshot({path:'captures/carpool/bike.png',timeout:180000})
  f.pose.kd=1;await until(()=>!document.body.dataset.carpool);console.log('crash threw the passenger off')
  await until(()=>document.querySelector('.cp-panel').hidden)
  // —— 旁人外观：单车侧面 + 汽车，再看摔倒
  f.ride('foot',{});await delay(300);f.ride('bicycle',{vk:'bicycle',bike:'bicycle'});f.pose.yaw=f.pose.byaw=Math.PI/2
  e.ride('bike',{vk:'sbike',bike:'bike',vl:.2});e.pose.yaw=e.pose.byaw=Math.PI/2
  await delay(5000);await page.screenshot({path:'captures/carpool/others.png',timeout:180000})
  const clean=b=>assert.deepEqual(b.seen.filter(m=>['banned','cheat_capture'].includes(m.t)),[])
  clean(d);clean(e)
  console.log('PASS carpool')
}
try{await Promise.race([verify(),browserError])}finally{clearInterval(botsTimer);sockets.forEach(client=>client.terminate());await browser?.close();await site?.close();await Promise.all(children.map(async child=>{if(child.exitCode===null&&child.signalCode===null){const exit=once(child,'exit');child.kill();await exit}}));await database?.close()}
