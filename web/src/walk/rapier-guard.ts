import type R from '@dimforge/rapier3d-compat'

export type TrimeshData = {
  vertices: Float32Array
  indices: Uint32Array
  flags?: number
}

export type TrimeshDiag = {
  label: string
  verts: number
  tris: number
  droppedTris: number
  fallbackNoFix: boolean
}

export function isPositiveFinite(value: number): boolean {
  return Number.isFinite(value) && value > 0
}

export function isFiniteVec3(x: number, y: number, z: number): boolean {
  return Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z)
}

const MIN_DOUBLE_AREA_M2 = 1e-12

function hasUsableArea(ax: number, ay: number, az: number, bx: number, by: number, bz: number, cx: number, cy: number, cz: number): boolean {
  const abx = bx - ax, aby = by - ay, abz = bz - az
  const acx = cx - ax, acy = cy - ay, acz = cz - az
  const nx = aby * acz - abz * acy, ny = abz * acx - abx * acz, nz = abx * acy - aby * acx
  return nx * nx + ny * ny + nz * nz > MIN_DOUBLE_AREA_M2 * MIN_DOUBLE_AREA_M2
}

export function sanitizeTrimesh(
  vertices: Float32Array,
  rawIndices: Uint32Array | readonly number[],
): { vertices: Float32Array; indices: Uint32Array; droppedTris: number } | null {
  const vertexCount = Math.floor(vertices.length / 3)
  if (vertexCount < 3 || rawIndices.length < 3) return null

  let nonFiniteVert = false
  for (let i = 0; i < vertexCount * 3; i++) {
    if (!Number.isFinite(vertices[i])) {
      nonFiniteVert = true
      break
    }
  }

  let needsFilter = false
  const triCount = Math.floor(rawIndices.length / 3)
  if (nonFiniteVert) {
    needsFilter = true
  } else {
    for (let t = 0; t < triCount; t++) {
      const a = rawIndices[t * 3]
      const b = rawIndices[t * 3 + 1]
      const c = rawIndices[t * 3 + 2]
      if (
        !Number.isInteger(a) || !Number.isInteger(b) || !Number.isInteger(c) ||
        a < 0 || b < 0 || c < 0 ||
        a >= vertexCount || b >= vertexCount || c >= vertexCount ||
        a === b || b === c || c === a
      ) {
        needsFilter = true
        break
      }
      const ax = vertices[a * 3], ay = vertices[a * 3 + 1], az = vertices[a * 3 + 2]
      const bx = vertices[b * 3], by = vertices[b * 3 + 1], bz = vertices[b * 3 + 2]
      const cx = vertices[c * 3], cy = vertices[c * 3 + 1], cz = vertices[c * 3 + 2]
      if (!hasUsableArea(ax, ay, az, bx, by, bz, cx, cy, cz)) {
        needsFilter = true
        break
      }
    }
  }

  if (!needsFilter) {
    const cleanIndices = rawIndices instanceof Uint32Array
      ? (rawIndices.length === triCount * 3 ? rawIndices : rawIndices.subarray(0, triCount * 3))
      : Uint32Array.from(rawIndices.slice(0, triCount * 3))
    const cleanVertices = vertices.length === vertexCount * 3 ? vertices : vertices.subarray(0, vertexCount * 3)
    return { vertices: cleanVertices, indices: cleanIndices, droppedTris: 0 }
  }

  const kept: number[] = []
  let droppedTris = 0
  for (let t = 0; t < triCount; t++) {
    const a = rawIndices[t * 3]
    const b = rawIndices[t * 3 + 1]
    const c = rawIndices[t * 3 + 2]
    if (
      !Number.isInteger(a) || !Number.isInteger(b) || !Number.isInteger(c) ||
      a < 0 || b < 0 || c < 0 ||
      a >= vertexCount || b >= vertexCount || c >= vertexCount ||
      a === b || b === c || c === a
    ) {
      droppedTris++
      continue
    }
    const ax = vertices[a * 3], ay = vertices[a * 3 + 1], az = vertices[a * 3 + 2]
    const bx = vertices[b * 3], by = vertices[b * 3 + 1], bz = vertices[b * 3 + 2]
    const cx = vertices[c * 3], cy = vertices[c * 3 + 1], cz = vertices[c * 3 + 2]
    if (
      !isFiniteVec3(ax, ay, az) ||
      !isFiniteVec3(bx, by, bz) ||
      !isFiniteVec3(cx, cy, cz) ||
      !hasUsableArea(ax, ay, az, bx, by, bz, cx, cy, cz)
    ) {
      droppedTris++
      continue
    }
    kept.push(a, b, c)
  }

  if (!kept.length) return null

  // Parry's TriMesh AABB scans the full vertex array, so scrub any unreferenced NaN/Inf vertices.
  let cleanVertices = vertices.length === vertexCount * 3 ? vertices : vertices.subarray(0, vertexCount * 3)
  if (nonFiniteVert) {
    cleanVertices = new Float32Array(cleanVertices)
    for (let i = 0; i < cleanVertices.length; i++) {
      if (!Number.isFinite(cleanVertices[i])) cleanVertices[i] = 0
    }
  }
  return { vertices: cleanVertices, indices: Uint32Array.from(kept), droppedTris }
}

