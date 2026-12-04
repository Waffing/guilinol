import {SignalPlan,type SignalState} from './signals.ts'
import {axleHeight,contactPose} from './lane-surface.ts'
import {approachSpeed,cornerLean,cornerLeg,cornerPose,cornerSpeed,type CornerPose} from './corner-path.ts'
import {busPathIntrusion,getActiveBusSolids,nearStatic,resolveContact,staticSolids,pickups,type Solid} from './contact.ts'
import {CAR_SCALE} from '../drive/scale.ts'
import {NOTICE,SLOW_BUS_SPEED,SLOW_BUS_RESUME,SIDE_ROOM,STANDING_FOR,STANDING_SPEED,WAIT_GAP,spanOf,wayFree,waysPast,type Blocker,type Frame,type Overtake,type Span} from './overtake.ts'
import {stepKnock,type Knock,type Pose} from './knock.ts'
import {bayBehind,canRoute,clearance,engaged,passage,retreatTrack,type Corridor,type Profile} from './narrow.ts'
import {clampOutsideShizijieNoPedZone,isInShizijieNoPedZone,isNearShizijiePrecinct,segmentHitsShizijieNoPedZone} from '../shizijie-zone.ts'
import {QUIET_ZONES,QUIET_ZONE_BUFFER_M,isPointInQuietZone,normalizeQuietZones,segmentHitsQuietZone,type QuietZonePolygon} from '../game/quiet-zones.ts'
import {
  computeStreetQuota,
  sampleCityTide,
  sampleSpatialHeat,
  stepSmoothedValue,
  type CityWeather,
} from './city-flow-profile.ts'
export type Node = {id:number,x:number,y:number,z:number}
type Crossing={osm:[string,number],bars:number,points:[number,number][],width:number}
export type Lane = {id:number,from:number,to:number,offset:number,width?:number,kind:'motor'|'bus'|'nonmotor',speedKmh:number,cls?:string,street?:string,npcWalks?:number[][],pedProfiles?:Profile[],pedCrossings?:Crossing[],heights?:number[],floor?:string,layerUnsure?:1,gradeSeparated?:string,oneway?:boolean}
type Phase = {lanes:number[],green:number,yellow:number}
type Signal={node:number,group:number,offset:number,phases:Phase[]}
export type PedSignalControl={signalNode:number,conflictMask:number}
export type Graph = {nodes:Node[],lanes:Lane[],walks:[number,number,number,number?,number[]?][],signals:Signal[],quiet?:readonly QuietZonePolygon[]}
export type SurfaceLookup = (x:number,z:number)=>readonly number[]|undefined
export type Track = Lane & {
  start:Node,end:Node,dx:number,dz:number,yaw:number,length:number,walk:boolean,
  corridor?:Corridor,
  link?:Crossing,painted?:boolean,nextLink?:Track,pedSignal?:PedSignalControl,
  inQuietZone?:boolean,nearQuietZone?:boolean,
  virtual?:boolean,sourceLaneId?:number,
  outwardSign?:1|-1,dodgeMin?:number,dodgeMax?:number,tightEdge?:boolean,
  surfaceState?:'pending'|'ok'|'rejected',suspectVerge?:boolean,pairTrack?:Track,roams?:boolean,roamCheckedAt?:number,
  walkGraph?:boolean,alleySynth?:boolean,nextSurfaceCheckAt?:number,
  origStartX?:number,origStartZ?:number,origEndX?:number,origEndZ?:number,
  junctionGroup?:number,isJunctionInternal?:boolean,signalControlled?:boolean,stopLineDist:number,downstreamSignalTrack?:Track,
}
type MotorSeg = {id:number,cls?:string,street?:string,ax:number,az:number,bx:number,bz:number,dx:number,dz:number,len:number,halfW:number,active:boolean}
const MOTOR_CLEARANCE=.45
const MEDIAN_HALF_SPAN=10
const WALK_MIN_LEN=2
// IDOK-731: rounded corners. Radius aimed for, longest leg either side of the node, sideways acceleration
// allowed through the turn, braking towards it, and the slowest a turn ever asks for.
const CORNER_RADIUS={car:7,scooter:4}
const CORNER_MAX_LEG={car:9,scooter:5}
const CORNER_LATERAL={car:2.2,scooter:1.8}
const CORNER_BRAKE=2
const CORNER_MIN_SPEED=2.5
const CORNER_LEAN_RATE=5
/** Leg shares tried while the rounded corner would leave the drawn road or touch a quiet zone. */
const CORNER_SHRINK=[1,.6,.35]
const CORNER_RECHECK_S=5
type CornerLegs={legA:number,legB:number,radius:number,checkAt:number}
const turnBy=(from:number,to:number)=>Math.atan2(Math.sin(to-from),Math.cos(to-from))
/** A surface vehicles must not be drawn on: pavement, verge or plaza without carriageway or cycle track. */
const offRoad=(kinds:readonly number[]|undefined)=>!!kinds&&kinds.length>0&&(kinds.includes(1)||kinds.includes(4)||kinds.includes(6))&&!kinds.includes(0)&&!kinds.includes(5)
// IDOK-654: a street's whole quota of walkers used to land on the one 2 m scrap of pavement left of it.
const WALK_MIN_ROAM=8
const ROAM_RETRY_S=4
const WALK_EDGE_KEEP=.45
const isSafeWalkSurface=(kinds:readonly number[])=>(kinds.includes(1)||kinds.includes(6))&&!kinds.includes(0)&&!kinds.includes(5)
const isVergeSurface=(kinds:readonly number[])=>kinds.includes(4)&&!kinds.includes(1)&&!kinds.includes(6)
export type TrafficViolation =
  | 'none'
  | 'no_helmet'
  | 'ebike_overload'
  | 'bike_double'
  | 'wrong_way'
  | 'illegal_mod'
  | 'red_light_run'
  | 'sidewalk_riding'
export type ActiveTrafficViolation = Exclude<TrafficViolation, 'none'>
export const ALL_ACTIVE_TRAFFIC_VIOLATIONS: readonly ActiveTrafficViolation[] = Object.freeze([
  'no_helmet',
  'ebike_overload',
  'bike_double',
  'wrong_way',
  'illegal_mod',
  'red_light_run',
  'sidewalk_riding',
])
export const TRAFFIC_VIOLATION_BITS: Readonly<Record<ActiveTrafficViolation, number>> = Object.freeze({
  no_helmet: 1 << 0,
  ebike_overload: 1 << 1,
  bike_double: 1 << 2,
  wrong_way: 1 << 3,
  illegal_mod: 1 << 4,
  red_light_run: 1 << 5,
  sidewalk_riding: 1 << 6,
})
export type NpcLaneRuleKind = 'sidewalk' | 'nonmotor' | 'motor'
export type LaneEncroachmentKind =
  | 'none'
  | 'scooter_on_sidewalk'
  | 'scooter_on_motor_lane'
  | 'pedestrian_jaywalk'
  | 'car_edge_encroach'
export type SecondaryTrafficViolation = Exclude<ActiveTrafficViolation, 'no_helmet'>
export interface TrafficViolationPolicy {
  /** 全城三道守规基准率（默认 0.95；余下 0.05 为越界/不规范借道）。 */
  laneComplianceRate?: number
  /** 全城/区域非机动车总体违规率（默认 0.60；交警剧情模式可动态上调）。 */
  nonmotorViolationRate?: number
  /** 违规非机动车中包含未戴头盔（no_helmet）的条件概率（默认 0.80）。 */
  noHelmetGivenViolatorRate?: number
  /** 违规非机动车叠加 2 项及以上违章的概率（默认 0.45）。 */
  multiViolationStackRate?: number
  /** 是否允许生成 sidewalk_riding（走人行道）违规；常态全城默认 true，解放桥非剧情默认 false。 */
  allowSidewalkRiding?: boolean
  /** 在次级违章池中为 sidewalk_riding 额外加权（>0 时在非越界槽也可叠加生成，供剧情模式使用）。 */
  sidewalkRidingWeight?: number
  /** 允许逆行（默认 true）。 */
  allowWrongWay?: boolean
  /** 允许闯红灯（默认仅在信号灯路口启用）。 */
  allowRedLightRun?: boolean
  /** 越界非机动车中走人行道的比例（余下走机动车道；默认 0.60）。 */
  sidewalkShareInEncroach?: number
  /** 次级违章相对权重覆写（不含 no_helmet）。 */
  secondaryWeights?: Partial<Record<SecondaryTrafficViolation, number>>
}
export interface DutyStoryOverrideConfig extends TrafficViolationPolicy {
  /** 是否激活交警剧情覆盖模式（默认 true）。 */
  active?: boolean
  /** 区域期望机动车数量覆盖。 */
  desiredCars?: number
  /** 区域期望非机动车数量覆盖。 */
  desiredScooters?: number
  /** 区域违规车辆占总车流上限覆盖（例如剧情模式设 1.0）。 */
  maxViolatorRatio?: number
  /** 区域并发未开单违规车上限覆盖。 */
  maxConcurrentViolators?: number
  /** 开单后违规车刷新冷却时间覆盖（秒）。 */
  violatorCooldownSec?: number
  /** 兼容旧版权重表覆写。 */
  weights?: DutyViolationWeights
}
export interface ActorViolationSnapshot {
  actor: Actor
  actorId: string
  kind: Actor['kind']
  vehicleSubtype: VehicleSubtype | undefined
  violation: TrafficViolation
  violations: ActiveTrafficViolation[]
  violationMask: number
  hasNoHelmet: boolean
  hasSidewalkRiding: boolean
  laneCompliant: boolean
  encroachmentKind: LaneEncroachmentKind
  cited: boolean
  dutyState: DutyBehaviorState
  x: number
  y: number
  z: number
  yaw: number
  speed: number
  headingX: number
  headingZ: number
}
export type VehicleSubtype = 'ebike' | 'bicycle'
export type DutyViolationWeights = Partial<Record<TrafficViolation, number>>
export type HitSeverity = 'light' | 'medium' | 'heavy'
export type DutyBehaviorState =
  | 'normal'
  | 'fleeing'
  | 'evading'
  | 'pulling_over'
  | 'pulled_over'
  | 'halted'
  | 'leaving_with_ticket'
export type ActorHandSide = 'right' | 'left'
export type BlinkerMode = 'none' | 'right' | 'hazard'
export interface ViolatorPulledOverEvent {
  actor: Actor
  actorId: string
  pos: Position
  localZ: number | null
  side: 'north' | 'south' | 'unknown'
  time: number
}
export type ViolatorPulledOverCallback = (event: ViolatorPulledOverEvent) => void
export interface TicketReceivedEvent {
  actor: Actor
  actorId: string
  ticketId: string
  handBone?: unknown
  ticketObject?: unknown
  time: number
}
export type TicketReceivedCallback = (event: TicketReceivedEvent) => void
export interface ReceiveTicketOptions {
  ticketId?: string
  slowDurationSec?: number
  handBone?: unknown
  ticketObject?: unknown
  /** Which rider hand receives/holds the ticket (defaults to 'right'; supports 'left' for nearest-hand handover). */
  handSide?: ActorHandSide
  /** Allows traffic-duty handover bridge to complete ticket-received animation/departure after ledger marks actor.cited=true. */
  allowAlreadyCited?: boolean
}
export interface ActorLifecycleEvent {
  type: 'spawn' | 'despawn'
  actor: Actor
  actorId: string
  kind: Actor['kind']
  pos: Position
  bridgeEndDistM: number
  playerDistM: number | null
  cameraDistM: number | null
  inFrustum: boolean
  time: number
}
export type ActorLifecycleCallback = (event: ActorLifecycleEvent) => void
export interface DutyHiddenLifecycleConfig {
  /** Minimum distance along lane beyond bridge ends for any spawn or recycle (m, e.g. 60). */
  minBridgeEndDistM: number
  /** Minimum horizontal distance from player/officer at spawn or recycle moment (m, e.g. 90). */
  minPlayerDistM: number
  /** Frustum exclusion distance: 0 spawns & 0 recycles inside frustum within this range (m, e.g. 120). */
  frustumMinDistM: number
  /** Signed distance beyond nearest bridge end (>0 outside bridge along approach, <=0 on bridge deck). */
  bridgeEndDistance: (pos: Position) => number
  /** Restricts spawn tracks by heading so vehicles enter from approaches toward the bridge. */
  canSpawnOnTrack?: (track: Track, wrongWay: boolean) => boolean
  /** Minimum longitudinal headway (m) between same-direction cars when spawning on hidden approaches. */
  minCarHeadwayM?: number
  /** Minimum longitudinal headway (m) between same-direction scooters when spawning on hidden approaches. */
  minScooterHeadwayM?: number
}
export interface ReceiveTicketResult {
  ok: boolean
  reason?: 'not_found' | 'already_cited'
  actor?: Actor
  actorId?: string
  ticketId?: string
}
export function hitSeverityToNumber(severity: HitSeverity): number {
  return severity === 'heavy' ? 0.95 : severity === 'medium' ? 0.65 : 0.35
}
export interface PlayerHitEvent {
  severity: HitSeverity
  /** Normalized 0..1 impact intensity compatible with `walk/knockdown.ts` `triggerKnockdown()`. */
  severityScore: number
  dir: {x: number; z: number}
  speed: number
  /** Impact speed in km/h (strictly capped <= 25 km/h). */
  speedKmh: number
  honkedBeforeHit: boolean
  actor: Actor
}
export type PlayerHitCallback = (severity: HitSeverity, dir: {x: number; z: number}, event: PlayerHitEvent) => void
export interface PlayerHornEvent {
  actor: Actor
  dist: number
  speed: number
  time: number
}
export type PlayerHornCallback = (event: PlayerHornEvent) => void
export type DutyCrossSectionZone = 'sidewalk' | 'nonmotor' | 'motor' | 'off_bridge'
export interface DutyOfficerContext {
  pos: Position
  active: boolean
  yaw?: number
  /** True when player is sprinting/running; false when walking calmly; undefined auto-infers from position delta. */
  running?: boolean
  /** Optional explicit cross-section zone override. */
  zone?: DutyCrossSectionZone
}
export interface WhistleFlagHaltResult {
  affected: number
  halted: Actor[]
  fled: Actor[]
}
export type DutyZoneConfig = {
  id?:string
  center:{x:number,z:number}
  radius:number
  weights?:DutyViolationWeights
  desiredCars?:number
  desiredScooters?:number
}
export type DutyTrafficConfig = {
  active:boolean
  /** When true, spawns cars & scooters ONLY inside configured duty zones (independent of citywide street traffic). */
  dutyOnly?:boolean
  center?:{x:number,z:number}
  radius?:number
  zones?:readonly DutyZoneConfig[]
  weights?:DutyViolationWeights
  twoWheelShare?:number
  desiredCars?:number
  desiredScooters?:number
  /** Hard cap on active violators as a fraction of total active bridge vehicles (e.g. 0.15). */
  maxViolatorRatio?:number
  /** Hard cap on simultaneous uncited violators (e.g. 2). */
  maxConcurrentViolators?:number
  /** Minimum cooldown in seconds after catching/citing a violator before spawning the next violator (e.g. 20). */
  violatorCooldownSec?:number
  /** Optional bridge cross-section classifier for enforcing sidewalk/nonmotor immunity from car hits. */
  classifyOfficerZone?:(pos:Position)=>DutyCrossSectionZone
  /** Optional runtime cross-section clamp keeping scooters in black nonmotor lanes and cars in motor lanes. */
  constrainActorPosition?:(actor:Actor)=>void
  /** Optional bridge pull-over target solver mapping an actor onto the outer non-motor curb (±15.2m). */
  computePullOverTarget?:(actor:Actor)=>{targetDodge:number;targetLocalZ:number}
  /** Optional off-bridge hidden spawn/recycle lifecycle gate (r8-1). */
  hiddenLifecycle?:DutyHiddenLifecycleConfig
  /** Optional runtime violation & compliance policy overrides. */
  policy?:TrafficViolationPolicy
  /** Optional dynamic story-mode override (density, sidewalk_riding, violation rate). */
  storyOverride?:DutyStoryOverrideConfig|null
}
function trackHeight(track:Track,dist:number){
  if(track.floor)return axleHeight(track,dist)
  const fraction=Math.min(1,Math.max(0,dist/track.length)), heights=track.heights
  if(!heights)return track.start.y+(track.end.y-track.start.y)*fraction
  let lo=0,hi=heights.length/2-1
  while(hi-lo>1){const mid=(lo+hi)>>>1;if(heights[mid*2]<=fraction)lo=mid;else hi=mid}
  const index=lo*2
  return heights[index+1]+(heights[index+3]-heights[index+1])*(fraction-heights[index])/(heights[index+2]-heights[index])
}
export const WALK_OFFSET=.32
export type Actor = {
  id?:string
  pitch?:number,roll?:number,arrived?:boolean,
  track:Track,dist:number,speed:number,pace?:number,kind:'car'|'scooter'|'person',down:number,dodge:number,
  x:number,y:number,z:number,yaw:number,scale:number,leaving:boolean,halfWidth:number,halfLength:number,height:number,
  holdUntil?:number,waitingFor?:Actor,waitingSince?:number,waitingAtGate?:boolean,waitingForSignal?:boolean,squeeze?:number,backing?:boolean,
  violation?:TrafficViolation,violations?:ActiveTrafficViolation[],violationMask?:number,vehicleSubtype?:VehicleSubtype,stoppedUntil?:number,cited?:boolean,
  laneCompliant?:boolean,encroachmentKind?:LaneEncroachmentKind,encroachOffset?:number,
  wrongWay?:boolean,redLightActive?:boolean,redLightTrailDist?:number,
  dutyState?:DutyBehaviorState,fleeUntil?:number,haltedByDuty?:boolean,brakingForOfficer?:boolean,lastPlayerHitAt?:number,
  honkingForOfficer?:boolean,lastHornAt?:number,hornCount?:number,officerWarningSince?:number,
  blinker?:BlinkerMode,lookAtOfficer?:boolean,
  pullOverTargetDodge?:number,pullOverTargetLocalZ?:number,pullOverStopDurationSec?:number,pullOverNotified?:boolean,
  whistleSlowUntil?:number,
  ticketReceived?:boolean,holdingReceipt?:boolean,heldTicketId?:string,heldTicketHandSide?:ActorHandSide,ticketReceivedAt?:number,
  ticketReceiveAnimUntil?:number,ticketReceiveAnimDuration?:number,ticketReceiveAnimActive?:boolean,ticketReceiveAnimElapsed?:number,
  postTicketSlowUntil?:number,
  ghostPassUntil?:number,
  headOnPass?:{other:Actor;dir:1|-1},
  /** IDOK-676: lane side a fleeing rider keeps to; whether it stands for the officer; whether `dodge` carries `encroachOffset` (pulled over). */
  fleeSide?:-1|1,officerHold?:boolean,encroachInDodge?:boolean,
  pendingRecycle?:boolean,recycleHeadingX?:number,recycleHeadingZ?:number,recycleSpeed?:number,
  spawnStreet?:string,
  softRetiring?:boolean,
  pedDwellTurn?:boolean,
  farSkipPhase?:number,
  /** IDOK-649: thrown by the player's car; see knock.ts. */
  knock?:Knock,
  /** IDOK-649: going around a standing vehicle; see overtake.ts. */
  overtake?:Overtake,overtakeCheckAt?:number,
  /** IDOK-733: realistic junction state (committed clearance, 30m exit pre-selection, physical unstick). */
  junctionCommitted?:number,
  junctionEntryTrack?:Track,
  waitingForBus?:boolean,
  plannedExit?:Track,
  plannedExitFrom?:number,
  unstickPriorityUntil?:number,
  unstickBackUntil?:number,
  onCrosswalk?:boolean,
  /** IDOK-753: a bus held up by this vehicle asks it to clear the bus path (set by bus/collision.ts, renewed each bus frame). */
  /** IDOK-731: the lane this vehicle turned in from (`cornerFrom`) onto `cornerInto`; curvature of the rounded corner it is on, if any; drawn body roll. */
  cornerFrom?:Track,cornerInto?:Track,cornerKappa?:number,lean?:number,
  yieldBus?:Solid,yieldBusTtl?:number,yieldBusSince?:number,yieldBest?:number,yieldBestAt?:number,yieldLastAt?:number,yieldAnchorX?:number,yieldAnchorZ?:number,
}
export type Position = {x:number,z:number,y:number}
export const MAX_ACTORS=100
export const MOBILE_ACTORS=56
export const FLOW_DESKTOP_ACTORS=148
export const FLOW_MOBILE_ACTORS=64
export interface CityFlowOptions {
  /** Enables spatial urban heat + 24h diurnal/weather tide + length-weighted street quotas. Default false. */
  enabled?:boolean
  /** Enables graph.walks pedestrian network activation (Step 1-B). Default false. */
  walkGraph?:boolean
  /** Initial world hour (0..24). */
  initialHour?:number
  /** Initial weather ('clear' | 'mist' | 'rain'). */
  initialWeather?:CityWeather
}
export interface CityFlowDiagnostics {
  enabled:boolean
  walkGraphEnabled:boolean
  hour:number
  weather:CityWeather
  motorTide:number
  pedTide:number
  scooterShare:number
  pedSpeedFactor:number
  actorLimit:number
  walkGraphAccepted:number
  walkGraphRejected:number
  walkGraphPending:number
  softRetiredCount:number
}
export const MAX_PLAYER_HIT_SPEED_KMH=25
export const WHISTLE_FLEE_SURRENDER_PROB=0.4
export const CITY_LANE_COMPLIANCE_RATE=0.95
export const CITY_LANE_ENCROACHMENT_RATE=1-CITY_LANE_COMPLIANCE_RATE
export const CITY_NONMOTOR_VIOLATION_RATE=0.60
export const VIOLATOR_NO_HELMET_CONDITIONAL_RATE=0.80
export const MULTI_VIOLATION_STACK_PROB=0.45
export const SECONDARY_VIOLATION_STACK_PROB=0.28
export const OVERLOAD_NO_HELMET_STACK_PROB=VIOLATOR_NO_HELMET_CONDITIONAL_RATE
export const POST_TICKET_SLOW_DURATION_S=3.0
export const POST_TICKET_SLOW_MAX_SPEED_MS=2.2
/** How far the vehicle in front must pull ahead of the stop gap before one standing behind it moves up (m). */
const QUEUE_RESTART_GAP=.35
/** IDOK-753: moves tried by a vehicle clearing a bus path, as (along, aside) unit pairs; aside first, then back, then on. */
const YIELD_MOVES=[0,1,0,-1,-1,1,-1,-1,-1,0,1,0] as const
/** Seconds a vehicle keeps trying to clear a bus path before it fades out instead. */
const YIELD_GIVE_UP_S=7
/** A yielding vehicle that has not got this much (m) further out of the bus path within YIELD_STALL_S is boxed in. */
const YIELD_PROGRESS_M=.15,YIELD_STALL_S=3.5
const MAX_PLAYER_HIT_SPEED_MS=24.5/3.6
const HORN_WARN_DIST_M=26
const BRAKE_START_DIST_M=20
const HORN_IGNORE_GRACE_S=0.65
let nextActorUid=1
function ensureActorId(actor:Actor):string{
  if(!actor.id)actor.id=`actor_${nextActorUid++}`
  return actor.id
}
// IDOK-160: motor actors never appear inside the view frustum closer than this,
// except right after a cold start or teleport when the street is still empty.
export const VISIBLE_SPAWN_MIN=130
const WARMUP_S=1.2,TELEPORT=60
const DEFAULT_DUTY_CENTER={x:-168,z:40}
const DEFAULT_DUTY_RADIUS=240
const SHIZIJIE_MOD_SHOP={x:-779.4,z:-162.8}
const WRONG_WAY_LATERAL_OFFSET=-.55
const SCOOTER_SIDEWALK_ENCROACH_OFFSET=1.65
const SCOOTER_MOTOR_ENCROACH_OFFSET=-1.05
const CAR_EDGE_ENCROACH_OFFSET=.36
const DEFAULT_SECONDARY_WEIGHTS:Readonly<Record<SecondaryTrafficViolation,number>>=Object.freeze({
  ebike_overload:26,
  wrong_way:24,
  illegal_mod:22,
  bike_double:18,
  red_light_run:6,
  sidewalk_riding:0,
})
const PRIMARY_VIOLATION_ORDER:readonly ActiveTrafficViolation[]=Object.freeze([
  'ebike_overload',
  'bike_double',
  'illegal_mod',
  'sidewalk_riding',
  'wrong_way',
  'red_light_run',
  'no_helmet',
])
const DEFAULT_AMBIENT_WEIGHTS:Record<TrafficViolation,number>={
  none:40,no_helmet:20,ebike_overload:12,bike_double:8,illegal_mod:8,wrong_way:8,red_light_run:1,sidewalk_riding:3,
}
const DEFAULT_DUTY_WEIGHTS:Record<TrafficViolation,number>={
  none:40,no_helmet:20,ebike_overload:13,bike_double:8,illegal_mod:10,wrong_way:9,red_light_run:0,sidewalk_riding:0,
}
const distanceSq=(left:Position,right:Position)=>(left.x-right.x)**2+(left.y-right.y)**2+(left.z-right.z)**2

const actorOwners=new WeakMap<Actor,Traffic>()
let latestTrafficRef:WeakRef<Traffic>|undefined

export function getLatestTraffic():Traffic|undefined{
  return latestTrafficRef?.deref()
}

export function stopActor(actor:Actor,durationSec=4,traffic?:Traffic):boolean{
  const owner=traffic??actorOwners.get(actor)
  if(owner)return owner.stopActor(actor,durationSec)
  if(!actor||!Number.isFinite(durationSec)||durationSec<0)return false
  actor.holdUntil=Math.max(actor.holdUntil??0,performance.now()+durationSec*1000)
  actor.speed=0
  return true
}

function pointToSegmentDistSq(px:number,pz:number,ax:number,az:number,bx:number,bz:number){
  const dx=bx-ax,dz=bz-az,lenSq=dx*dx+dz*dz
  if(lenSq<1e-6)return (px-ax)**2+(pz-az)**2
  const t=Math.max(0,Math.min(1,((px-ax)*dx+(pz-az)*dz)/lenSq))
  return (px-ax-dx*t)**2+(pz-az-dz*t)**2
}

export function encodeViolationMask(
  violations: readonly (TrafficViolation | null | undefined)[] | null | undefined,
): number {
  if (!violations) return 0
  let mask = 0
  for (const v of violations) {
    if (!v || v === 'none') continue
    const bit = TRAFFIC_VIOLATION_BITS[v]
    if (bit) mask |= bit
  }
  return mask
}

export function decodeViolationMask(mask: number | null | undefined): ActiveTrafficViolation[] {
  if (!mask || !Number.isFinite(mask)) return []
  const list: ActiveTrafficViolation[] = []
  for (const v of PRIMARY_VIOLATION_ORDER) {
    if ((mask & TRAFFIC_VIOLATION_BITS[v]) !== 0) list.push(v)
  }
  return list
}

export function sortTrafficViolations(
  violations: readonly (TrafficViolation | null | undefined)[],
): ActiveTrafficViolation[] {
  const unique: ActiveTrafficViolation[] = []
  for (const v of violations) {
    if (!v || v === 'none' || !(v in TRAFFIC_VIOLATION_BITS) || unique.includes(v)) continue
    unique.push(v)
  }
  unique.sort((a, b) => PRIMARY_VIOLATION_ORDER.indexOf(a) - PRIMARY_VIOLATION_ORDER.indexOf(b))
  return unique
}

export function pickPrimaryViolation(
  violations: readonly (TrafficViolation | null | undefined)[] | null | undefined,
): TrafficViolation {
  if (!violations || violations.length === 0) return 'none'
  const sorted = sortTrafficViolations(violations)
  return sorted[0] ?? 'none'
}

export function getActorViolations(
  actor?: Pick<Actor, 'violation' | 'violations' | 'violationMask'> | null,
): ActiveTrafficViolation[] {
  if (!actor) return []
  const list: ActiveTrafficViolation[] = []
  if (Array.isArray(actor.violations)) {
    for (const v of actor.violations) {
      if (v && (v as string) !== 'none' && (v in TRAFFIC_VIOLATION_BITS) && !list.includes(v)) list.push(v)
    }
  }
  if (typeof actor.violationMask === 'number' && actor.violationMask > 0) {
    for (const v of decodeViolationMask(actor.violationMask)) {
      if (!list.includes(v)) list.push(v)
    }
  }
  if (actor.violation && actor.violation !== 'none' && (actor.violation in TRAFFIC_VIOLATION_BITS) && !list.includes(actor.violation)) {
    list.unshift(actor.violation)
  }
  return list
}

export function getActorViolationMask(
  actor?: Pick<Actor, 'violation' | 'violations' | 'violationMask'> | null,
): number {
  return encodeViolationMask(getActorViolations(actor))
}

export function actorHasViolation(
  actor: Pick<Actor, 'violation' | 'violations' | 'violationMask'> | null | undefined,
  target: ActiveTrafficViolation,
): boolean {
  if (!actor) return false
  if (typeof actor.violationMask === 'number') {
    const bit = TRAFFIC_VIOLATION_BITS[target]
    if ((actor.violationMask & bit) !== 0) return true
    if (actor.violation !== target && (!actor.violations || actor.violations.length === 0)) return false
  }
  if (actor.violation === target) return true
  if (Array.isArray(actor.violations)) {
    for (let i = 0; i < actor.violations.length; i++) {
      if (actor.violations[i] === target) return true
    }
  }
  return false
}

export function actorHasAnyViolation(
  actor: Pick<Actor, 'violation' | 'violations' | 'violationMask'> | null | undefined,
): boolean {
  if (!actor) return false
  if (typeof actor.violationMask === 'number' && actor.violationMask > 0) return true
  if (actor.violation && actor.violation !== 'none') return true
  if (Array.isArray(actor.violations)) {
    for (let i = 0; i < actor.violations.length; i++) {
      const v = actor.violations[i]
      if (v && (v as string) !== 'none') return true
    }
  }
  return false
}

export interface LaneComplianceSample {
  ruleKind: NpcLaneRuleKind
  laneCompliant: boolean
  encroachmentKind: LaneEncroachmentKind
  encroachOffset: number
}

export interface TwoWheelProfile {
  vehicleSubtype: VehicleSubtype
  violation: TrafficViolation
  violations: ActiveTrafficViolation[]
  violationMask: number
  laneCompliant: boolean
  encroachmentKind: LaneEncroachmentKind
  encroachOffset: number
}

function clamp01(v: number): number {
  return Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : 0
}

export function sampleNpcLaneCompliance(
  kind: 'person' | 'scooter' | 'car',
  random: () => number,
  policy?: TrafficViolationPolicy,
): LaneComplianceSample {
  const complianceRate = clamp01(policy?.laneComplianceRate ?? CITY_LANE_COMPLIANCE_RATE)
  const ruleKind: NpcLaneRuleKind = kind === 'person' ? 'sidewalk' : kind === 'scooter' ? 'nonmotor' : 'motor'
  if (random() < complianceRate) {
    return {ruleKind, laneCompliant: true, encroachmentKind: 'none', encroachOffset: 0}
  }
  if (kind === 'person') {
    return {ruleKind, laneCompliant: false, encroachmentKind: 'pedestrian_jaywalk', encroachOffset: 0}
  }
  if (kind === 'car') {
    return {ruleKind, laneCompliant: false, encroachmentKind: 'car_edge_encroach', encroachOffset: CAR_EDGE_ENCROACH_OFFSET}
  }
  const allowSidewalk = policy?.allowSidewalkRiding !== false
  const sidewalkShare = clamp01(policy?.sidewalkShareInEncroach ?? 0.6)
  if (allowSidewalk && random() < sidewalkShare) {
    return {ruleKind, laneCompliant: false, encroachmentKind: 'scooter_on_sidewalk', encroachOffset: SCOOTER_SIDEWALK_ENCROACH_OFFSET}
  }
  return {ruleKind, laneCompliant: false, encroachmentKind: 'scooter_on_motor_lane', encroachOffset: SCOOTER_MOTOR_ENCROACH_OFFSET}
}

function pickWeightedSecondary(
  pool: readonly {key: SecondaryTrafficViolation; weight: number}[],
  random: () => number,
): SecondaryTrafficViolation | undefined {
  let total = 0
  for (const item of pool) if (item.weight > 0) total += item.weight
  if (total <= 0) return undefined
  let roll = random() * total
  for (const item of pool) {
    if (item.weight <= 0) continue
    roll -= item.weight
    if (roll < 0) return item.key
  }
  for (let i = pool.length - 1; i >= 0; i--) {
    if (pool[i].weight > 0) return pool[i].key
  }
  return undefined
}

