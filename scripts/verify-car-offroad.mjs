// IDOK-630: drive a parked sedan over kerbs and off the carriageway in the built world; buildings must still stop it.
import assert from 'node:assert/strict'
import {mkdir, readFile} from 'node:fs/promises'
import {gunzipSync} from 'node:zlib'
import {chromium} from 'playwright'
import {preview} from 'vite'

const out = process.env.CAPTURES || 'captures/car-offroad', measure = process.argv.includes('--measure')
await mkdir(out, {recursive: true})
const data = JSON.parse(gunzipSync(await readFile('dist/world/vehicles.bin')))
const [left, top, width, height, step] = data.motorGrid, packed = Buffer.from(data.motorMask, 'base64')
const mask = data.maskEncoding === 'gzip' ? gunzipSync(packed) : packed
const motorCells = {left, top, width, height, step, mask: [...mask]}
const server = await preview({root: 'web', configFile: 'web/vite.config.ts', preview: {host: '127.0.0.1', port: 0}})
const browser = await chromium.launch({executablePath: process.env.CHROMIUM, args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader']})
const errors = [], runs = []
try {
  const page = await browser.newPage({viewport: {width: 960, height: 540}})
  page.on('pageerror', err => errors.push(err.message))
  await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/?mode=walk&verify&radius=320&hour=9.5`)
  await page.waitForFunction(() => window.viewer?.walk?.active, null, {timeout: 240000})
  await page.evaluate(cells => {
    window.motorAt = (x, z) => {
      const c = Math.round((x - cells.left) / cells.step), r = Math.round((z - cells.top) / cells.step), i = r * cells.width + c
      return c >= 0 && r >= 0 && c < cells.width && r < cells.height && !!(cells.mask[i >> 3] & (128 >> (i & 7)))
    }
  }, motorCells)
  // Cars around the Zhengyang / Binjiang blocks, all inside the pinned dev world.
  const cars = data.cars.map(c => ({x: c[0], z: c[2], yaw: c[3], d: Math.hypot(c[0] + 572, c[2] + 92)})).sort((a, b) => a.d - b.d).slice(0, 14)
  for (const car of cars) {
    const result = await page.evaluate(async car => {
      const {walk, stream} = window.viewer
      walk.leave()
      if (!await walk.enter(car.x - Math.cos(car.yaw) * 1.38, car.z + Math.sin(car.yaw) * 1.38, car.yaw, 'car-offroad')) return {skip: 'enter'}
      const frame = async n => { for (let i = 0; i < n; i++) { walk.tick(1 / 60); if (i % 10 === 0) { stream.tick(walk.position); await new Promise(r => setTimeout(r, 0)) } } }
      for (let i = 0; i < 25; i++) { await frame(4); await new Promise(r => setTimeout(r, 120)) }
      window.dispatchEvent(new KeyboardEvent('keydown', {code: 'KeyF', key: 'f'}))
      window.dispatchEvent(new KeyboardEvent('keyup', {code: 'KeyF', key: 'f'}))
      await frame(40)
      if (walk.vehicle !== 'car') return {skip: 'mount'}
      for (let i = 0; i < 25; i++) { await frame(2); await new Promise(r => setTimeout(r, 120)) }
      // Pick the direction with a clear run over the nearest kerb: 3–14 m of road, then a raised off-road surface.
      const p = walk.position, base = walk.carSupportAt(p.x, p.z, p.y)?.y ?? p.y
      let best = null
      for (let a = 0; a < 48; a++) {
        const ang = a / 48 * Math.PI * 2, dx = -Math.sin(ang), dz = -Math.cos(ang)
        let rise = 0, kerb = 0, clear = true, off = 0
        for (let d = 1; d <= 22 && clear; d += .5) {
          const x = p.x + dx * d, z = p.z + dz * d, y = walk.supportAt(x, z, base + .4)?.y
          if (y === undefined || Math.abs(y - base) > .9) { clear = d > 14; break }
          for (const h of [.75, 1.2]) if (walk.blockedAt(x, y + h + .3, z)) clear = d > 18
          if (!window.motorAt(x, z)) { off++; if (!kerb) kerb = d; rise = Math.max(rise, y - base) }
        }
        const turn = Math.abs(Math.atan2(Math.sin(ang - walk.heading), Math.cos(ang - walk.heading)))
        if (clear && off > 12 && rise > .08 && kerb > 2 && turn < 1.2 && (!best || turn < best.turn)) best = {ang, dx, dz, rise, kerb, turn}
      }
      if (!best) { window.dispatchEvent(new KeyboardEvent('keydown', {code: 'KeyF', key: 'f'})); window.dispatchEvent(new KeyboardEvent('keyup', {code: 'KeyF', key: 'f'})); await frame(30); return {skip: 'no-kerb'} }
      const start = p.clone(), keys = new Set()
      const press = (code, on) => { if (keys.has(code) !== on) { window.dispatchEvent(new KeyboardEvent(on ? 'keydown' : 'keyup', {code})); on ? keys.add(code) : keys.delete(code) } }
      let offMax = 0, offMin = Infinity, dropMax = 0, prev = 0, offFrames = 0, rose = 0, sink = 0, obstacle = ''
      const target = {x: p.x + best.dx * 40, z: p.z + best.dz * 40}
      for (let f = 0; f < 600; f++) {
        const q = walk.position, want = Math.atan2(-(target.x - q.x), -(target.z - q.z)), err = Math.atan2(Math.sin(want - walk.heading), Math.cos(want - walk.heading))
        press('KeyA', err > .05); press('KeyD', err < -.05); press('KeyW', true)
        await frame(1)
        const at = walk.position, speed = walk.speed, off = !window.motorAt(at.x, at.z)
        if (off) {
          offFrames++; offMax = Math.max(offMax, speed); if (offFrames > 10) offMin = Math.min(offMin, speed)
          if (f > 5) dropMax = Math.max(dropMax, prev - speed)
          const top = walk.supportAt(at.x, at.z, at.y + .2)?.y
          if (top !== undefined) { rose = Math.max(rose, top - base); sink = Math.max(sink, top - walk.probe().foot) }
        }
        prev = speed
        if (walk.obstacle === 'streaming') { await new Promise(r => setTimeout(r, 60)); continue }
        if (walk.obstacle) { obstacle = walk.obstacle; if (speed < .3) break }
        if (Math.hypot(at.x - start.x, at.z - start.z) > best.kerb + 14) break
      }
      for (const k of [...keys]) press(k, false)
      return {best, offFrames, offMax, offMin, dropMax, rose, sink, obstacle, travelled: Math.hypot(walk.position.x - start.x, walk.position.z - start.z), end: walk.position.toArray()}
    }, car)
    console.log(JSON.stringify({car: [car.x, car.z], ...result}))
    if (result.skip) continue
    runs.push(result)
    if (result.offFrames > 30 && runs.filter(r => r.offFrames > 30).length <= 2) await page.screenshot({path: `${out}/kerb-${runs.length}.png`})
    if (runs.length >= 4) break
  }
  if (!measure) {
    const clean = runs.filter(r => !r.obstacle && r.offFrames > 20)
    assert(clean.length >= 2, `need two clean kerb crossings, got ${clean.length}/${runs.length}`)
    for (const r of clean) {
      assert(r.rose > .06, `climbed a raised surface: ${JSON.stringify(r)}`)
      assert(r.dropMax < .6, `no off-road damping: ${JSON.stringify(r)}`)
      assert(r.sink < .3, `body stays on the pavement: ${JSON.stringify(r)}`)
    }
  }
  // Buildings are not a kerb: point the car at the nearest one and hold W.
  const wall = await page.evaluate(async () => {
    const {walk, stream} = window.viewer
    if (walk.vehicle !== 'car') return null
    let inside = 0, peak = 0, hits = 0
    window.dispatchEvent(new KeyboardEvent('keydown', {code: 'KeyW'}))
    for (let i = 0; i < 900; i++) { walk.tick(1 / 60); peak = Math.max(peak, walk.speed); if (walk.probe().inHouse) inside++; if (walk.obstacle === 'building' || walk.obstacle === 'collision') hits++; if (i % 15 === 0) { stream.tick(walk.position); await new Promise(r => setTimeout(r, 0)) } }
    window.dispatchEvent(new KeyboardEvent('keyup', {code: 'KeyW'}))
    return {inside, peak, hits, obstacle: walk.obstacle}
  })
  console.log('wall', wall)
  if (!measure) assert(wall && wall.inside === 0 && wall.hits > 0, `car entered a building: ${JSON.stringify(wall)}`)
  assert.deepEqual(errors, [])
} finally {
  await browser.close()
  await server.close()
}
