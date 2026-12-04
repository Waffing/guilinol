/**
 * 位置时间轴的行为验证。
 *
 * 结构：全局 clock 只回答「服务端此刻是第几 tick」，每个角色自带播放头。
 * 播放头必须按角色独立——近处 20Hz 与外圈 5Hz 需要的延迟差好几格，
 * 共用一个就等于让最快那条流决定全场延迟，慢流只能硬外推。
 *
 * 判据不是「代码看起来对」，而是：
 *  - 同样抖动下，相邻帧位移的最大跳变与标准差变小（不瞬移、不频闪）
 *  - 混合 20Hz + 5Hz 时，外圈玩家也不能靠外推过日子
 *  - 播放头在断流时单调，迟到包不让它后退
 */
import assert from 'node:assert/strict'
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import test from 'node:test'
import {build} from 'esbuild'

const dir = mkdtempSync(join(tmpdir(), 'glol-net-smooth-'))
const bundle = join(dir, 'bundle.mjs')
const entry = join(dir, 'entry.ts')
writeFileSync(entry, `export * from ${JSON.stringify(join(process.cwd(), 'web/src/net-smooth.ts'))}\n`)

let mod
test.before(async () => {
  await build({entryPoints: [entry], outfile: bundle, bundle: true, format: 'esm', platform: 'node', target: 'node18'})
  mod = await import(bundle)
})
test.after(() => rmSync(dir, {recursive: true, force: true}))

const TICK_MS = 50
const FRAME = 1000 / 60
/** 匀速直线：5 m/s。 */
const pathAt = t => ({x: t * 5, y: 0, z: 0, yaw: 0, v: 5})

function rng(seed) {
  let s = seed >>> 0
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0
    return s / 4294967296
  }
}

/** 单人模拟。useTimeline=false 走旧的「收到即设目标 + 指数平滑」。 */
function run(useTimeline, jitterMs, dropRate, seconds, seed = 7) {
  const rand = rng(seed)
  const frames = []
  const packets = []
  for (let tick = 1; tick * TICK_MS < seconds * 1000; tick++) {
    if (rand() < dropRate) continue
    const sendAt = tick * TICK_MS
    const arrival = sendAt + Math.max(4, 50 + (rand() * 2 - 1) * jitterMs)
    packets.push({tick, arrival, sample: pathAt(sendAt / 1000)})
  }
  packets.sort((a, b) => a.arrival - b.arrival)

  const clock = useTimeline ? mod.createSyncClock() : null
  const buffer = useTimeline ? mod.createPoseBuffer() : null
  let target = 0
  let oldX = 0
  const alpha = 1 - Math.exp((-20 * FRAME) / 1000)
  let next = 0

  for (let now = 0; now < seconds * 1000; now += FRAME) {
    while (next < packets.length && packets[next].arrival <= now) {
      const p = packets[next++]
      target = p.sample.x
      if (useTimeline) {
        clock.receive(p.tick, now)
        buffer.receive(p.tick, p.sample, now)
      }
    }
    if (useTimeline) {
      const tick = buffer.advance(now, clock.estimate(now), clock.jitterTicks())
      const s = tick === undefined ? null : buffer.at(tick)
      frames.push(s ? s.x : oldX)
    } else {
      oldX += (target - oldX) * alpha
      frames.push(oldX)
    }
  }
  return frames
}

function jumps(frames) {
  const d = []
  for (let i = 1; i < frames.length; i++) d.push(Math.abs(frames[i] - frames[i - 1]))
  const mean = d.reduce((a, b) => a + b, 0) / d.length
  const variance = d.reduce((a, b) => a + (b - mean) ** 2, 0) / d.length
  return {max: Math.max(...d), sd: Math.sqrt(variance)}
}

const steady = f => f.slice(60)
const report = (label, a, b) =>
  `${label}: old(max=${a.max.toFixed(4)} sd=${a.sd.toFixed(4)}) new(max=${b.max.toFixed(4)} sd=${b.sd.toFixed(4)})`

test('稳定网络：不放大抖动', () => {
  const a = jumps(steady(run(false, 8, 0, 6)))
  const b = jumps(steady(run(true, 8, 0, 6)))
  assert.ok(b.max <= a.max * 1.3 + 0.002, report('稳定网络', a, b))
  assert.ok(b.sd <= a.sd * 1.3 + 0.002, report('稳定网络标准差', a, b))
})

test('抖动 45ms：不瞬移（最大跳变换小）', () => {
  const a = jumps(steady(run(false, 45, 0, 8)))
  const b = jumps(steady(run(true, 45, 0, 8)))
  assert.ok(b.max < a.max, report('抖动 45ms', a, b))
})

test('抖动 45ms：不频闪（相邻帧位移标准差变小）', () => {
  const a = jumps(steady(run(false, 45, 0, 8)))
  const b = jumps(steady(run(true, 45, 0, 8)))
  assert.ok(b.sd < a.sd, report('抖动 45ms 标准差', a, b))
})

