/** 地图上的公交站与线路（IDOK-811）：数据与行车用的是同一份 routes-data.json。 */
import routesJson from '../bus/routes-data.json'
import type {BakedBusDataset, BakedBusRoute} from '../bus/types'

export const busRoutes = (routesJson as unknown as BakedBusDataset).routes
export interface BusMapStop {id:number; name:string; x:number; z:number; routes:readonly BakedBusRoute[]}

/** 一块站牌一个点；同一站牌上停靠的线路按线路号排。 */
export const busMapStops:readonly BusMapStop[] = (()=>{
  const byId = new Map<number,{id:number,name:string,x:number,z:number,routes:BakedBusRoute[]}>()
  for(const route of busRoutes) for(const stop of route.stops) {
    let entry = byId.get(stop.stopId)
    if(!entry) byId.set(stop.stopId,entry = {id:stop.stopId,name:stop.name,x:stop.poleX,z:stop.poleZ,routes:[]})
    if(!entry.routes.includes(route)) entry.routes.push(route)
  }
  for(const entry of byId.values()) entry.routes.sort((a,b)=>a.id.localeCompare(b.id,'en',{numeric:true}))
  return [...byId.values()]
})()

const paths = new Map<string,Path2D>()
/** 世界坐标（x,z）下的整圈行车线。 */
export function busRoutePath(route:BakedBusRoute):Path2D {
  let path = paths.get(route.id)
  if(!path) {
    path = new Path2D(); const p = route.points
    path.moveTo(p[0],p[2]); for(let i=3;i+2<p.length;i+=3) path.lineTo(p[i],p[i+2]); path.closePath()
    paths.set(route.id,path)
  }
  return path
}

export function drawBusMark(g:CanvasRenderingContext2D, x:number, y:number, s:number, fill:string, line:string, selected:boolean) {
  g.save(); g.translate(x,y)
  if(selected) {g.globalAlpha = .3; g.fillStyle = fill; g.beginPath(); g.arc(0,0,s*.95,0,Math.PI*2); g.fill(); g.globalAlpha = 1}
  g.fillStyle = fill; g.strokeStyle = line; g.lineWidth = Math.max(.8,s*.09)
  g.beginPath(); g.roundRect(-s/2,-s/2,s,s,s*.28); g.fill(); g.stroke()
  if(s>=10) {
    // 车头：车身、前窗、两只灯
    const u = s/16; g.fillStyle = line
    g.beginPath(); g.roundRect(-4.6*u,-5.2*u,9.2*u,9.4*u,1.7*u); g.fill()
    g.fillRect(-3.9*u,3.6*u,2*u,2*u); g.fillRect(1.9*u,3.6*u,2*u,2*u)
    g.fillStyle = fill; g.fillRect(-3.4*u,-3.6*u,6.8*u,3.9*u)
    g.beginPath(); g.arc(-2.6*u,2.3*u,.85*u,0,Math.PI*2); g.arc(2.6*u,2.3*u,.85*u,0,Math.PI*2); g.fill()
  }
  g.restore()
}
