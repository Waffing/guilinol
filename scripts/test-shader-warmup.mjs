import assert from 'node:assert/strict'
import {test} from 'node:test'
import {createWebGLRestoreWatchdog} from '../web/src/lib/webgl-recovery.ts'
import {createWebGLContextGuard,invalidateShaderWarmup,isRendererContextLost,landingWarmBudget,shouldWarmLanding,warmShaders} from '../web/src/shader-warmup.ts'

test('manual touch landing need not wait for synchronous shader compilation',()=>{
  assert.equal(shouldWarmLanding('flight',true,false),false)
  assert.equal(shouldWarmLanding('flight',true,true),true)
  assert.equal(shouldWarmLanding('flight',false,false),true)
  assert.equal(shouldWarmLanding('solo',true,false),true)
})

test('landing warm-up renews on progress but never beyond the landing cap',t=>{
  let now=89_000
  t.mock.timers.enable({apis:['setTimeout']})
  t.mock.method(performance,'now',()=>now)
  globalThis.window=globalThis
  const advance=ms=>{now+=ms;t.mock.timers.tick(ms)}
  try{
    const budget=landingWarmBudget(0)
    for(let step=0;step<15;step++){advance(2000);budget.progress();assert.equal(budget.signal.aborted,false)}
    advance(1000);assert.equal(budget.signal.aborted,true)
    const stalled=landingWarmBudget(now)
    advance(3000);assert.equal(stalled.signal.aborted,true)
    assert.equal(landingWarmBudget(0).signal.aborted,true)
  }finally{delete globalThis.window}
})

test('concurrent warmups share a budget, skip retired programs and wait for link readiness',async()=>{
  const frames=[],calls=[]
  let now=0,ready=false
  const frame=()=>{assert.equal(frames.length,1);frames.shift()()}
  const program=(name,isReady=()=>true)=>({isReady,getUniforms(){calls.push(name);now+=8},getAttributes(){}})
  const first=program('first'),late=program('late',()=>ready),retired=program('retired')
  const scene={},renderer={info:{programs:[first,late,retired]},compile:()=>{}}
  const clock=Object.getOwnPropertyDescriptor(globalThis,'performance')
  Object.defineProperty(globalThis,'performance',{configurable:true,value:{now:()=>now}})
  globalThis.requestAnimationFrame=callback=>frames.push(callback)
  try{
    const work=Promise.all([warmShaders(renderer,{}, {},scene),warmShaders(renderer,scene,{},scene)])
    await Promise.resolve();renderer.info.programs.pop()
    frame();assert.deepEqual(calls,['first']);frame();assert.deepEqual(calls,['first'])
    ready=true;frame();await work;assert.deepEqual(calls,['first','late'])
    await warmShaders(renderer,scene,{},scene);assert.equal(frames.length,0)
  }finally{Object.defineProperty(globalThis,'performance',clock);delete globalThis.requestAnimationFrame}
})

test('warmShaders bails on lost WebGL context, skips invalid programs, and clears cache on invalidate',async()=>{
  const frames=[],calls=[]
  let lost=false,compileCalls=0
  const listeners=new Map()
  const program=(name)=>({isReady:()=>true,getUniforms(){calls.push(name)},getAttributes(){}})
  const p1=program('p1'),p2=program('p2')
  const scene={}
  const renderer={
    domElement:{addEventListener(type,fn){listeners.set(type,fn)}},
    getContext:()=>({isContextLost:()=>lost}),
    info:{programs:[undefined,p1]},
    compile:()=>{compileCalls++},
  }
  let nextId=1
  const pendingFrames=new Map()
  globalThis.requestAnimationFrame=callback=>{const id=nextId++;pendingFrames.set(id,callback);return id}
  globalThis.cancelAnimationFrame=id=>{pendingFrames.delete(id)}
  try{
    // Already lost context: skip compile and reflection completely.
    lost=true
    assert.equal(isRendererContextLost(renderer),true)
    await warmShaders(renderer,scene,{},scene)
    assert.equal(compileCalls,0)
    assert.equal(pendingFrames.size,0)

    // Restored context: compile runs, undefined program entry is skipped, context lost mid-flight cancels rAF & resolves cleanly.
    lost=false
    const pending=warmShaders(renderer,scene,{},scene)
    assert.equal(compileCalls,1)
    assert.equal(pendingFrames.size,1)
    lost=true
    listeners.get('webglcontextlost')?.()
    await pending
    assert.equal(pendingFrames.size,0)
    assert.deepEqual(calls,[])

    // After invalidate + context restored, new programs compile and reflect cleanly.
    lost=false
    invalidateShaderWarmup(renderer)
    renderer.info.programs=[p2]
    const next=warmShaders(renderer,scene,{},scene)
    for(const [id,cb] of [...pendingFrames]){pendingFrames.delete(id);cb()}
    await next
    assert.deepEqual(calls,['p2'])
  }finally{delete globalThis.requestAnimationFrame;delete globalThis.cancelAnimationFrame}
})

