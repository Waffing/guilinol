// IDOK-715 F-Y 回归：物理 trap 不得让 three 的 rAF 循环永久停住，且非 Rapier 错误必须照旧抛出。
import assert from 'node:assert/strict'
import {test} from 'node:test'
import {readFileSync} from 'node:fs'

const mainSrc = readFileSync(new URL('../web/src/main.ts', import.meta.url), 'utf8')

test('walker.tick 走 safeWalkerTick 包装，不再裸调用', () => {
  assert.ok(mainSrc.includes('safeWalkerTick(elapsed/1000)'), '调用点必须换成 safeWalkerTick')
  assert.equal(/walker\.tick\(elapsed\/1000\)/.test(mainSrc), false, '不允许再裸调用 walker.tick')
})

test('只拦 Rapier 两类错误，其它必须重新抛出', () => {
  const idx = mainSrc.indexOf('function safeWalkerTick')
  assert.ok(idx > 0, 'safeWalkerTick 必须存在')
  const body = mainSrc.slice(idx, mainSrc.indexOf('\n  function animate', idx))
  assert.ok(body.includes('isRapierOomError(error)'), '要判 wasm trap / OOM')
  assert.ok(body.includes('isRapierWorldLockedError(error)'), '要判 world locked')
  assert.ok(body.includes('throw error'), '非物理错误必须原样抛出，不能吞掉')
  assert.ok(body.includes('physicsTrapReported = true'), '首次 trap 要落标记，避免每帧重复上报')
})

test('首次 trap 上报一次并给出可见提示', () => {
  const idx = mainSrc.indexOf('function safeWalkerTick')
  const body = mainSrc.slice(idx, mainSrc.indexOf('\n  function animate', idx))
  assert.ok(body.includes('captureError('), '要上报一条 error')
  assert.ok(body.includes('showContextLostBanner('), '要有可见提示，不能静默停住')
})
