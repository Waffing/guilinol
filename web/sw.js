/* 网上桂林 · PWA 预缓存 + 世界数据缓存
 *
 * 外壳（VERSION 缓存，随构建换代）：
 *   - 只预缓存构建产物（/assets/ 哈希文件 + 4 个入口 HTML + 图标 + manifest）
 *   - 导航：网络优先；5xx 或超时且有缓存时用缓存；缓存键就是请求本身
 *   - 缓存优先只用于 /assets/ 与固定图标，其它非世界资源一律直连网络（避免把不带哈希的图冻住）
 *   - /api/* 永不缓存
 * 世界（WORLD_CACHE，跨构建保留，IDOK-495）：
 *   - /world/manifest.json：带条件头（ETag / Last-Modified）的 1.8 s 完整下载+校验限时网络优先。未发版回 304 立即用缓存；
 *     1.8 s 内收到新 200 且内容变化时递增代际并清空旧版世界配套文件，当次会话即用全套新数据；超时（含慢响应体）或离线立即返回缓存，
 *     晚到的换版响应只置 WORLD_STALE 并递增代际，留到下一次会话读 manifest 时原子清库。
 *   - 其余核心世界文件（opening.bin、overview*、peaks*.bin、/city-upgrade/index.json 及 WORLD_PRECACHE 中的 /world/ 项）：
 *     stale-while-revalidate。命中立即返回，约 3 s 后在后台带条件头静默重验。
 *   - 地标 /landmarks/*.glb|json：缓存优先；存了超过 6 h 的在后台串行静默重验。非核心地标按 FIFO 限条数。
 *   - 街区瓦片 /world/*.glc：缓存优先（入库前经完整 gzip 解压与 GL04 段长校验），FIFO 上限约 80 块。
 *   - 全部异步落盘操作均绑定 manifest 代际（worldGen），严防换版清库期间旧代际飞行请求覆盖写回。
 *   - 只存 200 / basic 的完整响应；带 Range 的请求、显式 no-store / reload 的请求不读缓存。
 *   - 进城可操作后页面发 'warm-world'：以并发 2、低优先级补齐缺项；新页面导航立即通过 AbortController 中止飞行预热。
 * BUILD 由 vite 插件在打包时替换为当次提交 sha；PRECACHE / WORLD_PRECACHE 同时内联。
 */
const BUILD = '__BUILD__'
const VERSION = 'glol-' + BUILD
const WORLD_CACHE = 'glol-world-v1'
// 清单由构建时内联进来（与 sw.js 同版本，天然一致）；留一个空数组回退给老构建
const PRECACHE = /*__PRECACHE__*/[]
const WORLD_PRECACHE = /*__WORLD_PRECACHE__*/[]
// scripts/hash-world.mjs 写入本次构建 manifest 的内容哈希；空串 = 没有带哈希的世界文件（开发 / 老构建）
const WORLD_MANIFEST = /*__WORLD_MANIFEST__*/''
const NAV_TIMEOUT_MS = 3000
const CONCURRENCY = 4
const CACHE_FIRST = [/^\/assets\//, /^\/(?:favicon-32\.png|apple-touch-icon\.png|manifest\.webmanifest)$/]

const WORLD_LIST = Array.isArray(WORLD_PRECACHE) ? WORLD_PRECACHE : []
const PINNED = new Set(WORLD_LIST)
const MANIFEST_KEY = '/world/manifest.json'
const HASHED_MANIFEST = /^\/world\/manifest\.([0-9a-f]{8})\.json$/
const WORLD_HASH_HEADER = 'x-world-hash'
const WORLD_CORE = /^(?:\/world\/(?:manifest(?:\.[0-9a-f]{8})?\.json|opening(?:\.[0-9a-f]{8})?\.bin|peaks[^/]*\.bin|overview[^/]*|underlay[^/]*)|\/city-upgrade\/index\.json)$/
const WORLD_TILE = /^\/world\/.+\.glc$/
const WORLD_SHARD = /^\/city-upgrade\/shards\/.+\.json$/
const LANDMARK = /^\/landmarks\/[^/]+\.(?:glb|json)$/
const TILE_LIMIT = 80
const LANDMARK_LIMIT = 60
const MANIFEST_TIMEOUT_MS = 1800
const CORE_REVALIDATE_DELAY_MS = 3000
const LANDMARK_REVALIDATE_MS = 6 * 60 * 60 * 1000
const WORLD_STALE = '/__world-stale__'

const isCacheFirst = (pathname) => CACHE_FIRST.some(pattern => pattern.test(pathname))
const worldKind = (pathname) => {
  if (WORLD_TILE.test(pathname) || WORLD_SHARD.test(pathname)) return 'tile'
  if (WORLD_CORE.test(pathname) || ((pathname.startsWith('/world/') || pathname.startsWith('/city-upgrade/')) && PINNED.has(pathname))) return 'core'
  if (LANDMARK.test(pathname)) return 'landmark'
  return null
}
const storable = (response) => !!response && response.ok && response.status === 200 && response.type === 'basic'
const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms))
const discardBody = (response) => { try { response?.body?.cancel?.()?.catch?.(() => {}) } catch { /* ignore */ } }

