import './sentry-boot'
import {getPlayMode, lastPlayMode, linkedPlayMode, setPlayMode, type PlayMode} from './game/play-mode'
import './telemetry'
import {captureError} from './sentry'
import {createExpectedAbort} from './lib/error-normalize'
import './ui/theme.css'
import './ui/hud.css'
registerPrecache()
// 禁止右键菜单和长按菜单（输入框除外），避免手机长按按钮弹出复制/保存图片
document.addEventListener('contextmenu',event=>{if(!(event.target as Element|null)?.closest?.('input,textarea,[contenteditable]:not([contenteditable=false])'))event.preventDefault()})
document.addEventListener('dragstart',event=>{if((event.target as Element|null)?.tagName==='IMG')event.preventDefault()})
import {fullscreenOnEntry,guardFullscreenGestures} from './ui/orientation'
guardFullscreenGestures()
import {home} from './ui/home'
import {accountEntry, consumeCreatorSpawn, onUser, requireUser} from './ui/account'
import {isDeepLink} from './deeplink'
import {cancelRestore} from './lastview'
import {pullSpots} from './spot-sync'
import {polyfillRoundRect} from './lib/compat'
polyfillRoundRect()
import {dismissBoot,fullLoader,veil,inlineBusy,type FullLoader,type Veil} from './ui/loading'
import {assertModuleExports,isChunkLoadError,loadPageChunk} from './lib/chunk-recovery'
import {mountMpGate} from './ui/mp-gate'
import {ENGINE_SHARE,LOAD_PHASES,onPhaseProgress,onPhaseStep,phaseProgress} from './loading-phase'
import {recoverFromChunkError,watchForUpdates} from './ui/update-check'
import {isWebGLUnavailable} from './ui/gl-lost'
import {registerPrecache} from './precache'

// Page entry. A plain visit lands on the title screen (ui/home.ts) and the 3D city (main.ts, three.js + world data)
// only boots on 开始游览. Deep links — shares, feedback views, test harnesses — skip the title screen and boot directly.
const params = new URLSearchParams(location.search)
if (params.has('verify') || params.has('debug')) document.body.dataset.debug = ''
const deepLink = isDeepLink(params)
watchForUpdates()
onUser(user => markSession(user?.uid ?? null))
mountMarkOverlay()
// Playing requires a signed-in account (IDOK-99). Local test harnesses (Playwright on 127.0.0.1 with deep-link params) skip it.
const harness = deepLink && ['127.0.0.1', 'localhost'].includes(location.hostname)

let engine: Promise<typeof import('./main')> | undefined
const loadEngine = () =>
  (engine ??= loadPageChunk(() => import('./main'))
    .then(mod => assertModuleExports<typeof import('./main')>(mod, './main', ['boot', 'setPaused', 'setTitleTransition', 'waitForMode', 'leaveLocation', 'enterLocation', 'modeSwitchBlocked']))
    .catch(error => {
      engine = undefined
      void recoverFromChunkError(error, { force: isChunkLoadError(error) })
      throw error
    }))
let started = false
// IDOK-782：切换失败后连恢复落地也没成功，人还没站到街上；下次进入即使模式没变也要重新落地。
let stranded = false

