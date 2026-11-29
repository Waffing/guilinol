import * as THREE from 'three'
import { DRINKS_BUBBLE_TIER_PAINT, type BubbleTier, type ResolvedBadgeVisual } from './dialogue-copy.ts'

/** 气泡贴图 LRU 上限：淘汰与 dispose 时释放 CanvasTexture */
export const BUBBLE_TEXTURE_LRU_LIMIT = 24
/** 同屏气泡上限 */
export const BUBBLE_MAX_VISIBLE = 4
/** 每个气泡至少停留时长（防闪烁） */
export const BUBBLE_MIN_DWELL_SEC = 1.8
/** 2–9 m 内保持的屏幕视觉高度（CSS px） */
export const BUBBLE_SCREEN_PX = 28
export const BUBBLE_HOLD_NEAR_M = 2
export const BUBBLE_HOLD_FAR_M = 9
/** 13–16 m 线性淡出，> 16 m 隐藏 */
export const BUBBLE_FADE_START_M = 13
export const BUBBLE_HIDE_M = 16
/** 只保留一次性轻入场，不做上下浮动循环 */
export const BUBBLE_ENTER_SEC = 0.18

export const BUBBLE_CANVAS_H = 64
const CANVAS_PER_SCREEN_PX = BUBBLE_CANVAS_H / BUBBLE_SCREEN_PX
const BUBBLE_FONT_PX = 30
const BUBBLE_PAD_X = 20
/** 底边朱砂 3 px（屏幕）→ 画布像素 */
const BASE_LINE_PX = Math.round(3 * CANVAS_PER_SCREEN_PX)
/** 印框离边 3 px、线宽 1 px（屏幕）→ 画布像素 */
const FRAME_INSET_PX = Math.round(3 * CANVAS_PER_SCREEN_PX)
const FRAME_LINE_PX = Math.max(2, Math.round(CANVAS_PER_SCREEN_PX))
const BUBBLE_FONT = `600 ${BUBBLE_FONT_PX}px "Noto Serif SC", "Source Han Serif SC", "Songti SC", serif`

/** 打分：档位 + 优先级 − 距离 */
export const BUBBLE_TIER_SCORE: Readonly<Record<BubbleTier, number>> = { player_call: 400, player: 200, npc: 0 }
const BUBBLE_DIST_PENALTY = 4
const DEFAULT_VIEW_DIST_M = 6

export interface BubbleCanvas2DLike {
  font: string
  fillStyle: unknown
  strokeStyle: unknown
  lineWidth: number
  textAlign: string
  textBaseline: string
  clearRect(x: number, y: number, w: number, h: number): void
  fillRect(x: number, y: number, w: number, h: number): void
  strokeRect(x: number, y: number, w: number, h: number): void
  fillText(text: string, x: number, y: number): void
  measureText(text: string): { width: number }
}

export interface BubbleCanvasLike {
  width: number
  height: number
  getContext(type: '2d'): BubbleCanvas2DLike | null
}

export type BubbleCanvasFactory = () => BubbleCanvasLike | null

function defaultCanvasFactory(): BubbleCanvasLike | null {
  if (typeof document === 'undefined' || typeof document.createElement !== 'function') return null
  try {
    const canvas = document.createElement('canvas') as unknown as BubbleCanvasLike
    return canvas && typeof canvas.getContext === 'function' ? canvas : null
  } catch {
    return null
  }
}

/** 无尾矩形签条：一面只有一道线（墨青印框 / 宣纸无线 / 宣纸底边朱砂）。返回宽高比，失败返回 0。 */
export function paintBubbleCanvas(canvas: BubbleCanvasLike, badge: Pick<ResolvedBadgeVisual, 'text' | 'tier'>): number {
  const probe = canvas.getContext('2d')
  if (!probe) return 0
  probe.font = BUBBLE_FONT
  const measured = Number(probe.measureText(badge.text)?.width)
  const textW = Number.isFinite(measured) && measured > 0 ? measured : BUBBLE_FONT_PX * Array.from(badge.text).length
  const h = BUBBLE_CANVAS_H
  const w = Math.max(Math.round(h * 1.5), Math.ceil((textW + BUBBLE_PAD_X * 2) / 4) * 4)
  canvas.width = w
  canvas.height = h
  const ctx = canvas.getContext('2d')
  if (!ctx) return 0
  const paint = DRINKS_BUBBLE_TIER_PAINT[badge.tier]
  ctx.clearRect(0, 0, w, h)
  ctx.fillStyle = paint.bg
  ctx.fillRect(0, 0, w, h)
  if (paint.lineMode === 'frame' && paint.line) {
    const inset = FRAME_INSET_PX + FRAME_LINE_PX * 0.5
    ctx.strokeStyle = paint.line
    ctx.lineWidth = FRAME_LINE_PX
    ctx.strokeRect(inset, inset, w - inset * 2, h - inset * 2)
  } else if (paint.lineMode === 'base' && paint.line) {
    ctx.fillStyle = paint.line
    ctx.fillRect(0, h - BASE_LINE_PX, w, BASE_LINE_PX)
  }
  ctx.font = BUBBLE_FONT
  ctx.fillStyle = paint.ink
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  const textMidY = paint.lineMode === 'base' ? (h - BASE_LINE_PX) * 0.5 + 1 : h * 0.5 + 1
  ctx.fillText(badge.text, w * 0.5, textMidY)
  return w / h
}

