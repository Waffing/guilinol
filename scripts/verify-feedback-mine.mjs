// IDOK-600 无头浏览器实测：「我的反馈」一页显示 + 全流程零布局波动（getBoundingClientRect delta <= 1px）
import assert from 'node:assert/strict'
import { mkdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createServer as createViteServer } from 'vite'
import { chromium } from 'playwright'

const root = process.cwd()
const shotDir = process.env.IDOK600_SHOT_DIR || '/tmp/idok-600-shots'
const saveShots = process.argv.includes('--shots')

function makeHtml() {
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover" />
  <title>IDOK-600 Feedback UI Verify</title>
  <style>
    html, body { margin: 0; padding: 0; width: 100%; height: 100%; background: #1c2c2a; font-family: var(--ui-serif); }
    #backdrop { position: fixed; inset: 0; display: grid; place-items: center; color: #f4efe2; }
    #open-btn { padding: 10px 18px; font: inherit; cursor: pointer; }
  </style>
</head>
<body>
  <div id="backdrop"><button id="open-btn" type="button">反馈</button></div>
  <script type="module">
    window.__activeIntervals = new Set()
    const origSetInterval = window.setInterval.bind(window)
    const origClearInterval = window.clearInterval.bind(window)
    window.setInterval = (...args) => {
      const id = origSetInterval(...args)
      window.__activeIntervals.add(id)
      return id
    }
    window.clearInterval = (id) => {
      window.__activeIntervals.delete(id)
      return origClearInterval(id)
    }

    import '/src/ui/theme.css'
    import '/src/ui/loading.css'
    import { openFeedback } from '/src/ui/feedback.ts'

    async function makeShotBlob() {
      const c = document.createElement('canvas')
      c.width = 640
      c.height = 400
      const ctx = c.getContext('2d')
      ctx.fillStyle = '#2f4a45'
      ctx.fillRect(0, 0, c.width, c.height)
      ctx.fillStyle = '#f4efe2'
      ctx.fillRect(80, 90, 480, 220)
      ctx.fillStyle = '#a9503c'
      ctx.fillRect(290, 170, 60, 60)
      return await new Promise((resolve) => c.toBlob((b) => resolve(b), 'image/jpeg', 0.85))
    }

    const sampleView = {
      mode: 'fly',
      x: -1530,
      y: 168,
      z: -82,
      lat: 25.28012,
      lon: 110.30123,
      yaw: 15,
      pitch: -12,
      fov: 55,
      alt: 168,
      heading: 72,
      target: { x: -1530, y: 161, z: -116, lat: 25.28042, lon: 110.30123, distance: 35 },
      landmark_id: 'yiwu_old_house',
      build: 'verify',
    }

    const host = {
      async captureView() {
        await new Promise((r) => setTimeout(r, window.__MOCK_DELAY_CAPTURE ?? 90))
        return { view: sampleView, shot: await makeShotBlob() }
      },
      async setView() {},
      async lastView() { return sampleView },
      scene: {},
      camera: { position: { x: -1530, y: 168, z: -82, set() {} } },
      manifest: {
        landmarks: [{ id: 'yiwu_old_house', name: '翊武路老宅', position: [-1530, 161, -116] }],
        peaks: { entries: [] },
      },
      stream: {},
      peaks: {},
      clock: { hour: 10, weather: 'clear', flowing: false, goal: null, set() {} },
      walker: () => undefined,
      async walkTo() { return true },
      fly() {},
      cinema: false,
      draw() {},
      refreshMode() {},
    }

    const ensureMap = async () => ({
      roadAt: () => ({ name: '翊武路' }),
    })

    window.__openFeedback = (initialId, banId) => openFeedback(host, ensureMap, initialId, banId)
    document.getElementById('open-btn').onclick = () => void window.__openFeedback()
  </script>
</body>
</html>`
}

function buildMockDataset() {
  const baseTs = Math.floor(Date.now() / 1000) - 3600
  const statuses = [
    'submitted',
    'modelling',
    'need_info',
    'reviewing',
    'live',
    'approved',
    'queued',
    'draft',
    'resolved',
    'rejected',
    'duplicate',
    'unbanned',
    'upheld',
    'submitted',
    'live',
  ]
  const kinds = ['缺失建筑', '位置或朝向不对', '外观不像', '道路水系', '游戏 bug', '其他']
  const items = statuses.map((status, idx) => {
    const id = `fb-${String(idx + 1).padStart(2, '0')}`
    const kind = kinds[idx % kinds.length]
    const ts = baseTs - idx * 1800
    const title =
      idx === 0
        ? '象鼻山入口牌坊檐角与实景略有偏差，需微调飞檐弧度及石阶宽度'
        : `${kind} · 桂林城区采样点 #${idx + 1}`
    return {
      id,
      title,
      kind,
      status,
      updated_at: ts,
      lat: 25.28012 + idx * 0.0005,
      lon: 110.30123 + idx * 0.0004,
      body:
        idx === 0
          ? '【沿路拍摄】经翊武路至象鼻山北门\n\n正门东侧石阶比实景多了一级，檐角高度也略偏矮，烦请对照现场照片复核。'
          : `第 ${idx + 1} 条测试反馈描述，用于验证列表一页展示与零布局抖动。`,
      ban_record_id: null,
      has_view_shot: idx !== 4,
      view:
        idx === 4
          ? null
          : {
              mode: 'fly',
              x: -1530,
              y: 168,
              z: -82,
              lat: 25.28012,
              lon: 110.30123,
              yaw: 15,
              pitch: -12,
              fov: 55,
              alt: 168,
              heading: 72,
              target: { x: -1530, y: 161, z: -116, lat: 25.28042, lon: 110.30123, distance: 35 },
              landmark_id: 'yiwu_old_house',
              build: 'verify',
            },
      photos: idx === 0 ? [{ n: 1 }, { n: 2 }] : idx === 1 ? Array.from({ length: 12 }, (_, k) => ({ n: k + 1 })) : [],
      events:
        status === 'draft'
          ? []
          : [
              { status: 'submitted', message: '已收到反馈', created_at: ts - 900, screenshot_url: null },
              ...(status !== 'submitted'
                ? [{ status, message: '', created_at: ts - 200, screenshot_url: null }]
                : []),
            ],
      messages:
        idx === 0
          ? [
              { id: 1, author_kind: 'agent', author_name: '协调人', body: '模型入口朝哪个方向？', created_at: ts - 600 },
              { id: 2, author_kind: 'user', author_name: '提交人', body: '朝东，正对漓江边步道。', created_at: ts - 400 },
              { id: 3, author_kind: 'admin', author_name: '管理员', body: '收到，已安排建模同学核对台阶高度。', created_at: ts - 100 },
            ]
          : [],
    }
  })
  return items
}

