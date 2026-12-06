// 阳桥 deck geometry without three.js: the client runs it on packs that predate the bake, and pipeline/yangqiao_deck.mjs
// runs the same code in Node to write collision element 9 (pipeline/fixes/worker-9-yangqiao-deck.json).
import profile from '../../pipeline/data/landmarks/yangqiao-grade.json'
import channel from '../../pipeline/data/landmarks/yangqiao-channel.json'
import {carve,fan,type Plane,type Point} from './polygon-carve'

type TileOrigin={x:number,z:number}
const mix=(start:number,end:number,fraction:number)=>start+(end-start)*fraction
export const isYangqiaoTile=(tile:TileOrigin)=>tile.z===256&&(tile.x===-1280||tile.x===-1024)

export function openYangqiaoChannel(tile:TileOrigin,bed:Int16Array,water:Int16Array){
  if(!isYangqiaoTile(tile))return
  for(const [east,south,level] of channel.cuts){
    const column:number=(east-tile.x)/4,row:number=(south-tile.z)/4
    if(column<0||column>64||row<0||row>64)continue
    const index=row*65+column
    bed[index]=Math.min(bed[index],level)
    if(bed[index]<channel.waterDm)water[index]=channel.waterDm
  }
}
export function vertex(tile:TileOrigin,row:number,col:number):Point{
  const station=profile.stations[row],fraction=profile.lateral[col]
  const coordinate=(axis:number)=>mix(mix(profile.south[0][axis],profile.south[1][axis],fraction),mix(profile.north[0][axis],profile.north[1][axis],fraction),station)
  return [coordinate(0)-tile.x,profile.levels[row][col],coordinate(1)-tile.z]
}
/** The bridge outline; points with every plane >= 0 lie on the new deck. */
export function yangqiaoOutline(tile:TileOrigin):Plane[]{
  const lastCol=profile.lateral.length-1,lastRow=profile.stations.length-1
  const ring=[vertex(tile,0,0),vertex(tile,0,lastCol),vertex(tile,lastRow,lastCol),vertex(tile,lastRow,0)]
  return ring.map((start,index)=>{const end=ring[(index+1)%4];return point=>(point[0]-start[0])*(end[2]-start[2])-(point[2]-start[2])*(end[0]-start[0])})
}
/** Triangle soup outside the bridge outline (`out` gets the pieces); `each(source, first, end)` sees every source triangle's pieces. */
export function outsideOutline(raw:Float32Array,planes:Plane[],each?:(source:number,first:number,end:number)=>void){
  const out:number[]=[]
  for(let at=0;at<raw.length;at+=9){
    const face=[0,3,6].map(offset=>Array.from(raw.subarray(at+offset,at+offset+3)) as Point)
    const pieces=carve(face,[planes])??[face]
    for(const piece of pieces){const first=out.length/9;fan(piece,out);each?.(at/9,first,out.length/9)}
  }
  return out
}
/** Every graded quad of the new deck, cut to the tile, with its row and band. */
export function gradedFaces(tile:TileOrigin,visit:(piece:Point[],row:number,band:string,firstHalf:boolean)=>void){
  const lastCol=profile.lateral.length-1,lastRow=profile.stations.length-1
  const tileExterior:Plane[][]=[[point=>-point[0]],[point=>point[0]-256]]
  for(let row=0;row<lastRow;row++)for(let col=0;col<lastCol;col++){
    const quad=[vertex(tile,row,col),vertex(tile,row,col+1),vertex(tile,row+1,col+1),vertex(tile,row+1,col)]
    const faces=[[quad[0],quad[1],quad[2]],[quad[0],quad[2],quad[3]]]
    for(const face of faces)for(const piece of carve(face,tileExterior)??[face])visit(piece,row,profile.bands[col],face===faces[0])
  }
}
/** The deck half of the 阳桥 rebuild: the old deck cut away inside the outline plus the graded deck. */
export function yangqiaoDeckFaces(tile:TileOrigin,deck:Float32Array,thin:Set<number>,asphalt:number[]){
  const planes=yangqiaoOutline(tile)
  const oldAsphalt=new Set(asphalt),newAsphalt:number[]=[],newThin=new Set<number>(),pavedTops=new Set<number>(),flushEnds=new Set<number>()
  const result=outsideOutline(deck,planes,(source,first,end)=>{
    for(let index=first;index<end;index++){if(thin.has(source))newThin.add(index);if(oldAsphalt.has(source))newAsphalt.push(index)}
  })
  // The south inlay (yangqiao-deck.ts) only exists on the western tile; its deck row is flush with the marking.
  const inlay=tile.x===-1280
  gradedFaces(tile,(piece,row,band,firstHalf)=>{
    const first=result.length/9;fan(piece,result)
    for(let index=first;index<result.length/9;index++){newThin.add(index);if(band==='asphalt'){
      newAsphalt.push(index);if(row===0&&inlay){pavedTops.add(index);if(firstHalf)flushEnds.add(index*9)}
    }else if(band==='walk')pavedTops.add(index)}
  })
  return {deck:Float32Array.from(result),thin:newThin,asphalt:newAsphalt,pavedTops,flushEnds}
}

export function approachDecor(tile:TileOrigin,decor:number[][]){
  if(!isYangqiaoTile(tile))return decor
  const end=profile.stations.length-1
  const road=profile.bands.indexOf('asphalt')
  const lane=[vertex(tile,0,road),vertex(tile,0,road+1),vertex(tile,end,road+1),vertex(tile,end,road)]
  for(const [near,far] of [[0,3],[1,2]]){
    const dx=lane[far][0]-lane[near][0],dz=lane[far][2]-lane[near][2],scale=10/Math.hypot(dx,dz)
    lane[near][0]-=dx*scale;lane[near][2]-=dz*scale;lane[far][0]+=dx*scale;lane[far][2]+=dz*scale
  }
  return decor.filter(([kind,east,south])=>kind!==1||!lane.every(([ax,,az],index)=>{
    const [bx,,bz]=lane[(index+1)%lane.length]
    return (east/10-ax)*(bz-az)-(south/10-az)*(bx-ax)>=0
  }))
}
