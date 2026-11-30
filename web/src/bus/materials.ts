/**
 * 公交模型材质池（IDOK-639 M2）。
 *
 * - 模块级共享：车漆 / 内饰 / 不锈钢 / 玻璃 / 灯具开关态 / 夜间光晕 / 涂装（按 accent）/ 贴花（按线路）。
 * - 每车独立（dispose 释放）：LED 牌 CanvasTexture + 材质、刷卡屏与光晕。
 * - 全部夜景效果读取 `atmo.uNight`（shareAtmosphere 注入），零新增实时光源。
 */
import * as THREE from 'three'
import { shareAtmosphere } from '../look/atmosphere.ts'
import { BUS_HALF_LENGTH_M, BUS_HALF_WIDTH_M, type BusAccent } from './types.ts'
import { createLiveryTexture } from './livery.ts'
import { createDecalTexture } from './decals.ts'

interface ShaderLike {
  uniforms: Record<string, THREE.IUniform>
  vertexShader: string
  fragmentShader: string
}

const f = (n: number): string => n.toFixed(4)

/** paint = 外观车漆（夜间纸白极淡轮廓响应）；matte = 橡胶哑光件；cabin = 车厢内饰 / 不锈钢（顶灯暖光 + 低区 3300K 漫溢）。 */
type GlowMode = 'paint' | 'matte' | 'cabin'

function glowVertex(s: ShaderLike, mode: GlowMode): void {
  const cabin = mode === 'cabin'
  s.vertexShader = s.vertexShader
    .replace(
      '#include <common>',
      `#include <common>\nattribute vec4 aGlow;\nvarying vec4 vBusGlow;${cabin ? '\nvarying float vBusY;' : ''}`,
    )
    .replace('#include <color_vertex>', '#include <color_vertex>\nvBusGlow = aGlow;')
  if (cabin) {
    // 车厢内饰网格均以单位变换挂在 root 下：对象空间 y 即车身局部高度；吊环走 instanceMatrix。
    s.vertexShader = s.vertexShader.replace(
      '#include <begin_vertex>',
      `#include <begin_vertex>
#ifdef USE_INSTANCING
vBusY = (instanceMatrix * vec4(transformed, 1.0)).y;
#else
vBusY = transformed.y;
#endif`,
    )
  }
}

function glowFragment(s: ShaderLike, mode: GlowMode): void {
  const cabin = mode === 'cabin'
  const extra =
    mode === 'cabin'
      ? `{
  // 车厢顶灯暖光：朝上表面（地板、坐垫）略亮，零实时光源
  vec3 busUpV = normalize((viewMatrix * vec4(0.0, 1.0, 0.0, 0.0)).xyz);
  float busUp = dot(normal, busUpV);
  totalEmissiveRadiance += diffuseColor.rgb * vec3(1.0, 0.79, 0.55) * uNight * (0.30 + 0.30 * max(busUp, 0.0) + 0.08 * max(-busUp, 0.0));
  // M2 实机精修：3300K 低区漫溢（地板 / 坐垫面料 / 立柱下段 / 扶手 / 刷卡机 / 门槛台阶），
  // 自 2.25m 向下渐入、1.45m 以下满强度，补齐「顶亮地黑」断层；强度远低于顶灯带
  float busLow = 1.0 - smoothstep(1.45, 2.25, vBusY);
  totalEmissiveRadiance += vec3(1.0, 0.84, 0.62) * uNight * 0.38 * busLow * (0.22 + 0.78 * diffuseColor.rgb);
}`
      : mode === 'paint'
        ? `{
  // 纸白车漆夜间极淡轮廓响应（约 uNight × 0.07）：掠射角略亮，夜色里车身轮廓不糊进背景
  float busRim = 1.0 - clamp(abs(dot(normalize(vViewPosition), normal)), 0.0, 1.0);
  totalEmissiveRadiance += diffuseColor.rgb * vec3(1.0, 0.95, 0.86) * uNight * (0.05 + 0.06 * busRim * busRim);
}`
        : ''
  let frag = s.fragmentShader
    .replace(
      '#include <common>',
      `#include <common>\nuniform float uNight;\nvarying vec4 vBusGlow;${cabin ? '\nvarying float vBusY;' : ''}`,
    )
    .replace(
      '#include <emissivemap_fragment>',
      `#include <emissivemap_fragment>
totalEmissiveRadiance += vBusGlow.rgb * mix(vBusGlow.a, 1.0, uNight);
${extra}`,
    )
  if (cabin) {
    // 车顶遮挡：日光直射在车厢内减弱，避免坐垫/地板过曝
    frag = frag.replace(
      '#include <lights_fragment_end>',
      `#include <lights_fragment_end>
reflectedLight.directDiffuse *= 0.48;
reflectedLight.directSpecular *= 0.35;
reflectedLight.indirectDiffuse *= 0.86;`,
    )
  }
  s.fragmentShader = frag
}

