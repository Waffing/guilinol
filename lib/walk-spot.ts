import {type Env,Problem,invalid,now,sessionAccount,sessionHash,unauthorized} from './auth'
import {validView} from './feedback-contract'

// 上次退出的位置（IDOK-620）：个人模式记步行落点，游览模式记镜头，换设备也能回到原处。
// 联机模式不走这里：联机位置由联机服务自己记，不收客户端报的坐标。
export const SPOT_MODES = ['solo','tour'] as const
export type SpotMode = typeof SPOT_MODES[number]
const finite = (value:unknown, limit:number):value is number => typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= limit

/** 与前端本地记录同一格式：solo={x,z,yaw,t}，tour={v,t}。只留认识的字段，非法返回 null。 */
export function cleanSpot(mode:unknown, value:unknown):Record<string,unknown>|null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const r = value as Record<string,unknown>
  if (!finite(r.t,Number.MAX_SAFE_INTEGER) || r.t <= 0) return null
  const t = Math.min(Math.round(r.t),Date.now())
  if (mode === 'solo') return finite(r.x,50000) && finite(r.z,50000) && finite(r.yaw,1000) ? {x:r.x,z:r.z,yaw:r.yaw,t} : null
  if (mode === 'tour') return validView(r.v,'saved') ? {v:r.v,t} : null
  return null
}

export async function walkSpot(request:Request, env:Env) {
  const method = request.method
  if (method !== 'GET' && method !== 'POST') throw new Problem(405,'method','不支持的请求方式')
  if (method === 'POST' && request.headers.get('Origin') !== new URL(request.url).origin) throw new Problem(403,'origin','请求来源不符')
  const user = await sessionAccount(env.DB,await sessionHash(request))
  if (!user) unauthorized()
  const reply = (data:unknown) => Response.json(data,{headers:{'Cache-Control':'no-store'}})
  if (method === 'GET') {
    const rows = await env.DB.prepare('SELECT mode,payload FROM walk_spot WHERE user_id=?').bind(user.id).all<{mode:string;payload:string}>()
    const spots:Record<string,unknown> = {}
    for (const row of rows.results) { try { spots[row.mode] = JSON.parse(row.payload) } catch { /* 坏记录当没有 */ } }
    return reply({spots})
  }
  const text = await request.text()
  if (text.length > 4096) throw new Problem(413,'spot_size','位置记录过大')
  let body:{owner?:unknown;mode?:unknown;spot?:unknown}|null = null
  try { body = JSON.parse(text) } catch { invalid() }
  if (body?.owner !== user.id) throw new Problem(409,'account_changed','登录账号已变更')
  const spot = cleanSpot(body.mode,body.spot)
  if (!spot) invalid()
  // 旧设备迟到的请求不能盖掉更新的位置。
  await env.DB.prepare(`INSERT INTO walk_spot(user_id,mode,payload,saved_at,updated_at) VALUES(?,?,?,?,?)
    ON CONFLICT(user_id,mode) DO UPDATE SET payload=excluded.payload,saved_at=excluded.saved_at,updated_at=excluded.updated_at
    WHERE excluded.saved_at>=walk_spot.saved_at`)
    .bind(user.id,body.mode as string,JSON.stringify(spot),spot.t as number,now()).run()
  return reply({ok:true})
}
