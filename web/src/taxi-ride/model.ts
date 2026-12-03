// 龟龟打车的车：沿用玩家轿车的底盘（会转的轮子、悬挂、车灯），换青玉 / 米白双色，
// 车顶趴一只小龟，前门有字，右后门真的能开。
import * as T from 'three'
import {mergeGeometries} from 'three/addons/utils/BufferGeometryUtils.js'
import {createDynamicCar} from '../walk/vehicle-model'

const JADE = 0x5f9c8a, JADE_DARK = 0x417163, CREAM = 0xf1ead8, SKIN = 0x9cc27a, INK = 0x1c2420
/** 右后门在车身坐标里的范围（车头朝 −Z，未乘 CAR_SCALE）。 */
const DOOR = {x:.918,y0:.36,y1:.9,z0:.16,z1:.93}

function paint(raw:T.BufferGeometry,color:number) {
  const g = raw.index?raw.toNonIndexed():raw
  if(g!==raw) raw.dispose()
  g.deleteAttribute('uv')
  const c = new T.Color(color), n = g.attributes.position.count, colors = new Float32Array(n*3)
  for(let i=0;i<n;i++) colors.set([c.r,c.g,c.b],i*3)
  g.setAttribute('color',new T.BufferAttribute(colors,3))
  return g
}
function merged(parts:T.BufferGeometry[]) {
  const g = mergeGeometries(parts,false)
  for(const p of parts) p.dispose()
  g.computeVertexNormals()
  return g
}

function turtle() {
  const shell = new T.IcosahedronGeometry(1,1).scale(.36,.25,.44).toNonIndexed(), pos = shell.attributes.position
  shell.deleteAttribute('uv')
  // 一面一色，深浅相间，远看就是龟甲
  const colors = new Float32Array(pos.count*3), a = new T.Color(0x9a7440), b = new T.Color(0xd2aa5c)
  for(let f=0;f<pos.count;f+=3) {const c = (f/3)%4===3?b:a; for(let k=0;k<3;k++) colors.set([c.r,c.g,c.b],(f+k)*3)}
  for(let i=0;i<pos.count;i++) if(pos.getY(i)<0) pos.setY(i,pos.getY(i)*.2)
  shell.setAttribute('color',new T.BufferAttribute(colors,3))
  const parts = [shell,
    paint(new T.CylinderGeometry(.375,.4,.05,12).scale(1,1,1.2),CREAM),
    paint(new T.IcosahedronGeometry(.13,1).translate(0,.1,-.56),SKIN),
    paint(new T.CylinderGeometry(.07,.09,.2,7).rotateX(-1.2).translate(0,.04,-.46),SKIN),
    paint(new T.ConeGeometry(.05,.16,5).rotateX(1.7).translate(0,0,.56),SKIN)]
  for(const s of [-1,1]) {
    parts.push(paint(new T.SphereGeometry(.024,6,5).translate(s*.075,.15,-.655),INK))
    for(const z of [-.27,.27]) parts.push(paint(new T.SphereGeometry(.11,7,5).scale(1.25,.42,.8).rotateY(s*(z<0?.5:-.5)).translate(s*.4,0,z),SKIN))
  }
  return merged(parts)
}

function lettering() {
  const canvas = document.createElement('canvas'); canvas.width = 512; canvas.height = 128
  const g = canvas.getContext('2d')!
  g.fillStyle = '#f1ead8'; g.textAlign = 'center'; g.textBaseline = 'middle'
  g.font = '700 104px "Noto Serif SC","Source Han Serif SC","Songti SC",serif'
  g.fillText('龟龟打车',256,68,500)
  const map = new T.CanvasTexture(canvas); map.colorSpace = T.SRGBColorSpace; map.anisotropy = 4
  return map
}

export function createTaxiModel() {
  const rig = createDynamicCar(0), own:{dispose():void}[] = []
  const keep = <V extends {dispose():void}>(v:V)=>{own.push(v); return v}
  const body = rig.suspensionPivot.children[0] as T.Mesh
  const colors = body.geometry.attributes.color, at = body.geometry.attributes.position
  const base = new T.Color(0xf0ede6), shade = base.clone().multiplyScalar(.88), jade = new T.Color(JADE), dark = new T.Color(JADE_DARK), cream = new T.Color(CREAM)
  const same = (i:number,c:T.Color)=>Math.abs(colors.getX(i)-c.r)+Math.abs(colors.getY(i)-c.g)+Math.abs(colors.getZ(i)-c.b)<.03
  for(let f=0;f<at.count;f+=3) {
    const y = (at.getY(f)+at.getY(f+1)+at.getY(f+2))/3
    for(let i=f;i<f+3;i++) {
      const next = same(i,base)?(y>1.02?cream:jade):same(i,shade)?dark:null
      if(next) colors.setXYZ(i,next.r,next.g,next.b)
    }
  }
  colors.needsUpdate = true

  const cabin = new T.Group(); cabin.position.copy(body.position); rig.suspensionPivot.add(cabin)
  const solid = keep(new T.MeshStandardMaterial({vertexColors:true,flatShading:true}))
  const lamp = keep(new T.MeshStandardMaterial({vertexColors:true,flatShading:true,emissive:0x2a3a22,emissiveIntensity:.5}))
  const mascot = new T.Mesh(keep(turtle()),lamp); mascot.scale.setScalar(1.2); mascot.position.set(0,1.5,.16); cabin.add(mascot)

  const wide = DOOR.z1-DOOR.z0, high = DOOR.y1-DOOR.y0
  const hole = new T.Mesh(keep(paint(new T.BoxGeometry(.012,high+.42,wide-.03),INK)),solid)
  hole.position.set(DOOR.x-.03,(DOOR.y0+DOOR.y1)/2+.2,(DOOR.z0+DOOR.z1)/2); hole.rotation.z = .12; hole.visible = false
  const door = new T.Group(); door.position.set(DOOR.x,0,DOOR.z0)
  door.add(new T.Mesh(keep(merged([
    paint(new T.BoxGeometry(.035,high,wide).translate(0,(DOOR.y0+DOOR.y1)/2,wide/2),JADE),
    paint(new T.BoxGeometry(.03,.035,.16).translate(.02,.84,wide-.16),CREAM),
    paint(new T.BoxGeometry(.02,.4,wide*.72).rotateZ(.5).translate(-.1,1.09,wide*.42),0x20343f),
  ])),solid))
  cabin.add(hole,door)

  const map = keep(lettering())
  const ink = keep(new T.MeshStandardMaterial({map,emissive:0xffffff,emissiveMap:map,emissiveIntensity:.42,transparent:true,depthWrite:false,polygonOffset:true,polygonOffsetFactor:-2}))
  const plate = keep(new T.PlaneGeometry(.96,.24))
  for(const s of [-1,1]) {
    const text = new T.Mesh(plate,ink); text.position.set(s*.925,.7,-.36); text.rotation.y = s*Math.PI/2; cabin.add(text)
  }

  let opened = 0
  return {
    rig, root:rig.root,
    /** 0 关 → 1 全开 */
    setDoor(value:number){opened = value; door.rotation.y = value*1.12; hole.visible = value>.02},
    get door(){return opened},
    /** 夜里小龟自己亮 */
    setNight(night:number){lamp.emissiveIntensity = .5+night*2.2},
    dispose(){rig.dispose(); for(const item of own) item.dispose()},
  }
}
export type TaxiModel = ReturnType<typeof createTaxiModel>
