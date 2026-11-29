import type { InteractionBubbleKind } from '../sim/types.ts'
import type { DrinksNpcSkinConfig } from './types.ts'

/**
 * 头顶气泡三档「山水印」：
 * - `npc`：NPC 之间的对话 —— 墨青底 + 内缩一道印框线
 * - `player`：对玩家说的话 —— 宣纸底 + 墨字，不画线
 * - `player_call`：叫到玩家自己的号 —— 宣纸底 + 底边一道朱砂（同屏至多 1 个）
 */
export type BubbleTier = 'npc' | 'player' | 'player_call'

/** 台词默认对谁说；`silent` 的互动不出气泡，交给动作表现。 */
export type BubbleAudience = 'npc' | 'player' | 'silent'

export interface DialogueCopySpec {
  readonly kind: InteractionBubbleKind
  readonly templates: readonly string[]
  readonly priority: number
  readonly audience: BubbleAudience
}

/** 制茶 / 补料 / 收桌只做动作，不出气泡。 */
export const SILENT_BUBBLE_KINDS: ReadonlySet<InteractionBubbleKind> = new Set<InteractionBubbleKind>([
  'making',
  'restock',
  'clean_table',
])

export const BUBBLE_MAX_CHARS = 8

/**
 * 短台词表：<= 8 字、不带品牌名、不带感叹号；与 skin 解耦（skin 只能覆盖，覆盖同样过净化）。
 * `{var}` 由 sim 的 `interactionTextVar` 填入（号码 / 品名 / 找零）。
 */
export const DRINKS_DIALOGUE_COPY: Readonly<Record<InteractionBubbleKind, DialogueCopySpec>> = {
  clerk_greet_player: { kind: 'clerk_greet_player', templates: ['欢迎光临', '里边请'], priority: 100, audience: 'player' },
  remind_cut_in: { kind: 'remind_cut_in', templates: ['请按序排队', '队尾在后面'], priority: 98, audience: 'player' },
  queue_yield_player: { kind: 'queue_yield_player', templates: ['您先请', '借让一下'], priority: 94, audience: 'player' },
  handover_cup: { kind: 'handover_cup', templates: ['请拿好', '您的饮品'], priority: 92, audience: 'npc' },
  complain_leave: { kind: 'complain_leave', templates: ['等太久了', '下次再来'], priority: 91, audience: 'npc' },
  receive_cup: { kind: 'receive_cup', templates: ['谢谢', '收到了'], priority: 90, audience: 'npc' },
  call_number: { kind: 'call_number', templates: ['{var}请取餐', '请取{var}'], priority: 88, audience: 'npc' },
  look_up_called: { kind: 'look_up_called', templates: ['叫我了', '来了'], priority: 86, audience: 'npc' },
  order_ask: { kind: 'order_ask', templates: ['喝点什么', '要冰的吗'], priority: 82, audience: 'npc' },
  order_reply: { kind: 'order_reply', templates: ['来杯{var}', '少冰七分糖'], priority: 81, audience: 'npc' },
  make_change: { kind: 'make_change', templates: ['找您{var}', '扫码好了'], priority: 80, audience: 'npc' },
  urge_order: { kind: 'urge_order', templates: ['快好了吗', '还要多久'], priority: 78, audience: 'npc' },
  receive_change: { kind: 'receive_change', templates: ['收好了', '谢谢'], priority: 76, audience: 'npc' },
  clerk_reassure: { kind: 'clerk_reassure', templates: ['马上就好', '稍等片刻'], priority: 74, audience: 'npc' },
  chat_pair_a: { kind: 'chat_pair_a', templates: ['好喝不贵', '人好多呀'], priority: 72, audience: 'npc' },
  chat_pair_b: { kind: 'chat_pair_b', templates: ['等下一起走', '今天真热闹'], priority: 71, audience: 'npc' },
  take_photo: { kind: 'take_photo', templates: ['拍一张', '真出片'], priority: 70, audience: 'npc' },
  claim_seat: { kind: 'claim_seat', templates: ['这有空座', '我先坐这'], priority: 64, audience: 'npc' },
  yield_way: { kind: 'yield_way', templates: ['借过', '您先走'], priority: 52, audience: 'npc' },
  clean_table: { kind: 'clean_table', templates: [], priority: 0, audience: 'silent' },
  restock: { kind: 'restock', templates: [], priority: 0, audience: 'silent' },
  making: { kind: 'making', templates: [], priority: 0, audience: 'silent' },
}

