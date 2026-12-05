// IDOK-501 存档点目录：各片区一个存档点，坐标必须是**能站人的地面**（路边、广场、入口空地、停车场），
// 不是地图标注原点——地标原点常落在江心、山体、隧道里或建筑内部，站不到也就记录不上。
// 与 spots.ts（景册十景）解耦：存档点是「传送锚点」，不参与集印。
//
// 坐标来源：以景册/`map-landmarks.ts` 的真实坐标为起点，取最近的可步行道路顶点，
// 再用 `walker.enter()` 实跑落地校准（54/55 偏移 < 3 m，全部可落地）。
// 复核命令：`node scripts/check-checkpoint-spawn.mjs`（真浏览器逐个落地断言）。

export interface CheckpointDef {
  id: string
  name: string
  /** 印章内单字（世界立牌、面板、地图标记共用）。 */
  glyph: string
  /** 「中区」「临桂」等，UI 分组显示。 */
  region: string
  x: number
  z: number
  /** 落地朝向（弧度）；缺省 0。 */
  yaw?: number
}

/**
 * 全部存档点。id 与 `map-landmarks.ts` 一一对应（地图检索/导航共用），
 * 白名单由本文件的 `CHECKPOINT_IDS` 单一生成，`game/save.ts` 不再手写（评审意见 7）。
 */
const CENTRAL: CheckpointDef[] = [
  {id: 'plaza', name: '中心广场', glyph: '广', region: '中区', x: -863, z: 133, yaw: Math.atan2(-36, -50)},
  {id: 'elephant', name: '象鼻山', glyph: '象', region: '中区', x: -627, z: 1182, yaw: Math.atan2(-228, -84)},
  {id: 'pagodas', name: '日月双塔', glyph: '塔', region: '中区', x: -885, z: 497, yaw: Math.atan2(-20, 134)},
  {id: 'bridge', name: '解放桥', glyph: '桥', region: '中区', x: -280, z: -11, yaw: Math.atan2(194, -674)},
  {id: 'xiaoyao', name: '逍遥楼', glyph: '楼', region: '中区', x: -255, z: -91, yaw: Math.atan2(20, 29)},
  {id: 'fubo', name: '伏波山', glyph: '伏', region: '中区', x: -93, z: -640, yaw: Math.atan2(7, -50)},
  {id: 'diecai', name: '叠彩山', glyph: '叠', region: '中区', x: -143, z: -1395, yaw: Math.atan2(-57, -68)},
  {id: 'duxiu', name: '独秀峰', glyph: '秀', region: '中区', x: -514, z: -606, yaw: Math.atan2(-11, 11)},
  {id: 'southgate', name: '古南门', glyph: '榕', region: '中区', x: -1394, z: 92, yaw: Math.atan2(-31, 83)},
  {id: 'lanes', name: '东西巷', glyph: '巷', region: '中区', x: -540, z: -130, yaw: Math.atan2(62, -52)},
  {id: 'crossing', name: '十字街', glyph: '街', region: '中区', x: -876, z: -159, yaw: Math.atan2(-5, -6)},
]

