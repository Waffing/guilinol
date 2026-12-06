import {
  DEFAULT_OWNED_OUTFIT_ITEM_IDS,
  DEFAULT_OWNED_OUTFIT_PRESET_IDS,
  looks,
  lookNames,
  lookPalette,
  starterOutfit,
} from '../../../lib/avatar'
/**
 * Single Source of Truth (SSOT) catalog for Guilin Online commerce (IDOK-121 / IDOK-122 / IDOK-123 / IDOK-124).
 *
 * Hard constraints:
 *  - 100% original Guilin local brands/names; ZERO real-world trademarks or rideshare brand colors.
 *  - Pricing locked by IDOK-121 final ruling:
 *      - New player starting funds: ¥200
 *      - Outfits: free outfit_default + 6 streetwear sets (T1 ¥480 / T2 ¥960 / T3 ¥1,680) + slot items
 *      - Personal e-bikes: lijiang_light ¥1,800 (<=50 km/h) / city_range ¥3,600 (<=60 km/h) / xiangshan_gt ¥6,800 (<=70 km/h)
 *      - Service: slow_charge ¥0 (to 80%) / fast_charge ¥20 (to 100%) / full_repair ¥80 (durability to 100%) / full_service dynamic
 *  - Dependency-free so web/src/game/*, web/src/walk/*, web/src/ui/*, and Node unit tests can import directly.
 */

import {
  EBIKE_COMPLIANT_CAP_KMH,
  EBIKE_DEFAULT_GEAR,
  EBIKE_UPGRADE_MAX_KMH,
  type EbikeGearProfile,
  type ResolvedEbikeProfile,
} from '../walk/tuning'

export type OutfitSlot = 'top' | 'bottom' | 'shoes' | 'hat' | 'bag'
export type EquippedOutfit = Record<OutfitSlot, string>
export type PersonalEbikeModelId = 'lijiang_light' | 'city_range' | 'xiangshan_gt'

export interface PersistedEbikeUpgrades {
  motorLevel: 0 | 1 | 2 | 3
  controllerLevel: 0 | 1 | 2 | 3
  batteryLevel: 0 | 1 | 2 | 3
}

export interface PersistedEbikeVisual {
  preset: 'stock' | 'ghostfire' | 'neon'
  paintColor?: number
  underglow: boolean
  underglowColor: number
  angelEye: boolean
  angelEyeColor: number
  goldShock: boolean
  tailWing: boolean
  exhaust: boolean
  windshield?: 'none' | 'clear' | 'tinted'
  topbox?: 'none' | 'commuter' | 'delivery'
  headlightTier?: 0 | 1 | 2
}

/** Shop style buckets (试衣台风格筛选). Items may declare one; otherwise the shop infers it from the id family / craft. */
export type OutfitStyleTag = 'street' | 'casual' | 'retro' | 'tech' | 'guochao' | 'commute' | 'sport'

export interface OutfitItemDef {
  readonly id: string
  readonly slot: OutfitSlot
  readonly name: string
  readonly tier: 0 | 1 | 2 | 3
  readonly price: number
  readonly colorHex: string
  readonly accentHex?: string
  readonly description: string
  readonly defaultOwned?: boolean
  readonly style?: OutfitStyleTag
  /** Marks NPC-exclusive uniform pieces that must never appear in shops, player default wardrobe, or save migration. */
  readonly npcOnly?: boolean
}

export interface OutfitPresetDef {
  readonly id: string
  readonly name: string
  readonly tier: 0 | 1 | 2 | 3
  readonly price: number
  readonly summary: string
  readonly tag: string
  readonly items: Readonly<EquippedOutfit>
  readonly defaultOwned?: boolean
}

export interface PersonalEbikeModelDef {
  readonly modelId: PersonalEbikeModelId
  readonly name: string
  readonly tierLabel: string
  readonly badge: string
  readonly price: number
  readonly summary: string
  readonly deliverySoupBonus?: number // e.g., 0.25 = -25% spill rate with delivery box
  readonly stockGearKmh: readonly [number, number, number, number] // [D1, D2, D3, S]
  readonly hardCapKmh: number
  readonly capacityScale: number
  readonly drainMul: number
  readonly accelScale: number
  readonly maxUpgrades: Readonly<PersistedEbikeUpgrades>
  readonly allowedVisuals: readonly string[]
  readonly defaultVisual: Readonly<PersistedEbikeVisual>
}

export interface EbikeUpgradeCatalogEntry {
  readonly id: string // e.g. "motor:1"
  readonly kind: 'motor' | 'controller' | 'battery'
  readonly level: 1 | 2 | 3
  readonly name: string
  readonly price: number
  readonly summary: string
}

export interface EbikeVisualCatalogEntry {
  readonly id: string // e.g. "visual:neon" or "paint:jade_slate"
  readonly category: 'paint' | 'kit' | 'accessory'
  readonly name: string
  readonly price: number
  readonly summary: string
  readonly slotKey: string
  readonly patch: Partial<PersistedEbikeVisual>
}

export interface EbikeServiceCatalogEntry {
  readonly id: 'slow_charge' | 'fast_charge' | 'full_repair' | 'full_service'
  readonly name: string
  readonly fixedPrice?: number
  readonly summary: string
}

/** Starting funds for new players (IDOK-121 / IDOK-123 / IDOK-128). */
export const DEFAULT_START_MONEY = 200
export const MAX_SAFE_MONEY = 99_999_999

/** Original Guilin slate/tile/ivory/terracotta shared bike palette (replaces real-world mint). */
export const SHARED_BIKE_ORIGINAL_PALETTE = {
  body: 0x5e7680,
  trim: 0xe8e4da,
  accent: 0xb5563d,
} as const

/**
 * IDOK-674 R1: starter pieces keep their IDs and the creator palette; only pieces that rendered as a near-black
 * silhouette are lifted here (swatch and render read the same value, so the shop and the figure agree).
 */
const STARTER_TONE: Readonly<Record<string, string>> = {
  bottom_starter_denim: '#28305a', // 深靛 raw indigo instead of #26282c graphite
}

