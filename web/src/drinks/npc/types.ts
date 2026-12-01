import type * as THREE from 'three'
import type { DrinksSim, InteractionBubbleKind } from '../sim/types.ts'
import type { BubbleCanvasFactory, BubbleVisibleInfo } from './bubbles.ts'
import type { DrinksFigureModulesLoader, DrinksFigurePoolStatus } from './figure-pool.ts'

export interface DrinksNpcSkinConfig {
  shopBrandName: string
  greetingLine?: string
  dialogueOverrides?: Partial<Record<InteractionBubbleKind, readonly string[]>>
  clerkShirtColor: string
  clerkApronColor: string
  clerkCapColor: string
  clerkPantsColor: string
  cupBrandBandColor: string
}

export interface DrinksNpcRendererOptions {
  scene: THREE.Scene
  /** Optional parent group under a single root node (takes precedence over attaching directly to `scene`). */
  parent?: THREE.Object3D
  sim: DrinksSim
  skin?: Partial<DrinksNpcSkinConfig>
  /** 硬上限 13（5 店员 + 8 顾客） */
  maxNpcs?: number
  /** 硬上限 4 */
  maxVisibleBadges?: number
  showBadges?: boolean
  worldOrigin?: readonly [number, number, number]
  worldYaw?: number
  sampleGroundY?: (wx: number, wz: number) => number
  /** 'auto'（默认）：仅真实浏览器加载 figure_m / figure_f；false 强制占位容器 */
  figures?: boolean | 'auto'
  /** 测试 / 预览可注入主线角色基座加载器 */
  figureLoader?: DrinksFigureModulesLoader
  /** 用于把气泡换算成恒定屏幕高度（读取 PerspectiveCamera.fov） */
  camera?: THREE.Camera
  /** 视口 CSS 像素高度（默认 window.innerHeight，Node 下 720） */
  viewportHeightPx?: () => number
  /** 气泡画布工厂（默认 document.createElement('canvas')；Node 无 DOM 时不出贴图） */
  bubbleCanvasFactory?: BubbleCanvasFactory
}

export interface DrinksNpcMetrics {
  activeTotal: number
  clerksCount: number
  customersCount: number
  visibleCount: number
  visibleBadgeCount: number
  holdingCupCount: number
  seatedCount: number
  dirtySeatsCount: number
  /** 保留字段：等同 `drawCallsEstimate` */
  drawCallLayers: number
  lastUpdateMs: number
  peakTotal: number
  /** 已换上主线 figure 角色的 NPC 数 */
  figureReadyCount: number
  /** 仍在用占位容器的 NPC 数（浏览器模板加载完成后应为 0） */
  fallbackCount: number
  /** NPC 层估算 draw call（人物 + 配件 + 手持杯 + 桌面脏杯 + 气泡），红线 <= 160 */
  drawCallsEstimate: number
  bubbleTextureCount: number
  figureTemplateCount: number
  figurePoolStatus: DrinksFigurePoolStatus
}

/** 两肩连线叉乘推导的人物正前向与 sim 朝向对照（渲染器根节点坐标系） */
export interface DrinksNpcFacingProbe {
  id: string
  isClerk: boolean
  isFigure: boolean
  seated: boolean
  speed: number
  x: number
  z: number
  simYaw: number
  forwardX: number
  forwardZ: number
  dot: number
}

export interface DrinksNpcRenderer {
  readonly group: THREE.Group
  step(dtSec: number, cameraPos?: THREE.Vector3): void
  getMetrics(): DrinksNpcMetrics
  getFacingProbes(): DrinksNpcFacingProbe[]
  getVisibleBubbles(): BubbleVisibleInfo[]
  /** 模板加载完成（true）或不可用 / 已释放（false） */
  whenFiguresReady(): Promise<boolean>
  setSkin(skin: Partial<DrinksNpcSkinConfig>): void
  dispose(): void
}
