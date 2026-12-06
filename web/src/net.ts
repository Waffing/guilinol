import {config as combatConfig,type CombatPacket} from './combat/net'
import type {AnimationClip,Scene,Camera} from 'three'
import type {Avatar} from '../../lib/avatar'
import {bindChat,receiveChat,setChatSelf} from './chat-store'
import {players,type Pose} from './net-players'
import {onUser} from './ui/account'
import type {MpStatus} from './ui/mp-pref'
import {setRoster,clearRoster,type RosterPlayer} from './mp-roster'
import {fingerprint,deviceSummary} from './fingerprint'
import {bindTravel,pendingCreatorClaim,prepareTravel,rejectTravel,settleCreatorClaim,travelTarget,type TravelReply} from './mp-travel'
import {fault} from './telemetry'
import {WS_MALFORMED_CLOSE_CODE,parseWsFrame} from './lib/ws-frame'
import {poseChannel} from './pose-channel'

import {bindRide,clearRide,isPassenger,receiveRide} from './carpool/state'
import {myParking,receiveParking,setParkingUid} from './game/room-parking'
import type {CaptureClientContext, CheatCapturePacket} from './cheat-capture'

function publish(detail:MpStatus){window.dispatchEvent(new CustomEvent('glol:mp-status',{detail}))}

type State='connecting'|'online'|'offline'|'replaced'
export type ActivityReport={act:string;detail?:string}
export type MobilityMode='foot'|'bike'|'bicycle'|'car'|'boat'|'drone'
export type MobilityState={mode:MobilityMode;id?:string}
let rosterRequester:(()=>void)|null=null
let subCount=0
/** 地图 / 玩家列表调用：on=true 开始收远距离名册，false 停止。引用计数，两个面板同时开也安全。
 *  计数放在模块级：地图可能比 socket 先打开，联网后要补发订阅。 */
export function requestRoster(on:boolean){subCount=Math.max(0,subCount+(on?1:-1));rosterRequester?.()}

