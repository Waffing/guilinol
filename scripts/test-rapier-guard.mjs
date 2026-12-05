import assert from 'node:assert/strict'
import { test } from 'node:test'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import R from '@dimforge/rapier3d-compat'
import {collisionProfile,readCollisionProfile,updateCollisionBudget} from '../web/src/walk/collision-memory.ts'

test('face budget restores below 70%, and does not cap normal x64',()=>{
  const {faceBudget}=collisionProfile('WOW64')
  let tight=false
  for(const [faces,expected] of [[89999,false],[90000,true],[63000,true],[62999,false],[89999,false]]){
    tight=updateCollisionBudget(tight,faces,faceBudget)
    assert.equal(tight,expected)
  }
  assert.equal(updateCollisionBudget(false,333677,collisionProfile('Win64').faceBudget),false)
})
import {
  createOomBurstTracker,
  createRapierReportBudget,
  createSafeHeightfieldCollider,
  createSafeTrimeshCollider,
  getRapierWasmBytes,
  initRapierWithMemoryProbe,
  isFiniteVec3,
  isPositiveFinite,
  isRapierOomError,
  isRapierTrapError,
  isRapierWorldLockedError,
  safeWorldStep,
  sanitizeTrimesh,
  tryRapierLockAutoReload,
} from '../web/src/walk/rapier-guard.ts'

test('compact memory policy uses runtime architecture and embedded browser signals',async()=>{
  assert.equal(collisionProfile('WOW64').arch,'wow64')
  assert.equal(collisionProfile('',{architecture:'arm',bitness:'32'}).arch,'arm32')
  assert.equal(collisionProfile('Win64').compact,false)
  for(const ua of ['MicroMessenger','MQQBrowser','QQ/8'])assert.equal(collisionProfile(ua).compact,true)
  assert.equal((await readCollisionProfile({userAgent:'WOW64',userAgentData:{async getHighEntropyValues(){throw Error('denied')}}})).compact,true)
})

test('stopOnTrap reports once without retrying the allocation',()=>{
  let calls=0,failures=0
  const world={createCollider(){calls++;throw new WebAssembly.RuntimeError('unreachable')}}
  assert.equal(createSafeTrimeshCollider(world,{ColliderDesc:{trimesh(){return {}}},TriMeshFlags:{FIX_INTERNAL_EDGES:1}},new Float32Array([0,0,0,1,0,0,0,0,1]),[0,1,2],{label:'fixture',flags:1,stopOnTrap:true,onFailure(){failures++}}),null)
  assert.deepEqual([calls,failures],[1,1])
})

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

