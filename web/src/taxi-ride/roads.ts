// 龟龟打车（IDOK-840）的道路索引：在 atlas 路网上找最近的可停车点，并沿路取一段折线给车开。
// 纯数据模块（不依赖 three / DOM），node 里可直接测。不建寻路图，开销只有一次网格装箱。
export interface TaxiRoad {n:string; c:number; w:number; b?:1; tunnel?:boolean; p:number[]}
export interface RoadHit {road:number; seg:number; x:number; z:number; dist:number; name:string; width:number}
export interface RoadPath {
  /** x/z interleaved, in driving direction */
  p:number[]
  dist:number[]
  length:number
  /** distance along the path of the stop point */
  stop:number
  width:number
}

const CELL = 64
/** 行人路（class 3）不走车；桥面和隧道里不停车（高度不唯一，也不该在桥上上下客）。 */
export const taxiCanStop = (road:TaxiRoad)=>road.c<=2&&!road.b&&!road.tunnel

export const TAXI_BASE_YUAN = 6, TAXI_BASE_KM = 2, TAXI_MAX_YUAN = 20
/** 起步 ¥6 含 2 公里，之后每公里 ¥1，封顶 ¥20。 */
export function taxiFare(metres:number) {
  return Math.min(TAXI_MAX_YUAN,TAXI_BASE_YUAN+Math.max(0,Math.ceil(metres/1000-TAXI_BASE_KM-1e-6)))
}
/** 路程估算：直线距离 × 1.3，不为一个车费跑全城寻路。 */
export const taxiDistance = (x0:number,z0:number,x1:number,z1:number)=>Math.hypot(x1-x0,z1-z0)*1.3

