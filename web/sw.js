/* 网上桂林 · PWA 预缓存 + 世界数据缓存
 *
 * 外壳（VERSION 缓存，随构建换代）：
 *   - 只预缓存构建产物（/assets/ 哈希文件 + 4 个入口 HTML + 图标 + manifest）
 *   - 导航：网络优先；5xx 或超时且有缓存时用缓存；缓存键就是请求本身
 *   - 缓存优先只用于 /assets/ 与固定图标，其它非世界资源一律直连网络（避免把不带哈希的图冻住）
 *   - /api/* 永不缓存
 * 世界（WORLD_CACHE，跨构建保留，IDOK-495）：
 *   - 核心世界文件（/world/manifest.json、opening.bin、overview*、peaks-far.bin，及 WORLD_PRECACHE 里的 /world/ 项）：
 *     stale-while-revalidate。命中立即返回，约 3 s 后在后台带 ETag / Last-Modified 条件头重验（没变只回 304）。
 *   - 地标 /landmarks/*.glb|json：缓存优先；存了超过 6 h 的在后台串行静默重验。非核心地标按 FIFO 限条数。
 *   - 街区瓦片 /world/*.glc：缓存优先，FIFO 上限约 80 块。
 *   - 文件名不带内容哈希，瓦片 / 地标和 manifest.json 成套生成：重验发现 manifest 变了，只记一个标记，
 *     下一次有页面取 manifest 时（新会话，瓦片请求都在它之后）先清掉缓存里的瓦片与地标——当次会话不换血。
 *   - 只存 200 / basic 的完整响应；带 Range 的请求、显式 no-store / reload 的请求不读缓存。
 *   - 进城可操作后页面发 'warm-world'：以并发 2、低优先级补齐 WORLD_PRECACHE 里缺的条目。
 * BUILD 由 vite 插件在打包时替换为当次提交 sha；PRECACHE / WORLD_PRECACHE 同时内联。
 */
const BUILD = '__BUILD__'
const VERSION = 'glol-' + BUILD
const WORLD_CACHE = 'glol-world-v1'
// 清单由构建时内联进来（与 sw.js 同版本，天然一致）；留一个空数组回退给老构建
const PRECACHE = /*__PRECACHE__*/[]
const WORLD_PRECACHE = /*__WORLD_PRECACHE__*/[]
const NAV_TIMEOUT_MS = 3000
const CONCURRENCY = 4
const CACHE_FIRST = [/^\/assets\//, /^\/(?:favicon-32\.png|apple-touch-icon\.png|manifest\.webmanifest)$/]

const WORLD_LIST = Array.isArray(WORLD_PRECACHE) ? WORLD_PRECACHE : []
const PINNED = new Set(WORLD_LIST)
const WORLD_CORE = /^(?:\/world\/(?:manifest\.json|opening\.bin|peaks[^/]*\.bin|overview[^/]*|underlay[^/]*)|\/city-upgrade\/index\.json)$/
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
    if (pathname.endsWith('.json')) {
      const parsed = JSON.parse(new TextDecoder().decode(buf))
      if (!parsed || typeof parsed !== 'object') return false
      if (pathname.endsWith('/manifest.json') && (!Array.isArray(parsed.chunks) || typeof parsed.version !== 'number')) return false
      return true
    }
    if (buf.byteLength < 16) return false
    const head = new Uint8Array(buf, 0, 4)
    if (pathname.endsWith('.glc')) {
      const isGzip = head[0] === 0x1f && head[1] === 0x8b
      const isGl04 = head[0] === 0x47 && head[1] === 0x4c && head[2] === 0x30 && head[3] === 0x34
      return isGzip || isGl04
    }
    if (pathname.endsWith('.glb')) {
      return head[0] === 0x67 && head[1] === 0x6c && head[2] === 0x54 && head[3] === 0x46
    }
    return true
  } catch {
    return false
  }
}
// 缓存层出任何错（隐私模式、配额）都退回纯网络，绝不因为缓存让页面拿到网络错误
const openWorld = () => caches.open(WORLD_CACHE).catch(() => null)
const lookup = (cache, key) => cache ? cache.match(key).catch(() => undefined) : Promise.resolve(undefined)
const store = (cache, key, response) => cache ? cache.put(key, response).catch(() => {}) : Promise.resolve()

