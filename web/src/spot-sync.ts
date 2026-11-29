// 上次退出的位置存服务端（IDOK-620）。本地记录照旧（离线可用），登录后与 /api/walk/spot 对账：
// 谁的保存时间新用谁的。联机模式的位置由联机服务记录，不走这里。
import {timeoutSignal, safeStore, sendOnExit} from './lib/compat'
import {LAST_VIEW_KEY} from './lastview'

export type SpotMode = 'solo'|'tour'
export const SOLO_SPOT_KEY = 'glol.soloSpot'
const KEYS:Record<SpotMode,string> = {solo:SOLO_SPOT_KEY,tour:LAST_VIEW_KEY}
const OWNER_KEY = 'glol.spot.owner'
const PUSH_MS = 15000
let owner:string|null = null
let pulled = false
const sent:Record<SpotMode,string> = {solo:'',tour:''}
const lastPush:Record<SpotMode,number> = {solo:-Infinity,tour:-Infinity}

type Entry = {t?:unknown}&Record<string,unknown>
const parse = (raw:string|null):Entry|null => { try { const r = JSON.parse(raw ?? 'null'); return r && typeof r === 'object' && !Array.isArray(r) ? r : null } catch { return null } }
const time = (entry:Entry|null) => typeof entry?.t === 'number' && Number.isFinite(entry.t) ? entry.t : 0
/** 去掉时间戳后的内容：站着不动就不用反复上报。 */
const content = (entry:Entry) => JSON.stringify({...entry,t:0})

/** 进游戏前调用：换了账号先清掉上一个人的位置，再取服务端较新的那份。失败不挡进游戏。 */
export async function pullSpots(account:string):Promise<void> {
  if (owner === account && pulled) return
  const previous = safeStore.getItem(OWNER_KEY)
  if ((previous && previous !== account) || (owner && owner !== account)) for (const key of Object.values(KEYS)) safeStore.removeItem(key)
  owner = account; pulled = false
  sent.solo = sent.tour = ''
  safeStore.setItem(OWNER_KEY,account)
  try {
    const response = await fetch('/api/walk/spot',{cache:'no-store',signal:timeoutSignal(4000)})
    if (!response.ok) return
    const {spots} = await response.json() as {spots?:Record<string,Entry>}
    if (owner !== account) return
    for (const mode of Object.keys(KEYS) as SpotMode[]) {
      const remote = spots?.[mode]
      if (remote && typeof remote === 'object' && time(remote) >= time(parse(safeStore.getItem(KEYS[mode])))) {
        safeStore.setItem(KEYS[mode],JSON.stringify(remote)); sent[mode] = content(remote)
      }
    }
    pulled = true
  } catch { /* 离线：用本地那份 */ }
}

/** 本地刚记下新位置后调用。exit=true 用页面关闭也送得出去的方式，不受节流限制。 */
export function pushSpot(mode:SpotMode, exit = false):void {
  if (!owner) return
  const entry = parse(safeStore.getItem(KEYS[mode]))
  if (!entry || !time(entry)) return
  const key = content(entry), account = owner, at = performance.now()
  if (key === sent[mode] || (!exit && at - lastPush[mode] < PUSH_MS)) return
  lastPush[mode] = at
  const data = {owner:account,mode,spot:entry}
  if (exit) { sendOnExit('/api/walk/spot',data); return }
  void fetch('/api/walk/spot',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data),signal:timeoutSignal(8000)})
    .then(response => {
      if (response.ok) { if (owner === account) sent[mode] = key }
      else if (response.status === 401 || response.status === 409) { if (owner === account) owner = null }
    }).catch(() => { /* 下一轮再传 */ })
}