async function measureBox(page) {
  return await page.evaluate(() => {
    const d = document.querySelector('dialog.fb-panel')
    const b = d?.querySelector('.fb-body')
    if (!d) return null
    const r = d.getBoundingClientRect()
    return {
      open: d.hasAttribute('open'),
      x: r.x,
      y: r.y,
      width: r.width,
      height: r.height,
      vw: window.innerWidth,
      vh: window.innerHeight,
      bodyScrollH: b?.scrollHeight ?? 0,
      bodyClientH: b?.clientHeight ?? 0,
      bodyScrollW: b?.scrollWidth ?? 0,
      bodyClientW: b?.clientWidth ?? 0,
    }
  })
}

function assertBoxDelta(baseline, current, label) {
  assert.ok(current && current.open, `${label}: dialog not open`)
  const dx = Math.abs(current.x - baseline.x)
  const dy = Math.abs(current.y - baseline.y)
  const dw = Math.abs(current.width - baseline.width)
  const dh = Math.abs(current.height - baseline.height)
  assert.ok(
    dx <= 1 && dy <= 1 && dw <= 1 && dh <= 1,
    `${label} 布局波动超出 1px! baseline=${JSON.stringify(baseline)} current=${JSON.stringify(current)} delta={dx:${dx},dy:${dy},dw:${dw},dh:${dh}}`,
  )
  return { dx, dy, dw, dh }
}

