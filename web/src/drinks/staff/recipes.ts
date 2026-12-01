import {
  DRINKS_MENU,
  DRINKS_MENU_BY_ID,
  defaultDrinkCustomization,
  type DrinkCatalogItem,
  type DrinkCustomization,
  type DrinkIceLevel,
  type DrinkSugarLevel,
} from '../menu/menu.ts'
import { DRINK_CATALOG, type DrinkId, type DrinkLidKind } from '../props/catalog.ts'
import type { DrinkSoundId } from '../audio/catalog.ts'

export type CraftIconId =
  | 'ice'
  | 'syrup'
  | 'pearl'
  | 'fruit'
  | 'milk'
  | 'muddle'
  | 'swirlwall'
  | 'pour'
  | 'softserve'
  | 'shaker'
  | 'espresso'
  | 'seal'
  | 'serve'

export type PrepSlotKind = 'topping' | 'muddle' | 'swirl_wall' | 'ice' | 'sugar'

export interface PrepSlotSpec {
  readonly id: string
  readonly label: string
  readonly shortLabel: string
  readonly kind: PrepSlotKind
  readonly icon: CraftIconId
  readonly targetCount: number
  readonly maxCount: number
  readonly soundId: DrinkSoundId
  readonly swatchHex: string
}

export type PourMode = 'liquid' | 'soft_serve'

export interface PourSpec {
  readonly mode: PourMode
  readonly label: string
  readonly icon: CraftIconId
  readonly zoneMin: number
  readonly zoneMax: number
  readonly baseRatePerSec: number
  readonly accelPerSec: number
  readonly liquidHex: string
  readonly secondaryHex: string
  readonly soundId: DrinkSoundId
}

export type FinishKind = 'shake' | 'hold' | 'skip'

export interface FinishSpec {
  readonly kind: FinishKind
  readonly label: string
  readonly actionLabel: string
  readonly icon: CraftIconId
  readonly targetBeats: number
  readonly zoneMin: number
  readonly zoneMax: number
  readonly holdRatePerSec: number
  readonly soundId: DrinkSoundId
}

export type SealMode = 'heat_seal' | 'press_lid' | 'dome_lid' | 'insert_spoon'

export interface SealSpec {
  readonly mode: SealMode
  readonly lidKind: DrinkLidKind
  readonly label: string
  readonly actionLabel: string
  readonly icon: CraftIconId
  readonly zoneMin: number
  readonly zoneMax: number
  readonly cursorSpeedPerSec: number
  readonly soundId: DrinkSoundId
}

export interface CraftDrinkRecipe {
  readonly drinkId: DrinkId
  readonly item: DrinkCatalogItem
  readonly customization: DrinkCustomization
  readonly cupMl: 280 | 450 | 500 | 700
  readonly cupLabel: string
  readonly prepSlots: readonly PrepSlotSpec[]
  readonly pour: PourSpec
  readonly finish: FinishSpec
  readonly seal: SealSpec
}

export function iceLevelToScoops(ice: DrinkIceLevel): number {
  if (ice === '正常冰') return 2
  if (ice === '少冰') return 1
  return 0
}

export function sugarLevelToPumps(sugar: DrinkSugarLevel): number {
  if (sugar === '全糖') return 3
  if (sugar === '七分糖') return 2
  if (sugar === '五分糖') return 1
  return 0
}

export function iceShortLabel(ice: DrinkIceLevel): string {
  if (ice === '正常冰') return '常冰'
  if (ice === '少冰') return '少冰'
  if (ice === '去冰') return '去冰'
  return '热'
}

export function sugarShortLabel(sugar: DrinkSugarLevel): string {
  if (sugar === '全糖') return '全糖'
  if (sugar === '七分糖') return '七分'
  if (sugar === '五分糖') return '五分'
  return '无糖'
}

