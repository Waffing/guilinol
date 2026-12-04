import * as THREE from 'three'
import {fetchAsset, type Tile} from './world'
import {look} from './look/config'
import {shareAtmosphere} from './look/atmosphere'

// One baked record covers a 2 m cell. Interior records draw a whole clump; records beside paving, water or a
// building draw only their own tuft, so nothing spreads over an edge the bake has already cleared.
const CAPACITY=6000, TUFTS=8, CELL=200, SIDE=128
interface Records {data:Int32Array; slope:Float32Array; interior:Uint8Array}

function index(data:Int32Array):Records{
  const count=data.length/3,cells=new Int32Array(SIDE*SIDE).fill(-1)
  const cell=(i:number)=>[Math.min(SIDE-1,Math.floor(data[i*3]/CELL)),Math.min(SIDE-1,Math.floor(data[i*3+1]/CELL))]
  for(let i=0;i<count;i++){const [col,row]=cell(i);cells[row*SIDE+col]=i}
  const slope=new Float32Array(count*2),interior=new Uint8Array(count)
  for(let i=0;i<count;i++){
    const [col,row]=cell(i)
    if(col<1||row<1||col>=SIDE-1||row>=SIDE-1)continue
    let full=true
    for(let dz=-1;dz<=1&&full;dz++)for(let dx=-1;dx<=1;dx++)if(cells[(row+dz)*SIDE+col+dx]<0){full=false;break}
    if(!full)continue
    const grade=(a:number,b:number,axis:number)=>(data[b*3+2]-data[a*3+2])/Math.max(100,data[b*3+axis]-data[a*3+axis])
    slope[i*2]=grade(cells[row*SIDE+col-1],cells[row*SIDE+col+1],0)
    slope[i*2+1]=grade(cells[(row-1)*SIDE+col],cells[(row+1)*SIDE+col],1)
    interior[i]=1
  }
  return {data,slope,interior}
}

