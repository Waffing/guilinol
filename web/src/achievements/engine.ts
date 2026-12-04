/**
 * 成就引擎（IDOK-643）：累计统计、监听玩法事件、达成即发成就点 + toast，落盘走主存档。
 * 引擎不碰 three 场景：位置/车辆/飞行由 main.ts 每帧通过 tick() 喂进来。
 * 增量：称号衣橱（成就/条件/购买三类）、佩戴、成就奖励领取，交易统一走 commerce。
 */
import {getActiveSaveSnapshot, stageAchievements} from '../game/save'
import {creditReward, executePurchase} from '../game/commerce'
import {mpOnline} from '../ui/mp-pref'
import {getState, onEvent} from '../game/state'
import {ACHIEVEMENTS, EXPLORE_LANDMARKS, EXPLORE_REGIONS, byId, isNight, type AchievementDef} from './catalog'
import {ACHIEVEMENTS_KEY, EMPTY_STATS, emptyAchievements, mergeAchievements, pointsOf, readAchievements, readJournal, type AchievementSave, type AchievementStats} from './store'
import {
  TITLES, TITLE_BY_ID, achievementRewardYuan, canonicalTitleId,
  isTitleOwned, purchaseGate, titleById, unlockProgress, type TitleDef,
} from './titles'

export interface TickInfo {
  dt: number
  /** 步行坐标（未落地时就是相机，里程只算步行载体，所以这个值始终喂人） */
  x: number
  z: number
  /** 步行载体：foot / bike / bicycle / car / boat */
  vehicle: string
  hour: number
  weather: string
  /** 无人机：在飞时给机身坐标与高度 */
  drone: {x: number; y: number; z: number; active: boolean} | null
  /** 直升机：在飞时给机身坐标与高度 */
  heli: {x: number; y: number; z: number; active: boolean} | null
  /** 摔倒了（骑行） */
  bikeDown: boolean
  /** 人已落地（游览视角的相机不算「到过」） */
  landed: boolean
}

export interface PhotoInfo {
  aerial: boolean
  landmark: string | null
}

type Listener = (save: AchievementSave) => void

let save: AchievementSave = emptyAchievements()
let listeners = new Set<Listener>()
let saveAt = 0
let written = ''
const OWNER_KEY = 'glol.save.owner'
let owner: string | null = null
let evaluateAt = 0
let booted = false

// tick 运行态（不落盘）
let lastX = 0
let lastZ = 0
let hasLast = false
let droneWas = false
let droneLast: {x: number; z: number} | null = null
let droneSession = 0
let heliWas = false
let heliLast: {x: number; z: number} | null = null
let heliSession = 0
let downWas = false
let lostAnchor: {x: number; z: number} | null = null
let lostWander = 0
let lostTravel = 0
let fishAwaiting = false
let fishEmptyStreak = 0
let smokeTimes: number[] = []
let cardStreak = 0
let mashed = false
let bagWasFull = false
let sinceRide = Infinity
/** 最近一帧的小时：事件回调里判断夜间用（钓鱼/拍照不在 tick 线程里算时间）。 */
let currentHour = 12

function resetSession() {
  hasLast = false; droneWas = false; droneLast = null; droneSession = 0
  heliWas = false; heliLast = null; heliSession = 0; downWas = false
  lostAnchor = null; lostWander = 0; lostTravel = 0
  fishAwaiting = false; fishEmptyStreak = 0; smokeTimes = []; cardStreak = 0
  mashed = false; bagWasFull = false; sinceRide = Infinity
}

/** 算作「累计收入」的进账来源；赔付、退款等不算。 */
const INCOME = /^(mission_(delivery|errand|taxi|race|first_clear):|spot_bounty:|achievement:|fishing$|cards$)/

const isIframe = typeof window !== 'undefined'

function clone(source: AchievementSave): AchievementSave {
  // 遍历 EMPTY_STATS 自动复制数组字段；早先手写列表，新增数组统计时容易漏掉导致引用共享。
  const stats = {...source.stats}
  for (const key of Object.keys(EMPTY_STATS) as (keyof AchievementStats)[]) {
    if (Array.isArray(source.stats[key])) (stats[key] as string[]) = [...(source.stats[key] as string[])]
  }
  return {
    version: 1,
    points: source.points,
    unlocked: {...source.unlocked},
    stats,
    title: source.title,
    frames: [...source.frames],
    frame: source.frame,
    titles: [...(source.titles ?? [])],
    titleId: source.titleId ?? null,
    claimed: {...(source.claimed ?? {})},
    titleAt: source.titleAt ?? 0,
    frameAt: source.frameAt ?? 0,
  }
}

