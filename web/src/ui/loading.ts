import './loading.css'
import {loadingTips} from './loading-tips'
import {isWeakNetwork} from '../lib/network'

// Three loading tiers (IDOK-140):
//   1 · fullLoader      — full-screen card, only while entering the city
//   2 · veil            — blocking overlay over the live scene (landing, travel, mode switch)
//   3 · streamIndicator — non-blocking corner pill while streets stream in; inlineBusy for lazy panels
// Styling lives in loading.css only.

/** `tag` is the short name under the stage's seal on the entry card (IDOK-495); `label` is the line under the ink bar. */
export type Stage = {id:string;label:string;weight:number;tag?:string}
export interface FullLoader {
  showBeforeBlockingWork():Promise<void>
  /** Real progress of one stage. Values per stage only ever grow, so the overall fraction never goes back. */
  stage(id:string,done:number,total:number,detail?:string):void
  /** The stage's real completion event arrived (its seal turns solid ink). */
  complete(id:string):void
  fail(reason:string,retry:()=>void):void
  finish():Promise<void>
}
/** 慢网提示：命中弱网 6 s、或任何网络 12 s 还没进城就出现——远在 30 s 硬线之内。15 s 的「取消」由 entry.ts 负责。 */
export const SLOW_HINT='网络较慢，正在加载…'
const LABEL_DWELL_MS=200, STAGE_TICK_MS=110
const SLOW_WEAK_MS=6000, SLOW_ANY_MS=12000

/** Reset early-shown #boot and its inline slow timers whenever entry falls back to the title screen without fullLoader. */
export function dismissBoot(){
  const win=window as Window&{__bootSlowTimers?:number[]}
  win.__bootSlowTimers?.splice(0).forEach(clearTimeout)
  const root=document.querySelector<HTMLElement>('#boot')
  if(!root||root.classList.contains('failed'))return
  root.hidden=true
  root.classList.remove('enter','out')
  const slow=root.querySelector<HTMLElement>('.ld-slow')
  if(slow){slow.hidden=true;slow.textContent=''}
  const cancel=root.querySelector<HTMLElement>('.ld-cancel')
  if(cancel)cancel.hidden=true
}
export interface Veil {progress(fraction:number,detail?:string):void;done():Promise<void>}
type State = {level:number;stage:string;fraction:number}
declare global {interface Window {__loading?:State}}

const IDLE:State = {level:0,stage:'idle',fraction:1}
const states = new Map<symbol,State>()
const clamp = (value:number)=>Math.max(0,Math.min(1,value||0))
const wait = (ms:number)=>new Promise<void>(resolve=>setTimeout(resolve,ms))
const reducedMotion = ()=>matchMedia('(prefers-reduced-motion: reduce)').matches

function publish(key:symbol,state?:State){
  if(state)states.set(key,state)
  else states.delete(key)
  const top=[...states.values()].sort((left,right)=>left.level-right.level)[0]
  window.__loading=top??IDLE
}
function meter(el:Element,label:string,fraction:number){
  el.setAttribute('role','progressbar')
  el.setAttribute('aria-label',label)
  el.setAttribute('aria-valuenow',String(Math.round(clamp(fraction)*100)))
}

/** The four seals under the ink bar. index.html ships them statically (no layout shift on first paint);
 *  rebuilt here only if the markup does not match the stages (e.g. an older cached HTML). */
function mountSteps(root:HTMLElement,stages:Stage[]){
  let list=root.querySelector<HTMLOListElement>('.ld-steps')
  if(!list){
    list=document.createElement('ol')
    list.className='ld-steps'
    root.querySelector('.boot-bar')?.after(list)
  }
  const matches=list.children.length===stages.length&&stages.every((stage,i)=>(list!.children[i] as HTMLElement).dataset.phase===stage.id)
  if(!matches){
    list.replaceChildren(...stages.map(stage=>{
      const item=document.createElement('li'), seal=document.createElement('i'), name=document.createElement('span')
      item.dataset.phase=stage.id
      seal.setAttribute('aria-hidden','true')
      name.textContent=stage.tag??stage.label
      item.append(seal,name)
      return item
    }))
  }
  list.setAttribute('aria-label','进城阶段')
  return new Map(stages.map((stage,i)=>[stage.id,list!.children[i] as HTMLElement]))
}