test('丢包 8%：缺口不变成追赶式猛冲', () => {
  const a = jumps(steady(run(false, 30, 0.08, 8)))
  const b = jumps(steady(run(true, 30, 0.08, 8)))
  assert.ok(b.max <= a.max, report('丢包 8%', a, b))
})

test('每人独立播放头：混合 20Hz+5Hz 时外圈不靠硬外推', () => {
  const rand = rng(11)
  const clock = mod.createSyncClock()
  const near = mod.createPoseBuffer()
  const far = mod.createPoseBuffer()
  const all = []
  for (let tick = 1; tick * TICK_MS < 12000; tick++) {
    all.push({who: 'near', tick, at: tick * TICK_MS + 150 + (rand() * 2 - 1) * 10})
  }
  for (let tick = 4; tick * TICK_MS < 12000; tick += 4) {
    all.push({who: 'far', tick, at: tick * TICK_MS + 150 + (rand() * 2 - 1) * 10})
  }
  all.sort((a, b) => a.at - b.at)

  let i = 0
  let now = 0
  const farXs = []
  for (let f = 0; f < 720; f++) {
    while (i < all.length && all[i].at <= now) {
      const p = all[i++]
      clock.receive(p.tick, p.at)
      const buf = p.who === 'near' ? near : far
      buf.receive(p.tick, {x: p.tick * 0.25, y: 0, z: 0, yaw: 0, v: 5}, p.at)
    }
    const est = clock.estimate(now)
    const jt = clock.jitterTicks()
    near.advance(now, est, jt)
    const tf = far.advance(now, est, jt)
    if (f >= 240 && tf !== undefined) {
      const s = far.at(tf)
      if (s) farXs.push(s.x)
    }
    now += FRAME
  }

  // 外圈 4 格才来一包，延迟必须比近邻深
  assert.ok(far.delayTicks(0) > near.delayTicks(0),
    `外圈延迟应更深：near=${near.delayTicks(0)} far=${far.delayTicks(0)}`)

  const d = []
  for (let k = 1; k < farXs.length; k++) d.push(Math.abs(farXs[k] - farXs[k - 1]))
  const expect = 5 * FRAME / 1000
  const stalls = d.filter(v => v < 0.005).length
  const sd = Math.sqrt(d.reduce((a, b) => a + (b - expect) ** 2, 0) / d.length)
  assert.ok(stalls / d.length < 0.05,
    `外圈停滞帧应 <5%：实测 ${((stalls / d.length) * 100).toFixed(0)}%`)
  assert.ok(sd < 0.015, `外圈位移标准差应 <15mm：实测 ${(sd * 1000).toFixed(1)}mm`)
})

test('共享时钟、独立缓冲：同一 tick 处各取自己的插值', () => {
  const clock = mod.createSyncClock()
  const a = mod.createPoseBuffer()
  const rand = rng(5)
  let last = 0
  for (let tick = 1; tick <= 120; tick++) {
    const now = tick * TICK_MS + (rand() * 2 - 1) * 30
    clock.receive(tick, now)
    a.receive(tick, {x: tick * 5, y: 0, z: 0, yaw: 0, v: 5}, now)
    last = now
  }
  const at = last + 16
  const tick = a.advance(at, clock.estimate(at), 0)
  assert.ok(Number.isFinite(tick), '播放头必须可用')
  const pa = a.at(tick)
  assert.ok(pa)
  // a 每 tick 都有样本，插值必须精确落在 tick*5
  assert.ok(Math.abs(pa.x - tick * 5) < 1e-6, `取错时刻：${pa.x} vs ${tick * 5}`)
})

test('载具和人取同一 tick：两者差值恒定，不会错开', () => {
  const clock = mod.createSyncClock()
  const buf = mod.createPoseBuffer()
  for (let tick = 1; tick <= 40; tick++) {
    clock.receive(tick, tick * TICK_MS)
    buf.receive(tick, {x: tick, y: 0, z: 0, yaw: 0, v: 5, bx: tick + 0.5, bz: 0, byaw: 0, riding: true}, tick * TICK_MS)
  }
  const at = 41 * TICK_MS
  const tick = buf.advance(at, clock.estimate(at), 0)
  const s = buf.at(tick)
  assert.ok(s)
  assert.equal(s.riding, true)
  assert.ok(Math.abs(s.bx - s.x - 0.5) < 1e-9, `人与车应同源：x=${s.x} bx=${s.bx}`)
})

test('传送后立刻采用新位置，不滑过去', () => {
  const clock = mod.createSyncClock()
  const buf = mod.createPoseBuffer()
  for (let tick = 1; tick <= 20; tick++) {
    clock.receive(tick, tick * TICK_MS)
    buf.receive(tick, pathAt(tick * TICK_MS / 1000), tick * TICK_MS)
  }
  buf.clear()   // 对应 move() 里位移 >25m 的处理
  const jump = 21
  clock.receive(jump, jump * TICK_MS)
  buf.receive(jump, {x: 999, y: 0, z: 999, yaw: 0, v: 0}, jump * TICK_MS)
  const at = (jump + 1) * TICK_MS
  const tick = buf.advance(at, clock.estimate(at), 0)
  assert.equal(buf.at(tick).x, 999, '传送后不应还画在旧位置')
})

