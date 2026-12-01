/**
 * 称号目录（IDOK-643 增量）：一套可佩戴的称号，分「成就解锁 / 条件解锁 / 商店购买」三类。
 * 纯数据 + 纯函数：不 import 引擎/运行时存档，commerce 与 UI 都能安全引用，不会形成循环依赖。
 *
 * - 成就解锁型：每个成就自带的 title 自动成为一个称号（ach:<成就 id>），达成即入库。
 * - 条件解锁型：按成就点数、达成数、收藏数、统计值等条件自动解锁（unlock:*）。
 * - 购买型：用游戏币在成就面板里直接购买（buy:*），可带成就点/达成数门槛。
 */
import {ACHIEVEMENTS, CATEGORY_LABEL, type AchievementCategory} from './catalog'
import type {AchievementSave, AchievementStats} from './store'

export type TitleKind = 'achievement' | 'unlock' | 'purchase'
export type TitleRarity = 'common' | 'fine' | 'rare' | 'legend'

export const TITLE_KIND_LABEL: Record<TitleKind, string> = {
  achievement: '成就解锁', unlock: '条件解锁', purchase: '商店购买',
}
export const TITLE_RARITY_LABEL: Record<TitleRarity, string> = {
  common: '寻常', fine: '青玉', rare: '赭石', legend: '朱砂典藏',
}

/** 条件解锁的判定式；value 是阈值，label 用于面板展示。 */
export interface TitleUnlock {
  kind: 'points' | 'unlocks' | 'titles' | 'hidden' | 'decors' | 'categories' | 'stat' | 'set'
  value: number
  /** kind=stat 取数值型统计，kind=set 取数组型统计的长度 */
  stat?: keyof AchievementStats
  label: string
}

export interface TitleDef {
  /** ach: / unlock: / buy: 前缀，装备存的就是这个 id */
  id: string
  name: string
  desc: string
  kind: TitleKind
  rarity: TitleRarity
  /** 印文单字 */
  seal: string
  hint?: string
  /** 购买型：价格（元）与可选门槛 */
  price?: number
  minPoints?: number
  minUnlocks?: number
  /** 成就解锁型：来源成就 id */
  achievementId?: string
  /** 条件解锁型 */
  unlock?: TitleUnlock
}

const CATEGORY_SEAL: Record<AchievementCategory, string> = {
  start: '初', travel: '行', flight: '飞', life: '渔', wealth: '富', explore: '览',
  photo: '影', social: '友', quest: '务', style: '装', city: '市', cards: '牌', hidden: '秘',
}

const rarityOfPoints = (points: number): TitleRarity =>
  points >= 100 ? 'legend' : points >= 50 ? 'rare' : points >= 20 ? 'fine' : 'common'
const rarityOfPrice = (price: number): TitleRarity =>
  price >= 10000 ? 'legend' : price >= 2000 ? 'rare' : price >= 500 ? 'fine' : 'common'

/** 成就自带的称号，全部登记进衣橱；隐藏成就的称号在解锁前仍显示「？？？」与线索。 */
const ACHIEVEMENT_TITLES: TitleDef[] = ACHIEVEMENTS.filter(def => !!def.title).map(def => ({
  id: `ach:${def.id}`,
  name: def.title!,
  desc: `达成成就「${def.name}」后解锁${def.decor ? `，并附赠装饰「${def.decor}」` : ''}`,
  kind: 'achievement',
  rarity: rarityOfPoints(def.points),
  seal: CATEGORY_SEAL[def.category],
  achievementId: def.id,
  hint: def.hidden ? `线索：${def.hint ?? '藏在桂林的某个角落'}` : undefined,
}))

