/**
 * Shared SSOT outfit catalog helpers for the Character Creator & unit tests (`web/src/ui/outfit-catalog.ts`).
 *
 * Pure data + color/craft computation with zero DOM dependencies so Node tests and browser UI share
 * the exact same filtering rules, style buckets, fabric patterns, and random mix logic.
 */

import {AVATAR_OUTFIT_SLOTS, looks, starterOutfit, type Avatar} from '../../../lib/avatar'
import {
  BOTTOM_CRAFT,
  DEFAULT_EQUIPPED_OUTFIT,
  OUTFIT_ITEMS,
  OUTFIT_ITEMS_BY_ID,
  OUTFIT_PRESETS,
  TOP_CRAFT,
  type BottomCraft,
  type EquippedOutfit,
  type GarmentFabric,
  type OutfitItemDef,
  type OutfitPresetDef,
  type OutfitSlot,
  type OutfitStyleTag,
  type TopCraft,
} from '../game/catalog'

export type CreatorOutfitSlot = OutfitSlot

export const CREATOR_SLOT_LABELS: Readonly<Record<OutfitSlot, string>> = {
  top: '上衣',
  bottom: '下装',
  shoes: '鞋履',
  hat: '头饰',
  bag: '背饰',
}

export const CREATOR_SLOT_GLYPHS: Readonly<Record<OutfitSlot, string>> = {
  top: '衣',
  bottom: '裤',
  shoes: '鞋',
  hat: '帽',
  bag: '包',
}

export const CREATOR_OUTFIT_STYLES: readonly {id: OutfitStyleTag; label: string}[] = [
  {id: 'street', label: '街头'},
  {id: 'casual', label: '休闲'},
  {id: 'retro', label: '复古'},
  {id: 'tech', label: '机能'},
  {id: 'guochao', label: '国潮'},
  {id: 'commute', label: '通勤'},
  {id: 'sport', label: '运动'},
]

const STYLE_LABELS: Readonly<Record<OutfitStyleTag, string>> = Object.fromEntries(
  CREATOR_OUTFIT_STYLES.map((s) => [s.id, s.label]),
) as Record<OutfitStyleTag, string>

const STYLE_BY_FAMILY: Readonly<Record<string, OutfitStyleTag>> = {
  default: 'casual',
  guilin: 'street',
  linen: 'casual',
  rider: 'tech',
  lijiang: 'tech',
  night: 'tech',
  guochao: 'guochao',
  traffic: 'commute',
}

const STYLE_BY_LOOK: Readonly<Record<string, OutfitStyleTag>> = {
  sport: 'street',
  outdoor: 'casual',
  chinese: 'tech',
  office: 'commute',
  campus: 'sport',
  hoodie: 'street',
  shell: 'tech',
  denim: 'retro',
  plaid: 'retro',
  knit: 'retro',
  track: 'sport',
}

const FABRIC_PATTERN: Readonly<Record<GarmentFabric, string>> = {
  jersey: 'jersey',
  fleece: 'fleece',
  linen: 'linen',
  twill: 'twill',
  denim: 'denim',
  rib: 'rib',
  corduroy: 'corduroy',
  ripstop: 'ripstop',
  ballistic: 'nylon',
  suiting: 'suiting',
  crepe: 'crepe',
  softshell: 'softshell',
  canvas: 'canvas',
  check: 'check',
  pique: 'pique',
}

/** Excludes NPC-only uniforms and traffic volunteer / duty pieces from the character creator wardrobe. */
export function isSpecialDutyOutfitId(id: string): boolean {
  return id.includes('_traffic_') || id === 'outfit_traffic_volunteer'
}

export function isCreatorSelectableItem(item: OutfitItemDef, ownedItemSet?: ReadonlySet<string>): boolean {
  if (item.npcOnly || isSpecialDutyOutfitId(item.id)) return false
  return item.defaultOwned === true || (ownedItemSet?.has(item.id) ?? false)
}

export function isCreatorSelectablePreset(
  preset: OutfitPresetDef,
  ownedItemSet?: ReadonlySet<string>,
  ownedPresetSet?: ReadonlySet<string>,
): boolean {
  if (isSpecialDutyOutfitId(preset.id)) return false
  if (Object.values(preset.items).some((id) => isSpecialDutyOutfitId(id))) return false
  if (preset.defaultOwned === true) return true
  if (ownedPresetSet?.has(preset.id)) return true
  if (ownedItemSet && Object.values(preset.items).every((id) => ownedItemSet.has(id))) return true
  return false
}

