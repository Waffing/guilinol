import assert from 'node:assert/strict'
import {pathToFileURL} from 'node:url'
import {readFile} from 'node:fs/promises'

export const limits = {fps: -.1, frameP95: .1, longFramePct: .1, calls: .05, triangles: .05, heap: .1}
export function compare(base, head, budgets = {}) {
  for (const key of ['viewport', 'seed', 'renderer', 'browser', 'durationMs']) {
    assert.deepEqual(base[key], head[key], 'Different measurement conditions: ' + key)
  }
  const rows = []
  for (const route of ['walk', 'drive', 'fly']) {
    for (const [metric, threshold] of Object.entries(limits)) {
      const before = base.routes[route][metric], after = head.routes[route][metric]
      assert([before, after].every(v => Number.isFinite(v) && v >= 0), 'Missing metric ' + metric)
      const delta = after - before
      const fraction = before ? delta / before : delta ? Infinity : 0
      const cap = budgets[route]?.[metric]
      const relative = threshold < 0 ? fraction >= threshold : fraction <= threshold
      const absolute = cap === undefined || (metric === 'fps' ? after >= cap : after <= cap)
      rows.push({route, metric, before, after, fraction, pass: relative && absolute})
    }
  }
  return rows
}

export function markdown(base, head, rows) {
  const fmt = n => n.toFixed(2)
  // Treat optional browser diagnostics as data when embedding them in a PR comment.
  const systemTimes = value => JSON.stringify(value ?? null).replace(/[`@<>]/g,
    ch => '\\u' + ch.charCodeAt(0).toString(16).padStart(4, '0')).slice(0, 4000)
  const units = {longFramePct: '长帧占比 (%)', frameP95: 'frameP95 (ms)', heap: 'heap (MiB)'}
  const failed = rows.filter(row => !row.pass).length
  const lines = ['## 桂林路线性能对比', '', failed ? '**超限 ' + failed + ' 项**' : '**全部通过**', '', 'main `' + base.sha + '` → PR `' + head.sha + '`',
    '', base.renderer + ' · Chrome ' + base.browser + ' · ' + base.viewport.width + '×' + base.viewport.height,
    '', '| 路线 | 指标 | main | PR | 变化 | 判定 |', '|---|---|---:|---:|---:|---|']
  for (const row of rows) {
    const change = Number.isFinite(row.fraction) ? fmt(100 * row.fraction) + '%' : '从 0 上升'
    lines.push('| ' + [row.route, units[row.metric] ?? row.metric, fmt(row.before), fmt(row.after), change, row.pass ? '通过' : '**超限**'].join(' | ') + ' |')
  }
  for (const route of ['walk','drive','fly']) {
    const a = base.routes[route].systems, b = head.routes[route].systems
    if (a || b) lines.push('', route + ' 分系统耗时（main / PR）', '```json', systemTimes(a), systemTimes(b), '```')
  }
  return lines.join('\n')
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const files = process.argv.slice(2)
  const [base, head, budgets] = await Promise.all(files.map(async path => JSON.parse(await readFile(path, 'utf8'))))
  const rows = compare(base, head, budgets)
  console.log(markdown(base, head, rows))
  if (rows.some(row => !row.pass)) process.exitCode = 1
}
