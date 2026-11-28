import assert from 'node:assert/strict'
import { test } from 'node:test'
import R from '@dimforge/rapier3d-compat'
import {
  createSafeHeightfieldCollider,
  createSafeTrimeshCollider,
  isFiniteVec3,
  isPositiveFinite,
  safeWorldStep,
  sanitizeTrimesh,
} from '../web/src/walk/rapier-guard.ts'

test('sanitizeTrimesh filters NaN/Inf, out-of-bounds, and degenerate triangles and scrubs vertices', () => {
  const verts = new Float32Array([
    0, 0, 0,       // 0 valid
    1, 0, 0,       // 1 valid
    0, 0, 1,       // 2 valid
    Number.NaN, 0, 0, // 3 corrupt
    1, 0, 0,       // 4 duplicate of 1
  ])
  const idx = new Uint32Array([
    0, 1, 2, // valid
    0, 1, 3, // references NaN vertex
    0, 1, 9, // out of bounds
    0, 1, 4, // zero-length edge (1 == 4)
    1, 1, 2, // repeated index
  ])
  const clean = sanitizeTrimesh(verts, idx)
  assert.ok(clean)
  assert.equal(clean.droppedTris, 4)
  assert.deepEqual(Array.from(clean.indices), [0, 1, 2])
  assert.equal(Number.isFinite(clean.vertices[9]), true)

  assert.equal(sanitizeTrimesh(new Float32Array([0, 0, 0, 1, 0, 0]), [0, 1, 0]), null)
})

test('createSafeTrimeshCollider builds valid Rapier trimesh and falls back without FIX_INTERNAL_EDGES on OOM', async () => {
  await R.init()
  const world = new R.World({ x: 0, y: -9.81, z: 0 })
  const verts = new Float32Array([0, 0, 0, 10, 0, 0, 0, 0, 10])
  const idx = new Uint32Array([0, 1, 2])

  const realColl = createSafeTrimeshCollider(world, R, verts, idx, {
    flags: R.TriMeshFlags.FIX_INTERNAL_EDGES,
    translate: [5, 0, -5],
    label: 'valid-tile',
  })
  assert.ok(realColl)
  world.step()
  world.removeCollider(realColl, false)

  // Simulate WASM OOM when FIX_INTERNAL_EDGES is enabled, succeeding on retry without that flag.
  const seenFlags = []
  let fallbackCalls = 0
  let failureCalls = 0
  const mockWorld = {
    step() {},
    createCollider(desc) {
      seenFlags.push(desc._flags)
      if (desc._flags === R.TriMeshFlags.FIX_INTERNAL_EDGES) {
        throw new WebAssembly.RuntimeError('unreachable')
      }
      return { handle: 42 }
    },
  }
  const mockRapier = {
    TriMeshFlags: R.TriMeshFlags,
    ColliderDesc: {
      trimesh(_v, _i, flags) {
        return { _flags: flags, setTranslation() { return this } }
      },
    },
  }
  const recovered = createSafeTrimeshCollider(mockWorld, mockRapier, verts, idx, {
    flags: R.TriMeshFlags.FIX_INTERNAL_EDGES,
    label: 'oom-retry',
    onFallback() { fallbackCalls++ },
    onFailure() { failureCalls++ },
  })
  assert.equal(recovered?.handle, 42)
  assert.equal(fallbackCalls, 1)
  assert.equal(failureCalls, 0)
  assert.deepEqual(seenFlags, [R.TriMeshFlags.FIX_INTERNAL_EDGES, undefined])

  // Hard OOM on both attempts reports failure and returns null instead of throwing.
  const alwaysFailWorld = {
    step() {},
    createCollider() { throw new WebAssembly.RuntimeError('unreachable') },
  }
  let hardFailures = 0
  const skipped = createSafeTrimeshCollider(alwaysFailWorld, mockRapier, verts, idx, {
    flags: R.TriMeshFlags.FIX_INTERNAL_EDGES,
    label: 'hard-oom',
    onFailure() { hardFailures++ },
  })
  assert.equal(skipped, null)
  assert.equal(hardFailures, 1)
})

