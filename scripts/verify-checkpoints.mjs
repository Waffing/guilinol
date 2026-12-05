// IDOK-501 存档点系统无头验收（真浏览器跑生产代码，vite preview + dist 世界包）。
// 覆盖：走近石碑自动记录 → 面板 → 「回」经合法通道 → 复位（300 m 内/外）→ 重进落坐标 →
//       联机面板远近禁用 → 删除留墓碑 → 手机档入口。关键结论都断言**落地坐标**，不是只看存档字段。
// 运行：node scripts/verify-checkpoints.mjs   （先 npm run build）
import {chromium} from 'playwright'
import {preview} from 'vite'
import {telemetryPreview} from './telemetry-preview.mjs'
import {mkdirSync} from 'node:fs'

mkdirSync('captures/checkpoints', {recursive: true})
const server = await preview({
  plugins: [telemetryPreview],
  root: 'web',
  configFile: 'web/vite.config.ts',
  preview: {host: '127.0.0.1', port: 0},
})
const BASE = `http://127.0.0.1:${server.httpServer.address().port}`
const SHOTS = 'captures/checkpoints'
const NEAR = 25
const results = []
const check = (name, ok, detail = '') => {
  results.push({name, ok, detail})
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ' · ' + detail : ''}`)
}

const TARGET = {id: 'xiaoyao', x: -255, z: -91}
const OTHER = {x: -876, z: -159}
const NEARBY = {x: TARGET.x + 90, z: TARGET.z - 80}

const browser = await chromium.launch({
  args: ['--use-angle=swiftshader', '--ignore-gpu-blocklist', '--enable-unsafe-swiftshader'],
})
const errors = []
try {
  const page = await browser.newPage({viewport: {width: 1280, height: 720}})
  page.on('pageerror', e => errors.push(String(e)))
  page.on('console', m => {
    if (m.type() !== 'error') return
    // vite preview 没有 Pages Functions，`/api/helicopter` 必然 404 —— 环境差异，不是回归。
    if (/Failed to load resource.*404/.test(m.text())) return
    errors.push('console:' + m.text())
  })

  const waitWalk = async (target, timeout = 240000) => {
    await target.waitForFunction(() => !!window.viewer?.walk?.active, null, {timeout})
  }
  const landedNear = async (x, z, timeout = 180000) => {
    await page.waitForFunction(
      ({x, z}) => {
        const p = window.viewer?.walk?.active ? window.viewer.walk.position : null
        return !!p && Math.hypot(p.x - x, p.z - z) < 60
      },
      {x, z},
      {timeout},
    )
  }
  // 个人模式没有 tour 层，直接用 walker.enter 落地（和「前往」「复位」同一条 enter 路径）。
  const goPoint = async (target, x, z) => {
    await target.evaluate(async ({x, z}) => {
      const walk = window.viewer?.walk
      if (!walk) throw new Error('walker 不可用')
      walk.leave?.()
      await new Promise(r => setTimeout(r, 80))
      const ok = await walk.enter(x, z, 0, 'verify-goto')
      if (!ok) throw new Error(`enter 失败: ${walk.lastEnterFailure?.() ?? 'unknown'}`)
    }, {x, z})
    await waitWalk(target)
    await target.waitForTimeout(800)
  }
  /** 打开存档面板：先展开工具册页，再点「存档」；用真实 click 事件并重试。 */
  const openPanel = async (target = page) => {
    for (let i = 0; i < 15; i++) {
      // 先等上一次开关的 260 ms 动画结束，避免 toggle 读到中间态把面板又关掉。
      await target.waitForTimeout(350)
      const step = await target.evaluate(() => {
        const book = document.querySelector('.checkpoint-book')
        if (book?.classList.contains('show')) return 'already-open'
        const more = document.querySelector('.dock-more')
        if (!more) return 'no-dock'
        if (more.getAttribute('aria-expanded') !== 'true') {
          more.dispatchEvent(new MouseEvent('click', {bubbles: true, cancelable: true}))
        }
        if (more.getAttribute('aria-expanded') !== 'true') return 'menu-closed'
        const entry = document.querySelector('.dock-checkpoint')
        if (!entry) return 'no-entry'
        entry.dispatchEvent(new MouseEvent('click', {bubbles: true, cancelable: true}))
        return 'clicked'
      })
      if (step === 'already-open') return
      const ok = await target
        .waitForSelector('.checkpoint-book.show', {timeout: 3000, state: 'attached'})
        .then(() => true)
        .catch(() => false)
      if (ok) return
      if (step === 'no-dock' || step === 'no-entry') await target.waitForTimeout(600)
    }
    const state = await target.evaluate(() => ({
      hasDock: !!document.querySelector('.dock-checkpoint'),
      menuExpanded: document.querySelector('.dock-more')?.getAttribute('aria-expanded') ?? null,
      bookClass: document.querySelector('.checkpoint-book')?.className ?? null,
    }))
    throw new Error(`存档面板打不开: ${JSON.stringify(state)}`)
  }

  // 1) 个人模式落地 → 走到逍遥楼存档点，自动记录。
  await page.goto(`${BASE}/?verify&play=solo&flow=0`, {waitUntil: 'domcontentloaded', timeout: 180000})
  await waitWalk(page)
  await page.waitForTimeout(3000)
  await goPoint(page, TARGET.x, TARGET.z)
  const recorded = await page.evaluate(async () => {
    for (let i = 0; i < 200; i++) {
      const snap = window.localStorage.getItem('glol.save.v1')
      const cp = snap && JSON.parse(snap).checkpoints
      if (cp?.records?.length) return cp
      await new Promise(r => setTimeout(r, 500))
    }
    return null
  })
  check(
    '走近石碑自动记录',
    !!recorded,
    recorded ? JSON.stringify({ids: recorded.records.map(r => r.id), active: recorded.activeId}) : '100s 内未出现',
  )
  check('记录点设为活跃', recorded?.activeId === TARGET.id, String(recorded?.activeId))
  await page.waitForFunction(() => !!window.viewer?.tour?.checkpoints, null, {timeout: 120000}).catch(() => {})
  const probe = await page.evaluate(() => window.viewer?.tour?.checkpoints?.() ?? null)
  check(
    '世界层探针（记录态 + 6 m 内石碑）',
    !!probe && probe.recorded.includes(TARGET.id) && probe.near === TARGET.id,
    JSON.stringify(probe),
  )
  await page.screenshot({path: `${SHOTS}/01-arrive.png`, timeout: 8000}).catch(() => {})

  // 2) 面板：列出记录行与重生点标注。
  await openPanel()
  const rowText = await page.textContent('.checkpoint-book li')
  check(
    '面板列出记录行与重生点标注',
    !!rowText && rowText.includes('逍遥楼') && rowText.includes('重生点'),
    (rowText ?? '').replace(/\s+/g, ' ').slice(0, 60),
  )
  await page.waitForFunction(() => {
    const el = document.querySelector('.checkpoint-book')
    return !!el && Number(getComputedStyle(el).opacity) > 0.9
  }, null, {timeout: 15000}).catch(() => {})
  await page.screenshot({path: `${SHOTS}/02-panel.png`, timeout: 8000}).catch(() => {})
  await page.keyboard.press('Escape')
  await page.waitForTimeout(400)

  // 3) 走远，再点面板「回」→ 断言落回碑旁。
  await goPoint(page, OTHER.x, OTHER.z)
  const farPos = await page.evaluate(() => window.viewer.walk.position)
  await openPanel()
  await page.click('.checkpoint-book li button[data-go]')
  await landedNear(TARGET.x, TARGET.z)
  const backPos = await page.evaluate(() => window.viewer.walk.position)
  check(
    '「回」经合法通道回到存档点（落地坐标）',
    Math.hypot(backPos.x - TARGET.x, backPos.z - TARGET.z) < NEAR,
    `far=(${Math.round(farPos.x)},${Math.round(farPos.z)}) back=(${Math.round(backPos.x)},${Math.round(backPos.z)})`,
  )

  // 4a) 复位：存档点在 300 m 内 → 回存档点。
  await openPanel()
  const useBtn = page.locator(`.checkpoint-book li button[data-use="${TARGET.id}"]`)
  if (await useBtn.count()) await useBtn.first().click()
  await page.keyboard.press('Escape')
  await page.waitForTimeout(400)
  await goPoint(page, NEARBY.x, NEARBY.z)
  const distToTarget = await page.evaluate(({x, z}) => {
    const p = window.viewer.walk.position
    return Math.hypot(p.x - x, p.z - z)
  }, {x: TARGET.x, z: TARGET.z})
  await page.evaluate(() => document.querySelector('.btn-unstuck').click())
  await landedNear(TARGET.x, TARGET.z)
  const unstuckPos = await page.evaluate(() => window.viewer.walk.position)
  check(
    '复位在 300 m 内回到活跃存档点',
    Math.hypot(unstuckPos.x - TARGET.x, unstuckPos.z - TARGET.z) < NEAR,
    `距存档点 ${Math.round(distToTarget)} m → at=(${Math.round(unstuckPos.x)},${Math.round(unstuckPos.z)})`,
  )

  // 4b) 复位：存档点在 300 m 外 → 不回存档点，落回最近平地。
  await goPoint(page, OTHER.x, OTHER.z)
  const farFromTarget = await page.evaluate(({x, z}) => {
    const p = window.viewer.walk.position
    return Math.hypot(p.x - x, p.z - z)
  }, {x: TARGET.x, z: TARGET.z})
  await page.evaluate(() => document.querySelector('.btn-unstuck').click())
  await page.waitForTimeout(12000)
  const unstuckFar = await page.evaluate(() => window.viewer.walk.position)
  const farAfter = Math.hypot(unstuckFar.x - TARGET.x, unstuckFar.z - TARGET.z)
  check(
    '复位在 300 m 外不回存档点',
    farAfter > 300,
    `距存档点 ${Math.round(farFromTarget)} m → at=(${Math.round(unstuckFar.x)},${Math.round(unstuckFar.z)})，距存档点 ${Math.round(farAfter)} m`,
  )

  // 5) 重进（清 resume 位，模拟换设备）→ 必须落在存档点，而不是出生门。
  await page.evaluate(() => {
    window.localStorage.removeItem('glol.soloSpot')
    window.sessionStorage.clear()
  })
  await page.reload({waitUntil: 'domcontentloaded'})
  await waitWalk(page)
  await page.waitForTimeout(2500)
  const respawn = await page.evaluate(() => window.viewer.walk.position)
  check(
    '重进落在活跃存档点（坐标断言）',
    Math.hypot(respawn.x - TARGET.x, respawn.z - TARGET.z) < NEAR,
    `spawn=(${Math.round(respawn.x)},${Math.round(respawn.z)})`,
  )
  await page.screenshot({path: `${SHOTS}/03-respawn.png`, timeout: 8000}).catch(() => {})

  // 5b) 联机（`mp=1`）面板：远点「回」禁用并说明原因，近点可点。
  // 不真连服务（vite preview 没有 ws），只看按距离的禁用逻辑；真实联机落地由 sg 跑 verify:mp 覆盖。
  const online = await browser.newPage({viewport: {width: 1280, height: 720}})
  online.on('pageerror', e => errors.push('online:' + String(e)))
  await online.goto(`${BASE}/?verify&play=solo&flow=0&mp=1`, {waitUntil: 'domcontentloaded'})
  await waitWalk(online)
  // 街区还没加载完时 enter 会报 collision-load-timeout；先等加载帘收起再进。
  await online.waitForFunction(() => !document.querySelector('.ld-veil.busy'), null, {timeout: 180000}).catch(() => {})
  await online.waitForTimeout(3000)
  // 联机下 landSolo 不走存档点分支，刷新会落在别处；这里不直接改 localStorage，
  // 而是像玩家一样「走」过两个点让它们各自被记录（enter 就是游戏自己的落地路径）。
  // 顺序：逍遥楼 → 十字街（625 m 外）→ 回逍遥楼，最后站在逍遥楼、活跃点也是它。
  const enterAt = async (x, z) => {
    await online.evaluate(async ({x, z}) => {
      const walk = window.viewer.walk
      let last = ''
      for (let i = 0; i < 5; i++) {
        walk.leave?.()
        await new Promise(r => setTimeout(r, 200))
        if (await walk.enter(x, z, 0, 'verify-goto')) { last = ''; break }
        last = walk.lastEnterFailure?.() ?? 'unknown'
        await new Promise(r => setTimeout(r, 3000))
      }
      if (last) throw new Error('enter 失败: ' + last)
    }, {x, z})
    await waitWalk(online)
    await online.waitForTimeout(2500)
  }
  await enterAt(TARGET.x, TARGET.z)
  await enterAt(OTHER.x, OTHER.z)
  await enterAt(TARGET.x, TARGET.z)
  const recordedOnline = await online.evaluate(() => {
    const cp = JSON.parse(window.localStorage.getItem('glol.save.v1') ?? 'null')?.checkpoints
    return cp ? {ids: cp.records.map(r => r.id), active: cp.activeId} : null
  })
  check(
    '联机档已记录远近两个点',
    !!recordedOnline && recordedOnline.ids.includes('xiaoyao') && recordedOnline.ids.includes('crossing'),
    JSON.stringify(recordedOnline),
  )
  const onlinePos = await online.evaluate(() => {
    const p = window.viewer.walk.position
    return {x: Math.round(p.x), z: Math.round(p.z)}
  })
  check(
    '联机档已站到逍遥楼旁',
    Math.hypot(onlinePos.x - TARGET.x, onlinePos.z - TARGET.z) < 30,
    JSON.stringify(onlinePos),
  )
  await openPanel(online)
  const mpState = await online.evaluate(() => {
    const near = document.querySelector('.checkpoint-book li [data-go="xiaoyao"]')
    const far = document.querySelector('.checkpoint-book li [data-go="crossing"]')
    return {
      nearDisabled: !!near?.disabled,
      farDisabled: !!far?.disabled,
      hint: document.querySelector('.checkpoint-book .checkpoints-hint')?.textContent ?? '',
      rows: [...document.querySelectorAll('.checkpoint-book li')].map(li => li.textContent.replace(/\s+/g, ' ').trim().slice(0, 40)),
    }
  })
  check(
    '联机面板：近点「回」可用、远点「回」禁用',
    mpState.nearDisabled === false && mpState.farDisabled === true,
    JSON.stringify(mpState),
  )
  check('联机面板：禁用原因写清 200 m 限制', /200 m/.test(mpState.hint), mpState.hint.slice(0, 60))
  await online.screenshot({path: `${SHOTS}/05-mp-panel.png`, timeout: 8000}).catch(() => {})
  await online.close()

  // 6) 删除留墓碑：删掉后本地存档写入墓碑，与云端旧记录合并也不会复活。
  await openPanel()
  await page.click('.checkpoint-book li button[data-del]')
  await page.waitForTimeout(700)
  const afterDelete = await page.evaluate(() => {
    const raw = JSON.parse(window.localStorage.getItem('glol.save.v1') ?? 'null')
    return {removed: raw?.checkpoints?.removed ?? null, records: raw?.checkpoints?.records?.length ?? 0}
  })
  check(
    '删除写入墓碑（防合并复活）',
    !!afterDelete.removed && Object.keys(afterDelete.removed).length > 0,
    JSON.stringify(afterDelete),
  )

  // 7) 手机档（390×844 触屏）：工具册页有「存档」入口，面板可打开。
  const phone = await browser.newPage({viewport: {width: 390, height: 844}, hasTouch: true, isMobile: true})
  phone.on('pageerror', e => errors.push('phone:' + String(e)))
  await phone.goto(`${BASE}/?verify&play=solo&flow=0`, {waitUntil: 'domcontentloaded'})
  await phone.evaluate(() => window.sessionStorage.setItem('glol.portraitOk', '1'))
  await phone.reload({waitUntil: 'domcontentloaded'})
  await phone
    .waitForFunction(() => !document.querySelector('.rotate-gate') && !document.querySelector('.ld-veil.busy'), null, {timeout: 300000})
    .catch(() => {})
  // 手机档的 dock 要等 play 层挂载完才有；同时开过多个页面时 SwiftShader 更慢，给足时间。
  await phone.waitForFunction(() => !!document.querySelector('.dock-more'), null, {timeout: 300000})
  const hasEntry = await phone.evaluate(() => !!document.querySelector('.dock-checkpoint'))
  check('手机档工具册页有「存档」入口', hasEntry)
  await openPanel(phone)
  await phone.waitForTimeout(400)
  await phone.screenshot({path: `${SHOTS}/04-phone-panel.png`, timeout: 8000}).catch(() => {})
  check('手机档存档面板可打开', true)
  await phone.close()
} finally {
  await browser.close()
  await new Promise(resolve => server.httpServer.close(resolve))
}
const failed = results.filter(r => !r.ok)
console.log(`\ncheckpoints suite: ${results.length - failed.length}/${results.length} passed, pageerror=${errors.length}`)
if (failed.length || errors.length) {
  console.log('FAILED:', JSON.stringify(failed))
  if (errors.length) console.log('ERRORS:', errors.slice(0, 5))
  process.exit(1)
}
console.log('RESULT ok')
