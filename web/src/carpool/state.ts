// 共乘状态（IDOK-839）：座位由联机服务裁定，这里只存最后一次通知。net.ts 写，carpool/index.ts 读；
// 不引用 three，也不引用按需加载的 net-players。
export interface SeatPerson {id:string;uid:number;name:string}
export interface RideVehicle {id:string;mode:'bike'|'car';k:string;p:number;locked:boolean;x:number;y:number;z:number;yaw:number;seats:(SeatPerson|null)[]}
export interface ParkSpot {p:number;x:number;y:number;z:number;yaw:number}
export interface RidePacket {v:RideVehicle|null;seat?:number;reason?:string;handed?:boolean;park?:ParkSpot}
export interface RideState {vehicle:RideVehicle;seat:number}

let current:RideState|null=null
let sender:((packet:object)=>void)|undefined
const listeners=new Set<(next:RideState|null,packet:RidePacket)=>void>()

export const ride=()=>current
/** 坐在乘客位（或正在接手驾驶位）：位置由载具决定，不由自己走。 */
export const isPassenger=()=>document.body.dataset.carpool==='passenger'
export function bindRide(send?:(packet:object)=>void){sender=send}
export function rideOp(op:'join'|'leave'|'seat'|'lock'|'kick',extra:object={}){sender?.({t:'ride',op,...extra})}
export function onRide(fn:(next:RideState|null,packet:RidePacket)=>void){listeners.add(fn);return ()=>{listeners.delete(fn)}}
export function receiveRide(packet:RidePacket){
  current=packet.v?{vehicle:packet.v,seat:packet.seat??0}:null
  for(const fn of listeners)fn(current,packet)
}
export function clearRide(reason='offline'){if(current||isPassenger())receiveRide({v:null,reason})}

export const SEAT_LABEL:Record<'bike'|'car',string[]>={bike:['驾驶','后座'],car:['驾驶','副驾','后排左','后排右']}
export const REASONS:Record<string,string>={
  gone:'这辆车已经不在了',busy:'现在不能上车',locked:'车主锁了车门',moving:'车速太快，等车停稳',far:'离车太远',full:'没有空座了',
  taken:'这个座位有人',driving:'你正在驾驶',driver_only:'只有驾驶员可以操作',rate:'操作太快了',
  driver_left:'驾驶员下车了',kicked:'驾驶员请你下车',crash:'摔车了，你被甩下车',claim_timeout:'没能接手驾驶位',offline:'联机断开，已下车',
}