function assertOnePage(box, label) {
  assert.ok(
    box.y >= 0 && box.x >= 0 && box.x + box.width <= box.vw + 1 && box.y + box.height <= box.vh + 1,
    `${label}: 弹窗超出视口 ${JSON.stringify(box)}`,
  )
  assert.ok(
    box.bodyScrollH <= box.bodyClientH + 2,
    `${label}: .fb-body 出现垂直溢出 scrollH=${box.bodyScrollH} clientH=${box.bodyClientH}`,
  )
  assert.ok(
    box.bodyScrollW <= box.bodyClientW + 2,
    `${label}: .fb-body 出现水平溢出 scrollW=${box.bodyScrollW} clientW=${box.bodyClientW}`,
  )
}

async function runViewportScenario(context, origin, jpgBytes, vp, label, { checkPhotosForm = false, savePrefix = '' } = {}) {
  const page = await context.newPage()
  page.on('pageerror', (err) => console.error('PAGEERROR:', err))
  page.on('console', (msg) => { if (msg.type() === 'error') console.error('CONSOLE_ERROR:', msg.text()) })
  const items = buildMockDataset()
  let emptyMode = false
  let detailDelay = 120
  let listDelay = 140
  let meDelay = 100
  let submitDelay = 0
  const detailGetsAfterSubmit = []
  let trackSubmitDetailGets = false

  await page.route('**/api/**', async (route) => {
    const req = route.request()
    const url = new URL(req.url())
    const path = url.pathname.replace(/^\/api\//, '')
    const method = req.method()

    if (path === 'me') {
      await new Promise((r) => setTimeout(r, meDelay))
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ id: 'u1', nickname: '漓江访客', verified: true }) })
    }
    if (path === 'feedback' && method === 'GET') {
      await new Promise((r) => setTimeout(r, listDelay))
      const summary = emptyMode
        ? []
        : items.map(({ id, title, kind, status, updated_at }) => ({ id, title, kind, status, updated_at }))
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(summary) })
    }
    if (path === 'feedback' && method === 'POST') {
      const payload = JSON.parse(req.postData() || '{}')
      const created = {
        id: 'fb-new',
        title: payload.title || '新测试反馈',
        kind: payload.kind || '其他',
        status: 'draft',
        updated_at: Math.floor(Date.now() / 1000),
        lat: payload.lat ?? 25.28,
        lon: payload.lon ?? 110.3,
        body: payload.body ?? '',
        ban_record_id: null,
        has_view_shot: true,
        view: payload.view ?? null,
        photos: [],
        events: [],
        messages: [],
      }
      items.unshift(created)
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ id: created.id }) })
    }
    const submitMatch = /^feedback\/([^/]+)\/submit$/.exec(path)
    if (submitMatch && method === 'POST') {
      if (submitDelay) await new Promise((r) => setTimeout(r, submitDelay))
      const found = items.find((x) => x.id === submitMatch[1])
      if (found) found.status = 'submitted'
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true }) })
    }
    const detailMatch = /^feedback\/([^/]+)$/.exec(path)
    if (detailMatch && method === 'GET') {
      if (trackSubmitDetailGets && detailMatch[1] === 'fb-new') detailGetsAfterSubmit.push(Date.now())
      await new Promise((r) => setTimeout(r, detailDelay))
      const found = items.find((x) => x.id === detailMatch[1])
      if (!found) return route.fulfill({ status: 404, contentType: 'application/json', body: JSON.stringify({ error: { message: '未找到' } }) })
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(found) })
    }
    const msgMatch = /^feedback\/([^/]+)\/messages$/.exec(path)
    if (msgMatch && method === 'POST') {
      await new Promise((r) => setTimeout(r, 80))
      const found = items.find((x) => x.id === msgMatch[1])
      const body = JSON.parse(req.postData() || '{}').body
      found.messages.push({
        id: found.messages.length + 10,
        author_kind: 'user',
        author_name: '提交人',
        body,
        created_at: Math.floor(Date.now() / 1000),
      })
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true }) })
    }
    if (/^feedback\/[^/]+\/(view-shot|photos\/\d+)$/.test(path)) {
      await new Promise((r) => setTimeout(r, 180))
      return route.fulfill({ status: 200, contentType: 'image/jpeg', body: jpgBytes })
    }
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true }) })
  })

  await page.goto(origin + '/verify-feedback.html', { waitUntil: 'networkidle' })
  await page.waitForFunction(() => typeof window.__openFeedback === 'function')
  // 1) 未打开前，弹窗不应挡住底部按钮点击（检验 dialog:not([open]){display:none} 修复）
  await page.evaluate(() => { window.__MOCK_DELAY_CAPTURE = 0 })
  await page.click('#open-btn')

  const fb = page.locator('dialog.fb-panel')
  await fb.waitFor({ state: 'visible' })
  // 打开瞬间（/api/me 还在路上，处于骨架态）立即量一次基准几何
  const openBox = await measureBox(page)
  const records = [{ stage: 'open-skeleton', ...openBox }]

  // 等新反馈表单渲染完成
  await fb.locator('.fb-form--onepage:not(.fb-form--skel)').waitFor()
  await fb.locator('.fb-view-shot').evaluate((img) => img.decode())
  await page.waitForTimeout(220) // 等 opacity 淡入结束
  const formBox = await measureBox(page)
  assertBoxDelta(openBox, formBox, `${label} [open->form]`)
  assertOnePage(formBox, `${label} [form]`)
  records.push({ stage: 'form-ready', ...formBox })
  if (saveShots && savePrefix) await page.screenshot({ path: join(shotDir, `${savePrefix}-form.png`) })

  // 如果需要测加满 4 张照片的表单（例如 mobile 430x932）
  if (checkPhotosForm) {
    await fb.getByLabel('添加照片').setInputFiles([
      { name: 'p1.jpg', mimeType: 'image/jpeg', buffer: jpgBytes },
      { name: 'p2.jpg', mimeType: 'image/jpeg', buffer: jpgBytes },
      { name: 'p3.jpg', mimeType: 'image/jpeg', buffer: jpgBytes },
      { name: 'p4.jpg', mimeType: 'image/jpeg', buffer: jpgBytes },
    ])
    await fb.locator('.fb-grid--compact img').nth(3).evaluate((img) => img.decode())
    const photosBox = await measureBox(page)
    assertBoxDelta(openBox, photosBox, `${label} [form-with-4-photos]`)
    assertOnePage(photosBox, `${label} [form-with-4-photos]`)
    records.push({ stage: 'form-4-photos', ...photosBox })
    if (saveShots && savePrefix) await page.screenshot({ path: join(shotDir, `${savePrefix}-form-photos.png`) })
  }

  // 2) 切换到「我的反馈」→ 骨架态立即量一次 → 数据回来后再量一次
  const clickTab = (name) => fb.getByRole('button', { name, exact: true }).click()
  await clickTab('我的反馈')
  const listSkelBox = await measureBox(page)
  assertBoxDelta(openBox, listSkelBox, `${label} [tab->list-skeleton]`)
  records.push({ stage: 'list-skeleton', ...listSkelBox })

  await fb.locator('.fb-list .fb-card').first().waitFor()
  const listBox = await measureBox(page)
  assertBoxDelta(openBox, listBox, `${label} [list-loaded]`)
  assertOnePage(listBox, `${label} [list-loaded]`)
  records.push({ stage: 'list-loaded', ...listBox })

  // 检验 .fb-list-stage 自身也没有垂直滚动溢出（整页整行放下）
  const stageCheck = await fb.evaluate((dialog) => {
    const stage = dialog.querySelector('.fb-list-stage')
    const cards = dialog.querySelectorAll('.fb-list .fb-card').length
    return {
      cards,
      stageClientH: stage?.clientHeight ?? 0,
      stageScrollH: stage?.scrollHeight ?? 0,
      pagerText: dialog.querySelector('.fb-page-info')?.textContent ?? '',
    }
  })
  assert.ok(stageCheck.cards >= 2, `${label}: 列表每页至少应显示 2 条，实际 ${stageCheck.cards}`)
  assert.ok(
    stageCheck.stageScrollH <= stageCheck.stageClientH + 1,
    `${label}: .fb-list-stage 出现内部溢出 ${JSON.stringify(stageCheck)}`,
  )
  if (saveShots && savePrefix) await page.screenshot({ path: join(shotDir, `${savePrefix}-list.png`) })

  // 3) 切换筛选与翻页，校验无波动、无溢出
  await fb.locator('.fb-filter[data-filter="done"]').click()
  const filterBox = await measureBox(page)
  assertBoxDelta(openBox, filterBox, `${label} [list-filter-done]`)
  assertOnePage(filterBox, `${label} [list-filter-done]`)

  await fb.locator('.fb-filter[data-filter="all"]').click()
  await fb.getByRole('button', { name: '下一页', exact: true }).click()
  const page2Box = await measureBox(page)
  assertBoxDelta(openBox, page2Box, `${label} [list-page-2]`)
  assertOnePage(page2Box, `${label} [list-page-2]`)
  records.push({ stage: 'list-page-2', ...page2Box })

  await fb.getByRole('button', { name: '上一页', exact: true }).click()

  // 4) 点第一条进入详情 → 骨架态 → 数据到达（图片未解码）→ 图片解码后 → 刷新进度 → 发送回复
  await fb.locator('.fb-list .fb-card').first().click()
  const detailSkelBox = await measureBox(page)
  assertBoxDelta(openBox, detailSkelBox, `${label} [detail-skeleton]`)
  records.push({ stage: 'detail-skeleton', ...detailSkelBox })

  await fb.locator('.fb-detail:not(.fb-detail-skeleton)').waitFor()
  const detailPreImgBox = await measureBox(page)
  assertBoxDelta(openBox, detailPreImgBox, `${label} [detail-before-img]`)
  assertOnePage(detailPreImgBox, `${label} [detail-before-img]`)
  records.push({ stage: 'detail-before-img', ...detailPreImgBox })

  await fb.locator('.fb-view-shot').evaluate((img) => img.decode())
  await fb.locator('.fb-grid--view img').evaluateAll((imgs) => Promise.all(imgs.map((img) => img.decode())))
  const detailAfterImgBox = await measureBox(page)
  assertBoxDelta(openBox, detailAfterImgBox, `${label} [detail-after-img]`)
  assertOnePage(detailAfterImgBox, `${label} [detail-after-img]`)
  records.push({ stage: 'detail-after-img', ...detailAfterImgBox })
  // 要点不裁切且进度对话区留出充足视高
  const detailMetrics = await fb.evaluate((dialog) => {
    const facts = dialog.querySelector('.fb-facts')
    const feed = dialog.querySelector('.fb-detail-feed')
    window.__fbShotRef = dialog.querySelector('.fb-view-shot')
    return {
      factsScrollH: facts?.scrollHeight ?? 0,
      factsClientH: facts?.clientHeight ?? 0,
      feedClientH: feed?.clientHeight ?? 0,
      titleText: dialog.querySelector('.fb-detail-title')?.textContent ?? '',
    }
  })
  assert.ok(
    detailMetrics.factsScrollH <= detailMetrics.factsClientH + 2,
    `${label}: 要点区 .fb-facts 存在截断 ${JSON.stringify(detailMetrics)}`,
  )
  assert.ok(
    detailMetrics.feedClientH >= 180,
    `${label}: 详情正文区高度过矮 (${detailMetrics.feedClientH}px)`,
  )
  if (saveShots && savePrefix) await page.screenshot({ path: join(shotDir, `${savePrefix}-detail.png`) })

  // 刷新进度 & 发送回复 & 验证提示槽 (.fb-note) 出现时外框零跳动且截图节点不重建
  await fb.getByRole('button', { name: '刷新进度', exact: true }).click()
  await fb.locator('.fb-panel.fb-busy').waitFor({ state: 'detached' })
  const sameShotNode = await fb.evaluate((dialog) => dialog.querySelector('.fb-view-shot') === window.__fbShotRef)
  assert.equal(sameShotNode, true, `${label}: 刷新进度时不应重建截图 <img> 节点`)
  const afterRefreshBox = await measureBox(page)
  assertBoxDelta(openBox, afterRefreshBox, `${label} [detail-refresh]`)

  // 触发一次提示槽文案（空回复报错），验证 .fb-note 占槽不抖动
  await fb.getByRole('button', { name: '发送回复', exact: true }).click()
  await fb.locator('.fb-note--error').waitFor()
  const noteErrBox = await measureBox(page)
  assertBoxDelta(openBox, noteErrBox, `${label} [detail-note-error]`)
  assertOnePage(noteErrBox, `${label} [detail-note-error]`)

  await fb.getByLabel('回复内容').fill('东侧入口实景对照已核实')
  await fb.getByRole('button', { name: '发送回复', exact: true }).click()
  await fb.locator('.fb-msg--user .fb-msg-body', { hasText: '东侧入口实景对照已核实' }).waitFor()
  const afterReplyBox = await measureBox(page)
  assertBoxDelta(openBox, afterReplyBox, `${label} [detail-after-reply]`)
  assertOnePage(afterReplyBox, `${label} [detail-after-reply]`)

  // 5) 返回列表并记忆页码/焦点（包括第 2 页进详情再返回仍在第 2 页），再切回「新反馈」
  await fb.getByRole('button', { name: '返回列表', exact: true }).click()
  await fb.locator('.fb-list .fb-card').first().waitFor()
  const backBox = await measureBox(page)
  assertBoxDelta(openBox, backBox, `${label} [back-to-list]`)
  assertOnePage(backBox, `${label} [back-to-list]`)

  await fb.getByRole('button', { name: '下一页', exact: true }).click()
  await fb.locator('.fb-list .fb-card').first().click()
  await fb.locator('.fb-detail:not(.fb-detail-skeleton)').waitFor()
  await fb.getByRole('button', { name: '返回列表', exact: true }).click()
  await fb.locator('.fb-list .fb-card').first().waitFor()
  const pageAfterBack = await fb.locator('.fb-page-info').textContent()
  assert.match(pageAfterBack ?? '', /^第 2 \/ \d+ 页/, `${label}: 从第 2 页进详情返回后未保持页码 (${pageAfterBack})`)

  // 6) 验证快速连点切换视图时序号防串台 + 0 波动
  listDelay = 300
  await clickTab('新反馈')
  await page.waitForTimeout(30)
  await clickTab('我的反馈')
  await page.waitForTimeout(30)
  await clickTab('新反馈')
  await fb.locator('.fb-form--onepage:not(.fb-form--skel)').waitFor()
  const raceBox = await measureBox(page)
  assertBoxDelta(openBox, raceBox, `${label} [rapid-tab-switch]`)
  assertOnePage(raceBox, `${label} [rapid-tab-switch]`)

  // 7) 空列表态校验
  listDelay = 80
  emptyMode = true
  await clickTab('我的反馈')
  await fb.locator('.fb-empty').waitFor()
  const emptyBox = await measureBox(page)
  assertBoxDelta(openBox, emptyBox, `${label} [list-empty]`)
  assertOnePage(emptyBox, `${label} [list-empty]`)

  records.push(
    { stage: 'detail-refresh', ...afterRefreshBox },
    { stage: 'detail-note-error', ...noteErrBox },
    { stage: 'detail-after-reply', ...afterReplyBox },
    { stage: 'back-to-list', ...backBox },
    { stage: 'rapid-tab-switch', ...raceBox },
    { stage: 'list-empty', ...emptyBox },
  )

  // 8) Opus 终审回归：12 张照片反馈发送回复后新消息落入可视区（不被下方照片墙挤走）；草稿占位行不亮绿点
  await clickTab('我的反馈')
  emptyMode = false
  await clickTab('新反馈')
  await fb.locator('.fb-form--onepage:not(.fb-form--skel)').waitFor()
  await clickTab('我的反馈')
  await fb.locator('.fb-list .fb-card').first().waitFor()
  await fb.locator('.fb-list .fb-card[data-id="fb-02"]').click()
  await fb.locator('.fb-detail:not(.fb-detail-skeleton)').waitFor()
  await fb.getByLabel('回复内容').fill('十二张照片对齐验证')
  await fb.getByRole('button', { name: '发送回复', exact: true }).click()
  await fb.locator('.fb-msg--user .fb-msg-body', { hasText: '十二张照片对齐验证' }).waitFor()
  const replyVisible = await fb.evaluate((dialog) => {
    const feed = dialog.querySelector('.fb-detail-feed')
    const msgs = dialog.querySelectorAll('.fb-msg--user')
    const last = msgs[msgs.length - 1]
    if (!feed || !last) return null
    const fr = feed.getBoundingClientRect()
    const mr = last.getBoundingClientRect()
    return { feedTop: fr.top, feedBottom: fr.bottom, msgTop: mr.top, msgBottom: mr.bottom }
  })
  assert.ok(
    replyVisible && replyVisible.msgTop >= replyVisible.feedTop - 2 && replyVisible.msgBottom <= replyVisible.feedBottom + 2,
    `${label}: 多图详情发送回复后最新消息未落入可视区 ${JSON.stringify(replyVisible)}`,
  )

  // 草稿占位行不亮 .fb-now 绿点
  await fb.getByRole('button', { name: '返回列表', exact: true }).click()
  await fb.locator('.fb-filter[data-filter="todo"]').click()
  await fb.locator('.fb-list .fb-card[data-id="fb-08"]').click()
  await fb.locator('.fb-detail:not(.fb-detail-skeleton)').waitFor()
  const draftPlaceholderNow = await fb.locator('.fb-timeline-empty.fb-now').count()
  assert.equal(draftPlaceholderNow, 0, `${label}: 草稿占位行不应点亮 .fb-now`)

  // 9) Opus 终审回归：提交中途点「关闭」，关闭后不触发 detail 请求且不泄漏 15 秒轮询定时器
  await fb.getByRole('button', { name: '关闭', exact: true }).click()
  await fb.waitFor({ state: 'detached' })
  assert.equal(await page.evaluate(() => window.__activeIntervals.size), 0, `${label}: 弹窗关闭后仍残留定时器`)

  submitDelay = 450
  trackSubmitDetailGets = true
  await page.click('#open-btn')
  await fb.locator('.fb-form--onepage:not(.fb-form--skel)').waitFor()
  await fb.getByLabel('标题').fill('慢提交关闭回归测试')
  await fb.getByRole('button', { name: '提交反馈', exact: true }).click()
  await fb.getByRole('button', { name: '关闭', exact: true }).click()
  await fb.waitFor({ state: 'detached' })
  await page.waitForTimeout(700)
  assert.equal(detailGetsAfterSubmit.length, 0, `${label}: 提交途中关闭后仍请求了详情接口`)
  assert.equal(await page.evaluate(() => window.__activeIntervals.size), 0, `${label}: 提交途中关闭后泄漏了轮询定时器`)

  const maxDelta = records.reduce(
    (acc, r) => ({
      dx: Math.max(acc.dx, Math.abs(r.x - openBox.x)),
      dy: Math.max(acc.dy, Math.abs(r.y - openBox.y)),
      dw: Math.max(acc.dw, Math.abs(r.width - openBox.width)),
      dh: Math.max(acc.dh, Math.abs(r.height - openBox.height)),
    }),
    { dx: 0, dy: 0, dw: 0, dh: 0 },
  )

  await page.close()
  return { label, vp, stageCheck, maxDelta, openBox, records }
}

