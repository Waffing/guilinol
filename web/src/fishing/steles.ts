import {mergeGeometries} from 'three/addons/utils/BufferGeometryUtils.js'
import {registerFarProp} from '../far-props'
import * as THREE from 'three'
import shores from './shores.json'
import type {ObstacleVolumeSpec} from '../walk/obstacle-volumes'

type Section={topCount:{nickname:string,count:number}[],topLegendary:{nickname:string,count:number}[]}
type Boards={zone:Section,global:Section}
const SANS='"PingFang SC","HarmonyOS Sans SC","Noto Sans CJK SC","Source Han Sans SC","Microsoft YaHei",system-ui,sans-serif'
/** 现代电子看板：深色屏幕 + 青色标题栏 + 排名条，自发光（夜里也清楚）。 */
export function drawBoard(canvas:HTMLCanvasElement,title:string,section?:Section){
  const g=canvas.getContext('2d')!,W=canvas.width,H=canvas.height
  const bg=g.createLinearGradient(0,0,0,H);bg.addColorStop(0,'#0c1a1d');bg.addColorStop(1,'#08121a');g.fillStyle=bg;g.fillRect(0,0,W,H)
  // 细网点，像 LED 屏
  g.fillStyle='rgba(255,255,255,.025)';for(let y=0;y<H;y+=4)for(let x=(y/4)%2*2;x<W;x+=4)g.fillRect(x,y,1,1)
  const text=(t:string,x:number,y:number,size:number,color:string,weight='700',align:CanvasTextAlign='left')=>{g.font=`${weight} ${size}px ${SANS}`;g.textAlign=align;g.textBaseline='middle';g.fillStyle=color;g.fillText(t,x,y)}
  // 标题栏
  const head=g.createLinearGradient(0,0,W,0);head.addColorStop(0,'#14b8a6');head.addColorStop(1,'#20d6c1');g.fillStyle=head;g.fillRect(0,0,W,100)
  const short=title.replace('漓江·','').replace(/榜$/,'')
  g.fillStyle='#06201d';g.beginPath();g.arc(52,50,26,0,Math.PI*2);g.fill();text('钓',52,52,30,'#20d6c1','800','center')
  text(short.length>8?short.slice(0,8)+'…':short,92,40,36,'#06201d','800')
  text(title==='全服榜'?'全服钓鱼排行':'本钓点排行',92,76,22,'rgba(6,32,29,.78)','600')
  let y=116
  const row=(rank:number,name:string,value:string,top:boolean,legend=false)=>{
    const h=legend?44:top?46:38
    g.fillStyle=rank%2?'rgba(255,255,255,.04)':'rgba(255,255,255,.07)';g.fillRect(24,y,W-48,h-6)
    const medal=['#ffc53d','#d9dde3','#e09a5a'][rank-1]
    if(top&&medal){g.fillStyle=medal;g.beginPath();g.arc(56,y+(h-6)/2,17,0,Math.PI*2);g.fill();text(String(rank),56,y+(h-6)/2+1,20,'#10161a','800','center')}
    else text(String(rank),56,y+(h-6)/2,22,'rgba(246,244,239,.6)','700','center')
    const n=name.length>9?name.slice(0,9)+'…':name
    text(n,90,y+(h-6)/2,top?26:23,top?'#f6f4ef':'rgba(246,244,239,.88)',top?'700':'500')
    text(value,W-40,y+(h-6)/2,top?25:22,legend?'#ffc53d':'#20d6c1','800','right');y+=h
  }
  const label=(t:string,sub:string)=>{text(t,28,y+20,28,'#20d6c1','800');text(sub,W-28,y+22,19,'rgba(246,244,239,.5)','500','right');y+=46}
  const empty=(t:string)=>{text(t,W/2,y+26,24,'rgba(246,244,239,.45)','500','center');y+=60}
  label('上鱼榜','前 10 名')
  if(!section)empty('正在读取…');else if(!section.topCount.length)empty('暂无记录 · 快来抢第一');else section.topCount.slice(0,10).forEach((r,i)=>row(i+1,r.nickname,`${r.count} 尾`,i<3))
  y+=10;label('传说鱼榜','前 3 名')
  if(!section)empty('正在读取…');else if(!section.topLegendary.length)empty('还没有人钓到传说鱼');else section.topLegendary.slice(0,3).forEach((r,i)=>row(i+1,r.nickname,`${r.count} 尾`,true,true))
  // 底部跑马灯条
  g.fillStyle='rgba(32,214,193,.18)';g.fillRect(0,H-40,W,40);text('网上桂林 · 钓鱼排行 · 每 5 分钟刷新',W/2,H-20,20,'rgba(246,244,239,.75)','600','center')
}