async function validWorldBytes(buf, pathname) {
  try {
    if (pathname.endsWith('.json')) {
      const parsed = JSON.parse(new TextDecoder().decode(buf))
      if (!parsed || typeof parsed !== 'object') return false
      if (/\/manifest(?:\.[0-9a-f]{8})?\.json$/.test(pathname) && (!Array.isArray(parsed.chunks) || typeof parsed.version !== 'number')) return false
      return true
    }
    if (buf.byteLength < 16) return false
    const head = new Uint8Array(buf, 0, 4)
    if (pathname.endsWith('.glc')) {
      let raw = buf
      if (head[0] === 0x1f && head[1] === 0x8b) {
        if (typeof DecompressionStream !== 'function') return false
        raw = await new Response(new Blob([buf]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer()
      }
      if (raw.byteLength < 24) return false
      const view = new DataView(raw)
      if (view.getUint32(0, false) !== 0x474c3034) return false
      const vertices = view.getUint32(4, true)
      const count = view.getUint32(8, true)
      const collision = view.getUint32(12, true)
      const imageBytes = view.getUint32(16, true)
      const triangles = view.getUint32(20, true)
      const tail = 24 + 8450 + 8450 + vertices * 9 + count * 4 + collision + imageBytes + triangles * 18
      const extra = raw.byteLength - tail
      return extra === 0 || extra === 8450
    }
    if (pathname.endsWith('.glb')) {
      if (head[0] !== 0x67 || head[1] !== 0x6c || head[2] !== 0x54 || head[3] !== 0x46) return false
      return new DataView(buf).getUint32(8, true) === buf.byteLength
    }
    if (/\/opening(?:\.[0-9a-f]{8})?\.bin$/.test(pathname)) {
      return new DataView(buf).getUint32(0, false) === 0x474c4631
    }
    return true
  } catch {
    return false
  }
}

/** 世界与地标响应入库前验真：严拒 text/html（SPA 回落页 / 公共 Wi-Fi 登录页）、截断包与坏格式，防止污染持久缓存。 */
async function validWorldResponse(response, pathname) {
  if (!storable(response)) return false
  const ct = (response.headers.get('content-type') || '').toLowerCase()
  if (ct.includes('text/html')) return false
  const rawLen = response.headers.get('content-length')
  const declared = rawLen !== null && rawLen !== '' ? Number(rawLen) : NaN
  const hasLength = Number.isFinite(declared) && declared >= 0
  const enc = (response.headers.get('content-encoding') || '').trim().toLowerCase()
  const unencoded = !enc || enc === 'identity'
  try {
    const buf = await response.clone().arrayBuffer()
    if (unencoded && hasLength && buf.byteLength !== declared) return false
    return await validWorldBytes(buf, pathname)
  } catch {
    return false
  }
}
// 缓存层出任何错（隐私模式、配额）都退回纯网络，绝不因为缓存让页面拿到网络错误
const openWorld = () => caches.open(WORLD_CACHE).catch(() => null)
const lookup = (cache, key) => cache ? cache.match(key).catch(() => undefined) : Promise.resolve(undefined)
const store = (cache, key, response) => cache ? cache.put(key, response).catch(() => {}) : Promise.resolve()

/** 从任意已有缓存复用同一 URL，避免每次发版重下没变的文件 */
const reuse = (url) => caches.match(url, { ignoreSearch: false }).catch(() => undefined)

async function fetchShell(request, load = fetch, wait = ms => new Promise(resolve => setTimeout(resolve, ms))) {
  if (!/\/assets\/.*\.(?:m?js|css)$/.test(new URL(request.url).pathname)) return load(request)
  try {
    const first = await load(request)
    if (first.status < 500 && first.status !== 408 && first.status !== 429) return first
    discardBody(first)
  } catch (error) {
    if (request.signal.aborted) throw error
  }
  await wait(250)
  return load(request, {cache: 'reload'})
}

async function pool(items, limit, worker) {
  let index = 0
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (index < items.length) {
      const item = items[index++]
      try { await worker(item) } catch { /* 单个失败不阻塞安装 */ }
    }
  })
  await Promise.all(runners)
}

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(VERSION)
    const files = Array.isArray(PRECACHE) ? PRECACHE : []
    await pool(files, CONCURRENCY, async (url) => {
      // 只有带内容哈希的 /assets/ 才能跨版本复用；HTML 与图标每次都必须重新下载，
      // 否则入口页会永远停在第一次安装的版本（旧 HTML 引用已删除的分片 → 白屏）。
      const existing = url.startsWith('/assets/') ? await reuse(url) : null
      if (existing) { await cache.put(url, existing.clone()); return }
      const response = await fetch(new Request(url, { cache: 'reload' }))
      if (response.ok) await cache.put(url, response.clone())
    })
  })())
})

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys()
    // 世界缓存跨构建保留（内容靠重验与 manifest 标记更新），其余旧版本缓存清掉
    await Promise.all(keys.filter(key => key.startsWith('glol-') && key !== VERSION && key !== WORLD_CACHE).map(key => caches.delete(key)))
    // 首次安装即接管当前页面，世界缓存从这一次就生效（页面不监听 controllerchange，不会因此刷新）
    await self.clients.claim()
  })())
})