function patchGlow(m: THREE.Material, mode: GlowMode, key: string): void {
  m.onBeforeCompile = shader => {
    shareAtmosphere(shader)
    glowVertex(shader, mode)
    glowFragment(shader, mode)
  }
  m.customProgramCacheKey = () => key
}

// ---------------------------------------------------------------------------
// 共享材质
// ---------------------------------------------------------------------------

export interface BusSharedMaterials {
  /** 外观车漆（顶点色 + aGlow 夜灯）。 */
  readonly paint: THREE.MeshStandardMaterial
  /** 橡胶 / 哑光件（轮胎、裙边胶条、雨刮）。 */
  readonly matte: THREE.MeshStandardMaterial
  /** 车厢内饰（顶点色 + 夜间暖光洗墙 + 车顶遮阳）。 */
  readonly interior: THREE.MeshStandardMaterial
  /** 车厢不锈钢扶手 / 立柱。 */
  readonly chrome: THREE.MeshStandardMaterial
  /** 外侧车窗 / 风挡：仅正面（法线朝外），车内观景完全透明。 */
  readonly glass: THREE.MeshStandardMaterial
  /** LOD1 远景玻璃：不透明深色 + 夜间暖窗。 */
  readonly glassFar: THREE.MeshStandardMaterial
  /** 车内隔断 / 车门玻璃（双面、淡）。 */
  readonly glassInner: THREE.MeshStandardMaterial
  readonly brakeOff: THREE.MeshStandardMaterial
  readonly brakeOn: THREE.MeshStandardMaterial
  readonly amberOff: THREE.MeshStandardMaterial
  readonly amberOn: THREE.MeshStandardMaterial
  readonly bellOff: THREE.MeshStandardMaterial
  readonly bellOn: THREE.MeshStandardMaterial
  /** 夜间灯光光晕（加色、无雾、强度 × uNight）。 */
  readonly flare: THREE.MeshBasicMaterial
  /** 夜间贴地光（加色、无雾、不写深度；双锥头灯 + 门窗暖光池 + 尾部淡红，全部解析计算，白天全透明）。 */
  readonly groundGlow: THREE.MeshBasicMaterial
}

function lampMaterial(base: number, emissive: number, dayGain: number, nightGain: number, key: string): THREE.MeshStandardMaterial {
  const m = new THREE.MeshStandardMaterial({ color: base, emissive, emissiveIntensity: 1, roughness: 0.28, metalness: 0 })
  m.onBeforeCompile = shader => {
    shareAtmosphere(shader)
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform float uNight;')
      .replace(
        '#include <emissivemap_fragment>',
        `#include <emissivemap_fragment>\ntotalEmissiveRadiance *= mix(${f(dayGain)}, ${f(nightGain)}, uNight);`,
      )
  }
  m.customProgramCacheKey = () => `guilin-bus-lamp-${key}`
  return m
}

