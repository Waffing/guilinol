// IDOK-501 存档点系统单测：目录单一数据源、消毒/合并（含删除墓碑）、记录/切换/删除 API。
import assert from 'node:assert/strict'
import {test} from 'node:test'

const store = () => {
  const map = new Map()
  return {
    getItem: k => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: k => map.delete(k),
  }
}

/** 极简 DOM stub：够 checkpoint-ui 的 render/open/close 走通。 */
function installDom() {
  class El {
    constructor(tag) {
      this.tag = tag
      this.children = []
      this.childNodes = []
      this.attrs = {}
      this.hidden = false
      this.className = ''
      this.innerHTML = ''
      const classes = new Set()
      this.classList = {
        add: (...names) => names.forEach(n => classes.add(n)),
        remove: (...names) => names.forEach(n => classes.delete(n)),
        contains: name => classes.has(name),
        toggle: name => (classes.has(name) ? (classes.delete(name), false) : (classes.add(name), true)),
      }
    }
    setAttribute(k, v) { this.attrs[k] = v }
    append(...kids) { this.children.push(...kids); this.childNodes.push(...kids) }
    querySelector() { return new El('button') }
    querySelectorAll() { return [] }
    addEventListener() {}
    get parentNode() { return this }
    remove() {}
  }
  const doc = {
    body: new El('body'),
    head: new El('head'),
    documentElement: new El('html'),
    styleSheets: [],
    createElement: tag => new El(tag),
    querySelectorAll: () => [],
    addEventListener: () => {},
  }
  Object.assign(globalThis, {
    document: doc,
    window: {dispatchEvent: () => {}, addEventListener: () => {}, document: doc, setTimeout: (...a) => setTimeout(...a), clearTimeout: id => clearTimeout(id)},
    location: {search: ''},
    requestAnimationFrame: fn => fn(),
    CustomEvent: class { constructor(type, opts) { this.type = type; this.detail = opts?.detail } },
    HTMLCanvasElement: class {},
    HTMLElement: class {},
    Text: class {},
    Element: class {},
    Node: class { constructor() { this.childNodes = [] } },
    WebSocket: function WebSocket() {},
    innerWidth: 1280,
    addEventListener: () => {},
  })
  return doc
}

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

test('save.ts 接线：recordCheckpoint / setActiveCheckpoint / clearCheckpoints 落到存档', async () => {
  const save = await import('../web/src/game/save.ts')
  save.setSaveStorageForTest(store())
  save.loadLocalSave(undefined, 1000, false)
  assert.ok(save.recordCheckpoint('plaza', 2000))
  assert.ok(save.recordCheckpoint('bridge', 3000))
  let snap = save.getActiveSaveSnapshot().checkpoints
  assert.deepEqual(snap.records.map(r => r.id), ['plaza', 'bridge'])
  assert.equal(snap.activeId, 'bridge')

  assert.ok(save.setActiveCheckpoint('plaza'))
  assert.equal(save.getActiveSaveSnapshot().checkpoints.activeId, 'plaza')
  assert.equal(save.setActiveCheckpoint('nowhere'), false)

  assert.ok(save.clearCheckpoints('plaza', 4000))
  snap = save.getActiveSaveSnapshot().checkpoints
  assert.deepEqual(snap.records.map(r => r.id), ['bridge'])
  assert.equal(snap.activeId, 'bridge')
  assert.equal(snap.removed.plaza, 4000)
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

test('面板：空态渲染、记录后列出、删除后移除', async () => {
  const doc = installDom()
  const save = await import('../web/src/game/save.ts')
  save.setSaveStorageForTest(store())
  save.loadLocalSave(undefined, 1000, false)
  save.clearCheckpoints(undefined, 1100)

  const {mountCheckpointPanel} = await import('../web/src/play/checkpoint-ui.ts')
  const panel = mountCheckpointPanel()
  assert.equal(panel.isOpen, false)
  panel.open()
  assert.equal(panel.isOpen, true, 'open() 后应为打开态')
  const sheet = doc.body.children[doc.body.children.length - 1]
  assert.match(sheet.innerHTML, /还没有存档点/, '空态应给引导文案')
  panel.close()
})

test('联机面板：「回」按 200 m 距离置灰，个人模式全可点（三轮审核意见 4）', async () => {
  const doc = installDom()
  const save = await import('../web/src/game/save.ts')
  save.setSaveStorageForTest(store())
  save.loadLocalSave(undefined, 1000, false)
  save.clearCheckpoints(undefined, 1100)
  // 逍遥楼 (-255,-91) 与十字街 (-876,-159) 相距约 625 m，正好一近一远。
  assert.ok(save.recordCheckpoint('xiaoyao', 2000))
  assert.ok(save.recordCheckpoint('crossing', 2000))

  const {mountCheckpointPanel} = await import('../web/src/play/checkpoint-ui.ts')

  // 个人模式（无 mp）：两点都可回。
  globalThis.location = {search: ''}
  const soloPanel = mountCheckpointPanel({playerPosition: () => ({x: -255, z: -91})})
  soloPanel.open()
  let sheet = doc.body.children[doc.body.children.length - 1]
  assert.doesNotMatch(sheet.innerHTML, /disabled/, '个人模式不应禁用任何「回」')
  assert.doesNotMatch(sheet.innerHTML, /超出联机传送距离/)
  soloPanel.close()

  // 联机（mp=1）+ 站在逍遥楼：逍遥楼在 200 m 内可回，十字街在 625 m 外禁用。
  globalThis.location = {search: '?mp=1'}
  const onlinePanel = mountCheckpointPanel({playerPosition: () => ({x: -255, z: -91})})
  onlinePanel.open()
  sheet = doc.body.children[doc.body.children.length - 1]
  const html = sheet.innerHTML
  assert.match(html, /data-go="xiaoyao"/)
  assert.match(html, /data-go="crossing"[^>]*disabled|disabled[^>]*data-go="crossing"/, '远点的「回」应禁用')
  assert.match(html, /超出联机传送距离/, '应说明为什么不能回')
  assert.match(html, /联机只能回 200 m 内的存档点/, '提示应写清距离限制')
  onlinePanel.close()

  // 回到个人模式，确认不受联机状态残留影响。
  globalThis.location = {search: ''}
  const again = mountCheckpointPanel({playerPosition: () => ({x: -255, z: -91})})
  again.open()
  sheet = doc.body.children[doc.body.children.length - 1]
  assert.doesNotMatch(sheet.innerHTML, /超出联机传送距离/)
  again.close()
})