/**
 * 读档/云合并后把称号衣橱补齐：
 * - 所有已达成成就自带的称号都算拥有（兼容没有 titles 字段的旧存档）；
 * - 旧存档只存 title（成就 id），换算成规范的 titleId；
 * - title 字段反向镜像成就型称号，保证老面板/回归脚本读到的语义不变。
 */
function reconcileTitles(target: AchievementSave) {
  const owned = new Set(target.titles ?? [])
  for (const def of ACHIEVEMENTS) {
    if (def.title && target.unlocked[def.id]) owned.add(`ach:${def.id}`)
  }
  target.titles = [...owned]
  if (!target.titleId && target.title) {
    const cid = canonicalTitleId(target.title)
    if (cid && owned.has(cid)) target.titleId = cid
  }
  if (target.titleId && !owned.has(target.titleId)) target.titleId = null
  const eq = titleById(target.titleId)
  target.title = eq?.kind === 'achievement' ? eq.achievementId ?? null : null
}

/**
 * 把一份存档块写进引擎持有的对象（原地赋值，不替换 stats 引用）。
 * boot() 里事件回调持有 `save.stats` 的引用，替换整个 save 会让回调写到旧对象上。
 */
function applySave(next: AchievementSave) {
  save.points = next.points
  save.unlocked = next.unlocked
  Object.assign(save.stats, next.stats)
  save.title = next.title
  save.frames = next.frames
  save.frame = next.frame
  save.titles = [...(next.titles ?? [])]
  save.titleId = next.titleId ?? null
  save.claimed = {...(next.claimed ?? {})}
  save.titleAt = next.titleAt ?? 0
  save.frameAt = next.frameAt ?? 0
  reconcileTitles(save)
}

/** 引擎持有的存档块以主存档为准；外部合并/读档后调用。 */
export function loadAchievements(): AchievementSave {
  applySave(mergeAchievements(readJournal(localStorage), readAchievements(getActiveSaveSnapshot().achievements)))
  return save
}

/** 局数/胜场以牌局存档为准（只增不减），成就上线前打的牌也算数。 */
function syncCardStats() {
  const s = save.stats
  const {zipai, mahjong, doudizhu} = getActiveSaveSnapshot().cards.games
  s.cardZipaiWins = Math.max(s.cardZipaiWins, zipai.wins)
  s.cardMahjongWins = Math.max(s.cardMahjongWins, mahjong.wins)
  s.cardDoudizhuWins = Math.max(s.cardDoudizhuWins, doudizhu.wins)
  s.cardPlays = Math.max(s.cardPlays, zipai.plays + mahjong.plays + doudizhu.plays)
  s.cardWins = Math.max(s.cardWins, zipai.wins + mahjong.wins + doudizhu.wins)
}

/** 主存档读档后，把云/本地合并结果与内存统计再并一次，避免联机同步把成就冲掉。 */
function mergeLoadedSave() {
  applySave(mergeAchievements(mergeAchievements(clone(save), readJournal(localStorage)), readAchievements(getActiveSaveSnapshot().achievements)))
  syncCardStats()
  stageAchievements(clone(save))
  notify()
  persist(false)
}

/** main.ts 启动时显式挂一次事件钩子（不依赖首帧 tick）。 */
export function bootAchievements() {
  if (!booted) boot()
}

function notify() {
  for (const listener of [...listeners]) listener(save)
}

/** 写成就自己的存档键。主存档只在内存里挂一份，不刷新它的 updatedAt（见 store.ts 说明）。 */
function persist(immediate: boolean) {
  if (!immediate && performance.now() - saveAt <= 20000) return
  // 另一个标签页已经换了账号：这里的进度属于旧账号，不能写进新账号的键。
  if (localStorage.getItem(OWNER_KEY) !== owner) return
  saveAt = performance.now()
  applySave(mergeAchievements(clone(save), readJournal(localStorage)))
  const text = JSON.stringify(save)
  if (text === written) return
  stageAchievements(clone(save))
  try { localStorage.setItem(ACHIEVEMENTS_KEY, text) } catch { return }
  written = text
  // 解锁/领取/佩戴要尽快进云端；单纯的里程和时长跟着例行同步走。
  if (immediate) window.dispatchEvent(new Event('glol:achievements-written'))
}