type RapierLike = {
  ColliderDesc: {
    trimesh: (vertices: Float32Array, indices: Uint32Array, flags?: number) => R.ColliderDesc
    heightfield?: (
      nrows: number,
      ncols: number,
      heights: Float32Array,
      scale: { x: number; y: number; z: number },
      flags?: number,
    ) => R.ColliderDesc
  }
  TriMeshFlags: {
    FIX_INTERNAL_EDGES: number
  }
  HeightFieldFlags?: {
    FIX_INTERNAL_EDGES: number
  }
}

type WorldLike = {
  createCollider: (desc: R.ColliderDesc) => R.Collider
  step: () => void
}

export type HeightfieldDiag = {
  label: string
  cells: number
  fallbackNoFix: boolean
}

const WORLD_LOCKED_RE = /recursive use of an object|unsafe aliasing/i
const RAPIER_OOM_RE = /\bunreachable\b|memory access out of bounds|out of memory|wasm trap/i

/** True iff the error indicates a permanently locked Rust/wasm-bindgen borrow on the Rapier World (FRONTEND-7). */
export function isRapierWorldLockedError(error: unknown): boolean {
  if (error instanceof Error) return WORLD_LOCKED_RE.test(error.message)
  if (typeof error === 'string') return WORLD_LOCKED_RE.test(error)
  return false
}

/** True iff the error looks like a Rapier WASM trap / linear-memory OOM (FRONTEND-5 / -G / -K). */
export function isRapierOomError(error: unknown): boolean {
  if (typeof WebAssembly !== 'undefined' && error instanceof WebAssembly.RuntimeError) return true
  if (error instanceof Error) return error.name === 'RuntimeError' || RAPIER_OOM_RE.test(error.message)
  if (typeof error === 'string') return RAPIER_OOM_RE.test(error)
  return false
}

/**
 * Errors that mean the physics World can no longer be used this session (IDOK-716 / FRONTEND-Y): a real wasm trap or a
 * locked borrow. Deliberately narrower than isRapierOomError, whose message match would also swallow unrelated errors
 * (`out of memory` from a typed array, ...) when it guards code that is not purely physics.
 */
export function isRapierTrapError(error: unknown): boolean {
  if (typeof WebAssembly !== 'undefined' && error instanceof WebAssembly.RuntimeError) return true
  return isRapierWorldLockedError(error)
}

// Capture Rapier's WebAssembly.Memory during R.init() without patching rapier source code.
let capturedWasmMemory: WebAssembly.Memory | null = null
let probeWrapDepth = 0
let origInstantiate: typeof WebAssembly.instantiate | null = null
let origInstantiateStreaming: typeof WebAssembly.instantiateStreaming | null = null

function inspectWasmResult<T>(result: T): T {
  const inst = (result as { instance?: WebAssembly.Instance } | null)?.instance ?? (result as WebAssembly.Instance | null)
  const mem = inst?.exports?.memory
  if (mem instanceof WebAssembly.Memory) {
    capturedWasmMemory = mem
  }
  return result
}

export async function initRapierWithMemoryProbe(initFn: () => Promise<void>): Promise<void> {
  if (capturedWasmMemory || typeof WebAssembly === 'undefined') {
    await initFn()
    return
  }
  if (probeWrapDepth === 0) {
    origInstantiate = WebAssembly.instantiate
    origInstantiateStreaming = typeof WebAssembly.instantiateStreaming === 'function'
      ? WebAssembly.instantiateStreaming
      : null
    const baseInst = origInstantiate
    WebAssembly.instantiate = (function (this: unknown, ...args: unknown[]) {
      return Promise.resolve((baseInst as (...a: unknown[]) => unknown).apply(this, args)).then(inspectWasmResult)
    }) as typeof WebAssembly.instantiate
    if (origInstantiateStreaming) {
      const baseStream = origInstantiateStreaming
      WebAssembly.instantiateStreaming = (function (this: unknown, ...args: unknown[]) {
        return Promise.resolve((baseStream as (...a: unknown[]) => unknown).apply(this, args)).then(inspectWasmResult)
      }) as typeof WebAssembly.instantiateStreaming
    }
  }
  probeWrapDepth++
  try {
    await initFn()
  } finally {
    probeWrapDepth--
    if (probeWrapDepth === 0) {
      if (origInstantiate) WebAssembly.instantiate = origInstantiate
      if (origInstantiateStreaming) WebAssembly.instantiateStreaming = origInstantiateStreaming
      origInstantiate = null
      origInstantiateStreaming = null
    }
  }
}