export const OUTFIT_ITEMS: readonly OutfitItemDef[] = [
  ...looks.slice(1).flatMap((look,i) => (['top','bottom','shoes'] as const).map((slot,j) => ({
    id:slot+'_starter_'+look, slot, name:lookNames[i+1]+['上装','下装','鞋'][j], tier:0 as const, price:0,
    colorHex:STARTER_TONE[slot+'_starter_'+look] ?? lookPalette[i+1][j], accentHex:lookPalette[i+1][3], description:'初始穿搭', defaultOwned:true,
  }))),
  // Default starter pieces (free)
  {id: 'top_default_tee', slot: 'top', name: '米白基础长袖', tier: 0, price: 0, colorHex: '#e9e7e1', description: '干净的米白长袖，什么都好搭', defaultOwned: true},
  {id: 'bottom_default_pants', slot: 'bottom', name: '黑色直筒裤', tier: 0, price: 0, colorHex: '#303236', description: '石墨黑斜纹直筒裤，斜插袋与门襟明线', defaultOwned: true},
  {id: 'shoes_default_sneaker', slot: 'shoes', name: '小白鞋', tier: 0, price: 0, colorHex: '#f2f1ed', description: '百搭白色低帮鞋', defaultOwned: true},
  {id: 'hat_none', slot: 'hat', name: '不戴头饰', tier: 0, price: 0, colorHex: '#2b3036', description: '自然短发造型', defaultOwned: true},
  {id: 'bag_none', slot: 'bag', name: '不背包', tier: 0, price: 0, colorHex: '#2c2e32', description: '空手轻装出行', defaultOwned: true},

  // IDOK-674 R3 free daily wardrobe: 8 tops + 8 bottoms, worn straight away (with the starters: 20 x 20 free mixes).
  {id: 'top_daily_varsity', slot: 'top', name: '青梧复古棒球夹克', tier: 0, price: 0, colorHex: '#2f4a3f', accentHex: '#e8dfc8', description: '墨绿抓绒身片拼奶白袖，罗纹立领与袖口双条纹、金属按扣门襟，左胸桂花毛绒贴布', defaultOwned: true, style: 'retro'},
  {id: 'top_daily_breton', slot: 'top', name: '漓江海魂条纹衫', tier: 0, price: 0, colorHex: '#efe6d2', accentHex: '#2c3a5c', description: '本白底藏青横条纹长袖，宽船领与纯色肩部，经典航海海魂风', defaultOwned: true, style: 'casual'},
  {id: 'top_daily_layered', slot: 'top', name: '学院叠穿针织衫', tier: 0, price: 0, colorHex: '#6e3238', accentHex: '#f1eee6', description: '酒红细罗纹圆领毛衣，领口露白衬衫尖领，下摆与袖口叠出衬衫边', defaultOwned: true, style: 'retro'},
  {id: 'top_daily_droptee', slot: 'top', name: '象山落肩潮T', tier: 0, price: 0, colorHex: '#3f4448', accentHex: '#d9a85b', description: '炭灰重磅落肩短袖，胸前漓江落日山水圆标大印花，宽松街头廓形', defaultOwned: true, style: 'street'},
  {id: 'top_daily_halfzip', slot: 'top', name: '云岭半拉链抓绒衫', tier: 0, price: 0, colorHex: '#6f7d6a', accentHex: '#3c4741', description: '苔绿摇粒抓绒半拉链立领衫，深墨插肩拼色、左胸防水拉链袋与包边袖口', defaultOwned: true, style: 'tech'},
  {id: 'top_daily_utility', slot: 'top', name: '城南工装多袋衬衫夹克', tier: 0, price: 0, colorHex: '#9c7d55', accentHex: '#3a3128', description: '赭石帆布衬衫夹克，四只带盖立体工装袋、黄铜按扣与撞色明线', defaultOwned: true, style: 'street'},
  {id: 'top_daily_neochinese', slot: 'top', name: '竹青新中式斜襟衫', tier: 0, price: 0, colorHex: '#87a294', accentHex: '#2f4740', description: '竹青亚麻立领斜襟衫，黛色滚边沿襟斜走、三枚布结扣，轻盈新中式', defaultOwned: true, style: 'guochao'},
  {id: 'top_daily_knitpolo', slot: 'top', name: '藕粉针织 Polo 衫', tier: 0, price: 0, colorHex: '#c79d94', accentHex: '#f3ede2', description: '藕粉珠地网眼针织 Polo，米白滚条翻领与袖口、三粒扣短门襟', defaultOwned: true, style: 'commute'},
  {id: 'bottom_daily_cord_wide', slot: 'bottom', name: '焦糖灯芯绒阔腿裤', tier: 0, price: 0, colorHex: '#8a5a3c', accentHex: '#5e3c27', description: '焦糖粗条灯芯绒，前片双褶、垂顺阔腿，复古暖调', defaultOwned: true, style: 'retro'},
  {id: 'bottom_daily_raw_straight', slot: 'bottom', name: '原色赤耳直筒牛仔裤', tier: 0, price: 0, colorHex: '#34486e', accentHex: '#c08a4c', description: '原色靛蓝直筒牛仔，铜色明线与铆钉，卷边露出白红赤耳布边', defaultOwned: true, style: 'retro'},
  {id: 'bottom_daily_drape_crop', slot: 'bottom', name: '雾灰垂坠西装九分裤', tier: 0, price: 0, colorHex: '#7a7d80', accentHex: '#4f5256', description: '雾灰精纺垂坠西裤，前片褶裥、九分露踝，裤脚侧开衩', defaultOwned: true, style: 'commute'},
  {id: 'bottom_daily_linen_wide', slot: 'bottom', name: '苔绿亚麻系带阔腿裤', tier: 0, price: 0, colorHex: '#7d856a', accentHex: '#5e6450', description: '苔绿亚麻大阔腿裤，同料腰间系带打结，透气垂坠', defaultOwned: true, style: 'casual'},
  {id: 'bottom_daily_plaid_campus', slot: 'bottom', name: '墨绿格纹学院裤', tier: 0, price: 0, colorHex: '#2f4a3f', accentHex: '#5a2f36', description: '墨绿底酒红芥黄苏格兰格纹，烫线卷边学院裤（女款为同料百褶半身裙）', defaultOwned: true, style: 'retro'},
  {id: 'bottom_daily_denim_shorts', slot: 'bottom', name: '夏日浅蓝牛仔短裤', tier: 0, price: 0, colorHex: '#7590b4', accentHex: '#c08a4c', description: '浅水洗牛仔短裤，五袋款磨白、裤口毛边', defaultOwned: true, style: 'casual'},
  {id: 'bottom_daily_cargo_five', slot: 'bottom', name: '沙岩工装五分短裤', tier: 0, price: 0, colorHex: '#8f8468', accentHex: '#5f5745', description: '沙岩卡其帆布五分短裤，立体侧袋带盖与按扣，卷边裤口', defaultOwned: true, style: 'street'},
  {id: 'bottom_daily_cream_straight', slot: 'bottom', name: '奶油白直筒裤', tier: 0, price: 0, colorHex: '#ebe3d1', accentHex: '#cdbf9f', description: '奶油白斜纹直筒裤，前后嵌线袋、后袋配扣，干净利落', defaultOwned: true, style: 'casual'},

  // T1: outfit_guilin_hoodie (¥480 set)
  {id: 'top_guilin_hoodie', slot: 'top', name: '烟雨灰落肩卫衣', tier: 1, price: 220, colorHex: '#465460', accentHex: '#ffc53d', description: '重磅纯棉落肩卫衣，罗纹袖口下摆、袋鼠兜，胸口桂花金绣标'},
  {id: 'bottom_guilin_cargo', slot: 'bottom', name: '炭黑束脚工装裤', tier: 1, price: 160, colorHex: '#3d4044', accentHex: '#8d939a', description: '炭灰格纹工装裤，立体侧袋带盖与按扣、膝部省道、罗纹束脚'},
  {id: 'shoes_guilin_canvas', slot: 'shoes', name: '青石帆布板鞋', tier: 1, price: 120, colorHex: '#d8d4c8', accentHex: '#35424a', description: '加厚胶底街头板鞋'},
  {id: 'hat_guilin_cap', slot: 'hat', name: '漓江青棒球帽', tier: 1, price: 80, colorHex: '#20998d', description: '防晒弯檐帽，街头辨识度拉满'},

  // T1: outfit_linen_summer (¥480 set)
  {id: 'top_linen_shirt', slot: 'top', name: '象牙亚麻短袖衬衫', tier: 1, price: 220, colorHex: '#ece5d4', accentHex: '#8d9b87', description: '透气亚麻微纹短袖开领衬衫，门襟椰壳纽扣、左胸贴袋'},
  {id: 'bottom_linen_shorts', slot: 'bottom', name: '卡其休闲阔腿裤', tier: 1, price: 160, colorHex: '#a9977b', accentHex: '#6f5c43', description: '垂感亚麻阔腿裤，抽绳松紧腰、宽折边裤脚'},
  {id: 'shoes_linen_loafer', slot: 'shoes', name: '草编透气懒人鞋', tier: 1, price: 120, colorHex: '#c8b28e', description: '榕湖漫步首选轻盈草编鞋'},
  {id: 'bag_linen_tote', slot: 'bag', name: '漓岸帆布斜挎袋', tier: 1, price: 80, colorHex: '#ded5c0', accentHex: '#2d5f59', description: '手工印染山水线条单肩包'},

  // T2: outfit_rider_vest (¥960 set)
  {id: 'top_rider_vest', slot: 'top', name: '桂林快送机能马甲', tier: 2, price: 420, colorHex: '#d98a2b', accentHex: '#1c2329', description: '外穿 V 领机能马甲叠穿长袖内搭，桂花金反光条与工装胸袋，非真实外卖品牌'},
  {id: 'bottom_rider_pants', slot: 'bottom', name: '耐磨防风骑行裤', tier: 2, price: 300, colorHex: '#323e4b', accentHex: '#ffc53d', description: '墨蓝防风裤，风琴褶护膝与双明线、斜插拉链袋亮面拉头，桂花金嵌条配深灰反光滚边，久骑不勒腿'},
  {id: 'shoes_rider_boots', slot: 'shoes', name: '防滑电摩短靴', tier: 2, price: 260, colorHex: '#1f2326', accentHex: '#7d858c', description: '雨夜湿路防滑橡胶大底短靴'},
  {id: 'hat_rider_helmet', slot: 'hat', name: '桂花金半盔', tier: 2, price: 180, colorHex: '#e6b235', accentHex: '#1d2228', description: '轻量化透气骑行半盔'},
  {id: 'bag_rider_pack', slot: 'bag', name: '保温快送腰挎包', tier: 2, price: 220, colorHex: '#29343b', accentHex: '#ffc53d', description: '防泼水多仓骑行挎包'},

  // T2: outfit_lijiang_shell (¥960 set)
  {id: 'top_lijiang_shell', slot: 'top', name: '漓江青三防冲锋衣', tier: 2, price: 420, colorHex: '#1e9d91', accentHex: '#14191e', description: '防雨透气拼色肩片冲锋衣，压胶防水拉链、斜胸袋与魔术贴袖口'},
  {id: 'bottom_lijiang_tech', slot: 'bottom', name: '深灰防泼水机能裤', tier: 2, price: 300, colorHex: '#394752', accentHex: '#20d6c1', description: '拼接撞色机能裤，漓江青拉链腿袋与裤脚风口'},
  {id: 'shoes_lijiang_trail', slot: 'shoes', name: '喀斯特徒步机能鞋', tier: 2, price: 260, colorHex: '#2e3839', accentHex: '#20d6c1', description: '抓地齿纹户外机能跑鞋'},
  {id: 'bag_lijiang_sling', slot: 'bag', name: '青岚硬壳机能胸包', tier: 2, price: 220, colorHex: '#1d272b', accentHex: '#20d6c1', description: '贴身防晃城市机能胸包'},

  // T3: outfit_guochao_pankou (¥1,680 set)
  {id: 'top_guochao_pankou', slot: 'top', name: '榕城墨韵盘扣夹克', tier: 3, price: 780, colorHex: '#252c3c', accentHex: '#c84b3c', description: '新中式立领盘扣夹克，朱砂门襟滚边、鎏金盘扣与暗云纹'},
  {id: 'bottom_guochao_drape', slot: 'bottom', name: '玄青垂感廓形长裤', tier: 3, price: 540, colorHex: '#233036', accentHex: '#b89658', description: '双褶垂坠新国潮阔腿长裤，鎏金侧缝嵌条'},
  {id: 'shoes_guochao_sneaker', slot: 'shoes', name: '云纹厚底国潮鞋', tier: 3, price: 480, colorHex: '#2a2d31', accentHex: '#d8b46a', description: '桂林山水浮雕底纹旗舰板鞋'},
  {id: 'bag_guochao_satchel', slot: 'bag', name: '鎏金扣织锦挎包', tier: 3, price: 320, colorHex: '#242930', accentHex: '#d8b46a', description: '桂花金扣饰原创国潮方包'},

  // T3: outfit_night_moto (¥1,680 set)
  {id: 'top_night_moto', slot: 'top', name: '夜城流光反光骑行服', tier: 3, price: 780, colorHex: '#24272d', accentHex: '#20d6c1', description: '肩肘护具拼接电摩夹克，漓江青+桂花金几何反光条与拉链门襟'},
  {id: 'bottom_night_moto', slot: 'bottom', name: '夜巡护具骑行长裤', tier: 3, price: 540, colorHex: '#22262c', accentHex: '#20d6c1', description: '石墨黑高弹骑行裤，绗缝护膝与侧缝反光条'},
  {id: 'shoes_night_moto', slot: 'shoes', name: '碳纹疾风骑行靴', tier: 3, price: 480, colorHex: '#171a1f', accentHex: '#ffc53d', description: '加硬脚踝保护疾风骑行靴'},
  {id: 'hat_night_visor', slot: 'hat', name: '夜航全覆光镜盔', tier: 3, price: 320, colorHex: '#151920', accentHex: '#20d6c1', description: '流线型防风全盔配青色镜片'},

  // Traffic volunteer / persuasion duty kit (compliant public-web civic guidance design)
  {id: 'top_traffic_volunteer', slot: 'top', name: '文明劝导反光背心', tier: 0, price: 0, colorHex: '#e2f524', accentHex: '#eef4f8', description: '荧光黄高反光交通劝导背心，含双银反光条与志愿袖标（原创合规志愿样式）', defaultOwned: true},
  {id: 'bottom_traffic_duty', slot: 'bottom', name: '深蓝执勤长裤', tier: 0, price: 0, colorHex: '#1b2330', accentHex: '#dce6ee', description: '深蓝修身志愿劝导长裤，配简洁反光滚边', defaultOwned: true},
  {id: 'shoes_traffic_duty', slot: 'shoes', name: '黑色防滑执勤鞋', tier: 0, price: 0, colorHex: '#16191e', accentHex: '#2f3844', description: '轻量防滑全黑劝导执勤鞋', defaultOwned: true},
  {id: 'hat_traffic_cap', slot: 'hat', name: '桂林志愿劝导帽', tier: 0, price: 0, colorHex: '#1b2636', accentHex: '#e2f524', description: '深蓝荧光黄滚边交通劝导帽（原创合规志愿样式）', defaultOwned: true},
  {id: 'bag_traffic_flag', slot: 'bag', name: '劝导小黄旗腰包', tier: 0, price: 0, colorHex: '#1d2735', accentHex: '#f5d226', description: '志愿反光腰包与随身劝导小黄旗', defaultOwned: true},
] as const