let vite, browser
try {
  if (saveShots) await mkdir(shotDir, { recursive: true })
  const jpgBytes = await readFile(join(root, 'public/og.jpg'))

  vite = await createViteServer({
    configFile: false,
    root: join(root, 'web'),
    publicDir: join(root, 'public'),
    optimizeDeps: { noDiscovery: true, include: ['exifr'] },
    server: { host: '127.0.0.1', port: 0, strictPort: false, hmr: false },
    logLevel: 'silent',
    plugins: [
      {
        name: 'verify-feedback-html',
        configureServer(server) {
          server.middlewares.use(async (req, res, next) => {
            if (req.url?.split('?')[0] === '/verify-feedback.html') {
              const html = await server.transformIndexHtml(req.url, makeHtml())
              res.statusCode = 200
              res.setHeader('Content-Type', 'text/html; charset=utf-8')
              res.end(html)
              return
            }
            next()
          })
        },
      },
    ],
  })
  await vite.listen()
  const port = vite.httpServer.address().port
  const origin = `http://127.0.0.1:${port}`

  const gpuArgs = process.platform === 'darwin' ? ['--use-gl=angle', '--use-angle=metal'] : ['--use-angle=swiftshader', '--enable-unsafe-swiftshader']
  browser = await chromium.launch({
    ...(process.env.CHROMIUM ? { executablePath: process.env.CHROMIUM } : {}),
    args: gpuArgs,
  })

  const results = []
  for (const [label, vp, opts] of [
    ['desktop-1440x900', { width: 1440, height: 900 }, { savePrefix: 'desktop-1440' }],
    ['desktop-1280x720', { width: 1280, height: 720 }, {}],
    ['desktop-960x620', { width: 960, height: 620 }, { savePrefix: 'desktop-960' }],
    ['mobile-430x932', { width: 430, height: 932 }, { checkPhotosForm: true, savePrefix: 'mobile-430' }],
    ['mobile-390x844-touch', { width: 390, height: 844 }, { isMobile: true, hasTouch: true, savePrefix: 'mobile-390-touch' }],
  ]) {
    const ctx = await browser.newContext({
      viewport: vp,
      isMobile: !!opts.isMobile,
      hasTouch: !!opts.hasTouch,
    })
    try {
      results.push(await runViewportScenario(ctx, origin, jpgBytes, vp, label, opts))
    } finally {
      await ctx.close()
    }
  }

  for (const r of results) {
    console.log(
      `[PASS] ${r.label}: rect=(${r.openBox.x.toFixed(1)}, ${r.openBox.y.toFixed(1)}, ${r.openBox.width.toFixed(1)}×${r.openBox.height.toFixed(1)}), ` +
      `maxDelta=(dx:${r.maxDelta.dx.toFixed(2)}, dy:${r.maxDelta.dy.toFixed(2)}, dw:${r.maxDelta.dw.toFixed(2)}, dh:${r.maxDelta.dh.toFixed(2)}), ` +
      `cardsPerPage=${r.stageCheck.cards} (${r.stageCheck.pagerText}), stage=(${r.stageCheck.stageScrollH}/${r.stageCheck.stageClientH})`,
    )
    for (const rec of r.records) {
      console.log(
        `  - ${rec.stage}: x=${rec.x.toFixed(1)} y=${rec.y.toFixed(1)} w=${rec.width.toFixed(1)} h=${rec.height.toFixed(1)} body=(${rec.bodyScrollH}/${rec.bodyClientH}, w:${rec.bodyScrollW}/${rec.bodyClientW})`,
      )
    }
  }
} finally {
  await browser?.close()
  await vite?.close()
}