/** 换账号：先把内存里的进度写回原账号，再清空，新账号从自己的存档读起。 */
function leaveAccount() { persist(true) }
function enterAccount(event: Event) {
  owner = localStorage.getItem(OWNER_KEY)
  // 游客登录：游客进度并入账号；从别的账号切过来才清空。
  if (!(event as CustomEvent<{fresh: boolean}>).detail.fresh) return
  applySave(emptyAchievements())
  written = ''
  resetSession()
}

/** 每帧喂数据；间隔内统计 + 探索判定 + 解锁评估。 */
export function tick(info: TickInfo) {
  if (!booted) boot()
  const s = save.stats
  const hour = info.hour
  currentHour = hour
  const night = isNight(hour)

  // 联机时长
  if (mpOnline()) s.onlineMs += info.dt * 1000

  // 里程：只算步行载体，载具之间跳转时用距离上限防传送给。
  // frameStep 必须在更新 lastX/lastZ 之前算，迷路计时也用它（早先这里恒为 0）。
  const frameStep = hasLast && info.landed ? Math.hypot(info.x - lastX, info.z - lastZ) : 0
  if (hasLast && frameStep > 0.01 && frameStep < 40) {
    if (info.vehicle === 'bike' || info.vehicle === 'bicycle') s.bikeM += frameStep
    else if (info.vehicle === 'car') { s.carM += frameStep; if (night) s.carNightM += frameStep }
  }
  lastX = info.x
  lastZ = info.z
  hasLast = info.landed

  // 迷路：同一锚点 120 m 内一直动，绕满 10 分钟；位移超过 120 m 就重置。
  if (!lostAnchor) { lostAnchor = {x: info.x, z: info.z}; lostWander = 0; lostTravel = 0 }
  const spread = Math.hypot(info.x - lostAnchor.x, info.z - lostAnchor.z)
  if (spread > 120) { lostAnchor = {x: info.x, z: info.z}; lostWander = 0; lostTravel = 0 }
  else {
    // 按速度判断「在走」，跟帧率无关。
    if (info.landed && frameStep < 40 && frameStep > info.dt * 0.5) lostTravel += info.dt
    else lostTravel = Math.max(0, lostTravel - info.dt)
    lostWander = Math.max(lostWander, lostTravel)
    s.lostMs = Math.max(s.lostMs, Math.round(lostWander * 1000))
  }

  // 无人机：起飞次数、时长（含单次）、里程、最高高度。
  const drone = info.drone
  if (drone?.active) {
    if (!droneWas) { s.droneFlights += 1; droneSession = 0 }
    s.droneMs += info.dt * 1000
    s.flightMs += info.dt * 1000
    if (night) s.flightNightMs += info.dt * 1000
    droneSession += info.dt
    s.droneSessionMs = Math.max(s.droneSessionMs, Math.round(droneSession * 1000))
    if (droneLast) {
      const step = Math.hypot(drone.x - droneLast.x, drone.z - droneLast.z)
      if (step > 0.01 && step < 60) s.droneM += step
    }
    droneLast = {x: drone.x, z: drone.z}
    s.droneMaxAlt = Math.max(s.droneMaxAlt, Math.round(drone.y))
  } else if (droneWas) { droneSession = 0; droneLast = null }
  droneWas = !!drone?.active

  // 直升机。
  const heli = info.heli
  if (heli?.active) {
    if (!heliWas) { s.heliFlights += 1; heliSession = 0 }
    s.heliMs += info.dt * 1000
    s.flightMs += info.dt * 1000
    if (night) s.flightNightMs += info.dt * 1000
    heliSession += info.dt
    s.heliSessionMs = Math.max(s.heliSessionMs, Math.round(heliSession * 1000))
    if (heliLast) {
      const step = Math.hypot(heli.x - heliLast.x, heli.z - heliLast.z)
      if (step > 0.01 && step < 80) s.heliM += step
    }
    heliLast = {x: heli.x, z: heli.z}
    s.droneMaxAlt = Math.max(s.droneMaxAlt, Math.round(heli.y))
  } else if (heliWas) { heliSession = 0; heliLast = null }
  heliWas = !!heli?.active

  // 骑行摔倒计数（上升沿）。
  sinceRide = info.vehicle === 'bike' || info.vehicle === 'bicycle' ? 0 : sinceRide + info.dt
  if (info.bikeDown && !downWas && sinceRide < 3) s.bikeFalls += 1
  if (!info.bikeDown) mashed = false
  downWas = info.bikeDown

  // 凌晨 2–4 点在线。
  if (hour >= 2 && hour < 4) s.nightOwl = 1

  // 探索区域/地标：步行与飞行都算（人站在哪、飞到哪里都算探索）。
  const spot = drone?.active ? drone : heli?.active ? heli : info.landed ? info : null
  if (spot) {
    for (const region of EXPLORE_REGIONS) {
      if (Math.hypot(spot.x - region.x, spot.z - region.z) > region.r) continue
      if (!s.regions.includes(region.id)) s.regions.push(region.id)
      if (night && !s.nightRegions.includes(region.id)) s.nightRegions.push(region.id)
    }
    for (const lm of EXPLORE_LANDMARKS) {
      if (lm.pending || s.landmarks.includes(lm.id)) continue
      if (lm.night && !night) continue
      if (Math.hypot(spot.x - lm.x, spot.z - lm.z) <= lm.r) s.landmarks.push(lm.id)
    }
  }

  // 月光族：余额 < 10 且累计收入 > 10000。
  if (s.earned > 10000 && getState().money < 10) s.richPoor = 1

  // 连吸判定：10 分钟内 3 支 → 烟霞上头。
  if (smokeTimes.length >= 3) {
    const windowMs = 10 * 60 * 1000
    if (smokeTimes[smokeTimes.length - 1] - smokeTimes[smokeTimes.length - 3] < windowMs) s.smokeFaint = 1
  }

  evaluate()
  persist(false)
}