export function taxiRoads(roads:readonly TaxiRoad[], allowed:(x:number,z:number)=>boolean = ()=>true) {
  const grid = new Map<string,number[]>(), joints = new Map<string,number[]>()
  const push = (map:Map<string,number[]>,key:string,...v:number[])=>{const list = map.get(key); if(list) list.push(...v); else map.set(key,v)}
  roads.forEach((road,r)=>{
    if(road.c>2) return
    const p = road.p
    for(let i=0;i<p.length;i+=2) push(joints,p[i]+','+p[i+1],r,i)
    if(!taxiCanStop(road)) return
    for(let i=0;i+3<p.length;i+=2)
      for(let gx=Math.floor(Math.min(p[i],p[i+2])/CELL);gx<=Math.floor(Math.max(p[i],p[i+2])/CELL);gx++)
        for(let gz=Math.floor(Math.min(p[i+1],p[i+3])/CELL);gz<=Math.floor(Math.max(p[i+1],p[i+3])/CELL);gz++) push(grid,gx+','+gz,r,i)
  })

  function each(x:number,z:number,max:number,visit:(r:number,i:number)=>void) {
    for(let gx=Math.floor((x-max)/CELL);gx<=Math.floor((x+max)/CELL);gx++)
      for(let gz=Math.floor((z-max)/CELL);gz<=Math.floor((z+max)/CELL);gz++) {
        const list = grid.get(gx+','+gz); if(list) for(let k=0;k<list.length;k+=2) visit(list[k],list[k+1])
      }
  }

  function nearest(x:number,z:number,max:number):RoadHit|null {
    let best = max, hit:RoadHit|null = null
    each(x,z,max,(r,i)=>{
      const road = roads[r], p = road.p, dx = p[i+2]-p[i], dz = p[i+3]-p[i+1], n = dx*dx+dz*dz
      if(!n) return
      const t = Math.min(1,Math.max(0,((x-p[i])*dx+(z-p[i+1])*dz)/n)), px = p[i]+dx*t, pz = p[i+1]+dz*t, d = Math.hypot(px-x,pz-z)
      if(d<best&&allowed(px,pz)){best = d; hit = {road:r,seg:i,x:px,z:pz,dist:d,name:road.n,width:road.w}}
    })
    return hit
  }

  /** 分幅道路（同名、平行、相距 5–45 m）：靠右行驶，对向一幅必在左手边。返回 +1 / −1 = 沿折线正 / 反向，0 = 不分幅。 */
  function oneWaySign(hit:RoadHit):-1|0|1 {
    const road = roads[hit.road], p = road.p, i = hit.seg
    if(!road.n) return 0
    const len = Math.hypot(p[i+2]-p[i],p[i+3]-p[i+1]), dx = (p[i+2]-p[i])/len, dz = (p[i+3]-p[i+1])/len
    let best = 45, sign:-1|0|1 = 0
    each(hit.x,hit.z,45,(r,k)=>{
      if(r===hit.road||roads[r].n!==road.n) return
      const q = roads[r].p, ex = q[k+2]-q[k], ez = q[k+3]-q[k+1], m = Math.hypot(ex,ez)
      if(m<8||Math.abs(ex*dx+ez*dz)/m<.94) return
      const t = ((hit.x-q[k])*ex+(hit.z-q[k+1])*ez)/(m*m); if(t<0||t>1) return
      const side = (q[k]+ex*t-hit.x)*-dz+(q[k+1]+ez*t-hit.z)*dx, d = Math.abs(side)
      if(d>=5&&d<best){best = d; sign = side<0?1:-1}
    })
    return sign
  }

  /** 从某条路的一个顶点继续往前走，路尽头接上夹角最小的下一条车行路。 */
  function walk(r:number,i:number,step:-2|2,fromX:number,fromZ:number,metres:number) {
    const out:number[] = []
    let x = fromX, z = fromZ, left = metres
    for(let guard=0;guard<200&&left>0;guard++) {
      const p = roads[r].p
      if(i<0||i>=p.length) {
        const end = i<0?0:p.length-2, px = p[end], pz = p[end+1], prev = end===0?2:end-2
        const hx = px-p[prev], hz = pz-p[prev+1], hn = Math.hypot(hx,hz)||1, list = joints.get(px+','+pz)??[]
        let cos = .5, next:[number,number,-2|2]|null = null
        for(let k=0;k<list.length;k+=2) for(const s of [-2,2] as const) {
          const q = roads[list[k]].p, j = list[k+1]+s; if(list[k]===r||j<0||j>=q.length) continue
          const ex = q[j]-px, ez = q[j+1]-pz, c = (ex*hx+ez*hz)/(hn*(Math.hypot(ex,ez)||1))
          if(c>cos){cos = c; next = [list[k],j,s]}
        }
        if(!next) break
        ;[r,i,step] = next; continue
      }
      const d = Math.hypot(p[i]-x,p[i+1]-z)
      if(d>.05) {
        const t = Math.min(1,left/d)
        x += (p[i]-x)*t; z += (p[i+1]-z)*t; out.push(x,z); left -= d
      }
      i += step
    }
    return out
  }

  /** 经过 hit 的行车折线：先开 `back` 米到停车点，再往前 `ahead` 米。乘客（px,pz）尽量落在右手边。 */
  function path(hit:RoadHit,px:number,pz:number,back:number,ahead:number):RoadPath {
    const p = roads[hit.road].p, i = hit.seg, dx = p[i+2]-p[i], dz = p[i+3]-p[i+1]
    const sign = oneWaySign(hit)||((px-hit.x)*-dz+(pz-hit.z)*dx>=0?1:-1)
    const front = walk(hit.road,sign>0?i+2:i,sign>0?2:-2,hit.x,hit.z,ahead)
    const rear = walk(hit.road,sign>0?i:i+2,sign>0?-2:2,hit.x,hit.z,back)
    const points:number[] = []
    for(let k=rear.length-2;k>=0;k-=2) points.push(rear[k],rear[k+1])
    points.push(hit.x,hit.z,...front)
    const dist = [0]
    for(let k=2;k<points.length;k+=2) dist.push(dist[dist.length-1]+Math.hypot(points[k]-points[k-2],points[k+1]-points[k-1]))
    return {p:points,dist,length:dist[dist.length-1],stop:dist[rear.length/2],width:hit.width}
  }
  return {nearest,path,oneWaySign}
}
export type TaxiRoads = ReturnType<typeof taxiRoads>

/** 折线上 s 米处的点，向行车方向右侧偏 `offset` 米。 */
export function onPath(path:RoadPath,s:number,offset:number,out:{x:number,z:number}) {
  const {p,dist} = path, n = dist.length
  if(n<2){out.x = p[0]; out.z = p[1]; return out}
  let i = 0; while(i<n-2&&dist[i+1]<s) i++
  const l = dist[i+1]-dist[i]||1, t = (s-dist[i])/l, dx = (p[i*2+2]-p[i*2])/l, dz = (p[i*2+3]-p[i*2+1])/l
  out.x = p[i*2]+dx*l*t-dz*offset; out.z = p[i*2+1]+dz*l*t+dx*offset
  return out
}