function glassMaterial(): THREE.MeshStandardMaterial {
  const m = new THREE.MeshStandardMaterial({
    color: 0x6f8c8a,
    roughness: 0.06,
    metalness: 0,
    transparent: true,
    opacity: 0.3,
    depthWrite: false,
    side: THREE.FrontSide,
  })
  m.onBeforeCompile = shader => {
    shareAtmosphere(shader)
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform float uNight;')
      .replace(
        '#include <opaque_fragment>',
        `{
  float busFres = 1.0 - clamp(abs(dot(normalize(vViewPosition), normal)), 0.0, 1.0);
  busFres = busFres * busFres * busFres;
  outgoingLight += vec3(0.60, 0.68, 0.72) * busFres * (0.55 - 0.47 * uNight);
  diffuseColor.a = clamp(mix(diffuseColor.a, 0.88, busFres), 0.0, 1.0);
}
#include <opaque_fragment>`,
      )
  }
  m.customProgramCacheKey = () => 'guilin-bus-glass'
  return m
}

function glassFarMaterial(): THREE.MeshStandardMaterial {
  const m = new THREE.MeshStandardMaterial({ color: 0x1f2b2c, roughness: 0.12, metalness: 0 })
  m.onBeforeCompile = shader => {
    shareAtmosphere(shader)
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform float uNight;')
      .replace(
        '#include <opaque_fragment>',
        `{
  float busFres = 1.0 - clamp(abs(dot(normalize(vViewPosition), normal)), 0.0, 1.0);
  busFres = busFres * busFres * busFres;
  outgoingLight += vec3(0.58, 0.66, 0.70) * busFres * (0.6 - 0.5 * uNight);
  outgoingLight += vec3(1.0, 0.74, 0.46) * uNight * 0.62;
}
#include <opaque_fragment>`,
      )
  }
  m.customProgramCacheKey = () => 'guilin-bus-glass-far'
  return m
}

