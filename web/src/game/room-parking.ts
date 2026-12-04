import {getState} from './state'
import {getPlayMode} from './play-mode'
import {parkingOf} from './bike-location'

export interface RoomBike {id:string; model:string; x:number; y:number; z:number; yaw:number}
export let nearbyParking:readonly RoomBike[]=[]
export function receiveParking(next:RoomBike[]){nearbyParking=next}
export let parkingUid=0
export function setParkingUid(uid:number){parkingUid=uid;receiveParking([])}
export function myParking(ridingId?:string){
  if(getPlayMode()!=='solo')return []
  return Object.values(getState().garage.vehicles).flatMap(vehicle=>{
    const pose=parkingOf(vehicle)
    return pose && ridingId!==`own:${parkingUid}:${vehicle.id}` ? [{id:vehicle.id,model:vehicle.modelId,...pose}] : []
  })
}
