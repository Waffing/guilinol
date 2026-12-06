import {defineConfig, type Plugin} from 'vite'
import {copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, symlinkSync, writeFileSync} from 'node:fs'
import {createHash} from 'node:crypto'
import {execFileSync} from 'node:child_process'
import {dirname, join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {sentryVitePlugin} from '@sentry/vite-plugin'
import {DEEP_LINK_KEYS} from './src/deeplink'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
let pwaBuildFailed = false
// 版本号 = package.json 的三段 + 构建时刻（北京时间 YYMMDDHH），例如 0.1.0.26121719。
// 每次发版都是新构建，第四段随之自动变化；页面（首页角标、关于、错误页）显示的都是这个完整版本号。
const builtAt = new Date()
const buildStamp = (() => {
  const part = Object.fromEntries(new Intl.DateTimeFormat('en-GB', {timeZone: 'Asia/Shanghai', year: '2-digit', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23'})
    .formatToParts(builtAt).map(({type, value}) => [type, value]))
  return `${part.year}${part.month}${part.day}${part.hour}`
})()
const version = `${JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version as string}.${buildStamp}`
const buildSha=()=>execFileSync('git',['rev-parse','HEAD'],{cwd:root,encoding:'utf8'}).trim()

// Source map 上传只在 CI 里做：有 SENTRY_AUTH_TOKEN 才开，避免把 .map 公开发到 dist/。
// release 必须和前端 SDK 里的 release（__BUILD_SHA__）一致，否则栈对不上。
// 不直接引用 process：这个配置文件在 web 的 tsconfig 下没有 node 类型。
const env = ((globalThis as {process?: {env?: Record<string, string | undefined>}}).process?.env) ?? {}
const sentryAuthToken = env.SENTRY_AUTH_TOKEN
const sentryUpload = Boolean(sentryAuthToken)

function sentrySourcemaps(): Plugin[] {
  if (!sentryUpload) return []
  return [sentryVitePlugin({
    org: env.SENTRY_ORG || 'hellofhz',
    project: env.SENTRY_PROJECT || 'guilinol-frontend',
    authToken: sentryAuthToken,
    release: {name: buildSha()},
    // 只上传 dist 里的产物；传完删掉 .map，CDN 上不留源码
    // assets 必须是 glob：传目录字符串会匹配不到任何文件，上传静默变成 no-op
    sourcemaps: {assets: [join(root, 'dist/**')], filesToDeleteAfterUpload: [join(root, 'dist/**/*.map')]},
    telemetry: false,
  }) as unknown as Plugin]
}

/** IDOK-707: the CDN ignores query strings and some nodes keep old files after a purge, so a release could pair new code
 *  with a landmark from days earlier. Landmark requests carry the content hash in the path instead. */
const landmarkHashes: Record<string, string> = Object.fromEntries(
  (existsSync(join(root, 'public/landmarks')) ? readdirSync(join(root, 'public/landmarks')) : [])
    .filter(name => name.endsWith('.glb'))
    .map(name => [name.slice(0, -4), createHash('sha256').update(readFileSync(join(root, 'public/landmarks', name))).digest('hex').slice(0, 12)]))

/** dist/landmarks/<id>.<hash>.glb. The plain names stay for pages opened before the release. */
function landmarkFiles(): Plugin {
  return {
    name: 'landmark-files',
    apply: 'build',
    closeBundle() {
      const dir = join(root, 'dist/landmarks')
      if (pwaBuildFailed || !existsSync(dir)) return
      for (const [id, hash] of Object.entries(landmarkHashes)) {
        const link = join(dir, `${id}.${hash}.glb`)
        if (existsSync(link)) continue
        try { symlinkSync(`${id}.glb`, link) } catch { copyFileSync(join(dir, id + '.glb'), link) }
      }
    },
  }
}

function rapierExternalWasm(): Plugin {
  const inlineBase64 = /oC\.toByteArray\("AGFzbQE[A-Za-z0-9+/=]+"\)(?:\.buffer)?/
  const loaderPath = join(root, 'web/src/ui/rapier-recovery.ts').replace(/\\/g, '/')
  return {
    name: 'rapier-external-wasm',
    enforce: 'pre',
    transform(code, id) {
      if (!id.includes('rapier3d-compat') || !id.endsWith('rapier.mjs')) return null
      if (!inlineBase64.test(code)) return null
      return {
        code:
          `import __rapierWasmUrl from './rapier_wasm3d_bg.wasm?url';\n` +
          `import { loadRapierWasm as __loadRapierWasm } from ${JSON.stringify(loaderPath)};\n` +
          code.replace(inlineBase64, '(yield __loadRapierWasm(__rapierWasmUrl))'),
        map: null,
      }
    },
  }
}

// 旧浏览器补丁：必须在所有 module 之前执行，所以注入 <head> 最前，而不是靠 import 顺序
// IDOK-495: landmarks around the usual landings (plaza, gate, 正阳 / 东西巷 / 王城 / 十字街 / 两江四湖) the SW keeps
// across builds. wangcheng_market (~10 MB) stays on-demand; anything over the cap is skipped too.
const CORE_LANDMARKS = ['central_square','jingjiang','zhengyang','dongxixiang','wangcheng_mall','zhongshan_road','zhengyang_clock',
  'shizijie','xiaoyao_tower','jiefang_bridge','shanhu_pagodas','duxiu','gunanmen']
const CORE_LANDMARK_MAX_BYTES = 2.5 * 1048576

/** World files sw.js keeps in WORLD_CACHE and warms after the player can move ('warm-world'), by category. */
function worldPrecache() {
  const core = ['/world/manifest.json', '/world/opening.bin']
  if (existsSync(join(root, 'public/city-upgrade/index.json'))) core.push('/city-upgrade/index.json')
  const tiles: string[] = []
  const landmarkIds = new Set<string>(CORE_LANDMARKS)
  const manifest = join(root, 'public/world/manifest.json')
  if (existsSync(manifest)) {
    try {
      // Same set the world-preloads plugin hands the browser for the no-opening path, plus physics heights & spawn-ring tiles.
      const world = JSON.parse(readFileSync(manifest, 'utf8'))
      for (const file of [world.overview?.texture?.file, world.overview?.heights?.file,
        world.overview?.packedUnderlay?.file ?? world.overview?.underlay?.file,
        world.peaks?.sectorSize ? 'peaks-far.bin' : world.peaks?.file])
        if (typeof file === 'string' && file) core.push('/world/' + file)
      const spawns = [{x: -844, z: 208}, {x: -588, z: -212}]
      for (const t of world.chunks ?? []) {
        if (typeof t?.file !== 'string') continue
        const hit = spawns.some(s => {
          const dx = Math.max(t.x - s.x, 0, s.x - (t.x + 256))
          const dz = Math.max(t.z - s.z, 0, s.z - (t.z + 256))
          return Math.hypot(t.x + 128 - s.x, t.z + 128 - s.z) <= 384 || Math.hypot(dx, dz) <= 80
        })
        if (hit) tiles.push('/world/' + t.file)
      }
      // Include every collision support landmark around the two core spawns (within the per-file size cap).
      for (const entry of world.landmarks ?? []) {
        if (entry?.collision === 'none' || typeof entry?.id !== 'string' || !Array.isArray(entry.sphere) || !Array.isArray(entry.position)) continue
        const [cx, , cz, r] = entry.sphere
        const a = (Number(entry.rotation) || 0) * Math.PI / 180
        const ex = entry.position[0] + cx * Math.cos(a) + cz * Math.sin(a)
        const ez = entry.position[2] - cx * Math.sin(a) + cz * Math.cos(a)
        if (spawns.some(s => Math.hypot(ex - s.x, ez - s.z) <= r + 128)) landmarkIds.add(entry.id)
      }
    } catch { /* unreadable manifest: keep the two fixed files */ }
  }
  const landmarks: string[] = []
  for (const id of landmarkIds) {
    const glb = join(root, 'public/landmarks', id + '.glb')
    if (!existsSync(glb) || statSync(glb).size > CORE_LANDMARK_MAX_BYTES) continue
    landmarks.push(`/landmarks/${id}.${landmarkHashes[id]}.glb`)
    if (existsSync(join(root, 'public/landmarks', id + '.json'))) landmarks.push(`/landmarks/${id}.json`)
  }
  return {core: [...new Set(core)], tiles: [...new Set(tiles)], landmarks}
}

function legacyPolyfills(): Plugin {
  const sha = buildSha()
  return {
    name: 'legacy-polyfills',
    transformIndexHtml() {
      return [{ tag: 'script', attrs: { src: `/polyfills/${sha}.js` }, injectTo: 'head-prepend' }]
    },
    closeBundle() {
      if (pwaBuildFailed) return
      const dist = join(root, 'dist')
      mkdirSync(join(dist, 'polyfills'), { recursive: true })
      writeFileSync(join(dist, 'polyfills', sha + '.js'), readFileSync(join(root, 'web/polyfills.js'), 'utf8'))
    },
  }
}

export default defineConfig(({command}) => ({
  publicDir: '../public',
  plugins: [legacyPolyfills(), landmarkFiles(), rapierExternalWasm(), {name:'world-preloads',transformIndexHtml:{order:'post',handler(html,ctx){
    if(ctx.filename!==join(root,'web/index.html'))return html
    const syncedHtml=html.replace(/\/\*__DEEP_LINK_KEYS__\*\/\[[^\]]*\]/,`/*__DEEP_LINK_KEYS__*/${JSON.stringify(DEEP_LINK_KEYS)}`)
    const chunks=Object.values(ctx.bundle??{}).filter(chunk=>chunk.type==='chunk')
    const main=chunks.find(chunk=>chunk.facadeModuleId?.endsWith('/src/main.ts'))
    const sizes:Record<string,number>={}
    function collect(file:string){const chunk=chunks.find(item=>item.fileName===file);if(!chunk||sizes[file])return
      sizes[file]=Buffer.byteLength(chunk.code);chunk.imports.forEach(collect)}
    if(main)collect(main.fileName)
    const engine={tag:'meta',attrs:{name:'engine-chunks',content:JSON.stringify(sizes)}}
    if(existsSync(join(root,'public/world/opening.bin')))return {html:syncedHtml,tags:[engine,
      {tag:'link',attrs:{rel:'preload',as:'fetch',crossorigin:'',href:'./world/opening.bin',id:'opening-terrain'}},
    ]}
    const file=join(root,'public/world/manifest.json')
    if(!existsSync(file))return syncedHtml
    const world=JSON.parse(readFileSync(file,'utf8'))
    const files=['manifest.json',world.overview.texture.file,world.overview.packedUnderlay?.file??world.overview.underlay.file,
      world.peaks.sectorSize?'peaks-far.bin':world.peaks.file]
    return {html:syncedHtml,tags:[engine,...files.map(asset=>({tag:'link',attrs:{rel:'preload',as:'fetch',crossorigin:'',href:'./world/'+asset}}))]}
  }}}, {name:'deploy-version',configureServer(server){
    server.middlewares.use('/version.json',(_request,response)=>{response.setHeader('Content-Type','application/json');response.end(JSON.stringify({sha:buildSha()}))})
  }, generateBundle(){
    const sha = buildSha()
    this.emitFile({type:'asset',fileName:'version.json',source:JSON.stringify({sha,version})})
  }}, {name:'pwa-precache',apply:'build',buildEnd(error){pwaBuildFailed=Boolean(error)},closeBundle(){
    // 打包完成后扫 dist 目录生成清单：HTML 页面在 Vite 的 generateBundle 之后才落盘，
    // 在 generateBundle 里扫 bundle 会漏掉所有 .html，导致离线时无页面可回落。
    const dist = join(root,'dist')
    if(pwaBuildFailed || !existsSync(dist))return
    const sha = buildSha()
    // 只收 /assets/（带哈希）+ 4 个入口页 + 3 个固定图标；
    // public/ 下的贴图、city-upgrade、smoke 等不带哈希，收进来只会白下白占空间。
    const entries = new Set(['/index.html','/admin/index.html','/id.html','/backpack.html',
      '/manifest.webmanifest','/favicon-32.png','/apple-touch-icon.png'])
    const walk = (dir: string, prefix = ''): string[] => readdirSync(dir,{withFileTypes:true}).flatMap(entry => {
      const rel = prefix ? prefix + '/' + entry.name : entry.name
      if(entry.isDirectory()) return entry.name === 'assets' ? walk(join(dir,entry.name), rel) : []
      // /assets/ 下全部收（带内容哈希）；根目录只收白名单
      return (rel.startsWith('assets/') || entries.has('/' + rel)) ? ['/' + rel] : []
    })
    const files = [...new Set([...walk(dist), ...entries])]
    // 世界数据单列（IDOK-495）：不进安装期预缓存，由 SW 的 WORLD_CACHE 跨构建保留、进城后低优先级补齐。
    const world = worldPrecache(), worldFiles = [...world.core, ...world.tiles, ...world.landmarks]
    writeFileSync(join(dist,'precache-manifest.json'), JSON.stringify({build:sha,files,
      world:{core:world.core,tiles:world.tiles,landmarks:world.landmarks},counts:{shell:files.length,world:worldFiles.length}}))
    const source = readFileSync(join(root,'web/sw.js'),'utf8')
      .replace('__BUILD__', sha)
      // 清单内联：避免再发一次 /precache-manifest.json 请求（CDN 会缓存它，导致旧 SW 拿到新清单 → 404）
      .replace('/*__PRECACHE__*/[]', JSON.stringify(files))
      .replace('/*__WORLD_PRECACHE__*/[]', JSON.stringify(worldFiles))
    // 关键：文件名不带 .js —— CDN 对 js|css|… 配了 365 天缓存且忽略 Cache-Control，
    // 放在根上会导致 SW 永远不更新。放在 /sw/<sha> 既不命中后缀规则，URL 又天然随版本变化。
    mkdirSync(join(dist,'sw'),{recursive:true})
    writeFileSync(join(dist,'sw',sha), source)
    writeFileSync(join(dist,'sw-kill'), readFileSync(join(root,'web/sw-kill.js'),'utf8'))
  }}, {name:'error-pages',generateBundle(){
    // IDOK-420: self-contained error pages, copied byte-for-byte (no Vite HTML transform) to dist/errors/.
    // Edit via scripts/build-error-pages.mjs; the CDN copy is pushed from the ops repo.
    const dir=join(root,'web/errors')
    for(const file of readdirSync(dir).filter(name=>name.endsWith('.html')))
      this.emitFile({type:'asset',fileName:'errors/'+file,source:readFileSync(join(dir,file),'utf8').replace(/(网上桂林 · v)[0-9.]+(?=<\/footer>)/,'$1'+version)})
  }}, ...sentrySourcemaps()],
  optimizeDeps: {exclude: ['@dimforge/rapier3d-compat']},
  build: {outDir: '../dist', emptyOutDir: true, sourcemap: sentryUpload ? 'hidden' as const : false, rollupOptions: {input: {
    index: join(root,'web/index.html'), admin: join(root,'web/admin/index.html'),
    citizen: join(root,'web/id.html'), backpack: join(root,'web/backpack.html'),
  }}},
  define: {
    __LANDMARK_HASHES__: JSON.stringify(command === 'build' ? landmarkHashes : {}),
    __APP_VERSION__: JSON.stringify(version),
    __BUILD_TIME__: JSON.stringify(builtAt.toISOString()),
    // IDOK-204: the page compares this with /version.json to notice it is running a build that has since been replaced.
    __BUILD_SHA__: JSON.stringify((()=>{try{return buildSha()}catch{return ''}})()),
  },
}))
