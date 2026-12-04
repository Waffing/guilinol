import {decodeFrame} from './pose-wire.mjs'
self.onmessage=({data}:{data:ArrayBuffer})=>{
  try {self.postMessage(decodeFrame(data))} catch {self.postMessage(null)}
}