test('area preflight drops collinear and sub-micron faces but retains a vertical face', () => {
  const vertices = new Float32Array([0,0,0, 0,1,0, 0,2,0, 0,0,1, 0,0,1e-13])
  const clean = sanitizeTrimesh(vertices, [0,1,2, 0,1,4, 0,1,3])
  assert.equal(clean.droppedTris, 2)
  assert.deepEqual([...clean.indices], [0,1,3])
  const reports = []
  assert.equal(createSafeTrimeshCollider({}, {}, vertices, [0,1,2], {
    label: 'empty', onFiltered: (...counts) => reports.push(counts),
  }), null)
  assert.deepEqual(reports, [[1,0]])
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
  let fallbackSuccessCalls = 0
  const recovered = createSafeTrimeshCollider(mockWorld, mockRapier, verts, idx, {
    flags: R.TriMeshFlags.FIX_INTERNAL_EDGES,
    label: 'oom-retry',
    onFallback() { fallbackCalls++ },
    onFallbackSuccess() { fallbackSuccessCalls++ },
    onFailure() { failureCalls++ },
  })
  assert.equal(recovered?.handle, 42)
  assert.equal(fallbackCalls, 1)
  assert.equal(fallbackSuccessCalls, 1)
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

test('initRapierWithMemoryProbe captures WebAssembly.Memory without patching rapier source and restores globals', async () => {
  const origInst = WebAssembly.instantiate
  const origStream = WebAssembly.instantiateStreaming
  await initRapierWithMemoryProbe(() => R.init())
  assert.equal(WebAssembly.instantiate, origInst)
  assert.equal(WebAssembly.instantiateStreaming, origStream)
  // Note: R.init() may have already run in an earlier test in this process; test fresh instantiate capture explicitly too.
  let freshBytes = getRapierWasmBytes()
  if (freshBytes === null) {
    // Verify probe wrapper against a minimal valid WASM module exporting 1 page (64 KiB) of memory.
    const minimalWasm = new Uint8Array([
      0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
      0x05, 0x03, 0x01, 0x00, 0x01,
      0x07, 0x0a, 0x01, 0x06, 0x6d, 0x65, 0x6d, 0x6f, 0x72, 0x79, 0x02, 0x00,
    ])
    await initRapierWithMemoryProbe(async () => {
      await WebAssembly.instantiate(minimalWasm)
    })
    freshBytes = getRapierWasmBytes()
  }
  assert.ok(typeof freshBytes === 'number' && freshBytes >= 65_536, `expected wasmBytes >= 64KiB, got ${freshBytes}`)
  assert.equal(WebAssembly.instantiate, origInst)
})

test('safeWorldStep updates cached pose ONLY after world.step() succeeds and surfaces recursive-use lock errors', () => {
  const cached = { x: 10, y: 150, z: -20 }
  let pose = { x: 11, y: 150, z: -21 }

  // If world.step() throws, cached pose must remain at the previously verified safe pose (10, 150, -20).
  const body = {
    translation: () => pose,
    setTranslation() {},
    setNextKinematicTranslation() {},
  }
  let caughtErr = null
  const failed = safeWorldStep(
    { step() { throw new WebAssembly.RuntimeError('unreachable') } },
    body,
    cached,
    'step-fail',
    (_ctx, err) => { caughtErr = err },
  )
  assert.equal(failed, false)
  assert.ok(caughtErr instanceof WebAssembly.RuntimeError)
  assert.deepEqual(cached, { x: 10, y: 150, z: -20 })

  // When world.step() succeeds, cached pose refreshes from post-step body.translation().
  pose = { x: 12.5, y: 150.2, z: -22.5 }
  const ok = safeWorldStep({ step() {} }, body, cached, 'step-ok')
  assert.equal(ok, true)
  assert.deepEqual(cached, { x: 12.5, y: 150.2, z: -22.5 })

  // If body.translation() throws recursive-use lock error, safeWorldStep surfaces it instead of swallowing.
  let lockErr = null
  const lockBody = {
    translation() { throw new Error('recursive use of an object detected which would lead to unsafe aliasing in rust') },
    setTranslation() {},
    setNextKinematicTranslation() {},
  }
  const locked = safeWorldStep({ step() {} }, lockBody, cached, 'lock-check', (_ctx, err) => { lockErr = err })
  assert.equal(locked, false)
  assert.equal(isRapierWorldLockedError(lockErr), true)
  assert.equal(isRapierWorldLockedError(new WebAssembly.RuntimeError('unreachable')), false)
  assert.equal(isRapierOomError(new WebAssembly.RuntimeError('unreachable')), true)
})

test('OOM burst tracker triggers manual pill only at 3 distinct labels in 30s; lock reload debounces 1x/10min; report budget caps at 5', () => {
  let now = 50_000
  const burst = createOomBurstTracker(30_000, 3, () => now)
  // Same label repeated does not reach threshold 3.
  assert.equal(burst.record('road:a.glc'), false)
  assert.equal(burst.record('road:a.glc'), false)
  assert.equal(burst.record('houses:b.glc'), false)
  assert.equal(burst.distinctCount, 2)
  // 3rd distinct label within 30s triggers once.
  assert.equal(burst.record('road:c.glc'), true)
  assert.equal(burst.notified, true)
  // Subsequent OOMs do not re-trigger.
  assert.equal(burst.record('road:d.glc'), false)

  // Shared 10-minute reload debounce allows exactly 1 auto-reload, then stays manual.
  const store = new Map()
  const storage = { getItem: k => store.get(k) ?? null, setItem: (k, v) => { store.set(k, String(v)) } }
  assert.equal(tryRapierLockAutoReload(storage, now), true)
  assert.equal(tryRapierLockAutoReload(storage, now + 60_000), false)
  assert.equal(tryRapierLockAutoReload(storage, now + 10 * 60_000 + 1), true)

  // Report budget caps Sentry reports at 5 per session.
  const budget = createRapierReportBudget(5)
  for (let i = 0; i < 5; i++) assert.equal(budget.take(), true)
  assert.equal(budget.take(), false)
  assert.equal(budget.used, 5)
})

test('real Rapier 0.21 OOM in isolated process: filling linear memory triggers unreachable yet same World still steps; lock triggers 1x reload without writing bad pose', () => {
  const guardPath = fileURLToPath(new URL('../web/src/walk/rapier-guard.ts', import.meta.url))
  const script = `
    import assert from 'node:assert/strict'
    import R from '@dimforge/rapier3d-compat'
    import {
      _getCapturedRapierMemory,
      createSafeTrimeshCollider,
      getRapierWasmBytes,
      initRapierWithMemoryProbe,
      isRapierOomError,
      isRapierWorldLockedError,
      safeWorldStep,
      tryRapierLockAutoReload,
    } from ${JSON.stringify(guardPath)}

    await initRapierWithMemoryProbe(() => R.init())
    const initialBytes = getRapierWasmBytes()
    assert.ok(typeof initialBytes === 'number' && initialBytes > 0, 'wasmBytes must be captured during R.init()')
    const mem = _getCapturedRapierMemory()
    assert.ok(mem instanceof WebAssembly.Memory)

    const world = new R.World({ x: 0, y: -9.81, z: 0 })
    const body = world.createRigidBody(R.RigidBodyDesc.kinematicPositionBased().setTranslation(7, 152, -9))
    const cachedPose = { x: 7, y: 152, z: -9 }

    // Fill Rapier's 4 GiB linear address space using virtual pages so trimesh construction hits genuine WASM OOM.
    for (const step of [4096, 512, 64, 8, 1]) {
      while (true) { try { mem.grow(step) } catch { break } }
    }
    assert.ok(getRapierWasmBytes() >= 4_000_000_000)

    const verts = new Float32Array(300_000)
    for (let i = 0; i < 100_000; i++) { verts[i * 3] = i % 500; verts[i * 3 + 1] = 0; verts[i * 3 + 2] = Math.floor(i / 500) }
    const idx = new Uint32Array(300_000)
    for (let i = 0; i < 100_000; i++) { idx[i * 3] = 0; idx[i * 3 + 1] = (i % 99_998) + 1; idx[i * 3 + 2] = (i % 99_998) + 2 }

    let capturedOom = null
    const dropped = createSafeTrimeshCollider(world, R, verts, idx, {
      flags: R.TriMeshFlags.FIX_INTERNAL_EDGES,
      label: 'oom-road:test.glc',
      onFailure(_diag, err) { capturedOom = err },
    })
    assert.equal(dropped, null)
    assert.equal(isRapierOomError(capturedOom), true)
    assert.equal(isRapierWorldLockedError(capturedOom), false)

    // Same World MUST remain usable and step cleanly after construction OOM!
    const stepped = safeWorldStep(world, body, cachedPose, 'post-oom-step')
    assert.equal(stepped, true)
    assert.deepEqual(cachedPose, { x: 7, y: 152, z: -9 })

    // Simulate permanent World lock (recursive use...) -> fires reload exactly once, blocks writes.
    const store = new Map()
    const storage = { getItem: k => store.get(k) ?? null, setItem: (k, v) => { store.set(k, String(v)) } }
    let reloads = 0, pillShown = 0, persistedBadPose = 0, locked = false
    const onLocked = () => {
      if (locked) return
      locked = true
      if (tryRapierLockAutoReload(storage, 1_000_000)) reloads++
      else pillShown++
    }
    const lockedBody = {
      translation() { throw new Error('recursive use of an object detected which would lead to unsafe aliasing in rust') },
      setTranslation() {},
      setNextKinematicTranslation() {},
    }
    for (let tick = 0; tick < 5; tick++) {
      if (!locked) {
        safeWorldStep(world, lockedBody, cachedPose, 'tick', (_ctx, err) => {
          if (isRapierWorldLockedError(err)) onLocked()
        })
      }
      if (!locked) persistedBadPose++
    }
    assert.equal(locked, true)
    assert.equal(reloads, 1)
    assert.equal(pillShown, 0)
    assert.equal(persistedBadPose, 0)
    // Repeat lock within 10 min window stays on manual refresh pill (no reload loop).
    assert.equal(tryRapierLockAutoReload(storage, 1_005_000), false)
    world.free()
    console.log('REAL_RAPIER_OOM_OK')
  `
  const out = execFileSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', script], {
    encoding: 'utf8',
    timeout: 30_000,
  })
  assert.ok(out.includes('REAL_RAPIER_OOM_OK'), `unexpected subprocess output: ${out}`)

  // Structural guard: ensure no WASM instance rebuild / vite rapier transform / recovery controller exists in PR2.
  const viteSrc = readFileSync(new URL('../web/vite.config.ts', import.meta.url), 'utf8')
  assert.equal(viteSrc.includes('rapier-compat-transform'), false)
  const guardSrc = readFileSync(new URL('../web/src/walk/rapier-guard.ts', import.meta.url), 'utf8')
  assert.equal(guardSrc.includes('createRapierRecoveryController'), false)
  const physicsSrc = readFileSync(new URL('../web/src/walk/physics.ts', import.meta.url), 'utf8')
  assert.equal(physicsSrc.includes('guardQuery'), false)
  assert.equal(physicsSrc.includes("record('rapierFallbackNoFix'"), false)
  assert.ok(physicsSrc.includes("captureSignal('rapier_fallback_no_fix'"))
  assert.ok(physicsSrc.includes('colliderKind'))
  const walkIdxSrc = readFileSync(new URL('../web/src/walk/index.ts', import.meta.url), 'utf8')
  assert.equal(walkIdxSrc.includes("record('rapierLockFallback'"), false)
  assert.equal(walkIdxSrc.includes("record('rapierOomBurst'"), false)
  assert.ok(walkIdxSrc.includes("captureSignal('rapier_lock_fallback'"))
  assert.ok(walkIdxSrc.includes("captureSignal('rapier_oom_burst'"))
  assert.ok(walkIdxSrc.includes('if(sim.locked){vx=vz=velocity=0;resetWalkClock();return}'))
  assert.ok(walkIdxSrc.includes('function follow(dt=0,snap=false,presentCamera?:CameraPass){if(sim.locked)return;'))
  assert.ok(walkIdxSrc.includes('waterSightBlocked:(eye:THREE.Vector3,water:THREE.Vector3)=>sim.locked?false:'))
  assert.ok(walkIdxSrc.includes('sim.body.setTranslation(dest,true);sim.body.setNextKinematicTranslation(dest);sim.syncCachedBodyPose(dest)'))
  assert.ok(walkIdxSrc.includes('sim.body.setTranslation(body,true);sim.body.setNextKinematicTranslation(body);sim.syncCachedBodyPose(body)'))
})

