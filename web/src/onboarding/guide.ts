import './guide.css'
import {hits} from '../input/keymap'
import {isGlobalHotkeyBlocked,isModalOrOverlayOpen} from '../walk/input-guard'
import type {HallXZ} from '../airport-hall/frame'
import {ROUTE_TO_COUNTER,ROUTE_TO_DOOR,TAXI_DOOR} from './routes'
import {CITY_PRESET} from './routes'
import {claimPass,freeRideAvailable,hasPass,PASS_NAME} from './pass'
import type {LazyAirportHall} from '../airport-hall/entry'

/**
 * 新手引导（IDOK-903）。入场动画交还操作后：
 *   1. 到达厅「旅客服务」柜台按 F 领取 Guilin Pass（卡面动画，放进背包）；
 *   2. 地面导航线引到 3 号门，出门就是上客区；
 *   3. 叫龟龟打车，地图预选十字街，新手首单免费；到站引导结束。
 * 引导期间 BGM 小声循环，上车淡出。只在本机演出，联机同样适用。
 *
 * mode 'guide' = 新角色这一局的完整引导；'counter' = 以后再来机场时，卡还没领就只在柜台给一个领取提示。
 * 每帧由主循环调用 tick（不自开动画循环）；界面动画全用 CSS。
 */
export type GuideStep = 'pass'|'door'|'taxi'|'riding'|'done'

export interface NewcomerHost {
  hall:LazyAirportHall
  /** 龟龟打车当前阶段 */
  taxiPhase():string
  /** 叫车（与「工具 → 龟龟打车」同一入口） */
  hail():void
  /** 人在街面上步行，能叫车 */
  onFoot():boolean
}


const LOOP = import.meta.env.BASE_URL+'audio/intro/loop.'
const QUIET = .32
const FADE_S = 2.2
const touch = ()=>matchMedia('(pointer:coarse) and (not (any-pointer:fine))').matches||innerWidth<=560

function musicVolume() {
  try {
    const ambient = JSON.parse(localStorage.getItem('glol.prefs')??'null')?.ambient
    if(ambient&&ambient.enabled===false) return 0
    if(typeof ambient?.volume==='number') return Math.max(0,Math.min(1,ambient.volume))*.8
  } catch {/* defaults */}
  return .8
}

const toast = (text:string,ms = 2800)=>window.dispatchEvent(new CustomEvent('walk:toast',{detail:{text,ms}}))

interface Me {uid?:number;nickname?:string}
let me:Promise<Me>|undefined
const readMe = ()=>me ??= fetch('/api/me',{cache:'no-store'}).then(r=>r.ok?r.json() as Promise<Me>:({} as Me)).catch(()=>({} as Me))

export interface NewcomerGuide {tick(dt:number):void;arrived():void;preset():typeof CITY_PRESET|undefined;readonly step:GuideStep;readonly active:boolean;dispose():void
  /** 回落（换模式、回标题、被放回别处）：BGM 立刻停，引导结束，不留柜台提示。存档不动。 */
  abort():void}

