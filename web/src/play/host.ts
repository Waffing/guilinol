import type * as THREE from 'three'
import type {Manifest} from '../world'
import type {Stream} from '../stream'
import type {Weather} from '../look/time'

// What the sightseeing layer (M4) needs from the viewer. main.ts builds it; play/* never reaches into main.
export interface Walker {
  active:boolean; yaw:number; position:THREE.Vector3
  hold(on:boolean):void; face(yaw:number,pitch?:number):void; showFigure(on:boolean):void
  /** Right-hand attachment point for hand-held gear (IDOK-182). */
  handAnchor?():THREE.Object3D
  /** Ground/height probe under the player (IDOK-215 无人机 placement). */
  probe?():{surfaceY?:number; foot?:number; renderY?:number}
  /** Raise/relax the right arm while a camera is equipped (IDOK-188). */
  setCameraHold?(on:boolean,pose?:{aim?:{forward?:number;up?:number;side?:number}}):void
  /** The walk-mode emote wheel, reused by the photo mode 「动作」 key (IDOK-226). */
  emotes?:{open(focus?:boolean):void; close():void; readonly shown:boolean; readonly ready:boolean}
  /** Solid world at a point (drone avoidance + crash detection, IDOK-529). */
  blockedAt?(x:number,y:number,z:number):boolean
  /** Water surface height at x/z, or null on dry land (IDOK-529). */
  waterAt?(x:number,z:number):number|null
  /** 联机客户端（IDOK-613：无人机挂真人要先征得对方同意）。 */
  net?:{send:(packet:object)=>void;status:()=>{state:string};me?:()=>{id:string;uid:number;name:string};list?:()=>{uid?:number;name:string}[]}
  /** 运载无人机把「我自己」吊在机腹下：每帧把步行角色搬到指定脚底坐标；null = 结束运载。 */
  carry?(at:{x:number;y:number;z:number}|null):void
}
export interface Clock {
  hour:number; weather:Weather; flowing:boolean; rate:number; goal:number|null
  /** IDOK-502: true while the hour follows the全服 clock; a local preview sets it false. */
  world:boolean
  /** ms time constant for easing into a new weather (manual picks use ~1.2 s, a world change ~12 s). */
  blendMs:number
  /** True while connected/connecting to the multiplayer server — the panel is read-only then. */
  readonly linked?:boolean
  /** True when a capture anchor (`?time=` / `?verify` / `?weather=`) owns the clock. */
  readonly anchored?:boolean
  set(hour:number,weather?:Weather):void
}
export interface Host {
  captureView():Promise<{view:import('../../../lib/feedback-contract').FeedbackView;shot:Blob}>
  setView(view:unknown):Promise<void>
  /** Camera pose + target as a FeedbackView, without the screenshot (IDOK-105 saver). */
  lastView():Promise<import('../../../lib/feedback-contract').FeedbackView>
  scene:THREE.Scene; camera:THREE.PerspectiveCamera; renderer:THREE.WebGLRenderer
  manifest:Manifest; stream:Stream; peaks:THREE.Group; clock:Clock
  walker():Walker|undefined
  /** Walk mode at x/z (searches nearby for footing). Loads the walker on first use. */
  walkTo(x:number,z:number,yaw:number,reason:string,name?:string):Promise<boolean>
  /** Leave walk mode; flight controls are suspended while `cinema` is on. */
  fly():void
  cinema:boolean
  /** Render one frame (mirror + scene) right now, for the shutter. */
  draw():void
  refreshMode():void
}
