import {SignalPlan,type SignalState} from './signals.ts'
import {axleHeight,contactPose} from './lane-surface.ts'
import {nearStatic,resolveContact,staticSolids,pickups,type Solid} from './contact.ts'
import {CAR_SCALE} from '../drive/scale.ts'
import {NOTICE,SIDE_ROOM,STANDING_FOR,STANDING_SPEED,WAIT_GAP,spanOf,wayFree,waysPast,type Blocker,type Frame,type Overtake,type Span} from './overtake.ts'
import type {Knock,Pose} from './knock.ts'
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
export type Lane = {id:number,from:number,to:number,offset:number,width?:number,kind:'motor'|'bus'|'nonmotor',speedKmh:number,cls?:string,street?:string,npcWalks?:number[][],pedProfiles?:Profile[],pedCrossings?:Crossing[],heights?:number[],floor?:string,gradeSeparated?:string,oneway?:boolean}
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
}
type MotorSeg = {id:number,cls?:string,street?:string,ax:number,az:number,bx:number,bz:number,dx:number,dz:number,len:number,halfW:number,active:boolean}
const MOTOR_CLEARANCE=.45
const MEDIAN_HALF_SPAN=10
const WALK_MIN_LEN=2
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
  nearSolids=(x:number,z:number,visit:(actor:Actor)=>void)=>{
    const col=Math.floor(x/16),row=Math.floor(z/16)
    for(let east=col-1;east<=col+1;east++)for(let south=row-1;south<=row+1;south++){
      const bin=this.obstacles.get(east*65536+south)
      if(bin)for(const item of bin)if('kind' in item&&item.kind!=='person'&&!item.knock&&Math.abs(item.x-x)<10&&Math.abs(item.z-z)<10)visit(item)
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
  /** What stands in this actor's way: the player's vehicle, or one left on its lane. */
  private findStanding(actor:Actor,frame:Frame):{blocker:Blocker,span:Span}|undefined{
    const {track}=actor
    let found:{blocker:Blocker,span:Span}|undefined
    const consider=(blocker:Blocker)=>{
      if(Math.abs(blocker.y-actor.y)>2)return
      const span=spanOf(blocker,actor.x,actor.z,frame)
      const gap=span.along-span.halfAlong-actor.halfLength
      if(span.along<0||gap>NOTICE||gap<-.5||Math.abs(span.side)>=span.halfSide+actor.halfWidth+.15)return
      if(!found||span.along<found.span.along)found={blocker,span}
    }
    if(this.standing)consider(this.standing)
    if(pickups.hasNearby(actor.x,actor.z)||pickups.hasNearby(actor.x+frame.dx*16,actor.z+frame.dz*16))for(const {solid} of this.parkingHits(track,false))consider(solid)
    return found
  }
  /** Looks for a free way around a standing vehicle and returns the span to steer by while one is being passed. */
  private steerAround(actor:Actor,frame:Frame):Span|undefined{
    const pass=actor.overtake
    if(pass){
      const span=spanOf(pass.blocker,actor.x,actor.z,frame)
      const gone=pass.blocker!==this.standing&&!pickups.hasNearby(pass.blocker.x,pass.blocker.z)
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
      const track:Track={...lane,start,end,length,dx:(end.x-start.x)/length,dz:(end.z-start.z)/length,yaw:Math.atan2(end.x-start.x,end.z-start.z),walk,virtual,sourceLaneId,surfaceState:walk?'pending':'ok'}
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
    this.buildPedestrianSignalIndex(graph,nodes)
    this.linkCorridors()
    if(this.walkGraphEnabled){
      this.buildWalkGraphTracks(graph.walks??[],graph.lanes,nodes,add)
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
    actor.x=track.start.x+track.dx*dist-track.dz*totalOffset
    actor.z=track.start.z+track.dz*dist+track.dx*totalOffset
    if(actor.kind!=='person'&&track.nearQuietZone&&!track.inQuietZone&&this.isPointQuiet(actor.x,actor.z)){
      actor.dodge=0
      if(actor.encroachOffset)actor.encroachOffset=0
      const baseOff=track.offset+(actor.wrongWay?WRONG_WAY_LATERAL_OFFSET:0)
      actor.x=track.start.x+track.dx*dist-track.dz*baseOff
      actor.z=track.start.z+track.dz*dist+track.dx*baseOff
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
          const [cx,cz]=clampOutsideShizijieNoPedZone(actor.x,actor.z,.3)
          actor.x=cx;actor.z=cz
        }
      }
    }
    const pose=track.floor?contactPose(track,dist,undefined,undefined,undefined,actor.dodge+encroachLat+(actor.wrongWay?WRONG_WAY_LATERAL_OFFSET:0)):undefined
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
    actor.yaw=actor.wrongWay?Math.atan2(-track.dx,-track.dz):track.yaw
  }
  /** Light a lane sees at its end node. Arithmetic lives in `SignalPlan`; this only picks the time. */
  phase(track:{id:number,to:number},time=this.time+this.signalShift):'green'|'red'|'yellow'{
    return this.signalPlan.color(track.to,track.id,time)??(this.signal.has(track.to)?'red':'green')
  }
  green(track:{id:number,to:number},time=this.time+this.signalShift){
    return this.phase(track,time)==='green'
  }
  private collectCandidates(tracks:readonly Track[],camera:Position,searchRadius=200){
    const candidates:{track:Track,min:number,max:number,end:number}[]=[]
    let availableLength=0
    for(const track of tracks){
      if(!this.usable(track)||track.walk&&!this.roams(track))continue
      const dx=camera.x-track.start.x+track.dz*track.offset,dz=camera.z-track.start.z-track.dx*track.offset
      const center=dx*track.dx+dz*track.dz,span=Math.sqrt(searchRadius**2-(dx*track.dz-dz*track.dx)**2)
      const min=Math.max(0,center-span),max=Math.min(track.length,center+span)
      if(max>min){availableLength+=max-min;candidates.push({track,min,max,end:availableLength})}
    }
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
    if(this.actors.some(other=>distanceSq(other,actor)<minSpacing**2))return null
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
    actorOwners.set(actor,this)
    this.actors.push(actor)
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
      const tideNow=sampleCityTide(this.cityHour,this.cityWeather,'commercial')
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
    let budget=hl?2:(warm?48:8)
    if(!dutyOnly){
      const canSpawn=budget>0&&this.actors.length<this.actorLimit
      const needSoftRetire=this.cityFlowEnabled&&this.time>=this.nextSoftRetireAt&&!warm
      if(canSpawn||needSoftRetire){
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
          orderedStreets=[]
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
            orderedStreets.push({street,group,motorDesired:q.motorTarget,pedDesired:q.pedTarget,priority:q.priority})
          }
          orderedStreets.sort((a,b)=>b.priority-a.priority)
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
                const walkPool=this.collectCandidates(group.walk,camera)
                for(let count=existing,attempt=0;walkPool.candidates.length&&count<desired&&attempt<24&&budget>0&&this.actors.length<this.actorLimit;attempt++){
                  if(this.trySpawnFromPool(walkPool,'person',camera,hiddenSpawn)){count++;budget--}
                }
                continue
              }
              if(!group.motor.length)continue
              const motorPool=this.collectCandidates(group.motor,camera)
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
        // Gentle ebb-tide retirement: runs even at full actorLimit, rate-limited to at most 1 off-screen/far actor every 1.5s,
        // and never touches any actor in an active duty interaction/citation state.
        if(needSoftRetire&&orderedStreets){
          this.nextSoftRetireAt=this.time+1.5
          const targetByKey=new Map<string,number>()
          for(let s=0;s<orderedStreets.length;s++){
            const entry=orderedStreets[s]
            targetByKey.set(entry.street+':false',entry.motorDesired)
            targetByKey.set(entry.street+':true',entry.pedDesired)
          }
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
    for(let i=0;i<this.activeObstacleBins.length;i++){
      const bin=this.activeObstacleBins[i]
      bin.length=0
      this.obstaclePool.push(bin)
    }
    this.activeObstacleBins.length=0
    this.obstacles.clear()
    for(let i=0;i<this.actors.length;i++){
      const actor=this.actors[i]
      if(hasQueues)liveActors.add(actor)
      if(hasJunctions&&actor.kind!=='person'&&actor.dist<6&&this.junctions.has(actor.track.from)&&!occupiedJunctions.has(actor.track.from))occupiedJunctions.set(actor.track.from,actor)
      this.insertObstacle(actor)
    }
    this.watchVehicle(vehicle,dt)
    if(vehicle)this.insertObstacle(vehicle)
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
        while(actor?.waitingFor&&!actor.leaving&&this.time-(actor.waitingSince??this.time)>=6){
          if(chain.has(actor)){
            if(hl){
              for(const member of chain){
                member.ghostPassUntil=this.time+4.0
                member.waitingFor=undefined
                member.waitingSince=undefined
              }
            }
            else actor.leaving=true
            break
          }
          if(visited.has(actor))break
          visited.add(actor);chain.add(actor);actor=actor.waitingFor
        }
      }
      const starved=this.starvedActors;starved.length=0
      for(let i=0;i<this.actors.length;i++){
        const actor=this.actors[i]
        if(actor.kind!=='person'&&!actor.leaving&&actor.waitingFor&&
          actor.waitingFor.waitingSince===undefined&&!actor.waitingFor.leaving&&this.green(actor.track)&&
          this.time-(actor.waitingSince??this.time)>=18){
          starved.push(actor)
        }
      }
      for(let i=0;i<starved.length;i++){
        const actor=starved[i]
        if(hl){actor.ghostPassUntil=this.time+4.0;actor.waitingFor=undefined;actor.waitingSince=undefined}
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
      let {track}=actor;const person=actor.kind==='person'
      const previousBlocker=actor.waitingFor
      actor.waitingFor=undefined
      if(person)actor.waitingForSignal=false
      let waitingSignalYaw:number|undefined
      if(actor.pendingRecycle){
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
      // Thrown by the player's car: `stepKnock` moves it, frame by frame.
      if(actor.knock){actor.speed=0;return}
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
      if(!person&&this.hasParkingHitInRange(track,actor.dist-2,actor.dist+28)){
        const options=this.adjacent(track),next=options.find(lane=>!this.actors.some(other=>other!==actor&&other.track===lane&&Math.abs(other.dist-actor.dist)<10))
        if(next){actor.dodge+=track.offset-next.offset;actor.track=track=next}
        else if(!options.length&&!visible?.(actor)&&!this.dutyConfig.hiddenLifecycle){actor.leaving=true;return}
      }
      actor.scale=Math.min(1,actor.scale+dt/.4)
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
      let accelRate=2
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
      const frame:Frame|undefined=around?{x:actor.x,z:actor.z,dx:track.dx,dz:track.dz,reverse}:undefined
      const passing=frame&&this.steerAround(actor,frame)
      if(passing&&passing.along-passing.halfAlong-actor.halfLength<14){
        const slow=actor.kind==='car'?3.6:3.2
        desiredSpeed=actor.speed>slow?Math.max(slow,actor.speed-5*dt):Math.min(slow,desiredSpeed)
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
      let sideways=0
      if(passing&&actor.overtake){
        const shift=passing.side+actor.overtake.side*(passing.halfSide+actor.halfWidth+SIDE_ROOM)
        const step=Math.min(1.9,.35+.5*actor.speed)*dt
        sideways=Math.max(-step,Math.min(step,shift))
        actor.dodge+=sideways
        // Not clear of it yet: creep up to it, never into it.
        if(Math.abs(shift)>SIDE_ROOM-.1)advance=Math.min(advance,Math.max(0,passing.along-passing.halfAlong-actor.halfLength-.5))
      }else if(!person&&actor.dutyState!=='fleeing'&&actor.dutyState!=='halted'&&actor.dutyState!=='pulled_over'&&actor.speed>.05)actor.dodge*=decay
      let minX:number,maxX:number,minZ:number,maxZ:number
      if(person){
        minX=actor.x-4.2;maxX=actor.x+4.2;minZ=actor.z-4.2;maxZ=actor.z+4.2
      }else{
        const lookAhead=actor.speed>3?14:7
        const endX=actor.x+dirX*lookAhead,endZ=actor.z+dirZ*lookAhead
        minX=(actor.x<endX?actor.x:endX)-2.5;maxX=(actor.x>endX?actor.x:endX)+2.5
        minZ=(actor.z<endZ?actor.z:endZ)-2.5;maxZ=(actor.z>endZ?actor.z:endZ)+2.5
      }
      const left=Math.floor(minX/16),right=Math.floor(maxX/16),top=Math.floor(minZ/16),bottom=Math.floor(maxZ/16)
      const hasRedLightViol=!person&&actorHasViolation(actor,'red_light_run')
      let crossTrafficBlocked=false
      nearby:for(let col=left;col<=right;col++)for(let row=top;row<=bottom;row++){
        const bin=obstacles.get(col*65536+row)
        if(!bin)continue
        for(let index=0;index<bin.length;index++){
        const other=bin[index]
        if(other===actor||(actor.overtake&&other===actor.overtake.blocker)||other.x<minX||other.x>maxX||other.z<minZ||other.z>maxZ||Math.abs(other.y-actor.y)>2)continue
        const dx=other.x-actor.x,dz=other.z-actor.z
        const ahead=dx*dirX+dz*dirZ,lateral=Math.abs(dx*dirZ-dz*dirX)
        if(person){
          if('kind' in other && other.kind==='person'){
            const alignment=track.dx*other.track.dx+track.dz*other.track.dz
            if(lateral>1||Math.abs(alignment)<.8||ahead>4||ahead< -4)continue
            if(alignment<0){if(ahead> -1)keepRight=true}
            else {
              const faster=maxSpeed>(other.pace??1.4)
              if(faster&&ahead> -1.2)passLeft=true
              if(!faster&&ahead<1.2)keepRight=true
            }
            if(ahead>0&&(lateral<.48||alignment>0&&narrow?.singleFile)&&!(squeeze&&alignment<0&&lateral>=.45)){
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
          if(track.painted&&otherNpcVeh&&other.speed<=.25){
            // Stopped vehicle behind stop line must not freeze a pedestrian already clearing a green crosswalk.
            if(ahead>-.3&&ahead<2.2&&lateral<other.halfWidth+.65){
              advance=0;actor.waitingFor=other;break nearby
            }
            continue
          }
          if(distanceSq<1.44){actor.down=2;advance=0;if('kind' in other)actor.waitingFor=other;break nearby}
          if(distanceSq<16){
            advance=0;if('kind' in other)actor.waitingFor=other;break nearby
          }
        }else{
          const otherIsNpc='kind' in other
          // Pedestrians waiting at the curb for a red/yellow crossing signal do not block moving carriageway traffic.
          if(otherIsNpc&&other.kind==='person'&&other.waitingForSignal&&!other.track.painted)continue
          const otherIsCar=otherIsNpc&&other.kind==='car'
          if(hasRedLightViol&&otherIsCar&&ahead>0&&ahead<4.2&&lateral<2.5){
            crossTrafficBlocked=true
          }
          const oppositeScooters=actor.kind==='scooter'&&otherIsNpc&&other.kind==='scooter'&&Boolean(other.wrongWay)!==reverse
          const minLat=oppositeScooters?.42:(actor.kind==='scooter'||(otherIsNpc&&other.kind==='scooter'))?(actor.kind==='car'||otherIsCar?1.25:.95):1.8
          let ghostActive=actor.ghostPassUntil!==undefined&&this.time<actor.ghostPassUntil
          if(ahead>0&&lateral<minLat&&!ghostActive){
            const headOn=otherIsNpc&&other.kind!=='person'&&(
              Boolean(other.wrongWay)!==reverse||
              ((other.wrongWay?-other.track.dx:other.track.dx)*dirX+(other.wrongWay?-other.track.dz:other.track.dz)*dirZ)<-0.2
            )
            const headOnStuck=headOn&&actor.waitingSince!==undefined&&this.time-actor.waitingSince>=2.5
            const encroachYield=otherIsNpc&&actor.laneCompliant===false&&actor.waitingSince!==undefined&&this.time-actor.waitingSince>=3.0&&
              (headOn||!this.signal.has(track.to)||this.phase(track)==='green')
            if(headOnStuck||encroachYield){
              actor.ghostPassUntil=Math.max(actor.ghostPassUntil??0,this.time+2.4)
              actor.waitingFor=undefined
              actor.waitingSince=undefined
              ghostActive=true
            }
          }
          if(!ghostActive&&ahead>0&&lateral<minLat){
            const stopGap=other===this.standing?Math.min(WAIT_GAP,Math.max(5,ahead)):actor.kind==='scooter'&&!otherIsCar?2.8:5
            // Standing in a queue: follow when the one in front has really moved off, not at every centimetre.
            const queued=actor.speed<.05&&other===previousBlocker&&otherIsNpc&&other.speed<.3
            const margin=queued&&ahead-stopGap<QUEUE_RESTART_GAP?0:Math.max(0,ahead-stopGap)
            let limit=margin
            if(margin>0&&ahead<=14){
              let leaderSpeed=0
              if(otherIsNpc&&other.kind!=='person'){
                const oDirX=other.wrongWay?-other.track.dx:other.track.dx
                const oDirZ=other.wrongWay?-other.track.dz:other.track.dz
                const align=oDirX*dirX+oDirZ*dirZ
                if(align>=0.2)leaderSpeed=other.speed*align
              }
              const smoothLimit=(leaderSpeed+Math.sqrt(8*margin))*dt
              if(smoothLimit<limit)limit=smoothLimit
            }
            advance=Math.min(advance,limit)
            if(advance<1e-6&&otherIsNpc)actor.waitingFor=other
            if(!advance)break nearby
          }
        }
        }
      }
      if(person){
        const curbBias=actor.encroachmentKind==='pedestrian_jaywalk'&&track.outwardSign?-track.outwardSign*WALK_OFFSET*.65:0
        let target=keepRight?WALK_OFFSET:passLeft?-WALK_OFFSET:curbBias
        // If dodging toward the carriageway side is clamped out, shift outward onto the safe sidewalk side instead.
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
      if(!person&&!reverse&&this.junctions.has(track.to)&&track.length-actor.dist<9){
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
            if(other!==actor&&other.kind!=='person'&&other.track.from===track.to&&other.dist<6){occupied=other;break}
          }
        }
        if(occupied||queue[0]!==actor){
          const gap=Math.max(0,track.length-actor.dist-3)
          if(gap<1e-6)actor.waitingFor=occupied??queue[0]
          advance=Math.min(advance,gap)
        }
      }
      const sigPhase=!person&&!reverse&&this.signal.has(track.to)?this.phase(track):'green'
      const distToLine=Math.max(0,track.length-actor.dist)
      const hasRedLight=actorHasViolation(actor,'red_light_run')
      const runningRed=actor.kind==='scooter'&&!reverse&&hasRedLight&&!actor.cited&&this.signal.has(track.to)&&sigPhase==='red'&&!crossTrafficBlocked
      if(!person&&!reverse&&sigPhase!=='green'){
        if(runningRed){
          if(distToLine<=6)actor.redLightActive=true
        }else{
          const gap=Math.max(0,track.length-actor.dist-1)
          const limit=gap<=22?Math.min(gap,Math.sqrt(7*gap)*dt):gap
          if(advance>gap)this.stopped++
          advance=Math.min(advance,limit)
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
      const prevWaitingSince=actor.waitingSince
      if(advance>=dt*.05)actor.waitingSince=undefined
      else actor.waitingSince??=this.time
      if(actor.backing&&narrow?.back)advance=-Math.min(.6*dt,narrow.back)
      actor.speed=Math.abs(advance)/dt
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
          const next={x:nextX,y:actor.y,z:nextZ}
          const yaw=reverse?Math.atan2(-track.dx,-track.dz):track.yaw
          if(resolveContact(next,next.y,yaw,actor.halfWidth,actor.halfLength,staticSolids)){
            actor.speed=0
            actor.dist+=reverse?advance:-advance
            actor.waitingSince=prevWaitingSince??this.time
            if(!this.dutyConfig.hiddenLifecycle&&!visible?.(actor)&&this.time-actor.waitingSince>=8){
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
          !prev.walk&&prev.kind==='nonmotor'&&this.usable(prev)&&prev.from!==track.to&&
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
          actor.speed=0;actor.leaving=!visible?.(actor);return
        }
        const sameStreetIn=track.street?incoming.filter(prev=>prev.street===track.street):incoming
        const inBase=sameStreetIn.length?sameStreetIn:incoming
        const straight=inBase.filter(prev=>prev.dx*track.dx+prev.dz*track.dz>.7)
        const pool=straight.length?straight:inBase
        actor.track=pool[Math.floor(this.random()*pool.length)]
        actor.dist=actor.track.length
        this.transitions++
      }else if(!reverse&&actor.dist>=track.length){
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
            if(tier>bestTier)continue
            if(!this.usable(next)||this.hasParkingHitInRange(next,-Infinity,12))continue
            if(tier<bestTier){bestTier=tier;choices.length=0}
            choices.push(next)
          }
        }
        if(!choices.length){
          actor.dist=track.length
          this.position(actor)
          if(this.dutyConfig.hiddenLifecycle){
            actor.pendingRecycle=true
            actor.recycleHeadingX=track.dx
            actor.recycleHeadingZ=track.dz
            actor.recycleSpeed=Math.max(5.5,actor.speed||7)
            return
          }
          actor.speed=0;actor.leaving=!visible?.(actor);return
        }
        if(this.signal.has(track.to)){
          this.crossed++
          if(!runningRed)this.onCross?.(track,this.time)
          if(runningRed){
            actor.redLightActive=true
            actor.redLightTrailDist=0
          }
        }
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
          actor.track=best
        }else{
          actor.track=choices[Math.floor(this.random()*choices.length)]
        }
        actor.dist=0;this.transitions++
        // Mid-swerve: the next lane may sit further aside, the vehicle must not jump with it.
        if(actor.overtake)actor.dodge=Math.max(-4.2,Math.min(4.2,actor.dodge+track.offset-actor.track.offset))
        if(!this.occupiedJunctions.has(actor.track.from))this.occupiedJunctions.set(actor.track.from,actor)
      }
      this.position(actor)
      // Point the nose where it is going while it swerves.
      if(sideways&&advance>1e-4&&actor.track===track)actor.yaw=Math.atan2(dirX*advance-track.dz*Math.max(-.6*advance,Math.min(.6*advance,sideways)),dirZ*advance+track.dx*Math.max(-.6*advance,Math.min(.6*advance,sideways)))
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
