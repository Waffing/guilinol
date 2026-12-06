import test from 'node:test'
import assert from 'node:assert/strict'
import {
  TREE_SPECIES_COUNT,
  buildTreeProxyMeshes,
  builders,
  disposeForkedGeometry,
  forkInstancedGeometry,
  packTreeVariantAttr,
  treeNearAsset,
  treeVariantCount,
} from './trees.ts'
import {
  inMetasequoiaWaterfrontZone,
  inOsmanthusParkZone,
  inWaterfrontBanyanZone,
  resolveEcologicalKind,
  resolveTreeVariantIndex,
} from './tree-distribution.ts'

test('all 12 tree species emit valid finite near/mid/far geometries with UVs and tiles', () => {
  assert.equal(TREE_SPECIES_COUNT, 12)
  assert.equal(builders.length, 12)
  for (let id = 0; id < TREE_SPECIES_COUNT; id++) {
    const built = builders[id]()
    for (const lod of ['near', 'mid', 'far']) {
      const geo = built[lod]
      const pos = geo.getAttribute('position')
      const nrm = geo.getAttribute('normal')
      const col = geo.getAttribute('color')
      const uv = geo.getAttribute('aTreeUv')
      const tile = geo.getAttribute('aTile')
      const meta = geo.getAttribute('aTreeMeta')
      assert.ok(pos && pos.count > 0, `species ${id} ${lod} must have vertices`)
      assert.equal(nrm.count, pos.count)
      assert.equal(col.count, pos.count)
      assert.equal(uv.count, pos.count)
      assert.equal(tile.count, pos.count)
      assert.equal(meta.count, pos.count)
      for (let i = 0; i < pos.array.length; i++) {
        assert.ok(Number.isFinite(pos.array[i]), `species ${id} ${lod} non-finite position`)
      }
      geo.dispose()
    }
    const near = treeNearAsset(id)
    assert.ok(near.geometry.getAttribute('position').count > 0)
    near.geometry.dispose()
  }
})

test('4 iconic species pack 4 distinct morphological variant attributes safely', () => {
  for (const id of [1, 2, 4, 11]) {
    const out = new Float32Array(16)
    const seenIdx = new Set()
    for (let v = 0; v < 4; v++) {
      packTreeVariantAttr(id, v, out, v * 4)
      seenIdx.add(out[v * 4])
      assert.ok(Number.isFinite(out[v * 4 + 1]))
      assert.ok(Number.isFinite(out[v * 4 + 2]))
      assert.ok(out[v * 4 + 3] >= 0 && out[v * 4 + 3] <= 1)
    }
    assert.equal(seenIdx.size, 4, `species ${id} must produce 4 distinct variant indices`)
  }
})

test('ecological habitat distribution maps karst slopes, waterfronts, parks, and courtyards', () => {
  // Collider-exempt shrub (5), palm (3), ginkgo (9), willow (10) stay preserved everywhere
  for (const keep of [3, 5, 9, 10]) {
    assert.equal(resolveEcologicalKind(500, 155, 650, keep, 1.0, 11, 1, 12), keep)
    assert.equal(resolveEcologicalKind(-900, 153, 350, keep, 1.0, 11, 0, 12), keep)
  }

  // Mountain slopes produce substantial coherent Chinese fir (4) stands
  let slopeConifers = 0
  for (let i = 0; i < 200; i++) {
    const x = 450 + (i % 20) * 18
    const z = 550 + Math.floor(i / 20) * 18
    if (resolveEcologicalKind(x, 165, z, 0, 1.0, i, 1, 12) === 4) slopeConifers++
  }
  assert.ok(slopeConifers >= 90, `expected strong hillside fir stands, got ${slopeConifers}/200`)

  // Ronghu & Li River waterfront zones reinforce Banyan (1)
  assert.equal(inWaterfrontBanyanZone(-850, 390), true)
  assert.equal(inWaterfrontBanyanZone(-160, 0), true)
  let riverBanyans = 0
  for (let i = 0; i < 200; i++) {
    const x = -1100 + (i % 10) * 45
    const z = 180 + Math.floor(i / 10) * 20
    if (resolveEcologicalKind(x, 153, z, 0, 1.0, i, 0, 12) === 1) riverBanyans++
  }
  assert.ok(riverBanyans >= 40, `expected cohesive waterfront banyans, got ${riverBanyans}/200`)

  // Seven Star Park reinforces Osmanthus (2)
  assert.equal(inOsmanthusParkZone(740, 300), true)
  let parkOsm = 0
  for (let i = 0; i < 200; i++) {
    const x = 350 + (i % 10) * 80
    const z = 200 + Math.floor(i / 10) * 35
    if (resolveEcologicalKind(x, 155, z, 0, 1.0, i, 0, 12) === 2) parkOsm++
  }
  assert.ok(parkOsm >= 40, `expected cohesive park osmanthus, got ${parkOsm}/200`)

  // Courtyards / local blocks produce coherent Pagoda (11) clusters (not in protected Xinyi/Yiwu corridor)
  assert.equal(resolveEcologicalKind(-1050, 157, -450, 7, 1.0, 5, 0, 12), 7)
  let courtyardPagodas = 0
  for (let i = 0; i < 200; i++) {
    const x = -800 + (i % 10) * 60
    const z = -950 + Math.floor(i / 10) * 60
    if (resolveEcologicalKind(x, 156, z, 7, 1.0, i, 0, 12) === 11) courtyardPagodas++
  }
  assert.ok(courtyardPagodas >= 60, `expected block-coherent pagoda groves, got ${courtyardPagodas}/200`)
})

