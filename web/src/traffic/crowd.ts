import {backgroundSlot} from '../after-entry'
import {touchUi} from '../ui/input-mode'
import {mainDetail} from '../look/mirror-layer'
import {clampOutsideShizijieNoPedZone} from '../shizijie-zone.ts'
import * as THREE from 'three'
import {clone} from 'three/addons/utils/SkeletonUtils.js'
import {mergeGeometries} from 'three/addons/utils/BufferGeometryUtils.js'
import {browNames, eyeNames, faceNames, hairStyles, looks, type Avatar} from '../../../lib/avatar'
import {avatar as figure} from '../look/avatar'
import {blendPasserbyWeights, syncPasserbyActions} from './crowd-anim'
export {blendPasserbyWeights, syncPasserbyActions}

// IDOK-229 路人: pedestrians near the camera are drawn with the same rigged character, face/hair system
// and starter looks as players, and actually walk (walk clip, stride matched to their speed). Far
// pedestrians stay in the traffic BatchedMesh as one-draw stand-ins.

type Walker = {x:number,y:number,z:number,yaw:number,speed:number,scale:number,down:number,kind:string,leaving:boolean,squeeze?:number,laneCompliant?:boolean,encroachmentKind?:string}
export type PasserbyTemplate = {scene:THREE.Object3D,clips:THREE.AnimationClip[]}
type Template = PasserbyTemplate
/** One cloned passer-by and its walk/idle clips. */
export type PasserbyGait = {instance:THREE.Object3D,mixer:THREE.AnimationMixer,walk?:THREE.AnimationAction,idle?:THREE.AnimationAction,moving:boolean,walkWeight:number}
type View = PasserbyGait&{root:THREE.Group,template:number,placed:boolean,lastGx:number,lastGz:number,lastGy:number,groundAcc:number,animAcc:number}

import {
  CROWD_THINNING_KEY,
  getCrowdThinningZones,
  selectCrowdWalkers,
  setCrowdThinningZone,
  type CrowdThinningZone,
} from './crowd-thinning.ts'
export {
  CROWD_THINNING_KEY,
  getCrowdThinningZones,
  selectCrowdWalkers,
  setCrowdThinningZone,
  type CrowdThinningZone,
}

// Street mix — present-day casual first; uniforms/office are a minority.
const LOOK_WEIGHTS:Record<(typeof looks)[number],number>={basic:5,sport:8,outdoor:9,chinese:6,office:4,campus:3,
  hoodie:6,shell:6,denim:6,plaid:5,knit:5,track:5}
const STRIDE=1.65 // m/s the walk clip is authored for (pipeline/avatar_walk.py)

function weighted<T extends string>(table:Record<T,number>,u:number){
  const entries=Object.entries(table) as [T,number][]
  let total=0;for(const [,w] of entries)total+=w
  u*=total;for(const [key,w] of entries){if((u-=w)<0)return key}
  return entries[entries.length-1][0]
}

// IDOK-253 年龄段：学生 / 青年 / 中年 / 老人，各自的穿搭、发型、身高和体态不同，男女各半。
export type Age='student'|'young'|'middle'|'elder'
type Profile={w:number,looks:Partial<Record<(typeof looks)[number],number>>,hair:{m:string[],f:string[]},height:[number,number],girth:number,hairTint?:string[]}
export const AGE_PROFILES:Record<Age,Profile>={
  student:{w:2,looks:{campus:6,track:3,sport:3,hoodie:2},hair:{m:['m_buzz','m_crop','m_fade'],f:['f_pony','f_bangs','f_bun']},height:[.86,.93],girth:.96},
  young:{w:4,looks:{hoodie:5,shell:4,denim:5,plaid:4,sport:3,track:3,basic:2,knit:2},hair:{m:['m_crop','m_perm','m_fade','m_mullet','m_part'],f:['f_long','f_pony','f_lob','f_wolf','f_bangs']},height:[.98,1.04],girth:1},
  middle:{w:3,looks:{office:5,basic:4,knit:3,plaid:3,outdoor:4,chinese:2},hair:{m:['m_part','m_crop','m_buzz'],f:['f_lob','f_bun','f_long']},height:[.96,1.01],girth:1.07},
  elder:{w:2,looks:{chinese:5,knit:4,basic:3,outdoor:3},hair:{m:['m_buzz','m_crop','m_part'],f:['f_bun','f_lob']},height:[.92,.97],girth:1.05,hairTint:['#8d8a84','#b3afa7','#d3d0c8']},
}