export function evaluate(force = false) {
  if (!booted) return
  const now = Date.now()
  if (!force && now < evaluateAt) return
  evaluateAt = now + 300
  const fresh: AchievementDef[] = []
  for (const def of ACHIEVEMENTS) {
    if (save.unlocked[def.id]) continue
    const progress = def.progress(save.stats, save)
    if (progress + 1e-6 >= def.goal) {
      markUnlocked(def)
      fresh.push(def)
    }
  }
  // 条件解锁型称号：达成里程碑就自动入库，不弹成就 toast，改用称号解锁 toast。
  const newTitles: TitleDef[] = []
  for (const def of TITLES) {
    if (def.kind !== 'unlock' || isTitleOwned(save, def.id)) continue
    const prog = unlockProgress(def, save)
    if (prog && prog.value >= prog.goal) {
      grantTitleCore(def.id)
      newTitles.push(def)
    }
  }
  // 老玩家首次接入时可能一次补发几十个成就：只通知一次、只落盘一次，
  // 避免每个解锁都同步写一遍 localStorage。toast 在 UI 侧限流。
  if (fresh.length || newTitles.length) {
    notify()
    persist(true)
    if (isIframe) {
      for (const def of fresh) {
        window.dispatchEvent(new CustomEvent('glol:achievement-unlock', {
          detail: {id: def.id, name: def.name, points: def.points, title: def.title ?? null, decor: def.decor ?? null,
            yuan: achievementRewardYuan(def.points)},
        }))
      }
      for (const def of newTitles) {
        window.dispatchEvent(new CustomEvent('glol:title-unlock', {detail: {id: def.id, name: def.name, kind: def.kind}}))
      }
    }
  }
}

function markUnlocked(def: AchievementDef) {
  save.unlocked[def.id] = Date.now()
  save.points = pointsOf(save.unlocked)
  if (def.decorId && !save.frames.includes(def.decorId)) save.frames.push(def.decorId)
  // 成就自带的称号立刻进衣橱；第一个称号/装饰直接佩戴，之后自己在面板里换。
  if (def.title) {
    const tid = `ach:${def.id}`
    if (!save.titles.includes(tid)) save.titles.push(tid)
    if (!save.titleId) { save.titleId = tid; save.title = def.id }
  }
  if (def.decorId && !save.frame) save.frame = def.decorId
}

