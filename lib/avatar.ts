import {sanitizeSculpt} from './face-sculpt'

export const AVATAR_KEY = 'glol.avatar.v1'
export const hairStyles = {
  m: ['m_buzz', 'm_crop', 'm_perm', 'm_fade', 'm_mullet', 'm_part'],
  f: ['f_long', 'f_pony', 'f_bun', 'f_lob', 'f_wolf', 'f_bangs'],
} as const
// IDOK-229: +6 present-day looks (城市户外冲锋衣、卫衣工装、牛仔外套、叠穿衬衫、针织开衫、运动套装).
export const looks = [
  'basic', 'sport', 'outdoor', 'chinese', 'office', 'campus',
  'hoodie', 'shell', 'denim', 'plaid', 'knit', 'track',
] as const
export const faceNames = ['鹅蛋脸', '圆脸', '方下颌', '瓜子脸', '长脸', '宽颧脸']
export const browNames = ['平直眉', '舒展眉', '微挑眉', '剑眉']
export const eyeNames = ['细长眼', '杏仁眼', '内双眼', '圆眼']
export const skinTones = ['#f3d7bf', '#e9c3a1', '#dcb08a', '#c99772', '#a97b58']
export const hairColors = ['#1b1a1a', '#2e2219', '#4a3022', '#5a4b44']

export const AVATAR_OUTFIT_SLOTS = ['top', 'bottom', 'shoes', 'hat', 'bag'] as const
export type AvatarOutfitSlot = (typeof AVATAR_OUTFIT_SLOTS)[number]
export type AvatarOutfit = Record<AvatarOutfitSlot, string>

const AVATAR_OUTFIT_ID_RE = /^[a-z0-9_]{1,64}$/

export interface Avatar {
  v: 1
  body: keyof typeof hairStyles
  skin: number
  face: number
  brows: number
  eyes: number
  hair: (typeof hairStyles)[keyof typeof hairStyles][number]
  hairColor: number
  look: (typeof looks)[number]
  outfit?: Partial<AvatarOutfit>
  /** IDOK-712 自定义捏脸, offsets on top of the face / brows / eyes templates (lib/face-sculpt.ts). */
  sculpt?: string
  createdAt: number
}
export function defaultAvatar(createdAt = Date.now()): Avatar {
  return {
    v: 1,
    body: 'm',
    skin: 2,
    face: 0,
    brows: 0,
    eyes: 0,
    hair: 'm_buzz',
    hairColor: 0,
    look: 'basic',
    createdAt,
  }
}

export function sanitizeAvatarOutfit(raw: unknown): Partial<AvatarOutfit> | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const src = raw as Record<string, unknown>
  const out: Partial<AvatarOutfit> = {}
  let count = 0
  for (const slot of AVATAR_OUTFIT_SLOTS) {
    const val = src[slot]
    if (typeof val === 'string' && AVATAR_OUTFIT_ID_RE.test(val)) {
      out[slot] = val
      count++
    }
  }
  return count > 0 ? out : undefined
}

export function sanitizeAvatar(raw: unknown): Avatar | undefined {
  if (!raw || typeof raw !== 'object') return
  const a = raw as Partial<Avatar>
  if (a.v !== 1 || !(a.body === 'm' || a.body === 'f') || !Number.isSafeInteger(a.createdAt) || !(a.createdAt! > 0))
    return
  const index = (n: unknown, count: number, fallback = 0) =>
    typeof n === 'number' && Number.isInteger(n) && n >= 0 && n < count ? n : fallback
  const outfit = sanitizeAvatarOutfit(a.outfit),
    sculpt = sanitizeSculpt(a.sculpt)
  return {
    v: 1,
    body: a.body,
    createdAt: a.createdAt!,
    skin: index(a.skin, 5, 2),
    face: index(a.face, faceNames.length),
    brows: index(a.brows, browNames.length),
    eyes: index(a.eyes, eyeNames.length),
    hairColor: index(a.hairColor, 4),
    hair: hairStyles[a.body].find((h) => h === a.hair) ?? hairStyles[a.body][0],
    look: looks.find((l) => l === a.look) ?? 'basic',
    ...(outfit ? {outfit} : {}),
    ...(sculpt ? {sculpt} : {}),
  }
}