export function fullLoader(stages:Stage[]):FullLoader {
  const root=document.querySelector<HTMLElement>('#boot')!, key=Symbol(), values=new Map<string,number>(), completed=new Set<string>(), texts=new Map<string,string>()
  const bar=root.querySelector<HTMLElement>('.boot-bar')!, msg=root.querySelector<HTMLElement>('#boot-msg')!
  const detail=root.querySelector<HTMLElement>('.ld-detail')!, number=root.querySelector<HTMLElement>('.ld-percent')!
  const tip=root.querySelector<HTMLElement>('.ld-tip')!, slow=root.querySelector<HTMLElement>('.ld-slow')
  const nodes=mountSteps(root,stages)
  const skip=new URLSearchParams(location.search).get('loading')==='skip'
  const totalWeight=stages.reduce((sum,item)=>sum+item.weight,0)
  let index=Math.floor(Math.random()*loadingTips.length), idle=0, fade=0, closed=false, terminal=false, last=-1, maxFraction=0, lastId=stages[0]?.id??''
  tip.textContent=loadingTips[index]
  // No blank frame before the card (IDOK-495). From the title screen the paper dissolves in over it; on a deep link
  // (nothing on screen yet) it is shown in this very task.
  const fromHomeTitle=document.body.hasAttribute('data-home')
  if(!skip&&root.hidden){
    const animateEnter=fromHomeTitle&&!reducedMotion()
    if(animateEnter)root.classList.add('enter')
    root.hidden=false
    if(animateEnter)requestAnimationFrame(()=>requestAnimationFrame(()=>root.classList.remove('enter')))
  }
  const rotate=setInterval(()=>{
    tip.classList.add('dim')
    fade=window.setTimeout(()=>{tip.textContent=loadingTips[++index%loadingTips.length];tip.classList.remove('dim')},400)
  },6000)
  const showSlow=()=>{if(!closed&&slow){slow.textContent=SLOW_HINT;slow.hidden=false}}
  const elapsedBoot=fromHomeTitle?0:performance.now()
  const slowTimers=[
    window.setTimeout(()=>{if(isWeakNetwork())showSlow()},Math.max(0,SLOW_WEAK_MS-elapsedBoot)),
    window.setTimeout(showSlow,Math.max(0,SLOW_ANY_MS-elapsedBoot)),
  ]
  let activeId=lastId, activeSince=performance.now(), dwell=0, activeTicked=false, tickTimer=0
  const armStageTick=()=>{activeTicked=false;clearTimeout(tickTimer);tickTimer=window.setTimeout(()=>{activeTicked=true},STAGE_TICK_MS)}
  armStageTick()
  const shownStages=new Set<string>([activeId])
  const clean=()=>{
    clearTimeout(idle);clearTimeout(fade);clearTimeout(dwell);clearTimeout(tickTimer);clearInterval(rotate)
    slowTimers.forEach(clearTimeout)
    ;(window as Window&{__bootSlowTimers?:number[]}).__bootSlowTimers?.splice(0).forEach(clearTimeout)
  }
  const value=(id:string)=>values.get(id)??0
  const hasActivity=(id:string)=>completed.has(id)||value(id)>0
  const stageFraction=(id:string)=>completed.has(id)?1:Math.min(.99,value(id))
  // Each stage that progresses holds the caption >= LABEL_DWELL_MS and outlives at least one 100 ms timer tick even across
  // main-thread shader compiles, so parallel completions never flash unreadably; the ink bar and four seals update immediately.
  function pickActive(){
    if(terminal)return activeId
    const unseen=stages.find(item=>hasActivity(item.id)&&!shownStages.has(item.id))?.id
    const furthest=[...stages].reverse().find(item=>hasActivity(item.id))?.id??activeId
    const wanted=unseen??(!completed.has(lastId)?lastId:stages.find(item=>hasActivity(item.id)&&!completed.has(item.id))?.id??furthest)
    const now=performance.now()
    if(wanted===activeId)return activeId
    const held=now-activeSince
    if(!closed&&(held<LABEL_DWELL_MS||!activeTicked)){
      clearTimeout(dwell)
      dwell=window.setTimeout(draw,Math.max(STAGE_TICK_MS,LABEL_DWELL_MS-held))
      return activeId
    }
    activeId=wanted;activeSince=now;armStageTick();shownStages.add(activeId)
    return activeId
  }
  function draw(){
    const active=pickActive()
    const stage=stages.find(item=>item.id===active)!
    const rawFraction=stages.reduce((sum,item)=>sum+item.weight*stageFraction(item.id),0)/totalWeight
    maxFraction=Math.max(maxFraction,rawFraction)
    const fraction=maxFraction
    msg.textContent=stage.label
    detail.textContent=texts.get(active)??''
    number.textContent=String(Math.round(fraction*100))
    bar.style.setProperty('--fraction',fraction.toFixed(4))
    meter(bar,stage.label,fraction)
    for(const item of stages){
      const node=nodes.get(item.id)!, f=stageFraction(item.id), done=completed.has(item.id)
      const state=done?'done':item.id===active||f>0?'active':'pending'
      if(node.dataset.state!==state)node.dataset.state=state
      node.style.setProperty('--f',(done?1:state==='active'?Math.max(.2,f):f).toFixed(3))
      if(item.id===active&&!done)node.setAttribute('aria-current','step');else node.removeAttribute('aria-current')
    }
    shownStages.add(active)
    publish(key,{level:1,stage:active,fraction})
    if(last!==fraction){
      last=fraction
      clearTimeout(idle)
      bar.classList.remove('idle')
      idle=window.setTimeout(()=>bar.classList.add('idle'),2000)
    }
  }
  draw()
  return {
    async showBeforeBlockingWork(){
      if(skip || !root.hidden)return
      root.hidden=false
      await new Promise<void>(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve())))
    },
    stage(id,done,total,text=''){
      if(closed||!stages.some(item=>item.id===id))return
      const next=completed.has(id)?1:Math.max(value(id),clamp(done/Math.max(1,total)))
      // Repeats of the same reading are not progress: they must not steal the label from another stage.
      if(next===value(id)&&text===(texts.get(id)??''))return
      values.set(id,next);texts.set(id,text);if(!completed.has(id))lastId=id
      draw()
    },
    complete(id){
      if(closed||!stages.some(item=>item.id===id)||completed.has(id))return
      completed.add(id);values.set(id,1);texts.set(id,'');lastId=id
      draw()
    },
    fail(reason,retry){
      closed=true;clean()
      if(!root.isConnected)document.body.append(root)
      root.hidden=false
      root.classList.remove('out','enter')
      root.classList.add('failed')
      bar.classList.remove('idle')
      if(slow)slow.hidden=true
      msg.textContent='没能进入桂林'
      detail.textContent=reason
      root.querySelector<HTMLButtonElement>('.ld-cancel')!.hidden=true
      const actions=root.querySelector<HTMLElement>('.ld-actions')!
      actions.hidden=false
      actions.querySelector('button')!.onclick=retry
    },
    async finish(){
      if(closed)return
      closed=true
      terminal=true
      clean()
      const finalStage=[...stages].reverse().find(item=>hasActivity(item.id))??stages[stages.length-1]
      if(finalStage){
        activeId=finalStage.id;activeSince=performance.now();lastId=finalStage.id;shownStages.add(finalStage.id)
      }
      draw()
      // The live scene is already running underneath: the paper lifts away like mist (loading.css), 360 ms / 120 ms.
      root.classList.remove('enter')
      root.classList.add('out')
      if(!root.hidden)await wait(reducedMotion()?120:360)
      root.remove()
      publish(key)
    },
  }
}