self.addEventListener('message', (event) => {
  const data = event.data
  if (data === 'skip-waiting') self.skipWaiting()
  if (data === 'warm-world') event.waitUntil(warmWorld([]))
  if (data && typeof data === 'object' && data.type === 'warm-world') {
    event.waitUntil(warmWorld(Array.isArray(data.extra) ? data.extra : []))
  }
  if (data === 'purge') {
    abortWarmWorld()
    event.waitUntil((async () => {
      for (const key of await caches.keys()) await caches.delete(key)
      await self.registration.unregister()
    })())
  }
})

/** 导航回落候选：先找请求本身，再按路径找对应页面，最后才回首页 */
function fallbackCandidates(url) {
  const exact = [url.origin + url.pathname]
  const path = url.pathname
  if (path.startsWith('/admin')) return [...exact, '/admin/index.html', '/admin/', '/index.html']
  // 只认 /id 与 /id.html，避免匹配 /idoknow… 之类
  if (path === '/id' || path.startsWith('/id.')) return [...exact, '/id.html', '/index.html']
  if (path.startsWith('/backpack')) return [...exact, '/backpack.html', '/index.html']
  return [...exact, '/index.html', '/']
}

// ---- 世界缓存 -------------------------------------------------------------------------------

let trimming = null, trimAgain = false
/** FIFO 限额：cache.keys() 按写入先后返回，最早写入的先走。核心清单（PINNED）里的地标不计数。 */
function trimWorld() {
  if (trimming) { trimAgain = true; return trimming }
  trimming = (async () => {
    do {
      trimAgain = false
      await sleep(1000)
      const cache = await openWorld()
      if (!cache) return
      const tiles = [], shards = [], landmarks = []
      for (const request of await cache.keys()) {
        const path = new URL(request.url).pathname
        if (WORLD_TILE.test(path) && !PINNED.has(path)) tiles.push(request)
        else if (WORLD_SHARD.test(path)) shards.push(request)
        else if (LANDMARK.test(path) && !PINNED.has(path)) landmarks.push(request)
      }
      const excess = [
        ...tiles.slice(0, Math.max(0, tiles.length - TILE_LIMIT)),
        ...shards.slice(0, Math.max(0, shards.length - 120)),
        ...landmarks.slice(0, Math.max(0, landmarks.length - LANDMARK_LIMIT)),
      ]
      for (const request of excess) await cache.delete(request)
    } while (trimAgain)
  })().catch(() => {}).finally(() => { trimming = null })
  return trimming
}

