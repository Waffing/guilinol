import assert from 'node:assert/strict'
import {test} from 'node:test'
import {report} from './ci-report.mjs'
test('200 extra draws fail while timing changes are report-only', () => {
  const route = {counts:{calls:100,triangles:500,geometries:40,textures:15},heap:10,fps:60,frameP95:18,longFramePct:0}
  const sample = {sha:'a', routes:{walk:route,drive:route,fly:route}}
  const base = [sample,sample,sample], head = base.map(s => structuredClone(s))
  head[0].routes.walk.frameP95 = 900
  for (const run of head) run.routes.walk.counts.calls += 200
  const rows = report(base,head)
  assert(rows.filter(r=>r.fail).every(r=>r.metric==='calls'))
  assert(rows.some(r=>r.fail))
  assert(!rows.find(r=>r.route==='walk' && r.metric==='frameP95').fail)
})

test('inclusive growth and spread boundaries; heap and timing have no stability limit', () => {
  const data = {counts:{calls:100,triangles:100,geometries:100,textures:100},heap:100,fps:60,frameP95:18,longFramePct:0}
  const base = [1,2,3].map(() => ({sha:'a',routes:Object.fromEntries(['fly','walk','drive'].map(r => [r,structuredClone(data)]))}))
  const head = base.map(s => structuredClone(s))
  for (const [i,s] of head.entries()) {
    s.routes.walk.counts.calls = [105,105,108][i]
    s.routes.drive.counts.calls = [100,100,104][i]
    s.routes.fly.counts.calls = [100,100,101][i]
    s.routes.walk.heap = [90,110,150][i]
  }
  const row = (r,m) => report(base,head).find(x => x.route === r && x.metric === m)
  assert(!row('walk','calls').fail)
  assert(row('drive','calls').unstable[1])
  assert(row('fly','calls').unstable[1])
  assert(!row('walk','heap').fail)
  head[1].routes.walk.heap = 111
  assert(row('walk','heap').growthFailed)
  base[0].routes.walk.counts.calls = 0
  assert(row('walk','calls').unstable[0])
  head[1].routes.drive.counts.calls = 103
  head[2].routes.drive.counts.calls = 103
  assert(!row('drive','calls').fail)
})
