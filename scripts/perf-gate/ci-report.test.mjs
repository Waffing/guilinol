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

test('inclusive rendering growth and spread boundaries', () => {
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
  assert(row('walk','heap').reportOnly)
  assert(!row('walk','heap').fail)
  base[0].routes.walk.counts.calls = 0
  assert(row('walk','calls').unstable[0])
  head[1].routes.drive.counts.calls = 103
  head[2].routes.drive.counts.calls = 103
  assert(!row('drive','calls').fail)
})


test('only stable heap regressions block, independent of render failures', () => {
  function samples(heaps, calls = 100) {
    return heaps.map(heap => {
      const route = {counts:{calls,triangles:100,geometries:100,textures:100},heap,fps:60,frameP95:18,longFramePct:0}
      return {sha:'a', routes:{walk:route,drive:route,fly:route}}
    })
  }
  const heap = (base, head) => report(samples(base),samples(head)).find(r => r.route === 'drive' && r.metric === 'heap')
  const css = heap([68.26,68.63,73.54],[82.29,68.23,79.82])
  assert.deepEqual(css.unstable,[true,true])
  assert(css.growthFailed && css.reportOnly && !css.fail)
  for (const noisy of [heap([100,100,106],[120,120,120]),heap([100,100,100],[120,120,127])]) {
    assert(noisy.reportOnly && !noisy.fail)
  }
  assert(heap([100,100,105],[120,120,126]).fail)
  assert(!heap([100,100,100],[110,110,110]).fail)
  const rows = report(samples([100,100,100]),samples([120,120,140],300))
  assert(rows.some(r => r.metric === 'calls' && r.fail))
})

test('walk/drive render-count jitter is report-only but median growth still fails', () => {
  function samples(geoms, calls = [100,100,100]) {
    return geoms.map((g, i) => {
      const route = {counts:{calls:calls[i],triangles:100,geometries:g,textures:100},heap:100,fps:60,frameP95:18,longFramePct:0}
      return {sha:'a', routes:{walk:route,drive:route,fly:structuredClone(route)}}
    })
  }
  const geo = (b, h, r = 'drive') => report(samples(b), samples(h)).find(x => x.route === r && x.metric === 'geometries')
  const jitter = geo([127,129,130],[129,126,130])
  assert(jitter.unstable[1] && jitter.jitterOnly && !jitter.fail)
  assert(geo([127,129,130],[129,126,130],'fly').fail)
  assert(geo([100,100,100],[110,104,112]).fail)
  assert(report(samples([100,100,100]), samples([100,100,100],[300,301,320])).some(r => r.metric === 'calls' && r.fail))
})
