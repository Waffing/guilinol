// 真实体积感云：多层 puff 云团组成的 3D 云场。
//
// - 单个 InstancedMesh、单次 draw call：几百个 billboard 软球（程序化径向 alpha，不依赖贴图），
//   按团簇分布在玩家周围不同高度，随风向缓慢漂移并循环回场内。
// - 着色跟 env.cloudLit/cloudShade/uSun/uNight 走，和天空圆顶、雾同一套显示空间配色；
//   再按距离向 env.horizon 衰减，避免远处 billboard 切线穿帮。
// - 覆盖度 uCover 来自 env.clouds（晴 0 / 雾 .15 / 雨 .55）：越大显示越多 puff、云团越厚。
//   main.ts 开启本模块时会同步调低圆顶的 2D fbm 假云，二者叠加不会糊成一片。

import * as THREE from 'three'
import {atmo, env, setWind as setSharedWind} from './time'

// 复用同一个向量，避免每帧 new 造成 GC 抖动。
const driftScratch = new THREE.Vector2()
function sameColor(a: THREE.Color, b: THREE.Color) {
  return Math.abs(a.r - b.r) + Math.abs(a.g - b.g) + Math.abs(a.b - b.b) < 1e-4
}
/**
 * 把共享风向（w.x/w.z = 吹去方向单位向量，w.w = 风速 km/h）转成云场漂移速度。
 * 风速夹到 [0,60] 再缩放，保留一点横向偏置让云层交错而非整齐平移。
 * 写成纯函数（结果写进 out）方便单测；调用方传入复用向量避免 GC。
 */
export function computeDrift(w: {x:number; z:number; w:number}, out: THREE.Vector2) {
  const speed = Math.min(60, Math.max(0, w.w)) * 0.55 + 4
  return out.set(w.x * speed + 2.2, w.z * speed + 2.2)
}
function driftFromShared() { return computeDrift(atmo.uWind.value, driftScratch) }

/** 云场范围与高度（世界单位，与 9000 半径天空球同一量级但近得多）。 */
const FIELD = 5200
const BASE_Y = 760
const PUFF_COUNT = 420

/** 稳定伪随机（同一 seed 每次布局一致，截图可复现）。 */
function rng(seed: number) {
  let state = seed >>> 0
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0
    return state / 4294967296
  }
}

export interface CloudField extends THREE.Group {
  /** 每帧调用：推进内部时间（秒）并同步颜色/覆盖度/风向。 */
  update(dt: number): void
  /** 由主循环传入当前风速（km/h 量级，内部缩放）。 */
  setWind(speed: number | null): void
}

/**
 * 创建云场。调用方把返回对象 add 到 scene，并在主循环里 update(dt)。
 * 云随相机水平移动（onBeforeRender 重定位），保证玩家走到哪都 surrounded。
 */