export function createNewcomerGuide(host:NewcomerHost, mode:'guide'|'counter'):NewcomerGuide {
  let step:GuideStep = hasPass()?'door':'pass'
  let disposed = false, claiming = false, lastTaxi = 'idle', doneAt = 0, clock = 0
  let shownGuide:readonly HallXZ[]|null|undefined
  const welcome = freeRideAvailable()

  // --- 界面：顶部一张步骤卡 + 底部一枚动作键 ---------------------------------------------------------
  const card = document.createElement('div'); card.className = 'nb-card'; card.setAttribute('role','status'); card.hidden = true
  card.innerHTML = `<i class="nb-step ui-num"></i><div class="nb-main"><b class="nb-what"></b><span class="nb-sub"></span></div>
    <button type="button" class="nb-skip" title="跳过新手引导">跳过</button>`
  const what = card.querySelector<HTMLElement>('.nb-what')!, sub = card.querySelector<HTMLElement>('.nb-sub')!, num = card.querySelector<HTMLElement>('.nb-step')!
  const act = document.createElement('button'); act.type = 'button'; act.className = 'nb-act'; act.hidden = true
  document.body.append(card,act)
  card.querySelector<HTMLButtonElement>('.nb-skip')!.onclick = ()=>{toast(welcome&&freeRideAvailable()?'已跳过新手引导 · 第一次打车仍然免费':'已跳过新手引导'); finish(false)}
  let cardKey = '', actKey = ''
  function show(n:string,title:string,note:string) {
    const key = n+title+note; if(key===cardKey) return
    cardKey = key; num.textContent = n; what.textContent = title; sub.textContent = note
    card.hidden = mode!=='guide'||!title; card.classList.remove('nb-pop'); void card.offsetWidth; card.classList.add('nb-pop')
  }
  function action(label:string,kbd:string,run:(()=>void)|null) {
    const key = run?label+kbd:''; if(key===actKey) return
    actKey = key; act.hidden = !run; act.onclick = run?(e=>{e.stopPropagation(); run()}):null
    act.innerHTML = run?`${kbd&&!touch()?`<kbd>${kbd}</kbd>`:''}<span>${label}</span>`:''
  }

  // --- BGM：小声循环，上车淡出 --------------------------------------------------------------------------
  const music = mode==='guide'?new Audio():null
  let target = 0, fading = false
  if(music) {
    music.loop = true; music.preload = 'auto'
    music.src = LOOP+(music.canPlayType('audio/ogg; codecs="vorbis"')?'ogg':'mp3')
    music.volume = 0; target = musicVolume()*QUIET
  }
  const play = ()=>{if(music&&target>0&&music.paused&&!fading) void music.play().catch(()=>{})}
  const unlock = ()=>play()
  addEventListener('pointerdown',unlock,true); addEventListener('keydown',unlock,true)
  const onHidden = ()=>{if(!music) return; if(document.hidden) music.pause(); else play()}
  document.addEventListener('visibilitychange',onHidden)
  play()
  function fadeOut(){fading = true; target = 0}

  // --- 柜台领卡 ----------------------------------------------------------------------------------------
  function nearCounter() {
    if(!host.hall.isIndoor()) return false
    return !!host.hall.getProbe().player()?.nearCounter
  }
  function claim() {
    if(claiming||!nearCounter()) return
    if(hasPass()){toast(`你已经有 ${PASS_NAME} 了`); return}
    if(!claimPass()){toast('存档写入失败，请再试一次'); return}
    claiming = true; action('','',null)
    void presentCard().finally(()=>{
      claiming = false
      toast(`${PASS_NAME} 已放进背包`)
      if(mode==='counter') dispose()
      else step = 'door'
    })
  }
  const onKey = (event:KeyboardEvent)=>{
    if(event.repeat||claiming||!hits(event.code,'interact')||isGlobalHotkeyBlocked(event.target)) return
    if(hasPass()||!nearCounter()) return
    event.preventDefault(); event.stopImmediatePropagation(); claim()
  }
  addEventListener('keydown',onKey,true)

  // --- 每帧 -------------------------------------------------------------------------------------------
  function setGuide(points:readonly HallXZ[]|null) {
    if(points===shownGuide) return
    shownGuide = points; host.hall.setGuide(points)
  }
  function tick(dt:number) {
    if(disposed) return
    clock += dt
    if(music) {
      const k = 1-Math.exp(-dt*(fading?1/FADE_S*2.2:1.2))
      music.volume = Math.max(0,Math.min(1,music.volume+(target-music.volume)*k))
      if(fading&&music.volume<.01){music.pause(); if(step==='done'||!card.isConnected) releaseMusic()}
    }
    const indoor = host.hall.isIndoor(), phase = host.taxiPhase()
    if(mode==='counter') {
      if(hasPass()){dispose(); return}
      if(!claiming) action(`领取 ${PASS_NAME}`,'F',nearCounter()?claim:null)
      return
    }
    if(phase!==lastTaxi) {
      if(phase==='boarding') fadeOut()
      if(phase!=='idle'&&phase!=='leaving'&&phase!=='calling'&&step!=='done') step = 'riding'
      lastTaxi = phase
    }
    if(step==='done') {
      setGuide(null); action('','',null)
      show('✓','欢迎来到桂林','新手引导完成 · 去逛逛吧')
      // 5 秒从下车走开（车开走）算起，免得人还在车里卡片就没了
      if(phase!=='leaving'&&phase!=='idle') doneAt = clock
      else if(clock-doneAt>5) dispose()
      return
    }
    if(step==='pass'&&hasPass()) step = 'door'
    if(step==='door'&&!indoor&&host.onFoot()) step = 'taxi'
    if(step==='taxi'&&indoor) step = 'door'
    if(step==='riding'&&(phase==='idle'||phase==='leaving')) step = indoor?'door':'taxi'
    const ride = welcome&&freeRideAvailable()?'新手首单免费':''
    if(step==='pass') {
      setGuide(indoor?ROUTE_TO_COUNTER:null)
      show('1/3',`领取 ${PASS_NAME}`,indoor?'沿地上的青色箭头，到「旅客服务」柜台':'进到达厅，到「旅客服务」柜台领取')
      if(!claiming) action(`领取 ${PASS_NAME}`,'F',nearCounter()?claim:null)
    } else if(step==='door') {
      setGuide(indoor?ROUTE_TO_DOOR:null)
      show('2/3','到门口上客区',indoor?`从 ${TAXI_DOOR.id} 号门出去，出租车就停在门外`:'门外就是上客区')
      action('','',null)
    } else if(step==='taxi') {
      setGuide(null)
      show('3/3','叫龟龟打车进城',`已为你选好目的地：十字街${ride?` · ${ride}`:''}`)
      action('叫龟龟打车','H',host.onFoot()?()=>host.hail():null)
    } else {
      setGuide(null); action('','',null)
      show('3/3',phase==='coming'||phase==='waiting'?'车来了，走到车门边上车':'坐车去十字街',ride||'坐好，马上到')
    }
  }

  /** 龟龟打车到站：引导结束 */
  function arrived() {
    if(mode!=='guide'||disposed||step==='done') return
    step = 'done'; doneAt = clock
  }

  function releaseMusic() {
    if(!music) return
    music.pause(); music.removeAttribute('src'); music.load()
  }
  function finish(fade:boolean, keepCounter = true) {
    setGuide(null)
    card.remove(); act.remove()
    removeEventListener('pointerdown',unlock,true); removeEventListener('keydown',unlock,true)
    document.removeEventListener('visibilitychange',onHidden)
    if(fade&&music&&!music.paused){fadeOut(); setTimeout(releaseMusic,FADE_S*1000)}
    else releaseMusic()
    // 卡还没领：留一个只在柜台出现的领取提示
    if(keepCounter&&mode==='guide'&&!hasPass()&&!disposed){disposed = true; removeEventListener('keydown',onKey,true); successor = createNewcomerGuide(host,'counter'); return}
    disposed = true
    removeEventListener('keydown',onKey,true)
  }
  let successor:NewcomerGuide|undefined
  function dispose(){if(!disposed) finish(true)}

  return {
    tick:(dt:number)=>{if(successor) successor.tick(dt); else tick(dt)},
    arrived,
    /** 龟龟打车的新手预选：只在引导第 3 步 */
    preset:()=>mode==='guide'&&!disposed&&(step==='taxi'||step==='riding')?CITY_PRESET:undefined,
    get step():GuideStep{return successor?successor.step:mode==='guide'?step:'pass'},
    get active():boolean{return successor?successor.active:!disposed},
    dispose:()=>{successor?.dispose(); dispose()},
    abort:()=>{successor?.abort(); successor = undefined; if(!disposed) finish(false,false)},
  }
}