/** 从任意已有缓存复用同一 URL，避免每次发版重下没变的文件 */
const reuse = (url) => caches.match(url, { ignoreSearch: false })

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

/** 清掉与 manifest 成套生成的全部世界二进制、分片与地标（包括 peaks-far.bin / overview* / opening.bin / city-upgrade，避免偏移错位）。 */
async function dropWorldSet(cache) {
  const keys = await cache.keys()
  await Promise.all(keys.map((request) => {
    const path = new URL(request.url).pathname
    return (path === '/world/manifest.json' || path === WORLD_STALE) ? undefined : cache.delete(request)
  }))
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
  return (await validWorldResponse(response, pathname)) ? response : null
}

async function differs(cached, fresh) {
  const a = cached.headers.get('etag'), b = fresh.headers.get('etag')
  if (a && b) return a !== b
  const [left, right] = await Promise.all([cached.arrayBuffer(), fresh.arrayBuffer()])
  if (left.byteLength !== right.byteLength) return true
  const x = new Uint8Array(left), y = new Uint8Array(right)
  for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return true
  return false
}

const revalidated = new Set()
/** 核心文件后台重验（manifest.json 已走 manifestNetworkFirst，不进此处）：每个 SW 生命周期每个文件一次，延后几秒，不和进城首屏抢带宽。 */
async function revalidateCore(key) {
  if (revalidated.has(key)) return
  revalidated.add(key)
  await sleep(CORE_REVALIDATE_DELAY_MS)
  const cache = await openWorld()
  if (!cache) return
  const cached = await lookup(cache, key)
  const fresh = await refetch(key, cached)
  if (!fresh || fresh === 'same') return
  await store(cache, key, fresh)
}

let revalidateQueue = Promise.resolve()
/** 地标静默重验：串行排队，一次只占一条连接。 */
function revalidateLater(key) {
  if (revalidated.has(key)) return revalidateQueue
  revalidated.add(key)
  revalidateQueue = revalidateQueue.then(async () => {
    const cache = await openWorld()
    const cached = await lookup(cache, key)
    if (!cached) return
    const fresh = await refetch(key, cached)
    if (fresh && fresh !== 'same') await store(cache, key, fresh)
  }).catch(() => {})
  return revalidateQueue
}

const aged = (response) => {
  const at = Date.parse(response.headers.get('date') || '')
  return !Number.isFinite(at) || Date.now() - at > LANDMARK_REVALIDATE_MS
}
const bypass = (request) => request.cache === 'no-store' || request.cache === 'reload'

async function fromNetwork(event, request, cache, key, trim) {
  const response = await fetch(request)
  if (request.cache !== 'no-store' && cache) {
    const copy = response.clone()
    const pathname = new URL(key).pathname
    event.waitUntil((async () => {
      if (!(await validWorldResponse(copy, pathname))) return
      await store(cache, key, copy)
      if (trim) await trimWorld()
    })())
  }
  return response
}

/** manifest.json 专用：带条件头（If-None-Match / If-Modified-Since）短超时网络优先。
 *  未发版时源站回 304 秒用本地缓存；刚发版回 200 时先立标记并清掉旧瓦片/地标，当次会话即用全套新数据；
 *  慢网超时（>1.8s）或离线时立即回退本地缓存，不拖慢二次进城。 */
