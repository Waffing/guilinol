// IDOK-600 无头浏览器实测：「我的反馈」一页显示 + 全流程零布局波动（getBoundingClientRect delta <= 1px）
import assert from 'node:assert/strict'
import { mkdir, readFile } from 'node:fs/promises'
import net from 'node:net'
import { join } from 'node:path'
import { createServer as createViteServer } from 'vite'
import { chromium } from 'playwright'

async function pickFreePort() {
  return await new Promise((resolve, reject) => {
    const srv = net.createServer()
    srv.unref()
    srv.on('error', reject)
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address()
      const port = typeof addr === 'object' && addr ? addr.port : 0
      srv.close((err) => (err ? reject(err) : resolve(port)))
    })
  })
}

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

    let cachedShotBlobPromise
    function makeShotBlob() {
      if (cachedShotBlobPromise) return cachedShotBlobPromise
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
      cachedShotBlobPromise = new Promise((resolve, reject) =>
        c.toBlob((b) => (b ? resolve(b) : reject(new Error('canvas toBlob returned null'))), 'image/jpeg', 0.85),
      ).catch((err) => {
        cachedShotBlobPromise = null
        throw err
      })
      return cachedShotBlobPromise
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
        window.__captureStarted = (window.__captureStarted || 0) + 1
        if (window.__waitCaptureGate) await window.__waitCaptureGate()
        else await new Promise((r) => setTimeout(r, window.__MOCK_DELAY_CAPTURE ?? 90))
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

function withTimeout(promise, ms, label) {
  let timer
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`Timeout (${ms}ms): ${label}`)), ms)
    }),
  ]).finally(() => {
    if (timer !== undefined) clearTimeout(timer)
  })
}

