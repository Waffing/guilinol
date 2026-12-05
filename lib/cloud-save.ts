import {type Env,Problem,invalid,now,sessionAccount,sessionHash,unauthorized} from './auth'
import {AVATAR_KEY,hydrateServerAvatar} from './avatar'
import {SAVE_MAX_BYTES,SAVE_SCHEMA_VERSION,checkSaveV2,isGameSave,migrateSave} from './save-schema'

async function readSave(request:Request) {
  const reader=request.body?.getReader()
  if(!reader)invalid()
  const decoder=new TextDecoder();let size=0,text=''
  for(;;){
    const {done,value}=await reader.read();if(done)break
    size+=value.byteLength
    if(size>SAVE_MAX_BYTES){await reader.cancel();throw new Problem(413,'save_size','存档超过 64 KiB')}
    text+=decoder.decode(value,{stream:true})
  }
  try{return JSON.parse(text+decoder.decode())}catch{invalid()}
}

export async function cloudSave(request:Request,env:Env) {
  const method=request.method
  if(method!=='PUT' && method!=='GET')throw new Problem(405,'method','不支持的请求方式')
  if(method==='PUT' && request.headers.get('Origin')!==new URL(request.url).origin)throw new Problem(403,'origin','请求来源不符')
  const user=await sessionAccount(env.DB,await sessionHash(request))
  if(!user)unauthorized()
  if(request.headers.get('X-Save-Owner')!==user.id)throw new Problem(409,'account_changed','登录账号已变更')
  const row=await env.DB.prepare('SELECT payload_json,revision,updated_at FROM player_saves WHERE user_id=?').bind(user.id).first<{payload_json:string;revision:number;updated_at:number}>()
  let existing:any=null
  try{existing=row?JSON.parse(row.payload_json):null}catch{existing=null}
  // 老版本的行在读出时按版本链迁移（只改返回值，不回写）；没有钱的行不算游戏存档。
  const migrated=migrateSave(existing)
  const current=migrated.ok?migrated.save:existing
  // IDOK-934：有服务端钱包时，云存档里的钱一律以钱包为准；客户端提交的 money 不会写进去。
  const wallet=env.economy?await env.economy.wallet(user.id):null
  const save=isGameSave(current)?{...current,updatedAt:current.updatedAt??row!.updated_at*1000,...(wallet?{money:wallet.balance}:{})}:null
  const reply=(data:unknown)=>Response.json(data,{headers:{'Cache-Control':'no-store'}})
  if(method==='GET')return reply({save,revision:row?.revision??0})
  if(request.headers.get('If-Match')!==`"${row?.revision??0}"`)throw new Problem(409,'conflict','请重新读取存档')
  let next=await readSave(request)
  if(checkSaveV2(next))invalid()
  if(save && save.updatedAt>=next.updatedAt)return reply({save,revision:row!.revision})
  const confirmed=save?.economy?.helicopterTours??0
  if((next.economy?.helicopterTours??0)!==confirmed){
    if(save)return reply({save,revision:row!.revision})
    invalid()
  }
  if(wallet)next.money=wallet.balance
  // 新出现的服装、车辆、改装要有已入账的购买；原有的保留（IDOK-934，server/ownership.mjs）。
  if(wallet&&env.ownership)next=(await env.ownership(user.id,current,next)).save
  delete next[AVATAR_KEY]
  if(existing?.[AVATAR_KEY]){
    next[AVATAR_KEY]=existing[AVATAR_KEY]
    const hydrated=hydrateServerAvatar(next)
    if(hydrated)next[AVATAR_KEY]=hydrated
  }
  const payload=JSON.stringify(next)
  if(new TextEncoder().encode(payload).length>SAVE_MAX_BYTES)throw new Problem(413,'save_size','存档超过 64 KiB')
  const result=await env.DB.prepare(`INSERT INTO player_saves(user_id,schema_version,revision,payload_json,client_updated_at,updated_at)
    VALUES(?,?,1,?,?,?) ON CONFLICT(user_id) DO UPDATE SET schema_version=excluded.schema_version,revision=player_saves.revision+1,payload_json=excluded.payload_json,
    client_updated_at=excluded.client_updated_at,updated_at=excluded.updated_at WHERE player_saves.revision=?`)
    .bind(user.id,SAVE_SCHEMA_VERSION,payload,Math.floor(next.updatedAt/1000),now(),row?.revision??0).run()
  if(!result.meta.changes)throw new Problem(409,'conflict','请重新读取存档')
  return reply({save:next,revision:(row?.revision??0)+1})
}