let worldGen = 0
let purgePromise = null
let warming = null, warmEpoch = 0, warmController = null
const revalidated = new Set()

function abortWarmWorld() {
  warmEpoch++
  if (warmController) {
    try { warmController.abort() } catch { /* ignore */ }
    warmController = null
  }
}

/** 绑定 manifest 代际（worldGen）并与清库互斥，杜绝换版清库期间旧代际飞行响应脏写回新缓存。 */
async function storeWorld(cache, key, response, expectedGen) {
  if (!cache) { discardBody(response); return }
  if (purgePromise) await purgePromise
  if (expectedGen !== worldGen || purgePromise) { discardBody(response); return }
  await store(cache, key, response)
}

function currentWorldHashes(bytes) {
  const hashes = new Map()
  if (!bytes) return hashes
  try {
    const manifest = JSON.parse(new TextDecoder().decode(bytes))
    for (const [file, hash] of Object.entries(manifest.hashes || {})) hashes.set(file, hash)
    const packed = atob(manifest.tileHashes || '')
    if (packed.length === manifest.chunks.length * 4) manifest.chunks.forEach(({file}, index) => {
      let hash = ''
      for (let offset = 0; offset < 4; offset++) hash += packed.charCodeAt(4 * index + offset).toString(16).padStart(2, '0')
      hashes.set(file, hash)
      hashes.set(file.replace(/\.glc$/, '.trees'), hash)
    })
  } catch { /* Legacy manifests may not carry hash metadata. */ }
  return hashes
}

async function dropWorldSet(cache, bytes) {
  const hashes = currentWorldHashes(bytes)
  const keys = await cache.keys()
  await Promise.all(keys.map((request) => {
    const path = new URL(request.url).pathname
    const named = /^\/world\/((?:[^/]+\/)*)([^/.]+)\.([a-f0-9]{8})(\..+)$/.exec(path)
    if (named) {
      const [, folder, stem, hash, suffix] = named
      if ((hashes.get(folder + stem + suffix) ?? hashes.get(folder)) === hash) return
    }
    return (path === '/world/manifest.json' || path === WORLD_STALE) ? undefined : cache.delete(request)
  }))
}

async function purgeWorldGeneration(cache, bytes) {
  const nextGen = ++worldGen
  revalidated.clear()
  abortWarmWorld()
  const run = (async () => {
    await store(cache, WORLD_STALE, new Response('1'))
    await dropWorldSet(cache, bytes).catch(() => {})
    if (nextGen === worldGen) await cache.delete(WORLD_STALE).catch(() => {})
  })()
  const current = (purgePromise || Promise.resolve()).then(() => run, () => run)
  const tracked = current.finally(() => { if (purgePromise === tracked) purgePromise = null })
  purgePromise = tracked
  await tracked
}

/** 条件重验：没变只回 304（返回 'same'），变了且验真通过返回可存的新响应，失败返回 null。 */
async function refetch(key, cached) {
  const headers = new Headers()
  const etag = cached && cached.headers.get('etag'), modified = cached && cached.headers.get('last-modified')
  if (etag) headers.set('If-None-Match', etag)
  if (modified) headers.set('If-Modified-Since', modified)
  const response = await fetch(new Request(key, { cache: 'no-cache', headers, priority: 'low' })).catch(() => null)
  if (response && response.status === 304) return 'same'
  const pathname = new URL(key).pathname
  if (await validWorldResponse(response, pathname)) return response
  discardBody(response)
  return null
}

async function differsFromBuffer(cachedSnapshot, cachedEtag, freshEtag, freshBytes) {
  if (cachedEtag && freshEtag) return cachedEtag !== freshEtag
  const left = await cachedSnapshot.arrayBuffer()
  if (left.byteLength !== freshBytes.byteLength) return true
  const x = new Uint8Array(left), y = new Uint8Array(freshBytes)
  for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return true
  return false
}