export function deriveSealSpecFromLid(lidKind: DrinkLidKind): SealSpec {
  if (lidKind === 'heat_seal_red' || lidKind === 'heat_seal_clear') {
    return {
      mode: 'heat_seal',
      lidKind,
      label: '封膜',
      actionLabel: '压膜',
      icon: 'seal',
      zoneMin: 0.42,
      zoneMax: 0.64,
      cursorSpeedPerSec: 0.92,
      soundId: 'cup_seal',
    }
  }
  if (lidKind === 'hemisphere_dome') {
    return {
      mode: 'dome_lid',
      lidKind,
      label: '扣半球盖',
      actionLabel: '扣盖',
      icon: 'seal',
      zoneMin: 0.4,
      zoneMax: 0.64,
      cursorSpeedPerSec: 0.88,
      soundId: 'cup_seal',
    }
  }
  if (lidKind === 'open_swirl') {
    return {
      mode: 'insert_spoon',
      lidKind,
      label: '插勺',
      actionLabel: '插勺',
      icon: 'seal',
      zoneMin: 0.42,
      zoneMax: 0.66,
      cursorSpeedPerSec: 0.84,
      soundId: 'label_apply',
    }
  }
  return {
    mode: 'press_lid',
    lidKind,
    label: lidKind === 'hot_sip_lid' ? '热饮盖' : '压直饮盖',
    actionLabel: '压盖',
    icon: 'seal',
    zoneMin: 0.41,
    zoneMax: 0.65,
    cursorSpeedPerSec: 0.88,
    soundId: 'cup_seal',
  }
}

interface BaseRecipeTemplate {
  readonly baseSlots: readonly Omit<PrepSlotSpec, 'maxCount'>[]
  readonly includeIceSlot: boolean
  readonly includeSugarSlot: boolean
  readonly pour: Omit<PourSpec, 'liquidHex' | 'secondaryHex'>
  readonly finish: FinishSpec
}