export interface BubbleTierPaint {
  readonly bg: string
  readonly ink: string
  /** 一面只有一道线：`frame` 内缩印框、`base` 底边朱砂、`none` 不画线 */
  readonly lineMode: 'frame' | 'base' | 'none'
  readonly line: string | null
}

export const DRINKS_BUBBLE_TIER_PAINT: Readonly<Record<BubbleTier, BubbleTierPaint>> = {
  npc: { bg: '#162421', ink: '#f4efe2', lineMode: 'frame', line: 'rgba(244, 239, 226, 0.42)' },
  player: { bg: '#f4efe2', ink: '#14211e', lineMode: 'none', line: null },
  player_call: { bg: '#f4efe2', ink: '#14211e', lineMode: 'base', line: '#a9503c' },
}

export interface ResolvedBadgeVisual {
  key: string
  text: string
  tier: BubbleTier
  /** 档位线色（无线档为墨色），保留旧字段名便于外部读取 */
  accent: string
  bg: string
  ink: string
  priority: number
}

export interface ResolveBadgeContext {
  /** 这句话是对玩家说的（如递给玩家的单） */
  towardPlayer?: boolean
  /** `call_number` 叫到的是玩家自己的单 */
  playerCall?: boolean
}

function countChars(text: string): number {
  return Array.from(text).length
}

function clampChars(text: string, max: number): string {
  const chars = Array.from(text)
  return chars.length > max ? chars.slice(0, max).join('') : text
}

/** 去感叹号、去品牌名、压空白并截到 8 字。 */
export function sanitizeBubbleText(raw: string, brandName?: string | null): string {
  let text = raw.replace(/\{brand\}/g, '').replace(/[!！]/g, '')
  const brand = (brandName ?? '').trim()
  if (brand) {
    text = text.split(brand).join('')
    const short = Array.from(brand).slice(0, 4).join('')
    if (countChars(short) >= 2) text = text.split(short).join('')
  }
  text = text.replace(/\s+/g, '').trim()
  return clampChars(text, BUBBLE_MAX_CHARS)
}

function resolveTier(spec: DialogueCopySpec, ctx: ResolveBadgeContext | undefined): BubbleTier {
  if (spec.kind === 'call_number' && ctx?.playerCall) return 'player_call'
  if (spec.audience === 'player' || ctx?.towardPlayer) return 'player'
  return 'npc'
}

export function resolveInteractionBadge(
  kind: InteractionBubbleKind | null,
  skin: DrinksNpcSkinConfig,
  textVar: string | null,
  variantIndex = 0,
  ctx?: ResolveBadgeContext,
): ResolvedBadgeVisual | null {
  if (!kind) return null
  const spec = DRINKS_DIALOGUE_COPY[kind]
  if (!spec || spec.audience === 'silent' || SILENT_BUBBLE_KINDS.has(kind)) return null

  const varStr = Array.from((textVar ?? '').replace(/\s+/g, '')).slice(0, 5).join('')
  const fill = (tpl: string) => sanitizeBubbleText(tpl.replace(/\{var\}/g, varStr), skin.shopBrandName)

  const overrideList = skin.dialogueOverrides?.[kind]
  const pool = overrideList && overrideList.length > 0 ? overrideList : spec.templates
  const pick = (list: readonly string[]) => list[Math.abs(Math.trunc(variantIndex)) % list.length] ?? list[0]!
  let text =
    kind === 'clerk_greet_player' && skin.greetingLine ? fill(skin.greetingLine) : fill(pick(pool))
  // 覆盖文案净化后过短（如只剩品牌名）时回退到默认短台词
  if (countChars(text) < 2 && spec.templates.length > 0) text = fill(pick(spec.templates))
  if (countChars(text) < 1) return null

  const tier = resolveTier(spec, ctx)
  const paint = DRINKS_BUBBLE_TIER_PAINT[tier]
  return {
    key: `${tier}:${text}`,
    text,
    tier,
    accent: paint.line ?? paint.ink,
    bg: paint.bg,
    ink: paint.ink,
    priority: spec.priority,
  }
}