export {starterOutfit, DEFAULT_OWNED_OUTFIT_ITEM_IDS, DEFAULT_OWNED_OUTFIT_PRESET_IDS}
export const DEFAULT_EQUIPPED_OUTFIT: Readonly<EquippedOutfit> = starterOutfit('basic')

export const DEFAULT_OWNED_OUTFIT_ITEMS: readonly string[] = OUTFIT_ITEMS
  .filter(item => item.defaultOwned)
  .map(item => item.id)

/**
 * IDOK-674 R1 garment construction for the creator cloth shader (v7). Pure data: the shader reads it as
 * uniforms, so no meshes or draw calls are added. Tone specs are '#rrggbb' or '~k' (base colour x k).
 * Volunteer, duty, officer and cover pieces deliberately have no entry and keep their own looks.
 */
/** `ballistic` is the heavy basket-weave nylon (generic fabric name, no trade name anywhere in the code). */
export type GarmentFabric = 'jersey'|'fleece'|'linen'|'twill'|'denim'|'rib'|'corduroy'|'ripstop'|'ballistic'|'suiting'|'crepe'|'softshell'|'canvas'|'check'|'pique'
export interface GarmentTones {
  /** topstitch thread */ stitch: string
  /** trims: buttons, pulls, pankou, piping, cord */ detail: string
  /** metal / reflective highlight */ glint: string
  /** contrast panels and rib bands */ panel: string
}
export interface TopCraft extends GarmentTones {
  fabric: GarmentFabric
  weave?: number
  neck: 'none'|'rib'|'shirt'|'mandarin'|'funnel'|'camp'|'boat'|'polo'|'varsity'|'layered'
  placket: 'none'|'buttons'|'zip'|'pankou'|'openButtons'|'snaps'|'halfzip'|'henley'|'cross'
  pocket: 'none'|'chest'|'flaps'|'zipchest'|'kangaroo'|'cargo'|'utility'|'welt'
  /** `sleevePanel`: set-in sleeves cut in the panel tone (varsity). */
  shoulder: 'setin'|'drop'|'yokeSeam'|'yokePanel'|'raglan'|'armor'|'sleevePanel'
  cuff: 'none'|'rib'|'velcro'|'binding'
  stripes: 'none'|'vestband'|'geo'|'sleeve2'|'side'|'breton'|'tipping'
  /** `shirt`: a shirt collar, hem and cuffs peeking out under a sweater. */
  layer: 'none'|'vest'|'shirt'
  motif: 'none'|'cloud'|'emblem'|'karst'|'cable'|'badge'|'graphic'|'patch'
  /** Short-sleeved cut (same .36 sleeve as the summer starters). */
  sleeve?: 'short'
  /** IDOK-674 R4a: polar-fleece pile — a fine pebbled grain instead of the brushed sweatshirt melange (fleece only). */
  pile?: boolean
}
/**
 * Smooth per-leg width offsets (fractions of the leg radius), applied by `legCutScale` in outfits.ts. A negative
 * `taper` widens the lower leg instead (a wide leg that keeps falling straight past the calf).
 * A wide leg (flare >= .12, no taper) hangs on the plain flare drop to an open hem (`isOpenHemCut`); R7 dropped the
 * R6 `straight` calf fill + cuff press, which pinched the ankle into a lantern curve.
 */
export interface LegCut {flare?: number; thigh?: number; knee?: number; taper?: number}
export type BottomLength = 'short'|'knee'|'crop'
/** Rest-pose hem height per trouser length (bare leg below). Full-length trousers have none. */
export const BOTTOM_HEM_HEIGHT: Readonly<Record<BottomLength, number>> = Object.freeze({short: .56, knee: .45, crop: .17})
export interface BottomCraft extends GarmentTones {
  fabric: GarmentFabric
  weave?: number
  front: 'none'|'fly'|'crease'|'pleats'|'drawcord'|'sash'
  /** `cargoFront`: the bellows cargo bag set on the front-outer thigh (R5 five-length cargo) instead of near the side seam. */
  pocket: 'none'|'slant'|'cargo'|'cargoFront'|'zip'|'jeans'|'welt'|'slantzip'
  knee: 'none'|'darts'|'armor'|'panel'|'fade'|'accordion'
  hem: 'plain'|'rib'|'zipvent'|'turnup'|'elastic'|'deep'|'selvedge'|'fray'|'split'
  side: 'none'|'piping'|'reflect'|'stripe2'|'pipingReflect'
  block: 'none'|'lowerleg'|'seat'
  /** 0..1 soft fold strength */ drape: number
  cut?: LegCut
  /** Shorts / knee shorts / cropped ankle trousers; absent = full length. */
  length?: BottomLength
  /** IDOK-674 R4a body-volume shading, 0..1: inner-leg / crotch whisker folds and knee micro-folds. */
  volume?: Readonly<{crotch?: number; knee?: number}>
}

type Tones = readonly [stitch: string, detail: string, glint: string, panel: string]
type TopSig = readonly [GarmentFabric, TopCraft['neck'], TopCraft['placket'], TopCraft['pocket'], TopCraft['shoulder'], TopCraft['cuff'], TopCraft['stripes'], TopCraft['layer'], TopCraft['motif']]
type BottomSig = readonly [GarmentFabric, BottomCraft['front'], BottomCraft['pocket'], BottomCraft['knee'], BottomCraft['hem'], BottomCraft['side'], BottomCraft['block'], number]