function flareMaterial(): THREE.MeshBasicMaterial {
  const m = new THREE.MeshBasicMaterial({
    vertexColors: true,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    fog: false,
    side: THREE.DoubleSide,
  })
  m.onBeforeCompile = shader => {
    shareAtmosphere(shader)
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec2 vFlareUv;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvFlareUv = uv;')
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform float uNight;\nvarying vec2 vFlareUv;')
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
{
  float d = length(vFlareUv * 2.0 - 1.0);
  float k = clamp(1.0 - d, 0.0, 1.0);
  diffuseColor.a *= smoothstep(0.08, 0.7, uNight) * k * k;
}`,
      )
  }
  m.customProgramCacheKey = () => 'guilin-bus-flare'
  return m
}

/**
 * 贴地光（model-geometry.buildGroundGlow 的四块承托面共用）：按车身局部 xz 解析出
 * - 车头前方两道柔和头灯锥（近端收窄、约 3m 处最亮、9m 内衰减到零）；
 * - 左右两侧车窗洒落的克制暖琥珀光池，右侧（-X，车门侧）前 / 后门处略强；
 * - 车尾一抹淡红。
 * 70–140m 视距渐隐，uNight 0.1→0.65 渐入；无纹理、零每帧分配。
 */
function groundGlowMaterial(): THREE.MeshBasicMaterial {
  const m = new THREE.MeshBasicMaterial({
    color: 0xffffff,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    fog: false,
    side: THREE.DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  })
  const hl = f(BUS_HALF_LENGTH_M)
  const hw = f(BUS_HALF_WIDTH_M)
  m.onBeforeCompile = shader => {
    shareAtmosphere(shader)
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec2 vGlowXZ;\nvarying float vGlowDepth;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvGlowXZ = position.xz;')
      .replace('#include <project_vertex>', '#include <project_vertex>\nvGlowDepth = -mvPosition.z;')
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform float uNight;\nvarying vec2 vGlowXZ;\nvarying float vGlowDepth;')
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
{
  vec2 p = vGlowXZ;
  float ax = abs(p.x);
  // 头灯双锥：t 沿行进方向 0→1（9m），沿程 t^0.6·(1-t)^1.4（峰值 ≈1 在 2.7m），锥宽 0.42→1.72m
  float tf = clamp((p.y - ${hl} - 0.12) / 9.0, 0.0001, 0.9999);
  float along = 3.39 * pow(tf, 0.6) * pow(1.0 - tf, 1.4);
  float cw = 0.42 + 1.3 * tf;
  float cx = 0.72 + 0.28 * tf;
  float s0 = (p.x - cx) / cw;
  float s1 = (p.x + cx) / cw;
  float head = along * (exp(-2.0 * s0 * s0) + exp(-2.0 * s1 * s1)) * step(${hl}, p.y);
  // 车尾淡红（1.8m 内衰减）
  float tt = clamp((-${hl} - 0.02 - p.y) / 1.8, 0.0, 1.0);
  float tq = (ax - 0.88) / 0.5;
  float tail = (1.0 - tt) * (1.0 - tt) * smoothstep(0.0, 0.08, tt) * exp(-2.6 * tq * tq) * step(p.y, -${hl});
  // 两侧车窗暖光池：贴车身渐入，离车身 0.6m 最亮，约 2m 处消失；沿车长按窗格轻微起伏
  float d = ax - ${hw};
  float dq = (d - 0.62) / 0.78;
  float zWin = smoothstep(-4.9, -3.9, p.y) * (1.0 - smoothstep(3.9, 4.9, p.y));
  float side = smoothstep(-0.12, 0.35, d) * exp(-dq * dq) * zWin * (0.82 + 0.18 * cos(p.y * 2.4));
  // 右侧（-X）前门 / 后门开口处略强
  float df = (p.y - 3.55) / 0.62;
  float dr = (p.y + 0.85) / 0.62;
  float dd = (d - 0.42) / 0.7;
  float door = (exp(-df * df) + exp(-dr * dr)) * exp(-dd * dd) * smoothstep(-0.12, 0.2, d) * step(p.x, 0.0);
  float sideMask = step(abs(p.y), 4.95) * step(${hw} - 0.2, ax);
  vec3 busGround = vec3(1.0, 0.9, 0.72) * head * 0.30
    + vec3(1.0, 0.18, 0.1) * tail * 0.09
    + (vec3(1.0, 0.8, 0.54) * side * 0.12 + vec3(1.0, 0.74, 0.46) * door * 0.1) * sideMask;
  diffuseColor.rgb = busGround;
  diffuseColor.a = (1.0 - smoothstep(70.0, 140.0, vGlowDepth)) * smoothstep(0.1, 0.65, uNight);
}`,
      )
  }
  m.customProgramCacheKey = () => 'guilin-bus-ground-glow'
  return m
}

let shared: BusSharedMaterials | null = null

export function busMaterials(): BusSharedMaterials {
  if (shared) return shared
  const paint = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.4, metalness: 0.04 })
  patchGlow(paint, 'paint', 'guilin-bus-paint')
  const matte = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.88, metalness: 0 })
  patchGlow(matte, 'matte', 'guilin-bus-matte')
  const interior = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.8, metalness: 0 })
  patchGlow(interior, 'cabin', 'guilin-bus-interior')
  const chrome = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.3, metalness: 0.5 })
  patchGlow(chrome, 'cabin', 'guilin-bus-chrome')
  const glassInner = new THREE.MeshStandardMaterial({
    color: 0x9fb5b2,
    roughness: 0.08,
    metalness: 0,
    transparent: true,
    opacity: 0.16,
    depthWrite: false,
    side: THREE.DoubleSide,
  })
  shared = {
    paint,
    matte,
    interior,
    chrome,
    glass: glassMaterial(),
    glassFar: glassFarMaterial(),
    glassInner,
    // 夜间示宽常亮略提（0.5 → 0.7），配合放大的尾灯红晕
    brakeOff: lampMaterial(0x4a1712, 0xff2a1a, 0.0, 0.7, 'brake-off'),
    brakeOn: lampMaterial(0x8a1f16, 0xff2a1a, 1.5, 2.6, 'brake-on'),
    amberOff: lampMaterial(0x6a4612, 0xffa126, 0.0, 0.0, 'amber-off'),
    amberOn: lampMaterial(0xa86c1c, 0xffa126, 1.7, 2.4, 'amber-on'),
    bellOff: lampMaterial(0x7c221b, 0xff3a28, 0.05, 0.22, 'bell-off'),
    bellOn: lampMaterial(0xb02a20, 0xff3a28, 1.6, 2.2, 'bell-on'),
    flare: flareMaterial(),
    groundGlow: groundGlowMaterial(),
  }
  return shared
}

