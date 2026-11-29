// 走过才解锁的地图迷雾（IDOK-588 / IDOK-605）
//
// 规则：走到哪儿，就记下周围 FOG_REVEAL 米（10 m）的一圈格子；地图按这条轨迹向外 FOG_LIT 米点亮（IDOK-652），其余是雾。
// 进度先写 localStorage（离线也能攒），登录后按「只增不减」的并集同步到 /api/walk/fog：
// 服务端记的是每个账号走过的格子号，换设备接着开图，多人之间互不影响。
//
// IDOK-605：格子从 32 m 收到 8 m，本地缓存换到 v2；v1 的旧格子号在新网格上没有意义，读到就丢。

import {onExit, safeStore, sendOnExit, timeoutSignal} from '../lib/compat'
import {addLit, fogCell, fogCellCenter, fogReveal, FOG_POST_LIMIT, fogValidKey, litCell, litCenter, LIT_CELL_KM2} from '../../../lib/fog'

const STORAGE_KEY = 'glol.fog.v2'
/** 32 m 时代的缓存键，读到就删掉，免得白占空间。 */
const STALE_KEY = 'glol.fog.v1'
/** 本地这份进度属于哪个账号：换号登录时不把上一个人的开图并到新账号上。 */
const OWNER_KEY = 'glol.fog.owner'
/** 走路时多久记一次（毫秒）——比每帧便宜，也不会漏掉路口。 */
const TRACK_MS = 220
/** 有新格子之后多久推一次服务端。 */
const PUSH_MS = 4000
/** 失败后多久再试。 */
const RETRY_MS = 15000

const cells = new Set<number>()
const synced = new Set<number>()
let version = 0
let lastTrack = 0
let account: string | null = null
let pushTimer = 0
let pushing = false
let booted = false
let pullTimer = 0
let watching = false

/** 每次点亮新格子 +1：地图据此判断迷雾层要不要重画。 */
export function fogVersion():number { return version }


/** 已点亮格子号的只读视图（地图按它挖洞，别在这里改）。 */
export function fogCells():ReadonlySet<number> { load(); return cells }

/** 已探明的格子数，配合格子面积换成「已探索 N km²」。 */
export function fogCount():number { return cells.size }

// 点亮范围（轨迹向外 FOG_LIT 米）：只在地图用到时补算新增的格子。Set 保持插入顺序，所以从上次算到的地方接着走。
// 每 24 m 只留一个锚点：120 m 的圆隔 24 m 一个，边缘起伏不到 1 m，画面和解锁判定都只跟锚点数走。
const lit = new Set<number>(), anchorBins = new Set<number>()
const anchors:number[] = []
let litFrom = cells.values(), litCount = 0
function litArea():Set<number> {
  load()
  // 只有清空（换账号 / 重置）会让格子变少，那时重新算
  if (cells.size < litCount) resetLit()
  while (litCount < cells.size) {
    const next = litFrom.next()
    if (next.done) { resetLit(); continue }
    litCount++
    const cell = fogCellCenter(next.value), bin = litCell(cell.x, cell.z)
    if (anchorBins.has(bin)) continue
    // 锚点取 24 m 格的格心：和走的先后、存取顺序无关，重进游戏点亮的范围不会变
    const {x, z} = litCenter(bin)
    anchorBins.add(bin); anchors.push(x, z); addLit(x, z, lit)
  }
  return lit
}
function resetLit() { lit.clear(); anchorBins.clear(); anchors.length = 0; litFrom = cells.values(); litCount = 0 }

/** 点亮范围的圆心（x/z 交错），每个向外亮 FOG_LIT 米；地图按它挖洞。 */
export function fogAnchors():readonly number[] { litArea(); return anchors }

/** 这个点在点亮范围里吗（地标、商铺、地名据此显示）。 */
export function fogLit(x:number, z:number):boolean { return litArea().has(litCell(x, z)) }

/** 已点亮面积（平方公里）。 */
export function fogAreaKm2():number { return litArea().size * LIT_CELL_KM2 }

function load() {
  if (booted) return
  booted = true
  try {
    try { safeStore.removeItem(STALE_KEY) } catch {}
    const raw = JSON.parse(safeStore.getItem(STORAGE_KEY) ?? '[]')
    if (Array.isArray(raw)) for (const key of raw) if (fogValidKey(key)) cells.add(key)
  } catch {}
}

function save() {
  try { safeStore.setItem(STORAGE_KEY, JSON.stringify([...cells].sort((a, b) => a - b))) } catch {}
}

/**
 * 走路 / 飞无人机时调用：把脚下这一圈记下来。返回本次新点亮了几格。
 * `radius` 默认 10 m（步行）；无人机航拍传 20 m（IDOK-613）。
 */
export function fogWalk(x:number, z:number, radius = 10, now = performance.now()):number {
  load()
  if (now - lastTrack < TRACK_MS) return 0
  lastTrack = now
  const added = fogReveal(x, z, cells, radius)
  if (!added) return 0
  version++
  save()
  schedulePush()
  return added
}