const topCraft = (s: TopSig, t: Tones, weave?: number, sleeve?: TopCraft['sleeve'], pile?: boolean): TopCraft => Object.freeze({
  fabric: s[0], neck: s[1], placket: s[2], pocket: s[3], shoulder: s[4], cuff: s[5], stripes: s[6], layer: s[7], motif: s[8],
  stitch: t[0], detail: t[1], glint: t[2], panel: t[3], ...(weave === undefined ? {} : {weave}), ...(sleeve ? {sleeve} : {}),
  ...(pile ? {pile} : {}),
})
const bottomCraft = (s: BottomSig, t: Tones, cut?: LegCut, weave?: number, length?: BottomLength, volume?: BottomCraft['volume']): BottomCraft => Object.freeze({
  fabric: s[0], front: s[1], pocket: s[2], knee: s[3], hem: s[4], side: s[5], block: s[6], drape: s[7],
  stitch: t[0], detail: t[1], glint: t[2], panel: t[3], ...(cut ? {cut: Object.freeze({...cut})} : {}), ...(weave === undefined ? {} : {weave}),
  ...(length ? {length} : {}), ...(volume ? {volume: Object.freeze({...volume})} : {}),
})

export const TOP_CRAFT: Readonly<Record<string, TopCraft>> = Object.freeze({
  top_default_tee: topCraft(['jersey', 'rib', 'none', 'none', 'setin', 'rib', 'none', 'none', 'none'], ['~.86', '~.92', '#c9c5bb', '~.93']),
  top_starter_sport: topCraft(['jersey', 'rib', 'none', 'none', 'setin', 'none', 'none', 'none', 'karst'], ['~.85', '#7f8a7c', '#d6a25b', '~.95']),
  top_starter_outdoor: topCraft(['jersey', 'rib', 'none', 'chest', 'raglan', 'none', 'none', 'none', 'none'], ['~1.18', '~.9', '#e6e2d8', '~.86']),
  top_starter_chinese: topCraft(['ripstop', 'none', 'none', 'none', 'raglan', 'binding', 'none', 'none', 'none'], ['~1.12', '~.82', '#82989e', '~.9'], .7),
  // R3: shirt collar + deep slate buttons so the male short-sleeve office shirt reads at street distance.
  top_starter_office: topCraft(['suiting', 'shirt', 'buttons', 'chest', 'setin', 'binding', 'none', 'none', 'none'], ['~1.18', '#38433d', '#f2efe6', '~.94']),
  top_starter_campus: topCraft(['softshell', 'none', 'zip', 'none', 'setin', 'rib', 'sleeve2', 'none', 'badge'], ['~.86', '#f4f3ec', '#9aa3ad', '#536e90']),
  top_starter_hoodie: topCraft(['fleece', 'none', 'none', 'kangaroo', 'drop', 'rib', 'none', 'none', 'none'], ['~.84', '~.8', '#e9e6de', '~.9']),
  top_starter_shell: topCraft(['ripstop', 'none', 'zip', 'zipchest', 'setin', 'velcro', 'none', 'none', 'none'], ['~1.22', '#262b2e', '#b9c2bb', '~.84']),
  top_starter_denim: topCraft(['denim', 'none', 'none', 'flaps', 'yokeSeam', 'binding', 'none', 'none', 'none'], ['#c08a4c', '~.86', '#b98a55', '~.9']),
  top_starter_plaid: topCraft(['twill', 'none', 'none', 'flaps', 'yokeSeam', 'binding', 'none', 'none', 'none'], ['~1.2', '#2b2727', '#e8e2d4', '~.88'], .5),
  top_starter_knit: topCraft(['rib', 'none', 'openButtons', 'none', 'setin', 'rib', 'none', 'none', 'cable'], ['~.86', '~.9', '#8b7458', '~.92']),
  top_starter_track: topCraft(['softshell', 'none', 'zip', 'none', 'raglan', 'rib', 'side', 'none', 'emblem'], ['~1.3', '#eeede6', '#d9dce2', '~.8']),
  top_guilin_hoodie: topCraft(['fleece', 'rib', 'none', 'kangaroo', 'drop', 'rib', 'none', 'none', 'emblem'], ['~.78', '~.86', '#ffc53d', '~.88']),
  top_linen_shirt: topCraft(['linen', 'camp', 'buttons', 'chest', 'setin', 'binding', 'none', 'none', 'none'], ['#d6cbb3', '#8d9b87', '#7b6648', '~.94']),
  top_rider_vest: topCraft(['ballistic', 'none', 'zip', 'cargo', 'setin', 'rib', 'vestband', 'vest', 'none'], ['~.7', '#1c2329', '#ffe07a', '#2b333d']),
  top_lijiang_shell: topCraft(['ripstop', 'funnel', 'zip', 'zipchest', 'yokePanel', 'velcro', 'none', 'none', 'none'], ['~1.3', '#14191e', '#d8e6e3', '#22303a']),
  // R3: brighter cloud stitch on the ink ground; the round knot itself is shaded in creator-ink.
  top_guochao_pankou: topCraft(['suiting', 'mandarin', 'pankou', 'none', 'setin', 'binding', 'none', 'none', 'cloud'], ['#5d6f8c', '#c84b3c', '#d8b46a', '#3a4a63'], .8),
  // R3: muted teal / old gold reflective (was neon), seam-taped panels drawn in the panel tone.
  top_night_moto: topCraft(['ballistic', 'funnel', 'zip', 'none', 'armor', 'binding', 'geo', 'none', 'none'], ['#4b5563', '#2bb3a5', '#e0b04a', '#3b4149']),
  // R3 daily tops: each has its own neck / closure / pocket / stripe / motif construction (no recolours).
  top_daily_varsity: topCraft(['fleece', 'varsity', 'snaps', 'welt', 'sleevePanel', 'rib', 'tipping', 'none', 'patch'], ['~1.25', '#e3d6b4', '#c9a45a', '#e8dfc8']),
  top_daily_breton: topCraft(['jersey', 'boat', 'none', 'none', 'setin', 'none', 'breton', 'none', 'none'], ['~.86', '#2c3a5c', '#b54a3c', '~.95']),
  top_daily_layered: topCraft(['rib', 'layered', 'none', 'none', 'setin', 'rib', 'none', 'shirt', 'none'], ['~.8', '~.86', '#f1eee6', '~.9'], .8),
  top_daily_droptee: topCraft(['jersey', 'rib', 'none', 'none', 'drop', 'none', 'none', 'none', 'graphic'], ['~.82', '#c6b9a0', '#d9a85b', '#5c6f73'], 1.1, 'short'),
  top_daily_halfzip: topCraft(['fleece', 'funnel', 'halfzip', 'zipchest', 'raglan', 'binding', 'none', 'none', 'none'], ['~1.2', '#2f3833', '#cfd6cb', '#3c4741'], 1.2, undefined, true),
  top_daily_utility: topCraft(['canvas', 'shirt', 'snaps', 'utility', 'setin', 'binding', 'none', 'none', 'none'], ['#e3cf9f', '#3a3128', '#c9b48a', '~.88']),
  top_daily_neochinese: topCraft(['linen', 'mandarin', 'cross', 'none', 'setin', 'binding', 'none', 'none', 'none'], ['~1.18', '#2f4740', '#d9c48f', '~.9'], .8),
  top_daily_knitpolo: topCraft(['pique', 'polo', 'henley', 'none', 'setin', 'rib', 'tipping', 'none', 'none'], ['~.86', '#f3ede2', '#f3ede2', '~.92'], undefined, 'short'),
})