/** 只改内存，不通知/落盘；由 evaluate 批量收口，避免一次补发写几十次存档。 */
function grantTitleCore(id: string) {
  if (!TITLE_BY_ID.has(id)) return
  if (!save.titles.includes(id)) save.titles.push(id)
  if (!save.titleId) {
    save.titleId = id
    const def = titleById(id)
    save.title = def?.kind === 'achievement' ? def.achievementId ?? null : null
  }
}

function syncLegacyTitle() {
  const def = titleById(save.titleId)
  save.title = def?.kind === 'achievement' ? def.achievementId ?? null : null
}

export function onAchievements(fn: Listener): () => void {
  listeners.add(fn)
  return () => { listeners.delete(fn) }
}

export function achievementsState(): AchievementSave { return save }

/** 面板用：某个成就当前进度与达成线。 */
export function achievementProgress(def: AchievementDef): {value: number; goal: number; done: boolean; unlocked: boolean; title: string | null; decor: string | null} {
  const unlocked = !!save.unlocked[def.id]
  const value = Math.min(def.progress(save.stats, save), def.goal)
  return {value, goal: def.goal, done: unlocked, unlocked, title: def.title ?? null, decor: def.decor ?? null}
}

/** 佩戴称号：可传规范 id（ach:/unlock:/buy:）或旧的成就 id；传 null 卸下。 */
export function equipTitle(id: string | null): boolean {
  const canonical = id === null ? null : canonicalTitleId(id)
  if (canonical && !isTitleOwned(save, canonical)) return false
  save.titleId = canonical
  save.titleAt = Date.now()
  syncLegacyTitle()
  notify()
  persist(true)
  return true
}

/** 把称号发进衣橱（成就/条件解锁或购买成功后调用）；没有佩戴时自动戴上。 */
export function grantTitle(id: string): boolean {
  if (!TITLE_BY_ID.has(id) || isTitleOwned(save, id)) return false
  grantTitleCore(id)
  notify()
  persist(true)
  return true
}

export function equipFrame(id: string | null) {
  if (id && !save.frames.includes(id)) return
  save.frame = id
  save.frameAt = Date.now()
  notify()
  persist(true)
}

// ── 购买型称号：交易走 commerce 的六步原子流程（定价 / 幂等 / 余额 / 落盘 / 事件） ──
export interface BuyTitleResult {
  ok: boolean
  code: string
  id: string
  charged: number
  balanceAfter: number
  reason?: string
}

export function buyTitle(id: string): BuyTitleResult {
  const def = titleById(id)
  const balance = getState().money
  const fail = (code: string, reason?: string): BuyTitleResult => ({ok: false, code, id, charged: 0, balanceAfter: balance, ...(reason ? {reason} : {})})
  if (!def || def.kind !== 'purchase') return fail('INVALID_ITEM')
  if (isTitleOwned(save, id)) return fail('ALREADY_OWNED')
  const gate = purchaseGate(def, save)
  if (!gate.ok) return fail('TITLE_LOCKED', gate.reason)
  const res = executePurchase({
    shopId: 'achievements', itemType: 'title', itemId: id,
    expectedPrice: def.price ?? 0, idempotencyKey: `title:${id}`,
  })
  if (!res.ok) return fail(res.code)
  grantTitleCore(id)
  notify()
  persist(true)
  if (isIframe) window.dispatchEvent(new CustomEvent('glol:title-unlock', {detail: {id, name: def.name, kind: def.kind, bought: true}}))
  return {ok: true, code: res.code, id, charged: res.charged, balanceAfter: res.balanceAfter}
}

// ── 成就奖励：解锁即得成就点 / 称号 / 装饰，现金奖励由玩家手动领取（一次一笔，幂等） ──
export interface ClaimResult {
  ok: boolean
  code: string
  id: string
  credited: number
  balanceAfter: number
  count?: number
}

/** 奖励里的称号/装饰是解锁时就发的；这里补一次兜底，保证老存档也能领全。 */
function ensureRewardGrants(def: AchievementDef) {
  if (def.title) {
    const tid = `ach:${def.id}`
    if (!save.titles.includes(tid)) save.titles.push(tid)
  }
  if (def.decorId && !save.frames.includes(def.decorId)) save.frames.push(def.decorId)
  if (!save.titleId && def.title) grantTitleCore(`ach:${def.id}`)
  syncLegacyTitle()
}

