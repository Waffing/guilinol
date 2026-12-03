// Zhongshan Middle School, north campus (OSM way/978095574; IDOK-668). The packed world scattered generic trees over the
// field and through the blocks before the campus was modelled; the model plants its own.

// Campus outline in world metres, 0.8 m inside the mapped wall.
const RING:readonly (readonly [number,number])[]=[
  [1222.1,-6409.2],[1207.7,-6402.4],[1146.1,-6236.1],[1152.5,-6226],[1363.7,-6234.6],[1383.6,-6248.3],[1424.7,-6341.3],
]

export function inZhongshanNorth(x:number,z:number){
  if(x<1146||x>1425||z<-6410||z>-6226)return false
  let inside=false
  for(let i=0,j=RING.length-1;i<RING.length;j=i++){
    const [ax,az]=RING[i]!,[bx,bz]=RING[j]!
    if(az>z!==bz>z&&x<(bx-ax)*(z-az)/(bz-az)+ax)inside=!inside
  }
  return inside
}