function buildManifestResponse(bytes, source, hash) {
  const headers = new Headers(source.headers)
  if (hash) headers.set(WORLD_HASH_HEADER, hash)
  headers.delete('content-encoding')
  headers.set('content-length', String(bytes.byteLength))
  if (!headers.has('content-type')) headers.set('content-type', 'application/json; charset=utf-8')
  return new Response(bytes, { status: 200, statusText: source.statusText, headers })
}

/** 核心文件后台重验（manifest.json 已走 manifestNetworkFirst，不进此处）：每个 SW 生命周期每个文件一次，延后几秒，不和进城首屏抢带宽。 */
async function revalidateCore(key) {
  if (revalidated.has(key)) return
  revalidated.add(key)
  const gen = worldGen
  await sleep(CORE_REVALIDATE_DELAY_MS)
  if (gen !== worldGen) return
  const cache = await openWorld()
  if (!cache || gen !== worldGen) return
  const cached = await lookup(cache, key)
  if (gen !== worldGen) return
  const fresh = await refetch(key, cached)
  if (!fresh || fresh === 'same' || gen !== worldGen) return
  await storeWorld(cache, key, fresh, gen)
}

let revalidateQueue = Promise.resolve()
/** 地标静默重验：串行排队，一次只占一条连接。 */
function revalidateLater(key) {
  if (revalidated.has(key)) return revalidateQueue
  revalidated.add(key)
  revalidateQueue = revalidateQueue.then(async () => {
    const gen = worldGen
    const cache = await openWorld()
    const cached = await lookup(cache, key)
    if (!cached || gen !== worldGen) return
    const fresh = await refetch(key, cached)
    if (fresh && fresh !== 'same' && gen === worldGen) await storeWorld(cache, key, fresh, gen)
  }).catch(() => {})
  return revalidateQueue
}

const aged = (response) => {
  const at = Date.parse(response.headers.get('date') || '')
  return !Number.isFinite(at) || Date.now() - at > LANDMARK_REVALIDATE_MS
}
const bypass = (request) => request.cache === 'no-store' || request.cache === 'reload'

async function fromNetwork(event, request, cache, key, trim) {
  const gen = worldGen
  const response = await fetch(request)
  if (request.cache !== 'no-store' && cache && gen === worldGen) {
    const copy = response.clone()
    const pathname = new URL(key).pathname
    event.waitUntil((async () => {
      if (gen !== worldGen) { discardBody(copy); return }
      if (!(await validWorldResponse(copy, pathname))) { discardBody(copy); return }
      await storeWorld(cache, key, copy, gen)
      if (trim && gen === worldGen) await trimWorld()
    })())
  }
  return response
}

/** manifest.json 专用：带条件头（If-None-Match / If-Modified-Since）1.8s 全量下载+校验限时网络优先。
 *  未发版时源站回 304 秒用本地缓存；1.8s 内完成 200 下载且内容变化时立即递增代际清库，当次会话即用全套新数据；
 *  慢网（含 TTFB 快但响应体慢传）超时（>1.8s）或离线时立即回退本地缓存，不拖慢二次进城。 */