export interface BubbleTextureEntry {
  readonly texture: THREE.CanvasTexture
  readonly aspect: number
}

/** 气泡贴图 LRU：按 `badge.key` 缓存，超过上限淘汰最久未用（正在显示的键被钉住不淘汰）。 */
export class BubbleTextureLru {
  readonly limit: number
  private readonly canvasFactory: BubbleCanvasFactory
  private readonly map = new Map<string, BubbleTextureEntry>()
  private pinned: ReadonlySet<string> = new Set()
  evictedCount = 0
  disposedCount = 0

  constructor(
    limit = BUBBLE_TEXTURE_LRU_LIMIT,
    canvasFactory: BubbleCanvasFactory = defaultCanvasFactory,
  ) {
    this.limit = limit
    this.canvasFactory = canvasFactory
  }

  get size(): number {
    return this.map.size
  }

  has(key: string): boolean {
    return this.map.has(key)
  }

  keys(): string[] {
    return [...this.map.keys()]
  }

  setPinned(keys: ReadonlySet<string>): void {
    this.pinned = keys
  }

  touch(key: string): void {
    const hit = this.map.get(key)
    if (!hit) return
    this.map.delete(key)
    this.map.set(key, hit)
  }

  acquire(badge: Pick<ResolvedBadgeVisual, 'key' | 'text' | 'tier'>): BubbleTextureEntry | null {
    const hit = this.map.get(badge.key)
    if (hit) {
      this.touch(badge.key)
      return hit
    }
    const canvas = this.canvasFactory()
    if (!canvas) return null
    const aspect = paintBubbleCanvas(canvas, badge)
    if (!(aspect > 0)) return null
    const texture = new THREE.CanvasTexture(canvas as unknown as HTMLCanvasElement)
    texture.colorSpace = THREE.SRGBColorSpace
    texture.needsUpdate = true
    const entry: BubbleTextureEntry = { texture, aspect }
    this.map.set(badge.key, entry)
    this.evict()
    return entry
  }

  private evict(): void {
    let guard = this.map.size
    while (this.map.size > this.limit && guard-- > 0) {
      let victim: string | null = null
      for (const key of this.map.keys()) {
        if (!this.pinned.has(key)) {
          victim = key
          break
        }
      }
      if (victim === null) return
      const entry = this.map.get(victim)!
      this.map.delete(victim)
      entry.texture.dispose()
      this.evictedCount++
      this.disposedCount++
    }
  }

  dispose(): void {
    for (const entry of this.map.values()) {
      entry.texture.dispose()
      this.disposedCount++
    }
    this.map.clear()
  }
}

export interface BubbleCandidate {
  entityKey: string
  badge: ResolvedBadgeVisual
}

export interface BubbleViewInfo {
  /** 竖直视场角（弧度） */
  fovRad: number
  /** 视口 CSS 像素高度 */
  viewportHeightPx: number
}

export interface BubbleVisibleInfo {
  entityKey: string
  text: string
  tier: BubbleTier
  opacity: number
  worldHeight: number
  distanceM: number
  shownAtSec: number
}

interface BubbleSlot {
  readonly sprite: THREE.Sprite
  readonly material: THREE.SpriteMaterial
  entityKey: string | null
  badge: ResolvedBadgeVisual | null
  aspect: number
  shownAt: number
  score: number
  distance: number
  worldHeight: number
}

export interface DrinksBubbleLayerOptions {
  maxVisible?: number
  enabled?: boolean
  lruLimit?: number
  canvasFactory?: BubbleCanvasFactory
}

/** 世界高度：使气泡在距离 d 处投影约 `BUBBLE_SCREEN_PX` 像素高 */
export function bubbleWorldHeightAt(distanceM: number, view: BubbleViewInfo): number {
  const d = THREE.MathUtils.clamp(distanceM, BUBBLE_HOLD_NEAR_M, BUBBLE_HOLD_FAR_M)
  const vh = Math.max(240, view.viewportHeightPx)
  return (BUBBLE_SCREEN_PX * 2 * d * Math.tan(view.fovRad * 0.5)) / vh
}