export function claimAchievementReward(id: string): ClaimResult {
  const def = byId.get(id)
  const balance = getState().money
  const fail = (code: string): ClaimResult => ({ok: false, code, id, credited: 0, balanceAfter: balance})
  if (!def || !save.unlocked[id]) return fail('LOCKED')
  if (save.claimed[id]) return fail('ALREADY_CLAIMED')
  const amount = achievementRewardYuan(def.points)
  // 先在内存存档上打好已领标记，发钱时同一次写盘带走；失败再撤回。
  save.claimed[id] = Date.now()
  stageAchievements(clone(save))
  const res = creditReward({
    source: 'achievement', refId: id, amount,
    idempotencyKey: `achievement_reward:${id}:${save.unlocked[id]}`,
  })
  if (!res.ok) { delete save.claimed[id]; stageAchievements(clone(save)); return fail(res.code) }
  ensureRewardGrants(def)
  notify()
  persist(true)
  if (isIframe) window.dispatchEvent(new CustomEvent('glol:achievement-reward', {
    detail: {id, name: def.name, credited: res.credited, title: def.title ?? null, decor: def.decor ?? null},
  }))
  return {ok: true, code: res.code, id, credited: res.credited, balanceAfter: res.balanceAfter}
}

/** 一键领取：一笔交易发放全部待领现金，再逐条打上已领标记。 */
export function claimAllAchievementRewards(): ClaimResult {
  const ids = Object.keys(save.unlocked).filter(id => byId.has(id) && !save.claimed[id])
  const balance = getState().money
  if (!ids.length) return {ok: true, code: 'EMPTY', id: 'all', credited: 0, balanceAfter: balance, count: 0}
  const amount = ids.reduce((sum, id) => sum + achievementRewardYuan(byId.get(id)!.points), 0)
  const sorted = [...ids].sort()
  let hash = 0
  for (const ch of sorted.join('|')) hash = (hash * 31 + ch.charCodeAt(0)) | 0
  const at = Date.now()
  for (const id of ids) save.claimed[id] = at
  stageAchievements(clone(save))
  const res = creditReward({
    source: 'achievement', refId: `batch:${ids.length}`, amount,
    idempotencyKey: `achievement_reward:batch:${hash}:${ids.length}`,
  })
  if (!res.ok) {
    for (const id of ids) delete save.claimed[id]
    stageAchievements(clone(save))
    return {ok: false, code: res.code, id: 'all', credited: 0, balanceAfter: balance, count: 0}
  }
  for (const id of ids) {
    const def = byId.get(id)
    if (def) ensureRewardGrants(def)
  }
  notify()
  persist(true)
  if (isIframe) window.dispatchEvent(new CustomEvent('glol:achievement-reward', {
    detail: {id: 'all', name: '一键领取', credited: res.credited, title: null, decor: null, count: ids.length},
  }))
  return {ok: true, code: res.code, id: 'all', credited: res.credited, balanceAfter: res.balanceAfter, count: ids.length}
}

export function claimableCount(): number {
  return Object.keys(save.unlocked).filter(id => byId.has(id) && !save.claimed[id]).length
}

/** verify-only：给测试造一笔真实余额（走 commerce，保证 money:change / 累计收入口径一致）。 */
export function debugFund(amount: number) {
  return creditReward({source: 'achievement', refId: 'verify_fund', amount,
    idempotencyKey: `verify_fund:${Date.now()}:${Math.random().toString(36).slice(2, 8)}`})
}