async function decodeImgs(locator, desc = 'images') {
  await withTimeout(
    locator.evaluateAll(async (imgs) => {
      await Promise.all(
        imgs.map(async (img) => {
          if (!img.getAttribute('src')) throw new Error('missing img src before decode')
          if (img.loading === 'lazy') img.scrollIntoView({ block: 'nearest' })
          if (!img.complete) {
            await new Promise((resolve, reject) => {
              const t = setTimeout(() => reject(new Error(`img load timeout: ${img.src}`)), 12000)
              img.addEventListener('load', () => { clearTimeout(t); resolve() }, { once: true })
              img.addEventListener('error', () => { clearTimeout(t); reject(new Error(`img failed: ${img.src}`)) }, { once: true })
            })
          }
          await img.decode()
        }),
      )
    }),
    15000,
    desc,
  )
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
  const pageErrors = []
  const consoleErrors = []
  let expectHttpError = false
  page.on('pageerror', (err) => {
    pageErrors.push(String(err))
    console.error('PAGEERROR:', err)
  })
  page.on('console', (msg) => {
    if (msg.type() === 'error') {
      const text = msg.text()
      if (expectHttpError && /status of 500/i.test(text)) return
      consoleErrors.push(text)
      console.error('CONSOLE_ERROR:', text)
    }
  })
  const items = buildMockDataset()
  let emptyMode = false
  let listErrorMode = false
  let listGate = null
  let onListReqSeen = null
  let detailDelay = 120
  let detailGate = null
  let onDetailReqSeen = null
  let detailGetCount = 0
  let listDelay = 140
  let meDelay = 100
  let submitDelay = 0
  let submitGate = null
  let onSubmitReqSeen = null
  const detailGetsAfterSubmit = []
  let trackSubmitDetailGets = false
  const submitTrace = []

  await page.route('**/api/**', async (route) => {
    const req = route.request()
    const url = new URL(req.url())
    const path = url.pathname.replace(/^\/api\//, '')
    const method = req.method()
    if (trackSubmitDetailGets) submitTrace.push(`${method} ${path}`)

    if (path === 'me') {
      await new Promise((r) => setTimeout(r, meDelay))
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ id: 'u1', nickname: '漓江访客', verified: true }) })
    }
    if (path === 'feedback' && method === 'GET') {
      onListReqSeen?.()
      onListReqSeen = null
      if (listGate) await listGate
      else await new Promise((r) => setTimeout(r, listDelay))
      if (listErrorMode) {
        return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: { message: '列表刷新模拟失败' } }) })
      }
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
      onSubmitReqSeen?.()
      onSubmitReqSeen = null
      if (submitGate) await submitGate
      else if (submitDelay) await new Promise((r) => setTimeout(r, submitDelay))
      const found = items.find((x) => x.id === submitMatch[1])
      if (found) found.status = 'submitted'
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true }) })
    }
    const detailMatch = /^feedback\/([^/]+)$/.exec(path)
    if (detailMatch && method === 'GET') {
      detailGetCount += 1
      if (trackSubmitDetailGets && detailMatch[1] === 'fb-new') detailGetsAfterSubmit.push(Date.now())
      onDetailReqSeen?.()
      onDetailReqSeen = null
      if (detailGate) await detailGate
      else await new Promise((r) => setTimeout(r, detailDelay))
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
  await decodeImgs(fb.locator('.fb-view-shot'))
  await page.waitForTimeout(220) // 等 opacity 淡入结束
  const formBox = await measureBox(page)
  assertBoxDelta(openBox, formBox, `${label} [open->form]`)
  assertOnePage(formBox, `${label} [form]`)
  records.push({ stage: 'form-ready', ...formBox })
  if (saveShots && savePrefix) await page.screenshot({ path: join(shotDir, `${savePrefix}-form.png`) })

  // IDOK-663：bug 类才有「附带位置」开关；关掉后位置条说明改变，外框与一页约束不变
  await fb.locator('.fb-chip', { hasText: '游戏 bug' }).click()
  const place = fb.getByRole('switch', { name: '附带位置' })
  await place.waitFor()
  assert.equal(await place.isChecked(), true, `${label}: 附带位置默认开`)
  const bugBox = await measureBox(page)
  assertBoxDelta(openBox, bugBox, `${label} [bug]`)
  assertOnePage(bugBox, `${label} [bug]`)
  if (saveShots && savePrefix) await page.screenshot({ path: join(shotDir, `${savePrefix}-bug.png`) })
  await fb.locator('.fb-place').click()
  assert.equal(await place.isChecked(), false)
  assert.match(await fb.locator('.fb-loc').innerText(), /不带位置/)
  assert.match(await fb.locator('.fb-count').innerText(), /不带位置/)
  assertOnePage(await measureBox(page), `${label} [bug-no-place]`)
  const sendRect = await fb.locator('.fb-submit .fb-btn--primary').boundingBox()
  assert.ok(sendRect && sendRect.y + sendRect.height <= vp.height, `${label}: 提交按钮不在一屏内`)
  if (saveShots && savePrefix) await page.screenshot({ path: join(shotDir, `${savePrefix}-bug-noplace.png`) })
  await fb.locator('.fb-place').click()
  await fb.locator('.fb-chip').first().click()
  assert.equal(await place.isVisible(), false, `${label}: 实景类不应出现位置开关`)

  // 如果需要测加满 4 张照片的表单（例如 mobile 430x932）
  if (checkPhotosForm) {
    const choosing = page.waitForEvent('filechooser')
    await fb.getByRole('button', { name: '添加照片', exact: true }).click()
    await (await choosing).setFiles([
      { name: 'p1.jpg', mimeType: 'image/jpeg', buffer: jpgBytes },
      { name: 'p2.jpg', mimeType: 'image/jpeg', buffer: jpgBytes },
      { name: 'p3.jpg', mimeType: 'image/jpeg', buffer: jpgBytes },
      { name: 'p4.jpg', mimeType: 'image/jpeg', buffer: jpgBytes },
    ])
    await decodeImgs(fb.locator('.fb-grid--compact img'))
    assert.equal(await fb.locator('.fb-view-shot').isVisible(), true)
    assert.equal(await fb.locator('.fb-grid--compact img').count(), 4)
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

  // 4) 点第一条进入详情 → 门控稳态量骨架与内部分割线 → 数据到达（图片未解码）→ 图片解码后 → 刷新进度 → 发送回复
  let releaseInitDetail
  detailGate = new Promise((r) => {
    releaseInitDetail = r
  })
  await fb.locator('.fb-list .fb-card').first().click()
  await fb.locator('.fb-detail-skeleton .fb-skel-compose').waitFor()
  const detailSkelBox = await measureBox(page)
  assertBoxDelta(openBox, detailSkelBox, `${label} [detail-skeleton]`)
  const skelLayout = await fb.evaluate((dialog) => ({
    composeH: dialog.querySelector('.fb-skel-compose')?.getBoundingClientRect().height ?? 0,
    dockTop: dialog.querySelector('.fb-detail-dock')?.getBoundingClientRect().top ?? 0,
  }))
  records.push({ stage: 'detail-skeleton', ...detailSkelBox })
  detailGate = null
  releaseInitDetail()

  await fb.locator('.fb-detail:not(.fb-detail-skeleton)').waitFor()
  const detailPreImgBox = await measureBox(page)
  assertBoxDelta(openBox, detailPreImgBox, `${label} [detail-before-img]`)
  assertOnePage(detailPreImgBox, `${label} [detail-before-img]`)
  records.push({ stage: 'detail-before-img', ...detailPreImgBox })

  await decodeImgs(fb.locator('.fb-view-shot'))
  // 照片墙使用 loading="lazy"，先滚到底触发加载并验证底部消隐 .fb-detail-feed--more，再回顶部做初始视口截图
  const feedScrollable = await fb.evaluate((dialog) => {
    const feed = dialog.querySelector('.fb-detail-feed')
    if (!feed) return false
    const over = feed.scrollHeight - feed.clientHeight > 1
    if (over) feed.scrollTop = feed.scrollHeight
    return over
  })
  if (feedScrollable) {
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))))
    const atBottomMore = await fb.evaluate((dialog) => dialog.querySelector('.fb-detail-feed')?.classList.contains('fb-detail-feed--more') ?? false)
    assert.equal(atBottomMore, false, `${label}: 详情滚动到底后应撤掉 .fb-detail-feed--more`)
  }
  await decodeImgs(fb.locator('.fb-grid--view img'))
  await fb.evaluate((dialog) => {
    const feed = dialog.querySelector('.fb-detail-feed')
    if (feed) feed.scrollTop = 0
  })
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))))
  const detailAfterImgBox = await measureBox(page)
  assertBoxDelta(openBox, detailAfterImgBox, `${label} [detail-after-img]`)
  assertOnePage(detailAfterImgBox, `${label} [detail-after-img]`)
  records.push({ stage: 'detail-after-img', ...detailAfterImgBox })
  // 要点不裁切、骨架与真详情内分割线对齐、可滚动时挂出 .fb-detail-feed--more 且进度对话区留出充足视高
  const detailMetrics = await fb.evaluate((dialog) => {
    const facts = dialog.querySelector('.fb-facts')
    const feed = dialog.querySelector('.fb-detail-feed')
    const textarea = dialog.querySelector('.fb-compose textarea')
    const dock = dialog.querySelector('.fb-detail-dock')
    window.__fbShotRef = dialog.querySelector('.fb-view-shot')
    return {
      factsScrollH: facts?.scrollHeight ?? 0,
      factsClientH: facts?.clientHeight ?? 0,
      feedClientH: feed?.clientHeight ?? 0,
      feedScrollH: feed?.scrollHeight ?? 0,
      hasMoreClass: feed?.classList.contains('fb-detail-feed--more') ?? false,
      composeH: textarea?.getBoundingClientRect().height ?? 0,
      dockTop: dock?.getBoundingClientRect().top ?? 0,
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
  assert.ok(
    Math.abs(skelLayout.composeH - detailMetrics.composeH) <= 1.5,
    `${label}: 骨架回复框与真实 textarea 高度未对齐 skel=${skelLayout.composeH} real=${detailMetrics.composeH}`,
  )
  assert.ok(
    Math.abs(skelLayout.dockTop - detailMetrics.dockTop) <= 1.5,
    `${label}: 骨架切详情时 .fb-detail-dock 分割线发生跳动 skel=${skelLayout.dockTop} real=${detailMetrics.dockTop}`,
  )
  if (detailMetrics.feedScrollH > detailMetrics.feedClientH + 1) {
    assert.equal(detailMetrics.hasMoreClass, true, `${label}: 详情滚动区有溢出但未标记 .fb-detail-feed--more`)
  }
  if (saveShots && savePrefix) await page.screenshot({ path: join(shotDir, `${savePrefix}-detail.png`) })

  // 刷新进度 & 发送回复 & 验证提示槽 (.fb-note) 出现时外框零跳动且截图节点不重建
  let releaseDetailGate
  detailGate = new Promise((r) => {
    releaseDetailGate = r
  })
  const detailReqSeen = new Promise((r) => {
    onDetailReqSeen = r
  })
  const detailGetsBeforeRefresh = detailGetCount
  await fb.getByRole('button', { name: '刷新进度', exact: true }).click()
  await withTimeout(detailReqSeen, 30000, `${label}: detailReqSeen`)
  await page.locator('dialog.fb-panel.fb-busy').waitFor({ state: 'visible' })
  detailGate = null
  releaseDetailGate()
  await page.locator('dialog.fb-panel.fb-busy').waitFor({ state: 'detached' })
  assert.ok(detailGetCount >= detailGetsBeforeRefresh + 1, `${label}: 刷新进度未真实完成详情 GET 请求 (${detailGetsBeforeRefresh} -> ${detailGetCount})`)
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

  // 5) 返回列表并记忆页码/焦点（包括第 2 页进详情再返回仍在第 2 页），再测软刷新失败仍保留 resize 监听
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

  // 软刷新失败时旧列表应保留且 window.resize 仍按新窗口重算页容量
  const prevPageBtn = fb.getByRole('button', { name: '上一页', exact: true })
  if (!(await prevPageBtn.isDisabled())) await prevPageBtn.click()
  const cardsBeforeResize = await fb.locator('.fb-list .fb-card').count()
  listErrorMode = true
  expectHttpError = true
  await fb.locator('.fb-list-refresh').click()
  await fb.locator('.fb-note--error').waitFor()
  await fb.locator('.fb-list-refresh:not([disabled])').waitFor()
  expectHttpError = false
  listErrorMode = false
  const shortHeight = Math.max(360, Math.min(vp.height - 260, 520))
  await page.setViewportSize({ width: vp.width, height: shortHeight })
  await page.waitForFunction(
    (prev) => {
      const count = document.querySelectorAll('dialog.fb-panel .fb-list .fb-card').length
      return prev <= 2 ? count >= 2 : count < prev
    },
    cardsBeforeResize,
  )
  const cardsAfterFailedSoftRefreshResize = await fb.locator('.fb-list .fb-card').count()
  assert.ok(
    cardsAfterFailedSoftRefreshResize <= cardsBeforeResize &&
      (cardsBeforeResize <= 2 || cardsAfterFailedSoftRefreshResize < cardsBeforeResize),
    `${label}: 软刷新失败后 window.resize 失效 (${cardsBeforeResize} -> ${cardsAfterFailedSoftRefreshResize} at h=${shortHeight})`,
  )
  await page.setViewportSize(vp)
  await page.waitForFunction(
    (expected) => document.querySelectorAll('dialog.fb-panel .fb-list .fb-card').length >= expected,
    cardsBeforeResize,
  )

  // 6) 验证快速连点切换视图：用显式 gate 放行被取消的旧列表响应后，确认新反馈表单未被覆盖且 0 波动
  await clickTab('新反馈')
  await fb.locator('.fb-form--onepage:not(.fb-form--skel)').waitFor()
  let releaseStaleList
  listGate = new Promise((r) => {
    releaseStaleList = r
  })
  const staleListReqSeen = new Promise((r) => {
    onListReqSeen = r
  })
  await clickTab('我的反馈')
  await withTimeout(staleListReqSeen, 30000, `${label}: staleListReqSeen`)
  await clickTab('新反馈')
  await fb.locator('.fb-form--onepage:not(.fb-form--skel)').waitFor()
  listGate = null
  releaseStaleList()
  await page.waitForTimeout(80)
  assert.equal(await fb.locator('.fb-form--onepage:not(.fb-form--skel)').count(), 1, `${label}: 滞后列表响应覆盖了新反馈表单`)
  assert.equal(await fb.locator('.fb-listview').count(), 0, `${label}: 滞后列表响应仍渲染了列表视图`)
  assert.equal(
    await fb.getByRole('button', { name: '新反馈', exact: true }).getAttribute('aria-pressed'),
    'true',
    `${label}: 快速切换后新反馈 tab 高亮异常`,
  )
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

  // 9) Opus 终审回归：门控等待 POST /submit 入网后再点「关闭」，放行响应确认不触发 detail GET 且不泄漏定时器
  await fb.getByRole('button', { name: '关闭', exact: true }).click()
  await fb.waitFor({ state: 'detached' })
  assert.equal(await page.evaluate(() => window.__activeIntervals.size), 0, `${label}: 弹窗关闭后仍残留定时器`)

  let releaseSubmitGate
  submitGate = new Promise((r) => {
    releaseSubmitGate = r
  })
  const submitReqSeen = new Promise((r) => {
    onSubmitReqSeen = r
  })
  trackSubmitDetailGets = true
  await page.click('#open-btn')
  await fb.locator('.fb-form--onepage:not(.fb-form--skel)').waitFor()
  await fb.getByLabel('标题').fill('慢提交关闭回归测试')
  await fb.getByRole('button', { name: '提交反馈', exact: true }).click()
  try {
    await withTimeout(submitReqSeen, 30000, `${label}: submitReqSeen`)
  } catch (err) {
    const state = await fb.evaluate((d) => ({
      note: d.querySelector('.fb-note')?.textContent ?? '',
      send: d.querySelector('.fb-submit button[type=submit]')?.textContent ?? '',
      meta: d.querySelector('.fb-media-meta')?.textContent ?? '',
      busy: d.classList.contains('fb-busy'),
    })).catch(() => null)
    throw new Error(`${err.message} | trace=${JSON.stringify(submitTrace)} state=${JSON.stringify(state)}`)
  }
  await fb.getByRole('button', { name: '关闭', exact: true }).click()
  await fb.waitFor({ state: 'detached' })
  submitGate = null
  releaseSubmitGate()
  await page.waitForTimeout(200)
  assert.equal(detailGetsAfterSubmit.length, 0, `${label}: 提交途中关闭后仍请求了详情接口`)
  assert.equal(await page.evaluate(() => window.__activeIntervals.size), 0, `${label}: 提交途中关闭后泄漏了轮询定时器`)

  // 10) IDOK-622 + IDOK-600 合并回归：慢 captureView（400ms+ 门控）首帧立现骨架、tab 高亮、拦截按键、唯一 showModal、截屏中途关闭彻底退场且不再重弹
  await page.evaluate(() => {
    window.__captureStarted = 0
    window.__leakedKeys = []
    if (!window.__keySpyAttached) {
      window.__keySpyAttached = true
      window.addEventListener('keydown', (e) => window.__leakedKeys.push(e.key))
    }
    let releaseCapture
    window.__waitCaptureGate = () =>
      new Promise((resolve) => {
        releaseCapture = resolve
      })
    window.__releaseCapture = () => {
      window.__waitCaptureGate = null
      releaseCapture?.()
    }
  })
  await page.click('#open-btn')
  await page.waitForFunction(() => (window.__captureStarted ?? 0) >= 1)
  const duringCapture = await page.evaluate(() => {
    const dialogs = document.querySelectorAll('dialog.fb-panel')
    const d = dialogs[0]
    const body = d?.querySelector('.fb-body')
    const newTab = Array.from(d?.querySelectorAll('.fb-tab') ?? []).find((el) => el.textContent === '新反馈')
    return {
      dialogCount: dialogs.length,
      openBeforeClose: !!d?.hasAttribute('open'),
      bodyChildrenDuringCapture: body?.children.length ?? 0,
      hasFormSkeleton: !!body?.querySelector('.fb-form--skel'),
      newTabPressed: newTab?.getAttribute('aria-pressed'),
      noteText: d?.querySelector('.fb-note')?.textContent ?? '',
    }
  })
  assert.equal(duringCapture.dialogCount, 1, `${label}: 存在重复 dialog 实例`)
  assert.equal(duringCapture.openBeforeClose, true, `${label}: 慢截屏首帧弹窗未立即打开`)
  assert.ok(duringCapture.bodyChildrenDuringCapture > 0 && duringCapture.hasFormSkeleton, `${label}: 慢截屏首帧空白壳无骨架`)
  assert.equal(duringCapture.newTabPressed, 'true', `${label}: 慢截屏首帧「新反馈」tab 未高亮`)
  assert.equal(duringCapture.noteText, '正在截取当前画面…', `${label}: 慢截屏未显示取景状态提示`)

  const captureBox = await measureBox(page)
  assertBoxDelta(openBox, captureBox, `${label} [during-slow-capture]`)
  await page.keyboard.press('KeyW')
  await page.keyboard.press('KeyF')
  assert.equal(await page.evaluate(() => window.__leakedKeys.length), 0, `${label}: 慢截屏期间键盘事件穿透到场景`)

  await fb.getByRole('button', { name: '关闭', exact: true }).click()
  await fb.waitFor({ state: 'detached' })
  await page.evaluate(() => window.__releaseCapture?.())
  await page.waitForTimeout(300)
  assert.equal(await page.locator('dialog.fb-panel').count(), 0, `${label}: 慢截屏途中点关闭后弹窗僵尸重弹`)
  assert.equal(await page.evaluate(() => window.__activeIntervals.size), 0, `${label}: 慢截屏取消后泄漏定时器`)

  assert.equal(pageErrors.length, 0, `${label}: 出现未捕获 PAGEERROR: ${pageErrors.join(' | ')}`)
  assert.equal(consoleErrors.length, 0, `${label}: 出现 CONSOLE_ERROR: ${consoleErrors.join(' | ')}`)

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

  const vitePort = await pickFreePort()
  vite = await createViteServer({
    configFile: false,
    root: join(root, 'web'),
    publicDir: join(root, 'public'),
    optimizeDeps: { noDiscovery: true, include: ['exifr'] },
    server: { host: '127.0.0.1', port: vitePort, strictPort: true, hmr: false },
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
    ['mobile-844x390-touch', { width: 844, height: 390 }, { isMobile: true, hasTouch: true, savePrefix: 'mobile-844-touch' }],
    ['mobile-740x360-touch', { width: 740, height: 360 }, { isMobile: true, hasTouch: true, savePrefix: 'mobile-740-touch' }],
    ['mobile-390x844-touch', { width: 390, height: 844 }, { isMobile: true, hasTouch: true, savePrefix: 'mobile-390-touch' }],
  ]) {
    // FB_ONLY=844 只跑标签里含该字样的视口
    if (process.env.FB_ONLY && !label.includes(process.env.FB_ONLY)) continue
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