async function manifestNetworkFirst(event, request, key) {
  const cache = await openWorld()
  if (bypass(request) || !cache) return fromNetwork(event, request, cache, key, false)
  const cached = await lookup(cache, key)
  if (await lookup(cache, WORLD_STALE)) await purgeWorldGeneration(cache, await cached?.clone().arrayBuffer())
  if (!cached) return fromNetwork(event, request, cache, key, false)

  const headers = new Headers(request.headers)
  const etag = cached.headers.get('etag'), modified = cached.headers.get('last-modified')
  if (etag && !headers.has('If-None-Match')) headers.set('If-None-Match', etag)
  if (modified && !headers.has('If-Modified-Since')) headers.set('If-Modified-Since', modified)

  // 先为后台字节对比预留一份未消费快照，完整下载 + JSON 验真 + 换版判定全部包入 1.8s 竞速且仅做单次 arrayBuffer 拷贝。
  const snapshot = cached.clone()
  const check = (async () => {
    const live = await fetch(new Request(key, { cache: 'no-cache', headers })).catch(() => null)
    if (!live) return { state: 'error' }
    if (live.status === 304) return { state: 'same' }
    if (!storable(live)) return { state: 'invalid' }
    const ct = (live.headers.get('content-type') || '').toLowerCase()
    if (ct.includes('text/html')) return { state: 'invalid' }
    const rawLen = live.headers.get('content-length')
    const declared = rawLen !== null && rawLen !== '' ? Number(rawLen) : NaN
    const enc = (live.headers.get('content-encoding') || '').trim().toLowerCase()
    const unencoded = !enc || enc === 'identity'
    const bytes = await live.arrayBuffer()
    if (unencoded && Number.isFinite(declared) && declared >= 0 && bytes.byteLength !== declared) return { state: 'invalid' }
    if (!(await validWorldBytes(bytes, '/world/manifest.json'))) return { state: 'invalid' }
    const changed = await differsFromBuffer(snapshot, etag, live.headers.get('etag'), bytes).catch(() => true)
    return { state: 'fresh', bytes, source: live, changed }
  })().catch(() => ({ state: 'error' }))

  const outcome = await Promise.race([check, sleep(MANIFEST_TIMEOUT_MS).then(() => ({ state: 'timeout' }))])

  if (outcome.state === 'timeout') {
    event.waitUntil((async () => {
      const late = await check
      if (late.state !== 'fresh') return
      if (late.changed) {
        worldGen++
        revalidated.clear()
        abortWarmWorld()
        await store(cache, WORLD_STALE, new Response('1'))
      }
      await store(cache, key, buildManifestResponse(late.bytes, late.source))
    })())
    return cached
  }
  if (outcome.state !== 'fresh') return cached

  if (outcome.changed) {
    await purgeWorldGeneration(cache, outcome.bytes)
  }
  await store(cache, key, buildManifestResponse(outcome.bytes, outcome.source))
  return buildManifestResponse(outcome.bytes, outcome.source)
}

/** 页面按内容哈希点名的 manifest（IDOK-520）：一律存在 /world/manifest.json 名下并记下哈希。哈希一致就是同一份，不用联网；
 *  换包时只保留新清单证明内容未变的世界文件。取不到时页面可退回不带哈希的名字。 */
async function hashedManifest(request, hash) {
  const cache = await openWorld()
  if (!cache || bypass(request)) return fetch(request)
  const stale = await lookup(cache, WORLD_STALE)
  const key = self.location.origin + MANIFEST_KEY
  const cached = await lookup(cache, key)
  if (cached && cached.headers.get(WORLD_HASH_HEADER) === hash) {
    if (stale) await purgeWorldGeneration(cache, await cached.clone().arrayBuffer())
    return cached
  }
  const live = await fetch(request)
  if (!(await validWorldResponse(live, MANIFEST_KEY))) return live
  const bytes = await live.arrayBuffer()
  if (cached || stale) await purgeWorldGeneration(cache, bytes)
  await store(cache, key, buildManifestResponse(bytes, live, hash))
  return buildManifestResponse(bytes, live, hash)
}

async function staleWhileRevalidate(event, request, key) {
  const named = HASHED_MANIFEST.exec(new URL(key).pathname)
  if (named) return hashedManifest(request, named[1])
  if (key.endsWith('/world/manifest.json')) return manifestNetworkFirst(event, request, key)
  const cache = await openWorld()
  if (bypass(request)) return fromNetwork(event, request, cache, key, false)
  const hit = await lookup(cache, key)
  if (hit) { event.waitUntil(revalidateCore(key).catch(() => {})); return hit }
  return fromNetwork(event, request, cache, key, false)
}

async function cacheFirst(event, request, key, kind) {
  const cache = await openWorld()
  if (bypass(request)) return fromNetwork(event, request, cache, key, true)
  const hit = await lookup(cache, key)
  if (hit) {
    if (kind === 'landmark' && aged(hit)) event.waitUntil(revalidateLater(key))
    return hit
  }
  return fromNetwork(event, request, cache, key, true)
}