// ── 事件钩子（main.ts 启动时挂一次） ──
function boot() {
  booted = true
  owner = localStorage.getItem(OWNER_KEY)
  loadAchievements()
  const s = save.stats
  s.logins += 1
  syncCardStats()

  // 主存档事件总线：读档合并 + 钱 + 任务/罚单/撞车/商店/装扮/车库/试驾。
  // 一个监听器按 type 分派，新增玩法只加 case，不用再挂一个 onEvent。
  onEvent(event => {
    switch (event.type) {
      case 'save:loaded':
      case 'save:synced':
        // 云存档同步 / 读档后把两侧成就合并，避免主存档覆盖掉内存里刚攒的统计。
        mergeLoadedSave()
        return
      case 'money:change':
        // 收入 / 消费 / 交易：名单内的进账记收入、扣款记消费。
        if (!Number.isFinite(event.delta) || event.delta === 0) return
        if (event.delta > 0 && !INCOME.test(event.reason)) return
        s.trades += 1
        if (event.delta > 0) s.earned += event.delta
        else s.spent += -event.delta
        break
      case 'mission:start': s.missionsStarted += 1; break
      case 'mission:done':
        s.missionsDone += 1
        if (event.firstClear) s.missionFirstClear += 1
        if (Number.isFinite(event.reward)) s.missionReward += Math.max(0, event.reward)
        break
      case 'mission:fail': s.missionsFailed += 1; break
      case 'mission:abandon': s.missionsAbandoned += 1; break
      case 'fine': s.fines += 1; s.finesAmount += Math.max(0, event.amount); break
      case 'crash': s.crashes += 1; break
      case 'shop:buy':
        s.purchases += 1
        if (event.itemType === 'drink_item') s.drinkBuys += 1
        break
      case 'outfit:equip': s.outfits += 1; break
      case 'garage:summon': s.garageSummons += 1; break
      case 'garage:mod': s.garageMods += 1; break
      case 'garage:service': s.garageServices += 1; break
      case 'testride:start': s.testRides += 1; break
      default: return
    }
    evaluate(true)
    persist(false)
  })

  // 钓鱼：上钩记数（夜间另计），大物记最大重量，物种集齐；空军 = 抛竿后没上鱼。
  window.addEventListener('fishing:catch', event => {
    const detail = (event as CustomEvent<{speciesId?: string; weight?: number; name?: string}>).detail ?? {}
    s.fish += 1
    fishAwaiting = false
    fishEmptyStreak = 0
    bagWasFull = false
    if (isNight(currentHour)) s.fishNight += 1
    if (Number.isFinite(detail.weight) && (detail.weight ?? 0) > 0) {
      s.fishWeightG = Math.max(s.fishWeightG, Math.round((detail.weight as number) * 1000))
    }
    if (detail.speciesId && !s.fishSpecies.includes(detail.speciesId)) s.fishSpecies.push(detail.speciesId)
    evaluate(true)
    persist(false)
  })
  window.addEventListener('fishing:cast', () => {
    if (fishAwaiting) fishEmptyStreak += 1
    fishAwaiting = true
    s.fishEmptyMax = Math.max(s.fishEmptyMax, fishEmptyStreak)
    persist(false)
  })

  // 牌局：只认真正入账的一局（重复结算的 code 不是 OK）。
  window.addEventListener('glol:cards-round', event => {
    const detail = (event as CustomEvent<{win?: boolean; delta?: number; room?: boolean; code?: string}>).detail ?? {}
    if (detail.code !== 'OK') return
    syncCardStats()
    cardStreak = detail.win ? cardStreak + 1 : 0
    s.cardStreakMax = Math.max(s.cardStreakMax, cardStreak)
    if (detail.win && detail.room) s.cardRoomWins += 1
    if ((detail.delta ?? 0) < 0 && getState().money === 0) s.cardBroke = 1
    evaluate(true)
    persist(false)
  })

  // 聊天：发送成功计数；含 emoji 的消息计表情。
  window.addEventListener('glol:chat-sent', event => {
    const text = String((event as CustomEvent<{text?: string}>).detail?.text ?? '')
    s.chats += 1
    const emoji = text.match(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu)
    if (emoji) s.chatEmojis += emoji.length
    evaluate(true)
    persist(false)
  })

  // 拍照：主层在 onCapture 里带上航拍/地标上下文。
  window.addEventListener('glol:photo-saved', event => {
    const info = (event as CustomEvent<PhotoInfo & {night?: boolean; rain?: boolean; sunrise?: boolean}>).detail ?? {}
    s.photos += 1
    if (info.night) s.photoNight += 1
    if (info.rain) s.photoRain += 1
    if (info.sunrise) s.photoSunrise += 1
    if (info.aerial) s.photoAerial += 1
    if (info.landmark && !s.photoLandmarks.includes(info.landmark)) s.photoLandmarks.push(info.landmark)
    evaluate(true)
    persist(false)
  })

  // 吸烟：点烟计数；连吸窗口由 tick 判定。
  window.addEventListener('glol:smoke-lit', () => {
    s.cigarettes += 1
    smokeTimes.push(Date.now())
    if (smokeTimes.length > 12) smokeTimes = smokeTimes.slice(-12)
    evaluate(true)
    persist(false)
  })

  // 无人机：起飞/撞击/落水/维修。
  window.addEventListener('glol:drone-crash', event => {
    const detail = (event as CustomEvent<{cause?: string; damage?: number}>).detail ?? {}
    if (detail.cause === '落水') s.droneSwims += 1
    if ((detail.damage ?? 0) >= 30 || detail.cause) s.droneCrashesHard += 1
    evaluate(true)
    persist(false)
  })
  window.addEventListener('glol:drone-repair', () => {
    s.droneRepairs += 1
    evaluate(true)
    persist(false)
  })

  // 汽车喇叭。
  window.addEventListener('glol:vehicle-ui:action', event => {
    const detail = (event as CustomEvent<{action?: string; value?: unknown}>).detail ?? {}
    if (detail.action === 'car-horn' && detail.value === true) {
      s.carHorns += 1
      evaluate(true)
      persist(false)
    }
  })

  // 反馈提交成功。
  window.addEventListener('glol:feedback-submitted', () => {
    s.feedbacks += 1
    evaluate(true)
    persist(false)
  })

  // 米粉店出餐：卖出一碗记 1 碗。
  window.addEventListener('glol:noodle-eaten', () => {
    s.noodles += 1
    evaluate(true)
    persist(false)
  })

  // 增量玩法事件：只计次数，表驱动注册，避免为每个事件复制一段监听代码。
  // 第二个参数是事件 detail：同名事件里不该计数的情况在这里挡掉。
  type Detail = {phase?: string; lit?: boolean}
  const counters: Array<[string, (v: AchievementStats, d: Detail) => void]> = [
    ['glol:punch-landed', v => { v.punches += 1 }], // combat:hit 在自己挨打时也会发
    ['fishing:bag-full', v => { if (!bagWasFull) v.bagFull += 1; bagWasFull = true }], // 满着再收鱼还会发
    ['walk:ebike-tipover', (v, d) => { if (d.phase === 'start') v.ebikeTipovers += 1 }], // 一次侧翻有三个阶段
    ['walk:boat-light', (v, d) => { if (d.lit) v.boatLights += 1 }],
    ['glol:bike-located', v => { v.hails += 1 }],
    ['crowd:bump', v => { v.crowdBumps += 1 }],
    ['walk:knockdown-mash', v => { if (!mashed) v.knockdownMas += 1; mashed = true }], // 一次倒地只算一次
    ['glol:mifen-station', v => { v.cookingStages += 1 }],
    ['glol:avatar-saved', v => { v.avatarChanges += 1 }],
    ['glol:drink-served', v => { v.drinksServed += 1 }],
  ]
  for (const [name, bump] of counters) {
    window.addEventListener(name, event => {
      bump(s, (event as CustomEvent<Detail | null>).detail ?? {})
      evaluate(true)
      persist(false)
    })
  }

  window.addEventListener('glol:save-owner-leave', leaveAccount)
  window.addEventListener('glol:save-owner-enter', enterAccount)
  window.addEventListener('pagehide', () => persist(true))
  document.addEventListener('visibilitychange', () => { if (document.hidden) persist(true) })

  // 首次登录 + 存量统计补发：读档后立刻评估一次，并把登录数尽快落盘。
  evaluate(true)
  notify()
  persist(true)
}

/** 测试钩子：直接写统计并立即评估。 */
export function debugAddStats(patch: Partial<AchievementStats>) {
  Object.assign(save.stats, patch)
  evaluate(true)
  notify()
  persist(true)
  return save
}

export function debugResetAchievements() {
  localStorage.removeItem(ACHIEVEMENTS_KEY)
  stageAchievements(emptyAchievements())
  resetSession()
  applySave(emptyAchievements())
  booted = true
  notify()
  persist(true)
  return save
}

export const debugDef = (id: string) => byId.get(id)
