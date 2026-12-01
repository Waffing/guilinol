import {telemetryPreview} from './telemetry-preview.mjs'
import assert from 'node:assert/strict'
import {chromium} from 'playwright'
import {preview} from 'vite'

// 桂林牌局端到端冒烟：工具入口 → 三款游戏各自开局 → 电脑回合 → 结算落盘 → 截图。
const start = performance.now()
const server = await preview({plugins: [telemetryPreview], root: 'web', configFile: 'web/vite.config.ts', preview: {host: '127.0.0.1', port: 0}})
const base = `http://127.0.0.1:${server.httpServer.address().port}`
const url = base + '/?verify&mode=walk&flow=0'
let browser

async function until(page, label, probe, timeoutMs = 180000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const value = await page.evaluate(probe).catch(() => null)
    if (value) return value
    await page.waitForTimeout(400)
  }
  throw Error(`${label} did not become ready in ${timeoutMs}ms`)
}

try {
  browser = await chromium.launch({executablePath: process.env.CHROMIUM, args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader']})
  const page = await browser.newPage({viewport: {width: 1280, height: 800}})
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  page.on('console', message => { if (message.type() === 'error') errors.push(message.location().url + ': ' + message.text()) })
  await page.route('**/favicon.ico', route => route.fulfill({status: 204}))
  await page.route('**/stats.rcpd.cc/**', route => route.fulfill({status: 204, body: ''}))
  await page.route('**/api/t', route => route.fulfill({status: 204}))
  await page.route('**/api/live', route => route.fulfill({status: 200, contentType: 'application/json', body: '{"online":42}'}))
  await page.goto(url, {waitUntil: 'domcontentloaded', timeout: 120000})
  await until(page, 'walker', () => !!window.viewer?.walk?.active)
  await until(page, 'dock card entry', () => !!document.querySelector('.dock-cards'))
  await page.evaluate(() => {
    // 工具菜单默认收在 [hidden] 里，合成 click 不派发；直接走按钮的 onclick（同一处理函数）。
    document.querySelector('.dock-cards')?.onclick?.(new MouseEvent('click', {bubbles: true}))
    const boot = document.querySelector('#boot')
    const veil = document.querySelector('.ld-veil')
    if (boot) boot.style.display = 'none'
    if (veil) veil.style.display = 'none'
  })
  await until(page, 'cards debug hook', () => !!window.cardsDebug, 120000).catch(async error => {
    const dom = await page.evaluate(() => {
      const btn = document.querySelector('.dock-cards')
      return {
        root: !!document.querySelector('.cards-root'),
        hidden: document.querySelector('.cards-root')?.hidden ?? null,
        flag: document.body.dataset.cardsOpen ?? null,
        dock: !!btn,
        onclick: typeof btn?.onclick,
        parentHidden: btn?.closest('[hidden]')?.className ?? null,
        disabled: btn?.disabled ?? null,
      }
    }).catch(() => null)
    console.log('cards hook diagnostics', JSON.stringify({errors: errors.slice(0, 12), dom}))
    throw error
  })
  await until(page, 'cards panel', () => {
    const root = document.querySelector('.cards-root')
    return !!root && !root.hidden && !!document.querySelector('.cards-panel')
  })

  const boot = await page.evaluate(() => ({
    open: window.cardsDebug.isOpen(),
    flag: document.body.dataset.cardsOpen,
    doors: [...document.querySelectorAll('.cd-door > b')].map(node => node.textContent.trim()),
  }))
  console.log('boot', JSON.stringify(boot))
  assert.equal(boot.open, true)
  assert.equal(boot.flag, '1')
  assert.deepEqual(boot.doors, ['桂柳麻将', '桂林字牌', '欢乐斗地主'])
  // 每款棋牌一个独立页面，返回键回到大厅。
  for (const game of ['mahjong', 'zipai', 'doudizhu']) {
    const own = await page.evaluate(id => {
      document.querySelector(`.cd-door[data-id=${id}]`).click()
      const out = {title: document.querySelector('.cd-head h2').textContent, stakes: document.querySelectorAll('.cd-stake').length, doors: document.querySelectorAll('.cd-door').length}
      document.querySelector('.cd-backward').click()
      return {...out, back: document.querySelectorAll('.cd-door').length}
    }, game)
    assert.deepEqual([own.stakes, own.doors, own.back], [4, 0, 3], `${game} has its own page: ${JSON.stringify(own)}`)
  }

  await page.evaluate(() => {
    window.__cardsEvents = []
    window.addEventListener('glol:cards-round', event => window.__cardsEvents.push(event.detail))
    window.addEventListener('glol:cards-win', event => window.__cardsEvents.push({...event.detail, type: 'win'}))
  })

  const play = (game, seed) => page.evaluate(({game, seed}) => {
    const d = window.cardsDebug
    d.seed(seed)
    const funded = d.fund(30000)
    d.open(game)
    d.start(game, 10)
    let steps = 0
    while (steps++ < 1600) {
      const s = d.state()
      if (!s || s.phase === 'over') break
      if (s.phase === 'claim' ? s.data.claimSeat === 0 : s.turn === 0) {
        if (game === 'doudizhu') {
          if (s.phase === 'bid') { d.action('nobid'); continue }
          if (s.phase === 'play') {
            const suggestion = d.suggest()
            if (!suggestion) { d.action('pass'); continue }
            const ids = new Set(suggestion.map(card => card.id))
            s.seats[0].hand.forEach((card, i) => { if (ids.has(card.id)) d.select(i) })
            d.action('play')
            continue
          }
        } else {
          const hu = s.actions.find(action => action.id === 'hu' || action.id === 'huClaim')
          if (hu) { d.action(hu.id); continue }
          if (s.phase === 'claim') { d.action('pass'); continue }
          if (s.phase === 'discard') { d.select(0); d.action('discard'); continue }
        }
      }
      d.step(0.6)
    }
    const s = d.state()
    const raw = JSON.parse(localStorage.getItem('glol.save.v1') ?? '{}')
    return {
      phase: s?.phase, result: s?.result, steps, funded: funded.ok,
      record: raw.cards?.games?.[game] ?? null, money: raw.money,
      handCounts: s?.seats.map(seat => seat.hand.length),
    }
  }, {game, seed})

  const summary = {}
  for (const game of ['zipai', 'mahjong', 'doudizhu']) {
    let finished = null
    for (let seed = 1; seed <= 12; seed++) {
      const round = await play(game, seed)
      if (!finished) finished = round
      if (round.phase === 'over' && round.result?.win) { finished = round; break }
    }
    const round = finished
    console.log(game, JSON.stringify(round))
    assert.ok(round, `${game} has a round`)
    assert.equal(round.funded, true, `${game} debug fund works`)
    assert.equal(round.phase, 'over', `${game} reaches a settled round`)
    assert.ok(round.result, `${game} has a result`)
    assert.ok(round.record?.plays >= 1, `${game} play persisted`)
    assert.ok(round.record.lastAt > 0, `${game} lastAt persisted`)
    assert.ok(round.handCounts.every(n => n >= 0), `${game} hand counts are sane`)
    summary[game] = round
  }
  assert.ok(Object.values(summary).some(round => round.result?.win), 'at least one seeded round is a win')

  const events = await page.evaluate(() => window.__cardsEvents)
  console.log('events', JSON.stringify(events.map(e => ({game: e.game, win: e.win, delta: e.delta, type: e.type, code: e.code}))))
  assert.ok(events.filter(e => e.type === undefined).length >= 3, 'three settlement events emitted')
  assert.ok(events.some(e => e.type === 'win'), 'win event emitted')

  // 同一局重复结算不能再次入账 / 重复记战绩。
  const replay = await page.evaluate(() => {
    const before = JSON.parse(localStorage.getItem('glol.save.v1') ?? '{}')
    const plays = before.cards?.games?.doudizhu?.plays ?? 0
    window.cardsDebug.settle()
    const after = JSON.parse(localStorage.getItem('glol.save.v1') ?? '{}')
    return {beforePlays: plays, afterPlays: after.cards?.games?.doudizhu?.plays ?? 0, beforeMoney: before.money, afterMoney: after.money}
  })
  console.log('replay', JSON.stringify(replay))
  assert.equal(replay.beforePlays, replay.afterPlays, 'repeated settlement does not double-count')
  assert.equal(replay.beforeMoney, replay.afterMoney, 'repeated settlement does not double-pay')

  // 牌桌截图：停在麻将开局，能同时看到座位、牌河、手牌与动作按钮。
  await page.evaluate(() => {
    window.cardsDebug.seed(31)
    window.cardsDebug.start('mahjong', 50)
    const boot = document.querySelector('#boot')
    const veil = document.querySelector('.ld-veil')
    if (boot) boot.style.display = 'none'
    if (veil) veil.style.display = 'none'
  })
  await until(page, 'table rendered', () => document.querySelectorAll('.cd-hand .cd-card').length >= 13, 60000)
  await page.waitForTimeout(500)
  try { await page.screenshot({path: 'captures/cards-table.png', timeout: 120000}) } catch (error) { console.log('screenshot skipped', String(error).slice(0, 120)) }

  assert.deepEqual(errors, [], 'no page errors')
  console.log(`cards suite passed in ${((performance.now() - start) / 1000).toFixed(1)}s`)
} finally {
  await browser?.close()
  await new Promise(resolve => server.httpServer.close(resolve))
}
