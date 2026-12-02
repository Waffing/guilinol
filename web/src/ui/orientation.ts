import './orientation.css'
import {prefs} from './prefs'

// Phones play in landscape (IDOK-144). Browsers cannot rotate a page for us: Android Chrome may lock orientation only
// inside fullscreen, and iOS Safari supports neither. So once the city is running, a portrait phone gets a full-screen
// "turn your phone" card. On Android its button enters fullscreen + locks landscape (the page rotates itself); where the
// lock is refused it explains how to turn the phone. A quiet "竖屏继续" escape keeps portrait for this session.
// CSS decides visibility (portrait + coarse pointer + narrow), so rotating back hides it with no JS involved.

const SKIP_KEY='glol.portraitOk'
const HINT='请把手机横过来。若画面不转，先在控制中心关闭「竖排方向锁定」。'
let armed=false

export function armOrientationGate(){
  if(armed)return
  armed=true
  if(sessionStorage.getItem(SKIP_KEY))return
  const gate=document.createElement('div')
  gate.className='rotate-gate'
  gate.setAttribute('role','dialog')
  gate.setAttribute('aria-modal','true')
  gate.setAttribute('aria-label','请横屏游玩')
  gate.innerHTML=`<div class="rotate-card">
<svg class="rotate-phone" viewBox="0 0 120 120" aria-hidden="true">
<path class="rotate-arc" d="M28 30A44 44 0 0 1 92 24" fill="none"/><path class="rotate-arc" d="M84 16l9 8-11 4" fill="none"/>
<g class="rotate-device"><rect x="42" y="30" width="36" height="64" rx="7"/><rect class="rotate-screen" x="46" y="37" width="28" height="48" rx="2"/><path class="rotate-peaks" d="M47 79c2-8 4-12 7-12s4 4 5 9c1-9 3-15 7-15s6 7 7 18z"/></g>
</svg>
<h2>横过手机，桂林更开阔</h2>
<p class="rotate-msg">网上桂林按横屏设计，摇杆、车速表和地图在横屏下才不挤。</p>
<button class="ui-btn ui-btn--seal rotate-go" type="button">横屏进入</button>
<button class="rotate-skip" type="button">竖屏继续</button>
</div>`
  const msg=gate.querySelector<HTMLElement>('.rotate-msg')!,go=gate.querySelector<HTMLButtonElement>('.rotate-go')!
  // Keep game input (joysticks, look-drag, keyboard shortcuts on tablets) from reacting underneath the card.
  for(const type of ['pointerdown','touchstart','wheel'])gate.addEventListener(type,event=>event.stopPropagation(),{passive:true})
  go.addEventListener('click',async()=>{
    if(await lockLandscape())return
    go.hidden=true
    msg.textContent=HINT
  })
  gate.querySelector('.rotate-skip')!.addEventListener('click',()=>{
    sessionStorage.setItem(SKIP_KEY,'1')
    gate.remove()
  })
  document.body.append(gate)
}

// The gate above can be dismissed ("竖屏继续"), and that escape sticks for the session, so the in-game dock keeps a
// one-tap way back to landscape: same fullscreen+lock attempt, same fallback sentence, no card in the way. CSS shows it
// only on narrow portrait coarse screens, so landscape and desktop never see it.
export function mountLandscapeEntry(host:HTMLElement){
  if(host.querySelector('.dock-rotate'))return
  const entry=document.createElement('button')
  entry.type='button'; entry.className='dock-rotate'; entry.textContent='横屏'
  entry.setAttribute('aria-label','横屏游玩'); entry.title='横屏游玩（横过手机）'
  entry.addEventListener('click',async()=>{
    if(await lockLandscape())return
    window.dispatchEvent(new CustomEvent('walk:toast',{detail:{text:HINT,ms:3600}}))
  })
  host.append(entry)
}

export function fullscreenOnEntry() {
  if (prefs().autoFullscreen && coarseOnly()) {
    void lockLandscape(true)
  }
}

async function lockLandscape(keepFullscreen = false):Promise<boolean>{
  const doc=document as unknown as FsDoc,scr=screen as unknown as FsScreen
  if((!keepFullscreen && typeof scr.orientation?.lock!=='function')||!fsSupported(doc))return false
  const was=fsActive(doc)
  if(!await requestFs(doc))return false
  if(await lockOrientation(scr))return true
  // Only undo a fullscreen this call opened: a player who chose 全屏 on the dock keeps it even if the lock is refused.
  if(!keepFullscreen && !was)await exitFs(doc)
  return false
}

