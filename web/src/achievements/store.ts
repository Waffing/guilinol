/**
 * 成就存档块（成就点 / 已解锁 / 统计 / 称号衣橱与装饰 / 已领取奖励）。
 * 只依赖类型与纯函数，game/save.ts 与引擎都能用，不会形成循环。
 */
import {byId} from './catalog'

/**
 * 成就自己的本地存档键（按账号归档，见 cloud-session.ts）。
 * 统计每帧都在变，绝不能借主存档落盘：云同步按整份存档的 updatedAt 决定胜负，
 * 一台挂机的设备不断刷新时间戳，会用旧余额盖掉另一台刚赚的钱。
 */
export const ACHIEVEMENTS_KEY = 'glol.achievements.v1'

export interface AchievementStats {
  // 登录
  logins: number
  // 财富（累计口径：花钱不掉进度）
  earned: number
  spent: number
  trades: number
  // 骑行 / 驾驶（米）
  bikeM: number
  carM: number
  carNightM: number
  // 无人机
  droneFlights: number
  droneMs: number
  droneSessionMs: number
  droneM: number
  droneMaxAlt: number
  droneRepairs: number
  droneCrashesHard: number
  droneSwims: number
  // 直升机
  heliFlights: number
  heliMs: number
  heliSessionMs: number
  heliM: number
  // 飞行合计（无人机 + 直升机）
  flightMs: number
  flightNightMs: number
  // 钓鱼
  fish: number
  fishNight: number
  fishWeightG: number
  fishSpecies: string[]
  fishEmptyMax: number
  // 吃喝
  noodles: number
  foods: string[]
  // 吸烟
  cigarettes: number
  smokeFaint: number
  // 探索（区域/地标 id）
  regions: string[]
  landmarks: string[]
  nightRegions: string[]
  // 拍照
  photos: number
  photoNight: number
  photoRain: number
  photoSunrise: number
  photoAerial: number
  photoLandmarks: string[]
  // 社交与反馈
  chats: number
  chatEmojis: number
  onlineMs: number
  feedbacks: number
  feedbackAccepted: number
  friends: number
  // 趣味
  bikeFalls: number
  carHorns: number
  nightOwl: number
  lostMs: number
  richPoor: number
  // 任务与打工
  missionsStarted: number
  missionsDone: number
  missionsFailed: number
  missionsAbandoned: number
  missionFirstClear: number
  missionReward: number
  drinksServed: number
  cookingStages: number
  // 装扮与座驾
  purchases: number
  drinkBuys: number
  outfits: number
  avatarChanges: number
  garageSummons: number
  garageMods: number
  garageServices: number
  testRides: number
  // 市井百态
  fines: number
  finesAmount: number
  crashes: number
  punches: number
  ebikeTipovers: number
  boatLights: number
  hails: number
  crowdBumps: number
  bagFull: number
  knockdownMas: number
  // 桂林牌局
  cardPlays: number
  cardWins: number
  cardZipaiWins: number
  cardMahjongWins: number
  cardDoudizhuWins: number
  cardStreakMax: number
  cardRoomWins: number
  cardBroke: number
}

export interface AchievementSave {
  version: 1
  points: number
  /** id → 解锁时间戳（毫秒） */
  unlocked: Record<string, number>
  stats: AchievementStats
  /** 旧字段：已装备的称号（成就 id；称号文本由目录给出）。新存档同时写 titleId。 */
  title: string | null
  /** 已获得装饰 id（头像框/涂装等） */
  frames: string[]
  /** 已装备装饰 id */
  frame: string | null
  /** 称号衣橱：已拥有的规范称号 id（ach: / unlock: / buy:） */
  titles: string[]
  /** 已佩戴的规范称号 id；null = 未佩戴 */
  titleId: string | null
  /** 已领取的成就奖励：成就 id → 领取时间（毫秒） */
  claimed: Record<string, number>
  /** 最近一次手动换/卸称号的时间：合并时新的一侧说了算，否则「卸下」会被另一侧填回来 */
  titleAt: number
  frameAt: number
}

export const EMPTY_STATS: AchievementStats = {
  logins: 0,
  earned: 0, spent: 0, trades: 0,
  bikeM: 0, carM: 0, carNightM: 0,
  droneFlights: 0, droneMs: 0, droneSessionMs: 0, droneM: 0, droneMaxAlt: 0,
  droneRepairs: 0, droneCrashesHard: 0, droneSwims: 0,
  heliFlights: 0, heliMs: 0, heliSessionMs: 0, heliM: 0,
  flightMs: 0, flightNightMs: 0,
  fish: 0, fishNight: 0, fishWeightG: 0, fishSpecies: [], fishEmptyMax: 0,
  noodles: 0, foods: [],
  cigarettes: 0, smokeFaint: 0,
  regions: [], landmarks: [], nightRegions: [],
  photos: 0, photoNight: 0, photoRain: 0, photoSunrise: 0, photoAerial: 0, photoLandmarks: [],
  chats: 0, chatEmojis: 0, onlineMs: 0, feedbacks: 0, feedbackAccepted: 0, friends: 0,
  bikeFalls: 0, carHorns: 0, nightOwl: 0, lostMs: 0, richPoor: 0,
  missionsStarted: 0, missionsDone: 0, missionsFailed: 0, missionsAbandoned: 0,
  missionFirstClear: 0, missionReward: 0, drinksServed: 0, cookingStages: 0,
  purchases: 0, drinkBuys: 0, outfits: 0, avatarChanges: 0,
  garageSummons: 0, garageMods: 0, garageServices: 0, testRides: 0,
  fines: 0, finesAmount: 0, crashes: 0, punches: 0, ebikeTipovers: 0,
  boatLights: 0, hails: 0, crowdBumps: 0, bagFull: 0, knockdownMas: 0,
  cardPlays: 0, cardWins: 0, cardZipaiWins: 0, cardMahjongWins: 0, cardDoudizhuWins: 0,
  cardStreakMax: 0, cardRoomWins: 0, cardBroke: 0,
}

