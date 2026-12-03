// IDOK-835: only admins change the 中心广场 screen; everyone reads it. Real server + Postgres (scripts/selfhost-test.mjs fixture).
// Needs the private overlay (server/index.mjs imports it): run from a QA tree, `node --import tsx scripts/square-screen-api-test.mjs`.
import assert from 'node:assert/strict'
import {spawn} from 'node:child_process'
import {once} from 'node:events'
import {createServer} from 'node:net'
import {setTimeout as delay} from 'node:timers/promises'
import {SCREEN_VIDEOS, screenDefaults} from '../lib/square-screen.ts'
import {fixture} from './selfhost-test.mjs'

const storage=await fixture({postgresOnly:true})
let child,logs=''
try {
  const probe=createServer();probe.listen(0,'127.0.0.1');await once(probe,'listening');const port=probe.address().port;await new Promise(resolve=>probe.close(resolve))
  const origin=`http://127.0.0.1:${port}`
  child=spawn(process.execPath,['--import','tsx','server/index.mjs'],{env:{...process.env,...storage.env,PORT:String(port),PUBLIC_ORIGIN:origin,EMAIL_DEV_LOG:'1',VERIFIED_LOGIN_IP:'1',ADMIN_WARMUP:'0'},stdio:['ignore','pipe','pipe']})
  for(const stream of [child.stdout,child.stderr])stream.on('data',chunk=>logs+=chunk)
  for(let attempt=0;;attempt++){
    if(await fetch(origin+'/api/me').then(response=>response.status===401).catch(()=>false))break
    if(child.exitCode!==null||attempt>200)throw Error('server failed: '+logs)
    await delay(150)
  }
  const jar={}
  async function api(who,path,{method='GET',data,status=200}={}){
    const response=await fetch(origin+'/api/'+path,{method,headers:{Origin:origin,Cookie:jar[who]??'','Content-Type':'application/json','X-Glol-Ip-Trusted':'1','CF-Connecting-IP':'192.0.2.1'},body:data?JSON.stringify(data):undefined})
    const set=response.headers.get('set-cookie');if(set)jar[who]=set.split(';')[0]
    const body=await response.json().catch(()=>null)
    assert.equal(response.status,status,`${who} ${method} ${path}: ${JSON.stringify(body)}`)
    return body
  }
  async function account(who){
    const email=`${who}@example.test`,password='square-screen-password'
    await api(who,'auth/register',{method:'POST',data:{email,password,nickname:who}})
    let code
    for(let attempt=0;attempt<50&&!code;attempt++){code=logs.match(new RegExp(`DEV_EMAIL ${email} verify (\\d{6})`))?.[1];if(!code)await delay(100)}
    await api(who,'auth/verify',{method:'POST',data:{email,password,code}})
  }
  await account('player');await account('keeper')
  await storage.sql("UPDATE users SET role='admin' WHERE email='keeper@example.test'")

  const initial=await api('anon','square-screen')
  assert.deepEqual({power:initial.power,video:initial.video},{power:screenDefaults.power,video:screenDefaults.video})
  const off={power:false,video:SCREEN_VIDEOS[0].id}
  await api('anon','admin/square-screen',{method:'PUT',data:off,status:401})
  await api('player','admin/square-screen',{method:'PUT',data:off,status:403})
  await api('keeper','admin/square-screen',{method:'PUT',data:{power:true,video:'https://www.bilibili.com/video/BV1'},status:400})
  const saved=await api('keeper','admin/square-screen',{method:'PUT',data:off})
  assert.equal(saved.power,false);assert.ok(saved.updatedAt>Date.now()-60000)
  const seen=await api('player','square-screen')
  assert.equal(seen.power,false)
  await api('player','square-screen',{method:'PUT',data:{power:true,video:SCREEN_VIDEOS[0].id},status:405})
  const audit=(await storage.sql("SELECT actor_id FROM admin_audit WHERE target_type='square-screen'"))[0].results
  assert.equal(audit.length,1)
  console.log('square screen API: public read, admin-only write, audit trail — ok')
}finally{
  child?.kill()
  await storage.close?.()
}
