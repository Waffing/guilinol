// IDOK-715 F-5 回归：单块 trimesh 有上限；rapier 错误上报必须带 label/tris 便于聚合。
import assert from 'node:assert/strict'
import {test} from 'node:test'
import {readFileSync} from 'node:fs'

const physics = readFileSync(new URL('../web/src/walk/physics.ts', import.meta.url), 'utf8')
const sentry = readFileSync(new URL('../web/src/sentry.ts', import.meta.url), 'utf8')

test('单块 trimesh 三角数上限与跳过路径存在', () => {
  assert.ok(physics.includes('MAX_TRIS_PER_COLLIDER'), '必须有单块上限常量')
  const m = /MAX_TRIS_PER_COLLIDER\s*=\s*(\d+)/.exec(physics)
  assert.ok(m, '上限要有具体数值')
  const limit = Number(m[1])
  assert.ok(limit >= 50000 && limit <= 2000000, `上限 ${limit} 不合理`)
  assert.ok(physics.includes("captureSignal('trimesh_oversized'"), '超限要报一次信号')
  assert.ok(physics.includes("breadcrumb('trimeshOversized'"), '超限要留 breadcrumb')
})

test('rapier 错误上报带 label / tris 标签', () => {
  assert.ok(sentry.includes('tags?: Record<string, string>'), 'captureError 必须支持 tags')
  assert.ok(physics.includes('tags.label'), 'label 必须进 tags')
  assert.ok(physics.includes('tags.tris'), 'tris 必须进 tags')
  assert.ok(physics.includes('captureError(error,{...extra,...collectDiagStats()},tags)'), '上报时要把 tags 传下去')
})
