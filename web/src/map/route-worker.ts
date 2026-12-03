// IDOK-350: road-graph build + A* off the main thread. The worker fetches atlas.bin itself (HTTP-cached by the
// map), so nothing big crosses postMessage and the ~0.3–1 s graph build never stalls a frame.
import {buildRouteGraph,findRoute,type RouteGraph,type RouteMode,type RouteRoad} from './route'

export type RouteRequest = {id:number; url:string; fx:number; fz:number; tx:number; tz:number; mode:RouteMode}
export type RouteReply = {id:number; route:ReturnType<typeof findRoute>; buildMs:number; searchMs:number; error?:string}

let graph:Promise<{g:RouteGraph,ms:number}>|undefined, reported = false
async function load(url:string) {
  let response = await fetch(url)
  // Same fallback as fetchWorld() in world-url.ts.
  if(response.status===404) response = await fetch(url.replace(/\.[0-9a-f]{8}(?=\.[a-z0-9]+$)/,''))
  if(!response.ok||!response.body) throw Error(`atlas HTTP ${response.status}`)
  const data = await new Response(response.body.pipeThrough(new DecompressionStream('gzip'))).json() as {roads:RouteRoad[]}
  const start = performance.now(), g = buildRouteGraph(data.roads)
  return {g,ms:performance.now()-start}
}
self.onmessage = async (event:MessageEvent<RouteRequest>)=>{
  const q = event.data
  try {
    graph ??= load(q.url)
    const {g,ms:built} = await graph
    // IDOK-619: the graph is built once per worker; later requests (re-plans, mission step targets) report 0
    const ms = reported?0:built; reported = true
    const start = performance.now(), route = findRoute(g,q.fx,q.fz,q.tx,q.tz,q.mode)
    ;(self as unknown as Worker).postMessage({id:q.id,route,buildMs:ms,searchMs:performance.now()-start} satisfies RouteReply)
  } catch(error) {
    graph = undefined; reported = false
    ;(self as unknown as Worker).postMessage({id:q.id,route:null,buildMs:0,searchMs:0,error:String(error)} satisfies RouteReply)
  }
}