export function randomPasserby(random:()=>number,age?:Age):Avatar&{age:Age,height:number,girth:number,hairTint?:string}{
  const r=(n:number)=>Math.floor(random()*n)
  age??=weighted(Object.fromEntries(Object.entries(AGE_PROFILES).map(([key,p])=>[key,p.w])) as Record<Age,number>,random())
  const profile=AGE_PROFILES[age],body=random()<.5?'m':'f'
  const look=weighted(profile.looks as Record<(typeof looks)[number],number>,random())
  const styles=profile.hair[body].filter(name=>(hairStyles[body] as readonly string[]).includes(name))
  const [lo,hi]=profile.height
  return {v:1,body,skin:[0,1,1,2,2,2,3,3,4][r(9)],face:r(faceNames.length),brows:r(browNames.length),eyes:r(eyeNames.length),
    hair:(styles[r(styles.length)]??hairStyles[body][0]) as Avatar['hair'],hairColor:[0,0,0,1,1,2,3][r(7)],look,createdAt:1,
    age,height:(lo+random()*(hi-lo))*(body==='f'?.96:1),girth:profile.girth,hairTint:profile.hairTint?.[r(profile.hairTint.length)]}
}

const BACKPACK_PALETTES = [
  {body: 0x3e4a55, trim: 0x263038, accent: 0xd8d5cd},
  {body: 0x2f5d7c, trim: 0x1e3d52, accent: 0xe6b23a},
  {body: 0x7a3b35, trim: 0x4f2420, accent: 0xe9e6de},
  {body: 0x3f5a4c, trim: 0x26382f, accent: 0xd8cab0},
] as const

function roundedRectShape(w: number, h: number, r: number): THREE.Shape {
  const hw = w * 0.5, hh = h * 0.5, rad = Math.min(r, hw * 0.45, hh * 0.45)
  const s = new THREE.Shape()
  s.moveTo(-hw + rad, -hh)
  s.lineTo(hw - rad, -hh)
  s.quadraticCurveTo(hw, -hh, hw, -hh + rad)
  s.lineTo(hw, hh - rad)
  s.quadraticCurveTo(hw, hh, hw - rad, hh)
  s.lineTo(-hw + rad, hh)
  s.quadraticCurveTo(-hw, hh, -hw, hh - rad)
  s.lineTo(-hw, -hh + rad)
  s.quadraticCurveTo(-hw, -hh, -hw + rad, -hh)
  return s
}

/** Builds a rounded, multi-segment low-poly student backpack (1 merged mesh / 1 draw call, zero BoxGeometry). */
function createRoundedBackpack(paletteIdx: number): THREE.Mesh {
  const pal = BACKPACK_PALETTES[paletteIdx % BACKPACK_PALETTES.length]
  const rawParts: THREE.BufferGeometry[] = []
  const push = (geom: THREE.BufferGeometry, hex: number) => {
    const g = geom.index ? geom.toNonIndexed() : geom
    if (g !== geom) geom.dispose()
    g.deleteAttribute('uv')
    if (!g.attributes.normal) g.computeVertexNormals()
    const count = g.attributes.position.count
    const c = new THREE.Color(hex), arr = new Float32Array(count * 3)
    for (let i = 0; i < count; i++) c.toArray(arr, i * 3)
    g.setAttribute('color', new THREE.BufferAttribute(arr, 3))
    rawParts.push(g)
  }

  const main = new THREE.ExtrudeGeometry(roundedRectShape(0.24, 0.31, 0.055), {
    depth: 0.075, steps: 1, bevelEnabled: true, bevelThickness: 0.024, bevelSize: 0.02, bevelSegments: 2, curveSegments: 3,
  })
  main.translate(0, 0.01, 0.145)
  push(main, pal.body)

  const pocket = new THREE.ExtrudeGeometry(roundedRectShape(0.18, 0.14, 0.036), {
    depth: 0.025, steps: 1, bevelEnabled: true, bevelThickness: 0.014, bevelSize: 0.012, bevelSegments: 1, curveSegments: 2,
  })
  pocket.translate(0, -0.055, 0.232)
  push(pocket, pal.trim)

  const clasp = new THREE.CapsuleGeometry(0.012, 0.09, 2, 5)
  clasp.rotateZ(Math.PI / 2)
  clasp.translate(0, 0.018, 0.254)
  push(clasp, pal.accent)

  const handle = new THREE.TorusGeometry(0.032, 0.009, 4, 8, Math.PI)
  handle.translate(0, 0.19, 0.175)
  push(handle, pal.trim)

  for (const s of [-1, 1]) {
    // Full over-shoulder strap contour hugging attach_torso chest/coat shoulders cleanly
    const strapCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(s * 0.092, 0.145, 0.132),
      new THREE.Vector3(s * 0.118, 0.355, 0.068),
      new THREE.Vector3(s * 0.125, 0.405, -0.032),
      new THREE.Vector3(s * 0.124, 0.340, -0.136),
      new THREE.Vector3(s * 0.138, 0.155, -0.124),
      new THREE.Vector3(s * 0.144, -0.025, 0.012),
      new THREE.Vector3(s * 0.105, -0.105, 0.128),
    ])
    push(new THREE.TubeGeometry(strapCurve, 18, 0.017, 6, false), pal.trim)
  }

  const merged = mergeGeometries(rawParts)!
  for (const g of rawParts) g.dispose()
  const mat = new THREE.MeshStandardMaterial({vertexColors: true, roughness: 0.86, flatShading: true})
  const mesh = new THREE.Mesh(merged, mat)
  mesh.name = 'passer-by backpack'
  return mesh
}

