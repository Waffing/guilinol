import {getIdentity} from './lib/identity'
import {getPlayMode} from './game/play-mode'
import {compactFaultFrames, isUserScriptThrow} from './lib/error-normalize'
import {sessionMetrics, visitor, vitals} from './session-metrics'
import {describeRejectionReason, installExpectedAbortGuard, isCrossOriginScriptError, isInjectedBrowserScriptError, isInjectedBrowserScriptFile, isExpectedAbort, isThirdPartyWebViewError, sendTelemetryPayload} from './lib/error-normalize'
import type {WebGLRenderer} from 'three'
import {breadcrumb, captureSignal, setSentryState} from './sentry'
import {isRendererContextLost} from './shader-warmup'
import {createSystemWindow, type SystemFrame} from './system-times'

// Idempotent fallback if telemetry is loaded outside entry.ts/sentry-boot.ts.
installExpectedAbortGuard()

const enabled = typeof crypto.randomUUID==='function' && Math.random() < Number(import.meta.env.VITE_TELEMETRY_SAMPLE_RATE ?? 1)
const sid = enabled ? crypto.randomUUID() : ''
type Fields = Record<string, string | number>
const context: Fields = {}
// 每行带上记录当时的身份快照：登录/切换账号/登出时不会把队列里旧账号的事件算到新账号头上（IDOK-835）。
type IdentitySnapshot = {uid?: string; nick?: string; fp?: string}
const queue: {event: Fields; id: IdentitySnapshot}[] = []
const percentile = (sorted: number[], p: number) => sorted[Math.max(0, Math.ceil(sorted.length * p) - 1)] ?? 0
type State = {mode:string;x:number;z:number;chunks:number}
let currentState:(()=>State)|undefined
const session=enabled?sessionMetrics(()=>currentState?.()):undefined
/** Message and the first five frames as file:line:column (IDOK-627). Query strings and addresses are left out, and the
 *  length keeps any single row well inside the 4 KB request limit. */