import {mpEnabled,setMpEnabled,waitForOnline} from './ui/mp-pref'
import {finishEntry,traceEntry,traceMark} from './entry-trace'
import {holdBackground,releaseBackground} from './after-entry'
import {introPlaying,playIntro,stopIntro} from './intro'
let replaying = false
const title = home((mode,online) => {
  if (!started && !entering) fullscreenOnEntry()
  void enter(mode,true,online)
})
const openTitle = (resumed: boolean) => {
  dismissBoot()
  title.open(resumed)
}
window.addEventListener('glol:registered',()=>void enter(lastPlayMode()))
let entering = false
async function enter(mode: PlayMode, remember = true, online=mode==='solo'&&mpEnabled()) {
  if (entering) return
  entering = true
  traceEntry(mode)
  if(!started)holdBackground()
  const previous=getPlayMode(),initial=!started,controller=new AbortController()
  const wasOnline=mpEnabled(),changed=previous!==mode||wasOnline!==online
  let loader:FullLoader|undefined,cover:Veil|undefined,timer=0,cancelTimer=0
  const unbind:(()=>void)[]=[]
  let main:typeof import('./main')|undefined,left=false
  const cancel=()=>{controller.abort(createExpectedAbort('entry-cancel'));if(initial)location.replace(location.pathname)}
  try {
    if (!harness) {
      const user = await requireUser()
      if (user) await pullSpots(user.id)
      if (!user) { cancelRestore(); dismissBoot(); if (!title.shown) openTitle(started); return }
    }
    // The title camera dives on the press; let it play before the loader covers it (~0.8 s, 0 without a live cover).
    await title.launch()
    const creator=consumeCreatorSpawn()
    // IDOK-904: a freshly created character watches the arrival film while the city loads underneath (?intro=1 forces
    // it on local test pages). The film sits above the loader; if it ends first, the loader is simply still there.
    const film=creator&&!harness||params.get('intro')==='1'&&initial?playIntro():undefined
    if(initial){
      // IDOK-495: four real stages (清单 · 地标 · 首瓦片 · 可操作). The resource layer reports through loading-phase;
      // this card only listens, so the ink bar never moves on a timer.
      const card=loader=fullLoader([...LOAD_PHASES])
      unbind.push(onPhaseProgress(event=>card.stage(event.phase,event.done,event.total,event.detail)),onPhaseStep(event=>card.complete(event.phase)))
      // The engine scripts are the first ~35 % of the 清单 stage (main.ts carries opening.bin + manifest.json bytes on from there).
      const chunks=Object.entries<number>(JSON.parse(document.querySelector<HTMLMetaElement>('meta[name=engine-chunks]')?.content??'{}'))
      const total=chunks.reduce((sum,[,size])=>sum+size,0)
      timer=window.setInterval(()=>{let done=0
        for(const [path,size] of chunks){const url=new URL(path,document.baseURI);const resource=performance.getEntriesByName(url.href)[0] as PerformanceResourceTiming|undefined
          if(resource?.responseEnd)done+=Math.min(size,resource.decodedBodySize||size)}
        if(total)phaseProgress('manifest',ENGINE_SHARE*Math.min(1,done/total),1,`引擎 ${(done/1048576).toFixed(1)} / ${(total/1048576).toFixed(1)} MB`)
      },100)
      const cancelButton=document.querySelector<HTMLButtonElement>('.ld-cancel')!;cancelButton.onclick=cancel
      cancelTimer=window.setTimeout(()=>cancelButton.hidden=false,15000)
    }else cover=veil(creator?'正在进入桂林':'正在切换模式',{onCancel:cancel})
    main=await loadEngine();traceMark('engine');clearInterval(timer);if(loader)phaseProgress('manifest',ENGINE_SHARE,1,'')
    main.setTitleTransition({signal:controller.signal,view:cover,cancel})
    controller.signal.throwIfAborted()
    // 直升机上 walkTo 一律拒绝：先离场再落地必然失败，所以离场前就拦下（IDOK-782）。
    const blocked=started&&changed?main.modeSwitchBlocked():''
    if(blocked)throw Error(blocked)
    if(started&&changed){left=true;main.leaveLocation()}
    if(changed||remember)setMpEnabled(online,!online&&mode==='solo')
    await setPlayMode(mode,false,controller.signal)
    if(started)await main.waitForMode()
    if(started&&(changed||stranded)&&previous===mode)await main.enterLocation()
    stranded=false
    controller.signal.throwIfAborted()
    title.close()
    if(started){if(creator)await main.spawnCreatedCharacter();await holdForFilm(main,film);main.setPaused(false);finishEntry()}
    else {const world=main;mountMpGate(()=>{world.setPaused(true);openTitle(true)});hud(main);await main.boot(loader!,creator);started=true;await holdForFilm(main,film)}
    if(!initial&&online&&remember&&changed){
      cover?.progress(.95,'正在连接联机服务…')
      try{await waitForOnline(controller.signal)}catch{
        main.setTitleTransition(undefined)
        main.leaveLocation(false)
        setMpEnabled(wasOnline,previous==='solo'&&!wasOnline)
        await setPlayMode(previous,false)
        await main.waitForMode()
        if(previous===mode)await main.enterLocation()
        main.setPaused(false)
        window.dispatchEvent(new CustomEvent('walk:toast',{detail:{text:'未能连接联机服务，已返回原模式',ms:3200}}))
        return
      }
    }
    controller.signal.throwIfAborted()
    if(remember)await setPlayMode(mode,true)
  } catch(error) {
    // A failed entry must not hide behind the film: stop it so the error card is visible.
    stopIntro()
    if(loader){
      const chunkMsg = isChunkLoadError(error)
        ? '页面已更新或模块加载失败，请点击重试刷新'
        : isWebGLUnavailable(error)
        ? '浏览器暂时无法使用显卡（WebGL）。请重试；仍不行就完全关闭浏览器再打开'
        : error instanceof Error && error.message.includes('街区')
          ? error.message
          : '网络或场景资源不可用，请重试'
      loader.fail(chunkMsg,()=>{sessionStorage.setItem('glol.retryMode',mode);location.reload()})
      return
    }
    main?.setTitleTransition(undefined)
    if(left){
      // 恢复落地再失败也要走到下面的 openTitle，否则玩家卡在没有角色的画面里。
      try{main?.leaveLocation(false);setMpEnabled(wasOnline);await setPlayMode(previous,false);await main?.waitForMode();if(previous===mode)await main?.enterLocation();stranded=false}
      catch(failure){stranded=true;captureError(failure,{stage:'mode-switch-recovery',mode,previous})}
    }
    main?.setPaused(true)
    openTitle(started)
    if(!controller.signal.aborted){
      if(isChunkLoadError(error)) void recoverFromChunkError(error, { force: true })
      else window.alert(error instanceof Error ? error.message : '无法进入模式')
    }
  } finally {
    releaseBackground()
    if(initial&&!started&&!loader)dismissBoot()
    clearInterval(timer);clearTimeout(cancelTimer);unbind.forEach(off=>off());main?.setTitleTransition(undefined);await cover?.done()
    title.idle()
    entering = false
  }
}

