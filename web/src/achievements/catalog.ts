/**
 * 成就目录（IDOK-643）：一套 140 个（原 84 + 增量 44 + 牌局 12）。奖励格式 = +成就点 / 称号或装饰。
 * 标 hidden 的是隐藏成就：未解锁时玩家只看到「？？？」与线索。
 * pending 的成就所属系统/区域还没开放：面板如实标「待开放」，达成逻辑保留。
 * 增量修订：修正「百公里 / 两小时」类 goal 的单位错误，并把任务、商店、装扮、座驾、市井等玩法事件接入统计。
 */
import type {AchievementSave, AchievementStats} from './store'

export type AchievementCategory = 'start' | 'travel' | 'flight' | 'life' | 'wealth' | 'explore' | 'photo' | 'social' | 'quest' | 'style' | 'city' | 'cards' | 'hidden'

export const CATEGORY_LABEL: Record<AchievementCategory, string> = {
  start: '新手与首次',
  travel: '交通出行',
  flight: '飞行挑战',
  life: '钓鱼与生活',
  wealth: '财富经营',
  explore: '探索与地标',
  photo: '拍照摄影',
  social: '社交与反馈',
  quest: '任务与打工',
  style: '装扮与座驾',
  city: '市井百态',
  cards: '桂林牌局',
  hidden: '隐藏趣味',
}
export const CATEGORY_ORDER: AchievementCategory[] = ['start', 'travel', 'flight', 'life', 'wealth', 'explore', 'photo', 'social', 'quest', 'style', 'city', 'cards', 'hidden']

export interface AchievementDef {
  id: string
  name: string
  category: AchievementCategory
  desc: string
  points: number
  /** 达成线（progress 的单位量） */
  goal: number
  /** 进度单位（面板显示用，如 公里 / 碗 / 张） */
  unit?: string
  title?: string
  decor?: string
  /** 装饰 id（可装备的头像框/涂装等） */
  decorId?: string
  hidden?: boolean
  hint?: string
  /** 系统或区域未开放：显示「待开放」，不展示进度 */
  pending?: boolean
  /** 进度（未解锁时展示、达成线判断用） */
  progress: (stats: AchievementStats, save?: AchievementSave) => number
}

const c = (metric: keyof AchievementStats) => (stats: AchievementStats) => Number(stats[metric]) || 0
const setSize = (metric: keyof AchievementStats) => (stats: AchievementStats) => (stats[metric] as string[]).length
const flag = (metric: keyof AchievementStats) => (stats: AchievementStats) => (Number(stats[metric]) > 0 ? 1 : 0)