/** Tier 2. With `destination`, the haze fades in at once and names the place (travel); the progress
 *  ring still only appears once the trip takes longer than `delayMs`. Without it the whole veil waits. */
export function veil(label:string,opts:{delayMs?:number;onCancel?:()=>void;destination?:string}={}):Veil {
  const key=Symbol(), root=document.createElement('div')
  root.className='ld-veil'
  root.innerHTML='<section><b class="ld-place"></b><svg viewBox="0 0 44 44" aria-hidden="true"><circle cx="22" cy="22" r="19"/><circle class="arc" cx="22" cy="22" r="19" pathLength="1"/></svg><p aria-live="polite"></p><small></small><button class="ld-btn ghost" hidden type="button">取消</button></section>'
  const place=root.querySelector<HTMLElement>('.ld-place')!, caption=root.querySelector('p')!, notes=root.querySelector('small')!
  const arc=root.querySelector('.arc')!, ring=root.querySelector('svg')!, button=root.querySelector('button')!
  caption.textContent=label
  if(opts.destination){place.textContent=opts.destination;root.classList.add('travel')}
  let shown=0, fraction=0, slow=false, closed=false, note=''
  const update=()=>{
    arc.setAttribute('stroke-dasharray',`${fraction} 1`)
    meter(ring,label,fraction)
    if(shown)publish(key,{level:2,stage:label,fraction})
  }
  const delay=opts.delayMs??300
  const mount=()=>{if(!root.isConnected){document.body.append(root);requestAnimationFrame(()=>root.classList.add('in'))}}
  if(opts.destination)mount()
  const timer=setTimeout(()=>{shown=performance.now();mount();root.classList.add('busy');update()},delay)
  // Slow hint (IDOK-495): weak network at 6 s, any network at 12 s; the real detail stays readable after it.
  const writeNote=()=>{notes.textContent=slow?(note?`${SLOW_HINT} · ${note}`:SLOW_HINT):note}
  const markSlow=()=>{if(closed||slow)return;slow=true;writeNote()}
  const slowTimers=[window.setTimeout(()=>{if(isWeakNetwork())markSlow()},SLOW_WEAK_MS),window.setTimeout(markSlow,SLOW_ANY_MS)]
  const timeout=setTimeout(()=>{markSlow();button.hidden=!opts.onCancel},15000)
  button.onclick=()=>{button.disabled=true;opts.onCancel?.()}
  const guard=(event:Event)=>{
    const target=event.target
    if(target instanceof Node&&button.contains(target))return
    if(target instanceof Element&&target.closest('.gl-lost,.update-pill[role="alert"]'))return
    event.stopImmediatePropagation()
  }
  const events=['keydown','pointerdown','wheel','touchstart','click']
  events.forEach(type=>window.addEventListener(type,guard,true))
  return {
    progress(value,text=''){
      if(closed)return
      fraction=Math.max(fraction,clamp(value))
      note=text;writeNote()
      update()
    },
    async done(){
      if(closed)return
      closed=true
      clearTimeout(timer);clearTimeout(timeout);slowTimers.forEach(clearTimeout)
      button.disabled=true
      if(shown)await wait(Math.max(0,400-performance.now()+shown))
      if(root.isConnected){
        root.classList.remove('in')
        await wait(reducedMotion()?0:opts.destination?450:280)
      }
      root.remove()
      publish(key)
      events.forEach(type=>window.removeEventListener(type,guard,true))
    },
  }
}