export function getRapierWasmBytes(): number | null {
  try {
    return capturedWasmMemory ? capturedWasmMemory.buffer.byteLength : null
  } catch {
    return null
  }
}

/** Test-only helper to inspect or reset captured memory reference. */
export function _getCapturedRapierMemory(): WebAssembly.Memory | null {
  return capturedWasmMemory
}

const RECOVERY_RELOAD_KEY = 'glol.recoveryReload'
const RECOVERY_RELOAD_WINDOW_MS = 10 * 60_000

export type StorageLike = Pick<Storage, 'getItem' | 'setItem'>

/**
 * Shared 10-minute auto-reload debounce (same key as WebGL watchdog) so Rapier World lockup
 * reloads at most once per 10 minutes and falls back to the manual refresh pill on repeat.
 */
export function tryRapierLockAutoReload(
  storage: StorageLike | null | undefined,
  now = Date.now(),
  windowMs = RECOVERY_RELOAD_WINDOW_MS,
): boolean {
  if (!storage) return false
  try {
    const raw = storage.getItem(RECOVERY_RELOAD_KEY)
    if (raw) {
      const parsed = JSON.parse(raw) as { at?: unknown }
      if (typeof parsed?.at === 'number' && now - parsed.at < windowMs) {
        return false
      }
    }
    storage.setItem(RECOVERY_RELOAD_KEY, JSON.stringify({ at: now }))
    return true
  } catch {
    return false
  }
}

/**
 * Tracks distinct failed labels within a sliding window (default: 3 distinct labels in 30s).
 * Returns true once when the threshold is reached so the UI shows a manual refresh pill
 * WITHOUT triggering an automatic reload.
 */
export function createOomBurstTracker(
  windowMs = 30_000,
  threshold = 3,
  nowFn: () => number = () => Date.now(),
) {
  const recent = new Map<string, number>()
  let notified = false
  return {
    record(label: string): boolean {
      const now = nowFn()
      for (const [k, ts] of recent) {
        if (now - ts > windowMs) recent.delete(k)
      }
      recent.set(label, now)
      if (!notified && recent.size >= threshold) {
        notified = true
        return true
      }
      return false
    },
    get distinctCount() { return recent.size },
    get notified() { return notified },
  }
}

/** Caps Sentry diagnostic reports per session (default: 5). */
export function createRapierReportBudget(maxReports = 5) {
  let used = 0
  return {
    take(): boolean {
      if (used >= maxReports) return false
      used++
      return true
    },
    get used() { return used },
    get remaining() { return Math.max(0, maxReports - used) },
  }
}

export function createSafeHeightfieldCollider(
  world: WorldLike,
  rapier: RapierLike,
  cells: number,
  heights: Float32Array,
  scale: { x: number; y: number; z: number },
  options: {
    flags?: number
    translate?: readonly [number, number, number]
    label: string
    onFallback?: (diag: HeightfieldDiag, error: unknown) => void
    onFallbackSuccess?: (diag: HeightfieldDiag, firstError: unknown) => void
    onFailure?: (diag: HeightfieldDiag, error: unknown) => void
  },
): R.Collider | null {
  if (!Number.isInteger(cells) || cells < 1 || heights.length !== (cells + 1) * (cells + 1)) return null
  if (!isPositiveFinite(scale.x) || !isPositiveFinite(scale.y) || !isPositiveFinite(scale.z)) return null
  if (options.translate && !isFiniteVec3(options.translate[0], options.translate[1], options.translate[2])) {
    return null
  }
  if (typeof rapier.ColliderDesc.heightfield !== 'function') return null

  let cleanHeights = heights
  for (let i = 0; i < heights.length; i++) {
    if (!Number.isFinite(heights[i])) {
      if (cleanHeights === heights) cleanHeights = new Float32Array(heights)
      cleanHeights[i] = 0
    }
  }

  const build = (flags: number | undefined) => {
    const desc = flags !== undefined
      ? rapier.ColliderDesc.heightfield!(cells, cells, cleanHeights, scale, flags)
      : rapier.ColliderDesc.heightfield!(cells, cells, cleanHeights, scale)
    if (options.translate) {
      desc.setTranslation(options.translate[0], options.translate[1], options.translate[2])
    }
    return world.createCollider(desc)
  }

  const baseDiag: HeightfieldDiag = { label: options.label, cells, fallbackNoFix: false }
  try {
    return build(options.flags)
  } catch (firstError) {
    const fixBit = rapier.HeightFieldFlags?.FIX_INTERNAL_EDGES ?? 0
    const hadFix = fixBit !== 0 && options.flags !== undefined && (options.flags & fixBit) !== 0
    if (hadFix) {
      const reducedFlags = options.flags! & ~fixBit
      const retryDiag: HeightfieldDiag = { ...baseDiag, fallbackNoFix: true }
      options.onFallback?.(retryDiag, firstError)
      try {
        const coll = build(reducedFlags || undefined)
        options.onFallbackSuccess?.(retryDiag, firstError)
        return coll
      } catch (secondError) {
        options.onFailure?.(retryDiag, secondError)
        return null
      }
    }
    options.onFailure?.(baseDiag, firstError)
    return null
  }
}