export const ACHIEVEMENTS: readonly AchievementDef[] = [
  // ── 一、新手与首次（12） ──
  {id: 'first_login', name: '初到桂林', category: 'start', desc: '首次登录游戏', points: 5, title: '初来乍到', goal: 1, progress: c('logins')},
  {id: 'first_money', name: '第一桶金·漓江边', category: 'start', desc: '累计收入 ≥ 1 元', points: 10, title: '漓江新秀', goal: 1, unit: '元', progress: c('earned')},
  {id: 'first_bike', name: '两轮初体验', category: 'start', desc: '首次骑自行车行驶 ≥ 10 米', points: 10, title: '两轮新手', goal: 10, unit: '米', progress: c('bikeM')},
  {id: 'first_car', name: '方向盘初体验', category: 'start', desc: '首次驾驶汽车行驶 ≥ 10 米', points: 10, title: '新司机', goal: 10, unit: '米', progress: c('carM')},
  {id: 'first_fish', name: '姜太公学徒', category: 'start', desc: '首次成功钓到鱼', points: 10, title: '漓江钓客', goal: 1, unit: '条', progress: c('fish')},
  {id: 'first_drone', name: '云端飞手', category: 'start', desc: '首次无人机起飞成功', points: 10, title: '云端飞手', goal: 1, unit: '次', progress: c('droneFlights')},
  {id: 'first_heli', name: '螺旋桨初鸣', category: 'start', desc: '首次直升机起飞成功', points: 20, title: '螺旋桨新手', goal: 1, unit: '次', progress: c('heliFlights')},
  {id: 'first_photo', name: '山水取景人', category: 'start', desc: '首次拍照并保存成功', points: 10, title: '取景人', goal: 1, unit: '张', progress: c('photos')},
  {id: 'first_noodle', name: '米粉开张', category: 'start', desc: '在米粉店首次卖出一碗粉', points: 10, title: '米粉学徒', goal: 1, unit: '碗', progress: c('noodles')},
  {id: 'first_chat', name: '山水有相逢', category: 'start', desc: '联机首次成功发送聊天消息', points: 10, title: '山水相逢', goal: 1, unit: '条', progress: c('chats')},
  {id: 'feedback_first', name: '热心市民', category: 'start', desc: '首次提交有效问题反馈', points: 10, title: '热心市民', goal: 1, unit: '次', progress: c('feedbacks')},
  {id: 'first_smoke', name: '烟雾初尝', category: 'start', desc: '首次使用香烟', points: 5, title: '吞云吐雾', goal: 1, unit: '支', progress: c('cigarettes')},

  // ── 二、交通出行（7） ──
  {id: 'bike_10km', name: '骑行十公里', category: 'travel', desc: '累计骑行 ≥ 10 公里', points: 20, title: '漓江骑手', goal: 10000, unit: '米', progress: c('bikeM')},
  {id: 'bike_100km', name: '百里行者', category: 'travel', desc: '累计骑行 ≥ 100 公里', points: 40, title: '百里行者', goal: 100, unit: '公里', progress: s => c('bikeM')(s) / 1000},
  {id: 'bike_20000li', name: '两万里骑行', category: 'travel', desc: '累计骑行 ≥ 20000 里（约 10000 公里）', points: 100, title: '两万里骑士', decor: '自行车涂装（待开放）', decorId: 'bike-livery', goal: 10000, unit: '公里', progress: s => c('bikeM')(s) / 1000},
  {id: 'car_10km', name: '汽车十公里', category: 'travel', desc: '累计驾驶汽车 ≥ 10 公里', points: 20, title: '城市司机', goal: 10000, unit: '米', progress: c('carM')},
  {id: 'car_100km', name: '汽车百公里', category: 'travel', desc: '累计驾驶汽车 ≥ 100 公里', points: 40, title: '老司机', goal: 100, unit: '公里', progress: s => c('carM')(s) / 1000},
  {id: 'car_night', name: '夜游桂林', category: 'travel', desc: '夜间驾驶汽车 ≥ 5 公里', points: 20, title: '夜游神', goal: 5000, unit: '米', progress: c('carNightM')},
  {id: 'vehicle_all', name: '全能交通员', category: 'travel', desc: '自行车、汽车、直升机、无人机均体验过', points: 30, title: '全能交通员', goal: 4, unit: '种', progress: s => (s.bikeM > 0 ? 1 : 0) + (s.carM > 0 ? 1 : 0) + (s.heliFlights > 0 ? 1 : 0) + (s.droneFlights > 0 ? 1 : 0)},

  // ── 三、飞行挑战（10） ──
  {id: 'drone_10min', name: '无人机十分钟', category: 'flight', desc: '单次无人机飞行 ≥ 10 分钟', points: 20, title: '稳定飞手', goal: 600, unit: '秒', progress: s => c('droneSessionMs')(s) / 1000},
  {id: 'drone_100km', name: '无人机百公里', category: 'flight', desc: '无人机累计飞行 ≥ 100 公里', points: 40, title: '长空无人机', goal: 100, unit: '公里', progress: s => c('droneM')(s) / 1000},
  {id: 'drone_10000m', name: '万米高空', category: 'flight', desc: '任意飞行器最高高度 ≥ 10000 米', points: 50, title: '万米之上', goal: 10000, unit: '米', pending: true, progress: c('droneMaxAlt')},
  {id: 'drone_crash', name: '炸机初体验', category: 'flight', desc: '无人机碰撞导致损伤 ≥ 30% 或损毁', points: 15, title: '炸机选手', goal: 1, hidden: true, hint: '飞得太自信，总会付出代价', progress: c('droneCrashesHard')},
  {id: 'drone_repair', name: '维修师傅', category: 'flight', desc: '累计修复无人机 3 次', points: 20, title: '维修师傅', goal: 3, unit: '次', progress: c('droneRepairs')},
  {id: 'heli_10min', name: '直升机十分钟', category: 'flight', desc: '单次直升机飞行 ≥ 10 分钟', points: 20, title: '螺旋桨熟手', goal: 600, unit: '秒', progress: s => c('heliSessionMs')(s) / 1000},
  {id: 'heli_100km', name: '直升机百公里', category: 'flight', desc: '直升机累计飞行 ≥ 100 公里', points: 40, title: '空中司机', goal: 100, unit: '公里', progress: s => c('heliM')(s) / 1000},
  {id: 'flight_2h', name: '长空两小时', category: 'flight', desc: '累计飞行操控 ≥ 2 小时', points: 50, title: '长空飞手', goal: 2, unit: '小时', progress: s => c('flightMs')(s) / 3600000},
  {id: 'flight_10h', name: '长空十小时', category: 'flight', desc: '累计飞行操控 ≥ 10 小时', points: 80, title: '天空常客', goal: 10, unit: '小时', progress: s => c('flightMs')(s) / 3600000},
  {id: 'flight_night', name: '夜航', category: 'flight', desc: '夜间飞行累计 ≥ 10 分钟', points: 20, title: '夜航员', goal: 600, unit: '秒', progress: s => c('flightNightMs')(s) / 1000},

  // ── 四、钓鱼与生活（11） ──
  {id: 'fish_10', name: '十鱼入门', category: 'life', desc: '累计钓到 10 条鱼', points: 15, title: '钓鱼新手', goal: 10, unit: '条', progress: c('fish')},
  {id: 'fish_100', name: '百鱼宴', category: 'life', desc: '累计钓到 100 条鱼', points: 50, title: '百鱼宴主', decor: '鱼竿皮肤（待开放）', decorId: 'rod-skin', goal: 100, unit: '条', progress: c('fish')},
  {id: 'fish_500', name: '五百鱼王', category: 'life', desc: '累计钓到 500 条鱼', points: 100, title: '鱼王', goal: 500, unit: '条', progress: c('fish')},
  {id: 'fish_all_types', name: '鱼类图鉴', category: 'life', desc: '钓齐当前版本全部 27 种鱼', points: 150, title: '鱼类学家', goal: 27, unit: '种', progress: setSize('fishSpecies')},
  {id: 'fish_big', name: '巨物猎手', category: 'life', desc: '单条鱼重量 ≥ 10 公斤', points: 30, title: '巨物猎手', goal: 10000, unit: '克', progress: c('fishWeightG')},
  {id: 'fish_night', name: '夜钓', category: 'life', desc: '夜间累计钓到 10 条鱼', points: 20, title: '夜钓客', goal: 10, unit: '条', progress: c('fishNight')},
  {id: 'fish_empty', name: '空军司令', category: 'life', desc: '连续 10 次未钓到鱼', points: 10, title: '空军司令', goal: 10, hidden: true, hint: '鱼也有脾气', progress: c('fishEmptyMax')},
  {id: 'noodle_10', name: '出粉十碗', category: 'life', desc: '在米粉店累计卖出 10 碗', points: 20, title: '米粉熟手', goal: 10, unit: '碗', progress: c('noodles')},
  {id: 'noodle_100', name: '米粉仙人', category: 'life', desc: '在米粉店累计卖出 100 碗', points: 60, title: '米粉仙人', goal: 100, unit: '碗', progress: c('noodles')},
  {id: 'food_guilin_all', name: '桂林美食家', category: 'life', desc: '吃齐米粉、油茶、荔浦芋头、马蹄糕、糍粑等 8 种桂林美食', points: 60, title: '桂林美食家', goal: 8, unit: '种', pending: true, progress: setSize('foods')},
  {id: 'smoke_faint', name: '烟霞上头', category: 'life', desc: '吸烟后体力过低或短时间连续吸烟导致晕倒', points: 15, title: '烟霞上头', goal: 1, hidden: true, hint: '有些事，烟知道', progress: c('smokeFaint')},

  // ── 五、财富经营（9） ──
  {id: 'earn_100', name: '百元小试', category: 'wealth', desc: '累计收入 ≥ 100 元', points: 10, title: '小有进账', goal: 100, unit: '元', progress: c('earned')},
  {id: 'earn_1k', name: '千元小富', category: 'wealth', desc: '累计收入 ≥ 1000 元', points: 15, title: '千元小富', goal: 1000, unit: '元', progress: c('earned')},
  {id: 'earn_10k', name: '万元户', category: 'wealth', desc: '累计收入 ≥ 10000 元', points: 20, title: '万元户', goal: 10000, unit: '元', progress: c('earned')},
  {id: 'earn_100k', name: '十万元户', category: 'wealth', desc: '累计收入 ≥ 100000 元', points: 30, title: '十万元户', goal: 100000, unit: '元', progress: c('earned')},
  {id: 'earn_1m', name: '百万富翁', category: 'wealth', desc: '累计收入 ≥ 1,000,000 元', points: 80, title: '百万富翁', goal: 1000000, unit: '元', progress: c('earned')},
  {id: 'earn_10m', name: '千万身家', category: 'wealth', desc: '累计收入 ≥ 10,000,000 元', points: 120, title: '千万身家', goal: 10000000, unit: '元', progress: c('earned')},
  {id: 'earn_100m', name: '亿元户', category: 'wealth', desc: '累计收入 ≥ 100,000,000 元', points: 200, title: '亿元户', decor: '金色头像框', decorId: 'frame-gold', goal: 100000000, unit: '元', progress: c('earned')},
  {id: 'spend_10k', name: '消费达人', category: 'wealth', desc: '累计消费 ≥ 10000 元', points: 20, title: '消费达人', goal: 10000, unit: '元', progress: c('spent')},
  {id: 'trade_100', name: '交易能手', category: 'wealth', desc: '累计完成 100 次交易', points: 30, title: '交易能手', goal: 100, unit: '次', progress: c('trades')},

  // ── 六、探索与桂林地标（14） ──
  {id: 'explore_10', name: '初探桂林', category: 'explore', desc: '发现 10 个地图区域', points: 20, title: '初探桂林', goal: 10, unit: '个', progress: setSize('regions')},
  {id: 'explore_all', name: '桂林通', category: 'explore', desc: '探索当前版本全部 17 个地图区域', points: 200, title: '桂林通', decor: '地图头像框', decorId: 'frame-atlas', goal: 17, unit: '个', progress: setSize('regions')},
  {id: 'landmark_elephant', name: '象鼻山打卡', category: 'explore', desc: '到达象鼻山区域', points: 15, title: '象鼻山游客', goal: 1, progress: s => s.landmarks.includes('elephant') ? 1 : 0},
  {id: 'landmark_qixing', name: '七星岩探洞', category: 'explore', desc: '进入七星岩', points: 15, title: '探洞者', goal: 1, progress: s => s.landmarks.includes('qixing') ? 1 : 0},
  {id: 'landmark_ludi', name: '芦笛岩', category: 'explore', desc: '到达芦笛岩', points: 15, title: '芦笛听众', goal: 1, progress: s => s.landmarks.includes('ludi') ? 1 : 0},
  {id: 'landmark_liangjiang', name: '两江四湖夜游', category: 'explore', desc: '夜间到达两江四湖区域', points: 20, title: '两江夜游', goal: 1, progress: s => s.landmarks.includes('liangjiang') ? 1 : 0},
  {id: 'landmark_yangshuo', name: '阳朔西街', category: 'explore', desc: '到达阳朔西街', points: 15, title: '西街常客', goal: 1, pending: true, progress: s => s.landmarks.includes('yangshuo') ? 1 : 0},
  {id: 'landmark_yulong', name: '遇龙河', category: 'explore', desc: '到达遇龙河', points: 15, title: '遇龙河客', goal: 1, pending: true, progress: s => s.landmarks.includes('yulong') ? 1 : 0},
  {id: 'landmark_longji', name: '龙脊梯田', category: 'explore', desc: '到达龙脊梯田', points: 25, title: '梯田守望者', goal: 1, pending: true, progress: s => s.landmarks.includes('longji') ? 1 : 0},
  {id: 'landmark_jingwang', name: '靖江王府', category: 'explore', desc: '到达靖江王府', points: 15, title: '王府访客', goal: 1, progress: s => s.landmarks.includes('jingwang') ? 1 : 0},
  {id: 'landmark_maoer', name: '猫儿山登顶', category: 'explore', desc: '到达猫儿山最高点', points: 50, title: '华南之巅', goal: 1, pending: true, progress: s => s.landmarks.includes('maoer') ? 1 : 0},
  {id: 'landmark_lingqu', name: '灵渠', category: 'explore', desc: '到达灵渠', points: 20, title: '灵渠行者', goal: 1, pending: true, progress: s => s.landmarks.includes('lingqu') ? 1 : 0},
  {id: 'landmark_riyue', name: '日月双塔', category: 'explore', desc: '到达日月双塔', points: 15, title: '双塔打卡', goal: 1, progress: s => s.landmarks.includes('riyue') ? 1 : 0},
  {id: 'explore_night', name: '夜游全城', category: 'explore', desc: '夜间累计探索 5 个区域', points: 20, title: '夜游全城', goal: 5, unit: '个', progress: setSize('nightRegions')},

  // ── 七、拍照摄影（7） ──
  {id: 'photo_10', name: '十张照片', category: 'photo', desc: '累计拍照并保存 10 张', points: 15, title: '快门新手', goal: 10, unit: '张', progress: c('photos')},
  {id: 'photo_100', name: '百张照片', category: 'photo', desc: '累计拍照并保存 100 张', points: 50, title: '快门狂魔', goal: 100, unit: '张', progress: c('photos')},
  {id: 'photo_night', name: '夜景摄影', category: 'photo', desc: '夜间拍照并保存 10 张', points: 20, title: '夜景摄影师', goal: 10, unit: '张', progress: c('photoNight')},
  {id: 'photo_rain', name: '雨景摄影', category: 'photo', desc: '雨天拍照并保存 5 张', points: 15, title: '雨景摄影师', goal: 5, unit: '张', progress: c('photoRain')},
  {id: 'photo_sunrise', name: '追光者', category: 'photo', desc: '拍到日出或日落', points: 25, title: '追光者', goal: 1, unit: '张', progress: c('photoSunrise')},
  {id: 'photo_aerial', name: '航拍大师', category: 'photo', desc: '在无人机或直升机上拍照 10 张', points: 30, title: '航拍大师', goal: 10, unit: '张', progress: c('photoAerial')},
  {id: 'photo_landmark_all', name: '地标摄影集', category: 'photo', desc: '拍齐 10 个桂林地标', points: 80, title: '桂林摄影家', goal: 10, unit: '个', progress: setSize('photoLandmarks')},

  // ── 八、社交与反馈（7） ──
  {id: 'chat_100', name: '话痨', category: 'social', desc: '联机累计发送 100 条聊天消息', points: 30, title: '话痨', goal: 100, unit: '条', progress: c('chats')},
  {id: 'chat_friend', name: '好友初加', category: 'social', desc: '首次添加好友', points: 10, title: '山水之友', goal: 1, unit: '位', pending: true, progress: c('friends')},
  {id: 'multiplayer_1h', name: '联机1小时', category: 'social', desc: '累计联机 ≥ 1 小时', points: 20, title: '联机新人', goal: 1, unit: '小时', progress: s => c('onlineMs')(s) / 3600000},
  {id: 'multiplayer_10h', name: '联机10小时', category: 'social', desc: '累计联机 ≥ 10 小时', points: 60, title: '联机常客', goal: 10, unit: '小时', progress: s => c('onlineMs')(s) / 3600000},
  {id: 'feedback_5', name: '产品顾问', category: 'social', desc: '提交 5 次有效问题反馈', points: 30, title: '产品顾问', goal: 5, unit: '次', progress: c('feedbacks')},
  {id: 'feedback_accept', name: '荣誉策划', category: 'social', desc: '反馈被官方采纳', points: 80, title: '荣誉策划', goal: 1, unit: '次', pending: true, progress: c('feedbackAccepted')},
  {id: 'chat_emoji', name: '表情达人', category: 'social', desc: '联机累计发送 50 个表情', points: 15, title: '表情达人', goal: 50, unit: '个', progress: c('chatEmojis')},

  // ── 九、隐藏趣味（7） ──
  {id: 'bike_fall', name: '越摔越勇', category: 'hidden', desc: '骑行碰撞摔倒累计 10 次', points: 10, title: '越摔越勇', goal: 10, hidden: true, hint: '桂林的路也会教做人', progress: c('bikeFalls')},
  {id: 'car_horn', name: '喇叭手', category: 'hidden', desc: '累计按汽车喇叭 100 次', points: 10, title: '喇叭手', goal: 100, unit: '次', hidden: true, hint: '有些声音比风景更响', progress: c('carHorns')},
  {id: 'night_owl', name: '夜猫子', category: 'hidden', desc: '游戏内凌晨 2—4 点在线', points: 15, title: '夜猫子', goal: 1, hidden: true, hint: '桂林的夜比白天长', progress: c('nightOwl')},
  {id: 'lost', name: '路痴', category: 'hidden', desc: '同一区域绕路超过 10 分钟', points: 10, title: '路痴', goal: 600, unit: '秒', hidden: true, hint: '迷路也是一种探索', progress: s => c('lostMs')(s) / 1000},
  {id: 'rich_poor', name: '月光族', category: 'hidden', desc: '当前余额 < 10 且累计收入 > 10000', points: 15, title: '月光族', goal: 1, hidden: true, hint: '赚得多，不一定留得住', progress: c('richPoor')},
  {id: 'drone_swim', name: '无人机潜水', category: 'hidden', desc: '无人机落水', points: 10, title: '潜水无人机', goal: 1, hidden: true, hint: '它想看看漓江底下', progress: c('droneSwims')},
  {id: 'heli_tree', name: '树梢惊魂', category: 'hidden', desc: '直升机擦树但未坠毁', points: 15, title: '树梢惊魂', goal: 1, hidden: true, hint: '差一点就成为树的一部分', pending: true, progress: () => 0},

  // ── 增量一：原九类补低门槛引导档（15） ──
  {id: 'first_mission_start', name: '接活儿了', category: 'start', desc: '首次接取任务', points: 10, title: '跑腿新人', goal: 1, unit: '次', progress: c('missionsStarted')},
  {id: 'first_drink', name: '第一杯奶茶', category: 'start', desc: '首次购买奶茶饮品', points: 10, title: '奶茶新客', goal: 1, unit: '杯', progress: c('drinkBuys')},
  {id: 'bike_1km', name: '骑行一公里', category: 'travel', desc: '累计骑行 ≥ 1 公里', points: 5, title: '两轮起步', goal: 1000, unit: '米', progress: c('bikeM')},
  {id: 'car_1km', name: '驾驶一公里', category: 'travel', desc: '累计驾驶汽车 ≥ 1 公里', points: 5, title: '上路了', goal: 1000, unit: '米', progress: c('carM')},
  {id: 'drone_1min', name: '无人机一分钟', category: 'flight', desc: '单次无人机飞行 ≥ 1 分钟', points: 10, title: '起飞了', goal: 60, unit: '秒', progress: s => c('droneSessionMs')(s) / 1000},
  {id: 'heli_1min', name: '直升机一分钟', category: 'flight', desc: '单次直升机飞行 ≥ 1 分钟', points: 10, title: '离地了', goal: 60, unit: '秒', progress: s => c('heliSessionMs')(s) / 1000},
  {id: 'fish_3', name: '三条鱼', category: 'life', desc: '累计钓到 3 条鱼', points: 5, title: '开竿', goal: 3, unit: '条', progress: c('fish')},
  {id: 'noodle_3', name: '出粉三碗', category: 'life', desc: '在米粉店累计卖出 3 碗', points: 5, title: '米粉客', goal: 3, unit: '碗', progress: c('noodles')},
  {id: 'earn_10', name: '十元小账', category: 'wealth', desc: '累计收入 ≥ 10 元', points: 5, title: '有进账', goal: 10, unit: '元', progress: c('earned')},
  {id: 'spend_100', name: '百元消费', category: 'wealth', desc: '累计消费 ≥ 100 元', points: 5, title: '会花钱', goal: 100, unit: '元', progress: c('spent')},
  {id: 'explore_3', name: '走马观花', category: 'explore', desc: '发现 3 个地图区域', points: 10, title: '走马观花', goal: 3, unit: '个', progress: setSize('regions')},
  {id: 'landmark_all_city', name: '城中六景', category: 'explore', desc: '到齐当前开放的 6 个桂林地标', points: 40, title: '城中六景', goal: 6, unit: '个', progress: setSize('landmarks')},
  {id: 'photo_3', name: '三张留影', category: 'photo', desc: '累计拍照并保存 3 张', points: 5, title: '留影人', goal: 3, unit: '张', progress: c('photos')},
  {id: 'chat_10', name: '十句寒暄', category: 'social', desc: '联机累计发送 10 条聊天消息', points: 10, title: '爱搭话', goal: 10, unit: '条', progress: c('chats')},
  {id: 'down_mash', name: '倒地也要起来', category: 'hidden', desc: '5 次倒地后挣扎起身', points: 10, title: '不服输', goal: 5, unit: '次', hidden: true, hint: '倒下也要爬起来', progress: c('knockdownMas')},

  // ── 增量二、十、任务与打工（10） ──
  {id: 'mission_first', name: '首单达成', category: 'quest', desc: '首次完成任务', points: 10, title: '跑腿熟手', goal: 1, unit: '次', progress: c('missionsDone')},
  {id: 'mission_10', name: '任务熟手', category: 'quest', desc: '累计完成 10 次任务', points: 25, title: '任务熟手', goal: 10, unit: '次', progress: c('missionsDone')},
  {id: 'mission_50', name: '桂林万事通', category: 'quest', desc: '累计完成 50 次任务', points: 60, title: '桂林万事通', goal: 50, unit: '次', progress: c('missionsDone')},
  {id: 'mission_first_clear', name: '头一份彩头', category: 'quest', desc: '首次拿到任务首通奖励', points: 15, title: '首通玩家', goal: 1, unit: '次', progress: c('missionFirstClear')},
  {id: 'mission_fail', name: '出师不利', category: 'quest', desc: '首次任务失败', points: 10, title: '出师不利', goal: 1, unit: '次', hidden: true, hint: '不是每一次都顺风顺水', progress: c('missionsFailed')},
  {id: 'mission_abandon', name: '说走就走', category: 'quest', desc: '累计放弃任务 3 次', points: 10, title: '随性跑腿', goal: 3, unit: '次', hidden: true, hint: '有些活儿，接了才知道', progress: c('missionsAbandoned')},
  {id: 'mission_reward_10k', name: '跑腿致富', category: 'quest', desc: '任务累计奖励 ≥ 10000 元', points: 30, title: '跑腿致富', goal: 10000, unit: '元', progress: c('missionReward')},
  {id: 'drink_serve_10', name: '奶茶学徒', category: 'quest', desc: '蜜雪冰城累计出杯 10 杯', points: 15, title: '奶茶学徒', goal: 10, unit: '杯', progress: c('drinksServed')},
  {id: 'drink_serve_100', name: '雪王搭档', category: 'quest', desc: '蜜雪冰城累计出杯 100 杯', points: 50, title: '雪王搭档', decor: '雪王头像框', decorId: 'frame-snow', goal: 100, unit: '杯', progress: c('drinksServed')},
  {id: 'mifen_cook_20', name: '灶台熟手', category: 'quest', desc: '米粉店完成 20 次烹饪工序', points: 20, title: '灶台熟手', goal: 20, unit: '次', progress: c('cookingStages')},

  // ── 增量三、十一、装扮与座驾（9） ──
  {id: 'first_buy', name: '开张顾客', category: 'style', desc: '首次在商店购买商品', points: 10, title: '开张顾客', goal: 1, unit: '件', progress: c('purchases')},
  {id: 'buy_20', name: '购物达人', category: 'style', desc: '累计购买 20 件商品', points: 30, title: '购物达人', goal: 20, unit: '件', progress: c('purchases')},
  {id: 'outfit_first', name: '新衣裳', category: 'style', desc: '首次换装', points: 10, title: '新衣裳', goal: 1, unit: '次', progress: c('outfits')},
  {id: 'outfit_20', name: '衣橱常客', category: 'style', desc: '累计换装 20 次', points: 25, title: '衣橱常客', goal: 20, unit: '次', progress: c('outfits')},
  {id: 'avatar_change', name: '改头换面', category: 'style', desc: '累计更换头像 3 次', points: 10, title: '改头换面', goal: 3, unit: '次', progress: c('avatarChanges')},
  {id: 'garage_summon', name: '一键召唤', category: 'style', desc: '车库召唤车辆 10 次', points: 20, title: '召唤师', goal: 10, unit: '次', progress: c('garageSummons')},
  {id: 'garage_mod', name: '改装玩家', category: 'style', desc: '改装车辆 5 次', points: 20, title: '改装玩家', goal: 5, unit: '次', progress: c('garageMods')},
  {id: 'garage_service', name: '爱车保养', category: 'style', desc: '保养车辆 5 次', points: 15, title: '爱车人士', goal: 5, unit: '次', progress: c('garageServices')},
  {id: 'testride', name: '试驾员', category: 'style', desc: '累计试驾 3 次', points: 15, title: '试驾员', goal: 3, unit: '次', progress: c('testRides')},

  // ── 增量四、十二、市井百态（10） ──
  {id: 'fine_first', name: '第一张罚单', category: 'city', desc: '首次被开罚单', points: 10, title: '有故事的司机', goal: 1, unit: '张', hidden: true, hint: '桂林的交警也很认真', progress: c('fines')},
  {id: 'fine_10', name: '罚单常客', category: 'city', desc: '累计被开 10 张罚单', points: 25, title: '罚单常客', goal: 10, unit: '张', progress: c('fines')},
  {id: 'fine_amount', name: '千金一罚', category: 'city', desc: '累计罚款 ≥ 1000 元', points: 20, title: '千金一罚', goal: 1000, unit: '元', progress: c('finesAmount')},
  {id: 'crash_10', name: '磕磕碰碰', category: 'city', desc: '累计撞车 10 次', points: 15, title: '保险杠诗人', goal: 10, unit: '次', hidden: true, hint: '路上的故事都写在保险杠上', progress: c('crashes')},
  {id: 'punch_50', name: '街头拳手', category: 'city', desc: '出拳命中 50 次', points: 20, title: '街头拳手', goal: 50, unit: '次', progress: c('punches')},
  {id: 'ebike_tipover', name: '两轮也有脾气', category: 'city', desc: '电动车侧翻 3 次', points: 10, title: '扶车高手', goal: 3, unit: '次', hidden: true, hint: '两轮也有脾气', progress: c('ebikeTipovers')},
  {id: 'boat_light', name: '夜航灯', category: 'city', desc: '点亮船灯 5 次', points: 10, title: '夜航灯', goal: 5, unit: '次', progress: c('boatLights')},
  {id: 'hail_10', name: '招车达人', category: 'city', desc: '查看电动车位置 10 次', points: 15, title: '招车达人', goal: 10, unit: '次', progress: c('hails')},
  {id: 'crowd_bump', name: '人潮擦肩', category: 'city', desc: '撞到行人 20 次', points: 10, title: '人潮中人', goal: 20, unit: '次', hidden: true, hint: '热闹的街，难免擦肩', progress: c('crowdBumps')},
  {id: 'bag_full', name: '鱼篓爆满', category: 'city', desc: '鱼篓装满 3 次', points: 15, title: '满载而归', goal: 3, unit: '次', progress: c('bagFull')},

  // ── 十三、桂林牌局（12，IDOK-710）：胜场来自牌局存档，联机转发上线前联机那条先标待开放 ──
  {id: 'card_first', name: '上桌', category: 'cards', desc: '打完第一局牌', points: 5, title: '牌桌新人', goal: 1, unit: '局', progress: c('cardPlays')},
  {id: 'card_win', name: '开张', category: 'cards', desc: '赢下第一局牌', points: 5, title: '开张大吉', goal: 1, unit: '胜', progress: c('cardWins')},
  {id: 'card_zipai', name: '字牌能手', category: 'cards', desc: '桂林字牌累计 10 胜', points: 15, title: '字牌能手', goal: 10, unit: '胜', progress: c('cardZipaiWins')},
  {id: 'card_mahjong', name: '麻将能手', category: 'cards', desc: '桂柳麻将累计 10 胜', points: 15, title: '麻将能手', goal: 10, unit: '胜', progress: c('cardMahjongWins')},
  {id: 'card_doudizhu', name: '地主克星', category: 'cards', desc: '斗地主累计 10 胜', points: 15, title: '地主克星', goal: 10, unit: '胜', progress: c('cardDoudizhuWins')},
  {id: 'card_all', name: '三桌通吃', category: 'cards', desc: '三款牌各赢一局', points: 20, title: '三桌通吃', goal: 3, unit: '款',
    progress: s => [s.cardZipaiWins, s.cardMahjongWins, s.cardDoudizhuWins].filter(v => v > 0).length},
  {id: 'card_plays_100', name: '老牌友', category: 'cards', desc: '累计打满 100 局牌', points: 30, title: '老牌友', goal: 100, unit: '局', progress: c('cardPlays')},
  {id: 'card_wins_50', name: '牌桌常胜', category: 'cards', desc: '累计 50 胜', points: 30, title: '牌桌常胜', goal: 50, unit: '胜', progress: c('cardWins')},
  {id: 'card_wins_200', name: '桂林牌王', category: 'cards', desc: '累计 200 胜', points: 60, title: '桂林牌王', goal: 200, unit: '胜', progress: c('cardWins')},
  {id: 'card_streak', name: '手气正旺', category: 'cards', desc: '一次登录内连赢 5 局', points: 30, title: '手气正旺', goal: 5, unit: '连胜', progress: c('cardStreakMax')},
  {id: 'card_room', name: '以牌会友', category: 'cards', desc: '联机牌桌赢一局', points: 20, title: '以牌会友', goal: 1, unit: '胜', pending: true, progress: c('cardRoomWins')},
  {id: 'card_broke', name: '输得精光', category: 'cards', desc: '打牌把钱包输到 0', points: 10, title: '两袖清风', goal: 1, hidden: true, hint: '见好就收，不然裤兜比脸干净', progress: flag('cardBroke')},
]