// --- IDOK-635：右上「工具」旁常驻的全屏键 --------------------------------------------------------------------------
// Phones (both orientations) and desktop get the same square plaque left of 工具. Tap = fullscreen, and on touch screens
// also lock landscape; tap again = leave fullscreen. Everything browser-facing goes through the small structural types
// below, so the logic runs against a fake document / screen in unit tests (toggleFullscreen(env) returns an outcome).
// No path throws: unsupported or refused requests (iPhone Safari) end in one quiet walk:toast.

type MaybePromise=Promise<void>|void
/** The part of `document` the fullscreen entry touches (standard + webkit-prefixed). */
export interface FsDoc{
  documentElement:{requestFullscreen?:(options?:FullscreenOptions)=>MaybePromise,webkitRequestFullscreen?:()=>MaybePromise}
  fullscreenElement?:unknown
  webkitFullscreenElement?:unknown
  fullscreenEnabled?:boolean
  webkitFullscreenEnabled?:boolean
  exitFullscreen?:()=>MaybePromise
  webkitExitFullscreen?:()=>MaybePromise
  addEventListener(type:string,listener:()=>void):void
  removeEventListener(type:string,listener:()=>void):void
}
/** The part of `screen` the entry touches. `lock` is missing on iOS and desktop Safari. */
export interface FsScreen{orientation?:{lock?:(orientation:string)=>Promise<void>,unlock?:()=>void}}
export interface FsEnv{
  doc:FsDoc
  scr:FsScreen
  view:{innerWidth:number,innerHeight:number}
  /** Touch-only device (coarse pointer, no fine pointer): lock landscape and word the hints for phones. */
  touch:boolean
  /** Installed to the home screen: the browser chrome is already gone. */
  standalone:boolean
  toast:(text:string,ms?:number)=>void
  /** How long to wait for a webkit-style request (no promise) to report back. */
  settleMs?:number
}
export type FsOutcome='fullscreen'|'fullscreen-landscape'|'fullscreen-portrait'|'landscape'|'exited'|'unsupported'|'refused'

export const FS_TEXT={
  turn:'已全屏，请横握手机获得更宽视野',
  noApiPortrait:'当前浏览器不支持一键全屏，请横握手机游玩；添加到主屏幕可全屏',
  noApiLandscape:'当前浏览器不支持一键全屏，添加到主屏幕可全屏体验',
  noApiDesktop:'当前浏览器不支持一键全屏',
  standalonePortrait:'已是全屏，请横握手机获得更宽视野',
} as const

const FS_EVENTS=['fullscreenchange','webkitfullscreenchange'] as const
const FS_SETTLE=['fullscreenchange','webkitfullscreenchange','fullscreenerror','webkitfullscreenerror'] as const

export const fsActive=(doc:FsDoc)=>!!(doc.fullscreenElement??doc.webkitFullscreenElement)
export function fsSupported(doc:FsDoc){
  const root=doc.documentElement
  if(typeof root.requestFullscreen!=='function'&&typeof root.webkitRequestFullscreen!=='function')return false
  return (doc.fullscreenEnabled??doc.webkitFullscreenEnabled)!==false
}
const portrait=(view:FsEnv['view'])=>view.innerHeight>view.innerWidth
const thenable=(value:unknown):value is Promise<unknown>=>!!value&&typeof (value as Promise<unknown>).then==='function'

/** Resolves on the next fullscreen change / error (or after `ms`) with whether the document is fullscreen then. */
function watchFs(doc:FsDoc,ms:number){
  let finish:(on:boolean)=>void=()=>{}
  let timer:ReturnType<typeof setTimeout>|undefined
  const stop=()=>{if(timer!==undefined)clearTimeout(timer);for(const type of FS_SETTLE)doc.removeEventListener(type,report)}
  const report=()=>{stop();finish(fsActive(doc))}
  const done=new Promise<boolean>(resolve=>{finish=resolve;for(const type of FS_SETTLE)doc.addEventListener(type,report);timer=setTimeout(report,ms)})
  return {done,stop}
}

/** Enter fullscreen on the root element. Standard API first (hides Android's nav bar), webkit only where it is the sole API. */
export async function requestFs(doc:FsDoc,settleMs=1200):Promise<boolean>{
  if(fsActive(doc))return true
  if(!fsSupported(doc))return false
  const root=doc.documentElement
  const watch=watchFs(doc,settleMs)
  try{
    const result=typeof root.requestFullscreen==='function'?root.requestFullscreen({navigationUI:'hide'}):root.webkitRequestFullscreen!()
    if(thenable(result)){await result;if(fsActive(doc)){watch.stop();return true}}
    return await watch.done
  }catch{
    watch.stop()
    return false
  }
}

