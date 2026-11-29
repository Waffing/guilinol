// 地图上的建筑块（IDOK-620）：atlas.bin 有体积上限，全城只留了几百个大建筑；
// 远景楼群 distant-buildings.bin 本来就会下载，每 48 m 一格有一栋最大的楼，正好当建筑图标用。
import {fetchAsset} from '../world'

const CELL = 512
export interface BuildingMarks {draw(g:CanvasRenderingContext2D, x0:number, z0:number, x1:number, z1:number, outline:boolean):void}

export async function loadBuildingMarks(file:string):Promise<BuildingMarks> {
  const data = await fetchAsset(file)
  const rows = new Int16Array(await new Response(new Blob([data]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer())
  const grid = new Map<string,Path2D>()
  for(let i=0;i+6<rows.length;i+=7) {
    // 记录是外接框，斜着的楼会偏大：收一点，别压到路上。
    const x = rows[i], z = rows[i+1], w = Math.min(90,rows[i+4]*.82), d = Math.min(90,rows[i+5]*.82)
    const key = `${Math.floor(x/CELL)},${Math.floor(z/CELL)}`
    let path = grid.get(key); if(!path) grid.set(key,path = new Path2D())
    path.rect(x-w/2,z-d/2,w,d)
  }
  return {draw(g,x0,z0,x1,z1,outline) {
    for(let cx=Math.floor((x0-60)/CELL);cx<=Math.floor((x1+60)/CELL);cx++) for(let cz=Math.floor((z0-60)/CELL);cz<=Math.floor((z1+60)/CELL);cz++) {
      const path = grid.get(`${cx},${cz}`); if(path) {g.fill(path); if(outline) g.stroke(path)}
    }
  }}
}
