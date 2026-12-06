import profile from '../../pipeline/data/landmarks/yangqiao-grade.json'
import {BufferGeometry,Color,Float32BufferAttribute} from 'three'
import {mergeGeometries} from 'three/addons/utils/BufferGeometryUtils.js'
import {bakedFix} from './baked-fixes'
import {bindStreetSurface} from './streets'
import {carvePaving,fan,type Point} from './tunnels'
import {gradedFaces,isYangqiaoTile,outsideOutline,vertex,yangqiaoDeckFaces,yangqiaoOutline} from './yangqiao-grade'
export {approachDecor,openYangqiaoChannel} from './yangqiao-grade'

const mix=(start:number,end:number,fraction:number)=>start+(end-start)*fraction
function southInlay(tile:{x:number,z:number},road:Float32Array,ground:(x:number,z:number)=>number){
  const col=profile.bands.indexOf('asphalt'),low=profile.lateral[col],high=profile.lateral[col+1]
  const rows=[0,1].map(row=>[vertex(tile,row,col),vertex(tile,row,col+1)])
  const centers=[[.3539,.41535,.499,.505,.57005,.6317],[.377,.44,.499,.505,.565,.628]]
  const yellow=new Color(0xe8bb43),parts:BufferGeometry[]=[]
  const [west,east]=rows[0],edgeTriangles:Float32Array[]=[]
  for(let at=0;at<road.length;at+=9){
    const triangle=road.subarray(at,at+9)
    if([0,2].some(axis=>Math.max(triangle[axis],triangle[axis+3],triangle[axis+6])<Math.min(west[axis],east[axis])||
      Math.min(triangle[axis],triangle[axis+3],triangle[axis+6])>Math.max(west[axis],east[axis])))continue
    edgeTriangles.push(triangle)
  }
  function point(row:number,lateral:number):Point{
    const [left,right]=rows[row],fraction=(lateral-low)/(high-low)
    const pos=left.map((value,index)=>mix(value,right[index],fraction)) as Point
    if(row===1)return pos
    const [x,,z]=pos
    let level=ground(x,z)+.012
    for(const [ax,ay,az,bx,by,bz,cx,cy,cz] of edgeTriangles){
      const det=(bx-ax)*(cz-az)-(bz-az)*(cx-ax)
      if(Math.abs(det)<1e-8)continue
      const u=((x-ax)*(cz-az)-(z-az)*(cx-ax))/det,v=((bx-ax)*(z-az)-(bz-az)*(x-ax))/det
      if(u>=-.0001&&v>=-.0001&&u+v<=1.0001)level=Math.max(level,ay+u*(by-ay)+v*(cy-ay))
    }
    pos[1]=level;return pos
  }
  const edges=centers.map(row=>[low,...row.flatMap((value,index)=>{
    const half=index===2||index===3?.0015:.0016;return [value-half,value+half]
  }),high])
  for(let band=0;band<edges[0].length-1;band++){
    const paint=band%2===1,positions:number[]=[]
    const steps=Math.max(1,Math.ceil((edges[0][band+1]-edges[0][band])*50))
    let ends=edges.map((row,index)=>point(index,row[band]))
    for(let step=1;step<=steps;step++){
      const next=edges.map((row,index)=>point(index,mix(row[band],row[band+1],step/steps)))
      positions.push(...ends[0],...next[0],...next[1],...ends[0],...next[1],...ends[1]);ends=next
    }
    const geom=new BufferGeometry();geom.setAttribute('position',new Float32BufferAttribute(positions,3));bindStreetSurface(geom,paint?'marking':'road')
    geom.setAttribute('aSurface',new Float32BufferAttribute(geom.getAttribute('aSurface').array,1))
    if(band===5||band===7){const color=geom.getAttribute('color');for(let i=0;i<color.count;i++)color.setXYZ(i,yellow.r,yellow.g,yellow.b)}
    parts.push(geom)
  }
  const merged=mergeGeometries(parts)!;parts.forEach(part=>part.dispose());return merged
}

type StreetSoups={sidewalk:Float32Array,road:Float32Array,surface:BufferGeometry|null}
type DeckFaces=ReturnType<typeof yangqiaoDeckFaces>

/** The street half of the 阳桥 rebuild (C class, IDOK-1077): it edits the street worker's output triangles, so it
 * stays in the client. Cuts the street soups and paving at the bridge outline, adds the walk paving on the new
 * deck and, on the western tile, the south inlay whose height follows the road triangles. */
export function yangqiaoStreets(tile:{x:number,z:number},streets:StreetSoups,ground:(x:number,z:number)=>number){
  if(!isYangqiaoTile(tile))return
  const planes=yangqiaoOutline(tile),walkPaving:number[]=[]
  const inlay=tile.x===-1280?southInlay(tile,streets.road,ground):null
  streets.sidewalk=Float32Array.from(outsideOutline(streets.sidewalk,planes));streets.road=Float32Array.from(outsideOutline(streets.road,planes))
  gradedFaces(tile,(piece,_row,band)=>{if(band==='walk')fan(piece,walkPaving)})
  if(streets.surface)streets.surface=carvePaving(streets.surface,[planes])
  if(walkPaving.length){
    const paving=new BufferGeometry()
    paving.setAttribute('position',new Float32BufferAttribute(walkPaving,3));bindStreetSurface(paving,'sidewalk')
    if(streets.surface){
      paving.setAttribute('aSurface',new Float32BufferAttribute(paving.getAttribute('aSurface').array,1))
      const merged=mergeGeometries([streets.surface,paving]);streets.surface.dispose();paving.dispose();streets.surface=merged
    }else streets.surface=paving
  }
  if(inlay&&streets.surface){const merged=mergeGeometries([streets.surface,inlay]);streets.surface.dispose();inlay.dispose();streets.surface=merged}
}

/** Collision element 9 of packs with pipeline/fixes/worker-9-yangqiao-deck.json: the whole deck of the tile after
 * the rebuild (metres, float32 values), thin, asphalt, paved tops and flush ends (vertex offsets). */
export type YangqiaoDeckBake=[number[],number[],number[],number[],number[]]

/** The 阳桥 deck and streets. On baked packs the deck comes from collision element 9 and only the streets are cut. */
export function yangqiaoDeck(tile:{x:number,z:number},deck:Float32Array,thin:Set<number>,asphalt:number[],streets:StreetSoups,ground:(x:number,z:number)=>number,baked?:YangqiaoDeckBake):{deck:Float32Array,thin:Set<number>,asphalt:number[],pavedTops?:Set<number>,flushEnds?:Set<number>}{
  if(!isYangqiaoTile(tile))return {deck,thin,asphalt}
  let faces:DeckFaces
  if(bakedFix('worker-9-yangqiao-deck')){
    if(!baked)throw Error(`yangqiao deck bake missing on ${tile.x},${tile.z}`)
    const [positions,thinFaces,asphaltFaces,paved,flush]=baked
    faces={deck:Float32Array.from(positions),thin:new Set(thinFaces),asphalt:asphaltFaces,pavedTops:new Set(paved),flushEnds:new Set(flush)}
  }else faces=yangqiaoDeckFaces(tile,deck,thin,asphalt)
  yangqiaoStreets(tile,streets,ground)
  return faces
}