export const ACHIEVEMENT_COUNT = ACHIEVEMENTS.length
export const ACHIEVEMENT_POINTS_TOTAL = ACHIEVEMENTS.reduce((sum, def) => sum + def.points, 0)
export const byId = new Map(ACHIEVEMENTS.map(def => [def.id, def]))

/** 称号/装饰取自目录；装备时存的是成就 id，显示用称号文本。 */
export const titleOf = (id: string | null | undefined): string | null => (id ? byId.get(id)?.title ?? null : null)
export const decorOf = (id: string | null | undefined): string | null => (id ? ACHIEVEMENTS.find(def => def.decorId === id)?.decor ?? null : null)

// ── 探索区域（十景 + 七个城区 = 17 个「地图区域」） ──
export interface ExploreRegion {id: string; name: string; x: number; z: number; r: number}
export const EXPLORE_REGIONS: ExploreRegion[] = [
  {id: 'spot-elephant', name: '象鼻山', x: -685, z: 1182, r: 80},
  {id: 'spot-pagodas', name: '日月双塔', x: -905, z: 520, r: 80},
  {id: 'spot-bridge', name: '解放桥', x: -185, z: 35, r: 80},
  {id: 'spot-xiaoyao', name: '逍遥楼', x: -235, z: -120, r: 80},
  {id: 'spot-fubo', name: '伏波山', x: -30, z: -620, r: 90},
  {id: 'spot-diecai', name: '叠彩山', x: -200, z: -1395, r: 90},
  {id: 'spot-duxiu', name: '独秀峰·王城', x: -525, z: -595, r: 90},
  {id: 'spot-southgate', name: '古南门', x: -1425, z: 175, r: 80},
  {id: 'spot-lanes', name: '东西巷', x: -478, z: -182, r: 80},
  {id: 'spot-crossing', name: '十字街', x: -881, z: -165, r: 90},
  {id: 'city-core', name: '老城核心', x: -800, z: 0, r: 1200},
  {id: 'city-lingui', name: '临桂片区', x: -14874, z: 5060, r: 3000},
  {id: 'city-west', name: '城西片区', x: -3853, z: 222, r: 1300},
  {id: 'city-north', name: '城北片区', x: -421, z: -3880, r: 2200},
  {id: 'city-south', name: '城南片区', x: -416, z: 3660, r: 2800},
  {id: 'city-east', name: '城东片区', x: 1658, z: -133, r: 900},
  {id: 'city-expand', name: '东拓片区', x: 7619, z: -1250, r: 2400},
]