/** 页面进城可操作后发 'warm-world'：补齐已加载资源与 WORLD_PRECACHE 里缺的条目，并发 2、低优先级，已有的不重下。
 *  一旦发生新的页面导航，立即通过 AbortController 中止飞行中的预热 fetch，绝不与新会话首屏争抢同源连接池。 */
function warmWorld(extra = []) {
  abortWarmWorld()
  const epoch = warmEpoch
  const controller = new AbortController()
  warmController = controller
  const safeExtra = extra.filter(p => typeof p === 'string' && worldKind(p) !== null).slice(0, 64)
  const targets = [...new Set([...safeExtra, ...WORLD_LIST])]
  const run = async () => {
    if (epoch !== warmEpoch || controller.signal.aborted) return
    const gen = worldGen
    const cache = await openWorld()
    if (!cache || gen !== worldGen) return
    await pool(targets, 2, async (path) => {
      if (epoch !== warmEpoch || controller.signal.aborted || gen !== worldGen) return
      const key = self.location.origin + path
      if (await lookup(cache, key)) return
      const hash = path === MANIFEST_KEY ? WORLD_MANIFEST : ''
      const source = hash ? key.replace(/\.json$/, `.${hash}.json`) : key
      const response = await fetch(new Request(source, { priority: 'low', signal: controller.signal }))
      if (epoch !== warmEpoch || controller.signal.aborted || gen !== worldGen) { discardBody(response); return }
      if (await validWorldResponse(response, path)) await storeWorld(cache, key, hash ? buildManifestResponse(await response.arrayBuffer(), response, hash) : response, gen)
      else discardBody(response)
    })
    if (epoch === warmEpoch && !controller.signal.aborted && gen === worldGen) await trimWorld()
  }
  warming = (warming || Promise.resolve()).then(run, run).catch(() => {}).finally(() => {
    if (warmController === controller) warmController = null
  })
  return warming
}

self.addEventListener('fetch', (event) => {
  const request = event.request
  if (request.method !== 'GET') return
  const url = new URL(request.url)
  if (url.origin !== self.location.origin) return
  if (url.pathname.startsWith('/api/')) return

  if (request.mode === 'navigate') {
    abortWarmWorld()
    event.respondWith((async () => {
      const cache = await caches.open(VERSION).catch(() => null)
      // 缓存键用 origin+pathname：分享链接的 ?code= 之类不会每条都占一个缓存条目
      const key = url.origin + url.pathname
      const network = fetch(request).then((response) => {
        // 按路径存：/backpack.html 的响应不能覆盖 /index.html
        if (response.ok && cache) cache.put(key, response.clone()).catch(() => {})
        return response
      })
      const cached = async () => {
        for (const candidate of fallbackCandidates(url)) {
          const hit = await cache?.match(candidate, { ignoreSearch: true }).catch(() => undefined)
          if (hit) return hit
        }
        return null
      }
      try {
        const response = await Promise.race([
          network,
          new Promise((resolve) => setTimeout(() => resolve(null), NAV_TIMEOUT_MS)),
        ])
        if (response && response.status < 500) return response
        // 5xx 或超时：有缓存用缓存；没缓存就等原请求，不返回断网页
        const hit = await cached()
        if (hit) { event.waitUntil(network.catch(() => {})); return hit }
        const late = await network.catch(() => null)
        return late || hit || Response.error()
      } catch {
        return (await cached()) || Response.error()
      }
    })())
    return
  }

  const kind = worldKind(url.pathname)
  if (kind) {
    if (request.headers.has('range')) return
    // 键用 origin+pathname：同一文件带不带查询串都是同一份
    const key = url.origin + url.pathname
    event.respondWith(kind === 'core' ? staleWhileRevalidate(event, request, key) : cacheFirst(event, request, key, kind))
    return
  }

  if (isCacheFirst(url.pathname)) {
    event.respondWith((async () => {
      const cache = await caches.open(VERSION).catch(() => null)
      const hit = await lookup(cache, request)
      if (hit) return hit
      const response = await fetchShell(request)
      if (response.ok && cache) cache.put(request, response.clone()).catch(() => {})
      return response
    })())
  }
  // 其余（贴图、头像等）：直连网络，不缓存
})