test('locked createPhysics world makes zero WASM world/body calls across all hot-path read queries', () => {
  const script = `
    import assert from 'node:assert/strict'
    import { unlinkSync } from 'node:fs'
    import { pathToFileURL } from 'node:url'
    import { build } from 'esbuild'

    const outFile = 'node_modules/.idok661-physics-lock-test-' + process.pid + '.mjs'
    try {
      await build({
        entryPoints: ['web/src/walk/physics.ts'],
        outfile: outFile,
        bundle: true,
        format: 'esm',
        platform: 'node',
        external: ['@dimforge/rapier3d-compat', 'three'],
        plugins: [{
          name: 'test-stubs',
          setup(b) {
            b.onResolve({ filter: new RegExp('^\\.\\./(world|telemetry|sentry)$') }, args => ({ path: args.path, namespace: 'stub' }))
            b.onLoad({ filter: /.*/, namespace: 'stub' }, args => {
              if (args.path === '../world') return { contents: 'export async function fetchAsset() { return new Int16Array(64).buffer }' }
              if (args.path === '../telemetry') return { contents: 'export function fault() {}' }
              if (args.path === '../sentry') return { contents: 'export const signals = []; export const crumbs = []; export function captureError() {} export function captureSignal(m, c) { signals.push([m, c]) } export function breadcrumb(c, d) { crumbs.push([c, d]) }' }
              return { contents: '' }
            })
          },
        }],
      })
      globalThis.location ??= { hostname: 'localhost', search: '', href: 'http://localhost/' }
      const { createPhysics } = await import(pathToFileURL(outFile).href)
      const manifest = {
        extent: [0, 0, 256, 256],
        overview: { heights: { file: 'overview.bin', size: [2, 2] } },
        chunks: [],
        landmarks: [],
      }
      const stream = {
        radius: 256,
        loaded: new Map(),
        collisionLandmarks: new Map(),
        forest: { loaded: new Map() },
      }
      const peaks = { peaks: [], modelPeaks: [] }
      const sim = await createPhysics(manifest, stream, peaks)
      assert.equal(sim.locked, false)

      // Trigger real World lock state via recursive use... error in safeStep().
      sim.world.step = () => {
        throw new Error('recursive use of an object detected which would lead to unsafe aliasing in rust')
      }
      let lockNotified = 0
      sim.onWorldLocked(() => { lockNotified++ })
      assert.equal(sim.safeStep('test-lock'), false)
      assert.equal(sim.locked, true)
      assert.equal(lockNotified, 1)

      // Spy every WASM touch point on world & body: any invocation after lock must fail immediately.
      let wasmTouches = 0
      const forbid = (name) => () => { wasmTouches++; throw new Error('unexpected WASM call after lock: ' + name) }
      sim.world.castRay = forbid('castRay')
      sim.world.castRayAndGetNormal = forbid('castRayAndGetNormal')
      sim.world.intersectionWithShape = forbid('intersectionWithShape')
      sim.world.createCollider = forbid('createCollider')
      sim.world.step = forbid('step')
      sim.body.translation = forbid('body.translation')

      assert.equal(sim.pathBlocked(0, 0, 10, 10, 150, 150), false)
      assert.equal(sim.clampCamera({ x: 0, y: 150, z: 0 }, { x: 2, y: 151, z: 2 }, 0.3), false)
      assert.equal(sim.surface(0, 0, 'road'), null)
      assert.equal(sim.groundSurface(0, 0, 150), null)
      assert.equal(sim.sampleKnockdownGround(0, 0, 150), null)
      assert.equal(sim.overlaps('road'), false)
      assert.equal(sim.insideHouse(0, 0, 150), false)
      assert.equal(sim.coveredWater(0, 0, 145), false)
      assert.equal(sim.waterCeiling(0, 0, 145), Infinity)
      assert.equal(sim.waterOverlap(0, 145, 0, 0, 1, 1, 2), false)
      assert.equal(sim.carOverlap(0, 150, 0, 0, 0), false)
      assert.equal(sim.raycastObstacle(0, 150, 0, 1, 0, 0, 20), null)
      assert.equal(sim.bikePathBlocked(0, 0, 5, 5, 150, 0.5), '')
      assert.equal(sim.freeCapsule(0, 150, 0), false)
      assert.equal(sim.isBlockedAt(0, 150, 0), false)
      assert.equal(sim.isPavedAt(0, 0, 150), false)
      assert.equal(sim.findWalkableSpawn(0, 0), null)
      assert.equal(sim.findFlatGround(0, 0), null)
      assert.equal(sim.findLocalDismount(0, 0, 0, 150), null)
      assert.deepEqual(sim.findLocalMount(0, 150, 0, 1, 150, 1), { ok: false, reason: 'blocked' })
      assert.equal(sim.findCarDismount(0, 0, 0, 150), null)
      assert.deepEqual(sim.findCarMount(0, 150, 0, 1, 150, 1), { ok: false, reason: 'blocked' })
      assert.equal(sim.canTrafficPush(0, 0, 1, 0, 150), false)
      assert.deepEqual(sim.probeBikeHull({ kind: 'bike', prevX: 0, prevZ: 0, x: 1, z: 0, footY: 150, heading: 0, dirSign: 1 }), {
        blocked: false, reason: '', normalX: 0, normalZ: 0, wasOverlapping: false,
      })
      sim.sync(0, 0, true)
      assert.equal(sim.safeStep('post-lock'), false)
      assert.equal(wasmTouches, 0)
      console.log('LOCKED_ZERO_WASM_OK')
    } finally {
      try { unlinkSync(outFile) } catch {}
    }
  `
  const out = execFileSync(process.execPath, ['--input-type=module', '-e', script], {
    encoding: 'utf8',
    timeout: 30_000,
  })
  assert.ok(out.includes('LOCKED_ZERO_WASM_OK'), `unexpected subprocess output: ${out}`)
})