export const BOTTOM_CRAFT: Readonly<Record<string, BottomCraft>> = Object.freeze({
  bottom_default_pants: bottomCraft(['twill', 'fly', 'slant', 'none', 'plain', 'none', 'none', .08], ['#4c5057', '~.85', '#6b7078', '~.92'], undefined, .7),
  bottom_starter_sport: bottomCraft(['jersey', 'drawcord', 'slant', 'none', 'plain', 'piping', 'none', .12], ['~1.25', '#dcd8cc', '#e8e5dc', '~.9']),
  bottom_starter_outdoor: bottomCraft(['twill', 'fly', 'cargo', 'none', 'turnup', 'none', 'none', .05], ['~.8', '~.85', '#6b5a42', '~1.18']),
  bottom_starter_chinese: bottomCraft(['crepe', 'drawcord', 'slant', 'none', 'deep', 'none', 'none', .4], ['~1.3', '~.82', '#8a9095', '~.9'], {taper: .02}),
  bottom_starter_office: bottomCraft(['suiting', 'crease', 'slant', 'none', 'plain', 'none', 'none', .15], ['~1.2', '~.85', '#9a9a96', '~.92'], {taper: .03}),
  bottom_starter_campus: bottomCraft(['softshell', 'drawcord', 'slant', 'none', 'plain', 'stripe2', 'none', .05], ['~1.2', '#f1f1ea', '#d0d4d8', '~.9']),
  bottom_starter_hoodie: bottomCraft(['twill', 'fly', 'slant', 'panel', 'plain', 'none', 'none', .05], ['#c7a56a', '~.86', '#8c7a52', '~.9'], {thigh: .04}, 1.1),
  bottom_starter_shell: bottomCraft(['ripstop', 'fly', 'zip', 'none', 'elastic', 'none', 'none', 0], ['~1.25', '#262b2e', '#b9c2bb', '~.88'], {taper: .05}),
  bottom_starter_denim: bottomCraft(['denim', 'fly', 'jeans', 'fade', 'turnup', 'none', 'none', 0], ['#c08a4c', '~1.3', '#b98a55', '~1.9'], {taper: .03}),
  bottom_starter_plaid: bottomCraft(['twill', 'fly', 'slant', 'none', 'turnup', 'none', 'none', .08], ['~.82', '~.88', '#6b5a42', '~.86'], {taper: .04}),
  bottom_starter_knit: bottomCraft(['corduroy', 'fly', 'slant', 'none', 'plain', 'none', 'none', .05], ['~1.2', '~.85', '#9aa6b5', '~.9']),
  bottom_starter_track: bottomCraft(['softshell', 'drawcord', 'slant', 'none', 'rib', 'none', 'none', 0], ['~1.3', '~.85', '#d0d4d8', '~.85'], {taper: .05}),
  bottom_guilin_cargo: bottomCraft(['ripstop', 'fly', 'cargo', 'darts', 'rib', 'none', 'none', .05], ['#60666e', '~.85', '#8d939a', '~.84'], {thigh: .08, knee: .02, taper: .09}, .9),
  bottom_linen_shorts: bottomCraft(['linen', 'drawcord', 'slant', 'none', 'deep', 'none', 'none', .75], ['~.84', '#6f5c43', '#e9e0cc', '~.92'], {flare: .2, thigh: .03}),
  // R3: accordion knee + slant zip pockets with a bright puller + gold piping in a deep-grey reflective binding.
  bottom_rider_pants: bottomCraft(['softshell', 'fly', 'slantzip', 'accordion', 'elastic', 'pipingReflect', 'seat', .04], ['#4b5666', '#ffc53d', '#e9eef2', '~.82'], {knee: .05, taper: .05}),
  bottom_lijiang_tech: bottomCraft(['ripstop', 'fly', 'zip', 'panel', 'zipvent', 'none', 'lowerleg', 0], ['#5a656f', '#20d6c1', '#c8f3ec', '#2b3238'], {thigh: .03, taper: .04}),
  bottom_guochao_drape: bottomCraft(['crepe', 'pleats', 'slant', 'none', 'deep', 'piping', 'none', .9], ['~1.35', '#b89658', '#d8b46a', '~1.2'], {flare: .22, thigh: .06}),
  bottom_night_moto: bottomCraft(['ballistic', 'fly', 'none', 'armor', 'elastic', 'reflect', 'none', 0], ['#4a5462', '#20d6c1', '#ffc53d', '#3b4350'], {knee: .07, thigh: .02, taper: .03}),
  // R3 daily bottoms: fabric, front, pockets, hem, length and leg line all differ (no recolours).
  bottom_daily_cord_wide: bottomCraft(['corduroy', 'pleats', 'slant', 'none', 'plain', 'none', 'none', .5], ['~1.2', '~.8', '#c9a37a', '~.88'], {flare: .24, thigh: .05}, .6, undefined, {crotch: .3, knee: .85}),
  bottom_daily_raw_straight: bottomCraft(['denim', 'fly', 'jeans', 'none', 'selvedge', 'none', 'none', 0], ['#c08a4c', '#8a6a48', '#b98a55', '~1.35'], undefined, 1.1),
  // R4-Final: the slim taper gives way to a +2% straight fall (~+3-6% below the knee vs R4a) for a softer suiting drape.
  bottom_daily_drape_crop: bottomCraft(['suiting', 'pleats', 'slant', 'none', 'split', 'none', 'none', .3], ['~1.15', '~.78', '#c9ccd0', '~.9'], {flare: .02}, undefined, 'crop'),
  // R7: plain flare drop to an open hem (same line as the linen shorts — no calf fill / cuff press) with a deep wide-leg hem.
  bottom_daily_linen_wide: bottomCraft(['linen', 'sash', 'none', 'none', 'deep', 'none', 'none', .7], ['~1.15', '~.84', '#e6e0cc', '~.92'], {flare: .22, thigh: .04}),
  bottom_daily_plaid_campus: bottomCraft(['check', 'crease', 'slant', 'none', 'turnup', 'none', 'none', .1], ['~1.3', '#c9a85e', '#d8c49a', '#5a2f36'], {taper: .02}),
  bottom_daily_denim_shorts: bottomCraft(['denim', 'fly', 'jeans', 'fade', 'fray', 'none', 'none', 0], ['#c9a06a', '#8a6a48', '#b98a55', '~1.35'], undefined, undefined, 'short'),
  // R4-Final: dark self-tone topstitch + an antique-brass snap, so the light canvas bag reads like bottom_guilin_cargo.
  // R6: the front-outer bag (creator-ink bp 7) stitches in a light canvas thread; the deep-bronze snap is a shade
  // brighter so its larger cap + bevel ring read on the sandstone at display-wall distance.
  bottom_daily_cargo_five: bottomCraft(['canvas', 'fly', 'cargoFront', 'none', 'turnup', 'none', 'none', .05], ['~.6', '~.78', '#6e4f2b', '~.9'], {thigh: .05}, undefined, 'knee'),
  bottom_daily_cream_straight: bottomCraft(['twill', 'fly', 'welt', 'none', 'plain', 'none', 'none', .1], ['~.78', '~.86', '#cdbf9f', '~.95'], undefined, .8, undefined, {crotch: .7}),
})

/**
 * IDOK-674 R3 female half-skirts: on figure_f these bottoms swap the trouser hips for the skinned creator skirt
 * (web/src/walk/character.ts). Pattern / colours feed the skirt shader; `flare` widens the hem band only (more clearance).
 */
export interface SkirtCut {
  pattern: 'plain'|'pleat'|'check'
  color: string
  /** hem stitch / pleat fold / thin check line */ line: string
  /** wide check band (check only) */ band?: string
  flare: number
}
const skirtCut = (s: SkirtCut): SkirtCut => Object.freeze({...s})
export const FEMALE_SKIRT: Readonly<Record<string, SkirtCut>> = Object.freeze({
  bottom_starter_outdoor: skirtCut({pattern: 'plain', color: '#72776d', line: '#5b6057', flare: 1}),
  bottom_starter_knit: skirtCut({pattern: 'pleat', color: '#7d604c', line: '#5c4536', flare: 1.04}),
  bottom_daily_plaid_campus: skirtCut({pattern: 'check', color: '#2f4a3f', line: '#c9a85e', band: '#5a2f36', flare: 1.06}),
})

/**
 * NPC-only traffic police officer uniform items (r10).
 * Strictly isolated from `OUTFIT_ITEMS`, `OUTFIT_ITEMS_BY_ID`, `OUTFIT_PRESETS`, `DEFAULT_EQUIPPED_OUTFIT`,
 * and save migration so players can never buy, equip, or migrate them in shops/wardrobe.
 */
export const NPC_ONLY_OUTFIT_ITEMS: readonly OutfitItemDef[] = [
  {
    id: 'top_traffic_police_shirt',
    slot: 'top',
    name: '交警浅蓝执勤衬衫',
    tier: 0,
    price: 0,
    colorHex: '#7ab8e6',
    accentHex: '#18253c',
    description: 'NPC 专用：浅蓝短袖执勤衬衫，配肩章、藏青领口与荧光黄绿 #ccee1c 反光背心（背后印「桂林交警」，不上架商店）',
    npcOnly: true,
  },
  {
    id: 'bottom_police_trousers',
    slot: 'bottom',
    name: '交警藏青执勤长裤',
    tier: 0,
    price: 0,
    colorHex: '#1a263a',
    accentHex: '#1b2028',
    description: 'NPC 专用：藏青长裤配黑色执勤腰带与银扣（不上架商店）',
    npcOnly: true,
  },
  {
    id: 'hat_traffic_police_cap',
    slot: 'hat',
    name: '交警白顶大檐帽',
    tier: 0,
    price: 0,
    colorHex: '#f6f7f9',
    accentHex: '#18253c',
    description: 'NPC 专用：白顶大檐帽、藏青帽墙、黑色漆皮帽檐与内置短发兜（不上架商店）',
    npcOnly: true,
  },
  // IDOK-386 封面主角专属一套（只在首页封面穿，不上架、不进存档）
  {id: 'top_cover_dusk', slot: 'top', name: '封面·燕麦针织衫', tier: 0, price: 0, colorHex: '#d3c19f', accentHex: '#bfab86', description: '封面主角专用：燕麦色圆领针织衫，同色罗纹领口袖口下摆（不上架商店）', npcOnly: true},
  {id: 'bottom_cover_dusk', slot: 'bottom', name: '封面·深靛直筒裤', tier: 0, price: 0, colorHex: '#34405a', accentHex: '#1f232b', description: '封面主角专用：深靛直筒长裤（不上架商店）', npcOnly: true},
  {id: 'shoes_cover_dusk', slot: 'shoes', name: '封面·米白板鞋', tier: 0, price: 0, colorHex: '#efebe3', accentHex: '#b9a27d', description: '封面主角专用：米白板鞋配燕麦色后跟（不上架商店）', npcOnly: true},
] as const

export const NPC_ONLY_OUTFIT_ITEMS_BY_ID: Readonly<Record<string, OutfitItemDef>> = Object.fromEntries(
  NPC_ONLY_OUTFIT_ITEMS.map(item => [item.id, item]),
)

