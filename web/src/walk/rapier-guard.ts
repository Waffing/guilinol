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
      if (
        (ax === bx && ay === by && az === bz) ||
        (bx === cx && by === cy && bz === cz) ||
        (cx === ax && cy === ay && cz === az)
      ) {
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
      (ax === bx && ay === by && az === bz) ||
      (bx === cx && by === cy && bz === cz) ||
      (cx === ax && cy === ay && cz === az)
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
        return build(reducedFlags || undefined)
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
    onFailure?: (diag: TrimeshDiag, error: unknown) => void
  },
): R.Collider | null {
  if (options.translate && !isFiniteVec3(options.translate[0], options.translate[1], options.translate[2])) {
    return null
  }
  const clean = sanitizeTrimesh(vertices, rawIndices)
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
    const fixBit = rapier.TriMeshFlags.FIX_INTERNAL_EDGES
    const hadFix = options.flags !== undefined && (options.flags & fixBit) !== 0
    if (hadFix) {
      const reducedFlags = options.flags! & ~fixBit
      const retryDiag: TrimeshDiag = { ...baseDiag, fallbackNoFix: true }
      options.onFallback?.(retryDiag, firstError)
      try {
        return build(reducedFlags || undefined)
      } catch (secondError) {
        options.onFailure?.(retryDiag, secondError)
        return null
      }
    }
    options.onFailure?.(baseDiag, firstError)
    return null
  }
}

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
      } else {
        fallbackPose.x = pos.x
        fallbackPose.y = pos.y
        fallbackPose.z = pos.z
      }
    } catch {
      // Ignore pose read failure; step guard below handles any WASM trap.
    }
  }
  try {
    world.step()
    return true
  } catch (error) {
    onFailure?.(context, error)
    return false
  }
}