/** 直接把某个坐标点亮（传送、上车、验证脚本用）。 */
export function fogRevealAt(x:number, z:number):number {
  load()
  const key = fogCell(x, z)
  if (key < 0 || cells.has(key)) return 0
  cells.add(key)
  version++
  save()
  schedulePush()
  return 1
}

function schedulePush() {
  if (!account || pushTimer) return
  pushTimer = window.setTimeout(() => { pushTimer = 0; void push() }, PUSH_MS)
}

async function push() {
  if (!account || pushing || navigator.onLine === false) return
  const owner = account
  const add = [...cells].filter(key => !synced.has(key))
  if (!add.length) return
  pushing = true
  try {
    for (let i = 0; i < add.length; i += FOG_POST_LIMIT) {
      const batch = add.slice(i, i + FOG_POST_LIMIT)
      const response = await fetch('/api/walk/fog', {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({owner, add: batch}),
        signal: timeoutSignal(8000),
      })
      if (account !== owner) return
      if (!response.ok) {
        if (response.status === 401) account = null
        else if (response.status === 409) { const error = await response.json().catch(() => null); if (error?.error?.code === 'account_changed') account = null }
        break
      }
      for (const key of batch) synced.add(key)
    }
  } catch {
    // 离线/服务未就绪：格子已经存在本地，下面排下一次重试
  } finally {
    pushing = false
  }
  if (!account) { retryPull(); return }
  if (!pushTimer && [...cells].some(key => !synced.has(key))) pushTimer = window.setTimeout(() => { pushTimer = 0; void push() }, RETRY_MS)
}

/** 关页面 / 切后台：把还没传上去的格子补报一次（下次进来还会再对账，重复上报无害）。 */
function flush() {
  if (!account) return
  const add = [...cells].filter(key => !synced.has(key)).slice(0, FOG_POST_LIMIT)
  if (add.length) sendOnExit('/api/walk/fog', {owner: account, add})
}

/** 没连上服务端就过会儿再试，别让整局游戏都只存在本地。 */
function retryPull() {
  if (pullTimer) return
  pullTimer = window.setTimeout(() => { pullTimer = 0; void fogPull() }, RETRY_MS)
}

/** 拉一次服务端进度并与本地合并（并集）。未登录/失败就只用本地，稍后再试。 */
export async function fogPull():Promise<{owner:string|null, cells:number}> {
  load()
  if (!watching) {
    watching = true
    onExit(flush)
    addEventListener('online', () => { if (account) void push(); else void fogPull() })
  }
  let owner: string | null = null
  try {
    const me = await fetch('/api/me', {cache: 'no-store', signal: timeoutSignal(6000)})
    if (me.status === 401) { account = null; return {owner: null, cells: cells.size} }
    if (me.ok) {
      const user = await me.json().catch(() => null) as {id?:string} | null
      if (typeof user?.id === 'string' && user.id) owner = user.id
    }
  } catch {}
  if (!owner) { retryPull(); return {owner: null, cells: cells.size} }
  // 本地进度是别的账号的：清掉，只用这个账号自己的；没归属（未登录时走的）就认领过来。
  const previous = safeStore.getItem(OWNER_KEY)
  if (previous && previous !== owner) { cells.clear(); resetLit(); version++; save() }
  if (account !== owner) synced.clear()
  account = owner
  safeStore.setItem(OWNER_KEY, owner)
  try {
    const response = await fetch('/api/walk/fog', {cache: 'no-store', signal: timeoutSignal(8000)})
    if (account !== owner) return {owner: account, cells: cells.size}
    if (response.ok) {
      const remote = await response.json() as {cells?:unknown}
      if (Array.isArray(remote.cells)) {
        let added = 0
        for (const key of remote.cells) if (fogValidKey(key)) { synced.add(key); if (!cells.has(key)) { cells.add(key); added++ } }
        if (added) { version++; save() }
      }
    } else retryPull()
  } catch { retryPull() }
  // 本地攒的（可能是匿名时走的）先推上去
  schedulePush()
  return {owner, cells: cells.size}
}

/** 开机跑一次：读本地、拉服务端、把两边并起来。 */
export async function fogBoot() {
  load()
  if (account) return {owner: account, cells: cells.size}
  return fogPull()
}

/** 退出登录：停止往旧账号推，但本地进度保留（同名账号再登录会并上去）。 */
export function fogSignOut() {
  account = null
  if (pushTimer) { clearTimeout(pushTimer); pushTimer = 0 }
  if (pullTimer) { clearTimeout(pullTimer); pullTimer = 0 }
}

/** 测试/调试用：清空本地与内存里的进度。 */
export function fogReset() {
  cells.clear(); resetLit(); synced.clear(); version++
  try { safeStore.removeItem(STORAGE_KEY) } catch {}
}