test('tick 倒退的包被丢弃，不会把时钟拉回过去', () => {
  const clock = mod.createSyncClock()
  for (let tick = 1000; tick < 1020; tick++) clock.receive(tick, tick * TICK_MS)
  clock.estimate(1020 * TICK_MS)
  clock.receive(5, 1021 * TICK_MS)
  assert.equal(clock.stats().latest, 1019, `不应采纳倒退的 tick：${clock.stats().latest}`)
})

test('迟到包不会让播放头后退', () => {
  const clock = mod.createSyncClock()
  const buf = mod.createPoseBuffer()
  for (let tick = 1; tick <= 20; tick++) {
    clock.receive(tick, tick * TICK_MS)
    buf.receive(tick, pathAt(tick * TICK_MS / 1000), tick * TICK_MS)
  }
  const head = buf.advance(21 * TICK_MS, clock.estimate(21 * TICK_MS), 0)
  // 迟到 450ms 的包
  clock.receive(12, 21 * TICK_MS + 5)
  buf.receive(12, pathAt(12 * TICK_MS / 1000), 21 * TICK_MS + 5)
  const after = buf.advance(22 * TICK_MS, clock.estimate(22 * TICK_MS), 0)
  assert.ok(after >= head, `播放头后退了：${head} → ${after}`)
})

test('断流时播放头单调，不来回跳（频闪的直接来源）', () => {
  const clock = mod.createSyncClock()
  const buf = mod.createPoseBuffer()
  for (let tick = 1; tick <= 100; tick++) {
    clock.receive(tick, tick * TICK_MS)
    buf.receive(tick, pathAt(tick * TICK_MS / 1000), tick * TICK_MS)
  }
  const heads = []
  for (let f = 1; f <= 180; f++) {
    const now = 100 * TICK_MS + f * FRAME
    const t = buf.advance(now, clock.estimate(now), clock.jitterTicks())
    if (t !== undefined) heads.push(t)
  }
  let maxBack = 0
  let maxFwd = 0
  for (let i = 1; i < heads.length; i++) {
    const d = heads[i] - heads[i - 1]
    if (d > maxFwd) maxFwd = d
    if (d < maxBack) maxBack = d
  }
  assert.ok(maxBack === 0, `断流时播放头后退了 ${maxBack.toFixed(3)} tick`)
  // 60fps 一帧 1/3 tick，10% 变速上限，允许少量余量
  assert.ok(maxFwd <= 2, `断流时单帧前进过大：${maxFwd.toFixed(2)} tick`)
})

test('抖动越大延迟越深（自适应）', () => {
  const calm = mod.createSyncClock()
  const noisy = mod.createSyncClock()
  const rand = rng(3)
  for (let tick = 1; tick <= 120; tick++) {
    const base = tick * TICK_MS
    calm.receive(tick, base + (rand() * 2 - 1) * 3)
    noisy.receive(tick, base + (rand() * 2 - 1) * 60)
  }
  assert.ok(noisy.stats().jitter > calm.stats().jitter,
    `抖动估计应更大：${calm.stats().jitter} vs ${noisy.stats().jitter}`)
  assert.ok(noisy.jitterTicks() >= calm.jitterTicks(),
    `延迟补偿应不小于：${calm.jitterTicks()} vs ${noisy.jitterTicks()}`)
})

test('同一 tick 的重复包采用后到的（最新数据）', () => {
  const buf = mod.createPoseBuffer()
  buf.receive(5, {x: 1, y: 0, z: 0, yaw: 0, v: 0})
  buf.receive(5, {x: 2, y: 0, z: 0, yaw: 0, v: 0})
  // 快照与逐包混流时到这里，取旧值会让所有人系统性晚一拍
  assert.equal(buf.at(5).x, 2, '同一 tick 应取最新数据')
})

test('外推有上限：断流时不会滑出很远', () => {
  const buf = mod.createPoseBuffer()
  for (let tick = 1; tick <= 10; tick++) buf.receive(tick, pathAt(tick * TICK_MS / 1000))
  const s = buf.at(10 + 40)
  const last = pathAt((10 * TICK_MS) / 1000).x
  assert.ok(s.x - last < 1, `外推必须封顶：last=${last} got=${s.x}`)
})

test('外推时速度随外推量衰减，停下的人不会被一直判成跑动', () => {
  const buf = mod.createPoseBuffer()
  for (let tick = 1; tick <= 10; tick++) buf.receive(tick, pathAt(tick * TICK_MS / 1000))
  const s = buf.at(11)   // 刚过最后一个样本
  assert.ok(s.v < 5, `外推时速度应衰减：${s.v}`)
})