export function attachNet(scene:Scene,clips:AnimationClip[],getPose:()=>Pose,getAvatar:()=>Avatar,camera:Camera,getActivity?:()=>ActivityReport,onCombat?:(p:CombatPacket,self:string)=>void,onSetback?:(x:number,y:number,z:number,code?:string)=>void,getCaptureContext?:()=>CaptureClientContext,getMobility?:()=>MobilityState,onMountRejected?:(reason:string)=>void,restoreHeight?:(x:number,y:number,z:number,valid:()=>boolean)=>Promise<number>) {
  const peers=players(scene,clips,camera)
  // 位置快照的二进制通道。Worker 解不出来（老浏览器、Worker 被禁用、解包异常）
  // 就永久降级回 JSON，不能让一次失败把整局联机打掉。
  // guiling.pose.json=1 可用于线上临时排查。
  let poseBinary=typeof Worker!=='undefined'&&localStorage.getItem('guiling.pose.json')!=='1'
  let channel:ReturnType<typeof poseChannel>|undefined
  function closeChannel(){channel?.close();channel=undefined}
  function ensureChannel(ws:WebSocket){
    if(!poseBinary)return undefined
    if(channel)return channel
    try{
      ws.binaryType='arraybuffer'
      const worker=new Worker(new URL('./pose.worker.ts',import.meta.url),{type:'module'})
      channel=poseChannel(worker,(id,pose)=>{if(socket===ws)peers.move(id,pose)},()=>{
        // Worker 挂了：永久降级，重连时不再声明 pose1
        poseBinary=false;closeChannel()
        try{ws.close(4002,'pose worker unavailable')}catch{}
      })
      return channel
    }catch{poseBinary=false;return undefined}
  }
  let travelReply:((reply:TravelReply)=>void)|undefined
  let arrival:'restore'|'travel'|'resume'='restore'
  let landingPaused=false,rejoinTimer=0
  let account:string|null|undefined
  // 被封禁 / 票据被拒：不会有连接来改位置了，别把人一直停在「正在连接」
  let released=false
  let travelSequence=0
  let joinClaim:ReturnType<typeof pendingCreatorClaim>
  bindTravel(async(reason,x,z)=>{
    const cur=getPose(),dist=Math.hypot(cur.x-x,cur.z-z)
    if(landingPaused && dist>24)return rejectTravel('cooldown')
    const taxi=reason==='taxi',target=taxi?null:travelTarget(reason,x,z)??null
    if(state!=='online'||dist<=24)return true
    if(travelReply)return rejectTravel('busy')
    if(!target&&!taxi&&dist>200)return rejectTravel('site')
    const precheck=taxi||dist<=200
    const granted=await prepareTravel(reason,x,z,()=>new Promise(resolve=>{
      const timeout=setTimeout(()=>travelReply?.({ok:false,code:'timeout'}),4000)
      travelReply=result=>{clearTimeout(timeout);travelReply=undefined;resolve(result)}
      send({t:'travel',seq:++travelSequence,reason:reason.split(':')[0],target:taxi?'taxi':target,...(taxi?{x,z}:{}),...(precheck?{precheck:true}:{})})
    }),delay=>{
      const earliest=performance.now()+delay
      landingPaused=true;stop();arrival='travel'
      return ()=>{if(!disposed)rejoinTimer=window.setTimeout(()=>{landingPaused=false;if(account&&!disposed)void connect()},Math.ceil(Math.max(0,earliest-performance.now())))}
    })
    // 已在线时新角色落点走普通传送：服务端批了就算确认（IDOK-1075）
    if(granted===true&&target?.startsWith('creator:'))settleCreatorClaim(true)
    return granted
  })
  let socket:WebSocket|undefined,attempt=0,generation=0,timer=0,lastSent=-Infinity,lastRoster=-Infinity,lastActCheck=-Infinity,disposed=false
  let lastRosterV=0,rosterPaused=false,subTimer=0
  let lastActKey='',lastMobKey=''
  let mobilitySeq=0
  let state:State='offline',online=0
  // AOI 之后 peers 只有身边 ~150m 的人；整座城的人来自服务端每 5s 一次的 roster（只有位置，没有朝向）
  let myId='',myUid=0,myName='',far=new Map<string,RosterPlayer>()
  const badge=new URLSearchParams(location.search).has('debug')?document.createElement('output'):null
  if(badge){badge.style.cssText='position:fixed;top:0;right:0;z-index:99;background:white;color:black';document.body.append(badge)}
  let sequence=0, desired=0, sent=-1
  let sentTimes:number[]=[]
  function flushEmote(){
    if(state!=='online'||desired===sent)return
    const now=performance.now()
    sentTimes=sentTimes.filter(t=>now-t<1010)
    if(desired && sentTimes.length>=2)return
    send({t:'emote',id:desired,s:++sequence});sent=desired;if(desired)sentTimes.push(now)
  }
  function emote(id:number){if(id===desired&&id)sent=-1;desired=id;flushEmote()}
  function status(){return {state,online}}
  function update(next:State,count=0,halted=false){state=next;online=count;bindChat(next==='online'?send:undefined);if(next!=='online'){far.clear();clearRoster();onCombat?.({id:myId,hp:combatConfig.hpMax,dn:0,remaining:0,progress:0,helper:''},myId)}if(badge)badge.textContent=`${state} · ${online}`;publish({state,online,joining:!!account&&arrival==='restore'&&!released,halted})}
  function send(packet:object){if(socket?.readyState===WebSocket.OPEN)socket.send(JSON.stringify(packet))}
  // 远距离名册订阅：只在打开大地图/玩家列表时开，关闭即退订；45s 续订防止被服务端按超时清理
  function applySub(){
    if(subCount>0){
      send({t:'roster_sub',since:lastRosterV})
      if(!subTimer)subTimer=window.setInterval(()=>{if(subCount>0)send({t:'roster_ping'})},45000)
    }else{
      if(subTimer){clearInterval(subTimer);subTimer=0}
      send({t:'roster_unsub'});far.clear()
    }
  }
  bindRide(send)
  rosterRequester=applySub
  if(subCount>0)applySub()   // 地图先开了、后联网：连上即补订阅
  // 不能像以前那样 6 次之后永久放弃：满员、同一出口 IP 挤爆、切后台被断，都是暂时的。
  // 一旦放弃，玩家只能刷新页面，表现出来就是「联机时好时坏」。
  function retry(fixed?:number,quiet=false){
    // quiet：CDN 大陆节点 40–60 秒会掐一次长连接，这种断开必须无感续连——
    // 不切 offline、不显示「联机中」，界面上的在线人数和场景都不动
    if(!quiet)update('offline')
    if(disposed)return
    const backoff=fixed??Math.min(1000*2**Math.min(attempt++,5),16000)
    timer=window.setTimeout(()=>{void connect(quiet)},Math.round(backoff*(0.8+Math.random()*0.4)))
  }
  async function connect(quiet=false){
    if(landingPaused||disposed)return
    // 复用在用的连接：切偏好、重复触发、取票竞态都不能再建第二条（一条 tab 只许一条 socket）
    if(socket&&(socket.readyState===WebSocket.OPEN||socket.readyState===WebSocket.CONNECTING))return
    clearTimeout(timer)
    const version=++generation;released=false;if(!quiet)update('connecting')
    try{
      const response=await fetch('/api/rt/ticket',{method:'POST',credentials:'same-origin'})
      if(version!==generation)return
      if(response.status===403){released=true;update('offline');return}
      if(!response.ok)throw Error('ticket unavailable')
      const {ticket}=await response.json();if(version!==generation)return
      const endpoint=localStorage.getItem('guiling.ws')||`${location.protocol==='https:'?'wss':'ws'}://${location.host}/ws`
      const previous=socket
      if(previous){previous.onopen=previous.onmessage=previous.onclose=previous.onerror=null;try{previous.close(1000,'replace')}catch{}}
      const ws=new WebSocket(endpoint);socket=ws;welcomed=false
      // 必须在 onmessage 之前就把 binaryType 设成 arraybuffer，否则收到的
      // 二进制帧会是 Blob，永远进不了 ArrayBuffer 分支——而 channel 又只在
      // 那个分支里才会被创建，形成死锁：不设类型收不到 ArrayBuffer，
      // 收不到就不建 channel。这里提前建好。
      if(poseBinary)ensureChannel(ws)
      let badFrames=0
      ws.onopen=()=>{badFrames=0;if(version===generation){const initial=getActivity?.();lastActKey=initial?`${initial.act}|${initial.detail??''}`:'';const mob=getMobility?.();lastMobKey=mob?`${mob.mode}|${mob.id??''}`:'';joinClaim=arrival==='restore'?pendingCreatorClaim():undefined;if(joinClaim)joinClaim.sent=true
        // IDOK-1075：新角色落在机场时，join 声明 creator 落点，服务端核对后放行或放回原处
        const joinArrival=joinClaim?'creator':arrival
        send({t:'join',ticket,fp:fingerprint(),dev:deviceSummary(),avatar:getAvatar(),caps:['roster3','vstate1',...(poseBinary?'pose1':'')],...(initial?{act:initial.act,actDetail:initial.detail}:{}),...(mob?{vmode:mob.mode,...(mob.id?{vid:mob.id}:{})}:{}),arrival:joinArrival,...(joinArrival==='restore'?{}:getPose())})}}
      ws.onmessage=async event=>{
        if(version!==generation)return
        // 二进制位置快照：首字节 0x51 是魔数，和 JSON 的 '{'(0x7B) 不撞。
        // 解码放在 Worker 里，主线程只收解析好的结构。
        if(event.data instanceof ArrayBuffer){(channel??ensureChannel(ws))?.push(event.data);return}
        const parsed=parseWsFrame(event.data)
        if(!parsed.ok){
          badFrames++
          console.warn('[net] malformed WS frame',{badFrames,reason:parsed.reason,snippet:parsed.snippet})
          if(badFrames===1)fault('error','net.ts',113,new SyntaxError(parsed.reason))
          if(badFrames>=3){try{ws.close(WS_MALFORMED_CLOSE_CODE,'malformed')}catch{}}
          return
        }
        badFrames=0
        const msg=parsed.msg as any
        switch(msg.t){
          case 'travel_result':if(msg.seq===travelSequence)travelReply?.(msg);break
          case 'cheat_capture':{
            const packet=msg as CheatCapturePacket
            if(typeof packet.id==='string'&&typeof packet.token==='string'){
              void import('./cheat-capture').then(module=>module.triggerCheatCapture(packet,()=>{
                if(getCaptureContext){
                  const snap=getCaptureContext()
                  return {...snap,uid:snap.uid||myUid,nickname:snap.nickname||myName}
                }
                const pose=getPose(),act=getActivity?.()
                return {
                  uid:myUid,nickname:myName,
                  activity:act?.act??'walk',activityDetail:act?.detail??'',
                  stateLabel:act?.detail||act?.act||'步行',
                  speedMs:pose.v??0,verticalSpeedMs:0,grounded:pose.gr!==0,
                  foot:pose.foot!==false,bike:pose.bike??'',
                  x:pose.x,y:pose.y,z:pose.z,
                }
              })).catch(()=>{})
            }
            break
          }
          case 'banned':window.dispatchEvent(new CustomEvent('glol:mp-ban',{detail:msg}));break
          case 'chat':case 'chat_hist':case 'chat_del':case 'chat_mute':case 'chat_ack':receiveChat(msg);break
          case 'combat': {
            const old=peers.list().find(p=>p.id===msg.id)?.helper
            if(old)peers.helping(old,'')
            if(msg.helper)peers.helping(msg.helper,msg.id,msg.progress)
            if(msg.id===myId&&msg.by)peers.reveal(msg.by)
            peers.combat(msg);onCombat?.(msg,myId);break
          }
          case 'welcome': sent=0;sentTimes=[];myId=String(msg.me?.id??'');myUid=Number(msg.me?.uid)||0;myName=String(msg.me?.name??'');setChatSelf(myUid);onCombat?.(msg.me,myId);if(subCount>0)send({t:'roster_sub',since:lastRosterV})
            const claim=joinClaim,accepted=!!claim&&!!msg.relocated&&Math.hypot(msg.relocated.x-claim.x,msg.relocated.z-claim.z)<=5
            joinClaim=undefined
            if(msg.relocated&&!accepted){const {x,y,z,code}=msg.relocated
              let floor=y
              if(restoreHeight&&arrival==='restore'){
                const valid=()=>version===generation&&ws===socket&&ws.readyState===WebSocket.OPEN
                try{floor=await restoreHeight(x,y,z,valid)}catch{floor=y}
                if(!valid())return
              }
              onSetback?.(x,floor,z,code);if(code&&code!=='resume_position')rejectTravel(code)}
            // 声明了 creator 落点（或声明还没来得及发出）：按服务端结果确认 / 回落
            if(claim||(arrival==='restore'&&pendingCreatorClaim()))settleCreatorClaim(accepted)
            welcomed=true;arrival='resume';setParkingUid(myUid);lastParkingPacket=undefined;nextParkingAt=0
            // 服务端没续上原来的会话：座位也没了（续上时服务端会补发 ride）
            if(!msg.me?.resumed)clearRide()
            // 续连（CDN 掐断后原地接管）：对账而不是清空重建，否则每 44 秒所有人的模型都会销毁再克隆一遍
            if(msg.me?.resumed){const keep=new Set((msg.players as {id:string}[]).map(p=>p.id))
              for(const p of peers.list())if(!keep.has(p.id))peers.remove(p.id)
              const have=new Set(peers.list().map(p=>p.id))
              for(const player of msg.players)if(have.has(player.id)){peers.move(player.id,player);peers.reconcile(player)}else peers.add(player)
              attempt=0;update('online',msg.online);break}
          case 'players':
            peers.clear();for(const player of msg.players)peers.add(player)
            attempt=0;update('online',msg.online);break
          case 'parking':receiveParking(msg.nearby);break
          case 'online':if(welcomed)update('online',msg.online);break
          case 'roster':far=new Map();for(const [id,name,x,z,joinedAt] of msg.players as [string,string,number,number,number][])if(id!==myId)far.set(id,{id,name,x,z,yaw:0,v:0,bike:false,joinedAt,far:true});lastRoster=-Infinity;break
          // 服务端没认可这次上车/上船/起飞：只处理当前这次请求的拒绝，退回步行并对齐到服务端位置
          case 'vstate_ack':{
            const local=getMobility?.()
            if(msg.ok!==false || (msg.seq!=null && msg.seq!==mobilitySeq) || !local || `${local.mode}|${local.id??''}`!==lastMobKey)break
            onMountRejected?.(msg.reason)
            if([msg.x,msg.y,msg.z].every(Number.isFinite))onSetback?.(msg.x,msg.y,msg.z)
            lastMobKey=msg.mode==='foot'?'foot|':''
            break}
          // 服务端判定这次移动不合法（超速/飞天/非法瞬移）：把自己拉回服务端认可的位置
          case 'setback':{
            if(isPassenger())break
            if(typeof msg.x==='number'&&typeof msg.z==='number')onSetback?.(msg.x,typeof msg.y==='number'?msg.y:0,msg.z)
            break}
          // 按需名册：只在打开大地图/玩家列表时订阅；near 是附近快照，full 是全量，其余是增量
          case 'roster3':{
            if(msg.paused){rosterPaused=true;lastRosterV=msg.v??lastRosterV;break}
            rosterPaused=false
            if(typeof msg.v==='number')lastRosterV=msg.v
            if(msg.full||msg.near){
              far=new Map()
              const list=(msg.full??msg.near??[]) as [string,string,number,number][]
              for(const [id,name,x,z] of list)if(id!==myId)far.set(id,{id,name,x,z,yaw:0,v:0,bike:false,far:true})
            }else{
              for(const id of (msg.del??[]) as string[])far.delete(id)
              for(const [id,name,x,z] of (msg.add??[]) as [string,string,number,number][])if(id!==myId)far.set(id,{id,name,x,z,yaw:0,v:0,bike:false,far:true})
              for(const [id,x,z] of (msg.up??[]) as [string,number,number][]){const q=far.get(id);if(q){q.x=x;q.z=z}}
            }
            if(typeof msg.total==='number')online=msg.total
            lastRoster=-Infinity;break}
          // 增量名册：只发新增/离开/移动≥2m 的人，每 30s 一次全量对账（服务端保证）
          case 'roster2':{
            if(msg.full){far=new Map();for(const [id,name,x,z,joinedAt] of msg.full as [string,string,number,number,number][])if(id!==myId)far.set(id,{id,name,x,z,yaw:0,v:0,bike:false,joinedAt,far:true})}
            else{
              for(const id of (msg.del??[]) as string[])far.delete(id)
              for(const [id,name,x,z] of (msg.add??[]) as [string,string,number,number][])if(id!==myId)far.set(id,{id,name,x,z,yaw:0,v:0,bike:false,far:true})
              for(const [id,x,z] of (msg.up??[]) as [string,number,number][]){const p=far.get(id);if(p){p.x=x;p.z=z}}
            }
            lastRoster=-Infinity;break}
          case 'join':peers.add(msg.player);break
          case 'leave':peers.remove(msg.id);break
          case 'pos':peers.move(msg.id,msg);break
          case 'emote':peers.emote(msg.from,msg.id,msg.s);break
          // IDOK-613: 无人机挂真人需要在场的本人确认；服务端只做定向转发。
          case 'drone_mount_req':window.dispatchEvent(new CustomEvent('glol:drone-mount-req',{detail:{from:msg.from,name:msg.name,req:msg.req}}));break
          case 'drone_mount_res':window.dispatchEvent(new CustomEvent('glol:drone-mount-res',{detail:{from:msg.from,req:msg.req,ok:!!msg.ok}}));break
          // 牌局联机：服务端只转发 cards 信封，业务校验在 cards/room.ts（host 权威）。
          case 'ride':receiveRide(msg);break
          case 'ride_ack':window.dispatchEvent(new CustomEvent('glol:ride-ack',{detail:msg}));break
          case 'cards':window.dispatchEvent(new CustomEvent('glol:cards-net',{detail:msg}));break
          // IDOK-853：服务端运算的公交车队近况（bus/authority.ts 接收）
          case 'bus':window.dispatchEvent(new CustomEvent('glol:bus-net',{detail:msg}));break
          case 'avatar':peers.avatar(msg.id,msg.avatar);break
        }
      }
      ws.onclose=event=>{if(version!==generation)return;socket=undefined
        // 续连快连路径：先别清场景。welcome 会整体替换 peers，
        // 清了反而会让所有模型空一帧、每 44 秒闪一次。
        const quietClose=event.code===1006||event.code===1005||event.code===1011
        if(!quietClose)peers.clear()
        // 4001 = 同账号在别处在线（可能只是上次的旧连接还没被服务端回收）→ 等几秒再连
        // 另一台设备/标签页一直在线时会持续 4001，所以从 4s 起照常指数退避，不按固定间隔轮询
        // replaced = 另一台设备接管了同一个账号：这不是故障，别自动重连（否则两台设备会互相顶）
        if(event.code===4001&&/replaced/i.test(String(event.reason)))update('replaced',0,true)
        else if(event.code===4001){attempt=Math.max(attempt,2);retry()}
        // 4003 有两种：票据过期（第一次 1.2s 后重新取票，之后指数退避，免得票据一直被拒时每秒打一次）和被封禁（停下）
        else if(event.code===4003){if(/banned/i.test(String(event.reason))){released=true;update('offline')}else retry(attempt++===0?1200:undefined)}
        // 1006/1005/1011：连接被中间层掐断（CDN 节点、切网、息屏），服务端保留了 20 秒会话。
        // 前三次静默 250ms 直接续上；连续失败才回到正常的退避 + 显式 offline。
        else if(event.code===1006||event.code===1005||event.code===1011){const quick=attempt<3;retry(quick?250:undefined,quick)}
        else retry()}
    }catch{if(version===generation)retry()}
  }
  function stop(){closeChannel();clearRide('left');generation++;clearTimeout(timer);travelReply?.({ok:false});socket?.close(1000,'stop');socket=undefined;peers.clear();update('offline')}
  function avatarChanged(){if(state==='online')send({t:'avatar',avatar:getAvatar()})}
  let welcomed=false
  function syncMobility(pose:Pose){
    if(!getMobility)return
    const next=getMobility()
    const key=`${next.mode}|${next.id??''}`
    if(key===lastMobKey)return
    lastMobKey=key
    send({t:'vstate',seq:++mobilitySeq,mode:next.mode,...(next.id?{id:next.id}:{}),x:pose.x,y:pose.y,z:pose.z})
  }
  let lastParkingPacket:string|undefined, nextParkingAt=0
  function tick(dt:number){if(state!=='online'||!welcomed){if(lastParkingPacket!==undefined){setParkingUid(0);lastParkingPacket=undefined}return}
    flushEmote();const pose=getPose(),now=performance.now()
    syncMobility(pose)
    if(now>=nextParkingAt){
      nextParkingAt=now+1500
      const parked=myParking(getMobility?.().id), packet=JSON.stringify(parked)
      send({t:'parking',...(packet===lastParkingPacket?{}:{parked}),reset:lastParkingPacket===undefined});lastParkingPacket=packet
    }
    if(now-lastSent>=50 && socket && socket.bufferedAmount<4096){lastSent=now;send({t:'pos',...pose})}
    if(getActivity&&now-lastActCheck>=500){
      lastActCheck=now
      const next=getActivity()
      const key=`${next.act}|${next.detail??''}`
      if(key!==lastActKey){lastActKey=key;send({t:'act',act:next.act,detail:next.detail??''})}
    }
    peers.tick(dt,pose)
    if(now-lastRoster>=300){lastRoster=now;setRoster({me:{x:pose.x,z:pose.z,yaw:pose.yaw},at:now,players:mergeRoster()})}}
  function mergeRoster(){const live=peers.list().map(p=>({id:p.id,uid:p.uid,name:p.name,x:p.x,z:p.z,yaw:p.yaw,v:p.v,bike:!!p.bike,joinedAt:p.jt}))
    const seen=new Set(live.map(p=>p.id));return [...live,...[...far.values()].filter(p=>!seen.has(p.id))]}
  const unsubscribe=onUser(user=>{const id=user?.id??null;if(id===account)return
    account=id;stop();arrival='restore';released=false;if(id){attempt=0;void connect()}})
  window.addEventListener('glol:avatar-change',avatarChanged)
  // 切后台/关页面时干净收尾：手机浏览器经常直接冻结 WebSocket，主动关掉能立刻把服务端名额还回去，
  // 不用等心跳超时——这也是「同一账号第二次连不上」的常见来源。
  const pageHide=()=>{
    arrival='restore'
    bindChat()
    clearTimeout(timer);generation++
    const ws=socket;socket=undefined
    if(ws){ws.onopen=ws.onmessage=ws.onclose=ws.onerror=null;try{ws.close(1000,'pagehide')}catch{}}
  }
  const pageShow=()=>{if(!disposed&&!socket&&account&&state!=='replaced')retry(500)}
  window.addEventListener('pagehide',pageHide)
  window.addEventListener('pageshow',pageShow)
  const manual=()=>{if(!disposed){stop();attempt=0;void connect()}}
  window.addEventListener('glol:mp-reconnect',manual)
  // 聊天里的牌局邀请卡片问人数用；只放行牌局包。
  window.addEventListener('glol:cards-send',event=>{const p=(event as CustomEvent<{t?:string}>).detail;if(p?.t==='cards')send(p)})
  return {list:peers.list,vehicle:peers.vehicle,vehicles:peers.vehicles,occupied:peers.occupied,send,emote,status,tick,who:()=>send({t:'who'}),probe:peers.probe,reconnect:manual,
    me:()=>({id:myId,uid:myUid,name:myName}),
    dispose(){setParkingUid(0);disposed=true;unsubscribe();stop();clearTimeout(timer);clearTimeout(rejoinTimer)
      bindRide();bindTravel();travelReply?.({ok:false})
      if(socket){const ws=socket;socket=undefined;ws.onopen=ws.onmessage=ws.onclose=ws.onerror=null;try{ws.close(1000,'dispose')}catch{}}
      badge?.remove();window.removeEventListener('glol:avatar-change',avatarChanged);window.removeEventListener('glol:mp-reconnect',manual)
      window.removeEventListener('pagehide',pageHide);window.removeEventListener('pageshow',pageShow);publish({state:'off',online:0})}}
}