const RECIPE_TEMPLATES: Readonly<Record<DrinkId, BaseRecipeTemplate>> = {
  ice_lemon_water: {
    baseSlots: [
      { id: 'lemon', label: '鲜柠檬片', shortLabel: '柠檬', kind: 'topping', icon: 'fruit', targetCount: 2, soundId: 'fruit_pour', swatchHex: '#f6df6e' },
      { id: 'muddle', label: '捣棒出汁', shortLabel: '捣汁', kind: 'muddle', icon: 'muddle', targetCount: 4, soundId: 'lemon_muddle', swatchHex: '#ebba00' },
    ],
    includeIceSlot: true,
    includeSugarSlot: true,
    pour: { mode: 'liquid', label: '注柠檬水', icon: 'pour', zoneMin: 0.76, zoneMax: 0.88, baseRatePerSec: 0.44, accelPerSec: 0.34, soundId: 'tea_pour' },
    finish: { kind: 'shake', label: '雪克摇匀', actionLabel: '拍摇', icon: 'shaker', targetBeats: 4, zoneMin: 0, zoneMax: 1, holdRatePerSec: 0, soundId: 'shaker_shake' },
  },
  passion_fruit_cup: {
    baseSlots: [
      { id: 'passion_pulp', label: '百香果泥', shortLabel: '百香果', kind: 'topping', icon: 'fruit', targetCount: 2, soundId: 'fruit_pour', swatchHex: '#f5951d' },
      { id: 'coconut_jelly', label: '珍珠椰果', shortLabel: '椰果', kind: 'topping', icon: 'pearl', targetCount: 1, soundId: 'cup_drop', swatchHex: '#efe8d8' },
    ],
    includeIceSlot: true,
    includeSugarSlot: true,
    pour: { mode: 'liquid', label: '注绿茶底', icon: 'pour', zoneMin: 0.74, zoneMax: 0.86, baseRatePerSec: 0.44, accelPerSec: 0.34, soundId: 'tea_pour' },
    finish: { kind: 'shake', label: '摇匀果茶', actionLabel: '拍摇', icon: 'shaker', targetBeats: 4, zoneMin: 0, zoneMax: 1, holdRatePerSec: 0, soundId: 'shaker_shake' },
  },
  pearl_milk_tea: {
    baseSlots: [
      { id: 'pearls', label: '黑糖珍珠', shortLabel: '珍珠', kind: 'topping', icon: 'pearl', targetCount: 2, soundId: 'fruit_pour', swatchHex: '#3a271c' },
    ],
    includeIceSlot: true,
    includeSugarSlot: true,
    pour: { mode: 'liquid', label: '注红茶乳', icon: 'pour', zoneMin: 0.76, zoneMax: 0.88, baseRatePerSec: 0.42, accelPerSec: 0.32, soundId: 'tea_pour' },
    finish: { kind: 'shake', label: '摇匀奶茶', actionLabel: '拍摇', icon: 'shaker', targetBeats: 3, zoneMin: 0, zoneMax: 1, holdRatePerSec: 0, soundId: 'shaker_shake' },
  },
  jasmine_milk_green: {
    baseSlots: [],
    includeIceSlot: true,
    includeSugarSlot: true,
    pour: { mode: 'liquid', label: '注茉莉茶乳', icon: 'pour', zoneMin: 0.78, zoneMax: 0.9, baseRatePerSec: 0.44, accelPerSec: 0.34, soundId: 'tea_pour' },
    finish: { kind: 'shake', label: '摇出茶沫', actionLabel: '拍摇', icon: 'shaker', targetBeats: 3, zoneMin: 0, zoneMax: 1, holdRatePerSec: 0, soundId: 'shaker_shake' },
  },
  taro_grape_tea: {
    baseSlots: [
      { id: 'taro_balls', label: '双色芋圆', shortLabel: '芋圆', kind: 'topping', icon: 'pearl', targetCount: 2, soundId: 'cup_drop', swatchHex: '#9f75b5' },
      { id: 'grape_pulp', label: '巨峰果肉', shortLabel: '葡萄肉', kind: 'topping', icon: 'fruit', targetCount: 2, soundId: 'fruit_pour', swatchHex: '#6b2c7a' },
    ],
    includeIceSlot: true,
    includeSugarSlot: true,
    pour: { mode: 'liquid', label: '注葡萄冰沙', icon: 'pour', zoneMin: 0.7, zoneMax: 0.82, baseRatePerSec: 0.4, accelPerSec: 0.28, soundId: 'tea_pour' },
    finish: { kind: 'hold', label: '厚奶盖点缀', actionLabel: '按住挤盖', icon: 'softserve', targetBeats: 0, zoneMin: 0.7, zoneMax: 0.88, holdRatePerSec: 0.72, soundId: 'ice_cream_dispense' },
  },
  mango_pomelo_sago: {
    baseSlots: [
      { id: 'sago_pomelo', label: '西米柚粒', shortLabel: '西米柚', kind: 'topping', icon: 'pearl', targetCount: 2, soundId: 'cup_drop', swatchHex: '#ff6b57' },
      { id: 'mango_pulp', label: '鲜芒果浆', shortLabel: '芒果浆', kind: 'topping', icon: 'fruit', targetCount: 2, soundId: 'fruit_pour', swatchHex: '#f7b217' },
    ],
    includeIceSlot: true,
    includeSugarSlot: true,
    pour: { mode: 'liquid', label: '注椰乳底', icon: 'pour', zoneMin: 0.72, zoneMax: 0.84, baseRatePerSec: 0.42, accelPerSec: 0.3, soundId: 'tea_pour' },
    finish: { kind: 'hold', label: '顶层鲜芒丁', actionLabel: '按住铺顶', icon: 'fruit', targetBeats: 0, zoneMin: 0.68, zoneMax: 0.86, holdRatePerSec: 0.75, soundId: 'fruit_pour' },
  },
  shake_milkshake: {
    baseSlots: [
      { id: 'berry_wall', label: '草莓果酱挂壁', shortLabel: '挂壁酱', kind: 'swirl_wall', icon: 'swirlwall', targetCount: 2, soundId: 'fruit_pour', swatchHex: '#d62845' },
    ],
    includeIceSlot: true,
    includeSugarSlot: false,
    pour: { mode: 'soft_serve', label: '打奶昔奶浆', icon: 'softserve', zoneMin: 0.74, zoneMax: 0.86, baseRatePerSec: 0.56, accelPerSec: 0, soundId: 'ice_cream_dispense' },
    finish: { kind: 'shake', label: '摇匀奶昔', actionLabel: '拍摇', icon: 'shaker', targetBeats: 3, zoneMin: 0, zoneMax: 1, holdRatePerSec: 0, soundId: 'shaker_shake' },
  },
  sundae_cup: {
    baseSlots: [
      { id: 'warm_pearls', label: '温热珍珠', shortLabel: '珍珠', kind: 'topping', icon: 'pearl', targetCount: 1, soundId: 'cup_drop', swatchHex: '#3a2418' },
    ],
    includeIceSlot: false,
    includeSugarSlot: false,
    pour: { mode: 'soft_serve', label: '旋打冰淇淋', icon: 'softserve', zoneMin: 0.78, zoneMax: 0.9, baseRatePerSec: 0.54, accelPerSec: 0, soundId: 'ice_cream_dispense' },
    finish: { kind: 'hold', label: '淋黑糖流心', actionLabel: '按住淋糖', icon: 'swirlwall', targetBeats: 0, zoneMin: 0.68, zoneMax: 0.88, holdRatePerSec: 0.78, soundId: 'fruit_pour' },
  },
  iced_americano: {
    baseSlots: [],
    includeIceSlot: true,
    includeSugarSlot: true,
    pour: { mode: 'liquid', label: '注冰纯水', icon: 'pour', zoneMin: 0.62, zoneMax: 0.74, baseRatePerSec: 0.44, accelPerSec: 0.3, soundId: 'tea_pour' },
    finish: { kind: 'hold', label: '萃取双份浓缩', actionLabel: '按住萃取', icon: 'espresso', targetBeats: 0, zoneMin: 0.72, zoneMax: 0.88, holdRatePerSec: 0.66, soundId: 'tea_pour' },
  },
  brown_sugar_milk: {
    baseSlots: [
      { id: 'boba', label: '黑糖波波', shortLabel: '波波', kind: 'topping', icon: 'pearl', targetCount: 2, soundId: 'fruit_pour', swatchHex: '#4a210d' },
      { id: 'tiger_wall', label: '黑糖挂壁', shortLabel: '挂虎纹', kind: 'swirl_wall', icon: 'swirlwall', targetCount: 2, soundId: 'fruit_pour', swatchHex: '#5c3118' },
    ],
    includeIceSlot: true,
    includeSugarSlot: false,
    pour: { mode: 'liquid', label: '注醇香牛乳', icon: 'pour', zoneMin: 0.76, zoneMax: 0.88, baseRatePerSec: 0.42, accelPerSec: 0.3, soundId: 'tea_pour' },
    finish: { kind: 'skip', label: '保留虎纹', actionLabel: '跳过', icon: 'milk', targetBeats: 0, zoneMin: 0, zoneMax: 1, holdRatePerSec: 0, soundId: 'staff_step_done' },
  },
}

