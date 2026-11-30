/** 牌局联机双端回归：同源 BroadcastChannel 走完整协议栈，覆盖三款游戏的建房/邀请/加入/准备/出牌/结算/手牌过滤/重连。 */
import assert from 'node:assert/strict'
import {preview} from 'vite'
import {chromium} from 'playwright'
import {browserOptions} from './qa-browser.mjs'

const until = async (page, label, probe, timeout = 90000) => {
  const deadline = Date.now() + timeout
  let last
  while (Date.now() < deadline) {
    last = await page.evaluate(probe).catch(error => ({error: String(error)}))
    if (last) return last
    await page.waitForTimeout(150)
  }
  throw new Error(`${label} timed out: ${JSON.stringify(last)}`)
}

const site = await preview({
  root: 'web',
  configFile: 'web/vite.config.ts',
  preview: {host: '127.0.0.1', port: 0},
})
const browser = await chromium.launch({
  ...browserOptions(true),
  args: [
    ...browserOptions(true).args,
    '--disable-renderer-backgrounding',
    '--disable-background-timer-throttling',
    '--disable-backgrounding-occluded-windows',
  ],
})
const origin = 'http://127.0.0.1:' + site.httpServer.address().port
const errors = []
// 两个页面必须在同一个 BrowserContext，BroadcastChannel 才能互通。
const context = await browser.newContext({viewport: {width: 640, height: 400}})

async function join(uid, viewport) {
  const page = await context.newPage()
  await page.setViewportSize(viewport)
  page.on('pageerror', error => errors.push(`uid ${uid}: ${error.message}`))
  await page.route('**/favicon.ico', route => route.fulfill({status: 204}))
  await page.route('**/api/**', route => route.fulfill({json: {}}))
  await page.goto(`${origin}/?verify&mode=walk&flow=0&dpr=0.5`)
  await until(page, `uid ${uid} booted`, () => !!document.querySelector('.dock-cards'), 300000)
  await page.evaluate(() => {
    document.querySelector('#boot')?.style.setProperty('display', 'none')
    document.querySelector('.ld-veil')?.style.setProperty('display', 'none')
    const entry = document.querySelector('.dock-cards')
    entry?.click?.()
    entry?.onclick?.(new MouseEvent('click', {bubbles: true}))
  })
  await until(page, `uid ${uid} cards`, () => !!window.cardsDebug && !!document.querySelector('.cards-root:not([hidden])'))
  await page.evaluate(id => {
    const bus = new BroadcastChannel('cards-mp-verify')
    bus.onmessage = event => window.dispatchEvent(new CustomEvent('glol:cards-net', {detail: event.data}))
    window.cardsDebug.inject({
      send: packet => bus.postMessage(packet),
      self: () => ({uid: id, id: `p${id}`, name: `玩家${id}`}),
      peers: () => [],
    })
    window.cardsDebug.fund(30000)
  }, uid)
  return page
}