test('isRapierTrapError: real wasm traps and locked borrows only, never look-alike errors', () => {
  assert.equal(isRapierTrapError(new WebAssembly.RuntimeError('unreachable')), true)
  assert.equal(isRapierTrapError(new Error('recursive use of an object detected which would lead to unsafe aliasing in rust')), true)
  assert.equal(isRapierTrapError(new TypeError("Cannot read properties of undefined (reading 'x')")), false)
  // Matched by isRapierOomError, but may come from any code in the tick.
  assert.equal(isRapierTrapError(new RangeError('Array buffer allocation failed: out of memory')), false)
  assert.equal(isRapierTrapError(new Error('unreachable')), false)
  assert.equal(isRapierTrapError('out of memory'), false)
})

test('FRONTEND-Y: a trap locks the World instead of escaping the frame, anything else is rethrown', () => {
  const script = `
    import assert from 'node:assert/strict'
    import { unlinkSync } from 'node:fs'
    import { pathToFileURL } from 'node:url'
    import { build } from 'esbuild'

    const outFile = 'node_modules/.idok716-rapier-' + process.pid + '.mjs'
    try {
      await build({
        entryPoints: ['web/src/walk/physics.ts'], outfile: outFile, bundle: true, format: 'esm', platform: 'node',
        external: ['@dimforge/rapier3d-compat', 'three'],
        plugins: [{ name: 'stubs', setup(b) {
          b.onResolve({ filter: new RegExp('^\\.\\./(world|telemetry|sentry)$') }, args => ({ path: args.path, namespace: 'stub' }))
          b.onLoad({ filter: /.*/, namespace: 'stub' }, args => ({ contents: {
            '../world': 'export async function fetchAsset() { return new Int16Array(64).buffer }',
            '../telemetry': 'export function fault() {}',
            '../sentry': 'export function captureError(e, c) { globalThis.reports.push([e, c]) } export function captureSignal(m) { globalThis.signals.push(m) } export function breadcrumb() {}',
          }[args.path] }))
        } }],
      })
      globalThis.reports = []
      globalThis.signals = []
      globalThis.location ??= { hostname: 'localhost', search: '', href: 'http://localhost/' }
      const THREE = await import('three')
      const { createPhysics } = await import(pathToFileURL(outFile).href)
      const tile = (x, z) => ({ x, z, file: x + '_' + z })
      const mk = async () => {
        const tiles = [tile(0, 0), tile(256, 0)]
        const stream = {
          radius: 1024, tileRevision: 0, loaded: new Map(), collisionLandmarks: new Map(), forest: { loaded: new Map() },
          grid: { near: () => tiles },
        }
        const manifest = { extent: [0, 0, 512, 256], overview: { step: 256, heights: { file: 'o.bin', size: [3, 2] } }, chunks: tiles, landmarks: [] }
        const sim = await createPhysics(manifest, stream, { colliders: [], peaks: [], modelPeaks: [] })
        return { sim, stream, tiles }
      }
      const trap = () => { throw new WebAssembly.RuntimeError('unreachable') }

      // 1. computeColliderMovement traps inside the frame: the three.js-style loop (callback first, reschedule after) survives.
      {
        const { sim } = await mk()
        let pill = 0, frames = 0
        sim.onWorldLocked(() => { pill++ })
        sim.controller.computeColliderMovement = trap
        const tick = () => sim.guardTrap('walk:tick', () => { if (!sim.locked) sim.controller.computeColliderMovement(sim.capsule, { x: 0, y: 0, z: 0 }) }, undefined)
        let scheduled = true
        while (scheduled && frames < 5) { scheduled = false; tick(); frames++; scheduled = true }
        assert.equal(frames, 5)
        assert.equal(sim.locked, true)
        assert.equal(pill, 1)
        assert.equal(reports.length, 1)
        assert.equal(reports[0][1].subsystem, 'rapier-world-locked')
        assert.equal(reports[0][1].context, 'walk:tick')
      }
      // 2. Anything else is rethrown untouched and does not lock.
      {
        const { sim } = await mk()
        const boom = new TypeError('boom')
        assert.throws(() => sim.guardTrap('walk:tick', () => { throw boom }, undefined), e => e === boom)
        assert.throws(() => sim.guardTrap('walk:tick', () => { throw new RangeError('out of memory') }, undefined), RangeError)
        assert.equal(sim.locked, false)
      }
      // 3. Entry points outside tick() (duty boundary pull-back): first trap locks, later calls make no WASM call at all.
      {
        const { sim } = await mk()
        const guarded = (context, run, fallback) => sim.locked ? fallback : sim.guardTrap(context, run, fallback)
        let calls = 0, frames = 0
        sim.body.translation = () => { calls++; trap() }
        for (let i = 0; i < 5; i++) { guarded('walk:clampPosition', () => { sim.body.translation() }, undefined); frames++ }
        assert.equal(frames, 5)
        assert.equal(sim.locked, true)
        assert.equal(calls, 1)
      }
      // 4. A step that locks the World mid-callback returns false: callers stop there (resumeAt lift/land, clampPosition, carry).
      for (const failAt of ['settle:lift', 'settle:land']) {
        const { sim } = await mk()
        const step = sim.world.step.bind(sim.world)
        let calls = 0, safe = 'unchanged'
        sim.world.step = (...args) => { if (stepCtx === failAt) throw new Error('recursive use of an object detected which would lead to unsafe aliasing in rust'); return step(...args) }
        let stepCtx = ''
        const safeStep = ctx => { stepCtx = ctx; return sim.safeStep(ctx) }
        const move = sim.controller.computeColliderMovement.bind(sim.controller)
        sim.controller.computeColliderMovement = (...args) => { calls++; return move(...args) }
        // Same order as walk.resumeAt.
        const ok = (() => {
          if (!safeStep('settle:lift') && sim.locked) return false
          sim.controller.computeColliderMovement(sim.capsule, { x: 0, y: -0.35, z: 0 })
          if (!safeStep('settle:land') && sim.locked) return false
          safe = 'set'
          return true
        })()
        assert.equal(ok, false, failAt)
        assert.equal(sim.locked, true, failAt)
        assert.equal(safe, 'unchanged', failAt)
        assert.equal(calls, failAt === 'settle:lift' ? 0 : 1, failAt)
      }
      // 5. sync() locks the World through its own step: the caller checks before writing the body (clampPosition, resumeAt, heli exit).
      {
        const { sim } = await mk()
        sim.world.step = () => { throw new Error('recursive use of an object detected which would lead to unsafe aliasing in rust') }
        let writes = 0
        const set = sim.body.setTranslation.bind(sim.body)
        sim.body.setTranslation = (...args) => { writes++; return set(...args) }
        const ok = (() => {
          sim.sync(100, 100)
          if (sim.locked) return false
          sim.body.setTranslation({ x: 100, y: 10, z: 100 }, true)
          return true
        })()
        assert.equal(sim.locked, true, 'sync must have locked the World through its step')
        assert.equal(ok, false)
        assert.equal(writes, 0)
      }
      console.log('IDOK716_OK')
    } finally {
      try { unlinkSync(outFile) } catch {}
    }
  `
  const out = execFileSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8', timeout: 60_000 })
  assert.ok(out.includes('IDOK716_OK'), `unexpected subprocess output: ${out}`)

  // The walk tick and every per-frame query outside it go through the guard.
  const walkSrc = readFileSync(new URL('../web/src/walk/index.ts', import.meta.url), 'utf8')
  // #865 把 tick 改成「逐块产出 + 逐块 safeStep」，这条结构性断言没跟着改，main 上一直是红的；按当前形状重写，判据不变（tick 仍经 guardTrap 包住）。
  assert.ok(walkSrc.includes("function tick(dt:number,steps?:number,alpha=0){sim.guardTrap('walk:tick',()=>{"))
  assert.ok(walkSrc.includes("if(phase==='walk:tick'||phase==='vehicle:tick')sim.safeStep(phase)"))
  for (const ctx of ['walk:supportAt', 'walk:carSupportAt', 'walk:blockedAt', 'walk:waterSight']) assert.ok(walkSrc.includes(`sim.guardTrap('${ctx}'`), ctx)
  for (const ctx of ['walk:clampPosition', 'walk:resumeAt', 'walk:persistSpot', 'walk:knockdown', 'walk:face', 'walk:obstacle', 'walk:coveredWater', 'drone:carry', 'heli:pose', 'heli:end']) assert.ok(walkSrc.includes(`guarded('${ctx}'`), ctx)
  for (const stop of ['      sim.sync(target.x,target.z)\n      // sync() may itself lock', '      sim.sync(x,z)\n      if(sim.locked)return false', "sim.sync(point.x,point.z);if(sim.locked)return;place(", "if(!sim.safeStep('settle:lift')&&sim.locked)return false", "if(!sim.safeStep('settle:land')&&sim.locked)return false", "if(!sim.safeStep('clampPosition')&&sim.locked)return", "if(!sim.safeStep('drone:carry')&&sim.locked)return"]) assert.ok(walkSrc.includes(stop), stop)
  assert.ok(walkSrc.includes('function guarded<T>(context:string,run:()=>T,fallback:T):T{return sim.locked?fallback:sim.guardTrap(context,run,fallback)}'))
  // IDOK-848: 联机 setback 回调（帧循环之外的唯一刚体写入口）在锁死时必须整段早退，不能只挑几行加 if。
  // 回调是 walk() 里的内联闭包（关掉 50+ 个局部状态），node 侧没法直接调用，所以这里按结构断言：
  // 守卫必须在第一处刚体写入之前，且段内不能出现「逐行 if(!sim.locked)」这种只保护一半的写法。
  {
    const from = walkSrc.indexOf('IDOK-848: 联机 setback 也可能在物理 World 锁死期间到达')
    const to = walkSrc.indexOf('},captureContext', from)
    assert.ok(from > 0 && to > from, 'IDOK-848 setback callback block not found')
    const setbackSrc = walkSrc.slice(from, to)
    const guardAt = setbackSrc.indexOf('if(sim.locked)return')
    assert.ok(guardAt > 0, 'setback callback must early-return while the World is locked')
    for (const write of ['sim.body.setTranslation', 'sim.body.setNextKinematicTranslation', 'safe.set(', "sim.safeStep('mp:setback')"]) {
      const at = setbackSrc.indexOf(write)
      assert.ok(at === -1 || at > guardAt, `${write} must stay behind the lock guard`)
    }
    assert.equal(setbackSrc.includes('if(!sim.locked)'), false, 'one early return guards the whole callback, not per-line checks')
    // sim.sync() 自己可能在这次调用里锁死（settle:* 各处同写法）：每个 sync 之后必须紧跟锁检查。
    let syncs = 0
    for (const m of setbackSrc.matchAll(/sim\.sync\([^)]*\)/g)) {
      const after = setbackSrc.slice(m.index + m[0].length).replace(/^[\s;]+/, '')
      assert.ok(after.startsWith('if(sim.locked)return'), `missing lock check right after ${m[0]}`)
      syncs++
    }
    assert.equal(syncs, 3, 'setback callback keeps its three sim.sync() calls (boat / car-bike / foot)')
    // safeStep 当场锁死时不能继续写 safe。
    const footAt = setbackSrc.indexOf('const footY=y-combat.drop')
    const stepGuard = setbackSrc.indexOf("if(!sim.safeStep('mp:setback')&&sim.locked)return")
    assert.ok(footAt > 0 && stepGuard > footAt, 'foot branch must check the lock right after sim.safeStep(mp:setback)')
    assert.ok(setbackSrc.indexOf('safe.set(', stepGuard) > stepGuard, 'mp:setback lock check must precede the foot branch safe.set()')
  }
})