/**
 * 按饮品 SKU 与小票定制（冰度 / 糖度）生成确定性 4 步制作配方。
 * 料槽上限恒定 <= 4 格，可直接映射 PC 键 1–4 与手机触屏 4 格布局。
 */
export function buildCraftRecipe(
  drinkId: DrinkId | string,
  customization?: Partial<DrinkCustomization>,
): CraftDrinkRecipe {
  const safeId: DrinkId = drinkId in DRINK_CATALOG ? (drinkId as DrinkId) : 'pearl_milk_tea'
  const item = DRINKS_MENU_BY_ID[safeId] ?? DRINKS_MENU[0]!
  const spec = DRINK_CATALOG[safeId]
  const tpl = RECIPE_TEMPLATES[safeId]
  const defCustom = defaultDrinkCustomization(item)
  const custom: DrinkCustomization = {
    ice: customization?.ice && item.iceOptions.includes(customization.ice) ? customization.ice : defCustom.ice,
    sugar: customization?.sugar && item.sugarOptions.includes(customization.sugar) ? customization.sugar : defCustom.sugar,
  }

  const prepSlots: PrepSlotSpec[] = tpl.baseSlots.map(s => ({
    ...s,
    maxCount: s.targetCount + 2,
  }))

  if (tpl.includeIceSlot && prepSlots.length < 4) {
    const scoops = iceLevelToScoops(custom.ice)
    if (scoops > 0 || prepSlots.length < 3) {
      prepSlots.push({
        id: 'ice',
        label: custom.ice === '热饮' ? '热饮免冰' : `${custom.ice}`,
        shortLabel: '冰块',
        kind: 'ice',
        icon: 'ice',
        targetCount: scoops,
        maxCount: scoops + 2,
        soundId: 'ice_scoop',
        swatchHex: '#d7eef8',
      })
    }
  }

  if (tpl.includeSugarSlot && prepSlots.length < 4) {
    const pumps = sugarLevelToPumps(custom.sugar)
    if (pumps > 0 || prepSlots.length < 4) {
      prepSlots.push({
        id: 'sugar',
        label: custom.sugar,
        shortLabel: '糖浆',
        kind: 'sugar',
        icon: 'syrup',
        targetCount: pumps,
        maxCount: pumps + 2,
        soundId: 'fruit_pour',
        swatchHex: '#e2b878',
      })
    }
  }

  // Cap at 4 slots strictly (PC 1-4 / mobile 4-grid)
  const cappedSlots = prepSlots.slice(0, 4)

  return {
    drinkId: safeId,
    item,
    customization: custom,
    cupMl: spec.cupMl,
    cupLabel: `${spec.cupMl}ml`,
    prepSlots: cappedSlots,
    pour: {
      ...tpl.pour,
      liquidHex: spec.liquidHex,
      secondaryHex: spec.liquidSecondaryHex,
    },
    finish: tpl.finish,
    seal: deriveSealSpecFromLid(spec.lid),
  }
}

export function listAllCraftDrinkIds(): readonly DrinkId[] {
  return DRINKS_MENU.map(m => m.id as DrinkId)
}