export function lawnGrass(scene:THREE.Scene,tiles:Tile[]){
  const cells=new Map(tiles.filter(tile=>tile.grass).map(tile=>[`${tile.x},${tile.z}`,tile]))
  const buffers=new Map<Tile,Records>(),pending=new Map<Tile,AbortController>()
  const near=new THREE.Vector2(), mobile=matchMedia('(pointer:coarse)').matches
  const geometry=new THREE.InstancedBufferGeometry()
  const positions:number[]=[],normals:number[]=[],roots:number[]=[]
  for(let tuft=0;tuft<TUFTS;tuft++){
    const reach=tuft?Math.sqrt(tuft/TUFTS):0,turn=tuft*2.399963
    for(let leaf=0;leaf<3;leaf++){
      const angle=leaf*2*Math.PI/3+turn,dx=Math.cos(angle),dz=Math.sin(angle)
      positions.push(-dz*.045,0,dx*.045,dz*.045,0,-dx*.045,dx*.12,1,dz*.12)
      for(let corner=0;corner<3;corner++){normals.push(0,1,0);roots.push(Math.cos(turn)*reach,Math.sin(turn)*reach,tuft)}
    }
  }
  geometry.setAttribute('position',new THREE.Float32BufferAttribute(positions,3))
  geometry.setAttribute('normal',new THREE.Float32BufferAttribute(normals,3))
  geometry.setAttribute('root',new THREE.Float32BufferAttribute(roots,3))
  const origins=new THREE.InstancedBufferAttribute(new Float32Array(4*CAPACITY),4).setUsage(THREE.DynamicDrawUsage)
  const lies=new THREE.InstancedBufferAttribute(new Float32Array(3*CAPACITY),3).setUsage(THREE.DynamicDrawUsage)
  geometry.setAttribute('tuft',origins);geometry.setAttribute('lie',lies);geometry.instanceCount=0
  const uniforms={centre:{value:near},clock:{value:0}}
  const ground=new THREE.Color(look.urbanGround.grassA).lerp(new THREE.Color(look.urbanGround.grassB),.5)
  const material=new THREE.MeshLambertMaterial({color:ground,side:THREE.DoubleSide})
  material.onBeforeCompile=shader=>{
    shareAtmosphere(shader);Object.assign(shader.uniforms,uniforms)
    shader.vertexShader=`attribute vec4 tuft;attribute vec3 lie;attribute vec3 root;uniform vec2 centre;uniform float clock;varying float blade;\n`+
      shader.vertexShader.replace('#include <begin_vertex>',`
      float seed=fract(tuft.w*31.71+root.z*.618);float angle=tuft.w*6.283185;
      mat2 spin=mat2(cos(angle),-sin(angle),sin(angle),cos(angle));
      vec2 offset=spin*root.xy*lie.z;
      float grow=(1.-smoothstep(42.,60.,distance(tuft.xz,centre)))*(root.z<.5?1.:lie.z);
      vec3 leaf=vec3(position.x,position.y*mix(.15,.35,seed),position.z);leaf.xz=spin*leaf.xz;
      leaf.x+=position.y*.029*sin(angle+root.z+clock*6.283185/(2.+2.*seed));
      blade=mix(.8,1.12,position.y);
      vec3 transformed=vec3(tuft.x+offset.x,tuft.y+dot(offset,lie.xy),tuft.z+offset.y)+leaf*grow;`)
    // Both faces of a blade take the ground's upward normal, so tufts brighten and darken with the lawn.
    shader.fragmentShader='varying float blade;\n'+shader.fragmentShader
      .replace('#include <color_fragment>','#include <color_fragment>\ndiffuseColor.rgb*=blade;')
      .replace('#include <normal_fragment_begin>','vec3 normal=normalize(vNormal);vec3 nonPerturbedNormal=normal;')
  }
  const mesh=new THREE.Mesh(geometry,material);mesh.name='lawn-grass';mesh.frustumCulled=false;mesh.visible=false;scene.add(mesh)
  let dirty=true,lastX=Infinity,lastZ=Infinity
  // IDOK-941: the bake knows nothing of the landmark stairwells, so tufts left over the open wells hung in mid air.
  // The wells load in their own chunk (as for trees); until it arrives, keep tufts as before and redraw when it does.
  let blocked:((x:number,z:number)=>boolean)|undefined
  void import('./ground-stairwells').then(wells=>{blocked=wells.blocksTree;dirty=true}).catch(()=>{})
  return (position:THREE.Vector3,seconds:number,enabled:boolean)=>{
    mesh.visible=enabled && geometry.instanceCount>0
    if(!enabled)return
    near.set(position.x,position.z);uniforms.clock.value=seconds
    if(!dirty && Math.hypot(position.x-lastX,position.z-lastZ)<3)return
    dirty=false;lastX=position.x;lastZ=position.z
    const needed=new Set<Tile>();let count=0
    for(let west=Math.floor((lastX-64)/256)*256;west<=lastX+64;west+=256){
      for(let north=Math.floor((lastZ-64)/256)*256;north<=lastZ+64;north+=256){
        const tile=cells.get(`${west},${north}`);if(!tile)continue
        needed.add(tile)
        const records=buffers.get(tile)
        if(!records){
          if(!pending.has(tile)){
            const controller=new AbortController();pending.set(tile,controller)
            void fetchAsset(tile.grass!,controller.signal).then(data=>new Response(new Blob([data]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer()).then(data=>{
              if(!controller.signal.aborted){buffers.set(tile,index(new Int32Array(data)));dirty=true}
            }).catch(()=>{}).finally(()=>{if(pending.get(tile)===controller)pending.delete(tile)})
          }
          continue
        }
        const {data,slope,interior}=records
        for(let i=0;i<interior.length && count<CAPACITY;i+=mobile?2:1){
          const east=west+data[i*3]/100,south=north+data[i*3+1]/100,height=data[i*3+2]/100
          if((east-lastX)**2+(south-lastZ)**2>64**2 || Math.abs(height-position.y)>65 || blocked?.(east,south))continue
          const seed=((Math.imul(data[i*3],19349663)^Math.imul(data[i*3+1],83492791))>>>0)/4294967296
          lies.setXYZ(count,slope[i*2],slope[i*2+1],interior[i])
          origins.setXYZW(count++,east,height,south,seed)
        }
      }
    }
    for(const tile of buffers.keys())if(!needed.has(tile))buffers.delete(tile)
    for(const [tile,controller] of pending)if(!needed.has(tile)){controller.abort();pending.delete(tile)}
    origins.needsUpdate=true;lies.needsUpdate=true;geometry.instanceCount=count;mesh.visible=count>0
  }
}
