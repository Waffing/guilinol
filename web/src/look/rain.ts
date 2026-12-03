import * as THREE from 'three'
import {atmo} from './time'
import {WATER_LAYER} from './water'

// 小雨: light slanted streaks in a 70 m box that wraps around the camera. One draw call, GPU-animated.
// Geometry is populated lazily on first rainy frame so clear-sky startup pays zero allocation cost.
export function rain() {
  const count = 5000, box = 70
  const geometry = new THREE.BufferGeometry()
  let built = false
  function ensureBuilt() {
    if(built) return
    built = true
    const base = new Float32Array(count*2*3), end = new Float32Array(count*2)
    for(let i=0;i<count;i++) {
      const x = Math.random()*box, y = Math.random()*box, z = Math.random()*box
      base.set([x,y,z,x,y,z],i*6); end[i*2+1] = 1
    }
    geometry.setAttribute('position',new THREE.BufferAttribute(base,3))
    geometry.setAttribute('aEnd',new THREE.BufferAttribute(end,1))
  }
  const material = new THREE.ShaderMaterial({
    transparent:true, depthWrite:false, fog:false,
    uniforms:{uTime:atmo.uTime,uRain:atmo.uRain,uBox:{value:box},uColor:{value:new THREE.Color(0xdfe7ea)},uWind:atmo.uWind},
    vertexShader:`uniform float uTime; uniform float uBox; uniform vec4 uWind; attribute float aEnd; varying float vFade; varying float vEnd;
      void main(){
        // 雨丝倾斜方向跟随实时风（uWind.xy = 吹去方向水平分量，w = 风速 km/h）。
        // 无实时天气时 atmo.uWind 保持默认 (1,0,0,11)，观感与原来的固定风一致。
        float slant = clamp(uWind.w / 11.0, .3, 2.4);
        vec3 wind = vec3(uWind.x * 1.6 * slant, -9.0, uWind.z * 1.6 * slant);
        vec3 p = mod(position + wind * uTime - cameraPosition, uBox) + cameraPosition - uBox * .5;
        p -= wind * .055 * aEnd;
        vec4 mv = viewMatrix * vec4(p, 1.0);
        vFade = 1.0 - smoothstep(uBox * .2, uBox * .5, length(p - cameraPosition)); vEnd = aEnd;
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader:`uniform float uRain; uniform vec3 uColor; varying float vFade; varying float vEnd;
      void main(){ gl_FragColor = vec4(uColor, uRain * vFade * mix(.38, .05, vEnd)); }`,
  })
  const lines = new THREE.LineSegments(geometry,material)
  lines.frustumCulled = false; lines.layers.set(WATER_LAYER); lines.renderOrder = 10; lines.visible = false
  return Object.assign(lines,{update(){
    const on = atmo.uRain.value>.02
    if(on) ensureBuilt()
    lines.visible = on
  }})
}