/** Tier 3. Call the returned function whenever the pending count changes. Text updates are capped at 4 Hz. */
export function streamIndicator(source:()=>number){
  const label='载入街区', key=Symbol(), root=document.createElement('aside')
  root.className='ld-corner'
  root.setAttribute('aria-live','polite')
  root.hidden=true
  root.innerHTML='<i aria-hidden="true"></i><span></span>'
  const text=root.querySelector('span')!
  let show=0, hide=0, peak=0, paint=0, painted=0
  function draw(){
    paint=0
    const pending=source()
    if(!pending)return
    painted=performance.now()
    text.textContent=`${label} · ${pending}`
    root.hidden=false
    if(!root.isConnected)document.body.append(root)
    const fraction=1-pending/peak
    meter(root,label,fraction)
    publish(key,{level:3,stage:'stream',fraction})
  }
  return ()=>{
    const pending=source()
    if(pending){
      clearTimeout(hide);hide=0
      peak=Math.max(peak,pending)
      if(root.hidden){if(!show)show=window.setTimeout(()=>{show=0;draw()},600)}
      else if(!paint)paint=window.setTimeout(draw,Math.max(0,250-(performance.now()-painted)))
    }else{
      clearTimeout(show);show=0
      if(root.hidden)peak=0
      else if(!hide)hide=window.setTimeout(()=>{hide=0;clearTimeout(paint);paint=0;root.hidden=true;peak=0;publish(key)},800)
    }
  }
}

export function inline(el:HTMLElement,{label,progress}:{label:string;progress?:number}){
  el.classList.add('ld-inline')
  el.setAttribute('aria-live','polite')
  el.textContent=label
  meter(el,label,progress??0)
  if(progress!==undefined){
    const bar=document.createElement('progress')
    bar.max=1;bar.value=clamp(progress)
    el.append(bar)
  }
}

// quiet: background prefetches (e.g. the minimap atlas a few seconds after entry) only mark `el` busy; the centred
// skeleton is for loads the player asked for, otherwise it floats over the character for no visible reason (IDOK-429).
export function inlineBusy(el:HTMLElement,label='正在加载',{quiet=false}:{quiet?:boolean}={}){
  const key=Symbol(), skeleton=document.createElement('div')
  skeleton.className='ld-skeleton'
  skeleton.innerHTML='<i></i><i></i><i></i>'
  skeleton.setAttribute('aria-live','polite')
  meter(skeleton,label,0)
  const timer=setTimeout(()=>{
    el.setAttribute('aria-busy','true')
    el.classList.add('ld-inline')
    if(!quiet)document.body.append(skeleton)
    publish(key,{level:3,stage:label,fraction:0})
  },200)
  return ()=>{
    clearTimeout(timer)
    el.removeAttribute('aria-busy')
    el.classList.remove('ld-inline')
    skeleton.remove()
    publish(key)
  }
}