const REGIONAL: CheckpointDef[] = [
  // ── 临桂 ──
  {id: 'liangjiang-airport', name: '两江国际机场', glyph: '航', region: '临桂', x: -25495, z: 6803},
  {id: 'lingui-expo', name: '桂林国际会展中心（临桂）', glyph: '展', region: '临桂', x: -15220, z: 3423},
  {id: 'yiyuan-liangguan', name: '一院两馆·桂林博物馆', glyph: '馆', region: '临桂', x: -14011, z: 3648},
  {id: 'shanshui-park', name: '桂林山水公园', glyph: '园', region: '临桂', x: -13352, z: 4431},
  {id: 'lingui-civic', name: '临桂新区市政中心', glyph: '政', region: '临桂', x: -12749, z: 5056},
  {id: 'flying-tigers', name: '飞虎队遗址公园', glyph: '园', region: '临桂', x: -14469, z: 6942},
  {id: 'glmu-lingui', name: '桂林医科大学（临桂）', glyph: '学', region: '临桂', x: -14423, z: 6317},
  {id: 'lingui-oldtown', name: '临桂老城', glyph: '城', region: '临桂', x: -9336, z: 4215},
  // ── 城西 ──
  {id: 'guilin-tower', name: '桂林塔', glyph: '塔', region: '城西', x: -5268, z: 1891},
  {id: 'qintan-wetland', name: '琴潭荷塘公园', glyph: '园', region: '城西', x: -5390, z: 1125},
  {id: 'xishan-park', name: '西山公园', glyph: '园', region: '城西', x: -2559, z: -648},
  {id: 'liusanjie-park', name: '刘三姐大观园', glyph: '景', region: '城西', x: -3430, z: -439},
  {id: 'taohuajiang-lujia', name: '桃花江·鲁家村', glyph: '村', region: '城西', x: -3133, z: -2061},
  {id: 'gltvu', name: '桂林开放大学', glyph: '学', region: '城西', x: -2952, z: 1400},
  // ── 城北 ──
  {id: 'mulong-lake', name: '木龙湖', glyph: '湖', region: '城北', x: -586, z: -1611},
  {id: 'yushan-park', name: '虞山公园', glyph: '园', region: '城北', x: -223, z: -2345},
  {id: 'ludi-cave', name: '芦笛岩', glyph: '岩', region: '城北', x: -2939, z: -3442},
  {id: 'beiji-square', name: '北极广场', glyph: '广', region: '城北', x: -443, z: -2774},
  {id: 'diecai-binjiang', name: '叠彩滨江体育公园', glyph: '园', region: '城北', x: 1860, z: -4925},
  {id: 'guilin-north-station', name: '桂林北站', glyph: '站', region: '城北', x: -141, z: -5721},
  {id: 'balijie', name: '八里街', glyph: '街', region: '城北', x: 544, z: -7732},
  {id: 'guilin-fifth', name: '桂林五中', glyph: '学', region: '城北', x: -850, z: -2415},
  // ── 城南 ──
  {id: 'guilin-station', name: '桂林站', glyph: '站', region: '城南', x: -2118, z: 1809},
  {id: 'jiatianxia-expo', name: '甲天下广场·会展中心', glyph: '展', region: '城南', x: 452, z: 1671},
  {id: 'lijiang-bridge', name: '漓江桥', glyph: '桥', region: '城南', x: -486, z: 1883},
  {id: 'chuanshan-park', name: '穿山公园·塔山', glyph: '园', region: '城南', x: -99, z: 3024},
  {id: 'nanxishan-park', name: '南溪山公园', glyph: '园', region: '城南', x: -1824, z: 3015},
  {id: 'botanical-garden', name: '桂林园林植物园', glyph: '园', region: '城南', x: -3004, z: 2528},
  {id: 'jingpingshan-bridge', name: '净瓶山大桥', glyph: '桥', region: '城南', x: 909, z: 4623},
  {id: 'wayao-wanfu', name: '瓦窑片区', glyph: '街', region: '城南', x: -1207, z: 4627},
  {id: 'zengpiyan', name: '甑皮岩遗址公园', glyph: '园', region: '城南', x: -2004, z: 7119},
  {id: 'longmen-bridge', name: '龙门大桥', glyph: '桥', region: '城南', x: 4102, z: 6730},
  {id: 'guilin-technical', name: '桂林技师学院', glyph: '学', region: '城南', x: 913, z: 3194},
  // ── 城东 ──
  {id: 'qixing-park', name: '七星公园·花桥', glyph: '园', region: '城东', x: 1043, z: 694},
  {id: 'glmu-dongcheng', name: '桂林医科大学（东城）', glyph: '学', region: '城东', x: 704, z: -1440},
  {id: 'glut-pingfeng', name: '桂林理工大学（屏风）', glyph: '学', region: '城东', x: 1223, z: -423},
  {id: 'gxnu-yucai', name: '广西师范大学（育才）', glyph: '学', region: '城东', x: 2327, z: 1359},
  {id: 'guet-jinjiling', name: '桂林电子科技大学（金鸡岭）', glyph: '学', region: '城东', x: 3128, z: -780},
  // ── 东拓 ──
  {id: 'guihai-qinglan', name: '桂海晴岚', glyph: '景', region: '东拓', x: 5638, z: 870},
  {id: 'jingjiang-tombs', name: '靖江王陵博物馆', glyph: '馆', region: '东拓', x: 5998, z: -1571},
  {id: 'yaoshan', name: '尧山景区', glyph: '山', region: '东拓', x: 6624, z: -982},
  {id: 'guat-jinji', name: '桂林航天工业学院', glyph: '学', region: '东拓', x: 6882, z: -301},
  {id: 'wuling-tunnel', name: '乌岭隧道', glyph: '隧', region: '东拓', x: 9012, z: -1408},
  {id: 'guet-huajiang', name: '桂林电子科技大学（花江）', glyph: '学', region: '东拓', x: 11256, z: -3835},
]

export const checkpoints: CheckpointDef[] = [...CENTRAL, ...REGIONAL]

export const checkpointById = new Map(checkpoints.map(c => [c.id, c]))

/** 存档点显示名。 */
export function checkpointName(id: string): string {
  return checkpointById.get(id)?.name ?? id
}

export function checkpointGlyph(id: string): string {
  return checkpointById.get(id)?.glyph ?? '存'
}

export function checkpointRegion(id: string): string {
  return checkpointById.get(id)?.region ?? '桂林'
}

/** 单一数据源：`lib/checkpoints-state.ts` 的白名单直接由这里生成，避免两份数据漂移（评审意见 7）。 */
export const CHECKPOINT_IDS: readonly string[] = Object.freeze(checkpoints.map(c => c.id))

/** 单元测试与脚本共用的目录 id 列表。 */
export function checkpointIds(): string[] {
  return [...CHECKPOINT_IDS]
}