export async function exitFs(doc:FsDoc){
  if(!fsActive(doc))return
  try{
    const result=typeof doc.exitFullscreen==='function'?doc.exitFullscreen():doc.webkitExitFullscreen?.()
    if(thenable(result))await result
  }catch{/* already leaving, or the browser left on its own */}
}

/** Lock landscape. Rejected when not fullscreen, on tablets / desktop, or with the system rotation lock on. */
export async function lockOrientation(scr:FsScreen,timeoutMs=2500):Promise<boolean>{
  const orientation=scr.orientation
  if(typeof orientation?.lock!=='function')return false
  let timer:ReturnType<typeof setTimeout>|undefined
  try{
    // A lock that never settles must not leave the button stuck in its busy state.
    return await Promise.race([
      orientation.lock('landscape').then(()=>true),
      new Promise<boolean>(resolve=>{timer=setTimeout(()=>resolve(false),timeoutMs)}),
    ])
  }catch{
    return false
  }finally{
    if(timer!==undefined)clearTimeout(timer)
  }
}

export function unlockOrientation(scr:FsScreen){
  try{scr.orientation?.unlock?.()}catch{/* unlock is best-effort; leaving fullscreen unlocks too */}
}

/** The one sentence shown when the browser cannot go fullscreen; empty when nothing useful can be said. */
export function fsUnsupportedText(env:Pick<FsEnv,'touch'|'standalone'|'view'>){
  if(!env.touch)return FS_TEXT.noApiDesktop
  if(env.standalone)return portrait(env.view)?FS_TEXT.standalonePortrait:''
  return portrait(env.view)?FS_TEXT.noApiPortrait:FS_TEXT.noApiLandscape
}

/** What the dock button does. Never throws; every branch reports an outcome for tests and telemetry. */
export async function toggleFullscreen(env:FsEnv):Promise<FsOutcome>{
  const {doc,scr}=env
  const unsupported=(outcome:FsOutcome)=>{const text=fsUnsupportedText(env);if(text)env.toast(text,4200);return outcome}
  if(fsActive(doc)){
    // Rare: fullscreen but still portrait (the lock failed earlier, or the phone was turned back). Try landscape once
    // more before treating the tap as "leave".
    if(env.touch&&portrait(env.view)&&await lockOrientation(scr))return 'landscape'
    unlockOrientation(scr)
    await exitFs(doc)
    return 'exited'
  }
  if(!fsSupported(doc))return unsupported('unsupported')
  if(!await requestFs(doc,env.settleMs))return unsupported('refused')
  if(!env.touch)return 'fullscreen'
  if(await lockOrientation(scr))return 'fullscreen-landscape'
  // Fullscreen stays on even without the lock: it is still a bigger view, and the player asked for it.
  if(portrait(env.view)){env.toast(FS_TEXT.turn,3600);return 'fullscreen-portrait'}
  return 'fullscreen'
}

function coarseOnly(){
  return navigator.maxTouchPoints>0&&matchMedia('(pointer: coarse)').matches&&!matchMedia('(any-pointer: fine)').matches
}
function standaloneApp(){
  return matchMedia('(display-mode: standalone)').matches||matchMedia('(display-mode: fullscreen)').matches||
    (navigator as Navigator&{standalone?:boolean}).standalone===true
}
export function browserFsEnv():FsEnv{
  return {doc:document as unknown as FsDoc,scr:screen as unknown as FsScreen,view:window,touch:coarseOnly(),standalone:standaloneApp(),
    toast:(text,ms=3600)=>window.dispatchEvent(new CustomEvent('walk:toast',{detail:{text,ms}}))}
}

/** Label, aria and data-* for the current state (separate so tests can read it without a DOM). */
export function fsEntryState(on:boolean,touch:boolean){
  const label=on?'退出全屏':touch?'全屏横屏':'全屏'
  return {label,pressed:String(on),fullscreen:on?'on':'off'} as const
}

