// IDOK-501 存档点坐标可落地检查（评审意见 5）：每个存档点都必须真的能站人。
// 用真浏览器的生产代码逐个「落地」验证，判定与玩家实际一致：
//   1. walker.enter() 成功（不落水、不进建筑、不贴墙、有可站支撑面）；
//   2. 落地后与给定坐标的水平距离 < 3 m（说明坐标本身就在可站面附近，不是靠搜索硬凑）。
// 运行：node scripts/check-checkpoint-spawn.mjs   （先 npm run build）
import {chromium} from 'playwright'
import {preview} from 'vite'
import {telemetryPreview} from './telemetry-preview.mjs'

const MAX_OFFSET = 3

const server = await preview({
  plugins: [telemetryPreview],
  root: 'web',
  configFile: 'web/vite.config.ts',
  preview: {host: '127.0.0.1', port: 0},
})
const BASE = `http://127.0.0.1:${server.httpServer.address().port}`
const {checkpoints} = await import('../web/src/game/checkpoints.ts')

const browser = await chromium.launch({
  args: ['--use-angle=swiftshader', '--ignore-gpu-blocklist', '--enable-unsafe-swiftshader'],
})
let failed = 0
const failures = []
const skipped = []
try {
  const page = await browser.newPage({viewport: {width: 640, height: 360}})
  page.on('pageerror', e => failures.push(`pageerror: ${e}`))
  // verify 模式：固定光照、跳过引导，且暴露 viewer.walk.enter 供脚本逐个落地。
  await page.goto(`${BASE}/?verify&mode=walk&flow=0`, {waitUntil: 'domcontentloaded', timeout: 180000})
  await page.waitForFunction(() => window.viewer?.walk?.active, null, {timeout: 240000})
  await page.waitForFunction(() => !document.querySelector('.ld-veil.busy'), null, {timeout: 120000}).catch(() => {})

  for (const point of checkpoints) {
    // 只验证「当前世界包里真的存在地面瓦片」的点：开发包（`npm run world:dev`）只有市中心 325 块，
    // 其余点没有地形可落，判失败没有意义 —— 明确跳过并报出来。
    // 用 3×3 邻域判断：只覆盖到一半的边界瓦片，落地会退到几百米外，那是包边界效应，不是坐标错。
    const outside = await page.evaluate(({x, z}) => {
      const m = window.viewer?.manifest
      if (!m) return true
      const size = m.chunkSize ?? 256
      const cx = Math.floor(x / size) * size
      const cz = Math.floor(z / size) * size
      const have = new Set((m.chunks ?? []).map(t => `${t.x},${t.z}`))
      for (let dx = -1; dx <= 1; dx++) {
        for (let dz = -1; dz <= 1; dz++) {
          if (!have.has(`${cx + dx * size},${cz + dz * size}`)) return true
        }
      }
      return false
    }, {x: point.x, z: point.z})
    if (outside) {
      skipped.push(point.id)
      console.log(`SKIP ${point.id} (${point.name}) — 不在当前世界包范围内`)
      continue
    }
    const result = await page.evaluate(
      async ({x, z, yaw}) => {
        const walk = window.viewer?.walk
        if (!walk) return {ok: false, reason: 'walker 不可用'}
        try {
          // 先离开步行态（保持 walker 模块），再在目标点重新 enter —— 和玩家传送/复位同一条路径。
          walk.leave?.()
          await new Promise(r => setTimeout(r, 60))
          const ok = await walk.enter(x, z, yaw ?? 0, 'checkpoint-probe')
          if (!ok) return {ok: false, reason: walk.lastEnterFailure?.() ?? 'enter 返回 false'}
          const p = walk.position
          return {ok: true, dx: p.x - x, dz: p.z - z}
        } catch (error) {
          return {ok: false, reason: String(error?.message ?? error)}
        }
      },
      {x: point.x, z: point.z, yaw: point.yaw},
    )
    if (!result.ok) {
      failed++
      failures.push(`${point.id} (${point.name}) @ ${point.x},${point.z} — ${result.reason}`)
      console.log(`FAIL ${point.id} (${point.name}) — ${result.reason}`)
      continue
    }
    const offset = Math.hypot(result.dx, result.dz)
    if (offset > MAX_OFFSET) {
      failed++
      failures.push(`${point.id} (${point.name}) 偏移 ${offset.toFixed(2)} m > ${MAX_OFFSET} m`)
      console.log(`FAIL ${point.id} (${point.name}) 偏移 ${offset.toFixed(2)} m（上限 ${MAX_OFFSET}）`)
    } else {
      console.log(`PASS ${point.id} (${point.name}) 偏移 ${offset.toFixed(2)} m`)
    }
  }
} finally {
  await browser.close()
  await new Promise(resolve => server.httpServer.close(resolve))
}

const checked = checkpoints.length - skipped.length
console.log(`\n${checked - failed}/${checked} 个存档点可落地${skipped.length ? `（跳过 ${skipped.length} 个不在世界包范围内）` : ''}`)
if (failed) {
  console.log('RESULT failed')
  for (const line of failures) console.log('  ' + line)
  process.exit(1)
}
// 只验了一部分时明确标出来，避免让人误以为全城 55 个都跑过。
console.log(skipped.length ? 'RESULT ok（部分验证：开发世界包只覆盖市中心）' : 'RESULT ok')
