/**
 * 残差校正的行为验证。
 *
 * 这类实现最常见的三个错法，每一个都有对应断言：
 *  1. 每帧重算残差 → 衰减被重置回满值，等于没平滑（第一帧就跳到位）。
 *  2. 自激 → 补过的量又被当成新残差，误差来回放大。
 *  3. 限幅丢校正 → 超过阈值直接清零，画面从平滑追上变回硬跳。
 */
import assert from 'node:assert/strict'
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import test from 'node:test'
import {build} from 'esbuild'

const dir = mkdtempSync(join(tmpdir(), 'glol-corr-'))
const bundle = join(dir, 'bundle.mjs')
const entry = join(dir, 'entry.ts')
writeFileSync(entry, `export * from ${JSON.stringify(join(process.cwd(), 'web/src/net-correction.ts'))}\n`)

let mod
test.before(async () => {
  await build({entryPoints: [entry], outfile: bundle, bundle: true, format: 'esm', platform: 'node', target: 'node18'})
  mod = await import(bundle)
})
test.after(() => rmSync(dir, {recursive: true, force: true}))

const FRAME = 1 / 60

/** 目标按 walk 每帧匀速推进；在 jumpAt 那一帧突然改到 jumpTo。 */
function simulate({frames = 120, walk = 0, jumpAt = -1, jumpTo = 0, speed = 5} = {}) {
  const c = mod.createCorrection()
  const render = {x: 0, y: 0, z: 0, yaw: 0}
  const trace = []
  for (let i = 0; i < frames; i++) {
    const tx = i < jumpAt ? walk * i * FRAME : jumpTo
    c.apply(FRAME, {x: tx, y: 0, z: 0, yaw: 0, v: speed}, render)
    trace.push({x: render.x, tx, residual: c.magnitude()})
  }
  return trace
}

test('阈值内的跳变被平滑吃掉，不第一帧到位', () => {
  // 走了 30 帧后突然差 2m（阈值 5m 以内）
  const trace = simulate({frames: 90, jumpAt: 30, jumpTo: 2, speed: 0})
  const beforeJump = trace[29].x
  const after = trace.slice(30)
  const firstStep = Math.abs(after[0].x - beforeJump)
  // 第一帧不该直接到位（那是跳），也不该完全不动
  assert.ok(firstStep < 1.8, `第一帧跳得太猛：${firstStep.toFixed(2)}m`)
  assert.ok(firstStep > 0.02, `第一帧几乎没动，没在追：${firstStep.toFixed(4)}m`)
  // 一秒内收敛
  const final = trace[trace.length - 1]
  assert.ok(Math.abs(final.x - 2) < 0.05, `1 秒后应基本到位：${final.x.toFixed(3)}`)
})

test('不会自激：残差单调收敛', () => {
  const trace = simulate({frames: 90, jumpAt: 20, jumpTo: 3, speed: 0})
  const residuals = trace.slice(20).map(t => t.residual)
  for (let i = 1; i < residuals.length; i++) {
    assert.ok(residuals[i] <= residuals[i - 1] + 1e-9,
      `第 ${i} 帧残差反弹：${residuals[i - 1].toFixed(4)} → ${residuals[i].toFixed(4)}`)
  }
  assert.ok(residuals[residuals.length - 1] < 0.01, `残差应趋零：${residuals[residuals.length - 1]}`)
})

test('超过阈值直接对齐，不做无意义追赶', () => {
  // 站着不动却跳 20m：传送
  const trace = simulate({frames: 5, jumpAt: 1, jumpTo: 20, speed: 0})
  assert.equal(trace[1].x, 20, '超过阈值应第一帧到位')
  assert.equal(trace[1].residual, 0, '硬对齐后残差必须清零')
})

test('阈值随速度放宽：高速时更大的跳变走平滑', () => {
  // 20 m/s → 阈值 max(5, 10) = 10m
  const fast = simulate({frames: 3, jumpAt: 1, jumpTo: 8, speed: 20})
  assert.ok(fast[1].residual > 0, '8m 在 20m/s 的阈值内，应保留为残差')

  // 静止 → 阈值 5m，8m 超了
  const still = simulate({frames: 3, jumpAt: 1, jumpTo: 8, speed: 0})
  assert.equal(still[1].residual, 0, '8m 超过静止阈值，应硬对齐')
})

test('正常匀速推进不产生残差（不把每帧位移当跳变）', () => {
  const trace = simulate({frames: 120, walk: 5, speed: 5})
  const maxResidual = Math.max(...trace.map(t => t.residual))
  assert.ok(maxResidual < 0.01, `正常走动不该累积残差：${maxResidual.toFixed(4)}`)
  const last = trace[trace.length - 1]
  assert.ok(Math.abs(last.x - last.tx) < 0.02, '匀速时渲染应紧跟目标')
})

test('衰减与帧率无关', () => {
  const converge = fps => {
    const c = mod.createCorrection()
    const dt = 1 / fps
    const render = {x: 0, y: 0, z: 0, yaw: 0}
    c.apply(dt, {x: 0, y: 0, z: 0, yaw: 0, v: 0}, render)   // 对齐
    c.apply(dt, {x: 2, y: 0, z: 0, yaw: 0, v: 0}, render)   // 跳 2m
    for (let t = 0; t < 0.3; t += dt) c.apply(dt, {x: 2, y: 0, z: 0, yaw: 0, v: 0}, render)
    return render.x
  }
  const a = converge(30), b = converge(144)
  assert.ok(Math.abs(a - b) < 0.05, `不同帧率收敛不一致：30fps=${a.toFixed(3)} 144fps=${b.toFixed(3)}`)
})

test('角度跳变也平滑，不瞬间翻转', () => {
  const c = mod.createCorrection()
  const render = {x: 0, y: 0, z: 0, yaw: 0}
  c.apply(FRAME, {x: 0, y: 0, z: 0, yaw: 0, v: 0}, render)
  const turn = 170 * Math.PI / 180
  c.apply(FRAME, {x: 0, y: 0, z: 0, yaw: turn, v: 0}, render)
  assert.ok(Math.abs(render.yaw) < turn * 0.95, '角度不该第一帧就转完')
  assert.ok(Math.abs(render.yaw) > 0, '角度应该在动')
})