test('habitat variant gating keeps karst slopes strictly evergreen Chinese fir and restricts bronze Metasequoia to Shanhu/Guihu waterfronts', () => {
  const nVars = treeVariantCount(4)
  assert.equal(nVars, 4)

  // Karst mountain slope (slopeTree=1): ZERO bronze Metasequoia (v2 / bloom > 0.5), all 3 evergreen variants [0,1,3] present
  const slopeSeen = new Set()
  const out = new Float32Array(4)
  for (let seed = 0; seed < 256; seed++) {
    const vIdx = resolveTreeVariantIndex(4, seed, 1268, 572, 1, nVars)
    assert.notEqual(vIdx, 2, `karst slope conifer seed=${seed} must never resolve to autumn bronze Metasequoia v2`)
    slopeSeen.add(vIdx)
    packTreeVariantAttr(4, seed, out, 0, vIdx)
    const bloomAmt = 1.0 - out[2]
    assert.ok(bloomAmt <= 0.01, `karst slope conifer must have bloom <= 0.01, got ${bloomAmt}`)
  }
  assert.deepEqual([...slopeSeen].sort(), [0, 1, 3])

  // Even upland flat areas outside Shanhu/Guihu/Mulonghu stay evergreen Chinese fir
  for (let seed = 0; seed < 64; seed++) {
    assert.notEqual(resolveTreeVariantIndex(4, seed, 500, 600, 0, nVars), 2)
  }

  // Shanhu (杉湖 -1020, 450) & Guihu (桂湖 -1520, -280) lakeshores express autumn copper-bronze Metasequoia (v2, bloom=1.0)
  assert.equal(inMetasequoiaWaterfrontZone(-1020, 450), true)
  assert.equal(inMetasequoiaWaterfrontZone(-1520, -280), true)
  assert.equal(inMetasequoiaWaterfrontZone(1268, 572), false)
  let shanhuBronze = 0, shanhuGreen = 0
  for (let seed = 0; seed < 64; seed++) {
    const vIdx = resolveTreeVariantIndex(4, seed, -1020, 450, 0, nVars)
    packTreeVariantAttr(4, seed, out, 0, vIdx)
    const bloomAmt = 1.0 - out[2]
    if (vIdx === 2 && bloomAmt > 0.5) shanhuBronze++
    else shanhuGreen++
  }
  assert.ok(shanhuBronze >= 20 && shanhuGreen >= 20, `expected balanced bronze/green Shanhu Metasequoia, got ${shanhuBronze}/${shanhuGreen}`)
})

test('forkInstancedGeometry isolates per-batch aTreeVar without mutating or disposing shared mid templates', () => {
  const mids = buildTreeProxyMeshes()
  assert.equal(mids.length, 4)
  for (const tpl of mids) {
    assert.equal(tpl.getAttribute('aTreeVar'), undefined, 'mid proxy template must not carry mutable aTreeVar')
    const forkA = forkInstancedGeometry(tpl, 32)
    const forkB = forkInstancedGeometry(tpl, 64)
    assert.equal(tpl.getAttribute('aTreeVar'), undefined, 'forking must not mutate template attributes')
    assert.equal(forkA.getAttribute('position'), tpl.getAttribute('position'), 'static position buffer stays shared')
    assert.notEqual(forkA.getAttribute('aTreeVar'), forkB.getAttribute('aTreeVar'), 'batches own isolated aTreeVar buffers')
    assert.equal(forkA.getAttribute('aTreeVar').count, 32)
    assert.equal(forkB.getAttribute('aTreeVar').count, 64)
    disposeForkedGeometry(forkA)
    assert.ok(tpl.getAttribute('position').count > 0, 'disposing forkA must preserve shared template static buffers')
    assert.ok(forkB.getAttribute('position').count > 0, 'disposing forkA must preserve sibling forkB buffers')
    disposeForkedGeometry(forkB)
    tpl.dispose()
  }
})
