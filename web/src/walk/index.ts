import {createStepClock,fixedStep} from '../game-loop'
import {reportViolation,withOwner} from '../state-owner'
import {clearPlayerCommands,drainPlayerCommands} from './commands'
import {createPhysicsFrame, type WalkPhase} from './physics-frame'
import {record} from '../telemetry'
import {nextTask} from '../after-entry'
import {breadcrumb,captureSignal} from '../sentry'
import {recoverFromChunkError,showRefreshPill} from '../ui/update-check'
import {saveMpSpot} from '../mp-spot'
import {pushSpot,SOLO_SPOT_KEY} from '../spot-sync'
import {safeStore} from '../lib/compat'
import {initRapierWithMemoryProbe,tryRapierLockAutoReload} from './rapier-guard'
import {combatController} from '../combat/controller'
import {config as combatConfig} from '../combat/net'
import {cameraHoldLayer, DEFAULT_CAMERA_HOLD_AIM} from './camera-hold'
import {PoseInterpolator, type InterpolatedPose} from './pose-interp'
import {emoteWheel} from '../emote/wheel'
import {emotePlayback} from '../emote/playback'
import {ceremonyButton} from '../flag/dock'
import {createTicketHandover, bindTicketHandover} from '../emote/ticket-handover'
import {interrupted,emotesEnabled,dutyEmoteByKey} from '../emote/emotes'
import {createDutyProps} from '../gear/duty-props'
import {HIGH_FALL_THRESHOLDS,createTrafficMotionTracker,evaluateHighFallImpact,evaluateObstacleTripImpact,knockdown,triggerBikeSlipKnockdown,triggerKnockdown,isDown as isKnockdownDown,type BikeSlipKnockdownOptions,type KnockdownKind,type TrafficSlotSample} from './knockdown'
import {takeCigaretteIntent, smokeEnabled} from '../citizen/use-item'
import {selectSlot,hotbarSlot,showSmokeDiscard,showFishingSlot} from '../ui/hotbar'
import {nearestFishingShore} from '../fishing/zones'
import {openWater,standsClear} from '../fishing/surface'
import {fishingMarks} from '../fishing/marks'
import '../fishing/report'
import {createSteles} from '../fishing/steles'
import {createSpotSigns} from '../play/spot-signs'
import {getActiveSaveSnapshot,openPack,takeFromPack} from '../game/save'
import {rules,validRules} from '../smoke/data'
import {createSmokeMeter} from '../smoke/meter'
import {createSmokePrompt} from '../smoke/prompt'
import {SmokeSession,brandIndex,DUTY_NO_SMOKING_TOAST} from '../smoke/session'
import {smokeVisual} from '../smoke/visual'
import {nearestPlayable} from '../../../lib/play-region'
import {mpEnabled,mpJoining} from '../ui/mp-pref'
import * as THREE from 'three'
import {passengerTop} from './passenger-height'
import {passengerArms} from '../helicopter/arms'
import {openWellAt,tunnelFloor,underpassFloor} from '../tunnels'
import {findStairwellHazard,isUnsafeStairwellSpot,shouldPersistSpot} from '../safe-spot'
import {getCarFreeAt} from '../game/car-free'
import {CAR_SCALE} from '../drive/scale'
import R from '@dimforge/rapier3d-compat'
import {GLTFLoader, type GLTF} from 'three/addons/loaders/GLTFLoader.js'
import type {PeaksGroup} from '../peaks'
import type {Manifest} from '../world'
import type {Stream} from '../stream'
import {walkInput} from '../ui/walk'
import type {BoatHudState, VehicleRideControlInput} from '../ui/vehicle-controls'
import {defaultAvatar, type Avatar} from '../../../lib/avatar'
import {currentAvatar,characterModel,disposeCharacterParts,styleCharacter} from './character'
import {avatar} from '../look/avatar'
import {bikeConfig, carConfig, EBIKE_SHARED_MAX_KMH, walkConfig as cfg, type CarDriveMode, type EbikeHeadlightMode, type EbikeTurnSignal, type EbikeUpgradeMods} from './config'
import {createStaminaController, type StaminaSnapshot} from './stamina'
import {createPhysics} from './physics'
import {playerSupport} from './support'
import {BICYCLE_AXLES, EBIKE_AXLES, createTwoWheelGround} from './two-wheel-ground'
import {
  buildTianyuanObstacleVolume,
  createDefaultCityObstacleVolumes,
  TIANYUAN_VOLUME_ID,
  type ObstacleBox,
  type ObstacleVolumeSpec,
} from './obstacle-volumes'
import {confineLaunch,evaluateVehicleContact,startLaunch,stepLaunch,type Launch,type VehicleLaunch} from './vehicle-launch'
import {knockRiders,resolveContact,staticSolids,trafficCommands,visitTrafficSolids,type Solid} from '../traffic/contact'
import {visitBusSolids} from '../bus/collision'
import {createCameraRig,placeFirstPersonCamera} from './camera'
import {isFirstPerson} from './view-mode'
import {createEbikeGripPose} from './ebike-grip'
import {hits,bindingLabel,isDutyScopeActive} from '../input/keymap'
import {touchUi} from '../ui/input-mode'
import {look} from '../look/config'
import {env} from '../look/time'
import {createDriverPose} from './car'
import {createRiderPose,notifyDismountBlocked,type TwoWheelCrashCause} from './ride'
import {isSharedHeadlightSwitchLocked,SHARED_EBIKE_COMPENSATION_YUAN} from './shared-ebike-logic'
import {createDamagedBikeSignSprite,hideCompensationBanner,showCompensationBanner} from '../ui/compensation-banner'
import {createEbikeAudioEngine} from './ebike-audio'
import {createCarAudioEngine} from './car-audio'
import {RIDE_SOUND_EVENT} from './ride-sound-pref'
import {seatPose} from '../carpool/seats'
import {clearAvatarPose, ensureAvatarRig, getAvatarJoint, getAvatarJoints} from './avatar-rig'
import {createLocomotionAnimator} from './locomotion-anim'
import {isGlobalHotkeyBlocked, isModalOrOverlayOpen, isOnlyMapOpen} from './input-guard'
import {createInteractArbiter} from './interact-arbiter'
import type {ShopCloseReason, ShopOverlayHandle} from '../ui/shop-overlay'
import {getPlayMode, onPlayMode, soloServices} from '../game/play-mode'
import {PERSONAL_EBIKE_MODELS, ownedEbikePresets} from '../game/catalog'
import {findNearbyServiceBay, findNearbyShopTrigger, getShop, listShops} from '../game/shops'
import {getQuietZoneAt} from '../game/quiet-zones'
import {namedChild} from '../scene-named'
import {emit as emitGameEvent, getState as getGameState, onEvent as onGameEvent, onState,
  setPrompt, updateTravel, type ActiveVehicleState, type EquippedOutfit, type PersistedEbikeVisual,
  type PersonalEbikeModelId, type PlayerMode} from '../game/state'
import {
  KICKSTAND_REST_ROLL_RAD,
  computeParkedRoll,
  computePickupRoll,
  createInitialTwoWheelOpState,
  nextHeadlightMode,
  resolveTwoWheelTransition,
  type TwoWheelHeadlightMode,
  type TwoWheelOperationalState,
} from './ebike-state-coupling'
import {
  createDynamicBicycle,
  createDynamicCar,
  createDynamicEbike,
  vehicleModel,
  type EbikeModPreset,
  type StaticBikeVisualOptions,
  type TwoWheelVisualRig,
} from './vehicle-model'
import {LIGHT_PALETTE, buildLampClusterGeometry, createLampClusterMaterial} from './vehicle-lights'
import {
  chooseTipSide,
  createTipOver,
  resolveKickstandStrict,
  stepTipOver,
  tipLift,
  type TipOverSim,
} from './kickstand'
import {
  createCarGearbox,
  createCarRollaway,
  resolveCarStrict,
  stepCarRollaway,
  type CarGearSelector,
  type CarGearboxAssist,
  type CarGearboxEvent,
  type CarGearboxPersisted,
  type CarGearboxResult,
  type CarRollawaySim,
} from './car-gearbox'
import {
  applyEbikeVisualAndRider,
  createEbikeFxController,
  RIDER_JOINT_NAMES,
  type EbikeCrashPhase,
  type EbikeCrashReason,
  type EbikeRideControlInput,
  type EbikeTelemetrySnapshot,
  type EbikeVehicleType,
  type ExternalEbikeTelemetry,
  type RiderJointName,
  type RiderJoints,
} from './ebike-fx'
import type {vehicles} from './vehicles'
import type {DrinksInteractCandidate} from '../drinks'
import {
  clampToBridgeDutyBounds,
  isInBridgeDutyBounds,
  resolveDutyTeleportDeckY,
  resolveDutyZone,
  type TrafficDutyController,
} from '../traffic-duty'

let rapierReady:Promise<void>|undefined
let avatarReady:Promise<GLTF>|undefined

export function preloadWalk() {
  rapierReady ??= initRapierWithMemoryProbe(()=>R.init()).catch(error=>{rapierReady=undefined;throw error})
  avatarReady ??= new GLTFLoader().loadAsync(avatar.path).catch(error=>{avatarReady=undefined;throw error})
  return Promise.all([rapierReady,avatarReady])
}

function mergeAvatar(root:THREE.Group, tintHex:string|null) {
  if(root.userData.merged) return root.userData.skinned as THREE.SkinnedMesh|undefined
  root.userData.merged = true
  root.position.set(0,0,0); root.rotation.set(0,0,0); root.scale.setScalar(1)

  // Single-primitive glTF joint nodes (ThighL/R, ArmL/R) load as Mesh rather than Group; wrap them so joints stay live.
  const jointMeshes:THREE.Mesh[] = []
  root.traverse(n=>{
    if(n instanceof THREE.Mesh && !(n instanceof THREE.SkinnedMesh) && n.name && !n.name.startsWith('mesh_')) jointMeshes.push(n)
  })
  for(const m of jointMeshes) {
    const grp = new THREE.Group()
    grp.name = m.name
    grp.position.copy(m.position); grp.quaternion.copy(m.quaternion); grp.scale.copy(m.scale)
    const prim = new THREE.Mesh(m.geometry, m.material)
    prim.name = 'mesh_' + m.name
    grp.add(prim)
    for(const c of [...m.children]) grp.add(c)
    m.parent?.add(grp); m.parent?.remove(m)
  }
  root.updateMatrixWorld(true)

  const bones:THREE.Bone[] = []
  const boneInverses:THREE.Matrix4[] = []
  const boneIndex = new Map<THREE.Object3D,number>()
  const posList:number[] = [], normList:number[] = [], colList:number[] = []
  const skinIdx:number[] = [], skinWgt:number[] = []
  const oldMeshes:THREE.Mesh[] = []
  const v = new THREE.Vector3(), n = new THREE.Vector3(), col = new THREE.Color()
  const override = tintHex ? new THREE.Color(tintHex) : null
  let bindMinY = Infinity
  const shinVerts = new Map<THREE.Object3D, THREE.Vector3[]>()

  root.traverse(node=>{
    if(!(node instanceof THREE.Mesh) || (node instanceof THREE.SkinnedMesh)) return
    oldMeshes.push(node)
    const joint = node.parent ?? root
    let bIdx = boneIndex.get(joint)
    if(bIdx===undefined) {
      bIdx = bones.length
      boneIndex.set(joint,bIdx)
      bones.push(joint as unknown as THREE.Bone)
      boneInverses.push(joint.matrixWorld.clone().invert())
    }
    const g = node.geometry.index ? node.geometry.toNonIndexed() : node.geometry
    const pos = g.getAttribute('position'), norm = g.getAttribute('normal')
    const mat = node.material as THREE.MeshStandardMaterial
    col.copy(override ?? mat.color)
    const isShin = joint.name === 'ShinL' || joint.name === 'ShinR'
    const invJoint = isShin ? joint.matrixWorld.clone().invert() : null
    const localPts = isShin ? (shinVerts.get(joint) ?? []) : null
    if(isShin && localPts && !shinVerts.has(joint)) shinVerts.set(joint, localPts)
    for(let i=0;i<pos.count;i++) {
      v.fromBufferAttribute(pos,i).applyMatrix4(node.matrixWorld)
      if(v.y < bindMinY) bindMinY = v.y
      if(localPts && invJoint) localPts.push(v.clone().applyMatrix4(invJoint))
      posList.push(v.x,v.y,v.z)
      if(norm) n.fromBufferAttribute(norm,i).transformDirection(node.matrixWorld)
      else n.set(0,1,0)
      normList.push(n.x,n.y,n.z)
      colList.push(col.r,col.g,col.b)
      skinIdx.push(bIdx,0,0,0)
      skinWgt.push(1,0,0,0)
    }
    if(g!==node.geometry) g.dispose()
  })
  const footProbes: {joint:THREE.Object3D; points:THREE.Vector3[]}[] = []
  for(const [joint, pts] of shinVerts) {
    let minY = Infinity
    for(const p of pts) if(p.y < minY) minY = p.y
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity
    for(const p of pts) if(p.y <= minY + .02) {
      if(p.x < minX) minX = p.x; if(p.x > maxX) maxX = p.x
      if(p.z < minZ) minZ = p.z; if(p.z > maxZ) maxZ = p.z
    }
    if(Number.isFinite(minX)) {
      footProbes.push({joint, points:[
        new THREE.Vector3(minX, minY, minZ), new THREE.Vector3(maxX, minY, minZ),
        new THREE.Vector3(minX, minY, maxZ), new THREE.Vector3(maxX, minY, maxZ),
      ]})
    }
  }
  if(!oldMeshes.length) {
    const box = new THREE.Box3().setFromObject(root, true)
    root.userData.footMetrics = {soleOffset: Number.isFinite(box.min.y) ? Math.max(0, -box.min.y) : 0, footProbes}
    return undefined
  }
  root.userData.footMetrics = {soleOffset: Number.isFinite(bindMinY) ? Math.max(0, -bindMinY) : 0, footProbes}
  for(const m of oldMeshes) { m.parent?.remove(m); m.geometry.dispose() }

  const geom = new THREE.BufferGeometry()
  geom.setAttribute('position',new THREE.Float32BufferAttribute(posList,3))
  geom.setAttribute('normal',new THREE.Float32BufferAttribute(normList,3))
  geom.setAttribute('color',new THREE.Float32BufferAttribute(colList,3))
  geom.setAttribute('skinIndex',new THREE.Uint16BufferAttribute(skinIdx,4))
  geom.setAttribute('skinWeight',new THREE.Float32BufferAttribute(skinWgt,4))
  const mat = new THREE.MeshStandardMaterial({vertexColors:true,roughness:.95,metalness:0})
  const skinned = new THREE.SkinnedMesh(geom,mat)
  skinned.frustumCulled = false
  root.add(skinned)
  skinned.bind(new THREE.Skeleton(bones,boneInverses),new THREE.Matrix4())
  root.userData.skinned = skinned
  return skinned
}

function shortestAngle(from:number, to:number) {
  return Math.atan2(Math.sin(to-from),Math.cos(to-from))
}

function solveBicyclePedalIK(phase:number):[number,number]{
  const dy=(.33+.15*Math.cos(phase))-.88
  const dz=(.05-.15*Math.sin(phase))-.23
  const d=THREE.MathUtils.clamp(Math.hypot(dy,dz),.24,.88)
  const alpha=Math.atan2(-dz,-dy)
  const L1=.45, L2=.45
  const cosKnee=THREE.MathUtils.clamp((L1*L1+L2*L2-d*d)/(2*L1*L2),-1,1)
  const beta=Math.acos(THREE.MathUtils.clamp((L1*L1+d*d-L2*L2)/(2*L1*d),-1,1))
  return [alpha+beta,-(Math.PI-Math.acos(cosKnee))]
}

/** 占用乘客座位的玩法。 */
export type PassengerSource='bus'|'taxi'|'helicopter'|'carpool'
type DownedBikeEntry={
  mesh:THREE.Mesh
  kind:'bike'|'bicycle'
  x:number
  y:number
  z:number
  yaw:number
  side:-1|1
  roll:number
  lift:number
  vehicleType:EbikeVehicleType
  battery:number
  modPreset:EbikeModPreset
  paint:number
  hazardOverlay?:THREE.Group
  tip?:TipOverSim
  wallLean?:boolean
  damaged?:boolean
  damagedSign?:THREE.Sprite
  spawnKey?:string
}

function setRiderJoints(joints:RiderJoints,targets:Partial<Record<RiderJointName,[number,number,number]>>,blend=1){
  for(const name of RIDER_JOINT_NAMES){
    const j=joints[name], tgt=targets[name]
    if(!j||!tgt)continue
    if(blend>=1)j.rotation.set(tgt[0],tgt[1],tgt[2])
    else j.rotation.set(tgt[0]*blend,tgt[1]*blend,tgt[2]*blend)
  }
}

function applyStandUpAnimation(
  figure:THREE.Group,joints:RiderJoints,progress:number,side:-1|1,
  x:number,groundY:number,z:number,startYaw:number,targetYaw:number,
){
  const u=THREE.MathUtils.clamp(progress,0,1)
  const pushT=THREE.MathUtils.smoothstep(u,0,.38)
  const riseT=THREE.MathUtils.smoothstep(u,.32,.78)
  const settleT=THREE.MathUtils.smoothstep(u,.74,1)
  const bodyPitch=THREE.MathUtils.lerp(THREE.MathUtils.lerp(1.36,.52,pushT),0,riseT)
  const bodyRoll=THREE.MathUtils.lerp(side*.28,0,riseT)+Math.sin(riseT*Math.PI)*(-side*.09)
  const crouchDrop=Math.sin(riseT*Math.PI)*.10
  figure.position.set(x,groundY+THREE.MathUtils.lerp(.24,0,riseT)-crouchDrop,z)
  figure.rotation.set(bodyPitch,startYaw+shortestAngle(startYaw,targetYaw)*riseT,bodyRoll,'YXZ')
  const dustSweep=Math.sin(settleT*Math.PI)
  const kneelBlend=(1-settleT)*Math.sin(THREE.MathUtils.clamp((u-.12)/.66,0,1)*Math.PI)
  setRiderJoints(joints,{
    Hips:[0,0,0],
    Torso:[THREE.MathUtils.lerp(.18,-.34,pushT)*(1-riseT)-.10*kneelBlend,dustSweep*.10,0],
    Head:[THREE.MathUtils.lerp(-.44,.16,pushT)*(1-settleT),0,0],
    ArmL:[THREE.MathUtils.lerp(1.38,.78,pushT)*(1-riseT)+dustSweep*.45,0,-.12*(1-riseT)],
    ArmR:[THREE.MathUtils.lerp(1.38,.78,pushT)*(1-riseT)+dustSweep*.45,0,.12*(1-riseT)],
    ForearmL:[THREE.MathUtils.lerp(1.12,.52,pushT)*(1-riseT)+dustSweep*.40,0,0],
    ForearmR:[THREE.MathUtils.lerp(1.12,.52,pushT)*(1-riseT)+dustSweep*.40,0,0],
    ThighL:[THREE.MathUtils.lerp(.68,.95,pushT)*(1-riseT)+.42*kneelBlend,0,-.10*(1-riseT)],
    ThighR:[THREE.MathUtils.lerp(.90,.55,pushT)*(1-riseT)+.22*kneelBlend,0,.10*(1-riseT)],
    ShinL:[THREE.MathUtils.lerp(-.98,-1.35,pushT)*(1-riseT)-.55*kneelBlend,0,0],
    ShinR:[THREE.MathUtils.lerp(-1.20,-.65,pushT)*(1-riseT)-.30*kneelBlend,0,0],
  })
}

function applyPickupBikeAnimation(
  figure:THREE.Group,joints:RiderJoints,progress:number,
  pos:{x:number;y:number;z:number},yaw:number,rec:DownedBikeEntry,
){
  const u=THREE.MathUtils.clamp(progress,0,1)
  const crouch=THREE.MathUtils.smoothstep(u,0,.38)*(1-THREE.MathUtils.smoothstep(u,.48,1))
  const liftT=THREE.MathUtils.smoothstep(u,.30,.92)
  rec.mesh.position.set(rec.x,rec.y+rec.lift*(1-liftT),rec.z)
  rec.mesh.rotation.set(0,rec.yaw,computePickupRoll(rec.roll,u,rec.kind==='bike'),'YXZ')
  figure.position.set(pos.x,pos.y-crouch*.08,pos.z)
  figure.rotation.set(crouch*.18,yaw,0,'YXZ')
  const pull=Math.sin(THREE.MathUtils.clamp((u-.22)/.72,0,1)*Math.PI)
  setRiderJoints(joints,{
    Hips:[0,0,0],
    Torso:[-.46*crouch-.16*pull,0,0],
    Head:[.18*crouch,0,0],
    ArmL:[1.12*crouch+.62*pull,0,-.12*crouch],
    ArmR:[1.12*crouch+.62*pull,0,.12*crouch],
    ForearmL:[.34*crouch+.48*pull,0,0],
    ForearmR:[.34*crouch+.48*pull,0,0],
    ThighL:[.58*crouch+.18*pull,0,-.06*crouch],
    ThighR:[.58*crouch+.18*pull,0,.06*crouch],
    ShinL:[-.88*crouch-.26*pull,0,0],
    ShinR:[-.88*crouch-.26*pull,0,0],
  })
}

export async function walk(scene:THREE.Scene,camera:THREE.PerspectiveCamera,canvas:HTMLCanvasElement,manifest:Manifest,stream:Stream,peaks:PeaksGroup,verify:boolean){
  rapierReady ??= initRapierWithMemoryProbe(()=>R.init()).catch(error=>{rapierReady=undefined;throw error})
  avatarReady ??= new GLTFLoader().loadAsync(avatar.path).catch(error=>{avatarReady=undefined;throw error})
  const profile=currentAvatar()??defaultAvatar()
  let net:ReturnType<typeof import('../net').attachNet>|undefined
  const [sim,source,model,preloadedNet]=await Promise.all([createPhysics(manifest,stream,peaks,rapierReady),avatarReady,characterModel(profile),mpEnabled()?import('../net'):undefined])
  for(const vol of createDefaultCityObstacleVolumes())sim.syncObstacleVolume(vol)
  let netModule=preloadedNet
  model.animations.push(...source.animations.filter(c=>!model.animations.some(other=>other.name===c.name)))
  const rig=createCameraRig(sim,manifest.tunnels)
  const figure=model.scene,legacySkinned=mergeAvatar(figure,avatar.color),avatarRig=ensureAvatarRig(figure,avatar.color),skinned=legacySkinned??avatarRig.skinnedMesh,traveller=figure.getObjectByName('Traveller')??avatarRig.traveller,ridePose=createRiderPose(figure),driverPose=createDriverPose(figure)
  // IDOK-602: procedural run/jump layer. Created while the skeleton is still at bind rest (before any mixer action).
  const locomotion=createLocomotionAnimator(figure,profile.body)
  const dutyProps=createDutyProps(figure,{rig:avatarRig})
  dutyProps.setVisible(false)
  let dutyGearState={hasWhistle:false,hasFlag:false}
  let dutyFlagHoldMode:'stop'|'pass'|null=null,dutyFlagHoldTimer=0
  let dutyKnockdownShakePhase=0
  let wasKnockdownDown=false
  function syncKnockdownDomState(down:boolean){
    if(down===wasKnockdownDown)return
    document.body.dataset.tdKnockdown=down?'1':'0'
    if(down){
      trafficDutyRef?.closePanel()
    }else{
      figure.rotation.x=figure.rotation.z=0
      if(traveller)traveller.rotation.set(0,0,0)
      clearAvatarPose(figure)
      if(!rides?.bike&&!rides?.car&&!rides?.boat&&!standUpSession&&!pickupSession){
        restoreFootLocomotion(avatar.clips.idle)
      }
    }
    wasKnockdownDown=down
  }
  const sampleKnockdownY=(wx:number,wz:number,refY:number)=>{
    const s=sim.sampleKnockdownGround(wx,wz,refY)??sim.groundSurface(wx,wz,refY)
    return s?visualFloorAt(wx,wz,s.y):null
  }
  let trafficCountMesh:THREE.InstancedMesh|undefined
  let trafficVisualsMesh:THREE.BatchedMesh|undefined
  const trafficTracker=createTrafficMotionTracker()
  const blockerOut={x:0,y:0,z:0,yaw:0,halfWidth:.4,halfLength:.85}
  const trafficSamples:TrafficSlotSample[]=[]
  const trafficGeomCache=new Map<number,{hw:number;hl:number;h:number}>()
  const trafficGeomBoxTmp=new THREE.Box3()
  const trafficMatTmp=new THREE.Matrix4()
  function readTrafficGeomBounds(visuals:THREE.BatchedMesh,slot:number){
    const geomId=(visuals as unknown as {getGeometryIdAt?:(idx:number)=>number}).getGeometryIdAt?.(slot)
    if(typeof geomId==='number'&&geomId>=0){
      const cached=trafficGeomCache.get(geomId)
      if(cached)return cached
      const b=(visuals as unknown as {getBoundingBoxAt?:(id:number,target:THREE.Box3)=>THREE.Box3|null}).getBoundingBoxAt?.(geomId,trafficGeomBoxTmp)
      if(b&&!b.isEmpty()){
        const dim={
          hw:Math.max(.28,Math.max(-b.min.x,b.max.x)),
          hl:Math.max(.45,Math.max(-b.min.z,b.max.z)),
          h:Math.max(.8,b.max.y),
        }
        trafficGeomCache.set(geomId,dim)
        return dim
      }
    }
    return null
  }
  function updateTrafficActorVelocities(){
    trafficCountMesh ??= scene.getObjectByName('G2 traffic') as THREE.InstancedMesh|undefined
    trafficVisualsMesh ??= scene.getObjectByName('G2 traffic visuals') as THREE.BatchedMesh|undefined
    const visuals=trafficVisualsMesh
    const count=Math.min(320,trafficCountMesh?.count??0)
    const nowSec=performance.now()*.001
    if(!visuals||count<=0){trafficTracker.step(trafficSamples,0,nowSec);return}
    let outCount=0
    const visibleFn:((idx:number)=>boolean)|undefined=(visuals as unknown as {getVisibleAt?:(idx:number)=>boolean}).getVisibleAt
    for(let i=0;i<count;i++){
      if(visibleFn&&!visibleFn.call(visuals,i))continue
      visuals.getMatrixAt(i,trafficMatTmp)
      const e=trafficMatTmp.elements
      const sx=Math.hypot(e[0],e[1],e[2]),sz=Math.hypot(e[8],e[9],e[10])
      if(sx<0.25||sz<0.25)continue
      const rLen=Math.hypot(e[0],e[2]),aLen=Math.hypot(e[8],e[10])
      if(rLen<0.25||aLen<0.25)continue
      const dim=readTrafficGeomBounds(visuals,i)
      const avgScale=(sx+sz)*.5
      if(dim&&dim.hw*sx<.26&&dim.hl*sz<.4)continue
      let dst=trafficSamples[outCount]
      if(!dst){dst={x:0,y:0,z:0,rx:1,rz:0,ax:0,az:1,hw:.92,hl:2.1,h:1.6};trafficSamples.push(dst)}
      dst.x=e[12];dst.y=e[13];dst.z=e[14]
      dst.rx=e[0]/rLen;dst.rz=e[2]/rLen
      dst.ax=e[8]/aLen;dst.az=e[10]/aLen
      dst.hw=(dim?.hw??.92)*sx
      dst.hl=(dim?.hl??2.1)*sz
      dst.h=(dim?.h??1.6)*avgScale
      outCount++
    }
    trafficTracker.step(trafficSamples,outCount,nowSec)
  }
  function findMovingTrafficHitAt(preX:number,preZ:number,nextX:number,footY:number,nextZ:number,pushX:number,pushZ:number){
    return trafficTracker.findHit(preX,preZ,nextX,footY,nextZ,pushX,pushZ,cfg.radius,performance.now()*.001)
  }
  // IDOK-831: the two listeners below read `active`, so it must be initialized before them.
  // It used to be declared with the animation state `let` group far below (~line 1768); a keypress
  // while the walk was still awaiting its assets then hit `!active` in the temporal dead zone and
  // threw `ReferenceError: Cannot access 'active' before initialization`.
  let active=false
  knockdown.attachHud(document.body)
  window.addEventListener('walk:knockdown-mash',()=>{
    if(active&&knockdown.isDown)knockdown.recordRecoverMash()
  })
  window.addEventListener('keydown',event=>{
    if(!active||!knockdown.isDown||isGlobalHotkeyBlocked(event.target))return
    if(event.code==='Space'){
      event.preventDefault()
      event.stopPropagation()
      knockdown.handleKeyDown(event.code,event.repeat)
    }
  },true)
  const cigarette=new SmokeSession()
  const updateSmokePrompt=smokeEnabled()?createSmokePrompt(scene,camera):()=>{}
  const smokeMeter=smokeEnabled()?createSmokeMeter():undefined
  const smokeHint=document.createElement('button')
  smokeHint.type='button'
  smokeHint.className='smoke-hint btn-smoke'
  smokeHint.hidden=true
  if(smokeEnabled()){
    void fetch('/api/smoke').then(r=>r.json()).then(data=>{if(validRules(data))Object.assign(rules,data)}).catch(()=>{})
  }
  function usable(){return active && !mpJoining() && !combat.f.down && !rides?.bike && !rides?.car && !rides?.boat && !isModalOrOverlayOpen() && !document.body.dataset.shopOpen && document.body.dataset.photo!=='on'}
  function cancelSmoke(){showSmokeDiscard(false);cigarette.stop();smokeHint.hidden=true;updateSmokePrompt('');smokeMeter?.hide()}
  function notifyDutyNoSmoking(){window.dispatchEvent(new CustomEvent('walk:toast',{detail:{text:DUTY_NO_SMOKING_TOAST,ms:2200}}))}
  function cancelSmokeForDuty(notify:boolean,dt=0){
    const wasActive=cigarette.active
    const wasSmokeSlot=hotbarSlot()==='smoke'
    if(wasActive){
      cancelSmoke()
      smoking?.tick(dt,cigarette.view(),false)
    }
    if(wasSmokeSlot)selectSlot('hand')
    if(notify&&(wasActive||wasSmokeSlot))notifyDutyNoSmoking()
  }
  async function openSmokeShop(message?:string){
    if(!usable()||!smokeEnabled())return
    if(isDutyScopeActive()){
      cancelSmokeForDuty(false)
      notifyDutyNoSmoking()
      return
    }
    if(!shopOverlay){
      const {mountShopOverlay}=await import('../ui/shop-overlay')
      if(!usable()||isDutyScopeActive())return
      shopOverlay??=mountOverlay(mountShopOverlay)
    }
    smokeHint.hidden=true
    updateSmokePrompt('')
    smokeMeter?.hide()
    shopOverlay.openSmoke(message)
  }
  const isPassengerRiding=()=>Boolean(document.body.dataset.helicopter||document.body.dataset.bus||document.body.dataset.taxiRide||document.body.dataset.carpool)
  function chooseSmoke(){
    if(isPassengerRiding())return
    if(!usable()||!smokeEnabled())return
    if(isDutyScopeActive()){
      cancelSmokeForDuty(false)
      notifyDutyNoSmoking()
      return
    }
    selectSlot('smoke')
    if(cigarette.inMouth){
      smoking?.drop(cigarette.length)
      dropSeq=(dropSeq+1)%1000
      cancelSmoke()
      return
    }
    if(cigarette.active)return
    const pack=getActiveSaveSnapshot().packs[0]
    if(!cigarette.start(pack?.brand,pack?.remaining,pack?.opened)){
      void openSmokeShop('没有香烟了，去旁边的香烟铺买')
      return
    }
    smoking??=smokeVisual(scene,figure,camera)
    window.dispatchEvent(new CustomEvent('glol:smoke-lit',{detail:{brand:pack?.brand}}))
  }
  function smokeAction(){
    if(isDutyScopeActive()){
      cancelSmokeForDuty(false)
      notifyDutyNoSmoking()
      return
    }
    if(!usable()||!cigarette.prompt)return
    const puffs=cigarette.puffs
    cigarette.act(()=>takeFromPack(cigarette.brand),()=>openPack(cigarette.brand))
    if(cigarette.puffs!==puffs)puffSeq=(puffSeq+1)%1000
    smokeHint.hidden=true
    updateSmokePrompt('')
  }
  smokeHint.onclick=smokeAction
  window.addEventListener('smoke:slot',chooseSmoke)
  window.addEventListener('smoke:shop',()=>{void openSmokeShop()})
  window.addEventListener('smoke:cancel',cancelSmoke)
  window.addEventListener('keydown',event=>{
    if(smokeHint.hidden||!usable()||isGlobalHotkeyBlocked(event.target)||!hits(event.code,'interact'))return
    event.preventDefault()
    event.stopImmediatePropagation()
    if(!event.repeat)smokeAction()
  },true)
  let smoking:ReturnType<typeof smokeVisual>|undefined,puffSeq=0,dropSeq=0
  // Physics setup, styling and the rest of the walker are each long: one task apiece (IDOK-781).
  await nextTask()
  let outfitController=styleCharacter(figure,avatarRig,profile)
  await nextTask()
  const TRAFFIC_VOLUNTEER_OUTFIT:EquippedOutfit={
    top:'top_traffic_volunteer',
    bottom:'bottom_traffic_duty',
    shoes:'shoes_traffic_duty',
    hat:'hat_traffic_cap',
    bag:'bag_traffic_flag',
  }
  let rides:Awaited<ReturnType<typeof vehicles>>|null=null,loading=false
  let trafficVolunteerActive=false
  let drinksBridge:{getCandidate():DrinksInteractCandidate|null;interact():boolean}|null=null
  let trafficDutyRef:TrafficDutyController|null=null
  function syncWalkOutfit(w=getGameState().wardrobe){
    outfitController.applyEquipped(trafficVolunteerActive?TRAFFIC_VOLUNTEER_OUTFIT:w.equipped,{
      ridingEbike:Boolean(rides?.bike&&rides.rideKind!=='bicycle'),
      autoHelmetOnRide:w.autoHelmetOnRide,
    })
  }
  const avatarMeshKey=(a:Avatar)=>`${a.body}|${a.skin}|${a.face}|${a.brows}|${a.eyes}|${a.hair}|${a.hairColor}|${a.sculpt??''}`
  let appliedMeshKey=avatarMeshKey(profile)
  let appearanceVersion=0
  window.addEventListener('glol:avatar-change',async()=>{
    const a=currentAvatar(),version=++appearanceVersion
    if(!a||!avatarRig.skinnedMesh)return
    const nextMeshKey=avatarMeshKey(a)
    // Seamless zero-flicker hot swap when only clothing changed (e.g. wardrobe/shop equip or outfit-only creator edit).
    if(nextMeshKey===appliedMeshKey){
      syncWalkOutfit()
      return
    }
    const fresh=await characterModel(a)
    if(version!==appearanceVersion){disposeCharacterParts(fresh.scene);disposeCharacterParts(fresh.scene.userData.creatorHair);return}
    const mesh=fresh.scene.getObjectByProperty('isSkinnedMesh',true) as THREE.SkinnedMesh
    emote.reset();smoking?.dispose();smoking=undefined;holdLayer.reset()
    outfitController.dispose()
    for(const name of ['creator-body-outline','creator-face','creator-hair','creator-skirt']){
      const part=figure.getObjectByName(name)
      if(part){part.removeFromParent();disposeCharacterParts(part)}
    }
    avatarRig.skinnedMesh.geometry.dispose();avatarRig.skinnedMesh.geometry=mesh.geometry
    const oldMaterial=avatarRig.skinnedMesh.material
    for(const mat of Array.isArray(oldMaterial)?oldMaterial:[oldMaterial])mat.dispose()
    avatarRig.skinnedMesh.material=mesh.material
    figure.getObjectByName('CreatorProportions')!.scale.copy(fresh.scene.getObjectByName('CreatorProportions')!.scale)
    locomotion.setBody(a.body)
    figure.userData.creatorHair=fresh.scene.userData.creatorHair
    outfitController=styleCharacter(figure,avatarRig,a)
    appliedMeshKey=nextMeshKey
    syncWalkOutfit()
    if(active&&!rides?.bike&&!rides?.car&&!rides?.boat&&!crashSession&&!standUpSession&&!pickupSession&&!knockdown.isDown)restoreFootLocomotion()
  })
  {
    syncWalkOutfit()
  }
  const riderJoints=getAvatarJoints(figure) as RiderJoints
  const applyGripPose=createEbikeGripPose(figure)
  const ebikeRig=createDynamicEbike(0)
  ebikeRig.root.visible=false
  scene.add(ebikeRig.root)
  const bicycleRig=createDynamicBicycle(0)
  bicycleRig.root.visible=false
  scene.add(bicycleRig.root)
  const carRig=createDynamicCar(0)
  carRig.root.visible=false
  scene.add(carRig.root)
  scene.add(carRig.smokeGroup)
  const searchParams=typeof location!=='undefined'?new URLSearchParams(location.search):null
  const stuntMode=searchParams?.get('stunt')==='1'
  const gtaCarParam=searchParams?.get('gtacar')==='1'
  const defaultCarGta=!verify||gtaCarParam
  let carGtaOverride:boolean|undefined=undefined
  let kickstandStrict=resolveKickstandStrict({verify,param:searchParams?.get('kickstandStrict')??null})
  const carGearbox=createCarGearbox({
    strict:resolveCarStrict({verify,param:searchParams?.get('carStrict')??null}),
    assist:{autoIgnite:touchUi(),autoDrive:touchUi()},
  })
  const carPersistedGearbox=new WeakMap<THREE.Object3D,CarGearboxPersisted>()
  type CarRollawaySession={mesh:THREE.Mesh;sim:CarRollawaySim;beepTimer:number}
  let carRollaway:CarRollawaySession|null=null
  let carEngageKick=0
  let carShake=0, carShakePhase=0, carSpeedArm=0
  let bikeTipShake=0, bikeTipShakePhase=0
  // IDOK-1115：外观预设只改外观，不再白给 motor/controller/battery 等级；个人车性能只看已购升级。
  // G 键只在 素车 + 这辆个人车已拥有的套装 之间切换；debug setMod 设过的预设本次骑行内也可切回。
  const debugRidePresets=new Set<EbikeModPreset>()
  function ebikeCyclePresets():EbikeModPreset[]{
    if(ebikeFx.vehicleType==='shared')return ['stock']
    const id=mountedStaticBike?.userData.instanceId as string|undefined
    const owned=rides?.bikeOwnership==='personal'&&id?getGameState().garage.vehicles[id]:undefined
    return [...ownedEbikePresets(owned?.ownedVisualIds??[]),...debugRidePresets]
  }
  function isPersonalRide(){return rides?.bikeOwnership==='personal'||rides?.bikeOwnership==='test_ride'}
  const ebikeFx=createEbikeFxController()
  const ebikeAudio=createEbikeAudioEngine()
  void ebikeAudio.prepare()
  const carAudio=createCarAudioEngine()
  window.addEventListener(RIDE_SOUND_EVENT,event=>ebikeAudio.setMuted((event as CustomEvent<boolean>).detail))
  const ZERO_RIDE_INPUT:VehicleRideControlInput={gearDelta:0,gearSelect:null,wheelie:false,tuck:false,recover:false,cycleMod:false,parkToggle:false,kickstandToggle:false,headlightCycle:false,turnLeftToggle:false,turnRightToggle:false,hazardToggle:false,horn:false,hornPulse:false,cruiseToggle:false,carHorn:false,carHornPulse:false,ignitionToggle:false,carGearSelect:null,boatLightToggle:false}
  const ebikeMountStartPos=new THREE.Vector3(), ebikeMountStartRot=new Map<RiderJointName,[number,number,number]>()
  let ebikeMountStartYaw=0, ebikeMountElapsed=bikeConfig.mountDuration
  let mountedStaticBike:THREE.Object3D|null=null
  let mountedStaticCar:THREE.Object3D|null=null
  let ebikeState:EbikeTelemetrySnapshot|null=null
  let autoCrashOverride:boolean|undefined=undefined
  const downedBikes=new Set<DownedBikeEntry>()
  const _seatTmp=new THREE.Vector3(), _rigPosTmp=new THREE.Vector3()
  let prevAudioPark=false, prevAudioGear=2, prevAudioLight:EbikeHeadlightMode='off', prevAudioBlink=false, prevAudioHorn=false
  type CrashSession={
    mesh:THREE.Mesh
    kind:'bike'|'bicycle'
    vehicleType:EbikeVehicleType
    paint:number
    modPreset:EbikeModPreset
    battery:number
    side:-1|1
    heading:number
    bikeOriginX:number
    bikeOriginZ:number
    bikeSlideX:number
    bikeSlideZ:number
    riderOffsetX:number
    riderOffsetZ:number
    slideSpeed:number
    elapsed:number
    reason:Exclude<EbikeCrashReason,''>
    damaged?:boolean
    spawnKey?:string
  }
  type StandUpSession={elapsed:number;duration:number;side:-1|1;x:number;y:number;z:number;startYaw:number;targetYaw:number}
  type PickupSession={rec:DownedBikeEntry;elapsed:number;duration:number;startYaw:number}
  let crashSession:CrashSession|null=null
  let standUpSession:StandUpSession|null=null
  let pickupSession:PickupSession|null=null
  let twoWheelOp:TwoWheelOperationalState=createInitialTwoWheelOpState()
  let carHeadlight:TwoWheelHeadlightMode='off'
  let carHeadlightManual=false

  // Unified `.vehicle-action` button shared with `vehicles.ts` and owned by `interact-arbiter.ts`.
  const actionButton=document.querySelector<HTMLButtonElement>('.vehicle-action')??(()=>{
    const b=document.createElement('button')
    b.className='vehicle-action'
    b.setAttribute('aria-keyshortcuts','F')
    b.hidden=true
    document.body.append(b)
    return b
  })()

  // Subtle zero-light ground hint rings for registered commercial venues (docs/commerce-shops-spec.md §2.1).
  const shopHintGroup=new THREE.Group()
  const shopRingGeo=new THREE.RingGeometry(1.15,1.45,32).rotateX(-Math.PI/2)
  const shopRings=listShops().map(shop=>{
    const mat=new THREE.MeshBasicMaterial({
      color:shop.kind==='clothing'?0xffc53d:0x20d6c1,
      transparent:true,
      opacity:.48,
      depthWrite:false,
      side:THREE.DoubleSide,
      fog:false,
    })
    const ring=new THREE.Mesh(shopRingGeo,mat)
    ring.renderOrder=4
    ring.visible=false
    shopHintGroup.add(ring)
    return {shop,ring,mat}
  })
  shopHintGroup.visible=false


  // IDOK-127: Front-of-shop 3-tier exhibition bikes reusing vehicleModel() on Shizijie raised plinths (0 dynamic lights).
  const SHOWROOM_SIGNATURES:Record<PersonalEbikeModelId,StaticBikeVisualOptions>={
    lijiang_light:{paintColor:0x6e9eb5,windshield:'clear',topbox:'none',headlightTier:0},
    city_range:{paintColor:0x266c7a,windshield:'clear',topbox:'delivery',angelEye:true,angelEyeColor:0x58f7ff,goldShock:true,headlightTier:1},
    xiangshan_gt:{paintColor:0x5c2e8a,windshield:'tinted',topbox:'none',underglow:true,underglowColor:0x20d6c1,angelEye:true,angelEyeColor:0xffc53d,goldShock:true,tailWing:true,exhaust:true,headlightTier:2},
  }
  const ebikeShowroomGroup=new THREE.Group()
  ebikeShowroomGroup.name='shizijie-ebike-showroom'
  const showroomBikes=listShops().flatMap(shop=>(shop.displayStands??[]).map((stand,idx)=>{
    const visual=SHOWROOM_SIGNATURES[stand.modelId]
    const mesh=vehicleModel('bike',idx,{visual})
    mesh.name=`showroom-${stand.modelId}`
    mesh.position.set(stand.pos[0],stand.pos[1]+stand.plinthHeight,stand.pos[2])
    mesh.rotation.set(0,stand.yaw,KICKSTAND_REST_ROLL_RAD,'YXZ')
    mesh.userData.showroomStand=stand.id
    mesh.userData.modelId=stand.modelId
    mesh.userData.paintColor=visual.paintColor
    ebikeShowroomGroup.add(mesh)
    return {shop,stand,mesh,snapped:false}
  }))
  ebikeShowroomGroup.visible=false
  scene.add(ebikeShowroomGroup)

  // Live 360° showcase e-bike rig positioned at `stagePos` (d=+4.2m) only while e-bike shop/garage overlay is open.
  const shopEbikeShowcaseRig=createDynamicEbike(0,undefined,'normal')
  shopEbikeShowcaseRig.root.name='shop-ebike-showcase'
  shopEbikeShowcaseRig.root.visible=false


  interface SavedStreetPose {
    yaw:number
    pitch:number
    arm:number
    figurePos:THREE.Vector3
    figureYaw:number
    camPos:THREE.Vector3
    camQuat:THREE.Quaternion
    fov:number
  }
  interface ActiveShopCamera {
    stagePos:THREE.Vector3
    subjectYaw:number
    orbitYaw:number
    orbitPitch:number
    orbitRadius:number
    minRadius:number
    maxRadius:number
    targetHeightOffset:number
    fovDeg:number
  }
  let savedStreetPose:SavedStreetPose|null=null
  let shopCam:ActiveShopCamera|null=null
  const shopLookTarget=new THREE.Vector3()
  let testRideBrakeTimer=0
  let testRideOobSince=0

  function finishActiveTestRide(reason:'timeout'|'out_of_bounds'|'user'|'dismount_far'|'mode_switch'|'purchase'){
    const trial=getGameState().garage.activeTestRide
    if(!trial||!rides)return
    testRideBrakeTimer=0
    testRideOobSince=0
    const restoreFoot=rides.bikeOwnership==='test_ride'||(!rides.bike&&!rides.car&&!rides.boat)
    if(restoreFoot){
      crashSession=null
      standUpSession=null;pickupSession=null
      knockdown.reset();syncKnockdownDomState(false);resetAirTracker()
    }
    for(const rec of downedBikes){
      if(rec.mesh.userData.instanceId!==trial.instanceId)continue
      removeDownedHazard(rec)
      downedBikes.delete(rec)
    }
    const ended=rides.endTestRide(reason)
    if(ended){
      if(restoreFoot){
        releaseDynamicBike()
        ridePose.reset()
        resetMotion()
        clearAvatarPose(figure)
        stopLocomotionActions()
        if(active)restoreFootLocomotion(avatar.clips.idle)
        twoWheelOp=createInitialTwoWheelOpState()
        input.clearRun();input.syncRideHud(null,null)
        applyFootController()
        wasBike=false
      }
      if((!verify||stuntMode)&&reason!=='mode_switch'&&reason!=='purchase'){
        const label=reason==='timeout'?'试驾时间已到，车辆已安全归还车行'
          :reason==='out_of_bounds'?'超出试驾范围，车辆已安全归还车行'
            :reason==='dismount_far'?'已离开试驾车，试驾自动结束'
              :'已结束免费试驾，欢迎回「漓行电驴行」选购'
        window.dispatchEvent(new CustomEvent('walk:toast',{detail:{text:label,ms:2800}}))
      }
    }
  }

  function summonPersonalWithToast(vehicleId?:string){
    if(!soloServices()||!rides)return {ok:false as const,code:'NOT_ON_FOOT' as const}
    const p=sim.body.translation()
    const res=rides.summonPersonalBike({x:p.x,y:p.y-cfg.height/2,z:p.z},yaw,vehicleId)
    if(!verify||stuntMode){
      const msg=res.ok
        ?'个人电摩已送达路边（已挂 P 档并支好边撑），按 F 上车'
        :res.code==='QUIET_ZONE_BLOCKED'
          ?'校园安静区内禁止召唤个人电摩，请走到校外路边'
          :res.code==='COOLDOWN'
            ?`召唤冷却中（剩余 ${Math.ceil((res.cooldownRemainingMs??0)/1000)} 秒）`
            :res.code==='NO_OWNED_VEHICLE'
              ?'车库暂空，前往十字街「漓行电驴行」选购个人电摩'
              :res.code==='NOT_ON_FOOT'
                ?'请先下车到路边步行状态再召唤个人电摩'
                :res.code==='IN_TEST_RIDE'
                  ?'试驾进行中无法召唤个人电摩'
                  :'当前周围空间不足，挪到开阔路边再试'
      window.dispatchEvent(new CustomEvent('walk:toast',{detail:{text:msg,ms:2500}}))
    }
    return res
  }

  onGameEvent(ev=>{
    if(!soloServices())return
    if(ev.type==='shop:buy'){
      ebikeAudio.unlock()
      ebikeAudio.playShopBuySuccess()
      if(!verify||stuntMode){
        window.dispatchEvent(new CustomEvent('walk:toast',{detail:{text:`成交通知：已购入，当前余额 ¥${getGameState().money}`,ms:2600}}))
      }
      if(ev.itemType==='ebike_model'){
        if(getGameState().garage.activeTestRide)finishActiveTestRide('purchase')
        const activeId=getGameState().garage.activeVehicleId
        if(activeId)rides?.spawnPersonalBikeAtBay(ev.shopId,activeId)
      }
    }else if(ev.type==='garage:mod'||ev.type==='garage:service'){
      rides?.refreshPersonalBikeVisual(ev.vehicleId)
      const owned=getGameState().garage.vehicles[ev.vehicleId]
      if(owned&&mountedStaticBike&&mountedStaticBike.userData.instanceId===ev.vehicleId){
        ebikeRig.applyMods(owned.visual,(mountedStaticBike.userData.paint as number|undefined)??0)
      }
    }else if(ev.type==='outfit:equip'||ev.type==='save:loaded'){
      syncWalkOutfit(getGameState().wardrobe)
    }
  })

  onState((s,changed)=>{
    if(changed.has('wardrobe')){
      syncWalkOutfit(s.wardrobe)
    }
  })

  function openSafeWardrobe(){
    if(!active||!shopOverlay)return false
    if(rides?.car||crashSession||standUpSession||pickupSession||knockdown.isDown){
      if(!verify||stuntMode){
        window.dispatchEvent(new CustomEvent('walk:toast',{detail:{text:'请先下车或站稳后再打开随身衣橱',ms:2200}}))
      }
      return false
    }
    return shopOverlay?.openWardrobe()
  }

  const openGarage = ()=>{ if(active)shopOverlay?.openGarage() }

  function syncShopShowcaseBike(){
    if(!shopCam||!shopEbikeShowcaseRig.root.visible)return
    shopEbikeShowcaseRig.update({
      pos:shopCam.stagePos,
      heading:shopCam.subjectYaw,
      groundPitch:0,
      lean:0,
      wheelie:0,
      steerInput:0,
      speed:0,
      kickstandDown:true,
      headlight:env.night>.35?'low':'off',
      night:env.night,
      dt:0,
    })
  }

  const shopRay=new R.Ray({x:0,y:0,z:0},{x:0,y:1,z:0})
  const shopBall=new R.Ball(.22)
  const shopCamDir=new THREE.Vector3()
  const shopCamId={x:0,y:0,z:0,w:1}
  const shopWallFilter=(coll:R.Collider)=>{const kind=sim.kinds.get(coll.handle);return kind!==undefined&&kind!=='tree'}
  function updateShopShowcaseCamera(){
    if(!shopCam)return
    syncShopShowcaseBike()
    const focusY=shopCam.stagePos.y+shopCam.targetHeightOffset
    shopLookTarget.set(shopCam.stagePos.x,focusY,shopCam.stagePos.z)
    const cosP=Math.cos(shopCam.orbitPitch)
    shopCamDir.set(
      Math.sin(shopCam.orbitYaw)*cosP,
      Math.sin(shopCam.orbitPitch),
      Math.cos(shopCam.orbitYaw)*cosP,
    ).normalize()
    let dist=shopCam.orbitRadius
    shopRay.origin={x:shopLookTarget.x,y:shopLookTarget.y,z:shopLookTarget.z}
    shopRay.dir={x:shopCamDir.x,y:shopCamDir.y,z:shopCamDir.z}
    const rayHit=sim.world.castRay(shopRay,dist,true,undefined,undefined,sim.capsule,undefined,shopWallFilter)
    if(rayHit)dist=Math.min(dist,Math.max(.75,rayHit.timeOfImpact-.22))
    const shapeHit=sim.world.castShape(shopLookTarget,shopCamId,shopCamDir,shopBall,.02,dist,false,undefined,undefined,sim.capsule,undefined,shopWallFilter)
    if(shapeHit)dist=Math.min(dist,Math.max(.75,shapeHit.time_of_impact-.05))
    camera.position.copy(shopLookTarget).addScaledVector(shopCamDir,dist)
    camera.lookAt(shopLookTarget)
  }

  let shopOverlay: ShopOverlayHandle | undefined
  function mountOverlay(mountShopOverlay: typeof import('../ui/shop-overlay').mountShopOverlay){
    return mountShopOverlay({
    onBeforeOpen(shop,overlayMode){
      fishing?.suspend()
      input.clearTransientInput(true)
      held=true;external=null;rides?.stop();vx=vz=0
      savedStreetPose={
        yaw,pitch,arm,
        figurePos:figure.position.clone(),
        figureYaw:figure.rotation.y,
        camPos:camera.position.clone(),
        camQuat:camera.quaternion.clone(),
        fov:camera.fov,
      }
      smoking?.setFirstPerson(false)
      if(!rides?.bike&&!rides?.boat&&!rides?.car&&!crashSession&&!standUpSession&&!pickupSession&&!knockdown.isDown&&(overlayMode==='wardrobe'||shop?.kind==='clothing')){
        emote.reset();smoking?.resetPose();holdLayer.reset();locomotion.halt()
        restoreFootLocomotion(avatar.clips.idle)
      }
      const isEbikeShowcase=shop?.kind==='ebike'||overlayMode==='garage'||overlayMode==='service'
      if(shop){
        const sx=shop.cameraRig.stagePos[0], sz=shop.cameraRig.stagePos[2]
        const sy=supportAt(sx,sz,shop.cameraRig.stagePos[1])?.y??figure.position.y
        shopCam={
          stagePos:new THREE.Vector3(sx,sy,sz),
          subjectYaw:shop.facingYaw,
          orbitYaw:shop.cameraRig.stageYaw,
          orbitPitch:shop.cameraRig.pitchRad,
          orbitRadius:shop.cameraRig.orbitRadius,
          minRadius:shop.cameraRig.minRadius,
          maxRadius:shop.cameraRig.maxRadius,
          targetHeightOffset:shop.cameraRig.targetHeightOffset,
          fovDeg:shop.cameraRig.fovDeg,
        }
        if(shop.kind==='clothing'){
          shopEbikeShowcaseRig.root.visible=false
          figure.position.set(sx,sy+soleOffset,sz)
          figure.rotation.y=shop.cameraRig.stageYaw+avatar.yaw
          figure.visible=true
        }else if(isEbikeShowcase){
          figure.visible=false
          shopEbikeShowcaseRig.root.visible=true
        }
        camera.fov=shopCam.fovDeg
        camera.updateProjectionMatrix()
        updateShopShowcaseCamera()
      }else if(overlayMode==='wardrobe'){
        shopEbikeShowcaseRig.root.visible=false
        figure.visible=true
        shopCam={
          stagePos:figure.position.clone(),
          subjectYaw:figure.rotation.y,
          orbitYaw:figure.rotation.y+Math.PI+0.16,
          orbitPitch:.12,
          orbitRadius:2.55,
          minRadius:1.75,
          maxRadius:4.0,
          targetHeightOffset:.96,
          fovDeg:40,
        }
        camera.fov=shopCam.fovDeg
        camera.updateProjectionMatrix()
        updateShopShowcaseCamera()
      }else{
        shopCam={
          stagePos:figure.position.clone(),
          subjectYaw:yaw+Math.PI*.75,
          orbitYaw:yaw+Math.PI,
          orbitPitch:.18,
          orbitRadius:isEbikeShowcase?2.9:3.1,
          minRadius:2.0,
          maxRadius:4.6,
          targetHeightOffset:isEbikeShowcase?.72:1.05,
          fovDeg:44,
        }
        if(isEbikeShowcase){
          figure.visible=false
          shopEbikeShowcaseRig.root.visible=true
        }else{
          shopEbikeShowcaseRig.root.visible=false
        }
        camera.fov=shopCam.fovDeg
        camera.updateProjectionMatrix()
        updateShopShowcaseCamera()
      }
    },
    onPreviewEbike(preview){
      const paintIdx=preview.modelId==='lijiang_light'?0:preview.modelId==='city_range'?2:3
      shopEbikeShowcaseRig.setVehicleType('normal',paintIdx)
      shopEbikeShowcaseRig.applyMods(preview.visual,paintIdx)
      syncShopShowcaseBike()
    },
    onOrbitDrag(dx,dy){
      if(!shopCam)return
      shopCam.orbitYaw-=dx*.008
      shopCam.orbitPitch=THREE.MathUtils.clamp(shopCam.orbitPitch+dy*.005,.04,.65)
      updateShopShowcaseCamera()
    },
    onOrbitZoom(delta){
      if(!shopCam)return
      shopCam.orbitRadius=THREE.MathUtils.clamp(shopCam.orbitRadius+delta*.003,shopCam.minRadius,shopCam.maxRadius)
      updateShopShowcaseCamera()
    },
    onPreviewOutfit(equipped){
      outfitController.setPreview(equipped)
    },
    onPreviewRollback(equipped){
      outfitController.clearPreview()
      outfitController.applyEquipped(equipped,{
        ridingEbike:Boolean(rides?.bike&&rides.rideKind!=='bicycle'),
        autoHelmetOnRide:getGameState().wardrobe.autoHelmetOnRide,
      })
    },
    onStartTestRide(shopId,modelId){
      if(!rides)return
      const res=rides.startTestRide(shopId,modelId)
      if(res.ok){
        testRideBrakeTimer=0
        testRideOobSince=0
        if(!verify||stuntMode){
          window.dispatchEvent(new CustomEvent('walk:toast',{detail:{text:`免费试驾「${PERSONAL_EBIKE_MODELS[modelId].name}」已发车（限时 90 秒 / 350 米范围）`,ms:2800}}))
        }
      }else if(!verify||stuntMode){
        window.dispatchEvent(new CustomEvent('walk:toast',{detail:{text:'当前无法开启试驾，请稍后重试',ms:2200}}))
      }
    },
    onSummonVehicle(vehicleId){
      summonPersonalWithToast(vehicleId)
    },
    onAfterClose(_shopId,reason:ShopCloseReason){
      const restored=savedStreetPose
      savedStreetPose=null
      shopCam=null
      shopEbikeShowcaseRig.root.visible=false
      firstPersonHidden=false
      figure.visible=active
      if(restored){
        camera.fov=restored.fov
        camera.updateProjectionMatrix()
        if(reason!=='fly'&&reason!=='teleport'&&reason!=='testride'){
          yaw=restored.yaw;pitch=restored.pitch;arm=restored.arm
          figure.position.copy(restored.figurePos)
          figure.rotation.y=restored.figureYaw
          camera.position.copy(restored.camPos)
          camera.quaternion.copy(restored.camQuat)
          if(active)follow(0,true)
        }
      }
      held=false
      input.clearTransientInput(true)
      fishing?.resume()
    },
  })

  }
  function syncShopOverlay(){
    shopOverlay?.dispose()
    const services=soloServices()
    if (services) {
      shopOverlay=mountOverlay(services.mountShopOverlay)
      scene.add(shopHintGroup, shopEbikeShowcaseRig.root)
      window.addEventListener('game:open-garage', openGarage)
      window.addEventListener('game:open-wardrobe', openSafeWardrobe)
    } else {
      shopOverlay=undefined
      scene.remove(shopHintGroup, shopEbikeShowcaseRig.root)
      window.removeEventListener('game:open-garage', openGarage)
      window.removeEventListener('game:open-wardrobe', openSafeWardrobe)
    }
  }
  syncShopOverlay()
  onPlayMode(mode=>{
    if(mode==='tour'){
      shopHintGroup.visible=false
      if(getGameState().garage.activeTestRide) finishActiveTestRide('mode_switch')
    }else if(mode==='solo'&&rides?.bike&&rides.rideKind==='bike'&&rides.bikeOwnership==='shared'){
      // Dismount any unpaid tour-mode roadside e-bike so switching Tour -> Solo cannot bypass ¥2 unlock & 18 km/h cap.
      const pNow=sim.body.translation();poseInterp.snap(pNow.x,pNow.y,pNow.z,rides.heading);follow(0,true)
      rides.interact()
      if(rides.bike)rides.dismount()
    }
    syncShopOverlay()
  })

  function buildInteractionContext(){
    const pos=rides?.boat?.position??sim.body.translation()
    const footY=rides?.boat?pos.y:pos.y-cfg.height/2
    const quietZone=getQuietZoneAt(pos.x,pos.z)
    const vSnap=rides?.getInteractSnapshot()??{
      aboardKind:null,tourDisembarkQueued:false,nearDownedVehicle:null,nearVehicle:null,nearDamagedVehicle:null,nearBoat:null,
    }
    const soloEnabled=getPlayMode()==='solo'
    const handoverReady=Boolean(trafficDutyRef?.isHandoverReady?.())
    const modalOrOverlayBlocked=combat.f.down||!!combat.f.helping||isModalOrOverlayOpen()||document.body.dataset.photo==='on'||!!shopOverlay?.isOpen()||!!trafficDutyRef?.isStoryOpen()||(!!trafficDutyRef?.isTerminalOpen()&&!handoverReady)
    const shopHit=soloEnabled && findNearbyShopTrigger(pos.x,pos.z,footY,{playerInQuietZone:!!quietZone})
    const drinksCand=!shopHit?drinksBridge?.getCandidate()??null:null
    const nearShop=shopHit
      ? {shopId:shopHit.shop.shopId,brandName:shopHit.shop.brandName,displayName:shopHit.shop.displayName,distance:shopHit.distance}
      : drinksCand
        ? {
            shopId: drinksCand.shopId,
            brandName: drinksCand.brandName,
            displayName: drinksCand.actionLabel
              ? drinksCand.actionLabel
              : drinksCand.hasReadyOrder
                ? `取杯 · ${drinksCand.brandName}`
                : drinksCand.insideShop
                  ? `点单 · ${drinksCand.brandName}`
                  : drinksCand.brandName,
            distance: drinksCand.distanceM,
          }
        : null
    const serviceHit=soloEnabled && findNearbyServiceBay(pos.x,pos.z,footY,{playerInQuietZone:!!quietZone})
    const nearServiceBay=serviceHit?{shopId:serviceHit.shop.shopId,displayName:serviceHit.shop.displayName,distance:serviceHit.distance}:null
    const crashed=!!crashSession||document.body.dataset.rideCrash==='1'||knockdown.isDown
    const standingUp=!!standUpSession
    const pickingUpKind=pickupSession?pickupSession.rec.kind:null
    const dutyCand=trafficDutyRef?.getInteractCandidate({
      active,modalOrOverlayBlocked,crashed,standingUp,pickingUpKind,
      aboardKind:vSnap.aboardKind,nearDownedVehicle:vSnap.nearDownedVehicle,nearShop,nearServiceBay,
    })??null
    const nearTicketHandover=dutyCand?.action==='handover_ticket'?{label:dutyCand.label,distance:dutyCand.distance,canDeliverNow:dutyCand.canDeliverNow}:null
    const nearDutyOfficer=dutyCand?.action==='talk_officer'?{label:dutyCand.label,distance:dutyCand.distance}:null
    const nearTrafficViolator=dutyCand?.action==='whistle_cite'?{label:dutyCand.label,violation:dutyCand.violation,fineYuan:dutyCand.fineYuan,action:dutyCand.action}:null
    return {
      active, soloEnabled, modalOrOverlayBlocked, crashed, standingUp, pickingUpKind,
      aboardKind:vSnap.aboardKind,
      tourDisembarkQueued:vSnap.tourDisembarkQueued,
      inQuietZone:!!quietZone,
      nearDownedVehicle:vSnap.nearDownedVehicle,
      nearShop,
      nearServiceBay,
      nearTicketHandover,
      nearTrafficViolator,
      nearDutyOfficer,
      nearVehicle:vSnap.nearVehicle,
      nearDamagedVehicle:vSnap.nearDamagedVehicle??null,
      nearBoat:vSnap.nearBoat,
    }
  }

  const interactArbiter=createInteractArbiter({
    getContext:buildInteractionContext,
    startRescue:limit=>combat.start(limit),
    stopRescue:()=>combat.stop(),
    onOpenShop(shopId){
      if(shopId==='wangcheng_drinks_shop'){drinksBridge?.interact();return}
      const shop=getShop(shopId)
      if(!shop)return
      shopOverlay?.openShop(shop.shopId)
    },
    onOpenService(shopId){
      shopOverlay?.openServiceBay(shopId)
    },
    onHandoverTicket(){
      void trafficDutyRef?.interact()
    },
    onTalkOfficer(){
      void trafficDutyRef?.interact()
    },
    onWhistleCite(){
      void trafficDutyRef?.interact()
    },
    onVehicleOrBoatInteract(){
      // The tick has not finished getting off yet; boarding another vehicle now would charge and skip its mount (IDOK-449).
      if((wasBike&&!rides?.bike)||(wasCar&&!rides?.car))return
      if(rides?.car||rides?.bike){
        const pNow=sim.body.translation()
        poseInterp.snap(pNow.x,pNow.y,pNow.z,rides.heading)
        follow(0,true)
      }
      rides?.interact()
      publishMountedEbike()
    },
    onDamagedVehicleInteract(){
      const now=performance.now()
      if(now-lastDamagedHintAt<1800)return
      lastDamagedHintAt=now
      window.dispatchEvent(new CustomEvent('walk:toast',{detail:{text:'该共享电动车已摔坏报废，无法再次解锁或骑行',ms:2200}}))
    },
    onSoftHint(text){
      window.dispatchEvent(new CustomEvent('walk:toast',{detail:{text,ms:2200}}))
    },
    onDecisionChange(decision){
      if(decision.label&&!decision.disabled){
        const kind=decision.action==='open_shop'?'shop':decision.action==='open_service'?'service':decision.action==='dismount'?'dismount':decision.action==='pickup_downed'?'pickup':decision.action==='board_boat'?'boat':(decision.action==='handover_ticket'||decision.action==='whistle_cite'||decision.action==='talk_officer')?'hint':'vehicle'
        setPrompt({key:'F',text:decision.label,kind})
      }else{
        setPrompt(null)
      }
    },
  })
  actionButton.onclick=()=>interactArbiter.trigger()

  function syncGameTravelState(){
    const pos=rides?.boat?.position??sim.body.translation()
    const quietZone=getQuietZoneAt(pos.x,pos.z)
    let mode:PlayerMode='foot'
    let vehicleState:ActiveVehicleState|null=null
    if(rides?.car){
      mode='car'
      const tel=rides.carTelemetry
      vehicleState={
        kind:'car',
        id:`car_world:${rides.car.uuid}`,
        speedKmh:tel?.kmh??Math.round(Math.abs(rides.speed)*3.6),
        gear:tel?.gearLabel==='R'?'R':tel?.gearLabel==='N'?'N':'D',
        damage:0,
      }
    }else if(rides?.bike){
      const isBicycle=rides.rideKind==='bicycle'
      mode=isBicycle?'bike':'ebike'
      const tel=rides.ebikeTelemetry
      const ownership=(rides.bike.userData.ownership as ActiveVehicleState['ownership']|undefined)??(rides.isShared?'shared':'personal')
      const gearLabel=(tel?.parkLocked?'P':tel?.gearLabel) as ActiveVehicleState['gearLabel']|undefined
      const instanceId=rides.bikeInstanceId
      const ownedDur=instanceId?getGameState().garage.vehicles[instanceId]?.durabilityPct:undefined
      const durabilityPct=ownedDur??rides.bikeDurabilityPct
      vehicleState={
        kind:isBicycle?'bike':'ebike',
        id:instanceId??`${rides.isShared?'shared_ebike':'world_ebike'}:${rides.bike.uuid}`,
        speedKmh:tel?.kmh??Math.round(Math.abs(rides.speed)*3.6),
        gear:tel?.parkLocked?'N':'D',
        damage:THREE.MathUtils.clamp(1-durabilityPct/100,0,1),
        ownership,
        modelId:rides.bikeModelId??undefined,
        gearLabel,
        batteryPct:tel?.batteryPct??rides.ebikeBattery,
        durabilityPct,
        parkLocked:tel?.parkLocked??false,
      }
    }else if(rides?.boat){
      mode='boat'
      vehicleState={kind:'boat',id:rides.freeKind??'tour_boat',speedKmh:Math.round(Math.abs(rides.speed)*3.6),damage:0}
    }
    outfitController.setRidingEbike(Boolean(rides?.bike&&rides.rideKind!=='bicycle'))
    updateTravel(mode,vehicleState,{quiet:!!quietZone,name:quietZone?.name,carFree:!!getCarFreeAt(pos.x,pos.z)})
  }

  function updateShopHintRings(x:number,z:number,footY:number){
    let anyShowroomVisible=false
    for(const item of showroomBikes){
      const d=Math.hypot(item.stand.pos[0]-x,item.stand.pos[2]-z)
      const show=active&&d<115
      item.mesh.visible=show
      if(show){
        anyShowroomVisible=true
        if(!item.snapped){
          const lmHit=sim.surface(item.stand.pos[0],item.stand.pos[2],'landmark',item.stand.pos[1]+1.2,2.4)
          if(lmHit){
            item.mesh.position.y=lmHit.y
            item.snapped=true
          }else{
            const baseY=supportAt(item.stand.pos[0],item.stand.pos[2],footY)?.y??item.stand.pos[1]
            item.mesh.position.y=baseY+item.stand.plinthHeight
          }
        }
      }
    }
    ebikeShowroomGroup.visible=anyShowroomVisible
    const onFoot=getPlayMode()==='solo'&&active&&!rides?.car&&!rides?.bike&&!rides?.boat&&!shopOverlay?.isOpen()
    shopHintGroup.visible=onFoot
    if(!onFoot)return
    const wave=.5+.5*Math.sin(performance.now()*.0045)
    for(const item of shopRings){
      const dist=Math.hypot(item.shop.triggerPos[0]-x,item.shop.triggerPos[2]-z)
      if(dist>item.shop.hintRadius){item.ring.visible=false;continue}
      const gy=supportAt(item.shop.triggerPos[0],item.shop.triggerPos[2],footY)?.y??item.shop.triggerPos[1]
      const inReach=dist<=item.shop.triggerRadius
      item.ring.visible=true
      item.ring.position.set(item.shop.triggerPos[0],gy+.08,item.shop.triggerPos[2])
      item.ring.scale.setScalar(inReach?1+.06*wave:1.05+.08*wave)
      item.mat.opacity=inReach?.72+.18*wave:.28+.15*wave
    }
  }
  function locateParkedBike(){
    if(!active||isModalOrOverlayOpen()||shopOverlay?.isOpen()||!rides||rides.bike||rides.car||rides.boat)return false
    const {x,z}=sim.body.translation()
    const target=rides.locateBike(x,z)
    if(target)window.dispatchEvent(new CustomEvent('walk:locate-bike',{detail:target}))
    else window.dispatchEvent(new CustomEvent('walk:toast',{detail:{text:'没有可定位的电动车',ms:2400}}))
    return true
  }
  let sharedWheelieHintAt=0
  let lastDamagedHintAt=0
  window.addEventListener('walk:hail',()=>{if(!knockdown.isDown)locateParkedBike()})
  window.addEventListener('keydown',event=>{
    if(active&&cigarette.active&&!event.repeat&&!isGlobalHotkeyBlocked(event.target)&&!isModalOrOverlayOpen()){
      if(event.code==='Escape'){selectSlot('hand')}
    }
    if(active)ebikeAudio.unlock()
    if(active&&rides?.car&&!event.repeat&&!isGlobalHotkeyBlocked(event.target)){
      if(event.code==='KeyK'){
        event.preventDefault()
        handleCarGearboxResult(carGearbox.ignition(undefined,rides.speed))
        return
      }
      if(event.code==='Digit0'){
        event.preventDefault()
        handleCarGearboxResult(carGearbox.shift('P',{speedMs:rides.speed,brake:lastCarBraking}))
        return
      }
      if(event.code==='KeyB'){
        event.preventDefault()
        const on=carGearbox.toggleHazard()
        if(!verify||stuntMode)window.dispatchEvent(new CustomEvent('walk:toast',{detail:{text:on?'轿车双闪已开启':'轿车双闪已关闭',ms:1400}}))
        return
      }
    }
    if(active&&rides?.boat&&!event.repeat&&!isGlobalHotkeyBlocked(event.target)&&event.code==='KeyL'){
      event.preventDefault()
      const lit=rides.toggleBoatLight(env.night)
      boatLightCached=lit;boatLightDirty=false;boatLightNightPrev=env.night>.12
      window.dispatchEvent(new CustomEvent('walk:boat-light',{detail:{lit,manual:true}}))
      if(!verify||stuntMode)window.dispatchEvent(new CustomEvent('walk:toast',{detail:{text:lit?'船灯已点亮':'船灯已关闭',ms:1400}}))
      return
    }
    if(active && !knockdown.isDown && event.code==='KeyL' && !event.repeat && !isGlobalHotkeyBlocked(event.target) && locateParkedBike())return
    if(active&&!event.repeat&&event.code==='KeyO'&&!isGlobalHotkeyBlocked(event.target)&&!isModalOrOverlayOpen()&&!shopOverlay?.isOpen()){
      openSafeWardrobe()
      return
    }
  })
  let prevTwoWheelSpeed=0
  let bicyclePedalPhase=0, bicycleFootWeight=1
  let prevCarSpeed=0, prevCarObstacle='', lastCarBraking=false
  let actionButtonEl:HTMLButtonElement|null=null
  const MAX_WORLD_DAMAGED_BIKES=3
  const DAMAGED_BIKE_RECYCLE_DIST_M=60
  const downedHazardGeo=buildLampClusterGeometry([
    ...([-1,1] as const).map(side=>({
      channel:0 as const,
      pos:[side*.17,.72,-.54] as const,
      size:[.075,.05,.06] as const,
      dir:[side*.35,.25,-.90] as const,
      color:LIGHT_PALETTE.amberTurn,
      offColor:0x4e3c1b,
      haloSize:.46,
    })),
    ...([-1,1] as const).map(side=>({
      channel:0 as const,
      pos:[side*.17,.64,.52] as const,
      size:[.075,.05,.06] as const,
      dir:[side*.35,.25,.90] as const,
      color:LIGHT_PALETTE.amberTurn,
      offColor:0x4e3c1b,
      haloSize:.48,
    })),
  ])
  const downedDamagedHazardGeo=buildLampClusterGeometry([
    ...([-1,1] as const).map(side=>({
      channel:0 as const,
      pos:[side*.17,.72,-.54] as const,
      size:[.08,.055,.065] as const,
      dir:[side*.35,.25,-.90] as const,
      color:0xe64b32,
      offColor:0x521d16,
      haloSize:.52,
    })),
    ...([-1,1] as const).map(side=>({
      channel:0 as const,
      pos:[side*.17,.64,.52] as const,
      size:[.08,.055,.065] as const,
      dir:[side*.35,.25,.90] as const,
      color:0xe64b32,
      offColor:0x521d16,
      haloSize:.54,
    })),
  ])
  const downedHazardCluster=createLampClusterMaterial()
  downedHazardCluster.setChannel(0,1.45)
  function attachDownedHazard(mesh:THREE.Mesh,damaged=false){
    const g=new THREE.Group()
    g.name='downed-hazard-flashers'
    const lamps=new THREE.Mesh(damaged?downedDamagedHazardGeo:downedHazardGeo,downedHazardCluster.materials)
    lamps.renderOrder=3
    g.add(lamps)
    mesh.add(g)
    return g
  }
  function removeDownedHazard(rec:DownedBikeEntry){
    if(rec.hazardOverlay){rec.hazardOverlay.removeFromParent();rec.hazardOverlay=undefined}
    if(rec.damagedSign){rec.damagedSign.removeFromParent();rec.damagedSign=undefined}
  }
  function recycleDownedDamagedEntry(rec:DownedBikeEntry){
    removeDownedHazard(rec)
    rides?.recycleDamagedBike(rec.mesh)
    downedBikes.delete(rec)
  }
  function syncCarDomDataset(){
    if(rides?.car&&carGearbox.strict){
      document.body.dataset.carIgnition=carGearbox.ignitionState
      document.body.dataset.carGear=carGearbox.selector
    }else{
      delete document.body.dataset.carIgnition
      delete document.body.dataset.carGear
    }
  }
  function handleCarGearboxEvent(ev:CarGearboxEvent|0|undefined){
    if(!ev)return
    if(ev.type==='crank_start'){
      ebikeAudio.playCarCrank()
      window.dispatchEvent(new CustomEvent('walk:car-ignition',{detail:{ignition:'cranking'}}))
    }else if(ev.type==='engine_started'){
      ebikeAudio.playCarEngineStart()
      carRig.triggerImpact(.14)
      carShake=Math.max(carShake,.18)
      window.dispatchEvent(new CustomEvent('walk:car-ignition',{detail:{ignition:'on'}}))
      if(!verify||stuntMode)window.dispatchEvent(new CustomEvent('walk:toast',{detail:{text:'发动机已启动 · 按 E 挂 D 挡起步',ms:1800}}))
    }else if(ev.type==='engine_stopped'){
      ebikeAudio.playCarEngineStop()
      window.dispatchEvent(new CustomEvent('walk:car-ignition',{detail:{ignition:'off'}}))
      if(!verify||stuntMode)window.dispatchEvent(new CustomEvent('walk:toast',{detail:{text:'发动机已熄火',ms:1500}}))
    }else if(ev.type==='shifted'){
      ebikeAudio.playCarShift(ev.to)
      if(ev.engageKick!==0)carEngageKick=ev.engageKick
      window.dispatchEvent(new CustomEvent('walk:car-gear',{detail:{from:ev.from,to:ev.to}}))
      if(!verify||stuntMode){
        const msg=ev.to==='P'?'已挂入 P 挡驻车':ev.to==='R'?'已挂入 R 挡倒车':ev.to==='N'?'已挂入 N 空挡':'已挂入 D 挡前进'
        window.dispatchEvent(new CustomEvent('walk:toast',{detail:{text:msg,ms:1400}}))
      }
    }else if(ev.type==='reject'){
      window.dispatchEvent(new CustomEvent('walk:car-reject',{detail:{action:ev.action,reason:ev.reason,text:ev.text}}))
      if(!verify||stuntMode)window.dispatchEvent(new CustomEvent('walk:toast',{detail:{text:ev.text,ms:2000}}))
    }
    syncCarDomDataset()
  }
  function handleCarGearboxResult(res:CarGearboxResult):CarGearboxResult{
    handleCarGearboxEvent(res.event)
    return res
  }
  function settleCarRollaway(emitPhase:'stop'|'epb'|'remount'='stop'){
    if(!carRollaway)return
    const sess=carRollaway
    carRollaway=null
    const reason=sess.sim.stopReason||(emitPhase==='epb'?'epb':'stopped')
    if(emitPhase!=='remount'){
      carPersistedGearbox.set(sess.mesh,{ignition:'off',selector:'P',hazard:false})
      rides?.parkRolledCar(sess.mesh,sess.sim.x,sess.sim.y,sess.sim.z,sess.sim.heading,sess.sim.pitch)
      if(!rides?.car)releaseDynamicCar()
    }
    window.dispatchEvent(new CustomEvent('walk:car-rollaway',{detail:{phase:emitPhase,distance:+sess.sim.distance.toFixed(3),reason}}))
  }
  function findDownedNear(x:number,z:number,radius=.95):DownedBikeEntry|null{
    let best:DownedBikeEntry|null=null, bestD=radius
    for(const rec of downedBikes){
      if(rec.tip||rec.damaged)continue
      const d=Math.hypot(rec.x-x,rec.z-z)
      if(d<bestD){bestD=d;best=rec}
    }
    return best
  }
  function syncAllDownedPoses(dt=0,playerX?:number,playerZ?:number){
    const flashOn=((performance.now()*.0018)%1)<.5
    const cdt=Math.min(.12,Math.max(0,dt))
    const pPos=sim.body.translation()
    for(const rec of downedBikes){
      if(rec.damaged&&playerX!==undefined&&playerZ!==undefined){
        if(Math.hypot(rec.x-playerX,rec.z-playerZ)>DAMAGED_BIKE_RECYCLE_DIST_M){
          recycleDownedDamagedEntry(rec)
          continue
        }
      }
      if(rec.tip&&cdt>0){
        const stepRes=stepTipOver(rec.tip,cdt)
        rec.roll=-rec.side*rec.tip.roll
        rec.lift=tipLift(rec.tip.roll,rec.tip.hop)
        if(stepRes&&typeof stepRes==='object'){
          ebikeAudio.playTipOverImpact(stepRes.impact)
          const dist=Math.hypot(rec.x-pPos.x,rec.z-pPos.z)
          if(dist<6)bikeTipShake=Math.max(bikeTipShake,.12*stepRes.impact)
          if(stepRes.bounce===1){
            if(rec.kind==='bike'&&rec.battery>0&&!rec.hazardOverlay)rec.hazardOverlay=attachDownedHazard(rec.mesh)
            window.dispatchEvent(new CustomEvent('walk:ebike-tipover',{detail:{phase:'impact',impact:stepRes.impact,bounce:stepRes.bounce,side:rec.side,wallLean:!!rec.wallLean}}))
            if(!verify||kickstandStrict||stuntMode)window.dispatchEvent(new CustomEvent('walk:toast',{detail:{text:'电动车倒了 · 靠近按 F 扶起',ms:2400}}))
          }
        }
        if(stepRes==='rest'||rec.tip.phase==='rest'){
          rec.roll=-rec.side*rec.tip.restRoll
          rec.lift=tipLift(rec.tip.restRoll,0)
          rec.tip=undefined
          rec.mesh.userData.tipping=false
          window.dispatchEvent(new CustomEvent('walk:ebike-tipover',{detail:{phase:'rest',side:rec.side,wallLean:!!rec.wallLean}}))
        }
      }
      if(rec.hazardOverlay)rec.hazardOverlay.visible=true
      if(rec.damagedSign){
        rec.damagedSign.visible=rec.mesh.visible
        rec.damagedSign.position.set(rec.x,rec.y+1.1,rec.z)
      }
      if(pickupSession?.rec===rec)continue
      rec.mesh.visible=true
      rec.mesh.position.set(rec.x,rec.y+rec.lift,rec.z)
      rec.mesh.rotation.set(0,rec.yaw,rec.roll,'YXZ')
    }
    downedHazardCluster.setChannel(0,flashOn?1.45:0)
  }
  function clearAllDowned(){
    for(const rec of [...downedBikes]){
      if(rec.damaged){
        recycleDownedDamagedEntry(rec)
        continue
      }
      removeDownedHazard(rec)
      rec.mesh.userData.downed=false
      rec.mesh.position.set(rec.x,rec.y,rec.z)
      rec.mesh.rotation.set(0,rec.yaw,0,'YXZ')
    }
    downedBikes.clear()
  }
  function releaseDynamicCar(){
    if(mountedStaticCar){mountedStaticCar.visible=true;mountedStaticCar=null}
    carRig.root.visible=false
    carRig.clearEffects()
    carAudio.stop()
    prevCarSpeed=0;prevCarObstacle='';lastCarBraking=false;carShake=0;carSpeedArm=0
  }
  function releaseDynamicBike(){
    if(mountedStaticBike){mountedStaticBike.visible=true;mountedStaticBike=null}
    ebikeRig.root.visible=false
    bicycleRig.root.visible=false
    ebikeFx.reset()
    ebikeAudio.stopContinuous()
    ebikeState=null
    prevTwoWheelSpeed=0
    bicyclePedalPhase=0;bicycleFootWeight=1
    prevAudioPark=false;prevAudioGear=2;prevAudioLight='off';prevAudioBlink=false;prevAudioHorn=false
  }
  function resetEbikeForMount(ride:NonNullable<typeof rides>,bike:NonNullable<NonNullable<typeof rides>['bike']>){
    const vType:EbikeVehicleType=ride.vehicleType??(ride.isShared||bike.userData.shared?'shared':'normal')
    const savedBat=(bike.userData.battery as number|undefined)??ride.ebikeBattery??100
    const visualMods=bike.userData.visualMods as PersistedEbikeVisual|undefined
    const isPersonalOrTest=ride.bikeOwnership==='personal'||ride.bikeOwnership==='test_ride'
    const savedMod:EbikeModPreset=vType==='shared'?'stock':(visualMods?.preset??(bike.userData.modPreset as EbikeModPreset|undefined)??'stock')
    ebikeFx.resetForMount(vType,savedBat)
    ebikeFx.setModPreset(savedMod)
    debugRidePresets.clear()
    if(!isPersonalOrTest){
      ride.setEbikeUpgrades(null)
    }
    return {vType,visualMods}
  }
  // IDOK-449: pressing F charges the unlock fee and takes the bike at once, but the mount itself runs in
  // the next tick. When the browser holds frames back (a busy GPU delayed one by 16-25 s) the player had
  // paid and still saw no ride. Publish the riding state and HUD in the same turn as the charge.
  function publishMountedEbike(){
    if(!rides||wasBike||wasCar)return
    if(rides.bike&&rides.rideKind==='bike'){
      resetEbikeForMount(rides,rides.bike)
      ebikeState=ebikeFx.step(0,{speed:0,heading:rides.heading,lean:0,steerInput:0,braking:false,obstacle:'',allowAutoCrash:false},ZERO_RIDE_INPUT)
      input.syncRideHud(ebikeState,'bike')
    }else if(!rides.bike&&ebikeState&&!crashSession){
      // Off again before any tick saw the ride, so the tick's own release never runs.
      releaseDynamicBike();input.syncRideHud(null,null)
    }
  }
  let fishing:ReturnType<typeof import('../fishing/session').createFishing>|undefined
  let fishingLoad:Promise<NonNullable<typeof fishing>>|undefined
  const loadFishing=()=>fishingLoad??=import('../fishing/session').then(module=>fishing=module.createFishing({
    canUse:()=>active&&!isPassengerRiding()&&!combat.f.down&&!knockdown.isDown&&!rides?.bike&&!rides?.boat&&!rides?.car&&!shopOverlay?.isOpen()&&!document.querySelector('.hotbar[hidden]'),
    position:()=>sim.body.translation(),heading:()=>facing-avatar.yaw-Math.PI,
    onLand:(x,z)=>{const tile=sim.tileAt(x,z),data=tile&&stream.loaded.get(tile)
      return !!tile&&!!data&&data.water[Math.round((z-tile.z)/4)*65+Math.round((x-tile.x)/4)]===-32768},
    // 水面按 4 m 网格记录，比实际岸线粗：脚底高出水面就是站在岸上（IDOK-487）。
    ashore:()=>{const p=sim.body.translation(),tile=sim.tileAt(p.x,p.z),data=tile&&stream.loaded.get(tile)
      if(!tile||!data)return false
      return standsClear(p.y-cfg.height/2,data.water[Math.round((p.z-tile.z)/4)*65+Math.round((p.x-tile.x)/4)])},
    waterAt:(x,z)=>openWater(x,z,(west,north)=>{
      const tile=sim.tileAt(west,north),data=tile&&stream.loaded.get(tile)
      if(!tile||!data?.batch.pond)return
      const heights=data.groundMesh.geometry.getAttribute('position')
      return {corner:(north-tile.z)/4*65+(west-tile.x)/4,water:data.water,bed:data.underlay,ground:index=>heights.getY(index)}
    },sim.coveredWater),face:(angle)=>{yaw=angle+Math.PI;facing=yaw+avatar.yaw;figure.rotation.y=facing},
    teleport:(x,z,angle)=>enter(x,z,angle,'fishing'),hand:()=>avatarRig.attachmentAt?.('hand_r')??figure.getObjectByName('hand_r'),scene,
  },verify)).catch(error=>{fishingLoad=undefined;throw error})
  // 钓鱼（IDOK-336）第二版（蓄力抛竿 / 咬钩 / 单键收放线）重新开放；?fishing=0 临时关闭。
  const fishingOn=verify||new URLSearchParams(location.search).get('fishing')!=='0'
  // 钓点可发现（IDOK-336 线上反馈）：40 m 内就亮出鱼竿格；切竿不移动玩家。
  const FISH_NEAR=40
  const fishMarks=fishingOn?fishingMarks(scene):undefined
  const steles=fishingOn?createSteles(scene,sim.syncObstacleVolume):undefined
  const spotSigns=createSpotSigns(scene,sim.syncObstacleVolume)
  window.addEventListener('fishing:slot',()=>{if(!fishingOn)return
    void loadFishing().then(session=>session.toggle()).catch(async error=>{
      console.warn('[fishing] failed to load session module',error)
      if(await recoverFromChunkError(error))return
      window.dispatchEvent(new CustomEvent('walk:toast',{detail:{text:'钓鱼模块加载失败，请稍后重试或刷新页面',ms:3200}}))
    })})
  // 无人机挂载本人飞到河面上空：用飞机当钓位强制开一局，不受 hotbar 残留状态影响。
  window.addEventListener('glol:air-fish',()=>{if(!fishingOn)return
    void loadFishing().then(session=>session.toggleAir()).catch(async error=>{
      console.warn('[fishing] failed to load air session module',error)
      if(await recoverFromChunkError(error))return
      window.dispatchEvent(new CustomEvent('walk:toast',{detail:{text:'钓鱼模块加载失败，请稍后重试或刷新页面',ms:3200}}))
    })})
  if(verify)Object.assign(window,{fishing:{teleportToSpot:async(id:string)=>(await loadFishing()).teleportToSpot(id)}})
  const footMetrics={soleOffset:avatarRig.soleOffset,footProbes:avatarRig.footProbes}
  let firstPersonHidden=false
  scene.add(figure);figure.visible=false;figure.scale.setScalar(1)
  const soleOffset=footMetrics.soleOffset, footTmp=new THREE.Vector3()
  type FloorGrid={grid:Map<string,number[]>;large:number[]}
  const lmFloorCache=new WeakMap<THREE.Group,FloorGrid|Generator<void,FloorGrid>>()
  // IDOK-781: a big landmark takes hundreds of ms to index, so the index grows in 4 ms slices, at most one per 8 ms.
  // Until it is done the figure stands on the collision floor instead of the visual one.
  const FLOOR_SLICE_MS=4
  let floorSliceAt=-Infinity
  const _va=new THREE.Vector3(), _vb=new THREE.Vector3(), _vc=new THREE.Vector3(), _inst=new THREE.Matrix4()
  function getLandmarkFloorGrid(root:THREE.Group):FloorGrid|undefined{
    let entry=lmFloorCache.get(root)
    if(entry&&'grid' in entry)return entry
    const start=performance.now()
    if(start-floorSliceAt<FLOOR_SLICE_MS*2)return
    if(!entry){entry=buildLandmarkFloorGrid(root);lmFloorCache.set(root,entry)}
    let step=entry.next()
    while(!step.done&&performance.now()-start<FLOOR_SLICE_MS)step=entry.next()
    floorSliceAt=performance.now()
    if(!step.done)return
    lmFloorCache.set(root,step.value)
    return step.value
  }
  function* buildLandmarkFloorGrid(root:THREE.Group):Generator<void,FloorGrid>{
      const grid=new Map<string,number[]>(), large:number[]=[]
      root.updateMatrixWorld(true)
      const target=root.getObjectByName('lod0')??root
      const instance=new THREE.Matrix4()
      const addMeshTris=function*(pos:THREE.BufferAttribute|THREE.InterleavedBufferAttribute,idx:THREE.TypedArray|undefined,mat:THREE.Matrix4):Generator<void,void>{
        const triCount=idx?idx.length/3:pos.count/3
        for(let t=0;t<triCount;t++){
          if((t&255)===255)yield
          const i0=idx?idx[t*3]:t*3, i1=idx?idx[t*3+1]:t*3+1, i2=idx?idx[t*3+2]:t*3+2
          _va.fromBufferAttribute(pos,i0).applyMatrix4(mat)
          _vb.fromBufferAttribute(pos,i1).applyMatrix4(mat)
          _vc.fromBufferAttribute(pos,i2).applyMatrix4(mat)
          const e1x=_vb.x-_va.x, e1y=_vb.y-_va.y, e1z=_vb.z-_va.z
          const e2x=_vc.x-_va.x, e2y=_vc.y-_va.y, e2z=_vc.z-_va.z
          const nx=e1y*e2z-e1z*e2y, ny=e1z*e2x-e1x*e2z, nz=e1x*e2y-e1y*e2x
          const len=Math.hypot(nx,ny,nz)
          if(len<1e-6||Math.abs(ny)/len<.7)continue
          const gx0=Math.floor(Math.min(_va.x,_vb.x,_vc.x)/4), gx1=Math.floor(Math.max(_va.x,_vb.x,_vc.x)/4)
          const gz0=Math.floor(Math.min(_va.z,_vb.z,_vc.z)/4), gz1=Math.floor(Math.max(_va.z,_vb.z,_vc.z)/4)
          if((gx1-gx0+1)*(gz1-gz0+1)>16){
            large.push(_va.x,_va.y,_va.z,_vb.x,_vb.y,_vb.z,_vc.x,_vc.y,_vc.z)
            continue
          }
          for(let gx=gx0;gx<=gx1;gx++)for(let gz=gz0;gz<=gz1;gz++){
            const k=`${gx},${gz}`
            let bucket=grid.get(k)
            if(!bucket){bucket=[];grid.set(k,bucket)}
            bucket.push(_va.x,_va.y,_va.z,_vb.x,_vb.y,_vb.z,_vc.x,_vc.y,_vc.z)
          }
        }
      }
      const meshes:THREE.Mesh[]=[]
      target.traverse(node=>{
        if(!(node instanceof THREE.Mesh))return
        let p:THREE.Object3D|null=node
        while(p&&p!==root){if(/^collision/i.test(p.name)||p.userData.skipCollision)return;p=p.parent}
        if(/^collision/i.test(node.name)||node.userData.skipCollision)return
        meshes.push(node)
      })
      for(const node of meshes){
        const pos=node.geometry.getAttribute('position'); if(!pos)continue
        const idx=(node.geometry.userData.fullIndex as THREE.TypedArray|undefined)??node.geometry.index?.array
        if(node instanceof THREE.InstancedMesh){
          for(let i=0;i<node.count;i++){node.getMatrixAt(i,_inst);instance.multiplyMatrices(node.matrixWorld,_inst);yield* addMeshTris(pos,idx,instance);yield}
        }else yield* addMeshTris(pos,idx,node.matrixWorld)
      }
      return {grid,large}
  }
  function sampleFloorTris(tris:number[],x:number,z:number,baseY:number,best:number){
    for(let i=0;i<tris.length;i+=9){
      const ax=tris[i],ay=tris[i+1],az=tris[i+2],bx=tris[i+3],by=tris[i+4],bz=tris[i+5],cx2=tris[i+6],cy=tris[i+7],cz2=tris[i+8]
      const det=(bx-ax)*(cz2-az)-(cx2-ax)*(bz-az)
      if(Math.abs(det)<1e-6)continue
      const w1=((x-ax)*(cz2-az)-(cx2-ax)*(z-az))/det, w2=((bx-ax)*(z-az)-(x-ax)*(bz-az))/det
      if(w1<-1e-3||w2<-1e-3||w1+w2>1+1e-3)continue
      const y=ay+w1*(by-ay)+w2*(cy-ay)
      if(y>best&&y<=baseY+.15)best=y
    }
    return best
  }
  function visualFloorAt(x:number,z:number,baseY:number){
    // Open-well treads are visual only; snapping onto each tread top bobs the figure and the first-person eye per riser.
    if(openWellAt(x,z,baseY))return baseY
    let best=baseY
    const cellKey=`${Math.floor(x/4)},${Math.floor(z/4)}`
    for(const [entry,root] of stream.landmarks){
      if(!root.visible)continue
      const [cx,,cz,r]=entry.sphere, a=entry.rotation*Math.PI/180
      const ex=entry.position[0]+cx*Math.cos(a)+cz*Math.sin(a)
      const ez=entry.position[2]-cx*Math.sin(a)+cz*Math.cos(a)
      if(Math.hypot(ex-x,ez-z)>r+2)continue
      const floor=getLandmarkFloorGrid(root)
      if(!floor)continue
      const {grid,large}=floor
      const tris=grid.get(cellKey)
      if(tris)best=sampleFloorTris(tris,x,z,baseY,best)
      if(large.length)best=sampleFloorTris(large,x,z,baseY,best)
    }
    return best
  }
  function liveSoleLocalY(){
    if(!footMetrics.footProbes.length)return -soleOffset
    let minY=Infinity
    for(const entry of footMetrics.footProbes){
      for(const pt of entry.points){
        footTmp.copy(pt)
        let cur:THREE.Object3D|null=entry.joint
        while(cur&&cur!==figure){cur.updateMatrix();footTmp.applyMatrix4(cur.matrix);cur=cur.parent}
        const y=footTmp.y*figure.scale.y
        if(y<minY)minY=y
      }
    }
    return Number.isFinite(minY)?minY:-soleOffset
  }
  function applyFootController(){
    sim.controller.enableAutostep(cfg.step,cfg.stepWidth,false)
    sim.controller.setMaxSlopeClimbAngle(cfg.slope)
    sim.controller.setMinSlopeSlideAngle(cfg.slope)
  }
  const mixer=new THREE.AnimationMixer(figure),actions=new Map(model.animations.map(clip=>[clip.name,mixer.clipAction(clip)]))
  let action:THREE.AnimationAction|undefined,activeClipName='idle',yaw=0,pitch=cfg.pitch,arm=cfg.far,facing=0,bankLean=0,strideLean=0,prevSpeed=0
  function stopLocomotionActions(){
    for(const act of actions.values())act.stop()
    action=undefined
  }
  function forceLocomotionClip(target:THREE.AnimationAction,isOneShot=false,preserveTime=false){
    locomotion.reset()
    const savedTime=preserveTime?target.time:0
    for(const act of actions.values())act.stop()
    target.reset()
    target.setLoop(isOneShot?THREE.LoopOnce:THREE.LoopRepeat,isOneShot?1:Infinity)
    target.clampWhenFinished=isOneShot
    target.setEffectiveWeight(1)
    target.play()
    if(preserveTime)target.time=savedTime
    action=target
    mixer.update(0)
  }
  function restoreFootLocomotion(clipName=activeClipName){
    const target=actions.get(clipName)??actions.get(avatar.clips.idle)
    if(!target)return
    const resolved=target.getClip().name
    const isOneShot=resolved===avatar.clips.jumpStart||resolved===avatar.clips.jumpLand
    activeClipName=resolved
    forceLocomotionClip(target,isOneShot,action===target)
  }
  const emote=emotePlayback(figure,id=>net?.emote(id),mixer)
  const ticketHandover=createTicketHandover(figure)
  bindTicketHandover(ticketHandover)
  const canEmote=()=>active&&!isPassengerRiding()&&!combat.f.down&&!combat.f.helping&&!rides?.bike&&!rides?.boat&&!rides?.car&&!cigarette.active&&!isFirstPerson()&&!isModalOrOverlayOpen()&&!knockdown.isDown
  const wheel=emoteWheel(canEmote,id=>emote.play(id),{active:()=>emote.holding,release:()=>emote.stop()})
  const saluteEnd=ceremonyButton('礼毕','G',()=>emote.stop())
  canvas.addEventListener('pointerdown',event=>{if(event.pointerType==='mouse'&&event.button===0&&!emote.holding)emote.stop()})
  let vx=0,vz=0,velocity=0,grounded=false,wasGroundedFoot=true,crouching=false,jumpStage:'none'|'start'|'air'|'land'='none',jumpStageTimer=0,snapEnabled=true,coyoteTimer=0,jumpTimer=0,poseAlpha=0
  const manualClock=createStepClock()
  let walkClockEpoch=0
  function resetWalkClock(){manualClock.reset();poseAlpha=0;walkClockEpoch++;poseInterp.invalidate()}
  const stamina=createStaminaController({runSpeed:cfg.run,walkSpeed:cfg.walk})
  let staminaUnlimited=false
  let lastStaminaVal=-1,lastStaminaSig=''
  function emitStamina(snap:StaminaSnapshot,force=false){
    const sig=`${snap.tier}|${snap.phase}|${snap.draining?1:0}|${snap.recovering?1:0}|${snap.exhausted?1:0}`
    if(!force&&sig===lastStaminaSig&&Math.abs(snap.value-lastStaminaVal)<.015)return
    lastStaminaSig=sig
    lastStaminaVal=snap.value
    window.dispatchEvent(new CustomEvent('walk:stamina',{detail:snap}))
  }
  let visualSpeed=0
  const poseInterp=new PoseInterpolator()
  const visPoseOut:InterpolatedPose={x:0,y:0,z:0,yaw:0}
  let airTracked=false,airLaunchFootY=0,airPeakFootY=0,airMinVy=0,prevContactKnockdownAt=-9999,prevObstacleTripAt=-9999
  function resetAirTracker(curFootY?:number){
    airTracked=false;airMinVy=0
    if(curFootY!==undefined&&Number.isFinite(curFootY)){airLaunchFootY=curFootY;airPeakFootY=curFootY}
    else{airLaunchFootY=0;airPeakFootY=0}
  }
  let resets=0,steps=0,physicsMs=0,elapsed=0,lastHits:string[]=[],wasLandmarkHit=false
  let wasCameraExternal=false,lastFollowFov=camera.fov
  const isExternalCameraActive=()=>Boolean(trafficDutyRef?.isCameraLocked?.())
  const input=walkInput(canvas,()=>active,(dx,dy)=>{if(isExternalCameraActive())return;yaw-=dx*cfg.sensitivity;pitch=THREE.MathUtils.clamp(pitch+dy*cfg.sensitivity,-.8,1.3)},
    delta=>{if(isExternalCameraActive())return;arm=THREE.MathUtils.clamp(arm+delta*.013,cfg.zoomMin,cfg.zoomMax);if(active)follow(0,true)},
    ()=>{if(isExternalCameraActive())return;arm=arm>(cfg.far+cfg.near)/2?cfg.near:cfg.far;if(active)follow(0,true)},
    ()=>(arm-cfg.zoomMin)/(cfg.zoomMax-cfg.zoomMin))
  const warnCarNotInP=()=>{if(rides?.car&&carGearbox.strict&&carGearbox.selector!=='P')input.vehicleControls.triggerNotInPWarn(2000)}
  actionButton.addEventListener('pointerenter',warnCarNotInP)
  actionButton.addEventListener('focus',warnCarNotInP)
  const carHudBox:{strict:boolean;ignition:'off'|'cranking'|'on';selector:CarGearSelector}={strict:false,ignition:'off',selector:'P'}
  const boatHudBox:BoatHudState={probe:null,heading:0,speed:null,freeKind:null,isTourBoat:false,lightOn:false}
  let boatLightCached=false, boatLightDirty=true, boatLightNightPrev=false
  const readBoatLightLit=(force=false)=>{
    const nightOn=env.night>.12
    if(force||boatLightDirty||nightOn!==boatLightNightPrev){
      boatLightCached=rides?.boatLightProbe()?.lit??false
      boatLightDirty=false
      boatLightNightPrev=nightOn
    }
    return boatLightCached
  }
  if(smokeEnabled())document.querySelector('.walk-ui')!.append(smokeHint)
  const safe=new THREE.Vector3(),posOut=new THREE.Vector3(),footOut=new THREE.Vector3(),wish=new THREE.Vector2();const spawns:object[]=[]
  let external:{x:number,z:number,run:boolean}|null=null,blockedWater=false,held=false
  // IDOK-778: pushing for BANK_STUCK_SEC at the foot of a steep bank without getting anywhere.
  const BANK_STUCK_SEC=1.5, bankAnchor={x:0,z:0};let bankStuck=0
  const still={right:0,forward:0,run:false,crouch:false,jump:false}
  sim.onWorldLocked(()=>{
    vx=vz=velocity=0;resetWalkClock()
    external=null
    rides?.stop()
    // Persist last verified safe pose (never trap-frame pose) before optional reload.
    if(getPlayMode()==='solo'&&safe.lengthSq()>0&&Number.isFinite(safe.x)&&Number.isFinite(safe.z)&&shouldPersistSpot({x:safe.x,z:safe.z,isIndoor:false})){
      saveMpSpot({x:safe.x,z:safe.z,yaw},safeStore,Date.now(),SOLO_SPOT_KEY)
      pushSpot('solo',true)
    }
    const canReload=tryRapierLockAutoReload(typeof sessionStorage!=='undefined'?sessionStorage:null)
    const lockPayload:Record<string,unknown>={reloaded:canReload,...sim.getDiagStats()}
    if(lockPayload.wasmBytes===null||(typeof lockPayload.wasmBytes==='number'&&lockPayload.wasmBytes<0))delete lockPayload.wasmBytes
    breadcrumb('rapierLockFallback',lockPayload)
    captureSignal('rapier_lock_fallback',lockPayload)
    if(canReload){
      location.reload()
      return
    }
    showRefreshPill('物理引擎异常，请刷新页面恢复')
  })
  sim.onOomBurst((label,distinctCount)=>{
    const burstPayload:Record<string,unknown>={label,distinctCount,...sim.getDiagStats()}
    if(burstPayload.wasmBytes===null||(typeof burstPayload.wasmBytes==='number'&&burstPayload.wasmBytes<0))delete burstPayload.wasmBytes
    breadcrumb('rapierOomBurst',burstPayload)
    captureSignal('rapier_oom_burst',burstPayload)
    showRefreshPill('物理碰撞加载受限，请刷新释放内存')
  })
  // IDOK-675: thrown by a vehicle. No ground snap and no stair step while in the air.
  let launch:Launch|null=null
  function beginLaunch(hit:VehicleLaunch,foot:number){
    launch=startLaunch(hit,sim.sampleKnockdownGround(sim.body.translation().x,sim.body.translation().z,foot)?.y??foot)
    velocity=hit.vy;grounded=false;vx=hit.vx;vz=hit.vz;setSnap(false)
    if(!sim.locked)sim.controller.disableAutostep()
  }
  function endLaunch(){
    if(!launch)return
    launch=null;if(!sim.locked)applyFootController()
  }
  /** The moving car or e-bike whose front has just run into the player. */
  function vehicleHitAt(x:number,footY:number,z:number,playerVx:number,playerVz:number){
    const player={x,z,vx:playerVx,vz:playerVz,radius:cfg.radius}
    let best:{hit:VehicleLaunch,solid?:Solid}|undefined
    visitTrafficSolids(x,z,solid=>{
      const {kind,speed=0,leaving,scale=1}=solid as Solid&{kind?:string,speed?:number,leaving?:boolean,scale?:number}
      if((kind!=='car'&&kind!=='scooter')||leaving||scale<.6||solid.knock)return
      if(footY>=solid.y+solid.height||footY+1.5<=solid.y)return
      const hit=evaluateVehicleContact({kind,x:solid.x,z:solid.z,fx:Math.sin(solid.yaw),fz:Math.cos(solid.yaw),halfWidth:solid.halfWidth,halfLength:solid.halfLength,speed},player)
      if(hit&&(!best||hit.closing>best.hit.closing))best={hit,solid}
    })
    return best
  }
  const launchWorld={
    groundAt:(x:number,z:number,y:number)=>sim.sampleKnockdownGround(x,z,y)?.y,
    insideHouse:(x:number,z:number,y:number)=>sim.insideHouse(x,z,y),
    pathBlocked:(x0:number,z0:number,x1:number,z1:number,y:number)=>sim.pathBlocked(x0,z0,x1,z1,y),
    withinBounds:(x:number,z:number)=>sim.withinBounds(x,z),
  }
  function setSnap(on:boolean){if(snapEnabled===on)return;snapEnabled=on;if(sim.locked)return;if(on)sim.controller.enableSnapToGround(cfg.snap);else sim.controller.disableSnapToGround()}
  function resetMotion(){endLaunch();vx=vz=velocity=visualSpeed=coyoteTimer=jumpTimer=bankLean=strideLean=prevSpeed=jumpStageTimer=0;grounded=false;wasGroundedFoot=true;crouching=false;wasLandmarkHit=false;jumpStage='none';resetAirTracker();setSnap(true);figure.rotation.x=figure.rotation.z=0;if(traveller)traveller.rotation.set(0,0,0)}
  const {supportAt,carSupportAt,carTreadAt,trafficSupportAt,busSupportAt}=playerSupport(sim)
  function loadRides(){if(loading||rides||!active||!manifest.vehicles)return;loading=true
    const file=manifest.vehicles.file
    void import('./vehicles').then(module=>module.vehicles(scene,file,(x,z,bikeHeading,bikeY,kind)=>{sim.sync(x,z,bikeHeading!==undefined)
      if(bikeHeading===undefined)return place(x,z,'dismount')
      if(kind==='car'){
        const carY=bikeY??safe.y-cfg.height/2
        const found=sim.findCarDismount(x,z,bikeHeading,carY)
        if(!found){notifyDismountBlocked();return false}
        const prevCarPos=new THREE.Vector3(x,carY,z)
        if(!place(x,z,'dismount',true,found))return false
        const exitPlan=carGearbox.planDismount(rides?.pitch??0)
        if(exitPlan==='safe'||exitPlan==='auto_off'){
          releaseDynamicCar()
        }
        facing=bikeHeading+avatar.yaw
        driverPose.startDismount(prevCarPos,bikeHeading,active);input.clearRun();return true
      }
      if(crashSession||knockdown.isDown){
        return false
      }
      const found=sim.findLocalDismount(x,z,bikeHeading,bikeY??safe.y-cfg.height/2)
      if(!found){notifyDismountBlocked();return false}
      const prevFoot=figure.position.clone(),prevYaw=figure.rotation.y
      if(!place(x,z,'dismount',true,found))return false
      if(found.rule==='water-rescue'&&rides?.bike){
        rides.bike.position.set(found.x,found.y-cfg.height/2-.055,found.z)
        notifyDismountBlocked('已将你和车送回岸边')
      }
      twoWheelOp=resolveTwoWheelTransition(twoWheelOp,{type:'dismount',kind:rides?.rideKind==='bicycle'?'bicycle':'bike'}).state
      releaseDynamicBike();input.syncRideHud(null,null)
      facing=bikeHeading+avatar.yaw
      ridePose.startDismount(prevFoot,prevYaw);input.clearRun();return true
    },(bx,by,bz,kind)=>{sim.sync(bx,bz,true)
      const cur=sim.body.translation()
      if(kind==='car'){
        const check=sim.findCarMount(cur.x,cur.y-cfg.height/2,cur.z,bx,by,bz)
        if(!check.ok){notifyDismountBlocked(check.reason==='blocked'?'中间有遮挡，绕过去再上车':'这里太窄了，换个角度上车');return null}
        return check
      }
      if(standUpSession||pickupSession)return null
      const downed=findDownedNear(bx,bz,.95)
      if(downed){
        twoWheelOp=resolveTwoWheelTransition(twoWheelOp,{type:'pickup_start',kind:downed.kind}).state
        pickupSession={rec:downed,elapsed:0,duration:.56,startYaw:facing}
        stopLocomotionActions()
        if(traveller)traveller.rotation.set(0,0,0)
        return null
      }
      const check=sim.findLocalMount(cur.x,cur.y-cfg.height/2,cur.z,bx,by,bz)
      if(!check.ok){notifyDismountBlocked(check.reason==='blocked'?'中间有遮挡，绕过去再骑':'这里太窄了，挪一挪再骑');return null}
      return check
    },{sim,stream,actionButton,externalArbiter:true,isFootAnimBusy:()=>!!(standUpSession||pickupSession||crashSession||knockdown.isDown),supportYAt:(x,z,refY)=>supportAt(x,z,refY)?.y??refY,carSupportYAt:(x,z,refY)=>carTreadAt(x,z,refY)?.y,
      kickstandStrict:()=>kickstandStrict,
      onUnsupportedDismount:info=>{
        const p=sim.body.translation()
        const rx=Math.cos(info.yaw), rz=-Math.sin(info.yaw)
        const toPlayerDot=(p.x-info.x)*rx+(p.z-info.z)*rz
        const awaySign=toPlayerDot<0?1:-1
        const probeY=info.y+.5
        const awayFree=!sim.pathBlocked(info.x,info.z,info.x+rx*awaySign*1.0,info.z+rz*awaySign*1.0,probeY)
        const towardFree=!sim.pathBlocked(info.x,info.z,info.x-rx*awaySign*1.0,info.z-rz*awaySign*1.0,probeY)
        const playerDist=Math.hypot(p.x-info.x,p.z-info.z)
        const choice=chooseTipSide({heading:info.yaw,bike:{x:info.x,z:info.z},player:{x:p.x,z:p.z},awayFree,towardFree,playerDist})
        const tipSim=createTipOver(info.lean,info.speed,choice.restRoll)
        const entry:DownedBikeEntry={
          mesh:info.mesh,kind:'bike',x:info.x,y:info.y,z:info.z,yaw:info.yaw,
          side:choice.side,roll:0,lift:0,vehicleType:info.vehicleType,battery:info.battery,
          modPreset:'stock',paint:info.paint,tip:tipSim,wallLean:choice.wallLean,
        }
        info.mesh.userData.downedSide=choice.side
        downedBikes.add(entry)
        twoWheelOp=resolveTwoWheelTransition(twoWheelOp,{type:'dismount_unsupported',kind:'bike'}).state
        window.dispatchEvent(new CustomEvent('walk:ebike-tipover',{detail:{phase:'start',side:choice.side,wallLean:choice.wallLean}}))
        if(!verify||kickstandStrict||stuntMode)window.dispatchEvent(new CustomEvent('walk:toast',{detail:{text:'没撑侧撑，电动车正在倒地！',ms:1800}}))
      },
      onCarDismount:(mesh,info)=>{
        const plan=carGearbox.planDismount(info.pitch)
        if(plan==='safe'){
          ebikeAudio.playCarLockChirp()
          carPersistedGearbox.set(mesh,{ignition:'off',selector:'P',hazard:false})
          syncCarDomDataset()
          return false
        }
        if(plan==='auto_off'){
          carGearbox.ignition(false,0)
          ebikeAudio.playCarEngineStop()
          ebikeAudio.playCarLockChirp()
          carPersistedGearbox.set(mesh,{ignition:'off',selector:'P',hazard:false})
          syncCarDomDataset()
          if(!verify||carGearbox.strict||stuntMode)window.dispatchEvent(new CustomEvent('walk:toast',{detail:{text:'已挂 P 挡并自动熄火落锁',ms:1800}}))
          return false
        }
        carPersistedGearbox.set(mesh,carGearbox.persist())
        const rollSim=createCarRollaway({plan,x:info.x,y:info.y,z:info.z,heading:info.heading,pitch:info.pitch,initialSpeed:info.speed})
        carRollaway={mesh,sim:rollSim,beepTimer:0}
        mountedStaticCar=mesh
        carRig.setPaint((mesh.userData.paint as number|undefined)??0)
        carRig.root.visible=true
        syncCarDomDataset()
        ebikeAudio.playCarRollawayBeep()
        window.dispatchEvent(new CustomEvent('walk:car-rollaway',{detail:{phase:'start',distance:0,reason:plan}}))
        if(!verify||carGearbox.strict||stuntMode){
          const msg=plan==='unsecured_flat'?'⚠ 未挂 P 挡驻车！请按 F 上车挂入 P 挡':'⚠ 未挂 P 挡，车辆正在溜车！按 F 上车接管'
          window.dispatchEvent(new CustomEvent('walk:toast',{detail:{text:msg,ms:2600}}))
        }
        return true
      },
      carGearLabel:inner=>carGearbox.displayGear(inner),
      landFree:spot=>{sim.sync(spot.x,spot.z)
      const prevBoatPos=figure.position.clone(),prevBoatYaw=figure.rotation.y
      if(sim.insideHouse(spot.x,spot.z)||!sim.freeCapsule(spot.x,spot.y,spot.z)||!place(spot.x,spot.z,spot.rule,true,spot))return false
      rides?.clearBoatPose(figure);restoreFootLocomotion(avatar.clips.idle);boatLandFrom.copy(prevBoatPos);boatLandYaw=prevBoatYaw;boatLandElapsed=0;boatBoardElapsed=BOAT_BOARD_DUR
      facing=spot.heading+avatar.yaw;figure.rotation.y=facing;wasBoat=false;input.clearRun();follow(0,false);return true}})).then(loaded=>{rides=loaded;rides.setExternalArbiter(true);rides.show(active)
      if(active){const p=sim.body.translation();sim.sync(p.x,p.z);loaded.nearby(p.x,p.z,p.y-cfg.height/2);interactArbiter.sync(actionButton)}})
      .catch(error=>console.warn('Vehicles unavailable:',error)).finally(()=>{loading=false})}
  const BOAT_BOARD_DUR=.24, BOAT_LAND_DUR=.20
  const boatBoardFrom=new THREE.Vector3(), boatLandFrom=new THREE.Vector3()
  let boatBoardElapsed=BOAT_BOARD_DUR, boatBoardYaw=0, boatLandElapsed=BOAT_LAND_DUR, boatLandYaw=0
  let wasBoat=false,wasBike=false,wasCar=false,bikeObstacle=''
  function place(x:number,z:number,reason:string,override=false,prefound?:ReturnType<typeof sim.findWalkableSpawn>,reject?:Parameters<typeof sim.findWalkableSpawn>[5]){
    let candidateCount=0
    const normal=prefound??sim.findWalkableSpawn(x,z,override,false,undefined,(...args)=>{candidateCount++;reject?.(...args)})
    if(!normal && reason.startsWith('solo'))breadcrumb('soloSpawnSearchFailed',{x,z,grid:2,radius:cfg.search,candidateCount,reason})
    const found=normal??(reason==='solo-safe'?(sim.findFlatGround(x,z)??sim.fixedSoloLanding()):null)
    if(verify)spawns.push({reason,from:[x,z],to:found?[found.x,found.z]:null,distance:found?Math.hypot(found.x-x,found.z-z):null,rule:found?.rule??'none'})
    if(!found)return false
    sim.body.setTranslation(found,true);sim.body.setNextKinematicTranslation(found);sim.safeStep('place');safe.set(found.x,found.y,found.z);resetMotion();return true}
  let destination:THREE.Vector3|null=null
  const bridge=manifest.landmarks?.find(entry=>entry.id==='jiefang_bridge'),bridgeEye=new THREE.Vector3()
  const bridgeCenter=bridge&&new THREE.Vector3(...bridge.sphere.slice(0,3)).applyAxisAngle(new THREE.Vector3(0,1,0),THREE.MathUtils.degToRad(bridge.rotation)).add(new THREE.Vector3(...bridge.position))
  const bridgeDistance=(x:number,z:number)=>bridge&&bridgeCenter?Math.hypot(x-bridgeCenter.x,z-bridgeCenter.z)-bridge.sphere[3]:Infinity
  const collisionBounds=(manifest.landmarks??[]).filter(entry=>entry.collision!=='none').map(entry=>{
    const [cx,,cz,r]=entry.sphere, angle=THREE.MathUtils.degToRad(entry.rotation)
    return {entry,x:entry.position[0]+cx*Math.cos(angle)+cz*Math.sin(angle),z:entry.position[2]-cx*Math.sin(angle)+cz*Math.cos(angle),r}
  })
  function vehicleCollisionReady(x:number,y:number,z:number){
    let ready=true
    for(const dx of [-16,16])for(const dz of [-16,16]){
      const tile=sim.tileAt(x+dx,z+dz)
      if(tile&&!stream.loaded.has(tile)){stream.prioritize(x,z);ready=false}
    }
    for(const bound of collisionBounds){
      if(Math.hypot(x-bound.x,z-bound.z)>bound.r+16||stream.landmarks.has(bound.entry))continue
      stream.updateLandmarks?.(bridgeEye.set(x,y,z),bound.entry);ready=false
    }
    return ready
  }
  let lastEnterFailureCause:string|null=null
  async function enter(x:number,z:number,heading:number,reason:string,override=false,signal?:AbortSignal,progress?:(fraction:number,detail:string)=>void,targetY?:number){
    const started=performance.now()
    lastEnterFailureCause=null
    function fail(cause:string,detail:object={}){
      lastEnterFailureCause=cause
      console.warn('walk:enter-failed',JSON.stringify({reason,x,z,cause,elapsedMs:Math.round(performance.now()-started),loaded:stream.loaded.size,queued:stream.queuedTiles,pending:stream.pending.size,...detail}))
      return false
    }
    if(!sim.withinBounds(x,z)){
      if(!manifest.region)return fail('outside-bounds')
      const point=nearestPlayable(manifest,x,z)
      x=point.x;z=point.z
    }
    if(shopOverlay?.isOpen())shopOverlay?.close('teleport')
    const target=new THREE.Vector3(x,0,z);destination=target
    stream.prioritize(x,z)
    const needed=manifest.chunks.filter(tile=>Math.hypot(Math.max(0,Math.abs(x-tile.x-128)-128),Math.max(0,Math.abs(z-tile.z-128)-128))<=cfg.search)
    // Register nearby collision surfaces before placing the capsule. The palace
    // forecourt is a 17 cm slab above GL04, and can stream in under a new walker.
    const supports=(manifest.landmarks??[]).filter(entry=>{
      if(entry.collision==='none')return false
      const [cx,,cz,r]=entry.sphere, a=entry.rotation*Math.PI/180
      const ex=entry.position[0]+cx*Math.cos(a)+cz*Math.sin(a)
      const ez=entry.position[2]-cx*Math.sin(a)+cz*Math.cos(a)
      return Math.hypot(ex-x,ez-z)<=r+cfg.search
    })
    const deadline=performance.now()+(signal?60000:15000)
    let reported=''
    const collisionReady=(entry:typeof supports[number])=>stream.collisionLandmarks.has(entry)
    while((needed.some(tile=>!stream.loaded.has(tile))||!supports.every(collisionReady))&&performance.now()<deadline){
      if(signal?.aborted){if(destination===target)destination=null;return fail('aborted')}
      if(destination!==target)return fail('superseded')
      if(progress){const tiles=needed.filter(tile=>stream.loaded.has(tile)).length,landmarks=supports.filter(collisionReady).length
        const key=`${tiles}:${landmarks}`;if(key!==reported){reported=key;progress(.3+.6*tiles/Math.max(1,needed.length)+.1*landmarks/Math.max(1,supports.length),`街区 ${tiles} / ${needed.length}`)}}
      target.y=0;stream.tick(target)
      for(const entry of supports)if(!collisionReady(entry)){
        target.y=entry.position[1];stream.updateLandmarks?.(target,entry)
      }
      await new Promise(resolve=>setTimeout(resolve,12))
    }
    if(destination!==target)return fail('superseded')
    destination=null
    if(signal?.aborted)return fail('aborted')
    const missingTiles=needed.filter(tile=>!stream.loaded.has(tile)).map(tile=>tile.file),missingLandmarks=supports.filter(entry=>!collisionReady(entry)).map(entry=>entry.id)
    if(missingTiles.length||missingLandmarks.length){
      record('collisionTimeout',{ms:Math.round(performance.now()-started),missingLandmarks:missingLandmarks.filter(id=>/^[a-zA-Z0-9_-]{1,64}$/.test(id)).slice(0,12).join(',')})
      if(reason==='flight')window.dispatchEvent(new CustomEvent('walk:toast',{detail:{text:'附近街区和建筑还在加载，请稍后再点「落地步行」',ms:5000}}))
      return fail('collision-load-timeout',{missingTiles,missingLandmarks})
    }
    let gpsSpot:ReturnType<typeof sim.findWalkableSpawn>|undefined
    if(reason==='geolocation'){
      syncSceneObstacleVolumes();sim.sync(x,z);gpsSpot=sim.findWalkableSpawn(x,z,false,true)
      if(!gpsSpot){const current=sim.body.translation();sim.sync(current.x,current.z);return false}
    }
    // IDOK-593: 复位只是把人挪到平地，试驾车和其他载具一样留在原地，不能当成切换模式收走。
    const keepTestRide=reason==='unstuck'
    if(active)resetWalk(keepTestRide)
    syncSceneObstacleVolumes()
    const rejected:Record<string,{count:number,x:number,z:number,hitY:number|null,slope?:number}>={}
    sim.sync(x,z);if(!place(x,z,reason,override,gpsSpot,(why,cx,cz,hitY,slope)=>{
      const sample=rejected[why]??={count:0,x:cx,z:cz,hitY:hitY??null,slope};sample.count++
    })){if(keepTestRide)finishActiveTestRide('mode_switch');disconnect();window.dispatchEvent(new CustomEvent('walk:spawn-failed',{detail:{x,z,reason:'no-walkable-support'}}));return fail('no-walkable-support',{rejected})}
    if(targetY!==undefined&&Number.isFinite(targetY)){
      const cur=sim.body.translation(),curFootY=cur.y-cfg.height/2
      if(Math.abs(curFootY-targetY)>0.5||Math.hypot(cur.x-x,cur.z-z)>0.8){
        const sampledY=carSupportAt(x,z,targetY)?.y
        const deckY=resolveDutyTeleportDeckY(sampledY,targetY)
        const clampedTarget={x,y:deckY+0.055+cfg.height/2,z}
        sim.body.setTranslation(clampedTarget,true);sim.body.setNextKinematicTranslation(clampedTarget);sim.safeStep('enter:clamp')
        safe.set(clampedTarget.x,clampedTarget.y,clampedTarget.z)
      }
    }
    active=true;rides?.show(true);requestAnimationFrame(()=>requestAnimationFrame(loadRides));figure.visible=true;firstPersonHidden=false
    yaw=heading;facing=yaw+avatar.yaw;figure.rotation.y=facing;input.show(true);resetWalkClock();rig.reset(arm)
    restoreFootLocomotion(avatar.clips.idle)
    emitStamina(stamina.reset(),true)
    syncGameTravelState()
    camera.near=.08;camera.updateProjectionMatrix();follow(0,true);resetPoseSpeed()
    if(takeCigaretteIntent(sessionStorage)&&smokeEnabled()){
      chooseSmoke()
    }
    attachMp()
    return true
  }
  // 同城联机：首页开关随时生效（IDOK-192）。预载过就同步连上，没预载就先拉模块，回来时还在步行才连。
  let lastMoveTs=performance.now()
  function currentActivity(){
    const speed=rides?.bike?Math.abs(rides.speed):Math.hypot(vx,vz)
    if(speed>0.12)lastMoveTs=performance.now()
    const ds=document.body.dataset
    if(ds.drone==='rc')return {act:'drone',detail:'遥控航拍'}
    if(ds.photo==='on')return {act:'photo',detail:'摄影模式'}
    if(ds.fishing==='on')return {act:'fishing',detail:ds.fishMenu==='1'?'渔利背包':'岸边垂钓'}
    if(ds.mifenCooking==='1'||ds.mifenStoryActive==='1'||ds.mifenIndoor==='1'){
      return {act:'mifen',detail:ds.mifenCooking==='1'?'煮粉出餐':ds.mifenStoryActive==='1'?'米粉剧情':'田源米粉店'}
    }
    const gState=getGameState()
    if(shopOverlay?.isOpen()||ds.shopOpen==='1'){
      const kind=gState.activeShop?.kind
      return {act:'shop',detail:kind==='ebike'?'电车店/改装':kind==='clothing'?'服装/换装':'逛店'}
    }
    if(rides?.boat){
      const kind=rides.getInteractSnapshot?.().aboardKind
      return {act:'boat',detail:kind==='tour_boat'?'画舫游船':'自由划船'}
    }
    if(document.body.dataset.carpool)return {act:'car',detail:'搭车'}
    if(rides?.car)return {act:'car',detail:'开车兜风'}
    if(rides?.bike&&rides.rideKind==='bicycle')return {act:'bicycle',detail:'骑单车'}
    if(rides?.bike)return {act:'ebike',detail:rides.bikeOwnership==='test_ride'?'试驾电车':rides.bikeOwnership==='personal'?'个人电车':'共享电车'}
    if(cigarette.wire>0)return {act:'smoke',detail:'抽烟'}
    if(gState.mission&&gState.mission.status!=='completed'&&gState.mission.status!=='failed'&&gState.mission.status!=='abandoned'){
      return {act:'mission',detail:gState.mission.title?.slice(0,32)??'进行中'}
    }
    return performance.now()-lastMoveTs>15000?{act:'idle',detail:''}:{act:'walk',detail:''}
  }
  function currentMobility():import('../net').MobilityState{
    if(document.body.dataset.drone==='rc')return {mode:'drone'}
    // 路边的车按车位编号报，联机服务据此判断是不是已经有人在骑（IDOK-839）
    if(rides?.car)return {mode:'car',id:rides.spotId??rides.car.uuid}
    if(rides?.bike)return {mode:rides.rideKind==='bicycle'?'bicycle':'bike',id:rides.spotId??(rides.bikeInstanceId||rides.bike.uuid)}
    if(rides?.boat){
      const kind=rides.getInteractSnapshot?.().aboardKind
      return {mode:'boat',id:kind==='tour_boat'?'tour':'free'}
    }
    return {mode:'foot'}
  }
  const combat=combatController({canvas,figure,camera,rig:avatarRig,
    allowed:()=>usable()&&grounded&&!held&&!mpJoining()&&!crashSession&&!standUpSession&&!pickupSession&&!knockdown.isDown&&!emote.id&&
      !document.querySelector('.emote-overlay:not([hidden])')&&hotbarSlot()==='hand'&&!cigarette.active&&document.body.dataset.drone!=='rc',
    peers:()=>net?.list()??[],send:p=>net?.send(p),
    onDown(){fishing?.interruptCast();emote.stop();wheel.close();cancelSmoke();selectSlot('hand');window.dispatchEvent(new Event('combat:down'));jumpTimer=0;vx=vz=0;resetAirTracker()},
    align(p){
      if(sim.locked)return false
      // IDOK-423：站到倒地者肩侧（与 rt/combat.mjs 的候选位一致），先挑离自己近的一侧，挡住再换另一侧，最后才正前方
      const pos=sim.body.translation(),fx=-Math.sin(p.yaw),fz=-Math.cos(p.yaw)
      const spot=(f:number,s:number)=>({x:p.x+fx*f+fz*s,z:p.z+fz*f-fx*s})
      const sides=[spot(.35,.55),spot(.35,-.55)].sort((a,b)=>Math.hypot(a.x-pos.x,a.z-pos.z)-Math.hypot(b.x-pos.x,b.z-pos.z))
      for(const {x,z} of [...sides,spot(.6,0)]){
        const support=supportAt(x,z,pos.y-cfg.height/2)
        if(!support||Math.abs(support.y-pos.y+cfg.height/2)>.35||sim.wet(x,z)||sim.pathBlocked(pos.x,pos.z,x,z,pos.y,pos.y))continue
        const dest={x,y:support.y+cfg.height/2+.02,z}
        sim.body.setTranslation(dest,true);sim.body.setNextKinematicTranslation(dest);sim.syncCachedBodyPose(dest)
        // 面朝倒地者的肩（身体前方 0.35 m 处）
        const sx=p.x+fx*.35,sz=p.z+fz*.35
        facing=Math.atan2(x-sx,z-sz);figure.rotation.y=facing
        vx=vz=0;return true
      }
      return false
    },
  })
  // 旁人看到的载具：外观、倾角、车身位置（IDOK-839）。只在载具上才带这些字段。
  function vehiclePose(y:number){
    const body=rides?.car??rides?.bike??rides?.boat
    if(!rides||!body)return {}
    const vk=rides.car?'car':rides.bike?(rides.rideKind==='bicycle'?'bicycle':rides.isShared?'sbike':'bike'):body.name
    return {vk,vp:Number(body.userData.paint)||0,vl:rides.bike?Math.round(rides.lean*100)/100:0,vo:Math.round((body.position.y-y)*100)/100}
  }
  let passengerHolder:PassengerSource|null=null
  function checkSeat(source:PassengerSource,action:string){
    if(passengerHolder!==source)reportViolation(`player.passenger.${action}`,'player',`${source} (seat: ${passengerHolder??'empty'})`)
  }
  function passengerPose(point:THREE.Vector3,angle:number,clip:string,dt:number,hidden:boolean,orientation?:THREE.Quaternion){
        steles?.aerialView(point)
        figure.position.copy(point);if(orientation)figure.quaternion.copy(orientation);else figure.rotation.set(0,angle,0);figure.visible=!hidden;const next=actions.get(clip)
        if(next&&action!==next)forceLocomotionClip(next);mixer.update(dt);avatarRig.syncPose()
        const body={x:point.x,y:point.y+cfg.height/2,z:point.z};guarded('heli:pose',()=>{sim.body.setTranslation(body,true);sim.body.setNextKinematicTranslation(body);sim.syncCachedBodyPose(body)},undefined)
        sim.guardTrap('heli:net',()=>{net?.tick(dt)},undefined)
  }
  function captureContext(){
    const act=currentActivity()
    const inVehicle=Boolean(rides?.car||rides?.bike||rides?.boat)
    const speedMs=inVehicle?Math.abs(rides!.speed):Math.hypot(vx,vz)
    const foot=!inVehicle&&!isPassengerRiding()
    const parts:string[]=[]
    if(document.body.dataset.helicopter)parts.push('乘直升机')
    else if(document.body.dataset.taxiRide)parts.push('打车')
    else if(document.body.dataset.bus)parts.push('乘公交')
    else if(act.detail)parts.push(act.detail)
    else if(act.act==='idle')parts.push('原地待机')
    else if(act.act==='walk')parts.push(speedMs>cfg.walk*1.15?'跑步':'步行')
    else parts.push(act.act)
    if(combat.f.down)parts.push('倒地')
    else if(crashSession)parts.push('摔车')
    else if(knockdown.isDown)parts.push('摔倒')
    else if(crouching)parts.push('蹲行')
    if(foot)parts.push(grounded?'地面':'空中')
    return {
      activity:act.act,
      activityDetail:act.detail??'',
      stateLabel:parts.join(' · '),
      speedMs,
      verticalSpeedMs:velocity,
      grounded,
      foot,
      bike:rides?.car?'car':rides?.bike?'bike':rides?.boat?'boat':'',
      x:figure.position.x,
      y:figure.position.y+combat.drop,
      z:figure.position.z,
    }
  }
  // 客户端上报速度：以前直接取 Math.hypot(vx,vz)，只有步行时这两个分量才被写，
  // 开车/船/无人机/直升机/乘客位时恒为 0，服务端拿到 reportedSpeed=0 无法交叉验证，
  // 后台取证也看不到真实速度。改为按相邻两次采样位移/时间求速度，全模式通用。
  let poseSpeedAt=0, poseSpeedX=0, poseSpeedZ=0, poseSpeedValue=0
  function resetPoseSpeed(){
    poseSpeedAt=-Infinity; poseSpeedValue=0; poseSpeedX=figure.position.x; poseSpeedZ=figure.position.z
  }
  function poseSpeed(){
    const at=performance.now(), x=figure.position.x, z=figure.position.z
    const dt=(at-poseSpeedAt)/1000
    if(dt>0.02&&dt<2){
      const measured=Math.hypot(x-poseSpeedX,z-poseSpeedZ)/dt
      if(Number.isFinite(measured)) poseSpeedValue=measured
    }
    poseSpeedAt=at; poseSpeedX=x; poseSpeedZ=z
    return Math.round(poseSpeedValue*100)/100
  }
  function attachMp(){
    if(!mpEnabled()||!active||net)return
    if(!netModule){void joinStatus(true);import('../net').then(module=>{netModule=module;attachMp()}).catch(error=>{console.warn('multiplayer unavailable',error);if(active&&mpEnabled()&&!net)joinStatus(true,true)});return}
    {
        net=netModule.attachNet(scene,model.animations,()=>{
          const rc=document.body.dataset.drone==='rc',body=rc?sim.body.translation():null
          const poseY=body?body.y-cfg.height/2:figure.position.y+combat.drop,craft=rides?.car??rides?.bike??rides?.boat
          return {x:body?.x??figure.position.x,y:poseY,z:body?.z??figure.position.z,
          passenger:document.body.dataset.helicopter?true:undefined,bus:document.body.dataset.bus?(document.body.dataset.busRoute||'?'):undefined,bu:document.body.dataset.bus?document.body.dataset.busSeat:undefined,foot:!rides?.bike&&!rides?.car&&!rides?.boat&&(!isPassengerRiding()||!!document.body.dataset.taxiRide),yaw:figure.rotation.y,v:rc?0:poseSpeed(),gr:Number(grounded),
          sc:cigarette.wire,sb:Math.round(cigarette.length*1800),sp:puffSeq,br:brandIndex(cigarette.brand),sd:dropSeq,ss:cigarette.strength,sr:cigarette.remaining,
          bike:rides?.bike?(rides.rideKind==='bicycle'?'bicycle':'bike'):'',bx:craft?.position.x??0,bz:craft?.position.z??0,byaw:rides?.heading??0,
          ...vehiclePose(poseY),...(document.body.dataset.carpool?{rd:1}:{}),cr:Number(crouching),...(crashSession||knockdown.isDown?{kd:1}:{})}},()=>{const base=currentAvatar()??profile;return {...base,outfit:{...getGameState().wardrobe.equipped}}},camera,currentActivity,combat.receive,(rawX,rawY,rawZ,code)=>{
            let x=rawX,y=rawY,z=rawZ
            if(code==='resume_position'){
              const hazard=findStairwellHazard(x,z)
              sim.sync(x,z,true)
              const terrain=sim.surface(x,z,'ground')
              const curFoot=y-combat.drop
              const dirty=Boolean(
                hazard
                || openWellAt(x,z,curFoot)
                || underpassFloor(manifest.groundCutouts,manifest.shizijieUnderpass,x,z,curFoot)!==undefined
                || sim.insideHouse(x,z,curFoot+.4)
                || sim.isBlockedAt(x,curFoot+cfg.height/2+.08,z)
                || (terrain&&curFoot<terrain.y-1.6)
              )
              if(dirty){
                const target=hazard?.safeLanding
                // IDOK-634: 联机重连救援严格约束在 14.5m 内（低于服务端 15m resyncAllowed 容差），避免跨区触发 setback。
                const candidates=[
                  target&&sim.findWalkableSpawn(target.x,target.z,false),
                  sim.findFlatGround(x,z),
                ]
                const rescued=candidates.find(c=>c&&Math.hypot(c.x-x,c.z-z)<=14.5)
                if(rescued){
                  x=rescued.x; y=rescued.y-cfg.height/2+combat.drop; z=rescued.z
                  window.dispatchEvent(new CustomEvent('walk:toast',{detail:{text:'检测到上次停留位置异常，已自动移回附近安全地面',ms:3200}}))
                }
              }
            }
            const checkDutyOutOfShift=(px:number,py:number,pz:number)=>{
              if(trafficDutyRef&&trafficDutyRef.getSnapshot().phase==='active'){
                const dutyZoneId=trafficDutyRef.getSnapshot().zoneId
                const outOfShiftZone=dutyZoneId==='shizijie'
                  ? resolveDutyZone({x:px,y:py,z:pz})?.id!=='shizijie'
                  : !isInBridgeDutyBounds({x:px,y:py,z:pz})&&(Math.hypot(clampToBridgeDutyBounds({x:px,y:py,z:pz}).clamped.x-px,clampToBridgeDutyBounds({x:px,y:py,z:pz}).clamped.z-pz)>12)
                if(outOfShiftZone){
                  trafficDutyRef.abandonDuty()
                  window.dispatchEvent(new CustomEvent('walk:toast',{detail:{text:'位置已重置，已自动结束当前执勤班次',ms:2400}}))
                }
              }
            }
            // IDOK-848: 联机 setback 也可能在物理 World 锁死期间到达。锁死时整条校正路径都不执行：
            // 写刚体会重复触发 recursive-use 锁错误（#696 之后帧循环与 tick 以外不得再调 Rapier），
            // 而只搬船/车的视觉位置会让骑手与载具错位、把服务端坐标写进 safe。锁解除（自动重载）后由服务端重新校正。
            if(sim.locked)return
            const r=rides,fb=r?.freeBoat
            if(r&&fb){
              // 位置校正时自由船同步复位，人物与刚体跟到船座
              sim.sync(x,z,true)
              if(sim.locked)return
              if(r.relocateBoat(x,z)){
                const bpos=fb.position,bp=r.boatProbe(),wy=bp?bp.y:bpos.y,dest={x:bpos.x,y:wy+cfg.height/2,z:bpos.z}
                sim.body.setTranslation(dest,true);sim.body.setNextKinematicTranslation(dest);sim.syncCachedBodyPose(dest);safe.set(dest.x,dest.y,dest.z)
                external=null;vx=vz=velocity=0;resetWalkClock();boatBoardElapsed=BOAT_BOARD_DUR;follow(0,true)
                resetPoseSpeed();checkDutyOutOfShift(bpos.x,wy,bpos.z);return
              }
              // 校正点不在可通航水面：下船回到校正点
              r.clearBoatPose(figure);r.dismount()
            }
            if(r&&(r.car||r.bike)){
              // 位置校正时车辆与速度状态同步复位
              sim.sync(x,z,true)
              if(sim.locked)return
              const sup=r.car?carTreadAt(x,z,y):supportAt(x,z,y)
              const gy=sup?sup.y:y,dest={x,y:gy+cfg.height/2+.055,z}
              sim.body.setTranslation(dest,true);sim.body.setNextKinematicTranslation(dest);sim.syncCachedBodyPose(dest)
              safe.set(x,dest.y,z);figure.position.set(x,gy,z);external=null;vx=vz=velocity=0;resetWalkClock()
              coyoteTimer=0;jumpTimer=0;jumpStage='none';r.stop();bikeObstacle=''
              if(r.car){r.consumeCarImpact();prevCarSpeed=0;prevCarObstacle='';lastCarBraking=false;carShake=0;carSpeedArm=0;follow(0,true)}
              else{prevTwoWheelSpeed=0;const c=crashSession;if(c){c.bikeOriginX=x;c.bikeOriginZ=z;c.bikeSlideX=c.bikeSlideZ=c.slideSpeed=c.riderOffsetX=c.riderOffsetZ=0}else ebikeMountElapsed=bikeConfig.mountDuration;follow(0,true)}
              resetPoseSpeed();checkDutyOutOfShift(x,gy,z);return
            }
            // 路线船由航线脚本驱动，位置校正时不搬动船体；步行保持原逻辑
            const footY=y-combat.drop,dest={x,y:footY+cfg.height/2,z}
            sim.sync(x,z)
            if(sim.locked)return
            sim.body.setTranslation(dest,true);sim.body.setNextKinematicTranslation(dest)
            // safeStep 自己可能当场锁死（settle:* 各处同写法）：那样就不再写 safe。
            if(!sim.safeStep('mp:setback')&&sim.locked)return
            safe.set(x,dest.y,z);figure.position.set(x,footY,z)
            external=null;vx=0;vz=0;velocity=0;resetWalkClock();coyoteTimer=0;jumpTimer=0;grounded=false;wasLandmarkHit=false;jumpStage='none'
            crashSession=null;standUpSession=null;pickupSession=null;bikeObstacle='';knockdown.reset();syncKnockdownDomState(false);resetAirTracker(footY)
            resetPoseSpeed()
            checkDutyOutOfShift(x,footY,z)
          },captureContext,currentMobility,reason=>{
            if(document.body.dataset.drone==='rc')window.dispatchEvent(new Event('drone:rc'))
            rides?.clearBoatPose(figure);rides?.dismount()
            window.dispatchEvent(new CustomEvent('walk:toast',{detail:{text:reason==='occupied'?'这辆车已经有人在用了':'此处无法使用载具，已回到步行',ms:2400}}))
          },async(x,savedY,z,valid)=>{
            // IDOK-634: 联机重连坐标若落在地下楼梯井挖空区，直接按入口外开阔路面采样，避免在地面挖洞处苦等 10s 超时。
            const hazard=findStairwellHazard(x,z)
            const sx=hazard?hazard.safeLanding.x:x, sz=hazard?hazard.safeLanding.z:z
            const target=new THREE.Vector3(sx,savedY,sz),tile=sim.tileAt(sx,sz),until=performance.now()+10000
            if(!tile)throw Error('missing landing tile')
            while(valid()&&performance.now()<until){
              stream.prioritize(sx,sz);stream.tick(target)
              if(stream.loaded.has(tile)&&vehicleCollisionReady(sx,savedY,sz)){
                sim.sync(sx,sz,true)
                const terrain=sim.surface(sx,sz,'ground'),support=sim.groundSurface(sx,sz,savedY)
                if(terrain){
                  if(support&&(support.kind!=='landmark'||isInBridgeDutyBounds({x:sx,y:support.y,z:sz})))return support.y+.055
                  return terrain.y+.055
                }
              }
              await new Promise(resolve=>setTimeout(resolve,16))
            }
            throw Error('landing collision unavailable')
          })
        net.emote(emote.id);net.tick(0)
    }
  }
  addEventListener('glol:mp-pref',()=>{if(mpEnabled())attachMp();else disconnect()})
  addEventListener('glol:mp-reconnect',()=>{if(!net)attachMp()})
  // 联机模块还没下载完就先停住操作（IDOK-652）；之后由 net.ts 接着报
  function joinStatus(joining:boolean,halted=false){window.dispatchEvent(new CustomEvent('glol:mp-status',{detail:{state:joining?halted?'offline':'connecting':'off',online:0,joining,halted}}))}
  function disconnect(){combat.reset();if(net){net.dispose();net=undefined}else if(mpJoining())joinStatus(false)}
  function leave(){
    disconnect()
    if(trafficDutyRef?.getSnapshot().phase==='active')trafficDutyRef.abandonDuty()
    resetWalk()
  }
  function resetWalk(keepTestRide=false){passengerHolder=null;clearPlayerCommands();settleCarRollaway('stop');hideCompensationBanner();combat.hide();cancelSmoke();knockdown.reset();syncKnockdownDomState(false);resetAirTracker();trafficTracker.reset();prevContactKnockdownAt=-9999;prevObstacleTripAt=-9999;dutyFlagHoldMode=null;dutyFlagHoldTimer=0;if(hotbarSlot()==='smoke')selectSlot('hand');ticketHandover.stop();ticketHandover.reset();emote.stop();emote.reset();smoking?.dispose();smoking=undefined;holdLayer.reset();camHoldBlend=0;wheel.close();cigarette.stop();if(shopOverlay?.isOpen())shopOverlay?.close('fly');outfitController.setRidingEbike(false);if(!keepTestRide)finishActiveTestRide('mode_switch');shopHintGroup.visible=false;ebikeShowroomGroup.visible=false;shopEbikeShowcaseRig.root.visible=false;for(const item of showroomBikes)item.snapped=false;destination=null;active=false;crashSession=null;standUpSession=null;pickupSession=null;twoWheelOp=createInitialTwoWheelOpState();carHeadlight='off';carHeadlightManual=false;delete document.body.dataset.carIgnition;delete document.body.dataset.carGear;clearAllDowned();releaseDynamicCar();releaseDynamicBike();input.syncRideHud(null,null);rides?.clearBoatPose(figure);rides?.show(false,keepTestRide);actionButton.hidden=true;setPrompt(null);updateTravel('fly',null);if(wasCar||wasBike)applyFootController();wasBoat=wasBike=wasCar=false;bikeObstacle='';boatBoardElapsed=BOAT_BOARD_DUR;boatLandElapsed=BOAT_LAND_DUR;ridePose.reset();driverPose.reset(false);locomotion.halt();clearAvatarPose(figure);stopLocomotionActions();mixer.stopAllAction();resetMotion();emitStamina(stamina.reset(),true);figure.visible=false;input.show(false);external=null;lastTianyuanSyncKey='';sim.clear();camera.near=1;camera.updateProjectionMatrix()}
  function canPlaceCrashOffset(x:number,z:number,refY:number,fromX?:number,fromZ?:number){
    if(!sim.withinBounds(x,z))return false
    if(sim.insideHouse(x,z,refY+.4))return false
    const sup=supportAt(x,z,refY)
    if(!sup||Math.abs(sup.y-refY)>1.25)return false
    const dryBridge=!!sim.surface(x,z,'deck',refY+.4,1.5)||!!sim.surface(x,z,'landmark',refY+.4,1.5)
    if(sim.wet(x,z)&&!dryBridge)return false
    const cy=sup.y+cfg.height/2+.055
    if(sim.isBlockedAt(x,cy,z))return false
    if(fromX!==undefined&&fromZ!==undefined&&sim.pathBlocked(fromX,fromZ,x,z,sup.y+.45))return false
    return true
  }
  function triggerTwoWheelCrash(
    reason:Exclude<EbikeCrashReason,''>,
    side:-1|1,
    kdOpts?:{kind?:KnockdownKind;reason?:string;severity?:number;dir?:{x:number;z:number};speedMs?:number;suppressToast?:boolean;crashCause?:TwoWheelCrashCause;bypassCompGate?:boolean},
  ){
    // The tick that seats the rider clears crashSession, so a crash before it would be half applied (IDOK-449).
    if(crashSession||!rides?.bike||!wasBike)return
    const kind=rides.rideKind==='bicycle'?'bicycle':'bike'
    const p=sim.body.translation(), refY=p.y-cfg.height/2
    const sideX=Math.cos(rides.heading)*side, sideZ=-Math.sin(rides.heading)*side
    const paint=(rides.bike.userData.paint as number|undefined)??0
    const vehicleType:EbikeVehicleType=kind==='bike'?(rides.vehicleType??(rides.isShared||rides.bike.userData.shared?'shared':'normal')):'normal'
    const isSharedTurnSlip=kind==='bike'&&vehicleType==='shared'&&kdOpts?.crashCause==='shared_turn_slip'
    const spawnKey=isSharedTurnSlip?(rides.bikeSpawnKey??undefined):undefined
    const battery=kind==='bike'?(rides.ebikeBattery??ebikeFx.battery):100
    const modPreset=kind==='bike'?ebikeFx.modPreset:'stock'
    const fx=-Math.sin(rides.heading), fz=-Math.cos(rides.heading)
    const candidates:[number,number][]=reason==='loopout'
      ?[
        [-fx*.95-sideX*.45,-fz*.95-sideZ*.45],[-sideX*.85,-sideZ*.85],[sideX*.85,sideZ*.85],
        [-fx*.95,-fz*.95],[-fx*1.2-sideX*.6,-fz*1.2-sideZ*.6],[fx*.95,fz*.95],
      ]
      :[
        [-sideX*.85+fx*.18,-sideZ*.85+fz*.18],[-sideX*.65,-sideZ*.65],[-sideX*1.15,-sideZ*1.15],
        [sideX*.85,sideZ*.85],[-fx*.95-sideX*.45,-fz*.95-sideZ*.45],[-fx*.95,-fz*.95],[fx*.95,fz*.95],
      ]
    for(const rad of [.9,1.3]){
      for(let a=0;a<8;a++){const ang=a*Math.PI/4;candidates.push([Math.cos(ang)*rad,Math.sin(ang)*rad])}
    }
    let rx=0, rz=0
    for(const [cx,cz] of candidates){
      if(canPlaceCrashOffset(p.x+cx,p.z+cz,refY,p.x,p.z)){rx=cx;rz=cz;break}
    }
    crashSession={
      mesh:rides.bike as THREE.Mesh,
      kind,vehicleType,paint,modPreset,battery,side,
      heading:rides.heading,
      bikeOriginX:p.x,bikeOriginZ:p.z,
      bikeSlideX:0,bikeSlideZ:0,
      riderOffsetX:rx,riderOffsetZ:rz,
      slideSpeed:THREE.MathUtils.clamp(Math.max(isSharedTurnSlip?3.6:4.0,Math.abs(kdOpts?.speedMs??(prevTwoWheelSpeed||rides.speed))),isSharedTurnSlip?3.6:4.0,12.5),
      elapsed:0,reason,
      damaged:isSharedTurnSlip,
      spawnKey,
    }
    rides.stop()
    const crashSeverity=THREE.MathUtils.clamp((crashSession.slideSpeed-3.5)/9,0.1,1)
    if(kind==='bike'){
      if(isSharedTurnSlip){
        rides.markCurrentBikeDamaged()
        const solo=soloServices()
        if(solo&&spawnKey){
          const compRes=solo.commerce.creditSharedEbikeCompensation({
            bikeKey:spawnKey,
            amount:SHARED_EBIKE_COMPENSATION_YUAN,
            bypassGate:Boolean(kdOpts?.bypassCompGate),
          })
          if(compRes.ok&&compRes.credited>0){
            showCompensationBanner({
              amount:compRes.credited,
              balanceAfter:compRes.balanceAfter,
            })
          }else if(!verify||stuntMode){
            window.dispatchEvent(new CustomEvent('walk:toast',{detail:{text:'共享电动车打滑摔坏无法继续骑行，本次暂未发放理赔',ms:2600}}))
          }
        }
      }
      rides.applyPersonalCrashDamage(crashSeverity)
      emitGameEvent({type:'crash',severity:crashSeverity,vehicleId:rides.bikeInstanceId??undefined})
      rides.setEbikePark(false,true)
      rides.setEbikeHazard(true)
    }else{
      rides.setEbikeKickstand(false,true)
    }
    twoWheelOp=resolveTwoWheelTransition(twoWheelOp,{type:'crash',kind}).state
    ebikeAudio.stopContinuous()
    ebikeAudio.playCrashImpact(crashSession.slideSpeed)
    emote.stop();cancelSmoke();jumpTimer=0;resetAirTracker(refY)
    figure.rotation.set(0,rides.heading,0,'YXZ')
    const kdKind:KnockdownKind=kdOpts?.kind??(reason==='slip'?'ebike_slip':'bike_crash')
    const kdDir=kdOpts?.dir??(reason==='loopout'
      ?{x:Math.sin(rides.heading),z:Math.cos(rides.heading)}
      :(reason==='lowside'||reason==='slip')
        ?{x:Math.cos(rides.heading)*side,z:-Math.sin(rides.heading)*side}
        :{x:Math.sin(rides.heading),z:Math.cos(rides.heading)})
    const kdSeverity=kdOpts?.severity??THREE.MathUtils.clamp((crashSession.slideSpeed-2.4)/8.5,0.35,1.0)
    knockdown.triggerKnockdown(kdKind,kdDir,kdSeverity,{
      yaw:rides.heading,
      side,
      reason:kdOpts?.reason??reason,
      impactSpeed:crashSession.slideSpeed,
      fromRide:true,
    })
    syncKnockdownDomState(true)
    if(kind==='bike'&&ebikeFx.crashPhase==='none'){
      ebikeFx.triggerCrash(reason,side,rides.heading,crashSession.slideSpeed,Boolean(kdOpts?.suppressToast||isSharedTurnSlip))
    }else if(!kdOpts?.suppressToast&&!isSharedTurnSlip&&(!verify||stuntMode)){
      window.dispatchEvent(new CustomEvent('walk:toast',{detail:{
        text:reason==='lowside'?'压弯过低打滑摔车！连按空格或点击起身 5 次先站起，再去扶车'
          :reason==='slip'?'急刹侧滑摔车！连按空格或点击起身 5 次先站起，再去扶车'
            :reason==='loopout'?'翘头过猛翻车！连按空格或点击起身 5 次先站起，再去扶车'
              :'撞击摔车倒地！连按空格或点击起身 5 次先站起，再去扶车',
        ms:2600,
      }}))
    }
  }
  function resolveSafeRiderSpot(rx:number,rz:number,bx:number,bz:number,refY:number,yawTarget:number){
    const trySpot=(tx:number,tz:number)=>{
      const sup=supportAt(tx,tz,refY)
      if(!sup||Math.abs(sup.y-refY)>1.2||sim.pathBlocked(rx,rz,tx,tz,refY+.5))return null
      const cy=sup.y+cfg.height/2+.055
      if(sim.insideHouse(tx,tz))return null
      if(sim.wet(tx,tz)&&!sim.surface(tx,tz,'deck',refY+.6,1.8)&&!sim.surface(tx,tz,'landmark',refY+.6,1.8))return null
      if(!sim.freeCapsule(tx,cy,tz))return null
      return {x:tx,y:cy,z:tz,heading:yawTarget,rule:'crash-rider'}
    }
    const direct=trySpot(rx,rz)
    if(direct)return direct
    for(const rad of [.45,.9,1.35]){
      for(let a=0;a<8;a++){
        const ang=a*Math.PI/4
        const alt=trySpot(rx+Math.cos(ang)*rad,rz+Math.sin(ang)*rad)
        if(alt)return alt
      }
    }
    const local=sim.findLocalDismount(bx,bz,crashSession?.heading??0,refY)
    if(local&&!sim.pathBlocked(rx,rz,local.x,local.z,refY+.5))return {...local,heading:yawTarget}
    return trySpot(safe.x,safe.z)
  }
  function beginStandUpFromCrash(withStandUpAnim=true){
    if(!crashSession||!rides?.bike)return false
    const c=crashSession
    const p=sim.body.translation(), refY=p.y-cfg.height/2
    let bx=c.bikeOriginX+c.bikeSlideX, bz=c.bikeOriginZ+c.bikeSlideZ
    const rawBy=supportAt(bx,bz,refY)?.y??refY
    let by=Math.abs(rawBy-refY)<=1.2?rawBy:refY
    const rx=c.bikeOriginX+c.riderOffsetX, rz=c.bikeOriginZ+c.riderOffsetZ
    const riderYaw=c.heading+c.side*.45
    const lookToBikeYaw=Math.atan2(rx-bx,rz-bz)+avatar.yaw
    const resolvedSpot=resolveSafeRiderSpot(rx,rz,bx,bz,by,lookToBikeYaw)
    if(!resolvedSpot&&withStandUpAnim){notifyDismountBlocked('这里太窄了，暂时无法起身');return false}
    const fallbackFootY=supportAt(rx,rz,by)?.y??by
    const spot=resolvedSpot??{x:rx,y:fallbackFootY+cfg.height/2+.055,z:rz,heading:lookToBikeYaw,rule:'crash-rider-fallback'}
    if(!canPlaceCrashOffset(bx,bz,by)){
      if(canPlaceCrashOffset(c.bikeOriginX,c.bikeOriginZ,refY)){
        bx=c.bikeOriginX;bz=c.bikeOriginZ;by=supportAt(bx,bz,refY)?.y??refY
      }else{
        bx=spot.x;bz=spot.z;by=spot.y-cfg.height/2
      }
    }
    if(!place(spot.x,spot.z,'crash-standup',true,spot)){
      if(withStandUpAnim)return false
      const bodyDest={x:spot.x,y:spot.y,z:spot.z}
      sim.body.setTranslation(bodyDest,true);sim.body.setNextKinematicTranslation(bodyDest);sim.safeStep('dismount')
      safe.set(bodyDest.x,bodyDest.y,bodyDest.z);resetMotion()
    }
    grounded=true
    if(withStandUpAnim){
      knockdown.forceRise(true)
      syncKnockdownDomState(false)
    }
    const isDamaged=Boolean(c.damaged||c.mesh.userData.damaged)
    const damagedSign=isDamaged?createDamagedBikeSignSprite():undefined
    if(damagedSign){
      damagedSign.position.set(bx,by+1.1,bz)
      scene.add(damagedSign)
    }
    const entry:DownedBikeEntry={
      mesh:c.mesh,
      kind:c.kind,
      x:bx,y:by,z:bz,
      yaw:c.heading+c.side*.18,
      side:c.side,
      roll:-c.side*1.43,
      lift:.19,
      vehicleType:c.vehicleType,
      battery:c.battery,
      modPreset:c.modPreset,
      paint:c.paint,
      hazardOverlay:c.kind==='bike'&&(isDamaged||c.battery>0)?attachDownedHazard(c.mesh,isDamaged):undefined,
      damaged:isDamaged,
      damagedSign,
      spawnKey:c.spawnKey,
    }
    if(c.kind==='bike')rides.resetEbikeGearOnRecover()
    rides.dismountDownedBike(bx,by,bz,entry.yaw,entry.roll,entry.lift,isDamaged)
    entry.mesh.userData.downedSide=c.side
    downedBikes.add(entry)
    if(isDamaged){
      const damagedList=[...downedBikes].filter(item=>item.damaged)
      while(damagedList.length>MAX_WORLD_DAMAGED_BIKES){
        const oldest=damagedList.shift()
        if(oldest&&oldest!==entry)recycleDownedDamagedEntry(oldest)
      }
    }
    twoWheelOp=resolveTwoWheelTransition(twoWheelOp,{type:'standup',kind:c.kind}).state
    releaseDynamicBike()
    input.syncRideHud(null,null)
    facing=spot.heading
    figure.rotation.set(0,facing,0,'YXZ')
    input.clearRun()
    crashSession=null
    if(withStandUpAnim){
      standUpSession={
        elapsed:0,duration:.68,side:c.side,
        x:spot.x,y:spot.y-cfg.height/2,z:spot.z,
        startYaw:riderYaw,targetYaw:lookToBikeYaw,
      }
      stopLocomotionActions()
    }else{
      standUpSession=null
      clearAvatarPose(figure)
      restoreFootLocomotion(avatar.clips.idle)
    }
    if(traveller)traveller.rotation.set(0,0,0)
    if(!verify||stuntMode){
      window.dispatchEvent(new CustomEvent('walk:toast',{detail:{
        text:isDamaged
          ?'已起身站稳，该共享电动车已摔坏报废，无法再次骑行'
          :`已起身站稳，走近按 F 扶起${c.kind==='bicycle'?'单车':'电动车'}`,
        ms:2200,
      }}))
    }
    return true
  }
  function triggerBikeSlipKnockdownAction(opts?:BikeSlipKnockdownOptions){
    if(trafficDutyRef&&!trafficDutyRef.canStartKnockdown())return knockdown.getSnapshot()
    if(crashSession||knockdown.isDown)return knockdown.getSnapshot()
    if(rides?.bike){
      const side:-1|1=opts?.side??(rides.lean>=0?1:-1)
      if(opts?.yaw!==undefined)figure.rotation.set(0,opts.yaw,0,'YXZ')
      triggerTwoWheelCrash('slip',side,{
        kind:'ebike_slip',
        reason:opts?.reason??'slip',
        severity:opts?.severity,
        dir:typeof opts?.dir==='object'?opts.dir:undefined,
        speedMs:opts?.speedMs,
      })
      return knockdown.getSnapshot()
    }
    const refYaw=opts?.yaw??figure.rotation.y
    const snap=triggerBikeSlipKnockdown({
      side:1,
      ...opts,
      yaw:refYaw,
      fromRide:opts?.fromRide??false,
      controller:knockdown,
    })
    emote.stop();cancelSmoke();jumpTimer=0;crouching=false;resetAirTracker()
    syncKnockdownDomState(knockdown.isDown)
    return snap
  }
  let viewBlend:number|null=null
  const camAnchor=new THREE.Vector3(),blendFrom=new THREE.Vector3(),blendTurn=new THREE.Quaternion(),blendEye=new THREE.Quaternion()
  const bikeGround=createTwoWheelGround(),bikeHeightAt=(x:number,z:number,refY:number)=>supportAt(x,z,refY)?.y
  let bikeGroundMesh:THREE.Object3D|null=null
  let carStepMesh:THREE.Object3D|null=null,carStepX=0,carStepBase=0,carStepZ=0,carStepLift=0
  type CameraPass=(solve:()=>void)=>void
  function follow(dt=0,snap=false,presentCamera?:CameraPass){if(sim.locked)return;const rawPos=sim.body.translation(),rawHeading=(rides?.car||rides?.bike)?rides.heading:undefined
    const alpha=(snap||document.body.dataset.drone==='rc')?1:poseAlpha
    const pos=poseInterp.sample(alpha,rawPos.x,rawPos.y,rawPos.z,rawHeading,snap,visPoseOut),footY=pos.y-cfg.height/2
    const visHeading=rawHeading!==undefined?pos.yaw:0
    // The part of the figure's height that only keeps its soles on the ground through the clip; the camera leaves it out.
    let poseLift=0
    figure.position.set(pos.x,footY,pos.z)
    if(downedBikes.size>0)syncAllDownedPoses(dt,pos.x,pos.z)
    if(rides?.boat){
      const seatX=rides.boat.position.x, seatY=rides.boat.position.y+rides.boatSeatOffset, seatZ=rides.boat.position.z
      if(rides.freeBoat&&boatBoardElapsed<BOAT_BOARD_DUR){
        if(dt>0)boatBoardElapsed=Math.min(BOAT_BOARD_DUR,boatBoardElapsed+Math.min(.12,dt))
        const u=Math.min(1,boatBoardElapsed/BOAT_BOARD_DUR), t=u*u*(3-2*u)
        figure.position.set(
          THREE.MathUtils.lerp(boatBoardFrom.x,seatX,t),
          Math.min(seatY+.06,THREE.MathUtils.lerp(boatBoardFrom.y,seatY,t)+Math.sin(t*Math.PI)*.08),
          THREE.MathUtils.lerp(boatBoardFrom.z,seatZ,t),
        )
        figure.rotation.y=boatBoardYaw+shortestAngle(boatBoardYaw,rides.heading)*t
      }else{
        figure.position.set(seatX,seatY,seatZ);figure.rotation.y=rides.heading
      }
    }
    if(rides?.car){
      releaseDynamicBike()
      if(mountedStaticCar!==rides.car){
        if(mountedStaticCar)mountedStaticCar.visible=true
        mountedStaticCar=rides.car
        carRig.setPaint((mountedStaticCar.userData.paint as number|undefined)??0)
      }
      mountedStaticCar.visible=false
      carRig.root.visible=true
      const fx=-Math.sin(rides.heading),fz=-Math.cos(rides.heading),baseY=footY
      const cSup=carTreadAt(pos.x,pos.z,baseY)
      const groundY=cSup&&baseY-cSup.y<=.16&&baseY>=cSup.y-.08?cSup.y:baseY-.03
      // Kerbs lift the capsule in one step; let the body rise and settle over a few frames instead of popping.
      if(mountedStaticCar!==carStepMesh||snap){carStepMesh=mountedStaticCar;carStepLift=0}
      else{
        const jump=carStepBase-groundY
        // A climb the wheels can follow (35 % grade) is a slope, not a step.
        if(Math.abs(jump)>.04+.35*Math.hypot(pos.x-carStepX,pos.z-carStepZ)&&Math.abs(jump)<.5)carStepLift=THREE.MathUtils.clamp(carStepLift+jump,-.4,.4)
        carStepLift=THREE.MathUtils.damp(carStepLift,0,14,Math.min(.12,dt))
      }
      carStepX=pos.x;carStepBase=groundY;carStepZ=pos.z
      figure.position.y=groundY+carStepLift
      if(dt>0){
        const halfWb=carConfig.wheelbase*.5
        const fSup=carTreadAt(pos.x+fx*halfWb,pos.z+fz*halfWb,groundY)
        const bSup=carTreadAt(pos.x-fx*halfWb,pos.z-fz*halfWb,groundY)
        rides.setCarPitch(fSup?.y,bSup?.y,dt)
      }
      rides.park(figure.position)
      const carTel=rides.carTelemetry
      const carEngineOn=carGearbox.engineRunning
      const effectiveCarHl:TwoWheelHeadlightMode=carEngineOn||carGearbox.ignitionState==='cranking'?carHeadlight:'off'
      const kickThisFrame=carEngageKick
      carEngageKick=0
      carRig.update({
        pos:figure.position,
        heading:visHeading,
        groundPitch:rides.pitch,
        speed:rides.speed,
        steerInput:rides.steerInput,
        braking:carGearbox.brakeLamp(0,rides.speed,carTel?.handbrake??false)||(carTel?.braking??lastCarBraking),
        reversing:carGearbox.reverseLamp()||(carTel?.reversing??rides.speed<-.05),
        dynRoll:carTel?.dynRoll,
        dynPitch:carTel?.dynPitch,
        driftIntensity:carTel?.driftIntensity??0,
        handbrake:carTel?.handbrake??false,
        headlight:effectiveCarHl,
        night:env.night,
        crankDim:carGearbox.crankDimFactor,
        engineRunning:carEngineOn,
        engageKick:kickThisFrame,
        hazard:carGearbox.hazard,
        dt,
      })
      driverPose.updateDriving(figure.position,visHeading,active)
      carHudBox.strict=carGearbox.strict;carHudBox.ignition=carGearbox.ignitionState;carHudBox.selector=carGearbox.selector
      input.syncCarHud(carTel,carHeadlight,carHudBox)
      const targetSpeedArm=carTel?.gtaPhysics?Math.min(carConfig.speedCameraPull,Math.max(0,(Math.hypot(rides.carVelX,rides.carVelZ)-8.5)*.095)):0
      carSpeedArm=dt>0?THREE.MathUtils.damp(carSpeedArm,targetSpeedArm,4.5,Math.min(.12,dt)):targetSpeedArm
      if(dt>0&&carShake>0){carShake=Math.max(0,carShake-3.8*Math.min(.12,dt));carShakePhase+=Math.min(.12,dt)*46}
    }else if(rides?.bike){
      releaseDynamicCar()
      const fx=-Math.sin(rides.heading),fz=-Math.cos(rides.heading),baseY=footY
      const cSup=supportAt(pos.x,pos.z,baseY)
      const groundY=cSup&&baseY-cSup.y<=.12&&baseY>=cSup.y-.05?cSup.y:baseY-.03
      figure.position.y=groundY
      if(dt>0){
        const fSup=supportAt(pos.x+fx*.55,pos.z+fz*.55,groundY)
        const bSup=supportAt(pos.x-fx*.55,pos.z-fz*.55,groundY)
        rides.setPitch(fSup?.y,bSup?.y,dt)
      }
      // Each tyre rests on its own ground; the climb/hull physics above keeps its damped pitch.
      if(bikeGroundMesh!==rides.bike||snap){bikeGroundMesh=rides.bike;bikeGround.reset()}
      const bikePose=bikeGround.update(bikeHeightAt,pos.x,pos.z,visHeading,groundY,dt,rides.rideKind==='bicycle'?BICYCLE_AXLES:EBIKE_AXLES)
      const ridePitch=bikePose.pitch
      figure.position.y=bikePose.y
      rides.park(figure.position,ridePitch)
      if(mountedStaticBike!==rides.bike){
        if(mountedStaticBike)mountedStaticBike.visible=true
        mountedStaticBike=rides.bike
        if(rides.rideKind==='bicycle')bicycleRig.setPaint((mountedStaticBike.userData.paint as number|undefined)??0)
      }
      mountedStaticBike.visible=false
      if(crashSession){
        const c=crashSession
        const cdt=Math.min(.12,Math.max(0,dt))
        const u=THREE.MathUtils.clamp(c.elapsed/.28,0,1), fallT=u*u*(3-2*u)
        const bounce=c.elapsed>.22&&c.elapsed<.45?Math.sin(((c.elapsed-.22)/.23)*Math.PI)*.08:0
        const bikeRoll=-c.side*1.43*fallT+c.side*bounce
        const bikeLift=.19*fallT
        const bx=c.bikeOriginX+c.bikeSlideX, bz=c.bikeOriginZ+c.bikeSlideZ
        const by=supportAt(bx,bz,figure.position.y)?.y??figure.position.y
        const rigObj:TwoWheelVisualRig=c.kind==='bicycle'?bicycleRig:ebikeRig
        ebikeRig.root.visible=c.kind==='bike'
        bicycleRig.root.visible=c.kind==='bicycle'
        rigObj.update({
          pos:_rigPosTmp.set(bx,by,bz),
          heading:c.heading+c.side*.18*fallT,
          groundPitch:ridePitch*(1-fallT),
          lean:0,wheelie:0,steerInput:0,speed:0,braking:false,
          crashRoll:bikeRoll,crashLift:bikeLift,
          kickstandDown:false,
          headlight:c.kind==='bike'?twoWheelOp.headlight:'off',
          night:env.night,
          crashed:true,
          hazard:twoWheelOp.hazard,
          dt:cdt,
        })
        rigObj.seatAnchor.getWorldPosition(_seatTmp)
        const rx=c.bikeOriginX+c.riderOffsetX, rz=c.bikeOriginZ+c.riderOffsetZ
        const rSup=sim.sampleKnockdownGround(rx,rz,by)??supportAt(rx,rz,by)
        const ry=rSup&&Math.abs(rSup.y-by)<=1.2?visualFloorAt(rx,rz,rSup.y):by
        knockdown.applyPose(figure,riderJoints,{x:rx,y:ry,z:rz},(wx,wz)=>sampleKnockdownY(wx,wz,ry))
        const hudCrashPhase=knockdown.phase==='rising'?'recovering':'crashed'
        if(c.kind==='bike'){
          const base=ebikeState??ebikeFx.step(0,{speed:0,heading:c.heading,lean:0,steerInput:0,braking:false,obstacle:'',allowAutoCrash:false},ZERO_RIDE_INPUT)
          const dispSpd=c.slideSpeed<.15?0:c.slideSpeed
          ebikeState={...base,speed:dispSpd,kmh:Math.round(dispSpd*3.6),crashPhase:hudCrashPhase,crashReason:c.reason,crashSide:c.side,crashElapsed:c.elapsed}
          input.syncRideHud(ebikeState,'bike')
        }else{
          const bcTel=rides.ebikeTelemetry
          const dispSpd=c.slideSpeed<.15?0:c.slideSpeed
          ebikeState={
            vehicleType:'normal',vehicleLabel:'单车',vehicleBadge:'单车',
            gear:bcTel?.gear??rides.ebikeGear,gearCount:bcTel?.gearCount??3,gearLabel:bcTel?.gearLabel??'2挡',gearHint:bcTel?.gearHint??'巡航',maxKmh:bcTel?.maxKmh??21,speed:dispSpd,kmh:Math.round(dispSpd*3.6),
            battery:100,lowBattery:false,criticalBattery:false,batteryDepleted:false,
            lean:0,leanLimit:bcTel?.leanLimit??.31,crashRisk:0,wheelie:0,steerInput:0,
            tucking:false,braking:false,crashPhase:hudCrashPhase,crashReason:c.reason,crashSide:c.side,crashElapsed:c.elapsed,recoverProgress:0,modPreset:'stock',
          }
          input.syncRideHud(ebikeState,'bicycle')
        }
        actionButtonEl ??= document.querySelector<HTMLButtonElement>('.vehicle-action')
        if(actionButtonEl)actionButtonEl.hidden=true
      }else if(rides.rideKind==='bike'){
        bicycleRig.root.visible=false
        ebikeRig.root.visible=true
        ebikeState ??= ebikeFx.step(0,{speed:rides.speed,heading:rides.heading,lean:rides.lean,steerInput:rides.steerInput,braking:false,obstacle:'',allowAutoCrash:false},ZERO_RIDE_INPUT)
        if(dt>0&&ebikeMountElapsed<bikeConfig.mountDuration)ebikeMountElapsed=Math.min(bikeConfig.mountDuration,ebikeMountElapsed+Math.min(.12,dt))
        const u=THREE.MathUtils.clamp(ebikeMountElapsed/bikeConfig.mountDuration,0,1), mountBlend=u*u*(3-2*u)
        applyEbikeVisualAndRider({
          figure,
          joints:riderJoints,
          rig:ebikeRig,
          basePos:figure.position,
          heading:visHeading,
          groundPitch:ridePitch,
          snapMountBlend:mountBlend,
          mountStartPos:ebikeMountStartPos,
          mountStartYaw:ebikeMountStartYaw,
          mountStartRot:ebikeMountStartRot,
          fx:ebikeFx,
          state:ebikeState,
          dt,
          night:env.night,
          supportY:(sx,sz,refY)=>supportAt(sx,sz,refY)?.y??refY,
        })
        if(ebikeState.crashPhase==='none')applyGripPose(ebikeRig.frontAssembly,mountBlend)
        input.syncRideHud(ebikeState,'bike')
      }else{
        ebikeRig.root.visible=false
        bicycleRig.root.visible=true
        const cdt=Math.min(.12,Math.max(0,dt))
        if(cdt>0){
          bicyclePedalPhase=(bicyclePedalPhase+(rides.speed/.33)*cdt*.48)%(Math.PI*2)
          if(bicyclePedalPhase<0)bicyclePedalPhase+=Math.PI*2
        }
        const bcTel=rides.ebikeTelemetry
        const totalLean=THREE.MathUtils.clamp(bcTel?.lean??rides.lean,-.62,.62)
        const totalWheelie=bcTel?.wheelie??0
        bicycleRig.update({
          pos:figure.position,
          heading:visHeading,
          groundPitch:ridePitch,
          lean:totalLean,
          wheelie:totalWheelie,
          steerInput:rides.steerInput,
          speed:rides.speed,
          pedalPhase:bicyclePedalPhase,
          kickstandDown:!!bcTel?.kickstandDown,
          dt:cdt,
        })
        bicycleRig.seatAnchor.getWorldPosition(_seatTmp)
        if(dt>0&&ebikeMountElapsed<bikeConfig.mountDuration)ebikeMountElapsed=Math.min(bikeConfig.mountDuration,ebikeMountElapsed+Math.min(.12,dt))
        const mu=THREE.MathUtils.clamp(ebikeMountElapsed/bikeConfig.mountDuration,0,1), mountBlend=mu*mu*(3-2*mu)
        const swing=mountBlend<1?Math.sin(mountBlend*Math.PI):0
        if(mountBlend<1){
          figure.position.set(
            THREE.MathUtils.lerp(ebikeMountStartPos.x,_seatTmp.x,mountBlend),
            THREE.MathUtils.lerp(ebikeMountStartPos.y,_seatTmp.y,mountBlend)+swing*.18,
            THREE.MathUtils.lerp(ebikeMountStartPos.z,_seatTmp.z,mountBlend),
          )
          figure.rotation.set(0,ebikeMountStartYaw+shortestAngle(ebikeMountStartYaw,visHeading)*mountBlend,-swing*.10,'YXZ')
        }else{
          figure.position.copy(_seatTmp)
          figure.rotation.set(ridePitch*.45+totalWheelie*.78,visHeading,totalLean*.92,'YXZ')
        }
        const idleRaw=(.35-Math.abs(rides.speed))/.35
        const idleT=bcTel?.kickstandDown?1:THREE.MathUtils.clamp(idleRaw,0,1)
        bicycleFootWeight=THREE.MathUtils.damp(bicycleFootWeight,idleT*idleT*(3-2*idleT),10,cdt)
        const [tlPedal,slPedal]=solveBicyclePedalIK(bicyclePedalPhase)
        const [trPedal,srPedal]=solveBicyclePedalIK(bicyclePedalPhase+Math.PI)
        const wheelieFactor=THREE.MathUtils.clamp(totalWheelie/.62,0,1.25)
        const leanRatio=THREE.MathUtils.clamp(totalLean/.56,-1.2,1.2)
        const cadenceSway=(1-bicycleFootWeight)*Math.sin(bicyclePedalPhase)*.035*THREE.MathUtils.clamp(Math.abs(rides.speed)/2.5,0,1)
        const kneeFlareL=leanRatio>.25?-(leanRatio-.25)*.34*(1-bicycleFootWeight):0
        const kneeFlareR=leanRatio<-.25?(-leanRatio-.25)*.34*(1-bicycleFootWeight):0
        const spdRatio=Math.max(0,rides.speed)/5.0
        const bTargets:Record<RiderJointName,[number,number,number]>={
          Hips:[0,0,0],
          Torso:[-.14-spdRatio*.08+wheelieFactor*.22,cadenceSway*.5-rides.steerInput*.06,cadenceSway+leanRatio*.22],
          Head:[.05-wheelieFactor*.26,-rides.steerInput*.20,-leanRatio*.48],
          ArmL:[.86+rides.steerInput*.14+wheelieFactor*.18,-rides.steerInput*.12,-.03],
          ArmR:[.86-rides.steerInput*.14+wheelieFactor*.18,-rides.steerInput*.12,.03],
          ForearmL:[.32+wheelieFactor*.32,0,0],
          ForearmR:[.32+wheelieFactor*.32,0,0],
          ThighL:[THREE.MathUtils.lerp(tlPedal,.52,bicycleFootWeight)-wheelieFactor*.12,0,THREE.MathUtils.lerp(kneeFlareL,-.20,bicycleFootWeight)],
          ThighR:[trPedal-wheelieFactor*.12,0,kneeFlareR],
          ShinL:[THREE.MathUtils.lerp(slPedal,-.50,bicycleFootWeight)+wheelieFactor*.10,0,0],
          ShinR:[srPedal+wheelieFactor*.10,0,0],
        }
        for(const name of RIDER_JOINT_NAMES){
          const j=riderJoints[name]; if(!j)continue
          const [tx,ty,tz]=bTargets[name]
          if(mountBlend<1){
            const from=ebikeMountStartRot.get(name)??[0,0,0]
            j.rotation.set(THREE.MathUtils.lerp(from[0],tx,mountBlend),THREE.MathUtils.lerp(from[1],ty,mountBlend),THREE.MathUtils.lerp(from[2],tz,mountBlend))
          }else j.rotation.set(tx,ty,tz)
        }
        if(swing>1e-4){
          if(riderJoints.ThighR){riderJoints.ThighR.rotation.x+=swing*.35;riderJoints.ThighR.rotation.z-=swing*.55}
          if(riderJoints.ShinR)riderJoints.ShinR.rotation.x-=swing*.30
          if(riderJoints.Torso)riderJoints.Torso.rotation.x-=swing*.14
        }
        ebikeState={
          vehicleType:'normal',vehicleLabel:'单车',vehicleBadge:'单车',
          gear:bcTel?.gear??rides.ebikeGear,gearCount:bcTel?.gearCount??3,gearLabel:bcTel?.gearLabel??'2挡',gearHint:bcTel?.gearHint??'巡航',
          maxKmh:bcTel?.maxKmh??21,speed:rides.speed,kmh:Math.round(Math.abs(rides.speed)*3.6),
          battery:100,lowBattery:false,criticalBattery:false,batteryDepleted:false,
          lean:totalLean,leanLimit:bcTel?.leanLimit??.48,leanRateDegPerSec:bcTel?.leanRateDegPerSec,
          mandatoryFallLeanRad:bcTel?.mandatoryFallLeanRad,effectiveFallLeanRad:bcTel?.effectiveFallLeanRad,
          leanDangerRatio:bcTel?.leanDangerRatio,crashRisk:bcTel?.crashRisk??0,wheelieTip:bcTel?.wheelieTip,
          wheelie:totalWheelie,steerInput:rides.steerInput,
          tucking:bcTel?.tucking??false,braking:bcTel?.braking??false,
          parkLocked:false,kickstandDown:bcTel?.kickstandDown??false,headlight:'off',hazard:false,turnSignal:'off',
          crashPhase:'none',crashReason:'',crashSide:1,crashElapsed:0,recoverProgress:0,modPreset:'stock',
        }
        input.syncRideHud(ebikeState,'bicycle')
      }
    }else if(!rides?.boat){
      if(!carRollaway)releaseDynamicCar()
      releaseDynamicBike()
      input.syncRideHud(null,null)
      if(knockdown.isDown){
        const sup=sim.sampleKnockdownGround(pos.x,pos.z,footY)??sim.groundSurface(pos.x,pos.z,footY)??supportAt(pos.x,pos.z,footY)
        const gy=!launch?.air&&sup&&Math.abs(sup.y-footY)<=.6?visualFloorAt(pos.x,pos.z,sup.y):footY
        knockdown.applyPose(figure,riderJoints,{x:pos.x,y:gy,z:pos.z},launch?.air?undefined:(wx,wz)=>sampleKnockdownY(wx,wz,gy))
        actionButtonEl ??= document.querySelector<HTMLButtonElement>('.vehicle-action')
        if(actionButtonEl)actionButtonEl.hidden=true
      }else if(standUpSession){
        const sup=sim.groundSurface(standUpSession.x,standUpSession.z,standUpSession.y)??supportAt(standUpSession.x,standUpSession.z,standUpSession.y)
        const gy=sup&&Math.abs(sup.y-standUpSession.y)<=.6?visualFloorAt(standUpSession.x,standUpSession.z,sup.y):standUpSession.y
        applyStandUpAnimation(figure,riderJoints,standUpSession.elapsed/standUpSession.duration,standUpSession.side,standUpSession.x,gy,standUpSession.z,standUpSession.startYaw,standUpSession.targetYaw)
        actionButtonEl ??= document.querySelector<HTMLButtonElement>('.vehicle-action')
        if(actionButtonEl)actionButtonEl.hidden=true
      }else if(pickupSession){
        const sup=sim.groundSurface(pos.x,pos.z,footY)??supportAt(pos.x,pos.z,footY)
        const gy=sup&&Math.abs(sup.y-footY)<=.6?visualFloorAt(pos.x,pos.z,sup.y):footY
        applyPickupBikeAnimation(figure,riderJoints,pickupSession.elapsed/pickupSession.duration,{x:pos.x,y:gy,z:pos.z},facing,pickupSession.rec)
        actionButtonEl ??= document.querySelector<HTMLButtonElement>('.vehicle-action')
        if(actionButtonEl){
          actionButtonEl.hidden=false
          actionButtonEl.textContent=pickupSession.rec.kind==='bicycle'?'正在扶起单车':'正在扶起电动车'
        }
      }else{
        const liveMinY=liveSoleLocalY()
        const animLift=Math.max(soleOffset,-liveMinY)
        const surf=(grounded||Math.abs(velocity)<.05)?sim.groundSurface(pos.x,pos.z,footY):null
        const rawBase=surf&&Math.abs(surf.y-(footY-cfg.skin))<=.14?surf.y:footY-cfg.skin
        const baseY=(grounded||Math.abs(velocity)<.05)?visualFloorAt(pos.x,pos.z,rawBase):rawBase
        poseLift=grounded||Math.abs(velocity)<.05?animLift-soleOffset:0
        figure.position.y=baseY+soleOffset+poseLift
        rides?.park(figure.position)
        const dismountDone=ridePose.applyDismount(figure.position,facing,dt)||driverPose.applyDismount(figure.position,facing,dt)
        if(dismountDone){
          restoreFootLocomotion()
          if(camHoldBlend>0)holdLayer.apply(camHoldBlend,holdAim)
        }
        if(!rides?.boat&&boatLandElapsed<BOAT_LAND_DUR){
          if(dt>0)boatLandElapsed=Math.min(BOAT_LAND_DUR,boatLandElapsed+Math.min(.12,dt))
          const u=Math.min(1,boatLandElapsed/BOAT_LAND_DUR), t=u*u*(3-2*u)
          figure.position.lerpVectors(boatLandFrom,figure.position,t)
          figure.position.y+=Math.sin(t*Math.PI)*.10
          figure.rotation.y=boatLandYaw+shortestAngle(boatLandYaw,facing)*t
        }
      }
    }
    if(presentCamera)presentCamera(()=>followCamera(dt,snap,poseLift))
    else followCamera(dt,snap,poseLift)
  }
  function followCamera(dt:number,snap:boolean,poseLift:number){
    if(dt>0&&knockdown.cameraShake>.005)dutyKnockdownShakePhase+=Math.min(.12,dt)*42
    if(dt>0&&bikeTipShake>.002){bikeTipShake=Math.max(0,bikeTipShake-2.4*Math.min(.12,dt));bikeTipShakePhase+=Math.min(.12,dt)*38}
    const kdShake=knockdown.cameraShake
    const tipShakeYaw=bikeTipShake>.002?Math.sin(bikeTipShakePhase)*bikeTipShake*.015:0
    const tipShakePitch=bikeTipShake>.002?Math.cos(bikeTipShakePhase*1.2)*bikeTipShake*.010:0
    const shakeYaw=(rides?.car&&carShake>.01?Math.sin(carShakePhase)*carShake*.018:0)+(kdShake>.005?Math.sin(dutyKnockdownShakePhase)*kdShake*.024:0)+tipShakeYaw
    const shakePitch=(rides?.car&&carShake>.01?Math.cos(carShakePhase*1.3)*carShake*.012:0)+(kdShake>.005?Math.cos(dutyKnockdownShakePhase*1.25)*kdShake*.016:0)+tipShakePitch
    // Pause third-person follow camera while story shots or ticket handover closeup owns the camera.
    const externalCam=isExternalCameraActive()
    if(externalCam){
      wasCameraExternal=true
      return
    }
    if(wasCameraExternal){
      wasCameraExternal=false
      if(Math.abs(camera.fov-lastFollowFov)>.1){
        camera.fov=lastFollowFov
        camera.updateProjectionMatrix()
      }
      snap=true
    }else{
      lastFollowFov=camera.fov
    }
    // IDOK-178: 第一人称只在落地步行时生效，骑车/开车/坐船一律回到第三人称，免得镜头钻进车壳。
    const onFoot=!rides?.bike&&!rides?.car&&!rides?.boat,blend=onFoot&&viewBlend!==null?viewBlend:0
    const firstPerson=(isFirstPerson()||blend>=1)&&onFoot
    const camYaw=yaw+shakeYaw,camPitch=pitch+shakePitch+knockdown.cameraPitchBias,lowerFocus=combat.f.down ? .72 : 0
    // Open-stairwell blend: pull the arm in with the blend so its collision ray never reaches the well lip or the slab over
    // the landing; a clamp kicking in or letting go mid-blend is a visible camera jump.
    // IDOK-696: on the figure itself the camera bobbed with every breath and the whole ground crawled on screen.
    camAnchor.copy(figure.position);camAnchor.y-=poseLift
    rig.update(camera,camAnchor,camYaw,camPitch,(arm+ridePose.cameraArm(!!rides?.bike,dt,snap)+driverPose.cameraArm(!!rides?.car,dt,snap)+(rides?.car?carSpeedArm:0))*(1-blend)**2,dt,snap,!!rides?.car,firstPerson,lowerFocus,onFoot&&viewBlend===null)
    if(sim.clampCamera(camAnchor,camera.position,firstPerson?.18:cfg.camRadius)&&!firstPerson){
      camera.lookAt(rig.focus)
    }
    // Open stairwells (小香港, 十字街): ease the third-person camera into the eyes by foot depth, no second rig pass.
    if(!firstPerson&&blend>0){
      blendFrom.copy(camera.position);blendTurn.copy(camera.quaternion)
      placeFirstPersonCamera(camera,camAnchor,camYaw,camPitch,lowerFocus);blendEye.copy(camera.quaternion)
      camera.position.lerpVectors(blendFrom,camera.position,blend);camera.quaternion.copy(blendTurn).slerp(blendEye,blend)
    }
    // 只在切换的那一下动 figure.visible，不每帧覆盖拍照模式「隐藏人物」、商店展台等别处的设定。
    const hideAvatar=(firstPerson||blend>.8)&&!cigarette.active
    if(hideAvatar!==firstPersonHidden){firstPersonHidden=hideAvatar;figure.visible=active&&!hideAvatar}
  }
  const terrainRay=new THREE.Raycaster(undefined,new THREE.Vector3(0,-1,0))
  function boatClearance(){
    const freeClear=rides?.boatClearance(figure,skinned);if(freeClear)return freeClear
    const boat=rides?.boat;if(!boat)return null
    figure.updateMatrixWorld(true);skinned?.skeleton.update()
    const roof=new THREE.Box3().setFromObject(boat,true).max.y,head=passengerTop(figure)
    let underside=Infinity
    for(const along of [-2.3,-1,0,1,2.3])for(const across of [-1,0,1]){const point=boat.localToWorld(new THREE.Vector3(across,0,along)),deck=sim.surface(point.x,point.z,'deck');if(deck)underside=Math.min(underside,deck.y-(deck.thin?.6:look.bridgeDepth))}
    return {kind:boat.name,head,roof,underside,clearance:underside-Math.max(head,roof)}}
  function sit(){stopLocomotionActions();bankLean=strideLean=0;wasBike=false;if(traveller)traveller.rotation.set(0,0,0);ridePose.reset()
    for(const side of ['L','R'] as const)for(const [part,value] of Object.entries({Thigh:1.25,Shin:-1.4,Arm:.9,Forearm:.35})){
      const joint=riderJoints[(part+side) as keyof RiderJoints];if(joint)joint.rotation.x=value}}
  function probe(){const pos=sim.body.translation(),foot=pos.y-cfg.height/2,peak=sim.surface(pos.x,pos.z,'peak')
    const tile=sim.tileAt(pos.x,pos.z),mesh=tile&&stream.loaded.get(tile)?.groundMesh
    terrainRay.ray.origin.set(pos.x,4000,pos.z);mesh?.updateWorldMatrix(true,false)
    const inBore=tunnelFloor(manifest.tunnels,pos.x,pos.z,foot)!==undefined||underpassFloor(manifest.groundCutouts,manifest.shizijieUnderpass,pos.x,pos.z,foot)!==undefined
    const floorMesh=inBore&&tile?stream.loaded.get(tile)?.tunnel?.floor:undefined
    floorMesh?.updateWorldMatrix(true,false)
    const fringe=tile&&stream.loaded.get(tile)?.tunnel?.fringe
    fringe?.updateWorldMatrix(true,false)
    const surfaces=floorMesh?[floorMesh]:[...(mesh?[mesh]:[]),...(fringe?[fringe]:[])]
    const renderY=terrainRay.intersectObjects(surfaces,false)[0]?.point.y
    const figX=figure.position.x, figZ=figure.position.z
    const surf=sim.groundSurface(figX,figZ,foot), soleY=figure.position.y+liveSoleLocalY()
    const surfaceY=surf?visualFloorAt(figX,figZ,surf.y):undefined, footSink=surfaceY!==undefined?surfaceY-soleY:0
    return {...(verify?{smoke:cigarette.view()}:{}),x:pos.x,z:pos.z,foot,renderY,renderClearance:foot-(renderY??Infinity),clearance:foot-(sim.surface(pos.x,pos.z,'ground')?.y??Infinity),soleY,surfaceY,surfaceKind:surf?.kind,footSink,inHouse:sim.insideHouse(pos.x,pos.z,foot,foot+cfg.height)||sim.overlaps('building'),
      inPeak:(!inBore&&!!peak&&peak.y>foot+.3)||sim.overlaps('peak'),deck:sim.surface(pos.x,pos.z,'deck')?.y,wet:sim.wet(pos.x,pos.z),blockedWater,resets,steps,physicsMs,elapsed,hits:lastHits,
      contactSources:verify?Array.from({length:sim.controller.numComputedCollisions()},(_,index)=>{
        const contact=sim.controller.computedCollision(index),handle=contact?.collider?.handle
        return handle===undefined?null:{source:sim.sources.get(handle)??sim.kinds.get(handle),point:contact!.witness1,normal:contact!.normal1}
      }):[],
      planarSpeed:Math.hypot(vx,vz),stamina:stamina.getSnapshot(),grounded,verticalVelocity:velocity,crouching,animClip:activeClipName,locomotion:locomotion.probe(),facing,figPos:figure.position.toArray(),figYaw:figure.rotation.y,bikePitch:rides?.bikePitch??0,bikeY:rides?.bikeY??0,carPitch:rides?.carPitch??0,carY:rides?.carY??0,
      pedalPhase:rides?.rideKind==='bicycle'?bicyclePedalPhase:ridePose.pedalPhase,thighL:getAvatarJoint(figure,'ThighL')?.rotation.x??0,thighR:getAvatarJoint(figure,'ThighR')?.rotation.x??0,
      figPitch:figure.rotation.x,figRoll:figure.rotation.z,
      ebike:ebikeState,
      ebikeAudio:ebikeAudio.probe(),
      carAudio:carAudio.probe(),
      ebikeRig:ebikeRig.root.visible?{
        wheelie:ebikeRig.wheeliePivot.rotation.x,
        longPitch:ebikeState?.longPitch??0,
        lean:ebikeRig.leanPivot.rotation.z,
        crashRoll:ebikeRig.crashPivot.rotation.z,
        steer:ebikeRig.frontAssembly.rotation.y,
        frontWheelSpin:ebikeRig.frontWheel.rotation.x,
        rearWheelSpin:ebikeRig.rearWheel.rotation.x,
        kickstandAngle:ebikeRig.kickstandAngle,
        headlight:ebikeRig.beamProbe().mode,
        headlightIntensity:ebikeRig.beamProbe().intensity,
        beamActive:ebikeRig.beamProbe().beamActive,
        beamDrawCalls:ebikeRig.beamProbe().drawCalls,
        leftSignalLit:ebikeRig.signalProbe().leftSignalLit,
        rightSignalLit:ebikeRig.signalProbe().rightSignalLit,
        brakeLight:ebikeRig.signalProbe().brakeLight,
        signalDrawCalls:ebikeRig.signalProbe().signalDrawCalls,
        drawCallStats:ebikeRig.drawCallStats(),
        modDrawCallDelta:ebikeRig.drawCallStats().modDrawCallDelta,
        visibleModMeshes:ebikeRig.drawCallStats().visibleModMeshes,
        seatWorld:ebikeRig.seatAnchor.getWorldPosition(new THREE.Vector3()).toArray(),
      }:null,
      bicycleRig:bicycleRig.root.visible?{
        wheelie:bicycleRig.wheeliePivot.rotation.x,
        lean:bicycleRig.leanPivot.rotation.z,
        crashRoll:bicycleRig.crashPivot.rotation.z,
        steer:bicycleRig.frontAssembly.rotation.y,
        frontWheelSpin:bicycleRig.frontWheel.rotation.x,
        rearWheelSpin:bicycleRig.rearWheel.rotation.x,
        seatWorld:bicycleRig.seatAnchor.getWorldPosition(new THREE.Vector3()).toArray(),
      }:null,
      carRig:carRig.root.visible?carRig.probe():null,
      carTelemetry:rides?.carTelemetry??null,
      carGearbox:rides?.car?carGearbox.snapshot(rides.carTelemetry?.gear??1,rides.speed,lastCarBraking):null,
      carRollaway:carRollaway?{active:carRollaway.sim.active,distance:+carRollaway.sim.distance.toFixed(3),plan:carRollaway.sim.plan,stopReason:carRollaway.sim.stopReason}:null,
      kickstand:{down:!!ebikeState?.kickstandDown,strict:kickstandStrict,tipping:Array.from(downedBikes).some(r=>!!r.tip),downedCount:downedBikes.size},
      boatLight:rides?.boatLightProbe()??null,
      twoWheelFlow:(crashSession&&knockdown.phase==='rising')||standUpSession?'standing_up':crashSession?'crashed':pickupSession?'picking_up':rides?.bike?'riding':'foot',
      downedCount:downedBikes.size,
      downedBikes:Array.from(downedBikes).map(r=>({kind:r.kind,x:r.x,z:r.z,roll:r.roll,dist:Math.hypot(r.x-pos.x,r.z-pos.z)})),
      camDist:rig.distance,camClipped:rig.clipped,camBlocked:rig.blocked,camCeiling:rig.ceilingClearance,camInHouse:sim.insideHouse(camera.position.x,camera.position.z,camera.position.y),
      outfit:outfitController.getSnapshot(),
      boat:rides?.boatProbe()??null}}
  const tianyuanShop=namedChild(scene,TIANYUAN_VOLUME_ID)
  let lastTianyuanSyncKey=''
  function syncSceneObstacleVolumes(){
    const tianyuanShopRef=tianyuanShop()
    if(!tianyuanShopRef){
      if(lastTianyuanSyncKey){lastTianyuanSyncKey='';sim.removeObstacleVolume(TIANYUAN_VOLUME_ID)}
      return
    }
    const level=typeof tianyuanShopRef.userData?.level==='number'?tianyuanShopRef.userData.level:1
    const extra=Array.isArray(tianyuanShopRef.userData?.colliders)?tianyuanShopRef.userData.colliders:undefined
    const p=tianyuanShopRef.position
    const key=`${tianyuanShopRef.id}|${p.x.toFixed(3)},${p.y.toFixed(3)},${p.z.toFixed(3)}|${tianyuanShopRef.rotation.y.toFixed(5)}|${level}|${extra?.length??0}`
    if(key===lastTianyuanSyncKey)return
    lastTianyuanSyncKey=key
    sim.syncObstacleVolume(buildTianyuanObstacleVolume([p.x,p.y,p.z],tianyuanShopRef.rotation.y,level,extra))
  }
  // Reverse LIFO reset: apply order below is locomotion.update() -> holdLayer.apply() -> smoking.tick() -> emote.tick() -> ticketHandover.tick() -> combat.tick().
  // A physics trap anywhere in the step must not escape into the animation loop: three would stop it for good (FRONTEND-Y).
  const physicsFrame=createPhysicsFrame(request=>sim.safeStep(request),()=>walkClockEpoch,()=>active&&!sim.locked&&!document.body.dataset.carpool)
  // 手动单步在主循环之外：以角色拥有者身份执行，和注册表里的 player 槽同权。
  function tick(dt:number,steps?:number,alpha=0){withOwner('player',()=>sim.guardTrap('walk:tick',()=>{
    for(const phase of tickWalk(dt,steps,alpha)){
      if(phase==='walk:tick'||phase==='vehicle:tick')sim.safeStep(phase)
    }
  },undefined))}
  /** 处理别的系统排给角色的命令（walk/commands.ts），每帧一次，在本帧控制之前。 */
  function applyPlayerCommands(){
    drainPlayerCommands(command=>{
      if(command.type==='knockdown')triggerKnockdownCommand(command.kind,command.dir,command.severity,command.opts)
    })
  }
  function triggerKnockdownCommand(kind:Parameters<typeof triggerKnockdown>[0],dir:Parameters<typeof triggerKnockdown>[1],severity?:number,opts?:Parameters<typeof triggerKnockdown>[3]){
    if(trafficDutyRef && !trafficDutyRef.canStartKnockdown())return knockdown.getSnapshot()
    const snap=guarded('walk:knockdown',()=>triggerKnockdown(kind,dir,severity,opts),knockdown.getSnapshot())
    syncKnockdownDomState(knockdown.isDown)
    return snap
  }
  function* tickWalk(dt:number,plannedSteps:number|undefined,alpha:number,presentCamera?:CameraPass):Generator<WalkPhase,void,boolean|undefined>{wheel.sync();if(!active){clearPlayerCommands();return}
    applyPlayerCommands()
    if(document.body.dataset.carpool)return // 搭车中：人物和镜头由 carpool 接管
    // IDOK-1076: the arrival film owns the camera; the player waits on the kerb, frozen, until it hands over.
    if(document.body.dataset.intro){vx=vz=velocity=0;resetWalkClock();return}
    if(sim.locked){vx=vz=velocity=0;resetWalkClock();return}
    const stuck=held||mpJoining()
    if(mpJoining()){external=null;jumpTimer=0}
    const piloting=document.body.dataset.drone==='rc'
    if(piloting)external=null
    combat.resetPose();ticketHandover.reset();emote.reset();smoking?.resetPose();holdLayer.reset();locomotion.reset();
    if(ticketHandover.active&&(rides?.boat||rides?.car||rides?.bike||knockdown.isDown||combat.f.down))ticketHandover.stop()
    if(emote.id&&(rides?.boat||rides?.car||rides?.bike)){emote.stop();emote.tick(.24,false)}
    const before=performance.now(),start=rides?.boat?.position??sim.body.translation();syncSceneObstacleVolumes();sim.sync(start.x,start.z,true);const footYNow=rides?.boat?start.y:start.y-cfg.height/2;rides?.nearby(start.x,start.z,footYNow);rides?.syncBoatLanterns(env.night,start.x,start.z);interactArbiter.sync(actionButton);syncGameTravelState();updateShopHintRings(start.x,start.z,footYNow)
    showFishingSlot(fishingOn&&!rides?.bike&&!rides?.boat&&!rides?.car&&(hotbarSlot()==='fishing'||nearestFishingShore(start.x,start.z).distance<=FISH_NEAR))
    fishMarks?.tick(start.x,start.z,dt,hotbarSlot()==='fishing',start.y)
    steles?.tick(start.x,start.z)
    spotSigns.tick(start.x,start.z)
    if(isDutyScopeActive()){
      if(cigarette.active||hotbarSlot()==='smoke'){
        cancelSmokeForDuty(cigarette.active,dt)
      }
    }else if(cigarette.active && (rides?.bike||rides?.boat||rides?.car)){
      cancelSmoke()
      smoking?.tick(dt,cigarette.view(),false)
      selectSlot('hand')
    }
    if(shopOverlay?.isOpen()){emitStamina(stamina.step(Math.min(.12,Math.max(0,dt)),{onFoot:false,wantsRun:false,moving:false,walking:false}));combat.hide();net?.tick(dt);smoking?.setFirstPerson(false);smokeMeter?.hide();if(presentCamera)presentCamera(updateShopShowcaseCamera);else updateShopShowcaseCamera();return}
    updateTrafficActorVelocities()
    // Test-ride 90s timer & 350m / quiet-zone boundary watchdog (with 1.5s gentle decel when >15 km/h)
    const activeTr=getGameState().garage.activeTestRide
    if(activeTr){
      const nowMs=Date.now()
      const distFromOrigin=Math.hypot(start.x-activeTr.origin[0],start.z-activeTr.origin[1])
      const inQuiet=Boolean(getQuietZoneAt(start.x,start.z))
      const isRidingTr=rides?.bikeOwnership==='test_ride'
      // Leaving is measured from the bike, not the shop: getting off (or 复位) down the road must not return it.
      const trBike=rides?.testRidePosition
      const distFromBike=trBike?Math.hypot(start.x-trBike.x,start.z-trBike.z):distFromOrigin
      const oob=distFromOrigin>activeTr.maxRadiusM||inQuiet
      if(oob){
        if(!testRideOobSince){
          testRideOobSince=nowMs
          if(!verify||stuntMode)window.dispatchEvent(new CustomEvent('walk:toast',{detail:{text:inQuiet?'前方为校园安静区，5 秒后将自动结束试驾':'超出 350m 试驾范围，请 5 秒内折返',ms:2200}}))
        }
      }else{
        testRideOobSince=0
      }
      const timedOut=nowMs>=activeTr.expiresAt
      const oobExpired=testRideOobSince>0&&nowMs-testRideOobSince>=5000
      if(!isRidingTr&&distFromBike>15&&rides?.bike===null){
        finishActiveTestRide('dismount_far')
      }else if(timedOut||oobExpired){
        const endReason:'timeout'|'out_of_bounds'=timedOut?'timeout':'out_of_bounds'
        if(isRidingTr&&Math.abs(rides?.speed??0)>15/3.6&&testRideBrakeTimer<1.5){
          testRideBrakeTimer+=Math.min(.12,dt)
          const limit=Math.max(0,(15/3.6)*(1-testRideBrakeTimer/1.5))
          rides?.capSpeed(Math.min(.12,dt),limit)
        }else{
          finishActiveTestRide(endReason)
        }
      }
    }
    if(rides?.freeBoat){
      releaseDynamicBike();input.syncRideHud(null,'boat')
      const read=stuck?still:input.read(dt), firstFrame=!wasBoat
      if(firstFrame){boatBoardFrom.copy(figure.position);boatBoardYaw=figure.rotation.y;boatBoardElapsed=0;boatLandElapsed=BOAT_LAND_DUR
        stopLocomotionActions();bankLean=strideLean=0
        if(wasCar||wasBike)applyFootController()
        wasBike=wasCar=false;if(traveller)traveller.rotation.set(0,0,0);ridePose.reset();driverPose.reset(active);input.clearRun()}
      const prevHeading=rides.heading
      if(!stuck&&input.vehicleControls.consumePulses().boatLightToggle){
        const lit=rides.toggleBoatLight(env.night)
        boatLightCached=lit;boatLightDirty=false;boatLightNightPrev=env.night>.12
        window.dispatchEvent(new CustomEvent('walk:boat-light',{detail:{lit,manual:true}}))
        if(!verify||stuntMode)window.dispatchEvent(new CustomEvent('walk:toast',{detail:{text:lit?'船灯已点亮':'船灯已关闭',ms:1400}}))
      }
      if(!stuck)rides.steerBoat(read.forward,read.right,Math.min(.12,dt))
      if(boatBoardElapsed<BOAT_BOARD_DUR)yaw+=shortestAngle(yaw,rides.heading)*(1-Math.exp(-12*Math.min(.12,Math.max(1/60,dt))))
      else yaw+=rides.heading-prevHeading
      rides.poseBoat(figure,read.forward,read.right,Math.min(.12,dt))
      const bpos=rides.freeBoat.position, bp=rides.boatProbe(), wy=bp?bp.y:bpos.y
      boatHudBox.probe=bp;boatHudBox.heading=rides.heading;boatHudBox.speed=bp?.speed??rides.speed;boatHudBox.freeKind=rides.freeKind;boatHudBox.isTourBoat=false;boatHudBox.lightOn=readBoatLightLit(firstFrame)
      input.syncBoatHud(boatHudBox)
      const boatBody={x:bpos.x,y:wy+cfg.height/2,z:bpos.z}
      sim.body.setTranslation(boatBody,true)
      sim.body.setNextKinematicTranslation(boatBody)
      sim.syncCachedBodyPose(boatBody)
      emitStamina(stamina.step(Math.min(.12,Math.max(0,dt)),{onFoot:false,wantsRun:false,moving:false,walking:false}))
      wasBoat=true;follow(dt,false,presentCamera);combat.hide();net?.tick(dt);return
    }
    if(rides?.boat){emitStamina(stamina.step(Math.min(.12,Math.max(0,dt)),{onFoot:false,wantsRun:false,moving:false,walking:false}));releaseDynamicBike();input.syncRideHud(null,'boat');input.vehicleControls.consumePulses();if(!stuck)rides.advance(Math.min(.25,dt));boatHudBox.probe=null;boatHudBox.heading=rides.heading;boatHudBox.speed=null;boatHudBox.freeKind=null;boatHudBox.isTourBoat=true;boatHudBox.lightOn=readBoatLightLit(!wasBoat);input.syncBoatHud(boatHudBox);if(!wasBoat){if(wasCar||wasBike){applyFootController();wasCar=wasBike=false;driverPose.reset(active)}yaw=rides.heading+.95;sit()}wasBoat=!!rides.boat;follow(dt,false,presentCamera);combat.hide();net?.tick(dt);return}
    if(wasBoat){wasBoat=false;clearAvatarPose(figure);restoreFootLocomotion(avatar.clips.idle)}
    if((rides?.car||rides?.bike)&&!vehicleCollisionReady(start.x,start.y,start.z)){
      rides.stop();vx=vz=0;resetWalkClock();bikeObstacle='streaming'
      net?.tick(dt);return // 等碰撞数据时也要继续联机：否则上车状态发不出去，旁人看到的是定住的人（IDOK-839）
    }
    // 拿着鱼竿也能走动（需求方：不要把人固定在原地）；抛出去后走开会自动收线
    const fishingOnFoot=false
    const read=input.read(dt),keys=stuck||piloting||fishingOnFoot?still:read
    const rideCtrl=stuck||piloting?ZERO_RIDE_INPUT:input.readRideControls()
    const kdSnap=knockdown.step(Math.min(.12,Math.max(0,dt)))
    if(!kdSnap.isDown&&crashSession){
      beginStandUpFromCrash(false)
    }
    if(!kdSnap.isDown)endLaunch()
    syncKnockdownDomState(kdSnap.isDown)
    if(rideCtrl.recover&&kdSnap.isDown)knockdown.recordRecoverMash()
    if(kdSnap.isDown||wasCar||rides?.boat||stuck||piloting||combat.f.down)resetAirTracker()
    const busyFootAnim=!!(standUpSession||pickupSession||kdSnap.isDown)
    wish.set(keys.right*Math.cos(yaw)-keys.forward*Math.sin(yaw),-keys.forward*Math.cos(yaw)-keys.right*Math.sin(yaw))
    if(external)wish.set(external.x,external.z)
    if(busyFootAnim||fishingOnFoot)wish.set(0,0)
    const rawLen=wish.length(), inputMag=busyFootAnim?0:Math.min(1,rawLen)
    if(rawLen>1e-5)wish.divideScalar(rawLen);else wish.set(0,0)
    const wantsRun=Boolean(external?external.run:keys.run)
    const combatStaggered=combat.f.phase(performance.now(),false)==='stagger'
    const footRunPlan=stamina.resolveRunSpeed(wantsRun)
    crouching=!rides?.car&&!rides?.bike&&!rides?.boat&&!busyFootAnim&&grounded&&!!keys.crouch&&!footRunPlan.running
    const maxSpeed=combat.f.down?Math.min(combatConfig.crawlSpeed,cfg.walk*.30)
      :combatStaggered?cfg.walk*.55
      :crouching?cfg.crouch
      :footRunPlan.running?footRunPlan.speedMs
      :cfg.walk
    const step=fixedStep;let traveled=0,simSteps=0;lastHits=[];blockedWater=false
    let bikeSpeed=(rides?.car||rides?.bike)?rides.speed:0
    if((wasCar&&!rides?.car)||(wasBike&&!rides?.bike)){
      applyFootController()
      if(wasCar&&!rides?.car){carAudio.stop();if(!carRollaway)releaseDynamicCar();syncCarDomDataset();figure.visible=active}
      if(wasBike&&!rides?.bike){releaseDynamicBike();input.syncRideHud(null,rides?.car?'car':null)}
    }
    if(rides?.car&&!wasCar){
      const resumedFromRollaway=!!(carRollaway&&carRollaway.mesh===rides.car)
      if(carRollaway){
        settleCarRollaway(resumedFromRollaway?'remount':'stop')
      }
      const cx=rides.car.position.x,cz=rides.car.position.z,cur=sim.body.translation()
      sim.sync(cx,cz,true)
      const sup=carTreadAt(cx,cz,rides.car.position.y)
      const cy=sup?sup.y:rides.car.position.y
      driverPose.startMount({x:cur.x,y:cur.y-cfg.height/2,z:cur.z},figure.rotation.y)
      sim.controller.enableAutostep(carConfig.curbStep,.12,false)
      sim.controller.setMaxSlopeClimbAngle(carConfig.maxSlope)
      sim.controller.setMinSlopeSlideAngle(carConfig.maxSlope)
      const dest={x:cx,y:cy+cfg.height/2+.055,z:cz}
      sim.body.setTranslation(dest,true);sim.body.setNextKinematicTranslation(dest);sim.safeStep('car:mount')
      safe.set(dest.x,dest.y,dest.z);resetMotion();input.clearRun()
      stopLocomotionActions();bikeObstacle='';bikeSpeed=0
      mountedStaticCar=rides.car;mountedStaticCar.visible=false
      carRig.setPaint((mountedStaticCar.userData.paint as number|undefined)??0)
      carRig.root.visible=true;prevCarSpeed=0;prevCarObstacle='';lastCarBraking=false;carShake=0;carSpeedArm=0;carEngageKick=0
      const useCarGta=carGtaOverride??defaultCarGta
      rides.setCarGtaPhysics(useCarGta)
      rides.setCarMode(useCarGta?'street':'cruise')
      carGearbox.resetForMount(resumedFromRollaway?carPersistedGearbox.get(rides.car):undefined)
      syncCarDomDataset()
      if(carGearbox.strict&&carGearbox.ignitionState==='cranking'){
        ebikeAudio.playCarCrank()
      }else if(carGearbox.strict&&!resumedFromRollaway&&(!verify||stuntMode)){
        window.dispatchEvent(new CustomEvent('walk:toast',{detail:{text:'已上车（P 挡熄火）· 按 K 点火，按 E 挂 D 挡',ms:2200}}))
      }
      carHeadlightManual=false
      carHeadlight=env.night>=.45?'low':'off'
    }
    if(rides?.bike&&!wasBike){
      const bx=rides.bike.position.x,bz=rides.bike.position.z,cur=sim.body.translation()
      sim.sync(bx,bz,true)
      const sup=supportAt(bx,bz,rides.bike.position.y)
      const by=sup?sup.y:rides.bike.position.y
      ridePose.startMount({x:cur.x,y:cur.y-cfg.height/2,z:cur.z},figure.rotation.y)
      ebikeMountStartPos.set(cur.x,cur.y-cfg.height/2,cur.z)
      ebikeMountStartYaw=figure.rotation.y
      ebikeMountElapsed=0
      for(const name of RIDER_JOINT_NAMES){
        const r=riderJoints[name]?.rotation
        ebikeMountStartRot.set(name,r?[r.x,r.y,r.z]:[0,0,0])
      }
      mountedStaticBike=rides.bike
      mountedStaticBike.visible=false
      const paint=(mountedStaticBike.userData.paint as number|undefined)??0
      const rKind=rides.rideKind==='bicycle'?'bicycle':'bike'
      rides.setEbikeEnvironmentHour(env.hour, env.night)
      const initTel=rides.ebikeTelemetry
      twoWheelOp=resolveTwoWheelTransition(twoWheelOp,{type:'mount',kind:rKind,verifyMode:verify,nightLevel:env.night,parkStart:initTel?.parkLocked}).state
      if(initTel){
        twoWheelOp={...twoWheelOp,parkLocked:initTel.parkLocked,kickstandDown:initTel.kickstandDown,headlight:initTel.headlight,hazard:initTel.hazard}
        prevAudioPark=initTel.parkLocked
        prevAudioGear=initTel.gear
        prevAudioLight=initTel.headlight
        prevAudioBlink=initTel.blinkOn
        prevAudioHorn=initTel.hornActive
      }
      ebikeAudio.playPowerOn(rKind)
      if(rides.rideKind==='bike'){
        const {vType,visualMods}=resetEbikeForMount(rides,rides.bike)
        bicycleRig.root.visible=false
        ebikeRig.root.visible=true
        ebikeRig.setVehicleType(vType,paint)
        ebikeRig.applyMods(visualMods??ebikeFx.customMods??ebikeFx.modPreset,paint)
      }else{
        ebikeRig.root.visible=false
        bicycleRig.root.visible=true
        bicycleRig.setPaint(paint)
      }
      crashSession=null;prevTwoWheelSpeed=0
      bicyclePedalPhase=0;bicycleFootWeight=1
      rides.setAutoCrash(autoCrashOverride??(!verify||stuntMode))
      sim.controller.enableAutostep(bikeConfig.step,cfg.stepWidth,false)
      sim.controller.setMaxSlopeClimbAngle(bikeConfig.maxSlope)
      sim.controller.setMinSlopeSlideAngle(bikeConfig.maxSlope)
      const dest={x:bx,y:by+cfg.height/2+.055,z:bz}
      sim.body.setTranslation(dest,true);sim.body.setNextKinematicTranslation(dest);sim.safeStep('bike:mount')
      safe.set(dest.x,dest.y,dest.z);resetMotion();input.clearRun()
      stopLocomotionActions();bikeObstacle='';bikeSpeed=0
    }
    wasCar=!!rides?.car
    wasBike=!!rides?.bike
    if(wasBike&&rides?.bike&&!crashSession){
      rides.setEbikeEnvironmentHour(env.hour, env.night)
      const isSharedBikeNow=rides.rideKind==='bike'&&rides.isShared
      const spawnKeyNow=rides.bikeSpawnKey??''
      const soloSvc=soloServices()
      const slipAllowed=
        isSharedBikeNow
        &&getPlayMode()==='solo'
        &&grounded
        &&!getQuietZoneAt(start.x,start.z)
        &&trafficDutyRef?.getSnapshot().phase!=='active'
        &&document.body.dataset.photo!=='on'
        &&document.body.dataset.drone!=='rc'
        &&Boolean(spawnKeyNow&&soloSvc?.commerce.canCreditSharedEbikeCompensation(spawnKeyNow).allowed)
      rides.setSharedSlipEnabled(slipAllowed)
      // Consume one-shot pulse inputs ONCE per rendered frame (never inside multi-substep physics loop).
      if(rideCtrl.parkToggle)rides.toggleEbikePark()
      if(rideCtrl.kickstandToggle)rides.toggleEbikeKickstand()
      if(rideCtrl.headlightCycle){
        const beforeHl=rides.ebikeTelemetry?.headlight??'off'
        const rKindNow=rides.rideKind==='bicycle'?'bicycle':'bike'
        const vTypeNow=rides.vehicleType??'normal'
        const nextHl=rides.cycleEbikeHeadlight()
        if(nextHl!==beforeHl&&!isSharedHeadlightSwitchLocked(rKindNow,vTypeNow)&&(!verify||stuntMode)){
          const hlText=nextHl==='high'?'远光灯已开启':nextHl==='low'?'近光灯已开启':'车灯已关闭'
          window.dispatchEvent(new CustomEvent('walk:toast',{detail:{text:hlText,ms:1600}}))
        }
      }
      if(rideCtrl.turnLeftToggle)rides.toggleEbikeTurnSignal('left')
      if(rideCtrl.turnRightToggle)rides.toggleEbikeTurnSignal('right')
      if(rideCtrl.hazardToggle)rides.toggleEbikeHazard()
      if(rideCtrl.hornPulse)rides.pulseEbikeHorn()
      if(rideCtrl.cruiseToggle)rides.toggleEbikeCruise()
      if(rideCtrl.gearSelect!==null)rides.setEbikeGear(rideCtrl.gearSelect)
      else if(rideCtrl.gearDelta!==0)rides.shiftEbikeGear(rideCtrl.gearDelta)
    }else if(wasCar&&rides?.car){
      handleCarGearboxEvent(carGearbox.tick(Math.min(.12,Math.max(0,dt))))
      if(!carHeadlightManual){
        carHeadlight=env.night>=.45?'low':'off'
      }
      if(rideCtrl.headlightCycle){
        carHeadlight=nextHeadlightMode(carHeadlight)
        carHeadlightManual=true
        if(!verify||stuntMode){
          const hlText=carHeadlight==='high'?'轿车远光灯已开启':carHeadlight==='low'?'轿车近光灯已开启':'轿车大灯已关闭'
          window.dispatchEvent(new CustomEvent('walk:toast',{detail:{text:hlText,ms:1600}}))
        }
      }
      if(carGearbox.strict&&rideCtrl.ignitionToggle){
        handleCarGearboxResult(carGearbox.ignition(undefined,rides.speed))
      }
      if(carGearbox.strict&&rideCtrl.carGearSelect){
        handleCarGearboxResult(carGearbox.shift(rideCtrl.carGearSelect,{speedMs:rides.speed,brake:lastCarBraking}))
      }
      if(rideCtrl.gearSelect!==null)rides.setCarModeByIndex(rideCtrl.gearSelect)
      else if(rideCtrl.gearDelta!==0){
        if(carGearbox.strict){
          handleCarGearboxResult(carGearbox.lever(rideCtrl.gearDelta>0?'down':'up',{speedMs:rides.speed,brake:lastCarBraking}))
        }else{
          rides.shiftCarMode(rideCtrl.gearDelta)
        }
      }
    }
    const aboardGround=wasCar||wasBike
    if(keys.jump&&!combat.f.down&&!combat.f.helping&&!aboardGround&&!busyFootAnim)jumpTimer=cfg.jumpBuffer
    const preLoopBody=sim.body.translation()
    poseInterp.syncBeforeSubsteps(preLoopBody.x,preLoopBody.y,preLoopBody.z,aboardGround?rides?.heading:undefined)
    if(piloting){resetWalkClock();plannedSteps=0}
    else if(plannedSteps===undefined){manualClock.reset(poseAlpha);manualClock.advance(dt);plannedSteps=manualClock.steps;poseAlpha=manualClock.alpha}
    else poseAlpha=alpha
    const batchEpoch=walkClockEpoch
    substeps: for(let substep=0;substep<plannedSteps&&batchEpoch===walkClockEpoch;substep++){
      yield 'control'
      if(batchEpoch!==walkClockEpoch)break
      steps++;simSteps++;elapsed+=step
      const stepBeginBody=sim.body.translation()
      poseInterp.beginSubstep(stepBeginBody.x,stepBeginBody.y,stepBeginBody.z,aboardGround?rides?.heading:undefined)
      if(grounded)coyoteTimer=cfg.coyote;else coyoteTimer=Math.max(0,coyoteTimer-step)
      if(!aboardGround&&!busyFootAnim&&!launch&&jumpTimer>0&&coyoteTimer>0){
        velocity=Math.sqrt(-2*cfg.gravity*cfg.jump)
        grounded=false;coyoteTimer=0;jumpTimer=0;crouching=false;jumpStage='start';jumpStageTimer=0;setSnap(false)
      }else jumpTimer=Math.max(0,jumpTimer-step)
      if(velocity<=0&&!launch?.air)setSnap(true)

      if(wasCar&&rides?.car){
        const previous=rides.heading
        driverPose.advanceMount(step)
        const pedalRes=carGearbox.pedals(keys.forward,rides.speed,step)
        if(pedalRes.hint)handleCarGearboxEvent(pedalRes.hint)
        if(carGearbox.strict&&carGearbox.selector==='P'){
          rides.stop()
        }
        bikeSpeed=rides.steerCar(pedalRes.forward,keys.right,step,driverPose.mounted,{handbrake:rideCtrl.wheelie||pedalRes.holdBrake})
        wish.set(-Math.sin(rides.heading),-Math.cos(rides.heading))
        vx=rides.carVelX;vz=rides.carVelZ
        const carTel=rides.carTelemetry
        if(driverPose.mounted){
          if(carTel?.gtaPhysics){
            const planar=Math.hypot(vx,vz)
            const dHeading=shortestAngle(previous,rides.heading)
            // GTA chase camera: trails drifting tail slightly, then smoothly swings back behind velocity vector.
            yaw+=dHeading*(1-Math.min(.55,rides.carDrift*.68))
            if(planar>3.5){
              const travelHeading=Math.atan2(-vx,-vz)
              const goalYaw=rides.speed>=0
                ?rides.heading+shortestAngle(rides.heading,travelHeading)*(rides.carDrift>.12?.55:.20)
                :rides.heading
              yaw+=shortestAngle(yaw,goalYaw)*(1-Math.exp(-(rides.carDrift>.15?4.6:2.6)*step))
            }
          }else{
            yaw+=rides.heading-previous
          }
        }else{
          yaw+=shortestAngle(yaw,rides.heading)*(1-Math.exp(-10*step))
        }
      }else if(wasBike&&rides?.bike){
        const previous=rides.heading
        ridePose.advanceMount(step)
        // Only lock steering input while actively crashed; ride.ts natively handles P-gear/kickstand interlock and brake-hold unlock!
        const crashLocked=!!crashSession||knockdown.isDown||(rides.rideKind==='bike'&&ebikeFx.crashPhase!=='none')
        if(crashLocked)rides.stop()
        const stepCtrl=!crashLocked&&(rides.rideKind==='bike'||rides.rideKind==='bicycle')
          ?{wheelie:rideCtrl.wheelie?1:0,tuck:rideCtrl.tuck,horn:rideCtrl.horn}
          :undefined
        bikeSpeed=rides.steer(crashLocked?0:keys.forward,crashLocked?0:keys.right,step,ridePose.mounted&&!crashLocked,stepCtrl)
        wish.set(-Math.sin(rides.heading),-Math.cos(rides.heading))
        if(ridePose.mounted&&!crashLocked)yaw+=rides.heading-previous
        else if(!crashLocked)yaw+=shortestAngle(yaw,rides.heading)*(1-Math.exp(-10*step))
        vx=wish.x*bikeSpeed;vz=wish.y*bikeSpeed
      }else if(!aboardGround){
        if(launch){
          if(stepLaunch(launch,step,grounded)){
            if(!sim.locked)applyFootController()
            ebikeAudio.playCrashImpact(2+Math.hypot(launch.vx,launch.vz)*.4)
          }
          vx=launch.vx;vz=launch.vz
        }
        else if(kdSnap.isDown){vx=kdSnap.knockbackVel.x;vz=kdSnap.knockbackVel.z}
        else if(busyFootAnim){vx=vz=0}
        else{
        const tgtSpd=maxSpeed*inputMag
        if(!grounded){
          const targetVx=wish.x*tgtSpd, targetVz=wish.y*tgtSpd
          const dvx=targetVx-vx, dvz=targetVz-vz, diff=Math.hypot(dvx,dvz)
          if(diff>1e-5){
            const maxDelta=(inputMag>1e-3?cfg.airAccel:2.5)*step
            if(diff<=maxDelta){vx=targetVx;vz=targetVz}else{vx+=dvx/diff*maxDelta;vz+=dvz/diff*maxDelta}
          }
        }else if(inputMag<=1e-3){
          const curSpd=Math.hypot(vx,vz), drop=cfg.decel*step
          if(curSpd<=drop||curSpd<.08){vx=vz=0}else{const scale=(curSpd-drop)/curSpd;vx*=scale;vz*=scale}
        }else{
          let along=vx*wish.x+vz*wish.y
          let latX=vx-along*wish.x, latZ=vz-along*wish.y
          const latLen=Math.hypot(latX,latZ), latDrop=cfg.grip*step
          if(latLen<=latDrop){latX=latZ=0}else{const scale=(latLen-latDrop)/latLen;latX*=scale;latZ*=scale}
          if(along<0){
            along=Math.min(tgtSpd,along+cfg.decel*cfg.pivotBoost*step)
          }else if(along<tgtSpd){
            along=Math.min(tgtSpd,along+cfg.accel*step)
          }else if(along>tgtSpd){
            const dropRate=(!crouching&&!combat.f.down&&!combatStaggered&&along>cfg.walk*1.1)?14:cfg.decel
            along=Math.max(tgtSpd,along-dropRate*step)
          }
          vx=wish.x*along+latX; vz=wish.y*along+latZ
        }
        }
      }

      const pos=sim.body.translation()
      const preStepFootY=pos.y-cfg.height/2, wasGroundedStep=grounded
      const canTrackAir=!wasCar&&!rides?.boat&&!stuck&&!piloting&&!combat.f.down&&!kdSnap.isDown&&!launch&&!crashSession&&!standUpSession&&!pickupSession
      velocity+=(velocity>0?cfg.gravity:cfg.fallGravity)*step
      const stepDx=(wasCar?vx:aboardGround?wish.x*bikeSpeed:vx)*step, stepDz=(wasCar?vz:aboardGround?wish.y*bikeSpeed:vz)*step
      const foot=pos.y-cfg.height/2
      const inOpenWell=openWellAt(pos.x,pos.z,foot)
      const surfLm=!wasCar&&!inOpenWell&&sim.surface(pos.x,pos.z,'landmark',foot+.25,.7)
      const flushRoad=!wasCar&&!surfLm&&sim.surface(pos.x,pos.z,'road',foot+.25,.45)
      const overheadRoad=!wasCar&&!surfLm&&!flushRoad&&sim.surface(pos.x,pos.z,'road',foot+2.2,1.4)
      const onLandmark=!wasCar&&!inOpenWell&&(!!surfLm||(wasLandmarkHit&&(!flushRoad||Math.abs(flushRoad.y-foot)>.28))||(!!overheadRoad&&overheadRoad.y>foot+.8))
      const filterRoad=onLandmark?(coll:import('@dimforge/rapier3d-compat').Collider)=>sim.kinds.get(coll.handle)!=='road':undefined
      const horzDist=Math.hypot(stepDx,stepDz)
      const spatialSubs=aboardGround&&horzDist>.14?Math.min(6,Math.ceil(horzDist/.14)):1
      const inspectBikeCollisions=(dirX:number,dirZ:number,footY:number):{hit:''|'collision'|'building',minDot:number}=>{
        let hit:''|'collision'|'building'='', minDot=1
        for(let at=0;at<sim.controller.numComputedCollisions();at++){
          const contact=sim.controller.computedCollision(at)
          if(!contact||contact.normal1.y>=Math.cos(bikeConfig.maxSlope))continue
          const dot=contact.normal1.x*dirX+contact.normal1.z*dirZ
          if(dot>=-.2)continue
          const kind=contact.collider?sim.kinds.get(contact.collider.handle):undefined
          if(kind==='sidewalk'||kind==='road')continue
          if((kind==='deck'||kind==='deckThin'||kind==='ground'||kind==='landmark')&&contact.witness1.y<=footY+bikeConfig.step+.05)continue
          if(dot<minDot)minDot=dot
          if(kind==='building')hit='building'
          else if(!hit)hit='collision'
        }
        return {hit,minDot}
      }
      const classifyBikeCollision=(dirX:number,dirZ:number,footY:number):''|'collision'|'building'=>inspectBikeCollisions(dirX,dirZ,footY).hit
      let move={x:0,y:0,z:0}
      let next={x:pos.x,y:pos.y,z:pos.z}
      let substepHit:''|'collision'|'building'=''
      let substepBlocked=false
      if(spatialSubs===1){
        sim.controller.computeColliderMovement(sim.capsule,{x:stepDx,y:velocity*step,z:stepDz},undefined,undefined,filterRoad)
        move=sim.controller.computedMovement()
        next={x:pos.x+move.x,y:pos.y+move.y,z:pos.z+move.z}
        if(rides?.bike&&Math.abs(bikeSpeed)>1e-4){
          const bikeSign=bikeSpeed>=0?1:-1,dirX=wish.x*bikeSign,dirZ=wish.y*bikeSign
          const subDist=Math.hypot(stepDx,stepDz),subFwd=move.x*dirX+move.z*dirZ
          const col=inspectBikeCollisions(dirX,dirZ,next.y-cfg.height/2)
          if(col.hit&&(col.minDot<=-.45||subFwd<subDist*.65)){substepHit=col.hit;substepBlocked=true}
          const rayHit=sim.bikePathBlocked(pos.x,pos.z,next.x,next.z,Math.max(foot,next.y-cfg.height/2)+.45,bikeConfig.maxSlope)
          if(rayHit){
            if(rayHit==='building'||!substepHit)substepHit=rayHit
            substepBlocked=true
            next={x:pos.x,y:pos.y,z:pos.z};move={x:0,y:0,z:0}
          }
        }
      }else{
        const subDx=stepDx/spatialSubs, subDy=(velocity*step)/spatialSubs, subDz=stepDz/spatialSubs
        const bikeSign=bikeSpeed>=0?1:-1
        const dirX=wish.x*bikeSign,dirZ=wish.y*bikeSign
        const subDist=Math.hypot(subDx,subDz)
        for(let sub=0;sub<spatialSubs;sub++){
          const cur=sim.body.translation()
          sim.controller.computeColliderMovement(sim.capsule,{x:subDx,y:subDy,z:subDz},undefined,undefined,filterRoad)
          const subMove=sim.controller.computedMovement()
          const cand={x:cur.x+subMove.x,y:cur.y+subMove.y,z:cur.z+subMove.z}
          const candFoot=cand.y-cfg.height/2
          const subFwd=subMove.x*dirX+subMove.z*dirZ
          if(rides?.bike&&sim.controller.numComputedCollisions()>0){
            const col=inspectBikeCollisions(dirX,dirZ,candFoot)
            if(col.hit==='building'||(!substepHit&&col.hit))substepHit=col.hit
            if(col.hit&&(col.minDot<=-.45||subFwd<subDist*.65||Math.hypot(subMove.x,subMove.z)<subDist*.55)){
              substepBlocked=true
              next={x:cur.x,y:cur.y,z:cur.z}
              move={x:next.x-pos.x,y:next.y-pos.y,z:next.z-pos.z}
              break
            }
          }
          const rayHit=rides?.bike
            ?sim.bikePathBlocked(cur.x,cur.z,cand.x,cand.z,Math.max(cur.y-cfg.height/2,candFoot)+.45,bikeConfig.maxSlope)
            :(sim.pathBlocked(cur.x,cur.z,cand.x,cand.z,Math.max(cur.y-cfg.height/2,candFoot)+.45)?'collision':'')
          const houseBlocked=sim.insideHouse(cand.x,cand.z,cand.y)
          if(rayHit||houseBlocked){
            if(houseBlocked)substepHit='building'
            else if(rayHit==='building'||!substepHit)substepHit=rayHit
            substepBlocked=true
            next={x:cur.x,y:cur.y,z:cur.z}
            move={x:next.x-pos.x,y:next.y-pos.y,z:next.z-pos.z}
            break
          }
          next=cand
          move={x:next.x-pos.x,y:next.y-pos.y,z:next.z-pos.z}
          if(sub<spatialSubs-1){
            sim.body.setTranslation(next,true)
            sim.body.setNextKinematicTranslation(next)
            if((yield 'vehicle:tick')===false)break substeps
          }
          if(sim.controller.numComputedCollisions()>0&&Math.hypot(subMove.x,subMove.z)<subDist*.55){substepBlocked=true;break}
        }
      }
      if(aboardGround&&sim.insideHouse(next.x,next.z,next.y)){
        if(rides?.bike){
          substepHit='building';substepBlocked=true
          next={x:pos.x,y:pos.y,z:pos.z};move={x:0,y:0,z:0};vx=vz=0
        }else{
          next={x:pos.x,y:pos.y,z:pos.z};vx=vz=0;rides?.stop();bikeSpeed=0;bikeObstacle='building'
        }
      }
      if(bridge&&!stream.landmarks.has(bridge)){
        const distance=bridgeDistance(pos.x,pos.z)
        if(distance<cfg.collisionRadius){
          stream.updateLandmarks?.(bridgeEye.set(pos.x,pos.y,pos.z),bridge)
          const ahead=bridgeDistance(next.x,next.z)
          if(ahead<=0&&ahead<distance){next.x=pos.x;next.z=pos.z}
        }
      }
      if(combat.f.down){
        const floor=sim.groundSurface(next.x,next.z,pos.y-cfg.height/2)
        if(!floor||floor.slope>cfg.slope||Math.abs(floor.y-(pos.y-cfg.height/2))>.16){
          next.x=pos.x;next.z=pos.z;vx=vz=0
        }
      }
      const preLandVy=velocity
      const nowGrounded=sim.controller.computedGrounded()
      if(velocity<=0){
        if(nowGrounded){grounded=true;velocity=0}
        else if(move.y>velocity*step*.25&&Math.abs(move.y)<.005){
          const ledge=sim.groundSurface(next.x,next.z,next.y-cfg.height/2)
          if(ledge&&(next.y-cfg.height/2)-ledge.y<=.14){grounded=true;velocity=0}
          else{grounded=false;velocity=Math.max(velocity,-2)}
        }else grounded=false
      }else if(move.y<velocity*step*.25)velocity=0
      let touchedLandmark=false
      for(let at=0;at<sim.controller.numComputedCollisions();at++){const coll=sim.controller.computedCollision(at)?.collider;if(coll){const k=sim.kinds.get(coll.handle);if(k==='landmark')touchedLandmark=true;if(verify)lastHits.push(k==='deckThin'?'deck':k??'')}}
      wasLandmarkHit=touchedLandmark
      const nextTile=sim.tileAt(next.x,next.z)
      if(nextTile&&!stream.loaded.has(nextTile)){next.x=pos.x;next.z=pos.z;vx=vz=0;rides?.stop();bikeSpeed=0}
      const nextFoot=next.y-cfg.height/2
      const boreFloor=tunnelFloor(manifest.tunnels,next.x,next.z,nextFoot)
      const wellFloor=underpassFloor(manifest.groundCutouts,manifest.shizijieUnderpass,next.x,next.z,nextFoot)
      const inBore=boreFloor!==undefined||wellFloor!==undefined
      // The shared bridge landing clips its duplicate road collider. The
      // deck under the player's feet also supports travel across this seam.
      let ground=(inBore?sim.surface(next.x,next.z,'road',next.y+1,6.5):sim.surface(next.x,next.z,'ground'))
        ?? sim.surface(next.x,next.z,'deck',nextFoot+.45,1.25)
      // A vertical ray can miss both adjoining road triangles on their seam.
      // Require real road support on opposite sides, at the baked bore elevation.
      if(!ground&&boreFloor!==undefined&&Math.abs(nextFoot-boreFloor)<.18){
        for(const [dx,dz] of [[.02,0],[0,.02]]){
          const left=sim.surface(next.x-dx,next.z-dz,'road',next.y+1,5)
          const right=sim.surface(next.x+dx,next.z+dz,'road',next.y+1,5)
          if(left&&right&&Math.max(Math.abs(left.y-boreFloor),Math.abs(right.y-boreFloor))<=.05){
            ground=left
            break
          }
        }
      }
      if(!ground&&wellFloor!==undefined&&nextFoot>=wellFloor-.8&&nextFoot<=wellFloor+2.5){
        for(const [dx,dz] of [[.06,0],[0,.06],[-.06,0],[0,-.06],[.16,0],[0,.16],[-.16,0],[0,-.16]]){
          const hit=sim.surface(next.x+dx,next.z+dz,'road',next.y+1,6.5)
          if(hit&&hit.y>=wellFloor-1.2&&hit.y<=wellFloor+1.2){ground=hit;break}
        }
        if(!ground){
          const lm=sim.surface(next.x,next.z,'landmark',next.y+1,6.5)
          if(lm&&lm.y>=wellFloor-1.2)ground=lm
        }
      }
      if((!ground||nextFoot<ground.y-3)&&rides?.car){
        const priorFloor=tunnelFloor(manifest.tunnels,pos.x,pos.z,pos.y-cfg.height/2)
        const target=boreFloor??priorFloor
        if(target!==undefined&&Math.abs(nextFoot-target)<.2){
          for(const [east,south] of [[0,0],[.08,0],[0,.08],[.12,0],[0,.12]]){
            const support=sim.surface(next.x+east,next.z+south,'road',nextFoot+.5,1)
            const opposite=sim.surface(next.x-east,next.z-south,'road',nextFoot+.5,1)
            if(support&&opposite&&Math.max(Math.abs(support.y-target),Math.abs(opposite.y-target))<.08){ground=support;break}
          }
        }
      }
      if(!ground||nextFoot<ground.y-3){
        if(verify)console.warn('walk:unsupported',JSON.stringify({x:next.x,z:next.z,foot:nextFoot,boreFloor,ground:ground?.y,hits:lastHits}))
        if(place(safe.x,safe.z,'rescue'))resets++
        break
      }
      if(sim.wet(next.x,next.z)){
        const foot=next.y-cfg.height/2,deck=sim.surface(next.x,next.z,'deck')
        if(!deck||foot<deck.y-.35){
          // A raised carriageway can cross a wet terrain cell without a
          // separate bridge deck. Require solid support above the waterline.
          // Reach 3.6 m down from foot+0.6 (to foot-3.0 m) so jumping (+1.2 m)
          // and vaulting bridge railings (+1.08 m + jump) keep landmark bridge
          // support while staying strictly below overhead spans from underneath.
          const tread=sim.surface(next.x,next.z,'landmark',foot+.6,3.6)
            ?? sim.groundSurface(next.x,next.z,foot)
          const tile=sim.tileAt(next.x,next.z),water=tile&&stream.loaded.get(tile)?.water
          const level=tile&&water?water[Math.round((next.z-tile.z)/4)*65+Math.round((next.x-tile.x)/4)]/10:Infinity
          if(!tread||tread.y<level){next.x=pos.x;next.z=pos.z;vx=vz=0;blockedWater=true;if(!rides?.bike||!substepHit){rides?.stop();bikeSpeed=0}}
        }
      }
      if(canTrackAir&&!blockedWater){
        const curFootY=next.y-cfg.height/2
        if(!grounded){
          if(!airTracked){
            airTracked=true
            airLaunchFootY=preStepFootY
            airPeakFootY=Math.max(preStepFootY,curFootY)
            airMinVy=Math.min(0,preLandVy)
          }else{
            airPeakFootY=Math.max(airPeakFootY,curFootY)
            airMinVy=Math.min(airMinVy,preLandVy)
          }
        }else if(airTracked||(!wasGroundedStep&&airMinVy<=-HIGH_FALL_THRESHOLDS.minLandingSpeedMs)){
          const peak=airTracked?airPeakFootY:Math.max(preStepFootY,curFootY)
          const launch=airTracked?airLaunchFootY:preStepFootY
          const landSpd=Math.max(-preLandVy,-airMinVy)
          const hf=evaluateHighFallImpact({
            peakDropM:peak-curFootY,
            netDropM:launch-curFootY,
            landingSpeedMs:landSpd,
            horizontalVx:vx,
            horizontalVz:vz,
            yaw:figure.rotation.y,
          })
          resetAirTracker(curFootY)
          if(hf&&(!trafficDutyRef||trafficDutyRef.canStartKnockdown())){
            if(wasBike&&rides?.bike&&!crashSession){
              const side: -1|1=rides.lean>=0?1:-1
              triggerTwoWheelCrash('impact',side,{kind:'high_fall',reason:'high_fall',severity:hf.severity,dir:hf.dir,speedMs:hf.impactSpeed+hf.verticalSpeed*.35})
            }else if(!aboardGround&&!knockdown.isDown){
              emote.stop();cancelSmoke();jumpTimer=0;crouching=false
              knockdown.triggerKnockdown('high_fall',hf.dir,hf.severity,{
                yaw:figure.rotation.y,
                fallHeight:hf.fallHeight,
                verticalSpeed:hf.verticalSpeed,
                impactSpeed:hf.impactSpeed,
                fromRide:false,
              })
              syncKnockdownDomState(true)
            }
          }
        }else{
          airLaunchFootY=curFootY;airPeakFootY=curFootY;airMinVy=0
        }
      }
      if(rides?.car){
        const res=rides.resolveCarMove({
          pos,next,move,heading:rides.heading,speed:bikeSpeed,step,
          insideHouse:sim.insideHouse,
          carBlockedAt:(x,footY,z,hdg,sgn)=>sim.carOverlap(x,footY,z,hdg,sgn),
          collisionKind:(dirX,dirZ)=>{
            let hit:''|'collision'|'building'=''
            const footY=next.y-cfg.height/2
            for(let at=0;at<sim.controller.numComputedCollisions();at++){
              const contact=sim.controller.computedCollision(at)
              if(!contact||contact.normal1.y>=Math.cos(carConfig.maxSlope))continue
              if(contact.normal1.x*dirX+contact.normal1.z*dirZ>=-.2)continue
              const kind=contact.collider?sim.kinds.get(contact.collider.handle):undefined
              if((kind==='deck'||kind==='deckThin'||kind==='ground'||kind==='sidewalk'||kind==='road')&&contact.witness1.y<=footY+carConfig.curbStep+.05)continue
              if(kind==='building')return 'building'
              hit='collision'
            }
            return hit
          },
          stopCar:()=>rides!.stop(),
        })
        bikeSpeed=res.speed
        vx=rides.carVelX;vz=rides.carVelZ
        const impactPulse=rides.consumeCarImpact()
        if(impactPulse>0){
          carRig.triggerImpact(impactPulse)
          carShake=Math.max(carShake,Math.min(1.35,impactPulse*.85))
        }
        if(res.blocked){bikeObstacle=res.reason}
        else if(Math.hypot(vx,vz)>.15){bikeObstacle=''}
      }
      else if(rides?.bike){
        const res=rides.resolveMove({
          pos,next,move,heading:rides.heading,speed:bikeSpeed,step,
          pavement:rides.pavement,insideHouse:sim.insideHouse,
          blockedAt:(x,y,z)=>sim.isBlockedAt(x,y,z),
          wetSurface:sim.wet(next.x,next.z),
          collisionBlocked:substepBlocked,
          collisionKind:(dirX,dirZ)=>substepHit||classifyBikeCollision(dirX,dirZ,next.y-cfg.height/2),
          stopBike:()=>rides!.stop(),
          dampBike:s=>rides!.dampSpeed(s),
          capOffRoad:(s,lim)=>rides!.capSpeed(s,lim),
        })
        bikeSpeed=res.speed
        if(res.blocked){bikeObstacle=res.reason;vx=vz=0}
        else{vx=wish.x*bikeSpeed;vz=wish.y*bikeSpeed;if(Math.abs(bikeSpeed)>.15)bikeObstacle=''}
      }
      else{
        const preColVx=vx,preColVz=vz
        let tripColNx=0,tripColNz=0,hasTripCollider=false,tripNonRail=false
        for(let at=0;at<sim.controller.numComputedCollisions();at++){
          const contact=sim.controller.computedCollision(at)
          if(!contact||contact.normal1.y>=Math.cos(cfg.slope))continue
          const nx=contact.normal1.x, nz=contact.normal1.z, len=Math.hypot(nx,nz)
          if(len<1e-4)continue
          const ux=nx/len, uz=nz/len, dot=vx*ux+vz*uz
          const coll=contact.collider
          const cKind=coll?sim.kinds.get(coll.handle):undefined
          const isObstacleCollider=!!coll&&(cKind==='rail'||(cKind==='building'&&sim.sources.has(coll.handle)))
          if(isObstacleCollider&&dot<0){tripColNx+=ux;tripColNz+=uz;hasTripCollider=true;if(cKind!=='rail')tripNonRail=true}
          if(dot<0){
            const stepInto=stepDx*ux+stepDz*uz, moveInto=move.x*ux+move.z*uz
            if(moveInto>stepInto*.5){vx-=dot*ux;vz-=dot*uz}
          }
        }
        const preContactX=next.x,preContactZ=next.z
        const contactFootY=next.y-cfg.height/2
        const hitBusFoot=resolveContact(next,contactFootY,rides?.heading??0,cfg.radius,0,visitBusSolids,sim.canTrafficPush)
        if(resolveContact(next,contactFootY,rides?.heading??0,cfg.radius,0,undefined,sim.canTrafficPush)||hitBusFoot){
          const pushX=next.x-preContactX,pushZ=next.z-preContactZ
          const hitSlot=findMovingTrafficHitAt(preContactX,preContactZ,next.x,contactFootY,next.z,pushX,pushZ)
          vx=vz=0
          // A vehicle waits for whoever lies in front of it; it does not push the body along.
          if(knockdown.isDown&&!launch?.air){next.x=preContactX;next.z=preContactZ}
          if(!aboardGround&&!knockdown.isDown&&!standUpSession&&!pickupSession&&!combat.f.down&&(!trafficDutyRef||trafficDutyRef.getSnapshot().phase!=='active')){
            const nowMs=performance.now()
            const struck=vehicleHitAt(preContactX,contactFootY,preContactZ,preColVx,preColVz)
              ??(hitSlot?{hit:evaluateVehicleContact({kind:'car',x:hitSlot.x,z:hitSlot.z,fx:hitSlot.vx/(hitSlot.speed||1),fz:hitSlot.vz/(hitSlot.speed||1),halfWidth:hitSlot.hw,halfLength:hitSlot.hl,speed:hitSlot.speed},{x:preContactX,z:preContactZ,vx:preColVx,vz:preColVz,radius:cfg.radius}),solid:undefined}:undefined)
            if(struck?.hit&&nowMs-prevContactKnockdownAt>=1500&&(!trafficDutyRef||trafficDutyRef.canStartKnockdown())){
              const {hit,solid}=struck
              emote.stop();cancelSmoke();jumpTimer=0;crouching=false;resetAirTracker()
              knockdown.triggerKnockdown('vehicle_hit',{x:hit.vx,z:hit.vz},hit.severity,{
                yaw:figure.rotation.y,impactSpeed:hit.closing,fromRide:false,
                launch:{flightSec:hit.flightSec,slideSec:hit.slideSec},
              })
              // The driver stops instead of rolling on over whoever lies in front.
              if(solid)trafficCommands.hold(solid,nowMs+3500)
              ebikeAudio.playCrashImpact(hit.closing)
              beginLaunch(hit,contactFootY)
              prevContactKnockdownAt=nowMs
              syncKnockdownDomState(true)
            }
            // IDOK-620：人走/跑向车（静止或低速）只被挡住，不再判定绊倒。
          }
        }
        if(!sim.withinBounds(next.x,next.z)){next.x=pos.x;next.z=pos.z;vx=vz=0}
        const footObsActor={radius:Math.max(cfg.radius+cfg.skin,.315),height:cfg.height,halfWidth:0,halfLength:0,heading:0}
        let obstacleHit=sim.resolveObstacleStep(pos,next,footObsActor)
        if(!obstacleHit.blocked&&Math.hypot(preColVx,preColVz)>=5.2&&Math.hypot(move.x-stepDx,move.z-stepDz)>.012){
          const probeNext={x:pos.x+stepDx,y:next.y,z:pos.z+stepDz}
          const probeHit=sim.resolveObstacleStep(pos,probeNext,footObsActor)
          if(probeHit.blocked)obstacleHit=probeHit
        }
        if(obstacleHit.blocked){
          const dot=vx*obstacleHit.normalX+vz*obstacleHit.normalZ
          if(dot<0){vx-=dot*obstacleHit.normalX;vz-=dot*obstacleHit.normalZ}
        }
        if(!aboardGround&&!knockdown.isDown&&!standUpSession&&!pickupSession&&!combat.f.down&&grounded&&!blockedWater&&(obstacleHit.blocked||hasTripCollider)){
          const nowMs=performance.now()
          if(nowMs-prevObstacleTripAt>=1500&&(!trafficDutyRef||trafficDutyRef.canStartKnockdown())){
            const nx=obstacleHit.blocked?obstacleHit.normalX:tripColNx
            const nz=obstacleHit.blocked?obstacleHit.normalZ:tripColNz
            const trip=evaluateObstacleTripImpact({
              vx:preColVx,
              vz:preColVz,
              normalX:nx,
              normalZ:nz,
              blocked:true,
              // IDOK-849：护栏单独用更严的门槛，贴着护栏跑、斜着蹭上去都不摔。
              railing:obstacleHit.blocked?/护栏|栏杆|rail/i.test(obstacleHit.label):!tripNonRail,
              yaw:figure.rotation.y,
            })
            if(trip){
              vx=vz=0
              emote.stop();cancelSmoke();jumpTimer=0;crouching=false;resetAirTracker()
              knockdown.triggerKnockdown('obstacle_trip',trip.dir,trip.severity,{
                yaw:figure.rotation.y,
                impactSpeed:trip.impactSpeed,
                fromRide:false,
              })
              prevObstacleTripAt=nowMs
              syncKnockdownDomState(true)
            }
          }
        }
      }
      if(aboardGround){
        const preContactX=next.x,preContactZ=next.z
        const preContactSpeed=rides?.bike?Math.abs(bikeSpeed):0
        const contactFootY=next.y-cfg.height/2
        // IDOK-649: a moving car throws the two-wheelers it runs into and drives on, a little slower.
        if(rides?.car&&(!trafficDutyRef||trafficDutyRef.getSnapshot().phase!=='active')){
          const hard=knockRiders(next,contactFootY,rides.heading,.86*CAR_SCALE,2.12*CAR_SCALE,vx,vz,(x,z,ux,uz,y)=>{
            for(let far=2;far<=14;far+=2)if(sim.pathBlocked(x,z,x+ux*far,z+uz*far,y+.6))return far-2
            return 14
          })
          if(hard>0){
            const share=Math.max(.62,.9-hard*.012)
            rides.slowCar(share);bikeSpeed*=share;vx*=share;vz*=share
            carRig.triggerImpact(Math.min(1.1,.3+hard*.05))
            carShake=Math.max(carShake,Math.min(.9,.25+hard*.04))
            ebikeAudio.playCrashImpact(hard)
          }
        }
        const hitBusVeh=resolveContact(next,contactFootY,rides?.heading??0,rides?.car?.86*CAR_SCALE:rides?.bike?.32:cfg.radius,rides?.car?2.12*CAR_SCALE:rides?.bike?.85:0,visitBusSolids,sim.canTrafficPush)
        if(resolveContact(next,contactFootY,rides?.heading??0,rides?.car?.86*CAR_SCALE:rides?.bike?.32:cfg.radius,rides?.car?2.12*CAR_SCALE:rides?.bike?.85:0,undefined,sim.canTrafficPush)||hitBusVeh){
          const pushX=next.x-preContactX,pushZ=next.z-preContactZ
          const hitSlot=findMovingTrafficHitAt(preContactX,preContactZ,next.x,contactFootY,next.z,pushX,pushZ)
          vx=vz=bikeSpeed=0
          if(rides?.bike){
            rides.tryBikeImpactCrash(Math.max(preContactSpeed,hitSlot?.speed??0))
            rides.stop()
            bikeObstacle='collision'
          }else if(rides?.car){
            rides.stop()
            bikeObstacle='collision'
          }
        }
        if(!sim.withinBounds(next.x,next.z)){
          next.x=pos.x;next.z=pos.z;vx=vz=bikeSpeed=0
          rides?.stop()
        }
        const preObsBikeSpd=rides?.bike?Math.abs(bikeSpeed):0
        const obstacleHit=sim.resolveObstacleStep(pos,next,{
          radius:rides?.car?.86*CAR_SCALE:rides?.bike?.34:Math.max(cfg.radius+cfg.skin,.315),
          height:cfg.height,
          halfWidth:rides?.car?.86*CAR_SCALE:rides?.bike?.34:0,
          halfLength:rides?.car?2.12*CAR_SCALE:rides?.bike?.82:0,
          heading:rides?.heading??0,
        })
        if(obstacleHit.blocked){
          if(rides?.bike&&!crashSession)rides.tryBikeImpactCrash(preObsBikeSpd)
          rides?.stop();bikeSpeed=vx=vz=0;bikeObstacle='collision'
        }
      }
      if(launch&&!aboardGround){
        if(blockedWater)launch.vx=launch.vz=0
        if(!confineLaunch(launch,pos,next,step,launchWorld))vx=vz=0
      }
      if(!aboardGround&&!launch&&knockdown.isDown&&knockdown.getSnapshot().landed&&(next.x!==pos.x||next.z!==pos.z)){
        const curFoot=pos.y-cfg.height/2
        const nextSurf=sim.sampleKnockdownGround(next.x,next.z,curFoot)
        if(!nextSurf||nextSurf.y<curFoot-.7){
          next.x=pos.x;next.z=pos.z;vx=vz=0
        }
      }
      if(trafficDutyRef&&trafficDutyRef.getSnapshot().phase==='active'){
        const dutyClamp=trafficDutyRef.clampPlayerPos({x:next.x,y:next.y-cfg.height/2,z:next.z},{emitHostClamp:false})
        if(dutyClamp.clamped){
          next.x=dutyClamp.pos.x
          next.y=dutyClamp.pos.y+cfg.height/2
          next.z=dutyClamp.pos.z
          vx=vz=velocity=bikeSpeed=0
          if(rides?.bike||rides?.car){
            rides.stop()
            figure.position.set(next.x,dutyClamp.pos.y,next.z)
            rides.park(figure.position)
          }
        }
      }
      // At a surveyed portal the capsule can catch an internal triangle edge
      // even when the support ray and the continuous finished floor agree.
      // Carry grounded runners along that floor while preserving jumps and steps.
      if(!aboardGround && !busyFootAnim && !combat.f.down && !launch && wasGroundedStep &&
        velocity<=0 && boreFloor!==undefined && Math.abs(ground.y-boreFloor)<.035 &&
        Math.abs(next.y-cfg.height/2-boreFloor)<.18){
        const floor=tunnelFloor(manifest.tunnels,next.x,next.z,nextFoot,true)
        const prior=floor===undefined?undefined:tunnelFloor(manifest.tunnels,pos.x,pos.z,preStepFootY,true)
        if(floor!==undefined && prior!==undefined && nextFoot-floor>cfg.skin+.024 &&
          Math.abs(preStepFootY-prior-cfg.skin)<.065 &&
          Math.abs(floor-prior)<=.085*Math.hypot(next.x-pos.x,next.z-pos.z)+.002){
          next.y=floor+cfg.height/2+cfg.skin+.005
          grounded=true;velocity=0
        }
      }
      const stepMoveDist=Math.hypot(next.x-pos.x,next.y-pos.y,next.z-pos.z)
      traveled+=Math.hypot(next.x-pos.x,next.z-pos.z);sim.body.setNextKinematicTranslation(next)
      if((yield 'walk:tick')===false)break
      if(grounded&&!blockedWater&&!isUnsafeStairwellSpot(next.x,next.z,.25))safe.set(next.x,next.y,next.z)
      if(aboardGround||launch||busyFootAnim||combat.f.down||knockdown.isDown||Math.hypot(next.x-bankAnchor.x,next.z-bankAnchor.z)>.8){
        bankAnchor.x=next.x;bankAnchor.z=next.z;bankStuck=0
      }else if(inputMag>.1&&(bankStuck+=step)>=BANK_STUCK_SEC){
        bankStuck=0
        // IDOK-836: a submerged step / rail / road under the feet makes onBankFoot false, yet every neighbouring cell is
        // wet, so blockedWater cancels all movement. Pushing against the water with no way out is stuck too.
        const wadeTrapped=blockedWater&&sim.wet(next.x,next.z)
        const shore=wadeTrapped||sim.onBankFoot(next.x,next.z,next.y-cfg.height/2)?sim.findFlatGround(next.x,next.z):null
        if(shore&&place(shore.x,shore.z,'shore-rescue',true,shore)){
          resets++;poseInterp.snap(shore.x,shore.y,shore.z)
          window.dispatchEvent(new CustomEvent('walk:toast',{detail:{text:'岸太陡爬不上去，已把你送回岸上',ms:2400}}))
          break
        }
        if(wadeTrapped&&place(safe.x,safe.z,'shore-rescue-safe',true)){
          resets++;poseInterp.snap(safe.x,safe.y,safe.z)
          window.dispatchEvent(new CustomEvent('walk:toast',{detail:{text:'水里出不来，已把你送回上一个安全的位置',ms:2400}}))
          break
        }
      }
      if(batchEpoch!==walkClockEpoch)break
      poseInterp.endSubstep(next.x,next.y,next.z,aboardGround?rides?.heading:undefined)
      // IDOK-672: if substep 1 on foot ended completely motionless on ground with zero input/velocity, coalesce remaining idle substeps.
      if(simSteps===1&&!aboardGround&&!rides?.boat&&grounded&&!busyFootAnim&&!kdSnap.isDown&&!combat.f.down&&inputMag<=1e-3&&jumpTimer<=0&&Math.abs(vx)<1e-4&&Math.abs(vz)<1e-4&&Math.abs(velocity)<=.1&&stepMoveDist<1e-5){
        poseInterp.snap(next.x,next.y,next.z)
        break
      }
    }
    physicsMs+=performance.now()-before
    yield 'present'
    const clampedFrameDt=Math.min(.12,Math.max(0,dt))
    if(standUpSession){
      standUpSession.elapsed+=clampedFrameDt
      if(standUpSession.elapsed>=standUpSession.duration){
        facing=standUpSession.targetYaw
        standUpSession=null
        figure.rotation.x=figure.rotation.z=0
        clearAvatarPose(figure)
        restoreFootLocomotion(avatar.clips.idle)
      }
    }else if(pickupSession){
      pickupSession.elapsed+=clampedFrameDt
      const p=sim.body.translation()
      const goalYaw=Math.atan2(p.x-pickupSession.rec.x,p.z-pickupSession.rec.z)+avatar.yaw
      facing+=shortestAngle(facing,goalYaw)*Math.min(1,12*clampedFrameDt)
      if(pickupSession.elapsed>=pickupSession.duration){
        const rec=pickupSession.rec
        const curFootY=p.y-cfg.height/2
        let spot=sim.findLocalMount(p.x,curFootY,p.z,rec.x,rec.y,rec.z)
        if(!spot.ok){
          const pullCandidates:[number,number][]=[
            [THREE.MathUtils.lerp(rec.x,p.x,.45),THREE.MathUtils.lerp(rec.z,p.z,.45)],
            [THREE.MathUtils.lerp(rec.x,p.x,.90),THREE.MathUtils.lerp(rec.z,p.z,.90)],
          ]
          for(const rad of [.6,1.0,1.45]){
            for(let a=0;a<8;a++){const ang=a*Math.PI/4;pullCandidates.push([rec.x+Math.cos(ang)*rad,rec.z+Math.sin(ang)*rad])}
          }
          for(const [cx,cz] of pullCandidates){
            const rawCy=supportAt(cx,cz,curFootY)?.y??curFootY
            const cy=Math.abs(rawCy-curFootY)<=1.2?rawCy:curFootY
            if(sim.pathBlocked(rec.x,rec.z,cx,cz,cy+.5))continue
            spot=sim.findLocalMount(p.x,curFootY,p.z,cx,cy,cz)
            if(spot.ok)break
          }
        }
        pickupSession=null
        figure.rotation.x=figure.rotation.z=0
        clearAvatarPose(figure)
        restoreFootLocomotion(avatar.clips.idle)
        if(!spot.ok){notifyDismountBlocked('这里太窄了，换个方向再扶车');return}
        const {x:rx,bikeY:ry,z:rz}=spot
        const completed=resolveTwoWheelTransition(twoWheelOp,{type:'pickup_complete',kind:rec.kind}).state
        twoWheelOp=completed
        removeDownedHazard(rec)
        ebikeAudio.playPickupComplete()
        if(!verify||kickstandStrict||stuntMode){
          const upMsg=rec.kind==='bike'?'电动车已扶起，侧撑已放好':'单车已扶起'
          window.dispatchEvent(new CustomEvent('walk:toast',{detail:{text:upMsg,ms:1600}}))
        }
        const restRoll=computeParkedRoll(false,0,rec.kind==='bike'&&completed.kickstandDown)
        if(rides){
          rides.relocateParkedBike(rec.mesh,rx,ry,rz,rec.yaw,restRoll,{parkLocked:completed.parkLocked,kickstandDown:completed.kickstandDown})
        }else{
          rec.mesh.userData.downed=false
          rec.mesh.position.set(rx,ry,rz)
          rec.mesh.rotation.set(0,rec.yaw,restRoll,'YXZ')
        }
        downedBikes.delete(rec)
        if(!verify||stuntMode){
          window.dispatchEvent(new CustomEvent('walk:toast',{detail:{
            text:`${rec.kind==='bicycle'?'单车':'电动车'}已扶正立好边撑，按 F 上车`,
            ms:2000,
          }}))
        }
      }
    }
    if(carRollaway&&!rides?.car){
      const rs=carRollaway.sim
      const pCur=sim.body.translation()
      const stopReason=stepCarRollaway(rs,clampedFrameDt,{
        segmentBlocked:(x0,z0,x1,z1,y)=>sim.pathBlocked(x0,z0,x1,z1,y),
        isWet:(x,z)=>sim.wet(x,z),
        supportY:(x,z,refY)=>carTreadAt(x,z,refY)?.y??null,
        playerPos:()=>({x:pCur.x,z:pCur.z}),
      })
      carRollaway.mesh.position.set(rs.x,rs.y,rs.z)
      carRollaway.mesh.rotation.set(rs.pitch,rs.heading,0,'YXZ')
      carRollaway.beepTimer+=clampedFrameDt
      if(carRollaway.beepTimer>=0.34){
        carRollaway.beepTimer=0
        ebikeAudio.playCarRollawayBeep()
      }
      carRig.update({
        pos:_rigPosTmp.set(rs.x,rs.y,rs.z),
        heading:rs.heading,
        groundPitch:rs.pitch,
        speed:rs.speed,
        steerInput:0,
        braking:false,
        reversing:rs.speed<-.05||rs.plan==='creep_rev',
        handbrake:false,
        headlight:env.night>=.45?'low':'off',
        night:env.night,
        engineRunning:rs.plan==='creep_fwd'||rs.plan==='creep_rev',
        hazard:true,
        dt:clampedFrameDt,
      })
      if(stopReason){
        if(rs.impactTriggered)carRig.triggerImpact(.16)
        const phase=stopReason==='epb'?'epb':'stop'
        settleCarRollaway(phase)
        if(!verify||stuntMode){
          const msg=stopReason==='epb'?'电子驻车已自动介入并挂入 P 挡':'溜车已受阻停住，已自动挂入 P 挡'
          window.dispatchEvent(new CustomEvent('walk:toast',{detail:{text:msg,ms:2200}}))
        }
      }
    }
    if(wasCar&&rides?.car){
      const curSpd=rides.speed
      lastCarBraking=(keys.forward<-.05&&curSpd>.25)||(Math.abs(curSpd)<Math.abs(prevCarSpeed)-.04&&curSpd>.35)
      if(bikeObstacle&&bikeObstacle!==prevCarObstacle&&Math.abs(prevCarSpeed)>2.0){
        carRig.triggerImpact(Math.min(2.2,Math.abs(prevCarSpeed)*.18+.35))
      }
      prevCarSpeed=curSpd
      prevCarObstacle=bikeObstacle
      carAudio.update({
        engineOn:carGearbox.engineRunning,
        selector:carGearbox.strict?carGearbox.selector:(curSpd<-.05?'R':Math.abs(curSpd)<.2&&keys.forward<=.05?'N':'D'),
        rpm:rides.carTelemetry?.rpm??800,
        speedMs:curSpd,
        throttle:keys.forward,
        braking:lastCarBraking,
        dt:clampedFrameDt,
      })
    }
    if(wasBike&&rides?.bike){
      const p=sim.body.translation()
      const refY=p.y-cfg.height/2
      const allowAutoCrash=autoCrashOverride??(!verify||stuntMode)
      if(crashSession){
        rides.stop()
        crashSession.elapsed+=clampedFrameDt
        if(crashSession.slideSpeed>.05&&clampedFrameDt>0){
          const fwdX=-Math.sin(crashSession.heading), fwdZ=-Math.cos(crashSession.heading)
          const sideX=Math.cos(crashSession.heading)*crashSession.side, sideZ=-Math.sin(crashSession.heading)*crashSession.side
          const bStep=crashSession.slideSpeed*.34*clampedFrameDt
          const rStep=crashSession.slideSpeed*.76*clampedFrameDt
          const curBx=crashSession.bikeOriginX+crashSession.bikeSlideX, curBz=crashSession.bikeOriginZ+crashSession.bikeSlideZ
          const nextBx=crashSession.bikeSlideX+fwdX*bStep+sideX*bStep*.42
          const nextBz=crashSession.bikeSlideZ+fwdZ*bStep+sideZ*bStep*.42
          let moved=false
          if(canPlaceCrashOffset(crashSession.bikeOriginX+nextBx,crashSession.bikeOriginZ+nextBz,refY,curBx,curBz)){
            crashSession.bikeSlideX=nextBx;crashSession.bikeSlideZ=nextBz;moved=true
          }
          const curRx=crashSession.bikeOriginX+crashSession.riderOffsetX, curRz=crashSession.bikeOriginZ+crashSession.riderOffsetZ
          const nextRx=crashSession.riderOffsetX+fwdX*rStep-sideX*rStep*.62
          const nextRz=crashSession.riderOffsetZ+fwdZ*rStep-sideZ*rStep*.62
          if(canPlaceCrashOffset(crashSession.bikeOriginX+nextRx,crashSession.bikeOriginZ+nextRz,refY,curRx,curRz)){
            crashSession.riderOffsetX=nextRx;crashSession.riderOffsetZ=nextRz;moved=true
          }
          crashSession.slideSpeed=moved?Math.max(0,crashSession.slideSpeed-8.5*clampedFrameDt):0
          if(crashSession.slideSpeed<.15)crashSession.slideSpeed=0
        }
      }else if(rides.rideKind==='bike'){
        if(rideCtrl.cycleMod){
          if(ebikeFx.vehicleType==='shared'){
            window.dispatchEvent(new CustomEvent('walk:toast',{detail:{text:'共享电动车不支持改装，去十字街车行购置专属电摩吧',ms:2400}}))
          }else{
            const prevPreset=ebikeFx.modPreset
            const nextPreset=ebikeFx.cycleModPreset(ebikeCyclePresets())
            if(nextPreset===prevPreset){
              window.dispatchEvent(new CustomEvent('walk:toast',{detail:{text:rides.bikeOwnership==='personal'?'这辆车还没有外观套装，去十字街车行购买后可按 G 切换':'只有自己的电摩能切换已购外观套装',ms:2400}}))
            }else{
              ebikeRig.applyMods(ebikeFx.customMods??nextPreset,(mountedStaticBike?.userData.paint as number|undefined)??0)
              if(mountedStaticBike)mountedStaticBike.userData.modPreset=nextPreset
            }
          }
        }
        if(ebikeFx.vehicleType==='shared'&&rideCtrl.wheelie&&(rides.ebikeTelemetry?.speed??0)>=1.5&&performance.now()-sharedWheelieHintAt>3200){
          sharedWheelieHintAt=performance.now()
          window.dispatchEvent(new CustomEvent('walk:toast',{detail:{text:`共享电动车限速 ${EBIKE_SHARED_MAX_KMH} km/h 且禁止翘头，去十字街买个人电摩吧`,ms:2200}}))
        }
        const rawTel=rides.ebikeTelemetry
        if(rawTel){
          twoWheelOp={...twoWheelOp,parkLocked:rawTel.parkLocked,kickstandDown:rawTel.kickstandDown,headlight:rawTel.headlight,hazard:rawTel.hazard}
          if(rawTel.parkLocked!==prevAudioPark){ebikeAudio.playParkToggle(rawTel.parkLocked);prevAudioPark=rawTel.parkLocked}
          if(!rawTel.parkLocked&&rawTel.gear!==prevAudioGear){ebikeAudio.playGearShift(rawTel.gear,'bike');prevAudioGear=rawTel.gear}
          if(rawTel.headlight!==prevAudioLight){ebikeAudio.playLightSwitch(rawTel.headlight);prevAudioLight=rawTel.headlight}
          const blinkerActive=rawTel.hazard||rawTel.turnSignal!=='off'
          if(blinkerActive&&rawTel.blinkOn!==prevAudioBlink)ebikeAudio.playTurnRelay(rawTel.blinkOn)
          prevAudioBlink=blinkerActive?rawTel.blinkOn:false
          if(rawTel.hornActive!==prevAudioHorn){ebikeAudio.setHorn(rawTel.hornActive,'bike');prevAudioHorn=rawTel.hornActive}
          ebikeAudio.updateContinuous({
            active:true,rideKind:'bike',speed:rawTel.speed,throttle:keys.forward,
            braking:rawTel.braking,parked:rawTel.parkLocked||rawTel.kickstandDown,
            leanRisk:rawTel.leanDangerRatio,dt:clampedFrameDt,
          })
        }
        const extTel:ExternalEbikeTelemetry|undefined=rawTel?{
          vehicleType:rawTel.vehicleType,
          isShared:rawTel.isShared,
          gear:rawTel.gear,
          gearCount:rawTel.gearCount,
          gearLabel:rawTel.gearLabel,
          gearHint:rawTel.gearHint,
          maxKmh:rawTel.maxKmh,
          battery:rawTel.batteryPct,
          lowBattery:rawTel.lowBattery,
          criticalBattery:rawTel.criticalBattery,
          batteryDepleted:rawTel.batteryDepleted,
          wheelie:rawTel.wheelie,
          longPitch:rawTel.longPitch,
          lean:rawTel.lean,
          leanLimit:rawTel.leanLimit,
          leanRateDegPerSec:rawTel.leanRateDegPerSec,
          mandatoryFallLeanRad:rawTel.mandatoryFallLeanRad,
          effectiveFallLeanRad:rawTel.effectiveFallLeanRad,
          leanDangerRatio:rawTel.leanDangerRatio,
          crashRisk:rawTel.crashRisk,
          wheelieTip:rawTel.wheelieTip,
          tucking:rawTel.tucking,
          braking:rawTel.braking,
          parkLocked:rawTel.parkLocked,
          kickstandDown:rawTel.kickstandDown,
          throttleBlockedByPark:rawTel.throttleBlockedByPark,
          parkWarnSeq:rawTel.parkWarnSeq,
          headlight:rawTel.headlight,
          taillight:rawTel.taillight,
          brakeLight:rawTel.brakeLight,
          turnSignal:rawTel.turnSignal,
          leftSignalLit:rawTel.leftSignalLit,
          rightSignalLit:rawTel.rightSignalLit,
          hazard:rawTel.hazard,
          blinkOn:rawTel.blinkOn,
          hornActive:rawTel.hornActive,
          hornSeq:rawTel.hornSeq,
          cruiseControl:rawTel.cruiseControl,
          cruiseTargetKmh:rawTel.cruiseTargetKmh,
        }:undefined
        ebikeState=ebikeFx.step(dt,{
          speed:rides.speed,
          heading:rides.heading,
          lean:rides.lean,
          steerInput:rides.steerInput,
          braking:keys.forward<-.05&&rides.speed>.2,
          obstacle:bikeObstacle,
          allowAutoCrash:false,
        },rideCtrl.cycleMod?{...rideCtrl,cycleMod:false}:rideCtrl,extTel,{
          canPlace:(ox,oz)=>canPlaceCrashOffset(p.x+ox,p.z+oz,refY,p.x,p.z),
          supportY:(ox,oz,ry)=>supportAt(p.x+ox,p.z+oz,ry)?.y??ry,
        })
        if(mountedStaticBike)mountedStaticBike.userData.battery=ebikeState.battery
        if(rawTel&&rawTel.crashPhase!=='none'){
          triggerTwoWheelCrash(rawTel.crashReason||'lowside',rawTel.crashSide??(rides.lean>=0?1:-1),{
            suppressToast:true,
            crashCause:rawTel.crashCause,
            reason:rawTel.crashCause==='shared_turn_slip'?'shared_turn_slip':undefined,
          })
        }
        prevTwoWheelSpeed=Math.abs(rides.speed)
      }else{
        const rawTel=rides.ebikeTelemetry
        if(rawTel){
          twoWheelOp={...twoWheelOp,parkLocked:false,kickstandDown:rawTel.kickstandDown,headlight:'off',hazard:false}
          if(rawTel.gear!==prevAudioGear){ebikeAudio.playGearShift(rawTel.gear,'bicycle');prevAudioGear=rawTel.gear}
          if(rawTel.hornActive!==prevAudioHorn){ebikeAudio.setHorn(rawTel.hornActive,'bicycle');prevAudioHorn=rawTel.hornActive}
          ebikeAudio.updateContinuous({
            active:true,rideKind:'bicycle',speed:rawTel.speed,throttle:keys.forward,
            braking:rawTel.braking,parked:rawTel.kickstandDown,
            leanRisk:rawTel.leanDangerRatio,dt:clampedFrameDt,
          })
          if(rawTel.crashPhase!=='none'){
            triggerTwoWheelCrash(rawTel.crashReason||'lowside',rawTel.crashSide??(rides.lean>=0?1:-1),{suppressToast:true})
          }
        }
        prevTwoWheelSpeed=Math.abs(rides.speed)
      }
      syncKnockdownDomState(knockdown.isDown)
    }
    const actualSpeed=simSteps>0?traveled/(simSteps*step):Math.hypot(vx,vz)
    visualSpeed=(actualSpeed<.02&&inputMag<=1e-3)?0:THREE.MathUtils.damp(visualSpeed,actualSpeed,22,clampedFrameDt)
    const onFootStamina=!staminaUnlimited&&active&&!sim.locked&&!stuck&&!piloting&&!aboardGround&&!rides?.boat&&!isPassengerRiding()&&!busyFootAnim&&!crashSession&&!combat.f.down&&!combatStaggered&&!crouching&&document.body.dataset.photo!=='on'&&(!isModalOrOverlayOpen()||isOnlyMapOpen())
    const footMovingStamina=inputMag>.06&&(traveled>1e-3||actualSpeed>.15)
    const staminaSnap=staminaUnlimited
      ?stamina.reset()
      :stamina.step(clampedFrameDt,{
        onFoot:onFootStamina,
        wantsRun,
        moving:footMovingStamina,
        walking:onFootStamina&&footMovingStamina,
      })
    emitStamina(staminaSnap)
    let turnDiff=0
    if(!aboardGround&&!standUpSession&&!pickupSession&&!kdSnap.isDown){
      const velLen=Math.hypot(vx,vz)
      const dirX=velLen>.08?vx/velLen:inputMag>.05?wish.x:0, dirZ=velLen>.08?vz/velLen:inputMag>.05?wish.y:0
      const alignToView=cigarette.active&&isFirstPerson()
      if(dirX||dirZ||alignToView){
        const goal=(alignToView?yaw:Math.atan2(-dirX,-dirZ))+avatar.yaw
        turnDiff=shortestAngle(facing,goal)
        facing+=turnDiff*(1-Math.exp(-24.33*clampedFrameDt))
      }
      figure.rotation.y=facing
      if(traveller){
        const clampedDt=Math.max(1e-4,clampedFrameDt)
        const accelPulse=(visualSpeed-prevSpeed)/clampedDt
        prevSpeed=visualSpeed
        const goalBank=grounded?THREE.MathUtils.clamp(-turnDiff*(visualSpeed/cfg.run)*.22,-.14,.14):0
        const goalStride=grounded?THREE.MathUtils.clamp(-accelPulse*.0018,-.06,.05):0
        bankLean=THREE.MathUtils.damp(bankLean,goalBank,12,clampedDt)
        strideLean=THREE.MathUtils.damp(strideLean,goalStride,14,clampedDt)
        traveller.rotation.z=bankLean
        traveller.rotation.x=strideLean
      }
      const moving=visualSpeed>.14||inputMag>.06
      const sprinting=visualSpeed>7.2||(footRunPlan.running&&staminaSnap.tier===3&&inputMag>.7&&visualSpeed>6.5)
      const running=visualSpeed>2.35||(footRunPlan.running&&inputMag>.35&&visualSpeed>2.0)
      if(!wasGroundedFoot&&grounded){
        jumpStage=moving?'none':'land'
        jumpStageTimer=0
      }
      wasGroundedFoot=grounded

      let clipKey:keyof typeof avatar.clips='idle'
      if(!grounded){
        jumpStageTimer+=clampedFrameDt
        if(jumpStage==='start'&&jumpStageTimer<.16&&velocity>1.2)clipKey='jumpStart'
        else{jumpStage='air';clipKey='jumpAir'}
      }else if(jumpStage==='land'){
        jumpStageTimer+=clampedFrameDt
        if(!moving&&jumpStageTimer<.22)clipKey='jumpLand'
        else{jumpStage='none'}
      }
      if(grounded&&jumpStage!=='land'){
        clipKey=crouching?(!moving?'crouchIdle':'crouchWalk'):!moving?'idle':sprinting?'sprint':running?'run':'walk'
      }
      const resolvedName=(actions.has(avatar.clips[clipKey])?avatar.clips[clipKey]:undefined)
        ??(!grounded?avatar.clips.jump:crouching?avatar.clips.walk:moving&&sprinting?avatar.clips.run:avatar.clips[clipKey])
        ??avatar.clips.idle
      activeClipName=resolvedName
      const nextAction=actions.get(resolvedName)
      if(nextAction){
        const isOneShot=clipKey==='jumpStart'||clipKey==='jumpLand'
        if(!action||!action.isRunning()){
          forceLocomotionClip(nextAction,isOneShot,false)
        }else if(action!==nextAction){
          const fade=isOneShot?.06:.12
          action.fadeOut(fade)
          nextAction.reset()
          nextAction.setLoop(isOneShot?THREE.LoopOnce:THREE.LoopRepeat,isOneShot?1:Infinity)
          nextAction.clampWhenFinished=isOneShot
          nextAction.setEffectiveWeight(1)
          nextAction.fadeIn(fade).play()
          action=nextAction
        }
        nextAction.timeScale=clipKey==='crouchWalk'?THREE.MathUtils.clamp(visualSpeed/cfg.crouch,.55,1.35)
          :clipKey==='walk'?THREE.MathUtils.clamp(visualSpeed/cfg.walk,.55,1.35)
          :clipKey==='run'?THREE.MathUtils.clamp(visualSpeed/5.5,.54,1.25)
          :clipKey==='sprint'?THREE.MathUtils.clamp(visualSpeed/cfg.run,.72,1.25):1
      }
    }
    if(!standUpSession&&!pickupSession&&!kdSnap.isDown)mixer.update(clampedFrameDt)
    {const lf=locomotion.frame // IDOK-602: procedural run/jump over the clip pose; weight 0 off-foot / idle / crouch.
      lf.enabled=!aboardGround&&!crashSession&&!standUpSession&&!pickupSession&&!kdSnap.isDown&&!combat.f.down
      lf.speed=visualSpeed;lf.vy=velocity;lf.grounded=grounded;lf.moving=visualSpeed>.14||inputMag>.06
      lf.crouching=crouching;lf.facing=facing;lf.jumped=jumpStage==='start';locomotion.update(clampedFrameDt)}
    applyCameraHold(dt)
    follow(dt,false,presentCamera)
    fishing?.tick(dt)
    if(cigarette.active&&!smoking)smoking=smokeVisual(scene,figure,camera)
    if(smoking){
      showSmokeDiscard(cigarette.inMouth)
      const label=cigarette.prompt
      smokeHint.hidden=!label||!usable()
      const hint=touchUi()?label:({'':'',撕开:'请按 F 键撕开封条',拿取:'请按 F 键拿取香烟',点燃:'请按 F 键点燃香烟',吸一口:'F 键吸一口'}[label]).replace('F',bindingLabel('interact'))
      updateSmokePrompt(smokeHint.hidden||touchUi()?'':hint)
      if(smokeHint.textContent!==hint)smokeHint.textContent=hint
      if(cigarette.advance(dt))smoking.drop()
      const smokeView=cigarette.view()
      smoking.tick(dt,smokeView,isFirstPerson())
      smokeMeter?.sync(smokeView,getActiveSaveSnapshot().packs.length,active&&!isModalOrOverlayOpen()&&document.body.dataset.photo!=='on'&&!document.body.dataset.shopOpen)
    }
    const emoteMoving=!!(keys.right||keys.forward||external?.x||external?.z)
    if(emote.id&&interrupted(emote.id,emoteMoving,!emotesEnabled()||!canEmote()||keys.jump||!grounded))emote.stop()
    emote.tick(dt,emoteMoving)
    saluteEnd.show(emote.holding)
    ticketHandover.tick(dt)
    if(dutyGearState.hasWhistle||dutyGearState.hasFlag||dutyProps.getProbe().printerVisible||ticketHandover.active){
      const cdt=Math.min(.12,Math.max(0,dt))
      if(dutyFlagHoldTimer>0){
        dutyFlagHoldTimer=Math.max(0,dutyFlagHoldTimer-cdt)
        if(dutyFlagHoldTimer<=0)dutyFlagHoldMode=null
      }
      if(emote.id===4||emote.id===5||emote.id===6){
        dutyProps.syncFromEmoteId(emote.id)
      }else if(dutyFlagHoldMode&&!dutyProps.isFlagSuppressedByTicket()){
        dutyProps.setFlagMode(dutyFlagHoldMode)
      }else{
        dutyProps.syncFromEmoteId(emote.id)
      }
      dutyProps.update(cdt)
    }
    combat.tick(actualSpeed>.12)
    net?.tick(dt)
  }
  let cameraHold=false,camHoldBlend=0
  let holdAim={...DEFAULT_CAMERA_HOLD_AIM}
  const holdLayer=cameraHoldLayer(figure),holdTarget=holdLayer.target,holdEffector=new THREE.Vector3()
  function applyCameraHold(dt:number){
    const target=cameraHold||hotbarSlot()==='fishing'?1:0
    camHoldBlend+=Math.sign(target-camHoldBlend)*Math.min(Math.abs(target-camHoldBlend),Math.max(dt,.001)*5)
    holdLayer.apply(camHoldBlend,holdAim)
  }
  function photoSupport(x:number,z:number,bridgeRadius?:number){
    const tile=sim.tileAt(x,z), data=tile&&stream.loaded.get(tile)
    if(!tile||!data)throw Error(`Missing detail at ${x},${z}`)
    sim.sync(x,z)
    const water=data.water[Math.round((z-tile.z)/4)*65+Math.round((x-tile.x)/4)]
    const waterY=water===-32768?-Infinity:water/10
    function deckAt(east:number,south:number){
      const deck=sim.surface(east,south,'deck')
      if(deck)return deck
      // Guanyi's pedestrian promenade is a landmark tread over a dry bank tile.
      if(bridgeRadius!==undefined || Number.isFinite(waterY)){
        const tread=sim.surface(east,south,'landmark')
        if(tread && tread.slope<=cfg.slope && tread.y>waterY)return tread
      }
      return null
    }
    const deck=deckAt(x,z)
    if(deck)return {kind:'deck',y:Math.max(deck.y,waterY),sampleDistance:0}
    // Known on-bridge photo, but the recorded point lies beside the narrow span.
    // Borrow only elevation inside the EXIF uncertainty circle. Keep the original X/Z.
    if(bridgeRadius!==undefined && bridgeRadius>0 && Number.isFinite(waterY)){
      let nearest:null|{kind:string,y:number,sampleDistance:number}=null
      const steps=Math.ceil(bridgeRadius/.5)
      for(let i=-steps;i<=steps;i++)for(let j=-steps;j<=steps;j++){
        const d=Math.hypot(i,j)*.5
        if(!d||d>bridgeRadius||(nearest&&d>=nearest.sampleDistance))continue
        const hit=deckAt(x+i*.5,z+j*.5)
        if(hit)nearest={kind:'deck',y:Math.max(hit.y,waterY),sampleDistance:d}
      }
      if(nearest)return nearest
    }
    for(const kind of ['sidewalk','road','ground'] as const){
      const hit=sim.surface(x,z,kind)
      if(hit)return {kind,y:Math.max(hit.y,waterY),sampleDistance:0}
    }
    throw Error(`Missing support at ${x},${z}`)
  }
  // IDOK-234 复位：从人物当前位置（from 仅供验收脚本模拟落水点）找最近的平地（不含原地），交给 main.walkTo 走传送流程。
  function findUnstuck(from?:{x:number,z:number}){if(!active)return null;const p=from??rides?.boat?.position??sim.body.translation();sim.sync(p.x,p.z);const spot=sim.findFlatGround(p.x,p.z)
    if(verify)spawns.push({reason:'unstuck-probe',from:[p.x,p.z],to:spot?[spot.x,spot.z]:null,distance:spot?Math.hypot(spot.x-p.x,spot.z-p.z):null,rule:spot?.rule??'none'})
    return spot&&{x:spot.x,z:spot.z,distance:Math.hypot(spot.x-p.x,spot.z-p.z),rule:spot.rule}}
  // Entry points other systems call in the same frame, outside tick(): do nothing once locked, and lock instead of throwing on a trap.
  function guarded<T>(context:string,run:()=>T,fallback:T):T{return sim.locked?fallback:sim.guardTrap(context,run,fallback)}
  return {
    // Traffic, drones and the water mirror call these from the same frame, outside tick().
    supportAt:(x:number,z:number,refY:number)=>sim.guardTrap('walk:supportAt',()=>supportAt(x,z,refY),null),
    carSupportAt:(x:number,z:number,refY:number)=>sim.guardTrap('walk:carSupportAt',()=>carSupportAt(x,z,refY),null),
    trafficSupportAt:(x:number,z:number,refY:number)=>sim.guardTrap('walk:trafficSupportAt',()=>trafficSupportAt(x,z,refY),null),
    busSupportAt:(x:number,z:number,refY:number)=>sim.guardTrap('walk:busSupportAt',()=>busSupportAt(x,z,refY),null),
    // Ambient footsteps read the ground kind under the walker.
    supportKindAt:(x:number,z:number,refY:number)=>guarded('walk:supportKindAt',()=>sim.groundSurface(x,z,refY)?.kind,undefined),
    emote,blockedAt:(x:number,y:number,z:number)=>sim.guardTrap('walk:blockedAt',()=>sim.isBlockedAt(x,y,z),false),
    ...(verify?{collisionStats:sim.getDiagStats}:{}),
    // IDOK-528: water surface under a point, so drones can ditch in a river/lake.
    waterAt:(x:number,z:number)=>openWater(x,z,(west,north)=>{
      const tile=sim.tileAt(west,north),data=tile&&stream.loaded.get(tile)
      if(!tile||!data?.batch.pond)return
      const heights=data.groundMesh.geometry.getAttribute('position')
      return {corner:(north-tile.z)/4*65+(west-tile.x)/4,water:data.water,bed:data.underlay,ground:index=>heights.getY(index)}
    },(...args:Parameters<typeof sim.coveredWater>)=>guarded('walk:coveredWater',()=>sim.coveredWater(...args),false)),
    frame:{
      begin:(dt:number,alpha:number,steps:number,presentCamera?:CameraPass)=>sim.guardTrap('walk:tick',()=>physicsFrame.begin(tickWalk(dt,steps,alpha,presentCamera)),undefined),
      control:()=>sim.guardTrap('walk:tick',physicsFrame.control,undefined),
      physics:()=>sim.guardTrap('walk:tick',physicsFrame.physics,undefined),
      present:()=>sim.guardTrap('walk:tick',physicsFrame.present,undefined),
    },
    get net(){return net},combat,photoSupport,enter,leave,tick,findUnstuck,get destination(){return destination},spawns,probe,boatClearance,parked(kind?:import('./ride').RideKind|'car'){return rides?.parked(kind)??[]},get freeMoorings(){return rides?.freeMoorings()??[]},get boatKind(){return rides?.freeKind??null},get obstacle(){return bikeObstacle},get vehicle(){return rides?.car?'car':rides?.bike?(rides.rideKind==='bicycle'?'bicycle':'bike'):rides?.boat?'boat':'foot'},get heading(){return rides?.heading??0},get speed(){return rides?.speed??0},get footSpeed(){return Math.hypot(vx,vz)},get grounded(){return grounded},get active(){return active},drive(x:number,z:number,run=true){external={x,z,run}},
    stamina:{
      get state(){return stamina.getSnapshot()},
      getSnapshot:()=>stamina.getSnapshot(),
      ...(verify?{
        setValue:(sec:number,exhausted?:boolean)=>{const snap=stamina.setValue(sec,exhausted);emitStamina(snap,true);return snap},
        reset:()=>{const snap=stamina.reset();emitStamina(snap,true);return snap},
        setUnlimited:(on:boolean)=>{staminaUnlimited=Boolean(on);if(staminaUnlimited)emitStamina(stamina.reset(),true)},
      }:{}),
    },
    heli:{figure,arms:passengerArms(figure),available:()=>active&&!isPassengerRiding()&&!rides?.car&&!rides?.bike&&!rides?.boat&&!shopOverlay?.isOpen()&&!cigarette.active&&!crashSession&&!standUpSession&&!pickupSession&&!knockdown.isDown&&!document.body.matches('[data-fishing=on],[data-drone=rc],[data-photo=on]'),
      resetView(nextYaw=0,nextPitch=.34){yaw=nextYaw;pitch=nextPitch},
      view:()=>({yaw,pitch,arm})},
    // IDOK-929：乘客座位归角色。公交、出租、直升机、拼车先 board 占座，之后只有占座方能摆姿态和下车。
    passenger:{
      get holder(){return passengerHolder},
      board(source:PassengerSource){
        passengerHolder=source
        emote.stop();cancelSmoke();selectSlot('hand');actionButton.hidden=true;resetMotion();locomotion.halt();stopLocomotionActions();yaw=0;pitch=.38
      },
      pose(source:PassengerSource,point:THREE.Vector3,angle:number,clip:string,dt:number,hidden:boolean,orientation?:THREE.Quaternion){
        checkSeat(source,'pose');passengerPose(point,angle,clip,dt,hidden,orientation)
      },
      alight(source:PassengerSource,point:THREE.Vector3){
        checkSeat(source,'alight');passengerHolder=null
        steles?.aerialView();figure.visible=true;guarded('heli:end',()=>{sim.sync(point.x,point.z);if(sim.locked)return;place(point.x,point.z,'heli-exit');resetMotion();restoreFootLocomotion(avatar.clips.idle);follow(0,true)},undefined)
      },
      /** 不走下车流程就离座（中止、改由拼车接手驾驶等）：只清占座，不动角色。 */
      release(source:PassengerSource){if(passengerHolder===source)passengerHolder=null},
    },
    carpool:{
      setOccupied(ids:ReadonlySet<string>){rides?.setOccupied(ids)},
      clampCamera(from:THREE.Vector3,to:THREE.Vector3){guarded('carpool:camera',()=>{sim.clampCamera(from,to,cfg.camRadius)},undefined)},
      /** 乘客坐姿：汽车里看不见人，电动车后座摆关节。 */
      sit(point:THREE.Vector3,angle:number,turn:THREE.Quaternion,kind:string,seat:number,speed:number,dt:number){
        checkSeat('carpool','pose')
        clearAvatarPose(figure)
        passengerPose(point,angle,avatar.clips.idle,dt,kind==='car',turn)
        if(kind!=='car'){seatPose({joints:avatarRig.joints},kind,seat,speed,0);avatarRig.syncPose()}
      },
      /** 下车：先找车旁空位，找不到就站在车的位置上。 */
      exit(mode:'bike'|'car',x:number,y:number,z:number,heading:number){
        if(passengerHolder==='carpool')passengerHolder=null
        clearAvatarPose(figure)
        guarded('carpool:exit',()=>{sim.sync(x,z,true)
        const found=(mode==='car'?sim.findCarDismount(x,z,heading,y):sim.findLocalDismount(x,z,heading,y))??{x,y:y+cfg.height/2+.055,z,rule:'carpool-origin'}
        place(x,z,'carpool',true,found)
        figure.visible=true;facing=heading+avatar.yaw;figure.rotation.set(0,facing,0);yaw=heading;external=null;input.clearRun()
        restoreFootLocomotion(avatar.clips.idle);follow(0,true);resetPoseSpeed()},undefined)
      },
      /** 接手驾驶位（mount）或最后一人下车后把车留在本地。 */
      adopt(spot:{p:number;x:number;y:number;z:number;yaw:number},mount:boolean){
        if(mount&&passengerHolder==='carpool')passengerHolder=null
        if(mount)guarded('carpool:adopt',()=>{
          clearAvatarPose(figure);sim.sync(spot.x,spot.z,true)
          const dest={x:spot.x,y:spot.y+cfg.height/2+.055,z:spot.z}
          sim.body.setTranslation(dest,true);sim.body.setNextKinematicTranslation(dest);sim.syncCachedBodyPose(dest);safe.set(dest.x,dest.y,dest.z)
          figure.position.set(spot.x,spot.y,spot.z);figure.visible=true;figure.rotation.set(0,spot.yaw,0);yaw=spot.yaw;external=null
          restoreFootLocomotion(avatar.clips.idle);resetPoseSpeed()
        },undefined)
        rides?.adoptCar(spot,mount)
        if(mount)net?.tick(0) // 立刻上报，不等下一帧：占座 12 秒没确认会被让出来
      },
      /** 自己下了车但车上还有人：本地那辆停着的车交给共乘载具显示。 */
      surrender(){settleCarRollaway();rides?.dropLastCar()},
    },
    ebike:{
      get state(){return ebikeState},
      triggerCrash(reason:Exclude<EbikeCrashReason,''>='lowside',side:-1|1=1){if(rides?.bike)triggerTwoWheelCrash(reason,side)},
      triggerSlip:(opts?:BikeSlipKnockdownOptions)=>triggerBikeSlipKnockdownAction(opts),
      setSharedSlipRng(rng:(()=>number)|null){rides?.setSharedSlipRng(rng)},
      get sharedSlipStats(){return rides?.sharedSlipStats??null},
      forceSharedTurnSlip(side:-1|1=1,opts?:{bypassCompGate?:boolean}){
        if(!rides?.bike||rides.rideKind!=='bike'||!rides.isShared||crashSession)return false
        rides.forceSharedTurnSlip(side)
        triggerTwoWheelCrash('slip',side,{
          kind:'ebike_slip',
          reason:'shared_turn_slip',
          crashCause:'shared_turn_slip',
          suppressToast:true,
          bypassCompGate:verify?Boolean(opts?.bypassCompGate):false,
        })
        return true
      },
      recover(){return crashSession?beginStandUpFromCrash(true):false},
      pickupNearest(){
        if(rides?.bike||rides?.car||rides?.boat||standUpSession||pickupSession)return false
        const p=sim.body.translation(), rec=findDownedNear(p.x,p.z,4.5)
        if(!rec)return false
        twoWheelOp=resolveTwoWheelTransition(twoWheelOp,{type:'pickup_start',kind:rec.kind}).state
        pickupSession={rec,elapsed:0,duration:.56,startYaw:facing}
        stopLocomotionActions()
        if(traveller)traveller.rotation.set(0,0,0)
        return true
      },
      setMod(preset:EbikeModPreset){ebikeFx.setModPreset(preset);if(preset!=='stock')debugRidePresets.add(preset);ebikeRig.applyMods(ebikeFx.modPreset,(mountedStaticBike?.userData.paint as number|undefined)??0);if(mountedStaticBike)mountedStaticBike.userData.modPreset=ebikeFx.modPreset},
      setVehicleType(type:EbikeVehicleType){rides?.setEbikeVehicleType(type);ebikeFx.setVehicleType(type);if(!isPersonalRide())rides?.setEbikeUpgrades(null);const paint=(mountedStaticBike?.userData.paint as number|undefined)??0;ebikeRig.setVehicleType(type,paint);ebikeRig.applyMods(ebikeFx.customMods??ebikeFx.modPreset,paint);if(mountedStaticBike)mountedStaticBike.userData.modPreset=ebikeFx.modPreset},
      setBattery(pct:number){const clamped=rides?.rideKind==='bike'?rides.setEbikeBattery(pct):pct;ebikeFx.setBattery(clamped);if(mountedStaticBike)mountedStaticBike.userData.battery=clamped},
      setGear(gear:number){return rides?.setEbikeGear(gear)??2},
      shiftGear(delta:number){return rides?.shiftEbikeGear(delta)??2},
      setAutoCrash(on:boolean|undefined){autoCrashOverride=on;rides?.setAutoCrash(on)},
      togglePark(silent=false){if(crashSession)return false;return rides?.toggleEbikePark(silent)??false},
      setPark(on:boolean,silent=false){if(crashSession)return false;return rides?.setEbikePark(on,silent)??false},
      toggleKickstand(silent=false){if(crashSession)return false;return rides?.toggleEbikeKickstand(silent)??false},
      setKickstand(on:boolean,silent=false){if(crashSession)return false;return rides?.setEbikeKickstand(on,silent)??false},
      setKickstandStrict(on:boolean){kickstandStrict=!!on},
      tipOverStatus(){
        const activeTip=Array.from(downedBikes).find(r=>!!r.tip)
        return {
          strict:kickstandStrict,
          tipping:!!activeTip,
          phase:activeTip?.tip?.phase??null,
          roll:activeTip?.roll??null,
          downedCount:downedBikes.size,
        }
      },
      cycleLight(){if(crashSession)return 'off' as EbikeHeadlightMode;return rides?.cycleEbikeHeadlight()??'off'},
      cycleHeadlight(){if(crashSession)return 'off' as EbikeHeadlightMode;return rides?.cycleEbikeHeadlight()??'off'},
      setHeadlight(mode:TwoWheelHeadlightMode){if(crashSession)return 'off' as EbikeHeadlightMode;return rides?.setEbikeHeadlight(mode,true)??'off'},
      setTurnSignal(dir:EbikeTurnSignal){return rides?.setEbikeTurnSignal(dir)??'off'},
      toggleTurnSignal(dir:Exclude<EbikeTurnSignal,'off'>){return rides?.toggleEbikeTurnSignal(dir)??'off'},
      setHazard(on:boolean){return rides?.setEbikeHazard(on)??false},
      toggleHazard(){return rides?.toggleEbikeHazard()??false},
      setHorn(pressed:boolean){return rides?.setEbikeHorn(pressed)??false},
      pulseHorn(){return rides?.pulseEbikeHorn()??0},
      setCruise(on:boolean,silent=false){return rides?.setEbikeCruise(on,silent)??false},
      toggleCruise(silent=false){return rides?.toggleEbikeCruise(silent)??false},
      get audioStats(){return ebikeAudio.probe()},
    },
    car:{
      get telemetry(){return rides?.carTelemetry??null},
      get state(){return rides?.car?carGearbox.snapshot(rides.carTelemetry?.gear??1,rides.speed,lastCarBraking):null},
      ignition(on?:boolean):CarGearboxResult{
        if(!rides?.car)return {ok:false,state:carGearbox.snapshot(),reason:'not_in_car',text:'未在汽车内'}
        return handleCarGearboxResult(carGearbox.ignition(on,rides.speed))
      },
      shift(sel:CarGearSelector):CarGearboxResult{
        if(!rides?.car)return {ok:false,state:carGearbox.snapshot(),reason:'not_in_car',text:'未在汽车内'}
        return handleCarGearboxResult(carGearbox.shift(sel,{speedMs:rides.speed,brake:lastCarBraking}))
      },
      lever(dir:'up'|'down'):CarGearboxResult{
        if(!rides?.car)return {ok:false,state:carGearbox.snapshot(),reason:'not_in_car',text:'未在汽车内'}
        return handleCarGearboxResult(carGearbox.lever(dir,{speedMs:rides.speed,brake:lastCarBraking}))
      },
      setStrict(on:boolean){carGearbox.setStrict(on);syncCarDomDataset()},
      setAssist(patch:Partial<CarGearboxAssist>){carGearbox.setAssist(patch)},
      setHazard(on:boolean){return carGearbox.setHazard(on)},
      rollaway(){return carRollaway?{active:carRollaway.sim.active,distance:+carRollaway.sim.distance.toFixed(3),reason:carRollaway.sim.stopReason||carRollaway.sim.plan}:null},
      setMode(mode:CarDriveMode){return rides?.setCarMode(mode)??mode},
      shiftMode(delta:number){return rides?.shiftCarMode(delta)??'street'},
      setGtaPhysics(on:boolean|undefined){carGtaOverride=on;if(on!==undefined)rides?.setCarGtaPhysics(on)},
      cycleLight(){carHeadlight=nextHeadlightMode(carHeadlight);carHeadlightManual=true;return carHeadlight},
      setHeadlight(mode:TwoWheelHeadlightMode){carHeadlight=mode;carHeadlightManual=true;return carHeadlight},
    },
    boat:{
      get light(){return rides?.boatLightProbe()?.lit??false},
      toggleLight(){const lit=rides?.toggleBoatLight(env.night)??false;boatLightCached=lit;boatLightDirty=false;boatLightNightPrev=env.night>.12;return lit},
      setLight(on:boolean|null){const res=rides?.setBoatLight(on)??null;boatLightDirty=true;return res},
      probe(){return rides?.boatLightProbe()??null},
    },
    get geoHeld(){return held},releaseDrive(){external=null},
    shop:{
      open:(shopId:string,tab?:string)=>shopOverlay?.openShop(shopId,tab),
      openService:(shopId:string)=>shopOverlay?.openServiceBay(shopId),
      openWardrobe:()=>openSafeWardrobe(),
      openGarage:()=>shopOverlay?.openGarage(),
      close:(reason?:ShopCloseReason)=>shopOverlay?.close(reason),
      isOpen:()=>shopOverlay?.isOpen(),
      triggerInteract:()=>interactArbiter.trigger(),
      getInteractDecision:()=>interactArbiter.getLastDecision(),
      getShowroomStands:()=>showroomBikes.map(item=>({
        id:item.stand.id,
        modelId:item.stand.modelId,
        visible:item.mesh.visible,
        snapped:item.snapped,
        pos:item.mesh.position.toArray(),
        yaw:item.mesh.rotation.y,
        paintColor:item.mesh.userData.paintColor as number|undefined,
      })),
      ringsVisible:()=>shopHintGroup.visible&&shopRings.some(item=>item.ring.visible),
      showcaseVisible:()=>shopEbikeShowcaseRig.root.visible,
    },
    outfit:{
      getSnapshot:()=>outfitController.getSnapshot(),
      setPreview:(equipped:EquippedOutfit|null)=>outfitController.setPreview(equipped),
      setRidingEbike:(riding:boolean)=>outfitController.setRidingEbike(riding),
    },
    garage:{
      summon:(vehicleId?:string)=>summonPersonalWithToast(vehicleId),
      spawnAtBay:(shopId:string,vehicleId:string)=>rides?.spawnPersonalBikeAtBay(shopId,vehicleId)??false,
      refreshVisual:(vehicleId:string)=>rides?.refreshPersonalBikeVisual(vehicleId)??false,
      startTestRide:(shopId:string,modelId:PersonalEbikeModelId)=>rides?.startTestRide(shopId,modelId)??{ok:false,code:'INVALID_SHOP'},
      endTestRide:(reason:'timeout'|'out_of_bounds'|'user'|'dismount_far'|'mode_switch'|'purchase'='user')=>{finishActiveTestRide(reason)},
    },
    syncObstacleVolume:(spec:ObstacleVolumeSpec)=>guarded('walk:obstacle',()=>sim.syncObstacleVolume(spec),undefined),
    setObstacleBoxes:(id:string,boxes:readonly ObstacleBox[],origin:readonly [number,number,number]=[0,0,0],rotationY=0)=>guarded('walk:obstacle',()=>sim.syncObstacleVolume({id,origin,rotationY,boxes}),undefined),
    removeObstacleVolume:(id:string)=>guarded('walk:obstacle',()=>sim.removeObstacleVolume(id),undefined),
    getObstacleVolumeIds:()=>sim.getObstacleVolumeIds(),
    get figure(){return figure},
    setDrinksBridge(bridge:{getCandidate():DrinksInteractCandidate|null;interact():boolean}|null){drinksBridge=bridge},
    setTrafficDuty(ctrl:TrafficDutyController|null){trafficDutyRef=ctrl},
    setTrafficVolunteerMode(on:boolean){
      document.body.dataset.tdDutyActive=on?'1':'0'
      if(on){
        document.body.dataset.duty='active'
        combat.stop()
        cancelSmokeForDuty(true)
      }else{
        delete document.body.dataset.duty
      }
      if(trafficVolunteerActive===on)return
      trafficVolunteerActive=on
      syncWalkOutfit()
    },
    setDutyGear(gear:{hasWhistle:boolean;hasFlag:boolean}){
      dutyGearState={hasWhistle:Boolean(gear.hasWhistle),hasFlag:Boolean(gear.hasFlag)}
      const hasAny=dutyGearState.hasWhistle||dutyGearState.hasFlag
      if(!dutyGearState.hasFlag){dutyFlagHoldMode=null;dutyFlagHoldTimer=0}
      dutyProps.setWhistleVisible(dutyGearState.hasWhistle)
      dutyProps.setWhistleAlwaysAtMouth(dutyGearState.hasWhistle)
      dutyProps.setFlagVisible(dutyGearState.hasFlag)
      dutyProps.setFlagMode(dutyGearState.hasFlag?'idle':'stowed')
      dutyProps.setPrinterVisible(hasAny)
      dutyProps.setPrinterMode(hasAny?'holstered':'hidden')
      if(!hasAny)dutyProps.clearHandSlip()
      dutyProps.update(0)
    },
    setWhistleAlwaysAtMouth(alwaysAtMouth:boolean){
      dutyProps.setWhistleAlwaysAtMouth(alwaysAtMouth)
      dutyProps.update(0)
    },
    playDutyGesture(kind:'whistle'|'flag_stop'|'flag_go'){
      const key=kind==='whistle'?'duty_whistle':kind==='flag_stop'?'duty_flag_stop':'duty_flag_pass'
      const def=dutyEmoteByKey(key)
      if(def&&canEmote())emote.play(def.id)
      if(kind==='whistle'){
        dutyProps.setWhistleAlwaysAtMouth(true)
        dutyProps.triggerWhistlePulse()
        dutyProps.setWhistleBlowing(true)
      }else{
        const mode=kind==='flag_stop'?'stop':'pass'
        dutyFlagHoldMode=mode
        dutyFlagHoldTimer=1.5
        dutyProps.setWhistleBlowing(false)
        if(!dutyProps.isFlagSuppressedByTicket())dutyProps.setFlagMode(mode)
      }
      dutyProps.update(0)
    },
    clampPosition(pos:{x:number;y:number;z:number}){
      guarded('walk:clampPosition',()=>{
      if(!active||rides?.boat)return
      const cur=sim.body.translation()
      const target={x:pos.x,y:Number.isFinite(pos.y)?pos.y+cfg.height/2:cur.y,z:pos.z}
      const footY=target.y-cfg.height/2
      const jumped=Math.hypot(target.x-cur.x,target.z-cur.z)>0.5||Math.abs(target.y-cur.y)>0.5
      sim.sync(target.x,target.z)
      // sync() may itself lock the World (its own safeStep returns false instead of throwing).
      if(sim.locked)return
      sim.body.setTranslation(target,true);sim.body.setNextKinematicTranslation(target)
      if(!sim.safeStep('clampPosition')&&sim.locked)return
      safe.set(target.x,target.y,target.z);figure.position.set(target.x,footY,target.z)
      vx=vz=velocity=0;coyoteTimer=0;jumpTimer=0;jumpStage='none'
      if(rides?.car||rides?.bike){
        rides.stop()
        rides.park(figure.position)
      }
      if(jumped)resetPoseSpeed()
      },undefined)
    },
    dutyPropsHandle:dutyProps,
    getDutyPropsHandle:()=>dutyProps,
    dutyProps:{getProbe:()=>dutyProps.getProbe()},
    ticketHandover,
    knockdown:{
      // 同步入口只给验收脚本和调试面板；游戏内其他系统用 playerCommands.knockdown 排队。
      trigger:(kind:Parameters<typeof triggerKnockdown>[0],dir:Parameters<typeof triggerKnockdown>[1],severity?:number,opts?:Parameters<typeof triggerKnockdown>[3])=>
        withOwner('player',()=>triggerKnockdownCommand(kind,dir,severity,opts)),
      triggerSlip:(opts?:BikeSlipKnockdownOptions)=>triggerBikeSlipKnockdownAction(opts),
      isDown:isKnockdownDown,
      getSnapshot:()=>knockdown.getSnapshot(),
      mash:()=>knockdown.recordRecoverMash(),
      forceRise:(instant?:boolean)=>knockdown.forceRise(instant),
    },
    // IDOK-226：拍照模式的「动作」键借用同一只表情轮盘。
    emotes:wheel,
    triggerBikeSlipKnockdown:triggerBikeSlipKnockdownAction,
    get yaw(){return yaw},get pitch(){return pitch},
    /** Continue walking from an exact pose (seamless scene swap): no spawn search, no stream wait, no camera snap-back. */
    resumeAt(x:number,footY:number,z:number,heading:number,tilt=cfg.pitch){
      return guarded('walk:resumeAt',()=>{
      if(!active)return false
      sim.sync(x,z)
      if(sim.locked)return false
      // The caller's foot is the walk line; settle the capsule down onto it from just above, or on a ramp it starts
      // embedded (~0.1 m) and pops out mid-stairs a few seconds later.
      const lift=.3,at={x,y:footY+cfg.height/2+lift,z}
      sim.body.setTranslation(at,true);sim.body.setNextKinematicTranslation(at)
      // A step that locks the World returns false instead of throwing: stop before touching Rapier again.
      if(!sim.safeStep('settle:lift')&&sim.locked)return false
      sim.controller.computeColliderMovement(sim.capsule,{x:0,y:-lift-.05,z:0});at.y+=sim.controller.computedMovement().y
      sim.body.setTranslation(at,true);sim.body.setNextKinematicTranslation(at)
      if(!sim.safeStep('settle:land')&&sim.locked)return false
      safe.set(at.x,at.y,at.z);resetMotion()
      held=false;external=null;yaw=heading;pitch=tilt;facing=yaw+avatar.yaw;figure.rotation.y=facing
      firstPersonHidden=false;figure.visible=true;restoreFootLocomotion(avatar.clips.idle);follow(0,true)
      return true
      },false)
    },
    /** 0 = normal camera, 1 = first person; null hands the camera back to the view-mode setting. */
    setViewBlend(value:number|null){viewBlend=value===null?null:THREE.MathUtils.clamp(value,0,1)},
    hold(on:boolean){held=on;external=null;if(on){rides?.stop();vx=vz=0}},face(heading:number,tilt=cfg.pitch){yaw=heading;pitch=tilt;if(active)guarded('walk:face',()=>follow(0,true),undefined)},showFigure(on:boolean){figure.visible=on&&active},
    // 运载无人机挂上「我自己」：把步行角色直接吊到机腹下。RC 期间物理累加器被冻结（piloting），
    // 所以每帧 setTranslation 不会被重力拉回；follow() 会照常把 figure 同步到这个位置。
    carry(at:{x:number;y:number;z:number}|null){
      guarded('drone:carry',()=>{
      if(at){
        const p={x:at.x,y:at.y+cfg.height/2,z:at.z}
        sim.body.setTranslation(p,true);sim.body.setNextKinematicTranslation(p)
        if(!sim.safeStep('drone:carry')&&sim.locked)return
        velocity=0;vx=vz=0;resetWalkClock()
        figure.visible=true
        figure.position.set(at.x,at.y,at.z)
      }else{
        velocity=0;vx=vz=0;resetWalkClock()
        resetMotion()
      }
      },undefined)
    },
    // IDOK-182: 右手挂点给相机用（axis-aligned，-Z 朝前）；没有骨骼时回落到 figure 本身。
    handAnchor(){return avatarRig.attachmentAt?.('hand_r')??figure.getObjectByName('hand_r')??figure},
    waterSightBlocked:(eye:THREE.Vector3,water:THREE.Vector3)=>sim.locked?false:sim.guardTrap('walk:waterSight',()=>sim.pathBlocked(eye.x,eye.z,water.x,water.z,eye.y,water.y+.1),false),
    raycastObstacle:verify?(x:number,y:number|undefined,z:number,dx:number,dy:number,dz:number,maxDist=160)=>{
      sim.sync(x,z)
      const footY=sim.body.translation().y-cfg.height/2
      const baseY=y??((supportAt(x,z,footY)?.y??footY)+.55)
      return sim.raycastObstacle(x,baseY,z,dx,dy,dz,maxDist)
    }:undefined,
    pavementAt:verify?(x:number,z:number)=>Boolean(rides?.pavement(x,z)):undefined,
    insideHouseAt:verify?(x:number,z:number,y?:number)=>sim.insideHouse(x,z,y):undefined,
    // IDOK-188: 持机时把右手抬到胸前；aim 是相对脊柱的身体坐标偏移（米），现场微调用。
    setCameraHold(on:boolean,pose?:{aim?:{forward?:number;up?:number;side?:number}}){
      cameraHold=on
      if(pose?.aim)holdAim={...holdAim,...pose.aim}
    },
    cameraHoldPose(pose?:{aim?:{forward?:number;up?:number;side?:number}}){
      if(pose?.aim)holdAim={...holdAim,...pose.aim}
      figure.getObjectByName('hand_r')?.getWorldPosition(holdEffector)
      return {aim:{...holdAim},blend:camHoldBlend,hand:[holdEffector.x,holdEffector.y,holdEffector.z],target:[holdTarget.x,holdTarget.y,holdTarget.z]}
    },
    lastEnterFailure(){return lastEnterFailureCause},
    isSafeToPersistSpot(opts?:{requireGrounded?:boolean}){
      return guarded('walk:persistSpot',()=>{
      if(!active||sim.locked||held||rides?.boat||crashSession||standUpSession||pickupSession||knockdown.isDown||combat.f.down)return false
      const p=sim.getCachedBodyPose()
      const footY=p.y-cfg.height/2
      const terrain=sim.surface(p.x,p.z,'ground')
      const inUnderground=openWellAt(p.x,p.z,footY)
        || underpassFloor(manifest.groundCutouts,manifest.shizijieUnderpass,p.x,p.z,footY)!==undefined
        || (terrain!==null&&terrain!==undefined&&footY<terrain.y-1.6)
      const wet=sim.wet(p.x,p.z)&&!sim.surface(p.x,p.z,'deck',footY+.6,1.6)&&!sim.surface(p.x,p.z,'landmark',footY+.6,1.6)
      const insideHouse=sim.insideHouse(p.x,p.z,footY+.4)
      const blocked=sim.overlaps('building')||sim.overlaps('peak')
      return shouldPersistSpot({
        x:p.x,
        z:p.z,
        isIndoor:false,
        grounded:opts?.requireGrounded===false?true:grounded,
        wet,
        insideHouse,
        blocked,
        inUnderground,
      })
      },false)
    },
    /** The vehicle being ridden, as street traffic has to get around it. */
    get roadBlocker(){
      const {x,y,z}=rides?.boat?.position??sim.getCachedBodyPose(),car=!!rides?.car
      blockerOut.x=x;blockerOut.y=y;blockerOut.z=z;blockerOut.yaw=rides?.heading??0
      blockerOut.halfWidth=car?.86*CAR_SCALE:.4;blockerOut.halfLength=car?2.12*CAR_SCALE:.85
      return blockerOut
    },
    /** The physics World is locked for this session (wasm trap): landings cannot succeed until the page reloads. */
    get physicsLocked(){return sim.locked},
    get position(){const pos=rides?.boat?.position??sim.getCachedBodyPose();return posOut.set(pos.x,pos.y,pos.z)},
    get footPosition(){const pos=rides?.boat?.position??sim.getCachedBodyPose();return footOut.set(pos.x,rides?.boat?pos.y:pos.y-cfg.height/2,pos.z)}}
}
