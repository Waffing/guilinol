import type {Camera,Object3D,Scene,WebGLRenderer} from 'three'

type Program=NonNullable<WebGLRenderer['info']['programs']>[number]
type Pending={resolve:()=>void,reject:(error:unknown)=>void,promise:Promise<void>}
type QueueState={
  enqueue:(program:Program)=>Promise<void>|undefined
  invalidate:()=>void
}

export function isRendererContextLost(renderer:WebGLRenderer|null|undefined):boolean{
  if(!renderer||typeof renderer.getContext!=='function')return false
  try{
    const gl=renderer.getContext()
    if(!gl)return true
    if(typeof gl.isContextLost==='function'&&gl.isContextLost())return true
    if(typeof gl.getContextAttributes==='function'&&gl.getContextAttributes()===null)return true
    return false
  }catch{
    return true
  }
}

export type RenderLoopCallback=(now:number)=>void
export interface WebGLContextGuard{
  readonly lost:boolean
  readonly lostCount:number
  readonly restoredCount:number
  setLoop:(callback:RenderLoopCallback|null)=>void
  dispose:()=>void
}

export function createWebGLContextGuard(
  renderer:Pick<WebGLRenderer,'domElement'|'setAnimationLoop'|'getContext'>,
  hooks:{onLost?:()=>void;onRestored?:(hasLoop:boolean)=>void;onLoopStopped?:()=>void}={},
):WebGLContextGuard{
  let lost=isRendererContextLost(renderer as WebGLRenderer)
  let lostCount=0
  let restoredCount=0
  let activeLoop:RenderLoopCallback|null=null
  const handleLost=(event:Event)=>{
    event.preventDefault()
    lost=true
    lostCount++
    invalidateShaderWarmup(renderer as WebGLRenderer)
    renderer.setAnimationLoop(null)
    hooks.onLost?.()
  }
  const handleRestored=()=>{
    lost=false
    restoredCount++
    invalidateShaderWarmup(renderer as WebGLRenderer)
    hooks.onRestored?.(activeLoop!==null)
    if(activeLoop&&!isRendererContextLost(renderer as WebGLRenderer)){
      renderer.setAnimationLoop(activeLoop)
    }
  }
  renderer.domElement?.addEventListener?.('webglcontextlost',handleLost)
  renderer.domElement?.addEventListener?.('webglcontextrestored',handleRestored)
  return {
    get lost(){return lost||isRendererContextLost(renderer as WebGLRenderer)},
    get lostCount(){return lostCount},
    get restoredCount(){return restoredCount},
    setLoop(callback){
      activeLoop=callback
      const unavailable=lost||isRendererContextLost(renderer as WebGLRenderer)
      renderer.setAnimationLoop(unavailable?null:callback)
      if(!callback&&!unavailable)hooks.onLoopStopped?.()
    },
    dispose(){
      renderer.domElement?.removeEventListener?.('webglcontextlost',handleLost)
      renderer.domElement?.removeEventListener?.('webglcontextrestored',handleRestored)
    },
  }
}

