import {airportArrival,arrivalFlowOn} from './intro/arrival'
import {tickFarProps} from './far-props'
import {createGameLoop} from './game-loop'
import {playModules} from './play-module'
import {addLandmarks} from './landmark-additions'
import {hideLegacyBuildings} from './legacy-hidden'
import {existingCityAudio,prepareCityAudioDuringLoad,resumeCityAudio} from './city-audio'
import {masterVolume,rideSoundMuted} from './walk/ride-sound-pref'
import {onPrefs, prefs} from './ui/prefs'
import {bindingLabel, hits} from './input/keymap'
import {inRegion,nearestPlayable} from '../../lib/play-region'
import {installGeolocation} from './geolocation'
import {identifyWorld,instrument,operation,record} from './telemetry'
import {createExpectedAbort,isAbortError} from './lib/error-normalize'
import * as THREE from 'three'
import {createViewportSync} from './viewport'
import {compactTextures} from './compact-textures'
import {armCrashGuard,markCrashReported,readCrashReported,takeCrash} from './crash-guard'
import {breadcrumb, captureError, captureSignal} from './sentry'
import {createWebGLContextGuard,isRendererContextLost,landingWarmBudget,shouldWarmLanding,warmShaders,type WarmBudget} from './shader-warmup'
import {vehicleModel} from './walk/vehicle-model'
import {bytes, fetchAsset, measureFirstWorldBytes, openingTerrain, startOverview, type Manifest} from './world'
import {registerWorldHashes} from './world-url'
import {assertWorldFormat} from './world-format'
import {Stream} from './stream'
import {flightFocus} from './flight-focus'
import {flight} from './flight'
import {look} from './look/config'
import {gfxState} from './look/gfx-state'
import {installAtmosphere, outerGround, sky} from './look/atmosphere'
import {createClouds, type CloudFieldWithFollow} from './look/clouds'
import {startPeaks} from './peaks'
import {presets,setPreset,pickSpawn,spawnPool} from './presets'
import {cancelCreatorClaim,claimCreatorArrival,creatorVerdict,enterLanding} from './mp-travel'
import {plazaSpawn} from './helicopter/site'
import {trySoloLandings} from './lib/solo-landing'
import {helicopter} from './helicopter/runtime'
import {createCityBusSystem} from './bus'
import {createTaxiRide} from './taxi-ride'
import {mountNewcomer} from './onboarding/entry'
import {createCarpool} from './carpool'
import {isDeepLink} from './deeplink'
import {readLastView, saveLastView, consumeRestore, applyLastView} from './lastview'
import {clearMpSpot, readMpSpot, saveMpSpot} from './mp-spot'
import {pushSpot, SOLO_SPOT_KEY} from './spot-sync'
import {findStairwellHazard, isUnsafeStairwellSpot, sanitizeResumeSpot, shouldPersistSpot} from './safe-spot'
import {safeStore} from './lib/compat'
import {mpEnabled} from './ui/mp-pref'
import {walkConfig} from './walk/config'
import {atmo, env, evaluate, setFogMetrics} from './look/time'
import {prepareMirror, renderMirror, resetWaterMirror, WATER_LAYER} from './look/water'
import {invalidateSunShadows} from './look/sun-shadows'
import {createWebGLRestoreWatchdog, readWebGLDprPenalty, type WebGLRecoveryReport} from './lib/webgl-recovery'
import {isRapierOomError, isRapierWorldLockedError, readWorldStepMs} from './walk/rapier-guard'
import {MAIN_DETAIL_LAYER} from './look/mirror-layer'
import {rain} from './look/rain'
import {windowLight} from './look/buildings'
import {skyClock} from './ui/sky'
import {installWorldClock, worldNow, clockSource, clockFailures, worldSnapshot, calibrateWorldClock} from './global-time'
import type {Host} from './play/host'
import {streamIndicator,veil,type FullLoader,type Veil} from './ui/loading'
import {assertModuleExports,isChunkLoadError,loadPageChunk} from './lib/chunk-recovery'
import {ENGINE_SHARE,OPENING_SHARE,phaseProgress,phaseStep,stepReported} from './loading-phase'
import {nextTask} from './after-entry'
import {entrySnapshot,finishEntry,previousEntry,traceMark} from './entry-trace'
import {isWeakNetwork} from './lib/network'
import {warmWorldPrecache} from './precache'
import {recoverFromChunkError} from './ui/update-check'
import {hideGraphicsLost, showGraphicsLost} from './ui/gl-lost'
import {loadTiles} from './look/tiles'
import {
  getCityUpgradeStats,
  isCityUpgradeEnabled,
  loadCityUpgradeTextures,
  preloadCityUpgradeIndex,
  setCityUpgradeEnabled,
  syncCityUpgradeQuality,
} from './city-upgrade/state'
import {mountCityUpgradeProps} from './city-upgrade/props'
import {flags} from './debug'
import {tapFrame} from './gear/frame-tap'
import {deriveRangeMetrics, isStrictMobileDevice, loadRenderConfig, RenderRangeStore, type RenderRangeConfig} from './render-range'
import {AdaptiveDprController, initialAdaptiveDpr} from './lib/adaptive-dpr'
import {renderRangeControl} from './ui/render-range'
import type {FeedbackView} from '../../lib/feedback-contract'
import {getPlayMode, onPlayMode, soloServices, trafficEnabled} from './game/play-mode'
import {emit as emitGameEvent, getState} from './game/state'
import {loadLocalSave} from './game/save'
import {checkpointById} from './game/checkpoints'
import * as achievements from './achievements'
import {isGlobalHotkeyBlocked,isModalOrOverlayOpen} from './walk/input-guard'
import {freezeStatic} from './static-freeze'

installAtmosphere()
// The title screen (ui/home.ts) pauses the scene while it covers it: no simulation, no draws.
let paused=false
let modeReady = Promise.resolve()
export const waitForMode = () => modeReady
export let leaveLocation:(remember?:boolean)=>void=()=>{}
export let enterLocation:()=>Promise<void>=async()=>{}
/** 现在不能切换模式的原因；空串表示可以切换。 */
export let modeSwitchBlocked:()=>string=()=>''
export function setPaused(on:boolean){paused=on}
import {mountDevHud} from './ui/hud-dev'
import {armOrientationGate} from './ui/orientation'
import {countStatsFrame, mountStats} from './ui/stats'
import {createSystemFrame} from './system-times'
import {mountSystemPanel} from './ui/system-panel'
import {mountHotkeys} from './ui/hotkeys'
import {mountLazyTianyuanMifen} from './mifen/entry'
import {mountLazyXiaoxianggang} from './xiaoxianggang/entry'
import {mountLazyShizijie} from './shizijie/entry'
import {mountLazyAirportHall} from './airport-hall/entry'
import {shouldMountDrinksShop} from './drinks/site'
import {isFirstPerson,setViewMode,enterIndoorFirstPerson,leaveIndoorFirstPerson} from './walk/view-mode'
import {
  createJiefangRailingsVisual,
  createTrafficDuty,
  DUTY_ZONES,
  getActiveFineTerminalSession,
  isOnJiefangBridgeDeck,
  JIEFANG_DUTY_ZONE,
  jiefangDeckWorldY,
  mountAllDutyOfficers,
  mountShizijieSignalsOverlay,
  openFineTerminal,
  resolveDutyTeleportDeckY,
  resolveDutyZone,
  sharedCitationLedger,
  shouldEnableDutyEntryShortcut,
  type DutyTrafficBridge,
  type TrafficDutyController,
} from './traffic-duty'
import {createDutyTraffic} from './traffic/duty-traffic'
import {applyTrafficCommands} from './traffic/contact'
import {isDown as isKnockdownDown, knockdown} from './walk/knockdown'
import {playerCommands} from './walk/commands'
import {mountChat} from './ui/chat'
import {mountGuide} from './ui/guide'
import {touchUi} from './ui/input-mode'

export let spawnCreatedCharacter:()=>Promise<void>=async()=>{}
/**
 * IDOK-1076: the arrival film is shot with the game's own camera in the live city. While a rig is set it places the
 * camera every frame, and the stream, traffic/crowd and shops work around `focus` instead of the player (who waits,
 * frozen and hidden, on the T2 kerb). See intro/director.ts.
 */
