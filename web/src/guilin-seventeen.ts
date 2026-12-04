// No.17 Middle School (OSM way/683286833; IDOK-895). The packed world scattered generic trees over the courts
// and through the blocks before the campus was modelled; the model plants its own.

// Campus outline in world metres, 0.8 m inside the mapped wall.
const RING:readonly (readonly [number,number])[]=[
  [-2704.3,1300.2],[-2711.9,1306.8],[-2711.1,1374.8],[-2712.2,1413.2],[-2714.9,1453.2],[-2722.8,1490.5],[-2700.0,1492.1],[-2700.0,1527.2],[-2596.4,1527.3],[-2595.0,1431.9],[-2599.4,1294.7],
]

export function inGuilinSeventeen(x:number,z:number){
  if(x<-2723||x>-2594||z<1293||z>1528)return false
  let inside=false
  for(let i=0,j=RING.length-1;i<RING.length;j=i++){
    const [ax,az]=RING[i]!,[bx,bz]=RING[j]!
    if(az>z!==bz>z&&x<(bx-ax)*(z-az)/(bz-az)+ax)inside=!inside
  }
  return inside
}