/** One street passer-by model: rigged character with its age look (hair tint, height and girth, student backpack). The street crowd and 小香港 B1 both build theirs here. */
export async function buildPasserby(look:ReturnType<typeof randomPasserby>,random:()=>number,warm?:(root:THREE.Object3D)=>Promise<void>):Promise<PasserbyTemplate>{
  const mod=await import('../walk/character')
  await backgroundSlot()
  const model=await mod.previewCharacter(look)
  const hairMesh=model.scene.userData.creatorHair as THREE.Object3D|undefined
  model.scene.userData={}
  // 老人白发 / 花白：发型网格的顶点色是相对底色的比例，换底色即可
  if(look.hairTint)hairMesh?.traverse(node=>{if(node instanceof THREE.Mesh)(node.material as THREE.MeshStandardMaterial).color.set(look.hairTint!)})
  // 身高与体型：绕脚底缩放（角色原点在脚底），不改贴地
  model.scene.scale.set(look.girth*look.height,look.height,look.girth*look.height)
  if(look.age==='student'){
    const torso=model.scene.getObjectByName('attach_torso')
    if(torso)torso.add(createRoundedBackpack(Math.floor(random()*BACKPACK_PALETTES.length)))
  }
  await warm?.(model.scene)
  return {scene:model.scene,clips:model.animations}
}

/** Clones a passer-by with walk and idle clips at random phases, already posed (never the bind T-pose). */
export function passerbyInstance(t:PasserbyTemplate,speed:number,phaseRandom=Math.random):PasserbyGait{
  const instance=clone(t.scene)
  const mixer=new THREE.AnimationMixer(instance)
  const clip=(name:string)=>t.clips.find(item=>item.name===name)
  const walkClip=clip(figure.clips.walk),idleClip=clip(figure.clips.idle)
  const walk=walkClip?mixer.clipAction(walkClip):undefined,idle=idleClip?mixer.clipAction(idleClip):undefined
  const moving=speed>.15
  const walkWeight=moving?1:0
  if(walk){
    walk.reset().setLoop(THREE.LoopRepeat,Infinity)
    walk.setEffectiveTimeScale(THREE.MathUtils.clamp(speed/STRIDE,.45,1.25))
    walk.time=phaseRandom()*walk.getClip().duration
  }
  if(idle){
    idle.reset().setLoop(THREE.LoopRepeat,Infinity)
    idle.setEffectiveTimeScale(1)
    idle.time=phaseRandom()*idle.getClip().duration
  }
  syncPasserbyActions(walk,idle,walkWeight)
  // Always evaluate frame 0 immediately so newly spawned or culled/far NPCs never display GLB bind-pose T-Pose.
  mixer.update(0)
  instance.updateMatrixWorld(true)
  return {instance,mixer,walk,idle,moving,walkWeight}
}

/** Per frame: blend walk and idle, and match the stride to the walking speed (m/s). Advancing the mixer is up to the caller. */
export function passerbyGait(view:PasserbyGait,speed:number,dt:number){
  view.moving=speed>.15
  view.walkWeight=blendPasserbyWeights(view.walkWeight,view.moving,dt)
  syncPasserbyActions(view.walk,view.idle,view.walkWeight)
  if(view.walk)view.walk.timeScale=THREE.MathUtils.clamp(speed/STRIDE,.45,1.25)
}

