import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {report} from './ci-report.mjs'

const files = process.argv.slice(2)
assert.equal(files.length, 3, 'Pass three JSON reports for the same build')
const samples = await Promise.all(files.map(async file => JSON.parse(await readFile(file,'utf8'))))
for (const row of report(samples,samples)) {
  if (row.threshold === undefined || row.metric === 'heap') continue
  console.log(row.route, row.metric, row.series[0].join(' / '), row.fail ? '波动超限' : '通过')
  if (row.fail) process.exitCode = 1
}