let chassis: THREE.Mesh | undefined, accents: THREE.Mesh | undefined
function steleHardware() {
  const frame: THREE.BufferGeometry[] = [], lights: THREE.BufferGeometry[] = []
  const painted = (geometry: THREE.BufferGeometry, hex: number) => {
    const color = new THREE.Color(hex), count = geometry.attributes.position.count
    const rgb = new Float32Array(count * 3)
    for (let index = 0; index < count; index++) color.toArray(rgb, index * 3)
    geometry.setAttribute('color', new THREE.BufferAttribute(rgb, 3)); frame.push(geometry)
  }
  painted(new THREE.BoxGeometry(1.5,.16,.6).translate(0,.08,0),0x2a3134)
  painted(new THREE.BoxGeometry(1.3,2,.12).translate(0,1.5,0),0x2a3134)
  for (const x of [-.62,.62]) painted(new THREE.CylinderGeometry(.045,.05,2.45,12).translate(x,1.3,0),0x9aa4a8)
  lights.push(new THREE.BoxGeometry(1.3,.05,.14).translate(0,2.52,0))
  for (const x of [-.66,.66]) lights.push(new THREE.BoxGeometry(.02,1.9,.02).translate(x,1.5,.065))
  chassis = new THREE.Mesh(mergeGeometries(frame),new THREE.MeshStandardMaterial({vertexColors:true,roughness:.45,metalness:.6}))
  accents = new THREE.Mesh(mergeGeometries(lights),new THREE.MeshBasicMaterial({color:0x7ff5e6,toneMapped:false}))
}
export function steleModel(texture:THREE.Texture){
  if (!chassis) steleHardware()
  const group=new THREE.Group()
  group.add(chassis!.clone(), accents!.clone())
  // 屏幕：自发光贴图（MeshBasic 不受光照，夜里一样亮）
  const screen=new THREE.Mesh(new THREE.PlaneGeometry(1.2,1.9),new THREE.MeshBasicMaterial({map:texture,toneMapped:false}));screen.position.set(0,1.5,.061);group.add(screen)
  return group
}

const SHOW=160,HIDE=200
export function createSteles(scene:THREE.Scene,addCollider?:(spec:ObstacleVolumeSpec)=>void){
  const groups=shores.map(zone=>{
    const signs=zone.steles.map(({kind,x,y,z,yaw})=>{
      const title=kind==='zone'?zone.name+'榜':'全服榜',canvas=document.createElement('canvas');canvas.width=canvas.height=1
      const texture=new THREE.CanvasTexture(canvas);texture.colorSpace=THREE.SRGBColorSpace
      const mesh=steleModel(texture);mesh.name=`stele-${zone.id}-${kind}`;mesh.rotation.y=yaw
      const range = new THREE.Group();range.position.set(x,y,z);range.add(mesh);scene.add(range)
      registerFarProp(range,{hideBeyond:HIDE,showWithin:SHOW})
      addCollider?.({id:mesh.name,origin:[x,y,z],rotationY:yaw,boxes:[{minX:-.6,maxX:.6,minZ:-.2,maxZ:.2,minY:0,maxY:2.2}]})
      // Twelve 512×810 canvases plus their textures are ~45 MB: only boards someone can read hold pixels (IDOK-481).
      let shown=false,section:Section|undefined
      const paint=()=>{drawBoard(canvas,title,section);texture.needsUpdate=true}
      const update=(boards?:Boards)=>{section=boards?.[kind as keyof Boards];if(shown)paint()}
      const near=(on:boolean)=>{
        if(shown===on)return
        shown=on
        texture.dispose() // the size changes, so the immutable texture storage has to go
        canvas.width=on?512:1;canvas.height=on?810:1
        if(on)paint()
        else{const g=canvas.getContext('2d')!;g.fillStyle='#0a1519';g.fillRect(0,0,1,1);texture.needsUpdate=true}
      }
      const reach=(distanceSq:number)=>{if(distanceSq<SHOW**2)near(true);else if(distanceSq>HIDE**2)near(false)}
      {const g=canvas.getContext('2d')!;g.fillStyle='#0a1519';g.fillRect(0,0,1,1)}
      return {x,z,mesh,range,update,reach}
    });return {zone:zone.id,signs,next:0}
  })
  return {aerialView(eye?:THREE.Vector3){for(const group of groups)for(const sign of group.signs)sign.mesh.visible=!eye||sign.range.position.distanceToSquared(eye)<160**2},tick(x:number,z:number){const now=performance.now();for(const group of groups){
    for(const sign of group.signs)sign.reach((sign.x-x)**2+(sign.z-z)**2)
    if(now<group.next||!group.signs.some(sign=>(sign.x-x)**2+(sign.z-z)**2<=3600))continue
    group.next=now+300000;void fetch(`/api/fishing/boards?zone=${group.zone}`).then(async response=>{
      if(response.ok){const boards=await response.json();group.signs.forEach(sign=>sign.update(boards))}
    }).catch(()=>{})
  }}}
}
