export const FRAME_MAX:number, BYTE_MAX:number, COUNT_MAX:number
export class FrameQueue<T> {items:{data:T,size:number}[]; bytes:number; put(data:T,size:number):boolean; shift():T|undefined}
export function decodeFrame(buffer:ArrayBuffer):{sampleTick:number,players:(import('./net-players').Pose & {id:string})[]}
