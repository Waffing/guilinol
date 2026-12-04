type SurfaceEdge = [number,number,number,number]
type Corner = [number,number]
export function fitCollectorFoot(x:number,z:number,yaw:number,positions:readonly number[],offsets:number[],
  side:(first:Corner,second:Corner,firstY:number,secondY:number,top:number)=>void){
  const corners:Corner[]=[[-.1,-.1],[-.1,.1],[.1,.1],[.1,-.1]].map(([east,south])=>
    [x+east*Math.cos(yaw)+south*Math.sin(yaw),z-east*Math.sin(yaw)+south*Math.cos(yaw)])
  const spans:{first:Corner;second:Corner;firstY:number;secondY:number}[]=[]
  for(const [index,start] of corners.entries()){
    const end=corners[(index+1)%4],edges:SurfaceEdge[]=[]
    for(const offset of offsets){
      const ax=positions[offset],az=positions[offset+2],dx=positions[offset+3]-ax,dz=positions[offset+5]-az
      const ex=positions[offset+6]-ax,ez=positions[offset+8]-az,det=dx*ez-dz*ex
      if(Math.abs(det)<1e-10)continue
      const bary=([east,south]:Corner)=>[((east-ax)*ez-(south-az)*ex)/det,(dx*(south-az)-dz*(east-ax))/det]
      const [u,v]=bary(start),[s,t]=bary(end)
      let lo=0,hi=1
      for(const [first,last] of [[u,s],[v,t],[1-u-v,1-s-t]]){
        if(first<0 && last<0){hi=-1;break}
        if(first<0)lo=Math.max(lo,first/(first-last))
        if(last<0)hi=Math.min(hi,first/(first-last))
      }
      if(hi<=lo+1e-9)continue
      const first=positions[offset+1]+u*(positions[offset+4]-positions[offset+1])+v*(positions[offset+7]-positions[offset+1])
      const slope=(s-u)*(positions[offset+4]-positions[offset+1])+(t-v)*(positions[offset+7]-positions[offset+1])
      edges.push([lo,hi,first,slope])
    }
    const breaks=new Set([0,1,...edges.flatMap(([lo,hi])=>[lo,hi])])
    for(const [index,left] of edges.entries())for(const right of edges.slice(index+1)){
      const at=(right[2]-left[2])/(left[3]-right[3])
      if(at>Math.max(left[0],right[0])&&at<Math.min(left[1],right[1]))breaks.add(at)
    }
    const ordered=[...breaks].sort((a,b)=>a-b)
    const point=(at:number):Corner=>[start[0]+(end[0]-start[0])*at,start[1]+(end[1]-start[1])*at]
    for(let k=1;k<ordered.length;k++){
      const lo=ordered[k-1],hi=ordered[k],mid=(lo+hi)/2
      if(hi-lo<1e-8)continue
      const edge=edges.filter(([a,b])=>a<=mid&&mid<=b).sort((a,b)=>b[2]-a[2]+mid*(b[3]-a[3]))[0]
      if(!edge)return undefined
      spans.push({first:point(lo),second:point(hi),firstY:edge[2]+lo*edge[3],secondY:edge[2]+hi*edge[3]})
    }
  }
  const top=Math.max(...spans.flatMap(span=>[span.firstY,span.secondY]))
  for(const span of spans)side(span.first,span.second,span.firstY,span.secondY,top)
  return top
}