/** Resolves any outfit item definition for rendering, including NPC-exclusive items kept out of shops/saves. */
export function resolveOutfitItemDef(id: string): OutfitItemDef | undefined {
  return OUTFIT_ITEMS_BY_ID[id] ?? NPC_ONLY_OUTFIT_ITEMS_BY_ID[id]
}

/** NPC-exclusive Jiefang Bridge traffic police uniform outfit preset (used by `applyEquipped(OFFICER_UNIFORM_OUTFIT)`). */
export const OFFICER_UNIFORM_OUTFIT: Readonly<EquippedOutfit> = Object.freeze({
  top: 'top_traffic_police_shirt',
  bottom: 'bottom_police_trousers',
  shoes: 'shoes_traffic_duty',
  hat: 'hat_traffic_police_cap',
  bag: 'bag_none',
})

/** IDOK-386 首页封面主角的专属穿搭（applyEquipped / previewCharacter 用）。 */
export const COVER_HERO_OUTFIT: Readonly<EquippedOutfit> = Object.freeze({
  top: 'top_cover_dusk',
  bottom: 'bottom_cover_dusk',
  shoes: 'shoes_cover_dusk',
  hat: 'hat_none',
  bag: 'bag_none',
})

export const OUTFIT_PRESETS: readonly OutfitPresetDef[] = [
  ...looks.slice(1).map((look,i)=>({id:'starter_'+look,name:lookNames[i+1],tier:0 as const,price:0,
    summary:'免费初始穿搭',tag:'初始',items:starterOutfit(look),defaultOwned:true})),
  {
    id: 'outfit_default',
    name: '初见桂林常服',
    tier: 0,
    price: 0,
    summary: '米白长袖配黑色直筒裤和小白鞋。',
    tag: '默认',
    items: {...DEFAULT_EQUIPPED_OUTFIT},
    defaultOwned: true,
  },
  {
    id: 'outfit_guilin_hoodie',
    name: '烟雨街头卫衣套',
    tier: 1,
    price: 480,
    summary: '落肩卫衣 + 束脚工装裤 + 棒球帽，2~3 单稳买第一套。',
    tag: 'T1 · 街头',
    items: {
      top: 'top_guilin_hoodie',
      bottom: 'bottom_guilin_cargo',
      shoes: 'shoes_guilin_canvas',
      hat: 'hat_guilin_cap',
      bag: 'bag_none',
    },
  },
  {
    id: 'outfit_linen_summer',
    name: '漓岸亚麻度假套',
    tier: 1,
    price: 480,
    summary: '象牙亚麻衬衫配卡其裤与山水帆布袋，夏日清风穿搭。',
    tag: 'T1 · 度假',
    items: {
      top: 'top_linen_shirt',
      bottom: 'bottom_linen_shorts',
      shoes: 'shoes_linen_loafer',
      hat: 'hat_none',
      bag: 'bag_linen_tote',
    },
  },
  {
    id: 'outfit_rider_vest',
    name: '桂城快送骑手套',
    tier: 2,
    price: 960,
    summary: '桂花金反光马甲 + 半盔 + 快送挎包，跑单辨识度拉满。',
    tag: 'T2 · 骑手',
    items: {
      top: 'top_rider_vest',
      bottom: 'bottom_rider_pants',
      shoes: 'shoes_rider_boots',
      hat: 'hat_rider_helmet',
      bag: 'bag_rider_pack',
    },
  },
  {
    id: 'outfit_lijiang_shell',
    name: '漓江青机能冲锋套',
    tier: 2,
    price: 960,
    summary: '三防冲锋衣配硬壳机能胸包，桂林夜雨街头标配。',
    tag: 'T2 · 机能',
    items: {
      top: 'top_lijiang_shell',
      bottom: 'bottom_lijiang_tech',
      shoes: 'shoes_lijiang_trail',
      hat: 'hat_none',
      bag: 'bag_lijiang_sling',
    },
  },
  {
    id: 'outfit_guochao_pankou',
    name: '榕城国潮盘扣套',
    tier: 3,
    price: 1680,
    summary: '玄青盘扣立领夹克配鎏金织锦挎包，微笑堂镇店旗舰。',
    tag: 'T3 · 国潮',
    items: {
      top: 'top_guochao_pankou',
      bottom: 'bottom_guochao_drape',
      shoes: 'shoes_guochao_sneaker',
      hat: 'hat_none',
      bag: 'bag_guochao_satchel',
    },
  },
  {
    id: 'outfit_night_moto',
    name: '夜城反光骑行套',
    tier: 3,
    price: 1680,
    summary: '漓江青反光条骑行服 + 全覆光镜盔，十字街夜游旗舰。',
    tag: 'T3 · 夜骑',
    items: {
      top: 'top_night_moto',
      bottom: 'bottom_night_moto',
      shoes: 'shoes_night_moto',
      hat: 'hat_night_visor',
      bag: 'bag_none',
    },
  },
  {
    id: 'outfit_traffic_volunteer',
    name: '交通文明劝导志愿套',
    tier: 0,
    price: 0,
    summary: '荧光黄反光劝导背心配深蓝长袖与袖标（+0 Draw Call，原创合规志愿样式）。',
    tag: '志愿 · 劝导',
    items: {
      top: 'top_traffic_volunteer',
      bottom: 'bottom_traffic_duty',
      shoes: 'shoes_traffic_duty',
      hat: 'hat_none',
      bag: 'bag_none',
    },
    defaultOwned: true,
  },
] as const

export const DEFAULT_OWNED_OUTFIT_PRESETS: readonly string[] = OUTFIT_PRESETS.filter(p=>p.defaultOwned).map(p=>p.id)

export const PERSONAL_EBIKE_MODELS: Readonly<Record<PersonalEbikeModelId, PersonalEbikeModelDef>> = {
  lijiang_light: {
    modelId: 'lijiang_light',
    name: '漓江小轻骑',
    tierLabel: '1 档 · 入门通勤',
    badge: '小轻骑',
    price: 1800,
    summary: '轻巧稳健耐摔，钻东西巷与正阳街最顺手，5~8 单稳提首台个人电摩。',
    stockGearKmh: [16, 25, 36, 42],
    hardCapKmh: 50,
    capacityScale: 1.05,
    drainMul: 0.95,
    accelScale: 1.0,
    maxUpgrades: {motorLevel: 1, controllerLevel: 1, batteryLevel: 2},
    allowedVisuals: ['paint', 'windshield', 'topbox'],
    defaultVisual: {
      preset: 'stock',
      paintColor: 0x3b6f78,
      underglow: false,
      underglowColor: 0x20d6c1,
      angelEye: false,
      angelEyeColor: 0x6ce8ff,
      goldShock: false,
      tailWing: false,
      exhaust: false,
      windshield: 'none',
      topbox: 'none',
      headlightTier: 0,
    },
  },
  city_range: {
    modelId: 'city_range',
    name: '城心续航摩',
    tierLabel: '2 档 · 主力跑单',
    badge: '续航摩',
    price: 3600,
    summary: '1.45× 大容量电池 + 强夜灯 + 专属外卖箱位（降洒汤 25%），跑单神器。',
    deliverySoupBonus: 0.25,
    stockGearKmh: [16, 25, 38, 50],
    hardCapKmh: 60,
    capacityScale: 1.45,
    drainMul: 0.85,
    accelScale: 1.1,
    maxUpgrades: {motorLevel: 2, controllerLevel: 2, batteryLevel: 3},
    allowedVisuals: ['paint', 'neon', 'windshield', 'topbox', 'angelEye', 'goldShock', 'headlightTier'],
    defaultVisual: {
      preset: 'stock',
      paintColor: 0x25323d,
      underglow: false,
      underglowColor: 0x20d6c1,
      angelEye: false,
      angelEyeColor: 0xffc53d,
      goldShock: false,
      tailWing: false,
      exhaust: false,
      windshield: 'clear',
      topbox: 'commuter',
      headlightTier: 1,
    },
  },
  xiangshan_gt: {
    modelId: 'xiangshan_gt',
    name: '象山疾风电摩',
    tierLabel: '3 档 · 性能旗舰',
    badge: '疾风GT',
    price: 6800,
    summary: '高阶性能改装底盘，开放全部灯效与外观槽位，满改极速硬顶 70 km/h。',
    stockGearKmh: [18, 25, 42, 55],
    hardCapKmh: EBIKE_UPGRADE_MAX_KMH,
    capacityScale: 1.65,
    drainMul: 0.95,
    accelScale: 1.22,
    maxUpgrades: {motorLevel: 3, controllerLevel: 3, batteryLevel: 3},
    allowedVisuals: ['paint', 'neon', 'ghostfire', 'windshield', 'topbox', 'angelEye', 'goldShock', 'tailWing', 'exhaust', 'headlightTier'],
    defaultVisual: {
      preset: 'stock',
      paintColor: 0x1a1f26,
      underglow: false,
      underglowColor: 0x20d6c1,
      angelEye: true,
      angelEyeColor: 0x20d6c1,
      goldShock: false,
      tailWing: false,
      exhaust: false,
      windshield: 'tinted',
      topbox: 'none',
      headlightTier: 1,
    },
  },
} as const