export const lookNames = ['基础', '夏天街头', '短袖 T 恤', '防晒衣', '通勤', '校服', '卫衣工装', '城市冲锋衣', '牛仔外套', '叠穿衬衫', '针织开衫', '运动套装']
export const lookPalette = [
  ['#e9e7e1', '#2a2c30', '#f2f1ed', '#d8d5cd'],
  ['#eeeae0', '#50545a', '#696961', '#c7bda7'],
  ['#728795', '#a89a7d', '#deded7', '#697b81'],
  ['#a5bfce', '#44484c', '#f5f0e6', '#cbd4d4'],
  ['#acb8a7', '#575859', '#393936', '#818d7d'],
  ['#e6e6df', '#536e90', '#faf6e9', '#546f93'],
  // top, bottom, shoes, accent (accent = inner tee / stripe / yoke colour, see web/src/walk/outfits.ts)
  ['#9b9d99', '#66654f', '#efece4', '#7e807c'],
  ['#3f5a4c', '#4a4d50', '#8c8170', '#262b2e'],
  ['#6f8fae', '#26282c', '#f2f1ed', '#f1efe9'],
  ['#9a3f35', '#b8aa8a', '#e6e0d1', '#2b2727'],
  ['#d8cab0', '#4d6a8c', '#3b302a', '#f3f0e8'],
  ['#28344a', '#28344a', '#f2f1ed', '#eeede6'],
]
export const hairNames = {
  m: ['寸头', '微分碎盖', '纹理烫', '渐变短发', '狼尾', '中分'],
  f: ['长直发', '高马尾', '低丸子头', '锁骨发', '短狼尾', '齐刘海短发'],
}

export function starterOutfit(look: Avatar['look']): AvatarOutfit {
  const basic = look === 'basic'
  return {
    top: basic ? 'top_default_tee' : 'top_starter_' + look,
    bottom: basic ? 'bottom_default_pants' : 'bottom_starter_' + look,
    shoes: basic ? 'shoes_default_sneaker' : 'shoes_starter_' + look,
    hat: 'hat_none',
    bag: 'bag_none',
  }
}

/** IDOK-674 R3 free daily wardrobe IDs (shared SSOT between CF Functions and web catalog). */
export const DAILY_FREE_TOP_IDS = [
  'top_daily_varsity',
  'top_daily_breton',
  'top_daily_layered',
  'top_daily_droptee',
  'top_daily_halfzip',
  'top_daily_utility',
  'top_daily_neochinese',
  'top_daily_knitpolo',
] as const

export const DAILY_FREE_BOTTOM_IDS = [
  'bottom_daily_cord_wide',
  'bottom_daily_raw_straight',
  'bottom_daily_drape_crop',
  'bottom_daily_linen_wide',
  'bottom_daily_plaid_campus',
  'bottom_daily_denim_shorts',
  'bottom_daily_cargo_five',
  'bottom_daily_cream_straight',
] as const

export const TRAFFIC_VOLUNTEER_OUTFIT_IDS = [
  'top_traffic_volunteer',
  'bottom_traffic_duty',
  'shoes_traffic_duty',
  'hat_traffic_cap',
  'bag_traffic_flag',
] as const

export const NPC_ONLY_OUTFIT_IDS = [
  'top_traffic_police_shirt',
  'bottom_police_trousers',
  'hat_traffic_police_cap',
  'top_cover_dusk',
  'bottom_cover_dusk',
  'shoes_cover_dusk',
] as const