/** 卡面动画：从柜台递出来、盖印、收进背包（右上角菜单）。点一下可以提前收起。 */
async function presentCard():Promise<void> {
  const who = await Promise.race([readMe(),new Promise<Me>(r=>setTimeout(()=>r({}),600))])
  const root = document.createElement('div'); root.className = 'gp-claim'; root.setAttribute('role','dialog'); root.setAttribute('aria-label',`领取 ${PASS_NAME}`)
  const uid = typeof who.uid==='number'?String(who.uid):''
  root.innerHTML = `<div class="gp-card" aria-hidden="true">
      <div class="gp-band"><img src="./brand/emblem.webp" alt="" width="371" height="144"><div><b>${PASS_NAME}</b><small>网上桂林 · GUILIN ONLINE</small></div></div>
      <div class="gp-body"><div class="gp-photo"><span></span></div><dl><dt>昵称</dt><dd class="gp-name"></dd><dt>签发</dt><dd>两江国际机场</dd></dl></div>
      <div class="gp-foot"><span>卡号</span><b class="gp-uid"></b><i class="gp-seal">桂</i></div>
    </div>
    <p class="gp-line"><b>柜员</b><span>欢迎来到桂林！这是你的 ${PASS_NAME}，朋友扫码就能看到你。</span></p>`
  root.querySelector('.gp-name')!.textContent = who.nickname||'新市民'
  root.querySelector('.gp-uid')!.textContent = uid||'——'
  if(uid) {
    const img = new Image(); img.alt = ''; img.src = `/api/citizen/${uid}/photo`
    img.onload = ()=>root.querySelector('.gp-photo')!.replaceChildren(img)
  }
  document.body.append(root)
  const bag = document.querySelector('.hud-me')?.getBoundingClientRect()
  const card = root.querySelector<HTMLElement>('.gp-card')!
  const r = card.getBoundingClientRect()
  if(bag&&bag.width) {
    root.style.setProperty('--to-x',`${Math.round(bag.left+bag.width/2-(r.left+r.width/2))}px`)
    root.style.setProperty('--to-y',`${Math.round(bag.top+bag.height/2-(r.top+r.height/2))}px`)
  }
  await new Promise<void>(resolve=>{
    let stowed = false
    const stow = ()=>{if(stowed) return; stowed = true; root.classList.add('stow'); setTimeout(()=>{root.remove(); resolve()},700)}
    root.addEventListener('pointerdown',e=>{e.stopPropagation(); if(root.classList.contains('stamped')) stow()},true)
    requestAnimationFrame(()=>root.classList.add('in'))
    setTimeout(()=>root.classList.add('stamped'),900)
    setTimeout(stow,3400)
  })
}
