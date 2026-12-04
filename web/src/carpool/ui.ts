import './carpool.css'
import {SEAT_LABEL,type RideState} from './state'

const el=<K extends keyof HTMLElementTagNameMap>(tag:K,cls:string,text='')=>{const n=document.createElement(tag);n.className=cls;n.textContent=text;return n}
const WHEEL='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="2"/><path d="M4.2 11h5.9M13.9 11h5.9M12 14v6"/></svg>'
const CAR='<svg class="cp-shape" viewBox="0 0 120 208" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><path d="M30 12Q60 2 90 12Q106 18 107 44V168Q106 192 90 198Q60 205 30 198Q14 192 13 168V44Q14 18 30 12Z"/><path d="M24 62Q60 48 96 62M26 176Q60 186 94 176M13 70H6v8h7M107 70h7v8h-7"/></svg>'
const BIKE='<svg class="cp-shape" viewBox="0 0 120 208" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><rect x="53" y="6" width="14" height="38" rx="7"/><path d="M22 48Q60 34 98 48M44 58Q60 48 76 58L82 120V168Q60 180 38 168V120Z"/><rect x="53" y="166" width="14" height="36" rx="7"/></svg>'

export interface SeatActions {seat(index:number):void;kick(index:number):void;lock(on:boolean):void;leave():void;board():void}

export function createSeatUi(actions:SeatActions){
  const panel=el('section','cp-panel');panel.hidden=true;panel.setAttribute('aria-label','座位')
  const head=el('div','cp-head'),title=el('span','cp-title'),count=el('span','cp-count ui-num'),lock=el('button','cp-lock')
  lock.type='button';head.append(title,count,lock)
  const map=el('div','cp-map'),hint=el('p','cp-hint'),leave=el('button','cp-leave');leave.type='button'
  leave.innerHTML='<kbd class="ui-key" aria-hidden="true">F</kbd>下车'
  panel.append(head,map,hint,leave)
  const prompt=el('button','cp-prompt ui-seal-btn');prompt.type='button';prompt.hidden=true
  const key=el('kbd','ui-key','F'),label=el('span','');key.setAttribute('aria-hidden','true');prompt.append(key,label)
  const live=el('div','cp-live');live.setAttribute('aria-live','polite')
  document.body.append(panel,prompt,live)
  // 点完交还焦点，免得空格 / 回车再触发
  const tap=(b:HTMLButtonElement,fn:()=>void)=>{b.onclick=event=>{fn();if(event.detail>0)b.blur()}}
  let locked=false,shown=''
  tap(lock,()=>actions.lock(!locked));tap(leave,()=>actions.leave());tap(prompt,()=>actions.board())

  function update(state:RideState|null,myId:string){
    const sig=state?JSON.stringify([state.seat,state.vehicle.id,state.vehicle.locked,state.vehicle.seats]):''
    if(sig===shown)return
    shown=sig
    // 一个人开车时没有要看的：车上有别人了才出座位牌
    const alone=!!state&&state.seat===0&&state.vehicle.seats.filter(Boolean).length<2
    panel.hidden=!state||alone
    if(!state||alone)return
    const {vehicle:v,seat}=state,driving=seat===0,taken=v.seats.filter(Boolean).length
    panel.dataset.mode=v.mode
    title.textContent=v.mode==='car'?'汽车':'电动车';count.textContent=`${taken}/${v.seats.length}`
    locked=v.locked;lock.hidden=!driving;lock.textContent=locked?'已锁门':'锁门';lock.setAttribute('aria-pressed',String(locked))
    leave.hidden=driving
    map.innerHTML=v.mode==='car'?CAR:BIKE
    v.seats.forEach((person,index)=>{
      const mine=person?.id===myId,free=!person
      const usable=!driving&&free&&(index>0||v.mode==='car'),kick=driving&&!free&&!mine
      const b=el('button','cp-seat');b.type='button';b.dataset.seat=String(index)
      b.dataset.state=mine?'me':free?'free':'taken';b.disabled=!usable&&!kick
      const icon=el('span','cp-no ui-num',String(index+1));if(index===0)icon.innerHTML=WHEEL
      b.append(icon,el('span','cp-name',mine?'我':person?.name??'空'))
      const what=`${SEAT_LABEL[v.mode][index]}：${mine?'我':person?.name??'空座'}`
      b.setAttribute('aria-label',usable?`${what}，换到这里`:kick?`${what}，请 TA 下车`:what);b.title=kick?'请 TA 下车':usable?'换到这里':what
      tap(b,()=>usable?actions.seat(index):actions.kick(index));map.append(b)
    })
    const noDriver=!v.seats[0]
    hint.textContent=noDriver?'驾驶位空着，点方向盘接手':driving?(taken>1?'点乘客可请 TA 下车':''):v.mode==='car'?'按数字键或点空座换座':''
    hint.hidden=!hint.textContent
    live.textContent=`${title.textContent}，${taken} 人，我在${SEAT_LABEL[v.mode][seat]}`
  }
  function offer(text:string){if(label.textContent!==text)label.textContent=text;const hide=!text;if(prompt.hidden!==hide)prompt.hidden=hide}
  return {update,offer}
}
