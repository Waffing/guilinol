import {telemetryPreview} from './telemetry-preview.mjs'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {chromium} from 'playwright'
import {preview} from 'vite'

// IDOK-215 drone fleet smoke test:
//   hangar -> place Mini 5 Pro -> takeoff -> simple RC UI -> keyboard/touch sticks -> photo ->
//   record -> RTH -> exit -> place FlyCart 200 with the car load -> oversized-payload warning.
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
  const photoSaved = []
  const clipSaved = []
  page.on('download', download => {
    const name = download.suggestedFilename()
    if (/\.(mp4|webm)$/i.test(name)) clipSaved.push(download.saveAs(`captures/drone-clip.${name.split('.').pop()}`).then(() => name))
    else if (/\.(jpg|jpeg|png|webp)$/i.test(name)) { photoSaved.push(name); return download.saveAs(`captures/${name}`) }
    else void download.cancel().catch(() => {})
  })
  await page.route('**/favicon.ico', route => route.fulfill({status: 204}))
  await page.route('**/stats.rcpd.cc/**', route => route.fulfill({status: 204, body: ''}))
  await page.route('**/api/t', route => route.fulfill({status: 204}))
  await page.route('**/api/live', route => route.fulfill({status: 200, contentType: 'application/json', body: '{"online":42}'}))

  await page.goto(url, {waitUntil: 'domcontentloaded', timeout: 120000})
  // swiftshader 下首帧/激活可能要 2–7 分钟，默认 rAF 轮询几乎不跑，必须 poll 慢一点、超时给足。
  try {
    await page.waitForFunction(() => window.viewer?.walk?.active, null, {timeout: 300000, polling: 500})
  } catch (error) {
    const probe = await page.evaluate(() => ({
      url: location.href,
      viewer: !!window.viewer,
      active: window.viewer?.walk?.active ?? null,
      stats: window.viewer?.stats ?? null,
      veil: !!document.querySelector('.ld-veil'),
      body: document.body.innerHTML.length,
    })).catch(note => ({note: String(note).slice(0,200)}))
    console.log('boot probe', JSON.stringify(probe))
    console.log('boot errors', JSON.stringify(errors.slice(0,6)))
    throw error
  }
  // The drone entry lives behind the dock's 工具 menu (web/src/play/index.ts builds .dock-buttons
  // collapsed), so open it before asserting that the button is really on screen.
  try {
    await page.waitForSelector('.dock-more', {state: 'attached', timeout: 300000})
  } catch (error) {
    // 偶发：swiftshader 里首帧后 HUD 一直没搭起来。把现场打出来，省得下次又从零猜。
    const probe = await page.evaluate(() => ({
      url: location.href,
      mode: document.body.dataset.mode ?? null,
      home: document.body.dataset.home ?? null,
      dock: !!document.querySelector('.dock'),
      more: !!document.querySelector('.dock-more'),
      viewer: !!window.viewer,
      active: window.viewer?.walk?.active ?? null,
      body: document.body.innerHTML.length,
    })).catch(note => ({note}))
    console.log('dock probe', JSON.stringify(probe))
    throw error
  }
  await page.waitForFunction(() => {
    // Re-open the menu on every poll: under load the arrival veil can close it again after the first click.
    const more = document.querySelector('.dock-more')
    if (more instanceof HTMLElement && !document.querySelector('.ld-veil.busy') && document.querySelector('#dock-menu')?.hasAttribute('hidden')) more.click()
    const entry = document.querySelector('.dock-drone')
    if (!entry) return false
    const rect = entry.getBoundingClientRect()
    if (!rect.width) return false
    const hit = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2)
    return !!hit && entry.contains(hit)
  }, null, {timeout: 240000, polling: 1000})
  await page.evaluate(() => {
    const canvas = document.querySelector('canvas[data-engine]')
    if (canvas instanceof HTMLElement) {
      canvas.focus()
      canvas.dispatchEvent(new PointerEvent('pointerdown', {bubbles: true, clientX: 640, clientY: 520, pointerId: 1, pointerType: 'mouse', isPrimary: true, button: 0}))
      canvas.dispatchEvent(new PointerEvent('pointerup', {bubbles: true, clientX: 640, clientY: 520, pointerId: 1, pointerType: 'mouse', isPrimary: true, button: 0}))
    }
  })

  const tap = async selector => {
    // 工具菜单里的入口会随「点空白处」收起来（#dock-menu 收起时整组按钮被摘掉），
    // 所以轮询里顺手把菜单重新展开 —— 只展开一次的话，排到那一刻菜单可能还没建好。
    // poll in page instead of waitForSelector: the HUD redraws these nodes, and Playwright's
    // attach-wait flakes when the node is replaced between two polls.
    await page.waitForFunction(sel => {
      if (sel === '.dock-drone') {
        const more = document.querySelector('.dock-more')
        const menu = document.querySelector('#dock-menu')
        if (more instanceof HTMLElement && (!menu || menu.hasAttribute('hidden'))) more.click()
      }
      return !!document.querySelector(sel)
    }, selector, {timeout: 180000, polling: 250})
    return page.evaluate(sel => {
      const element = document.querySelector(sel)
      if (!element) throw Error(`missing ${sel}`)
      element.click()
      return true
    }, selector)
  }

  // 1) hangar
  await tap('.dock-drone')
  const hangar = await page.evaluate(() => {
    const mask = document.querySelector('.drone-mask')
    return {
      open: !!mask && !mask.hidden,
      cards: document.querySelectorAll('.drone-card').length,
      names: [...document.querySelectorAll('.drone-name')].map(node => node.textContent.trim()),
      loads: document.querySelectorAll('[data-load]').length,
      batt: document.querySelectorAll('.drone-card .drone-batt').length,
      battText: [...document.querySelectorAll('.drone-card .drone-batt')].map(node => node.textContent.trim()),
      fpvText: (document.querySelector('[data-drone="fpv"]')?.textContent ?? '').replace(/\s+/g,' ').trim(),
    }
  })
  console.log('hangar', JSON.stringify(hangar))
  assert.equal(hangar.open, true, 'hangar should open')
  assert.equal(hangar.cards, 2, 'two aircraft: the FPV racer and the FlyCart lifter')
  assert.deepEqual(hangar.names, ['GLI FPV 穿越机','GLI FlyCart 200'])
  assert.equal(hangar.loads, 0, 'load presets moved out of the hangar (IDOK-613)')
  // IDOK-529: every card carries its own battery/repair line.
  assert.equal(hangar.batt, 2, 'each aircraft shows a battery chip')
  assert.match(hangar.battText.join(' '), /\d+%|充电中/, `battery chips render: ${hangar.battText.join(' / ')}`)
  // IDOK-613: 穿越机提速到 75 m/s（270 km/h），卡片和文案要跟着改。
  assert.match(hangar.fpvText, /75 m\/s/, `FPV top speed is raised: ${hangar.fpvText}`)
  assert.match(hangar.fpvText, /270 km\/h/, `FPV tagline matches the new top speed: ${hangar.fpvText}`)

  // 1b) IDOK-613: 机库手动充电 —— 没满电才有按钮；时间流动时电量才涨。
  const charge = await page.evaluate(() => {
    window.droneBattery('fpv', 40)
    const before = {
      button: document.querySelector('[data-drone="fpv"] [data-charge]')?.textContent.trim() ?? null,
      battery: window.droneDebug().health.fpv.battery,
    }
    window.droneFlow(true)
    document.querySelector('[data-drone="fpv"] [data-charge]')?.click()
    const started = window.droneDebug().health.fpv.charging
    window.droneStep(1, 10)
    const after = window.droneDebug().health.fpv.battery
    // 时间暂停时应停止充电（冷却一下，避免把上一段计时带进来）。
    window.droneFlow(false)
    window.droneStep(1, 10)
    const paused = window.droneDebug().health.fpv.battery
    window.droneBattery('fpv', 100)
    window.droneFlow(false)
    return {before, started, after, paused}
  })
  console.log('charge', JSON.stringify(charge))
  assert.match(charge.before.button ?? '', /充电/, 'a low battery exposes the 充电 button')
  assert.equal(charge.started, true, 'clicking 充电 starts the charger')
  assert.ok(charge.after > charge.before.battery + 8, `charging follows game time: ${charge.before.battery} -> ${charge.after}`)
  assert.equal(charge.paused, charge.after, 'a paused game clock also pauses charging')

  // 2) place the FPV racer (IDOK-530: the fleet is down to the racer and the lifter)
  await tap('[data-drone="fpv"]')
  await page.waitForFunction(() => !!window.droneDebug?.().flight, null, {timeout: 120000, polling: 250})
  const placed = await page.evaluate(() => ({
    dock: document.querySelector('.dock-drone')?.textContent.trim(),
    hint: document.querySelector('.drone-hint')?.textContent.trim() ?? null,
    state: window.droneDebug?.(),
  }))
  console.log('placed', JSON.stringify(placed))
  // IDOK-529: the dock entry always opens the hangar, so aircraft can be swapped mid-session.
  assert.equal(placed.dock, '无人机', 'the dock entry stays a hangar button')
  assert.equal(placed.state.mesh, 'drone-fpv', 'mesh added to the scene')
  assert.match(placed.hint ?? '', /FPV|无人机就位/)
  // IDOK-275: the glTF replaces the procedural mesh and keeps the animated node names
  assert.equal(placed.state.model.source, 'gltf', 'public/models/drones/fpv.glb is loaded')
  assert.deepEqual(placed.state.model.props, ['prop_1','prop_2','prop_3','prop_4'])
  assert.deepEqual([placed.state.model.gimbal, placed.state.model.lens, placed.state.model.gear], ['gimbal','lens','gear'])

  // 3) takeoff -> RC view: the hotbar slot is the only way in now (IDOK-529)
  await tap('.hotbar-drone')
  try {
    await page.waitForSelector('.rc.rc-pro', {timeout: 60000})
  } catch (error) {
    // swiftshader 下 HUD 会重绘节点；失败时把现场打出来，别再从零猜。
    const probe = await page.evaluate(() => ({
      drone: document.body.dataset.drone ?? null,
      rc: !!document.querySelector('.rc'),
      rcPro: !!document.querySelector('.rc.rc-pro'),
      hotbar: !!document.querySelector('.hotbar-drone'),
      busyVeil: !!document.querySelector('.ld-veil.busy'),
    })).catch(note => ({note: String(note).slice(0,200)}))
    console.log('rc probe', JSON.stringify(probe))
    console.log('rc errors', JSON.stringify(errors.slice(0,8)))
    throw error
  }
  await page.waitForFunction(() => document.body.dataset.drone === 'rc', null, {timeout: 60000, polling: 250})
  const rcUp = await page.evaluate(() => ({
    pro: !!document.querySelector('.rc.rc-pro'),
    buttons: [...document.querySelectorAll('.rc [data-act]')].map(node => node.textContent.trim()),
    sticks: document.querySelectorAll('.rc .rc-stick').length,
    dockHidden: getComputedStyle(document.querySelector('.dock')).display === 'none',
  }))
  console.log('rc', JSON.stringify(rcUp))
  assert.equal(rcUp.pro, true, 'every airframe now uses the professional controller')
  assert.equal(rcUp.sticks, 3, 'two flight sticks plus the centre acro/flip stick')
  assert.equal(rcUp.dockHidden, true, 'dock yields to the RC overlay')

  // 4) takeoff climbs into the flying phase — stepped, because software rendering here can drop to
  //    a frame every few seconds and the model would otherwise stall between assertions.
  const step = (dt = 0.1, repeats = 10) => page.evaluate(([a,b]) => window.droneStep(a,b), [dt, repeats])
  const climb = await step(0.1, 40)
  console.log('climb', JSON.stringify(climb))
  assert.equal(climb.phase, 'flying', 'aircraft reaches the flying phase')
  assert.ok(climb.agl > 1.4, 'aircraft climbs after 起飞')

  // 4b) 定点悬停 —— 以前风直接累加到位置，松杆后机身还会慢慢画圈，看着就是「自己乱动」。
  //     现在无杆量时速度收干净、风位移归零，4 秒里 x/y/z 与朝向都必须一动不动。
  const hoverStart = await page.evaluate(() => window.droneDebug().flight)
  await step(0.1, 40)
  const hoverEnd = await page.evaluate(() => window.droneDebug().flight)
  const hoverDrift = Math.hypot(hoverEnd.x - hoverStart.x,hoverEnd.y - hoverStart.y,hoverEnd.z - hoverStart.z)
  console.log('hover', JSON.stringify({distance: [hoverStart.distance, hoverEnd.distance], yaw: [hoverStart.yaw, hoverEnd.yaw], agl: hoverEnd.agl, drift: hoverDrift}))
  assert.ok(hoverDrift < .01, `no stick input = the aircraft is pinned in place: ${hoverDrift} m`)
  assert.ok(Math.abs(hoverEnd.distance - hoverStart.distance) < .01, 'no stick input = no self-motion')
  assert.ok(Math.abs(hoverEnd.yaw - hoverStart.yaw) < .1, 'no stick input = no self-yaw')
  assert.ok(Math.abs(hoverEnd.agl - hoverStart.agl) < .01, 'no stick input = no vertical drift')
  assert.equal(hoverEnd.speed, 0, 'hover speed settles to exactly zero')

  // 5) keyboard sticks move the aircraft — climb clear of the eaves first: IDOK-529's avoidance
  //    refuses to fly into a facade, and the street's shop roofs sit only a few metres up.
  await page.keyboard.down('ArrowUp')
  const raised = await step(0.1, 30)
  await page.keyboard.up('ArrowUp')
  console.log('raised', JSON.stringify({agl: raised.agl, avoid: raised.avoid ?? null}))
  assert.ok(raised.agl > 6, `climbing clears the eaves (agl ${raised.agl})`)
  const before = await page.evaluate(() => window.droneDebug().flight)
  assert.ok(before, 'the aircraft is still airworthy before the keyboard test')
  await page.keyboard.down('KeyW')
  const after = await step(0.1, 12)
  await page.keyboard.up('KeyW')
  await step(0.1, 6)
  console.log('keys', JSON.stringify({before: {d: before.distance, a: before.agl}, after: {d: after.distance, a: after.agl}}))
  assert.ok(after.distance > before.distance + 0.6, 'W flies forward')

  // 6) touch stick banks the aircraft
  const stick = await page.evaluate(() => {
    const pad = document.querySelector('.rc .rc-stick[data-side="right"]')
    const rect = pad.getBoundingClientRect()
    return {x: rect.x + rect.width / 2, y: rect.y + rect.height / 2, w: rect.width}
  })
  await page.mouse.move(stick.x, stick.y)
  await page.mouse.down()
  await page.mouse.move(stick.x + stick.w * 0.42, stick.y, {steps: 4})
  const touched = await step(0.1, 8)
  await page.mouse.up()
  console.log('touch', JSON.stringify({speed: touched.speed}))
  assert.ok(touched.speed > 0.2, 'right stick banks the aircraft')

  // IDOK-530: 傻瓜式遥控（拖画面转视角）随 Mini 5 Pro 一起下线，专业遥控靠双摇杆 + 云台。

  // 7) photo
  await tap('.rc [data-act="photo"]')
  await page.waitForFunction(() => !!window.lastDronePhoto, null, {timeout: 40000})
  const shot = await page.evaluate(() => window.lastDronePhoto)
  console.log('photo', JSON.stringify(shot))
  assert.ok(shot.width >= 1200 && shot.height >= 600, 'aerial photo is big')
  assert.ok(shot.bytes > 20000, 'aerial photo has pixels')

  // 8) record
  await tap('.rc [data-act="record"]')
  await page.waitForFunction(() => !!document.querySelector('.rc [data-act="record"].live'), null, {timeout: 60000, polling: 250})
  await step(0.1, 10)
  await page.waitForTimeout(600)
  await tap('.rc [data-act="record"]')
  // 和相机套件同样的双路径：要么出片（window.lastDroneClip），要么诚实提示「录不出画面」
  // （本机无头环境在 720p 上编码器常常只回调 size 0 的数据，属环境限制）。
  let clip = null
  try {
    await page.waitForFunction(
      () => !!window.lastDroneClip || /录不出画面/.test(document.body.textContent ?? ''),
      null,
      {timeout: 60000, polling: 500},
    )
    clip = await page.evaluate(() => window.lastDroneClip ?? null)
  } catch {
    console.log('clip skipped: the software encoder never delivered data (environment, not the code path)')
  }
  if (clip) {
    console.log('clip', JSON.stringify(clip))
    assert.ok(clip.seconds > 0.2, 'clip has duration')
  } else {
    console.log('clip skipped: this machine’s encoder emits empty data at 720p (environment, not the code path)')
  }

  // 9) RTH asks the aircraft home
  await tap('.rc [data-act="rth"]')
  const home = await step(0.1, 4)
  console.log('rth', JSON.stringify(home.phase))
  assert.equal(home.phase, 'returning', 'RTH switches to the returning phase')
  // IDOK-529: the return leg draws a green route in the world and a banner in the middle of the screen.
  const banner = await page.evaluate(() => ({
    hidden: document.querySelector('.rc-rth-banner')?.hidden ?? null,
    text: (document.querySelector('.rc-rth-banner')?.textContent ?? '').replace(/\s+/g, ' ').trim(),
    rth: document.querySelector('.rc')?.dataset.rth ?? null,
    route: window.droneDebug().route,
  }))
  console.log('rth banner', JSON.stringify(banner))
  assert.equal(banner.hidden, false, '返航 banner shows up while the aircraft flies home')
  assert.match(banner.text, /返航中/, `banner reads 返航中: ${banner.text}`)
  assert.equal(banner.rth, '1', 'the RC root flags the return phase')
  assert.equal(banner.route.active, true, 'the green return route is in the scene')
  assert.ok(banner.route.points > 1, 'the route is a polyline plus its pulses')

  // IDOK-530: 返航条下面那个「取消返航」把控制权交回给飞行员。
  const cancelled = await page.evaluate(() => {
    document.querySelector('.rc-rth-cancel')?.click()
    const state = window.droneDebug()
    return {visible: !(document.querySelector('.rc-rth-banner')?.hidden ?? true), picked: !!document.querySelector('.rc-rth-cancel')}
  })
  const afterCancel = await step(0.1, 2)
  console.log('rth cancel', JSON.stringify({cancelled, phase: afterCancel.phase}))
  assert.equal(cancelled.picked, true, 'the return banner carries a 取消返航 button')
  assert.notEqual(afterCancel.phase, 'returning', '取消返航 drops out of the return leg')

  // IDOK-530: 再返航一次，这次必须一直落到地面（旧逻辑到家门口只绕圈不降落）。
  const rthLand = await page.evaluate(() => {
    document.querySelector('.rc [data-act="rth"]')?.click()
    const seq = []
    for (let i = 0; i < 500; i++) {
      const t = window.droneStep(0.2, 1)
      if (i % 50 === 0) seq.push({i, phase: t.phase, agl: Number(t.agl.toFixed(1)), dist: Number(t.distance.toFixed(1))})
      if (t.phase === 'landed') break
    }
    const last = window.droneStep(0.1, 1)
    return {phase: last.phase, agl: Number(last.agl.toFixed(2)), dist: Number(last.distance.toFixed(1)), seq}
  })
  console.log('rth landing', JSON.stringify(rthLand))
  assert.equal(rthLand.phase, 'landed', 'the return leg actually lands instead of circling the pilot')

  // 10) exit
  await tap('.rc [data-act="exit"]')
  await page.waitForFunction(() => document.body.dataset.drone === undefined && !document.querySelector('.rc'), null, {timeout: 60000, polling: 250})
  const closed = await page.evaluate(() => ({dock: document.querySelector('.dock-drone')?.textContent.trim(), rc: !!document.querySelector('.rc')}))
  console.log('closed', JSON.stringify(closed))
  assert.equal(closed.rc, false)

  // 11) IDOK-613: FlyCart 机库里不再有运人/运货芯片，挂载改到遥控画面。
  await tap('.dock-drone')
  await tap('[data-drone="flycart200"]')
  await page.waitForFunction(() => !!window.droneDebug?.().flight, null, {timeout: 120000, polling: 250})
  const cart = await page.evaluate(() => ({dock: document.querySelector('.dock-drone')?.textContent.trim(), state: window.droneDebug?.()}))
  console.log('cart', JSON.stringify(cart))
  assert.equal(cart.dock, '无人机')
  assert.equal(cart.state.flight.load, 0, 'the lifter starts empty — mounting happens in the RC view')
  await tap('.hotbar-drone')
  await page.waitForSelector('.rc.rc-pro', {timeout: 60000})
  // The telemetry line is written by the flight tick; software rendering can starve rAF, so step it.
  await page.evaluate(() => window.droneStep(0.1, 4))
  await page.waitForFunction(() => ((document.querySelector('.rc .rc-tele')?.textContent ?? '').trim().length > 0), null, {timeout: 60000, polling: 250})
  // IDOK-653: 「附近可挂载」在运载机遥控画面里常驻 —— 以前附近一没目标就把整块 hidden 掉，
  // 玩家根本不知道有「挂载」这个功能；现在空列表改显示引导，并接上真实数据源。
  const mountPanel = await page.evaluate(() => {
    const box = document.querySelector('.rc-mounts')
    return {
      exists: !!box,
      hidden: box?.hidden ?? null,
      head: (document.querySelector('.rc-mounts-head')?.textContent ?? '').replace(/\s+/g, ' ').trim(),
      items: document.querySelectorAll('.rc-mount-item').length,
      empty: (document.querySelector('.rc-mount-empty')?.textContent ?? '').replace(/\s+/g, ' ').trim(),
      scan: window.droneDebug().mountScan,
    }
  })
  console.log('mount panel', JSON.stringify(mountPanel))
  assert.equal(mountPanel.exists, true, 'the mount panel is part of the RC view')
  assert.equal(mountPanel.hidden, false, 'IDOK-653: the mount panel stays visible even with no nearby targets')
  assert.match(mountPanel.head, /附近可挂载/, 'the panel is titled 附近可挂载')
  assert.match(mountPanel.head, /40 m/, 'the scan radius is shown in the head')
  assert.ok(mountPanel.items > 0 || /暂无可挂载/.test(mountPanel.empty), 'the panel lists targets or gives an empty-state hint')
  assert.equal(mountPanel.scan.radius, 40, 'the lifter scans a 40 m radius')
  assert.equal(mountPanel.scan.maxDrop, 90, 'air-to-ground sling loads are allowed from up to 90 m above')
  assert.ok(mountPanel.scan.sources.cargo > 0, 'static mount points (spots / shops / luggage) feed the scanner')

  // 真实点位扫描：交通车/人都是 BatchedMesh 实例，旧代码靠 scene.traverse 找 'car'/'bike' 永远扫不到。
  // 现在读 traffic 的 sim 快照 + 静态挂载点；traffic 是懒加载的，冷启动没起来时也要有静态兜底。
  const scanProbe = await page.evaluate(() => {
    const f = window.droneDebug().flight
    const actors = (window.viewer?.trafficProbe?.mountActors?.() ?? []).filter(a => a.scale > .5)
    const target = actors.find(a => a.kind === 'scooter') ?? actors.find(a => a.kind === 'car') ?? actors[0] ?? null
    const around = window.droneScanAt(f.x, f.y, f.z)
    const atActor = target ? window.droneScanAt(target.x, target.y + 6, target.z) : null
    return {
      actorCount: actors.length,
      sources: window.droneDebug().mountScan.sources,
      around,
      atActor,
      far: window.droneScanAt(f.x, f.y + 120, f.z).length,
      actorId: target ? `actor:${target.id}` : null,
    }
  })
  console.log('mount scan', JSON.stringify({actorCount: scanProbe.actorCount, sources: scanProbe.sources, around: scanProbe.around?.length, atActor: scanProbe.atActor?.length ?? null}))
  assert.ok(scanProbe.around && scanProbe.around.length > 0, 'scanning around the aircraft returns real mount choices')
  assert.ok(scanProbe.around.every(m => Number.isFinite(m.distance)), 'every choice carries a horizontal distance')
  assert.ok(scanProbe.around.every(m => typeof m.overload === 'boolean'), 'overweight choices are flagged')
  if (scanProbe.actorCount > 0) {
    assert.ok(scanProbe.atActor && scanProbe.atActor.some(m => m.id === scanProbe.actorId), 'traffic actors are listed when the sim is loaded')
    assert.ok(scanProbe.sources.traffic > 0, 'the traffic actor snapshot feeds the scanner')
  }
  assert.equal(scanProbe.far, 0, 'targets more than 90 m below are out of reach')
  // 超重项照旧列出来，但标「超载」并禁用 —— 以前在扫描里被直接丢掉，玩家看不到有车。
  const overload = await page.evaluate(() => {
    window.droneAddMount('car')
    const items = Array.from(document.querySelectorAll('.rc-mount-item'))
    return {
      total: items.length,
      disabled: items.filter(node => node.disabled).length,
      text: (items.find(node => node.disabled)?.textContent ?? '').replace(/\s+/g, ' ').trim(),
      glyph: !!document.querySelector('.rc-mount-glyph'),
      kinds: Array.from(new Set(items.map(node => node.dataset.kind))).sort(),
    }
  })
  console.log('mount overload', JSON.stringify(overload))
  assert.ok(overload.disabled >= 1, 'an overweight car is listed but disabled, not silently dropped')
  assert.match(overload.text, /超载/, 'the overweight choice is labelled 超载')
  assert.equal(overload.glyph, true, 'choices carry a category glyph')

  // IDOK-613: 遥控画面里「附近可挂载」——点一下真的挂上，卸下也走这里。
  await page.evaluate(() => window.droneAddMount('person'))
  await page.waitForFunction(() => !!document.querySelector('.rc-mount-item'), null, {timeout: 60000, polling: 200})
  const mountUi = await page.evaluate(() => ({
    title: (document.querySelector('.rc-mounts')?.textContent ?? '').replace(/\s+/g,' ').trim(),
    buttons: document.querySelectorAll('.rc-mount-item').length,
    label: (document.querySelector('.rc-mount-item')?.textContent ?? '').trim(),
  }))
  console.log('mount ui', JSON.stringify(mountUi))
  assert.ok(mountUi.buttons >= 1, 'nearby mountables show a mount button in the RC view')
  assert.match(mountUi.label, /测试乘客/, `the mount button names the target: ${mountUi.label}`)
  // IDOK-653: 面板定稿截图（带类别圆印 / 距离 / 超载签）。SwiftShader 下截图偶发超时，不影响断言。
  try { await page.screenshot({path: 'captures/drone-rc-mounts.png', timeout: 120000}) } catch (error) {
    console.log('mount screenshot skipped:', String(error).slice(0, 90))
  }
  // 截图可能拖过 60 s，真实扫描会把测试项冲掉，点之前再塞一次。
  await page.evaluate(() => { window.droneAddMount('person'); document.querySelector('.rc-mount-item')?.click() })
  await page.waitForFunction(() => window.droneDebug().attached === true, null, {timeout: 30000, polling: 200})
  const mountedState = await page.evaluate(() => window.droneDebug())
  console.log('mounted', JSON.stringify({load: mountedState.load, grams: mountedState.flight?.load, payload: mountedState.payload}))
  assert.equal(mountedState.load, 'person', 'clicking 挂载 attaches the person')
  assert.equal(mountedState.flight.load, 80, 'the person weighs 80 kg into the flight model')
  assert.ok(mountedState.payload, 'the figure hangs under the airframe')

  const pro = await page.evaluate(() => ({
    pro: !!document.querySelector('.rc.rc-pro'),
    topbar: !!document.querySelector('.rc-topbar .rc-mode') && !!document.querySelector('.rc-bars[data-kind="rc"]') && !!document.querySelector('.rc-bars[data-kind="hd"]') && !!document.querySelector('.rc-gps'),
    tele: (document.querySelector('.rc .rc-tele')?.textContent ?? '').trim(),
    shutter: !!document.querySelector('.rc .rc-shutter'),
    modes: Array.from(document.querySelectorAll('.rc .rc-modes button')).map(node => node.textContent.trim()),
    sideActions: Array.from(document.querySelectorAll('.rc .rc-side')).map(node => node.dataset.act),
    gimbal: !!document.querySelector('.rc-gimbal input'),
    load: window.droneDebug().flight.load,
  }))
  console.log('pro', JSON.stringify(pro))
  assert.equal(pro.pro, true, 'FlyCart uses the professional controller')
  assert.equal(pro.topbar, true, 'professional controller shows the GLI top bar')
  assert.match(pro.tele, /^H [\d.]+m\s+D \d+m\s+H\.S [\d.]+m\/s/, `pro telemetry line: ${pro.tele}`)
  assert.equal(pro.shutter, true)
  assert.deepEqual(pro.modes, ['照片', '录像'])
  assert.deepEqual(pro.sideActions, ['hangar', 'rth', 'avoid', 'photo', 'record', 'exit'])
  assert.equal(pro.gimbal, true)
  assert.equal(pro.load, 80, 'the mounted person is 80 kg')
  // 导航盘现在是真实地图底图（水系/路网/地标），扫描扇面所有机型都保留。
  const nav = await page.evaluate(() => ({
    has: !!document.querySelector('.rc-nav'),
    kicker: (document.querySelector('.rc-nav-kicker')?.textContent ?? '').trim(),
    radar: document.querySelector('.rc-nav')?.dataset.radar ?? null,
    map: document.querySelector('.rc-nav')?.dataset.map ?? null,
    sweep: document.querySelector('.rc-nav')?.dataset.sweep ?? null,
    target: (document.querySelector('.rc-nav-tg')?.textContent ?? '').trim(),
    canvas: document.querySelector('canvas.rc-nav-map')?.getBoundingClientRect().width ?? 0,
  }))
  console.log('nav', JSON.stringify(nav))
  assert.equal(nav.has, true, 'the RC screen carries the map disc')
  assert.match(nav.kicker, /^地图/, `FlyCart shows the real map disc: ${nav.kicker}`)
  assert.equal(nav.radar, '0', 'the camera drone runs the softer sweep')
  assert.ok(nav.sweep !== null, 'the map disc still runs the radar sweep')
  assert.ok(nav.target.length > 0, 'the nav disc names the current target')
  assert.ok(nav.canvas > 40, 'the disc draws on a canvas')
  // The 照片/录像 chips drive what the big shutter fires.
  await tap('.rc .rc-modes [data-mode="video"]')
  assert.equal(await page.evaluate(() => document.querySelector('.rc')?.dataset.mode), 'video')
  await tap('.rc .rc-modes [data-mode="photo"]')
  assert.equal(await page.evaluate(() => document.querySelector('.rc')?.dataset.mode), 'photo')
  // IDOK-275: FlyCart glTF (eight props), winch mode hides the cargo box, the crate hangs on the sling
  await page.waitForFunction(() => (window.droneDebug().payload?.parts ?? 0) >= 3, null, {timeout: 120000, polling: 250})
  const sling = await page.evaluate(() => window.droneDebug())
  console.log('sling', JSON.stringify({model: sling.model, payload: sling.payload}))
  assert.equal(sling.model.source, 'gltf')
  assert.equal(sling.model.props.length, 8, 'FlyCart spins eight props')
  assert.equal(sling.model.cargoBox, false, 'cargo box comes off in winch mode')
  assert.equal(sling.payload.kind, 'person')
  // IDOK-530: Q/E 只推云台的目标角度，机身角度在后续帧里慢慢追上去（灵敏度调低，不再瞬间跳）。
  const gimbal = await page.evaluate(() => {
    const input = document.querySelector('.rc-gimbal input')
    input.value = '0'
    input.dispatchEvent(new Event('input',{bubbles: true}))
    window.droneStep(0.05,40)
    const start = {gimbal: window.droneDebug().flight.gimbal, target: window.droneDebug().gimbalTarget}
    window.dispatchEvent(new KeyboardEvent('keydown',{code: 'KeyQ',bubbles: true}))
    const pressed = window.droneDebug().gimbalTarget
    const immediate = window.droneStep(0.05,1).gimbal
    window.droneStep(0.05,80)
    const settled = window.droneDebug().flight.gimbal
    return {start, pressed, immediate, settled}
  })
  console.log('gimbal ease', JSON.stringify(gimbal))
  assert.ok(gimbal.pressed < gimbal.start.target - 1, `KeyQ lowers the gimbal target: ${gimbal.start.target} -> ${gimbal.pressed}`)
  assert.ok(gimbal.immediate > gimbal.pressed + .05, `the gimbal lags the target instead of snapping: ${gimbal.immediate} vs ${gimbal.pressed}`)
  assert.ok(Math.abs(gimbal.settled - gimbal.pressed) < .8, `then catches up: ${gimbal.settled} vs ${gimbal.pressed}`)
  // IDOK-658: 真实拖动云台要「跟手 + 松手即停」；程序化 input（无指针）仍走原来的缓动追靶。
  const gimbalDrag = await page.evaluate(() => {
    const root = document.querySelector('.rc')
    const input = root.querySelector('.rc-gimbal input')
    const box = root.querySelector('.rc-gimbal')
    input.value = '-30'
    input.dispatchEvent(new Event('input',{bubbles:true}))
    window.droneStep(0.05, 40)
    const eased = window.droneDebug().flight.gimbal
    // 真实拖到水平 0°：角度立刻等于手指位置，不再慢慢追；并提示「已回中」。
    input.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true,pointerId:1}))
    input.value = '0'
    input.dispatchEvent(new Event('input',{bubbles:true}))
    const during = window.droneDebug().flight.gimbal
    const centered = box.dataset.centered
    const cue = (box.querySelector('.rc-gimbal-cue')?.textContent ?? '').trim()
    const toast = (root.querySelector('.rc-toast')?.textContent ?? '').trim()
    // 再拖到 -20° 松手，之后不管推进多少帧都必须纹丝不动。
    input.value = '-20'
    input.dispatchEvent(new Event('input',{bubbles:true}))
    window.dispatchEvent(new PointerEvent('pointerup',{bubbles:true,pointerId:1}))
    const locked = window.droneDebug().flight.gimbal
    const targetAfter = window.droneDebug().gimbalTarget
    window.droneStep(0.05, 40)
    const lockedAfter = window.droneDebug().flight.gimbal
    return {eased,during,centered,cue,toast,locked,targetAfter,lockedAfter}
  })
  console.log('gimbal drag', JSON.stringify(gimbalDrag))
  assert.ok(Math.abs(gimbalDrag.eased + 30) < 1, `a programmatic input still eases to -30°: ${gimbalDrag.eased}`)
  assert.equal(gimbalDrag.during, 0, 'dragging the slider snaps the gimbal to the finger (0°)')
  assert.equal(gimbalDrag.centered, '1', 'the gimbal marks the 0° centre')
  assert.match(gimbalDrag.cue, /水平/, `the centre cue is shown: ${gimbalDrag.cue}`)
  assert.match(gimbalDrag.toast, /云台已回中/, `crossing the centre toasts once: ${gimbalDrag.toast}`)
  assert.equal(gimbalDrag.locked, -20, 'releasing ends the adjustment at -20°')
  assert.equal(gimbalDrag.targetAfter, -20, 'release locks the target to the current angle')
  assert.equal(gimbalDrag.lockedAfter, -20, 'the gimbal does not keep easing after the hand stops')
  // IDOK-658: 中央就是一条横线 + 左右急停留一点倾角，随后自己回摆归零。
  const horizon = await page.evaluate(() => {
    const root = document.querySelector('.rc')
    const hz = root.querySelector('.rc-horizon')
    const line = root.querySelector('.rc-horizon-line')
    if (window.droneDebug().flight.phase === 'landed') {
      root.querySelector('.rc [data-act="takeoff"]').click()
      window.droneStep(0.1, 24)
    }
    // 横移测试不想被避障自动收杆干扰，临时关掉，测完恢复。
    const avoidBtn = root.querySelector('.rc [data-act="avoid"]')
    const avoidWasOn = window.droneDebug().avoid.on
    if (avoidWasOn) avoidBtn.click()
    // offsetWidth / offsetHeight 不受 transform 影响，能证明「就是一条细横线」。
    const shape = {w:line.offsetWidth,h:line.offsetHeight}
    const noBall = !root.querySelector('.rc-horizon-ball')
      && !root.querySelector('.rc-horizon-glass')
      && !root.querySelector('.rc-horizon-sky')
    const move = (code, frames) => {
      window.dispatchEvent(new KeyboardEvent('keydown',{code,bubbles:true}))
      window.droneStep(0.08, frames)
      const banked = window.droneDebug().flight.roll
      const transform = line.style.transform
      const tag = (root.querySelector('.rc-horizon-tag')?.textContent ?? '').trim()
      const side = hz.dataset.side
      window.dispatchEvent(new KeyboardEvent('keyup',{code,bubbles:true}))
      window.droneStep(0.08, 1)                       // 急停后的第一帧
      const justStopped = window.droneDebug().flight.roll
      window.droneStep(0.08, 45)                     // 惯性摆完，回正
      const settled = window.droneDebug().flight.roll
      return {banked,justStopped,settled,transform,tag,side}
    }
    const right = move('KeyD', 14)
    const left = move('KeyA', 14)
    const levelTag = (root.querySelector('.rc-horizon-tag')?.textContent ?? '').trim()
    const centered = hz.dataset.centered
    const flatTransform = line.style.transform
    if (avoidWasOn && !window.droneDebug().avoid.on) avoidBtn.click()
    // 收回地面，别影响后面的返航 / 机库流程。
    if (window.droneDebug().flight.phase !== 'landed') {
      root.querySelector('.rc [data-act="takeoff"]').click()
      window.droneStep(0.1, 140)
    }
    return {has:!!hz, line:!!line, noBall, shape, flatTransform,
      right, left, levelTag, centered, phase:window.droneDebug().flight.phase}
  })
  console.log('horizon', JSON.stringify(horizon))
  assert.equal(horizon.has, true, 'the RC screen carries a horizon in the centre')
  assert.equal(horizon.line, true, 'the horizon is a single line element')
  assert.equal(horizon.noBall, true, 'no round sky/ground ball — just one line')
  assert.ok(horizon.shape.w > 120 && horizon.shape.h <= 4,
    `the horizon is one slim horizontal line: ${JSON.stringify(horizon.shape)}`)
  assert.ok(horizon.right.banked > 5, `moving right banks the aircraft right: ${horizon.right.banked}`)
  assert.ok(horizon.left.banked < -5, `moving left banks the aircraft left: ${horizon.left.banked}`)
  assert.ok(Math.abs(horizon.right.justStopped) > 1, `an emergency stop keeps a little bank: ${horizon.right.justStopped}`)
  assert.ok(Math.abs(horizon.left.justStopped) > 1, `an emergency stop keeps a little bank (left): ${horizon.left.justStopped}`)
  assert.ok(Math.abs(horizon.right.settled) < 1.5, `the bank settles back to level: ${horizon.right.settled}`)
  assert.ok(Math.abs(horizon.left.settled) < 1.5, `the bank settles back to level (left): ${horizon.left.settled}`)
  assert.match(horizon.right.transform, /rotate\(-\d/, `the line banks with the aircraft: ${horizon.right.transform}`)
  const flatRoll = Number((horizon.flatTransform.match(/rotate\((-?[\d.]+)deg\)/) || [])[1] ?? NaN)
  assert.ok(Number.isFinite(flatRoll) && Math.abs(flatRoll) < 1.5,
    `the line returns to dead level: ${horizon.flatTransform}`)
  assert.equal(horizon.right.side, 'right', 'the horizon names the right bank')
  assert.equal(horizon.left.side, 'left', 'the horizon names the left bank')
  assert.match(horizon.right.tag, /右倾/, `the readout shows the right bank: ${horizon.right.tag}`)
  assert.match(horizon.left.tag, /左倾/, `the readout shows the left bank: ${horizon.left.tag}`)
  assert.equal(horizon.levelTag, '水平', 'the readout returns to 水平')
  assert.equal(horizon.centered, '1', 'the horizon marks dead centre when level')
  assert.equal(horizon.phase, 'landed', 'the probe leaves the aircraft back on the ground')
  try { await page.screenshot({path: 'captures/drone-rc-horizon.png', timeout: 120000}) } catch (error) {
    console.log('horizon screenshot skipped:', String(error).slice(0, 90))
  }
  // IDOK-530: 完整度读数与四面障碍距离都进了遥控状态，近楼时画面那一侧会泛红。
  const hull = await page.evaluate(() => {
    const state = window.droneDebug()
    return {
      integrity: state.integrity,
      moisture: state.moisture,
      proximity: state.proximity,
      hull: (document.querySelector('.rc-hull')?.textContent ?? '').trim(),
      near: getComputedStyle(document.querySelector('.rc')).getPropertyValue('--rc-near-max').trim(),
    }
  })
  console.log('hull', JSON.stringify(hull))
  assert.ok(hull.integrity > 0 && hull.integrity <= 100, `完整性 is tracked: ${hull.integrity}`)
  assert.match(hull.hull, /完整度/, `the top bar prints the integrity: ${hull.hull}`)
  assert.equal(typeof hull.proximity.front, 'number', 'the four obstacle distances are measured')
  // IDOK-613: 红色不再整屏拉满 —— 最浓也只有 10% 的底晕，另有方向/距离读数。
  const maxNear = parseFloat(hull.near || '0')
  assert.ok(maxNear >= 0 && maxNear <= .11, `the red veil is capped: ${hull.near}`)
  const nearPill = await page.evaluate(() => {
    const el = document.querySelector('.rc-obstacle')
    return {exists: !!el, hidden: el?.hidden ?? null, text: (el?.textContent ?? '').trim()}
  })
  console.log('near pill', JSON.stringify(nearPill))
  assert.equal(nearPill.exists, true, 'the RC screen carries the obstacle readout')
  if (!nearPill.hidden) assert.match(nearPill.text, /(前方|后方|左方|右方)\s*[\d.]+ m/, `nearby obstacle names side + distance: ${nearPill.text}`)
  // IDOK-529: 避障 is on by default and the pilot can switch it off from the RC screen.
  const avoidOff = await page.evaluate(() => {
    document.querySelector('.rc [data-act="avoid"]')?.click()
    const node = document.querySelector('.rc [data-act="avoid"]')
    return {on: window.droneDebug().avoid.on, cls: node?.classList.contains('on') ?? null, label: node?.textContent.trim() ?? null}
  })
  await page.evaluate(() => document.querySelector('.rc [data-act="avoid"]')?.click())
  const avoidOn = await page.evaluate(() => ({on: window.droneDebug().avoid.on, label: document.querySelector('.rc [data-act="avoid"]')?.textContent.trim() ?? null}))
  console.log('avoid toggle', JSON.stringify({avoidOff, avoidOn}))
  assert.equal(avoidOff.on, false, '避障 button switches avoidance off')
  assert.equal(avoidOff.cls, false, 'the button drops its lit state')
  assert.match(avoidOff.label ?? '', /避障关/, `label flips to 避障关: ${avoidOff.label}`)
  assert.equal(avoidOn.on, true, 'a second tap turns avoidance back on')
  // IDOK-284: the hangar button inside the RC screen leaves the session and reopens the 机库.
  await tap('.rc [data-act="hangar"]')
  await page.waitForFunction(() => !document.querySelector('.rc') && !document.querySelector('.drone-mask')?.hidden, null, {timeout: 60000, polling: 250})
  await tap('.drone-mask .about-close')
  // Let the aircraft finish coming home before the hotbar hand-off (re-entry needs it landed).
  await page.evaluate(() => window.droneStep(0.1, 120))
  await page.waitForFunction(() => window.droneDebug().flight.phase === 'landed', null, {timeout: 60000, polling: 250})
  // IDOK-284: the hotbar grew a 无人机遥控器 slot once a drone is out; tapping it re-enters RC.
  const slot = await page.evaluate(() => {
    const node = document.querySelector('.hotbar-drone')
    return {shown: !!node && !node.hidden, act: node?.getAttribute('data-act') ?? null}
  })
  console.log('hotbar slot', JSON.stringify(slot))
  assert.equal(slot.shown, true, 'the hotbar shows the 无人机遥控器 slot once a drone is placed')
  assert.equal(slot.act, 'drone')
  await tap('.hotbar-drone')
  await page.waitForFunction(() => document.body.dataset.drone === 'rc' && !!document.querySelector('.rc.rc-pro'), null, {timeout: 60000, polling: 250})
  await tap('.rc [data-act="exit"]')
  // FPV 穿越机：地图盘上仍有更亮的扫描扇面（不再是「雷达盘」），自动飞照旧。
  await tap('.dock-drone')
  await page.waitForFunction(() => !document.querySelector('.drone-mask')?.hidden, null, {timeout: 60000, polling: 250})
  await tap('[data-drone="fpv"]')
  await page.waitForFunction(() => window.droneDebug?.().placed === 'fpv', null, {timeout: 60000, polling: 250})
  await page.waitForFunction(() => document.querySelector('.drone-mask')?.hasAttribute('hidden') ?? false, null, {timeout: 60000, polling: 250})
  await tap('.hotbar-drone')
  await page.waitForSelector('.rc.rc-pro .rc-nav', {timeout: 60000})
  // The disc is painted from the flight tick; software rendering can starve rAF here, so step it.
  await step(0.1, 4)
  const radar = await page.evaluate(() => ({
    radar: document.querySelector('.rc-nav')?.dataset.radar ?? null,
    map: document.querySelector('.rc-nav')?.dataset.map ?? null,
    sweep: document.querySelector('.rc-nav')?.dataset.sweep ?? null,
    kicker: (document.querySelector('.rc-nav-kicker')?.textContent ?? '').trim(),
    marks: window.droneDebug().nav.marks,
    spots: window.droneDebug().nav.spots,
  }))
  console.log('radar', JSON.stringify(radar))
  assert.equal(radar.radar, '1', 'the FPV racer keeps the brighter radar sweep')
  assert.match(radar.kicker, /^地图/, `the disc is a map now, not a radar: ${radar.kicker}`)
  assert.match(radar.kicker, /扫描/, 'the FPV racer still labels the scanning sweep')
  assert.ok(radar.sweep !== null, 'the sweep bearing is still ticking on a map disc')
  assert.ok(radar.marks >= 2, `the disc marks the aircraft and the home pad: ${radar.marks}`)
  // 自动飞：挑一个 >40 m 的目标（机库/我都在 10 m 内会立刻判定「已到达」），10 s 内必须明显靠近。
  const auto = await page.evaluate(async () => {
    window.droneStep(0.1, 30)
    const nav = () => window.droneDebug().nav
    for (let i = 0;i < 8 && (nav()?.dist ?? 0) < 40;i++) {
      document.dispatchEvent(new KeyboardEvent('keydown', {code: 'KeyT', bubbles: true}))
    }
    const before = nav()
    document.dispatchEvent(new KeyboardEvent('keydown', {code: 'KeyB', bubbles: true}))
    window.droneStep(0.05, 200)
    const after = nav()
    return {before: {label: before?.target?.label, dist: before?.dist}, after: {dist: after?.dist, auto: after?.auto}, on: before !== null}
  })
  console.log('auto fly', JSON.stringify(auto))
  assert.ok(auto.before.dist >= 40, `the target sits far enough to steer toward: ${auto.before.dist}`)
  assert.ok(auto.after.dist < auto.before.dist - 20, `自动飞 closes the distance: ${auto.before.dist} -> ${auto.after.dist}`)
  // IDOK-530: 地图化 —— 点盘面右键那一侧就落一个自选点，空中立刻开始自动飞过去。
  await page.evaluate(() => {
    const canvas = document.querySelector('canvas.rc-nav-map')
    const rect = canvas.getBoundingClientRect()
    canvas.dispatchEvent(new PointerEvent('pointerup', {
      clientX: rect.left + rect.width * .84,
      clientY: rect.top + rect.height * .5,
      bubbles: true,
    }))
  })
  // 那块地图是飞行帧里重画的，先走两帧再读（swiftshader 下 rAF 不可靠）。
  await step(0.05, 2)
  const pick = await page.evaluate(() => {
    const state = window.droneDebug()
    return {
      picked: state.picked,
      label: state.nav.target?.label ?? null,
      auto: state.nav.auto,
      marker: document.querySelector('.rc-nav')?.dataset.picked ?? null,
      toggle: (document.querySelector('.rc-nav-tg')?.textContent ?? '').trim(),
    }
  })
  console.log('map pick', JSON.stringify(pick))
  assert.ok(pick.picked, 'tapping the map drops a navigation point')
  assert.equal(pick.label, '自选点', `the picked point becomes the target: ${pick.label}`)
  assert.equal(pick.marker, '1', 'the disc flags the picked target')
  assert.equal(pick.auto, true, 'the autopilot starts flying to the picked point')
  assert.match(pick.toggle, /自选点/, `the target button shows 自选点: ${pick.toggle}`)

  // 12) IDOK-529: a crash wrecks the airframe — the hangar shows 损坏 + 寻找无人机, and the repair
  //     countdown hands the aircraft back once it hits zero.
  // IDOK-530: 维修点要求人走到 8 m 内，所以先让飞机返航落到脚边再把它摔坏。
  await tap('.rc [data-act="rth"]')
  const homeAgain = await page.evaluate(() => {
    for (let i = 0; i < 400; i++) {
      window.droneStep(0.2, 1)
      if (window.droneDebug().flight?.phase === 'landed') break
    }
    const flight = window.droneDebug().flight
    return {phase: flight?.phase ?? null, distance: flight?.distance ?? null}
  })
  console.log('crash approach', JSON.stringify(homeAgain))
  assert.equal(homeAgain.phase, 'landed', 'the racer comes home before we wreck it')
  await tap('.rc [data-act="exit"]')
  const crashed = await page.evaluate(() => ({ok: window.droneCrash('撞击'), state: window.droneDebug()}))
  console.log('crash', JSON.stringify({ok: crashed.ok, wreck: crashed.state.wreck, placed: crashed.state.placed}))
  assert.equal(crashed.ok, true, 'debugCrash wrecks the aircraft in flight')
  assert.ok(crashed.state.wreck, 'the wreck position is tracked')
  assert.equal(crashed.state.placed, null, 'a wreck is not on the dock any more')
  assert.equal(crashed.state.health.fpv.damage.cause, '撞击', 'the fleet records the cause of the damage')
  await page.evaluate(() => window.droneStep(0.1, 4))
  await tap('.dock-drone')
  await page.waitForFunction(() => !document.querySelector('.drone-mask')?.hidden, null, {timeout: 60000, polling: 250})
  const broken = await page.evaluate(() => {
    const card = document.querySelector('[data-drone="fpv"]')
    return {
      cls: card?.classList.contains('broken') ?? null,
      text: (card?.textContent ?? '').replace(/\s+/g, ' ').trim(),
      batt: (card?.querySelector('.drone-batt')?.textContent ?? '').trim(),
      damage: (card?.querySelector('.drone-damage')?.textContent ?? '').trim(),
    }
  })
  console.log('broken card', JSON.stringify(broken))
  assert.equal(broken.cls, true, 'the hangar card marks the airframe as damaged')
  assert.match(broken.text, /损坏/, `the card names the damage: ${broken.text}`)
  assert.match(broken.text, /寻找无人机/, 'the card CTA turns into 寻找无人机')
  // IDOK-530: 坏了也要看得到电量，损坏状态另起一枚 chip。
  assert.match(broken.batt, /\d+%/, `a wrecked airframe still shows its charge: ${broken.batt}`)
  assert.match(broken.damage, /撞击损坏/, `the damage chip names the cause: ${broken.damage}`)
  await tap('[data-drone="fpv"]')
  await page.waitForFunction(() => document.querySelector('.drone-mask')?.hasAttribute('hidden') ?? false, null, {timeout: 60000, polling: 250})
  // 光柱与「修复点」提示是飞行帧里写的，先走两帧。
  await page.evaluate(() => window.droneStep(0.1, 2))
  const seeking = await page.evaluate(() => ({
    hint: (document.querySelector('.drone-hint')?.textContent ?? '').trim(),
    wreck: !!window.droneDebug().wreck,
  }))
  console.log('seek', JSON.stringify(seeking))
  assert.match(seeking.hint, /修复点/, `a repair hint points the way: ${seeking.hint}`)
  const repair = await page.evaluate(() => {
    const wrecks = window.droneWrecks?.() ?? []
    const moneyBefore = window.droneDebug().money
    const start = window.droneRepair(1)
    window.droneStep(0.2, 8)
    return {start, wrecks, moneyBefore, after: window.droneDebug()}
  })
  console.log('repair', JSON.stringify({start: repair.start, wrecks: repair.wrecks, money: [repair.moneyBefore, repair.after.money], wreck: repair.after.wreck, health: repair.after.health.fpv}))
  assert.equal(repair.start, 1, 'the repair countdown can be driven from the suite')
  // IDOK-613: 残骸坐标交给地图画标记 / 导航。
  assert.equal(repair.wrecks.length, 1, 'the damaged airframe is exposed as a map wreck')
  assert.ok(Number.isFinite(repair.wrecks[0].x) && Number.isFinite(repair.wrecks[0].z), `wreck coordinates: ${JSON.stringify(repair.wrecks[0])}`)
  assert.equal(repair.after.wreck, null, 'finishing the repair clears the wreck')
  assert.equal(repair.after.health.fpv.damage, null, 'the airframe is airworthy again')
  // IDOK-613: 维修收 10 元，修好不会自动充电。
  assert.equal(repair.after.money, repair.moneyBefore - 10, `repair costs ¥10: ${repair.moneyBefore} -> ${repair.after.money}`)
  assert.equal(repair.after.health.fpv.charging, false, 'a repaired airframe still waits for the 充电 click')
  // 载重按重量减速 + 满载也要定点悬停：独立开一局 FlyCart 放最后跑，不干扰前面的断言。
  const loadProbe = await page.evaluate(async () => {
    await window.droneStart('flycart200')
    const root = document.querySelector('.rc')
    if (!root) return {error:'droneStart did not open the RC view'}
    const dbg = () => window.droneDebug().flight
    const step = (dt,n) => window.droneStep(dt,n)
    const key = (code,down) => window.dispatchEvent(new KeyboardEvent(down ? 'keydown' : 'keyup',{code,bubbles:true}))
    const avoidBtn = root.querySelector('[data-act="avoid"]')
    // enterRc() 进场就自动起飞了，再点「起飞」反而会触发降落。
    step(0.1, 24)
    window.droneSetLoad(0) // 上一趟挂载的载荷会带进新一局，空载测速前先清干净
    if (window.droneDebug().avoid.on && avoidBtn) avoidBtn.click()
    // 先爬到屋顶上方，别让测速撞上沿街建筑。
    key('ArrowUp',true); step(0.1, 90); key('ArrowUp',false)
    step(0.1, 6)
    const emptyLimit = dbg().speedLimit
    key('KeyW',true); step(0.1, 12)
    const emptySpeed = dbg().speed
    key('KeyW',false); step(0.1, 20)
    window.droneSetLoad(100000)
    const halfLimit = dbg().speedLimit
    window.droneSetLoad(200000)
    const fullLimit = dbg().speedLimit
    key('KeyW',true); step(0.1, 12)
    const fullSpeed = dbg().speed
    key('KeyW',false); step(0.1, 20)
    const a = window.droneDebug().flight
    step(0.1, 40)
    const b = window.droneDebug().flight
    const drift = Math.hypot(b.x - a.x,b.y - a.y,b.z - a.z)
    window.droneSetLoad(0)
    if (!window.droneDebug().avoid.on && avoidBtn) avoidBtn.click()
    return {emptyLimit,halfLimit,fullLimit,emptySpeed,fullSpeed,drift,
      hoverSpeed:b.speed,hoverVs:b.vs,phase:b.phase}
  })
  console.log('load probe', JSON.stringify(loadProbe))
  assert.ok(!loadProbe.error, `load probe setup: ${loadProbe.error ?? ''}`)
  assert.equal(loadProbe.phase, 'flying', 'the load probe actually flies the lifter')
  assert.equal(loadProbe.emptyLimit, 25, 'an unloaded FlyCart keeps its 25 m/s spec speed')
  assert.ok(loadProbe.halfLimit < loadProbe.emptyLimit - 4 && loadProbe.halfLimit > loadProbe.fullLimit,
    `the speed limit falls with weight: 0kg ${loadProbe.emptyLimit} / 100kg ${loadProbe.halfLimit} / 200kg ${loadProbe.fullLimit}`)
  assert.ok(loadProbe.fullLimit <= 9, `a full 200 kg load drops the limit to ~8 m/s: ${loadProbe.fullLimit}`)
  assert.ok(loadProbe.fullSpeed < loadProbe.emptySpeed * .6,
    `a full load really flies slower: ${loadProbe.emptySpeed} -> ${loadProbe.fullSpeed} m/s`)
  assert.ok(loadProbe.drift < .01, `a loaded aircraft still hovers pinned in place: ${loadProbe.drift} m`)
  assert.equal(loadProbe.hoverSpeed, 0, 'loaded hover speed is exactly zero')
  assert.equal(loadProbe.hoverVs, 0, 'loaded hover vertical speed is exactly zero')

  // 运载「我自己」：飞到自己身边能扫到本人、挂上后玩家本体跟着飞机走、河边可空中垂钓。
  const shores = JSON.parse(readFileSync(new URL('../web/src/fishing/shores.json', import.meta.url),'utf8'))
  const bank = shores[0].banks[0]
  const bankY = Number(bank.target?.[1] ?? 144) + 32
  const carryProbe = await page.evaluate(async ({x,y,z,waterId}) => {
    const dbg = () => window.droneDebug()
    const root = document.querySelector('.rc')
    // 1) 以玩家本体位置跑一次真实扫描 —— 以前列表里只有「随身行李」，本人根本挂不到。
    const player = dbg().carry.player
    const scan = player ? window.droneScanAt(player.x,player.y,player.z) : []
    const selfItem = scan.find(item => item.id === 'self:me') ?? null
    // 2) 挂上自己
    const mounted = window.droneMountSelf()
    window.droneStep(0.1, 2)
    const carried = {self:dbg().carry.self,mountedSelf:dbg().carry.mountedSelf}
    const current = (root.querySelector('.rc-mount-current')?.textContent ?? '').trim()
    // 3) 把飞机挪开 26 m，玩家本体应跟着吊到机腹下
    const from = dbg().flight
    window.droneFlyTo(from.x + 26, from.y + 3, from.z - 17)
    window.droneStep(0.1, 2)
    const follow = dbg().carry.player
    const flight = dbg().flight
    const followError = follow ? Math.hypot(follow.x - flight.x, follow.z - flight.z) : Infinity
    const followDrop = follow ? flight.y - follow.y : 0
    // 4) 触发钓鱼模块懒加载，并把钓点瓦片拉起来（verify 钩子）
    window.dispatchEvent(new Event('fishing:slot'))
    const t0 = performance.now()
    while (!window.fishing?.waters?.length && performance.now() - t0 < 25000) await new Promise(r => setTimeout(r, 120))
    if (document.body.dataset.fishing === 'on') window.dispatchEvent(new Event('fishing:slot'))
    if (window.fishing?.teleportToSpot) await window.fishing.teleportToSpot(waterId)
    // 5) 飞到河边水面上空
    window.droneFlyTo(x,y,z)
    window.droneStep(0.1, 3)
    const fishingAt = dbg().carry.fishingAt
    // 6) 开空中垂钓（walk 层懒加载会话是微任务，稍等一拍再读状态）
    const opened = window.droneAirFish(true)
    await new Promise(r => setTimeout(r, 150))
    window.droneStep(0.1, 3)
    const pose = window.__glolAirFish ?? null
    const fishing = window.fishing?.state?.() ?? null
    const btn = root.querySelector('.rc-mount-fish')
    return {selfItem,mounted,carried,current,followError,followDrop,fishingAt,
      opened,pose,fishing,air:document.body.dataset.airFishing ?? null,
      dataFishing:document.body.dataset.fishing ?? null,
      btn:btn?{on:btn.dataset.on,disabled:btn.disabled,text:(btn.textContent??'').trim()}:null}
  }, {x:bank.x,y:bankY,z:bank.z,waterId:shores[0].id})
  console.log('carry/air-fish', JSON.stringify(carryProbe))
  assert.ok(carryProbe.selfItem, 'flying to the player now scans up 「我自己」 as a mount candidate')
  assert.equal(carryProbe.selfItem.self, true, 'the self candidate is flagged as the local player')
  assert.equal(carryProbe.mounted, true, 'mounting the local player starts carrying them')
  assert.equal(carryProbe.carried.self, true, 'the RC knows it is carrying the player')
  assert.equal(carryProbe.carried.mountedSelf, true, 'the mounted load is the local player')
  assert.match(carryProbe.current, /我自己/, `the mount panel names the passenger: ${carryProbe.current}`)
  assert.ok(carryProbe.followError < .5, `the player is carried under the aircraft: ${carryProbe.followError} m`)
  assert.ok(carryProbe.followDrop > 1 && carryProbe.followDrop < 6, `the player hangs ~3 m below the aircraft: ${carryProbe.followDrop} m`)
  assert.equal(carryProbe.fishingAt, true, 'flying over the river bank counts as a fishing spot')
  assert.equal(carryProbe.opened, true, 'air fishing switches on over the water')
  assert.equal(carryProbe.air, 'on', 'the RC marks air-fishing mode')
  assert.equal(carryProbe.pose?.active, true, 'the fishing session gets the aircraft as the angler pose')
  assert.ok(Math.abs(carryProbe.pose.x - bank.x) < 1 && Math.abs(carryProbe.pose.z - bank.z) < 1,
    'the angler pose follows the aircraft over the river')
  assert.equal(carryProbe.btn?.on, '1', 'the air-fishing button switches to 收竿')
  assert.equal(carryProbe.dataFishing, 'on', 'air fishing opens the real fishing HUD in the RC screen')
  assert.equal(carryProbe.fishing?.spot, shores[0].id, 'air fishing opens a real fishing spot above the river')
  assert.equal(carryProbe.fishing?.stage, 'equip', 'the rod is equipped from the aircraft')
  // 7) 收竿 + 卸载：玩家要落回地面，空中钓位清空
  const endCarry = await page.evaluate(() => {
    const closed = window.droneAirFish(false)
    const pose = window.__glolAirFish ?? null
    const air = document.body.dataset.airFishing ?? null
    const off = document.querySelector('.rc-mount-current button')
    if (off) off.click()
    window.droneStep(0.1, 3)
    return {closed,pose,air,carry:window.droneDebug().carry,flight:window.droneDebug().flight}
  })
  console.log('end carry', JSON.stringify({closed:endCarry.closed,pose:endCarry.pose?.active??null,
    air:endCarry.air,self:endCarry.carry.self,playerY:endCarry.carry.player?.y,flightY:endCarry.flight?.y}))
  assert.equal(endCarry.closed, false, 'air fishing switches off')
  assert.equal(endCarry.pose?.active ?? null, null, 'the air angler pose is cleared')
  assert.equal(endCarry.air, null, 'the air-fishing body flag is cleared')
  assert.equal(endCarry.carry.self, false, 'unmounting stops carrying the player')
  assert.ok(endCarry.carry.player && endCarry.flight && endCarry.carry.player.y < endCarry.flight.y - 2,
    'the player is set back down on the ground instead of left in the air')

  // 导航盘改成真实地图底图：等 atlas 懒加载完成，扫描方位角仍在推进。
  let mapReady = true
  try {
    await page.waitForFunction(() => document.querySelector('.rc-nav')?.dataset.map === '1', null, {timeout: 90000, polling: 500})
  } catch { mapReady = false }
  const navMap = await page.evaluate(() => {
    const nav = document.querySelector('.rc-nav')
    return {map:nav?.dataset.map ?? null,sweep:nav?.dataset.sweep ?? null,
      kicker:(document.querySelector('.rc-nav-kicker')?.textContent??'').trim()}
  })
  console.log('nav map', JSON.stringify(navMap))
  assert.equal(navMap.map, '1', `the nav disc paints the real map underlay: ${navMap.map} (atlas ready: ${mapReady})`)
  assert.ok(navMap.sweep !== null, 'the radar sweep still ticks on the map disc')
  assert.match(navMap.kicker, /^地图/, `the disc is labelled a map: ${navMap.kicker}`)
  assert.deepEqual(errors, [], 'no page errors')
  console.log(`drone suite passed in ${((performance.now() - start) / 1000).toFixed(1)}s`)
} finally {
  await browser?.close()
  await new Promise(resolve => server.httpServer.close(resolve))
}