function reflectionQueue(renderer:WebGLRenderer):QueueState{
  const complete=new WeakSet<Program>(),pending=new Map<Program,Pending>()
  let scheduled=false,rafId=0
  const invalidate=()=>{
    if(rafId&&typeof cancelAnimationFrame==='function')cancelAnimationFrame(rafId)
    rafId=0
    for(const job of pending.values())job.resolve()
    pending.clear()
    scheduled=false
  }
  renderer.domElement?.addEventListener?.('webglcontextlost',invalidate)
  function slice(){
    rafId=0
    if(isRendererContextLost(renderer)){invalidate();return}
    const deadline=performance.now()+8
    for(const [program,job] of pending){
      if(isRendererContextLost(renderer)){invalidate();return}
      try{
        const programs=renderer.info?.programs
        if(program&&Array.isArray(programs)&&programs.includes(program)){
          const readyFn=(program as Program&{isReady?:()=>boolean}).isReady
          if(typeof readyFn==='function'&&!readyFn.call(program))continue
          if(typeof program.getUniforms==='function')program.getUniforms()
          if(typeof program.getAttributes==='function')program.getAttributes()
          complete.add(program)
        }
        job.resolve()
      }catch(error){
        if(isRendererContextLost(renderer)){invalidate();return}
        job.reject(error)
      }
      pending.delete(program)
      if(performance.now()>=deadline)break
    }
    scheduled=pending.size>0
    if(scheduled)rafId=requestAnimationFrame(slice)
  }
  const enqueue=(program:Program)=>{
    if(!program||isRendererContextLost(renderer)||complete.has(program))return
    if(!pending.has(program)){
      let resolve!:()=>void,reject!:(error:unknown)=>void
      const promise=new Promise<void>((ok,fail)=>{resolve=ok;reject=fail})
      pending.set(program,{promise,resolve,reject})
      if(!scheduled){scheduled=true;rafId=requestAnimationFrame(slice)}
    }
    return pending.get(program)?.promise
  }
  return {enqueue,invalidate}
}
const queues=new WeakMap<WebGLRenderer,QueueState>()
export type WarmBudget={signal:AbortSignal,progress:()=>void}

/** Runs `compile` with the renderer in the state the scene is really drawn in. */
export type CompileState=(compile:()=>void)=>void
const compileStates=new WeakMap<WebGLRenderer,CompileState>()
/**
 * IDOK-781: three.js keys a program on the renderer state at compile time (tone mapping among others). The
 * display pass draws the scene with a tone mapping the bare renderer does not carry, so a warm-up compiled in
 * the bare state built programs the frame never used, and the first live frame linked every real one
 * synchronously. The display pass
 * registers its state here and every warm-up compiles inside it.
 */
export function setCompileState(renderer:WebGLRenderer,state:CompileState|null){
  if(state)compileStates.set(renderer,state)
  else compileStates.delete(renderer)
}

export function invalidateShaderWarmup(renderer:WebGLRenderer|null|undefined){
  if(!renderer)return
  const state=queues.get(renderer)
  if(state){state.invalidate();queues.delete(renderer)}
}

export function shouldWarmLanding(reason:string,touch:boolean,parallelCompile:boolean){
  return reason!=='flight'||!touch||parallelCompile
}

export function landingWarmBudget(start:number){
  const stop=new AbortController(),end=start+120_000
  let timer:number
  function progress(){
    clearTimeout(timer)
    const remaining=end-performance.now()
    if(remaining<=0)stop.abort()
    else if(!stop.signal.aborted)timer=window.setTimeout(()=>stop.abort(),Math.min(3000,remaining))
  }
  progress()
  return {signal:stop.signal,progress,dispose(){clearTimeout(timer);stop.abort()}}
}

export async function warmShaders(renderer:WebGLRenderer,root:Object3D,camera:Camera,scene:Scene,budget?:WarmBudget){
  if(budget?.signal.aborted||isRendererContextLost(renderer))return
  if(typeof renderer.compile==='function'){
    const compile=()=>{renderer.compile(root,camera,scene)},state=compileStates.get(renderer)
    if(state)state(compile);else compile()
  }
  if(budget?.signal.aborted||isRendererContextLost(renderer))return
  let state=queues.get(renderer)
  if(!state){state=reflectionQueue(renderer);queues.set(renderer,state)}
  const seen=new Set<Program>()
  do{
    if(isRendererContextLost(renderer))break
    const batch=(renderer.info?.programs??[]).filter((program):program is Program=>Boolean(program)&&!seen.has(program))
    if(!batch.length)break
    for(const program of batch)seen.add(program)
    await Promise.all(batch.map(async program=>{await state!.enqueue(program);budget?.progress()}))
  }while(root===scene&&!budget?.signal.aborted&&!isRendererContextLost(renderer))
}