export function pickTwoWheelProfile(
  random: () => number,
  weights?: DutyViolationWeights,
  dutyActive = false,
  opts?: {
    allowWrongWay?: boolean
    nearModShop?: boolean
    approachingSignal?: boolean
    policy?: TrafficViolationPolicy
    storyOverride?: DutyStoryOverrideConfig | null
  },
): TwoWheelProfile {
  const story = opts?.storyOverride && opts.storyOverride.active !== false ? opts.storyOverride : undefined
  const policy = opts?.policy
  const effWeights = story?.weights ?? weights
  const complianceRate = clamp01(
    story?.laneComplianceRate ?? policy?.laneComplianceRate ?? CITY_LANE_COMPLIANCE_RATE,
  )
  const encroachRate = 1 - complianceRate

  const rateFromWeights = (w: DutyViolationWeights): number | undefined => {
    const wNone = Math.max(0, w.none ?? 0)
    let wActive = 0
    for (const k of ALL_ACTIVE_TRAFFIC_VIOLATIONS) wActive += Math.max(0, w[k] ?? 0)
    const sum = wNone + wActive
    return sum > 0 ? clamp01(wActive / sum) : undefined
  }
  let violationRate: number
  if (story?.nonmotorViolationRate !== undefined) {
    violationRate = clamp01(story.nonmotorViolationRate)
  } else if (story?.weights) {
    violationRate = rateFromWeights(story.weights) ?? CITY_NONMOTOR_VIOLATION_RATE
  } else if (policy?.nonmotorViolationRate !== undefined) {
    violationRate = clamp01(policy.nonmotorViolationRate)
  } else if (weights) {
    violationRate = rateFromWeights(weights) ?? CITY_NONMOTOR_VIOLATION_RATE
  } else {
    violationRate = CITY_NONMOTOR_VIOLATION_RATE
  }

  const noHelmetRate = clamp01(
    story?.noHelmetGivenViolatorRate ??
      policy?.noHelmetGivenViolatorRate ??
      VIOLATOR_NO_HELMET_CONDITIONAL_RATE,
  )
  const stackRate = clamp01(
    story?.multiViolationStackRate ?? policy?.multiViolationStackRate ?? MULTI_VIOLATION_STACK_PROB,
  )
  const allowWrongWay =
    opts?.allowWrongWay !== false &&
    story?.allowWrongWay !== false &&
    policy?.allowWrongWay !== false
  const allowRedLightRun =
    story?.allowRedLightRun ??
    policy?.allowRedLightRun ??
    (effWeights ? (effWeights.red_light_run ?? 0) > 0 : (!dutyActive && Boolean(opts?.approachingSignal)))
  const storySidewalkW = story?.weights?.sidewalk_riding ?? 0
  const explicitSidewalkWeight =
    story?.sidewalkRidingWeight ??
    (storySidewalkW > 0 ? storySidewalkW : undefined) ??
    policy?.sidewalkRidingWeight ??
    (effWeights?.sidewalk_riding !== undefined && effWeights.sidewalk_riding > 0 ? effWeights.sidewalk_riding : 0)
  const allowSidewalk =
    story?.allowSidewalkRiding ??
    (story?.sidewalkRidingWeight !== undefined && story.sidewalkRidingWeight > 0 ? true : undefined) ??
    (storySidewalkW > 0 ? true : undefined) ??
    policy?.allowSidewalkRiding ??
    (explicitSidewalkWeight > 0 ? true : !dutyActive)
  const sidewalkShareInEncroach = clamp01(
    story?.sidewalkShareInEncroach ?? policy?.sidewalkShareInEncroach ?? (explicitSidewalkWeight > 0 ? 0.78 : 0.6),
  )

  const isViolator = random() < violationRate
  if (!isViolator) {
    const residualEncroach =
      violationRate < encroachRate && 1 - violationRate > 1e-9
        ? (encroachRate - violationRate) / (1 - violationRate)
        : 0
    const encroach = residualEncroach > 0 && random() < residualEncroach
    return {
      vehicleSubtype: random() < 0.72 ? 'ebike' : 'bicycle',
      violation: 'none',
      violations: [],
      violationMask: 0,
      laneCompliant: !encroach,
      encroachmentKind: encroach ? 'scooter_on_motor_lane' : 'none',
      encroachOffset: encroach ? SCOOTER_MOTOR_ENCROACH_OFFSET : 0,
    }
  }

  const picked: ActiveTrafficViolation[] = []
  let laneCompliant = true
  let encroachmentKind: LaneEncroachmentKind = 'none'
  let encroachOffset = 0

  // 1) 精确耦合三道守规率：若 violationRate >= encroachRate，全城 5% 越界全部从违规非机动车中精确按 encroachRate/violationRate 抽取
  const condEncroachProb = violationRate > 1e-9 ? Math.min(1, encroachRate / violationRate) : 0
  if (condEncroachProb > 0 && random() < condEncroachProb) {
    laneCompliant = false
    if (allowSidewalk && random() < sidewalkShareInEncroach) {
      encroachmentKind = 'scooter_on_sidewalk'
      encroachOffset = SCOOTER_SIDEWALK_ENCROACH_OFFSET
      picked.push('sidewalk_riding')
    } else {
      encroachmentKind = 'scooter_on_motor_lane'
      encroachOffset = SCOOTER_MOTOR_ENCROACH_OFFSET
    }
  }

  // 2) 未戴头盔硬指标：所有违规非机动车中严格按 noHelmetRate（默认 80%）包含 no_helmet
  const hasNoHelmet = random() < noHelmetRate
  if (hasNoHelmet) picked.push('no_helmet')

  // 3) 构造次级违章权重池（支持多维重叠叠加且保持车型互斥合法）
  const baseSec = dutyActive ? DEFAULT_DUTY_WEIGHTS : DEFAULT_AMBIENT_WEIGHTS
  const secOverride = story?.secondaryWeights ?? policy?.secondaryWeights
  const rawSecWeight = (k: SecondaryTrafficViolation): number => {
    if (secOverride && secOverride[k] !== undefined) return Math.max(0, secOverride[k]!)
    if (k === 'sidewalk_riding') {
      if (!allowSidewalk) return 0
      if (story?.sidewalkRidingWeight !== undefined) return Math.max(0, story.sidewalkRidingWeight)
      if (story?.weights && story.weights.sidewalk_riding !== undefined) return Math.max(0, story.weights.sidewalk_riding)
      if (policy?.sidewalkRidingWeight !== undefined) return Math.max(0, policy.sidewalkRidingWeight)
      if (effWeights) return Math.max(0, effWeights.sidewalk_riding ?? 0)
      return 0
    }
    if (effWeights) return Math.max(0, effWeights[k] ?? 0)
    return DEFAULT_SECONDARY_WEIGHTS[k] ?? Math.max(0, baseSec[k] ?? 0)
  }

  let fixedSubtype: VehicleSubtype | undefined
  const buildPool = (current: readonly ActiveTrafficViolation[]) => {
    const has = (k: ActiveTrafficViolation) => current.includes(k)
    const isBicycleOnly = fixedSubtype === 'bicycle' || has('bike_double')
    const isEbikeOnly =
      fixedSubtype === 'ebike' || has('ebike_overload') || has('illegal_mod') || has('red_light_run')
    const candidates: {key: SecondaryTrafficViolation; weight: number}[] = []
    if (!isBicycleOnly && !has('ebike_overload')) {
      candidates.push({key: 'ebike_overload', weight: rawSecWeight('ebike_overload')})
    }
    if (!isEbikeOnly && !has('bike_double')) {
      candidates.push({key: 'bike_double', weight: rawSecWeight('bike_double')})
    }
    if (!isBicycleOnly && !has('illegal_mod')) {
      const modMult = opts?.nearModShop && !effWeights && !secOverride ? 1.5 : 1
      candidates.push({key: 'illegal_mod', weight: rawSecWeight('illegal_mod') * modMult})
    }
    if (allowWrongWay && !has('wrong_way')) {
      candidates.push({key: 'wrong_way', weight: rawSecWeight('wrong_way')})
    }
    if (!isBicycleOnly && allowRedLightRun && !has('red_light_run')) {
      const sigMult = opts?.approachingSignal ? 1.8 : 1
      candidates.push({key: 'red_light_run', weight: rawSecWeight('red_light_run') * sigMult})
    }
    if (allowSidewalk && !has('sidewalk_riding')) {
      const swW = rawSecWeight('sidewalk_riding')
      if (swW > 0) candidates.push({key: 'sidewalk_riding', weight: swW})
    }
    return candidates
  }

  const pushSecondary = (choice: SecondaryTrafficViolation) => {
    if (!picked.includes(choice)) picked.push(choice)
    if (choice === 'bike_double') fixedSubtype = 'bicycle'
    else if (choice === 'ebike_overload' || choice === 'illegal_mod' || choice === 'red_light_run') {
      fixedSubtype = 'ebike'
    }
    if (choice === 'sidewalk_riding') {
      laneCompliant = false
      encroachmentKind = 'scooter_on_sidewalk'
      encroachOffset = SCOOTER_SIDEWALK_ENCROACH_OFFSET
    }
  }

  if (picked.length === 0) {
    // 20% 未含 no_helmet 且未走人行道：必选 1 项次级违章，再按概率叠加第 2 项
    const first = pickWeightedSecondary(buildPool(picked), random)
    if (first) {
      pushSecondary(first)
    } else {
      // 极端全 0 权重兜底（绝不添加 no_helmet 破坏 80% 条件概率）
      pushSecondary(allowWrongWay ? 'wrong_way' : 'ebike_overload')
    }
    if (random() < SECONDARY_VIOLATION_STACK_PROB) {
      const second = pickWeightedSecondary(buildPool(picked), random)
      if (second) pushSecondary(second)
    }
  } else {
    // 已有 no_helmet 或 sidewalk_riding：按 stackRate 叠加次级违章，支持 2~3 项重叠
    if (random() < stackRate) {
      const extra1 = pickWeightedSecondary(buildPool(picked), random)
      if (extra1) {
        pushSecondary(extra1)
        if (random() < SECONDARY_VIOLATION_STACK_PROB) {
          const extra2 = pickWeightedSecondary(buildPool(picked), random)
          if (extra2) pushSecondary(extra2)
        }
      }
    }
  }

  const ordered = sortTrafficViolations(picked)
  const primary = ordered[0] ?? 'none'
  const violationMask = encodeViolationMask(ordered)
  const vehicleSubtype: VehicleSubtype = fixedSubtype ?? (ordered.includes('bike_double') ? 'bicycle' : 'ebike')
  return {
    vehicleSubtype,
    violation: primary,
    violations: ordered,
    violationMask,
    laneCompliant,
    encroachmentKind,
    encroachOffset,
  }
}

