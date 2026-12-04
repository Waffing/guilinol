/**
 * 端到端：假服务端发带 tick 的位置包，用真实的 net-smooth 消费。
 *
 * 验证的是主路径本身：协议字段（k / x,y,z / yaw）走一遍，确认字段名和客户端
 * 读法一致，并且抖动确实被吃掉，而不是只在单测里成立。
 */
import assert from 'node:assert/strict'
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import test from 'node:test'
import {build} from 'esbuild'

const dir = mkdtempSync(join(tmpdir(), 'glol-net-e2e-'))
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

/** 服务端视角：20Hz 采样一个 5 m/s 的玩家，tick = floor(ms/50)。 */
function serverPackets(seconds) {
  const out = []
  for (let at = 0; at < seconds * 1000; at += TICK_MS) {
    out.push({t: 'pos', id: 'p1', k: Math.floor(at / TICK_MS), x: (at / 1000) * 5, y: 0, z: 0, yaw: 0, v: 5})
  }
  return out
}

test('协议字段 k 能直接被共享时钟 + 缓冲消费', () => {
  const clock = mod.createSyncClock()
  const buffer = mod.createPoseBuffer()
  const packets = serverPackets(2)
  for (const p of packets) {
    assert.equal(typeof p.k, 'number', '服务端必须给位置包带 k')
    clock.receive(p.k, p.k * TICK_MS)
    buffer.receive(p.k, {x: p.x, y: p.y, z: p.z, yaw: p.yaw, v: p.v}, p.k * TICK_MS)
  }
  const tick = buffer.advance(2000, clock.estimate(2000), clock.jitterTicks())
  const s = buffer.at(tick)
  assert.ok(s, '有样本时必须能取值')
  // 播放头落后最新 tick 若干格，位置在轨迹内且在推进
  assert.ok(s.x > 0 && s.x < 10, `插值位置应在轨迹内：x=${s.x}`)
})

test('同样的到达抖动，画面抖动幅度显著小于原始位置', () => {
  const packets = serverPackets(6)
  const clock = mod.createSyncClock()
  const buffer = mod.createPoseBuffer()
  let seed = 42
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0
    return seed / 4294967296
  }
  const arrival = packets.map(p => p.k * TICK_MS + 50 + (rand() * 2 - 1) * 50)
  let next = 0
  const raw = []
  const smooth = []
  const frameMs = 1000 / 60
  for (let now = 0; now < 6000; now += frameMs) {
    let latest = 0
    while (next < packets.length && arrival[next] <= now) {
      const p = packets[next]
      latest = p.x
      clock.receive(p.k, now)
      buffer.receive(p.k, {x: p.x, y: p.y, z: p.z, yaw: p.yaw, v: p.v}, p.k * TICK_MS)
      next++
    }
    raw.push(latest)
    const tick = buffer.advance(now, clock.estimate(now), clock.jitterTicks())
    const s = tick === undefined ? null : buffer.at(tick)
    smooth.push(s ? s.x : latest)
  }
  const spread = a => {
    const d = []
    for (let i = 61; i < a.length; i++) d.push(Math.abs(a[i] - a[i - 1]))
    return {max: Math.max(...d), sd: Math.sqrt(d.reduce((x, y) => x + y * y, 0) / d.length)}
  }
  const a = spread(raw)
  const b = spread(smooth)
  assert.ok(b.sd < a.sd * 0.5, `画面抖动标准差应至少减半：raw=${a.sd.toFixed(4)} smooth=${b.sd.toFixed(4)}`)
})

test('远端降频（5Hz）时仍能插出中间帧，不会一格一格跳', () => {
  const clock = mod.createSyncClock()
  const buffer = mod.createPoseBuffer()
  // 200ms 一个包（AOI 外圈就是 5Hz）
  for (let tick = 0; tick <= 100; tick += 4) {
    clock.receive(tick, tick * TICK_MS)
    buffer.receive(tick, {x: tick * 0.25, y: 0, z: 0, yaw: 0, v: 5}, tick * TICK_MS)
  }
  const xs = []
  for (let f = 0; f < 60; f++) {
    const now = 100 * TICK_MS + f * (1000 / 60)
    const tick = buffer.advance(now, clock.estimate(now), clock.jitterTicks())
    const s = tick === undefined ? null : buffer.at(tick)
    if (s) xs.push(s.x)
  }
  const steps = []
  for (let i = 1; i < xs.length; i++) steps.push(Math.abs(xs[i] - xs[i - 1]))
  const maxStep = Math.max(...steps)
  // 5 m/s、1/60 s ≈ 0.083 m，允许 1.5 倍
  assert.ok(maxStep < 0.13, `低频包下也不应整段跳：maxStep=${maxStep.toFixed(4)}`)
})
