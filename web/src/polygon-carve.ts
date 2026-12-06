// Convex polygon clipping shared by tunnels.ts and the 阳桥 deck; no three.js, so the pipeline can run it in Node.
export type Point=[number,number,number]
/** Signed distance-like value; >= 0 is inside. */
export type Plane=(point:Point)=>number
/** Pieces of a polygon left outside every convex cut (planes >= 0 inside), or null when no cut touches it. */
export function carve(poly:Point[],cuts:Plane[][]){
  let pieces=[poly],changed=false
  for(const planes of cuts){
    const remaining:Point[][]=[]
    for(const piece of pieces){
      if(planes.some(plane=>piece.every(p=>plane(p)<=0))){remaining.push(piece);continue}
      let inside=piece
      for(const plane of planes){const outside=clip(inside,p=>-plane(p));if(outside.length>=3)remaining.push(outside);inside=clip(inside,plane)}
      changed=true
    }
    pieces=remaining
  }
  return changed?pieces:null
}
export function clip(poly:Point[],plane:Plane){
  const result:Point[]=[]
  for(let index=0;index<poly.length;index++){
    const a=poly[index],b=poly[(index+1)%poly.length],da=plane(a),db=plane(b)
    if(da>=0)result.push(a)
    if((da<0)!==(db<0))result.push(a.map((value,k)=>value+(b[k]-value)*da/(da-db)) as Point)
  }
  return result
}
export function fan(poly:Point[],out:number[]){for(let at=2;at<poly.length;at++)out.push(...poly[0],...poly[at-1],...poly[at])}