export class Traffic {
  sampleGround?:(x:number,z:number,reference:number,car:boolean)=>number|undefined
  surfaceAt?:SurfaceLookup
  private motorGrid=new Map<number,MotorSeg[]>()
  private nearMotors(x:number,z:number){return this.motorGrid.get(Math.floor(x/64)*65536+Math.floor(z/64))??[]}
  hitsMotorLane(x:number,z:number,margin=MOTOR_CLEARANCE){
    for(const m of this.nearMotors(x,z)){
      const ex=x-m.ax,ez=z-m.az,along=ex*m.dx+ez*m.dz
      if(along<-margin||along>m.len+margin)continue
      if(Math.abs(ez*m.dx-ex*m.dz)<m.halfW+margin)return true
    }
    return false
  }
  hitsActiveMotorLane(x:number,z:number,margin=.75){
    for(const m of this.nearMotors(x,z)){
      if(!m.active)continue
      const ex=x-m.ax,ez=z-m.az,along=ex*m.dx+ez*m.dz
      if(along<-margin||along>m.len+margin)continue
      if(Math.abs(ez*m.dx-ex*m.dz)<m.halfW+margin)return true
    }
    return false
  }
  private isWalkGraphPointSafe(x:number,z:number,ks:readonly number[]|undefined,requireExplicitWalkSurface=false):boolean{
    if(isInShizijieNoPedZone(x,z))return false
    if(this.hitsMotorLane(x,z,.35))return false
    if(!ks)return false
    if(ks.includes(0)||ks.includes(5)||isVergeSurface(ks))return false
    // Landmark pedestrian precincts (Zhengyang / Dongxixiang) carve out GL04 street polygons (`ks.length === 0`),
    // whereas roadside/alley sidewalks must land strictly on baked walk paving (`kind=1` or `kind=6`).
    return requireExplicitWalkSurface?isSafeWalkSurface(ks):(isSafeWalkSurface(ks)||ks.length===0)
  }
  /** Side clearances along normal (-dz, dx) (+pos) and (dz, -dx) (-neg) to nearby parallel motor lanes. */
  sideClearances(x:number,z:number,dx:number,dz:number){
    let posD=Infinity,negD=Infinity
    for(const m of this.nearMotors(x,z)){
      if(Math.abs(m.dx*dx+m.dz*dz)<.72)continue
      const ex=x-m.ax,ez=z-m.az,along=ex*m.dx+ez*m.dz
      if(along<-2||along>m.len+2)continue
      const signed=ex*dz-ez*dx // >0 means motor lane lies on +normal (-dz, dx) side
      const edgeDist=Math.abs(signed)-m.halfW
      if(signed>0&&edgeDist<posD)posD=edgeDist
      if(signed<0&&edgeDist<negD)negD=edgeDist
    }
    return {posD,negD,betweenMotors:posD<MEDIAN_HALF_SPAN&&negD<MEDIAN_HALF_SPAN}
  }
  private extractSafeSegments(x1:number,z1:number,x2:number,z2:number,ok:(x:number,z:number)=>boolean):[number,number,number,number][]{
    const len=Math.hypot(x2-x1,z2-z1)
    if(len<WALK_MIN_LEN)return []
    const steps=Math.max(4,Math.ceil(len/.5))
    const segs:[number,number,number,number][]=[]
    let start=-1
    for(let i=0;i<=steps;i++){
      const t=i/steps,px=x1+(x2-x1)*t,pz=z1+(z2-z1)*t
      const pass=ok(px,pz)
      if(pass&&start<0)start=i
      if((!pass||i===steps)&&start>=0){
        const end=pass?i:i-1
        const t0=start/steps,t1=end/steps
        if((t1-t0)*len>=WALK_MIN_LEN){
          segs.push([x1+(x2-x1)*t0,z1+(z2-z1)*t0,x1+(x2-x1)*t1,z1+(z2-z1)*t1])
        }
        start=-1
      }
    }
    return segs
  }
  private computeWalkSafety(track:Track){
    const mx=(track.start.x+track.end.x)/2,mz=(track.start.z+track.end.z)/2
    const {posD,negD}=this.sideClearances(mx,mz,track.dx,track.dz)
    track.outwardSign=posD<negD?-1:1
    let minPos=posD,minNeg=negD
    for(const t of [.15,.5,.85]){
      const px=track.start.x+track.dx*track.length*t,pz=track.start.z+track.dz*track.length*t
      const s=this.sideClearances(px,pz,track.dx,track.dz)
      if(s.posD<minPos)minPos=s.posD
      if(s.negD<minNeg)minNeg=s.negD
    }
    const maxShift=track.walkGraph?(track.alleySynth?.3:(track.cls==='pedestrian'?.65:.4)):WALK_OFFSET
    let maxD=Number.isFinite(minPos)?Math.min(maxShift,Math.max(0,minPos-WALK_EDGE_KEEP)):maxShift
    let minD=Number.isFinite(minNeg)?-Math.min(maxShift,Math.max(0,minNeg-WALK_EDGE_KEEP)):-maxShift
    if(this.surfaceAt){
      const nx=-track.dz,nz=track.dx
      const sampleOk=(shift:number)=>{
        for(const t of [.2,.5,.8]){
          const px=track.start.x+track.dx*track.length*t+nx*shift,pz=track.start.z+track.dz*track.length*t+nz*shift
          if(isInShizijieNoPedZone(px,pz))return false
          const ks=this.surfaceAt!(px,pz)
          if(track.walkGraph){
            if(this.hitsMotorLane(px,pz,.45)||!this.isWalkGraphPointSafe(px,pz,ks,Boolean(track.alleySynth)))return false
          }else if(ks&&!isSafeWalkSurface(ks))return false
        }
        return true
      }
      if(maxD>0&&!sampleOk(maxD))maxD=sampleOk(maxD*.5)?maxD*.5:0
      if(minD<0&&!sampleOk(minD))minD=sampleOk(minD*.5)?minD*.5:0
    }else{
      const nx=-track.dz,nz=track.dx
      const shizijieOk=(shift:number)=>{
        for(const t of [.2,.5,.8]){
          const px=track.start.x+track.dx*track.length*t+nx*shift,pz=track.start.z+track.dz*track.length*t+nz*shift
          if(isInShizijieNoPedZone(px,pz))return false
          if(track.walkGraph&&this.hitsMotorLane(px,pz,.45))return false
        }
        return true
      }
      if(maxD>0&&!shizijieOk(maxD))maxD=shizijieOk(maxD*.5)?maxD*.5:0
      if(minD<0&&!shizijieOk(minD))minD=shizijieOk(minD*.5)?minD*.5:0
    }
    track.dodgeMin=minD;track.dodgeMax=maxD
    const cls=(track.cls??'').replace(/_link$/,'')
    const nearestEdge=Math.min(posD,negD)
    track.tightEdge=nearestEdge<1.2
    track.suspectVerge=(cls==='trunk'||cls==='primary')&&nearestEdge<2.6
  }
  private registerTrackCells(track:Track){
    for(let col=Math.floor(Math.min(track.start.x,track.end.x)/128);col<=Math.floor(Math.max(track.start.x,track.end.x)/128);col++)for(let row=Math.floor(Math.min(track.start.z,track.end.z)/128);row<=Math.floor(Math.max(track.start.z,track.end.z)/128);row++){
      const key=`${col},${row}`,cell=this.cells.get(key)??[]
      if(!cell.includes(track)){cell.push(track);this.cells.set(key,cell)}
    }
  }
  private updateTrackGeometry(track:Track,x1:number,z1:number,x2:number,z2:number){
    const len=Math.hypot(x2-x1,z2-z1)
    if(len<WALK_MIN_LEN)return false
    const updatePair=(t:Track,sx:number,sz:number,ex:number,ez:number)=>{
      if(t.origStartX===undefined){
        t.origStartX=t.start.x;t.origStartZ=t.start.z
        t.origEndX=t.end.x;t.origEndZ=t.end.z
      }
      t.corridor=undefined
      t.start={...t.start,x:sx,z:sz}
      t.end={...t.end,x:ex,z:ez}
      t.length=len;t.dx=(ex-sx)/len;t.dz=(ez-sz)/len;t.yaw=Math.atan2(ex-sx,ez-sz)
      this.computeWalkSafety(t)
      this.registerTrackCells(t)
    }
    updatePair(track,x1,z1,x2,z2)
    if(track.pairTrack)updatePair(track.pairTrack,x2,z2,x1,z1)
    return true
  }
  private resolveWalkSurface(track:Track):boolean{
    if(!track.walk)return true
    if(track.surfaceState==='ok')return true
    if(track.surfaceState==='rejected')return false
    const lookup=this.surfaceAt
    if(!lookup)return true
    if(track.walkGraph&&track.nextSurfaceCheckAt!==undefined&&this.time<track.nextSurfaceCheckAt)return false
    if(track.walkGraph&&this.inStep&&this.walkGraphResolveBudget<=0)return false
    const s0=lookup(track.start.x,track.start.z)
    const sm=lookup((track.start.x+track.end.x)/2,(track.start.z+track.end.z)/2)
    const s1=lookup(track.end.x,track.end.z)
    // Wait until surrounding GL04 street tiles have loaded before spawning pedestrians on this track,
    // preventing race conditions where a verge/road track spawns walkers before surface refinement runs.
    if(!s0||!sm||!s1){
      if(track.walkGraph)track.nextSurfaceCheckAt=this.time+.8
      return false
    }
    if(track.walkGraph&&this.inStep)this.walkGraphResolveBudget--
    const mark=(state:'ok'|'rejected')=>{
      const wasPending=track.surfaceState==='pending'
      track.surfaceState=state
      if(track.pairTrack)track.pairTrack.surfaceState=state
      if(track.walkGraph&&wasPending){
        this.walkGraphPending=Math.max(0,this.walkGraphPending-1)
        if(state==='ok')this.walkGraphAccepted++
        else this.walkGraphRejected++
      }
      if(state==='rejected'){
        for(const actor of this.actors)if(actor.track===track||actor.track===track.pairTrack)actor.leaving=true
      }
      return state==='ok'
    }
    if(track.walkGraph){
      const checkGroundSegment=(x1:number,z1:number,x2:number,z2:number)=>{
        if(!this.sampleGround)return true
        const len=Math.hypot(x2-x1,z2-z1),steps=Math.max(3,Math.ceil(len/2))
        let prevGroundY:number|undefined
        for(let i=0;i<=steps;i++){
          const t=i/steps
          const px=x1+(x2-x1)*t,pz=z1+(z2-z1)*t
          const refY=trackHeight(track,Math.min(track.length,track.length*t))
          const gy=this.sampleGround(px,pz,refY,false)
          if(gy!==undefined){
            if(Math.abs(gy-refY)>3.2)return false
            if(prevGroundY!==undefined&&Math.abs(gy-prevGroundY)>1.8)return false
            prevGroundY=gy
          }
        }
        return true
      }
      if(track.alleySynth){
        // Scan outward on both sides of named tertiary/living_street carriageways to snap strictly onto baked kind=1/6 sidewalks.
        const wdx=track.dx,wdz=track.dz,nx=-wdz,nz=wdx
        const safeAlleyPt=(px:number,pz:number)=>{
          if(isInShizijieNoPedZone(px,pz))return false
          if(this.hitsMotorLane(px,pz,.45))return false
          if(this.sideClearances(px,pz,wdx,wdz).betweenMotors)return false
          const ks=lookup(px,pz)
          return !!ks&&isSafeWalkSurface(ks)
        }
        const safeAlleyWidth=(px:number,pz:number)=>safeAlleyPt(px,pz)&&safeAlleyPt(px+nx*.32,pz+nz*.32)&&safeAlleyPt(px-nx*.32,pz-nz*.32)
        const mx=(track.start.x+track.end.x)/2,mz=(track.start.z+track.end.z)/2
        let bestSeg:[number,number,number,number]|undefined,bestLen=0
        outerShift:for(let shift=3.5;shift<=12.5;shift+=.5){
          for(const side of [1,-1] as const){
            const sx=side*nx*shift,sz=side*nz*shift
            if(!safeAlleyWidth(mx+sx,mz+sz)&&!safeAlleyWidth(track.start.x+wdx*track.length*.25+sx,track.start.z+wdz*track.length*.25+sz)&&!safeAlleyWidth(track.start.x+wdx*track.length*.75+sx,track.start.z+wdz*track.length*.75+sz))continue
            const segs=this.extractSafeSegments(track.start.x+sx,track.start.z+sz,track.end.x+sx,track.end.z+sz,safeAlleyWidth)
            for(const seg of segs){
              const l=Math.hypot(seg[2]-seg[0],seg[3]-seg[1])
              if(l>bestLen&&l>=4&&!segmentHitsShizijieNoPedZone(seg[0],seg[1],seg[2],seg[3])&&checkGroundSegment(seg[0],seg[1],seg[2],seg[3])){
                bestLen=l;bestSeg=seg
              }
            }
            if(bestLen>=track.length*.75)break outerShift
          }
        }
        if(!bestSeg||!this.updateTrackGeometry(track,bestSeg[0],bestSeg[1],bestSeg[2],bestSeg[3]))return mark('rejected')
        if(this.parkingHits(track,false).length>0)return mark('rejected')
        this.cellKey=''
        return mark('ok')
      }
      if(segmentHitsShizijieNoPedZone(track.start.x,track.start.z,track.end.x,track.end.z))return mark('rejected')
      const wdx=track.dx,wdz=track.dz
      const safeGraphPt=(px:number,pz:number)=>{
        const ks=lookup(px,pz)
        return this.isWalkGraphPointSafe(px,pz,ks,false)&&!this.sideClearances(px,pz,wdx,wdz).betweenMotors
      }
      const steps=Math.max(4,Math.ceil(track.length/2))
      let fullSafe=true
      for(let i=0;i<=steps;i++){
        const t=i/steps
        const px=track.start.x+(track.end.x-track.start.x)*t
        const pz=track.start.z+(track.end.z-track.start.z)*t
        if(!safeGraphPt(px,pz)){fullSafe=false;break}
      }
      if(fullSafe&&checkGroundSegment(track.start.x,track.start.z,track.end.x,track.end.z)){
        this.computeWalkSafety(track)
        if(track.pairTrack)this.computeWalkSafety(track.pairTrack)
        return mark('ok')
      }
      // Trim ends that graze an intersecting kind=0 road (e.g. Zhengyang promenade meeting a cross street).
      const segs=this.extractSafeSegments(track.start.x,track.start.z,track.end.x,track.end.z,safeGraphPt)
      let bestSeg:[number,number,number,number]|undefined,bestLen=0
      for(const seg of segs){
        const l=Math.hypot(seg[2]-seg[0],seg[3]-seg[1])
        if(l>bestLen&&l>=3){bestLen=l;bestSeg=seg}
      }
      if(!bestSeg)return mark('rejected')
      // Inset any trimmed endpoint by 0.35m so walkers never touch the road-edge seam.
      const trimmedStart=Math.hypot(bestSeg[0]-track.start.x,bestSeg[1]-track.start.z)>.15
      const trimmedEnd=Math.hypot(bestSeg[2]-track.end.x,bestSeg[3]-track.end.z)>.15
      const inA=trimmedStart?.35:0,inB=trimmedEnd?.35:0
      if(bestLen-inA-inB<2.5)return mark('rejected')
      const fx1=bestSeg[0]+wdx*inA,fz1=bestSeg[1]+wdz*inA
      const fx2=bestSeg[2]-wdx*inB,fz2=bestSeg[3]-wdz*inB
      if(segmentHitsShizijieNoPedZone(fx1,fz1,fx2,fz2)||!checkGroundSegment(fx1,fz1,fx2,fz2))return mark('rejected')
      if(!this.updateTrackGeometry(track,fx1,fz1,fx2,fz2))return mark('rejected')
      this.cellKey=''
      return mark('ok')
    }
    const checkAllSafe=(x1:number,z1:number,x2:number,z2:number)=>{
      const len=Math.hypot(x2-x1,z2-z1),steps=Math.max(4,Math.ceil(len/1))
      for(let i=0;i<=steps;i++){
        const t=i/steps,ks=lookup(x1+(x2-x1)*t,z1+(z2-z1)*t)
        if(!ks||!isSafeWalkSurface(ks))return false
      }
      return true
    }
    if(!segmentHitsShizijieNoPedZone(track.start.x,track.start.z,track.end.x,track.end.z)&&checkAllSafe(track.start.x,track.start.z,track.end.x,track.end.z)){
      this.computeWalkSafety(track)
      if(track.pairTrack)this.computeWalkSafety(track.pairTrack)
      return mark('ok')
    }
    const wdx=track.dx,wdz=track.dz,nx=-wdz,nz=wdx
    const outSign=track.outwardSign??1
    const safePt=(px:number,pz:number)=>{
      if(isInShizijieNoPedZone(px,pz))return false
      const ks=lookup(px,pz)
      return !!ks&&isSafeWalkSurface(ks)&&!this.hitsMotorLane(px,pz,MOTOR_CLEARANCE)&&!this.sideClearances(px,pz,wdx,wdz).betweenMotors
    }
    const safeWithWidth=(px:number,pz:number)=>safePt(px,pz)&&safePt(px+nx*.32,pz+nz*.32)&&safePt(px-nx*.32,pz-nz*.32)
    // Verge track (arterial kind=4 median/planting strip): push outward across cycleway onto real kind=1/6 outer sidewalk.
    let bestSeg:[number,number,number,number]|undefined,bestLen=0
    if(isVergeSurface(sm)||isVergeSurface(s0)||isVergeSurface(s1)){
      const mx=(track.start.x+track.end.x)/2,mz=(track.start.z+track.end.z)/2
      for(let shift=2;shift<=11.5;shift+=.5){
        const sx=outSign*nx*shift,sz=outSign*nz*shift
        // Fast probe midpoint & quarter points before full-length extraction.
        if(!safeWithWidth(mx+sx,mz+sz)&&!safeWithWidth(track.start.x+track.dx*track.length*.25+sx,track.start.z+track.dz*track.length*.25+sz)&&!safeWithWidth(track.start.x+track.dx*track.length*.75+sx,track.start.z+track.dz*track.length*.75+sz))continue
        const segs=this.extractSafeSegments(track.start.x+sx,track.start.z+sz,track.end.x+sx,track.end.z+sz,safeWithWidth)
        for(const seg of segs){
          const l=Math.hypot(seg[2]-seg[0],seg[3]-seg[1])
          if(l>bestLen){bestLen=l;bestSeg=seg}
        }
      }
    }
    if(!bestSeg){
      const segs=this.extractSafeSegments(track.start.x,track.start.z,track.end.x,track.end.z,safePt)
      for(const seg of segs){
        const l=Math.hypot(seg[2]-seg[0],seg[3]-seg[1])
        if(l>bestLen){bestLen=l;bestSeg=seg}
      }
    }
    if(!bestSeg||segmentHitsShizijieNoPedZone(bestSeg[0],bestSeg[1],bestSeg[2],bestSeg[3])||!this.updateTrackGeometry(track,bestSeg[0],bestSeg[1],bestSeg[2],bestSeg[3]))return mark('rejected')
    for(const actor of this.actors){
      if(actor.track===track||actor.track===track.pairTrack){
        actor.dist=Math.min(actor.dist,Math.max(0,actor.track.length-.1))
        this.position(actor)
      }
    }
    this.cellKey=''
    return mark('ok')
  }
  *allTracks(){for(const list of this.exits.values())yield* list}
  actors:Actor[]=[]
  time=0
  crossed=0
  stopped=0
  pedCrossed=0
  pedStopped=0
  transitions=0
  onCross?: (track:Lane,time:number)=>void
  onPedCross?: (track:Track,time:number)=>void
  onPlayerHit?: PlayerHitCallback
  onPlayerHorn?: PlayerHornCallback
  onViolatorPulledOver?: ViolatorPulledOverCallback
  onTicketReceived?: TicketReceivedCallback
  onActorSpawn?: ActorLifecycleCallback
  onActorDespawn?: ActorLifecycleCallback
  deferredSpawnCount=0
  deferredDespawnCount=0
  private signal=new Map<number,Signal>()
  private signalPlan=new SignalPlan()
  private signalPhaseDirs=new Map<number,[number,number][][]>()
  private pedSigScratch:SignalState={phase:0,color:'green',remaining:0,cycle:0}
  private quietZones:readonly QuietZonePolygon[]=QUIET_ZONES
  private quietMinX=Infinity
  private quietMaxX=-Infinity
  private quietMinZ=Infinity
  private quietMaxZ=-Infinity
  /** Seconds added to `time` when reading lights; the host sets it so this sim follows `citySignalClock`. */
  signalShift=0
  private junctions=new Set<number>()
  private queues=new Map<number,Actor[]>()
  private exits=new Map<number,Track[]>()
  private entries=new Map<number,Track[]>()
  private parked=new WeakMap<Track,{revision:number,hits:{solid:Solid,dist:number}[]}>()
  private clearance=new WeakMap<Track,{revision:number,hits:{solid:Solid,dist:number}[]}>()
  parkingHits(track:Track,swept=true){
    const cache=swept?this.clearance:this.parked,cached=cache.get(track)
    if(cached?.revision===pickups.revision)return cached.hits
    const hits:{solid:Solid,dist:number}[]=[],seen=new Set<Solid>(),half=(track.width??3)/2
    const inspect=(solid:Solid)=>{
      if(seen.has(solid))return;seen.add(solid)
      const east=solid.x-track.start.x,south=solid.z-track.start.z
      const dist=east*track.dx+south*track.dz,side=south*track.dx-east*track.dz-track.offset
      const cosine=Math.cos(solid.yaw-track.yaw),sine=Math.sin(solid.yaw-track.yaw)
      const middle=dist-track.length/2
      const reach=track.length/2+(swept?2.12*CAR_SCALE:0)
      if(Math.abs(middle)>reach+solid.halfLength*Math.abs(cosine)+solid.halfWidth*Math.abs(sine)||
        Math.abs(side)>half+solid.halfLength*Math.abs(sine)+solid.halfWidth*Math.abs(cosine)||
        Math.abs(middle*cosine-side*sine)>solid.halfLength+reach*Math.abs(cosine)+half*Math.abs(sine)||
        Math.abs(middle*sine+side*cosine)>solid.halfWidth+reach*Math.abs(sine)+half*Math.abs(cosine)||
        Math.abs(solid.y-trackHeight(track,dist))>1.5)return
      hits.push({solid,dist})
    }
    const steps=Math.ceil(track.length/6)
    for(let step=0;step<=steps;step++){const along=track.length*step/steps;pickups.near(track.start.x+track.dx*along-track.dz*track.offset,track.start.z+track.dz*along+track.dx*track.offset,inspect)}
    hits.sort((a,b)=>a.dist-b.dist);cache.set(track,{revision:pickups.revision,hits});return hits
  }
  private hasParkingHitInRange(track:Track,minDist:number,maxDist:number){
    const hits=this.parkingHits(track)
    for(let i=0;i<hits.length;i++){
      const d=hits[i].dist
      if(d>=minDist&&d<maxDist)return true
      if(d>=maxDist)break
    }
    return false
  }
  private adjacent(track:Track){return (this.exits.get(track.from)??[]).filter(next=>next!==track&&!next.walk&&!next.inQuietZone&&next.kind===track.kind&&next.to===track.to&&next.street===track.street&&Math.abs(next.offset-track.offset)<=(next.width??3)/2+(track.width??3)/2+.1&&!this.parkingHits(next).length)}
  private usable(track:Track){return track.walk?this.resolveWalkSurface(track):!track.inQuietZone&&(!this.parkingHits(track).length||!!this.adjacent(track).length)}
  private cells=new Map<string,Track[]>()
  private obstacles=new Map<number,(Position|Actor)[]>()
  private obstaclePool:(Position|Actor)[][]=[]
  private activeObstacleBins:(Position|Actor)[][]=[]
  private liveActors=new Set<Actor>()
  private occupiedJunctions=new Map<number,Actor>()
  private spawnCounts=new Map<string,number>()
  private waitVisited=new Set<Actor>()
  private waitChain=new Set<Actor>()
  private starvedActors:Actor[]=[]
  private exitChoices:Track[]=[]
  private exitStraight:Track[]=[]
  private stepCamera:Position={x:0,y:0,z:0}
  private stepVisible?:(point:Position)=>boolean
  private stepWarm=false
  private stepDutyOnly=false
  private readonly checkHiddenSpawn=(point:Position)=>{
    if(this.stepWarm||!this.stepVisible)return true
    const radial=(point.x-this.stepCamera.x)**2+(point.z-this.stepCamera.z)**2
    return radial>VISIBLE_SPAWN_MIN**2||radial>15**2&&!this.stepVisible(point)
  }
  private readonly checkDutyHidden=(point:Position)=>{
    if(this.stepWarm||!this.stepVisible)return true
    const radial=(point.x-this.stepCamera.x)**2+(point.z-this.stepCamera.z)**2
    if(this.stepDutyOnly)return radial>22**2&&(!this.stepVisible(point)||radial>55**2)
    return radial>VISIBLE_SPAWN_MIN**2||(radial>18**2&&!this.stepVisible(point))
  }
  private insertObstacle(item:Position|Actor){
    const key=Math.floor(item.x/16)*65536+Math.floor(item.z/16)
    let bin=this.obstacles.get(key)
    if(!bin){
      bin=this.obstaclePool.pop()??[]
      this.obstacles.set(key,bin)
      this.activeObstacleBins.push(bin)
    }
    bin.push(item)
  }
  private stepBuses:Solid[]=[]
  private stepFrame:Frame={x:0,z:0,dx:0,dz:1,reverse:false}
  private staticProbePt={x:0,y:0,z:0}
  private cachedTideHour=NaN
  private cachedTideWeather:CityWeather='clear'
  private cachedTide={motorFactor:1,pedFactor:1,scooterShare:0.42,pedSpeedFactor:1}
  private candidateScratch:{track:Track,min:number,max:number,end:number}[]=[]
  private candidateResult={candidates:[] as {track:Track,min:number,max:number,end:number}[],availableLength:0}
  private nextSpawnTopupAt=0
  private cachedStreetQuotaKey=''
  private cachedOrderedStreets:{street:string,group:unknown,motorDesired:number,pedDesired:number,priority:number}[]=[]
  private cachedTargetByKey=new Map<string,number>()
  private guardBlocker:Actor|undefined
  private poseScratch={y:0,pitch:0,roll:0}
  private cornerScratch:CornerPose={x:0,z:0,yaw:0,kappa:0}
  private cornerProbe:CornerPose={x:0,z:0,yaw:0,kappa:0}
  /** IDOK-731: legs of each rounded corner, per lane pair and vehicle class, once checked against the drawn road. */
  private cornerLegs=new WeakMap<Track,Map<Track,{car?:CornerLegs,scooter?:CornerLegs}>>()
  private cornerLegsFor(a:Track,b:Track,kind:'car'|'scooter'):CornerLegs{
    let byNext=this.cornerLegs.get(a)
    if(!byNext){byNext=new Map();this.cornerLegs.set(a,byNext)}
    const both=byNext.get(b)
    const known=both?.[kind]
    if(known&&this.time<known.checkAt)return known
    const leg=cornerLeg(a,b,CORNER_RADIUS[kind],CORNER_MAX_LEG[kind])
    let legA=0,legB=0,unknown=false
    // A rounded corner cuts inside the old one: keep it only where it stays on road the lanes already use.
    const probe=this.cornerProbe
    const nearQuiet=Boolean(a.nearQuietZone||b.nearQuietZone)
    shrink:for(const share of CORNER_SHRINK){
      if(leg*share<.4)break
      const la=leg*share,lb=leg*share
      for(let i=1;i<=5;i++){
        const along=-la+(la+lb)*i/6
        if(!cornerPose(a,a.offset,la,b,b.offset,lb,along,probe))continue
        if(nearQuiet&&this.isPointQuiet(probe.x,probe.z))continue shrink
        if(!this.surfaceAt)continue
        const kinds=this.surfaceAt(probe.x,probe.z)
        if(!kinds){unknown=true;continue}
        if(!offRoad(kinds))continue
        const lane=along<0?a:b,d=along<0?a.length+along:along
        const before=this.surfaceAt(lane.start.x+lane.dx*d-lane.dz*lane.offset,lane.start.z+lane.dz*d+lane.dx*lane.offset)
        if(!offRoad(before))continue shrink
      }
      legA=la;legB=lb;break
    }
    // Where the first lane ends at a stop line the curve starts at the line, so nobody waits half turned.
    if(legA>0&&(a.signalControlled||(!a.isJunctionInternal&&b.isJunctionInternal)))legA=Math.min(legA,1.2)
    // Tightest bend of the curve as drawn: the speed through it is set by this, not by the nominal radius.
    let bend=0
    if(legA>0)for(let i=0;i<=8;i++)if(cornerPose(a,a.offset,legA,b,b.offset,legB,-legA+(legA+legB)*i/8,probe))bend=Math.max(bend,Math.abs(probe.kappa))
    const out={legA,legB,radius:bend>1e-6?1/bend:Infinity,checkAt:unknown||!this.surfaceAt?this.time+CORNER_RECHECK_S:Infinity}
    if(both)both[kind]=out
    else byNext.set(b,kind==='car'?{car:out}:{scooter:out})
    return out
  }
  /** IDOK-731: pose on the rounded corner around `dist` on `track` from `prev` or into `next`; false on the straight. */
  private cornerPoseFor(kind:Actor['kind'],track:Track,dist:number,extra:number,prev:Track|undefined,next:Track|undefined,out:CornerPose){
    if(kind==='person'||track.walk)return false
    if(next&&next!==track&&!next.walk&&next.from===track.to&&dist>track.length-CORNER_MAX_LEG[kind]){
      const legs=this.cornerLegsFor(track,next,kind)
      if(cornerPose(track,track.offset+extra,legs.legA,next,next.offset+extra,legs.legB,dist-track.length,out))return true
    }
    if(prev&&prev!==track&&!prev.walk&&prev.to===track.from&&dist<CORNER_MAX_LEG[kind]){
      const legs=this.cornerLegsFor(prev,track,kind)
      if(cornerPose(prev,prev.offset+extra,legs.legA,track,track.offset+extra,legs.legB,dist,out))return true
    }
    return false
  }
  private cornerPrev(actor:Actor,track:Track){return actor.cornerInto===track?actor.cornerFrom:undefined}
  private cornerNext(actor:Actor,track:Track){return actor.plannedExitFrom===track.id?actor.plannedExit:undefined}
  /** IDOK-731: speed this vehicle may still carry here so that the next corner stays within its sideways grip. */
  private cornerSpeedCap(actor:Actor,track:Track){
    if(actor.kind==='person')return Infinity
    const kind=actor.kind
    let cap=Infinity
    const next=this.cornerNext(actor,track)
    if(next&&next.from===track.to&&!next.walk){
      const legs=this.cornerLegsFor(track,next,kind)
      if(legs.legA>0){
        const corner=Math.max(CORNER_MIN_SPEED,cornerSpeed(legs.radius,CORNER_LATERAL[kind]))
        cap=approachSpeed(corner,track.length-legs.legA-actor.dist,CORNER_BRAKE)
      }
    }
    const prev=this.cornerPrev(actor,track)
    if(prev&&prev.to===track.from&&!prev.walk){
      const legs=this.cornerLegsFor(prev,track,kind)
      if(legs.legB>0&&actor.dist<legs.legB)cap=Math.min(cap,Math.max(CORNER_MIN_SPEED,cornerSpeed(legs.radius,CORNER_LATERAL[kind])))
    }
    return cap
  }
  nearSolids=(x:number,z:number,visit:(actor:Actor)=>void)=>{
    const col=Math.floor(x/16),row=Math.floor(z/16)
    for(let east=col-1;east<=col+1;east++)for(let south=row-1;south<=row+1;south++){
      const bin=this.obstacles.get(east*65536+south)
      if(!bin)continue
      for(let i=0;i<bin.length;i++){
        const item=bin[i]
        if('kind' in item&&item.kind!=='person'&&!item.knock&&Math.abs(item.x-x)<14&&Math.abs(item.z-z)<14)visit(item)
      }
    }
  }
  nearPedestrians=(x:number,z:number,visit:(solid:Solid)=>void)=>{
    const col=Math.floor(x/16),row=Math.floor(z/16)
    for(let east=col-1;east<=col+1;east++)for(let south=row-1;south<=row+1;south++){
      const bin=this.obstacles.get(east*65536+south)
      if(!bin)continue
      for(let i=0;i<bin.length;i++){
        const item=bin[i]
        if('kind' in item&&item.kind==='person'&&!item.leaving&&Math.abs(item.x-x)<14&&Math.abs(item.z-z)<14){
          item.onCrosswalk=Boolean(item.track.painted)
          visit(item)
        }
      }
    }
  }
  private standing?:Blocker
  private standingSince=Infinity
  private lastVehicle={x:NaN,z:NaN}
  private watchVehicle(vehicle:Blocker|undefined,dt:number){
    const moved=vehicle?Math.hypot(vehicle.x-this.lastVehicle.x,vehicle.z-this.lastVehicle.z):NaN
    if(!(moved<=STANDING_SPEED*dt))this.standingSince=vehicle?this.time:Infinity
    this.lastVehicle.x=vehicle?.x??NaN;this.lastVehicle.z=vehicle?.z??NaN
    this.standing=vehicle&&this.time-this.standingSince>=STANDING_FOR?vehicle:undefined
  }
  private laneSide(actor:Actor){return actor.track.offset+actor.dodge+(actor.encroachOffset??0)+(actor.wrongWay?WRONG_WAY_LATERAL_OFFSET:0)}
  /** Road beside the lane that may be used to get past something: the drawn carriageway, or the lanes of this street where that has not loaded. */
  private openRoad(track:Track,x:number,z:number){
    if(track.nearQuietZone&&this.isPointQuiet(x,z))return false
    const kinds=this.surfaceAt?.(x,z)
    if(kinds?.length)return kinds.includes(0)&&!kinds.includes(1)&&!kinds.includes(4)&&!kinds.includes(6)
    const side=(z-track.start.z)*track.dx-(x-track.start.x)*track.dz
    const within=(offset:number,width?:number)=>Math.abs(side-offset)<=(width??3)/2
    if(within(track.offset,track.width))return true
    for(const lane of this.exits.get(track.from)??[])if(!lane.walk&&lane.to===track.to&&within(lane.offset,lane.width))return true
    for(const lane of this.exits.get(track.to)??[])if(!lane.walk&&lane.to===track.from&&within(-lane.offset,lane.width))return true
    return false
  }
  /** A bus in the way: dwelling, standing, or (IDOK-900) crawling on its own along our heading; never one held by a light. */
  private busBlocks(bus:Solid,actor:Actor,frame:Frame){
    if((bus.x-actor.x)**2+(bus.z-actor.z)**2>30*30)return false
    if(bus.isDwelling)return true
    if(actor.track.signalControlled)return false
    const along=(frame.reverse?-1:1)*((bus.ux??Math.sin(bus.yaw))*frame.dx+(bus.uz??Math.cos(bus.yaw))*frame.dz)
    return (bus.speed??0)<(bus.crawling&&along>.93?SLOW_BUS_SPEED:0.2)
  }
  /** What stands in this actor's way: the player's vehicle, or one left on its lane. */
  private findStanding(actor:Actor,frame:Frame):{blocker:Blocker,span:Span}|undefined{
    const {track}=actor
    const hasPickup=pickups.hasNearby(actor.x,actor.z)||pickups.hasNearby(actor.x+frame.dx*16,actor.z+frame.dz*16)
    let hasStoppedBus=false
    for(let b=0;b<this.stepBuses.length;b++){
      const bus=this.stepBuses[b]
      if(this.busBlocks(bus,actor,frame)){hasStoppedBus=true;break}
    }
    if(!this.standing&&!hasStoppedBus&&!hasPickup)return undefined
    let found:{blocker:Blocker,span:Span}|undefined
    const consider=(blocker:Blocker)=>{
      if(Math.abs(blocker.y-actor.y)>2)return
      const span=spanOf(blocker,actor.x,actor.z,frame)
      const gap=span.along-span.halfAlong-actor.halfLength
      if(span.along<0||gap>NOTICE||gap<-.5||Math.abs(span.side)>=span.halfSide+actor.halfWidth+.15)return
      if(!found||span.along<found.span.along)found={blocker,span}
    }
    if(this.standing)consider(this.standing)
    if(hasStoppedBus){
      for(let b=0;b<this.stepBuses.length;b++){
        const bus=this.stepBuses[b]
        if(this.busBlocks(bus,actor,frame))consider(bus)
      }
    }
    if(hasPickup)for(const {solid} of this.parkingHits(track,false))consider(solid)
    return found
  }
  /** Looks for a free way around a standing vehicle and returns the span to steer by while one is being passed. */
  private steerAround(actor:Actor,frame:Frame):Span|undefined{
    const pass=actor.overtake
    if(pass){
      const span=spanOf(pass.blocker,actor.x,actor.z,frame)
      const busBlocker=(pass.blocker as Solid).isBus===true
      const gone=busBlocker
        ?(!(pass.blocker as Solid).isDwelling&&((pass.blocker as Solid).speed??0)>SLOW_BUS_RESUME&&span.along-span.halfAlong-actor.halfLength>1.5)
        :(pass.blocker!==this.standing&&!pickups.hasNearby(pass.blocker.x,pass.blocker.z))
      let keep=!gone&&span.along>-(span.halfAlong+actor.halfLength+1)&&span.along<NOTICE+10
      // Still behind it: give up when the way closes, say for someone coming the other way.
      if(keep&&span.along-span.halfAlong-actor.halfLength>1.5&&this.time>=(actor.overtakeCheckAt??0)){
        actor.overtakeCheckAt=this.time+.4
        keep=this.canPass(actor,frame,pass.blocker,span,span.side+pass.side*(span.halfSide+actor.halfWidth+SIDE_ROOM))
      }
      if(keep)return span
      actor.overtake=undefined
    }
    if(actor.overtakeCheckAt!==undefined&&this.time<actor.overtakeCheckAt)return
    const found=this.findStanding(actor,frame)
    if(!found)return
    actor.overtakeCheckAt=this.time+.4
    // Whoever stands in front of a red light is queueing, not blocking the road.
    const track=actor.track
    if(!actor.wrongWay&&this.signal.has(track.to)&&this.phase(track)!=='green'&&track.length-actor.dist<40)return
    for(const {side,shift} of waysPast(found.span,actor.halfWidth))if(this.canPass(actor,frame,found.blocker,found.span,shift)){
      actor.overtake={blocker:found.blocker,side};return found.span
    }
  }
  private canPass(actor:Actor,frame:Frame,blocker:Blocker,span:Span,shift:number){
    if(Math.abs(shift)>4.2)return false
    const {track}=actor,way=frame.reverse?-1:1
    const open=(along:number,side:number)=>{
      const x=actor.x+way*along*frame.dx-side*frame.dz,z=actor.z+way*along*frame.dz+side*frame.dx
      let clear=true
      if(nearStatic(x,z))staticSolids(x,z,solid=>{
        if(solid===blocker||Math.abs(solid.y-actor.y)>2)return
        const dx=x-solid.x,dz=z-solid.z,cosine=Math.cos(solid.yaw),sine=Math.sin(solid.yaw)
        if(Math.abs(dx*cosine-dz*sine)<solid.halfWidth+.25&&Math.abs(dx*sine+dz*cosine)<solid.halfLength+.25)clear=false
      })
      return clear&&this.openRoad(track,x,z)
    }
    return wayFree(span,shift,actor.halfWidth,actor.halfLength,open,visit=>{
      for(const other of this.actors){
        if(other===actor||other.leaving||Math.abs(other.y-actor.y)>2||Math.abs(other.x-actor.x)>90||Math.abs(other.z-actor.z)>90)continue
        const at=spanOf(other,actor.x,actor.z,frame)
        visit(at.along,at.side,at.halfAlong,at.halfSide,other.speed*way*(Math.sin(other.yaw)*frame.dx+Math.cos(other.yaw)*frame.dz))
      }
      for(let b=0;b<this.stepBuses.length;b++){
        const bus=this.stepBuses[b]
        if(bus===blocker||Math.abs(bus.y-actor.y)>2.5||Math.abs(bus.x-actor.x)>90||Math.abs(bus.z-actor.z)>90)continue
        const at=spanOf(bus,actor.x,actor.z,frame)
        const bSpd=bus.speed??0
        visit(at.along,at.side,at.halfAlong,at.halfSide,bSpd*way*(Math.sin(bus.yaw)*frame.dx+Math.cos(bus.yaw)*frame.dz))
      }
    })
  }
  /** Where a thrown rider rides on from: the nearest place of its lane, off-centre by as much as it was thrown aside. */
  rejoin(actor:Actor):Pose{
    const {x,z}=actor
    for(let hop=0;hop<4;hop++){
      const track=actor.track,along=(x-track.start.x)*track.dx+(z-track.start.z)*track.dz
      const next=!actor.wrongWay&&along>track.length?(this.exits.get(track.to)??[]).find(lane=>!lane.walk&&lane.kind===track.kind&&lane.to!==track.from&&lane.street===track.street&&lane.dx*track.dx+lane.dz*track.dz>.7&&this.usable(lane)):undefined
      if(next){actor.track=next;continue}
      actor.dist=Math.max(.01,Math.min(track.length-.01,along))
      break
    }
    const track=actor.track
    actor.dodge=0
    const side=(z-track.start.z)*track.dx-(x-track.start.x)*track.dz-this.laneSide(actor)
    actor.dodge=Math.max(-3.2,Math.min(3.2,side))
    const px=track.start.x+track.dx*actor.dist-track.dz*this.laneSide(actor),pz=track.start.z+track.dz*actor.dist+track.dx*this.laneSide(actor)
    if(!this.openRoad(track,px,pz))actor.dodge=0
    actor.speed=0;actor.waitingFor=undefined;actor.waitingSince=undefined;actor.overtake=undefined
    this.position(actor)
    return {x:actor.x,y:actor.y,z:actor.z,yaw:actor.yaw}
  }
  private random:()=>number
  private checkWaitsAt=0
  private warmUntil=-1
  private hasLastCamera=false
  private lastCamera:Position={x:0,y:0,z:0}
  private streets=new Map<string,{walk:Track[],motor:Track[],virtualNonmotor:Track[],primaryCls?:string,motorLen:number,walkLen:number,sumX:number,sumZ:number,sampleCount:number,isWalkGraphOnly?:boolean}>()
  private nearbyRealNonmotor:Track[]=[]
  private cellKey=''
  private cityFlowEnabled=false
  private walkGraphEnabled=false
  private cityHour=10
  private cityWeather:CityWeather='clear'
  private cityClockInitialized=false
  private smoothedMotorTide=1
  private smoothedPedTide=1
  private smoothedScooterShare=.36
  private smoothedPedSpeedFactor=1
  private clockJumpBoostUntil=-1
  private nextSoftRetireAt=0
  private softRetiredCount=0
  private walkGraphAccepted=0
  private walkGraphRejected=0
  private walkGraphPending=0
  private walkGraphResolveBudget=12
  private inStep=false
  private dutyConfig:DutyTrafficConfig={active:false}
  private dutyTracksCache=new Map<string,{nonmotor:Track[],motor:Track[]}>()
  private lastDutyCx=NaN
  private lastDutyCz=NaN
  private lastDutyR=NaN
  private lastDutyTracks?:{nonmotor:Track[],motor:Track[]}
  private defaultDutyZone:DutyZoneConfig={center:DEFAULT_DUTY_CENTER,radius:DEFAULT_DUTY_RADIUS}
  private defaultDutyZones:DutyZoneConfig[]=[]
  private dutyOfficer?:DutyOfficerContext
  private hasPrevOfficerPos=false
  private prevOfficerPos:Position={x:0,y:0,z:0}
  private officerSpeed=0
  private externalExclusion?:{center:{x:number,z:number},radius:number}
  private pedestrianExclusions:readonly {x:number,z:number,innerRadius:number,outerRadius?:number,maxInOuter?:number}[]=[]
  private lastHitAt=-Infinity
  private lastViolatorCitedAt=-Infinity
  private countedCitedActors=new WeakSet<Actor>()
  private rulePolicy:TrafficViolationPolicy={}
  setRulePolicy(policy:Partial<TrafficViolationPolicy>|null|undefined){
    this.rulePolicy=policy?{...this.rulePolicy,...policy}:{}
  }
  getRulePolicy():Readonly<TrafficViolationPolicy>{return this.rulePolicy}
  setStoryOverride(override:DutyStoryOverrideConfig|null|undefined){
    this.dutyConfig={...this.dutyConfig,storyOverride:override?{active:true,...override}:null}
  }
  clearStoryOverride(){
    this.dutyConfig={...this.dutyConfig,storyOverride:null}
  }
  getStoryOverride():Readonly<DutyStoryOverrideConfig>|null{
    const ov=this.dutyConfig.storyOverride
    return ov&&ov.active!==false?ov:null
  }
  getActorViolations(actorOrId:string|number|Actor|null|undefined):ActiveTrafficViolation[]{
    const actor=this.findActor(actorOrId)
    return getActorViolations(actor)
  }
  getViolatorSnapshots(opts?:{includeCited?:boolean}):ActorViolationSnapshot[]{
    const includeCited=Boolean(opts?.includeCited)
    const out:ActorViolationSnapshot[]=[]
    for(const a of this.actors){
      if(a.leaving||a.pendingRecycle||a.kind!=='scooter')continue
      if(!includeCited&&a.cited)continue
      const violations=getActorViolations(a)
      if(!violations.length)continue
      const rev=Boolean(a.wrongWay)
      out.push({
        actor:a,
        actorId:ensureActorId(a),
        kind:a.kind,
        vehicleSubtype:a.vehicleSubtype,
        violation:pickPrimaryViolation(violations),
        violations,
        violationMask:encodeViolationMask(violations),
        hasNoHelmet:violations.includes('no_helmet'),
        hasSidewalkRiding:violations.includes('sidewalk_riding'),
        laneCompliant:a.laneCompliant!==false,
        encroachmentKind:a.encroachmentKind??'none',
        cited:Boolean(a.cited),
        dutyState:a.dutyState??'normal',
        x:a.x,
        y:a.y,
        z:a.z,
        yaw:a.yaw,
        speed:a.speed,
        headingX:rev?-a.track.dx:a.track.dx,
        headingZ:rev?-a.track.dz:a.track.dz,
      })
    }
    return out
  }
  setDutyConfig(config:Partial<DutyTrafficConfig>){
    const prevDutyOnly=Boolean(this.dutyConfig.dutyOnly)
    this.dutyConfig={...this.dutyConfig,...config}
    if(Boolean(this.dutyConfig.dutyOnly)!==prevDutyOnly){
      this.dutyTracksCache.clear()
      this.lastDutyTracks=undefined
    }
  }
  getDutyConfig():Readonly<DutyTrafficConfig>{return this.dutyConfig}
  setDutyOfficer(ctx:DutyOfficerContext|null|undefined){
    this.dutyOfficer=ctx??undefined
    if(!ctx||!ctx.active){this.hasPrevOfficerPos=false;this.officerSpeed=0}
  }
  getDutyOfficer():Readonly<DutyOfficerContext>|undefined{return this.dutyOfficer}
  notifyViolatorCited(actor?:Actor){
    if(actor){
      actor.cited=true
      this.countedCitedActors.add(actor)
    }
    this.lastViolatorCitedAt=this.time
  }
  syncCitedViolatorCooldown(){
    for(const actor of this.actors){
      if(actor.cited&&actorHasAnyViolation(actor)&&!this.countedCitedActors.has(actor)){
        this.countedCitedActors.add(actor)
        this.lastViolatorCitedAt=this.time
      }
    }
  }
  getViolatorCooldownRemaining():number{
    const ov=this.getStoryOverride()
    const cd=ov?.violatorCooldownSec??this.dutyConfig.violatorCooldownSec??0
    if(cd<=0||!Number.isFinite(this.lastViolatorCitedAt))return 0
    return Math.max(0,cd-(this.time-this.lastViolatorCitedAt))
  }
  private canSpawnViolator():boolean{
    const cfg=this.dutyConfig
    const ov=this.getStoryOverride()
    const cooldownSec=ov?.violatorCooldownSec??cfg.violatorCooldownSec
    if(cooldownSec!==undefined&&cooldownSec>0&&this.time-this.lastViolatorCitedAt<cooldownSec){
      return false
    }
    let activeVehicles=0,activeViolators=0
    for(const a of this.actors){
      if(a.leaving||a.pendingRecycle||a.kind==='person')continue
      activeVehicles++
      if(a.kind==='scooter'&&!a.cited&&actorHasAnyViolation(a)){
        activeViolators++
      }
    }
    const maxConcurrent=ov?.maxConcurrentViolators??cfg.maxConcurrentViolators
    if(maxConcurrent!==undefined&&activeViolators>=maxConcurrent){
      return false
    }
    const maxRatio=ov?.maxViolatorRatio??cfg.maxViolatorRatio
    if(maxRatio!==undefined&&maxRatio<1){
      // Enforce strict ratio cap with 2-vehicle exit headroom so normal vehicles leaving bridge never spike share > maxViolatorRatio.
      const projectedTotal=activeVehicles+1
      const projectedViolators=activeViolators+1
      const effectiveTotal=Math.max(1,projectedTotal-2)
      if(projectedViolators/projectedTotal>maxRatio||projectedViolators/effectiveTotal>maxRatio){
        return false
      }
    }
    return true
  }
  setCityClock(hour:number,weather:CityWeather='clear'):void{
    const normHour=Number.isFinite(hour)?((hour%24)+24)%24:10
    const prevHour=this.cityHour
    this.cityHour=normHour
    this.cityWeather=weather
    const target=sampleCityTide(normHour,weather,'commercial')
    if(!this.cityClockInitialized){
      this.cityClockInitialized=true
      this.smoothedMotorTide=target.motorFactor
      this.smoothedPedTide=target.pedFactor
      this.smoothedScooterShare=target.scooterShare
      this.smoothedPedSpeedFactor=target.pedSpeedFactor
      return
    }
    const delta=Math.min(Math.abs(normHour-prevHour),24-Math.abs(normHour-prevHour))
    if(delta>1.0){
      // User switched time-of-day mood manually (晨/午/昏/夜); respond briskly while still avoiding harsh pops.
      this.clockJumpBoostUntil=this.time+6
    }
  }
  getCityFlowDiagnostics():CityFlowDiagnostics{
    return {
      enabled:this.cityFlowEnabled,
      walkGraphEnabled:this.walkGraphEnabled,
      hour:this.cityHour,
      weather:this.cityWeather,
      motorTide:+this.smoothedMotorTide.toFixed(3),
      pedTide:+this.smoothedPedTide.toFixed(3),
      scooterShare:+this.smoothedScooterShare.toFixed(3),
      pedSpeedFactor:+this.smoothedPedSpeedFactor.toFixed(3),
      actorLimit:this.actorLimit,
      walkGraphAccepted:this.walkGraphAccepted,
      walkGraphRejected:this.walkGraphRejected,
      walkGraphPending:this.walkGraphPending,
      softRetiredCount:this.softRetiredCount,
    }
  }
  setExternalExclusion(zone:{center:{x:number,z:number},radius:number}|null|undefined){
    this.externalExclusion=zone??undefined
  }
  setPedestrianExclusions(zones:Iterable<{x:number,z:number,innerRadius:number,outerRadius?:number,maxInOuter?:number}>|null|undefined){
    this.pedestrianExclusions=zones?[...zones]:[]
  }
  private isPedestrianExcluded(x:number,z:number,self?:Actor):boolean{
    if(!this.pedestrianExclusions.length)return false
    for(const zone of this.pedestrianExclusions){
      const d2=(x-zone.x)**2+(z-zone.z)**2
      if(zone.innerRadius>0&&d2<zone.innerRadius*zone.innerRadius)return true
      if(zone.outerRadius&&zone.outerRadius>0&&zone.maxInOuter!==undefined&&d2<zone.outerRadius*zone.outerRadius){
        let inOuter=0
        const o2=zone.outerRadius*zone.outerRadius
        for(const other of this.actors){
          if(other===self||other.kind!=='person'||other.leaving||other.pendingRecycle||other.down)continue
          if((other.x-zone.x)**2+(other.z-zone.z)**2<o2)inOuter++
        }
        if(inOuter>=zone.maxInOuter)return true
      }
    }
    return false
  }
  findActor(actorOrId:string|number|Actor|null|undefined):Actor|undefined{
    if(!actorOrId)return undefined
    if(typeof actorOrId==='object'){
      return this.actors.includes(actorOrId)?actorOrId:undefined
    }
    const key=String(actorOrId)
    return this.actors.find(a=>ensureActorId(a)===key)
  }
  private beginPullOver(actor:Actor,stopDurationSec:number){
    ensureActorId(actor)
    const target=this.dutyConfig.computePullOverTarget?.(actor)
    actor.dutyState='pulling_over'
    actor.blinker='right'
    actor.fleeUntil=undefined
    actor.whistleSlowUntil=undefined
    actor.haltedByDuty=false
    actor.stoppedUntil=undefined
    actor.holdUntil=undefined
    actor.pullOverTargetDodge=target?target.targetDodge:1.1
    actor.pullOverTargetLocalZ=target?target.targetLocalZ:undefined
    actor.pullOverStopDurationSec=Math.max(4,stopDurationSec)
    actor.pullOverNotified=false
    actor.lookAtOfficer=false
  }
  pullOverViolator(actorOrId:string|number|Actor,stopDurationSec=45):boolean{
    const actor=this.findActor(actorOrId)
    if(!actor||actor.kind!=='scooter'||actor.leaving)return false
    if(actor.dutyState==='pulled_over'||actor.dutyState==='halted'){
      actor.lookAtOfficer=true
      this.stopActor(actor,Math.max(4,stopDurationSec))
      return true
    }
    this.beginPullOver(actor,stopDurationSec)
    return true
  }
  releaseViolator(actorOrId:string|number|Actor):boolean{
    const actor=this.findActor(actorOrId)
    if(!actor)return false
    actor.haltedByDuty=false
    actor.stoppedUntil=undefined
    actor.holdUntil=undefined
    actor.blinker='none'
    actor.lookAtOfficer=false
    actor.pullOverTargetDodge=undefined
    actor.pullOverNotified=false
    if(actor.dutyState==='pulling_over'||actor.dutyState==='pulled_over'||actor.dutyState==='halted'){
      actor.dutyState='normal'
    }
    return true
  }
  commandRelease(origin:Position,rangeM=10):Actor[]{
    const released:Actor[]=[]
    for(const actor of this.actors){
      if(actor.kind!=='scooter'||actor.leaving)continue
      if(actor.dutyState!=='pulled_over'&&actor.dutyState!=='pulling_over'&&actor.dutyState!=='halted'&&!actor.haltedByDuty)continue
      if(Math.abs(actor.y-origin.y)>3)continue
      if(Math.hypot(actor.x-origin.x,actor.z-origin.z)>rangeM)continue
      if(this.releaseViolator(actor))released.push(actor)
    }
    return released
  }
  receiveTicket(actorOrId:string|number|Actor,opts?:ReceiveTicketOptions):ReceiveTicketResult{
    const actor=this.findActor(actorOrId)
    if(!actor)return {ok:false,reason:'not_found'}
    const actorId=ensureActorId(actor)
    if(actor.ticketReceived||(!opts?.allowAlreadyCited&&actor.cited)){
      return {ok:false,reason:'already_cited',actor,actorId,ticketId:actor.heldTicketId}
    }
    const ticketId=opts?.ticketId??`TKT-${actorId}`
    const slowDurationSec=Math.max(0.5,opts?.slowDurationSec??POST_TICKET_SLOW_DURATION_S)
    actor.cited=true
    actor.ticketReceived=true
    actor.holdingReceipt=true
    actor.heldTicketId=ticketId
    actor.heldTicketHandSide=opts?.handSide??actor.heldTicketHandSide??'right'
    actor.ticketReceivedAt=this.time
    actor.ticketReceiveAnimDuration=1.15
    actor.ticketReceiveAnimUntil=this.time+actor.ticketReceiveAnimDuration
    actor.ticketReceiveAnimActive=true
    actor.ticketReceiveAnimElapsed=0
    actor.postTicketSlowUntil=this.time+slowDurationSec
    actor.haltedByDuty=false
    actor.stoppedUntil=undefined
    actor.holdUntil=undefined
    actor.blinker='none'
    actor.lookAtOfficer=false
    actor.fleeUntil=undefined
    actor.whistleSlowUntil=undefined
    actor.pullOverTargetDodge=undefined
    actor.dutyState='leaving_with_ticket'
    this.notifyViolatorCited(actor)
    this.onTicketReceived?.({
      actor,
      actorId,
      ticketId,
      handBone:opts?.handBone,
      ticketObject:opts?.ticketObject,
      time:this.time,
    })
    return {ok:true,actor,actorId,ticketId}
  }
  commandHalt(
    origin:Position,
    opts?:{kind?:'whistle'|'flag',rangeM?:number,haltProbability?:number,stopDurationSec?:number,pullOver?:boolean,random?:()=>number},
  ):WhistleFlagHaltResult{
    const kind=opts?.kind??'whistle'
    const rangeM=Math.max(4,opts?.rangeM??(kind==='flag'?10:12))
    const stopDurationSec=Math.max(2,opts?.stopDurationSec??(kind==='flag'?45:14))
    const rng=opts?.random??this.random
    const halted:Actor[]=[]
    const fled:Actor[]=[]
    for(const actor of this.actors){
      if(actor.kind!=='scooter'||actor.leaving||actor.cited||actor.ticketReceived||actor.scale<.5)continue
      if(!actorHasAnyViolation(actor))continue
      if(Math.abs(actor.y-origin.y)>3)continue
      const dist=Math.hypot(actor.x-origin.x,actor.z-origin.z)
      if(dist>rangeM)continue
      ensureActorId(actor)
      const isFleeing=actor.dutyState==='fleeing'||actor.dutyState==='evading'
      if(kind==='flag'){
        const prob=opts?.haltProbability!==undefined?Math.min(1,Math.max(0,opts.haltProbability)):1
        if(rng()<prob){
          if(opts?.pullOver===false){
            actor.dutyState='halted'
            actor.haltedByDuty=true
            actor.fleeUntil=undefined
            actor.brakingForOfficer=false
            actor.lookAtOfficer=true
            this.stopActor(actor,stopDurationSec)
          }else{
            this.beginPullOver(actor,stopDurationSec)
          }
          halted.push(actor)
        }else{
          actor.dutyState='fleeing'
          actor.haltedByDuty=false
          actor.fleeUntil=this.time+7
          const dirX=actor.wrongWay?-actor.track.dx:actor.track.dx
          const dirZ=actor.wrongWay?-actor.track.dz:actor.track.dz
          const side=(origin.z-actor.z)*dirX-(origin.x-actor.x)*dirZ
          const maxDodgeBound=actor.track.gradeSeparated==='jiefang'?.6:.85
          actor.dodge=Math.max(-maxDodgeBound,Math.min(maxDodgeBound,actor.dodge-Math.sign(side||1)*.45))
          fled.push(actor)
        }
        continue
      }
      // Whistle ('whistle'): fleeing violators abandon escape with 40% default probability; non-fleeing violators slow down
      if(isFleeing){
        const prob=opts?.haltProbability!==undefined
          ?Math.min(1,Math.max(0,opts.haltProbability))
          :WHISTLE_FLEE_SURRENDER_PROB
        if(rng()<prob){
          if(opts?.haltProbability!==undefined&&opts?.pullOver!==true){
            actor.dutyState='halted'
            actor.haltedByDuty=true
            actor.fleeUntil=undefined
            actor.brakingForOfficer=false
            actor.lookAtOfficer=true
            if(actor.track.kind==='nonmotor')actor.dodge=.35
            this.stopActor(actor,stopDurationSec)
          }else{
            this.beginPullOver(actor,stopDurationSec)
          }
          halted.push(actor)
        }else{
          actor.dutyState='fleeing'
          actor.haltedByDuty=false
          actor.fleeUntil=this.time+7
          fled.push(actor)
        }
      }else if(opts?.haltProbability!==undefined){
        const prob=Math.min(1,Math.max(0,opts.haltProbability))
        if(rng()<prob){
          if(opts.pullOver===true){
            this.beginPullOver(actor,stopDurationSec)
          }else{
            actor.dutyState='halted'
            actor.haltedByDuty=true
            actor.fleeUntil=undefined
            actor.brakingForOfficer=false
            actor.lookAtOfficer=true
            if(actor.track.kind==='nonmotor')actor.dodge=.35
            this.stopActor(actor,stopDurationSec)
          }
          halted.push(actor)
        }else{
          actor.dutyState='fleeing'
          actor.haltedByDuty=false
          actor.fleeUntil=this.time+7
          const dirX=actor.wrongWay?-actor.track.dx:actor.track.dx
          const dirZ=actor.wrongWay?-actor.track.dz:actor.track.dz
          const side=(origin.z-actor.z)*dirX-(origin.x-actor.x)*dirZ
          const maxDodgeBound=actor.track.gradeSeparated==='jiefang'?.6:.85
          actor.dodge=Math.max(-maxDodgeBound,Math.min(maxDodgeBound,actor.dodge-Math.sign(side||1)*.45))
          fled.push(actor)
        }
      }else{
        // Default Q whistle on non-fleeing violator within 12m: audible warning slowdown
        actor.whistleSlowUntil=this.time+3.5
        actor.brakingForOfficer=true
      }
    }
    return {affected:halted.length+fled.length,halted,fled}
  }
  hasSignal(nodeId:number):boolean{return this.signal.has(nodeId)}
  /** Phase a signalised node is serving (see `SignalPlan.state`); `null` when the node has no signal. */
  getSignalState(node:number,time=this.time+this.signalShift,out?:SignalState):SignalState|null{
    return this.signalPlan.state(node,time,out)
  }
  getSignalPhase(laneId:number,toNode:number,time=this.time+this.signalShift):'green'|'red'|'yellow'|null{
    if(!this.signal.has(toNode))return null
    return this.phase({id:laneId,to:toNode},time)
  }
  private computePedConflictMask(signalNode:number,dx:number,dz:number):number|null{
    const phaseDirs=this.signalPhaseDirs.get(signalNode)
    if(!phaseDirs||phaseDirs.length<2)return null
    const len=Math.hypot(dx,dz)
    if(len<1e-6)return null
    const ndx=dx/len,ndz=dz/len
    let conflictMask=0
    for(let p=0;p<phaseDirs.length&&p<31;p++){
      const dirs=phaseDirs[p]
      for(let i=0;i<dirs.length;i++){
        if(Math.abs(dirs[i][0]*ndx+dirs[i][1]*ndz)<=.75){conflictMask|=1<<p;break}
      }
    }
    const allMask=(1<<Math.min(phaseDirs.length,31))-1
    if(!conflictMask||(allMask&~conflictMask)===0)return null
    return conflictMask
  }
  /** Pedestrian signal phase for a direction (dx, dz) at a signalised node using the unified SignalPlan. */
  getPedestrianSignalPhase(signalNode:number,dx:number,dz:number,time=this.time+this.signalShift):'green'|'red'|'yellow'|null{
    const conflictMask=this.computePedConflictMask(signalNode,dx,dz)
    if(conflictMask===null)return null
    const state=this.signalPlan.state(signalNode,time,this.pedSigScratch)
    if(!state)return null
    return (conflictMask&(1<<state.phase))!==0?'red':state.color
  }
  /** Pedestrian signal phase bound to a painted crossing track (`null` when unsignalised). */
  pedestrianPhase(track:Track,time=this.time+this.signalShift):'green'|'red'|'yellow'|null{
    const ctrl=track.pedSignal
    if(!ctrl)return null
    const state=this.signalPlan.state(ctrl.signalNode,time,this.pedSigScratch)
    if(!state)return null
    return (ctrl.conflictMask&(1<<state.phase))!==0?'red':state.color
  }
  /** Returns whether `(x, z)` lies inside any configured campus quiet zone (plus outer buffer). */
  isPointQuiet(x:number,z:number,bufferM=QUIET_ZONE_BUFFER_M):boolean{
    if(!this.quietZones.length)return false
    const pad=Math.max(0,bufferM)
    if(x<this.quietMinX-pad||x>this.quietMaxX+pad||z<this.quietMinZ-pad||z>this.quietMaxZ+pad)return false
    return isPointInQuietZone(x,z,pad,this.quietZones)
  }
  private trackHitsQuietZone(track:Track,bufferM=QUIET_ZONE_BUFFER_M):boolean{
    if(!this.quietZones.length)return false
    const off=track.offset||0
    const ax=track.start.x-track.dz*off,az=track.start.z+track.dx*off
    const bx=track.end.x-track.dz*off,bz=track.end.z+track.dx*off
    const pad=Math.max(0,bufferM)
    const minX=ax<bx?ax:bx,maxX=ax>bx?ax:bx,minZ=az<bz?az:bz,maxZ=az>bz?az:bz
    if(maxX<this.quietMinX-pad||minX>this.quietMaxX+pad||maxZ<this.quietMinZ-pad||minZ>this.quietMaxZ+pad)return false
    return segmentHitsQuietZone(ax,az,bx,bz,pad,this.quietZones)
  }
  stopActor(actor:Actor,durationSec=4):boolean{
    if(!actor||!Number.isFinite(durationSec)||durationSec<0)return false
    actor.stoppedUntil=this.time+durationSec
    actor.speed=0
    actorOwners.set(actor,this)
    return true
  }
  private sites(camera:Position){
    const col=Math.floor(camera.x/128),row=Math.floor(camera.z/128),key=`${col},${row}`
    if(key===this.cellKey)return this.streets
    this.cellKey=key;this.streets.clear();this.nearbyRealNonmotor.length=0
    const seen=new Set<Track>()
    const clsRank=(cls?:string)=>{const c=(cls??'').replace(/_link$/,'');return c==='trunk'?4:c==='primary'?3:c==='secondary'?2:c==='pedestrian'?2:1}
    for(let east=col-2;east<=col+2;east++)for(let south=row-2;south<=row+2;south++)for(const track of this.cells.get(`${east},${south}`)??[]){
      if(seen.has(track))continue
      seen.add(track)
      if(!track.walk&&track.kind==='nonmotor'&&!track.virtual)this.nearbyRealNonmotor.push(track)
      if(!track.street||track.link)continue
      let group=this.streets.get(track.street)
      if(!group){group={walk:[],motor:[],virtualNonmotor:[],primaryCls:track.cls,motorLen:0,walkLen:0,sumX:0,sumZ:0,sampleCount:0,isWalkGraphOnly:track.street.startsWith('@walk:')};this.streets.set(track.street,group)}
      if(clsRank(track.cls)>clsRank(group.primaryCls))group.primaryCls=track.cls
      const mx=(track.start.x+track.end.x)*.5,mz=(track.start.z+track.end.z)*.5
      group.sumX+=mx;group.sumZ+=mz;group.sampleCount++
      if(track.walk){group.walk.push(track);group.walkLen+=track.length}
      else if(track.kind==='nonmotor'){if(track.virtual)group.virtualNonmotor.push(track)}
      else{group.motor.push(track);group.motorLen+=track.length}
    }
    return this.streets
  }
  private rules:{classes:string[],carMin:number,carMax:number,personMin:number,personMax:number}
  private actorLimit:number
  constructor(graph:Graph,random=Math.random,actorLimit=MAX_ACTORS,rules={classes:['trunk','primary','secondary'],carMin:1,carMax:2,personMin:3,personMax:6},surfaceAt?:SurfaceLookup,flowOptions?:CityFlowOptions){
    this.rules=rules
    this.actorLimit=actorLimit
    this.random=random
    this.surfaceAt=surfaceAt
    this.cityFlowEnabled=Boolean(flowOptions?.enabled)
    this.walkGraphEnabled=Boolean(flowOptions?.enabled&&flowOptions?.walkGraph)
    if(this.cityFlowEnabled){
      this.setCityClock(flowOptions?.initialHour??10,flowOptions?.initialWeather??'clear')
    }
    this.quietZones=Array.isArray(graph.quiet)?normalizeQuietZones(graph.quiet):QUIET_ZONES
    for(const zone of this.quietZones){
      const [minX,minZ,maxX,maxZ]=zone.bbox
      if(minX<this.quietMinX)this.quietMinX=minX
      if(maxX>this.quietMaxX)this.quietMaxX=maxX
      if(minZ<this.quietMinZ)this.quietMinZ=minZ
      if(maxZ>this.quietMaxZ)this.quietMaxZ=maxZ
    }
    const nodes=new Map(graph.nodes.map(node=>[node.id,node]))
    // Index every motor/bus lane in the graph (all road classes) to enforce strict pedestrian carriageway exclusion.
    for(const lane of graph.lanes){
      if(lane.kind!=='motor'&&lane.kind!=='bus')continue
      const a=nodes.get(lane.from),b=nodes.get(lane.to)
      if(!a||!b)continue
      const len=Math.hypot(b.x-a.x,b.z-a.z)
      if(len<.5)continue
      const dx=(b.x-a.x)/len,dz=(b.z-a.z)/len,off=lane.offset||0,w=lane.width??3
      const active=lane.kind==='motor'&&rules.classes.includes((lane.cls??'').replace(/_link$/,''))
      const seg:MotorSeg={id:lane.id,cls:lane.cls,street:lane.street,ax:a.x-dz*off,az:a.z+dx*off,bx:b.x-dz*off,bz:b.z+dx*off,dx,dz,len,halfW:w/2,active}
      const x0=Math.floor((Math.min(seg.ax,seg.bx)-16)/64),x1=Math.floor((Math.max(seg.ax,seg.bx)+16)/64)
      const z0=Math.floor((Math.min(seg.az,seg.bz)-16)/64),z1=Math.floor((Math.max(seg.az,seg.bz)+16)/64)
      for(let gx=x0;gx<=x1;gx++)for(let gz=z0;gz<=z1;gz++){
        const k=gx*65536+gz,arr=this.motorGrid.get(k)??[];arr.push(seg);this.motorGrid.set(k,arr)
      }
    }
    const add=(lane:Lane,walk:boolean,virtual=false,sourceLaneId?:number):Track|undefined=>{
      const start=nodes.get(lane.from),end=nodes.get(lane.to)
      if(!start||!end)return undefined
      const length=Math.hypot(end.x-start.x,end.z-start.z)
      if(length<.5)return undefined
      const track:Track={...lane,start,end,length,stopLineDist:length,dx:(end.x-start.x)/length,dz:(end.z-start.z)/length,yaw:Math.atan2(end.x-start.x,end.z-start.z),walk,virtual,sourceLaneId,surfaceState:walk?'pending':'ok'}
      if(walk)this.computeWalkSafety(track)
      else if(this.quietZones.length){
        track.inQuietZone=this.trackHitsQuietZone(track,QUIET_ZONE_BUFFER_M)
        track.nearQuietZone=track.inQuietZone||this.trackHitsQuietZone(track,QUIET_ZONE_BUFFER_M+6)
      }
      const exits=this.exits.get(start.id)??[];exits.push(track);this.exits.set(start.id,exits)
      const entries=this.entries.get(end.id)??[];entries.push(track);this.entries.set(end.id,entries)
      this.registerTrackCells(track)
      return track
    }
    const arms=new Map<number,Set<number>>()
    const realNonmotorCells=new Map<string,Track[]>()
    const rightmostMotor=new Map<string,Lane>()
    let synthNodeId=-1
    for(const lane of graph.lanes){
      if(lane.kind==='nonmotor'){
        const track=add(lane,false,false)
        if(track){
          const ax=track.start.x-track.dz*track.offset,az=track.start.z+track.dx*track.offset
          const bx=track.end.x-track.dz*track.offset,bz=track.end.z+track.dx*track.offset
          for(let c=Math.floor(Math.min(ax,bx)/64);c<=Math.floor(Math.max(ax,bx)/64);c++)
            for(let r=Math.floor(Math.min(az,bz)/64);r<=Math.floor(Math.max(az,bz)/64);r++){
              const k=`${c},${r}`,bucket=realNonmotorCells.get(k)??[];bucket.push(track);realNonmotorCells.set(k,bucket)
            }
        }
        continue
      }
      if(!rules.classes.includes((lane.cls??'').replace(/_link$/,''))||lane.kind!=='motor')continue
      add(lane,false,false)
      const edgeKey=`${lane.from}:${lane.to}`,existingBest=rightmostMotor.get(edgeKey)
      if(!existingBest||lane.offset>existingBest.offset)rightmostMotor.set(edgeKey,lane)
      const head=nodes.get(lane.from)!,tail=nodes.get(lane.to)!
      const yAt=(px:number,pz:number)=>{const dx=tail.x-head.x,dz=tail.z-head.z,d2=dx*dx+dz*dz||1;return head.y+(tail.y-head.y)*Math.max(0,Math.min(1,((px-head.x)*dx+(pz-head.z)*dz)/d2))}
      for(const [walkIndex,[x,z,east,south]] of (lane.npcWalks??[]).entries()){
        const wLen=Math.hypot(east-x,south-z)
        if(wLen<WALK_MIN_LEN)continue
        const wdx=(east-x)/wLen,wdz=(south-z)/wLen
        let segs=this.extractSafeSegments(x,z,east,south,(px,pz)=>!isInShizijieNoPedZone(px,pz)&&!this.hitsMotorLane(px,pz,MOTOR_CLEARANCE)&&!this.sideClearances(px,pz,wdx,wdz).betweenMotors)
        // Fallback ONLY for roads where a stale walk centerline falls directly inside the carriageway
        // (never push divided-road median tracks blindly into off-sidewalk ground).
        if(!segs.length){
          const midX=(x+east)/2,midZ=(z+south)/2
          const midClear=this.sideClearances(midX,midZ,wdx,wdz)
          if(this.hitsMotorLane(midX,midZ,MOTOR_CLEARANCE)&&!midClear.betweenMotors){
            const nx=-wdz,nz=wdx,shift=(lane.width??3)/2+1.2
            for(const sign of [1,-1] as const){
              const sx=sign*nx*shift,sz=sign*nz*shift
              const shifted=this.extractSafeSegments(x+sx,z+sz,east+sx,south+sz,(px,pz)=>{
                if(isInShizijieNoPedZone(px,pz)||this.hitsMotorLane(px,pz,MOTOR_CLEARANCE)||this.sideClearances(px,pz,wdx,wdz).betweenMotors)return false
                if(this.surfaceAt){const ks=this.surfaceAt(px,pz);if(ks&&!isSafeWalkSurface(ks))return false}
                return true
              })
              if(shifted.length){segs=shifted;break}
            }
          }
        }
        for(const [sx,sz,ex,ez] of segs){
          if(segmentHitsShizijieNoPedZone(sx,sz,ex,ez))continue
          const from=synthNodeId--,to=synthNodeId--
          nodes.set(from,{id:from,x:sx,z:sz,y:yAt(sx,sz)});nodes.set(to,{id:to,x:ex,z:ez,y:yAt(ex,ez)})
          const fwd=add({from,to,id:from,offset:0,cls:lane.cls,street:lane.street,kind:'nonmotor',speedKmh:5},true,false)
          const rev=add({from:to,to:from,id:to,offset:0,cls:lane.cls,street:lane.street,kind:'nonmotor',speedKmh:5},true,false)
          if(fwd&&rev){
            fwd.pairTrack=rev;rev.pairTrack=fwd
            const profile=lane.pedProfiles?.[walkIndex]
            if(profile&&Math.abs((sx-x)*wdz-(sz-z)*wdx)<.001){
              fwd.corridor={profile,length:wLen,direction:1,origin:(sx-x)*wdx+(sz-z)*wdz}
              rev.corridor={profile,length:wLen,direction:-1,origin:(ex-x)*wdx+(ez-z)*wdz}
              this.computeWalkSafety(fwd);this.computeWalkSafety(rev)
            }
          }
        }
      }
      for(const [node,other] of [[lane.from,lane.to],[lane.to,lane.from]]){
        const neighbors=arms.get(node)??new Set<number>();neighbors.add(other);arms.set(node,neighbors)
      }
      for(const link of lane.pedCrossings??[]){
        if(link.points.length!==4||link.bars<3||link.width<=.5)continue
        const forward:Track[]=[],backward:Track[]=[]
        for(let index=0;index<3;index++){
          const [start,end]=link.points.slice(index,index+2)
          if(segmentHitsShizijieNoPedZone(...start,...end))break
          if(Math.hypot(end[0]-start[0],end[1]-start[1])<.45)continue
          const from=synthNodeId--,to=synthNodeId--
          nodes.set(from,{id:from,x:start[0],z:start[1],y:yAt(...start)})
          nodes.set(to,{id:to,x:end[0],z:end[1],y:yAt(...end)})
          const base={kind:'nonmotor' as const,speedKmh:5,street:lane.street,cls:lane.cls,offset:0}
          const fwd=add({...base,id:from,from,to},true),rev=add({...base,id:to,from:to,to:from},true)
          if(!fwd||!rev)continue
          fwd.pairTrack=rev;rev.pairTrack=fwd;forward.push(fwd);backward.unshift(rev)
          for(const segment of [fwd,rev]){
            segment.link=link;segment.painted=index===1
            if(segment.painted){segment.surfaceState='ok';segment.tightEdge=false;segment.dodgeMax=Math.min(WALK_OFFSET,link.width/2-.25);segment.dodgeMin=-segment.dodgeMax}
          }
        }
        for(const path of [forward,backward])for(let index=1;index<path.length;index++)path[index-1].nextLink=path[index]
      }
    }
    // Phase 1 fallback: synthesize a virtual right-edge nonmotor track on major motor roads lacking an adjacent cycleway.
    if(realNonmotorCells.size||rightmostMotor.size){
      for(const best of rightmostMotor.values()){
        if(best.gradeSeparated==='jiefang')continue
        const head=nodes.get(best.from),tail=nodes.get(best.to)
        if(!head||!tail)continue
        const len=Math.hypot(tail.x-head.x,tail.z-head.z)
        if(len<.5)continue
        const dx=(tail.x-head.x)/len,dz=(tail.z-head.z)/len
        const mx=(head.x+tail.x)/2-dz*best.offset,mz=(head.z+tail.z)/2+dx*best.offset,my=(head.y+tail.y)/2
        let covered=false
        const cc=Math.floor(mx/64),cr=Math.floor(mz/64)
        outer:for(let dc=-1;dc<=1;dc++)for(let dr=-1;dr<=1;dr++){
          for(const nm of realNonmotorCells.get(`${cc+dc},${cr+dr}`)??[]){
            if(dx*nm.dx+dz*nm.dz<.65)continue
            const nmAx=nm.start.x-nm.dz*nm.offset,nmAz=nm.start.z+nm.dx*nm.offset
            const nmBx=nm.end.x-nm.dz*nm.offset,nmBz=nm.end.z+nm.dx*nm.offset
            if(pointToSegmentDistSq(mx,mz,nmAx,nmAz,nmBx,nmBz)<=20**2&&Math.abs(my-(nm.start.y+nm.end.y)/2)<=2.5){
              covered=true;break outer
            }
          }
        }
        if(covered)continue
        const laneW=best.width??3
        const virtualOffset=Math.round((best.offset+Math.min(1.45,laneW*.45))*100)/100
        add({...best,kind:'nonmotor',offset:virtualOffset,width:1.6,speedKmh:Math.min(best.speedKmh,25)},false,true,best.id)
      }
    }
    for(const [node,neighbors] of arms)if(neighbors.size>=3)this.junctions.add(node)
    for(const signal of graph.signals){this.signal.set(signal.node,signal);this.junctions.delete(signal.node)}
    this.signalPlan.add(graph.signals)
    this.compileJunctionRealism()
    this.buildPedestrianSignalIndex(graph,nodes)
    this.linkCorridors()
    if(this.walkGraphEnabled){
      this.buildWalkGraphTracks(graph.walks??[],graph.lanes,nodes,add)
    }
  }
  private compileJunctionRealism(){
    const groupNodes=new Map<number,Set<number>>()
    for(const sig of this.signal.values()){
      let set=groupNodes.get(sig.group)
      if(!set){set=new Set();groupNodes.set(sig.group,set)}
      set.add(sig.node)
    }
    const expandedGroupNodes=new Map<number,Set<number>>()
    const nodeToGroup=new Map<number,number>()
    for(const [grp,coreNodes] of groupNodes){
      const exp=new Set(coreNodes)
      for(const startNode of coreNodes){
        const stack:{u:number,d:number,path:number[]}[]=[{u:startNode,d:0,path:[startNode]}]
        while(stack.length){
          const cur=stack.pop()!
          if(cur.path.length>4)continue
          for(const edge of this.exits.get(cur.u)??[]){
            if(edge.walk||cur.d+edge.length>55)continue
            if(coreNodes.has(edge.to)&&edge.to!==startNode){
              for(const pn of cur.path)exp.add(pn)
            }else if(!cur.path.includes(edge.to)){
              stack.push({u:edge.to,d:cur.d+edge.length,path:[...cur.path,edge.to]})
            }
          }
        }
      }
      expandedGroupNodes.set(grp,exp)
      for(const nid of exp){
        this.junctions.delete(nid)
        nodeToGroup.set(nid,grp)
      }
    }

    for(const list of this.exits.values()){
      for(const track of list){
        if(track.walk){track.stopLineDist=track.length;continue}
        const gFrom=nodeToGroup.get(track.from)
        const gTo=nodeToGroup.get(track.to)
        if(gTo!==undefined&&gFrom===gTo){
          track.junctionGroup=gTo
          track.isJunctionInternal=true
          track.signalControlled=false
          track.stopLineDist=track.length
          continue
        }
        if(this.signal.has(track.to)){
          const sig=this.signal.get(track.to)!
          track.junctionGroup=sig.group
          track.isJunctionInternal=false
          track.signalControlled=true
          let crossHalfW=2.5
          for(const inc of this.entries.get(track.to)??[]){
            if(inc.walk)continue
            if(Math.abs(track.dx*inc.dz-track.dz*inc.dx)>0.45){
              crossHalfW=Math.max(crossHalfW,Math.abs(inc.offset||0)+(inc.width??3)*0.5)
            }
          }
          for(const out of this.exits.get(track.to)??[]){
            if(out.walk)continue
            if(Math.abs(track.dx*out.dz-track.dz*out.dx)>0.45){
              crossHalfW=Math.max(crossHalfW,Math.abs(out.offset||0)+(out.width??3)*0.5)
            }
          }
          crossHalfW=Math.min(8.0,crossHalfW)
          const desiredSetback=Math.min(10.0,crossHalfW+3.0)
          const setback=Math.min(desiredSetback,Math.max(1.2,track.length-3.3))
          track.stopLineDist=Math.max(0,track.length-setback)
        }else if(this.junctions.has(track.to)){
          track.signalControlled=false
          const setback=Math.min(4.8,Math.max(1.5,track.length-3.2))
          track.stopLineDist=Math.max(0,track.length-setback)
        }else{
          track.signalControlled=false
          track.stopLineDist=track.length
        }
      }
    }

    // Link upstream feeder tracks to short signalized approaches (<26m) so 12 m/s vehicles brake smoothly in advance.
    for(const list of this.exits.values()){
      for(const sTrack of list){
        if(!sTrack.signalControlled||sTrack.stopLineDist>=26)continue
        for(const uTrack of this.entries.get(sTrack.from)??[]){
          if(uTrack.walk||uTrack.signalControlled||uTrack.isJunctionInternal)continue
          if(uTrack.dx*sTrack.dx+uTrack.dz*sTrack.dz>0.8){
            uTrack.downstreamSignalTrack=sTrack
          }
        }
      }
    }
  }
  private buildWalkGraphTracks(
    walks:Graph['walks'],
    lanes:Graph['lanes'],
    nodes:Map<number,Node>,
    add:(lane:Lane,walk:boolean,virtual?:boolean,sourceLaneId?:number)=>Track|undefined,
  ){
    // Index existing roadside npcWalks for deduplication so arterial sidewalks are never double-populated.
    const existingWalks=new Map<string,Track[]>()
    for(const t of this.allTracks()){
      if(!t.walk||t.link||t.walkGraph)continue
      const mx=(t.start.x+t.end.x)*.5,mz=(t.start.z+t.end.z)*.5
      const key=`${Math.floor(mx/32)},${Math.floor(mz/32)}`
      const arr=existingWalks.get(key)??[];arr.push(t);existingWalks.set(key,arr)
    }
    const nearExistingNpcWalk=(ax:number,az:number,bx:number,bz:number,dx:number,dz:number)=>{
      const mx=(ax+bx)*.5,mz=(az+bz)*.5
      const cx=Math.floor(mx/32),cz=Math.floor(mz/32)
      for(let ex=cx-1;ex<=cx+1;ex++)for(let ez=cz-1;ez<=cz+1;ez++){
        const bucket=existingWalks.get(`${ex},${ez}`)
        if(!bucket)continue
        for(const t of bucket){
          if(Math.abs(t.dx*dx+t.dz*dz)<.7)continue
          if(pointToSegmentDistSq(mx,mz,t.start.x,t.start.z,t.end.x,t.end.z)<4.5**2)return true
        }
      }
      return false
    }
    const seenEdges=new Set<string>()
    for(let i=0;i<walks.length;i++){
      const entry=walks[i]
      if(!entry||entry.length<2)continue
      const fromId=entry[0],toId=entry[1]
      if(fromId===toId)continue
      const rawOff=typeof entry[2]==='number'&&Number.isFinite(entry[2])?entry[2]:0
      const offQ=Math.round((fromId<toId?rawOff:-rawOff)*10)
      const edgeKey=fromId<toId?`${fromId}:${toId}:${offQ}`:`${toId}:${fromId}:${offQ}`
      if(seenEdges.has(edgeKey))continue
      seenEdges.add(edgeKey)
      const start=nodes.get(fromId),end=nodes.get(toId)
      if(!start||!end)continue
      const len=Math.hypot(end.x-start.x,end.z-start.z)
      if(len<2.5)continue
      const dx=(end.x-start.x)/len,dz=(end.z-start.z)/len
      const hasOffset=Math.abs(rawOff)>=.01
      let sx=hasOffset?start.x-dz*rawOff:start.x
      let sz=hasOffset?start.z+dx*rawOff:start.z
      let ex=hasOffset?end.x-dz*rawOff:end.x
      let ez=hasOffset?end.z+dx*rawOff:end.z
      let sy=start.y,ey=end.y
      // Strictly exclude any walk segment colliding with ANY motor/bus lane (all road classes), medians, or no-ped zones.
      const safeWalkGraphPt=(px:number,pz:number)=>
        !isInShizijieNoPedZone(px,pz)&&!this.hitsMotorLane(px,pz,MOTOR_CLEARANCE)&&!this.sideClearances(px,pz,dx,dz).betweenMotors
      const probeSteps=Math.max(4,Math.ceil(len/2))
      let fullSafe=true
      for(let p=0;p<=probeSteps;p++){
        const t=p/probeSteps
        if(!safeWalkGraphPt(sx+(ex-sx)*t,sz+(ez-sz)*t)){fullSafe=false;break}
      }
      let trimmed=false,trimmedStart=false,trimmedEnd=false
      const prof=Array.isArray(entry[4])&&entry[4].length>=4?entry[4]:undefined
      let trimmedHeights:number[]|undefined
      if(!fullSafe){
        const segs=this.extractSafeSegments(sx,sz,ex,ez,safeWalkGraphPt)
        let bestSeg:[number,number,number,number]|undefined,bestLen=0
        for(const seg of segs){
          const l=Math.hypot(seg[2]-seg[0],seg[3]-seg[1])
          if(l>bestLen&&l>=3){bestLen=l;bestSeg=seg}
        }
        if(!bestSeg)continue
        trimmedStart=Math.hypot(bestSeg[0]-sx,bestSeg[1]-sz)>.15
        trimmedEnd=Math.hypot(bestSeg[2]-ex,bestSeg[3]-ez)>.15
        const inA=trimmedStart?.35:0,inB=trimmedEnd?.35:0
        if(bestLen-inA-inB<2.5)continue
        const nsx=bestSeg[0]+dx*inA,nsz=bestSeg[1]+dz*inA
        const nex=bestSeg[2]-dx*inB,nez=bestSeg[3]-dz*inB
        const t0=Math.max(0,Math.min(1,((nsx-sx)*dx+(nsz-sz)*dz)/len))
        const t1=Math.max(0,Math.min(1,((nex-sx)*dx+(nez-sz)*dz)/len))
        const hAt=(f:number)=>{
          if(!prof)return start.y+(end.y-start.y)*f
          if(f<=prof[0])return prof[1]
          if(f>=prof[prof.length-2])return prof[prof.length-1]
          let k=0
          while(k+4<prof.length&&prof[k+2]<=f)k+=2
          const f0=prof[k],f1=prof[k+2]
          return prof[k+1]+(prof[k+3]-prof[k+1])*((f-f0)/((f1-f0)||1))
        }
        sy=hAt(t0)
        ey=hAt(t1)
        if(prof&&t1-t0>1e-6){
          trimmedHeights=[0,sy]
          for(let k=0;k<prof.length;k+=2){
            if(prof[k]>t0+1e-6&&prof[k]<t1-1e-6)trimmedHeights.push((prof[k]-t0)/(t1-t0),prof[k+1])
          }
          trimmedHeights.push(1,ey)
        }
        sx=nsx;sz=nsz;ex=nex;ez=nez
        trimmed=true
      }
      if(segmentHitsShizijieNoPedZone(sx,sz,ex,ez))continue
      if(nearExistingNpcWalk(sx,sz,ex,ez,dx,dz))continue
      const mx=(sx+ex)*.5,mz=(sz+ez)*.5
      const heat=sampleSpatialHeat(mx,mz)
      const isCorePed=heat.inPedestrianCore&&Boolean(heat.dominantZoneId)
      const street=isCorePed
        ?`@walk:${heat.dominantZoneId}`
        :`@walk:${Math.floor(mx/160)}_${Math.floor(mz/160)}`
      const cls=isCorePed?'pedestrian':'tertiary'
      const rawId=typeof entry[3]==='number'&&Number.isFinite(entry[3])
        ?Math.abs(Math.trunc(entry[3]))
        :Math.abs(((fromId*2654435761)^toId^(offQ*40503))&0x1fffffff)
      const fwdId=-(rawId*2+1000001)
      const revId=-(rawId*2+1000002)
      let fNode=fromId,tNode=toId
      if(hasOffset||trimmedStart){
        fNode=-(rawId*2+5000001)
        nodes.set(fNode,{id:fNode,x:sx,z:sz,y:sy})
      }
      if(hasOffset||trimmedEnd){
        tNode=-(rawId*2+5000002)
        nodes.set(tNode,{id:tNode,x:ex,z:ez,y:ey})
      }
      const rawHeights=trimmed?trimmedHeights:prof
      let revHeights:number[]|undefined
      if(rawHeights){
        revHeights=new Array(rawHeights.length)
        for(let h=0;h<rawHeights.length;h+=2){
          const dst=rawHeights.length-2-h
          revHeights[dst]=1-rawHeights[h]
          revHeights[dst+1]=rawHeights[h+1]
        }
      }
      const fwd=add({id:fwdId,from:fNode,to:tNode,offset:0,cls,street,kind:'nonmotor',speedKmh:5,heights:rawHeights},true,false)
      const rev=add({id:revId,from:tNode,to:fNode,offset:0,cls,street,kind:'nonmotor',speedKmh:5,heights:revHeights},true,false)
      if(fwd&&rev){
        fwd.walkGraph=true;rev.walkGraph=true
        fwd.pairTrack=rev;rev.pairTrack=fwd
        this.computeWalkSafety(fwd);this.computeWalkSafety(rev)
        if(this.surfaceAt){
          fwd.surfaceState='pending';rev.surfaceState='pending'
          this.walkGraphPending++
        }else{
          fwd.surfaceState='ok';rev.surfaceState='ok'
          this.walkGraphAccepted++
        }
      }
    }
    // Synthesize quiet alley outer-sidewalk tracks along named tertiary/living_street alleys (motor-free, 1-3 walkers/alley).
    // Pick one canonical lane per undirected edge by smallest global lane.id so synthetic IDs are 100% deterministic across cells.
    const alleyByEdge=new Map<string,Lane>()
    for(let i=0;i<lanes.length;i++){
      const lane=lanes[i]
      if(lane.kind!=='motor'||!lane.street||lane.street.startsWith('@'))continue
      const cls=(lane.cls??'').replace(/_link$/,'')
      if(cls!=='tertiary'&&cls!=='living_street')continue
      const ek=lane.from<lane.to?`${lane.from}:${lane.to}`:`${lane.to}:${lane.from}`
      const prev=alleyByEdge.get(ek)
      if(!prev||lane.id<prev.id)alleyByEdge.set(ek,lane)
    }
    for(const lane of alleyByEdge.values()){
      const a=nodes.get(lane.from),b=nodes.get(lane.to)
      if(!a||!b)continue
      const len=Math.hypot(b.x-a.x,b.z-a.z)
      if(len<6)continue
      const dx=(b.x-a.x)/len,dz=(b.z-a.z)/len
      let sx=a.x,sz=a.z,ex=b.x,ez=b.z
      if(!this.surfaceAt){
        // Headless/unit-test fallback without surfaceAt: place outside all motor lanes + dodge clearance, or skip if blocked.
        const baseOff=(lane.offset||0)+(lane.width??3)*.5+.85
        let placed=false
        for(const side of [1,-1] as const){
          const off=side*baseOff
          const cx1=a.x-dz*off,cz1=a.z+dx*off,cx2=b.x-dz*off,cz2=b.z+dx*off
          if(segmentHitsShizijieNoPedZone(cx1,cz1,cx2,cz2))continue
          let ok=true
          for(const t of [0,.25,.5,.75,1]){
            const px=cx1+(cx2-cx1)*t,pz=cz1+(cz2-cz1)*t
            if(this.hitsMotorLane(px,pz,.45)||this.sideClearances(px,pz,dx,dz).betweenMotors){ok=false;break}
          }
          if(ok&&!nearExistingNpcWalk(cx1,cz1,cx2,cz2,dx,dz)){sx=cx1;sz=cz1;ex=cx2;ez=cz2;placed=true;break}
        }
        if(!placed)continue
      }else{
        if(segmentHitsShizijieNoPedZone(sx,sz,ex,ez))continue
        if(nearExistingNpcWalk(sx,sz,ex,ez,dx,dz))continue
      }
      const rawId=Math.abs(Math.trunc(lane.id))
      const fNode=-(rawId*2+4000001),tNode=-(rawId*2+4000002)
      nodes.set(fNode,{id:fNode,x:sx,z:sz,y:a.y})
      nodes.set(tNode,{id:tNode,x:ex,z:ez,y:b.y})
      const street=`@walk:alley:${lane.street}`
      const rawAlleyH=Array.isArray(lane.heights)&&lane.heights.length>=4?lane.heights:undefined
      let revAlleyH:number[]|undefined
      if(rawAlleyH){
        revAlleyH=new Array(rawAlleyH.length)
        for(let h=0;h<rawAlleyH.length;h+=2){
          const dst=rawAlleyH.length-2-h
          revAlleyH[dst]=1-rawAlleyH[h]
          revAlleyH[dst+1]=rawAlleyH[h+1]
        }
      }
      const fwd=add({id:-(rawId*2+3000001),from:fNode,to:tNode,offset:0,cls:'tertiary',street,kind:'nonmotor',speedKmh:5,heights:rawAlleyH},true,false)
      const rev=add({id:-(rawId*2+3000002),from:tNode,to:fNode,offset:0,cls:'tertiary',street,kind:'nonmotor',speedKmh:5,heights:revAlleyH},true,false)
      if(fwd&&rev){
        fwd.walkGraph=true;rev.walkGraph=true
        fwd.alleySynth=true;rev.alleySynth=true
        fwd.pairTrack=rev;rev.pairTrack=fwd
        this.computeWalkSafety(fwd);this.computeWalkSafety(rev)
        if(this.surfaceAt){
          fwd.surfaceState='pending';rev.surfaceState='pending'
          this.walkGraphPending++
        }else{
          fwd.surfaceState='ok';rev.surfaceState='ok'
          this.walkGraphAccepted++
        }
      }
    }
  }
  private onwardWalkGraph(track:Track):{track:Track,dist:number}|undefined{
    const exits=this.exits.get(track.to)
    if(exits&&exits.length){
      const choices:Track[]=[]
      const straight:Track[]=[]
      for(let i=0;i<exits.length;i++){
        const next=exits[i]
        if(!next.walk||!next.walkGraph||next===track||next===track.pairTrack||next.to===track.from)continue
        if(!this.usable(next))continue
        if(Math.hypot(next.start.x-track.end.x,next.start.z-track.end.z)>1.2)continue
        if(segmentHitsShizijieNoPedZone(next.start.x,next.start.z,next.end.x,next.end.z))continue
        choices.push(next)
        if(next.dx*track.dx+next.dz*track.dz>.55)straight.push(next)
      }
      if(choices.length){
        const pool=straight.length&&this.random()<.65?straight:choices
        return {track:pool[Math.floor(this.random()*pool.length)],dist:0}
      }
    }
    if(track.alleySynth&&track.street){
      const col=Math.floor(track.end.x/128),row=Math.floor(track.end.z/128)
      let best:Track|undefined,bestD=2.2
      for(let dc=-1;dc<=1;dc++)for(let dr=-1;dr<=1;dr++){
        for(const next of this.cells.get(`${col+dc},${row+dr}`)??[]){
          if(!next.alleySynth||next.street!==track.street||next===track||next===track.pairTrack)continue
          if(next.dx*track.dx+next.dz*track.dz<=.5)continue
          const d=Math.hypot(next.start.x-track.end.x,next.start.z-track.end.z)
          if(d<bestD&&this.usable(next)&&!segmentHitsShizijieNoPedZone(next.start.x,next.start.z,next.end.x,next.end.z)){
            bestD=d;best=next
          }
        }
      }
      if(best)return {track:best,dist:0}
    }
    return undefined
  }
  private buildPedestrianSignalIndex(graph:Graph,nodes:Map<number,Node>){
    if(!this.signal.size)return
    const sigLaneIds=new Set<number>()
    for(const sig of this.signal.values()){
      for(const phase of sig.phases)for(const lid of phase.lanes)sigLaneIds.add(lid)
    }
    type SigLaneGeom={dx:number,dz:number,ax:number,az:number,bx:number,bz:number}
    const laneGeom=new Map<number,SigLaneGeom>()
    for(const lane of graph.lanes){
      if(!sigLaneIds.has(lane.id))continue
      const a=nodes.get(lane.from),b=nodes.get(lane.to)
      if(!a||!b)continue
      const len=Math.hypot(b.x-a.x,b.z-a.z)
      if(len<.5)continue
      const dx=(b.x-a.x)/len,dz=(b.z-a.z)/len,off=lane.offset||0
      laneGeom.set(lane.id,{dx,dz,ax:a.x-dz*off,az:a.z+dx*off,bx:b.x-dz*off,bz:b.z+dx*off})
    }
    type SigEntry={node:number,x:number,z:number,phaseSegs:SigLaneGeom[][]}
    const sigGrid=new Map<number,SigEntry[]>()
    for(const sig of this.signal.values()){
      if(!this.signalPlan.has(sig.node))continue
      const sn=nodes.get(sig.node)
      if(!sn)continue
      const phaseDirs:[number,number][][]=[]
      const phaseSegs:SigLaneGeom[][]=[]
      for(const phase of sig.phases){
        const dirs:[number,number][]=[],segs:SigLaneGeom[]=[]
        for(const lid of phase.lanes){
          const g=laneGeom.get(lid)
          if(!g)continue
          segs.push(g)
          if(!dirs.some(([vx,vz])=>Math.abs(vx*g.dx+vz*g.dz)>.995))dirs.push([g.dx,g.dz])
        }
        phaseDirs.push(dirs);phaseSegs.push(segs)
      }
      this.signalPhaseDirs.set(sig.node,phaseDirs)
      const k=Math.floor(sn.x/64)*65536+Math.floor(sn.z/64)
      const bucket=sigGrid.get(k)??[];bucket.push({node:sig.node,x:sn.x,z:sn.z,phaseSegs});sigGrid.set(k,bucket)
    }
    const MAX_RADIUS=48,CLOSE_RADIUS=32,CONFLICT_LANE_DIST_SQ=16**2
    for(const track of this.allTracks()){
      if(!track.walk||!track.painted)continue
      const mx=(track.start.x+track.end.x)*.5,mz=(track.start.z+track.end.z)*.5
      const col=Math.floor(mx/64),row=Math.floor(mz/64)
      let bestNode=0,bestMask=0,bestDistSq=MAX_RADIUS*MAX_RADIUS
      let found=false
      for(let dc=-1;dc<=1;dc++)for(let dr=-1;dr<=1;dr++){
        const bucket=sigGrid.get((col+dc)*65536+(row+dr))
        if(!bucket)continue
        for(const entry of bucket){
          const dSq=(mx-entry.x)**2+(mz-entry.z)**2
          if(dSq>bestDistSq)continue
          const mask=this.computePedConflictMask(entry.node,track.dx,track.dz)
          if(mask===null)continue
          if(dSq>CLOSE_RADIUS*CLOSE_RADIUS){
            let nearConflict=false
            for(let p=0;p<entry.phaseSegs.length&&!nearConflict;p++){
              if((mask&(1<<p))===0)continue
              for(const seg of entry.phaseSegs[p]){
                if(pointToSegmentDistSq(mx,mz,seg.ax,seg.az,seg.bx,seg.bz)<=CONFLICT_LANE_DIST_SQ){nearConflict=true;break}
              }
            }
            if(!nearConflict)continue
          }
          bestDistSq=dSq;bestNode=entry.node;bestMask=mask;found=true
        }
      }
      if(found)track.pedSignal={signalNode:bestNode,conflictMask:bestMask}
    }
  }
  // Each measured walk track learns the track that leads into it (the one onwardWalk would continue from)
  // and how far back on it the nearest >=0.85 m station is, so a walker can back out of a pinch across the joint.
  private linkCorridors(){
    const tolerance=.45
    for(const track of this.allTracks()){
      const corridor=track.corridor
      if(!corridor)continue
      corridor.pair=track.pairTrack?.corridor
      const {x,z}=track.start
      for(let col=Math.floor((x-tolerance)/128);col<=Math.floor((x+tolerance)/128);col++)for(let row=Math.floor((z-tolerance)/128);row<=Math.floor((z+tolerance)/128);row++){
        for(const prev of this.cells.get(`${col},${row}`)??[]){
          if(!prev.walk||!prev.corridor||prev.link||prev===track||prev===track.pairTrack||prev.street!==track.street||prev.dx*track.dx+prev.dz*track.dz<.7)continue
          const joint=Math.hypot(prev.end.x-x,prev.end.z-z)
          if(joint>tolerance||Math.abs(trackHeight(prev,prev.length)-trackHeight(track,0))>tolerance)continue
          const back=bayBehind(prev.corridor,prev.length),gap=back+joint
          if(gap<=8&&gap<(corridor.behind?.gap??Infinity))corridor.behind={track:prev,target:prev.length-back,gap}
        }
      }
    }
  }
  private onwardWalk(track:Track){
    if(track.nextLink&&this.usable(track.nextLink))return {track:track.nextLink,dist:0}
    const {x,z}=track.end, tolerance=.45
    let best:{track:Track,dist:number,remaining:number}|undefined
    for(let col=Math.floor((x-tolerance)/128);col<=Math.floor((x+tolerance)/128);col++){
      for(let row=Math.floor((z-tolerance)/128);row<=Math.floor((z+tolerance)/128);row++){
        for(const next of this.cells.get(`${col},${row}`)??[]){
          if(!next.walk||next===track||next===track.pairTrack)continue
          if(next.link||track.link){
            if(next.link===track.link||Math.hypot(x-next.start.x,z-next.start.z)>tolerance)continue
          }else if(next.street!==track.street||next.dx*track.dx+next.dz*track.dz<.7)continue
          if(!this.usable(next))continue
          const dist=Math.max(0,Math.min(next.length,(x-next.start.x)*next.dx+(z-next.start.z)*next.dz))
          const remaining=next.length-dist
          if(remaining<(next.link ? .5 : WALK_MIN_LEN)||(best&&remaining<=best.remaining))continue
          const nxPt=next.start.x+dist*next.dx,nzPt=next.start.z+dist*next.dz
          if(Math.hypot(nxPt-x,nzPt-z)>tolerance)continue
          if(segmentHitsShizijieNoPedZone(next.start.x,next.start.z,next.end.x,next.end.z)||segmentHitsShizijieNoPedZone(x,z,nxPt,nzPt))continue
          if(Math.abs(trackHeight(next,dist)-trackHeight(track,track.length))>tolerance)continue
          best={track:next,dist,remaining}
        }
      }
    }
    return best
  }
  /** Whether a walker on this track can go WALK_MIN_ROAM metres, onward and back together, before running out of pavement. */
  private roams(track:Track):boolean{
    if(track.length>=WALK_MIN_ROAM)return true
    // A yes is final. A no may only mean the neighbouring tile is not in yet, so ask again later.
    if(track.roams||track.roamCheckedAt!==undefined&&this.time-track.roamCheckedAt<ROAM_RETRY_S)return Boolean(track.roams)
    let metres=track.length
    const seen=new Set<Track>([track])
    for(const from of [track,track.pairTrack]){
      let at:Track|undefined=from
      while(at&&metres<WALK_MIN_ROAM){
        const next:{track:Track,dist:number}|undefined=this.onwardWalk(at)
        if(!next||seen.has(next.track)||next.track.pairTrack&&seen.has(next.track.pairTrack))break
        seen.add(next.track);metres+=next.track.length-next.dist;at=next.track
      }
    }
    track.roamCheckedAt=this.time
    return track.roams=metres>=WALK_MIN_ROAM
  }
  private shizijieTurnOrReverse(track:Track){
    const {x,z}=track.end
    if(!isNearShizijiePrecinct(x,z,12))return undefined
    const tolerance=4.5
    let best:{track:Track,dist:number,gap:number}|undefined
    for(let col=Math.floor((x-tolerance)/128);col<=Math.floor((x+tolerance)/128);col++){
      for(let row=Math.floor((z-tolerance)/128);row<=Math.floor((z+tolerance)/128);row++){
        for(const next of this.cells.get(`${col},${row}`)??[]){
          if(!next.walk||next===track||next===track.pairTrack||next.dx*track.dx+next.dz*track.dz<-.75)continue
          if(!this.usable(next))continue
          const dist=Math.max(0,Math.min(next.length,(x-next.start.x)*next.dx+(z-next.start.z)*next.dz))
          if(next.length-dist<WALK_MIN_LEN)continue
          const nxPt=next.start.x+dist*next.dx,nzPt=next.start.z+dist*next.dz
          const gap=Math.hypot(nxPt-x,nzPt-z)
          if(gap>tolerance||(best&&gap>=best.gap))continue
          if(segmentHitsShizijieNoPedZone(next.start.x,next.start.z,next.end.x,next.end.z)||segmentHitsShizijieNoPedZone(x,z,nxPt,nzPt))continue
          if(gap>.5&&this.surfaceAt){
            const midKs=this.surfaceAt((x+nxPt)*.5,(z+nzPt)*.5)
            if(midKs&&!isSafeWalkSurface(midKs))continue
          }
          if(Math.abs(trackHeight(next,dist)-trackHeight(track,track.length))>.6)continue
          best={track:next,dist,gap}
        }
      }
    }
    if(best)return best
    const rev=track.pairTrack
    if(rev&&this.usable(rev)&&!segmentHitsShizijieNoPedZone(rev.start.x,rev.start.z,rev.end.x,rev.end.z)){
      return {track:rev,dist:0}
    }
    return undefined
  }
  isJunction(node:number){return this.junctions.has(node)||this.signal.has(node)}
  inherit(previous:Traffic){
    this.time=previous.time
    this.warmUntil=previous.warmUntil
    this.hasLastCamera=previous.hasLastCamera
    this.lastCamera.x=previous.lastCamera.x;this.lastCamera.y=previous.lastCamera.y;this.lastCamera.z=previous.lastCamera.z
    this.rulePolicy={
      ...previous.rulePolicy,
      ...(previous.rulePolicy.secondaryWeights?{secondaryWeights:{...previous.rulePolicy.secondaryWeights}}:{}),
    }
    this.dutyConfig={...previous.dutyConfig};this.dutyTracksCache.clear();this.lastDutyTracks=undefined
    if(this.cityFlowEnabled&&previous.cityClockInitialized){
      this.cityHour=previous.cityHour
      this.cityWeather=previous.cityWeather
      this.cityClockInitialized=true
      this.smoothedMotorTide=previous.smoothedMotorTide
      this.smoothedPedTide=previous.smoothedPedTide
      this.smoothedScooterShare=previous.smoothedScooterShare
      this.smoothedPedSpeedFactor=previous.smoothedPedSpeedFactor
      this.clockJumpBoostUntil=previous.clockJumpBoostUntil
    }
    for(const actor of previous.actors){
      const prevTrack=actor.track
      const prevOrigSX=prevTrack.origStartX??prevTrack.start.x
      const prevOrigSZ=prevTrack.origStartZ??prevTrack.start.z
      const prevOrigEX=prevTrack.origEndX??prevTrack.end.x
      const prevOrigEZ=prevTrack.origEndZ??prevTrack.end.z
      const geomMatches=(candidate:Track)=>{
        const cSX=candidate.origStartX??candidate.start.x,cSZ=candidate.origStartZ??candidate.start.z
        const cEX=candidate.origEndX??candidate.end.x,cEZ=candidate.origEndZ??candidate.end.z
        return Math.hypot(cSX-prevOrigSX,cSZ-prevOrigSZ)<1&&Math.hypot(cEX-prevOrigEX,cEZ-prevOrigEZ)<1
      }
      let track=this.exits.get(prevTrack.from)?.find(candidate=>
        candidate.id===prevTrack.id&&candidate.kind===prevTrack.kind&&!!candidate.virtual===!!prevTrack.virtual&&!!candidate.walkGraph===!!prevTrack.walkGraph&&(!prevTrack.walkGraph||geomMatches(candidate)))
      if(!track&&prevTrack.walkGraph){
        track=this.exits.get(prevTrack.from)?.find(candidate=>
          candidate.walkGraph&&candidate.to===prevTrack.to&&geomMatches(candidate))
      }
      if(track&&(actor.kind==='person'||!track.inQuietZone)){
        if(track.walkGraph&&prevTrack.surfaceState==='ok'&&track.surfaceState==='pending'){
          const syncTrack=(dst:Track,src:Track)=>{
            dst.origStartX=src.origStartX??dst.start.x;dst.origStartZ=src.origStartZ??dst.start.z
            dst.origEndX=src.origEndX??dst.end.x;dst.origEndZ=src.origEndZ??dst.end.z
            dst.start={...src.start};dst.end={...src.end}
            dst.length=src.length;dst.dx=src.dx;dst.dz=src.dz;dst.yaw=src.yaw
            dst.dodgeMin=src.dodgeMin;dst.dodgeMax=src.dodgeMax;dst.tightEdge=src.tightEdge
            dst.surfaceState='ok'
            this.registerTrackCells(dst)
          }
          syncTrack(track,prevTrack)
          if(track.pairTrack&&prevTrack.pairTrack)syncTrack(track.pairTrack,prevTrack.pairTrack)
          this.walkGraphPending=Math.max(0,this.walkGraphPending-1)
          this.walkGraphAccepted++
        }
        actor.track=track;this.actors.push(actor);actorOwners.set(actor,this)
      }
    }
    for(const [node,queue] of previous.queues)if(this.junctions.has(node))this.queues.set(node,queue.filter(actor=>this.actors.includes(actor)))
  }
  private position(actor:Actor){
    const {track,dist}=actor
    if(actor.kind==='person'&&actor.dodge!==0&&!actor.squeeze){
      const lo=track.dodgeMin??-WALK_OFFSET,hi=track.dodgeMax??WALK_OFFSET
      actor.dodge=Math.max(lo,Math.min(hi,actor.dodge))
    }
    const pullingOver=actor.dutyState==='pulling_over'||actor.dutyState==='pulled_over'
    const encroachLat=actor.kind==='person'||pullingOver?0:(actor.encroachOffset??0)
    const totalOffset=track.offset+actor.dodge+encroachLat+(actor.wrongWay?WRONG_WAY_LATERAL_OFFSET:0)
    const corner=this.cornerScratch
    const cornering=!actor.wrongWay&&this.cornerPoseFor(actor.kind,track,dist,totalOffset-track.offset,this.cornerPrev(actor,track),this.cornerNext(actor,track),corner)
    actor.cornerKappa=cornering?corner.kappa:undefined
    actor.x=cornering?corner.x:track.start.x+track.dx*dist-track.dz*totalOffset
    actor.z=cornering?corner.z:track.start.z+track.dz*dist+track.dx*totalOffset
    if(actor.kind!=='person'&&track.nearQuietZone&&!track.inQuietZone&&this.isPointQuiet(actor.x,actor.z)){
      actor.dodge=0
      if(actor.encroachOffset)actor.encroachOffset=0
      const baseOff=track.offset+(actor.wrongWay?WRONG_WAY_LATERAL_OFFSET:0)
      actor.x=track.start.x+track.dx*dist-track.dz*baseOff
      actor.z=track.start.z+track.dz*dist+track.dx*baseOff
      actor.cornerKappa=undefined
      if(actor.wrongWay&&this.isPointQuiet(actor.x,actor.z)){
        actor.x=track.start.x+track.dx*dist-track.dz*track.offset
        actor.z=track.start.z+track.dz*dist+track.dx*track.offset
      }
    }
    if(actor.kind!=='person')this.dutyConfig.constrainActorPosition?.(actor)
    if(actor.kind==='person'&&(actor.dodge!==0&&(track.tightEdge||track.walkGraph||this.surfaceAt)||isInShizijieNoPedZone(actor.x,actor.z))){
      const ks=this.surfaceAt?.(actor.x,actor.z)
      const badSurface=track.walkGraph
        ?(this.hitsMotorLane(actor.x,actor.z,.35)||(ks!==undefined&&!this.isWalkGraphPointSafe(actor.x,actor.z,ks,Boolean(track.alleySynth))))
        :((track.tightEdge&&!actor.squeeze&&this.hitsMotorLane(actor.x,actor.z,.35))||(ks!==undefined&&!track.painted&&!isSafeWalkSurface(ks)))
      if(badSurface||isInShizijieNoPedZone(actor.x,actor.z)){
        actor.dodge=0
        actor.x=track.start.x+track.dx*dist-track.dz*track.offset
        actor.z=track.start.z+track.dz*dist+track.dx*track.offset
        if(isInShizijieNoPedZone(actor.x,actor.z)){
          const [cx,cz]=clampOutsideShizijieNoPedZone(actor.x,actor.z)
          actor.x=cx;actor.z=cz
        }
      }
    }
    const pose=track.floor?contactPose(track,dist,undefined,undefined,undefined,actor.dodge+encroachLat+(actor.wrongWay?WRONG_WAY_LATERAL_OFFSET:0),this.poseScratch):undefined
    actor.pitch=pose?(actor.wrongWay?-pose.pitch:pose.pitch):0
    actor.roll=pose?(actor.wrongWay?-pose.roll:pose.roll):0
    const reference=pose?.y??trackHeight(track,dist)
    const car=actor.kind==='car'
    actor.y=this.sampleGround?.(actor.x,actor.z,reference,car)??reference
    if(actor.y!==reference&&this.sampleGround){
      // The baked reference may be below a ramp. Recheck deck eligibility at the placed height.
      for(let pass=0;pass<3;pass++){
        const support=this.sampleGround(actor.x,actor.z,actor.y,car)
        if(support===undefined||support===actor.y)break
        actor.y=support
      }
    }
    actor.yaw=actor.wrongWay?Math.atan2(-track.dx,-track.dz):actor.cornerKappa!==undefined?corner.yaw:track.yaw
  }
  /** Light a lane sees at its end node. Arithmetic lives in `SignalPlan`; this only picks the time. */
  phase(track:{id:number,to:number},time=this.time+this.signalShift):'green'|'red'|'yellow'{
    return this.signalPlan.color(track.to,track.id,time)??(this.signal.has(track.to)?'red':'green')
  }
  green(track:{id:number,to:number,isJunctionInternal?:boolean},time=this.time+this.signalShift){
    if(track.isJunctionInternal)return true
    return this.phase(track,time)==='green'
  }
  private collectCandidates(tracks:readonly Track[],camera:Position,searchRadius=200,reuse=false){
    const candidates=reuse?this.candidateResult.candidates:[]
    if(reuse)candidates.length=0
    let availableLength=0
    for(let i=0;i<tracks.length;i++){
      const track=tracks[i]
      if(track.isJunctionInternal||!this.usable(track)||track.walk&&!this.roams(track))continue
      const dx=camera.x-track.start.x+track.dz*track.offset,dz=camera.z-track.start.z-track.dx*track.offset
      const perpSq=(dx*track.dz-dz*track.dx)**2
      if(perpSq>=searchRadius*searchRadius)continue
      const center=dx*track.dx+dz*track.dz,span=Math.sqrt(searchRadius*searchRadius-perpSq)
      const min=Math.max(0,center-span),max=Math.min(track.length,center+span)
      if(max>min){
        availableLength+=max-min
        if(reuse){
          let slot=this.candidateScratch[candidates.length]
          if(!slot){slot={track,min,max,end:availableLength};this.candidateScratch.push(slot)}
          else{slot.track=track;slot.min=min;slot.max=max;slot.end=availableLength}
          candidates.push(slot)
        }else{
          candidates.push({track,min,max,end:availableLength})
        }
      }
    }
    if(reuse){this.candidateResult.availableLength=availableLength;return this.candidateResult}
    return {candidates,availableLength}
  }
  private evalHiddenGate(
    pos:Position,
    camera:Position,
    visible:((point:Position)=>boolean)|undefined,
    hl:DutyHiddenLifecycleConfig,
  ):{allowed:boolean,bridgeEndDistM:number,playerDistM:number,cameraDistM:number,inFrustum:boolean}{
    const bridgeEndDistM=hl.bridgeEndDistance(pos)
    const officerPos=this.dutyOfficer?.active?this.dutyOfficer.pos:undefined
    const cameraDistM=Math.hypot(pos.x-camera.x,pos.z-camera.z)
    const playerDistM=officerPos?Math.hypot(pos.x-officerPos.x,pos.z-officerPos.z):cameraDistM
    const inFrustum=Boolean(visible?.(pos))
    const allowed=
      bridgeEndDistM>=hl.minBridgeEndDistM&&
      playerDistM>=hl.minPlayerDistM&&
      cameraDistM>=hl.minPlayerDistM&&
      !(inFrustum&&(cameraDistM<=hl.frustumMinDistM||playerDistM<=hl.frustumMinDistM))
    return {allowed,bridgeEndDistM,playerDistM,cameraDistM,inFrustum}
  }
  private emitLifecycle(
    type:'spawn'|'despawn',
    actor:Actor,
    camera:Position,
    visible:((point:Position)=>boolean)|undefined,
  ):void{
    const cb=type==='spawn'?this.onActorSpawn:this.onActorDespawn
    if(!cb)return
    const hl=this.dutyConfig.hiddenLifecycle
    const officerPos=this.dutyOfficer?.active?this.dutyOfficer.pos:undefined
    const cameraDistM=Math.hypot(actor.x-camera.x,actor.z-camera.z)
    const playerDistM=officerPos?Math.hypot(actor.x-officerPos.x,actor.z-officerPos.z):cameraDistM
    cb({
      type,
      actor,
      actorId:ensureActorId(actor),
      kind:actor.kind,
      pos:{x:actor.x,y:actor.y,z:actor.z},
      bridgeEndDistM:hl?hl.bridgeEndDistance(actor):0,
      playerDistM,
      cameraDistM,
      inFrustum:Boolean(visible?.(actor)),
      time:this.time,
    })
  }
  private trySpawnFromPool(
    pool:{candidates:{track:Track,min:number,max:number,end:number}[],availableLength:number},
    kind:Actor['kind'],
    camera:Position,
    hiddenCheck:(point:Position)=>boolean,
    spawnStreet?:string,
    dutyWeighted=false,
    overrideWeights?:DutyViolationWeights,
    ignoreExternalExclusion=false,
    visible?:(point:Position)=>boolean,
    approachPref?:{attempt:number,otherMotor?:Actor},
  ):Actor|null{
    const {candidates,availableLength}=pool
    if(!candidates.length||availableLength<=0)return null
    const walk=kind==='person',scooter=kind==='scooter'
    const hl=dutyWeighted?this.dutyConfig.hiddenLifecycle:undefined
    const sampleTrackForPick=candidates[Math.floor(this.random()*candidates.length)].track
    const allowWrongWay=!walk&&scooter
    const mx=(sampleTrackForPick.start.x+sampleTrackForPick.end.x)*.5,mz=(sampleTrackForPick.start.z+sampleTrackForPick.end.z)*.5
    const nearModShop=(mx-SHIZIJIE_MOD_SHOP.x)**2+(mz-SHIZIJIE_MOD_SHOP.z)**2<140**2
    const approachingSignal=this.signal.has(sampleTrackForPick.to)
    const activePolicy=this.dutyConfig.policy?{...this.rulePolicy,...this.dutyConfig.policy}:this.rulePolicy
    const activeStory=this.getStoryOverride()
    const rawProfile=scooter
      ?pickTwoWheelProfile(
          this.random,
          overrideWeights??this.dutyConfig.weights,
          dutyWeighted||this.dutyConfig.active,
          {allowWrongWay,nearModShop,approachingSignal,policy:activePolicy,storyOverride:activeStory},
        )
      :undefined
    const profile=rawProfile&&rawProfile.violations.length>0&&!this.canSpawnViolator()
      ?{
          ...rawProfile,
          violation:'none' as const,
          violations:[] as ActiveTrafficViolation[],
          violationMask:0,
          laneCompliant:true,
          encroachmentKind:'none' as const,
          encroachOffset:0,
        }
      :rawProfile
    const nonScooterCompliance=!scooter?sampleNpcLaneCompliance(walk?'person':'car',this.random,activePolicy):undefined
    const wrongWay=Boolean(profile&&profile.violations.includes('wrong_way')&&allowWrongWay)
    let picked:{track:Track,min:number,max:number}|undefined
    if(hl?.canSpawnOnTrack){
      const eligible:{track:Track,min:number,max:number,len:number}[]=[]
      for(const c of candidates){
        if(!hl.canSpawnOnTrack(c.track,wrongWay))continue
        eligible.push({track:c.track,min:c.min,max:c.max,len:c.max-c.min})
      }
      if(!eligible.length)return null
      let chosenPool=eligible
      // Balance bidirectional inflow so blocking one lane never starves opposite-direction traffic.
      const refTrack=eligible[0].track
      const refSign=wrongWay?-1:1
      const refDx=refTrack.dx*refSign,refDz=refTrack.dz*refSign
      const groupA:typeof eligible=[],groupB:typeof eligible=[]
      for(const c of eligible){
        const sign=wrongWay?-1:1
        const dot=c.track.dx*sign*refDx+c.track.dz*sign*refDz
        if(dot>=0)groupA.push(c)
        else groupB.push(c)
      }
      if(groupA.length&&groupB.length){
        let cntA=0,cntB=0
        for(const other of this.actors){
          if(other.leaving||other.pendingRecycle||other.kind!==kind)continue
          const oSign=other.wrongWay?-1:1
          const dot=other.track.dx*oSign*refDx+other.track.dz*oSign*refDz
          if(dot>=0)cntA++
          else cntB++
        }
        if(cntA!==cntB&&this.random()<.85){
          chosenPool=cntA<cntB?groupA:groupB
        }
      }
      let totalLen=0
      for(const c of chosenPool)totalLen+=c.len
      if(totalLen<=0)return null
      let metre=this.random()*totalLen
      picked=chosenPool[chosenPool.length-1]
      for(const c of chosenPool){
        metre-=c.len
        if(metre<=0){picked=c;break}
      }
    }else{
      const metre=this.random()*availableLength
      picked=candidates.find(candidate=>candidate.end>metre)??candidates[candidates.length-1]
    }
    const {track,min,max}=picked
    const finalWrongWay=Boolean(wrongWay&&!track.walk&&track.kind==='nonmotor')
    let finalViolations=profile?.violations
    let finalViolation=profile?.violation
    let finalViolationMask=profile?.violationMask
    let finalLaneCompliant=profile?.laneCompliant
    let finalEncroachmentKind=profile?.encroachmentKind
    let finalEncroachOffset=profile?.encroachOffset
    if(profile&&wrongWay&&!finalWrongWay){
      const stripped=profile.violations.filter(v=>v!=='wrong_way')
      finalViolations=stripped
      finalViolation=stripped[0]??'none'
      finalViolationMask=encodeViolationMask(stripped)
      if(stripped.length===0){
        finalLaneCompliant=true
        finalEncroachmentKind='none'
        finalEncroachOffset=0
      }
    }
    const cruiseSpeed=hl
      ?Math.min(track.speedKmh/3.6,kind==='car'?9.5:6.2)
      :0
    const actor:Actor={
      id:`actor_${nextActorUid++}`,
      track,
      dist:min+this.random()*(max-min),
      speed:cruiseSpeed,
      kind,
      down:0,
      dodge:0,
      x:0,
      y:0,
      z:0,
      yaw:0,
      scale:hl?1:0,
      leaving:false,
      halfWidth:walk||scooter?.3:.9*CAR_SCALE,
      halfLength:walk?.3:scooter?.85:2.1*CAR_SCALE,
      height:1.5,
      ...(profile?{
        violation:finalViolation!,
        violations:[...finalViolations!],
        violationMask:finalViolationMask!,
        vehicleSubtype:profile.vehicleSubtype,
        laneCompliant:finalLaneCompliant!,
        encroachmentKind:finalEncroachmentKind!,
        encroachOffset:finalEncroachOffset!,
        cited:false,
        dutyState:'normal' as const,
        ...(finalWrongWay?{wrongWay:true}:{}),
        ...(finalViolations!.includes('red_light_run')?{redLightActive:false}:{}),
      }:{
        laneCompliant:nonScooterCompliance?.laneCompliant??true,
        encroachmentKind:nonScooterCompliance?.encroachmentKind??'none',
        encroachOffset:nonScooterCompliance?.encroachOffset??0,
      }),
      ...(spawnStreet?{spawnStreet}:{}),
    }
    if(walk&&!canRoute(track.corridor,actor.dist,this.actors))return null
    this.position(actor)
    if(!walk&&this.isPointQuiet(actor.x,actor.z))return null
    if(!walk&&!hl&&approachPref&&approachPref.attempt<18){
      const approach=(camera.x-actor.x)*track.dx+(camera.z-actor.z)*track.dz
      if(approach<10||approach>150)return null
      if(approachPref.attempt<10&&approachPref.otherMotor&&track.dx*approachPref.otherMotor.track.dx+track.dz*approachPref.otherMotor.track.dz>.5)return null
    }
    if(!ignoreExternalExclusion&&this.externalExclusion){
      const ex=this.externalExclusion
      if((actor.x-ex.center.x)**2+(actor.z-ex.center.z)**2<=ex.radius**2)return null
    }
    if(walk&&this.isPedestrianExcluded(actor.x,actor.z))return null
    if(hl){
      const gate=this.evalHiddenGate(actor,camera,visible,hl)
      if(!gate.allowed){
        if(gate.bridgeEndDistM>=hl.minBridgeEndDistM)this.deferredSpawnCount++
        return null
      }
    }else if(!hiddenCheck(actor)){
      return null
    }
    const minSpacing=walk?.5:hl?14:5
    const minSpacingSq=minSpacing*minSpacing
    const scCol=Math.floor(actor.x/16),scRow=Math.floor(actor.z/16)
    if(walk){
      for(let ec=scCol-1;ec<=scCol+1;ec++)for(let er=scRow-1;er<=scRow+1;er++){
        const bin=this.obstacles.get(ec*65536+er)
        if(!bin)continue
        for(let i=0;i<bin.length;i++){
          const other=bin[i]
          if('kind' in other&&distanceSq(other,actor)<minSpacingSq)return null
        }
      }
    }else{
      const aDirX=finalWrongWay?-track.dx:track.dx
      const aDirZ=finalWrongWay?-track.dz:track.dz
      // O(1) spatial grid check: never pop-spawn inside 28m braking corridor of nearby vehicles
      for(let ec=scCol-2;ec<=scCol+2;ec++)for(let er=scRow-2;er<=scRow+2;er++){
        const bin=this.obstacles.get(ec*65536+er)
        if(!bin)continue
        for(let i=0;i<bin.length;i++){
          const other=bin[i]
          if(!('kind' in other))continue
          if(distanceSq(other,actor)<minSpacingSq)return null
          if(other.kind==='person'||other.leaving)continue
          const dx=actor.x-other.x,dz=actor.z-other.z
          const oUx=other.wrongWay?-other.track.dx:other.track.dx
          const oUz=other.wrongWay?-other.track.dz:other.track.dz
          const aheadFromOther=dx*oUx+dz*oUz
          const latFromOther=Math.abs(dx*oUz-dz*oUx)
          const sumLen=actor.halfLength+other.halfLength
          const sumWid=actor.halfWidth+other.halfWidth
          if(this.cityFlowEnabled&&!hl){
            if(aheadFromOther>-6&&aheadFromOther<28&&latFromOther<sumWid+1.1)return null
            const aheadFromMe=-dx*aDirX-dz*aDirZ
            const latFromMe=Math.abs(dx*aDirZ-dz*aDirX)
            if(aheadFromMe>-4&&aheadFromMe<24&&latFromMe<sumWid+1.1)return null
          }
        }
      }
    }
    if(hl&&!walk){
      const headway=kind==='car'?(hl.minCarHeadwayM??34):(hl.minScooterHeadwayM??36)
      if(headway>minSpacing){
        const headwaySq=headway*headway
        const aDirX=finalWrongWay?-track.dx:track.dx
        const aDirZ=finalWrongWay?-track.dz:track.dz
        for(const other of this.actors){
          if(other.leaving||other.pendingRecycle||other.kind!==kind)continue
          const oDirX=other.wrongWay?-other.track.dx:other.track.dx
          const oDirZ=other.wrongWay?-other.track.dz:other.track.dz
          if(aDirX*oDirX+aDirZ*oDirZ<=0.5)continue
          if(distanceSq(other,actor)<headwaySq)return null
        }
      }
    }
    if(!walk&&nearStatic(actor.x,actor.z)&&resolveContact(actor,actor.y,actor.yaw,actor.halfWidth,actor.halfLength,staticSolids))return null
    if(!walk&&this.stepBuses.length>0){
      for(let b=0;b<this.stepBuses.length;b++){
        const bus=this.stepBuses[b]
        if(Math.abs(bus.y-actor.y)>3)continue
        if(this.obbDepth(actor.x,actor.z,actor.yaw,actor.halfWidth+1.4,actor.halfLength+18.0,bus.x,bus.z,bus.yaw,bus.halfWidth,bus.halfLength)>0)return null
      }
    }
    actorOwners.set(actor,this)
    this.actors.push(actor)
    this.insertObstacle(actor)
    this.emitLifecycle('spawn',actor,camera,visible)
    return actor
  }
  private getDutyTracks(cx:number,cz:number,radius:number):{nonmotor:Track[],motor:Track[]}{
    if(cx===this.lastDutyCx&&cz===this.lastDutyCz&&radius===this.lastDutyR&&this.lastDutyTracks)return this.lastDutyTracks
    const key=`${cx.toFixed(2)},${cz.toFixed(2)},${radius.toFixed(1)}`
    const cached=this.dutyTracksCache.get(key)
    if(cached){this.lastDutyCx=cx;this.lastDutyCz=cz;this.lastDutyR=radius;this.lastDutyTracks=cached;return cached}
    const rSq=radius**2
    const bridgeNm:Track[]=[],realNm:Track[]=[],virtNm:Track[]=[]
    const bridgeMotor:Track[]=[],otherMotor:Track[]=[]
    for(const list of this.exits.values())for(const t of list){
      if(t.walk)continue
      const mx=(t.start.x+t.end.x)*.5,mz=(t.start.z+t.end.z)*.5
      if((mx-cx)**2+(mz-cz)**2>rSq)continue
      if(t.kind==='nonmotor'){
        if(!t.virtual){
          if(t.gradeSeparated==='jiefang')bridgeNm.push(t)
          else realNm.push(t)
        }else virtNm.push(t)
      }else if(t.kind==='motor'){
        if(t.gradeSeparated==='jiefang')bridgeMotor.push(t)
        else otherMotor.push(t)
      }
    }
    const motor=bridgeMotor.length?[...bridgeMotor,...otherMotor]:otherMotor
    const nonmotor=bridgeNm.length
      ?[...bridgeNm,...realNm,...virtNm]
      :realNm.length?[...realNm,...virtNm]:virtNm.length?virtNm:(this.dutyConfig.dutyOnly?[]:motor)
    const result={nonmotor,motor}
    this.dutyTracksCache.set(key,result)
    this.lastDutyCx=cx;this.lastDutyCz=cz;this.lastDutyR=radius;this.lastDutyTracks=result
    return result
  }
  private stepDutySpawns(camera:Position,visible:((point:Position)=>boolean)|undefined,budget:number,warm=false):number{
    if(!this.dutyConfig.active||budget<=0||this.actors.length>=this.actorLimit)return budget
    let zones:readonly DutyZoneConfig[]
    if(this.dutyConfig.zones?.length){
      zones=this.dutyConfig.zones
    }else{
      const z=this.defaultDutyZone
      z.center=this.dutyConfig.center??DEFAULT_DUTY_CENTER
      z.radius=this.dutyConfig.radius??DEFAULT_DUTY_RADIUS
      z.weights=this.dutyConfig.weights
      z.desiredCars=this.dutyConfig.desiredCars
      z.desiredScooters=this.dutyConfig.desiredScooters
      if(this.defaultDutyZones.length!==1)this.defaultDutyZones=[z]
      zones=this.defaultDutyZones
    }
    const dutyOnly=Boolean(this.dutyConfig.dutyOnly)
    this.stepCamera=camera;this.stepVisible=visible;this.stepWarm=warm;this.stepDutyOnly=dutyOnly
    const dutyHidden=this.checkDutyHidden
    const hl=this.dutyConfig.hiddenLifecycle
    const defaultScooters=Math.min(10,Math.max(4,Math.floor(this.actorLimit*.1)))
    for(const zone of zones){
      if(budget<=0||this.actors.length>=this.actorLimit)break
      const {center,radius}=zone
      const corridorRadius=hl?Math.max(radius+160,420):radius
      if(Math.hypot(camera.x-center.x,camera.z-center.z)>corridorRadius+160)continue
      const {nonmotor,motor}=this.getDutyTracks(center.x,center.z,corridorRadius)
      const rSq=corridorRadius**2
      let existingScooters=0,existingCars=0
      for(const actor of this.actors){
        if(actor.leaving||actor.pendingRecycle)continue
        if((actor.x-center.x)**2+(actor.z-center.z)**2>rSq)continue
        if(actor.kind==='scooter')existingScooters++
        else if(actor.kind==='car')existingCars++
      }
      const ov=this.getStoryOverride()
      const desiredScooters=ov?.desiredScooters??zone.desiredScooters??this.dutyConfig.desiredScooters??defaultScooters
      const desiredCars=ov?.desiredCars??zone.desiredCars??this.dutyConfig.desiredCars??(dutyOnly?8:0)
      const spawnCenter=dutyOnly?{x:center.x,y:camera.y,z:center.z}:camera
      const searchR=hl?Math.max(corridorRadius+40,460):dutyOnly?Math.max(240,radius+20):200
      if(desiredCars>0&&existingCars<desiredCars&&motor.length&&budget>0&&this.actors.length<this.actorLimit){
        const carPool=this.collectCandidates(motor,spawnCenter,searchR)
        for(let attempt=0;attempt<28&&existingCars<desiredCars&&budget>0&&this.actors.length<this.actorLimit;attempt++){
          if(this.trySpawnFromPool(carPool,'car',camera,dutyHidden,undefined,true,undefined,true,visible)){
            existingCars++;budget--
          }
        }
      }
      if(existingScooters<desiredScooters&&nonmotor.length){
        const pool=this.collectCandidates(nonmotor,spawnCenter,searchR)
        for(let attempt=0;attempt<28&&existingScooters<desiredScooters&&budget>0&&this.actors.length<this.actorLimit;attempt++){
          if(this.trySpawnFromPool(pool,'scooter',camera,dutyHidden,undefined,true,zone.weights??this.dutyConfig.weights,true,visible)){
            existingScooters++;budget--
          }
        }
      }
    }
    return budget
  }
  step(dt:number,camera:Position,vehicle?:Blocker,visible?:(point:Position)=>boolean,profile?:(spawn:number,grid:number,motion:number)=>void){
    const currentRef=latestTrafficRef?.deref()
    if(!this.dutyConfig.dutyOnly){if(currentRef!==this)latestTrafficRef=new WeakRef(this)}
    else if(!currentRef)latestTrafficRef=new WeakRef(this)
    const start=profile?performance.now():0
    this.time+=dt
    if(this.cityFlowEnabled){
      if(this.cityHour!==this.cachedTideHour||this.cityWeather!==this.cachedTideWeather){
        this.cachedTideHour=this.cityHour
        this.cachedTideWeather=this.cityWeather
        this.cachedTide=sampleCityTide(this.cityHour,this.cityWeather,'commercial')
      }
      const tideNow=this.cachedTide
      const tau=this.time<this.clockJumpBoostUntil?2.2:10
      this.smoothedMotorTide=stepSmoothedValue(this.smoothedMotorTide,tideNow.motorFactor,dt,tau)
      this.smoothedPedTide=stepSmoothedValue(this.smoothedPedTide,tideNow.pedFactor,dt,tau)
      this.smoothedScooterShare=stepSmoothedValue(this.smoothedScooterShare,tideNow.scooterShare,dt,tau)
      this.smoothedPedSpeedFactor=stepSmoothedValue(this.smoothedPedSpeedFactor,tideNow.pedSpeedFactor,dt,tau)
    }
    this.syncCitedViolatorCooldown()
    if(this.dutyOfficer?.active){
      const op=this.dutyOfficer.pos
      if(this.hasPrevOfficerPos&&dt>0){
        const moved=Math.hypot(op.x-this.prevOfficerPos.x,op.z-this.prevOfficerPos.z)
        this.officerSpeed=moved>8?0:moved/dt
      }else{
        this.officerSpeed=0
      }
      this.prevOfficerPos.x=op.x;this.prevOfficerPos.y=op.y;this.prevOfficerPos.z=op.z
      this.hasPrevOfficerPos=true
    }else{
      this.hasPrevOfficerPos=false
      this.officerSpeed=0
    }
    if(!this.hasLastCamera||Math.hypot(camera.x-this.lastCamera.x,camera.z-this.lastCamera.z)>TELEPORT)this.warmUntil=this.time+WARMUP_S
    this.lastCamera.x=camera.x;this.lastCamera.y=camera.y;this.lastCamera.z=camera.z
    this.hasLastCamera=true
    const warm=this.time<this.warmUntil
    this.inStep=true
    this.walkGraphResolveBudget=warm?24:10
    try{
    const dutyOnly=Boolean(this.dutyConfig.active&&this.dutyConfig.dutyOnly)
    const hl=this.dutyConfig.hiddenLifecycle
    // IDOK-236: also never materialise a car on top of the camera/player (the frustum test says "not visible" there).
    this.stepCamera=camera;this.stepVisible=visible;this.stepWarm=warm;this.stepDutyOnly=dutyOnly
    const hiddenSpawn=this.checkHiddenSpawn
    let write=0
    if(dutyOnly){
      const zCenter=this.dutyConfig.zones?.[0]?.center??this.dutyConfig.center??DEFAULT_DUTY_CENTER
      const zRad=(this.dutyConfig.zones?.[0]?.radius??this.dutyConfig.radius??DEFAULT_DUTY_RADIUS)+(hl?280:90)
      const zRadSq=zRad*zRad,camRadSq=(hl?340:200)**2
      for(let i=0;i<this.actors.length;i++){
        const actor=this.actors[i]
        const outOfRange=(actor.x-zCenter.x)**2+(actor.z-zCenter.z)**2>zRadSq&&(actor.x-camera.x)**2+(actor.z-camera.z)**2>camRadSq
        if(hl){
          if(actor.pendingRecycle||outOfRange||actor.leaving){
            const gate=this.evalHiddenGate(actor,camera,visible,hl)
            if(gate.allowed){
              this.emitLifecycle('despawn',actor,camera,visible)
              continue
            }
            actor.pendingRecycle=true
            actor.leaving=false
            this.deferredDespawnCount++
          }
          this.actors[write++]=actor
        }else{
          if((!actor.leaving||actor.scale>0)&&!outOfRange)this.actors[write++]=actor
          else this.emitLifecycle('despawn',actor,camera,visible)
        }
      }
    }else{
      for(let i=0;i<this.actors.length;i++){
        const actor=this.actors[i]
        if((!actor.leaving||actor.scale>0)&&(actor.x-camera.x)**2+(actor.z-camera.z)**2<=200**2)this.actors[write++]=actor
        else this.emitLifecycle('despawn',actor,camera,visible)
      }
    }
    this.actors.length=write
    // Build spatial obstacle hash BEFORE spawning so both trySpawnFromPool and advanceActors share O(1) bin queries!
    for(let i=0;i<this.activeObstacleBins.length;i++){
      const bin=this.activeObstacleBins[i]
      bin.length=0
      this.obstaclePool.push(bin)
    }
    this.activeObstacleBins.length=0
    this.obstacles.clear()
    for(let i=0;i<this.actors.length;i++)this.insertObstacle(this.actors[i])
    this.watchVehicle(vehicle,dt)
    if(vehicle)this.insertObstacle(vehicle)

    // Populate active nearby buses once per step (zero heap allocations) so spawns & avoidance see all bus states.
    const allBuses=getActiveBusSolids()
    this.stepBuses.length=0
    for(let b=0;b<allBuses.length;b++){
      const bus=allBuses[b]
      if((bus.x-camera.x)**2+(bus.z-camera.z)**2<=240**2)this.stepBuses.push(bus)
    }
    let budget=hl?2:(warm?48:8)
    if(!dutyOnly){
      const urgentSpawn=!this.cityFlowEnabled||warm||this.time>=this.nextSpawnTopupAt
      const canSpawn=urgentSpawn&&budget>0&&this.actors.length<this.actorLimit
      const needSoftRetire=this.cityFlowEnabled&&this.time>=this.nextSoftRetireAt&&!warm
      if(canSpawn||needSoftRetire){
        if(!warm)this.nextSpawnTopupAt=this.time+0.6
        const counts=this.spawnCounts;counts.clear()
        let scooterCount=0,motorCount=0
        for(let i=0;i<this.actors.length;i++){
          const actor=this.actors[i]
          const key=(actor.spawnStreet??actor.track.street)+':'+actor.track.walk
          counts.set(key,(counts.get(key)??0)+1)
          if(actor.kind!=='person'){motorCount++;if(actor.kind==='scooter')scooterCount++}
        }
        const mobileCap=this.actorLimit===MOBILE_ACTORS||this.actorLimit===FLOW_MOBILE_ACTORS
        const siteMap=this.sites(camera)
        type StreetGroup=typeof siteMap extends Map<string,infer G>?G:never
        type StreetEntry={street:string,group:StreetGroup,motorDesired:number,pedDesired:number,priority:number}
        let orderedStreets:StreetEntry[]|undefined
        if(this.cityFlowEnabled){
          const quotaKey=`${this.cellKey}|${Math.floor(this.cityHour*12)}|${this.cityWeather}|${mobileCap?1:0}|${Math.round(this.smoothedMotorTide*50)}|${Math.round(this.smoothedPedTide*50)}`
          if(quotaKey===this.cachedStreetQuotaKey){
            orderedStreets=this.cachedOrderedStreets as StreetEntry[]
          }else{
            this.cachedStreetQuotaKey=quotaKey
            const cacheArr=this.cachedOrderedStreets as StreetEntry[]
            cacheArr.length=0
            this.cachedTargetByKey.clear()
            for(const [street,group] of siteMap){
              const midX=group.sampleCount?group.sumX/group.sampleCount:camera.x
              const midZ=group.sampleCount?group.sumZ/group.sampleCount:camera.z
              const q=computeStreetQuota({
                street,
                primaryCls:group.primaryCls??'secondary',
                motorLenM:group.motorLen,
                walkLenM:group.walkLen,
                midX,
                midZ,
                isWalkGraphOnly:Boolean(group.isWalkGraphOnly),
                mobile:mobileCap,
                rules:this.rules,
                hour:this.cityHour,
                weather:this.cityWeather,
                smoothedMotorTide:this.smoothedMotorTide,
                smoothedPedTide:this.smoothedPedTide,
              })
              cacheArr.push({street,group,motorDesired:q.motorTarget,pedDesired:q.pedTarget,priority:q.priority})
              this.cachedTargetByKey.set(street+':false',q.motorTarget)
              this.cachedTargetByKey.set(street+':true',q.pedTarget)
            }
            cacheArr.sort((a,b)=>b.priority-a.priority)
            orderedStreets=cacheArr
          }
        }
        if(canSpawn){
          const scooterShare=this.dutyConfig.active
            ?(this.dutyConfig.twoWheelShare??.52)
            :(this.cityFlowEnabled?this.smoothedScooterShare:.36)
          let sharedRealNmPool:ReturnType<Traffic['collectCandidates']>|undefined
          const pref:{attempt:number,otherMotor?:Actor}={attempt:0,otherMotor:undefined}
          const legacyMotorDesired=this.actorLimit===MOBILE_ACTORS?this.rules.carMin:Math.ceil((this.rules.carMin+this.rules.carMax)/2)
          const legacyPedDesired=this.actorLimit===MOBILE_ACTORS?this.rules.personMin:Math.ceil((this.rules.personMin+this.rules.personMax)/2)
          const spawnStreet=(street:string,group:StreetGroup,motorDesired:number,pedDesired:number)=>{
            for(let w=0;w<2;w++){
              if(budget<=0||this.actors.length>=this.actorLimit)return false
              const walk=w===1
              const key=street+':'+walk,existing=counts.get(key)??0
              const desired=walk?pedDesired:motorDesired
              if(existing>=desired)continue
              if(walk){
                if(!group.walk.length)continue
                const walkPool=this.collectCandidates(group.walk,camera,200,true)
                for(let count=existing,attempt=0;walkPool.candidates.length&&count<desired&&attempt<24&&budget>0&&this.actors.length<this.actorLimit;attempt++){
                  if(this.trySpawnFromPool(walkPool,'person',camera,hiddenSpawn)){count++;budget--}
                }
                continue
              }
              if(!group.motor.length)continue
              const motorPool=this.collectCandidates(group.motor,camera,200,true)
              if(!motorPool.candidates.length)continue
              let otherMotor:Actor|undefined
              for(let i=0;i<this.actors.length;i++){
                const a=this.actors[i]
                if(!a.track.walk&&!a.leaving&&a.track.street===street){otherMotor=a;break}
              }
              pref.otherMotor=otherMotor
              let virtualPool:ReturnType<Traffic['collectCandidates']>|undefined
              for(let count=existing,attempt=0;count<desired&&attempt<24&&budget>0&&this.actors.length<this.actorLimit;attempt++){
                pref.attempt=attempt
                const scooter=scooterCount<Math.round((1+motorCount)*scooterShare)
                if(!scooter){
                  if(this.trySpawnFromPool(motorPool,'car',camera,hiddenSpawn,undefined,false,undefined,false,visible,pref)){count++;budget--;motorCount++}
                  continue
                }
                if(sharedRealNmPool===undefined&&this.nearbyRealNonmotor.length){
                  const localNm:Track[]=[]
                  for(let i=0;i<this.nearbyRealNonmotor.length;i++){
                    const t=this.nearbyRealNonmotor[i]
                    if(pointToSegmentDistSq(camera.x,camera.z,t.start.x,t.start.z,t.end.x,t.end.z)<=180**2)localNm.push(t)
                  }
                  sharedRealNmPool=this.collectCandidates(localNm,camera)
                }
                if(sharedRealNmPool?.candidates.length&&this.trySpawnFromPool(sharedRealNmPool,'scooter',camera,hiddenSpawn,street,false,undefined,false,visible,pref)){count++;budget--;motorCount++;scooterCount++;continue}
                if(virtualPool===undefined)virtualPool=this.collectCandidates(group.virtualNonmotor,camera)
                if(virtualPool.candidates.length&&this.trySpawnFromPool(virtualPool,'scooter',camera,hiddenSpawn,street,false,undefined,false,visible,pref)){count++;budget--;motorCount++;scooterCount++;continue}
                if(!sharedRealNmPool?.candidates.length&&!virtualPool.candidates.length&&this.trySpawnFromPool(motorPool,'scooter',camera,hiddenSpawn,street,false,undefined,false,visible,pref)){count++;budget--;motorCount++;scooterCount++}
              }
            }
            return true
          }
          if(orderedStreets){
            for(let s=0;s<orderedStreets.length;s++){
              const entry=orderedStreets[s]
              if(!spawnStreet(entry.street,entry.group,entry.motorDesired,entry.pedDesired))break
            }
          }else{
            for(const [street,group] of siteMap){
              if(!spawnStreet(street,group,legacyMotorDesired,legacyPedDesired))break
            }
          }
        }
        if(needSoftRetire&&orderedStreets){
          this.nextSoftRetireAt=this.time+1.5
          const targetByKey=this.cachedTargetByKey
          let bestCandidate:Actor|undefined,bestDistSq=-1
          for(let i=0;i<this.actors.length;i++){
            const actor=this.actors[i]
            if(
              actor.leaving||actor.pendingRecycle||actor.haltedByDuty||
              actor.cited||actor.ticketReceived||actor.holdingReceipt||
              (actor.dutyState&&actor.dutyState!=='normal')||
              (actor.whistleSlowUntil!==undefined&&actor.whistleSlowUntil>this.time)||
              actor.lookAtOfficer||actor.knock||actor.overtake
            )continue
            const stKey=(actor.spawnStreet??actor.track.street)+':'+actor.track.walk
            const tgt=targetByKey.get(stKey)
            if(tgt===undefined)continue
            const cur=counts.get(stKey)??0
            if(cur<=tgt+1)continue
            const dSq=(actor.x-camera.x)**2+(actor.z-camera.z)**2
            const offScreenFar=Boolean(visible&&!visible(actor)&&dSq>40**2)
            const veryFar=dSq>VISIBLE_SPAWN_MIN**2
            if((offScreenFar||veryFar)&&dSq>bestDistSq){
              bestDistSq=dSq;bestCandidate=actor
            }
          }
          if(bestCandidate){
            bestCandidate.softRetiring=true
            bestCandidate.leaving=true
            this.softRetiredCount++
          }
        }
      }
    }
    if(this.dutyConfig.active)budget=this.stepDutySpawns(camera,visible,budget,warm)
    const spawned=profile?performance.now():0
    const hasQueues=this.queues.size>0
    const hasJunctions=this.junctions.size>0
    const liveActors=this.liveActors
    const occupiedJunctions=this.occupiedJunctions
    if(hasQueues)liveActors.clear()
    if(hasJunctions)occupiedJunctions.clear()
    for(let i=0;i<this.actors.length;i++){
      const actor=this.actors[i]
      if(hasQueues)liveActors.add(actor)
      if(hasJunctions&&actor.kind!=='person'&&!actor.wrongWay&&actor.dist<6&&this.junctions.has(actor.track.from)&&!occupiedJunctions.has(actor.track.from))occupiedJunctions.set(actor.track.from,actor)
    }
    if(hasQueues){
      for(const [node,queue] of this.queues){
        let qWrite=0
        for(let i=0;i<queue.length;i++){
          const actor=queue[i]
          if(liveActors.has(actor)&&!actor.leaving&&(actor.track.to===node||actor.track.from===node&&actor.dist<6))queue[qWrite++]=actor
        }
        queue.length=qWrite
        if(!qWrite)this.queues.delete(node)
      }
    }
    const gridded=profile?performance.now():0
    this.advanceActors(dt,camera,visible)
    profile?.(spawned-start,gridded-spawned,performance.now()-gridded)
    }finally{
      this.inStep=false
      this.stepVisible=undefined
    }
  }
  private isProtectedInView(pos:Position,camera:Position,visible?:(point:Position)=>boolean):boolean{
    if(this.dutyConfig.hiddenLifecycle)return false
    if(visible!==undefined){
      if(!visible(pos))return false
      return (pos.x-camera.x)**2+(pos.z-camera.z)**2<=130*130
    }
    if(!this.cityFlowEnabled)return false
    return (pos.x-camera.x)**2+(pos.z-camera.z)**2<=130*130
  }
  private isActorInJunction(actor:Actor):boolean{
    const t=actor.track
    if(t.isJunctionInternal)return true
    if(actor.junctionCommitted!==undefined)return true
    if(t.signalControlled&&actor.dist+actor.halfLength>t.stopLineDist+0.25)return true
    if(this.junctions.has(t.from)&&actor.dist<6)return true
    return false
  }
  private obbDepth(ax:number,az:number,ayaw:number,ahw:number,ahl:number,bx:number,bz:number,byaw:number,bhw:number,bhl:number):number{
    const dx=ax-bx,dz=az-bz
    const reach=ahw+ahl+bhw+bhl
    if(dx*dx+dz*dz>=reach*reach)return 0
    const ca=Math.cos(ayaw),sa=Math.sin(ayaw),cb=Math.cos(byaw),sb=Math.sin(byaw)
    let minD=Infinity
    let ux=ca,uz=-sa
    let d=ahw*Math.abs(ca*ux-sa*uz)+ahl*Math.abs(sa*ux+ca*uz)+bhw*Math.abs(cb*ux-sb*uz)+bhl*Math.abs(sb*ux+cb*uz)-Math.abs(dx*ux+dz*uz)
    if(d<=0)return 0;if(d<minD)minD=d
    ux=sa;uz=ca
    d=ahw*Math.abs(ca*ux-sa*uz)+ahl*Math.abs(sa*ux+ca*uz)+bhw*Math.abs(cb*ux-sb*uz)+bhl*Math.abs(sb*ux+cb*uz)-Math.abs(dx*ux+dz*uz)
    if(d<=0)return 0;if(d<minD)minD=d
    ux=cb;uz=-sb
    d=ahw*Math.abs(ca*ux-sa*uz)+ahl*Math.abs(sa*ux+ca*uz)+bhw*Math.abs(cb*ux-sb*uz)+bhl*Math.abs(sb*ux+cb*uz)-Math.abs(dx*ux+dz*uz)
    if(d<=0)return 0;if(d<minD)minD=d
    ux=sb;uz=cb
    d=ahw*Math.abs(ca*ux-sa*uz)+ahl*Math.abs(sa*ux+ca*uz)+bhw*Math.abs(cb*ux-sb*uz)+bhl*Math.abs(sb*ux+cb*uz)-Math.abs(dx*ux+dz*uz)
    if(d<=0)return 0;if(d<minD)minD=d
    return minD
  }
  private selectExitTrack(actor:Actor,track:Track):Track|undefined{
    const exits=this.exits.get(track.to)
    const choices=this.exitChoices;choices.length=0
    let bestTier=99
    if(exits&&exits.length){
      const street=track.street,isCar=actor.kind==='car',dutyOnly=Boolean(this.dutyConfig.dutyOnly)
      for(let i=0;i<exits.length;i++){
        const next=exits[i]
        if(next.walk||next.to===track.from||next.inQuietZone)continue
        let tier:number
        if(isCar){
          if(next.kind==='nonmotor')continue
          tier=!street||next.street===street?0:1
        }else{
          if(dutyOnly?next.kind!=='nonmotor':(next.kind!=='nonmotor'&&next.kind!=='motor'))continue
          const same=!street||next.street===street
          if(next.kind==='nonmotor'&&!next.virtual)tier=same?0:1
          else if(next.kind==='nonmotor')tier=same?2:3
          else tier=same?4:5
        }
        // Deprioritize cul-de-sac / boundary dead-end tracks whenever any connected exit exists
        const nextOuts=this.exits.get(next.to)
        let hasOnward=false
        if(nextOuts){
          for(let k=0;k<nextOuts.length;k++){
            if(!nextOuts[k].walk&&nextOuts[k].to!==next.from){hasOnward=true;break}
          }
        }
        if(!hasOnward)tier+=10
        if(tier>bestTier)continue
        if(!this.usable(next)||this.hasParkingHitInRange(next,-Infinity,12))continue
        if(tier<bestTier){bestTier=tier;choices.length=0}
        choices.push(next)
      }
    }
    if(!choices.length)return undefined
    const straight=this.exitStraight;straight.length=0
    for(let i=0;i<choices.length;i++){
      const next=choices[i]
      if(next.dx*track.dx+next.dz*track.dz>.88)straight.push(next)
    }
    if(straight.length&&this.random()<.85){
      let best=straight[0],bestDiff=Math.abs(best.offset-track.offset)
      for(let i=1;i<straight.length;i++){
        const cand=straight[i],diff=Math.abs(cand.offset-track.offset)
        if(diff<bestDiff){best=cand;bestDiff=diff}
      }
      return best
    }
    return choices[Math.floor(this.random()*choices.length)]
  }
  private computeStepYaw(chkTrack:Track,dirX:number,dirZ:number,reverse:boolean,adv:number,sw:number,crossing:boolean):number{
    if(sw&&adv>1e-4&&!crossing){
      const clampedSw=Math.max(-.6*adv,Math.min(.6*adv,sw))
      return Math.atan2(dirX*adv-chkTrack.dz*clampedSw,dirZ*adv+chkTrack.dx*clampedSw)
    }
    return reverse?Math.atan2(-chkTrack.dx,-chkTrack.dz):chkTrack.yaw
  }
  private stepPoseBlocked(actor:Actor,track:Track,dirX:number,dirZ:number,reverse:boolean,encroachLat:number,origSideways:number,testAdv:number,testSw:number,maxDepth=0.03):boolean{
    this.guardBlocker=undefined
    const cDist=actor.dist+(reverse?-testAdv:testAdv)
    let cTrack=track
    let pDist=cDist
    let crossing=false
    if(!reverse&&cDist>=track.length){
      if(actor.plannedExitFrom!==track.id){
        actor.plannedExit=this.selectExitTrack(actor,track)
        actor.plannedExitFrom=track.id
      }
      if(actor.plannedExit){cTrack=actor.plannedExit;pDist=cDist-track.length;crossing=true}
    }else if(!reverse&&cDist<0){
      pDist=0
    }else if(reverse&&cDist<=0){
      pDist=0;crossing=true
    }
    const off=cTrack.offset+actor.dodge+(testSw-origSideways)+encroachLat+(reverse?WRONG_WAY_LATERAL_OFFSET:0)
    let nx=cTrack.start.x+cTrack.dx*pDist-cTrack.dz*off
    let nz=cTrack.start.z+cTrack.dz*pDist+cTrack.dx*off
    let nyaw=this.computeStepYaw(cTrack,dirX,dirZ,reverse,Math.max(0,testAdv),testSw,crossing)
    // IDOK-731: test the pose the vehicle will really take on a rounded corner.
    const corner=this.cornerScratch
    if(!reverse&&this.cornerPoseFor(actor.kind,cTrack,pDist,off-cTrack.offset,cTrack===track?this.cornerPrev(actor,track):track,cTrack===track?this.cornerNext(actor,track):undefined,corner)){
      nyaw=corner.yaw+turnBy(cTrack.yaw,nyaw);nx=corner.x;nz=corner.z
    }
    const nc=Math.floor(nx/16),nr=Math.floor(nz/16)
    const ahw=actor.halfWidth??(actor.kind==='car'?0.77:0.3)
    const ahl=actor.halfLength??(actor.kind==='car'?1.8:0.85)
    for(let ec=nc-1;ec<=nc+1;ec++)for(let er=nr-1;er<=nr+1;er++){
      const bin=this.obstacles.get(ec*65536+er)
      if(!bin)continue
      for(let k=0;k<bin.length;k++){
        const o=bin[k]
        if(o===actor||!('kind' in o)||o.kind==='person'||o.leaving||o.knock||Math.abs(o.y-actor.y)>2.2)continue
        const ohw=o.halfWidth??(o.kind==='car'?0.77:0.3)
        const ohl=o.halfLength??(o.kind==='car'?1.8:0.85)
        const nextDepth=this.obbDepth(nx,nz,nyaw,ahw,ahl,o.x,o.z,o.yaw,ohw,ohl)
        if(nextDepth>maxDepth){
          const curDepth=this.obbDepth(actor.x,actor.z,actor.yaw,ahw,ahl,o.x,o.z,o.yaw,ohw,ohl)
          if(crossing||nextDepth>curDepth+1e-4){this.guardBlocker=o;return true}
        }
      }
    }
    for(let b=0;b<this.stepBuses.length;b++){
      const bus=this.stepBuses[b]
      if(Math.abs(bus.y-actor.y)>2.8)continue
      const nextDepth=this.obbDepth(nx,nz,nyaw,ahw,ahl,bus.x,bus.z,bus.yaw,bus.halfWidth,bus.halfLength)
      if(nextDepth>maxDepth){
        const curDepth=this.obbDepth(actor.x,actor.z,actor.yaw,ahw,ahl,bus.x,bus.z,bus.yaw,bus.halfWidth,bus.halfLength)
        if(crossing||nextDepth>curDepth+1e-4)return true
      }
    }
    return false
  }
  private inspectDownstreamCorridor(actor:Actor,dTrack:Track,baseRem:number,dt:number,advance:number):number{
    const ax=dTrack.start.x-dTrack.dz*dTrack.offset
    const az=dTrack.start.z+dTrack.dx*dTrack.offset
    const midLen=Math.min(dTrack.length,Math.max(8,34-baseRem))*0.5
    const px=ax+dTrack.dx*midLen,pz=az+dTrack.dz*midLen
    const pc=Math.floor(px/16),pr=Math.floor(pz/16)
    for(let ec=pc-1;ec<=pc+1;ec++)for(let er=pr-1;er<=pr+1;er++){
      const bin=this.obstacles.get(ec*65536+er)
      if(!bin)continue
      for(let i=0;i<bin.length;i++){
        const other=bin[i]
        if(other===actor||!('kind' in other)||other.kind==='person'||other.leaving||other.knock||other.track.to===actor.track.to||Math.abs(other.y-actor.y)>2.2)continue
        const oUx=other.wrongWay?-other.track.dx:other.track.dx
        const oUz=other.wrongWay?-other.track.dz:other.track.dz
        const alignD=oUx*dTrack.dx+oUz*dTrack.dz
        const rdx=other.x-ax,rdz=other.z-az
        const alongD=rdx*dTrack.dx+rdz*dTrack.dz
        if(alongD<-1.2||alongD>dTrack.length+2)continue
        const latD=Math.abs(rdz*dTrack.dx-rdx*dTrack.dz)
        const absCD=Math.abs(alignD),absSD=Math.sqrt(Math.max(0,1-absCD*absCD))
        const oHalfAlongD=other.halfLength*absCD+other.halfWidth*absSD
        const oHalfSideD=other.halfWidth*absCD+other.halfLength*absSD
        // Tight 5cm margin for opposite-direction traffic so 2.2m undivided streets never false-block, while still catching wrong-way scooters in our own lane!
        const latPadD=alignD<-0.5?0.05:0.32
        if(latD>actor.halfWidth+oHalfSideD+latPadD)continue
        const arcAhead=baseRem+Math.max(0,alongD)
        const chordAhead=Math.hypot(other.x-actor.x,other.z-actor.z)+0.35
        const totalAhead=Math.min(arcAhead,chordAhead)
        if(totalAhead<=36){
          const stopGap=actor.halfLength+oHalfAlongD+1.35
          const margin=Math.max(0,totalAhead-stopGap)
          const leadSpd=alignD>=0.3?Math.max(0,other.speed*alignD):0
          const lim=margin<=0.08?0:Math.min(margin,Math.sqrt(leadSpd*leadSpd+2*3.3*margin)*dt)
          if(lim<advance){
            advance=lim
            if(lim<1e-6)actor.waitingFor=other
          }
        }
      }
    }
    return advance
  }
  private findExitQueueBlocker(actor:Actor,planned:Track|undefined):Actor|undefined{
    if(!planned)return undefined
    let receiving=planned
    let internalFirst:Track|undefined
    if(planned.isJunctionInternal)internalFirst=planned
    for(let hop=0;hop<2&&receiving.isJunctionInternal;hop++){
      const outs=this.exits.get(receiving.to)
      if(!outs?.length)break
      let best:Track|undefined,bestDot=-2
      for(let i=0;i<outs.length;i++){
        const cand=outs[i]
        if(cand.walk||cand.to===receiving.from||cand.kind!==receiving.kind)continue
        const dot=cand.dx*receiving.dx+cand.dz*receiving.dz
        if(dot>bestDot){bestDot=dot;best=cand}
      }
      if(best&&bestDot>0.5)receiving=best;else break
    }
    const slotLen=actor.halfLength*2+2.6
    if(receiving.length<slotLen+1.5)return undefined

    // Count vehicles already in transit inside the junction heading into `receiving` (prevents multi-car spillback into box!)
    let inTransit=0
    if(internalFirst){
      const ic=Math.floor(internalFirst.start.x/16),ir=Math.floor(internalFirst.start.z/16)
      for(let ec=ic-1;ec<=ic+1;ec++)for(let er=ir-1;er<=ir+1;er++){
        const bin=this.obstacles.get(ec*65536+er)
        if(!bin)continue
        for(let i=0;i<bin.length;i++){
          const o=bin[i]
          if(o===actor||!('kind' in o)||o.kind==='person'||o.leaving)continue
          if(o.track===internalFirst)inTransit++
        }
      }
    }

    const neededRoom=(inTransit+1)*slotLen+0.5
    const checkDist=Math.min(receiving.length*0.5,neededRoom*0.5)
    const rx=receiving.start.x+receiving.dx*checkDist-receiving.dz*receiving.offset
    const rz=receiving.start.z+receiving.dz*checkDist+receiving.dx*receiving.offset
    const rc=Math.floor(rx/16),rr=Math.floor(rz/16)
    for(let ec=rc-1;ec<=rc+1;ec++)for(let er=rr-1;er<=rr+1;er++){
      const bin=this.obstacles.get(ec*65536+er)
      if(!bin)continue
      for(let i=0;i<bin.length;i++){
        const other=bin[i]
        if(other===actor||!('kind' in other)||other.kind==='person'||other.leaving||other.speed>0.35)continue
        const trulyHeld=
          other.waitingFor!==undefined||
          other.waitingForBus===true||
          (other.stoppedUntil!==undefined&&other.stoppedUntil>this.time)||
          (other.waitingSince!==undefined&&this.time-other.waitingSince>=0.4)
        if(!trulyHeld)continue
        if(other.track===receiving&&other.dist-other.halfLength<neededRoom){
          return other
        }
      }
    }
    return undefined
  }
  private advanceActors(dt:number,camera:Position,visible?:(point:Position)=>boolean){
    const decay=Math.exp(-dt*1.2)
    const hl=this.dutyConfig.hiddenLifecycle
    for(let i=0;i<this.actors.length;i++)this.advanceActor(this.actors[i],dt,decay,camera,visible)
    if(this.time>=this.checkWaitsAt){
      this.checkWaitsAt=this.time+1
      const visited=this.waitVisited;visited.clear()
      const chain=this.waitChain
      for(let i=0;i<this.actors.length;i++){
        const start=this.actors[i]
        if(!start.waitingFor||visited.has(start))continue
        chain.clear()
        let actor:Actor|undefined=start
        while(actor?.waitingFor&&!actor.leaving&&this.time-(actor.waitingSince??this.time)>=3.5){
          if(chain.has(actor)){
            if(hl){
              for(const member of chain){
                member.ghostPassUntil=this.time+4.0
                member.waitingFor=undefined
                member.waitingSince=undefined
              }
            }else{
              let inViewAny=false
              let bestInJunction:Actor|undefined
              let fallbackMember:Actor|undefined
              for(const member of chain){
                fallbackMember??=member
                if(this.isProtectedInView(member,camera,visible))inViewAny=true
                if(this.isActorInJunction(member)&&!bestInJunction)bestInJunction=member
              }
              if(inViewAny){
                const winner=bestInJunction??fallbackMember!
                winner.unstickPriorityUntil=this.time+3.5
                winner.waitingFor=undefined
                winner.waitingSince=undefined
                for(const member of chain){
                  if(member!==winner&&member.kind!=='person'){
                    member.unstickBackUntil=this.time+1.6
                    member.overtakeCheckAt=0
                  }
                }
              }else if(this.time-(actor.waitingSince??this.time)>=6){
                actor.leaving=true
              }
            }
            break
          }
          if(visited.has(actor))break
          visited.add(actor);chain.add(actor);actor=actor.waitingFor
        }
      }
      const starved=this.starvedActors;starved.length=0
      for(let i=0;i<this.actors.length;i++){
        const actor=this.actors[i]
        if(actor.kind==='person'||actor.leaving||actor.haltedByDuty||(actor.stoppedUntil!==undefined&&actor.stoppedUntil>this.time))continue
        const waitDur=this.time-(actor.waitingSince??this.time)
        if(actor.waitingFor&&actor.waitingFor.waitingSince===undefined&&!actor.waitingFor.leaving&&this.green(actor.track)&&waitDur>=18){
          starved.push(actor)
        }else if(!hl&&this.cityFlowEnabled&&waitDur>=10&&this.green(actor.track)&&!actor.waitingForBus){
          // Close-contact or multi-branch stall on green: trigger physical unstick before 45s G4 threshold
          actor.overtakeCheckAt=0
          if(this.isActorInJunction(actor)||waitDur>=22){
            actor.unstickPriorityUntil=this.time+4.0
          }else{
            actor.unstickBackUntil=this.time+1.8
          }
          // Try switching to an open adjacent same-direction lane if standing > 16s on green
          if(waitDur>=16){
            const adj=this.adjacent(actor.track).find(lane=>!this.actors.some(o=>o!==actor&&o.track===lane&&Math.abs(o.dist-actor.dist)<8))
            if(adj){
              actor.dodge+=actor.track.offset-adj.offset
              actor.track=adj
              actor.plannedExit=undefined;actor.plannedExitFrom=undefined
            }
          }
        }
      }
      for(let i=0;i<starved.length;i++){
        const actor=starved[i]
        if(hl){actor.ghostPassUntil=this.time+4.0;actor.waitingFor=undefined;actor.waitingSince=undefined}
        else if(this.isProtectedInView(actor,camera,visible)){
          actor.overtakeCheckAt=0
          if(this.isActorInJunction(actor))actor.unstickPriorityUntil=this.time+3.5
          else actor.unstickBackUntil=this.time+1.5
          actor.waitingSince=this.time-12
        }
        else actor.leaving=true
      }
      starved.length=0
    }
    let write=0
    if(hl){
      for(let i=0;i<this.actors.length;i++){
        const actor=this.actors[i]
        if(!Number.isFinite(actor.y))continue
        if(actor.pendingRecycle){
          const gate=this.evalHiddenGate(actor,camera,visible,hl)
          if(gate.allowed){
            this.emitLifecycle('despawn',actor,camera,visible)
            continue
          }
          this.deferredDespawnCount++
        }
        this.actors[write++]=actor
      }
    }else{
      for(let i=0;i<this.actors.length;i++){
        const actor=this.actors[i]
        if(Number.isFinite(actor.y))this.actors[write++]=actor
      }
    }
    this.actors.length=write
  }
  private advanceActor(actor:Actor,dt:number,decay:number,camera:Position,visible?:(point:Position)=>boolean){
      const obstacles=this.obstacles
      const hl=this.dutyConfig.hiddenLifecycle
      let {track}=actor;const person=actor.kind==='person'
      const previousBlocker=actor.waitingFor
      actor.waitingFor=undefined
      actor.waitingForBus=false
      if(person)actor.waitingForSignal=false
      let waitingSignalYaw:number|undefined
      if(actor.pendingRecycle){
        if(!hl&&!this.isProtectedInView(actor,camera,visible)){
          actor.leaving=true
          actor.pendingRecycle=false
          actor.scale=Math.max(0,actor.scale-dt/.4)
          return
        }
        const spd=Math.max(4.5,actor.recycleSpeed??6)
        const hx=actor.recycleHeadingX??(actor.wrongWay?-track.dx:track.dx)
        const hz=actor.recycleHeadingZ??(actor.wrongWay?-track.dz:track.dz)
        actor.x+=hx*spd*dt
        actor.z+=hz*spd*dt
        actor.speed=spd
        actor.scale=1
        return
      }
      if(actor.leaving){
        if(actor.softRetiring&&visible?.(actor)&&(actor.x-camera.x)**2+(actor.z-camera.z)**2<VISIBLE_SPAWN_MIN**2){
          actor.leaving=false
          actor.softRetiring=false
        }else{
          actor.scale=Math.max(0,actor.scale-dt/.4);return
        }
      }
      // Thrown by the player's car: simulation drives `stepKnock` directly so off-screen / headless knocked riders always recover <= 10s.
      if(actor.knock){
        actor.speed=0
        const over=stepKnock(actor.knock,dt,this.sampleGround&&((x,z,y)=>this.sampleGround!(x,z,y,false)),()=>this.rejoin(actor))
        const {bike}=actor.knock
        if(actor.knock.phase!=='up'){actor.x=bike.x;actor.z=bike.z;actor.y=bike.ground}
        if(over){actor.knock=undefined;actor.holdUntil=0}
        return
      }
      // `position` drops the encroachment of whoever is pulled over: move it into `dodge`, so that nobody jumps aside.
      const pulledAside=actor.dutyState==='pulling_over'||actor.dutyState==='pulled_over'
      if(!person&&pulledAside!==Boolean(actor.encroachInDodge)){
        actor.dodge+=(pulledAside?1:-1)*(actor.encroachOffset??0)
        actor.encroachInDodge=pulledAside
      }
      if(person&&this.isPedestrianExcluded(actor.x,actor.z,actor)){actor.leaving=true;actor.scale=Math.max(0,actor.scale-dt/.4);return}
      if(person&&track.surfaceState==='pending'&&this.surfaceAt){
        if(!this.resolveWalkSurface(track)){actor.leaving=true;return}
      }
      let pendingParkStopDist=Infinity
      if(!person&&this.hasParkingHitInRange(track,actor.dist-2,actor.dist+30)){
        const options=this.adjacent(track)
        let next:Track|undefined
        for(let oi=0;oi<options.length;oi++){
          const lane=options[oi]
          const candOff=lane.offset
          const tx=lane.start.x+lane.dx*actor.dist-lane.dz*candOff
          const tz=lane.start.z+lane.dz*actor.dist+lane.dx*candOff
          const lc=Math.floor(tx/16),lr=Math.floor(tz/16)
          let laneFree=true
          chkAdj:for(let ec=lc-1;ec<=lc+1;ec++)for(let er=lr-1;er<=lr+1;er++){
            const bin=this.obstacles.get(ec*65536+er)
            if(!bin)continue
            for(let k=0;k<bin.length;k++){
              const other=bin[k]
              if(other===actor||!('kind' in other)||other.kind==='person'||other.leaving)continue
              if(other.track===lane&&Math.abs(other.dist-actor.dist)<10){laneFree=false;break chkAdj}
              if(Math.abs(other.y-actor.y)<=2.2&&this.obbDepth(tx,tz,lane.yaw,actor.halfWidth+0.1,actor.halfLength+0.5,other.x,other.z,other.yaw,other.halfWidth,other.halfLength)>0){laneFree=false;break chkAdj}
            }
          }
          if(laneFree){next=lane;break}
        }
        if(next){actor.dodge+=track.offset-next.offset;actor.track=track=next}
        else if(!options.length&&!this.isProtectedInView(actor,camera,visible)&&!visible?.(actor)&&!this.dutyConfig.hiddenLifecycle){actor.leaving=true;return}
        else{
          const hits=this.parkingHits(track,false)
          for(let h=0;h<hits.length;h++){
            if(hits[h].dist>=actor.dist-1){pendingParkStopDist=hits[h].dist;break}
          }
        }
      }
      actor.scale=Math.min(1,actor.scale+dt/.4)
      if(track.yaw===undefined)track.yaw=Math.atan2(track.dx,track.dz)
      const aHalfWid=actor.halfWidth??(actor.kind==='car'?0.77:0.3)
      const aHalfLen=actor.halfLength??(actor.kind==='car'?1.8:0.85)
      actor.halfWidth=aHalfWid;actor.halfLength=aHalfLen
      ensureActorId(actor)
      // Update ticket-receive right-arm reach animation progress
      if(actor.ticketReceiveAnimUntil!==undefined){
        const dur=actor.ticketReceiveAnimDuration??1.15
        const startAt=actor.ticketReceiveAnimUntil-dur
        if(this.time<actor.ticketReceiveAnimUntil){
          actor.ticketReceiveAnimActive=true
          actor.ticketReceiveAnimElapsed=Math.max(0,this.time-startAt)
        }else{
          actor.ticketReceiveAnimActive=false
          actor.ticketReceiveAnimElapsed=dur
          actor.ticketReceiveAnimUntil=undefined
        }
      }
      // Flag/whistle smooth pull-over state machine: blinker on -> decelerate -> steer to ±15.2m outer curb -> full stop
      if(actor.dutyState==='pulling_over'){
        actor.blinker='right'
        actor.brakingForOfficer=true
        const targetDodge=actor.pullOverTargetDodge??1.1
        const diff=targetDodge-actor.dodge
        const maxLateralStep=2.8*dt
        actor.dodge+=Math.abs(diff)<=maxLateralStep?diff:Math.sign(diff)*maxLateralStep
        const nextSpeed=Math.max(0,actor.speed-4.8*dt)
        const stepDist=nextSpeed*dt
        const rev=Boolean(actor.wrongWay)
        if(rev)actor.dist=Math.max(0,actor.dist-stepDist)
        else actor.dist=Math.min(track.length,actor.dist+stepDist)
        actor.speed=nextSpeed
        this.position(actor)
        if(actor.speed<=0.08&&Math.abs(targetDodge-actor.dodge)<=0.06){
          actor.dodge=targetDodge
          actor.speed=0
          this.position(actor)
          actor.dutyState='pulled_over'
          actor.haltedByDuty=true
          actor.brakingForOfficer=false
          actor.lookAtOfficer=true
          this.stopActor(actor,actor.pullOverStopDurationSec??45)
          if(!actor.pullOverNotified){
            actor.pullOverNotified=true
            const localZ=actor.pullOverTargetLocalZ??null
            this.onViolatorPulledOver?.({
              actor,
              actorId:ensureActorId(actor),
              pos:{x:actor.x,y:actor.y,z:actor.z},
              localZ,
              side:localZ===null?'unknown':localZ<0?'north':'south',
              time:this.time,
            })
          }
        }
        return
      }
      if((actor.holdUntil&&actor.holdUntil>performance.now())||(actor.stoppedUntil!==undefined&&actor.stoppedUntil>this.time)){
        actor.speed=0
        if(actor.dutyState==='pulled_over'||actor.dutyState==='halted')actor.lookAtOfficer=true
        return
      }
      if(actor.stoppedUntil!==undefined&&actor.stoppedUntil<=this.time){
        actor.stoppedUntil=undefined
        if(actor.pedDwellTurn){
          actor.pedDwellTurn=false
          actor.arrived=false
          const rev=track.pairTrack
          if(rev&&this.usable(rev)&&!segmentHitsShizijieNoPedZone(rev.start.x,rev.start.z,rev.end.x,rev.end.z)){
            actor.track=track=rev
            actor.dist=0
            actor.dodge=-actor.dodge
            this.transitions++
          }
        }
        if(actor.haltedByDuty){
          actor.haltedByDuty=false
          actor.blinker='none'
          actor.lookAtOfficer=false
          actor.pullOverTargetDodge=undefined
          actor.dutyState='normal'
        }
      }
      // Distant off-frustum pedestrian simulation decimation (5 Hz full obstacle/ground solve) keeps 168-actor step P95 < 1ms.
      if(
        this.cityFlowEnabled&&person&&!actor.down&&!actor.arrived&&!actor.backing&&!actor.waitingAtGate&&!actor.waitingForSignal&&
        !track.painted&&!track.nextLink?.painted&&visible&&!visible(actor)&&
        (actor.x-camera.x)**2+(actor.z-camera.z)**2>85**2
      ){
        const phase=((actor.farSkipPhase??0)+1)&3
        actor.farSkipPhase=phase
        if(phase!==0){
          const spd=actor.speed>0.2?actor.speed:((actor.pace??1.3)*this.smoothedPedSpeedFactor)
          const nextDist=actor.dist+spd*dt
          if(nextDist<track.length-0.6){
            actor.dist=nextDist
            actor.speed=spd
            actor.x=track.start.x+track.dx*nextDist-track.dz*(track.offset+actor.dodge)
            actor.z=track.start.z+track.dz*nextDist+track.dx*(track.offset+actor.dodge)
            return
          }
        }
      }
      const reverse=Boolean(actor.wrongWay)
      let dirX=reverse?-track.dx:track.dx,dirZ=reverse?-track.dz:track.dz
      let maxSpeed=(person?((actor.pace??=(actor.encroachmentKind==='pedestrian_jaywalk'?1.28:1.1)+.6*this.random())*(this.cityFlowEnabled?this.smoothedPedSpeedFactor:1)):Math.min(track.speedKmh/3.6,actor.kind==='car'?12:7))
      if(person&&track.painted&&track.pedSignal&&this.pedestrianPhase(track)!=='green')maxSpeed=Math.max(maxSpeed,1.65)
      let accelRate=track.isJunctionInternal?3.2:(this.cityFlowEnabled&&!person?2.5:2)
      actor.brakingForOfficer=false
      actor.honkingForOfficer=false
      const officerCtx=this.dutyOfficer?.active?this.dutyOfficer:undefined
      const officer=officerCtx?.pos
      const officerZone:DutyCrossSectionZone|undefined=officer
        ?(officerCtx?.zone??this.dutyConfig.classifyOfficerZone?.(officer))
        :undefined
      const officerInSafeZone=officerZone==='sidewalk'||officerZone==='nonmotor'||officerZone==='off_bridge'
      const officerRunning=officerCtx?.running===true||(officerCtx?.running===undefined&&this.officerSpeed>=3.4)
      const officerWalkingCalmly=officerCtx?.running===false||(officerCtx?.running===undefined&&this.officerSpeed>=0.25&&this.officerSpeed<3.4)
      // Violator evasion: when spotting auxiliary police within 8..15m, accelerate to flee or change lane.
      if(!person&&officer&&actor.kind==='scooter'&&!actor.cited&&!actor.haltedByDuty&&actorHasAnyViolation(actor)){
        const odx=officer.x-actor.x,odz=officer.z-actor.z,ody=Math.abs(officer.y-actor.y)
        const odist=Math.hypot(odx,odz)
        const oahead=odx*dirX+odz*dirZ
        const inSpottingBand=ody<=3&&odist>=4&&odist<=15&&(odist>=8||oahead>-1.5)
        if(inSpottingBand&&actor.dutyState!=='fleeing'&&actor.dutyState!=='evading'){
          actor.fleeUntil=this.time+6
          const options=this.adjacent(track).filter(lane=>!this.actors.some(other=>other!==actor&&other.track===lane&&Math.abs(other.dist-actor.dist)<8))
          let switched=false
          if(options.length){
            let bestLane:Track|undefined,bestDistSq=-1
            for(const lane of options){
              const lx=lane.start.x+lane.dx*actor.dist-lane.dz*lane.offset
              const lz=lane.start.z+lane.dz*actor.dist+lane.dx*lane.offset
              const dSq=(lx-officer.x)**2+(lz-officer.z)**2
              if(dSq>bestDistSq){bestDistSq=dSq;bestLane=lane}
            }
            if(bestLane){
              actor.dodge+=track.offset-bestLane.offset
              actor.track=track=bestLane
              dirX=reverse?-track.dx:track.dx;dirZ=reverse?-track.dz:track.dz
              actor.dutyState='evading'
              switched=true
            }
          }
          if(!switched){
            actor.dutyState='fleeing'
          }
        }
      }
      // Keep flee expiration outside the officer guard so cited/halted/off-duty scooters never stay stuck fleeing.
      if(actor.fleeUntil!==undefined){
        if(!person&&officer&&!actor.cited&&!actor.haltedByDuty&&this.time<actor.fleeUntil){
          maxSpeed*=1.55
          accelRate=5.5
        }else{
          actor.fleeUntil=undefined
          if(actor.dutyState==='fleeing'||actor.dutyState==='evading')actor.dutyState='normal'
        }
      }
      const escaping=actor.dutyState==='fleeing'||actor.dutyState==='evading'
      if(!escaping)actor.fleeSide=undefined
      // Post-ticket slow departure for 3 seconds before resuming normal speed
      if(actor.postTicketSlowUntil!==undefined){
        if(this.time<actor.postTicketSlowUntil){
          maxSpeed=Math.min(maxSpeed,POST_TICKET_SLOW_MAX_SPEED_MS)
          accelRate=1.6
          actor.dutyState='leaving_with_ticket'
        }else{
          actor.postTicketSlowUntil=undefined
          if(actor.dutyState==='leaving_with_ticket')actor.dutyState='normal'
        }
      }
      // Whistle warning slowdown for non-fleeing violators
      if(actor.whistleSlowUntil!==undefined){
        if(this.time<actor.whistleSlowUntil){
          maxSpeed*=0.55
          actor.brakingForOfficer=true
        }else{
          actor.whistleSlowUntil=undefined
        }
      }
      // Duty-mode honk-first -> decelerate -> gentle-hit logic (and anti-clip yield for fleeing scooters).
      // IDOK-731: brake ahead of a corner and hold its speed through it, so turns are taken, not pivoted.
      if(!person&&!reverse)maxSpeed=Math.min(maxSpeed,this.cornerSpeedCap(actor,track))
      let desiredSpeed=Math.min(maxSpeed,actor.speed+dt*accelRate)
      if(!person&&officer&&actor.kind==='scooter'&&escaping){
        const odx=officer.x-actor.x,odz=officer.z-actor.z,ody=Math.abs(officer.y-actor.y)
        const oahead=odx*dirX+odz*dirZ,olateral=Math.abs(odx*dirZ-odz*dirX)
        // Swerve away from the officer, in the lane frame so that wrong-way riders do too. The side is kept:
        // picking it anew each tick made riders hop from side to side, standing ones most of all.
        const laneSide=odz*track.dx-odx*track.dz
        if(actor.fleeSide===undefined||laneSide*actor.fleeSide>.6)actor.fleeSide=laneSide>0?-1:1
        const inWay=ody<=2.5&&oahead>0&&oahead<7.5&&olateral<actor.halfWidth+0.85
        if(inWay||actor.dutyState==='fleeing'){
          const bound=track.gradeSeparated==='jiefang'?.6:.85
          const step=Math.min(2.2,.25+.5*actor.speed)*dt
          const gap=actor.fleeSide*bound-actor.dodge
          actor.dodge+=Math.max(-step,Math.min(step,gap))
        }
        if(inWay){
          if(oahead<4.2&&olateral<actor.halfWidth+0.62){
            const yieldCap=oahead<=1.8?0:maxSpeed*Math.max(0,(oahead-1.8)/2.4)
            actor.brakingForOfficer=true
            desiredSpeed=actor.speed>yieldCap?Math.max(yieldCap,actor.speed-9.5*dt):Math.min(yieldCap,desiredSpeed)
          }
        }
      }
      let officerHold=false
      if(!person&&officer&&!escaping){
        const odx=officer.x-actor.x,odz=officer.z-actor.z,ody=Math.abs(officer.y-actor.y)
        const oahead=odx*dirX+odz*dirZ,olateral=Math.abs(odx*dirZ-odz*dirX)
        const inCarLane=actor.kind==='car'&&!officerInSafeZone&&ody<=2.5&&oahead>-1&&oahead<=HORN_WARN_DIST_M&&olateral<actor.halfWidth+1.1
        if(inCarLane){
          // Stage 1: Honk warning before braking hard
          if(oahead>0&&oahead<=HORN_WARN_DIST_M){
            actor.honkingForOfficer=true
            if(actor.officerWarningSince===undefined)actor.officerWarningSince=this.time
            if(actor.lastHornAt===undefined||this.time-actor.lastHornAt>=1.5){
              actor.lastHornAt=this.time
              actor.hornCount=(actor.hornCount??0)+1
              this.onPlayerHorn?.({actor,dist:oahead,speed:actor.speed,time:this.time})
            }
          }
          // Stage 2: Decelerate aggressively after horn; full-stop for calm walking, cap <= 25 km/h if ignoring horn / running
          if(oahead>0&&oahead<=BRAKE_START_DIST_M){
            actor.brakingForOfficer=true
            const warnElapsed=actor.officerWarningSince!==undefined?this.time-actor.officerWarningSince:0
            const ignoringHorn=warnElapsed>=HORN_IGNORE_GRACE_S||oahead<=5.5
            const vulnerable=officerRunning||(!officerWalkingCalmly&&ignoringHorn)
            let cautionCap:number
            let brakeRate:number
            if(!vulnerable){
              cautionCap=oahead<=3.6?0:Math.min(MAX_PLAYER_HIT_SPEED_MS,(oahead-3.5)*0.8)
              brakeRate=9.0
            }else{
              const hitCap=Math.min(maxSpeed,MAX_PLAYER_HIT_SPEED_MS)
              const t=Math.min(1,Math.max(0,(oahead-4)/(BRAKE_START_DIST_M-4)))
              cautionCap=Math.min(hitCap,4.6+(hitCap-4.6)*t)
              brakeRate=oahead<=6?14.0:8.0
            }
            desiredSpeed=actor.speed>cautionCap
              ?Math.max(cautionCap,actor.speed-brakeRate*dt)
              :Math.min(cautionCap,actor.speed+dt*accelRate)
          }
        }else{
          if(oahead<=-2||olateral>actor.halfWidth+1.8)actor.officerWarningSince=undefined
          if(ody<=2.5&&oahead>-1&&oahead<26&&olateral<6.5){
            let cautionCap=maxSpeed
            // Whoever stands for the officer moves off only once the way is clearly open again.
            const held=actor.officerHold===true
            if(actor.kind==='scooter'&&olateral<actor.halfWidth+(held?1.3:1.0)&&oahead>0&&oahead<10){
              officerHold=held||oahead<=2.4
              if(held&&oahead>2.9)officerHold=false
              cautionCap=officerHold?0:maxSpeed*Math.max(0,(oahead-2.2)/8)
            }else if(olateral<actor.halfWidth+1.1&&oahead>0&&oahead<14){
              cautionCap=maxSpeed*Math.max(0,(oahead-2.5)/14)
            }else{
              const t=Math.min(1,Math.max(0,(oahead-2)/24))
              cautionCap=maxSpeed*(.42+.58*t)
            }
            if(cautionCap<maxSpeed){
              actor.brakingForOfficer=true
              const brakeRate=actor.kind==='car'?5.5:7.5
              desiredSpeed=actor.speed>cautionCap
                ?Math.max(cautionCap,actor.speed-brakeRate*dt)
                :Math.min(cautionCap,actor.speed+dt*accelRate)
            }
          }
        }
      }
      actor.officerHold=officerHold
      const around=!person&&!this.dutyConfig.dutyOnly&&!this.dutyConfig.constrainActorPosition&&(actor.dutyState===undefined||actor.dutyState==='normal')
      let frame:Frame|undefined
      if(around){
        const sf=this.stepFrame
        sf.x=actor.x;sf.z=actor.z;sf.dx=track.dx;sf.dz=track.dz;sf.reverse=reverse
        frame=sf
      }
      const passing=frame&&this.steerAround(actor,frame)
      if(passing&&passing.along-passing.halfAlong-actor.halfLength<14){
        const slow=actor.kind==='car'?3.6:3.2
        desiredSpeed=actor.speed>slow?Math.max(slow,actor.speed-4.1*dt):Math.min(slow,desiredSpeed)
      }
      let advance=desiredSpeed*dt
      if(actor.down>0){actor.down-=dt;actor.waitingFor=previousBlocker;return}
      if(actor.arrived){if(!visible?.(actor))actor.leaving=true;return}
      let keepRight=false,passLeft=false
      const narrow=person&&track.corridor&&(track.corridor.profile[1].length||engaged(actor,this.actors))?passage(actor,this.actors):undefined
      if(person)actor.waitingAtGate=Boolean(narrow&&narrow.limit<=.01)
      if(narrow)advance=Math.min(advance,narrow.limit)
      if(person)actor.backing=Boolean(narrow?.back&&narrow.back>1e-6)
      const squeeze=narrow?.squeeze??0
      if(person)actor.squeeze=squeeze
      if(squeeze)advance=Math.min(advance,.5*dt)
      const room=narrow&&track.corridor?clearance(track.corridor,actor.dist+advance,squeeze,narrow.atBay):undefined
      const safeMinDodge=person?Math.max(track.dodgeMin??-WALK_OFFSET,room?.[0]??-Infinity):-WALK_OFFSET
      const safeMaxDodge=person?Math.min(squeeze?2*WALK_OFFSET:track.dodgeMax??WALK_OFFSET,room?.[1]??Infinity):WALK_OFFSET
      let minDodge=safeMinDodge,maxDodge=safeMaxDodge
      const previousX=actor.x,previousZ=actor.z
      const prevBinKey=Math.floor(previousX/16)*65536+Math.floor(previousZ/16)
      const vehEncroachLat=!person&&actor.dutyState!=='pulled_over'?(actor.encroachOffset??0):0
      let sideways=0
      if(passing&&actor.overtake){
        const shift=passing.side+actor.overtake.side*(passing.halfSide+actor.halfWidth+SIDE_ROOM)
        const step=Math.min(1.9,.35+.5*actor.speed)*dt
        const rawSide=Math.max(-step,Math.min(step,shift))
        const candDodge=actor.dodge+rawSide
        const candOff=track.offset+candDodge+vehEncroachLat+(reverse?WRONG_WAY_LATERAL_OFFSET:0)
        const tx=track.start.x+track.dx*actor.dist-track.dz*candOff
        const tz=track.start.z+track.dz*actor.dist+track.dx*candOff
        let clearOvt=true
        const tc=Math.floor(tx/16),tr=Math.floor(tz/16)
        chkOvt:for(let ec=tc-1;ec<=tc+1;ec++)for(let er=tr-1;er<=tr+1;er++){
          const bin=this.obstacles.get(ec*65536+er)
          if(!bin)continue
          for(let k=0;k<bin.length;k++){
            const o=bin[k]
            if(o===actor||!('kind' in o)||o.kind==='person'||o.leaving||o.knock)continue
            if(this.obbDepth(tx,tz,actor.yaw,actor.halfWidth+0.06,actor.halfLength+0.15,o.x,o.z,o.yaw,o.halfWidth,o.halfLength)>0){
              clearOvt=false;break chkOvt
            }
          }
        }
        if(clearOvt){
          for(let b=0;b<this.stepBuses.length;b++){
            const bus=this.stepBuses[b]
            if(actor.overtake.blocker===bus||Math.abs(bus.y-actor.y)>2.8)continue
            if(this.obbDepth(tx,tz,actor.yaw,actor.halfWidth+0.06,actor.halfLength+0.15,bus.x,bus.z,bus.yaw,bus.halfWidth,bus.halfLength)>0){clearOvt=false;break}
          }
        }
        if(clearOvt){
          sideways=rawSide
          actor.dodge=candDodge
        }
        // Not clear of it yet: creep/brake smoothly up to it, never into it.
        if(Math.abs(shift)>SIDE_ROOM-.1){
          const ovtGap=Math.max(0,passing.along-passing.halfAlong-actor.halfLength-.6)
          const ovtLim=ovtGap<=0.08?0:Math.min(ovtGap,Math.sqrt(2*3.4*ovtGap)*dt)
          advance=Math.min(advance,ovtLim)
        }
      }else if(!person&&actor.dutyState!=='fleeing'&&actor.dutyState!=='halted'&&actor.dutyState!=='pulled_over'){
        if(!this.cityFlowEnabled&&this.dutyConfig.active&&actor.kind==='scooter'){
          if(actor.speed>.05)actor.dodge*=decay
        }else if(actor.speed>.25&&Math.abs(actor.dodge)>1e-3){
          const candDodge=actor.dodge*decay
          const candOff=track.offset+candDodge+vehEncroachLat+(reverse?WRONG_WAY_LATERAL_OFFSET:0)
          const tx=track.start.x+track.dx*actor.dist-track.dz*candOff
          const tz=track.start.z+track.dz*actor.dist+track.dx*candOff
          let clearDecay=true
          const tc=Math.floor(tx/16),tr=Math.floor(tz/16)
          chkDec:for(let ec=tc-1;ec<=tc+1;ec++)for(let er=tr-1;er<=tr+1;er++){
            const bin=this.obstacles.get(ec*65536+er)
            if(!bin)continue
            for(let k=0;k<bin.length;k++){
              const o=bin[k]
              if(o===actor||!('kind' in o)||o.kind==='person'||o.leaving||o.knock)continue
              if(this.obbDepth(tx,tz,actor.yaw,actor.halfWidth+0.04,actor.halfLength,o.x,o.z,o.yaw,o.halfWidth,o.halfLength)>0){
                clearDecay=false;break chkDec
              }
            }
          }
          if(clearDecay){
            for(let b=0;b<this.stepBuses.length;b++){
              const bus=this.stepBuses[b]
              if(Math.abs(bus.y-actor.y)>2.8)continue
              if(this.obbDepth(tx,tz,actor.yaw,actor.halfWidth+0.05,actor.halfLength,bus.x,bus.z,bus.yaw,bus.halfWidth,bus.halfLength)>0){clearDecay=false;break}
            }
          }
          if(clearDecay)actor.dodge=candDodge
        }
      }
      // Pre-select exit lane 32m before junction & maintain committed junction state
      if(!person&&!reverse){
        if(actor.junctionCommitted!==undefined){
          const curGrp=track.junctionGroup??track.to
          if(!track.isJunctionInternal&&(!track.signalControlled||curGrp!==actor.junctionCommitted)){
            actor.junctionCommitted=undefined
          }
        }
        if(actor.plannedExitFrom!==track.id&&track.length-actor.dist<=32){
          actor.plannedExit=this.selectExitTrack(actor,track)
          actor.plannedExitFrom=track.id
        }
      }
      const actorInJunction=!person&&this.isActorInJunction(actor)
      const actorTurning=!person&&Boolean(actor.plannedExit&&actor.plannedExit.dx*track.dx+actor.plannedExit.dz*track.dz<0.88&&track.length-actor.dist<18)
      const protectedView=!person&&this.isProtectedInView(actor,camera,visible)
      const priorityClearing=!person&&actor.unstickPriorityUntil!==undefined&&this.time<actor.unstickPriorityUntil
      if(actor.unstickPriorityUntil!==undefined&&this.time>=actor.unstickPriorityUntil)actor.unstickPriorityUntil=undefined
      if(actor.unstickBackUntil!==undefined&&this.time>=actor.unstickBackUntil)actor.unstickBackUntil=undefined

      let headOnDodgeDir:0|1|-1=0
      const previousPass=actor.headOnPass
      actor.headOnPass=undefined
      let minX:number,maxX:number,minZ:number,maxZ:number
      if(person){
        minX=actor.x-4.2;maxX=actor.x+4.2;minZ=actor.z-4.2;maxZ=actor.z+4.2
      }else{
        const lookAhead=actor.kind==='car'?36:20
        const endX=actor.x+dirX*lookAhead,endZ=actor.z+dirZ*lookAhead
        minX=(actor.x<endX?actor.x:endX)-5.5;maxX=(actor.x>endX?actor.x:endX)+5.5
        minZ=(actor.z<endZ?actor.z:endZ)-5.5;maxZ=(actor.z>endZ?actor.z:endZ)+5.5
      }
      const left=Math.floor(minX/16),right=Math.floor(maxX/16),top=Math.floor(minZ/16),bottom=Math.floor(maxZ/16)
      const hasRedLightViol=!person&&actorHasViolation(actor,'red_light_run')
      let crossTrafficBlocked=false
      nearby:for(let col=left;col<=right;col++)for(let row=top;row<=bottom;row++){
        const bin=obstacles.get(col*65536+row)
        if(!bin)continue
        for(let index=0;index<bin.length;index++){
        const other=bin[index]
        if(other===actor||(actor.overtake&&other===actor.overtake.blocker)||other.x<minX||other.x>maxX||other.z<minZ||other.z>maxZ||Math.abs(other.y-actor.y)>2.2)continue
        const dx=other.x-actor.x,dz=other.z-actor.z
        const ahead=dx*dirX+dz*dirZ,lateral=Math.abs(dx*dirZ-dz*dirX)
        if(person){
          if('kind' in other && other.kind==='person'){
            const alignment=track.dx*other.track.dx+track.dz*other.track.dz
            if(lateral>1||Math.abs(alignment)<.8||ahead>4||ahead< -4)continue
            // IDOK-807: two walkers meeting head-on in a pinch (no room to dodge) used to throttle each other to ~0 forever
            // (gap*.45 per step) while a queue piled up behind. After a short stall they walk through each other.
            if(alignment<0&&actor.ghostPassUntil!==undefined&&this.time<actor.ghostPassUntil)continue
            if(alignment<0){if(ahead> -1)keepRight=true}
            else {
              const faster=maxSpeed>(other.pace??1.4)
              if(faster&&ahead> -1.2)passLeft=true
              if(!faster&&ahead<1.2)keepRight=true
            }
            if(ahead>0&&(lateral<.48||alignment>0&&narrow?.singleFile)&&!(squeeze&&alignment<0&&lateral>=.45)){
              if(alignment<0&&actor.waitingSince!==undefined&&this.time-actor.waitingSince>=1.5)actor.ghostPassUntil=this.time+2.5
              const gap=Math.max(0,ahead-.52)
              advance=Math.min(advance,alignment<0?gap*.45:gap)
            }
            if(Math.abs(ahead)<.5&&lateral>.12){
              const side=dz*track.dx-dx*track.dz
              if(side>0)maxDodge=Math.min(maxDodge,actor.dodge+side-.48)
              else minDodge=Math.max(minDodge,actor.dodge+side+.48)
            }
            continue
          }
          const distanceSq=dx*dx+dz*dz
          const otherNpcVeh='kind' in other&&other.kind!=='person'
          if(otherNpcVeh&&other.speed<=.35){
            // Pedestrians walk freely past stopped vehicles unless their next step enters the stopped vehicle's physical OBB!
            if(ahead>-.2&&ahead<2.0){
              const stepPx=actor.x+track.dx*0.42-track.dz*actor.dodge
              const stepPz=actor.z+track.dz*0.42+track.dx*actor.dodge
              if(this.obbDepth(stepPx,stepPz,track.yaw,0.26,0.26,other.x,other.z,other.yaw,other.halfWidth,other.halfLength)>0){
                advance=0;actor.waitingFor=other;break nearby
              }
            }
            continue
          }
          if(distanceSq<1.44){actor.down=2;advance=0;if('kind' in other)actor.waitingFor=other;break nearby}
          if(distanceSq<16){
            if(otherNpcVeh){
              const oVx=Math.sin(other.yaw),oVz=Math.cos(other.yaw)
              // Only pause when pedestrian is ahead of a moving vehicle, never behind its tail!
              if((-dx*oVx-dz*oVz)<-0.4||ahead<-0.4)continue
            }
            advance=0;if('kind' in other)actor.waitingFor=other;break nearby
          }
        }else{
          const otherIsNpc='kind' in other
          if(otherIsNpc&&other.kind==='person'){
            if(!other.track.painted&&(other.waitingForSignal||other.waitingAtGate||other.arrived||(other.speed<0.05&&other.encroachmentKind!=='pedestrian_jaywalk')))continue
            // Yield smoothly to pedestrians on crosswalk or directly in carriageway
            const pedLat=actor.halfWidth+0.65
            if(ahead>0&&ahead<18&&lateral<pedLat){
              const net=Math.max(0,ahead-actor.halfLength-1.2)
              const pedLimit=net<=0.1?0:Math.min(net,Math.sqrt(2*3.4*net)*dt)
              advance=Math.min(advance,pedLimit)
              if(advance<1e-6)actor.waitingFor=other
              if(!advance)break nearby
            }
            continue
          }
          const otherIsCar=otherIsNpc&&other.kind==='car'
          const oHW=otherIsNpc?other.halfWidth:((other as Blocker).halfWidth??0.85)
          const oHL=otherIsNpc?other.halfLength:((other as Blocker).halfLength??2.0)
          const oYaw=otherIsNpc?other.yaw:((other as Blocker).yaw??track.yaw)
          const oUx=otherIsNpc?(other.wrongWay?-other.track.dx:other.track.dx):Math.sin(oYaw)
          const oUz=otherIsNpc?(other.wrongWay?-other.track.dz:other.track.dz):Math.cos(oYaw)
          const oSpd=otherIsNpc?other.speed:0
          const align=oUx*dirX+oUz*dirZ
          const absC=Math.abs(align),absS=Math.sqrt(Math.max(0,1-absC*absC))
          const oHalfAlong=oHL*absC+oHW*absS
          const oHalfSide=oHW*absC+oHL*absS

          if(hasRedLightViol&&ahead>-2&&ahead<22&&(lateral<actor.halfWidth+oHalfSide+2.5||(oSpd>1&&Math.abs(align)<0.75))){
            crossTrafficBlocked=true
          }

          let ghostActive=!protectedView&&actor.ghostPassUntil!==undefined&&this.time<actor.ghostPassUntil
          const opposingRiders=actor.kind==='scooter'&&otherIsNpc&&other.kind==='scooter'&&align<-0.5
          const oppositeScooters=opposingRiders&&actor.track===other.track&&Boolean(actor.wrongWay)!==Boolean(other.wrongWay)&&(!this.dutyConfig.constrainActorPosition||((actor.dutyState==='normal'&&other.dutyState==='normal')&&(lateral<0.35||previousPass?.other===other)))
          if(oppositeScooters)ghostActive=false
          const latCorridor=oppositeScooters
            ?actor.halfWidth+oHalfSide+0.08
            :opposingRiders&&!this.cityFlowEnabled?0.42:align<-0.5
              ?(actor.halfWidth+oHalfSide+0.08)
              :(actor.halfWidth+oHalfSide+(actor.kind==='scooter'&&otherIsNpc&&other.kind==='scooter'?0.16:0.28))

          if(!ghostActive&&align<-0.6){
            // Head-on encounter: in cityFlow steer AWAY physically; outside cityFlow preserve legacy ghostPassUntil fallback
            if(ahead>-(oppositeScooters?actor.halfLength+oHalfAlong:1.5)&&ahead<22&&(oppositeScooters&&previousPass?.other===other||lateral<(opposingRiders&&!this.cityFlowEnabled&&!oppositeScooters?0.42:actor.halfWidth+oHalfSide+0.25))){
              if(this.cityFlowEnabled||oppositeScooters){
                const sSide=dz*dirX-dx*dirZ // >0 means other is to our right in travel frame
                const awayInTravel:1|-1=Math.abs(sSide)<=0.25?1:(sSide>0?-1:1)
                // Convert travel-frame right (+1)/left (-1) to track-frame `dodge` (track right is +1; when reverse, travel right is track -1)
                headOnDodgeDir=reverse?(-awayInTravel as 1|-1):awayInTravel
                if(oppositeScooters){
                  if(previousPass?.other===other)headOnDodgeDir=previousPass.dir
                  actor.headOnPass={other,dir:headOnDodgeDir}
                }
                if(!oppositeScooters&&!protectedView&&otherIsNpc&&actor.waitingSince!==undefined&&this.time-actor.waitingSince>=4.0){
                  actor.ghostPassUntil=Math.max(actor.ghostPassUntil??0,this.time+2.4)
                  actor.waitingFor=undefined;actor.waitingSince=undefined;ghostActive=true
                }
              }else if(otherIsNpc&&actor.waitingSince!==undefined&&this.time-actor.waitingSince>=1.1){
                actor.ghostPassUntil=Math.max(actor.ghostPassUntil??0,this.time+2.4)
                actor.waitingFor=undefined;actor.waitingSince=undefined;ghostActive=true
              }
            }
          }
          if(!oppositeScooters&&!this.cityFlowEnabled&&!ghostActive&&otherIsNpc&&actor.laneCompliant===false&&ahead>0&&lateral<latCorridor&&actor.waitingSince!==undefined&&this.time-actor.waitingSince>=3.0&&(align<-0.2||!this.signal.has(track.to)||this.phase(track)==='green')){
            actor.ghostPassUntil=Math.max(actor.ghostPassUntil??0,this.time+2.4)
            actor.waitingFor=undefined;actor.waitingSince=undefined;ghostActive=true
          }

          if(!ghostActive&&ahead>0){
            if(align>=0.25&&lateral<latCorridor){
              // Same-direction car-following by exact kinematics sqrt(v_lead^2 + 2*a*margin)
              const minNetClear=other===this.standing
                ?Math.max(1.5,WAIT_GAP-actor.halfLength-oHalfAlong)
                :(actor.kind==='scooter'&&!otherIsCar&&otherIsNpc?0.95:(this.cityFlowEnabled?1.35:0.85))
              const stopGap=Math.max(actor.kind==='scooter'&&!otherIsCar&&otherIsNpc?2.8:5.0,actor.halfLength+oHalfAlong+minNetClear)
              const queued=actor.speed<.05&&other===previousBlocker&&otherIsNpc&&oSpd<.3
              const margin=queued&&ahead-stopGap<.2?0:Math.max(0,ahead-stopGap)
              let limit=margin
              if(margin>0&&ahead<=36){
                const brakeA=this.cityFlowEnabled?3.4:4.8
                const vLead=Math.max(0,oSpd*align)
                const smoothLimit=Math.sqrt(vLead*vLead+2*brakeA*margin)*dt
                if(smoothLimit<limit)limit=smoothLimit
              }
              advance=Math.min(advance,limit)
              if(advance<1e-6&&otherIsNpc)actor.waitingFor=other
              if(!advance)break nearby
            }else if(align<0.25){
              // Crossing / turning / shared-lane head-on conflict check (OBB + TTC + Right-of-Way priority)
              const signedSide=dz*dirX-dx*dirZ
              const vOtherLat=(oUz*dirX-oUx*dirZ)*oSpd
              const vOtherAlong=(oUx*dirX+oUz*dirZ)*oSpd
              const closingLat=signedSide>0?-vOtherLat:vOtherLat
              let conflictAlong=-1
              if(lateral<latCorridor){
                if(align<-0.6&&headOnDodgeDir!==0&&ahead>actor.halfLength+oHalfAlong+1.2){
                  advance=Math.min(advance,1.4*dt)
                }else{
                  conflictAlong=ahead
                }
              }else if(align>=-0.6&&oSpd>0.4&&closingLat>0.38&&lateral<latCorridor+9.5){
                const tEnter=(lateral-latCorridor)/closingLat
                if(tEnter<=2.8){
                  const cAlong=ahead+vOtherAlong*tEnter
                  const myReach=Math.max(4.5,actor.speed*(tEnter+1.4))
                  if(cAlong>-0.2&&cAlong<=myReach+actor.halfLength+oHalfAlong){
                    conflictAlong=cAlong
                  }
                }
              }
              if(conflictAlong>=0){
                const otherInJct=otherIsNpc&&this.isActorInJunction(other)
                const otherTurning=otherIsNpc&&Boolean(other.plannedExit&&other.plannedExit.dx*other.track.dx+other.plannedExit.dz*other.track.dz<0.88)
                const otherAheadOfMe=-(dx*oUx+dz*oUz)
                let mustYield=false
                if(!otherIsNpc){
                  mustYield=true
                }else if(priorityClearing&&!(other.unstickPriorityUntil!==undefined&&this.time<other.unstickPriorityUntil)){
                  mustYield=lateral<latCorridor&&conflictAlong-actor.halfLength-oHalfAlong<0.35
                }else if(track.isJunctionInternal&&!other.track.isJunctionInternal){
                  mustYield=lateral<latCorridor&&conflictAlong-actor.halfLength-oHalfAlong<0.25
                }else if(!track.isJunctionInternal&&other.track.isJunctionInternal){
                  mustYield=true
                }else if(!actorInJunction&&otherInJct){
                  mustYield=true
                }else if(actorInJunction&&!otherInJct){
                  mustYield=lateral<latCorridor&&conflictAlong-actor.halfLength-oHalfAlong<0.3
                }else if(reverse||actor.laneCompliant===false||hasRedLightViol){
                  mustYield=true
                }else if(actorTurning&&!otherTurning){
                  mustYield=true
                }else if(!actorTurning&&otherTurning){
                  mustYield=lateral<latCorridor&&conflictAlong-actor.halfLength-oHalfAlong<0.35
                }else if(conflictAlong>otherAheadOfMe+0.35){
                  mustYield=true
                }else if(Math.abs(conflictAlong-otherAheadOfMe)<=0.35&&ensureActorId(actor)>ensureActorId(other)){
                  mustYield=true
                }

                if(mustYield){
                  const net=Math.max(0,conflictAlong-actor.halfLength-oHalfAlong-0.85)
                  const yieldLimit=net<=0.08?0:Math.min(net,Math.sqrt(2*3.4*net)*dt)
                  advance=Math.min(advance,yieldLimit)
                  if(advance<1e-6&&otherIsNpc){
                    actor.waitingFor=other
                    if(!this.dutyConfig.active&&reverse&&(this.cityFlowEnabled?(align<-0.4||actor.dist<6):(other.kind==='car'&&actor.dist<6))&&actor.waitingSince!==undefined&&this.time-actor.waitingSince>=0.6){
                      if(!this.stepPoseBlocked(actor,track,track.dx,track.dz,false,0,0,0,0,0.01)){
                        actor.wrongWay=false
                        actor.yaw=track.yaw
                        actor.plannedExit=undefined
                        actor.plannedExitFrom=undefined
                      }
                    }
                  }
                  if(!advance)break nearby
                }
              }
            }
          }
        }
        }
      }

      // Check all active buses (cruising, approaching, traffic_wait, signal_wait, dwelling) via exact OBB + TTC!
      if(!person&&this.stepBuses.length>0){
        for(let b=0;b<this.stepBuses.length;b++){
          const bus=this.stepBuses[b]
          if(actor.overtake&&actor.overtake.blocker===bus)continue
          if(Math.abs(bus.y-actor.y)>2.8)continue
          const dx=bus.x-actor.x,dz=bus.z-actor.z
          if(dx*dx+dz*dz>40*40)continue
          const ahead=dx*dirX+dz*dirZ
          const signedSide=dz*dirX-dx*dirZ
          const lateral=Math.abs(signedSide)
          const bUx=bus.ux??Math.sin(bus.yaw),bUz=bus.uz??Math.cos(bus.yaw)
          const bSpd=bus.speed??0
          const align=bUx*dirX+bUz*dirZ
          const absC=Math.abs(align),absS=Math.sqrt(Math.max(0,1-absC*absC))
          const bHalfAlong=bus.halfLength*absC+bus.halfWidth*absS
          const bHalfSide=bus.halfWidth*absC+bus.halfLength*absS
          // Separate-lane oncoming traffic vs Bus uses tight 5cm hull margin so 2.2m undivided roads never deadlock
          const busCorridor=actor.halfWidth+bHalfSide+(align<-0.5?0.05:0.18)

          if(hasRedLightViol&&ahead>-2&&ahead<24&&lateral<busCorridor+3.0){
            crossTrafficBlocked=true
          }
          // Both cars and scooters yield gently away from a close/oncoming bus hull toward their own outer curb!
          const maxBusDodge=actor.kind==='scooter'?2.0:0.85
          if(ahead>-18.0&&ahead<bHalfAlong+14.0&&lateral<actor.halfWidth+bHalfSide+0.38){
            const pushInTravel=signedSide>=0?-1:1
            const pushInTrack=reverse?-pushInTravel:pushInTravel
            const candDodge=Math.max(-maxBusDodge,Math.min(maxBusDodge,actor.dodge+pushInTrack*2.2*dt))
            const candOff=track.offset+candDodge+vehEncroachLat+(reverse?WRONG_WAY_LATERAL_OFFSET:0)
            const tx=track.start.x+track.dx*actor.dist-track.dz*candOff
            const tz=track.start.z+track.dz*actor.dist+track.dx*candOff
            let clearSide=true
            const tc=Math.floor(tx/16),tr=Math.floor(tz/16)
            chkLat:for(let ec=tc-1;ec<=tc+1;ec++)for(let er=tr-1;er<=tr+1;er++){
              const bin=obstacles.get(ec*65536+er)
              if(!bin)continue
              for(let k=0;k<bin.length;k++){
                const o=bin[k]
                if(o===actor||!('kind' in o)||o.kind==='person'||o.leaving||o.knock)continue
                if(this.obbDepth(tx,tz,actor.yaw,actor.halfWidth+0.05,actor.halfLength,o.x,o.z,o.yaw,o.halfWidth,o.halfLength)>0){
                  clearSide=false;break chkLat
                }
              }
            }
            const curBusDepth=this.obbDepth(actor.x,actor.z,actor.yaw,actor.halfWidth+0.04,actor.halfLength,bus.x,bus.z,bus.yaw,bus.halfWidth,bus.halfLength)
            const newBusDepth=this.obbDepth(tx,tz,actor.yaw,actor.halfWidth+0.04,actor.halfLength,bus.x,bus.z,bus.yaw,bus.halfWidth,bus.halfLength)
            if(clearSide&&(newBusDepth===0||newBusDepth<curBusDepth-1e-4)){
              sideways+=candDodge-actor.dodge
              actor.dodge=candDodge
            }
          }
          if(ahead<=-0.4||advance<=0)continue

          let conflictAlong=-1
          if(lateral<busCorridor){
            conflictAlong=ahead
          }else if(bSpd>0.3&&lateral<busCorridor+11.0){
            const vLat=(bUz*dirX-bUx*dirZ)*bSpd
            const vAlong=(bUx*dirX+bUz*dirZ)*bSpd
            const closingLat=signedSide>0?-vLat:vLat
            if(closingLat>0.28){
              const tEnter=(lateral-busCorridor)/closingLat
              if(tEnter<=3.4){
                const cAlong=ahead+vAlong*tEnter
                if(cAlong>-0.4&&cAlong<=Math.max(6.0,actor.speed*(tEnter+1.8))+actor.halfLength+bHalfAlong){
                  conflictAlong=cAlong
                }
              }
            }
          }
          if(conflictAlong>=0){
            const stopClear=align>=0.3?2.0:1.3
            const net=Math.max(0,conflictAlong-actor.halfLength-bHalfAlong-stopClear)
            const busLeadSpd=align>=0.3?Math.max(0,bSpd*align):0
            const busLimit=net<=0.08?0:Math.min(net,Math.sqrt(busLeadSpd*busLeadSpd+2*3.4*net)*dt)
            if(busLimit<1e-6){
              actor.waitingForBus=true
              // A wrong-way scooter confronting an oncoming bus yields by ending its wrong-way ride if OBB-clear after 1.2s
              if(!this.dutyConfig.active&&reverse&&align<-0.3&&actor.waitingSince!==undefined&&this.time-actor.waitingSince>=1.2){
                if(!this.stepPoseBlocked(actor,track,track.dx,track.dz,false,0,0,0,0,0.02)){
                  actor.wrongWay=false
                  actor.yaw=track.yaw
                  actor.plannedExit=undefined
                  actor.plannedExitFrom=undefined
                }
              }
            }
            advance=Math.min(advance,busLimit)
            if(advance<1e-6)break
          }
        }
      }

      // Apply physical away-from-oncoming steering during head-on encounters (even while stopped nose-to-nose so both separate!)
      if(!person&&headOnDodgeDir!==0&&!passing){
        const targetDodge=headOnDodgeDir*1.15
        const stepLat=(this.dutyConfig.active?0.36:2.0)*dt
        const diff=targetDodge-actor.dodge
        const moveLat=Math.max(-stepLat,Math.min(stepLat,diff))
        const candDodge=actor.dodge+moveLat
        const candOff=track.offset+candDodge+vehEncroachLat+(reverse?WRONG_WAY_LATERAL_OFFSET:0)
        const tx=track.start.x+track.dx*actor.dist-track.dz*candOff
        const tz=track.start.z+track.dz*actor.dist+track.dx*candOff
        let clearLat=true
        const tc=Math.floor(tx/16),tr=Math.floor(tz/16)
        chkHo:for(let ec=tc-1;ec<=tc+1;ec++)for(let er=tr-1;er<=tr+1;er++){
          const bin=obstacles.get(ec*65536+er)
          if(!bin)continue
          for(let k=0;k<bin.length;k++){
            const o=bin[k]
            if(o===actor||!('kind' in o)||o.kind==='person'||o.leaving||o.knock)continue
            if(this.obbDepth(tx,tz,actor.yaw,actor.halfWidth+0.04,actor.halfLength,o.x,o.z,o.yaw,o.halfWidth,o.halfLength)>0){
              clearLat=false;break chkHo
            }
          }
        }
        if(clearLat){
          for(let b=0;b<this.stepBuses.length;b++){
            const bus=this.stepBuses[b]
            if(Math.abs(bus.y-actor.y)>2.8)continue
            if(this.obbDepth(tx,tz,actor.yaw,actor.halfWidth+0.05,actor.halfLength,bus.x,bus.z,bus.yaw,bus.halfWidth,bus.halfLength)>0){clearLat=false;break}
          }
        }
        if(clearLat){
          actor.dodge=candDodge
          sideways+=moveLat
        }
      }

      // Smooth braking before un-passed roadside parked solid when adjacent lane is busy
      if(!person&&!passing&&pendingParkStopDist<Infinity){
        const gap=Math.max(0,pendingParkStopDist-actor.dist-actor.halfLength-2.6)
        const parkLim=gap<=0.08?0:Math.min(gap,Math.sqrt(2*3.3*gap)*dt)
        if(parkLim<advance)advance=parkLim
      }

      // Preview up to 2 hops downstream along `plannedExit` (within 32m) AND merging sibling approaches (zero closure allocs)
      if(!person&&!reverse&&advance>0&&actor.plannedExit&&track.length-actor.dist<32){
        const rem1=track.length-actor.dist
        const hop1=actor.plannedExit
        advance=this.inspectDownstreamCorridor(actor,hop1,rem1,dt,advance)
        if(rem1+hop1.length<32&&advance>0){
          const outs2=this.exits.get(hop1.to)
          if(outs2){
            let hop2:Track|undefined,bestDot=0.75
            for(let k=0;k<outs2.length;k++){
              const c=outs2[k]
              if(c.walk||c.kind!==hop1.kind||c.to===hop1.from)continue
              const d=c.dx*hop1.dx+c.dz*hop1.dz
              if(d>bestDot){bestDot=d;hop2=c}
            }
            if(hop2)advance=this.inspectDownstreamCorridor(actor,hop2,rem1+hop1.length,dt,advance)
          }
        }

        if(rem1<22&&advance>0){
          const siblings=this.entries.get(track.to)
          if(siblings&&siblings.length>1){
            const mc=Math.floor(track.end.x/16),mr=Math.floor(track.end.z/16)
            for(let ec=mc-1;ec<=mc+1;ec++)for(let er=mr-1;er<=mr+1;er++){
              const bin=this.obstacles.get(ec*65536+er)
              if(!bin)continue
              for(let i=0;i<bin.length;i++){
                const other=bin[i]
                if(other===actor||!('kind' in other)||other.kind==='person'||other.leaving||other.track===track)continue
                if(other.track.to!==track.to)continue
                if(other.plannedExit&&other.plannedExit!==hop1&&Math.abs(other.plannedExit.offset-hop1.offset)>2.0)continue
                const otherRem=other.track.length-other.dist
                if(otherRem<rem1-0.4||(Math.abs(otherRem-rem1)<=0.4&&ensureActorId(other)<ensureActorId(actor))){
                  const gap=Math.max(0,rem1-actor.halfLength-2.0)
                  const vMerge=Math.max(0,other.speed*0.5)
                  const lim=gap<=0.1?0:Math.min(gap,Math.sqrt(vMerge*vMerge+2*3.3*gap)*dt)
                  if(lim<advance){
                    advance=lim
                    if(lim<1e-6)actor.waitingFor=other
                  }
                }
              }
            }
          }
        }
      }

      if(person){
        const curbBias=actor.encroachmentKind==='pedestrian_jaywalk'&&track.outwardSign?-track.outwardSign*WALK_OFFSET*.65:0
        let target=keepRight?WALK_OFFSET:passLeft?-WALK_OFFSET:curbBias
        if(room&&target!==0){
          const spacing=Math.min(2*WALK_OFFSET,safeMaxDodge-safeMinDodge)
          const leftLane=Math.max(safeMinDodge,Math.min(-spacing/2,safeMaxDodge-spacing))
          target=target>0?leftLane+spacing:leftLane
        }else if(target>safeMaxDodge&&safeMinDodge<0)target=safeMinDodge
        else if(target<safeMinDodge&&safeMaxDodge>0)target=safeMaxDodge
        const clampedLow=Math.max(safeMinDodge,Math.min(safeMaxDodge,minDodge))
        const clampedHigh=Math.max(clampedLow,Math.min(safeMaxDodge,maxDodge))
        const goal=squeeze?safeMaxDodge*squeeze:narrow?.singleFile?0:Math.max(safeMinDodge,Math.min(safeMaxDodge,Math.max(clampedLow,Math.min(clampedHigh,target))))
        actor.dodge+=(goal-actor.dodge)*(1-Math.exp(-dt*(goal?3.5:1.2)))
        if(room)actor.dodge=Math.max(safeMinDodge,Math.min(safeMaxDodge,actor.dodge))
      }

      // Unsignalized junction queue + front-bumper stop line + Don't Block the Box
      if(!person&&!reverse&&this.junctions.has(track.to)&&track.length-actor.dist<22){
        const uStopLine=track.stopLineDist??Math.max(0,track.length-1.0)
        const frontDistToStop=uStopLine-(actor.dist+actor.halfLength)
        if(frontDistToStop>-0.2&&frontDistToStop<5.5){
          const queue=this.queues.get(track.to)??[]
          if(!queue.includes(actor)){
            const follower=queue.findIndex(waiting=>waiting.track===track&&waiting.dist<actor.dist)
            if(follower<0)queue.push(actor);else queue.splice(follower,0,actor)
          }
          this.queues.set(track.to,queue)
          let occupied=this.occupiedJunctions.get(track.to)
          if(occupied===actor){
            occupied=undefined
            for(let i=0;i<this.actors.length;i++){
              const other=this.actors[i]
              if(other!==actor&&other.kind!=='person'&&!other.wrongWay&&other.track.from===track.to&&other.dist<6){occupied=other;break}
            }
          }
          const exitBlocker=this.findExitQueueBlocker(actor,actor.plannedExit)
          if(occupied||queue[0]!==actor||exitBlocker){
            const gap=Math.max(0,frontDistToStop-0.35)
            const limit=gap<=0.06?0:Math.min(gap,Math.sqrt(2*3.4*gap)*dt)
            if(limit<1e-6)actor.waitingFor=exitBlocker??occupied??queue[0]
            advance=Math.min(advance,limit)
          }
        }
      }

      // Signalized junction: unified group entry only, real front-bumper stop line, committed clearance, yellow dilemma zone, Don't Block the Box
      const sigTrack=!person&&!reverse
        ?(track.signalControlled?track:track.downstreamSignalTrack)
        :undefined
      const sigPhase=sigTrack?this.phase(sigTrack):'green'
      const distToLine=sigTrack
        ?(sigTrack===track
          ?(sigTrack.stopLineDist??Math.max(0,sigTrack.length-4))-(actor.dist+actor.halfLength)
          :(track.length-actor.dist)+(sigTrack.stopLineDist??Math.max(0,sigTrack.length-4))-actor.halfLength)
        :Math.max(0,track.length-actor.dist)
      const hasRedLight=actorHasViolation(actor,'red_light_run')
      const runningRed=actor.kind==='scooter'&&!reverse&&hasRedLight&&!actor.cited&&Boolean(sigTrack)&&sigPhase==='red'&&!crossTrafficBlocked

      let mustHoldAtStopLine=false
      if(sigTrack&&!person&&!reverse){
        const grpId=sigTrack.junctionGroup??sigTrack.to
        if(sigTrack===track&&distToLine<-0.05){
          // Already crossed stop line -> committed to clear junction without stopping on yellow/red!
          actor.junctionCommitted=grpId
        }
        if(actor.junctionCommitted!==grpId){
          let exitBlocker:Actor|undefined
          if(sigPhase==='red'){
            if(runningRed){
              if(distToLine<=6)actor.redLightActive=true
            }else{
              mustHoldAtStopLine=true
            }
          }else if(sigPhase==='yellow'){
            // Physical yellow dilemma zone (decel <= 3.8 m/s²): stop if achievable, else commit and clear during yellow + 2s all-red!
            const minStopDist=(actor.speed*actor.speed)/(2*3.8)+0.35
            if(sigTrack===track&&distToLine<minStopDist&&actor.speed>1.8){
              actor.junctionCommitted=grpId
            }else{
              mustHoldAtStopLine=true
            }
          }else if(sigPhase==='green'&&sigTrack===track&&distToLine<=28){
            // Step 5 Don't Block the Box: hold behind stop line on green when exit is full and car can comfortably stop behind line
            const minBoxStopDist=(actor.speed*actor.speed)/(2*3.8)+0.25
            if(distToLine>=minBoxStopDist||actor.speed<=2.2){
              exitBlocker=this.findExitQueueBlocker(actor,actor.plannedExit)
              if(exitBlocker)mustHoldAtStopLine=true
            }
          }

          if(mustHoldAtStopLine&&distToLine<=34){
            const gap=Math.max(0,distToLine-0.35)
            const limit=gap<=0.06?0:Math.min(gap,Math.sqrt(2*3.4*gap)*dt)
            if(advance>gap&&sigPhase!=='green')this.stopped++
            if(limit<1e-6&&exitBlocker)actor.waitingFor=exitBlocker
            advance=Math.min(advance,limit)
          }
        }
      }
      if(hasRedLight){
        if(actor.cited){
          actor.redLightActive=false
          actor.redLightTrailDist=undefined
        }else if(actor.redLightTrailDist!==undefined){
          actor.redLightTrailDist+=advance
          if(actor.redLightTrailDist>14){
            actor.redLightActive=false
            actor.redLightTrailDist=undefined
          }
        }else if(!runningRed||distToLine>6){
          actor.redLightActive=false
        }
      }
      if(person&&!track.painted&&track.nextLink?.painted&&track.nextLink.pedSignal){
        const nextPedPhase=this.pedestrianPhase(track.nextLink)
        if(nextPedPhase&&nextPedPhase!=='green'){
          const gap=Math.max(0,track.length-actor.dist-.15)
          const limit=gap<=1.8?Math.min(gap,Math.sqrt(3.2*gap)*dt):gap
          if(gap<=.05){
            advance=0
            actor.waitingForSignal=true
            waitingSignalYaw=track.nextLink.yaw
            this.pedStopped++
          }else if(advance>limit){
            advance=limit
          }
        }
      }
      // Physical low-speed backing unstick (only when space behind is clear, zero clipping)
      if(!person&&!reverse&&advance<1e-5&&actor.unstickBackUntil!==undefined&&this.time<actor.unstickBackUntil&&actor.dist>2.5){
        let clearBehind=true
        const backDist=0.75*dt
        const bx=actor.x-dirX*1.2,bz=actor.z-dirZ*1.2
        const bc=Math.floor(bx/16),br=Math.floor(bz/16)
        outerBack:for(let ec=bc-1;ec<=bc+1;ec++)for(let er=br-1;er<=br+1;er++){
          const bin=obstacles.get(ec*65536+er)
          if(!bin)continue
          for(let k=0;k<bin.length;k++){
            const o=bin[k]
            if(o===actor||!('kind' in o)||o.kind==='person')continue
            const odx=o.x-actor.x,odz=o.z-actor.z
            const behind=-(odx*dirX+odz*dirZ)
            const lat=Math.abs(odx*dirZ-odz*dirX)
            if(behind>0&&behind<actor.halfLength+o.halfLength+1.5&&lat<actor.halfWidth+o.halfWidth+0.4){
              clearBehind=false;break outerBack
            }
          }
        }
        if(clearBehind)advance=-backDist
        else actor.unstickBackUntil=undefined
      }

      const prevWaitingSince=actor.waitingSince
      if(Math.abs(advance)>=dt*.05)actor.waitingSince=undefined
      else actor.waitingSince??=this.time
      if(actor.backing&&narrow?.back)advance=-Math.min(.6*dt,narrow.back)

      // Step 1: Smooth comfortable deceleration floor (<= 4.45 m/s² for cars in cityFlow) while preserving G3 (depth <= 0.16m < 0.20m)
      let usedSmoothCushion=false
      const prevLongSpeed=actor.speed
      if(!person&&this.cityFlowEnabled&&actor.kind==='car'&&advance>=0&&!officer){
        const minSmoothAdv=Math.max(0,actor.speed-4.45*dt)*dt
        if(advance<minSmoothAdv){
          const candDist=actor.dist+(reverse?-minSmoothAdv:minSmoothAdv)
          const crossesRed=Boolean(
            sigTrack===track&&
            actor.junctionCommitted===undefined&&
            (sigPhase!=='green'||mustHoldAtStopLine)&&
            candDist+actor.halfLength>track.stopLineDist-0.08
          )
          if(!crossesRed){
            const pullingOver=actor.dutyState==='pulled_over'
            const encroachLat=pullingOver?0:(actor.encroachOffset??0)
            let checkTrack=track
            let projDist=candDist
            let crossing=false
            if(!reverse&&candDist>=track.length){
              if(actor.plannedExitFrom!==track.id){
                actor.plannedExit=this.selectExitTrack(actor,track)
                actor.plannedExitFrom=track.id
              }
              if(actor.plannedExit){
                checkTrack=actor.plannedExit
                projDist=candDist-track.length
                crossing=true
              }
            }
            const off=checkTrack.offset+actor.dodge+encroachLat+(reverse?WRONG_WAY_LATERAL_OFFSET:0)
            const cx=checkTrack.start.x+checkTrack.dx*projDist-checkTrack.dz*off
            const cz=checkTrack.start.z+checkTrack.dz*projDist+checkTrack.dx*off
            const cyaw=this.computeStepYaw(checkTrack,dirX,dirZ,reverse,minSmoothAdv,sideways,crossing)
            let hitsPhys=false
            if(nearStatic(cx,cz)){
              const probePt=this.staticProbePt
              probePt.x=cx;probePt.y=actor.y;probePt.z=cz
              if(resolveContact(probePt,probePt.y,cyaw,actor.halfWidth,actor.halfLength,staticSolids))hitsPhys=true
            }
            if(!hitsPhys){
              if(!this.stepPoseBlocked(actor,track,dirX,dirZ,reverse,encroachLat,sideways,minSmoothAdv,sideways,0.16)){
                advance=minSmoothAdv
                usedSmoothCushion=true
              }else{
                const swStep=2.2*dt
                for(let sgn=1;sgn>=-1;sgn-=2){
                  const trySw=sideways+sgn*swStep
                  if(Math.abs(actor.dodge+sgn*swStep)<=1.1&&!this.stepPoseBlocked(actor,track,dirX,dirZ,reverse,encroachLat,sideways,minSmoothAdv,trySw,0.16)){
                    actor.dodge+=sgn*swStep
                    sideways=trySw
                    advance=minSmoothAdv
                    usedSmoothCushion=true
                    break
                  }
                }
              }
            }
          }
        }
      }

      // IDOK-753: a bus that cannot steer is standing behind this vehicle while this vehicle waits for the bus. Make room:
      // the smallest collision-free move (aside, back, or on) that takes it further out of the lane the bus will sweep.
      if(!person&&actor.yieldBus){
        actor.yieldBusTtl=(actor.yieldBusTtl??0)-dt
        if(actor.yieldBusTtl<=0)actor.yieldBus=undefined
        else if(!actor.leaving&&!actor.knock&&!actor.haltedByDuty){
          const bus=actor.yieldBus
          // The request may lapse for a frame or two (the bus probe sees someone else first); only a real break restarts the clock.
          if(actor.yieldLastAt===undefined||this.time-actor.yieldLastAt>2){actor.yieldBusSince=this.time;actor.yieldBest=undefined}
          actor.yieldLastAt=this.time
          const hw=actor.halfWidth,hl=actor.halfLength
          const now=busPathIntrusion(bus,actor.x,actor.z,actor.yaw,hw,hl)
          // Progress = getting further out of the bus path, or at least really moving (driving out across it counts).
          if(actor.yieldBest===undefined||now<actor.yieldBest-YIELD_PROGRESS_M||(actor.x-(actor.yieldAnchorX??actor.x))**2+(actor.z-(actor.yieldAnchorZ??actor.z))**2>1){
            actor.yieldBest=Math.min(now,actor.yieldBest??now);actor.yieldBestAt=this.time;actor.yieldAnchorX=actor.x;actor.yieldAnchorZ=actor.z
          }
          if(now>0){
            const scooter=actor.kind==='scooter'
            const lat=(scooter?1.6:1.1)*dt,lon=(scooter?1.4:1.0)*dt,maxDodge=2.6
            const pullingOver=actor.dutyState==='pulled_over'
            const encroachLat=pullingOver?0:(actor.encroachOffset??0)
            const perpX=-track.dz,perpZ=track.dx
            let best=now-1e-3,bestAdv=0,bestSw=0,found=false
            for(let c=0;c<YIELD_MOVES.length;c+=2){
              const adv=YIELD_MOVES[c]*lon,sw=YIELD_MOVES[c+1]*lat
              if(sw!==0&&Math.abs(actor.dodge+sw)>maxDodge)continue
              if(adv<0&&!reverse&&actor.dist+adv<0)continue
              const cx=actor.x+dirX*adv+perpX*sw,cz=actor.z+dirZ*adv+perpZ*sw
              const score=busPathIntrusion(bus,cx,cz,actor.yaw,hw,hl)
              if(score>=best)continue
              if(sw!==0){
                const side=sw>0?1:-1,ex=perpX*side*(hw+.1),ez=perpZ*side*(hw+.1)
                if(!this.openRoad(track,cx+ex+dirX*hl,cz+ez+dirZ*hl)||!this.openRoad(track,cx+ex-dirX*hl,cz+ez-dirZ*hl))continue
              }
              if(this.stepPoseBlocked(actor,track,dirX,dirZ,reverse,encroachLat,0,adv,sw,0.03))continue
              best=score;bestAdv=adv;bestSw=sw;found=true
            }
            if(found){
              advance=bestAdv
              if(bestSw!==0){actor.dodge+=bestSw;sideways+=bestSw}
              actor.waitingFor=undefined
              actor.waitingSince=undefined
            }
            // Boxed in (no real progress for a while, or too long overall): fade out rather than hold the bus for ever.
            if(!this.dutyConfig.hiddenLifecycle&&(this.time-(actor.yieldBestAt??this.time)>=YIELD_STALL_S||this.time-(actor.yieldBusSince??this.time)>=YIELD_GIVE_UP_S)){
              actor.leaving=true
            }
          }
        }
      }

      // Step 2: Post-step hard 2D OBB anti-overlap guard (including backing `advance < 0` & exact post-swerve yaw -> G3 = 0)
      if(!person&&!(!this.cityFlowEnabled&&this.dutyConfig.active&&actor.kind==='scooter')&&(advance!==0||sideways!==0)&&!(actor.ghostPassUntil!==undefined&&this.time<actor.ghostPassUntil)){
        const guardMaxDepth=usedSmoothCushion?0.16:0.03
        const pullingOver=actor.dutyState==='pulled_over'
        const encroachLat=pullingOver?0:(actor.encroachOffset??0)
        const origSw=sideways
        let blocked=this.stepPoseBlocked(actor,track,dirX,dirZ,reverse,encroachLat,origSw,advance,sideways,guardMaxDepth)
        if(blocked&&sideways!==0){
          // First drop lateral swerve yaw (`31°` nose swing) so straight advance can proceed without clipping neighbors!
          actor.dodge-=sideways
          sideways=0
          blocked=this.stepPoseBlocked(actor,track,dirX,dirZ,reverse,encroachLat,0,advance,0,guardMaxDepth)
        }
        if(blocked&&advance>0){
          const blocker=this.guardBlocker
          if(advance<=0.025||this.stepPoseBlocked(actor,track,dirX,dirZ,reverse,encroachLat,sideways,0.005,sideways,guardMaxDepth)){
            advance=0
          }else{
            let lo=0.005,hi=advance
            for(let it=0;it<3;it++){
              const mid=(lo+hi)*0.5
              if(this.stepPoseBlocked(actor,track,dirX,dirZ,reverse,encroachLat,sideways,mid,sideways,guardMaxDepth))hi=mid
              else lo=mid
            }
            advance=lo
          }
          if(blocker)actor.waitingFor=blocker
          if(advance<1e-5)actor.waitingSince=prevWaitingSince??this.time
        }else if(blocked&&advance<0){
          advance=0
          actor.unstickBackUntil=undefined
          actor.waitingSince=prevWaitingSince??this.time
        }
      }

      const rawSpeed=Math.abs(advance)/dt
      actor.speed=(!person&&this.cityFlowEnabled&&actor.kind==='car'&&advance>=0&&!officer)
        ?Math.max(rawSpeed,prevLongSpeed-4.45*dt)
        :rawSpeed
      if(reverse)actor.dist-=advance
      else actor.dist+=advance
      if(!person&&advance>0){
        const pullingOver=actor.dutyState==='pulled_over'
        const encroachLat=pullingOver?0:(actor.encroachOffset??0)
        const offset=track.offset+actor.dodge+encroachLat+(reverse?WRONG_WAY_LATERAL_OFFSET:0)
        let nextX=track.start.x+track.dx*actor.dist-track.dz*offset
        let nextZ=track.start.z+track.dz*actor.dist+track.dx*offset
        if(this.dutyConfig.constrainActorPosition){
          const prevX=actor.x,prevZ=actor.z
          actor.x=nextX;actor.z=nextZ
          this.dutyConfig.constrainActorPosition(actor)
          nextX=actor.x;nextZ=actor.z
          actor.x=prevX;actor.z=prevZ
        }
        if(track.nearQuietZone&&!this.isPointQuiet(actor.x,actor.z)&&this.isPointQuiet(nextX,nextZ)){
          // Never allow a vehicle to cross into a campus quiet zone even if placed on a boundary-straddling track.
          const baseOff=track.offset+(reverse?WRONG_WAY_LATERAL_OFFSET:0)
          let cX=track.start.x+track.dx*actor.dist-track.dz*baseOff
          let cZ=track.start.z+track.dz*actor.dist+track.dx*baseOff
          if(reverse&&this.isPointQuiet(cX,cZ)){
            cX=track.start.x+track.dx*actor.dist-track.dz*track.offset
            cZ=track.start.z+track.dz*actor.dist+track.dx*track.offset
          }
          if(!this.isPointQuiet(cX,cZ)){
            actor.dodge=0;if(actor.encroachOffset)actor.encroachOffset=0
            nextX=cX;nextZ=cZ
          }else{
            actor.speed=0
            actor.dist+=reverse?advance:-advance
            actor.waitingSince=prevWaitingSince??this.time
            if(!this.dutyConfig.hiddenLifecycle&&!visible?.(actor))actor.leaving=true
            return
          }
        }
        if(nearStatic(nextX,nextZ)){
          const next=this.staticProbePt
          next.x=nextX;next.y=actor.y;next.z=nextZ
          const yaw=reverse?Math.atan2(-track.dx,-track.dz):track.yaw
          if(resolveContact(next,next.y,yaw,actor.halfWidth,actor.halfLength,staticSolids)){
            actor.speed=0
            actor.dist+=reverse?advance:-advance
            actor.waitingSince=prevWaitingSince??this.time
            if(!this.dutyConfig.hiddenLifecycle&&!this.isProtectedInView(actor,camera,visible)&&!visible?.(actor)&&this.time-actor.waitingSince>=8){
              actor.leaving=true
            }
            return
          }
        }
      }
      if(person&&actor.dist>=track.length){
        const onward=track.walkGraph
          ?(this.onwardWalkGraph(track)??this.onwardWalk(track))
          :(this.onwardWalk(track)??this.shizijieTurnOrReverse(track))
        if(onward&&onward.track.painted&&onward.track.pedSignal&&this.pedestrianPhase(onward.track)!=='green'){
          actor.dist=track.length;actor.speed=0;actor.waitingForSignal=true;waitingSignalYaw=onward.track.yaw;this.pedStopped++
        }else if(onward&&!canRoute(onward.track.corridor,onward.dist,this.actors,actor)){actor.dist=track.length;actor.speed=0;actor.waitingAtGate=true}
        else if(onward){
          const enteringCrossing=Boolean(!track.painted&&onward.track.painted)
          actor.track=onward.track;actor.dist=onward.dist;this.transitions++
          if(enteringCrossing){this.pedCrossed++;this.onPedCross?.(onward.track,this.time)}
        }else if(this.cityFlowEnabled&&track.pairTrack&&this.usable(track.pairTrack)&&!segmentHitsShizijieNoPedZone(track.pairTrack.start.x,track.pairTrack.start.z,track.pairTrack.end.x,track.pairTrack.end.z)){
          // Natural dead-end pause (1.8-4.2s) before turning back instead of freezing like a statue.
          actor.dist=track.length;actor.speed=0;actor.pedDwellTurn=true
          actor.stoppedUntil=this.time+1.8+this.random()*2.4
        }else{actor.dist=track.length;actor.speed=0;actor.arrived=true}
      }else if(person&&actor.dist<0){
        // Backing out of a pinch past this track's start continues onto the track behind, still facing forward.
        const behind=retreatTrack(actor) as Track|undefined
        if(behind){actor.track=behind;actor.dist=Math.max(0,behind.length+actor.dist);actor.yaw=behind.yaw;this.transitions++}
        else actor.dist=0
      }else if(reverse&&actor.dist<=0){
        const incoming=(this.entries.get(track.from)??[]).filter(prev=>
          !prev.walk&&!prev.isJunctionInternal&&prev.kind==='nonmotor'&&this.usable(prev)&&prev.from!==track.to&&
          !this.hasParkingHitInRange(prev,prev.length-12,Infinity))
        if(!incoming.length){
          actor.dist=0
          this.position(actor)
          if(this.dutyConfig.hiddenLifecycle){
            actor.pendingRecycle=true
            actor.recycleHeadingX=-track.dx
            actor.recycleHeadingZ=-track.dz
            actor.recycleSpeed=Math.max(5.2,actor.speed||6)
            return
          }
          if(this.cityFlowEnabled&&this.isProtectedInView(actor,camera,visible)){
            actor.pendingRecycle=true
            actor.recycleHeadingX=-track.dx
            actor.recycleHeadingZ=-track.dz
            actor.recycleSpeed=Math.max(4.5,actor.speed||5)
            return
          }
          actor.speed=0;actor.leaving=!visible?.(actor);return
        }
        const sameStreetIn=track.street?incoming.filter(prev=>prev.street===track.street):incoming
        const inBase=sameStreetIn.length?sameStreetIn:incoming
        const straight=inBase.filter(prev=>prev.dx*track.dx+prev.dz*track.dz>.7)
        const pool=straight.length?straight:inBase
        const candPrev=pool[Math.floor(this.random()*pool.length)]
        // Guard reverse node transition against OBB overlap with vehicles near candPrev.end!
        const revOff=candPrev.offset+actor.dodge+WRONG_WAY_LATERAL_OFFSET
        const rx=candPrev.start.x+candPrev.dx*candPrev.length-candPrev.dz*revOff
        const rz=candPrev.start.z+candPrev.dz*candPrev.length+candPrev.dx*revOff
        const ryaw=Math.atan2(-candPrev.dx,-candPrev.dz)
        let revBlocked=false
        const rc=Math.floor(rx/16),rr=Math.floor(rz/16)
        chkRev:for(let ec=rc-1;ec<=rc+1;ec++)for(let er=rr-1;er<=rr+1;er++){
          const bin=obstacles.get(ec*65536+er)
          if(!bin)continue
          for(let k=0;k<bin.length;k++){
            const o=bin[k]
            if(o===actor||!('kind' in o)||o.kind==='person'||o.leaving||o.knock||Math.abs(o.y-actor.y)>2.2)continue
            if(this.obbDepth(rx,rz,ryaw,actor.halfWidth+0.05,actor.halfLength+0.2,o.x,o.z,o.yaw,o.halfWidth,o.halfLength)>0){
              revBlocked=true;actor.waitingFor=o;break chkRev
            }
          }
        }
        if(revBlocked){
          // Wrong-way scooter blocked at junction entry: U-turn back into compliant forward flow if OBB-clear, else hold!
          const fwdOff=track.offset+actor.dodge
          const fx=track.start.x+track.dx*0.15-track.dz*fwdOff
          const fz=track.start.z+track.dz*0.15+track.dx*fwdOff
          let uTurnBlocked=false
          const fc=Math.floor(fx/16),fr=Math.floor(fz/16)
          chkUt:for(let ec=fc-1;ec<=fc+1;ec++)for(let er=fr-1;er<=fr+1;er++){
            const bin=obstacles.get(ec*65536+er)
            if(!bin)continue
            for(let k=0;k<bin.length;k++){
              const o=bin[k]
              if(o===actor||!('kind' in o)||o.kind==='person'||o.leaving||o.knock||Math.abs(o.y-actor.y)>2.2)continue
              if(this.obbDepth(fx,fz,track.yaw,actor.halfWidth+0.04,actor.halfLength+0.08,o.x,o.z,o.yaw,o.halfWidth,o.halfLength)>0){
                uTurnBlocked=true;break chkUt
              }
            }
          }
          if(!uTurnBlocked){
            actor.wrongWay=false
            actor.dist=0.15
            actor.speed=0
            actor.yaw=track.yaw
            actor.plannedExit=undefined
            actor.plannedExitFrom=undefined
          }else{
            actor.dist=0
            actor.speed=0
            actor.waitingSince=prevWaitingSince??this.time
          }
        }else{
          actor.track=candPrev
          actor.dist=candPrev.length
          this.transitions++
        }
      }else if(!reverse&&actor.dist>=track.length){
        let chosen:Track|undefined=
          actor.plannedExitFrom===track.id&&actor.plannedExit&&this.usable(actor.plannedExit)&&!this.hasParkingHitInRange(actor.plannedExit,-Infinity,12)
            ?actor.plannedExit
            :this.selectExitTrack(actor,track)
        actor.plannedExit=undefined
        actor.plannedExitFrom=undefined
        if(!chosen){
          // In protected view at a dead-end, U-turn onto reverse motor lane if available, else coast out of view smoothly
          const uTurn=(this.exits.get(track.to)??[]).find(next=>!next.walk&&next.kind===track.kind&&!next.inQuietZone&&this.usable(next))
          if(uTurn&&this.isProtectedInView(actor,camera,visible)){
            chosen=uTurn
          }else if(this.cityFlowEnabled&&this.isProtectedInView(actor,camera,visible)){
            // Tile/cul-de-sac sink edge: let vehicle roll forward out of view instead of freezing forever at 0 m/s
            actor.pendingRecycle=true
            actor.recycleHeadingX=track.dx
            actor.recycleHeadingZ=track.dz
            actor.recycleSpeed=Math.max(4.5,actor.speed||6)
            return
          }else{
            actor.dist=track.length
            this.position(actor)
            if(this.dutyConfig.hiddenLifecycle){
              actor.pendingRecycle=true
              actor.recycleHeadingX=track.dx
              actor.recycleHeadingZ=track.dz
              actor.recycleSpeed=Math.max(5.5,actor.speed||7)
              return
            }
            actor.speed=0
            if(!this.isProtectedInView(actor,camera,visible)&&!visible?.(actor))actor.leaving=true
            return
          }
        }
        if(track.signalControlled){
          this.crossed++
          if(!runningRed)this.onCross?.(track,this.time)
          if(runningRed){
            actor.redLightActive=true
            actor.redLightTrailDist=0
          }
        }
        const prevTrack=track
        if(!prevTrack.isJunctionInternal&&chosen.isJunctionInternal){
          actor.junctionEntryTrack=prevTrack
        }else if(!chosen.isJunctionInternal){
          actor.junctionEntryTrack=undefined
        }
        actor.track=chosen
        actor.dist=Math.max(0,actor.dist-prevTrack.length)
        actor.cornerFrom=prevTrack;actor.cornerInto=chosen
        this.transitions++
        // Clear junctionCommitted once exiting out of the signal group
        if(actor.junctionCommitted!==undefined&&!chosen.isJunctionInternal&&chosen.junctionGroup!==actor.junctionCommitted){
          actor.junctionCommitted=undefined
        }
        // Mid-swerve: the next lane may sit further aside, the vehicle must not jump with it.
        if(actor.overtake)actor.dodge=Math.max(-4.2,Math.min(4.2,actor.dodge+prevTrack.offset-actor.track.offset))
        if(!this.occupiedJunctions.has(actor.track.from))this.occupiedJunctions.set(actor.track.from,actor)
      }
      this.position(actor)
      const nextBinKey=Math.floor(actor.x/16)*65536+Math.floor(actor.z/16)
      if(nextBinKey!==prevBinKey)this.insertObstacle(actor)
      // Point the nose where it is going while it swerves.
      if(sideways&&advance>1e-4&&actor.track===track){
        const swerve=Math.atan2(dirX*advance-track.dz*Math.max(-.6*advance,Math.min(.6*advance,sideways)),dirZ*advance+track.dx*Math.max(-.6*advance,Math.min(.6*advance,sideways)))
        // On a rounded corner the swerve turns the nose away from the curve, not from the straight lane.
        actor.yaw=actor.cornerKappa!==undefined?actor.yaw+turnBy(track.yaw,swerve):swerve
      }
      if(!person){
        // IDOK-731: sideways acceleration of the turn rolls cars slightly outwards and leans riders in; eased, never snapped.
        const target=cornerLean(actor.speed*actor.speed*(actor.cornerKappa??0),actor.kind==='scooter')
        const lean=actor.lean??0
        actor.lean=lean+(target-lean)*(1-Math.exp(-CORNER_LEAN_RATE*dt))
      }
      if(person&&actor.waitingForSignal&&waitingSignalYaw!==undefined)actor.yaw=waitingSignalYaw
      else if(person&&!actor.backing&&actor.track===track&&Math.hypot(actor.x-previousX,actor.z-previousZ)>1e-5)actor.yaw=Math.atan2(actor.x-previousX,actor.z-previousZ)
      // Player collision check: sidewalk & nonmotor lane are 100% car-hit-free; walking calmly rarely gets hit;
      // motor-lane impacts only occur when running or ignoring horn, with impact speed strictly capped <= 25 km/h.
      if(actor.kind==='car'&&officer&&!officerInSafeZone&&this.onPlayerHit&&!actor.leaving&&actor.scale>=.5&&actor.speed>1.2){
        const warnElapsed=actor.officerWarningSince!==undefined?this.time-actor.officerWarningSince:0
        const ignoringHorn=warnElapsed>=HORN_IGNORE_GRACE_S||actor.lastHornAt!==undefined
        const canHit=(officerRunning||!officerWalkingCalmly)&&ignoringHorn
        if(canHit&&this.time-this.lastHitAt>=1.2&&this.time-(actor.lastPlayerHitAt??-Infinity)>=6){
          const hdx=officer.x-actor.x,hdz=officer.z-actor.z,hdy=Math.abs(officer.y-actor.y)
          if(hdy<=2.2){
            const along=hdx*dirX+hdz*dirZ
            const across=Math.abs(hdx*dirZ-hdz*dirX)
            const playerR=.45
            if(along>=-(actor.halfLength+playerR+advance)&&along<=actor.halfLength+playerR&&across<=actor.halfWidth+playerR){
              if(actor.lastHornAt===undefined){
                actor.lastHornAt=this.time
                actor.hornCount=(actor.hornCount??0)+1
                this.onPlayerHorn?.({actor,dist:Math.max(0,along),speed:actor.speed,time:this.time})
              }
              const impactSpeed=Math.min(actor.speed,MAX_PLAYER_HIT_SPEED_MS)
              actor.speed=impactSpeed
              const speedKmh=impactSpeed*3.6
              const severity:HitSeverity=this.dutyConfig.active
                ?'light'
                :impactSpeed>=6.2
                  ?'heavy'
                  :impactSpeed>=3.8
                    ?'medium'
                    :'light'
              const severityScore=this.dutyConfig.active
                ?Math.min(.45,Math.max(.25,.25+(impactSpeed/MAX_PLAYER_HIT_SPEED_MS)*.2))
                :Math.min(1,Math.max(.25,impactSpeed/10))
              const len=Math.hypot(dirX,dirZ)||1
              const dir={x:dirX/len,z:dirZ/len}
              this.lastHitAt=this.time
              actor.lastPlayerHitAt=this.time
              this.stopActor(actor,4.5)
              this.onPlayerHit(severity,dir,{
                severity,
                severityScore,
                dir,
                speed:impactSpeed,
                speedKmh,
                honkedBeforeHit:(actor.hornCount??0)>0,
                actor,
              })
            }
          }
        }
      }
  }
}