/** The city is ready but the film still plays: stop drawing the city under it until the film hands over. */
async function holdForFilm(main: typeof import('./main'), film?: Promise<unknown>) {
  if(!film||!introPlaying())return
  main.setPaused(true)
  await film
  main.setPaused(false)
}

function hud(main: typeof import('./main')) {
  // Replays from 玩法指南 pause the city for the length of the film.
  addEventListener('glol:intro', event => {
    const detail = (event as CustomEvent<{playing: boolean; replay?: boolean}>).detail
    if (detail.replay) { replaying = true; main.setPaused(true) }
    else if (!detail.playing && replaying) { replaying = false; if (!title.shown) main.setPaused(false) }
  })
  // Signing out mid-game goes back to the title screen; 继续游览 then asks for a login again.
  if (!harness) onUser(user => { if (!user && !title.shown) { main.setPaused(true); openTitle(true) } })
  const box = document.createElement('div'); box.className = 'hud-me'
  const menu = document.createElement('button'); menu.type = 'button'; menu.className = 'btn-menu'
  menu.innerHTML = '<span>菜单</span>'; menu.setAttribute('aria-label', '主菜单'); menu.title = '主菜单（Esc）'
  menu.onclick = () => { main.setPaused(true); openTitle(true) }
  box.append(menu); accountEntry(box); document.body.append(box)
  registerPageUI(box)
  // Phase 2 street HUD (IDOK-109 / IDOK-123): live game state by default, demoSource when ?hudDemo= is passed.
  const street = params.get('hud') === 'street'
  if (street) {const done=inlineBusy(menu,'载入街道界面');void Promise.all([import('./ui/street-hud'), import('./play/map')]).then(([hudModule, map]) => {
    map.setMapPalette('street')
    const source = params.has('hudDemo') ? hudModule.demoSource(params.get('hudDemo')) : hudModule.gameStateHudSource()
    hudModule.mountStreetHud(source, {
      phone: params.has('phone'),
      onApp: id => {
        if (getPlayMode() !== 'solo') return
        if (id === 'jobs') window.dispatchEvent(new CustomEvent('game:open-missions'))
        else if (id === 'wardrobe') window.dispatchEvent(new CustomEvent('game:open-wardrobe'))
        else if (id === 'garage') window.dispatchEvent(new CustomEvent('game:open-garage'))
      },
    })
  }).finally(done)}
  addEventListener('keydown', event => {
    if (
      event.code !== 'Escape' ||
      event.defaultPrevented ||
      title.shown ||
      document.body.dataset.drinksUiOpen === '1' ||
      document.body.dataset.mifenCooking === '1' ||
      document.body.dataset.mifenDrawer === '1' ||
      document.body.dataset.mifenStoryActive === '1' ||
      document.querySelector('dialog[open],.about-mask:not([hidden]),.atlas:not([hidden]),.book:not([hidden]),.spot-card:not([hidden]),.photo-bar:not([hidden]),.render-pop:not([hidden]),.shop-overlay.show,.wardrobe-overlay.show,.garage-overlay.show,.drinks-order-panel:not([hidden]),.mifen-cook-panel:not([hidden]),.mifen-upgrade-drawer:not([hidden]),.mifen-econ-panel:not([hidden]),.mifen-story-dialog:not([hidden]),[data-story-dialog="1"]:not([hidden])')
    ) return
    menu.click()
  })
}

const retry=sessionStorage.getItem('glol.retryMode');sessionStorage.removeItem('glol.retryMode')
if(retry==='solo'||retry==='tour')void enter(retry)
else if (deepLink) void enter(linkedPlayMode(params), false)
else {
  openTitle(false)
  // Warm the engine module while the player reads the menu; the world data is already preloaded by index.html.
  const warm = () => void loadEngine().catch(()=>{})
  if ('requestIdleCallback' in window) requestIdleCallback(warm, {timeout: 2500}); else setTimeout(warm, 1200)
}
import {markSession} from './session-mark'
import {mountMarkOverlay} from './session-mark-dom'
import {registerPageUI} from './capture-page'
