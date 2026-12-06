import sites from '../../rt/travel-sites.json'
export type TravelReply={ok:boolean;code?:string;leave?:boolean;rejoinAfterMs?:number}
export type LandingPermission=boolean|(()=>void)
type Handler=(reason:string,x:number,z:number)=>Promise<LandingPermission>
let handler:Handler|undefined
export function bindTravel(value?:Handler){handler=value}
export function allowLanding(reason:string,x:number,z:number){return handler?handler(reason,x,z):Promise.resolve(true)}
export async function enterLanding(reason:string,x:number,z:number,enter:()=>Promise<boolean>){
  const permission=await allowLanding(reason,x,z)
  if(!permission)return false
  try{return await enter()}finally{if(typeof permission==='function')permission()}
}
export function travelTarget(reason:string,x:number,z:number){
  const group=reason.split(':')[0]
  // creator:* 站点只给新角色第一次进城用（IDOK-1075），地图 / 航班传送不能借它落地。
  return Object.entries(sites).find(([id,[tx,tz]])=>{
    const site=id.split(':')[0]
    if(site==='creator'&&group!=='creator')return false
    return (reason===id||group==='map'||group==='flight'||group===site)&&Math.hypot(tx-x,tz-z)<3
  })?.[0]
}

/**
 * 新角色入场落点（IDOK-1075）。新号落在机场到达厅门口时，联机连接往往还没建立：落地先在本机完成，
 * 随后的 join 带上 `arrival:'creator'`，由服务端核对（只给没有联机存位的账号放行一次）。
 * main 等这里的结果再开新手引导；被拒时服务端把人放回联机出生点，这里给一句 toast。
 */
export type CreatorVerdict=boolean|'late'
interface CreatorClaim{x:number;z:number;sent:boolean;settled:boolean;promise:Promise<boolean>;resolve:(ok:boolean)=>void}
let creatorClaim:CreatorClaim|undefined
export function claimCreatorArrival(x:number,z:number){
  if(creatorClaim&&!creatorClaim.settled)creatorClaim.resolve(false)
  let resolve:(ok:boolean)=>void=()=>{}
  const promise=new Promise<boolean>(done=>{resolve=done})
  const claim:CreatorClaim={x,z,sent:false,settled:false,promise,resolve:ok=>{if(claim.settled)return;claim.settled=true;if(creatorClaim===claim)creatorClaim=undefined;resolve(ok)}}
  creatorClaim=claim
  return claim
}
/** net：要不要在这次 join 里带上新角色落点声明。 */
export function pendingCreatorClaim(){return creatorClaim&&!creatorClaim.settled?creatorClaim:undefined}
/** net：服务端回了 welcome（relocated 离声明点 ≤ 5 m 即放行），或者在线传送已获批。 */
export function settleCreatorClaim(ok:boolean){
  const claim=pendingCreatorClaim();if(!claim)return
  claim.resolve(ok)
  if(!ok)window.dispatchEvent(new CustomEvent('walk:toast',{detail:{text:'联机服务没有确认机场落点，已回到联机出生点',ms:4200}}))
}
export function cancelCreatorClaim(){pendingCreatorClaim()?.resolve(false)}
/** main：落地后等联机确认；单机直接算放行。超时返回 'late'（声明保留，迟到的结果仍会生效）。 */
export async function creatorVerdict(claim:{promise:Promise<boolean>;resolve:(ok:boolean)=>void},online:boolean,ms=15000):Promise<CreatorVerdict>{
  if(!online){claim.resolve(true);return claim.promise}
  let timer:ReturnType<typeof setTimeout>|undefined
  const late=new Promise<'late'>(done=>{timer=setTimeout(()=>done('late'),ms)})
  try{return await Promise.race([claim.promise,late])}finally{clearTimeout(timer)}
}
export function rejectTravel(code?:string){
  const messages:Record<string,string>={combat:'战斗中无法传送',cooldown:'传送冷却中，请稍后',site:'此位置不支持联机传送',reason:'此位置不支持联机传送',timeout:'传送请求超时，请重试',busy:'传送请求处理中，请稍后'}
  window.dispatchEvent(new CustomEvent('walk:toast',{detail:messages[code??'']??'联机传送未完成，请重试'}))
  return false as const
}
export async function prepareTravel(reason:string,x:number,z:number,request:(target:string|null)=>Promise<TravelReply>,leave:(delay:number)=>()=>void){
  const target=travelTarget(reason,x,z)??null,reply=await request(target)
  if(!reply.ok)return rejectTravel(reply.code)
  if(reply.leave&&typeof reply.rejoinAfterMs==='number')return leave(reply.rejoinAfterMs)
  if(target)return true
  return rejectTravel()
}