function faultDetail(reason:unknown):Fields {
  if(reason===undefined||reason===null)return {}
  const text=reason instanceof Error?[reason.name,reason.message].filter(Boolean).join(': '):describeRejectionReason(reason).summary
  const message=Array.from(text.replace(/\p{C}+/gu,' ').replace(/[?#][^\s"')]*/g,'').replace(/\S+@\S+/g,'…').trim()).slice(0,160).join('')
  const frames=reason instanceof Error?compactFaultFrames(reason.stack??''):[]
  return {...(message?{message}:{}),...(frames.length?{stack:frames.join('|')}:{})}
}
export function fault(errorKind:string,filename='',line=0,reason?:unknown) {
  if(!enabled||isUserScriptThrow(reason)||isThirdPartyWebViewError(reason))return
  // 壳浏览器注入脚本（如 UC 的 ucbrowser_script.js）冒泡上来的错误不记遥测（IDOK-792 C）
  if(isInjectedBrowserScriptError(reason,typeof location!=='undefined'?location.origin:''))return
  // 非 Error 的抛法拿不到栈，只能看文件名（IDOK-794 #7）
  if(isInjectedBrowserScriptFile(filename))return
  let signatureSource=''
  if(!filename && reason!==undefined){
    const info=describeRejectionReason(reason)
    if(info.filename){filename=info.filename;line=info.line}
    else if(info.summary)signatureSource=info.summary
  }
  const file=filename.split(/[?#]/)[0].split('/').pop()??''
  const key=file?file+':'+line:(signatureSource||':0')
  let hash=2166136261
  for(const c of key) hash=Math.imul(hash^c.charCodeAt(0),16777619)
  record('error',{count:1,errorKind,signature:(hash>>>0).toString(16).padStart(8,'0'),...faultDetail(reason)})
}
export function record(kind: string, fields: Fields) {
  if (!enabled || queue.length>=512)return
  const s=currentState?.()
  const grid=s?Math.floor(s.x/250)+','+Math.floor(s.z/250):''
  const identity = getIdentity()
  queue.push({
    event: {kind,mode:s?.mode??'menu',grid,...fields},
    id: {uid:identity?.uid, nick:identity?.nickname, fp:identity?.fp},
  })
  // 同一条遥测也留一份给 Sentry 当 breadcrumb：出错时能看到当时的动作序列
  breadcrumb(kind, s ? {...fields, mode:s.mode, grid} : fields)
}
export function operation(kind: string, start: number, completed=true) {
  if(kind==='teleport'&&completed)session?.teleport()
  if(kind==='mapOpen')session?.mapOpen()
  record(kind, {ms: Math.round(performance.now() - start)})
}

const LOADING_FUNNEL_STEPS = new Set(['manifestReady', 'landmarkReady', 'firstChunk'])
// 分系统耗时（kind=systems，perf-budget §4.2）也单独成批：后端未上线时只丢这一批。
const batchGroup = (event: Fields) => isLoadingFunnel(event) ? 1 : event.kind === 'systems' ? 2 : 0
const isLoadingFunnel = (event: Fields) =>
  event.kind === 'funnel' && typeof event.step === 'string' && LOADING_FUNNEL_STEPS.has(event.step)

// 身份会随登录/登出变化。只把该行记录时的身份写进它自己的请求，不再用「发送时」的身份
// 覆盖整批（IDOK-835）。
function identityContext(id: IdentitySnapshot): Fields {
  const out: Fields = {}
  if (id.uid) out.uid = id.uid
  if (id.nick) out.nick = id.nick
  if (id.fp) out.device_fp = id.fp
  return out
}
const identityKey = (id: IdentitySnapshot) => `${id.uid ?? ''}\u0000${id.nick ?? ''}\u0000${id.fp ?? ''}`

function flush() {
  // 灰度兼容：新增进城阶段 funnel（manifestReady/landmarkReady/firstChunk）独立分批上报，
  // 避免前端先于旧版后端灰度时 rows.every(...) 拒收整批而丢失 playable / vitals / session。
  // 身份不同的行也分开成批：同一批只能有一份 context，否则会跨账号串数据。
  for (const group of [0, 1, 2]) {
    while (true) {
      const indices: number[] = []
      const rows: Fields[] = []
      let blob: Blob | null = null
      let batchIdentity: string | null = null
      for (let i = 0; i < queue.length; i++) {
        const line = queue[i]
        if (batchGroup(line.event) !== group) continue
        const key = identityKey(line.id)
        if (batchIdentity === null) batchIdentity = key
        else if (key !== batchIdentity) continue
        const payload = {...context, ...identityContext(line.id)}
        const next = new Blob([JSON.stringify({sid, context: payload, rows:[...rows, line.event]})], {type:'application/json'})
        if (next.size > 3900) break
        indices.push(i)
        rows.push(line.event)
        blob = next
      }
      if (!rows.length || !blob || !sendTelemetryPayload('/api/t', blob)) break
      for (let k = indices.length - 1; k >= 0; k--) queue.splice(indices[k], 1)
    }
  }
}

const cacheStatuses=new Map<string,string>()
export function cacheResponse(response:Response) {
  if(!enabled || cacheStatuses.size>=4096)return
  const status=response.headers.get('cf-cache-status')?.toUpperCase()
  if(status && /^(HIT|MISS|BYPASS|EXPIRED|STALE|UPDATING|REVALIDATED|DYNAMIC)$/.test(status))cacheStatuses.set(response.url,status)
}
const resources = new Map<string, PerformanceResourceTiming[]>()
function collect(entries: PerformanceEntry[]) {
  for (const entry of entries as PerformanceResourceTiming[]) {
    const url = new URL(entry.name)
    if (url.origin !== location.origin) continue
    const path = url.pathname
    if (path.startsWith('/api/') && path !== '/api/t') {
      record('api', {ms:entry.duration, api:path.startsWith('/api/feedback')?'feedback':path.includes('login')?'login':'other'})
    }
    if (!/^\/(world|landmarks|textures|basis)\//.test(path)) continue
    const category = /manifest\.json$/.test(path)?'manifest':/\.(glc|trees)$/.test(path)?'chunk':/\.glb$/.test(path)?'landmark':(/\.(basis|ktx2)$/.test(path)||path.startsWith('/basis/'))?'basis':'other'
    const key=category+' '+(cacheStatuses.get(entry.name)??'')
    cacheStatuses.delete(entry.name)
    const list = resources.get(key) ?? []
    if (list.length < 4096) list.push(entry)
    resources.set(key,list)
  }
}
let observer: PerformanceObserver | undefined
function report() {
  if (observer) collect(observer.takeRecords())
  for (const [key,list] of resources) {
    const [category,cfCache]=key.split(' ')
    const times = list.map(e=>e.duration).sort((a,b)=>a-b)
    record('resource',{category,cfCache,count:list.length,bytes:list.reduce((n,e)=>n+e.transferSize,0),
      cache:list.filter(e=>e.transferSize===0).length/list.length,p50:percentile(times,.5),p95:percentile(times,.95)})
  }
  resources.clear()
  flush()
}
if (enabled) {
  const ua = navigator.userAgent
  const nav = navigator as Navigator & {deviceMemory?:number;connection?:{effectiveType:string;rtt:number;downlink:number}}
  Object.assign(context,{device:/Mobile|Android/i.test(ua)?'mobile':'desktop',os:/Android|iPhone|iPad|Windows|Mac OS X|Linux/i.exec(ua)?.[0]??'other',
    browser:/Edg|Firefox|Chrome|Safari/.exec(ua.replace(/.*(Edg\/)/,'$1'))?.[0]??'other',
    cores:nav.hardwareConcurrency,memory:nav.deviceMemory,width:screen.width,height:screen.height,dpr:devicePixelRatio,
    effectiveType:nav.connection?.effectiveType,rtt:nav.connection?.rtt,downlink:Number.isFinite(nav.connection?.downlink)?nav.connection?.downlink:undefined,quality:'default',
    ua:ua.slice(0,180)})
  const compiledSha = typeof __BUILD_SHA__ === 'string' && __BUILD_SHA__ ? __BUILD_SHA__.slice(0, 64) : ''
  if (compiledSha) context.build = compiledSha
  else void fetch('/version.json').then(r=>r.json()).then(v=>{context.build=String(v.sha).slice(0,64)}).catch(()=>{})
  if (typeof PerformanceObserver !== 'undefined' && PerformanceObserver.supportedEntryTypes.includes('resource')) {
    observer = new PerformanceObserver(list=>collect(list.getEntries()))
    observer.observe({type:'resource',buffered:true})
  }
  const navigation = ()=>setTimeout(()=>{
    const n = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming
    if (n) record('navigation',{dns:n.domainLookupEnd-n.domainLookupStart,tcp:(n.secureConnectionStart||n.connectEnd)-n.connectStart,
      tls:n.secureConnectionStart?n.connectEnd-n.secureConnectionStart:0,ttfb:n.responseStart-n.requestStart,dcl:n.domContentLoadedEventEnd,load:n.loadEventEnd})
  },0)
  if (document.readyState==='complete') navigation()
  else addEventListener('load',navigation,{once:true})
  Object.assign(context,visitor())
  const getVitals=vitals()
  const checkpoint=()=>{record('session',{...session!.snapshot(),playMode:getPlayMode()});const values=getVitals();if(Object.keys(values).length)record('vitals',values);report()}
  addEventListener('error',e=>{
    if(isThirdPartyWebViewError(e.error, e.message))return
    if(isCrossOriginScriptError(e))fault('script','',0)
    else fault('error',e.filename,e.lineno,e.error)
  })
  addEventListener('unhandledrejection',e=>{
    if(isExpectedAbort(e.reason)||isThirdPartyWebViewError(e.reason))return
    const info=describeRejectionReason(e.reason)
    if(info.isPlainObject)console.warn('[telemetry] non-Error rejection:',info.summary)
    fault('rejection',info.filename,info.line,e.reason)
  })
  setInterval(report,30000)
  addEventListener('pagehide',checkpoint)
  document.addEventListener('visibilitychange',()=>{if(document.hidden)checkpoint();else session?.sample()})
}
export function identifyWorld(bytes:ArrayBuffer) {
  if (enabled) void crypto.subtle.digest('SHA-256',bytes).then(hash=>{
    context.world=Array.from(new Uint8Array(hash),n=>n.toString(16).padStart(2,'0')).join('')
  })
}
export function instrument(renderer: WebGLRenderer, state:()=>State) {
  // Sentry 不跟着遥测采样开关走：玩法/位置标签和 WebGL 上下文丢失都要记，
  // 否则 VITE_TELEMETRY_SAMPLE_RATE<1 或老浏览器没有 randomUUID 时这些线索会一并丢失。
  setSentryState(state)
  const onContextLost = (event: Event) => {
    // Always prevent default so the browser is allowed to restore the WebGL context even if called standalone.
    event.preventDefault()
    // 上下文丢失多数会自动恢复：只留 breadcrumb，恢复失败时由 main.ts 的看门狗另报一条（IDOK-715 H/9/W）
    breadcrumb('webglContextLost', {
      webgl2: Number(renderer.capabilities.isWebGL2),
      dpr: window.devicePixelRatio,
      drawingBufferWidth: renderer.domElement.width,
      drawingBufferHeight: renderer.domElement.height,
    })
    if (enabled) {
      record('contextLost', { count: 1 })
      fault('webgl')
    }
  }
  const onContextRestored = () => {
    breadcrumb('contextRestored', {
      drawingBufferWidth: renderer.domElement.width,
      drawingBufferHeight: renderer.domElement.height,
    })
  }
  renderer.domElement.addEventListener('webglcontextlost', onContextLost)
  renderer.domElement.addEventListener('webglcontextrestored', onContextRestored)
  if (!enabled) return () => {
    renderer.domElement.removeEventListener('webglcontextlost', onContextLost)
    renderer.domElement.removeEventListener('webglcontextrestored', onContextRestored)
  }
  currentState=state
  context.webgl2=Number(renderer.capabilities.isWebGL2)
  if (!isRendererContextLost(renderer)) {
    const gl=renderer.getContext(), ext=gl.getExtension('WEBGL_debug_renderer_info')
    context.maxTextureSize=gl.getParameter(gl.MAX_TEXTURE_SIZE)
    if(ext) context.gpu=String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL)).replace(/[^\p{L}\p{N} (),.:_+/@\[\]-]/gu,' ').slice(0,160)
  }
  let frames:number[]=[]
  const systems=createSystemWindow()
  setInterval(()=>{
    const s=state()
    const sum=frames.reduce((a,b)=>a+b,0)
    if(!frames.length && (document.hidden||s.mode==='menu'))return
    const heap=(performance as Performance & {memory?:{usedJSHeapSize:number}}).memory?.usedJSHeapSize
    record('window',{fps:sum?frames.length*1000/sum:0,frameP95:percentile(frames.sort((a,b)=>a-b),.95),
      longFrames:frames.filter(ms=>ms>50).length,calls:renderer.info.render.calls,triangles:renderer.info.render.triangles,
      ...renderer.info.memory,chunks:s.chunks,...(heap===undefined?{}:{heap})})
    const p95=systems.summary()
    if(p95)record('systems',p95)
    frames=[]
  },10000)
  return (ms:number,frame?:SystemFrame)=>{
    if(ms>0&&!document.hidden&&frames.length<10000){frames.push(ms);if(frame)systems.push(frame)}
  }
}
