// IDOK-501 存档点存档字段单测（IDOK-1100 已撤掉玩法，只保留字段的消毒/合并，旧云存档照常往返）。
import assert from 'node:assert/strict'
import {test} from 'node:test'

test('目录是单一数据源：id 唯一、白名单由目录生成、数量与地标对齐', async () => {
  const {checkpoints, CHECKPOINT_IDS} = await import('../web/src/game/checkpoints.ts')
  const {VALID_CHECKPOINT_IDS} = await import('../web/src/game/checkpoints-state.ts')
  assert.equal(new Set(CHECKPOINT_IDS).size, CHECKPOINT_IDS.length, 'id 必须唯一')
  assert.equal(VALID_CHECKPOINT_IDS.size, CHECKPOINT_IDS.length, '白名单应由目录生成，不手写')
  for (const id of CHECKPOINT_IDS) assert.ok(VALID_CHECKPOINT_IDS.has(id))
  assert.ok(checkpoints.length >= 55, `至少 55 处，实际 ${checkpoints.length}`)
  for (const c of checkpoints) {
    assert.ok(Number.isFinite(c.x) && Number.isFinite(c.z), `${c.id} 坐标非法`)
    assert.ok(Math.abs(c.x) < 50000 && Math.abs(c.z) < 50000, `${c.id} 坐标越界`)
    assert.ok(c.glyph && c.name && c.region, `${c.id} 缺展示字段`)
  }
})

test('记录 / 重记去重并置活跃；墓碑在重记时清除', async () => {
  const s = await import('../web/src/game/checkpoints-state.ts')
  let block = s.emptyCheckpoints()
  block = s.withRecordedCheckpoint(block, 'plaza', 1000)
  block = s.withRecordedCheckpoint(block, 'bridge', 2000)
  assert.deepEqual(block.records.map(r => r.id), ['plaza', 'bridge'])
  assert.equal(block.activeId, 'bridge')
  block = s.withRecordedCheckpoint(block, 'plaza', 3000)
  assert.deepEqual(block.records.map(r => r.id), ['bridge', 'plaza'])
  assert.equal(block.activeId, 'plaza')
  assert.equal(block.records.length, 2)

  block = s.withClearedCheckpoints(block, 4000, 'plaza')
  assert.equal(block.removed.plaza, 4000)
  block = s.withRecordedCheckpoint(block, 'plaza', 5000)
  assert.equal(block.removed.plaza, undefined, '重记必须清墓碑，否则会立刻被自己删掉')
  assert.equal(block.activeId, 'plaza')
})

test('删除留墓碑：合并后不会复活（评审意见 6）', async () => {
  const s = await import('../web/src/game/checkpoints-state.ts')
  // A 设备记录后删除；B 设备（云端）仍有旧记录。
  let local = s.emptyCheckpoints()
  local = s.withRecordedCheckpoint(local, 'plaza', 1000)
  local = s.withRecordedCheckpoint(local, 'bridge', 2000)
  local = s.withClearedCheckpoints(local, 3000, 'plaza')

  let cloud = s.emptyCheckpoints()
  cloud = s.withRecordedCheckpoint(cloud, 'plaza', 1000)
  cloud = s.withRecordedCheckpoint(cloud, 'bridge', 2000)

  const merged = s.mergeCheckpoints(local, cloud)
  assert.deepEqual(merged.records.map(r => r.id), ['bridge'], '被删的点不能借云端记录复活')
  assert.equal(merged.activeId, 'bridge')
})

test('合并：并集去重取更新、活跃点取最后记录较新一侧、上限裁剪', async () => {
  const s = await import('../web/src/game/checkpoints-state.ts')
  const local = {records: [{id: 'plaza', at: 900}, {id: 'fubo', at: 1500}], activeId: 'fubo', removed: {}}
  const cloud = {records: [{id: 'plaza', at: 500}, {id: 'bridge', at: 200}], activeId: 'bridge', removed: {}}
  const merged = s.mergeCheckpoints(local, cloud)
  assert.deepEqual(merged.records.map(r => r.id), ['bridge', 'plaza', 'fubo'])
  assert.equal(merged.activeId, 'fubo')

  const many = []
  const ids = []
  for (const c of (await import('../web/src/game/checkpoints.ts')).checkpoints) ids.push(c.id)
  ids.slice(0, s.CHECKPOINT_LIMIT + 4).forEach((id, i) => many.push({id, at: 1000 + i}))
  const capped = s.mergeCheckpoints({records: many, activeId: many[0].id, removed: {}}, s.emptyCheckpoints())
  assert.equal(capped.records.length, s.CHECKPOINT_LIMIT)
})

test('消毒：丢弃未知 id / 非法时刻 / 已被删除的记录，容忍损坏块', async () => {
  const s = await import('../web/src/game/checkpoints-state.ts')
  const block = s.sanitizeCheckpoints({
    records: [
      {id: 'plaza', at: 100},
      {id: 'hacked', at: 200},
      {id: 'bridge', at: 'bad'},
      {id: 42, at: 300},
      {id: 'duxiu', at: 300},
      {id: 'fubo', at: 400},
      'junk',
    ],
    activeId: 'hacked',
    removed: {fubo: 500, unknown: 999},
  })
  assert.deepEqual(block.records.map(r => r.id), ['plaza', 'duxiu'])
  assert.equal(block.activeId, 'duxiu')
  assert.deepEqual(Object.keys(block.removed), ['fubo'])
  assert.deepEqual(s.sanitizeCheckpoints(null), s.emptyCheckpoints())
})

test('云本地合并经 sanitizeSave 往返后仍不复活被删点', async () => {
  const save = await import('../web/src/game/save.ts')
  const base = {schemaVersion: 2, money: 100, updatedAt: 5000}
  const local = {...base, checkpoints: save.sanitizeCheckpoints({
    records: [{id: 'plaza', at: 1000}, {id: 'bridge', at: 2000}],
    activeId: 'bridge',
    removed: {plaza: 3000},
  })}
  const cloud = {...base, checkpoints: save.sanitizeCheckpoints({
    records: [{id: 'plaza', at: 1000}, {id: 'bridge', at: 2000}],
    activeId: 'plaza',
  })}
  const merged = save.mergeCloudAndLocalSave(local, cloud)
  assert.deepEqual(merged.checkpoints.records.map(r => r.id), ['bridge'])
  assert.equal(merged.checkpoints.activeId, 'bridge')
})