test('createWebGLContextGuard pauses and resumes opening and main loops without deadlocking',()=>{
  const listeners=new Map()
  let lost=false,currentLoop=null,lostCount=0,restoredCount=0
  const renderer={
    domElement:{
      addEventListener(type,fn){listeners.set(type,fn)},
      removeEventListener(type){listeners.delete(type)},
    },
    getContext:()=>({isContextLost:()=>lost}),
    setAnimationLoop(cb){currentLoop=cb},
  }
  const guard=createWebGLContextGuard(renderer,{
    onLost(){lostCount++},
    onRestored(hasLoop){assert.equal(hasLoop,restoredCount===0);restoredCount++},
  })
  const openingLoop=()=>{}
  const mainLoop=()=>{}

  // Context lost during presentOpening() pauses loop; restore resumes openingLoop so presentOpening() resolves.
  guard.setLoop(openingLoop)
  assert.equal(currentLoop,openingLoop)
  let prevented=false
  lost=true
  listeners.get('webglcontextlost')?.({preventDefault(){prevented=true}})
  assert.equal(prevented,true)
  assert.equal(guard.lost,true)
  assert.equal(currentLoop,null)
  assert.equal(lostCount,1)

  lost=false
  listeners.get('webglcontextrestored')?.()
  assert.equal(guard.lost,false)
  assert.equal(currentLoop,openingLoop)
  assert.equal(restoredCount,1)

  // Transition to mainLoop, then freeze (setLoop(null)): context restore must NOT restart frozen loop.
  guard.setLoop(mainLoop)
  assert.equal(currentLoop,mainLoop)
  guard.setLoop(null)
  lost=true
  listeners.get('webglcontextlost')?.({preventDefault(){}})
  lost=false
  listeners.get('webglcontextrestored')?.()
  assert.equal(currentLoop,null)
  assert.equal(guard.lostCount,2)
  assert.equal(guard.restoredCount,2)
  guard.dispose()
})

test('stopping the restored opening loop before its first frame cancels the watchdog', context=>{
  context.mock.timers.enable({apis:['setTimeout']})
  const canvas=new EventTarget()
  const watchdog=createWebGLRestoreWatchdog({getQuality:()=>'low',getDpr:()=>1,
    reload:()=>assert.fail('unexpected reload'),onManualFallback:()=>assert.fail('unexpected timeout')})
  const guard=createWebGLContextGuard({domElement:canvas,getContext:()=>({isContextLost:()=>false}),setAnimationLoop(){}},{
    onLost:()=>watchdog.onLost(),onRestored:hasLoop=>assert.equal(hasLoop,true),
    onLoopStopped:()=>watchdog.onRestored(),
  })
  guard.setLoop(()=>assert.fail('opening must not draw again'))
  canvas.dispatchEvent(new Event('webglcontextlost',{cancelable:true}))
  canvas.dispatchEvent(new Event('webglcontextrestored'))
  assert.equal(watchdog.waiting,true)
  guard.setLoop(null)
  context.mock.timers.tick(9000)
  assert.equal(watchdog.lastReport?.action,'restored')
  guard.dispose()
})

test('water.renderMirror skips safely on lost WebGL context and resetWaterMirror clears cache without replacing RT', async () => {
  const THREE = await import('three')
  const { renderMirror, resetWaterMirror, waterMaterial } = await import('../web/src/look/water.ts')
  let renderCalls = 0
  let lost = true
  const mockRenderer = {
    getContext: () => ({ isContextLost: () => lost }),
    getDrawingBufferSize: (out) => { out.set(1280, 720); return out },
    getRenderTarget: () => null,
    setRenderTarget() {},
    setClearColor() {},
    clear() {},
    render() { renderCalls++ },
  }
  const scene = new THREE.Scene()
  const cam = new THREE.PerspectiveCamera()
  renderMirror(mockRenderer, scene, cam, 150, true, true)
  assert.equal(renderCalls, 0)

  const prevTex = waterMaterial.uniforms.tMirror.value
  waterMaterial.uniforms.uMirrorReady.value = 1
  resetWaterMirror()
  assert.equal(waterMaterial.uniforms.tMirror.value, prevTex)
  assert.equal(waterMaterial.uniforms.uMirrorReady.value, 0)
})

test('warm-ups compile inside the display state the scene is drawn in (IDOK-781)',async()=>{
  const {setCompileState}=await import('../web/src/shader-warmup.ts')
  const seen=[]
  const renderer={toneMapping:0,info:{programs:[]},compile(){seen.push(renderer.toneMapping)}}
  await warmShaders(renderer,{},{},{})
  setCompileState(renderer,compile=>{const previous=renderer.toneMapping;renderer.toneMapping=7;try{compile()}finally{renderer.toneMapping=previous}})
  await warmShaders(renderer,{},{},{})
  assert.equal(renderer.toneMapping,0,'display state is restored after the compile')
  setCompileState(renderer,null)
  await warmShaders(renderer,{},{},{})
  assert.deepEqual(seen,[0,7,0])
})

test('IDOK-784: isRendererContextLost treats null getContext() and null getContextAttributes() as lost', () => {
  assert.equal(isRendererContextLost(null), false)
  assert.equal(isRendererContextLost({ getContext: () => null }), true)
  assert.equal(isRendererContextLost({ getContext: () => ({ isContextLost: () => true, getContextAttributes: () => ({ alpha: true }) }) }), true)
  assert.equal(isRendererContextLost({ getContext: () => ({ isContextLost: () => false, getContextAttributes: () => null }) }), true)
  assert.equal(isRendererContextLost({ getContext: () => ({ isContextLost: () => false, getContextAttributes: () => ({ alpha: true }) }) }), false)
  assert.equal(isRendererContextLost({ getContext: () => { throw new Error('gone') } }), true)
})