export interface CreatorOutfitCatalog {
  presets: readonly OutfitPresetDef[]
  slots: Readonly<Record<OutfitSlot, readonly OutfitItemDef[]>>
  visibleSlots: readonly OutfitSlot[]
}

/**
 * Dynamically derives selectable outfits for the character creator directly from `OUTFIT_ITEMS` / `OUTFIT_PRESETS`.
 * Accepts optional source lists so tests can verify dynamic SSOT propagation with synthetic additions.
 */
export function getCreatorOutfitCatalog(
  ownedItemIds?: readonly string[],
  ownedPresetIds?: readonly string[],
  sourceItems: readonly OutfitItemDef[] = OUTFIT_ITEMS,
  sourcePresets: readonly OutfitPresetDef[] = OUTFIT_PRESETS,
): CreatorOutfitCatalog {
  const ownedItems = ownedItemIds ? new Set(ownedItemIds) : undefined
  const ownedPresets = ownedPresetIds ? new Set(ownedPresetIds) : undefined

  const slots: Record<OutfitSlot, OutfitItemDef[]> = {
    top: [],
    bottom: [],
    shoes: [],
    hat: [],
    bag: [],
  }
  for (const item of sourceItems) {
    if (!isCreatorSelectableItem(item, ownedItems)) continue
    slots[item.slot].push(item)
  }

  // Place the newest IDOK-674 free daily pieces & default basics cleanly ahead while preserving catalog order within groups.
  const sortOrder = (item: OutfitItemDef): number => {
    if (item.id.endsWith('_none')) return 0
    if (item.id.includes('_daily_')) return 1
    if (item.id.includes('_default_')) return 2
    if (item.id.includes('_starter_')) return 3
    return 4
  }
  for (const slot of AVATAR_OUTFIT_SLOTS) {
    slots[slot].sort((a, b) => sortOrder(a) - sortOrder(b))
  }

  const presets = sourcePresets.filter((p) => isCreatorSelectablePreset(p, ownedItems, ownedPresets))
  const visibleSlots: OutfitSlot[] = ['top', 'bottom', 'shoes']
  if (slots.hat.some((item) => !item.id.endsWith('_none'))) visibleSlots.push('hat')
  if (slots.bag.some((item) => !item.id.endsWith('_none'))) visibleSlots.push('bag')

  return {presets, slots, visibleSlots}
}

export function craftOf(id: string): TopCraft | BottomCraft | undefined {
  return TOP_CRAFT[id] ?? BOTTOM_CRAFT[id]
}

export function fabricPatternOf(id: string): string {
  if (id.endsWith('_none')) return 'none'
  const craft = craftOf(id)
  return craft ? FABRIC_PATTERN[craft.fabric] : 'plain'
}

export function toneHex(spec: string | undefined, base: string): string {
  if (!spec) return base
  if (spec.startsWith('#')) return spec
  const k = Number(spec.slice(1))
  if (!spec.startsWith('~') || !Number.isFinite(k)) return base
  const n = parseInt(base.slice(1), 16)
  const ch = (shift: number) => Math.max(0, Math.min(255, Math.round(((n >> shift) & 255) * k)))
  return `#${((ch(16) << 16) | (ch(8) << 8) | ch(0)).toString(16).padStart(6, '0')}`
}

export function lumaOf(hex: string): number {
  const n = parseInt(hex.slice(1), 16)
  return (0.2126 * ((n >> 16) & 255) + 0.7152 * ((n >> 8) & 255) + 0.0722 * (n & 255)) / 255
}

export function outfitStyleOf(item: OutfitItemDef): OutfitStyleTag | null {
  if (item.style && item.style in STYLE_LABELS) return item.style
  if (item.id.endsWith('_none')) return null
  const [, family = '', look = ''] = item.id.split('_')
  if (family === 'starter' && STYLE_BY_LOOK[look]) return STYLE_BY_LOOK[look]
  if (STYLE_BY_FAMILY[family]) return STYLE_BY_FAMILY[family]
  const craft = craftOf(item.id)
  if (!craft) return 'casual'
  if ('motif' in craft && (craft.motif === 'cloud' || craft.placket === 'pankou')) return 'guochao'
  const pattern = FABRIC_PATTERN[craft.fabric]
  if (pattern === 'nylon' || pattern === 'ripstop' || pattern === 'softshell') return 'tech'
  if (pattern === 'denim' || pattern === 'corduroy') return 'retro'
  if (pattern === 'suiting') return 'commute'
  if (pattern === 'fleece') return 'street'
  return 'casual'
}

