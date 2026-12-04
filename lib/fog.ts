// 走过才解锁的地图迷雾（IDOK-588 / IDOK-605）——服务端与前端共用这一份网格定义。
//
// 主网格 48000 m 见方、每格 8 m，共 6000×6000 = 36,000,000 格；外面再包一圈到 96 km 见方的外环（IDOK-907，机场在外环里）。
// 只记录「走过」的格子（稀疏整数集合），没记录的默认是迷雾。
// 格子号 = iz * FOG_AXIS + ix，最大 35,999,999，放在 32 位整数里安全。
//
// IDOK-605：格子从 32 m 收到 8 m、点亮半径从 60 m 收到 10 m —— 玩家要的是 GPS 那种
// 「走到哪儿、方圆 10 m 亮一块」的手感，32 m 的格子一步亮一大片，看着不像开图。
// 格子变细后同一片面积需要更多格子，所以把上限与单次上报量一起放宽。

export const FOG_CELL = 8
export const FOG_ORIGIN = -24000
export const FOG_SPAN = 48000
export const FOG_AXIS = FOG_SPAN / FOG_CELL
/** 走到哪里就把周围这么远的一圈点亮（米）—— 站在路口能亮出脚下 10 m 的一小圈。 */
export const FOG_REVEAL = 10
/** 单个账号最多记这么多格（8 m 格 × 20 万 ≈ 12.8 km²；走遍全图也够用）。 */
export const FOG_MAX_CELLS = 200000
/** 一次上报最多带多少格，避免请求体过大。 */
export const FOG_POST_LIMIT = 600
/** 网格口径。改了 FOG_CELL / FOG_ORIGIN 就要 +1，服务端会丢掉旧口径的记录。 */
export const FOG_VERSION = 2

// IDOK-907：两江机场（x≈-25.6 km）在 48 km 方格外面，打车过去一格都记不下。
// 原网格的格子号一个不动（老进度、服务端、FOG_VERSION 都不用改），外面再包一圈 96 km 见方的外环：
// 外环格子号 = FOG_OUTER_BASE + iz * FOG_OUTER_AXIS + ix，只用落在原网格以外的那部分，最大 179,999,999。
export const FOG_OUTER_ORIGIN = -48000
export const FOG_OUTER_SPAN = 96000
export const FOG_OUTER_AXIS = FOG_OUTER_SPAN / FOG_CELL
export const FOG_OUTER_BASE = FOG_AXIS * FOG_AXIS
const INNER_SHIFT = (FOG_ORIGIN - FOG_OUTER_ORIGIN) / FOG_CELL

/** 外环网格下标 → 格子号（原网格以内仍用原来的号）。 */
function keyAt(ox:number, oz:number):number {
  if (ox < 0 || oz < 0 || ox >= FOG_OUTER_AXIS || oz >= FOG_OUTER_AXIS) return -1
  const ix = ox - INNER_SHIFT, iz = oz - INNER_SHIFT
  if (ix >= 0 && iz >= 0 && ix < FOG_AXIS && iz < FOG_AXIS) return iz * FOG_AXIS + ix
  return FOG_OUTER_BASE + oz * FOG_OUTER_AXIS + ox
}

export function fogCell(x:number, z:number):number {
  return keyAt(Math.floor((x - FOG_OUTER_ORIGIN) / FOG_CELL), Math.floor((z - FOG_OUTER_ORIGIN) / FOG_CELL))
}

export function fogCellCenter(key:number):{x:number, z:number} {
  if (key >= FOG_OUTER_BASE) {
    const k = key - FOG_OUTER_BASE, ox = k % FOG_OUTER_AXIS, oz = (k - ox) / FOG_OUTER_AXIS
    return {x: FOG_OUTER_ORIGIN + (ox + .5) * FOG_CELL, z: FOG_OUTER_ORIGIN + (oz + .5) * FOG_CELL}
  }
  const ix = key % FOG_AXIS, iz = (key - ix) / FOG_AXIS
  return {x: FOG_ORIGIN + (ix + .5) * FOG_CELL, z: FOG_ORIGIN + (iz + .5) * FOG_CELL}
}