async function manifestNetworkFirst(event, request, key) {
  const cache = await openWorld()
  if (bypass(request) || !cache) return fromNetwork(event, request, cache, key, false)
  if (await lookup(cache, WORLD_STALE)) {
    await dropWorldSet(cache).catch(() => {})
    await cache.delete(WORLD_STALE).catch(() => {})
  }
  const cached = await lookup(cache, key)
  if (!cached) return fromNetwork(event, request, cache, key, false)

  const headers = new Headers(request.headers)
  const etag = cached.headers.get('etag'), modified = cached.headers.get('last-modified')
  if (etag && !headers.has('If-None-Match')) headers.set('If-None-Match', etag)
  if (modified && !headers.has('If-Modified-Since')) headers.set('If-Modified-Since', modified)

  const check = fetch(new Request(key, { cache: 'no-cache', headers })).catch(() => null)
  const live = await Promise.race([check, sleep(MANIFEST_TIMEOUT_MS).then(() => 'timeout')])

  if (live === 'timeout') {
    // 必须在把 cached 的响应流交给页面之前先 clone 一份供后台对比，否则流消费后 cached.clone() 会同步抛 TypeError
    const snapshot = cached.clone()
    event.waitUntil((async () => {
      const late = await check
      if (!late || late.status === 304) return
      if (!(await validWorldResponse(late, '/world/manifest.json'))) return
      const changed = await differs(snapshot, late.clone()).catch(() => true)
      if (changed) await store(cache, WORLD_STALE, new Response('1'))
      await store(cache, key, late)
    })())
    return cached
  }
  if (!live || live.status === 304) return cached
  if (!(await validWorldResponse(live, '/world/manifest.json'))) return cached

  const changed = await differs(cached.clone(), live.clone()).catch(() => true)
  if (changed) {
    await store(cache, WORLD_STALE, new Response('1'))
    await dropWorldSet(cache).catch(() => {})
    await store(cache, key, live.clone())
    await cache.delete(WORLD_STALE).catch(() => {})
  } else {
    await store(cache, key, live.clone())
  }
  return live
}

async function staleWhileRevalidate(event, request, key) {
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

let warming = null, warmEpoch = 0
/** 页面进城可操作后发 'warm-world'：补齐已加载资源与 WORLD_PRECACHE 里缺的条目，并发 2、低优先级，已有的不重下。
 *  一旦发生新的页面导航（warmEpoch 递增），立即停止旧预热，绝不与新会话首屏争抢同源连接池。 */
function warmWorld(extra = []) {
  const epoch = ++warmEpoch
  const safeExtra = extra.filter(p => typeof p === 'string' && worldKind(p) !== null).slice(0, 64)
  const targets = [...new Set([...safeExtra, ...WORLD_LIST])]
  const run = async () => {
    if (epoch !== warmEpoch) return
    const cache = await openWorld()
    if (!cache) return
    await pool(targets, 2, async (path) => {
      if (epoch !== warmEpoch) return
      const key = self.location.origin + path
      if (await lookup(cache, key)) return
      const response = await fetch(new Request(key, { priority: 'low' }))
      if (epoch !== warmEpoch) return
      if (await validWorldResponse(response, path)) await store(cache, key, response)
    })
    if (epoch === warmEpoch) await trimWorld()
  }
  warming = (warming || Promise.resolve()).then(run, run).catch(() => {})
  return warming
}

self.addEventListener('fetch', (event) => {
  const request = event.request
  if (request.method !== 'GET') return
  const url = new URL(request.url)
  if (url.origin !== self.location.origin) return
  if (url.pathname.startsWith('/api/')) return

  if (request.mode === 'navigate') {
    warmEpoch++
    event.respondWith((async () => {
      const cache = await caches.open(VERSION)
      // 缓存键用 origin+pathname：分享链接的 ?code= 之类不会每条都占一个缓存条目
      const key = url.origin + url.pathname
      const network = fetch(request).then((response) => {
        // 按路径存：/backpack.html 的响应不能覆盖 /index.html
        if (response.ok) cache.put(key, response.clone()).catch(() => {})
        return response
      })
      const cached = async () => {
        for (const candidate of fallbackCandidates(url)) {
          const hit = await cache.match(candidate, { ignoreSearch: true })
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
      const cache = await caches.open(VERSION)
      const hit = await cache.match(request)
      if (hit) return hit
      const response = await fetch(request)
      if (response.ok) cache.put(request, response.clone()).catch(() => {})
      return response
    })())
  }
  // 其余（贴图、头像等）：直连网络，不缓存
})
