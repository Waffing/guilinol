import {AVATAR_KEY} from '../../../lib/avatar'
import {ACHIEVEMENTS_KEY,mergeAchievements,readAchievements,readJournal,sameMilestones} from '../achievements/store'
import {SAVE_STORAGE_KEY,LEGACY_STAMPS_KEY,flushThrottledSave,loadLocalSave,sanitizeSave} from './save'
import {GUEST_MERGE_KEY,settleEconomy} from './economy-sync'

const ownerKey='glol.save.owner', keys=[SAVE_STORAGE_KEY,LEGACY_STAMPS_KEY,AVATAR_KEY,ACHIEVEMENTS_KEY]
const STATS_SYNC_MS=300000
let stop=()=>{}, active:string|null=null, initial=Promise.resolve()

function swap(owner:string|null) {
  const previous=localStorage.getItem(ownerKey)
  if(previous===owner)return
  flushThrottledSave()
  // Guest progress carries over into the account it signs in to; leaving an account never does.
  if(previous)window.dispatchEvent(new Event('glol:save-owner-leave'))
  if(previous){
    const archive=keys.map(key=>localStorage.getItem(key))
    localStorage.setItem(`${ownerKey}.${previous}`,JSON.stringify(archive))
    keys.forEach(key=>localStorage.removeItem(key))
  }
  const stored=owner && localStorage.getItem(`${ownerKey}.${owner}`)
  // IDOK-934：游客进度第一次并入这个账号时记下本地余额，由服务端按游客合并规则折算（不直接写进云端）。
  if(owner&&!previous&&!stored){
    try{const money=JSON.parse(localStorage.getItem(SAVE_STORAGE_KEY)??'null')?.money;if(typeof money==='number')localStorage.setItem(GUEST_MERGE_KEY,JSON.stringify({owner,money}))}catch{}
  }
  if(stored){
    const values=JSON.parse(stored)
    keys.forEach((key,index)=>{if(values[index]!=null)localStorage.setItem(key,values[index]);else localStorage.removeItem(key)})
  }
  if(owner)localStorage.setItem(ownerKey,owner);else localStorage.removeItem(ownerKey)
  window.dispatchEvent(new CustomEvent('glol:save-owner-enter',{detail:{fresh:!!previous}}))
  loadLocalSave(undefined,Date.now(),false)
}

export function setCloudAccount(owner:string|null) {
  if(active===owner && localStorage.getItem(ownerKey)===owner)return initial
  stop(); active=null; swap(owner)
  if(!owner)return initial=Promise.resolve()
  active=owner
  const account=owner
  const events=new AbortController(), headers={'X-Save-Owner':owner}
  let running=false, pending=false, timer=0, statsAt=0
  const valid=()=>!events.signal.aborted && localStorage.getItem(ownerKey)===owner
  const schedule=()=>{if(!valid())return; clearTimeout(timer);timer=window.setTimeout(()=>void sync(),350)}
  async function sync(){
    if(!valid()||!navigator.onLine)return
    if(running){pending=true;return}
    running=true
    try{
      flushThrottledSave()
      // 先把本地账本里没结算的交易交给服务端裁定，随后拉到的存档余额就是服务端钱包余额。
      await settleEconomy(account,headers,AbortSignal.any([events.signal,AbortSignal.timeout(8000)])).catch(()=>'failed')
      if(!valid())return
      const signal=AbortSignal.any([events.signal,AbortSignal.timeout(5000)])
      const response=await fetch('/api/me/save',{headers,signal})
      if(!response.ok)return
      let remote=await response.json()
      if(!valid())return
      flushThrottledSave()
      const original=localStorage.getItem(SAVE_STORAGE_KEY)
      const local=original?JSON.parse(original):!remote.save&&document.body.dataset.mode==='walk'?loadLocalSave(undefined,Date.now(),false).save:null
      const wins=local && (!remote.save || local.updatedAt>remote.save.updatedAt)
      const base=wins?sanitizeSave(local).save:remote.save&&sanitizeSave(remote.save).save
      const before=base&&readAchievements(remote.save?.achievements)
      // Achievements merge on their own: the winning save keeps its money, garage and time.
      const merged=base&&mergeAchievements(mergeAchievements(readJournal(localStorage),readAchievements(local?.achievements)),before!)
      const stale=merged&&(!sameMilestones(merged,before!)||Date.now()-statsAt>STATS_SYNC_MS&&JSON.stringify(merged.stats)!==JSON.stringify(before!.stats))
      if(base && merged && (wins||stale)){
        const body={...base,achievements:merged,updatedAt:wins?base.updatedAt:base.updatedAt+1}
        const put=await fetch('/api/me/save',{method:'PUT',headers:{...headers,'Content-Type':'application/json','If-Match':`"${remote.revision}"`},body:JSON.stringify(body),signal})
        if(!put.ok){if(put.status===409)pending=true;return}
        remote=await put.json()
        statsAt=Date.now()
      }
      if(!valid() || !remote.save)return
      flushThrottledSave()
      if(localStorage.getItem(SAVE_STORAGE_KEY)!==original){pending=true;return}
      const winner=sanitizeSave(remote.save).save, text=JSON.stringify(winner)
      if(text!==original){
        localStorage.setItem(SAVE_STORAGE_KEY,text)
        localStorage.setItem(LEGACY_STAMPS_KEY,JSON.stringify(winner.spotsFound))
        if(winner[AVATAR_KEY])localStorage.setItem(AVATAR_KEY,JSON.stringify(winner[AVATAR_KEY]))
        loadLocalSave(undefined,Date.now(),false)
      }
    }catch{/* Local storage remains authoritative until a successful exchange. */}
    finally{running=false;if(pending){pending=false;schedule()}}
  }
  const options={signal:events.signal}
  window.addEventListener('glol:save-written',schedule,options)
  window.addEventListener('glol:achievements-written',schedule,options)
  window.addEventListener('online',schedule,options)
  window.addEventListener('focus',schedule,options)
  window.addEventListener('storage',event=>{
    if(event.key===ownerKey && !valid())location.reload()
    if(event.key===SAVE_STORAGE_KEY)schedule()
  },options)
  const interval=setInterval(()=>{if(!document.hidden)void sync()},30000)
  stop=()=>{events.abort();clearInterval(interval);clearTimeout(timer)}
  return initial=sync()
}