// ---------------------------------------------------------------------------
// 涂装（按 accent 共享）与贴花（按线路共享）
// ---------------------------------------------------------------------------

const liveryCache = new Map<BusAccent, THREE.MeshStandardMaterial>()

export function liveryMaterial(accent: BusAccent): THREE.MeshStandardMaterial {
  const hit = liveryCache.get(accent)
  if (hit) return hit
  const m = new THREE.MeshStandardMaterial({ map: createLiveryTexture(accent), roughness: 0.4, metalness: 0.04 })
  liveryCache.set(accent, m)
  return m
}

const decalCache = new Map<string, THREE.MeshStandardMaterial>()

/** 贴花图集（车牌、朱砂印、投币/刷卡/爱心专座/车门提示），按线路缓存共享。 */
export function decalMaterial(routeCode: string): THREE.MeshStandardMaterial {
  const hit = decalCache.get(routeCode)
  if (hit) return hit
  const m = new THREE.MeshStandardMaterial({
    map: createDecalTexture(routeCode),
    roughness: 0.5,
    metalness: 0,
    alphaTest: 0.45,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -2,
  })
  m.onBeforeCompile = shader => {
    shareAtmosphere(shader)
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform float uNight;')
      .replace(
        '#include <emissivemap_fragment>',
        '#include <emissivemap_fragment>\ntotalEmissiveRadiance += diffuseColor.rgb * uNight * 0.22;',
      )
  }
  m.customProgramCacheKey = () => 'guilin-bus-decal'
  decalCache.set(routeCode, m)
  return m
}

// ---------------------------------------------------------------------------
// 每车独立：LED 点阵牌
// ---------------------------------------------------------------------------

/** 车内报站屏滚动字幕带（纹理 v 区间，见 led-display.ts 图集布局）。 */
export interface LedTickerBand {
  readonly v0: number
  readonly v1: number
}

export function createLedMaterial(map: THREE.Texture, ticker: LedTickerBand): THREE.MeshBasicMaterial {
  const m = new THREE.MeshBasicMaterial({
    map,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -3,
  })
  m.onBeforeCompile = shader => {
    shareAtmosphere(shader)
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform float uNight;\nuniform float uTime;')
      .replace(
        '#include <map_fragment>',
        `#ifdef USE_MAP
{
  vec2 ledUv = vMapUv;
  if (ledUv.y > ${f(ticker.v0)} && ledUv.y < ${f(ticker.v1)}) {
    ledUv.x = fract(ledUv.x + uTime * 0.055);
  }
  vec4 sampledDiffuseColor = textureGrad(map, ledUv, dFdx(vMapUv), dFdy(vMapUv));
  diffuseColor *= sampledDiffuseColor;
  // 点阵 LED 颗粒：近看有像素点，远看自动淡出避免摩尔纹
  vec2 cell = vMapUv * vec2(512.0, 256.0);
  float px = max(fwidth(cell.x), fwidth(cell.y));
  float dotMask = smoothstep(0.62, 0.22, length(fract(cell) - 0.5));
  diffuseColor.rgb *= mix(mix(0.42, 1.12, dotMask), 0.86, clamp(px * 1.4 - 0.4, 0.0, 1.0));
  diffuseColor.rgb *= 0.9 + 0.7 * uNight;
}
#endif`,
      )
  }
  m.customProgramCacheKey = () => `guilin-bus-led-${f(ticker.v0)}-${f(ticker.v1)}`
  return m
}
