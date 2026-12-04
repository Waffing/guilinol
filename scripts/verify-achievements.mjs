import {telemetryPreview} from './telemetry-preview.mjs'
import assert from 'node:assert/strict'
import {chromium} from 'playwright'
import {preview} from 'vite'

// IDOK-643 成就库回归：140 个定义 / 13 分类 / 隐藏「？？？」/ 奖励格式 / 称号装饰装备 /
// 累计收入口径 / 事件钩子（含 GameEvent 与 window 事件）/ 搜索筛选排序 / 存档持久化 / 工具栏入口 /
// 称号衣橱（佩戴 / 条件解锁 / 购买）/ 成就奖励领取（单领 / 一键 / 幂等）。
const start = performance.now()
const server = await preview({plugins: [telemetryPreview], root: 'web', configFile: 'web/vite.config.ts', preview: {host: '127.0.0.1', port: 0}})
const base = `http://127.0.0.1:${server.httpServer.address().port}`
const url = base + '/?verify&mode=walk&flow=0'
let browser
try {
  browser = await chromium.launch({executablePath: process.env.CHROMIUM, args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader']})
  const page = await browser.newPage({viewport: {width: 1280, height: 720}})
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()) })
  await page.route('**/favicon.ico', route => route.fulfill({status: 204}))
  await page.route('**/stats.rcpd.cc/**', route => route.fulfill({status: 204, body: ''}))
  await page.route('**/api/t', route => route.fulfill({status: 204}))
  await page.route('**/api/live', route => route.fulfill({status: 200, contentType: 'application/json', body: '{"online":42}'}))

  await page.goto(url, {waitUntil: 'domcontentloaded', timeout: 120000})
  await page.waitForFunction(() => window.viewer?.walk?.active, null, {timeout: 300000, polling: 500})
  await page.waitForFunction(() => !!window.achievementsDebug, null, {timeout: 60000, polling: 250})
  // 加载遮罩带 document 级捕获监听，会吃掉合成点击；它可能以 hidden 状态留在 DOM 里，
  // 所以只等「没有可见遮罩」，真正的可点击性交给下面 elementFromPoint 的轮询。
  const veilGone = await page.waitForFunction(() => {
    const v = document.querySelector('.ld-veil')
    return !v || v.hidden || !v.isConnected
  }, null, {timeout: 60000, polling: 250}).then(() => true).catch(() => false)
  if (!veilGone) console.log('veil probe', JSON.stringify(await page.evaluate(() => {
    const v = document.querySelector('.ld-veil')
    return {present: !!v, hidden: v?.hidden, connected: v?.isConnected, errors: null}
  }).catch(e => ({note: String(e).slice(0, 200)}))))
  await page.waitForSelector('.dock-more', {state: 'attached', timeout: 300000})

  const catalog = await page.evaluate(() => {
    const d = window.achievementsDebug
    const byCat = {}
    for (const def of d.defs) byCat[def.category] = (byCat[def.category] || 0) + 1
    return {count: d.defs.length, byCat, hidden: d.defs.filter(x => x.hidden).length,
      pending: d.defs.filter(x => x.pending).length, points: d.defs.reduce((s, x) => s + x.points, 0),
      ids: new Set(d.defs.map(x => x.id)).size}
  })
  console.log('catalog', JSON.stringify(catalog))
  assert.equal(catalog.count, 140, 'achievement library has 140 entries')
  assert.equal(catalog.ids, 140, 'achievement ids are unique')
  assert.deepEqual(catalog.byCat, {start: 14, travel: 9, flight: 12, life: 13, wealth: 11, explore: 16, photo: 8, social: 8, quest: 10, style: 9, city: 10, cards: 12, hidden: 8})
  assert.equal(catalog.points, 3775, 'achievement point total')
  assert.ok(catalog.hidden >= 17 && catalog.pending >= 9, 'hidden + pending definitions exist')

  // 首登成就在 boot 里就该补发，称号签自动装备。
  const boot = await page.evaluate(() => ({
    state: window.achievementsDebug.state(),
    worn: document.querySelector('.dock-ach')?.dataset.worn ?? '',
    root: !!document.querySelector('.ach-root'),
    panelHidden: document.querySelector('.ach-panel')?.hidden,
  }))
  console.log('boot', JSON.stringify({points: boot.state.points, logins: boot.state.stats.logins, unlocked: Object.keys(boot.state.unlocked), worn: boot.worn}))
  assert.ok(boot.root, 'achievement UI is mounted')
  assert.ok(boot.state.unlocked.first_login, '首次登录成就在启动时解锁')
  assert.equal(boot.state.stats.logins, 1, 'login counted once')
  assert.ok(boot.state.points >= 5, 'achievement points awarded')
  assert.equal(boot.state.title, 'first_login', 'first title auto-equipped')
  assert.ok(boot.worn.includes('初来乍到'), `dock entry shows the title: ${boot.worn}`)
  assert.equal(await page.locator('.ach-chip,.ach-worn').count(), 0, 'nothing floats over the HUD')
  assert.equal(boot.panelHidden, true, 'panel starts closed')

  // 工具栏「成就」入口打开面板；140 条、13 个分类 + 全部。
  await page.waitForFunction(() => {
    const more = document.querySelector('.dock-more')
    if (!(more instanceof HTMLElement)) return false
    if (document.querySelector('#dock-menu')?.hasAttribute('hidden')) more.click()
    const entry = document.querySelector('.dock-ach')
    if (!entry) return false
    const rect = entry.getBoundingClientRect()
    if (!rect.width) return false
    const hit = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2)
    return !!hit && entry.contains(hit)
  }, null, {timeout: 180000, polling: 250})
  await page.evaluate(() => document.querySelector('.dock-ach')?.click())
  // 面板靠 rAF 加 .show；SwiftShader 冷启动偶尔把首帧饿死几十秒，放宽等待而不是绕过入口。
  await page.waitForFunction(() => { const p = document.querySelector('.ach-panel'); return !!p && !p.hidden && p.classList.contains('show') }, null, {timeout: 90000, polling: 150})
  const panel = await page.evaluate(() => ({
    items: document.querySelectorAll('.ach-list .ach-item').length,
    tabs: document.querySelectorAll('.ach-tab').length,
    total: (document.querySelector('.ach-total')?.textContent ?? '').trim(),
    points: (document.querySelector('.ach-points b')?.textContent ?? '').trim(),
    hiddenCard: (() => { const li = document.querySelector('.ach-item.hidden-ach'); return li ? li.textContent : null })(),
    pendingCard: (() => { const li = document.querySelector('.ach-pending'); return li ? li.textContent : null })(),
    reward: (() => { const em = document.querySelector('.ach-item em'); return em ? em.textContent : null })(),
    firstRow: (() => { const li = document.querySelector('.ach-item'); return li ? li.textContent : null })(),
    tabAll: (document.querySelector('.ach-tab')?.textContent ?? '').trim(),
    rank: (document.querySelector('.ach-rank')?.textContent ?? '').trim(),
    tools: !!document.querySelector('.ach-tools'),
    count: (document.querySelector('.ach-count')?.textContent ?? '').trim(),
    // 视觉层：环形点数、总完成度、模态遮罩、分类印文、稀有度分档、搜索图标。
    ring: (() => { const r = document.querySelector('.ach-ring'); return r ? r.style.getPropertyValue('--p') : null })(),
    overall: (document.querySelector('.ach-overall-txt')?.textContent ?? '').trim(),
    scrim: !!document.querySelector('.ach-scrim'),
    searchIco: !!document.querySelector('.ach-search-ico'),
    glyphTabs: document.querySelectorAll('.ach-tab[data-ico]').length,
    tiers: [...new Set([...document.querySelectorAll('.ach-item[data-tier]')].map(n => n.dataset.tier))].sort(),
    sealGlyphs: [...new Set([...document.querySelectorAll('.ach-item .ach-seal')].map(n => n.textContent.trim()))].length,
  }))
  console.log('panel', JSON.stringify({items: panel.items, tabs: panel.tabs, total: panel.total, points: panel.points, reward: panel.reward}))
  assert.equal(panel.items, 140, 'panel renders all 140 achievements')
  assert.equal(panel.tabs, 14, '全部 + 十三类 tabs')
  assert.match(panel.tabAll, /全部 \d+\/140/, 'category tabs show completion counts')
  assert.match(panel.total, /已达成 \d+ \/ 140/, 'header shows progress out of 140')
  assert.match(panel.reward, /\+5 成就点/, 'reward starts with achievement points')
  assert.ok(panel.hiddenCard && panel.hiddenCard.includes('？？？') && panel.hiddenCard.includes('线索'), `hidden shows ??? + hint: ${panel.hiddenCard}`)
  assert.ok(panel.pendingCard && panel.pendingCard.includes('待开放'), 'pending achievements are marked')
  assert.ok(panel.firstRow && panel.firstRow.includes('称号'), 'title rewards are listed')
  assert.ok(panel.tools, 'search/filter/sort toolbar is present')
  assert.match(panel.rank, /成就等级/, 'achievement rank shown')
  assert.match(panel.count, /显示 \d+ \/ 140/, 'result count shown')
  assert.ok(panel.ring && panel.ring.endsWith('%'), 'points ring has a conic-gradient percentage')
  assert.match(panel.overall, /^\d+\.\d%$/, 'overall completion percent is rendered')
  assert.ok(panel.scrim && panel.searchIco, 'modal scrim + search icon present')
  assert.equal(panel.glyphTabs, 14, 'every category tab carries a seal glyph')
  assert.deepEqual(panel.tiers, ['common', 'fine', 'rare'], 'rarity tiers are applied to cards')
  assert.ok(panel.sealGlyphs >= 8, 'per-category seal glyphs vary across the list')
  // 面板有 .32s 进场动画，等它落定再截图，避免拍到半透明状态。
  await page.waitForTimeout(500)
  await page.screenshot({path: 'captures/achievements-panel.png'})

  // 增量：修好的目标值单位（百公里 = 100 公里、两小时 = 2 小时）。
  const fixed = await page.evaluate(() => {
    const d = window.achievementsDebug
    const pick = id => { const x = d.defs.find(y => y.id === id); return {goal: x.goal, unit: x.unit} }
    return {bike: pick('bike_100km'), car: pick('car_100km'), drone: pick('drone_100km'), heli: pick('heli_100km'), f2h: pick('flight_2h')}
  })
  for (const [key, val] of Object.entries(fixed)) {
    const expected = key === 'f2h' ? 2 : 100
    assert.equal(val.goal, expected, `${key} goal uses the unit shown in the panel`)
  }

  // 增量：搜索 / 状态筛选 / 排序 / 空态确实生效。
  const ui = await page.evaluate(() => {
    const p = document.querySelector('.ach-panel')
    const search = p.querySelector('.ach-search')
    const fire = (el, type) => el.dispatchEvent(new Event(type, {bubbles: true}))
    search.value = '象鼻山'; fire(search, 'input')
    const searched = document.querySelectorAll('.ach-list .ach-item').length
    search.value = '__no_such_achievement__'; fire(search, 'input')
    const empty = !!document.querySelector('.ach-empty')
    search.value = ''; fire(search, 'input')
    const status = p.querySelector('.ach-status')
    status.value = 'hidden'; fire(status, 'change')
    const items = [...document.querySelectorAll('.ach-list .ach-item')]
    const hiddenOnly = items.length > 0 && items.every(li => li.classList.contains('hidden-ach'))
    status.value = 'all'; fire(status, 'change')
    const sort = p.querySelector('.ach-sort')
    sort.value = 'points'; fire(sort, 'change')
    const topReward = (document.querySelector('.ach-item em')?.textContent ?? '').trim()
    sort.value = 'default'; fire(sort, 'change')
    return {searched, empty, hiddenOnly, hiddenCount: items.length, topReward}
  })
  console.log('ui', JSON.stringify(ui))
  assert.ok(ui.searched > 0 && ui.searched < 140, 'search narrows the list')
  assert.ok(ui.empty, 'no-result state renders')
  assert.ok(ui.hiddenOnly && ui.hiddenCount >= 17, 'hidden filter shows only hidden achievements')
  assert.match(ui.topReward, /\+200 成就点/, 'points sort puts the 200-point achievement first')

  // 隐藏成就的名字、称号都搜不到；Esc 与点遮罩都能关。
  const leak = await page.evaluate(() => {
    const search = document.querySelector('.ach-search'), go = v => { search.value = v; search.dispatchEvent(new Event('input')) }
    go('月光族'); const hits = document.querySelectorAll('.ach-list .ach-item').length
    go('rich_poor'); const ids = document.querySelectorAll('.ach-list .ach-item').length
    go(''); return {hits, ids}
  })
  assert.deepEqual(leak, {hits: 0, ids: 0}, 'locked hidden achievements are not searchable by name, title or id')
  await page.evaluate(() => document.activeElement?.blur())
  await page.keyboard.press('Escape')
  await page.waitForFunction(() => document.querySelector('.ach-panel').hidden, null, {timeout: 30000})
  await page.evaluate(() => window.achievementsDebug.open())
  await page.evaluate(() => document.querySelector('.ach-scrim').click())
  await page.waitForFunction(() => document.querySelector('.ach-panel').hidden, null, {timeout: 30000})
  for (const [width, height] of [[844, 390], [390, 844]]) {
    await page.setViewportSize({width, height})
    await page.evaluate(() => window.achievementsDebug.open())
    await page.waitForFunction(() => { const p = document.querySelector('.ach-panel'); return !p.hidden && getComputedStyle(p).transform === 'none' }, null, {timeout: 60000})
    const fit = await page.evaluate(() => {
      const card = document.querySelector('.ach-item').getBoundingClientRect(), close = document.querySelector('.ach-close').getBoundingClientRect()
      return {card: card.top >= 0 && card.bottom <= innerHeight, close: close.width >= 44 && close.right <= innerWidth && close.top >= -8}
    })
    assert.deepEqual(fit, {card: true, close: true}, `a full card and the close button fit ${width}x${height}`)
    await page.screenshot({path: `captures/achievements-${width}x${height}.png`})
  }
  await page.setViewportSize({width: 1280, height: 720})

  // 分类切换只显示该类。
  await page.evaluate(() => document.querySelector('.ach-tab[data-cat="wealth"]')?.click())
  const wealthCount = await page.evaluate(() => document.querySelectorAll('.ach-list .ach-item').length)
  assert.equal(wealthCount, 11, 'category filter shows 11 wealth achievements')
  await page.evaluate(() => document.querySelector('.ach-tab[data-cat="all"]')?.click())

  // 累计收入：花钱不扣 earned，收入类成就按 earned 解锁。
  const wealth = await page.evaluate(() => {
    const d = window.achievementsDebug
    d.reset()
    d.money(12000)
    d.emit({type: 'money:change', delta: 200, balance: 0, reason: 'shared_ebike_compensation', txId: 'x'})
    d.money(-9000)
    return {state: d.state(), progress: d.progress(d.defs.find(x => x.id === 'earn_10k'))}
  })
  console.log('wealth', JSON.stringify({earned: wealth.state.stats.earned, spent: wealth.state.stats.spent, trades: wealth.state.stats.trades, unlocked: Object.keys(wealth.state.unlocked)}))
  assert.equal(wealth.state.stats.earned, 12000, 'income accumulates')
  assert.equal(wealth.state.stats.spent, 9000, 'spending recorded separately')
  assert.equal(wealth.state.stats.trades, 2, 'both directions count as trades')
  assert.ok(wealth.state.unlocked.earn_10k, '万元户 unlocked from cumulative income')
  assert.equal(wealth.progress.value, wealth.progress.goal, 'progress clamps at the goal')
  assert.equal(wealth.progress.done, true, '万元户 shows as achieved')

  // 事件钩子：聊天 / 反馈 / 吸烟 / 嗦粉 / 钓鱼 / 拍照 / 喇叭 / 炸机 / 维修。
  const events = await page.evaluate(() => {
    const d = window.achievementsDebug
    d.reset()
    const fire = (name, detail) => window.dispatchEvent(new CustomEvent(name, {detail}))
    fire('glol:chat-sent', {text:'桂林好美 😀'})
    fire('glol:feedback-submitted', {})
    fire('glol:smoke-lit', {})
    fire('glol:noodle-eaten', {})
    fire('fishing:cast', {})
    fire('fishing:catch', {speciesId:'carp', weight:12.5, name:'大鲤鱼'})
    fire('glol:photo-saved', {aerial:true, landmark:'elephant', night:true, rain:true, sunrise:true})
    fire('glol:vehicle-ui:action', {action:'car-horn', value:true})
    fire('glol:drone-crash', {cause:'落水', damage:100})
    fire('glol:drone-repair', {id:'fpv'})
    return {state: d.state(), fishBig: d.progress(d.defs.find(x => x.id === 'fish_big'))}
  })
  const st = events.state.stats
  console.log('events', JSON.stringify({chats: st.chats, chatEmojis: st.chatEmojis, feedbacks: st.feedbacks, cigarettes: st.cigarettes,
    noodles: st.noodles, foods: st.foods, fish: st.fish, fishWeightG: st.fishWeightG, fishSpecies: st.fishSpecies,
    photos: st.photos, photoNight: st.photoNight, photoRain: st.photoRain, photoSunrise: st.photoSunrise, photoAerial: st.photoAerial,
    photoLandmarks: st.photoLandmarks, carHorns: st.carHorns, droneSwims: st.droneSwims, droneCrashesHard: st.droneCrashesHard, droneRepairs: st.droneRepairs,
    unlocked: Object.keys(events.state.unlocked).length}))
  assert.equal(st.chats, 1); assert.ok(st.chatEmojis >= 1)
  assert.equal(st.feedbacks, 1); assert.equal(st.cigarettes, 1)
  assert.equal(st.noodles, 1)
  assert.equal(st.fish, 1); assert.equal(st.fishWeightG, 12500); assert.ok(st.fishSpecies.includes('carp'))
  assert.ok(events.state.unlocked.fish_big, '巨物猎手 unlocked from a 12.5 kg fish')
  assert.equal(st.photos, 1); assert.equal(st.photoNight, 1); assert.equal(st.photoRain, 1)
  assert.equal(st.photoSunrise, 1); assert.equal(st.photoAerial, 1); assert.ok(st.photoLandmarks.includes('elephant'))
  assert.equal(st.carHorns, 1); assert.equal(st.droneSwims, 1); assert.equal(st.droneCrashesHard, 1); assert.equal(st.droneRepairs, 1)
  assert.ok(events.state.unlocked.drone_swim, 'hidden 无人机潜水 unlocked by 落水')

  // 增量：GameEvent（任务/罚单/撞车/商店/装扮/车库/试驾）与 window 事件型成就。
  const extra = await page.evaluate(() => {
    const d = window.achievementsDebug
    d.reset()
    document.querySelectorAll('.ach-toasts .ach-toast').forEach(n => n.remove())
    const emit = e => d.emit(e)
    const fire = (name, detail) => window.dispatchEvent(new CustomEvent(name, {detail}))
    emit({type: 'mission:start', id: 'taxi-01', title: '出租车'})
    emit({type: 'mission:done', id: 'taxi-01', reward: 500, firstClear: true})
    emit({type: 'mission:fail', id: 'race-01', reason: 'timeout'})
    emit({type: 'mission:abandon', id: 'race-02'})
    emit({type: 'fine', amount: 200, reason: 'speeding'})
    emit({type: 'crash', severity: 1})
    emit({type: 'shop:buy', shopId: 'wangcheng', itemType: 'drink_item', itemId: 'milk-tea', price: 12, txId: 't1'})
    emit({type: 'outfit:equip', equipped: {}})
    emit({type: 'garage:summon', vehicleId: 'ebike', pos: [0, 0, 0], yaw: 0})
    emit({type: 'garage:mod', vehicleId: 'ebike', upgrades: {}, visual: {}})
    emit({type: 'garage:service', vehicleId: 'ebike', batteryPct: 100, durabilityPct: 100, cost: 20})
    emit({type: 'testride:start', shopId: 's', modelId: 'm', expiresAt: Date.now() + 1000})
    fire('combat:hit', {dmg: 10}); fire('glol:punch-landed')
    fire('fishing:bag-full', {}); fire('fishing:bag-full', {})
    for (const phase of ['start', 'impact', 'rest']) fire('walk:ebike-tipover', {phase})
    fire('walk:boat-light', {lit: true}); fire('walk:boat-light', {lit: false})
    fire('walk:hail', {}); fire('glol:bike-located')
    fire('crowd:bump', {})
    for (let i = 0; i < 6; i++) fire('walk:knockdown-mash', {})
    fire('mifen:cooking-stage', {}); fire('glol:mifen-station')
    fire('glol:avatar-change', {}); fire('glol:avatar-saved')
    fire('glol:drink-served', {itemName: '珍珠奶茶'})
    const state = JSON.parse(JSON.stringify(d.state()))
    return {state, toasts: document.querySelectorAll('.ach-toasts .ach-toast').length}
  })
  const xs = extra.state.stats
  console.log('extra', JSON.stringify({missionsDone: xs.missionsDone, missionReward: xs.missionReward,
    fines: xs.fines, purchases: xs.purchases, drinkBuys: xs.drinkBuys, drinksServed: xs.drinksServed,
    punches: xs.punches, cookingStages: xs.cookingStages, toasts: extra.toasts,
    unlocked: Object.keys(extra.state.unlocked).length}))
  assert.equal(xs.missionsStarted, 1); assert.equal(xs.missionsDone, 1)
  assert.equal(xs.missionFirstClear, 1); assert.equal(xs.missionReward, 500)
  assert.equal(xs.missionsFailed, 1); assert.equal(xs.missionsAbandoned, 1)
  assert.equal(xs.fines, 1); assert.equal(xs.finesAmount, 200)
  assert.equal(xs.crashes, 1); assert.equal(xs.purchases, 1); assert.equal(xs.drinkBuys, 1)
  assert.equal(xs.outfits, 1); assert.equal(xs.garageSummons, 1)
  assert.equal(xs.garageMods, 1); assert.equal(xs.garageServices, 1); assert.equal(xs.testRides, 1)
  assert.equal(xs.punches, 1); assert.equal(xs.bagFull, 1); assert.equal(xs.ebikeTipovers, 1)
  assert.equal(xs.boatLights, 1); assert.equal(xs.hails, 1); assert.equal(xs.crowdBumps, 1)
  assert.equal(xs.knockdownMas, 1); assert.equal(xs.cookingStages, 1)
  assert.equal(xs.avatarChanges, 1); assert.equal(xs.drinksServed, 1)
  assert.ok(extra.state.unlocked.mission_first, '任务成就由 GameEvent 解锁')
  assert.ok(extra.state.unlocked.fine_first, '罚单隐藏成就由 GameEvent 解锁')
  assert.ok(extra.state.unlocked.first_buy, '购买成就由 shop:buy 解锁')
  assert.ok(extra.state.unlocked.first_drink, '奶茶购买成就解锁')
  assert.ok(extra.toasts <= 4, `一次批量解锁 toast 限流到 4 张以内，实际 ${extra.toasts}`)

  // tick 喂飞行姿态：起飞次数 / 高度 / 区域探索 / 里程累计。
  const flown = await page.evaluate(() => {
    const d = window.achievementsDebug
    d.reset()
    const base = {dt:0.1, x:-685, z:1182, vehicle:'foot', hour:21, weather:'clear', heli:null, bikeDown:false, landed:true,
      drone:{x:-685, y:1200, z:1182, active:true}}
    d.tick({...base, drone:null, landed:false})
    const camera = d.state().stats.regions.length
    d.tick({...base, drone:null, hour:12})
    const day = d.state().stats.nightRegions.length
    d.tick(base)
    d.tick({...base, dt:0.1, x:-685, z:1190, drone:{x:-685, y:1400, z:1190, active:true}})
    d.tick({...base, dt:0.1, x:-685, z:1200, drone:null})
    window.achSpot = {camera, day}
    d.add({}) // force an evaluate so event/tick-driven unlocks land within this tick
    return d.state()
  })
  console.log('tick', JSON.stringify({droneFlights: flown.stats.droneFlights, droneMaxAlt: flown.stats.droneMaxAlt,
    droneSessionMs: flown.stats.droneSessionMs, regions: flown.stats.regions, landmarks: flown.stats.landmarks,
    nightRegions: flown.stats.nightRegions, unlocked: Object.keys(flown.unlocked)}))
  assert.deepEqual(await page.evaluate(() => window.achSpot), {camera: 0, day: 0}, 'a flying camera discovers nothing; daytime is not night')
  assert.ok(flown.unlocked.first_drone, '首次无人机起飞成就由 tick 解锁')
  assert.equal(flown.stats.droneFlights, 1, 'one takeoff counted across frames')
  assert.equal(flown.stats.droneMaxAlt, 1400, 'max altitude recorded')
  assert.ok(flown.stats.regions.includes('spot-elephant'), 'walking/drone position reveals a region')
  assert.ok(flown.stats.landmarks.includes('elephant'), 'nearby landmark discovered')
  assert.ok(flown.stats.nightRegions.includes('spot-elephant'), 'night exploration tracked')

  // 称号 + 装饰装备：解锁时会自动装备第一个称号/装饰，所以按钮是「切换」语义。
  const equip = await page.evaluate(() => {
    const d = window.achievementsDebug
    d.reset()
    d.add({earned:100000000})
    // state() 是活对象，必须快照，否则两次读取序列化出来都是最终态。
    const snap = () => JSON.parse(JSON.stringify(d.state()))
    const before = snap()
    const titleBtn = document.querySelector('.ach-equip[data-title="earn_100m"]')
    const titleChanged = titleBtn ? (titleBtn.click(), snap().title) : null
    const frameBtn = document.querySelector('.ach-frame[data-frame="frame-gold"]')
    const frameOff = frameBtn ? (frameBtn.click(), snap().frame) : null
    const frameBtn2 = document.querySelector('.ach-frame[data-frame="frame-gold"]')
    const frameOn = frameBtn2 ? (frameBtn2.click(), snap().frame) : null
    return {before, titleChanged, frameOff, frameOn, titleBtn: !!titleBtn, frameBtn: !!frameBtn}
  })
  console.log('equip', JSON.stringify({beforeTitle: equip.before.title, autoFrame: equip.before.frame,
    frames: equip.before.frames, titleChanged: equip.titleChanged, frameOff: equip.frameOff, frameOn: equip.frameOn}))
  assert.ok(equip.before.unlocked.earn_100m, '亿元户 unlocked')
  assert.ok(equip.before.frames.includes('frame-gold'), 'gold frame granted')
  assert.equal(equip.before.frame, 'frame-gold', 'first decor is auto-equipped')
  assert.equal(equip.titleChanged, 'earn_100m', 'title equip switches to the chosen title')
  assert.equal(equip.frameOff, null, 'frame button toggles the decor off')
  assert.equal(equip.frameOn, 'frame-gold', 'frame button toggles the decor back on')

  // 存档落盘 + 重载后仍在（云合并口径）。
  const saved = await page.evaluate(() => {
    const raw = JSON.parse(localStorage.getItem('glol.achievements.v1') ?? 'null')
    return {hasBlock: !!raw, version: raw?.version, unlocked: Object.keys(raw?.unlocked ?? {}).length}
  })
  console.log('saved', JSON.stringify(saved))
  assert.ok(saved.hasBlock && saved.version === 1, 'achievements persisted under their own key')
  assert.ok(saved.unlocked >= 1, 'unlocked achievements persisted')
  await page.reload({waitUntil: 'domcontentloaded', timeout: 120000})
  await page.waitForFunction(() => !!window.achievementsDebug, null, {timeout: 300000, polling: 500})
  const restored = await page.evaluate(() => window.achievementsDebug.state())
  assert.ok(restored.unlocked.earn_100m, 'unlock survives reload')
  assert.equal(restored.frame, 'frame-gold', 'equipped frame survives reload')
  assert.equal(restored.stats.logins, 1, 'login counted once after the reset')
  await page.reload({waitUntil: 'domcontentloaded', timeout: 120000})
  await page.waitForFunction(() => !!window.achievementsDebug, null, {timeout: 300000, polling: 500})
  const second = await page.evaluate(() => window.achievementsDebug.state())
  assert.equal(second.stats.logins, 2, 'login counter increments across sessions')
  assert.ok(second.unlocked.earn_100m, 'unlocks remain after a second reload')

  // ── 称号系统：三类目录 / 佩戴牌 / 条件解锁 / 购买型称号 / 成就奖励领取 ──
  const titleCatalog = await page.evaluate(() => {
    const d = window.achievementsDebug
    const kinds = {}
    for (const t of d.titles) kinds[t.kind] = (kinds[t.kind] || 0) + 1
    const byId = new Map(d.titles.map(t => [t.id, t]))
    return {
      count: d.titles.length, declared: d.titleCount, ids: new Set(d.titles.map(t => t.id)).size,
      kinds, declaredKinds: d.titleKindCount,
      achFirst: byId.get('ach:first_login') ?? null,
      buyBoat: byId.get('buy:boat') ?? null,
      buyLegend: byId.get('buy:legend') ?? null,
      unlockPhoto: byId.get('unlock:photo') ?? null,
    }
  })
  console.log('titles', JSON.stringify({count: titleCatalog.count, kinds: titleCatalog.kinds}))
  assert.equal(titleCatalog.count, 163, 'title wardrobe has 163 entries (140 achievement + 11 unlock + 12 purchase)')
  assert.equal(titleCatalog.ids, 163, 'title ids are unique')
  assert.equal(titleCatalog.count, titleCatalog.declared, 'declared title count matches catalog')
  assert.deepEqual(titleCatalog.kinds, titleCatalog.declaredKinds, 'kind counts match exported summary')
  assert.equal(titleCatalog.achFirst?.name, '初来乍到', 'achievement title derives from catalog')
  assert.equal(titleCatalog.buyBoat?.price, 120, 'purchasable title carries a yuan price')
  assert.equal(titleCatalog.buyLegend?.minPoints, 2000, 'prestige title carries a points gate')
  assert.equal(titleCatalog.unlockPhoto?.unlock?.kind, 'stat', 'unlock title carries a condition')

  // 佩戴：解锁成就后称号自动进衣橱并戴上；HUD 佩戴牌、卸下、规范 id / 旧成就 id 双入口。
  await page.waitForSelector('.dock-ach', {state: 'attached', timeout: 300000})
  const wear = await page.evaluate(() => {
    const d = window.achievementsDebug
    d.reset()
    d.add({earned: 100000000})
    const snap = () => JSON.parse(JSON.stringify(d.state()))
    const boot = snap()
    d.open(undefined, 'titles')
    const view = document.querySelector('.ach-titles-view')
    const wornText = document.querySelector('.dock-ach')?.dataset.worn ?? ''
    const viewHidden = view?.hidden
    const cards = document.querySelectorAll('.ach-title-grid .ach-title-card')
    const owned = document.querySelectorAll('.ach-title-grid .ach-title-card[data-owned="true"]')
    const equipped = document.querySelectorAll('.ach-title-grid .ach-title-card[data-equipped="true"]')
    const unwear = document.querySelector('.ach-unwear')
    unwear?.click()
    const afterUnwear = snap()
    d.equipTitle('ach:earn_100m')
    const byCanonical = snap()
    d.equipTitle('earn_1k')
    const byLegacy = snap()
    return {boot, viewHidden, cards: cards.length, owned: owned.length, equipped: equipped.length,
      wornText, afterUnwear, byCanonical, byLegacy,
      viewTabOn: document.querySelector('.ach-view-tab.on')?.dataset.view}
  })
  console.log('wear', JSON.stringify({owned: wear.boot.titles?.length, titleId: wear.boot.titleId, title: wear.boot.title,
    cards: wear.cards, ownedCards: wear.owned, equippedCards: wear.equipped, viewTabOn: wear.viewTabOn}))
  assert.ok(wear.boot.titles.includes('ach:first_money'), 'achievement title auto-added to wardrobe')
  assert.ok(wear.boot.titleId?.startsWith('ach:'), 'equipped title uses a canonical id')
  assert.equal(wear.boot.title, 'first_money', 'legacy title field mirrors achievement id')
  assert.equal(wear.viewHidden, false, 'title wardrobe view is visible')
  assert.equal(wear.viewTabOn, 'titles', 'view tab switches to 称号衣橱')
  assert.equal(wear.cards, 163, 'all titles render in the wardrobe')
  assert.ok(wear.owned >= 8 && wear.equipped === 1, 'owned/equipped cards are marked')
  assert.ok(wear.wornText.includes('漓江新秀'), `HUD badge wears the title: ${wear.wornText}`)
  assert.equal(wear.afterUnwear.titleId, null, 'unwear clears the equipped title')
  assert.equal(wear.afterUnwear.title, null, 'unwear clears the legacy mirror too')
  assert.equal(wear.byCanonical.titleId, 'ach:earn_100m', 'equip by canonical id works')
  assert.equal(wear.byCanonical.title, 'earn_100m', 'canonical equip keeps legacy mirror')
  assert.equal(wear.byLegacy.titleId, 'ach:earn_1k', 'equip by legacy achievement id still works')
  assert.equal(wear.byLegacy.title, 'earn_1k')

  // 条件解锁：喂统计后由 evaluate 自动授予，不依赖手动领取。
  const unlockedTitles = await page.evaluate(() => {
    const d = window.achievementsDebug
    d.reset()
    d.add({photos: 100, earned: 100000000})
    const st = JSON.parse(JSON.stringify(d.state()))
    return {titles: st.titles, points: st.points}
  })
  console.log('unlock titles', JSON.stringify({photo: unlockedTitles.titles.includes('unlock:photo'),
    rich: unlockedTitles.titles.includes('unlock:rich'), points: unlockedTitles.points}))
  assert.ok(unlockedTitles.titles.includes('unlock:photo'), 'photo milestone title auto-unlocks from stats')
  assert.ok(unlockedTitles.titles.includes('unlock:rich'), 'income milestone title auto-unlocks from stats')

  // 购买型称号：走 commerce 六步交易（真实扣款 / 幂等 / 门槛），购得后自动佩戴。
  const purchase = await page.evaluate(() => {
    const d = window.achievementsDebug
    d.reset()
    const funded = d.fund(20000)
    d.equipTitle(null)
    const before = JSON.parse(JSON.stringify(d.state()))
    const first = d.buyTitle('buy:boat')
    const after = JSON.parse(JSON.stringify(d.state()))
    d.equipTitle('buy:boat')
    const worn = JSON.parse(JSON.stringify(d.state()))
    const again = d.buyTitle('buy:boat')
    const gated = d.buyTitle('buy:legend')
    return {funded, before, first, after, worn, again, gated}
  })
  console.log('purchase', JSON.stringify({funded: purchase.funded.credited, charged: purchase.first.charged,
    code: purchase.first.code, owned: purchase.after.titles.includes('buy:boat'), titleId: purchase.worn.titleId,
    again: purchase.again.code, gated: purchase.gated.code, spent: purchase.after.stats.spent}))
  assert.ok(purchase.funded.ok && purchase.funded.credited === 20000, 'verify fund credits real balance')
  assert.equal(purchase.first.ok, true, 'title purchase succeeds')
  assert.equal(purchase.first.code, 'OK')
  assert.equal(purchase.first.charged, 120, 'authoritative price charged')
  assert.ok(purchase.after.titles.includes('buy:boat'), 'purchased title enters the wardrobe')
  assert.equal(purchase.worn.titleId, 'buy:boat', 'purchased title can be worn')
  assert.equal(purchase.worn.title, null, 'purchase-type wear has no legacy achievement id')
  assert.equal(purchase.after.stats.spent, 120, 'purchase is recorded as spending')
  assert.equal(purchase.again.code, 'ALREADY_OWNED', 'buying twice is rejected')
  assert.equal(purchase.gated.code, 'TITLE_LOCKED', 'prestige title gate is enforced')
  assert.ok((purchase.gated.reason ?? '').includes('成就点'), 'gate failure explains the requirement')

  // 成就奖励：单领现金 / 幂等 / 一键领取 / 面板奖励条与领取按钮状态。
  const rewards = await page.evaluate(() => {
    const d = window.achievementsDebug
    d.reset()
    d.add({earned: 100})
    const before = JSON.parse(JSON.stringify(d.state()))
    const single = d.claimReward('first_money')
    const afterSingle = JSON.parse(JSON.stringify(d.state()))
    const twice = d.claimReward('first_money')
    const claimableBeforeAll = d.claimable()
    const all = d.claimAll()
    const afterAll = JSON.parse(JSON.stringify(d.state()))
    const claimableAfterAll = d.claimable()
    d.open(undefined, 'achievements')
    return {before, single, afterSingle, twice, claimableBeforeAll, all, afterAll, claimableAfterAll,
      rewardBar: (document.querySelector('.ach-rewards-count')?.textContent ?? '').trim(),
      claimButtons: document.querySelectorAll('.ach-claim').length,
      disabledClaims: document.querySelectorAll('.ach-claim:disabled').length}
  })
  console.log('rewards', JSON.stringify({single: rewards.single, twice: rewards.twice.code,
    claimableBeforeAll: rewards.claimableBeforeAll, all: rewards.all, claimed: Object.keys(rewards.afterAll.claimed).length}))
  assert.ok(rewards.before.unlocked.first_money, 'first_money unlocked before claiming')
  assert.equal(rewards.single.ok, true, 'single reward claim succeeds')
  assert.equal(rewards.single.credited, 150, 'reward yuan = points * 15 (10 pts = 150)')
  assert.ok(rewards.afterSingle.claimed.first_money, 'claim is marked in the save')
  assert.equal(rewards.afterSingle.stats.earned, 100 + 150, 'reward credit counts as cumulative income')
  assert.equal(rewards.twice.code, 'ALREADY_CLAIMED', 'double claim is rejected')
  assert.ok(rewards.claimableBeforeAll >= 1, 'claimable count tracks pending rewards')
  assert.equal(rewards.all.ok, true, 'claim-all succeeds')
  assert.ok(rewards.all.count >= 1 && rewards.all.credited > 0, 'claim-all pays the remaining rewards')
  assert.equal(rewards.claimableAfterAll, 0, 'no claimable rewards remain')
  assert.match(rewards.rewardBar, /待领取 0 份/, 'reward bar shows zero pending')
  assert.ok(rewards.claimButtons > 0 && rewards.claimButtons === rewards.disabledClaims, 'all claim buttons are disabled after claim-all')

  // 新字段落盘：称号衣橱 / 佩戴 / 已领奖励都落盘。
  const persisted = await page.evaluate(() => {
    const a = JSON.parse(localStorage.getItem('glol.achievements.v1') ?? '{}')
    return {titles: Array.isArray(a.titles) ? a.titles.length : -1, titleId: a.titleId ?? null,
      claimed: Object.keys(a.claimed ?? {}).length}
  })
  console.log('persisted titles', JSON.stringify(persisted))
  assert.ok(persisted.titles > 0, 'title wardrobe persisted')
  assert.ok(persisted.claimed > 0, 'claimed rewards persisted')

  // 称号衣橱截图（重载后 SwiftShader 下启动幕会挂很久，先摘掉再拍；文件写入偶发超时则放行）。
  await page.evaluate(() => {
    window.achievementsDebug.open(undefined, 'titles')
    // 启动幕 #boot / .ld-veil 的 z-index 高于面板；只隐藏不移除，避免打断仍在跑的 loader.stage。
    const boot = document.querySelector('#boot')
    const veil = document.querySelector('.ld-veil')
    if (boot) boot.style.display = 'none'
    if (veil) veil.style.display = 'none'
  })
  await page.waitForFunction(() => {
    const p = document.querySelector('.ach-panel')
    return !!p && !p.hidden && p.classList.contains('show') && document.querySelectorAll('.ach-title-grid .ach-title-card').length > 0
  }, null, {timeout: 90000, polling: 200}).catch(() => {})
  await page.waitForTimeout(300)
  try { await page.screenshot({path: 'captures/achievements-titles.png', timeout: 120000}) } catch (e) { console.log('titles screenshot skipped', String(e).slice(0, 120)) }

  assert.deepEqual(errors, [], 'no page errors')
  console.log(`achievements suite passed in ${((performance.now() - start) / 1000).toFixed(1)}s`)
} finally {
  await browser?.close()
  await new Promise(resolve => server.httpServer.close(resolve))
}