/** 成就点只由已解锁列表决定，两份存档合并时不会少算或多算。 */
export const pointsOf = (unlocked: Record<string, number>): number =>
  Object.keys(unlocked).reduce((sum, id) => sum + (byId.get(id)?.points ?? 0), 0)

export function emptyAchievements(): AchievementSave {
  return {version: 1, points: 0, unlocked: {}, stats: sanitizeStats(null), title: null, frames: [], frame: null,
    titles: [], titleId: null, claimed: {}, titleAt: 0, frameAt: 0}
}

const isObj = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const num = (value: unknown, fallback = 0): number =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : fallback

const strings = (value: unknown): string[] =>
  Array.isArray(value) ? [...new Set(value.filter((item): item is string => typeof item === 'string'))] : []

export function sanitizeStats(raw: unknown): AchievementStats {
  const data = isObj(raw) ? raw : {}
  const stats: AchievementStats = {...EMPTY_STATS}
  for (const key of Object.keys(EMPTY_STATS) as (keyof AchievementStats)[]) {
    const value = data[key as string]
    if (Array.isArray(EMPTY_STATS[key])) {
      ;(stats[key] as string[]) = strings(value).slice(0, 512)
    } else {
      ;(stats[key] as number) = num(value)
    }
  }
  return stats
}

export function readAchievements(raw: unknown): AchievementSave {
  if (!isObj(raw) || raw.version !== 1) return emptyAchievements()
  const unlocked: Record<string, number> = {}
  if (isObj(raw.unlocked)) {
    for (const [id, at] of Object.entries(raw.unlocked)) {
      if (typeof at === 'number' && Number.isFinite(at) && at > 0) unlocked[id] = Math.trunc(at)
    }
  }
  const title = typeof raw.title === 'string' && raw.title ? raw.title : null
  const frames = strings(raw.frames)
  const frame = typeof raw.frame === 'string' && frames.includes(raw.frame) ? raw.frame : null
  const titles = strings(raw.titles)
  const titleId = typeof raw.titleId === 'string' && raw.titleId ? raw.titleId : null
  const claimed: Record<string, number> = {}
  if (isObj(raw.claimed)) {
    for (const [id, at] of Object.entries(raw.claimed)) {
      if (typeof at === 'number' && Number.isFinite(at) && at > 0) claimed[id] = Math.trunc(at)
    }
  }
  return {
    version: 1,
    points: pointsOf(unlocked),
    unlocked,
    stats: sanitizeStats(raw.stats),
    title,
    frames,
    frame,
    titles,
    titleId,
    claimed,
    titleAt: num(raw.titleAt),
    frameAt: num(raw.frameAt),
  }
}

/** 云合并：解锁取并集（时间取早的），统计取较大值，称号/装饰取已装备一侧（本地优先）。 */
export function mergeAchievements(local: AchievementSave, cloud: AchievementSave): AchievementSave {
  const unlocked: Record<string, number> = {...cloud.unlocked}
  for (const [id, at] of Object.entries(local.unlocked)) unlocked[id] = Math.min(unlocked[id] ?? at, at)
  const claimed: Record<string, number> = {...cloud.claimed}
  for (const [id, at] of Object.entries(local.claimed)) claimed[id] = Math.min(claimed[id] ?? at, at)
  const stats: AchievementStats = {...EMPTY_STATS}
  for (const key of Object.keys(EMPTY_STATS) as (keyof AchievementStats)[]) {
    const l = local.stats[key]
    const c = cloud.stats[key]
    if (Array.isArray(l)) {
      ;(stats[key] as string[]) = [...new Set([...((c as string[]) ?? []), ...((l as string[]) ?? [])])].slice(0, 512)
    } else {
      ;(stats[key] as number) = Math.max(num(l), num(c))
    }
  }
  const frames = [...new Set([...cloud.frames, ...local.frames])]
  const titles = [...new Set([...cloud.titles, ...local.titles])]
  // 都没手动换过（时间都是 0）时，谁戴着就用谁。
  const worn = cloud.titleAt > local.titleAt || (local.titleAt === cloud.titleAt && !local.titleId && !local.title) ? cloud : local
  const framed = cloud.frameAt > local.frameAt || (local.frameAt === cloud.frameAt && !local.frame) ? cloud : local
  return {version: 1, points: pointsOf(unlocked), unlocked, stats,
    title: worn.title, titleId: worn.titleId, frames, titles, claimed,
    frame: framed.frame && frames.includes(framed.frame) ? framed.frame : null,
    titleAt: Math.max(local.titleAt, cloud.titleAt), frameAt: Math.max(local.frameAt, cloud.frameAt)}
}

/** 除统计外的内容（解锁/领取/称号/装饰）是否不同：决定要不要尽快同步到云端。 */
export function sameMilestones(a: AchievementSave, b: AchievementSave): boolean {
  const key = (v: AchievementSave) => JSON.stringify([Object.keys(v.unlocked).sort(), Object.keys(v.claimed).sort(),
    [...v.titles].sort(), [...v.frames].sort(), v.titleId, v.frame])
  return key(a) === key(b)
}

export function readJournal(storage: Pick<Storage, 'getItem'>): AchievementSave {
  try { return readAchievements(JSON.parse(storage.getItem(ACHIEVEMENTS_KEY) ?? 'null')) } catch { return emptyAchievements() }
}
