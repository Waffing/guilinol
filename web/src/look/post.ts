import {assertModuleExports,createGuardedChunkLoader,isChunkLoadError,recoverFromChunkError} from '../lib/chunk-recovery'
import * as THREE from 'three'
import {Effect,EffectComposer,RenderPass,EffectPass,BloomEffect,SMAAEffect,SMAAPreset,HueSaturationEffect,BrightnessContrastEffect,BlendFunction} from 'postprocessing'
import {N8AOPostPass} from 'n8ao'
import {type gfxState,sample,type Tier} from './gfx-state'
import {env} from './time'
import {sunShadows} from './sun-shadows'
import {renderWithLabels} from './nameplates'
import {isRendererContextLost,setCompileState} from '../shader-warmup'
import {breadcrumb} from '../sentry'
import {createHighEffectsGuard} from './high-effects-guard'

export class DisplayScenePass extends RenderPass {
  mapping:THREE.ToneMapping=THREE.NeutralToneMapping
  override render(...args:Parameters<RenderPass['render']>){
    const [renderer,input]=args
    if(isRendererContextLost(renderer))return
    if(!input)throw Error('Display scene requires an offscreen target')
    const target=input as THREE.WebGLRenderTarget & {isXRRenderTarget?:boolean}
    const previousTarget=renderer.getRenderTarget()
    const colorSpace=target.texture.colorSpace, mapping=renderer.toneMapping, presentation=target.isXRRenderTarget
    try{
      target.isXRRenderTarget=true;target.texture.colorSpace=renderer.outputColorSpace;renderer.toneMapping=this.mapping
      super.render(...args)
    }finally{
      target.isXRRenderTarget=presentation
      target.texture.colorSpace=colorSpace
      renderer.toneMapping=mapping
      try{renderer.setRenderTarget(previousTarget)}catch{/**/}
    }
  }
}

const nativeTone={neutral:THREE.NeutralToneMapping,agx:THREE.AgXToneMapping,aces:THREE.ACESFilmicToneMapping} as const
function decodeScene(enabled:THREE.Uniform<boolean>){
  return new Effect('DecodeScene',`uniform bool enabled; void mainImage(const in vec4 color,const in vec2 uv,out vec4 result){result=enabled?sRGBTransferEOTF(color):color;}`,{blendFunction:BlendFunction.SRC,uniforms:new Map([['enabled',enabled]])})
}

