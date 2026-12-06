import assert from 'node:assert/strict'
import {appendFile, readFile, writeFile} from 'node:fs/promises'
import {join, resolve} from 'node:path'
import {pathToFileURL} from 'node:url'

const hard = {calls:.05, triangles:.05, geometries:.05, textures:.05, heap:.10}
const time = ['fps', 'frameP95', 'longFramePct']
const median = values => [...values].sort((a,b) => a-b)[1]

export function report(base, head) {
  const rows = []
  for (const side of [base,head]) {
    assert.equal(side.length, 3)
    for (const sample of side) {
      assert.equal(sample.sha, side[0].sha)
      for (const field of ['viewport','renderer','seed','browser','durationMs']) assert.deepEqual(sample[field],base[0][field])
    }
  }
  for (const route of ['walk','drive','fly']) {
    for (const metric of [...Object.keys(hard), ...time]) {
      const series = [base,head].map(side => side.map(sample => {
        const data = sample.routes[route]
        const value = metric in hard && metric !== 'heap' ? data.counts[metric] : data[metric]
        assert(Number.isFinite(value) && value >= 0, route + '/' + metric)
        return value
      }))
      const [before,after] = series.map(median)
      const threshold = hard[metric]
      const spreadLimit = metric === 'heap' ? hard.heap / 2 : route === 'fly' ? 0 : .03
      const unstable = series.map(values => threshold !== undefined &&
        Math.max(...values) - Math.min(...values) > spreadLimit * Math.min(...values))
      const growthFailed = threshold !== undefined && after-before > before*threshold
      const reportOnly = metric === 'heap' && unstable.some(Boolean)
      // Walk/drive render counts jitter by a few meshes as traffic and streaming settle (IDOK-922):
      // a noisy spread is reported, but median growth still fails. Fly stays strict.
      const spreadBlocks = metric !== 'heap' && route === 'fly'
      const jitterOnly = !reportOnly && unstable.some(Boolean) && !spreadBlocks
      rows.push({route,metric,base:before,head:after,series,threshold,unstable,growthFailed,
        reportOnly, jitterOnly, fail: !reportOnly && (growthFailed || (spreadBlocks && unstable.some(Boolean)))})
    }
  }
  return rows
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const dir = process.argv[2]
  const read = async side => Promise.all([1,2,3].map(async i => JSON.parse(await readFile(join(dir,side+'-'+i+'.json'),'utf8'))))
  const [base,head] = await Promise.all([read('base'),read('head')])
  const rows = report(base,head)
  const lines = ['## 桂林路线性能', '', '| 路线 | 指标 | 基线中位数 | PR 中位数 | 变化 | 判定 | 稳定性（基线 / PR） |','|---|---|---:|---:|---:|---|---|']
  for (const r of rows) {
    const delta = r.base ? ((r.head/r.base-1)*100).toFixed(2)+'%' : r.head ? '从零增加' : '0%'
    lines.push('| '+[r.route,r.metric,r.base.toFixed(3),r.head.toFixed(3),delta,r.reportOnly ? '不稳定，仅报告' : r.threshold === undefined ? '仅报告' : r.growthFailed ? '增长超限' : r.fail ? '波动超限' : r.jitterOnly ? '波动，仅报告' : '通过',r.threshold === undefined ? '—' : r.unstable.map(v => v ? '超限' : '通过').join(' / ')].join(' | ')+' |')
  }
  for (const route of ['walk','drive','fly']) {
    for (const key of ['main','render','physics','player','traffic','npc','camera','stream','gameplay','ui','env']) {
      const series = [base,head].map(side => side.map(s => s.routes[route].systems?.[key]))
      if (!series.flat().every(Number.isFinite)) continue
      const [before,after] = series.map(median)
      const delta = before ? ((after/before-1)*100).toFixed(2)+'%' : after ? '从零增加' : '0%'
      lines.push('| '+[route,key+' (ms)',before.toFixed(3),after.toFixed(3),delta,'仅报告','—'].join(' | ')+' |')
    }
  }
  const markdown = lines.join('\n')+'\n'
  await writeFile(join(dir,'report.md'),markdown)
  await writeFile(join(dir,'result.json'),JSON.stringify({base:base[0].sha,head:head[0].sha,rows}))
  if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY,markdown)
  if (rows.some(r => r.fail)) {
    if (process.argv[3] === '--report-only') console.log('性能判定失败，当前阶段仅报告。')
    else process.exitCode = 1
  }
}