/** 条件解锁：不绑定单个成就，而是给长期玩法一个可见的里程碑。 */
const UNLOCK_TITLES: TitleDef[] = [
  {id: 'unlock:apprentice', name: '桂林学徒', desc: '累计达成 10 个成就', kind: 'unlock', rarity: 'common', seal: '学',
    unlock: {kind: 'unlocks', value: 10, label: '达成成就 ≥ 10'}},
  {id: 'unlock:collector', name: '印鉴收藏家', desc: '衣橱里拥有 30 个称号', kind: 'unlock', rarity: 'fine', seal: '藏',
    unlock: {kind: 'titles', value: 30, label: '拥有称号 ≥ 30'}},
  {id: 'unlock:master', name: '千点宗师', desc: '成就点累计达到 1000 点', kind: 'unlock', rarity: 'rare', seal: '宗',
    unlock: {kind: 'points', value: 1000, label: '成就点 ≥ 1000'}},
  {id: 'unlock:world', name: '走遍桂林', desc: '发现 10 个地图区域', kind: 'unlock', rarity: 'fine', seal: '览',
    unlock: {kind: 'set', stat: 'regions', value: 10, label: '探索区域 ≥ 10'}},
  {id: 'unlock:night', name: '夜游全城', desc: '夜间探索 5 个区域', kind: 'unlock', rarity: 'fine', seal: '夜',
    unlock: {kind: 'set', stat: 'nightRegions', value: 5, label: '夜间区域 ≥ 5'}},
  {id: 'unlock:hidden', name: '秘境猎手', desc: '解锁 5 个隐藏成就', kind: 'unlock', rarity: 'rare', seal: '秘',
    unlock: {kind: 'hidden', value: 5, label: '隐藏成就 ≥ 5'}},
  {id: 'unlock:categories', name: '博闻广识', desc: '12 类成就每类至少达成 1 个', kind: 'unlock', rarity: 'rare', seal: '博',
    unlock: {kind: 'categories', value: 12, label: '十二类均有达成'}},
  {id: 'unlock:decor', name: '华服之友', desc: '收集 3 件装饰', kind: 'unlock', rarity: 'fine', seal: '饰',
    unlock: {kind: 'decors', value: 3, label: '装饰 ≥ 3'}},
  {id: 'unlock:rich', name: '金山银山', desc: '累计收入达到 100000 元', kind: 'unlock', rarity: 'rare', seal: '富',
    unlock: {kind: 'stat', stat: 'earned', value: 100000, label: '累计收入 ≥ 100000 元'}},
  {id: 'unlock:photo', name: '山水影人', desc: '累计拍照 100 张', kind: 'unlock', rarity: 'fine', seal: '影',
    unlock: {kind: 'stat', stat: 'photos', value: 100, label: '拍照 ≥ 100 张'}},
  {id: 'unlock:legend', name: '山水宗师', desc: '成就点累计达到 3000 点', kind: 'unlock', rarity: 'legend', seal: '魂',
    unlock: {kind: 'points', value: 3000, label: '成就点 ≥ 3000'}},
]

/** 购买型：从 120 元的市井小称到 38800 元的典藏称号，高价位带成就点门槛。 */
const PURCHASE_TITLES: TitleDef[] = [
  {id: 'buy:boat', name: '漓江船家', desc: '竹筏一张，漓江上讨生活', kind: 'purchase', rarity: 'common', seal: '舟', price: 120},
  {id: 'buy:tea', name: '油茶常客', desc: '恭城油茶，早晚一碗', kind: 'purchase', rarity: 'common', seal: '茶', price: 260},
  {id: 'buy:noodle', name: '米粉掌柜', desc: '二两卤菜粉，多放锅烧', kind: 'purchase', rarity: 'common', seal: '粉', price: 480},
  {id: 'buy:cyclist', name: '青石骑手', desc: '青石板路上最快的两轮', kind: 'purchase', rarity: 'fine', seal: '骑', price: 680},
  {id: 'buy:photo', name: '街头摄手', desc: '一台 GLI，半座桂林城', kind: 'purchase', rarity: 'fine', seal: '镜', price: 980},
  {id: 'buy:merchant', name: '东西巷掌柜', desc: '巷口那间铺子，说了算', kind: 'purchase', rarity: 'fine', seal: '商', price: 1680},
  {id: 'buy:night', name: '两江夜客', desc: '两江四湖的灯，认得你', kind: 'purchase', rarity: 'rare', seal: '灯', price: 2600, minPoints: 200},
  {id: 'buy:wangcheng', name: '王府贵宾', desc: '靖江王府的座上宾', kind: 'purchase', rarity: 'rare', seal: '王', price: 4200, minPoints: 400},
  {id: 'buy:cloud', name: '云端楼主', desc: '把桂林收进航拍取景框', kind: 'purchase', rarity: 'rare', seal: '云', price: 6800, minPoints: 800},
  {id: 'buy:seal', name: '朱砂印主', desc: '一方朱印，盖遍山水', kind: 'purchase', rarity: 'legend', seal: '印', price: 9800, minPoints: 1200},
  {id: 'buy:legend', name: '山水传奇', desc: '街坊都听过你的名号', kind: 'purchase', rarity: 'legend', seal: '奇', price: 18800, minPoints: 2000, minUnlocks: 40},
  {id: 'buy:guilin', name: '桂林之魂·典藏', desc: '这座城，把最高的一枚称号留给你', kind: 'purchase', rarity: 'legend', seal: '桂', price: 38800, minPoints: 3000, minUnlocks: 64},
]

export const TITLES: readonly TitleDef[] = [...ACHIEVEMENT_TITLES, ...UNLOCK_TITLES, ...PURCHASE_TITLES]
export const TITLE_BY_ID: ReadonlyMap<string, TitleDef> = new Map(TITLES.map(def => [def.id, def]))
export const TITLE_COUNT = TITLES.length
export const TITLE_KIND_COUNT: Record<TitleKind, number> = {
  achievement: ACHIEVEMENT_TITLES.length, unlock: UNLOCK_TITLES.length, purchase: PURCHASE_TITLES.length,
}

export const titleById = (id: string | null | undefined): TitleDef | null => (id ? TITLE_BY_ID.get(id) ?? null : null)