export function createClouds(seed = 20241201): CloudField {
  const random = rng(seed)

  // 云海：16 团铺成连续一层，中心不留洞（sqrt 让点在圆盘上均匀分布）；
  // 每 5 团挑一团长成高耸云塔，飞到云层上方才有起伏可看。
  const clusters = 16
  const centers: THREE.Vector3[] = []
  for (let i = 0; i < clusters; i++) {
    const angle = (i / clusters) * Math.PI * 2 + random() * 0.9
    const dist = Math.sqrt(random()) * FIELD * 0.55
    const tower = i % 5 === 0
    centers.push(new THREE.Vector3(
      Math.cos(angle) * dist,
      BASE_Y + (tower ? 120 + random() * 200 : (random() - 0.5) * 130),
      Math.sin(angle) * dist,
    ))
  }

  const offsets = new Float32Array(PUFF_COUNT * 3)
  const scales = new Float32Array(PUFF_COUNT * 2)
  const shades = new Float32Array(PUFF_COUNT)
  const phases = new Float32Array(PUFF_COUNT)
  for (let i = 0; i < PUFF_COUNT; i++) {
    const c = centers[i % clusters]
    const spread = 180 + random() * 380
    offsets[i * 3] = c.x + (random() - 0.5) * spread * 2.4
    offsets[i * 3 + 1] = c.y + (random() - 0.5) * spread * 0.38 // 层状铺开，才像能俯瞰的云海
    offsets[i * 3 + 2] = c.z + (random() - 0.5) * spread * 2.4
    const size = 130 + random() * 250
    scales[i * 2] = size
    scales[i * 2 + 1] = size * (0.42 + random() * 0.2) // 压扁成积云横向铺开的样子
    // 阈值：cover 越大越多 puff 显现；团中心 puff 先出现，边缘后补。
    shades[i] = Math.min(1, 0.18 + random() * 0.9)
    phases[i] = random() * Math.PI * 2
  }

  const geometry = new THREE.InstancedBufferGeometry()
  const quad = new THREE.PlaneGeometry(2, 2)
  geometry.index = quad.index
  geometry.setAttribute('position', quad.getAttribute('position'))
  geometry.setAttribute('uv', quad.getAttribute('uv'))
  geometry.setAttribute('iOffset', new THREE.InstancedBufferAttribute(offsets, 3))
  geometry.setAttribute('iScale', new THREE.InstancedBufferAttribute(scales, 2))
  geometry.setAttribute('iShade', new THREE.InstancedBufferAttribute(shades, 1))
  geometry.setAttribute('iPhase', new THREE.InstancedBufferAttribute(phases, 1))
  geometry.instanceCount = PUFF_COUNT

  const uniforms = {
    uTime: atmo.uTime,
    uSun: atmo.uSun,
    uNight: atmo.uNight,
    uCover: {value: 0},
    uLit: {value: env.cloudLit.clone()},
    uShade: {value: env.cloudShade.clone()},
    uHorizon: {value: env.horizon.clone()},
    uWind: {value: new THREE.Vector2(11, 4)},
    uField: {value: FIELD},
  }

  const material = new THREE.ShaderMaterial({
    uniforms, transparent: true, depthWrite: false, depthTest: true,
    side: THREE.FrontSide, toneMapped: false, blending: THREE.NormalBlending, // billboard 永远朝相机，无需双面
    vertexShader: `
      attribute vec3 iOffset; attribute vec2 iScale; attribute float iShade; attribute float iPhase;
      uniform float uTime, uField, uCover; uniform vec2 uWind; uniform vec3 uSun;
      varying vec2 vUv; varying float vShade, vAlpha, vLit, vDepth;
      void main(){
        vUv = uv;
        // 风漂移 + 环形回场：puff 飞出半径后从对侧回来，云场永远包裹玩家。
        vec3 center = iOffset;
        center.xz += uWind * uTime;
        center.xz = mod(center.xz + uField * 0.5, uField) - uField * 0.5;
        center.y += sin(uTime * 0.05 + iPhase) * 12.0;
        // billboard：用相机右/上向量张成面向相机的四边形，体积感靠多层 puff 交叠而非单球法线。
        vec3 right = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
        vec3 up    = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
        vec3 local = center + right * position.x * iScale.x + up * position.y * iScale.y;
        vec4 mv = viewMatrix * modelMatrix * vec4(local, 1.0);
        vDepth = -mv.z;
        gl_Position = projectionMatrix * mv;
        float cover = uCover;
        // cover 越大，越多边缘 puff 显现；同时整体密度提高。
        vAlpha = smoothstep(iShade - 0.18, iShade + 0.12, cover) * (0.55 + cover * 0.85);
        vShade = iShade;
        vLit = 0.5 + 0.5 * dot(normalize(vec3(iOffset.x, 260.0, iOffset.z)), uSun);
      }`,
    fragmentShader: `
      uniform vec3 uLit, uShade, uHorizon; uniform float uNight, uField;
      varying vec2 vUv; varying float vShade, vAlpha, vLit, vDepth;
      void main(){
        vec2 p = vUv * 2.0 - 1.0;
        float d = length(p);
        // 软球：中心实，边缘按 smoothstep 羽化；再叠一层低频扰动让轮廓不那么圆规。
        float edge = 1.0 - smoothstep(0.35, 1.0, d);
        // 两次 sin 代替 atan：省掉每片元一次反三角，移动端更省。
        float lobes = 0.86 + 0.14 * sin(p.x * 5.0 + vShade * 19.0) * sin(p.y * 5.0 + vShade * 7.0);
        float alpha = edge * lobes * vAlpha;
        if (alpha < 0.008) discard;
        vec3 col = mix(uShade, uLit, clamp(vLit + (1.0 - d) * 0.18, 0.0, 1.0));
        // 银边：朝阳一侧蓬松外缘提亮一点，云海才有体积层次。
        float rim = smoothstep(0.42, 0.92, d) * (1.0 - smoothstep(0.92, 1.0, d));
        col = mix(col, uLit + vec3(0.14, 0.11, 0.07) * (1.0 - uNight), rim * vLit * 0.38);
        // 夜色压暗：云底更冷更暗，云顶保留一点月光。
        col = mix(col, col * vec3(0.42, 0.47, 0.62), uNight * 0.8);
        // 远处向地平线雾色衰减，避免 billboard 边缘穿帮。
        float haze = smoothstep(uField * 0.45, uField * 1.1, vDepth);
        col = mix(col, uHorizon, haze * 0.85);
        alpha *= 1.0 - haze * 0.6;
        gl_FragColor = vec4(col, alpha);
      }`,
  })

  const mesh = new THREE.Mesh(geometry, material)
  mesh.frustumCulled = false
  mesh.renderOrder = 2 // 天空球(1) 之后、普通几何之前；depthWrite:false 让山体正常遮住云。
  const group = new THREE.Group() as CloudField
  group.add(mesh)

  // 跟随相机水平移动、垂直固定：玩家走到哪都被云场包围。
  group.onBeforeRender = () => {
    // 由 main.ts 在渲染前调用 follow(camera)；这里留空避免依赖具体相机。
  }
  group.update = (dt: number) => {
    // uTime 用 atmo.uTime（秒），风生活跃度按风速微调；colors 每帧跟 env。
    uniforms.uCover.value = env.clouds
    // 颜色只在真的变了时才上传（时辰/天气静止时省三次分量写）。
    if (!sameColor(uniforms.uLit.value, env.cloudLit)) uniforms.uLit.value.copy(env.cloudLit)
    if (!sameColor(uniforms.uShade.value, env.cloudShade)) uniforms.uShade.value.copy(env.cloudShade)
    if (!sameColor(uniforms.uHorizon.value, env.horizon)) uniforms.uHorizon.value.copy(env.horizon)
    // 风向/风速来自共享 atmo.uWind（实时天气开启时由 sky.ts 写入）。
    uniforms.uWind.value.copy(driftFromShared())
    void dt // uTime 由 atmo.uTime 统一驱动，这里保留 dt 供将来独立推进。
  }
  group.setWind = (speed: number | null) => {
    // 兼容旧的单独设风速入口：转成共享风（方向沿用当前值）。
    setSharedWind(speed, null)
  }

  /** 在渲染前把云场中心贴到相机水平位置（避免玩家飞出云场）；main.ts 每帧调用。 */
  Object.assign(group, {
    follow(camera: THREE.Camera) {
      group.position.x = camera.position.x
      group.position.z = camera.position.z
      group.updateMatrixWorld()
    },
  })

  return group
}

export type CloudFieldWithFollow = CloudField & {follow(camera: THREE.Camera): void}