const NPC_ONLY_OUTFIT_ID_SET = new Set<string>(NPC_ONLY_OUTFIT_IDS)

/** Complete set of default-owned outfit item IDs (starters + IDOK-674 daily + volunteer). */
export const DEFAULT_OWNED_OUTFIT_ITEM_IDS: readonly string[] = [
  ...new Set([
    ...looks.flatMap((look) => Object.values(starterOutfit(look))),
    ...DAILY_FREE_TOP_IDS,
    ...DAILY_FREE_BOTTOM_IDS,
    ...TRAFFIC_VOLUNTEER_OUTFIT_IDS,
  ]),
]

export const DEFAULT_OWNED_OUTFIT_PRESET_IDS: readonly string[] = [
  ...looks.map((l) => (l === 'basic' ? 'outfit_default' : 'starter_' + l)),
  'outfit_traffic_volunteer',
]

function isAllowedServerOutfitPiece(slot: AvatarOutfitSlot, id: unknown, ownedSet: ReadonlySet<string>): id is string {
  return (
    typeof id === 'string' &&
    AVATAR_OUTFIT_ID_RE.test(id) &&
    id.startsWith(slot + '_') &&
    !NPC_ONLY_OUTFIT_ID_SET.has(id) &&
    ownedSet.has(id)
  )
}

function collectServerOwnedItems(rawWardrobe: Record<string, unknown>): Set<string> {
  const owned = new Set<string>(DEFAULT_OWNED_OUTFIT_ITEM_IDS)
  if (Array.isArray(rawWardrobe.ownedItemIds)) {
    for (const id of rawWardrobe.ownedItemIds) {
      if (typeof id === 'string' && AVATAR_OUTFIT_ID_RE.test(id) && !NPC_ONLY_OUTFIT_ID_SET.has(id)) {
        owned.add(id)
      }
    }
  }
  return owned
}

function collectServerOwnedPresets(rawWardrobe: Record<string, unknown>): string[] {
  const owned = new Set<string>(DEFAULT_OWNED_OUTFIT_PRESET_IDS)
  if (Array.isArray(rawWardrobe.ownedPresetIds)) {
    for (const id of rawWardrobe.ownedPresetIds) {
      if (typeof id === 'string' && AVATAR_OUTFIT_ID_RE.test(id)) owned.add(id)
    }
  }
  return [...owned]
}

/**
 * Server-side hydration for `GET /api/me/avatar`: keeps legacy saves intact while projecting
 * the latest valid `payload.wardrobe.equipped` into `avatar.outfit` for cross-device cover & MP sync.
 */
export function hydrateServerAvatar(payload: Record<string, unknown>): Avatar | null {
  const avatar = sanitizeAvatar(payload[AVATAR_KEY])
  if (!avatar) return null
  const rawWardrobe =
    payload.wardrobe && typeof payload.wardrobe === 'object' && !Array.isArray(payload.wardrobe)
      ? (payload.wardrobe as Record<string, unknown>)
      : null
  const ownedSet = collectServerOwnedItems(rawWardrobe ?? {})
  const rawEq =
    rawWardrobe?.equipped && typeof rawWardrobe.equipped === 'object' && !Array.isArray(rawWardrobe.equipped)
      ? (rawWardrobe.equipped as Record<string, unknown>)
      : null

  if (!rawEq && !avatar.outfit) return avatar

  const starter = starterOutfit(avatar.look)
  const resolved: AvatarOutfit = {...starter}
  let hasAnyValid = false
  for (const slot of AVATAR_OUTFIT_SLOTS) {
    const fromWardrobe = rawEq?.[slot]
    const fromAvatar = avatar.outfit?.[slot]
    if (isAllowedServerOutfitPiece(slot, fromWardrobe, ownedSet)) {
      resolved[slot] = fromWardrobe
      hasAnyValid = true
    } else if (isAllowedServerOutfitPiece(slot, fromAvatar, ownedSet)) {
      resolved[slot] = fromAvatar
      hasAnyValid = true
    }
  }
  if (hasAnyValid) return {...avatar, outfit: resolved}
  if ('outfit' in avatar) {
    const {outfit: _stripped, ...clean} = avatar
    return clean
  }
  return avatar
}

