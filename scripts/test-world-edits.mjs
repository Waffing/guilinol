// 世界编辑器纯逻辑（IDOK-932）：草稿 → pipeline/fixes/*.json、分块编号、预览链接、导出前检查。
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {mkdtempSync, writeFileSync, readFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import test from 'node:test'
import {fileText, marksFile, marksFromFile, movesFile, movesFromFile, nextMarkId, previewUrl, problems, tileKey} from '../web/src/admin/world-edits.ts'
import {applyWorldDraft} from '../web/src/world-draft.ts'
import {validView} from '../lib/feedback-contract.ts'

const chunks = [{x: -2304, z: -2560, file: '96_29.glc'}]
const move = {landmark: 'guilin_station', name: '桂林站', x: -2180, z: 1790, rotation: 12, dy: -0.4, issue: 'IDOK-932', note: '偏西'}
const mark = {id: 'photo-1', kind: 'photo', name: '象山', x: 120, z: 860, yaw: 370, issue: 'IDOK-932', note: '拍照'}

test('tile key follows the chunk file names', () => {
  assert.equal(tileKey(chunks, -2304, -2560), '96_29')
  assert.equal(tileKey(chunks, -2304 + 255.9, -2560 + 256), '96_30')
  assert.equal(tileKey(chunks, -2305, -2560), '95_29')
  assert.equal(tileKey([], 0, 0), null)
})

test('fix files round-trip and pass pipeline/fixes.py check', () => {
  const moves = movesFile([move], chunks), marks = marksFile([mark], chunks)
  assert.equal(moves.places[0].id, 'guilin-station')
  assert.deepEqual(moves.places[0].params, {landmark: 'guilin_station', rotation: 12, dy: -0.4})
  assert.deepEqual(marks.places[0].params, {kind: 'photo', name: '象山', yaw: 10})
  const back = movesFromFile(moves)[0]
  assert.ok(Math.abs(back.x - move.x) < .02 && Math.abs(back.z - move.z) < .02)
  assert.equal(back.baseDy, -0.4)
  assert.equal(marksFromFile(marks)[0].kind, 'photo')
  // 同样的 JSON 交给 Python 校验器和两个步骤的 check
  const dir = mkdtempSync(join(tmpdir(), 'world-edits-'))
  writeFileSync(join(dir, 'landmark-moves.json'), fileText(moves))
  writeFileSync(join(dir, 'map-marks.json'), fileText(marks))
  const code = `import json,sys,fixes,landmark_moves,map_marks
for name,mod in (('landmark-moves',landmark_moves),('map-marks',map_marks)):
    fix=fixes.validate(json.load(open(sys.argv[1]+'/'+name+'.json')),name); mod.check(fix)
print('ok')`
  const out = execFileSync('uv', ['run', '--locked', 'python', '-c', code, dir], {cwd: 'pipeline', encoding: 'utf8'})
  assert.match(out, /ok/)
})

test('problems block export until issue and notes are filled', () => {
  const draft = {v: 1, issue: '', moves: [{...move, issue: '', note: ''}], marks: [{...mark, id: 'Bad Id'}, {...mark, id: 'Bad Id'}], savedAt: 0}
  const found = problems(draft, new Map([['guilin_station', {x: -2100, z: 1790}]]))
  assert.ok(found.some((text) => text.includes('issue 编号')))
  assert.ok(found.some((text) => text.includes('说明')))
  assert.ok(found.some((text) => text.includes('超过 50 m')))
  assert.ok(found.some((text) => text.includes('重复')))
  assert.deepEqual(problems({v: 1, issue: 'IDOK-1', moves: [move], marks: [mark], savedAt: 0}, new Map([['guilin_station', {x: -2170, z: 1790}]])), [])
})

test('next mark id skips taken numbers', () => {
  assert.equal(nextMarkId([{id: 'dock-1'}, {id: 'dock-2'}], 'dock'), 'dock-3')
  assert.equal(nextMarkId([], 'mission'), 'mission-1')
})

test('preview url carries a valid fly view', () => {
  const url = new URL(previewUrl({x: 120, z: 860, y: 150}, 'https://example.test'))
  assert.ok(url.searchParams.has('worldDraft'))
  const view = JSON.parse(atob(url.searchParams.get('view').replace(/-/g, '+').replace(/_/g, '/')))
  assert.equal(view.mode, 'fly')
  assert.ok(validView(view, 'saved'))
})

test('draft overlay moves landmarks and does not double a baked height', () => {
  const manifest = {bakedFixes: ['landmark-moves'], landmarks: [{id: 'guilin_station', position: [0, 150, 0], rotation: 0, solid: []}]}
  applyWorldDraft(manifest, {v: 1, issue: '', moves: [{...move, dy: -0.4, baseDy: -0.4}], marks: [mark], savedAt: 0})
  assert.deepEqual(manifest.landmarks[0].position, [-2180, 150, 1790])
  assert.equal(manifest.landmarks[0].rotation, 12)
  assert.equal(manifest.marks[0].id, 'photo-1')
})