export function createSafeTrimeshCollider(
  world: WorldLike,
  rapier: RapierLike,
  vertices: Float32Array,
  rawIndices: Uint32Array | readonly number[],
  options: {
    flags?: number
    translate?: readonly [number, number, number]
    label: string
    onFallback?: (diag: TrimeshDiag, error: unknown) => void
    onFiltered?: (droppedTris: number, keptTris: number) => void
    stopOnTrap?: boolean
    onFallbackSuccess?: (diag: TrimeshDiag, firstError: unknown) => void
    onFailure?: (diag: TrimeshDiag, error: unknown) => void
  },
): R.Collider | null {
  if (options.translate && !isFiniteVec3(options.translate[0], options.translate[1], options.translate[2])) {
    return null
  }
  const clean = sanitizeTrimesh(vertices, rawIndices)
  const dropped = clean?.droppedTris ?? Math.floor(rawIndices.length / 3)
  if (dropped) options.onFiltered?.(dropped, clean ? clean.indices.length / 3 : 0)
  if (!clean) return null

  const build = (flags: number | undefined) => {
    const desc = flags !== undefined
      ? rapier.ColliderDesc.trimesh(clean.vertices, clean.indices, flags)
      : rapier.ColliderDesc.trimesh(clean.vertices, clean.indices)
    if (options.translate) {
      desc.setTranslation(options.translate[0], options.translate[1], options.translate[2])
    }
    return world.createCollider(desc)
  }

  const baseDiag: TrimeshDiag = {
    label: options.label,
    verts: clean.vertices.length / 3,
    tris: clean.indices.length / 3,
    droppedTris: clean.droppedTris,
    fallbackNoFix: false,
  }

  try {
    return build(options.flags)
  } catch (firstError) {
    if(options.stopOnTrap && isRapierOomError(firstError)){
      options.onFailure?.(baseDiag,firstError)
      return null
    }
    const fixBit = rapier.TriMeshFlags.FIX_INTERNAL_EDGES
    const hadFix = options.flags !== undefined && (options.flags & fixBit) !== 0
    if (hadFix) {
      const reducedFlags = options.flags! & ~fixBit
      const retryDiag: TrimeshDiag = { ...baseDiag, fallbackNoFix: true }
      options.onFallback?.(retryDiag, firstError)
      try {
        const coll = build(reducedFlags || undefined)
        options.onFallbackSuccess?.(retryDiag, firstError)
        return coll
      } catch (secondError) {
        options.onFailure?.(retryDiag, secondError)
        return null
      }
    }
    options.onFailure?.(baseDiag, firstError)
    return null
  }
}

let stepCpuMs=0
export function readWorldStepMs(){return stepCpuMs}

export function safeWorldStep(
  world: Pick<WorldLike, 'step'>,
  body: Pick<R.RigidBody, 'translation' | 'setTranslation' | 'setNextKinematicTranslation'> | undefined,
  fallbackPose: { x: number; y: number; z: number },
  context: string,
  onFailure?: (context: string, error: unknown) => void,
): boolean {
  if (body) {
    try {
      const pos = body.translation()
      if (!isFiniteVec3(pos.x, pos.y, pos.z)) {
        body.setTranslation(fallbackPose, true)
        body.setNextKinematicTranslation(fallbackPose)
      }
    } catch (error) {
      if (isRapierWorldLockedError(error)) {
        onFailure?.(context, error)
        return false
      }
      // Non-lock pose read error; proceed to step guard below.
    }
  }
  const stepStart=performance.now()
  try {
    world.step()
  } catch (error) {
    onFailure?.(context, error)
    return false
  } finally { stepCpuMs+=performance.now()-stepStart }
  // Update cached pose ONLY after world.step() succeeds (IDOK-662 / py N 2d).
  if (body) {
    try {
      const post = body.translation()
      if (isFiniteVec3(post.x, post.y, post.z)) {
        fallbackPose.x = post.x
        fallbackPose.y = post.y
        fallbackPose.z = post.z
      }
    } catch (error) {
      if (isRapierWorldLockedError(error)) {
        onFailure?.(context, error)
        return false
      }
    }
  }
  return true
}