export function fogValidKey(key:unknown):key is number {
  if (typeof key !== 'number' || !Number.isInteger(key) || key < 0) return false
  if (key < FOG_OUTER_BASE) return true
  const k = key - FOG_OUTER_BASE
  if (k >= FOG_OUTER_AXIS * FOG_OUTER_AXIS) return false
  // 外环号只给原网格以外的格子用，落在里面的同一块地已经有原来的号
  const ox = k % FOG_OUTER_AXIS
  return keyAt(ox, (k - ox) / FOG_OUTER_AXIS) === key
}

/**
 * 把落点周围 `radius` 米内的格子收集到 `out`，返回新增格数。按格心判距离，边缘不会漏角。
 * 走路用默认 10 m；无人机航拍用 20 m（IDOK-613）。
 */
export function fogReveal(x:number, z:number, out:Set<number>, radius = FOG_REVEAL):number {
  const before = out.size
  const r = Math.max(1,radius)
  const minX = Math.floor((x - r - FOG_OUTER_ORIGIN) / FOG_CELL), maxX = Math.floor((x + r - FOG_OUTER_ORIGIN) / FOG_CELL)
  const minZ = Math.floor((z - r - FOG_OUTER_ORIGIN) / FOG_CELL), maxZ = Math.floor((z + r - FOG_OUTER_ORIGIN) / FOG_CELL)
  for (let oz = minZ; oz <= maxZ; oz += 1) {
    for (let ox = minX; ox <= maxX; ox += 1) {
      const cx = FOG_OUTER_ORIGIN + (ox + .5) * FOG_CELL, cz = FOG_OUTER_ORIGIN + (oz + .5) * FOG_CELL
      if ((cx - x) ** 2 + (cz - z) ** 2 > r * r) continue
      const key = keyAt(ox, oz)
      if (key >= 0) out.add(key)
    }
  }
  return out.size - before
}

/** 一格多少平方公里（地图图例里的「已探明 N km²」用它换算）。 */
export const FOG_CELL_KM2 = FOG_CELL * FOG_CELL / 1e6

/**
 * IDOK-652：地图上点亮的是「走过的轨迹向外这么远」。存的仍是脚下 10 m 的细轨迹（体积不变、服务端不用改），
 * 放大只发生在显示和解锁判定上，所以老玩家以前走过的路也一起变宽。
 */
export const FOG_LIT = 120
/** 点亮范围的粗网格（米）：解锁判定和面积统计用它，画面上的边缘由地图按 FOG_LIT 描圆边。 */
export const LIT_CELL = 24
// 点亮范围只在内存里算、不存盘，直接按外环的 96 km 铺（IDOK-907）
const LIT_AXIS = FOG_OUTER_SPAN / LIT_CELL
export const LIT_CELL_KM2 = LIT_CELL * LIT_CELL / 1e6

export function litCell(x:number, z:number):number {
  const ix = Math.floor((x - FOG_OUTER_ORIGIN) / LIT_CELL), iz = Math.floor((z - FOG_OUTER_ORIGIN) / LIT_CELL)
  return ix < 0 || iz < 0 || ix >= LIT_AXIS || iz >= LIT_AXIS ? -1 : iz * LIT_AXIS + ix
}

export function litCenter(bin:number):{x:number, z:number} {
  const ix = bin % LIT_AXIS, iz = (bin - ix) / LIT_AXIS
  return {x: FOG_OUTER_ORIGIN + (ix + .5) * LIT_CELL, z: FOG_OUTER_ORIGIN + (iz + .5) * LIT_CELL}
}

/** 把一个走过的点向外扩 FOG_LIT 米，加进粗网格。 */
export function addLit(x:number, z:number, out:Set<number>):void {
  const lo = (v:number) => Math.max(0, Math.floor((v - FOG_LIT - FOG_OUTER_ORIGIN) / LIT_CELL))
  const hi = (v:number) => Math.min(LIT_AXIS - 1, Math.floor((v + FOG_LIT - FOG_OUTER_ORIGIN) / LIT_CELL))
  for (let iz = lo(z); iz <= hi(z); iz++) for (let ix = lo(x); ix <= hi(x); ix++) {
    const cx = FOG_OUTER_ORIGIN + (ix + .5) * LIT_CELL, cz = FOG_OUTER_ORIGIN + (iz + .5) * LIT_CELL
    if ((cx - x) ** 2 + (cz - z) ** 2 <= FOG_LIT * FOG_LIT) out.add(iz * LIT_AXIS + ix)
  }
}