async function runRound(host, guest, game, viaInvite) {
  const created = await host.evaluate(id => {
    window.cardsDebug.leave()
    window.cardsDebug.fund(30000)
    return window.cardsDebug.create(id, 10)
  }, game)
  assert.equal(created.hostUid, 100001, `${game}: creator is host`)
  assert.equal(created.mySeat, 0, `${game}: creator takes seat 0`)

  if (viaInvite) {
    await host.evaluate(() => window.cardsDebug.invite(100002))
    await until(guest, `${game}: invite shown`, () => !!document.querySelector('.cd-invite:not([hidden])'))
    const req = await until(guest, `${game}: invite recorded`, () => window.cardsDebug.room().invites[0]?.req ?? null)
    await guest.evaluate(id => window.cardsDebug.answer(id, true), req)
  } else {
    await guest.evaluate(([id, game]) => window.cardsDebug.join(id, game, 10), [created.id, game])
  }
  const seated = await until(guest, `${game}: guest seated`, () => {
    const room = window.cardsDebug.room().room
    return room && room.seats.filter(s => s.human).length === 2 && room.mySeat >= 0 ? room : null
  })
  assert.equal(seated.mySeat, 1, `${game}: guest takes the first free seat`)
  await until(host, `${game}: host sees guest`, () => {
    const room = window.cardsDebug.room().room
    return room && room.seats.filter(s => s.human).length === 2 ? true : null
  })

  await guest.evaluate(() => window.cardsDebug.ready())
  await until(host, `${game}: host sees ready`, () => {
    const room = window.cardsDebug.room().room
    return room && room.seats[1]?.ready ? true : null
  })

  await host.evaluate(() => window.cardsDebug.begin())
  const roundId = await until(guest, `${game}: guest receives start`, () => {
    const s = window.cardsDebug.state()
    return s && s.phase !== 'over' && window.cardsDebug.room().room?.stage === 'playing' ? s.roundId : null
  })
  assert.equal(roundId, await host.evaluate(() => window.cardsDebug.state()?.roundId), `${game}: one authoritative roundId`)

  const masked = await guest.evaluate(() => {
    const s = window.cardsDebug.state()
    const mine = s.seats[window.cardsDebug.room().room.mySeat]
    return {theirs: s.seats[0].hand.map(c => c.label), mine: mine.hand.map(c => c.label)}
  })
  assert.ok(masked.theirs.length > 0 && masked.theirs.every(label => label === ''), `${game}: host hand masked for guest`)
  assert.ok(masked.mine.some(label => label), `${game}: guest sees own real hand`)

  const beforeResync = await guest.evaluate(() => window.cardsDebug.room().seq)
  await guest.evaluate(() => window.cardsDebug.resync())
  let resynced = false
  for (let i = 0; i < 100 && !resynced; i++) {
    resynced = await guest.evaluate(seq => window.cardsDebug.room().seq > seq, beforeResync)
    if (!resynced) await guest.waitForTimeout(150)
  }
  assert.ok(resynced, `${game}: host answers resync with a full snapshot`)

  let steps = 0
  let finished = false
  while (steps++ < 160) {
    const progress = await Promise.all([host, guest].map((page, index) => page.evaluate(seat => {
      const d = window.cardsDebug
      const s = d.state()
      if (!s) return {phase: 'waiting'}
      if (s.phase === 'over') return {phase: 'over', result: s.result}
      const claimSeat = s.data?.claimSeat ?? -1
      const active = s.phase === 'claim' ? claimSeat : s.turn
      if (active !== seat) return {phase: s.phase, acted: false}
      const actions = s.actions.map(a => a.id)
      let action = ''
      if (actions.includes('bid')) action = 'bid'
      else if (actions.includes('nobid')) action = 'nobid'
      else if (actions.includes('huClaim')) action = 'huClaim'
      else if (actions.includes('hu')) action = 'hu'
      else if (actions.includes('play')) {
        const suggestion = d.suggest()
        if (!suggestion) action = actions.includes('pass') ? 'pass' : 'play'
        else {
          const ids = new Set(suggestion.map(card => card.id))
          for (const index of s.selection.slice()) d.select(index)
          for (let i = 0; i < s.seats[seat].hand.length; i++) if (ids.has(s.seats[seat].hand[i].id)) d.select(i)
          action = 'play'
        }
      } else if (actions.includes('pass')) action = 'pass'
      else if (actions.includes('discard')) {
        for (const index of s.selection.slice()) d.select(index)
        d.select(0)
        action = 'discard'
      }
      if (!action) return {phase: s.phase, acted: false}
      d.action(action)
      return {phase: s.phase, action, acted: true}
    }, index)))
    if (steps % 40 === 0) console.log('step', game, steps, JSON.stringify(await Promise.all([host, guest].map(p => p.evaluate(() => {
      const s = window.cardsDebug.state()
      return {phase: s?.phase, turn: s?.turn, prompt: s?.prompt, sel: s?.selection?.length, actions: s?.actions?.map(a => a.id), seq: window.cardsDebug.room().seq}
    })))))
    if (progress.some(p => p.phase === 'over')) { finished = true; break }
    if (progress.every(p => !p.acted)) await host.evaluate(() => window.cardsDebug.roomStep(2))
    await host.waitForTimeout(40)
  }
  assert.ok(finished, `${game}: online round settles within 160 steps (${steps} steps used)`)

  const settled = await until(guest, `${game}: guest settles`, () => {
    const s = window.cardsDebug.state()
    return s?.phase === 'over' && s.result ? {roundId: s.roundId, result: s.result, deltas: s.result.deltas} : null
  })
  assert.equal(settled.roundId, roundId, `${game}: both ends settle the same round`)
  const seatCount = game === 'mahjong' ? 4 : 3
  assert.ok(Array.isArray(settled.deltas) && settled.deltas.length === seatCount, `${game}: result carries per-seat deltas`)
  const hostResult = await until(host, `${game}: host settles`, () => {
    const s = window.cardsDebug.state()
    return s?.phase === 'over' && s.result ? s.result : null
  })
  assert.equal(hostResult.detail, settled.result.detail, `${game}: host and guest see the same result`)
  await guest.evaluate(() => { window.cardsDebug.settle(); window.cardsDebug.settle() })
  console.log(game, JSON.stringify({steps, hiddenCards: masked.theirs.length, result: settled.result}))
}

try {
  console.log('origin', origin)
  const host = await join(100001, {width: 640, height: 400})
  const guest = await join(100002, {width: 480, height: 300})
  console.log('players', JSON.stringify({
    host: await host.evaluate(() => window.cardsDebug.self()),
    guest: await guest.evaluate(() => window.cardsDebug.self()),
  }))

  // 斗地主走邀请入桌，另外两款走房间号加入，两种入口都覆盖。
  const rounds = process.env.CARDS_MP_GAME
    ? [[process.env.CARDS_MP_GAME, process.env.CARDS_MP_GAME === 'doudizhu']]
    : [['doudizhu', true], ['zipai', false], ['mahjong', false]]
  for (const [game, viaInvite] of rounds) await runRound(host, guest, game, viaInvite)

  await host.setViewportSize({width: 1280, height: 800})
  await host.evaluate(() => window.cardsDebug.open())
  await host.screenshot({path: 'captures/cards-multiplayer.png', timeout: 120000}).catch(error => {
    console.log('screenshot skipped', String(error).slice(0, 120))
  })
  assert.deepEqual(errors, [], 'no page errors')
  console.log('cards multiplayer suite passed')
} finally {
  await browser.close()
  await new Promise(resolve => site.httpServer.close(resolve))
}