/** The dock's fullscreen plaque: square, left of 工具 (so 工具 stays the bar's right end and its menu keeps opening under it). */
export function mountFullscreenEntry(bar:HTMLElement,env:FsEnv=browserFsEnv()):HTMLButtonElement{
  const existing=bar.querySelector<HTMLButtonElement>(':scope>.dock-fs')
  if(existing)return existing
  const entry=document.createElement('button')
  entry.type='button'; entry.className='dock-fs ui-hit'
  // The glyph is a child so ::before stays free for the 42px touch target (.ui-hit) and ::after for the plaque's 印框.
  const glyph=document.createElement('i'); glyph.setAttribute('aria-hidden','true'); entry.append(glyph)
  const sync=()=>{
    const state=fsEntryState(fsActive(env.doc),env.touch)
    entry.dataset.fullscreen=state.fullscreen
    entry.setAttribute('aria-pressed',state.pressed)
    entry.setAttribute('aria-label',state.label)
    entry.title=state.label
  }
  let busy=false
  entry.addEventListener('click',async()=>{
    if(busy)return
    busy=true
    try{await toggleFullscreen(env)}catch{/* toggleFullscreen already swallows browser errors */}finally{busy=false;sync()}
  })
  // Esc, the system back gesture and the browser's own UI also leave fullscreen: follow the document, not our clicks.
  for(const type of FS_EVENTS)env.doc.addEventListener(type,sync)
  // An installed iPhone app is already chrome-less and has no API to call — nothing to offer there.
  entry.hidden=env.standalone&&!fsSupported(env.doc)
  sync()
  bar.insertBefore(entry,bar.querySelector(':scope>.dock-more'))
  return entry
}

// --- IDOK-748：全屏时屏蔽浏览器自带的边缘滑动手势 ---------------------------------------------------------------------
// Several Android browsers (vendor / UC / X5 kernels) treat a fullscreen page like a fullscreen video: a vertical swipe
// on the left half changes volume or brightness, on the right half the other one. That fires right under the joystick.
// The game only listens to pointer events, and cancelling a pointerdown does not cancel the underlying touch stream,
// so the browser still sees an "unused" swipe. While fullscreen we cancel touchmove ourselves — except where the
// touch began on something that needs native movement (scrollable panels, sliders, text fields), so lists still scroll.
// Pointer events are dispatched before touch events and are not affected, so joystick / look-drag / pinch keep working.

const NATIVE_MOVE='input,textarea,select,[contenteditable]:not([contenteditable=false])'
const SCROLLS=/^(auto|scroll|overlay)$/

interface GuardEl{
  parentElement:GuardEl|null
  closest?:(selector:string)=>unknown
  scrollHeight:number
  clientHeight:number
  scrollWidth:number
  clientWidth:number
}
type GuardStyle=(el:GuardEl)=>{overflowX:string,overflowY:string}

/** True when a touch starting on `target` should keep its native move (scroll a panel, drag a slider, select text). */
export function touchNeedsNativeMove(target:unknown,style:GuardStyle):boolean{
  let el=(target&&typeof (target as GuardEl).scrollHeight==='number'?target:null) as GuardEl|null
  if(!el)return false
  if(typeof el.closest==='function'&&el.closest(NATIVE_MOVE))return true
  for(;el;el=el.parentElement){
    const s=style(el)
    if(SCROLLS.test(s.overflowY)&&el.scrollHeight>el.clientHeight+1)return true
    if(SCROLLS.test(s.overflowX)&&el.scrollWidth>el.clientWidth+1)return true
  }
  return false
}

interface GuardTouch{identifier:number,target:unknown}
interface GuardTouchEvent{changedTouches:ArrayLike<GuardTouch>,touches:ArrayLike<GuardTouch>,cancelable:boolean,preventDefault():void}
export interface GuardDoc{
  addEventListener(type:string,listener:(event:GuardTouchEvent)=>void,options?:AddEventListenerOptions):void
}

/** Wire the guard onto `doc`. `active` decides when it applies (fullscreen by default). Idempotent per document. */
export function installFsGestureGuard(doc:GuardDoc,active:()=>boolean,style:GuardStyle){
  const marked=doc as GuardDoc&{__glolFsGuard?:true}
  if(marked.__glolFsGuard)return
  marked.__glolFsGuard=true
  const native=new Map<number,boolean>()
  doc.addEventListener('touchstart',event=>{
    for(const t of Array.from(event.changedTouches))native.set(t.identifier,touchNeedsNativeMove(t.target,style))
  },{passive:true,capture:true})
  doc.addEventListener('touchmove',event=>{
    if(!event.cancelable||!active())return
    for(const t of Array.from(event.touches))if(native.get(t.identifier))return
    event.preventDefault()
  },{passive:false,capture:true})
  const forget=(event:GuardTouchEvent)=>{for(const t of Array.from(event.changedTouches))native.delete(t.identifier)}
  doc.addEventListener('touchend',forget,{passive:true,capture:true})
  doc.addEventListener('touchcancel',forget,{passive:true,capture:true})
}

export function guardFullscreenGestures(){
  if(typeof document==='undefined')return
  installFsGestureGuard(document as unknown as GuardDoc,()=>fsActive(document as unknown as FsDoc),
    el=>getComputedStyle(el as unknown as Element))
}
