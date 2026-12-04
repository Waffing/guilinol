import {FrameQueue} from './pose-wire.mjs'
import type {Pose} from './net-players'

export function poseChannel(worker:Worker, move:(id:string,pose:Pose)=>void, failed:()=>void) {
  let queue=new FrameQueue<ArrayBuffer>(), busy=false, generation=0, dispatched=0
  function pump(){
    if (busy) return
    const buffer=queue.shift();if (!buffer) return
    busy=true;dispatched=generation
    worker.postMessage(buffer,[buffer])
  }
  worker.onmessage=({data})=>{
    if (!data) {failed();return}
    if (generation===dispatched) for (const pose of data.players) move(pose.id,pose)
    busy=false;pump()
  }
  worker.onerror=failed
  return {
    push(buffer:ArrayBuffer){queue.put(buffer,buffer.byteLength);pump()},
    invalidate(){generation++;queue=new FrameQueue()},
    close(){worker.terminate()},
  }
}