export const PERSONAL_EBIKE_LIST: readonly PersonalEbikeModelDef[] = [
  PERSONAL_EBIKE_MODELS.lijiang_light,
  PERSONAL_EBIKE_MODELS.city_range,
  PERSONAL_EBIKE_MODELS.xiangshan_gt,
]

export const EBIKE_UPGRADE_CATALOG: readonly EbikeUpgradeCatalogEntry[] = [
  {id: 'motor:1', kind: 'motor', level: 1, name: '高扭轮毂电机 Lv1', price: 600, summary: '起步加速 +9%，S 挡极速 +4 km/h'},
  {id: 'motor:2', kind: 'motor', level: 2, name: '双磁钢直驱电机 Lv2', price: 1200, summary: '起步加速 +18%，S 挡极速 +8 km/h'},
  {id: 'motor:3', kind: 'motor', level: 3, name: '象山碳壳竞速电机 Lv3', price: 2200, summary: '起步加速 +27%，S 挡极速 +12 km/h（钳位 <=70）'},
  {id: 'controller:1', kind: 'controller', level: 1, name: '矢量电控调校 Lv1', price: 600, summary: '中段响应 +7%，S 挡极速 +5 km/h'},
  {id: 'controller:2', kind: 'controller', level: 2, name: '双核正弦波电控 Lv2', price: 1200, summary: '中段响应 +14%，S 挡极速 +10 km/h'},
  {id: 'controller:3', kind: 'controller', level: 3, name: '赛道全功率电控 Lv3', price: 2200, summary: '中段响应 +21%，S 挡极速 +15 km/h（钳位 <=70）'},
  {id: 'battery:1', kind: 'battery', level: 1, name: '长效锂电包 Lv1', price: 600, summary: '电池容量 +35%，能耗 -5%'},
  {id: 'battery:2', kind: 'battery', level: 2, name: '双仓高密锂电包 Lv2', price: 1200, summary: '电池容量 +70%，能耗 -10%'},
  {id: 'battery:3', kind: 'battery', level: 3, name: '桂城环线旗舰电芯 Lv3', price: 2200, summary: '电池容量 +105%，能耗 -15%'},
] as const

export const EBIKE_VISUAL_CATALOG: readonly EbikeVisualCatalogEntry[] = [
  {id: 'paint:lijiang_jade', category: 'paint', name: '漓江青涂装', price: 150, summary: '桂林山水青绿漆面', slotKey: 'paint', patch: {paintColor: 0x209c8e}},
  {id: 'paint:osmanthus_gold', category: 'paint', name: '桂花金涂装', price: 150, summary: '暖金哑光金属漆', slotKey: 'paint', patch: {paintColor: 0xd9a432}},
  {id: 'paint:obsidian_slate', category: 'paint', name: '柏油曜黑涂装', price: 150, summary: '深黑磨砂夜骑漆', slotKey: 'paint', patch: {paintColor: 0x1b2026}},
  {id: 'paint:cinnabar_red', category: 'paint', name: '朱砂红涂装', price: 150, summary: '原创朱砂赤红涂装', slotKey: 'paint', patch: {paintColor: 0xb84638}},
  {id: 'visual:windshield_clear', category: 'accessory', name: '透明加高风挡', price: 320, summary: '挡风防雨清晰视野', slotKey: 'windshield', patch: {windshield: 'clear'}},
  {id: 'visual:windshield_tinted', category: 'accessory', name: '熏黑竞速风挡', price: 320, summary: '低风阻熏黑前风挡', slotKey: 'windshield', patch: {windshield: 'tinted'}},
  {id: 'visual:topbox_commuter', category: 'accessory', name: '通勤硬壳尾箱', price: 450, summary: '实用储物快拆尾箱', slotKey: 'topbox', patch: {topbox: 'commuter'}},
  {id: 'visual:topbox_delivery', category: 'accessory', name: '恒温稳汤外卖箱', price: 450, summary: '减震保温箱，米粉外卖更稳', slotKey: 'topbox', patch: {topbox: 'delivery'}},
  {id: 'visual:neon', category: 'kit', name: '漓江青底盘霓虹', price: 380, summary: '夜间低功耗发光灯带（0 新增光源）', slotKey: 'neon', patch: {preset: 'neon', underglow: true, underglowColor: 0x20d6c1}},
  {id: 'visual:angel_eye', category: 'kit', name: '星环天使眼灯组', price: 260, summary: '高辨识环形日行灯', slotKey: 'angelEye', patch: {angelEye: true, angelEyeColor: 0xffc53d}},
  {id: 'visual:gold_shock', category: 'kit', name: '鎏金液压避震', price: 340, summary: '强化减震涂装件', slotKey: 'goldShock', patch: {goldShock: true}},
  {id: 'visual:tail_wing', category: 'kit', name: '碳纹定风尾翼', price: 280, summary: '高阶电摩运动尾翼', slotKey: 'tailWing', patch: {tailWing: true}},
  {id: 'visual:exhaust', category: 'kit', name: '双出装饰尾喉', price: 320, summary: '街头性能风外观套件', slotKey: 'exhaust', patch: {exhaust: true}},
  {id: 'visual:ghostfire', category: 'kit', name: '鬼火夜城全套外观', price: 520, summary: '全套夜骑灯效与镀金件', slotKey: 'ghostfire', patch: {preset: 'ghostfire', underglow: true, underglowColor: 0xffc53d, angelEye: true, goldShock: true, tailWing: true}},
  {id: 'visual:headlight_2', category: 'accessory', name: '双透镜远近光灯组', price: 420, summary: '夜间光束更亮更集中（0 新增光源）', slotKey: 'headlightTier', patch: {headlightTier: 2}},
] as const

export const EBIKE_SERVICE_CATALOG: Readonly<Record<EbikeServiceCatalogEntry['id'], EbikeServiceCatalogEntry>> = {
  slow_charge: {id: 'slow_charge', name: '免费慢充（至 80%）', fixedPrice: 0, summary: '公共慢充桩免费补电至 80%'},
  fast_charge: {id: 'fast_charge', name: '快捷快充（至 100%）', fixedPrice: 20, summary: '瞬间充满 100% 电量'},
  full_repair: {id: 'full_repair', name: '整车保养满修（耐久 100%）', fixedPrice: 80, summary: '修复车况并恢复 100% 耐久'},
  full_service: {id: 'full_service', name: '一键满电 + 满修', summary: '按缺电与缺损折算，最高不超过 ¥100'},
} as const

export const OUTFIT_ITEMS_BY_ID: Readonly<Record<string, OutfitItemDef>> = Object.fromEntries(
  OUTFIT_ITEMS.map(item => [item.id, item]),
)

export const OUTFIT_PRESETS_BY_ID: Readonly<Record<string, OutfitPresetDef>> = Object.fromEntries(
  OUTFIT_PRESETS.map(preset => [preset.id, preset]),
)

export const EBIKE_UPGRADES_BY_ID: Readonly<Record<string, EbikeUpgradeCatalogEntry>> = Object.fromEntries(
  EBIKE_UPGRADE_CATALOG.map(entry => [entry.id, entry]),
)

export const EBIKE_VISUALS_BY_ID: Readonly<Record<string, EbikeVisualCatalogEntry>> = Object.fromEntries(
  EBIKE_VISUAL_CATALOG.map(entry => [entry.id, entry]),
)

export function isPersonalEbikeModelId(value: unknown): value is PersonalEbikeModelId {
  return value === 'lijiang_light' || value === 'city_range' || value === 'xiangshan_gt'
}

function clampUpgradeLevel(v: unknown, max: 0 | 1 | 2 | 3): 0 | 1 | 2 | 3 {
  const n = typeof v === 'number' && Number.isFinite(v) ? Math.trunc(v) : 0
  return Math.max(0, Math.min(max, n)) as 0 | 1 | 2 | 3
}

/** Clamps upgrade levels strictly to the model's ceiling (anti-tamper protection). */
export function clampPersonalUpgrades(
  modelId: PersonalEbikeModelId,
  raw?: Partial<PersistedEbikeUpgrades> | null,
): PersistedEbikeUpgrades {
  const cap = PERSONAL_EBIKE_MODELS[modelId].maxUpgrades
  return {
    motorLevel: clampUpgradeLevel(raw?.motorLevel, cap.motorLevel),
    controllerLevel: clampUpgradeLevel(raw?.controllerLevel, cap.controllerLevel),
    batteryLevel: clampUpgradeLevel(raw?.batteryLevel, cap.batteryLevel),
  }
}

export function createDefaultVisualForModel(modelId: PersonalEbikeModelId): PersistedEbikeVisual {
  return {...PERSONAL_EBIKE_MODELS[modelId].defaultVisual}
}

/** 骑行 G 键预设对应的外观套装商品（IDOK-1115：只能切到这辆车已拥有的套装）。 */
export const EBIKE_PRESET_VISUAL_IDS: Readonly<Record<Exclude<PersistedEbikeVisual['preset'], 'stock'>, string>> = {
  ghostfire: 'visual:ghostfire',
  neon: 'visual:neon',
}

/** 该外观商品能否装到这个车型上。 */
export function isEbikeVisualAllowed(modelId: PersonalEbikeModelId, visualId: string): boolean {
  const vis = EBIKE_VISUALS_BY_ID[visualId]
  return Boolean(vis && PERSONAL_EBIKE_MODELS[modelId].allowedVisuals.includes(vis.slotKey))
}

