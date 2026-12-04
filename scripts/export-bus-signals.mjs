// IDOK-853：从完整世界导出公交线路经过的路口配时 → lib/bus-signals.json（联机服务端没有世界数据）。
//   node scripts/export-bus-signals.mjs <world>     加线、改线或世界重烘焙后重跑
import fs from 'node:fs'
import path from 'node:path'
import {gunzipSync} from 'node:zlib'

const roads = path.join(process.argv[2] ?? 'public/world', 'roads')
const {routes} = JSON.parse(fs.readFileSync('web/src/bus/routes-data.json', 'utf8'))
const need = new Set(routes.flatMap(route => route.signals.map(signal => signal.node)))
const found = new Map()
for (const file of fs.readdirSync(roads).filter(name => name.endsWith('.json.gz'))) {
  const graph = JSON.parse(gunzipSync(fs.readFileSync(path.join(roads, file))))
  for (const spec of graph.signals ?? []) if (need.has(spec.node)) found.set(spec.node, spec)
}
const missing = [...need].filter(node => !found.has(node))
if (missing.length) throw Error(`这些路口在世界里没有配时（是不是用了只有市中心的开发世界？）：${missing.join(', ')}`)
fs.writeFileSync('lib/bus-signals.json', JSON.stringify([...found.values()].sort((a, b) => a.node - b.node)))
console.log(`${found.size} 个路口 → lib/bus-signals.json`)