export function mainPass(renderer:THREE.WebGLRenderer,scene:THREE.Scene,camera:THREE.PerspectiveCamera,light:THREE.DirectionalLight,state:ReturnType<typeof gfxState>){
  // Route QA streams the complete starting scene before its first GPU draw.
  const query = new URLSearchParams(location.search)
  let holdRouteDraw = query.has('verify') && query.has('perfSeed') && query.has('perfHoldDraw')
  if (holdRouteDraw) window.addEventListener('glol:perf-route-ready', () => { holdRouteDraw = false }, {once:true})
  renderer.toneMapping=THREE.NoToneMapping
  const composer=new EffectComposer(renderer,{frameBufferType:THREE.HalfFloatType})
  renderer.autoClear=true
  const shadows=sunShadows(renderer,scene,camera,light)
  // The custom atmosphere uses a placeholder Fog(0,1). N8AO would fade out after one metre.
  const ao=new N8AOPostPass(new THREE.Scene(),camera,1,1)
  if(ao.scene.fog!==null)throw Error('N8AO must consume scene depth without applying Three fog')
  ao.autoDetectTransparency=false;ao.configuration.transparencyAware=false;ao.configuration.gammaCorrection=false
  const bloom=new BloomEffect({mipmapBlur:true}), glow=new EffectPass(camera,bloom)
  const scenePass=new DisplayScenePass(scene,camera)
  const decode=new EffectPass(camera,decodeScene(new THREE.Uniform(true))), decodeInGrade=new THREE.Uniform(false)
  const saturation=new HueSaturationEffect(), contrast=new BrightnessContrastEffect()
  const speedMps=new THREE.Uniform(-1)
  const film=new Effect('StreetFilm',`uniform float speedMps;
    void mainImage(const in vec4 color,const in vec2 uv,out vec4 result){
      result=color;
      if(speedMps<0.)return;
      vec2 centered=uv*2.-1.;
      float edge=smoothstep(.32,1.65,dot(centered,centered));
      float grain=fract(52.9829189*fract(dot(gl_FragCoord.xy,vec2(.06711056,.00583715))+fract(time*7.3)))-.5;
      result.rgb*=1.-.09*edge+.023*grain;
      float strength=smoothstep(4.,22.,speedMps);
      if(strength>0. && edge>0.){
        float angle=atan(centered.y,centered.x);
        float stripe=smoothstep(.92,1.,sin(angle*78.+sin(angle*19.)));
        float pulse=smoothstep(-.6,.8,sin(length(centered)*22.-time*12.+sin(angle*19.)));
        result.rgb+=vec3(.027*stripe*pulse*edge*strength);
      }
    }`,{blendFunction:BlendFunction.SRC,uniforms:new Map([['speedMps',speedMps]])})
  const grade=new EffectPass(camera,decodeScene(decodeInGrade),saturation,contrast,film), aa=new EffectPass(camera,new SMAAEffect({preset:SMAAPreset.LOW}))
  for(const pass of [scenePass,decode,ao,glow,grade,aa])composer.addPass(pass)
  type High=ReturnType<typeof import('./gfx-high').highEffects>
  // Guard gfx-high pass attachment against WebGL context loss (IDOK-784):
  // discard results that arrive mid-loss, reload on webglcontextrestored, and degrade to low on hard failure.
  const highGuard=createHighEffectsGuard<High,EffectPass>({
    composer,
    contextLost:()=>isRendererContextLost(renderer),
    passes:loaded=>[[loaded.rays,()=>composer.passes.indexOf(glow)],[loaded.focus,()=>composer.passes.indexOf(aa)]],
    resetLoader:()=>highLoader.reset(),
    reloadHigh:()=>{highLoader.maybeLoad()},
    isHighRequested:()=>state.quality==='high',
    onDiscarded(stage){breadcrumb('gfx',{event:'high_discarded_context_lost',stage})},
    onAttached(){breadcrumb('gfx',{event:'high_attached'})},
    onFallbackLow(error){
      console.warn('High effects unavailable',error)
      breadcrumb('gfx',{event:'high_attach_failed',message:error instanceof Error?error.message:String(error)})
      if(state.quality!=='low')state.select('low')
      if(typeof dispatchEvent==='function'&&typeof CustomEvent==='function'){
        dispatchEvent(new CustomEvent('walk:toast',{detail:{text:'高画质光影加载失败，已降级为低画质 · 点「视野」可调',ms:4200}}))
      }
    },
  })
  const highLoader=createGuardedChunkLoader({
    async load(){
      const mod=await import('./gfx-high')
      return assertModuleExports<typeof import('./gfx-high')>(mod,'./gfx-high',['highEffects']).highEffects(light,camera)
    },
    onLoaded(loaded){highGuard.onLoaded(loaded)},
    onChunkError(error){
      // recoverFromChunkError only checks /version.json and updates DOM/toast; it never touches renderer/composer.
      void recoverFromChunkError(error,{force:true})
    },
    onError(error){
      if(isChunkLoadError(error))console.warn('High effects unavailable',error)
      else highGuard.onLoadError(error,false)
    },
  })
  renderer.domElement?.addEventListener?.('webglcontextrestored',()=>{highGuard.onContextRestored()})
  let lastTier:Tier|undefined, width=0,height=0,config=state.config,hour=NaN,options=sample(config,env.hour),density=-1
  const direct=()=>state.quality==='low'&&(state.direct||(!options.ao.lowEnabled&&options.saturation===1&&options.contrast===1))
  // IDOK-781: warm-ups compile with the tone mapping the scene is drawn with below (the direct path and
  // DisplayScenePass both set it only for the scene draw), so their programs are the ones the frame uses.
  setCompileState(renderer,compile=>{
    const previous=renderer.toneMapping
    renderer.toneMapping=direct()?nativeTone[state.direct?'neutral':options.toneMapping]:nativeTone[options.toneMapping]
    try{compile()}finally{renderer.toneMapping=previous}
  })
  return {render(focus:THREE.Vector3,cabin=false,movementSpeed=0){
    if(holdRouteDraw || isRendererContextLost(renderer))return 0
    const canvas=renderer.domElement
    if(canvas.width!==width||canvas.height!==height){width=canvas.width;height=canvas.height;const ratio=renderer.getPixelRatio();composer.setSize(width/ratio,height/ratio,false)}
    if(config!==state.config||Math.abs(hour-env.hour)>.01||!Number.isFinite(hour)){config=state.config;hour=env.hour;options=sample(config,hour)}
    const quality=state.quality
    speedMps.value=quality==='low'?-1:Math.abs(movementSpeed)
    if(direct()){
      shadows(quality,options.shadow,focus)
      renderer.toneMapping=nativeTone[state.direct?'neutral':options.toneMapping]
      renderer.toneMappingExposure=env.exposure*(state.direct?1:options.exposure)
      try{renderer.render(scene,camera)}finally{renderer.toneMapping=THREE.NoToneMapping}
      return 0
    }
    if(highGuard.awaitingRestore)highGuard.onContextRestored()
    if(quality==='high')highLoader.maybeLoad()
    const high=highGuard.high
    if(lastTier!==quality){
      lastTier=quality;ao.configuration.halfRes=quality!=='high';ao.setQualityMode(quality==='high'?'Low':'Performance')
      if(quality==='low'){ao.configuration.aoSamples=4;ao.configuration.denoiseIterations=1}
    }
    ao.enabled=quality==='low'?options.ao.lowEnabled:options.ao.enabled;ao.configuration.intensity=options.ao.intensity;ao.configuration.aoRadius=options.ao.radius
    glow.enabled=quality!=='low'&&options.bloom.enabled;bloom.intensity=options.bloom.intensity;bloom.luminanceMaterial.threshold=options.bloom.threshold
    scenePass.mapping=nativeTone[options.toneMapping]
    saturation.saturation=options.saturation-1;contrast.contrast=options.contrast-1
    renderer.toneMappingExposure=env.exposure*options.exposure
    const casters=shadows(quality,options.shadow,focus,cabin)
    if(high){
      high.rays.enabled=quality==='high'&&light.castShadow&&options.godrays.enabled&&env.sunUp>0
      const next=Math.round(options.godrays.intensity*env.sunUp*1000)/1000
      if(next!==density){density=next;high.scattering.value=next/512}
      high.focus.enabled=quality==='high'&&options.dof.enabled;high.dof.bokehScale=options.dof.bokeh;high.dof.cocMaterial.focusRange=options.dof.focusRange
    }
    renderer.autoClear=false
    decode.enabled=ao.enabled||glow.enabled||!!high?.rays.enabled
    decodeInGrade.value=!decode.enabled
    aa.enabled=quality!=='low'&&(decode.enabled||light.castShadow||!!high?.focus.enabled||options.saturation!==1||options.contrast!==1)
    grade.renderToScreen=!aa.enabled
    try{renderWithLabels(renderer,camera,ao.depthTexture,()=>composer.render())}finally{renderer.autoClear=true}
    return casters
  }}
}
