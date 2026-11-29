export * from './types.ts'
export {
  BUBBLE_MAX_CHARS,
  DRINKS_BUBBLE_TIER_PAINT,
  DRINKS_DIALOGUE_COPY,
  resolveInteractionBadge,
  sanitizeBubbleText,
  SILENT_BUBBLE_KINDS,
  type BubbleAudience,
  type BubbleTier,
  type DialogueCopySpec,
  type ResolveBadgeContext,
  type ResolvedBadgeVisual,
} from './dialogue-copy.ts'
export {
  DEFAULT_DRINKS_NPC_SKIN,
  resolveDrinksNpcSkin,
  getInteractionBadgeVisual,
  type BadgeVisual,
} from './palette.ts'
export {
  BUBBLE_FADE_START_M,
  BUBBLE_HIDE_M,
  BUBBLE_MAX_VISIBLE,
  BUBBLE_MIN_DWELL_SEC,
  BUBBLE_SCREEN_PX,
  BUBBLE_TEXTURE_LRU_LIMIT,
  BubbleTextureLru,
  DrinksBubbleLayer,
  bubbleDistanceFade,
  bubbleWorldHeightAt,
  paintBubbleCanvas,
  scoreBubble,
  type BubbleCandidate,
  type BubbleCanvasFactory,
  type BubbleCanvasLike,
  type BubbleViewInfo,
  type BubbleVisibleInfo,
} from './bubbles.ts'
export {
  NPC_FIGURE_KINDS,
  NPC_WALK_STRIDE_MPS,
  DrinksFigurePool,
  DrinksNpcAccessories,
  NpcFigure,
  canLoadFigureModels,
  countDrawCalls,
  deriveShoulderForward,
  type ArmAim,
  type DrinksFigureModules,
  type DrinksFigureModulesLoader,
  type DrinksFigurePoolStatus,
  type NpcDriveState,
  type NpcFigureKind,
} from './figure-pool.ts'
export { createDrinksNpcRenderer, DRINKS_NPC_DRAW_CALL_BUDGET, DRINKS_NPC_MAX_TOTAL } from './renderer.ts'
export { mountDrinksNpcPreview, type DrinksNpcPreviewHandle } from './preview.ts'