export function crowd(scene:THREE.Scene,camera:THREE.Camera,groundAt?:(x:number,z:number,y:number,car:boolean)=>number|undefined,warm?:(root:THREE.Object3D)=>Promise<void>,appearanceRandom=Math.random){
  const mobile=touchUi()
  // IDOK-253 + IDOK-640 1-C: keep rigged cap fixed (28 desktop / 12 mobile) while prioritizing camera frustum
  // + 12 m omnidirectional ring, pooling released clones, and culling off-frustum SkinnedMesh roots.
  const LIMIT=mobile?12:28,RANGE=mobile?80:140,VISIBLE_RANGE=mobile?52:76,NEAR_OMNI=12,HYSTERESIS=6,POOL=mobile?10:20,PREWARM=mobile?6:10
  const MAX_CLONES_PER_SELECT=3,MAX_FREE_POOL=LIMIT+6
  const templates:(Promise<Template>|undefined)[]=new Array(POOL),ready:(Template|undefined)[]=new Array(POOL)
  const assigned=new WeakMap<object,number>(),active=new Map<Walker,View>()
  const freePool:View[][]=Array.from({length:POOL},()=>[])
  let freeTotal=0,fallbackCursor=0
  const frustum=new THREE.Frustum(),proj=new THREE.Matrix4(),bound=new THREE.Sphere()
  let seed=0x2290
  const random=()=>{seed=(seed*1664525+1013904223)>>>0;return seed/2**32}
  function template(index:number){
    if(!templates[index]){
      templates[index]=buildPasserby(randomPasserby(random),random,warm).then(t=>(ready[index]=t))
      templates[index]!.catch(error=>{templates[index]=undefined;console.warn('passer-by unavailable',error)})
    }
    return ready[index]
  }
  // IDOK-283: 首屏前 6 个行人模板立即预热，减少冷启动闪现替身
  for(let i=0;i<Math.min(PREWARM,POOL);i++)void template(i)
  function disposeView(view:View){
    view.root.removeFromParent();view.mixer?.stopAllAction()
    view.root.traverse(node=>{if(node instanceof THREE.SkinnedMesh)node.skeleton.dispose()})
  }
  function release(walker:Walker,view:View,recycle=true){
    active.delete(walker)
    if(recycle&&freeTotal<MAX_FREE_POOL){
      view.root.visible=false
      view.root.removeFromParent()
      view.placed=false
      view.lastGx=NaN;view.lastGz=NaN;view.groundAcc=0;view.animAcc=0
      freePool[view.template].push(view)
      freeTotal++
      return
    }
    disposeView(view)
  }
  function takePooled(preferredIndex:number,walker:Walker):View|undefined{
    let bucket=freePool[preferredIndex]
    let chosenIdx=preferredIndex
    if(!bucket?.length){
      // Only borrow another template from pool when preferred template is still loading or pool is saturated,
      // and rotate across buckets so streets never fill with identical twin outfits.
      if(ready[preferredIndex]&&freeTotal<LIMIT)return undefined
      const start=(preferredIndex+fallbackCursor++)%POOL
      chosenIdx=-1
      for(let step=0;step<POOL;step++){
        const idx=(start+step)%POOL
        if(freePool[idx].length>0){chosenIdx=idx;bucket=freePool[idx];break}
      }
      if(chosenIdx<0)return undefined
    }
    const view=bucket.pop()!
    freeTotal--
    assigned.set(walker,chosenIdx)
    const moving=walker.speed>.15
    view.moving=moving
    view.walkWeight=moving?1:0
    if(view.walk){
      view.walk.setEffectiveTimeScale(THREE.MathUtils.clamp(walker.speed/STRIDE,.45,1.25))
      view.walk.time=appearanceRandom()*view.walk.getClip().duration
    }
    if(view.idle){
      view.idle.time=appearanceRandom()*view.idle.getClip().duration
    }
    syncPasserbyActions(view.walk,view.idle,view.walkWeight)
    view.mixer.update(0)
    view.placed=false
    view.lastGx=NaN;view.lastGz=NaN;view.lastGy=walker.y;view.groundAcc=0;view.animAcc=0
    view.root.position.set(walker.x,walker.y,walker.z)
    view.root.rotation.y=walker.yaw+Math.PI
    view.root.scale.setScalar(Math.max(.001,walker.scale))
    view.root.visible=true
    scene.add(view.root)
    active.set(walker,view)
    return view
  }
  function build(walker:Walker,allowClone:boolean):{view?:View,cloned:boolean}{
    let index=assigned.get(walker)
    if(index===undefined){index=Math.floor(appearanceRandom()*POOL);assigned.set(walker,index)}
    const pooled=takePooled(index,walker)
    if(pooled)return {view:pooled,cloned:false}
    if(!allowClone)return {cloned:false}
    let t=template(index)
    if(!t){
      const readyIndices:number[]=[]
      for(let i=0;i<POOL;i++)if(ready[i])readyIndices.push(i)
      if(readyIndices.length){
        const pickIdx=readyIndices[(index+fallbackCursor++)%readyIndices.length]
        index=pickIdx;assigned.set(walker,index);t=ready[pickIdx]
      }
    }
    if(!t)return {cloned:false}
    const root=new THREE.Group(),gait=passerbyInstance(t,walker.speed,appearanceRandom)
    root.name='G2 passer-by';root.add(gait.instance)
    root.position.set(walker.x,walker.y,walker.z)
    root.rotation.y=walker.yaw+Math.PI
    scene.add(root)
    mainDetail(root)
    const view={root,...gait,template:index,placed:false,lastGx:NaN,lastGz:NaN,lastGy:walker.y,groundAcc:0,animAcc:0}
    active.set(walker,view)
    return {view,cloned:true}
  }
  const hasValidProjection=()=>camera.projectionMatrix.elements[0]!==0
  return {
    /** Picks which pedestrians get a character this step; returns the set the batch must hide (rigged ∪ thinned/cleared). */
    select(actors:readonly Walker[]){
      const zones=scene.userData[CROWD_THINNING_KEY] as Map<string, CrowdThinningZone> | undefined
      let isVisible:((walker:Walker)=>boolean)|undefined
      if(hasValidProjection()){
        camera.updateMatrixWorld()
        proj.multiplyMatrices(camera.projectionMatrix,camera.matrixWorldInverse)
        frustum.setFromProjectionMatrix(proj)
        isVisible=(walker:Walker)=>{
          bound.center.set(walker.x,walker.y+.9,walker.z)
          bound.radius=2.4
          return frustum.intersectsSphere(bound)
        }
      }
      const {near,hiddenByZone}=selectCrowdWalkers(
        actors,
        camera.position.x,
        camera.position.y,
        camera.position.z,
        RANGE,
        LIMIT,
        zones,
        isVisible?{isVisible,active,nearOmniRadius:NEAR_OMNI,hysteresisM:HYSTERESIS,visibleRange:VISIBLE_RANGE}:undefined,
      )
      const keep=new Set(near)
      for(const [walker,view] of active)if(!keep.has(walker))release(walker,view,true)
      const hideFromBatch=new Set<object>(hiddenByZone)
      let clonesThisStep=0
      for(const walker of near){
        if(active.has(walker)){hideFromBatch.add(walker);continue}
        const res=build(walker,clonesThisStep<MAX_CLONES_PER_SELECT)
        if(res.cloned)clonesThisStep++
        if(res.view)hideFromBatch.add(walker)
      }
      return hideFromBatch
    },
    /** Every frame: extrapolate along the heading between 20 Hz sim steps, blend walk/idle, advance clips. */
    animate(dt:number,lag:number){
      if(!active.size)return
      const alpha=1-Math.exp(-18*dt)
      const cx=camera.position.x,cz=camera.position.z
      const useFrustum=hasValidProjection()
      if(useFrustum){
        camera.updateMatrixWorld()
        proj.multiplyMatrices(camera.projectionMatrix,camera.matrixWorldInverse)
        frustum.setFromProjectionMatrix(proj)
      }
      for(const [walker,view] of active){
        const [tx,tz]=clampOutsideShizijieNoPedZone(
          walker.x+Math.sin(walker.yaw)*walker.speed*lag,
          walker.z+Math.cos(walker.yaw)*walker.speed*lag,
        )
        const pos=view.root.position
        if(!view.placed){pos.set(tx,walker.y,tz);view.root.rotation.y=walker.yaw+Math.PI;view.placed=true}
        else{
          pos.x+=(tx-pos.x)*Math.min(1,alpha*2);pos.z+=(tz-pos.z)*Math.min(1,alpha*2)
          const turn=walker.yaw+Math.PI-view.root.rotation.y // figure.glb faces −z (walk/index.ts uses atan2(-dx,-dz))
          view.root.rotation.y+=Math.atan2(Math.sin(turn),Math.cos(turn))*alpha
        }
        const distSq=(pos.x-cx)**2+(pos.z-cz)**2
        bound.center.set(pos.x,walker.y+.9,pos.z);bound.radius=2.4
        const inFrustum=!useFrustum||frustum.intersectsSphere(bound)
        // avatar-rig.ts disables Three.js per-mesh frustumCulled on SkinnedMeshes; hide off-frustum roots beyond NEAR_OMNI
        // while keeping <12m behind-camera walkers visible so long low-sun cast shadows never clip abruptly.
        const keepVisible=inFrustum||distSq<=NEAR_OMNI*NEAR_OMNI
        view.root.visible=keepVisible
        if(!keepVisible){
          view.animAcc=Math.min(.5,view.animAcc+dt)
          continue
        }
        // Rapier 贴地射线节流：首帧、水平位移 >0.35m 或行走中满 200ms (5Hz) 重采样
        const dgx=pos.x-view.lastGx,dgz=pos.z-view.lastGz
        view.groundAcc+=dt
        if(Number.isNaN(view.lastGx)||dgx*dgx+dgz*dgz>.1225||(walker.speed>.15&&view.groundAcc>=.2)){
          view.lastGx=pos.x;view.lastGz=pos.z;view.groundAcc=0
          view.lastGy=groundAt?.(pos.x,pos.z,walker.y,false)??walker.y
        }
        pos.y=view.lastGy
        view.root.scale.setScalar(Math.max(.001,walker.scale))
        const prevWeight=view.walkWeight
        passerbyGait(view,walker.speed,dt)
        const blending=Math.abs(view.walkWeight-prevWeight)>1e-4
        if(distSq>2025&&!blending){
          view.animAcc+=dt
          const interval=active.size>=8 ? .1 : .04
          if(view.animAcc>=interval){view.mixer?.update(view.animAcc);view.animAcc=0}
        }else{
          view.mixer?.update(dt+view.animAcc)
          view.animAcc=0
        }
      }
    },
    async prepareTemplates(){
      for(let i=0;i<POOL;i++) template(i)
      await Promise.all(templates)
      fallbackCursor=0
    },
    clear(){
      for(const [walker,view] of active)release(walker,view,false)
      for(const bucket of freePool){
        for(const view of bucket)disposeView(view)
        bucket.length=0
      }
      freeTotal=0
    },
    get count(){return active.size},
    get visibleCount(){let n=0;for(const v of active.values())if(v.root.visible)n++;return n},
    get pooledCount(){return freeTotal},
    probe:()=>[...active.values()].map(v=>[v.root.position.x,v.root.position.y,v.root.position.z,v.root.rotation.y,Number(v.moving)]),
    poseProbe:()=>{
      const p0=new THREE.Vector3(),p1=new THREE.Vector3()
      const armDown=(root:THREE.Object3D,side:'l'|'r')=>{
        const sh=root.getObjectByName('upperarm_'+side),el=root.getObjectByName('lowerarm_'+side)
        if(!sh||!el)return NaN
        sh.getWorldPosition(p0);el.getWorldPosition(p1)
        p1.sub(p0)
        const len=p1.length()
        if(len<1e-5)return NaN
        return Math.acos(THREE.MathUtils.clamp(-p1.y/len,-1,1))*180/Math.PI
      }
      return [...active.entries()].map(([walker,v])=>{
        v.root.updateMatrixWorld(true)
        return {
          x:v.root.position.x,y:v.root.position.y,z:v.root.position.z,
          speed:walker.speed,moving:v.moving,walkWeight:v.walkWeight,
          laneCompliant:walker.laneCompliant!==false,
          encroachmentKind:walker.encroachmentKind??'none',
          walkEnabled:!!v.walk?.enabled,idleEnabled:!!v.idle?.enabled,
          walkEff:v.walk?.getEffectiveWeight()??0,idleEff:v.idle?.getEffectiveWeight()??0,
          leftArmDownDeg:armDown(v.root,'l'),rightArmDownDeg:armDown(v.root,'r'),
        }
      })
    },
  }
}