export type CinemaRig={frame(dt:number):void;focus:THREE.Vector3;npc:THREE.Vector3;aerial:boolean;ahead?:THREE.Vector3}
let cinemaRig:CinemaRig|undefined
export function setCinemaRig(rig?:CinemaRig){cinemaRig=rig;cinemaHooks.set(!!rig)}
const cinemaHooks={set:(_on:boolean)=>{}}
/** Engine pieces the film needs; undefined until boot has built the scene. */
export let cinemaHost:import('./intro/director').DirectorHost|undefined
/** A new character's arrival can wait for the film: the T2 hall and the newcomer guide start when it hands over. */
let arrivalDeferred=false,pendingArrival:(()=>Promise<void>)|undefined
export function deferArrival(on:boolean){arrivalDeferred=on}
export async function finishArrival(){const run=pendingArrival;pendingArrival=undefined;arrivalDeferred=false;if(run)await run()}
let titleTransition:{signal:AbortSignal;cancel:()=>void;view?:Veil}|undefined
export function setTitleTransition(value:typeof titleTransition){titleTransition=value}
async function start(loader:FullLoader,creatorSpawn=false) {
  const entrySignal=titleTransition?.signal
  mountDevHud()
  armOrientationGate()
  loadLocalSave(undefined, Date.now(), getPlayMode() === 'solo')
  const params = new URLSearchParams(location.search)
  // IDOK-643: 成就面板先挂上（解锁 toast 有宿主线程），再启动引擎钩子；verify 模式暴露测试钩子。
  achievements.mountAchievements()
  achievements.bootAchievements()
  if (params.has('verify')) {
    ;(window as unknown as {achievementsDebug?: unknown}).achievementsDebug = {
      state: achievements.achievementsState,
      progress: achievements.achievementProgress,
      defs: achievements.ACHIEVEMENTS,
      titles: achievements.TITLES,
      titleCount: achievements.TITLE_COUNT,
      titleKindCount: achievements.TITLE_KIND_COUNT,
      add: achievements.debugAddStats,
      reset: achievements.debugResetAchievements,
      equipTitle: achievements.equipTitle,
      grantTitle: achievements.grantTitle,
      buyTitle: achievements.buyTitle,
      claimReward: achievements.claimAchievementReward,
      claimAll: achievements.claimAllAchievementRewards,
      claimable: achievements.claimableCount,
      fund: achievements.debugFund,
      // verify-only: 造一笔收入/支出，验证「累计收入」类成就不被消费扣掉。
      money: (delta:number) => emitGameEvent({type:'money:change',delta,balance:getState().money,reason:delta > 0 ? 'mission_errand:verify' : 'verify',txId:'verify'}),
      // verify-only: 触发任意 GameEvent，覆盖任务/罚单/商店/装扮等事件型成就。
      emit: (event:unknown) => emitGameEvent(event as Parameters<typeof emitGameEvent>[0]),
      open: achievements.openAchievements,
      close: achievements.closeAchievements,
      tick: achievements.tick,
    }
  }
  const crash = compactTextures && !params.has('verify') ? takeCrash(sessionStorage) : null
  const renderConfig = loadRenderConfig(params)
  // The page was killed for memory: come back with the short range, unless the player chose one.
  // IDOK-495: same on a weak network (saveData / 2g / 3g / ?net=slow) — the first ring then fits the link.
  const weakRange = isWeakNetwork() && !crash?.reduced && renderConfig.source === 'default'
  const reducedRange = (!!crash?.reduced && renderConfig.source === 'default') || weakRange
  const rangeStore = new RenderRangeStore(reducedRange ? {preset:'fast',radius:256,source:'default'} : renderConfig)
  if (crash) armCrashGuard(sessionStorage, {
    get hidden() { return document.hidden },
    on(type, run) { if (type === 'hide') addEventListener('pagehide', run); else document.addEventListener('visibilitychange', run) },
  })
  if (crash?.crashed && !readCrashReported(sessionStorage)) {
    // 手机前台被系统杀掉属于产品事实而不是错误：降为 info，每标签页只报一次（IDOK-715 J）
    markCrashReported(sessionStorage)
    captureSignal('Page reloaded after a foreground crash', {radius:rangeStore.getMetrics().radius,dpr:devicePixelRatio,reduced:!!crash.reduced,previousEntry:previousEntry()}, {level:'info', fingerprint:['foreground-crash']})
  }
  const initialMetrics = rangeStore.getMetrics()
  setFogMetrics(initialMetrics)

  const hasOpening=!!document.getElementById('opening-terrain')
  // IDOK-495: 清单 stage, real bytes only. entry.ts reported the engine scripts (first ENGINE_SHARE); opening.bin and
  // manifest.json carry it on in download order. Without opening.bin the manifest takes the whole remainder.
  const byteStage=(isManifest:boolean)=>(done:number,total:number)=>{
    const [from,span]=!isManifest?[ENGINE_SHARE,OPENING_SHARE]:hasOpening?[ENGINE_SHARE+OPENING_SHARE,1-ENGINE_SHARE-OPENING_SHARE]:[ENGINE_SHARE,1-ENGINE_SHARE]
    phaseProgress('manifest',from+span*Math.min(1,done/Math.max(1,total)),1,`${(done/1048576).toFixed(1)} / ${(total/1048576).toFixed(1)} MB`)
  }
  async function readManifest(){
    const manifestBytes = await fetchAsset('manifest.json',undefined,byteStage(true)).catch(()=>{
      record('failure',{category:'manifest'})
      record('retry',{category:'manifest'})
      return fetchAsset('manifest.json',undefined,byteStage(true)).catch(error=>{record('failure',{category:'manifest'});throw error})
    })
    identifyWorld(manifestBytes)
    const manifest:Manifest = JSON.parse(new TextDecoder().decode(manifestBytes))
    // IDOK-933：格式版本不在支持范围就带着给玩家看的文案退出（entry-failure 原样显示），不往下解码。
    try{assertWorldFormat(manifest)}catch(error){record('failure',{category:'world-format'});captureError(error,{stage:'world-format'});throw error}
    registerWorldHashes(manifest)
    if(manifest.version!==4 || manifest.chunkSize!==256 || manifest.grid!==4) throw Error('Unsupported world format')
    if(params.has('worldDraft')&&applyWorldDraft(manifest))console.info('world draft: preview overlay on')
    addLandmarks(manifest)
    hideLegacyBuildings(manifest)
    phaseStep('manifestReady')
    return manifest
  }
  const terrain=hasOpening
    ? await openingTerrain(byteStage(false)).catch(()=>null)
    : null
  traceMark('opening')
  const previousWorld=terrain?null:await readManifest()
  entrySignal?.throwIfAborted()
  await loader.showBeforeBlockingWork()
  await prepareCityAudioDuringLoad()
  traceMark('renderer')
  const bounds=terrain??previousWorld!
  const renderer = new THREE.WebGLRenderer({antialias:false,powerPreference:'high-performance',preserveDrawingBuffer:params.has('verify')})
  renderer.debug.checkShaderErrors = import.meta.env.DEV || params.has('debug')
  // Declare lifecycle state BEFORE binding WebGL context listeners so an early context loss
  // during presentOpening() / the opening ring never hits TDZ or deadlocks the active opening loop.
  let previous=0, first=0, frame=0, sum=0, samples=0
  // IDOK-495: `playable` is read by the weak-network holds long before animate() exists, so it lives up here.
  let playable=false, bootClosed=false, bootClosedAt=0
  // While #boot is up, landings report into its 可操作 stage instead of opening a second (.ld-veil) cover.
  let bootView:Veil|undefined={
    progress(fraction,detail){phaseProgress('playable',.6*Math.min(1,Math.max(0,fraction)),1,detail??'')},
    async done(){},
  }
  const frameWaiters:(()=>void)[]=[]
  // Weak link and not yet playable (bounded to 8 s after #boot lifts so even zero-tile total outage never freezes far assets forever).
  const weakHold=()=>!playable&&!(bootClosedAt>0&&performance.now()-bootClosedAt>=8000)&&isWeakNetwork()
  const deferred:(()=>void)[]=[]
  const whenBandwidth=(run:()=>void)=>{if(weakHold())deferred.push(run);else run()}
  let walkProgramsReady=false, prepareLandingContent:(()=>Promise<void>)|undefined
  let onResizeReady:(()=>void)|undefined
  let notifyToast:((text:string,ms?:number)=>void)|undefined
  let contextLostBanner: HTMLDivElement | null = null
  const showContextLostBanner = (message = '画面中断了，正在恢复…') => {
    if (contextLostBanner) {
      const span = contextLostBanner.querySelector('span')
      if (span) span.textContent = message
      return
    }
    const bar = document.createElement('div')
    bar.className = 'update-pill show'
    bar.setAttribute('role', 'alert')
    bar.innerHTML = '<i aria-hidden="true">!</i><span></span><b role="button" tabindex="0">刷新</b>'
    const span = bar.querySelector('span')
    if (span) span.textContent = message
    const reload = () => location.reload()
    bar.querySelector('b')?.addEventListener('click', reload)
    bar.querySelector('b')?.addEventListener('keydown', event => { if (event.key === 'Enter' || event.key === ' ') reload() })
    document.body.append(bar)
    contextLostBanner = bar
  }
  const hideContextLostBanner = () => {
    contextLostBanner?.remove()
    contextLostBanner = null
    hideGraphicsLost()
  }
  const faultAllowed = import.meta.env.DEV || params.has('verify')
  const restoreTimeoutParam = faultAllowed ? Number(params.get('restoreTimeoutMs')) : NaN
  const restoreTimeoutMs = Number.isFinite(restoreTimeoutParam) && restoreTimeoutParam >= 200 ? restoreTimeoutParam : undefined
  let saveStateBeforeReload: (() => void) | undefined
  let downgradeForContextLoss: ((lossesInWindow: number) => boolean) | undefined
  let readQuality: () => string = () => 'unknown'
  let readDpr: () => number = () => 1
  const webglWatchdog = createWebGLRestoreWatchdog({
    timeoutMs: restoreTimeoutMs,
    storage: typeof sessionStorage !== 'undefined' ? sessionStorage : null,
    isVisible: () => document.visibilityState !== 'hidden',
    getQuality: () => readQuality(),
    getDpr: () => readDpr(),
    onDowngrade: (losses) => downgradeForContextLoss?.(losses) ?? false,
    onBeforeReload: () => {
      showContextLostBanner('画面未能恢复，正在重新载入…')
      saveStateBeforeReload?.()
    },
    reload: () => location.reload(),
    onManualFallback: () => {
      hideContextLostBanner()
      showGraphicsLost(() => {
        saveStateBeforeReload?.()
        location.reload()
      })
    },
    onReport(report: WebGLRecoveryReport) {
      // IDOK-781: a loss during the entry carries the entry's phase marks and its longest main-thread stalls.
      const entry = entrySnapshot()
      const detail = entry && entry.elapsed < 120_000 ? { ...report, entry } : { ...report }
      breadcrumb('webglRecovery', detail)
      // 只有没恢复成功才值得一条 error：恢复成功也上报会把 H/9 的结局重复记一遍（IDOK-715 W）
      if (!report.recovered) captureSignal('webgl_recovery_failed', detail, { fingerprint: ['webgl_recovery_failed'] })
    },
  })
  document.addEventListener('visibilitychange', () => {
    webglWatchdog.setVisible(document.visibilityState !== 'hidden')
  })
  let awaitingRestoredFrame = false
  function confirmRestoredFrame() {
    if (!awaitingRestoredFrame || glGuard.lost) return
    awaitingRestoredFrame = false
    webglWatchdog.onRestored()
    hideContextLostBanner()
    notifyToast?.('画面已恢复', 2400)
  }
  // 主画布丢上下文时主循环停摆；自带画布的副玩法（牌桌、鱼类检视）由这一帧兜底继续驱动，恢复后自动停（docs/play-modules.md）。
  let playLostFrame=0
  const keepPlayModulesAlive=(now:number)=>{playLostFrame=0;if(!glGuard.lost)return;playModules.pausedFrame(now);playLostFrame=requestAnimationFrame(keepPlayModulesAlive)}
  const glGuard = createWebGLContextGuard(renderer, {
    onLoopStopped: confirmRestoredFrame,
    onLost() {
      awaitingRestoredFrame = false
      walkProgramsReady = false
      showContextLostBanner()
      webglWatchdog.onLost()
      if(!playLostFrame)playLostFrame=requestAnimationFrame(keepPlayModulesAlive)
      console.warn('[webgl] context lost; rendering paused until restored')
    },
    onRestored(hasLoop) {
      walkProgramsReady = false
      onResizeReady?.()
      invalidateSunShadows()
      renderer.shadowMap.needsUpdate = true
      resetWaterMirror()
      openingStream?.batches.restore()
      previous = 0
      awaitingRestoredFrame = true
      if (!hasLoop) confirmRestoredFrame()
    },
  })
  const warmPrograms=async(root:THREE.Object3D,budget?:WarmBudget)=>{
    if(glGuard.lost)return
    try{await warmShaders(renderer,root,camera,scene,budget)}catch(error){console.warn('Shader warmup unavailable',error)}
  }
  renderer.toneMapping = THREE.NoToneMapping; renderer.toneMappingExposure = look.exposure
  document.body.prepend(renderer.domElement)
  const camera = new THREE.PerspectiveCamera(55,1,1,Math.max(look.fogHorizonTo,initialMetrics.fogHorizonTo)+1200)
  const scene = new THREE.Scene()
  scene.matrixAutoUpdate = false
  scene.fog = new THREE.Fog(look.hazeNear,0,1)
  const dome = sky(), drops = freezeStatic(rain()); scene.add(dome,drops)
  // IDOK-真实世界：3D 体积感云场（实例化 puff 云团）。默认开启；关掉时用天空球的 2D fbm 云。
  const clouds3d = createClouds() as CloudFieldWithFollow
  scene.add(clouds3d)
  clouds3d.visible = prefs().realWorld.clouds3d
  onPrefs(value => { clouds3d.visible = value.realWorld.clouds3d })
  camera.layers.enable(WATER_LAYER)
  camera.layers.enable(MAIN_DETAIL_LAYER)
  const light = new THREE.DirectionalLight(look.sunColor,look.sunPower)
  light.position.set(...look.sunDirection); scene.add(light)
  const gfx=gfxState(params)
  syncCityUpgradeQuality(gfx.quality)
  let post:ReturnType<typeof import('./look/post').mainPass>|undefined
  if(params.has('debug'))Object.assign(window,{gfx})
  // tapFrame：录像在这里、present 之前拷帧（IDOK-383，主画布没开 preserveDrawingBuffer）。
  let cabinCruise=false
  const drawMark=sessionMarkPass(renderer)
  function drawMain(){if(glGuard.lost)return;if(post)stats.shadowCasters=post.render(cinemaRig?.focus??(walker?.active?walker.position:camera.position),cabinCruise,walker?.active?(walker.vehicle==='foot'?walker.footSpeed:walker.speed):0);else renderer.render(scene,camera);drawMark();tapFrame(renderer.domElement)}
  renderer.info.autoReset=false
  const hemi = new THREE.HemisphereLight(look.hemiSky,look.hemiGround,look.hemiPower); scene.add(hemi)
  const quickWarmBudget=(ms=900):WarmBudget=>({signal:AbortSignal.timeout(ms),progress(){}})
  let arrivalPromise:Promise<void>|undefined
  const warmArrival=()=>(arrivalPromise??=import('./arrival-programs')
    .then(module=>warmPrograms(assertModuleExports<typeof import('./arrival-programs')>(module,'./arrival-programs',['arrivalPrograms']).arrivalPrograms(),quickWarmBudget(900)))
    .catch(error=>{console.warn('Arrival warmup unavailable',error);void recoverFromChunkError(error,{force:isChunkLoadError(error)})}))
  const [left,top,width,depth] = bounds.extent
  scene.add(freezeStatic(outerGround(bounds.extent)))
  // IDOK-105: choose the opening camera pose. The camera is NOT touched here — `flight()` below sets
  // `rotation.order = 'YXZ'` and lookAt()/rotation.set() must run after it, or three.js recomputes the
  // quaternion with the wrong order and every slot gains a roll.
  const openParams = new URLSearchParams(location.search)
  // `?slot=X` pins a specific pool frame (deterministic, for captures and shared links). It is also
  // a deep link, so it skips the title screen, but it must bypass the "deep link → fixed camera"
  // fallback below. Every other deep link keeps the deterministic camera the harnesses measure.
  const forcedSlot = openParams.get('slot')
  // `restoring` is a FeedbackView only when the player picked "回到上次离开的地方" AND a usable view
  // is stored; a stale/cleared record must fall back to pickSpawn(), not the fixed camera.
  const soloStart = getPlayMode() === 'solo'
  const opening = soloStart ? null : forcedSlot !== null
    ? spawnPool.find(slot => slot.id === forcedSlot) ?? spawnPool[0]
    : isDeepLink(openParams) ? null : consumeRestore() ? readLastView(safeStore) ?? pickSpawn() : pickSpawn()
  const hasDowntown = left<=-2304 && top<=-2560 && left+width>=1280 && top+depth>=3328
  const framing = hasDowntown ? [-2304,-2560,3584,5888] : bounds.extent
  const [viewX,viewZ,viewWidth,viewDepth] = framing
  let walker:Awaited<ReturnType<typeof import('./walk').walk>>|undefined, switching=false
  let drinks:Awaited<ReturnType<typeof import('./drinks').mountDrinksShop>>|undefined
  let trafficDuty:TrafficDutyController|undefined
  let cinema=false
  let walkModPromise:Promise<typeof import('./walk')>|undefined
  const prefetchWalk = ()=>{
    walkModPromise ??= loadPageChunk(() => import('./walk'))
      .then(mod=>{
        const checked=assertModuleExports<typeof import('./walk')>(mod,'./walk',['preloadWalk','walk'])
        void checked.preloadWalk()
        return checked
      })
      .catch(error=>{walkModPromise=undefined;void recoverFromChunkError(error,{force:isChunkLoadError(error)});throw error})
    return walkModPromise
  }
  if(soloStart||params.get('mode')==='walk'||params.has('spawn')){void preloadQuietly('prefetchWalk',prefetchWalk);void preloadQuietly('warmArrival',warmArrival)}
  const controls = flight(camera,renderer.domElement,bounds.extent,()=>getPlayMode()==='tour'&&!paused&&!walker?.active&&!switching&&!cinema)
  // Apply the opening pose here, after flight() has set rotation.order='YXZ'. lookAt()/rotation.set()
  // before that line would be recomputed in the wrong Euler order and leave a permanent roll.
  let playBounds: Pick<Manifest,'bbox'|'region'> = bounds
  function clampOpening() {
    const point=nearestPlayable(playBounds,camera.position.x,camera.position.z)
    camera.position.x=point.x
    camera.position.z=point.z
  }
  function restoreOpening(view:FeedbackView) {
    applyLastView(camera,view)
    clampOpening()
  }
  if(opening) {
    if('eye' in opening) { camera.position.set(...opening.eye); camera.lookAt(...opening.look); clampOpening() }
    else restoreOpening(opening)
  } else {
    camera.position.set(viewX+viewWidth*.55,420,viewZ+viewDepth*.62)
    camera.lookAt(viewX+viewWidth*.47,150,viewZ+viewDepth*.45)
  }
  const dprQuery = params.get('dpr')
  const forcedDprParam = dprQuery && dprQuery !== 'auto' ? parseFloat(dprQuery) : NaN
  const forcedDpr = Number.isFinite(forcedDprParam) && forcedDprParam > 0
    ? Math.min(Math.max(forcedDprParam, 0.5), 2)
    : null
  const adaptiveDprEnabled = forcedDpr === null && (dprQuery === 'auto' || !params.has('verify'))
  const mobilePerfProfile = isStrictMobileDevice()
  const isMobileLowNoMirror = () => mobilePerfProfile && gfx.quality === 'low'
  let webglDprPenalty = readWebGLDprPenalty(typeof sessionStorage !== 'undefined' ? sessionStorage : null)
  function dprBounds() {
    const native = Math.max(0.5, devicePixelRatio || 1)
    if (forcedDpr !== null) return {min: forcedDpr, max: forcedDpr}
    const baseMax = Math.min(native, mobilePerfProfile ? 1.1 : touchUi() ? 1.25 : 1.5)
    const max = Math.max(0.5, baseMax - webglDprPenalty)
    return {min: Math.min(0.75, max), max}
  }
  let currentDpr = initialAdaptiveDpr(dprBounds(), mobilePerfProfile)
  const dprController = new AdaptiveDprController({mobile: mobilePerfProfile})
  function applyDpr(next: number) {
    const rounded = Math.round(next * 20) / 20
    if (Math.abs(rounded - currentDpr) < 0.01) return
    currentDpr = rounded
    renderer.setPixelRatio(currentDpr)
  }
  readQuality = () => gfx.quality
  readDpr = () => currentDpr
  downgradeForContextLoss = () => {
    let changed = false
    const nextPenalty = Math.max(
      webglDprPenalty,
      readWebGLDprPenalty(typeof sessionStorage !== 'undefined' ? sessionStorage : null),
      0.25,
    )
    if (nextPenalty > webglDprPenalty) {
      webglDprPenalty = nextPenalty
      changed = true
    }
    if (gfx.quality === 'high') { gfx.select('mid'); changed = true }
    else if (gfx.quality === 'mid') { gfx.select('low'); changed = true }
    if (forcedDpr === null) {
      const {min, max} = dprBounds()
      const lowered = Math.min(max, Math.max(min, Math.round((currentDpr - 0.25) * 20) / 20))
      if (lowered < currentDpr - 0.01) {
        applyDpr(lowered)
        dprController.noteExternalChange(performance.now())
        changed = true
      }
    }
    return changed
  }
  const viewportSize=new THREE.Vector2()
  let cachedViewW = Math.max(1, innerWidth), cachedViewH = Math.max(1, innerHeight)
  function resize() {
    cachedViewW = Math.max(1, innerWidth)
    cachedViewH = Math.max(1, innerHeight)
    const {min, max} = dprBounds()
    currentDpr = Math.min(max, Math.max(min, currentDpr))
    renderer.setPixelRatio(currentDpr); renderer.setSize(cachedViewW,cachedViewH)
    camera.aspect=cachedViewW/cachedViewH; camera.updateProjectionMatrix()
  }
  onResizeReady=resize
  // IDOK-480: iOS Safari can resume or rotate with a stale innerWidth/innerHeight on the resize
  // event (or none at all), leaving a portrait canvas in a landscape page. Re-check every frame.
  const viewport=createViewportSync({
    size:()=>({width:innerWidth,height:innerHeight,zoom:window.visualViewport?.scale??1}),
    applied:()=>renderer.getSize(viewportSize),resize
  })
  resize(); window.addEventListener('resize',resize)
  const clock = skyClock(params, () => (walker?.active ? {x: walker.position.x, z: walker.position.z} : null))
  // IDOK-502: start the全服 clock calibration early so the opening frame is already on world time.
  installWorldClock(params)
  if(!soloStart)setPreset(camera,params.get('cam')??params.get('spawn'),bounds.bbox)
  const flightAhead=new THREE.Vector3()
  const stats = {firstMs:0,readyMs:0,openingRingMs:0,firstWorldBytes:0,ms:0,calls:0,shadowCasters:0,frame:0,loaded:0,pending:0,visited:0,failures:0,
    geometries:0,textures:0,dpr:currentDpr}
  function markFirstFrame(){
    traceMark('firstFrame')
    void import('./look/post')
      .then(module=>{post=assertModuleExports<typeof import('./look/post')>(module,'./look/post',['mainPass']).mainPass(renderer,scene,camera,light,gfx)})
      .catch(error=>{console.warn('Graphics effects unavailable',error);void recoverFromChunkError(error,{force:isChunkLoadError(error)})})
    first=performance.now()
    stats.firstMs=first
    measureFirstWorldBytes(first,total=>{stats.firstWorldBytes=total})
  }
  // IDOK-495: #boot lifts only once the landing is done, the scene loop runs and has drawn a frame — never early.
  let openingStream:Stream|undefined
  let stopLandmarkWatch=()=>{}
  entrySignal?.addEventListener('abort',()=>stopLandmarkWatch(),{once:true})
  function tryMarkPlayable(now=performance.now()){
    if(playable || !first || paused || switching || !bootClosed)return
    const activeStream=openingStream
    if(!activeStream)return
    if(deferred.length && bootClosedAt>0 && now-bootClosedAt>=8000){
      for(const run of deferred.splice(0))run()
    }
    if(activeStream.loaded.size>0){
      const onGround=Boolean(walker?.active)
      const p=onGround?walker!.position:camera.position
      const supportsReady=!onGround||supportsNear(p.x,p.z).every(entry=>activeStream.landmarks.has(entry)||activeStream.collisionLandmarks.has(entry))
      const settled=(activeStream.isInnerReady(p,false)&&supportsReady)||(bootClosedAt>0&&now-bootClosedAt>=8000)
      if(settled){
        playable=true;phaseStep('playable')
        for(const run of deferred.splice(0))run()
        warmWorldPrecache()
        if(!arrivalPromise)window.setTimeout(()=>void warmArrival(),2000)
      }
    }
  }
  let finishing:Promise<void>|undefined
  function finishLoading(){
    return finishing??=(async()=>{
      if(walker?.active||soloStart||creatorSpawn){
        phaseProgress('playable',.9,1,'')
        await warmArrival()
      }
      stopLandmarkWatch()
      bootView=undefined
      bootClosed=true
      bootClosedAt=performance.now()
      tryMarkPlayable(bootClosedAt)
      await loader.finish()
      stats.readyMs=performance.now()
    })()
  }
  // Resolves after the next animate() frame; the timeout keeps a lost GL context from holding the boot forever.
  const nextFrame=(timeout=1200)=>new Promise<void>(resolve=>{
    const timer=window.setTimeout(resolve,timeout)
    frameWaiters.push(()=>{clearTimeout(timer);resolve()})
  })
  function advanceWeather(elapsed:number){
    clock.tick(elapsed/1000); evaluate(clock.hour,clock.weather,1-Math.exp(-elapsed/clock.blendMs))
  }
  function presentAtmosphere(now:number,elapsed:number){
    atmo.uTime.value = now/1000
    light.position.copy(light.target.position).addScaledVector(env.sunDir,240); light.color.copy(env.sunColor); light.intensity = env.sunPower
    hemi.color.copy(env.hemiSky); hemi.groundColor.copy(env.hemiGround); hemi.intensity = env.hemiPower
    renderer.toneMappingExposure = env.exposure; windowLight.value = env.night
    if (clouds3d.visible) {
      clouds3d.update(elapsed/1000)
      clouds3d.follow(camera)
      dome.update(0.28) // 让位给 3D 云团，只保留淡淡的一层高空薄云
    } else dome.update()
    drops.update()
  }

  async function presentOpening(){
    // Draw the real terrain with the active flight camera. The second
    // animation callback marks the first presented frame on both paths.
    await new Promise<void>(resolve=>{
      let rendered=false
      glGuard.setLoop(now=>{
        if(glGuard.lost||isRendererContextLost(renderer))return
        viewport.sync()
        if(rendered && !first){
          markFirstFrame()
          document.querySelector('output')!.value='正在载入街区…'
          resolve()
        }
        const elapsed=previous?now-previous:0
        previous=now
        controls(elapsed/1000)
        advanceWeather(elapsed);presentAtmosphere(now,elapsed)
        openingStream?.updateBatches(camera.position)
        renderer.info.reset()
        try{
          drawMain()
          confirmRestoredFrame()
          rendered=true
        }catch(error){
          if(glGuard.lost||isRendererContextLost(renderer)){
            try{renderer.setRenderTarget(null)}catch{/**/}
            return
          }
          throw error
        }
      })
    })
  }
  if(terrain){scene.add(terrain.mesh);await presentOpening()}
  // IDOK-495: the opening loop keeps drawing (under #boot) until the first ring and the scenery are both in. Any failure
  // on the way stops it and frees the opening terrain, as the old loadFullScene().finally() did.
  let openingLive=true
  const endOpening=()=>{if(!openingLive)return;openingLive=false;glGuard.setLoop(null);terrain?.dispose()}
  const guarded=<T,>(work:Promise<T>)=>work.catch((error:unknown)=>{stopLandmarkWatch();endOpening();throw error})
  const checkpoint=()=>{if(entrySignal?.aborted){stopLandmarkWatch();endOpening();entrySignal.throwIfAborted()}}
  // 地标 stage: overview + peaks are its first 60 %, the collision landmarks around the opening focus the rest.
  let sceneryDone=0, nearNeed=-1, nearDone=0, landmarkReport=''
  function reportLandmarks(){
    const near=nearNeed<0?0:nearNeed?Math.min(1,nearDone/nearNeed):1
    const detail=sceneryDone<2?`山水 ${sceneryDone} / 2`:nearNeed>0?`地标 ${nearDone} / ${nearNeed}`:nearNeed===0?'近处无待载地标':''
    const value=.6*sceneryDone/2+.4*near, key=`${value}|${detail}`
    if(key!==landmarkReport){landmarkReport=key;phaseProgress('landmark',value,1,detail)}
    if(sceneryDone===2&&nearNeed>=0&&nearDone>=nearNeed)phaseStep('landmarkReady')
  }
  function loadScenery(world:Manifest){
    const overview=startOverview(world), mountains=startPeaks(world.peaks)
    const report=<T,>(result:T)=>{sceneryDone++;reportLandmarks();return result}
    return Promise.all([overview.finish.then(report),mountains.finish.then(report)]).then(([base,peaks])=>({base,peaks}))
  }
  function ringProgress(done:number,total:number){phaseProgress('chunk',total?done:1,total||1,`街区 ${done} / ${total}`)}
  const [manifest]=await guarded(Promise.all([
    previousWorld?Promise.resolve(previousWorld):readManifest(),
    preloadCityUpgradeIndex(),
  ]))
  playBounds=manifest
  if(params.has('worldDraft'))showDraftMarks(scene,(manifest as {marks?:Parameters<typeof showDraftMarks>[1]}).marks)
  clampOpening()
  checkpoint()
  reportLandmarks()
  const walkStart=!soloStart&&!creatorSpawn&&!params.get('view')&&(params.get('mode')==='walk'||params.has('spawn'))
  // Where the boot is about to put the player — the same choice spawnCreatedCharacter / landSolo(true) / toggle(true) make.
  function plannedLanding():{x:number;z:number}|null{
    const fresh=!isDeepLink(openParams)
    if(creatorSpawn)return fresh&&arrivalFlowOn?airportArrival:walkConfig.gate
    if(soloStart){
      const raw=fresh&&!mpEnabled()?readMpSpot(safeStore,Date.now(),SOLO_SPOT_KEY):null
      if(raw)return sanitizeResumeSpot(raw).spot
      return fresh||mpEnabled()?plazaSpawn:walkConfig.gate
    }
    if(!walkStart)return null
    const name=params.get('spawn'), preset=name&&Object.hasOwn(presets,name)?presets[name]:null
    return preset?preset.walk??null:walkConfig.gate
  }
  // Stream the first ring where the player will stand, not around the suburb camera pose: the landing then finds its
  // tiles in place and nothing is fetched twice. The camera pose itself is untouched (tour framing, title dive).
  const landing=plannedLanding()
  const openingFocus=landing?new THREE.Vector3(landing.x,camera.position.y,landing.z):camera.position
  // With the opening terrain on screen, overview + peaks download alongside the ring. Without it the overview is the
  // ground everything stands on: it comes first, and the first frame is drawn before the first .glc request.
  const scenery=loadScenery(manifest);void scenery.catch(()=>{})
  if(!terrain){const early=await guarded(scenery);scene.add(early.base.mesh,early.peaks);checkpoint()}
  const stream=new Stream(scene,manifest,terrain??(await scenery).base,rangeStore,camera)
  openingStream=stream
  stream.holdBackground=weakHold
  const heli=helicopter(scene,camera,()=>walker,params.has('verify'))
  const carpool=createCarpool({scene,camera,walker:()=>walker})
  const cityBus=createCityBusSystem({
    scene,camera,walker:()=>walker,
    sampleGround:(x,z,hintY)=>walker?.carSupportAt(x,z,hintY)?.y??walker?.supportAt(x,z,hintY)?.y??stream.groundAt(x,z),
    // IDOK-984: route heights baked ~2 m under a bridge deck sank the bus into it; busSupportAt reaches up to the deck.
    sampleWheelGround:(x,z,hintY)=>walker?.busSupportAt(x,z,hintY)?.y??walker?.carSupportAt(x,z,hintY)?.y??walker?.supportAt(x,z,hintY)?.y??stream.groundAt(x,z),
    surfaceAt:(x,z)=>stream.surfaceAt(x,z),
    walkTo:(x,z,yaw,reason,name)=>walkTo(x,z,yaw,reason,name),
    verify:params.has('verify'),
  })
  // IDOK-903 新手引导：柜台领 Guilin Pass → 门口 → 龟龟打车首单免费（逻辑在 onboarding/，这里只接线）
  const newcomer=mountNewcomer({get hall(){return aptHall},taxiPhase:()=>taxiRide.phase,hail:()=>window.dispatchEvent(new CustomEvent('taxi:hail')),
    onFoot:()=>!!walker?.active&&walker.vehicle==='foot'&&!aptHall.isIndoor()&&!heli.active&&!cityBus.active&&!taxiRide.active})
  const taxiRide=createTaxiRide({
    scene,camera,walker:()=>walker,newcomer:newcomer.taxi,
    map:()=>tour?.taxiMap,
    ground:(x,z,hintY=153)=>walker?.carSupportAt(x,z,hintY)?.y??walker?.supportAt(x,z,hintY)?.y??stream.groundAt(x,z)??hintY,
    surfaceAt:(x,z)=>stream.surfaceAt(x,z),
    travel:(x,z,yaw,name,cover)=>walkTo(x,z,yaw,'taxi',name,undefined,undefined,cover),
    blocked:()=>switching||paused||!!host.cinema||heli.active||cityBus.active||xxg.isIndoor()||szj.isIndoor()||aptHall.isIndoor(),
    night:()=>env.night,
  })
  if(!terrain){await guarded(presentOpening());checkpoint()}
  const output = document.querySelector('output')!
  let cullLandmarks:ReturnType<typeof import('./landmarks').landmarkCulling>|undefined
  let landmarksPromise:Promise<void>|undefined
  function ensureLandmarks(){
    if(!manifest.landmarks?.length) return Promise.resolve()
    landmarksPromise ??= loadPageChunk(() => import('./landmarks')).then(module=>{
      const checked=assertModuleExports<typeof import('./landmarks')>(module,'./landmarks',['landmarkCulling','landmarkStream'])
      cullLandmarks=checked.landmarkCulling(stream)
      stream.updateLandmarks=checked.landmarkStream(scene,renderer,manifest.landmarks!,stream.landmarks,{
        collisionLandmarks:stream.collisionLandmarks,
        camera,
        onMount:group=>cullLandmarks?.warm(group),
        getMetrics:()=>stream.metrics,
        isInnerBusy:()=>stream.isInnerBusy(),
        deferFar:weakHold,
        onPendingChange:()=>stream.onPendingChange?.(),
      })
    }).catch(error=>{landmarksPromise=undefined;console.warn('Landmarks unavailable',error);void recoverFromChunkError(error)})
    return landmarksPromise
  }
  // Collision landmarks a walker landing at (x, z) stands on or against (walk/ waits for these before it lets go).
  function supportsNear(x:number,z:number){
    return (manifest.landmarks??[]).filter(entry=>{
      if(entry.collision==='none') return false
      const [cx,,cz,r]=entry.sphere, a=entry.rotation*Math.PI/180
      const ex=entry.position[0]+cx*Math.cos(a)+cz*Math.sin(a)
      const ez=entry.position[2]-cx*Math.sin(a)+cz*Math.cos(a)
      return Math.hypot(ex-x,ez-z)<=r+walkConfig.search
    })
  }
  // 地标 watch (IDOK-495): on ground landings (solo/mp/creator/walk), preload ONLY the landing's collision support GLBs
  // (never the whole 580 m landmark radius before frame 1, which starves bandwidth & stalls SwiftShader). On aerial tour
  // entry there is no ground support to block on — overview + peaks complete the stage and detailed GLBs stream after frame 2.
  let landmarkFocus:{x:number;z:number}|null=landing
  const primeEye=new THREE.Vector3()
  let landmarkWatchTimer=0, landmarkWatchSince=0
  let primedFocus:{x:number;z:number}|null=null
  stopLandmarkWatch=()=>{
    if(landmarkWatchTimer){
      clearInterval(landmarkWatchTimer)
      landmarkWatchTimer=0
    }
  }
  function syncLandmarkWatch(){
    if(bootClosed||entrySignal?.aborted){stopLandmarkWatch();return}
    const focus=landmarkFocus
    if(!focus){
      stopLandmarkWatch()
      nearNeed=0;nearDone=0
      reportLandmarks()
      return
    }
    const supports=supportsNear(focus.x,focus.z)
    if(!supports.length){
      stopLandmarkWatch()
      nearNeed=0;nearDone=0
      reportLandmarks()
      return
    }
    nearNeed=supports.length;nearDone=0
    for(const entry of supports)if(stream.landmarks.has(entry)||stream.collisionLandmarks.has(entry))nearDone++
    if(!frame&&stream.updateLandmarks&&primedFocus!==focus){
      primedFocus=focus
      for(const entry of supports)stream.updateLandmarks(primeEye.set(focus.x,entry.position[1],focus.z),entry)
    }
    reportLandmarks()
    if(nearDone>=nearNeed&&stepReported('landmarkReady')){
      stopLandmarkWatch()
      return
    }
    if(!stream.updateLandmarks){
      void ensureLandmarks()
        .then(()=>{if(!bootClosed&&!entrySignal?.aborted)syncLandmarkWatch()})
        .catch(error=>{stopLandmarkWatch();nearNeed=0;reportLandmarks();console.warn('Landmark watch unavailable',error)})
    }
    if(!landmarkWatchTimer){
      landmarkWatchSince=performance.now()
      landmarkWatchTimer=window.setInterval(()=>{
        if(bootClosed||entrySignal?.aborted||performance.now()-landmarkWatchSince>60000){
          stopLandmarkWatch()
          return
        }
        syncLandmarkWatch()
      },120)
    }
  }
  syncLandmarkWatch()
  traceMark('ring')
  await guarded(stream.loadOpeningRing(openingFocus,ringProgress))
  traceMark('scenery')
  stats.openingRingMs=performance.now()
  checkpoint()
  const {base,peaks}=await guarded(scenery)
  endOpening()
  if(terrain){scene.add(base.mesh,peaks);stream.setTerrainLayer(base)}
  let grassTick:ReturnType<typeof lawnGrass>|undefined
  checkpoint()
  stream.onPendingChange=streamIndicator(()=>stream.pending.size+(stream.updateLandmarks?.pendingCount()??0))
  function primeLanding(x:number, z:number,signal:AbortSignal){
    stream.prioritize(x,z)
    const target=new THREE.Vector3(x,0,z)
    stream.tick(target)
    // A landing the boot did not plan for (resume rescued, fallback gate, preset without a walk spot): re-aim the watch.
    if(!bootClosed&&(landmarkFocus?.x!==x||landmarkFocus?.z!==z)){
      landmarkFocus={x,z}
      syncLandmarkWatch()
    }
    if(!manifest.landmarks?.length) return
    const supports=supportsNear(x,z)
    void ensureLandmarks().then(()=>{
      if(signal.aborted)return
      for(const entry of supports){
        target.y=entry.position[1]
        stream.updateLandmarks?.(target,entry)
      }
      stream.updateLandmarks?.(target)
    })
  }
  type Walker=Awaited<ReturnType<typeof import('./walk').walk>>
  let loadingWalker:Promise<Walker>|undefined
  function loadWalker():Promise<Walker>{return loadingWalker??=prefetchWalk().then(module=>module.walk(scene,camera,renderer.domElement,manifest,stream,peaks,params.has('verify'))).then(player=>{walker=player;player.setDrinksBridge?.(drinks?{getCandidate:()=>drinks!.getInteractCandidate(),interact:()=>drinks!.interact()}:null);player.setTrafficDuty?.(trafficDuty??null);return player}).catch(error=>{loadingWalker=undefined;throw error})}
  let checkedCards=false
  let landingQueue=Promise.resolve()
  let surfaceTransitCount=0
  let exitIndoorForSurface: () => { x: number; z: number; yaw: number } | null = () => null
  function walkTo(x:number,z:number,yaw:number,reason:string,name?:string,request?:AbortSignal,targetY?:number,own?:{view:Veil;signal:AbortSignal}){
    if(heli.active){breadcrumb('walkToRefused',{reason,by:'helicopter'});showToast('直升机飞行中无法传送');return Promise.resolve(false)}
    if(cityBus.active){breadcrumb('walkToRefused',{reason,by:'bus'});showToast('乘公交中无法传送，请先到站下车');return Promise.resolve(false)}
    if(taxiRide.active&&!own){breadcrumb('walkToRefused',{reason,by:'taxi'});showToast('坐车中无法传送，请先下车');return Promise.resolve(false)}
    if(carpool.active){breadcrumb('walkToRefused',{reason,by:'carpool'});showToast('搭车中无法传送，请先下车');return Promise.resolve(false)}
    surfaceTransitCount++
    const parent=titleTransition
    const result=landingQueue.then(()=>request?.aborted?false:land(x,z,yaw,reason,name,parent,request,targetY,own))
      .finally(()=>{surfaceTransitCount=Math.max(0,surfaceTransitCount-1)})
    landingQueue=result.then(()=>{},()=>{})
    return result
  }
  async function land(x:number,z:number,yaw:number,reason:string,name:string|undefined,transition:typeof titleTransition,request?:AbortSignal,targetY?:number,own?:{view:Veil;signal:AbortSignal}){
    switching=true
    exitIndoorForSurface()
    const start=performance.now()
    let completed=false
    const controller=new AbortController(),signal=AbortSignal.any([controller.signal,...(transition?[transition.signal]:[]),...(request?[request]:[]),...(own?[own.signal]:[])])
    let stage='stream'
    const deadline=window.setTimeout(()=>controller.abort(new Error(`Landing timed out (${reason}, ${x},${z}, ${stage})`)),90000)
    const interrupted=new Promise<never>((_,reject)=>signal.addEventListener('abort',()=>reject(signal.reason),{once:true}))
    void interrupted.catch(()=>{})
    const parent=transition?.view??bootView
    const cover=parent??own?.view??veil(reason==='flight'||reason.startsWith('solo')?'正在落地':reason==='creator'?'正在进入桂林':`正在前往${name?' '+name:'目的地'}`,{onCancel:titleTransition?.cancel??(()=>controller.abort(createExpectedAbort('land-cancel'))),destination:name})
    try{
      signal.throwIfAborted();traceMark('land');primeLanding(x,z,signal)
      const player=await Promise.race([loadWalker(),interrupted])
      // Travel: let the haze close fully before the camera jumps, so the cut is never seen.
      if(name&&!parent&&!own&&!matchMedia('(prefers-reduced-motion: reduce)').matches)await new Promise(resolve=>setTimeout(resolve,450))
      if(signal.aborted)return false
      // Walker setup and the landing are both long; do not let them run as one task (IDOK-781).
      await Promise.race([nextTask(),interrupted])
      cover.progress(.3,'步行模块已就绪');traceMark('landEnter')
      const desiredY=typeof targetY==='number'&&Number.isFinite(targetY)
        ? targetY
        : (reason==='traffic-duty'||reason==='traffic-duty:bridge'||name==='解放桥')&&isOnJiefangBridgeDeck({x,z})
          ? jiefangDeckWorldY(x,z)
          : undefined
      completed=await enterLanding(reason,x,z,()=>{signal.throwIfAborted();return player.enter(x,z,yaw,reason,false,signal,cover.progress,desiredY)})
      if(!completed)return false
      // IDOK-634: 落地到地面后再兜底清一次室内态与视角混合，杜绝 450ms 转场期间任何室内残留。
      exitIndoorForSurface()
      player.setViewBlend(null)
      const activeDutyZoneId=trafficDuty?.getSnapshot().phase==='active'?trafficDuty.getSnapshot().zoneId:null
      const stillInDuty=
        activeDutyZoneId==='shizijie'
          ? resolveDutyZone({x,y:desiredY??151.45,z})?.id==='shizijie'
          : activeDutyZoneId==='jiefang'
            ? isOnJiefangBridgeDeck({x,z})
            : true
      if(activeDutyZoneId&&!stillInDuty){
        trafficDuty!.abandonDuty()
      }
      if(completed&&request){stream.tick(player.position);stream.updateLandmarks?.(player.position);cover.progress(1);return true}
      signal.throwIfAborted()
      if(completed){
        stage='landing content';traceMark('landContent')
        await Promise.race([prepareLandingContent?.(),interrupted]);clearTimeout(deadline)
        stream.tick(player.position)
        stream.updateLandmarks?.(player.position)
      }
      if(completed&&shouldWarmLanding(reason,touchUi(),renderer.extensions.has('KHR_parallel_shader_compile'))){
        const budget=landingWarmBudget(start);traceMark('landWarm')
        const skipped=new Promise<void>(resolve=>budget.signal.aborted?resolve():budget.signal.addEventListener('abort',()=>resolve(),{once:true}))
        try{
          if(!walkProgramsReady&&!budget.signal.aborted){
            const bike=vehicleModel('bike',1),parked=new THREE.InstancedMesh(bike.geometry,bike.material,1)
            parked.setColorAt(0,new THREE.Color(0xffffff))
            const variants=new THREE.Group(),mapped=new THREE.MeshStandardMaterial({map:new THREE.Texture(),flatShading:true})
            variants.add(parked,new THREE.Mesh(bike.geometry,mapped))
            try{await Promise.race([warmPrograms(variants,budget),skipped,interrupted])}finally{parked.dispose();mapped.dispose()}
          }
          signal.throwIfAborted()
          await Promise.race([warmPrograms(scene,budget),skipped,interrupted]);signal.throwIfAborted()
          walkProgramsReady=true
        }finally{budget.dispose()}
      }
      if(completed){
        const desiredY=typeof targetY==='number'&&Number.isFinite(targetY)
          ? targetY
          : (reason==='traffic-duty'||name==='解放桥')&&isOnJiefangBridgeDeck({x,z})
            ? jiefangDeckWorldY(x,z)
            : undefined
        if(desiredY!==undefined){
          const curFootY=player.position.y-walkConfig.height/2
          const curPlanarErr=Math.hypot(player.position.x-x,player.position.z-z)
          if(Math.abs(curFootY-desiredY)>0.5||curPlanarErr>0.8){
            const sampledY=player.carSupportAt(x,z,desiredY)?.y
            const deckY=resolveDutyTeleportDeckY(sampledY,desiredY)
            player.clampPosition({x,y:deckY+0.055,z})
            player.face(yaw,0.08)
            trafficDuty?.step(0)
          }
        }
        cover.progress(1)
        if(!checkedCards){checkedCards=true; void import('./ui/update-cards').then(module=>assertModuleExports<typeof import('./ui/update-cards')>(module,'./ui/update-cards',['startCards']).startCards(params.has('verify'))).catch(()=>{})}
      }
      return completed
    }catch(error){
      completed=false
      if(isAbortError(error)||(signal.aborted&&isAbortError(signal.reason)))return false
      if(isChunkLoadError(error)){
        void recoverFromChunkError(error,{force:true})
        if(reason.startsWith('solo'))throw error
        return false
      }
      throw error
    }
    finally{clearTimeout(deadline);controller.abort(createExpectedAbort('land-done'));operation('teleport',start,completed);switching=false;showMode();if(!parent)await cover.done()}
  }
  async function landSolo(initial:boolean) {
    if(walker?.active)return
    const gate = walkConfig.gate
    const fresh = initial && !isDeepLink(openParams)
    // IDOK-566 / IDOK-634: 恢复上次位置前先清洗脏坐标（如卡在小香港/十字街楼梯井或门口），
    // 自动移回入口外安全开阔地面并覆盖本地与服务端存档，彻底消除重进软锁。
    const rawResume = !mpEnabled()&&(!initial||fresh)?readMpSpot(safeStore,Date.now(),SOLO_SPOT_KEY):null
    if(rawResume){
      const {spot:resume, relocated} = sanitizeResumeSpot(rawResume)
      if(relocated){
        saveMpSpot(resume,safeStore,Date.now(),SOLO_SPOT_KEY)
        pushSpot('solo',true)
      }
      if(await walkTo(resume.x,resume.z,resume.yaw,'solo-resume')){
        const p=walker?.position
        const unsafeLanding=!!walker?.active&&!!p&&(
          isUnsafeStairwellSpot(p.x,p.z)
          || (walker.isSafeToPersistSpot ? !walker.isSafeToPersistSpot({requireGrounded:false}) : false)
        )
        if(unsafeLanding){
          const rescue=walker!.findUnstuck()??plazaSpawn
          const rescueYaw='yaw' in rescue?rescue.yaw:walker!.yaw
          if(await walkTo(rescue.x,rescue.z,rescueYaw,'solo-rescue')){
            saveMpSpot({x:walker!.position.x,z:walker!.position.z,yaw:walker!.yaw},safeStore,Date.now(),SOLO_SPOT_KEY)
            pushSpot('solo',true)
            showToast('检测到上次停留位置异常，已自动移回附近安全地面',3200)
            return
          }
          clearMpSpot(safeStore,SOLO_SPOT_KEY)
        }else{
          if(relocated){
            if(walker?.active){
              saveMpSpot({x:walker.position.x,z:walker.position.z,yaw:walker.yaw},safeStore,Date.now(),SOLO_SPOT_KEY)
              pushSpot('solo',true)
            }
            showToast('检测到上次停在地下入口附近，已自动移回地面安全位置',3200)
          }
          return
        }
      }else{
        clearMpSpot(safeStore,SOLO_SPOT_KEY)
      }
    }
    titleTransition?.signal.throwIfAborted()
    // IDOK-501 存档点：没有可恢复的上次位置时，优先落「活跃存档点」。
    // 这里的条件不能带 `fresh`——正常打开页面走 landSolo(true)，fresh 恒为 true，
    // 带上它等于存档点分支永远不进入（评审意见 2）。只在确实没有 resume 位时生效。
    const activeCheckpoint = !rawResume && !mpEnabled()
      ? checkpointById.get(loadLocalSave().save.checkpoints.activeId ?? '')
      : undefined
    if (activeCheckpoint) {
      const yaw = activeCheckpoint.yaw ?? gate.yaw
      if (await walkTo(activeCheckpoint.x, activeCheckpoint.z, yaw, 'solo-checkpoint', `存档点 · ${activeCheckpoint.name}`)) return
      titleTransition?.signal.throwIfAborted()
    }
    const primary = !initial||fresh||mpEnabled() ? plazaSpawn : gate
    // IDOK-792 A3：main 把候选点循环收进了 lib/solo-landing.ts，这里就地记下失败的那几次，
    // 让「全失败」时仍能看出是哪个落点、什么原因。
    const landingFailures: {spot:string; reason:string}[] = []
    if(await trySoloLandings(primary,plazaSpawn,gate,async (cand,reason)=>{
      titleTransition?.signal.throwIfAborted()
      const ok=await walkTo(cand.x,cand.z,cand.yaw,reason)
      // IDOK-792 A3：main 把候选点循环收进了 lib/solo-landing.ts，这里就地记下失败的那几次，
      // 让「全失败」时仍能看出是哪个落点、什么原因。
      if(!ok)landingFailures.push({spot:reason,reason:walker?.lastEnterFailure?.()??''})
      return ok
    }))return
    titleTransition?.signal.throwIfAborted()
    const cause=walker?.lastEnterFailure?.()
    if(cause==='collision-load-timeout')throw Error('附近街区或建筑加载超时，请检查网络后重试')
    // 审查结论（IDOK-794）：这里不做 findUnstuck() 兜底 —— 它要求 walker.active，而候选点全失败时
    // 基本都还没 active，调用恒返回 null，只是把 throw 往后拖；真正的第 4 候选点另行设计。
    breadcrumb('soloSpawnExhausted',{candidates:landingFailures.map(f=>f.spot),reasons:landingFailures.map(f=>f.reason).join(','),cause:cause??''})
    throw Error('安全落点的街区不可用，请刷新重试')
  }
  function takeFlight() {
    if(getPlayMode()==='solo'||heli.active||cityBus.active||taxiRide.active||carpool.active)return {ok:false,code:'FLIGHT_DISABLED_IN_SOLO'} as const
    exitIndoorForSurface()
    walker?.leave()
    showMode()
    return {ok:true} as const
  }
  async function toggle(initial=false){
    if(getPlayMode()==='solo'||cityBus.active||taxiRide.active||carpool.active)return
    if(switching)return
    const start=performance.now()
    if(walker?.active){exitIndoorForSurface();walker.leave();operation('switch',start);return}
    try{
      const name=params.get('spawn'),preset=initial&&name&&Object.hasOwn(presets,name)?presets[name]:null
      const original=camera.clone();if(preset)setPreset(original,name,manifest.bbox)
      const gate=walkConfig.gate,point=preset?.walk??(initial&&!preset?gate:{x:original.position.x,z:original.position.z,yaw:original.rotation.y})
      if(!await walkTo(point.x,point.z,point.yaw,initial?name??'default':'flight')&&initial){
        await walkTo(gate.x,gate.z,gate.yaw,'fallback')
      }
    }finally{operation('switch',start)}
  }
  window.addEventListener('keydown',event=>{
    if(isGlobalHotkeyBlocked(event.target))return
    if(event.code==='KeyV'&&!event.repeat)void toggle().then(showMode)
  })
  const touch=touchUi(),hint=document.querySelector<HTMLElement>('.hint')!,toast=document.querySelector<HTMLElement>('.toast')
  const modeButton=document.createElement('button');modeButton.className='btn-mode'
  modeButton.addEventListener('pointerenter',()=>void preloadQuietly('prefetchWalk',prefetchWalk))
  modeButton.addEventListener('touchstart',()=>void preloadQuietly('prefetchWalk',prefetchWalk),{passive:true})
  function showMode(){const walking=!!walker?.active
    if(!walking&&getPlayMode()==='solo')delete document.body.dataset.mode
    else document.body.dataset.mode=walking?'walk':'fly'
    modeButton.hidden=modeButton.disabled=getPlayMode()==='solo'
    modeButton.textContent=walking?'起飞':'落地步行';modeButton.setAttribute('aria-label',walking?'切换到飞行':'切换到步行')
    const ride=document.body.dataset.ride
    if(walking&&document.body.hasAttribute('data-aboard')&&ride==='car'){
      hint.textContent='WASD 驾驶 · Space 手刹漂移 · 1-3/Q·E 切模式 · L 车灯 · F 下车 · C 视距 · V 起飞'
    }else if(walking&&document.body.hasAttribute('data-aboard')&&ride==='bike'){
      hint.textContent='WASD 骑 · 0/P 驻车 · 1-4/Q·E 挡 · Space 翘头/起 · Shift 压弯 · K 撑 · L 灯 · Z/X/B 转向 · H 喇叭 · U 定速 · G 改 · F 下车 · V 飞'
    }else if(walking&&document.body.hasAttribute('data-aboard')&&ride==='bicycle'){
      hint.textContent='WASD 骑行 · 1-3/Q·E 换挡 · Space 翘头/起身 · Shift 压弯 · K 边撑 · H 铃铛 · F 下车 · V 起飞'
    }else if(walking&&document.body.hasAttribute('data-aboard')&&ride==='boat'){
      hint.textContent='WASD 划船 · F 靠岸下船 · 拖动转视角 · 滚轮远近 · V 起飞'
    }else if(walking&&!document.body.hasAttribute('data-aboard')&&document.body.dataset.tdDutyActive==='1'){
      hint.textContent=`WASD 走 · ${bindingLabel('dutyWhistle')} 吹哨 · ${bindingLabel('dutyFlag')} 短按挥旗拦停 / 长按放行 · ${bindingLabel('dutyTicket')} 开单与1.5m递交 · 空格 跳 · C 视距`
    }else{
      hint.textContent=walking?`WASD 走 · Shift 跑 · X 蹲 · 空格 跳 · ${bindingLabel('emote')} 表情 · C 视距 · 滚轮远近 · V 起飞 · M 地图 · J 景册 · P 拍照`:'WASD 飞 · Q/E 升降 · Shift 加速 · V 落地步行 · M 地图 · J 景册 · P 拍照 · Esc 菜单'
    }
    if(getPlayMode()==='solo')hint.textContent=hint.textContent?.replace(/ · V (起飞|飞)/g,'') ?? ''
  }
  onPrefs(showMode)
  new MutationObserver(()=>showMode()).observe(document.body,{attributes:true,attributeFilter:['data-aboard','data-ride','data-td-duty-active']})
  let toastTimer=0
  // IDOK-495: the boot landing runs under #boot (z-index above .toast); what it says is held and played in order after.
  const bootToasts:[string,number][]=[]
  const flushBootToasts=()=>{let at=0;for(const [text,ms] of bootToasts.splice(0)){window.setTimeout(()=>showToast(text,ms),at);at+=ms}}
  const showToast=(text:string,ms=3200)=>{
    if(!bootClosed){bootToasts.push([text,ms]);return}
    const el=toast??document.querySelector<HTMLElement>('.toast')
    if(!el){console.info('[toast]',text);return}
    el.textContent=text;el.classList.add('show')
    clearTimeout(toastTimer);toastTimer=window.setTimeout(()=>el.classList.remove('show'),ms)
  }
  window.addEventListener('walk:spawn-failed',()=>showToast('这里没有可以落脚的地方，飞近岸边或街道再试'))
  window.addEventListener('walk:toast',event=>{const detail=(event as CustomEvent<{text?:string;message?:string;ms?:number}|string>).detail
    const text=typeof detail==='string'?detail:detail?.text??detail?.message
    if(text)showToast(text,typeof detail==='object'&&detail?.ms?detail.ms:2600)})
  modeButton.onclick=()=>void toggle().then(showMode);document.body.append(modeButton);void touch
  notifyToast=showToast
  if(crash?.crashed&&reducedRange&&!weakRange)showToast('上次页面意外中断，已切到「极速」视野 · 点「视野」可调',4200)
  showMode()
  // IDOK-221: 按键卡 + 玩法指南 + 首次进城的新手引导（测试和分享/反馈链接不自动弹引导，?tour 强制）。
  mountGuide({autoTour:params.has('tour')||!(params.has('verify')||params.has('view')||params.has('debug'))})
  // IDOK-234 复位：卡进墙 / 掉进水里时，传送到最近的路面（附近没有路面时回最近的平地）。左上「复位」按钮 + 可改键（默认 R）。
  // 坐在车 / 船上时复位会把载具留在原地，所以要 3 秒内再按一次确认，免得骑车时误触。
  const unstuckButton=document.createElement('button');unstuckButton.type='button';unstuckButton.className='btn-unstuck'
  unstuckButton.innerHTML='<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M4.6 8.2A6 6 0 1 1 4 11.4"/><path d="M3.2 4.6l1.4 3.6 3.6-1.3"/><circle cx="10" cy="10.2" r="1.6"/></svg><span>复位</span>'
  const unstuckText=unstuckButton.querySelector('span')!
  let unstuckArmedUntil=0,unstuckTimer=0
  const unstuckTitle=()=>{unstuckButton.title=`复位：卡住或掉进水里时回到最近的路面（${bindingLabel('unstuck')}）`;unstuckButton.setAttribute('aria-label',unstuckButton.title)}
  const disarmUnstuck=()=>{unstuckArmedUntil=0;clearTimeout(unstuckTimer);unstuckButton.classList.remove('armed');unstuckText.textContent='复位'}
  async function unstuck(){
    const player=walker
    if(!player?.active||switching)return
    const indoor=xxg.isIndoor()||szj.isIndoor()||aptHall.isIndoor()
    if(!indoor&&document.body.hasAttribute('data-aboard')&&performance.now()>unstuckArmedUntil){
      const what=document.body.dataset.ride==='boat'?'船':'车'
      unstuckArmedUntil=performance.now()+3000;unstuckButton.classList.add('armed');unstuckText.textContent=`再点一次 · 弃${what}复位`
      clearTimeout(unstuckTimer);unstuckTimer=window.setTimeout(disarmUnstuck,3000)
      showToast(`复位会把${what}留在原地，3 秒内再点一次「复位」或按 ${bindingLabel('unstuck')} 确认`,3000);return
    }
    disarmUnstuck()
    surfaceTransitCount++
    try{
      const indoorLanding=exitIndoorForSurface()
      const p=player.position
      const stairwellHazard=!indoorLanding?findStairwellHazard(p.x,p.z,0.85):null
      const preferred=indoorLanding??stairwellHazard?.safeLanding??null
      let landed=false
      if(preferred){
        landed=await walkTo(preferred.x,preferred.z,preferred.yaw,'unstuck','地面安全位置')
      }
      // IDOK-501（二轮审核）：复位只在**存档点足够近**时才回它，且联机模式不走这条分支。
      // 存档点走近就自动记录，几乎所有玩家都有一两个；不限制距离的话，在漓江边落水按复位
      // 可能被甩到 30 km 外的机场。300 m 内才算「就近回存档点」，超出照旧回最近平地。
      // IDOK-1036：复位先回最近的路面（路 / 人行道 / 桥面）；附近没有路面时才考虑存档点，再退回最近平地。
      const spot=!landed?player.findUnstuck():null
      const paved=!!spot&&spot.rule!=='unstuck-ground'
      if(!landed&&spot&&paved)landed=await walkTo(spot.x,spot.z,player.yaw,'unstuck','最近的路面')
      if(!landed&&!preferred&&!mpEnabled()){
        const activeId = loadLocalSave().save.checkpoints.activeId
        const checkpoint = activeId ? checkpointById.get(activeId) : undefined
        const near = !!checkpoint && Math.hypot(checkpoint.x-p.x,checkpoint.z-p.z)<=300
        if(checkpoint&&near){
          landed=await walkTo(checkpoint.x,checkpoint.z,checkpoint.yaw??player.yaw,'unstuck',`存档点 · ${checkpoint.name}`)
          if(landed)showToast(`已回到存档点「${checkpoint.name}」`,3000)
        }
      }
      if(!landed){
        if(spot&&!paved)landed=await walkTo(spot.x,spot.z,player.yaw,'unstuck','最近的平地')
      }
      if(!landed){
        landed=await walkTo(plazaSpawn.x,plazaSpawn.z,plazaSpawn.yaw,'unstuck','中心广场')
      }
      if(!landed){showToast('附近没找到能站稳的地方，打开地图（M）换个地方');return}
      if(getPlayMode()==='solo'&&!mpEnabled()&&walker?.active){
        saveMpSpot({x:walker.position.x,z:walker.position.z,yaw:walker.yaw},safeStore,Date.now(),SOLO_SPOT_KEY)
        pushSpot('solo',true)
      }
    }finally{
      surfaceTransitCount=Math.max(0,surfaceTransitCount-1)
    }
  }
  unstuckButton.onclick=()=>void unstuck()
  unstuckTitle();onPrefs(unstuckTitle)
  ;(document.querySelector('.hud-me')??document.body).append(unstuckButton)
  registerPageUI(unstuckButton,true)
  window.addEventListener('keydown',event=>{
    if(event.repeat||isGlobalHotkeyBlocked(event.target,{ignoreIndoor:true})||!hits(event.code,'unstuck'))return
    if(!walker?.active||document.body.hasAttribute('data-home')||document.body.dataset.photo==='on')return
    event.preventDefault();void unstuck()
  })
  let missionGroundRay: THREE.Raycaster | undefined
  const sampleMissionGroundY = (x: number, z: number): number => {
    const tile = manifest.chunks.find(t => x >= t.x && x < t.x + 256 && z >= t.z && z < t.z + 256)
    const mesh = tile && stream.loaded.get(tile)?.groundMesh
    if (!mesh) return NaN
    missionGroundRay ??= new THREE.Raycaster(undefined, new THREE.Vector3(0,-1,0))
    missionGroundRay.ray.origin.set(x, 3000, z)
    mesh.updateWorldMatrix(true, false)
    return missionGroundRay.intersectObject(mesh, false)[0]?.point.y ?? NaN
  }
  let tour:Awaited<ReturnType<typeof import('./play').play>>|undefined
  let solo: Awaited<ReturnType<typeof import('./game/solo-layer').mountSoloLayer>> | undefined
  async function syncSolo() {
    solo?.dispose()
    solo = undefined
    const services = soloServices()
    if (services) {
      const mounted = await services.mountSoloLayer({
        scene, camera, sampleMissionGroundY, walker: () => walker, tour: () => tour, paused: () => paused,
      })
      if (soloServices() === services) solo = mounted
      else mounted.dispose()
    }
  }
  const tourCamera=camera.clone()
  function saveSolo(exit=false){
    if(mpEnabled()||!walker?.active||switching||heli.active||cityBus.active||taxiRide.active||carpool.active)return
    const indoor=szj.isIndoor()||xxg.isIndoor()||aptHall.isIndoor()
    const pos=walker.position
    if(!shouldPersistSpot({x:pos.x,z:pos.z,isIndoor:indoor}))return
    if(walker.isSafeToPersistSpot&&!walker.isSafeToPersistSpot())return
    saveMpSpot({x:pos.x,z:pos.z,yaw:walker.yaw},safeStore,Date.now(),SOLO_SPOT_KEY)
    pushSpot('solo',exit)
  }
  modeSwitchBlocked=()=>heli.active?'直升机飞行中无法切换模式，请先下机':''
  addEventListener('glol:title-open',()=>{newcomer.abort();cancelCreatorClaim()})
  leaveLocation=(remember=true)=>{
    // IDOK-1075: switching mode ends the newcomer guide and its music.
    newcomer.abort();cancelCreatorClaim()
    if(remember){if(getPlayMode()==='tour')tourCamera.copy(camera);else saveSolo(true)}
    cityBus.abort()
    taxiRide.abort()
    exitIndoorForSurface()
    if(walker?.active)walker.leave()
  }
  enterLocation=async()=>{if(getPlayMode()==='solo')await landSolo(false);else {camera.position.copy(tourCamera.position);camera.quaternion.copy(tourCamera.quaternion);camera.fov=tourCamera.fov;camera.updateProjectionMatrix()}}
  onPlayMode(()=>{
    modeReady=(async()=>{
      await enterLocation()
      await syncSolo()
      showMode()
    })()
  })
  await syncSolo()
  const renderUi = renderRangeControl({
    gfx,
    initial:rangeStore.getConfig(),
    onPreview:(next:RenderRangeConfig)=>{stream.setRenderRange(next,{persist:false,source:next.source})},
    onCommit:(next:RenderRangeConfig)=>{stream.setRenderRange(next.radius,{persist:true});return rangeStore.getConfig()},
    onReset:()=>stream.resetRenderRange(),
    getStats:(rangeRadius)=>{
      const focus = walker?.destination??(walker?.active?walker.position:camera.position)
      let targetCount = 0
      for(const tile of manifest.chunks) if(Math.hypot(tile.x+128-focus.x,tile.z+128-focus.z)<=rangeRadius) targetCount++
      return {target:targetCount,loaded:stream.loaded.size}
    },
  })
  rangeStore.subscribe(nextCfg=>{renderUi.setConfig(nextCfg)})
  window.addEventListener('glol:open-render-range',()=>renderUi.open())
  // IDOK-178：帧率/网速/在线人数读数与设置热键（都靠 localStorage 记住上次选择）。
  mountStats()
  mountHotkeys()
  const mifen = mountLazyTianyuanMifen(
    {
      scene,
      camera,
      clock,
      getPlayerPos: () => cinemaRig?.npc ?? (walker?.active ? walker.position : null),
      walkTo,
      showToast,
      sampleGroundY: sampleMissionGroundY,
      getNightFactor: () => env.night,
    },
    { eagerVerify: params.has('mifen') },
  )
  if (shouldMountDrinksShop({ isDev: import.meta.env.DEV, search: location.search })) {
    const sampleDrinksGroundY = (x: number, z: number): number => stream.groundAt(x, z) ?? NaN
    const wangchengLandmark = manifest.landmarks?.find(l => l.id === 'wangcheng_mall')
    const wangchengCanopyWorldY =
      wangchengLandmark && Number.isFinite(wangchengLandmark.position?.[1])
        ? wangchengLandmark.position[1] + 8.87
        : 160.95
    void Promise.all([import('./drinks'), import('./drinks/hold/payment')]).then(([mod, pay]) => {
      const mounted = mod.mountDrinksShop({
        scene,
        camera,
        getPlayerPos: () => cinemaRig?.npc ?? (walker?.active ? walker.position : null),
        getWalker: () => walker,
        getHour: () => clock.hour,
        getNightFactor: () => env.night,
        sampleGroundY: sampleDrinksGroundY,
        canopyClearWorldY: wangchengCanopyWorldY,
        viewMode: {
          isFirstPerson,
          setViewMode,
          enterIndoorFirstPerson,
          leaveIndoorFirstPerson,
        },
        walkTo,
        wallet: pay.mainGameDrinkWallet,
        staffCreditor: pay.mainGameStaffCreditor,
      })
      drinks = mounted
      walker?.setDrinksBridge?.({
        getCandidate: () => mounted.getInteractCandidate(),
        interact: () => mounted.interact(),
      })
    }).catch(error => console.warn('Drinks shop unavailable', error))
  }
  const dutyGroundAt = (x: number, z: number, y?: number, car = false) => {
    const refY = y ?? 200
    const v = walker?.active ? (car ? walker.carSupportAt(x, z, refY) : walker.supportAt(x, z, refY))?.y : sampleMissionGroundY(x, z)
    return typeof v === 'number' && Number.isFinite(v) ? v : undefined
  }
  let dutyKeepsOfficers = false
  const dutyOfficers = mountAllDutyOfficers(scene, dutyGroundAt, {keepIf: () => dutyKeepsOfficers})
  const jiefangRailings = createJiefangRailingsVisual()
  scene.add(jiefangRailings.group)
  const dutyTraffic = createDutyTraffic({ scene, camera, sampleGround: dutyGroundAt })
  const dutyTrafficBridge: DutyTrafficBridge = {
    start: () => dutyTraffic.start(),
    stop: () => dutyTraffic.stop(),
    getTraffic: () => dutyTraffic.getTraffic(),
    getActors: () => dutyTraffic.getActors(),
    onPlayerHit: cb => dutyTraffic.onPlayerHit(cb),
    onPlayerHorn: cb => dutyTraffic.onPlayerHorn(cb),
    notifyViolatorCited: actor => dutyTraffic.notifyViolatorCited(actor),
    commandHalt: (origin, opts) => dutyTraffic.commandHalt(origin, opts),
    onViolatorPulledOver: (actor, durationSec) => dutyTraffic.onViolatorPulledOver(actor, durationSec),
    onTicketReceived: (actor, receipt) => dutyTraffic.onTicketReceived(actor, receipt),
    getActorHandBone: (actor, side) => dutyTraffic.getActorHandBone(actor, side),
    releaseViolator: actor => dutyTraffic.releaseViolator(actor),
  }
  const shizijieSignals = mountShizijieSignalsOverlay(scene, { groundAt: dutyGroundAt })
  const dutyProjVec = new THREE.Vector3()
  let activeFineTargetActor: import('./traffic/sim').Actor | null = null
  const walkerFootPos = () => (walker?.active ? (walker.footPosition ?? walker.position) : null)
  const dutyEntryShortcut = shouldEnableDutyEntryShortcut({ search: location.search })
  trafficDuty = createTrafficDuty({
    getPlayerPos: walkerFootPos,
    getPlayerYaw: () => walker?.yaw ?? 0,
    getPlayerObject: () => walker?.figure ?? null,
    isWalking: () => !!walker?.active,
    isPaused: () => paused || !!tour?.map?.active,
    isUiBlocked: () => {
      const ft = getActiveFineTerminalSession()
      return isModalOrOverlayOpen() || document.body.dataset.photo === 'on' || (Boolean(ft) && ft?.getPhase() !== 'deliver')
    },
    getOfficerPos: () => dutyOfficers.officers.jiefang.position,
    getOfficerYaw: () => JIEFANG_DUTY_ZONE.spot.yaw,
    getOfficerObject: () => dutyOfficers.officers.jiefang.officerRoot,
    officerNpc: dutyOfficers.officers.jiefang,
    camera,
    renderer,
    scene,
    projectToScreen: worldPos => {
      dutyProjVec.set(worldPos.x, worldPos.y, worldPos.z).project(camera)
      return {
        x: (1 + dutyProjVec.x) * 0.5 * cachedViewW,
        y: (1 - dutyProjVec.y) * 0.5 * cachedViewH,
        visible: dutyProjVec.z >= -1 && dutyProjVec.z <= 1 && Math.abs(dutyProjVec.x) <= 1 && Math.abs(dutyProjVec.y) <= 1,
      }
    },
    onOfficerStateChange: state => { dutyKeepsOfficers = state !== 'available'; dutyOfficers.setJiefangState(state) },
    onOfficerExpression: expr => dutyOfficers.officers.jiefang.setExpression(expr),
    onOfficerLookTarget: pos => dutyOfficers.officers.jiefang.setLookTarget(pos),
    onDutyStateChange: active => {
      walker?.setTrafficVolunteerMode?.(active)
      if (!active) walker?.setDutyGear?.({ hasWhistle: false, hasFlag: false })
    },
    trafficBridge: dutyTrafficBridge,
    fineTerminal: {
      openFineTerminal: req => {
        activeFineTargetActor = req.actor
        if (!camera.parent) scene.add(camera)
        const opened = openFineTerminal({
          actor: req.actor,
          violation: req.violation,
          violations: req.violations,
          fineYuan: req.fineYuan,
          plateNo: req.plateNo ?? req.plate,
          zoneName: req.zoneName,
          vehicleSubtype: req.vehicleSubtype,
          getPlayerPos: req.getPlayerPos ?? walkerFootPos,
          ledger: sharedCitationLedger,
          enforceDuplicateCheck: true,
          printerMountMode: 'hand',
          handAnchor: walker?.handAnchor?.() ?? null,
          firstPersonCamera: camera,
          dutyProps: req.dutyProps ?? walker?.getDutyPropsHandle?.() ?? walker?.dutyPropsHandle ?? null,
          violatorObject3D: req.violatorObject3D ?? null,
          getActorHandBone: (actor, side) => dutyTrafficBridge.getActorHandBone?.(actor, side) ?? null,
          resolveViolatorHandBone: (actor, side) =>
            dutyTrafficBridge.getActorHandBone?.(actor, side ?? 'right') ?? null,
          closeupCamera: req.closeupCamera ?? camera,
          onToast: msg => showToast(msg, 2400),
          onPhaseChange: (phase, snap) => {
            if (typeof document !== 'undefined' && document.body) {
              document.body.dataset.tdTerminalPhase = phase
            }
            req.onPhaseChange?.(phase, snap)
          },
        })
        void opened.finally(() => {
          if (activeFineTargetActor === req.actor) activeFineTargetActor = null
          if (typeof document !== 'undefined' && document.body) {
            delete document.body.dataset.tdTerminalPhase
          }
        })
        return opened
      },
      isOpen: () => Boolean(getActiveFineTerminalSession()),
      isDelivering: () => getActiveFineTerminalSession()?.getPhase() === 'deliver',
      isHandingOver: () => Boolean(getActiveFineTerminalSession()?.getSnapshot().isHandingOver),
      confirmDeliver: () => Boolean(getActiveFineTerminalSession()?.confirmDeliver()),
      getTargetActor: () => activeFineTargetActor,
      close: () => {
        activeFineTargetActor = null
        if (typeof document !== 'undefined' && document.body) {
          delete document.body.dataset.tdTerminalPhase
        }
        getActiveFineTerminalSession()?.cancel('disposed')
      },
    },
    propsBridge: {
      grantGear: g => walker?.setDutyGear?.(g),
      clearGear: () => walker?.setDutyGear?.({ hasWhistle: false, hasFlag: false }),
      playGesture: kind => walker?.playDutyGesture?.(kind),
      setWhistleAlwaysAtMouth: on => walker?.setWhistleAlwaysAtMouth?.(on),
      getHandle: () => walker?.getDutyPropsHandle?.() ?? walker?.dutyPropsHandle ?? null,
    },
    knockdownBridge: {
      // 角色状态归 walker：执勤只排命令，walker 在下一帧控制前处理（IDOK-929）。
      triggerKnockdown: (kind, dir, severity) => {
        if (trafficDuty && !trafficDuty.canStartKnockdown()) return
        playerCommands.knockdown('traffic-duty', kind === 'ebike_fall' ? 'bike_crash' : kind, dir, severity, { yaw: walker?.yaw ?? 0 })
      },
      isDown: () => isKnockdownDown(),
    },
    onDutyBoundaryClamp: clamped => walker?.clampPosition?.(clamped),
    onToast: (text, ms) => showToast(text, ms),
    enableEntryShortcut: dutyEntryShortcut,
    alwaysShowEntry: dutyEntryShortcut,
    onTeleportToZone: dutyEntryShortcut
      ? zoneId => {
          const z = DUTY_ZONES.find(item => item.id === zoneId) ?? DUTY_ZONES[0]
          return walkTo(z.teleport.x, z.teleport.z, z.teleport.yaw, 'traffic-duty', z.name, undefined, z.teleport.y)
        }
      : undefined,
    arbiterWired: true,
  })
  walker?.setTrafficDuty?.(trafficDuty)
  // 小香港、十字街共用一份宿主桥：楼梯井里按深度渐入第一人称，换场同帧 resumeAt 原姿态，不跳。
  let indoorPose: { x: number; z: number } | null = null
  const indoorHost = (tag: 'xxg' | 'szj' | 'apt', onWalk?: () => void) => {
    let prev: { x: number; z: number } | null = null
    return {
      renderer,
      worldCamera: camera,
      getWalker: () => {
        if (switching || surfaceTransitCount > 0 || !walker?.active || walker.vehicle !== 'foot') return prev = null
        onWalk?.()
        const p = walker.position, velocity = prev ? { x: p.x - prev.x, z: p.z - prev.z } : { x: 0, z: 0 }
        prev = { x: p.x, z: p.z }
        return { position: { x: p.x, y: p.y - walkConfig.height * 0.5, z: p.z }, velocity, yaw: walker.yaw, pitch: walker.pitch }
      },
      openVeil: () => {
        const el = document.createElement('div')
        el.className = `${tag}-veil is-active`
        document.body.append(el)
        return { async done() { el.remove() } }
      },
      suspendWorld: () => {
        indoorPose = walker ? { x: walker.position.x, z: walker.position.z } : null
        walker?.hold(true)
        walker?.showFigure(false)
      },
      resumeWorldAt: async (pt: { x: number; z: number; yaw: number; footY?: number; pitch?: number }) => {
        prev = { x: pt.x, z: pt.z }
        if (!walker) return false
        if (pt.footY !== undefined && walker.resumeAt(pt.x, pt.footY, pt.z, pt.yaw, pt.pitch)) return true
        // Locked World: the lock handler already saved the spot and reloads or shows the pill; a fresh landing would touch Rapier again.
        if (walker.physicsLocked) return false
        walker.hold(false)
        walker.showFigure(true)
        return walker.enter(pt.x, pt.z, pt.yaw, `${tag}-exit`, false)
      },
      setWorldViewBlend: (blend: number | null) => walker?.setViewBlend(blend),
    }
  }
  const xxg = mountLazyXiaoxianggang({ ...indoorHost('xxg'), bodyFlag: 'xxgActive' }, { eager: params.has('xxg'), veilFadeInMs: 80 })
  // 十字街四个楼梯井的地面版（与 B1 同一份几何），镜头进入 400m 内再加载。
  let szjStairsLoading: Promise<void> | null = null
  const ensureSzjStairs = () => {
    if (szjStairsLoading || Math.hypot(camera.position.x + 879.75, camera.position.z + 169.63) > 400) return
    szjStairsLoading = import('./shizijie/look/surface-stairwells')
      .then(mod => { scene.add(mod.createSurfaceStairwells().group) })
      .catch(error => {
        szjStairsLoading = null
        console.warn('Shizijie surface stairwells unavailable', error)
      })
  }
  const szj = mountLazyShizijie({ ...indoorHost('szj', ensureSzjStairs), bodyFlag: 'szjActive' }, { eager: params.has('szj') })
  // IDOK-902: Liangjiang T2 arrivals hall, entered through doors 1–6 on the kerb or straight from the arrival film.
  const aptHall = mountLazyAirportHall({ ...indoorHost('apt'), bodyFlag: 'aptActive' }, { eager: params.has('apt'), worldScene: scene })
  exitIndoorForSurface = () => {
    if (xxg.isIndoor()) {
      const pt = xxg.abortToSurface()
      walker?.hold(false)
      walker?.showFigure(true)
      walker?.setViewBlend(null)
      return pt
    }
    if (szj.isIndoor()) {
      const pt = szj.abortToSurface()
      walker?.hold(false)
      walker?.showFigure(true)
      walker?.setViewBlend(null)
      return pt
    }
    if (aptHall.isIndoor()) {
      const pt = aptHall.abortToSurface()
      walker?.hold(false)
      walker?.showFigure(true)
      return pt
    }
    return null
  }
  // 人在地下街时被地图传送、上车或起飞带走：室内画面必须让位并放开行人，否则困在室内画面里动不了（IDOK-610）。
  const leaveIndoorIfMoved = () => {
    if (switching || surfaceTransitCount > 0 || !(xxg.isIndoor() || szj.isIndoor() || aptHall.isIndoor())) return
    if (walker?.active && walker.vehicle === 'foot' && indoorPose && Math.hypot(walker.position.x - indoorPose.x, walker.position.z - indoorPose.z) < 3) return
    xxg.abandon()
    szj.abandon()
    aptHall.abandon()
    if (xxg.isIndoor() || szj.isIndoor() || aptHall.isIndoor()) return
    walker?.hold(false)
    walker?.showFigure(true)
  }
  prepareLandingContent=async()=>{
    mifen.step(0)
    const probe=mifen.getProbe() as ReturnType<typeof mifen.getProbe>&{ensureLoaded?:()=>Promise<unknown>}
    if(probe.ensureLoaded&&probe.getState().playerDistance<140){
      await probe.ensureLoaded().catch(error=>console.warn('Landing content unavailable',error))
    }
  }
  mountChat()
  const cityUpgradeProps = mountCityUpgradeProps(scene)
  let cachedUpgradeShards = new Set<string>()
  let lastUpgradeRevision = -1
  let lastUpgradePending = -1
  let cityUpgradeNeedsCatchup = true
  const syncCityUpgradeProps = (force = false) => {
    const rev = stream.tileRevision
    const pend = stream.pending.size
    if (force || rev !== lastUpgradeRevision || pend !== lastUpgradePending) {
      cachedUpgradeShards = stream.pruneCityUpgradeShards()
      lastUpgradeRevision = rev
      lastUpgradePending = pend
      cityUpgradeNeedsCatchup = true
    }
    if (force || cityUpgradeNeedsCatchup || cachedUpgradeShards.size > 0) {
      cityUpgradeNeedsCatchup = cityUpgradeProps.update(camera, cachedUpgradeShards, stream.metrics.streetRadius, force)
    }
  }
  const applyCityUpgradeState = () => {
    if (isCityUpgradeEnabled()) {
      whenBandwidth(() => void loadCityUpgradeTextures(renderer).catch(error => console.warn('City upgrade textures unavailable', error)))
      void stream.ensureCityUpgradeForLoaded().then(() => {
        stream.rebuildCityUpgradeTiles()
        syncCityUpgradeProps(true)
      })
    } else {
      stream.rebuildCityUpgradeTiles()
      syncCityUpgradeProps(true)
    }
  }
  stream.setMirrorEnabled(!flags.noMirror && !isMobileLowNoMirror())
  gfx.subscribe(tier => {
    stream.setMirrorEnabled(!flags.noMirror && !(mobilePerfProfile && tier === 'low'))
    if (syncCityUpgradeQuality(tier)) applyCityUpgradeState()
  })
  const tourProbe = {getState, missions: {start: () => ({ok:false, code:'SOLO_MODE_REQUIRED'})}}
  let staticAudit:ReturnType<typeof import('./verify-static').staticVerifier>|undefined
  const publishViewer=()=>Object.assign(window,{viewer:{camera,stream,manifest,stats,walkTo,staticAudit,get game(){return solo?.probe ?? tourProbe},get mifen(){return mifen.getProbe()},get xxg(){return xxg.getProbe()},get szj(){return szj.getProbe()},get airportHall(){return aptHall},get newcomer(){return newcomer},
    cityUpgrade: {
      getStats: () => ({ ...getCityUpgradeStats(), mountedPropGroups: cityUpgradeProps.mountedCount() }),
      setEnabled: (on: boolean) => { if (setCityUpgradeEnabled(on)) applyCityUpgradeState() },
    },
    get drinks(){return (import.meta.env.DEV || params.has('verify')) ? (drinks?.getProbe() ?? null) : null},trafficDuty,dutyTraffic,jiefangRailings,playModules,dutyOfficers,shizijieSignals,knockdown,openFineTerminal,getActiveFineTerminalSession,
    get trafficCount(){return (scene.getObjectByName('G2 traffic') as THREE.InstancedMesh|undefined)?.count??0},
    get trafficProbe(){return scene.getObjectByName('G2 traffic')?.userData},
    async trafficPixels(){return (await import('./traffic/visibility-probe')).pixelVisible(renderer,scene,camera)},
    async motorPixelCounts(){return (await import('./traffic/visibility-probe')).motorPixelCounts(renderer,scene,camera)},
    stepStreetTraffic(){if(!params.has('verify')||walker?.active||!trafficTick)throw Error('Street traffic probe unavailable');for(let tick=0;tick<3;tick++)trafficTick.fixedUpdate();trafficTick.update(.05,0);trafficTick.presentNpcs(.05)},
    get renderRange(){return rangeStore.getConfig()},
    get rangeMetrics(){return rangeStore.getMetrics()},
    setRenderRange(next:unknown, persist=false){return stream.setRenderRange(next as number|string,{persist})},
    deriveRangeMetrics,
    setView:(view:unknown)=>host.setView(view),
    async photoSupport(x:number,z:number,bridgeRadius?:number){return (await loadWalker()).photoSupport(x,z,bridgeRadius)},
    peaksStats:peaks.stats,clock,env,
    /** IDOK-502: read-only view of the全服 clock, for the HUD and for headless consistency checks.
     *  `now` is this client's estimate of the server epoch; `hour` is what it is rendering;
     *  `targetHour` is the authoritative全服 hour from the calibrated clock. */
    worldClock:()=>{const snap=worldSnapshot()
      return {now:worldNow(),source:clockSource(),failures:clockFailures(),local:!clock.world,linked:!!clock.linked,
        anchored:!!clock.anchored,hour:clock.hour,weather:clock.weather,
        targetHour:snap.hour,targetWeather:snap.weather,remainingMs:snap.remainingMs}},
    /** IDOK-502: force a calibration now (used by scripts/verify-world-time.mjs). */
    calibrateWorldClock:()=>calibrateWorldClock({force:true}),
    get tour(){return tour},get walk(){return walker},get flag(){return squareFlag},get screen(){return squareScreen},get ambient(){return ambient?.getProbe()??null},...(params.has('verify')?{heli,ensureAmbient:()=>ensureAmbient(true)}:{}),...(cityBus.probe?{bus:cityBus.probe}:{}),...(params.has('verify')?{taxi:taxiRide}:{}),
    flight: takeFlight,
    setPreset(name:string){if(getPlayMode()==='solo')return {ok:false,code:'FLIGHT_DISABLED_IN_SOLO'}
      setPreset(camera,name,manifest.bbox);camera.updateMatrixWorld();return stats.frame},
    freeze(){return new Promise<void>(resolve=>requestAnimationFrame(()=>{
      glGuard.setLoop(null)
      if(!glGuard.lost){
        const gl=renderer.getContext()
        gl.readPixels(0,0,1,1,gl.RGBA,gl.UNSIGNED_BYTE,new Uint8Array(4))
      }
      resolve()
    }))},
    ...(params.has('verify')?{
      redrawGfx(){if(!post)throw Error('Graphics pipeline not ready');draw()},
      webglHealth(){return {lost:glGuard.lost||isRendererContextLost(renderer),lostCount:glGuard.lostCount,restoredCount:glGuard.restoredCount,hasPost:Boolean(post),frame,waitingRestore:webglWatchdog.waiting,quality:gfx.quality,dpr:currentDpr}},
      injectWebGLContextLoss:(restoreDelayMs=800)=>triggerWebGLContextLoss(restoreDelayMs),
      showRecoveryTestVeil:()=>{veil('正在落地',{delayMs:0})},
      restoreWebGLContext:()=>restoreWebGLContext(),
      lastWebGLRecoveryReport:()=>webglWatchdog.lastReport,
    }:{}),
    resume(){previous=0;glGuard.setLoop(animate)},
    probeFoot(){
      const ray = new THREE.Raycaster(camera.position,new THREE.Vector3(0,-1,0))
      ray.layers.enable(MAIN_DETAIL_LAYER)
      const clearance = ray.intersectObjects(scene.children)[0]?.distance
      ray.setFromCamera(new THREE.Vector2(0,0),camera)
      const hits = ray.intersectObjects(scene.children)
      const roots=new Map([...stream.landmarks].map(([entry,root])=>[root as THREE.Object3D,entry]))
      let lookingAt:string|undefined
      let landmark:string|undefined
      for(let obj:THREE.Object3D|null=hits[0]?.object??null;obj;obj=obj.parent){
        if(obj.name && !lookingAt) lookingAt=obj.name
        const entry=roots.get(obj)
        if(!entry) continue
        landmark=entry.id
        // A modeled cave or pavilion and the PK02 mesh share the peak's map location.
        const peak=manifest.peaks.entries.find(p=>Math.hypot(p.center[0]-entry.position[0],p.center[2]-entry.position[2])<.1)
        lookingAt=peak?.name??entry.name??entry.id
        break
      }
      return {clearance,lookingAt,landmark,wallDistance:hits[0]?.distance}
    },
    // IDOK-105 test hooks (verify mode only).
    spawnPool,
    saveLastViewNow:()=>host.lastView().then(saveLastView),
    readLastViewNow:()=>readLastView(),
    applyLastViewNow:(view:FeedbackView)=>getPlayMode()==='solo'?{ok:false,code:'FLIGHT_DISABLED_IN_SOLO'}:restoreOpening(view)}})
  const faultParam = faultAllowed ? params.get('fault') : null
  const faultNoRestore = faultAllowed && params.has('noRestore')
  let faultWebglTriggered = false
  let activeLoseExt: { loseContext?: () => void; restoreContext?: () => void } | null = null
  function restoreWebGLContext(){
    if (activeLoseExt && typeof activeLoseExt.restoreContext === 'function') {
      try { activeLoseExt.restoreContext() } catch (err) { console.warn('[webgl] restoreContext failed', err) }
      return 'ext' as const
    }
    renderer.domElement.dispatchEvent(new Event('webglcontextrestored'))
    return 'synthetic' as const
  }
  function triggerWebGLContextLoss(restoreDelayMs = 800){
    const canvas = renderer.domElement
    const gl = renderer.getContext()
    const ext = gl?.getExtension?.('WEBGL_lose_context') as { loseContext?: () => void; restoreContext?: () => void } | null
    if (ext && typeof ext.loseContext === 'function') {
      activeLoseExt = ext
      ext.loseContext()
      if (restoreDelayMs > 0) window.setTimeout(() => restoreWebGLContext(), restoreDelayMs)
      return 'ext' as const
    }
    activeLoseExt = null
    canvas.dispatchEvent(new Event('webglcontextlost', { cancelable: true }))
    if (restoreDelayMs > 0) window.setTimeout(() => restoreWebGLContext(), restoreDelayMs)
    return 'synthetic' as const
  }
  // Outermost frame boundary guard: a WebGL context can drop mid-frame before the async
  // webglcontextlost event fires (especially WebKit shaderSource). Discard the frame and
  // reset the render target iff context is lost; otherwise rethrow untouched.
  function draw(){
    if(glGuard.lost||isRendererContextLost(renderer))return
    try{
      if(xxg.render()||szj.render()||aptHall.render()){confirmRestoredFrame();return}
      renderer.info.reset()
      base.update(camera,heli.phase==='cruise')
      const metrics=stream.metrics
      const ground=!!walker?.active && !cinema
      const skipMirror=flags.noMirror||frame<2||isMobileLowNoMirror()
      const mirror=prepareMirror(camera,skipMirror,ground?walker?.waterSightBlocked:undefined)
      cullLandmarks?.update(stream.landmarks.values(),camera,mirror,metrics.cullHorizon)
      peaks.update(camera,mirror,metrics,!stream.isInnerBusy())
      if(Number.isFinite(mirror))cullLandmarks?.pass(true)
      // Reuse the last reflection while tiles are still streaming: pending work is exactly when the
      // mirror costs the most, and a frame-old reflection is invisible under the ripple distortion.
      renderMirror(renderer,scene,camera,mirror,ground||(!cinema&&clock.weather==='clear'),ground)
      cullLandmarks?.pass(false)
      drawMain()
      confirmRestoredFrame()
    }catch(error){
      if(glGuard.lost||isRendererContextLost(renderer)){
        try{renderer.setRenderTarget(null)}catch{/**/}
        return
      }
      throw error
    }
  }
  const host:Host={scene,camera,renderer,manifest,stream,peaks,clock,walker:()=>walker,walkTo,draw,refreshMode:showMode,
    captureView:async()=>(await import('./play/feedback-view')).capture(host),
    lastView:async()=>(await import('./play/feedback-view')).currentView(host,'saved'),
    setView:async(view)=>(await import('./play/feedback-view')).setView(host,view),
    fly:takeFlight,get cinema(){return cinema},set cinema(on){cinema=on}}
  cinemaHooks.set=on=>{cinema=on}
  cinemaHost={scene,camera,renderer,stream,clock,manifest,walker:()=>walker,
    ready:(x,z)=>stream.isInnerReady(new THREE.Vector3(x,stream.groundAt(x,z)??0,z)),
    traffic:(sample?:number)=>trafficTick?.stats(sample),
    paused:()=>paused||glGuard.lost}
  // IDOK-105: declare before `animate` and `publishViewer` so `viewer.resume()` during shader warm-up never hits TDZ.
  const persistView = isDeepLink(openParams) ? null : (() => {
    let lastWrite = 0
    const write = (force = false) => {
      if (!force && Date.now() - lastWrite < 15000) return
      lastWrite = Date.now()
      if(getPlayMode()==='tour')void host.lastView().then(view=>{if(getPlayMode()==='tour'){saveLastView(view,safeStore);pushSpot('tour',force)}}).catch(()=>{})
      else saveSolo(force)
    }
    addEventListener('pagehide', () => write(true))
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') write(true) })
    return write
  })()
  saveStateBeforeReload = () => {
    try {
      if (getPlayMode() === 'solo') saveSolo(true)
      else persistView?.(true)
    } catch {
      // Never block recovery reload on save errors.
    }
  }
  const sampleFrame=instrument(renderer,()=>{
    const mode=tour?.map?.active?'map':paused?'menu':walker?.active?(walker.vehicle==='foot'?'walk':'drive'):'fly'
    const position=walker && (mode==='walk'||mode==='drive')?walker.position:camera.position
    return {mode,x:position.x,z:position.z,chunks:stream.loaded.size}
  })
  const geoTick=installGeolocation({
    ready:()=>!!walker?.active&&!walker.geoHeld&&walker.vehicle==='foot'&&!walker.shop.isOpen()&&!switching&&!cinema&&!paused&&!tour?.map?.active,
    inside:point=>inRegion(manifest,point.x,point.z),position:()=>walker!.position,
    land:(point,yaw,signal)=>walkTo(point.x,point.z,yaw??walker!.yaw,'geolocation','我的位置',signal),
    drive:(x,z)=>walker!.drive(x,z,false),release:()=>walker?.releaseDrive(),face:yaw=>walker?.face(yaw),
  })
  let trafficTick:Awaited<ReturnType<typeof import('./traffic').traffic>>|undefined
  let trafficRequested=false
  const profiling=params.has('verify')&&params.has('frameProfile')
  let uploads=0
  if(profiling){
    const memory=renderer.info.memory
    let resident=memory.geometries
    Object.defineProperty(memory,'geometries',{get:()=>resident,set:(count:number)=>{
      uploads+=Math.max(0,count-resident);resident=count
    }})
  }
  const trafficOverride=params.get('traffic')
  // IDOK-447: 环境声音懒加载挂载（首屏零新增网络字节，首次交互前不发声）
  let ambient:import('./ambient').CityAmbientController|undefined
  let ambientPromise:Promise<import('./ambient').CityAmbientController|undefined>|undefined
  let ambientGestureSeen=false
  const ambientSources=()=>({
    getPosition:()=>walker?.active?walker.position:camera.position,
    getFootY:()=>walker?.active?walker.footPosition.y:camera.position.y,
    getGroundY:(x:number,z:number)=>stream.groundAt(x,z),
    getSurfaceKinds:(x:number,z:number)=>stream.surfaceAt(x,z),
    getSupportKind:(x:number,z:number,refY:number)=>walker?.active?walker.supportKindAt(x,z,refY):undefined,
    getPeaks:()=>manifest.peaks.entries,
    getLoadedForest:()=>stream.forest.loaded,
    getVehicle:()=>walker?.active?walker.vehicle:'fly' as const,
    isWalkingOnFoot:()=>Boolean(walker?.active&&walker.vehicle==='foot'&&walker.grounded),
    getWalkSpeed:()=>walker?.active&&walker.vehicle==='foot'?walker.footSpeed:0,
    isIndoor:()=>Boolean(xxg.isIndoor()||szj.isIndoor()||aptHall.isIndoor()||mifen.getProbe()?.getState?.().insideShop||drinks?.getProbe()?.getState?.().insideShop),
    isHelicopterActive:()=>heli.active,
    isBusActive:()=>cityBus.active,
    tunnels:manifest.tunnels,
    groundCutouts:manifest.groundCutouts,
    shizijieUnderpass:manifest.shizijieUnderpass,
  })
  function ensureAmbient(fromGesture=false):Promise<import('./ambient').CityAmbientController|undefined>{
    if(fromGesture)ambientGestureSeen=true
    if(ambient){if(ambientGestureSeen)ambient.unlock();return Promise.resolve(ambient)}
    if(!ambientGestureSeen)return Promise.resolve(undefined)
    const ac=existingCityAudio()
    if(prefs().ambient.enabled&&ac?.state==='suspended'&&!rideSoundMuted()&&masterVolume()>0){
      void resumeCityAudio(ac)
    }
    if(!prefs().ambient.enabled&&!params.has('verify'))return Promise.resolve(undefined)
    ambientPromise??=import('./ambient')
      .then(mod=>{
        const ctrl=mod.createCityAmbient(ambientSources())
        ambient=ctrl
        if(ambientGestureSeen)ctrl.unlock()
        return ctrl
      })
      .catch(error=>{ambientPromise=undefined;console.warn('Ambient audio unavailable',error);return undefined})
    return ambientPromise
  }
  // 引擎挂上（或环境声关着）之后就解绑，后续手势由引擎自己处理。
  const ambientGestures=['pointerdown','keydown','touchstart'] as const
  const onAmbientGesture=(event:Event)=>{
    if((event as KeyboardEvent).repeat)return
    void ensureAmbient(true).then(ctrl=>{if(ctrl||!prefs().ambient.enabled)for(const type of ambientGestures)window.removeEventListener(type,onAmbientGesture,true)})
  }
  for(const type of ambientGestures)window.addEventListener(type,onAmbientGesture,{capture:true,passive:true})
  onPrefs(next=>{if(next.ambient.enabled&&ambientGestureSeen)void ensureAmbient(true)})
  // IDOK-713: the national flag on 中心广场, loaded when the camera first comes within sight of it.
  let squareFlag:ReturnType<typeof import('./flag').centralSquareFlag>|undefined, flagRequested=false
  function flagTick(dt:number){
    if(!flagRequested&&Math.hypot(camera.position.x+869.4,camera.position.z-223)<900){
      flagRequested=true
      void import('./flag').then(mod=>{squareFlag=assertModuleExports<typeof import('./flag')>(mod,'./flag',['centralSquareFlag']).centralSquareFlag(scene,params.has('verify'))})
        .catch(error=>{console.warn('Flag unavailable',error);void recoverFromChunkError(error,{force:isChunkLoadError(error)})})
    }
    const onFoot=!!walker?.active&&walker.vehicle==='foot'&&!heli.active&&!cityBus.active&&!taxiRide.active&&!carpool.active&&!xxg.isIndoor()&&!szj.isIndoor()&&!aptHall.isIndoor()
    squareFlag?.tick(dt,walker?.active?walker.footPosition:undefined,camera.position,onFoot)
  }
  // IDOK-835: the gymnasium LED wall on 中心广场 loops our own video; loaded only when the camera comes near.
  let squareScreen:ReturnType<typeof import('./square-screen').centralSquareScreen>|undefined, screenRequested=false
  function screenTick(){
    if(!screenRequested&&Math.hypot(camera.position.x+784.85,camera.position.z-271.77)<600){
      screenRequested=true
      void import('./square-screen').then(mod=>{squareScreen=assertModuleExports<typeof import('./square-screen')>(mod,'./square-screen',['centralSquareScreen']).centralSquareScreen(scene,{lowRes:mobilePerfProfile||gfx.quality==='low',verify:params.has('verify')})})
        .catch(error=>{console.warn('Square screen unavailable',error);void recoverFromChunkError(error,{force:isChunkLoadError(error)})})
    }
    squareScreen?.tick(walker?.active?walker.footPosition:undefined,camera,xxg.isIndoor()||szj.isIndoor()||aptHall.isIndoor(),!!walker?.active&&walker.vehicle==='foot'&&!heli.active&&!cityBus.active&&!taxiRide.active)
  }
  // IDOK-715 F-Y：物理 trap 从 walker.tick() 抛出后，three 的 rAF 循环是「先回调、再订阅下一帧」，
  // 异常逃出去就再也不会订阅 → 画面永久停住、没有提示。这里只拦 Rapier 两类错误，其它照旧抛出。
  let physicsTrapReported = false
  function safeWalkerTick(run:()=>void){
    if(!walkerEnabled) return
    if(physicsTrapReported) return
    try{ run() }
    catch(error){
      if(!isRapierOomError(error) && !isRapierWorldLockedError(error)) throw error
      physicsTrapReported = true
      captureError(error, {subsystem:'walker-loop', step:'tick', dpr:devicePixelRatio})
      showContextLostBanner('物理引擎异常，画面可能不再更新，请刷新页面')
      console.error('[physics] tick trapped; frame loop kept alive', error)

    }
  }

  // 火忘式预加载（进模式前预热 chunk）：失败只记 breadcrumb，不能让 unhandledrejection 变成 Sentry error（IDOK-715 C/P）
  function preloadQuietly(label:string,run:()=>Promise<unknown>){
    try{
      return run().catch(error=>{breadcrumb('preloadFailed',{label,message:error instanceof Error?error.message:String(error)})})
    }catch(error){
      breadcrumb('preloadFailed',{label,message:error instanceof Error?error.message:String(error)})
      return Promise.resolve()

    }
  }

  let walkerEnabled=false,stepMsBefore=0,trafficFrame=false,showTraffic=false,outdoorFrame=false
  const trafficBlocker=()=>walker?.active&&walker.vehicle!=='foot'?walker.roadBlocker:taxiRide.blocker
  let cameraSolve:(()=>void)|undefined
  function presentWalkerCamera(solve:()=>void){
    cameraSolve=cinemaRig?undefined:solve
    try{gameLoop.presentCameraBeforeReaders()}finally{cameraSolve=undefined}
  }
  let frameNow=0
  const gameLoop=createGameLoop({
    player:{
      beginFrame(dt,alpha,steps){stepMsBefore=readWorldStepMs();safeWalkerTick(()=>walker!.frame.begin(dt,alpha,steps,presentWalkerCamera))},
      fixedUpdate(){safeWalkerTick(()=>walker!.frame.control())},
      update(dt){
        safeWalkerTick(()=>walker!.frame.present())
        // Free flight and a walker whose tick returned early present here, before helicopter, bus, taxi and carpool may take over the camera.
        gameLoop.presentCameraBeforeReaders()
        if(!switching&&outdoorFrame){heli.tick(dt);cityBus.tick(dt);taxiRide.tick(dt);carpool.tick(dt)}
        cabinCruise=heli.first&&heli.phase==='cruise'
      },
    },
    physics:{fixedUpdate(){safeWalkerTick(()=>walker!.frame.physics())}},
    traffic:{
      fixedUpdate(){applyTrafficCommands();if(trafficFrame&&showTraffic)trafficTick?.fixedUpdate(cinemaRig?undefined:trafficBlocker(),cinemaRig?.npc??(walker?.active?walker.position:undefined))},
      update(dt,alpha){
        if(trafficFrame)trafficTick?.update(dt,alpha,cinemaRig?.npc??(walker?.active?walker.position:undefined),cinemaRig?undefined:trafficBlocker(),showTraffic)
        if(!outdoorFrame)return
        const stepDt=Math.min(.1,dt)
        // Duty traffic reads the duty mission's state from the previous frame; the mission itself steps in gameplay.
        dutyTraffic.step(stepDt,walkerFootPos(),{
          officerActive:trafficDuty?.getSnapshot().phase==='active',
          officerYaw:walker?.yaw??0,
          officerRunning:Boolean(walker?.active&&walker.vehicle==='foot'&&(walker.footSpeed??0)>4.6),
          vehiclePos:walker?.active&&walker.vehicle!=='foot'?(walkerFootPos()??undefined):undefined,
        })
        shizijieSignals.update(cinemaRig?.npc??(walker?.active?walker.position:camera.position),stepDt)
      },
    },
    gameplay:{
      // 已进入的副玩法模块（docs/play-modules.md）随 gameplay 推进。
      fixedUpdate(dt){playModules.system.fixedUpdate!(dt)},
      update(dt,alpha,steps){
      playModules.system.update!(dt,alpha,steps)
      const stepDt=Math.min(.1,dt)
      newcomer.tick(dt)
      // IDOK-643: 成就引擎每帧喂一次 —— 步行/飞行坐标、时辰天气、摔倒状态、无人机/直升机身姿。
      const achWalker=walker,achPos=achWalker?.active?achWalker.position:camera.position
      achievements.tick({
        dt:stepDt,
        x:achPos.x,z:achPos.z,
        vehicle:achWalker?.vehicle??'foot',
        hour:clock.hour,
        weather:clock.weather,
        drone:tour?.dronePose??null,
        heli:heli.flying?{...heli.position,active:true}:null,
        bikeDown:isKnockdownDown(),
        landed:!!achWalker?.active,
      })
      if(outdoorFrame){
        tour?.tick(dt)
        solo?.step(stepDt)
        mifen.step(stepDt)
        drinks?.step(stepDt)
        trafficDuty?.step(stepDt)
      }
      if(!switching&&surfaceTransitCount===0){
        if(!szj.isIndoor()&&!aptHall.isIndoor())xxg.step(stepDt)
        if(!xxg.isIndoor()&&!aptHall.isIndoor())szj.step(stepDt)
        if(!xxg.isIndoor()&&!szj.isIndoor())aptHall.step(stepDt)
      }
      persistView?.()
    }},
    npc:{update(dt){
      if(trafficFrame)trafficTick?.presentNpcs(dt)
      if(outdoorFrame)dutyOfficers.update(Math.min(.1,dt))
    }},
    camera:{update(dt){if(cinemaRig)cinemaRig.frame(dt);else if(cameraSolve)cameraSolve();else if(outdoorFrame&&!switching&&!walker?.active){controls(dt);clampOpening()}}},
    stream:{update(){
      if(!frame||switching||!outdoorFrame)return
      const target=cinemaRig?.focus??heli.lookAhead??cityBus.lookAhead??walker?.destination??(walker?.active?walker.position:camera.position)
      const ahead=cinemaRig?cinemaRig.ahead:target===camera.position?flightFocus(camera,stream.groundAt(camera.position.x,camera.position.z),stream.radius,flightAhead):undefined
      const aerial=cinemaRig?cinemaRig.aerial:heli.phase==='cruise'
      stream.tick(target,aerial,ahead)
      if(frame>=2) syncCityUpgradeProps()
      stream.updateLandmarks?.(target,undefined,aerial)
      if(!walkModPromise && !stream.pending.size && camera.position.y<260) void prefetchWalk()
    }},
    env:{
      beginFrame(dt){
        gfx.frame(dt*1000)
        advanceWeather(dt*1000)
      },
      update(dt){
        flagTick(dt);screenTick()
        const showGrass=outdoorFrame&&gfx.quality!=='low'
        if(stats.readyMs&&showGrass)grassTick??=lawnGrass(scene,manifest.chunks)
        grassTick?.(walker?.active?walker.position:camera.position,frameNow/1000,showGrass)
        presentAtmosphere(frameNow,dt*1000)
        ambient?.step(Math.min(.1,dt))
        tickFarProps(camera.position)
      },
    },
    render:{update:draw},
    ui:{update(dt){
      sum+=dt*1000;samples++
      if(sum>=400||frame===0){
        output.value=`${Math.round(samples*1000/(sum||16.7))} FPS · ${renderer.info.render.calls} calls · ${stream.loaded.size} 块 · ${bytes.toLocaleString()} B`
        renderUi.refreshStats()
        sum=0;samples=0
      }
    }},
  })
  const systemFrame=createSystemFrame()
  const systemPanel=params.has('debug')&&!params.has('verify')?mountSystemPanel():undefined
  let lastMainMs=0,lastRenderMs=0,lastPlayerMs=0,lastPhysicsMs=0,lastTrafficMs=0,lastNpcMs=0,lastCameraMs=0,lastStreamMs=0,lastEnvMs=0,lastGameplayMs=0,lastUiMs=0
  Object.assign(window,{__glolPerf:{systems:()=>({render:lastRenderMs,player:lastPlayerMs,physics:lastPhysicsMs,traffic:lastTrafficMs,npc:lastNpcMs,camera:lastCameraMs,stream:lastStreamMs,env:lastEnvMs,gameplay:lastGameplayMs,ui:lastUiMs,main:lastMainMs})}})

  playModules.configure({memory:()=>({geometries:renderer.info.memory.geometries,textures:renderer.info.memory.textures,heapBytes:(performance as Performance&{memory?:{usedJSHeapSize:number}}).memory?.usedJSHeapSize})})
  function animate(now:number){
    if(glGuard.lost)return
    const start=performance.now()
    countStatsFrame()
    geoTick()
    // Resizing clears the canvas, so a resized frame still renders while paused.
    const resized=viewport.sync()
    if(getPlayMode()==='solo'&&!walker?.active){playModules.pausedFrame(now);if(cityBus.active)cityBus.abort();taxiRide.abort();if(awaitingRestoredFrame)draw();return}
    // 牌局面板盖住整座城时不画城，GPU 留给 3D 牌桌。
    // IDOK-852：大地图不再盖住全屏，四周露着城、开着也能走，所以地图打开时照常画、照常跑。
    if((paused||document.body.dataset.cardsOpen==='1')&&frame>2){
      previous=0
      if(!resized){playModules.pausedFrame(now);if(awaitingRestoredFrame)draw();return}
    }
    if(!previous)gameLoop.reset()
    const elapsed = previous?now-previous:0;previous=now
    frameNow=now
    leaveIndoorIfMoved()
    const anyIndoor=xxg.isIndoor()||szj.isIndoor()||aptHall.isIndoor()
    outdoorFrame=!anyIndoor
    walkerEnabled=Boolean(!switching&&!anyIndoor&&walker?.active&&!heli.active&&!cityBus.active&&!taxiRide.active)
    trafficFrame=frame>0&&!switching&&!anyIndoor
    showTraffic=trafficFrame&&trafficEnabled(getPlayMode(),trafficOverride)
    gameLoop.beginFrame(elapsed/1000)
    gameLoop.updateThrough('player')
    const walkerPhysicsMs=readWorldStepMs()-stepMsBefore
    if(frame===1) {
      if(!first)markFirstFrame()
      void import('./play')
        .then(mod=>{tour=assertModuleExports<typeof import('./play')>(mod,'./play',['play']).play(host)})
        .catch(error=>{console.warn('Play HUD unavailable',error);void recoverFromChunkError(error,{force:isChunkLoadError(error)})})
    }
    if(frame===2) void ensureLandmarks()
    if(frame===2){
      peaks.loadModels(renderer)
      void loadTiles(renderer).catch(error=>console.warn('City textures unavailable',error))
      if(isCityUpgradeEnabled()){
        whenBandwidth(()=>void loadCityUpgradeTextures(renderer).catch(error=>console.warn('City upgrade textures unavailable',error)))
        syncCityUpgradeProps(true)
      }
    }
    if(faultParam==='webgl' && !faultWebglTriggered && ((frame>=5 && post) || frame>=20)){
      faultWebglTriggered=true
      triggerWebGLContextLoss(faultNoRestore ? 0 : 800)
    }
    if(showTraffic&&!trafficRequested && camera.position.y<250 && !stream.pending.size){
      trafficRequested=true
      void import('./traffic').then(mod=>mod.traffic(scene,camera,params.has('verify'),(x,z,y,car)=>(car?walker?.carSupportAt(x,z,y):walker?.supportAt(x,z,y))?.y,warmPrograms,(x,z)=>stream.surfaceAt(x,z),(x,z,y,car)=>(car?walker?.trafficSupportAt(x,z,y):walker?.supportAt(x,z,y))?.y)).then(tick=>{trafficTick=tick}).catch(error=>console.warn('Traffic unavailable',error))
    }
    gameLoop.updateThrough('ui')
    const loopEnd=profiling?performance.now():0
    if(frameWaiters.length)for(const wake of frameWaiters.splice(0))wake()
    const renderMs=profiling?gameLoop.systemMs('render')+gameLoop.systemMs('ui'):0
    if(staticAudit && frame%30===0)staticAudit.check()
    if(!frame)record('firstFrame',{ms:first||performance.now()})
    // IDOK-495: playable = #boot gone and the ground under the player is real (inner ring + collision landmarks), not
    // the whole render radius — with an 8 s post-boot safety bound so a broken edge tile never holds weakHold forever.
    tryMarkPlayable(now)
    frame++
    const frameMainMs=performance.now()-start
    if(adaptiveDprEnabled && frame>=45 && !switching){
      const nextDpr=dprController.sample({elapsedMs:elapsed,mainMs:frameMainMs,nowMs:now,currentDpr,bounds:dprBounds()})
      if(nextDpr!==null)applyDpr(nextDpr)
    }
    Object.assign(stats,{ms:elapsed,calls:renderer.info.render.calls,geometries:renderer.info.memory.geometries,textures:renderer.info.memory.textures,frame,loaded:stream.loaded.size,pending:stream.pending.size,
      visited:stream.visited.size,failures:stream.failures.size,dpr:currentDpr})
    const streamMs=gameLoop.systemMs('stream')
    if(profiling){
      Object.assign(stats,{mainMs:frameMainMs,renderMs,streamMs,simulationMs:loopEnd-start-renderMs-streamMs,uploads,triangles:renderer.info.render.triangles})
      uploads=0
    }
    if(elapsed>0&&!document.hidden){
      lastRenderMs=gameLoop.systemMs('render')
      lastTrafficMs=gameLoop.systemMs('traffic')
      lastNpcMs=outdoorFrame?gameLoop.systemMs('npc'):0
      lastPhysicsMs=walkerPhysicsMs
      lastCameraMs=gameLoop.systemMs('camera')
      lastStreamMs=streamMs
      lastEnvMs=gameLoop.systemMs('env')
      lastGameplayMs=gameLoop.systemMs('gameplay')
      lastUiMs=gameLoop.systemMs('ui')
      lastPlayerMs=Math.max(0,gameLoop.systemMs('player')+gameLoop.systemMs('physics')-walkerPhysicsMs)
      lastMainMs=performance.now()-start
      // perf-budget §4: same order as systemFields; input is not registered yet and reports 0.
      systemFrame[1]=lastPlayerMs;systemFrame[2]=lastPhysicsMs;systemFrame[3]=lastTrafficMs;systemFrame[4]=lastGameplayMs;systemFrame[5]=lastNpcMs
      systemFrame[6]=lastCameraMs;systemFrame[7]=lastStreamMs;systemFrame[8]=lastEnvMs;systemFrame[9]=lastRenderMs;systemFrame[10]=lastUiMs;systemFrame[11]=lastMainMs
      systemPanel?.(systemFrame)
    }
    sampleFrame(elapsed,systemFrame)
  }
  // IDOK-904: a new character arrives by air — the film ends at Liangjiang's arrivals door, so that is where they stand.
  spawnCreatedCharacter=async()=>{
    const fresh=!isDeepLink(openParams)&&arrivalFlowOn,gate=walkConfig.gate
    newcomer.abort()
    if(fresh&&await arriveAtAirport()){showMode();return}
    if(!await walkTo(gate.x,gate.z,gate.yaw,'creator'))throw Error('出生点暂时无法进入')
    showMode()}
  /**
   * IDOK-1075: a new character lands at T2 arrivals door 3 and starts inside, beside carousel 2 (IDOK-902), in both
   * modes. Online, the server has to accept the landing (a `creator` join claim, or a creator:airport travel grant
   * when already connected) before the newcomer guide — and its looping music — begins. Every way out of that path
   * ends the guide, leaves the save without an onboarding block and says why. False = not landed, use the gate.
   */
  async function arriveAtAirport():Promise<boolean>{
    const claim=claimCreatorArrival(airportArrival.x,airportArrival.z)
    if(!await walkTo(airportArrival.x,airportArrival.z,airportArrival.yaw,'creator')){
      cancelCreatorClaim()
      showToast('暂时无法降落到两江机场，已送你到中心广场',4200)
      return false
    }
    const verdict=await creatorVerdict(claim,mpEnabled())
    // Rejected: the server already put the player back on its spawn (net shows the toast). Late: carry on, no guide.
    if(verdict===false)return true
    if(verdict==='late'){
      const late=async()=>{
        showToast('联机服务响应较慢，新手引导已跳过',4200)
        void claim.promise.then(ok=>{if(ok&&!switching&&walker?.active&&Math.hypot(walker.position.x-airportArrival.x,walker.position.z-airportArrival.z)<40)newcomer.start()})
      }
      if(arrivalDeferred)pendingArrival=late
      else await late()
      return true
    }
    // IDOK-1076: with the film playing the player waits on the kerb; the hall and the guide open when the film hands over.
    const arrive=async()=>{
      if(!await aptHall.enter('spawn').catch(error=>{console.warn('Airport hall spawn failed',error);return false})){
        showToast('到达厅暂时无法进入，新手引导已取消',4200)
        return
      }
      newcomer.start()
    }
    if(arrivalDeferred)pendingArrival=arrive
    else await arrive()
    return true
  }
  try{
    if(creatorSpawn)await spawnCreatedCharacter()
    else if(soloStart){await landSolo(true);showMode()}
    if(params.has('verify')){
      const {makeStaticVerifier}=await import('./verify-static')
      staticAudit=await makeStaticVerifier(host);publishViewer()
    }
    if(!walkProgramsReady&&(soloStart||creatorSpawn||walkStart||params.has('view')))await warmPrograms(scene,quickWarmBudget(900))
    traceMark('loop')
    glGuard.setLoop(animate)
    if(!soloStart&&!creatorSpawn){
      const token=params.get('view')
      if(token){try{if(token.length>4096)throw Error();await host.setView(JSON.parse(atob(token.replace(/-/g,'+').replace(/_/g,'/'))))}catch{console.warn('Invalid feedback view')}}
      else if(walkStart){await toggle(true);showMode()}
    }
    // IDOK-495: the scene loop is live; #boot lifts after its first frame (bounded for a lost GL context).
    phaseProgress('playable',.8,1,'')
    if(weakRange)showToast('网络较慢，已先用「极速」视野加载 · 点「视野」可调',4200)
    await nextFrame()
    traceMark('arrival')
    await finishLoading()
    finishEntry()
    flushBootToasts()
  }catch(error){
    stopLandmarkWatch()
    throw error
  }
}
export const boot=start
import {sessionMarkPass} from './session-mark-pass'
import {registerPageUI} from './capture-page'
import {lawnGrass} from './lawn-grass'
import {applyWorldDraft} from './world-draft'
import {showDraftMarks} from './world-draft-marks'