export function swatchTokensOf(item: OutfitItemDef | undefined): {
  fabric: string
  base: string
  accent: string
  stitch: string
} {
  if (!item || item.id.endsWith('_none')) {
    return {fabric: 'none', base: 'transparent', accent: 'transparent', stitch: 'transparent'}
  }
  const craft = craftOf(item.id)
  const base = item.colorHex
  const accent = item.accentHex ?? toneHex(craft?.detail ?? '~.72', base)
  const stitch = toneHex(craft?.stitch ?? '~1.25', base)
  return {fabric: fabricPatternOf(item.id), base, accent, stitch}
}

export function presetSwatchTokensOf(items: Readonly<EquippedOutfit>): {
  fabric: string
  base: string
  accent: string
  bottom: string
  shoes: string
} {
  const top = OUTFIT_ITEMS_BY_ID[items.top]
  const bottom = OUTFIT_ITEMS_BY_ID[items.bottom]
  const shoes = OUTFIT_ITEMS_BY_ID[items.shoes]
  const topTokens = swatchTokensOf(top)
  return {
    fabric: topTokens.fabric,
    base: top?.colorHex ?? '#888888',
    accent: topTokens.accent,
    bottom: bottom?.colorHex ?? '#3b4248',
    shoes: shoes?.colorHex ?? '#d8d4c8',
  }
}

export function sameEquippedOutfit(a: Readonly<EquippedOutfit>, b: Readonly<EquippedOutfit>): boolean {
  return AVATAR_OUTFIT_SLOTS.every((slot) => a[slot] === b[slot])
}

/** Matches a preset back to its legacy `Avatar['look']` token when it is a starter look. */
export function lookFromOutfit(outfit: Readonly<EquippedOutfit>, fallback: Avatar['look'] = 'basic'): Avatar['look'] {
  for (const look of looks) {
    if (sameEquippedOutfit(outfit, starterOutfit(look))) return look
  }
  return fallback
}

export function lookFromPresetId(presetId: string, fallback: Avatar['look'] = 'basic'): Avatar['look'] {
  if (presetId === 'outfit_default') return 'basic'
  if (presetId.startsWith('starter_')) {
    const candidate = presetId.slice('starter_'.length) as Avatar['look']
    if ((looks as readonly string[]).includes(candidate)) return candidate
  }
  return fallback
}

/** Picks a high-contrast random top + bottom + shoes mix from the creator catalog. */
export function pickRandomCreatorOutfit(
  catalog: CreatorOutfitCatalog,
  current: Readonly<EquippedOutfit>,
  rng: () => number = Math.random,
): EquippedOutfit {
  const tops = catalog.slots.top.filter((i) => !i.id.endsWith('_none'))
  const bottoms = catalog.slots.bottom.filter((i) => !i.id.endsWith('_none'))
  const shoes = catalog.slots.shoes.filter((i) => !i.id.endsWith('_none'))
  const pick = <T>(arr: readonly T[]): T => arr[Math.floor(rng() * arr.length)]
  let best: EquippedOutfit = {...DEFAULT_EQUIPPED_OUTFIT, ...current}
  for (let attempt = 0; attempt < 16; attempt++) {
    const next: EquippedOutfit = {
      ...current,
      top: tops.length ? pick(tops).id : current.top,
      bottom: bottoms.length ? pick(bottoms).id : current.bottom,
      shoes: shoes.length ? pick(shoes).id : current.shoes,
    }
    if (sameEquippedOutfit(next, current)) continue
    best = next
    const t = OUTFIT_ITEMS_BY_ID[next.top]
    const b = OUTFIT_ITEMS_BY_ID[next.bottom]
    if (t && b && Math.abs(lumaOf(t.colorHex) - lumaOf(b.colorHex)) >= 0.14) break
  }
  return best
}

/** Concise human-readable outfit pieces summary for Step 4 character card. */
export function formatOutfitSummary(outfit: Readonly<EquippedOutfit>): {
  presetName?: string
  pieces: {slot: OutfitSlot; label: string; name: string; colorHex: string}[]
} {
  const matchedPreset = OUTFIT_PRESETS.find((p) => sameEquippedOutfit(p.items, outfit))
  const pieces: {slot: OutfitSlot; label: string; name: string; colorHex: string}[] = []
  for (const slot of AVATAR_OUTFIT_SLOTS) {
    const id = outfit[slot]
    if ((slot === 'hat' || slot === 'bag') && (!id || id.endsWith('_none'))) continue
    const item = OUTFIT_ITEMS_BY_ID[id]
    if (!item) continue
    pieces.push({slot, label: CREATOR_SLOT_LABELS[slot], name: item.name, colorHex: item.colorHex})
  }
  return {
    ...(matchedPreset ? {presetName: matchedPreset.name} : {}),
    pieces,
  }
}