/** 13–16 m 线性淡出，> 16 m 为 0 */
export function bubbleDistanceFade(distanceM: number): number {
  if (distanceM <= BUBBLE_FADE_START_M) return 1
  if (distanceM >= BUBBLE_HIDE_M) return 0
  return 1 - (distanceM - BUBBLE_FADE_START_M) / (BUBBLE_HIDE_M - BUBBLE_FADE_START_M)
}

export function scoreBubble(badge: Pick<ResolvedBadgeVisual, 'tier' | 'priority'>, distanceM: number): number {
  return BUBBLE_TIER_SCORE[badge.tier] + badge.priority - distanceM * BUBBLE_DIST_PENALTY
}

/** 头顶气泡层：同屏 <= 4、朱砂叫号 <= 1、每条至少停留 1.8 s、距离换算恒定屏幕高度。 */
export class DrinksBubbleLayer {
  readonly group = new THREE.Group()
  readonly cache: BubbleTextureLru
  private readonly slots: BubbleSlot[] = []
  private readonly maxVisible: number
  private enabled: boolean
  private visibleCount = 0
  private readonly tmpPinned = new Set<string>()
  private readonly candByEntity = new Map<string, BubbleCandidate>()

  constructor(opts: DrinksBubbleLayerOptions = {}) {
    this.maxVisible = Math.max(0, Math.min(BUBBLE_MAX_VISIBLE, Math.floor(opts.maxVisible ?? BUBBLE_MAX_VISIBLE)))
    this.enabled = opts.enabled ?? true
    this.cache = new BubbleTextureLru(opts.lruLimit ?? BUBBLE_TEXTURE_LRU_LIMIT, opts.canvasFactory)
    this.group.name = 'drinks-npc-bubbles'
    for (let i = 0; i < this.maxVisible; i++) {
      const material = new THREE.SpriteMaterial({
        transparent: true,
        depthTest: true,
        depthWrite: false,
        toneMapped: false,
        fog: false,
        opacity: 0,
      })
      const sprite = new THREE.Sprite(material)
      sprite.name = `drinks-npc-bubble-${i}`
      sprite.visible = false
      sprite.renderOrder = 2
      sprite.center.set(0.5, 0)
      this.group.add(sprite)
      this.slots.push({
        sprite,
        material,
        entityKey: null,
        badge: null,
        aspect: 1,
        shownAt: 0,
        score: 0,
        distance: 0,
        worldHeight: 0,
      })
    }
  }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled
    if (!enabled) for (const slot of this.slots) this.release(slot)
  }

  getVisibleCount(): number {
    return this.visibleCount
  }

  getVisible(): BubbleVisibleInfo[] {
    const out: BubbleVisibleInfo[] = []
    for (const slot of this.slots) {
      if (!slot.sprite.visible || !slot.badge || !slot.entityKey) continue
      out.push({
        entityKey: slot.entityKey,
        text: slot.badge.text,
        tier: slot.badge.tier,
        opacity: slot.material.opacity,
        worldHeight: slot.worldHeight,
        distanceM: slot.distance,
        shownAtSec: slot.shownAt,
      })
    }
    return out
  }

  private release(slot: BubbleSlot): void {
    slot.entityKey = null
    slot.badge = null
    slot.material.map = null
    slot.material.opacity = 0
    slot.sprite.visible = false
  }

  private assign(slot: BubbleSlot, cand: BubbleCandidate, nowSec: number): boolean {
    const tex = this.cache.acquire(cand.badge)
    if (!tex) return false
    slot.entityKey = cand.entityKey
    slot.badge = cand.badge
    slot.aspect = tex.aspect
    slot.shownAt = nowSec
    if (slot.material.map !== tex.texture) {
      slot.material.map = tex.texture
      slot.material.needsUpdate = true
    }
    return true
  }

  update(
    cands: readonly BubbleCandidate[],
    anchors: ReadonlyMap<string, THREE.Vector3>,
    nowSec: number,
    cameraPos: THREE.Vector3 | undefined,
    view: BubbleViewInfo,
  ): number {
    if (!this.enabled || this.maxVisible === 0) {
      this.visibleCount = 0
      return 0
    }
    const distOf = (key: string): number => {
      const a = anchors.get(key)
      if (!a) return Infinity
      return cameraPos ? a.distanceTo(cameraPos) : DEFAULT_VIEW_DIST_M
    }

    this.candByEntity.clear()
    for (const c of cands) {
      const prev = this.candByEntity.get(c.entityKey)
      if (!prev || c.badge.priority > prev.badge.priority) this.candByEntity.set(c.entityKey, c)
    }

    // 1. 已显示的气泡：实体离场/超距即撤；互动结束后仍保底停留 1.8 s；换句也须等停留期满
    for (const slot of this.slots) {
      if (!slot.entityKey || !slot.badge) continue
      const d = distOf(slot.entityKey)
      if (!Number.isFinite(d) || d > BUBBLE_HIDE_M) {
        this.release(slot)
        continue
      }
      const dwellDone = nowSec - slot.shownAt >= BUBBLE_MIN_DWELL_SEC
      const cand = this.candByEntity.get(slot.entityKey)
      if (cand) {
        if (cand.badge.key !== slot.badge.key && dwellDone) {
          if (cand.badge.tier === 'player_call' && slot.badge.tier !== 'player_call' && this.countTier('player_call') >= 1) {
            // 朱砂叫号同屏至多一个：已有其他叫号时保持原句
          } else if (!this.assign(slot, cand, nowSec)) {
            this.release(slot)
            continue
          }
        }
      } else if (dwellDone) {
        this.release(slot)
        continue
      }
      slot.distance = d
      slot.score = scoreBubble(slot.badge!, d)
    }

    // 2. 新候选按「档位 + 优先级 − 距离」排序，补空位或顶替停留期满且分更低的气泡
    const pending: Array<{ cand: BubbleCandidate; score: number; d: number }> = []
    for (const cand of this.candByEntity.values()) {
      if (this.slots.some(s => s.entityKey === cand.entityKey)) continue
      const d = distOf(cand.entityKey)
      if (!Number.isFinite(d) || d > BUBBLE_HIDE_M) continue
      pending.push({ cand, score: scoreBubble(cand.badge, d), d })
    }
    pending.sort((a, b) => b.score - a.score)
    let callCount = this.countTier('player_call')
    for (const p of pending) {
      if (p.cand.badge.tier === 'player_call' && callCount >= 1) continue
      let slot = this.slots.find(s => !s.entityKey)
      if (!slot) {
        let weakest: BubbleSlot | undefined
        for (const s of this.slots) {
          if (nowSec - s.shownAt < BUBBLE_MIN_DWELL_SEC) continue
          if (s.score >= p.score) continue
          if (!weakest || s.score < weakest.score) weakest = s
        }
        if (!weakest) continue
        if (weakest.badge?.tier === 'player_call') callCount--
        this.release(weakest)
        slot = weakest
      }
      if (!this.assign(slot, p.cand, nowSec)) continue
      slot.distance = p.d
      slot.score = p.score
      if (p.cand.badge.tier === 'player_call') callCount++
    }

    // 3. 布局：恒定屏幕高度、一次性轻入场、远处淡出；同位气泡上下错开
    this.tmpPinned.clear()
    let visible = 0
    const placed: BubbleSlot[] = []
    for (const slot of this.slots) {
      if (!slot.entityKey || !slot.badge) continue
      const anchor = anchors.get(slot.entityKey)
      if (!anchor) {
        this.release(slot)
        continue
      }
      this.tmpPinned.add(slot.badge.key)
      this.cache.touch(slot.badge.key)
      const enter = THREE.MathUtils.clamp((nowSec - slot.shownAt) / BUBBLE_ENTER_SEC, 0, 1)
      const ease = 1 - (1 - enter) ** 3
      const fade = bubbleDistanceFade(slot.distance)
      const h = bubbleWorldHeightAt(slot.distance, view)
      slot.worldHeight = h
      const s = h * (0.92 + 0.08 * ease)
      slot.sprite.scale.set(s * slot.aspect, s, 1)
      slot.sprite.position.copy(anchor)
      for (const other of placed) {
        const dx = other.sprite.position.x - slot.sprite.position.x
        const dz = other.sprite.position.z - slot.sprite.position.z
        const dy = slot.sprite.position.y - other.sprite.position.y
        if (dx * dx + dz * dz < 0.36 && Math.abs(dy) < h * 1.1) {
          slot.sprite.position.y = other.sprite.position.y + Math.max(h, other.worldHeight) * 1.15
        }
      }
      slot.material.opacity = ease * fade
      slot.sprite.visible = slot.material.opacity > 0.01
      if (slot.sprite.visible) {
        visible++
        placed.push(slot)
      }
    }
    this.cache.setPinned(this.tmpPinned)
    this.visibleCount = visible
    return visible
  }

  private countTier(tier: BubbleTier): number {
    let n = 0
    for (const s of this.slots) if (s.entityKey && s.badge?.tier === tier) n++
    return n
  }

  dispose(): void {
    for (const slot of this.slots) {
      this.release(slot)
      slot.material.dispose()
    }
    this.cache.dispose()
    this.group.removeFromParent()
  }
}