/** 当前外观是否已完整包含该商品的 patch。 */
export function isEbikeVisualApplied(visual: Readonly<PersistedEbikeVisual>, visualId: string): boolean {
  const vis = EBIKE_VISUALS_BY_ID[visualId]
  if (!vis) return false
  return Object.entries(vis.patch).every(([k, v]) => (visual as unknown as Record<string, unknown>)[k] === v)
}

/** 归一化车辆的已拥有外观：去重、去掉未知商品和该车型装不上的商品。 */
export function sanitizeOwnedVisualIds(modelId: PersonalEbikeModelId, raw: unknown): string[] {
  if (!Array.isArray(raw)) return []
  const out: string[] = []
  for (const id of raw) if (typeof id === 'string' && !out.includes(id) && isEbikeVisualAllowed(modelId, id)) out.push(id)
  return out
}

/**
 * 旧档回填（没有 ownedVisualIds 字段的车辆）：当前外观已完整包含 patch 的商品算已拥有。
 * 旧版商店就是按这个口径显示「已拥有」，所以不会多送东西。
 */
export function legacyOwnedVisualIds(modelId: PersonalEbikeModelId, visual: Readonly<PersistedEbikeVisual>): string[] {
  return EBIKE_VISUAL_CATALOG
    .filter(vis => isEbikeVisualAllowed(modelId, vis.id) && isEbikeVisualApplied(visual, vis.id))
    .map(vis => vis.id)
}

/**
 * 旧档流水回填：`ebike_visual:<id>` 购买流水没有记车辆，只有车库里恰好一辆车能装该商品时才归给它。
 * 返回 vehicleId -> 应补登的外观 id。
 */
export function attributeVisualPurchases(
  vehicles: Readonly<Record<string, {modelId: PersonalEbikeModelId}>>,
  purchasedVisualIds: Iterable<string>,
): Record<string, string[]> {
  const out: Record<string, string[]> = {}
  for (const visualId of new Set(purchasedVisualIds)) {
    const candidates = Object.entries(vehicles).filter(([, v]) => isEbikeVisualAllowed(v.modelId, visualId))
    if (candidates.length !== 1) continue
    const [vehicleId] = candidates[0]
    ;(out[vehicleId] ??= []).push(visualId)
  }
  return out
}

/**
 * 套装 patch 已完整包含的外观商品（含套装自身）。买了套装就算这些单品也已拥有，
 * 避免玩家为套装已装上的避震、尾翼等再付一次钱。
 */
export function visualIdsCoveredBy(modelId: PersonalEbikeModelId, visualId: string): string[] {
  const kit = EBIKE_VISUALS_BY_ID[visualId]
  if (!kit || !isEbikeVisualAllowed(modelId, visualId)) return []
  const kitPatch = kit.patch as unknown as Record<string, unknown>
  return EBIKE_VISUAL_CATALOG
    .filter(vis => isEbikeVisualAllowed(modelId, vis.id) && Object.entries(vis.patch).every(([k, v]) => kitPatch[k] === v))
    .map(vis => vis.id)
}

/** 已拥有列表补上每件已拥有套装覆盖的单品（保持原顺序，去重）。 */
export function expandOwnedVisualIds(modelId: PersonalEbikeModelId, ids: readonly string[]): string[] {
  const out = [...new Set(ids)]
  for (const id of [...out]) for (const x of visualIdsCoveredBy(modelId, id)) if (!out.includes(x)) out.push(x)
  return out
}

/** 出厂外观已含的商品（例如象山 GT 自带熏黑风挡）：新车即拥有。 */
export function defaultOwnedVisualIds(modelId: PersonalEbikeModelId): string[] {
  return legacyOwnedVisualIds(modelId, PERSONAL_EBIKE_MODELS[modelId].defaultVisual)
}

/** G 键可切换的预设：素车 + 这辆车已拥有的套装。 */
export function ownedEbikePresets(ownedVisualIds: readonly string[]): PersistedEbikeVisual['preset'][] {
  const out: PersistedEbikeVisual['preset'][] = ['stock']
  for (const [preset, id] of Object.entries(EBIKE_PRESET_VISUAL_IDS) as [Exclude<PersistedEbikeVisual['preset'], 'stock'>, string][]) {
    if (ownedVisualIds.includes(id)) out.push(preset)
  }
  return out
}

/**
 * Pure personal e-bike profile resolver (aligned with tuning.ts EBIKE_UPGRADE_MAX_KMH = 70).
 * Always double-clamps upgrades against model caps and enforces top speed <= min(modelHardCap, 70 km/h).
 */
export function resolvePersonalEbikeProfile(
  modelId: PersonalEbikeModelId,
  rawUpgrades?: Partial<PersistedEbikeUpgrades> | null,
): ResolvedEbikeProfile {
  const model = PERSONAL_EBIKE_MODELS[modelId]
  const upgrades = clampPersonalUpgrades(modelId, rawUpgrades)
  const [d1, d2, d3, sStock] = model.stockGearKmh
  const ceiling = Math.min(model.hardCapKmh, EBIKE_UPGRADE_MAX_KMH)
  const extraKmh = upgrades.motorLevel * 4 + upgrades.controllerLevel * 5
  const tierMaxKmh = Math.min(ceiling, sStock + extraKmh)
  const d3Extra = Math.max(0, tierMaxKmh - sStock) * 0.45
  const d3Max = Math.min(tierMaxKmh - 2, +(d3 + d3Extra).toFixed(1))

  const accelMul = model.accelScale * (1 + upgrades.motorLevel * 0.09 + upgrades.controllerLevel * 0.07)
  const capacityScale = model.capacityScale * (1 + upgrades.batteryLevel * 0.35)
  const drainMul = Math.max(0.55, model.drainMul * (1 + upgrades.motorLevel * 0.08 - upgrades.batteryLevel * 0.05))
  const upgraded = upgrades.motorLevel > 0 || upgrades.controllerLevel > 0 || upgrades.batteryLevel > 0

  const gears: EbikeGearProfile[] = [
    {id: 1, label: 'D1', hint: '经济', maxKmh: d1, accelScale: 0.56, launchTorque: 0.60, throttleExp: 1.40, leanScale: 0.72, wheelieGain: 0.26, uphillMul: 1.15, drainScale: 0.52},
    {id: 2, label: 'D2', hint: '合规', maxKmh: Math.min(d2, EBIKE_COMPLIANT_CAP_KMH), accelScale: 0.96, launchTorque: 0.94, throttleExp: 1.12, leanScale: 0.92, wheelieGain: 0.64, uphillMul: 1.00, drainScale: 0.90},
    {id: 3, label: 'D3', hint: '提速', maxKmh: d3Max, accelScale: 1.42, launchTorque: 1.38, throttleExp: 0.94, leanScale: 1.14, wheelieGain: 1.06, uphillMul: 0.86, drainScale: 1.65},
    {id: 4, label: 'S', hint: '运动', maxKmh: tierMaxKmh, accelScale: 1.86, launchTorque: 1.82, throttleExp: 0.78, leanScale: 1.32, wheelieGain: 1.46, uphillMul: 0.72, drainScale: 3.10},
  ]

  return {
    vehicleType: 'normal',
    tier: 'normal',
    isShared: false,
    tierLabel: model.name,
    badge: model.badge,
    stockMaxKmh: sStock,
    tierMaxKmh,
    compliantCapKmh: EBIKE_COMPLIANT_CAP_KMH,
    defaultGear: EBIKE_DEFAULT_GEAR,
    allowUpgrades: true,
    capacityScale,
    accelMul,
    drainMul,
    wheelieTorqueMul: 1 + upgrades.motorLevel * 0.10 + upgrades.controllerLevel * 0.08,
    gears,
    upgrades: {
      motorLevel: upgrades.motorLevel,
      controllerLevel: upgrades.controllerLevel,
      batteryLevel: upgrades.batteryLevel,
      topKmhBonus: 0,
      accelMul: model.accelScale,
      capacityScale: model.capacityScale,
      drainMul: model.drainMul,
    },
    upgraded,
  }
}

/**
 * Single source of truth service price calculator (integer yuan).
 * Aligned with IDOK-121 final ruling (fast_charge = ¥20, full_repair = ¥80, combined capped at ¥100).
 */
export function calcFullServiceCost(batteryPct: number, durabilityPct: number): number {
  const safeBat = Number.isFinite(batteryPct) ? Math.max(0, Math.min(100, batteryPct)) : 100
  const safeDur = Number.isFinite(durabilityPct) ? Math.max(0, Math.min(100, durabilityPct)) : 100
  const missingBat = Math.max(0, 100 - safeBat)
  const missingDur = Math.max(0, 100 - safeDur)
  if (missingBat < 0.5 && missingDur < 0.5) return 0
  const batCost = missingBat >= 0.5 ? Math.ceil((missingBat / 100) * 20) : 0
  const durCost = missingDur >= 0.5 ? Math.ceil((missingDur / 100) * 80) : 0
  return Math.max(5, Math.min(100, batCost + durCost))
}