test('safeWorldStep resets non-finite body pose and catches WASM trap cleanly', () => {
  const resets = []
  let stepped = 0
  const fallback = { x: 10, y: 20, z: 30 }
  const body = {
    translation: () => ({ x: Number.NaN, y: 0, z: 0 }),
    setTranslation(p) { resets.push(p) },
    setNextKinematicTranslation() {},
  }
  const ok = safeWorldStep({ step() { stepped++ } }, body, fallback, 'test-step')
  assert.equal(ok, true)
  assert.equal(stepped, 1)
  assert.equal(resets.length, 1)
  assert.deepEqual(resets[0], { x: 10, y: 20, z: 30 })

  let caught = ''
  const failed = safeWorldStep(
    { step() { throw new WebAssembly.RuntimeError('unreachable') } },
    undefined,
    fallback,
    'trapped',
    ctx => { caught = ctx },
  )
  assert.equal(failed, false)
  assert.equal(caught, 'trapped')

  assert.equal(isPositiveFinite(1), true)
  assert.equal(isPositiveFinite(0), false)
  assert.equal(isPositiveFinite(Number.NaN), false)
  assert.equal(isFiniteVec3(1, 2, 3), true)
  assert.equal(isFiniteVec3(1, Number.POSITIVE_INFINITY, 3), false)
})

test('createSafeHeightfieldCollider scrubs NaN heights, falls back without FIX_INTERNAL_EDGES, and catches hard OOM', async () => {
  await R.init()
  const world = new R.World({ x: 0, y: -9.81, z: 0 })
  const heights = new Float32Array([0, Number.NaN, 1, 2, Number.POSITIVE_INFINITY, 3, 4, 5, 6])
  const realColl = createSafeHeightfieldCollider(world, R, 2, heights, { x: 256, y: 1, z: 256 }, {
    flags: R.HeightFieldFlags.FIX_INTERNAL_EDGES,
    translate: [128, 0, 128],
    label: 'valid-hf',
  })
  assert.ok(realColl)
  world.removeCollider(realColl, false)

  // Simulate OOM when FIX_INTERNAL_EDGES is enabled, succeeding on retry without that flag.
  let fallbacks = 0
  let failures = 0
  const mockWorld = {
    step() {},
    createCollider(desc) {
      if (desc._flags === R.HeightFieldFlags.FIX_INTERNAL_EDGES) {
        throw new WebAssembly.RuntimeError('unreachable')
      }
      return { handle: 99 }
    },
  }
  const mockRapier = {
    TriMeshFlags: R.TriMeshFlags,
    HeightFieldFlags: R.HeightFieldFlags,
    ColliderDesc: {
      trimesh() { return { setTranslation() { return this } } },
      heightfield(_r, _c, _h, _s, flags) { return { _flags: flags, setTranslation() { return this } } },
    },
  }
  const recovered = createSafeHeightfieldCollider(mockWorld, mockRapier, 2, heights, { x: 256, y: 1, z: 256 }, {
    flags: R.HeightFieldFlags.FIX_INTERNAL_EDGES,
    label: 'hf-fallback',
    onFallback() { fallbacks++ },
    onFailure() { failures++ },
  })
  assert.equal(recovered?.handle, 99)
  assert.equal(fallbacks, 1)
  assert.equal(failures, 0)

  // Hard OOM returns null and reports failure without throwing.
  const alwaysFail = { step() {}, createCollider() { throw new WebAssembly.RuntimeError('unreachable') } }
  const skipped = createSafeHeightfieldCollider(alwaysFail, mockRapier, 2, heights, { x: 256, y: 1, z: 256 }, {
    flags: R.HeightFieldFlags.FIX_INTERNAL_EDGES,
    label: 'hf-oom',
    onFailure() { failures++ },
  })
  assert.equal(skipped, null)
  assert.equal(failures, 1)
})