// ── 地标（7 个在城内；阳朔/遇龙河/龙脊/猫儿山/灵渠待开放） ──
export interface ExploreLandmark {id: string; name: string; x: number; z: number; r: number; night?: boolean; pending?: boolean}
export const EXPLORE_LANDMARKS: ExploreLandmark[] = [
  {id: 'elephant', name: '象鼻山', x: -685, z: 1182, r: 90},
  {id: 'qixing', name: '七星岩·花桥', x: 849, z: 608, r: 160},
  {id: 'ludi', name: '芦笛岩', x: -3316, z: -3523, r: 160},
  {id: 'liangjiang', name: '两江四湖', x: -905, z: 520, r: 120, night: true},
  {id: 'jingwang', name: '靖江王府', x: -525, z: -595, r: 120},
  {id: 'riyue', name: '日月双塔', x: -905, z: 520, r: 90},
  {id: 'yangshuo', name: '阳朔西街', x: 0, z: 0, r: 0, pending: true},
  {id: 'yulong', name: '遇龙河', x: 0, z: 0, r: 0, pending: true},
  {id: 'longji', name: '龙脊梯田', x: 0, z: 0, r: 0, pending: true},
  {id: 'maoer', name: '猫儿山', x: 0, z: 0, r: 0, pending: true},
  {id: 'lingqu', name: '灵渠', x: 0, z: 0, r: 0, pending: true},
]

export const NIGHT_START = 19 // 19:00 – 06:00 都算夜间
export const NIGHT_END = 6
export const isNight = (hour: number): boolean => hour >= NIGHT_START || hour < NIGHT_END
export const isSunriseSet = (hour: number): boolean => (hour >= 5 && hour <= 7.5) || (hour >= 17.5 && hour <= 19.5)