/**
 * Server-side validation & wardrobe persistence for `PUT /api/me/avatar`:
 * - Grants all default-owned items/presets while preserving existing purchased shop items.
 * - Strictly enforces per-slot ownership: unowned paid items or invalid/NPC IDs are rejected
 *   and fall back to the previously equipped valid piece (or starter piece for that slot).
 */
export function resolveServerAvatarWardrobe(
  payload: Record<string, unknown>,
  avatar: Avatar,
  requestedEquipped?: unknown,
  equipStarter?: unknown,
): {
  avatar: Avatar
  wardrobe: Record<string, unknown> & {
    ownedItemIds: string[]
    ownedPresetIds: string[]
    equipped: AvatarOutfit
    autoHelmetOnRide: boolean
  }
} {
  const prevAvatar = sanitizeAvatar(payload[AVATAR_KEY])
  const rawWardrobe =
    payload.wardrobe && typeof payload.wardrobe === 'object' && !Array.isArray(payload.wardrobe)
      ? (payload.wardrobe as Record<string, unknown>)
      : {}
  const ownedSet = collectServerOwnedItems(rawWardrobe)
  const ownedPresetIds = collectServerOwnedPresets(rawWardrobe)

  const rawPrevEq =
    rawWardrobe.equipped && typeof rawWardrobe.equipped === 'object' && !Array.isArray(rawWardrobe.equipped)
      ? (rawWardrobe.equipped as Record<string, unknown>)
      : null
  const prevEquipped: Partial<AvatarOutfit> = {}
  if (rawPrevEq) {
    for (const slot of AVATAR_OUTFIT_SLOTS) {
      const candidate = rawPrevEq[slot]
      if (isAllowedServerOutfitPiece(slot, candidate, ownedSet)) {
        prevEquipped[slot] = candidate
      }
    }
  }

  const starter = starterOutfit(avatar.look)
  const reqFromBody = sanitizeAvatarOutfit(requestedEquipped)
  const reqFromAvatar = avatar.outfit
  const requested = reqFromBody ?? reqFromAvatar
  const forceStarter = equipStarter === true
  const lookChanged = !prevAvatar || prevAvatar.look !== avatar.look

  const nextEquipped: AvatarOutfit = {...starter}
  if (requested) {
    for (const slot of AVATAR_OUTFIT_SLOTS) {
      const candidate = requested[slot]
      if (candidate !== undefined) {
        if (isAllowedServerOutfitPiece(slot, candidate, ownedSet)) {
          nextEquipped[slot] = candidate
        } else {
          nextEquipped[slot] = !forceStarter && prevEquipped[slot] ? prevEquipped[slot]! : starter[slot]
        }
      } else {
        nextEquipped[slot] = !forceStarter && !lookChanged && prevEquipped[slot] ? prevEquipped[slot]! : starter[slot]
      }
    }
  } else {
    for (const slot of AVATAR_OUTFIT_SLOTS) {
      nextEquipped[slot] = !forceStarter && !lookChanged && prevEquipped[slot] ? prevEquipped[slot]! : starter[slot]
    }
  }

  const cleanedAvatar: Avatar = {
    ...avatar,
    outfit: {...nextEquipped},
  }
  const wardrobe = {
    ...rawWardrobe,
    equipped: nextEquipped,
    ownedItemIds: [...ownedSet],
    ownedPresetIds,
    autoHelmetOnRide: typeof rawWardrobe.autoHelmetOnRide === 'boolean' ? rawWardrobe.autoHelmetOnRide : true,
  }
  return {avatar: cleanedAvatar, wardrobe}
}