/** 旧存档只存成就 id 作称号；统一解析成衣橱里的规范 id。 */
export function canonicalTitleId(id: string | null | undefined): string | null {
  if (!id) return null
  if (TITLE_BY_ID.has(id)) return id
  if (byAchievementId(id)) return `ach:${id}`
  return null
}

/** 成就 id → 它的称号定义（用于旧存档 / 成就卡「装备称号」按钮）。 */
export function byAchievementId(achievementId: string): TitleDef | null {
  return TITLE_BY_ID.get(`ach:${achievementId}`) ?? null
}

/** 兼容旧存档：成就自带的称号只要成就已达成就算拥有，不要求 titles 数组已经补写。 */
export function isTitleOwned(save: AchievementSave, id: string): boolean {
  if (save.titles?.includes(id)) return true
  const def = TITLE_BY_ID.get(id)
  if (def?.kind === 'achievement' && def.achievementId && save.unlocked[def.achievementId]) return true
  return false
}

export function ownedTitleIds(save: AchievementSave): string[] {
  const out = new Set<string>(save.titles ?? [])
  for (const [id, def] of TITLE_BY_ID) {
    if (def.kind === 'achievement' && def.achievementId && save.unlocked[def.achievementId]) out.add(id)
  }
  return [...out]
}

/**
 * 当前佩戴的称号：只认规范 id。
 * 旧存档里只有 title（成就 id）的情况由引擎 reconcileTitles() 在读档时换算成 titleId，
 * 运行时不能再用 title 兜底，否则「卸下」会被旧值重新填回、HUD 佩戴牌下不来。
 */
export function equippedTitle(save: AchievementSave): TitleDef | null {
  return titleById(save.titleId)
}

/** 隐藏成就在未解锁时不泄题：称号名与描述都用「？？？」+ 线索代替。 */
export function titleDisplay(def: TitleDef, save: AchievementSave): {name: string; desc: string; masked: boolean} {
  if (def.kind === 'achievement' && def.achievementId) {
    const source = ACHIEVEMENTS.find(a => a.id === def.achievementId)
    if (source?.hidden && !save.unlocked[source.id]) {
      return {name: '？？？', desc: def.hint ?? '线索：藏在桂林的某个角落', masked: true}
    }
  }
  if (def.kind === 'unlock' && !isTitleOwned(save, def.id)) {
    return {name: def.name, desc: def.unlock?.label ?? def.desc, masked: false}
  }
  return {name: def.name, desc: def.desc, masked: false}
}

/** 条件解锁进度：返回当前值 / 目标值，面板用来画细印线。 */
export function unlockProgress(def: TitleDef, save: AchievementSave): {value: number; goal: number; label: string} | null {
  const rule = def.unlock
  if (!rule) return null
  let value = 0
  switch (rule.kind) {
    case 'points': value = save.points; break
    case 'unlocks': value = Object.keys(save.unlocked).length; break
    case 'titles': value = ownedTitleIds(save).length; break
    case 'hidden': value = Object.keys(save.unlocked).filter(id => ACHIEVEMENTS.find(a => a.id === id)?.hidden).length; break
    case 'decors': value = save.frames.length; break
    case 'categories': {
      const cats = new Set(Object.keys(save.unlocked).map(id => ACHIEVEMENTS.find(a => a.id === id)?.category).filter(Boolean))
      value = cats.size
      break
    }
    case 'stat': value = Number(rule.stat ? save.stats[rule.stat] : 0) || 0; break
    case 'set': {
      const arr = rule.stat ? save.stats[rule.stat] : null
      value = Array.isArray(arr) ? arr.length : 0
      break
    }
  }
  return {value, goal: rule.value, label: rule.label}
}

/** 购买门槛：成就点 / 达成数不足时给出可读原因。 */
export function purchaseGate(def: TitleDef, save: AchievementSave): {ok: boolean; reason?: string} {
  if (def.kind !== 'purchase') return {ok: false, reason: '非购买型称号'}
  const unlocks = Object.keys(save.unlocked).length
  if (def.minPoints && save.points < def.minPoints) return {ok: false, reason: `需成就点 ≥ ${def.minPoints}（当前 ${save.points}）`}
  if (def.minUnlocks && unlocks < def.minUnlocks) return {ok: false, reason: `需达成成就 ≥ ${def.minUnlocks}（当前 ${unlocks}）`}
  return {ok: true}
}

/** 成就奖励里的现金部分：按成就点折算，5 点 = 75 元，200 点 = 3000 元。 */
export const achievementRewardYuan = (points: number): number => Math.max(50, points * 15)
export const ACHIEVEMENT_REWARD_TOTAL = ACHIEVEMENTS.reduce((sum, def) => sum + achievementRewardYuan(def.points), 0)

/** 给面板用的分类名（成就称号描述里会带）。 */
export const categoryLabel = (cat: AchievementCategory): string => CATEGORY_LABEL[cat]
